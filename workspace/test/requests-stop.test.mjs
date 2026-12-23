// Stopping a request, and every way a stop can race with something else:
// the person's stop, the app's own limits, the app closing, and a program
// that died and was started again.
//
// The adapter is the scripted one of the tests. Time is moved by hand.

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
  const messages = (conversationId = chat.conversationId) => db.all("SELECT * FROM messages WHERE conversation_id = ? ORDER BY seq", conversationId);
  const ledger = () => db.all("SELECT type, summary FROM events WHERE conversation_id = ? ORDER BY id", chat.conversationId);
  const said = (id) => service.view().current.messages.flatMap((message) => message.requests).find((entry) => entry.id === id);
  return { scripted, db, service, host, events, phases, request, messages, ledger, said, ...chat };
}

// ---- the person's stop ------------------------------------------------------------------
test("stopped while content is arriving: it ends as stopped by the person, what arrived is kept, and the adapter confirmed", () =>
  withWorkspace("stop-stream", async (workspace) => {
    const t = await setup(workspace);
    const { requestId } = t.host.send({ conversationId: t.conversationId, body: "Go" });
    await ticks();
    t.scripted.acknowledge();
    t.scripted.content("The first half");
    await ticks();
    const stopping = t.host.cancel({ requestId });
    // What comes after the stop is dropped, a completion included.
    t.scripted.content(" and the rest.");
    t.scripted.complete();
    const result = await stopping;

    assert.deepEqual([result.ok, result.status, result.stopConfirmed, result.saved, result.stoppedByYou], [true, "cancelled", true, true, true]);
    const row = t.request(requestId);
    assert.deepEqual([row.status, row.reason, row.stop_confirmed, row.received_chars], ["cancelled", "stopped_by_person", 1, 14]);
    assert.notEqual(row.stop_requested_at, null);
    assert.equal(t.messages().at(-1).body, "The first half", "nothing that came after the stop was kept");
    assert.deepEqual(t.scripted.calls.cancelled, [requestId]);
    assert.equal(t.scripted.calls.sent[0].signal.aborted, true);
    assert.equal(t.scripted.streamOf(requestId).returned, true);
    assert.equal(t.service.view().current.messages.at(-1).tag, "INCOMPLETE");
    assert.equal(t.said(requestId).label, "Stopped by you");
    assert.match(t.said(requestId).sentence, /The adapter confirmed that it stopped\. What had arrived is kept, and is marked as incomplete\./);
    assert.deepEqual(t.ledger().map((line) => line.type).slice(-2), ["request.stop_requested", "request.ended"]);
    // The page was told of the stop before the end.
    const told = t.events.filter((event) => event.requestId === requestId);
    assert.equal(told.at(-2).stopRequested, true);
    assert.equal(told.at(-1).phase, "cancelled");
  }));

test("stopped before the adapter was given anything: nothing was sent, and it says so", () =>
  withWorkspace("stop-early", async (workspace) => {
    const t = await setup(workspace);
    const { requestId } = t.host.send({ conversationId: t.conversationId, body: "Go" });
    // In the same breath as making it: the adapter has not been given it yet.
    const result = await t.host.cancel({ requestId });
    assert.deepEqual([result.status, result.sent, result.stopConfirmed], ["cancelled", false, null]);
    const row = t.request(requestId);
    assert.deepEqual([row.status, row.dispatched_at, row.stop_confirmed], ["cancelled", null, null]);
    assert.equal(t.scripted.calls.sent.length, 0, "the adapter never saw it");
    assert.equal(t.scripted.calls.cancelled.length, 0);
    assert.equal(t.messages()[0].delivery, "local_only");
    assert.equal(t.service.view().current.messages[0].tag, "SAVED HERE \u{b7} NOT SENT");
    assert.equal(t.said(requestId).label, "Stopped by you \u{b7} not sent");
    assert.match(t.said(requestId).sentence, /Nothing was sent\./);
    // Nothing was handed over, so no usage is recorded for it.
    assert.equal(t.db.get("SELECT count(*) AS n FROM usage_observations").n, 0);
  }));

