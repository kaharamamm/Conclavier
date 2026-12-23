// What keeps requests apart and bounded: one conversation from another, the
// app's own budget, what may be asked for again, usage that is never made up,
// and an adapter that is marked as simulated.
//
// The adapter is the scripted one of the tests. No provider is involved.

import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { ADAPTERS } from "../src/domain/capabilities.mjs";
import { DEFAULT_LIMITS, canMove, describeRequest, readAdapterEvent, resolveLimits } from "../src/domain/requests.mjs";
import { LATEST_VERSION, MIGRATIONS } from "../src/store/schema.mjs";
import { PACKAGE_DIR, withWorkspace } from "./support/helpers.mjs";
import { hostFor, readyChat, scriptedAdapter, ticks } from "./support/scripted-adapter.mjs";

const fast = { flushMs: 0, checkpointMs: 0 };

// ---- one request does not touch another -------------------------------------------------
test("two requests at once keep their texts, their events and their ends apart", () =>
  withWorkspace("iso", async (workspace) => {
    const scripted = scriptedAdapter();
    const { db, service } = workspace.open({ adapters: [scripted.adapter], requestLimits: fast });
    const { host, events } = hostFor(service);
    const a = await readyChat(service, host, { title: "A" });
    const b = await readyChat(service, host, { title: "B" });

    const first = host.send({ conversationId: a.conversationId, body: "For A" });
    const second = host.send({ conversationId: b.conversationId, body: "For B" });
    await ticks();
    assert.deepEqual(scripted.calls.sent.map((call) => call.request.input[0].text), ["For A", "For B"]);
    assert.notEqual(scripted.calls.sent[0].signal, scripted.calls.sent[1].signal);

    scripted.content("a1 ", first.requestId);
    scripted.content("b1 ", second.requestId);
    scripted.content("a2", first.requestId);
    await ticks();
    // One breaks; the other is untouched.
    scripted.breakOff(new Error("only A broke"), first.requestId);
    await ticks();
    scripted.content("b2", second.requestId);
    scripted.complete(second.requestId);
    await host.idle();

    const row = (id) => db.get("SELECT * FROM requests WHERE id = ?", id);
    const body = (id) => db.get("SELECT body, conversation_id FROM messages WHERE id = ?", row(id).reply_message_id);
    assert.deepEqual([row(first.requestId).status, { ...body(first.requestId) }], ["unknown", { body: "a1 a2", conversation_id: a.conversationId }]);
    assert.deepEqual([row(second.requestId).status, { ...body(second.requestId) }], ["completed", { body: "b1 b2", conversation_id: b.conversationId }]);
    assert.equal(scripted.calls.sent[1].signal.aborted, false, "nothing of B was stopped");

    for (const [id, conversationId] of [[first.requestId, a.conversationId], [second.requestId, b.conversationId]]) {
      const own = events.filter((event) => event.requestId === id);
      assert.ok(own.every((event) => event.conversationId === conversationId));
      assert.deepEqual(own.map((event) => event.n), own.map((_, index) => index + 1), "each request counts its own events");
    }
    assert.equal(events.filter((event) => event.requestId === first.requestId && event.text).map((event) => event.text).join(""), "a1 a2");
  }));

test("a page of a long chat reads the ledger of its requests once, and sending reads no record again; each answer keeps its own words (D362)", () =>
  withWorkspace("long-chat", async (workspace) => {
    const scripted = scriptedAdapter();
    const { db, service } = workspace.open({ adapters: [scripted.adapter], requestLimits: fast });
    const { host } = hostFor(service);
    const chat = await readyChat(service, host);
    const asked = [];
    const say = async (index) => {
      asked.push(host.send({ conversationId: chat.conversationId, body: `Round ${index}` }).requestId);
      await ticks();
      scripted.acknowledge();
      scripted.content(`Answer ${index}`);
      scripted.say({ type: "usage", tokens: { input: 100 + index, output: 0 } });
      scripted.complete();
      await host.idle();
    };
    for (let index = 0; index < 12; index += 1) await say(index);
    let ledger = 0;
    let records = 0;
    for (const name of ["get", "all"]) {
      const real = db[name];
      db[name] = (sql, ...values) => {
        if (/request\.acknowledged/.test(sql)) ledger += 1;
        const found = real(sql, ...values);
        if (/FROM requests/.test(sql)) records += (Array.isArray(found) ? found : [found]).filter((row) => row?.input_json !== undefined).length;
        return found;
      };
    }
    const replies = service.view().current.messages.filter((message) => message.reply);
    assert.deepEqual(replies.map((message) => message.reply.tokens), Array.from({ length: 12 }, (_, index) => 100 + index));
    assert.equal(ledger, 1, "the ledger is read once for the page");
    records = 0;
    await say(12);
    const thirteenth = records;
    records = 0;
    await say(13);
    assert.ok(records - thirteenth <= 1, `one more round reads no more than its own record again (${thirteenth}, then ${records})`);
    const last = db.get("SELECT input_json FROM requests WHERE id = ?", asked.at(-1)).input_json;
    assert.equal(JSON.parse(last).messages.filter((message) => message.role === "user").length, 14, "every message handed over is carried");
  }));

