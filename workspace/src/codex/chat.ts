// ChatGPT in a conversation, through the person's own Codex: an adapter of
// the request host (requests/host.mjs) for conversations (H2, D161, D172).
//
// Codex is OpenAI's coding agent, and the one supported way for this app to
// reach ChatGPT on the person's own plan. Here it is used for words only:
//
//   - Its own folder (CODEX_HOME) is this app's, apart from the person's
//     ~/.codex and from the coding sessions' folder, with the settings of
//     settings.mjs for a chat: everything the coding sessions turn off, and
//     its shell, its other tools and its goals as well. Codex reports those
//     settings back before it is given anything (runtime.mjs).
//   - Each request is a new thread that is not kept (ephemeral), in an empty
//     folder of this app's own, told by its base instructions that it is in
//     a chat and has no tools. Every question it asks is refused.
//   - The person's ChatGPT plan and nothing else: Codex must be signed in
//     with ChatGPT. Before a message is handed over, and while it answers,
//     its rate limits are read: a limit that is reached stops the message,
//     and so does going on with paid credits.
//   - "completed" only when Codex said the turn completed, and the reply it
//     reported is the text that arrived.
//
// Signing in is Codex's own and the person's: "codex login" in a terminal,
// with CODEX_HOME set to this app's folder. This app never reads the sign-in.

import { mkdirSync } from "node:fs";
import { sep } from "node:path";
import { chatSystemText, commandRoom, groupOf, joinedParts, workOf, worksInFolder } from "../chat/transcript.ts";
import type { ChatRequest, Group, Work } from "../chat/transcript.ts";
import { CODING_LIMITS } from "../domain/coding.mjs";
import { readApproval } from "./approvals.mjs";
import { redact } from "./process.mjs";
import { startFailure } from "./program.mjs";
import { createCodexRuntime } from "./runtime.mjs";
import { KEY_PROVIDER, PROFILE, PROJECT_PROFILE, READ_PROFILE, checkThreadAnswer } from "./settings.mjs";
import { NO_KEY, onePerKey, withoutKey } from "../payment/access.ts";
import type { KeyAccess } from "../payment/access.ts";
import { runningCost } from "../payment/prices.mjs";
import { codexRelayConfig, relayWanted, withoutRelayed } from "../relay/wanted.ts";
import type { OpenRelay, Relayed } from "../relay/wanted.ts";

export const CODEX_CHAT_ADAPTER_ID = "codex-chat";

// The conversation as Codex's input (H6): text, and each picture as an image
// given by a data address, never a path for Codex to read.
export function codexInput(turns: Parameters<typeof joinedParts>[0], group: Parameters<typeof joinedParts>[1]): Json[] {
  return joinedParts(turns, group).map((part): Json => (part.type === "text" ? { type: "text", text: part.text } : { type: "image", url: `data:${part.file.mime};base64,${part.file.data ?? ""}` }));
}

// What a step of a lead's run gives the adapter (requests/host.mjs, workHooks).
interface WorkHooks {
  permit(question: { kind: string; paths?: string[]; label: string; detail?: string }): Promise<{ allow: boolean; why?: string }>;
  used(event: { kind: string; label: string }): void;
  keepsPictures?: boolean;
  picture?(made: { bytes: Uint8Array; by?: string }): boolean;
  // The app's own tools through the relay (D267), where the app has one.
  relay?: OpenRelay;
}

// A step of a lead's run (H4, D188, D191): the thread works in the run's
// folder, with web search when the step may search, and its shell when it may
// run commands. Given for that one thread, on thread/start, on top of the
// chat's settings; the sandbox is the chat's profile all the same (the
// folder only, no network for commands), and Codex says so in its answer,
// which is checked against the run's folder before anything is given.
// Seen with Codex 0.163.0 on 12 December 2026 (runtime/h4/probes).
// Pictures (H6, D264): Codex's picture tool is turned on for the thread only
// where the person's settings give ChatGPT pictures and the app keeps them
// (a chat); it is named off everywhere else. Seen with Codex 0.163.0 on 13
// December 2026 (runtime/h6/probes/codex-image-1.txt).
export function stepConfig(tools: { web: boolean; commands: boolean; pictures?: boolean }): Json {
  return { web_search: tools.web ? "live" : "disabled", "features.shell_tool": tools.commands, "features.image_generation": tools.pictures === true };
}

// A command as a person would read it: without the shell Codex starts it with.
export function commandWords(value: unknown): string {
  const whole = text(value, 2_000);
  const inner = /^"?[^"\n]*(?:powershell|pwsh)(?:\.exe)?"?\s+(?:-NoProfile\s+)?-Command\s+(['"]?)([\s\S]+)\1$/i.exec(whole);
  return (inner?.[2] ?? whole).slice(0, 300);
}

// What a change of files says, for the person to read before a yes.
// Whole: one too long for a card is refused where it would be asked
// (runs/policy.mjs). A file reads by its path from the folder's top.
export function patchText(subject: unknown, folder: string | null = null): string {
  const shown = (path: string): string => (folder !== null && path.toLowerCase().startsWith(folder.toLowerCase() + sep) ? path.slice(folder.length + 1).replace(/\\/g, "/") : path);
  const changes = isRecord(subject) && Array.isArray(subject["changes"]) ? subject["changes"].filter(isRecord) : [];
  const KINDS: Record<string, string> = { add: "New file", update: "Changed", delete: "Removed" };
  return changes
    .map((change) => `${KINDS[text(change["kind"], 20)] ?? text(change["kind"], 20)}: ${shown(text(change["path"], 4_096))}${text(change["movePath"], 4_096) ? `, moved to ${shown(text(change["movePath"], 4_096))}` : ""}\n${text(change["diff"], 4_000_000).trimEnd()}`)
    .join("\n\n");
}