test("a response the adapter had already said was complete stands, whichever came first; anything else after a stop is dropped", () =>
  withWorkspace("stop-race", async (workspace) => {
    const t = await setup(workspace);

    // The completion first, then the stop, with nothing in between.
    const first = t.host.send({ conversationId: t.conversationId, body: "One" });
    await ticks();
    t.scripted.content("Whole answer.");
    await ticks();
    t.scripted.complete();
    const late = await t.host.cancel({ requestId: first.requestId });
    assert.deepEqual([late.ok, late.status, late.stoppedByYou], [true, "completed", false], "the response was complete, and is said to be");
    assert.deepEqual([t.request(first.requestId).status, t.messages().at(-1).body], ["completed", "Whole answer."]);

    assert.equal(t.service.view().current.messages.at(-1).tag, null);
    assert.deepEqual(t.ledger().map((line) => line.type).slice(-2), ["request.stop_requested", "request.ended"], "that a stop was asked for is on record all the same");
    assert.equal(t.scripted.calls.cancelled.length, 0, "there was nothing left to stop");

    // The stop first, and the very next thing the adapter says is that the
    // response is complete: everything before it had arrived, so it is whole.
    const second = t.host.send({ conversationId: t.conversationId, body: "Two" });
    await ticks();
    t.scripted.content("Also whole.");
    await ticks();
    const stopping = t.host.cancel({ requestId: second.requestId });
    t.scripted.complete();
    assert.equal((await stopping).status, "completed");
    assert.deepEqual([t.request(second.requestId).status, t.messages().at(-1).body], ["completed", "Also whole."]);

    // The stop first, then more content, then the completion: the content
    // came after the stop and is dropped, so what is kept is not whole, and
    // the completion that followed it does not make it so.
    const third = t.host.send({ conversationId: t.conversationId, body: "Three" });
    await ticks();
    t.scripted.content("Not whole");
    await ticks();
    const cutting = t.host.cancel({ requestId: third.requestId });
    t.scripted.content(", because this part is dropped.");
    t.scripted.complete();
    assert.equal((await cutting).status, "cancelled");
    assert.deepEqual([t.request(third.requestId).status, t.messages().at(-1).body], ["cancelled", "Not whole"]);
    assert.equal(t.service.view().current.messages.at(-1).tag, "INCOMPLETE");
  }));

test("stopping twice, or stopping what has ended, changes nothing and says so", () =>
  withWorkspace("stop-twice", async (workspace) => {
    const t = await setup(workspace);
    const { requestId } = t.host.send({ conversationId: t.conversationId, body: "Go" });
    await ticks();
    t.scripted.content("Some");
    await ticks();
    const [one, two] = await Promise.all([t.host.cancel({ requestId }), t.host.cancel({ requestId })]);
    assert.deepEqual([one.status, two.status], ["cancelled", "cancelled"]);
    assert.deepEqual(t.scripted.calls.cancelled, [requestId], "the adapter was asked to stop once");
    assert.equal(t.ledger().filter((line) => line.type === "request.stop_requested").length, 1);
    assert.equal(t.ledger().filter((line) => line.type === "request.ended").length, 1);

    const after = await t.host.cancel({ requestId });
    assert.deepEqual([after.ok, after.code, after.status], [false, "already_ended", "cancelled"]);
    assert.match(after.message, /had already ended \(stopped by you\)\. Stopping it changed nothing\./);
    await assert.rejects(() => t.host.cancel({ requestId: "req_AAAAAAAAAAAA" }), /does not exist/);
    await assert.rejects(() => t.host.cancel({ requestId: "'; DROP TABLE requests; --" }), /does not exist/);
  }));

test("an adapter that never confirms a stop: the request still ends, in bounded time, and says the stop was not confirmed", () =>
  withWorkspace("stop-unconfirmed", async (workspace) => {
    const timers = fakeTimers();
    const t = await setup(workspace, { adapterOptions: { confirmsStop: false }, timers });
    const { requestId } = t.host.send({ conversationId: t.conversationId, body: "Go" });
    await ticks();
    t.scripted.content("Half");
    await ticks();
    let done = null;
    t.host.cancel({ requestId }).then((result) => (done = result));
    await ticks();
    assert.equal(done, null, "it waits for the adapter");
    await timers.advance(t.host.limits.stopConfirmMs - 1);
    assert.equal(done, null);
    await timers.advance(2);
    assert.deepEqual([done.status, done.stopConfirmed], ["cancelled", false]);
    assert.deepEqual([t.request(requestId).status, t.request(requestId).stop_confirmed], ["cancelled", 0]);
    assert.match(t.said(requestId).sentence, /The adapter did not confirm that it stopped, so whether it went on is not known\./);
    // The conversation is free again: the request is not left hanging on the adapter.
    assert.equal(t.service.view().current.openRequest, null);
    assert.equal(t.host.send({ conversationId: t.conversationId, body: "Next" }).ok, true);
    t.host.shutdown();
  }));

