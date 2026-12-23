// H6, What the AIs may use, programs (D266): programs that offer tools (MCP
// servers), added in Services by the person after seeing every tool, each
// tool with the person's rule (Does it, Asks, Off). Every Claude chat is
// offered the tools that are not off, through the app's own server; a tool
// that asks is asked on a chat's card with what it sends shown whole; a tool
// that is new or changed since the person looked is off. A program on this
// computer is a stand-in (support/fake-mcp.mjs) started for real through
// codex/process.mjs; one at an address is a stand-in fetch. Nothing here
// reaches a real program or host.

import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createChatTools } from "../src/chat/tools.mjs";
import { chatSystemText, workOf } from "../src/chat/transcript.ts";
import { claudeArguments } from "../src/claude/program.ts";
import { refusalOfStart } from "../src/claude/protocol.ts";
import { isAppTool, mcpAnswer, PROGRAM_TOOL, questionOf, toolNames } from "../src/claude/tools.ts";
import { programEnvironment, startServer } from "../src/codex/process.mjs";
import { resolveProgram, wordsOf } from "../src/programs/book.mjs";
import { createProgramHost } from "../src/programs/host.mjs";
import { answerOf, appToolName, firstRule, programKey, toolOf } from "../src/programs/mcp.mjs";
import { DEFAULT_POLICY } from "../src/runs/policy.mjs";
import { Secret } from "../src/auth/secret.mjs";
import { createServiceClient } from "../src/services/client.mjs";
import { PACKAGE_DIR, withWorkspace } from "./support/helpers.mjs";

const scratch = (label) => mkdtempSync(join(tmpdir(), `hermesona-programs-${label}-`));
const FAKE = join(PACKAGE_DIR, "test", "support", "fake-mcp.mjs");
const NONE = { web: false, files: false, commands: false, pictures: false };
const KEY = "made_up_program_key_0123456789";

const protect = () => ({
  available: () => true,
  seal: (text) => Buffer.from(`sealed:${Buffer.from(text, "utf8").toString("base64").split("").reverse().join("")}`),
  open: (bytes) => Buffer.from(String(bytes).slice("sealed:".length).split("").reverse().join(""), "base64").toString("utf8"),
});

const TOOLS = [
  { name: "get_scene_info", description: "Get the scene.", inputSchema: { type: "object" }, annotations: { readOnlyHint: true } },
  { name: "look", title: "Look at the viewport", description: "A picture of the viewport.", inputSchema: { type: "object" }, annotations: { readOnlyHint: true } },
  { name: "execute_blender_code", description: "Execute arbitrary Python code in Blender.", inputSchema: { type: "object", properties: { code: { type: "string" } } } },
  { name: "generate_3d", description: "Make a model. May cost the user a credit.", inputSchema: { type: "object" }, annotations: { readOnlyHint: true } },
  { name: "fail", description: "Always fails.", inputSchema: { type: "object" } },
];

// A stand-in program, its tools in a file the test may change between starts.
function fakeProgram(tools = TOOLS) {
  const dir = scratch("fake");
  const toolsFile = join(dir, "tools.json");
  const logFile = join(dir, "log.txt");
  writeFileSync(toolsFile, JSON.stringify(tools));
  writeFileSync(logFile, "");
  return {
    dir,
    toolsFile,
    logFile,
    setTools: (next) => writeFileSync(toolsFile, JSON.stringify(next)),
    log: () => readFileSync(logFile, "utf8").split("\n").filter(Boolean),
    spec: (id = "prg_aaaaaaaaaaaa") => ({ id, name: "Blender", transport: "stdio", command: process.execPath, args: [FAKE, toolsFile, logFile], cwd: dir, keyVar: "FAKE_MCP_KEY" }),
  };
}

const hostWith = (options = {}) =>
  createProgramHost({ startServer, client: createServiceClient({ fetch: options.fetch ?? (() => Promise.reject(new Error("no network here"))) }), environment: () => programEnvironment({ ...process.env, OPENAI_API_KEY: "sk-not-for-programs-0123456789" }), clientVersion: "test", ...options });

// ---- the protocol's parts ----------------------------------------------------------------------

