// How each AI is paid for (H8, D331, D345): the person's plan, or an API key
// of theirs with a cap a day and a month. One or the other, changed only by
// the person; the key given only to the AI's own program; what is spent
// counted against the caps, and nothing sent once one is reached.
//
// Every program here is a stand-in and every key is made up. Nothing leaves
// this computer, nothing is charged, and the real environment is never read.

import assert from "node:assert/strict";
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { createClaudeAdapter } from "../src/claude/adapter.ts";
import { claudeArguments, claudeEnvironment } from "../src/claude/program.ts";
import { hearSpent } from "../src/claude/protocol.ts";
import { createCodexChatAdapter, failureOfCodexKey } from "../src/codex/chat.ts";
import { startServer } from "../src/codex/process.mjs";
import { KEY_VARIABLE, checkEffectiveConfig, codexSettings } from "../src/codex/settings.mjs";
import { createGeminiAdapter, errorInReply } from "../src/gemini/adapter.ts";
import { costOf, runningCost } from "../src/payment/prices.mjs";
import { createRunEngine } from "../src/runs/engine.mjs";
import { eventually } from "./support/codex.mjs";
import { PACKAGE_DIR, withWorkspace } from "./support/helpers.mjs";
import { hostFor, scriptedAdapter, ticks } from "./support/scripted-adapter.mjs";

const FAKE_CLAUDE = join(PACKAGE_DIR, "test", "support", "fake-claude.mjs");
const FAKE_AGY = join(PACKAGE_DIR, "test", "support", "fake-agy.mjs");
const fast = { flushMs: 0, checkpointMs: 0 };
const KEY = "sk-ant-made-up-0123456789abcdef";

// The system's protection, stood in for: what it seals does not hold the key as written.
const protect = {
  available: () => true,
  seal: (text) => Buffer.from(`sealed:${Buffer.from(text, "utf8").toString("base64").split("").reverse().join("")}`),
  open: (bytes) => Buffer.from(String(bytes).slice("sealed:".length).split("").reverse().join(""), "base64").toString("utf8"),
};
const servicesIn = (dir, env = {}, more = {}) => ({ dir: join(dir, "services"), protect, envKey: (name) => env[name], fetch: () => Promise.reject(new Error("no network")), ...more });

// Every file under a folder, as text, to look for a key in.
function allText(dir) {
  let out = "";
  for (const entry of readdirSync(dir, { withFileTypes: true, recursive: true })) if (entry.isFile()) out += readFileSync(join(entry.parentPath, entry.name), "latin1");
  return out;
}

const made = [];
const inWorkspace = (label, body) =>
  withWorkspace(label, async (workspace) => {
    try {
      return await body(workspace);
    } finally {
      await Promise.allSettled(made.splice(0).map((adapter) => adapter.close()));
    }
  });

// Claude Code stood in for, on the plan or on the key it is given.
async function claude(workspace, { mode = "key", env = { ANTHROPIC_API_KEY: KEY }, more = {} } = {}) {
  const logFile = join(workspace.dir, "fake-claude.log");
  writeFileSync(logFile, "");
  const state = { mode };
  const adapter = createClaudeAdapter({ directory: join(workspace.dir, "claude-chat"), find: () => process.execPath, env: { ...process.env, ANTHROPIC_API_KEY: "sk-ant-the-computers-own" }, start: (given) => startServer({ ...given, args: [FAKE_CLAUDE, state.mode, logFile, ...given.args] }), helloMs: 15_000 });
  made.push(adapter);
  const { db, service } = workspace.open({ adapters: [adapter], requestLimits: fast, services: servicesIn(workspace.dir, env, more) });
  const { host } = hostFor(service);
  const { id: connectionId } = service.connectionFor({ adapterId: "claude-code" });
  assert.equal((await host.checkConnection({ id: connectionId })).ok, true);
  const conversationId = service.createConversation({ title: "With Claude" }).id;
  assert.equal(service.chatWith({ conversationId, connectionId }).ok, true);
  const starts = () => readFileSync(logFile, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line)).filter((line) => line.args);
  const say = async (body) => {
    const refused = await host.ready({ conversationId });
    if (refused) return { refused };
    const sent = host.send({ conversationId, body });
    if (!sent.requestId) return { refused: sent };
    await host.idle();
    return { row: db.get("SELECT * FROM requests WHERE id = ?", sent.requestId) };
  };
  const pay = () => service.payView().find((one) => one.adapterId === "claude-code");
  const put = async (result) => {
    if (result.ok && result.changed) await host.checkConnection({ id: result.connectionId });
    return result;
  };
  return { adapter, state, db, service, host, connectionId, conversationId, starts, say, pay, put };
}

