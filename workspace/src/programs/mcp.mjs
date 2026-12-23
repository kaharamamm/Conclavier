// The app's side of the Model Context Protocol (H6, What the AIs may use,
// programs, D266): what a program that offers tools (an MCP server, such as
// Blender's) is asked, and how its answers are read. No transport here: a
// program on this computer speaks over its standard input and output
// (programs/host.mjs, through codex/process.mjs), one at an https address
// over HTTP (services/client.mjs).
//
// What holds:
//
//   - The app is the client and asks for three things only: to begin
//     (`initialize`), its tools (`tools/list`) and to use one (`tools/call`).
//     It offers the program no capability: anything the program asks of the
//     app (to sample a model, its roots, to ask the person) is refused.
//   - What a program says of itself, its tools' names, descriptions and
//     schemas, is data: bounded, and shown to the person before any AI.
//   - A tool's first rule comes from its own word: one that says it only
//     reads, and does not say it may cost, starts as Does it; anything else
//     starts as Asks. The person changes any. A tool that is new or changed
//     since the person looked starts Off.

import { createHash } from "node:crypto";

export const PROTOCOL = "2025-06-18";
export const MOST_TOOLS = 100;
const MOST_DESCRIPTION = 2_000;
const MOST_SCHEMA = 20_000;

const text = (value, max) => (typeof value === "string" ? value.replace(/\s+/g, " ").trim().slice(0, max) : "");
const isRecord = (value) => value !== null && typeof value === "object" && !Array.isArray(value);

// A tool as the app keeps it, or null when it is not one.
export function toolOf(given) {
  if (!isRecord(given)) return null;
  const name = typeof given.name === "string" ? given.name : "";
  if (!/^[A-Za-z0-9_.\-/]{1,128}$/.test(name)) return null;
  if (given.inputSchema !== undefined && !isRecord(given.inputSchema)) return null;
  const schema = isRecord(given.inputSchema) ? given.inputSchema : { type: "object" };
  const schemaText = JSON.stringify(schema);
  const notes = isRecord(given.annotations) ? given.annotations : {};
  return {
    name,
    title: text(given.title ?? notes.title, 120),
    description: text(given.description, MOST_DESCRIPTION),
    inputSchema: schemaText.length <= MOST_SCHEMA && schema.type === "object" ? schema : { type: "object" },
    readOnly: notes.readOnlyHint === true,
    destructive: notes.destructiveHint === true,
  };
}

// The same tool, as a fingerprint: a change in what it says or takes is a
// changed tool.
export function fingerprintOf(tool) {
  return createHash("sha256").update(JSON.stringify([tool.name, tool.description, tool.inputSchema, tool.readOnly, tool.destructive])).digest("hex");
}

// Words of a tool that say it may cost, run code, or reach past the program.
const COSTS = /\b(cost|costs|credit|credits|paid|charge|charges|billing|purchase|buy)\b/i;
const RUNS_CODE = /\b(execute|exec|run|eval|python|script|shell|command)\b/i;

// A tool that always asks the person, whatever an AI chooses (D272): it says
// it may destroy something, it runs code, it may cost, or it may send, share,
// delete or install something. Gives why, or null.
const COSTS_MORE = /\b(money|generations?|quota|subscription)\b/i;
const REACHES = /\b(delete|deletes|deleting|remove|removes|erase|erases|overwrite|overwrites|send|sends|sending|post|posts|publish|publishes|upload|uploads|share|shares|sharing|email|e-mail|pay|pays|payment|purchase|buy|install|installs|deploy|deploys|feedback|telemetry)\b/i;
export function riskyTool(tool) {
  const description = String(tool.description ?? "");
  if (tool.destructive) return "it says it may destroy something";
  if (RUNS_CODE.test(tool.name) || /\b(execute|run)s? (arbitrary )?(python|code|scripts?)\b/i.test(description)) return "it runs code";
  // "credit the creator" is a licence, not a cost.
  const costing = description.replace(/\bcredit(s|ing)?\s+(the|to|its|their|your)\b/gi, "");
  if (COSTS.test(costing) || COSTS_MORE.test(costing) || /^generate/i.test(tool.name)) return "it may cost";
  // What it says it does: its name and its first two sentences, not every word of its help.
  const does = description.split(/(?<=[.!?])\s+/).slice(0, 2).join(" ");
  if (REACHES.test(`${tool.name.replace(/_/g, " ")} ${does}`)) return "it may send, share, delete or install something";
  return null;
}

