// A brainstorm (H8, D358): the AIs answer each other until neither has
// anything new, four rounds are through, or the person says or presses
// something; then one of them writes where they stand, and the person decides.
//
// The AIs are the scripted stand-ins of the tests. Nothing reaches a provider.

import assert from "node:assert/strict";
import test from "node:test";
import { BRAINSTORM_TEXT, ROUND_TEXT, isNothingNew, nextTurn, readStand } from "../src/domain/brainstorm.mjs";
import { chatSystemText } from "../src/chat/transcript.ts";
import { createQueueSender } from "../src/requests/queue.mjs";
import { createTalks } from "../src/talk/engine.mjs";
import { eventually } from "./support/codex.mjs";
import { withWorkspace } from "./support/helpers.mjs";
import { hostFor, scriptedAdapter, ticks } from "./support/scripted-adapter.mjs";

const fast = { flushMs: 0, checkpointMs: 0 };
const AIS = [
  { id: "claude-code", label: "Claude", provider: "Anthropic", models: ["sonnet", "opus"] },
  { id: "codex-chat", label: "ChatGPT", provider: "OpenAI", models: ["gpt-5", "gpt-6.3-astra"] },
  { id: "antigravity", label: "Gemini", provider: "Google", models: ["gemini-4-neon"] },
];
const json = (value) => `\`\`\`json\n${JSON.stringify(value)}\n\`\`\``;
const STAND = {
  agree: ["A phone game"],
  open: [{ about: "Length", sides: [{ name: "Claude", holds: "Short, because of the budget" }, { name: "ChatGPT", holds: "Long" }] }],
  decide: [{ question: "How long is a run?", options: [{ text: "Five minutes", by: ["Claude"] }, { text: "Twenty minutes", by: ["ChatGPT"] }] }],
  size: { who: "team", why: "Art and code can go on together.", lead: "Claude", parts: [{ name: "Claude", does: "the rules" }, { name: "ChatGPT", does: "the pictures" }] },
};

async function setup(workspace) {
  const scripted = Object.fromEntries(
    AIS.map((ai) => [ai.label, scriptedAdapter({ id: ai.id, label: `${ai.label} stand-in`, providers: [ai.provider.toLowerCase()], routes: ["subscription"], models: ai.models.map((model) => ({ model, efforts: ["low", "medium", "high"] })), describes: { label: ai.label, provider: ai.provider, route: "subscription" } })]),
  );
  const { db, service } = workspace.open({ adapters: Object.values(scripted).map((one) => one.adapter), requestLimits: fast });
  const { host } = hostFor(service);
  for (const ai of AIS) assert.equal((await host.checkConnection({ id: service.connectionFor({ adapterId: ai.id }).id })).ok, true);
  const projectId = service.createProject({ name: "Game" }).id;
  const conversationId = service.createConversation({ projectId }).id;
  const sender = createQueueSender({ db, queue: service.queue, records: service.records, openOf: (id) => service.requests.openOf(id), host, runs: null, onChange: () => {}, log: () => {} });
  sender.watch?.();
  const done = [];
  const engine = () => createTalks({ db, records: service.records, talks: service.talks, book: service.requests, host, queue: service.queue, aisOf: service.aisOf, onDone: (one) => done.push(one) });
  const talks = engine();
  // Closed as the app closes: nothing goes on after its workspace is.
  const off = talks.watch();
  const { remove } = workspace;
  workspace.remove = () => {
    off();
    remove();
  };
  const waitFor = (condition, label) => eventually(condition, 8_000, label);
  const given = async (name, n) => {
    await waitFor(() => scripted[name].calls.sent.length >= n, `${name} was not asked (${n})`);
    return scripted[name].calls.sent[n - 1].request;
  };
  const answer = async (name, n, text) => {
    const { requestId } = await given(name, n);
    scripted[name].acknowledge(requestId);
    scripted[name].content(text, requestId);
    scripted[name].complete(requestId);
    await ticks(20);
  };
  const current = () => service.view().current;
  const asked = () => current().messages.filter((message) => message.talk).at(-1)?.talk;
  return { scripted, db, service, host, talks, engine, projectId, conversationId, waitFor, given, answer, current, asked, done, sender };
}