// ---- the key, and changing over ----------------------------------------------------------
test("every AI starts on the plan; a key from this computer puts it on the key, given only to its own program, and back again the chat goes on as one", () =>
  inWorkspace("pay-switch", async (workspace) => {
    const t = await claude(workspace);
    assert.deepEqual([t.pay().by, t.pay().kept, t.pay().caps, t.pay().computerName], ["plan", false, { day: 5, month: 50 }, "ANTHROPIC_API_KEY"]);
    assert.equal((await t.say("On my plan")).row.status, "completed");
    assert.ok(!t.starts().some((start) => start.env.includes("ANTHROPIC_API_KEY")), "the computer's own key is never handed on by itself");
    assert.deepEqual(t.service.payWith({ adapterId: "claude-code", by: "key" }).code, "no_key", "not on a key before there is one");

    assert.equal((await t.put(t.service.useAiKey({ adapterId: "claude-code" }))).ok, true);
    assert.deepEqual([t.pay().by, t.pay().ready, t.pay().plan, t.pay().source], ["key", true, null, "computer"]);
    const before = t.starts().length;
    const { row } = await t.say("On my key");
    assert.equal(row.status, "completed");
    const start = t.starts().slice(before - 1).at(-1);
    assert.ok(start.env.includes("ANTHROPIC_API_KEY"));
    assert.ok(start.env.includes("CLAUDE_CODE_SUBPROCESS_ENV_SCRUB"));
    assert.ok(start.args.includes("--max-budget-usd"));
    // One chat: what was said on the plan went with it.
    assert.match(JSON.stringify(JSON.parse(row.input_json).messages), /"assistant"/);
    // What it cost, from Claude Code's own word, counted against the caps and shown.
    assert.deepEqual([t.pay().spent, t.pay().about], [{ day: 0.25, month: 0.25 }, false]);
    const reply = t.service.view().current.messages.at(-1).reply;
    assert.deepEqual([reply.onKey, reply.cost, reply.plan], [true, { usd: 0.25, about: false }, null]);
    const limits = t.service.view().ais.find((ai) => ai.adapterId === "claude-code").limits;
    assert.deepEqual(limits.windows.map((window) => [window.label, window.percent]), [["Your cap for today", 95], ["Your cap for this month", 100]]);
    assert.equal(limits.askable, false);

    // The key is nowhere the app writes, nor in what the page is given.
    assert.ok(!JSON.stringify(t.service.view()).includes(KEY));
    t.db.run("PRAGMA wal_checkpoint(TRUNCATE)");
    assert.ok(!allText(workspace.dir).includes(KEY));

    assert.equal((await t.put(t.service.payWith({ adapterId: "claude-code", by: "plan" }))).ok, true);
    assert.deepEqual([t.pay().by, t.pay().kept, t.pay().plan], ["plan", true, "Claude Max"]);
    assert.equal((await t.say("On my plan again")).row.status, "completed");
    assert.ok(!t.starts().at(-1).env.includes("ANTHROPIC_API_KEY"));
    assert.equal(t.pay().spent.day, 0.25, "an answer on the plan costs nothing");
  }));

test("a key is refused where there is none, and a pasted one is taken alone; forgetting it leaves the AI not ready and nothing is sent", () =>
  inWorkspace("pay-forget", async (workspace) => {
    const t = await claude(workspace, { env: {} });
    assert.equal(t.service.useAiKey({ adapterId: "claude-code" }).code, "no_key");
    assert.throws(() => t.service.useAiKey({ adapterId: "claude-code", key: "two words" }), /Paste the key alone/);
    assert.equal(t.pay().by, "plan");
    assert.equal((await t.put(t.service.useAiKey({ adapterId: "claude-code", key: `  ${KEY} ` }))).ok, true);
    assert.deepEqual([t.pay().by, t.pay().source], ["key", "pasted"]);
    const done = t.service.forgetAiKey({ adapterId: "claude-code" });
    assert.deepEqual([done.changed, done.onKey], [true, true]);
    assert.equal((await t.host.checkConnection({ id: t.connectionId })).ok, false);
    assert.equal(t.pay().ready, false);
    assert.match(t.pay().why, /There is no API key for Claude yet/);
    const starts = t.starts().length;
    assert.ok((await t.say("Hello?")).refused);
    assert.equal(t.starts().length, starts, "nothing was started");
  }));

test("an AI is not changed over while it answers, a further Claude account takes no key, and a try of an upgrade uses none", () =>
  inWorkspace("pay-guards", async (workspace) => {
    const t = await claude(workspace, { mode: "slow" });
    const sent = t.host.send({ conversationId: t.conversationId, body: "Think" });
    await eventually(() => t.db.get("SELECT received_chars AS n FROM requests WHERE id = ?", sent.requestId).n > 0, 10_000);
    assert.throws(() => t.service.useAiKey({ adapterId: "claude-code" }), /still answering/);
    await t.host.cancel({ requestId: sent.requestId });
    await t.host.idle();
    assert.deepEqual(t.adapter.forAccount(join(workspace.dir, "work")).routes, ["subscription"]);
    await t.adapter.close();
  }).then(() =>
    inWorkspace("pay-trial", async (workspace) => {
      const t = await claude(workspace, { more: { trial: true } });
      assert.equal(t.service.useAiKey({ adapterId: "claude-code" }).code, "trial");
      assert.equal(t.pay().by, "plan");
    }),
  ));

