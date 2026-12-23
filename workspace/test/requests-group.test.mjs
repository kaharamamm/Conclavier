// A group chat (H2): one message of the person's, asked of every AI in the
// chat at the same time, each through its own adapter.
//
// The adapters here are the scripted ones of the tests, standing in for
// Claude, ChatGPT and Gemini. What is checked is what the app gives each of
// them, what it keeps, and what it refuses: nothing reaches a provider.

import assert from "node:assert/strict";
import test from "node:test";
import { LATEST_VERSION, MIGRATIONS } from "../src/store/schema.mjs";
import { withWorkspace } from "./support/helpers.mjs";
import { hostFor, scriptedAdapter, ticks } from "./support/scripted-adapter.mjs";

const fast = { flushMs: 0, checkpointMs: 0 };
const AIS = [
  { id: "ai-claude", label: "Claude", provider: "Anthropic" },
  { id: "ai-chatgpt", label: "ChatGPT", provider: "OpenAI" },
  { id: "ai-gemini", label: "Gemini", provider: "Google" },
];

async function setup(workspace, { limits = {}, project = null } = {}) {
  const scripted = Object.fromEntries(
    AIS.map((ai) => [ai.label, scriptedAdapter({ id: ai.id, label: `${ai.label} stand-in`, providers: [ai.provider.toLowerCase()], routes: ["subscription"], describes: { label: ai.label, provider: ai.provider, route: "subscription" } })]),
  );
  const { db, service } = workspace.open({ adapters: Object.values(scripted).map((one) => one.adapter), requestLimits: { ...fast, ...limits } });
  const { host, events } = hostFor(service);
  const projectId = project ? service.createProject({ name: project }).id : null;
  const conversationId = service.createConversation({ projectId, title: "Team", mode: "group" }).id;
  for (const ai of AIS) {
    const { id } = service.connectionFor({ adapterId: ai.id });
    const checked = await host.checkConnection({ id });
    assert.equal(checked.ok, true, checked.message);
    assert.equal(service.joinTeam({ conversationId, connectionId: id }).ok, true);
  }
  const seats = () => service.view().current.rosters.group;
  const seatOf = (name) => seats().find((seat) => seat.roleLabel === name);
  const requestsOf = (messageId) => db.all("SELECT * FROM requests WHERE message_id = ? ORDER BY rowid", messageId);
  return { scripted, db, service, host, events, conversationId, projectId, seats, seatOf, requestsOf };
}

// Every scripted AI answers its last request with its own words.
async function answerAll(scripted, words = (name) => `${name} says hi`) {
  for (const [name, one] of Object.entries(scripted)) {
    if (!one.lastRequest()) continue;
    one.acknowledge();
    one.content(words(name));
    one.complete();
  }
  await ticks(10);
}

test("a team chat seats each AI of the build by its name, and the starting seats nothing could reach make room", () =>
  withWorkspace("group-seats", async (workspace) => {
    const { seats, service } = await setup(workspace);
    assert.deepEqual(
      seats().map((seat) => [seat.roleLabel, seat.role, seat.canRun]),
      [
        ["Claude", "member", true],
        ["ChatGPT", "member", true],
        ["Gemini", "member", true],
      ],
    );
    const send = service.view().current.send;
    assert.equal(send.available, true);
    assert.deepEqual(
      send.members.map((member) => [member.name, member.canRun]),
      [
        ["Claude", true],
        ["ChatGPT", true],
        ["Gemini", true],
      ],
    );
  }));

test("one message is asked of all three at once, each told who it is and who the others are, and nothing else", () =>
  withWorkspace("group-round", async (workspace) => {
    const { scripted, host, requestsOf, db, conversationId } = await setup(workspace);
    const sent = host.send({ conversationId, body: "Which is the best sorting algorithm?" });
    assert.equal(sent.ok, true, sent.message);
    assert.equal(sent.requestIds.length, 3);
    await ticks(10);
    assert.equal(db.get("SELECT count(*) AS n FROM messages WHERE conversation_id = ? AND author_kind = 'person'", conversationId).n, 1);
    for (const [name, one] of Object.entries(scripted)) {
      const request = one.lastRequest();
      assert.deepEqual(request.group, { self: name, others: AIS.map((ai) => ai.label).filter((other) => other !== name) });
      assert.deepEqual(request.input, [{ role: "user", text: "Which is the best sorting algorithm?" }]);
    }
    // A second message while they answer is refused: one round at a time.
    const busy = host.send({ conversationId, body: "And another" });
    assert.deepEqual([busy.ok, busy.code], [false, "busy"]);
    await answerAll(scripted);
    assert.deepEqual(
      requestsOf(sent.messageId).map((request) => request.status),
      ["completed", "completed", "completed"],
    );
  }));

