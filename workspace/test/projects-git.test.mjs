// H5: a copy of a project, steps saved in it, and its work brought into the
// person's folder and taken out again, against real git in throwaway folders.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync as readRaw, renameSync, rmSync, writeFileSync } from "node:fs";

// Git may write line ends of the platform (core.autocrlf in the person's own settings).
const readFileSync = (path, how) => readRaw(path, how).replace(/\r\n/g, "\n");
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterMove, bringIn, changedFiles, commitFile, createGit, fileDiff, findGit, makeCopy, readFolder, readHunks, saveStep, stillMarked, undoBringIn, updateCopy } from "../src/projects/git.mjs";
import { heldOpen } from "./support/folders.mjs";

const gitPath = findGit();
const { git } = createGit();
const skip = gitPath ? false : "git is not installed here";

async function sh(cwd, ...args) {
  const done = await git(args, { cwd });
  assert.equal(done.code, 0, `git ${args.join(" ")}: ${done.err}`);
  return done.out.trim();
}

async function project() {
  const base = mkdtempSync(join(tmpdir(), "hermesona-h5-"));
  const folder = join(base, "project");
  mkdirSync(folder);
  await sh(folder, "init", "--quiet", "-b", "main");
  await sh(folder, "config", "user.name", "Person");
  await sh(folder, "config", "user.email", "person@example.invalid");
  writeFileSync(join(folder, "a.txt"), "one\ntwo\nthree\n");
  writeFileSync(join(folder, "b.txt"), "bee\n");
  await sh(folder, "add", ".");
  await sh(folder, "commit", "--quiet", "-m", "first");
  return { base, folder, done: () => rmSync(base, { recursive: true, force: true }) };
}

test("a folder is read for linking: a repository at its top, on a branch, with a commit, and its uncommitted files counted", { skip }, async () => {
  const p = await project();
  try {
    writeFileSync(join(p.folder, "c.txt"), "new\n");
    const read = await readFolder(git, p.folder);
    assert.equal(read.ok, true);
    assert.equal(read.branch, "main");
    assert.equal(read.subject, "first");
    assert.equal(read.changed, 1);
    mkdirSync(join(p.folder, "sub"));
    assert.match((await readFolder(git, join(p.folder, "sub"))).why, /Link the top folder/);
    assert.match((await readFolder(git, p.base)).why, /not a git repository/);
    assert.match((await readFolder(git, join(p.base, "nowhere"))).why, /does not exist/);
  } finally {
    p.done();
  }
});

test("a copy starts at the branch's last commit, leaves the person's folder and its uncommitted work alone, and cannot push back", { skip }, async () => {
  const p = await project();
  try {
    writeFileSync(join(p.folder, "a.txt"), "mine, not committed\n");
    const before = await sh(p.folder, "rev-parse", "HEAD");
    const branchesBefore = await sh(p.folder, "branch", "--list");
    const made = await makeCopy(git, { folder: p.folder, place: join(p.base, "copy"), branchName: "hermesona/run_1" });
    assert.equal(made.ok, true, made.why);
    const { copy } = made;
    assert.equal(copy.base, before);
    assert.equal(copy.sourceBranch, "main");
    assert.equal(readFileSync(join(copy.workDir, "a.txt"), "utf8"), "one\ntwo\nthree\n", "the copy has the commit, not the uncommitted change");
    assert.equal(readFileSync(join(p.folder, "a.txt"), "utf8"), "mine, not committed\n");
    assert.equal(await sh(p.folder, "branch", "--list"), branchesBefore, "no branch is added to the person's repository");
    assert.equal((await git(["--git-dir", copy.gitDir, "remote"], { cwd: copy.workDir })).out.trim(), "", "the copy has no remote");
    assert.equal(existsSync(join(copy.workDir, ".git")), true);
    assert.equal(existsSync(join(copy.workDir, "HEAD")), false, "the history is kept apart from the work folder");
  } finally {
    p.done();
  }
});

test("each step is saved as its own commit of the copy, under the person's name, with the files it changed; a step that changed nothing saves nothing", { skip }, async () => {
  const p = await project();
  try {
    const { copy } = await makeCopy(git, { folder: p.folder, place: join(p.base, "copy"), branchName: "hermesona/run_2" });
    assert.deepEqual(await saveStep(git, copy, "Step 1"), { ok: true, commit: null, files: [] });
    writeFileSync(join(copy.workDir, "a.txt"), "one\nTWO\nthree\nfour\n");
    writeFileSync(join(copy.workDir, "new.txt"), "hello\n");
    const saved = await saveStep(git, copy, "Step 1: change a");
    assert.equal(saved.ok, true);
    assert.deepEqual(saved.files.map((f) => [f.path, f.added, f.removed]), [["a.txt", 2, 1], ["new.txt", 1, 0]]);
    const author = (await git(["--git-dir", copy.gitDir, "log", "-1", "--format=%an <%ae>|%s"], { cwd: copy.workDir })).out.trim();
    assert.equal(author, "Person <person@example.invalid>|Step 1: change a");
    assert.deepEqual((await changedFiles(git, copy, copy.base)).map((f) => f.path), ["a.txt", "new.txt"]);
    const diff = await fileDiff(git, copy, "a.txt", copy.base);
    assert.equal(diff.ok, true);
    assert.deepEqual(diff.hunks[0].lines.map((l) => `${l.kind}:${l.text}`), ["same:one", "del:two", "add:TWO", "same:three", "add:four"]);
  } finally {
    p.done();
  }
});

