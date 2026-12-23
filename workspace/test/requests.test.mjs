// One request to an adapter, from being made to the one way it ends.
//
// The adapter here is the scripted one of the tests: it yields what a test
// tells it to, when the test tells it to. No provider is involved, and none
// could be: this build has no adapter for one.

import assert from "node:assert/strict";
import test from "node:test";
import { withWorkspace } from "./support/helpers.mjs";
import { fakeTimers, hostFor, readyChat, scriptedAdapter, ticks } from "./support/scripted-adapter.mjs";

const fast = { flushMs: 0, checkpointMs: 0 };

async function setup(workspace, { adapterOptions = {}, limits = {}, timers = undefined } = {}) {
  const scripted = scriptedAdapter(adapterOptions);
  const { db, service } = workspace.open({ adapters: [scripted.adapter], requestLimits: { ...fast, ...limits } });
  const { host, events, phases } = hostFor(service, { timers });
  const chat = await readyChat(service, host);
  const request = (id) => db.get("SELECT * FROM requests WHERE id = ?", id);
  const messages = () => db.all("SELECT * FROM messages WHERE conversation_id = ? ORDER BY seq", chat.conversationId);
  const ledger = () => db.all("SELECT type, summary, data_json FROM events WHERE conversation_id = ? ORDER BY id", chat.conversationId);
  return { scripted, db, service, host, events, phases, request, messages, ledger, ...chat };
}

test("a connection climbs only as far as its adapter took it, and its models are the adapter's own list", () =>
  withWorkspace("req-ladder", async (workspace) => {
    const scripted = scriptedAdapter();
    const { service } = workspace.open({ adapters: [scripted.adapter] });
    const { host } = hostFor(service);
    const { id } = service.saveConnection({ label: "Mine", provider: "Test provider", route: "local_runtime" });
    const before = service.view().connections.find((connection) => connection.id === id);
    assert.deepEqual([before.status.level, before.status.ready, before.status.live, before.checkable], ["configured", false, false, true]);

    const checked = await host.checkConnection({ id });
    assert.equal(checked.ok, true);
    assert.deepEqual(checked.models, ["test-model", "plain-model"]);
    const after = service.view().connections.find((connection) => connection.id === id);
    // Reached, and so ready for a first request; not live until one completes.
    assert.deepEqual([after.status.level, after.status.ready, after.status.live, after.status.label], ["reachable", true, false, "Reachable"]);
    assert.deepEqual(after.models.map((model) => [model.model, model.verified, model.efforts]), [["test-model", true, ["low", "high"]], ["plain-model", true, null]]);
    assert.equal(service.view().liveCount, 0);

    // A connection no adapter of the build serves is not checked at all.
    const other = service.view().connections.find((connection) => connection.provider === "OpenAI");
    assert.equal(other.checkable, false);
    const refused = await host.checkConnection({ id: other.id });
    assert.deepEqual([refused.ok, refused.code], [false, "no_adapter"]);
    assert.equal(scripted.calls.check, 1);
    assert.equal(service.view().connections.find((connection) => connection.id === other.id).status.label, "Not connected");
  }));

test("a check that does not reach, or that throws, or that never answers leaves the connection not ready, with the reason", () =>
  withWorkspace("req-ladder-fail", async (workspace) => {
    const timers = fakeTimers();
    const scripted = scriptedAdapter();
    const { service } = workspace.open({ adapters: [scripted.adapter] });
    const { host } = hostFor(service, { timers });
    const { id } = service.saveConnection({ label: "Mine", provider: "Test provider", route: "local_runtime" });
    const status = () => service.view().connections.find((connection) => connection.id === id).status;

    // Found and signed in, and not reachable. A later step never counts without the one before.
    scripted.options.check = { discovered: true, authenticated: false, reachable: true };
    assert.equal((await host.checkConnection({ id })).code, "not_reachable");
    assert.deepEqual([status().level, status().ready, status().label], ["discovered", false, "Error"]);

    scripted.options.check = () => {
      throw new Error("no such program");
    };
    assert.equal((await host.checkConnection({ id })).code, "not_reachable");
    assert.match(status().reason, /check failed: no such program/);
    assert.equal(status().ready, false);

    scripted.options.check = () => new Promise(() => {});
    const waiting = host.checkConnection({ id });
    await timers.advance(host.limits.acknowledgeMs + 1);
    assert.equal((await waiting).code, "not_reachable");
    assert.match(status().reason, /did not answer in time/);

    // Reached again, it is ready again, and the old error is gone.
    scripted.options.check = { discovered: true, authenticated: true, reachable: true };
    assert.equal((await host.checkConnection({ id })).ok, true);
    assert.deepEqual([status().level, status().ready, status().label], ["reachable", true, "Reachable"]);
  }));

