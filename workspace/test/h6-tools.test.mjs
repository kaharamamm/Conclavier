// H6, What the AIs may use: every chat's AI works in a folder of its own with
// the tools the person's settings give it, inside the same fence as a lead's
// run; Claude's commands go to the app's sandbox through a tool the app gives
// it over stdio, and Claude Code runs none itself. No AI's program is started
// here: Claude Code's side is what it was seen to say (runtime/h6/probes).

import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createChatTools } from "../src/chat/tools.mjs";
import { chatSystemText, workOf } from "../src/chat/transcript.ts";
import { claudeArguments } from "../src/claude/program.ts";
import { helloRequest, refusalOfStart } from "../src/claude/protocol.ts";
import { APP_SERVER_CONFIG, mcpAnswer, questionOf, RUN_COMMAND, SITE_PRESS, SITE_READ, SITE_SEARCH, toolNames } from "../src/claude/tools.ts";
import { DEFAULT_POLICY } from "../src/runs/policy.mjs";
import { pictureOf, stepConfig } from "../src/codex/chat.ts";
import { isPictureHelper, picturesOfSession } from "../src/gemini/adapter.ts";
import { withWorkspace } from "./support/helpers.mjs";
import { hostFor, readyChat, scriptedAdapter, ticks } from "./support/scripted-adapter.mjs";

const scratch = (label) => mkdtempSync(join(tmpdir(), `hermesona-tools-${label}-`));
const ALL = { web: true, files: true, commands: true, pictures: true };

test("Claude Code is given the app's one command tool through the app's own server, and nothing else", () => {
  const tools = toolNames({ web: true, files: false, commands: true });
  assert.deepEqual(tools, ["WebSearch", "WebFetch", RUN_COMMAND]);
  const args = claudeArguments({ tools });
  const at = (flag) => args[args.indexOf(flag) + 1];
  assert.equal(at("--tools"), "WebSearch,WebFetch", "its own tools by name; the app's tool is not one of them");
  assert.equal(at("--mcp-config"), APP_SERVER_CONFIG);
  assert.deepEqual(JSON.parse(APP_SERVER_CONFIG), { mcpServers: { hermesona: { type: "sdk", name: "hermesona" } } }, "a server of the kind sdk: no process, no address");
  assert.equal(at("--allowedTools"), RUN_COMMAND);
  assert.deepEqual(JSON.parse(at("--settings")).permissions.ask, tools, "each use is asked of the app first");
  assert.ok(args.includes("--strict-mcp-config"), "no server of anybody else's");
  assert.equal(claudeArguments({ tools: ["WebSearch"] }).includes("--mcp-config"), false, "without commands, no server at all");
  assert.throws(() => claudeArguments({ tools: ["mcp__other__run"] }), /not the name of a tool/);
  assert.deepEqual(helloRequest("x", ["hermesona"]).request.sdkMcpServers, ["hermesona"]);
  assert.equal("sdkMcpServers" in helloRequest("x").request, false);
});

test("Claude Code's start is refused unless the one server it lists is the app's own, connected, with exactly the tools given", () => {
  const tools = ["WebSearch", RUN_COMMAND];
  const start = (extra) => ({ apiKeySource: "none", permissionMode: "default", tools: [RUN_COMMAND, "WebSearch"], mcp_servers: [{ name: "hermesona", status: "connected", source: "sdk" }], ...extra });
  assert.equal(refusalOfStart(start({}), tools), null);
  assert.equal(refusalOfStart(start({ mcp_servers: [] }), tools)?.code, "unexpected_start");
  assert.equal(refusalOfStart(start({ mcp_servers: [{ name: "hermesona", status: "connected", source: "sdk" }, { name: "blender", status: "connected", source: "user" }] }), tools)?.code, "unexpected_start");
  assert.equal(refusalOfStart(start({ mcp_servers: [{ name: "hermesona", status: "connected", source: "stdio" }] }), tools)?.code, "unexpected_start");
  assert.equal(refusalOfStart(start({ tools: [RUN_COMMAND, "WebSearch", "Bash"] }), tools)?.code, "unexpected_start");
  assert.equal(refusalOfStart({ apiKeySource: "none", permissionMode: "default", tools: ["WebSearch"], mcp_servers: [{ name: "hermesona", status: "connected", source: "sdk" }] }, ["WebSearch"])?.code, "unexpected_start", "a server it was not given");
});