test("a .git file or setting an AI writes in the work folder is never read as the copy's own", { skip }, async () => {
  const p = await project();
  try {
    const { copy } = await makeCopy(git, { folder: p.folder, place: join(p.base, "copy"), branchName: "hermesona/run_3" });
    const evil = join(p.base, "evil");
    mkdirSync(evil);
    await sh(evil, "init", "--quiet");
    rmSync(join(copy.workDir, ".git"), { force: true });
    writeFileSync(join(copy.workDir, ".git"), `gitdir: ${join(evil, ".git")}\n`);
    writeFileSync(join(copy.workDir, "a.txt"), "changed\n");
    const saved = await saveStep(git, copy, "Step 1");
    assert.equal(saved.ok, true);
    assert.ok(saved.commit);
    assert.equal((await git(["log", "--oneline"], { cwd: evil })).code !== 0 || (await git(["log", "--oneline"], { cwd: evil })).out.trim() === "", true, "nothing went into the other repository");
  } finally {
    p.done();
  }
});

test("Bring in makes one commit on the person's branch by a fast forward, and Undo takes it back with a revert", { skip }, async () => {
  const p = await project();
  try {
    const { copy } = await makeCopy(git, { folder: p.folder, place: join(p.base, "copy"), branchName: "hermesona/run_4" });
    writeFileSync(join(copy.workDir, "a.txt"), "one\nTWO\nthree\n");
    await saveStep(git, copy, "Step 1");
    writeFileSync(join(copy.workDir, "b.txt"), "BEE\n");
    await saveStep(git, copy, "Step 2");
    // The person committed something else meanwhile, in another file.
    writeFileSync(join(p.folder, "c.txt"), "theirs\n");
    await sh(p.folder, "add", "c.txt");
    await sh(p.folder, "commit", "--quiet", "-m", "theirs");
    // And has an uncommitted change in a file the copy did not touch.
    writeFileSync(join(p.folder, "d.txt"), "untracked of theirs\n");
    const brought = await bringIn(git, copy, { folder: p.folder, message: "Plan card: step times" });
    assert.equal(brought.ok, true, brought.why);
    assert.deepEqual(brought.files.sort(), ["a.txt", "b.txt"]);
    assert.equal(await sh(p.folder, "log", "-1", "--format=%s|%an"), "Plan card: step times|Person");
    assert.equal(await sh(p.folder, "rev-list", "--count", "HEAD"), "3", "one commit, on top of theirs");
    assert.equal(readFileSync(join(p.folder, "a.txt"), "utf8"), "one\nTWO\nthree\n");
    assert.equal(readFileSync(join(p.folder, "d.txt"), "utf8"), "untracked of theirs\n");
    assert.equal((await git(["show-ref"], { cwd: p.folder })).out.includes("hermesona"), false, "no ref of the copy is left behind");
    const undone = await undoBringIn(git, { folder: p.folder, commit: brought.commit, branch: "main" });
    assert.equal(undone.ok, true, undone.why);
    assert.equal(readFileSync(join(p.folder, "a.txt"), "utf8"), "one\ntwo\nthree\n");
    assert.equal(await sh(p.folder, "rev-list", "--count", "HEAD"), "4", "Undo adds a commit; nothing is rewritten");
  } finally {
    p.done();
  }
});

test("Bring in is refused, with the folder unchanged, for the person's own uncommitted change in the same file, the same lines changed since, or another branch", { skip }, async () => {
  const p = await project();
  try {
    const { copy } = await makeCopy(git, { folder: p.folder, place: join(p.base, "copy"), branchName: "hermesona/run_5" });
    writeFileSync(join(copy.workDir, "a.txt"), "one\nTWO\nthree\n");
    await saveStep(git, copy, "Step 1");
    const head = await sh(p.folder, "rev-parse", "HEAD");

    writeFileSync(join(p.folder, "a.txt"), "one\ntwo\nthree\nmine\n");
    const own = await bringIn(git, copy, { folder: p.folder, message: "x" });
    assert.equal(own.code, "own_changes");
    assert.match(own.why, /a\.txt has changes in your folder/);
    assert.equal(readFileSync(join(p.folder, "a.txt"), "utf8"), "one\ntwo\nthree\nmine\n");
    await sh(p.folder, "checkout", "--", "a.txt");

    writeFileSync(join(p.folder, "a.txt"), "one\nzwei\nthree\n");
    await sh(p.folder, "commit", "--quiet", "-am", "theirs");
    const head2 = await sh(p.folder, "rev-parse", "HEAD");
    const clash = await bringIn(git, copy, { folder: p.folder, message: "x" });
    assert.equal(clash.code, "conflict");
    assert.deepEqual(clash.files, ["a.txt"]);
    assert.equal(await sh(p.folder, "rev-parse", "HEAD"), head2);
    assert.equal(await sh(p.folder, "status", "--porcelain"), "");

    await sh(p.folder, "checkout", "--quiet", "-b", "other");
    const other = await bringIn(git, copy, { folder: p.folder, message: "x" });
    assert.equal(other.code, "other_branch");
    assert.notEqual(head, head2);
  } finally {
    p.done();
  }
});

