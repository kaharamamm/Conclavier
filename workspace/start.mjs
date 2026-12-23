// Conclavier's starter (H7, Conclavier upgrading itself, D300, D301).
//
//     npm start                 runs this, which starts the app and stays beside it
//
// It is what lets Conclavier change itself safely. The app asks it, by a file
// in the starter's own folder, for one of two things, and then closes:
//
//   - "try": open the version an upgrade made, from its copy, on a copy of
//     the person's workspace, then open the person's own Conclavier again.
//   - "restart": start the person's Conclavier again, into the version they
//     approved.
//
// Every start after an approved upgrade is watched: if the app does not say
// it is open within a minute, the upgrade's commit is reverted in the folder
// (a new commit, never a rewrite), the workspace is put back as it was just
// before, and the version before is started, with a note the app shows.
//
// An update from GitHub's main (H8, D333) is watched the same way. The
// starter also puts it in, while the app is closed, and its way back is the
// commit the folder was at (src/upgrade/apply.mjs).
//
// What holds:
//   - Programs are started only through src/codex/process.mjs: Electron by its
//     absolute path, git as the app runs it. No shell.
//   - The app and the starter speak only through files in the starter's
//     folder (<the workspace's folder>/starter unless --state= names another):
//     next.json and pending.json from the app, notes/*.json from the
//     starter. Neither trusts the other's file beyond its plain fields.
//   - The person's workspace is copied before an upgraded version first opens
//     it, and is put back only where that version did not start.
//   - A try never opens the person's own workspace: a copy of it, beside the
//     AIs' sign-in folders of the person's data, used while their own
//     Conclavier is closed, so that two Conclaviers never use one sign-in.

