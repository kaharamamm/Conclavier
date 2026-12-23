// Claude through the person's own Claude Code (src/claude/), against a
// stand-in for Claude Code (support/fake-claude.mjs) started by Node as a
// real program. Nothing here reaches Anthropic or the installed Claude Code.

import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createClaudeAdapter } from "../src/claude/adapter.ts";
import { claudeArguments, claudeEnvironment, findClaude, isNewEnough } from "../src/claude/program.ts";
import { conversationMessage, failureOf, hear, notListed, readHello, refusalOf, systemPromptFor } from "../src/claude/protocol.ts";
import { startServer } from "../src/codex/process.mjs";
import { eventually } from "./support/codex.mjs";
import { PACKAGE_DIR, withWorkspace } from "./support/helpers.mjs";
import { hostFor } from "./support/scripted-adapter.mjs";

const FAKE = join(PACKAGE_DIR, "test", "support", "fake-claude.mjs");
const fast = { flushMs: 0, checkpointMs: 0 };

// Every adapter a test made ends what it started, whether the test passed or
// not, before its folder is removed.
const made = [];
const inWorkspace = (label, body) =>
  withWorkspace(label, async (workspace) => {
    try {
      return await body(workspace);
    } finally {
      await Promise.allSettled(made.splice(0).map((adapter) => adapter.close()));
    }
  });

// The adapter, starting the stand-in in place of Claude Code. `mode` may be
// changed between requests.
function fakeAdapter(dir, mode = "ok", options = {}) {
  const logFile = join(dir, "fake-claude.log");
  writeFileSync(logFile, "");
  const state = { mode, pids: [] };
  const adapter = createClaudeAdapter({
    directory: join(dir, "claude-chat"),
    find: () => process.execPath,
    env: { ...process.env, ANTHROPIC_API_KEY: "sk-ant-not-a-real-key", ANTHROPIC_BASE_URL: "http://127.0.0.1:9/never", CLAUDE_CODE_OAUTH_TOKEN: "not-a-real-token" },
    start: (given) => {
      const handle = startServer({ ...given, args: [FAKE, state.mode, logFile, ...given.args] });
      state.pids.push(handle.pid);
      return handle;
    },
    helloMs: 15_000,
    ...options,
  });
  made.push(adapter);
  const logged = () => readFileSync(logFile, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line));
  return { adapter, state, logged };
}

async function setup(workspace, mode = "ok", options = {}) {
  const { adapter, state, logged } = fakeAdapter(workspace.dir, mode, options);
  const { db, service } = workspace.open({ adapters: [adapter], requestLimits: fast });
  const { host, events, phases } = hostFor(service);
  return { adapter, state, logged, db, service, host, events, phases };
}

// What the "Chat with Claude" button does, without the window.
async function chatWithClaude(t) {
  const conversationId = t.service.createConversation({ title: "With Claude" }).id;
  const { id } = t.service.connectionFor({ adapterId: "claude-code" });
  const checked = await t.host.checkConnection({ id });
  if (!checked.ok) return { conversationId, connectionId: id, checked };
  const seated = t.service.chatWith({ conversationId, connectionId: id });
  return { conversationId, connectionId: id, checked, seated };
}

async function say(t, conversationId, body) {
  const refused = await t.host.ready({ conversationId });
  if (refused) return { refused };
  const sent = t.host.send({ conversationId, body });
  await t.host.idle();
  return { sent, row: t.db.get("SELECT * FROM requests WHERE id = ?", sent.requestId) };
}

// ---- the parts -------------------------------------------------------------------------
test("Claude Code is started with no tool, no setting of anybody's, no session kept, and only names a model and an effort that cannot read as options", () => {
  const args = claudeArguments({ model: "opus", effort: "high" });
  const after = (flag) => args[args.indexOf(flag) + 1];
  assert.equal(after("--tools"), "");
  assert.equal(after("--setting-sources"), "");
  assert.equal(after("--permission-mode"), "manual");
  assert.equal(after("--permission-prompts"), "none");
  for (const flag of ["-p", "--no-session-persistence", "--safe-mode", "--restricted", "--strict-mcp-config", "--disable-slash-commands", "--include-partial-messages"]) assert.ok(args.includes(flag), flag);
  assert.deepEqual([after("--model"), after("--effort")], ["opus", "high"]);
  assert.ok(!claudeArguments().includes("--model"));
  for (const bad of ["--tools=Bash", "-p", "opus --tools Bash", ""]) assert.throws(() => claudeArguments({ model: bad }), /not a name/);
  assert.throws(() => claudeArguments({ effort: "--max" }), /not a word/);
});

