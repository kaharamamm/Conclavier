// Judges for a Team Lead run (H7, D310, D311): when the lead says a run in a
// project's copy is done, files changed and the check passed on them (D320), the judges look at the work,
// each a new session that sees only what the person asked and the work. A
// finding that breaks the goal goes back to the lead, which fixes or answers
// it; after 2 rounds the person decides. Real git in throwaway folders; the
// AIs are the scripted stand-ins. Nothing reaches a provider.

import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { createRunEngine } from "../src/runs/engine.mjs";
import { createCopies } from "../src/projects/copies.mjs";
import { createGit, findGit } from "../src/projects/git.mjs";
import { DEFAULT_POLICY, changeJudges, readJudges, readPolicy } from "../src/runs/policy.mjs";
import { JUDGE_TEXT, LEAD_FINDINGS_TEXT, readAnswers, readVerdict } from "../src/runs/judges.mjs";
import { READ_TOOLS, toolNames } from "../src/claude/tools.ts";
import { asksFirst } from "../src/codex/chat.ts";
import { workOf } from "../src/chat/transcript.ts";
import { eventually } from "./support/codex.mjs";
import { withWorkspace } from "./support/helpers.mjs";
import { hostFor, scriptedAdapter, ticks } from "./support/scripted-adapter.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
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

async function setup(workspace, { connect = AIS.map((ai) => ai.label), judges = null } = {}) {
  const folder = join(workspace.dir, "person", "project");
  mkdirSync(folder, { recursive: true });
  await sh(folder, "init", "--quiet", "-b", "main");
  await sh(folder, "config", "user.name", "Person");
  await sh(folder, "config", "user.email", "person@example.invalid");
  writeFileSync(join(folder, "app.js"), "export const one = 1;\n");
  await sh(folder, "add", ".");
  await sh(folder, "commit", "--quiet", "-m", "first");

  const used = AIS.filter((ai) => connect.includes(ai.label));
  const scripted = Object.fromEntries(used.map((ai) => [ai.label, scriptedAdapter({ id: ai.id, label: `${ai.label} stand-in`, providers: [ai.provider.toLowerCase()], routes: ["subscription"], describes: { label: ai.label, provider: ai.provider, route: "subscription" } })]));
  const { db, service } = workspace.open({ adapters: Object.values(scripted).map((one) => one.adapter), requestLimits: fast });
  const { host } = hostFor(service);
  for (const ai of used) assert.equal((await host.checkConnection({ id: service.connectionFor({ adapterId: ai.id }).id })).ok, true);
  const projectId = service.createProject({ name: "Calc" }).id;
  const conversationId = service.createConversation({ projectId, title: "Goal" }).id;
  const checks = [];
  // What the check says; a test changes it (D320).
  const outcome = { state: "passed", exitCode: 0, output: "ℹ pass 3\nℹ fail 0", summary: "3 passed" };
  const checker = { run: async (given) => (checks.push(given), { ...outcome }) };
  const copies = createCopies({ db, records: service.records, git, root: join(workspace.dir, "copies"), forbidden: [], checker, ready: async () => ({ ok: true, code: 0, output: "ready" }) });
  service.useCopies(copies);
  assert.equal((await copies.link({ projectId, path: folder })).ok, true);
  copies.setLines({ projectId, ready: "npm ci", check: "npm test" });
  copies.setRules({ projectId, bring: "lead" });
  if (judges) service.changeLeadPolicy({ change: { judges } });
  const engine = (instance = host.instance) => createRunEngine({ db, records: service.records, book: service.requests, host, policyOf: () => service.leadPolicy(), root: join(workspace.dir, "runs"), forbidden: [], copies, instance });
  const runs = engine();
  const runRow = () => db.get("SELECT * FROM runs WHERE origin = 'local' ORDER BY rowid DESC LIMIT 1");
  const view = () => service.view().current.runs.at(-1);
  const answered = {};
  const answer = async (name, text, before = null) => {
    const one = scripted[name];
    const n = (answered[name] ?? 0) + 1;
    // Under the whole suite a first answer takes longer than alone (20 December 2026).
    await eventually(() => one.calls.sent.length >= n, 20_000, `${name} was not asked (${n})`);
    answered[name] = n;
    if (before) await before(one.calls.sent[n - 1]);
    one.acknowledge();
    one.content(text);
    one.complete();
    await ticks(20);
  };
  const asked = (name, n) => scripted[name].calls.sent[n - 1];
  const waitFor = (condition, label) => eventually(condition, 20_000, label);
  return { scripted, db, service, host, runs, engine, copies, conversationId, projectId, folder, runRow, view, answer, asked, waitFor, checks, outcome };
}

const json = (value) => `\`\`\`json\n${JSON.stringify(value)}\n\`\`\``;
const plan = (steps) => json({ goal: "Add three", done_when: "The check passes and app.js exports three", steps });
const APPROVED = json({ verdict: "approved", findings: [] });
const BLOCKS = { where: "app.js, line 2", seen: "three is exported as the string \"3\", not the number 3", breaks: "app.js exports three", kind: "breaks the goal" };
const SMALL = { where: "app.js, line 1", seen: "the file has no newline at its end", breaks: "the check passes", kind: "small fault" };
const VAGUE = { where: "", seen: "could be cleaner", breaks: "", kind: "breaks the goal" };

