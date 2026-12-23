// What is in a folder, what changed in it, and the content it had before (H8,
// D348, D349). Files on disk only: whose folder it is and who changed it are
// places.mjs. No git is needed on the person's computer, and nothing of this
// is put in the folder itself: the kept content is under this app's data.
//
//   - A folder is walked without following a link or a junction.
//   - A snapshot says, for each file, its size, its time and its SHA-256. A
//     file whose size and time are those of the last snapshot is not read
//     again, unless it was written within two seconds of that snapshot.
//   - The content of a file of up to KEEP_BYTES is kept, so that a change can
//     be undone. A larger one is known by its SHA-256 only, and says so.

import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { copyFile, lstat, mkdir, open, readFile, readdir, rename, rm, rmdir, stat, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { randomBytes } from "node:crypto";

export const KEEP_BYTES = 50 * 1024 * 1024;
// In a folder this large only its smaller files are kept: what an AI edits is
// text, and a second copy of every model and film would fill the disk.
export const LARGE_FOLDER = 1024 ** 3;
export const KEEP_IN_LARGE = 4 * 1024 * 1024;
export const FILES_MAX = 20_000;
// What a program makes again by itself, or keeps for itself.
const SKIP_FOLDERS = new Set([".git", "node_modules", ".venv", "__pycache__"]);
const SKIP_FILES = new Set(["thumbs.db", "desktop.ini", ".ds_store"]);
// What swap.mjs writes beside a file, where the app was ended at that moment.
const PART = /^\.conclavier-[0-9a-f]{12}\.part$/;
const RACY_MS = 2_000;
const SHA = /^[0-9a-f]{64}$/;

export const onDisk = (root, rel) => join(root, ...rel.split("/"));

// Every plain file under `root`, by its path from it with "/" between. More
// than `max` files is said, and nothing more is read.
export async function walk(root, { max = FILES_MAX } = {}) {
  const files = new Map();
  const folders = [];
  // What cannot be read now is named, a folder with all that is in it: it is
  // neither new nor gone.
  const unread = [];
  const blocked = [];
  let tooMany = false;
  const visit = async (dir, prefix) => {
    const entries = await readdir(dir, { withFileTypes: true });
    for (const entry of entries) {
      if (tooMany) return;
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) {
        if (SKIP_FOLDERS.has(entry.name.toLowerCase())) continue;
        folders.push(rel);
        // A folder that cannot be read is left out, not a reason to stop.
        await visit(join(dir, entry.name), rel).catch((error) => {
          if (!["EPERM", "EACCES", "ENOENT", "EBUSY"].includes(error?.code)) throw error;
          blocked.push(rel);
        });
      } else if (entry.isFile()) {
        if (SKIP_FILES.has(entry.name.toLowerCase()) || entry.name.startsWith("~$") || PART.test(entry.name)) continue;
        if (files.size >= max) {
          tooMany = true;
          return;
        }
        const info = await lstat(join(dir, entry.name)).catch(() => null);
        if (info?.isFile()) files.set(rel, { size: info.size, mtime: info.mtimeMs });
        else unread.push(rel);
      }
    }
  };
  await visit(root, "");
  return { files, folders, tooMany, unread, blocked };
}

export async function shaOf(path) {
  const hash = createHash("sha256");
  for await (const part of createReadStream(path)) hash.update(part);
  return hash.digest("hex");
}

// The content store of one folder: files named by their SHA-256.
export function createContents(dir) {
  const placeOf = (sha) => join(dir, sha.slice(0, 2), sha);
  // What was taken since the app started, and what is being cleared away now:
  // a file taken while the clearing goes on is never cleared under it.
  const fresh = new Set();
  const going = new Map();
  const has = async (sha) => {
    if (!SHA.test(sha ?? "")) return false;
    return (await stat(placeOf(sha)).catch(() => null))?.isFile() === true;
  };
  // Reads the file, and keeps its content where it is small enough.
  async function take(path, size, most = KEEP_BYTES) {
    if (size > most) return { sha: await shaOf(path), kept: false };
    const bytes = await readFile(path);
    const sha = createHash("sha256").update(bytes).digest("hex");
    fresh.add(sha);
    await going.get(sha);
    if (!(await has(sha))) {
      const place = placeOf(sha);
      await mkdir(dirname(place), { recursive: true });
      const part = `${place}.${randomBytes(4).toString("hex")}.part`;
      await writeFile(part, bytes);
      await rename(part, place).catch(async (error) => {
        await rm(part, { force: true });
        if (!(await has(sha))) throw error;
      });
    }
    return { sha, kept: true };
  }
  // Everything kept that nothing names any more is taken away.
  async function prune(named) {
    let gone = 0;
    for (const two of await readdir(dir).catch(() => [])) {
      for (const name of await readdir(join(dir, two)).catch(() => [])) {
        if (named.has(name) || fresh.has(name)) continue;
        const taking = rm(join(dir, two, name), { force: true }).catch(() => {});
        going.set(name, taking);
        await taking;
        going.delete(name);
        gone += 1;
      }
    }
    return gone;
  }
  return { dir, placeOf, has, take, prune, read: (sha) => readFile(placeOf(sha)) };
}

