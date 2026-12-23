// Bringing in the exports the person downloaded from claude.ai, ChatGPT and
// the Gemini app (H7, your own setup, D307), on their press with the files
// they chose in the system's dialog. An export is data: nothing in it is
// followed as an instruction, and nothing of it is sent anywhere.
//
//   - A conversation comes in once, by the id its app gave it; brought in
//     again from a later export, only its new messages are added.
//   - A claude.ai project comes in as the Conclavier project of the same name,
//     or a new one with its instructions; every other chat goes to one
//     project per app ("ChatGPT chats" and so on).
//   - A line that looks like a secret is replaced by a line that says so.
//   - claude.ai's memory goes to the memory sorting (`memoryImports`), so a
//     note that says the same as one already kept is merged and one that
//     disagrees waits for the person.
import { basename, extname } from "node:path";
import { readFileSync, statSync } from "node:fs";
import { createHash } from "node:crypto";
import { InputError } from "../../domain/validate.mjs";
import { newId } from "../../store/ids.mjs";
import { hideSecrets } from "../claudecode/importer.mjs";
import { APPS, readExport } from "./formats.mjs";
import { ENTRY_MAX, openZip } from "./zip.mjs";
import { codexSessionFiles, codexTitles, firstRecordOf, isPersonThread, readCodexSession } from "../codex/sessions.mjs";
import { sameFolder } from "../claudecode/scan.mjs";

export const EXPORT_IMPORTER = "hermesona.exports";
const BODY_MAX = 200_000;
const TITLE_MAX = 120;
const PER_STEP = 40;
const SOURCE_APP = Object.freeze({ claude_ai: "claude.ai", chatgpt: "chatgpt", gemini: "gemini", codex: "codex" });
const tick = () => new Promise((resolve) => setImmediate(resolve));

// The JSON files of the chosen files: inside a ZIP, or chosen as they are.
export function jsonFilesOf(paths) {
  const files = [];
  const problems = [];
  for (const path of paths) {
    const shown = basename(path);
    try {
      if (extname(path).toLowerCase() === ".json") {
        if (statSync(path).size > ENTRY_MAX) throw new Error("it is larger than can be read");
        files.push({ name: shown, json: JSON.parse(readFileSync(path, "utf8")) });
        continue;
      }
      const zip = openZip(path);
      try {
        for (const entry of zip.entries) {
          if (!/\.json$/i.test(entry.name)) continue;
          try {
            files.push({ name: `${shown}/${entry.name}`, json: JSON.parse(zip.read(entry.name).toString("utf8")) });
          } catch (error) {
            problems.push(`${shown}/${entry.name}: ${String(error?.message ?? error).slice(0, 120)}`);
          }
        }
      } finally {
        zip.close();
      }
    } catch (error) {
      problems.push(`${shown}: ${String(error?.message ?? error).slice(0, 120)}`);
    }
  }
  return { files, problems };
}