test("an answer that ended closes its adapter's stream, so that its program is let go, and one that never closes delays nothing (D362)", () =>
  withWorkspace("stream-closed", async (workspace) => {
    const timers = fakeTimers();
    const t = await setup(workspace, { adapterOptions: { confirmsStop: false }, timers });
    for (const [body, end] of [["One", () => t.scripted.complete()], ["Two", () => t.scripted.fail("adapter", "It could not.")]]) {
      const { requestId } = t.host.send({ conversationId: t.conversationId, body });
      await ticks();
      t.scripted.content("Whole");
      end();
      await ticks(6);
      const row = t.request(requestId);
      assert.deepEqual([row.status, row.stop_confirmed], [body === "One" ? "completed" : "failed", null], "its end is what the adapter said");
      assert.equal(t.scripted.streamOf(requestId).returned, true);
      assert.deepEqual(t.scripted.calls.cancelled, [], "closing is not a stop");
      assert.equal(t.host.running(), 0);
    }
    // The time it was given to close runs out, and nothing on record changes.
    await timers.advance(t.host.limits.stopConfirmMs + 1);
    assert.equal(timers.pending(), 0);
    assert.equal(t.db.get("SELECT status FROM requests ORDER BY rowid LIMIT 1").status, "completed");
  }));

// ---- the app's own limits -------------------------------------------------------------------
test("each limit of time stops the request by the app, and is told apart from the others", () =>
  withWorkspace("limits-time", async (workspace) => {
    const timers = fakeTimers();
    const t = await setup(workspace, { timers, limits: { acknowledgeMs: 1_000, idleMs: 5_000, totalMs: 20_000 } });

    // The adapter never says it has the request.
    const silent = t.host.send({ conversationId: t.conversationId, body: "One" });
    await ticks();
    await timers.advance(999);
    assert.equal(t.request(silent.requestId).status, "dispatched");
    await timers.advance(2);
    await t.host.idle();
    assert.deepEqual([t.request(silent.requestId).status, t.request(silent.requestId).reason, t.request(silent.requestId).stop_confirmed], ["interrupted", "acknowledge_timeout", 1]);
    assert.equal(t.request(silent.requestId).stop_requested_at, null, "it was the app that stopped it, not the person");
    assert.match(t.said(silent.requestId).sentence, /did not say it had the request within this app\u{2019}s time limit/u);

    // It acknowledges, sends some, and falls silent.
    const stalled = t.host.send({ conversationId: t.conversationId, body: "Two" });
    await ticks();
    t.scripted.acknowledge();
    t.scripted.content("Started");
    await ticks();
    await timers.advance(4_999);
    assert.equal(t.request(stalled.requestId).status, "receiving");
    t.scripted.content(" and more");
    await ticks();
    await timers.advance(4_999);
    assert.equal(t.request(stalled.requestId).status, "receiving", "hearing from the adapter starts the wait again");
    await timers.advance(2);
    await t.host.idle();
    assert.deepEqual([t.request(stalled.requestId).status, t.request(stalled.requestId).reason], ["interrupted", "idle_timeout"]);
    assert.equal(t.messages().at(-1).body, "Started and more");

    // It keeps talking past the time one request may take.
    const endless = t.host.send({ conversationId: t.conversationId, body: "Three" });
    await ticks();
    for (let step = 0; step < 5; step += 1) {
      t.scripted.content("x");
      await ticks();
      await timers.advance(4_500);
    }
    await t.host.idle();
    assert.deepEqual([t.request(endless.requestId).status, t.request(endless.requestId).reason], ["interrupted", "total_timeout"]);
    assert.equal(t.said(endless.requestId).label, "Interrupted");
    assert.equal(timers.pending(), 0, "no timer of an ended request is left");
  }));

test("while a card waits for the person, what the AI still says does not start the limit on silence; it starts when the card is answered (D362)", () =>
  withWorkspace("limits-card", async (workspace) => {
    const timers = fakeTimers();
    const t = await setup(workspace, { timers, limits: { idleMs: 5_000, totalMs: 1_000_000 } });
    let answerCard;
    t.service.requests.useChatWork(() => ({ folder: workspace.dir, tools: { files: true } }));
    t.host.useChatTools(() => ({ permit: () => new Promise((resolve) => (answerCard = resolve)), used() {} }));
    const { requestId } = t.host.send({ conversationId: t.conversationId, body: "One" });
    await ticks();
    t.scripted.acknowledge();
    const asked = t.scripted.calls.sent.at(-1).work.permit({ kind: "file", label: "x" });
    await ticks();
    t.scripted.content("While you look");
    await ticks();
    await timers.advance(60_000);
    assert.equal(t.request(requestId).status, "receiving");
    answerCard({ allow: true });
    await asked;
    await timers.advance(4_999);
    assert.equal(t.request(requestId).status, "receiving");
    await timers.advance(2);
    await t.host.idle();
    assert.equal(t.request(requestId).reason, "idle_timeout");
  }));

