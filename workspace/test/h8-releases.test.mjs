// Updates of an installed Conclavier from the public releases (H8, D347).
// GitHub is a stand-in of this file, the setup is made-up bytes or Node
// itself, and every folder is a throwaway one: nothing leaves this computer
// and nothing is installed.

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { startSetup } from "../src/codex/process.mjs";
import { RELEASES, allowedSetupHost, createReleases, newerThan, notesOf, setupName } from "../src/upgrade/releases.mjs";
import { setupNotOpened } from "../src/upgrade/files.mjs";
import { withWorkspace } from "./support/helpers.mjs";

const REPO = "someone/Conclavier";
const SETUP = Buffer.from("made-up setup ".repeat(5000));
const sum = (bytes) => createHash("sha512").update(bytes).digest("hex");
const redirect = (to) => new Response(null, { status: 302, headers: { location: to } });

// GitHub as it answers: the release, and files that sit on another host of its own.
function github({ version = "1.1.0", release = {}, setup = SETUP, sha512 = sum(SETUP), size = SETUP.length, to = "https://release-assets.githubusercontent.com/file" } = {}) {
  const at = { version, release, setup, sha512, size, to, asked: [], down: false };
  at.fetch = async (url, options = {}) => {
    at.asked.push(url);
    if (at.down) throw new TypeError("fetch failed");
    const name = setupName(at.version);
    if (url === `https://api.github.com/repos/${REPO}/releases/latest`) return Response.json({ tag_name: `v${at.version}`, published_at: "2027-01-28T09:00:00Z", draft: false, prerelease: false, body: "## New\n- **Faster** start\n- See [the page](https://example.com)", assets: [{ name, size: at.size }], ...at.release });
    if (url === `https://github.com/${REPO}/releases/download/v${at.version}/${name}.sha512`) return redirect(`${at.to}.sha512`);
    if (url === `https://github.com/${REPO}/releases/download/v${at.version}/${name}`) return redirect(at.to);
    if (url === `${at.to}.sha512`) return new Response(`${at.sha512}  ${name}\n`);
    if (url === at.to) return new Response(at.setup);
    assert.fail(`nothing should ask for ${url} (${options.method ?? "GET"})`);
  };
  return at;
}

async function setUp(label, work, { hub = github(), version = "1.0.0", ...more } = {}) {
  await withWorkspace(label, async (workspace) => {
    // As the app keeps it: <data>/workspace/workspace.db.
    const dataDir = join(workspace.dir, "data");
    mkdirSync(join(dataDir, "workspace"), { recursive: true });
    const file = new DatabaseSync(join(dataDir, "workspace", "workspace.db"));
    file.exec("CREATE TABLE kept (what TEXT); INSERT INTO kept VALUES ('mine')");
    file.close();
    const { db, service } = workspace.open();
    const started = [];
    const quits = [];
    const make = (own = {}) => createReleases({ db, records: service.records, dataDir, version, repo: REPO, fetchImpl: hub.fetch, startProgram: async (given) => (started.push(given), { ok: true }), quit: () => quits.push(1), ...more, ...own });
    const events = () => db.all("SELECT type, summary FROM events WHERE type LIKE 'update.%' ORDER BY id");
    await work({ updates: make(), make, hub, db, dataDir, started, quits, events, folder: join(dataDir, "updates") });
  });
}
const shown = async (updates) => {
  await updates.look();
  return updates.page();
};

test("a build that names no public repository says so and asks nobody", () =>
  setUp("releases-none", async ({ updates, hub }) => {
    assert.equal(RELEASES, "kaharamamm/Conclavier", "the address every installed copy looks at");
    assert.equal((await updates.look()).code, "installed");
    assert.equal((await updates.update()).code, "installed");
    const page = await updates.page();
    assert.deepEqual([page.takes, page.why, page.version], [false, "This Conclavier was installed. Its updates come with the first release.", "1.0.0"]);
    assert.deepEqual([hub.asked.length, updates.view()], [0, null]);
  }, { repo: null }));

test("versions are compared by their numbers, and anything else is not newer", () => {
  assert.equal(newerThan("1.10.0", "1.9.9"), true);
  for (const [one, other] of [["1.0.0", "1.0.0"], ["1.0.0", "1.0.1"], ["2.0.0-beta", "1.0.0"], ["1.1", "1.0.0"], ["01.2.0", "1.0.0"], ["../1.2.0", "1.0.0"]]) assert.equal(newerThan(one, other), false, `${one} ${other}`);
  assert.deepEqual(notesOf("## New\n\n- **Faster** `start`\n1. See [the page](https://example.com) ![x](y.png)"), ["New", "Faster start", "1. See the page x"]);
  assert.deepEqual(["github.com", "release-assets.githubusercontent.com", "evilgithubusercontent.com", "github.com.evil.com", "api.github.com"].map(allowedSetupHost), [true, true, false, false, false]);
});