// The picture of a picture item Codex completed, or null: its own bytes, as
// Codex gives them in the item, never read from a path it names.
export function pictureOf(item: unknown): Uint8Array | null {
  if (!isRecord(item) || item["type"] !== "imageGeneration" || item["status"] !== "completed") return null;
  const result = item["result"];
  if (typeof result !== "string" || result === "" || result.length > 60_000_000 || !/^[A-Za-z0-9+/=\s]+$/.test(result.slice(0, 200))) return null;
  const bytes = Buffer.from(result, "base64");
  return bytes.length > 0 ? new Uint8Array(bytes) : null;
}

// What Codex used in a turn, from an item it started: a web search, a
// command, a change of files.
export function usedOf(item: unknown): { kind: string; label: string } | null {
  if (!isRecord(item)) return null;
  if (item["type"] === "webSearch") return { kind: "web", label: `Searched the web${text(item["query"], 200) ? `: ${text(item["query"], 200)}` : ""}` };
  if (item["type"] === "commandExecution") return { kind: "command", label: `Ran ${commandWords(item["command"])}` };
  if (item["type"] === "fileChange") {
    const paths = (Array.isArray(item["changes"]) ? item["changes"] : []).filter(isRecord).map((change) => text(change["path"], 300)).filter((path) => path !== "");
    return { kind: "write", label: paths.length === 1 ? `Changed ${paths[0]}` : "Changed files" };
  }
  return null;
}

// A step in a project's copy (H7, D277). Set free, ChatGPT works with its
// own shell and patches in its own sandbox, with the network where the person
// has it on. Set to ask, its shell can only read the copy; a change it
// patches is asked of this app, and a command that does more goes to the
// app's run_command, so that the person is asked of both. Codex's question
// about a command does not say whether it is to leave the sandbox, so it is
// refused there as everywhere (D135). Each is a profile of the config.toml
// this app wrote, named for this one thread; seen with Codex 0.177.4 on 14
// December 2026 (runtime/h7/probes).
//
// The commands' environment: Node reads no folder above the copy, and
// Windows PowerShell runs npm's own script, which it refuses in a sandbox
// whose policy it cannot read. Both hold for these commands alone.
// A judge (D310) reads the copy with the same profile, and changes nothing.
export const asksFirst = (work: Work | null): boolean => work?.project !== undefined && (work.project.freedom !== "free" || work.judge === true || work.looks === true);
export function projectConfig(work: Work, commandTemp: string | null): Json {
  const project = work.project;
  if (project === undefined) return {};
  return {
    default_permissions: asksFirst(work) ? READ_PROFILE : project.internet ? PROJECT_PROFILE : PROFILE,
    "shell_environment_policy.set": { ...(commandTemp === null ? {} : { TEMP: commandTemp, TMP: commandTemp }), NODE_OPTIONS: "--preserve-symlinks --preserve-symlinks-main", PSExecutionPolicyPreference: "Bypass" },
    ...(asksFirst(work) ? { "features.shell_tool": true } : {}),
  };
}
const READS_ONLY = "Read and search files with your own shell: it can only read this copy, and the person is not asked. Change files with your patch tool. Run anything else, such as tests and installs, with the tool run_command: the person is asked each time.";
// What a judge is told of its shell (D310); waits for the owner's approval.
const JUDGE_READS = "Read and search files with your own shell: it can only read this copy.";

type Json = Record<string, unknown>;
const isRecord = (value: unknown): value is Json => value !== null && typeof value === "object" && !Array.isArray(value);
const text = (value: unknown, max = 300): string => (typeof value === "string" ? value.slice(0, max) : "");

// What the runtime gives (runtime.mjs), as far as this file uses it.
interface Rpc {
  closed: boolean;
  request(method: string, params: unknown, options?: { timeoutMs?: number }): Promise<unknown>;
  answer(id: unknown, answer: unknown): boolean;
}
interface Running {
  generation: number;
  rpc: Rpc;
}
interface Account {
  type: string | null;
  signedIn: boolean;
  planType: string | null;
}
export interface ChatRuntime {
  check(): Promise<{ discovered: boolean; authenticated: boolean; reachable: boolean; error?: string }>;
  ensure(): Promise<Running>;
  stop(options?: { graceMs?: number; started?: boolean }): Promise<{ ended: boolean; why: string | null }>;
  kill(): Promise<{ ended: boolean; why: string | null }>;
  current(): Running | null;
  accountOf(entry: Running): Promise<Account>;
  hold(): void;
  release(): void;
  subscribe(listener: {
    onNotification?: (generation: number, message: { method: string; params?: unknown }) => void;
    onRequest?: (generation: number, message: { id: unknown; method: string; params?: unknown }) => void;
    onExit?: (how: Json) => void;
  }): () => void;
}

