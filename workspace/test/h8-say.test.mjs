// Writing to the lead while its team works (D353): the lead reads it at once,
// beside the steps that are at work, answers, and changes the plan where the
// message changes the work. And Send now, for a message that waits in any
// other chat while an answer is coming.
//
// The AIs are the scripted stand-ins of the tests. Nothing reaches a provider.

import assert from "node:assert/strict";
import { join } from "node:path";
import test from "node:test";
import { createQueueSender } from "../src/requests/queue.mjs";
import { createRunEngine } from "../src/runs/engine.mjs";
import { readSaid } from "../src/runs/plan.mjs";
import { eventually } from "./support/codex.mjs";
import { withWorkspace } from "./support/helpers.mjs";
import { hostFor, scriptedAdapter, ticks } from "./support/scripted-adapter.mjs";

const fast = { flushMs: 0, checkpointMs: 0 };
const AIS = [
  { id: "claude-code", label: "Claude", provider: "Anthropic" },
  { id: "codex-chat", label: "ChatGPT", provider: "OpenAI" },
  { id: "antigravity", label: "Gemini", provider: "Google" },
];

async function setup(workspace, { policy = [] } = {}) {
  const scripted = Object.fromEntries(AIS.map((ai) => [ai.label, scriptedAdapter({ id: ai.id, label: `${ai.label} stand-in`, providers: [ai.provider.toLowerCase()], routes: ["subscription"], describes: { label: ai.label, provider: ai.provider, route: "subscription" } })]));
  const { db, service } = workspace.open({ adapters: Object.values(scripted).map((one) => one.adapter), requestLimits: fast });
  const { host } = hostFor(service);
  for (const ai of AIS) assert.equal((await host.checkConnection({ id: service.connectionFor({ adapterId: ai.id }).id })).ok, true);
  const projectId = service.createProject({ name: "Research" }).id;
  const conversationId = service.createConversation({ projectId, title: "Goal" }).id;
  for (const change of policy) service.changeLeadPolicy({ change });
  const engine = (instance = host.instance) => createRunEngine({ db, records: service.records, book: service.requests, host, policyOf: () => service.leadPolicy(), root: join(workspace.dir, "runs"), forbidden: [], instance });
  const runs = engine();
  service.useRuns(runs);
  const waitFor = (condition, label) => eventually(condition, 8_000, label);
  const runRow = () => db.get("SELECT * FROM runs WHERE origin = 'local' ORDER BY rowid DESC LIMIT 1");
  const view = () => service.view().current.runs.at(-1);
  const messages = () => service.view().current.messages;
  // The n-th request an AI was given, and its text.
  const given = async (name, n) => {
    await waitFor(() => scripted[name].calls.sent.length >= n, `${name} was not asked (${n})`);
    return scripted[name].calls.sent[n - 1].request;
  };
  const textOf = async (name, n) => (await given(name, n)).input.map((turn) => turn.text).join("\n");
  const answer = async (name, n, text) => {
    const { requestId } = await given(name, n);
    scripted[name].acknowledge(requestId);
    scripted[name].content(text, requestId);
    scripted[name].complete(requestId);
    await ticks(20);
  };
  const say = (body) => runs.say({ conversationId, body });
  return { scripted, db, service, host, runs, engine, conversationId, waitFor, runRow, view, messages, given, textOf, answer, say };
}

const json = (value) => `\`\`\`json\n${JSON.stringify(value)}\n\`\`\``;
const plan = (steps) => json({ goal: "Write the page", done_when: "The page is written", steps });
const step = (to, task, after = []) => ({ to, task, tools: [], after });

