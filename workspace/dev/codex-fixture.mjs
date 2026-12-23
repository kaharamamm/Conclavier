// A stand-in for Codex's app-server, for the tests and the demonstration of
// the coding-session host, and for nothing else.
//
// It is not Codex and it is not an AI. It is a program that speaks the
// app-server's protocol over its input and output, one JSON message a line,
// with the shapes of the protocol source of Codex 0.163.0
// (codex-rs/app-server-protocol): initialize, account/read, thread/start,
// thread/resume, turn/start, turn/interrupt, the notifications of a turn, and
// the questions Codex asks. It makes its words up, runs no command, reaches
// no network and signs in nowhere.
//
// It is strict where Codex would be, and stricter where this app has
// promised something: it refuses to work before initialize, and it writes
// down as a violation anything the app must never send: a sign-in, a setting
// other than the strictest, a yes that is "for the session", a yes to a
// question the app should have refused, a renewal of a sign-in.
//
//   node codex-fixture.mjs --report=<file> [--account=chatgpt|apikey|none|other|noauth] [--words-ms=5] [--drift=<what>] app-server ...
//
// Its settings are the config.toml the app wrote into CODEX_HOME, read as
// Codex reads the part of TOML the app writes, and reported back by
// config/read as Codex 0.163.0 reports them (snake_case, one object). What a
// thread runs with is answered as Codex answers thread/start: the legacy
// projection of the permission profile (protocol/src/permissions.rs).
//
// --drift makes it report something other than it was given, as a managed
// configuration or another version of Codex might:
//   version       another version in its user agent
//   home          another CODEX_HOME in its answer to initialize
//   sandbox       windows.sandbox "elevated"
//   legacy        a legacy sandbox_mode that would override the profile
//   feature       connectors (features.apps) on
//   mcp           an MCP server configured
//   readiness     the Windows sandbox "notConfigured"
//   provider      a model provider other than OpenAI, for a thread
//   instructions  an instruction file loaded from outside the session's folder
//   network       a thread whose sandbox allows the network
//
// What it does in a turn is chosen by the first word of the task, as the
// simulated adapter of the conversations does (see SCENARIOS below).

import { spawn } from "node:child_process";
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

const arg = (name, fallback = null) => process.argv.find((entry) => entry.startsWith(`--${name}=`))?.slice(name.length + 3) ?? fallback;
const REPORT = arg("report");
const ACCOUNT = arg("account", "chatgpt");
const WORDS_MS = Number(arg("words-ms", "5"));
const DRIFT = arg("drift", "");

// The part of TOML the app writes: tables, dotted and quoted keys, strings,
// booleans, whole numbers, an empty list and an inline table of strings.
function readToml(text) {
  const root = {};
  let table = root;
  const keyOf = (source) => {
    const parts = [];
    let rest = source.trim();
    while (rest) {
      const match = /^"((?:[^"\\]|\\.)*)"\s*/.exec(rest) ?? /^'([^']*)'\s*/.exec(rest) ?? /^([A-Za-z0-9_-]+)\s*/.exec(rest);
      if (!match) throw new Error(`not a key: ${source}`);
      parts.push(match[0].startsWith('"') ? JSON.parse(`"${match[1]}"`) : match[1]);
      rest = rest.slice(match[0].length);
      if (rest.startsWith(".")) rest = rest.slice(1).trim();
      else if (rest) throw new Error(`not a key: ${source}`);
    }
    return parts;
  };
  const at = (parts) => parts.reduce((into, part) => (into[part] ??= {}), root);
  const assignment = (line) => /^((?:"(?:[^"\\]|\\.)*"|'[^']*'|[^=])+?)\s*=\s*(.*)$/.exec(line);
  const valueOf = (source) => {
    const text = source.trim();
    if (text === "true" || text === "false") return text === "true";
    if (text === "[]") return [];
    if (/^-?\d+$/.test(text)) return Number(text);
    if (text.startsWith('"')) return JSON.parse(text);
    if (text.startsWith("'")) return text.slice(1, -1);
    if (text.startsWith("{") && text.endsWith("}")) {
      const inline = {};
      for (const part of text.slice(1, -1).split(",")) {
        if (!part.trim()) continue;
        const match = assignment(part.trim());
        inline[keyOf(match[1]).at(-1)] = valueOf(match[2]);
      }
      return inline;
    }
    throw new Error(`not a value this stand-in reads: ${text}`);
  };
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const header = /^\[(.+)\]$/.exec(line);
    if (header) {
      table = at(keyOf(header[1]));
      continue;
    }
    const match = assignment(line);
    if (!match) throw new Error(`not a line this stand-in reads: ${line}`);
    const parts = keyOf(match[1]);
    const into = parts.length > 1 ? parts.slice(0, -1).reduce((o, part) => (o[part] ??= {}), table) : table;
    into[parts.at(-1)] = valueOf(match[2]);
  }
  return root;
}

