// The relay (H6, every AI uses every tool, D267): the app's own tools, the
// same ones Claude Code is given through its "sdk" server (claude/tools.ts),
// served to ChatGPT (through Codex) and Gemini (through Antigravity) as an
// MCP server over streamable HTTP, on 127.0.0.1 only.
//
// One answer of an AI opens one registration: its own address, its own
// secret, the tools that answer may use, and the work hooks the request host
// gives that answer (requests/host.mjs, workHooks). A call is put to the same hooks as
// Claude's: first "may I?" (permit), then the tool itself (command, site,
// program), so one set of rules and the same cards serve every AI. The
// registration is closed when the answer ends; a call after that is refused.
//
// Codex is given the address and the secret for one thread only, on
// thread/start (codex/chat.ts); Antigravity in session/new (gemini/adapter.ts).
// Neither writes them to its folder (seen 13 December 2026,
// runtime/h6/probes/codex-mcp-http-1.txt, agy-mcp-http-1.txt). A command an
// AI runs cannot reach the relay: commands run in Codex's sandbox with the
// network off, and the secret is not in their environment.
//
// This file and auth/loopback.mjs are the only ones that listen. It listens
// only while a registration is open, and answers only a request that comes
// from this computer, to 127.0.0.1 at its own port by name (no other Host),
// with no Origin (no web page), on an open registration's path, with that
// registration's secret.

import { createServer } from "node:http";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { APP_SERVER, isAppTool, mcpAnswer, questionOf } from "../claude/tools.ts";

export const RELAY_HEADER = "x-hermesona-relay";
export const RELAY_SERVER = APP_SERVER;
const PREFIX = `mcp__${APP_SERVER}__`;
const MOST_BODY = 4 * 1024 * 1024;
const LOCAL = new Set(["127.0.0.1", "::ffff:127.0.0.1"]);

// A tool's name as the relay lists it (and as an AI calls it): without the
// prefix Claude Code puts before the tools of a server.
export const listedName = (app) => (String(app).startsWith(PREFIX) ? String(app).slice(PREFIX.length) : String(app));

