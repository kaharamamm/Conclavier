// One folder for every AI (H8, D348, D349): where a project's or a chat's
// files are, and what each answer did to them.
//
// What holds:
//
//   - The person has one folder. Under it, Projects\<name> for a project and
//     Chats\<name> for a chat outside one, made when it is first needed. It is
//     by project, never by AI; who made a file is on record here, not in the
//     folder. A folder the person already has may be a project's own instead,
//     and stays where it is.
//   - An AI is given that one folder, or a copy of it, and nothing beside it.
//   - One answer at a time works in the folder itself. While another works
//     there, or where several were asked at once, each works in a copy, and
//     what it changed is put in when it ends. Nothing is written over what
//     somebody else changed in between: both stay, as "pitch (Claude).md" and
//     so on, until the person picks one.
//   - What an answer changed can be undone while nobody changed it since. What
//     is undone goes to the Recycle Bin: a file the person saved in the folder
//     while an AI worked in it cannot be told from the AI's own.
//   - A file that is there is replaced or taken out in one way only, swap.mjs:
//     all of an answer's files or none, together with their record.
//   - If the drive is gone nothing is made anywhere else. Work that needs the
//     folder waits.
//   - Nothing here deletes a project's or a chat's folder.
//   - The page names no path: a row it is shown has a key of its own, which is
//     looked up here.

import { randomBytes } from "node:crypto";
import { constants, existsSync, lstatSync, mkdirSync, readdirSync, realpathSync, renameSync, statSync } from "node:fs";
import { copyFile, lstat, mkdir, readdir, rm, rmdir, stat, writeFile } from "node:fs/promises";
import { basename, isAbsolute, join, parse as parsePath, relative, resolve } from "node:path";
import { InputError } from "../domain/validate.mjs";
import { formatBytes } from "../domain/media.mjs";
import { newId, isId } from "../store/ids.mjs";
import { parse } from "../store/records.mjs";
import { createSessionFolder, realOf, repositoryOf, within } from "../codex/workspace.mjs";
import { firstFree, folderName, numberedName, opensSafely, versionName } from "./names.mjs";
import { FILES_MAX, changesBetween, copyInto, countLines, createContents, currentSha, onDisk, plainParents, putBytes, readJson, shaOf, snapshot, walk, writeJson } from "./store.mjs";
import { createSwaps, putFile } from "./swap.mjs";

export const FOLDER_NAME = "Conclavier";
const AI_OF = { "claude-code": "claude", "codex-chat": "chatgpt", antigravity: "gemini" };
export const aiTone = (adapterId) => AI_OF[adapterId] ?? null;
const same = (a, b) => (process.platform === "win32" ? a.toLowerCase() === b.toLowerCase() : a === b);
const UNNAMED = "New conversation";
const RETRY_MS = 60_000;
const MOVING_WORDS = "Your folder is being moved. Try again when that is done.";
const FILES_SHOWN = 40;
const KEYS_MAX = 30_000;
// How many changes keep what was there before them.
const CHANGES_KEPT = 1_000;

export class FolderGone extends Error {
  constructor(message) {
    super(message);
    this.name = "FolderGone";
    this.code = "folder_gone";
  }
}

