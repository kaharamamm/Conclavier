// ChatGPT through Codex (src/codex/chat.ts) and Gemini through Antigravity
// (src/gemini/), against stand-ins: an in-process stand-in for Codex's
// runtime, and a stand-in for "agy acp" (support/fake-agy.mjs) started by
// Node as a real program. Nothing here reaches OpenAI, Google, or the
// installed Codex or Antigravity.

import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { blocksOf, chatSystemText, groupOf, oneText, peerLabel } from "../src/chat/transcript.ts";
import { createCodexChatAdapter, failureOfCodex, planName, rateRefusal, readRates } from "../src/codex/chat.ts";
import { startServer } from "../src/codex/process.mjs";
import { createGeminiAdapter, failureOfError, failureOfStop, readOpened } from "../src/gemini/adapter.ts";
import { AGY_SETTINGS, agyArguments, agyEnvironment, checkAgySettings, findAgy, settingsFile, writeAgySettings } from "../src/gemini/program.ts";
import { PACKAGE_DIR, withWorkspace } from "./support/helpers.mjs";
import { hostFor } from "./support/scripted-adapter.mjs";

const FAKE_AGY = join(PACKAGE_DIR, "test", "support", "fake-agy.mjs");
const GROUP = { self: "ChatGPT", others: ["Claude", "Gemini"] };

function folder(label) {
  const dir = mkdtempSync(join(tmpdir(), `hermesona-${label}-`));
  // Windows lets a folder go a moment after the program that worked in it has ended.
  return { dir, remove: () => rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }) };
}
async function collect(stream) {
  const events = [];
  for await (const event of stream) events.push(event);
  return events;
}