// ---- the caps ------------------------------------------------------------------------------
test("once a cap is reached nothing is sent, in words that say which; raised, the next message goes", () =>
  inWorkspace("pay-cap", async (workspace) => {
    const t = await claude(workspace);
    await t.put(t.service.useAiKey({ adapterId: "claude-code" }));
    t.service.setAiCaps({ adapterId: "claude-code", day: 0.3, month: 50 });
    assert.equal((await t.say("One")).row.status, "completed");
    assert.equal((await t.say("Two")).row.status, "completed", "an answer may go a little past the cap");
    const starts = t.starts().length;
    const { refused } = await t.say("Three");
    assert.equal(refused.code, "spend_cap");
    assert.match(refused.message, /Claude.* reached its cap of \$0\.30 for today on your API key, which starts again at .* You can raise it in Settings, Accounts & services\. Nothing was sent\./);
    assert.equal(t.starts().length, starts);
    assert.throws(() => t.service.setAiCaps({ adapterId: "claude-code", day: -1, month: 5 }), /an amount in dollars/);
    t.service.setAiCaps({ adapterId: "claude-code", day: 2, month: 0.4 });
    assert.match((await t.say("Four")).refused.message, /its cap of \$0\.40 for this month/);
    t.service.setAiCaps({ adapterId: "claude-code", day: 2, month: 50 });
    assert.equal((await t.say("Five")).row.status, "completed");
    assert.equal(t.service.view().current.usage.lines.find((line) => line.label === "API billing").value, "$0.75 in this chat");
  }));

test("an answer that goes past what is left is stopped by the app, its cost kept, and said as the person's cap", () =>
  inWorkspace("pay-stop", async (workspace) => {
    const t = await claude(workspace, { mode: "key_costly" });
    await t.put(t.service.useAiKey({ adapterId: "claude-code" }));
    const { row } = await t.say("Use a lot");
    assert.deepEqual([row.status, row.reason, row.error_code], ["interrupted", "spend_cap", "spend_cap"]);
    assert.ok(t.pay().spent.day >= 5, `spent ${t.pay().spent.day}`);
    assert.equal((await t.say("More")).refused.code, "spend_cap");
  }));

test("a key the provider does not accept is said in the app's own words, with nothing of the key, and costs nothing", () =>
  inWorkspace("pay-refused", async (workspace) => {
    const t = await claude(workspace, { mode: "key_refused" });
    await t.put(t.service.useAiKey({ adapterId: "claude-code" }));
    const { row } = await t.say("Hello");
    assert.deepEqual([row.status, row.error_code], ["failed", "key_refused"]);
    assert.ok(!JSON.stringify(row).includes("cdef"));
    assert.deepEqual(t.pay().spent, { day: 0, month: 0 });
  }));

