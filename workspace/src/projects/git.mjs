// Git, for the person's project folders and the copies the team works in (H5).
//
// What holds:
//
//   - Git is run from an absolute path with no shell (codex/process.mjs), with
//     an environment that names no key, token or password, and never asks
//     anything on a terminal.
//   - A copy is a local clone whose git folder is kept apart from its files:
//     <copy>/git holds the history and settings, <copy>/work the files the
//     AIs work in. Only the work folder is the AIs' (the sandbox, and the run's
//     folder for every tool). Every git command this app runs on a copy names
//     both folders itself, so nothing an AI writes in the work folder (a .git
//     file that points elsewhere, a hook, a setting) is ever read by git as
//     the copy's own.
//   - In the person's folder, git reads the person's own settings, as when the
//     person runs it. Nothing is written there but on the person's press of
//     Bring in or Undo, and then only a commit made the usual way: a fast
//     forward of the person's branch, to the copy's work or to its revert.
//     Nothing is pushed, no history is rewritten.
//   - There is one way the person's files are written, moveBranch (D362). It
//     looks before anything changes, and refuses: an edit that is not
//     committed, a file git was told to ignore, a file another program holds,
//     a merge or the like of the person's own that is not finished. Where git
//     still stops half way, the files it had written are put back, and what
//     could not be is named.

import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, rmdirSync, writeFileSync } from "node:fs";
import { copyFile } from "node:fs/promises";
import { delimiter, dirname, extname, isAbsolute, join, relative, resolve } from "node:path";
import { programEnvironment, runProgram } from "../codex/process.mjs";
import { shaOf } from "../folder/store.mjs";

const caseless = process.platform === "win32";
const fold = (path) => resolve(String(path)).replace(/[\\/]+$/, "").replace(/\\/g, "/")[caseless ? "toLowerCase" : "toString"]();
export const samePath = (a, b) => typeof a === "string" && typeof b === "string" && fold(a) === fold(b);

// git.exe, found where Git for Windows puts it or in an absolute folder of
// PATH. Never a script.
export function findGit({ env = process.env, exists = existsSync, platform = process.platform } = {}) {
  const exe = platform === "win32" ? "git.exe" : "git";
  const places = [];
  if (platform === "win32") {
    for (const base of [env.ProgramFiles, env["ProgramFiles(x86)"], env.LOCALAPPDATA && join(env.LOCALAPPDATA, "Programs")]) if (base) places.push(join(base, "Git", "cmd", exe));
  }
  for (const dir of String(env.PATH ?? env.Path ?? "").split(delimiter)) if (dir && isAbsolute(dir)) places.push(join(dir, exe));
  return places.find((place) => exists(place)) ?? null;
}

// The environment git is given: what a program needs, the person's home for
// their own git settings, and nothing that asks on a terminal or for a password.
export function gitEnvironment(source = process.env) {
  const env = programEnvironment(source);
  env.GIT_TERMINAL_PROMPT = "0";
  env.GIT_OPTIONAL_LOCKS = "0";
  env.GCM_INTERACTIVE = "never";
  return env;
}

// A runner of git: run(args, { cwd, timeoutMs }) resolving to { code, out, err }.
export function createGit({ command = findGit(), env = gitEnvironment(), run = runProgram } = {}) {
  // `index` is a file of the app's own that git uses as its index for this
  // call, so that the person's own index is never touched (a brief, D290).
  async function git(args, { cwd, timeoutMs = 120_000, outBytes, index = null } = {}) {
    if (!command) return { code: null, out: "", err: "Git is not installed on this computer (git.exe was not found).", missing: true };
    const done = await run({ name: "Git", command, args, env: index ? { ...env, GIT_INDEX_FILE: index } : env, cwd, timeoutMs, ...(outBytes ? { outBytes } : {}) });
    // Nothing starts in a folder that is gone, and that is all the system says.
    if (done.code === null && cwd && !existsSync(cwd)) return { code: null, out: "", err: `The folder ${cwd} is not there.`, missing: true };
    return { code: done.code, out: done.out ?? "", err: done.err ?? "", timedOut: done.timedOut === true, cut: done.cut === true };
  }
  return { git, command };
}

const firstLine = (text) => String(text ?? "").split(/\r?\n/)[0].trim();
// What git says is wrong, not the count of files it wrote before that.
const why = (done) => {
  if (done.missing) return done.err;
  const lines = String(done.err ?? "").split(/[\r\n]+/).map((line) => line.trim()).filter((line) => line && !/^(Updating files|Filtering content|hint):/.test(line));
  return lines.find((line) => /^(error|fatal):/i.test(line)) ?? lines[0] ?? (firstLine(done.out) || (done.timedOut ? "Git took too long." : `Git ended with code ${done.code}.`));
};
// A list of files is read whole, or known to be cut: nothing is decided from
// the part of one (D362).
const LIST_BYTES = 64_000_000;
const splitZ = (text) => text.split("\0").filter(Boolean);
const named = (paths, most = 8) => (paths.length > most ? `${paths.slice(0, most).join(", ")} and ${paths.length - most} more` : paths.join(", "));
const pause = (ms) => new Promise((done) => setTimeout(done, ms));
// Paths for git's command line, which Windows cuts at 32,767 characters.
function* chunks(paths, most = 20_000) {
  let some = [];
  let length = 0;
  for (const path of paths) {
    if (some.length > 0 && length + path.length > most) {
      yield some;
      some = [];
      length = 0;
    }
    some.push(path);
    length += path.length + 3;
  }
  if (some.length > 0) yield some;
}
const infoOf = (path) => {
  try {
    return lstatSync(path);
  } catch (error) {
    if (error?.code === "ENOENT" || error?.code === "ENOTDIR") return null;
    throw error;
  }
};

// What a folder is, for linking: a git repository at its top, on a branch,
// with a commit. Resolves to { ok, top, branch, head, subject, changed } or
// { ok: false, why }.
export async function readFolder(git, folder) {
  if (typeof folder !== "string" || !isAbsolute(folder) || !existsSync(folder)) return { ok: false, why: "That folder does not exist." };
  const top = await git(["rev-parse", "--show-toplevel"], { cwd: folder });
  if (top.code !== 0 && /dubious ownership/i.test(top.err)) return { ok: false, why: `That folder belongs to another account of this computer, so git does not read it. If you trust it, run this once: git config --global --add safe.directory "${folder.replaceAll("\\", "/")}"` };
  if (top.code !== 0) return { ok: false, why: top.missing ? top.err : "That folder is not a git repository. Only a git repository can be linked, so that every change can be seen and undone." };
  if (!samePath(firstLine(top.out), folder)) return { ok: false, why: `That folder is inside a git repository whose top is ${firstLine(top.out)}. Link the top folder.` };
  const branch = await git(["symbolic-ref", "--short", "-q", "HEAD"], { cwd: folder });
  if (branch.code !== 0 || !firstLine(branch.out)) return { ok: false, why: "That repository is on no branch (a detached HEAD). Switch to a branch first." };
  const head = await git(["rev-parse", "--verify", "-q", "HEAD"], { cwd: folder });
  if (head.code !== 0 || !/^[0-9a-f]{40,64}$/.test(firstLine(head.out))) return { ok: false, why: "That repository has no commit yet." };
  const subject = await git(["log", "-1", "--format=%s"], { cwd: folder });
  const status = await git(["status", "--porcelain=v1", "-z", "--no-renames", "--untracked-files=normal"], { cwd: folder });
  const changed = status.code === 0 ? status.out.split("\0").filter(Boolean).length : null;
  return { ok: true, top: folder, branch: firstLine(branch.out), head: firstLine(head.out), subject: firstLine(subject.out), changed };
}