import { closeSync, copyFileSync, existsSync, linkSync, lstatSync, mkdirSync, openSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, rmdirSync, statSync, symlinkSync, unlinkSync, writeSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import { dirname, join, relative, resolve, sep } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { listProcesses, startServer } from "./src/codex/process.mjs";
import { afterMove, createGit, undoBringIn } from "./src/projects/git.mjs";
import { applyUpdate, sweepPackages, takeBackUpdate } from "./src/upgrade/apply.mjs";
import { dataHome } from "./src/shell/home.mjs";
import { sameFolder } from "./src/imports/claudecode/scan.mjs";
import { copyWorkspace, readNext, readPending, writeNote, writePending } from "./src/upgrade/files.mjs";

export { copyWorkspace };

const here = dirname(fileURLToPath(import.meta.url));
export const START_WAIT_MS = 60_000;
// The folders of the person's data that hold an AI's sign-in or its own
// settings: used in place by a try, never copied.
export const SIGN_INS = ["codex-home", "codex-chat-home", "codex-app-home", "codex-check-home", "codex-project-home", "gemini-home", "gemini"];
// Files the workspace points at (pictures, pasted files, imported chats,
// speech models): given to a try as hard links, so nothing is copied twice
// and nothing the try writes anew reaches them. The folders an AI works in
// (a chat's "work") are copied instead: an AI may change a file in place,
// and a hard link would carry that change into the person's own file.
export const SHARED = ["chats", "pasted", "imports", "voice"];
// The exit code of a Conclavier that did not start because another one holds the workspace.
export const REFUSED = 75;
const COPIED = new Set(["work"]);
// The places in the workspace file that name a folder of the person's data
// (a copy, a run's folder, a coding session's folder, an import's copy):
// in a try they are made to name the same place in the try's own folder, so
// that whatever the try writes there lands in the try.
export const DATA_PATHS = [["copies", "place"], ["runs", "folder"], ["coding_sessions", "workspace_path"], ["import_sources", "copy_path"], ["import_batches", "archive_path"]];
const stamp = (now) => new Date(now()).toISOString().replace(/[:.]/g, "-");

const workspaceDb = (dataDir) => join(dataDir, "workspace", "workspace.db");

// The copy made first, put back: written beside the file, and only then put
// in its place. Nothing is deleted: the file it replaces, with its log, is
// kept beside it as "<file>.replaced-<stamp>", and a step that fails puts
// back what it had moved.
export function putBack(dataDir, from, at = Date.now()) {
  const file = workspaceDb(dataDir);
  const next = `${file}.putback`;
  copyFileSync(from, next);
  const kept = `${file}.replaced-${stamp(() => at)}`;
  const moved = [];
  try {
    for (const end of ["", "-wal", "-shm"]) {
      if (!existsSync(`${file}${end}`)) continue;
      renameSync(`${file}${end}`, `${kept}${end}`);
      moved.push(end);
    }
    renameSync(next, file);
  } catch (error) {
    for (const end of moved.reverse()) {
      try {
        renameSync(`${kept}${end}`, `${file}${end}`);
      } catch {
        // Left where it is, named in the note.
      }
    }
    rmSync(next, { force: true });
    throw error;
  }
}

// A folder of hard links to every file of another, on the same disk; a copy where a link cannot be made.
function linkTree(from, to, copy = false) {
  mkdirSync(to, { recursive: true });
  for (const entry of readdirSync(from, { withFileTypes: true })) {
    const source = join(from, entry.name);
    const target = join(to, entry.name);
    if (entry.isSymbolicLink()) continue;
    if (entry.isDirectory()) linkTree(source, target, copy || COPIED.has(entry.name));
    else if (entry.isFile()) {
      if (copy) {
        copyFileSync(source, target);
        continue;
      }
      try {
        linkSync(source, target);
      } catch {
        copyFileSync(source, target);
      }
    }
  }
}

// The try's workspace file, made to name the try's own folder where it named
// the person's data folder.
export function moveDataPaths(file, from, to) {
  const db = new DatabaseSync(file);
  try {
    const into = `${resolve(to)}${sep}`;
    // Some places are kept as the folder really is on disk (a junction or a
    // redirected folder resolved): both spellings are moved.
    const real = (() => {
      try {
        return realpathSync.native(from);
      } catch {
        return resolve(from);
      }
    })();
    const prefixes = [...new Set([resolve(from), real].map((path) => `${path}${sep}`))];
    for (const [table, column] of DATA_PATHS) {
      const has = db.prepare(`SELECT 1 AS x FROM pragma_table_info('${table}') WHERE name = ?`).get(column);
      if (!has) continue;
      for (const prefix of prefixes) db.prepare(`UPDATE ${table} SET ${column} = ? || substr(${column}, ?) WHERE ${column} IS NOT NULL AND lower(substr(${column}, 1, ?)) = lower(?)`).run(into, prefix.length + 1, prefix.length, prefix);
    }
  } finally {
    db.close();
  }
}

// The data folder of a try: a copy of the workspace, the sign-in folders in
// place (junctions), and the workspace's files as hard links.
export function prepareTry({ dataDir, trial }) {
  if (existsSync(trial)) throw new Error("The folder for the try is already there.");
  mkdirSync(trial, { recursive: true });
  copyWorkspace(dataDir, workspaceDb(trial));
  moveDataPaths(workspaceDb(trial), dataDir, trial);
  for (const name of SIGN_INS) if (existsSync(join(dataDir, name))) symlinkSync(join(dataDir, name), join(trial, name), "junction");
  for (const name of SHARED) if (existsSync(join(dataDir, name))) linkTree(join(dataDir, name), join(trial, name));
  return trial;
}
// Takes a try's folder away: first each junction, alone, so that nothing
// behind one is ever reached; then the rest. A link it cannot take away
// leaves the whole folder in place.
export function removeTry(trial) {
  if (!existsSync(trial)) return true;
  for (const name of readdirSync(trial)) {
    const path = join(trial, name);
    if (!lstatSync(path).isSymbolicLink()) continue;
    try {
      rmdirSync(path);
    } catch {
      try {
        unlinkSync(path);
      } catch {
        return false;
      }
    }
    if (existsSync(path)) return false;
  }
  if (readdirSync(trial).some((name) => lstatSync(join(trial, name)).isSymbolicLink())) return false;
  try {
    rmSync(trial, { recursive: true, force: true, maxRetries: 5, retryDelay: 400 });
  } catch {
    return false;
  }
  return true;
}

// One starter at a time for a workspace: a second `npm start` while one
// runs would see the first one's pending upgrade, start an app that the
// first one's app refuses, and take that refusal for an upgrade that does
// not open. The lock names the starter's process; one whose process is gone
// is taken over, and so is one whose number Windows has given to another
// program since: that one began after the lock was written (D362).
export async function takeLock(state, { pid = process.pid, processes = listProcesses } = {}) {
  const file = join(state, "starter.lock");
  const mine = `${pid} ${randomUUID()}`;
  const textOf = () => {
    try {
      return readFileSync(file, "utf8");
    } catch (gone) {
      if (gone?.code === "ENOENT") return null;
      throw gone;
    }
  };
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      const fd = openSync(file, "wx");
      writeSync(fd, mine);
      closeSync(fd);
      return { ok: true, release: () => textOf() === mine && rmSync(file, { force: true }) };
    } catch (error) {
      if (error?.code !== "EEXIST") throw error;
      const found = textOf();
      const written = found === null ? null : statSync(file, { throwIfNoEntry: false })?.mtimeMs;
      if (written === null || written === undefined) continue;
      const holder = Number.parseInt(found, 10);
      // Made this moment, and its number not in it yet.
      if (!Number.isInteger(holder) && Date.now() - written < 5_000) return { ok: false, holder: null, file };
      let alive = false;
      try {
        alive = Number.isInteger(holder) && holder > 0 && process.kill(holder, 0);
      } catch (probe) {
        alive = probe?.code === "EPERM";
      }
      if (alive) {
        const began = holder === pid ? performance.timeOrigin : (await processes().catch(() => null))?.find((one) => one.pid === holder)?.created;
        if (began > written + 2_000) alive = false;
      }
      if (alive) return { ok: false, holder, file };
      // Another starter may have taken it over meanwhile: only the lock that
      // was judged goes, moved aside first and looked at once more (D362).
      if (textOf() !== found) continue;
      const aside = `${file}.${randomUUID()}`;
      try {
        renameSync(file, aside);
      } catch (error) {
        if (error?.code === "ENOENT") continue;
        throw error;
      }
      if (readFileSync(aside, "utf8") !== found) {
        try {
          linkSync(aside, file);
        } catch {
          // A third has it by now.
        }
      }
      rmSync(aside, { force: true });
    }
  }
  return { ok: false, holder: null, file };
}

