// The lead picks a model and an effort for each step (H7, D294): only from
// the AI's own list, the choice kept with the step, carried by its request,
// shown on the run card, and nothing chosen where the person turned it off.
//
// The AIs are the scripted stand-ins of the tests. Nothing reaches a provider.

import assert from "node:assert/strict";
import { join } from "node:path";
import test from "node:test";
import { createRunEngine } from "../src/runs/engine.mjs";
import { changePolicy, readPolicy } from "../src/runs/policy.mjs";
import { PICK_TEXT, checkRequestText, pickOf, planRequestText, readCheck, readPlan, teamText } from "../src/runs/plan.mjs";
import { eventually } from "./support/codex.mjs";
import { withWorkspace } from "./support/helpers.mjs";
import { hostFor, scriptedAdapter, ticks } from "./support/scripted-adapter.mjs";

const fast = { flushMs: 0, checkpointMs: 0 };
const AIS = [
  { id: "claude-code", label: "Claude", provider: "Anthropic" },
  { id: "codex-chat", label: "ChatGPT", provider: "OpenAI" },
  { id: "antigravity", label: "Gemini", provider: "Google" },
];
const TOOLS = { web: true, files: true, commands: false };
const LISTED = [{ model: "test-model", efforts: ["low", "high"] }, { model: "plain-model", efforts: null }];
const team = [
  { seatId: "par_AAAAAAAAAAAA", name: "Claude", lead: true, tools: TOOLS, model: "test-model", models: LISTED },
  { seatId: "par_BBBBBBBBBBBB", name: "ChatGPT", lead: false, tools: TOOLS, model: "test-model", models: LISTED },
  { seatId: "par_CCCCCCCCCCCC", name: "Gemini", lead: false, tools: TOOLS, model: "test-model", models: [] },
];
const plan = (steps) => `\`\`\`json\n${JSON.stringify({ goal: "g", done_when: "d", steps })}\n\`\`\``;
const check = (value) => `\`\`\`json\n${JSON.stringify(value)}\n\`\`\``;

test("a step's model and effort are taken only from its AI's own list; anything else is dropped, never sent", () => {
  const chatgpt = team[1];
  assert.deepEqual(pickOf(chatgpt, "plain-model", null), { model: "plain-model", effort: null });
  assert.deepEqual(pickOf(chatgpt, "TEST-MODEL", "High"), { model: "test-model", effort: "high" }, "names are matched without case and kept as listed");
  assert.deepEqual(pickOf(chatgpt, "gpt-made-up", "high"), { model: null, effort: "high" }, "a model it does not list is dropped; the effort is checked against the chat's model");
  assert.deepEqual(pickOf(chatgpt, "test-model", "ultra"), { model: "test-model", effort: null }, "an effort the model does not take is dropped");
  assert.deepEqual(pickOf(chatgpt, "plain-model", "high"), { model: "plain-model", effort: null }, "a model whose efforts are not known takes none");
  assert.deepEqual(pickOf(team[2], "test-model", "high"), { model: null, effort: null }, "nothing listed: nothing is chosen");

  const read = readPlan(plan([{ to: "ChatGPT", model: "plain-model", task: "a" }, { to: "ChatGPT", effort: "low", task: "b" }, { to: "Gemini", model: "test-model", task: "c" }, { to: "ChatGPT", model: 7, task: "d" }]), team);
  assert.equal(read.kind, "plan");
  assert.deepEqual(read.steps.map((step) => [step.to, step.model, step.effort]), [["ChatGPT", "plain-model", null], ["ChatGPT", null, "low"], ["Gemini", null, null], ["ChatGPT", null, null]]);

  const checked = readCheck(check({ redo: [{ step: 1, why: "w", model: "test-model", effort: "high" }, { step: 2, why: "w" }], add: [{ to: "ChatGPT", task: "e", model: "test-model", effort: "low" }] }), 4, team);
  assert.deepEqual([checked.redo[0].model, checked.redo[0].effort, "model" in checked.redo[1]], ["test-model", "high", false]);
  assert.deepEqual([checked.add[0].model, checked.add[0].effort], ["test-model", "low"]);
});

