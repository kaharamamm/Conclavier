// Updates of Conclavier from GitHub's main (H8, D332, D333), the starter's
// side: it puts an update in while the app is closed, watches it, and goes
// back whole where it does not open. Real git and files in throwaway folders;
// the apps it starts are stand-ins.

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, renameSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { findGit } from "../src/projects/git.mjs";
import { copyWorkspace, reasonOf, runStarter } from "../start.mjs";
import { applyUpdate, takeBackUpdate } from "../src/upgrade/apply.mjs";
import { hasPending, packagesAside, packagesNext, readNotes, readPending, writePending } from "../src/upgrade/files.mjs";
import { git, launcher, places, publish, put, read, sh, skip, valueOf, workspaceOf } from "./support/updates.mjs";

async function pendingUpdate(base, { packages = true } = {}) {
  const at = await places(base);
  const before = await sh(at.copy, "rev-parse", "HEAD");
  const after = await publish(at.dev, "The update", { "workspace/app.mjs": "export const v = 2;\n", "workspace/package-lock.json": '{ "lock": 2 }\n' });
  await sh(at.copy, "fetch", "--quiet", "origin", "+refs/heads/main:refs/remotes/origin/main");
  if (packages) put(packagesNext(at.copy, after), "node_modules/part.txt", "new packages\n");
  const state = join(base, "starter");
  const dataDir = join(base, "data");
  workspaceOf(dataDir, 1);
  writePending(state, { kind: "update", repo: at.copy, dataDir, before, after, packages });
  return { ...at, before, after, state, dataDir, pending: readPending(state) };
}
async function inPlace(work) {
  const base = mkdtempSync(join(tmpdir(), "hermesona-update-apply-"));
  try {
    await work(base);
  } finally {
    rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
}
const leftovers = (copy) => readdirSync(join(copy, "workspace")).filter((name) => name.startsWith("node_modules."));

test("the starter puts the update in, with its packages, and keeps it once it has opened", { skip }, async () => {
  await inPlace(async (base) => {
    const { copy, after, state, dataDir } = await pendingUpdate(base);
    const app = launcher(() => true);
    assert.equal(await runStarter({ state, launchApp: app.launch, launchCopy: null, git, waitMs: 1_000, log: () => {} }), 0);
    assert.equal(app.seen.length, 1);
    assert.equal(await sh(copy, "rev-parse", "HEAD"), after);
    assert.equal(await sh(copy, "symbolic-ref", "--short", "HEAD"), "main");
    assert.equal(read(copy, "workspace/node_modules/part.txt"), "new packages\n");
    assert.deepEqual(leftovers(copy), [], "the packages before go once the new version has opened");
    assert.equal(readPending(state), null);
    assert.deepEqual(readNotes(state).map((note) => [note.kind, note.commit]), [["updated", after]]);
    assert.ok(readdirSync(join(dataDir, "workspace", "backups")).length === 1, "the workspace is copied first");
  });
});

test("an update that does not open goes back whole: the version, its packages and the workspace", { skip }, async () => {
  await inPlace(async (base) => {
    const { copy, before, after, state, dataDir } = await pendingUpdate(base);
    const app = launcher((n) => {
      if (n === 0) workspaceOf(dataDir, 2);
      return n > 0;
    });
    assert.equal(await runStarter({ state, launchApp: app.launch, launchCopy: null, git, waitMs: 1_000, log: () => {} }), 0);
    assert.deepEqual(app.seen, [false, true], "the version before is opened");
    assert.equal(await sh(copy, "rev-parse", "HEAD"), before);
    assert.equal(await sh(copy, "status", "--porcelain"), "");
    assert.equal(read(copy, "workspace/app.mjs"), "export const v = 1;\n");
    assert.equal(read(copy, "workspace/node_modules/part.txt"), "old packages\n");
    assert.deepEqual(leftovers(copy), []);
    assert.equal(valueOf(dataDir), 1);
    const [note] = readNotes(state);
    assert.deepEqual([note.kind, note.before, note.commit], ["update_went_back", before, after]);
    assert.match(note.why, /no such column/);
    assert.equal(hasPending(state), false);
  });
});

test("a folder that changed after Update was pressed is left exactly as it is, and the version before opens", { skip }, async () => {
  await inPlace(async (base) => {
    const { copy, before, state, dataDir } = await pendingUpdate(base);
    put(copy, "workspace/app.mjs", "export const v = 'mine';\n");
    const app = launcher(() => true);
    assert.equal(await runStarter({ state, launchApp: app.launch, launchCopy: null, git, waitMs: 1_000, log: () => {} }), 0);
    assert.equal(await sh(copy, "rev-parse", "HEAD"), before);
    assert.equal(read(copy, "workspace/app.mjs"), "export const v = 'mine';\n");
    assert.equal(read(copy, "workspace/node_modules/part.txt"), "old packages\n");
    assert.equal(valueOf(dataDir), 1);
    const [note] = readNotes(state);
    assert.deepEqual([note.kind, note.notOpened], ["update_went_back", true]);
    assert.match(note.why, /edited/);
  });
});

test("the way back refuses rather than lose an edit made since, and stays watched", { skip }, async () => {
  await inPlace(async (base) => {
    const { copy, after, state } = await pendingUpdate(base);
    const app = launcher(() => {
      put(copy, "workspace/app.mjs", "export const v = 'mine';\n");
      return false;
    });
    assert.equal(await runStarter({ state, launchApp: app.launch, launchCopy: null, git, waitMs: 1_000, log: () => {} }), 1);
    assert.equal(await sh(copy, "rev-parse", "HEAD"), after);
    assert.equal(read(copy, "workspace/app.mjs"), "export const v = 'mine';\n");
    assert.deepEqual(readNotes(state).map((note) => note.kind), ["update_not_undone"]);
    assert.equal(hasPending(state), true);
  });
});

test("a starter that ended half-way goes on from where it was", { skip }, async () => {
  await inPlace(async (base) => {
    const { copy, before, after, pending } = await pendingUpdate(base);
    assert.deepEqual(await applyUpdate(git, pending), { ok: true });
    assert.equal(read(packagesAside(copy, before), "part.txt"), "old packages\n");
    assert.deepEqual(await applyUpdate(git, pending), { ok: true }, "put in already: nothing more to do");
    assert.equal(read(copy, "workspace/node_modules/part.txt"), "new packages\n");
    assert.equal(await sh(copy, "rev-parse", "HEAD"), after);
    assert.deepEqual(await takeBackUpdate(git, pending), { ok: true, commit: before });
    assert.deepEqual(await takeBackUpdate(git, pending), { ok: true, commit: before });
    assert.equal(read(copy, "workspace/node_modules/part.txt"), "old packages\n");
  });
});

// ---- cut short: a start after the one before ended part-way (the review of D333) ------------
const start = (at, app, more = {}) => runStarter({ state: at.state, launchApp: app.launch, launchCopy: null, git, waitMs: 1_000, log: () => {}, ...more });
const marked = (at, more) => writePending(at.state, { ...readPending(at.state), ...more });
async function isWhole(copy, commit, version, packages) {
  assert.equal(await sh(copy, "rev-parse", "HEAD"), commit);
  assert.equal(await sh(copy, "status", "--porcelain"), "", "no file is left between two versions");
  assert.equal(read(copy, "workspace/app.mjs"), `export const v = ${version};\n`);
  assert.equal(read(copy, "workspace/node_modules/part.txt"), `${packages} packages\n`);
  assert.deepEqual(leftovers(copy), []);
}

test("ended while the packages changed places, either way: the next start finishes it", { skip }, async () => {
  await inPlace(async (base) => {
    const at = await pendingUpdate(base);
    const own = join(at.copy, "workspace", "node_modules");
    marked(at, { phase: "putting_in" });
    await sh(at.copy, "merge", "--quiet", "--ff-only", at.after);
    renameSync(own, packagesAside(at.copy, at.before));
    const app = launcher(() => {
      assert.ok(existsSync(own), "the packages are in place before the app is started");
      return true;
    });
    assert.equal(await start(at, app), 0);
    await isWhole(at.copy, at.after, 2, "new");
  });
  await inPlace(async (base) => {
    const at = await pendingUpdate(base);
    await applyUpdate(git, at.pending);
    rmSync(join(at.copy, "workspace", "node_modules"), { recursive: true });
    await sh(at.copy, "reset", "--quiet", "--keep", at.before);
    marked(at, { phase: "going_back", why: "it did not open" });
    const app = launcher(() => true);
    assert.equal(await start(at, app), 0);
    assert.equal(app.seen.length, 1);
    await isWhole(at.copy, at.before, 1, "old");
  });
});

test("git ended between the two versions: the update is put in whole at the next start", { skip }, async () => {
  await inPlace(async (base) => {
    const at = await pendingUpdate(base);
    marked(at, { phase: "putting_in" });
    // One file written, one half written, and git's own lock left behind.
    put(at.copy, "workspace/app.mjs", "export const v = 2;\n");
    put(at.copy, "workspace/package-lock.json", '{ "lo');
    const lock = join(at.copy, ".git", "index.lock");
    writeFileSync(lock, "");
    utimesSync(lock, new Date(Date.now() - 60_000), new Date(Date.now() - 60_000));
    const said = [];
    assert.equal(await start(at, launcher(() => true), { log: (line) => said.push(line) }), 0);
    await isWhole(at.copy, at.after, 2, "new");
    assert.ok(said.some((line) => /copied first to/.test(line)));
    const kept = join(at.dataDir, "update-kept");
    assert.equal(read(join(kept, readdirSync(kept)[0]), "workspace/package-lock.json"), '{ "lo', "a file that is neither version's is never lost");
  });
});

test("a start after a merge of the person's own, or with something of theirs staged, changes none of it; git's lock goes only where no git can hold it (D362)", { skip }, async () => {
  await inPlace(async (base) => {
    const at = await pendingUpdate(base);
    marked(at, { phase: "putting_in" });
    // Staged by the person, with no merge: neither version's.
    put(at.copy, "workspace/package.json", '{ "version": "mine" }\n');
    await sh(at.copy, "add", "workspace/package.json");
    const status = await sh(at.copy, "status", "--porcelain");
    const staged = await applyUpdate(git, { ...at.pending, phase: "putting_in" });
    assert.equal(staged.ok, false);
    assert.match(staged.why, /workspace\/package\.json/);
    assert.equal(await sh(at.copy, "status", "--porcelain"), status);
    await sh(at.copy, "reset", "--quiet", "--hard");

    // A merge of their own, its conflict settled and staged.
    await sh(at.copy, "checkout", "--quiet", "-b", "aside");
    put(at.copy, "workspace/app.mjs", "export const v = 'aside';\n");
    await sh(at.copy, "commit", "--quiet", "-am", "aside");
    await sh(at.copy, "checkout", "--quiet", "main");
    await sh(at.copy, "merge", "--quiet", "--no-ff", "--no-commit", "aside");
    const merging = await sh(at.copy, "rev-parse", "MERGE_HEAD");
    const app = launcher(() => true);
    assert.equal(await start(at, app), 1);
    assert.equal(app.seen.length, 0);
    assert.equal(await sh(at.copy, "rev-parse", "MERGE_HEAD"), merging, "theirs goes on");
    assert.equal(await sh(at.copy, "diff", "--cached", "--name-only"), "workspace/app.mjs");
    assert.match(readNotes(at.state).at(-1).why, /in the middle of a merge of your own/);
    await sh(at.copy, "merge", "--abort");

    // A git that is still there may hold the lock, however old it is.
    const lock = join(at.copy, ".git", "index.lock");
    const holder = spawn(findGit(), ["cat-file", "--batch"], { cwd: at.copy, stdio: ["pipe", "ignore", "ignore"], windowsHide: true });
    await new Promise((done) => holder.once("spawn", done));
    try {
      writeFileSync(lock, "");
      const held = await applyUpdate(git, { ...at.pending, phase: "putting_in" });
      assert.equal(held.ok, false);
      assert.match(held.why, /index\.lock/);
      assert.ok(existsSync(lock));
    } finally {
      holder.kill();
      await new Promise((done) => holder.once("exit", done));
      rmSync(lock, { force: true });
    }
  });
});

test("a git that fails part-way leaves nothing of the update, and the version before is what opens", { skip }, async () => {
  await inPlace(async (base) => {
    const at = await pendingUpdate(base);
    // As where another program holds one file: the others are written, and HEAD stays.
    const failing = async (args, options) => {
      if (!args.includes("merge")) return git(args, options);
      put(at.copy, "workspace/app.mjs", "export const v = 2;\n");
      return { code: 1, out: "", err: "error: unable to unlink old 'z': Permission denied" };
    };
    const app = launcher(() => true);
    assert.equal(await start(at, app, { git: failing }), 0);
    assert.equal(app.seen.length, 1);
    await isWhole(at.copy, at.before, 1, "old");
    const [note] = readNotes(at.state);
    assert.deepEqual([note.kind, note.notOpened], ["update_went_back", true]);
    assert.match(note.why, /unable to unlink/);
  });
});

test("ended on the way back: the next start goes on with it, and never opens the version that failed", { skip }, async () => {
  await inPlace(async (base) => {
    const at = await pendingUpdate(base);
    await applyUpdate(git, at.pending);
    const backup = copyWorkspace(at.dataDir, join(at.dataDir, "workspace", "backups", "before.db"));
    workspaceOf(at.dataDir, 2);
    marked(at, { phase: "going_back", why: "no such column: x", opened: true, startedAs: "started-1", backup });
    // `reset` had written one file, and putting the workspace back had moved it away.
    put(at.copy, "workspace/app.mjs", "export const v = 1;\n");
    renameSync(join(at.dataDir, "workspace", "workspace.db"), join(at.dataDir, "workspace", "workspace.db.replaced-x"));
    const app = launcher(() => true);
    assert.equal(await start(at, app), 0);
    assert.equal(app.seen.length, 1);
    await isWhole(at.copy, at.before, 1, "old");
    assert.equal(valueOf(at.dataDir), 1);
    assert.match(readNotes(at.state)[0].why, /no such column/);
  });
});

test("the workspace put back is the one from before the new version first opened it, however many starts it took", { skip }, async () => {
  await inPlace(async (base) => {
    const at = await pendingUpdate(base);
    // The first start: the new version changes the workspace, and the starter is ended while it waits.
    const cut = () => {
      workspaceOf(at.dataDir, 2);
      return { refused: async () => false, waitStarted: async () => Promise.reject(new Error("ended here")), running: {} };
    };
    await assert.rejects(start(at, { launch: cut }), /ended here/);
    const app = launcher((n) => n > 0);
    assert.equal(await start(at, app), 0);
    assert.deepEqual(app.seen, [false, true]);
    assert.equal(valueOf(at.dataDir), 1);
    await isWhole(at.copy, at.before, 1, "old");
    assert.equal(readdirSync(join(at.dataDir, "workspace", "backups")).length, 1);
  });
});

test("a new version that had opened when its starter ended is kept, and the packages before go", { skip }, async () => {
  await inPlace(async (base) => {
    const at = await pendingUpdate(base);
    const cut = ({ startedFile }) => {
      writeFileSync(startedFile, "open");
      return { refused: async () => false, waitStarted: async () => Promise.reject(new Error("ended here")), running: {} };
    };
    await assert.rejects(start(at, { launch: cut }), /ended here/);
    assert.equal(await start(at, launcher(() => true)), 0);
    await isWhole(at.copy, at.after, 2, "new");
    assert.deepEqual(readNotes(at.state).map((note) => note.kind), ["updated"]);
  });
});

test("a new version that cannot even be started goes back; a workspace changed under another Conclavier is copied anew", { skip }, async () => {
  await inPlace(async (base) => {
    const at = await pendingUpdate(base);
    const other = { launch: () => ({ refused: async () => true, waitStarted: async () => false, running: {} }) };
    assert.equal(await start(at, other), 1);
    workspaceOf(at.dataDir, 7);
    const app = launcher(() => true);
    let first = true;
    const launch = (given) => {
      if (!first) return app.launch(given);
      first = false;
      throw new Error("Cannot find module 'electron'");
    };
    assert.equal(await start(at, { launch }), 0);
    await isWhole(at.copy, at.before, 1, "old");
    assert.equal(valueOf(at.dataDir), 7, "what was written before the new version opened is kept");
    assert.match(readNotes(at.state)[0].why, /Cannot find module/);
  });
});

test("a starter of another folder on the same workspace leaves the update to its own folder", { skip }, async () => {
  await inPlace(async (base) => {
    const at = await pendingUpdate(base);
    const app = launcher(() => true);
    assert.equal(await start(at, app, { own: at.dev }), 0);
    assert.equal(app.seen.length, 1);
    assert.equal(await sh(at.copy, "rev-parse", "HEAD"), at.before);
    assert.equal(hasPending(at.state), true, "it waits for a start from its own folder");
    assert.deepEqual(readNotes(at.state), []);
    marked(at, { phase: "in", opened: true });
    const said = [];
    assert.equal(await start(at, app, { own: at.dev, log: (line) => said.push(line) }), 1);
    assert.equal(app.seen.length, 1, "nothing opens a workspace an unfinished update may have changed");
    assert.match(said[0], /Start that one first/);
    rmSync(join(at.state, "pending.json"));
  });
});

test("a file git is told to ignore is never written over by an update", { skip }, async () => {
  await inPlace(async (base) => {
    const at = await pendingUpdate(base, { packages: false });
    const after = await publish(at.dev, "One more file", { "workspace/mine.txt": "of the update\n" });
    await sh(at.copy, "fetch", "--quiet", "origin", "+refs/heads/main:refs/remotes/origin/main");
    marked(at, { after });
    mkdirSync(join(at.copy, ".git", "info"), { recursive: true });
    writeFileSync(join(at.copy, ".git", "info", "exclude"), "workspace/mine.txt\n");
    put(at.copy, "workspace/mine.txt", "mine\n");
    assert.equal(await start(at, launcher(() => true)), 0);
    assert.equal(read(at.copy, "workspace/mine.txt"), "mine\n");
    assert.equal(await sh(at.copy, "rev-parse", "HEAD"), at.before);
    assert.match(readNotes(at.state)[0].why, /mine\.txt/);
  });
});

test("the reason a version did not open is the error it named, not the places in the code", () => {
  assert.equal(reasonOf("App threw an error during load\nError: a version that does not open\n    at file:///C:/x/main.mjs:1:7\n    at async node:internal/modules/esm/loader:647:26\n"), "Error: a version that does not open");
  assert.equal(reasonOf("Error [ERR_MODULE_NOT_FOUND]: Cannot find package 'x'\r\n    at y\r\n"), "Error [ERR_MODULE_NOT_FOUND]: Cannot find package 'x'");
  assert.equal(reasonOf("no such column: x\n"), "no such column: x");
  assert.equal(reasonOf(""), "");
});