// `prior` is the snapshot taken before of the same folder, or null.
export async function snapshot(root, { prior = null, contents, now = Date.now, max = FILES_MAX } = {}) {
  const at = now();
  const walked = await walk(root, { max });
  let total = 0;
  for (const info of walked.files.values()) total += info.size;
  const most = total > LARGE_FOLDER ? KEEP_IN_LARGE : KEEP_BYTES;
  const files = {};
  const unread = [...walked.unread];
  const under = inOneOf(walked.blocked);
  if (prior) for (const [rel, had] of Object.entries(prior.files)) if (under(rel) || walked.unread.includes(rel)) files[rel] = had;
  for (const [rel, info] of walked.files) {
    const had = prior?.files?.[rel];
    if (had && had.size === info.size && had.mtime === info.mtime && info.mtime < prior.at - RACY_MS) {
      files[rel] = had;
      continue;
    }
    try {
      files[rel] = { ...info, ...(await contents.take(onDisk(root, rel), info.size, most)) };
    } catch {
      // A file another program holds: as it was, if it was known.
      if (had) files[rel] = had;
      unread.push(rel);
    }
  }
  return { at, files, tooMany: walked.tooMany, unread, blocked: walked.blocked };
}
const inOneOf = (folders) => (rel) => folders.some((one) => rel.startsWith(`${one}/`));

// What differs between two snapshots, by path.
export function changesBetween(before, after) {
  const changes = [];
  // One that another program held, before or after, is not known well enough
  // to say who changed it.
  const named = new Set([...(before.unread ?? []), ...(after.unread ?? [])]);
  const under = inOneOf([...(before.blocked ?? []), ...(after.blocked ?? [])]);
  const skip = { has: (path) => named.has(path) || under(path) };
  for (const [path, now] of Object.entries(after.files)) {
    const had = before.files[path];
    if (skip.has(path)) continue;
    // With more files than are read, one not seen before may have been there.
    if (!had && before.tooMany) continue;
    if (!had) changes.push({ path, kind: "new", before: null, after: now.sha, size: now.size });
    else if (had.sha !== now.sha) changes.push({ path, kind: "changed", before: had.sha, after: now.sha, size: now.size });
  }
  // With more files than are read, a missing one may only be unread.
  if (!after.tooMany) for (const path of Object.keys(before.files)) if (!after.files[path] && !skip.has(path)) changes.push({ path, kind: "deleted", before: before.files[path].sha, after: null, size: 0 });
  return changes.sort((a, b) => a.path.localeCompare(b.path));
}

// Lines added and taken out, or null for what is not text or is too long.
const TEXT_BYTES = 1024 * 1024;
const isText = (bytes) => bytes.length <= TEXT_BYTES && !bytes.subarray(0, 8_000).includes(0);
export function countLines(before, after) {
  if (!isText(before) || !isText(after)) return null;
  const lines = (bytes) => {
    const text = bytes.toString("utf8").replaceAll("\r\n", "\n");
    const all = text.split("\n");
    if (all.at(-1) === "") all.pop();
    return all;
  };
  let a = lines(before);
  let b = lines(after);
  let from = 0;
  while (from < a.length && from < b.length && a[from] === b[from]) from += 1;
  let end = 0;
  while (end < a.length - from && end < b.length - from && a[a.length - 1 - end] === b[b.length - 1 - end]) end += 1;
  a = a.slice(from, a.length - end);
  b = b.slice(from, b.length - end);
  let same = 0;
  if (a.length * b.length <= 4_000_000) {
    let row = new Uint32Array(b.length + 1);
    for (const line of a) {
      const next = new Uint32Array(b.length + 1);
      for (let j = 0; j < b.length; j += 1) next[j + 1] = line === b[j] ? row[j] + 1 : Math.max(row[j + 1], next[j]);
      row = next;
    }
    same = row[b.length];
  } else {
    // Too long to compare line by line in order: lines found in both.
    const left = new Map();
    for (const line of a) left.set(line, (left.get(line) ?? 0) + 1);
    for (const line of b) {
      const n = left.get(line) ?? 0;
      if (n > 0) {
        left.set(line, n - 1);
        same += 1;
      }
    }
  }
  return { add: b.length - same, del: a.length - same };
}

