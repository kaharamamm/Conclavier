// The person's skills (H6, D202 to D208): kept, versioned, brought in from
// where they already live, and given to the AIs.
//
// Each function that changes something is one transaction together with its
// line in the ledger. What this file will not do:
//
//   - write anywhere outside the workspace file. Claude Code's skill folder
//     and a project's own skills are only read: a skill brought in is a copy,
//     with a fingerprint of the original, and is updated only on the person's
//     press;
//   - follow a link, read a file that is not text, or take more than
//     SKILL_LIMITS.folderBytes of one skill's folder;
//   - keep a skill with a line that looks like a password, a key or a code;
//   - let a skill change what an AI may do. A skill is text an AI is given;
//     tools and questions are the person's settings, decided elsewhere;
//   - keep a suggestion of an AI without the person's press, or without
//     the lead having learned it from their yeses (D326: the kind
//     keep_skill of manage/kinds.mjs), and then always with Undo. A change
//     an AI suggests only adds lines; it never takes the person's own away.
//
// No Electron in this file: the tests call it with plain Node.

import { lstatSync, readFileSync, readdirSync } from "node:fs";
import { basename, extname, join } from "node:path";
import { InputError } from "../domain/validate.mjs";
import { SKILL_LIMITS, catalogText, fingerprint, readSkillFile, secretLine, skillBlock, skillName } from "../domain/skills.mjs";
import { isId, newId } from "../store/ids.mjs";

const SOURCE_WORDS = { claude_code: "Claude Code", anthropic: "Anthropic", project: "the project", yours: "you", suggested: "a suggestion" };
const NOT_TEXT = new Set([".png", ".jpg", ".jpeg", ".gif", ".webp", ".bmp", ".ico", ".svgz", ".mp3", ".wav", ".ogg", ".mp4", ".mov", ".zip", ".gz", ".7z", ".rar", ".pdf", ".exe", ".dll", ".so", ".dylib", ".bin", ".woff", ".woff2", ".ttf", ".otf", ".psd", ".blend", ".fbx", ".glb", ".unitypackage"]);
const SKIP_DIRS = new Set([".git", "node_modules", "__pycache__", ".venv", "venv"]);
const FILE_MAX = 64 * 1024;
const short = (text, max = 120) => (text.length > max ? `${text.slice(0, max - 1)}\u{2026}` : text);
const parse = (json, fallback) => {
  try {
    return json ? JSON.parse(json) : fallback;
  } catch {
    return fallback;
  }
};
const refuse = (code, message) => ({ ok: false, code, message });
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

// One skill's folder, read: its SKILL.md and the small text files beside it.
// Returns null when the folder holds no SKILL.md.
export function readSkillFolder(folder) {
  let entry;
  try {
    entry = lstatSync(join(folder, "SKILL.md"));
  } catch {
    return null;
  }
  if (!entry.isFile()) return null;
  const main = readSkillFile(readFileSync(join(folder, "SKILL.md"), "utf8"));
  const files = [];
  const skipped = [];
  let bytes = Buffer.byteLength(main.body) + Buffer.byteLength(main.description);
  const walk = (dir, prefix, depth) => {
    let names;
    try {
      names = readdirSync(dir).sort();
    } catch {
      return;
    }
    for (const name of names) {
      const full = join(dir, name);
      const rel = prefix ? `${prefix}/${name}` : name;
      if (!prefix && name === "SKILL.md") continue;
      let stat;
      try {
        stat = lstatSync(full);
      } catch {
        continue;
      }
      if (stat.isSymbolicLink()) {
        skipped.push({ path: rel, why: "a link" });
        continue;
      }
      if (stat.isDirectory()) {
        if (SKIP_DIRS.has(name) || depth >= 4) skipped.push({ path: `${rel}/`, why: "a folder that is not brought in" });
        else walk(full, rel, depth + 1);
        continue;
      }
      if (!stat.isFile()) continue;
      if (NOT_TEXT.has(extname(name).toLowerCase())) {
        skipped.push({ path: rel, why: "not text" });
        continue;
      }
      if (stat.size > FILE_MAX || bytes + stat.size > SKILL_LIMITS.folderBytes) {
        skipped.push({ path: rel, why: "too large" });
        continue;
      }
      const raw = readFileSync(full);
      if (raw.includes(0)) {
        skipped.push({ path: rel, why: "not text" });
        continue;
      }
      bytes += raw.length;
      files.push({ path: rel, text: raw.toString("utf8").replace(/\r\n/g, "\n") });
    }
  };
  walk(folder, "", 0);
  const name = skillName(main.name) ?? skillName(basename(folder));
  const description = short(main.description.replace(/\s+/g, " ").trim(), SKILL_LIMITS.description);
  const body = main.body.length > SKILL_LIMITS.body ? main.body.slice(0, SKILL_LIMITS.body) : main.body;
  const secret = secretLine(description, body, ...files.map((file) => file.text));
  return {
    folder,
    name,
    description,
    body,
    files,
    skipped,
    print: fingerprint({ body, description, files }),
    problem: !name ? "Its name could not be read." : body === "" ? "It has no text." : secret ? `A line looks like a password or a key: \u{201c}${secret}\u{201d}` : main.body.length > SKILL_LIMITS.body ? "Its text is longer than a skill may be." : null,
  };
}