test("a look says what is out; Update fetches the setup, checks it, closes, copies the workspace and starts it; the new version says it opened", () =>
  setUp("releases-whole", async ({ updates, make, dataDir, started, quits, events, folder }) => {
    const page = await shown(updates);
    assert.deepEqual([page.count, page.next.version, page.next.bytes, page.notes], [1, "1.1.0", SETUP.length, ["New", "Faster start", "See the page"]]);
    assert.deepEqual(updates.view(), { count: 1, version: "1.1.0", failedBefore: false });
    assert.deepEqual(await updates.update(), { ok: true, closing: true });
    assert.equal(started.length, 0, "nothing is installed while Conclavier is open");
    assert.equal((await updates.update()).code, "updating");
    await new Promise((done) => setTimeout(done, 450));
    assert.equal(quits.length, 1);
    assert.equal(await updates.afterClose(), true);
    assert.deepEqual([started.length, started[0].command, started[0].args], [1, join(folder, "1.1.0", setupName("1.1.0")), ["--updated", "/S", "--force-run"]]);
    assert.equal(await updates.afterClose(), null, "once");
    const [backup] = readdirSync(join(dataDir, "workspace", "backups"));
    const copy = new DatabaseSync(join(dataDir, "workspace", "backups", backup), { readOnly: true });
    assert.equal(copy.prepare("SELECT what FROM kept").get().what, "mine");
    copy.close();
    mkdirSync(join(folder, "0.9.0"));
    mkdirSync(join(folder, "1.0.0"));
    writeFileSync(join(folder, "HOW TO GO BACK from 0.9.0.txt"), "old");
    const after = make({ version: "1.1.0" });
    assert.match(readFileSync(after.kept(), "utf8"), /from Conclavier 1\.1\.0 to 1\.0\.0[\s\S]*releases[\s\S]*workspace-before-update-1\.0\.0/);
    assert.equal(after.atStart(), 1);
    assert.equal(after.atStart(), 0, "said once");
    assert.deepEqual([(await after.page()).last.kind, (await after.page()).last.from, (await after.page()).goBack], ["opened", "1.0.0", true]);
    assert.deepEqual(readdirSync(folder).filter((name) => /^\d/.test(name)), ["1.0.0", "1.1.0"], "the setup before stays, an older one goes");
    assert.equal(existsSync(join(folder, "HOW TO GO BACK from 0.9.0.txt")), false);
    assert.deepEqual(events().map((one) => one.type), ["update.started", "update.opened"]);
  }));

test("a setup that did not finish is said, and the same version goes on", () =>
  setUp("releases-unfinished", async ({ updates, make, events }) => {
    await shown(updates);
    await updates.update();
    await updates.afterClose();
    // Opened by hand while the setup works: nothing is said yet, and no second update.
    const early = make();
    assert.equal(early.atStart(), 0);
    await shown(early);
    assert.equal((await early.update()).code, "updating");
    const late = make({ now: () => Date.now() + 6 * 60_000 });
    assert.equal(late.atStart(), 1);
    assert.equal((await late.page()).goBack, false, "there is nothing to go back from");
    assert.match(events().at(-1).summary, /was not put in: its setup did not finish\. You still have 1\.0\.0/);
  }));

for (const [what, change, words] of [
  ["whose SHA-512 differs", { sha512: sum(Buffer.from("another")) }, /not the one its release names/],
  ["that is larger than its release says", { size: 100 }, /larger than its release says/],
  ["that was cut short", { size: SETUP.length + 1 }, /not the one its release names/],
  ["whose release names no SHA-512", { sha512: "none" }, /does not name its SHA-512/],
  ["on a host that is not GitHub's", { to: "https://example.com/file" }, /another place/],
  ["that is not on HTTPS", { to: "http://release-assets.githubusercontent.com/file" }, /another place/],
]) test(`a setup ${what} is not kept, and nothing closes`, () =>
  setUp("releases-bad", async ({ updates, quits, folder, started, events }) => {
    await shown(updates);
    const reply = await updates.update();
    assert.equal(reply.code, "setup");
    assert.match(reply.message, words);
    assert.match(reply.message, /Nothing was changed\.$/);
    assert.deepEqual([quits.length, started.length, events().length, await updates.afterClose()], [0, 0, 0, null]);
    assert.deepEqual(existsSync(join(folder, "1.1.0")) ? readdirSync(join(folder, "1.1.0")) : [], []);
    assert.equal((await updates.page()).updating, false, "it can be pressed again");
  }, { hub: github(change) }));

