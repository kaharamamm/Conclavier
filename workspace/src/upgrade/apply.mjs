// An update of Conclavier from GitHub's main (H8, D332, D333): what its
// starter does while Conclavier is closed. The app asked for it by
// pending.json (update.mjs), on the person's press.
//
// What holds:
//   - Conclavier's folder moves only by a fast forward to the one commit the
//     person was shown, and only while it is on main, at the commit it was at
//     then, with no edited file.
//   - New packages were fetched before the app closed, into a folder of their
//     own; here the two folders only change places. The old one is kept until
//     the new version has opened.
//   - The way back moves the branch to the commit it was at (`reset --keep`,
//     which refuses rather than lose an edit), only while it is still at the
//     update's commit. Nothing is lost by it: every commit left is on GitHub.
//     This is the one place the starter moves a branch back; an upgrade the
//     person approved is reverted instead.
//   - Each step is written into pending.json before it is made (`mark`), so a
//     start after one that was cut short finishes it. A folder git left
//     between two versions is made whole again (`settle`): only files the
//     update itself changes are written, and one that is neither version's
//     is copied aside first, never lost.

import { copyFileSync, existsSync, mkdirSync, readdirSync, renameSync, rmSync, rmdirSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { listProcesses } from "../codex/process.mjs";
import { underWay } from "../projects/git.mjs";
import { UPDATE_BRANCH, packagesAside, packagesNext } from "./files.mjs";

const NO_HOOKS = ["-c", "core.hooksPath=/dev/null"];
const lastLine = (done) => (done.err || done.out).trim().split("\n").at(-1) ?? "";
const short = (commit) => commit.slice(0, 7);
const pause = (ms) => new Promise((done) => setTimeout(done, ms));

// Windows may hold a file of a program that has just ended for a moment.
async function move(from, to) {
  for (let attempt = 0; ; attempt += 1) {
    try {
      renameSync(from, to);
      return;
    } catch (error) {
      if (attempt >= 20 || !["EPERM", "EBUSY", "EACCES"].includes(error?.code)) throw error;
      await pause(250);
    }
  }
}
const remove = (path) => rmSync(path, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });

async function where(git, repo) {
  const head = await git(["rev-parse", "HEAD"], { cwd: repo });
  const branch = await git(["symbolic-ref", "--short", "-q", "HEAD"], { cwd: repo });
  const edited = await git(["status", "--porcelain=v1", "--untracked-files=no"], { cwd: repo });
  if (head.code !== 0 || edited.code !== 0) return { ok: false, why: "Conclavier\u{2019}s folder could not be read" };
  if (branch.code !== 0 || branch.out.trim() !== UPDATE_BRANCH) return { ok: false, why: `Conclavier\u{2019}s folder is no longer on ${UPDATE_BRANCH}` };
  const what = await underWay(git, repo);
  if (what) return { ok: false, why: `Conclavier\u{2019}s folder is in the middle of ${what} of your own` };
  if (edited.out.trim()) return { ok: false, why: "a file in Conclavier\u{2019}s folder was edited" };
  return { ok: true, head: head.out.trim() };
}

// What differs between the two versions: [{ path, was, is }], each a blob's
// id, or null where that version has no such file.
async function changesOf(git, pending) {
  const done = await git(["diff", "--raw", "-z", "--no-abbrev", "--no-renames", pending.before, pending.after], { cwd: pending.repo });
  if (done.code !== 0) return null;
  const parts = done.out.split("\0");
  const list = [];
  for (let i = 0; i + 1 < parts.length; i += 2) {
    const [, , was, is] = parts[i].replace(/^:/, "").split(" ");
    const id = (value) => (/^0+$/.test(value) ? null : value);
    list.push({ path: parts[i + 1], was: id(was), is: id(is) });
  }
  return list;
}
const isFile = (path) => {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
};