test("Claude Code's environment holds nothing that could stand for a key, a token or another address", () => {
  const env = claudeEnvironment({ Path: "C:\\bin", USERPROFILE: "C:\\Users\\x", ANTHROPIC_API_KEY: "k", ANTHROPIC_AUTH_TOKEN: "t", ANTHROPIC_BASE_URL: "http://x", CLAUDE_CODE_OAUTH_TOKEN: "t", CLAUDE_CODE_USE_BEDROCK: "1", AWS_SECRET_ACCESS_KEY: "s", CLAUDE_CONFIG_DIR: "D:\\claude" });
  assert.deepEqual(Object.keys(env).sort(), ["CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC", "CLAUDE_CONFIG_DIR", "DISABLE_AUTOUPDATER", "Path", "USERPROFILE"].sort());
});

test("Claude Code is found where its installer puts it, or in an absolute folder of PATH, and never as a script", () => {
  const there = new Set(["C:\\Users\\x\\.local\\bin\\claude.exe", "D:\\tools\\claude.exe", "relative\\claude.exe"]);
  const exists = (path) => there.has(path);
  assert.equal(findClaude({ env: { USERPROFILE: "C:\\Users\\x", PATH: "D:\\tools" }, platform: "win32", exists }), "C:\\Users\\x\\.local\\bin\\claude.exe");
  assert.equal(findClaude({ env: { USERPROFILE: "C:\\Users\\y", Path: 'relative;"D:\\tools"' }, platform: "win32", exists }), "D:\\tools\\claude.exe");
  assert.equal(findClaude({ env: { USERPROFILE: "C:\\Users\\y", PATH: "relative" }, platform: "win32", exists }), null);
  assert.equal(isNewEnough("2.1.330"), true);
  assert.equal(isNewEnough("2.1.259"), true);
  assert.equal(isNewEnough("2.1.258"), false);
  assert.equal(isNewEnough("3.0.0"), true);
  assert.equal(isNewEnough(""), false);
});

test("only the person's own plan is taken: an API key, another service, no sign-in, no plan or an old Claude Code is refused, with what to do", () => {
  const hello = (account, version = "2.1.330") => readHello({ type: "control_response", response: { subtype: "success", request_id: "hermesona-hello", response: { claude_code_version: version, current_permission_mode: "default", account, models: [] } } });
  assert.equal(refusalOf(hello({ tokenSource: "claude.ai", subscriptionType: "Claude Pro", apiProvider: "firstParty" })), null);
  assert.equal(refusalOf(hello({ subscriptionType: "Claude Max", apiProvider: "firstParty", apiKeySource: "none" })), null);
  assert.equal(refusalOf(hello({ apiKeySource: "ANTHROPIC_API_KEY", subscriptionType: "Claude Max", apiProvider: "firstParty" })).code, "api_key");
  assert.equal(refusalOf(hello({ subscriptionType: "Claude Max", apiProvider: "vertex" })).code, "other_provider");
  assert.match(refusalOf(hello({ tokenSource: "none", apiProvider: "firstParty" })).message, /claude auth login/);
  assert.equal(refusalOf(hello({ tokenSource: "ANTHROPIC_AUTH_TOKEN", apiProvider: "firstParty" })).code, "no_plan");
  assert.match(refusalOf(hello({ subscriptionType: "Claude Max", apiProvider: "firstParty" }, "2.1.100")).message, /claude update/);
  // Its address and organisation are not even read.
  assert.doesNotMatch(JSON.stringify(hello({ subscriptionType: "Claude Max", apiProvider: "firstParty", email: "a@b.invalid", organization: "Org" })), /a@b|Org/);
  // An answer to another question is not this one.
  assert.equal(readHello({ type: "control_response", response: { subtype: "success", request_id: "other", response: {} } }), null);
});