// The lead plans one step, ChatGPT does it, the check passes and the lead says done.
async function toDone(s, body = "Add a constant three to app.js.") {
  const started = await s.runs.submit({ conversationId: s.conversationId, body });
  assert.equal(started.ok, true, started.message);
  await s.answer("Claude", plan([{ to: "ChatGPT", task: "Add three to app.js", tools: ["files"], after: [] }]));
  await s.answer("ChatGPT", "Added three.", (call) => writeFileSync(join(call.request.work.folder, "app.js"), "export const one = 1;\nexport const three = \"3\";\n"));
  await s.waitFor(() => s.checks.length === 1, "the check did not run");
  await s.answer("Claude", json({ accept: [1], done: true }));
}

// ---- the settings and the texts ---------------------------------------------------------------
test("judges are on at first with the owner's three, and the person changes them: one to five, any model, any effort", () => {
  assert.deepEqual(DEFAULT_POLICY.judges, {
    on: true,
    list: [
      { adapter: "claude-code", model: "opus", effort: "medium" },
      { adapter: "codex-chat", model: "gpt-6.3-astra", effort: "medium" },
      { adapter: "antigravity", model: "gemini-4-neon", effort: "medium" },
    ],
  });
  assert.deepEqual(readPolicy(null).judges, DEFAULT_POLICY.judges);
  let judges = readJudges(null);
  judges = changeJudges(judges, { set: { index: 0, adapter: "claude-code", model: "claude-fable-5-2[1m]", effort: "high" } });
  assert.deepEqual(judges.list[0], { adapter: "claude-code", model: "claude-fable-5-2[1m]", effort: "high" });
  judges = changeJudges(judges, { add: { adapter: "codex-chat", model: "gpt-6.3-astra", effort: "low" } });
  judges = changeJudges(judges, { add: { adapter: "antigravity", model: null, effort: null } });
  assert.equal(judges.list.length, 5);
  assert.throws(() => changeJudges(judges, { add: { adapter: "codex-chat" } }), /5/);
  for (const index of [4, 3, 2, 1]) judges = changeJudges(judges, { remove: index });
  assert.throws(() => changeJudges(judges, { remove: 0 }), /One judge is the fewest/);
  assert.equal(changeJudges(judges, { on: false }).on, false);
  assert.throws(() => changeJudges(judges, { add: { adapter: "somebody-else" } }));
  // Kept off by the person, judges stay off when read back.
  assert.equal(readJudges({ on: false, list: [] }).on, false);
});

// The approved page stays in the private repository; the public one has only the app.
const APPROVED_PAGE = join(HERE, "..", "..", "design", "h7-judges", "judges.html");
test("the judge's text and the lead's findings text are the approved ones, word for word", { skip: !existsSync(APPROVED_PAGE) && "the design page is not here" }, () => {
  const page = readFileSync(APPROVED_PAGE, "utf8").replace(/<[^>]*>/g, " ").replace(/\s+/g, " ");
  for (const paragraph of JUDGE_TEXT.split("\n\n")) assert.ok(page.includes(paragraph), `not on the approved page: ${paragraph.slice(0, 60)}`);
  assert.equal(JUDGE_TEXT.split("\n\n").length, 4);
  assert.ok(page.includes(LEAD_FINDINGS_TEXT), "the lead's text is not the approved one");
});

test("a judge's answer is read strictly: a finding with no place, evidence or words of the goal is dropped and counted", () => {
  const read = readVerdict(json({ verdict: "not approved", findings: [BLOCKS, SMALL, VAGUE, { ...BLOCKS, kind: "style" }] }));
  assert.equal(read.ok, true);
  assert.deepEqual(read.findings.map((finding) => finding.kind), ["blocks", "small"]);
  assert.equal(read.dropped, 2);
  assert.deepEqual(readVerdict(APPROVED), { ok: true, verdict: "approved", findings: [], dropped: 0 });
  assert.equal(readVerdict("Looks fine to me!").ok, false);
  // Claude wrote a sentence and then its verdict, with no block (D366). What
  // is not at the end, or does not end it, is not its verdict.
  const bare = JSON.stringify({ verdict: "approved", findings: [] });
  assert.equal(readVerdict(`I looked for {this} first.\n\n${bare}`).verdict, "approved");
  assert.equal(readVerdict(`Words.\n${JSON.stringify({ verdict: "not approved", findings: [BLOCKS] }, null, 2)}`).findings.length, 1);
  assert.equal(readVerdict(`Words.\n${bare}\nBut I am not sure.`).ok, false);
  assert.equal(readVerdict(`I would not write ${bare}`).ok, false);
  // Gemini wrote \` inside a string, an escape JSON does not have: still read.
  const escaped = readVerdict('{"verdict": "not approved", "findings": [{"where": "README.md:10", "seen": "an empty list returns \\`NaN\\` here", "breaks": "each returns 0", "kind": "breaks the goal"}]}');
  assert.deepEqual([escaped.ok, escaped.findings[0]?.seen], [true, "an empty list returns `NaN` here"]);
  assert.equal(readVerdict(json({ findings: [] })).ok, false, "no verdict");
  // The lead's answers: a step it added, or a reason; anything else is no answer.
  const answers = readAnswers({ answers: [{ finding: 1, step: 3 }, { finding: 2, reason: "The goal sets no limit." }, { finding: 3, step: 9 }, { finding: 7, reason: "x" }] }, 3, [{ n: 3 }]);
  assert.deepEqual([...answers], [[1, { step: 3 }], [2, { reason: "The goal sets no limit." }]]);
});