// A git that was ended while it wrote leaves its lock, and so does the person's
// own while it works. It is taken away only where no git runs that was there
// when it was written (D362). Resolves to the lock that stays, or null.
async function heldLock(git, repo) {
  for (const name of ["index.lock", "HEAD.lock", `refs/heads/${UPDATE_BRANCH}.lock`]) {
    const at = await git(["rev-parse", "--path-format=absolute", "--git-path", name], { cwd: repo });
    const file = at.out.trim();
    if (at.code !== 0 || !file) continue;
    for (;;) {
      let written;
      try {
        written = statSync(file).mtimeMs;
      } catch {
        break;
      }
      if (Date.now() - written > 10_000) {
        const running = await listProcesses().catch(() => null);
        if (!running || running.some((one) => /^git(\.exe)?$/i.test(one.name) && one.created <= written + 2_000)) return file;
        rmSync(file, { force: true });
        break;
      }
      await pause(500);
    }
  }
  return null;
}

// What is staged in the folder and is neither version's: the person's own
// (D362). Resolves to the paths, or null where it could not be read.
async function stagedByThem(git, pending, changes) {
  const done = await git(["diff-index", "--cached", "--raw", "-z", "--no-abbrev", "--no-renames", pending.before], { cwd: pending.repo });
  if (done.code !== 0) return null;
  const byPath = new Map(changes.map((one) => [one.path, one]));
  const parts = done.out.split("\0");
  const theirs = [];
  for (let i = 0; i + 1 < parts.length; i += 2) {
    const [, , , is, how] = parts[i].split(" ");
    const one = byPath.get(parts[i + 1]);
    if (!one || how === "U" || (one.is ?? "") !== (/^0+$/.test(is) ? "" : is)) theirs.push(parts[i + 1]);
  }
  return [...new Set(theirs)];
}