test("a request goes through each step once, in order, and each is on record before it is told", () =>
  withWorkspace("req-happy", async (workspace) => {
    const t = await setup(workspace);
    const sent = t.host.send({ conversationId: t.conversationId, body: "What is on record?" });
    assert.equal(sent.ok, true);
    const id = sent.requestId;

    // Made, and not yet given to the adapter.
    assert.deepEqual(t.phases(id), ["queued"]);
    assert.deepEqual([t.request(id).status, t.request(id).dispatched_at], ["queued", null]);
    assert.equal(t.scripted.calls.sent.length, 0);
    assert.equal(t.messages()[0].delivery, "local_only", "the message is saved, and not yet sent");

    await ticks();
    assert.deepEqual(t.phases(id), ["queued", "dispatched"]);
    assert.equal(t.request(id).status, "dispatched");
    assert.equal(t.scripted.calls.sent.length, 1);
    assert.equal(t.messages()[0].delivery, "sent");

    t.scripted.acknowledge();
    await ticks();
    assert.deepEqual([t.request(id).status, t.request(id).provider_ref], ["acknowledged", "ref-1"]);

    t.scripted.content("It is ");
    await ticks();
    assert.equal(t.request(id).status, "receiving");
    assert.equal(t.request(id).partial_text, "It is ");
    assert.equal(t.messages().length, 1, "what is arriving is not yet a message");
    assert.equal(t.service.view().current.openRequest.id, id);

    t.scripted.content("on record.");
    t.scripted.complete();
    await t.host.idle();

    assert.deepEqual(t.phases(id), ["queued", "dispatched", "acknowledged", "receiving", "receiving", "completed"]);
    assert.deepEqual(t.events.filter((event) => event.requestId === id).map((event) => event.n), [1, 2, 3, 4, 5, 6], "numbered from one with no gaps");
    assert.deepEqual(t.events.filter((event) => event.phase === "receiving").map((event) => [event.offset, event.text]), [[0, "It is "], [6, "on record."]]);
    const final = t.events.at(-1);
    assert.deepEqual([final.final, final.saved, final.label], [true, true, "Completed"]);

    const row = t.request(id);
    assert.deepEqual([row.status, row.received_chars, row.partial_text, row.stop_confirmed, row.reason], ["completed", 16, null, null, null]);
    assert.ok(row.created_at < row.dispatched_at && row.dispatched_at < row.acknowledged_at && row.acknowledged_at < row.first_content_at && row.first_content_at < row.ended_at);
    const [mine, reply] = t.messages();
    assert.deepEqual([reply.id, reply.body, reply.author_kind, reply.delivery, reply.origin, reply.model_label], [row.reply_message_id, "It is on record.", "participant", "received", "provider", "test-model"]);
    assert.equal(mine.body, "What is on record?");

    assert.deepEqual(
      t.ledger().map((line) => line.type).filter((type) => type.startsWith("request.") || type === "message.added"),
      ["message.added", "request.created", "request.dispatched", "request.acknowledged", "request.receiving", "request.ended"],
    );
    assert.match(t.ledger().at(-1).summary, /^The request ended: completed\./);

    // What the adapter was given: what the main process worked out, and no more.
    const given = t.scripted.lastRequest();
    assert.deepEqual(Object.keys(given).sort(), ["connection", "effort", "input", "instructions", "limits", "model", "requestId"]);
    assert.deepEqual([given.requestId, given.model, given.effort, given.input], [id, "test-model", null, [{ role: "user", text: "What is on record?" }]]);
    assert.equal(Object.isFrozen(given) && Object.isFrozen(given.input), true);

    // The first completed request is what makes the connection verified.
    const connection = t.service.view().connections.find((entry) => entry.id === t.connectionId);
    assert.deepEqual([connection.status.level, connection.status.live], ["verified", true]);
    assert.equal(t.service.view().current.openRequest, null);
  }));