for (const order of ["while it waits", "before they press Wait", "by going back to the plan before they press Wait"]) test(`a run waiting for an AI at its cap goes on when the person raises it ${order}`, () =>
  withWorkspace("pay-run", async (workspace) => {
    const AIS = [["claude-code", "Claude", "Anthropic"], ["codex-chat", "ChatGPT", "OpenAI"]];
    const scripted = {};
    for (const [id, label, provider] of AIS) {
      const one = scriptedAdapter({ id, label: `${label} stand-in`, providers: [provider.toLowerCase()], routes: ["subscription", "api_key"], describes: { label, provider, route: "subscription" } });
      one.adapter.forKey = () => one.adapter;
      scripted[label] = one;
    }
    const { db, service } = workspace.open({ adapters: Object.values(scripted).map((one) => one.adapter), requestLimits: { ...fast }, services: servicesIn(workspace.dir, { ANTHROPIC_API_KEY: KEY }) });
    const { host } = hostFor(service);
    for (const [adapterId] of AIS) await host.checkConnection({ id: service.connectionFor({ adapterId }).id });
    const put = service.useAiKey({ adapterId: "claude-code" });
    await host.checkConnection({ id: put.connectionId });
    service.setAiCaps({ adapterId: "claude-code", day: 1, month: 50 });
    const projectId = service.createProject({ name: "Trail log" }).id;
    const conversationId = service.createConversation({ projectId, title: "Goal" }).id;
    service.changeLeadPolicy({ change: { length: 480 } });
    const runs = createRunEngine({ db, records: service.records, book: service.requests, host, policyOf: () => service.leadPolicy(), root: join(workspace.dir, "runs"), forbidden: [], instance: host.instance });
    service.useRuns(runs);
    const view = () => service.view().current.runs.at(-1);
    await runs.submit({ conversationId, body: "Build it." });
    const claudeAt = scripted.Claude;
    await eventually(() => claudeAt.calls.sent.length === 1, 5_000);
    claudeAt.acknowledge();
    claudeAt.content(`\`\`\`json\n${JSON.stringify({ goal: "g", done_when: "d", steps: [{ to: "ChatGPT", task: "The chart" }] })}\n\`\`\``);
    // Its plan cost all there is for the day.
    claudeAt.say({ type: "usage", tokens: { input: 10, output: 10 }, cost: { usd: 1.2, certainty: "reported" } });
    claudeAt.complete();
    await eventually(() => scripted.ChatGPT.calls.sent.length === 1, 5_000);
    scripted.ChatGPT.acknowledge();
    scripted.ChatGPT.content("Chart done.");
    scripted.ChatGPT.complete();
    await eventually(() => view().asks.some((ask) => ask.kind === "lead"), 5_000, "the person was not asked");
    const ask = view().asks.find((one) => one.kind === "lead");
    assert.equal(ask.cap, true, "said as the person's cap, not a plan's limit");
    const raise = () => {
      service.setAiCaps({ adapterId: "claude-code", day: 10, month: 50 });
      runs.limitsChanged(put.connectionId);
    };
    if (order === "before they press Wait") raise();
    if (order.startsWith("by going back")) {
      service.payWith({ adapterId: "claude-code", by: "plan" });
      await host.checkConnection({ id: put.connectionId });
      runs.limitsChanged(put.connectionId);
    }
    assert.deepEqual(runs.answerLead({ askId: ask.id, choice: "wait" }), { ok: true });
    if (order === "while it waits") {
      await eventually(() => view().waits?.kind === "lead", 5_000);
      await ticks(10);
      assert.equal(claudeAt.calls.sent.length, 1, "nothing is sent while it waits");
      raise();
    }
    await eventually(() => claudeAt.calls.sent.length === 2, 5_000, "the run did not go on when the cap was raised");
    await runs.stop?.({ runId: view().id });
    runs.shutdown?.();
  }));

// ---- what an independent review found (21 December 2026) -------------------------------------
test("a kept key stays its own AI's: its connection cannot be described as another provider, and only the sheet puts an AI on a key or off it", () =>
  inWorkspace("pay-own", async (workspace) => {
    const t = await claude(workspace);
    await t.put(t.service.useAiKey({ adapterId: "claude-code" }));
    const now = () => t.db.get("SELECT label, provider, route FROM connections WHERE id = ?", t.connectionId);
    const { label, provider } = now();
    assert.throws(() => t.service.saveConnection({ id: t.connectionId, label, provider: "OpenAI", route: "api_key" }), /stays with its provider/);
    assert.throws(() => t.service.saveConnection({ id: t.connectionId, label, provider, route: "subscription" }), /Plans and API keys/);
    await t.put(t.service.payWith({ adapterId: "claude-code", by: "plan" }));
    assert.throws(() => t.service.saveConnection({ id: t.connectionId, label, provider, route: "api_key" }), /Plans and API keys/);
    assert.throws(() => t.service.saveConnection({ label: "Another", provider: "anthropic", route: "api_key" }), /Plans and API keys/);
    assert.equal(now().route, "subscription");
    t.service.saveConnection({ id: t.connectionId, label: "Renamed", provider, route: "subscription" });
    assert.equal(now().label, "Renamed", "its name is still the person's to change");
  }));

test("a connection only described as an API is not on a key: it is never picked in the plan's place, checked or not", () =>
  inWorkspace("pay-leftover", async (workspace) => {
    const t = await claude(workspace);
    const at = new Date().toISOString();
    t.db.run("INSERT INTO connections (id, label, provider, route, notes, origin, position, created_at, updated_at) VALUES ('con_leftover0000', 'An API', 'Anthropic', 'api_key', '', 'local', -1, ?, ?)", at, at);
    await t.host.checkConnection({ id: "con_leftover0000" }).catch(() => {});
    assert.equal(t.db.get("SELECT adapter FROM connections WHERE id = 'con_leftover0000'").adapter, null);
    assert.equal(t.service.connectionFor({ adapterId: "claude-code" }).id, t.connectionId);
    assert.deepEqual([t.pay().by, t.pay().ready], ["plan", true]);
  }));