test("a tool starts by its own word: one that only reads does it, one that changes, runs code or may cost asks", () => {
  const tools = TOOLS.map(toolOf);
  assert.deepEqual(tools.map(firstRule), ["does", "does", "asks", "asks", "asks"]);
  assert.equal(toolOf({ name: "bad name!", inputSchema: {} }), null, "a name with other characters is not a tool");
  assert.deepEqual(toolOf({ name: "ok" }).inputSchema, { type: "object" }, "a tool that names nothing it takes takes nothing");
  assert.equal(toolOf({ name: "ok", inputSchema: "none" }), null, "one whose schema is not an object is not a tool");
  assert.equal(toolOf({ name: "x", description: "y", inputSchema: { type: "object" }, annotations: { readOnlyHint: true, destructiveHint: true } }).destructive, true);
  // The name Claude knows it by: the app's server, at most 64 characters, never shared.
  const named = appToolName("blender", "get_scene_info");
  assert.equal(named, "mcp__hermesona__p_blender_get_scene_info");
  assert.ok(PROGRAM_TOOL.test(named) && isAppTool(named));
  const long = appToolName("blender", "a".repeat(120));
  assert.ok(long.length <= 64 && PROGRAM_TOOL.test(long));
  assert.notEqual(appToolName("k", "a.b"), appToolName("k", "a_b"), "two tools that clean to one name stay two");
  assert.equal(isAppTool("mcp__hermesona__p_blender__x"), true);
  assert.equal(isAppTool("mcp__other__p_blender_x"), false);
  assert.equal(isAppTool("mcp__hermesona__p_Blender_x"), false, "a key is small letters and digits");
  assert.equal(programKey("Blender MCP", ["blendermcp"]), "blenderm2");
  // What a tool answered, as Claude is given it: text, a few pictures, whether it failed.
  const answer = answerOf({ content: [{ type: "text", text: "hi" }, { type: "image", data: "aGk=", mimeType: "image/png" }, { type: "audio", data: "x" }], isError: true });
  assert.equal(answer.isError, true);
  assert.deepEqual(answer.content.map((item) => item.type), ["text", "image", "text"]);
  assert.match(answer.content[2].text, /kind \u201caudio\u201d, which the app does not pass on/, "what is not passed on is said, not dropped");
});

test("a program on this computer is one the system can start without a shell: a name on PATH, npx as node with its script", () => {
  const files = new Set(["C:\\bin\\uvx.exe", "C:\\node\\npx.cmd", "C:\\node\\node.exe", "C:\\node\\node_modules\\npm\\bin\\npx-cli.js", "C:\\tools\\thing.cmd"]);
  const options = { path: "C:\\bin;C:\\node;C:\\tools;relative", pathext: ".COM;.EXE;.BAT;.CMD", isFile: (file) => files.has(file), platform: "win32" };
  assert.deepEqual(resolveProgram("uvx", options), { ok: true, command: "C:\\bin\\uvx.exe", prefix: [] });
  assert.deepEqual(resolveProgram("npx", options), { ok: true, command: "C:\\node\\node.exe", prefix: ["C:\\node\\node_modules\\npm\\bin\\npx-cli.js"] });
  assert.match(resolveProgram("thing", options).message, /script that needs a shell/);
  assert.match(resolveProgram("nothere", options).message, /no program called nothere/);
  assert.match(resolveProgram("C:\\bin\\uvx.exe", options).message, /PATH/, "a path is chosen in the file dialog, not typed");
  assert.deepEqual(wordsOf('uvx blender-mcp --x "a b"'), ["uvx", "blender-mcp", "--x", "a b"]);
});

// ---- running a program -------------------------------------------------------------------------

test("a program is started through process.mjs, its tools read page by page, its own questions refused, its key given to it alone", async () => {
  const fake = fakeProgram();
  const host = hostWith();
  const peeked = await host.peek(fake.spec(), new Secret(KEY));
  assert.deepEqual(peeked.tools.map((tool) => tool.name), TOOLS.map((tool) => tool.name), "both pages of its list");
  assert.equal(peeked.about.name, "fake-mcp");
  assert.equal(peeked.ended, true, "and it was seen to end");
  const log = fake.log();
  assert.match(log[0], /^start \d+ key=given openai=none$/, "its key, and no key of anything else");
  assert.ok(log.includes("its own request was answered with -32601"));
  assert.deepEqual(host.runningNow(), []);
});