test("the page is shown what was asked and what was answered, each with what is known of its request", () =>
  withWorkspace("req-view", async (workspace) => {
    const t = await setup(workspace);
    const { requestId } = t.host.send({ conversationId: t.conversationId, body: "Hello" });
    await ticks();
    t.scripted.content("Hi.");
    t.scripted.complete();
    await t.host.idle();
    const [mine, reply] = t.service.view().current.messages;
    assert.deepEqual([mine.tag, mine.requests.length, mine.requests[0].id, mine.requests[0].label, mine.requests[0].canRetry], ["SENT", 1, requestId, "Completed", false]);
    assert.deepEqual([reply.tag, reply.reply.id, reply.reply.complete, reply.simulated, reply.authorLabel], [null, requestId, true, false, "Assistant"]);
    assert.deepEqual(t.service.view().current.send, { available: true, reason: null, simulated: false, target: "Test connection", model: "test-model", budget: { used: 1, limit: 200 } });
  }));

test("a later request carries the conversation so far, and leaves out a reply that did not complete", () =>
  withWorkspace("req-history", async (workspace) => {
    const t = await setup(workspace);
    t.host.send({ conversationId: t.conversationId, body: "First" });
    await ticks();
    t.scripted.content("Answer one.");
    t.scripted.complete();
    await t.host.idle();

    t.host.send({ conversationId: t.conversationId, body: "Second" });
    await ticks();
    t.scripted.content("Half an ans");
    t.scripted.fail("upstream", "It broke.");
    await t.host.idle();

    const third = t.host.send({ conversationId: t.conversationId, body: "Third" });
    await ticks();
    assert.deepEqual(t.scripted.lastRequest().input, [
      { role: "user", text: "First" },
      { role: "assistant", text: "Answer one." },
      { role: "user", text: "Second" },
      { role: "user", text: "Third" },
    ]);
    const input = JSON.parse(t.request(third.requestId).input_json);
    assert.deepEqual([input.messages.length, input.omitted.length, input.omitted[0].why], [4, 1, "incomplete"]);
    assert.match(t.ledger().find((line) => line.type === "request.created" && JSON.parse(line.data_json).requestId === third.requestId).summary, /1 earlier message was left out because it is not a complete turn/);
    t.scripted.complete();
    await t.host.idle();
  }));

test("an effort is given to the adapter only where the model's own catalog lists it", () =>
  withWorkspace("req-effort", async (workspace) => {
    const scripted = scriptedAdapter();
    const { db, service } = workspace.open({ adapters: [scripted.adapter], requestLimits: fast });
    const { host } = hostFor(service);
    const listed = await readyChat(service, host, { model: "test-model", effort: "high", title: "Listed" });
    const unlisted = await readyChat(service, host, { model: "test-model", effort: "extra-high", title: "Not listed" });
    const none = await readyChat(service, host, { model: "plain-model", effort: "high", title: "No efforts" });

    const applied = [];
    for (const chat of [listed, unlisted, none]) {
      const { requestId } = host.send({ conversationId: chat.conversationId, body: "Go" });
      await ticks();
      applied.push([scripted.lastRequest().effort, { ...db.get("SELECT effort_requested, effort_applied FROM requests WHERE id = ?", requestId) }]);
      scripted.complete();
      await host.idle();
    }
    assert.deepEqual(applied[0], ["high", { effort_requested: "high", effort_applied: "high" }]);
    assert.deepEqual(applied[1], [null, { effort_requested: "extra-high", effort_applied: null }], "asked for, not listed, not applied");
    assert.deepEqual(applied[2], [null, { effort_requested: "high", effort_applied: null }], "the model lists no efforts at all");
  }));