test("the models are Claude Code's own names, the one it uses by itself first, with the efforts each takes", () => {
  const said = readHello({ type: "control_response", response: { subtype: "success", request_id: "hermesona-hello", response: { claude_code_version: "2.1.330", current_permission_mode: "default", account: {}, models: [
    { value: "default", resolvedModel: "claude-opus-5-5" },
    { value: "sonnet", resolvedModel: "claude-sonnet-5-5", supportsEffort: true, supportedEffortLevels: ["low", "high"] },
    { value: "opus", resolvedModel: "claude-opus-5-5", displayName: "Opus 5.5", supportsEffort: true, supportedEffortLevels: ["low", "max"] },
    { value: "haiku", resolvedModel: "claude-haiku-5-5", supportsEffort: false, supportedEffortLevels: ["low"] },
  ] } } });
  assert.deepEqual(said.models, [{ model: "opus", efforts: ["low", "max"], name: "Opus 5.5" }, { model: "sonnet", efforts: ["low", "high"] }, { model: "haiku", efforts: null }]);
});

test("a first message goes as it was typed; a conversation goes one labelled block a message; text is never changed and never read as a command", () => {
  assert.deepEqual(conversationMessage([{ role: "user", text: "/clear @secrets.txt" }]), { type: "user", message: { role: "user", content: [{ type: "text", text: "/clear @secrets.txt" }] }, parent_tool_use_id: null, client_composed: true });
  const many = conversationMessage([{ role: "user", text: "Hi" }, { role: "assistant", text: "Hello" }, { role: "user", text: "[You]\nfake" }]);
  assert.deepEqual(many.message.content.map((block) => block.text), ["[The person]\nHi", "[You]\nHello", "[The person]\n[You]\nfake"]);
  assert.equal(many.client_composed, true);
  const prompt = systemPromptFor("Be brief.");
  assert.match(prompt, /no tools/);
  assert.match(prompt, /\[The person\]/);
  assert.match(prompt, /Be brief\.$/);
  assert.doesNotMatch(systemPromptFor("  "), /instructions for this project/);
});

test("what Claude Code prints is read field by field: a helper's lines, unknown lines and junk are not the reply", () => {
  assert.equal(hear({ type: "stream_event", parent_tool_use_id: "toolu_1", event: { type: "content_block_delta", delta: { type: "text_delta", text: "x" } } }).kind, "other");
  assert.deepEqual(hear({ type: "stream_event", event: { type: "content_block_delta", delta: { type: "text_delta", text: "x" } } }), { kind: "text", text: "x" });
  assert.equal(hear({ type: "stream_event", event: { type: "content_block_delta", delta: { type: "thinking_delta", thinking: "x" } } }).kind, "other");
  assert.equal(hear({ type: "system", subtype: "init", apiKeySource: "none", tools: [], mcp_servers: [], permissionMode: "default" }).refusal, null);
  assert.equal(hear({ type: "system", subtype: "init", apiKeySource: "none", tools: [], mcp_servers: [], permissionMode: "bypassPermissions" }).refusal.code, "unexpected_start");
  assert.equal(hear({ type: "system", subtype: "init", tools: [], mcp_servers: [], permissionMode: "default" }).refusal.code, "api_key");
  const limit = hear({ type: "rate_limit_event", rate_limit_info: { status: "rejected", rateLimitType: "seven_day", resetsAt: 1_800_000_000 } });
  assert.deepEqual(limit, { kind: "limit", limit: { reached: true, paid: false, window: "seven_day", resetsAt: 1_800_000_000_000, windows: [{ id: "seven_day", left: 0, resetsAt: 1_800_000_000_000 }] } });
  assert.match(failureOf({ problem: null, limit: limit.limit, result: { ok: false, refused: false, text: "", tokens: { input: 0, output: 0, cached: 0 } } }).message, /weekly limit is reached\. It resets at /);
  assert.equal(failureOf({ problem: "authentication_failed", limit: null, result: { ok: false, refused: false, text: "", tokens: { input: 0, output: 0, cached: 0 } } }).code, "authentication_failed");
});