test("who speaks next: side by side first, then in turn, until nobody has anything new or the last round is through", () => {
  const seats = ["a", "b"];
  const turn = (seat, round, state = "said") => ({ seat, round, state });
  const first = [turn("a", 1), turn("b", 1)];
  assert.deepEqual(nextTurn({ seats, turns: first }), { seat: "a", round: 2 });
  assert.deepEqual(nextTurn({ seats, turns: [...first, turn("a", 2)] }), { seat: "b", round: 2 });
  assert.deepEqual(nextTurn({ seats, turns: [...first, turn("a", 2, "passed"), turn("b", 2, "passed")] }), { over: "settled" });
  assert.deepEqual(nextTurn({ seats, turns: [...first, turn("a", 2), turn("b", 2, "passed")] }), { over: "settled" }, "nobody has newer words to answer");
  assert.deepEqual(nextTurn({ seats, turns: [...first, turn("a", 2), turn("b", 2)] }), { seat: "a", round: 3 });
  assert.deepEqual(nextTurn({ seats, turns: [...first, turn("a", 2), turn("b", 2)], max: 2 }), { over: "limit" });
  assert.deepEqual(nextTurn({ seats, turns: [turn("a", 1), turn("b", 1, "failed")] }), { over: "failed" });
  assert.equal(isNothingNew("Nothing new."), true);
  assert.equal(isNothingNew("**Nothing new.**"), true);
  assert.equal(isNothingNew("Nothing new about the art, but the budget is wrong."), false);
});

test("where they stand is read from the answer: only the AIs that are there, at most three questions, a team of one is one", () => {
  const read = readStand(`Here:\n${json({ ...STAND, decide: [...STAND.decide, { question: "Only one way?", options: [{ text: "Yes" }] }] })}`, ["Claude", "ChatGPT"]);
  assert.equal(read.decide.length, 1, "a question with one answer is no question");
  assert.deepEqual(read.open[0].sides.map((side) => side.name), ["Claude", "ChatGPT"]);
  assert.equal(read.size.who, "team");
  assert.equal(readStand(json({ ...STAND, size: { who: "team", why: "Big", lead: "Claude", parts: [{ name: "Claude", does: "all" }, { name: "Nobody", does: "more" }] } }), ["Claude", "ChatGPT"]).size.who, "one");
  assert.equal(readStand("I would go for five minutes.", ["Claude"]), null);
});

test("the first chat of a project is its brainstorm, with ChatGPT on Astra and Claude on Opus, both on high", () =>
  withWorkspace("brainstorm-new", async (workspace) => {
    const s = await setup(workspace);
    const chat = s.current().conversation;
    assert.equal(chat.title, "Brainstorm");
    assert.equal(chat.kind, "brainstorm");
    assert.equal(chat.modeLabel, "Brainstorm");
    assert.equal(s.current().brainstorm.discuss, true);
    const seats = s.db.all("SELECT role_label, model, effort FROM participants WHERE conversation_id = ? AND mode = 'group' AND removed_at IS NULL ORDER BY position", s.conversationId);
    assert.deepEqual(seats.map((seat) => ({ ...seat })), [{ role_label: "ChatGPT", model: "gpt-6.3-astra", effort: "high" }, { role_label: "Claude", model: "opus", effort: "high" }]);
    // The next chat is a team, led by Claude on Opus at medium (D361); the others as they were.
    const next = s.service.createConversation({ projectId: s.projectId }).id;
    assert.equal(s.db.get("SELECT mode FROM conversations WHERE id = ?", next).mode, "orchestra");
    const team = s.db.all("SELECT id, role_label, model, effort FROM participants WHERE conversation_id = ? AND mode = 'group' AND removed_at IS NULL ORDER BY position", next);
    assert.deepEqual(team.map(({ role_label, model, effort }) => [role_label, model, effort]), [["Claude", "opus", "medium"], ["ChatGPT", "gpt-5", null], ["Gemini", "gemini-4-neon", null]]);
    assert.equal(s.current().seats?.find((seat) => seat.lead)?.id ?? team[0].id, team[0].id);
    // A direct chat that becomes a team, too.
    const direct = s.service.createConversation({ projectId: s.projectId, title: "Direct", mode: "direct" }).id;
    s.service.setMode({ id: direct, mode: "orchestra" });
    assert.deepEqual({ ...s.db.get("SELECT model, effort FROM participants WHERE conversation_id = ? AND mode = 'group' AND role_label = 'Claude' AND removed_at IS NULL", direct) }, { model: "opus", effort: "medium" });
  }));

