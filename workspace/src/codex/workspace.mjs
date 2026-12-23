// The folder a coding session works in, and whether a path is inside it.
//
// A coding session gets a folder of its own, made for it by this app, empty,
// under a root that this app owns. It is never one of the person's projects,
// never inside a git repository, and never inside this app's own files.
//
// Whether a path that Codex names is inside that folder is decided here, on
// what the path really is on disk: a junction or a link that leads outside
// is outside. A path that cannot be read as an ordinary path of a file
// (a device path, a share, a stream of a file) is outside too.

import { existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, normalize, parse, relative, resolve, sep } from "node:path";

const MARKER = "hermesona-coding-session.json";
const caseless = process.platform === "win32";
const same = (a, b) => (caseless ? a.toLowerCase() === b.toLowerCase() : a === b);

// Whether `child` is `parent` or under it. Both are real, absolute paths.
export function within(parent, child) {
  const rel = relative(caseless ? parent.toLowerCase() : parent, caseless ? child.toLowerCase() : child);
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel) && !rel.split(sep).includes(".."));
}

// The real path of `path`: of the path itself if it exists, otherwise of the
// deepest part of it that does, with the rest put back on.
export function realOf(path) {
  let head = path;
  const rest = [];
  for (;;) {
    try {
      const real = realpathSync.native(head);
      return rest.length ? join(real, ...rest.reverse()) : real;
    } catch {
      const up = dirname(head);
      if (up === head) return path;
      rest.push(head.slice(up.length).replace(/^[\\/]+/, ""));
      head = up;
    }
  }
}

// Reads a path Codex named into an absolute path under `base`, or says why not.
export function readPath(value, base) {
  if (typeof value !== "string" || value === "" || value.length > 4_096 || value.includes("\0")) return { ok: false, why: "not a path" };
  const text = value.trim();
  // \\?\C:\..., \\.\device, \\server\share
  if (/^[\\/]{2}/.test(text)) return { ok: false, why: "a device path or a network share" };
  // A colon anywhere but after a drive letter names a stream of a file, or a device.
  const colons = text.replace(/^[A-Za-z]:/, "");
  if (colons.includes(":")) return { ok: false, why: "a path with a colon in it (a stream of a file, or a device)" };
  if (/^[A-Za-z]:(?![\\/])/.test(text)) return { ok: false, why: "a drive-relative path" };
  const absolute = isAbsolute(text) ? normalize(text) : resolve(base, text);
  return { ok: true, path: absolute };
}

// Whether a path Codex named is inside the session's folder, as it really is on disk.
export function insideWorkspace(workspaceReal, value) {
  const read = readPath(value, workspaceReal);
  if (!read.ok) return read;
  const real = realOf(read.path);
  if (!within(workspaceReal, real)) return { ok: false, why: `outside the session\u{2019}s folder (${real})`, path: real };
  return { ok: true, path: real };
}

// The git repository a folder is in, if it is in one.
export function repositoryOf(folder) {
  let here = folder;
  for (;;) {
    if (existsSync(join(here, ".git"))) return here;
    const up = dirname(here);
    if (up === here) return null;
    here = up;
  }
}

// Makes the folder of a new session: `<root>/<sessionId>/work`, empty, with a
// note beside it that says which session it belongs to. Refuses a root that
// is a drive's root, inside a git repository, or inside one of `forbidden`.
export function createSessionFolder({ root, sessionId, forbidden = [], now = () => new Date() }) {
  if (typeof root !== "string" || !isAbsolute(root)) throw new Error("The root of coding sessions is an absolute path.");
  if (!/^[a-z]{2,5}_[A-Za-z0-9_-]{12}$/.test(sessionId)) throw new Error("That is not the id of a session.");
  mkdirSync(root, { recursive: true });
  const rootReal = realpathSync.native(root);
  if (same(parse(rootReal).root, rootReal) || same(rootReal + sep, parse(rootReal).root)) throw new Error("A coding session is never given the root of a drive.");
  const repository = repositoryOf(rootReal);
  if (repository) throw new Error(`A coding session is never given a folder inside a git repository (${repository}).`);
  for (const place of forbidden) {
    const real = realOf(resolve(place));
    if (within(real, rootReal) || within(rootReal, real)) throw new Error(`A coding session is never given a folder inside, or around, ${real}.`);
  }
  const home = join(rootReal, sessionId);
  // Not recursive: the session's own folder must not exist yet.
  mkdirSync(home);
  const work = join(home, "work");
  mkdirSync(work);
  writeFileSync(join(home, MARKER), `${JSON.stringify({ sessionId, createdAt: now().toISOString(), note: "Made by Conclavier for one coding session. The folder work/ is the only place it was given." })}\n`, { flag: "wx" });
  const real = realpathSync.native(work);
  if (!within(rootReal, real)) throw new Error("The session\u{2019}s folder is not where it was made.");
  return { home, workspace: real };
}

// Whether the folder on record is still the one this app made for the
// session: there, a folder and not a link, inside the root, with its note.
export function checkSessionFolder({ root, sessionId, workspace }) {
  try {
    const rootReal = realpathSync.native(root);
    const info = lstatSync(workspace);
    if (!info.isDirectory() || info.isSymbolicLink()) return { ok: false, why: "it is not a plain folder any more" };
    const real = realpathSync.native(workspace);
    if (!same(real, workspace) || !within(join(rootReal, sessionId), real)) return { ok: false, why: "it is not where it was made" };
    const note = JSON.parse(readFileSync(join(rootReal, sessionId, MARKER), "utf8"));
    if (note?.sessionId !== sessionId) return { ok: false, why: "its note names another session" };
    // A repository Codex made inside its own folder is its own. One around the
    // session's folder is somebody else's.
    if (repositoryOf(join(rootReal, sessionId))) return { ok: false, why: "it is inside a git repository now" };
    return { ok: true, workspace: real };
  } catch {
    return { ok: false, why: "it is gone, or cannot be read" };
  }
}
