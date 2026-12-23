// An Electron app's debugging port (H7, seeing the running app, D285): the
// one file that reaches a program on this computer. It asks only
// http://127.0.0.1:<port>/json/list, and opens only a WebSocket that address
// names on 127.0.0.1: never another address, never a name that a resolver
// answers. The port is the one the app itself printed it listens on.

// The first page of a program's debugging port, over a WebSocket: what an
// Electron app started with --remote-debugging-port offers on 127.0.0.1.
export async function connectPort(port, { fetchImpl = globalThis.fetch, Socket = globalThis.WebSocket, waitMs = 60_000, clock = () => Date.now(), stopped = () => false } = {}) {
  if (!Number.isInteger(port) || port < 1 || port > 65_535) return null;
  const until = clock() + waitMs;
  let target = null;
  while (!target && clock() < until && !stopped()) {
    try {
      const list = await (await fetchImpl(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(2_000) })).json();
      target = (Array.isArray(list) ? list : []).find((one) => one?.type === "page" && typeof one.webSocketDebuggerUrl === "string" && /^ws:\/\/127\.0\.0\.1:\d+\//.test(one.webSocketDebuggerUrl)) ?? null;
    } catch {
      // Not up yet.
    }
    if (!target) await settle(500);
  }
  if (!target) return null;
  const socket = new Socket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    socket.onopen = resolve;
    socket.onerror = () => reject(new Error("The app's debugging channel did not open."));
  });
  let id = 0;
  const waiting = new Map();
  const handlers = [];
  socket.onmessage = (event) => {
    let message;
    try {
      message = JSON.parse(String(event.data));
    } catch {
      return;
    }
    if (message.id && waiting.has(message.id)) {
      const { resolve, reject } = waiting.get(message.id);
      waiting.delete(message.id);
      if (message.error) reject(new Error(String(message.error.message ?? "the app refused it")));
      else resolve(message.result ?? {});
    } else if (message.method) for (const handler of handlers) handler(message.method, message.params ?? {});
  };
  socket.onclose = () => {
    for (const { reject } of waiting.values()) reject(new Error("The app's debugging channel closed."));
    waiting.clear();
  };
  const send = (method, params = {}) =>
    new Promise((resolve, reject) => {
      if (socket.readyState !== 1) {
        reject(new Error("The app's debugging channel is closed."));
        return;
      }
      id += 1;
      waiting.set(id, { resolve, reject });
      socket.send(JSON.stringify({ id, method, params }));
    });
  return { send, onEvent: (handler) => handlers.push(handler), close: () => socket.close(), title: String(target.title ?? "") };
}
