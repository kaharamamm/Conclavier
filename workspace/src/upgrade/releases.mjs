// Updates of an installed Conclavier, from the public repository's releases
// (H8, D336, D347). A copy that runs from its folder has update.mjs instead;
// both give the window the same functions.
//
//   Look     the newest release's name, date, size and notes from GitHub's own
//            address for them, once when the window has opened and on the
//            person's press. A test release is never the newest one.
//   Update   the person's press, for exactly the version they were shown. The
//            setup is fetched while Conclavier is open and kept only if it has
//            the size and the SHA-512 the release names. Then the app closes,
//            copies the workspace, looks at the setup once more and starts it;
//            the setup installs and opens Conclavier again.
//
// What holds:
//   - This is the one file that fetches a setup, from github.com and the hosts
//     GitHub keeps release files on, over HTTPS; every step on is looked at.
//   - The address is made from RELEASES and the version, never read from an
//     answer. The page names no version, address or path.
//   - Only a newer version, never an older one. Refused while something works.
//   - The setup before and every copy of the workspace are kept, with a note
//     that says how to go back. The setup is not signed: its SHA-512 says that
//     it is whole, not who made it.

import { createHash } from "node:crypto";
import { createReadStream, createWriteStream, existsSync, mkdirSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { finished } from "node:stream/promises";
import { programEnvironment, startSetup } from "../codex/process.mjs";
import { whatWorks } from "./busy.mjs";
import { copyWorkspace, goBackFile, readSetupPending, setupPendingFile, writeSetupPending } from "./files.mjs";

// The public repository, "owner/name".
export const RELEASES = "kaharamamm/Conclavier";

const LOOK_MS = 30_000;
const SETUP_MS = 60 * 60_000;
const MOST_SETUP = 1024 * 1024 * 1024;
const MOST_TEXT = 1024 * 1024;
const MOST_STEPS = 5;
// How long a setup may be at work before a start of the same version means that it did not finish.
const SETUP_WORKS_MS = 5 * 60_000;
const VERSION = /^(0|[1-9]\d{0,4})\.(0|[1-9]\d{0,4})\.(0|[1-9]\d{0,4})$/;
const HEADERS = { "user-agent": "Conclavier" };
export const setupName = (version) => `Conclavier-Setup-${version}.exe`;
// GitHub's own hosts for release files, and no other.
export const allowedSetupHost = (host) => host === "github.com" || host.endsWith(".githubusercontent.com");
const apiHost = (host) => host === "api.github.com";

export function newerThan(one, other) {
  const [a, b] = [one, other].map((version) => VERSION.exec(version)?.slice(1).map(Number));
  if (!a || !b) return false;
  const at = a.findIndex((part, index) => part !== b[index]);
  return at >= 0 && a[at] > b[at];
}
// A release's notes as plain lines: no links followed, nothing drawn.
export const notesOf = (body) =>
  String(body ?? "")
    .split(/\r?\n/)
    .map((line) => line.replace(/^\s*(#{1,6}|[-*+])\s+/, "").replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1").replace(/[*_`]{1,3}/g, "").trim())
    .filter(Boolean)
    .slice(0, 40)
    .map((line) => line.slice(0, 200));

export function createReleases({ db, records, dataDir, version, elsewhere = false, trial = false, repo = RELEASES, fetchImpl = globalThis.fetch, startProgram = startSetup, quit = () => {}, tell = () => {}, now = Date.now, log = () => {} }) {
  const folder = join(dataDir, "updates");
  // The app closes by itself, not for an update: a download that still runs is dropped.
  const closing = new AbortController();
  // What the last look found; kept while the app is open.
  let found = null;
  let shown = null;
  let looking = null;
  let updating = null; // { version, got, total } while a setup is fetched
  let leaving = null; // the setup to start once the app has closed
  let importing = () => false;

  const say = (type, actor, summary, data) => records.tx(() => records.event({ actor, type, summary, data }));
  const stamp = () => new Date(now()).toISOString();
  const takes = () => !trial && typeof repo === "string" && VERSION.test(version);
  const why = () => (trial ? "This is a try of an upgrade." : "This Conclavier was installed. Its updates come with the first release.");
  const setupOf = (of) => join(folder, of, setupName(of));

  async function text(url) {
    // A repository that got another name is found by the way GitHub points to.
    const answer = await reach(url, AbortSignal.timeout(LOOK_MS), { allowed: apiHost, headers: { ...HEADERS, accept: "application/vnd.github+json" } });
    const said = await answer.text();
    if (said.length > MOST_TEXT) throw new Error("GitHub's answer was too long");
    return said;
  }

  async function lookNow() {
    if (!takes()) return { ok: false, code: trial ? "trial" : "installed", message: why() };
    const at = stamp();
    try {
      const release = JSON.parse(await text(`https://api.github.com/repos/${repo}/releases/latest`));
      const next = /^v(.+)$/.exec(String(release?.tag_name ?? ""))?.[1] ?? "";
      if (!VERSION.test(next) || release.draft || release.prerelease) throw new Error("the newest release has no version Conclavier can read");
      const setup = (Array.isArray(release.assets) ? release.assets : []).find((asset) => asset?.name === setupName(next));
      if (newerThan(next, version) && !(Number.isSafeInteger(setup?.size) && setup.size > 0 && setup.size <= MOST_SETUP)) throw new Error(`version ${next} has no setup for Windows yet`);
      found = { at, failed: null, version: next, published: typeof release.published_at === "string" ? release.published_at : null, bytes: setup?.size ?? null, notes: notesOf(release.body) };
      return { ok: true, count: newerThan(next, version) ? 1 : 0 };
    } catch (error) {
      const offline = error?.status === undefined && (error?.name === "TimeoutError" || error?.name === "TypeError");
      const failed = error?.status === 404 ? "There is no release yet." : offline ? "Could not look: no connection to GitHub." : `Could not look: ${String(error?.message ?? error).slice(0, 200)}.`;
      found = { ...(found ?? {}), at, failed };
      return { ok: false, code: "unreachable", message: failed };
    }
  }
  // One look at a time; a second press waits for the first.
  function look() {
    if (updating) return Promise.resolve({ ok: false, code: "updating", message: "An update is being put in." });
    looking ??= lookNow().finally(() => {
      looking = null;
      tell();
    });
    return looking;
  }

  // The answer for one file of a release, each step on looked at first.
  async function reach(url, signal, { allowed = allowedSetupHost, headers = HEADERS } = {}) {
    let next = new URL(url);
    for (let step = 0; step <= MOST_STEPS; step += 1) {
      if (next.protocol !== "https:" || next.username || next.port || !allowed(next.hostname)) throw new Error("GitHub pointed to another place");
      const answer = await fetchImpl(next.href, { headers, redirect: "manual", signal });
      if (answer.status < 300 || answer.status > 399) {
        if (!answer.ok) throw Object.assign(new Error(`GitHub answered ${answer.status}`), { status: answer.status });
        return answer;
      }
      await answer.body?.cancel?.();
      next = new URL(answer.headers.get("location") ?? "", next);
    }
    throw new Error("GitHub sent it around too often");
  }
  const addressOf = (of, name) => `https://github.com/${repo}/releases/download/v${of}/${name}`;
  async function sumOf(path) {
    const hash = createHash("sha512");
    for await (const chunk of createReadStream(path)) hash.update(chunk);
    return hash.digest("hex");
  }

  // The setup of `next`, whole and the one its release names, or an error.
  async function fetchSetup({ version: next, bytes }) {
    const signal = AbortSignal.any([AbortSignal.timeout(SETUP_MS), closing.signal]);
    const named = (await (await reach(addressOf(next, `${setupName(next)}.sha512`), signal)).text()).slice(0, 400);
    const sha512 = /^([0-9a-f]{128})(?:\s|$)/i.exec(named.trim())?.[1].toLowerCase();
    if (!sha512) throw new Error("its release does not name its SHA-512");
    const path = setupOf(next);
    if (existsSync(path) && (await sumOf(path)) === sha512) return { path, sha512 };
    mkdirSync(join(folder, next), { recursive: true });
    const part = `${path}.part`;
    const answer = await reach(addressOf(next, setupName(next)), signal);
    const hash = createHash("sha512");
    const out = createWriteStream(part);
    const written = finished(out);
    written.catch(() => {});
    try {
      for await (const chunk of answer.body) {
        updating.got += chunk.length;
        if (updating.got > bytes) throw new Error("the setup is larger than its release says");
        hash.update(chunk);
        if (!out.write(chunk)) await Promise.race([new Promise((done) => out.once("drain", done)), written]);
      }
      out.end();
      await written;
      if (updating.got !== bytes || hash.digest("hex") !== sha512) throw new Error("the setup is not the one its release names (its size or SHA-512 differs), so it was not kept");
      renameSync(part, path);
      return { path, sha512 };
    } catch (error) {
      out.destroy();
      await written.catch(() => {});
      rmSync(part, { force: true, maxRetries: 5, retryDelay: 200 });
      throw error;
    }
  }

  function ready() {
    if (!takes()) return { ok: false, code: trial ? "trial" : "installed", message: why() };
    if (closing.signal.aborted) return { ok: false, code: "closing", message: "Conclavier is closing." };
    if (elsewhere) return { ok: false, code: "elsewhere", message: `This Conclavier was started with a workspace of its own (--data-dir), and a setup would open the usual one. Close it and run the setup from https://github.com/${repo}/releases yourself.` };
    if (atWork()) return { ok: false, code: "updating", message: "The setup of an update may still be at work. Wait a few minutes, then try again." };
    const works = whatWorks(db, importing);
    if (works) return { ok: false, code: "busy", message: works };
    if (!found?.version || found.failed) return { ok: false, code: "stale", message: "Look again first: the last look did not work." };
    if (!newerThan(found.version, version)) return { ok: false, code: "newest", message: "You have the newest version." };
    if (shown !== found.version) return { ok: false, code: "stale", message: "There is something newer since. See what changed, then press Update again." };
    return { ok: true };
  }

  async function update() {
    if (updating || leaving) return { ok: false, code: "updating", message: "The update is already being put in." };
    updating = { version: null, got: 0, total: 0 };
    try {
      if (looking) await looking;
      const first = ready();
      if (!first.ok) return first;
      const next = { version: found.version, bytes: found.bytes };
      Object.assign(updating, { version: next.version, total: next.bytes });
      let setup;
      try {
        setup = await fetchSetup(next);
      } catch (error) {
        log(`the setup of ${next.version} was not fetched: ${error?.message ?? error}`);
        const gone = error?.name === "TimeoutError" || error?.name === "TypeError";
        return { ok: false, code: "setup", message: `The update was not put in: ${gone ? "the connection to GitHub was lost" : String(error?.message ?? error).slice(0, 240)}. Nothing was changed.` };
      }
      // Something may have begun meanwhile. Nothing is awaited after this.
      const again = ready();
      if (!again.ok) return again;
      say("update.started", "person", `You pressed Update: Conclavier closes, and its setup installs ${next.version}.`, { before: version, after: next.version });
      leaving = { ...setup, before: version, after: next.version, at: stamp() };
      setTimeout(quit, 400);
      return { ok: true, closing: true };
    } finally {
      updating = null;
    }
  }

  // A setup that was started a moment ago closes this app and goes on by itself.
  function atWork(left = readSetupPending(dataDir)) {
    const since = now() - Date.parse(left?.started ?? "");
    return left?.before === version && !left.notOpened && since >= 0 && since < SETUP_WORKS_MS;
  }

  const goBack = (left) =>
    [
      `How to go back from Conclavier ${left.after} to ${left.before}`,
      "",
      "1. Close Conclavier.",
      existsSync(setupOf(left.before)) ? `2. Run ${setupOf(left.before)}` : `2. Download ${setupName(left.before)} from https://github.com/${repo}/releases and run it, then close Conclavier again.`,
      `3. Only if ${left.before} says it cannot open your workspace: in ${join(dataDir, "workspace")}`,
      "   rename workspace.db to workspace-newer.db (and workspace.db-wal and workspace.db-shm, if they are there, the same way),",
      `   then copy ${left.backup}`,
      "   there and name it workspace.db. What you did after the update is only in the renamed file.",
      "",
    ].join("\r\n");

  // Once the app has closed and let go of the workspace: the copy first, then
  // the setup. Nothing is installed without the copy. Resolves to null where
  // no update was on its way, and to whether its setup was started.
  async function afterClose() {
    if (!leaving) return null;
    const left = leaving;
    leaving = null;
    const note = (more) => writeSetupPending(dataDir, { before: left.before, after: left.after, at: left.at, ...more });
    try {
      left.backup = copyWorkspace(dataDir, join(dataDir, "workspace", "backups", `workspace-before-update-${left.before}-${stamp().replace(/[:.]/g, "-")}.db`));
      if ((await sumOf(left.path)) !== left.sha512) throw new Error("the setup was changed after it was checked");
      writeFileSync(goBackFile(dataDir, left.after), goBack(left));
      note({ backup: left.backup, started: stamp() });
      // What electron-builder's setup takes: no questions, an update of the
      // copy that is there, and Conclavier opened again at the end.
      const started = await startProgram({ command: left.path, args: ["--updated", "/S", "--force-run"], env: programEnvironment(process.env) });
      if (!started.ok) throw new Error(`the setup did not start (${started.why})`);
      return true;
    } catch (error) {
      log(`the update was not put in: ${error?.message ?? error}`);
      try {
        note({ backup: left.backup ?? null, why: String(error?.message ?? error).slice(0, 240) });
      } catch (failure) {
        log(`why could not be kept: ${failure?.message ?? failure}`);
      }
      return false;
    }
  }

  // ---- what the last update came to --------------------------------------------------------
  function atStart() {
    if (trial || !existsSync(setupPendingFile(dataDir))) return 0;
    const left = readSetupPending(dataDir) ?? {};
    // Opened by hand while the setup works: the version it installs says how it went.
    if (atWork(left)) return 0;
    rmSync(setupPendingFile(dataDir), { force: true });
    if (!VERSION.test(left.after) || !VERSION.test(left.before)) return 0;
    const data = { before: left.before, after: left.after, at: stamp(), backup: left.backup ?? null, why: left.why ?? null };
    if (version === left.after) {
      say("update.opened", "app", `Conclavier was updated from ${left.before} to ${left.after}, and it opened.`, data);
      // The setups of this version and the one before stay; older ones go.
      for (const name of readdirSync(folder)) {
        const of = /^HOW TO GO BACK from (.+)\.txt$/.exec(name)?.[1] ?? name;
        if (VERSION.test(of) && of !== left.after && of !== left.before) rmSync(join(folder, name), { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
      }
    } else if (left.notOpened) {
      data.why = "it did not open your workspace";
      say("update.went_back", "app", `Conclavier ${left.after} did not open your workspace, and you went back to ${version}.`, data);
    } else {
      data.why ??= "its setup did not finish";
      say("update.not_installed", "app", `The update to ${left.after} was not put in: ${data.why}. You still have ${version}.`, data);
    }
    return 1;
  }
  function last() {
    const row = db.get("SELECT type, at, data_json FROM events WHERE type IN ('update.opened','update.went_back','update.not_installed') ORDER BY id DESC LIMIT 1");
    if (!row) return null;
    const data = JSON.parse(row.data_json ?? "{}");
    return { kind: row.type.slice("update.".length), at: data.at || row.at, from: data.before ?? null, to: data.after ?? null, why: data.why ?? null };
  }

  const isNewer = () => Boolean(found?.version) && newerThan(found.version, version);
  // The one line of the start screen, or null.
  const view = () => {
    if (!takes() || !isNewer()) return null;
    const before = last();
    return { count: 1, version: found.version, failedBefore: before?.kind === "went_back" && before.to === found.version };
  };

  // Settings, Your Conclavier.
  async function page() {
    if (!updating) shown = isNewer() ? found.version : null;
    return {
      ok: true,
      installed: true,
      takes: takes(),
      why: takes() ? null : why(),
      version,
      lookedAt: found?.at ?? null,
      failed: found?.failed ?? null,
      count: found?.version ? Number(isNewer()) : null,
      next: isNewer() ? { version: found.version, at: found.published, bytes: found.bytes } : null,
      notes: isNewer() ? found.notes : [],
      last: last(),
      goBack: existsSync(goBackFile(dataDir, version)),
      looking: looking !== null,
      updating: updating !== null || leaving !== null,
      fetched: updating?.total ? { got: updating.got, total: updating.total } : null,
    };
  }

  return { look, update, atStart, followStart: async () => {}, view, page, afterClose, stop: () => closing.abort(), kept: () => goBackFile(dataDir, version), useImporting: (given) => (importing = given) };
}