test("a diff's hunks are read with their line numbers", () => {
  const hunks = readHunks("diff --git a/x b/x\n--- a/x\n+++ b/x\n@@ -10,3 +10,4 @@ function f() {\n a\n-b\n+B\n+C\n c\n");
  assert.equal(hunks.length, 1);
  assert.equal(hunks[0].title, "function f() {");
  assert.deepEqual(hunks[0].lines.map((l) => `${l.kind}${l.n}`), ["same10", "del11", "add11", "add12", "same13"]);
});

test("a check's one line is read from the usual test runners' totals; a folder for it must be inside the project; checks run one at a time", async () => {
  const { summarize, folderIn, createChecker } = await import("../src/projects/check.mjs");
  assert.equal(summarize("ℹ tests 3\nℹ pass 2\nℹ fail 1\n", 1), "2 passed, 1 failed");
  assert.equal(summarize("Tests: 5 passed, 5 total", 0), "5 passed");
  assert.equal(summarize("  12 passing (3s)\n  2 failing", 1), "12 passed, 2 failed");
  assert.equal(summarize("Build OK", 0), "it ended with code 0");
  assert.equal(summarize("", 2), "it ended with code 2");
  const root = join(tmpdir(), "hermesona-h5-in");
  assert.equal(folderIn(root, ""), join(root));
  assert.equal(folderIn(root, "workspace"), join(root, "workspace"));
  assert.equal(folderIn(root, "../elsewhere"), null);
  assert.equal(folderIn(root, "C:\\Windows"), null);
  assert.deepEqual((await createChecker({ makeRuntime: () => assert.fail("no runtime for no check") }).run({ workDir: root, command: "  " })).state, "not_run");
  // Two checks asked at once: the second starts after the first has ended.
  const order = [];
  const runtime = (name) => ({
    ensure: async () => ({ rpc: { request: async () => (order.push(`start ${name}`), await new Promise((done) => setTimeout(done, 20)), order.push(`end ${name}`), { exitCode: 0, stdout: "ℹ pass 1\n", stderr: "" }) } }),
    stop: async () => {},
  });
  let n = 0;
  const work = mkdtempSync(join(tmpdir(), "hermesona-h5-check-"));
  try {
    const checker = createChecker({ makeRuntime: () => runtime(++n) });
    const [a, b] = await Promise.all([checker.run({ workDir: work, command: "npm test" }), checker.run({ workDir: work, command: "npm test" })]);
    assert.deepEqual([a.state, a.summary, b.state], ["passed", "1 passed", "passed"]);
    assert.deepEqual(order, ["start 1", "end 1", "start 2", "end 2"]);
    // A Codex that cannot start: not run, with why.
    const broken = await createChecker({ makeRuntime: () => ({ ensure: async () => { throw new Error("Codex is not installed"); }, stop: async () => {} }) }).run({ workDir: work, command: "npm test" });
    assert.deepEqual([broken.state, /Codex is not installed/.test(broken.summary)], ["not_run", true]);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});

// ---- the person's own work is never lost (D362) ------------------------------------------------
// A copy of `p`, where `write` did what a team would, saved as one step.
async function copyWith(p, write, { place = "copy" } = {}) {
  const made = await makeCopy(git, { folder: p.folder, place: join(p.base, place), branchName: "hermesona/run_1" });
  assert.equal(made.ok, true, made.why);
  await write(made.copy.workDir);
  const saved = await saveStep(git, made.copy, "Step 1");
  assert.equal(saved.ok, true, saved.why);
  return made.copy;
}
// Refused, and the person's branch and files are as they were.
async function refused(p, act, code, files) {
  const state = async () => [await sh(p.folder, "rev-parse", "HEAD"), await sh(p.folder, "status", "--porcelain", "--ignored")];
  const before = await state();
  const said = await act();
  assert.equal(said.ok, false, "it was not refused");
  assert.equal(said.code, code, said.why);
  if (files) assert.deepEqual(said.files, files);
  assert.deepEqual(await state(), before, "something was changed");
  return said;
}
const brief = (p) => commitFile(git, { folder: p.folder, path: "docs/brief.md", text: "Another\n", message: "Add the brief", scratch: mkdtempSync(join(p.base, "scratch-")) });
const windows = process.platform === "win32";
// Git may write its own line ends.
const plain = (path) => readFileSync(path, "utf8").replace(/\r\n/g, "\n");

test("a file the person's git ignores is never written over: Bring in, the lead's, a kept brief, and what Undo would delete later (D362)", { skip }, async () => {
  const p = await project();
  try {
    writeFileSync(join(p.folder, ".gitignore"), ".env\nout/\n");
    writeFileSync(join(p.folder, ".git", "info", "exclude"), "local.txt\ndocs/\n");
    await sh(p.folder, "add", ".");
    await sh(p.folder, "commit", "--quiet", "-m", "ignores");
    // The team stops ignoring .env, and brings one of its own.
    const env = await copyWith(p, (work) => (writeFileSync(join(work, ".gitignore"), "out/\n"), writeFileSync(join(work, ".env"), "KEY=example\n")));
    writeFileSync(join(p.folder, ".env"), "KEY=the person's own\n");
    const said = await refused(p, () => bringIn(git, env, { folder: p.folder, message: "x" }), "own_changes", [".env"]);
    assert.match(said.why, /\.env is in your folder already, and git does not hold it/);
    await refused(p, () => bringIn(git, env, { folder: p.folder, message: "x", hooks: false }), "own_changes", [".env"]);
    assert.equal(readFileSync(join(p.folder, ".env"), "utf8"), "KEY=the person's own\n");
    // Ignored only on this computer; and a file where a folder is needed.
    const local = await copyWith(p, (work) => (writeFileSync(join(work, "local.txt"), "team\n"), mkdirSync(join(work, "out2")), writeFileSync(join(work, "out2", "x.txt"), "x\n")), { place: "copy2" });
    // The copy has no such list of its own to go by.
    writeFileSync(join(p.folder, "local.txt"), "mine\n");
    writeFileSync(join(p.folder, "out2"), "a file of mine\n");
    await refused(p, () => bringIn(git, local, { folder: p.folder, message: "x" }), "own_changes", ["local.txt", "out2"]);
    // docs/ is ignored here, and the person has a brief of their own in it.
    mkdirSync(join(p.folder, "docs"));
    writeFileSync(join(p.folder, "docs", "brief.md"), "My own brief\n");
    assert.match((await refused(p, () => brief(p), "own_changes", ["docs/brief.md"])).why, /then keep the brief again/);
    assert.equal(readFileSync(join(p.folder, "docs", "brief.md"), "utf8"), "My own brief\n");
    // Out of the way, it comes in, and Undo takes out only what came in.
    rmSync(join(p.folder, ".env"));
    const brought = await bringIn(git, env, { folder: p.folder, message: "x" });
    assert.equal(brought.ok, true, brought.why);
    assert.equal((await undoBringIn(git, { folder: p.folder, commit: brought.commit })).ok, true);
    assert.deepEqual([existsSync(join(p.folder, ".env")), readFileSync(join(p.folder, "local.txt"), "utf8")], [false, "mine\n"]);
  } finally {
    p.done();
  }
});

test("a file renamed only in its capitals, a file that becomes a folder, and a file git was told not to look at (D362)", { skip }, async () => {
  const p = await project();
  try {
    const copy = await copyWith(p, async (work) => {
      await sh(work, "--git-dir", join(p.base, "copy", "git"), "--work-tree", work, "mv", "b.txt", "B.txt");
      rmSync(join(work, "a.txt"));
      mkdirSync(join(work, "a.txt"));
      writeFileSync(join(work, "a.txt", "in.txt"), "in\n");
    });
    await sh(p.folder, "update-index", "--assume-unchanged", "a.txt");
    writeFileSync(join(p.folder, "a.txt"), "my own line\n");
    await refused(p, () => bringIn(git, copy, { folder: p.folder, message: "x" }), "own_changes", ["a.txt"]);
    assert.equal(readFileSync(join(p.folder, "a.txt"), "utf8"), "my own line\n");
    await sh(p.folder, "update-index", "--no-assume-unchanged", "a.txt");
    await sh(p.folder, "checkout", "--", "a.txt");
    const done = await bringIn(git, copy, { folder: p.folder, message: "x" });
    assert.equal(done.ok, true, done.why);
    assert.deepEqual((await sh(p.folder, "ls-files")).split(/\r?\n/), ["B.txt", "a.txt/in.txt"]);
    assert.equal(await sh(p.folder, "status", "--porcelain"), "");
  } finally {
    p.done();
  }
});

test("while the person has a merge, a cherry-pick or a revert of their own under way, Bring in, Undo and a kept brief are refused, and theirs stays (D362)", { skip }, async () => {
  const p = await project();
  try {
    const copy = await copyWith(p, (work) => writeFileSync(join(work, "new.txt"), "new\n"));
    const brought = await bringIn(git, copy, { folder: p.folder, message: "x" });
    assert.equal(brought.ok, true, brought.why);
    const more = await copyWith(p, (work) => writeFileSync(join(work, "more.txt"), "more\n"), { place: "copy2" });
    await sh(p.folder, "checkout", "--quiet", "-b", "side");
    writeFileSync(join(p.folder, "b.txt"), "side\n");
    await sh(p.folder, "commit", "--quiet", "-am", "side");
    await sh(p.folder, "checkout", "--quiet", "main");
    writeFileSync(join(p.folder, "b.txt"), "main\n");
    await sh(p.folder, "commit", "--quiet", "-am", "main");
    for (const [args, head, word] of [
      [["cherry-pick", "side"], "CHERRY_PICK_HEAD", /a cherry-pick/],
      [["merge", "side"], "MERGE_HEAD", /a merge/],
      [["revert", "--no-commit", "HEAD~1"], "REVERT_HEAD", /a revert/],
    ]) {
      await git(args, { cwd: p.folder });
      assert.equal(existsSync(join(p.folder, ".git", head)), true, head);
      for (const act of [() => bringIn(git, more, { folder: p.folder, message: "x" }), () => undoBringIn(git, { folder: p.folder, commit: brought.commit }), () => brief(p)]) assert.match((await refused(p, act, "under_way")).why, word);
      assert.equal(existsSync(join(p.folder, ".git", head)), true, "the person's own is still under way");
      await sh(p.folder, args[0], "--abort");
    }
  } finally {
    p.done();
  }
});

test("an Undo that cannot be made leaves nothing under way (D362)", { skip }, async () => {
  const p = await project();
  try {
    const copy = await copyWith(p, (work) => writeFileSync(join(work, "a.txt"), "one\nTWO\nthree\n"));
    const brought = await bringIn(git, copy, { folder: p.folder, message: "x" });
    writeFileSync(join(p.folder, "a.txt"), "one\nzwei\nthree\n");
    await sh(p.folder, "commit", "--quiet", "-am", "mine since");
    const said = await refused(p, () => undoBringIn(git, { folder: p.folder, commit: brought.commit }), "revert", ["a.txt"]);
    assert.match(said.why, /a\.txt changed again since, in the same lines/);
    assert.equal(existsSync(join(p.folder, ".git", "REVERT_HEAD")), false);
  } finally {
    p.done();
  }
});

test("a file another program holds is seen before anything changes; one held only when git comes to it leaves the folder as it was (D362)", { skip: skip || (windows ? false : "only Windows holds a file so") }, async () => {
  const p = await project();
  try {
    const copy = await copyWith(p, (work) => {
      writeFileSync(join(work, "a.txt"), "A\n");
      writeFileSync(join(work, "b.txt"), "B\n");
      mkdirSync(join(work, "deep", "er"), { recursive: true });
      writeFileSync(join(work, "deep", "er", "new.txt"), "new\n");
      writeFileSync(join(work, "A0.txt"), "new\n");
    });
    let release = await heldOpen(join(p.folder, "b.txt"), "ReadWrite");
    try {
      assert.match((await refused(p, () => bringIn(git, copy, { folder: p.folder, message: "x" }), "held", ["b.txt"])).why, /open in another program/);
    } finally {
      await release();
    }
    // Held in the moment between the look and the move.
    const late = async (args, options) => {
      if (args.includes("--ff-only")) release = await heldOpen(join(p.folder, "b.txt"), "ReadWrite");
      return git(args, options);
    };
    try {
      const said = await refused(p, () => bringIn(late, copy, { folder: p.folder, message: "x" }), "move");
      assert.match(said.why, /nothing in your folder was changed/);
      assert.deepEqual([existsSync(join(p.folder, "deep")), existsSync(join(p.folder, "A0.txt")), plain(join(p.folder, "a.txt")), plain(join(p.folder, "b.txt"))], [false, false, "one\ntwo\nthree\n", "bee\n"]);
    } finally {
      await release();
    }
    const brought = await bringIn(git, copy, { folder: p.folder, message: "x" });
    assert.equal(brought.ok, true, brought.why);
    release = await heldOpen(join(p.folder, "a.txt"), "ReadWrite");
    try {
      await refused(p, () => undoBringIn(git, { folder: p.folder, commit: brought.commit }), "held", ["a.txt"]);
    } finally {
      await release();
    }
  } finally {
    p.done();
  }
});

test("a move that stops half way puts back only what it wrote, and names what it could not (D362)", { skip }, async () => {
  const p = await project();
  try {
    writeFileSync(join(p.folder, "mine.txt"), "x\n");
    await sh(p.folder, "add", ".");
    await sh(p.folder, "commit", "--quiet", "-m", "mine");
    const copy = await copyWith(p, (work) => (writeFileSync(join(work, "a.txt"), "A\n"), writeFileSync(join(work, "b.txt"), "B\n"), writeFileSync(join(work, "new.txt"), "new\n")));
    writeFileSync(join(p.folder, "mine.txt"), "an edit of my own, elsewhere\n");
    // Git wrote two files and stopped; the person's own program wrote the third meanwhile.
    const stops = (more) => async (args, options) => {
      if (!args.includes("--ff-only")) return git(args, options);
      const commit = args.at(-1);
      for (const path of ["a.txt", "new.txt"]) writeFileSync(join(p.folder, path), (await git(["cat-file", "blob", `${commit}:${path}`], { cwd: p.folder })).out);
      more?.();
      return { code: 1, out: "", err: "Updating files:  66% (2/3)\rerror: unable to write file b.txt\n", timedOut: false };
    };
    const back = await refused(p, () => bringIn(stops(), copy, { folder: p.folder, message: "x" }), "move", []);
    assert.equal(back.why, "error: unable to write file b.txt. Your branch was not moved, and nothing in your folder was changed.");
    const half = await bringIn(stops(() => writeFileSync(join(p.folder, "b.txt"), "written by the person just now\n")), copy, { folder: p.folder, message: "x" });
    assert.deepEqual([half.code, half.files], ["half", ["b.txt"]], half.why);
    assert.match(half.why, /git stopped half way, and b\.txt could not be put back/);
    assert.deepEqual([plain(join(p.folder, "a.txt")), existsSync(join(p.folder, "new.txt")), readFileSync(join(p.folder, "b.txt"), "utf8"), readFileSync(join(p.folder, "mine.txt"), "utf8")], ["one\ntwo\nthree\n", false, "written by the person just now\n", "an edit of my own, elsewhere\n"]);
  } finally {
    p.done();
  }
});

test("a path longer than Windows' 260 characters in the copy is in the copy, and is no deletion; a copy that is not whole is refused (D362)", { skip }, async () => {
  const p = await project();
  try {
    const deep = [`${"d".repeat(40)}`, `${"e".repeat(40)}`, `${"f".repeat(20)}.txt`];
    mkdirSync(join(p.folder, deep[0], deep[1]), { recursive: true });
    writeFileSync(join(p.folder, ...deep), "deep\n");
    await sh(p.folder, "add", ".");
    await sh(p.folder, "commit", "--quiet", "-m", "deep");
    const copy = await copyWith(p, (work) => writeFileSync(join(work, "b.txt"), "changed\n"), { place: join("c".repeat(60), "c".repeat(60)) });
    assert.ok(join(copy.workDir, ...deep).length > 260);
    assert.equal(existsSync(join(copy.workDir, ...deep)), true);
    assert.deepEqual((await changedFiles(git, copy, copy.base)).map((file) => file.path), ["b.txt"]);
    // A git that leaves a file out and says nothing.
    const leaves = async (args, options) => {
      const done = await git(args, options);
      if (args.includes("checkout") || args.includes("reset")) rmSync(join(p.base, "copy2", "work", "a.txt"), { force: true });
      return done;
    };
    const made = await makeCopy(leaves, { folder: p.folder, place: join(p.base, "copy2"), branchName: "hermesona/run_1" });
    assert.equal(made.ok, false);
    assert.match(made.why, /not the same as your last commit: a\.txt could not be written/);
  } finally {
    p.done();
  }
});

test("a repository made inside the copy is not brought in as a link: refused and named (D362)", { skip }, async () => {
  const p = await project();
  try {
    const copy = await copyWith(p, async (work) => {
      const inner = join(work, "lib", "inner");
      mkdirSync(inner, { recursive: true });
      await sh(inner, "init", "--quiet");
      writeFileSync(join(inner, "code.js"), "1\n");
      await sh(inner, "add", ".");
      await sh(inner, "-c", "user.name=T", "-c", "user.email=t@example.invalid", "commit", "--quiet", "-m", "inner");
    });
    const said = await refused(p, () => bringIn(git, copy, { folder: p.folder, message: "x" }), "nested", ["lib/inner"]);
    assert.match(said.why, /lib\/inner is a git repository of its own/);
  } finally {
    p.done();
  }
});

// A move whose end was not seen: `as` is how git left the folder.
async function cutShort(p, copy, as) {
  let on = null;
  // Git writes its word of a move only where it says something else.
  rmSync(join(p.folder, ".git", "ORIG_HEAD"), { force: true });
  await assert.rejects(bringIn(async (args, options) => {
    if (!args.includes("--ff-only")) return git(args, options);
    await as(args.at(-1), options);
    throw new Error("the app closed");
  }, copy, { folder: p.folder, message: "x", before: (given) => (on = { ...given, since: Date.now() }) }), /the app closed/);
  return () => afterMove(git, { folder: p.folder, branch: "main", ...on });
}

test("after the app closed on a move git never began, what the person did since is left as it is and named (D362)", { skip }, async () => {
  const p = await project();
  try {
    const copy = await copyWith(p, (work) => (writeFileSync(join(work, "a.txt"), "A\n"), rmSync(join(work, "b.txt")), writeFileSync(join(work, "new.txt"), "new\n")));
    const look = await cutShort(p, copy, () => {});
    rmSync(join(p.folder, "a.txt"));
    rmSync(join(p.folder, "b.txt"));
    writeFileSync(join(p.folder, "new.txt"), "new\n");
    await sh(p.folder, "add", "new.txt");
    const before = await sh(p.folder, "status", "--porcelain");
    const said = await look();
    assert.equal(await sh(p.folder, "status", "--porcelain"), before, "something of the person's was changed");
    assert.deepEqual([said.how, [...said.left].sort()], ["out", ["a.txt", "b.txt", "new.txt"]]);
  } finally {
    p.done();
  }
});

test("a move git did begin is put back whole, git's list of files too; a file deleted since, and one behind git's lock, are left and named (D362)", { skip }, async () => {
  const p = await project();
  try {
    const copy = await copyWith(p, (work) => (writeFileSync(join(work, "a.txt"), "A\n"), rmSync(join(work, "b.txt")), writeFileSync(join(work, "new.txt"), "new\n")));
    const lock = join(p.folder, ".git", "refs", "heads", "main.lock");
    // Git wrote the files and its list of them, and could not move the branch.
    const stops = async (commit, options) => {
      writeFileSync(lock, "");
      const done = await git(["merge", "--ff-only", "--quiet", commit], options);
      rmSync(lock);
      assert.notEqual(done.code, 0);
      return done;
    };
    const look = await cutShort(p, copy, stops);
    assert.equal(await sh(p.folder, "status", "--porcelain"), "M  a.txt\nD  b.txt\nA  new.txt");
    assert.deepEqual(await look(), { how: "out", left: [], lock: null });
    assert.equal(await sh(p.folder, "status", "--porcelain"), "");
    assert.equal(plain(join(p.folder, "a.txt")), "one\ntwo\nthree\n");

    const again = await cutShort(p, copy, stops);
    rmSync(join(p.folder, "a.txt"));
    assert.deepEqual(await again(), { how: "out", left: ["a.txt"], lock: null });
    assert.equal(await sh(p.folder, "status", "--porcelain"), "D a.txt", "a file that is not there may be the person's deletion");
    await sh(p.folder, "checkout", "--", "a.txt");

    const third = await cutShort(p, copy, stops);
    writeFileSync(join(p.folder, ".git", "index.lock"), "");
    const held = await third();
    assert.deepEqual([held.left.length, held.lock], [3, join(p.folder, ".git", "index.lock")]);
    assert.ok(existsSync(held.lock));
  } finally {
    p.done();
  }
});

test("a branch that cannot be moved leaves neither files nor git's list of them changed (D362)", { skip }, async () => {
  const p = await project();
  try {
    const copy = await copyWith(p, (work) => (writeFileSync(join(work, "a.txt"), "A\n"), rmSync(join(work, "b.txt")), writeFileSync(join(work, "sub.txt"), "new\n")));
    const lock = join(p.folder, ".git", "refs", "heads", "main.lock");
    const locked = async (args, options) => {
      if (args.includes("--ff-only")) writeFileSync(lock, "");
      const done = await git(args, options);
      rmSync(lock, { force: true });
      return done;
    };
    const said = await refused(p, () => bringIn(locked, copy, { folder: p.folder, message: "x" }), "move", []);
    assert.match(said.why, /cannot lock ref.*nothing in your folder was changed/);
    assert.equal(plain(join(p.folder, "a.txt")), "one\ntwo\nthree\n");
    const done = await bringIn(git, copy, { folder: p.folder, message: "x" });
    assert.equal(done.ok, true, done.why);
  } finally {
    p.done();
  }
});

test("the same work committed by the person's own hand is there already, and is never called the team's commit (D362)", { skip }, async () => {
  const p = await project();
  try {
    const copy = await copyWith(p, (work) => writeFileSync(join(work, "new.txt"), "new\n"));
    writeFileSync(join(p.folder, "new.txt"), "new\n");
    await sh(p.folder, "add", ".");
    await sh(p.folder, "commit", "--quiet", "-m", "mine");
    const said = await refused(p, () => bringIn(git, copy, { folder: p.folder, message: "x" }), "nothing");
    assert.match(said.why, /already has everything the copy changed/);
    assert.equal(said.commit, undefined);
  } finally {
    p.done();
  }
});

test("a folder that is gone is said in plain words, not as an exit code (D362)", { skip }, async () => {
  const gone = join(tmpdir(), "hermesona-no-such-folder");
  const done = await git(["status"], { cwd: gone });
  assert.equal(done.err, `The folder ${gone} is not there.`);
});

test("a picture changed on both sides, and a file one side deleted, are there twice or marked, and block Bring in until they are settled (D362)", { skip }, async () => {
  const p = await project();
  try {
    const picture = (last) => Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 1, 2, 3, last]);
    const name = "p\u{e4}.png";
    const beside = "p\u{e4}.from-main.png";
    writeFileSync(join(p.folder, name), picture(0));
    await sh(p.folder, "add", ".");
    await sh(p.folder, "commit", "--quiet", "-m", "picture");
    const copy = await copyWith(p, (work) => (writeFileSync(join(work, name), picture(1)), rmSync(join(work, "a.txt")), writeFileSync(join(work, "b.txt"), "the team's\n")));
    writeFileSync(join(p.folder, name), picture(2));
    writeFileSync(join(p.folder, "a.txt"), "one\ntwo\nmy third\n");
    await sh(p.folder, "rm", "--quiet", "b.txt");
    await sh(p.folder, "add", ".");
    await sh(p.folder, "commit", "--quiet", "-m", "mine");
    const clash = await refused(p, () => bringIn(git, copy, { folder: p.folder, message: "x" }), "conflict");
    assert.deepEqual([...clash.files].sort(), ["a.txt", "b.txt", name], "names as they are, not as git quotes them");
    const updated = await updateCopy(git, copy, { folder: p.folder });
    assert.equal(updated.ok, true, updated.why);
    assert.deepEqual([...updated.conflicts].sort(), ["a.txt", "b.txt", beside, name].sort());
    assert.deepEqual(updated.beside, [{ path: name, name: beside }], "only what is there twice, not what is marked inside");
    assert.deepEqual([readRaw(join(copy.workDir, name)).at(-1), readRaw(join(copy.workDir, beside)).at(-1)], [1, 2]);
    assert.equal(readFileSync(join(copy.workDir, "a.txt"), "utf8"), "<<<<<<< HEAD\n=======\none\ntwo\nmy third\n>>>>>>> main\n");
    assert.equal(readFileSync(join(copy.workDir, "b.txt"), "utf8"), "<<<<<<< HEAD\nthe team's\n=======\n>>>>>>> main\n");
    const now = { ...copy, base: updated.base };
    assert.deepEqual((await stillMarked(git, now, updated.conflicts)).sort(), ["a.txt", "b.txt", beside]);
    // Settled: one picture kept, one file taken, one deleted.
    rmSync(join(copy.workDir, beside));
    writeFileSync(join(copy.workDir, "a.txt"), "one\ntwo\nmy third\n");
    rmSync(join(copy.workDir, "b.txt"));
    assert.equal((await saveStep(git, now, "Step 2")).ok, true);
    assert.deepEqual(await stillMarked(git, now, updated.conflicts), []);
    const done = await bringIn(git, now, { folder: p.folder, message: "x" });
    assert.equal(done.ok, true, done.why);
    assert.deepEqual(done.files, [name]);
  } finally {
    p.done();
  }
});

