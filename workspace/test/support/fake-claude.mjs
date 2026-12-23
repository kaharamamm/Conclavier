// A stand-in for Claude Code's printing mode, for the tests of
// src/claude/adapter.ts. It is started by Node with its arguments as
//   fake-claude.mjs <mode> <log file> <Claude Code's own arguments...>
// It reaches nothing. It answers the first question with an account the mode
// says, and a message with what the mode says, the way Claude Code 2.1.330
// was seen to print them (stream-json, one object a line). Everything it is
// given, and its arguments, are written to the log file, one JSON a line.
//
// Modes: ok, apikey, signedout, other, old, init_key, init_tools, broke,
// limit, paid, differs, slow, vanish, refuse, garbage, and (H4) tools: it
// starts with the tools of its --tools argument, asks about each path in the
// lines "ASK <Tool> <path>" of its message as Claude Code 2.1.330
// asks the host, and answers with what it was told. (H8, D345) key, key_refused
// and key_costly: on the key in its environment where it was given one, else
// on the plan; it answers with what it cost, refuses the key, or goes on
// using tokens and never ends.

import { appendFileSync } from "node:fs";
import { createInterface } from "node:readline";

const [mode, logFile, ...args] = process.argv.slice(2);
const log = (what) => appendFileSync(logFile, `${JSON.stringify(what)}\n`);
const say = (what) => process.stdout.write(`${JSON.stringify(what)}\n`);
log({ args, cwd: process.cwd(), env: Object.keys(process.env).sort() });

const account = {
  ok: { tokenSource: "claude.ai", subscriptionType: "Claude Max", email: "person@example.invalid", organization: "Somebody's Organization", apiProvider: "firstParty" },
  apikey: { apiKeySource: "ANTHROPIC_API_KEY", apiProvider: "firstParty" },
  signedout: { tokenSource: "none", apiProvider: "firstParty" },
  other: { subscriptionType: "Claude Max", apiProvider: "bedrock" },
}[mode] ?? { tokenSource: "claude.ai", subscriptionType: "Claude Max", email: "person@example.invalid", apiProvider: "firstParty" };

const onKey = mode.startsWith("key") && Boolean(process.env.ANTHROPIC_API_KEY);
if (onKey) for (const name of Object.keys(account)) delete account[name];
if (onKey) Object.assign(account, { apiKeySource: "ANTHROPIC_API_KEY", apiProvider: "firstParty" });

const models = [
  { value: "default", resolvedModel: "claude-opus-5-5", displayName: "Default (recommended)", supportsEffort: true, supportedEffortLevels: ["low", "medium", "high"] },
  { value: "sonnet", resolvedModel: "claude-sonnet-5-5", displayName: "Sonnet", supportsEffort: true, supportedEffortLevels: ["low", "medium", "high"] },
  { value: "opus", resolvedModel: "claude-opus-5-5", displayName: "Opus", supportsEffort: true, supportedEffortLevels: ["low", "medium", "high", "xhigh", "max"] },
  { value: "haiku", resolvedModel: "claude-haiku-5-5", displayName: "Haiku", supportsEffort: false },
];

const init = (over = {}) => ({ type: "system", subtype: "init", session_id: "fake-session-1", model: "claude-opus-5-5", apiKeySource: onKey ? "ANTHROPIC_API_KEY" : "none", tools: [], mcp_servers: [], permissionMode: "default", claude_code_version: "2.1.330", ...over });
const delta = (text) => ({ type: "stream_event", event: { type: "content_block_delta", index: 0, delta: { type: "text_delta", text } }, parent_tool_use_id: null });
const start = { type: "stream_event", event: { type: "message_start", message: { model: "claude-opus-5-5", usage: { input_tokens: 3 } } }, parent_tool_use_id: null };
const usage = { input_tokens: 12, cache_read_input_tokens: 100, cache_creation_input_tokens: 20, output_tokens: 7 };
const result = (text, over = {}) => ({ type: "result", subtype: "success", is_error: false, result: text, stop_reason: "end_turn", usage, ...over });

const given = args.includes("--tools") ? args[args.indexOf("--tools") + 1].split(",").filter(Boolean) : [];
const asks = [];
const told = [];
let asked = 0;
function askNext() {
  if (asked >= asks.length) {
    say(start);
    say(delta(told.join("; ")));
    return say(result(told.join("; ")));
  }
  const [tool, path] = asks[asked];
  asked += 1;
  const input = tool === "WebSearch" ? { query: path } : tool === "Glob" ? { pattern: path } : { file_path: path };
  say({ type: "control_request", request_id: `req-${asked}`, request: { subtype: "can_use_tool", tool_name: tool, input, decision_reason_rule_source: "flagSettings", tool_use_id: `toolu_${asked}` } });
}