const until = async (seen, ms = 20_000) => {
  const at = Date.now();
  while (!seen()) {
    assert.ok(Date.now() - at < ms, "it did not come about in time");
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
};

// ---- the shared transcript ----------------------------------------------------------------
test("a group transcript names who said what, and a name cannot pose as the person or as the AI itself", () => {
  const turns = [
    { role: "user", text: "Hi all" },
    { role: "peer", name: "Claude", text: "Hello" },
    { role: "assistant", text: "Hey" },
    { role: "user", text: "Next?" },
  ];
  const text = oneText(turns, GROUP);
  assert.match(text, /\[The person\]\nHi all/);
  assert.match(text, /\[Claude\]\nHello/);
  assert.match(text, /\[You\]\nHey/);
  assert.equal(peerLabel("You"), "[Another AI]");
  assert.equal(peerLabel("The person"), "[Another AI]");
  assert.equal(peerLabel("Ge]mi\nni"), "[Gemini]");
  const system = chatSystemText({ who: "ChatGPT", instructions: "Be brief.", group: GROUP });
  assert.match(system, /Claude and Gemini|Claude, Gemini/);
  assert.match(system, /no tools/i);
  assert.match(system, /Be brief\./);
  assert.equal(groupOf({ self: "X", others: "not a list" }), null);
  // A direct chat with one message goes as it is.
  assert.deepEqual(blocksOf([{ role: "user", text: "Plain" }], null).length, 1);
});

// ---- ChatGPT through Codex ----------------------------------------------------------------
test("Codex's plan and limits are read as they are said, and a limit reached with paid credits stops the message", () => {
  assert.equal(planName("plus"), "ChatGPT Plus");
  assert.equal(planName(null), null);
  const fresh = readRates({ ordinaryUsageAllowed: true, rateLimits: { primary: { usedPercent: 4 }, credits: { hasCredits: false } } });
  assert.deepEqual(fresh, { allowed: true, reached: false, credits: false, resetsAt: null });
  assert.equal(rateRefusal(fresh), null);
  const full = readRates({ rateLimits: { primary: { usedPercent: 100, resetsAt: 1_800_000_000 }, credits: { hasCredits: true } } });
  assert.deepEqual([full.reached, full.credits, full.resetsAt], [true, true, 1_800_000_000_000]);
  assert.equal(rateRefusal(full).code, "paid_usage");
  assert.equal(rateRefusal(readRates({ ordinaryUsageAllowed: false, rateLimits: {} })).code, "limit");
  assert.equal(failureOfCodex({ codexErrorInfo: "usageLimitExceeded", message: "x" }).code, "limit");
  assert.equal(failureOfCodex({ codexErrorInfo: "other", message: "token sk-abcdefghijklmnopqrstuvwxyz0123 bad" }).message.includes("sk-abcdefghij"), false);
});

// A stand-in for the Codex runtime (runtime.mjs) as the chat adapter uses it.
function fakeCodex({ account = { type: "chatgpt", signedIn: true, planType: "plus" }, rates = { ordinaryUsageAllowed: true, rateLimits: {} }, thread = {}, onTurn = null, turnStart = null, interrupt = null } = {}) {
  const listeners = new Set();
  const calls = [];
  const answered = [];
  const state = { held: 0, stopped: 0, killed: 0 };
  let room = "";
  const notify = (method, params) => {
    for (const listener of listeners) listener.onNotification?.(1, { method, params });
  };
  const askServer = (id, method, params) => {
    for (const listener of listeners) listener.onRequest?.(1, { id, method, params });
  };
  const rpc = {
    closed: false,
    async request(method, params) {
      calls.push({ method, params });
      if (method === "account/rateLimits/read") return rates;
      if (method === "model/list") return { data: [{ model: "gpt-b", hidden: false, supportedReasoningEfforts: [{ reasoningEffort: "low" }] }, { model: "gpt-a", isDefault: true, supportedReasoningEfforts: [] }, { model: "gpt-hidden", hidden: true }] };
      if (method === "thread/start") {
        room = params.cwd;
        return { thread: { id: "thr-1" }, model: "gpt-a", modelProvider: "openai", approvalPolicy: "on-request", approvalsReviewer: "user", cwd: params.cwd, sandbox: { type: "workspaceWrite", networkAccess: false, excludeTmpdirEnvVar: true, excludeSlashTmp: true, writableRoots: [params.cwd] }, instructionSources: [], ...thread };
      }
      if (method === "turn/start") {
        if (turnStart) return turnStart({ notify });
        setImmediate(() => onTurn?.({ notify, askServer, room }));
        return { turn: { id: "turn-1" } };
      }
      if (method === "turn/interrupt") {
        if (interrupt) return interrupt();
        setImmediate(() => notify("turn/completed", { threadId: "thr-1", turn: { id: "turn-1", status: "interrupted" } }));
        return {};
      }
      throw new Error(`not expected: ${method}`);
    },
    answer(id, answer) {
      answered.push({ id, answer });
      return true;
    },
  };
  const entry = { generation: 1, rpc };
  const runtime = {
    async check() {
      return { discovered: true, authenticated: true, reachable: true };
    },
    async ensure() {
      return entry;
    },
    async stop() {
      state.stopped += 1;
      return { ended: true, why: null };
    },
    async kill() {
      state.killed += 1;
      return { ended: true, why: null };
    },
    current: () => entry,
    async accountOf() {
      return account;
    },
    hold: () => (state.held += 1),
    release: () => (state.held -= 1),
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
  return { runtime, calls, answered, state, notify };
}

const replyTurn =
  (pieces, { tokens = true, status = "completed", final = null } = {}) =>
  ({ notify }) => {
    for (const piece of pieces) notify("item/agentMessage/delta", { threadId: "thr-1", turnId: "turn-1", itemId: "i1", delta: piece });
    if (tokens) notify("thread/tokenUsage/updated", { threadId: "thr-1", turnId: "turn-1", tokenUsage: { last: { inputTokens: 50, outputTokens: 5 } } });
    notify("turn/completed", { threadId: "thr-1", turn: { id: "turn-1", status, items: [{ type: "agentMessage", text: final ?? pieces.join("") }] } });
  };

test("ChatGPT through Codex: a new thread that keeps nothing, told it is in the group, answering on the person's plan", async () => {
  const where = folder("codex-chat");
  try {
    const fake = fakeCodex({ onTurn: replyTurn(["Hi ", "everyone"]) });
    const adapter = createCodexChatAdapter({ room: join(where.dir, "room"), runtime: fake.runtime, idleMs: 60_000 });
    assert.deepEqual(await adapter.listModels(), [
      { model: "gpt-a", efforts: null },
      { model: "gpt-b", efforts: ["low"] },
    ]);
    assert.deepEqual(await adapter.prepare(), { ok: true });
    const events = await collect(adapter.send({ requestId: "req_1", model: "gpt-a", effort: "low", instructions: "Be brief.", group: GROUP, input: [{ role: "peer", name: "Claude", text: "Hello" }, { role: "user", text: "Hi?" }] }, { signal: new AbortController().signal }));
    assert.deepEqual(events, [
      { type: "acknowledged", providerRef: "thr-1", paidBy: "plan", plan: "ChatGPT Plus", model: "gpt-a" },
      { type: "content", text: "Hi " },
      { type: "content", text: "everyone" },
      { type: "usage", tokens: { input: 50, output: 5 } },
      { type: "completed" },
    ]);
    const start = fake.calls.find((call) => call.method === "thread/start").params;
    assert.equal(start.ephemeral, true);
    assert.match(start.baseInstructions, /ChatGPT/);
    assert.match(start.baseInstructions, /Be brief\./);
    for (const forbidden of ["sandbox", "sandboxPolicy", "sandbox_mode"]) assert.equal(forbidden in start, false);
    const turn = fake.calls.find((call) => call.method === "turn/start").params;
    assert.equal("sandboxPolicy" in turn, false);
    assert.match(turn.input[0].text, /\[Claude\]\nHello/);
    assert.equal(fake.state.held, 0);
    await adapter.close();
  } finally {
    where.remove();
  }
});

test("ChatGPT in a chat with pictures on: its picture tool is on for the thread, a picture is handed to the app from the item, and an answer that is only a kept picture is complete", async () => {
  const where = folder("codex-picture");
  try {
    const work = join(where.dir, "chat-work");
    mkdirSync(work);
    const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");
    const fake = fakeCodex({
      onTurn: (tools) => {
        tools.notify("item/completed", { threadId: "thr-1", turnId: "turn-1", item: { type: "imageGeneration", id: "g1", status: "completed", result: PNG.toString("base64"), savedPath: "C:\\elsewhere\\g1.png" } });
        replyTurn([])(tools);
      },
    });
    const kept = [];
    const hooks = { permit: async () => ({ allow: true }), used: () => {}, keepsPictures: true, picture: (made) => (kept.push(made), true) };
    const adapter = createCodexChatAdapter({ room: join(where.dir, "room"), runtime: fake.runtime });
    const events = await collect(adapter.send({ requestId: "req_p", input: [{ role: "user", text: "A red circle" }], work: { role: "chat", folder: work, tools: { web: true, files: true, commands: true, pictures: true } } }, { signal: new AbortController().signal, work: hooks }));
    assert.equal(events.at(-1).type, "completed", JSON.stringify(events.at(-1)));
    assert.equal(fake.calls.find((call) => call.method === "thread/start").params.config["features.image_generation"], true);
    assert.equal(kept.length, 1);
    assert.equal(Buffer.from(kept[0].bytes).equals(PNG), true, "the item's own bytes, never the path it names");
    await adapter.close();
  } finally {
    where.remove();
  }
});

test("ChatGPT in a step of a lead's run: the step's web and commands are set when the thread starts, in the run's folder, uses are counted, and a question is never a yes by itself", async () => {
  const where = folder("codex-step");
  try {
    const work = join(where.dir, "run-work");
    mkdirSync(work);
    const fake = fakeCodex({
      onTurn: (tools) => {
        tools.notify("item/completed", { threadId: "thr-1", turnId: "turn-1", item: { type: "webSearch", id: "w1", query: "whisper license" } });
        tools.notify("item/completed", { threadId: "thr-1", turnId: "turn-1", item: { type: "commandExecution", id: "c1", command: "dir" } });
        tools.askServer(8, "item/commandExecution/requestApproval", { threadId: "thr-1", turnId: "turn-1", itemId: "c2", command: "curl example.com" });
        tools.askServer(9, "item/fileChange/requestApproval", { threadId: "thr-1", turnId: "turn-1", itemId: "f1" });
        setTimeout(() => replyTurn(["done"])(tools), 20);
      },
    });
    const asked = [];
    const used = [];
    const hooks = { permit: async (question) => (asked.push(question), { allow: (question.paths ?? []).length > 0 }), used: (said) => used.push(said.kind) };
    const adapter = createCodexChatAdapter({ room: join(where.dir, "room"), runtime: fake.runtime });
    const events = await collect(adapter.send({ requestId: "req_s", input: [{ role: "user", text: "Step" }], work: { role: "member", folder: work, tools: { web: true, files: true, commands: true } } }, { signal: new AbortController().signal, work: hooks }));
    assert.equal(events.at(-1).type, "completed");
    const start = fake.calls.find((call) => call.method === "thread/start").params;
    assert.equal(start.cwd, work);
    assert.deepEqual(start.config, { web_search: "live", "features.shell_tool": true, "features.image_generation": false }, "a run keeps no pictures, so the picture tool is named off");
    for (const forbidden of ["sandbox", "sandboxPolicy", "sandbox_mode"]) assert.equal(forbidden in start, false);
    assert.deepEqual(used, ["web", "command"]);
    // A command Codex asks about wants more than its sandbox: refused (D135). A change of files whose paths are not known is refused by the run.
    assert.deepEqual(fake.answered.find((one) => one.id === 8).answer, { result: { decision: "decline" } });
    assert.notDeepEqual(fake.answered.find((one) => one.id === 9).answer, { result: { decision: "accept" } });
    assert.equal(asked.length, 1);
    // A chat, and a step with no tools, start with no config at all.
    const plain = fakeCodex({ onTurn: replyTurn(["hi"]) });
    const second = createCodexChatAdapter({ room: join(where.dir, "room"), runtime: plain.runtime });
    await collect(second.send({ requestId: "req_p", input: [{ role: "user", text: "Hi" }] }, { signal: new AbortController().signal }));
    assert.equal("config" in plain.calls.find((call) => call.method === "thread/start").params, false);
    await adapter.close();
    await second.close();
  } finally {
    where.remove();
  }
});

test("ChatGPT through Codex: an API-key account, a reached limit and paid credits each stop the message before anything is handed over", async () => {
  const where = folder("codex-refuse");
  try {
    const cases = [
      [fakeCodex({ account: { type: "apiKey", signedIn: true, planType: null } }), "api_key"],
      [fakeCodex({ account: { type: null, signedIn: false, planType: null } }), "not_signed_in"],
      [fakeCodex({ rates: { ordinaryUsageAllowed: false, rateLimits: {} } }), "limit"],
      [fakeCodex({ rates: { rateLimits: { primary: { usedPercent: 100 }, credits: { hasCredits: true } } } }), "paid_usage"],
    ];
    for (const [fake, code] of cases) {
      const adapter = createCodexChatAdapter({ room: join(where.dir, "room"), runtime: fake.runtime });
      assert.equal((await adapter.prepare()).code, code);
      const events = await collect(adapter.send({ requestId: "req_x", input: [{ role: "user", text: "Hi" }] }, { signal: new AbortController().signal }));
      assert.deepEqual([events.length, events[0].type, events[0].code], [1, "failed", code]);
      assert.equal(fake.calls.some((call) => call.method === "thread/start"), false);
      await adapter.close();
    }
  } finally {
    where.remove();
  }
});

test("ChatGPT through Codex: every question Codex asks is refused, a thread that does not run as required is given nothing, and a final text that differs is not completed", async () => {
  const where = folder("codex-odd");
  try {
    const asking = fakeCodex({
      onTurn: (tools) => {
        tools.askServer(7, "item/commandExecution/requestApproval", { threadId: "thr-1", turnId: "turn-1", itemId: "c1", command: "dir" });
        replyTurn(["ok"])(tools);
      },
    });
    const adapter = createCodexChatAdapter({ room: join(where.dir, "room"), runtime: asking.runtime });
    const events = await collect(adapter.send({ requestId: "req_q", input: [{ role: "user", text: "Hi" }] }, { signal: new AbortController().signal }));
    assert.equal(events.at(-1).type, "completed");
    assert.deepEqual(asking.answered, [{ id: 7, answer: { result: { decision: "decline" } } }]);

    const wrong = fakeCodex({ thread: { approvalPolicy: "never" }, onTurn: replyTurn(["no"]) });
    const second = createCodexChatAdapter({ room: join(where.dir, "room"), runtime: wrong.runtime });
    const refused = await collect(second.send({ requestId: "req_w", input: [{ role: "user", text: "Hi" }] }, { signal: new AbortController().signal }));
    assert.deepEqual([refused.at(-1).type, refused.at(-1).code], ["failed", "unexpected_start"]);
    assert.equal(wrong.calls.some((call) => call.method === "turn/start"), false);

    const differs = fakeCodex({ onTurn: replyTurn(["one"], { final: "something else" }) });
    const third = createCodexChatAdapter({ room: join(where.dir, "room"), runtime: differs.runtime });
    const ended = await collect(third.send({ requestId: "req_d", input: [{ role: "user", text: "Hi" }] }, { signal: new AbortController().signal }));
    assert.deepEqual([ended.at(-1).type, ended.at(-1).code], ["failed", "reply_differs"]);

    const limit = fakeCodex({ onTurn: replyTurn(["part"], { status: "failed" }) });
    const fourth = createCodexChatAdapter({ room: join(where.dir, "room"), runtime: limit.runtime });
    assert.equal((await collect(fourth.send({ requestId: "req_l", input: [{ role: "user", text: "Hi" }] }, { signal: new AbortController().signal }))).at(-1).type, "failed");
  } finally {
    where.remove();
  }
});

test("ChatGPT through Codex: a limit reached mid-answer with paid credits stops the turn, and the next message is refused until it resets", async () => {
  const where = folder("codex-paid");
  try {
    const fake = fakeCodex({
      onTurn: ({ notify }) => {
        notify("item/agentMessage/delta", { threadId: "thr-1", turnId: "turn-1", itemId: "i1", delta: "Half" });
        notify("account/rateLimits/updated", { rateLimits: { primary: { usedPercent: 100, resetsAt: Math.floor(Date.now() / 1000) + 3600 }, credits: { hasCredits: true } } });
      },
    });
    const adapter = createCodexChatAdapter({ room: join(where.dir, "room"), runtime: fake.runtime });
    const events = await collect(adapter.send({ requestId: "req_p", input: [{ role: "user", text: "Hi" }] }, { signal: new AbortController().signal }));
    assert.deepEqual(events.slice(-1).map((event) => [event.type, event.code]), [["failed", "paid_usage"]]);
    assert.ok(fake.calls.some((call) => call.method === "turn/interrupt"));
    assert.equal((await adapter.prepare()).code, "paid_usage");
  } finally {
    where.remove();
  }
});

test("ChatGPT through Codex: a stop interrupts the turn and ends the stream", async () => {
  const where = folder("codex-stop");
  try {
    const fake = fakeCodex({ onTurn: ({ notify }) => notify("item/agentMessage/delta", { threadId: "thr-1", turnId: "turn-1", itemId: "i1", delta: "Long" }) });
    const adapter = createCodexChatAdapter({ room: join(where.dir, "room"), runtime: fake.runtime, heartbeatMs: 20 });
    const controller = new AbortController();
    const events = [];
    const done = (async () => {
      for await (const event of adapter.send({ requestId: "req_s", input: [{ role: "user", text: "Hi" }] }, { signal: controller.signal })) {
        events.push(event);
        if (event.type === "content") {
          controller.abort();
          void adapter.cancel("req_s");
        }
      }
    })();
    await done;
    assert.ok(fake.calls.some((call) => call.method === "turn/interrupt"));
    assert.equal(events.some((event) => event.type === "completed"), false);
    assert.equal(fake.state.held, 0);
  } finally {
    where.remove();
  }
});

// ---- Gemini through Antigravity -----------------------------------------------------------
test("ChatGPT: a Stop before Codex has said which turn it began interrupts that turn once it is known, and one never known ends its process (D362)", async () => {
  const where = folder("codex-early-stop");
  try {
    // Asked to stop while turn/start is on its way.
    const asked = [];
    let begin = null;
    const fake = fakeCodex({ turnStart: () => new Promise((resolve) => (begin = resolve)), interrupt: () => (asked.push("interrupt"), {}) });
    const adapter = createCodexChatAdapter({ room: join(where.dir, "room"), runtime: fake.runtime });
    const controller = new AbortController();
    const stream = adapter.send({ requestId: "req_e", input: [{ role: "user", text: "Hi" }] }, { signal: controller.signal })[Symbol.asyncIterator]();
    const first = stream.next();
    await until(() => begin !== null);
    controller.abort();
    let stopped = false;
    const stopping = Promise.all([adapter.cancel("req_e"), stream.return()]).then(() => (stopped = true));
    await new Promise((resolve) => setTimeout(resolve, 50));
    assert.equal(stopped, false, "a turn that may be going on is not said to have stopped");
    begin({ turn: { id: "turn-1" } });
    await first;
    await stopping;
    assert.deepEqual(asked, ["interrupt"]);
    assert.deepEqual(fake.calls.find((call) => call.method === "turn/interrupt").params, { threadId: "thr-1", turnId: "turn-1" });

    // Never answered: which turn it is is not known, so its process is ended.
    let giveUp = null;
    const silent = fakeCodex({ turnStart: () => new Promise((resolve, reject) => (giveUp = () => reject(new Error("turn/start was not answered in time.")))) });
    const other = createCodexChatAdapter({ room: join(where.dir, "room"), runtime: silent.runtime });
    const later = new AbortController();
    const second = collect(other.send({ requestId: "req_t", input: [{ role: "user", text: "Hi" }] }, { signal: later.signal }));
    await until(() => giveUp !== null);
    later.abort();
    const ending = other.cancel("req_t");
    giveUp();
    await ending;
    await assert.rejects(second, /not answered in time/);
    assert.equal(silent.state.killed, 1);
  } finally {
    where.remove();
  }
});

test("ChatGPT: when paid credits would be used, Codex is let go only once the turn was seen to stop (D362)", async () => {
  const where = folder("codex-paid-stop");
  try {
    let done = null;
    const fake = fakeCodex({
      interrupt: () => new Promise((resolve) => (done = () => resolve({}))),
      onTurn: ({ notify }) => notify("account/rateLimits/updated", { rateLimits: { primary: { usedPercent: 100, resetsAt: Math.floor(Date.now() / 1000) + 3600 }, credits: { hasCredits: true } } }),
    });
    const adapter = createCodexChatAdapter({ room: join(where.dir, "room"), runtime: fake.runtime });
    const reading = collect(adapter.send({ requestId: "req_p", input: [{ role: "user", text: "Hi" }] }, { signal: new AbortController().signal }));
    await until(() => done !== null);
    await new Promise((resolve) => setTimeout(resolve, 50));
    assert.equal(fake.state.held, 1);
    done();
    assert.equal((await reading).at(-1).code, "paid_usage");
    assert.equal(fake.state.held, 0);
  } finally {
    where.remove();
  }
});

test("Antigravity is found only where its installer puts it, started with its sandbox and no telemetry, with no key in its environment", () => {
  assert.equal(findAgy({ env: { LOCALAPPDATA: "C:\\Users\\x\\AppData\\Local" }, exists: () => true }), "C:\\Users\\x\\AppData\\Local\\agy\\bin\\agy.exe");
  assert.equal(findAgy({ env: { LOCALAPPDATA: "relative" }, exists: () => true }), null);
  assert.equal(findAgy({ env: {} }), null);
  assert.deepEqual(agyArguments({ geminiDir: "C:\\g" }), ["acp", "--sandbox", "--disable-telemetry", "--gemini-dir", "C:\\g"]);
  assert.throws(() => agyArguments({ geminiDir: "g" }));
  const env = agyEnvironment({ PATH: "p", GEMINI_API_KEY: "k", GOOGLE_API_KEY: "k", GOOGLE_APPLICATION_CREDENTIALS: "c", HOME: "h" });
  assert.deepEqual(Object.keys(env).sort(), ["HOME", "PATH"]);
});

test("Antigravity's settings are this app's, and paid credits, an API key, tools that run without asking, hooks or MCP servers are each refused", () => {
  const where = folder("agy-settings");
  try {
    writeAgySettings(where.dir);
    assert.deepEqual(JSON.parse(readFileSync(settingsFile(where.dir), "utf8")), { ...AGY_SETTINGS });
    assert.deepEqual(checkAgySettings(where.dir), []);
    mkdirSync(join(where.dir, "config"), { recursive: true });
    writeFileSync(join(where.dir, "config", "mcp_config.json"), "");
    assert.deepEqual(checkAgySettings(where.dir), [], "an empty MCP file names no server");
    writeFileSync(join(where.dir, "config", "mcp_config.json"), JSON.stringify({ mcpServers: { files: { command: "x" } } }));
    writeFileSync(join(where.dir, "config", "hooks.json"), "{}");
    writeFileSync(settingsFile(where.dir), JSON.stringify({ useG1Credits: true, modelProvider: "gemini", toolPermission: "always-proceed" }));
    const problems = checkAgySettings(where.dir).join(" | ");
    for (const said of [/paid AI credits/, /API key/, /without asking/, /hooks/, /MCP servers/]) assert.match(problems, said);
  } finally {
    where.remove();
  }
});

test("Antigravity's session is read for its plan, its mode and Gemini's own models; its ends and errors are said in words", () => {
  const opened = readOpened({ sessionId: "s", modes: { currentModeId: "default" }, configOptions: [{ id: "model", currentValue: "gemini-4-neon", options: [{ value: "gemini-4-neon" }, { value: "gemini-pro-orchestrator" }, { value: "claude-opus-5-5" }] }, { id: "thought_level", options: [{ value: "low" }] }], _meta: { antigravity: { tier: { name: "Google AI Pro" } } } });
  assert.deepEqual(opened, { sessionId: "s", tier: "Google AI Pro", mode: "default", models: [{ model: "gemini-4-neon", efforts: ["low"] }], model: "gemini-4-neon" });
  assert.equal(readOpened({}), null);
  assert.equal(failureOfStop("end_turn"), null);
  assert.equal(failureOfStop("max_tokens").code, "too_long");
  assert.equal(failureOfError({ message: "Authentication required" }).code, "not_signed_in");
  assert.equal(failureOfError({ message: "RESOURCE_EXHAUSTED: quota" }).code, "limit");
  // Only words about a quota are a used-up plan (D362).
  for (const used of ["Resource has been exhausted (e.g. check quota).", "You exceeded your current quota", "HTTP 429: Too Many Requests", "Rate limit reached for this model", "You have reached your usage limit"]) assert.equal(failureOfError({ message: used }).code, "limit", used);
  for (const other of ["Antigravity did not answer within this app\u{2019}s time limit.", "The token limit of the model was exceeded", "Retries exhausted: connection reset", "Error at offset 14290"]) assert.equal(failureOfError({ message: other }).code, "gemini_failed", other);
});

// The Gemini adapter, with the stand-in for agy started as a real program.
// Every one a test made is closed before its folder is removed.
const geminis = [];
const closeGeminis = () => Promise.allSettled(geminis.splice(0).map((adapter) => adapter.close()));
function geminiWith(where, scenario, more = {}) {
  const geminiDir = join(where.dir, `gemini-${geminis.length}`);
  mkdirSync(geminiDir, { recursive: true });
  writeFileSync(join(geminiDir, "scenario.json"), JSON.stringify(scenario));
  const adapter = createGeminiAdapter({
    geminiDir,
    room: join(where.dir, "room"),
    find: () => process.execPath,
    start: (options) => startServer({ ...options, args: [FAKE_AGY, ...options.args] }),
    startMs: 10_000,
    callMs: 10_000,
    interruptMs: 2_000,
    ...more,
  });
  geminis.push(adapter);
  const received = () =>
    readFileSync(join(geminiDir, "received.jsonl"), "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
  return { adapter, received, geminiDir };
}

test("Gemini through Antigravity: a new session in the empty folder, told it is in the group, answering on the person's Google plan", async () => {
  const where = folder("agy-chat");
  const { adapter, received } = geminiWith(where, { chunks: ["Hi", " all"] });
  try {
    assert.deepEqual(await adapter.check(), { discovered: true, authenticated: true, reachable: true });
    assert.deepEqual(await adapter.listModels(), [{ model: "gemini-4-neon", efforts: ["low", "high"] }, { model: "gemini-4-carbon", efforts: ["low", "high"] }]);
    assert.deepEqual(await adapter.prepare(), { ok: true });
    const events = await collect(adapter.send({ requestId: "req_g", model: "gemini-4-carbon", effort: "low", instructions: "Be brief.", group: { self: "Gemini", others: ["Claude", "ChatGPT"] }, input: [{ role: "user", text: "Hello team" }] }, { signal: new AbortController().signal }));
    assert.deepEqual(events, [
      { type: "acknowledged", providerRef: "ses-1", paidBy: "plan", plan: "Google AI Pro", model: "gemini-4-carbon" },
      { type: "content", text: "Hi" },
      { type: "content", text: " all" },
      { type: "usage", tokens: { input: 120, output: 7 } },
      { type: "completed" },
    ]);
    const sent = received().filter((entry) => entry.method);
    const init = sent.find((entry) => entry.method === "initialize").params;
    assert.deepEqual(init.clientCapabilities, { fs: { readTextFile: false, writeTextFile: false }, terminal: false });
    const opened = sent.filter((entry) => entry.method === "session/new").at(-1).params;
    assert.deepEqual(opened.mcpServers, []);
    assert.match(opened._meta.antigravity.systemPrompt.append, /Gemini/);
    assert.match(opened._meta.antigravity.systemPrompt.append, /Be brief\./);
    assert.deepEqual(
      sent.filter((entry) => entry.method === "session/set_config_option").map((entry) => [entry.params.configId, entry.params.value]),
      [
        ["model", "gemini-4-carbon"],
        ["thought_level", "low"],
      ],
    );
    // The check's session and the message's; the list of models came from the check.
    assert.equal(sent.filter((entry) => entry.method === "session/close").length, 2);
    assert.ok(received()[0].args.includes("--sandbox"));
  } finally {
    await closeGeminis();
    where.remove();
  }
});

test("Gemini through Antigravity: a question of the agent's is refused, a mode other than default is set back, and no plan named is refused", async () => {
  const where = folder("agy-odd");
  try {
    const asking = geminiWith(where, { askPermission: true, mode: "accept_edits" });
    const events = await collect(asking.adapter.send({ requestId: "req_a", input: [{ role: "user", text: "Hi" }] }, { signal: new AbortController().signal }));
    assert.equal(events.at(-1).type, "completed");
    const log = asking.received();
    assert.deepEqual(log.find((entry) => entry.permissionAnswer).permissionAnswer, { outcome: { outcome: "cancelled" } });
    assert.deepEqual(log.find((entry) => entry.method === "session/set_mode").params.modeId, "default");
    await asking.adapter.close();

    const noPlan = geminiWith(where, { noTier: true });
    const refused = await collect(noPlan.adapter.send({ requestId: "req_n", input: [{ role: "user", text: "Hi" }] }, { signal: new AbortController().signal }));
    assert.deepEqual([refused.length, refused[0].code], [1, "no_plan"]);
    assert.equal(noPlan.received().some((entry) => entry.method === "session/prompt"), false);
    await noPlan.adapter.close();

    const signedOut = geminiWith(where, { unauthenticated: true });
    assert.equal((await signedOut.adapter.check()).authenticated, false);
    const out = await collect(signedOut.adapter.send({ requestId: "req_o", input: [{ role: "user", text: "Hi" }] }, { signal: new AbortController().signal }));
    assert.equal(out[0].code, "not_signed_in");
    await signedOut.adapter.close();

    const cut = geminiWith(where, { stopReason: "max_tokens" });
    assert.equal((await collect(cut.adapter.send({ requestId: "req_c", input: [{ role: "user", text: "Hi" }] }, { signal: new AbortController().signal }))).at(-1).code, "too_long");
  } finally {
    await closeGeminis();
    where.remove();
  }
});

test("Gemini in a step of a lead's run: each tool call is asked of the run, picked allow or deny once, counted when done, in the run's folder", async () => {
  const where = folder("agy-tools");
  try {
    const work = join(where.dir, "run-work");
    mkdirSync(work);
    const { adapter, received } = geminiWith(where, { toolAsks: [{ kind: "read", path: join(work, "a.md") }, { kind: "edit", path: join(where.dir, "outside.txt") }, { kind: "execute" }], chunks: ["done"] });
    const asked = [];
    const used = [];
    const hooks = { permit: async (question) => (asked.push(question), question.kind === "read" ? { allow: true } : { allow: false, why: "No." }), used: (said) => used.push(said.kind) };
    const events = await collect(adapter.send({ requestId: "req_t", input: [{ role: "user", text: "Step" }], work: { role: "member", folder: work, tools: { web: true, files: true, commands: false } } }, { signal: new AbortController().signal, work: hooks }));
    assert.equal(events.at(-1).type, "completed");
    assert.equal(events.filter((event) => event.type === "content").map((event) => event.text).join(""), "read:allow; edit:deny; execute:deny. done");
    // Antigravity's own command tool is refused by the adapter itself, whatever
    // the run says (D261, D267), and said as refused.
    assert.deepEqual(asked.map((question) => question.kind), ["read", "write"]);
    assert.deepEqual(asked[0].paths, [join(work, "a.md")]);
    assert.deepEqual(used.filter((kind) => kind !== "refused"), ["read"], "a tool call is counted once, when it is done");
    assert.equal(used.filter((kind) => kind === "refused").length, 1, "its own command is said as refused");
    const opened = received().filter((entry) => entry.method === "session/new").at(-1).params;
    assert.equal(realpathSync(opened.cwd), realpathSync(work), "a step works in the run's folder");
    // Outside a step every question is cancelled, as in a chat.
    const chat = geminiWith(where, { toolAsks: [{ kind: "read", path: join(work, "a.md") }] });
    await collect(chat.adapter.send({ requestId: "req_u", input: [{ role: "user", text: "Hi" }] }, { signal: new AbortController().signal }));
    assert.deepEqual(chat.received().find((entry) => entry.permissionAnswer).permissionAnswer, { outcome: { outcome: "cancelled" } });
  } finally {
    await closeGeminis();
    where.remove();
  }
});

test("Gemini through Antigravity: a stop cancels the turn; one that is not answered in time ends the program; a program that dies leaves the outcome unknown", async () => {
  const where = folder("agy-stop");
  try {
    for (const scenario of [{ hang: true }, { hang: true, ignoreCancel: true }]) {
      const { adapter, received } = geminiWith(where, scenario);
      const controller = new AbortController();
      const events = [];
      for await (const event of adapter.send({ requestId: "req_s", input: [{ role: "user", text: "Hi" }] }, { signal: controller.signal })) {
        events.push(event);
        if (event.type === "content") {
          controller.abort();
          void adapter.cancel("req_s");
        }
      }
      assert.equal(events.some((event) => event.type === "completed"), false);
      assert.ok(received().some((entry) => entry.method === "session/cancel"));
      await adapter.close();
    }
    const dying = geminiWith(where, { die: true });
    await assert.rejects(collect(dying.adapter.send({ requestId: "req_d", input: [{ role: "user", text: "Hi" }] }, { signal: new AbortController().signal })), /ended/);
  } finally {
    await closeGeminis();
    where.remove();
  }
});

// ---- through the request host (D362) -----------------------------------------------------------

// A chat with the adapter's AI, and what sends a message in it.
async function throughHost(workspace, adapter) {
  const { db, service } = workspace.open({ adapters: [adapter], requestLimits: { flushMs: 0, checkpointMs: 0 } });
  const { host } = hostFor(service);
  const { id } = service.connectionFor({ adapterId: adapter.id });
  const checked = await host.checkConnection({ id });
  assert.equal(checked.ok, true, checked.message);
  const conversationId = service.createConversation({ title: "A chat" }).id;
  service.chatWith({ conversationId, connectionId: id });
  const say = async (body) => {
    const sent = await host.submit({ conversationId, body });
    assert.equal(sent.ok, true, sent.message);
    await host.idle();
    return db.get("SELECT * FROM requests WHERE id = ?", sent.requestId);
  };
  return { db, host, say };
}

test("ChatGPT: every answer lets Codex go, so that it is used again and ends once nothing uses it", async () => {
  const where = folder("codex-let-go");
  try {
    await withWorkspace("codex-let-go", async (workspace) => {
      const fake = fakeCodex({ onTurn: replyTurn(["Hi"]) });
      const adapter = createCodexChatAdapter({ room: join(where.dir, "room"), runtime: fake.runtime, idleMs: 60 });
      const { say } = await throughHost(workspace, adapter);
      for (const body of ["One", "Two"]) {
        assert.equal((await say(body)).status, "completed");
        await until(() => fake.state.held === 0);
      }
      assert.equal(fake.calls.some((call) => call.method === "turn/interrupt"), false, "a whole answer is not stopped");
      const before = fake.state.stopped;
      await until(() => fake.state.stopped > before);
      await adapter.close();
    });
  } finally {
    where.remove();
  }
});

test("Gemini: every answer closes its session and lets Antigravity go; it is used again, ends once idle, and one that is ending is not used", async () => {
  const where = folder("agy-let-go");
  try {
    await withWorkspace("agy-let-go", async (workspace) => {
      const { adapter, received } = geminiWith(where, { lingers: true }, { idleMs: 700 });
      const { say } = await throughHost(workspace, adapter);
      const count = (method) => received().filter((entry) => entry.method === method).length;
      const starts = () => received().filter((entry) => entry.args?.includes("acp")).length;
      for (const body of ["One", "Two"]) {
        const row = await say(body);
        assert.equal(row.status, "completed", row.detail);
        await until(() => count("session/close") === count("session/new"));
      }
      assert.equal(starts(), 1, "the same one answered both");
      // Its rest is over: it is being ended, which this one does not do by itself.
      await new Promise((resolve) => setTimeout(resolve, 1_200));
      const row = await say("Three");
      assert.equal(row.status, "completed", row.detail);
      assert.equal(starts(), 2);
      await adapter.close();
    });
  } finally {
    await closeGeminis();
    where.remove();
  }
});

test("Gemini: a Stop before the message was handed over sends nothing, waits for nothing and leaves Antigravity running (D362)", async () => {
  const where = folder("agy-early-stop");
  try {
    const { adapter, received, geminiDir } = geminiWith(where, { slowOptionMs: 400 }, { interruptMs: 60_000 });
    const methods = () => (existsSync(join(geminiDir, "received.jsonl")) ? received().map((entry) => entry.method).filter(Boolean) : []);
    const controller = new AbortController();
    const reading = collect(adapter.send({ requestId: "req_e", model: "gemini-4-carbon", effort: "low", input: [{ role: "user", text: "Hi" }] }, { signal: controller.signal }));
    await until(() => methods().includes("session/set_config_option"));
    controller.abort();
    const at = Date.now();
    await adapter.cancel("req_e");
    assert.deepEqual(await reading, []);
    assert.ok(Date.now() - at < 50_000, "it did not wait for an answer to a message that was never sent");
    assert.equal(methods().includes("session/prompt"), false);
    assert.equal(methods().at(-1), "session/close");
    // The same one goes on answering.
    assert.equal((await collect(adapter.send({ requestId: "req_f", input: [{ role: "user", text: "Hi" }] }, { signal: new AbortController().signal }))).at(-1).type, "completed");
    assert.equal(received().filter((entry) => entry.args).length, 1);
  } finally {
    await closeGeminis();
    where.remove();
  }
});

test("Gemini: after a Stop, its session is closed only once Antigravity said the turn had ended (D362)", async () => {
  const where = folder("agy-stop-order");
  try {
    const { adapter, received } = geminiWith(where, { hang: true, stopsAfterMs: 500 }, { interruptMs: 10_000 });
    const controller = new AbortController();
    let stoppedAt = null;
    let cancelled = null;
    for await (const event of adapter.send({ requestId: "req_o", input: [{ role: "user", text: "Hi" }] }, { signal: controller.signal })) {
      if (event.type === "content" && cancelled === null) {
        stoppedAt = Date.now();
        controller.abort();
        cancelled = adapter.cancel("req_o");
      }
    }
    await cancelled;
    assert.ok(Date.now() - stoppedAt >= 450, "it was said to have stopped before it had");
    assert.deepEqual(received().map((entry) => entry.method).filter(Boolean).slice(-3), ["session/cancel", "(stopped)", "session/close"]);
  } finally {
    await closeGeminis();
    where.remove();
  }
});

// ---- the relay (D267) ----------------------------------------------------------------------------

const RELAY_SITE = { id: "svc_aaaaaaaaaaaa", name: "Tripo" };
const RELAY_PROGRAM = { id: "prg_aaaaaaaaaaaa", name: "Blender", tools: [{ name: "get_scene_info", app: "mcp__hermesona__p_blender_get_scene_info", description: "Says what is in the scene.", inputSchema: { type: "object" } }] };
function relayStandIn() {
  const opened = [];
  const relay = async (wanted) => {
    const one = { wanted, url: "http://127.0.0.1:1/mcp/abcdefghijklmnopqrstuvwx", header: "x-hermesona-relay", secret: "s3cret-for-this-answer", listed: wanted.names.map((name) => name.replace("mcp__hermesona__", "")), closed: 0, close: () => (one.closed += 1) };
    opened.push(one);
    return one;
  };
  return { relay, opened };
}

test("ChatGPT in a chat gets the website tabs and programs through the relay for that thread only, and the relay is let go when the answer ends", async () => {
  const where = folder("codex-relay");
  try {
    const work = join(where.dir, "chat-work");
    mkdirSync(work);
    const fake = fakeCodex({ onTurn: replyTurn(["ok"]) });
    const { relay, opened } = relayStandIn();
    const hooks = { permit: async () => ({ allow: true }), used: () => {}, relay };
    const adapter = createCodexChatAdapter({ room: join(where.dir, "room"), runtime: fake.runtime });
    const request = { requestId: "req_r", input: [{ role: "user", text: "Look at the scene" }], work: { role: "chat", folder: work, tools: { web: true, files: true, commands: true, pictures: false }, sites: [RELAY_SITE], programs: [RELAY_PROGRAM] } };
    const events = await collect(adapter.send(request, { signal: new AbortController().signal, work: hooks }));
    assert.equal(events.at(-1).type, "completed", JSON.stringify(events.at(-1)));
    assert.equal(opened.length, 1);
    assert.deepEqual(opened[0].wanted.names, ["mcp__hermesona__site_read", "mcp__hermesona__site_press", "mcp__hermesona__site_search", "mcp__hermesona__p_blender_get_scene_info"], "ChatGPT runs its commands itself, so it is not given run_command");
    assert.equal(opened[0].wanted.folder, work);
    const started = fake.calls.find((call) => call.method === "thread/start").params;
    assert.equal(started.config["mcp_servers.hermesona.url"], opened[0].url);
    assert.deepEqual(started.config["mcp_servers.hermesona.http_headers"], { "x-hermesona-relay": "s3cret-for-this-answer" });
    assert.equal(started.config["mcp_servers.hermesona.default_tools_approval_mode"], "approve", "the relay asks the app's rules, and the person where they say so");
    assert.equal(started.config["features.shell_tool"], true);
    assert.match(started.baseInstructions, /use the website tab “Tripo”; the tools of the program “Blender”/);
    assert.equal(opened[0].closed, 1, "let go when the answer ends");
    // With no relay in the app, nothing of it is said or given.
    const fake2 = fakeCodex({ onTurn: replyTurn(["ok"]) });
    const adapter2 = createCodexChatAdapter({ room: join(where.dir, "room"), runtime: fake2.runtime });
    await collect(adapter2.send({ ...request, requestId: "req_r2" }, { signal: new AbortController().signal, work: { permit: async () => ({ allow: true }), used: () => {} } }));
    const plain = fake2.calls.find((call) => call.method === "thread/start").params;
    assert.equal(Object.keys(plain.config).some((key) => key.startsWith("mcp_servers")), false);
    assert.doesNotMatch(plain.baseInstructions, /Tripo|Blender/);
    await adapter.close();
    await adapter2.close();
  } finally {
    where.remove();
  }
});

test("ChatGPT in a project's copy: its own shell with the network where the project is free; where it asks, a shell that only reads, its changes asked of the app and its commands through run_command", async () => {
  const where = folder("codex-project");
  try {
    const copy = join(where.dir, "copy");
    mkdirSync(copy);
    const project = { name: "Calc", freedom: "free", internet: true, bring: "lead", check: true, protected: ["CLAUDE.md"] };
    const run = async (id, change, thread, onTurn = replyTurn(["ok"]), permit = async () => ({ allow: true })) => {
      const fake = fakeCodex({ thread, onTurn });
      const { relay, opened } = relayStandIn();
      const adapter = createCodexChatAdapter({ room: join(where.dir, "room"), runtime: fake.runtime, commandTemp: join(where.dir, "temp") });
      const request = { requestId: id, input: [{ role: "user", text: "Do it" }], work: { role: "member", folder: copy, tools: { web: true, files: true, commands: true }, project: { ...project, ...change } } };
      const events = await collect(adapter.send(request, { signal: new AbortController().signal, work: { permit, used: () => {}, relay } }));
      await adapter.close();
      return { events, opened, fake, started: fake.calls.find((call) => call.method === "thread/start").params };
    };
    const net = (networkAccess) => ({ sandbox: { type: "workspaceWrite", networkAccess, excludeTmpdirEnvVar: true, excludeSlashTmp: true, writableRoots: [] } });
    const free = await run("req_p1", {}, net(true));
    assert.equal(free.events.at(-1).type, "completed", JSON.stringify(free.events.at(-1)));
    assert.equal(free.started.config.default_permissions, "hermesona-project");
    assert.equal(free.started.config["shell_environment_policy.set"].TEMP, join(where.dir, "temp"));
    assert.equal(free.opened.length, 0, "its commands are its own");
    assert.equal(free.started.sandbox, undefined, "a thread's sandbox would override the profile");
    const offline = await run("req_p2", { internet: false }, net(false));
    assert.deepEqual([offline.events.at(-1).type, offline.started.config.default_permissions], ["completed", "hermesona-pilot"]);
    const wrong = await run("req_p3", { internet: false }, net(true));
    assert.equal(wrong.events.at(-1).type, "failed", "a network that was not asked for stops it");

    // Where the person is asked, with a change Codex patches and asks about.
    const asks = [];
    const patch = ({ notify, askServer }) => {
      notify("item/started", { threadId: "thr-1", turnId: "turn-1", item: { type: "fileChange", id: "f1", changes: [{ path: "a.js", kind: { type: "add" }, diff: "one line" }] } });
      askServer(7, "item/fileChange/requestApproval", { threadId: "thr-1", turnId: "turn-1", itemId: "f1" });
      setTimeout(() => replyTurn(["ok"])({ notify }), 30);
    };
    const asking = await run("req_p4", { freedom: "ask" }, { sandbox: { type: "readOnly", networkAccess: false } }, patch, async (question) => (asks.push(question), { allow: true }));
    assert.equal(asking.events.at(-1).type, "completed", JSON.stringify(asking.events.at(-1)));
    assert.equal(asking.started.config.default_permissions, "hermesona-project-read");
    assert.deepEqual(asking.opened[0].wanted.names, ["mcp__hermesona__run_command"]);
    assert.deepEqual(asking.opened[0].wanted.room, { internet: true, minutes: 30 });
    assert.match(asking.started.baseInstructions, /can only read this copy/);
    assert.equal(asks.length, 1);
    assert.deepEqual([asks[0].kind, asks[0].paths.length], ["write", 1]);
    assert.match(asks[0].detail, /^New file: a\.js\none line$/);
  } finally {
    where.remove();
  }
});

test("Gemini in a chat gets the relay in its session with run_command; its own command tool is refused, the relay's tools and their descriptions are allowed, another server's is not", async () => {
  const where = folder("agy-relay");
  try {
    const work = join(where.dir, "chat-work");
    mkdirSync(work);
    // Where geminiWith puts this adapter's own folder.
    const describe = join(where.dir, `gemini-${geminis.length}`, "antigravity-cli", "mcp", "hermesona");
    mkdirSync(describe, { recursive: true });
    writeFileSync(join(describe, "run_command.json"), "{}");
    // The folder Antigravity makes when "hermesona" is taken (seen live, D268).
    const taken = join(describe, "..", "hermesona_503a89f8");
    mkdirSync(taken, { recursive: true });
    writeFileSync(join(taken, "run_command.json"), "{}");
    const { adapter, received } = geminiWith(where, {
      toolAsks: [
        { kind: "read", path: join(describe, "run_command.json") },
        { kind: "read", path: join(taken, "run_command.json") },
        { kind: "read", path: join(describe, "..", "elsewhere", "x.json") },
        { name: "call_mcp_tool", kind: "execute", title: "MCP Tool run_command", raw: { ServerName: "hermesona_503a89f8", ToolName: "run_command", Arguments: { command: "dir" } } },
        { name: "call_mcp_tool", kind: "execute", title: "MCP Tool run_command", raw: { ServerName: "hermesona", ToolName: "run_command", Arguments: { command: "dir" } } },
        { name: "call_mcp_tool", kind: "execute", title: "MCP Tool other", raw: { ServerName: "elsewhere", ToolName: "run_command", Arguments: {} } },
        { name: "run_command", kind: "execute", title: "dir", raw: { CommandLine: "dir" } },
      ],
      chunks: ["done"],
    });
    const { relay, opened } = relayStandIn();
    const asked = [];
    const used = [];
    const hooks = { permit: async (question) => (asked.push(question), { allow: true }), used: (said) => used.push(said), command: async () => ({ ok: true, text: "" }), relay };
    const events = await collect(adapter.send({ requestId: "req_g", input: [{ role: "user", text: "Run dir" }], work: { role: "chat", folder: work, tools: { web: true, files: true, commands: true, pictures: false }, sites: [], programs: [RELAY_PROGRAM] } }, { signal: new AbortController().signal, work: hooks }));
    assert.equal(events.at(-1).type, "completed", JSON.stringify(events.at(-1)));
    assert.equal(events.filter((event) => event.type === "content").map((event) => event.text).join(""), "read:allow; read:allow; read:deny; execute:allow; execute:allow; execute:deny; execute:deny. done");
    assert.deepEqual(opened[0].wanted.names, ["mcp__hermesona__run_command", "mcp__hermesona__p_blender_get_scene_info"]);
    assert.deepEqual(asked, [], "the relay's own checks are made when a tool is called, not here");
    const session = received().filter((entry) => entry.method === "session/new").at(-1).params;
    assert.deepEqual(session.mcpServers, [{ type: "http", name: "hermesona", url: opened[0].url, headers: [{ name: "x-hermesona-relay", value: "s3cret-for-this-answer" }] }]);
    assert.match(session._meta.antigravity.systemPrompt.append, /run commands \(the app runs them/);
    assert.deepEqual(used.map((said) => said.kind), ["refused", "refused", "refused"], "the relay's tools and descriptions are not counted here; the refusals are said");
    assert.match(used[0].label, /own folder of tools/, "another file in that folder is refused by the app, never put to the person");
    assert.match(used[2].label, /Antigravity’s own command tool/);
    assert.equal(opened[0].closed, 1);
  } finally {
    await closeGeminis();
    where.remove();
  }
});

test("ChatGPT: a commentary message before the answer, which Codex leaves out of its list at the end, is not a reply that differs; a message that lost text still is", async () => {
  const where = folder("codex-commentary");
  try {
    const fake = fakeCodex({
      onTurn: ({ notify }) => {
        notify("item/agentMessage/delta", { threadId: "thr-1", turnId: "turn-1", itemId: "c1", delta: "I'll call the tools." });
        notify("item/agentMessage/delta", { threadId: "thr-1", turnId: "turn-1", itemId: "f1", delta: "Sum: 5" });
        notify("turn/completed", { threadId: "thr-1", turn: { id: "turn-1", status: "completed", items: [{ type: "agentMessage", id: "f1", text: "Sum: 5" }] } });
      },
    });
    const adapter = createCodexChatAdapter({ room: join(where.dir, "room"), runtime: fake.runtime });
    const events = await collect(adapter.send({ requestId: "req_c", input: [{ role: "user", text: "Add" }] }, { signal: new AbortController().signal }));
    assert.equal(events.at(-1).type, "completed", JSON.stringify(events.at(-1)));
    assert.equal(events.filter((event) => event.type === "content").map((event) => event.text).join(""), "I'll call the tools.\n\nSum: 5");
    const lost = fakeCodex({
      onTurn: ({ notify }) => {
        notify("item/agentMessage/delta", { threadId: "thr-1", turnId: "turn-1", itemId: "f1", delta: "Sum: " });
        notify("turn/completed", { threadId: "thr-1", turn: { id: "turn-1", status: "completed", items: [{ type: "agentMessage", id: "f1", text: "Total: 5" }] } });
      },
    });
    const adapter2 = createCodexChatAdapter({ room: join(where.dir, "room"), runtime: lost.runtime });
    const events2 = await collect(adapter2.send({ requestId: "req_c2", input: [{ role: "user", text: "Add" }] }, { signal: new AbortController().signal }));
    assert.equal(events2.at(-1).code, "reply_differs");
    await adapter.close();
    await adapter2.close();
  } finally {
    where.remove();
  }
});

test("Gemini reading a long tool answer Antigravity kept in its own session folder is not said as looking at a picture", async () => {
  const where = folder("agy-steps");
  try {
    const work = join(where.dir, "chat-work");
    mkdirSync(work);
    const brain = join(where.dir, `gemini-${geminis.length}`, "antigravity-cli", "brain", "ses-1");
    mkdirSync(join(brain, ".system_generated", "steps", "8"), { recursive: true });
    writeFileSync(join(brain, ".system_generated", "steps", "8", "output.txt"), "a long page");
    writeFileSync(join(brain, "made.png"), "x");
    const { adapter } = geminiWith(where, { toolAsks: [{ kind: "read", path: join(brain, ".system_generated", "steps", "8", "output.txt") }, { kind: "read", path: join(brain, "made.png") }], chunks: ["done"] });
    const used = [];
    const hooks = { permit: async () => ({ allow: false }), used: (said) => used.push(said) };
    const events = await collect(adapter.send({ requestId: "req_b", input: [{ role: "user", text: "x" }], work: { role: "chat", folder: work, tools: { web: true, files: true, commands: false, pictures: false }, sites: [], programs: [] } }, { signal: new AbortController().signal, work: hooks }));
    assert.equal(events.at(-1).type, "completed", JSON.stringify(events.at(-1)));
    assert.deepEqual(used.map((said) => said.label), ["Looked at the picture it made"]);
  } finally {
    await closeGeminis();
    where.remove();
  }
});

test("Gemini writes its own notes in its own folder for the session without asking; a write anywhere else outside the run's folder still asks (D298)", async () => {
  const where = folder("agy-notes");
  try {
    const work = join(where.dir, "run-work");
    mkdirSync(work);
    const brain = join(where.dir, `gemini-${geminis.length}`, "antigravity-cli", "brain", "ses-1");
    mkdirSync(join(brain, "scratch"), { recursive: true });
    const { adapter } = geminiWith(where, { toolAsks: [{ kind: "edit", path: join(brain, "scratch", "baseline-hashes.txt") }, { kind: "edit", path: join(brain, "..", "ses-2", "notes.txt") }, { kind: "edit", path: join(where.dir, "outside.txt") }], chunks: ["done"] });
    const asked = [];
    const used = [];
    const hooks = { permit: async (question) => (asked.push(question), { allow: false, why: "No." }), used: (said) => used.push(said) };
    const events = await collect(adapter.send({ requestId: "req_n", input: [{ role: "user", text: "Step" }], work: { role: "member", folder: work, tools: { web: true, files: true, commands: false } } }, { signal: new AbortController().signal, work: hooks }));
    assert.equal(events.at(-1).type, "completed", JSON.stringify(events.at(-1)));
    assert.equal(events.filter((event) => event.type === "content").map((event) => event.text).join(""), "edit:allow; edit:deny; edit:deny. done");
    assert.equal(asked.length, 2, "another session's folder and a file outside are asked; its own notes are not");
    assert.deepEqual(used.filter((said) => said.kind !== "refused"), [], "its own notes are its own business, not a line of the run");
  } finally {
    await closeGeminis();
    where.remove();
  }
});