// The folder made whole at `before`, wherever git was stopped on its way
// between the two versions. Resolves to { ok, kept } (the folder a file that
// was neither version's was copied to, or null) or { ok: false, why }.
async function settle(git, pending) {
  const { repo, before, after } = pending;
  const run = (...args) => git(args, { cwd: repo, timeoutMs: 10 * 60_000 });
  const branch = await run("symbolic-ref", "--short", "-q", "HEAD");
  if (branch.code !== 0 || branch.out.trim() !== UPDATE_BRANCH) return { ok: false, why: `Conclavier\u{2019}s folder is no longer on ${UPDATE_BRANCH}` };
  // What the person began since is never cleared away (D362).
  const what = await underWay(git, repo);
  if (what) return { ok: false, why: `Conclavier\u{2019}s folder is in the middle of ${what} of your own` };
  const lock = await heldLock(git, repo);
  if (lock) return { ok: false, why: `git\u{2019}s lock is there (${lock}) and a git may be using it: close that git, or delete the file where none runs` };
  const head = (await run("rev-parse", "HEAD")).out.trim();
  if (head !== before && head !== after) return { ok: false, why: `the folder is no longer at the update (${short(after)})` };
  const changes = await changesOf(git, pending);
  const theirs = changes && (await stagedByThem(git, pending, changes));
  if (!theirs) return { ok: false, why: "what the update changes could not be read" };
  if (theirs.length > 0) return { ok: false, why: `${theirs.slice(0, 3).join(", ")}${theirs.length > 3 ? " and more" : ""} in Conclavier\u{2019}s folder ${theirs.length === 1 ? "has a change" : "have changes"} of your own, staged` };
  // The branch and git's list of files go back; no file is touched by this.
  const back = await run(...NO_HOOKS, "reset", "--mixed", "--quiet", before);
  if (back.code !== 0) return { ok: false, why: `git could not go back to ${short(before)}: ${lastLine(back)}` };
  await run("update-index", "-q", "--refresh");
  const byPath = new Map(changes.map((one) => [one.path, one]));
  const differing = async () => {
    const done = await run("diff-files", "--name-only", "-z");
    return done.code === 0 ? done.out.split("\0").filter((path) => byPath.get(path)?.was) : null;
  };
  const added = changes.filter((one) => !one.was && isFile(join(repo, one.path))).map((one) => one.path);
  const wrong = await differing();
  if (!wrong) return { ok: false, why: "Conclavier\u{2019}s folder could not be read" };

  // A file that is neither version's: half written, or edited since.
  let kept = null;
  const here = [...added, ...wrong].filter((path) => isFile(join(repo, path)));
  for (let i = 0; i < here.length; i += 50) {
    const some = here.slice(i, i + 50);
    const done = await run("hash-object", "--", ...some);
    if (done.code !== 0) return { ok: false, why: `a file could not be read: ${lastLine(done)}` };
    const ids = done.out.split("\n");
    for (const [n, path] of some.entries()) {
      const one = byPath.get(path);
      if (ids[n] === one.is || ids[n] === one.was) continue;
      kept ??= join(pending.dataDir, "update-kept", `${short(before)}-${new Date().toISOString().replace(/[:.]/g, "-")}`);
      mkdirSync(dirname(join(kept, path)), { recursive: true });
      copyFileSync(join(repo, path), join(kept, path));
    }
  }
  for (const path of added) {
    rmSync(join(repo, path), { force: true, maxRetries: 10, retryDelay: 300 });
    for (let folder = dirname(path); folder !== "."; folder = dirname(folder)) {
      try {
        rmdirSync(join(repo, folder));
      } catch {
        break;
      }
    }
  }
  // Windows may hold a file for a moment.
  let said = "";
  for (let attempt = 0; attempt < 6; attempt += 1) {
    if (attempt > 0) await pause(500);
    const left = await differing();
    if (left?.length === 0) return { ok: true, kept };
    for (let i = 0; i < (left?.length ?? 0); i += 50) {
      const done = await run("checkout-index", "--force", "--index", "--", ...left.slice(i, i + 50));
      if (done.code !== 0) said = lastLine(done);
    }
  }
  return { ok: false, why: `some of its files could not be written${said ? `: ${said}` : ""}` };
}

// Puts the update in. Resolves to { ok } or { ok: false, why }; where it
// fails, takeBackUpdate puts right whatever had been moved (`untouched`:
// nothing had been). Safe to run again where the starter ended half-way:
// `mark` keeps how far it got.
export async function applyUpdate(git, pending, mark = (more) => Object.assign(pending, more)) {
  try {
    const { repo, before, after } = pending;
    const own = join(repo, "workspace", "node_modules");
    const aside = packagesAside(repo, before);
    const next = join(packagesNext(repo, after), "node_modules");
    let kept = null;
    if (!pending.phase) {
      const now = await where(git, repo);
      if (!now.ok) return { ...now, untouched: true };
      if (now.head !== before && now.head !== after) return { ok: false, untouched: true, why: "Conclavier\u{2019}s folder changed after you pressed Update" };
      if (pending.packages && !existsSync(next)) return { ok: false, untouched: true, why: "its packages are no longer where they were put" };
      if (now.head === before) {
        // Git would write over a file it is told to ignore, and the way back would take it away.
        const changes = await changesOf(git, pending);
        if (!changes) return { ok: false, untouched: true, why: "what the update changes could not be read" };
        const known = new Set(changes.filter((one) => one.was).map((one) => one.path.toLowerCase()));
        const taken = changes.filter((one) => !one.was && !known.has(one.path.toLowerCase()) && existsSync(join(repo, one.path)));
        if (taken.length > 0) return { ok: false, untouched: true, why: `the update brings ${taken[0].path}, and a file of that name is already there` };
      }
      // Left by an update long done: never taken for the packages in use.
      if (pending.packages && existsSync(aside)) await move(aside, gone(repo));
      mark({ phase: "putting_in" });
    } else if (pending.phase === "putting_in" && (await headOf(git, repo)) === before) {
      const whole = await settle(git, pending);
      if (!whole.ok) return whole;
      kept = whole.kept;
    }
    const head = await headOf(git, repo);
    if (head === before && pending.phase === "putting_in") {
      const moved = await git([...NO_HOOKS, "merge", "--ff-only", "--quiet", after], { cwd: repo, timeoutMs: 10 * 60_000 });
      if (moved.code !== 0) return { ok: false, why: `git could not put it in: ${lastLine(moved)}`, kept };
    } else if (head !== after && (await git(["merge-base", "--is-ancestor", after, "HEAD"], { cwd: repo })).code !== 0) return { ok: false, why: "Conclavier\u{2019}s folder changed after you pressed Update", kept };
    if (pending.packages && pending.phase === "putting_in") {
      if (existsSync(next)) {
        if (existsSync(own)) await move(own, aside);
        await move(next, own);
      }
    }
    if (pending.packages && !existsSync(own)) return { ok: false, why: "its packages are no longer where they were put", kept };
    if (pending.phase !== "in") mark({ phase: "in" });
    return { ok: true, ...(kept ? { kept } : {}) };
  } catch (error) {
    return { ok: false, why: String(error?.message ?? error).slice(0, 300) };
  }
}
const headOf = async (git, repo) => (await git(["rev-parse", "HEAD"], { cwd: repo })).out.trim();
const gone = (repo) => join(repo, "workspace", `node_modules.gone-${Date.now().toString(36)}`);