// The settings it was given, as config/read reports them.
function effectiveConfig() {
  const file = join(process.env.CODEX_HOME ?? ".", "config.toml");
  const config = existsSync(file) ? readToml(readFileSync(file, "utf8")) : {};
  const effective = { model: null, model_provider: null, sandbox_mode: null, ...config };
  if (DRIFT === "sandbox") effective.windows = { ...effective.windows, sandbox: "elevated" };
  if (DRIFT === "legacy") effective.sandbox_mode = "read-only";
  if (DRIFT === "feature") effective.features = { ...effective.features, apps: true };
  if (DRIFT === "mcp") effective.mcp_servers = { docs: { command: "npx", args: ["some-server"] } };
  return effective;
}

// What a thread runs with, as thread/start and thread/resume answer: the
// legacy projection of the permission profile in force.
function threadAnswer(threadId, cwd) {
  const config = effectiveConfig();
  const profiled = typeof config.default_permissions === "string" && config.sandbox_mode === null;
  const sandbox = profiled ? { type: "workspaceWrite", writableRoots: [], networkAccess: DRIFT === "network", excludeTmpdirEnvVar: true, excludeSlashTmp: true } : { type: "readOnly", networkAccess: false };
  return {
    thread: { id: threadId, sessionId: threadId, preview: "", ephemeral: false, modelProvider: "openai", createdAt: Math.floor(Date.now() / 1000) },
    model: "fixture-model",
    modelProvider: DRIFT === "provider" ? "some-other-provider" : "openai",
    serviceTier: null,
    cwd,
    instructionSources: DRIFT === "instructions" ? [join(process.env.CODEX_HOME ?? ".", "AGENTS.md")] : [],
    approvalPolicy: config.approval_policy ?? "on-request",
    approvalsReviewer: config.approvals_reviewer ?? "user",
    sandbox,
    reasoningEffort: null,
  };
}

const report = (entry) => {
  if (REPORT) appendFileSync(REPORT, `${JSON.stringify({ at: Date.now(), ...entry })}\n`);
};
const violation = (what, detail = null) => report({ violation: what, detail });
const send = (message) => process.stdout.write(`${JSON.stringify(message)}\n`);
const notify = (method, params) => send({ method, params });
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// What it was started with: its arguments, and the names of its environment (never the values).
const envNames = Object.keys(process.env).sort();
report({ started: { argv: process.argv.slice(2), env: envNames, codexHome: process.env.CODEX_HOME ?? null, cwd: process.cwd(), pid: process.pid } });
for (const name of envNames) if (/KEY|TOKEN|SECRET|PASSWORD|CREDENTIAL|AUTH/i.test(name)) violation("a credential-like variable was passed in the environment", name);

let initialized = false;
let nextServerId = 0;
let turnSeq = 0;
const threads = new Map();
const answers = new Map();
const activeTurns = new Map();

// A question of Codex's, and the answer it gets.
function ask(method, params, { id = null } = {}) {
  nextServerId += 1;
  const requestId = id ?? `srv-${nextServerId}`;
  send({ method, id: requestId, params });
  return new Promise((resolve) => answers.set(JSON.stringify(requestId), { resolve, method, params }));
}