test("the next round carries the person's messages and every complete reply, the AI's own as its own and the others' by their names", () =>
  withWorkspace("group-carry", async (workspace) => {
    const { scripted, host, conversationId } = await setup(workspace);
    host.send({ conversationId, body: "Round one" });
    await ticks(10);
    // Claude and ChatGPT answer; Gemini fails halfway, and what it wrote is not handed on.
    for (const name of ["Claude", "ChatGPT"]) {
      scripted[name].acknowledge();
      scripted[name].content(`${name} one`);
      scripted[name].complete();
    }
    scripted.Gemini.acknowledge();
    scripted.Gemini.content("Gemini half");
    scripted.Gemini.fail("limit", "Quota used up");
    await ticks(10);

    const second = host.send({ conversationId, body: "Round two" });
    assert.equal(second.ok, true, second.message);
    await ticks(10);
    assert.deepEqual(scripted.Claude.lastRequest().input, [
      { role: "user", text: "Round one" },
      { role: "assistant", text: "Claude one" },
      { role: "peer", name: "ChatGPT", text: "ChatGPT one" },
      { role: "user", text: "Round two" },
    ]);
    assert.deepEqual(scripted.Gemini.lastRequest().input, [
      { role: "user", text: "Round one" },
      { role: "peer", name: "Claude", text: "Claude one" },
      { role: "peer", name: "ChatGPT", text: "ChatGPT one" },
      { role: "user", text: "Round two" },
    ]);
  }));

test("a message to one AI is asked of that one only; a seat that is not in the chat is refused", () =>
  withWorkspace("group-to", async (workspace) => {
    const { scripted, host, seatOf, conversationId, requestsOf } = await setup(workspace);
    const sent = host.send({ conversationId, body: "Gemini, only you", to: [seatOf("Gemini").id] });
    assert.equal(sent.ok, true, sent.message);
    assert.equal(requestsOf(sent.messageId).length, 1);
    await ticks(10);
    assert.equal(scripted.Claude.lastRequest(), null);
    assert.equal(scripted.ChatGPT.lastRequest(), null);
    assert.equal(scripted.Gemini.lastRequest().input.at(-1).text, "Gemini, only you");
    await answerAll(scripted);
    assert.throws(() => host.send({ conversationId, body: "Who?", to: ["par_000000000000000000000000"] }), /not in this group chat|Say who/);
    assert.throws(() => host.send({ conversationId, body: "Who?", to: [] }), /Say who/);
  }));

test("Stop all ends every answer of the round, and one that failed is asked again alone, without the others' answers to the same message", () =>
  withWorkspace("group-stop", async (workspace) => {
    const { scripted, host, service, conversationId, requestsOf } = await setup(workspace);
    const sent = host.send({ conversationId, body: "Long question" });
    await ticks(10);
    scripted.Claude.acknowledge();
    scripted.Claude.content("Claude answer");
    scripted.Claude.complete();
    scripted.ChatGPT.acknowledge();
    scripted.ChatGPT.content("partial");
    await ticks(10);
    const stopped = await host.cancelAll({ conversationId });
    assert.deepEqual([stopped.ok, stopped.of], [true, 2]);
    assert.deepEqual(
      requestsOf(sent.messageId).map((request) => request.status),
      ["completed", "cancelled", "cancelled"],
    );
    const gemini = requestsOf(sent.messageId)[2];
    const again = host.again({ requestId: gemini.id });
    assert.equal(again.ok, true, again.message);
    await ticks(10);
    // Claude's answer to the same message is not carried: it came after it.
    assert.deepEqual(scripted.Gemini.lastRequest().input, [{ role: "user", text: "Long question" }]);
    assert.equal(scripted.Gemini.lastRequest().group.self, "Gemini");
    // What it was given names the others asked with the same message, not its own stopped attempt.
    assert.deepEqual(service.givenTo({ requestId: again.requestId }).notGiven.sort(), ["ChatGPT", "Claude"]);
    // A request that completed is not asked again.
    const claude = requestsOf(sent.messageId)[0];
    await answerAll({ Gemini: scripted.Gemini });
    assert.equal(host.again({ requestId: claude.id }).code, "not_again");
  }));