test("a commit made at the same moment is never read as the team's, and never lost (D362)", { skip }, async () => {
  const p = await project();
  try {
    const copy = await copyWith(p, (work) => writeFileSync(join(work, "new.txt"), "new\n"));
    let head = null;
    const meanwhile = async (args, options) => {
      const done = await git(args, options);
      if (args.includes("merge-tree") && head === null) {
        writeFileSync(join(p.folder, "b.txt"), "committed just now\n");
        await sh(p.folder, "commit", "--quiet", "-am", "just now");
        head = await sh(p.folder, "rev-parse", "HEAD");
      }
      return done;
    };
    const said = await bringIn(meanwhile, copy, { folder: p.folder, message: "x" });
    assert.deepEqual([said.ok, said.code], [false, "moved_on"], said.why);
    assert.equal(await sh(p.folder, "rev-parse", "HEAD"), head);
    const done = await bringIn(git, copy, { folder: p.folder, message: "x" });
    assert.equal(done.ok, true, done.why);
    assert.deepEqual([await sh(p.folder, "rev-parse", "HEAD^"), await sh(p.folder, "show", "--name-only", "--format=", "HEAD"), readFileSync(join(p.folder, "b.txt"), "utf8")], [head, "new.txt", "committed just now\n"]);
  } finally {
    p.done();
  }
});