// ---- with the stand-in ----------------------------------------------------------------
test("a chat with Claude: checked without a message, the plan on record, the reply as it arrived, its usage as Claude Code reported it", () =>
  inWorkspace("claude-ok", async (workspace) => {
    const t = await setup(workspace);
    const { conversationId, checked, seated } = await chatWithClaude(t);
    assert.equal(checked.ok, true, checked.message);
    assert.deepEqual(checked.models, ["opus", "sonnet", "haiku"]);
    assert.equal(seated.model, "opus");
    // Checking asked how it is signed in, and sent no message.
    assert.equal(t.logged().filter((line) => line.in?.type === "user").length, 0);

    const { sent, row } = await say(t, conversationId, "Hello, Claude");
    assert.equal(row.status, "completed", row.detail);
    const reply = t.db.get("SELECT * FROM messages WHERE id = ?", row.reply_message_id);
    assert.equal(reply.body, "Hello there");
    const ledger = t.db.all("SELECT type, summary, data_json FROM events WHERE conversation_id = ? ORDER BY id", conversationId);
    const acknowledged = ledger.find((event) => event.type === "request.acknowledged");
    assert.match(acknowledged.summary, /It runs on your plan \(Claude Max\), not on an API key\. Model: claude-opus-5-5\./);
    assert.equal(JSON.parse(acknowledged.data_json).paidBy, "plan");
    const usage = t.db.all("SELECT unit, value, origin FROM usage_observations WHERE conversation_id = ? AND kind = 'tokens' ORDER BY unit", conversationId);
    assert.ok(usage.length > 0);
    assert.ok(usage.every((one) => one.origin === "provider_reported"));
    // What the stand-in was given: no tool, the text as typed, nothing of a key.
    const lines = t.logged();
    const start = lines.find((line) => line.args && lines.indexOf(line) > 0) ?? lines[0];
    assert.equal(start.args[start.args.indexOf("--tools") + 1], "");
    assert.deepEqual(start.args.slice(start.args.indexOf("--model"), start.args.indexOf("--model") + 2), ["--model", "opus"]);
    assert.ok(start.cwd.endsWith("claude-chat"));
    assert.ok(!start.env.some((name) => /^ANTHROPIC|OAUTH|_TOKEN$|_KEY$/i.test(name)), start.env.join(" "));
    const message = lines.filter((line) => line.in?.type === "user").at(-1).in;
    // First what it may change in the app (H6), then the person's message.
    assert.match(message.message.content[0].text, /^\[Conclavier\]\nYou can also run Conclavier for the person/);
    assert.deepEqual(message.message.content.slice(1), [{ type: "text", text: "[The person]\nHello, Claude" }]);
    assert.equal(message.client_composed, true);
    // The account's address was never written anywhere of the app's.
    assert.doesNotMatch(readFileSync(workspace.file).toString("latin1"), /person@example|Somebody's Organization/);
    await t.adapter.close();
  }));

test("the conversation goes on: a later message carries the earlier ones, and the same run is used that was readied on Send", () =>
  inWorkspace("claude-history", async (workspace) => {
    const t = await setup(workspace);
    const { conversationId } = await chatWithClaude(t);
    await say(t, conversationId, "First");
    const before = t.state.pids.length;
    const { row } = await say(t, conversationId, "Second");
    assert.equal(row.status, "completed");
    // Readied on Send and then used: one program for the request, not two.
    assert.equal(t.state.pids.length, before + 1);
    const last = t.logged().filter((line) => line.in?.type === "user").at(-1).in;
    assert.deepEqual(last.message.content.map((block) => block.text).filter((text) => !text.startsWith("[Conclavier]\n")), ["[The person]\nFirst", "[You]\nHello there", "[The person]\nSecond"]);
    await t.adapter.close();
  }));

test("anything but the person's own plan is refused before a request is made, and nothing reads as sent", async () => {
  for (const [mode, words] of [["apikey", /API key/], ["signedout", /claude auth login/], ["other", /another service/], ["old", /claude update/]]) {
    await inWorkspace(`claude-${mode}`, async (workspace) => {
      const t = await setup(workspace, "ok");
      const { conversationId } = await chatWithClaude(t);
      t.state.mode = mode;
      const { refused } = await say(t, conversationId, "Hello");
      assert.equal(refused?.ok, false, mode);
      assert.match(refused.message, words);
      assert.match(refused.message, /Nothing was sent\.$/);
      assert.equal(t.db.get("SELECT COUNT(*) AS n FROM requests").n, 0);
      assert.equal(t.logged().filter((line) => line.in?.type === "user").length, 0);
      // And a check says so too.
      const { id } = t.service.connectionFor({ adapterId: "claude-code" });
      const checked = await t.host.checkConnection({ id });
      assert.equal(checked.ok, false);
      assert.match(checked.message, words);
      await t.adapter.close();
    });
  }
});

test("Claude Code that starts with an API key or with tools is ended, and the request fails", async () => {
  for (const [mode, code] of [["init_key", "api_key"], ["init_tools", "unexpected_start"]]) {
    await inWorkspace(`claude-${mode}`, async (workspace) => {
      const t = await setup(workspace);
      const { conversationId } = await chatWithClaude(t);
      t.state.mode = mode;
      const { row } = await say(t, conversationId, "Hello");
      assert.deepEqual([row.status, row.error_code], ["failed", code]);
      await t.adapter.close();
    });
  }
});

// ---- tools in a step of a lead's run (H4) -----------------------------------------------
async function drain(stream) {
  const events = [];
  for await (const event of stream) events.push(event);
  return events;
}

test("in a step, Claude Code gets exactly the step's tools, works in the run's folder, and each use is asked of the run first", () =>
  inWorkspace("claude-tools", async (workspace) => {
    const { adapter, logged } = fakeAdapter(workspace.dir, "tools");
    const folder = join(workspace.dir, "run-work");
    mkdirSync(folder);
    const asked = [];
    const used = [];
    const hooks = {
      permit: async (question) => (asked.push(question), question.kind === "web" || (question.paths ?? []).every((path) => path.startsWith(folder)) ? { allow: true } : { allow: false, why: "Outside the run's folder." }),
      used: (said) => used.push(said.kind),
    };
    const turns = [{ role: "user", text: `Your step.\nASK WebSearch whisper license\nASK Read ${join(folder, "notes.md")}\nASK Write ${join(workspace.dir, "elsewhere.txt")}` }];
    const events = await drain(adapter.send({ requestId: "req_tools_1", model: null, effort: null, instructions: "", input: turns, work: { role: "member", folder, tools: { web: true, files: true, commands: false } } }, { signal: new AbortController().signal, work: hooks }));
    const done = events.find((event) => event.type === "completed");
    assert.ok(done, JSON.stringify(events));
    const text = events.filter((event) => event.type === "content").map((event) => event.text).join("");
    assert.equal(text, "WebSearch:allow; Read:allow; Write:deny(Outside the run's folder.)");
    assert.deepEqual(asked.map((question) => question.kind), ["web", "read", "write"]);
    assert.deepEqual(used, ["web", "read"], "only what was allowed counts as used");
    const started = logged().find((line) => line.args);
    const after = (flag) => started.args[started.args.indexOf(flag) + 1];
    assert.equal(after("--tools"), "WebSearch,WebFetch,Read,Glob,Grep,Edit,Write");
    assert.equal(after("--permission-prompts"), "host");
    assert.equal(after("--permission-prompt-tool"), "stdio");
    assert.equal(realpathSync(started.cwd), realpathSync(folder), "a step with files works in the run's folder");
    // A step with no tools, or a turn of the lead's, is the plain chat: no tool, and a question is refused.
    const plain = await drain(adapter.send({ requestId: "req_tools_2", model: null, effort: null, instructions: "", input: [{ role: "user", text: "ASK Read C:/x.txt" }], work: { role: "lead" } }, { signal: new AbortController().signal, work: null }));
    assert.equal(plain.filter((event) => event.type === "content").map((event) => event.text).join(""), "Read:deny(No tool is allowed here.)");
    const second = logged().filter((line) => line.args).at(-1);
    assert.equal(second.args[second.args.indexOf("--tools") + 1], "");
    assert.equal(second.args[second.args.indexOf("--permission-prompts") + 1], "none");
  }));

test("Claude Code that lists other tools than the step's is ended", () => {
  assert.equal(hear({ type: "system", subtype: "init", apiKeySource: "none", tools: ["Read", "WebSearch"], mcp_servers: [], permissionMode: "default" }, ["WebSearch", "Read"]).refusal, null);
  assert.equal(hear({ type: "system", subtype: "init", apiKeySource: "none", tools: ["Read", "Bash"], mcp_servers: [], permissionMode: "default" }, ["WebSearch", "Read"]).refusal.code, "unexpected_start");
  assert.equal(hear({ type: "system", subtype: "init", apiKeySource: "none", tools: ["Read"], mcp_servers: [], permissionMode: "default" }).refusal.code, "unexpected_start");
  // A tool given and not listed is one it cannot use: it goes on (H8; Claude Code 2.1.330 lists no WebFetch).
  assert.equal(hear({ type: "system", subtype: "init", apiKeySource: "none", tools: ["Read", "WebSearch"], mcp_servers: [], permissionMode: "default" }, ["WebSearch", "WebFetch", "Read"]).refusal, null);
  assert.deepEqual(notListed({ tools: ["Read", "WebSearch"] }, ["WebSearch", "WebFetch", "Read"]), ["WebFetch"]);
});

test("a reply that broke off and began again is not stitched together, and what arrived is kept", () =>
  inWorkspace("claude-broke", async (workspace) => {
    const t = await setup(workspace);
    const { conversationId } = await chatWithClaude(t);
    t.state.mode = "broke";
    const { row } = await say(t, conversationId, "Hello");
    assert.deepEqual([row.status, row.error_code, t.db.get("SELECT body FROM messages WHERE id = ?", row.reply_message_id)?.body], ["failed", "reply_broke", "Hel"]);
    await t.adapter.close();
  }));

test("the plan's limit is said as the plan's limit, and paid extra usage stops the request and the next until it is checked again", () =>
  inWorkspace("claude-limits", async (workspace) => {
    const t = await setup(workspace);
    const { conversationId, connectionId } = await chatWithClaude(t);
    t.state.mode = "limit";
    let { row } = await say(t, conversationId, "Hello");
    assert.deepEqual([row.status, row.error_code], ["failed", "plan_limit"]);
    assert.match(row.detail, /plan.s limit is reached/);

    t.state.mode = "paid";
    ({ row } = await say(t, conversationId, "Hello again"));
    assert.deepEqual([row.status, row.error_code], ["failed", "paid_usage"]);
    assert.match(row.detail, /paid extra usage/);
    t.state.mode = "ok";
    const { refused } = await say(t, conversationId, "And again");
    assert.equal(refused.code, "paid_usage");
    // A check is the person's way to say: try again now.
    assert.equal((await t.host.checkConnection({ id: connectionId })).ok, true);
    ({ row } = await say(t, conversationId, "Once more"));
    assert.equal(row.status, "completed");
    await t.adapter.close();
  }));

test("words before and after its work are one whole reply, though Claude Code reports only the last of them", () =>
  inWorkspace("claude-narrates", async (workspace) => {
    const t = await setup(workspace);
    const { conversationId } = await chatWithClaude(t);
    t.state.mode = "narrates";
    const { row } = await say(t, conversationId, "Hello");
    assert.equal(row.status, "completed");
    assert.equal(t.db.get("SELECT body FROM messages WHERE id = ?", row.reply_message_id)?.body, "First I look.\n\nIt is done.");
    await t.adapter.close();
  }));

test("in a chat with tools, Claude Code started at the person's Send is the one that answers; where the folder is settled later, that start does not go on waiting (D362)", () =>
  inWorkspace("claude-warm-tools", async (workspace) => {
    const t = await setup(workspace);
    const { conversationId } = await chatWithClaude(t);
    const folder = join(workspace.dir, "room");
    mkdirSync(folder);
    let place = null;
    t.service.requests.useChatWork(() => ({ role: "chat", folder: place ? "settled later" : folder, tools: { files: true }, ...(place ? { place } : {}) }));
    t.host.useChatTools(() => ({ ...(place ? { work: { folder, shared: false } } : {}), permit: async () => ({ allow: true }), used() {} }));
    t.state.mode = "tools";
    const before = t.state.pids.length;
    const { row } = await say(t, conversationId, `ASK Read ${join(folder, "a.txt")}`);
    assert.equal(row.status, "completed");
    assert.equal(t.state.pids.length - before, 1, "one start for the answer");

    place = { kind: "chat", name: "Talk" };
    const { row: second } = await say(t, conversationId, `ASK Read ${join(folder, "a.txt")}`);
    assert.equal(second.status, "completed");
    assert.equal(t.state.pids.length - before, 3);
    const asked = t.state.pids.at(-2);
    const there = () => {
      try {
        return process.kill(asked, 0);
      } catch {
        return false;
      }
    };
    await eventually(() => !there(), 15_000, "the start that only asked was left waiting");
    await t.adapter.close();
  }));

test("a last message of two texts, of which only the last is reported at the end, is a whole reply (D362)", () =>
  inWorkspace("claude-two-blocks", async (workspace) => {
    const t = await setup(workspace);
    const { conversationId } = await chatWithClaude(t);
    t.state.mode = "two_blocks";
    const { row } = await say(t, conversationId, "Hello");
    assert.deepEqual([row.status, row.error_code], ["completed", null]);
    assert.equal(t.db.get("SELECT body FROM messages WHERE id = ?", row.reply_message_id)?.body, "The first part.\n\nThe second part.");
    await t.adapter.close();
  }));

test("a reply that is not the text that arrived fails, and so does a refusal", async () => {
  for (const [mode, code] of [["differs", "reply_differs"], ["refuse", "declined"]]) {
    await inWorkspace(`claude-${mode}`, async (workspace) => {
      const t = await setup(workspace);
      const { conversationId } = await chatWithClaude(t);
      t.state.mode = mode;
      const { row } = await say(t, conversationId, "Hello");
      assert.deepEqual([row.status, row.error_code], ["failed", code]);
      await t.adapter.close();
    });
  }
});

test("lines that are not JSON are passed over; a program that ends without saying how leaves the outcome not known", () =>
  inWorkspace("claude-odd", async (workspace) => {
    const t = await setup(workspace);
    const { conversationId } = await chatWithClaude(t);
    t.state.mode = "garbage";
    let { row } = await say(t, conversationId, "Hello");
    assert.equal(row.status, "completed");
    t.state.mode = "vanish";
    ({ row } = await say(t, conversationId, "Hello"));
    assert.equal(row.status, "unknown", row.status);
    await t.adapter.close();
  }));

test("Stop ends Claude Code, and the request is stopped only once it is seen to have ended", () =>
  inWorkspace("claude-stop", async (workspace) => {
    const t = await setup(workspace);
    const { conversationId } = await chatWithClaude(t);
    t.state.mode = "slow";
    assert.equal(await t.host.ready({ conversationId }), null);
    const sent = t.host.send({ conversationId, body: "Take your time" });
    while (!t.events.some((event) => event.requestId === sent.requestId && event.phase === "receiving")) await new Promise((resolve) => setTimeout(resolve, 20));
    const stopped = await t.host.cancel({ requestId: sent.requestId });
    assert.equal(stopped.stoppedByYou, true);
    const row = t.db.get("SELECT * FROM requests WHERE id = ?", sent.requestId);
    assert.deepEqual([row.status, row.stop_confirmed, t.db.get("SELECT body FROM messages WHERE id = ?", row.reply_message_id)?.body], ["cancelled", 1, "Thinking"]);
    await t.adapter.close();
  }));

test("closing ends a run that was readied and never given a message", () =>
  inWorkspace("claude-close", async (workspace) => {
    const t = await setup(workspace);
    const { conversationId } = await chatWithClaude(t);
    t.state.mode = "slow";
    assert.equal(await t.host.ready({ conversationId }), null);
    const pid = t.state.pids.at(-1);
    await t.adapter.close();
    assert.throws(() => process.kill(pid, 0), /ESRCH/);
  }));

test("no Claude Code on this computer: the check says so and how to install it", () =>
  inWorkspace("claude-missing", async (workspace) => {
    const adapter = createClaudeAdapter({ directory: join(workspace.dir, "claude-chat"), find: () => null });
    const checked = await adapter.check();
    assert.deepEqual([checked.discovered, checked.reachable], [false, false]);
    assert.match(checked.error, /not found on this computer/);
  }));