test("a response past the limit for one response is cut at the limit, stopped, and said to be cut", () =>
  withWorkspace("limits-output", async (workspace) => {
    const t = await setup(workspace, { limits: { outputChars: 10 } });
    const { requestId } = t.host.send({ conversationId: t.conversationId, body: "Go" });
    await ticks();
    t.scripted.content("123456");
    t.scripted.content("789012345");
    t.scripted.content("more");
    t.scripted.complete();
    await t.host.idle();
    const row = t.request(requestId);
    assert.deepEqual([row.status, row.reason, row.received_chars], ["interrupted", "output_limit", 10]);
    assert.equal(t.messages().at(-1).body, "1234567890");
    assert.deepEqual(t.scripted.calls.cancelled, [requestId]);
    assert.match(t.said(requestId).sentence, /reached this app\u{2019}s limit for one response/u);
    assert.equal(t.scripted.lastRequest().limits.outputChars, 10, "the adapter was told the limit");
  }));

test("text is given to the page in pieces of a bounded size, in order, with nothing lost", () =>
  withWorkspace("limits-events", async (workspace) => {
    const timers = fakeTimers();
    const t = await setup(workspace, { timers, limits: { eventChars: 5, flushMs: 40 } });
    const { requestId } = t.host.send({ conversationId: t.conversationId, body: "Go" });
    await ticks();
    for (const piece of ["ab", "cdefgh", "i", "jklmnopqrstu"]) t.scripted.content(piece);
    await ticks();
    assert.equal(t.events.filter((event) => event.text).length, 0, "nothing is told until the page's turn comes");
    await timers.advance(40);
    const pieces = t.events.filter((event) => event.requestId === requestId && event.text);
    assert.deepEqual(pieces.map((event) => [event.offset, event.text]), [[0, "abcde"], [5, "fghij"], [10, "klmno"], [15, "pqrst"], [20, "u"]]);
    assert.ok(pieces.every((event) => event.text.length <= 5));
    t.scripted.content("vwx");
    t.scripted.complete();
    await t.host.idle();
    const all = t.events.filter((event) => event.requestId === requestId);
    assert.equal(all.filter((event) => event.text).map((event) => event.text).join(""), "abcdefghijklmnopqrstuvwx", "what had not been told is told before the end");
    assert.deepEqual(all.map((event) => event.n), all.map((_, index) => index + 1));
    assert.equal(all.at(-1).phase, "completed");
  }));

// ---- the app closing, and a program that died ---------------------------------------------------
test("closing the app ends every request at once: handed over or not is kept apart, and nothing is confirmed", () =>
  withWorkspace("shutdown", async (workspace) => {
    const scripted = scriptedAdapter();
    const { db, service } = workspace.open({ adapters: [scripted.adapter], requestLimits: fast });
    const { host } = hostFor(service);
    const running = await readyChat(service, host, { title: "Running" });
    const waiting = await readyChat(service, host, { title: "Waiting" });

    const first = host.send({ conversationId: running.conversationId, body: "One" });
    await ticks();
    scripted.content("Half of it");
    await ticks();
    const second = host.send({ conversationId: waiting.conversationId, body: "Two" });
    // No turn is given in between: the second is still waiting to be handed over.
    host.shutdown();

    const row = (id) => db.get("SELECT * FROM requests WHERE id = ?", id);
    assert.deepEqual([row(first.requestId).status, row(first.requestId).reason, row(first.requestId).stop_confirmed], ["interrupted", "app_closing", 0]);
    assert.deepEqual([row(second.requestId).status, row(second.requestId).reason, row(second.requestId).dispatched_at, row(second.requestId).stop_confirmed], ["interrupted", "app_closing", null, null]);
    assert.equal(db.get("SELECT body FROM messages WHERE id = ?", row(first.requestId).reply_message_id).body, "Half of it");
    assert.equal(host.running(), 0);
    assert.equal(db.get("SELECT count(*) AS n FROM requests WHERE ended_at IS NULL").n, 0, "nothing is left open in the file");
    // What the adapter says afterwards goes nowhere.
    scripted.content(" and more", first.requestId);
    scripted.complete(first.requestId);
    await ticks(5);
    assert.equal(row(first.requestId).status, "interrupted");
    assert.deepEqual(scripted.calls.sent.length, 1, "the one that was waiting was never given to the adapter");
  }));

