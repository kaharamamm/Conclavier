// What Claude Code and this app say to each other, read and written as data.
// No process and no clock in here.
//
// Claude Code prints one JSON object on each line. Each is read field by
// field; one that is not understood is not used. The lines it is written are
// two: a first one that asks how it was started and with what account, which
// reaches no model, and then the conversation.

import { isNewEnough } from "./program.ts";
import { APP_SERVER, isAppTool } from "./tools.ts";

const isServer = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === "object" && !Array.isArray(value);
import { chatSystemText, partsOf } from "../chat/transcript.ts";
import type { Group, Turn, Work } from "../chat/transcript.ts";

export type Json = Readonly<Record<string, unknown>>;
export const isRecord = (value: unknown): value is Json => value !== null && typeof value === "object" && !Array.isArray(value);
const text = (value: unknown, max = 200): string => (typeof value === "string" ? value.replace(/[\x00-\x1f\x7f]/g, " ").trim().slice(0, max) : "");
const count = (value: unknown): number => (typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : 0);

export function readLine(line: string): Json | null {
  try {
    const value: unknown = JSON.parse(line);
    return isRecord(value) ? value : null;
  } catch {
    return null;
  }
}

// ---- before anything is sent -------------------------------------------------------
export const HELLO_ID = "hermesona-hello";

// Asks Claude Code how it was started. `systemPrompt` is what this app tells
// Claude about where it is. Nothing here reaches a model.
// `servers`: the app's own MCP servers of the kind "sdk" (claude/tools.ts), when it gives Claude a tool of its own.
export const helloRequest = (systemPrompt: string, servers: readonly string[] = []): Json => ({ type: "control_request", request_id: HELLO_ID, request: { subtype: "initialize", systemPrompt: [systemPrompt], ...(servers.length > 0 ? { sdkMcpServers: [...servers] } : {}) } });

export interface Model {
  model: string;
  efforts: string[] | null;
  // What the name stands for now, in words: "opus" is "Opus 5.6" (D361).
  name?: string;
}

// What this app keeps of Claude Code's answer. The answer also holds the
// account's address and organisation: they are not read.
export interface Hello {
  version: string;
  permissionMode: string;
  plan: string;
  keySource: string;
  tokenSource: string;
  provider: string;
  models: Model[];
}

export function readHello(message: Json): Hello | null {
  if (message["type"] !== "control_response" || !isRecord(message["response"])) return null;
  const outer = message["response"];
  if (outer["request_id"] !== HELLO_ID) return null;
  const said = outer["subtype"] === "success" && isRecord(outer["response"]) ? outer["response"] : {};
  const account = isRecord(said["account"]) ? said["account"] : {};
  return {
    version: text(said["claude_code_version"], 40),
    permissionMode: text(said["current_permission_mode"], 40),
    plan: text(account["subscriptionType"], 60),
    keySource: text(account["apiKeySource"], 60),
    tokenSource: text(account["tokenSource"], 60),
    provider: text(account["apiProvider"], 60),
    models: readModels(said["models"]),
  };
}

// The models the account is offered, by the names Claude Code takes. The one
// it would use by itself comes first. Its row "default" is left out: it is
// one of the others under a second name.
function readModels(value: unknown): Model[] {
  const rows = (Array.isArray(value) ? value : []).filter(isRecord).map((row) => ({
    model: text(row["value"], 120),
    means: text(row["resolvedModel"], 120),
    name: text(row["displayName"], 40),
    efforts: row["supportsEffort"] === true && Array.isArray(row["supportedEffortLevels"]) ? row["supportedEffortLevels"].map((level) => text(level, 24)).filter((level) => level !== "") : null,
  }));
  const usual = rows.find((row) => row.model === "default");
  const named = rows.filter((row) => row.model !== "" && row.model !== "default");
  const first = named.filter((row) => usual !== undefined && row.means !== "" && row.means === usual.means);
  const ordered = [...first, ...named.filter((row) => !first.includes(row))];
  return (ordered.length > 0 ? ordered : rows.filter((row) => row.model !== "")).map(({ model, efforts, name }) => ({ model, efforts, ...(/\d/.test(name) ? { name } : {}) }));
}