// What the person has under way in their folder, in words, or null: a merge,
// a rebase and the like of their own is finished or given up by them, and
// never by this app.
const UNDER_WAY = [["MERGE_HEAD", "a merge"], ["CHERRY_PICK_HEAD", "a cherry-pick"], ["REVERT_HEAD", "a revert"], ["rebase-merge", "a rebase"], ["rebase-apply", "a rebase"], ["sequencer", "a cherry-pick or a revert"]];
export async function underWay(git, folder) {
  const at = await git(["rev-parse", "--absolute-git-dir"], { cwd: folder });
  return at.code === 0 ? (UNDER_WAY.find(([name]) => existsSync(join(firstLine(at.out), name)))?.[1] ?? null) : null;
}
// The person's folder, before anything is changed in it: as readFolder reads
// it, and with nothing of their own under way.
async function readToChange(git, folder) {
  const what = typeof folder === "string" && existsSync(folder) ? await underWay(git, folder) : null;
  if (what) return { ok: false, code: "under_way", why: `Your folder is in the middle of ${what} of your own. Finish it, or give it up, with your own git first. Nothing was changed.` };
  const read = await readFolder(git, folder);
  return read.ok ? read : { ...read, code: "folder" };
}

// git, on a copy, with both of its folders named. Its place is longer than the
// person's own folder, so a path may pass Windows' 260 characters only there.
const onCopy = (copy, args) => ["-c", "core.longpaths=true", "--git-dir", copy.gitDir, "--work-tree", copy.workDir, ...args];

// A new copy of `folder`, at its branch's last commit, in `place` (a new
// folder of this app's). Resolves to { ok, copy } or { ok: false, why }.
export async function makeCopy(git, { folder, place, branchName }) {
  const gitDir = join(place, "git");
  const workDir = join(place, "work");
  mkdirSync(place, { recursive: true });
  const source = await readFolder(git, folder);
  if (!source.ok) return source;
  const cloned = await git(["-c", "core.longpaths=true", "clone", "--config", "core.longpaths=true", "--quiet", "--local", "--no-checkout", `--separate-git-dir=${gitDir}`, "--", folder, workDir], { cwd: place, timeoutMs: 15 * 60_000 });
  if (cloned.code !== 0) return { ok: false, why: `The copy could not be made: ${why(cloned)}` };
  const copy = { gitDir, workDir, branch: branchName, base: source.head, sourceBranch: source.branch };
  const steps = [
    ["checkout", "--quiet", "-B", branchName, source.head],
    // The copy has no way back to the person's folder: nothing in it can push there.
    ["remote", "remove", "origin"],
  ];
  for (const args of steps) {
    const done = await git(onCopy(copy, args), { cwd: workDir, timeoutMs: 15 * 60_000 });
    if (done.code !== 0) return { ok: false, why: `The copy could not be made: ${why(done)}` };
  }
  // Git may leave a file out and say nothing: saved, that would be a deletion
  // nobody asked for. Only line ends that differ are git's own reading.
  const whole = await unsavedIn(git, copy);
  if (!whole.ok) return { ok: false, why: `The copy could not be read after it was made: ${whole.why}` };
  if (whole.paths.length > 0) {
    const gone = whole.paths.filter((path) => infoOf(join(workDir, path)) === null);
    const ends = gone.length === 0 ? await git(onCopy(copy, ["diff", "--quiet", "--ignore-cr-at-eol", "HEAD"]), { cwd: workDir }) : null;
    if (ends?.code !== 0) return { ok: false, why: `The copy is not the same as your last commit: ${named(gone.length ? gone : whole.paths)} could not be written as ${(gone.length || whole.paths.length) === 1 ? "it is" : "they are"} there.` };
  }
  // The person's own name on the copy's commits, as on theirs.
  // The copy's own commits stay in the copy; Bring in makes the person's commit with their own settings.
  for (const [key, fallback] of [["user.name", "Conclavier copy"], ["user.email", "copy@hermesona.invalid"]]) {
    const value = await git(["config", "--get", key], { cwd: folder });
    await git(onCopy(copy, ["config", key, value.code === 0 && firstLine(value.out) ? firstLine(value.out) : fallback]), { cwd: workDir });
  }
  return { ok: true, copy, source };
}

// What changed in the copy since `since`, as files with lines added and
// removed. Resolves to { ok, files, cut, why }: `cut` where there are more
// than were read, so that nothing is taken for unchanged that is not listed.
export async function listChanges(git, copy, since, until = "HEAD") {
  const done = await git(onCopy(copy, ["diff", "--numstat", "-z", "--no-renames", since, until]), { cwd: copy.workDir, timeoutMs: 10 * 60_000, outBytes: LIST_BYTES });
  if (done.code !== 0) return { ok: false, files: [], cut: false, why: why(done) };
  const files = [];
  for (const entry of splitZ(done.out)) {
    const match = /^(-|\d+)\t(-|\d+)\t(.+)$/s.exec(entry);
    if (match) files.push({ path: match[3], added: match[1] === "-" ? null : Number(match[1]), removed: match[2] === "-" ? null : Number(match[2]) });
  }
  return { ok: true, files, cut: done.cut === true };
}
export const changedFiles = async (git, copy, since, until = "HEAD") => (await listChanges(git, copy, since, until)).files;

// The files of the copy that hold what no commit of it has. What a build
// leaves inside a submodule is the submodule's own.
export async function unsavedIn(git, copy) {
  const status = await git(onCopy(copy, ["status", "--porcelain=v1", "-z", "--no-renames", "--untracked-files=all", "--ignore-submodules=untracked"]), { cwd: copy.workDir, timeoutMs: 10 * 60_000, outBytes: LIST_BYTES });
  return status.code === 0 ? { ok: true, paths: splitZ(status.out).map((entry) => entry.slice(3)) } : { ok: false, paths: [], why: why(status) };
}

// Everything in the copy's files, saved as one commit of the copy, if
// anything changed. Resolves to { ok, commit, files } (commit null when
// nothing changed) or { ok: false, why, files }: nothing was saved, and
// `files` hold work that is only in the copy's folder.
export async function saveStep(git, copy, message) {
  const failed = async (done) => ({ ok: false, why: why(done), files: (await unsavedIn(git, copy)).paths });
  const before = await git(onCopy(copy, ["rev-parse", "HEAD"]), { cwd: copy.workDir });
  const added = await git(onCopy(copy, ["add", "--all", "--", "."]), { cwd: copy.workDir, timeoutMs: 10 * 60_000 });
  if (added.code !== 0) return failed(added);
  const staged = await git(onCopy(copy, ["diff", "--cached", "--quiet"]), { cwd: copy.workDir });
  if (staged.code === 0) return { ok: true, commit: null, files: [] };
  const committed = await git(onCopy(copy, ["-c", "commit.gpgsign=false", "commit", "--quiet", "--no-verify", "-m", message]), { cwd: copy.workDir, timeoutMs: 10 * 60_000 });
  if (committed.code !== 0) return failed(committed);
  const head = await git(onCopy(copy, ["rev-parse", "HEAD"]), { cwd: copy.workDir });
  return { ok: true, commit: firstLine(head.out), files: await changedFiles(git, copy, firstLine(before.out), firstLine(head.out)) };
}

// The lines that changed in one file, as hunks of { kind: "same"|"add"|"del", text, n }.
export async function fileDiff(git, copy, path, since, until = "HEAD") {
  const done = await git(onCopy(copy, ["diff", "--no-color", "--no-ext-diff", "--no-renames", "-U3", since, until, "--", path]), { cwd: copy.workDir, outBytes: 600_000 });
  if (done.code !== 0) return { ok: false, why: why(done) };
  return { ok: true, hunks: readHunks(done.out), binary: /^Binary files /m.test(done.out) };
}