test("the lead is told each AI's models with their efforts and how to choose, only where it may choose", () => {
  const text = teamText(team);
  assert.match(text, /- ChatGPT: [^\n]*\n {2}Models, with their efforts: test-model \[low, high\] \(this chat\u2019s\); plain-model/);
  assert.match(text, /- Claude \(you, the lead\)[^\n]*\n {2}Models, with their efforts: test-model \[low, high\] \(this chat\u2019s\); plain-model/, "the lead may give itself a step on another of its models (D352)");
  assert.doesNotMatch(text, /- Gemini[^\n]*\n {2}Models/, "an AI with nothing listed has no models line");
  const on = planRequestText({ goal: "g", team });
  assert.ok(on.includes(PICK_TEXT));
  assert.match(on, /"to": "ChatGPT", "model": "\.\.\.", "effort": "\.\.\."/);
  const offTeam = team.map((member) => ({ ...member, models: [] }));
  const off = planRequestText({ goal: "g", team: offTeam });
  assert.ok(!off.includes(PICK_TEXT) && !/Models, with/.test(off) && !/"model"/.test(off), "turned off, the lead is told nothing of models");
  const steps = [{ n: 1, to: "ChatGPT", model: "plain-model", effort: "high", task: "a", state: "done", result: "r", after: [] }, { n: 2, to: "Gemini", model: null, effort: null, task: "b", state: "next", result: null, after: [] }];
  const checkText = checkRequestText({ goal: "g", doneWhen: "d", steps, round: 1, left: "", picks: true });
  assert.match(checkText, /Step 1, ChatGPT on plain-model, high effort \(done\)/);
  assert.match(checkText, /Step 2, Gemini \(next\)/);
  assert.match(checkText, /may name a "model" and an "effort"/);
  assert.doesNotMatch(checkRequestText({ goal: "g", doneWhen: "d", steps, round: 1, left: "" }), /may name a "model"/);
});

test("the person's switch is on by default and kept as they set it", () => {
  assert.equal(readPolicy(null).pickModels, true);
  assert.equal(changePolicy(null, { pickModels: false }).pickModels, false);
  assert.equal(readPolicy({ pickModels: "no" }).pickModels, true, "anything not understood is the default");
  assert.throws(() => changePolicy(null, { pickModels: "off" }), /on or off/);
});

async function setup(workspace, policy = [], models = {}) {
  const scripted = Object.fromEntries(AIS.map((ai) => [ai.label, scriptedAdapter({ ...(models[ai.label] ? { models: models[ai.label] } : {}), id: ai.id, label: `${ai.label} stand-in`, providers: [ai.provider.toLowerCase()], routes: ["subscription"], describes: { label: ai.label, provider: ai.provider, route: "subscription" } })]));
  const { db, service } = workspace.open({ adapters: Object.values(scripted).map((one) => one.adapter), requestLimits: fast });
  const { host } = hostFor(service);
  for (const ai of AIS) {
    const { id } = service.connectionFor({ adapterId: ai.id });
    assert.equal((await host.checkConnection({ id })).ok, true);
  }
  const projectId = service.createProject({ name: "Research" }).id;
  const conversationId = service.createConversation({ projectId, title: "Goal" }).id;
  for (const change of policy) service.changeLeadPolicy({ change });
  const runs = createRunEngine({ db, records: service.records, book: service.requests, host, policyOf: () => service.leadPolicy(), root: join(workspace.dir, "runs"), forbidden: [], instance: host.instance });
  service.useRuns(runs);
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
  const stepRequests = () => db.all("SELECT participant_id, model, effort_requested, effort_applied FROM requests WHERE purpose = 'step' ORDER BY rowid");
  return { scripted, db, service, runs, conversationId, answer, waitFor, stepRequests, view: () => service.view().current.runs.at(-1) };
}