export interface CodexChatOptions {
  // An empty folder of this app's own, where each thread runs.
  room: string;
  // Codex's own folder for chats, and the temporary folder of its commands.
  codexHome?: string;
  commandTemp?: string;
  command?: string;
  build?: unknown;
  limits?: Json;
  // For the tests: a runtime that stands in for Codex.
  runtime?: ChatRuntime;
  // On the person's API key (D345): a Codex folder of its own, and the
  // temporary folder of its commands. Without them, ChatGPT is on a plan only.
  keyHome?: string;
  keyTemp?: string;
  // For the tests: what stands in for Codex on a key.
  keyRuntime?: (access: KeyAccess) => ChatRuntime;
  callMs?: number;
  // How long Codex may take to begin answering, to answer the interrupt of a
  // stop, and to stay idle before its process is ended.
  interruptMs?: number;
  idleMs?: number;
  heartbeatMs?: number;
  now?: () => number;
  log?: (message: string) => void;
}

// ---- the plan and its limits, as Codex reports them --------------------------------------
const PLAN_NAMES: Record<string, string> = {
  free: "ChatGPT Free",
  go: "ChatGPT Go",
  plus: "ChatGPT Plus",
  pro: "ChatGPT Pro",
  prolite: "ChatGPT Pro Lite",
  promax: "ChatGPT Pro Max",
  team: "ChatGPT Business",
  business: "ChatGPT Business",
  enterprise: "ChatGPT Enterprise",
  edu: "ChatGPT Edu",
  edu_plus: "ChatGPT Edu",
  edu_pro: "ChatGPT Edu",
};
export const planName = (planType: string | null): string | null => (planType ? (PLAN_NAMES[planType] ?? `ChatGPT (${planType.replace(/[^a-z0-9_-]/gi, "").slice(0, 30)})`) : null);

export interface Rates {
  // Whether Codex says ordinary use of the plan is allowed now; null where it did not say.
  allowed: boolean | null;
  reached: boolean;
  // Whether the account has paid credits that would be used past the limit.
  credits: boolean;
  resetsAt: number | null;
}

export function readRates(value: unknown): Rates {
  const answer = isRecord(value) ? value : {};
  const snapshot = isRecord(answer["rateLimits"]) ? answer["rateLimits"] : answer;
  const windows = [snapshot["primary"], snapshot["secondary"]].filter(isRecord);
  const full = windows.filter((window) => typeof window["usedPercent"] === "number" && window["usedPercent"] >= 100);
  const credits = isRecord(snapshot["credits"]) && (snapshot["credits"]["hasCredits"] === true || snapshot["credits"]["unlimited"] === true);
  const reached = full.length > 0 || (typeof snapshot["rateLimitReachedType"] === "string" && snapshot["rateLimitReachedType"] !== "") || snapshot["spendControlReached"] === true;
  const resets = full.map((window) => window["resetsAt"]).filter((at): at is number => typeof at === "number" && Number.isFinite(at));
  return {
    allowed: typeof answer["ordinaryUsageAllowed"] === "boolean" ? answer["ordinaryUsageAllowed"] : null,
    reached,
    credits,
    resetsAt: resets.length > 0 ? Math.max(...resets) * 1_000 : null,
  };
}

// Each window of the plan's limits, with how much of it is left (H3, D181).
export function rateWindows(value: unknown): { id: string; left: number; resetsAt: number | null }[] {
  const answer = isRecord(value) ? value : {};
  const snapshot = isRecord(answer["rateLimits"]) ? answer["rateLimits"] : answer;
  const out: { id: string; left: number; resetsAt: number | null }[] = [];
  for (const window of [snapshot["primary"], snapshot["secondary"]]) {
    if (!isRecord(window) || typeof window["usedPercent"] !== "number" || !Number.isFinite(window["usedPercent"])) continue;
    const minutes = typeof window["windowDurationMins"] === "number" ? window["windowDurationMins"] : null;
    const id = minutes === 300 ? "five_hour" : minutes === 10_080 ? "seven_day" : minutes !== null ? `${Math.round(minutes)}_minutes` : out.length === 0 ? "primary" : "secondary";
    const at = window["resetsAt"];
    out.push({ id, left: Math.max(0, Math.min(1, 1 - window["usedPercent"] / 100)), resetsAt: typeof at === "number" && Number.isFinite(at) && at > 0 ? at * 1_000 : null });
  }
  return out;
}

const clock = (at: number | null): string => {
  if (at === null) return "";
  const when = new Date(at);
  return ` It resets at ${String(when.getHours()).padStart(2, "0")}:${String(when.getMinutes()).padStart(2, "0")} on ${when.toISOString().slice(0, 10)}.`;
};

// A reason not to hand a message over, from what the limits say; null when there is none.
export function rateRefusal(rates: Rates): { code: string; message: string } | null {
  if (rates.reached && rates.credits) {
    return { code: "paid_usage", message: `Your ChatGPT plan\u{2019}s limit for Codex is reached, and going on would use paid credits. This app does not use them, so nothing more is sent until the limit resets.${clock(rates.resetsAt)}` };
  }
  if (rates.reached || rates.allowed === false) return { code: "limit", message: `Your ChatGPT plan\u{2019}s limit for Codex is reached for now.${clock(rates.resetsAt)}` };
  return null;
}