export interface Refusal {
  code: string;
  message: string;
}

const KEY_SENTENCE = "Claude is set to your own plan here, so nothing is sent this way.";
// How Claude Code names the key this app gives it, as it answered with a
// made-up one (Claude Code 2.1.330, 21 December 2026).
const KEY_SOURCE = "ANTHROPIC_API_KEY";
const KEY_NOT_USED: Refusal = { code: "key_not_used", message: "Claude Code did not say that it uses the API key this app gave it, so nothing was sent." };

// Why a conversation is not given to Claude Code as it answered, or null.
// Anything that is not plainly the person's own plan is refused.
// With `key`, the person chose an API key for Claude (D345): then anything
// that is not plainly that key is refused.
export function refusalOf(hello: Hello, key = false): Refusal | null {
  if (!isNewEnough(hello.version)) {
    return { code: "claude_too_old", message: `Claude Code ${hello.version || "of an unknown version"} is installed, and this app needs a newer one. Run \u{201c}claude update\u{201d} in a terminal, then try again.` };
  }
  if (key && hello.keySource !== KEY_SOURCE) return KEY_NOT_USED;
  if (!key && hello.keySource !== "" && hello.keySource !== "none") {
    return { code: "api_key", message: `Claude Code is set up with an API key, which is billed by use. ${KEY_SENTENCE}` };
  }
  if (hello.provider !== "firstParty") {
    return { code: "other_provider", message: `Claude Code is set up to reach Claude through another service (${hello.provider || "not named"}). ${key ? "Your API key is Anthropic\u{2019}s, so nothing is sent this way." : KEY_SENTENCE}` };
  }
  if (!key && hello.plan === "") {
    return hello.tokenSource === "" || hello.tokenSource === "none"
      ? { code: "not_signed_in", message: "Claude Code is not signed in on this computer. Run \u{201c}claude auth login\u{201d} in a terminal, sign in with your Claude account, then try again." }
      : { code: "no_plan", message: `Claude Code is signed in, and names no Claude plan. ${KEY_SENTENCE}` };
  }
  if (hello.permissionMode !== "default") return { code: "unexpected_start", message: "Claude Code did not start the way this app asked it to, so it was ended." };
  return null;
}

// The first thing it prints once it has a message: how it is running. The
// same is asked of it again, because this is what the request runs with.
// `tools` are the tools this app gave it: none, except in a step of a run
// (H4), and then exactly those, each of which asks the app first.
export function refusalOfStart(message: Json, tools: readonly string[] = [], own: { deny: readonly string[] } | null = null, key = false): Refusal | null {
  const listed = (key: string): number => (Array.isArray(message[key]) ? message[key].length : -1);
  if (own !== null) return refusalOfOwnStart(message, tools, own, key);
  const given = Array.isArray(message["tools"]) ? message["tools"].map(String) : null;
  // Nothing listed that was not given, and every tool of the app's own server
  // there. A built-in tool given and not listed is one it cannot use: Claude
  // Code 2.1.330 no longer lists WebFetch when named (H8, 20 December 2026),
  // which refused every start with the web on. The adapter logs it.
  const sameTools = given !== null && given.every((tool) => tools.includes(tool)) && tools.filter((tool) => isAppTool(tool)).every((tool) => given.includes(tool));
  if (key && message["apiKeySource"] !== KEY_SOURCE) return KEY_NOT_USED;
  if (!key && message["apiKeySource"] !== "none") return { code: "api_key", message: `Claude Code started with an API key, which is billed by use, and was ended. ${KEY_SENTENCE}` };
  // The one MCP server it may list is the app's own, for the app's own tool.
  const servers = Array.isArray(message["mcp_servers"]) ? (message["mcp_servers"] as unknown[]) : [];
  const appServer = tools.some((tool) => isAppTool(tool));
  const serversRight = appServer
    ? servers.length === 1 && isServer(servers[0]) && servers[0]["name"] === APP_SERVER && servers[0]["source"] === "sdk" && servers[0]["status"] === "connected"
    : listed("mcp_servers") === 0;
  if (!sameTools || !serversRight || message["permissionMode"] !== "default") {
    return { code: "unexpected_start", message: "Claude Code started with tools or permissions this app did not give it, and was ended." };
  }
  return null;
}