// The version before, with its packages. Resolves to { ok, commit } or
// { ok: false, why }, and then says what it could not do. Safe to run again.
export async function takeBackUpdate(git, pending, mark = (more) => Object.assign(pending, more)) {
  try {
    const { repo, before, after } = pending;
    // Nothing of the update was put in.
    if (!pending.phase) return { ok: true, commit: before };
    const at = await headOf(git, repo);
    if (at !== after && at !== before) return { ok: false, why: `the folder is no longer at the update (${short(after)}), so nothing was moved back` };
    let kept = null;
    if (pending.phase === "in") {
      if (at === after) {
        const now = await where(git, repo);
        if (!now.ok) return { ok: false, why: `${now.why}, so it was not moved back` };
      }
      mark({ phase: "going_back" });
      const back = at === after ? await git([...NO_HOOKS, "reset", "--keep", "--quiet", before], { cwd: repo, timeoutMs: 10 * 60_000 }) : null;
      if (back && back.code !== 0) kept = await wholeOr(git, pending);
    } else {
      mark({ phase: "going_back" });
      kept = await wholeOr(git, pending);
    }
    const aside = packagesAside(repo, before);
    if (pending.packages && existsSync(aside)) {
      const own = join(repo, "workspace", "node_modules");
      // Moved, not deleted in place: ended here, the next start still finds both.
      if (existsSync(own)) await move(own, gone(repo));
      await move(aside, own);
    }
    sweepPackages(repo);
    return { ok: true, commit: before, ...(kept ? { kept } : {}) };
  } catch (error) {
    return { ok: false, why: `the version before could not be put back whole (${String(error?.message ?? error).slice(0, 200)})` };
  }
}
async function wholeOr(git, pending) {
  const whole = await settle(git, pending);
  if (!whole.ok) throw new Error(whole.why);
  return whole.kept;
}

// Takes away the packages no version uses any more. One that cannot go now
// goes with a later update.
export function sweepPackages(repo) {
  const folder = join(repo, "workspace");
  if (!existsSync(folder)) return;
  for (const name of readdirSync(folder)) {
    if (!/^node_modules\.((before|next)-[0-9a-f]{7}|gone-[0-9a-z]+)$/.test(name)) continue;
    try {
      remove(join(folder, name));
    } catch {
      // Left for a later update.
    }
  }
}
