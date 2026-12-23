// H7, a push on the person's press (D313): what would be sent, held in the
// main process; the push of exactly that, only a fast forward, read back;
// refused with nothing sent where anything moved on. Against real git, in
// throwaway folders, with a bare repository of this test as the remote.
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { createCopies } from "../src/projects/copies.mjs";
import { createGit, findGit, pushNow, pushPlan, shownRemote } from "../src/projects/git.mjs";
import { withWorkspace } from "./support/helpers.mjs";

const skip = findGit() ? false : "git is not installed here";
const { git } = createGit();

async function sh(cwd, ...args) {
  const done = await git(args, { cwd });
  assert.equal(done.code, 0, `git ${args.join(" ")}: ${done.err}`);
  return done.out.trim();
}

// A remote (bare), the person's folder cloned from it, and another clone that
// stands for someone else pushing to the same remote.
async function repos(dir) {
  const remote = join(dir, "remote.git");
  mkdirSync(remote, { recursive: true });
  await sh(remote, "init", "--quiet", "--bare", "-b", "main");
  const seed = join(dir, "seed");
  mkdirSync(seed);
  await sh(seed, "init", "--quiet", "-b", "main");
  await sh(seed, "config", "user.name", "Person");
  await sh(seed, "config", "user.email", "person@example.invalid");
  writeFileSync(join(seed, "a.txt"), "one\n");
  await sh(seed, "add", ".");
  await sh(seed, "commit", "--quiet", "-m", "first");
  await sh(seed, "push", "--quiet", remote, "main");
  const folder = join(dir, "folder");
  await sh(dir, "clone", "--quiet", remote, folder);
  await sh(folder, "config", "user.name", "Person");
  await sh(folder, "config", "user.email", "person@example.invalid");
  const commit = async (where, name, text, message) => {
    writeFileSync(join(where, name), text);
    await sh(where, "add", ".");
    await sh(where, "commit", "--quiet", "-m", message);
    return sh(where, "rev-parse", "HEAD");
  };
  return { remote, seed, folder, commit };
}

test("an address is shown without a user name or a password", () => {
  assert.equal(shownRemote("https://someone:secret@github.com/a/b.git"), "https://github.com/a/b.git");
  assert.equal(shownRemote("https://token@github.com/a/b.git"), "https://github.com/a/b.git");
  assert.equal(shownRemote("git@github.com:a/b.git"), "git@github.com:a/b.git");
  assert.equal(shownRemote("C:\\remote.git"), "C:\\remote.git");
});

test("what a push would send: the commits ahead of the remote's branch, and the push of exactly those, read back", { skip }, async () => {
  await withWorkspace("push-plan", async ({ dir }) => {
    const r = await repos(dir);
    const before = await pushPlan(git, r.folder);
    assert.equal(before.ok, true);
    assert.equal(before.upToDate, true);
    assert.deepEqual(before.commits, []);
    const one = await r.commit(r.folder, "b.txt", "bee\n", "add b");
    const two = await r.commit(r.folder, "c.txt", "sea\n", "add c");
    const plan = await pushPlan(git, r.folder);
    assert.equal(plan.ok, true);
    assert.deepEqual([plan.remote, plan.branch, plan.remoteBranch, plan.head], ["origin", "main", "main", two]);
    assert.deepEqual(plan.commits.map((commit) => [commit.sha, commit.subject]), [[two, "add c"], [one, "add b"]]);
    const done = await pushNow(git, r.folder, plan);
    assert.deepEqual([done.ok, done.confirmed, done.there], [true, true, two]);
    assert.equal(await sh(r.remote, "rev-parse", "refs/heads/main"), two);
    assert.equal((await sh(r.remote, "tag", "--list")), "");
    // Pushed once: the same plan again sends nothing.
    assert.equal((await pushNow(git, r.folder, plan)).code, "moved_on");
    assert.equal((await pushPlan(git, r.folder)).upToDate, true);
  });
});

test("nothing is sent where the branch moved on, where the remote has commits the branch lacks, or where there is no remote", { skip }, async () => {
  await withWorkspace("push-refused", async ({ dir }) => {
    const r = await repos(dir);
    await r.commit(r.folder, "b.txt", "bee\n", "add b");
    const plan = await pushPlan(git, r.folder);
    await r.commit(r.folder, "c.txt", "sea\n", "add c after looking");
    const moved = await pushNow(git, r.folder, plan);
    assert.deepEqual([moved.ok, moved.code, moved.sent ?? false], [false, "moved_on", false]);
    const first = await sh(r.remote, "rev-parse", "refs/heads/main");
    // Someone else pushed in between: the person's branch is not ahead.
    await r.commit(r.seed, "d.txt", "dee\n", "theirs");
    await sh(r.seed, "push", "--quiet", r.remote, "main");
    const behind = await pushPlan(git, r.folder);
    assert.deepEqual([behind.ok, behind.code], [false, "behind"]);
    assert.match(behind.why, /pull/);
    assert.notEqual(await sh(r.remote, "rev-parse", "refs/heads/main"), first);
    // A folder with no remote.
    const lone = join(dir, "lone");
    mkdirSync(lone);
    await sh(lone, "init", "--quiet", "-b", "main");
    await r.commit(lone, "x.txt", "x\n", "x");
    assert.equal((await pushPlan(git, lone)).code, "no_remote");
  });
});