// Which names differ between the tools Claude Code said it started with and
// the tools given, its MCP servers and its permission mode: names only,
// never anything a tool or server was told.
export function startDifference(message: Json, tools: readonly string[]): string {
  const given = Array.isArray(message["tools"]) ? message["tools"].map((tool) => String(tool).slice(0, 120)) : [];
  const extra = given.filter((tool) => !tools.includes(tool));
  const missing = tools.filter((tool) => !given.includes(tool));
  const servers = (Array.isArray(message["mcp_servers"]) ? (message["mcp_servers"] as unknown[]) : []).map((server) => (isServer(server) ? `${String(server["name"]).slice(0, 60)} (${String(server["source"] ?? "").slice(0, 20)}, ${String(server["status"] ?? "").slice(0, 20)})` : "?"));
  return [`not given: ${extra.slice(0, 40).join(", ") || "none"}${extra.length > 40 ? ` and ${extra.length - 40} more` : ""}`, `given and not listed: ${missing.join(", ") || "none"}`, `servers: ${servers.slice(0, 20).join(", ") || "none"}`, `permission mode: ${String(message["permissionMode"] ?? "").slice(0, 30)}`].join("; ");
}

// The built-in tools given that Claude Code did not list, by name (H8).
export function notListed(message: Json, tools: readonly string[]): string[] {
  const given = Array.isArray(message["tools"]) ? message["tools"].map(String) : [];
  return tools.filter((tool) => !isAppTool(tool) && !given.includes(tool));
}

// Started with the person's own setup (D305): its built-in tools exactly the
// ones given, the app's own server where its tools were given, and no tool of
// a server or plugin turned off. Their servers and plugins may be listed.
function refusalOfOwnStart(message: Json, tools: readonly string[], own: { deny: readonly string[] }, key: boolean): Refusal | null {
  if (key && message["apiKeySource"] !== KEY_SOURCE) return KEY_NOT_USED;
  if (!key && message["apiKeySource"] !== "none") return { code: "api_key", message: `Claude Code started with an API key, which is billed by use, and was ended. ${KEY_SENTENCE}` };
  const given = Array.isArray(message["tools"]) ? message["tools"].map(String) : null;
  if (given === null) return { code: "unexpected_start", message: "Claude Code started without saying its tools, and was ended." };
  const builtIn = given.filter((tool) => !tool.startsWith("mcp__")).sort();
  const wanted = tools.filter((tool) => !tool.startsWith("mcp__")).sort();
  // As above: none that was not given; one given and not listed is logged.
  const sameBuiltIn = builtIn.every((tool) => wanted.includes(tool));
  const appTools = tools.filter((tool) => isAppTool(tool));
  const appRight = appTools.every((tool) => given.includes(tool));
  const offShown = given.some((tool) => own.deny.some((rule) => tool === rule || tool.startsWith(`${rule}__`)));
  if (!sameBuiltIn || !appRight || offShown || message["permissionMode"] !== "default") {
    return { code: "unexpected_start", message: "Claude Code started with tools or permissions this app did not give it, and was ended." };
  }
  return null;
}

// What Claude Code said it loaded of the person's plugins (D305).
export const pluginsOf = (message: Json): unknown[] => (Array.isArray(message["plugins"]) ? (message["plugins"] as unknown[]).slice(0, 200) : []);