test("a message to a working lead is read at once, while its steps go on, and its answer changes the plan", () =>
  withWorkspace("say-steps", async (workspace) => {
    const s = await setup(workspace);
    await s.runs.submit({ conversationId: s.conversationId, body: "Write the page." });
    await s.answer("Claude", 1, plan([step("ChatGPT", "Write it in blue"), step("Gemini", "Write the footer", [1]), step("Gemini", "Write a song", [1])]));
    await s.given("ChatGPT", 1);
    // Said while step 1 is at work.
    const said = s.say("Make it green, and no song please.");
    assert.equal(said.ok, true, said.message);
    const asked = await s.textOf("Claude", 2);
    assert.match(asked, /> Make it green, and no song please\./);
    assert.match(asked, /Write it in blue/);
    assert.deepEqual(s.messages().at(-1).during, { read: "next", open: true, over: false });
    assert.equal(s.view().steps[0].state, "working", "the step goes on while the lead reads");
    await s.answer("Claude", 2, `Green it is, and the song is out.\n\n${json({ goal: "Write the green page", change: [{ step: 2, task: "Write a green footer" }], drop: [3], stop: [1], add: [step("ChatGPT", "Write it in green")] })}`);
    await s.waitFor(() => s.messages().some((message) => message.leadSaid), "the answer is not in the chat");
    const reply = s.messages().find((message) => message.leadSaid);
    assert.equal(reply.body, "Green it is, and the song is out.", "the change block is not shown");
    assert.deepEqual(reply.leadSaid.changed, ["Changed the goal", "Changed step 2", "Took out step 3", "Added step 4 for ChatGPT", "Stopped step 1"]);
    assert.equal(s.messages().find((message) => message.id === said.messageId).during.read, "now");
    assert.equal(s.runRow().goal, "Write the green page");
    assert.equal(s.db.get("SELECT status, check_note FROM tasks WHERE position = 1").check_note, "Stopped after the person\u{2019}s message.");
    // The new step starts, with the person's word; the dropped one never does.
    assert.match(await s.textOf("ChatGPT", 2), /Write it in green/);
    assert.match(await s.textOf("Gemini", 1), /Write a green footer/);
    await s.answer("ChatGPT", 2, "Green page.");
    await s.answer("Gemini", 1, "Green footer.");
    // Every later turn of the lead's has the person's words.
    assert.match(await s.textOf("Claude", 3), /Their newest word wins[\s\S]*> Make it green, and no song please\./);
    await s.answer("Claude", 3, json({ accept: [2, 4], done: true }));
    assert.match(await s.textOf("Claude", 4), /> Make it green, and no song please\./);
    await s.answer("Claude", 4, "The green page is written.");
    await s.waitFor(() => s.runRow().status === "completed", "the run did not end");
    assert.equal(s.scripted.Gemini.calls.sent.length, 1);
    assert.equal(s.scripted.Claude.calls.sent.length, 4, "the message was given once");
  }));

test("the lead answers while its own AI works on a step, and a plain question changes nothing", () =>
  withWorkspace("say-own-step", async (workspace) => {
    const s = await setup(workspace);
    await s.runs.submit({ conversationId: s.conversationId, body: "Write the page." });
    await s.answer("Claude", 1, plan([step("Claude", "Write it")]));
    await s.given("Claude", 2);
    assert.equal(s.say("How far are you?").ok, true);
    assert.match(await s.textOf("Claude", 3), /> How far are you\?/);
    await s.answer("Claude", 3, "Step 1 is being written now.");
    await s.waitFor(() => s.messages().some((message) => message.leadSaid), "no answer");
    assert.deepEqual(s.messages().find((message) => message.leadSaid).leadSaid, { changed: [], unread: false });
    assert.equal(s.view().steps.length, 1);
    assert.equal(s.view().steps[0].state, "working");
    // The seat it answered from is not on the team.
    assert.equal(s.db.get("SELECT count(*) AS n FROM participants WHERE conversation_id = ? AND duty = 'lead_aside' AND removed_at IS NULL", s.conversationId).n, 0);
    assert.equal(s.service.view().current.rosters.group.length, 3);
    await s.answer("Claude", 2, "Written.");
    await s.answer("Claude", 4, json({ accept: [1], done: true }));
    await s.answer("Claude", 5, "Done.");
    await s.waitFor(() => s.runRow().status === "completed", "the run did not end");
  }));

test("a message sent while the lead plans or checks is read right after, before the run is called done", () =>
  withWorkspace("say-plan-check", async (workspace) => {
    const s = await setup(workspace);
    await s.runs.submit({ conversationId: s.conversationId, body: "Write the page." });
    await s.given("Claude", 1);
    s.say("In Turkish, please.");
    await s.answer("Claude", 1, plan([step("ChatGPT", "Write it in English")]));
    assert.match(await s.textOf("Claude", 2), /Write it in English/, "the plan is on record when the message is read");
    assert.equal(s.scripted.ChatGPT.calls.sent.length, 0, "nothing starts before the message was read");
    await s.answer("Claude", 2, `Turkish.\n${json({ change: [{ step: 1, task: "Write it in Turkish" }] })}`);
    assert.match(await s.textOf("ChatGPT", 1), /Write it in Turkish/);
    await s.answer("ChatGPT", 1, "Sayfa.");
    // While it checks: "done" waits for the message, which adds a step.
    await s.given("Claude", 3);
    s.say("And a title.");
    await s.answer("Claude", 3, json({ accept: [1], done: true }));
    await s.answer("Claude", 4, `A title too.\n${json({ add: [step("Gemini", "Write a title")] })}`);
    assert.match(await s.textOf("Gemini", 1), /Write a title/);
    assert.equal(s.runRow().status, "running");
    await s.answer("Gemini", 1, "Ba\u{15f}l\u{131}k.");
    await s.answer("Claude", 5, json({ accept: [2], done: true }));
    // The report has begun: from here the message is the next goal's.
    await s.given("Claude", 6);
    assert.equal(s.say("One more thing").code, "not_working");
    await s.answer("Claude", 6, "Done.");
    await s.waitFor(() => s.runRow().status === "completed", "the run did not end");
  }));