test("an adapter that says it failed ends the request as failed, with what had arrived kept as incomplete", () =>
  withWorkspace("req-failed", async (workspace) => {
    const t = await setup(workspace);
    const { requestId } = t.host.send({ conversationId: t.conversationId, body: "Go" });
    await ticks();
    t.scripted.acknowledge();
    t.scripted.content("Part of an ans");
    t.scripted.fail("overloaded", "The provider was overloaded.");
    await t.host.idle();

    const row = t.request(requestId);
    assert.deepEqual([row.status, row.reason, row.error_code, row.detail, row.received_chars], ["failed", "adapter_failed", "overloaded", "The provider was overloaded.", 14]);
    const reply = t.messages().at(-1);
    assert.deepEqual([reply.body, JSON.parse(reply.meta_json).complete], ["Part of an ans", false]);
    const shown = t.service.view().current.messages;
    assert.equal(shown[1].tag, "INCOMPLETE");
    assert.deepEqual([shown[0].requests[0].label, shown[0].requests[0].canRetry], ["Failed", true]);
    assert.match(shown[0].requests[0].sentence, /The provider was overloaded\. \(overloaded\) What had arrived is kept, and is marked as incomplete\./);
    // A failed request does not make a connection verified.
    assert.equal(t.service.view().connections.find((entry) => entry.id === t.connectionId).status.level, "reachable");
  }));

test("a failure before anything arrived leaves no reply, and says that nothing had arrived", () =>
  withWorkspace("req-failed-empty", async (workspace) => {
    const t = await setup(workspace);
    const { requestId } = t.host.send({ conversationId: t.conversationId, body: "Go" });
    await ticks();
    t.scripted.fail("denied", "Not allowed.");
    await t.host.idle();
    assert.deepEqual([t.request(requestId).status, t.request(requestId).reply_message_id, t.request(requestId).acknowledged_at], ["failed", null, null]);
    assert.equal(t.messages().length, 1);
    assert.match(t.service.view().current.messages[0].requests[0].sentence, /Nothing had arrived\./);
  }));

test("a stream that just ends, or breaks with an error, is not known to have completed or failed", () =>
  withWorkspace("req-unknown", async (workspace) => {
    const t = await setup(workspace);
    const first = t.host.send({ conversationId: t.conversationId, body: "One" });
    await ticks();
    t.scripted.content("Some of it");
    t.scripted.end();
    await t.host.idle();
    const ended = t.request(first.requestId);
    assert.deepEqual([ended.status, ended.reason, ended.received_chars], ["unknown", "stream_ended", 10]);
    assert.match(t.service.view().current.messages[0].requests[0].sentence, /how it ended is not known.*without saying whether the response was complete.*It was not sent again\./);

    const second = t.host.send({ conversationId: t.conversationId, body: "Two" });
    await ticks();
    t.scripted.breakOff(new Error("socket hang up"));
    await t.host.idle();
    const broke = t.request(second.requestId);
    assert.deepEqual([broke.status, broke.reason], ["unknown", "adapter_error"]);
    assert.match(broke.detail, /socket hang up/);

    // Neither was sent again by the app: the adapter was given two requests, and two only.
    await ticks(5);
    assert.equal(t.scripted.calls.sent.length, 2);
    assert.equal(t.scripted.calls.cancelled.length, 0);
  }));

test("an adapter whose send throws at once leaves a request that was handed over with an outcome not known", () =>
  withWorkspace("req-send-throws", async (workspace) => {
    const t = await setup(workspace, { adapterOptions: { sendThrows: new Error("cannot start") } });
    const { requestId } = t.host.send({ conversationId: t.conversationId, body: "Go" });
    await t.host.idle();
    assert.deepEqual([t.request(requestId).status, t.request(requestId).reason], ["unknown", "adapter_error"]);
    assert.notEqual(t.request(requestId).dispatched_at, null);
  }));