test("a judge's tools only read: Claude gets Read, Glob and Grep; Codex the read-only profile; the work says it is a judge", () => {
  assert.deepEqual(toolNames({ web: false, files: true, commands: true, project: true, readOnly: true }), [...READ_TOOLS]);
  assert.deepEqual(toolNames({ web: false, files: true, commands: false, project: true, readOnly: true, app: "web" }).slice(0, 3), ["Read", "Glob", "Grep"]);
  assert.ok(toolNames({ web: false, files: true, commands: false, project: true }).includes("Write"), "a step still writes");
  const project = { name: "Calc", freedom: "free", internet: false, bring: "lead", check: "npm test", protected: [], app: null };
  assert.equal(asksFirst({ role: "member", folder: "C:/x", tools: { web: false, files: true, commands: false }, sites: [], programs: [], project }), false);
  assert.equal(asksFirst({ role: "member", folder: "C:/x", tools: { web: false, files: true, commands: false }, sites: [], programs: [], project, judge: true }), true);
  const work = workOf({ role: "member", folder: "C:/x", tools: { web: false, files: true, commands: false }, project, judge: true });
  assert.equal(work?.judge, true);
  assert.equal(workOf({ role: "member", folder: "C:/x", tools: { web: false, files: true, commands: false }, judge: true })?.judge, undefined, "a judge only in a project's copy");
});

