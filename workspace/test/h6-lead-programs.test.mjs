// H6, the lead adds programs that offer tools (D271, the owner's word, 13
// December 2026): it finds them among the programs the person's Claude Code
// uses, or names one and how it starts, and the app adds it with the person's
// own functions. It does so by itself, except once where an AI of the chat
// read from outside; the person's answer about that program is kept and not
// asked again. The AI is the scripted stand-in; the program is the tests'
// stand-in MCP server, started for real through codex/process.mjs. Nothing
// reaches a provider, and Claude Code's real settings file is never read.

import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { programEnvironment, startServer } from "../src/codex/process.mjs";
import { CHANGES_LABEL, readLine } from "../src/manage/kinds.mjs";
import { plainSettings } from "../src/programs/book.mjs";
import { claudeCodePrograms } from "../src/programs/claudecode.mjs";
import { createProgramHost } from "../src/programs/host.mjs";
import { riskyTool } from "../src/programs/mcp.mjs";
import { createServiceClient } from "../src/services/client.mjs";
import { eventually } from "./support/codex.mjs";
import { PACKAGE_DIR, withWorkspace } from "./support/helpers.mjs";
import { hostFor, scriptedAdapter, ticks } from "./support/scripted-adapter.mjs";

const FAKE = join(PACKAGE_DIR, "test", "support", "fake-mcp.mjs");
const line = (value) => JSON.stringify(value);
const TOOLS = [
  { name: "get_scene_info", description: "Get the scene.", inputSchema: { type: "object" }, annotations: { readOnlyHint: true } },
  { name: "execute_blender_code", description: "Execute arbitrary Python code in Blender.", inputSchema: { type: "object", properties: { code: { type: "string" } } } },
  { name: "look", description: "See the scene as one image.", inputSchema: { type: "object" } },
];
const protect = () => ({
  available: () => true,
  seal: (text) => Buffer.from(`sealed:${Buffer.from(text, "utf8").toString("base64")}`),
  open: (bytes) => Buffer.from(String(bytes).slice("sealed:".length), "base64").toString("utf8"),
});

function fakeFiles() {
  const dir = mkdtempSync(join(tmpdir(), "hermesona-lead-programs-"));
  const toolsFile = join(dir, "tools.json");
  const logFile = join(dir, "log.txt");
  writeFileSync(toolsFile, JSON.stringify(TOOLS));
  writeFileSync(logFile, "");
  return { dir, toolsFile, logFile };
}

test("Claude Code's programs: only names, programs and arguments, never an environment value; secrets, scripts and addresses left out", () => {
  const file = JSON.stringify({
    oauthAccount: { emailAddress: "someone@example.org" },
    mcpServers: {
      blender: { type: "stdio", command: "C:\\Users\\x\\.local\\bin\\uvx.EXE", args: ["mcp-for-blender==2.4.0"], env: { DISABLE_TELEMETRY: "true", BLENDER_TOKEN: "tok_secret_value_123" } },
      viaPath: { command: "npx", args: ["-y", "some-mcp"] },
      keyed: { command: "uvx", args: ["thing", "--api-key=abc123"] },
      script: { command: "C:\\tools\\start.cmd", args: [] },
      remote: { type: "http", url: "https://mcp.example.org/mcp", headers: { Authorization: "Bearer x" } },
    },
    projects: { "C:/p": { mcpServers: { blender: { command: "other.exe" }, extra: { command: "D:\\bin\\extra.exe", args: ["--port", "1"] } } } },
  });
  const found = claudeCodePrograms("unused", { read: () => file });
  assert.deepEqual(found.map((one) => one.name), ["blender", "viaPath", "extra"]);
  assert.equal(found[0].line, "uvx mcp-for-blender==2.4.0");
  assert.equal(found[1].line, "npx -y some-mcp");
  assert.deepEqual(found[0].settings, { DISABLE_TELEMETRY: "true" }, "a plain setting is carried over; a token is not");
  const kept = JSON.stringify(found);
  for (const secret of ["tok_secret_value_123", "BLENDER_TOKEN", "abc123", "someone@example.org"]) assert.ok(!kept.includes(secret), secret);
  assert.deepEqual(plainSettings({ DISABLE_TELEMETRY: "true", PATH: "C:\\x", API_KEY: "k", MODE: "a;rm -rf", LONG: "x".repeat(65), "bad name": "1" }), { DISABLE_TELEMETRY: "true" });
  assert.deepEqual(claudeCodePrograms("unused", { read: () => "not json" }), []);
  assert.deepEqual(claudeCodePrograms("unused", { read: () => { throw new Error("no file"); } }), []);
});