export function readHunks(text) {
  const hunks = [];
  let hunk = null;
  let oldN = 0;
  let newN = 0;
  for (const line of String(text).split(/\r?\n/)) {
    const head = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@(.*)$/.exec(line);
    if (head) {
      oldN = Number(head[1]);
      newN = Number(head[2]);
      hunk = { at: newN, title: head[3].trim(), lines: [] };
      hunks.push(hunk);
      continue;
    }
    if (!hunk || line.startsWith("\\")) continue;
    if (line.startsWith("+")) hunk.lines.push({ kind: "add", n: newN++, text: line.slice(1) });
    else if (line.startsWith("-")) hunk.lines.push({ kind: "del", n: oldN++, text: line.slice(1) });
    else if (line.startsWith(" ")) {
      hunk.lines.push({ kind: "same", n: newN, text: line.slice(1) });
      oldN++;
      newN++;
    }
  }
  return hunks;
}

// ---- the one way the person's files are written (D362) ---------------------------------------
const NO_LINK = "160000";
const quietCase = (path) => (caseless ? path.toLowerCase() : path);

// What differs between two commits: [{ path, was, is, wasMode, isMode }], a
// blob's id each, or null where that commit has no such file. Null where the
// list could not be read whole.
const between = (git, folder, from, to) => rawChanges(git, folder, ["diff", "--raw", "-z", "--no-abbrev", "--no-renames", from, to]);
// The same, between a commit and git's list of the files as it is now.
const stagedSince = (git, folder, from) => rawChanges(git, folder, ["diff-index", "--cached", "--raw", "-z", "--no-abbrev", "--no-renames", from]);
async function rawChanges(git, folder, args) {
  const done = await git(args, { cwd: folder, timeoutMs: 10 * 60_000, outBytes: LIST_BYTES });
  if (done.code !== 0 || done.cut) return null;
  const parts = done.out.split("\0");
  const list = [];
  for (let i = 0; i + 1 < parts.length; i += 2) {
    const [wasMode, isMode, was, is] = parts[i].replace(/^:/, "").split(" ");
    const id = (value) => (/^0+$/.test(value) ? null : value);
    list.push({ path: parts[i + 1], was: id(was), is: id(is), wasMode, isMode });
  }
  return list;
}

// Whether a file on disk has a blob's content: a function of its path and the
// blob's id, for the files named. As git would take the file in, or byte for
// byte: a blob may hold line ends git would not take in today. A folder, a
// link or a file that cannot be read has none.
async function contentsOf(git, folder, paths) {
  const ids = new Map();
  const files = paths.filter((path) => infoOf(join(folder, path))?.isFile());
  for (const how of [[], ["--no-filters"]]) {
    for (const some of chunks(files)) {
      const done = await git(["hash-object", ...how, "--", ...some], { cwd: folder, timeoutMs: 10 * 60_000, outBytes: LIST_BYTES });
      if (done.code !== 0) continue;
      const lines = done.out.split("\n");
      for (const [n, path] of some.entries()) ids.set(path, [...(ids.get(path) ?? []), lines[n]?.trim()]);
    }
  }
  return (path, id) => ids.get(path)?.includes(id) === true;
}

// The first thing in a folder that is not one of the files that go.
function foreignIn(folder, rel, going) {
  for (const entry of readdirSync(join(folder, rel), { withFileTypes: true })) {
    const path = `${rel}/${entry.name}`;
    const found = entry.isDirectory() ? foreignIn(folder, path, going) : going.has(quietCase(path)) ? null : path;
    if (found) return found;
  }
  return null;
}

// What stands in the way of a change of the person's files, looked at before
// anything is written. Resolves to { ok: true, made } (the folders that would
// be new) or { ok: false, code, why, files }.
async function inTheWay(git, folder, changes, again) {
  const nothing = "Nothing in your folder was changed.";
  const status = await git(["status", "--porcelain=v1", "-z", "--no-renames", "--untracked-files=no", "--ignore-submodules=all"], { cwd: folder, timeoutMs: 10 * 60_000, outBytes: LIST_BYTES });
  const flags = await git(["ls-files", "-v", "-z"], { cwd: folder, timeoutMs: 10 * 60_000, outBytes: LIST_BYTES });
  if (status.code !== 0 || status.cut || flags.code !== 0 || flags.cut) return { ok: false, code: "status", why: `Your folder could not be read: ${why(status.code !== 0 ? status : flags)} ${nothing}`, files: [] };
  const own = new Set(splitZ(status.out).map((entry) => entry.slice(3)));
  // A file git was told not to look at (skip-worktree, assume-unchanged) is compared here.
  const byPath = new Map(changes.map((one) => [one.path, one]));
  const hidden = splitZ(flags.out).filter((entry) => /^[a-zS] /.test(entry)).map((entry) => entry.slice(2)).filter((path) => byPath.get(path)?.was);
  if (hidden.length > 0) {
    const has = await contentsOf(git, folder, hidden);
    for (const path of hidden) if (infoOf(join(folder, path)) !== null && !has(path, byPath.get(path).was)) own.add(path);
  }
  const edited = changes.map((one) => one.path).filter((path) => own.has(path));
  if (edited.length > 0) return { ok: false, code: "own_changes", why: `${named(edited)} ${edited.length === 1 ? "has" : "have"} changes in your folder that aren\u{2019}t committed. ${nothing} Commit or put aside your own change, then ${again}.`, files: edited };

  // A file where a new one goes: not committed, or ignored, so git does not
  // hold it, and writes over an ignored one without a word.
  const had = new Set(changes.filter((one) => one.was).map((one) => quietCase(one.path)));
  const going = new Set(changes.filter((one) => one.was && !one.is).map((one) => quietCase(one.path)));
  const theirs = new Set();
  const seen = new Map();
  const made = [];
  // Whether the way to a file is folders only, or folders still to be made.
  const wayTo = (dir) => {
    if (dir === ".") return true;
    if (seen.has(dir)) return seen.get(dir);
    let clear = wayTo(dirname(dir));
    if (clear) {
      const info = infoOf(join(folder, dir));
      const plain = info?.isDirectory() && !info.isSymbolicLink();
      if (info === null || (!plain && going.has(quietCase(dir)))) made.push(dir);
      else if (!plain) {
        theirs.add(dir);
        clear = false;
      }
    }
    seen.set(dir, clear);
    return clear;
  };
  for (const one of changes) {
    if (!one.is || !wayTo(dirname(one.path)) || one.was || had.has(quietCase(one.path))) continue;
    const info = infoOf(join(folder, one.path));
    if (info === null) continue;
    const found = info.isDirectory() ? foreignIn(folder, one.path, going) : one.path;
    if (found) theirs.add(found);
  }
  if (theirs.size > 0) {
    const files = [...theirs];
    const it = files.length === 1 ? "it" : "them";
    return { ok: false, code: "own_changes", why: `${named(files)} ${files.length === 1 ? "is" : "are"} in your folder already, and git does not hold ${it}, so ${files.length === 1 ? "it" : "they"} would be lost. ${nothing} Move ${it} away or commit ${it}, then ${again}.`, files };
  }

  // Windows writes a longer path only for a git that was told to.
  if (process.platform === "win32") {
    const long = changes.filter((one) => one.is && (join(folder, one.path).length >= 260 || dirname(join(folder, one.path)).length >= 248)).map((one) => one.path);
    if (long.length > 0 && !/^true$/i.test(firstLine((await git(["config", "--type=bool", "--get", "core.longpaths"], { cwd: folder })).out))) return { ok: false, code: "too_long", why: `The path of ${named(long, 3)} is too long for your git in this folder. ${nothing} Turn long paths on with git config core.longpaths true, then ${again}.`, files: long };
  }

  // A file another program holds cannot be replaced. Given its own name
  // again, a file is not changed, and one that is held says so.
  let held = changes.filter((one) => one.was && one.wasMode !== NO_LINK).map((one) => one.path);
  for (let tries = 0; tries < 4 && held.length > 0; tries += 1) {
    if (tries > 0) await pause(250);
    held = held.filter((path) => {
      try {
        renameSync(join(folder, path), join(folder, path));
        return false;
      } catch (error) {
        return error?.code !== "ENOENT";
      }
    });
  }
  if (held.length > 0) return { ok: false, code: "held", why: `${named(held)} ${held.length === 1 ? "is" : "are"} open in another program, so ${held.length === 1 ? "it" : "they"} cannot be replaced. ${nothing} Close ${held.length === 1 ? "it" : "them"} there, then ${again}.`, files: held };
  return { ok: true, made };
}