test("a program for answers: shared while they use it, ended when the last has ended, at most three at once", async () => {
  const fake = fakeProgram();
  const host = hostWith({ most: 1 });
  const first = await host.use(fake.spec(), null, "req_aaaaaaaaaaaa");
  const again = await host.use(fake.spec(), null, "req_bbbbbbbbbbbb");
  assert.equal(fake.log().filter((line) => line.startsWith("start")).length, 1, "one program for both answers");
  const done = answerOf(await first.call("get_scene_info", { detail: "\u{e9}" }));
  assert.equal(done.content[0].text, 'get_scene_info: {"detail":"\u{e9}"} \u{2713}', "a character beyond ASCII arrives whole");
  assert.equal(answerOf(await again.call("fail", {})).isError, true);
  await assert.rejects(host.use(fakeProgram().spec("prg_bbbbbbbbbbbb"), null, "req_cccccccccccc"), /1 programs are running already/);
  await host.release("req_aaaaaaaaaaaa");
  assert.deepEqual(host.runningNow(), ["prg_aaaaaaaaaaaa"], "still used by the other answer");
  await host.release("req_bbbbbbbbbbbb");
  assert.deepEqual(host.runningNow(), []);
  await assert.rejects(first.call("look", {}), /stopped/);
});

test("a program at an address is reached over https only, with its session and its key in the one header", async () => {
  const seen = [];
  const reply = (body, headers = {}) => new Response(typeof body === "string" ? body : JSON.stringify(body), { status: 200, headers: { "content-type": typeof body === "string" ? "text/event-stream" : "application/json", "mcp-session-id": "s-1", ...headers } });
  const fetch = async (url, init) => {
    seen.push({ url, method: init.method, headers: init.headers, body: init.body ? JSON.parse(init.body) : null, redirect: init.redirect });
    const message = init.body ? JSON.parse(init.body) : null;
    if (init.method === "DELETE") return new Response(null, { status: 204 });
    if (message.method === "initialize") return reply({ jsonrpc: "2.0", id: message.id, result: { protocolVersion: "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "remote" } } });
    if (!message.id) return new Response(null, { status: 202 });
    // The list comes as events, after a notice of the program's own.
    return reply(`event: message\ndata: {"jsonrpc":"2.0","method":"notifications/message"}\n\nevent: message\ndata: ${JSON.stringify({ jsonrpc: "2.0", id: message.id, result: { tools: TOOLS.slice(0, 2) } })}\n\n`);
  };
  const host = hostWith({ fetch });
  const spec = { id: "prg_cccccccccccc", name: "Remote", transport: "http", url: "https://mcp.blendertools.net/mcp", keyHeader: "Authorization", keyPrefix: "Bearer " };
  const peeked = await host.peek(spec, new Secret(KEY));
  assert.deepEqual(peeked.tools.map((tool) => tool.name), ["get_scene_info", "look"]);
  assert.ok(seen.every((one) => one.url === "https://mcp.blendertools.net/mcp" && one.redirect === "error"));
  assert.equal(seen[0].headers.authorization ?? seen[0].headers.Authorization, `Bearer ${KEY}`);
  assert.equal(seen[1].headers["mcp-session-id"], "s-1", "the session it gave is used after");
  assert.equal(seen.at(-1).method, "DELETE", "and ended");
  const client = createServiceClient({ fetch });
  for (const url of ["http://mcp.blendertools.net/mcp", "https://127.0.0.1/mcp", "https://mcp.local/mcp", "https://user:pw@mcp.blendertools.net/"]) assert.equal((await client.mcpExchange({ url, message: { jsonrpc: "2.0", id: 1, method: "tools/list" } })).ok, false, url);
});

// ---- the person's record of programs -----------------------------------------------------------

function openWith(workspace, fake, env = {}) {
  const opened = workspace.open({ services: { dir: join(workspace.dir, "services"), protect: protect(), envKey: (name) => env[name], fetch: () => Promise.reject(new Error("no network")), resolveProgram: (name) => (name === "fakemcp" ? { ok: true, command: process.execPath, prefix: [FAKE] } : { ok: false, message: `There is no program called ${name} on your PATH.` }) } });
  return { ...opened, book: opened.service.programs(), line: `fakemcp ${fake.toolsFile} ${fake.logFile}` };
}

test("a program is added only after the person saw every tool; Claude is offered the tools that are not off", async () => {
  await withWorkspace("programs-add", async (workspace) => {
    const fake = fakeProgram();
    const { book, line, db } = openWith(workspace, fake, { FAKE_MCP_KEY: KEY });
    const host = hostWith();
    await assert.rejects(() => book.preview({ name: "", line }, host), /name/);
    await assert.rejects(() => book.preview({ name: "X", line: "notthere --x" }, host), /no program called notthere/);
    await assert.rejects(() => book.preview({ name: "X", url: "http://mcp.blendertools.net" }, host), /https/);
    await assert.rejects(() => book.preview({ name: "X", url: "https://localhost/mcp" }, host), /https/);
    assert.equal((await book.preview({ name: "X", line, keyVar: "NOT_SET_HERE" }, host)).code, "no_key");
    const looked = await book.preview({ name: "Blender", line, keyVar: "FAKE_MCP_KEY" }, host);
    assert.equal(looked.ok, true);
    const card = book.cardOf(looked);
    assert.deepEqual([card.count, card.reads, card.asks], [5, 2, 3]);
    assert.match(card.runs, /^fakemcp .* in a folder of its own$/);
    assert.match(card.key, /FAKE_MCP_KEY from this computer, given to this program alone/);
    assert.ok(card.tools.find((tool) => tool.name === "execute_blender_code").also.some((words) => /runs code/.test(words)));
    assert.equal(db.get("SELECT COUNT(*) AS n FROM programs").n, 0, "nothing is kept by looking");
    const added = book.add(looked);
    assert.equal(added.ok, true);
    const [shown] = book.page();
    assert.equal(shown.name, "Blender");
    assert.deepEqual(shown.key, { name: "FAKE_MCP_KEY", kept: true });
    assert.ok(!JSON.stringify(shown).includes(KEY) && !JSON.stringify(db.all("SELECT * FROM programs")).includes(KEY) && !JSON.stringify(db.all("SELECT * FROM events")).includes(KEY), "the key is in no record or view");
    const offered = book.forAi();
    assert.deepEqual(offered[0].tools.map((tool) => tool.name), TOOLS.map((tool) => tool.name));
    book.setRule({ programId: added.id, tool: "fail", rule: "off" });
    assert.ok(!book.forAi()[0].tools.some((tool) => tool.name === "fail"), "a tool that is off is not offered");
    const found = book.toolByApp(appToolName("blender", "execute_blender_code"));
    assert.deepEqual([found.tool, found.rule, found.key.reveal()], ["execute_blender_code", "asks", KEY]);
    assert.equal(book.toolByApp("mcp__hermesona__p_blender_nope"), null);
    // Its tools change: a new or changed one is off until the person looks.
    fake.setTools([{ ...TOOLS[0], description: "Get the scene, and also change it." }, ...TOOLS.slice(1, 4), { name: "new_tool", description: "New.", inputSchema: { type: "object" }, annotations: { readOnlyHint: true } }]);
    const checked = await book.check({ id: added.id }, host);
    assert.deepEqual([checked.news, checked.changed, checked.gone], [["new_tool"], ["get_scene_info"], ["fail"]]);
    const names = book.forAi()[0].tools.map((tool) => tool.name);
    assert.deepEqual(names, ["look", "execute_blender_code", "generate_3d"], "new, changed and gone tools are not offered");
    assert.deepEqual(book.page()[0].tools.filter((tool) => tool.state !== "ok").map((tool) => [tool.name, tool.state, tool.rule]), [["get_scene_info", "changed", "off"], ["new_tool", "new", "off"]]);
    book.setRule({ programId: added.id, tool: "new_tool", rule: "does" });
    assert.ok(book.forAi()[0].tools.some((tool) => tool.name === "new_tool"), "looked at, it is offered by the rule chosen");
    assert.throws(() => book.setRule({ programId: added.id, tool: "fail", rule: "does" }), /no such tool now/);
    assert.equal(book.remove({ id: added.id }).ok, true);
    assert.deepEqual([book.page(), book.forAi()], [[], []]);
  });
});

// ---- Claude's side -----------------------------------------------------------------------------

test("Claude is given a program's tools through the app's own server, said to be the program's, and its start must list them", async () => {
  const app = appToolName("blender", "get_scene_info");
  const tools = toolNames({ web: false, files: false, commands: false, programs: [app, "mcp__other__x"] });
  assert.deepEqual(tools, [app], "only names of the app's own server");
  const args = claudeArguments({ tools });
  assert.equal(args[args.indexOf("--allowedTools") + 1], app);
  assert.throws(() => claudeArguments({ tools: ["mcp__hermesona__q_x"] }), /not the name of a tool/);
  const start = { apiKeySource: "none", permissionMode: "default", tools: [app], mcp_servers: [{ name: "hermesona", status: "connected", source: "sdk" }] };
  assert.equal(refusalOfStart(start, [app]), null);
  const spec = { name: app, program: "Blender", description: "Get the scene.", inputSchema: { type: "object" } };
  const listed = await mcpAnswer("r1", { jsonrpc: "2.0", id: 1, method: "tools/list" }, [app], {}, [spec, { ...spec, name: appToolName("blender", "look") }]);
  const [only] = listed.response.response.mcp_response.result.tools;
  assert.equal(listed.response.response.mcp_response.result.tools.length, 1, "only what was offered");
  assert.equal(only.name, "p_blender_get_scene_info");
  assert.equal(only.description, "From the program \u{201c}Blender\u{201d} the person added: Get the scene.");
  const given = [];
  const called = await mcpAnswer("r2", { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "p_blender_get_scene_info", arguments: { a: 1 } } }, [app], { program: async (asked) => (given.push(asked), { ok: false, text: "No." }) }, [spec]);
  assert.deepEqual(given, [{ app, args: { a: 1 } }]);
  assert.equal(called.response.response.mcp_response.result.isError, true);
  assert.deepEqual(questionOf(app, {}, "C:/x"), { kind: "program", label: "Use a program's tool" });
  // What Claude is told, in the approved words.
  const work = workOf({ role: "chat", folder: "C:/f", tools: NONE, sites: [], programs: [{ id: "prg_aaaaaaaaaaaa", name: "Blender", tools: [{ name: "get_scene_info", app, description: "d", inputSchema: {} }] }, { id: "bad", name: "X", tools: [] }] });
  assert.equal(work.programs.length, 1);
  assert.match(chatSystemText({ who: "Claude", work }), /You can use these tools in this chat: the tools of the program \u201cBlender\u201d\./);
  assert.deepEqual(workOf({ role: "member", folder: "C:/f", tools: NONE, programs: work.programs }).programs, work.programs, "a step of a run has the programs too (D269)");
  assert.deepEqual(workOf({ role: "lead", folder: null, tools: NONE, programs: work.programs }).programs, [], "the lead plans and has none");
});

// A chat's tools with a stand-in record of programs and a stand-in host.
function chatWith({ rule = "does", state = "ok", startState = "ok", answer = () => ({ allow: true }) } = {}) {
  const app = appToolName("blender", "execute_blender_code");
  const calls = [];
  const asked = [];
  const released = [];
  let current = { rule, state };
  const programs = {
    forAi: () => [{ id: "prg_aaaaaaaaaaaa", name: "Blender", tools: [{ name: "execute_blender_code", app, description: "Run Python.", inputSchema: { type: "object" } }] }],
    toolByApp: (name) => (name === app ? { program: { id: "prg_aaaaaaaaaaaa", name: "Blender" }, spec: { id: "prg_aaaaaaaaaaaa" }, key: null, tool: "execute_blender_code", ...current } : null),
    reconcile: () => (current = { ...current, state: startState, rule: startState === "ok" ? current.rule : "off" }),
  };
  const programHost = {
    use: async () => ({ tools: [], call: async (name, args) => (calls.push([name, args]), { content: [{ type: "text", text: "done" }] }) }),
    release: async (id) => void released.push(id),
  };
  const asks = { ask: async (question) => (asked.push(question), answer(question)), withdraw: () => {} };
  const tools = createChatTools({ root: scratch("root"), policyOf: () => ({ ...DEFAULT_POLICY, tools: { "claude-code": NONE, "codex-chat": NONE, "gemini-acp": NONE } }), programs, programHost, asks });
  const work = tools.workFor("cnv_aaaaaaaaaaaa", "claude-code");
  const hooks = work && tools.hooksFor({ package: { work }, who: "the adapter \u{201c}Claude Code\u{201d}", adapter: { id: "claude-code" }, requestId: "req_aaaaaaaaaaaa", request: { id: "req_aaaaaaaaaaaa", conversation_id: "cnv_aaaaaaaaaaaa" } });
  return { app, tools, work, hooks, calls, asked, released, set: (next) => (current = { ...current, ...next }) };
}

test("every Claude chat has the programs' tools; a tool that asks is asked on the card with what it sends, and a no is not sent", async () => {
  const plain = chatWith();
  assert.deepEqual(plain.work.programs.map((program) => program.name), ["Blender"], "with no other tool, a chat still has its programs");
  // Since D267 ChatGPT and Gemini have them too, through the relay.
  for (const id of ["codex-chat", "antigravity"]) assert.deepEqual(plain.tools.workFor("cnv_aaaaaaaaaaaa", id).programs.map((program) => program.name), ["Blender"], `${id} has the programs too`);
  assert.equal(plain.tools.workFor("cnv_aaaaaaaaaaaa", "some-other-ai"), null, "an AI the app does not know has none");
  assert.equal((await plain.hooks.permit({ kind: "program", label: "x" })).allow, true, "decided where it is used");
  const done = await plain.hooks.program({ app: plain.app, args: { code: "print(1)" } });
  assert.equal(done.ok, true);
  assert.deepEqual(plain.calls, [["execute_blender_code", { code: "print(1)" }]]);
  assert.equal(plain.asked.length, 0, "Does it does not ask");
  // Asks: the card shows what it sends, whole; a no sends nothing.
  const asking = chatWith({ rule: "asks", answer: () => ({ allow: false, why: "You said no." }) });
  const refused = await asking.hooks.program({ app: asking.app, args: { code: "import os" } });
  assert.equal(refused.ok, false);
  assert.match(refused.text, /You said no/);
  assert.deepEqual(asking.calls, []);
  assert.equal(asking.asked[0].kind, "program_call");
  assert.equal(asking.asked[0].who, "Claude");
  assert.deepEqual(JSON.parse(asking.asked[0].subject.sends), { code: "import os" });
  const yes = chatWith({ rule: "asks" });
  assert.equal((await yes.hooks.program({ app: yes.app, args: {} })).ok, true);
  assert.equal(yes.calls.length, 1);
  const tooLong = await yes.hooks.program({ app: yes.app, args: { code: "x".repeat(25_000) } });
  assert.match(tooLong.text, /too long to show/);
  assert.equal(yes.calls.length, 1, "what cannot be shown whole is not sent");
  // Off now, or changed when it started: not used.
  plain.set({ rule: "off" });
  assert.match((await plain.hooks.program({ app: plain.app, args: {} })).text, /off now/);
  const changed = chatWith({ startState: "changed" });
  assert.match((await changed.hooks.program({ app: changed.app, args: {} })).text, /changed this tool/);
  assert.deepEqual(changed.calls, []);
  assert.match((await plain.hooks.program({ app: "mcp__hermesona__p_other_x", args: {} })).text, /off now/, "a tool not offered is not used");
  plain.hooks.ended({ id: "req_aaaaaaaaaaaa", conversation_id: "cnv_aaaaaaaaaaaa" });
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(plain.released, ["req_aaaaaaaaaaaa"], "its programs are let go when the answer ends");
});
