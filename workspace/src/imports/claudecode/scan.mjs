// Finding Claude Code's sessions on this computer, and which project each
// goes into (D220). Only reads: names, sizes, dates, and a little of the end
// of a session's file for the folder it now lives in.
//
// Claude Code keeps a session in a folder named after the folder the session
// works in (every character that is not a letter or a digit is a dash). A
// session that started somewhere else and was moved is in the folder it was
// moved to: so a session's project is the folder its file is in now. Folders
// of one name (a project that was moved, a worktree of it) are one project;
// Claude's scratch and temporary folders share one, "Other Claude Code
// folders".

import { closeSync, existsSync, openSync, readdirSync, readSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join } from "node:path";

export const OTHER = "other";
export const OTHER_NAME = "Other Claude Code folders";
export const HOME_NAME = "Home folder";

// Claude Code's name for a folder.
export const folderKey = (path) => String(path).replace(/[^a-zA-Z0-9]/g, "-");
const plainKey = (path) => folderKey(String(path).normalize("NFD").replace(/[̀-ͯ]/g, ""));

const isScratch = (path) => /[\\/]AppData[\\/]Local[\\/](Temp|Claude-Data)[\\/]/i.test(path) || /[\\/]scratch-workspaces[\\/]/i.test(path) || /[\\/]scratchpad([\\/]|$)/i.test(path);

// The folder a worktree belongs to: <repo>\.claude\worktrees\<name>, or
// <repo>-worktrees\<name> beside the repository.
export function baseFolder(path) {
  const value = String(path).replace(/[\\/]+$/, "");
  const inside = /^(.*?)[\\/]\.claude[\\/]worktrees[\\/][^\\/]+/i.exec(value);
  if (inside) return inside[1];
  const beside = /^(.*?)-worktrees[\\/][^\\/]+$/i.exec(value);
  if (beside) return beside[1];
  return value;
}

export const sameFolder = (a, b) => String(a).replace(/[\\/]+$/, "").toLowerCase() === String(b).replace(/[\\/]+$/, "").toLowerCase();

// What a folder of Claude Code's is: its path, if one of the sessions names a
// folder with its name; otherwise its name read as a path, marked as a guess.
function folderPath(name, cwds) {
  const exact = cwds.find((cwd) => folderKey(cwd) === name) ?? cwds.find((cwd) => plainKey(cwd) === name);
  if (exact) return { path: exact, sure: true };
  const guess = name.replace(/^([A-Za-z])--/, "$1:\\").replace(/-/g, "\\");
  return { path: guess, sure: false };
}

// The folders named in the first or the last bytes of a file.
function cwdsIn(file, atEnd, bytes = 256 * 1024) {
  let fd = null;
  try {
    const size = statSync(file).size;
    const from = atEnd ? Math.max(0, size - bytes) : 0;
    const to = atEnd ? size : Math.min(size, bytes);
    const buffer = Buffer.alloc(to - from);
    fd = openSync(file, "r");
    readSync(fd, buffer, 0, buffer.length, from);
    const found = new Set();
    for (const match of buffer.toString("utf8").matchAll(/"(?:cwd|relocatedCwd)":"((?:[^"\\]|\\.)*)"/g)) {
      try {
        found.add(JSON.parse(`"${match[1]}"`));
      } catch {
        // a cut line
      }
    }
    return [...found];
  } catch {
    return [];
  } finally {
    if (fd !== null) closeSync(fd);
  }
}

// The time of the first record of a file, from its first lines.
function firstTime(file) {
  let fd = null;
  try {
    const buffer = Buffer.alloc(64 * 1024);
    fd = openSync(file, "r");
    const read = readSync(fd, buffer, 0, buffer.length, 0);
    const match = /"timestamp":"([0-9T:.\-Z+]+)"/.exec(buffer.subarray(0, read).toString("utf8"));
    return match ? match[1] : new Date(statSync(file).birthtimeMs).toISOString();
  } catch {
    return null;
  } finally {
    if (fd !== null) closeSync(fd);
  }
}

// Every file of a session's own folder (its helpers, saved results, titles), with sizes.
function filesUnder(dir) {
  const found = [];
  if (!existsSync(dir)) return found;
  const walk = (at) => {
    for (const entry of readdirSync(at, { withFileTypes: true })) {
      const path = join(at, entry.name);
      if (entry.isDirectory()) walk(path);
      else if (entry.isFile()) {
        const stat = statSync(path);
        found.push({ path, size: stat.size, mtimeMs: stat.mtimeMs });
      }
    }
  };
  walk(dir);
  return found;
}