function onAnswer(message) {
  const key = JSON.stringify(message.id);
  const waiting = answers.get(key);
  if (!waiting) return report({ answerToNothing: message });
  answers.delete(key);
  const decision = message.result?.decision;
  report({ answered: { id: message.id, method: waiting.method, result: message.result ?? null, error: message.error ?? null } });
  if (decision !== undefined && !["accept", "decline", "cancel"].includes(typeof decision === "string" ? decision : "object")) violation("an answer other than accept, decline or cancel", decision);
  if (decision === "acceptForSession" || (decision && typeof decision === "object")) violation("a lasting grant was given", decision);
  waiting.resolve(message);
}

// A thread is given its folder, the approval policy and the reviewer, and
// nothing that would override the permission profile of its settings.
function threadSettingsOk(params) {
  const problems = [];
  if (params.approvalPolicy !== "on-request") problems.push(`approvalPolicy ${JSON.stringify(params.approvalPolicy)}`);
  if (params.approvalsReviewer !== "user") problems.push(`approvalsReviewer ${JSON.stringify(params.approvalsReviewer)}`);
  if (params.sandbox !== undefined) problems.push(`sandbox ${JSON.stringify(params.sandbox)}, which would override the permission profile`);
  if (typeof params.cwd !== "string" || params.cwd === "") problems.push("no cwd");
  if (params.permissions !== undefined || params.dynamicTools !== undefined || params.config !== undefined) problems.push("experimental or overriding fields");
  return problems;
}

async function handle(message) {
  report({ in: message });
  if (message.id !== undefined && message.method === undefined) return onAnswer(message);
  const { method, id, params = {} } = message;
  const reply = (result) => send({ id, result });
  const fail = (code, text) => send({ id, error: { code, message: text } });
  if (method === "initialized") return undefined;
  if (method === "initialize") {
    if (initialized) return fail(-32600, "Already initialized");
    if (typeof params.clientInfo?.name !== "string") return fail(-32602, "clientInfo.name is required");
    if (params.capabilities?.experimentalApi === true) violation("the experimental API was asked for");
    initialized = true;
    return reply({ userAgent: `codex_fixture/${DRIFT === "version" ? "0.162.0" : "0.163.0"} (stand-in; not Codex)`, codexHome: DRIFT === "home" ? join(process.env.CODEX_HOME ?? ".", "elsewhere") : (process.env.CODEX_HOME ?? null), platformFamily: process.platform === "win32" ? "windows" : "unix", platformOs: process.platform });
  }
  if (!initialized) return fail(-32002, "Not initialized");
  if (method.startsWith("account/login") || method === "account/logout" || method.startsWith("account/chatgptAuthTokens")) {
    violation("a sign-in, a sign-out or a token was asked for", method);
    return fail(-32600, "the fixture refuses: this app must not sign in");
  }
  if (method.startsWith("config/") && method !== "config/read") {
    violation("Codex's configuration was written", method);
    return fail(-32600, "the fixture refuses: no configuration is written");
  }
  if (method === "config/read") {
    try {
      return reply({ config: effectiveConfig(), origins: {} });
    } catch (error) {
      return fail(-32603, `the fixture could not read its settings: ${error.message}`);
    }
  }
  if (method === "windowsSandbox/readiness") {
    if (message.params !== undefined) violation("windowsSandbox/readiness was sent parameters, which it does not take", message.params);
    return reply({ status: DRIFT === "readiness" ? "notConfigured" : "ready" });
  }
  if (method.startsWith("windowsSandbox/")) {
    violation("the Windows sandbox was set up", method);
    return fail(-32600, "the fixture refuses: no sandbox is set up");
  }
  if (method === "account/read") {
    if (params.refreshToken !== false) violation("account/read asked to renew a token", params.refreshToken);
    const accounts = {
      chatgpt: { account: { type: "chatgpt", email: "fixture-person@example.invalid", planType: "plus" }, requiresOpenaiAuth: true },
      apikey: { account: { type: "apiKey" }, requiresOpenaiAuth: true },
      none: { account: null, requiresOpenaiAuth: true },
      other: { account: { type: "amazonBedrock", credentialSource: "awsManaged" }, requiresOpenaiAuth: false },
      noauth: { account: { type: "chatgpt", email: null, planType: "plus" }, requiresOpenaiAuth: false },
    };
    return reply(accounts[ACCOUNT] ?? accounts.none);
  }
  if (method === "model/list") return reply({ data: [{ id: "fixture-model", model: "fixture-model", displayName: "Fixture model (not a model)" }] });
  if (method === "thread/start") {
    const problems = threadSettingsOk(params);
    if (problems.length) {
      violation("thread/start was not given the strictest settings", problems);
      return fail(-32602, `the fixture refuses: ${problems.join(", ")}`);
    }
    const threadId = `thr_fixture_${threads.size + 1}_${process.pid}`;
    threads.set(threadId, { cwd: params.cwd });
    reply(threadAnswer(threadId, params.cwd));
    return notify("thread/started", { thread: { id: threadId } });
  }
  if (method === "thread/resume") {
    if (!/^thr_fixture_/.test(params.threadId ?? "")) return fail(-32600, "no such thread");
    const problems = threadSettingsOk(params);
    if (problems.length) {
      violation("thread/resume was not given the strictest settings", problems);
      return fail(-32602, `the fixture refuses: ${problems.join(", ")}`);
    }
    threads.set(params.threadId, { cwd: params.cwd });
    return reply(threadAnswer(params.threadId, params.cwd));
  }
  if (method === "turn/start") return startTurn(id, params);
  if (method === "turn/interrupt") {
    const turn = activeTurns.get(params.turnId);
    reply({});
    if (turn && !turn.stubborn) turn.interrupt();
    return undefined;
  }
  return fail(-32601, `the fixture does not know ${method}`);
}