function answer(message) {
  switch (mode) {
    case "tools": {
      const content = message.message?.content;
      const body = Array.isArray(content) ? content.map((part) => part.text ?? "").join("") : String(content ?? "");
      for (const line of body.split("\n")) {
        const found = /^ASK (\w+) (.+)$/.exec(line.trim());
        if (found) asks.push([found[1], found[2]]);
      }
      say(init({ tools: given }));
      return askNext();
    }
    case "key":
      say(init());
      say(start);
      say(delta("Hello"));
      return say(result("Hello", { total_cost_usd: 0.25 }));
    case "key_refused":
      say(init());
      say({ type: "assistant", error: "authentication_failed", message: { content: [{ type: "text", text: "Invalid API key sk-ant-...cdef" }] }, parent_tool_use_id: null });
      return say(result("Invalid API key sk-ant-...cdef", { subtype: "error_during_execution", is_error: true, total_cost_usd: 0 }));
    case "key_costly":
      say(init());
      say({ type: "stream_event", event: { type: "message_start", message: { id: "msg_1", model: "claude-opus-5-5", usage: { input_tokens: 4_000_000, output_tokens: 1 } } }, parent_tool_use_id: null });
      say(delta("Working"));
      return setInterval(() => {}, 1_000);
    case "init_key":
      return say(init({ apiKeySource: "ANTHROPIC_API_KEY" }));
    case "init_tools":
      return say(init({ tools: ["Bash"] }));
    case "broke":
      say(init());
      say(start);
      say(delta("Hel"));
      say({ type: "stream_event", event: { type: "message_stop" }, abandoned_blocks: { count: 1 }, parent_tool_use_id: null });
      say({ type: "system", subtype: "api_retry", attempt: 1 });
      say(start);
      say(delta("Hello again"));
      return say(result("Hello again"));
    case "limit":
      say(init());
      say({ type: "assistant", error: "rate_limit", message: { content: [{ type: "text", text: "API Error: Request rejected (429)" }] }, parent_tool_use_id: null });
      return say(result("API Error: Request rejected (429)", { subtype: "error_during_execution", is_error: true }));
    case "paid":
      say(init());
      say(start);
      say({ type: "rate_limit_event", rate_limit_info: { status: "allowed_warning", rateLimitType: "five_hour", isUsingOverage: true, resetsAt: 4_102_444_800 } });
      say(delta("This would be paid for"));
      return say(result("This would be paid for"));
    case "differs":
      say(init());
      say(start);
      say(delta("One thing"));
      return say(result("Another thing"));
    case "narrates":
      say(init());
      say(start);
      say(delta("First I look."));
      say(start);
      say(start);
      say(delta("It is "));
      say(delta("done."));
      return say(result("It is done."));
    // A last message of two texts, of which only the second is reported at the end.
    case "two_blocks":
      say(init());
      say(start);
      say(delta("The first part.\n\n"));
      say({ ...delta("The second"), event: { ...delta("The second").event, index: 1 } });
      say({ ...delta(" part."), event: { ...delta(" part.").event, index: 1 } });
      return say(result("The second part."));
    case "refuse":
      say(init());
      say(start);
      return say(result("", { stop_reason: "refusal" }));
    case "slow":
      say(init());
      say(start);
      say(delta("Thinking"));
      // And then nothing more, until it is ended.
      return setInterval(() => {}, 1_000);
    case "vanish":
      say(init());
      say(start);
      say(delta("Gone"));
      return process.exit(3);
    case "garbage":
      process.stdout.write("this is not json\n{\"type\":\n");
      say(init());
      say(start);
      say(delta("Fine"));
      return say(result("Fine"));
    default:
      say(init());
      say({ type: "system", subtype: "status", status: "requesting" });
      say(start);
      say(delta("Hello"));
      say(delta(" there"));
      say({ type: "stream_event", event: { type: "message_stop" }, parent_tool_use_id: null });
      say({ type: "assistant", message: { content: [{ type: "text", text: "Hello there" }] }, parent_tool_use_id: null });
      return say(result("Hello there"));
  }
}

const lines = createInterface({ input: process.stdin });
lines.on("line", (line) => {
  let message;
  try {
    message = JSON.parse(line);
  } catch {
    return;
  }
  log({ in: message });
  if (message.type === "control_request" && message.request?.subtype === "initialize") {
    say({
      type: "control_response",
      response: {
        subtype: "success",
        request_id: message.request_id,
        response: { claude_code_version: mode === "old" ? "2.1.200" : "2.1.330", current_permission_mode: "default", account, models },
      },
    });
  } else if (message.type === "control_response" && mode === "tools") {
    const answer = message.response?.response ?? {};
    told.push(`${asks[asked - 1][0]}:${answer.behavior}${answer.behavior === "deny" ? `(${answer.message})` : ""}`);
    askNext();
  } else if (message.type === "user") answer(message);
});
// Like Claude Code: once its input has closed and it has answered, it ends.
lines.on("close", () => {
  if (mode !== "slow" && mode !== "key_costly") setTimeout(() => process.exit(0), 20);
});