// Every session under `root` (~/.claude/projects), grouped into projects.
// Claude Code's own memory notes (a folder's memory\) are not chats and are
// not read.
export function scan(root, { home = homedir() } = {}) {
  if (!root || !existsSync(root)) return { root, found: false, folders: [], projects: [], sessions: 0, bytes: 0 };
  const folders = [];
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const dir = join(root, entry.name);
    const sessions = [];
    for (const file of readdirSync(dir, { withFileTypes: true })) {
      if (!file.isFile() || !file.name.endsWith(".jsonl")) continue;
      const path = join(dir, file.name);
      const stat = statSync(path);
      const id = file.name.slice(0, -".jsonl".length);
      const own = filesUnder(join(dir, id));
      sessions.push({ id, path, size: stat.size, mtimeMs: stat.mtimeMs, files: own, bytes: stat.size + own.reduce((sum, each) => sum + each.size, 0) });
    }
    if (sessions.length === 0) continue;
    sessions.sort((a, b) => b.mtimeMs - a.mtimeMs);
    // Files beside the sessions that belong to one (a session's released mark).
    const beside = readdirSync(dir, { withFileTypes: true })
      .filter((file) => file.isFile() && !file.name.endsWith(".jsonl"))
      .map((file) => {
        const path = join(dir, file.name);
        const stat = statSync(path);
        return { path, size: stat.size, mtimeMs: stat.mtimeMs, session: file.name.split(".")[0] };
      });
    for (const file of beside) sessions.find((session) => session.id === file.session)?.files.push(file);
    const cwds = [...new Set(sessions.flatMap((session) => [...cwdsIn(session.path, true), ...cwdsIn(session.path, false)]))];
    const oldest = sessions[sessions.length - 1];
    folders.push({ name: entry.name, dir, cwds, sessions, first: firstTime(oldest.path), last: new Date(sessions[0].mtimeMs).toISOString(), bytes: sessions.reduce((sum, session) => sum + session.bytes, 0) });
  }
  // A folder whose own sessions no longer name it (they were all moved on) is
  // often named by the sessions of another.
  const everywhere = [...new Set(folders.flatMap((folder) => folder.cwds))];
  for (const folder of folders) {
    const own = folderPath(folder.name, folder.cwds);
    Object.assign(folder, own.sure ? own : folderPath(folder.name, everywhere));
    delete folder.cwds;
  }

  // One project for each folder name; worktrees with their repository; the
  // scratch and temporary folders together.
  const groups = new Map();
  for (const folder of folders) {
    let key;
    let name;
    let link = null;
    if (isScratch(folder.path)) {
      key = OTHER;
      name = OTHER_NAME;
    } else {
      const base = baseFolder(folder.path);
      if (sameFolder(base, home)) {
        key = "home";
        name = HOME_NAME;
      } else {
        name = basename(base) || base;
        key = `name:${name.toLowerCase()}`;
      }
      link = base;
    }
    const group = groups.get(key) ?? { key, name, folders: [], links: [], sessions: 0, bytes: 0, first: null, last: null };
    group.folders.push(folder);
    if (link && !group.links.some((each) => sameFolder(each.path, link))) group.links.push({ path: link, last: folder.last, exists: existsSync(link) });
    group.sessions += folder.sessions.length;
    group.bytes += folder.bytes;
    if (folder.first && (!group.first || folder.first < group.first)) group.first = folder.first;
    if (!group.last || folder.last > group.last) group.last = folder.last;
    groups.set(key, group);
  }
  const projects = [...groups.values()].sort((a, b) => (a.last < b.last ? 1 : -1));
  for (const project of projects) {
    // The folder the project works on: the one that is there now and was used last.
    project.links.sort((a, b) => (a.last < b.last ? 1 : -1));
    project.folder = project.key === OTHER || project.key === "home" ? null : (project.links.find((each) => each.exists)?.path ?? null);
  }
  return {
    root,
    found: true,
    folders,
    projects,
    sessions: folders.reduce((sum, folder) => sum + folder.sessions.length, 0),
    bytes: folders.reduce((sum, folder) => sum + folder.bytes, 0),
  };
}