test("stopping one request stops that one and no other", () =>
  withWorkspace("iso-stop", async (workspace) => {
    const scripted = scriptedAdapter();
    const { db, service } = workspace.open({ adapters: [scripted.adapter], requestLimits: fast });
    const { host } = hostFor(service);
    const a = await readyChat(service, host, { title: "A" });
    const b = await readyChat(service, host, { title: "B" });
    const first = host.send({ conversationId: a.conversationId, body: "For A" });
    const second = host.send({ conversationId: b.conversationId, body: "For B" });
    await ticks();
    scripted.content("a", first.requestId);
    scripted.content("b", second.requestId);
    await ticks();
    assert.equal((await host.cancel({ requestId: first.requestId })).status, "cancelled");
    assert.deepEqual(scripted.calls.cancelled, [first.requestId]);
    assert.equal(db.get("SELECT status FROM requests WHERE id = ?", second.requestId).status, "receiving");
    scripted.complete(second.requestId);
    await host.idle();
    assert.equal(db.get("SELECT status FROM requests WHERE id = ?", second.requestId).status, "completed");
  }));

// ---- one at a time in a conversation, and never twice by itself ----------------------------
test("a conversation holds one request at a time: a second message is refused, and nothing of it is saved", () =>
  withWorkspace("busy", async (workspace) => {
    const scripted = scriptedAdapter();
    const { db, service } = workspace.open({ adapters: [scripted.adapter], requestLimits: fast });
    const { host } = hostFor(service);
    const chat = await readyChat(service, host);
    const first = host.send({ conversationId: chat.conversationId, body: "One" });
    await ticks();
    const events = service.records.eventCount();

    const again = host.send({ conversationId: chat.conversationId, body: "Two, while one is running" });
    assert.deepEqual([again.ok, again.code], [false, "busy"]);
    assert.match(again.message, /Nothing was sent\./);
    // The same message, pressed twice: one request, and the adapter has it once.
    assert.equal(host.send({ conversationId: chat.conversationId, body: "One" }).code, "busy");
    assert.equal(db.get("SELECT count(*) AS n FROM messages WHERE conversation_id = ?", chat.conversationId).n, 1, "the refused message was not saved");
    assert.equal(db.get("SELECT count(*) AS n FROM requests").n, 1);
    assert.equal(service.records.eventCount(), events, "a refusal leaves no line, because it changed nothing");
    assert.equal(scripted.calls.sent.length, 1);

    scripted.complete(first.requestId);
    await host.idle();
    assert.equal(host.send({ conversationId: chat.conversationId, body: "Two" }).ok, true);
    await ticks();
    scripted.complete();
    await host.idle();
  }));

test("a request that did not complete is made again only by the person, as a new request, and only the last one", () =>
  withWorkspace("again", async (workspace) => {
    const scripted = scriptedAdapter();
    const { db, service } = workspace.open({ adapters: [scripted.adapter], requestLimits: fast });
    const { host } = hostFor(service);
    const chat = await readyChat(service, host);
    const view = () => service.view().current.messages;

    const first = host.send({ conversationId: chat.conversationId, body: "Question" });
    await ticks();
    scripted.content("Half");
    scripted.end();
    await host.idle();
    assert.equal(db.get("SELECT status FROM requests WHERE id = ?", first.requestId).status, "unknown");

    // Left alone, nothing happens: the app does not try again by itself.
    await ticks(10);
    assert.equal(scripted.calls.sent.length, 1);
    assert.equal(view()[0].requests[0].canRetry, true);

    const second = host.again({ requestId: first.requestId });
    assert.equal(second.ok, true);
    assert.notEqual(second.requestId, first.requestId);
    await ticks();
    // The same message, not a copy of it; the cut-off reply is not handed back.
    assert.deepEqual(scripted.lastRequest().input, [{ role: "user", text: "Question" }]);
    assert.equal(db.get("SELECT count(*) AS n FROM messages WHERE conversation_id = ? AND author_kind = 'person'", chat.conversationId).n, 1);
    const row = db.get("SELECT * FROM requests WHERE id = ?", second.requestId);
    assert.deepEqual([row.retry_of, row.message_id], [first.requestId, db.get("SELECT message_id FROM requests WHERE id = ?", first.requestId).message_id]);
    assert.match(db.get("SELECT summary FROM events WHERE type = 'request.made_again'").summary, /^You asked for the last request to be made again/);

    // While it runs, and once it has completed, there is nothing to make again.
    assert.equal(host.again({ requestId: first.requestId }).code, "busy");
    scripted.content("Whole.");
    scripted.complete();
    await host.idle();
    assert.equal(host.again({ requestId: second.requestId }).code, "not_again");
    assert.equal(host.again({ requestId: first.requestId }).code, "not_again", "not the last request any more");
    assert.deepEqual(view()[0].requests.map((request) => [request.label, request.canRetry]), [["Outcome not known", false], ["Completed", false]]);
    assert.throws(() => host.again({ requestId: "req_AAAAAAAAAAAA" }), /does not exist/);
    assert.equal(scripted.calls.sent.length, 2);
  }));

