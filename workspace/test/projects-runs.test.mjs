// Real projects (H5): a run in a project with a linked folder works in a copy
// of it, steps that change files take turns there and are saved, the
// project's check runs after each, and the work comes into the person's
// folder only on their press of Bring in. Real git, in throwaway folders; the
// AIs are the scripted stand-ins and the check is a stand-in for Codex's
// sandbox. Nothing reaches a provider.

import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync as readRaw, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { LIBRARY_COPY, RUN_COMMAND, toolNames } from "../src/claude/tools.ts";
import { codexSettings } from "../src/codex/settings.mjs";
import { createRunEngine } from "../src/runs/engine.mjs";
import { checkedByText, checkRequestText, planRequestText, readPlan, stepRequestText, TEAM_SIZE_TEXT } from "../src/runs/plan.mjs";
import { createAppTools } from "../src/apps/tools.mjs";
import { createChecker } from "../src/projects/check.mjs";
import { createCopies } from "../src/projects/copies.mjs";
import { createGit, findGit, saveStep } from "../src/projects/git.mjs";
import { eventually } from "./support/codex.mjs";
import { withWorkspace } from "./support/helpers.mjs";
import { hostFor, scriptedAdapter, ticks } from "./support/scripted-adapter.mjs";

const readFileSync = (path) => readRaw(path, "utf8").replace(/\r\n/g, "\n");
const skip = findGit() ? false : "git is not installed here";
const fast = { flushMs: 0, checkpointMs: 0 };
const AIS = [
  { id: "claude-code", label: "Claude", provider: "Anthropic" },
  { id: "codex-chat", label: "ChatGPT", provider: "OpenAI" },
  { id: "antigravity", label: "Gemini", provider: "Google" },
];
const { git } = createGit();

async function sh(cwd, ...args) {
  const done = await git(args, { cwd });
  assert.equal(done.code, 0, `git ${args.join(" ")}: ${done.err}`);
  return done.out.trim();
}

async function setup(workspace, { rules = { bring: "me" }, apps = null, check = "npm test", checkResult = () => ({ state: "passed", exitCode: 0, output: "ℹ pass 3\nℹ fail 0", summary: "3 passed" }) } = {}) {
  // The person's project: a git repository with a commit.
  const folder = join(workspace.dir, "person", "project");
  mkdirSync(folder, { recursive: true });
  await sh(folder, "init", "--quiet", "-b", "main");
  await sh(folder, "config", "user.name", "Person");
  await sh(folder, "config", "user.email", "person@example.invalid");
  writeFileSync(join(folder, "app.js"), "export const one = 1;\nexport const two = 2;\n");
  await sh(folder, "add", ".");
  await sh(folder, "commit", "--quiet", "-m", "first");

  const scripted = Object.fromEntries(AIS.map((ai) => [ai.label, scriptedAdapter({ id: ai.id, label: `${ai.label} stand-in`, providers: [ai.provider.toLowerCase()], routes: ["subscription"], describes: { label: ai.label, provider: ai.provider, route: "subscription" } })]));
  const { db, service } = workspace.open({ adapters: Object.values(scripted).map((one) => one.adapter), requestLimits: fast });
  const { host } = hostFor(service);
  for (const ai of AIS) {
    const { id } = service.connectionFor({ adapterId: ai.id });
    assert.equal((await host.checkConnection({ id })).ok, true);
  }
  const projectId = service.createProject({ name: "Calc" }).id;
  const conversationId = service.createConversation({ projectId, title: "Goal" }).id;
  const checks = [];
  const checker = { run: async (given) => (checks.push(given), checkResult(given, checks.length)) };
  const readies = [];
  const ready = async ({ cwd, line }) => (readies.push({ cwd, line }), { ok: true, code: 0, output: "ready" });
  const copies = createCopies({ db, records: service.records, git, root: join(workspace.dir, "copies"), forbidden: [], checker, ready });
  service.useCopies(copies);
  const linked = await copies.link({ projectId, path: folder });
  assert.equal(linked.ok, true, linked.message);
  copies.setLines({ projectId, ready: "npm ci", check });
  if (rules) copies.setRules({ projectId, ...rules });
  // The judges (D310) have tests of their own: these runs end as before.
  service.changeLeadPolicy({ change: { judges: { on: false } } });
  const runs = createRunEngine({ db, records: service.records, book: service.requests, host, policyOf: () => service.leadPolicy(), root: join(workspace.dir, "runs"), forbidden: [], copies, apps, instance: host.instance });
  const runRow = () => db.get("SELECT * FROM runs WHERE origin = 'local' ORDER BY rowid DESC LIMIT 1");
  const view = () => service.view().current.runs.at(-1);
  const answered = {};
  const answer = async (name, text, before = null) => {
    const one = scripted[name];
    const n = (answered[name] ?? 0) + 1;
    await eventually(() => one.calls.sent.length >= n, 5_000, `${name} was not asked (${n})`);
    answered[name] = n;
    if (before) await before(one.calls.sent[n - 1]);
    one.acknowledge();
    one.content(text);
    one.complete();
    await ticks(20);
  };
  const waitFor = (condition, label) => eventually(condition, 8_000, label);
  return { scripted, db, service, host, runs, copies, conversationId, projectId, folder, runRow, view, answer, waitFor, checks, readies };
}

const plan = (steps) => `\`\`\`json\n${JSON.stringify({ goal: "Add three", done_when: "The check passes", steps })}\n\`\`\``;
const check = (value) => `\`\`\`json\n${JSON.stringify(value)}\n\`\`\``;