test("after a program died in the middle: what it left open is closed as it was, kept, and never sent again", () =>
  withWorkspace("recover", async (workspace) => {
    const before = scriptedAdapter();
    const first = workspace.open({ adapters: [before.adapter], requestLimits: fast });
    const dead = hostFor(first.service, { instance: "ins_the_dead_one" });
    const sentChat = await readyChat(first.service, dead.host, { title: "Handed over" });
    const queuedChat = await readyChat(first.service, dead.host, { title: "Never handed over" });
    const done = await readyChat(first.service, dead.host, { title: "Finished" });

    const finished = dead.host.send({ conversationId: done.conversationId, body: "Zero" });
    await ticks();
    before.content("Done.");
    before.complete();
    await dead.host.idle();

    const sent = dead.host.send({ conversationId: sentChat.conversationId, body: "One" });
    await ticks();
    before.acknowledge();
    before.content("What had arrived before it died");
    await ticks();
    const queued = dead.host.send({ conversationId: queuedChat.conversationId, body: "Two" });
    // The program dies here: no shutdown, nothing more written.
    first.db.close();

    // A new program, on the same file.
    const after = scriptedAdapter();
    const second = workspace.open({ adapters: [after.adapter], requestLimits: fast });
    const row = (id) => second.db.get("SELECT * FROM requests WHERE id = ?", id);
    assert.deepEqual([row(sent.requestId).status, row(queued.requestId).status], ["receiving", "queued"], "as the dead program left them");

    const alive = hostFor(second.service, { instance: "ins_the_new_one" });
    const closed = alive.host.recover();
    assert.deepEqual(closed.map((request) => request.id).sort(), [sent.requestId, queued.requestId].sort());

    assert.deepEqual([row(sent.requestId).status, row(sent.requestId).reason, row(sent.requestId).received_chars], ["unknown", "app_stopped", 31]);
    assert.deepEqual([row(queued.requestId).status, row(queued.requestId).reason, row(queued.requestId).dispatched_at], ["interrupted", "app_stopped_before_sending", null]);
    assert.equal(row(finished.requestId).status, "completed", "what had ended is left as it ended");
    assert.equal(second.db.get("SELECT body FROM messages WHERE id = ?", row(sent.requestId).reply_message_id).body, "What had arrived before it died");

    second.service.openConversation({ id: sentChat.conversationId });
    const shown = second.service.view().current.messages;
    assert.equal(shown.at(-1).tag, "INCOMPLETE");
    assert.equal(shown[0].requests[0].label, "Outcome not known");
    assert.match(shown[0].requests[0].sentence, /how it ended is not known\. The app stopped while the request was with the adapter\. What had arrived is kept.*It was not sent again\./);
    second.service.openConversation({ id: queuedChat.conversationId });
    assert.match(second.service.view().current.messages[0].requests[0].sentence, /The app stopped before the request was given to the adapter\. Nothing was sent\./);
    assert.equal(second.service.view().current.messages[0].tag, "SAVED HERE \u{b7} NOT SENT");
    assert.match(second.db.get("SELECT summary FROM events WHERE type = 'request.closed_after_restart' AND subject_id = ?", sent.requestId).summary, /^A request that was open when the app last stopped was closed: outcome not known\./);

    // Nothing was sent again, by anything.
    await ticks(5);
    assert.equal(after.calls.sent.length, 0);
    // Recovering twice closes nothing more, and a host leaves its own requests alone.
    assert.deepEqual(alive.host.recover(), []);
    const mine = alive.host.send({ conversationId: queuedChat.conversationId, body: "Three" });
    assert.deepEqual(alive.host.recover(), []);
    await ticks();
    assert.equal(row(mine.requestId).status, "dispatched");
    after.complete();
    await alive.host.idle();
  }));