const subfolders = (path) => {
  try {
    return readdirSync(path)
      .filter((name) => {
        try {
          return lstatSync(join(path, name)).isDirectory();
        } catch {
          return false;
        }
      })
      .sort();
  } catch {
    return [];
  }
};

// At most this many suggestions of the lead in one run (D326).
export const SUGGESTIONS_PER_RUN = 3;

export function createSkillLibrary({ db, records, skillsHome = null }) {
  // What the lead has learned about keeping skills (manage/manager.mjs, D326):
  // whether it keeps one by itself, and each yes, No and undo of the person's.
  let trust = { doesItself: () => false, learn: () => {} };
  const setTrust = (given) => {
    trust = given;
  };
  const byId = (id) => (isId(id, "skl") ? (db.get("SELECT * FROM skills WHERE id = ? AND removed_at IS NULL", id) ?? null) : null);
  const need = (id) => {
    const skill = byId(id);
    if (!skill) throw new InputError("That skill does not exist.");
    return skill;
  };
  const versionOf = (skillId, version) => db.get("SELECT * FROM skill_versions WHERE skill_id = ? AND version = ?", skillId, version) ?? null;
  const current = (skill) => versionOf(skill.id, skill.version);
  const scopeOf = (skill) => parse(skill.project_ids_json, null);
  const applies = (skill, projectId) => {
    const scope = scopeOf(skill);
    return scope === null || (projectId !== null && scope.includes(projectId));
  };
  const event = (type, summary, data = {}, projectId = null) => records.event({ type, projectId, subjectId: data.skillId ?? data.suggestionId ?? null, summary: short(summary, 600), data });

  // ---- where skills already live --------------------------------------------------------
  // Claude Code's own skills, Anthropic's skills that came with it, and the
  // skills of each project whose folder is linked. Read, never written.
  function places() {
    const out = [];
    if (skillsHome) {
      out.push({ group: "claude_code", label: "Your Claude Code skills", path: skillsHome, folders: subfolders(skillsHome).filter((name) => name !== "synced").map((name) => ({ key: `cc:${name}`, folder: join(skillsHome, name) })) });
      const synced = join(skillsHome, "synced");
      out.push({ group: "anthropic", label: "Anthropic\u{2019}s skills", path: synced, folders: subfolders(synced).flatMap((bucket) => subfolders(join(synced, bucket)).map((name) => ({ key: `an:${bucket}/${name}`, folder: join(synced, bucket, name) }))) });
    }
    for (const row of db.all("SELECT f.project_id, f.path, p.name FROM project_folders f JOIN projects p ON p.id = f.project_id WHERE p.archived_at IS NULL ORDER BY p.position")) {
      const path = join(row.path, ".claude", "skills");
      out.push({ group: "project", projectId: row.project_id, label: `${row.name}\u{2019}s own skills`, path, folders: subfolders(path).map((name) => ({ key: `pr:${row.project_id}:${name}`, folder: join(path, name) })) });
    }
    return out;
  }

  const fromSource = (folder) => db.get("SELECT * FROM skills WHERE source_path = ? AND removed_at IS NULL", folder) ?? null;

  // What could be brought in, and how each stands against what is here.
  function scan() {
    return places().map((place) => ({
      group: place.group,
      label: place.label,
      path: place.path,
      projectId: place.projectId ?? null,
      items: place.folders
        .map(({ key, folder }) => {
          const read = readSkillFolder(folder);
          if (!read) return null;
          const here = fromSource(folder);
          const taken = !here && read.name ? db.get("SELECT id FROM skills WHERE name = ? AND removed_at IS NULL", read.name) : null;
          const state = here ? (here.source_print === read.print ? "same" : "changed") : read.problem ? "refused" : taken ? "name_taken" : "new";
          return { key, name: read.name ?? basename(folder), description: short(read.description, 200), files: read.files.length, skipped: read.skipped.length, chars: read.body.length + read.files.reduce((sum, file) => sum + file.text.length, 0), state, problem: read.problem ?? (taken ? `A skill named ${read.name} is already here.` : null) };
        })
        .filter(Boolean),
    }));
  }

  const folderOfKey = (key) => {
    for (const place of places()) {
      const found = place.folders.find((entry) => entry.key === key);
      if (found) return { place, folder: found.folder };
    }
    return null;
  };

  function insertVersion(skillId, version, read, madeBy, note = null) {
    records.insert("skill_versions", { skill_id: skillId, version, description: read.description, body: read.body, files_json: JSON.stringify(read.files ?? []), made_by: madeBy, note, created_at: records.iso() });
  }

  // The person's press of "Bring in": the keys they ticked, each read again
  // here. What the page saw is not trusted for what comes in.
  function bringIn({ keys }) {
    if (!Array.isArray(keys) || keys.length === 0 || keys.length > 200 || !keys.every((key) => typeof key === "string" && key.length <= 300)) throw new InputError("Choose the skills to bring in.");
    const done = { added: [], updated: [], left: [] };
    records.tx(() => {
      for (const key of [...new Set(keys)]) {
        const found = folderOfKey(key);
        const read = found ? readSkillFolder(found.folder) : null;
        if (!read) {
          done.left.push({ key, why: "It is no longer there." });
          continue;
        }
        if (read.problem) {
          done.left.push({ key, name: read.name, why: read.problem });
          continue;
        }
        const at = records.iso();
        const here = fromSource(found.folder);
        if (here) {
          if (here.source_print === read.print) continue;
          const version = here.version + 1;
          insertVersion(here.id, version, read, "source_update", `Updated from ${SOURCE_WORDS[here.source]}.`);
          records.update("skills", here.id, { version, source_print: read.print, updated_at: at });
          done.updated.push(here.name);
          continue;
        }
        if (db.get("SELECT id FROM skills WHERE name = ? AND removed_at IS NULL", read.name)) {
          done.left.push({ key, name: read.name, why: `A skill named ${read.name} is already here.` });
          continue;
        }
        const id = newId("skl");
        const group = found.place.group;
        records.insert("skills", { id, name: read.name, source: group, source_path: found.folder, source_project_id: found.place.projectId ?? null, source_print: read.print, project_ids_json: group === "project" ? JSON.stringify([found.place.projectId]) : null, enabled: 1, version: 1, created_at: at, updated_at: at });
        insertVersion(id, 1, read, "brought_in", `Brought in from ${SOURCE_WORDS[group]}.`);
        done.added.push(read.name);
      }
      if (done.added.length + done.updated.length > 0) {
        event("skill.brought_in", `You brought in ${plural(done.added.length, "skill")}${done.updated.length ? ` and updated ${done.updated.length} from where ${done.updated.length === 1 ? "it" : "they"} came from` : ""}. The originals were only read.`, { added: done.added, updated: done.updated, left: done.left.map((entry) => entry.name ?? entry.key) });
      }
    });
    return { ok: true, ...done };
  }

  // Whether the original of a skill changed since it was brought in or updated.
  function sourceState(skill) {
    if (!skill.source_path || !["claude_code", "anthropic", "project"].includes(skill.source)) return null;
    const read = readSkillFolder(skill.source_path);
    if (!read) return "gone";
    return read.print === skill.source_print ? "same" : "changed";
  }

  // ---- what the page shows ---------------------------------------------------------------
  // The list, light enough for every picture of the workspace.
  function list() {
    return db.all("SELECT s.*, v.description FROM skills s JOIN skill_versions v ON v.skill_id = s.id AND v.version = s.version WHERE s.removed_at IS NULL ORDER BY coalesce(s.last_used_at, '') DESC, s.name").map((skill) => ({
      id: skill.id,
      name: skill.name,
      description: skill.description,
      source: skill.source,
      on: skill.enabled === 1,
      projects: scopeOf(skill),
      version: skill.version,
      uses: skill.uses,
      lastUsedAt: skill.last_used_at,
    }));
  }

  const suggestionView = (row) => {
    const skill = row.skill_id ? db.get("SELECT * FROM skills WHERE id = ?", row.skill_id) : null;
    return { id: row.id, kind: row.kind, name: row.name, why: row.why, description: row.description, add: row.kind === "change" ? row.body : null, text: row.kind === "new" ? row.body : null, by: row.by_label, runId: row.run_id, conversationId: row.conversation_id, state: row.state, createdAt: row.created_at, decidedAt: row.decided_at, skillId: row.skill_id, how: row.how ?? null, keptVersion: row.kept_version ?? null, undoable: row.state === "kept" && Boolean(skill) && skill.removed_at === null && skill.version === row.kept_version, currentText: skill && row.kind === "change" ? (current(skill)?.body ?? "") : null };
  };
  const waiting = () => db.all("SELECT * FROM skill_suggestions WHERE state = 'waiting' ORDER BY created_at DESC").map(suggestionView);

  // The Skills page: the list, each with where its original stands, and what waits.
  function page() {
    const sources = new Map(db.all("SELECT id, source, source_path, source_print FROM skills WHERE removed_at IS NULL").map((skill) => [skill.id, sourceState(skill)]));
    return { skills: list().map((skill) => ({ ...skill, sourceState: sources.get(skill.id) ?? null })), waiting: waiting() };
  }

  function detail({ id }) {
    const skill = need(id);
    const version = current(skill);
    const projects = scopeOf(skill);
    return {
      id: skill.id,
      name: skill.name,
      source: skill.source,
      sourceWords: SOURCE_WORDS[skill.source],
      sourceState: sourceState(skill),
      on: skill.enabled === 1,
      projects,
      projectNames: projects ? projects.map((projectId) => records.byId("projects", projectId)?.name ?? "a project") : null,
      version: skill.version,
      description: version.description,
      body: version.body,
      files: parse(version.files_json, []).map((file) => ({ path: file.path, chars: file.text.length })),
      uses: skill.uses,
      lastUsedAt: skill.last_used_at,
      versions: db.all("SELECT version, made_by, note, created_at FROM skill_versions WHERE skill_id = ? ORDER BY version DESC", skill.id).map((row) => ({ version: row.version, madeBy: row.made_by, note: row.note, at: row.created_at })),
      usedIn: db.all("SELECT t.position, t.to_label, r.goal, r.title, r.created_at FROM tasks t JOIN runs r ON r.id = t.run_id WHERE t.skills_json LIKE ? ORDER BY t.created_at DESC LIMIT 5", `%"${skill.id}"%`).map((row) => ({ step: row.position, who: row.to_label, goal: short(row.goal ?? row.title ?? "", 60), at: row.created_at })),
    };
  }

  // ---- the person's changes --------------------------------------------------------------
  const cleanText = (value, { field, max, required = true }) => {
    const text = String(value ?? "").replace(/\r\n/g, "\n").trim();
    if (required && text === "") throw new InputError(`${field} is empty.`);
    if (text.length > max) throw new InputError(`${field} is longer than ${max} characters.`);
    return text;
  };

  function create({ name, description, body }) {
    const clean = skillName(name);
    if (!clean) throw new InputError("A skill's name is made of letters, digits and dashes.");
    if (db.get("SELECT id FROM skills WHERE name = ? AND removed_at IS NULL", clean)) return refuse("name_taken", `A skill named ${clean} is already here.`);
    const read = { description: cleanText(description, { field: "When to use it", max: SKILL_LIMITS.description }), body: cleanText(body, { field: "The text", max: SKILL_LIMITS.body }), files: [] };
    const secret = secretLine(read.description, read.body);
    if (secret) return refuse("secret", `A line looks like a password or a key, so the skill was not kept: \u{201c}${secret}\u{201d}`);
    const id = newId("skl");
    records.tx(() => {
      const at = records.iso();
      records.insert("skills", { id, name: clean, source: "yours", enabled: 1, version: 1, created_at: at, updated_at: at });
      insertVersion(id, 1, read, "person", "You wrote it.");
      event("skill.created", `You wrote the skill ${clean}.`, { skillId: id, name: clean });
    });
    return { ok: true, id };
  }

  function save({ id, description, body }) {
    const skill = need(id);
    const before = current(skill);
    const read = { description: cleanText(description, { field: "When to use it", max: SKILL_LIMITS.description }), body: cleanText(body, { field: "The text", max: SKILL_LIMITS.body }), files: parse(before.files_json, []) };
    if (read.description === before.description && read.body === before.body) return { ok: true, changed: false };
    const secret = secretLine(read.description, read.body);
    if (secret) return refuse("secret", `A line looks like a password or a key, so the change was not kept: \u{201c}${secret}\u{201d}`);
    records.tx(() => {
      const version = skill.version + 1;
      insertVersion(skill.id, version, read, "person", "You changed it.");
      records.update("skills", skill.id, { version, updated_at: records.iso() });
      event("skill.changed", `You changed the skill ${skill.name}: version ${version}.`, { skillId: skill.id, version });
    });
    return { ok: true, changed: true };
  }

  // `by`: the AI that did it for the person (H6, D229); the person otherwise.
  const byWho = (summary, by) => (by ? summary.replace(/^You /, `${by} `) : summary);
  function setOn({ id, on, by = null }) {
    const skill = need(id);
    if (typeof on !== "boolean") throw new InputError("Say whether the skill is on.");
    if ((skill.enabled === 1) === on) return { ok: true, changed: false };
    records.tx(() => {
      records.update("skills", skill.id, { enabled: on ? 1 : 0, updated_at: records.iso() });
      event(on ? "skill.turned_on" : "skill.turned_off", byWho(on ? `You turned the skill ${skill.name} on.` : `You turned the skill ${skill.name} off. The lead is not offered it.`, by), { skillId: skill.id });
    });
    return { ok: true, changed: true };
  }

  function setProjects({ id, projectIds, by = null }) {
    const skill = need(id);
    let scope = null;
    if (projectIds !== null) {
      if (!Array.isArray(projectIds) || projectIds.length === 0 || projectIds.length > 100) throw new InputError("Choose every project, or at least one project.");
      scope = [...new Set(projectIds)];
      for (const projectId of scope) if (!isId(projectId, "prj") || !records.byId("projects", projectId)) throw new InputError("That project does not exist.");
    }
    records.tx(() => {
      records.update("skills", skill.id, { project_ids_json: scope ? JSON.stringify(scope) : null, updated_at: records.iso() });
      event("skill.scope", `${scope ? `The skill ${skill.name} now applies in ${plural(scope.length, "project")}.` : `The skill ${skill.name} now applies in every project.`}${by ? ` ${by} did it for you.` : ""}`, { skillId: skill.id, projects: scope });
    });
    return { ok: true };
  }

  function restore({ id, version }) {
    const skill = need(id);
    const old = Number.isInteger(version) ? versionOf(skill.id, version) : null;
    if (!old) throw new InputError("That version does not exist.");
    if (version === skill.version) return { ok: true, changed: false };
    records.tx(() => {
      const next = skill.version + 1;
      insertVersion(skill.id, next, { description: old.description, body: old.body, files: parse(old.files_json, []) }, "restored", `Back to version ${version}.`);
      records.update("skills", skill.id, { version: next, updated_at: records.iso() });
      event("skill.restored", `You took the skill ${skill.name} back to version ${version}, kept as version ${next}.`, { skillId: skill.id, from: version, version: next });
    });
    return { ok: true, changed: true };
  }

  function updateFromSource({ id }) {
    const skill = need(id);
    if (!skill.source_path) return refuse("no_source", "This skill was not brought in from anywhere.");
    const read = readSkillFolder(skill.source_path);
    if (!read) return refuse("gone", "Its original is no longer there. Your copy stays as it is.");
    if (read.problem) return refuse("refused", `${read.problem} Your copy stays as it is.`);
    if (read.print === skill.source_print) return { ok: true, changed: false };
    records.tx(() => {
      const version = skill.version + 1;
      insertVersion(skill.id, version, read, "source_update", `Updated from ${SOURCE_WORDS[skill.source]}.`);
      records.update("skills", skill.id, { version, source_print: read.print, updated_at: records.iso() });
      event("skill.updated", `You updated the skill ${skill.name} from ${SOURCE_WORDS[skill.source]}: version ${version}.`, { skillId: skill.id, version });
    });
    return { ok: true, changed: true };
  }

  // The original's text, for "See and update": shown before the press.
  function sourceText({ id }) {
    const skill = need(id);
    const read = skill.source_path ? readSkillFolder(skill.source_path) : null;
    if (!read) return refuse("gone", "Its original is no longer there.");
    const mine = current(skill);
    return { ok: true, description: read.description, body: read.body, files: read.files.map((file) => file.path), problem: read.problem, mineDescription: mine.description, mineBody: mine.body };
  }

  function remove({ id }) {
    const skill = need(id);
    records.tx(() => {
      records.update("skills", skill.id, { removed_at: records.iso(), updated_at: records.iso() });
      db.run("UPDATE skill_suggestions SET state = 'stale', decided_at = ? WHERE skill_id = ? AND state = 'waiting'", records.iso(), skill.id);
      event("skill.removed", `You removed the skill ${skill.name}. Its versions stay on record${skill.source_path ? "; the original was not touched" : ""}.`, { skillId: skill.id });
    });
    return { ok: true };
  }

  // ---- given to the AIs --------------------------------------------------------------------
  // What the lead may choose from in a project: the skills that are on and apply there.
  function catalogFor(projectId) {
    return db
      .all("SELECT s.*, v.description FROM skills s JOIN skill_versions v ON v.skill_id = s.id AND v.version = s.version WHERE s.removed_at IS NULL AND s.enabled = 1 ORDER BY s.name")
      .filter((skill) => applies(skill, projectId))
      .map((skill) => ({ id: skill.id, name: skill.name, description: skill.description, version: skill.version }));
  }
  const catalogWords = (catalog) => catalogText(catalog);

  // Skills by name, as they are now, for a step: [{ id, name, version }].
  function refsByName(names, projectId) {
    const catalog = catalogFor(projectId);
    return names.map((name) => catalog.find((skill) => skill.name === name)).filter(Boolean).map((skill) => ({ id: skill.id, name: skill.name, version: skill.version }));
  }

  // Skills the person chose for one message, checked: on, there, and for
  // this chat's project. Returns refs or a refusal.
  function chosen(ids, projectId) {
    if (ids === null || ids === undefined) return { ok: true, refs: [] };
    if (!Array.isArray(ids) || ids.length > SKILL_LIMITS.perStep) return refuse("too_many_skills", `A message can have at most ${SKILL_LIMITS.perStep} skills. Nothing was sent.`);
    const refs = [];
    for (const id of [...new Set(ids)]) {
      const skill = byId(id);
      if (!skill || skill.enabled !== 1) return refuse("skill_off", "One of the skills is off or no longer here. Nothing was sent.");
      if (!applies(skill, projectId)) return refuse("skill_elsewhere", `The skill ${skill.name} is not for this project. Nothing was sent.`);
      refs.push({ id: skill.id, name: skill.name, version: skill.version });
    }
    return { ok: true, refs };
  }

  // The text an AI is given for skills on record, each at its own version.
  function blocks(refs) {
    return (Array.isArray(refs) ? refs : [])
      .map((ref) => {
        const version = isId(ref?.id, "skl") && Number.isInteger(ref.version) ? versionOf(ref.id, ref.version) : null;
        if (!version) return null;
        return { ref, from: `Your skill \u{b7} ${ref.name} \u{b7} version ${ref.version}`, text: skillBlock({ name: ref.name, version: ref.version, body: version.body, files: parse(version.files_json, []) }) };
      })
      .filter(Boolean);
  }

  function markUsed(refs) {
    const at = records.iso();
    for (const ref of Array.isArray(refs) ? refs : []) db.run("UPDATE skills SET uses = uses + 1, last_used_at = ? WHERE id = ?", at, ref.id);
  }

  // ---- what the lead suggests ------------------------------------------------------------
  // A suggestion read from the lead's last check (domain/skills readSuggestion).
  // Kept as waiting; never the same one again after the person's "Not now".
  function suggest({ runId, conversationId, by, read }) {
    if (!read?.ok) return null;
    if (runId && db.get("SELECT count(*) AS n FROM skill_suggestions WHERE run_id = ?", runId).n >= SUGGESTIONS_PER_RUN) return { refused: `at most ${SUGGESTIONS_PER_RUN} suggestions are kept in one run` };
    const skill = read.kind === "change" ? db.get("SELECT * FROM skills WHERE name = ? AND removed_at IS NULL", read.skill) : null;
    if (read.kind === "change" && !skill) return null;
    const name = read.kind === "change" ? skill.name : read.name;
    const body = read.kind === "change" ? read.add : read.body;
    if (db.get("SELECT id FROM skill_suggestions WHERE name = ? AND body = ? AND state IN ('waiting','dismissed','kept')", name, body)) return null;
    if (read.kind === "new" && db.get("SELECT id FROM skills WHERE name = ? AND removed_at IS NULL", name)) return null;
    const id = newId("sgs");
    const itself = trust.doesItself("keep_skill") === true;
    records.tx(() => {
      records.insert("skill_suggestions", { id, run_id: runId, conversation_id: conversationId, skill_id: skill?.id ?? null, base_version: skill?.version ?? null, name, kind: read.kind, why: read.why, description: read.kind === "new" ? read.description : "", body, by_label: by, state: "waiting", created_at: records.iso() });
      const conversation = conversationId ? records.byId("conversations", conversationId) : null;
      if (!itself) records.event({ actor: "app", type: "skill.suggested", projectId: conversation?.project_id ?? null, conversationId, runId, subjectId: id, summary: short(read.kind === "change" ? `${by} suggested a change to the skill ${name}. It waits for you.` : `${by} suggested a new skill, ${name}. It waits for you.`, 600), data: { suggestionId: id, kind: read.kind, name } });
    });
    // Learned from the person's yeses: kept now, with Undo (D326).
    if (itself) {
      const kept = keepRow(needSuggestion(id), "itself");
      if (!kept.ok) return { id, kept: false };
      return { id, kept: true };
    }
    return { id, kept: false };
  }

  const needSuggestion = (id) => {
    const row = isId(id, "sgs") ? db.get("SELECT * FROM skill_suggestions WHERE id = ?", id) : null;
    if (!row) throw new InputError("That suggestion does not exist.");
    return row;
  };

  // A suggestion kept: it becomes a version, or a skill. `how` is the
  // person's press, or the lead's own keeping once it has learned (D326).
  function keepRow(row, how) {
    if (row.state !== "waiting") return refuse("already_decided", "That suggestion was already decided.");
    const whose = how === "itself" ? `${row.by_label}\u{2019}s suggestion, kept by ${row.by_label} as you let it.` : `${row.by_label}\u{2019}s suggestion, kept by you.`;
    if (row.kind === "change") {
      const skill = byId(row.skill_id);
      if (!skill) {
        records.tx(() => records.update("skill_suggestions", row.id, { state: "stale", decided_at: records.iso() }));
        return refuse("gone", "That skill is no longer here.");
      }
      const before = current(skill);
      const version = skill.version + 1;
      records.tx(() => {
        insertVersion(skill.id, version, { description: before.description, body: `${before.body}\n\n${row.body}`, files: parse(before.files_json, []) }, "suggestion", whose);
        records.update("skills", skill.id, { version, updated_at: records.iso() });
        records.update("skill_suggestions", row.id, { state: "kept", how, kept_version: version, decided_at: records.iso() });
        event("skill.suggestion_kept", how === "itself" ? `${row.by_label} kept its change to the skill ${skill.name}: version ${version}. You can undo it.` : `You kept ${row.by_label}\u{2019}s change to the skill ${skill.name}: version ${version}.`, { suggestionId: row.id, skillId: skill.id, version, how });
      });
      return { ok: true, skillId: skill.id };
    }
    if (db.get("SELECT id FROM skills WHERE name = ? AND removed_at IS NULL", row.name)) return refuse("name_taken", `A skill named ${row.name} is already here.`);
    const skillId = newId("skl");
    records.tx(() => {
      const at = records.iso();
      records.insert("skills", { id: skillId, name: row.name, source: "suggested", enabled: 1, version: 1, created_at: at, updated_at: at });
      insertVersion(skillId, 1, { description: row.description, body: row.body, files: [] }, "suggestion", whose);
      records.update("skill_suggestions", row.id, { state: "kept", how, kept_version: 1, skill_id: skillId, decided_at: at });
      event("skill.suggestion_kept", how === "itself" ? `${row.by_label} kept its new skill, ${row.name}. You can undo it.` : `You kept ${row.by_label}\u{2019}s new skill, ${row.name}.`, { suggestionId: row.id, skillId, how });
    });
    return { ok: true, skillId };
  }

  // The person's press of "Keep": a yes the lead learns from.
  function keep({ id }) {
    const row = needSuggestion(id);
    const kept = keepRow(row, "person");
    if (kept.ok) trust.learn("keep_skill", "yes", { subjectId: row.id, conversationId: row.conversation_id, by: row.by_label });
    return kept;
  }

  // Undo of a kept suggestion, while the skill is as it left it: a change
  // goes back to the version before, a new skill is removed. The lead asks
  // again after it (D326).
  function undoKept({ id }) {
    const row = needSuggestion(id);
    if (row.state !== "kept") return refuse("not_kept", row.state === "undone" ? "That was undone already." : "That suggestion was not kept.");
    const skill = byId(row.skill_id);
    if (!skill || skill.version !== row.kept_version) return refuse("changed_since", "The skill has changed since, so it was left as it is.");
    if (row.kind === "change") {
      const restored = restore({ id: skill.id, version: row.kept_version - 1 });
      if (!restored.ok) return restored;
    } else remove({ id: skill.id });
    records.tx(() => {
      records.update("skill_suggestions", row.id, { state: "undone", undone_at: records.iso() });
      event("skill.suggestion_undone", `You undid ${row.kind === "change" ? `the change to the skill ${row.name}` : `the new skill ${row.name}`}, which ${row.how === "itself" ? row.by_label : "you"} kept.`, { suggestionId: row.id, skillId: skill.id });
    });
    trust.learn("keep_skill", "undo", { subjectId: row.id, conversationId: row.conversation_id, by: row.by_label });
    return { ok: true };
  }

  // The lead's own new skill or lines, from a chat (manage/manager.mjs):
  // made as a kept suggestion with no run, so that it is undone the same way.
  function keepFromLead({ conversationId, by, read }) {
    if (!read?.ok) throw new InputError(read?.why ?? "That skill could not be read.");
    const skill = read.kind === "change" ? db.get("SELECT * FROM skills WHERE name = ? AND removed_at IS NULL", read.skill) : null;
    if (read.kind === "change" && !skill) throw new InputError("There is no such skill.");
    if (read.kind === "new" && db.get("SELECT id FROM skills WHERE name = ? AND removed_at IS NULL", read.name)) throw new InputError(`A skill named ${read.name} is already here.`);
    const id = newId("sgs");
    records.tx(() => records.insert("skill_suggestions", { id, run_id: null, conversation_id: conversationId, skill_id: skill?.id ?? null, base_version: skill?.version ?? null, name: read.kind === "change" ? skill.name : read.name, kind: read.kind, why: read.why, description: read.kind === "new" ? read.description : "", body: read.kind === "change" ? read.add : read.body, by_label: by, state: "waiting", created_at: records.iso() }));
    const kept = keepRow(needSuggestion(id), "itself");
    if (!kept.ok) throw new InputError(kept.message);
    return { suggestionId: id, skillId: kept.skillId };
  }

  function dismiss({ id }) {
    const row = needSuggestion(id);
    if (row.state !== "waiting") return refuse("already_decided", "That suggestion was already decided.");
    records.tx(() => {
      records.update("skill_suggestions", row.id, { state: "dismissed", decided_at: records.iso() });
      event("skill.suggestion_dismissed", `You left ${row.by_label}\u{2019}s suggestion for ${row.name}. It is not suggested again.`, { suggestionId: row.id });
    });
    trust.learn("keep_skill", "no", { subjectId: row.id, conversationId: row.conversation_id, by: row.by_label });
    return { ok: true };
  }

  const suggestionsOfRun = (runId) => db.all("SELECT * FROM skill_suggestions WHERE run_id = ? ORDER BY created_at", runId).map(suggestionView);

  return { scan, bringIn, list, page, detail, create, save, setOn, setProjects, restore, updateFromSource, sourceText, remove, catalogFor, catalogWords, refsByName, chosen, blocks, markUsed, suggest, keep, dismiss, undoKept, keepFromLead, setTrust, waiting, suggestionsOfRun };
}