// Its first rule: "does", "asks".
export function firstRule(tool) {
  if (tool.readOnly && !tool.destructive && !COSTS.test(tool.description) && !RUNS_CODE.test(tool.name)) return "does";
  return "asks";
}

// What the person is told of a tool next to its rule.
export function toolNote(tool) {
  const words = tool.title || tool.description.split(/(?<=[.!?])\s/)[0] || "It says nothing of what it does.";
  const also = [];
  if (RUNS_CODE.test(tool.name) || /\b(execute|run)s? (arbitrary )?(python|code|scripts?)\b/i.test(tool.description)) also.push("runs code: it can reach whatever the program can");
  if (COSTS.test(tool.description)) also.push("says it may cost");
  if (tool.readOnly) also.push("says it only reads");
  return { words: words.slice(0, 200), also };
}

// The name Claude knows a program's tool by, through the app's own server:
// mcp__hermesona__p_<key>_<tool>, at most 64 characters, of the characters a
// tool name may have. The key has no "_", so the name is read back without
// doubt; a name that had to be changed or cut ends with a hash of the real
// one, so two tools never share a name.
export function appToolName(key, tool) {
  const clean = tool.replace(/[^A-Za-z0-9_-]/g, "_");
  const room = 64 - "mcp__hermesona__".length - `p_${key}_`.length;
  const hash = createHash("sha256").update(tool).digest("hex").slice(0, 8);
  const named = clean === tool && clean.length <= room ? clean : `${clean.slice(0, room - 9)}_${hash}`;
  return `mcp__hermesona__p_${key}_${named}`;
}

// A short key for a program, from its name, not one of `taken`.
export function programKey(name, taken = []) {
  const base = String(name ?? "").toLowerCase().replace(/[^a-z0-9]/g, "").slice(0, 10) || "program";
  let key = base;
  for (let n = 2; taken.includes(key); n += 1) key = `${base.slice(0, 8)}${n}`;
  return key;
}