test("the lead's choice goes with the step's request, shows on the run card, and a step asked again can be given another", () =>
  withWorkspace("step-models", async (workspace) => {
    const { scripted, runs, conversationId, answer, waitFor, stepRequests, view } = await setup(workspace);
    const started = await runs.submit({ conversationId, body: "Look it up" });
    assert.equal(started.ok, true, started.message);
    await waitFor(() => scripted.Claude.calls.sent.length === 1, "the lead was not asked");
    const planText = scripted.Claude.lastRequest().input[0].text;
    assert.match(planText, /- ChatGPT: [^\n]*\n {2}Models, with their efforts: test-model \[low, high\] \(this chat\u2019s\); plain-model/);
    assert.ok(planText.includes(PICK_TEXT));
    await answer("Claude", plan([{ to: "ChatGPT", model: "plain-model", task: "Find it", tools: ["web"] }, { to: "Gemini", effort: "high", task: "Find it too", tools: ["web"] }, { to: "ChatGPT", model: "gpt-made-up", task: "Write it", tools: ["files"], after: [1] }]));

    await waitFor(() => scripted.ChatGPT.calls.sent.length === 1 && scripted.Gemini.calls.sent.length === 1, "steps 1 and 2 were not handed over");
    assert.deepEqual([scripted.ChatGPT.calls.sent[0].request.model, scripted.ChatGPT.calls.sent[0].request.effort], ["plain-model", null]);
    assert.deepEqual([scripted.Gemini.calls.sent[0].request.model, scripted.Gemini.calls.sent[0].request.effort], ["test-model", "high"]);
    assert.deepEqual(view().steps.map((step) => [step.n, step.model, step.effort, step.chosen]), [[1, "plain-model", null, true], [2, "test-model", "high", true], [3, "test-model", null, false]]);
    await answer("ChatGPT", "Found: MIT");
    await answer("Gemini", "Found: MIT too");
    await waitFor(() => scripted.ChatGPT.calls.sent.length === 2, "step 3 was not handed over");
    assert.equal(scripted.ChatGPT.calls.sent[1].request.model, "test-model", "a model the AI does not list was dropped: the chat's model");
    await answer("ChatGPT", "Wrote it");

    await waitFor(() => scripted.Claude.calls.sent.length === 2, "the lead was not asked to check");
    const checkText = scripted.Claude.lastRequest().input[0].text;
    assert.match(checkText, /Step 1, ChatGPT on plain-model \(done\)/);
    assert.match(checkText, /Step 2, Gemini on high effort \(done\)/);
    assert.match(checkText, /Step 3, ChatGPT \(done\)/);
    await answer("Claude", check({ accept: [1, 2], redo: [{ step: 3, why: "too thin", model: "test-model", effort: "high" }] }));
    await waitFor(() => scripted.ChatGPT.calls.sent.length === 3, "step 3 was not asked again");
    assert.deepEqual([scripted.ChatGPT.calls.sent[2].request.model, scripted.ChatGPT.calls.sent[2].request.effort], ["test-model", "high"]);
    await answer("ChatGPT", "Wrote it better");
    await waitFor(() => scripted.Claude.calls.sent.length === 3, "the lead was not asked to check again");
    await answer("Claude", check({ accept: [3], done: true }));
    await waitFor(() => scripted.Claude.calls.sent.length === 4, "the lead was not asked for its report");
    await answer("Claude", "Done.");
    await waitFor(() => view().status === "completed", "the run did not end");
    assert.deepEqual(stepRequests().map((row) => [row.model, row.effort_requested, row.effort_applied]), [
      ["plain-model", null, null],
      ["test-model", "high", "high"],
      ["test-model", null, null],
      ["test-model", "high", "high"],
    ]);
  }));

test("turned off by the person, the lead is told nothing of models and a model it names anyway is not used", () =>
  withWorkspace("step-models-off", async (workspace) => {
    const { scripted, runs, conversationId, answer, waitFor, stepRequests, view } = await setup(workspace, [{ pickModels: false }]);
    assert.equal((await runs.submit({ conversationId, body: "Look it up" })).ok, true);
    await waitFor(() => scripted.Claude.calls.sent.length === 1, "the lead was not asked");
    const planText = scripted.Claude.lastRequest().input[0].text;
    assert.ok(!planText.includes(PICK_TEXT) && !/Models, with/.test(planText));
    await answer("Claude", plan([{ to: "ChatGPT", model: "plain-model", effort: "high", task: "Find it", tools: ["web"] }]));
    await waitFor(() => scripted.ChatGPT.calls.sent.length === 1, "step 1 was not handed over");
    assert.equal(scripted.ChatGPT.calls.sent[0].request.model, "test-model");
    assert.equal(view().steps[0].chosen, false);
    await answer("ChatGPT", "Found");
    await waitFor(() => scripted.Claude.calls.sent.length === 2, "the lead was not asked to check");
    assert.doesNotMatch(scripted.Claude.lastRequest().input[0].text, /may name a "model"/);
    await answer("Claude", check({ accept: [1], done: true }));
    await answer("Claude", "Done.");
    await waitFor(() => view().status === "completed", "the run did not end");
    assert.deepEqual(stepRequests().map((row) => row.model), ["test-model"]);
  }));

