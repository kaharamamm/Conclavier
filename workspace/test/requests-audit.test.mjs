// Three things the independent audit of O2-A found, each held here by one test.
//
//   1. What an adapter found for a connection belongs to the provider and the
//      route that were checked. Described as another, the connection is not
//      connected, and nothing is handed over on it until it is checked again.
//   2. A model an adapter no longer lists, typed again by hand, is a name
//      somebody typed. Only the adapter's own list makes it listed.
//   3. A request carries the message it is made for and what was already
//      handed over to the same place. A message that was kept back is not
//      sent by a later one, and keeps reading as not sent.
//
// The adapter is the scripted one of the tests. No provider is involved.

import assert from "node:assert/strict";
import test from "node:test";
import { withWorkspace } from "./support/helpers.mjs";
import { hostFor, readyChat, scriptedAdapter, ticks } from "./support/scripted-adapter.mjs";

const fast = { flushMs: 0, checkpointMs: 0 };

async function setup(workspace, adapterOptions = {}) {
  const scripted = scriptedAdapter(adapterOptions);
  const { db, service } = workspace.open({ adapters: [scripted.adapter], requestLimits: fast });
  const { host } = hostFor(service);
  const chat = await readyChat(service, host);
  const connection = (id = chat.connectionId) => service.view().connections.find((entry) => entry.id === id);
  // One whole exchange: the person's message, and a reply the adapter says is complete.
  const exchange = async (body, answer) => {
    const made = host.send({ conversationId: chat.conversationId, body });
    assert.equal(made.ok, true, made.message);
    await ticks();
    const input = scripted.lastRequest().input;
    scripted.content(answer);
    scripted.complete();
    await host.idle();
    return { ...made, input };
  };
  const record = (requestId) => JSON.parse(db.get("SELECT input_json FROM requests WHERE id = ?", requestId).input_json);
  return { scripted, db, service, host, connection, exchange, record, ...chat };
}

test("a connection described as another provider or route is not the one that was checked: unbound, unverified, and nothing is sent on it until it is checked again", () =>
  withWorkspace("audit-redescribed", async (workspace) => {
    const t = await setup(workspace);
    const first = await t.exchange("Before", "Answer.");
    assert.deepEqual([t.connection().status.level, t.connection().status.live], ["verified", true]);
    const lastEdit = () => t.db.get("SELECT summary, data_json FROM events WHERE type = 'connection.updated' AND subject_id = ? ORDER BY id DESC LIMIT 1", t.connectionId);
    const row = () => ({ ...t.db.get("SELECT adapter, discovered_at, authenticated_at, reachable_at, verified_at, last_checked_at, last_error FROM connections WHERE id = ?", t.connectionId) });

    // Another name, another note, the provider in other capitals: the same connection.
    t.service.saveConnection({ id: t.connectionId, label: "Renamed", provider: "TEST PROVIDER", route: "local_runtime", notes: "A note" });
    assert.deepEqual([t.connection().status.level, t.connection().status.live, t.service.view().current.send.available], ["verified", true, true]);
    assert.match(lastEdit().summary, /was edited\. Its provider and route are as they were, and so is what its adapter found\.$/);
    assert.doesNotMatch(lastEdit().summary, /not connected/);

    // Another provider and another billing route.
    const requestBefore = { ...t.db.get("SELECT * FROM requests WHERE id = ?", first.requestId) };
    const ledgerBefore = t.service.records.eventCount();
    t.service.saveConnection({ id: t.connectionId, label: "Renamed", provider: "OpenAI", route: "api_key" });
    assert.deepEqual(Object.values(row()), [null, null, null, null, null, null, null], "the adapter is unbound and nothing it found is kept");
    const after = t.connection();
    assert.deepEqual([after.status.level, after.status.ready, after.status.live, after.status.label, after.models.length], ["configured", false, false, "Not connected", 0]);
    assert.equal(t.service.view().liveCount, 0);
    // The earlier provider's list of models is kept on record, as removed and unverified.
    assert.deepEqual(
      t.db.all("SELECT model, source, removed_at IS NOT NULL AS removed, verified_at FROM connection_models WHERE connection_id = ? ORDER BY model", t.connectionId).map((model) => ({ ...model })),
      [
        { model: "plain-model", source: "adapter_catalog", removed: 1, verified_at: null },
        { model: "test-model", source: "adapter_catalog", removed: 1, verified_at: null },
      ],
    );
    const seat = t.service.view().current.rosters.direct[0];
    assert.deepEqual([seat.modelVerified, seat.canRun, seat.connected], [false, false, false]);
    assert.match(lastEdit().summary, /was described again, as OpenAI \u{b7} .+ no longer applies: it is not connected, the models that were listed for it are no longer listed, and nothing is sent on it until it has been checked again\.$/u);
    assert.deepEqual(JSON.parse(lastEdit().data_json), { redescribed: true, from: { provider: "TEST PROVIDER", route: "local_runtime" }, to: { provider: "OpenAI", route: "api_key" }, adapterUnbound: "scripted", modelsUnlisted: 2 });

    // Nothing is handed over on it, and nothing of the attempt is saved.
    assert.equal(t.service.view().current.send.available, false);
    const messages = t.db.get("SELECT count(*) AS n FROM messages").n;
    const refused = t.host.send({ conversationId: t.conversationId, body: "To the other provider" });
    assert.deepEqual([refused.ok, refused.code], [false, "not_available"]);
    assert.equal(t.scripted.calls.sent.length, 1);
    assert.equal(t.db.get("SELECT count(*) AS n FROM messages").n, messages);
    // No adapter of this build serves what it now names, so nothing can check it either.
    assert.deepEqual([after.checkable, (await t.host.checkConnection({ id: t.connectionId })).code, t.scripted.calls.check], [false, "no_adapter", 1]);

    // What happened before is as it was: the request, and every line of the ledger.
    assert.deepEqual({ ...t.db.get("SELECT * FROM requests WHERE id = ?", first.requestId) }, requestBefore);
    assert.equal(t.service.records.eventCount(), ledgerBefore + 1, "one line was added, for the new description, and the refusals left none");
    assert.equal(t.db.get("SELECT count(*) AS n FROM events WHERE type = 'connection.verified' AND subject_id = ?", t.connectionId).n, 1);

    // Described as it was before, it is still not connected: only a new check counts,
    // and a check makes it ready and not verified.
    t.service.saveConnection({ id: t.connectionId, label: "Renamed", provider: "Test provider", route: "local_runtime" });
    assert.deepEqual([t.connection().status.level, t.connection().status.ready, t.service.view().current.send.available], ["configured", false, false]);
    assert.equal((await t.host.checkConnection({ id: t.connectionId })).ok, true);
    assert.deepEqual([t.connection().status.level, t.connection().status.ready, t.connection().status.live, t.service.view().current.send.available], ["reachable", true, false, true]);

    // A record that names another provider than the one its adapter checked, as a
    // file written before this rule could: the request is refused where it is made.
    t.db.run("UPDATE connections SET provider = 'Somebody else' WHERE id = ?", t.connectionId);
    assert.match(t.service.view().current.send.reason, /not described as what its adapter checked\. Check the connection again\./);
    assert.equal(t.host.send({ conversationId: t.conversationId, body: "Still not" }).code, "not_available");
    assert.equal((await t.host.checkConnection({ id: t.connectionId })).code, "no_adapter", "the adapter bound to the earlier description is not asked");
    assert.equal(t.scripted.calls.sent.length, 1);
    t.db.run("UPDATE connections SET provider = 'Test provider' WHERE id = ?", t.connectionId);

    // The route alone is enough: the same provider on another route was not checked.
    t.service.saveConnection({ id: t.connectionId, label: "Renamed", provider: "Test provider", route: "subscription" });
    assert.deepEqual([row().adapter, row().reachable_at, t.connection().status.ready], [null, null, false]);
  }));