// ---- the app's own budget --------------------------------------------------------------------
test("the app's own budget counts what was handed over in 24 hours, and refuses the next one whole", () =>
  withWorkspace("budget", async (workspace) => {
    let at = Date.parse("2026-11-16T08:00:00.000Z");
    const now = () => new Date((at += 1_000));
    const scripted = scriptedAdapter();
    const { db, service } = workspace.open({ now, adapters: [scripted.adapter], requestLimits: { ...fast, requestsPerDay: 2 } });
    const { host } = hostFor(service);
    const chat = await readyChat(service, host);
    const budget = () => service.view().current.send.budget;

    // One stopped before it was handed over: it does not count.
    const never = host.send({ conversationId: chat.conversationId, body: "Never sent" });
    await host.cancel({ requestId: never.requestId });
    assert.deepEqual(budget(), { used: 0, limit: 2 });

    for (const body of ["One", "Two"]) {
      host.send({ conversationId: chat.conversationId, body });
      await ticks();
      scripted.fail("x", "Failed, and still counted: it was handed over.");
      await host.idle();
    }
    assert.deepEqual(budget(), { used: 2, limit: 2 });

    const events = service.records.eventCount();
    const refused = host.send({ conversationId: chat.conversationId, body: "Three" });
    assert.deepEqual([refused.ok, refused.code], [false, "budget_exhausted"]);
    assert.match(refused.message, /own limit of 2 requests in 24 hours is used up\. Nothing was sent\. This is not a provider\u{2019}s quota\./u);
    assert.equal(db.get("SELECT count(*) AS n FROM messages WHERE body = 'Three'").n, 0);
    assert.equal(service.records.eventCount(), events);
    assert.equal(scripted.calls.sent.length, 2);
    assert.equal(host.again({ requestId: db.get("SELECT id FROM requests ORDER BY created_at DESC LIMIT 1").id }).code, "budget_exhausted", "asking again is a request like any other");

    // A day later the earlier ones no longer count.
    at += 24 * 60 * 60 * 1_000;
    assert.deepEqual(budget(), { used: 0, limit: 2 });
    assert.equal(host.send({ conversationId: chat.conversationId, body: "Three" }).ok, true);
    await ticks();
    scripted.complete();
    await host.idle();
  }));

test("no more requests run at once than the app allows; a message too long by itself is refused, and a long chat goes with a recap", () =>
  withWorkspace("bounds", async (workspace) => {
    const scripted = scriptedAdapter();
    const { db, service } = workspace.open({ adapters: [scripted.adapter], requestLimits: { ...fast, concurrent: 2, inputChars: 40 } });
    const { host } = hostFor(service);
    const chats = [];
    for (const title of ["A", "B", "C"]) chats.push(await readyChat(service, host, { title }));

    host.send({ conversationId: chats[0].conversationId, body: "One" });
    host.send({ conversationId: chats[1].conversationId, body: "Two" });
    const third = host.send({ conversationId: chats[2].conversationId, body: "Three" });
    assert.deepEqual([third.ok, third.code], [false, "too_many_running"]);
    assert.equal(db.get("SELECT count(*) AS n FROM messages WHERE conversation_id = ?", chats[2].conversationId).n, 0);
    await ticks();
    scripted.complete(scripted.calls.sent[0].request.requestId);
    scripted.complete(scripted.calls.sent[1].request.requestId);
    await host.idle();

    const long = "x".repeat(41);
    const tooLong = host.send({ conversationId: chats[2].conversationId, body: long });
    assert.deepEqual([tooLong.ok, tooLong.code], [false, "input_too_large"]);
    assert.match(tooLong.message, /Your message is 41 characters, and one request may carry 40\. Nothing was sent\./);
    assert.equal(db.get("SELECT count(*) AS n FROM messages WHERE conversation_id = ?", chats[2].conversationId).n, 0, "the message is not saved either");
    assert.equal(db.get("SELECT count(*) AS n FROM requests WHERE conversation_id = ?", chats[2].conversationId).n, 0);

    // Within the limit by itself, and over it with what came before: the
    // earlier part goes as a recap from the app's own record (H3, D185), the
    // newest messages and the new message in full.
    host.send({ conversationId: chats[2].conversationId, body: "x".repeat(30) });
    await ticks();
    scripted.content("y".repeat(5));
    scripted.complete();
    await host.idle();
    const longer = host.send({ conversationId: chats[2].conversationId, body: "z".repeat(6) });
    assert.equal(longer.ok, true);
    await ticks();
    const given = scripted.lastRequest().input;
    assert.deepEqual(given.map((turn) => turn.role), ["recap", "assistant", "user"]);
    assert.deepEqual([given[1].text, given[2].text], ["y".repeat(5), "z".repeat(6)]);
    assert.ok(given.reduce((sum, turn) => sum + turn.text.length, 0) <= 40, "what is sent fits");
    const record = JSON.parse(db.get("SELECT input_json FROM requests WHERE id = ?", longer.requestId).input_json);
    assert.equal(record.recap.ids.length, 1, "the recap names the messages it stands for");
    assert.equal(service.givenTo({ requestId: longer.requestId }).recap.messages, 1);
    host.shutdown();
  }));

