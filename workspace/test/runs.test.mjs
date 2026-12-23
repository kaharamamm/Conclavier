// The lead's runs (H4): a goal planned by the lead, steps handed to the AIs
// with the tools the person allows, the lead's checks, its report, limits,
// pause, stop, and the questions that are the person's.
//
// The AIs are the scripted stand-ins of the tests, with the ids of Claude
// Code, Codex and Antigravity so that the person's tool settings apply to
// them. Nothing reaches a provider.

import assert from "node:assert/strict";
import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { createRunEngine } from "../src/runs/engine.mjs";
import { createChatTools } from "../src/chat/tools.mjs";
import { changePolicy, decide, readPolicy } from "../src/runs/policy.mjs";
import { readCheck, readPlan, readSaid } from "../src/runs/plan.mjs";
import { readVerdict } from "../src/runs/judges.mjs";
import { realOf } from "../src/codex/workspace.mjs";
import { eventually } from "./support/codex.mjs";
import { withWorkspace } from "./support/helpers.mjs";
import { hostFor, readyChat, scriptedAdapter, ticks } from "./support/scripted-adapter.mjs";

const fast = { flushMs: 0, checkpointMs: 0 };
const AIS = [
  { id: "claude-code", label: "Claude", provider: "Anthropic" },
  { id: "codex-chat", label: "ChatGPT", provider: "OpenAI" },
  { id: "antigravity", label: "Gemini", provider: "Google" },
];
const TOOLS = { web: true, files: true, commands: false };
const team = [
  { seatId: "par_AAAAAAAAAAAA", name: "Claude", lead: true, tools: TOOLS },
  { seatId: "par_BBBBBBBBBBBB", name: "ChatGPT", lead: false, tools: { web: true, files: true, commands: true } },
  { seatId: "par_CCCCCCCCCCCC", name: "Gemini", lead: false, tools: TOOLS },
];

async function setup(workspace, { limits = {}, policy = null, chatTools = null, makes = null, clock = undefined } = {}) {
  const scripted = Object.fromEntries(AIS.map((ai) => [ai.label, scriptedAdapter({ id: ai.id, label: `${ai.label} stand-in`, providers: [ai.provider.toLowerCase()], routes: ["subscription"], describes: { label: ai.label, provider: ai.provider, route: "subscription" } })]));
  const { db, service } = workspace.open({ adapters: Object.values(scripted).map((one) => one.adapter), requestLimits: { ...fast, ...limits }, ...(clock ? { now: clock } : {}) });
  const { host } = hostFor(service);
  for (const ai of AIS) {
    const { id } = service.connectionFor({ adapterId: ai.id });
    assert.equal((await host.checkConnection({ id })).ok, true);
  }
  const projectId = service.createProject({ name: "Research" }).id;
  // A new chat in a project with two AIs or more ready starts with a team lead.
  const conversationId = service.createConversation({ projectId, title: "Goal" }).id;
  if (policy) for (const change of policy) service.changeLeadPolicy({ change });
  const told = [];
  const runs = createRunEngine({ db, records: service.records, book: service.requests, host, policyOf: () => service.leadPolicy(), root: join(workspace.dir, "runs"), forbidden: [], instance: host.instance, makes, chatTools: chatTools ? chatTools(service) : null });
  service.useRuns(runs);
  runs.subscribe((event) => told.push(event));
  const runRow = () => db.get("SELECT * FROM runs WHERE origin = 'local' ORDER BY rowid DESC LIMIT 1");
  const view = () => service.view().current.runs.at(-1);
  const requests = () => db.all("SELECT * FROM requests WHERE run_id IS NOT NULL ORDER BY rowid");
  // The scripted AI answers its last request with these words.
  // Each call answers the next request that AI was given, waiting for it.
  const answered = {};
  const answer = async (name, text) => {
    const one = scripted[name];
    const n = (answered[name] ?? 0) + 1;
    await eventually(() => one.calls.sent.length >= n, 5_000, `${name} was not asked (${n})`);
    answered[name] = n;
    one.acknowledge();
    one.content(text);
    one.complete();
    await ticks(20);
  };
  const waitFor = (condition, label) => eventually(condition, 5_000, label);
  return { scripted, db, service, host, runs, conversationId, runRow, view, requests, answer, waitFor, told };
}

const plan = (steps, extra = {}) => `Here is the plan.\n\n\`\`\`json\n${JSON.stringify({ goal: "Find the license", done_when: "The license is named with a source", steps, ...extra })}\n\`\`\``;
const check = (value) => `\`\`\`json\n${JSON.stringify(value)}\n\`\`\``;

// ---- the rules, alone -------------------------------------------------------------------

test("the app answers an AI's tool questions by the person's settings, on where a path really leads", () =>
  withWorkspace("runs-policy", async (workspace) => {
    const folder = join(workspace.dir, "run", "work");
    mkdirSync(folder, { recursive: true });
    const outside = join(workspace.dir, "elsewhere");
    mkdirSync(outside);
    writeFileSync(join(outside, "secret.txt"), "not yours");
    const real = realOf(folder);
    const policy = readPolicy(null);
    const tools = { web: true, files: true, commands: false };
    assert.equal(decide({ kind: "web", label: "search" }, { folder: real, tools, policy }).answer, "allow");
    assert.equal(decide({ kind: "read", paths: [join(folder, "notes.md")] }, { folder: real, tools, policy }).answer, "allow");
    assert.equal(decide({ kind: "write", paths: ["sub/new.txt"] }, { folder: real, tools, policy }).answer, "allow", "a relative path is read in the run's folder");
    // Outside the folder: the person is asked, with the path as it really is.
    const asked = decide({ kind: "read", paths: [join(outside, "secret.txt")], label: "Read secret" }, { folder: real, tools, policy });
    assert.equal(asked.answer, "ask");
    assert.deepEqual(asked.subject.paths, [realOf(join(outside, "secret.txt"))]);
    assert.equal(decide({ kind: "read", paths: [join(folder, "..", "..", "elsewhere", "secret.txt")] }, { folder: real, tools, policy }).answer, "ask", "climbing out with .. is outside");
    // A link inside the folder that leads outside is outside.
    let linked = false;
    try {
      symlinkSync(outside, join(folder, "door"), "junction");
      linked = true;
    } catch {
      // A junction could not be made here; the rest stands.
    }
    if (linked) assert.equal(decide({ kind: "read", paths: [join(folder, "door", "secret.txt")] }, { folder: real, tools, policy }).answer, "ask");
    // Set to Never: refused, never asked.
    assert.equal(decide({ kind: "write", paths: [join(outside, "x")] }, { folder: real, tools, policy: { ...policy, outside: "never" } }).answer, "refuse");
    // Tools that are off, a command for an AI without them, a device path, anything else.
    assert.equal(decide({ kind: "web" }, { folder: real, tools: { ...tools, web: false }, policy }).answer, "refuse");
    assert.equal(decide({ kind: "read", paths: [join(folder, "a")] }, { folder: real, tools: { ...tools, files: false }, policy }).answer, "refuse");
    assert.equal(decide({ kind: "command" }, { folder: real, tools, policy }).answer, "refuse");
    assert.equal(decide({ kind: "read", paths: ["\\\\server\\share\\x"] }, { folder: real, tools, policy }).answer, "refuse");
    assert.equal(decide({ kind: "read", paths: [] }, { folder: real, tools, policy }).answer, "refuse");
    assert.equal(decide({ kind: "other", label: "MCP" }, { folder: real, tools, policy }).answer, "refuse");
  }));