test("a message is read while the run is paused, and nothing starts until the person lets it go on", () =>
  withWorkspace("say-paused", async (workspace) => {
    const s = await setup(workspace);
    await s.runs.submit({ conversationId: s.conversationId, body: "Write the page." });
    await s.answer("Claude", 1, plan([step("ChatGPT", "Write it")]));
    await s.given("ChatGPT", 1);
    s.runs.pause({ runId: s.runRow().id });
    s.say("Add a footer.");
    assert.match(await s.textOf("Claude", 2), /The person paused the run/);
    await s.answer("Claude", 2, `It will have one.\n${json({ add: [step("Gemini", "Write the footer")] })}`);
    await s.answer("ChatGPT", 1, "Page.");
    await ticks(40);
    assert.equal(s.scripted.Gemini.calls.sent.length, 0);
    s.runs.resume({ runId: s.runRow().id });
    await s.answer("Gemini", 1, "Footer.");
    await s.given("Claude", 3);
    await s.runs.stop({ runId: s.runRow().id });
  }));

test("a change block that cannot be read changes nothing, says so, and the lead is told at its next check", () =>
  withWorkspace("say-unreadable", async (workspace) => {
    const s = await setup(workspace);
    await s.runs.submit({ conversationId: s.conversationId, body: "Write the page." });
    await s.answer("Claude", 1, plan([step("ChatGPT", "Write it")]));
    await s.given("ChatGPT", 1);
    s.say("Make it green.");
    await s.answer("Claude", 2, "I will.\n```json\n{\"change\": [oops\n```");
    await s.waitFor(() => s.messages().some((message) => message.leadSaid), "no answer");
    const reply = s.messages().find((message) => message.leadSaid);
    assert.deepEqual([reply.body, reply.leadSaid], ["I will.", { changed: [], unread: true }]);
    await s.answer("ChatGPT", 1, "Page.");
    assert.match(await s.textOf("Claude", 3), /could not be read, so none was made/);
    await s.runs.stop({ runId: s.runRow().id });
  }));

test("a lead that does not answer is not asked again: the words go with its next check", () =>
  withWorkspace("say-failed", async (workspace) => {
    const s = await setup(workspace);
    await s.runs.submit({ conversationId: s.conversationId, body: "Write the page." });
    await s.answer("Claude", 1, plan([step("ChatGPT", "Write it")]));
    await s.given("ChatGPT", 1);
    s.say("Make it green.");
    const { requestId } = await s.given("Claude", 2);
    s.scripted.Claude.acknowledge(requestId);
    s.scripted.Claude.fail("broke", "It broke.", requestId);
    await ticks(40);
    assert.equal(s.scripted.Claude.calls.sent.length, 2, "never sent again by itself");
    assert.equal(s.messages().find((message) => message.during).during.read, "next");
    assert.equal(s.runRow().status, "running", "the run goes on");
    await s.answer("ChatGPT", 1, "Page.");
    assert.match(await s.textOf("Claude", 3), /> Make it green\./);
    await s.runs.stop({ runId: s.runRow().id });
  }));

test("two messages sent quickly are read together or one after the other, each once, and Stop leaves none at work", () =>
  withWorkspace("say-two", async (workspace) => {
    const s = await setup(workspace);
    await s.runs.submit({ conversationId: s.conversationId, body: "Write the page." });
    await s.answer("Claude", 1, plan([step("ChatGPT", "Write it")]));
    await s.given("ChatGPT", 1);
    s.say("First word.");
    await s.given("Claude", 2);
    s.say("Second word.");
    s.say("Third word.");
    await ticks(20);
    assert.equal(s.scripted.Claude.calls.sent.length, 2, "one turn of the lead's at a time");
    await s.answer("Claude", 2, "First read.");
    const next = await s.textOf("Claude", 3);
    assert.match(next, /> Second word\.[\s\S]*> Third word\./);
    assert.equal(next.match(/First word/g).length, 1, "the first is there as said before, once");
    await s.runs.stop({ runId: s.runRow().id });
    await s.waitFor(() => s.db.get("SELECT count(*) AS n FROM requests WHERE ended_at IS NULL").n === 0, "a request is still open");
    assert.equal(s.runRow().status, "cancelled");
    assert.equal(s.say("Too late").code, "not_working");
  }));