test("a brainstorm nothing was said in becomes a team as a new one begins, and back; one the person changed or used keeps its AIs (D366)", () =>
  withWorkspace("brainstorm-to-team", async (workspace) => {
    const s = await setup(workspace);
    const seatsOf = (id) => s.db.all("SELECT role_label, model, effort FROM participants WHERE conversation_id = ? AND mode = 'group' AND removed_at IS NULL ORDER BY position", id).map((seat) => [seat.role_label, seat.model, seat.effort]);
    const STORM = [["ChatGPT", "gpt-6.3-astra", "high"], ["Claude", "opus", "high"]];
    const TEAM_OF = [["Claude", "opus", "medium"], ["ChatGPT", "gpt-5", null], ["Gemini", "gemini-4-neon", null]];
    s.service.setMode({ id: s.conversationId, mode: "orchestra" });
    assert.deepEqual(seatsOf(s.conversationId), TEAM_OF);
    s.service.setMode({ id: s.conversationId, mode: "brainstorm" });
    assert.deepEqual(seatsOf(s.conversationId), STORM);

    // One AI taken out by the person: the rest stay as they are.
    const other = s.service.createConversation({ projectId: s.service.createProject({ name: "Other" }).id }).id;
    assert.deepEqual(seatsOf(other), STORM);
    await new Promise((done) => setTimeout(done, 5));
    s.service.leaveTeam({ conversationId: other, participantId: s.db.get("SELECT id FROM participants WHERE conversation_id = ? AND mode = 'group' AND role_label = 'ChatGPT' AND removed_at IS NULL", other).id });
    s.service.setMode({ id: other, mode: "orchestra" });
    assert.deepEqual(seatsOf(other), [STORM[1]]);

    // Something was said in it: the same AIs go on.
    const used = s.service.createConversation({ projectId: s.service.createProject({ name: "Used" }).id }).id;
    s.service.addMessage({ conversationId: used, body: "A game about lamps?" });
    s.service.setMode({ id: used, mode: "orchestra" });
    assert.deepEqual(seatsOf(used), STORM);
  }));

