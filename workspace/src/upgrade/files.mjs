// How the app and its starter (start.mjs) speak (H7, Conclavier upgrading
// itself, D300, D301): small files in the starter's folder, and nothing else.
//
//   next.json      the app, just before it closes: "restart", or "try" a copy
//   pending.json   the app, when the person approved an upgrade: what to
//                  watch at the next start, and what to revert if it fails
//   notes/*.json   the starter: a try that ended, an upgrade that opened, or
//                  one that did not and was taken back
//
// An update from GitHub (H8, D333) goes the same way: pending.json with kind
// "update", and notes of its own.
//
// How far the starter got is kept in pending.json too, before each step, so
// that a start after one that was cut short knows what is its own half-done
// work: `phase` ("putting_in", "in", "going_back"), `backup` (the workspace as
// it was before the new version first opened it), `opened` (whether the new
// version was started on it) and `startedAs` (the file it writes once open).
//
// Each side reads the other's files strictly: plain fields, checked shapes.

import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";

export const UPGRADE_NOTES = Object.freeze(["tried", "went_back", "upgraded", "not_undone"]);
export const UPDATE_NOTES = Object.freeze(["updated", "update_went_back", "update_not_undone"]);
export const NOTE_KINDS = Object.freeze([...UPGRADE_NOTES, ...UPDATE_NOTES]);
// The branch updates come from, and where an update's packages wait beside
// the ones in use: fetched before the app closes, and the old ones until the
// new version has opened.
export const UPDATE_BRANCH = "main";
export const packagesNext = (repo, after) => join(repo, "workspace", `node_modules.next-${after.slice(0, 7)}`);
export const packagesAside = (repo, before) => join(repo, "workspace", `node_modules.before-${before.slice(0, 7)}`);
const isSha = (value) => typeof value === "string" && /^[0-9a-f]{40}$/.test(value);
const text = (value, max = 400) => (typeof value === "string" ? value.slice(0, max) : "");
const stamp = (now) => new Date(now()).toISOString().replace(/[:.]/g, "-");
function readJson(file) {
  try {
    const value = JSON.parse(readFileSync(file, "utf8"));
    return value && typeof value === "object" && !Array.isArray(value) ? value : null;
  } catch {
    return null;
  }
}

// ---- the app's side ---------------------------------------------------------------------
export function writeNext(state, next) {
  mkdirSync(state, { recursive: true });
  writeFileSync(join(state, "next.json"), JSON.stringify(next));
}
export function writePending(state, pending) {
  mkdirSync(state, { recursive: true });
  // Written beside it and then put in its place: never half a file.
  const file = join(state, "pending.json");
  writeFileSync(`${file}.new`, JSON.stringify(pending));
  renameSync(`${file}.new`, file);
}
export const hasPending = (state) => existsSync(join(state, "pending.json"));
export const clearPending = (state) => rmSync(join(state, "pending.json"), { force: true });

// ---- the starter's side ---------------------------------------------------------------------
// next.json is read once: it is taken away as it is read.
export function readNext(state) {
  const file = join(state, "next.json");
  const value = readJson(file);
  if (existsSync(file)) rmSync(file, { force: true });
  if (!value) return null;
  if (value.kind === "restart") return { kind: "restart" };
  if (value.kind === "try" && typeof value.work === "string" && typeof value.dataDir === "string" && typeof value.copyId === "string") return { kind: "try", work: value.work, dataDir: value.dataDir, copyId: text(value.copyId, 40) };
  return null;
}
export function readPending(state) {
  const value = readJson(join(state, "pending.json"));
  if (!value || typeof value.repo !== "string" || typeof value.dataDir !== "string" || !isSha(value.after) || !isSha(value.before)) return null;
  return { repo: value.repo, dataDir: value.dataDir, before: value.before, after: value.after, copyId: text(value.copyId, 40), title: text(value.title, 200), ...(text(value.branch) ? { branch: text(value.branch) } : {}), ...(value.kind === "update" ? { kind: "update", packages: value.packages === true } : {}), ...progressOf(value) };
}
export const PHASES = Object.freeze(["putting_in", "in", "going_back"]);
function progressOf(value) {
  const progress = {};
  if (PHASES.includes(value.phase)) progress.phase = value.phase;
  if (typeof value.backup === "string") progress.backup = text(value.backup, 1_000);
  if (value.opened === true) progress.opened = true;
  if (/^started-\d+$/.test(value.startedAs ?? "")) progress.startedAs = value.startedAs;
  if (isSha(value.back)) progress.back = value.back;
  if (Number.isFinite(value.backAt)) progress.backAt = value.backAt;
  if (typeof value.why === "string") progress.why = text(value.why);
  return progress;
}
export function writeNote(state, note, now = Date.now) {
  const dir = join(state, "notes");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `${stamp(now)}-${note.kind}.json`), JSON.stringify({ ...note, at: new Date(now()).toISOString() }));
}

