// Conclavier upgrading itself (H7, D300, D301): Conclavier's own folder as a
// project; Try it, which the starter opens on a copy of the person's
// workspace beside their AIs' sign-in folders; Approve, only after a try;
// Restart, watched by the starter, which reverts an upgrade that does not
// open and puts the workspace back; Undo; the lead's suggestion, which the
// person starts; and the approved words the AIs are told.
//
// Real git and real files in throwaway folders; the starter's programs are
// stand-ins of this file, and the AIs the scripted stand-ins of the tests.
// Nothing reaches a provider, and no Electron is started.

import assert from "node:assert/strict";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { REFUSED, moveDataPaths, prepareTry, removeTry, revertUpgrade, runStarter, takeLock } from "../start.mjs";
import { LEFT_OUT_FILES, LEFT_OUT_TESTS, sandboxArguments } from "./sandbox.mjs";
import { CHANGES_LABEL, UPGRADE_INSTRUCTIONS } from "../src/manage/kinds.mjs";
import { SELF_LINES, SELF_PROTECTED, createCopies } from "../src/projects/copies.mjs";
import { createGit, findGit, saveStep } from "../src/projects/git.mjs";
import { projectText, stepRequestText, UPGRADE_RUN_TEXT } from "../src/runs/plan.mjs";
import { createServiceBook } from "../src/services/book.mjs";
import { ACTIONS } from "../src/shell/actions.mjs";
import { hasPending, lastBackup, readNext, readNotes, readPending, writeNext, writeNote, writePending } from "../src/upgrade/files.mjs";
import { createUpgrade } from "../src/upgrade/upgrade.mjs";
import { eventually } from "./support/codex.mjs";
import { withWorkspace } from "./support/helpers.mjs";
import { hostFor, scriptedAdapter, ticks } from "./support/scripted-adapter.mjs";

const skip = findGit() ? false : "git is not installed here";
const { git } = createGit();
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const line = (value) => JSON.stringify(value);
const SHA = "a".repeat(40);

async function sh(cwd, ...args) {
  const done = await git(args, { cwd });
  assert.equal(done.code, 0, `git ${args.join(" ")}: ${done.err}`);
  return done.out.trim();
}

// A stand-in of Conclavier's repository.
async function selfRepo(base) {
  const folder = join(base, "person", "Conclavier");
  mkdirSync(join(folder, "workspace", "src"), { recursive: true });
  await sh(folder, "init", "--quiet", "-b", "main");
  await sh(folder, "config", "user.name", "Person");
  await sh(folder, "config", "user.email", "person@example.invalid");
  writeFileSync(join(folder, "README.md"), "Conclavier.\n");
  writeFileSync(join(folder, "workspace", "src", "app.mjs"), "export const v = 1;\n");
  await sh(folder, "add", ".");
  await sh(folder, "commit", "--quiet", "-m", "first");
  return folder;
}

// A workspace file of the plain kind the starter copies.
function plainWorkspace(dataDir, value) {
  mkdirSync(join(dataDir, "workspace"), { recursive: true });
  const db = new DatabaseSync(join(dataDir, "workspace", "workspace.db"));
  db.exec("CREATE TABLE IF NOT EXISTS t (v INTEGER)");
  db.exec("CREATE TABLE IF NOT EXISTS copies (id TEXT, place TEXT)");
  db.exec("CREATE TABLE IF NOT EXISTS runs (id TEXT, folder TEXT)");
  db.exec("DELETE FROM t");
  db.prepare("INSERT INTO t (v) VALUES (?)").run(value);
  db.close();
}
function valueOf(dataDir) {
  const db = new DatabaseSync(join(dataDir, "workspace", "workspace.db"));
  try {
    return db.prepare("SELECT v FROM t").get().v;
  } finally {
    db.close();
  }
}

// A stand-in for one start of an app: `plan(n, given)` says what that start does.
function launcher(plan) {
  const calls = [];
  const launch = (given) => {
    const n = calls.length;
    calls.push(given);
    rmSync(given.startedFile, { force: true });
    const what = plan(n, given) ?? {};
    let ended = false;
    let finish;
    const exited = new Promise((done) => {
      finish = (code) => {
        if (ended) return;
        ended = true;
        done({ code, signal: null });
      };
    });
    (async () => {
      await what.run?.(given);
      if (what.started) writeFileSync(given.startedFile, "open");
      if (!what.hang) finish(what.code ?? 0);
    })();
    return {
      refused: async () => (ended ? (await exited).code === REFUSED : false),
      running: { exited, stderr: () => what.stderr ?? "", end: async () => (what.endFails ? { ended: false } : (finish(null), { ended: true })), running: () => !ended },
      async waitStarted(ms) {
        const until = Date.now() + ms;
        while (Date.now() < until) {
          if (existsSync(given.startedFile)) return true;
          if (ended) return existsSync(given.startedFile);
          await sleep(5);
        }
        return existsSync(given.startedFile);
      },
    };
  };
  return { launch, calls };
}

// ---- the files between the app and its starter ------------------------------------------------

test("the app and its starter read each other's files strictly, and next.json only once", () => {
  const state = mkdtempSync(join(tmpdir(), "hermesona-starter-files-"));
  try {
    writeNext(state, { kind: "try", work: "C:\\w", dataDir: "C:\\d", copyId: "cpy_AAAAAAAAAAAA", extra: "ignored" });
    assert.deepEqual(readNext(state), { kind: "try", work: "C:\\w", dataDir: "C:\\d", copyId: "cpy_AAAAAAAAAAAA" });
    assert.equal(readNext(state), null, "read once: it is taken away as it is read");
    writeNext(state, { kind: "run", command: "x" });
    assert.equal(readNext(state), null, "a kind it does not know is nothing");
    writePending(state, { repo: "C:\\r", dataDir: "C:\\d", before: SHA, after: "not a commit", copyId: "c" });
    assert.equal(readPending(state), null, "a commit that is not one is nothing to revert");
    writePending(state, { repo: "C:\\r", dataDir: "C:\\d", before: SHA, after: "b".repeat(40), copyId: "c", title: "t" });
    assert.equal(readPending(state).after, "b".repeat(40));
    writeNote(state, { kind: "tried", copyId: "c", ok: true });
    writeNote(state, { kind: "rm -rf", copyId: "c" });
    writeFileSync(join(state, "notes", "x.json"), "not json");
    assert.deepEqual(readNotes(state).map((note) => [note.kind, note.ok]), [["tried", true]], "only the kinds it knows, read strictly");
  } finally {
    rmSync(state, { recursive: true, force: true });
  }
});

// ---- the starter -------------------------------------------------------------------------------