// What a turn that failed says, in words.
export function failureOfCodex(error: unknown): { code: string; message: string } {
  const info = isRecord(error) ? error["codexErrorInfo"] : null;
  const said = isRecord(error) ? redact(text(error["message"], 400)) : "";
  if (info === "usageLimitExceeded" || info === "rateLimitExceeded") return { code: "limit", message: "Your ChatGPT plan\u{2019}s limit for Codex was reached. What arrived is kept." };
  if (info === "unauthorized") return { code: "not_signed_in", message: "Codex is no longer signed in with ChatGPT. Run \u{201c}codex login\u{201d} for this app again." };
  if (info === "contextWindowExceeded") return { code: "too_long", message: "The conversation is longer than the model can take in." };
  if (info === "serverOverloaded") return { code: "overloaded", message: "OpenAI\u{2019}s service is busy. Try again in a moment." };
  return { code: "codex_failed", message: said ? `Codex said the reply failed: ${said}` : "Codex said the reply failed." };
}

// The same on the person's API key (D345), in this app's own words: what
// OpenAI says of a key it refuses repeats a part of that key.
export function failureOfCodexKey(error: unknown): { code: string; message: string } {
  const info = isRecord(error) ? error["codexErrorInfo"] : null;
  const status = isRecord(info) ? Number(Object.values(info).filter(isRecord).map((one) => one["httpStatusCode"]).find((code) => typeof code === "number") ?? 0) : 0;
  if (info === "unauthorized" || status === 401 || status === 403) return { code: "key_refused", message: "OpenAI did not accept the API key. Put in another one in Settings, Accounts & services." };
  if (info === "usageLimitExceeded" || status === 402) return { code: "key_no_credit", message: "OpenAI says there is no credit left on the account of this API key, or its own limit there is reached." };
  if (info === "rateLimitExceeded" || status === 429) return { code: "key_busy", message: "OpenAI takes no more requests with this API key for the moment. Try again in a minute." };
  const failure = failureOfCodex(error);
  return { code: failure.code, message: failure.message.replace(/\bsk-\S+/g, "[secret]") };
}

const NOT_SIGNED_IN = "Codex is not signed in with ChatGPT for this app. Sign in once with \u{201c}codex login\u{201d} in a terminal, with CODEX_HOME set to this app\u{2019}s folder for Codex.";

interface Slot {
  threadId: string | null;
  turnId: string | null;
  generation: number;
  ended: Promise<void>;
  end: () => void;
  stopping: boolean;
  // Codex was asked to begin a turn, and did not refuse to.
  asked: boolean;
  // The one stop of its turn: whether it was seen to end.
  stopped: Promise<boolean> | null;
}