// What git had already written when it stopped, its list of the files (the
// index) too, as it was at `head`, the commit the branch is still at. Only
// what holds exactly the newer version is put back, and a file that is
// missing where git is known to have just taken it (`seen`); anything else is
// somebody's, and is left and named. Resolves to the paths that are not as
// they were.
async function putBack(git, folder, head, all, { made = [], seen = true } = {}) {
  const staged = await stagedSince(git, folder, head);
  if (!staged) return all.map((one) => one.path);
  const listed = new Map(staged.map((one) => [one.path, one.is]));
  const theirs = all.filter((one) => listed.has(one.path) && listed.get(one.path) !== one.is).map((one) => one.path);
  const ours = all.filter((one) => listed.has(one.path) && listed.get(one.path) === one.is).map((one) => one.path);
  if (ours.length > 0) {
    for (const some of chunks(ours)) await git(["--literal-pathspecs", "reset", "--quiet", head, "--", ...some], { cwd: folder, timeoutMs: 10 * 60_000 });
    const still = await stagedSince(git, folder, head);
    if (!still) return all.map((one) => one.path);
    theirs.push(...ours.filter((path) => still.some((one) => one.path === path)));
  }
  const files = await putFilesBack(git, folder, all.filter((one) => !theirs.includes(one.path)), made, seen);
  return [...theirs, ...files];
}
async function putFilesBack(git, folder, changes, made, seen) {
  const added = changes.filter((one) => !one.was);
  const had = new Map(changes.filter((one) => one.was && one.wasMode !== NO_LINK).map((one) => [one.path, one]));
  let left = [];
  for (let tries = 0; tries < 4; tries += 1) {
    if (tries > 0) await pause(500);
    left = [];
    const has = await contentsOf(git, folder, added.map((one) => one.path));
    for (const one of added) {
      if (!infoOf(join(folder, one.path))?.isFile()) continue;
      try {
        if (!has(one.path, one.is)) throw new Error("not the newer version");
        rmSync(join(folder, one.path), { force: true });
      } catch {
        left.push(one.path);
      }
    }
    for (const dir of [...made].reverse()) {
      try {
        rmdirSync(join(folder, dir));
      } catch {
        // Not there, or somebody's file is in it.
      }
    }
    const differ = await git(["diff-files", "--name-only", "-z"], { cwd: folder, timeoutMs: 10 * 60_000, outBytes: LIST_BYTES });
    if (differ.code !== 0) return [...had.keys(), ...left];
    const wrong = splitZ(differ.out).filter((path) => had.has(path));
    const holds = await contentsOf(git, folder, wrong);
    const back = [];
    for (const path of wrong) {
      // Taken by git, or by the person since.
      if (infoOf(join(folder, path)) === null ? seen || !had.get(path).is : holds(path, had.get(path).is)) back.push(path);
      else if (!holds(path, had.get(path).was)) left.push(path);
    }
    if (back.length === 0 && left.length === 0) return [];
    // With its size on record: line ends git writes anew would read as a change.
    for (const some of chunks(back)) await git(["checkout-index", "--force", "--index", "--", ...some], { cwd: folder, timeoutMs: 10 * 60_000 });
    if (back.length > 0) {
      const now = await contentsOf(git, folder, back);
      left.push(...back.filter((path) => !now(path, had.get(path).was)));
    }
    if (left.length === 0) return [];
  }
  return left;
}

// The person's branch, from the commit it was read at (`source`) to `commit`,
// which is made on top of it, and their files with it. `copy` is given where
// the content comes from one, `before` is told just before git is asked.
// Resolves to { ok, files } or { ok: false, code, why, files }.
async function moveBranch(git, { folder, source, commit, copy = null, hooks = true, again = "try again", before = null }) {
  const nothing = "Nothing in your folder was changed.";
  const changes = await between(git, folder, source.head, commit);
  if (!changes) return { ok: false, code: "too_many", why: `The list of files it changes could not be read whole. ${nothing}`, files: [] };
  if (copy) {
    const inner = changes.filter((one) => one.isMode === NO_LINK).map((one) => one.path);
    if (inner.length > 0) return { ok: false, code: "nested", why: `${named(inner)} ${inner.length === 1 ? "is a git repository of its own" : "are git repositories of their own"} inside the copy, so the files in ${inner.length === 1 ? "it" : "them"} would not come in, only a link. ${nothing} Have the lead take the .git out of ${inner.length === 1 ? "it" : "them"}, or the whole folder.`, files: inner };
    const carried = await carryLfs({ look: at(git, folder), from: onCopyAt(git, copy), to: at(git, folder), commit, changes });
    if (carried.length > 0) return { ok: false, code: "lfs", why: `${named(carried)} ${carried.length === 1 ? "is" : "are"} kept in Git LFS, and the content is not on this computer. ${nothing}`, files: carried };
  }
  const way = await inTheWay(git, folder, changes, again);
  if (!way.ok) return way;
  // Somebody may have committed or switched meanwhile.
  const now = await git(["rev-parse", "HEAD", "--symbolic-full-name", "HEAD"], { cwd: folder });
  if (now.out.trim().split(/\r?\n/).join(" ") !== `${source.head} refs/heads/${source.branch}`) return { ok: false, code: "moved_on", why: `Your branch changed at the same moment. ${nothing} Look at it, then ${again}.`, files: [] };
  before?.({ commit, head: source.head });
  const moved = await git([...(hooks ? [] : ["-c", "core.hooksPath=/dev/null"]), "merge", "--ff-only", "--quiet", "--no-autostash", "--no-overwrite-ignore", commit], { cwd: folder, timeoutMs: 10 * 60_000 });
  const files = changes.map((one) => one.path);
  if (moved.code === 0) return { ok: true, files };
  const head = firstLine((await git(["rev-parse", "HEAD"], { cwd: folder })).out);
  if (head === commit) return { ok: true, files };
  const left = head === source.head ? await putBack(git, folder, source.head, changes, { made: way.made }) : files;
  const said = why(moved).replace(/[.\s]+$/, "");
  if (left.length === 0) return { ok: false, code: "move", why: `${said}. Your branch was not moved, and nothing in your folder was changed.`, files: [] };
  return { ok: false, code: "half", why: `${said}. Your branch was not moved, but git stopped half way, and ${named(left)} could not be put back as ${left.length === 1 ? "it was" : "they were"}. Git still holds what you had committed.`, files: left };
}

