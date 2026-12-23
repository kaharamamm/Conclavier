// What the sign-in tests share: a workspace whose one adapter signs in at
// the simulated provider (dev/simulated-oauth.mjs), with a browser, a
// callback and a clock that the test moves by hand.
//
// Nothing here opens a real browser, listens on a port or reaches an
// address. "The browser" is a list of the addresses the app asked to open;
// "the person" is the test, which hands each one to the simulated provider
// and brings its answer back.

import assert from "node:assert/strict";
import { createSimulatedOAuth } from "../../dev/simulated-oauth.mjs";
import { perform } from "../../src/shell/actions.mjs";
import { fakeTimers, hostFor, scriptedAdapter, ticks } from "./scripted-adapter.mjs";

// A callback that is delivered by hand, in place of the listener on 127.0.0.1.
export function fakeCallback() {
  const state = { judge: null, redirectUri: null, finish: null, closed: true, listens: 0 };
  return {
    state,
    async listen({ port, path, judge }) {
      state.listens += 1;
      state.judge = judge;
      state.closed = false;
      state.redirectUri = `http://127.0.0.1:${port || 1455}${path}`;
      const done = new Promise((resolve) => {
        state.finish = resolve;
      });
      return { redirectUri: state.redirectUri, done, close: () => (state.closed = true) };
    },
    // The browser coming back to the callback. Says whether it was taken.
    deliver(address) {
      const url = new URL(address);
      const asked = `${url.pathname}${url.search}`;
      const taken = state.judge(asked) === true;
      if (taken) state.finish({ url: asked });
      return taken;
    },
  };
}

export const START = Date.parse("2026-11-16T09:00:00.000Z");

// `adapterOptions` are the scripted adapter's; `simulated` makes it one that
// says it makes its answers up; `contract` changes what it says of signing in.
export async function signInWorkspace(workspace, { adapterOptions = {}, contract = {}, limits = {}, withChat = true } = {}) {
  const clock = { at: START };
  // Every reading moves on a little, so that the order of things is kept.
  const now = () => new Date((clock.at += 7));
  const provider = createSimulatedOAuth({ now: () => clock.at });
  const scripted = scriptedAdapter({ providers: ["test provider"], routes: ["subscription"], ...adapterOptions });
  scripted.adapter.auth = provider.contract(contract);
  const timers = fakeTimers();
  const callback = fakeCallback();
  const logs = [];
  const told = [];
  const browser = { opened: [], startedOnRecord: [] };
  let db = null;
  const opened = workspace.open({
    now,
    adapters: [scripted.adapter],
    requestLimits: { flushMs: 0, checkpointMs: 0 },
    signIn: {
      listen: callback.listen,
      timers,
      limits,
      log: (line) => logs.push(String(line)),
      async openBrowser(address) {
        browser.startedOnRecord.push(db.get("SELECT count(*) AS n FROM events WHERE type = 'connection.sign_in_started'").n);
        browser.opened.push(address);
      },
    },
  });
  db = opened.db;
  const { service } = opened;
  const { host, events } = hostFor(service, { timers });
  const connectionId = service.saveConnection({ label: "Plan connection", provider: "Test provider", route: "subscription" }).id;
  let conversationId = null;
  if (withChat) {
    conversationId = service.createConversation({ title: "A chat", mode: "direct" }).id;
    const seat = service.view().current.rosters.direct[0];
    service.saveRoster({ conversationId, mode: "direct", participants: [{ id: seat.id, role: "assistant", roleLabel: "Assistant", duty: "", connectionId, provider: "", model: "test-model", effort: null }] });
  }

  // An action as the page performs it, with what the page would be sent kept
  // as the copy Electron makes of it.
  async function act(name, input = {}) {
    const reply = await perform(name, service, input, { host });
    told.push(JSON.stringify(structuredClone(reply)));
    return reply;
  }
  const connection = () => service.view().connections.find((entry) => entry.id === connectionId);
  const row = () => ({ ...db.get("SELECT adapter, discovered_at, authenticated_at, reachable_at, verified_at, last_error FROM connections WHERE id = ?", connectionId) });
  // Every line the ledger holds about this connection's sign-in, in order.
  const ledger = () => db.all("SELECT type, summary, data_json FROM events WHERE subject_id = ? AND type LIKE 'connection.sign%' ORDER BY id", connectionId).map((line) => ({ type: line.type.replace("connection.", ""), summary: line.summary, data: JSON.parse(line.data_json ?? "null") }));

  // The person finishes the sign-in in the browser: the last address the app
  // opened is answered by the simulated provider, and the answer comes back.
  async function finish(pending, { decision = "approve", account = undefined, change = (address) => address } = {}) {
    await ticks();
    const back = provider.authorize(browser.opened.at(-1), { decision, ...(account ? { account } : {}) });
    assert.equal(callback.deliver(change(back)), true, "the answer was taken as this sign-in's");
    return pending;
  }
  const signIn = (options) => finish(act("signIn", { id: connectionId }), options);

  // Everything that must be found nowhere: what the provider issued, and the
  // values of every attempt.
  const secrets = () => [
    ...provider.secrets(),
    ...provider.seen.authorize.flatMap((asked) => [asked.state, asked.nonce, asked.code_challenge]),
    ...provider.seen.exchange.map((form) => form.code_verifier),
  ].filter((value) => typeof value === "string" && value.length >= 8);

  // The workspace file, every table of it, as text.
  function fileText() {
    const tables = db.all("SELECT name FROM sqlite_master WHERE type = 'table'").map((table) => table.name);
    return tables.map((name) => JSON.stringify(db.all(`SELECT * FROM "${name}"`))).join("\n");
  }

  // No credential and no value of an attempt is in the workspace file, in
  // anything the page was sent, in a log line, or in what a request told.
  function assertNothingLeaked(label = "") {
    const places = { "the workspace file": fileText(), "what the page was sent": told.join("\n"), "the log": logs.join("\n"), "the request events": JSON.stringify(events), "the picture of the workspace": JSON.stringify(service.view()) };
    const all = secrets();
    assert.ok(all.length > 0, "there is something to look for");
    for (const [where, text] of Object.entries(places)) {
      for (const value of all) assert.equal(text.includes(value), false, `${label} a secret value is in ${where}: ${value.slice(0, 12)}\u{2026}`);
      assert.equal(/sim_at_|sim_rt_|sim_code_|eyJhbGciOi/.test(text), false, `${label} something shaped like a credential is in ${where}`);
    }
    // Who signed in is shown to the person, and is not written down.
    assert.equal(/person@example\.invalid|sim-user-/.test(`${places["the workspace file"]}\n${places["the log"]}`), false, `${label} the account is in the workspace file or the log`);
  }

  return { clock, provider, scripted, timers, callback, logs, told, browser, db, service, host, events, connectionId, conversationId, act, connection, row, ledger, finish, signIn, secrets, assertNothingLeaked };
}