test("a model the adapter no longer lists, typed again by hand, is a name somebody typed until the adapter lists it again", () =>
  withWorkspace("audit-revived-model", async (workspace) => {
    const t = await setup(workspace);
    const model = () => ({ ...t.db.get("SELECT id, source, efforts_json, verified_at IS NOT NULL AS verified, removed_at IS NOT NULL AS removed FROM connection_models WHERE connection_id = ? AND model = 'test-model'", t.connectionId) });
    const shown = () => t.connection().models.find((entry) => entry.model === "test-model") ?? null;
    const listed = model();
    assert.deepEqual([listed.source, listed.verified, listed.removed, listed.efforts_json], ["adapter_catalog", 1, 0, '["low","high"]']);

    // The adapter's list no longer has it.
    t.scripted.options.models = [{ model: "plain-model" }];
    assert.deepEqual((await t.host.checkConnection({ id: t.connectionId })).models, ["plain-model"]);
    assert.deepEqual([model().removed, shown(), t.service.view().current.send.available], [1, null, false]);

    // Typed by hand, it comes back with nothing of what the adapter had said.
    const typed = t.service.addConnectionModel({ connectionId: t.connectionId, model: "test-model" });
    assert.deepEqual(typed, { id: listed.id, changed: true });
    assert.deepEqual(model(), { id: listed.id, source: "person_entered", efforts_json: null, verified: 0, removed: 0 });
    assert.deepEqual([shown().verified, shown().efforts], [false, null]);
    const seat = t.service.view().current.rosters.direct[0];
    assert.deepEqual([seat.model, seat.modelVerified, seat.canRun], ["test-model", false, false]);
    assert.equal(t.service.view().current.send.available, false);
    assert.equal(t.host.send({ conversationId: t.conversationId, body: "On a model nobody lists" }).code, "not_available");
    assert.equal(t.scripted.calls.sent.length, 0);
    // What the adapter listed before stays in the ledger, as it was written.
    assert.deepEqual(t.db.all("SELECT data_json FROM events WHERE type = 'connection.catalog_listed' AND subject_id = ? ORDER BY id", t.connectionId).map((line) => JSON.parse(line.data_json).models), [["test-model", "plain-model"], ["plain-model"]]);
    assert.match(t.db.get("SELECT summary FROM events WHERE type = 'connection.model_noted' ORDER BY id DESC LIMIT 1").summary, /It is not checked against any account\.$/);

    // Only the adapter's own list makes it listed again, with what that list says now.
    t.scripted.options.models = [{ model: "test-model", efforts: ["low"] }, { model: "plain-model" }];
    assert.equal((await t.host.checkConnection({ id: t.connectionId })).ok, true);
    assert.deepEqual([model().source, model().verified, shown().verified, shown().efforts, t.service.view().current.send.available], ["adapter_catalog", 1, true, ["low"], true]);
  }));