test("the settings of What the AIs may use give no AI a tool it cannot have, and keep the limits within bounds", () => {
  const policy = readPolicy({ tools: { "claude-code": { commands: true, pictures: true }, antigravity: { web: false, commands: true }, "codex-chat": { commands: false, files: true } }, limits: { answers: 9999, minutes: 45 }, outside: "sometimes" });
  assert.deepEqual(policy.tools["claude-code"], { web: true, files: true, commands: true, pictures: false }, "Claude's commands are run by the app in its sandbox; Claude makes no pictures");
  assert.deepEqual(policy.tools.antigravity, { web: true, files: true, commands: true, pictures: true }, "Gemini searches the web without asking; its commands are run by the app (D267)");
  assert.deepEqual(policy.tools["codex-chat"], { web: true, files: false, commands: false, pictures: true }, "Codex's files go with its commands");
  assert.deepEqual([policy.limits.answers, policy.limits.minutes, policy.outside], [24, 45, "ask"]);
  assert.equal(changePolicy(null, { tool: { adapter: "antigravity", tool: "commands", on: false } }).tools.antigravity.commands, false, "Gemini's commands can be turned off");
  assert.throws(() => changePolicy(null, { tool: { adapter: "claude-code", tool: "pictures", on: true } }), /no pictures/);
  assert.throws(() => changePolicy(null, { tool: { adapter: "antigravity", tool: "web", on: false } }), /without asking/);
  assert.throws(() => changePolicy(null, { tool: { adapter: "claude-code", tool: "money", on: true } }), /not a tool/);
  assert.throws(() => changePolicy(null, { limit: { key: "answers", value: 2 } }), /from 4 to 1200/);
  assert.throws(() => changePolicy(null, { limit: { key: "budget", value: 10 } }), /not a limit/);
  assert.throws(() => changePolicy(null, { outside: "always" }), /Ask me/);
  assert.equal(changePolicy(null, { outside: "never" }).outside, "never");
  assert.deepEqual(changePolicy(null, { tool: { adapter: "codex-chat", tool: "commands", on: false } }).tools["codex-chat"], { web: true, files: false, commands: false, pictures: true });
  assert.deepEqual(changePolicy(null, { tool: { adapter: "codex-chat", tool: "pictures", on: false } }).tools["codex-chat"], { web: true, files: true, commands: true, pictures: false });
});

test("the lead's answer is read as a plain answer, a plan or neither; a plan names only the team and the tools each may use", () => {
  assert.deepEqual(readPlan("Paris is the capital of France.", team), { kind: "answer", text: "Paris is the capital of France." });
  const read = readPlan(plan([{ to: "gemini", task: "Search for the license", tools: ["web", "commands"], after: [] }, { to: "ChatGPT", task: "Write it to a file", tools: ["files", "commands"], after: [1, 2, 7] }]), team);
  assert.equal(read.kind, "plan");
  assert.deepEqual(read.steps.map((step) => [step.n, step.to, step.tools, step.after]), [
    [1, "Gemini", ["web"]],
    [2, "ChatGPT", ["files", "commands"], [1]],
  ].map(([n, to, tools, after = []]) => [n, to, tools, after]));
  assert.equal(readPlan(plan([{ to: "Llama", task: "x" }]), team).kind, "bad");
  assert.equal(readPlan(plan([]), team).kind, "bad");
  assert.equal(readPlan("```json\n{ not json\n```", team).kind, "bad");
  const checked = readCheck(check({ accept: [1], redo: [{ step: 2, why: "wrong year", task: "Check the year" }, { step: 9 }], add: [{ to: "Claude", task: "Sum up", tools: [], after: [1] }], notes: [{ step: 1, note: "fine" }], done: false }), 2, team);
  assert.deepEqual([checked.ok, checked.redo.map((one) => one.n), checked.add.map((one) => [one.n, one.to]), checked.notes.length, checked.done], [true, [2], [[3, "Claude"]], 1, false]);
  assert.equal(readCheck("Looks good to me", 2, team).ok, false);
});

// ---- a run, whole ------------------------------------------------------------------------