test("a limit is a whole number within its range, and none can be switched off", () => {
  assert.deepEqual(resolveLimits(), DEFAULT_LIMITS);
  assert.equal(resolveLimits({ requestsPerDay: 0 }).requestsPerDay, 0, "a budget of none is a budget");
  for (const bad of [{ outputChars: 0 }, { outputChars: Infinity }, { totalMs: -1 }, { concurrent: 0 }, { idleMs: 1.5 }, { inputChars: "many" }, { stopConfirmMs: 61_000 }, { unlimited: 1 }, { requestsPerDay: null }]) {
    assert.throws(() => resolveLimits(bad), /limit/, JSON.stringify(bad));
  }
  assert.equal(Object.isFrozen(resolveLimits({ concurrent: 3 })), true);
});

// ---- where sending is not offered --------------------------------------------------------------
test("sending is offered only in a direct or group chat of the person's own whose AI is ready; elsewhere the reason is given", () =>
  withWorkspace("where", async (workspace) => {
    const scripted = scriptedAdapter();
    const { service } = workspace.open({ adapters: [scripted.adapter], requestLimits: fast });
    const { host } = hostFor(service);
    const send = () => service.view().current.send;

    // A new conversation: its assistant sits on a connection no adapter has reached.
    const { id } = service.createConversation({ title: "Not set up" });
    assert.deepEqual([send().available, /no adapter that can reach it/.test(send().reason)], [false, true]);
    const refused = host.send({ conversationId: id, body: "Hello" });
    assert.deepEqual([refused.ok, refused.code], [false, "not_available"]);
    // Saving it here still works, as it always did.
    service.addMessage({ conversationId: id, body: "Hello" });
    assert.equal(service.view().current.messages[0].tag, "SAVED HERE \u{b7} NOT SENT");

    const chat = await readyChat(service, host);
    assert.equal(send().available, true);
    // A model that the adapter does not list.
    const seat = service.view().current.rosters.direct[0];
    service.saveRoster({ conversationId: chat.conversationId, mode: "direct", participants: [{ id: seat.id, role: "assistant", connectionId: chat.connectionId, model: "a model I typed" }] });
    assert.deepEqual([send().available, send().reason], [false, "The model is not in the connection's own catalog. Choose another model for it."]);
    service.saveRoster({ conversationId: chat.conversationId, mode: "direct", participants: [{ id: seat.id, role: "assistant", connectionId: chat.connectionId, model: "test-model" }] });
    assert.equal(send().available, true);

    // Team Lead (H4): it works with the group's AIs (requests-group.test.mjs,
    // runs.test.mjs). This chat's group has nobody who can take a request.
    service.setMode({ id: chat.conversationId, mode: "orchestra" });
    assert.deepEqual([send().available, /group chat/.test(send().reason)], [false, true]);
    assert.equal(host.send({ conversationId: chat.conversationId, body: "To the lead" }).code, "not_available");
    service.setMode({ id: chat.conversationId, mode: "direct" });

    // Archived.
    service.archiveConversation({ id: chat.conversationId, archived: true });
    assert.equal(host.send({ conversationId: chat.conversationId, body: "Hello" }).code, "not_available");
    service.archiveConversation({ id: chat.conversationId, archived: false });

    // The sample workspace sends nothing, whatever its seats say.
    await service.loadSample();
    const sample = service.view().current.conversation;
    assert.equal(sample.sample, true);
    service.setMode({ id: sample.id, mode: "direct" });
    assert.deepEqual([send().available, /sample workspace sends nothing/.test(send().reason)], [false, true]);
    assert.equal(host.send({ conversationId: sample.id, body: "Hello" }).code, "not_available");

    // No text, and things that are not a conversation.
    assert.equal(host.send({ conversationId: chat.conversationId, body: "   \n " }).code, "empty");
    assert.throws(() => host.send({ conversationId: "cnv_AAAAAAAAAAAA", body: "Hello" }), /does not exist/);
    assert.throws(() => host.send({ conversationId: null, body: "Hello" }), /does not exist/);
    assert.throws(() => host.send({ conversationId: chat.conversationId, body: { text: "Hello" } }), /must be text/);
    assert.equal(scripted.calls.sent.length, 0);
  }));

test("files attached to a message are kept with it and, to an AI that takes no files, are not sent, and the record says so", () =>
  withWorkspace("files", async (workspace) => {
    const scripted = scriptedAdapter();
    const { db, service } = workspace.open({ adapters: [scripted.adapter], requestLimits: fast });
    const { host } = hostFor(service);
    const chat = await readyChat(service, host);
    await service.addFiles({ paths: [join(PACKAGE_DIR, "fixtures", "workspace-brief.md")], target: "draft", conversationId: chat.conversationId });
    assert.equal(host.send({ conversationId: chat.conversationId, body: "" }).code, "empty", "files alone are not something to send to an AI that takes none");
    assert.equal(service.view().current.draft.assets.length, 1, "and the file is still waiting with the draft");

    const { requestId } = host.send({ conversationId: chat.conversationId, body: "With a file" });
    await ticks();
    const given = scripted.lastRequest();
    assert.deepEqual(given.input, [{ role: "user", text: "With a file" }]);
    assert.equal(/workspace-brief|fixtures|[A-Za-z]:\\/.test(JSON.stringify(given)), false, "no file, no name and no path reached the adapter");
    assert.equal(JSON.parse(db.get("SELECT input_json FROM requests WHERE id = ?", requestId).input_json).filesNotSent, 1);
    assert.match(db.get("SELECT summary FROM events WHERE type = 'request.created'").summary, /1 attached file is not part of it: this AI is not given files/);
    assert.equal(service.view().current.messages[0].assets.length, 1);
    assert.equal(service.view().current.draft.assets.length, 0);
    scripted.complete();
    await host.idle();
  }));

