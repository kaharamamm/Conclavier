// An adapter for the tests, and only for the tests. It reaches nothing and
// answers nothing by itself: a test says, step by step, what it yields, so
// that every order of events can be made to happen on purpose.
//
// It is not the simulated adapter of the demonstration (dev/), which makes
// up a reply of its own. This one has no behaviour until a test gives it one.

import { createRequestHost } from "../../src/requests/host.mjs";

// Lets everything that is ready to run, run.
export const tick = () => new Promise((resolve) => setImmediate(resolve));
export async function ticks(count = 3) {
  for (let index = 0; index < count; index += 1) await tick();
}

// Timers that move only when a test moves them.
export function fakeTimers() {
  let now = 0;
  let last = 0;
  const pending = new Map();
  return {
    setTimeout(work, ms) {
      last += 1;
      pending.set(last, { at: now + ms, work });
      return last;
    },
    clearTimeout(id) {
      pending.delete(id);
    },
    pending: () => pending.size,
    // Runs, in order, every timer that falls due within `ms`.
    async advance(ms) {
      const until = now + ms;
      for (;;) {
        const due = [...pending.entries()].filter(([, timer]) => timer.at <= until).sort((a, b) => a[1].at - b[1].at || a[0] - b[0])[0];
        if (!due) break;
        now = due[1].at;
        pending.delete(due[0]);
        due[1].work();
        await ticks();
      }
      now = until;
      await ticks();
    },
  };
}

// One request's stream, fed by hand.
function channel({ holdReturn }) {
  const items = [];
  let waiting = null;
  let ended = false;
  const state = { returned: false, nextCalls: 0 };
  const take = () => {
    const item = items.shift();
    if (item.error) return Promise.reject(item.error);
    if (item.done) {
      ended = true;
      return Promise.resolve({ done: true, value: undefined });
    }
    return Promise.resolve({ done: false, value: item.value });
  };
  const iterator = {
    next() {
      state.nextCalls += 1;
      if (items.length > 0) return take();
      if (ended) return Promise.resolve({ done: true, value: undefined });
      return new Promise((resolve, reject) => {
        waiting = { resolve, reject };
      });
    },
    return() {
      state.returned = true;
      // An adapter that never says it stopped.
      if (holdReturn) return new Promise(() => {});
      ended = true;
      if (waiting) {
        waiting.resolve({ done: true, value: undefined });
        waiting = null;
      }
      return Promise.resolve({ done: true, value: undefined });
    },
    [Symbol.asyncIterator]() {
      return this;
    },
  };
  function push(item) {
    if (waiting) {
      const { resolve, reject } = waiting;
      waiting = null;
      if (item.error) reject(item.error);
      else if (item.done) {
        ended = true;
        resolve({ done: true, value: undefined });
      } else resolve({ done: false, value: item.value });
    } else items.push(item);
  }
  return { iterator, push, state };
}

export function scriptedAdapter({
  id = "scripted",
  label = "Scripted test adapter",
  simulated = false,
  providers = ["test provider"],
  routes = ["local_runtime"],
  models = [{ model: "test-model", efforts: ["low", "high"] }, { model: "plain-model" }],
  check = { discovered: true, authenticated: true, reachable: true },
  // false: cancel never returns and the stream never closes.
  confirmsStop = true,
  sendThrows = null,
  // How a connection to it is described, for an adapter that stands in for an AI a chat talks with.
  describes = null,
} = {}) {
  const calls = { check: 0, listModels: 0, sent: [], cancelled: [] };
  const streams = new Map();
  const options = { check, models, confirmsStop, sendThrows };
  const stream = (requestId) => {
    const found = streams.get(requestId ?? [...streams.keys()].at(-1));
    if (!found) throw new Error("the adapter was not given that request");
    return found;
  };
  const adapter = {
    id,
    label,
    providers,
    routes,
    ...(simulated ? { simulated: true } : {}),
    ...(describes ? { kind: "conversation", describes } : {}),
    async check(connection, context) {
      calls.check += 1;
      return typeof options.check === "function" ? options.check(connection, context) : options.check;
    },
    async listModels(connection, context) {
      calls.listModels += 1;
      return typeof options.models === "function" ? options.models(connection, context) : options.models;
    },
    send(request, context) {
      calls.sent.push({ request, signal: context?.signal ?? null, work: context?.work ?? null });
      if (options.sendThrows) throw options.sendThrows;
      const made = channel({ holdReturn: !options.confirmsStop });
      streams.set(request.requestId, made);
      return made.iterator;
    },
    cancel(requestId) {
      calls.cancelled.push(requestId);
      return options.confirmsStop ? Promise.resolve() : new Promise(() => {});
    },
  };
  return {
    adapter,
    calls,
    options,
    // What the adapter yields next for a request (the last one, if none is named).
    say: (event, requestId) => stream(requestId).push({ value: event }),
    acknowledge: (requestId) => stream(requestId).push({ value: { type: "acknowledged", providerRef: "ref-1" } }),
    content: (text, requestId) => stream(requestId).push({ value: { type: "content", text } }),
    complete: (requestId) => stream(requestId).push({ value: { type: "completed" } }),
    fail: (code, message, requestId) => stream(requestId).push({ value: { type: "failed", code, message } }),
    // The stream ends without saying how.
    end: (requestId) => stream(requestId).push({ done: true }),
    // The stream breaks with an error of the adapter's own.
    breakOff: (error, requestId) => stream(requestId).push({ error }),
    streamOf: (requestId) => stream(requestId).state,
    lastRequest: () => calls.sent.at(-1)?.request ?? null,
  };
}

// A host over a workspace service, with everything it is told kept in a list.
export function hostFor(service, { timers = undefined, limits = undefined, instance = undefined, relay = null } = {}) {
  const events = [];
  const host = createRequestHost({ book: service.requests, auth: service.auth, limits: limits ?? service.requestLimits, ...(timers ? { timers } : {}), ...(instance ? { instance } : {}), ...(relay ? { relay } : {}) });
  host.subscribe((event) => events.push(event));
  return { host, events, phases: (requestId) => events.filter((event) => !requestId || event.requestId === requestId).map((event) => event.phase) };
}

// A connection the adapter has checked, and a direct chat whose assistant
// sits on it: everything a request needs.
export async function readyChat(service, host, { model = "test-model", effort = null, title = "A chat", provider = "Test provider", route = "local_runtime" } = {}) {
  const existing = service.view().connections.find((connection) => connection.provider === provider && connection.route === route);
  const connectionId = existing?.id ?? service.saveConnection({ label: "Test connection", provider, route }).id;
  if (!existing) {
    const checked = await host.checkConnection({ id: connectionId });
    if (!checked.ok) throw new Error(`the connection could not be checked: ${checked.message}`);
  }
  const conversationId = service.createConversation({ title, mode: "direct" }).id;
  const seat = service.view().current.rosters.direct[0];
  service.saveRoster({ conversationId, mode: "direct", participants: [{ id: seat.id, role: "assistant", roleLabel: "Assistant", duty: "", connectionId, provider: "", model, effort }] });
  return { connectionId, conversationId };
}