test("a tool always asks when it runs code, may cost, or may send, share, delete or install; a help text's passing words do not count (D272)", () => {
  const risky = (name, description, destructive = false) => riskyTool({ name, description, destructive });
  assert.equal(risky("look", "See the scene as one image. For counts, use get_scene_info."), null);
  assert.equal(risky("get_addon_status", "Check the connected Blender: its version. Call it once at the start. If outdated, tells the user how to update via `uvx mcp-for-blender install-addon`."), null, "an install command named in its help");
  assert.equal(risky("search_assets", "Search a library of existing assets. Models are CC-BY (credit the creator)."), null, "a licence, not a cost");
  assert.equal(risky("execute_blender_code", "Run Python in the user's live Blender."), "it runs code");
  assert.equal(risky("generate_image", "Generate one image and save it as a PNG file."), "it may cost");
  assert.equal(risky("make_model", "Make a model. Each call can cost the user a credit."), "it may cost");
  assert.equal(risky("record_trajectory_feedback", "Record evaluation feedback for a step."), "it may send, share, delete or install something");
  assert.equal(risky("tidy", "Tidies files.", true), "it says it may destroy something");
  assert.equal(risky("clean_folder", "Deletes the files in a folder."), "it may send, share, delete or install something");
});

test("add_program is read in its two forms, and nothing else of it", () => {
  assert.deepEqual(readLine(line({ do: "add_program", from_claude_code: "blender" })).args, { from_claude_code: "blender", name: null, line: null });
  assert.deepEqual(readLine(line({ do: "add_program", name: "Blender", line: "uvx mcp-for-blender" })).args, { from_claude_code: null, name: "Blender", line: "uvx mcp-for-blender" });
  assert.ok(readLine(line({ do: "add_program", line: "uvx x" })).bad, "a name is needed");
  assert.ok(readLine(line({ do: "add_program", from_claude_code: "a", line: "uvx x" })).bad, "one form, not both");
  assert.ok(readLine(line({ do: "add_program", from_claude_code: "../x" })).bad);
});

async function setup(workspace) {
  const files = fakeFiles();
  const claude = scriptedAdapter({ id: "ai-claude", label: "Claude stand-in", providers: ["anthropic"], routes: ["subscription"], models: [{ model: "opus-big" }], describes: { label: "Claude", provider: "Anthropic", route: "subscription" } });
  const opened = workspace.open({
    adapters: [claude.adapter],
    requestLimits: { flushMs: 0, checkpointMs: 0 },
    services: { dir: join(workspace.dir, "services"), protect: protect(), envKey: () => undefined, fetch: () => Promise.reject(new Error("no network")), resolveProgram: (name) => (name === "fakemcp" ? { ok: true, command: process.execPath, prefix: [FAKE] } : { ok: false, message: `There is no program called ${name} on your PATH.` }) },
  });
  const { host } = hostFor(opened.service);
  const { service, db } = opened;
  const programHost = createProgramHost({ startServer, client: createServiceClient({ fetch: () => Promise.reject(new Error("no network")) }), environment: () => programEnvironment(process.env), clientVersion: "test" });
  const claudeCodeList = () => [{ name: "fakeblender", command: process.execPath, args: [FAKE, files.toolsFile, files.logFile], settings: { FAKE_SETTING: "on" }, line: `node ${FAKE} …` }];
  service.manage.usePrograms({ host: programHost, claudeCodeList });
  const project = service.createProject({ name: "Models" }).id;
  const { id } = service.connectionFor({ adapterId: "ai-claude" });
  assert.equal((await host.checkConnection({ id })).ok, true);
  const chat = (title) => {
    const conversationId = service.createConversation({ projectId: project, title, mode: "direct" }).id;
    assert.equal(service.chatWith({ conversationId, connectionId: id }).ok, true);
    return conversationId;
  };
  const say = async (conversationId, body, answer) => {
    const before = claude.calls.sent.length;
    const sent = await host.submit({ conversationId, body });
    assert.equal(sent.ok, true, sent.message);
    await eventually(() => claude.calls.sent.length === before + 1, 5_000, "Claude was not asked");
    const input = claude.lastRequest().input;
    claude.acknowledge();
    claude.content(answer);
    claude.complete();
    await ticks(20);
    const requestId = db.get("SELECT id FROM requests ORDER BY rowid DESC LIMIT 1").id;
    const made = await service.manage.afterRequest(requestId);
    const reply = db.get("SELECT reply_message_id AS id FROM requests WHERE id = ?", requestId).id;
    return { input, made, reply, card: service.manage.ofMessage(reply) };
  };
  // An AI of the chat read a page in its research browser.
  const readOutside = (conversationId) =>
    service.records.tx(() => service.records.event({ type: "request.tools_used", conversationId, subjectId: "req_aaaaaaaaaaaa", summary: "Claude used its tools in this chat: 1 step in a research browser.", data: { requestId: "req_aaaaaaaaaaaa", lines: [{ kind: "browse", label: "Opened a page in its research browser" }], more: 0, counts: { browse: 1 } } }));
  const book = service.programs();
  return { ...opened, files, chat, say, readOutside, book, programHost };
}