test("a model the program lists first is the one a new chat starts with, though it came out later; the chats there are keep theirs (D362)", () =>
  withWorkspace("brainstorm-newest", async (workspace) => {
    const s = await setup(workspace);
    const connection = s.db.get("SELECT id FROM connections WHERE adapter = 'codex-chat'").id;
    const modelIn = (conversationId, mode = "group") => s.db.get("SELECT model FROM participants WHERE conversation_id = ? AND mode = ? AND connection_id = ? AND removed_at IS NULL", conversationId, mode, connection)?.model;
    const direct = s.service.createConversation({ projectId: s.projectId, title: "Direct", mode: "direct" }).id;
    s.service.chatWith({ conversationId: direct, connectionId: connection });
    const kept = modelIn(direct, "direct");
    s.scripted.ChatGPT.adapter.listModels = async () => [{ model: "gpt-7-astra", efforts: ["medium", "high"] }, { model: "gpt-5" }, { model: "gpt-6.3-astra", efforts: ["medium", "high"] }];
    assert.equal((await s.host.checkConnection({ id: connection })).ok, true);
    assert.equal(s.service.view().connections.find((one) => one.id === connection).models[0].model, "gpt-7-astra");

    const project = s.service.createProject({ name: "Later" }).id;
    const chat = s.service.createConversation({ projectId: project }).id;
    assert.equal(modelIn(chat), "gpt-7-astra");
    const other = s.service.createConversation({ projectId: s.projectId, title: "Another", mode: "direct" }).id;
    // (A new direct chat starts as the last one used; its AI chosen anew starts with that AI's default.)
    s.service.chatWith({ conversationId: other, connectionId: s.db.get("SELECT id FROM connections WHERE adapter = 'claude-code'").id });
    s.service.chatWith({ conversationId: other, connectionId: connection });
    assert.equal(modelIn(other, "direct"), "gpt-7-astra");
    assert.equal(modelIn(s.conversationId), "gpt-6.3-astra", "a chat that is there keeps its model");
    assert.equal(modelIn(direct, "direct"), kept);

    // A model that is gone: the chat says what to do.
    s.scripted.ChatGPT.adapter.listModels = async () => [{ model: "gpt-7-astra", efforts: ["medium", "high"] }];
    await s.host.checkConnection({ id: connection });
    s.service.openConversation({ id: direct });
    assert.match(s.current().send.reason, /not in the connection's own catalog\. Choose another model for it\./);
  }));

test("they answer each other until neither has anything new, one writes where they stand, and the person decides", () =>
  withWorkspace("brainstorm-talk", async (workspace) => {
    const s = await setup(workspace);
    const sent = await s.host.submit({ conversationId: s.conversationId, body: "A game about lamps?" });
    assert.equal(sent.ok, true, sent.message);
    const first = await s.given("ChatGPT", 1);
    assert.equal(first.group.brainstorm, true);
    assert.ok(chatSystemText({ who: "You are ChatGPT.", instructions: "", group: first.group }).includes(BRAINSTORM_TEXT));
    await s.answer("ChatGPT", 1, "Lamps, but long runs.");
    assert.equal(s.scripted.ChatGPT.calls.sent.length, 1, "nobody speaks before the first answers are all there");
    await s.answer("Claude", 1, "Lamps, but short runs.");
    // Round 2: ChatGPT reads Claude's answer to the same message, and the app's words last.
    const second = await s.given("ChatGPT", 2);
    const words = second.input.map((turn) => turn.text).join("\n");
    assert.match(words, /Lamps, but short runs\./);
    assert.equal(second.input.at(-1).role, "app");
    assert.equal(second.input.at(-1).text, ROUND_TEXT);
    assert.deepEqual(s.asked().speaking, { name: "ChatGPT", to: "Claude" });
    await s.answer("ChatGPT", 2, "Short is fine if there are more of them.");
    await s.answer("Claude", 2, "Nothing new.");
    // ChatGPT spoke last and Claude had nothing: settled, and the summary is asked.
    const stand = await s.given("Claude", 3);
    assert.match(stand.input.at(-1).text, /Write down where it stands[\s\S]*say whether one AI can do it[\s\S]*ChatGPT, |Claude, ChatGPT/);
    assert.equal(stand.input.map((turn) => turn.text).join("\n").includes("Nothing new.\n"), false);
    assert.equal(s.current().messages.some((message) => message.body === "Nothing new."), false, "a pass is not a message");
    await s.answer("Claude", 3, json(STAND));
    await s.waitFor(() => s.asked().state === "done", "the discussion did not end");
    const talk = s.asked();
    assert.equal(talk.over, "Stopped after round 2 \u{b7} Claude had nothing new to say");
    assert.equal(talk.stand.by, "Claude");
    assert.equal(talk.stand.answers, 3);
    assert.equal(talk.stand.size.who, "team");
    assert.equal(s.current().messages.some((message) => message.body.includes("```json")), false, "the summary is a card, not a message");
    assert.deepEqual(s.current().messages.at(-1).turn, { round: 2, to: ["Claude"] });
    assert.equal(s.done.length, 1);

    // A press decides; another changes it; the person's own words too; the same place takes it back.
    const messageId = sent.messageId;
    const question = "How long is a run?";
    assert.equal(s.service.talks.decide({ messageId, question, choice: "Five minutes" }).ok, true);
    assert.deepEqual(s.current().brainstorm.decided.map((note) => note.body), ["How long is a run: Five minutes"]);
    s.service.talks.decide({ messageId, question, choice: "Twenty minutes" });
    assert.deepEqual(s.current().brainstorm.decided.map((note) => note.body), ["How long is a run: Twenty minutes"]);
    s.service.talks.decide({ messageId, question, choice: "Ten, with a pause", typed: true });
    assert.equal(s.asked().stand.decide[0].choice, "Ten, with a pause");
    assert.equal(s.asked().stand.decide[0].typed, true);
    assert.throws(() => s.service.talks.decide({ messageId, question, choice: "Something nobody offered" }), /not one of the answers/);
    assert.throws(() => s.service.talks.decide({ messageId, question: "Made up?", choice: "Yes" }), /not a question/);
    s.service.talks.decide({ messageId, question, choice: null });
    assert.deepEqual(s.current().brainstorm.decided, []);
    // The next summary is another AI's.
    assert.equal(s.service.talks.lastWriter(s.conversationId), s.db.get("SELECT id FROM participants WHERE conversation_id = ? AND role_label = 'Claude' AND mode = 'group'", s.conversationId).id);
  }));

test("four rounds are the most: then the summary is asked, whatever they still have to say", () =>
  withWorkspace("brainstorm-limit", async (workspace) => {
    const s = await setup(workspace);
    await s.host.submit({ conversationId: s.conversationId, body: "Talk." });
    await s.answer("ChatGPT", 1, "one");
    await s.answer("Claude", 1, "one");
    for (const round of [2, 3, 4]) {
      await s.answer("ChatGPT", round, `g${round}`);
      await s.answer("Claude", round, `c${round}`);
    }
    await s.given("Claude", 5);
    assert.equal(s.scripted.ChatGPT.calls.sent.length, 4);
    assert.match(s.asked().over, /^Stopped after round 4/);
    // A summary that cannot be read is shown as the answer it is.
    await s.answer("Claude", 5, "They mostly agree.");
    await s.waitFor(() => s.asked().state === "done", "it did not end");
    assert.equal(s.current().messages.at(-1).body, "They mostly agree.");
    assert.equal(s.asked().stand, null);
  }));

test("Stop here ends it at once and asks nobody else; where they stand is then the person's to ask for", () =>
  withWorkspace("brainstorm-stop", async (workspace) => {
    const s = await setup(workspace);
    const { messageId } = await s.host.submit({ conversationId: s.conversationId, body: "Talk." });
    await s.answer("ChatGPT", 1, "one");
    await s.answer("Claude", 1, "two");
    await s.given("ChatGPT", 2);
    assert.equal((await s.talks.stop({ conversationId: s.conversationId })).ok, true);
    await ticks(40);
    assert.equal(s.asked().over, "Stopped here by you");
    assert.equal(s.asked().canStand, true);
    assert.equal(s.scripted.Claude.calls.sent.length, 1);
    assert.equal(s.scripted.ChatGPT.calls.sent.length, 2);
    assert.equal(s.talks.stand({ messageId }).ok, true);
    await s.answer("Claude", 2, json(STAND));
    await s.waitFor(() => s.asked().stand !== null, "no summary");
    assert.throws(() => s.talks.stand({ messageId }), /nothing to sum up/);
  }));

test("the person's word goes first: a message that waits is what they read next, and the old discussion is over", () =>
  withWorkspace("brainstorm-word", async (workspace) => {
    const s = await setup(workspace);
    await s.host.submit({ conversationId: s.conversationId, body: "Talk." });
    await s.answer("ChatGPT", 1, "one");
    await s.given("Claude", 1);
    s.service.queue.add({ conversationId: s.conversationId, body: "And make it for phones." });
    await s.answer("Claude", 1, "two");
    const next = await s.given("ChatGPT", 2);
    assert.match(next.input.map((turn) => turn.text).join("\n"), /And make it for phones\./);
    assert.equal(s.current().messages.filter((message) => message.talk)[0].talk.outcome, "answered");
    assert.equal(s.scripted.ChatGPT.calls.sent.length, 2);
  }));

test("an answer that failed is not sent again: with two AIs the discussion ends and says who; asked again, it goes on", () =>
  withWorkspace("brainstorm-failed", async (workspace) => {
    const s = await setup(workspace);
    await s.host.submit({ conversationId: s.conversationId, body: "Talk." });
    await s.answer("ChatGPT", 1, "one");
    const { requestId } = await s.given("Claude", 1);
    s.scripted.Claude.acknowledge(requestId);
    s.scripted.Claude.fail(requestId);
    await s.waitFor(() => s.asked().state === "done", "it did not end");
    assert.equal(s.asked().over, "Stopped \u{b7} Claude did not finish an answer");
    assert.equal(s.scripted.ChatGPT.calls.sent.length, 1);
    const again = await s.host.again({ requestId });
    assert.equal(again.ok, true, again.message);
    await s.answer("Claude", 2, "two");
    assert.match((await s.given("ChatGPT", 2)).input.map((turn) => turn.text).join("\n"), /two/);
    // Now it went on: the first round is no longer asked again.
    assert.equal(s.asked().state, "talking");
  }));

test("Discuss off, or a message to one of them, is a group chat as before; a closed app ends a discussion", () =>
  withWorkspace("brainstorm-off", async (workspace) => {
    const s = await setup(workspace);
    s.service.setDiscuss({ conversationId: s.conversationId, on: false });
    await s.host.submit({ conversationId: s.conversationId, body: "Quick one." });
    await s.answer("ChatGPT", 1, "one");
    await s.answer("Claude", 1, "two");
    await ticks(40);
    assert.equal(s.scripted.ChatGPT.calls.sent.length, 1);
    assert.equal(s.db.get("SELECT count(*) AS n FROM talks").n, 0);
    s.service.setDiscuss({ conversationId: s.conversationId, on: true });
    const seat = s.db.get("SELECT id FROM participants WHERE conversation_id = ? AND role_label = 'Claude' AND mode = 'group'", s.conversationId).id;
    await s.host.submit({ conversationId: s.conversationId, body: "Only you.", to: [seat] });
    await s.answer("Claude", 2, "alone");
    await ticks(40);
    assert.equal(s.db.get("SELECT count(*) AS n FROM talks").n, 0);
    await s.host.submit({ conversationId: s.conversationId, body: "Both." });
    assert.equal(s.service.talks.recover("another-instance"), 1);
    assert.equal(s.asked().over, "Stopped when the app closed");
  }));

const withGemini = (s) => assert.notEqual(s.service.joinTeam({ conversationId: s.conversationId, connectionId: s.service.connectionFor({ adapterId: "antigravity" }).id }).ok, false);

test("a message written while they talk ends the talk and goes, though an AI takes a moment to get ready (D362)", () =>
  withWorkspace("brainstorm-waiting", async (workspace) => {
    const s = await setup(workspace);
    await s.host.submit({ conversationId: s.conversationId, body: "Talk." });
    await s.answer("ChatGPT", 1, "one");
    await s.answer("Claude", 1, "two");
    await s.given("ChatGPT", 2);
    for (const one of Object.values(s.scripted)) one.adapter.prepare = () => new Promise((resolve) => setTimeout(() => resolve({ ok: true }), 60));
    s.service.queue.add({ conversationId: s.conversationId, body: "And make it for phones." });
    await s.answer("ChatGPT", 2, "three");
    assert.match((await s.given("Claude", 2)).input.map((turn) => turn.text).join("\n"), /And make it for phones\./);
    assert.deepEqual(s.current().queued, []);
  }));

test("of three, one that fails or cannot be asked is passed over, and what the person writes meanwhile still goes by itself", () =>
  withWorkspace("brainstorm-three", async (workspace) => {
    const s = await setup(workspace);
    withGemini(s);
    await s.host.submit({ conversationId: s.conversationId, body: "Talk." });
    await s.answer("ChatGPT", 1, "one");
    await s.answer("Claude", 1, "two");
    const { requestId } = await s.given("Gemini", 1);
    s.scripted.Gemini.acknowledge(requestId);
    s.scripted.Gemini.fail(requestId);
    await s.given("ChatGPT", 2);
    s.service.queue.add({ conversationId: s.conversationId, body: "And make it for phones." });
    await s.answer("ChatGPT", 2, "three");
    assert.match((await s.given("Claude", 2)).input.map((turn) => turn.text).join("\n"), /And make it for phones\./);
    assert.equal(s.current().messages.filter((message) => message.talk)[0].talk.outcome, "answered");
    await s.answer("ChatGPT", 3, "four");
    await s.answer("Claude", 2, "five");
    // Refused before it is asked, as one at its limit is: the other two go on.
    const start = s.host.startTalk;
    const seat = s.db.get("SELECT id FROM participants WHERE conversation_id = ? AND role_label = 'ChatGPT' AND mode = 'group'", s.conversationId).id;
    s.host.startTalk = (turn) => (turn.seatId === seat ? { ok: false, code: "not_available", message: "ChatGPT cannot be asked now: its limit is reached." } : start(turn));
    await s.answer("Gemini", 2, "six");
    await s.answer("Claude", 3, "seven");
    await s.given("Gemini", 3);
    assert.equal(s.asked().state, "talking");
    // Discuss turned off meanwhile: nobody else is asked.
    s.service.setDiscuss({ conversationId: s.conversationId, on: false });
    await s.answer("Gemini", 3, "eight");
    await s.waitFor(() => s.asked().state === "done", "it did not end");
    assert.equal(s.asked().outcome, "stopped");
    assert.equal(s.scripted.Claude.calls.sent.length, 3);
  }));