test("a branch the remote does not have yet goes to origin under its own name, with only the commits no remote branch has", { skip }, async () => {
  await withWorkspace("push-new", async ({ dir }) => {
    const r = await repos(dir);
    await sh(r.folder, "switch", "--quiet", "-c", "feature");
    const mine = await r.commit(r.folder, "f.txt", "eff\n", "feature work");
    const plan = await pushPlan(git, r.folder);
    assert.deepEqual([plan.ok, plan.remote, plan.remoteBranch, plan.there], [true, "origin", "feature", null]);
    assert.deepEqual(plan.commits.map((commit) => commit.sha), [mine]);
    const done = await pushNow(git, r.folder, plan);
    assert.equal(done.confirmed, true);
    assert.equal(await sh(r.remote, "rev-parse", "refs/heads/feature"), mine);
  });
});

test("Push sends only what Look showed, by its token, once; it is on record before git starts and says how it ended", { skip }, async () => {
  await withWorkspace("push-service", async (workspace) => {
    const r = await repos(workspace.dir);
    const { db, service } = workspace.open();
    const projectId = service.createProject({ name: "Calc" }).id;
    const copies = createCopies({ db, records: service.records, git, root: join(workspace.dir, "copies"), forbidden: [] });
    assert.equal((await copies.link({ projectId, path: r.folder })).ok, true);
    const up = await copies.pushLook({ projectId });
    assert.deepEqual([up.ok, up.upToDate, up.token], [true, true, null]);
    const head = await r.commit(r.folder, "b.txt", "bee\n", "add b");
    const look = await copies.pushLook({ projectId });
    assert.deepEqual([look.ok, look.remote, look.branch, look.head, look.commits.length], [true, "origin", "main", head.slice(0, 7), 1]);
    assert.equal(typeof look.token, "string");
    // A token nobody was given sends nothing.
    assert.equal((await copies.pushGo({ token: "made-up" })).code, "stale");
    assert.equal((await copies.pushGo({ token: undefined })).code, "stale");
    const done = await copies.pushGo({ token: look.token });
    assert.deepEqual([done.ok, done.confirmed], [true, true]);
    assert.match(done.message, /read back/);
    assert.equal(await sh(r.remote, "rev-parse", "refs/heads/main"), head);
    // Used once.
    assert.equal((await copies.pushGo({ token: look.token })).code, "stale");
    const rows = db.all("SELECT state, to_commit, commits_json FROM pushes WHERE project_id = ?", projectId);
    assert.deepEqual(rows.map((row) => [row.state, row.to_commit, JSON.parse(row.commits_json)]), [["pushed", head, [head]]]);
    const types = db.all("SELECT type FROM events WHERE project_id = ? AND type LIKE 'project.push%' ORDER BY rowid", projectId).map((row) => row.type);
    assert.deepEqual(types, ["project.push_sending", "project.push_pushed"]);
    assert.throws(() => db.run("DELETE FROM pushes"), /never deleted/);
    // A look, then the branch moves on: refused, nothing sent, on record as not sent.
    await r.commit(r.folder, "c.txt", "sea\n", "add c");
    const second = await copies.pushLook({ projectId });
    await r.commit(r.folder, "d.txt", "dee\n", "add d");
    const late = await copies.pushGo({ token: second.token });
    assert.deepEqual([late.ok, late.code, late.sent], [false, "moved_on", false]);
    assert.equal(await sh(r.remote, "rev-parse", "refs/heads/main"), head);
    assert.equal(db.get("SELECT state FROM pushes ORDER BY created_at DESC, rowid DESC LIMIT 1").state, "not_sent");
    // Closed while git was pushing: not known, said so at the next start.
    db.run("UPDATE pushes SET state = 'sending' WHERE state = 'not_sent'");
    await copies.recover();
    assert.equal(db.get("SELECT state FROM pushes ORDER BY created_at DESC, rowid DESC LIMIT 1").state, "not_known");
  });
});
