// Updates of Conclavier from GitHub's main (H8, D332, D333), the app's side:
// the look, and what Update refuses, asks for and keeps. Real git in throwaway
// folders, where a bare repository stands for GitHub; npm is a stand-in of
// this file. Nothing leaves this computer, and no Electron is started. The
// starter's side is in h8-updates-starter.test.mjs.

import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { runStarter } from "../start.mjs";
import { ACTIONS } from "../src/shell/actions.mjs";
import { hasPending, packagesNext, readNext, readPending, writePending } from "../src/upgrade/files.mjs";
import { createUpdates, fetchPackages } from "../src/upgrade/update.mjs";
import { withWorkspace } from "./support/helpers.mjs";
import { git, launcher, places, publish, put, read, sh, skip, sleep, workspaceOf } from "./support/updates.mjs";

async function setUp(work, { packages, state = "starter", ...more } = {}) {
  const base = mkdtempSync(join(tmpdir(), "hermesona-updates-"));
  try {
    const at = await places(base);
    await withWorkspace("updates", async (workspace) => {
      const { db, service } = workspace.open();
      const quits = [];
      const updates = createUpdates({ db, records: service.records, git, folder: at.copy, state: state && join(base, state), dataDir: join(base, "data"), quit: () => quits.push(1), packages: packages ?? (async () => assert.fail("no packages were to be fetched")), ...more });
      await work({ ...at, base, db, service, updates, quits, state: state && join(base, state) });
    });
  } finally {
    rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
}

test("a look says how many changes GitHub's main has, newest first, and changes no file", { skip }, async () => {
  await setUp(async ({ dev, copy, updates }) => {
    assert.equal(updates.view(), null, "nothing is said before a look");
    assert.equal((await updates.page()).count, null);
    assert.deepEqual(await updates.look(), { ok: true, count: 0 });
    assert.equal(updates.view(), null, "the newest version says nothing on the start screen");
    await publish(dev, "One", { "workspace/app.mjs": "export const v = 2;\n" });
    await publish(dev, "Two", { "workspace/more.mjs": "export {};\n" });
    const [first, second] = await Promise.all([updates.look(), updates.look()]);
    assert.deepEqual([first, second], [{ ok: true, count: 2 }, { ok: true, count: 2 }], "a second press waits for the first look");
    const page = await updates.page();
    assert.deepEqual([page.takes, page.branch, page.count, page.failed], [true, "main", 2, null]);
    assert.deepEqual(page.changes.map((one) => one.subject), ["Two", "One"]);
    assert.ok(page.lookedAt);
    assert.deepEqual(updates.view(), { count: 2, failedBefore: false });
    assert.equal(read(copy, "workspace/app.mjs"), "export const v = 1;\n");
  });
});

test("only a copy on main takes updates: another branch, an installed app and a try do not look", { skip }, async () => {
  await setUp(async ({ copy, base, db, service, updates }) => {
    await sh(copy, "checkout", "--quiet", "-b", "work");
    assert.equal((await updates.look()).code, "branch");
    const page = await updates.page();
    assert.equal(page.takes, false);
    assert.match(page.why, /branch work/);
    const made = (more) => createUpdates({ db, records: service.records, git, folder: copy, state: null, dataDir: base, ...more });
    assert.equal((await made({ folder: base }).look()).code, "installed");
    assert.equal((await made({ trial: true }).look()).code, "trial");
  });
});

test("a look that cannot reach GitHub says so, and keeps what the last one found", { skip }, async () => {
  await setUp(async ({ dev, hub, copy, updates }) => {
    await publish(dev, "One", { "workspace/app.mjs": "export const v = 2;\n" });
    await updates.look();
    await sh(copy, "remote", "set-url", "origin", `${hub}-gone`);
    const seen = await updates.look();
    assert.deepEqual([seen.ok, seen.code], [false, "unreachable"]);
    const page = await updates.page();
    assert.match(page.failed, /^Could not look:/);
    assert.equal(page.count, 1);
  });
});

test("Update refuses what would lose something, and changes nothing", { skip }, async () => {
  await setUp(async ({ dev, copy, db, service, updates, quits, state }) => {
    const refused = async (code, words) => {
      const done = await updates.update();
      assert.deepEqual([done.ok, done.code], [false, code]);
      assert.match(done.message, words);
      assert.equal(hasPending(state), false);
    };
    await refused("stale", /Look again/);
    await updates.look();
    await refused("newest", /newest/);
    await publish(dev, "One", { "workspace/app.mjs": "export const v = 2;\n" });
    await updates.look();
    await refused("stale", /something newer/);
    await updates.page();

    // An edited file.
    put(copy, "workspace/app.mjs", "export const v = 'mine';\n");
    await refused("edited", /workspace\/app\.mjs/);
    assert.equal(read(copy, "workspace/app.mjs"), "export const v = 'mine';\n");
    await sh(copy, "checkout", "--quiet", "--", ".");

    // Something at work.
    let importing = true;
    updates.useImporting(() => importing);
    await refused("busy", /brought in/);
    importing = false;

    // A commit of its own: the look before it no longer holds, and the next names it.
    put(copy, "workspace/own.mjs", "export {};\n");
    await sh(copy, "add", ".");
    await sh(copy, "commit", "--quiet", "-m", "My own upgrade");
    await refused("stale", /Look again/);
    await updates.look();
    await refused("own_commits", /My own upgrade/);
    assert.equal(updates.view(), null, "the start screen does not offer what would be refused");
    await sleep(500);
    assert.equal(quits.length, 0);
    assert.equal(db.get("SELECT count(*) AS n FROM events WHERE type LIKE 'update.%'").n, 0);
  });
});

test("without its starter it looks, and Update says why it cannot restart", { skip }, async () => {
  await setUp(
    async ({ dev, updates }) => {
      await publish(dev, "One", { "workspace/app.mjs": "export const v = 2;\n" });
      await updates.look();
      const done = await updates.update();
      assert.equal(done.code, "no_starter");
      assert.match(done.message, /npm start/);
    },
    { state: null },
  );
});

test("Update asks the starter for exactly the commit that was shown, and closes; new packages are fetched first", { skip }, async () => {
  const fetched = [];
  let works = false;
  await setUp(
    async ({ dev, copy, updates, quits, state }) => {
      const before = await sh(copy, "rev-parse", "HEAD");
      const after = await publish(dev, "New packages", { "workspace/package-lock.json": '{ "lock": 2 }\n' });
      await updates.look();
      await updates.page();
      const failed = await updates.update();
      assert.equal(failed.code, "packages");
      assert.match(failed.message, /no network.*Nothing was changed/);
      assert.equal(existsSync(packagesNext(copy, after)), false, "what was half fetched is taken away");
      assert.equal(hasPending(state), false);

      works = true;
      // One published after the look is not brought in unseen.
      await publish(dev, "Later", { "workspace/later.mjs": "export {};\n" });
      assert.deepEqual(await updates.update(), { ok: true, closing: true });
      assert.equal((await updates.update()).code, "updating");
      assert.deepEqual(readPending(state), { repo: copy, dataDir: readPending(state).dataDir, before, after, copyId: "", title: "", kind: "update", packages: true });
      assert.deepEqual(readNext(state), { kind: "restart" });
      assert.deepEqual(fetched, ['{ "lock": 2 }\n', '{ "lock": 2 }\n']);
      assert.equal(await sh(copy, "rev-parse", "HEAD"), before, "the folder moves only once Conclavier is closed");
      assert.equal(read(copy, "workspace/node_modules/part.txt"), "old packages\n");
      await sleep(500);
      assert.equal(quits.length, 1);
    },
    {
      packages: async ({ folder }) => {
        fetched.push(readFileSync(join(folder, "package-lock.json"), "utf8"));
        if (!works) return { ok: false, why: "no network" };
        put(folder, "node_modules/part.txt", "new packages\n");
        return { ok: true };
      },
    },
  );
});

test("a commit found by a look the person has not seen yet is never brought in, and a run that began meanwhile stops it", { skip }, async () => {
  let began = () => {};
  await setUp(
    async ({ dev, copy, updates, quits, state }) => {
      await publish(dev, "Shown", { "workspace/app.mjs": "export const v = 2;\n" });
      await updates.look();
      await updates.page();
      await publish(dev, "Not shown", { "workspace/package-lock.json": '{ "lock": 2 }\n' });
      const again = updates.look();
      const done = await updates.update();
      await again;
      assert.deepEqual([done.ok, done.code], [false, "stale"]);
      assert.equal(hasPending(state), false);
      await updates.page();
      let working = false;
      updates.useImporting(() => working);
      began = () => (working = true);
      const busy = await updates.update();
      assert.deepEqual([busy.ok, busy.code], [false, "busy"]);
      assert.equal(hasPending(state), false);
      await sleep(500);
      assert.equal(quits.length, 0);
      assert.equal(read(copy, "workspace/app.mjs"), "export const v = 1;\n");
    },
    { packages: async ({ folder }) => (put(folder, "node_modules/part.txt", "new packages\n"), began(), { ok: true }) },
  );
});

test("packages are fetched with the npm beside Node, and Electron's program after it", async () => {
  const base = mkdtempSync(join(tmpdir(), "hermesona-npm-"));
  try {
    const node = join(base, "node", "node.exe");
    assert.match((await fetchPackages({ folder: base, node: null })).why, /npm was not found/);
    put(base, "node/node.exe", "");
    put(base, "node/node_modules/npm/bin/npm-cli.js", "");
    const calls = [];
    const run = async (given) => {
      calls.push([given.command, given.args.at(-1), given.cwd]);
      if (calls.length === 1) put(base, "into/node_modules/electron/install.js", "");
      return { code: 0, out: "", err: "" };
    };
    assert.deepEqual(await fetchPackages({ folder: join(base, "into"), node, run, env: {} }), { ok: true });
    assert.deepEqual(calls, [[node, "--no-fund", join(base, "into")], [node, join(base, "into", "node_modules", "electron", "install.js"), join(base, "into")]]);
    const bad = await fetchPackages({ folder: base, node, env: {}, run: async () => ({ code: 1, out: "", err: "npm error network\n" }) });
    assert.match(bad.why, /npm error network/);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test("the app keeps what the starter saw, shows it, and names an update that did not open", { skip }, async () => {
  await setUp(async ({ dev, copy, base, updates, state, db }) => {
    const before = await sh(copy, "rev-parse", "HEAD");
    const after = await publish(dev, "Broken", { "workspace/app.mjs": "export const v = 2;\n" });
    await updates.look();
    writePending(state, { kind: "update", repo: copy, dataDir: join(base, "data"), before, after, packages: false });
    workspaceOf(join(base, "data"), 1);
    const app = launcher((n) => n > 0);
    assert.equal(await runStarter({ state, launchApp: app.launch, launchCopy: null, git, waitMs: 1_000, log: () => {} }), 0);
    assert.equal(updates.atStart(), 1);
    assert.equal(updates.atStart(), 0, "a note is read once");
    const { last } = await updates.page();
    assert.deepEqual([last.kind, last.from, last.to], ["went_back", before.slice(0, 7), after.slice(0, 7)]);
    assert.deepEqual(updates.view(), { count: 1, failedBefore: true });
    await publish(dev, "Mended", { "workspace/app.mjs": "export const v = 3;\n" });
    await updates.look();
    assert.deepEqual(updates.view(), { count: 2, failedBefore: false }, "a newer version is offered as any other");
    assert.match(db.get("SELECT summary FROM events WHERE type = 'update.went_back'").summary, /went back to/);
  });
});

test("the page names no commit, address or path of an update", async () => {
  const calls = [];
  const shell = { updates: { page: (...given) => calls.push(["page", given]), look: (...given) => calls.push(["look", given]), update: (...given) => calls.push(["update", given]) } };
  const input = { commit: "a".repeat(40), repo: "C:\\x" };
  await ACTIONS.updatesPage.run(null, input, shell);
  await ACTIONS.lookForUpdate.run(null, input, shell);
  await ACTIONS.updateConclavier.run(null, input, shell);
  assert.deepEqual(calls, [["page", []], ["look", []], ["update", []]]);
});