// The file's SHA-256 now, or null where there is none. A folder or a link in
// its place is not a file of ours: "other".
export async function currentSha(root, rel) {
  if (!(await plainParents(root, rel))) return "other";
  const info = await lstat(onDisk(root, rel)).catch(() => null);
  if (info === null) return null;
  if (!info.isFile()) return "other";
  return shaOf(onDisk(root, rel));
}

// Whether every folder on the way to a file is a plain one: nothing is
// written or taken away through a link.
export async function plainParents(root, rel) {
  let here = root;
  for (const part of rel.split("/").slice(0, -1)) {
    here = join(here, part);
    const info = await lstat(here).catch(() => null);
    if (info === null) return true;
    if (!info.isDirectory() || info.isSymbolicLink()) return false;
  }
  return true;
}

// Content that is in memory, put at a name that is free.
export async function putBytes(root, rel, bytes) {
  if (!(await plainParents(root, rel))) throw new Error(`${rel} leads outside its folder.`);
  await mkdir(dirname(onDisk(root, rel)), { recursive: true });
  await writeFile(onDisk(root, rel), bytes, { flag: "wx" });
}

// Takes a file out, and the folders it leaves empty, never the top one.
export async function takeOut(root, rel) {
  if (!(await plainParents(root, rel))) throw new Error(`${rel} leads outside its folder.`);
  await rm(onDisk(root, rel), { force: true });
  let up = rel.split("/").slice(0, -1);
  while (up.length > 0) {
    try {
      await rmdir(join(root, ...up));
    } catch {
      return;
    }
    up = up.slice(0, -1);
  }
}

// A copy of the folder's files as the snapshot has them, for one AI to work
// in while others work too. Files over `most` are left out where the whole is
// large, and are named.
export const COPY_WHOLE_BYTES = 2 * 1024 ** 3;
export async function copyInto(root, snap, to, { contents, most = KEEP_BYTES } = {}) {
  const entries = Object.entries(snap.files);
  const whole = entries.reduce((sum, [, file]) => sum + file.size, 0) <= COPY_WHOLE_BYTES;
  const files = {};
  const leftOut = [];
  for (const [rel, file] of entries) {
    if (!whole && file.size > most) {
      leftOut.push(rel);
      continue;
    }
    const target = onDisk(to, rel);
    await mkdir(dirname(target), { recursive: true });
    try {
      await copyFile(onDisk(root, rel), target);
    } catch {
      leftOut.push(rel);
      continue;
    }
    const info = await stat(target);
    const there = await lstat(onDisk(root, rel)).catch(() => null);
    // Saved by somebody since it was looked at: the copy has the newer one.
    const newer = there === null || there.size !== file.size || there.mtimeMs !== file.mtime;
    files[rel] = { ...file, ...(newer ? await contents.take(target, info.size) : {}), mtime: info.mtimeMs, size: info.size };
  }
  // The copy holds these files and no others, so anything else in it is new.
  return { base: { at: Date.now(), files, tooMany: false, unread: [], blocked: [] }, leftOut };
}

// Two seconds must pass before a copy's times can be trusted, so the snapshot
// of a copy reads each file whose time is younger than that.
export const readJson = async (path) => JSON.parse(await readFile(path, "utf8"));
export async function writeJson(path, value) {
  await mkdir(dirname(path), { recursive: true });
  const part = `${path}.${randomBytes(4).toString("hex")}.part`;
  const file = await open(part, "w");
  try {
    await file.writeFile(JSON.stringify(value));
    await file.sync();
  } finally {
    await file.close();
  }
  await rename(part, path);
}