test("an AI removed and set up again keeps its caps and what it spent", () =>
  inWorkspace("pay-again", async (workspace) => {
    const t = await claude(workspace);
    await t.put(t.service.useAiKey({ adapterId: "claude-code" }));
    t.service.setAiCaps({ adapterId: "claude-code", day: 1, month: 2 });
    await t.say("One");
    t.service.removeConnection({ id: t.connectionId });
    assert.deepEqual([t.pay().caps, t.pay().spent, t.pay().kept], [{ day: 1, month: 2 }, { day: 0.25, month: 0.25 }, false]);
    await t.put(t.service.useAiKey({ adapterId: "claude-code" }));
    assert.deepEqual([t.pay().by, t.pay().caps, t.pay().spent.day], ["key", { day: 1, month: 2 }, 0.25]);
  }));

// One stand-in on a key, whose answers the test writes itself.
async function onKeyScripted(workspace, more = {}) {
  const one = scriptedAdapter({ id: "claude-code", label: "Claude stand-in", providers: ["anthropic"], routes: ["subscription", "api_key"], models: [{ model: "claude-opus-5-5" }], describes: { label: "Claude", provider: "Anthropic", route: "subscription" } });
  one.adapter.forKey = () => one.adapter;
  const { db, service } = workspace.open({ adapters: [one.adapter, ...(more.adapters ?? [])], requestLimits: fast, services: servicesIn(workspace.dir, { ANTHROPIC_API_KEY: KEY }) });
  const { host } = hostFor(service);
  await host.checkConnection({ id: service.connectionFor({ adapterId: "claude-code" }).id });
  const { connectionId } = service.useAiKey({ adapterId: "claude-code" });
  await host.checkConnection({ id: connectionId });
  const conversationId = service.createConversation({ title: "On a key" }).id;
  service.chatWith({ conversationId, connectionId });
  const spent = () => service.payView()[0].spent.day;
  const recorded = () => db.get("SELECT coalesce(sum(value), 0) AS usd FROM usage_observations WHERE kind = 'credits' AND unit = 'USD'").usd;
  return { one, db, service, host, connectionId, conversationId, spent, recorded };
}
const seen = (usd) => ({ type: "usage", tokens: { input: 1000, output: 10 }, cost: { usd, certainty: "estimated" } });

test("what a running answer has cost counts at once, and is not lost when the app closes or dies", async () => {
  for (const way of ["closes", "dies"])
    await inWorkspace(`pay-${way}`, async (workspace) => {
      const t = await onKeyScripted(workspace);
      const { requestId } = t.host.send({ conversationId: t.conversationId, body: "Work" });
      await ticks(6);
      t.one.acknowledge();
      t.one.say(seen(4.2));
      await ticks(6);
      assert.equal(t.spent(), 4.2, "counted while it runs");
      assert.equal(t.recorded(), 0);
      if (way === "closes") t.host.shutdown();
      else t.service.requests.recover("another-instance");
      assert.ok(Math.abs(t.recorded() - 4.2) < 0.001, `${way}: ${t.recorded()}`);
      assert.ok(Math.abs(t.spent() - 4.2) < 0.001, "and once");
      assert.ok(requestId);
    });
});

test("what an answer wrote after its program last counted is counted too: when it is stopped, and against the cap while it writes", () =>
  inWorkspace("pay-text", async (workspace) => {
    const t = await onKeyScripted(workspace);
    const first = t.host.send({ conversationId: t.conversationId, body: "Write" });
    await ticks(6);
    t.one.acknowledge();
    t.one.say(seen(0.01));
    t.one.content("x".repeat(100_000));
    await ticks(6);
    await t.host.cancel({ requestId: first.requestId });
    // 25,000 tokens at $20 a million.
    assert.ok(Math.abs(t.recorded() - 0.51) < 0.001, String(t.recorded()));
    t.service.setAiCaps({ adapterId: "claude-code", day: 0.6, month: 50 });
    const second = t.host.send({ conversationId: t.conversationId, body: "Write more" });
    await ticks(6);
    t.one.acknowledge();
    t.one.say(seen(0.01));
    t.one.content("y".repeat(40_000));
    await t.host.idle();
    assert.equal(t.db.get("SELECT error_code FROM requests WHERE id = ?", second.requestId).error_code, "spend_cap");
  }));

test("sorting memories: a key is not used because a plan is at its limit, and nothing is asked past the cap", () =>
  inWorkspace("pay-sort", async (workspace) => {
    const plan = scriptedAdapter({ id: "codex-chat", label: "ChatGPT stand-in", providers: ["openai"], routes: ["subscription"], models: [{ model: "gpt-6.3-astra" }], describes: { label: "ChatGPT", provider: "OpenAI", route: "subscription" } });
    const t = await onKeyScripted(workspace, { adapters: [plan.adapter] });
    const taker = () => t.service.noteTaker;
    const names = () => taker().candidates(null).map((entry) => entry.name);
    assert.deepEqual(names(), ["Claude"], "with no AI on a plan set up, the key's AI sorts");
    const other = t.service.connectionFor({ adapterId: "codex-chat" }).id;
    await t.host.checkConnection({ id: other });
    assert.deepEqual(names(), ["ChatGPT"]);
    t.service.requests.recordLimits(other, plan.adapter, [{ id: "five_hour", label: "5-hour limit", left: 0, resetsAt: Date.now() + 3_600_000 }]);
    assert.deepEqual(names(), [], "the plan is waited for");
    t.service.removeConnection({ id: other });
    const [claudeTaker] = taker().candidates(null);
    t.service.setAiCaps({ adapterId: "claude-code", day: 0, month: 0 });
    const calls = t.one.calls.sent.length;
    await assert.rejects(taker().ask(claudeTaker, "Sort"), /reached its cap/);
    assert.equal(t.one.calls.sent.length, calls, "nothing was asked");
  }));