test("a message the closed app had not given yet is read when the person lets the run go on", () =>
  withWorkspace("say-closed", async (workspace) => {
    const s = await setup(workspace);
    await s.runs.submit({ conversationId: s.conversationId, body: "Write the page." });
    await s.answer("Claude", 1, plan([step("ChatGPT", "Write it")]));
    await s.given("ChatGPT", 1);
    // Put on record, and the app closes in the same moment.
    const said = s.say("Make it green.");
    const row = s.db.get("SELECT meta_json FROM messages WHERE id = ?", said.messageId);
    s.runs.shutdown();
    await ticks(20);
    s.db.run("UPDATE messages SET meta_json = ? WHERE id = ?", row.meta_json, said.messageId);
    const before = s.scripted.Claude.calls.sent.length;
    const later = s.engine("another-program");
    s.service.useRuns(later);
    s.service.requests.recover?.("another-program");
    later.recover();
    await ticks(20);
    const going = later.goOn({ runId: s.runRow().id });
    assert.equal(going.ok, true, going.message);
    assert.match(await s.textOf("Claude", before + 1), /> Make it green\./);
    await later.stop({ runId: s.runRow().id });
  }));

test("a word to the lead does not use up the run's answers", () =>
  withWorkspace("say-limit", async (workspace) => {
    const s = await setup(workspace, { policy: [{ limit: { key: "answers", value: 4 } }] });
    await s.runs.submit({ conversationId: s.conversationId, body: "Write the page." });
    await s.answer("Claude", 1, plan([step("ChatGPT", "Write it")]));
    await s.given("ChatGPT", 1);
    s.say("One?");
    await s.answer("Claude", 2, "Yes.");
    s.say("Two?");
    await s.answer("Claude", 3, "Yes.");
    await s.answer("ChatGPT", 1, "Page.");
    await s.answer("Claude", 4, json({ accept: [1], done: true }));
    await s.answer("Claude", 5, "Done.");
    await s.waitFor(() => s.runRow().status === "completed", "the run did not end");
    assert.equal(s.runRow().end_reason, "done");
  }));

test("the lead's answer is held to how the steps are now", () => {
  const steps = [{ n: 1, state: "completed" }, { n: 2, state: "running" }, { n: 3, state: "planned" }];
  const team = [{ name: "Claude", seatId: "par_A", tools: { files: true, web: true, commands: true } }];
  const read = readSaid(`Yes.\n${json({ change: [{ step: 1, task: "x" }, { step: 3, task: "y" }], stop: [1, 2, 9], drop: [2, 3], redo: [{ step: 1 }, { step: 2 }, { step: 3 }] })}`, steps, team);
  assert.deepEqual([read.change, read.stop, read.drop, read.redo.map((one) => one.n)], [[{ n: 3, task: "y" }], [2], [], [1]]);
  // A block of code in the middle of an answer is not a change.
  assert.equal(readSaid("Use this:\n```js\nlet a = 1;\n```\nThat is all.", steps, team).any, false);
  assert.equal(readSaid("Use this:\n```js\nlet a = 1;\n```\nThat is all.", steps, team).bad, false);
});

test("Send now stops the answer that is coming, keeps what it wrote, and sends the waiting message at once", () =>
  withWorkspace("send-now", async (workspace) => {
    const claude = scriptedAdapter({ id: "ai-claude", label: "Claude stand-in", providers: ["anthropic"], routes: ["subscription"], describes: { label: "Claude", provider: "Anthropic", route: "subscription" } });
    const { db, service } = workspace.open({ adapters: [claude.adapter], requestLimits: fast });
    const { host } = hostFor(service);
    const { id } = service.connectionFor({ adapterId: "ai-claude" });
    assert.equal((await host.checkConnection({ id })).ok, true);
    const conversationId = service.createConversation({ title: "Chat", mode: "direct" }).id;
    assert.equal(service.chatWith({ conversationId, connectionId: id }).ok, true);
    const sender = createQueueSender({ db, queue: service.queue, records: service.records, openOf: (one) => service.requests.openOf(one), host, runs: null, onChange: () => {} });
    const stop = sender.watch();
    const first = await host.submit({ conversationId, body: "Tell me a long story" });
    claude.acknowledge(first.requestId);
    claude.content("Once upon", first.requestId);
    await ticks(10);
    service.queue.add({ conversationId, body: "Stop, a short one" });
    service.queue.add({ conversationId, body: "And then this" });
    const sent = await sender.send(conversationId, { byItself: false });
    assert.equal(sent.ok, true, sent.message);
    assert.deepEqual(claude.calls.cancelled, [first.requestId]);
    assert.equal(claude.calls.sent.length, 2, "sent once");
    assert.equal(claude.lastRequest().input.at(-1).text, "Stop, a short one");
    assert.equal(service.view().current.queued.length, 1, "the next one goes on waiting");
    assert.ok(db.get("SELECT 1 AS y FROM messages WHERE body = 'Once upon'"), "what it wrote stays");
    stop();
  }));