// ---- runs --------------------------------------------------------------------------------------
test("the judges find what breaks the goal; the lead fixes it; new judges approve; then the report and the lead brings it in", { skip }, () =>
  withWorkspace("judges-fix", async (workspace) => {
    const s = await setup(workspace);
    await toDone(s, "Add a constant three to app.js.\nIt must be a number.");

    // Round 1: every judge a new session, given the goal and the work, never the lead's words.
    await s.waitFor(() => s.scripted.ChatGPT.calls.sent.length === 2 && s.scripted.Gemini.calls.sent.length === 1 && s.scripted.Claude.calls.sent.length === 3, "the judges were not asked");
    for (const call of [s.asked("Claude", 3), s.asked("ChatGPT", 2), s.asked("Gemini", 1)]) {
      const text = call.request.input[0].text;
      assert.ok(text.startsWith(JUDGE_TEXT), "a judge gets the approved text first");
      assert.match(text, /The person's goal: Add three/);
      assert.match(text, /> It must be a number\./);
      assert.match(text, /The project's check on the last change: passed · 3 passed \(npm test\)/);
      assert.match(text, /Files the team changed in this run: app\.js\./);
      assert.doesNotMatch(text, /Added three\./, "a judge never sees a step's answer");
      assert.equal(call.request.work.judge, true);
      assert.deepEqual(call.request.work.tools, { web: false, files: true, commands: false, pictures: false });
      assert.equal(call.request.input.length, 1, "a new session: nothing carried");
    }
    // A judge's "may I?": reading the copy yes, anything else no.
    const work = s.runRow().folder;
    const judge = s.asked("Gemini", 1);
    assert.deepEqual(await judge.work.permit({ kind: "read", paths: [join(work, "app.js")], label: "Read app.js" }), { allow: true });
    assert.equal((await judge.work.permit({ kind: "write", paths: [join(work, "app.js")], label: "Wrote app.js" })).allow, false);
    assert.equal((await judge.work.permit({ kind: "command", command: "npm test", label: "Ran npm test" })).allow, false);
    assert.equal((await judge.work.permit({ kind: "read", paths: [join(s.folder, "app.js")], label: "Read the person's app.js" })).allow, false);

    await s.answer("Claude", json({ verdict: "not approved", findings: [BLOCKS, SMALL, VAGUE] }));
    await s.answer("ChatGPT", APPROVED);
    await s.answer("Gemini", APPROVED);

    // The lead gets only the finding that breaks the goal, and plans a fix.
    await s.waitFor(() => s.scripted.Claude.calls.sent.length === 4, "the lead was not given the findings");
    const toLead = s.asked("Claude", 4).request.input.at(-1).text;
    assert.ok(toLead.startsWith(LEAD_FINDINGS_TEXT));
    assert.match(toLead, /Finding 1, by Claude:\nWhere: app\.js, line 2/);
    assert.doesNotMatch(toLead, /Finding 2/);
    assert.doesNotMatch(toLead, /no newline/);
    await s.answer("Claude", json({ add: [{ to: "Gemini", task: "Make three the number 3", tools: ["files"], after: [] }], answers: [{ finding: 1, step: 2 }] }));
    await s.answer("Gemini", "Fixed.", (call) => writeFileSync(join(call.request.work.folder, "app.js"), "export const one = 1;\nexport const three = 3;\n"));
    await s.waitFor(() => s.checks.length === 2, "the fix was not checked");
    await s.answer("Claude", json({ accept: [2], done: true }));

    // Round 2: new sessions, all approve, then the report.
    await s.waitFor(() => s.scripted.Claude.calls.sent.length === 6 && s.scripted.ChatGPT.calls.sent.length === 3 && s.scripted.Gemini.calls.sent.length === 3, "round 2 did not start");
    await s.answer("Claude", APPROVED);
    await s.answer("ChatGPT", APPROVED);
    await s.answer("Gemini", APPROVED);
    await s.waitFor(() => s.scripted.Claude.calls.sent.length === 7, "the lead was not asked for its report");
    assert.doesNotMatch(s.asked("Claude", 7).request.input.at(-1).text, /judge/i, "the report's text is unchanged");
    await s.answer("Claude", "Three is in app.js, as a number.");
    await s.waitFor(() => s.runRow().status === "completed", "the run did not end");
    await s.waitFor(() => s.view().copy?.brought, "the lead did not bring the work in after the judges approved");

    const rows = s.db.all("SELECT round, position, label, state, dropped FROM run_judges ORDER BY round, position");
    assert.deepEqual(rows.map((row) => [row.round, row.label, row.state, row.dropped]), [[1, "Claude", "findings", 1], [1, "ChatGPT", "approved", 0], [1, "Gemini", "approved", 0], [2, "Claude", "approved", 0], [2, "ChatGPT", "approved", 0], [2, "Gemini", "approved", 0]]);
    const shown = s.view().judges;
    assert.equal(shown.rounds, 2);
    const claude1 = shown.each[0];
    assert.deepEqual(claude1.findings.map((finding) => [finding.kind, finding.answer]), [["blocks", { step: 2, to: "Gemini" }], ["small", null]]);
    assert.deepEqual(shown.lines.map((line) => line.kind), ["judged", "answered", "judged"]);
    // Judges' answers are not messages of the chat.
    assert.equal(s.service.view().current.messages.filter((message) => /verdict/.test(message.body ?? "")).length, 0);
    // A judge's seat is not a member of the chat.
    assert.equal(s.db.get("SELECT COUNT(*) AS n FROM participants WHERE conversation_id = ? AND removed_at IS NULL AND duty = 'judge'", s.conversationId).n, 0);
  }));

test("a finding the lead answers without changing anything goes to the person's card at once; Accept the work ends it", { skip }, () =>
  withWorkspace("judges-card", async (workspace) => {
    const s = await setup(workspace, { judges: { set: { index: 0, adapter: "codex-chat", model: "gpt-6.3-astra", effort: "medium" } } });
    s.service.changeLeadPolicy({ change: { judges: { remove: 2 } } });
    s.service.changeLeadPolicy({ change: { judges: { remove: 1 } } });
    await toDone(s);
    // One judge, ChatGPT; the lead answers with a reason and changes nothing,
    // so new judges would see the same work: the person decides now (D314).
    await s.answer("ChatGPT", json({ verdict: "not approved", findings: [BLOCKS] }));
    await s.answer("Claude", json({ answers: [{ finding: 1, reason: "A string \"3\" is what the brief asked for." }] }));
    await s.waitFor(() => s.runRow().status === "waiting_for_user", "the run did not wait for the person");
    assert.equal(s.scripted.ChatGPT.calls.sent.length, 2, "the step and one judge: no second round over the same work");
    const ask = s.view().asks.find((one) => one.kind === "judges");
    assert.equal(ask.state, "open");
    assert.deepEqual([ask.round, ask.done, ask.total, ask.check, ask.findings.length, ask.answered.length], [1, 1, 1, "passed", 1, 1]);
    // Only the judges' own answer settles that card.
    await assert.rejects(async () => s.runs.answerAsk({ askId: ask.id, allow: true }), /does not exist/);
    assert.throws(() => s.runs.answerJudges({ askId: ask.id, choice: "maybe" }), /not an answer/);
    assert.equal(s.runs.changeRunJudges({ runId: s.runRow().id, change: { on: false } }).code, "judging", "the judges are not changed once judging started");
    assert.equal(s.runs.answerJudges({ askId: ask.id, choice: "accept" }).ok, true);
    assert.equal(s.runs.answerJudges({ askId: ask.id, choice: "accept" }).code, "already_decided");
    await s.waitFor(() => s.scripted.Claude.calls.sent.length === 4, "the lead was not asked for its report");
    await s.answer("Claude", "Done; the person accepted the work.");
    await s.waitFor(() => s.runRow().status === "completed", "the run did not end");
    assert.equal(s.view().asks.find((one) => one.kind === "judges").answer, "accept");
  }));

test("a word to the lead while the judges' card waits: the lead reads it, and where it changes the plan the card closes, the new step runs and new judges look (D353)", { skip }, () =>
  withWorkspace("judges-said", async (workspace) => {
    const s = await setup(workspace, { judges: { set: { index: 0, adapter: "codex-chat", model: "gpt-6.3-astra", effort: "medium" } } });
    s.service.changeLeadPolicy({ change: { judges: { remove: 2 } } });
    s.service.changeLeadPolicy({ change: { judges: { remove: 1 } } });
    await toDone(s);
    await s.answer("ChatGPT", json({ verdict: "not approved", findings: [BLOCKS] }));
    await s.answer("Claude", json({ answers: [{ finding: 1, reason: "A string is what the brief asked for." }] }));
    await s.waitFor(() => s.runRow().status === "waiting_for_user", "the run did not wait for the person");
    // A question changes nothing: the card goes on waiting.
    assert.equal(s.runs.say({ conversationId: s.conversationId, body: "Is it a string?" }).ok, true);
    await s.answer("Claude", "Yes, a string.");
    await s.waitFor(() => s.service.view().current.messages.some((message) => message.leadSaid), "no answer");
    assert.equal(s.view().asks.find((one) => one.kind === "judges").state, "open");
    // An order does.
    assert.equal(s.runs.say({ conversationId: s.conversationId, body: "Make it a number." }).ok, true);
    await s.answer("Claude", `A number, then.\n${json({ add: [{ to: "Gemini", task: "Make three a number", tools: ["files"], after: [] }] })}`);
    await s.waitFor(() => s.view().asks.find((one) => one.kind === "judges").state === "withdrawn", "the card did not close");
    await s.answer("Gemini", "Made it one.", (call) => writeFileSync(join(call.request.work.folder, "app.js"), "export const one = 1;\nexport const three = 3;\n"));
    await s.answer("Claude", json({ accept: [2], done: true }));
    await s.answer("ChatGPT", APPROVED);
    assert.match(s.asked("ChatGPT", 3).request.input.map((turn) => turn.text).join("\n"), /> Make it a number\./, "the new judges know what the person said");
    await s.answer("Claude", "Done.");
    await s.waitFor(() => s.runRow().status === "completed", "the run did not end");
  }));

test("a word to the lead while the judges look: new work means new judges after it (D353)", { skip }, () =>
  withWorkspace("judges-said-during", async (workspace) => {
    const s = await setup(workspace, { judges: { set: { index: 0, adapter: "codex-chat", model: "gpt-6.3-astra", effort: "medium" } } });
    s.service.changeLeadPolicy({ change: { judges: { remove: 2 } } });
    s.service.changeLeadPolicy({ change: { judges: { remove: 1 } } });
    await toDone(s);
    await s.waitFor(() => s.scripted.ChatGPT.calls.sent.length === 2, "the judge was not asked");
    s.runs.say({ conversationId: s.conversationId, body: "And a four." });
    await s.answer("Claude", `A four too.\n${json({ add: [{ to: "Gemini", task: "Add four", tools: ["files"], after: [] }] })}`);
    await ticks(20);
    assert.equal(s.scripted.Gemini.calls.sent.length, 0, "no file changes while a judge looks");
    await s.answer("ChatGPT", APPROVED);
    await s.answer("Gemini", "Added.", (call) => writeFileSync(join(call.request.work.folder, "app.js"), "export const one = 1;\nexport const three = 3;\nexport const four = 4;\n"));
    await s.answer("Claude", json({ accept: [2], done: true }));
    await s.answer("ChatGPT", APPROVED);
    await s.answer("Claude", "Done.");
    await s.waitFor(() => s.runRow().status === "completed", "the run did not end");
    assert.equal(s.runRow().judge_rounds, 2);
  }));

test("after 2 rounds a finding that still breaks the goal stops the run on the person's card; One more round: the lead fixes again and new judges look a third time", { skip }, () =>
  withWorkspace("judges-more", async (workspace) => {
    const s = await setup(workspace, { judges: { remove: 2 } });
    s.service.changeLeadPolicy({ change: { judges: { remove: 1 } } });
    await toDone(s);
    // One judge, Claude: Claude's calls are the lead's and the judge's, in turn.
    await s.answer("Claude", json({ verdict: "not approved", findings: [BLOCKS] }));
    await s.answer("Claude", json({ add: [{ to: "ChatGPT", task: "Make three a number", tools: ["files"], after: [] }], answers: [{ finding: 1, step: 2 }] }));
    await s.answer("ChatGPT", "Tried.", (call) => writeFileSync(join(call.request.work.folder, "app.js"), "export const one = 1;\nexport const three = \"3\";\n"));
    await s.answer("Claude", json({ accept: [2], done: true }));
    await s.answer("Claude", json({ verdict: "not approved", findings: [BLOCKS] }));
    await s.waitFor(() => s.view().asks.some((one) => one.kind === "judges" && one.state === "open"), "no card");
    const ask = s.view().asks.find((one) => one.kind === "judges");
    assert.equal(ask.round, 2);
    assert.equal(s.runs.answerJudges({ askId: ask.id, choice: "more" }).ok, true);
    await s.answer("Claude", json({ add: [{ to: "ChatGPT", task: "Make three a number", tools: ["files"], after: [] }], answers: [{ finding: 1, step: 3 }] }));
    await s.answer("ChatGPT", "Fixed.", (call) => writeFileSync(join(call.request.work.folder, "app.js"), "export const one = 1;\nexport const three = 3;\n"));
    await s.answer("Claude", json({ accept: [3], done: true }));
    await s.answer("Claude", APPROVED);
    await s.answer("Claude", "Done.");
    await s.waitFor(() => s.runRow().status === "completed", "the run did not end");
    assert.deepEqual([s.runRow().judge_rounds, s.runRow().judge_extra], [3, 1]);
  }));

test("a judge whose AI is not here is skipped and said; with every judge skipped the run ends as before, not judged", { skip }, () =>
  withWorkspace("judges-skipped", async (workspace) => {
    const s = await setup(workspace, { connect: ["Claude", "ChatGPT"] });
    await toDone(s);
    await s.answer("Claude", APPROVED);
    await s.answer("ChatGPT", APPROVED);
    await s.answer("Claude", "Done.");
    await s.waitFor(() => s.runRow().status === "completed", "the run did not end");
    const gemini = s.view().judges.each.find((judge) => judge.adapter === "antigravity");
    assert.deepEqual([gemini.state, gemini.why], ["skipped", "Gemini did not judge: it is not connected in Conclavier."]);

    // Only Gemini judges the next run: nobody can, and it ends without judges.
    s.service.changeLeadPolicy({ change: { judges: { remove: 0 } } });
    s.service.changeLeadPolicy({ change: { judges: { remove: 0 } } });
    const again = await s.runs.submit({ conversationId: s.conversationId, body: "Add four." });
    assert.equal(again.ok, true, again.message);
    await s.answer("Claude", plan([{ to: "ChatGPT", task: "Add four", tools: ["files"], after: [] }]));
    await s.answer("ChatGPT", "Added.", (call) => writeFileSync(join(call.request.work.folder, "four.js"), "export const four = 4;\n"));
    await s.answer("Claude", json({ accept: [1], done: true }));
    await s.answer("Claude", "Done.");
    await s.waitFor(() => s.runRow().status === "completed", "the second run did not end");
    assert.match(s.view().judges.lines.at(-1).text, /No judge could look at the work in round 1/);
  }));

test("the plan card's Change: judges of one run changed until judging starts, Settings unchanged; off, the run is not judged", { skip }, () =>
  withWorkspace("judges-change", async (workspace) => {
    const s = await setup(workspace);
    const started = await s.runs.submit({ conversationId: s.conversationId, body: "Add three." });
    assert.equal(started.ok, true);
    await s.waitFor(() => s.view()?.judges?.changeable === true, "the plan card cannot change the judges");
    assert.equal(s.runs.changeRunJudges({ runId: s.runRow().id, change: { on: false } }).ok, true);
    assert.equal(s.service.leadPolicy().judges.on, true, "Settings stay as they are");
    await s.answer("Claude", plan([{ to: "ChatGPT", task: "Add three", tools: ["files"], after: [] }]));
    await s.answer("ChatGPT", "Added.", (call) => writeFileSync(join(call.request.work.folder, "app.js"), "export const three = 3;\n"));
    await s.answer("Claude", json({ accept: [1], done: true }));
    await s.answer("Claude", "Done.");
    await s.waitFor(() => s.runRow().status === "completed", "the run did not end");
    assert.equal(s.db.get("SELECT COUNT(*) AS n FROM run_judges").n, 0);
    assert.equal(s.scripted.Gemini.calls.sent.length, 0);
  }));

// The independent review of 20 December 2026 (D314).
test("paused while the lead says done, then the judges turned off: no judge is asked after the pause", { skip }, () =>
  withWorkspace("judges-paused-off", async (workspace) => {
    const s = await setup(workspace);
    const started = await s.runs.submit({ conversationId: s.conversationId, body: "Add three." });
    assert.equal(started.ok, true);
    await s.answer("Claude", plan([{ to: "ChatGPT", task: "Add three", tools: ["files"], after: [] }]));
    await s.answer("ChatGPT", "Added.", (call) => writeFileSync(join(call.request.work.folder, "app.js"), "export const three = 3;\n"));
    await s.waitFor(() => s.checks.length === 1, "the check did not run");
    await s.waitFor(() => s.scripted.Claude.calls.sent.length === 2, "the lead was not asked to check");
    assert.equal(s.runs.pause({ runId: s.runRow().id }).ok, true);
    await s.answer("Claude", json({ accept: [1], done: true }));
    await ticks(40);
    assert.equal(s.runs.changeRunJudges({ runId: s.runRow().id, change: { on: false } }).ok, true);
    assert.equal(s.runs.resume({ runId: s.runRow().id }).ok, true);
    await s.answer("Claude", "Done.");
    await s.waitFor(() => s.runRow().status === "completed", "the run did not end");
    assert.equal(s.db.get("SELECT COUNT(*) AS n FROM run_judges").n, 0);
    assert.deepEqual([s.scripted.ChatGPT.calls.sent.length, s.scripted.Gemini.calls.sent.length], [1, 0]);
  }));

test("every judge answered and none could be read: the run ends, and the lead does not bring the work in", { skip }, () =>
  withWorkspace("judges-unread", async (workspace) => {
    const s = await setup(workspace, { judges: { remove: 2 } });
    s.service.changeLeadPolicy({ change: { judges: { remove: 1 } } });
    await toDone(s);
    await s.answer("Claude", "Looks fine to me, not approved really.");
    await s.answer("Claude", "Done.");
    await s.waitFor(() => s.runRow().status === "completed", "the run did not end");
    await s.waitFor(() => s.view().copy?.waits?.code === "not_judged", "the work did not wait for the person");
    assert.equal(s.view().copy.state, "ready");
    assert.match(s.view().judges.lines.at(-1).text, /No judge.s answer could be read in round 1/);
  }));

// The judges look only at changed work its check passed on as it is now (D320).
// Nothing changed is not "the check did not pass" (live run of 20 December 2026).
test("nothing changed: the judges do not look, and the run says so, not that the check failed", { skip }, () =>
  withWorkspace("judges-no-change", async (workspace) => {
    const s = await setup(workspace);
    const started = await s.runs.submit({ conversationId: s.conversationId, body: "Review app.js, change nothing." });
    assert.equal(started.ok, true, started.message);
    await s.answer("Claude", plan([{ to: "ChatGPT", task: "Read app.js and say what it exports; change no files", tools: ["files", "commands"], after: [] }]));
    await s.answer("ChatGPT", "It exports one.");
    await s.answer("Claude", json({ accept: [1], done: true }));
    await s.answer("Claude", "It exports one.");
    await s.waitFor(() => s.runRow().status === "completed", "the run did not end");
    assert.equal(s.checks.length, 0, "with nothing changed no check is run");
    assert.equal(s.db.get("SELECT COUNT(*) AS n FROM run_judges").n, 0);
    assert.deepEqual([s.scripted.ChatGPT.calls.sent.length, s.scripted.Gemini.calls.sent.length], [1, 0]);
    const line = s.view().judges.lines.at(-1).text;
    assert.equal(line, "The judges did not look: the team changed no files, so there was no work for them to judge.");
    assert.doesNotMatch(line, /did not pass/);
    assert.equal(JSON.parse(s.db.get("SELECT data_json FROM events WHERE type = 'run.not_judged'").data_json).why, "no_change");
  }));

test("the check failed on the last change, or could not run: the judges do not look, and the run says which", { skip }, () =>
  withWorkspace("judges-check-not-passed", async (workspace) => {
    const s = await setup(workspace);
    Object.assign(s.outcome, { state: "failed", exitCode: 1, output: "ℹ fail 1", summary: "1 failed" });
    await toDone(s);
    await s.answer("Claude", "Done, but the check fails.");
    await s.waitFor(() => s.runRow().status === "completed", "the run did not end");
    assert.equal(s.db.get("SELECT COUNT(*) AS n FROM run_judges").n, 0);
    assert.equal(s.view().judges.lines.at(-1).text, "The judges did not look at the work: the project\u2019s check did not pass on the last change.");

    Object.assign(s.outcome, { state: "not_run", exitCode: null, output: "", summary: "Codex is not available to run the check in its sandbox." });
    const again = await s.runs.submit({ conversationId: s.conversationId, body: "Add four." });
    assert.equal(again.ok, true, again.message);
    await s.answer("Claude", plan([{ to: "ChatGPT", task: "Add four", tools: ["files"], after: [] }]));
    await s.answer("ChatGPT", "Added.", (call) => writeFileSync(join(call.request.work.folder, "four.js"), "export const four = 4;\n"));
    await s.waitFor(() => s.checks.length === 2, "the check did not run");
    await s.answer("Claude", json({ accept: [1], done: true }));
    await s.answer("Claude", "Done.");
    await s.waitFor(() => s.runRow().status === "completed", "the second run did not end");
    assert.equal(s.db.get("SELECT COUNT(*) AS n FROM run_judges").n, 0);
    assert.equal(s.view().judges.lines.at(-1).text, "The judges did not look at the work: the project\u2019s check could not run on the last change.");
  }));

test("a change the check has not seen is checked before the judges look, and they are told that check", { skip }, () =>
  withWorkspace("judges-unseen-change", async (workspace) => {
    const s = await setup(workspace);
    const started = await s.runs.submit({ conversationId: s.conversationId, body: "Add three." });
    assert.equal(started.ok, true, started.message);
    await s.answer("Claude", plan([{ to: "ChatGPT", task: "Add three to app.js", tools: ["files"], after: [] }]));
    await s.answer("ChatGPT", "Added three.", (call) => writeFileSync(join(call.request.work.folder, "app.js"), "export const one = 1;\nexport const three = 3;\n"));
    await s.waitFor(() => s.checks.length === 1, "the check did not run");
    // A commit after the check, as a step cut off when the app closed leaves one.
    const copy = s.db.get("SELECT place FROM copies ORDER BY rowid DESC LIMIT 1");
    const gitDir = join(copy.place, "git");
    const workDir = join(copy.place, "work");
    writeFileSync(join(workDir, "late.js"), "export const late = 1;\n");
    await sh(workDir, `--git-dir=${gitDir}`, `--work-tree=${workDir}`, "add", "late.js");
    await sh(workDir, `--git-dir=${gitDir}`, `--work-tree=${workDir}`, "-c", "user.name=Step", "-c", "user.email=step@example.invalid", "commit", "--quiet", "-m", "Step 1, cut off when Conclavier closed, not checked");
    Object.assign(s.outcome, { summary: "4 passed", output: "ℹ pass 4" });
    await s.answer("Claude", json({ accept: [1], done: true }));
    await s.waitFor(() => s.checks.length === 2, "the unseen change was not checked before the judges");
    await s.waitFor(() => s.scripted.Gemini.calls.sent.length === 1, "the judges did not look");
    const text = s.asked("Gemini", 1).request.input[0].text;
    assert.match(text, /The project's check on the last change: passed · 4 passed \(npm test\)/);
    assert.match(text, /Files the team changed in this run: app\.js, late\.js\./);
    // Nothing of the run goes on after the test.
    await s.waitFor(() => s.scripted.Claude.calls.sent.length === 3 && s.scripted.ChatGPT.calls.sent.length === 2, "not every judge was asked");
    await s.runs.stop({ runId: s.runRow().id });
    await s.waitFor(() => s.db.get("SELECT files_json FROM copies ORDER BY rowid DESC LIMIT 1").files_json !== null, "the copy was not read after the stop");
    await ticks(20);
  }));

// The review of 22 December 2026 (D362).
test("paused as the judges are about to be asked, every one of them is asked after Resume (D362)", { skip }, () =>
  withWorkspace("judges-paused-all", async (workspace) => {
    const s = await setup(workspace);
    const seen = s.copies.checkedNow;
    let looks = 0;
    s.copies.checkedNow = async (given) => {
      const now = await seen(given);
      // The second look is the round's own: its judges are asked right after it.
      if ((looks += 1) === 2) s.runs.pause({ runId: s.runRow().id });
      return now;
    };
    await toDone(s);
    await s.waitFor(() => s.runRow().paused_at !== null, "the run was not paused");
    await ticks(40);
    assert.equal(s.scripted.Gemini.calls.sent.length, 0);
    assert.equal(s.runs.resume({ runId: s.runRow().id }).ok, true);
    await s.waitFor(() => s.scripted.Claude.calls.sent.length === 3 && s.scripted.ChatGPT.calls.sent.length === 2 && s.scripted.Gemini.calls.sent.length === 1, "not every judge was asked after Resume");
    for (const name of ["Claude", "ChatGPT", "Gemini"]) await s.answer(name, APPROVED);
    await s.answer("Claude", "Done.");
    await s.waitFor(() => s.runRow().status === "completed", "the run did not end");
  }));

test("a judge whose AI came down to the share kept while it waited to start is skipped, not asked (D362)", { skip }, () =>
  withWorkspace("judges-share-late", async (workspace) => {
    const s = await setup(workspace);
    const seen = s.copies.checkedNow;
    let looks = 0;
    s.copies.checkedNow = async (given) => {
      const now = await seen(given);
      // The second look is the round's own, after its judges were chosen.
      if ((looks += 1) === 2) s.db.run("INSERT OR REPLACE INTO limit_readings (connection_id, window, label, left_fraction, resets_at, read_at, adapter) SELECT id, 'seven_day', 'This week', 0.1, ?, ?, 'antigravity' FROM connections WHERE adapter = 'antigravity'", new Date(Date.now() + 86_400_000).toISOString(), s.service.records.iso());
      return now;
    };
    await toDone(s);
    for (const name of ["Claude", "ChatGPT"]) await s.answer(name, APPROVED);
    await s.answer("Claude", "Done.");
    await s.waitFor(() => s.runRow().status === "completed", "the run did not end");
    assert.equal(s.scripted.Gemini.calls.sent.length, 0);
    const row = s.db.get("SELECT state, why FROM run_judges WHERE adapter = 'antigravity'");
    assert.equal(row.state, "skipped");
    assert.match(row.why, /down to the 20% of its week you keep/);
  }));

test("the app closed on the judges' card, and the lead then asks a step again: new judges look, not the old card (D362)", { skip }, () =>
  withWorkspace("judges-card-redo", async (workspace) => {
    const s = await setup(workspace, { judges: { set: { index: 0, adapter: "antigravity", model: null, effort: null } } });
    s.service.changeLeadPolicy({ change: { judges: { remove: 2 } } });
    s.service.changeLeadPolicy({ change: { judges: { remove: 1 } } });
    await toDone(s);
    await s.answer("Gemini", json({ verdict: "not approved", findings: [BLOCKS] }));
    await s.answer("Claude", json({ answers: [{ finding: 1, reason: "A string is what the brief asked for." }] }));
    await s.waitFor(() => s.runRow().status === "waiting_for_user", "the run did not wait for the person");
    s.runs.shutdown();
    const later = s.engine("another-program");
    assert.equal(later.goOn({ runId: s.runRow().id }).ok, true);
    await s.answer("Claude", json({ redo: [{ step: 1, why: "It must be a number", task: "Make three a number" }] }));
    await s.answer("ChatGPT", "Made it one.", (call) => writeFileSync(join(call.request.work.folder, "app.js"), "export const one = 1;\nexport const three = 3;\n"));
    await s.answer("Claude", json({ accept: [1], done: true }));
    await s.waitFor(() => s.scripted.Gemini.calls.sent.length === 2, "no new judge looked at the new work");
    assert.equal(s.view().asks.filter((ask) => ask.kind === "judges" && ask.state === "open").length, 0);
    await s.answer("Gemini", APPROVED);
    await s.answer("Claude", "Done.");
    await s.waitFor(() => s.runRow().status === "completed", "the run did not end");
  }));

test("the clock of a run stands while the judges' card waits, and while it is paused, whichever ends first (D362)", { skip }, () =>
  withWorkspace("judges-card-clock", async (workspace) => {
    const s = await setup(workspace, { judges: { set: { index: 0, adapter: "antigravity", model: null, effort: null } } });
    s.service.changeLeadPolicy({ change: { judges: { remove: 2 } } });
    s.service.changeLeadPolicy({ change: { judges: { remove: 1 } } });
    await toDone(s);
    await s.answer("Gemini", json({ verdict: "not approved", findings: [BLOCKS] }));
    await s.answer("Claude", json({ answers: [{ finding: 1, reason: "A string is what the brief asked for." }] }));
    await s.waitFor(() => s.runRow().status === "waiting_for_user", "the run did not wait for the person");
    const runId = s.runRow().id;
    s.runs.pause({ runId });
    s.runs.resume({ runId });
    assert.equal(s.runRow().going_since, null, "the card still waits");
    s.runs.suspended();
    s.runs.resumed();
    assert.equal(s.runRow().going_since, null, "the card still waits");
    s.runs.pause({ runId });
    s.runs.answerJudges({ askId: s.view().asks.find((ask) => ask.kind === "judges").id, choice: "accept" });
    await ticks(20);
    assert.equal(s.runRow().going_since, null, "paused");
    s.runs.resume({ runId });
    assert.notEqual(s.runRow().going_since, null);
    await s.runs.stop({ runId });
  }));
