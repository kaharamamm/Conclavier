// Gemini in a conversation, through the person's own Antigravity CLI: an
// adapter of the request host (requests/host.mjs) for conversations (H2, D173).
//
// Antigravity is Google's agent for Gemini, reached here through its ACP
// server (Agent Client Protocol: JSON-RPC over its standard input and
// output). It is used for words only:
//
//   - Its settings and sign-in are in a folder of this app's own
//     (program.ts). Before each message they are checked, and its tools,
//     hooks and paid credits must be off.
//   - Each request is a new session in an empty folder of this app's own,
//     in the permission mode "default", told that it is in a chat and has no
//     tools. Every question it asks is refused, and this app offers it no
//     file system and no terminal of its own.
//   - The person's Google plan and nothing else: Antigravity must report the
//     plan it runs on, and no API key is set or passed.
//   - "completed" only when Antigravity said the turn ended normally.
//
// Antigravity keeps a copy of each session in its own folder; this app
// closes each session when its request ends, and never takes one up again.

import { lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";
import { redact, startServer } from "../codex/process.mjs";
import { chatSystemText, groupOf, joinedParts, workOf, worksInFolder } from "../chat/transcript.ts";
import type { ChatRequest } from "../chat/transcript.ts";
import { agyArguments, agyEnvironment, agyUsageArguments, agyUsageEnvironment, checkAgySettings, findAgy, readAgyUsage, writeAgySettings } from "./program.ts";
import type { Environment } from "./program.ts";
import { agyRelayServer, relayWanted, withoutRelayed } from "../relay/wanted.ts";
import type { OpenRelay, Relayed } from "../relay/wanted.ts";
import { NO_KEY, onePerKey, withoutKey } from "../payment/access.ts";
import type { KeyAccess } from "../payment/access.ts";
import { runningCost } from "../payment/prices.mjs";

export const GEMINI_ADAPTER_ID = "antigravity";

// What Antigravity said at its start that a prompt may hold (ACP
// promptCapabilities). Text is always allowed.
export interface PromptCaps {
  image: boolean;
  audio: boolean;
  embeddedContext: boolean;
}
export function readPromptCaps(hello: unknown): PromptCaps {
  const agent = isRecord(hello) && isRecord(hello["agentCapabilities"]) ? hello["agentCapabilities"] : {};
  const prompt = isRecord(agent["promptCapabilities"]) ? agent["promptCapabilities"] : {};
  return { image: prompt["image"] === true, audio: prompt["audio"] === true, embeddedContext: prompt["embeddedContext"] === true };
}
export function acceptsOf(caps: PromptCaps | null): Readonly<Record<string, boolean>> {
  if (caps === null) return Object.freeze({ image: true, text: true });
  return Object.freeze({ text: true, image: caps.image, audio: caps.audio, pdf: caps.embeddedContext, video: caps.embeddedContext });
}
// The conversation as ACP content blocks: a picture or sound as its own block,
// a PDF or video as an embedded resource with its bytes.
export function geminiPrompt(turns: Parameters<typeof joinedParts>[0], group: Parameters<typeof joinedParts>[1], caps: PromptCaps | null): { ok: true; blocks: Json[] } | { ok: false; message: string } {
  const blocks: Json[] = [];
  for (const part of joinedParts(turns, group)) {
    if (part.type === "text") {
      blocks.push({ type: "text", text: part.text });
      continue;
    }
    const { file } = part;
    if (caps !== null && acceptsOf(caps)[file.kind] !== true) return { ok: false, message: `Antigravity said at its start that it does not take ${file.kind === "image" ? "pictures" : file.kind === "audio" ? "sounds" : file.kind === "pdf" ? "PDFs" : "videos"}, so \u{201c}${file.name}\u{201d} was not given and nothing was sent.` };
    if (file.kind === "image" || file.kind === "audio") blocks.push({ type: file.kind, mimeType: file.mime, data: file.data ?? "" });
    else blocks.push({ type: "resource", resource: { uri: `file:///${encodeURIComponent(file.name)}`, mimeType: file.mime, blob: file.data ?? "" } });
  }
  return { ok: true, blocks };
}

// What a step of a lead's run gives the adapter (requests/host.mjs, workHooks).
interface WorkHooks {
  permit(question: AgyQuestion): Promise<{ allow: boolean; why?: string }>;
  used(event: { kind: string; label: string }): void;
  keepsPictures?: boolean;
  picture?(made: { bytes: Uint8Array; by?: string }): boolean;
  // The app's own tools through the relay (D267), where the app has one.
  relay?: OpenRelay;
}

// The relay (D267). Antigravity takes the app's MCP server in session/new
// (it says mcpCapabilities.http). For each tool it writes the tool's
// description as a file of its own folder, <gemini-dir>/antigravity-cli/mcp/
// <server>/<tool>.json, has Gemini read it (read_file, which asks), and
// calls the tool with call_mcp_tool {ServerName, ToolName, Arguments}, which
// asks too, with the arguments whole. Seen with agy 1.5.30 on 13 December
// 2026 (runtime/h6/probes/agy-mcp-relay-2.txt, agy-mcp-http-1.txt). Reading
// those files is allowed; a call is allowed for the relay's own tools of
// this answer, whose checks and cards are the app's (relay.mjs). Antigravity's
// own command tool stays refused, whatever the person's settings say: Gemini's
// commands are the relay's run_command, run by the app (D261, D267).
export const AGY_MCP_CALL = "call_mcp_tool";
export function relayCallOf(call: unknown): { server: string; tool: string } | null {
  const given = isRecord(call) ? call : {};
  if (text(given["name"], 80) !== AGY_MCP_CALL) return null;
  const raw = isRecord(given["rawInput"]) ? given["rawInput"] : isRecord(given["args"]) ? given["args"] : {};
  return { server: text(raw["ServerName"], 80), tool: text(raw["ToolName"], 120) };
}

// Pictures (H6, D264). Antigravity makes a picture by starting a helper of
// its own, "Image Generator", without asking anybody; the helper saves the
// picture in Antigravity's folder for the session, under the app's own
// --gemini-dir. Seen with agy 1.5.30 on 13 December 2026
// (runtime/h6/probes/agy-image-1.txt). Where pictures are off for Gemini the
// app stops the answer the moment such a helper starts; where they are on,
// the pictures in the session's folder are kept when the answer ends.
export function isPictureHelper(update: unknown): boolean {
  if (!isRecord(update)) return false;
  const name = text(update["name"], 80) || text(update["title"], 80);
  const args = isRecord(update["args"]) ? update["args"] : isRecord(update["rawInput"]) ? update["rawInput"] : {};
  return name === "invoke_subagent" && (/image/i.test(text(args["Role"], 80)) || /^image/i.test(text(args["TypeName"], 80)));
}
const PICTURE_FILE = /\.(png|jpe?g|webp)$/i;
const PICTURE_BYTES = 40 * 1024 * 1024;

// The pictures in Antigravity's folder for one session, oldest first: plain
// files directly in it, never a link and never a folder below it.
export function picturesOfSession(brain: string): Uint8Array[] {
  let names: string[];
  try {
    names = readdirSync(brain);
  } catch {
    return [];
  }
  const found: { at: number; path: string }[] = [];
  for (const name of names) {
    if (!PICTURE_FILE.test(name)) continue;
    const path = join(brain, name);
    try {
      const stat = lstatSync(path);
      if (stat.isFile() && !stat.isSymbolicLink() && stat.size > 0 && stat.size <= PICTURE_BYTES) found.push({ at: stat.mtimeMs, path });
    } catch {
      // gone in between: not a picture of this answer
    }
  }
  return found.sort((a, b) => a.at - b.at).slice(0, 8).map((entry) => new Uint8Array(readFileSync(entry.path)));
}

// Whether every path is inside a folder, as the paths really lead.
function inside(paths: string[], folder: string): boolean {
  // "/C:/x", as Antigravity writes a path once a tool is done, is "C:/x".
  const real = (given: string): string => {
    const path = given.replace(/^\/(?=[A-Za-z]:[\\/])/, "");
    try {
      return realpathSync(path);
    } catch {
      return resolve(path);
    }
  };
  const root = real(folder).toLowerCase();
  return paths.length > 0 && paths.every((path) => real(path).toLowerCase().startsWith(root + sep));
}
// The relay's server as Antigravity names it: "hermesona", or
// "hermesona_<hex>" when it already has a folder of that name (D268). Only
// the relay's server is ever given to it; its own MCP settings stay off.
export const RELAY_SERVER_NAME = /^hermesona(_[0-9a-f]{4,32})?$/i;

// Whether every path is in a folder where Antigravity wrote what it knows of
// the relay's server (the folder itself, its tools' descriptions, anything it
// keeps there): <gemini-dir>/antigravity-cli/mcp/hermesona, or a folder
// "hermesona_<hex>" there, which it makes when that name is taken (seen live,
// D268). Only the relay's server is ever given to Antigravity, so nothing of
// another server or of the person is in them.
export function relayDescriptions(paths: string[], mcpDir: string): boolean {
  if (paths.length === 0) return false;
  return paths.every((path) => {
    if (!inside([path], mcpDir)) return false;
    const rest = relative(mcpDir, path.replace(/^\/(?=[A-Za-z]:[\\/])/, ""));
    const server = rest.split(/[\\/]/)[0] ?? "";
    return RELAY_SERVER_NAME.test(server) && (rest === server || inside([path], join(mcpDir, server)));
  });
}

export interface AgyQuestion {
  kind: "web" | "read" | "write" | "command" | "other";
  paths?: string[];
  label: string;
}

// A tool call Antigravity asks about, in a run's terms (H4). Its kind is
// ACP's: read, edit, delete, move, search, execute, fetch, think, other.
// A search with locations searches files; one without, the web. Seen with
// agy 1.0 on 12 December 2026: a read asks first, with the file's path; a
// web search runs without asking (runtime/h4/probes).
export function questionOfAgy(call: unknown, folder: string): AgyQuestion {
  const given = isRecord(call) ? call : {};
  const kind = text(given["kind"], 20);
  const label = text(given["title"], 300) || text(given["name"], 80) || "A tool";
  const raw = isRecord(given["rawInput"]) ? given["rawInput"] : {};
  const named = [raw["Path"], raw["path"], raw["file_path"], raw["AbsolutePath"]].filter((value): value is string => typeof value === "string" && value !== "");
  const located = (Array.isArray(given["locations"]) ? given["locations"] : []).filter(isRecord).map((entry) => text(entry["path"], 4_096)).filter((path) => path !== "");
  const paths = [...new Set([...located, ...named])];
  // One file reads by its name, as another AI's does, not as "File /...".
  // It gives the same file twice, as "/C:/x/a" and as "C:\\x\\a".
  const files = [...new Map(paths.map((path) => path.replace(/^\/(?=[A-Za-z]:[\\/])/, "").replace(/\\/g, "/")).map((path) => [path.toLowerCase(), path])).values()];
  const worded = (verb: string): string => (files.length === 1 ? `${verb} ${files[0]}` : label);
  if (kind === "read") return { kind: "read", paths: paths.length > 0 ? paths : [folder], label: worded("Read") };
  if (kind === "edit" || kind === "delete" || kind === "move") return { kind: "write", paths, label: worded(kind === "delete" ? "Removed" : "Changed") };
  if (kind === "search") return paths.length > 0 ? { kind: "read", paths, label } : { kind: "web", label };
  if (kind === "fetch") return { kind: "web", label };
  if (kind === "execute") return { kind: "command", label };
  return { kind: "other", label };
}

type Json = Record<string, unknown>;
const isRecord = (value: unknown): value is Json => value !== null && typeof value === "object" && !Array.isArray(value);
const text = (value: unknown, max = 300): string => (typeof value === "string" ? value.slice(0, max) : "");
const MAX_LINE = 16 * 1024 * 1024;

interface Ended {
  ended: boolean;
  why: string | null;
}
export interface ProgramHandle {
  pid: number | undefined;
  closed: Promise<void>;
  write(text: string): boolean;
  closeInput(): void;
  end(graceMs?: number): Promise<Ended>;
  running(): boolean;
  stderr(): string;
}
export interface StartOptions {
  name: string;
  command: string;
  args: string[];
  env: Record<string, string>;
  cwd: string;
  onData: (chunk: string) => void;
  stderrBytes: number;
}

export interface GeminiAdapterOptions {
  // Antigravity's own folder for this app, and the empty folder sessions run in.
  geminiDir: string;
  // The home folder whose ".gemini" is geminiDir, for "agy usage" (H3).
  geminiHome?: string | null;
  // On the person's API key (D345): a folder of its own for it. Without one,
  // Gemini is on a plan only.
  keyDir?: string;
  room: string;
  find?: () => string | null;
  env?: Environment;
  start?: (options: StartOptions) => ProgramHandle;
  // Whether the settings are written and checked (the tests' stand-in has none).
  ownSettings?: boolean;
  startMs?: number;
  callMs?: number;
  interruptMs?: number;
  idleMs?: number;
  heartbeatMs?: number;
  now?: () => number;
  log?: (message: string) => void;
}

class Refused extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

// One running Antigravity, and the conversation with it.
interface Server {
  handle: ProgramHandle;
  request(method: string, params: unknown, timeoutMs: number): Promise<unknown>;
  notify(method: string, params: unknown): void;
  listen(sessionId: string, listener: (update: Json) => void): () => void;
  gone: boolean;
}

// What a session is opened with, read from Antigravity's answer.
export interface Opened {
  sessionId: string;
  tier: string | null;
  mode: string | null;
  models: { model: string; efforts: string[] | null }[];
  model: string | null;
}

export function readOpened(answer: unknown): Opened | null {
  if (!isRecord(answer) || typeof answer["sessionId"] !== "string") return null;
  const meta = isRecord(answer["_meta"]) && isRecord(answer["_meta"]["antigravity"]) ? answer["_meta"]["antigravity"] : {};
  const tier = isRecord(meta["tier"]) ? text(meta["tier"]["name"], 60) || null : null;
  const modes = isRecord(answer["modes"]) ? answer["modes"] : {};
  const options = Array.isArray(answer["configOptions"]) ? answer["configOptions"].filter(isRecord) : [];
  const valuesOf = (id: string): string[] => {
    const option = options.find((entry) => entry["id"] === id);
    return Array.isArray(option?.["options"]) ? option["options"].filter(isRecord).map((entry) => text(entry["value"], 120)).filter((value) => value !== "") : [];
  };
  const modelOption = options.find((entry) => entry["id"] === "model");
  const efforts = valuesOf("thought_level").filter((effort) => /^[a-z]+$/.test(effort));
  // The Gemini seat lists Gemini's own models: Antigravity offers others too.
  const models = valuesOf("model")
    .filter((model) => /^gemini-/i.test(model) && !/orchestrator/i.test(model))
    .map((model) => ({ model, efforts: efforts.length > 0 ? efforts : null }));
  return {
    sessionId: answer["sessionId"].slice(0, 200),
    tier,
    mode: typeof modes["currentModeId"] === "string" ? modes["currentModeId"] : null,
    models,
    model: text(modelOption?.["currentValue"], 120) || null,
  };
}

// A reason not to use a session, from what it was opened with; null when there is none.
export function refusalOfOpened(opened: Opened, key = false): { code: string; message: string } | null {
  if (key) return opened.tier === null ? null : { code: "key_not_used", message: "Antigravity named a Google plan and not the API key this app gave it, so nothing was sent." };
  if (opened.tier === null) return { code: "no_plan", message: "Antigravity did not name the Google plan it runs on, so this app does not use it: it runs Gemini only on your own plan." };
  return null;
}

// What a turn's end says, in words; null for a normal end.
export function failureOfStop(stopReason: string): { code: string; message: string } | null {
  if (stopReason === "end_turn") return null;
  if (stopReason === "max_tokens") return { code: "too_long", message: "Gemini\u{2019}s reply reached the longest a reply may be, and was cut there. What arrived is kept." };
  if (stopReason === "max_turn_requests") return { code: "too_many_steps", message: "Gemini took more steps than one reply may take. What arrived is kept." };
  if (stopReason === "refusal") return { code: "refused", message: "Gemini declined to answer this." };
  return { code: "gemini_failed", message: `Antigravity ended the reply without finishing it (${stopReason.replace(/[^a-z_]/gi, "").slice(0, 30) || "no reason given"}).` };
}

// An error Antigravity answered with, in words.
// What says that the plan has no more for now. Another limit, of time or of
// tokens, is not that (D362).
const USED_UP = /\bquota\b|RESOURCE_EXHAUSTED|\bresources? (?:has been |is )?exhausted|\b429\b|too many requests|\b(?:usage|rate|request)[ _-]?limits?\b/i;
export function failureOfError(error: unknown): { code: string; message: string } {
  const message = isRecord(error) ? redact(text(error["message"], 400)) : redact(String(error)).slice(0, 400);
  if (/auth/i.test(message) && /required|expired|sign/i.test(message)) return { code: "not_signed_in", message: "Antigravity is not signed in for this app. Sign in once with \u{201c}agy acp --login\u{201d} and this app\u{2019}s folder for Antigravity." };
  if (USED_UP.test(message)) return { code: "limit", message: `Your Google plan\u{2019}s quota for Gemini is used up for now. Paid AI credits are off, so nothing more is sent until it resets.${message ? ` Antigravity said: ${message}` : ""}` };
  return { code: "gemini_failed", message: message ? `Antigravity said the reply failed: ${message}` : "Antigravity said the reply failed." };
}

// The same on the person's API key (D345), in this app's own words.
export function failureOfKeyError(error: unknown): { code: string; message: string } {
  const said = isRecord(error) ? text(error["message"], 4_000) : String(error).slice(0, 4_000);
  if (/API_KEY_INVALID|API key not valid|API key expired|PERMISSION_DENIED|UNAUTHENTICATED|error 40[13]\b|authentication required/i.test(said)) return { code: "key_refused", message: "Google did not accept the API key. Put in another one in Settings, Accounts & services." };
  if (/RESOURCE_EXHAUSTED|error 429\b|quota/i.test(said)) return { code: "key_busy", message: "Google takes no more requests with this API key for the moment: too many at once, or its account has no credit left." };
  return failureOfError({ message: said.replace(/\bAIza\S+/g, "[secret]").slice(0, 400) });
}

// A request of the model that failed comes from Antigravity as a piece of the
// reply, and the turn then ends as if it had been answered (seen with
// Antigravity 1.6.1 on 21 December 2026, runtime/h8/keys). It is not a reply.
export function errorInReply(piece: string): string | null {
  const found = /^\s*\u26a0\ufe0f?\s*agent executor error:\s*([\s\S]*)$/i.exec(piece);
  return found ? (found[1] ?? "").split(", Details:")[0]!.trim().slice(0, 2_000) : null;
}

interface Slot {
  sessionId: string | null;
  server: Server | null;
  stopping: boolean;
  // The message was handed over: there is something to stop.
  prompted: boolean;
  // The one stop of its turn: whether it was seen to end.
  stopped: Promise<boolean> | null;
  // Antigravity answered the prompt, in whatever way.
  answered: Promise<void>;
  answer: () => void;
  // The request is over here.
  ended: Promise<void>;
  end: () => void;
}

function createGemini({
  geminiDir,
  geminiHome = null,
  room,
  find = () => findAgy(),
  env = process.env as Environment,
  start = startServer as unknown as (options: StartOptions) => ProgramHandle,
  ownSettings = true,
  startMs = 45_000,
  callMs = 45_000,
  interruptMs = 10_000,
  idleMs = 10 * 60_000,
  heartbeatMs = 5_000,
  now = () => Date.now(),
  log = () => {},
  keyDir,
  access = null,
  after = undefined,
}: GeminiAdapterOptions & { access?: KeyAccess | null; after?: (() => Promise<boolean>) | undefined }) {
  const onKey = access !== null;
  const failureOf = onKey ? failureOfKeyError : failureOfError;
  let server: Server | null = null;
  // What Antigravity said at its last start that a prompt may hold (H6).
  let promptCaps: PromptCaps | null = null;
  let starting: Promise<Server> | null = null;
  const living = new Set<ProgramHandle>();
  const slots = new Map<string, Slot>();
  // In a step of a run: who answers the questions of a session, by its id.
  const permits = new Map<string, (params: Json) => Promise<Json>>();
  let busy = 0;
  let idleTimer: NodeJS.Timeout | null = null;
  let lastModels: { at: number; models: Opened["models"] } | null = null;

  function rest(): void {
    if (idleTimer) clearTimeout(idleTimer);
    idleTimer = null;
    if (busy > 0) return;
    idleTimer = setTimeout(() => {
      idleTimer = null;
      if (busy === 0 && server) void endServer(server, 2_000);
    }, idleMs);
    idleTimer.unref?.();
  }

  // Ends one. From now on nobody is given it, and another is started only
  // once this one has ended (D362).
  let ending: Promise<unknown> | null = null;
  function endServer(given: Server, graceMs: number): Promise<Ended> {
    if (server === given) server = null;
    const done = given.handle.end(graceMs);
    const all = Promise.allSettled([ending, done]).then(() => {
      if (ending === all) ending = null;
    });
    ending = all;
    return done;
  }

  // Starts Antigravity and has it say what it is. One start at a time.
  async function launch(): Promise<Server> {
    const command = find();
    if (command === null) throw new Refused("not_installed", onKey ? "Antigravity CLI was not found on this computer. Install it from antigravity.google." : "Antigravity CLI was not found on this computer. Install it from antigravity.google, then sign in once for this app.");
    const secret = access?.key() ?? null;
    if (onKey && secret === null) throw new Refused(NO_KEY("Gemini").code, NO_KEY("Gemini").message);
    if (ownSettings) {
      writeAgySettings(geminiDir, onKey);
      const problems = checkAgySettings(geminiDir, onKey);
      if (problems.length > 0) throw new Refused("unexpected_settings", `Antigravity does not run with the settings this app requires: ${problems.join("; ")}.`);
    }
    mkdirSync(room, { recursive: true });
    const pending = new Map<number, { resolve: (value: unknown) => void; reject: (error: unknown) => void }>();
    const listeners = new Map<string, Set<(update: Json) => void>>();
    let next = 0;
    let partial = "";
    let handle: ProgramHandle;
    const made: Server = {
      handle: null as unknown as ProgramHandle,
      gone: false,
      request(method, params, timeoutMs) {
        return new Promise((resolve, reject) => {
          next += 1;
          const id = next;
          const timer = setTimeout(() => {
            pending.delete(id);
            reject(new Error(`Antigravity did not answer ${method} within this app\u{2019}s time limit`));
          }, timeoutMs);
          timer.unref?.();
          pending.set(id, {
            resolve: (value) => {
              clearTimeout(timer);
              resolve(value);
            },
            reject: (error) => {
              clearTimeout(timer);
              reject(error);
            },
          });
          if (!handle.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`)) {
            pending.delete(id);
            clearTimeout(timer);
            reject(new Error("Antigravity could not be written to"));
          }
        });
      },
      notify(method, params) {
        handle.write(`${JSON.stringify({ jsonrpc: "2.0", method, params })}\n`);
      },
      listen(sessionId, listener) {
        const set = listeners.get(sessionId) ?? new Set();
        set.add(listener);
        listeners.set(sessionId, set);
        return () => set.delete(listener);
      },
    };
    const answer = (id: unknown, result: unknown, error?: { code: number; message: string }): void => {
      handle.write(`${JSON.stringify(error ? { jsonrpc: "2.0", id, error } : { jsonrpc: "2.0", id, result })}\n`);
    };
    const onMessage = (message: Json): void => {
      const id = message["id"];
      const method = typeof message["method"] === "string" ? message["method"] : null;
      if (method === null && typeof id === "number" && pending.has(id)) {
        const waiting = pending.get(id);
        pending.delete(id);
        if (isRecord(message["error"])) waiting?.reject(Object.assign(new Error(text(message["error"]["message"], 400) || "Antigravity answered with an error"), { rpc: message["error"] }));
        else waiting?.resolve(message["result"]);
        return;
      }
      if (method !== null && id !== undefined && id !== null) {
        // A question of the agent's. A chat asks nothing of anybody; a step
        // of a run asks the run (H4).
        const params = isRecord(message["params"]) ? message["params"] : {};
        const handler = method === "session/request_permission" ? permits.get(text(params["sessionId"], 200)) : undefined;
        if (handler) {
          void handler(params).then(
            (outcome) => answer(id, { outcome }),
            () => answer(id, { outcome: { outcome: "cancelled" } }),
          );
          return;
        }
        if (method === "session/request_permission") answer(id, { outcome: { outcome: "cancelled" } });
        else answer(id, null, { code: -32601, message: "This app offers nothing of that kind." });
        log(`Antigravity asked something in a chat (${method.slice(0, 60)}); it was refused`);
        return;
      }
      if (method === "session/update" && isRecord(message["params"])) {
        const sessionId = text(message["params"]["sessionId"], 200);
        const update = isRecord(message["params"]["update"]) ? message["params"]["update"] : null;
        if (update) for (const listener of listeners.get(sessionId) ?? []) listener(update);
      }
    };
    try {
      handle = start({
        name: "Antigravity",
        command,
        args: agyArguments({ geminiDir }),
        env: agyEnvironment(env, secret?.reveal() ?? null),
        cwd: room,
        stderrBytes: 8_000,
        onData(chunk) {
          partial += chunk;
          if (partial.length > MAX_LINE) {
            log("Antigravity printed a line longer than this app reads; it is ended");
            partial = "";
            void endServer(made, 0);
            return;
          }
          let at = partial.indexOf("\n");
          while (at >= 0) {
            const line = partial.slice(0, at).trim();
            partial = partial.slice(at + 1);
            if (line !== "") {
              try {
                const parsed = JSON.parse(line) as unknown;
                if (isRecord(parsed)) onMessage(parsed);
              } catch {
                // Not a message of the protocol: not used.
              }
            }
            at = partial.indexOf("\n");
          }
        },
      });
    } catch (error) {
      throw new Refused("not_started", `Antigravity could not be started: ${error instanceof Error ? error.message : String(error)}`);
    }
    made.handle = handle;
    living.add(handle);
    void handle.closed.then(() => {
      living.delete(handle);
      made.gone = true;
      if (server === made) server = null;
      for (const waiting of pending.values()) waiting.reject(new Error("Antigravity\u{2019}s process ended"));
      pending.clear();
      for (const set of listeners.values()) for (const listener of set) listener({ sessionUpdate: "hermesona_gone" });
    });
    try {
      const hello = await made.request("initialize", { protocolVersion: 1, clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false }, clientInfo: { name: "conclavier", title: "Conclavier", version: "0.1.0" } }, startMs);
      if (!isRecord(hello) || hello["protocolVersion"] !== 1) throw new Refused("unexpected_start", "Antigravity did not answer as the ACP version this app speaks.");
      promptCaps = readPromptCaps(hello);
      return made;
    } catch (error) {
      await handle.end(0);
      if (error instanceof Refused) throw error;
      throw new Refused("not_started", `Antigravity did not start: ${withoutKey(access, redact(error instanceof Error ? error.message : String(error))).slice(0, 300)}`);
    }
  }

  let over = false;
  async function ensure(): Promise<Server> {
    if (server && !server.gone) return server;
    // An earlier one with another key is seen to end first.
    starting ??= (async () => {
      if (ending !== null) await ending;
      if (after && !(await after())) throw new Refused("not_started", "The Antigravity that ran with your earlier key could not be seen to end. Close Conclavier and open it again.");
      // One whose key was changed or forgotten starts nothing any more.
      if (over) throw new Refused("not_started", "Your key was changed. Try again.");
      return launch();
    })().finally(() => {
      starting = null;
    });
    server = await starting;
    return server;
  }

  // A session, opened in the empty folder, in the mode "default", on the
  // person's plan. Throws Refused when not.
  async function open(given: Server, systemText: string, cwd: string = room, mcpServers: Record<string, unknown>[] = []): Promise<Opened> {
    let answer: unknown;
    try {
      answer = await given.request("session/new", { cwd, mcpServers, _meta: { antigravity: { systemPrompt: { append: systemText } } } }, callMs);
    } catch (error) {
      const failure = failureOf(isRecord(error) && isRecord((error as { rpc?: unknown }).rpc) ? (error as { rpc: unknown }).rpc : error);
      throw new Refused(failure.code, failure.message);
    }
    const opened = readOpened(answer);
    if (opened === null) throw new Refused("unexpected_start", "Antigravity did not say what session it opened.");
    const refusal = refusalOfOpened(opened, onKey);
    if (refusal !== null) {
      void close(given, opened.sessionId);
      throw new Refused(refusal.code, refusal.message);
    }
    if (opened.mode !== "default") {
      await given.request("session/set_mode", { sessionId: opened.sessionId, modeId: "default" }, callMs);
      opened.mode = "default";
    }
    lastModels = { at: now(), models: opened.models };
    return opened;
  }

  async function close(given: Server, sessionId: string): Promise<void> {
    if (given.gone) return;
    await given.request("session/close", { sessionId }, 5_000).catch(() => {});
  }

  const failed = (code: string, message: string) => ({ type: "failed", code, message });

  return {
    id: GEMINI_ADAPTER_ID,
    label: "Gemini through Antigravity",
    providers: ["google", "gemini"],
    routes: onKey ? ["api_key"] : keyDir ? ["subscription", "api_key"] : ["subscription"],
    kind: "conversation",
    describes: { label: "Gemini", provider: "Google", route: "subscription" },
    // The files it is given with a message (H6), as Antigravity said at its
    // start that it takes them; before it has started once, pictures and
    // text files, which it is asked about again when the message goes.
    get accepts() {
      return acceptsOf(promptCaps);
    },

    // What is left of the Google plan's quotas for Gemini, as "agy usage"
    // reports it: on the person's action, never on a timer. Started from
    // codex/process.mjs like every program, with this app's home folder, so
    // that it reads this app's sign-in and not the person's own.
    async limits(): Promise<ReturnType<typeof readAgyUsage>> {
      if (geminiHome === null) return [];
      const command = find();
      if (command === null) return [];
      let output = "";
      mkdirSync(room, { recursive: true });
      const handle = start({
        name: "Antigravity",
        command,
        args: agyUsageArguments(),
        env: agyUsageEnvironment(env, geminiHome),
        cwd: room,
        stderrBytes: 4_000,
        onData(chunk) {
          if (output.length < 200_000) output += chunk;
        },
      });
      living.add(handle);
      try {
        handle.closeInput();
        const finished = await Promise.race([handle.closed.then(() => true), new Promise<boolean>((resolve) => setTimeout(() => resolve(false), callMs).unref?.())]);
        if (!finished) throw new Error("Antigravity did not say what is left within this app\u{2019}s time limit");
        return readAgyUsage(output);
      } finally {
        if (handle.running()) await handle.end(0);
        living.delete(handle);
      }
    },

    // Starts Antigravity and opens a session, which reaches no model. It sends no message.
    async check() {
      busy += 1;
      try {
        const given = await ensure();
        const opened = await open(given, chatSystemText({ who: "Gemini" }));
        await close(given, opened.sessionId);
        return { discovered: true, authenticated: true, reachable: true };
      } catch (error) {
        const code = error instanceof Refused ? error.code : "not_started";
        const message = error instanceof Error ? error.message : String(error);
        return { discovered: code !== "not_installed", authenticated: false, reachable: false, error: message };
      } finally {
        busy -= 1;
        rest();
      }
    },

    async listModels() {
      if (lastModels !== null && now() - lastModels.at < 60_000) return lastModels.models;
      busy += 1;
      try {
        const given = await ensure();
        const opened = await open(given, chatSystemText({ who: "Gemini" }));
        await close(given, opened.sessionId);
        return opened.models;
      } finally {
        busy -= 1;
        rest();
      }
    },

    async prepare(): Promise<{ ok: true } | { ok: false; code: string; message: string }> {
      busy += 1;
      try {
        if (access !== null && access.key() === null) return { ok: false, ...NO_KEY("Gemini") };
        await ensure();
        if (ownSettings) {
          const problems = checkAgySettings(geminiDir, onKey);
          if (problems.length > 0) return { ok: false, code: "unexpected_settings", message: `Antigravity does not run with the settings this app requires: ${problems.join("; ")}.` };
        }
        return { ok: true };
      } catch (error) {
        return { ok: false, code: error instanceof Refused ? error.code : "not_ready", message: error instanceof Error ? error.message : String(error) };
      } finally {
        busy -= 1;
        rest();
      }
    },

    async *send(request: ChatRequest, { signal, work: hooks = null }: { signal: AbortSignal; work?: WorkHooks | null }) {
      busy += 1;
      if (idleTimer) clearTimeout(idleTimer);
      const group = groupOf(request.group);
      let work = workOf(request.work);
      // A picture's price is not one this app can work out, so none is made on a key.
      if (onKey && work !== null) work = { ...work, tools: { ...work.tools, pictures: false } };
      // A member's step works in the run's folder, with its questions put to the run.
      const folder = worksInFolder(work) && hooks ? work!.folder : null;
      let relayed: Relayed | null = null;
      const mcpDir = join(geminiDir, "antigravity-cli", "mcp");
      const counted = new Set<string>();
      let markEnded: () => void = () => {};
      let markAnswered: () => void = () => {};
      const slot: Slot = {
        sessionId: null,
        server: null,
        stopping: false,
        prompted: false,
        stopped: null,
        answered: new Promise<void>((resolve) => (markAnswered = resolve)),
        answer: () => markAnswered(),
        ended: new Promise<void>((resolve) => (markEnded = resolve)),
        end: () => markEnded(),
      };
      slots.set(request.requestId, slot);
      const queue: Json[] = [];
      let wake: (() => void) | null = null;
      const poke = (): void => {
        const done = wake;
        wake = null;
        done?.();
      };
      const onAbort = (): void => poke();
      signal.addEventListener("abort", onAbort, { once: true });
      let unlisten: () => void = () => {};
      let ended = false;
      try {
        let given: Server;
        let opened: Opened;
        try {
          given = await ensure();
          if (ownSettings) {
            const problems = checkAgySettings(geminiDir, onKey);
            if (problems.length > 0) throw new Refused("unexpected_settings", `Antigravity does not run with the settings this app requires: ${problems.join("; ")}.`);
          }
          // The website tabs, the programs and the commands of a chat,
          // through the relay (D267).
          if (work !== null && folder !== null) {
            const wanted = relayWanted(work, true);
            if (wanted.names.length > 0) {
              relayed = hooks?.relay ? await hooks.relay(wanted).catch(() => null) : null;
              if (relayed === null) work = withoutRelayed(work, true);
            }
          }
          if (work !== null && relayed === null) work = withoutRelayed(work, true);
          opened = await open(given, chatSystemText({ who: "Gemini", instructions: request.instructions ?? "", group, work, own: Boolean(work?.ownRules || work?.skills?.length) }), folder ?? room, relayed ? [agyRelayServer(relayed)] : []);
        } catch (error) {
          if (error instanceof Refused) {
            yield failed(error.code, error.message);
            return;
          }
          throw error;
        }
        slot.server = given;
        slot.sessionId = opened.sessionId;
        if (folder !== null && hooks !== null) {
          const askRun = hooks;
          const brain = join(geminiDir, "antigravity-cli", "brain", opened.sessionId);
          const relayNow = relayed;
          permits.set(opened.sessionId, async (params) => {
            const options = (Array.isArray(params["options"]) ? params["options"] : []).filter(isRecord);
            const pick = (kind: string): string | null => {
              const found = options.find((option) => option["kind"] === kind)?.["optionId"];
              return typeof found === "string" ? found : null;
            };
            const decided = (allow: boolean) => {
              const id = pick(allow ? "allow_once" : "reject_once");
              return id !== null ? { outcome: "selected", optionId: id } : { outcome: "cancelled" };
            };
            // A tool of the relay: its checks are the app's, done when it is called.
            const mcp = relayCallOf(params["toolCall"]);
            if (mcp !== null) {
              const ours = relayNow !== null && RELAY_SERVER_NAME.test(mcp.server) && relayNow.listed.includes(mcp.tool);
              if (!ours) askRun.used({ kind: "refused", label: `Not used: the tool \u{201c}${mcp.tool.slice(0, 60)}\u{201d}, which the app does not offer here` });
              return decided(ours);
            }
            const asked = questionOfAgy(params["toolCall"], folder);
            // Antigravity's own commands: never (D261, D267).
            if (asked.kind === "command") {
              askRun.used({ kind: "refused", label: `Not run: ${asked.label.slice(0, 200)}, with Antigravity\u{2019}s own command tool. Gemini\u{2019}s commands are run by the app.` });
              return decided(false);
            }
            // Reading the descriptions Antigravity wrote of the relay's tools.
            if (relayNow !== null && asked.kind === "read" && relayDescriptions(asked.paths ?? [], mcpDir)) return decided(true);
            // Anything else in Antigravity's own folder of tools is refused by
            // the app, not put to the person (seen live: a guessed instructions.md).
            if (asked.kind === "read" && (asked.paths ?? []).some((path) => inside([path], mcpDir))) {
              askRun.used({ kind: "refused", label: "Not read: a file in Antigravity\u{2019}s own folder of tools that is not about the app\u{2019}s tools" });
              return decided(false);
            }
            // Antigravity's own folder for the session is named in words, not by its path.
            const question = { ...asked, label: [brain, brain.replaceAll("\\", "/")].reduce((label, form) => label.split(form).join("its picture folder"), asked.label) };
            // Gemini looking at a picture its helper just made, or reading and
            // writing its own notes, in its own folder for this session
            // (inside the app's Gemini folder, never the person's files):
            // nothing asked (D264; writes since D298, the owner's choice).
            const look = (question.kind === "read" || question.kind === "write") && (question.paths ?? []).length > 0 && inside(question.paths ?? [], brain);
            let said: { allow: boolean };
            try {
              said = look ? { allow: true } : await askRun.permit(question);
            } catch {
              said = { allow: false };
            }
            const allow = pick("allow_once");
            const reject = pick("reject_once");
            if (said.allow && allow !== null) return { outcome: "selected", optionId: allow };
            return reject !== null ? { outcome: "selected", optionId: reject } : { outcome: "cancelled" };
          });
        }
        if (signal.aborted) return;
        // The model and the thinking level the seat names, where the session
        // offers them. Stopped meanwhile, nothing is handed over (D362).
        if (request.model && request.model !== opened.model) {
          if (!opened.models.some((entry) => entry.model === request.model)) {
            yield failed("no_model", `Antigravity does not offer the model ${request.model} to this account now. Check the connection again.`);
            return;
          }
          await given.request("session/set_config_option", { sessionId: opened.sessionId, configId: "model", value: request.model }, callMs);
        }
        if (signal.aborted) return;
        if (request.effort) await given.request("session/set_config_option", { sessionId: opened.sessionId, configId: "thought_level", value: request.effort }, callMs);
        if (signal.aborted) return;
        unlisten = given.listen(opened.sessionId, (update) => {
          queue.push(update);
          poke();
        });
        let outcome: { stopReason?: string; error?: unknown; usage?: Json } | null = null;
        const prompt = geminiPrompt(request.input, group, promptCaps);
        if (!prompt.ok) {
          yield { type: "failed", code: "file_not_sendable", message: prompt.message };
          return;
        }
        slot.prompted = true;
        void given.request("session/prompt", { sessionId: opened.sessionId, prompt: prompt.blocks }, 24 * 60 * 60_000).then(
          (result) => {
            outcome = { stopReason: isRecord(result) ? text(result["stopReason"], 40) : "", ...(isRecord(result) && isRecord(result["usage"]) ? { usage: result["usage"] } : {}) };
            slot.answer();
            poke();
          },
          (error: unknown) => {
            outcome = { error: isRecord((error as { rpc?: unknown })?.rpc) ? (error as { rpc: unknown }).rpc : error };
            slot.answer();
            poke();
          },
        );
        yield { type: "acknowledged", providerRef: opened.sessionId, paidBy: onKey ? "key" : "plan", plan: opened.tier, model: request.model ?? opened.model };
        let streamed = "";
        let tokens: { input: number; output: number } | null = null;
        const cost = onKey ? runningCost("google", request.model ?? opened.model) : null;
        const costTo = (usage: Json) => {
          const cached = Number(usage["cachedReadTokens"]) || 0;
          const total = { input: (Number(usage["inputTokens"]) || 0) + cached, output: Number(usage["outputTokens"]) || 0, cached };
          return { type: "usage", tokens: { input: total.input, output: total.output }, cost: { usd: cost!.upTo(total), certainty: "estimated" } };
        };
        // An error that came as a piece of the reply, held until it is known
        // whether anything follows it.
        let held: { piece: string; error: string } | null = null;
        let lastTold = now();
        const picturesOn = work?.tools.pictures === true && hooks?.keepsPictures === true;
        const brain = join(geminiDir, "antigravity-cli", "brain", opened.sessionId);
        let pictureStopped = false;
        for (;;) {
          const update = queue.shift();
          if (update !== undefined) {
            const kind = update["sessionUpdate"];
            if ((kind === "tool_call" || kind === "tool_call_update") && !picturesOn && !pictureStopped && isPictureHelper(update)) {
              pictureStopped = true;
              hooks?.used({ kind: "refused", label: "Stopped: Gemini began making a picture, and pictures are off for it" });
              given.notify("session/cancel", { sessionId: opened.sessionId });
            }
            if (kind === "agent_message_chunk" && isRecord(update["content"]) && update["content"]["type"] === "text") {
              let piece = text(update["content"]["text"], 2_000_000);
              if (held !== null && piece.trim() !== "") {
                piece = `${held.piece}${piece}`;
                held = null;
              } else {
                const error = errorInReply(piece);
                if (error !== null) {
                  held = { piece, error };
                  continue;
                }
              }
              if (piece !== "") {
                streamed += piece;
                lastTold = now();
                yield { type: "content", text: piece };
              }
            } else if (kind === "tool_call_update" && hooks !== null && update["status"] === "completed" && !counted.has(text(update["toolCallId"], 200))) {
              // A tool that was used, whether it asked or not (a web search does not).
              counted.add(text(update["toolCallId"], 200));
              const used = questionOfAgy(update, folder ?? room);
              if (cost !== null && used.kind === "web") yield { type: "usage", cost: { usd: cost.search(), certainty: "estimated" } };
              // A tool of the relay says what it did itself (chat/tools.mjs);
              // reading its descriptions is Antigravity's own business.
              const ofRelay = relayCallOf(update) !== null || (used.kind === "read" && relayed !== null && relayDescriptions(used.paths ?? [], mcpDir));
              // The picture helper is told by the picture it made; Gemini
              // looking at that picture is said in words, not by its path.
              // In its own folder for the session Antigravity also keeps a long
              // answer of a tool as a text file, and reads it back (seen with
              // agy 1.5.30 on 13 December 2026: .system_generated/steps/<n>/
              // output.txt): its own business, not a line of its own.
              const ofSession = (used.kind === "read" || used.kind === "write") && (used.paths ?? []).length > 0 && inside(used.paths ?? [], brain);
              const picture = ofSession && used.kind === "read" && (used.paths ?? []).every((path) => /\.(png|jpe?g|webp|gif)$/i.test(path));
              if (!isPictureHelper(update) && !ofRelay && (!ofSession || picture)) hooks.used(picture ? { kind: "look", label: "Looked at the picture it made" } : { kind: used.kind, label: used.label });
            } else if (kind === "usage_update" && isRecord(update["_meta"]) && isRecord(update["_meta"]["antigravity"]) && isRecord(update["_meta"]["antigravity"]["turnUsage"])) {
              const usage = update["_meta"]["antigravity"]["turnUsage"];
              tokens = { input: Number(usage["inputTokens"]) || 0, output: (Number(usage["outputTokens"]) || 0) };
              if (cost !== null) yield costTo(usage);
            } else if (kind === "hermesona_gone" && outcome === null) {
              throw new Error("Antigravity\u{2019}s process ended before it said how the reply ended");
            }
            continue;
          }
          if (outcome !== null) {
            const settled: { stopReason?: string; error?: unknown; usage?: Json } = outcome;
            ended = true;
            if (cost !== null) {
              if (settled.usage) yield costTo(settled.usage);
            } else if (tokens) yield { type: "usage", tokens };
            let kept = 0;
            if (picturesOn) for (const bytes of picturesOfSession(brain)) if (hooks!.picture?.({ bytes, by: "Antigravity" }) === true) kept += 1;
            if (pictureStopped && settled.error === undefined && settled.stopReason === "cancelled" && !slot.stopping && !signal.aborted) {
              yield failed("picture_off", "Gemini began making a picture, and pictures are off for it in Settings, What the AIs may use, so the app stopped this answer. What arrived is kept.");
              return;
            }
            if (settled.error !== undefined) {
              // A program that died said nothing of how the reply ended: not a failure it reported.
              if (given.gone) throw new Error("Antigravity\u{2019}s process ended before it said how the reply ended");
              const failure = failureOf(settled.error);
              yield failed(failure.code, failure.message);
              return;
            }
            if (settled.stopReason === "cancelled" && (slot.stopping || signal.aborted)) return;
            if (held !== null) {
              const failure = failureOf({ message: held.error });
              yield failed(failure.code, failure.message);
              return;
            }
            const failure = failureOfStop(settled.stopReason ?? "");
            if (failure !== null) {
              yield failed(failure.code, failure.message);
              return;
            }
            // An answer that is only a picture the app kept is an answer.
            if (streamed === "" && kept === 0) {
              yield failed("empty_reply", "Antigravity said it was done and gave no text.");
              return;
            }
            yield { type: "completed" };
            return;
          }
          if (signal.aborted) return;
          await new Promise<void>((resolve) => {
            wake = resolve;
            const beat = setTimeout(resolve, heartbeatMs);
            beat.unref?.();
          });
          if (now() - lastTold >= heartbeatMs) {
            lastTold = now();
            yield { type: "acknowledged" };
          }
        }
      } finally {
        signal.removeEventListener("abort", onAbort);
        relayed?.close();
        unlisten();
        if (slot.sessionId !== null) permits.delete(slot.sessionId);
        if (!ended && slot.prompted) await interrupt(slot);
        if (slot.server && slot.sessionId) await close(slot.server, slot.sessionId);
        slot.end();
        busy -= 1;
        rest();
        const forget = setTimeout(() => slots.delete(request.requestId), 60_000);
        forget.unref?.();
      }
    },

    async cancel(requestId: string): Promise<void> {
      const slot = slots.get(requestId);
      if (!slot) return;
      slot.stopping = true;
      if (slot.prompted) await interrupt(slot);
      await slot.ended;
      if (slot.stopped !== null && !(await slot.stopped)) throw new Error("Antigravity could not be seen to have stopped");
    },

    async close(): Promise<boolean> {
      if (idleTimer) clearTimeout(idleTimer);
      idleTimer = null;
      if (access !== null) {
        over = true;
        // One that is only being started is waited for, then ended too.
        await starting?.catch(() => {});
      }
      const ends = await Promise.all([...living].map((handle) => (handle.running() ? handle.end(2_000).then((end) => end.ended, () => false) : handle.closed.then(() => true, () => true))));
      return ends.every(Boolean);
    },
  };

  // Asks Antigravity to stop the turn, and waits a bounded time to hear it
  // end; if it does not, its process is ended. Asked once, and whoever asks
  // again waits for the same answer, so that the session is closed only after
  // its turn has ended (D362).
  function interrupt(slot: Slot): Promise<boolean> {
    slot.stopping = true;
    return (slot.stopped ??= stopTurn(slot));
  }
  async function stopTurn(slot: Slot): Promise<boolean> {
    const given = slot.server;
    if (given === null || given.gone) return true;
    given.notify("session/cancel", { sessionId: slot.sessionId });
    const quiet = await Promise.race([slot.answered.then(() => true), new Promise<boolean>((resolve) => setTimeout(() => resolve(false), interruptMs).unref?.())]);
    if (quiet || given.gone) return true;
    const killed = await endServer(given, 0);
    if (!killed.ended) log(`Antigravity's process could not be confirmed ended after a stop: ${killed.why ?? ""}`);
    return killed.ended;
  }
}

// Gemini on the person's Google plan, and beside it, for a connection they
// put on an API key (D345), an Antigravity of its own with that key.
export function createGeminiAdapter(options: GeminiAdapterOptions) {
  const usual = createGemini(options);
  const keyed = onePerKey((access, after) => {
    const adapter = createGemini({ ...options, ...(options.keyDir ? { geminiDir: options.keyDir } : {}), geminiHome: null, access, after });
    // A key has no plan whose limits could be asked.
    (adapter as { limits?: unknown }).limits = undefined;
    return adapter;
  });
  const closeUsual = usual.close;
  return Object.assign(usual, {
    forKey(access: KeyAccess) {
      if (!options.keyDir) return null;
      return keyed.of(access);
    },
    // Antigravity takes the key as it starts: changed or forgotten, it is ended.
    dropKey: keyed.drop,
    async close(): Promise<void> {
      await Promise.allSettled([closeUsual(), keyed.close()]);
    },
  });
}
