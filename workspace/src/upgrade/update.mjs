// Updates of Conclavier from GitHub's main (H8, D332, D333): the app's side.
//
//   Look     `git fetch` of main, once when the window has opened and on the
//            person's press. It only looks: the folder's files stay as they are.
//   Update   the person's press, for exactly the commit they were shown. New
//            packages are fetched first, beside the ones in use, while
//            Conclavier is still open; then the app closes and its starter
//            puts the update in, starts the new version and watches it
//            (apply.mjs, start.mjs).
//
// What holds:
//   - Only in a copy that runs from main, with its starter. A folder on
//     another branch is where Conclavier is developed: it is left alone.
//   - Refused while something works, and where the folder has commits or
//     edits of its own; they are named and nothing is changed.
//   - The page names no commit, address or path. Nothing here pushes.

import { copyFileSync, existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join } from "node:path";
import { programEnvironment, redact, runProgram } from "../codex/process.mjs";
import { whatWorks } from "./busy.mjs";
import { UPDATE_BRANCH, UPDATE_NOTES, doneWith, hasPending, packagesNext, readNotes, readPending, writeNext, writePending } from "./files.mjs";

const REMOTE = "origin";
const REMOTE_REF = `refs/remotes/${REMOTE}/${UPDATE_BRANCH}`;
const LISTED = 60;
const LOOK_MS = 60_000;
const PACKAGES_MS = 15 * 60_000;
const isSha = (value) => /^[0-9a-f]{40}$/.test(value);
const firstLine = (text) => String(text ?? "").split(/\r?\n/).find((line) => line.trim())?.trim() ?? "";
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const parse = (json) => {
  try {
    return JSON.parse(json) ?? {};
  } catch {
    return {};
  }
};

// Fetches the packages a version needs into `folder`, with the npm that
// comes with Node, and Electron's program with Electron's own installer.
// Resolves to { ok } or { ok: false, why }.
export async function fetchPackages({ folder, node, run = runProgram, env = programEnvironment(process.env) }) {
  const npm = node && isAbsolute(node) ? join(dirname(node), "node_modules", "npm", "bin", "npm-cli.js") : null;
  if (!npm || !existsSync(node) || !existsSync(npm)) return { ok: false, why: "npm was not found beside Node.js, so the packages this version needs could not be fetched" };
  const steps = [[npm, "ci", "--no-audit", "--no-fund"]];
  for (;;) {
    const args = steps.shift();
    if (!args) return { ok: true };
    const done = await run({ name: "npm", command: node, args, env, cwd: folder, timeoutMs: PACKAGES_MS });
    if (done.code !== 0) return { ok: false, why: done.timedOut ? "fetching its packages took too long" : `its packages could not be fetched: ${redact(firstLine(done.err) || firstLine(done.out)).slice(0, 240) || `npm ended with code ${done.code}`}` };
    const electron = join(folder, "node_modules", "electron");
    if (args[0] === npm && existsSync(join(electron, "install.js")) && !existsSync(join(electron, "path.txt"))) steps.push([join(electron, "install.js")]);
  }
}