test("what each AI was given can be read back, with who wrote what and whose answers it was not given", () =>
  withWorkspace("group-given", async (workspace) => {
    const { scripted, host, service, conversationId, requestsOf } = await setup(workspace);
    host.send({ conversationId, body: "First" });
    await ticks(10);
    await answerAll(scripted);
    const second = host.send({ conversationId, body: "Second" });
    await ticks(10);
    await answerAll(scripted);
    const toChatGPT = requestsOf(second.messageId).find((request) => scripted.ChatGPT.calls.sent.some((call) => call.request.requestId === request.id));
    const given = service.givenTo({ requestId: toChatGPT.id });
    assert.equal(given.name, "ChatGPT");
    assert.deepEqual(
      given.carried.map((entry) => [entry.from, entry.text]),
      [
        ["You", "First"],
        ["Claude", "Claude says hi"],
        ["ChatGPT", "ChatGPT says hi"],
        ["Gemini", "Gemini says hi"],
        ["You", "Second"],
      ],
    );
    assert.deepEqual(given.notGiven.sort(), ["Claude", "Gemini"]);
    assert.deepEqual(given.group, { self: "ChatGPT", others: ["Claude", "Gemini"] });
  }));

test("one chat's content never reaches another chat, in the same project or another", () =>
  withWorkspace("group-apart", async (workspace) => {
    const { scripted, host, service, conversationId } = await setup(workspace, { project: "Alpha" });
    host.send({ conversationId, body: "Secret of Alpha" });
    await ticks(10);
    await answerAll(scripted, (name) => `${name} on Alpha`);
    const beta = service.createProject({ name: "Beta" }).id;
    const other = service.createConversation({ projectId: beta, title: "Beta team", mode: "group" }).id;
    for (const ai of AIS) service.joinTeam({ conversationId: other, connectionId: service.connectionFor({ adapterId: ai.id }).id });
    const sent = host.send({ conversationId: other, body: "Hello Beta" });
    assert.equal(sent.ok, true, sent.message);
    await ticks(10);
    for (const one of Object.values(scripted)) {
      const carried = JSON.stringify(one.lastRequest().input);
      assert.doesNotMatch(carried, /Alpha/);
      assert.deepEqual(one.lastRequest().input, [{ role: "user", text: "Hello Beta" }]);
    }
  }));

test("a round that would pass the app's own limits is refused whole, with nothing sent", () =>
  withWorkspace("group-limits", async (workspace) => {
    const { host, conversationId, db } = await setup(workspace, { limits: { concurrent: 2 } });
    const refused = host.send({ conversationId, body: "To all three" });
    assert.deepEqual([refused.ok, refused.code], [false, "too_many_running"]);
    assert.equal(db.get("SELECT count(*) AS n FROM requests").n, 0);
    assert.equal(db.get("SELECT count(*) AS n FROM messages WHERE conversation_id = ?", conversationId).n, 0);
  }));

test("a workspace at step 3 is brought to step 4 with a copy made first, and keeps everything it had", () =>
  withWorkspace("group-step4", (workspace) => {
    const old = workspace.open({ migrations: MIGRATIONS.slice(0, 3) });
    old.service.addMessage({ conversationId: old.service.createConversation({ title: "Made at step 3" }).id, body: "Kept" });
    const events = old.service.records.eventCount();
    old.db.close();
    const { db, service } = workspace.open();
    assert.deepEqual([db.version, db.migratedFrom, LATEST_VERSION], [32, 3, 32]);
    assert.match(db.backupFile, /workspace-before-step-4-/);
    assert.equal(service.view().current.messages[0].body, "Kept");
    assert.equal(service.records.eventCount(), events);
    assert.deepEqual(
      db.all("SELECT name FROM sqlite_master WHERE type = 'index' AND name LIKE 'requests_one_open%'").map((row) => row.name),
      ["requests_one_open_per_seat"],
    );
  }));