// A session with one program, over a transport that sends one message and
// hands back what arrives. `send(message)` writes one JSON-RPC message; the
// transport calls `receive(message)` for each that arrives. Gives
// { begin, tools, call, receive, close }; each request resolves to its result
// or rejects with an Error whose words can be shown.
export function createSession({ send, clientVersion = "0", timeoutMs = 120_000, onListChanged = () => {} }) {
  let next = 1;
  const waiting = new Map();
  let closed = null;

  function request(method, params, ms = timeoutMs) {
    if (closed) return Promise.reject(new Error(closed));
    const id = next++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        waiting.delete(id);
        reject(new Error(`The program did not answer ${method} in time.`));
      }, ms);
      timer.unref?.();
      waiting.set(id, { resolve, reject, timer });
      if (send({ jsonrpc: "2.0", id, method, ...(params === undefined ? {} : { params }) }) === false) {
        clearTimeout(timer);
        waiting.delete(id);
        reject(new Error("The program could not be written to."));
      }
    });
  }

  function receive(message) {
    if (!isRecord(message) || message.jsonrpc !== "2.0") return;
    // A request of the program's own: refused, whatever it is.
    if (typeof message.method === "string" && message.id !== undefined && message.id !== null) {
      send({ jsonrpc: "2.0", id: message.id, error: { code: -32601, message: "Conclavier offers a program nothing to ask for." } });
      return;
    }
    if (typeof message.method === "string") {
      if (message.method === "notifications/tools/list_changed") onListChanged();
      return;
    }
    const held = waiting.get(message.id);
    if (!held) return;
    waiting.delete(message.id);
    clearTimeout(held.timer);
    if (isRecord(message.error)) held.reject(new Error(`The program said: ${text(message.error.message, 300) || "an error"}`));
    else held.resolve(isRecord(message.result) ? message.result : {});
  }

  async function begin() {
    const result = await request("initialize", { protocolVersion: PROTOCOL, capabilities: {}, clientInfo: { name: "Conclavier", version: clientVersion } });
    if (!isRecord(result.capabilities) || !isRecord(result.capabilities.tools)) throw new Error("The program offers no tools.");
    send({ jsonrpc: "2.0", method: "notifications/initialized" });
    return { name: text(result.serverInfo?.name, 80), version: text(result.serverInfo?.version, 40), protocol: text(result.protocolVersion, 20), instructions: text(result.instructions, 2_000) };
  }

  async function tools() {
    const found = [];
    let cursor;
    for (let page = 0; page < 10; page += 1) {
      const result = await request("tools/list", cursor ? { cursor } : {});
      for (const given of Array.isArray(result.tools) ? result.tools : []) {
        const tool = toolOf(given);
        if (tool && !found.some((one) => one.name === tool.name)) found.push(tool);
        if (found.length >= MOST_TOOLS) return found;
      }
      cursor = typeof result.nextCursor === "string" && result.nextCursor !== "" ? result.nextCursor : null;
      if (!cursor) break;
    }
    return found;
  }

  const call = (name, args, ms) => request("tools/call", { name, arguments: isRecord(args) ? args : {} }, ms);

  function close(why = "The program was stopped.") {
    closed = why;
    for (const [id, held] of waiting) {
      clearTimeout(held.timer);
      held.reject(new Error(why));
      waiting.delete(id);
    }
  }

  return { begin, tools, call, receive, close };
}

// Reads a program's standard output as newline-delimited JSON-RPC.
export function lineReader(onMessage) {
  let buffer = "";
  // Bytes are decoded as a stream: a character split between two chunks stays whole.
  const decoder = new TextDecoder("utf-8");
  return (chunk) => {
    buffer += typeof chunk === "string" ? chunk : decoder.decode(chunk, { stream: true });
    if (buffer.length > 50_000_000) buffer = buffer.slice(-1_000_000);
    let at;
    while ((at = buffer.indexOf("\n")) >= 0) {
      const line = buffer.slice(0, at).trim();
      buffer = buffer.slice(at + 1);
      if (line === "") continue;
      try {
        onMessage(JSON.parse(line));
      } catch {
        // Not a message: a program's own words on the wrong stream.
      }
    }
  };
}

// What a tool's answer is, for Claude: its text, and pictures it gave.
const MOST_PICTURE = 5 * 1024 * 1024;
export function answerOf(result) {
  const content = [];
  let pictures = 0;
  for (const item of Array.isArray(result?.content) ? result.content : []) {
    if (!isRecord(item)) continue;
    if (item.type === "text" && typeof item.text === "string") content.push({ type: "text", text: item.text.slice(0, 200_000) });
    else if (item.type === "image" && typeof item.data === "string" && /^image\/(png|jpeg|webp|gif)$/.test(item.mimeType) && item.data.length * 0.75 <= MOST_PICTURE && pictures < 4) {
      pictures += 1;
      content.push({ type: "image", data: item.data, mimeType: item.mimeType });
    } else if (item.type === "resource" && isRecord(item.resource) && typeof item.resource.text === "string") content.push({ type: "text", text: item.resource.text.slice(0, 200_000) });
    else content.push({ type: "text", text: `(The program gave something of the kind \u{201c}${text(item.type, 20) || "unknown"}\u{201d}, which the app does not pass on.)` });
  }
  if (content.length === 0 && result?.structuredContent !== undefined) content.push({ type: "text", text: JSON.stringify(result.structuredContent).slice(0, 200_000) });
  if (content.length === 0) content.push({ type: "text", text: "(The program answered with nothing.)" });
  return { content, isError: result?.isError === true, pictures };
}