function createCodexChat(options: CodexChatOptions & { access?: KeyAccess | null; after?: () => Promise<boolean> }) {
  const access = options.access ?? null;
  const onKey = access !== null;
  const { room, callMs = 30_000, interruptMs = 10_000, idleMs = 10 * 60_000, heartbeatMs = 5_000, now = () => Date.now(), log = () => {} } = options;
  const runtime: ChatRuntime =
    options.runtime ??
    (createCodexRuntime as unknown as (given: Json) => ChatRuntime)({
      command: options.command,
      codexHome: options.codexHome,
      commandTemp: options.commandTemp,
      cwd: room,
      chat: true,
      projects: true,
      build: options.build ?? null,
      key: access === null ? null : () => access.key(),
      limits: options.limits ?? CODING_LIMITS,
      log,
    });

  const slots = new Map<string, Slot>();
  let busy = 0;
  let idleTimer: NodeJS.Timeout | null = null;
  // Until when no message is handed over, because the plan would be paid for on top.
  let paidUntil = 0;
  let paidMessage = "";
  // What the plan's limits were when they were last read, for the next answer to say.
  let lastWindows: ReturnType<typeof rateWindows> = [];

  // The process ends when nothing has used it for a while.
  function rest(): void {
    if (idleTimer) clearTimeout(idleTimer);
    idleTimer = null;
    if (busy > 0) return;
    idleTimer = setTimeout(() => {
      idleTimer = null;
      if (busy === 0) void runtime.stop();
    }, idleMs);
    idleTimer.unref?.();
  }

  // Its process, once an earlier one with another key was seen to end.
  let over = false;
  const free = async (): Promise<void> => {
    if (options.after && !(await options.after())) throw new Error("the Codex that ran with your earlier key could not be seen to end. Close Conclavier and open it again");
    // One whose key was changed or forgotten starts nothing any more.
    if (over) throw new Error("your key was changed. Try again");
  };
  const begun = async (): Promise<Running> => {
    await free();
    return runtime.ensure();
  };

  // The process, started if need be, signed in with ChatGPT, and under its
  // plan's limits. Throws a refusal when not.
  async function ready(): Promise<{ entry: Running; account: Account }> {
    if (now() < paidUntil) throw { refusal: { code: "paid_usage", message: paidMessage } };
    if (access !== null && access.key() === null) throw { refusal: NO_KEY("ChatGPT") };
    let entry: Running;
    try {
      // Codex is started in the empty folder of chats, made the first time.
      mkdirSync(room, { recursive: true });
      entry = await begun();
    } catch (error) {
      throw { refusal: { code: "not_started", message: startFailure(error, withoutKey(access, redact(error instanceof Error ? error.message : String(error))).slice(0, 400)) } };
    }
    // A key has no plan and no plan's limits. That it is the key in use was
    // checked with the settings, and is again with the thread.
    if (onKey) return { entry, account: { type: null, signedIn: false, planType: null } };
    const account = await runtime.accountOf(entry);
    if (account.type === "apiKey") throw { refusal: { code: "api_key", message: "Codex is signed in with an API key for this app, which is billed by use. This app runs ChatGPT only on your ChatGPT plan." } };
    if (!account.signedIn) throw { refusal: { code: "not_signed_in", message: NOT_SIGNED_IN } };
    const rates = await entry.rpc.request("account/rateLimits/read", null, { timeoutMs: callMs });
    lastWindows = rateWindows(rates);
    const refusal = rateRefusal(readRates(rates));
    if (refusal !== null) throw { refusal };
    return { entry, account };
  }
  const refusalOf = (error: unknown): { code: string; message: string } | null => (isRecord(error) && isRecord(error["refusal"]) ? (error["refusal"] as { code: string; message: string }) : null);

  return {
    id: CODEX_CHAT_ADAPTER_ID,
    label: "ChatGPT through Codex",
    providers: ["openai", "chatgpt"],
    routes: onKey ? ["api_key"] : options.keyHome || options.keyRuntime ? ["subscription", "api_key"] : ["subscription"],
    kind: "conversation",
    // The files it is given with a message (H6): pictures as Codex's own
    // image input (a data address, read by the app), text files as text.
    accepts: Object.freeze({ image: true, text: true }),
    describes: { label: "ChatGPT", provider: "OpenAI", route: "subscription" },

    // Starts Codex and asks how it is signed in. It sends no message.
    async check() {
      paidUntil = 0;
      if (access !== null && access.key() === null) return { discovered: true, authenticated: false, reachable: false, error: NO_KEY("ChatGPT").message };
      mkdirSync(room, { recursive: true });
      try {
        await free();
      } catch (error) {
        return { discovered: true, authenticated: false, reachable: false, error: `Codex could not be started: ${error instanceof Error ? error.message : String(error)}.` };
      }
      const checked = await runtime.check();
      rest();
      return checked;
    },

    // The models Codex lists for this account, the default one first.
    async listModels(): Promise<{ model: string; efforts: string[] | null }[]> {
      busy += 1;
      // Held, so that a check that ends meanwhile does not end it (D362).
      runtime.hold();
      try {
        mkdirSync(room, { recursive: true });
        const entry = await begun();
        const answer = await entry.rpc.request("model/list", {}, { timeoutMs: callMs });
        const data = isRecord(answer) && Array.isArray(answer["data"]) ? answer["data"].filter(isRecord) : [];
        const shown = data.filter((entry) => entry["hidden"] !== true && typeof entry["model"] === "string");
        shown.sort((a, b) => Number(b["isDefault"] === true) - Number(a["isDefault"] === true));
        return shown.slice(0, 40).map((entry) => {
          const efforts = Array.isArray(entry["supportedReasoningEfforts"]) ? entry["supportedReasoningEfforts"].filter(isRecord).map((effort) => text(effort["reasoningEffort"], 24)).filter((effort) => /^[a-z]+$/.test(effort)) : [];
          return { model: text(entry["model"], 120), efforts: efforts.length > 0 ? efforts : null };
        });
      } finally {
        runtime.release();
        busy -= 1;
        rest();
      }
    },

    // What is left of the plan's limits, as Codex reports it: on the person's
    // action, never on a timer. Codex is asked only when signed in with ChatGPT.
    async limits(): Promise<ReturnType<typeof rateWindows>> {
      busy += 1;
      runtime.hold();
      try {
        mkdirSync(room, { recursive: true });
        const entry = await begun();
        const account = await runtime.accountOf(entry);
        if (!account.signedIn || account.type === "apiKey") return [];
        lastWindows = rateWindows(await entry.rpc.request("account/rateLimits/read", null, { timeoutMs: callMs }));
        return lastWindows;
      } finally {
        runtime.release();
        busy -= 1;
        rest();
      }
    },

    // On the person's Send, before anything is handed over.
    async prepare(): Promise<{ ok: true } | { ok: false; code: string; message: string }> {
      busy += 1;
      runtime.hold();
      try {
        await ready();
        return { ok: true };
      } catch (error) {
        const refusal = refusalOf(error);
        if (refusal) return { ok: false, ...refusal };
        return { ok: false, code: "not_ready", message: `Codex could not get ready: ${redact(error instanceof Error ? error.message : String(error)).slice(0, 300)}` };
      } finally {
        runtime.release();
        busy -= 1;
        rest();
      }
    },

    async *send(request: ChatRequest, { signal, work: hooks = null }: { signal: AbortSignal; work?: WorkHooks | null }) {
      busy += 1;
      runtime.hold();
      if (idleTimer) clearTimeout(idleTimer);
      const group: Group | null = groupOf(request.group);
      let work = workOf(request.work);
      // A picture's price is not one this app can work out, so none is made on a key.
      if (onKey && work !== null) work = { ...work, tools: { ...work.tools, pictures: false } };
      let relayed: Relayed | null = null;
      // A member's step works in the run's folder; everything else in the empty room.
      const folder = worksInFolder(work) && hooks ? work!.folder : null;
      const place = folder ?? room;
      const asks = folder !== null && asksFirst(work);
      // The changes Codex showed before it asks about them, by item.
      const patches = new Map<string, unknown>();
      const queue: { method: string; params: Json }[] = [];
      let wake: (() => void) | null = null;
      let gone = false;
      const poke = (): void => {
        const done = wake;
        wake = null;
        done?.();
      };
      let markEnded: () => void = () => {};
      const slot: Slot = { threadId: null, turnId: null, generation: -1, stopping: false, asked: false, stopped: null, ended: new Promise<void>((resolve) => (markEnded = resolve)), end: () => markEnded() };
      slots.set(request.requestId, slot);
      const unsubscribe = runtime.subscribe({
        onNotification: (generation, message) => {
          if (generation !== slot.generation || slot.threadId === null) return;
          const params = isRecord(message.params) ? message.params : {};
          // Rate limits are of the account, not of a thread.
          if (message.method === "account/rateLimits/updated" || params["threadId"] === slot.threadId) {
            // Which turn it is, if Codex says so before it answers turn/start.
            if (message.method === "turn/started" && slot.turnId === null && isRecord(params["turn"])) slot.turnId = text(params["turn"]["id"], 200) || null;
            if (folder !== null && message.method === "item/started" && isRecord(params["item"]) && params["item"]["type"] === "fileChange") patches.set(text(params["item"]["id"], 200), params["item"]);
            queue.push({ method: message.method, params });
            poke();
          }
        },
        onRequest: (generation, message) => {
          if (generation !== slot.generation) return;
          const params = isRecord(message.params) ? message.params : {};
          if (params["threadId"] !== slot.threadId) return;
          // A chat asks nothing of anybody: every question is refused. In a
          // step of a run, a change of files is put to the run, which allows
          // it inside the run's folder; a command Codex asks about is one it
          // wants to run with more than its sandbox allows, and is refused
          // (D135), as is everything else.
          const read = readApproval(message, { turn: slot.turnId === null ? null : { threadId: slot.threadId, codexTurnId: slot.turnId }, items: patches, workspace: place, limits: { itemTextChars: 2_000, diffChars: work?.project ? 2_000_000 : 2_000 } });
          if (folder !== null && hooks !== null && read.kind === "file_change") {
            // One that cannot be shown whole, or is not inside the folder, names
            // no file: the run refuses it and keeps that it did.
            const paths = read.approvable && isRecord(read.subject) && Array.isArray(read.subject["changes"]) ? read.subject["changes"].filter(isRecord).flatMap((change) => [text(change["path"], 4_096), text(change["movePath"], 4_096)]).filter((path) => path !== "") : [];
            void hooks.permit({ kind: "write", paths, label: "Changed files", detail: patchText(read.subject, place) }).then(
              (said) => runtime.current()?.rpc.answer(message.id, said.allow && read.approvable ? { result: { decision: "accept" } } : read.answers.refuse),
              () => runtime.current()?.rpc.answer(message.id, read.answers.refuse),
            );
            return;
          }
          runtime.current()?.rpc.answer(message.id, read.answers.refuse);
          log(`Codex asked something in a ${folder !== null ? "step of a run" : "chat"} (${text(message.method, 60)}); it was refused${read.refusal ? `: ${read.refusal}` : ""}`);
        },
        onExit: () => {
          gone = true;
          poke();
        },
      });
      const onAbort = (): void => poke();
      signal.addEventListener("abort", onAbort, { once: true });
      let completed = false;
      try {
        let entry: Running;
        let account: Account;
        try {
          ({ entry, account } = await ready());
        } catch (error) {
          const refusal = refusalOf(error);
          if (refusal) {
            yield { type: "failed", ...refusal };
            return;
          }
          throw error;
        }
        if (signal.aborted) return;
        slot.generation = entry.generation;
        mkdirSync(room, { recursive: true });
        // The website tabs and programs of a chat, through the relay (D267):
        // one MCP server for this thread only. ChatGPT runs its commands in
        // its own sandbox, so it is not given the app's run_command.
        let relayConfig: Json = {};
        if (work !== null && folder !== null) {
          const wanted = relayWanted(work, asks && work.looks !== true);
          if (wanted.names.length > 0) {
            relayed = hooks?.relay ? await hooks.relay(wanted).catch(() => null) : null;
            if (relayed === null) work = withoutRelayed(work, asks && work.looks !== true);
            else relayConfig = codexRelayConfig(relayed, commandRoom(work)?.minutes);
          }
        }
        if (signal.aborted) return;
        const started = await entry.rpc.request(
          "thread/start",
          {
            cwd: place,
            ephemeral: true,
            serviceName: "conclavier",
            baseInstructions: [chatSystemText({ who: "ChatGPT", instructions: request.instructions ?? "", group, work, own: Boolean(work?.ownRules || work?.skills?.length) }), ...(asks ? [work?.judge === true || work?.looks === true ? JUDGE_READS : READS_ONLY] : [])].join("\n\n"),
            ...(request.model ? { model: request.model } : {}),
            ...(folder !== null && work ? { config: { ...stepConfig({ web: work.tools.web, commands: work.tools.commands, pictures: work.tools.pictures === true && hooks?.keepsPictures === true }), ...projectConfig(work, options.commandTemp ?? null), ...relayConfig } } : {}),
          },
          { timeoutMs: callMs },
        );
        const thread = isRecord(started) && isRecord(started["thread"]) ? started["thread"] : {};
        slot.threadId = text(thread["id"], 200) || null;
        if (slot.threadId === null) throw new Error("Codex\u{2019}s answer named no thread.");
        const problems = checkThreadAnswer(started, { workspace: place, network: folder !== null && work?.project !== undefined && !asks && work.project.internet, reads: asks, ...(onKey ? { provider: KEY_PROVIDER } : {}) });
        if (problems.length > 0) {
          yield { type: "failed", code: "unexpected_start", message: `Codex did not start the way this app requires, so nothing was given to it: ${problems.slice(0, 4).join("; ")}.` };
          return;
        }
        if (signal.aborted) return;
        const model = text(isRecord(started) ? started["model"] : "", 120) || request.model || null;
        slot.asked = true;
        const turn = await entry.rpc
          .request(
            "turn/start",
            { threadId: slot.threadId, input: codexInput(request.input, group), ...(request.model ? { model: request.model } : {}), ...(request.effort ? { effort: request.effort } : {}) },
            { timeoutMs: callMs },
          )
          .catch((error: unknown) => {
            // Refused: no turn began.
            if (isRecord(error) && error["kind"] === "server") slot.asked = false;
            throw error;
          });
        slot.turnId = (isRecord(turn) && isRecord(turn["turn"]) ? text(turn["turn"]["id"], 200) : "") || slot.turnId;
        yield { type: "acknowledged", providerRef: slot.threadId, paidBy: onKey ? "key" : "plan", plan: onKey ? null : planName(account.planType), model };
        if (!onKey && lastWindows.length > 0) yield { type: "limits", windows: lastWindows };

        // The reply: every message Codex writes in the turn, in order.
        const parts = new Map<string, string>();
        const order: string[] = [];
        let streamed = "";
        let kept = 0;
        let tokens: { input: number; output: number } | null = null;
        const cost = onKey ? runningCost("openai", model) : null;
        let lastError: unknown = null;
        let lastTold = now();
        const add = (itemId: string, piece: string): string => {
          if (!parts.has(itemId)) {
            parts.set(itemId, "");
            order.push(itemId);
          }
          const lead = order.length > 1 && order.at(-1) === itemId && (parts.get(itemId) ?? "") === "" && streamed !== "" ? "\n\n" : "";
          parts.set(itemId, `${parts.get(itemId) ?? ""}${piece}`);
          return `${lead}${piece}`;
        };
        for (;;) {
          const heard = queue.shift();
          if (heard === undefined) {
            if (signal.aborted) return;
            if (gone) throw new Error("Codex\u{2019}s process ended before it said how the reply ended");
            await new Promise<void>((resolve) => {
              wake = resolve;
              const beat = setTimeout(resolve, heartbeatMs);
              beat.unref?.();
            });
            if (now() - lastTold >= heartbeatMs) {
              lastTold = now();
              yield { type: "acknowledged" };
            }
            continue;
          }
          const { method, params } = heard;
          if (slot.turnId !== null && typeof params["turnId"] === "string" && params["turnId"] !== slot.turnId) continue;
          if (method === "item/completed" && (hooks !== null || cost !== null)) {
            const used = usedOf(params["item"]);
            if (used) hooks?.used(used);
            if (cost !== null && used?.kind === "web") yield { type: "usage", ...(tokens ? { tokens } : {}), cost: { usd: cost.search(), certainty: "estimated" } };
            const picture = pictureOf(params["item"]);
            if (picture && hooks?.picture?.({ bytes: picture, by: "Codex" }) === true) kept += 1;
          }
          else if (method === "item/agentMessage/delta" && typeof params["delta"] === "string" && params["delta"] !== "") {
            const piece = add(text(params["itemId"], 200), params["delta"]);
            streamed += piece;
            lastTold = now();
            yield { type: "content", text: piece };
          } else if (method === "thread/tokenUsage/updated" && isRecord(params["tokenUsage"]) && isRecord(params["tokenUsage"]["last"])) {
            const last = params["tokenUsage"]["last"];
            tokens = { input: Number(last["inputTokens"]) || 0, output: Number(last["outputTokens"]) || 0 };
            if (cost !== null) {
              const total = isRecord(params["tokenUsage"]["total"]) ? params["tokenUsage"]["total"] : last;
              tokens = { input: Number(total["inputTokens"]) || 0, output: Number(total["outputTokens"]) || 0 };
              yield { type: "usage", tokens, cost: { usd: cost.upTo({ ...tokens, cached: Number(total["cachedInputTokens"]) || 0 }), certainty: "estimated" } };
            }
          } else if (method === "account/rateLimits/updated" && !onKey) {
            const rates = readRates(params);
            const windows = rateWindows(params);
            if (windows.length > 0) {
              lastWindows = windows;
              yield { type: "limits", windows };
            }
            if (rates.reached && rates.credits) {
              const refusal = rateRefusal(rates);
              paidUntil = rates.resetsAt ?? now() + 60 * 60_000;
              paidMessage = refusal?.message ?? "";
              void interrupt(slot);
              yield { type: "failed", code: "paid_usage", message: paidMessage };
              return;
            }
          } else if (method === "error" && params["willRetry"] !== true) {
            lastError = params["error"];
          } else if (method === "turn/completed" && isRecord(params["turn"])) {
            const ended = params["turn"];
            if (slot.turnId !== null && ended["id"] !== slot.turnId) continue;
            completed = true;
            if (tokens && cost === null) yield { type: "usage", tokens };
            if (ended["status"] === "completed") {
              const items = Array.isArray(ended["items"]) ? ended["items"].filter(isRecord).filter((item) => item["type"] === "agentMessage") : [];
              const reported = items.map((item) => text(item["text"], 2_000_000)).filter((said) => said !== "").join("\n\n");
              // Codex lists at the end only the answer's final message, not a
              // short commentary message that arrived before it, such as "I'll
              // call the tools" ahead of a tool call (seen with Codex 0.163.0
              // on 13 December 2026, runtime/h6/test-runs/relay-live-*). Each
              // message it lists is checked against what arrived under its own id.
              const each = items.every((item) => parts.get(text(item["id"], 200)) === text(item["text"], 2_000_000));
              if (items.length > 0 && reported !== streamed && !each) {
                if (!reported.startsWith(streamed)) {
                  yield { type: "failed", code: "reply_differs", message: "The reply Codex reported at the end is not the text that arrived. What arrived is kept, marked as incomplete. Send the message again for a whole reply." };
                  return;
                }
                yield { type: "content", text: reported.slice(streamed.length) };
                streamed = reported;
              }
              // An answer that is only a picture the app kept is an answer.
              if (streamed === "" && kept === 0) {
                yield { type: "failed", code: "empty_reply", message: "Codex said it was done and gave no text." };
                return;
              }
              yield { type: "completed" };
              return;
            }
            if (ended["status"] === "interrupted" && (slot.stopping || signal.aborted)) return;
            yield { type: "failed", ...(onKey ? failureOfCodexKey : failureOfCodex)(ended["error"] ?? lastError) };
            return;
          }
        }
      } finally {
        signal.removeEventListener("abort", onAbort);
        if (!completed && slot.asked && (signal.aborted || slot.turnId !== null)) await interrupt(slot);
        relayed?.close();
        unsubscribe();
        slot.end();
        runtime.release();
        busy -= 1;
        rest();
        const forget = setTimeout(() => slots.delete(request.requestId), 60_000);
        forget.unref?.();
      }
    },

    // Stops the turn of a request, and resolves once it is seen to have ended.
    async cancel(requestId: string): Promise<void> {
      const slot = slots.get(requestId);
      if (!slot) return;
      slot.stopping = true;
      // Asked to begin a turn it has not named yet: the stop is sent once it
      // is known, as the request ends (D362).
      if (slot.turnId !== null) await interrupt(slot);
      await slot.ended;
      if (slot.stopped !== null && !(await slot.stopped)) throw new Error("Codex could not be seen to have stopped");
    },

    // The app is closing: Codex's process is ended, and seen to have ended.
    async close(): Promise<boolean> {
      if (idleTimer) clearTimeout(idleTimer);
      idleTimer = null;
      if (access !== null) over = true;
      const ended = await runtime.stop({ graceMs: 2_000, started: access !== null });
      if (!ended.ended) log(`Codex's process for chats could not be confirmed ended: ${ended.why ?? ""}`);
      return ended.ended;
    },
  };

  // Asks Codex to stop the turn; if it does not answer in time, or never said
  // which turn it began, its process is ended, with what it started. Asked
  // once, and whoever asks again waits for the same answer (D362).
  function interrupt(slot: Slot): Promise<boolean> {
    slot.stopping = true;
    return (slot.stopped ??= stopTurn(slot));
  }
  async function stopTurn(slot: Slot): Promise<boolean> {
    const current = runtime.current();
    if (!current || current.generation !== slot.generation) return true;
    if (slot.turnId !== null) {
      const asked = current.rpc.request("turn/interrupt", { threadId: slot.threadId, turnId: slot.turnId }, { timeoutMs: interruptMs }).then(
        () => true,
        () => false,
      );
      if (await Promise.race([asked, new Promise<boolean>((resolve) => setTimeout(() => resolve(false), interruptMs).unref?.())])) return true;
    }
    const killed = await runtime.kill();
    if (!killed.ended) log(`Codex's process could not be confirmed ended after a stop: ${killed.why ?? ""}`);
    return killed.ended;
  }
}

// ChatGPT on the person's plan, and beside it, for a connection they put on
// an API key (D345), a Codex of its own with that key.
export function createCodexChatAdapter(options: CodexChatOptions) {
  const usual = createCodexChat(options);
  const keyed = onePerKey((access, after) => {
    const { runtime: _plan, ...rest } = options;
    const adapter = createCodexChat({ ...rest, ...(options.keyHome ? { codexHome: options.keyHome } : {}), ...(options.keyTemp ? { commandTemp: options.keyTemp } : {}), ...(options.keyRuntime ? { runtime: options.keyRuntime(access) } : {}), access, after });
    // A key has no plan whose limits could be asked.
    (adapter as { limits?: unknown }).limits = undefined;
    return adapter;
  });
  const closeUsual = usual.close;
  return Object.assign(usual, {
    forKey(access: KeyAccess) {
      if (!options.keyHome && !options.keyRuntime) return null;
      return keyed.of(access);
    },
    // Codex takes the key as it starts: changed or forgotten, that Codex is ended.
    dropKey: keyed.drop,
    async close(): Promise<void> {
      await Promise.allSettled([closeUsual(), keyed.close()]);
    },
  });
}