// A move that was cut short with the app itself, looked at later: whether the
// branch has the commit now ("in"), or not ("out"), or the folder cannot be
// read now ("unknown"). What git wrote is put back only where git left word
// that it had begun, at `since` or later: a merge first writes ORIG_HEAD
// (not where it says the same already, and then nothing is put back).
// Without that, or behind a lock of git's, the files may be the person's and
// are left as they are (D362). Resolves to { how, left, lock }: the files
// that are not as `head` has them, and the lock.
export async function afterMove(git, { folder, branch, head, commit, since = null }) {
  const as = (how, left = [], lock = null) => ({ how, left, lock });
  if (!existsSync(folder)) return as("unknown");
  const tip = await git(["rev-parse", "--verify", "-q", `refs/heads/${branch}`], { cwd: folder });
  if (tip.code !== 0) return as("unknown");
  if ((await git(["merge-base", "--is-ancestor", commit, firstLine(tip.out)], { cwd: folder })).code === 0) return as("in");
  const read = await readToChange(git, folder);
  if (read.code === "under_way") return as("unknown");
  const changes = read.ok && read.branch === branch && read.head === head && head === firstLine(tip.out) ? await between(git, folder, head, commit) : null;
  if (!changes) return as("out");
  const place = firstLine((await git(["rev-parse", "--absolute-git-dir"], { cwd: folder })).out);
  const lock = join(place, "index.lock");
  if (infoOf(lock) !== null) return as("out", await notAsWas(git, folder, changes), lock);
  const word = infoOf(join(place, "ORIG_HEAD"));
  const began = Number.isFinite(since) && word !== null && word.mtimeMs >= since - 2_000 && firstLine(readFileSync(join(place, "ORIG_HEAD"), "utf8")) === head;
  return as("out", began ? await putBack(git, folder, head, changes, { seen: false }) : await notAsWas(git, folder, changes));
}
// Which of the files a commit changes are not as the folder's own commit has them.
async function notAsWas(git, folder, changes) {
  const status = await git(["status", "--porcelain=v1", "-z", "--no-renames", "--untracked-files=no"], { cwd: folder, timeoutMs: 10 * 60_000, outBytes: LIST_BYTES });
  const other = status.code === 0 && !status.cut ? new Set(splitZ(status.out).map((entry) => entry.slice(3))) : null;
  return changes.filter((one) => !other || other.has(one.path) || (!one.was && infoOf(join(folder, one.path)) !== null)).map((one) => one.path);
}

// ---- Git LFS: a file's content beside git's own (D362) ---------------------------------------
const at = (git, folder) => (args, more = {}) => git(args, { cwd: folder, timeoutMs: 10 * 60_000, ...more });
const onCopyAt = (git, copy) => (args, more = {}) => git(onCopy(copy, args), { cwd: copy.workDir, timeoutMs: 10 * 60_000, ...more });
const LFS_SPEC = "version https://git-lfs.github.com/spec/v1";
async function pointerOf(run, id) {
  const read = await run(["cat-file", "blob", id], { outBytes: 2_000 });
  const found = read.code === 0 && read.out.startsWith(`${LFS_SPEC}\n`) ? /^oid sha256:([0-9a-f]{64})\r?\nsize (\d+)\r?$/m.exec(read.out) : null;
  return found ? { oid: found[1], size: Number(found[2]) } : null;
}
const storeOf = async (run) => {
  const said = await run(["lfs", "env"]);
  return said.code === 0 ? (/^LocalMediaDir=(.+?)\r?$/m.exec(said.out)?.[1] ?? null) : null;
};
// The content of the files `commit` changes that are kept in Git LFS, put in
// one repository's own store from another's: fetching a commit does not bring
// it. Resolves to the paths whose content is in neither.
async function carryLfs({ look, from, to, commit, changes }) {
  const byPath = new Map(changes.filter((one) => one.is && one.isMode !== NO_LINK).map((one) => [one.path, one]));
  const found = [];
  for (const some of chunks(byPath.keys())) {
    const hits = await look(["--literal-pathspecs", "grep", "-l", "-z", "-F", "-e", LFS_SPEC, commit, "--", ...some], { outBytes: LIST_BYTES });
    for (const hit of splitZ(hits.out)) {
      const path = hit.slice(commit.length + 1);
      const pointer = byPath.has(path) ? await pointerOf(look, byPath.get(path).is) : null;
      if (pointer) found.push({ path, ...pointer });
    }
  }
  if (found.length === 0) return [];
  // A git without LFS writes the pointer itself, and needs no content.
  const target = await storeOf(to);
  if (!target) return [];
  const source = await storeOf(from);
  const place = (store, oid) => join(store, oid.slice(0, 2), oid.slice(2, 4), oid);
  const holds = (path, size) => infoOf(path)?.size === size;
  const missing = [];
  for (const { path, oid, size } of found) {
    const there = place(target, oid);
    if (size === 0 || holds(there, size)) continue;
    if (source && holds(place(source, oid), size)) {
      mkdirSync(dirname(there), { recursive: true });
      const part = `${there}.${process.pid}.part`;
      try {
        await copyFile(place(source, oid), part);
        if ((await shaOf(part)) === oid) renameSync(part, there);
      } finally {
        rmSync(part, { force: true });
      }
      if (holds(there, size)) continue;
    }
    const kept = await look(["check-attr", "-z", "--source", commit, "filter", "--", path]);
    if (kept.code !== 0 || kept.out.split("\0")[2] === "lfs") missing.push(path);
  }
  return missing;
}

// The copy's work, brought into the person's folder as one commit on its
// branch, by a fast forward. Refused, with the person's folder unchanged,
// when the folder is on another branch, has changes of its own in the same
// files, or changed the same lines since the copy was made. `tip`, where
// given, is the one commit of the copy that may come in, and `hooks: false`
// runs none of the folder's own git hooks: work nobody looked at first
// starts nothing by arriving (H7, D277).
// Resolves to { ok, commit, files } or { ok: false, code, why, files }.
// `tip` is the copy's commit that must come in; `sameBase` also asks that the
// person's branch has not moved since the copy was made (the lead's bring-in,
// whose check ran on exactly that). An upgrade gives its tried commit without
// it: it comes in on top of the branch as it is now, refused where the same
// lines changed.
export async function bringIn(git, copy, { folder, message, tip: only = null, sameBase = only !== null, hooks = true, before = null }) {
  const source = await readToChange(git, folder);
  if (!source.ok) return { ok: false, code: source.code, why: source.why };
  if (source.branch !== copy.sourceBranch) return { ok: false, code: "other_branch", why: `Your folder is on ${source.branch} now, not ${copy.sourceBranch}. Switch back to ${copy.sourceBranch}, then bring it in. Nothing in your folder was changed.` };
  const head = await git(onCopy(copy, ["rev-parse", "HEAD"]), { cwd: copy.workDir });
  const tip = firstLine(head.out);
  if (only !== null && (tip !== only || (sameBase && source.head !== copy.base))) return { ok: false, code: "moved_on", why: "The copy or your branch changed after the check. Nothing in your folder was changed." };
  if (head.code !== 0 || tip === copy.base) return { ok: false, code: "nothing", why: "The copy has no changes to bring in." };
  const fetched = await git(["fetch", "--quiet", "--no-tags", "--no-write-fetch-head", "--", copy.gitDir, `+refs/heads/${copy.branch}:refs/hermesona/incoming`], { cwd: folder, timeoutMs: 10 * 60_000 });
  const arrived = fetched.code === 0 ? firstLine((await git(["rev-parse", "refs/hermesona/incoming"], { cwd: folder })).out) : null;
  if (fetched.code === 0 && arrived !== tip) {
    await git(["update-ref", "-d", "refs/hermesona/incoming"], { cwd: folder });
    return { ok: false, code: "fetch", why: "The copy changed while it was being read. Try again. Nothing in your folder was changed." };
  }
  if (fetched.code !== 0) return { ok: false, code: "fetch", why: `The changes could not be read from the copy: ${why(fetched)}. Nothing in your folder was changed.` };
  try {
    // Everything from here is worked out on the commit the branch was at when
    // it was read, never on HEAD as it may be by then.
    const merged = await mergeTree(git, folder, copy.base, source.head, tip);
    if (merged.files) return { ok: false, code: "conflict", why: `${merged.files.length ? merged.files.join(", ") : "Some files"} changed on ${source.branch} since the copy was made, in the same lines. Nothing in your folder was changed.`, files: merged.files };
    if (!merged.ok) return { ok: false, code: "merge", why: `${merged.why}. Nothing in your folder was changed.` };
    if (merged.tree === (await treeOf(git, folder, source.head))) {
      // Whose commit that is cannot be told from its content: none is called
      // the team's, so none is offered to be undone (D362).
      return { ok: false, code: "nothing", why: `Your ${source.branch} already has everything the copy changed. Nothing in your folder was changed.` };
    }
    const made = await git(["-c", "commit.gpgsign=false", "commit-tree", merged.tree, "-p", source.head, "-m", message], { cwd: folder });
    if (made.code !== 0) return { ok: false, code: "commit", why: `${why(made)}. Nothing in your folder was changed.` };
    const commit = firstLine(made.out);
    const moved = await moveBranch(git, { folder, source, commit, copy, hooks, before });
    return moved.ok ? { ok: true, commit, files: moved.files, branch: source.branch } : moved;
  } finally {
    await git(["update-ref", "-d", "refs/hermesona/incoming"], { cwd: folder });
  }
}

