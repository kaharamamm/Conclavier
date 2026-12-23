// A stand-in for Antigravity CLI's ACP server ("agy acp"), for the tests
// only. It speaks the part of the Agent Client Protocol the Gemini adapter
// uses, over its standard input and output, and reaches nothing.
//
// What it does is read from scenario.json in the folder it is given as
// --gemini-dir; everything it is sent is written to received.jsonl there.

import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";

const args = process.argv.slice(2);
const dir = args[args.indexOf("--gemini-dir") + 1];
const scenarioFile = join(dir, "scenario.json");
const scenario = existsSync(scenarioFile) ? JSON.parse(readFileSync(scenarioFile, "utf8")) : {};
const write = (message) => process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
const update = (sessionId, body) => write({ method: "session/update", params: { sessionId, update: body } });
appendFileSync(join(dir, "received.jsonl"), `${JSON.stringify({ args })}\n`);

// (D362) One that does not end when its input is closed.
if (scenario.lingers) setInterval(() => {}, 1_000);

let next = 1000;
const waiting = new Map();
let held = null;

function ask(method, params) {
  next += 1;
  const id = next;
  write({ id, method, params });
  return new Promise((resolve) => waiting.set(id, resolve));
}

async function prompt(id, params) {
  const sessionId = params.sessionId;
  if (scenario.error) return write({ id, error: { code: -32603, message: scenario.error } });
  if (scenario.askPermission) {
    const answer = await ask("session/request_permission", { sessionId, toolCall: { toolCallId: "t1", title: "Run a command" }, options: [{ optionId: "allow", name: "Allow", kind: "allow_once" }] });
    appendFileSync(join(dir, "received.jsonl"), `${JSON.stringify({ permissionAnswer: answer })}\n`);
  }
  // (H4) Tool calls of a step, each asked as agy 1.0 was seen to ask
  // (runtime/h4/probes/agy-tools-1.txt), and done only on "allow".
  const told = [];
  for (const [index, call] of (scenario.toolAsks ?? []).entries()) {
    const toolCallId = `tool-${index + 1}`;
    // (D267) A call may name its tool and give its own raw input, as
    // call_mcp_tool does (runtime/h6/probes/agy-mcp-http-1.txt).
    const raw = call.raw ?? (call.path ? { Path: call.path } : {});
    const answer = await ask("session/request_permission", { sessionId, toolCall: { toolCallId, ...(call.name ? { name: call.name } : {}), kind: call.kind, title: call.title ?? call.kind, locations: call.path ? [{ path: call.path }] : [], rawInput: raw }, options: [{ optionId: "allow", name: "Allow", kind: "allow_once" }, { optionId: "deny", name: "Deny", kind: "reject_once" }] });
    appendFileSync(join(dir, "received.jsonl"), `${JSON.stringify({ permissionAnswer: answer })}\n`);
    const chosen = answer?.outcome?.optionId ?? answer?.outcome?.outcome;
    told.push(`${call.kind}:${chosen}`);
    if (chosen === "allow") {
      const done = { sessionUpdate: "tool_call_update", toolCallId, ...(call.name ? { name: call.name } : {}), kind: call.kind, title: call.title ?? call.kind, status: "completed", locations: call.path ? [{ path: `/${call.path.replaceAll("\\", "/")}` }] : [], rawInput: raw };
      update(sessionId, done);
      update(sessionId, done);
    }
  }
  if (told.length > 0) update(sessionId, { sessionUpdate: "agent_message_chunk", messageId: "m0", content: { type: "text", text: `${told.join("; ")}. ` } });
  for (const piece of scenario.chunks ?? ["Hello", " there"]) update(sessionId, { sessionUpdate: "agent_message_chunk", messageId: "m1", content: { type: "text", text: piece } });
  update(sessionId, { sessionUpdate: "usage_update", used: 10, size: 100, _meta: { antigravity: { turnUsage: { inputTokens: 120, outputTokens: 7, totalTokens: 127 } } } });
  if (scenario.hang) {
    held = { id, sessionId };
    return;
  }
  if (scenario.die) process.exit(3);
  write({ id, result: { stopReason: scenario.stopReason ?? "end_turn" } });
}

createInterface({ input: process.stdin }).on("line", (line) => {
  if (line.trim() === "") return;
  const message = JSON.parse(line);
  appendFileSync(join(dir, "received.jsonl"), `${line}\n`);
  if (message.method === undefined && waiting.has(message.id)) {
    waiting.get(message.id)(message.result ?? { error: message.error });
    waiting.delete(message.id);
    return;
  }
  const { id, method, params } = message;
  if (method === "initialize") return write({ id, result: { protocolVersion: scenario.protocolVersion ?? 1, agentCapabilities: {}, authMethods: [] } });
  if (method === "session/new") {
    if (scenario.unauthenticated) return write({ id, error: { code: -32000, message: "Authentication required" } });
    return write({
      id,
      result: {
        sessionId: "ses-1",
        modes: { currentModeId: scenario.mode ?? "default", availableModes: [{ id: "default" }, { id: "accept_edits" }] },
        configOptions: [
          { id: "model", currentValue: "gemini-4-neon", options: [{ value: "gemini-4-neon" }, { value: "gemini-4-carbon" }, { value: "gemini-pro-orchestrator" }, { value: "claude-opus-5-5" }] },
          { id: "thought_level", currentValue: "high", options: [{ value: "low" }, { value: "high" }] },
        ],
        _meta: scenario.noTier ? {} : { antigravity: { tier: { name: "Google AI Pro", id: "g1-pro-tier" } } },
      },
    });
  }
  // (D362) Slow to set the model or the thinking level.
  if (method === "session/set_config_option" && scenario.slowOptionMs) return void setTimeout(() => write({ id, result: {} }), scenario.slowOptionMs);
  if (method === "session/set_mode" || method === "session/set_config_option" || method === "session/close") return write({ id, result: {} });
  if (method === "session/prompt") return void prompt(id, params);
  if (method === "session/cancel") {
    if (scenario.ignoreCancel) return;
    const answer = held;
    held = null;
    if (!answer) return;
    // (D362) One that takes a moment to stop.
    if (scenario.stopsAfterMs) {
      return void setTimeout(() => {
        appendFileSync(join(dir, "received.jsonl"), `${JSON.stringify({ method: "(stopped)" })}\n`);
        write({ id: answer.id, result: { stopReason: "cancelled" } });
      }, scenario.stopsAfterMs);
    }
    write({ id: answer.id, result: { stopReason: "cancelled" } });
    return;
  }
  if (id !== undefined) write({ id, error: { code: -32601, message: "not here" } });
});