// ---- read by the app, at its start ----------------------------------------------------------
export function readNotes(state) {
  const dir = join(state, "notes");
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((name) => name.endsWith(".json"))
    .sort()
    .map((name) => {
      const note = readJson(join(dir, name));
      if (!note || !NOTE_KINDS.includes(note.kind)) return null;
      return {
        file: join(dir, name),
        kind: note.kind,
        copyId: text(note.copyId, 40),
        ok: note.ok === true,
        why: text(note.why, 400),
        commit: isSha(note.commit) ? note.commit : null,
        revert: isSha(note.revert) ? note.revert : null,
        ...(UPDATE_NOTES.includes(note.kind) ? { before: isSha(note.before) ? note.before : null } : {}),
        // Whether the workspace was put back, and where its copy is.
        workspaceAt: text(note.workspaceAt, 40) || null,
        notOpened: note.notOpened === true,
        backup: text(note.backup, 600) || null,
        at: text(note.at, 40),
      };
    })
    .filter(Boolean);
}
export const doneWith = (note) => rmSync(note.file, { force: true });

// The copy of the workspace named by the newest note that says it was not
// put back (read by main.mjs when the workspace does not open), or null.
export function lastBackup(state) {
  const notes = readNotes(state).filter((note) => note.backup && !note.workspaceAt && ["went_back", "not_undone", "update_went_back", "update_not_undone"].includes(note.kind));
  return notes.at(-1)?.backup ?? null;
}

// A complete copy of the workspace, as the app makes one before it updates its tables.
export function copyWorkspace(dataDir, to) {
  mkdirSync(dirname(to), { recursive: true });
  // Opening a file that is not there would make an empty workspace of it.
  if (!(statSync(join(dataDir, "workspace", "workspace.db"), { throwIfNoEntry: false })?.size > 0)) throw new Error("the workspace file is not there");
  const db = new DatabaseSync(join(dataDir, "workspace", "workspace.db"));
  try {
    db.exec(`VACUUM INTO '${to.replaceAll("'", "''")}'`);
  } finally {
    db.close();
  }
  return to;
}

// ---- an installed copy's update (releases.mjs, D347) -----------------------------------------
// What a setup that was started is to come to, in <data>/updates/pending.json:
// read by the next start, and by main.mjs when the workspace does not open.
export const setupPendingFile = (dataDir) => join(dataDir, "updates", "pending.json");
export const goBackFile = (dataDir, version) => join(dataDir, "updates", `HOW TO GO BACK from ${version}.txt`);
export function readSetupPending(dataDir) {
  try {
    return JSON.parse(readFileSync(setupPendingFile(dataDir), "utf8")) ?? null;
  } catch {
    return null;
  }
}
export function writeSetupPending(dataDir, pending) {
  mkdirSync(join(dataDir, "updates"), { recursive: true });
  const file = setupPendingFile(dataDir);
  writeFileSync(`${file}.next`, JSON.stringify(pending));
  renameSync(`${file}.next`, file);
}
// The version just installed could not open the workspace: kept for the
// version the person goes back to, and what to tell them now.
export function setupNotOpened(dataDir, version) {
  const pending = readSetupPending(dataDir);
  if (pending?.after !== version || !existsSync(goBackFile(dataDir, version))) return null;
  writeSetupPending(dataDir, { ...pending, notOpened: true });
  return { before: pending.before, note: goBackFile(dataDir, version) };
}