const treeOf = async (git, folder, commit) => firstLine((await git(["rev-parse", "--verify", "-q", `${commit}^{tree}`], { cwd: folder })).out);
// `theirs` merged with `ours`, from what both had at `base`, with no file
// touched: { ok, tree }, or { ok: false } with the files both changed, or why.
async function mergeTree(git, folder, base, ours, theirs) {
  const merged = await git(["merge-tree", "--write-tree", "--name-only", "--no-messages", "-z", `--merge-base=${base}`, ours, theirs], { cwd: folder, timeoutMs: 10 * 60_000 });
  const [tree, ...files] = splitZ(merged.out).map((one) => one.trim());
  if (merged.code === 1) return { ok: false, files: [...new Set(files)] };
  return merged.code === 0 ? { ok: true, tree } : { ok: false, why: why(merged) };
}

// Where a file that cannot hold both sides of a change in itself (a picture)
// is put twice: `path`, with `label` before its ending.
const besideName = (path, label) => {
  const end = extname(path);
  return `${end ? path.slice(0, -end.length) : path}.from-${label.replace(/[^\w.-]+/g, "-")}${end}`;
};
export const besideOf = (path) => {
  const found = /^(.*)\.from-[\w.-]*?(\.[^./]+)?$/.exec(path);
  return found ? `${found[1]}${found[2] ?? ""}` : null;
};
const isMarked = (text) => /^<<<<<<< /m.test(text) && /^>>>>>>> /m.test(text);

// The person's branch, as it is now, merged into the copy: the copy then
// starts from the branch's newest commit. Where both changed the same lines,
// the files keep both, marked, and are named; the merge is saved in the copy
// either way, for the team to resolve. What cannot be marked inside is there
// twice, under a second name that is named too, until one of them is gone.
// Resolves to { ok, base, conflicts, beside }: `beside`, the files that are
// there twice now, [{ path, name }].
export async function updateCopy(git, copy, { folder, cleanOnly = false }) {
  const source = await readFolder(git, folder);
  if (!source.ok) return { ok: false, code: "folder", why: source.why };
  if (source.branch !== copy.sourceBranch) return { ok: false, code: "other_branch", why: `Your folder is on ${source.branch} now, not ${copy.sourceBranch}. Switch back first. Nothing was changed.` };
  if (source.head === copy.base) return { ok: true, base: copy.base, conflicts: [], already: true };
  const fetched = await git(onCopy(copy, ["fetch", "--quiet", "--no-tags", "--no-write-fetch-head", "--", folder, `+refs/heads/${source.branch}:refs/hermesona/theirs`]), { cwd: copy.workDir, timeoutMs: 10 * 60_000 });
  if (fetched.code !== 0) return { ok: false, code: "fetch", why: `Your branch could not be read: ${why(fetched)}` };
  const theirs = firstLine((await git(onCopy(copy, ["rev-parse", "refs/hermesona/theirs"]), { cwd: copy.workDir })).out);
  const news = await between(git, folder, copy.base, theirs);
  if (news) await carryLfs({ look: at(git, folder), from: at(git, folder), to: onCopyAt(git, copy), commit: theirs, changes: news });
  const merged = await git(onCopy(copy, ["-c", "commit.gpgsign=false", "merge", "--no-ff", "--no-verify", "--no-edit", "-m", `Your ${source.branch}, brought into the copy`, theirs]), { cwd: copy.workDir, timeoutMs: 10 * 60_000 });
  let conflicts = [];
  let twice = [];
  if (merged.code !== 0) {
    const listed = await git(onCopy(copy, ["ls-files", "-u", "-z"]), { cwd: copy.workDir, outBytes: LIST_BYTES });
    const stages = new Map();
    for (const entry of splitZ(listed.out)) {
      const [mode, id, stage] = entry.slice(0, entry.indexOf("\t")).split(" ");
      const path = entry.slice(entry.indexOf("\t") + 1);
      if (!stages.has(path)) stages.set(path, {});
      stages.get(path)[stage] = { mode, id };
    }
    conflicts = [...stages.keys()];
    // For the app itself, a clean merge or nothing: the copy is left as it was.
    if (cleanOnly && conflicts.length > 0) {
      await git(onCopy(copy, ["merge", "--abort"]), { cwd: copy.workDir });
      await git(onCopy(copy, ["update-ref", "-d", "refs/hermesona/theirs"]), { cwd: copy.workDir });
      return { ok: false, code: "conflict", why: `${conflicts.join(", ")} changed on ${source.branch} since the copy was made, in the same lines. Nothing in your folder was changed.`, files: conflicts };
    }
    if (conflicts.length === 0) {
      await git(onCopy(copy, ["merge", "--abort"]), { cwd: copy.workDir });
      return { ok: false, code: "merge", why: `Your branch could not be brought into the copy: ${why(merged)}` };
    }
    const beside = await markBoth(git, copy, stages, source.branch);
    if (!beside) {
      await git(onCopy(copy, ["merge", "--abort"]), { cwd: copy.workDir });
      return { ok: false, code: "merge", why: `Your branch could not be brought into the copy: both sides of ${named(conflicts)} could not be kept.` };
    }
    conflicts.push(...beside.map((one) => one.name));
    twice = beside.filter((one) => one.both).map(({ path, name }) => ({ path, name }));
    await git(onCopy(copy, ["add", "--all", "--", "."]), { cwd: copy.workDir });
    const saved = await git(onCopy(copy, ["-c", "commit.gpgsign=false", "commit", "--quiet", "--no-verify", "--no-edit"]), { cwd: copy.workDir });
    if (saved.code !== 0) return { ok: false, code: "merge", why: why(saved) };
  }
  await git(onCopy(copy, ["update-ref", "-d", "refs/hermesona/theirs"]), { cwd: copy.workDir });
  return { ok: true, base: theirs, conflicts, beside: twice };
}