for (const lead of ["Claude", "ChatGPT", "Gemini"])
  test(`${lead} as the lead gives itself a step, on another of its own models, and one to each other AI (D352)`, () =>
    withWorkspace(`own-step-${lead.toLowerCase()}`, async (workspace) => {
      const { scripted, db, service, runs, conversationId, answer, waitFor, view } = await setup(workspace);
      const seat = db.all("SELECT id, role_label, connection_id FROM participants WHERE conversation_id = ?", conversationId).find((row) => row.role_label === lead) ?? service.view().current.rosters.group.find((one) => one.roleLabel === lead);
      service.setLead({ conversationId, participantId: seat.id });
      assert.equal((await runs.submit({ conversationId, body: "Look it up" })).ok, true);
      await waitFor(() => scripted[lead].calls.sent.length === 1, "the lead was not asked");
      const told = scripted[lead].lastRequest().input[0].text;
      assert.match(told, new RegExp(`- ${lead} \\(you, the lead\\)[^\\n]*\\n {2}Models, with their efforts: test-model`));
      assert.match(told, /you may give a step to yourself/);
      const others = AIS.map((ai) => ai.label).filter((name) => name !== lead);
      await answer(lead, plan([lead, ...others].map((to) => ({ to, model: "plain-model", task: "Find it", tools: ["web"], after: [] }))));
      await waitFor(() => scripted[lead].calls.sent.length === 2 && others.every((name) => scripted[name].calls.sent.length === 1), "not all three were at work");
      assert.deepEqual([lead, ...others].map((name) => scripted[name].lastRequest().model), ["plain-model", "plain-model", "plain-model"]);
      for (const name of [lead, ...others]) await answer(name, "Found");
      await waitFor(() => scripted[lead].calls.sent.length === 3, "the lead was not asked to check");
      assert.equal(scripted[lead].lastRequest().model, "test-model", "the lead itself stays on the chat's model");
      await answer(lead, check({ accept: [1, 2, 3], done: true }));
      await answer(lead, "Done.");
      await waitFor(() => view().status === "completed", "the run did not end");
    }));

test("one model's used-up week holds only the steps on that model, not the AI's other ones (D362)", () =>
  withWorkspace("step-model-week", async (workspace) => {
    const { scripted, db, service, runs, conversationId, answer, waitFor, view } = await setup(workspace, [], { ChatGPT: [{ model: "big-opus" }, { model: "quick-sonnet" }] });
    await runs.submit({ conversationId, body: "Look it up" });
    await waitFor(() => scripted.Claude.calls.sent.length === 1, "the lead was not asked");
    const connection = db.get("SELECT id FROM connections WHERE adapter = 'codex-chat'").id;
    const kept = service.requests.recordLimits(connection, scripted.ChatGPT.adapter, [{ id: "seven_day_opus", left: 0, resetsAt: Date.now() + 86_400_000 }]);
    assert.equal(kept.ok, true);
    await answer("Claude", plan([{ to: "ChatGPT", model: "quick-sonnet", task: "Find it" }, { to: "ChatGPT", model: "big-opus", task: "Think it over" }]));
    await waitFor(() => scripted.ChatGPT.calls.sent.length === 1, "the step on the other model was not handed over");
    assert.equal(scripted.ChatGPT.calls.sent[0].request.model, "quick-sonnet");
    await answer("ChatGPT", "Found: MIT");
    await waitFor(() => view().steps[1].limit?.who === "ChatGPT", "the step on the used-up model was not held");
    assert.equal(view().steps[0].state, "done");
    assert.equal(scripted.ChatGPT.calls.sent.length, 1, "nothing was sent to the used-up model");
    await runs.stop({ runId: view().id });
  }));

test("a step on a model down to the share kept, its seat's own model free: the lead looks at it, and the run does not turn round on itself (D362)", () =>
  withWorkspace("step-model-kept", async (workspace) => {
    const { scripted, db, service, runs, conversationId, answer, waitFor, view } = await setup(workspace, [], { ChatGPT: [{ model: "quick-sonnet" }, { model: "big-opus" }] });
    const soon = Date.now() + 86_400_000;
    const read = (label, adapter, id) => assert.equal(service.requests.recordLimits(db.get("SELECT id FROM connections WHERE adapter = ?", adapter).id, scripted[label].adapter, [{ id, left: 0.1, resetsAt: soon }]).ok, true);
    read("Claude", "claude-code", "seven_day");
    read("Gemini", "antigravity", "seven_day");
    read("ChatGPT", "codex-chat", "seven_day_opus");
    db.run("UPDATE participants SET model = 'quick-sonnet' WHERE model = 'big-opus'");
    await runs.submit({ conversationId, body: "Look it up" });
    await answer("Claude", plan([{ to: "ChatGPT", model: "big-opus", task: "Think it over" }]));
    await waitFor(() => view().steps[0].limit?.share === 20, "the step was not held to its own model's week");
    await waitFor(() => scripted.Claude.calls.sent.length === 2, "the lead was not asked");
    assert.equal(view().asks.length, 0, "no card: the AI's other model is free");
    await runs.stop({ runId: view().id });
  }));