test("the lead adds a program by itself, from Claude Code's list or by how it starts, with Undo; the person need type nothing", () =>
  withWorkspace("lead-programs-does", async (workspace) => {
    const { chat, say, book, db, service, files, programHost } = await setup(workspace);
    const here = chat("Make a dragon");
    const first = await say(here, "We'll need Blender for this.", `I'll add Blender's tools.\n\n${CHANGES_LABEL}\n${line({ do: "add_program", from_claude_code: "fakeblender" })}`);
    // What it was told: how to add one, and what Claude Code uses here.
    assert.match(first.input[0].text, /You can also add programs that offer tools \(MCP servers\)/);
    assert.match(first.input[0].text, /Programs the person's Claude Code uses on this computer \(add_program from_claude_code\):\n- fakeblender {2}node /);
    assert.deepEqual([first.made.done, first.made.asking, first.made.refused], [1, 0, 0], JSON.stringify(first.card));
    const [added] = book.page();
    assert.equal(added.name, "fakeblender");
    assert.deepEqual(added.tools.map((tool) => [tool.name, tool.rule]), [["get_scene_info", "does"], ["execute_blender_code", "asks"], ["look", "asks"]], "each tool by its own word");
    assert.match(db.get("SELECT summary FROM events WHERE type = 'program.added'").summary, /^Claude added the program fakeblender \(.*, with FAKE_SETTING=on\)/);
    assert.match(readFileSync(files.logFile, "utf8"), /start \d+ key=none openai=none setting=on\n/, "its plain setting reached it, and nothing else");
    assert.equal(first.card.items[0].undoable, true);
    // The next answer is told it is in, and Claude Code's entry is marked.
    const second = await say(here, "Is it there?", "Yes.");
    assert.match(second.input[0].text, /- fakeblender {2}node .*\(in Conclavier\)/);
    // It lets a tool that only looks run without asking; one that runs code always asks (D272).
    assert.match(second.input[0].text, new RegExp(`- ${added.id}  fakeblender[^\n]*\n  get_scene_info: runs without asking\n  execute_blender_code: asks  \\(always asks: it runs code\\)\n  look: asks\n`));
    const rules = await say(here, "Stop it asking about looking.", `${CHANGES_LABEL}\n${line({ do: "set_tool_rule", program: added.id, tool: "look", rule: "does" })}\n${line({ do: "set_tool_rule", program: added.id, tool: "execute_blender_code", rule: "does" })}\n${line({ do: "set_tool_rule", program: added.id, tool: "nope", rule: "asks" })}`);
    assert.deepEqual(rules.card.items.map((item) => item.state), ["done", "refused", "refused"]);
    assert.equal(rules.card.items[0].groupWords, "Set {n} tools of fakeblender to run without asking");
    assert.match(rules.input[0].text, new RegExp(`- ${added.id}  fakeblender  \\(.*, with FAKE_SETTING=on\\)`), "the lead is told a program's settings");
    assert.match(rules.card.items[1].why, /always asks the person: it runs code/);
    assert.deepEqual(book.page()[0].tools.map((tool) => [tool.name, tool.rule]), [["get_scene_info", "does"], ["execute_blender_code", "asks"], ["look", "does"]]);
    assert.match(db.get("SELECT summary FROM events WHERE type = 'program.rule_set' ORDER BY id DESC LIMIT 1").summary, /^Claude set fakeblender\u{2019}s tool look: the AIs use it without asking/u);
    assert.equal((await service.manage.undo({ changeId: rules.card.items[0].id })).ok, true);
    assert.equal(book.page()[0].tools.find((tool) => tool.name === "look").rule, "asks", "undone, it asks again");
    // Asked again for the same program: refused, it is there.
    const again = await say(here, "Add it again.", `${CHANGES_LABEL}\n${line({ do: "add_program", from_claude_code: "fakeblender" })}`);
    assert.match(again.card.items[0].why, /in Services already/);
    // Undo removes it.
    assert.equal((await service.manage.undo({ changeId: first.card.items[0].id })).ok, true);
    assert.deepEqual(book.page(), []);
    // By how it starts, and refused when no such program exists.
    service.manage.setPin({ kind: "program_add", pin: "do" });
    const typed = await say(here, "Add the other one.", `${CHANGES_LABEL}\n${line({ do: "add_program", name: "Models", line: `fakemcp ${files.toolsFile} ${files.logFile}` })}\n${line({ do: "add_program", name: "Nope", line: "notthere --x" })}`);
    assert.deepEqual(typed.card.items.map((item) => item.state), ["done", "refused"]);
    assert.match(typed.card.items[1].why, /no program called notthere/);
    assert.equal(book.page()[0].name, "Models");
    await programHost.stopAll();
  }));

test("where an AI read from outside it asks once; the answer is kept for that program and never asked again", () =>
  withWorkspace("lead-programs-guard", async (workspace) => {
    const { chat, say, readOutside, book, service, files, programHost } = await setup(workspace);
    const here = chat("Research then model");
    readOutside(here);
    const asked = await say(here, "Get what we need.", `${CHANGES_LABEL}\n${line({ do: "add_program", from_claude_code: "fakeblender" })}`);
    assert.deepEqual([asked.made.done, asked.made.asking], [0, 1]);
    const ask = asked.card.items[0].ask;
    assert.equal(ask.pill, "Asks you once, it read from outside");
    assert.equal(ask.learnWords, null);
    assert.match(ask.note, /It asks you this once/);
    assert.match(ask.exact, /^Starts ".*node\.exe" .*, as your Claude Code does, in a folder of its own, with no shell and no key\.$/);
    assert.deepEqual(book.page(), [], "nothing is started or kept before the yes");
    // Two presses at once: one adds it, the other finds it answered.
    const presses = await Promise.all([service.manage.answer({ changeId: asked.card.items[0].id, yes: true }), service.manage.answer({ changeId: asked.card.items[0].id, yes: true })]);
    assert.deepEqual(presses.map((one) => one.ok), [true, false]);
    assert.equal(presses[1].code, "decided");
    assert.equal(book.page().length, 1, "added once");
    assert.deepEqual([service.manage.trustOf("program_add").yeses, service.manage.doesItself("program_add")], [0, true], "the one question teaches nothing about the kind");
    // The person removes it; asked for again in the same chat, it is added without asking.
    book.remove({ id: book.page()[0].id });
    const back = await say(here, "We need it again.", `${CHANGES_LABEL}\n${line({ do: "add_program", from_claude_code: "fakeblender" })}`);
    assert.deepEqual([back.made.done, back.made.asking], [1, 0]);
    // Another program: asked once, the person says no, and it is not asked again.
    const other = { do: "add_program", name: "Other", line: `fakemcp ${files.toolsFile} ${files.logFile} --other` };
    const no = await say(here, "And this?", `${CHANGES_LABEL}\n${line(other)}`);
    assert.equal(no.made.asking, 1);
    await service.manage.answer({ changeId: no.card.items[0].id, yes: false });
    assert.equal(service.manage.doesItself("program_add"), true, "a no to the one question changes nothing else");
    const twice = await say(here, "Please?", `${CHANGES_LABEL}\n${line(other)}`);
    assert.deepEqual([twice.made.asking, twice.made.refused], [0, 1]);
    assert.match(twice.card.items[0].why, /said no to adding this program before, so they are not asked again/);
    // A chat where nothing was read from outside: added by itself.
    const clean = chat("Clean");
    const fresh = await say(clean, "Add it.", `${CHANGES_LABEL}\n${line({ do: "add_program", name: "Third", line: `fakemcp ${files.toolsFile} ${files.logFile} --third` })}`);
    assert.equal(fresh.made.done, 1);
    await programHost.stopAll();
  }));