// ---- usage that is never made up ------------------------------------------------------------------
test("a provider's usage is recorded only as a real adapter reported it; with no report, the reading has no number", () =>
  withWorkspace("usage", async (workspace) => {
    const scripted = scriptedAdapter();
    const { db, service } = workspace.open({ adapters: [scripted.adapter], requestLimits: fast });
    const { host } = hostFor(service);
    const chat = await readyChat(service, host);
    const readings = () => db.all("SELECT kind, origin, certainty, unit, value, source_label, detail_json FROM usage_observations ORDER BY rowid").map((row) => ({ ...row }));

    const reported = host.send({ conversationId: chat.conversationId, body: "One" });
    await ticks();
    scripted.say({ type: "usage", tokens: { input: 120, output: 30, cached: 100 } });
    scripted.complete();
    await host.idle();
    assert.deepEqual(readings(), [{ kind: "tokens", origin: "provider_reported", certainty: "reported", unit: "tokens", value: 150, source_label: "Reported by Scripted test adapter", detail_json: JSON.stringify({ requestId: reported.requestId, input: 120, output: 30, cached: 100 }) }]);
    assert.equal(service.view().current.usage.tokens.display, "150");
    assert.match(service.view().current.usage.tokens.caption, /reported by the provider/);

    // No report: nothing is counted, estimated or filled in.
    const silent = host.send({ conversationId: chat.conversationId, body: "Two" });
    await ticks();
    scripted.content("A long answer whose length is not turned into a number of tokens.");
    scripted.complete();
    await host.idle();
    assert.deepEqual(readings()[1], { kind: "tokens", origin: "app_measured", certainty: "unavailable", unit: "tokens", value: null, source_label: "The adapter reported no usage for this request", detail_json: JSON.stringify({ requestId: silent.requestId }) });
    assert.equal(db.get("SELECT count(*) AS n FROM usage_observations WHERE kind <> 'tokens'").n, 0, "no quota, context or credit figure exists, because none was reported");
  }));

// ---- an adapter that makes its answers up ------------------------------------------------------------
test("a simulated adapter is never live, never a provider, and everything it does says simulated", () =>
  withWorkspace("simulated", async (workspace) => {
    const scripted = scriptedAdapter({ id: "made-up", simulated: true, providers: ["simulated"], label: "Made-up answers" });
    const { db, service } = workspace.open({ adapters: [scripted.adapter], requestLimits: fast });
    const { host, events } = hostFor(service);
    const chat = await readyChat(service, host, { provider: "Simulated" });

    const { requestId } = host.send({ conversationId: chat.conversationId, body: "Hello" });
    await ticks();
    scripted.content("A made-up reply.");
    // It claims usage. It has no provider to speak for, so none is recorded as a provider's.
    scripted.say({ type: "usage", tokens: { input: 999, output: 999 } });
    scripted.complete();
    await host.idle();

    const view = service.view();
    const connection = view.connections.find((entry) => entry.id === chat.connectionId);
    assert.deepEqual([connection.status.label, connection.status.live, connection.status.ready, connection.status.simulated, connection.status.level], ["Simulated", false, true, true, "reachable"]);
    assert.match(connection.status.reason, /It is not an AI, it reaches no provider, and nothing is signed in\./);
    assert.equal(view.liveCount, 0, "it never counts as a live connection");
    assert.deepEqual([view.app.adapters, view.app.simulatedAdapters], [1, 1]);
    assert.equal(db.get("SELECT verified_at FROM connections WHERE id = ?", chat.connectionId).verified_at, null);
    const seat = view.current.rosters.direct[0];
    assert.deepEqual([seat.connected, seat.simulated, seat.canRun], [false, true, true]);
    assert.match(seat.modelNote, /Listed by the simulated adapter\. It is a name for a made-up answer, not a model of any provider\./);

    const [mine, reply] = view.current.messages;
    assert.equal(mine.tag, "GIVEN TO THE SIMULATED ADAPTER \u{b7} NOT SENT TO AN AI");
    assert.deepEqual([reply.tag, reply.authorLabel, reply.simulated], ["SIMULATED \u{b7} NOT AN AI", "Simulated adapter", true]);
    const rows = db.all("SELECT delivery, origin FROM messages WHERE conversation_id = ? ORDER BY seq", chat.conversationId).map((row) => ({ ...row }));
    assert.deepEqual(rows, [{ delivery: "local_only", origin: "local" }, { delivery: "received", origin: "local" }], "nothing is recorded as sent to, or received from, a provider");
    assert.equal(db.get("SELECT simulated FROM requests WHERE id = ?", requestId).simulated, 1);
    assert.deepEqual(view.current.send, { available: true, reason: null, simulated: true, target: "the simulated adapter", model: "test-model", budget: { used: 1, limit: 200 } });

    assert.deepEqual(db.all("SELECT origin, certainty, value, source_label FROM usage_observations").map((row) => ({ ...row })), [{ origin: "app_measured", certainty: "unavailable", value: null, source_label: "Simulated adapter: no provider, so nothing to measure" }]);
    assert.throws(() => service.recordUsage({ kind: "tokens", origin: "provider_reported", certainty: "reported", scope: "request", unit: "tokens", value: 5, sourceLabel: "x", observedAt: new Date().toISOString() }, { adapter: "made-up" }), /A simulated adapter reaches no provider/);
    assert.equal(view.current.usage.tokens.available, false);

    const lines = db.all("SELECT type, summary, data_json FROM events WHERE type LIKE 'request.%' OR type LIKE 'connection.c%' ORDER BY id");
    assert.match(lines.find((line) => line.type === "request.dispatched").summary, /given to the simulated adapter\. It is a program on this computer and not an AI: nothing left this computer\./);
    assert.match(lines.find((line) => line.type === "connection.checked").summary, /Nothing is signed in and no provider is reached/);
    assert.ok(lines.filter((line) => line.type.startsWith("request.") && line.type !== "request.created").every((line) => JSON.parse(line.data_json).simulated === true));
    assert.ok(events.every((event) => event.simulated === true));
    assert.equal(view.current.events.filter((event) => event.simulated).length >= 4, true);

    // Whether an adapter is simulated is said by the build, not by a record:
    // the same file, opened by a build whose adapter of that name is a real
    // one, does not show the connection as simulated; and one with no such
    // adapter shows it as not connected.
    db.close();
    const real = workspace.open({ adapters: [scriptedAdapter({ id: "made-up", providers: ["simulated"] }).adapter] });
    assert.equal(real.service.view().connections.find((entry) => entry.id === chat.connectionId).status.simulated, false);
    assert.equal(real.service.view().current.messages[1].tag, "SIMULATED \u{b7} NOT AN AI", "what was made up stays marked as made up");
    real.db.close();
    const none = workspace.open();
    const plain = none.service.view().connections.find((entry) => entry.id === chat.connectionId);
    assert.deepEqual([plain.status.label, plain.status.ready, plain.checkable], ["Not connected", false, false]);
    assert.equal(none.service.view().current.send.available, false);
    assert.equal(none.service.view().current.messages[1].tag, "SIMULATED \u{b7} NOT AN AI");
  }));