test("a changed key's Codex and Antigravity never start again, and a check starts nothing while an earlier end is not confirmed", async () => {
  let starts = 0;
  const runtime = (ends) => ({ subscribe: () => () => {}, current: () => null, async stop() { return { ended: ends, why: "still there" }; }, async kill() { return { ended: true }; }, hold() {}, release() {}, async ensure() { throw new Error("started"); }, async check() { starts += 1; return { discovered: true, authenticated: true, reachable: true }; } });
  const adapter = createCodexChatAdapter({ room: join(PACKAGE_DIR, "node_modules"), runtime: runtime(true), keyRuntime: () => runtime(false) });
  const access = { id: "con_1", key: () => ({ reveal: () => KEY }), room: () => 5 };
  const old = adapter.forKey(access);
  assert.equal((await old.check()).reachable, true);
  await adapter.dropKey("con_1");
  assert.match((await old.check()).error, /your key was changed|could not be seen to end/);
  assert.match((await adapter.forKey(access).check()).error, /could not be seen to end/);
  assert.equal(starts, 1);
  await adapter.close();
});

test("Claude's helpers are counted beside its own reply, and a key goes to Anthropic whatever address the person's settings name", () => {
  const spent = new Map();
  const now = new Map();
  const start = (id, model, parent = null) => ({ type: "stream_event", event: { type: "message_start", message: { id, model, usage: { input_tokens: 10, output_tokens: 1 } } }, parent_tool_use_id: parent });
  hearSpent(spent, start("main", "claude-opus-5-5"), now);
  hearSpent(spent, start("helper", "claude-haiku-5-5", "toolu_1"), now);
  hearSpent(spent, { type: "stream_event", event: { type: "message_delta", usage: { output_tokens: 50_000 } }, parent_tool_use_id: null }, now);
  assert.deepEqual([spent.get("main").output, spent.get("helper").output], [50_000, 1]);
  const own = { ask: [], deny: [], plugins: {}, servers: [] };
  const settings = (budget) => {
    const args = claudeArguments({ tools: ["Read"], own, budget });
    return JSON.parse(args[args.indexOf("--settings") + 1]);
  };
  assert.equal(settings(2).env.ANTHROPIC_BASE_URL, "https://api.anthropic.com");
  assert.equal(settings(null).env, undefined, "on a plan the settings are as they were");
});

// ---- what the second review found -----------------------------------------------------------
test("a sorter chosen on the key is asked nothing once the person went back to the plan, and the key is not given out", () =>
  inWorkspace("pay-sorter-plan", async (workspace) => {
    const t = await claude(workspace);
    await t.put(t.service.useAiKey({ adapterId: "claude-code" }));
    const [sorter] = t.service.noteTaker.candidates(null);
    await t.put(t.service.payWith({ adapterId: "claude-code", by: "plan" }));
    const starts = t.starts().length;
    await assert.rejects(t.service.noteTaker.ask(sorter, "Sort"), /how it is paid for was changed/);
    assert.match((await sorter.adapter.check()).error, /key was changed/i, "the key's own Claude starts nothing any more");
    assert.equal(t.starts().length, starts, "nothing was started");
    assert.equal(t.pay().spent.day, 0);
  }));

test("a key given again after it was forgotten is a change: the AI is checked and ready", () =>
  inWorkspace("pay-forget-again", async (workspace) => {
    const t = await claude(workspace);
    await t.put(t.service.useAiKey({ adapterId: "claude-code", key: KEY }));
    await t.put(t.service.forgetAiKey({ adapterId: "claude-code" }));
    assert.equal(t.pay().ready, false);
    const again = t.service.useAiKey({ adapterId: "claude-code", key: KEY });
    assert.equal(again.changed, true);
    await t.put(again);
    assert.deepEqual([t.pay().ready, t.pay().why], [true, null]);
  }));