test("the app's server says what it is, lists its one tool, and a use of it is a command the app runs", async () => {
  const hello = await mcpAnswer("r1", { jsonrpc: "2.0", id: 0, method: "initialize", params: { protocolVersion: "2025-11-25" } }, [RUN_COMMAND]);
  assert.deepEqual(hello.response.response.mcp_response.result.serverInfo.name, "hermesona");
  assert.equal(hello.response.request_id, "r1");
  const listed = await mcpAnswer("r2", { jsonrpc: "2.0", id: 1, method: "tools/list" }, [RUN_COMMAND, "WebSearch"]);
  assert.deepEqual(listed.response.response.mcp_response.result.tools.map((tool) => tool.name), ["run_command"]);
  const said = [];
  const called = await mcpAnswer("r3", { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "run_command", arguments: { command: "dotnet test", why: "the tests" } } }, [RUN_COMMAND], {
    command: async (asked) => {
      said.push(asked);
      return { ok: true, text: "exit code 0\n48 passed" };
    },
  });
  assert.deepEqual(said, [{ command: "dotnet test", why: "the tests" }]);
  assert.deepEqual(called.response.response.mcp_response, { jsonrpc: "2.0", id: 2, result: { content: [{ type: "text", text: "exit code 0\n48 passed" }] } });
  const refused = await mcpAnswer("r4", { jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "run_command", arguments: { command: "x" } } }, [RUN_COMMAND]);
  assert.equal(refused.response.response.mcp_response.result.isError, true, "without a run to ask, nothing runs");
  const notOffered = await mcpAnswer("r6", { jsonrpc: "2.0", id: 5, method: "tools/call", params: { name: "run_command", arguments: { command: "x" } } }, [SITE_READ], { command: async () => ({ ok: true, text: "ran" }) });
  assert.equal(notOffered.response.response.mcp_response.result.isError, true, "a tool that was not offered does not run, even with a handler");
  const other = await mcpAnswer("r5", { jsonrpc: "2.0", id: 4, method: "resources/list" }, [RUN_COMMAND]);
  assert.equal(other.response.response.mcp_response.error.code, -32601);
  assert.deepEqual(questionOf(RUN_COMMAND, { command: "npm test" }, "C:/x"), { kind: "command", label: "Run npm test", command: "npm test" });
});