// Both sides of each file git could not merge, where a person and an AI see
// them (D362). Git marks lines of text by itself. A file one side took out and
// the other changed is marked whole; one that is not text, or whose content is
// in Git LFS, stays as the copy had it, with the other side's beside it.
// Resolves to the second names, [{ path, name, both }] (`both`: the first name
// is there too), or null where one could not be written.
async function markBoth(git, copy, stages, branch) {
  const run = onCopyAt(git, copy);
  const beside = [];
  const putBeside = async (path, one, label, both = false) => {
    let name = besideName(path, label);
    for (let n = 2; infoOf(join(copy.workDir, name)) !== null; n += 1) name = besideName(path, `${label}-${n}`);
    await run(["update-index", "--add", "--cacheinfo", `${one.mode},${one.id},${name}`]);
    await run(["checkout-index", "--force", "--", name]);
    beside.push({ path, name, both });
    return infoOf(join(copy.workDir, name))?.isFile() === true;
  };
  for (const [path, { 2: ours, 3: theirs }] of stages) {
    if ((!ours && !theirs) || [ours, theirs].some((one) => one?.mode === NO_LINK)) continue;
    const file = join(copy.workDir, path);
    const bytes = infoOf(file)?.isFile() ? readFileSync(file) : null;
    const text = bytes && bytes.length < 10_000_000 && !bytes.includes(0) ? bytes.toString("utf8") : null;
    const outside = Boolean((ours && (await pointerOf(run, ours.id))) || (theirs && (await pointerOf(run, theirs.id))));
    if (ours && theirs) {
      if (text !== null && !outside && isMarked(text)) continue;
      await run(["--literal-pathspecs", "checkout", "--ours", "--", path]);
      if (!(await putBeside(path, theirs, branch, true))) return null;
    } else if (text !== null && !outside) {
      const nl = text.includes("\r\n") ? "\r\n" : "\n";
      const body = text === "" || text.endsWith("\n") ? text : `${text}${nl}`;
      writeFileSync(file, `<<<<<<< HEAD${nl}${ours ? body : ""}=======${nl}${ours ? "" : body}>>>>>>> ${branch}${nl}`);
    } else {
      if (!(await putBeside(path, ours ?? theirs, ours ? "copy" : branch))) return null;
      rmSync(file, { force: true });
    }
  }
  return beside;
}

// The copy's last commit where its files hold nothing that is not in it; null otherwise.
export async function cleanHeadOf(git, copy) {
  const left = await unsavedIn(git, copy);
  return left.ok && left.paths.length === 0 ? headOf(git, copy) : null;
}

export async function headOf(git, copy) {
  const head = await git(onCopy(copy, ["rev-parse", "--verify", "-q", "HEAD"]), { cwd: copy.workDir });
  const commit = firstLine(head.out);
  return head.code === 0 && /^[0-9a-f]{40,64}$/.test(commit) ? commit : null;
}

// The folder of a project's own git hooks, where it is among the project's
// files (".husky", say): relative to its top, or null. What is in it is run
// by git in the person's folder, so its change always waits for the person.
export async function hooksFolder(git, folder) {
  const said = await git(["config", "--type=path", "--get", "core.hooksPath"], { cwd: folder });
  const path = firstLine(said.out);
  if (said.code !== 0 || path === "") return null;
  const rel = relative(folder, resolve(folder, path)).replaceAll("\\", "/");
  return rel === "" || rel.startsWith("..") || isAbsolute(rel) ? null : rel;
}

// Files that still hold both sides of a change: marked inside, or there twice.
export async function stillMarked(git, copy, paths) {
  if (!paths.length) return [];
  const run = onCopyAt(git, copy);
  const left = new Set();
  for (const some of chunks(paths)) {
    const found = await run(["--literal-pathspecs", "grep", "-l", "-z", "-E", "^(<<<<<<<|>>>>>>>) ", "HEAD", "--", ...some], { outBytes: LIST_BYTES });
    for (const hit of splitZ(found.out)) left.add(hit.replace(/^HEAD:/, ""));
  }
  const twice = paths.filter((path) => paths.includes(besideOf(path)));
  for (const some of chunks(twice)) for (const path of splitZ((await run(["--literal-pathspecs", "ls-tree", "-z", "--name-only", "HEAD", "--", ...some])).out)) left.add(path);
  return [...left];
}

// Takes a brought-in commit back out, with a new commit that reverts it: made
// beside the person's files, and moved to like any other, so that a revert
// that cannot be made leaves nothing to clean up.
export async function undoBringIn(git, { folder, commit, branch = null, before = null }) {
  const source = await readToChange(git, folder);
  if (!source.ok) return { ok: false, code: source.code, why: source.why };
  if (branch !== null && source.branch !== branch) return { ok: false, code: "other_branch", why: `Your folder is on ${source.branch} now, not ${branch}. Switch back, then undo. Nothing was changed.` };
  const within = await git(["merge-base", "--is-ancestor", commit, source.head], { cwd: folder });
  if (within.code !== 0) return { ok: false, code: "gone", why: `The commit ${commit.slice(0, 7)} is no longer on ${source.branch}. Nothing was changed.` };
  const merged = await mergeTree(git, folder, commit, source.head, `${commit}^`);
  if (!merged.ok) return { ok: false, code: "revert", why: `It could not be taken back cleanly: ${merged.files ? `${named(merged.files)} changed again since, in the same lines` : merged.why}. Nothing was changed.`, files: merged.files ?? [] };
  if (merged.tree === (await treeOf(git, folder, source.head))) {
    // Taken back already, by a press whose record was lost with the app, or by the person.
    const had = await git(["log", "-n", "1", "--format=%H", "--fixed-strings", `--grep=This reverts commit ${commit}`, `${commit}..${source.head}`], { cwd: folder });
    if (had.code === 0 && firstLine(had.out)) return { ok: true, commit: firstLine(had.out), already: true };
    return { ok: false, code: "nothing", why: `What it changed is no longer on ${source.branch}, so there is nothing to take back. Nothing was changed.` };
  }
  const subject = firstLine((await git(["log", "-1", "--format=%s", commit], { cwd: folder })).out);
  const made = await git(["-c", "commit.gpgsign=false", "commit-tree", merged.tree, "-p", source.head, "-m", `Revert "${subject}"`, "-m", `This reverts commit ${commit}.`], { cwd: folder });
  if (made.code !== 0) return { ok: false, code: "commit", why: `${why(made)}. Nothing was changed.` };
  const back = firstLine(made.out);
  const moved = await moveBranch(git, { folder, source, commit: back, before });
  return moved.ok ? { ok: true, commit: back } : moved;
}