export function createExportImport({ db, records, ops, memoryImports = null, codexHome = null, log = () => {} }) {
  let busy = null;
  let last = null;
  const iso = () => records.iso();

  // A project for one app's chats, made once.
  function appProject(app) {
    const made = records.setting("export_projects", {}) ?? {};
    const id = made[app];
    if (id && db.get("SELECT 1 FROM projects WHERE id = ? AND archived_at IS NULL", id)) return id;
    const name = APPS[app].project ?? `${APPS[app].ai} chats`;
    const same = db.get("SELECT id FROM projects WHERE archived_at IS NULL AND origin = 'local' AND lower(name) = lower(?)", name);
    const found = same?.id ?? ops.newProject({ name, why: `your ${APPS[app].label} chats` });
    records.setSetting("export_projects", { ...made, [app]: found });
    return found;
  }

  // A claude.ai project: the Conclavier project of the same name, or a new one
  // with the instructions the person gave it there.
  function claudeProject(project, counts) {
    const made = records.setting("export_projects", {}) ?? {};
    const key = `claude_ai:${project.oid}`;
    if (made[key] && db.get("SELECT 1 FROM projects WHERE id = ? AND archived_at IS NULL", made[key])) return made[key];
    const same = db.get("SELECT id FROM projects WHERE archived_at IS NULL AND origin = 'local' AND lower(name) = lower(?)", project.name);
    let id = same?.id;
    if (!id) {
      id = ops.newProject({ name: project.name, why: "your claude.ai project" });
      if (project.instructions) db.run("UPDATE projects SET instructions = ? WHERE id = ? AND instructions = ''", project.instructions, id);
      counts.projectsMade += 1;
    } else counts.projectsMatched += 1;
    records.setSetting("export_projects", { ...made, [key]: id });
    return id;
  }

  const oidOf = (row) => {
    try {
      return JSON.parse(row.meta_json ?? "{}")?.oid ?? null;
    } catch {
      return null;
    }
  };
  // The messages of a chat that came from its app.
  const oidsIn = (conversationId) => new Set(db.all("SELECT meta_json FROM messages WHERE conversation_id = ? AND origin = 'import'", conversationId).map(oidOf));
  // What came in before, by app and by the id it had there, newest last: read
  // once for each batch, not once for each of its chats (D362).
  let known = { batchId: null, chats: null };
  function chatsIn(batchId) {
    if (known.batchId !== batchId) {
      known = { batchId, chats: new Map() };
      for (const row of db.all("SELECT c.id, p.source_app AS app, p.original_id AS oid FROM conversations c JOIN provenance p ON p.id = c.provenance_id WHERE p.original_id IS NOT NULL ORDER BY c.rowid")) knowChat(row.app, row.oid, row.id);
    }
    return known.chats;
  }
  function knowChat(app, oid, id) {
    const key = `${app}|${oid}`;
    known.chats.set(key, [...(known.chats.get(key) ?? []), { id }]);
  }
  // The chat a conversation of an export came in as before. ChatGPT's export
  // gives the branch the person left it on: another branch than the one that
  // is here is a chat of its own, never mixed into the first (D362).
  function chatOf(c, batchId) {
    const rows = chatsIn(batchId).get(`${SOURCE_APP[c.app]}|${c.oid}`) ?? [];
    if (c.app !== "chatgpt") return rows[0] ?? null;
    const branch = new Set(c.messages.map((m) => m.oid));
    const had = [...rows].reverse().map((row) => ({ row, oids: oidsIn(row.id) }));
    return (had.find(({ oids }) => [...branch].every((one) => oids.has(one))) ?? had.find(({ oids }) => [...oids].every((one) => branch.has(one))))?.row ?? null;
  }
  // Gemini's turns have no chat of their own, only a day: one that came in
  // under another day's chat before is not brought in again (D362).
  let geminiIn = { batchId: null, oids: null };
  function geminiTurnsIn(batchId) {
    if (geminiIn.batchId !== batchId) geminiIn = { batchId, oids: new Set(db.all("SELECT m.meta_json FROM messages m JOIN conversations c ON c.id = m.conversation_id JOIN provenance p ON p.id = c.provenance_id WHERE p.source_app = 'gemini' AND m.origin = 'import'").map(oidOf)) };
    return geminiIn.oids;
  }

  function addConversation(c, projectId, batchId, counts) {
    const app = SOURCE_APP[c.app];
    // A message the export gave no id: its role, time and words (finding 9).
    for (const m of c.messages) if (!m.oid) m.oid = `h-${createHash("sha256").update(`${m.role}|${m.at ?? ""}|${m.text}`).digest("hex").slice(0, 24)}`;
    if (c.app === "gemini") {
      const oids = geminiTurnsIn(batchId);
      // An export may hold the same turn twice: it is one.
      const left = c.messages.filter((m) => !oids.has(m.oid) && oids.add(m.oid));
      if (left.length === 0) {
        counts.already += 1;
        return;
      }
      c = { ...c, messages: left };
    }
    const found = chatOf(c, batchId);
    let conversationId = found?.id ?? null;
    const at = iso();
    const firstAt = c.createdAt ?? c.messages[0]?.at ?? at;
    if (!conversationId) {
      const provenanceId = newId("prv");
      db.run("INSERT INTO provenance (id, kind, source_app, source_ref, import_batch_id, original_id, original_created_at, fidelity, loss_notes, created_at) VALUES (?, 'import', ?, ?, ?, ?, ?, 'partial', ?, ?)", provenanceId, app, APPS[c.app].label, batchId, c.oid, firstAt, "Text only: pictures, files and tool steps of the export are not brought in.", at);
      const firstWords = c.messages.find((m) => m.role === "person")?.text.split(/\r?\n/).find((line) => line.trim()) ?? "";
      conversationId = ops.newConversation({ projectId, title: (hideSecrets(c.title ?? "").text || hideSecrets(firstWords).text.trim() || `${APPS[c.app].ai} chat`).slice(0, TITLE_MAX), at: firstAt, provenanceId });
      knowChat(app, c.oid, conversationId);
      // A chat the person archived there is archived here.
      if (c.archived) db.run("UPDATE conversations SET archived_at = ? WHERE id = ?", at, conversationId);
      counts.chats += 1;
    }
    const had = oidsIn(conversationId);
    let seq = db.get("SELECT coalesce(max(seq), 0) AS n FROM messages WHERE conversation_id = ?", conversationId).n;
    let added = 0;
    let lastAt = null;
    for (const m of c.messages) {
      if (had.has(m.oid)) continue;
      const shown = hideSecrets(m.text.length > BODY_MAX ? `${m.text.slice(0, BODY_MAX - 1)}\u{2026}` : m.text);
      seq += 1;
      const meta = { ex: c.app, oid: m.oid ?? null, ...(shown.hidden ? { hidden: shown.hidden } : {}) };
      db.run(
        "INSERT INTO messages (id, conversation_id, seq, author_kind, author_label, model_label, body, meta_json, delivery, origin, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'imported', 'import', ?)",
        newId("msg"),
        conversationId,
        seq,
        m.role === "person" ? "person" : "participant",
        m.role === "person" ? "You" : APPS[c.app].ai,
        m.model,
        shown.text,
        JSON.stringify(meta),
        m.at ?? firstAt,
      );
      counts.hidden += shown.hidden;
      added += 1;
      if (m.at && (!lastAt || m.at > lastAt)) lastAt = m.at;
    }
    // A chat made by this same reading is not "grown" (Codex keeps a long
    // chat in several files, one after each compaction).
    const madeNow = counts.madeNow?.has(conversationId) ?? false;
    if (!found) counts.madeNow?.add(conversationId);
    if (found && added > 0 && !madeNow && !counts.grownNow?.has(conversationId)) {
      counts.grew += 1;
      counts.grownNow?.add(conversationId);
    }
    if (!found || added > 0) db.run("UPDATE conversations SET updated_at = max(updated_at, ?) WHERE id = ?", lastAt ?? firstAt, conversationId);
    counts.messages += added;
    if (found && added === 0 && !madeNow) counts.already += 1;
  }

  // On the person's press, with the files they chose. Resolves with what came in.
  async function bringIn(paths) {
    if (busy) throw new InputError("An export is being brought in already.");
    if (!Array.isArray(paths) || paths.length === 0) return { ok: true, canceled: true };
    const counts = { files: paths.length, leftOut: 0, chats: 0, messages: 0, grew: 0, already: 0, hidden: 0, projectsMade: 0, projectsMatched: 0, memories: 0, apps: [], unknown: [], problems: [] };
    busy = (async () => {
      const { files, problems } = jsonFilesOf(paths);
      counts.problems = problems;
      const found = readExport(files);
      counts.unknown = found.unknown.map((name) => name.split("/").pop()).slice(0, 20);
      counts.leftOut = found.leftOut.length;
      counts.groupChats = found.groupChats;
      counts.apps = [...new Set(found.conversations.map((c) => c.app))].map((app) => APPS[app].label);
      const batchId = newId("imb");
      db.run("INSERT INTO import_batches (id, source_kind, importer, importer_version, archive_path, status, started_at) VALUES (?, 'export', ?, '1', ?, 'previewed', ?)", batchId, EXPORT_IMPORTER, paths.map((path) => basename(path)).join(", ").slice(0, 400), iso());
      const projectOf = new Map();
      records.tx(() => {
        for (const project of found.projects) if (!project.starter) projectOf.set(project.oid, claudeProject(project, counts));
      });
      for (let i = 0; i < found.conversations.length; i += PER_STEP) {
        records.tx(() => {
          for (const c of found.conversations.slice(i, i + PER_STEP)) {
            const projectId = (c.projectOid && projectOf.get(c.projectOid)) || appProject(c.app);
            addConversation(c, projectId, batchId, counts);
          }
          records.event({ type: "import.export_part", summary: `Chats from your export came in: ${counts.chats} so far.`, data: { batchId, chats: counts.chats, messages: counts.messages } });
        });
        await tick();
      }
      // An area of claude.ai's memory belongs to the Conclavier project of its name.
      const squash = (name) => String(name ?? "").toLowerCase().replace(/[^a-z0-9]/g, "");
      const projects = db.all("SELECT id, name FROM projects WHERE archived_at IS NULL AND origin = 'local'");
      const projectByName = (names) => projects.find((row) => names.some((name) => squash(name) !== "" && squash(name) === squash(row.name)))?.id ?? null;
      const memories = found.memories((oid) => projectOf.get(oid) ?? null, projectByName);
      counts.memories = memories.length;
      if (memories.length > 0 && memoryImports) {
        try {
          memoryImports.bringIn({ extra: memories });
        } catch (error) {
          counts.problems.push(`claude.ai memory: ${String(error?.message ?? error).slice(0, 160)}`);
        }
      }
      records.tx(() => {
        db.run("UPDATE import_batches SET status = 'imported', report_json = ?, finished_at = ? WHERE id = ?", JSON.stringify({ ...counts, problems: counts.problems.length }), iso(), batchId);
        records.event({ type: "import.export_done", summary: `Your export was read: ${counts.chats} new chats, ${counts.grew} grown, ${counts.messages} messages, ${counts.memories} memory notes for sorting.`, data: { batchId, chats: counts.chats, messages: counts.messages, memories: counts.memories } });
      });
      last = { at: iso(), ...counts };
      return last;
    })().finally(() => {
      busy = null;
    });
    try {
      return { ok: true, ...(await busy) };
    } catch (error) {
      log(`bringing in an export failed: ${error?.message ?? error}`);
      throw new InputError(`The export could not be brought in: ${String(error?.message ?? error).slice(0, 200)}`);
    }
  }

  function state() {
    const chats = Object.fromEntries(Object.entries(SOURCE_APP).map(([app, source]) => [app, db.get("SELECT count(*) AS n FROM conversations c JOIN provenance p ON p.id = c.provenance_id WHERE p.source_app = ? AND c.archived_at IS NULL", source).n]));
    return { busy: busy !== null, last, chats };
  }

  // ---- Codex Desktop's chats on this computer (D309) -----------------------------------
  // Read on the person's press (Bring in, or Update once brought in): each
  // session file from where it was left; a file that is not a chat of the
  // person's is remembered as such and not read again.
  const readSoFar = () => records.setting("codex_sessions_read", {}) ?? {};
  let codexBusy = null;
  let codexLast = null;
  const firstSeen = new Map();
  function projectOfCwd(cwd) {
    if (typeof cwd !== "string" || cwd === "") return null;
    const linked = db.all("SELECT f.project_id, f.path FROM project_folders f JOIN projects p ON p.id = f.project_id WHERE p.archived_at IS NULL");
    return linked.find((row) => sameFolder(row.path, cwd))?.project_id ?? null;
  }
  function codexPreview() {
    const files = codexSessionFiles(codexHome);
    const read = readSoFar();
    // A file not read yet is counted by its first line only.
    // A chat is a thread: Codex keeps a long one in several files.
    const threads = new Set();
    for (const file of files) {
      if (!firstSeen.has(file.rel)) {
        const meta = read[file.rel]?.meta ?? firstRecordOf(file.path);
        firstSeen.set(file.rel, isPersonThread(meta) ? (meta.id ?? meta.session_id ?? file.rel) : null);
      }
      if (firstSeen.get(file.rel)) threads.add(firstSeen.get(file.rel));
    }
    const chats = threads.size;
    return {
      available: files.length > 0,
      files: files.length,
      chats,
      inHere: db.get("SELECT count(*) AS n FROM conversations c JOIN provenance p ON p.id = c.provenance_id WHERE p.source_app = 'codex'").n,
      pressed: records.setting("codex_sessions_pressed", null) !== null,
      busy: codexBusy !== null,
      last: codexLast,
    };
  }
  async function bringInCodex() {
    if (codexBusy) throw new InputError("Your Codex chats are being brought in already.");
    if (!codexHome) throw new InputError("Codex's chats cannot be read here.");
    records.setSetting("codex_sessions_pressed", iso());
    const counts = { files: 0, chats: 0, messages: 0, grew: 0, already: 0, hidden: 0, skipped: 0, madeNow: new Set(), grownNow: new Set() };
    codexBusy = (async () => {
      const files = codexSessionFiles(codexHome);
      const titles = codexTitles(codexHome);
      const batchId = newId("imb");
      db.run("INSERT INTO import_batches (id, source_kind, importer, importer_version, archive_path, status, started_at) VALUES (?, 'codex', ?, '1', NULL, 'previewed', ?)", batchId, EXPORT_IMPORTER, iso());
      for (const file of files) {
        const before = readSoFar()[file.rel] ?? null;
        if (before && (before.person === false || before.end >= file.size)) {
          if (before.person === false) counts.skipped += 1;
          continue;
        }
        counts.files += 1;
        let read;
        try {
          read = await readCodexSession(file.path, before?.end ?? 0, before?.meta ?? null);
        } catch (error) {
          log(`a Codex session could not be read: ${error?.message ?? error}`);
          continue;
        }
        const meta = read.meta ? { id: read.meta.id ?? read.meta.session_id ?? null, cwd: read.meta.cwd ?? null, timestamp: read.meta.timestamp ?? null, source: read.meta.source, thread_source: read.meta.thread_source } : null;
        records.tx(() => {
          if (read.person && meta?.id && read.messages.length > 0) {
            const projectId = projectOfCwd(meta.cwd) ?? appProject("codex");
            addConversation({ app: "codex", oid: meta.id, title: titles.get(meta.id) ?? null, createdAt: meta.timestamp, archived: file.archived, messages: read.messages }, projectId, batchId, counts);
          } else if (!read.person) counts.skipped += 1;
          records.setSetting("codex_sessions_read", { ...readSoFar(), [file.rel]: { end: read.end, person: read.person, meta } });
        });
        await tick();
      }
      records.tx(() => {
        db.run("UPDATE import_batches SET status = 'imported', report_json = ?, finished_at = ? WHERE id = ?", JSON.stringify({ ...counts, madeNow: undefined, grownNow: undefined }), iso(), batchId);
        records.event({ type: "import.codex_done", summary: `Your Codex chats were read: ${counts.chats} new, ${counts.grew} grown, ${counts.messages} messages.`, data: { batchId, chats: counts.chats, messages: counts.messages } });
      });
      const { madeNow, grownNow, ...plain } = counts;
      codexLast = { at: iso(), ...plain };
      return codexLast;
    })().finally(() => {
      codexBusy = null;
    });
    return codexBusy;
  }

  return { bringIn, state, working: () => busy !== null || codexBusy !== null, codexPreview, bringInCodex, codexWhenDone: () => codexBusy ?? Promise.resolve() };
}