test("a check that ends after the AI was put on something else says nothing about it", () =>
  inWorkspace("pay-late-check", async (workspace) => {
    const t = await onKeyScripted(workspace);
    const plan = t.one.adapter;
    let end;
    const slow = { ...plan, check: () => new Promise((done) => (end = done)) };
    plan.forKey = () => slow;
    const late = t.host.checkConnection({ id: t.connectionId });
    await ticks(4);
    t.service.payWith({ adapterId: "claude-code", by: "plan" });
    await t.host.checkConnection({ id: t.connectionId });
    end({ discovered: true, authenticated: false, reachable: false, error: "The key was not accepted." });
    assert.equal((await late).code, "changed");
    assert.deepEqual([t.service.payView()[0].by, t.service.payView()[0].ready, t.service.payView()[0].why], ["plan", true, null]);
  }));

test("a line that repeats an earlier count, or a new call's first one, does not make the text before it free", () =>
  inWorkspace("pay-repeat", async (workspace) => {
    const spent = new Map();
    const now = new Map();
    const usage = { input_tokens: 10, output_tokens: 1 };
    assert.equal(hearSpent(spent, { type: "stream_event", event: { type: "message_start", message: { id: "m", model: "claude-opus-5-5", usage } } }, now), true);
    assert.equal(hearSpent(spent, { type: "assistant", message: { id: "m", model: "claude-opus-5-5", usage } }, now), false);
    const t = await onKeyScripted(workspace);
    const { requestId } = t.host.send({ conversationId: t.conversationId, body: "Write" });
    await ticks(6);
    t.one.acknowledge();
    t.one.say(seen(0.01));
    t.one.content("x".repeat(100_000));
    t.one.say({ type: "usage", tokens: { input: 1100, output: 12 }, cost: { usd: 0.02, certainty: "estimated" } });
    await ticks(6);
    await t.host.cancel({ requestId });
    assert.ok(Math.abs(t.recorded() - 0.52) < 0.001, String(t.recorded()));
  }));

test("an AI writing notes on the key is not changed over until it has finished", () =>
  inWorkspace("pay-notes-busy", async (workspace) => {
    const t = await onKeyScripted(workspace);
    const [taker] = t.service.noteTaker.candidates(null);
    const asked = t.service.noteTaker.ask(taker, "Note").catch(() => null);
    await ticks(6);
    assert.throws(() => t.service.payWith({ adapterId: "claude-code", by: "plan" }), /writing your notes/);
    t.one.acknowledge();
    t.one.complete();
    await asked;
    assert.equal(t.service.payWith({ adapterId: "claude-code", by: "plan" }).changed, true);
  }));

// ---- the programs ----------------------------------------------------------------------------
test("Claude Code gets the key only in that start's environment, and its own tools' commands are kept from it", () => {
  const env = claudeEnvironment({ Path: "C:\\bin", ANTHROPIC_API_KEY: "the-computers", OPENAI_API_KEY: "x" }, { key: KEY });
  assert.equal(env.ANTHROPIC_API_KEY, KEY);
  assert.equal(env.CLAUDE_CODE_SUBPROCESS_ENV_SCRUB, "1");
  assert.equal(env.OPENAI_API_KEY, undefined);
  assert.equal(claudeEnvironment({ ANTHROPIC_API_KEY: "the-computers" }).ANTHROPIC_API_KEY, undefined);
});

test("Codex on a key: its settings name OpenAI's own address and the key's variable, never the key, and hide it from commands; a plan's settings are as they were", () => {
  const settings = codexSettings({ codexHome: "C:\\h", commandTemp: "C:\\t", chat: true, key: true });
  assert.match(settings.text, /base_url = "https:\/\/api\.openai\.com\/v1"/);
  assert.ok(settings.text.includes(`env_key = "${KEY_VARIABLE}"`));
  assert.ok(settings.text.includes("*KEY*"));
  assert.doesNotMatch(settings.text, /forced_login_method/);
  assert.match(codexSettings({ codexHome: "C:\\h", commandTemp: "C:\\t", chat: true }).text, /forced_login_method = "chatgpt"/);
  // A Codex that reports another address or shows the key to commands is not used.
  const problems = checkEffectiveConfig({ config: { model_provider: "openai-key", model_providers: { "openai-key": { base_url: "https://elsewhere.invalid", env_key: KEY_VARIABLE, requires_openai_auth: false } } } }, settings);
  assert.ok(problems.some((problem) => problem.includes("base_url")));
  assert.ok(problems.some((problem) => problem.includes("could see")));
  const refused = failureOfCodexKey({ codexErrorInfo: { httpConnectionFailed: { httpStatusCode: 401 } }, message: "Incorrect API key provided: sk-made**********cdef" });
  assert.equal(refused.code, "key_refused");
  assert.ok(!refused.message.includes("cdef"));
});