test("a request carries its own message and what was already handed over to the same place: a message that was kept back is not sent later, and keeps reading as not sent", () =>
  withWorkspace("audit-unsent", async (workspace) => {
    const t = await setup(workspace, { providers: ["test provider", "second provider"] });
    const said = (...turns) => turns.map((text, index) => ({ role: index % 2 === 0 ? "user" : "assistant", text }));
    const whys = (requestId) => t.record(requestId).omitted.map((entry) => entry.why).sort();
    const summary = (requestId) => t.db.all("SELECT summary, data_json FROM events WHERE type = 'request.created'").find((line) => JSON.parse(line.data_json).requestId === requestId).summary;
    const deliveries = () => Object.fromEntries(t.db.all("SELECT body, delivery FROM messages WHERE author_kind = 'person' ORDER BY seq").map((message) => [message.body, message.delivery]));
    const moveSeat = (connectionId) => {
      const seat = t.service.view().current.rosters.direct[0];
      t.service.saveRoster({ conversationId: t.conversationId, mode: "direct", participants: [{ id: seat.id, role: "assistant", roleLabel: "Assistant", duty: "", connectionId, provider: "", model: "test-model", effort: null }] });
    };

    // Saved on this computer, and not sent: the action the app had before requests existed.
    t.service.addMessage({ conversationId: t.conversationId, body: "Kept back" });

    const first = await t.exchange("First", "Answer one.");
    assert.deepEqual(first.input, said("First"), "the message that was kept back is not handed over with a later one");
    assert.deepEqual(whys(first.requestId), ["not_sent"]);
    assert.deepEqual(t.record(first.requestId).to, { connection: t.connectionId, adapter: "scripted", provider: "test provider", route: "local_runtime" });
    assert.match(summary(first.requestId), /carrying 1 message \(5 characters\)\. It has not been sent yet\. 1 earlier message of yours was left out because it was saved here and never sent\.$/);
    // What each message says of itself is what happened to it.
    assert.deepEqual(t.service.view().current.messages.map((message) => [message.body, message.tag]), [["Kept back", "SAVED HERE \u{b7} NOT SENT"], ["First", "SENT"], ["Answer one.", null]]);
    assert.deepEqual(deliveries(), { "Kept back": "local_only", First: "sent" });

    // What was handed over here, and the whole reply to it, is carried by the next one.
    const second = await t.exchange("Second", "Answer two.");
    assert.deepEqual(second.input, said("First", "Answer one.", "Second"));
    assert.deepEqual(whys(second.requestId), ["not_sent"]);

    // Another connection: nothing that was exchanged on the first is handed to it.
    const otherId = t.service.saveConnection({ label: "Another", provider: "Second provider", route: "local_runtime" }).id;
    assert.equal((await t.host.checkConnection({ id: otherId })).ok, true);
    moveSeat(otherId);
    const third = await t.exchange("Third", "Answer three.");
    assert.deepEqual(third.input, said("Third"));
    assert.deepEqual(whys(third.requestId), ["not_sent", "other_context", "other_context", "other_context", "other_context"]);
    assert.match(summary(third.requestId), /1 earlier message of yours was left out because it was saved here and never sent; 4 earlier messages were left out because they were not exchanged on this connection as it is now described\.$/);

    // Back on the first: what was exchanged there, and nothing else.
    moveSeat(t.connectionId);
    const fourth = await t.exchange("Fourth", "Answer four.");
    assert.deepEqual(fourth.input, said("First", "Answer one.", "Second", "Answer two.", "Fourth"));
    assert.deepEqual(whys(fourth.requestId), ["not_sent", "other_context", "other_context"]);

    // Through all of it the message that was kept back was given to no adapter, and says so.
    assert.equal(t.scripted.calls.sent.some((sent) => sent.request.input.some((message) => message.text === "Kept back")), false);
    assert.deepEqual(deliveries(), { "Kept back": "local_only", First: "sent", Second: "sent", Third: "sent", Fourth: "sent" });
    assert.equal(t.service.view().current.messages[0].tag, "SAVED HERE \u{b7} NOT SENT");
  }));
