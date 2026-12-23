// Bringing in the person's Claude Code sessions (H6, D216 to D223).
//
// Every session on this computer becomes a conversation of a Conclavier
// project, and from then on it is Conclavier's own: it is read, searched and
// continued here. Claude Code's folder is only read, to bring in what is new
// in it: a session that grew is read on from where it was left; one that was
// written over is read again, into a conversation of its own. The first time
// is the person's press; after that, what is new comes in when the app
// starts, while "Keep them up to date" is on, and on the person's press.
//
// What is kept (copy.mjs): every message and step, each picture once, and a
// compressed copy of each of Claude Code's files. A line that looks like a
// password or a key is kept in that copy only: it is never shown or sent.

import { createReadStream, existsSync, readFileSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { createGunzip, deflateRawSync, gunzipSync, inflateRawSync } from "node:zlib";
import { looksSecret } from "../../domain/memory.mjs";
import { newId } from "../../store/ids.mjs";
import { copyWhole, createCopyPass, createPictureStore, linesFrom, pictureKind, picturesIn, strippedLine, tailOf } from "./copy.mjs";
import { itemsOf, peerText } from "./records.mjs";
import { OTHER, sameFolder, scan } from "./scan.mjs";
import { actOf, actsOf, carriedStep, helperLine, isHelperTool, stepLine } from "./steps.mjs";
import { isTaskTool, nextTasks } from "./tasks.mjs";
import { createHash } from "node:crypto";

export const IMPORTER = "hermesona.claude-code";
export const IMPORTER_VERSION = "2";
// Chats brought in before the new look are read again once from the kept copies (D226).
const LOOK_VERSION = 1;
export const SOURCE_APP = "claude-code";
export const HIDDEN_LINE = "[A line that looked like a password or key is kept only in the original copy.]";
const YIELD_MS = 25;
const TITLE_MAX = 160;
const PART_TEXT_MAX = 200_000;
const HELPER_REPORT_CARRIED = 600;
// Notes that end a reply: what comes after them is a new turn.
const BOUNDARY = new Set(["compact", "summary", "command", "output"]);

const tick = () => new Promise((resolve) => setImmediate(resolve));
const clip = (text, max) => {
  const one = String(text ?? "").replace(/\s+/g, " ").trim();
  return one.length > max ? `${one.slice(0, max - 1)}\u{2026}` : one;
};
const firstLine = (text) => String(text ?? "").split(/\r?\n/).find((line) => line.trim() !== "") ?? "";

// Each line that looks like a password, a key or a code is swapped for a
// line that says so. The original copy keeps it.
export function hideSecrets(text) {
  const value = String(text ?? "");
  if (!looksSecret(value)) return { text: value, hidden: 0 };
  let hidden = 0;
  const lines = value.split("\n").map((line) => {
    if (!looksSecret(line)) return line;
    hidden += 1;
    return HIDDEN_LINE;
  });
  return { text: lines.join("\n"), hidden };
}

export const pack = (text) => (text ? deflateRawSync(Buffer.from(text, "utf8")) : null);
const parseJson = (text, fallback) => {
  try {
    return text ? JSON.parse(text) : fallback;
  } catch {
    return fallback;
  }
};
export const unpack = (blob) => (blob ? inflateRawSync(Buffer.from(blob)).toString("utf8") : "");

// "claude-opus-5-5" reads "Opus 5.5".
export function modelLabel(model) {
  if (typeof model !== "string" || model === "") return null;
  const modern = /^claude-([a-z]+)-(\d+)(?:-(\d{1,2}))?(?:-|$)/.exec(model);
  if (modern) return `${modern[1][0].toUpperCase()}${modern[1].slice(1)} ${modern[2]}${modern[3] ? `.${modern[3]}` : ""}`;
  const older = /^claude-(\d)-(\d)-([a-z]+)/.exec(model);
  if (older) return `${older[3][0].toUpperCase()}${older[3].slice(1)} ${older[1]}.${older[2]}`;
  // A short name a helper was given ("sonnet"), as a name.
  if (/^[a-z]+$/.test(model)) return `${model[0].toUpperCase()}${model.slice(1)}`;
  return model;
}

export function createClaudeCodeImport({ db, records, root, store, ops, log = () => {}, now = () => new Date() }) {
  const iso = () => now().toISOString();
  const pictures = createPictureStore(join(store, "pictures"));
  const listeners = new Set();
  let running = null;
  // Set when the app closes: what is being read is left, and read again next time.
  let stopped = false;

  const emit = (event) => {
    for (const listener of listeners) {
      try {
        listener({ v: 1, kind: "import", ...event });
      } catch {
        // a listener's failure is its own
      }
    }
  };

  const setting = (key, fallback) => records.setting(key, fallback);
  // Off unless the person turns it on: since D304 the Update button brings new chats in.
  const auto = () => setting("claude_code_auto", false) === true;
  const sourceOf = (path) => db.get("SELECT * FROM import_sources WHERE path = ?", path) ?? null;
  // A name whose copy belongs to a chat that goes on in another folder is not
  // written over: the next free one is used (D362).
  function copyRel(path, again = 0) {
    const name = `${relative(root, path)}${again ? `.again-${again}` : ""}.gz`;
    const taken = existsSync(join(store, "copies", name)) && db.get("SELECT 1 AS y FROM import_sources WHERE copy_path = ? AND path <> ?", name, path);
    return taken ? copyRel(path, again + 1) : name;
  }

  // ---- projects ------------------------------------------------------------------
  // A group's project: the one made for it before, else the project whose
  // linked folder is the group's folder, else a new one.
  function existingProject(group) {
    const made = setting("claude_code_projects", {})?.[group.key];
    if (made) {
      const row = db.get("SELECT id, name FROM projects WHERE id = ? AND archived_at IS NULL AND origin = 'local'", made);
      if (row) return { ...row, made: true };
    }
    if (group.key === OTHER) return null;
    const linked = db.all("SELECT p.id, p.name, f.path FROM projects p JOIN project_folders f ON f.project_id = p.id WHERE p.archived_at IS NULL AND p.origin = 'local'");
    for (const link of group.links) {
      const found = linked.find((row) => sameFolder(row.path, link.path));
      if (found) return { id: found.id, name: found.name, made: false };
    }
    return null;
  }

  function projectFor(group, toLink) {
    const existing = existingProject(group);
    if (existing) return existing.id;
    const id = ops.newProject({ name: group.name });
    records.setSetting("claude_code_projects", { ...setting("claude_code_projects", {}), [group.key]: id });
    if (group.folder) toLink.push({ projectId: id, path: group.folder });
    return id;
  }

  // ---- what is on this computer ----------------------------------------------------
  function preview() {
    const found = scan(root);
    return {
      found: found.found,
      sessions: found.sessions,
      folders: found.folders.length,
      bytes: found.bytes,
      projects: found.projects.map((group) => {
        const existing = existingProject(group);
        return {
          key: group.key,
          name: existing?.name ?? group.name,
          other: group.key === OTHER,
          sessions: group.sessions,
          folders: group.folders.map((folder) => folder.path),
          first: group.first,
          last: group.last,
          existing: existing ? !existing.made : false,
          made: existing?.made === true,
        };
      }),
    };
  }

  // ---- reading a file --------------------------------------------------------------
  // A picture as the chat keeps it: its fingerprint, kind and kept file.
  function keptPicture(data, found) {
    let picture = found.get(data);
    if (!picture) {
      const kind = pictureKind(data);
      if (!kind) return null;
      const bytes = Buffer.from(data, "base64");
      picture = { data, bytes, sha256: createHash("sha256").update(bytes).digest("hex"), ext: kind.ext, mime: kind.mime };
    }
    const { path } = pictures.put(picture);
    return { sha256: picture.sha256, mime: picture.mime, ext: picture.ext, size: picture.bytes.length, path };
  }

  function withPictures(item, found) {
    if (item.kind === "person") return { ...item, pictures: item.pictures.map((each) => keptPicture(each.data, found)).filter(Boolean) };
    if (item.kind === "results") return { ...item, results: item.results.map((result) => ({ ...result, pictures: result.pictures.map((each) => keptPicture(each.data, found)).filter(Boolean) })) };
    return item;
  }

  // Reads a file from where it was left, keeps the copy of what it read, and
  // gives the items found. Nothing is recorded here.
  async function readOn(path, start, copyPath, keptSize) {
    const pass = createCopyPass(copyPath);
    const items = [];
    let lines = 0;
    let damaged = 0;
    let end = start;
    let rested = Date.now();
    try {
      for await (const { raw, end: after } of linesFrom(path, start)) {
        if (stopped) throw new Error("The app is closing.");
        let record = null;
        try {
          record = JSON.parse(raw.toString("utf8"));
        } catch {
          damaged += 1;
        }
        const found = record ? picturesIn(record) : [];
        const byData = new Map(found.map((picture) => [picture.data, picture]));
        pass.write(strippedLine(raw, found));
        if (record) for (const item of itemsOf(record)) items.push(withPictures(item, byData));
        lines += 1;
        end = after;
        if (running) running.bytesDone += after - (running.lastEnd ?? after);
        if (running) running.lastEnd = after;
        if (Date.now() - rested > YIELD_MS) {
          await tick();
          rested = Date.now();
        }
      }
      await pass.finish();
      if (lines === 0) {
        pass.drop();
        return { lines: 0, damaged: 0, end, items, copySize: keptSize };
      }
      const copySize = await pass.keep(keptSize);
      return { lines, damaged, end, items, copySize };
    } catch (error) {
      pass.drop();
      throw error;
    }
  }

  // ---- recording what was read -----------------------------------------------------
  // A helper's type and model, as Claude Code named them.
  function helperDetail({ type, model, effort } = {}) {
    const words = (value) => (typeof value === "string" && value.trim() ? value.trim().slice(0, 60) : null);
    return { type: words(type), model: words(model), effort: words(effort) };
  }
  function mergeHelperDetail(partId, meta) {
    const had = parseJson(db.get("SELECT detail FROM import_parts WHERE id = ?", partId)?.detail, {});
    const found = helperDetail({ type: meta.agentType, model: meta.model, effort: meta.effort });
    // The helper's own file names its model in full; the step that started it, in short.
    const merged = { type: had.type ?? found.type, model: found.model ?? had.model, effort: had.effort ?? found.effort };
    db.run("UPDATE import_parts SET detail = ? WHERE id = ?", JSON.stringify(merged), partId);
  }
  // The conversation's task list: where it stands now, and the part of each
  // reply that shows it as it was when that reply ended.
  function tasksKeeper(conversationId, addPart) {
    let items;
    const partOf = new Map();
    const current = () => {
      if (items === undefined) {
        const last = db.get("SELECT p.body FROM import_parts p JOIN messages m ON m.id = p.message_id WHERE m.conversation_id = ? AND p.kind = 'note' AND p.line = 'tasks' AND p.helper_of IS NULL ORDER BY m.seq DESC, p.position DESC LIMIT 1", conversationId);
        items = last ? parseJson(unpack(last.body), []) : [];
      }
      return items;
    };
    return {
      change(messageId, name, input, afterPartId = null) {
        const next = nextTasks(current(), name, input);
        if (!next) return;
        items = next;
        const text = JSON.stringify(next);
        let id = partOf.get(messageId) ?? db.get("SELECT id FROM import_parts WHERE message_id = ? AND kind = 'note' AND line = 'tasks' AND helper_of IS NULL", messageId)?.id;
        if (id) db.run("UPDATE import_parts SET body = ?, body_chars = ? WHERE id = ?", pack(text), text.length, id);
        else id = addPart({ messageId, kind: "note", line: "tasks", text, afterPartId });
        partOf.set(messageId, id);
      },
    };
  }

  function applyItems({ conversationId, projectId, helperPartId, items, cwd: startCwd }) {
    const counts = { messages: 0, steps: 0, pictures: 0, hidden: 0 };
    const touched = new Set();
    const titles = { custom: null, ai: null };
    let cwd = startCwd;
    let firstPerson = null;
    let lastAt = null;
    let seq = db.get("SELECT coalesce(max(seq), 0) AS n FROM messages WHERE conversation_id = ?", conversationId).n;
    const at = iso();

    // The reply that is open at the end of the chat, or the helper's reply.
    let reply = null;
    if (helperPartId) {
      reply = { id: db.get("SELECT message_id FROM import_parts WHERE id = ?", helperPartId).message_id, model: null };
    } else {
      const last = db.get("SELECT id, author_kind, origin, model_label FROM messages WHERE conversation_id = ? ORDER BY seq DESC LIMIT 1", conversationId);
      if (last?.author_kind === "participant" && last.origin === "import") reply = { id: last.id, model: last.model_label };
    }

    const positions = new Map();
    const nextPosition = (messageId, helperOf) => {
      const key = `${messageId}|${helperOf ?? ""}`;
      if (!positions.has(key)) positions.set(key, db.get("SELECT coalesce(max(position), -1) + 1 AS n FROM import_parts WHERE message_id = ? AND helper_of IS ?", messageId, helperOf ?? null).n);
      const position = positions.get(key);
      positions.set(key, position + 1);
      return position;
    };
    const tools = new Map();
    const toolPart = (toolUseId) => {
      if (!toolUseId) return null;
      if (tools.has(toolUseId)) return tools.get(toolUseId);
      const row = db.get("SELECT p.id, p.message_id, p.helper_of FROM import_parts p JOIN messages m ON m.id = p.message_id WHERE p.tool_use_id = ? AND m.conversation_id = ? AND p.kind IN ('step','helper') LIMIT 1", toolUseId, conversationId);
      const found = row ? { id: row.id, messageId: row.message_id, helperOf: row.helper_of } : null;
      if (found) tools.set(toolUseId, found);
      return found;
    };
    const assets = new Map();
    // A picture the person pasted is one of the project's files; one Claude
    // was shown by a tool belongs to its chat only.
    const assetFor = (picture, mine) => {
      const key = `${picture.sha256}|${mine ? 1 : 0}`;
      if (assets.has(key)) return assets.get(key);
      const found = db.get("SELECT id FROM assets WHERE conversation_id = ? AND sha256 = ? AND origin = 'import' AND (project_id IS NULL) = ? LIMIT 1", conversationId, picture.sha256, mine ? 0 : 1);
      let id = found?.id;
      if (!id) {
        id = newId("ast");
        db.run(
          "INSERT INTO assets (id, project_id, conversation_id, kind, display_name, description, storage, path, media_kind, mime, size_bytes, sha256, status, status_checked_at, origin, created_at, updated_at) VALUES (?, ?, ?, 'attachment', ?, '', 'managed', ?, 'image', ?, ?, ?, 'available', ?, 'import', ?, ?)",
          id,
          mine ? projectId : null,
          conversationId,
          `${mine ? "Your picture" : "Picture"} ${picture.sha256.slice(0, 8)}.${picture.ext}`,
          picture.path,
          picture.mime,
          picture.size,
          picture.sha256,
          at,
          at,
          at,
        );
      }
      assets.set(key, id);
      return id;
    };
    const addMessage = ({ kind, label, model = null, body = "", meta, when }) => {
      seq += 1;
      const id = newId("msg");
      db.run(
        "INSERT INTO messages (id, conversation_id, seq, author_kind, author_label, model_label, body, meta_json, delivery, origin, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'imported', 'import', ?)",
        id,
        conversationId,
        seq,
        kind,
        label,
        model,
        body,
        JSON.stringify(meta),
        when ?? at,
      );
      counts.messages += 1;
      return id;
    };
    const addPart = ({ messageId, helperOf = null, kind, toolUseId = null, line = "", text = null, ok = null, assetId = null, hidden = 0, detail = null }) => {
      const id = newId("prt");
      db.run(
        "INSERT INTO import_parts (id, message_id, helper_of, position, kind, tool_use_id, line, body, body_chars, ok, asset_id, hidden_lines, detail, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        id,
        messageId,
        helperOf,
        nextPosition(messageId, helperOf),
        kind,
        toolUseId,
        line,
        text ? pack(text) : null,
        text ? text.length : 0,
        ok,
        assetId,
        hidden,
        detail ? JSON.stringify(detail) : null,
        at,
      );
      counts.hidden += hidden;
      return id;
    };
    // How long Claude thought: from its thinking to what came next.
    let thinking = null;
    const thoughtEnds = (when) => {
      if (!thinking || !when) return;
      const seconds = Math.round((Date.parse(when) - Date.parse(thinking.at)) / 1000);
      if (Number.isFinite(seconds) && seconds >= 0) db.run("UPDATE import_parts SET detail = ? WHERE id = ?", JSON.stringify({ seconds }), thinking.id);
      thinking = null;
    };
    // The task list, as it stands, kept with the reply in which it changed.
    const tasks = tasksKeeper(conversationId, addPart);
    const openReply = (when, model) => {
      if (!reply) {
        reply = { id: addMessage({ kind: "participant", label: "Claude", model: modelLabel(model), meta: { cc: "reply" }, when }), model };
      } else if (!reply.model && model) {
        db.run("UPDATE messages SET model_label = ? WHERE id = ?", modelLabel(model), reply.id);
        reply.model = model;
      }
      touched.add(reply.id);
      return reply.id;
    };

    for (const item of items) {
      if (item.at) lastAt = item.at;
      if (item.at && thinking && item.at !== thinking.at) thoughtEnds(item.at);
      switch (item.kind) {
        case "cwd":
          cwd = item.cwd;
          break;
        case "title":
          titles[item.from] = item.title;
          break;
        case "person": {
          const shown = hideSecrets(item.text);
          if (helperPartId) {
            addPart({ messageId: reply.id, helperOf: helperPartId, kind: "asked", text: shown.text, hidden: shown.hidden });
            break;
          }
          reply = null;
          if (firstPerson === null && shown.text.trim()) firstPerson = shown.text;
          counts.hidden += shown.hidden;
          const id = addMessage({ kind: "person", label: "You", body: shown.text, meta: { cc: "person", ...(item.queued ? { queued: true } : {}), ...(shown.hidden ? { hidden: shown.hidden } : {}) }, when: item.at });
          item.pictures.forEach((picture, index) => {
            db.run("INSERT OR IGNORE INTO message_assets (message_id, asset_id, position) VALUES (?, ?, ?)", id, assetFor(picture, true), index);
            counts.pictures += 1;
          });
          break;
        }
        case "note": {
          const shown = hideSecrets(item.text);
          if (helperPartId) {
            addPart({ messageId: reply.id, helperOf: helperPartId, kind: "note", line: item.note, text: shown.text, hidden: shown.hidden });
          } else if (reply && !BOUNDARY.has(item.note)) {
            addPart({ messageId: reply.id, kind: "note", line: item.note, text: shown.text, hidden: shown.hidden });
          } else {
            reply = null;
            counts.hidden += shown.hidden;
            addMessage({ kind: "system", label: "Claude Code", body: shown.text, meta: { cc: "note", note: item.note }, when: item.at });
          }
          break;
        }
        case "reply": {
          const messageId = helperPartId ? reply.id : openReply(item.at, item.model);
          const helperOf = helperPartId ?? null;
          for (const block of item.blocks) {
            if (block.type === "text" || block.type === "thinking") {
              if (!block.text.trim()) continue;
              const shown = hideSecrets(block.text);
              const id = addPart({ messageId, helperOf, kind: block.type, text: shown.text, hidden: shown.hidden });
              if (block.type === "thinking" && item.at) thinking = { id, at: item.at };
            } else if (block.type === "tool_use") {
              const helper = isHelperTool(block.name);
              const shown = hideSecrets(helper ? helperLine(block.input) : stepLine(block.name, block.input, cwd));
              const detail = helper ? helperDetail({ type: block.input?.subagent_type, model: block.input?.model }) : null;
              const id = addPart({ messageId, helperOf, kind: helper ? "helper" : "step", toolUseId: block.id, line: shown.text, hidden: shown.hidden, detail });
              if (block.id) tools.set(block.id, { id, messageId, helperOf });
              if (!helper) counts.steps += 1;
              if (!helperOf && isTaskTool(block.name)) tasks.change(messageId, block.name, block.input);
            } else {
              addPart({ messageId, helperOf, kind: "note", line: "other", text: `A part of the reply this app does not show (${block.what}). It is in the original copy.` });
            }
          }
          touched.add(messageId);
          break;
        }
        case "results":
          for (const result of item.results) {
            let part = toolPart(result.toolUseId);
            if (!part) {
              // A result whose step is not in what was kept.
              const messageId = helperPartId ? reply.id : openReply(item.at, null);
              const helperOf = helperPartId ?? null;
              const id = addPart({ messageId, helperOf, kind: "step", toolUseId: result.toolUseId, line: "A step whose start Claude Code did not keep" });
              part = { id, messageId, helperOf };
              if (result.toolUseId) tools.set(result.toolUseId, part);
            }
            const shown = hideSecrets(result.text);
            db.run("UPDATE import_parts SET body = ?, body_chars = ?, ok = ?, hidden_lines = hidden_lines + ? WHERE id = ?", pack(shown.text), shown.text.length, result.ok ? 1 : 0, shown.hidden, part.id);
            counts.hidden += shown.hidden;
            for (const picture of result.pictures) {
              addPart({ messageId: part.messageId, helperOf: part.helperOf, kind: "picture", toolUseId: result.toolUseId, assetId: assetFor(picture, false) });
              counts.pictures += 1;
            }
            touched.add(part.messageId);
          }
          break;
        default:
          break;
      }
    }
    for (const messageId of touched) db.run("UPDATE messages SET body = ? WHERE id = ?", carriedBody(messageId), messageId);
    return { counts, titles, cwd, firstPerson, lastAt };
  }

  // What an AI is told of an imported reply: its words, and each step as one
  // line, in the order they happened. Claude's thinking, the steps' results
  // and the pictures stay in the chat.
  function carriedBody(messageId) {
    const rows = db.all("SELECT kind, line, body, ok FROM import_parts WHERE message_id = ? AND helper_of IS NULL AND kind IN ('text','step','helper') ORDER BY position", messageId);
    const pieces = [];
    let steps = [];
    const flush = () => {
      if (steps.length) pieces.push(steps.join("\n"));
      steps = [];
    };
    for (const row of rows) {
      if (row.kind === "text") {
        flush();
        pieces.push(unpack(row.body));
      } else if (row.kind === "step") {
        steps.push(carriedStep(row.line, row.ok === null ? null : row.ok === 1));
      } else {
        const report = unpack(row.body);
        steps.push(`[helper] ${row.line}${report ? `: ${clip(report, HELPER_REPORT_CARRIED)}` : ""}`);
      }
    }
    flush();
    return pieces.join("\n\n");
  }

  // ---- one session -----------------------------------------------------------------
  function upsertSource(row) {
    db.run(
      `INSERT INTO import_sources (path, kind, session_id, batch_id, conversation_id, helper_part_id, size_read, tail_sha256, copy_path, copy_size, lines_read, lines_damaged, cwd, title_from, title_set, state, imported_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (path) DO UPDATE SET kind = excluded.kind, batch_id = excluded.batch_id, conversation_id = excluded.conversation_id, helper_part_id = excluded.helper_part_id, size_read = excluded.size_read, tail_sha256 = excluded.tail_sha256, copy_path = excluded.copy_path, copy_size = excluded.copy_size, lines_read = excluded.lines_read, lines_damaged = excluded.lines_damaged, cwd = excluded.cwd, title_from = excluded.title_from, title_set = excluded.title_set, state = excluded.state, updated_at = excluded.updated_at`,
      row.path,
      row.kind,
      row.session_id,
      row.batch_id,
      row.conversation_id ?? null,
      row.helper_part_id ?? null,
      row.size_read,
      row.tail_sha256 ?? null,
      row.copy_path ?? null,
      row.copy_size ?? 0,
      row.lines_read ?? 0,
      row.lines_damaged ?? 0,
      row.cwd ?? null,
      row.title_from ?? null,
      row.title_set ?? null,
      row.state,
      row.imported_at,
      row.updated_at,
    );
  }

  // A session is known by its id as well as by its file (D362): Claude Code
  // moves a session's file when its folder is moved, and a folder copied whole
  // has the session a second time. Gives true where this file has nothing
  // that is not in already; a session that goes on here is known by this file
  // from now on, and what it was read to is kept.
  function inElsewhere(session) {
    if (sourceOf(session.path)) return false;
    for (const known of db.all("SELECT * FROM import_sources WHERE kind = 'session' AND session_id = ? AND state = 'in' AND conversation_id IS NOT NULL ORDER BY updated_at DESC, rowid DESC", session.id)) {
      if (!existsSync(known.path)) {
        followTo(known.path, session.path, session.id);
        return false;
      }
      const both = Math.min(session.size, known.size_read);
      if (both === 0 || tailOf(session.path, both) !== (both === known.size_read ? known.tail_sha256 : tailOf(known.path, both))) continue;
      if (session.size <= known.size_read) return true;
      if (statSync(known.path).size > known.size_read) continue;
      followTo(known.path, session.path, session.id);
      return false;
    }
    return false;
  }
  function followTo(oldPath, newPath, sessionId) {
    const [from, to] = [oldPath, newPath].map((path) => path.replace(/\.jsonl$/, ""));
    records.tx(() => {
      for (const { path } of db.all("SELECT path FROM import_sources WHERE session_id = ?", sessionId)) {
        if (path !== oldPath && !path.startsWith(`${from}${sep}`)) continue;
        db.run("UPDATE OR IGNORE import_sources SET path = ? WHERE path = ?", `${to}${path.slice(from.length)}`, path);
      }
    });
  }

  // Where a file is to be read from: where it was left, if it only grew.
  const nextCopy = (source) => 1 + Number(/\.again-(\d+)\.gz$/.exec(source.copy_path ?? "")?.[1] ?? 0);
  function readFrom(source, path) {
    if (!source || source.state !== "in") return { start: 0, again: source ? 1 : 0 };
    const size = statSync(path).size;
    if (size < source.size_read || (source.size_read > 0 && tailOf(path, source.size_read) !== source.tail_sha256)) return { start: 0, again: nextCopy(source) };
    return { start: source.size_read, again: null };
  }

  async function importSession(session, group, batchId, toLink) {
    const summary = { messages: 0, steps: 0, pictures: 0, hidden: 0, damaged: 0, title: null, conversationId: null, grew: false, again: false };
    const source = sourceOf(session.path);
    const { start, again } = readFrom(source, session.path);
    const copy = again === null ? source.copy_path : copyRel(session.path, again);
    const read = await readOn(session.path, start, join(store, "copies", copy), again === null ? source.copy_size : 0);
    let conversationId = again === null ? source.conversation_id : null;
    // A session with no whole line yet (just started, or left empty) makes no
    // chat and no project: it comes in once something is in it.
    if (read.lines === 0 && !conversationId) return { ...summary, empty: true };
    // What a chat already in has more of stays in the chat's own project.
    const projectId = conversationId ? (db.get("SELECT project_id FROM conversations WHERE id = ?", conversationId)?.project_id ?? null) : projectFor(group, toLink);
    if (read.lines > 0 || !conversationId) {
      records.tx(() => {
        const at = iso();
        const firstAt = read.items.find((item) => item.at)?.at ?? new Date(session.mtimeMs).toISOString();
        if (!conversationId) {
          const provenanceId = newId("prv");
          db.run("INSERT INTO provenance (id, kind, source_app, source_ref, import_batch_id, original_id, original_created_at, fidelity, created_at) VALUES (?, 'import', ?, ?, ?, ?, ?, 'complete', ?)", provenanceId, SOURCE_APP, session.path, batchId, session.id, firstAt, at);
          conversationId = ops.newConversation({ projectId, title: "Claude Code session", at: firstAt, provenanceId });
        }
        const applied = applyItems({ conversationId, projectId, helperPartId: null, items: read.items, cwd: source?.cwd ?? null });
        // The title: the one the person gave it in Claude Code, else Claude
        // Code's own, else the person's first words; never over a title the
        // person gave it here.
        const conversation = db.get("SELECT title, updated_at FROM conversations WHERE id = ?", conversationId);
        const before = again === null ? source : null;
        const renamedHere = before?.title_set && conversation.title !== before.title_set;
        let title = null;
        let from = before?.title_from ?? null;
        if (!renamedHere) {
          if (applied.titles.custom) [title, from] = [applied.titles.custom, "custom"];
          else if (applied.titles.ai && from !== "custom") [title, from] = [applied.titles.ai, "ai"];
          else if (!from && applied.firstPerson) [title, from] = [firstLine(applied.firstPerson), "first"];
        }
        title = title ? clip(hideSecrets(title).text, TITLE_MAX) : null;
        const lastAt = applied.lastAt && applied.lastAt > conversation.updated_at ? applied.lastAt : conversation.updated_at;
        db.run("UPDATE conversations SET title = coalesce(?, title), updated_at = ? WHERE id = ?", title, lastAt, conversationId);
        upsertSource({
          path: session.path,
          kind: "session",
          session_id: session.id,
          batch_id: batchId,
          conversation_id: conversationId,
          size_read: read.end,
          tail_sha256: tailOf(session.path, read.end),
          copy_path: copy,
          copy_size: read.copySize,
          lines_read: (again === null ? source.lines_read : 0) + read.lines,
          lines_damaged: (again === null ? source.lines_damaged : 0) + read.damaged,
          cwd: applied.cwd,
          title_from: title ? from : (before?.title_from ?? null),
          title_set: title ?? before?.title_set ?? db.get("SELECT title FROM conversations WHERE id = ?", conversationId).title,
          state: "in",
          imported_at: before?.imported_at ?? at,
          updated_at: at,
        });
        Object.assign(summary, applied.counts, { damaged: read.damaged, conversationId, grew: again === null, again: Boolean(again) });
        summary.title = db.get("SELECT title FROM conversations WHERE id = ?", conversationId).title;
        if (read.lines > 0) {
          records.event({
            origin: "import",
            type: again === null ? "import.session_grew" : "import.session",
            projectId,
            conversationId,
            subjectId: conversationId,
            summary: again === null
              ? `\u{201c}${summary.title}\u{201d} had more in Claude Code: ${plural(applied.counts.messages, "message")}, ${plural(applied.counts.steps, "step")} and ${plural(applied.counts.pictures, "picture")} came in.`
              : `Your Claude Code session \u{201c}${summary.title}\u{201d} was brought in${again ? " again, as it was written over in Claude Code" : ""}: ${plural(applied.counts.messages, "message")}, ${plural(applied.counts.steps, "step")}, ${plural(applied.counts.pictures, "picture")}${read.damaged ? `; ${plural(read.damaged, "damaged line")} skipped and kept in the copy` : ""}. Claude Code's file was only read.`,
            data: { sessionId: session.id, lines: read.lines, damaged: read.damaged, hidden: applied.counts.hidden },
          });
        }
      });
    }
    summary.conversationId = conversationId;

    // The session's helpers, after the session, parents before their own helpers.
    const helpers = session.files
      .filter((file) => file.path.endsWith(".jsonl") && file.path.split(sep).at(-2) === "subagents")
      .map((file) => ({ ...file, meta: metaOf(file.path) }))
      .sort((a, b) => (a.meta.spawnDepth ?? 1) - (b.meta.spawnDepth ?? 1));
    for (const helper of helpers) {
      const counts = await importHelper(helper, session, conversationId, batchId);
      summary.steps += counts.steps;
      summary.pictures += counts.pictures;
    }
    // Every other file of the session, kept whole.
    for (const file of session.files) {
      if (helpers.some((helper) => helper.path === file.path)) continue;
      const signature = `${file.size}:${Math.round(file.mtimeMs)}`;
      const kept = sourceOf(file.path);
      if (kept?.tail_sha256 === signature) continue;
      const copyPath = copyRel(file.path);
      const size = await copyWhole(file.path, join(store, "copies", copyPath));
      const at = iso();
      upsertSource({ path: file.path, kind: "file", session_id: session.id, batch_id: batchId, conversation_id: conversationId, size_read: file.size, tail_sha256: signature, copy_path: copyPath, copy_size: size, state: "in", imported_at: kept?.imported_at ?? at, updated_at: at });
    }
    return summary;
  }

  function metaOf(helperPath) {
    try {
      const meta = JSON.parse(readFileSync(helperPath.replace(/\.jsonl$/, ".meta.json"), "utf8"));
      return meta && typeof meta === "object" ? meta : {};
    } catch {
      return {};
    }
  }

  async function importHelper(helper, session, conversationId, batchId) {
    const source = sourceOf(helper.path);
    const startedBy = (id) => (typeof helper.meta.toolUseId === "string" ? (db.get("SELECT p.id FROM import_parts p JOIN messages m ON m.id = p.message_id WHERE p.tool_use_id = ? AND m.conversation_id = ? AND p.kind = 'helper' LIMIT 1", helper.meta.toolUseId, id)?.id ?? null) : null);
    let from = readFrom(source, helper.path);
    // A session that was written over is a chat of its own, and its helpers
    // are read whole into it: the first chat keeps what it has of them. One
    // that has nothing new and that no step of the new chat started is the
    // first chat's only (D362).
    if (source && source.conversation_id !== conversationId) {
      if (from.again === null && from.start === statSync(helper.path).size && !startedBy(conversationId)) return { steps: 0, pictures: 0 };
      from = { start: 0, again: nextCopy(source) };
    }
    const { start, again } = from;
    const copy = again === null ? source.copy_path : copyRel(helper.path, again);
    const read = await readOn(helper.path, start, join(store, "copies", copy), again === null ? source.copy_size : 0);
    if (read.lines === 0 && source && again === null) return { steps: 0, pictures: 0 };
    let counts = { steps: 0, pictures: 0 };
    records.tx(() => {
      const at = iso();
      // The helper's place in the chat: the step that started it, else the end of the chat.
      let helperPartId = again === null ? source.helper_part_id : null;
      if (!helperPartId) {
        helperPartId = startedBy(conversationId);
        if (helperPartId) mergeHelperDetail(helperPartId, helper.meta);
      }
      if (!helperPartId) {
        let messageId = db.get("SELECT id FROM messages WHERE conversation_id = ? AND author_kind = 'participant' AND origin = 'import' ORDER BY seq DESC LIMIT 1", conversationId)?.id;
        if (!messageId) {
          const seq = db.get("SELECT coalesce(max(seq), 0) + 1 AS n FROM messages WHERE conversation_id = ?", conversationId).n;
          messageId = newId("msg");
          db.run("INSERT INTO messages (id, conversation_id, seq, author_kind, author_label, body, meta_json, delivery, origin, created_at) VALUES (?, ?, ?, 'participant', 'Claude', '', ?, 'imported', 'import', ?)", messageId, conversationId, seq, JSON.stringify({ cc: "reply" }), at);
        }
        helperPartId = newId("prt");
        const position = db.get("SELECT coalesce(max(position), -1) + 1 AS n FROM import_parts WHERE message_id = ? AND helper_of IS NULL", messageId).n;
        db.run("INSERT INTO import_parts (id, message_id, position, kind, tool_use_id, line, detail, created_at) VALUES (?, ?, ?, 'helper', ?, ?, ?, ?)", helperPartId, messageId, position, typeof helper.meta.toolUseId === "string" ? helper.meta.toolUseId : null, clip(hideSecrets(`${helper.meta.agentType ? `${helper.meta.agentType} \u{b7} ` : ""}${helper.meta.description ?? "A helper"}`).text, 160), JSON.stringify(helperDetail({ type: helper.meta.agentType, model: helper.meta.model, effort: helper.meta.effort })), at);
      }
      const applied = read.lines > 0 ? applyItems({ conversationId, projectId: null, helperPartId, items: read.items, cwd: null }) : { counts: { steps: 0, pictures: 0 } };
      counts = applied.counts;
      upsertSource({
        path: helper.path,
        kind: "helper",
        session_id: session.id,
        batch_id: batchId,
        conversation_id: conversationId,
        helper_part_id: helperPartId,
        size_read: read.end,
        tail_sha256: tailOf(helper.path, read.end),
        copy_path: copy,
        copy_size: read.copySize,
        lines_read: (again === null ? source.lines_read : 0) + read.lines,
        lines_damaged: (again === null ? source.lines_damaged : 0) + read.damaged,
        state: "in",
        imported_at: source?.imported_at ?? at,
        updated_at: at,
      });
    });
    return counts;
  }

  // ---- a whole pass ----------------------------------------------------------------
  // Whether anything of a session is new since it was read.
  function hasNews(session) {
    const source = sourceOf(session.path);
    if (!source || source.state !== "in" || source.size_read !== session.size) return true;
    for (const file of session.files) {
      const kept = sourceOf(file.path);
      if (!kept) return true;
      if (kept.kind === "file" ? kept.tail_sha256 !== `${file.size}:${Math.round(file.mtimeMs)}` : kept.size_read !== file.size) return true;
    }
    return false;
  }

  // Brings in what is new, newest first. `why` is "press" or "start".
  function start(why = "press") {
    if (running) return { ok: false, code: "busy", message: "Your Claude Code chats are already being brought in." };
    if (!existsSync(root)) return { ok: false, code: "not_found", message: "There is no Claude Code folder on this computer." };
    // The person's press is kept at once: if the app closes part way, what
    // is left comes in when it starts again.
    if (why === "press" && setting("claude_code_pressed", null) === null) records.setSetting("claude_code_pressed", iso());
    running = { why, done: 0, total: 0, bytesDone: 0, bytesTotal: 0, startedAt: Date.now(), current: null, lastEnd: null };
    const promise = run().finally(() => {
      running = null;
    });
    promise.catch(() => {});
    return { ok: true, promise };
  }

  // ---- the new look for chats already in (D226) --------------------------------------
  // Once, from Conclavier's own copies (never from Claude Code's folder): each
  // helper's type and model, how long Claude thought, and the task list as it
  // stood after each reply. Nothing that was there is changed or taken away.
  async function refreshLook() {
    if (Number(setting("claude_code_look", 0)) >= LOOK_VERSION) return { ok: true, sessions: 0 };
    const sources = db.all("SELECT * FROM import_sources WHERE kind = 'session' AND state = 'in' AND conversation_id IS NOT NULL ORDER BY rowid");
    let done = 0;
    let failed = 0;
    for (const source of sources) {
      if (stopped) return { ok: false, stopped: true };
      // A session that was empty when it came in has no copy, and nothing to show.
      if (!source.copy_path || !existsSync(join(store, "copies", source.copy_path))) continue;
      try {
        const items = await itemsFromCopy(source.copy_path);
        const helpers = db.all("SELECT path, helper_part_id FROM import_sources WHERE kind = 'helper' AND session_id = ? AND conversation_id = ? AND helper_part_id IS NOT NULL", source.session_id, source.conversation_id);
        records.tx(() => {
          lookFromItems(source.conversation_id, items);
          for (const helper of helpers) {
            const metaCopy = sourceOf(helper.path.replace(/\.jsonl$/, ".meta.json"))?.copy_path;
            const meta = metaCopy ? parseJson(readCopy(metaCopy), {}) : {};
            if (meta && typeof meta === "object") mergeHelperDetail(helper.helper_part_id, meta);
          }
        });
        done += 1;
      } catch (error) {
        failed += 1;
        log(`an imported chat could not be given the new look: ${error?.message ?? error}`);
      }
      await tick();
    }
    // One that could not be read is tried again at the next start.
    if (failed === 0) records.setSetting("claude_code_look", LOOK_VERSION);
    return { ok: failed === 0, sessions: done, failed };
  }
  const readCopy = (copyPath) => gunzipSync(readFileSync(join(store, "copies", copyPath))).toString("utf8");
  // Line by line: a long session's copy is larger than one string can be.
  async function itemsFromCopy(copyPath) {
    const items = [];
    let held = "";
    let rested = Date.now();
    const take = (line) => {
      if (!line.trim()) return;
      try {
        items.push(...itemsOf(JSON.parse(line)));
      } catch {
        // a damaged line: skipped here, as when it came in
      }
    };
    for await (const chunk of createReadStream(join(store, "copies", copyPath)).pipe(createGunzip().setEncoding("utf8"))) {
      const text = held + chunk;
      const lines = text.split("\n");
      held = lines.pop();
      for (const line of lines) take(line);
      if (Date.now() - rested > YIELD_MS) {
        await tick();
        rested = Date.now();
      }
    }
    take(held);
    return items;
  }
  // The same walk as when the chat came in, matching what is already there:
  // a step or helper by its tool id, Claude's thinking in the order it came.
  function lookFromItems(conversationId, items) {
    const thoughts = db.all("SELECT p.id, p.body_chars FROM import_parts p JOIN messages m ON m.id = p.message_id WHERE m.conversation_id = ? AND p.kind = 'thinking' AND p.helper_of IS NULL ORDER BY m.seq, p.position", conversationId);
    let nextThought = 0;
    let thinking = null;
    const byTool = (toolUseId) => (toolUseId ? db.get("SELECT p.id, p.message_id FROM import_parts p JOIN messages m ON m.id = p.message_id WHERE p.tool_use_id = ? AND m.conversation_id = ? AND p.helper_of IS NULL AND p.kind IN ('step','helper') LIMIT 1", toolUseId, conversationId) : null);
    // Where it would have been had it come in with the new look: right after
    // the step that first changed it in that reply.
    const addTasksPart = ({ messageId, kind, line, text, afterPartId }) => {
      const id = newId("prt");
      const after = afterPartId ? db.get("SELECT position FROM import_parts WHERE id = ?", afterPartId)?.position : null;
      let position;
      if (after === null || after === undefined) position = db.get("SELECT coalesce(max(position), -1) + 1 AS n FROM import_parts WHERE message_id = ? AND helper_of IS NULL", messageId).n;
      else {
        db.run("UPDATE import_parts SET position = position + 1 WHERE message_id = ? AND helper_of IS NULL AND position > ?", messageId, after);
        position = after + 1;
      }
      db.run("INSERT INTO import_parts (id, message_id, helper_of, position, kind, line, body, body_chars, created_at) VALUES (?, ?, NULL, ?, ?, ?, ?, ?, ?)", id, messageId, position, kind, line, pack(text), text.length, iso());
      return id;
    };
    db.run("DELETE FROM import_parts WHERE kind = 'note' AND line = 'tasks' AND message_id IN (SELECT id FROM messages WHERE conversation_id = ?)", conversationId);
    const tasks = tasksKeeper(conversationId, addTasksPart);
    for (const item of items) {
      if (item.at && thinking && item.at !== thinking.at) {
        const seconds = Math.round((Date.parse(item.at) - Date.parse(thinking.at)) / 1000);
        if (Number.isFinite(seconds) && seconds >= 0) db.run("UPDATE import_parts SET detail = ? WHERE id = ?", JSON.stringify({ seconds }), thinking.id);
        thinking = null;
      }
      if (item.kind !== "reply") continue;
      for (const block of item.blocks) {
        if (block.type === "thinking") {
          if (!block.text.trim()) continue;
          const part = thoughts[nextThought];
          // Matched by order and length; once they part ways, no more are matched.
          if (part && part.body_chars === hideSecrets(block.text).text.length) {
            nextThought += 1;
            if (item.at) thinking = { id: part.id, at: item.at };
          } else {
            nextThought = thoughts.length;
          }
        } else if (block.type === "tool_use") {
          const part = byTool(block.id);
          if (!part) continue;
          if (isHelperTool(block.name)) {
            const had = parseJson(db.get("SELECT detail FROM import_parts WHERE id = ?", part.id)?.detail, {});
            const found = helperDetail({ type: block.input?.subagent_type, model: block.input?.model });
            db.run("UPDATE import_parts SET detail = ? WHERE id = ?", JSON.stringify({ type: had.type ?? found.type, model: had.model ?? found.model, effort: had.effort ?? null }), part.id);
          } else if (isTaskTool(block.name)) {
            tasks.change(part.message_id, block.name, block.input, part.id);
          }
        }
      }
    }
  }

  async function run() {
    const why = running.why;
    await refreshLook();
    const found = scan(root);
    const groupOf = new Map();
    for (const group of found.projects) for (const folder of group.folders) groupOf.set(folder.name, group);
    const todo = found.folders
      .flatMap((folder) => folder.sessions.map((session) => ({ ...session, folder })))
      .filter((session) => !inElsewhere(session) && hasNews(session))
      // What is in already goes on first: a copy of a session that grew has
      // nothing of its own then (D362).
      .sort((a, b) => Number(Boolean(sourceOf(b.path))) - Number(Boolean(sourceOf(a.path))) || b.mtimeMs - a.mtimeMs);
    running.total = todo.length;
    running.bytesTotal = todo.reduce((sum, session) => sum + session.bytes, 0);
    const first = setting("claude_code_last", null) === null;
    if (todo.length === 0) {
      if (why === "press") records.setSetting("claude_code_last", { at: iso(), sessions: countSessions() });
      emit({ state: "done", done: 0, total: 0, found: 0 });
      return { sessions: 0 };
    }
    const batchId = newId("imb");
    db.run("INSERT INTO import_batches (id, source_kind, importer, importer_version, archive_path, status, started_at) VALUES (?, 'claude-code', ?, ?, ?, 'failed', ?)", batchId, IMPORTER, IMPORTER_VERSION, root, iso());
    emit({ state: "running", done: 0, total: todo.length });
    const toLink = [];
    const totals = { sessions: 0, grew: 0, messages: 0, steps: 0, pictures: 0, failed: 0 };
    for (const session of todo) {
      if (stopped) return { stopped: true };
      running.current = { session: session.id };
      running.lastEnd = null;
      try {
        // The same session may have come in from another folder just now.
        if (inElsewhere(session)) {
          running.done += 1;
          continue;
        }
        const done = await importSession(session, groupOf.get(session.folder.name), batchId, toLink);
        if (!done.empty) totals[done.grew ? "grew" : "sessions"] += 1;
        totals.messages += done.messages;
        totals.steps += done.steps;
        totals.pictures += done.pictures;
        running.current = { title: done.title, project: projectName(done.conversationId) };
      } catch (error) {
        if (stopped) return { stopped: true };
        totals.failed += 1;
        log(`a Claude Code session could not be brought in: ${error?.stack ?? error}`);
        try {
          records.event({ origin: "import", type: "import.session_failed", summary: `A Claude Code session could not be brought in (${clip(error?.message ?? String(error), 200)}). Nothing of it was kept; it is tried again next time.`, data: { sessionId: session.id } });
        } catch {
          // the ledger line could not be written; the log has it
        }
      }
      running.done += 1;
      running.bytesDone = Math.max(running.bytesDone, todo.slice(0, running.done).reduce((sum, each) => sum + each.bytes, 0));
      emit({ state: "running", done: running.done, total: running.total, current: running.current, left: leftSeconds() });
      await tick();
    }
    // A new project gets its folder linked, where the folder is a project's.
    for (const link of toLink) {
      if (stopped) return { stopped: true };
      try {
        await ops.linkFolder(link.projectId, link.path);
      } catch (error) {
        log(`a folder could not be linked to a project made for Claude Code chats: ${error?.message ?? error}`);
      }
    }
    const report = { ...totals, why };
    db.run("UPDATE import_batches SET status = ?, report_json = ?, finished_at = ? WHERE id = ?", totals.failed === todo.length ? "failed" : "imported", JSON.stringify(report), iso(), batchId);
    records.setSetting("claude_code_last", { at: iso(), sessions: countSessions() });
    if (totals.sessions + totals.grew > 0) {
      records.event({
        origin: "import",
        actor: why === "start" ? "app" : "person",
        type: "import.done",
        summary: `${first ? "Your Claude Code chats were brought in" : why === "start" ? "New Claude Code chats came in when the app started" : "New Claude Code chats were brought in"}: ${plural(totals.sessions, "new session")}${totals.grew ? `, ${plural(totals.grew, "session")} that grew` : ""}, ${plural(totals.messages, "message")}, ${plural(totals.steps, "step")}, ${plural(totals.pictures, "picture")}${totals.failed ? `; ${plural(totals.failed, "session")} could not be read and will be tried again` : ""}.`,
        data: report,
      });
    }
    emit({ state: "done", done: running.done, total: running.total, ...totals });
    return report;
  }

  const plural = (n, word) => `${n.toLocaleString("en-US")} ${word}${n === 1 ? "" : "s"}`;
  const countSessions = () => db.get("SELECT count(*) AS n FROM import_sources WHERE kind = 'session'").n;
  const projectName = (conversationId) => (conversationId ? (db.get("SELECT p.name FROM conversations c LEFT JOIN projects p ON p.id = c.project_id WHERE c.id = ?", conversationId)?.name ?? null) : null);
  function leftSeconds() {
    if (!running || running.bytesDone <= 0) return null;
    const spent = (Date.now() - running.startedAt) / 1000;
    return Math.max(0, Math.round((spent / running.bytesDone) * (running.bytesTotal - running.bytesDone)));
  }

  // ---- for the page ----------------------------------------------------------------
  function status() {
    const last = setting("claude_code_last", null);
    const kept = db.get("SELECT count(*) AS n, coalesce(sum(copy_size), 0) AS bytes FROM import_sources").bytes;
    const picturesBytes = db.get("SELECT coalesce(sum(size_bytes), 0) AS n FROM (SELECT DISTINCT sha256, size_bytes FROM assets WHERE origin = 'import' AND storage = 'managed')").n;
    return {
      available: existsSync(root),
      state: running ? "running" : last ? "done" : setting("claude_code_pressed", null) !== null ? "part" : "never",
      progress: running ? { done: running.done, total: running.total, current: running.current, left: leftSeconds() } : null,
      sessions: countSessions(),
      projects: db.get("SELECT count(DISTINCT c.project_id) AS n FROM import_sources s JOIN conversations c ON c.id = s.conversation_id WHERE s.kind = 'session'").n,
      keptBytes: kept + picturesBytes,
      lastAt: last?.at ?? null,
      auto: auto(),
      offered: setting("claude_code_offer", null) === "dismissed",
    };
  }

  // What the chat shows of an imported reply, or of a helper's own work.
  function partsOf(messageId, helperOf = null, assetView = (id) => id) {
    const rows = db.all("SELECT id, kind, tool_use_id, line, body, body_chars, ok, asset_id, hidden_lines, detail FROM import_parts WHERE message_id = ? AND helper_of IS ? ORDER BY position", messageId, helperOf);
    const steps = new Map();
    const shown = [];
    for (const row of rows) {
      const part = { id: row.id, kind: row.kind, line: row.line, hidden: row.hidden_lines };
      if (row.kind === "text" || row.kind === "asked") part.text = unpack(row.body);
      else if (row.kind === "note" && row.line === "tasks") part.tasks = parseJson(unpack(row.body), []);
      // A note from another session, as chats brought in before D224 kept it: without its tags.
      else if (row.kind === "note") part.text = clip(row.line === "peer" ? peerText(unpack(row.body)) : unpack(row.body), 2000);
      else if (row.kind === "thinking") Object.assign(part, { chars: row.body_chars, seconds: parseJson(row.detail, {}).seconds ?? null });
      else if (row.kind === "step") Object.assign(part, { ok: row.ok === null ? null : row.ok === 1, resultChars: row.body_chars, pictures: [], ...actOf(row.line) });
      else if (row.kind === "helper") {
        const lines = db.all("SELECT line, ok FROM import_parts WHERE helper_of = ? AND kind = 'step' ORDER BY position", row.id);
        const detail = parseJson(row.detail, {});
        Object.assign(part, { ok: row.ok === null ? null : row.ok === 1, resultChars: row.body_chars, steps: lines.length, acts: actsOf(lines.map((one) => one.line)), failed: lines.filter((one) => one.ok === 0).length, type: detail.type ?? null, model: modelLabel(detail.model), effort: detail.effort ?? null });
      }
      else if (row.kind === "picture") part.asset = assetView(row.asset_id);
      if (row.kind === "picture" && row.tool_use_id && steps.has(row.tool_use_id)) {
        steps.get(row.tool_use_id).pictures.push(part.asset);
        continue;
      }
      if (row.kind === "step" && row.tool_use_id) steps.set(row.tool_use_id, part);
      shown.push(part);
    }
    return shown;
  }

  // The words kept for one part: a step's result, Claude's thinking, a
  // helper's report, a note in full.
  function partText(partId) {
    const row = db.get("SELECT p.body, p.kind, p.line, p.body_chars, p.hidden_lines FROM import_parts p WHERE p.id = ?", partId);
    if (!row) return null;
    const text = unpack(row.body);
    return { kind: row.kind, line: row.line, text: text.length > PART_TEXT_MAX ? `${text.slice(0, PART_TEXT_MAX)}\n\u{2026} (${(text.length - PART_TEXT_MAX).toLocaleString("en-US")} more characters are in the original copy)` : text, chars: row.body_chars, hidden: row.hidden_lines };
  }

  // Where a conversation came from, for its banner and the right column.
  function originOf(conversationId) {
    const source = db.get("SELECT * FROM import_sources WHERE conversation_id = ? AND kind = 'session' ORDER BY imported_at LIMIT 1", conversationId);
    if (!source) return null;
    const counts = db.get(
      `SELECT
         (SELECT count(*) FROM messages WHERE conversation_id = ? AND origin = 'import' AND author_kind IN ('person','participant')) AS messages,
         (SELECT count(*) FROM import_parts p JOIN messages m ON m.id = p.message_id WHERE m.conversation_id = ? AND p.kind = 'step') AS steps,
         (SELECT count(*) FROM assets WHERE conversation_id = ? AND origin = 'import') AS pictures,
         (SELECT min(created_at) FROM messages WHERE conversation_id = ? AND origin = 'import') AS first,
         (SELECT max(created_at) FROM messages WHERE conversation_id = ? AND origin = 'import') AS last,
         (SELECT coalesce(sum(copy_size), 0) FROM import_sources WHERE conversation_id = ?) AS kept`,
      conversationId,
      conversationId,
      conversationId,
      conversationId,
      conversationId,
      conversationId,
    );
    // Where it was started: the project's folder, where the project has one;
    // Claude may have moved into another folder by the end of the session.
    const linked = db.get("SELECT f.path FROM conversations c JOIN project_folders f ON f.project_id = c.project_id WHERE c.id = ?", conversationId)?.path ?? null;
    return { from: "Claude Code", folder: linked ?? source.cwd, sessionId: source.session_id, original: existsSync(source.path) ? source.path : null, copy: join(store, "copies", source.copy_path), ...counts };
  }

  return {
    preview,
    start,
    status,
    partsOf,
    partText,
    originOf,
    pictureStore: pictures,
    root,
    store,
    get running() {
      return running !== null;
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    // For the app's start: what is new comes in, while it is kept up to date
    // and after the person brought them in once.
    stop() {
      stopped = true;
    },
    atStart() {
      // A first press the app closed part way through is finished; anything
      // newer waits for Update unless the person keeps them up to date.
      const unfinished = setting("claude_code_last", null) === null && setting("claude_code_pressed", null) !== null;
      if (!unfinished && (!auto() || setting("claude_code_last", null) === null)) {
        // Kept up to date or not, chats already in get the new look once.
        if (!running && Number(setting("claude_code_look", 0)) < LOOK_VERSION) refreshLook().catch((error) => log(`the new look could not be given: ${error?.message ?? error}`));
        return { ok: false, code: "off" };
      }
      return start("start");
    },
    refreshLook,
  };
}