test("what an adapter yields that is not one of the five things it may say is not used", () =>
  withWorkspace("req-garbage", async (workspace) => {
    const t = await setup(workspace);
    const { requestId } = t.host.send({ conversationId: t.conversationId, body: "Go" });
    await ticks();
    for (const junk of [null, "completed", 42, { type: "done" }, { type: "content", text: 7 }, { type: "content", text: "" }, { type: "usage", tokens: { input: -4 } }, { type: "result", text: "<script>" }, { completed: true }]) t.scripted.say(junk);
    await ticks();
    assert.equal(t.request(requestId).status, "dispatched", "none of it moved the request");
    t.scripted.content("Real.");
    t.scripted.complete();
    await t.host.idle();
    assert.deepEqual([t.request(requestId).status, t.messages().at(-1).body], ["completed", "Real."]);
  }));

test("what arrives after a request has ended changes nothing", () =>
  withWorkspace("req-after-end", async (workspace) => {
    const t = await setup(workspace);
    const { requestId } = t.host.send({ conversationId: t.conversationId, body: "Go" });
    await ticks();
    t.scripted.content("Whole.");
    t.scripted.complete();
    // A second completion, more content, and a failure, all too late.
    t.scripted.complete();
    t.scripted.content(" And more.");
    t.scripted.fail("late", "Too late.");
    await t.host.idle();
    await ticks(5);
    assert.deepEqual([t.request(requestId).status, t.messages().at(-1).body], ["completed", "Whole."]);
    assert.equal(t.phases(requestId).filter((phase) => phase === "completed").length, 1);
    assert.equal(t.scripted.streamOf(requestId).nextCalls, 2, "the host stopped asking the adapter once it had the end");
  }));

test("the file itself guards a request: one open per conversation, an end that is final, and none deleted", () =>
  withWorkspace("req-guards", async (workspace) => {
    const t = await setup(workspace);
    const { requestId } = t.host.send({ conversationId: t.conversationId, body: "Go" });
    await ticks();
    const copy = { ...t.request(requestId), id: "req_AAAAAAAAAAAA" };
    const columns = Object.keys(copy);
    assert.throws(() => t.db.run(`INSERT INTO requests (${columns.join(", ")}) VALUES (${columns.map(() => "?").join(", ")})`, ...columns.map((name) => copy[name])), /UNIQUE/, "a second open request in the conversation");
    assert.throws(() => t.db.run("UPDATE requests SET status = 'completed', ended_at = ? WHERE id = ?", new Date().toISOString(), requestId), /CHECK/, "completed without its reply");
    assert.throws(() => t.db.run("UPDATE requests SET status = 'unknown', ended_at = ?, dispatched_at = NULL WHERE id = ?", new Date().toISOString(), requestId), /CHECK/, "not known, of something never handed over");
    assert.throws(() => t.db.run("UPDATE requests SET status = 'queued' WHERE id = ?", requestId), /CHECK/, "waiting, of something handed over");
    assert.throws(() => t.db.run("UPDATE requests SET status = 'receiving' WHERE id = ?", requestId), /CHECK/, "receiving, with no acknowledgment");
    assert.throws(() => t.db.run("UPDATE requests SET status = 'completed' WHERE id = ?", requestId), /CHECK/, "ended, with no time of ending");
    assert.throws(() => t.db.run("UPDATE requests SET status = 'sent' WHERE id = ?", requestId), /CHECK/);

    t.scripted.complete();
    await t.host.idle();
    assert.throws(() => t.db.run("UPDATE requests SET status = 'failed' WHERE id = ?", requestId), /a request that has ended is not changed/);
    assert.throws(() => t.db.run("UPDATE requests SET reason = 'rewritten' WHERE id = ?", requestId), /a request that has ended is not changed/);
    assert.throws(() => t.db.run("DELETE FROM requests WHERE id = ?", requestId), /never deleted/);
    assert.throws(() => t.service.requests.finish(requestId, { status: "failed" }), /cannot go from completed to failed/);
    assert.equal(t.request(requestId).status, "completed");
  }));