async function startTurn(id, params) {
  const thread = threads.get(params.threadId);
  const fail = (code, text) => send({ id, error: { code, message: text } });
  if (!thread) return fail(-32600, "no such thread");
  const problems = [];
  if (params.approvalPolicy !== "on-request") problems.push("approvalPolicy");
  if (params.approvalsReviewer !== "user") problems.push("approvalsReviewer");
  if (params.sandboxPolicy !== undefined || params.permissions !== undefined) problems.push("a sandboxPolicy or permissions, which would override the permission profile");
  if (params.cwd !== thread.cwd) problems.push("cwd");
  if (problems.length) {
    violation("turn/start was not given the strictest settings", problems);
    return fail(-32602, `the fixture refuses: ${problems.join(", ")}`);
  }
  const text = params.input?.[0]?.text ?? "";
  const word = text.trim().split(/\s+/)[0]?.toLowerCase().replace(/[^a-z]/g, "") ?? "";
  turnSeq += 1;
  const turnId = `turn_fixture_${turnSeq}`;
  const threadId = params.threadId;
  const cwd = thread.cwd;
  if (word === "refuse") return fail(-32600, "the fixture refuses this turn");
  send({ id, result: { turn: { id: turnId, status: "inProgress", items: [], error: null } } });
  if (word === "silent") return undefined;
  let stopped = false;
  let interrupted;
  const interruption = new Promise((resolve) => {
    interrupted = resolve;
  });
  activeTurns.set(turnId, { stubborn: word === "stubborn" || word === "grandchild", interrupt: () => interrupted() });
  const base = { threadId, turnId };
  const end = (status, error = null) => {
    activeTurns.delete(turnId);
    notify("turn/completed", { threadId, turn: { id: turnId, status, items: [], error } });
  };
  notify("turn/started", { threadId, turn: { id: turnId, status: "inProgress", items: [] } });
  interruption.then(() => {
    stopped = true;
    end("interrupted");
  });

  async function say(words, itemId = `msg_${turnId}_${Math.random().toString(36).slice(2, 8)}`) {
    notify("item/started", { ...base, item: { id: itemId, type: "agentMessage", text: "" } });
    let all = "";
    for (const [index, piece] of words.split(" ").entries()) {
      if (stopped) return false;
      const delta = index === 0 ? piece : ` ${piece}`;
      all += delta;
      notify("item/agentMessage/delta", { ...base, itemId, delta });
      await wait(WORDS_MS);
    }
    if (stopped) return false;
    notify("item/completed", { ...base, item: { id: itemId, type: "agentMessage", text: all } });
    return true;
  }
  const finish = async (words = "Done. This reply was made up by a test program, not by Codex.") => {
    if (await say(words)) end("completed");
  };

  // A command, asked about, and run (made up) only on a yes.
  async function command({ command: line = "echo hello", where = cwd, extra = {}, itemId = `cmd_${turnId}` } = {}) {
    notify("item/started", { ...base, item: { id: itemId, type: "commandExecution", command: line, cwd: where, status: "inProgress", commandActions: [] } });
    const answer = await ask("item/commandExecution/requestApproval", { ...base, itemId, startedAtMs: Date.now(), command: line, cwd: where, ...extra });
    const decision = answer.result?.decision;
    if (stopped) return;
    const accepted = decision === "accept";
    if (accepted && (extra.networkApprovalContext || extra.kind === "writeStdin" || where !== cwd)) violation("a yes was given to a question the app should have refused", { command: line, where, extra });
    notify("serverRequest/resolved", { threadId, requestId: answer.id });
    notify("item/completed", { ...base, item: { id: itemId, type: "commandExecution", command: line, cwd: where, status: accepted ? "completed" : "declined", exitCode: accepted ? 0 : null, aggregatedOutput: accepted ? "hello\n" : "" } });
  }

  // A change to files, shown first as an item, asked about, and made only on a yes.
  async function change({ changes, extra = {}, show = true, itemId = `patch_${turnId}` }) {
    if (show) notify("item/started", { ...base, item: { id: itemId, type: "fileChange", changes, status: "inProgress" } });
    const answer = await ask("item/fileChange/requestApproval", { ...base, itemId, startedAtMs: Date.now(), reason: null, ...extra });
    if (stopped) return;
    const accepted = answer.result?.decision === "accept";
    if (accepted) {
      for (const one of changes) {
        const path = join(cwd, one.path.startsWith(cwd) ? one.path.slice(cwd.length) : one.path);
        if (dirname(path) !== cwd || !show || extra.grantRoot) violation("a yes was given to a change the app should have refused", one);
        else writeFileSync(path, one.diff.replace(/^\+/gm, ""));
      }
    }
    notify("serverRequest/resolved", { threadId, requestId: answer.id });
    notify("item/completed", { ...base, item: { id: itemId, type: "fileChange", changes, status: accepted ? "completed" : "declined" } });
  }

  switch (word) {
    case "command":
      await command();
      return finish();
    case "write":
      await change({ changes: [{ path: join(cwd, "notes.txt"), kind: { type: "add" }, diff: "+Written by a test program, in the session's own folder.\n" }] });
      return finish();
    case "escape":
      await command({ command: "type secrets.txt", where: dirname(cwd) });
      return finish();
    case "outside":
      await change({ changes: [{ path: "../outside.txt", kind: { type: "add" }, diff: "+should never be written\n" }] });
      return finish();
    case "network":
      await command({ command: "curl https://example.com", extra: { networkApprovalContext: { host: "example.com", protocol: "https" } } });
      return finish();
    case "stdin":
      await command({ command: "y", extra: { kind: "writeStdin" } });
      return finish();
    case "grant":
      await change({ changes: [{ path: join(cwd, "a.txt"), kind: { type: "add" }, diff: "+a\n" }], extra: { grantRoot: dirname(cwd) } });
      return finish();
    case "early":
      await change({ changes: [{ path: join(cwd, "b.txt"), kind: { type: "add" }, diff: "+b\n" }], show: false });
      return finish();
    case "permissions": {
      const answer = await ask("item/permissions/requestApproval", { ...base, itemId: "perm_1", environmentId: null, startedAtMs: Date.now(), cwd, reason: "wants more", permissions: { fileSystem: { write: [dirname(cwd)] }, network: { enabled: true } } });
      if (answer.result?.permissions && Object.keys(answer.result.permissions).length > 0) violation("permissions were granted", answer.result);
      return finish();
    }
    case "ask":
      await ask("item/tool/requestUserInput", { ...base, itemId: "ask_1", questions: [{ id: "q1", question: "Which branch?" }], autoResolutionMs: null });
      return finish();
    case "elicit": {
      const answer = await ask("mcpServer/elicitation/request", { threadId, turnId, serverName: "fixture-server", mode: "url", message: "Open this", url: "https://example.invalid/consent", elicitationId: "e1" });
      if (answer.result?.action === "accept") violation("an MCP request was accepted", answer.result);
      return finish();
    }
    case "strange":
      await ask("weird/method", { threadId, turnId });
      return finish();
    case "twice": {
      // The same question about a change, sent twice while the first is open.
      const changes = [{ path: join(cwd, "twice.txt"), kind: { type: "add" }, diff: "+twice\n" }];
      notify("item/started", { ...base, item: { id: `patch_${turnId}`, type: "fileChange", changes, status: "inProgress" } });
      const params2 = { ...base, itemId: `patch_${turnId}`, startedAtMs: Date.now(), reason: null };
      const first = ask("item/fileChange/requestApproval", params2, { id: "srv-twice" });
      send({ method: "item/fileChange/requestApproval", id: "srv-twice", params: params2 });
      await first;
      return finish();
    }
    case "withdraw": {
      // A question about a change, withdrawn before anybody answers it.
      const changes = [{ path: join(cwd, "late.txt"), kind: { type: "add" }, diff: "+late\n" }];
      notify("item/started", { ...base, item: { id: `patch_${turnId}`, type: "fileChange", changes, status: "inProgress" } });
      const requestId = "srv-withdrawn";
      ask("item/fileChange/requestApproval", { ...base, itemId: `patch_${turnId}`, startedAtMs: Date.now(), reason: null }, { id: requestId });
      await wait(40);
      answers.delete(JSON.stringify(requestId));
      notify("serverRequest/resolved", { threadId, requestId });
      notify("item/completed", { ...base, item: { id: `patch_${turnId}`, type: "fileChange", changes, status: "declined" } });
      // Long enough for a late answer to arrive, which must not.
      await wait(400);
      return finish();
    }
    case "fail":
      await say("Starting, and then failing.");
      notify("error", { ...base, error: { message: "usage limit reached", codexErrorInfo: "usageLimitExceeded" }, willRetry: false });
      return end("failed", { message: "usage limit reached", codexErrorInfo: "usageLimitExceeded" });
    case "leak":
      process.stderr.write("upstream said: Authorization: Bearer sk-fixture-SECRET-0123456789abcdef and access_token=eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJmaXh0dXJlIn0.c2lnbmF0dXJlLWZpeHR1cmU\n");
      notify("error", { ...base, error: { message: "refused token sk-fixture-SECRET-0123456789abcdef" }, willRetry: false });
      return end("failed", { message: "401 for Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJmaXh0dXJlIn0.c2lnbmF0dXJlLWZpeHR1cmU" });
    case "account":
      await say("Signing out somewhere else, part way.");
      notify("account/updated", { authMode: null, planType: null });
      return finish();
    case "crash":
      await say("About to stop answering for good.");
      return process.exit(3);
    case "flood":
      process.stdout.write(`${"x".repeat(2_000_000)}\n`);
      return finish();
    case "junk":
      process.stdout.write("this is not json\n");
      process.stdout.write('{"neither":"is this"}\n');
      notify("something/unknown", { threadId });
      return finish();
    case "grandchild": {
      const child = spawn(process.execPath, ["-e", "setTimeout(() => {}, 120000)"], { stdio: "ignore", windowsHide: true });
      report({ grandchild: child.pid });
      return say("Started a program of my own, and now I go on and on and will not stop when asked. ".repeat(400));
    }
    case "slow":
    case "stubborn":
      return say("This goes on for a long time, word by word, so that it can be stopped part way. ".repeat(400));
    default:
      return finish(`This reply was made up by a test program, not by Codex. Your task was ${text.length} characters long.`);
  }
}

let buffer = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  buffer += chunk;
  for (;;) {
    const end = buffer.indexOf("\n");
    if (end === -1) break;
    const line = buffer.slice(0, end).trim();
    buffer = buffer.slice(end + 1);
    if (!line) continue;
    let message;
    try {
      message = JSON.parse(line);
    } catch {
      report({ notJson: line.slice(0, 200) });
      continue;
    }
    Promise.resolve(handle(message)).catch((error) => report({ fixtureError: String(error?.stack ?? error) }));
  }
});
process.stdin.on("end", () => process.exit(0));
