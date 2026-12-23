// The demonstration's simulated adapter, run by the host as any adapter is.
//
// It is a program that makes its words up. These checks are that it shows
// what it is there to show, each of its ways of ending included, and that
// everything it leaves on record says simulated. The host's time is moved by
// hand; the adapter's own short waits are real.

import assert from "node:assert/strict";
import test from "node:test";
import { DEMO_LIMITS, DEMO_TITLE, prepareDemonstration } from "../dev/demo-workspace.mjs";
import { createSimulatedAdapter } from "../dev/simulated-adapter.mjs";
import { withWorkspace } from "./support/helpers.mjs";
import { fakeTimers, hostFor, ticks } from "./support/scripted-adapter.mjs";

const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function eventually(condition, timeoutMs = 8_000) {
  const deadline = Date.now() + timeoutMs;
  while (!(await condition())) {
    if (Date.now() > deadline) throw new Error("it did not happen in time");
    await pause(10);
  }
}

async function setup(workspace) {
  const timers = fakeTimers();
  const adapter = createSimulatedAdapter({ wordsPerSecond: 400 });
  const { db, service } = workspace.open({ adapters: [adapter], requestLimits: { ...DEMO_LIMITS, flushMs: 0, checkpointMs: 0 } });
  const { host, events } = hostFor(service, { timers });
  const made = await prepareDemonstration(service, host);
  const last = () => db.get("SELECT * FROM requests ORDER BY created_at DESC, rowid DESC LIMIT 1");
  const ended = async () => {
    await eventually(() => last().ended_at !== null);
    return last();
  };
  return { timers, adapter, db, service, host, events, last, ended, ...made };
}

test("the demonstration sets up one simulated connection and one direct chat, once, and says what they are", () =>
  withWorkspace("demo-setup", async (workspace) => {
    const t = await setup(workspace);
    const view = t.service.view();
    const connection = view.connections.find((entry) => entry.id === t.connectionId);
    assert.deepEqual([connection.label, connection.status.label, connection.status.live, connection.status.ready, connection.status.simulated], ["Simulated adapter", "Simulated", false, true, true]);
    assert.deepEqual(connection.models.map((model) => [model.model, model.verified, model.efforts]), [["simulated-reply", true, null]]);
    const row = t.db.get("SELECT * FROM connections WHERE id = ?", t.connectionId);
    assert.deepEqual([row.adapter, row.authenticated_at, row.verified_at, row.discovered_at !== null, row.reachable_at !== null], ["simulated", null, null, true, true], "nothing was signed in to, and the record does not say otherwise");
    assert.deepEqual([view.liveCount, view.app.adapters, view.app.simulatedAdapters], [0, 1, 1]);
    assert.deepEqual([view.current.conversation.mode, view.current.send.available, view.current.send.simulated, view.current.send.budget.limit], ["direct", true, true, 30]);
    assert.match(DEMO_TITLE, /simulated adapter demonstration \(not an AI\)/);
    // The other connections are as they were: described, with nothing behind them.
    assert.deepEqual(view.connections.filter((entry) => entry.id !== t.connectionId).map((entry) => [entry.status.label, entry.checkable]), [["Not connected", false], ["Not connected", false], ["Not connected", false]]);
    // Opening the same workspace again adds nothing.
    assert.equal(await prepareDemonstration(t.service, t.host), null);
    assert.equal(t.service.view().connections.length, 4);
    // The adapter itself: no key, no address, nothing that reaches anywhere.
    assert.deepEqual(Object.keys(t.adapter).sort(), ["cancel", "check", "id", "label", "listModels", "providers", "routes", "send", "simulated"]);
    assert.equal(t.adapter.simulated, true);
  }));

