// Claude, through the person's own Claude Code: an adapter of the request
// host (requests/host.mjs) for conversations.
//
// One request is one run of Claude Code, which is given the conversation and
// prints the reply as it arrives. It keeps nothing: the conversation is this
// app's, in its own file, and is handed over again with each new message. So
// a conversation goes on after the app is closed and opened again, and could
// go on with another AI.
//
// What it holds to:
//
//   - The person's own plan and nothing else. Before a message is handed
//     over, Claude Code is asked how it is signed in. An API key, another
//     service, no sign-in or no plan: the message is not handed over. The
//     same is checked again when it starts with the message, and it is ended
//     at once if that differs. And when Claude says the plan's limit is
//     reached and it would go on with paid extra usage, the request is
//     stopped, and no other is begun until that limit resets, unless the
//     connection is checked again.
//   - Text as it was written: see protocol.ts, conversationMessage.
//   - "completed" only when Claude Code said the reply succeeded, and the
//     reply it reported is the text that arrived. A reply that broke off and
//     began again is not stitched together: it fails, with what arrived kept.
//   - A stop ends the program, and is said to have done so only when it is
//     seen to have (codex/process.mjs, end).
//
// Starting Claude Code and asking how it is signed in takes about a second
// and a half. To save that, `prepare` starts it when the person presses Send
// and asks it then; the message is handed to that same run.

import { mkdirSync } from "node:fs";
import { isAbsolute } from "node:path";
import { redact, startServer } from "../codex/process.mjs";
import { claudeArguments, claudeEnvironment, findClaude, type OwnSetup } from "./program.ts";
import type { Environment } from "./program.ts";
import { conversationMessage, failureOf, hear, hearSpent, helloRequest, paidSentence, readHello, readLine, notListed, refusalOf, startDifference, systemPromptFor } from "./protocol.ts";
import type { Group, Hello, Json, Limit, Model, Refusal, Spent, Turn } from "./protocol.ts";
import { NO_KEY, onePerKey, withoutKey } from "../payment/access.ts";
import type { KeyAccess } from "../payment/access.ts";
import { costOf } from "../payment/prices.mjs";
import { commandRoom, groupOf, workOf, worksInFolder } from "../chat/transcript.ts";
import type { Work } from "../chat/transcript.ts";
import { APP_SERVER, SKILL_TOOL, controlAnswer, controlRefusal, isAppTool, mcpAnswer, questionOf, readControl, toolNames } from "./tools.ts";
import type { ProgramToolSpec, Question } from "./tools.ts";

// What a step of a lead's run gives the adapter (requests/host.mjs, workHooks).
interface WorkHooks {
  permit(question: Question): Promise<{ allow: boolean; why?: string }>;
  used(event: { kind: string; label: string }): void;
  command?(asked: { command: string; why: string }): Promise<{ ok: boolean; text: string }>;
  site?(asked: { action: "read" | "press" | "search"; site: string; element: number | null; text: string; why: string }): Promise<{ ok: boolean; text: string }>;
  program?(asked: { app: string; args: Record<string, unknown> }): Promise<{ ok: boolean; text: string; content?: Json[] }>;
  browse?(asked: { action: "open" | "read" | "press" | "search"; url: string; element: number | null; text: string; why: string }): Promise<{ ok: boolean; text: string }>;
  // The run's running app (D285): its tools, with a picture where one is taken.
  app?(asked: { tool: string; input: Json }): Promise<{ ok: boolean; text: string; image?: { data: string; mimeType: string } }>;
  // The whole of a note brought in from the person's other apps (D305).
  note?(asked: { id: string }): Promise<{ ok: boolean; text: string }>;
  library?(asked: { action: "search" | "copy"; text: string; kind: string; path: string; to: string }): Promise<{ ok: boolean; text: string }>;
}

const isRecord = (value: unknown): value is Json => value !== null && typeof value === "object" && !Array.isArray(value);

export const CLAUDE_ADAPTER_ID = "claude-code";

interface Ended {
  ended: boolean;
  why: string | null;
}