// `defaultRoot` is where the folder is until the person chooses; `dir` is this
// app's own place for what was there before, `rooms` for the copies, and
// `chatsRoot` where chats kept their files before there was one folder. A root
// is never in or around `forbidden`, in `denied`, or around `homes` (a home
// folder, Documents, the Desktop). In a try of an upgrade (`trial`) everything
// is under `defaultRoot`: the person's own folder is not touched.
export function createPlaces({ db, records, defaultRoot, rootKnown = true, dir, rooms, chatsRoot = null, forbidden = [], denied = [], homes = [], trash = null, trial = false, tell = () => {}, log = () => {}, filesMax = FILES_MAX, rename = renameSync }) {
  const contents = createContents(join(dir, "contents"));
  const lastFile = (placeId) => join(dir, "last", `${placeId}.json`);
  const baseFile = (workId) => join(dir, "base", `${workId}.json`);

  // ---- the one folder ---------------------------------------------------------------------
  const chosenRoot = () => (trial ? null : records.setting("folder_root"));
  // Where Windows does not say where Documents is, a folder made before is still the one meant.
  const rootPath = () => chosenRoot() ?? (rootKnown || trial ? null : records.setting("folder_made")) ?? defaultRoot;
  const isFolder = (path) => {
    try {
      return statSync(path).isDirectory();
    } catch {
      return false;
    }
  };
  const used = () => db.get("SELECT count(*) AS n FROM places WHERE rel IS NOT NULL").n > 0;

  // "ok", "new" (nothing is in it yet, and it can be made) or "gone".
  function rootState() {
    const path = rootPath();
    if (isFolder(path)) return { state: "ok", path };
    const drive = parsePath(path).root;
    if (!isFolder(drive)) return { state: "gone", path, why: `${drive.replace(/\\$/, "")} is not connected.` };
    if (used() || records.setting("folder_made") === path) return { state: "gone", path, why: `${path} is not there.` };
    return { state: "new", path };
  }
  const waitWords = (why) => `${why} Work that needs your files waits until it is back.`;

  // Why a folder may not be the one folder, or a project's own; or null.
  function refusal(path, { own = false, choosing = true, library: other = true } = {}) {
    if (typeof path !== "string" || !isAbsolute(path)) return "That is not a folder on this computer.";
    if (/^[\\/]{2}/.test(path)) return "A folder on another computer cannot be used.";
    const real = realOf(resolve(path));
    if (same(parsePath(real).root, real)) return "A whole drive cannot be used. Choose a folder on it.";
    for (const place of forbidden) {
      const kept = realOf(resolve(place));
      if (within(kept, real) || within(real, kept)) return "That folder holds this app\u{2019}s own files. Choose another.";
    }
    if (choosing) for (const place of denied) {
      const kept = realOf(resolve(place));
      if (within(kept, real) || within(real, kept)) return "Your AIs\u{2019} programs cannot work in that folder. Choose another.";
    }
    for (const place of [process.env.SystemRoot, process.env.ProgramFiles, process.env["ProgramFiles(x86)"], process.env.ProgramData].filter(Boolean)) if (within(realOf(place), real) || within(real, realOf(place))) return "That is a folder of Windows or of your programs. Choose another.";
    // The shared library is only looked in and copied from (D350).
    const library = other ? records.setting("library_root") : null;
    if (library && (within(realOf(library), real) || within(real, realOf(library)))) return "That folder is your shared library, or holds it, and your AIs only copy from that. Choose another.";
    // A home folder, Documents, the Desktop: every AI would see all of it.
    if (homes.some((home) => within(real, realOf(resolve(home))))) return "That folder holds much more than one project. Choose a folder in it.";
    if (repositoryOf(real)) return own ? "That folder is inside a git repository. Choose the repository\u{2019}s own top folder." : "The folder cannot be inside a git repository.";
    if (own && within(realOf(rootPath()), real)) return "That folder is already in your Conclavier folder.";
    if (own && within(real, realOf(rootPath()))) return "That folder holds your Conclavier folder.";
    return null;
  }

  const formerRoots = () => parse(records.setting("folder_former"), []);
  // The folder the person means by one they chose: an empty one, or one named
  // Conclavier, as it is; otherwise a folder Conclavier in it.
  function rootFrom(path) {
    const plain = resolve(path);
    if (same(parsePath(plain).root, plain)) return join(plain, FOLDER_NAME);
    // So is one it was before, whatever is in it: its drive is back.
    if (same(basename(plain), FOLDER_NAME) || formerRoots().some((one) => same(one, plain))) return plain;
    try {
      return readdirSync(plain).length === 0 ? plain : join(plain, FOLDER_NAME);
    } catch {
      return plain;
    }
  }

  function needRoot() {
    const now = rootState();
    if (now.state === "gone") throw new FolderGone(waitWords(now.why));
    if (now.state === "new") mkdirSync(now.path, { recursive: true });
    const bad = refusal(now.path, { choosing: false });
    if (bad) throw new Error(bad);
    if (records.setting("folder_made") !== now.path) records.setSetting("folder_made", now.path);
    return realpathSync.native(now.path);
  }

  // ---- places -----------------------------------------------------------------------------
  const placeOf = ({ projectId = null, conversationId = null }) => (projectId ? db.get("SELECT * FROM places WHERE project_id = ?", projectId) : conversationId ? db.get("SELECT * FROM places WHERE conversation_id = ?", conversationId) : null) ?? null;
  const placeById = (id) => records.byId("places", id);
  const conversationOf = (id) => records.byId("conversations", id);
  // The place a chat works in: its project's, or its own.
  const placeForChat = (conversation) => (conversation.project_id ? placeOf({ projectId: conversation.project_id }) : placeOf({ conversationId: conversation.id }));
  // A chat nobody named is called after its first message.
  const chatName = (conversation) => {
    if (!conversation) return undefined;
    if (conversation.title !== UNNAMED) return conversation.title;
    const first = db.get("SELECT body FROM messages WHERE conversation_id = ? AND author_kind = 'person' ORDER BY seq LIMIT 1", conversation.id)?.body ?? "";
    const words = first.split("\n").find((one) => one.trim() !== "")?.trim().split(/\s+/).slice(0, 6).join(" ") ?? "";
    return words === "" ? conversation.title : words;
  };
  const nameOf = (place) => (place.project_id ? records.byId("projects", place.project_id)?.name : chatName(conversationOf(place.conversation_id))) ?? "Untitled";
  const pathOf = (place) => (place.own_path ? (trial ? join(defaultRoot, "Own folders", folderName(basename(place.own_path))) : place.own_path) : join(rootPath(), ...place.rel.split("/")));
  const dirId = (path) => {
    const info = statSync(path, { bigint: true });
    return `${info.dev}:${info.ino}`;
  };
  const plainFolder = (path) => {
    try {
      const info = lstatSync(path);
      return info.isDirectory() && !info.isSymbolicLink();
    } catch {
      return false;
    }
  };

  // The place's folder as it is on disk, checked each time: a plain folder,
  // where it is on record. One the person renamed in Windows is followed; one
  // that is gone is made again, empty, in the person's one folder only.
  function folderFor(place) {
    const path = pathOf(place);
    if (place.own_path) {
      if (trial) mkdirSync(path, { recursive: true });
      if (!plainFolder(path)) throw new FolderGone(waitWords(`${path} is not there.`));
      return realpathSync.native(path);
    }
    const root = needRoot();
    if (plainFolder(path)) {
      const real = realpathSync.native(path);
      if (!within(root, real) || same(root, real)) throw new Error("That folder is not where it was made.");
      if (place.dir_id === null) records.update("places", place.id, { dir_id: dirId(real) });
      return real;
    }
    if (existsSync(path)) throw new Error(`${path} is not a folder.`);
    const [kind] = place.rel.split("/");
    const parent = join(root, kind);
    if (place.dir_id && plainFolder(parent)) {
      for (const entry of readdirSync(parent, { withFileTypes: true })) {
        if (!entry.isDirectory() || entry.isSymbolicLink()) continue;
        const found = join(parent, entry.name);
        const rel = `${kind}/${entry.name}`;
        if (dirId(found) !== place.dir_id || db.get("SELECT 1 AS n FROM places WHERE rel = ? AND id <> ?", rel, place.id)) continue;
        records.tx(() => {
          records.update("places", place.id, { rel, updated_at: records.iso() });
          records.event({ type: "folder.followed", projectId: place.project_id, conversationId: place.conversation_id, subjectId: place.id, summary: `The folder of \u{201c}${nameOf(place)}\u{201d} was renamed in Windows to ${entry.name}. Conclavier goes on in it.` });
        });
        return realpathSync.native(found);
      }
    }
    mkdirSync(path, { recursive: true });
    const real = realpathSync.native(path);
    if (!within(root, real)) throw new Error("That folder is not where it was made.");
    records.tx(() => {
      records.update("places", place.id, { dir_id: dirId(real), updated_at: records.iso() });
      records.event({ type: "folder.made_again", projectId: place.project_id, conversationId: place.conversation_id, subjectId: place.id, summary: `The folder of \u{201c}${nameOf(place)}\u{201d} was not there any more, so an empty one was made at ${real}.` });
    });
    return real;
  }

  function makePlace({ projectId = null, conversationId = null, ownPath = null }) {
    const name = projectId ? records.byId("projects", projectId)?.name : chatName(conversationOf(conversationId));
    if (name === undefined) throw new Error("There is no such project or chat.");
    const id = newId("plc");
    const at = records.iso();
    const owner = { project_id: projectId, conversation_id: projectId ? null : conversationId };
    if (ownPath) {
      records.tx(() => {
        records.insert("places", { id, ...owner, rel: null, own_path: ownPath, dir_id: null, created_at: at, updated_at: at });
        records.event({ type: "folder.own", projectId, subjectId: id, summary: `You gave \u{201c}${name}\u{201d} your own folder, ${ownPath}. It stays where it is.` });
      });
      return placeById(id);
    }
    const root = needRoot();
    const kind = projectId ? "Projects" : "Chats";
    const free = firstFree(folderName(name, projectId ? "Project" : "Chat"), (one) => existsSync(join(root, kind, one)) || Boolean(db.get("SELECT 1 AS n FROM places WHERE rel = ?", `${kind}/${one}`)));
    const path = join(root, kind, free);
    mkdirSync(path, { recursive: true });
    records.tx(() => {
      records.insert("places", { id, ...owner, rel: `${kind}/${free}`, own_path: null, dir_id: dirId(path), created_at: at, updated_at: at });
      records.event({ type: "folder.made", projectId, conversationId: owner.conversation_id, subjectId: id, summary: `The folder of \u{201c}${name}\u{201d} was made at ${path}.` });
    });
    return placeById(id);
  }
  const ensureFor = (conversation) => placeForChat(conversation) ?? makePlace(conversation.project_id ? { projectId: conversation.project_id } : { conversationId: conversation.id });

  // ---- one thing at a time in a place -------------------------------------------------------
  const locks = new Map();
  function locked(key, work) {
    const before = locks.get(key) ?? Promise.resolve();
    const mine = before.then(work);
    const kept = mine.then(
      () => {},
      () => {},
    );
    locks.set(key, kept);
    kept.then(() => {
      if (locks.get(key) === kept) locks.delete(key);
    });
    return mine;
  }
  // Who works in which place now, by its place's id, or the chat's while it has none.
  const working = new Map();
  const busy = (key) => (working.get(key)?.size ?? 0) > 0;
  const hold = (key, job) => {
    if (!working.has(key)) working.set(key, new Set());
    working.get(key).add(job);
  };
  const letGo = (key, job) => {
    working.get(key)?.delete(job);
    if (!busy(key)) working.delete(key);
  };

  async function look(place, folder) {
    const prior = await readJson(lastFile(place.id)).catch(() => null);
    const snap = await snapshot(folder, { prior, contents });
    // Only what spares reading every file again: an older one does no harm.
    await writeJson(lastFile(place.id), snap).catch((error) => log(`a list of files could not be kept: ${error?.message ?? error}`));
    return snap;
  }

  async function markFile(place, folder, path, who, ai, at) {
    const info = await stat(onDisk(folder, path)).catch(() => null);
    db.run("DELETE FROM place_files WHERE place_id = ? AND path = ?", place.id, path);
    if (info?.isFile()) db.run("INSERT INTO place_files (place_id, path, who, ai, size, mtime_ms, changed_at) VALUES (?, ?, ?, ?, ?, ?, ?)", place.id, path, who, ai, info.size, info.mtimeMs, at);
  }

  // The files a chat had before there was one folder, if any are left there.
  const oldFolder = (conversationId) => {
    if (chatsRoot === null || !isId(conversationId, "cnv")) return null;
    const old = join(chatsRoot, conversationId, "work");
    try {
      return plainFolder(old) && readdirSync(old).length > 0 ? old : null;
    } catch {
      return null;
    }
  };

  const swaps = createSwaps({ db, records, contents, trash, log, unsettled: () => again(), nameBeside: (folder, path, more, bin) => versionName(path, bin ? "undone" : "before", taken(folder, more)) });

  // Files of an earlier change that could not all be put in, or back, come
  // first: nothing else is done in the place while one is left.
  async function settled(place, folder) {
    if (!swaps.placesLeft().some((left) => left.place_id === place.id)) return true;
    const { whole, paths } = await swaps.mendAll(place.id, folder);
    await quietly(() => known(place, folder, paths));
    return whole;
  }
  const UNSETTLED = "Files of an earlier change are still being put back, and one of them is open in another program. Close it, and try again.";

  // ---- an answer that may change files --------------------------------------------------------
  // Given at once, before anything is sent: which folder the answer works in.
  // `begin` makes it ready, `finish` puts on record what the answer did.
  function open({ conversationId, requestId = null, runId = null, taskId = null, roundKey = null, who, ai = null, together = false }) {
    const conversation = conversationOf(conversationId);
    if (!conversation) throw new Error("There is no such chat.");
    const now = rootState();
    if (moving && !placeForChat(conversation)?.own_path) throw new FolderGone(MOVING_WORDS);
    if (now.state === "gone" && !placeForChat(conversation)?.own_path) throw new FolderGone(waitWords(now.why));
    // A project's folder is there from the start; a chat's own once there is a file for it.
    const place = conversation.project_id || oldFolder(conversation.id) ? ensureFor(conversation) : placeOf({ conversationId: conversation.id });
    const key = place?.id ?? conversation.id;
    const there = place ? folderFor(place) : null;
    const id = newId("fwk");
    const mode = !place || together || busy(key) ? "copy" : "there";
    const folder = mode === "there" ? there : createSessionFolder({ root: rooms, sessionId: id, forbidden: [] }).workspace;
    const job = { id, key, mode, folder, placeId: place?.id ?? null, conversationId, requestId, runId, taskId, roundKey: roundKey ?? requestId ?? taskId ?? id, who, ai, base: null, leftOut: [], ended: false };
    hold(key, job);
    try {
      records.insert("folder_work", { id, place_id: job.placeId, conversation_id: conversationId, request_id: requestId, run_id: runId, task_id: taskId, round_key: job.roundKey, mode, folder, who, ai, started_at: records.iso() });
    } catch (error) {
      letGo(key, job);
      throw error;
    }
    // `shared`: a copy, because others work in the folder at the same time.
    return { id, folder, mode, shared: mode === "copy" && place !== null, begin: () => (job.beginning = begin(job)), finish: () => finish(job), keepPicture: (bytes, name) => keepPicture(job, bytes, name) };
  }

  async function begin(job) {
    if (job.placeId === null) {
      job.base = { at: Date.now(), files: {}, tooMany: false, unread: [], blocked: [] };
    } else {
      const place = placeById(job.placeId);
      await bringOld(job.conversationId, place);
      await locked(place.id, async () => {
        const folder = folderFor(place);
        if (!(await settled(place, folder))) throw new Error(UNSETTLED);
        const snap = await look(place, folder);
        if (job.mode === "there") job.base = snap;
        else {
          const made = await copyInto(folder, snap, job.folder, { contents });
          job.base = made.base;
          job.leftOut = made.leftOut;
        }
      });
    }
    await writeJson(baseFile(job.id), job.base);
  }

  // A picture the AI made on its plan, as a file of the folder too.
  async function keepPicture(job, bytes, name) {
    if (job.ended) return false;
    const rel = numberedName(`pictures/${folderName(name, "picture.png")}`, taken(job.folder));
    await putBytes(job.folder, rel, bytes);
    return true;
  }

  // Never throws: what could not be put in the folder, or on record, is kept
  // and tried again: each minute, when the person looks again, and at the next
  // start. The record and the end of the work are one transaction, so what is
  // on record is never put in again.
  async function finish(job) {
    if (job.ended) return null;
    job.ended = true;
    let change = null;
    let done = false;
    try {
      await job.beginning?.catch(() => {});
      change = await land(job);
      db.run("DELETE FROM folder_work WHERE id = ?", job.id);
      done = true;
    } catch (error) {
      log(`what an answer did to its files could not be put on record: ${error?.message ?? error}`);
      if (db.get("SELECT 1 AS n FROM folder_work WHERE id = ?", job.id)) again();
      tell(job.conversationId);
    } finally {
      letGo(job.key, job);
      if (job.placeId !== null) letGo(job.placeId, job);
    }
    if (done) {
      await rm(baseFile(job.id), { force: true }).catch(() => {});
      if (job.mode === "copy") await dropRoom(job.id);
    }
    await applyPending().catch((error) => log(`a folder could not be moved or renamed: ${error?.message ?? error}`));
    if (change) tell(job.conversationId);
    if (working.size === 0 && !retrying) await sweep();
    return change;
  }
  let retry = null;
  let retrying = false;
  function again() {
    if (retry !== null) return;
    retry = setTimeout(() => {
      retry = null;
      landLeft().catch((error) => log(`what earlier answers did to their files could not be read: ${error?.message ?? error}`));
    }, RETRY_MS);
    retry.unref?.();
  }
  // Copies nobody works in are taken away. The copies are listed first: one
  // made after that is not on the list, one made before is on record.
  async function sweep() {
    const all = (await readdir(rooms).catch(() => [])).filter((name) => isId(name, "fwk"));
    const open = new Set(db.all("SELECT id FROM folder_work").map((row) => row.id));
    for (const name of all) if (!open.has(name)) await dropRoom(name);
  }

  // A copy's room is this app's own; a link an AI put in it is taken out, not
  // followed. One that cannot go now goes with a later sweep.
  // One with files that are nowhere else is kept, whoever sweeps (D362).
  const keptMark = (id) => join(rooms, id, "kept.txt");
  const dropRoom = async (id) => existsSync(keptMark(id)) || rm(join(rooms, id), { recursive: true, force: true, maxRetries: 2, retryDelay: 100 }).catch((error) => log(`a copy of a folder could not be taken away: ${error?.message ?? error}`));

  async function land(job) {
    // Never begun: nothing was given to the AI.
    if (job.base === null) return null;
    if (job.mode === "there") {
      const place = placeById(job.placeId);
      return locked(place.id, async () => {
        const folder = folderFor(place);
        const after = await look(place, folder);
        const changes = changesBetween(job.base, after);
        if (changes.length === 0) return null;
        // Put on record later than it ended: what the person did meanwhile
        // cannot be told from what the AI did, so it is not offered to undo.
        const files = (await Promise.all(changes.map(described))).map((file) => (job.late ? { ...file, unsure: true } : file));
        const id = newId("fch");
        const note = job.late ? "Conclavier could not follow this answer to its end, so some of these changes may be yours." : after.tooMany || job.base.tooMany ? "The folder holds more files than Conclavier keeps track of." : null;
        records.tx(() => record(job, place, id, files, note));
        await marked(place, folder, job, id, files);
        return id;
      });
    }
    // The copy began with its base's files, so as many again as are kept
    // track of are looked at beside them (D362).
    const after = await snapshot(job.folder, { prior: job.base, contents, max: Object.keys(job.base.files).length + filesMax });
    // The copy is taken away afterwards, so all of it is read, or it waits.
    const shut = [...after.blocked, ...after.unread];
    if (shut.length > 0) throw new Error(`${named(shut)} in the copy cannot be read yet`);
    const changes = changesBetween(job.base, after);
    if (changes.length === 0) return null;
    // A chat's folder is made with its first file. The chat may have gone into
    // a project while the AI worked: its files go where the chat is now.
    const place = job.placeId !== null ? placeById(job.placeId) : ensureFor(conversationOf(job.conversationId));
    if (job.placeId === null) {
      job.placeId = place.id;
      hold(place.id, job);
    }
    return locked(place.id, async () => {
      const folder = folderFor(place);
      const id = newId("fch");
      if (!(await settled(place, folder))) throw new Error("files of an earlier change are still being put back");
      // What was not looked at is nowhere else: the copy stays, and is named.
      if (after.tooMany) await writeFile(keptMark(job.id), "This copy holds files that were not put in the folder. Conclavier keeps it.\n");
      const note = after.tooMany ? `It made more files than Conclavier keeps track of, and not all of them are in the folder. All of them are kept in ${job.folder}.` : null;
      // One that another program holds is put beside instead, and one that was
      // saved while this was worked out is looked at again.
      const held = new Set();
      for (let tries = 0; tries < 200; tries += 1) {
        const { files, versions, moves, wrote } = await planOf({ job, id, place, folder, changes, held });
        if (files.length === 0) return null;
        const done = await swaps.swap(place.id, folder, moves, () => record(job, place, id, files, note, versions));
        if (done.ok) {
          await marked(place, folder, job, id, files, versions);
          // What was put in is known to the answer that works there now, and is not taken for its own.
          await quietly(() => known(place, folder, wrote, job));
          await quietly(() => look(place, folder));
          return id;
        }
        if (done.code === "unsettled") throw new Error(`${done.path} is open in another program`);
        if (done.code === "source") throw new Error(`${done.path} changed in the copy`);
        if (done.code === "held") held.add(done.path);
      }
      throw new Error("the folder changed all the time");
    });
  }
  // After the record, nothing that fails makes the work be done again.
  const quietly = (work) => Promise.resolve().then(work).catch((error) => log(`a list of files could not be brought up to date: ${error?.message ?? error}`));

  // Files somebody else put in the folder or took out, made known to the
  // answers that work there.
  async function known(place, folder, paths, but = null) {
    for (const other of working.get(place.id) ?? []) {
      if (other === but || other.mode !== "there" || other.base === null) continue;
      for (const { path, gone = false } of paths) {
        const info = gone ? null : await lstat(onDisk(folder, path)).catch(() => null);
        if (!info?.isFile()) delete other.base.files[path];
        else other.base.files[path] = { size: info.size, mtime: info.mtimeMs, ...(await contents.take(onDisk(folder, path), info.size)) };
      }
      await writeJson(baseFile(other.id), other.base);
    }
  }

  // Size, and lines added and taken out, as the row under an answer says them.
  async function described(change) {
    let lines = null;
    if (change.kind === "changed" && (await contents.has(change.before)) && (await contents.has(change.after))) lines = countLines(await contents.read(change.before), await contents.read(change.after));
    return { path: change.path, kind: change.kind, before: change.before, after: change.after, size: change.size, ...(lines ?? {}) };
  }

  // What a file is taken for that another program has open: nobody's to touch.
  const heldByAnother = (error) => {
    if (["EBUSY", "EPERM", "EACCES"].includes(error?.code)) return "other";
    throw error;
  };
  const taken = (folder, more = []) => (path) => existsSync(onDisk(folder, path)) || more.some((one) => same(one, path));

  // Where a version of a file is put. A plain file, or a link, may stand where
  // the AI's copy has a folder: then the folder gets the version's name.
  async function besideOf(folder, path, who, more) {
    if (await plainParents(folder, path)) return versionName(path, who, taken(folder, more));
    const parts = path.split("/");
    for (let n = 1; n < parts.length; n += 1) {
      const top = parts.slice(0, n).join("/");
      if (await plainParents(folder, `${top}/x`)) continue;
      const free = versionName(top, who, (one) => {
        try {
          const info = lstatSync(onDisk(folder, one));
          return !info.isDirectory() || info.isSymbolicLink();
        } catch {
          return false;
        }
      });
      return numberedName([free, ...parts.slice(n)].join("/"), taken(folder, more));
    }
    return versionName(path, who, taken(folder, more));
  }

  // What a copy's changes come to in the folder as it is now: which files are
  // put to what, which become versions beside, and what the row says. Nothing
  // is changed here. `held` are paths another program has open.
  async function planOf({ job, id, place, folder, changes, held }) {
    const files = [];
    const versions = [];
    const moves = [];
    const wrote = [];
    const at = records.iso();
    const nowOf = async (path) => (held.has(path) ? "other" : currentSha(folder, path).catch(heldByAnother));
    const more = () => [...moves, ...changes].map((one) => one.path);
    const keep = async (path, who, ai, changeId, sha, size, base, source) => {
      const beside = await besideOf(folder, path, who, more());
      const row = { id: newId("fvr"), place_id: place.id, change_id: changeId, round_key: job.roundKey, path, held_path: beside, who, ai, sha, base_sha: base, size, state: "waiting", created_at: at, decided_at: null };
      versions.push(row);
      moves.push({ path: beside, from: null, to: sha, source });
      wrote.push({ path: beside });
      return row;
    };
    // A name whose letters only changed case is the same file on Windows.
    const renamedTo = new Map();
    for (const change of changes) {
      const old = change.kind === "new" ? changes.find((one) => one.kind === "deleted" && same(one.path, change.path)) : null;
      if (old) renamedTo.set(old, change);
    }
    const renames = new Set(renamedTo.values());
    for (const change of changes) {
      if (renames.has(change)) continue;
      const source = onDisk(job.folder, change.path);
      if (change.kind === "deleted") {
        const now = await nowOf(change.path);
        const next = renamedTo.get(change);
        if (!next) {
          if (now !== change.before) continue;
          moves.push({ path: change.path, from: change.before, to: null });
          wrote.push({ path: change.path, gone: true });
          files.push(await described(change));
        } else if (now === change.before) {
          moves.push({ path: change.path, from: change.before, to: null }, { path: next.path, from: null, to: next.after, source: onDisk(job.folder, next.path) });
          wrote.push({ path: change.path, gone: true }, { path: next.path });
          files.push(await described(change), await described(next));
        } else if (now === null) {
          moves.push({ path: next.path, from: null, to: next.after, source: onDisk(job.folder, next.path) });
          wrote.push({ path: next.path });
          files.push(await described(next));
        } else if (now !== next.after && next.after !== change.before) {
          // Open elsewhere, or somebody changed it: it keeps its name, and
          // what the AI wrote is put beside it.
          const mine = await keep(change.path, job.who, job.ai, id, next.after, next.size, change.before, onDisk(job.folder, next.path));
          files.push({ ...(await described(next)), path: change.path, version: mine.id });
        }
        continue;
      }
      const now = await nowOf(change.path);
      // Somebody else put the same there: not this answer's to undo.
      if (now === change.after) {
        files.push({ ...(await described(change)), already: true });
        continue;
      }
      const others = db.all("SELECT * FROM file_versions WHERE place_id = ? AND path = ? AND round_key = ? AND state <> 'undone' ORDER BY created_at, rowid", place.id, change.path, job.roundKey);
      if (now === change.before && others.length === 0) {
        moves.push({ path: change.path, from: now, to: change.after, source });
        wrote.push({ path: change.path });
        files.push(await described(change));
        continue;
      }
      let base = others.length > 0 ? others[0].base_sha : change.before;
      // Another AI of the same round wrote it first, and nobody touched it
      // since: that one is a version too, and what was there before comes back.
      if (others.length === 0 && now !== null && now !== "other") {
        const first = db
          .all("SELECT * FROM file_changes WHERE place_id = ? AND round_key = ? AND state = 'kept' ORDER BY created_at DESC, rowid DESC", place.id, job.roundKey)
          .map((row) => ({ row, file: parse(row.files_json, []).find((file) => same(file.path, change.path) && !file.version && !file.already) }))
          .find(({ file }) => file && file.after === now);
        // Before the first of them wrote, not before this one began: the person
        // may have saved it while the copies were made.
        if (first && (first.file.before === null || (await contents.has(first.file.before)))) {
          base = first.file.before;
          const version = await keep(change.path, first.row.who, first.row.ai, first.row.id, now, first.file.size, base, onDisk(folder, change.path));
          version.of = first.file.path;
          moves.push({ path: change.path, from: now, to: base });
          wrote.push({ path: change.path, gone: base === null });
        }
      }
      const mine = await keep(change.path, job.who, job.ai, id, change.after, change.size, base, source);
      files.push({ ...(await described(change)), version: mine.id });
    }
    files.sort((a, b) => a.path.localeCompare(b.path));
    return { files, versions, moves, wrote };
  }

  // On record, inside the transaction of the caller: what the answer did, and
  // that its work is over.
  function record(job, place, id, files, note, versions = []) {
    const at = records.iso();
    const left = job.leftOut.length ? `${job.leftOut.length === 1 ? "One large file was" : `${job.leftOut.length} large files were`} not given to it.` : null;
    records.insert("file_changes", { id, place_id: place.id, conversation_id: job.conversationId, request_id: job.requestId, run_id: job.runId, task_id: job.taskId, round_key: job.roundKey, who: job.who, ai: job.ai, files_json: JSON.stringify(files), note: [left, note].filter(Boolean).join(" ") || null, state: "kept", created_at: at });
    for (const { of, ...version } of versions) {
      records.insert("file_versions", version);
      if (of === undefined) continue;
      // The row of the answer that wrote it first names its version now.
      const row = records.byId("file_changes", version.change_id);
      records.update("file_changes", row.id, { files_json: JSON.stringify(parse(row.files_json, []).map((file) => (file.path === of && !file.version ? { ...file, version: version.id } : file))) });
    }
    const said = files.slice(0, 3).map((file) => file.path).join(", ");
    records.event({ type: "files.changed", projectId: place.project_id, conversationId: job.conversationId, runId: job.runId, taskId: job.taskId, subjectId: id, summary: `${job.who} ${files.every((file) => file.kind === "new") ? "made" : "changed"} ${files.length === 1 ? said : `${files.length} files (${said}${files.length > 3 ? ", \u{2026}" : ""})`} in the folder of \u{201c}${nameOf(place)}\u{201d}.`, data: { files: files.length } });
    db.run("DELETE FROM folder_work WHERE id = ?", job.id);
  }
  // Who each file is by now, for the lists the person is shown.
  const marked = (place, folder, job, id, files, versions = []) =>
    quietly(async () => {
      const at = records.byId("file_changes", id).created_at;
      for (const file of files) {
        if (file.kind === "deleted") db.run("DELETE FROM place_files WHERE place_id = ? AND path = ?", place.id, file.path);
        else if (!file.version && !file.already) await markFile(place, folder, file.path, job.who, job.ai, at);
      }
      for (const version of versions) await markFile(place, folder, version.held_path, version.who, version.ai, at);
      for (const path of new Set(versions.map((one) => one.path))) await markAgain(place, folder, path);
    });

  // Who a file is by when it was put back to what it was: the last to write that content.
  async function markAgain(place, folder, path) {
    const sha = await currentSha(folder, path).catch(heldByAnother);
    db.run("DELETE FROM place_files WHERE place_id = ? AND path = ?", place.id, path);
    if (sha === null || sha === "other") return;
    const by = db
      .all("SELECT who, ai, files_json, created_at FROM file_changes WHERE place_id = ? AND state = 'kept' ORDER BY created_at DESC, rowid DESC LIMIT 200", place.id)
      .find((row) => parse(row.files_json, []).some((file) => same(file.path, path) && file.after === sha && !file.version && !file.already));
    if (by) await markFile(place, folder, path, by.who, by.ai, by.created_at);
  }

  // ---- the person's presses -------------------------------------------------------------------
  // Undo what an answer, or a whole run, did to its files: all of it, and only
  // while none of it was changed since.
  // What several answers' records come to, file by file. One whose content
  // was not, at the next record, what the last one left was changed by
  // somebody else in between.
  function netOf(rows) {
    const net = new Map();
    const between = new Set();
    const versions = [];
    let unsure = false;
    const steps = [];
    for (const row of rows) {
      for (const file of parse(row.files_json, [])) {
        if (file.unsure) unsure = true;
        if (file.already) continue;
        if (!file.version) {
          steps.push({ ...file, at: row.created_at });
          continue;
        }
        const version = records.byId("file_versions", file.version);
        versions.push(version);
        // One the person picked changed the file when they picked it.
        if (version.state === "chosen") steps.push({ path: version.path, before: version.base_sha, after: version.sha, at: version.decided_at });
      }
    }
    for (const file of steps.sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0))) {
      const had = net.get(file.path);
      if (had && had.after !== file.before) between.add(file.path);
      net.set(file.path, { path: file.path, before: had ? had.before : file.before, after: file.after });
    }
    // A version a later step took out again was never there before the run.
    for (const version of versions) if (version.state === "waiting" && net.get(version.held_path)?.after === null) net.delete(version.held_path);
    return { net, between: [...between], versions, unsure };
  }
  // A name whose letters only changed case is one file on Windows: the row
  // that says the old name is gone finds the new one there.
  const alsoThere = (net, file) => file.after === null && [...net.values()].some((one) => one !== file && one.after !== null && same(one.path, file.path));

  const named = (list) => (list.length === 1 ? list[0] : `${list[0]} and ${list.length - 1} more`);

  // Puts the files of an answer, or of a run, back to what they were before it.
  async function undo({ requestId = null, runId = null }) {
    const rows = isId(requestId, "req")
      ? db.all("SELECT * FROM file_changes WHERE request_id = ? AND state = 'kept' ORDER BY created_at, rowid", requestId)
      : isId(runId, "run")
        ? db.all("SELECT * FROM file_changes WHERE run_id = ? AND state = 'kept' ORDER BY created_at, rowid", runId)
        : [];
    if (moving) return { ok: false, code: "busy", message: MOVING_WORDS };
    if (rows.length === 0) return { ok: false, code: "nothing", message: "There is nothing left to undo." };
    if (new Set(rows.map((row) => row.place_id)).size > 1) return { ok: false, code: "moved", message: "These files are in more than one folder now, so they are not undone together." };
    const place = placeById(rows[0].place_id);
    if (busy(place.id)) return { ok: false, code: "busy", message: "An AI is working in this folder. Undo the files when it is done." };
    const done = await locked(place.id, async () => {
      const folder = folderFor(place);
      if (!(await settled(place, folder))) return { ok: false, code: "held", message: UNSETTLED };
      const { net, between, versions, unsure } = netOf(rows);
      const nothing = "so nothing was undone.";
      if (unsure) return { ok: false, code: "unsure", message: `Conclavier could not follow that answer to its end, and some of the changes may be yours, ${nothing}` };
      if (net.size === 0 && versions.every((version) => version.state === "aside" || version.state === "undone")) return { ok: false, code: "nothing", message: "That version is not in the folder, so there is nothing to undo." };
      const changed = [...between];
      const lost = [];
      const moves = [];
      const check = async (path, from, to) => {
        const now = await currentSha(folder, path).catch(heldByAnother);
        if (now !== from) changed.push(path);
        else if (to !== null && to !== from && !(await contents.has(to))) lost.push(path);
        else if (to !== from) moves.push({ path, from, to });
      };
      for (const file of net.values()) {
        if (!alsoThere(net, file)) await check(file.path, file.after, file.before);
        else if (file.before !== null && !(await contents.has(file.before))) lost.push(file.path);
        else if (file.before !== null) moves.push({ path: file.path, from: null, to: file.before });
      }
      for (const version of versions) {
        if (version.state === "waiting" && (await currentSha(folder, version.held_path).catch(heldByAnother)) !== null) await check(version.held_path, version.sha, null);
      }
      if (changed.length) return { ok: false, code: "changed_since", message: `${named(changed)} ${changed.length === 1 ? "was" : "were"} changed since, or ${changed.length === 1 ? "is" : "are"} open in another program, ${nothing}` };
      if (lost.length) return { ok: false, code: "not_kept", message: `${named(lost)} ${lost.length === 1 ? "is" : "are"} too large or too old to put back, ${nothing}` };
      const at = records.iso();
      const swapped = await swaps.swap(place.id, folder, moves, () => {
        for (const row of rows) records.update("file_changes", row.id, { state: "undone", undone_at: at });
        for (const version of versions) records.update("file_versions", version.id, { state: "undone", decided_at: at });
        const n = net.size + versions.filter((version) => version.state !== "chosen").length;
        for (const version of versions) db.run("DELETE FROM place_files WHERE place_id = ? AND path = ?", place.id, version.held_path);
        records.event({ type: "files.undone", projectId: place.project_id, conversationId: rows[0].conversation_id, runId: rows[0].run_id, subjectId: rows[0].id, summary: `You undid what ${runId ? "a run" : rows[0].who} did to ${n === 1 ? "a file" : `${n} files`} in the folder of \u{201c}${nameOf(place)}\u{201d}.` });
      }, { bin: true });
      if (swapped.code === "unsettled") return { ok: false, code: "held", message: `${swapped.path} is open in another program, so it is not undone. What was begun is put back when it is closed.` };
      if (!swapped.ok) return { ok: false, code: swapped.code === "held" ? "held" : "changed_since", message: `${swapped.path} ${swapped.code === "held" ? "is open in another program" : swapped.code === "source" ? "cannot be put back as it was" : "was changed just now"}, ${nothing}` };
      await quietly(async () => {
        for (const path of new Set([...net.keys(), ...versions.map((one) => one.path)])) await markAgain(place, folder, path);
      });
      await quietly(() => look(place, folder));
      return { ok: true, conversationId: rows[0].conversation_id };
    });
    if (!done.ok) return done;
    tell(done.conversationId);
    return { ok: true };
  }

  // The person picks one of the versions several AIs wrote of one file. The
  // others leave the folder and stay here; another can still be picked.
  async function choose({ versionId }) {
    const version = isId(versionId, "fvr") ? records.byId("file_versions", versionId) : null;
    if (!version || version.state === "undone") return { ok: false, code: "gone", message: "That version is not there any more." };
    if (version.state === "chosen") return { ok: true, changed: false };
    const place = placeById(version.place_id);
    if (moving) return { ok: false, code: "busy", message: MOVING_WORDS };
    if (busy(place.id)) return { ok: false, code: "busy", message: "An AI is working in this folder. Pick a version when it is done." };
    const change = records.byId("file_changes", version.change_id);
    const done = await locked(place.id, async () => {
      const folder = folderFor(place);
      if (!(await settled(place, folder))) return { ok: false, code: "held", message: UNSETTLED };
      const all = db.all("SELECT * FROM file_versions WHERE place_id = ? AND path = ? AND round_key = ? AND state <> 'undone'", place.id, version.path, version.round_key);
      const before = all.find((one) => one.state === "chosen") ?? null;
      const now = await currentSha(folder, version.path).catch(heldByAnother);
      // What is there is one of these versions, or what was there before them;
      // anything else is somebody's own change. A version that met one is put
      // over it only by this press, and what was there is kept.
      let over = null;
      if (now !== null && now !== (before ? before.sha : version.base_sha)) {
        if (now === "other" || all.length > 1) return { ok: false, code: "changed_since", message: `${version.path} was changed since. Rename one of the two in the folder, and pick again.` };
        over = await contents.take(onDisk(folder, version.path), (await stat(onDisk(folder, version.path))).size);
        if (!over.kept) return { ok: false, code: "not_kept", message: `The ${version.path} that is there is too large to keep, so it was not replaced. Rename one of the two in the folder.` };
      }
      const moves = [];
      // The one picked before, where it is too large to be kept here, goes
      // back beside: it can be picked again.
      let beside = null;
      if (before && now === before.sha && !(await contents.has(before.sha))) {
        beside = versionName(version.path, before.who, taken(folder));
        moves.push({ path: beside, from: null, to: before.sha, source: onDisk(folder, version.path) });
      }
      // The version as it is in the folder now, where the person changed it there.
      const heldNow = version.state === "waiting" ? await currentSha(folder, version.held_path).catch(heldByAnother) : null;
      const isOpen = (path) => ({ ok: false, code: "held", message: `${path} is open in another program, so nothing was changed. Close it, and pick again.` });
      if (heldNow === "other") return isOpen(version.held_path);
      let { sha, size } = version;
      if (heldNow !== null) {
        size = (await stat(onDisk(folder, version.held_path))).size;
        sha = (await contents.take(onDisk(folder, version.held_path), size)).sha;
        moves.push({ path: version.held_path, from: sha, to: null });
        if (now !== sha) moves.push({ path: version.path, from: now, to: sha, source: onDisk(folder, version.held_path) });
      } else if (await contents.has(version.sha)) {
        if (now !== sha) moves.push({ path: version.path, from: now, to: sha });
      } else return { ok: false, code: "gone", message: "That version is not there any more." };
      const aside = [];
      for (const other of all) {
        if (other.id === version.id || other.state === "aside" || (beside && other.id === before.id)) continue;
        if (other.state === "waiting") {
          const theirs = await currentSha(folder, other.held_path).catch(heldByAnother);
          // One the person changed, or too large to keep here, stays in the folder.
          if (theirs === other.sha && (await contents.has(other.sha))) moves.push({ path: other.held_path, from: theirs, to: null });
          else if (theirs !== null) continue;
        }
        aside.push(other);
      }
      const at = records.iso();
      const swapped = await swaps.swap(place.id, folder, moves, () => {
        records.update("file_versions", version.id, { state: "chosen", sha, size, decided_at: at, ...(over ? { base_sha: over.sha } : {}) });
        for (const other of aside) records.update("file_versions", other.id, { state: "aside", decided_at: at });
        if (beside) records.update("file_versions", before.id, { state: "waiting", held_path: beside, decided_at: null });
        for (const one of [version, ...aside]) db.run("DELETE FROM place_files WHERE place_id = ? AND path = ?", place.id, one.held_path);
        records.event({ type: "files.version_chosen", projectId: place.project_id, conversationId: change.conversation_id, subjectId: version.id, summary: `You picked ${version.who}\u{2019}s ${version.path}.${aside.length ? " The other versions left the folder and stay in the chat." : ""}` });
      });
      if (!swapped.ok) return swapped.code !== "changed" && swapped.code !== "source" ? isOpen(swapped.path) : { ok: false, code: "changed_since", message: `${swapped.path} was changed just now, so nothing was changed. Pick again.` };
      await quietly(() => markFile(place, folder, version.path, version.who, version.ai, at));
      await quietly(() => look(place, folder));
      return { ok: true, changed: true };
    });
    if (done.ok) tell(change.conversation_id);
    return done;
  }

  // ---- renaming, and a chat that goes into a project --------------------------------------------
  // The folder follows the name. While an AI works there it waits; where a
  // program holds the folder, the old name stays and is said.
  const wait = (place, what) => records.update("places", place.id, { pending_json: JSON.stringify(what) });
  function renamed({ projectId = null, conversationId = null }) {
    const place = placeOf({ projectId, conversationId });
    if (!place || place.own_path) return null;
    if (busy(place.id) || locks.has(place.id)) {
      wait(place, { rename: true });
      return { waits: true };
    }
    return renameNow(place);
  }
  function renameNow(place) {
    const [kind] = place.rel.split("/");
    const wanted = folderName(nameOf(place), kind === "Projects" ? "Project" : "Chat");
    const keep = (had, why) => {
      records.event({ type: "folder.name_kept", projectId: place.project_id, conversationId: place.conversation_id, subjectId: place.id, summary: `The folder ${had} kept its name: ${why}` });
      return { kept: true, message: `Its folder is still called ${had}: ${why}` };
    };
    const had = basename(place.rel);
    if (wanted === had) return null;
    if (moving) return keep(had, "your folder is being moved.");
    if (rootState().state !== "ok") return keep(had, "your folder is not there now.");
    let from;
    try {
      from = folderFor(place);
    } catch (error) {
      return keep(had, error.message);
    }
    const parent = join(from, "..");
    const now = basename(from);
    const free = firstFree(wanted, (one) => !same(one, now) && (existsSync(join(parent, one)) || Boolean(db.get("SELECT 1 AS n FROM places WHERE rel = ? AND id <> ?", `${kind}/${one}`, place.id))));
    if (free === now) return null;
    try {
      renameSync(from, join(parent, free));
    } catch {
      return keep(now, "a program has it open.");
    }
    records.tx(() => {
      records.update("places", place.id, { rel: `${kind}/${free}`, updated_at: records.iso() });
      records.event({ type: "folder.renamed", projectId: place.project_id, conversationId: place.conversation_id, subjectId: place.id, summary: `The folder ${now} is now called ${free}.` });
    });
    return { renamed: true };
  }

  // A chat's own folder goes into the project it was moved into, as a folder
  // of its name there. Its files' records go with it.
  async function movedInto({ conversationId, projectId }) {
    const place = placeOf({ conversationId });
    if (!place || !projectId) return null;
    if (rootState().state === "gone" || moving) {
      wait(place, { into: projectId });
      return { waits: true };
    }
    const project = placeOf({ projectId }) ?? makePlace({ projectId });
    // Work of the chat that is not in its folder yet goes there first.
    if (busy(place.id) || busy(project.id) || db.get("SELECT 1 AS n FROM folder_work WHERE place_id = ?", place.id)) {
      wait(place, { into: projectId });
      return { waits: true };
    }
    return locked(place.id, () =>
      locked(project.id, async () => {
        const from = folderFor(place);
        const top = folderFor(project);
        const name = firstFree(basename(from), (one) => existsSync(join(top, one)));
        const to = join(top, name);
        let stays = "";
        try {
          rename(from, to);
        } catch (error) {
          if (error?.code !== "EXDEV") {
            wait(place, { into: projectId });
            return { waits: true, message: "A program has the chat\u{2019}s folder open. Its files follow when it is closed." };
          }
          // The project's own folder is on another drive: copied, compared,
          // and only then taken from here.
          // Everything in it goes, a .git and a node_modules too (D362).
          const copied = [];
          let made = false;
          try {
            await mkdir(to);
            made = true;
            await copyWhole(from, to, { links: [], copied });
          } catch (error) {
            // Only what this put there goes again (D362).
            if (made) {
              await takeCopied(copied.map((one) => ({ path: one.to, sha: one.sha })));
              await takeEmpty(to);
            }
            log(`a chat's folder could not be copied into its project: ${error?.message ?? error}`);
            wait(place, { into: projectId });
            return { waits: true, message: `The chat\u{2019}s files could not all be copied to the project\u{2019}s drive, so they stay where they are for now.${made && existsSync(to) ? ` ${to} holds files that Conclavier did not put there, or could not take away again.` : ""}` };
          }
          const changed = (await takeCopied(copied.map((one) => ({ path: one.from, sha: one.sha })))).map((path) => relative(from, path));
          await takeEmpty(from);
          const left = await filesLeft(from);
          const some = (paths) => `${paths.slice(0, 3).join(", ")}${paths.length > 3 ? ", \u{2026}" : ""}`;
          if (left.length > 0) stays = ` ${left.length === 1 ? "One thing" : `${left.length} things`} in it could not be moved to the other drive (${some(left)}) and stayed in ${from}.`;
          if (changed.length > 0) stays += ` ${some(changed)} ${changed.length === 1 ? "was" : "were"} changed while ${changed.length === 1 ? "it was" : "they were"} copied: the newer one is there.`;
        }
        const under = (path) => `${name}/${path}`;
        records.tx(() => {
          for (const row of db.all("SELECT id, files_json FROM file_changes WHERE place_id = ?", place.id)) records.update("file_changes", row.id, { place_id: project.id, files_json: JSON.stringify(parse(row.files_json, []).map((file) => ({ ...file, path: under(file.path) }))) });
          for (const row of db.all("SELECT id, path, held_path FROM file_versions WHERE place_id = ?", place.id)) records.update("file_versions", row.id, { place_id: project.id, path: under(row.path), held_path: under(row.held_path) });
          db.run("UPDATE place_files SET place_id = ?, path = ? || path WHERE place_id = ?", project.id, `${name}/`, place.id);
          db.run("DELETE FROM places WHERE id = ?", place.id);
          records.event({ type: "folder.moved_in", projectId, conversationId, subjectId: project.id, summary: `The chat\u{2019}s files went with it into the project, in its folder ${name}.${stays}` });
        });
        await rm(lastFile(place.id), { force: true });
        return { moved: true };
      }),
    );
  }

  async function applyPending() {
    for (const place of db.all("SELECT * FROM places WHERE pending_json IS NOT NULL")) {
      const what = parse(place.pending_json, {}) ?? {};
      if (busy(place.id) || moving || rootState().state === "gone") continue;
      records.update("places", place.id, { pending_json: null });
      if (what.into) {
        const conversation = conversationOf(place.conversation_id);
        if (conversation?.project_id === what.into) await movedInto({ conversationId: conversation.id, projectId: what.into });
      } else if (what.rename && !place.own_path) renameNow(placeById(place.id));
    }
  }

  // ---- where the one folder is ----------------------------------------------------------------
  let moving = null;
  async function chooseRoot({ path }) {
    if (trial) return { ok: false, code: "trial", message: "In a try, files stay in the try\u{2019}s own folder." };
    if (moving) return { ok: false, code: "busy", message: "Your folder is being moved." };
    if (working.size > 0 || locks.size > 0) return { ok: false, code: "busy", message: "An AI is working on files. Choose the folder when it is done." };
    const to = rootFrom(path);
    // From this moment on no work begins in the folder.
    moving = { from: rootState().path, to, files: 0 };
    try {
      return await moveTo(to);
    } finally {
      moving = null;
      tell(null);
    }
  }
  async function moveTo(to) {
    const bad = refusal(to);
    if (bad) return { ok: false, code: "not_allowed", message: bad };
    const now = rootState();
    const from = now.path;
    if (same(realOf(to), realOf(from)) && now.state === "ok") {
      if (chosenRoot() === null) records.setSetting("folder_root", to);
      return { ok: true, changed: false };
    }
    // Where nothing is there yet, or the old place is gone, it is only chosen.
    // Neither is anything copied from a folder with no file in it: that is how
    // one goes back to a folder whose drive was away.
    const copy = now.state === "ok" && used() && (await walk(from, { max: 1 })).files.size > 0;
    if (copy && (within(realOf(from), realOf(to)) || within(realOf(to), realOf(from)))) return { ok: false, code: "not_allowed", message: "The new folder cannot be inside the old one, or around it." };
    if (copy && existsSync(to) && readdirSync(to).length > 0) return { ok: false, code: "not_empty", message: `${to} already has files in it. Choose an empty folder.` };
    try {
      await mkdir(to, { recursive: true });
      const probe = join(to, `.conclavier-${randomBytes(6).toString("hex")}`);
      await writeFile(probe, "", { flag: "wx" });
      await rm(probe);
    } catch {
      return { ok: false, code: "not_writable", message: `Nothing can be written in ${to}. Choose another folder.` };
    }
    if (copy) {
      tell(null);
      try {
        await copyWhole(from, to);
      } catch (error) {
        return { ok: false, code: "not_moved", message: `It could not all be copied, so your folder stays where it was: ${error?.message ?? error}. What was copied so far is in ${to}.` };
      }
    }
    records.tx(() => {
      records.setSetting("folder_former", JSON.stringify([from, ...formerRoots().filter((one) => !same(one, from))].slice(0, 10)));
      records.setSetting("folder_root", to);
      records.setSetting("folder_made", to);
      // The folders have new numbers on their new disk.
      db.run("UPDATE places SET dir_id = NULL WHERE rel IS NOT NULL");
      records.event({ type: "folder.root_chosen", summary: copy ? `Your files were copied to ${to} and compared. The old folder, ${from}, is still there; delete it yourself when you like.` : `Your AIs keep their files in ${to}.` });
    });
    return { ok: true, changed: true, path: to, ...(copy ? { old: from } : {}) };
  }

  // The folders in it with nothing left in them, and itself where it is one.
  async function takeEmpty(dir) {
    for (const entry of await readdir(dir, { withFileTypes: true }).catch(() => [])) if (entry.isDirectory() && !entry.isSymbolicLink()) await takeEmpty(join(dir, entry.name));
    await rmdir(dir).catch(() => {});
  }
  // Takes each file away only while it still is what was copied (D362).
  // Resolves to the ones that are something else by now.
  async function takeCopied(files) {
    const changed = [];
    for (const { path, sha } of files) {
      const now = await shaOf(path).catch(() => null);
      if (now === sha) await rm(path, { force: true, maxRetries: 3 }).catch(() => {});
      else if (now !== null) changed.push(path);
    }
    return changed;
  }
  // The names of whatever a folder still holds that is not a folder.
  async function filesLeft(dir, under = "") {
    const left = [];
    for (const entry of await readdir(join(dir, under), { withFileTypes: true }).catch(() => [])) {
      const rel = join(under, entry.name);
      if (entry.isDirectory() && !entry.isSymbolicLink()) left.push(...(await filesLeft(dir, rel)));
      else left.push(rel);
    }
    return left;
  }
  // Everything in the folder, whatever it is, compared byte for byte. A link
  // is named in `links` where one is given, and stops the copying otherwise.
  // With `copied`, each file is named there with its fingerprint, and nothing
  // that is there already is written over.
  async function copyWhole(from, to, { links = null, copied = null } = {}) {
    for (const entry of await readdir(from, { withFileTypes: true })) {
      const a = join(from, entry.name);
      const b = join(to, entry.name);
      if (entry.isSymbolicLink()) {
        if (!links) throw new Error(`${a} is a link, which is not copied`);
        links.push(a);
        continue;
      }
      if (entry.isDirectory()) {
        await mkdir(b, { recursive: true });
        await copyWhole(a, b, { links, copied });
      } else if (entry.isFile()) {
        await copyFile(a, b, copied ? constants.COPYFILE_EXCL : 0);
        const sha = await shaOf(b);
        copied?.push({ from: a, to: b, sha });
        if ((await shaOf(a)) !== sha) throw new Error(`${a} was not the same after it was copied`);
        if (moving) moving.files += 1;
      }
    }
  }

  // ---- what the page is shown -------------------------------------------------------------------
  const keys = new Map();
  const names = new Map();
  function keyOf(placeId, rel) {
    const name = `${placeId}|${rel}`;
    let key = names.get(name);
    if (key) return key;
    if (keys.size >= KEYS_MAX) {
      keys.clear();
      names.clear();
    }
    key = `fk_${randomBytes(9).toString("base64url")}`;
    keys.set(key, { placeId, rel });
    names.set(name, key);
    return key;
  }

  // Whether undo is offered, from the records: nobody works in the folder, the
  // app followed the answer to its end, a file of it is in the folder, and no
  // later answer wrote one. The press checks the files themselves.
  function undoable(rows, all) {
    const left = rows.filter((row) => row.state === "kept");
    if (left.length === 0 || busy(left[0].place_id) || all.some((file) => file.unsure)) return false;
    const last = left.at(-1).created_at;
    let any = false;
    for (const file of left.flatMap((row) => parse(row.files_json, []))) {
      const version = file.version ? records.byId("file_versions", file.version) : null;
      if (file.already || (version && !["waiting", "chosen"].includes(version.state))) continue;
      any = true;
      if (version) continue;
      const at = db.get("SELECT changed_at FROM place_files WHERE place_id = ? AND path = ?", left[0].place_id, file.path)?.changed_at;
      if (at !== undefined && at > last) return false;
    }
    return any;
  }

  // The rows under an answer, or under a run: null where nothing was changed.
  // Under an answer (`own`) its AI is named above, so a version says no name.
  function changesView(rows, { own = false } = {}) {
    if (rows.length === 0) return null;
    const files = [];
    const net = new Map();
    for (const row of rows) {
      for (const file of parse(row.files_json, [])) {
        if (file.version) {
          const version = records.byId("file_versions", file.version);
          files.push({ key: null, version: version.id, name: version.path, small: own ? formatBytes(version.size) : `${formatBytes(version.size)}, ${version.who}\u{2019}s version`, state: version.state });
          continue;
        }
        const had = net.get(file.path);
        const kind = had?.kind === "new" ? (file.kind === "deleted" ? "none" : "new") : had?.kind === "deleted" && file.kind === "new" ? "changed" : file.kind;
        net.set(file.path, { ...file, kind, add: (had?.add ?? 0) + (file.add ?? 0), del: (had?.del ?? 0) + (file.del ?? 0), placeId: row.place_id, state: row.state });
      }
    }
    for (const file of net.values()) {
      if (file.kind === "none") continue;
      const small = file.already ? "The same was there already" : file.kind === "deleted" ? "Deleted" : file.kind === "new" ? `New, ${formatBytes(file.size)}` : `Changed, ${file.add + file.del === 0 ? formatBytes(file.size) : `+${file.add} \u{2212}${file.del}`}`;
      files.push({ key: file.kind === "deleted" ? null : keyOf(file.placeId, file.path), version: null, name: file.path, small, state: file.state === "undone" ? "undone" : file.kind === "deleted" ? "deleted" : "in" });
    }
    const all = rows.flatMap((row) => parse(row.files_json, []));
    const undone = rows.every((row) => row.state === "undone");
    return { files: files.slice(0, FILES_SHOWN), more: Math.max(0, files.length - FILES_SHOWN), undone, canUndo: !undone && undoable(rows, all), note: rows.map((row) => row.note).find(Boolean) ?? null };
  }
  // An answer whose files could not be put in the folder yet says so.
  const stuckOf = (requestId) => {
    const row = db.get("SELECT id FROM folder_work WHERE request_id = ?", requestId);
    if (!row || [...working.values()].some((jobs) => [...jobs].some((job) => job.id === row.id))) return null;
    return { files: [], more: 0, undone: false, canUndo: false, note: "Its files could not be put in the folder yet. They are kept, and it is tried again by itself." };
  };
  const changesOf = (requestId) => stuckOf(requestId) ?? changesView(db.all("SELECT * FROM file_changes WHERE request_id = ? ORDER BY created_at, rowid", requestId), { own: true });
  const changesOfRun = (runId) => changesView(db.all("SELECT * FROM file_changes WHERE run_id = ? ORDER BY created_at, rowid", runId));

  const goneOf = (place) => {
    if (place?.own_path) return plainFolder(pathOf(place)) || trial ? null : { path: pathOf(place), why: `${pathOf(place)} is not there.` };
    const root = rootState();
    return root.state === "gone" ? { path: root.path, why: root.why } : null;
  };

  // The block on the right of a chat, from the records only.
  function blockOf(conversation) {
    if (!conversation || conversation.origin !== "local") return null;
    const place = placeForChat(conversation);
    const gone = goneOf(place);
    if (!place) return gone ? { path: null, recent: [], gone, own: false } : null;
    const path = pathOf(place);
    const recent = gone
      ? []
      : db
          .all("SELECT path, who, ai, changed_at FROM place_files WHERE place_id = ? ORDER BY changed_at DESC, rowid DESC LIMIT 12", place.id)
          .filter((file) => existsSync(onDisk(path, file.path)))
          .slice(0, 4)
          .map((file) => ({ key: keyOf(place.id, file.path), name: file.path, who: file.who, ai: file.ai, at: file.changed_at }));
    return { path, top: keyOf(place.id, ""), recent, gone, own: Boolean(place.own_path) };
  }

  function view() {
    const root = rootState();
    const count = (where) => db.get(`SELECT count(*) AS n FROM places WHERE ${where}`).n;
    return {
      path: root.path,
      state: root.state,
      why: root.why ?? null,
      chosen: trial || chosenRoot() !== null,
      projects: count("project_id IS NOT NULL AND rel IS NOT NULL"),
      chats: count("conversation_id IS NOT NULL"),
      own: [...db.all("SELECT p.name, w.own_path AS path FROM places w JOIN projects p ON p.id = w.project_id WHERE w.own_path IS NOT NULL ORDER BY p.name"), ...db.all("SELECT p.name, f.path FROM project_folders f JOIN projects p ON p.id = f.project_id WHERE p.archived_at IS NULL ORDER BY p.name")].map((one) => ({ name: one.name, path: one.path })),
      moving: moving ? { to: moving.to, files: moving.files } : null,
    };
  }

  // The file as an AI left it is by that AI; changed since, it is the person's.
  const byWhom = (file, info) => (file && file.size === info.size && Math.abs(file.mtime_ms - info.mtime) < 2 ? { who: file.who, ai: file.ai } : { who: "You", ai: null });

  // One place's folder as a list: the folders first, then the files.
  async function listPlace(place, under = "") {
    const walked = await walk(folderFor(place));
    const known = new Map(db.all("SELECT * FROM place_files WHERE place_id = ?", place.id).map((file) => [file.path.toLowerCase(), file]));
    const prefix = under ? `${under}/` : "";
    const folders = new Map();
    const empty = () => ({ count: 0, size: 0, at: 0, by: new Map() });
    for (const rel of walked.folders) if (rel.startsWith(prefix) && !rel.slice(prefix.length).includes("/")) folders.set(rel.slice(prefix.length), empty());
    const files = [];
    let newest = null;
    let size = 0;
    for (const [rel, info] of walked.files) {
      const by = byWhom(known.get(rel.toLowerCase()), info);
      size += info.size;
      if (newest === null || info.mtime > newest.at) newest = { at: info.mtime, ...by };
      if (!rel.startsWith(prefix)) continue;
      const [top, ...deeper] = rel.slice(prefix.length).split("/");
      if (deeper.length === 0) {
        files.push({ key: keyOf(place.id, rel), folder: false, name: top, by: by.who, ai: by.ai, at: new Date(info.mtime).toISOString(), size: formatBytes(info.size) });
        continue;
      }
      const one = folders.get(top) ?? empty();
      one.count += 1;
      one.size += info.size;
      one.at = Math.max(one.at, info.mtime);
      one.by.set(by.who, by.ai);
      folders.set(top, one);
    }
    const rows = [...folders].map(([name, one]) => {
      const [only] = one.by.size === 1 ? one.by : [null];
      return { key: keyOf(place.id, `${prefix}${name}`), folder: true, name, by: only ? only[0] : one.count === 0 ? "" : `${one.count} files`, ai: only ? only[1] : null, at: one.count ? new Date(one.at).toISOString() : null, size: one.count ? formatBytes(one.size) : "" };
    });
    const order = (a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" });
    return { rows: [...rows.sort(order), ...files.sort(order)], tooMany: walked.tooMany, newest, size };
  }

  async function listAll() {
    const root = rootState();
    const shared = { ok: true, scope: "all", title: "Everything your AIs made", path: root.path };
    if (root.state === "gone") return { ...shared, gone: { path: root.path, why: root.why }, rows: [] };
    const rows = [];
    for (const place of db.all("SELECT * FROM places")) {
      const row = { key: keyOf(place.id, ""), folder: true, name: place.own_path ? nameOf(place) : place.rel.replaceAll("/", " / "), ai: null, at: null, size: "" };
      try {
        const { newest, size } = await listPlace(place);
        rows.push({ ...row, by: place.own_path ? "Your own folder" : (newest?.who ?? ""), ai: place.own_path ? null : (newest?.ai ?? null), at: newest ? new Date(newest.at).toISOString() : null, size: newest ? formatBytes(size) : "" });
      } catch (error) {
        rows.push({ ...row, by: error instanceof FolderGone ? "Not there now" : "Could not be read" });
      }
    }
    for (const linked of db.all("SELECT p.name FROM project_folders f JOIN projects p ON p.id = f.project_id WHERE p.archived_at IS NULL")) rows.push({ key: null, folder: true, name: linked.name, by: "Your own folder, linked", ai: null, at: null, size: "" });
    return { ...shared, gone: null, rows: rows.sort((a, b) => String(b.at ?? "").localeCompare(String(a.at ?? ""))) };
  }

  // What the page shows of a project's or a chat's files, or of everything.
  async function list({ scope = "place", conversationId = null, projectId = null, key = null }) {
    if (scope === "all") return listAll();
    const named = key ? (keys.get(key) ?? null) : null;
    if (key && !named) return { ok: false, code: "gone", message: "Open the list again." };
    const conversation = isId(conversationId, "cnv") ? conversationOf(conversationId) : null;
    const project = isId(projectId, "prj") ? records.byId("projects", projectId) : null;
    const place = named ? placeById(named.placeId) : project ? placeOf({ projectId: project.id }) : conversation ? placeForChat(conversation) : null;
    const shared = { ok: true, scope: "place", title: place ? nameOf(place) : (project?.name ?? conversation?.title ?? ""), path: place ? pathOf(place) : null, own: Boolean(place?.own_path) };
    const gone = goneOf(place);
    if (gone) return { ...shared, path: shared.path ?? gone.path, gone, rows: [] };
    if (!place) return { ...shared, gone: null, rows: [] };
    const under = named?.rel ?? "";
    const { rows, tooMany } = await listPlace(place, under);
    const crumbs = under ? under.split("/").map((name, at, all) => ({ name, key: keyOf(place.id, all.slice(0, at + 1).join("/")) })) : [];
    return { ...shared, path: pathOf(placeById(place.id)), top: keyOf(place.id, ""), here: keyOf(place.id, under), crumbs, gone: null, rows, tooMany };
  }

  // The path behind a key, checked on disk: in its place, and a plain file or folder.
  function whereIs(key) {
    const named = typeof key === "string" ? (keys.get(key) ?? null) : null;
    const place = named ? placeById(named.placeId) : null;
    if (!place) return { ok: false, code: "gone", message: "Open the list again." };
    try {
      const folder = folderFor(place);
      const path = named.rel ? onDisk(folder, named.rel) : folder;
      const info = lstatSync(path);
      const real = realpathSync.native(path);
      if (info.isSymbolicLink() || !within(folder, real)) return { ok: false, code: "not_allowed", message: "That is a link to another place, so it is not opened here." };
      return { ok: true, path: real, folder: info.isDirectory(), opens: info.isFile() && opensSafely(named.rel) };
    } catch (error) {
      return { ok: false, code: "missing", message: error instanceof FolderGone ? error.message : "It is no longer where it was." };
    }
  }

  // A version that is not in the folder is opened as a copy, apart from it.
  async function whereIsVersion(versionId) {
    const version = isId(versionId, "fvr") ? records.byId("file_versions", versionId) : null;
    if (!version) return { ok: false, code: "gone", message: "That version is not there any more." };
    if (version.state === "waiting") return whereIs(keyOf(version.place_id, version.held_path));
    if (version.state === "chosen") return whereIs(keyOf(version.place_id, version.path));
    if (!(await contents.has(version.sha))) return { ok: false, code: "gone", message: "That version is not there any more." };
    const to = join(dir, "looks", version.id);
    await mkdir(to, { recursive: true });
    const path = join(to, basename(version.held_path));
    await copyFile(contents.placeOf(version.sha), path);
    return { ok: true, path, folder: false, opens: opensSafely(path) };
  }

  // The person's own files, copied into the folder that is shown.
  async function addFiles({ key = null, conversationId = null, projectId = null, paths }) {
    const conversation = isId(conversationId, "cnv") ? conversationOf(conversationId) : null;
    const project = isId(projectId, "prj") ? records.byId("projects", projectId) : null;
    const named = key ? (keys.get(key) ?? null) : null;
    const place = named ? placeById(named.placeId) : project ? (placeOf({ projectId: project.id }) ?? makePlace({ projectId: project.id })) : conversation ? ensureFor(conversation) : null;
    if (!place) throw new InputError("Open a project or a chat first.");
    if (moving) throw new InputError(MOVING_WORDS);
    return locked(place.id, async () => {
      const folder = folderFor(place);
      let added = 0;
      for (const path of paths) {
        if (!(await stat(path).catch(() => null))?.isFile()) continue;
        const to = numberedName(`${named?.rel ? `${named.rel}/` : ""}${basename(path)}`, taken(folder));
        await putFile(folder, to, path);
        await known(place, folder, [{ path: to }]);
        added += 1;
      }
      if (added) records.event({ type: "files.added", projectId: place.project_id, conversationId: conversation?.id ?? null, subjectId: place.id, summary: `You added ${added === 1 ? "a file" : `${added} files`} to the folder of \u{201c}${nameOf(place)}\u{201d}.` });
      return { ok: true, added };
    });
  }

  // ---- a project's first folder ---------------------------------------------------------------
  // Why the person's own folder cannot be a project's, or null.
  const ownRefusal = (path) =>
    refusal(path, { own: true }) ??
    (!plainFolder(path) ? "That is not a folder that is there." : db.get("SELECT 1 AS n FROM places WHERE own_path = ? COLLATE NOCASE", realpathSync.native(path)) ? "That folder already belongs to another project." : null);

  // At once where it can be; where the drive is gone, when it is back.
  function projectMade(projectId, { ownPath = null } = {}) {
    if (placeOf({ projectId })) return null;
    if (ownPath) {
      const bad = ownRefusal(ownPath);
      if (bad) throw new InputError(bad);
      return makePlace({ projectId, ownPath: realpathSync.native(ownPath) });
    }
    try {
      return makePlace({ projectId });
    } catch (error) {
      log(`a project's folder is made later: ${error?.message ?? error}`);
      return null;
    }
  }
  function nextPath(name) {
    const parent = join(rootPath(), "Projects");
    return join(parent, firstFree(folderName(name, "Project"), (one) => existsSync(join(parent, one)) || Boolean(db.get("SELECT 1 AS n FROM places WHERE rel = ?", `Projects/${one}`))));
  }

  // ---- at the start -----------------------------------------------------------------------------
  // Work the app closed on is put on record now, and copies nobody works in
  // are taken away.
  async function recover() {
    await mendSwaps();
    await landLeft();
    await rm(join(dir, "looks"), { recursive: true, force: true });
    await applyPending();
    await prune();
  }
  // Files the app was closed on while it put them in, or back.
  async function mendSwaps() {
    await Promise.all(
      swaps.placesLeft().map((left) =>
        locked(left.place_id, async () => {
          const place = placeById(left.place_id);
          if (place) await settled(place, folderFor(place));
          else await swaps.mendAll(left.place_id, left.folder);
        }).catch((error) => {
          log(`files that were being put in could not be gone through: ${error?.message ?? error}`);
          again();
        }),
      ),
    );
  }
  async function landLeft() {
    if (retrying) return;
    if (moving) return again();
    retrying = true;
    try {
      await mendSwaps();
      await landAll();
    } finally {
      retrying = false;
    }
    await sweep();
  }
  async function landAll() {
    const left = [];
    for (const row of db.all("SELECT * FROM folder_work ORDER BY started_at, rowid")) {
      if ([...working.values()].some((jobs) => [...jobs].some((job) => job.id === row.id))) continue;
      const own = row.place_id ? placeById(row.place_id)?.own_path : null;
      if (rootState().state === "gone" && !own) {
        again();
        continue;
      }
      const job = { id: row.id, key: row.place_id ?? row.conversation_id, mode: row.mode, folder: row.folder, placeId: row.place_id, conversationId: row.conversation_id, requestId: row.request_id, runId: row.run_id, taskId: row.task_id, roundKey: row.round_key, who: row.who, ai: row.ai, base: null, leftOut: [], ended: false, late: true };
      hold(job.key, job);
      left.push(job);
    }
    // Held from the first moment: an answer that starts now works beside them.
    for (const job of left) {
      try {
        // Only one that was never written means that the work never began.
        job.base = await readJson(baseFile(job.id)).catch((error) => {
          if (error?.code === "ENOENT") return null;
          throw error;
        });
      } catch (error) {
        log(`the start of an answer's work could not be read: ${error?.message ?? error}`);
        letGo(job.key, job);
        again();
        continue;
      }
      await finish(job);
    }
  }

  // What was there before is kept for the newest changes, every version, and
  // each folder as it was last seen.
  async function prune() {
    if (working.size > 0) return;
    const named = new Set();
    const name = (sha) => sha && named.add(sha);
    for (const row of db.all("SELECT files_json FROM file_changes ORDER BY created_at DESC, rowid DESC LIMIT ?", CHANGES_KEPT)) for (const file of parse(row.files_json, [])) name(file.before), name(file.after);
    for (const row of db.all("SELECT sha, base_sha FROM file_versions")) name(row.sha), name(row.base_sha);
    for (const folder of ["last", "base"]) {
      for (const file of await readdir(join(dir, folder)).catch(() => [])) {
        const snap = file.endsWith(".json") ? await readJson(join(dir, folder, file)).catch(() => null) : null;
        // One that cannot be read may name anything: nothing is taken away.
        if (snap === null && file.endsWith(".json")) return;
        for (const one of Object.values(snap?.files ?? {})) name(one.sha);
      }
    }
    if (working.size === 0) await contents.prune(named);
  }

  // The files of a chat from before there was one folder: put in its place
  // once, beside what is there and never over it.
  async function bringOld(conversationId, place) {
    const old = oldFolder(conversationId);
    if (old === null) return;
    const conversation = conversationOf(conversationId);
    await locked(place.id, async () => {
      if (oldFolder(conversationId) === null) return;
      const walked = await walk(old);
      const folder = folderFor(place);
      const at = records.iso();
      for (const rel of walked.files.keys()) {
        const now = await currentSha(folder, rel);
        if (now === (await shaOf(onDisk(old, rel)))) continue;
        const to = now === null ? rel : versionName(rel, conversation.title, taken(folder));
        await putFile(folder, to, onDisk(old, rel));
        await markFile(place, folder, to, "An earlier answer", null, at);
      }
      renameSync(old, join(chatsRoot, conversationId, `work-moved-${Date.now()}`));
      if (walked.files.size) records.event({ type: "files.brought_over", projectId: place.project_id, conversationId, subjectId: place.id, summary: `This chat\u{2019}s ${walked.files.size === 1 ? "file was" : `${walked.files.size} files were`} put in its folder, ${folder}.` });
    });
  }

  return {
    log,
    view,
    // Whether a folder may be the shared library (D350): only looked in, so one
    // the AIs could not work in is fine.
    // It is never one they work in, nor in or around one.
    libraryRefusal: (path) => {
      const plain = typeof path === "string" && isAbsolute(path) ? realOf(resolve(path)) : null;
      const theirs = plain === null ? [] : [rootPath(), ...db.all("SELECT own_path AS path FROM places WHERE own_path IS NOT NULL").map((one) => one.path), ...db.all("SELECT path FROM project_folders").map((one) => one.path)];
      if (theirs.some((one) => within(realOf(one), plain) || within(plain, realOf(one)))) return "Your AIs work in that folder, or in one that is in it. The shared library is one they only copy from: choose another.";
      return refusal(path, { choosing: false, library: false });
    },
    blockOf,
    changesOf,
    changesOfRun,
    rootState,
    // Why a chat's folder cannot be used now, in words, or null.
    goneFor: (conversation) => goneOf(placeForChat(conversation))?.why ?? null,
    open,
    undo,
    choose,
    renamed,
    movedInto,
    chooseRoot,
    list,
    whereIs,
    whereIsVersion,
    addFiles,
    projectMade,
    ownRefusal,
    nextPath,
    recover,
    landLeft,
    // The folder a chat has, by its record; and the same where it is there
    // now, for a step of a run that only reads.
    pathFor: (conversation) => {
      const place = placeForChat(conversation);
      return place ? pathOf(place) : null;
    },
    readFolder: (conversation) => {
      const place = placeForChat(conversation);
      if (!place || goneOf(place) || !plainFolder(pathOf(place))) return null;
      return folderFor(place);
    },
    // For what the AIs are told: whose folder it is.
    toldOf: (conversation) => (conversation.project_id ? { kind: "project", name: records.byId("projects", conversation.project_id)?.name ?? "" } : { kind: "chat", name: "" }),
  };
}