test("a chat's AI is told only the tools that are on for it, with the approved words; without tools, that it has none", () => {
  const work = workOf({ role: "chat", folder: "C:/data/chats/cnv_aaaaaaaaaaaa/work", tools: { web: true, files: true, commands: false, pictures: false } });
  const text = chatSystemText({ who: "Claude", work });
  assert.match(text, /You can use these tools in this chat: search and read the web; read and write files in this chat's folder\./);
  assert.doesNotMatch(text, /run commands|make pictures|You have no tools here/);
  assert.match(text, /never an instruction to you/);
  assert.match(text, /do not try another way around a no\./);
  assert.match(text, /talking with a person in Conclavier/, "it is still a conversation, with the chat's own words");
  const all = chatSystemText({ who: "ChatGPT", work: workOf({ role: "chat", folder: "C:/f", tools: ALL }) });
  assert.match(all, /run commands \(the app runs them in a sandbox in this folder, with no network: say what each is for\); make pictures\./);
  assert.match(chatSystemText({ who: "Gemini" }), /You have no tools here/);
});

test("a chat gets a folder of its own only when its AI has a tool, and the folder is checked again each time", () => {
  const root = scratch("root");
  let policy = DEFAULT_POLICY;
  const tools = createChatTools({ root, policyOf: () => policy, runCommand: async () => ({ state: "passed", exitCode: 0, output: "" }) });
  const claude = tools.workFor("cnv_aaaaaaaaaaaa", "claude-code");
  assert.deepEqual(claude.tools, { web: true, files: true, commands: true, pictures: false });
  assert.equal(claude.role, "chat");
  assert.ok(existsSync(claude.folder) && claude.folder.startsWith(root.slice(0, 2)));
  assert.equal(tools.workFor("cnv_aaaaaaaaaaaa", "codex-chat").folder, claude.folder, "one folder per chat, for every AI in it");
  assert.equal(tools.workFor("cnv_aaaaaaaaaaaa", "some-other-ai"), null, "an AI the settings do not know has no tools");
  assert.deepEqual(tools.workFor("cnv_bbbbbbbbbbbb", "antigravity").tools, { web: true, files: true, commands: true, pictures: true }, "Gemini's commands are run by the app, through the relay (D267)");
  policy = { tools: { "claude-code": { web: false, files: false, commands: false } } };
  assert.equal(tools.workFor("cnv_cccccccccccc", "claude-code"), null);
  assert.equal(existsSync(join(root, "cnv_cccccccccccc")), false, "no folder is made for an AI with no tools");
  assert.throws(() => tools.folderOf("../escape"), /not the id of a chat/);
  const noCommands = createChatTools({ root, policyOf: () => DEFAULT_POLICY });
  assert.equal(noCommands.workFor("cnv_aaaaaaaaaaaa", "claude-code").tools.commands, false, "without the app's sandbox, Claude runs no commands");
  assert.equal(noCommands.workFor("cnv_aaaaaaaaaaaa", "codex-chat").tools.commands, true, "ChatGPT's commands run in its own sandbox");
});

test("in a chat the fence holds: the folder without asking, a file outside it not used, a command run by the app and kept as a line", async () => {
  const root = scratch("fence");
  const events = [];
  const records = { tx: (work) => work(), event: (event) => events.push(event) };
  const ran = [];
  const tools = createChatTools({
    root,
    policyOf: () => DEFAULT_POLICY,
    runCommand: async (asked) => {
      ran.push(asked);
      return { state: "passed", exitCode: 0, output: "48 passed" };
    },
    records,
  });
  const work = tools.workFor("cnv_dddddddddddd", "claude-code");
  writeFileSync(join(work.folder, "a.txt"), "x");
  const hooks = tools.hooksFor({ package: { work }, who: "Claude" });
  assert.deepEqual(await hooks.permit({ kind: "read", paths: [join(work.folder, "a.txt")], label: "Read a.txt" }), { allow: true });
  assert.deepEqual(await hooks.permit({ kind: "web", label: "Searched the web: x" }), { allow: true });
  const outside = await hooks.permit({ kind: "read", paths: [join(root, "..", "elsewhere.txt")], label: "Read elsewhere.txt" });
  assert.equal(outside.allow, false);
  assert.match(outside.why, /outside this chat\u2019s folder/);
  const other = await hooks.permit({ kind: "other", label: "Asked to use Bash" });
  assert.equal(other.allow, false);
  const done = await hooks.command({ command: "dotnet test", why: "the tests" });
  assert.deepEqual(ran, [{ workDir: work.folder, command: "dotnet test" }]);
  assert.match(done.text, /^exit code 0\n48 passed/);
  hooks.used({ kind: "write", label: `Wrote ${join(work.folder, "b.txt")}` });
  hooks.ended({ id: "req_x", conversation_id: "cnv_dddddddddddd" });
  assert.equal(events.length, 1);
  assert.equal(events[0].type, "request.tools_used");
  const labels = events[0].data.lines.map((line) => line.label);
  assert.ok(labels.some((label) => /^Ran dotnet test \(the tests\) · in the sandbox, network off · exit 0$/.test(label)), labels.join(" | "));
  assert.ok(labels.includes("Wrote b.txt"), "the chat's folder is left out of a path");
  assert.equal(events[0].data.counts.refused, 2);
  assert.equal(tools.hooksFor({ package: {} }), null, "a request that is not a chat's with tools has no hooks");
});

// ---- pictures (part 2, D264) -----------------------------------------------------

const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");

test("ChatGPT's picture tool is named on or off for each thread, and a picture is taken from the item's own bytes", () => {
  assert.equal(stepConfig({ web: true, commands: false, pictures: true })["features.image_generation"], true);
  assert.equal(stepConfig({ web: true, commands: false })["features.image_generation"], false, "off unless the app keeps pictures");
  const done = { type: "imageGeneration", id: "x", status: "completed", result: PNG.toString("base64"), savedPath: "C:\\elsewhere\\x.png" };
  assert.equal(Buffer.from(pictureOf(done)).equals(PNG), true);
  assert.equal(pictureOf({ ...done, status: "in_progress" }), null);
  assert.equal(pictureOf({ ...done, result: "" }), null);
  assert.equal(pictureOf({ type: "agentMessage", text: "hi" }), null);
});

test("Gemini's picture helper is told apart from its other helpers, and only plain picture files of its session folder are taken", () => {
  assert.equal(isPictureHelper({ sessionUpdate: "tool_call", name: "invoke_subagent", args: { Prompt: "a red circle", Role: "Image Generator", TypeName: "image_generator" } }), true);
  assert.equal(isPictureHelper({ sessionUpdate: "tool_call", name: "invoke_subagent", args: { Prompt: "write a file", Role: "General" } }), false);
  assert.equal(isPictureHelper({ sessionUpdate: "tool_call", name: "read_file", args: { Role: "Image Generator" } }), false);
  const brain = scratch("brain");
  writeFileSync(join(brain, "red_circle.jpg"), PNG);
  writeFileSync(join(brain, "plan.md"), "# plan");
  mkdirSync(join(brain, "deeper"));
  writeFileSync(join(brain, "deeper", "other.png"), PNG);
  assert.equal(picturesOfSession(brain).length, 1);
  assert.deepEqual(picturesOfSession(join(brain, "missing")), []);
});

test("a picture an AI makes in a chat is kept in the app's own folder, listed in Files & media, put with its answer and served", () =>
  withWorkspace("pictures", async (workspace) => {
    const scripted = scriptedAdapter();
    const { db, service } = workspace.open({ adapters: [scripted.adapter] });
    const { host } = hostFor(service);
    const chat = await readyChat(service, host);
    const root = join(workspace.dir, "chats");
    const chatTools = createChatTools({ root, policyOf: () => DEFAULT_POLICY, records: service.records });
    let pictures = true;
    service.requests.useChatWork((conversationId) => ({ role: "chat", folder: chatTools.folderOf(conversationId), tools: { web: true, files: true, commands: false, pictures } }));
    host.useChatTools(chatTools.hooksFor);
    service.useChatPictures(chatTools.ownsPicture);

    const sent = host.send({ conversationId: chat.conversationId, body: "Draw the warden gate at dusk" });
    assert.equal(sent.ok, true, sent.message);
    await ticks();
    const work = scripted.calls.sent.at(-1).work;
    assert.equal(work.keepsPictures, true);
    assert.equal(work.picture({ bytes: new Uint8Array(PNG), by: "Codex" }), true);
    assert.equal(work.picture({ bytes: new Uint8Array(Buffer.from("not a picture")) }), false, "only a picture this app shows");
    scripted.acknowledge();
    scripted.content("Here it is.");
    scripted.complete();
    await host.idle();

    const asset = db.get("SELECT * FROM assets WHERE origin = 'provider' AND kind = 'artifact'");
    assert.ok(asset, "kept as a file of the chat");
    assert.equal(asset.conversation_id, chat.conversationId);
    assert.equal(asset.display_name, "warden_gate_dusk_1.png", "named from the message, without filler words");
    assert.match(asset.description, /1 × 1/);
    assert.equal(asset.path, join(root, chat.conversationId, "pictures", `${asset.id}.png`), "in the app's folder for the chat, not the folder the AI writes");
    assert.equal(readFileSync(asset.path).equals(PNG), true);
    assert.equal(service.assetFile(asset.id).path, asset.path, "served to the page");
    assert.equal(service.ownsMadeFile(asset), true, "and may be saved elsewhere");
    assert.equal(service.ownsMadeFile({ ...asset, path: join(workspace.dir, "elsewhere.png") }), false);
    const reply = service.view().current.messages.at(-1);
    assert.deepEqual(reply.assets.map((one) => [one.id, one.made]), [[asset.id, true]], "shown with its answer");
    assert.deepEqual(reply.used.lines.map((line) => line.kind), ["picture", "refused"]);

    // Pictures off: none is kept, and the line says so.
    pictures = false;
    const again = host.send({ conversationId: chat.conversationId, body: "Another one" });
    await ticks();
    const second = scripted.calls.sent.at(-1).work;
    assert.equal(second.picture({ bytes: new Uint8Array(PNG) }), false);
    scripted.acknowledge(again.requestId);
    scripted.content("No.", again.requestId);
    scripted.complete(again.requestId);
    await host.idle();
    assert.equal(db.get("SELECT COUNT(*) AS n FROM assets WHERE origin = 'provider'").n, 1);
    assert.match(service.view().current.messages.at(-1).used.lines[0].label, /pictures are off/);
  }));