// The handle codex/process.mjs gives for a program it started.
export interface ProgramHandle {
  pid: number | undefined;
  closed: Promise<void>;
  exited: Promise<unknown>;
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

export interface ClaudeAdapterOptions {
  // An empty folder of this app's own, where Claude Code runs.
  directory: string;
  find?: () => string | null;
  env?: Environment;
  start?: (options: StartOptions) => ProgramHandle;
  // How long Claude Code may take to say how it is signed in.
  helloMs?: number;
  // How long a run started by `prepare` waits for its message.
  warmMs?: number;
  // How often, while Claude is working and no text arrives, the host is told
  // that it still has the request, so that the host's limit on silence is a
  // limit on Claude Code falling silent and not on Claude thinking.
  heartbeatMs?: number;
  now?: () => number;
  log?: (message: string) => void;
  // The person's own setup (D305): what Claude Code is started without, and
  // what it said it loaded. Given only by the app's own start (main.mjs).
  own?: () => (OwnSetup & { found?: boolean }) | null;
  loaded?: (plugins: unknown[]) => boolean;
}

interface Wanted {
  model: string | null;
  effort: string | null;
  instructions: string;
  group?: Group | null;
  work?: Work | null;
}

interface Run {
  key: string;
  handle: ProgramHandle;
  hello: Hello;
  // The person's own setup it was started with (D305), and its tools.
  own: OwnSetup | null;
  tools: string[];
  write(message: Json): boolean;
  next(signal?: AbortSignal): Promise<Json | null>;
  finish(): void;
  end(): Promise<Ended>;
}

class Refused extends Error {
  readonly refusal: Refusal;
  constructor(refusal: Refusal) {
    super(refusal.message);
    this.refusal = refusal;
  }
}

const STOPPED = Symbol("stopped");
const MAX_LINE = 16 * 1024 * 1024;
const keyOf = (wanted: Wanted): string => JSON.stringify([wanted.model, wanted.effort, wanted.instructions, wanted.group ?? null, wanted.work ?? null]);
// The tools of a member's step, and the folder it works in.
const programSpecs = (wanted: Wanted): ProgramToolSpec[] => (wanted.work?.programs ?? []).flatMap((program) => program.tools.map((tool) => ({ name: tool.app, program: program.name, description: tool.description, inputSchema: tool.inputSchema })));
const stepTools = (wanted: Wanted): string[] => (worksInFolder(wanted.work) ? toolNames({ ...wanted.work!.tools, sites: wanted.work!.sites.length > 0, browse: wanted.work!.browse === true, notes: wanted.work!.notes === true, library: wanted.work!.library === true, project: wanted.work!.project !== undefined, app: wanted.work!.project?.app ?? null, programs: programSpecs(wanted).map((tool) => tool.name), ...(wanted.work!.judge === true ? { readOnly: true } : {}), ...(wanted.work!.looks === true ? { looks: true } : {}) }) : []);
const usesAppServer = (tools: readonly string[]): boolean => tools.some((tool) => isAppTool(tool));
const NOT_FOUND: Refusal = {
  code: "not_installed",
  message: "Claude Code was not found on this computer. Install it from code.claude.com, sign in with \u{201c}claude auth login\u{201d} in a terminal, then try again.",
};

interface Request {
  requestId: string;
  model?: string | null;
  effort?: string | null;
  instructions?: string;
  group?: Group | null;
  input: readonly Turn[];
  work?: unknown;
}

// One account of the person's: Claude Code with its usual folder, or with
// the folder of another account of theirs (CLAUDE_CONFIG_DIR, as Claude
// Code's own documentation keeps work and personal accounts apart). Each
// account has its own runs, its own last check and its own paid-usage stop.
function createClaudeAccount({
  directory,
  configDir = null,
  find = () => findClaude(),
  env = process.env as Environment,
  start = startServer as unknown as (options: StartOptions) => ProgramHandle,
  helloMs = 45_000,
  warmMs = 60_000,
  heartbeatMs = 5_000,
  now = () => Date.now(),
  log = () => {},
  own = () => null,
  loaded = () => false,
  access = null,
}: ClaudeAdapterOptions & { configDir?: string | null; access?: KeyAccess | null }) {
  // On the person's API key instead of their plan (D345): the usual folder,
  // with that key given to Claude Code alone, for the time it runs.
  const onKey = access !== null;
  let dropped = false;
  // The program sees the account's folder, and nothing else of the kind.
  const accountEnv: Environment = configDir ? { ...env, CLAUDE_CONFIG_DIR: configDir } : env;
  // Signing in to another account is the person's, in a terminal, with its folder named.
  const accountRefusal = (refusal: Refusal | null): Refusal | null =>
    refusal !== null && configDir && refusal.code === "not_signed_in"
      ? { code: "not_signed_in", message: `This account is not signed in to Claude Code yet. In a terminal, run: $env:CLAUDE_CONFIG_DIR="${configDir}"; claude auth login \u{2014} sign in with that account, then check it again.` }
      : refusal;
  // Runs started by `prepare`, waiting for their message.
  const warm = new Map<string, { run: Run; timer: NodeJS.Timeout }>();
  // Requests being run, by their id, with what ends each.
  const slots = new Map<string, { handle: ProgramHandle | null; ending: Promise<Ended> | null }>();
  // Every run of Claude Code that has not yet ended, whatever it was for.
  const living = new Set<ProgramHandle>();
  // What the last check heard, for the list of models that follows it.
  let lastHello: { hello: Hello; at: number } | null = null;
  // Until when no request is begun, because the plan would be paid for on top.
  let paidUntil = 0;
  let paidLimit: Limit | null = null;

  // Starts Claude Code and asks how it is signed in. Throws Refused when it
  // cannot be started or did not answer.
  async function open(wanted: Wanted, onHandle: (handle: ProgramHandle) => void = () => {}, signal?: AbortSignal): Promise<Run> {
    const command = find();
    if (command === null) throw new Refused(NOT_FOUND);
    // One whose key was changed or forgotten starts nothing any more.
    if (dropped) throw new Refused({ code: "key_changed", message: "Your key was changed. Try again." });
    const secret = access?.key() ?? null;
    if (onKey && secret === null) throw new Refused(NO_KEY("Claude"));
    mkdirSync(directory, { recursive: true });
    const tools = stepTools(wanted);
    // The person's own setup, for a chat's answer or a step that works in a
    // folder (D305); the lead, the note-taker and a check stay bare.
    let ownSetup: OwnSetup | null = null;
    if (wanted.work?.folder) {
      try {
        const limits = own();
        if (limits) ownSetup = { deny: limits.deny, ask: limits.ask, plugins: limits.plugins };
      } catch (error) {
        log(`the person's own setup could not be read, so Claude Code starts without it: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    // A step with tools works in the run's folder; everything else in the app's empty one.
    const cwd = tools.length > 0 && wanted.work?.folder ? wanted.work.folder : directory;
    const queue: Json[] = [];
    let waiting: (() => void) | null = null;
    let over = false;
    let partial = "";
    const wake = (): void => {
      const done = waiting;
      waiting = null;
      done?.();
    };
    let handle: ProgramHandle;
    try {
      handle = start({
        name: "Claude Code",
        command,
        args: claudeArguments({ model: wanted.model, effort: wanted.effort, tools, own: ownSetup, budget: access === null ? null : access.room() }),
        env: claudeEnvironment(accountEnv, { own: ownSetup !== null, key: secret?.reveal() ?? null }),
        cwd,
        stderrBytes: 8_000,
        onData(chunk) {
          partial += chunk;
          if (partial.length > MAX_LINE) {
            log("Claude Code printed a line longer than this app reads; it is ended");
            partial = "";
            void handle.end(0);
            return;
          }
          let at = partial.indexOf("\n");
          while (at >= 0) {
            const message = readLine(partial.slice(0, at));
            partial = partial.slice(at + 1);
            if (message !== null) queue.push(message);
            at = partial.indexOf("\n");
          }
          wake();
        },
      });
    } catch (error) {
      throw new Refused({ code: "not_started", message: `Claude Code could not be started: ${error instanceof Error ? error.message : String(error)}` });
    }
    onHandle(handle);
    living.add(handle);
    void handle.closed.then(() => {
      living.delete(handle);
      over = true;
      wake();
    });

    async function next(stop?: AbortSignal): Promise<Json | null> {
      for (;;) {
        const message = queue.shift();
        if (message !== undefined) return message;
        if (over) return null;
        if (stop?.aborted) throw STOPPED;
        // One listener for this wait, taken off again when the wait is over.
        let onStop = (): void => {};
        await new Promise<void>((resolve) => {
          waiting = resolve;
          onStop = () => resolve();
          stop?.addEventListener("abort", onStop, { once: true });
        });
        stop?.removeEventListener("abort", onStop);
      }
    }

    const end = (): Promise<Ended> => handle.end(0);
    const said = (): string => withoutKey(access, redact(handle.stderr())).trim().split(/\r?\n/).at(-1)?.slice(0, 200) ?? "";
    handle.write(`${JSON.stringify(helloRequest(systemPromptFor(wanted.instructions, wanted.group ?? null, wanted.work ?? null, ownSetup !== null), usesAppServer(tools) ? [APP_SERVER] : []))}\n`);
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<"late">((resolve) => {
      timer = setTimeout(() => resolve("late"), helloMs);
      timer.unref?.();
    });
    try {
      for (;;) {
        const message = await Promise.race([next(signal), late]);
        if (message === "late") throw new Refused({ code: "no_answer", message: "Claude Code did not say how it is signed in within this app\u{2019}s time limit, and was ended." });
        if (message === null) throw new Refused({ code: "not_started", message: `Claude Code ended before it said how it is signed in.${said() === "" ? "" : ` It said: ${said()}`}` });
        // While it starts, it asks the app's own server what it is and what it offers.
        if (message["type"] === "control_request") {
          const control = readControl(message);
          if (control !== null) handle.write(`${JSON.stringify(control.subtype === "mcp_message" && usesAppServer(tools) && isRecord(message["request"]) && message["request"]["server_name"] === APP_SERVER ? await mcpAnswer(control.id, message["request"]["message"], tools, {}, programSpecs(wanted)) : controlRefusal(control.id))}\n`);
          continue;
        }
        const hello = readHello(message);
        if (hello === null) continue;
        return {
          key: keyOf(wanted),
          handle,
          hello,
          own: ownSetup,
          tools: ownSetup === null ? tools : [...new Set([...tools, SKILL_TOOL])],
          write: (out) => handle.write(`${JSON.stringify(out)}\n`),
          next,
          // Done with it: its input is closed, and a run that has answered ends by itself.
          finish() {
            handle.closeInput();
            const gone = new Promise<boolean>((resolve) => {
              const wait = setTimeout(() => resolve(false), 10_000);
              wait.unref?.();
              void handle.closed.then(() => resolve(true));
            });
            void gone.then((ended) => (ended ? undefined : end()));
          },
          end,
        };
      }
    } catch (error) {
      await end();
      throw error;
    } finally {
      clearTimeout(timer);
    }
  }

  const refusalNow = (hello: Hello): Refusal | null => accountRefusal(refusalOf(hello, onKey)) ?? (now() < paidUntil && paidLimit !== null ? { code: "paid_usage", message: paidSentence(paidLimit) } : null);
  const failed = (refusal: Refusal) => ({ type: "failed", code: refusal.code, message: refusal.message });
  const wantedOf = (request: Request): Wanted => ({ model: request.model ?? null, effort: request.effort ?? null, instructions: request.instructions ?? "", group: groupOf(request.group), work: workOf(request.work) });

  // A "may I?" of Claude's in a step: asked of the run, answered as it says.
  // Without a run to ask, or for anything but a tool, the answer is no.
  async function answerControl(run: Run, message: Json, wanted: Wanted, hooks: WorkHooks | null): Promise<void> {
    const control = readControl(message);
    if (control === null) return;
    // A use of the app's own tool: the app runs the command, in its sandbox.
    if (control.subtype === "mcp_message") {
      const request = isRecord(message["request"]) ? message["request"] : {};
      const offered = stepTools(wanted);
      const ours = request["server_name"] === APP_SERVER && usesAppServer(offered) && hooks !== null;
      try {
        run.write(ours ? await mcpAnswer(control.id, request["message"], offered, { ...(hooks!.command ? { command: (asked) => hooks!.command!(asked) } : {}), ...(hooks!.site ? { site: (asked) => hooks!.site!(asked) } : {}), ...(hooks!.program ? { program: (asked) => hooks!.program!(asked) } : {}), ...(hooks!.browse ? { browse: (asked) => hooks!.browse!(asked) } : {}), ...(hooks!.app ? { app: (asked) => hooks!.app!(asked) } : {}), ...(hooks!.note ? { note: (asked) => hooks!.note!(asked) } : {}), ...(hooks!.library ? { library: (asked) => hooks!.library!(asked) } : {}) }, programSpecs(wanted), commandRoom(wanted.work)) : controlRefusal(control.id));
      } catch (error) {
        log(`a command of Claude's could not be answered: ${error instanceof Error ? error.message : String(error)}`);
        run.write(controlRefusal(control.id));
      }
      return;
    }
    if (control.subtype !== "can_use_tool" || hooks === null || !wanted.work?.folder) {
      run.write(control.subtype === "can_use_tool" ? controlAnswer(control.id, { allow: false, why: "No tool is allowed here." }, control.input) : controlRefusal(control.id));
      return;
    }
    const question = questionOf(control.tool, control.input, wanted.work.folder);
    let answer: { allow: boolean; why?: string };
    try {
      answer = await hooks.permit(question);
    } catch (error) {
      answer = { allow: false, why: "The app could not decide, so the answer is no." };
      log(`a question of Claude's could not be decided: ${error instanceof Error ? error.message : String(error)}`);
    }
    // A command is counted when it has run, with how it ended.
    // So is a use of a website tab, with what was done there.
    // Its to-do list is its own, and no line.
    // A look in the library, and a copy from it, are counted by the app's own tool.
    const counted = question.kind === "library" || /library_copy$/.test(control.tool);
    if (answer.allow && !counted && question.kind !== "todo" && question.kind !== "command" && question.kind !== "site" && question.kind !== "program" && question.kind !== "browse" && question.kind !== "app") hooks.used({ kind: question.kind, label: control.helper ? `${question.label} \u{b7} by its helper` : question.label });
    run.write(controlAnswer(control.id, answer, control.input));
  }

  function takeWarm(key: string): Run | null {
    const held = warm.get(key);
    if (!held) return null;
    warm.delete(key);
    clearTimeout(held.timer);
    return held.run.handle.running() ? held.run : null;
  }

  return {
    id: CLAUDE_ADAPTER_ID,
    label: "Claude Code",
    providers: ["anthropic", "claude"],
    routes: onKey ? ["api_key"] : configDir ? ["subscription"] : ["subscription", "api_key"],
    kind: "conversation",
    // How a connection to it is described, where the app describes one.
    describes: { label: "Claude", provider: "Anthropic", route: "subscription" },
    // The files it is given with a message (H6): pictures and PDFs as
    // Claude's own content blocks, text files as text.
    accepts: Object.freeze({ image: true, pdf: true, text: true }),

    // Finds Claude Code and asks how it is signed in. It sends no message.
    async check() {
      paidUntil = 0;
      paidLimit = null;
      let run: Run;
      try {
        run = await open({ model: null, effort: null, instructions: "" });
      } catch (error) {
        const refusal = error instanceof Refused ? error.refusal : { code: "not_started", message: String(error) };
        return { discovered: refusal.code !== "not_installed", authenticated: false, reachable: false, error: refusal.message };
      }
      run.finish();
      const refusal = accountRefusal(refusalOf(run.hello, onKey));
      if (refusal !== null) return { discovered: true, authenticated: false, reachable: false, error: refusal.message };
      lastHello = { hello: run.hello, at: now() };
      return { discovered: true, authenticated: true, reachable: true, ...(run.hello.plan && !onKey ? { plan: run.hello.plan } : {}) };
    },

    // The models Claude Code offers this account, as it said at the check.
    async listModels(): Promise<Model[]> {
      if (lastHello !== null && now() - lastHello.at < 60_000) return lastHello.hello.models;
      const run = await open({ model: null, effort: null, instructions: "" });
      run.finish();
      return run.hello.models;
    },

    // On the person's Send, before anything is handed over: Claude Code is
    // started and asked how it is signed in. A refusal is said before any
    // request is made, so nothing reads as sent. It then waits for its
    // message, unless it is said that the answer will need another start.
    async prepare({ keep = true, ...given }: Wanted & { keep?: boolean }): Promise<{ ok: true } | { ok: false; code: string; message: string }> {
      if (now() < paidUntil && paidLimit !== null) return { ok: false, code: "paid_usage", message: paidSentence(paidLimit) };
      let run: Run;
      try {
        run = await open({ ...given, group: groupOf(given.group), work: workOf(given.work) });
      } catch (error) {
        const refusal = error instanceof Refused ? error.refusal : { code: "not_started", message: String(error) };
        return { ok: false, ...refusal };
      }
      const refusal = accountRefusal(refusalOf(run.hello, onKey));
      if (refusal !== null) {
        void run.end();
        return { ok: false, ...refusal };
      }
      if (!keep) {
        run.finish();
        return { ok: true };
      }
      takeWarm(run.key)?.end();
      const timer = setTimeout(() => {
        if (warm.get(run.key)?.run === run) warm.delete(run.key);
        void run.end();
      }, warmMs);
      timer.unref?.();
      warm.set(run.key, { run, timer });
      return { ok: true };
    },

    async *send(request: Request, { signal, work = null }: { signal: AbortSignal; work?: WorkHooks | null }) {
      const slot: { handle: ProgramHandle | null; ending: Promise<Ended> | null } = { handle: null, ending: null };
      slots.set(request.requestId, slot);
      const stopNow = (): void => {
        slot.ending ??= slot.handle ? slot.handle.end(0) : Promise.resolve({ ended: true, why: null });
      };
      signal.addEventListener("abort", stopNow, { once: true });
      let run: Run | null = null;
      let answered = false;
      try {
        const wanted = wantedOf(request);
        run = takeWarm(keyOf(wanted));
        if (run !== null) slot.handle = run.handle;
        else {
          try {
            run = await open(wanted, (handle) => (slot.handle = handle), signal);
          } catch (error) {
            if (error === STOPPED || signal.aborted) return;
            if (error instanceof Refused) {
              yield failed(error.refusal);
              return;
            }
            throw error;
          }
        }
        const refusal = refusalNow(run.hello);
        if (refusal !== null) {
          yield failed(refusal);
          return;
        }
        if (signal.aborted) return;
        if (!run.write(conversationMessage(request.input, groupOf(request.group)))) throw new Error("the conversation could not be written to Claude Code");

        // Everything it wrote, and what it wrote since its last use of a tool:
        // Claude Code's own report at the end holds the last of these alone.
        let text = "";
        let piece = "";
        let problem: string | null = null;
        let limit: Limit | null = null;
        let acknowledged = false;
        let lastTold = now();
        // On an API key, what it has cost so far, about, while it works.
        const spent: Spent = new Map();
        const call = new Map<string, string>();
        for (;;) {
          let message: Json | null;
          try {
            message = await run.next(signal);
          } catch (error) {
            if (error === STOPPED) return;
            throw error;
          }
          // Ended without saying how the request ended: the host records it as not known.
          if (message === null) throw new Error("Claude Code ended without saying how the request ended");
          // A question of Claude's about a tool, in a step of a run: answered
          // on its own, while the reply goes on being read.
          if (message["type"] === "control_request") {
            void answerControl(run, message, wanted, work);
            continue;
          }
          if (message["type"] === "control_cancel_request") continue;
          if (onKey && hearSpent(spent, message, call)) {
            const each = [...spent.values()];
            yield { type: "usage", tokens: { input: each.reduce((sum, one) => sum + one.input, 0), output: each.reduce((sum, one) => sum + one.output, 0), cached: each.reduce((sum, one) => sum + one.cached, 0) }, cost: { usd: each.reduce((sum, one) => sum + costOf("anthropic", one.model, one), 0), certainty: "estimated" } };
          }
          const heard = hear(message, run.tools, run.own, onKey);
          if (heard.kind === "started") {
            // Plugins synced from the person's account are known only now.
            if (run.own !== null && heard.plugins.length > 0) {
              try {
                loaded(heard.plugins);
              } catch (error) {
                log(`what Claude Code loaded could not be kept: ${error instanceof Error ? error.message : String(error)}`);
              }
            }
            if (heard.refusal !== null) {
              // What did not match, by name only, for whoever reads the log (H8).
              if (heard.refusal.code === "unexpected_start") log(`Claude Code's start did not match what this app gave it: ${startDifference(message, run.tools)}`);
              void run.end();
              yield failed(heard.refusal);
              return;
            }
            const missing = notListed(message, run.tools);
            if (missing.length > 0) log(`Claude Code started without ${missing.join(", ")}, given by this app; it goes on without them`);
            acknowledged = true;
            lastTold = now();
            yield { type: "acknowledged", providerRef: heard.session, paidBy: onKey ? "key" : "plan", plan: onKey ? null : run.hello.plan, model: heard.model };
          } else if (heard.kind === "reply_begins") {
            piece = "";
          } else if (heard.kind === "text") {
            // Words before and after its work are two paragraphs, not one.
            const gap = piece === "" && text !== "" && !/\n\s*$/.test(text) ? "\n\n" : "";
            text += gap + heard.text;
            piece += heard.text;
            lastTold = now();
            yield { type: "content", text: gap + heard.text };
          } else if (heard.kind === "given_up" && text !== "") {
            void run.end();
            yield failed({ code: "reply_broke", message: "The connection to Claude broke part way through the reply, and Claude Code began it again. The app stopped there, so that two beginnings are not mixed into one reply. What arrived is kept. Send the message again for a whole reply." });
            return;
          } else if (heard.kind === "limit") {
            limit = heard.limit;
            // A plan's windows, and its paid extra usage, are not a key's.
            if (onKey) continue;
            if (limit.windows.length > 0) yield { type: "limits", windows: limit.windows };
            if (limit.paid) {
              paidUntil = limit.resetsAt ?? now() + 60 * 60 * 1_000;
              paidLimit = limit;
              void run.end();
              yield failed({ code: "paid_usage", message: paidSentence(limit) });
              return;
            }
          } else if (heard.kind === "problem") {
            problem = heard.code;
          } else if (heard.kind === "result") {
            const result = heard.result;
            answered = true;
            yield { type: "usage", tokens: result.tokens, ...(onKey && result.cost !== null ? { cost: { usd: result.cost, certainty: "reported" } } : {}) };
            if (!result.ok || result.refused || problem !== null) {
              yield failed(failureOf({ problem, limit, result, key: onKey }));
              return;
            }
            // Of a last message of several texts, only the last may be
            // reported: all of it is here (D362).
            if (!piece.endsWith(result.text)) {
              if (!result.text.startsWith(piece)) {
                yield failed({ code: "reply_differs", message: "The reply Claude Code reported at the end is not the text that arrived. What arrived is kept, marked as incomplete. Send the message again for a whole reply." });
                return;
              }
              yield { type: "content", text: result.text.slice(piece.length) };
            }
            if (result.text === "" && text === "") {
              yield failed({ code: "empty_reply", message: "Claude Code said it was done and gave no text." });
              return;
            }
            yield { type: "completed" };
            return;
          }
          if (acknowledged && now() - lastTold >= heartbeatMs) {
            lastTold = now();
            yield { type: "acknowledged" };
          }
        }
      } finally {
        signal.removeEventListener("abort", stopNow);
        if (signal.aborted) stopNow();
        else if (answered) run?.finish();
        else if (run !== null) slot.ending ??= run.end();
        const forget = setTimeout(() => slots.delete(request.requestId), 60_000);
        forget.unref?.();
      }
    },

    // Ends the run of a request, and resolves once it is seen to have ended.
    async cancel(requestId: string): Promise<void> {
      const slot = slots.get(requestId);
      if (!slot) return;
      slot.ending ??= slot.handle ? slot.handle.end(0) : Promise.resolve({ ended: true, why: null });
      const ended = await slot.ending;
      if (!ended.ended) throw new Error(ended.why ?? "Claude Code could not be seen to have ended");
    },

    // The app is closing: every run is ended, and seen to have ended.
    async close(): Promise<void> {
      if (onKey) dropped = true;
      for (const [key, held] of warm) {
        clearTimeout(held.timer);
        warm.delete(key);
      }
      const endings: Promise<unknown>[] = [];
      for (const slot of slots.values()) {
        if (slot.handle?.running()) endings.push((slot.ending ??= slot.handle.end(0)));
      }
      for (const handle of living) endings.push(handle.running() ? handle.end(0) : handle.closed);
      await Promise.allSettled(endings);
    },
  };
}

// Claude Code on the person's usual account, and on each further account of
// theirs by its folder (H6, D209). `forAccount` gives the same adapter for
// another folder: the same id and the same rules, its own runs and checks.
// The folder is named by the app's own records, never by the page.
export function createClaudeAdapter(options: ClaudeAdapterOptions) {
  const usual = createClaudeAccount(options);
  const others = new Map<string, ReturnType<typeof createClaudeAccount>>();
  const keyed = onePerKey((access) => createClaudeAccount({ ...options, access }));
  const closeUsual = usual.close;
  return Object.assign(usual, {
    accounts: true as const,
    forAccount(configDir: string | null) {
      if (configDir === null) return usual;
      if (typeof configDir !== "string" || !isAbsolute(configDir)) throw new Error("An account's folder is an absolute path.");
      let account = others.get(configDir);
      if (!account) {
        account = createClaudeAccount({ ...options, configDir });
        others.set(configDir, account);
      }
      return account;
    },
    // Claude on the person's API key (D345), for the one connection it is of.
    forKey: keyed.of,
    // The key was changed or forgotten: whatever was started with it is ended.
    dropKey: keyed.drop,
    async close(): Promise<void> {
      await Promise.allSettled([closeUsual(), keyed.close(), ...[...others.values()].map((account) => account.close())]);
    },
  });
}