test("a message gets a made-up reply that says it is made up, piece by piece, and ends as completed", () =>
  withWorkspace("demo-plain", async (workspace) => {
    const t = await setup(workspace);
    const { requestId } = t.host.send({ conversationId: t.conversationId, body: "Tell me something" });
    const row = await t.ended();
    assert.deepEqual([row.id, row.status, row.simulated], [requestId, "completed", 1]);
    const reply = t.db.get("SELECT * FROM messages WHERE id = ?", row.reply_message_id);
    assert.match(reply.body, /^This reply is simulated\. No AI wrote it, and nothing left this computer:/);
    assert.match(reply.body, /Your message was 17 characters long and began \u{201c}Tell me something\u{201d}\./u);
    assert.deepEqual([reply.origin, reply.author_label], ["local", "Simulated adapter"]);
    const pieces = t.events.filter((event) => event.requestId === requestId && event.text);
    assert.ok(pieces.length > 50, `${pieces.length} pieces`);
    assert.equal(pieces.map((event) => event.text).join(""), reply.body);
    assert.deepEqual(t.events.filter((event) => event.requestId === requestId).map((event) => event.phase).filter((phase, index, all) => all.indexOf(phase) === index), ["queued", "dispatched", "acknowledged", "receiving", "completed"]);
    assert.equal(t.db.get("SELECT count(*) AS n FROM usage_observations WHERE value IS NOT NULL").n, 0);
    assert.equal(t.service.view().liveCount, 0);
  }));

test("each word the demonstration listens for shows one way of ending, and each is recorded as what it was", () =>
  withWorkspace("demo-ways", async (workspace) => {
    const t = await setup(workspace);
    const send = (body) => t.host.send({ conversationId: t.conversationId, body }).requestId;

    send("short one");
    assert.deepEqual([(await t.ended()).status, (await t.ended()).received_chars < 120], ["completed", true]);

    send("fail now");
    const failed = await t.ended();
    assert.deepEqual([failed.status, failed.error_code, failed.received_chars > 0], ["failed", "simulated_failure", true]);

    send("drop it");
    const dropped = await t.ended();
    assert.deepEqual([dropped.status, dropped.reason], ["unknown", "stream_ended"]);

    // It never says it has the request: the app's own limit ends the wait.
    const silent = send("silent, please");
    await eventually(() => t.last().status === "dispatched");
    await pause(60);
    assert.equal(t.last().status, "dispatched", "still waiting to hear that the adapter has it");
    await t.timers.advance(DEMO_LIMITS.acknowledgeMs + 1);
    const waited = await t.ended();
    assert.deepEqual([waited.id, waited.status, waited.reason, waited.stop_confirmed, waited.received_chars], [silent, "interrupted", "acknowledge_timeout", 1, 0]);

    // It goes on after a stop and never confirms: the app waits its bounded time and says so.
    const stuck = send("stuck forever");
    await eventually(() => t.last().received_chars > 0 || t.events.some((event) => event.requestId === stuck && event.text));
    let result = null;
    t.host.cancel({ requestId: stuck }).then((value) => (result = value));
    await ticks();
    await pause(40);
    assert.equal(result, null, "the stop is waiting for a confirmation that does not come");
    await t.timers.advance(DEMO_LIMITS.stopConfirmMs + 1);
    assert.deepEqual([result.status, result.stopConfirmed], ["cancelled", false]);
    const row = t.db.get("SELECT * FROM requests WHERE id = ?", stuck);
    assert.deepEqual([row.status, row.stop_confirmed], ["cancelled", 0]);
    const kept = t.db.get("SELECT body FROM messages WHERE id = ?", row.reply_message_id).body;
    await pause(80);
    assert.equal(t.db.get("SELECT body FROM messages WHERE id = ?", row.reply_message_id).body, kept, "what it went on sending after the stop was not kept");

    // A long one, stopped: confirmed at once.
    const long = send("long, and then stopped");
    await eventually(() => t.events.some((event) => event.requestId === long && event.text));
    const stopped = await t.host.cancel({ requestId: long });
    assert.deepEqual([stopped.status, stopped.stopConfirmed], ["cancelled", true]);

    const labels = t.service.view().current.messages.filter((message) => message.requests.length > 0).map((message) => message.requests.at(-1).label);
    assert.deepEqual(labels, ["Completed", "Failed", "Outcome not known", "Interrupted", "Stopped by you", "Stopped by you"]);
    // Everything it left says simulated; nothing is a provider's.
    assert.equal(t.db.get("SELECT count(*) AS n FROM requests WHERE simulated <> 1").n, 0);
    assert.equal(t.db.get("SELECT count(*) AS n FROM messages WHERE origin = 'provider' OR delivery = 'sent'").n, 0);
    assert.equal(t.db.get("SELECT count(*) AS n FROM usage_observations WHERE origin = 'provider_reported'").n, 0);
    assert.ok(t.service.view().current.messages.filter((message) => message.reply).every((message) => /^SIMULATED \u{b7} NOT AN AI/u.test(message.tag)));
    t.host.shutdown();
  }));