test("work that is in already is never committed twice, nor is an Undo; whether a cut-short move is in is seen by its commit (D362)", { skip }, async () => {
  const p = await project();
  try {
    const copy = await copyWith(p, (work) => writeFileSync(join(work, "new.txt"), "new\n"));
    const first = await bringIn(git, copy, { folder: p.folder, message: "x" });
    writeFileSync(join(p.folder, "b.txt"), "mine after it\n");
    await sh(p.folder, "commit", "--quiet", "-am", "after");
    const head = await sh(p.folder, "rev-parse", "HEAD");
    const again = await bringIn(git, copy, { folder: p.folder, message: "x" });
    assert.deepEqual([again.ok, again.code], [false, "nothing"], again.why);
    assert.equal(await sh(p.folder, "rev-parse", "HEAD"), head);
    const back = await undoBringIn(git, { folder: p.folder, commit: first.commit });
    assert.equal(back.ok, true, back.why);
    const twice = await undoBringIn(git, { folder: p.folder, commit: first.commit });
    assert.deepEqual([twice.ok, twice.already, twice.commit], [true, true, back.commit]);
    assert.equal((await afterMove(git, { folder: p.folder, branch: "main", head, commit: back.commit })).how, "in");
  } finally {
    p.done();
  }
});

// Only where this computer's git is set up for LFS already: nothing is
// installed, and a hook LFS may write goes to the throwaway repository's own.
const lfs = gitPath ? (await git(["config", "--get", "filter.lfs.process"], { cwd: tmpdir() })).code === 0 && (await git(["lfs", "version"], { cwd: tmpdir() })).code === 0 : false;
test("a file kept in Git LFS comes in with its content, and one whose content is nowhere is refused (D362)", { skip: skip || (lfs ? false : "git is not set up for LFS here") }, async () => {
  const p = await project();
  try {
    await sh(p.folder, "config", "core.hooksPath", ".git/hooks");
    writeFileSync(join(p.folder, ".gitattributes"), "*.bin filter=lfs diff=lfs merge=lfs -text\n");
    writeFileSync(join(p.folder, "one.bin"), Buffer.from([0, 1, 2]));
    await sh(p.folder, "add", ".");
    await sh(p.folder, "commit", "--quiet", "-m", "lfs");
    const copy = await copyWith(p, (work) => writeFileSync(join(work, "two.bin"), Buffer.from([0, 9, 9, 9])));
    assert.deepEqual([...readRaw(join(copy.workDir, "one.bin"))], [0, 1, 2]);
    const store = join(copy.gitDir, "lfs", "objects");
    renameSync(store, `${store}-aside`);
    await refused(p, () => bringIn(git, copy, { folder: p.folder, message: "x" }), "lfs", ["two.bin"]);
    rmSync(store, { recursive: true, force: true });
    renameSync(`${store}-aside`, store);
    const done = await bringIn(git, copy, { folder: p.folder, message: "x" });
    assert.equal(done.ok, true, done.why);
    assert.deepEqual([...readRaw(join(p.folder, "two.bin"))], [0, 9, 9, 9], "the content, not the pointer");
    assert.equal(await sh(p.folder, "status", "--porcelain"), "");
  } finally {
    p.done();
  }
});

test("a folder that belongs to another account of the computer is not called no repository (D362)", { skip }, async () => {
  const p = await project();
  try {
    const other = async (args, options) => (args[0] === "rev-parse" ? { code: 128, out: "", err: `fatal: detected dubious ownership in repository at '${p.folder}'\n` } : git(args, options));
    const read = await readFolder(other, p.folder);
    assert.equal(read.ok, false);
    assert.match(read.why, /belongs to another account of this computer/);
  } finally {
    p.done();
  }
});
