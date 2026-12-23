// JSON-RPC over the lines of a process, as Codex's app-server speaks it.
//
// One message per line, JSON-RPC 2.0 with the "jsonrpc" header left out
// (developers' documentation, "Protocol"). Three kinds come in:
//
//   a response    { id, result } or { id, error }, to a request of ours
//   a request     { id, method, params }, which the server sends and we must
//                 answer exactly once
//   a notification{ method, params }, which needs no answer
//
// What this file holds to:
//
//   - A line is bounded. One that is longer than the limit is a fault of the
//     stream, and the caller is told so; nothing of it is read.
//   - A line that is not one of the three kinds is not used.
//   - Each request of ours waits a bounded time for its answer.
//   - Each request of the server's is answered once, and only once. A second
//     answer to the same id is refused here, before it is written.
//
// No process in here: it is given a way to write, and is handed what was read.

const systemTimers = {
  setTimeout(work, ms) {
    const timer = setTimeout(work, ms);
    timer.unref?.();
    return timer;
  },
  clearTimeout: (timer) => clearTimeout(timer),
};

export class RpcError extends Error {
  constructor(kind, message, more = {}) {
    super(message);
    this.name = "RpcError";
    this.kind = kind;
    Object.assign(this, more);
  }
}

const isId = (value) => (typeof value === "number" && Number.isSafeInteger(value)) || (typeof value === "string" && value.length > 0 && value.length <= 200);
const isMethod = (value) => typeof value === "string" && /^[A-Za-z0-9_./-]{1,120}$/.test(value);

// Splits a stream of text into lines, with a bound on each. `onLine` gets a
// whole line; `onFault` is told once if a line runs past the bound.
export function lineReader({ maxBytes, onLine, onFault }) {
  let pending = "";
  let faulted = false;
  return {
    push(chunk) {
      if (faulted) return;
      pending += typeof chunk === "string" ? chunk : chunk.toString("utf8");
      for (;;) {
        const end = pending.indexOf("\n");
        if (end === -1) break;
        const line = pending.slice(0, end).replace(/\r$/, "");
        pending = pending.slice(end + 1);
        if (Buffer.byteLength(line, "utf8") > maxBytes) {
          faulted = true;
          onFault("line_too_long");
          return;
        }
        if (line.trim() !== "") onLine(line);
      }
      if (Buffer.byteLength(pending, "utf8") > maxBytes) {
        faulted = true;
        pending = "";
        onFault("line_too_long");
      }
    },
  };
}

// Reads one line into a message, or null.
export function readMessage(line) {
  let message;
  try {
    message = JSON.parse(line);
  } catch {
    return null;
  }
  if (message === null || typeof message !== "object" || Array.isArray(message)) return null;
  const hasId = Object.hasOwn(message, "id");
  if (hasId && !isId(message.id)) return null;
  if (Object.hasOwn(message, "method")) {
    if (!isMethod(message.method)) return null;
    const params = message.params === undefined ? {} : message.params;
    if (params === null || typeof params !== "object") return null;
    return hasId ? { kind: "request", id: message.id, method: message.method, params } : { kind: "notification", method: message.method, params };
  }
  if (!hasId) return null;
  if (Object.hasOwn(message, "error")) {
    const error = message.error;
    if (error === null || typeof error !== "object") return null;
    return { kind: "error", id: message.id, error: { code: Number.isInteger(error.code) ? error.code : null, message: typeof error.message === "string" ? error.message.slice(0, 2_000) : "", data: error.data ?? null } };
  }
  if (Object.hasOwn(message, "result")) return { kind: "result", id: message.id, result: message.result };
  return null;
}

// The connection over one process's lines.
//
//   write(text)          writes one line; returns false if it could not
//   onRequest(message)   a request of the server's
//   onNotification(m)    a notification
export function createRpc({ write, onRequest = () => {}, onNotification = () => {}, timers = systemTimers, log = () => {} }) {
  let next = 0;
  const waiting = new Map();
  // The server's requests that have not been answered yet.
  const open = new Set();
  let closed = null;
  let ignored = 0;

  function send(message) {
    if (closed) return false;
    let text;
    try {
      text = JSON.stringify(message);
    } catch {
      return false;
    }
    return write(`${text}\n`) !== false;
  }

  function take(message) {
    if (closed) return;
    if (message === null) {
      ignored += 1;
      return;
    }
    if (message.kind === "result" || message.kind === "error") {
      const entry = waiting.get(message.id);
      if (!entry) {
        // An answer to nothing we asked, or to something already given up on.
        ignored += 1;
        return;
      }
      waiting.delete(message.id);
      timers.clearTimeout(entry.timer);
      if (message.kind === "result") entry.resolve(message.result);
      else entry.reject(new RpcError("server", message.error.message || `${entry.method} was refused.`, { code: message.error.code, data: message.error.data, method: entry.method }));
      return;
    }
    if (message.kind === "request") {
      const key = JSON.stringify(message.id);
      if (open.has(key)) {
        // The same question twice while the first is open: the second is not a
        // question of its own. It is refused, and the first stays as it was.
        log(`the server asked again with an id that is still open (${message.method})`);
        writeError(message.id, -32600, "Conclavier refused this request: its id is already waiting for an answer.");
        return;
      }
      open.add(key);
      try {
        onRequest(message);
      } catch (error) {
        log(`a server request could not be handled: ${error?.message ?? error}`);
      }
      return;
    }
    try {
      onNotification(message);
    } catch (error) {
      log(`a notification could not be handled: ${error?.message ?? error}`);
    }
  }

  function writeError(id, code, message) {
    return send({ id, error: { code, message } });
  }

  return {
    // One line, as it was read.
    line(text) {
      take(readMessage(text));
    },

    // A request of ours. Resolves to its result, or rejects with an RpcError:
    // "server" (it answered with an error), "timeout", or "closed". `params`
    // null sends none, for a request that takes none.
    request(method, params = {}, { timeoutMs }) {
      if (closed) return Promise.reject(new RpcError("closed", closed, { method }));
      next += 1;
      const id = next;
      return new Promise((resolve, reject) => {
        const timer = timers.setTimeout(() => {
          waiting.delete(id);
          reject(new RpcError("timeout", `${method} was not answered in time.`, { method }));
        }, timeoutMs);
        waiting.set(id, { resolve, reject, timer, method });
        if (!send(params === null ? { method, id } : { method, id, params })) {
          waiting.delete(id);
          timers.clearTimeout(timer);
          reject(new RpcError("closed", "The process could not be written to.", { method }));
        }
      });
    },

    notify(method, params = {}) {
      return send({ method, params });
    },

    // The answer to one of the server's requests: a result, or an error. Once.
    // Returns whether it was written.
    answer(id, { result = undefined, error = undefined }) {
      const key = JSON.stringify(id);
      if (!open.has(key)) return false;
      open.delete(key);
      return error ? writeError(id, error.code ?? -32603, error.message ?? "Refused.") : send({ id, result });
    },

    // Whether a request of the server's is still waiting for its answer.
    isOpen: (id) => open.has(JSON.stringify(id)),
    // The server said it no longer waits (serverRequest/resolved): it is not answered.
    forget: (id) => open.delete(JSON.stringify(id)),

    // Nothing more is sent or read. Every request of ours that waits is told why.
    close(reason) {
      if (closed) return;
      closed = reason;
      for (const [id, entry] of waiting) {
        timers.clearTimeout(entry.timer);
        entry.reject(new RpcError("closed", reason, { method: entry.method }));
        waiting.delete(id);
      }
      open.clear();
    },
    get closed() {
      return closed;
    },
    ignored: () => ignored,
  };
}