test("what had arrived is written to the file as it arrives, at most once a second, so that a dead program leaves it", () =>
  withWorkspace("checkpoint", async (workspace) => {
    const timers = fakeTimers();
    const t = await setup(workspace, { timers, limits: { checkpointMs: 1_000 } });
    const { requestId } = t.host.send({ conversationId: t.conversationId, body: "Go" });
    await ticks();
    t.scripted.content("one ");
    t.scripted.content("two ");
    await ticks();
    assert.equal(t.request(requestId).partial_text, null, "not yet");
    await timers.advance(1_000);
    assert.equal(t.request(requestId).partial_text, "one two ");
    t.scripted.content("three");
    await ticks();
    assert.equal(t.request(requestId).partial_text, "one two ");
    await timers.advance(1_000);
    assert.equal(t.request(requestId).partial_text, "one two three");
    t.scripted.complete();
    await t.host.idle();
    assert.deepEqual([t.request(requestId).partial_text, t.messages().at(-1).body], [null, "one two three"]);
  }));

// ---- when the workspace file cannot be written -----------------------------------------------------
test("an end that cannot be written is never reported as saved, and the next start closes the request", () =>
  withWorkspace("unrecorded", async (workspace) => {
    const scripted = scriptedAdapter();
    const first = workspace.open({ adapters: [scripted.adapter], requestLimits: fast });
    const book = first.service.requests;
    let broken = false;
    const failing = { ...book, finish: (...args) => (broken ? (() => { throw new Error("disk is full"); })() : book.finish(...args)) };
    const events = [];
    const { createRequestHost } = await import("../src/requests/host.mjs");
    const host = createRequestHost({ book: failing, limits: first.service.requestLimits });
    host.subscribe((event) => events.push(event));
    const chat = await readyChat(first.service, host);

    const { requestId } = host.send({ conversationId: chat.conversationId, body: "Go" });
    await ticks();
    scripted.content("Received in full.");
    await ticks();
    broken = true;
    scripted.complete();
    await host.idle();

    const final = events.at(-1);
    assert.deepEqual([final.final, final.saved, final.label], [true, false, "Not recorded"]);
    assert.match(final.sentence, /could not be written to the workspace file.*held in memory only.*recorded as outcome not known/);
    assert.equal(first.db.get("SELECT status FROM requests WHERE id = ?", requestId).status, "receiving", "the file says what it could be made to say");
    assert.deepEqual([host.state({ requestId }).saved, host.state({ requestId }).text], [false, "Received in full."]);
    // The conversation stays closed to a new request, because the file still holds one open.
    assert.equal(host.send({ conversationId: chat.conversationId, body: "Again" }).code, "busy");
    first.db.close();

    const second = workspace.open({ adapters: [scripted.adapter], requestLimits: fast });
    hostFor(second.service).host.recover();
    const row = second.db.get("SELECT * FROM requests WHERE id = ?", requestId);
    assert.deepEqual([row.status, row.reason], ["unknown", "app_stopped"]);
    assert.equal(second.db.get("SELECT body FROM messages WHERE id = ?", row.reply_message_id).body, "Received in full.");
  }));

test("a step that cannot be recorded stops the request: nothing goes on unrecorded", () =>
  withWorkspace("unrecorded-step", async (workspace) => {
    const scripted = scriptedAdapter();
    const { db, service } = workspace.open({ adapters: [scripted.adapter], requestLimits: fast });
    const book = service.requests;
    const { createRequestHost } = await import("../src/requests/host.mjs");

    // The handing over itself cannot be recorded: the adapter is never given it.
    let host = createRequestHost({ book: { ...book, dispatched: () => { throw new Error("cannot write"); } }, limits: service.requestLimits });
    const chat = await readyChat(service, host);
    const never = host.send({ conversationId: chat.conversationId, body: "One" });
    await host.idle();
    assert.deepEqual([db.get("SELECT status, reason, dispatched_at FROM requests WHERE id = ?", never.requestId).status, scripted.calls.sent.length], ["interrupted", 0]);
    assert.equal(db.get("SELECT reason FROM requests WHERE id = ?", never.requestId).reason, "not_recorded");

    // The acknowledgment cannot be recorded: the adapter is stopped.
    host = createRequestHost({ book: { ...book, acknowledged: () => { throw new Error("cannot write"); } }, limits: service.requestLimits });
    const second = host.send({ conversationId: chat.conversationId, body: "Two" });
    await ticks();
    scripted.acknowledge();
    await host.idle();
    const row = db.get("SELECT * FROM requests WHERE id = ?", second.requestId);
    assert.deepEqual([row.status, row.reason, row.stop_confirmed], ["interrupted", "not_recorded", 1]);
    assert.deepEqual(scripted.calls.cancelled, [second.requestId]);
  }));