// ---- the words, and what an adapter may say ---------------------------------------------------------
test("a request's steps follow one another in one direction, and its words keep three things apart", () => {
  assert.equal(canMove("queued", "dispatched") && canMove("dispatched", "acknowledged") && canMove("acknowledged", "receiving") && canMove("receiving", "completed"), true);
  for (const [from, to] of [["queued", "completed"], ["queued", "unknown"], ["queued", "failed"], ["queued", "receiving"], ["completed", "failed"], ["cancelled", "completed"], ["unknown", "completed"], ["receiving", "queued"], ["dispatched", "receiving"]]) {
    assert.equal(canMove(from, to), false, `${from} -> ${to}`);
  }
  const base = { simulated: 0, received_chars: 0, stop_confirmed: null, stop_requested_at: null, detail: null, error_code: null };
  const notSent = describeRequest({ ...base, status: "interrupted", reason: "app_stopped_before_sending", dispatched_at: null });
  assert.deepEqual([notSent.sent, notSent.label], [false, "Interrupted \u{b7} not sent"]);
  assert.match(notSent.sentence, /Nothing was sent\.$/);
  const unknown = describeRequest({ ...base, status: "unknown", reason: "stream_ended", dispatched_at: "2026-11-16T10:00:00.000Z" });
  assert.deepEqual([unknown.sent, unknown.complete, unknown.label], [true, false, "Outcome not known"]);
  assert.doesNotMatch(unknown.sentence, /completed|failed|nothing was sent/i);
  const done = describeRequest({ ...base, status: "completed", dispatched_at: "2026-11-16T10:00:00.000Z", received_chars: 5 });
  assert.deepEqual([done.complete, done.label], [true, "Completed"]);
  // No state that is still running is ever worded as an end.
  for (const status of ["queued", "dispatched", "acknowledged", "receiving"]) {
    const said = describeRequest({ ...base, status, dispatched_at: status === "queued" ? null : "2026-11-16T10:00:00.000Z" });
    assert.equal(said.complete, false);
    assert.doesNotMatch(`${said.label} ${said.sentence}`, /\bcompleted\b|is complete|failed|stopped|not known/i, status);
  }
});

test("what an adapter yields is read into five known shapes, bounded, or not used", () => {
  const heard = { type: "acknowledged", providerRef: "abc", paidBy: null, plan: null, model: null };
  assert.deepEqual(readAdapterEvent({ type: "acknowledged", providerRef: "abc", extra: "dropped" }), heard);
  assert.deepEqual(readAdapterEvent({ type: "acknowledged", providerRef: { not: "text" } }), { ...heard, providerRef: null });
  // Who pays is "plan" or nothing: any other word is not taken.
  assert.deepEqual(readAdapterEvent({ type: "acknowledged", providerRef: "abc", paidBy: "plan", plan: "Claude Max", model: "claude-opus-5-5" }), { ...heard, paidBy: "plan", plan: "Claude Max", model: "claude-opus-5-5" });
  assert.deepEqual(readAdapterEvent({ type: "acknowledged", providerRef: "abc", paidBy: "free", plan: 7 }), heard);
  assert.deepEqual(readAdapterEvent({ type: "completed", text: "ignored", status: "ok" }), { type: "completed" });
  assert.deepEqual(readAdapterEvent({ type: "failed" }), { type: "failed", code: "adapter_failed", message: "The adapter reported a failure and gave no reason." });
  assert.equal(readAdapterEvent({ type: "failed", code: "x".repeat(500), message: "m".repeat(5_000) }).code.length, 80);
  assert.equal(readAdapterEvent({ type: "failed", code: "c", message: "m".repeat(5_000) }).message.length, 400);
  assert.deepEqual(readAdapterEvent({ type: "usage", tokens: { input: 5.4, output: "many", cached: -1 } }), { type: "usage", tokens: { input: 5, output: null, cached: null } });
  for (const junk of [undefined, null, "completed", 7, [], {}, { type: "content" }, { type: "content", text: "" }, { type: "usage" }, { type: "usage", tokens: { input: NaN } }, { type: "question" }, { type: "permission" }, { type: "tool_call" }]) {
    assert.equal(readAdapterEvent(junk), null, JSON.stringify(junk));
  }
});