// Electron's program, as the package beside `appDir` installs it.
export function electronOf(appDir) {
  const path = createRequire(join(appDir, "package.json"))("electron");
  if (typeof path !== "string" || !existsSync(path)) throw new Error("Electron is not installed there.");
  return path;
}

export function ownOrCopy(appDir, fallback) {
  try {
    return electronOf(appDir);
  } catch {
    return typeof fallback === "function" ? fallback() : fallback;
  }
}

// Why a version did not open, for the person: the error it named, not the
// list of places in the code after it; its last lines where it named none.
export function reasonOf(stderr) {
  const lines = stderr.split("\n").map((line) => line.trim()).filter(Boolean);
  const named = lines.findLast((line) => /^(?:Uncaught |\[)?(?:\w*Error|\w*Exception)\b.*: ?\S/.test(line));
  return (named ?? lines.filter((line) => !/^at /.test(line)).slice(-3).join(" ")).slice(0, 400);
}

// One start of an app: its process, and whether it said it is open.
export function launch({ command, appDir, args, startedFile, env = process.env, echo = true }) {
  rmSync(startedFile, { force: true });
  const running = startServer({
    name: "Conclavier",
    command,
    args: [appDir, ...args, `--started=${startedFile}`],
    env: { ...env },
    cwd: appDir,
    stderrBytes: 8_000,
    onData: (chunk) => echo && process.stdout.write(chunk),
  });
  return {
    running,
    started: () => existsSync(startedFile),
    // Whether it ended because another Conclavier holds the workspace (main.mjs exits with REFUSED then).
    async refused() {
      if (running.running()) return false;
      const how = await running.exited;
      return how?.code === REFUSED;
    },
    async waitStarted(ms) {
      const until = Date.now() + ms;
      for (;;) {
        if (existsSync(startedFile)) return true;
        if (!running.running() || Date.now() > until) return existsSync(startedFile);
        await new Promise((done) => setTimeout(done, 250));
      }
    },
  };
}

// The way back from an upgrade that does not start: its commit reverted,
// only where it is still the folder's last commit. Safe to run again.
export async function revertUpgrade(git, pending, mark = (more) => Object.assign(pending, more)) {
  const at = async (name) => {
    const done = await git(["rev-parse", "--verify", "-q", name], { cwd: pending.repo });
    return done.code === 0 ? done.out.trim() : null;
  };
  const head = await at("HEAD");
  // Reverted by a starter that ended before it could say so.
  if (pending.phase === "going_back" && head !== null && head !== pending.after && (await at("HEAD^")) === pending.after && (await at("HEAD^{tree}")) === (await at(`${pending.before}^{tree}`))) return { ok: true, commit: head };
  // Cut short while git moved the files: those it had written are put back
  // first. What is left is named by the revert, which refuses then.
  const branch = pending.branch ?? null;
  if (pending.phase === "going_back" && pending.back && head === pending.after) await afterMove(git, { folder: pending.repo, branch: branch ?? (await git(["symbolic-ref", "--short", "-q", "HEAD"], { cwd: pending.repo })).out.trim(), head, commit: pending.back, since: pending.backAt });
  if (head !== pending.after) return { ok: false, why: `the folder\u{2019}s last commit is no longer the upgrade (${pending.after.slice(0, 7)}), so nothing was undone` };
  mark({ phase: "going_back" });
  const done = await undoBringIn(git, { folder: pending.repo, commit: pending.after, branch, before: ({ commit }) => mark({ back: commit, backAt: Date.now() }) });
  return done.ok ? { ok: true, commit: done.commit } : { ok: false, why: `git could not revert it: ${done.why.replace(/[.\s]+$/, "")}` };
}

// The starter's loop. `launchApp` and `launchCopy` start the person's app and
// a copy's version; `git` runs git; `own` is the folder this starter is in;
// all are given by the tests.
export async function runStarter({ state, launchApp, launchCopy, git, own = null, args = [], now = Date.now, waitMs = START_WAIT_MS, log = (line) => console.error(`[starter] ${line}`) }) {
  mkdirSync(state, { recursive: true });
  let turn = 0;
  for (;;) {
    turn += 1;
    let pending = readPending(state);
    // Two folders may share one workspace: what waits is of the folder it names.
    if (pending && own && !sameFolder(pending.repo, own)) {
      if ((pending.phase || pending.opened) && existsSync(pending.repo)) {
        log(`An ${pending.kind === "update" ? "update" : "upgrade"} of the Conclavier in ${pending.repo} is not finished, and it uses this same workspace. Start that one first with npm start, so that it can finish or go back.`);
        return 1;
      }
      pending = null;
    }
    // An update's notes have names of their own; its way back is another.
    const isUpdate = pending?.kind === "update";
    const what = isUpdate ? "update" : "upgrade";
    const kindOf = (kind) => (isUpdate ? { upgraded: "updated", went_back: "update_went_back", not_undone: "update_not_undone" }[kind] : kind);
    const note = (kind, more) => writeNote(state, { kind: kindOf(kind), ...(isUpdate ? { before: pending.before } : { copyId: pending.copyId }), commit: pending.after, ...more }, now);
    // How far this got, kept before each step.
    const mark = (more) => writePending(state, Object.assign(pending, more));
    const finished = () => rmSync(join(state, "pending.json"), { force: true });
    const isIn = () => {
      renameSync(join(state, "pending.json"), join(state, `upgraded-${pending.after.slice(0, 7)}.json`));
      note("upgraded", {});
      if (isUpdate) sweepPackages(pending.repo);
    };
    const aside = (done) => done.kept && log(`A file in Conclavier's folder was neither version's, so it was copied first to ${done.kept}.`);
    // The version before, and the workspace as it was before the new version
    // first opened it. Whether it all went back; pending.json stays where it
    // did not, and the next start goes on with it.
    const goBack = async (why) => {
      mark({ why });
      const back = isUpdate ? await takeBackUpdate(git, pending, mark) : await revertUpgrade(git, pending, mark);
      aside(back);
      const revert = isUpdate ? null : (back.commit ?? null);
      if (!back.ok) {
        note("not_undone", { why: `${why}; ${back.why}`, ...(pending.opened ? { backup: pending.backup } : { notOpened: true }) });
        log(`The new version of Conclavier did not start, and ${back.why}.${pending.opened ? ` The workspace was copied first to ${pending.backup}.` : ""} The next start tries again.`);
        return false;
      }
      if (!pending.opened) {
        finished();
        note("went_back", { revert, why, workspaceAt: null, notOpened: true });
        return true;
      }
      try {
        putBack(pending.dataDir, pending.backup, now());
      } catch (error) {
        finished();
        const lost = `the workspace could not be put back (${String(error?.message ?? error).slice(0, 160)}); its copy from just before is ${pending.backup}`;
        log(`The new version of Conclavier did not start, and was undone, but ${lost}.`);
        note("went_back", { revert, why: `${why}; ${lost}`, workspaceAt: null, backup: pending.backup });
        return true;
      }
      finished();
      note("went_back", { revert, why, workspaceAt: new Date(now()).toISOString(), backup: pending.backup });
      return true;
    };
    if (pending?.phase === "going_back") {
      // An earlier start ended on the way back: it is finished first.
      if (await goBack(pending.why ?? "it did not open")) continue;
      return 1;
    }
    if (pending?.opened && pending.startedAs && existsSync(join(state, pending.startedAs))) {
      // It had opened; only the starter ended before it could say so.
      isIn();
      pending = null;
    }
    const wasOpened = pending?.opened === true;
    if (pending) {
      // Copied once, before the new version first opens it: a copy made
      // after that would be of a workspace it may have changed.
      if (!(wasOpened && pending.backup && existsSync(pending.backup))) {
        const backup = join(pending.dataDir, "workspace", "backups", `workspace-before-upgrade-${pending.after.slice(0, 7)}-${stamp(now)}.db`);
        try {
          copyWorkspace(pending.dataDir, backup);
          mark({ backup });
        } catch (error) {
          // The new version is never started on a workspace that was not
          // copied first: the upgrade is undone, and the version before opens.
          const why = `the workspace could not be copied first (${String(error?.message ?? error).slice(0, 200)}), so the new version was not opened`;
          log(why);
          if (await goBack(why)) continue;
          return 1;
        }
      }
      if (isUpdate) {
        // Put in now, with the app closed; what could not be put in is taken
        // back before the version before opens.
        log("putting the update in");
        const put = await applyUpdate(git, pending, mark);
        aside(put);
        if (!put.ok) {
          log(put.why);
          if (put.untouched) {
            finished();
            note("went_back", { why: put.why, workspaceAt: null, notOpened: true });
            continue;
          }
          if (await goBack(put.why)) continue;
          return 1;
        }
      }
    }
    const startedAs = `started-${turn}`;
    if (pending) {
      rmSync(join(state, startedAs), { force: true });
      mark({ opened: true, startedAs });
    }
    let app;
    try {
      app = launchApp({ args: [...args, `--starter=${state}`], startedFile: join(state, startedAs) });
    } catch (error) {
      // A new version whose packages are not whole cannot even be started.
      if (!pending) throw error;
      const why = String(error?.message ?? error);
      app = { refused: async () => false, waitStarted: async () => false, running: { exited: Promise.resolve({ code: 1 }), stderr: () => why, end: async () => ({ ended: true }) } };
    }
    if (pending) {
      const open = await app.waitStarted(waitMs);
      // Another Conclavier already holds this workspace (one opened without
      // the starter): the new version did not get to start, so nothing is
      // undone; the starter stops and waits for the next start.
      if (!open && (await app.refused?.())) {
        // It never opened the workspace, which the other one may change
        // before the next start: that start copies it anew.
        mark({ opened: wasOpened });
        log(`Conclavier is already open, outside its starter. Close it, then start Conclavier again with npm start: the ${what} waits for that start.`);
        return 1;
      }
      if (open) isIn();
      else {
        const why = reasonOf(app.running.stderr()) || `it did not open within ${Math.round(waitMs / 1000)} seconds`;
        const ended = await app.running.end(2_000);
        // Nothing is undone under a version that may still hold the workspace.
        if (ended?.ended === false) {
          // pending.json stays: the next start is watched again.
          note("not_undone", { why: `${why}; the new version could not be closed, so nothing was undone`, backup: pending.backup });
          log(`The new version of Conclavier did not start and could not be closed, so nothing was undone. The workspace was copied first to ${pending.backup}.`);
          return 1;
        }
        if (await goBack(why)) continue;
        return 1;
      }
    }
    const how = await app.running.exited;
    const next = readNext(state);
    if (!next) return how.code ?? 0;
    if (next.kind === "restart") continue;
    // A try: the version of the copy, on a copy of the workspace.
    const trial = join(next.dataDir, "trial", stamp(now));
    let tried = { kind: "tried", copyId: next.copyId, ok: false, why: "" };
    try {
      prepareTry({ dataDir: next.dataDir, trial });
      const copyApp = launchCopy({ appDir: join(next.work, "workspace"), args: [`--data-dir=${trial}`, "--trial"], startedFile: join(state, `started-try-${turn}`) });
      const opened = await copyApp.waitStarted(waitMs);
      if (!opened) {
        tried.why = reasonOf(copyApp.running.stderr()) || `it did not open within ${Math.round(waitMs / 1000)} seconds`;
        const ended = await copyApp.running.end(2_000);
        // Two Conclaviers never use one sign-in: the person's opens only once the try's has ended.
        if (ended?.ended === false) {
          tried.why = `${tried.why}; the try could not be closed`;
          writeNote(state, tried, now);
          log("The try could not be closed, so your Conclavier was not opened again: close the try's window, then start Conclavier again.");
          return 1;
        }
      } else {
        await copyApp.running.exited;
        tried = { ...tried, ok: true };
      }
    } catch (error) {
      tried.why = String(error?.message ?? error).slice(0, 400);
    }
    if (!removeTry(trial)) log(`the folder of the try could not all be taken away: ${trial}`);
    writeNote(state, tried, now);
  }
}

// Run by `npm start`.
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const given = process.argv.slice(2);
  const stateArg = given.find((arg) => arg.startsWith("--state="));
  // The starter's folder is in the workspace's own folder: %APPDATA%\Conclavier,
  // or the one --data-dir names.
  const dataArg = given.find((arg) => arg.startsWith("--data-dir="));
  const dataDir = dataArg ? resolve(dataArg.slice("--data-dir=".length)) : dataHome(process.env.APPDATA ?? join(homedir(), "AppData", "Roaming"));
  const state = stateArg ? resolve(stateArg.slice("--state=".length)) : join(dataDir, "starter");
  const args = given.filter((arg) => !arg.startsWith("--state="));
  const env = { ...process.env };
  mkdirSync(state, { recursive: true });
  const lock = await takeLock(state);
  if (!lock.ok) {
    console.error(`[starter] Conclavier is already open${lock.holder ? ` (its starter is process ${lock.holder})` : ""}. Use that window. If it is not open, delete ${lock.file} and start it again.`);
    process.exit(0);
  }
  process.on("exit", () => lock.release());
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP", "SIGBREAK"]) process.on(signal, () => process.exit(130));
  runStarter({
    state,
    args,
    own: dirname(here),
    git: createGit().git,
    // Electron is looked for only now: a start that was cut short may have
    // left the packages to be put in place first.
    // The app is told where Node is: an update's packages are fetched with its npm.
    launchApp: ({ args: appArgs, startedFile }) => launch({ command: electronOf(here), appDir: here, args: [...appArgs, `--node=${process.execPath}`], startedFile, env }),
    // The copy's own Electron where its get-ready line installed one; this one's otherwise.
    launchCopy: ({ appDir, args: copyArgs, startedFile }) => launch({ command: ownOrCopy(appDir, () => electronOf(here)), appDir, args: copyArgs, startedFile, env }),
  }).then(
    (code) => process.exit(code),
    (error) => {
      console.error(`[starter] ${error?.stack ?? error}`);
      process.exit(1);
    },
  );
}