test("no connection, no release yet, a test release, and an older one: nothing to update to", () =>
  setUp("releases-nothing", async ({ updates, hub }) => {
    hub.down = true;
    assert.equal((await shown(updates)).failed, "Could not look: no connection to GitHub.");
    assert.equal((await updates.update()).code, "stale");
    hub.down = false;
    hub.release = { prerelease: true };
    assert.match((await shown(updates)).failed, /no version/);
    hub.release = {};
    hub.version = "0.9.0";
    const page = await shown(updates);
    assert.deepEqual([page.count, page.next, page.failed, updates.view()], [0, null, null, null]);
    assert.equal((await updates.update()).code, "newest");
    hub.version = "1.1.0";
    hub.release = { assets: [] };
    assert.match((await shown(updates)).failed, /no setup for Windows/);
  }));

test("Update is for the version that was shown, and waits for what still works", () =>
  setUp("releases-shown", async ({ updates, hub }) => {
    await shown(updates);
    hub.version = "1.2.0";
    await updates.look();
    assert.equal((await updates.update()).code, "stale");
    await updates.page();
    updates.useImporting(() => true);
    assert.equal((await updates.update()).code, "busy");
    assert.equal(hub.asked.some((url) => url.includes("/download/")), false, "nothing was fetched");
  }));

test("a version that did not open the workspace says how to go back, and is not offered again as if nothing had been", () =>
  setUp("releases-not-opened", async ({ updates, make, dataDir, events }) => {
    await shown(updates);
    await updates.update();
    await updates.afterClose();
    assert.equal(setupNotOpened(dataDir, "1.0.0"), null, "only the version that was just installed");
    const told = setupNotOpened(dataDir, "1.1.0");
    assert.deepEqual([told.before, existsSync(told.note)], ["1.0.0", true]);
    const back = make();
    assert.equal(back.atStart(), 1);
    assert.match(events().at(-1).summary, /1\.1\.0 did not open your workspace, and you went back to 1\.0\.0/);
    await shown(back);
    assert.equal(back.view().failedBefore, true);
  }));

test("the app closed during the download, or one with a workspace of its own: no setup is started", () =>
  setUp("releases-closing", async ({ updates, make, started }) => {
    await shown(updates);
    const pressed = updates.update();
    updates.stop();
    assert.equal((await pressed).code, "closing");
    assert.deepEqual([await updates.afterClose(), started.length], [null, 0]);
    const own = make({ elsewhere: true });
    await shown(own);
    assert.equal((await own.update()).code, "elsewhere");
  }));

test("a release without the v, and a repository that got another name", () =>
  setUp("releases-named", async ({ updates, make, hub }) => {
    hub.release = { tag_name: "1.1.0" };
    assert.match((await shown(updates)).failed, /no version/);
    hub.release = {};
    const moved = make({ fetchImpl: (url, options) => (url.includes("/repos/") && !url.includes("moved") ? redirect("https://api.github.com/repos/moved") : url.endsWith("moved") ? hub.fetch(`https://api.github.com/repos/${REPO}/releases/latest`) : hub.fetch(url, options)) });
    assert.equal((await shown(moved)).next.version, "1.1.0");
    const away = make({ fetchImpl: async () => redirect("https://example.com/latest") });
    assert.match((await shown(away)).failed, /another place/);
  }));

test("without a copy of the workspace, or with a setup changed after its check, nothing is installed", () =>
  setUp("releases-guard", async ({ updates, make, dataDir, started, folder, events }) => {
    await shown(updates);
    await updates.update();
    writeFileSync(join(folder, "1.1.0", setupName("1.1.0")), "another");
    assert.equal(await updates.afterClose(), false, "the app opens again and says so");
    assert.equal(make().atStart(), 1);
    assert.match(events().at(-1).summary, /changed after it was checked/);
    const again = make();
    await shown(again);
    assert.equal((await again.update()).ok, true, "a setup that is not the one is fetched again");
    writeFileSync(join(dataDir, "workspace", "workspace.db"), "");
    assert.equal(await again.afterClose(), false);
    assert.equal(started.length, 0);
  }));

test("the setup goes on by itself once it is started, and one that cannot start is said", () =>
  setUp("releases-start", async ({ dataDir }) => {
    const mark = join(dataDir, "ran.txt");
    assert.deepEqual(await startSetup({ command: process.execPath, args: ["-e", `require("fs").writeFileSync(${JSON.stringify(mark)}, "ran")`], env: process.env }), { ok: true });
    for (let i = 0; i < 100 && !existsSync(mark); i += 1) await new Promise((done) => setTimeout(done, 50));
    assert.equal(existsSync(mark), true);
    assert.deepEqual(await startSetup({ command: join(dataDir, "none.exe"), args: [], env: process.env }), { ok: false, why: "ENOENT" });
  }));