test("a run in a linked project works in a copy: got ready first, each change saved and checked, and nothing in the person's folder until Bring in", { skip }, () =>
  withWorkspace("projects-run", async (workspace) => {
    const s = await setup(workspace);
    const headBefore = await sh(s.folder, "rev-parse", "HEAD");
    const started = await s.runs.submit({ conversationId: s.conversationId, body: "Add a constant three, with a test." });
    assert.equal(started.ok, true, started.message);

    // The copy is made and got ready before the lead is asked anything.
    await s.waitFor(() => s.scripted.Claude.calls.sent.length === 1, "the lead was not asked");
    const copy = s.copies.copyOfRun(s.runRow().id);
    assert.equal(copy.state, "ready");
    assert.equal(s.readies.length, 1);
    assert.equal(s.readies[0].line, "npm ci");
    assert.equal(s.runRow().folder, join(copy.place, "work"), "the run's folder is the copy's work folder");
    const asked = s.scripted.Claude.lastRequest().input[0].text;
    assert.match(asked, /The team works in a copy of its folder/);
    assert.match(asked, /runs the project's check \(npm test\)/);
    assert.match(asked, /read and change the project’s files, in its copy/);

    // Two steps that change files, with nothing between them, still take turns.
    await s.answer("Claude", plan([{ to: "ChatGPT", task: "Add three to app.js", tools: ["files"], after: [] }, { to: "Gemini", task: "Add a test file", tools: ["files"], after: [] }]));
    await s.waitFor(() => s.scripted.ChatGPT.calls.sent.length === 1, "step 1 was not handed over");
    await ticks(40);
    assert.equal(s.scripted.Gemini.calls.sent.length, 0, "the second writer waits for the first");
    const work = s.runRow().folder;
    const step1 = s.scripted.ChatGPT.calls.sent[0];
    assert.equal(step1.request.work.folder, work);
    assert.match(step1.request.input[0].text, /You work in a copy of the project Calc/);
    await s.answer("ChatGPT", "Added three.", () => writeFileSync(join(work, "app.js"), "export const one = 1;\nexport const two = 2;\nexport const three = 3;\n"));

    // Saved as a commit of the copy, then checked; then the next writer.
    await s.waitFor(() => s.checks.length === 1, "the check did not run after step 1");
    assert.deepEqual([s.checks[0].workDir, s.checks[0].command], [work, "npm test"]);
    await s.answer("Gemini", "Added test.js.", () => writeFileSync(join(work, "test.js"), "assert(three === 3)\n"));
    await s.waitFor(() => s.checks.length === 2, "the check did not run after step 2");

    // The lead's check is told what changed and what the check said.
    await s.waitFor(() => s.scripted.Claude.calls.sent.length === 2, "the lead was not asked to check");
    const checkText = s.scripted.Claude.lastRequest().input[0].text;
    assert.match(checkText, /Files changed: app\.js \(\+1 −0\)/);
    assert.match(checkText, /The project's check after this step: passed · 3 passed/);
    await s.answer("Claude", check({ accept: [1, 2], done: true }));
    await s.waitFor(() => s.scripted.Claude.calls.sent.length === 3, "the lead was not asked for its report");
    assert.match(s.scripted.Claude.lastRequest().input[0].text, /The changes are in a copy of Calc/);
    await s.answer("Claude", "Added three, with a test. The check passed.");
    await s.waitFor(() => s.runRow().status === "completed", "the run did not end");
    await s.waitFor(() => s.view().copy?.files?.length === 2, "the copy's changes were not kept for the card");

    // What the page is shown.
    const shown = s.view();
    assert.deepEqual([shown.copy.state, shown.copy.branch, shown.copy.latest], ["ready", "main", true]);
    assert.deepEqual(shown.copy.files.map((file) => file.path), ["app.js", "test.js"]);
    assert.deepEqual(shown.checks.map((one) => one.state), ["passed", "passed"]);
    assert.deepEqual(shown.steps.map((step) => step.files.map((file) => file.path)), [["app.js"], ["test.js"]]);
    const folderView = s.service.view().projects.find((project) => project.id === s.projectId).folder;
    assert.deepEqual([folderView.name, folderView.check, folderView.copies], ["project", "npm test", 1]);

    // Nothing reached the person's folder by itself.
    assert.equal(await sh(s.folder, "rev-parse", "HEAD"), headBefore);
    assert.equal(existsSync(join(s.folder, "test.js")), false);
    const diff = await s.copies.diff({ runId: s.runRow().id, path: "app.js" });
    assert.equal(diff.path, "app.js");
    assert.ok(diff.hunks[0].lines.some((line) => line.kind === "add" && line.text === "export const three = 3;"));

    // Bring in: one commit on main, under the person's name; Undo: a revert.
    const brought = await s.copies.bringIn({ runId: s.runRow().id, message: "Add three, with a test" });
    assert.equal(brought.ok, true, brought.message);
    assert.equal(await sh(s.folder, "log", "-1", "--format=%s|%an"), "Add three, with a test|Person");
    assert.equal(readFileSync(join(s.folder, "test.js")), "assert(three === 3)\n");
    assert.equal((await s.copies.bringIn({ runId: s.runRow().id, message: "again" })).code, "already");
    assert.equal(s.view().copy.brought, brought.commit.slice(0, 7));
    const undone = await s.copies.undo({ runId: s.runRow().id });
    assert.equal(undone.ok, true, undone.message);
    assert.equal(existsSync(join(s.folder, "test.js")), false);
    assert.equal(await sh(s.folder, "rev-list", "--count", "HEAD"), "3");
    const types = s.db.all("SELECT type FROM events WHERE type LIKE 'copy.%' OR type = 'run.check' ORDER BY id").map((row) => row.type);
    assert.deepEqual(types, ["copy.made", "run.check", "run.check", "copy.brought_in", "copy.brought_undone"]);

    // Removing the copy takes its folder, which is the app's own.
    assert.equal(s.copies.remove({ runId: s.runRow().id }).ok, true);
    assert.equal(existsSync(copy.place), false);
    assert.equal(s.view().copy.state, "removed");
  }));

test("a failed check goes to the lead; the next goal in the chat goes on in the same copy; the person's newer commits come into the copy, marked where both changed", { skip }, () =>
  withWorkspace("projects-continue", async (workspace) => {
    const s = await setup(workspace, { checkResult: (given, n) => (n === 1 ? { state: "failed", exitCode: 1, output: "ℹ pass 2\nℹ fail 1\nnot ok - three", summary: "2 passed, 1 failed" } : { state: "passed", exitCode: 0, output: "", summary: "3 passed" }) });
    await s.runs.submit({ conversationId: s.conversationId, body: "Change two to 22." });
    await s.answer("Claude", plan([{ to: "ChatGPT", task: "Change two", tools: ["files"], after: [] }]));
    await s.waitFor(() => s.scripted.ChatGPT.calls.sent.length === 1, "step 1 was not handed over");
    const work = s.runRow().folder;
    await s.answer("ChatGPT", "Changed.", () => writeFileSync(join(work, "app.js"), "export const one = 1;\nexport const two = 22;\n"));
    await s.waitFor(() => s.scripted.Claude.calls.sent.length === 2, "the lead was not asked to check");
    const checkText = s.scripted.Claude.lastRequest().input[0].text;
    assert.match(checkText, /check after this step: failed · 2 passed, 1 failed/);
    assert.match(checkText, /The end of what it wrote:\nℹ pass 2/);
    assert.match(checkText, /When the project's check failed, ask for a fix/);
    await s.answer("Claude", check({ accept: [1], done: true }));
    await s.answer("Claude", "Changed two to 22.");
    await s.waitFor(() => s.runRow().status === "completed", "the first run did not end");
    const first = s.runRow();
    const copy = s.copies.copyOfRun(first.id);

    // The person changes the same line on main meanwhile.
    writeFileSync(join(s.folder, "app.js"), "export const one = 1;\nexport const two = 2.5;\n");
    await sh(s.folder, "commit", "--quiet", "-am", "theirs");
    const clash = await s.copies.bringIn({ runId: first.id, message: "Two" });
    assert.equal(clash.code, "conflict");
    assert.deepEqual(clash.files, ["app.js"]);

    // "Ask the lead to update it": the branch comes into the copy, with both changes marked.
    const updated = await s.copies.update({ runId: first.id });
    assert.equal(updated.ok, true, updated.message);
    assert.deepEqual(updated.conflicts, ["app.js"]);
    assert.match(readFileSync(join(work, "app.js")), /<<<<<<< [\s\S]*two = 22[\s\S]*=======[\s\S]*two = 2\.5[\s\S]*>>>>>>> /);
    assert.equal((await s.copies.bringIn({ runId: first.id, message: "Two" })).code, "marked", "both sides still marked: not brought in");
    assert.deepEqual(s.view().copy.conflicts, ["app.js"]);

    // The next goal in the chat goes on in the same copy, and its fix can be brought in.
    await s.runs.submit({ conversationId: s.conversationId, body: "Resolve app.js: keep 22." });
    await s.waitFor(() => s.scripted.Claude.calls.sent.length === 4, "the lead was not asked for the second plan");
    const second = s.runRow();
    assert.notEqual(second.id, first.id);
    assert.equal(s.copies.copyOfRun(second.id).id, copy.id, "the same copy");
    assert.equal(second.folder, work);
    assert.equal(s.readies.length, 1, "a copy is got ready once");
    await s.answer("Claude", plan([{ to: "Claude", task: "Resolve app.js", tools: ["files"], after: [] }]));
    await s.answer("Claude", "Resolved.", () => writeFileSync(join(work, "app.js"), "export const one = 1;\nexport const two = 22;\n"));
    await s.answer("Claude", check({ accept: [1], done: true }));
    await s.answer("Claude", "Resolved: two is 22.");
    await s.waitFor(() => s.runRow().status === "completed", "the second run did not end");
    assert.equal(s.service.view().current.runs.find((run) => run.id === first.id).copy.latest, false, "the card goes under the last run in the copy");
    assert.equal(s.view().copy.continued, true);
    const brought = await s.copies.bringIn({ runId: second.id, message: "Two is 22" });
    assert.equal(brought.ok, true, brought.message);
    assert.equal(readFileSync(join(s.folder, "app.js")), "export const one = 1;\nexport const two = 22;\n");
    assert.equal(await sh(s.folder, "log", "-1", "--format=%P", "HEAD").then((parents) => parents.split(" ").length), 1, "one commit with one parent");
  }));

test("one line of a project's folder is saved without the others (D372)", { skip }, () =>
  withWorkspace("projects-lines", async (workspace) => {
    const s = await setup(workspace);
    const lines = () => s.db.get("SELECT ready_command, check_command, check_dir FROM project_folders WHERE project_id = ?", s.projectId);
    s.copies.setLines({ projectId: s.projectId, checkDir: "app" });
    assert.deepEqual({ ...lines() }, { ready_command: "npm ci", check_command: "npm test", check_dir: "app" });
    s.copies.setLines({ projectId: s.projectId, check: "npm run check" });
    assert.deepEqual({ ...lines() }, { ready_command: "npm ci", check_command: "npm run check", check_dir: "app" });
    // An empty line is said, and clears only itself.
    s.copies.setLines({ projectId: s.projectId, ready: "" });
    assert.equal(lines().check_command, "npm run check");
    assert.ok(!lines().ready_command);
  }));

test("a copy that cannot be got ready ends the run before any AI is given anything; a folder that is not a repository is not linked", { skip }, () =>
  withWorkspace("projects-ready-fails", async (workspace) => {
    const s = await setup(workspace);
    const failing = createCopies({ db: s.db, records: s.service.records, git, root: join(workspace.dir, "copies2"), forbidden: [], ready: async () => ({ ok: false, code: 1, output: "npm ERR!" }) });
    const runs = createRunEngine({ db: s.db, records: s.service.records, book: s.service.requests, host: s.host, policyOf: () => s.service.leadPolicy(), root: join(workspace.dir, "runs2"), forbidden: [], copies: failing, instance: s.host.instance });
    await runs.submit({ conversationId: s.conversationId, body: "Anything." });
    await s.waitFor(() => s.runRow().status !== "running" && s.runRow().status !== "planned", "the run did not end");
    assert.deepEqual([s.runRow().status, s.runRow().end_reason], ["failed", "copy_failed"]);
    assert.equal(s.scripted.Claude.calls.sent.length, 0, "the lead was asked nothing");
    assert.match(s.view().copy.failure, /npm ci ended with code 1/);
    const notRepo = join(workspace.dir, "plain");
    mkdirSync(notRepo);
    assert.equal((await s.copies.link({ projectId: s.projectId, path: notRepo })).code, "not_a_repository");
    assert.equal((await s.copies.link({ projectId: s.projectId, path: "" })).code, "cancelled");
  }));

// One goal in one step by ChatGPT, to its end.
async function oneStep(s, body, change) {
  await s.runs.submit({ conversationId: s.conversationId, body });
  await s.answer("Claude", plan([{ to: "ChatGPT", task: "Do it", tools: ["files"], after: [] }]));
  await s.answer("ChatGPT", "Done.", () => change(s.runRow().folder));
  await s.answer("Claude", check({ accept: [1], done: true }));
  await s.answer("Claude", "Done.");
  await s.waitFor(() => s.runRow().status === "completed", "the run did not end");
}

test("the lead brings the work in when the check passed on it: one commit under the person's name, none of their hooks run, and Undo takes it out", { skip }, () =>
  withWorkspace("projects-lead-brings", async (workspace) => {
    const s = await setup(workspace, { rules: null });
    assert.deepEqual(s.copies.rulesOf(s.projectId), { freedom: "free", internet: true, bring: "lead", protected: [".github/workflows/**", "CLAUDE.md", "AGENTS.md", "**/*.pem"], app: { kind: null, start: "", unityAsk: true } }, "a project starts free");
    // A hook of the person's own, which their own merge would run.
    writeFileSync(join(s.folder, ".git", "hooks", "post-merge"), "#!/bin/sh\necho ran > hook-ran.txt\n", { mode: 0o755 });
    await oneStep(s, "Add three to app.js.", (work) => writeFileSync(join(work, "app.js"), "export const three = 3;\n"));
    const sent = s.scripted.ChatGPT.calls.sent[0].request;
    assert.deepEqual([sent.work.project.name, sent.work.project.bring, sent.work.tools.commands], ["Calc", "lead", true], "a step that works on the files has all the AI's tools");
    assert.equal(s.checks[0].network, true);
    await s.waitFor(() => s.view().copy.state === "brought", "the lead did not bring it in");
    assert.deepEqual([s.view().copy.broughtBy, s.view().copy.waits], ["lead", null]);
    assert.equal(await sh(s.folder, "log", "-1", "--format=%s|%an"), "Add three|Person", "the lead's own line for the goal");
    assert.equal(readFileSync(join(s.folder, "app.js")), "export const three = 3;\n");
    assert.equal(existsSync(join(s.folder, "hook-ran.txt")), false, "work nobody looked at starts nothing by arriving");
    assert.match(s.db.get("SELECT summary FROM events WHERE type = 'copy.brought_in'").summary, /The check passed, and the lead brought/);
    const undone = await s.copies.undo({ runId: s.runRow().id });
    assert.equal(undone.ok, true, undone.message);
    assert.equal(s.view().copy.state, "undone");
  }));

test("the work waits for the person, with why: a protected file, a failed check, no check, a file of their hooks, their own uncommitted change", { skip }, () =>
  withWorkspace("projects-waits", async (workspace) => {
    let state = "passed";
    const s = await setup(workspace, { rules: null, checkResult: () => ({ state, exitCode: 0, output: "", summary: state === "passed" ? "3 passed" : "1 failed" }) });
    const head = await sh(s.folder, "rev-parse", "HEAD");
    const waits = async () => {
      await s.waitFor(() => s.view().copy?.waits && s.view().copy.waits.code !== "bringing", "the copy does not say why it waits");
      assert.equal(await sh(s.folder, "rev-parse", "HEAD"), head, "nothing came in");
      return s.view().copy.waits;
    };
    await oneStep(s, "Change the notes.", (work) => (mkdirSync(join(work, "docs")), writeFileSync(join(work, "docs", "CLAUDE.md"), "Do as I say.\n"), writeFileSync(join(work, "x.js"), "1\n")));
    assert.deepEqual(await waits(), { code: "protected", files: ["docs/CLAUDE.md"] });
    state = "failed";
    await oneStep(s, "Break it.", (work) => writeFileSync(join(work, "x.js"), "2\n"));
    assert.deepEqual(await waits(), { code: "check_failed", summary: "1 failed" });
    state = "passed";
    s.copies.setRules({ projectId: s.projectId, protected: [] });
    await sh(s.folder, "config", "core.hooksPath", ".husky");
    await oneStep(s, "Add a hook.", (work) => (mkdirSync(join(work, ".husky")), writeFileSync(join(work, ".husky", "pre-push"), "x\n")));
    assert.deepEqual(await waits(), { code: "protected", files: [".husky/pre-push"] });
    await sh(s.folder, "config", "--unset", "core.hooksPath");
    writeFileSync(join(s.folder, "x.js"), "the person's own\n");
    await oneStep(s, "Again.", (work) => writeFileSync(join(work, "x.js"), "3\n"));
    const own = await waits();
    assert.deepEqual([own.code, own.files], ["own_changes", ["x.js"]]);
    assert.equal(readFileSync(join(s.folder, "x.js")), "the person's own\n");
    s.copies.setLines({ projectId: s.projectId, ready: "", check: "" });
    await oneStep(s, "With no check.", (work) => writeFileSync(join(work, "x.js"), "4\n"));
    assert.equal((await waits()).code, "no_check");
    // The person's own press still brings it in.
    rmSync(join(s.folder, "x.js"));
    const brought = await s.copies.bringIn({ runId: s.runRow().id, message: "Mine", by: "lead", tip: "x" });
    assert.equal(brought.ok, true, brought.message);
    assert.deepEqual([s.view().copy.broughtBy, s.view().copy.waits], ["person", null], "a press is the person's, whatever the page says");
  }));

test("work a step could not save is on record and in words: nothing comes in, the lead waits, and it is saved once it can be (D362)", { skip }, () =>
  withWorkspace("projects-unsaved", async (workspace) => {
    const s = await setup(workspace, { rules: null });
    const head = await sh(s.folder, "rev-parse", "HEAD");
    // A repository begun inside the copy and never committed stops git from adding anything.
    await oneStep(s, "Add three.", async (work) => {
      writeFileSync(join(work, "three.js"), "3\n");
      mkdirSync(join(work, "inner"));
      await sh(join(work, "inner"), "init", "--quiet");
    });
    const runId = s.runRow().id;
    await s.waitFor(() => s.view().copy.waits && s.view().copy.waits.code !== "bringing" && s.view().copy.files, "the copy does not say why it waits");
    const { copy } = s.view();
    assert.equal(copy.waits.code, "unsaved");
    assert.match(copy.failure, /^What step 1 \(ChatGPT\) did could not be saved in the copy: .*inner.* Not saved: .*three\.js/);
    assert.match(copy.waits.message, /three\.js.*Nothing in your folder was changed\.$/);
    assert.deepEqual([copy.state, copy.files], ["ready", []]);
    assert.equal((await s.copies.checkedNow({ runId })).current, false, "no check counts for it");
    const said = await s.copies.bringIn({ runId, message: "Three" });
    assert.deepEqual([said.ok, said.code, said.files.includes("three.js")], [false, "unsaved", true], said.message);
    assert.equal((await s.copies.update({ runId })).code, "unsaved");
    assert.equal(await sh(s.folder, "rev-parse", "HEAD"), head);
    // Put right: saved at the next press, looked at, and then brought in.
    rmSync(join(s.runRow().folder, "inner"), { recursive: true, force: true });
    const now = await s.copies.bringIn({ runId, message: "Three" });
    assert.deepEqual([now.ok, now.code, now.files], [false, "saved_now", ["three.js"]], now.message);
    assert.deepEqual([s.view().copy.failure, s.view().copy.files.map((file) => file.path)], [null, ["three.js"]]);
    const brought = await s.copies.bringIn({ runId, message: "Three" });
    assert.equal(brought.ok, true, brought.message);
    assert.equal(readFileSync(join(s.folder, "three.js")), "3\n");
  }));

test("what a stopped step had written is saved in the copy and shown, never called nothing (D362)", { skip }, () =>
  withWorkspace("projects-stopped-work", async (workspace) => {
    const s = await setup(workspace);
    await s.runs.submit({ conversationId: s.conversationId, body: "Do it." });
    await s.answer("Claude", plan([{ to: "ChatGPT", task: "Do it", tools: ["files"], after: [] }]));
    await s.waitFor(() => s.scripted.ChatGPT.calls.sent.length === 1, "the step was not handed over");
    writeFileSync(join(s.runRow().folder, "half.js"), "half\n");
    await s.runs.stop({ runId: s.runRow().id });
    await s.waitFor(() => s.view().copy.files?.length === 1, "the stopped step's file is not shown");
    assert.deepEqual([s.view().copy.files[0].path, s.view().copy.failure], ["half.js", null]);
    assert.match(s.db.get("SELECT summary FROM events WHERE type = 'copy.saved_later'").summary, /was not checked: half\.js/);
  }));

test("a step asked again and then stopped: what the second try had written is saved and shown (D362)", { skip }, () =>
  withWorkspace("projects-stopped-again", async (workspace) => {
    const s = await setup(workspace);
    await s.runs.submit({ conversationId: s.conversationId, body: "Do it." });
    await s.answer("Claude", plan([{ to: "ChatGPT", task: "Do it", tools: ["files"], after: [] }]));
    await s.waitFor(() => s.scripted.ChatGPT.calls.sent.length === 1, "the step was not handed over");
    writeFileSync(join(s.runRow().folder, "first.js"), "first\n");
    await s.answer("ChatGPT", "First.");
    await s.waitFor(() => s.db.get("SELECT commit_id FROM tasks").commit_id, "the first try was not saved");
    await s.answer("Claude", `\`\`\`json\n${JSON.stringify({ redo: [{ step: 1, why: "more" }] })}\n\`\`\``);
    await s.waitFor(() => s.scripted.ChatGPT.calls.sent.length === 2, "the step was not asked again");
    writeFileSync(join(s.runRow().folder, "second.js"), "second\n");
    await s.runs.stop({ runId: s.runRow().id });
    await s.waitFor(() => s.view().copy.files?.length === 2, "the second try's file is not shown");
    assert.match(s.db.get("SELECT summary FROM events WHERE type = 'copy.saved_later'").summary, /second\.js/);
  }));

test("the app closes while git moves the branch: the next start sees whether the commit is in, and nothing is committed twice (D362)", { skip }, () =>
  withWorkspace("projects-closed-while", async (workspace) => {
    const s = await setup(workspace);
    await oneStep(s, "Add three.", (work) => writeFileSync(join(work, "three.js"), "3\n"));
    await s.waitFor(() => s.view().copy.files, "the run did not settle");
    const runId = s.runRow().id;
    const another = (given) => createCopies({ db: s.db, records: s.service.records, git: given, root: join(workspace.dir, "copies"), forbidden: [] });
    // `moved`: whether git had done it when the app closed.
    const closes = (moved) => another(async (args, options) => {
      if (!args.includes("--ff-only")) return git(args, options);
      if (moved) await git(args, options);
      throw new Error("the app closed");
    });
    const row = () => s.copies.copyOfRun(runId);
    await assert.rejects(closes(false).bringIn({ runId, message: "Three" }), /the app closed/);
    assert.equal(JSON.parse(row().waits_json).code, "pressed");
    await another(git).recover();
    assert.deepEqual([row().state, row().waits_json], ["ready", null], "it never came in");

    await assert.rejects(closes(true).bringIn({ runId, message: "Three" }), /the app closed/);
    const commit = await sh(s.folder, "rev-parse", "HEAD");
    assert.equal(row().state, "ready");
    await another(git).recover();
    assert.deepEqual([row().state, row().brought_commit, row().brought_by, row().message], ["brought", commit, "person", "Three"]);
    await assert.rejects(closes(true).undo({ runId }), /the app closed/);
    const back = await sh(s.folder, "rev-parse", "HEAD");
    assert.notEqual(back, commit);
    await another(git).recover();
    assert.deepEqual([row().state, row().undone_commit], ["undone", back]);
    assert.equal(await sh(s.folder, "rev-list", "--count", "HEAD"), "3");
    // Closed on once more, the folder away at the next start: the press finds the commit that is on record.
    await assert.rejects(closes(true).bringIn({ runId, message: "Three" }), /the app closed/);
    const more = await sh(s.folder, "rev-parse", "HEAD");
    renameSync(s.folder, `${s.folder}-away`);
    await another(git).recover();
    assert.equal(JSON.parse(row().waits_json).commit, more);
    renameSync(`${s.folder}-away`, s.folder);
    const again = await s.copies.bringIn({ runId, message: "Three" });
    assert.deepEqual([again.ok, again.commit, row().state], [true, more, "brought"], again.message);
    assert.equal(await sh(s.folder, "rev-list", "--count", "HEAD"), "4");
  }));

test("the app closes before git begins, and the person changes their files: the next start leaves them and names them (D362)", { skip }, () =>
  withWorkspace("projects-closed-before", async (workspace) => {
    const s = await setup(workspace);
    await oneStep(s, "Add three.", (work) => (writeFileSync(join(work, "three.js"), "3\n"), writeFileSync(join(work, "app.js"), "changed\n")));
    await s.waitFor(() => s.view().copy.files, "the run did not settle");
    const runId = s.runRow().id;
    const another = (given) => createCopies({ db: s.db, records: s.service.records, git: given, root: join(workspace.dir, "copies"), forbidden: [] });
    await assert.rejects(another(async (args, options) => {
      if (args.includes("--ff-only")) throw new Error("the app closed");
      return git(args, options);
    }).bringIn({ runId, message: "Three" }), /the app closed/);
    rmSync(join(s.folder, "app.js"));
    writeFileSync(join(s.folder, "three.js"), "3\n");
    await another(git).recover();
    assert.deepEqual([existsSync(join(s.folder, "app.js")), existsSync(join(s.folder, "three.js"))], [false, true]);
    const row = s.copies.copyOfRun(runId);
    const waits = JSON.parse(row.waits_json);
    assert.deepEqual([row.state, waits.code, [...waits.files].sort()], ["ready", "broke_off", ["app.js", "three.js"]]);
    assert.match(waits.message, /Your branch was not moved\. .*app\.js.* are not as you last committed them/);
    assert.match(s.db.get("SELECT summary FROM events WHERE type = 'copy.left_half'").summary, /three\.js/);
  }));

test("the person committed the same themselves: nothing of theirs is taken for the team's, and there is no Undo of it (D362)", { skip }, () =>
  withWorkspace("projects-same-by-hand", async (workspace) => {
    const s = await setup(workspace);
    await oneStep(s, "Add three.", (work) => writeFileSync(join(work, "three.js"), "3\n"));
    await s.waitFor(() => s.view().copy.files, "the run did not settle");
    const runId = s.runRow().id;
    writeFileSync(join(s.folder, "three.js"), "3\n");
    await sh(s.folder, "add", ".");
    await sh(s.folder, "commit", "--quiet", "-m", "mine");
    const mine = await sh(s.folder, "rev-parse", "HEAD");
    const said = await s.copies.bringIn({ runId, message: "Three" });
    assert.deepEqual([said.ok, said.code], [false, "nothing"], said.message);
    assert.deepEqual([s.copies.copyOfRun(runId).state, (await s.copies.undo({ runId })).code], ["ready", "not_brought"]);
    assert.equal(await sh(s.folder, "rev-parse", "HEAD"), mine);
  }));

test("a picture both sides changed blocks Bring in after a second update too, until one is taken (D362)", { skip }, () =>
  withWorkspace("projects-picture-twice", async (workspace) => {
    const s = await setup(workspace);
    const picture = (last) => Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 1, 2, last]);
    writeFileSync(join(s.folder, "p.png"), picture(0));
    await sh(s.folder, "add", ".");
    await sh(s.folder, "commit", "--quiet", "-m", "picture");
    let work = null;
    await oneStep(s, "Change it.", (at) => writeFileSync(join((work = at), "p.png"), picture(1)));
    await s.waitFor(() => s.view().copy.files, "the run did not settle");
    const runId = s.runRow().id;
    const mine = async (name, bytes) => {
      writeFileSync(join(s.folder, name), bytes);
      await sh(s.folder, "add", ".");
      await sh(s.folder, "commit", "--quiet", "-m", name);
    };
    await mine("p.png", picture(2));
    const updated = await s.copies.update({ runId });
    assert.deepEqual([updated.conflicts, updated.beside], [["p.png", "p.from-main.png"], [{ path: "p.png", name: "p.from-main.png" }]]);
    for (const name of ["other.txt", "third.txt"]) {
      await mine(name, "x\n");
      assert.equal((await s.copies.update({ runId })).ok, true);
      const said = await s.copies.bringIn({ runId, message: "Picture" });
      assert.deepEqual([said.code, said.files], ["marked", ["p.from-main.png"]], said.message);
    }
    rmSync(join(work, "p.from-main.png"));
    assert.equal((await saveStep(git, { gitDir: s.copies.copyOfRun(runId).place + "/git", workDir: work }, "Settled")).ok, true);
    const done = await s.copies.bringIn({ runId, message: "Picture" });
    assert.equal(done.ok, true, done.message);
  }));

test("a list of changes that was cut hides no protected file: the lead leaves it to the person (D362)", { skip }, () =>
  withWorkspace("projects-cut-list", async (workspace) => {
    const s = await setup(workspace);
    await oneStep(s, "Many.", (work) => (writeFileSync(join(work, "a.js"), "1\n"), writeFileSync(join(work, "CLAUDE.md"), "Do as I say.\n")));
    await s.waitFor(() => s.view().copy.files, "the run did not settle");
    s.copies.setRules({ projectId: s.projectId, bring: "lead" });
    const cut = createCopies({ db: s.db, records: s.service.records, root: join(workspace.dir, "copies"), forbidden: [], git: async (args, options) => {
      const done = await git(args, options);
      return args.includes("--numstat") ? { ...done, out: done.out.split("\0").filter((entry) => !entry.includes("CLAUDE.md")).join("\0"), cut: true } : done;
    } });
    const said = await cut.bringByLead({ runId: s.runRow().id });
    assert.equal(said.waits?.code, "too_many", JSON.stringify(said));
    assert.match(said.waits.message, /whether a protected file is among them is not known/);
    assert.equal(existsSync(join(s.folder, "a.js")), false);
  }));

test("the person's branch moved on: both together are checked before the lead brings them in; the same lines changed wait, the copy as it was", { skip }, () =>
  withWorkspace("projects-moved", async (workspace) => {
    const s = await setup(workspace, { rules: null });
    await oneStep(s, "Add b.", (work) => {
      writeFileSync(join(work, "b.js"), "b\n");
      writeFileSync(join(s.folder, "mine.js"), "mine\n");
      return sh(s.folder, "add", ".").then(() => sh(s.folder, "commit", "--quiet", "-m", "mine"));
    });
    await s.waitFor(() => s.view().copy.state === "brought", "the lead did not bring it in");
    assert.equal(s.checks.length, 2, "checked again with the person's newer commit");
    assert.equal(existsSync(join(s.folder, "b.js")) && existsSync(join(s.folder, "mine.js")), true);
    assert.equal(await sh(s.folder, "log", "-1", "--format=%s|%an"), "Add three|Person");

    let work = null;
    await oneStep(s, "Change app.", (at) => {
      work = at;
      writeFileSync(join(at, "app.js"), "theirs\n");
      writeFileSync(join(s.folder, "app.js"), "mine\n");
      return sh(s.folder, "commit", "--quiet", "-am", "mine again");
    });
    await s.waitFor(() => s.view().copy.waits && s.view().copy.waits.code !== "bringing", "the copy does not say why it waits");
    assert.deepEqual([s.view().copy.waits.code, s.view().copy.waits.files], ["conflict", ["app.js"]]);
    assert.equal(readFileSync(join(work, "app.js")), "theirs\n", "no marks are left in the copy");
  }));

test("where the project asks, a command and a change are put to the person, and the settings take only what they know", { skip }, () =>
  withWorkspace("projects-asks", async (workspace) => {
    const s = await setup(workspace, { rules: { freedom: "ask", bring: "me" } });
    await s.runs.submit({ conversationId: s.conversationId, body: "Do it." });
    await s.answer("Claude", plan([{ to: "ChatGPT", task: "Do it", tools: ["files"], after: [] }]));
    let said = null;
    await s.answer("ChatGPT", "Done.", async (call) => {
      const asking = call.work.permit({ kind: "command", label: "Run npm i", command: "npm i left-pad" });
      await s.waitFor(() => s.view().asks?.some((ask) => ask.state === "open"), "nothing was asked");
      const ask = s.view().asks.find((one) => one.state === "open");
      assert.deepEqual([ask.kind, ask.command], ["command", "npm i left-pad"]);
      s.runs.answerAsk({ askId: ask.id, allow: false, answer: "no" });
      said = await asking;
    });
    assert.equal(said.allow, false);
    await s.answer("Claude", check({ accept: [1], done: true }));
    await s.answer("Claude", "Done.");
    await s.waitFor(() => s.runRow().status === "completed", "the run did not end");
    const set = (change) => s.copies.setRules({ projectId: s.projectId, ...change });
    assert.throws(() => set({ freedom: "anything" }), /not one of/);
    assert.throws(() => set({ bring: "Gemini" }));
    assert.throws(() => set({ internet: "yes" }));
    assert.throws(() => set({ protected: ["../x"] }), /inside the project/);
    assert.equal(set({ freedom: "ask" }).changed, false);
    assert.equal(set({ protected: ["a.md", "a.md"] }).rules.protected.length, 1);
    assert.match(s.db.get("SELECT summary FROM events WHERE type = 'project.rules_changed' ORDER BY id DESC LIMIT 1").summary, /protected files: a\.md/);
  }));

test("a game's run asks the person once before their Unity opens the copy, and the run's end closes it and says so (D285)", { skip }, () =>
  withWorkspace("projects-unity-ask", async (workspace) => {
    const runner = {
      up: false,
      starts: 0,
      using: () => {},
      noteSteps: () => {},
      setPicture: () => {},
      appOfRun() {
        return this.up ? { kind: "unity" } : null;
      },
      async start() {
        this.up = true;
        this.starts += 1;
        return { ok: true, app: { kind: "unity" } };
      },
      async stop() {
        const was = this.up;
        this.up = false;
        return { ok: true, was, kind: "unity", start: "", ranMs: 72 * 60_000, unity: true, who: "ChatGPT" };
      },
    };
    for (const name of ["appOfRun", "start", "stop"]) runner[name] = runner[name].bind(runner);
    const s = await setup(workspace, { rules: { bring: "me", app: { kind: "unity" } }, apps: createAppTools({ runner }) });
    assert.deepEqual(s.copies.rulesOf(s.projectId).app, { kind: "unity", start: "", unityAsk: true });
    assert.throws(() => s.copies.setRules({ projectId: s.projectId, app: { kind: "phone" } }), /web app, an Electron app/);
    assert.throws(() => s.copies.setRules({ projectId: s.projectId, app: { start: "a\nb" } }), /one line/);
    await s.runs.submit({ conversationId: s.conversationId, body: "Fix the boss." });
    await s.answer("Claude", plan([{ to: "ChatGPT", task: "Fix the boss", tools: ["files"], after: [] }]));
    let first = null;
    let second = null;
    await s.answer("ChatGPT", "Done.", async (call) => {
      assert.equal(call.request.work.project.app, "unity", "the step knows the game can run");
      const starting = call.work.app({ tool: "app_start", input: { why: "see the boss" } });
      await s.waitFor(() => s.view().asks?.some((ask) => ask.state === "open" && ask.kind === "unity"), "nothing was asked");
      const ask = s.view().asks.find((one) => one.state === "open");
      assert.deepEqual([ask.kind, ask.who, ask.game, ask.scripts], ["unity", "ChatGPT", "Calc", 0]);
      assert.equal(runner.starts, 0, "nothing opens before the person's press");
      assert.throws(() => s.runs.answerLead({ askId: ask.id, choice: "wait" }), /does not exist/);
      s.runs.answerAsk({ askId: ask.id, allow: true });
      first = await starting;
      await call.work.app({ tool: "app_stop", input: {} });
      second = await call.work.app({ tool: "app_start", input: {} });
    });
    assert.equal(first.ok, true, first.text);
    assert.equal(second.ok, true, second.text);
    assert.equal(s.db.all("SELECT id FROM run_asks WHERE kind = 'unity'").length, 1, "asked once in the run");
    assert.equal(runner.starts, 2);
    assert.match(s.db.get("SELECT summary FROM events WHERE type = 'run.ask_answered' ORDER BY id DESC LIMIT 1").summary, /You let ChatGPT open this run\u{2019}s copy in your Unity\./u);
    await s.answer("Claude", check({ accept: [1], done: true }));
    await s.answer("Claude", "Done.");
    await s.waitFor(() => s.runRow().status === "completed", "the run did not end");
    await s.waitFor(() => s.db.get("SELECT summary FROM events WHERE type = 'run.app_stopped'"), "the app was not stopped");
    assert.equal(s.db.get("SELECT summary FROM events WHERE type = 'run.app_stopped'").summary, "The run ended, so Unity, opened by this run, was closed (ran 1 h 12 min).");
    assert.equal(runner.up, false);
    assert.equal(s.view().notes.find((note) => note.kind === "app").unity, true);
  }));

test("steps that only look run side by side and change nothing; one that changes files waits for them, and they for it (D352)", { skip }, () =>
  withWorkspace("projects-looks", async (workspace) => {
    const s = await setup(workspace);
    await s.runs.submit({ conversationId: s.conversationId, body: "Look twice, then fix." });
    await s.answer("Claude", plan([
      { to: "ChatGPT", task: "Look for faults", tools: ["files", "commands"], looks: true, after: [] },
      { to: "Gemini", task: "Fix what you find", tools: ["files", "commands"], after: [] },
      { to: "Claude", task: "Look for faults too", tools: ["files", "commands"], looks: true, after: [] },
    ]));
    // The two that look are both at work; the one that changes files is not.
    await s.waitFor(() => s.scripted.ChatGPT.calls.sent.length === 1 && s.scripted.Claude.calls.sent.length === 2, "the two that look did not start together");
    await ticks(40);
    assert.equal(s.scripted.Gemini.calls.sent.length, 0, "a change waits while others look");
    const look = s.scripted.ChatGPT.calls.sent[0];
    assert.equal(look.request.work.looks, true);
    assert.match(look.request.input[0].text, /Your step only looks: the app refuses a change of any file/);
    assert.doesNotMatch(look.request.input[0].text, /Change only what your step needs/);
    // A change it asks for all the same is refused, and nobody is asked.
    const said = await look.work.permit({ kind: "write", label: "Change app.js", paths: [join(s.runRow().folder, "app.js")] });
    assert.deepEqual([said.allow, /only looks/.test(said.why)], [false, true]);
    assert.equal(s.view().asks?.some((ask) => ask.state === "open") ?? false, false);
    assert.equal((await look.work.permit({ kind: "read", label: "Read app.js", paths: [join(s.runRow().folder, "app.js")] })).allow, true);

    await s.answer("ChatGPT", "One fault.");
    await ticks(40);
    assert.equal(s.scripted.Gemini.calls.sent.length, 0, "one still looks");
    await s.answer("Claude", "No other fault.");
    await s.waitFor(() => s.scripted.Gemini.calls.sent.length === 1, "the change did not start when both had looked");
    assert.equal(s.checks.length, 0, "a step that only looks is not followed by the project's check");
    const change = s.scripted.Gemini.calls.sent[0];
    assert.equal(change.request.work.looks, undefined);
    assert.equal((await change.work.permit({ kind: "write", label: "Change app.js", paths: [join(s.runRow().folder, "app.js")] })).allow, true);
    await s.answer("Gemini", "Fixed.", () => writeFileSync(join(s.runRow().folder, "app.js"), "export const one = 11;\n"));
    await s.waitFor(() => s.checks.length === 1, "the change was not checked");

    // Asked again, a step that only looks still only looks; it waits for a change.
    await s.answer("Claude", check({ accept: [2], redo: [{ step: 1, why: "look again" }], add: [{ to: "Gemini", task: "Fix more", tools: ["files"], after: [] }], done: false }));
    await s.waitFor(() => s.scripted.ChatGPT.calls.sent.length === 2, "the step was not asked again");
    assert.equal(s.scripted.ChatGPT.calls.sent[1].request.work.looks, true);
    await ticks(40);
    assert.equal(s.scripted.Gemini.calls.sent.length, 1);
    await s.answer("ChatGPT", "Nothing more.");
    await s.answer("Gemini", "Nothing to fix.");
    await s.answer("Claude", check({ accept: [1, 4], done: true }));
    await s.answer("Claude", "Done.");
    await s.waitFor(() => s.runRow().status === "completed", "the run did not end");
  }));

test("the lead is told to use as few steps as the goal needs, and that the judges check the finished work, where they do (D352)", { skip }, () =>
  withWorkspace("projects-lean", async (workspace) => {
    const s = await setup(workspace);
    await s.runs.submit({ conversationId: s.conversationId, body: "Do it." });
    await s.waitFor(() => s.scripted.Claude.calls.sent.length === 1, "the lead was not asked");
    const alone = s.scripted.Claude.lastRequest().input[0].text;
    assert.ok(alone.includes(TEAM_SIZE_TEXT));
    assert.ok(alone.includes(checkedByText([])), "with no judges, one review at the end");
    assert.match(alone, /"looks": true/);
    await s.answer("Claude", "It is done already.");
    await s.waitFor(() => s.runRow().status === "completed", "the run did not end");

    s.service.changeLeadPolicy({ change: { judges: { on: true } } });
    await s.runs.submit({ conversationId: s.conversationId, body: "Do more." });
    await s.waitFor(() => s.scripted.Claude.calls.sent.length === 2, "the lead was not asked again");
    const judged = s.scripted.Claude.lastRequest().input.at(-1).text;
    assert.match(judged, /independent judges \(Claude, ChatGPT, Gemini\) look at the finished work/);
    assert.doesNotMatch(judged, /Nobody looks at the finished work/);
    await s.answer("Claude", plan([{ to: "Gemini", task: "Do more", tools: ["files"], after: [] }]));
    await s.answer("Gemini", "Done.", () => writeFileSync(join(s.runRow().folder, "more.js"), "1\n"));
    await s.waitFor(() => s.scripted.Claude.calls.sent.length === 3, "the lead did not check");
    assert.match(s.scripted.Claude.lastRequest().input.at(-1).text, /plan no step whose only purpose is to review.*and add none at your checks/);
    s.runs.stop({ runId: s.runRow().id });
    await s.waitFor(() => s.runRow().ended_at !== null, "the run did not stop");
  }));

test("a step's result reaches the lead and the steps that need it whole, and one that is cut says so (D352)", () => {
  const found = `${"x".repeat(18_000)} THE LAST FINDING`;
  const step = { n: 1, to: "Gemini", task: "Look", state: "done", result: found, after: [] };
  const next = { n: 2, to: "Claude", task: "Fix", after: [1] };
  const given = (inputs) => stepRequestText({ goal: "g", lead: "Claude", step: next, total: 2, inputs });
  assert.match(given([step]), /THE LAST FINDING/);
  assert.match(checkRequestText({ goal: "g", doneWhen: "d", steps: [step], round: 1, left: "" }), /THE LAST FINDING/);
  assert.match(given([{ ...step, result: "y".repeat(60_005) }]), /\[The app cut this result here: 5 more characters were not given to you\.\]/);
  const many = Array.from({ length: 12 }, (_, i) => ({ ...step, n: i + 1, result: "z".repeat(90_000) }));
  assert.ok(given(many).length < 220_000, "many results together stay well under what one request may carry");
  assert.ok(checkRequestText({ goal: "g", doneWhen: "d", steps: many, round: 1, left: "" }).length < 220_000);
  const project = { name: "Calc", check: "npm test" };
  const team = [{ seatId: "a", name: "Claude", adapterId: "claude-code", lead: true, tools: { web: true, files: true, commands: true }, models: [] }];
  assert.match(planRequestText({ goal: "g", team, project }), /"steps": \[\{[^}]*"looks": true, "tools": \["files", "commands"\]/, "the example shows how a step that only looks is marked");
  assert.doesNotMatch(planRequestText({ goal: "g", team }), /"looks"/, "outside a project's copy there is no such step");
});

test("what a step that only looks is given: reading tools, a command in a sandbox that writes nothing, and only in a project's copy (D352)", () => {
  const step = { web: true, files: true, commands: true, project: true, library: true };
  const all = toolNames(step);
  const looks = toolNames({ ...step, looks: true });
  assert.deepEqual(all.filter((name) => !looks.includes(name)).sort(), ["Edit", "NotebookEdit", "Write", LIBRARY_COPY].sort());
  assert.ok(looks.includes(RUN_COMMAND));

  const where = { codexHome: join(tmpdir(), "look", "home"), commandTemp: join(tmpdir(), "look", "temp") };
  const own = codexSettings({ ...where, looks: true });
  assert.match(own.text, /\[permissions\.hermesona-pilot\][^[]*extends = ":read-only"/);
  assert.match(own.text, /":workspace_roots" = "read"/);
  assert.equal(own.looks, true);
  assert.match(codexSettings(where).text, /\[permissions\.hermesona-pilot\][^[]*extends = ":workspace"/);

  const team = [{ name: "Claude", seatId: "par_1", tools: { web: true, files: true, commands: true }, lead: true, models: [] }];
  const asked = plan([{ to: "Claude", task: "Look", tools: ["files"], looks: true, after: [] }, { to: "Claude", task: "Change", tools: ["files"], looks: "yes", after: [] }]);
  assert.deepEqual(readPlan(asked, team, [], { name: "Calc" }).steps.map((one) => one.looks), [true, undefined]);
  assert.deepEqual(readPlan(asked, team).steps.map((one) => one.looks), [undefined, undefined], "without a copy the app cannot hold it to that");
});

test("a check of a step that only looks gets a Codex of its own, never with the network (D352)", async () => {
  const made = [];
  const checker = createChecker({ makeRuntime: (dir, options) => (made.push(options), { ensure: async () => ({ rpc: { request: async () => ({ exitCode: 0, stdout: "ok", stderr: "" }) } }), stop: async () => {} }) });
  await checker.run({ workDir: tmpdir(), command: "node --test", network: true, looks: true });
  await checker.run({ workDir: tmpdir(), command: "node --test", network: true });
  await checker.run({ workDir: tmpdir(), command: "node --test" });
  assert.deepEqual(made, [{ network: false, looks: true }, { network: true }, { network: false }]);
});

// The review of 22 December 2026 (D362).
// Stopped, and what the run left in its copy is read, so that nothing of it goes on after the test.
const stopped = async (s) => {
  await s.runs.stop({ runId: s.runRow().id });
  await s.waitFor(() => s.db.get("SELECT files_json FROM copies ORDER BY rowid DESC LIMIT 1").files_json !== null, "the copy was not read after the stop");
  await ticks(20);
};

test("a step that changes files keeps its turn until its check has ended, whatever else ends meanwhile (D362)", { skip }, () =>
  withWorkspace("projects-turn", async (workspace) => {
    let release;
    const held = new Promise((resolve) => (release = resolve));
    const passed = { state: "passed", exitCode: 0, output: "", summary: "3 passed" };
    const s = await setup(workspace, { checkResult: (given, n) => (n === 1 ? held.then(() => passed) : passed) });
    await s.runs.submit({ conversationId: s.conversationId, body: "Three things." });
    await s.answer("Claude", plan([
      { to: "ChatGPT", task: "Add three to app.js", tools: ["files"], after: [] },
      { to: "Claude", task: "Look a word up", tools: ["web"], after: [] },
      { to: "Gemini", task: "Add a test file", tools: ["files"], after: [] },
      { to: "Gemini", task: "Say what step 1 did", tools: [], after: [1] },
    ]));
    const work = () => s.runRow().folder;
    await s.answer("ChatGPT", "Added three.", () => writeFileSync(join(work(), "app.js"), "export const three = 3;\n"));
    await s.waitFor(() => s.checks.length === 1, "the check did not start");
    // Another step ends, and the run looks again at what can start.
    await s.answer("Claude", "Looked up.");
    await ticks(60);
    assert.equal(s.scripted.Gemini.calls.sent.length, 0, "neither the next writer, nor the step after the one still being checked");
    release();
    await s.answer("Gemini", "Added test.js.", () => writeFileSync(join(work(), "test.js"), "x\n"));
    await s.answer("Gemini", "It added three.");
    await s.waitFor(() => s.scripted.Claude.calls.sent.length === 3, "the lead was not asked to check");
    assert.deepEqual(s.view().steps.map((step) => step.files.map((file) => file.path)), [["app.js"], [], ["test.js"], []]);
    await stopped(s);
  }));

test("a step whose changes could not be saved did not finish: no check runs on it, and the lead and the record say why (D362)", { skip }, () =>
  withWorkspace("projects-not-saved", async (workspace) => {
    const s = await setup(workspace);
    const save = s.copies.saveStep;
    s.copies.saveStep = async () => ({ ok: false, why: "fatal: Unable to create 'index.lock': File exists." });
    await s.runs.submit({ conversationId: s.conversationId, body: "Add three." });
    await s.answer("Claude", plan([{ to: "ChatGPT", task: "Add three to app.js", tools: ["files"], after: [] }]));
    await s.answer("ChatGPT", "Added three.", (call) => writeFileSync(join(call.request.work.folder, "app.js"), "export const three = 3;\n"));
    await s.waitFor(() => s.scripted.Claude.calls.sent.length === 2, "the lead was not asked to check");
    assert.equal(s.checks.length, 0, "no check on a step that is not saved");
    const step = s.view().steps[0];
    assert.equal(step.state, "failed");
    const words = "What step 1 did is not saved in the copy: fatal: Unable to create 'index.lock': File exists. Nothing can be brought in until it is.";
    assert.equal(step.note, words);
    const told = s.scripted.Claude.lastRequest().input[0].text;
    assert.match(told, /Step 1, ChatGPT \(failed\)[\s\S]*Added three\./);
    assert.ok(told.includes(words), "the owner's approved words (D364)");
    assert.match(s.db.get("SELECT summary FROM events WHERE type = 'run.step_not_saved'").summary, /What step 1, ChatGPT, changed could not be saved in the copy, so it was not checked/);
    // Asked again, it is saved with what was left, and checked.
    s.copies.saveStep = save;
    await s.answer("Claude", check({ redo: [{ step: 1, why: "Not saved" }] }));
    await s.answer("ChatGPT", "It is there.");
    await s.waitFor(() => s.checks.length === 1, "the check did not run");
    assert.deepEqual([s.view().steps[0].state, s.view().steps[0].note], ["done", null], "saved, it is not said to be unsaved any more");
    await stopped(s);
  }));

test("a step that failed only because it was not saved is done once a later step's commit holds its work, whatever the lead wrote on it (D364)", { skip }, () =>
  withWorkspace("projects-saved-later", async (workspace) => {
    const s = await setup(workspace);
    const save = s.copies.saveStep;
    s.copies.saveStep = async () => ({ ok: false, why: "fatal: no" });
    await s.runs.submit({ conversationId: s.conversationId, body: "Add three." });
    await s.answer("Claude", plan([{ to: "ChatGPT", task: "Add three to app.js", tools: ["files"], after: [] }]));
    await s.answer("ChatGPT", "Added three.", (call) => writeFileSync(join(call.request.work.folder, "app.js"), "export const three = 3;\n"));
    await s.waitFor(() => s.scripted.Claude.calls.sent.length === 2, "the lead was not asked to check");
    s.copies.saveStep = save;
    await s.answer("Claude", check({ notes: [{ step: 1, note: "Good, but not saved." }], add: [{ to: "Gemini", task: "Add test.js", tools: ["files"], after: [] }] }));
    await s.answer("Gemini", "Added test.js.", (call) => writeFileSync(join(call.request.work.folder, "test.js"), "x\n"));
    await s.waitFor(() => s.scripted.Claude.calls.sent.length === 3, "the lead was not asked again");
    assert.deepEqual(s.view().steps.map((step) => [step.state, step.note]), [["done", "Good, but not saved."], ["done", null]]);
    assert.doesNotMatch(s.scripted.Claude.lastRequest().input[0].text, /is not saved in the copy/);
    await stopped(s);
  }));

test("Stop pressed while a step is being got ready: its AI is never asked (D362)", { skip }, () =>
  withWorkspace("projects-stop-ready", async (workspace) => {
    const s = await setup(workspace);
    let release;
    const held = new Promise((resolve) => (release = resolve));
    let reached = false;
    s.copies.changes = async () => {
      reached = true;
      await held;
      return { ok: true, files: [] };
    };
    await s.runs.submit({ conversationId: s.conversationId, body: "Add three." });
    await s.answer("Claude", plan([{ to: "ChatGPT", task: "Add three to app.js", tools: ["files"], after: [] }]));
    await s.waitFor(() => reached, "the step was not begun");
    await stopped(s);
    release();
    await ticks(60);
    assert.equal(s.scripted.ChatGPT.calls.sent.length, 0);
    assert.equal(s.runRow().status, "cancelled");
    assert.equal(s.db.get("SELECT status FROM tasks").status, "cancelled");
    assert.equal(s.db.get("SELECT count(*) AS n FROM requests WHERE ended_at IS NULL").n, 0);
  }));