export function createRelay({ log = () => {} } = {}) {
  const open = new Map();
  let server = null;
  let port = 0;
  let starting = null;

  function stopIfIdle() {
    if (open.size > 0 || server === null || starting !== null) return;
    const gone = server;
    server = null;
    port = 0;
    gone.close();
    gone.closeAllConnections?.();
  }

  function ensure() {
    if (server !== null) return Promise.resolve();
    starting ??= new Promise((resolve, reject) => {
      const made = createServer((request, response) => {
        handle(request, response).catch((error) => {
          log(`the relay could not answer: ${error?.message ?? error}`);
          if (!response.headersSent) response.writeHead(500).end();
          else response.end();
        });
      });
      made.on("error", reject);
      made.listen(0, "127.0.0.1", () => {
        made.off("error", reject);
        made.on("error", (error) => log(`the relay: ${error?.message ?? error}`));
        server = made;
        port = made.address().port;
        resolve();
      });
    }).finally(() => {
      starting = null;
    });
    return starting;
  }

  async function handle(request, response) {
    const refuse = (status) => response.writeHead(status, { "content-type": "text/plain" }).end();
    if (!LOCAL.has(request.socket.remoteAddress ?? "")) return refuse(403);
    if (request.headers.host !== `127.0.0.1:${port}` || request.headers.origin !== undefined) return refuse(403);
    const id = /^\/mcp\/([A-Za-z0-9_-]{16,64})$/.exec(request.url ?? "")?.[1];
    const entry = id ? open.get(id) : undefined;
    const given = request.headers[RELAY_HEADER];
    if (!entry || typeof given !== "string" || !same(given, entry.secret)) return refuse(401);
    if (request.method === "DELETE") return refuse(200);
    if (request.method !== "POST") return refuse(405);
    const body = await readBody(request);
    if (body === null) return refuse(413);
    let message;
    try {
      message = JSON.parse(body);
    } catch {
      return refuse(400);
    }
    if (message === null || typeof message !== "object" || Array.isArray(message)) return refuse(400);
    if (message.id === undefined) return refuse(202);
    const answered = await answer(entry, message);
    response.writeHead(200, { "content-type": "application/json", "mcp-session-id": entry.id });
    response.end(JSON.stringify(answered));
  }

  // One JSON-RPC message, answered as Claude's server answers it, with the
  // run's or the chat's "may I?" first for a call.
  async function answer(entry, message) {
    const unwrap = (wrapped) => wrapped.response.response.mcp_response;
    const handlers = {
      ...(entry.hooks.command ? { command: (asked) => entry.hooks.command(asked) } : {}),
      ...(entry.hooks.site ? { site: (asked) => entry.hooks.site(asked) } : {}),
      ...(entry.hooks.program ? { program: (asked) => entry.hooks.program(asked) } : {}),
      ...(entry.hooks.browse ? { browse: (asked) => entry.hooks.browse(asked) } : {}),
      ...(entry.hooks.app ? { app: (asked) => entry.hooks.app(asked) } : {}),
      ...(entry.hooks.skill ? { skill: (asked) => entry.hooks.skill(asked) } : {}),
      ...(entry.hooks.note ? { note: (asked) => entry.hooks.note(asked) } : {}),
      ...(entry.hooks.library ? { library: (asked) => entry.hooks.library(asked) } : {}),
    };
    if (message.method === "ping") return { jsonrpc: "2.0", id: message.id, result: {} };
    if (message.method === "tools/call") {
      const params = message.params !== null && typeof message.params === "object" ? message.params : {};
      const app = `${PREFIX}${typeof params.name === "string" ? params.name.slice(0, 80) : ""}`;
      const refused = (text) => {
        log(`a call of ${app.slice(PREFIX.length) || "a tool"} through the relay was not done: ${text}`);
        return { jsonrpc: "2.0", id: message.id, result: { content: [{ type: "text", text }], isError: true } };
      };
      if (entry.closed) return refused("This answer has ended; its tools are no longer offered.");
      if (!entry.names.includes(app)) return refused("That tool is not offered here.");
      entry.calls += 1;
      let said;
      try {
        said = await entry.hooks.permit(questionOf(app, params.arguments, entry.folder));
      } catch {
        said = { allow: false, why: "The app could not check it, so it was not done." };
      }
      if (!said?.allow) return refused(said?.why ?? "Not allowed here. The app refused it.");
      if (entry.closed) return refused("This answer has ended; its tools are no longer offered.");
    }
    return unwrap(await mcpAnswer("relay", message, entry.names, handlers, entry.programs, entry.room));
  }

  return Object.freeze({
    // Opens a registration for one answer. `names` are the app's own names
    // (mcp__hermesona__...), `programs` the program tools' specs among them,
    // `hooks` the request's work hooks, `folder` the chat's or step's folder.
    async open({ names, programs = [], hooks, folder = "", room = null }) {
      const wanted = [...new Set((names ?? []).filter((name) => isAppTool(name)))];
      if (wanted.length === 0 || !hooks || typeof hooks.permit !== "function") return null;
      await ensure();
      const id = randomBytes(18).toString("base64url");
      const secret = randomBytes(32).toString("base64url");
      const entry = { id, secret, names: wanted, programs: programs.filter((tool) => wanted.includes(tool.name)), hooks, folder: String(folder ?? ""), room, closed: false, calls: 0 };
      open.set(id, entry);
      return Object.freeze({
        url: `http://127.0.0.1:${port}/mcp/${id}`,
        header: RELAY_HEADER,
        secret,
        listed: wanted.map(listedName),
        calls: () => entry.calls,
        close() {
          if (entry.closed) return;
          entry.closed = true;
          open.delete(id);
          stopIfIdle();
        },
      });
    },
    listening: () => server !== null,
    openNow: () => open.size,
    stopAll() {
      for (const entry of open.values()) entry.closed = true;
      open.clear();
      stopIfIdle();
    },
  });
}

function same(given, secret) {
  const a = Buffer.from(given);
  const b = Buffer.from(secret);
  return a.length === b.length && timingSafeEqual(a, b);
}

function readBody(request) {
  return new Promise((resolve) => {
    const parts = [];
    let size = 0;
    let over = false;
    request.on("data", (chunk) => {
      size += chunk.length;
      if (size > MOST_BODY) over = true;
      else parts.push(chunk);
    });
    request.on("end", () => resolve(over ? null : Buffer.concat(parts).toString("utf8")));
    request.on("error", () => resolve(null));
  });
}