// ---- the conversation ---------------------------------------------------------------
// The words and the layout are the same for every AI of a chat: chat/transcript.ts.
export type { Turn, Group } from "../chat/transcript.ts";

// What Claude is told about where it is. `instructions` are the person's own,
// from the project; `group` says who else takes part, in a group chat.
export function systemPromptFor(instructions: string, group: Group | null = null, work: Work | null = null, own = false): string {
  return chatSystemText({ who: "Claude", instructions, group, work, own });
}

// The conversation as one message: a first message exactly as it was typed,
// and after that one block for each message, each with its label. The text of
// a message is never changed. `client_composed` has Claude Code hand the text
// on as it is written: without it, a file named with @ is read and attached,
// with no tool and no question, and a leading / is run as a command.
export function conversationMessage(turns: readonly Turn[], group: Group | null = null): Json {
  // A file the person attached goes as Claude's own block (H6): a picture as
  // an image, a PDF as a document; a text file is already in the text.
  const blocks = partsOf(turns, group).map((part): Json =>
    part.type === "text"
      ? { type: "text", text: part.text }
      : part.file.kind === "image"
        ? { type: "image", source: { type: "base64", media_type: part.file.mime, data: part.file.data ?? "" } }
        : { type: "document", source: { type: "base64", media_type: "application/pdf", data: part.file.data ?? "" }, title: part.file.name },
  );
  return { type: "user", message: { role: "user", content: blocks }, parent_tool_use_id: null, client_composed: true };
}

// ---- while it answers ---------------------------------------------------------------
export type Heard =
  | { kind: "started"; refusal: Refusal | null; session: string; model: string; plugins: unknown[] }
  | { kind: "reply_begins" }
  | { kind: "text"; text: string }
  | { kind: "given_up" }
  | { kind: "limit"; limit: Limit }
  | { kind: "problem"; code: string }
  | { kind: "result"; result: Result }
  | { kind: "other" };

export interface Limit {
  reached: boolean;
  // Beyond what the plan covers: this would be, or is being, paid for on top.
  paid: boolean;
  window: string;
  resetsAt: number | null;
  // Each window Claude Code reported, with how much of it is left (H3, D181).
  windows: LimitWindow[];
}

export interface LimitWindow {
  id: string;
  left: number | null;
  resetsAt: number | null;
}

export interface Result {
  ok: boolean;
  refused: boolean;
  text: string;
  tokens: { input: number; output: number; cached: number };
  // What Claude Code says the whole of it cost, in dollars; on a plan, what it would have.
  cost: number | null;
  // It stopped at the most this app let it spend.
  overBudget: boolean;
}

const OTHER: Heard = { kind: "other" };

export function hear(message: Json, tools: readonly string[] = [], own: { deny: readonly string[] } | null = null, key = false): Heard {
  // What a helper of Claude Code's own says is not the reply. There is none here.
  if (typeof message["parent_tool_use_id"] === "string") return OTHER;
  switch (message["type"]) {
    case "system":
      return message["subtype"] === "init" ? { kind: "started", refusal: refusalOfStart(message, tools, own, key), session: text(message["session_id"], 80), model: text(message["model"], 120), plugins: pluginsOf(message) } : OTHER;
    case "stream_event":
      return hearPiece(isRecord(message["event"]) ? message["event"] : {}, message);
    case "assistant":
      return typeof message["error"] === "string" ? { kind: "problem", code: text(message["error"], 60) } : OTHER;
    case "rate_limit_event":
      return isRecord(message["rate_limit_info"]) ? { kind: "limit", limit: readLimit(message["rate_limit_info"]) } : OTHER;
    case "result":
      return { kind: "result", result: readResult(message) };
    default:
      return OTHER;
  }
}

