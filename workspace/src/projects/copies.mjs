// Copies of the person's projects, for the lead's runs (H5, D195 to D201).
//
// What holds:
//
//   - A project's folder is linked by the person, through the system's
//     folder dialog, and must be a git repository at its top, on a branch.
//     Its "get ready" line and its check line are the person's own words.
//   - A run in a linked project works in a copy made by this app under
//     <data>/copies/<run>: the person's folder is not written by a run, at
//     all. The copy's "get ready" line runs once, before any AI is given the
//     copy, as the person would run it on their own commit.
//   - After each step that changed files, the change is saved as a commit of
//     the copy and the person's check is run in Codex's sandbox (check.mjs).
//   - What the copy changed comes into the person's folder as one commit on
//     the branch the copy was made from, and goes out again by the person's
//     press of Undo, as a revert (git.mjs). It comes in by the person's press
//     of Bring in, or (H7, D277), where the person set the project so, by the
//     app when the lead is done: only the very commit the project's check
//     passed on, only with no protected file changed, and with none of the
//     folder's git hooks run. Whatever is short of that waits for the press,
//     and the copy says why. The page never names a folder, a commit or a
//     command: it names a run.
//   - How the AIs work in a project (rules.mjs) is the person's to set.

import { existsSync, lstatSync, mkdirSync, readFileSync, rmSync, statSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { InputError } from "../domain/validate.mjs";
import { programEnvironment, runProgram } from "../codex/process.mjs";
import { isId, newId } from "../store/ids.mjs";
import { realOf, repositoryOf, within } from "../codex/workspace.mjs";
import { folderIn, tail } from "./check.mjs";
import { cmdLine } from "../codex/cmdline.mjs";
import { BRINGERS, FREEDOMS, PROTECTED_MAX, cleanPattern, commitLine, protectedAmong, readRules } from "./rules.mjs";
import { APP_KINDS, START_MAX, appOf, findApp } from "../apps/detect.mjs";
import { BRIEF_PATH, briefIn, changeLines, cleanBrief } from "../domain/brief.mjs";
import { withoutNotSaved } from "../runs/plan.mjs";
import { pushNow, pushPlan } from "./git.mjs";
import { randomUUID } from "node:crypto";
import { afterMove, besideOf, bringIn as gitBringIn, cleanHeadOf, commitFile, changedFiles, fileDiff, headOf, hooksFolder, listChanges, makeCopy, readFolder, saveStep as gitSaveStep, samePath, stillMarked, undoBringIn, unsavedIn, updateCopy } from "./git.mjs";

const LINE_MAX = 400;
const DIR_MAX = 200;
const parse = (json, fallback) => {
  try {
    return json ? JSON.parse(json) : fallback;
  } catch {
    return fallback;
  }
};
const short = (text, max) => (text.length > max ? `${text.slice(0, max - 1)}\u{2026}` : text);

// The person's "get ready" line, in the copy, before any AI has it.
export function createReadyRunner({ shell = undefined, run = runProgram, timeoutMs = 20 * 60_000 } = {}) {
  return async ({ cwd, line }) => {
    const given = cmdLine(line, { shell });
    const done = await run({ name: "The get-ready line", command: given.shell, args: given.args, cwd, env: { ...programEnvironment(process.env, ["NODE_OPTIONS", "npm_config_cache"]), ...given.env }, timeoutMs, outBytes: 400_000 });
    return { ok: done.code === 0, code: done.code, output: tail(`${done.out}\n${done.err}`, 20_000), timedOut: done.timedOut };
  };
}

// Conclavier's own folder, linked as a project (H7, upgrading itself, D300,
// D301): got ready and checked as below, its safety files protected, and its
// work brought in only by the person's Approve after they tried it.
export const SELF_LINES = Object.freeze({ ready_command: "npm ci", ready_dir: "workspace", check_command: "npm run test:sandbox && npm run types", check_dir: "workspace" });
export const SELF_PROTECTED = Object.freeze([
  "workspace/src/codex/process.mjs",
  "workspace/src/codex/settings.mjs",
  "workspace/src/shell/window.mjs",
  "workspace/src/shell/permissions.mjs",
  "workspace/src/services/client.mjs",
  "workspace/src/voice/voice.mjs",
  "workspace/src/auth/**",
  "workspace/src/relay/relay.mjs",
  "workspace/src/apps/port.mjs",
  "workspace/src/projects/rules.mjs",
  "workspace/src/manage/kinds.mjs",
  "workspace/src/chat/asks.mjs",
  "workspace/src/runs/policy.mjs",
  "workspace/start.mjs",
  "workspace/main.mjs",
  "workspace/src/upgrade/**",
  "workspace/src/projects/copies.mjs",
  "workspace/src/projects/git.mjs",
  "workspace/src/service.mjs",
  "workspace/src/services/book.mjs",
  "CLAUDE.md",
  "AGENTS.md",
  ".github/workflows/**",
  "**/*.pem",
]);

// The person's project Your tools (D326): a repository the app keeps in its
// data, checked by Node's own test runner, its work brought in only by the
// person's Add it.
export const TOOLS_LINES = Object.freeze({ ready_command: "", ready_dir: "", check_command: "node --test", check_dir: "", bring: "me", app_kind: "none" });

// `self` is the folder of this app's own repository, or null. `tools` is the
// folder of the person's Your tools, or null. `trial` is a
// try of an upgrade (D301): nothing is brought into, or taken out of, a
// person's folder from it.
export function createCopies({ db, records, git, root, briefRoot = join(dirname(root), "briefs"), forbidden = [], checker = null, ready = createReadyRunner(), self = null, tools = null, trial = false, log = () => {} }) {
  const selfReal = self ? (realOf(self) ?? self) : null;
  const isSelf = (row) => Boolean(selfReal && row?.path && samePath(realOf(row.path) ?? row.path, selfReal));
  const toolsReal = tools ? (realOf(tools) ?? tools) : null;
  const isTools = (row) => Boolean(toolsReal && row?.path && samePath(realOf(row.path) ?? row.path, toolsReal));
  const TRIAL_NO = { ok: false, code: "trial", message: "Not while you try an upgrade: nothing here reaches your folders." };
  const folderOf = (projectId) => (projectId ? (db.get("SELECT * FROM project_folders WHERE project_id = ?", projectId) ?? null) : null);
  // A run's copy: the one it made, or the one of the chat's earlier run it went on in.
  const copyOfRun = (runId) => db.get("SELECT c.* FROM runs r JOIN copies c ON c.id = coalesce(r.copy_id, (SELECT id FROM copies WHERE run_id = r.id)) WHERE r.id = ?", runId) ?? null;
  const handle = (row) => ({ gitDir: join(row.place, "git"), workDir: join(row.place, "work"), branch: row.branch, base: row.base_commit, sourceBranch: row.source_branch });
  const event = (type, summary, { projectId = null, conversationId = null, runId = null, subjectId = null, data = {}, actor = null } = {}) => records.event({ actor: actor ?? (type.startsWith("copy.brought") || type.startsWith("project.") ? "person" : "app"), type, projectId, conversationId, runId, subjectId, summary: short(summary, 600), data });

  function needProject(projectId) {
    const project = isId(projectId, "prj") ? records.byId("projects", projectId) : null;
    if (!project || project.origin !== "local") throw new InputError("That project does not exist.");
    return project;
  }

  // ---- linking ---------------------------------------------------------------------------
  // A folder the person chose in the system's dialog, linked to a project.
  async function link({ projectId, path }) {
    const project = needProject(projectId);
    if (typeof path !== "string" || path === "") return { ok: false, code: "cancelled", message: "No folder was chosen." };
    const real = realOf(path) ?? path;
    // Conclavier's own folder is the one of the app's folders that may be a
    // project: exactly it, never a folder in or around it.
    const own = Boolean(selfReal && samePath(real, selfReal));
    // Your tools is the one folder of the app's data that may be a project (D326).
    const toolsOwn = Boolean(toolsReal && samePath(real, toolsReal));
    if (!own && !toolsOwn) for (const place of forbidden) if (within(place, real) || within(real, place)) return { ok: false, code: "not_allowed", message: "That folder holds this app's own files. Choose a project's folder." };
    if (own && db.all("SELECT path FROM project_folders WHERE project_id <> ?", project.id).some((other) => isSelf(other))) return { ok: false, code: "not_allowed", message: "Conclavier\u{2019}s own folder is already linked to another project." };
    const read = await readFolder(git, real);
    if (!read.ok) return { ok: false, code: "not_a_repository", message: read.why };
    const at = records.iso();
    const lines = own ? { ...SELF_LINES, bring: "me", protected_json: JSON.stringify(SELF_PROTECTED), app_kind: "none" } : toolsOwn ? { ...TOOLS_LINES } : {};
    records.tx(() => {
      const had = folderOf(project.id);
      if (had) records.update("project_folders", project.id, { path: real, ...lines, updated_at: at }, "project_id");
      else records.insert("project_folders", { project_id: project.id, path: real, ready_command: "", ready_dir: "", check_command: "", check_dir: "", ...lines, linked_at: at, updated_at: at });
      event("project.folder_linked", own ? `You linked Conclavier\u{2019}s own folder, ${real}, to ${project.name}. The team works in copies of it; an upgrade is tried by you first and brought in only on your Approve.` : `You linked the folder ${real} to ${project.name}. The team works in copies of it.`, { projectId: project.id, subjectId: project.id, data: { branch: read.branch, self: own } });
    });
    return { ok: true, folder: read, self: own };
  }

  // Only what is named changes, as in setRules.
  function setLines({ projectId, ready: readyLine, readyDir, check, checkDir }) {
    const project = needProject(projectId);
    const row = folderOf(project.id);
    if (!row) throw new InputError("That project has no folder linked.");
    const clean = (value, max, what) => {
      if (typeof value !== "string") throw new InputError(`${what} is text.`);
      const text = value.trim();
      if (text.length > max) throw new InputError(`${what} is longer than ${max} characters.`);
      if (/[\r\n\0]/.test(text)) throw new InputError(`${what} is one line.`);
      return text;
    };
    const change = { ready_command: clean(readyLine ?? row.ready_command ?? "", LINE_MAX, "The get-ready line"), ready_dir: clean(readyDir ?? row.ready_dir ?? "", DIR_MAX, "Its folder"), check_command: clean(check ?? row.check_command ?? "", LINE_MAX, "The check"), check_dir: clean(checkDir ?? row.check_dir ?? "", DIR_MAX, "Its folder") };
    for (const dir of [change.ready_dir, change.check_dir]) if (dir && !folderIn(row.path, dir)) throw new InputError(`${dir} is not a folder inside the project.`);
    if (["ready_command", "ready_dir", "check_command", "check_dir"].every((key) => row[key] === change[key])) return { ok: true, changed: false };
    records.tx(() => {
      records.update("project_folders", project.id, { ...change, updated_at: records.iso() }, "project_id");
      event("project.folder_lines", `You set how ${project.name}\u{2019}s copies are got ready (${change.ready_command || "nothing"}) and checked (${change.check_command || "no check"}).`, { projectId: project.id, subjectId: project.id, data: change });
    });
    return { ok: true, changed: true };
  }

  // How the AIs work in the project: only what is named changes.
  function setRules({ projectId, freedom, internet, bring, protected: list, app }) {
    const project = needProject(projectId);
    const row = folderOf(project.id);
    if (!row) throw new InputError("That project has no folder linked.");
    const had = readRules(row);
    const next = { ...had };
    if (freedom !== undefined) {
      if (!FREEDOMS.includes(freedom)) throw new InputError("That is not one of the freedoms a project offers.");
      next.freedom = freedom;
    }
    if (internet !== undefined) {
      if (typeof internet !== "boolean") throw new InputError("The internet for commands is on or off.");
      next.internet = internet;
    }
    if (bring !== undefined) {
      if (!BRINGERS.includes(bring)) throw new InputError("Work is brought in by the lead or only by you.");
      if (bring === "lead" && isSelf(row)) throw new InputError("Conclavier\u{2019}s own folder is brought in only by you, after you tried the upgrade.");
      next.bring = bring;
    }
    if (list !== undefined) {
      if (!Array.isArray(list) || list.length > PROTECTED_MAX) throw new InputError(`A project has at most ${PROTECTED_MAX} protected files.`);
      const clean = list.map(cleanPattern);
      if (clean.includes(null)) throw new InputError("A protected file is a path inside the project, such as CLAUDE.md or .github/workflows/**.");
      next.protected = [...new Set(clean)];
    }
    if (app !== undefined) {
      if (app === null || typeof app !== "object") throw new InputError("The running app is a kind, a start line and the Unity question.");
      next.app = { ...had.app };
      if (app.kind !== undefined) {
        if (!APP_KINDS.includes(app.kind)) throw new InputError("The running app is a web app, an Electron app, a Unity game or none.");
        next.app.kind = app.kind;
      }
      if (app.start !== undefined) {
        if (typeof app.start !== "string") throw new InputError("How the app starts is text.");
        const start = app.start.trim();
        if (start.length > START_MAX) throw new InputError(`How the app starts is longer than ${START_MAX} characters.`);
        if (/[\r\n\0]/.test(start)) throw new InputError("How the app starts is one line.");
        next.app.start = start;
      }
      if (app.unityAsk !== undefined) {
        if (typeof app.unityAsk !== "boolean") throw new InputError("Asking before Unity opens is on or off.");
        next.app.unityAsk = app.unityAsk;
      }
    }
    if (JSON.stringify(next) === JSON.stringify(had)) return { ok: true, changed: false, rules: had };
    const words = [
      next.freedom !== had.freedom && `the AIs ${next.freedom === "free" ? "change files and run commands without asking" : next.freedom === "edits" ? "change files without asking, and ask before each command" : "ask before each change and each command"}`,
      next.internet !== had.internet && `commands ${next.internet ? "may use the internet" : "have no internet"}`,
      next.bring !== had.bring && `work is brought in ${next.bring === "lead" ? "by the lead when the check passes" : "only by you"}`,
      JSON.stringify(next.protected) !== JSON.stringify(had.protected) && `protected files: ${next.protected.join(", ") || "none"}`,
      next.app.kind !== had.app.kind && `the running app is ${next.app.kind === "web" ? "a web app" : next.app.kind === "electron" ? "an Electron app" : next.app.kind === "unity" ? "a Unity game" : "none"}`,
      next.app.start !== had.app.start && `the app starts with ${next.app.start || "what its files say"}`,
      next.app.unityAsk !== had.app.unityAsk && (next.app.unityAsk ? "your Unity asks you once per run" : "your Unity opens a run\u{2019}s copy without asking"),
    ].filter(Boolean);
    records.tx(() => {
      records.update("project_folders", project.id, { freedom: next.freedom, internet: next.internet ? 1 : 0, bring: next.bring, protected_json: JSON.stringify(next.protected), app_kind: next.app.kind, app_start: next.app.start, unity_ask: next.app.unityAsk ? 1 : 0, updated_at: records.iso() }, "project_id");
      event("project.rules_changed", `You changed how the AIs work in ${project.name}: ${words.join("; ")}.`, { projectId: project.id, subjectId: project.id, data: { before: had, after: next } });
    });
    return { ok: true, changed: true, rules: next };
  }
  const rulesOf = (projectId) => readRules(folderOf(projectId));

  function unlink({ projectId }) {
    const project = needProject(projectId);
    if (!folderOf(project.id)) return { ok: true, changed: false };
    if (db.get("SELECT c.id FROM copies c JOIN runs r ON r.id = c.run_id WHERE c.project_id = ? AND r.status IN ('planned','running','waiting_for_user')", project.id)) return { ok: false, code: "busy", message: "A run is working in a copy of this project. Stop it first." };
    records.tx(() => {
      db.run("DELETE FROM project_folders WHERE project_id = ?", project.id);
      event("project.folder_unlinked", `You unlinked ${project.name}\u{2019}s folder. Its copies stay until you remove them; your folder was not changed.`, { projectId: project.id, subjectId: project.id });
    });
    return { ok: true, changed: true };
  }

  // What the page shows of a project's folder: its path is the person's own,
  // and shown to them; what git says of it is read when they open the dialog.
  async function describe({ projectId }) {
    const project = needProject(projectId);
    const row = folderOf(project.id);
    if (!row) return { ok: true, linked: false };
    const read = await readFolder(git, row.path);
    // What the project's own files say its running app is (D285), read only.
    const found = findApp(row.path);
    return { ok: true, linked: true, self: isSelf(row), path: row.path, ready: row.ready_command, readyDir: row.ready_dir, check: row.check_command, checkDir: row.check_dir, rules: readRules(row), found, git: read.ok ? { branch: read.branch, head: read.head.slice(0, 7), subject: read.subject, changed: read.changed } : { problem: read.why } };
  }

  // ---- a run's copy ----------------------------------------------------------------------
  // Made at the start of a run in a linked project; resolves to the copy's
  // record, ready, or failed with why. The person's folder is only read.
  // A new goal in the same chat goes on in the copy of the chat's last run,
  // when that copy still holds changes that were not brought in, of the
  // folder that is linked now. Resolves to the copy's record, or null.
  function continueIn({ run, conversation }) {
    const folder = folderOf(conversation.project_id);
    if (!folder) return null;
    const last = db.get("SELECT id FROM runs WHERE conversation_id = ? AND id <> ? AND origin = 'local' ORDER BY created_at DESC, rowid DESC LIMIT 1", conversation.id, run.id);
    const row = last ? copyOfRun(last.id) : null;
    if (!row || row.state !== "ready" || row.project_id !== conversation.project_id || !samePath(row.source_path, folder.path) || !existsSync(handle(row).workDir)) return null;
    if (db.get("SELECT id FROM runs WHERE (copy_id = ? OR id = ?) AND id <> ? AND status IN ('planned','running','waiting_for_user')", row.id, row.run_id, run.id)) return null;
    records.tx(() => {
      records.update("runs", run.id, { copy_id: row.id });
      records.update("copies", row.id, { waits_json: null });
      event("copy.continued", "The team goes on in the same copy as the chat\u{2019}s last run, with its changes. Your folder is not touched.", { projectId: conversation.project_id, conversationId: conversation.id, runId: run.id, subjectId: row.id });
    });
    return row;
  }

  async function make({ run, conversation }) {
    const folder = folderOf(conversation.project_id);
    if (!folder) return null;
    const place = join(root, run.id);
    const id = newId("cpy");
    const at = records.iso();
    records.tx(() => {
      records.insert("copies", { id, project_id: conversation.project_id, run_id: run.id, place, source_path: folder.path, branch: `hermesona/${run.id}`, state: "making", created_at: at });
      records.update("runs", run.id, { copy_id: id });
    });
    const fail = (why, output = null) => {
      records.tx(() => {
        records.update("copies", id, { state: "failed", failure: short(why, 600), ready_output: output });
        event("copy.failed", `The copy of the project could not be made: ${why}`, { projectId: conversation.project_id, conversationId: conversation.id, runId: run.id, subjectId: id });
      });
      return db.get("SELECT * FROM copies WHERE id = ?", id);
    };
    const rootReal = realOf(root) ?? root;
    if (existsSync(place)) return fail("A folder for this run\u{2019}s copy is already there.");
    if (within(folder.path, rootReal) || repositoryOf(rootReal)) return fail("The copies\u{2019} folder is inside a git repository.");
    for (const other of forbidden) if (within(other, place)) return fail("The copies\u{2019} folder is inside this app\u{2019}s own files.");
    mkdirSync(root, { recursive: true });
    const made = await makeCopy(git, { folder: folder.path, place, branchName: `hermesona/${run.id}` });
    if (!made.ok) return fail(made.why);
    let readyOutput = null;
    if (folder.ready_command) {
      const cwd = folderIn(made.copy.workDir, folder.ready_dir);
      if (!cwd || !existsSync(cwd)) return fail(`The folder ${folder.ready_dir} is not in the copy.`);
      const done = await ready({ cwd, line: folder.ready_command });
      readyOutput = done.output;
      if (!done.ok) return fail(done.timedOut ? `${folder.ready_command} did not finish in time.` : `${folder.ready_command} ended with code ${done.code}.`, readyOutput);
    }
    records.tx(() => {
      records.update("copies", id, { state: "ready", source_branch: made.copy.sourceBranch, base_commit: made.copy.base, ready_output: readyOutput, ready_at: records.iso() });
      event("copy.made", `The team works in a copy of the project, from ${made.copy.sourceBranch} at ${made.copy.base.slice(0, 7)}.${folder.ready_command ? ` It was got ready with ${folder.ready_command}.` : ""} Your folder is not touched.`, { projectId: conversation.project_id, conversationId: conversation.id, runId: run.id, subjectId: id, data: { branch: made.copy.sourceBranch, base: made.copy.base } });
    });
    return db.get("SELECT * FROM copies WHERE id = ?", id);
  }

  const workOf = (row) => handle(row).workDir;

  // A program of Your tools, its tools read where its check runs: in the
  // copy's sandbox, offline (D326). Nothing of it runs outside the sandbox
  // before the person's Add it.
  async function describeTool({ runId, name }) {
    const row = needCopy(runId);
    if (!isTools(folderOf(row.project_id))) throw new InputError("That run is not one of Your tools.");
    if (!/^[a-z][a-z0-9-]{1,39}$/.test(String(name ?? ""))) throw new InputError("That is not a program's name.");
    if (!checker) return { state: "not_run", exitCode: null, output: "", summary: "Codex is not available to run it in its sandbox." };
    return checker.run({ workDir: workOf(row), command: `node tools/${name}/server.mjs --describe`, network: false });
  }

  // After a step that may have changed files: saved as a commit of the copy.
  // A step cut off when the app closed (H7, D280) is saved as its own commit,
  // marked so, and not checked.
  async function saveStep({ runId, task, who, cutOff = false }) {
    const row = copyOfRun(runId);
    if (!row || row.state !== "ready") return { ok: true, commit: null, files: [] };
    const saved = await gitSaveStep(git, handle(row), `Step ${task.position}${cutOff ? ", cut off when Conclavier closed, not checked" : ""}: ${short(task.title || task.brief.split("\n")[0], 72)}`);
    if (!saved.ok) {
      log(`a step of ${runId} could not be saved in its copy: ${saved.why}`);
      notSaved({ ...row, failure: null }, runId, `What step ${task.position} (${who}) did`, saved);
      return saved;
    }
    records.tx(() => {
      if (row.failure) records.update("copies", row.id, savedNow(row));
      stepsSaved(row);
      if (saved.commit) records.update("tasks", task.id, { files_json: JSON.stringify(saved.files), commit_id: saved.commit });
    });
    return saved;
  }
  // Work that is in the copy's files and in no commit of it (D362): kept as
  // the failure of a ready copy, in words, until it is saved. While it is
  // there nothing of the copy is brought in, and no check counts.
  function notSaved(row, runId, what, saved) {
    const files = saved.files ?? [];
    const failure = short(`${what} could not be saved in the copy: ${String(saved.why).replace(/[.\s]+$/, "")}.${files.length ? ` Not saved: ${short(files.join(", "), 300)}.` : ""}`, 900);
    if (row.failure === failure) return;
    records.tx(() => {
      records.update("copies", row.id, { failure });
      event("copy.not_saved", failure, { projectId: row.project_id, runId, subjectId: row.id });
    });
  }
  const savedNow = (row) => ({ failure: null, ...(parse(row.waits_json, null)?.code === "unsaved" ? { waits_json: null } : {}) });
  // Everything the copy holds is saved: no step is said to be unsaved any
  // more, and one that failed only by that is done (D364).
  function stepsSaved(row) {
    for (const task of db.all(`SELECT id, status, check_note, context_json FROM tasks WHERE (check_note LIKE '%is not saved in the copy:%' OR context_json LIKE '%"unsaved":true%') AND (run_id = ? OR run_id IN (SELECT id FROM runs WHERE copy_id = ?))`, row.run_id, row.id)) {
      const { unsaved = false, ...context } = parse(task.context_json, null) ?? {};
      records.update("tasks", task.id, { check_note: withoutNotSaved(task.check_note), ...(unsaved ? { context_json: JSON.stringify(context), ...(task.status === "failed" ? { status: "completed" } : {}) } : {}) });
    }
  }
  // Tried again: at the end of a run, and at a press. Resolves to what was
  // saved now: { ok, commit, files }, or { ok: false, why, files }.
  async function saveLeft(row, runId, what = "What the copy holds") {
    const saved = await gitSaveStep(git, handle(row), "What a step left, saved later, not checked");
    // The step whose work it is stays named.
    if (!saved.ok) notSaved(row, runId, /^(.+?) could not be saved in the copy/.exec(row.failure ?? "")?.[1] ?? what, saved);
    else
      records.tx(() => {
        if (row.failure) records.update("copies", row.id, savedNow(row));
        stepsSaved(row);
        if (saved.commit) event("copy.saved_later", `What a step had left in the copy is saved now, and was not checked: ${short(saved.files.map((file) => file.path).join(", "), 300)}.`, { projectId: row.project_id, runId, subjectId: row.id, data: { commit: saved.commit } });
      });
    return saved;
  }
  // A run that was stopped leaves what its steps had written by then.
  const stoppedWithWork = (runId) => Boolean(db.get("SELECT t.id FROM tasks t JOIN runs r ON r.id = t.run_id WHERE r.id = ? AND r.status NOT IN ('completed','planned','running','waiting_for_user') AND r.end_reason <> 'app_closed' AND t.dispatched_at IS NOT NULL AND t.commit_id IS NULL AND t.status IN ('cancelled','failed','completed') LIMIT 1", runId));

  // The person's check, in the copy's sandbox. Resolves to the check's record.
  async function check({ runId, taskId = null }) {
    const row = copyOfRun(runId);
    const folder = row ? folderOf(row.project_id) : null;
    if (!row || row.state !== "ready" || !folder?.check_command) return null;
    const id = newId("chk");
    const run = db.get("SELECT conversation_id FROM runs WHERE id = ?", runId);
    // The commit the check is of: the one the lead may bring in if it passes.
    // With work in the files that no commit has, it is of none (D362).
    const commit = row.failure ? null : await headOf(git, handle(row));
    records.tx(() => records.insert("run_checks", { id, run_id: runId, task_id: taskId, copy_id: row.id, commit_id: commit, command: folder.check_command, dir: folder.check_dir, state: "running", started_at: records.iso() }));
    const done = checker ? await checker.run({ workDir: workOf(row), command: folder.check_command, dir: folder.check_dir, network: readRules(folder).internet }) : { state: "not_run", exitCode: null, output: "", summary: "Codex is not available to run the check in its sandbox." };
    records.tx(() => {
      records.update("run_checks", id, { state: done.state, exit_code: done.exitCode, summary: short(done.summary, 300), output: done.output, ended_at: records.iso() });
      event("run.check", `Check ${done.state === "passed" ? "passed" : done.state === "failed" ? "failed" : "not run"}: ${folder.check_command} \u{00b7} ${done.summary}.`, { projectId: row.project_id, conversationId: run?.conversation_id ?? null, runId, subjectId: id, data: { state: done.state, exitCode: done.exitCode } });
    });
    return db.get("SELECT * FROM run_checks WHERE id = ?", id);
  }

  // At start: a copy the app closed on while it was being made is a failed
  // one, and what a copy changed is read again where it was not kept.
  function recover() {
    const half = db.all("SELECT id, project_id, run_id FROM copies WHERE state = 'making'");
    if (half.length > 0) {
      records.tx(() => {
        for (const row of half) {
          records.update("copies", row.id, { state: "failed", failure: "The app closed while the copy was being made." });
          event("copy.failed", "The copy of the project could not be made: the app closed while it was being made.", { projectId: row.project_id, runId: row.run_id, subjectId: row.id });
        }
      });
    }
    // Closed while git was pushing: whether it reached the remote is not known.
    const sending = db.all("SELECT id, project_id, remote, branch FROM pushes WHERE state = 'sending'");
    if (sending.length > 0) {
      records.tx(() => {
        for (const row of sending) {
          records.update("pushes", row.id, { state: "not_known", why: "Conclavier closed while git was pushing.", ended_at: records.iso() });
          event("project.push_not_known", `Conclavier closed while git was pushing ${row.branch} to ${row.remote}. Whether it reached the remote is not known: look again before you push.`, { projectId: row.project_id, subjectId: row.id });
        }
      });
    }
    // Closed while the lead was bringing one in: the person decides.
    // One whose commit was made is looked for first (D362).
    const moving = db.all("SELECT * FROM copies WHERE waits_json IS NOT NULL AND state IN ('ready','undone','brought')").filter((row) => ["bringing", "pressed"].includes(parse(row.waits_json, null)?.code) || parse(row.waits_json, null)?.commit);
    const left = moving.filter((row) => !parse(row.waits_json, null).commit);
    if (left.length > 0) records.tx(() => left.forEach((row) => records.update("copies", row.id, { waits_json: BROKE_OFF })));
    const unread = db.all("SELECT run_id FROM copies WHERE state = 'ready' AND files_json IS NULL AND base_commit IS NOT NULL");
    return Promise.all([
      ...unread.map((row) => settle({ runId: row.run_id }).catch((error) => log(`a copy could not be read: ${error?.message ?? error}`))),
      ...moving.filter((row) => !left.includes(row)).map((row) => inFolder(row.source_path, () => lookAgain(row.id)).catch((error) => log(`a copy the app closed on could not be looked at: ${error?.message ?? error}`))),
    ]);
  }
  const BROKE_OFF = JSON.stringify({ code: "broke_off", message: "The app closed while it was being brought in. Look at your branch and at the changes, then bring them in yourself if they are not there." });
  // The app closed while git was moving the person's branch: the commit it was
  // making is on record, so whether it is there now is seen, not guessed.
  async function lookAgain(id) {
    const row = db.get("SELECT * FROM copies WHERE id = ?", id);
    const waits = parse(row?.waits_json, null);
    if (!waits?.commit || trial) return;
    const { how, left, lock } = await afterMove(git, { folder: row.source_path, branch: row.source_branch, head: waits.head, commit: waits.commit, since: waits.at });
    // Not to be read now: looked at again at the next press or start.
    if (how === "unknown") {
      if (waits.code === "bringing") records.tx(() => records.update("copies", row.id, { waits_json: JSON.stringify({ ...waits, ...JSON.parse(BROKE_OFF) }) }));
      return;
    }
    if (how === "out" && (left.length > 0 || lock)) {
      // Whose they are is not known: left as they are, and named (D362).
      const one = left.length === 1;
      const message = `The app closed while it was being ${waits.undoing ? "taken back out" : "brought in"}. Your branch was not moved.${left.length ? ` ${short(left.join(", "), 200)} in your folder ${one ? "is" : "are"} not as you last committed ${one ? "it" : "them"}: git may have written ${one ? "it" : "them"} before it was stopped, or you changed ${one ? "it" : "them"} since, so ${one ? "it was" : "they were"} left as ${one ? "it is" : "they are"}. Git still holds what you had committed.` : ""}${lock ? ` Git\u{2019}s lock is there too (${lock}): delete it if no git is running.` : ""}`;
      return records.tx(() => {
        records.update("copies", row.id, { waits_json: JSON.stringify({ code: "broke_off", message, files: left.slice(0, 40) }) });
        event("copy.left_half", message, { projectId: row.project_id, runId: row.run_id, subjectId: row.id, data: { files: left.slice(0, 40) } });
      });
    }
    if (waits.undoing) {
      if (how === "in") nowUndone(row, row.run_id, waits.commit);
      else records.tx(() => records.update("copies", row.id, { waits_json: null }));
    } else if (how === "in") nowBrought(row, row.run_id, { commit: waits.commit, files: [], branch: row.source_branch }, { text: waits.message, by: waits.by, late: true });
    else records.tx(() => records.update("copies", row.id, { waits_json: waits.by === "lead" ? BROKE_OFF : null }));
  }

  // Looked at before anything else is done with a copy, where the folder could
  // not be read at the start. Resolves to the copy as it is then.
  async function lookFirst(runId) {
    const row = needCopy(runId);
    if (parse(row.waits_json, null)?.commit) await inFolder(row.source_path, () => lookAgain(row.id));
    return needCopy(runId);
  }

  // When a run ends: what its copy changed, kept for the page to show.
  async function settle({ runId }) {
    const row = copyOfRun(runId);
    if (!row || row.state !== "ready" || !row.base_commit) return null;
    // What a step could not save is tried once more, and what a stopped one
    // had written is saved with it (D362).
    if (row.failure) await saveLeft(row, runId);
    else if (stoppedWithWork(runId) && (await unsavedIn(git, handle(row))).paths.length > 0) await saveLeft(row, runId, "What a stopped step had written");
    const read = await listChanges(git, handle(row), row.base_commit);
    if (!read.ok) {
      log(`what the copy of ${runId} changed could not be read: ${read.why}`);
      return null;
    }
    records.tx(() => records.update("copies", row.id, { files_json: JSON.stringify(read.files) }));
    return read.files;
  }

  // ---- what the page asks of a finished run's copy ------------------------------------------
  function needCopy(runId) {
    const row = isId(runId, "run") ? copyOfRun(runId) : null;
    if (!row) throw new InputError("That run has no copy.");
    return row;
  }
  // One at a time in each folder of the person's: two copies of a project, or
  // a copy and a brief, never move its branch at the same moment.
  const folderTurns = new Map();
  function inFolder(path, fn) {
    const key = String(realOf(path) ?? path).toLowerCase();
    const turn = (folderTurns.get(key) ?? Promise.resolve()).then(fn);
    const quiet = turn.catch(() => {});
    folderTurns.set(key, quiet);
    void quiet.then(() => folderTurns.get(key) === quiet && folderTurns.delete(key));
    return turn;
  }
  // What moves work between a copy and the person's folder, one at a time for
  // each copy: the lead's bringing in and a press never cross.
  const turns = new Map();
  function inTurn(fn) {
    return (given) => {
      const key = needCopy(given?.runId).id;
      const turn = (turns.get(key) ?? Promise.resolve()).then(() => fn(given));
      const quiet = turn.catch(() => {});
      turns.set(key, quiet);
      void quiet.then(() => turns.get(key) === quiet && turns.delete(key));
      return turn;
    };
  }
  const openRun = (runId) => Boolean(db.get("SELECT id FROM runs WHERE id = ? AND status IN ('planned','running','waiting_for_user')", runId));

  // What the judges are asked to look at (D320): the files the run's copy
  // changed, and the project's last check of that copy, current only when it
  // is of exactly the copy as it is now. By the copy, not the run: a run that
  // goes on in an earlier run's copy keeps that run's checks.
  async function checkedNow({ runId }) {
    const row = copyOfRun(runId);
    if (!row || row.state !== "ready" || !row.base_commit) return { ready: false, files: [], last: null, current: false };
    const files = await changedFiles(git, handle(row), row.base_commit);
    const tip = await headOf(git, handle(row));
    const last = db.get("SELECT command, state, summary, output, commit_id FROM run_checks WHERE copy_id = ? ORDER BY started_at DESC, rowid DESC LIMIT 1", row.id) ?? null;
    return { ready: true, files, last, current: Boolean(last && tip && last.commit_id === tip && !row.failure) };
  }

  async function changes({ runId }) {
    const row = needCopy(runId);
    if (!row.base_commit || row.state === "removed" || row.state === "making" || row.state === "failed") return { ok: true, files: [] };
    return { ok: true, files: await changedFiles(git, handle(row), row.base_commit) };
  }

  async function diff({ runId, path }) {
    const row = needCopy(runId);
    if (!row.base_commit || row.state === "removed") return { ok: false, code: "gone", message: "That copy is no longer there." };
    const files = await changedFiles(git, handle(row), row.base_commit);
    const file = files.find((one) => one.path === path) ?? files[0];
    if (!file) return { ok: true, files, path: null, hunks: [] };
    const read = await fileDiff(git, handle(row), file.path, row.base_commit);
    return { ok: read.ok, files, path: file.path, hunks: read.ok ? read.hunks : [], binary: read.binary ?? false, message: read.why };
  }

  // The app's own bringing in, when the lead is done with a run (H7, D277).
  // Resolves to { ok, brought } or { ok, waits }; why it waits is kept with
  // the copy, for the page. Nothing changed: neither.
  async function leadBrings({ runId, began = null, hold = null }) {
    const row = await lookFirst(runId);
    const folder = folderOf(row.project_id);
    const rules = readRules(folder);
    if (trial || isSelf(folder) || row.state !== "ready" || !row.base_commit || !folder || rules.bring !== "lead" || !samePath(folder.path, row.source_path)) return { ok: true };
    const waits = (code, more = {}) => {
      records.tx(() => records.update("copies", row.id, { waits_json: JSON.stringify({ code, ...more }) }));
      return { ok: true, waits: { code, ...more } };
    };
    if (parse(row.waits_json, null)?.commit) return { ok: true, waits: JSON.parse(BROKE_OFF) };
    if (row.failure) return waits("unsaved", { message: `${row.failure} Nothing in your folder was changed.` });
    const first = await listChanges(git, handle(row), row.base_commit);
    if (first.ok && first.files.length === 0) return { ok: true };
    if (!folder.check_command) return waits("no_check");
    // The run's judges answered and none could be read (D314).
    if (hold === "not_judged") return waits("not_judged");
    // Said while it is done: the check may run once more.
    waits("bringing");
    began?.();
    const lastCheck = () => db.get("SELECT state, summary, commit_id FROM run_checks WHERE copy_id = ? ORDER BY started_at DESC, rowid DESC LIMIT 1", row.id);
    let last = lastCheck();
    if (last?.state === "passed") {
      // The person's branch may have moved on since the copy was made. What
      // comes in is then both together, so both together are what is checked.
      const tip = await headOf(git, handle(row));
      if (last.commit_id === tip) {
        const merged = await updateNow({ runId, cleanOnly: true });
        if (!merged.ok) return waits(merged.code, { message: merged.message, files: merged.files ?? [] });
        if (!merged.already) {
          await check({ runId });
          last = lastCheck();
        }
      }
    }
    const now = copyOfRun(runId);
    const tip = await headOf(git, handle(now));
    const read = await listChanges(git, handle(now), now.base_commit);
    // Protected files are looked for in the whole list, or not at all (D362).
    if (!read.ok || read.cut) return waits("too_many", { message: `${read.cut ? "It changes more files than the app can look through" : `What it changes could not be read: ${read.why}`}, so whether a protected file is among them is not known. Look at the changes, then bring them in yourself.` });
    const files = read.files;
    if (files.length === 0) {
      records.tx(() => records.update("copies", row.id, { waits_json: null }));
      return { ok: true };
    }
    if (last?.state === "failed") return waits("check_failed", { summary: last.summary ?? "" });
    if (last?.state !== "passed" || tip === null || last.commit_id !== tip) return waits("not_checked");
    const hooks = await hooksFolder(git, row.source_path);
    const guarded = protectedAmong([...rules.protected, ...(hooks ? [`${hooks}/`] : [])], files.map((file) => file.path));
    if (guarded.length > 0) return waits("protected", { files: guarded.slice(0, 40) });
    const goal = db.get("SELECT goal, title FROM runs WHERE id = ?", runId);
    const done = await bringNow({ runId, message: commitLine(goal?.goal || goal?.title), by: "lead", tip });
    return done.ok ? { ok: true, brought: done.commit } : waits(done.code, { message: done.message, files: done.files ?? [] });
  }

  async function bringNow({ runId, message, by = "person", tip = null, upgrade = false }) {
    // An upgrade's tried commit comes in on top of the branch as it is now.
    const sameBase = tip !== null && !upgrade;
    let row = needCopy(runId);
    if (trial) return TRIAL_NO;
    if (row.state !== "brought" && (row = await lookFirst(runId)).state === "brought") return { ok: true, commit: row.brought_commit, files: [] };
    // Conclavier's own code comes in only by the person's Approve, after a try.
    if (!upgrade && isSelf(folderOf(row.project_id))) return { ok: false, code: "self", message: "An upgrade of Conclavier comes in by Approve, after you tried it." };
    if (openRun(runId)) return { ok: false, code: "busy", message: "The run is still working in the copy. Wait for it to end, or stop it." };
    if (row.state === "brought") return { ok: false, code: "already", message: "That copy\u{2019}s changes were already brought in." };
    if (row.state !== "ready" && row.state !== "undone") return { ok: false, code: "gone", message: "That copy has no changes to bring in." };
    const text = typeof message === "string" ? message.trim() : "";
    if (text === "" || text.length > 300 || /[\0]/.test(text)) throw new InputError("The commit's message is one to 300 characters of text.");
    if (row.failure) {
      const saved = await saveLeft(row, runId);
      if (!saved.ok) return { ok: false, code: "unsaved", message: `${db.get("SELECT failure FROM copies WHERE id = ?", row.id).failure} Nothing in your folder was changed. Put that right in the copy, then bring it in again.`, files: saved.files ?? [] };
      await settle({ runId });
      if (saved.commit) return { ok: false, code: "saved_now", message: `The copy held work that was not saved in it: ${short(saved.files.map((file) => file.path).join(", "), 300)}. It is saved now, and was not checked. Look at the changes, then bring them in. Nothing in your folder was changed.`, files: saved.files.map((file) => file.path) };
      row = needCopy(runId);
    }
    const marked = await stillMarked(git, handle(row), parse(row.conflicts_json, []));
    if (marked.length > 0) return { ok: false, code: "marked", message: `${marked.join(", ")} still ${marked.length === 1 ? "holds" : "hold"} both changes, marked. Ask the lead to resolve ${marked.length === 1 ? "it" : "them"} first. Nothing in your folder was changed.`, files: marked };
    const done = await inFolder(row.source_path, () => gitBringIn(git, handle(row), { folder: row.source_path, message: text, tip, sameBase, hooks: by === "person", before: moves(row, { code: by === "lead" ? "bringing" : "pressed", by, message: text }) }));
    if (!done.ok) {
      records.tx(() => {
        records.update("copies", row.id, { waits_json: row.waits_json });
        event("copy.not_brought", `Not brought in: ${done.why}`, { projectId: row.project_id, runId, subjectId: row.id, data: { code: done.code } });
      });
      return { ok: false, code: done.code, message: done.why, files: done.files ?? [] };
    }
    nowBrought(row, runId, done, { text, by });
    return { ok: true, commit: done.commit, files: done.files };
  }
  // On record just before git moves the person's branch: which commit it is
  // to move to, so that a close in between loses nothing (D362).
  const moves = (row, waits) => ({ commit, head }) => records.tx(() => records.update("copies", row.id, { waits_json: JSON.stringify({ ...waits, commit, head, at: Date.now() }) }));
  function nowBrought(row, runId, done, { text, by, late = false }) {
    records.tx(() => {
      records.update("copies", row.id, { state: "brought", message: text, brought_commit: done.commit, brought_at: records.iso(), brought_by: by, waits_json: null, undone_commit: null, undone_at: null });
      const which = `${done.commit.slice(0, 7)}${done.files.length ? ` (${done.files.length} ${done.files.length === 1 ? "file" : "files"})` : ""}`;
      event("copy.brought_in", late ? `The copy\u{2019}s changes were in ${done.branch} already, as ${which}, and are on record now. Nothing was committed again.` : `${by === "lead" ? "The check passed, and the lead" : "You"} brought the copy\u{2019}s changes into ${done.branch} as one commit, ${which}. Nothing was pushed.`, { projectId: row.project_id, runId, subjectId: row.id, data: { commit: done.commit, files: done.files, by }, actor: by === "lead" || late ? "app" : "person" });
    });
  }
  function nowUndone(row, runId, commit) {
    records.tx(() => {
      records.update("copies", row.id, { state: "undone", undone_commit: commit, undone_at: records.iso(), waits_json: null });
      event("copy.brought_undone", `You took the copy\u{2019}s changes back out of ${row.source_branch}, with a new commit, ${commit.slice(0, 7)}. Nothing was rewritten.`, { projectId: row.project_id, runId, subjectId: row.id, data: { commit } });
    });
  }

  // "Ask the lead to update it": the person's branch, as it is now, merged
  // into the copy. Where both changed the same lines, the files keep both,
  // marked, for the next goal; the person's folder is only read.
  async function updateNow({ runId, cleanOnly = false }) {
    const row = await lookFirst(runId);
    if (openRun(runId) || db.get("SELECT id FROM runs WHERE copy_id = ? AND status IN ('planned','running','waiting_for_user')", row.id)) return { ok: false, code: "busy", message: "A run is working in the copy." };
    if (row.state !== "ready") return { ok: false, code: "gone", message: "That copy cannot be brought up to date." };
    if (row.failure && !(await saveLeft(row, runId)).ok) return { ok: false, code: "unsaved", message: `${db.get("SELECT failure FROM copies WHERE id = ?", row.id).failure} Put that right in the copy first. Nothing was changed.` };
    // What the last update left with both sides in it stays named until it is
    // settled: a file that is there twice, by both of its names (D362).
    const named = parse(row.conflicts_json, []);
    const still = await stillMarked(git, handle(row), named);
    const open = named.filter((path) => still.includes(path) || still.some((other) => besideOf(other) === path));
    const done = await updateCopy(git, handle(row), { folder: row.source_path, cleanOnly });
    if (!done.ok) return { ok: false, code: done.code, message: done.why, ...(done.files ? { files: done.files } : {}) };
    if (done.already) return { ok: true, conflicts: [], already: true, branch: row.source_branch };
    const files = await changedFiles(git, handle(row), done.base);
    records.tx(() => {
      records.update("copies", row.id, { base_commit: done.base, conflicts_json: JSON.stringify([...new Set([...open, ...done.conflicts])]), files_json: JSON.stringify(files), waits_json: null });
      event("copy.updated", done.conflicts.length ? `Your ${row.source_branch} was brought into the copy. ${done.conflicts.join(", ")} changed on both sides and ${done.conflicts.length === 1 ? "keeps" : "keep"} both, marked, for the team to resolve.` : `Your ${row.source_branch} was brought into the copy, at ${done.base.slice(0, 7)}. It went in cleanly.`, { projectId: row.project_id, runId, subjectId: row.id, data: { base: done.base, conflicts: done.conflicts } });
    });
    return { ok: true, conflicts: done.conflicts, beside: done.beside ?? [], branch: row.source_branch };
  }

  async function undoNow({ runId }) {
    const had = needCopy(runId);
    if (trial) return TRIAL_NO;
    const row = await lookFirst(runId);
    if (had.state === "brought" && row.state === "undone") return { ok: true, commit: row.undone_commit };
    if (row.state !== "brought" || !row.brought_commit) return { ok: false, code: "not_brought", message: "Nothing of that copy was brought in." };
    const done = await inFolder(row.source_path, () => undoBringIn(git, { folder: row.source_path, commit: row.brought_commit, branch: row.source_branch, before: moves(row, { code: "pressed", undoing: true }) }));
    if (!done.ok) {
      records.tx(() => records.update("copies", row.id, { waits_json: null }));
      return { ok: false, code: done.code, message: done.why };
    }
    nowUndone(row, runId, done.commit);
    return { ok: true, commit: done.commit };
  }

  // The person's own press never says who it is by, or which commit.
  const bringIn = inTurn(({ runId, message }) => bringNow({ runId, message }));
  // An upgrade of Conclavier, approved by the person after a try (D301).
  // Exactly the commit that was tried: `tip` (and the person's branch where the copy was made from).
  const bringUpgrade = inTurn(({ runId, message, tip }) => bringNow({ runId, message, upgrade: true, tip }));
  // The copy's last commit, where nothing in it is left uncommitted.
  const cleanHead = (row) => cleanHeadOf(git, handle(row));
  const bringByLead = inTurn(async ({ runId, began, hold = null }) => {
    try {
      return await leadBrings({ runId, began, hold });
    } catch (error) {
      const row = copyOfRun(runId);
      if (row && parse(row.waits_json, null)?.code === "bringing") records.tx(() => records.update("copies", row.id, { waits_json: JSON.stringify({ code: "broke_off", message: "The app could not finish bringing it in. Look at the changes and bring them in yourself." }) }));
      throw error;
    }
  });
  const update = inTurn(({ runId }) => updateNow({ runId }));
  const undo = inTurn(({ runId }) => undoNow({ runId }));

  // ---- a push on the person's press (H7, D313) -------------------------------------------
  // "Push..." looks: what would be sent is worked out here and held, in the
  // main process, under a token of its own for ten minutes. "Push" sends
  // exactly what was shown, by that token, and nothing the page names; it is
  // refused, with nothing sent, where the branch or the remote moved on. Only
  // the person's press: the lead and the AIs have no way to it.
  const PUSH_LOOK_MS = 10 * 60_000;
  const pushLooks = new Map();
  const pushing = new Set();
  const short7 = (sha) => (sha ? sha.slice(0, 7) : null);
  const plural = (count, word) => `${count} ${word}${count === 1 ? "" : "s"}`;

  async function pushLook({ projectId }) {
    const project = needProject(projectId);
    const row = folderOf(project.id);
    if (!row) return { ok: false, code: "no_folder", message: "This project has no folder linked." };
    if (trial) return TRIAL_NO;
    const plan = await pushPlan(git, row.path);
    for (const [key, held] of pushLooks) if (held.projectId === project.id || Date.now() - held.at > PUSH_LOOK_MS) pushLooks.delete(key);
    if (!plan.ok) return { ok: false, code: plan.code, message: plan.why };
    const token = plan.upToDate ? null : randomUUID();
    if (token) pushLooks.set(token, { projectId: project.id, path: row.path, plan, at: Date.now() });
    const last = db.get("SELECT state, to_commit, created_at FROM pushes WHERE project_id = ? ORDER BY created_at DESC LIMIT 1", project.id);
    return { ok: true, token, remote: plan.remote, url: plan.url, branch: plan.branch, remoteBranch: plan.remoteBranch, head: short7(plan.head), there: short7(plan.there), upToDate: plan.upToDate, newBranch: plan.there === null, commits: plan.commits.map((commit) => ({ sha: short7(commit.sha), subject: commit.subject })), more: plan.more, last: last ? { state: last.state, commit: short7(last.to_commit), at: last.created_at } : null };
  }

  async function pushGo({ token }) {
    const held = typeof token === "string" ? pushLooks.get(token) : undefined;
    if (!held || Date.now() - held.at > PUSH_LOOK_MS) return { ok: false, code: "stale", message: "What you looked at is no longer held. Look again before you push. Nothing was sent." };
    pushLooks.delete(token);
    if (trial) return TRIAL_NO;
    const row = folderOf(held.projectId);
    if (!row || !samePath(row.path, held.path)) return { ok: false, code: "moved_on", message: "The project\u{2019}s folder changed. Nothing was sent." };
    if (pushing.has(held.projectId)) return { ok: false, code: "busy", message: "A push of this project is still going." };
    pushing.add(held.projectId);
    const plan = held.plan;
    const id = newId("psh");
    const at = records.iso();
    try {
      records.tx(() => {
        records.insert("pushes", { id, project_id: held.projectId, remote: plan.remote, url: plan.url, branch: plan.branch, remote_branch: plan.remoteBranch, from_commit: plan.there, to_commit: plan.head, commits_json: JSON.stringify(plan.commits.map((commit) => commit.sha)), state: "sending", why: null, created_at: at, ended_at: null });
        event("project.push_sending", `You pushed ${plan.branch} to ${plan.remote} (${plan.url}), ${plural(plan.commits.length, "commit")}${plan.more ? " or more" : ""}, up to ${short7(plan.head)}.`, { projectId: held.projectId, subjectId: id, data: { remote: plan.remote, url: plan.url, branch: plan.branch, remoteBranch: plan.remoteBranch, from: plan.there, to: plan.head } });
      });
      let done;
      try {
        done = await pushNow(git, row.path, plan);
      } catch (error) {
        done = { ok: false, code: "not_known", sent: true, why: `Git could not be followed to its end (${error?.message ?? error}). Whether it reached the remote is not known.` };
      }
      const state = done.ok ? (done.confirmed ? "pushed" : "unconfirmed") : !done.sent ? "not_sent" : done.code === "refused" ? "refused" : "not_known";
      const words = {
        pushed: `${plan.remote} has ${plan.remoteBranch} at ${short7(plan.head)} now, read back after the push.`,
        unconfirmed: `Git said it pushed ${plan.branch} to ${plan.remote}, but reading it back did not show ${short7(plan.head)} there. Look again.`,
        not_sent: `Nothing was sent: ${done.why}`,
        refused: done.why,
        not_known: done.why,
      }[state];
      records.tx(() => {
        records.update("pushes", id, { state, why: done.ok ? null : String(done.why ?? "").slice(0, 600), ended_at: records.iso() });
        event(`project.push_${state}`, words, { projectId: held.projectId, subjectId: id, data: { remote: plan.remote, branch: plan.branch, to: plan.head, state } });
      });
      return done.ok ? { ok: true, confirmed: done.confirmed, message: words, count: plan.commits.length } : { ok: false, code: done.code, sent: done.sent === true, message: words };
    } finally {
      pushing.delete(held.projectId);
    }
  }

  // Which commits of a project went to a remote, read back: for the cards
  // that say "not pushed".
  const pushedCommits = (projectId) => new Set(db.all("SELECT commits_json FROM pushes WHERE project_id = ? AND state = 'pushed'", projectId).flatMap((row) => parse(row.commits_json, [])));

  // ---- a brief for the lead (H7, D289, D290) ---------------------------------------------
  // The brief an AI drafted in a direct chat, as the person approved it (their
  // changes kept as they wrote them), put into their own folder as one commit,
  // and docs/brief.md added to the project's protected files. Only on the
  // person's press. One at a time for each project.
  const briefTurns = new Map();
  function briefTurn(key, fn) {
    const turn = (briefTurns.get(key) ?? Promise.resolve()).then(fn);
    const quiet = turn.catch(() => {});
    briefTurns.set(key, quiet);
    void quiet.then(() => briefTurns.get(key) === quiet && briefTurns.delete(key));
    return turn;
  }
  // The newest brief kept in a project, not taken back out, or null.
  const briefOf = (projectId) => (projectId && db.version >= 21 ? (db.get("SELECT * FROM briefs WHERE project_id = ? AND undone_at IS NULL ORDER BY kept_at DESC, rowid DESC LIMIT 1", projectId) ?? null) : null);
  // The draft a brief is kept from: an AI's complete answer to the person's
  // press of Make or Update the brief, in a chat of a project with a folder.
  function draftOf(messageId) {
    const message = isId(messageId, "msg") ? db.get("SELECT * FROM messages WHERE id = ?", messageId) : null;
    const meta = parse(message?.meta_json, {}) ?? {};
    if (!message || message.author_kind !== "participant" || !["make", "update"].includes(meta.brief) || meta.complete !== true || meta.simulated === true) throw new InputError("That is not a brief an AI wrote.");
    const conversation = records.byId("conversations", message.conversation_id);
    if (!conversation || conversation.origin !== "local" || !conversation.project_id) throw new InputError("A brief is kept in a project.");
    const project = needProject(conversation.project_id);
    const folder = folderOf(project.id);
    if (!folder) throw new InputError(`${project.name} has no folder linked. Link one in the project\u{2019}s menu, or copy the brief.`);
    return { message, conversation, project, folder };
  }
  function keepBrief({ messageId, text = null }) {
    if (trial) return Promise.resolve(TRIAL_NO);
    const { message, conversation, project, folder } = draftOf(messageId);
    const kept = cleanBrief(text ?? briefIn(message.body));
    if (kept === null) throw new InputError("A brief is text, and at most 100,000 characters.");
    const edited = kept !== cleanBrief(briefIn(message.body)) && kept !== cleanBrief(message.body);
    return briefTurn(project.id, async () => {
      const had = briefOf(project.id);
      const id = newId("brf");
      const scratch = join(briefRoot, id);
      let done;
      try {
        done = await inFolder(folder.path, () => commitFile(git, { folder: folder.path, path: BRIEF_PATH, text: kept, message: `${had ? "Update" : "Add"} the brief for the lead (${BRIEF_PATH})`, scratch }));
      } finally {
        rmSync(scratch, { recursive: true, force: true });
      }
      if (!done.ok) {
        records.tx(() => event("project.brief_refused", `The brief could not be kept in ${project.name}: ${done.why}`, { projectId: project.id, conversationId: conversation.id, subjectId: message.id, actor: "person", data: { code: done.code } }));
        return { ok: false, code: done.code, message: done.why };
      }
      const rules = readRules(folderOf(project.id));
      const guard = protectedAmong(rules.protected, [BRIEF_PATH]).length === 0 && rules.protected.length < PROTECTED_MAX;
      records.tx(() => {
        const at = records.iso();
        records.insert("briefs", { id, project_id: project.id, conversation_id: conversation.id, message_id: message.id, path: BRIEF_PATH, text: kept, edited: edited ? 1 : 0, folder: folder.path, branch: done.branch, commit_sha: done.same ? "" : done.commit, kept_at: at });
        if (guard) records.update("project_folders", project.id, { protected_json: JSON.stringify([...rules.protected, BRIEF_PATH]), updated_at: at }, "project_id");
        event(
          "project.brief_kept",
          `You kept the brief${edited ? ", with your changes," : ""} in ${project.name} as ${BRIEF_PATH}: ${done.same ? "your folder already had it as it is, so nothing was committed" : `commit ${done.commit.slice(0, 7)} on ${done.branch}, under your git name, not pushed`}.${guard ? ` ${BRIEF_PATH} is now among the project\u{2019}s protected files.` : ""}`,
          { projectId: project.id, conversationId: conversation.id, subjectId: id, actor: "person", data: { briefId: id, commit: done.same ? null : done.commit, branch: done.branch, characters: kept.length, edited, protectedAdded: guard } },
        );
      });
      return { ok: true, briefId: id, commit: done.same ? null : done.commit, branch: done.branch, same: done.same === true, protectedAdded: guard };
    });
  }
  // The brief as it is in the person's folder now; null where there is none.
  function briefText(projectId) {
    const kept = briefOf(projectId);
    const folder = kept ? folderOf(projectId) : null;
    if (!folder) return null;
    try {
      return cleanBrief(readFileSync(join(folder.path, ...BRIEF_PATH.split("/")), "utf8"));
    } catch {
      return null;
    }
  }
  // The team that builds now reads the brief in its own copy: a line its lead
  // changed for the person, or one they took back, is changed there too, so
  // that no step works from an older word. Only a plain file that still is as
  // the folder's was; what an AI wrote there is left alone.
  function briefInCopy(projectId, before, after) {
    const run = db.get("SELECT r.id FROM runs r JOIN conversations c ON c.id = r.conversation_id WHERE c.project_id = ? AND r.origin = 'local' AND r.copy_id IS NOT NULL AND r.status IN ('planned','running','waiting_for_user') ORDER BY r.created_at DESC LIMIT 1", projectId);
    const work = run && before !== null && after !== null ? workOf(copyOfRun(run.id)) : null;
    if (!work) return false;
    try {
      const file = join(work, ...BRIEF_PATH.split("/"));
      if (!lstatSync(file).isFile() || !samePath(realOf(dirname(file)), join(realOf(work), ...BRIEF_PATH.split("/").slice(0, -1)))) return false;
      const there = readFileSync(file, "utf8");
      if (cleanBrief(there) !== before) return false;
      writeFileSync(file, there.includes("\r\n") ? after.replace(/\n/g, "\r\n") : after, "utf8");
      return true;
    } catch {
      return false;
    }
  }
  // Only the lines the person's message to the lead changed (H8, D358): one
  // commit in their folder, as keeping a brief makes, with the same Undo.
  function changeBrief({ projectId, conversationId, messageId, changes, by }) {
    // These two folders change only on the person's own press (D301, D327).
    const folder = folderOf(projectId);
    if (isSelf(folder) || isTools(folder)) return Promise.resolve({ ok: false, code: "self", message: "this folder is changed only by your own press" });
    return writeBrief({ projectId, conversationId, messageId, actor: "app", team: true, make: (now) => changeLines(now, changes), said: (project, n, how) => `${by} changed ${n === 1 ? "one line" : `${n} lines`} of the brief in ${project.name}, as your message asked: ${how}.` });
  }
  // The person's own words over the brief kept last, on the Brief page.
  // `was`: the brief as the page showed it. One that is another in the folder
  // by now, theirs from their own editor, is never written over unseen.
  function rewriteBrief({ briefId, text, was = null }) {
    const row = isId(briefId, "brf") ? db.get("SELECT * FROM briefs WHERE id = ?", briefId) : null;
    if (!row || briefOf(row.project_id)?.id !== row.id) throw new InputError("That is not the brief as it is kept now.");
    if (cleanBrief(text) === null) throw new InputError("A brief is text, and at most 100,000 characters.");
    const seen = cleanBrief(was ?? row.text);
    return writeBrief({ projectId: row.project_id, conversationId: row.conversation_id, messageId: row.message_id, actor: "person", seen, make: () => ({ text, changed: [true], missed: [] }), said: (project, n, how) => `You changed the brief in ${project.name}: ${how}.` });
  }
  function writeBrief({ projectId, conversationId, messageId, actor, make, said, seen = null, team = false }) {
    if (trial) return Promise.resolve(TRIAL_NO);
    const project = needProject(projectId);
    return briefTurn(project.id, async () => {
      const folder = folderOf(project.id);
      const now = briefText(project.id);
      if (!folder || now === null) return { ok: false, code: "no_brief", message: "The project has no brief now." };
      if (seen !== null && seen !== now) return { ok: false, code: "changed", message: `${BRIEF_PATH} was changed in your folder meanwhile, so nothing was written. Look at it, then keep yours again.` };
      const { text, changed, missed } = make(now);
      const kept = cleanBrief(text);
      if (changed.length === 0 || kept === null) return { ok: false, code: "not_there", message: "no line of the brief is as it was given, so nothing was changed" };
      const id = newId("brf");
      const scratch = join(briefRoot, id);
      let done;
      try {
        done = await inFolder(folder.path, () => commitFile(git, { folder: folder.path, path: BRIEF_PATH, text: kept, message: `Change the brief for the lead (${BRIEF_PATH})`, scratch }));
      } finally {
        rmSync(scratch, { recursive: true, force: true });
      }
      if (!done.ok) return { ok: false, code: done.code, message: done.why };
      if (team) briefInCopy(project.id, now, kept);
      records.tx(() => {
        records.insert("briefs", { id, project_id: project.id, conversation_id: conversationId, message_id: messageId, path: BRIEF_PATH, text: kept, edited: actor === "person" ? 1 : 0, folder: folder.path, branch: done.branch, commit_sha: done.same ? "" : done.commit, kept_at: records.iso() });
        event("project.brief_changed", said(project, changed.length, done.same ? "your folder already had it" : `commit ${done.commit.slice(0, 7)} on ${done.branch}, under your git name, not pushed`), { projectId: project.id, conversationId, subjectId: id, actor, data: { briefId: id, commit: done.same ? null : done.commit, lines: changed.length } });
      });
      return { ok: true, briefId: id, commit: done.same ? null : done.commit, changed, missed: missed.length };
    });
  }
  // The brief as it is in the folder is the one on record too: where it is
  // another there, changed by the person's own hand or by taking an older
  // change back out, it goes on record as it is. Returns the newest row.
  function syncBrief(projectId) {
    const row = briefOf(projectId);
    const now = row ? briefText(projectId) : null;
    if (now === null || now === row.text) return row;
    records.insert("briefs", { id: newId("brf"), project_id: projectId, conversation_id: row.conversation_id, message_id: row.message_id, path: BRIEF_PATH, text: now, edited: 1, folder: folderOf(projectId).path, branch: row.branch, commit_sha: "", kept_at: records.iso() });
    return briefOf(projectId);
  }
  // The person takes a kept brief back out of their folder: a new commit that reverts it.
  function undoBrief({ briefId }) {
    if (trial) return Promise.resolve(TRIAL_NO);
    const row = isId(briefId, "brf") && db.version >= 21 ? db.get("SELECT * FROM briefs WHERE id = ?", briefId) : null;
    if (!row) throw new InputError("That brief is not on record.");
    if (row.undone_at) return { ok: false, code: "undone", message: "That brief was already taken back out." };
    if (!row.commit_sha) return { ok: false, code: "nothing", message: "Keeping that brief committed nothing: your folder already had it." };
    const project = needProject(row.project_id);
    return briefTurn(project.id, async () => {
      const before = briefText(project.id);
      const done = await inFolder(row.folder, () => undoBringIn(git, { folder: row.folder, commit: row.commit_sha, branch: row.branch }));
      if (!done.ok) return { ok: false, code: done.code, message: done.why };
      briefInCopy(project.id, before, briefText(project.id));
      records.tx(() => {
        records.update("briefs", row.id, { undone_at: records.iso(), undo_commit: done.commit });
        syncBrief(project.id);
        event("project.brief_undone", `You took the brief back out of ${row.branch} in ${project.name}, with a new commit, ${done.commit.slice(0, 7)}. Nothing was rewritten.`, { projectId: project.id, conversationId: row.conversation_id, subjectId: row.id, actor: "person", data: { commit: done.commit } });
      });
      return { ok: true, commit: done.commit };
    });
  }

  // The person removes a copy: its folder, which is this app's own, goes.
  function remove({ runId }) {
    const row = needCopy(runId);
    if (openRun(runId)) return { ok: false, code: "busy", message: "The run is still working in that copy." };
    if (turns.has(row.id)) return { ok: false, code: "busy", message: "The copy\u{2019}s work is being brought in or out just now. Try again in a moment." };
    if (row.state === "removed") return { ok: true, changed: false };
    if (!within(realOf(root) ?? root, row.place) || samePath(row.place, root)) return { ok: false, code: "not_ours", message: "That copy is not in this app\u{2019}s folder, so it is left as it is." };
    rmSync(row.place, { recursive: true, force: true, maxRetries: 3 });
    records.tx(() => {
      records.update("copies", row.id, { state: "removed", removed_at: records.iso() });
      event("copy.removed", `You removed a copy of the project${row.state === "ready" ? ", with changes that were not brought in" : ""}${row.state === "ready" && row.failure ? ", some of them not saved in it either" : ""}.`, { projectId: row.project_id, runId, subjectId: row.id });
    });
    return { ok: true, changed: true };
  }

  // What a check wrote, for the person's press on "See the output".
  function checkOutput({ checkId }) {
    const row = isId(checkId, "chk") ? db.get("SELECT output, state FROM run_checks WHERE id = ?", checkId) : null;
    if (!row) throw new InputError("That check is not on record.");
    return { ok: true, output: row.output ?? "", state: row.state };
  }

  // How much room a project's copies take, measured when asked.
  function sizeOf(place) {
    let total = 0;
    const stack = [place];
    while (stack.length) {
      const dir = stack.pop();
      let names = [];
      try {
        names = readdirSync(dir, { withFileTypes: true });
      } catch {
        continue;
      }
      for (const one of names) {
        const full = join(dir, one.name);
        if (one.isDirectory()) stack.push(full);
        else {
          try {
            total += statSync(full).size;
          } catch {
            // Gone meanwhile.
          }
        }
      }
    }
    return total;
  }

  return { pushLook, pushGo, pushedCommits, isSelf, isTools, toolsFolder: () => toolsReal, describeTool, bringUpgrade, cleanHead, briefOf, briefText, syncBrief, changeBrief, rewriteBrief, keepBrief, undoBrief, folderOf, copyOfRun, workOf, settle, recover, continueIn, update, checkOutput, link, setLines, setRules, rulesOf, unlink, describe, make, saveStep, check, checkedNow, changes, diff, bringIn, bringByLead, undo, remove, sizeOf, handle, parseFiles: (json) => parse(json, []) };
}
