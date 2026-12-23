// The relay (D267, src/relay/relay.mjs): the app's own tools served to
// ChatGPT and Gemini on 127.0.0.1, put to the same hooks as Claude's. Every
// request here goes from this test to the relay on this computer; nothing
// reaches a provider.

import assert from "node:assert/strict";
import { request as httpRequest } from "node:http";
import test from "node:test";
import { mcpAnswer } from "../src/claude/tools.ts";
import { createRelay, RELAY_HEADER } from "../src/relay/relay.mjs";
import { codexRelayConfig, relayWanted, withoutRelayed } from "../src/relay/wanted.ts";
import { join } from "node:path";
import { createChatTools } from "../src/chat/tools.mjs";
import { DEFAULT_POLICY } from "../src/runs/policy.mjs";
import { withWorkspace } from "./support/helpers.mjs";
import { hostFor, readyChat, scriptedAdapter, ticks } from "./support/scripted-adapter.mjs";

const PROGRAM = { name: "mcp__hermesona__p_blender_get_scene_info", program: "Blender", description: "Says what is in the scene.", inputSchema: { type: "object" } };
const NAMES = ["mcp__hermesona__run_command", "mcp__hermesona__site_read", PROGRAM.name];

// One HTTP request to the relay, as a client on this computer sends it.
function send(opened, { method = "POST", body = null, headers = {}, path = null, host = null } = {}) {
  const url = new URL(opened.url);
  return new Promise((resolve, reject) => {
    const made = httpRequest({ host: "127.0.0.1", port: url.port, path: path ?? url.pathname, method, headers: { host: host ?? url.host, "content-type": "application/json", [RELAY_HEADER]: opened.secret, ...headers } }, (response) => {
      let text = "";
      response.on("data", (chunk) => (text += chunk));
      response.on("end", () => resolve({ status: response.statusCode, json: text.startsWith("{") ? JSON.parse(text) : null, headers: response.headers }));
    });
    made.on("error", reject);
    made.end(body === null ? undefined : typeof body === "string" ? body : JSON.stringify(body));
  });
}
const rpc = (id, method, params = {}) => ({ jsonrpc: "2.0", id, method, params });

function hooksFor({ allow = () => true } = {}) {
  const done = [];
  return {
    done,
    hooks: {
      permit: async (question) => (done.push(["permit", question.kind]), allow(question) ? { allow: true } : { allow: false, why: "Commands are off for this AI." }),
      command: async (asked) => (done.push(["command", asked.command]), { ok: true, text: "exit code 0\nhello" }),
      site: async (asked) => (done.push(["site", asked.action, asked.site]), { ok: true, text: "page" }),
      program: async (asked) => (done.push(["program", asked.app]), { ok: true, text: "a cube" }),
    },
  };
}