test("ChatGPT on a key is a Codex of its own, one for the connection, with no plan's limits to ask", async () => {
  const runtimes = [];
  const runtime = () => ({ subscribe: () => () => {}, current: () => null, async stop() { return { ended: true }; }, async kill() { return { ended: true }; }, hold() {}, release() {}, async check() { return { discovered: true, authenticated: true, reachable: true }; } });
  const adapter = createCodexChatAdapter({ room: join(PACKAGE_DIR, "never"), runtime: runtime(), keyRuntime: (access) => (runtimes.push(access.id), runtime()) });
  assert.deepEqual(adapter.routes, ["subscription", "api_key"]);
  const access = { id: "con_1", key: () => null, room: () => 5 };
  const keyed = adapter.forKey(access);
  assert.equal(adapter.forKey(access), keyed);
  assert.deepEqual([keyed.routes, keyed.limits, runtimes], [["api_key"], undefined, ["con_1"]]);
  assert.match((await keyed.check()).error, /There is no API key for ChatGPT yet/);
  await adapter.dropKey("con_1");
  assert.notEqual(adapter.forKey(access), keyed, "a changed key is a new Codex");
  await adapter.close();
});

const agy = (workspace, scenario, access = null) => {
  const plan = join(workspace.dir, "agy", ".gemini");
  const keyDir = join(workspace.dir, "agy-key", ".gemini");
  for (const dir of [plan, keyDir]) {
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "scenario.json"), JSON.stringify(scenario));
  }
  const envs = [];
  const adapter = createGeminiAdapter({ geminiDir: plan, keyDir, room: join(workspace.dir, "room"), find: () => process.execPath, start: (options) => (envs.push(options.env), startServer({ ...options, args: [FAKE_AGY, ...options.args] })), startMs: 10_000, callMs: 10_000, interruptMs: 2_000 });
  made.push(adapter);
  return { adapter: access ? adapter.forKey(access) : adapter, envs, keyDir };
};
const collect = async (stream) => {
  const events = [];
  for await (const event of stream) events.push(event);
  return events;
};
const asked = { requestId: "req_1", input: [{ role: "user", text: "Hi" }] };

test("Gemini on a key: Antigravity's own folder for it, the key in its environment and not in its settings, the cost worked out from its tokens", () =>
  inWorkspace("pay-gemini", async (workspace) => {
    const { Secret } = await import("../src/auth/secret.mjs");
    const access = { id: "con_1", key: () => new Secret(KEY), room: () => 5 };
    const { adapter, envs, keyDir } = agy(workspace, { noTier: true, chunks: ["Hello"] }, access);
    const events = await collect(adapter.send(asked, { signal: new AbortController().signal }));
    assert.equal(events.at(-1).type, "completed", JSON.stringify(events.at(-1)));
    assert.equal(events.find((event) => event.type === "acknowledged").paidBy, "key");
    const usage = events.filter((event) => event.type === "usage").at(-1);
    assert.equal(usage.cost.certainty, "estimated");
    assert.ok(usage.cost.usd > 0);
    assert.equal(envs[0].GEMINI_API_KEY, KEY);
    assert.ok(!allText(keyDir).includes(KEY));
    // An Antigravity that names a plan instead of the key is not used.
    const other = agy(workspace, { chunks: ["Hello"] }, { ...access, id: "con_2" });
    assert.equal((await collect(other.adapter.send(asked, { signal: new AbortController().signal }))).at(-1).code, "key_not_used");
  }));

test("a failed request Antigravity writes into the reply is a failure, not an answer, on a plan too", () =>
  inWorkspace("pay-agy-error", async (workspace) => {
    const error = "\n\u26a0 agent executor error: failed to generate content: Error 503, Message: The model is overloaded, Status: UNAVAILABLE, Details: []";
    const { adapter } = agy(workspace, { chunks: [error] });
    const events = await collect(adapter.send(asked, { signal: new AbortController().signal }));
    assert.equal(events.at(-1).type, "failed", JSON.stringify(events));
    assert.ok(!events.some((event) => event.type === "content"));
    // Words of a reply that only mention it are the reply's.
    assert.equal(errorInReply("It said: agent executor error: x"), null);
    assert.match(errorInReply(error), /^failed to generate content/);
  }));

test("a running cost only grows, a cheaper cached read is counted as one, and a model with no listed price is not free", () => {
  const cost = runningCost("openai", "gpt-6.3-astra");
  const first = cost.upTo({ input: 100_000, output: 1_000, cached: 0 });
  assert.ok(first > 0);
  assert.ok(cost.upTo({ input: 100_000, output: 1_000, cached: 0 }) === first);
  assert.ok(cost.upTo({ input: 200_000, output: 2_000, cached: 0 }) > first);
  assert.ok(costOf("anthropic", "claude-opus-5-5", { input: 1000, output: 0, cached: 1000 }) < costOf("anthropic", "claude-opus-5-5", { input: 1000, output: 0, cached: 0 }));
  assert.ok(costOf("google", "a-model-not-in-the-list", { input: 1000, output: 1000, cached: 0 }) > 0);
});