function hearPiece(event: Json, message: Json): Heard {
  if (event["type"] === "message_start") return { kind: "reply_begins" };
  // The connection to Claude broke, and what came of this reply is given up.
  if (event["type"] === "message_stop" && isRecord(message["abandoned_blocks"])) return { kind: "given_up" };
  if (event["type"] !== "content_block_delta" || !isRecord(event["delta"])) return OTHER;
  const delta = event["delta"];
  return delta["type"] === "text_delta" && typeof delta["text"] === "string" && delta["text"] !== "" ? { kind: "text", text: delta["text"] } : OTHER;
}

const seconds = (at: unknown): number | null => (typeof at === "number" && Number.isFinite(at) && at > 0 ? at * 1_000 : null);
const fraction = (value: unknown): number | null => (typeof value === "number" && Number.isFinite(value) ? Math.max(0, Math.min(1, value)) : null);

function readLimit(info: Json): Limit {
  const windows: LimitWindow[] = [];
  // Every window Claude Code reported, each with how much of it is used.
  const unified = isRecord(info["unifiedWindows"]) ? info["unifiedWindows"] : {};
  for (const [id, raw] of Object.entries(unified).slice(0, 8)) {
    if (!isRecord(raw)) continue;
    const used = fraction(raw["utilization"]);
    windows.push({ id: text(id, 40), left: raw["status"] === "rejected" ? 0 : used === null ? null : 1 - used, resetsAt: seconds(raw["resetsAt"]) });
  }
  // The window the event is about, when it was not among them.
  const window = text(info["rateLimitType"], 60);
  if (window !== "" && !windows.some((one) => one.id === window)) {
    const used = fraction(info["utilization"]);
    const left = info["status"] === "rejected" ? 0 : used === null ? null : 1 - used;
    if (left !== null) windows.push({ id: window, left, resetsAt: seconds(info["resetsAt"]) });
  }
  return {
    reached: info["status"] === "rejected",
    paid: info["isUsingOverage"] === true,
    window,
    resetsAt: seconds(info["resetsAt"]),
    windows: windows.filter((one) => one.left !== null),
  };
}

function readResult(message: Json): Result {
  const usage = isRecord(message["usage"]) ? message["usage"] : {};
  const cached = count(usage["cache_read_input_tokens"]);
  return {
    ok: message["subtype"] === "success" && message["is_error"] === false,
    refused: message["stop_reason"] === "refusal",
    text: typeof message["result"] === "string" ? message["result"] : "",
    tokens: { input: count(usage["input_tokens"]) + cached + count(usage["cache_creation_input_tokens"]), output: count(usage["output_tokens"]), cached },
    cost: typeof message["total_cost_usd"] === "number" && Number.isFinite(message["total_cost_usd"]) && message["total_cost_usd"] >= 0 ? message["total_cost_usd"] : null,
    overBudget: message["subtype"] === "error_max_budget_usd",
  };
}

// What each of its calls of a model has used so far, by the call's id, while
// it is still working (D345): its own and its helpers'. `spent` is changed in
// place; true when something in it changed.
export type Spent = Map<string, { model: string; input: number; output: number; cached: number }>;
export function hearSpent(spent: Spent, message: Json, now: Map<string, string>): boolean {
  const event = message["type"] === "stream_event" && isRecord(message["event"]) ? message["event"] : null;
  // A helper's calls go on beside the answer's own: each has its call of now.
  const whose = text(message["parent_tool_use_id"], 120);
  const said = message["type"] === "assistant" ? message["message"] : event?.["type"] === "message_start" ? event["message"] : null;
  if (isRecord(said)) {
    const id = text(said["id"], 120);
    const usage = isRecord(said["usage"]) ? said["usage"] : null;
    if (event !== null) now.set(whose, id);
    if (id === "" || usage === null) return false;
    const cached = count(usage["cache_read_input_tokens"]);
    const before = spent.get(id);
    const input = count(usage["input_tokens"]) + cached + count(usage["cache_creation_input_tokens"]);
    // A line that repeats what was already told changes nothing.
    if (before && before.input >= input && before.output >= count(usage["output_tokens"])) return false;
    spent.set(id, { model: text(said["model"], 120), input, output: Math.max(before?.output ?? 0, count(usage["output_tokens"])), cached });
    return true;
  }
  if (event?.["type"] !== "message_delta" || !isRecord(event["usage"])) return false;
  const running = spent.get(now.get(whose) ?? "");
  if (!running) return false;
  running.output = Math.max(running.output, count(event["usage"]["output_tokens"]));
  return true;
}