// ---- what the app that is started with npm start contains -----------------------------------------------
// Since H1 the app that is started has Claude through the person's own
// Claude Code, and since H2 ChatGPT through their Codex and Gemini through
// their Antigravity CLI, which main.mjs gives the window. The shared list
// stays empty: an adapter is given where the app is put together, not found.
test("the app is given three adapters, real ones, and nothing it loads reaches into the tests or the demonstration", () => {
  assert.deepEqual([...ADAPTERS], []);
  const main = readFileSync(join(PACKAGE_DIR, "main.mjs"), "utf8");
  assert.match(main, /^import \{ createClaudeAdapter \} from "\.\/src\/claude\/adapter\.ts";$/m);
  assert.match(main, /^import \{ createCodexChatAdapter \} from "\.\/src\/codex\/chat\.ts";$/m);
  assert.match(main, /^import \{ createGeminiAdapter \} from "\.\/src\/gemini\/adapter\.ts";$/m);
  assert.deepEqual(main.match(/adapters: \[[^\]]*\]/g), ["adapters: [claude, chatgpt, gemini]"]);
  for (const file of [["claude", "adapter.ts"], ["codex", "chat.ts"], ["gemini", "adapter.ts"]]) assert.doesNotMatch(readFileSync(join(PACKAGE_DIR, "src", ...file), "utf8"), /simulated/, file.join("/"));
  const files = [];
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.isDirectory()) walk(join(dir, entry.name));
      else if (/\.(mjs|cjs|js|ts)$/.test(entry.name)) files.push(join(dir, entry.name));
    }
  };
  walk(join(PACKAGE_DIR, "src"));
  walk(join(PACKAGE_DIR, "renderer"));
  files.push(join(PACKAGE_DIR, "main.mjs"), join(PACKAGE_DIR, "preload.cjs"));
  assert.ok(files.length > 25);
  for (const file of files) {
    const text = readFileSync(file, "utf8");
    assert.doesNotMatch(text, /from\s+["'][^"']*\/(dev|test)\//, `${file} imports from the demonstration or the tests`);
    assert.doesNotMatch(text, /import\(\s*["'`][^"'`]*\/(dev|test)\//, file);
    // Since O2-B one file opens a port: the listener that receives the end
    // of a sign-in, on 127.0.0.1. It is held to more than the rule it is let
    // off: it only answers, on this computer, and asks nothing of anywhere.
    if (file === join(PACKAGE_DIR, "src", "auth", "loopback.mjs")) {
      assert.deepEqual(text.match(/from "node:[a-z_]+"/g), ['from "node:http"']);
      assert.match(text, /^import \{ createServer \} from "node:http";$/m, "of node:http it takes the server and nothing that asks");
      assert.match(text, /^export const LOOPBACK_HOST = "127\.0\.0\.1";$/m);
      assert.equal((text.match(/\.listen\(/g) ?? []).length, (text.match(/\.listen\(\{ host: LOOPBACK_HOST, /g) ?? []).length, "every listen names 127.0.0.1");
      assert.doesNotMatch(text, /\bfetch\s*\(|node:https|node:net|node:child_process|\bXMLHttpRequest\b|\bWebSocket\b|\brequest\s*\(|\bget\s*\(|0\.0\.0\.0|"::"/, `${file} can ask something of another address`);
      continue;
    }
    // Since D267 one more file listens: the relay, which serves the app's own
    // tools to ChatGPT and Gemini on 127.0.0.1. Held to the same: it only
    // answers, on this computer, and asks nothing of anywhere.
    if (file === join(PACKAGE_DIR, "src", "relay", "relay.mjs")) {
      assert.deepEqual(text.match(/from "node:[a-z_]+"/g), ['from "node:http"', 'from "node:crypto"']);
      assert.match(text, /^import \{ createServer \} from "node:http";$/m, "of node:http it takes the server and nothing that asks");
      assert.equal((text.match(/\.listen\(/g) ?? []).length, (text.match(/\.listen\(0, "127\.0\.0\.1", /g) ?? []).length, "every listen names 127.0.0.1");
      assert.doesNotMatch(text, /\bfetch\s*\(|node:https|node:net|node:child_process|\bXMLHttpRequest\b|\bWebSocket\b|\brequest\s*\(|0\.0\.0\.0|"::"/, `${file} can ask something of another address`);
      continue;
    }
    // Since the Codex session host one file starts a program: Codex's
    // app-server, named by the main process; and, to end it and see that it
    // and what it started have ended, two programs of the system by their full
    // paths, taskkill and PowerShell's list of processes. It is held to that:
    // spawn and nothing else of child_process, never a shell, and no network
    // module. The third place starts an installed copy's own setup (D347).
    if (file === join(PACKAGE_DIR, "src", "codex", "process.mjs")) {
      assert.deepEqual(text.match(/from "node:[a-z_]+"/g), ['from "node:child_process"', 'from "node:path"']);
      assert.match(text, /^import \{ spawn \} from "node:child_process";$/m, "of node:child_process it takes spawn and nothing that runs a shell");
      assert.equal((text.match(/\bspawn\(/g) ?? []).length, 3, "programs are started in three places: the app-server, a program of the system, and Conclavier's own setup");
      assert.equal((text.match(/shell: false/g) ?? []).length, 3, "none through a shell");
      assert.deepEqual([...new Set(text.match(/"[A-Za-z]+\.exe"/g))].sort(), ['"powershell.exe"', '"taskkill.exe"'], "the programs of the system it names, under SystemRoot");
      assert.doesNotMatch(text, /\bexec(Sync|File|FileSync)?\s*\(|\bfork\s*\(|shell:\s*true|\bfetch\s*\(|node:https?|node:net\b|\bWebSocket\b/, `${file} can do more than start those programs`);
      continue;
    }
    // Since H6 Services one file asks something of another address: the
    // person's services, through the fetch it is given, in one place, never
    // following a redirect with a key, and with no other network module.
    if (file === join(PACKAGE_DIR, "src", "services", "client.mjs")) {
      assert.equal((text.match(/\bfetch\s*\(/g) ?? []).length, 1, "one place sends");
      assert.match(text, /redirect: follow \? "follow" : "error"/, "a request with the key follows no redirect");
      assert.doesNotMatch(text, /node:https?|node:net|node:child_process|\bXMLHttpRequest\b|\bWebSocket\b/, `${file} can do more than ask a service`);
      continue;
    }
    // Since H7, seeing the running app (D285), one file reaches a program on
    // this computer: an Electron app's debugging port, on 127.0.0.1 only, at
    // the port the app printed. One address it asks, and a WebSocket only to
    // an address on 127.0.0.1 that it names; no network module, no name.
    if (file === join(PACKAGE_DIR, "src", "apps", "port.mjs")) {
      assert.equal(text.match(/from "node:[a-z_]+"/g), null, "no module of node at all");
      assert.deepEqual(text.match(/`[a-z]+:\/\/[^`]*`/g), ["`http://127.0.0.1:${port}/json/list`"], "one address, on 127.0.0.1");
      assert.equal((text.match(/\bfetchImpl\(/g) ?? []).length, 1, "asked in one place");
      assert.equal((text.match(/new Socket\(/g) ?? []).length, 1, "one WebSocket");
      assert.match(text, /webSocketDebuggerUrl === "string" && \/\^ws:\\\/\\\/127\\\.0\\\.0\\\.1:\\d\+\\\/\/\.test\(one\.webSocketDebuggerUrl\)/, "only to an address on 127.0.0.1");
      assert.doesNotMatch(text, /node:https?|node:net|node:child_process|\bXMLHttpRequest\b|localhost|0\.0\.0\.0|"::"/, `${file} can reach another address`);
      continue;
    }
    assert.doesNotMatch(text, /\bfetch\s*\(|node:https?|node:net|node:child_process|\bXMLHttpRequest\b|\bWebSocket\b/, `${file} can reach a network or start a program`);
  }
  // Nothing else in the app opens a system browser than the one place that is
  // given an address built from an adapter's own contract.
  const openers = files.filter((file) => /\bopenExternal\s*\(/.test(readFileSync(file, "utf8")));
  assert.deepEqual(openers, [join(PACKAGE_DIR, "src", "shell", "window.mjs")]);
});

test("a workspace made before requests existed is brought up with a copy made first, and holds none", () =>
  withWorkspace("upgrade", (workspace) => {
    const old = workspace.open({ migrations: MIGRATIONS.slice(0, 1) });
    const { id } = old.service.createProject({ name: "From before" });
    old.service.addMessage({ conversationId: old.service.createConversation({ projectId: id }).id, body: "An old message" });
    const events = old.service.records.eventCount();
    assert.equal(old.db.version, 1);
    old.db.close();

    const { db, service } = workspace.open();
    // Brought up through every later step, with one copy made before the first of them.
    assert.deepEqual([db.version, db.migratedFrom], [LATEST_VERSION, 1]);
    assert.match(db.backupFile, /workspace-before-step-2-/);
    assert.equal(service.view().projects[0].name, "From before");
    assert.equal(service.records.eventCount(), events);
    assert.equal(db.get("SELECT count(*) AS n FROM requests").n, 0);
    assert.equal(db.get("SELECT count(*) AS n FROM coding_sessions").n, 0);
    const message = service.view().current.messages[0];
    assert.deepEqual([message.body, message.tag, message.requests, message.reply], ["An old message", "SAVED HERE \u{b7} NOT SENT", [], null]);
  }));