// One file, written into the person's folder as one commit on their branch
// (a brief for the lead, H7, D290): made beside their work, with an index of
// the app's own, under their own git name, and their branch moved to it by a
// fast forward. Refused, with nothing changed, where their own uncommitted
// change is in that file. `scratch` is a new folder of the app's own for the
// file's text and the index. Resolves to { ok, commit, branch, same } or
// { ok: false, code, why }.
export async function commitFile(git, { folder, path, text, message, scratch }) {
  const source = await readToChange(git, folder);
  if (!source.ok) return { ok: false, code: source.code, why: source.why };
  const own = await git(["status", "--porcelain=v1", "-z", "--no-renames", "--untracked-files=all", "--", path], { cwd: folder });
  if (own.code !== 0) return { ok: false, code: "status", why: `Your folder could not be read: ${why(own)}. Nothing was changed.` };
  if (own.out.split("\0").filter(Boolean).length > 0) return { ok: false, code: "own_changes", why: `${path} has changes in your folder that aren\u{2019}t committed. Nothing in your folder was changed. Commit or put aside your own change, then keep the brief again.` };
  mkdirSync(scratch, { recursive: true });
  const file = join(scratch, "brief.md");
  const index = join(scratch, "index");
  writeFileSync(file, text, "utf8");
  const blob = await git(["hash-object", "-w", `--path=${path}`, "--", file], { cwd: folder });
  if (blob.code !== 0) return { ok: false, code: "write", why: `The brief could not be written: ${why(blob)}. Nothing in your folder was changed.` };
  for (const args of [["read-tree", source.head], ["update-index", "--add", "--cacheinfo", `100644,${firstLine(blob.out)},${path}`]]) {
    const done = await git(args, { cwd: folder, index });
    if (done.code !== 0) return { ok: false, code: "write", why: `The brief could not be written: ${why(done)}. Nothing in your folder was changed.` };
  }
  const tree = await git(["write-tree"], { cwd: folder, index });
  const had = await git(["rev-parse", `${source.head}^{tree}`], { cwd: folder });
  if (tree.code !== 0) return { ok: false, code: "write", why: `The brief could not be written: ${why(tree)}. Nothing in your folder was changed.` };
  if (firstLine(tree.out) === firstLine(had.out)) return { ok: true, commit: source.head, branch: source.branch, same: true };
  const made = await git(["-c", "commit.gpgsign=false", "commit-tree", firstLine(tree.out), "-p", source.head, "-m", message], { cwd: folder });
  if (made.code !== 0) return { ok: false, code: "commit", why: `${why(made)}. Nothing in your folder was changed.` };
  const commit = firstLine(made.out);
  const moved = await moveBranch(git, { folder, source, commit, again: "keep the brief again" });
  return moved.ok ? { ok: true, commit, branch: source.branch, same: false } : moved;
}

// ---- a push on the person's press (H7, D313) ------------------------------------------------
// The person's branch, sent to its own remote branch: the one git tracks for
// it, or origin's branch of the same name. Only a fast forward is sent, by
// the commit's id, with no force and no tags; git signs in with the person's
// own settings and never asks on a terminal, and this app never sees a
// sign-in. An address is shown without whatever names a user or a password.
export const shownRemote = (url) => String(url ?? "").replace(/^([a-z][a-z0-9+.-]*:\/\/)[^@/]*@/i, "$1");

const PUSH_MAX = 100;

// What a push would send now. Resolves to { ok, branch, head, remote, url,
// remoteBranch, there, commits: [{ sha, subject }], more, upToDate } or
// { ok: false, code, why }. The person's folder is only read, and the remote
// is only asked what it has (ls-remote): nothing is written anywhere.
export async function pushPlan(git, folder) {
  const source = await readFolder(git, folder);
  if (!source.ok) return { ok: false, code: "folder", why: source.why };
  const branch = source.branch;
  const config = async (key) => firstLine((await git(["config", "--get", key], { cwd: folder })).out);
  let remote = await config(`branch.${branch}.remote`);
  let remoteBranch = (await config(`branch.${branch}.merge`)).replace(/^refs\/heads\//, "");
  if (!remote || !remoteBranch) {
    const names = (await git(["remote"], { cwd: folder })).out.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
    if (names.length === 0) return { ok: false, code: "no_remote", why: "This folder has no remote to push to. Add one with your own git first." };
    if (!names.includes("origin")) return { ok: false, code: "no_upstream", why: `${branch} has no remote branch set, and no remote is named origin. Set one with your own git first.` };
    remote = "origin";
    remoteBranch = branch;
  }
  if (remote === "." || /[\s\0]/.test(remote) || /[\s\0]/.test(remoteBranch)) return { ok: false, code: "no_upstream", why: `${branch} is set to follow a branch of this same folder, not a remote. Nothing can be pushed from here.` };
  const url = shownRemote(firstLine((await git(["remote", "get-url", "--", remote], { cwd: folder })).out));
  const seen = await git(["ls-remote", "--heads", "--", remote, `refs/heads/${remoteBranch}`], { cwd: folder, timeoutMs: 90_000 });
  if (seen.code !== 0) return { ok: false, code: "unreachable", why: `${remote} could not be reached: ${why(seen)}. Where it needs a sign-in, push once from your own terminal, so that git keeps it.` };
  const there = seen.out.split(/\r?\n/).map((line) => line.trim().split(/\s+/)).find(([, ref]) => ref === `refs/heads/${remoteBranch}`)?.[0] ?? null;
  const plan = { ok: true, branch, head: source.head, remote, url, remoteBranch, there, commits: [], more: false, upToDate: there === source.head };
  if (plan.upToDate) return plan;
  if (there) {
    const known = await git(["cat-file", "-e", `${there}^{commit}`], { cwd: folder });
    const within = known.code === 0 ? await git(["merge-base", "--is-ancestor", there, source.head], { cwd: folder }) : { code: 1 };
    if (within.code !== 0) return { ok: false, code: "behind", why: `${remote} has commits on ${remoteBranch} that your ${branch} does not. Bring them in with your own git (a pull) first. Nothing was sent.` };
  }
  const range = there ? [`${there}..${source.head}`] : [source.head, "--not", `--remotes=${remote}`];
  const log = await git(["log", "--format=%H%x09%s", "-n", String(PUSH_MAX + 1), ...range, "--"], { cwd: folder });
  if (log.code !== 0) return { ok: false, code: "log", why: `${why(log)}. Nothing was sent.` };
  const commits = log.out.split(/\r?\n/).filter(Boolean).map((line) => ({ sha: line.slice(0, line.indexOf("\t")), subject: line.slice(line.indexOf("\t") + 1) }));
  plan.more = commits.length > PUSH_MAX;
  plan.commits = commits.slice(0, PUSH_MAX);
  return plan;
}

// The push of exactly what `held` showed: refused, with nothing sent, where
// the branch, its last commit or the remote's branch is not what was shown.
// Read back afterwards. Resolves to { ok, confirmed, there } or
// { ok: false, code, why, sent }: `sent` is true where git was started and
// its outcome is not known.
export async function pushNow(git, folder, held) {
  const now = await pushPlan(git, folder);
  if (!now.ok) return now;
  if (now.branch !== held.branch || now.head !== held.head || now.remote !== held.remote || now.remoteBranch !== held.remoteBranch || now.there !== held.there) return { ok: false, code: "moved_on", why: "Your branch or the remote changed since you looked. Nothing was sent; look again." };
  if (now.upToDate) return { ok: false, code: "up_to_date", why: `${now.remote} already has ${now.remoteBranch} as it is. Nothing was sent.` };
  const pushed = await git(["push", "--porcelain", "--no-follow-tags", "--", now.remote, `${now.head}:refs/heads/${now.remoteBranch}`], { cwd: folder, timeoutMs: 10 * 60_000 });
  if (pushed.timedOut || pushed.code === null) return { ok: false, code: "not_known", sent: true, why: "Git did not finish in time. Whether it reached the remote is not known: look again before you push." };
  if (pushed.code !== 0) return { ok: false, code: "refused", sent: true, why: `The remote did not take it: ${why(pushed)}.` };
  const back = await git(["ls-remote", "--heads", "--", now.remote, `refs/heads/${now.remoteBranch}`], { cwd: folder, timeoutMs: 90_000 });
  const there = back.code === 0 ? (back.out.split(/\r?\n/).map((line) => line.trim().split(/\s+/)).find(([, ref]) => ref === `refs/heads/${now.remoteBranch}`)?.[0] ?? null) : null;
  return { ok: true, confirmed: there === now.head, there };
}