test("a try opens the copy's version on a copy of the workspace, beside the sign-in folders, and the person's Conclavier again after", async () => {
  const base = mkdtempSync(join(tmpdir(), "hermesona-starter-try-"));
  try {
    const state = join(base, "starter");
    const dataDir = join(base, "data");
    plainWorkspace(dataDir, 1);
    mkdirSync(join(dataDir, "codex-home"), { recursive: true });
    writeFileSync(join(dataDir, "codex-home", "config.toml"), "kept\n");
    mkdirSync(join(dataDir, "chats", "c1", "pictures"), { recursive: true });
    writeFileSync(join(dataDir, "chats", "c1", "pictures", "a.png"), "picture");
    mkdirSync(join(dataDir, "chats", "c1", "work"), { recursive: true });
    writeFileSync(join(dataDir, "chats", "c1", "work", "notes.md"), "mine\n");
    const named = new DatabaseSync(join(dataDir, "workspace", "workspace.db"));
    named.prepare("INSERT INTO copies (id, place) VALUES ('c', ?), ('o', ?)").run(join(dataDir, "copies", "run_x"), "D:\\elsewhere\\x");
    named.close();
    let seen = null;
    const app = launcher((n) => (n === 0 ? { started: true, run: () => writeNext(state, { kind: "try", work: join(base, "copy", "work"), dataDir, copyId: "cpy_AAAAAAAAAAAA" }) } : { started: true }));
    const copy = launcher(() => ({
      started: true,
      run: ({ appDir, args }) => {
        const trial = args.find((arg) => arg.startsWith("--data-dir=")).slice("--data-dir=".length);
        seen = {
          appDir,
          trialFlag: args.includes("--trial"),
          starterFlag: args.some((arg) => arg.startsWith("--starter=")),
          inData: trial.startsWith(join(dataDir, "trial")),
          value: valueOf(trial),
          signIn: lstatSync(join(trial, "codex-home")).isSymbolicLink() && readFileSync(join(trial, "codex-home", "config.toml"), "utf8"),
          picture: readFileSync(join(trial, "chats", "c1", "pictures", "a.png"), "utf8"),
        };
        const places = new DatabaseSync(join(trial, "workspace", "workspace.db"));
        seen.places = places.prepare("SELECT place FROM copies ORDER BY id").all().map((row) => row.place);
        places.close();
        // What the try does stays in the try: a new file, and a file an AI changes in place.
        writeFileSync(join(trial, "chats", "c1", "pictures", "new.png"), "made in the try");
        writeFileSync(join(trial, "chats", "c1", "work", "notes.md"), "changed in the try\n");
        plainWorkspace(trial, 99);
      },
    }));
    const code = await runStarter({ state, launchApp: app.launch, launchCopy: copy.launch, git, waitMs: 2_000, log: () => {} });
    assert.equal(code, 0);
    assert.equal(app.calls.length, 2, "the person's Conclavier, then again after the try");
    assert.ok(app.calls.every((call) => call.args.includes(`--starter=${state}`)));
    const trialOf = seen.places[0].slice(0, seen.places[0].length - join("copies", "run_x").length - 1);
    delete seen.places;
    assert.deepEqual(seen, { appDir: join(base, "copy", "work", "workspace"), trialFlag: true, starterFlag: false, inData: true, value: 1, signIn: "kept\n", picture: "picture" });
    assert.ok(trialOf.startsWith(join(dataDir, "trial")), "a copy's place names the try's folder, not the person's");
    assert.equal(readFileSync(join(dataDir, "chats", "c1", "work", "notes.md"), "utf8"), "mine\n", "a file an AI changed in place in the try is the person's own still");
    assert.equal(valueOf(dataDir), 1, "the person's workspace is untouched");
    assert.equal(readFileSync(join(dataDir, "codex-home", "config.toml"), "utf8"), "kept\n", "the sign-in folder is still there after the try is taken away");
    assert.ok(!existsSync(join(dataDir, "chats", "c1", "pictures", "new.png")), "a file made in the try does not reach the person's");
    assert.deepEqual(readdirSync(join(dataDir, "trial")), [], "the try's folder is taken away");
    assert.deepEqual(readNotes(state).map((note) => [note.kind, note.copyId, note.ok]), [["tried", "cpy_AAAAAAAAAAAA", true]]);
    const kept = new DatabaseSync(join(dataDir, "workspace", "workspace.db"));
    assert.deepEqual(kept.prepare("SELECT place FROM copies ORDER BY id").all().map((row) => row.place), [join(dataDir, "copies", "run_x"), "D:\\elsewhere\\x"], "the person's own file still names their own copies");
    kept.close();
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test("a try that does not open is noted with why, and the person's Conclavier opens again", async () => {
  const base = mkdtempSync(join(tmpdir(), "hermesona-starter-tryfail-"));
  try {
    const state = join(base, "starter");
    const dataDir = join(base, "data");
    plainWorkspace(dataDir, 1);
    const app = launcher((n) => (n === 0 ? { started: true, run: () => writeNext(state, { kind: "try", work: join(base, "w"), dataDir, copyId: "cpy_BBBBBBBBBBBB" }) } : { started: true }));
    const copy = launcher(() => ({ code: 1, stderr: "line one\nno such column: diff_json" }));
    assert.equal(await runStarter({ state, launchApp: app.launch, launchCopy: copy.launch, git, waitMs: 2_000, log: () => {} }), 0);
    assert.equal(app.calls.length, 2);
    const [note] = readNotes(state);
    assert.deepEqual([note.kind, note.ok], ["tried", false]);
    assert.match(note.why, /no such column: diff_json/);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test("a junction is taken away alone, never what it leads to; a try's folder that cannot be is left", () => {
  const base = mkdtempSync(join(tmpdir(), "hermesona-starter-links-"));
  try {
    const dataDir = join(base, "data");
    plainWorkspace(dataDir, 3);
    mkdirSync(join(dataDir, "gemini-home"), { recursive: true });
    writeFileSync(join(dataDir, "gemini-home", "settings.json"), "{}");
    const trial = join(dataDir, "trial", "one");
    prepareTry({ dataDir, trial });
    assert.throws(() => prepareTry({ dataDir, trial }), /already there/);
    assert.equal(removeTry(trial), true);
    assert.ok(!existsSync(trial));
    assert.equal(readFileSync(join(dataDir, "gemini-home", "settings.json"), "utf8"), "{}");
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test("one starter at a time: a second one while the first lives is refused; one whose process is gone, or whose number another program has now, is taken over", async () => {
  const state = mkdtempSync(join(tmpdir(), "hermesona-starter-lock-"));
  try {
    const first = await takeLock(state);
    assert.equal(first.ok, true);
    assert.deepEqual(await takeLock(state), { ok: false, holder: process.pid, file: join(state, "starter.lock") }, "this process lives");
    first.release();
    writeFileSync(join(state, "starter.lock"), "999999999");
    const taken = await takeLock(state);
    assert.equal(taken.ok, true, "a gone process's lock is taken over");
    taken.release();
    // The number of a living process that is no starter: it began after the lock was written (D362).
    writeFileSync(join(state, "starter.lock"), String(process.ppid));
    const began = (more) => async () => [{ pid: process.ppid, ppid: 1, created: Date.now() + more }];
    assert.equal((await takeLock(state, { processes: began(-60_000) })).ok, false, "one that was there before is the starter");
    assert.equal((await takeLock(state, { processes: async () => null })).ok, false, "not known: refused, as before");
    const over = await takeLock(state, { processes: began(60_000) });
    assert.equal(over.ok, true, "another program's process holds nothing");
    over.release();
  } finally {
    rmSync(state, { recursive: true, force: true });
  }
});

test("two starters that find the same old lock: one takes it, and neither takes away the other's (D362)", async () => {
  const state = mkdtempSync(join(tmpdir(), "hermesona-starter-two-"));
  const file = join(state, "starter.lock");
  try {
    // The number of a living process that is no starter.
    writeFileSync(file, String(process.ppid));
    const list = [{ pid: process.ppid, ppid: 1, created: Date.now() + 60_000 }];
    let go;
    const waiting = new Promise((done) => (go = done));
    const slow = takeLock(state, { processes: () => waiting.then(() => list) });
    const first = await takeLock(state, { processes: async () => list });
    assert.equal(first.ok, true);
    const held = readFileSync(file, "utf8");
    go();
    const second = await slow;
    assert.deepEqual([second.ok, second.holder], [false, process.pid]);
    assert.equal(readFileSync(file, "utf8"), held, "the first one's lock is as it was");
    // A lock that is another's by now is not the first one's to take away.
    writeFileSync(file, `${process.ppid} another`);
    first.release();
    assert.equal(readFileSync(file, "utf8"), `${process.ppid} another`);
    // One that is only being written has no number in it yet.
    writeFileSync(file, "");
    assert.equal((await takeLock(state)).ok, false);
    assert.deepEqual(readdirSync(state), ["starter.lock"]);
  } finally {
    rmSync(state, { recursive: true, force: true });
  }
});

test("the way back is made only on the branch the upgrade was approved on, and one cut short goes on from what is on record (D362)", { skip }, async () => {
  const base = mkdtempSync(join(tmpdir(), "hermesona-way-back-branch-"));
  try {
    const repo = await selfRepo(base);
    const state = join(base, "starter");
    const before = await sh(repo, "rev-parse", "HEAD");
    writeFileSync(join(repo, "workspace", "src", "app.mjs"), "export const v = 2;\n");
    writeFileSync(join(repo, "added.txt"), "added\n");
    await sh(repo, "add", ".");
    await sh(repo, "commit", "--quiet", "-m", "upgrade");
    const after = await sh(repo, "rev-parse", "HEAD");
    writePending(state, { repo, dataDir: join(base, "data"), before, after, copyId: "cpy_GGGGGGGGGGGG", title: "t", branch: "main" });
    const mark = (pending) => (more) => writePending(state, Object.assign(pending, more));
    // As the starter reads it at each start, from its file.
    const back = (run = git) => {
      const pending = readPending(state);
      return revertUpgrade(run, pending, mark(pending));
    };
    await sh(repo, "checkout", "--quiet", "-b", "other");
    const said = await back();
    assert.equal(said.ok, false);
    assert.match(said.why, /on other now, not main/);
    assert.deepEqual([await sh(repo, "rev-parse", "other"), await sh(repo, "rev-parse", "main")], [after, after]);
    await sh(repo, "checkout", "--quiet", "main");

    // Git wrote the files and its list of them, and the starter ended before the branch moved.
    const lock = join(repo, ".git", "refs", "heads", "main.lock");
    await assert.rejects(back(async (args, options) => {
      if (!args.includes("--ff-only")) return git(args, options);
      writeFileSync(lock, "");
      await git(args, options);
      rmSync(lock);
      throw new Error("the starter ended");
    }), /the starter ended/);
    assert.equal(await sh(repo, "status", "--porcelain"), "D  added.txt\nM  workspace/src/app.mjs");
    const done = await back();
    assert.equal(done.ok, true, done.why);
    assert.equal(await sh(repo, "rev-parse", "main^{tree}"), await sh(repo, "rev-parse", `${before}^{tree}`));
    assert.equal(await sh(repo, "status", "--porcelain"), "");
  } finally {
    rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
});

test("the way back leaves a cherry-pick of the person's own alone, and is made once theirs is done (D362)", { skip }, async () => {
  const base = mkdtempSync(join(tmpdir(), "hermesona-way-back-"));
  try {
    const repo = await selfRepo(base);
    const before = await sh(repo, "rev-parse", "HEAD");
    await sh(repo, "checkout", "--quiet", "-b", "aside");
    writeFileSync(join(repo, "mine.txt"), "aside\n");
    await sh(repo, "add", ".");
    await sh(repo, "commit", "--quiet", "-m", "aside");
    const aside = await sh(repo, "rev-parse", "HEAD");
    await sh(repo, "checkout", "--quiet", "main");
    writeFileSync(join(repo, "mine.txt"), "main\n");
    writeFileSync(join(repo, "added.txt"), "added\n");
    await sh(repo, "add", ".");
    await sh(repo, "commit", "--quiet", "-m", "upgrade");
    const after = await sh(repo, "rev-parse", "HEAD");
    assert.notEqual((await git(["cherry-pick", aside], { cwd: repo })).code, 0, "theirs stops at a conflict");
    const pending = { repo, before, after };
    const said = await revertUpgrade(git, pending);
    assert.equal(said.ok, false);
    assert.match(said.why, /cherry-pick/);
    assert.equal(await sh(repo, "rev-parse", "HEAD"), after);
    assert.equal(await sh(repo, "rev-parse", "CHERRY_PICK_HEAD"), aside, "theirs goes on");
    await sh(repo, "cherry-pick", "--abort");
    const back = await revertUpgrade(git, pending);
    assert.equal(back.ok, true, back.why);
    assert.equal(await sh(repo, "rev-parse", "HEAD^{tree}"), await sh(repo, "rev-parse", `${before}^{tree}`));
    assert.equal(existsSync(join(repo, "added.txt")), false);
    assert.deepEqual(await revertUpgrade(git, { ...pending }), { ok: true, commit: back.commit }, "not reverted twice");
  } finally {
    rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
});

test("a watched restart whose workspace cannot be copied first never opens the new version: it is undone, and the version before opens", { skip }, async () => {
  const base = mkdtempSync(join(tmpdir(), "hermesona-starter-nobackup-"));
  try {
    const repo = await selfRepo(base);
    const before = await sh(repo, "rev-parse", "HEAD");
    writeFileSync(join(repo, "workspace", "src", "app.mjs"), "export const v = 2;\n");
    await sh(repo, "commit", "--quiet", "-am", "The upgrade");
    const after = await sh(repo, "rev-parse", "HEAD");
    const state = join(base, "starter");
    const dataDir = join(base, "data");
    plainWorkspace(dataDir, 1);
    writeFileSync(join(dataDir, "workspace", "backups"), "a file where the folder of copies goes");
    writePending(state, { repo, dataDir, before, after, copyId: "cpy_DDDDDDDDDDDD", title: "t" });
    const app = launcher(() => ({ started: true }));
    assert.equal(await runStarter({ state, launchApp: app.launch, launchCopy: null, git, waitMs: 2_000, log: () => {} }), 0);
    assert.equal(app.calls.length, 1, "only the version before was started");
    assert.equal(await sh(repo, "rev-parse", "HEAD~1"), after);
    const [note] = readNotes(state);
    assert.deepEqual([note.kind, note.workspaceAt, note.notOpened], ["went_back", null, true]);
    assert.match(note.why, /could not be copied first/);
    assert.equal(hasPending(state), false);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test("a new version that does not open and cannot be closed: nothing is undone under it, and the starter stops and says where the copy is", { skip }, async () => {
  const base = mkdtempSync(join(tmpdir(), "hermesona-starter-noend-"));
  try {
    const repo = await selfRepo(base);
    const before = await sh(repo, "rev-parse", "HEAD");
    writeFileSync(join(repo, "workspace", "src", "app.mjs"), "export const v = 2;\n");
    await sh(repo, "commit", "--quiet", "-am", "The upgrade");
    const after = await sh(repo, "rev-parse", "HEAD");
    const state = join(base, "starter");
    const dataDir = join(base, "data");
    plainWorkspace(dataDir, 1);
    writePending(state, { repo, dataDir, before, after, copyId: "cpy_EEEEEEEEEEEE", title: "t" });
    const stuck = launcher(() => ({ hang: true, endFails: true }));
    assert.equal(await runStarter({ state, launchApp: stuck.launch, launchCopy: null, git, waitMs: 200, log: () => {} }), 1);
    assert.equal(await sh(repo, "rev-parse", "HEAD"), after, "nothing undone");
    assert.equal(valueOf(dataDir), 1);
    const [note] = readNotes(state);
    assert.equal(note.kind, "not_undone");
    assert.match(note.why, /could not be closed/);
    assert.match(note.backup, /workspace-before-upgrade-/);
    assert.equal(hasPending(state), true, "the next start is watched again, never a start of the new version unwatched");
    assert.equal(lastBackup(state), note.backup, "named where the workspace does not open");
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test("a watched start refused because another Conclavier holds the workspace undoes nothing, and waits for the next start", { skip }, async () => {
  const base = mkdtempSync(join(tmpdir(), "hermesona-starter-refused-"));
  try {
    const repo = await selfRepo(base);
    const before = await sh(repo, "rev-parse", "HEAD");
    writeFileSync(join(repo, "workspace", "src", "app.mjs"), "export const v = 2;\n");
    await sh(repo, "commit", "--quiet", "-am", "The upgrade");
    const after = await sh(repo, "rev-parse", "HEAD");
    const state = join(base, "starter");
    const dataDir = join(base, "data");
    plainWorkspace(dataDir, 1);
    writePending(state, { repo, dataDir, before, after, copyId: "cpy_FFFFFFFFFFFF", title: "t" });
    const refused = launcher(() => ({ code: REFUSED }));
    assert.equal(await runStarter({ state, launchApp: refused.launch, launchCopy: null, git, waitMs: 2_000, log: () => {} }), 1);
    assert.equal(await sh(repo, "rev-parse", "HEAD"), after, "nothing undone");
    assert.equal(hasPending(state), true);
    assert.deepEqual(readNotes(state), []);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test("a try's workspace names the try's folder where the person's named their data folder, also as it really is on disk", () => {
  const base = mkdtempSync(join(tmpdir(), "hermesona-starter-paths-"));
  try {
    const real = join(base, "real-data");
    mkdirSync(real);
    const through = join(base, "data-through-a-junction");
    symlinkSync(real, through, "junction");
    const file = join(base, "w.db");
    const db = new DatabaseSync(file);
    db.exec("CREATE TABLE copies (id TEXT, place TEXT); CREATE TABLE runs (id TEXT, folder TEXT)");
    db.prepare("INSERT INTO copies VALUES ('a', ?)").run(join(through, "copies", "run_a"));
    db.prepare("INSERT INTO runs VALUES ('r', ?)").run(join(real, "runs", "run_r"));
    db.prepare("INSERT INTO runs VALUES ('o', ?)").run(join(base, "elsewhere", "run_o"));
    db.close();
    const trial = join(through, "trial", "t");
    moveDataPaths(file, through, trial);
    const read = new DatabaseSync(file);
    assert.equal(read.prepare("SELECT place FROM copies").get().place, join(trial, "copies", "run_a"));
    assert.deepEqual(read.prepare("SELECT folder FROM runs ORDER BY id").all().map((row) => row.folder), [join(base, "elsewhere", "run_o"), join(trial, "runs", "run_r")]);
    read.close();
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test("a watched restart: an upgrade that opens is kept; one that does not is reverted, the workspace put back, the version before opened", { skip }, async () => {
  const base = mkdtempSync(join(tmpdir(), "hermesona-starter-watch-"));
  try {
    const repo = await selfRepo(base);
    const before = await sh(repo, "rev-parse", "HEAD");
    writeFileSync(join(repo, "workspace", "src", "app.mjs"), "export const v = 2;\n");
    await sh(repo, "commit", "--quiet", "-am", "The upgrade");
    const after = await sh(repo, "rev-parse", "HEAD");
    const state = join(base, "starter");
    const dataDir = join(base, "data");
    plainWorkspace(dataDir, 1);

    // It opens: kept, noted, no longer watched.
    writePending(state, { repo, dataDir, before, after, copyId: "cpy_CCCCCCCCCCCC", title: "The upgrade" });
    const opens = launcher(() => ({ started: true }));
    assert.equal(await runStarter({ state, launchApp: opens.launch, launchCopy: null, git, waitMs: 2_000, log: () => {} }), 0);
    assert.equal(await sh(repo, "rev-parse", "HEAD"), after);
    assert.equal(readPending(state), null);
    assert.deepEqual(readNotes(state).map((note) => note.kind), ["upgraded"]);
    assert.ok(readdirSync(join(dataDir, "workspace", "backups")).some((name) => name.startsWith("workspace-before-upgrade-")), "the workspace is copied before the upgraded version opens it");
    for (const note of readNotes(state)) rmSync(note.file);

    // It does not open: it changed the workspace on its way down; all of it goes back.
    writePending(state, { repo, dataDir, before, after, copyId: "cpy_CCCCCCCCCCCC", title: "The upgrade" });
    const fails = launcher((n) => (n === 0 ? { code: 1, stderr: "no such column: diff_json", run: () => plainWorkspace(dataDir, 2) } : { started: true }));
    assert.equal(await runStarter({ state, launchApp: fails.launch, launchCopy: null, git, waitMs: 2_000, log: () => {} }), 0);
    assert.equal(fails.calls.length, 2, "the version before is started");
    const head = await sh(repo, "rev-parse", "HEAD");
    assert.notEqual(head, after);
    assert.equal(await sh(repo, "rev-parse", "HEAD~1"), after, "a revert on top: nothing is rewritten");
    assert.equal(readFileSync(join(repo, "workspace", "src", "app.mjs"), "utf8").replace(/\r\n/g, "\n"), "export const v = 1;\n");
    assert.equal(valueOf(dataDir), 1, "the workspace is put back as it was just before");
    assert.ok(readdirSync(join(dataDir, "workspace")).some((name) => name.startsWith("workspace.db.replaced-")), "nothing is deleted: the file it replaced is kept beside it");
    const [note] = readNotes(state);
    assert.deepEqual([note.kind, note.commit, note.revert], ["went_back", after, head]);
    assert.match(note.why, /no such column/);
    assert.equal(readPending(state), null);
    for (const one of readNotes(state)) rmSync(one.file);

    // The folder moved on since: nothing is undone there, the loop stops, and says so.
    writePending(state, { repo, dataDir, before, after, copyId: "cpy_CCCCCCCCCCCC", title: "The upgrade" });
    const stuck = launcher(() => ({ hang: true }));
    assert.equal(await runStarter({ state, launchApp: stuck.launch, launchCopy: null, git, waitMs: 200, log: () => {} }), 1);
    assert.equal(await sh(repo, "rev-parse", "HEAD"), head, "nothing is undone where the upgrade is no longer the last commit");
    assert.deepEqual(readNotes(state).map((one) => one.kind), ["not_undone"]);
    assert.equal(hasPending(state), true, "watched again at the next start");
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

// ---- Conclavier's own project ---------------------------------------------------------------------

const passes = { run: async () => ({ state: "passed", exitCode: 0, output: "", summary: "2 of 2 passed" }) };
const ready = async () => ({ ok: true, code: 0, output: "" });

async function selfSetup(workspace, { trial = false, state = null, quit = () => {} } = {}) {
  const repo = await selfRepo(workspace.dir);
  const opened = workspace.open();
  const { db, service } = opened;
  const copies = createCopies({ db, records: service.records, git, root: join(workspace.dir, "data", "copies"), forbidden: [repo], checker: passes, ready, self: repo, trial });
  service.useCopies(copies);
  const projectId = service.createProject({ name: "Conclavier" }).id;
  const dataDir = join(workspace.dir, "data");
  const upgrade = createUpgrade({ db, records: service.records, copies, state, dataDir, trial, git, quit });
  service.useUpgrade(upgrade);
  // A finished run in the project, with changes in its copy and its check passed.
  const madeRun = async (title = "Give the AIs the run's diff") => {
    const conversationId = service.createConversation({ projectId, title, mode: "orchestra" }).id;
    const runId = `run_${Math.random().toString(36).slice(2, 14).padEnd(12, "x")}`;
    service.records.tx(() => service.records.insert("runs", { id: runId, conversation_id: conversationId, mode: "orchestra", title, status: "completed", origin: "local", created_at: service.records.iso() }));
    const copy = await copies.make({ run: { id: runId }, conversation: service.records.byId("conversations", conversationId) });
    assert.equal(copy.state, "ready", copy.failure ?? "");
    const work = copies.workOf(copy);
    writeFileSync(join(work, "workspace", "src", "app.mjs"), "export const v = 2;\n");
    writeFileSync(join(work, "workspace", "start.mjs"), "// the starter\n");
    assert.equal((await saveStep(git, copies.handle(copy), "Step 1")).ok, true);
    await copies.settle({ runId });
    await copies.check({ runId });
    return { runId, conversationId, copy: () => db.get("SELECT * FROM copies WHERE run_id = ?", runId) };
  };
  return { ...opened, repo, copies, upgrade, projectId, dataDir, madeRun };
}

test("Conclavier's own folder links as a project, with its lines and safety files filled in, and comes in only by Approve", { skip }, () =>
  withWorkspace("h7-self-link", async (workspace) => {
    const { db, service, repo, copies, projectId, madeRun } = await selfSetup(workspace);
    // Inside the app's own folder, or around it: refused as before.
    const other = service.createProject({ name: "Other" }).id;
    mkdirSync(join(repo, "workspace", "sub"), { recursive: true });
    assert.equal((await copies.link({ projectId: other, path: join(repo, "workspace") })).code, "not_allowed");
    const linked = await copies.link({ projectId, path: repo });
    assert.equal(linked.ok, true, linked.message);
    assert.equal(linked.self, true);
    const row = db.get("SELECT * FROM project_folders WHERE project_id = ?", projectId);
    assert.deepEqual([row.ready_command, row.ready_dir, row.check_command, row.check_dir], [SELF_LINES.ready_command, SELF_LINES.ready_dir, SELF_LINES.check_command, SELF_LINES.check_dir]);
    assert.equal(row.bring, "me");
    assert.deepEqual(JSON.parse(row.protected_json), [...SELF_PROTECTED]);
    assert.ok(SELF_PROTECTED.includes("workspace/start.mjs") && SELF_PROTECTED.includes("workspace/src/codex/process.mjs"), "the starter and the one file that starts programs are safety files");
    assert.equal((await copies.describe({ projectId })).self, true);
    assert.throws(() => copies.setRules({ projectId, bring: "lead" }), /only by you, after you tried/);
    assert.equal((await copies.link({ projectId: other, path: repo })).code, "not_allowed", "Conclavier's own folder is one project's");
    const { runId } = await madeRun();
    const refused = await copies.bringIn({ runId, message: "x" });
    assert.deepEqual([refused.ok, refused.code], [false, "self"], "Bring in is not the way in for Conclavier's own code");
    assert.deepEqual(await copies.bringByLead({ runId }), { ok: true }, "the lead never brings Conclavier's own code in");
    assert.equal(await sh(repo, "rev-list", "--count", "HEAD"), "1", "nothing came into the folder");
  }));

test("Try it, Approve, Restart and Undo: the person's presses, in order, with the starter's notes in between", { skip }, () =>
  withWorkspace("h7-self-presses", async (workspace) => {
    const state = join(workspace.dir, "starter");
    let quits = 0;
    const { db, service, repo, copies, upgrade, projectId, dataDir, madeRun } = await selfSetup(workspace, { state, quit: () => (quits += 1) });
    assert.equal((await copies.link({ projectId, path: repo })).ok, true);
    const { runId, copy } = await madeRun();
    const base = await sh(repo, "rev-parse", "HEAD");
    const card = () => upgrade.cardOf(copy());
    assert.deepEqual([card().state, card().tried, card().safety], ["ready", false, ["workspace/start.mjs"]]);
    assert.equal((await upgrade.approve({ runId, message: "x" })).code, "not_tried", "Approve comes after a try");

    // Not while a run works.
    const busyChat = service.createConversation({ projectId, title: "Busy", mode: "orchestra" }).id;
    service.records.tx(() => service.records.insert("runs", { id: "run_busyBUSYbusy", conversation_id: busyChat, mode: "orchestra", status: "running", origin: "local", created_at: service.records.iso() }));
    assert.equal((await upgrade.tryIt({ runId })).code, "not_now");
    service.records.tx(() => service.records.update("runs", "run_busyBUSYbusy", { status: "completed" }));

    // Try it: the starter is told, and the app closes.
    const tried = await upgrade.tryIt({ runId });
    assert.equal(tried.ok, true, tried.message);
    assert.deepEqual(readNext(state), { kind: "try", work: copies.workOf(copy()), dataDir, copyId: copy().id });
    await eventually(() => quits === 1, 3_000, "the app did not close for the try");
    assert.equal(card().state, "trying");
    // The starter's note, read at the next start.
    writeNote(state, { kind: "tried", copyId: copy().id, ok: true });
    upgrade.atStart();
    assert.deepEqual([card().state, card().tried, card().tries], ["tried", true, 1]);
    assert.deepEqual(readNotes(state), [], "a note is read once");

    // The person's branch moved on since the copy was made (a note of theirs): the tried commit comes in on top of it.
    writeFileSync(join(repo, "NOTES.md"), "a note\n");
    await sh(repo, "add", "NOTES.md");
    await sh(repo, "commit", "--quiet", "-m", "A note of the person's");
    const moved = await sh(repo, "rev-parse", "HEAD");
    // Approve: one commit in Conclavier's folder, and the restart to watch.
    const approved = await upgrade.approve({ runId, message: "Give the AIs the run's diff" });
    assert.equal(approved.ok, true, approved.message);
    assert.equal(await sh(repo, "rev-parse", "HEAD"), approved.commit);
    assert.equal(await sh(repo, "log", "-1", "--format=%an|%s"), "Person|Give the AIs the run's diff", "under the person's own git name");
    assert.equal(await sh(repo, "rev-parse", "HEAD~1"), moved, "on top of the branch as it is now");
    assert.equal(readFileSync(join(repo, "NOTES.md"), "utf8").replace(/\r\n/g, "\n"), "a note\n");
    assert.deepEqual(readPending(state), { repo: db.get("SELECT path FROM project_folders WHERE project_id = ?", projectId).path, dataDir, before: moved, after: approved.commit, copyId: copy().id, title: "Give the AIs the run's diff", branch: "main" });
    assert.equal(upgrade.view().bar.kind, "ready");
    assert.equal(service.view().upgrade.bar.kind, "ready", "the window is told");
    assert.equal((await upgrade.tryIt({ runId })).code, "not_now", "an approved upgrade waits for its restart first");

    // Restart: the starter is told, and watches.
    assert.equal(upgrade.restart().ok, true);
    assert.deepEqual(readNext(state), { kind: "restart" });
    await eventually(() => quits === 2, 3_000, "the app did not close for the restart");
    // The starter's note comes once this version said it is open: followed, not waited for at the next start.
    let told = 0;
    const following = upgrade.followStart({ tell: () => (told += 1), everyMs: 20, forMs: 3_000 });
    await sleep(60);
    writeNote(state, { kind: "upgraded", copyId: copy().id, commit: approved.commit });
    await following;
    assert.equal(told, 1);
    assert.equal(card().state, "running");
    assert.equal(upgrade.view().bar, null);
    const page = await upgrade.page();
    assert.equal(page.versions[0].commit, approved.commit.slice(0, 7));
    assert.equal(page.versions[0].upgrade.canUndo, true);

    // Undo: a revert, the version before from the next restart.
    const id = db.get("SELECT id FROM upgrades WHERE copy_id = ?", copy().id).id;
    // A note that comes late never changes what the person did since.
    writeNote(state, { kind: "upgraded", copyId: copy().id, commit: approved.commit });
    const undone = await upgrade.undo({ upgradeId: id });
    assert.equal(undone.ok, true, undone.message);
    assert.equal(await sh(repo, "rev-parse", "HEAD~1"), approved.commit);
    assert.equal(upgrade.view().bar.kind, "undone");
    assert.equal(upgrade.atStart(), 0);
    assert.equal(card().state, "undone", "a late note does not turn an undone upgrade back into a running one");
    assert.equal(upgrade.view().bar.kind, "undone", "until the restart, the strip asks for it");
    // The next start runs the version before: its strip asks for no restart (D323).
    const next = createUpgrade({ db, records: service.records, copies, state, dataDir, git });
    next.atStart();
    assert.equal(next.view().bar, null);
    assert.ok(db.get("SELECT seen_at FROM upgrades WHERE id = ?", id).seen_at);
    upgrade.seen({ upgradeId: id });
    assert.equal(upgrade.view().bar, null);
    assert.ok(db.all("SELECT type FROM events WHERE type LIKE 'upgrade.%'").length >= 5, "each step is on the ledger");
  }));

test("only what was tried comes in: a copy changed after its try is tried again first; an upgrade that changes packages is refused", { skip }, () =>
  withWorkspace("h7-self-drift", async (workspace) => {
    const state = join(workspace.dir, "starter");
    const { repo, copies, upgrade, projectId, madeRun } = await selfSetup(workspace, { state });
    assert.equal((await copies.link({ projectId, path: repo })).ok, true);
    const { runId, copy } = await madeRun();
    assert.equal((await upgrade.tryIt({ runId })).ok, true);
    readNext(state);
    writeNote(state, { kind: "tried", copyId: copy().id, ok: true });
    upgrade.atStart();
    // The same file, changed again on the same line: its name and counts are the same.
    writeFileSync(join(copies.workOf(copy()), "workspace", "src", "app.mjs"), "export const v = 3;\n");
    const unsaved = await upgrade.approve({ runId, message: "x" });
    assert.equal(unsaved.code, "not_tried");
    assert.equal((await saveStep(git, copies.handle(copy()), "Step 2")).ok, true);
    await copies.settle({ runId });
    await copies.check({ runId });
    assert.equal(upgrade.cardOf(copy()).tried, false, "the card asks for a try again");
    assert.equal((await upgrade.approve({ runId, message: "x" })).code, "not_tried");
    assert.equal(await sh(repo, "rev-list", "--count", "HEAD"), "1", "nothing came in");

    const other = await madeRun("A new package");
    writeFileSync(join(copies.workOf(other.copy()), "workspace", "package.json"), "{ \"dependencies\": { \"x\": \"1\" } }\n");
    assert.equal((await saveStep(git, copies.handle(other.copy()), "Step 2")).ok, true);
    await copies.settle({ runId: other.runId });
    await copies.check({ runId: other.runId });
    assert.equal((await upgrade.tryIt({ runId: other.runId })).code, "packages");
    assert.match(upgrade.cardOf(other.copy()).packages, /packages Conclavier uses/);
  }));

test("an upgrade that did not start: the card says so, its copy waits, and Try it comes back", { skip }, () =>
  withWorkspace("h7-self-wentback", async (workspace) => {
    const state = join(workspace.dir, "starter");
    const { db, repo, copies, upgrade, projectId, madeRun } = await selfSetup(workspace, { state });
    assert.equal((await copies.link({ projectId, path: repo })).ok, true);
    const { runId, copy } = await madeRun();
    await upgrade.tryIt({ runId });
    readNext(state);
    writeNote(state, { kind: "tried", copyId: copy().id, ok: true });
    upgrade.atStart();
    const approved = await upgrade.approve({ runId, message: "Faster search" });
    assert.equal(approved.ok, true, approved.message);
    writeNote(state, { kind: "went_back", copyId: copy().id, commit: approved.commit, revert: "c".repeat(40), why: "no such column: diff_json" });
    upgrade.atStart();
    const bar = upgrade.view().bar;
    assert.deepEqual([bar.kind, bar.why, bar.revert], ["went_back", "no such column: diff_json", "ccccccc"]);
    assert.deepEqual([copy().state, copy().undone_commit], ["undone", "c".repeat(40)], "the copy's work is no longer in the folder");
    assert.deepEqual([upgrade.cardOf(copy()).state, upgrade.cardOf(copy()).tried], ["went_back", false], "the card in B again: try it once more");
    const id = db.get("SELECT id FROM upgrades").id;
    assert.equal(upgrade.seen({ upgradeId: id }).runId, runId);
    assert.equal(upgrade.view().bar, null);
  }));

test("a try of an upgrade reaches no folder of the person's and makes nothing with a service", { skip }, () =>
  withWorkspace("h7-self-trial", async (workspace) => {
    const { db, service, repo, copies, upgrade, projectId, madeRun } = await selfSetup(workspace, { trial: true });
    assert.equal((await copies.link({ projectId, path: repo })).ok, true);
    const { runId } = await madeRun();
    assert.equal((await upgrade.tryIt({ runId })).code, "trial");
    assert.deepEqual(upgrade.view(), { trial: true, bar: null });
    assert.equal((await copies.bringUpgrade({ runId, message: "x" })).code, "trial");
    assert.equal((await copies.undo({ runId })).code, "trial");
    const book = createServiceBook({ db, records: service.records, dir: join(workspace.dir, "services"), trial: true });
    const made = await book.make({ serviceId: "svc_AAAAAAAAAAAA", makeId: "x", values: {}, conversationId: null, by: "Claude" });
    assert.deepEqual([made.ok, made.sent], [false, false]);
    assert.match(made.message, /Nothing is made while you try an upgrade/);
  }));

test("without its starter Conclavier cannot try or restart, and says how it is started", { skip }, () =>
  withWorkspace("h7-self-nostarter", async (workspace) => {
    const { repo, copies, upgrade, projectId, madeRun } = await selfSetup(workspace);
    assert.equal((await copies.link({ projectId, path: repo })).ok, true);
    const { runId, copy } = await madeRun();
    const refused = await upgrade.tryIt({ runId });
    assert.equal(refused.code, "not_now");
    assert.match(refused.message, /npm start/);
    assert.match(upgrade.cardOf(copy()).noStarter, /npm start/);
    assert.equal(upgrade.restart().code, "not_now");
  }));

test("the page names an upgrade by a run or an id: Try it, Approve and the rest are the main process's", () => {
  for (const name of ["tryUpgrade", "approveUpgrade", "restartUpgrade", "throwUpgrade", "undoUpgrade", "seenUpgrade", "upgradesPage", "closeTrial"]) assert.ok(ACTIONS[name], name);
  const seen = [];
  const shell = { upgrade: new Proxy({}, { get: (_, key) => (key === "trial" ? false : (input) => (seen.push([key, input]), { ok: true })) }) };
  ACTIONS.tryUpgrade.run(null, { runId: "run_x", path: "C:\\evil", work: "C:\\evil" }, shell);
  ACTIONS.approveUpgrade.run(null, { runId: "run_x", message: "m", commit: SHA }, shell);
  ACTIONS.undoUpgrade.run(null, { upgradeId: "upg_x", commit: SHA }, shell);
  assert.deepEqual(seen, [["tryIt", { runId: "run_x" }], ["approve", { runId: "run_x", message: "m" }], ["undo", { upgradeId: "upg_x" }]], "nothing else the page sends is passed on");
  assert.equal(ACTIONS.closeTrial.run(null, {}, shell).code, "not_trial");
});

// ---- the lead suggests, the person starts ------------------------------------------------------------

test("the approved words: told only where Conclavier's own folder is linked; at most one suggestion an answer; one turned down is not asked again; a yes starts a Team Lead chat in the project", { skip }, () =>
  withWorkspace("h7-self-suggest", async (workspace) => {
    const repo = await selfRepo(workspace.dir);
    const claude = scriptedAdapter({ id: "ai-claude", label: "Claude stand-in", providers: ["anthropic"], routes: ["subscription"], describes: { label: "Claude", provider: "Anthropic", route: "subscription" } });
    const { db, service } = workspace.open({ adapters: [claude.adapter], requestLimits: { flushMs: 0, checkpointMs: 0 } });
    const { host } = hostFor(service);
    const copies = createCopies({ db, records: service.records, git, root: join(workspace.dir, "data", "copies"), forbidden: [repo], checker: passes, ready, self: repo });
    service.useCopies(copies);
    const talk = service.createProject({ name: "Talk" }).id;
    const conversationId = service.createConversation({ projectId: talk, title: "Talk", mode: "direct" }).id;
    const { id } = service.connectionFor({ adapterId: "ai-claude" });
    assert.equal((await host.checkConnection({ id })).ok, true);
    assert.equal(service.chatWith({ conversationId, connectionId: id }).ok, true);
    const say = async (answer) => {
      const before = claude.calls.sent.length;
      assert.equal((await host.submit({ conversationId, body: "Go on." })).ok, true);
      await eventually(() => claude.calls.sent.length === before + 1, 5_000, "Claude was not asked");
      const input = JSON.stringify(claude.lastRequest().input);
      claude.acknowledge();
      claude.content(answer);
      claude.complete();
      await ticks(20);
      const requestId = db.get("SELECT id FROM requests ORDER BY rowid DESC LIMIT 1").id;
      await service.manage.afterRequest(requestId);
      const reply = db.get("SELECT reply_message_id AS id FROM requests WHERE id = ?", requestId).id;
      return { input, card: service.manage.ofMessage(reply) };
    };
    const suggest = (what) => line({ do: "suggest_upgrade", what, why: "Twice today an audit could not see what the run changed." });
    const first = await say("Hello.");
    assert.ok(!first.input.includes("suggest_upgrade"), "not told while Conclavier's own folder is not linked");
    const hermesona = service.createProject({ name: "Conclavier" }).id;
    assert.equal((await copies.link({ projectId: hermesona, path: repo })).ok, true);

    const two = await say(`Done.\n\n${CHANGES_LABEL}\n${suggest("Give the AIs in a copy the run's diff.")}\n${suggest("Something else.")}`);
    assert.ok(two.input.includes(JSON.stringify(UPGRADE_INSTRUCTIONS).slice(1, -1)), "told the approved words");
    assert.deepEqual(two.card.items.map((item) => item.state), ["asking", "refused"]);
    assert.match(two.card.items[1].why, /At most one upgrade/);
    const ask = two.card.items[0];
    assert.deepEqual([ask.card.what, ask.card.project], ["Give the AIs in a copy the run's diff.", "Conclavier"]);
    assert.match(ask.ask.pill, /^Always asks/);
    assert.throws(() => service.manage.setPin({ kind: "upgrade", pin: "do" }), /always asks you/);
    assert.equal((await service.manage.answer({ changeId: ask.id, yes: false })).ok, true);

    const again = await say(`OK.\n\n${CHANGES_LABEL}\n${suggest("give the AIs in a copy the run's diff.")}`);
    assert.deepEqual(again.card.items.map((item) => [item.state, item.why]), [["refused", "The person turned this upgrade down before."]]);

    const third = await say(`OK.\n\n${CHANGES_LABEL}\n${suggest("Faster search in Find a chat.")}`);
    const chats = db.get("SELECT count(*) AS n FROM conversations WHERE project_id = ?", hermesona).n;
    assert.equal((await service.manage.answer({ changeId: third.card.items[0].id, yes: true })).made, 1);
    const made = db.get("SELECT * FROM conversations WHERE project_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1", hermesona);
    assert.equal(db.get("SELECT count(*) AS n FROM conversations WHERE project_id = ?", hermesona).n, chats + 1);
    assert.equal(made.mode, "orchestra");
    // No lead's runs in this test: the goal waits in the chat's box for the person's Send.
    assert.match(db.get("SELECT body FROM drafts WHERE conversation_id = ?", made.id).body, /^Upgrade Conclavier: Faster search in Find a chat\.\n\nWhy \(Claude suggested it\): Twice today/);
  }));

test("the lead and every step of an upgrade run are told the approved words; other runs are not", () => {
  assert.equal(UPGRADE_RUN_TEXT, "This is Conclavier's own code. Your work is tried by the person on a copy of their data, then brought in only on their approval. The files on the protected list keep the person's safety rules (what asks them, keys, spending, what starts programs): change one only where the goal needs it, and say why in your report.");
  assert.equal(UPGRADE_INSTRUCTIONS, 'If you find something in Conclavier itself that holds the work back (a tool that is missing, a fault, a slow step), you may suggest an upgrade with one line: {"do":"suggest_upgrade","what":"\u{2026}","why":"\u{2026}"}. The person decides whether it starts. At most one per answer, and never one the person already turned down.');
  const project = { name: "Conclavier", check: "npm run test:sandbox && npm run types", checkDir: "workspace", rules: { bring: "me", protected: [...SELF_PROTECTED], internet: true } };
  assert.ok(projectText({ ...project, self: true }).includes(UPGRADE_RUN_TEXT));
  assert.ok(!projectText(project).includes(UPGRADE_RUN_TEXT));
  const step = { n: 1, title: "Do it", brief: "Do it.", to: "Claude", tools: ["files"] };
  assert.ok(stepRequestText({ goal: "g", lead: "Claude", step, total: 1, inputs: [], project: { ...project, self: true } }).includes(UPGRADE_RUN_TEXT));
  assert.ok(!stepRequestText({ goal: "g", lead: "Claude", step, total: 1, inputs: [], project }).includes(UPGRADE_RUN_TEXT));
});

test("Conclavier's own check line runs the tests the check's sandbox allows: every test file but the Codex host's, with the named tests left out, and the types", () => {
  assert.equal(SELF_LINES.check_command, "npm run test:sandbox && npm run types");
  const files = readdirSync(join(import.meta.dirname));
  const args = sandboxArguments(files);
  const run = args.filter((arg) => arg.startsWith("test"));
  assert.deepEqual(run.map((arg) => arg.slice(5)).sort(), files.filter((name) => name.endsWith(".test.mjs") && !LEFT_OUT_FILES.includes(name)).sort());
  assert.ok(!run.some((arg) => arg.endsWith("codex-host.test.mjs")));
  assert.equal(args.filter((arg) => arg.startsWith("--test-skip-pattern=")).length, LEFT_OUT_TESTS.length);
  // Each test left out by name exists, so that a renamed test is never left out by accident.
  const all = files.filter((name) => name.endsWith(".test.mjs")).map((name) => readFileSync(join(import.meta.dirname, name), "utf8")).join("\n");
  for (const name of LEFT_OUT_TESTS) assert.ok(all.includes(`test("${name}`), `no test starts with: ${name}`);
});