test("the relay lists exactly the tools Claude's server lists for the same offer, under the same names and words", async () => {
  const relay = createRelay();
  const { hooks } = hooksFor();
  const opened = await relay.open({ names: NAMES, programs: [PROGRAM], hooks, folder: "C:/chat" });
  try {
    assert.match(opened.url, /^http:\/\/127\.0\.0\.1:\d+\/mcp\/[A-Za-z0-9_-]{24}$/);
    assert.deepEqual(opened.listed, ["run_command", "site_read", "p_blender_get_scene_info"]);
    const hello = await send(opened, { body: rpc(1, "initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "x", version: "0" } }) });
    assert.equal(hello.status, 200);
    assert.equal(hello.json.result.serverInfo.name, "hermesona");
    assert.equal((await send(opened, { body: { jsonrpc: "2.0", method: "notifications/initialized" } })).status, 202);
    const listed = await send(opened, { body: rpc(2, "tools/list") });
    const claudes = (await mcpAnswer("x", rpc(2, "tools/list"), NAMES, {}, [PROGRAM])).response.response.mcp_response;
    assert.deepEqual(listed.json, claudes, "one set of tools for every AI");
    assert.deepEqual(listed.json.result.tools.map((tool) => tool.name), ["run_command", "site_read", "p_blender_get_scene_info"]);
    assert.match(listed.json.result.tools[2].description, /^From the program \u201cBlender\u201d the person added:/);
  } finally {
    opened.close();
  }
  assert.equal(relay.listening(), false, "it listens only while an answer uses it");
});

test("a call is put to the request's own rules first, then done by the same hooks as Claude's; a no is not done", async () => {
  const relay = createRelay();
  const { hooks, done } = hooksFor({ allow: (question) => question.kind !== "command" });
  const opened = await relay.open({ names: NAMES, programs: [PROGRAM], hooks, folder: "C:/chat" });
  try {
    const no = await send(opened, { body: rpc(1, "tools/call", { name: "run_command", arguments: { command: "dir" } }) });
    assert.equal(no.json.result.isError, true);
    assert.match(no.json.result.content[0].text, /Commands are off/);
    const page = await send(opened, { body: rpc(2, "tools/call", { name: "site_read", arguments: { site: "Tripo" } }) });
    assert.equal(page.json.result.content[0].text, "page");
    const scene = await send(opened, { body: rpc(3, "tools/call", { name: "p_blender_get_scene_info", arguments: {} }) });
    assert.equal(scene.json.result.content[0].text, "a cube");
    const other = await send(opened, { body: rpc(4, "tools/call", { name: "p_other_delete_everything", arguments: {} }) });
    assert.match(other.json.result.content[0].text, /not offered here/);
    assert.deepEqual(done, [["permit", "command"], ["permit", "site"], ["site", "read", "Tripo"], ["permit", "program"], ["program", PROGRAM.name]], "nothing is done without its yes, and an unoffered tool is not even asked");
    assert.equal(opened.calls(), 3);
  } finally {
    opened.close();
  }
});

test("the relay answers only this computer, at its own address by name, with the answer's own secret, on an open registration", async () => {
  const relay = createRelay();
  const { hooks, done } = hooksFor();
  const opened = await relay.open({ names: NAMES, programs: [PROGRAM], hooks });
  const other = await relay.open({ names: NAMES, programs: [PROGRAM], hooks });
  try {
    const list = rpc(1, "tools/list");
    assert.equal((await send(opened, { body: list, headers: { [RELAY_HEADER]: "wrong" } })).status, 401);
    assert.equal((await send(opened, { body: list, headers: { [RELAY_HEADER]: other.secret } })).status, 401, "one answer's secret opens no other");
    assert.equal((await send(opened, { body: list, path: "/mcp/aaaaaaaaaaaaaaaaaaaaaaaa" })).status, 401);
    assert.equal((await send(opened, { body: list, headers: { origin: "https://example.invalid" } })).status, 403, "never a web page");
    assert.equal((await send(opened, { body: list, host: "attacker.invalid" })).status, 403, "no other name for this address");
    assert.equal((await send(opened, { method: "GET" })).status, 405);
    assert.equal((await send(opened, { body: [list] })).status, 400, "one message at a time");
    assert.equal((await send(opened, { body: "{not json" })).status, 400);
    assert.equal((await send(opened, { body: "x".repeat(4 * 1024 * 1024 + 10) })).status, 413);
    assert.equal((await send(opened, { method: "DELETE" })).status, 200);
    const url = opened.url;
    opened.close();
    assert.equal((await send({ url, secret: opened.secret }, { body: list })).status, 401, "a closed registration answers nothing");
    assert.deepEqual(done, []);
  } finally {
    opened.close();
    other.close();
  }
  assert.equal(relay.listening(), false);
});

test("a call that waits on a card when its answer ends is refused afterwards, and stopAll closes everything", async () => {
  const relay = createRelay();
  let release;
  const waited = new Promise((resolve) => (release = resolve));
  const done = [];
  const hooks = { permit: async () => (await waited, { allow: true }), program: async () => (done.push("program"), { ok: true, text: "x" }) };
  const opened = await relay.open({ names: [PROGRAM.name], programs: [PROGRAM], hooks });
  const another = await relay.open({ names: [PROGRAM.name], programs: [PROGRAM], hooks });
  const call = send(opened, { body: rpc(1, "tools/call", { name: "p_blender_get_scene_info", arguments: {} }) });
  await new Promise((resolve) => setTimeout(resolve, 50));
  opened.close();
  release();
  const answered = await call;
  assert.match(answered.json.result.content[0].text, /has ended/);
  assert.deepEqual(done, [], "an ended answer's tool is not run");
  assert.equal(relay.openNow(), 1);
  void another;
  relay.stopAll();
  assert.equal(relay.openNow(), 0);
  assert.equal(relay.listening(), false);
  assert.equal(await relay.open({ names: ["mcp__hermesona__nothing_of_ours"], hooks }), null, "nothing that is not the app's own tool is relayed");
});

test("what each adapter takes: Gemini gets run_command, ChatGPT does not; without the relay nothing of it is told; Codex has it for the thread only", () => {
  const work = { role: "chat", folder: "C:/chat", tools: { web: true, files: true, commands: true, pictures: false }, sites: [{ id: "svc_aaaaaaaaaaaa", name: "Tripo" }], programs: [{ id: "prg_aaaaaaaaaaaa", name: "Blender", tools: [{ name: "get_scene_info", app: PROGRAM.name, description: "d", inputSchema: { type: "object" } }] }] };
  assert.deepEqual(relayWanted(work, true).names, ["mcp__hermesona__run_command", "mcp__hermesona__site_read", "mcp__hermesona__site_press", "mcp__hermesona__site_search", PROGRAM.name]);
  assert.deepEqual(relayWanted(work, false).names, ["mcp__hermesona__site_read", "mcp__hermesona__site_press", "mcp__hermesona__site_search", PROGRAM.name]);
  assert.deepEqual(relayWanted({ ...work, tools: { ...work.tools, commands: false } }, true).names[0], "mcp__hermesona__site_read", "commands off: no run_command");
  assert.deepEqual(withoutRelayed(work, true), { ...work, sites: [], programs: [], tools: { ...work.tools, commands: false } });
  assert.equal(withoutRelayed(work, false).tools.commands, true, "ChatGPT's own commands are its sandbox's, not the relay's");
  const config = codexRelayConfig({ url: "http://127.0.0.1:9/mcp/x", header: RELAY_HEADER, secret: "s", listed: [], close() {} });
  assert.deepEqual(Object.keys(config).sort(), ["mcp_servers.hermesona.default_tools_approval_mode", "mcp_servers.hermesona.http_headers", "mcp_servers.hermesona.required", "mcp_servers.hermesona.startup_timeout_sec", "mcp_servers.hermesona.tool_timeout_sec", "mcp_servers.hermesona.url"]);
  assert.ok(config["mcp_servers.hermesona.tool_timeout_sec"] > 20 * 60, "a card (ten minutes) and a run (ten minutes) fit in one call");
});

test("through the request host: an answer opens the relay with its chat's own hooks, a command runs by the chat's rules and is kept as a line, and the end of the request closes it", () =>
  withWorkspace("relay-host", async (workspace) => {
    const scripted = scriptedAdapter();
    const { service } = workspace.open({ adapters: [scripted.adapter] });
    const relay = createRelay();
    const { host } = hostFor(service, { relay });
    const chat = await readyChat(service, host);
    const ran = [];
    const chatTools = createChatTools({ root: join(workspace.dir, "chats"), policyOf: () => DEFAULT_POLICY, records: service.records, runCommand: async (asked) => (ran.push(asked.command), { state: "completed", exitCode: 0, output: "hello" }) });
    service.requests.useChatWork((conversationId) => ({ role: "chat", folder: chatTools.folderOf(conversationId), tools: { web: true, files: true, commands: true, pictures: false } }));
    host.useChatTools(chatTools.hooksFor);
    const sent = host.send({ conversationId: chat.conversationId, body: "Run echo hello" });
    assert.equal(sent.ok, true, sent.message);
    await ticks();
    const work = scripted.calls.sent.at(-1).work;
    const opened = await work.relay({ names: ["mcp__hermesona__run_command"], programs: [], folder: "" });
    const answered = await send(opened, { body: rpc(1, "tools/call", { name: "run_command", arguments: { command: "echo hello", why: "a check" } }) });
    assert.equal(answered.json.result.isError, undefined, JSON.stringify(answered.json));
    assert.match(answered.json.result.content[0].text, /exit code 0\nhello/);
    assert.deepEqual(ran, ["echo hello"]);
    scripted.acknowledge();
    scripted.content("Done.");
    scripted.complete();
    await host.idle();
    assert.equal(relay.openNow(), 0, "closed when the request ended");
    assert.equal(relay.listening(), false);
    const reply = service.view().current.messages.at(-1);
    assert.deepEqual(reply.used.lines.map((line) => line.kind), ["command"], "kept as a line, as Claude's is");
  }));