export function createUpdates({ db, records, git, folder, state = null, dataDir, trial = false, node = null, quit = () => {}, tell = () => {}, packages = fetchPackages, now = Date.now, log = () => {} }) {
  // What the last look found; kept while the app is open.
  let found = null;
  // The commit the person's page last showed: Update brings in that one or none.
  let shown = null;
  let looking = null;
  let updating = false;

  const run = (...args) => git(args, { cwd: folder });
  const say = (type, actor, summary, data) => records.tx(() => records.event({ actor, type, summary, data }));

  // Whether this Conclavier is a copy that takes updates.
  async function place() {
    if (trial) return { ok: false, kind: "trial", why: "This is a try of an upgrade." };
    if (!folder || !existsSync(join(folder, ".git"))) return { ok: false, kind: "installed", why: "This Conclavier was installed. Its updates come with the first release." };
    const head = await run("rev-parse", "HEAD");
    if (head.code !== 0) return { ok: false, kind: "unread", why: head.missing ? head.err : "Conclavier\u{2019}s folder could not be read by git." };
    const at = await run("log", "-1", "--format=%cI");
    const branch = await run("symbolic-ref", "--short", "-q", "HEAD");
    const here = { head: head.out.trim(), at: at.out.trim(), branch: branch.code === 0 ? branch.out.trim() : null };
    if (here.branch !== UPDATE_BRANCH) return { ok: false, kind: "branch", ...here, why: `This Conclavier runs from ${here.branch ? `the branch ${here.branch}` : "no branch"}, so it takes no updates. A copy on ${UPDATE_BRANCH} does.` };
    const remote = await run("remote", "get-url", REMOTE);
    if (remote.code !== 0) return { ok: false, kind: "no_remote", ...here, why: "This copy does not know where on GitHub it came from, so it takes no updates." };
    return { ok: true, ...here };
  }

  // What stands between HEAD and the main that was fetched.
  async function read(here) {
    const remote = (await run("rev-parse", "--verify", "-q", REMOTE_REF)).out.trim();
    if (!isSha(remote)) return { ok: false, why: `GitHub\u{2019}s ${UPDATE_BRANCH} could not be read.` };
    const count = await run("rev-list", "--count", `HEAD..${remote}`);
    const own = await run("log", `-${LISTED}`, "--format=%s", `${remote}..HEAD`);
    const list = await run("log", `-${LISTED}`, "--format=%H%x09%cI%x09%s", `HEAD..${remote}`);
    if ([count, own, list].some((done) => done.code !== 0)) return { ok: false, why: "What changed could not be read." };
    return {
      ok: true,
      head: here.head,
      remote,
      count: Number(count.out.trim()),
      own: own.out.split("\n").filter(Boolean),
      changes: list.out.split("\n").filter(Boolean).map((line) => line.split("\t")).map(([sha, at, ...subject]) => ({ commit: sha.slice(0, 7), at, subject: subject.join("\t").slice(0, 200) })),
    };
  }

  async function lookNow() {
    const here = await place();
    if (!here.ok) return { ok: false, code: here.kind, message: here.why };
    const at = new Date(now()).toISOString();
    const fetched = await git(["fetch", "--quiet", "--no-tags", REMOTE, `+refs/heads/${UPDATE_BRANCH}:${REMOTE_REF}`], { cwd: folder, timeoutMs: LOOK_MS });
    if (fetched.code !== 0) {
      const said = firstLine(fetched.err);
      const offline = fetched.timedOut || /could not resolve host|failed to connect|couldn.t connect|timed out|network is unreachable|connection (was )?(reset|refused)/i.test(fetched.err);
      found = { ...(found ?? {}), at, failed: offline ? "Could not look: no connection to GitHub." : `Could not look: ${redact(said).slice(0, 240) || "git gave no reason"}` };
      return { ok: false, code: "unreachable", message: found.failed };
    }
    const seen = await read(here);
    found = seen.ok ? { ...seen, at, failed: null } : { ...(found ?? {}), at, failed: seen.why };
    return seen.ok ? { ok: true, count: seen.count } : { ok: false, code: "unread", message: seen.why };
  }
  // One look at a time; a second press waits for the first.
  function look() {
    if (updating) return Promise.resolve({ ok: false, code: "updating", message: "An update is being put in." });
    looking ??= lookNow()
      .catch((error) => ({ ok: false, code: "failed", message: String(error?.message ?? error) }))
      .finally(() => {
        looking = null;
        tell();
      });
    return looking;
  }

  const busy = () => whatWorks(db, importing);
  let importing = () => false;

  // Everything that must hold for the update that was shown.
  async function ready() {
    const here = await place();
    if (!here.ok) return { ok: false, code: here.kind, message: here.why };
    if (!state) return { ok: false, code: "no_starter", message: "Conclavier was not started by its starter (npm start), so it cannot restart into an update." };
    if (hasPending(state)) return { ok: false, code: "not_now", message: "An approved upgrade waits for its restart: restart into it first." };
    const why = busy();
    if (why) return { ok: false, code: "busy", message: why };
    if (!found?.remote || found.head !== here.head) return { ok: false, code: "stale", message: "Look again first: what you were shown is no longer how it is." };
    if (found.count === 0) return { ok: false, code: "newest", message: "You have the newest version." };
    if (found.own.length > 0) return { ok: false, code: "own_commits", message: `This copy has ${plural(found.own.length, "change")} of its own that ${found.own.length === 1 ? "is" : "are"} not on GitHub: ${found.own.slice(0, 3).join("; ")}${found.own.length > 3 ? "\u{2026}" : ""}. Push ${found.own.length === 1 ? "it" : "them"} from its project, or undo ${found.own.length === 1 ? "it" : "them"}, then update. Nothing was changed.` };
    if (shown !== found.remote) return { ok: false, code: "stale", message: "GitHub had something newer since. See what changed, then press Update again." };
    const edited = await run("status", "--porcelain=v1", "-z", "--no-renames", "--untracked-files=no");
    if (edited.code !== 0) return { ok: false, code: "unread", message: "Conclavier\u{2019}s folder could not be read. Nothing was changed." };
    const files = edited.out.split("\0").filter(Boolean).map((entry) => entry.slice(3));
    if (files.length > 0) return { ok: false, code: "edited", message: `${files.slice(0, 3).join(", ")}${files.length > 3 ? ` and ${files.length - 3} more` : ""} ${files.length === 1 ? "was" : "were"} edited in Conclavier\u{2019}s folder. Nothing was changed.` };
    return { ok: true, before: here.head, after: found.remote };
  }

  // The packages of `after`, beside the ones in use. Conclavier stays open meanwhile.
  async function packagesFor(after) {
    const next = packagesNext(folder, after);
    rmSync(next, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
    mkdirSync(next, { recursive: true });
    for (const name of ["package.json", "package-lock.json"]) {
      const file = await run("show", `${after}:workspace/${name}`);
      if (file.code !== 0) return { ok: false, why: `its ${name} could not be read` };
      writeFileSync(join(next, name), file.out);
    }
    // A setting of npm's kept with Conclavier goes along.
    const npmrc = join(folder, "workspace", ".npmrc");
    if (existsSync(npmrc)) copyFileSync(npmrc, join(next, ".npmrc"));
    const done = await packages({ folder: next, node });
    if (!done.ok) rmSync(next, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
    return done;
  }

  async function update() {
    if (updating) return { ok: false, code: "updating", message: "The update is already being put in." };
    updating = true;
    let closing = false;
    try {
      if (looking) await looking;
      const first = await ready();
      if (!first.ok) return first;
      const touched = await run("diff", "--name-only", first.before, first.after, "--", "workspace/package.json", "workspace/package-lock.json");
      if (touched.code !== 0) return { ok: false, code: "unread", message: "What changed could not be read. Nothing was changed." };
      const needs = touched.out.trim() !== "";
      if (needs) {
        const got = await packagesFor(first.after);
        if (!got.ok) return { ok: false, code: "packages", message: `The update was not put in: ${got.why}. Nothing was changed.` };
        // Something may have begun meanwhile.
        const again = await ready();
        if (!again.ok) return again;
        if (again.after !== first.after) return { ok: false, code: "stale", message: "Look again first: what you were shown is no longer how it is." };
      }
      // Asked once more with nothing awaited after it: an answer or a run may have begun meanwhile.
      const why = busy();
      if (why) return { ok: false, code: "busy", message: why };
      say("update.started", "person", `You pressed Update: Conclavier closes, and opens again as ${first.after.slice(0, 7)} (${plural(found.count, "change")}).`, { before: first.before, after: first.after });
      writePending(state, { kind: "update", repo: folder, dataDir, before: first.before, after: first.after, packages: needs });
      writeNext(state, { kind: "restart" });
      closing = true;
      setTimeout(quit, 400);
      return { ok: true, closing: true };
    } finally {
      if (!closing) updating = false;
    }
  }

  // ---- what the starter saw ---------------------------------------------------------------
  function atStart() {
    if (!state || trial) return 0;
    let applied = 0;
    for (const note of readNotes(state)) {
      if (!UPDATE_NOTES.includes(note.kind) || !note.commit) continue;
      const data = { before: note.before, after: note.commit, why: note.why || null, at: note.at, backup: note.backup };
      const to = note.commit.slice(0, 7);
      const from = note.before?.slice(0, 7) ?? "the version before";
      if (note.kind === "updated") say("update.opened", "app", `Conclavier was updated from ${from} to ${to}, and it opened.`, data);
      else if (note.kind === "update_went_back") say("update.went_back", "app", `The update to ${to} was not kept, and Conclavier went back to ${from}: ${note.why || "no reason was given"}. ${note.notOpened ? "Your workspace was not touched." : note.workspaceAt ? "Your workspace was put back as it was just before." : "Your workspace was not put back."}`, data);
      else say("update.not_undone", "app", `The update to ${to} did not open, and Conclavier could not go back by itself: ${note.why}.`, data);
      doneWith(note);
      applied += 1;
    }
    return applied;
  }
  // The starter's note of a start that opened comes a moment after it.
  async function followStart({ everyMs = 500, forMs = 30_000 } = {}) {
    if (!state || trial || readPending(state)?.kind !== "update") return;
    const until = Date.now() + forMs;
    while (Date.now() < until) {
      await new Promise((done) => setTimeout(done, everyMs).unref?.());
      if (atStart() > 0) return tell();
    }
  }
  function last() {
    const row = db.get("SELECT type, at, data_json FROM events WHERE type IN ('update.opened','update.went_back','update.not_undone') ORDER BY id DESC LIMIT 1");
    if (!row) return null;
    const data = parse(row.data_json);
    return { kind: row.type.slice("update.".length), at: data.at || row.at, from: data.before?.slice(0, 7) ?? null, to: data.after?.slice(0, 7) ?? null, after: data.after ?? null, why: data.why ?? null };
  }

  // The one line of the start screen, or null.
  function view() {
    if (trial || !found?.remote || !(found.count > 0) || found.own.length > 0) return null;
    const before = last();
    return { count: found.count, failedBefore: before?.kind !== undefined && before.kind !== "opened" && before.after === found.remote };
  }

  // Settings, Your Conclavier.
  async function page() {
    const here = await place();
    const seen = last();
    const current = found && found.head === here.head ? found : null;
    shown = current?.remote ?? null;
    return {
      ok: true,
      takes: here.ok,
      why: here.ok ? null : here.why,
      commit: here.head?.slice(0, 7) ?? null,
      at: here.at ?? null,
      branch: here.branch ?? null,
      starter: state !== null,
      lookedAt: current?.at ?? null,
      failed: current?.failed ?? null,
      count: current?.remote ? current.count : null,
      changes: current?.changes ?? [],
      last: seen ? { kind: seen.kind, at: seen.at, from: seen.from, to: seen.to, why: seen.why } : null,
      looking: looking !== null,
      updating,
    };
  }

  return { look, update, atStart, followStart, view, page, useImporting: (given) => (importing = given) };
}