test("a goal is planned by the lead, each step goes to the AI it names with its tools, the lead checks and reports", () =>
  withWorkspace("runs-whole", async (workspace) => {
    const { scripted, db, service, runs, conversationId, runRow, view, requests, answer, waitFor } = await setup(workspace);
    assert.equal(service.view().current.conversation.mode, "orchestra", "a new chat in a project with three AIs ready has a team lead");
    assert.deepEqual(service.view().current.team.map((seat) => [seat.roleLabel, seat.lead]), [["Claude", true], ["ChatGPT", false], ["Gemini", false]]);
    assert.match(service.view().current.composer.placeholder, /Tell Claude, your lead/);

    const started = await runs.submit({ conversationId, body: "What license does faster-whisper use?" });
    assert.equal(started.ok, true, started.message);
    // 1. The lead is asked for a plan, carrying the goal, with no tools of its own.
    await waitFor(() => scripted.Claude.calls.sent.length === 1, "the lead was not asked");
    const planned = scripted.Claude.lastRequest();
    assert.equal(planned.work.role, "lead");
    assert.match(planned.input[0].text, /The person's goal:\nWhat license does faster-whisper use\?/);
    assert.match(planned.input[0].text, /- Gemini: search the web and read pages; read and write files/);
    assert.equal(scripted.Claude.calls.sent[0].work, null, "the lead's own turn has no tool hooks");
    await answer("Claude", plan([{ to: "Gemini", task: "Find faster-whisper's license on the web", tools: ["web"], after: [] }, { to: "ChatGPT", task: "Write the license into license.txt", tools: ["files", "commands"], after: [1] }]));

    // 2. Step 1 goes to Gemini, with the web and nothing else, in the run's folder.
    await waitFor(() => scripted.Gemini.calls.sent.length === 1, "step 1 was not handed to Gemini");
    const step1 = scripted.Gemini.calls.sent[0];
    assert.equal(step1.request.work.role, "member");
    assert.deepEqual(step1.request.work.tools, { web: true, files: false, commands: false });
    assert.match(step1.request.input[0].text, /Your step \(1 of 2\): Find faster-whisper's license on the web/);
    assert.doesNotMatch(step1.request.input[0].text, /Write the license/, "a member is given its own step only");
    const folder = runRow().folder;
    assert.ok(folder && folder.startsWith(realOf(join(workspace.dir, "runs"))), "each run works in a folder of its own");
    assert.equal(scripted.ChatGPT.calls.sent.length, 0, "step 2 waits for step 1");
    // Its tool questions are answered by the settings.
    assert.deepEqual(await step1.work.permit({ kind: "web", label: "Searched the web: faster-whisper license" }), { allow: true });
    const refused = await step1.work.permit({ kind: "write", paths: [join(folder, "x.txt")], label: "Wrote x.txt" });
    assert.equal(refused.allow, false, "files were not given to this step");
    step1.work.used({ kind: "web", label: "Searched the web" });
    step1.work.used({ kind: "read", label: `Read ${join(folder, "notes", "a.txt")}` });
    assert.deepEqual([view().steps[0].state, view().steps[1].state], ["working", "next"]);
    // While it works, each thing it did is one line, the run's folder left out of a path (D227).
    assert.deepEqual(view().steps[0].used.lines, [{ kind: "web", label: "Searched the web" }, { kind: "read", label: `Read ${join("notes", "a.txt")}` }]);
    await answer("Gemini", "MIT License, per github.com/SYSTRAN/faster-whisper/blob/master/LICENSE");

    // 3. Step 2 gets step 1's result, and files and commands.
    await waitFor(() => scripted.ChatGPT.calls.sent.length === 1, "step 2 was not handed to ChatGPT");
    const step2 = scripted.ChatGPT.calls.sent[0];
    assert.match(step2.request.input[0].text, /Results of earlier steps that your step needs:\nStep 1 \(Gemini\):\nMIT License/);
    assert.deepEqual(step2.request.work.tools, { web: false, files: true, commands: true });
    assert.deepEqual(await step2.work.permit({ kind: "write", paths: [join(folder, "license.txt")] }), { allow: true });
    await answer("ChatGPT", "Wrote license.txt with: MIT License");

    // 4. The lead checks the round, then reports.
    await waitFor(() => scripted.Claude.calls.sent.length === 2, "the lead was not asked to check");
    assert.match(scripted.Claude.lastRequest().input[0].text, /Step 1, Gemini \(done\)[\s\S]*MIT License[\s\S]*Step 2, ChatGPT \(done\)/);
    await answer("Claude", check({ accept: [1, 2], notes: [{ step: 2, note: "Checked: the file says MIT." }], done: true }));
    await waitFor(() => scripted.Claude.calls.sent.length === 3, "the lead was not asked for its report");
    assert.match(scripted.Claude.lastRequest().input[0].text, /Now write your report to the person/);
    await answer("Claude", "faster-whisper uses the MIT License. The file license.txt in the run's folder says so.");
    await waitFor(() => runRow().status === "completed", "the run did not end");

    const run = runRow();
    assert.deepEqual([run.end_reason, run.answers_used, run.rounds_used], ["done", 5, 1]);
    // What the person sees: the goal, the two step replies and the report. The plan and the check are records of the run.
    const shown = service.view().current.messages.map((message) => [message.authorLabel, message.body.slice(0, 20)]);
    assert.deepEqual(shown, [
      ["You", "What license does fa"],
      ["Gemini", "MIT License, per git"],
      ["ChatGPT", "Wrote license.txt wi"],
      ["Claude", "faster-whisper uses "],
    ]);
    const card = view();
    assert.deepEqual(card.steps.map((step) => [step.n, step.to, step.state, step.tools]), [
      [1, "Gemini", "done", ["web"]],
      [2, "ChatGPT", "done", ["files", "commands"]],
    ]);
    assert.equal(card.steps[0].used.web, 1);
    assert.equal(card.steps[0].used.lines.length, 2, "the lines are kept with the step when it ends");
    assert.equal(card.steps[1].note, "Checked: the file says MIT.");
    assert.equal(card.notes.some((note) => note.kind === "refused" && /Files are turned off/.test(note.why)), true);
    assert.equal(requests().every((request) => request.status === "completed"), true);
    // "What it was given" shows the very text a step was given.
    const given = service.givenTo({ requestId: requests().find((request) => request.purpose === "step").id });
    assert.match(given.carried[0].text, /Your step \(1 of 2\)/);

    // Later, in a group chat, the goal and the report are carried; the lead's plan is not.
    service.setMode({ id: conversationId, mode: "group" });
    const { host } = hostFor(service);
    const asked = host.send({ conversationId, body: "Thanks. And Whisper itself?", to: [service.view().current.rosters.group[0].id] });
    assert.equal(asked.ok, true, asked.message);
    await waitFor(() => scripted.Claude.calls.sent.length === 4, "the group chat's message did not reach Claude");
    const carried = scripted.Claude.lastRequest().input.map((turn) => turn.text).join("\n");
    assert.match(carried, /What license does faster-whisper use/);
    assert.match(carried, /faster-whisper uses the MIT License/);
    assert.doesNotMatch(carried, /done_when/);
    assert.equal(db.get("SELECT count(*) AS n FROM messages WHERE json_extract(meta_json, '$.internal') = 1").n, 2);
  }));

test("a simple question is answered by the lead alone, with no plan, and the answer is shown", () =>
  withWorkspace("runs-simple", async (workspace) => {
    const { scripted, service, runs, conversationId, runRow, answer, waitFor } = await setup(workspace);
    assert.equal((await runs.submit({ conversationId, body: "What is 2 + 2?" })).ok, true);
    await answer("Claude", "4.");
    await waitFor(() => runRow().status === "completed", "the run did not end");
    assert.equal(runRow().end_reason, "answered_directly");
    assert.deepEqual(service.view().current.messages.map((message) => message.body), ["What is 2 + 2?", "4."]);
    assert.equal(scripted.Gemini.calls.sent.length + scripted.ChatGPT.calls.sent.length, 0);
  }));

test("a file outside the run's folder is the person's to allow, once; the run goes on meanwhile, and an unanswered ask is withdrawn", () =>
  withWorkspace("runs-ask", async (workspace) => {
    const { scripted, db, service, runs, conversationId, runRow, view, answer, waitFor } = await setup(workspace);
    await runs.submit({ conversationId, body: "Compare two notes." });
    await answer("Claude", plan([{ to: "Gemini", task: "Read the note", tools: ["files"] }, { to: "ChatGPT", task: "Search", tools: ["web"] }]));
    await waitFor(() => scripted.Gemini.calls.sent.length === 1 && scripted.ChatGPT.calls.sent.length === 1, "both steps run at once");
    const outside = join(workspace.dir, "my-notes.txt");
    writeFileSync(outside, "notes");
    const waiting = scripted.Gemini.calls.sent[0].work.permit({ kind: "read", paths: [outside], label: "Read my-notes.txt" });
    await waitFor(() => view().asks.length === 1, "the person was not asked");
    const ask = view().asks[0];
    assert.deepEqual([ask.who, ask.action, ask.state, ask.paths], ["Gemini", "read", "open", [realOf(outside)]]);
    assert.equal(view().steps[0].state, "waiting");
    assert.equal(runRow().status, "running", "the rest of the run carries on");
    assert.deepEqual(runs.answerAsk({ askId: ask.id, allow: true }), { ok: true });
    assert.deepEqual(await waiting, { allow: true });
    assert.equal(runs.answerAsk({ askId: ask.id, allow: false }).code, "already_decided", "an ask is decided once");
    assert.throws(() => db.run("UPDATE run_asks SET state = 'refused' WHERE id = ?", ask.id), /decided is not changed/);
    // A second ask, never answered: withdrawn when its step ends.
    const second = scripted.Gemini.calls.sent[0].work.permit({ kind: "write", paths: [outside] });
    await waitFor(() => view().asks.length === 2, "the second ask was not put");
    await answer("Gemini", "The note says notes.");
    assert.deepEqual((await second).allow, false);
    assert.equal(view().asks[1].state, "withdrawn");
    assert.equal(service.view().current.runs.length, 1);
  }));

test("a chat stays a team lead chat while its team works, so its Pause and Stop stay in reach; Home says what each question is about (D372)", () =>
  withWorkspace("runs-kind", async (workspace) => {
    const { scripted, db, service, runs, conversationId, answer, waitFor, runRow } = await setup(workspace);
    await runs.submit({ conversationId, body: "Compare two notes." });
    await answer("Claude", plan([{ to: "Gemini", task: "Read the note", tools: ["files"] }]));
    await waitFor(() => scripted.Gemini.calls.sent.length === 1, "the step did not start");
    const refused = service.setMode({ id: conversationId, mode: "direct" });
    assert.deepEqual([refused.ok, refused.code, refused.changed], [false, "busy", false]);
    assert.equal(service.view().current.conversation.mode, "orchestra");
    const step = db.get("SELECT id FROM tasks WHERE run_id = ?", runRow().id)?.id ?? null;
    const put = (id, kind, subject) => db.run("INSERT INTO run_asks (id, run_id, task_id, who, kind, subject_json, state, created_at) VALUES (?, ?, ?, 'Gemini', ?, ?, 'open', ?)", id, runRow().id, step, kind, JSON.stringify(subject), new Date().toISOString());
    put("ask_KKKKKKKKKKK1", "command", { command: "npm test", paths: [] });
    put("ask_KKKKKKKKKKK2", "change", { paths: ["app.js"] });
    const words = service.view().home.waits.map((one) => one.words).join("\n");
    assert.match(words, /Gemini wants to run a command in the project\u{2019}s copy/u);
    assert.match(words, /Gemini wants to change app\.js in the project\u{2019}s copy/u);
    assert.doesNotMatch(words, /outside/);
    assert.equal((await runs.stop({ runId: runRow().id })).ok, true);
    assert.equal(service.setMode({ id: conversationId, mode: "direct" }).ok !== false, true, "once it has ended, the kind is the person's to change");
    assert.equal(service.view().current.runs.length, 1, "its plan is still there");
  }));

test("a run stops at its limit of answers and goes on only on the person's press", () =>
  withWorkspace("runs-limit", async (workspace) => {
    const { scripted, runs, conversationId, runRow, view, answer, waitFor } = await setup(workspace, { policy: [{ limit: { key: "answers", value: 4 } }] });
    await runs.submit({ conversationId, body: "Do four things." });
    await answer("Claude", plan([1, 2, 3, 4].map((n) => ({ to: n % 2 ? "Gemini" : "ChatGPT", task: `Thing ${n}`, tools: [], after: n > 2 ? [n - 2] : [] }))));
    await answer("Gemini", "one");
    await answer("ChatGPT", "two");
    await answer("Gemini", "three");
    await waitFor(() => runRow().status === "interrupted", "the run did not stop at its limit");
    assert.equal(runRow().end_reason, "limit_answers");
    assert.equal(scripted.ChatGPT.calls.sent.length, 1, "nothing was sent past the limit");
    assert.deepEqual([view().atLimit, view().steps[3].state], [true, "stopped"]);
    // The person presses Go on.
    const going = runs.goOn({ runId: runRow().id });
    assert.equal(going.ok, true, going.message);
    await waitFor(() => scripted.ChatGPT.calls.sent.length === 2, "step 4 was not handed over after Go on");
    await answer("ChatGPT", "four");
    await answer("Claude", check({ accept: [1, 2, 3, 4], done: true }));
    await answer("Claude", "All four things are done.");
    await waitFor(() => runRow().status === "completed", "the run did not end");
    assert.equal(view().steps.every((step) => step.state === "done"), true);
  }));

test("the lead asks for a step again within the run's retries, and two quiet rounds end the run", () =>
  withWorkspace("runs-redo", async (workspace) => {
    const { scripted, runs, conversationId, runRow, view, answer, waitFor } = await setup(workspace);
    await runs.submit({ conversationId, body: "Find a year." });
    await answer("Claude", plan([{ to: "Gemini", task: "Find the year", tools: ["web"] }]));
    await answer("Gemini", "1999");
    await answer("Claude", check({ redo: [{ step: 1, why: "That is the wrong project", task: "Find the year of faster-whisper" }] }));
    await waitFor(() => scripted.Gemini.calls.sent.length === 2, "the step was not asked again");
    assert.match(scripted.Gemini.lastRequest().input[0].text, /This step is asked again\. What was wrong before: That is the wrong project/);
    await answer("Gemini", "2023");
    // Asked again a second time: past the run's one retry, it is not sent.
    await answer("Claude", check({ redo: [{ step: 1, why: "Still unsure" }] }));
    await waitFor(() => scripted.Claude.calls.sent.length === 4, "the lead was not asked again");
    assert.equal(scripted.Gemini.calls.sent.length, 2);
    assert.match(view().steps[0].note, /limit of 1 retry/);
    await answer("Claude", check({}));
    await waitFor(() => scripted.Claude.calls.sent.length === 5, "the lead was not asked for its report");
    assert.match(scripted.Claude.lastRequest().input[0].text, /two rounds in a row brought nothing new/);
    await answer("Claude", "It was 2023.");
    await waitFor(() => runRow().status === "completed", "the run did not end");
    assert.equal(runRow().end_reason, "ended_early");
  }));

test("Pause lets what is running finish and starts nothing new; Stop ends what is running", () =>
  withWorkspace("runs-pause", async (workspace) => {
    const { scripted, service, runs, conversationId, runRow, answer, waitFor, requests } = await setup(workspace);
    await runs.submit({ conversationId, body: "Two steps." });
    await answer("Claude", plan([{ to: "Gemini", task: "First" }, { to: "ChatGPT", task: "Second", after: [1] }]));
    await waitFor(() => scripted.Gemini.calls.sent.length === 1, "step 1 was not handed over");
    assert.equal(runs.pause({ runId: runRow().id }).ok, true);
    await answer("Gemini", "first done");
    await ticks(30);
    assert.equal(scripted.ChatGPT.calls.sent.length, 0, "nothing new starts while paused");
    assert.equal(runs.resume({ runId: runRow().id }).ok, true);
    await waitFor(() => scripted.ChatGPT.calls.sent.length === 1, "step 2 did not start after Resume");
    const stopped = await runs.stop({ runId: runRow().id });
    assert.equal(stopped.ok, true);
    assert.deepEqual([runRow().status, runRow().end_reason], ["cancelled", "stopped_by_person"]);
    assert.equal(requests().at(-1).status, "cancelled");
    assert.equal(scripted.Claude.calls.sent.length, 1, "a stopped run has no report");
    // A step of the run is never made again from outside it.
    const { host } = hostFor(service);
    assert.equal(host.again({ requestId: requests().at(-1).id }).code, "part_of_a_run");
  }));

test("a run that was going on when the app stopped is kept as stopped by the close and never taken up by itself (D280)", () =>
  withWorkspace("runs-recover", async (workspace) => {
    const { db, service, host, runs, conversationId, runRow, waitFor, scripted } = await setup(workspace);
    await runs.submit({ conversationId, body: "Something long." });
    await waitFor(() => scripted.Claude.calls.sent.length === 1, "the lead was not asked");
    const later = createRunEngine({ db, records: service.records, book: service.requests, host, policyOf: () => service.leadPolicy(), root: join(workspace.dir, "runs"), instance: "ins_AAAAAAAAAAAA" });
    later.recover();
    assert.deepEqual([runRow().status, runRow().end_reason], ["interrupted", "app_closed"]);
    await ticks(30);
    assert.equal(scripted.Claude.calls.sent.length, 1, "nothing is sent by itself after a restart");
  }));

test("a step is given the chat's website tabs and, where the web is on for it, a research browser of its own; each use is a line of the step; the lead has none (D269)", () =>
  withWorkspace("runs-extras", async (workspace) => {
    const SITE = { id: "svc_aaaaaaaaaaaa", name: "Wikipedia" };
    const opened = [];
    const closed = [];
    const page = { ok: true, host: "en.wikipedia.org", title: "Hermes", signIn: false, text: "# Hermes", elements: [{ n: 1, role: "searchbox", name: "Search Wikipedia", search: true }] };
    const research = {
      open: async (key, url) => (opened.push([key, url]), page),
      read: async () => page,
      elementOf: (_key, n) => page.elements.find((one) => one.n === n) ?? null,
      press: async () => ({ ok: true, host: "en.wikipedia.org", title: "x" }),
      search: async () => ({ ok: true, host: "en.wikipedia.org", title: "Caduceus" }),
      close: (key) => closed.push(key),
    };
    const tab = { read: async () => ({ ...page, title: "Main Page" }), elementOf: () => null, press: async () => ({ ok: false }), search: async () => ({ ok: false }), using: () => null };
    let chat = null;
    const { scripted, runs, conversationId, view, answer, waitFor } = await setup(workspace, {
      chatTools: (service) => (chat = createChatTools({ root: join(workspace.dir, "chats"), policyOf: () => service.leadPolicy(), sitesOf: () => [SITE], drive: () => tab, research: () => research })),
    });
    const started = await runs.submit({ conversationId, body: "Look up Hermes." });
    assert.equal(started.ok, true, started.message);
    await waitFor(() => scripted.Claude.calls.sent.length === 1, "the lead was not asked");
    assert.equal(scripted.Claude.lastRequest().work.browse, undefined, "the lead has no research browser");
    assert.deepEqual(scripted.Claude.lastRequest().work.sites, undefined, "nor a tab");
    await answer("Claude", plan([{ to: "Gemini", task: "Find Hermes on Wikipedia", tools: ["web"], after: [] }, { to: "ChatGPT", task: "Write it down", tools: ["files", "commands"], after: [1] }]));

    await waitFor(() => scripted.Gemini.calls.sent.length === 1, "step 1 was not handed to Gemini");
    const step1 = scripted.Gemini.calls.sent[0];
    assert.equal(step1.request.work.role, "member");
    assert.equal(step1.request.work.browse, true, "the web is on for this step: a research browser of its own");
    assert.deepEqual(step1.request.work.sites, [SITE], "the chat's tab");
    assert.deepEqual(await step1.work.permit({ kind: "browse", label: "Use its research browser" }), { allow: true });
    assert.deepEqual(await step1.work.permit({ kind: "site", label: "Use the website tab Wikipedia" }), { allow: true });
    assert.equal((await step1.work.browse({ action: "open", url: "https://en.wikipedia.org/wiki/Hermes" })).ok, true);
    assert.equal((await step1.work.site({ action: "read", site: "Wikipedia" })).ok, true);
    assert.deepEqual(view().steps[0].used.lines.map((line) => line.kind), ["browse", "site"], "each use is a line of the step");
    assert.match(view().steps[0].used.lines[0].label, /^Opened \u201cHermes\u201d \(en\.wikipedia\.org\) in its research browser$/);
    assert.equal(chat.sitesInUse(conversationId)[0].who, "Gemini", "the tab says which member uses it");
    await answer("Gemini", "Hermes is a Greek god.");
    await waitFor(() => closed.length === 1, "the step's research browser was not thrown away");
    assert.equal(closed[0], step1.request.requestId ?? opened[0][0]);
    assert.deepEqual(chat.sitesInUse(conversationId), [], "the tab is nobody's once the step ended");

    await waitFor(() => scripted.ChatGPT.calls.sent.length === 1, "step 2 was not handed to ChatGPT");
    const step2 = scripted.ChatGPT.calls.sent[0];
    assert.equal(step2.request.work.browse, undefined, "no web for this step: no research browser");
    assert.equal((await step2.work.permit({ kind: "browse" })).allow, false);
    await answer("ChatGPT", "Written.");
  }));

// ---- the review of 22 December 2026 (D362) --------------------------------------------------
const FENCED = "Write this:\n```js\nconst a = { b: 1 };\n```\nand nothing else.";

test("a code block inside a string of the lead's JSON does not cut it: plan, check, said and verdict are read whole (D362)", () => {
  const read = readPlan(plan([{ to: "ChatGPT", task: FENCED, tools: ["files", "commands"] }, { to: "Gemini", task: "Read it" }]), team);
  assert.deepEqual([read.kind, read.steps?.length, read.steps?.[0].task], ["plan", 2, FENCED]);
  assert.equal(readPlan(JSON.stringify({ goal: "g", done_when: "d", steps: [{ to: "ChatGPT", task: FENCED }] }), team).kind, "plan", "with no block around it too");
  const checked = readCheck(check({ accept: [1], add: [{ to: "Claude", task: FENCED, tools: [] }], done: false }), 1, team);
  assert.deepEqual([checked.ok, checked.add?.[0]?.task], [true, FENCED]);
  const said = readSaid(`Yes, like this:\n${check({ add: [{ to: "Claude", task: FENCED, tools: [] }] })}`, [], team);
  assert.deepEqual([said.bad, said.any, said.words, said.add?.[0]?.task], [false, true, "Yes, like this:", FENCED]);
  const verdict = readVerdict(check({ verdict: "not approved", findings: [{ where: "a.js:1", seen: FENCED, breaks: "the page is written", kind: "breaks the goal" }] }));
  assert.deepEqual([verdict.ok, verdict.findings?.[0]?.seen], [true, FENCED]);
});

test("an answer that shows a json example is an answer; a plan that broke is still not one (D362)", () => {
  const example = "Put this in package.json:\n\n```json\n{ \"type\": \"module\" }\n```\n\nThen run it again.";
  assert.deepEqual(readPlan(example, team), { kind: "answer", text: example });
  const workflow = "A workflow looks so:\n```json\n{ \"steps\": [{ \"run\": \"npm test\" }] }\n```\nThat is all.";
  assert.equal(readPlan(workflow, team).kind, "answer", "a build file has steps too");
  assert.equal(readPlan("```json\n{ \"name\": \"x\", // a comment\n \"private\": true }\n```\nAbove is the file.", team).kind, "bad", "an answer that begins with a block nobody can read");
  assert.equal(readPlan("Like so:\n```json\n{ \"name\": \"x\", // a comment\n \"private\": true }\n```", team).kind, "answer");
  assert.equal(readPlan("Here is the plan.\n```json\n{ \"goal\": \"g\", \"steps\": [{ \"to\": \"Gemini\", \"task\": \"x\" }\n```", team).kind, "bad");
  assert.equal(readPlan("Here is the plan.\n```json\n{ \"goal\": \"g\", \"done_when\": \"d\" }\n```", team).kind, "bad", "a plan with no steps");
  const said = readSaid(example, [], team);
  assert.deepEqual([said.bad, said.any, said.words], [false, false, example]);
});

test("a step waits for a free place where the app already runs as many requests as it may, and is asked when there is one (D362)", () =>
  withWorkspace("runs-place", async (workspace) => {
    const { scripted, db, runs, conversationId, runRow, view, answer, waitFor } = await setup(workspace, { limits: { concurrent: 1 } });
    await runs.submit({ conversationId, body: "Two things at once." });
    await answer("Claude", plan([{ to: "Gemini", task: "One" }, { to: "ChatGPT", task: "Two" }]));
    await waitFor(() => scripted.Gemini.calls.sent.length === 1, "step 1 was not handed over");
    await ticks(40);
    assert.deepEqual(view().steps.map((step) => step.state), ["working", "waits"]);
    assert.equal(scripted.ChatGPT.calls.sent.length, 0);
    assert.match(db.get("SELECT summary FROM events WHERE type = 'run.waits_for_place'").summary, /^Step 2, ChatGPT, waits for a free place: this app runs at most 1 request at once/);
    // Paused, the step that waited is not asked when the place comes free.
    assert.equal(runs.pause({ runId: runRow().id }).ok, true);
    await answer("Gemini", "one");
    await ticks(40);
    assert.equal(scripted.ChatGPT.calls.sent.length, 0);
    assert.equal(runs.resume({ runId: runRow().id }).ok, true);
    await answer("ChatGPT", "two");
    await answer("Claude", check({ accept: [1, 2], done: true }));
    await answer("Claude", "Both are done.");
    await waitFor(() => runRow().status === "completed", "the run did not end");
    assert.equal(view().steps.every((step) => step.state === "done"), true);
    assert.equal(db.get("SELECT count(*) AS n FROM events WHERE type = 'run.waits_for_place'").n, 1, "said once");
  }));

test("the lead waits for a free place too, held by another chat; Stop ends the wait and nobody is asked (D362)", () =>
  withWorkspace("runs-place-lead", async (workspace) => {
    const { scripted, db, service, host, runs, conversationId, runRow, answer, waitFor } = await setup(workspace, { limits: { concurrent: 1 } });
    const other = await readyChat(service, host, { provider: "Google", route: "subscription" });
    const chat = async (body) => {
      assert.equal(host.send({ conversationId: other.conversationId, body }).ok, true);
      const n = scripted.Gemini.calls.sent.length + 1;
      await waitFor(() => scripted.Gemini.calls.sent.length === n, "the other chat's AI was not asked");
      return () => (scripted.Gemini.acknowledge(), scripted.Gemini.content("Yes."), scripted.Gemini.complete());
    };
    const waiting = () => db.get("SELECT count(*) AS n FROM events WHERE type = 'run.waits_for_place'").n;
    let end = await chat("One");
    assert.equal((await runs.submit({ conversationId, body: "A goal." })).ok, true);
    await waitFor(() => waiting() === 1, "the lead did not wait");
    assert.equal((await runs.stop({ runId: runRow().id })).ok, true);
    end();
    await ticks(60);
    assert.equal(runRow().status, "cancelled");
    assert.equal(scripted.Claude.calls.sent.length, 0, "a stopped run asks nobody");
    // Not stopped, the lead is asked as soon as the other chat's answer has ended.
    end = await chat("Two");
    assert.equal((await runs.submit({ conversationId, body: "A goal." })).ok, true);
    await waitFor(() => waiting() === 2, "the lead did not wait");
    assert.equal(scripted.Claude.calls.sent.length, 0);
    end();
    await answer("Claude", "Here is the answer.");
    await waitFor(() => runRow().status === "completed", "the run did not end");
  }));

test("a run's requests are not held to the chats' 200 a day, and do not use them up (D362)", () =>
  withWorkspace("runs-day", async (workspace) => {
    const { service, runs, conversationId, runRow, requests, answer, waitFor } = await setup(workspace, { limits: { requestsPerDay: 2 } });
    await runs.submit({ conversationId, body: "One thing." });
    await answer("Claude", plan([{ to: "Gemini", task: "One" }]));
    await answer("Gemini", "one");
    await answer("Claude", check({ accept: [1], done: true }));
    await answer("Claude", "Done.");
    await waitFor(() => runRow().status === "completed", "the run did not end");
    assert.equal(requests().length, 4);
    assert.equal(service.requests.budget().used, 0);
  }));

test("a plan or a check that could not be read is asked for once more; still unreadable, the run stops with its work kept and goes on by a press (D362)", () =>
  withWorkspace("runs-unread", async (workspace) => {
    const { scripted, db, runs, conversationId, runRow, view, answer, waitFor } = await setup(workspace);
    await runs.submit({ conversationId, body: "One thing." });
    await answer("Claude", "```json\n{ \"goal\": \"g\", \"steps\": [\n```");
    await waitFor(() => scripted.Claude.calls.sent.length === 2, "the lead was not asked again");
    const UNREAD = "Your last answer could not be read by the app. Answer again in the form asked for below.\n\n";
    const said = (n) => scripted.Claude.calls.sent[n].request.input[0].text;
    assert.equal(said(1), UNREAD + said(0), "in the same words, after the line the owner approved (D364)");
    await answer("Claude", plan([{ to: "Gemini", task: "One" }]));
    await answer("Gemini", "one");
    await answer("Claude", "It looks good.");
    await answer("Claude", "It looks good to me.");
    await waitFor(() => runRow().status === "interrupted", "the run did not stop");
    await ticks(30);
    assert.equal(scripted.Claude.calls.sent.length, 4, "once more, and no more");
    assert.deepEqual([2, 3].map((n) => said(n).startsWith(UNREAD)), [false, true], "the check that could not be read, not the plan that could");
    assert.deepEqual([runRow().end_reason, view().atLimit, view().steps[0].state], ["check_unreadable", true, "done"]);
    const going = runs.goOn({ runId: runRow().id });
    assert.equal(going.ok, true, going.message);
    await answer("Claude", check({ accept: [1], done: true }));
    await answer("Claude", "Done.");
    await waitFor(() => runRow().status === "completed", "the run did not end");
    assert.equal(scripted.Gemini.calls.sent.length, 1, "the step that was done is not asked again");
    assert.equal(db.get("SELECT count(*) AS n FROM events WHERE type = 'run.lead_asked_again'").n, 2);
  }));

test("a lead's turn that was handed over and failed is not sent again by itself; the person's Go on takes the run up, or ends it (D362)", () =>
  withWorkspace("runs-lead-failed", async (workspace) => {
    const { scripted, runs, conversationId, runRow, answer, waitFor } = await setup(workspace);
    await runs.submit({ conversationId, body: "One thing." });
    await answer("Claude", plan([{ to: "Gemini", task: "One" }]));
    await answer("Gemini", "one");
    await waitFor(() => scripted.Claude.calls.sent.length === 2, "the lead was not asked to check");
    scripted.Claude.acknowledge();
    scripted.Claude.fail("overloaded", "The provider was overloaded.");
    await waitFor(() => runRow().status === "interrupted", "the run did not stop");
    await ticks(30);
    assert.deepEqual([runRow().end_reason, scripted.Claude.calls.sent.length], ["check_failed", 2]);
    assert.equal(runs.goOn({ runId: runRow().id }).ok, true);
    await waitFor(() => scripted.Claude.calls.sent.length === 3, "the lead was not asked after Go on");
    scripted.Claude.breakOff(new Error("gone"));
    await waitFor(() => runRow().status === "interrupted", "the run did not stop again");
    assert.equal((await runs.endClosed({ runId: runRow().id })).ok, true);
    assert.equal(runRow().end_reason, "ended_after_stop");
    assert.equal(runs.goOn({ runId: runRow().id }).code, "not_stopped");
  }));

test("Stop cancels the makes of every step that waits for them (D362)", () =>
  withWorkspace("runs-makes", async (workspace) => {
    const cancelled = [];
    const open = new Map();
    const makes = { blockFor: () => null, afterStep: (id) => new Promise((resolve) => open.set(id, resolve)), cancel: (id) => (cancelled.push(id), open.get(id)?.("")) };
    const { runs, conversationId, runRow, answer, waitFor } = await setup(workspace, { makes });
    await runs.submit({ conversationId, body: "Two pictures." });
    await answer("Claude", plan([{ to: "Gemini", task: "One" }, { to: "ChatGPT", task: "Two" }]));
    await answer("Gemini", "one");
    await answer("ChatGPT", "two");
    await waitFor(() => open.size === 2, "the makes were not asked");
    await runs.stop({ runId: runRow().id });
    assert.deepEqual(cancelled.sort(), [...open.keys()].sort());
  }));

const MINUTE = 60_000;
// A clock that a test moves by hand, one thousandth on each time it is read.
const handClock = () => {
  const clock = { ms: Date.parse("2026-12-22T09:00:00.000Z") };
  clock.now = () => new Date((clock.ms += 1));
  return clock;
};

test("the time the computer slept is not the run's: told of both, of the waking only, or of neither (D362)", () =>
  withWorkspace("runs-slept", async (workspace) => {
    const clock = handClock();
    const { scripted, db, runs, conversationId, view, answer, waitFor } = await setup(workspace, { clock: clock.now });
    await runs.submit({ conversationId, body: "One thing." });
    await answer("Claude", plan([{ to: "Gemini", task: "One" }]));
    await waitFor(() => scripted.Gemini.calls.sent.length === 1, "step 1 was not handed over");
    clock.ms += 5 * MINUTE;
    runs.beat();
    const used = () => view().used.minutes;
    const slept = db.get("SELECT count(*) AS n FROM events WHERE type = 'run.slept'").n;
    const before = used();
    // Sleep and waking both told.
    runs.suspended();
    clock.ms += 8 * 60 * MINUTE;
    runs.resumed();
    assert.equal(used(), before);
    // Only the waking.
    clock.ms += 60_000;
    runs.beat();
    clock.ms += 8 * 60 * MINUTE;
    runs.resumed();
    assert.equal(used(), before + 1);
    // Neither: the next beat comes hours late.
    clock.ms += 8 * 60 * MINUTE;
    runs.beat();
    assert.equal(used(), before + 1);
    // Told of a sleep, and never of the waking: two beats in a row say so.
    runs.suspended();
    clock.ms += 8 * 60 * MINUTE;
    runs.beat();
    clock.ms += 30_000;
    runs.beat();
    clock.ms += 2 * MINUTE;
    assert.ok(used() >= before + 3 && used() <= before + 4, `the clock goes again (${used()})`);
    assert.equal(db.get("SELECT count(*) AS n FROM events WHERE type = 'run.slept'").n, slept + 4);
    await answer("Gemini", "one");
    assert.equal(view().status, "running", "eight hours asleep are not the run's 30 minutes");
  }));

test("a run paused stays out of its clock while the computer sleeps and wakes (D362)", () =>
  withWorkspace("runs-slept-paused", async (workspace) => {
    const clock = handClock();
    const { scripted, runs, conversationId, runRow, waitFor } = await setup(workspace, { clock: clock.now });
    await runs.submit({ conversationId, body: "One thing." });
    await waitFor(() => scripted.Claude.calls.sent.length === 1, "the lead was not asked");
    runs.pause({ runId: runRow().id });
    runs.suspended();
    clock.ms += 60 * MINUTE;
    runs.resumed();
    assert.equal(runRow().going_since, null);
    runs.resume({ runId: runRow().id });
    assert.notEqual(runRow().going_since, null);
  }));

test("the lead's goal and Done when are read whole, not cut at 300 characters (D375)", () => {
  const team = [{ seatId: "s1", name: "Gemini", tools: { web: true, files: true, commands: false } }];
  const goal = `Build it. ${"One more thing it must do. ".repeat(20)}END OF GOAL`;
  const done = `The check passes. ${"This holds too. ".repeat(60)}LAST CONDITION`;
  const planned = readPlan(JSON.stringify({ goal, done_when: done, steps: [{ to: "Gemini", task: "Look at it", tools: ["web"] }] }), team);
  assert.deepEqual([planned.goal, planned.doneWhen], [goal, done]);
  const said = readSaid(`Yes.\n\`\`\`json\n${JSON.stringify({ goal, done_when: done })}\n\`\`\``, [], team);
  assert.deepEqual([said.goal, said.doneWhen], [goal, done]);
});