// ---- words for what went wrong --------------------------------------------------------
const WINDOW: Readonly<Record<string, string>> = { five_hour: "5-hour limit", seven_day: "weekly limit", seven_day_opus: "weekly limit for Opus", seven_day_sonnet: "weekly limit for Sonnet" };

const two = (value: number): string => String(value).padStart(2, "0");
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const when = (at: number): string => {
  const date = new Date(at);
  return `${two(date.getHours())}:${two(date.getMinutes())} on ${date.getDate()} ${MONTHS[date.getMonth()]}`;
};

export function limitSentence(limit: Limit | null): string {
  const what = limit === null ? "limit" : (WINDOW[limit.window] ?? "limit");
  return `Your Claude plan\u{2019}s ${what} is reached.${limit?.resetsAt ? ` It resets at ${when(limit.resetsAt)}.` : ""}`;
}

export function paidSentence(limit: Limit): string {
  return `${limitSentence(limit)} Claude would go on with paid extra usage, and this app does not use that by itself, so it stopped.`;
}

const PROBLEM: Readonly<Record<string, string>> = {
  authentication_failed: "Claude did not accept Claude Code\u{2019}s sign-in. Run \u{201c}claude auth login\u{201d} in a terminal, sign in again, then send the message again.",
  oauth_org_not_allowed: "Your Claude organisation does not allow this sign-in.",
  account_on_hold: "Claude says this account is on hold.",
  verification_required: "Claude wants your account verified first. Open claude.ai in your browser to see what it asks for.",
  billing_error: "Claude says there is a problem with how this account is paid.",
  overloaded: "Claude is overloaded right now. Try again in a moment.",
  server_error: "Claude had a problem on its own side. Try again in a moment.",
  invalid_request: "Claude did not accept the request.",
  model_not_found: "Claude does not offer this model to your account. Check the connection again and choose another one.",
  max_output_tokens: "The reply reached Claude\u{2019}s own limit for one reply.",
};

// The same on the person's API key (D345): in this app's own words, because
// what a provider says of a key may name a part of it.
const KEY_PROBLEM: Readonly<Record<string, Refusal>> = {
  authentication_failed: { code: "key_refused", message: "Anthropic did not accept the API key. Put in another one in Settings, Accounts & services." },
  billing_error: { code: "key_no_credit", message: "Anthropic says there is no credit left on the account of this API key, or a problem with how it is paid." },
  rate_limit: { code: "key_busy", message: "Anthropic takes no more requests with this API key for the moment. Try again in a minute." },
};
export const CAP_REACHED: Refusal = { code: "spend_cap", message: "This answer reached the most you let Claude spend on your API key, so it was stopped there. What arrived is kept." };

// How a request that did not succeed is told to the person.
export function failureOf({ problem, limit, result, key = false }: { problem: string | null; limit: Limit | null; result: Result; key?: boolean }): Refusal {
  if (key) {
    if (result.overBudget) return CAP_REACHED;
    const known = KEY_PROBLEM[problem ?? (limit?.reached ? "rate_limit" : "")];
    if (known) return known;
  }
  if (problem === "rate_limit" || limit?.reached) return { code: "plan_limit", message: limitSentence(limit?.reached ? limit : null) };
  if (problem !== null && PROBLEM[problem] !== undefined) return { code: problem, message: PROBLEM[problem] };
  if (result.refused) return { code: "declined", message: "Claude declined to answer this." };
  const said = text(result.text, 200);
  return { code: problem ?? "claude_failed", message: `Claude Code ended the request without a reply.${said === "" ? "" : ` It said: ${said}`}` };
}
