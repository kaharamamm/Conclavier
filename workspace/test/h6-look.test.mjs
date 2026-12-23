// H6, every chat like the Claude desktop app (D225 to D227): Claude Code's
// task list followed change by change, each helper's kind and model, how long
// Claude thought; chats already in given the same once, from Conclavier's own
// copies; and every AI told that its reply is shown formatted.
//
// Claude Code's folder here is one the test writes, with invented sessions.

import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { chatSystemText } from "../src/chat/transcript.ts";
import { folderKey } from "../src/imports/claudecode/scan.mjs";
import { actOf, actsOf } from "../src/imports/claudecode/steps.mjs";
import { nextTasks } from "../src/imports/claudecode/tasks.mjs";
import { eventually } from "./support/codex.mjs";
import { withWorkspace } from "./support/helpers.mjs";

const CWD = "D:\\Games\\Boss";
const SID = "22222222-3333-4444-5555-666666666666";
const PLAN = "mcp__ccd_turn__update_plan";
let clock = Date.parse("2026-12-10T10:00:00.000Z");
const at = (seconds = 1) => new Date((clock += seconds * 1_000)).toISOString();
const base = (extra, seconds) => ({ cwd: CWD, sessionId: SID, timestamp: at(seconds), ...extra });
const person = (uuid, text) => base({ type: "user", uuid, origin: { kind: "human" }, message: { role: "user", content: [{ type: "text", text }] } });
const claude = (uuid, content, seconds) => base({ type: "assistant", uuid, message: { model: "claude-opus-5-5", role: "assistant", content } }, seconds);
const result = (uuid, toolUseId, content) => base({ type: "user", uuid, toolUseResult: {}, message: { role: "user", content: [{ type: "tool_result", tool_use_id: toolUseId, content }] } });
const tool = (id, name, input) => ({ type: "tool_use", id, name, input });
const lines = (records) => `${records.map((record) => JSON.stringify(record)).join("\n")}\n`;

function records() {
  return [
    person("u1", "Make phase two start on time and check it."),
    claude("a1", [{ type: "thinking", thinking: "First the timer.", signature: "s" }]),
    claude("a2", [tool("t1", PLAN, { intro: "Fixing it.", items: [{ content: "Find the cause", status: "in_progress" }, { content: "Fix the timing", status: "pending" }, { content: "Run the tests", status: "pending" }], scope: "first_task" })], 12),
    result("r1", "t1", "Plan shown."),
    claude("a3", [tool("t2", "Read", { file_path: `${CWD}\\Boss.cs` })]),
    result("r2", "t2", "class Boss {}"),
    claude("a4", [tool("t3", "Read", { file_path: `${CWD}\\Boss.cs` })]),
    result("r3", "t3", "class Boss {}"),
    claude("a5", [tool("t4", "Agent", { description: "find boss phases", subagent_type: "Explore", model: "sonnet", prompt: "Find them." })]),
    result("r4", "t4", "In Boss.cs"),
    claude("a6", [tool("t5", PLAN, { advance: true })]),
    result("r5", "t5", "ok"),
    claude("a7", [tool("t6", "Edit", { file_path: `${CWD}\\Boss.cs`, old_string: "a", new_string: "b" })]),
    result("r6", "t6", "ok"),
    claude("a8", [tool("t7", PLAN, { done: [2], start: 3 })]),
    result("r7", "t7", "ok"),
    claude("a9", [{ type: "text", text: "Fixed." }]),
    person("u2", "And the easy mode?"),
    claude("b1", [tool("t8", "TodoWrite", { todos: [{ content: "Check easy mode", status: "completed" }] })]),
    result("r8", "t8", "ok"),
    claude("b2", [{ type: "text", text: "Easy mode is fine." }]),
  ];
}

function claudeFolder(dir) {
  const root = join(dir, "claude-projects");
  const folder = join(root, folderKey(CWD));
  mkdirSync(join(folder, SID, "subagents"), { recursive: true });
  const session = join(folder, `${SID}.jsonl`);
  writeFileSync(session, lines(records()));
  writeFileSync(join(folder, SID, "subagents", "agent-x.jsonl"), lines([base({ type: "user", uuid: "h1", isSidechain: true, message: { role: "user", content: "Find them." } }), base({ type: "assistant", uuid: "h2", isSidechain: true, message: { model: "claude-sonnet-5-5", content: [tool("th1", "Grep", { pattern: "phase" })] } })]));
  writeFileSync(join(folder, SID, "subagents", "agent-x.meta.json"), JSON.stringify({ toolUseId: "t4", description: "find boss phases", agentType: "Explore", model: "claude-sonnet-5-5", effort: "high", spawnDepth: 1 }));
  return { root, session };
}

async function imported(workspace) {
  const { db, service } = workspace.open();
  const { root, session } = claudeFolder(workspace.dir);
  const importer = service.useClaudeCodeImport({ root, store: join(workspace.dir, "imports", "claude-code") });
  assert.equal(service.importClaudeCode().ok, true);
  await eventually(() => !importer.running, 10_000, "the import did not end");
  const conversationId = db.get("SELECT conversation_id AS id FROM import_sources WHERE path = ?", session).id;
  const replies = () => db.all("SELECT id FROM messages WHERE conversation_id = ? AND author_kind = 'participant' ORDER BY seq", conversationId).map((row) => importer.partsOf(row.id));
  return { db, service, importer, conversationId, replies };
}

test("a task list follows each change: a new list, advance, done and start, and TodoWrite", () => {
  const list = nextTasks([], PLAN, { items: [{ content: "A", status: "in_progress" }, { content: "B", status: "pending" }, { content: "C", status: "pending" }] });
  assert.deepEqual(list.map((item) => item.state), ["now", "next", "next"]);
  const advanced = nextTasks(list, PLAN, { advance: true });
  assert.deepEqual(advanced.map((item) => item.state), ["done", "now", "next"]);
  assert.deepEqual(list.map((item) => item.state), ["now", "next", "next"], "the earlier list is not changed");
  assert.deepEqual(nextTasks(advanced, PLAN, { done: [2], start: 3 }).map((item) => item.state), ["done", "done", "now"]);
  assert.equal(nextTasks([], PLAN, { advance: true }), null, "nothing to move without a list");
  assert.equal(nextTasks(list, PLAN, {}), null);
  assert.deepEqual(nextTasks([], "TodoWrite", { todos: [{ content: "X", status: "completed" }, { content: "", status: "pending" }] }), [{ text: "X", state: "done" }]);
  assert.equal(nextTasks([], "Read", { items: [] }), null);
});

test("steps are told apart by kind, each file once, in the order they first happened", () => {
  assert.deepEqual(actOf("Read Boss.cs"), { act: "read", target: "Boss.cs" });
  assert.deepEqual(actOf("Edited Boss.cs +3 \u{2212}2"), { act: "edit", target: "Boss.cs" });
  assert.deepEqual(actOf("Read the page https://example.com").act, "page");
  assert.equal(actOf("Searched the web for \u{201c}x\u{201d}").act, "web");
  assert.equal(actOf("Updated the task list").act, "tasks");
  assert.deepEqual(actsOf(["Read a.cs", "Ran npm test", "Read a.cs", "Read b.cs", "Edited a.cs +1 \u{2212}1", "Wrote a.cs (3 lines)", "Updated the task list", "Ran git status"]), [
    { act: "read", n: 2 },
    { act: "run", n: 2 },
    { act: "edit", n: 1 },
  ]);
});

test("a chat that comes in has its task list as it stood after each reply, each helper's kind and model, and how long Claude thought", () =>
  withWorkspace("h6-look-in", async (workspace) => {
    const { replies } = await imported(workspace);
    const [first, second] = replies();
    const thinking = first.find((part) => part.kind === "thinking");
    assert.equal(thinking.seconds, 12, "from the thinking to what came next");
    const tasks = first.filter((part) => part.tasks);
    assert.equal(tasks.length, 1, "one list for the reply, as it stood at its end");
    assert.deepEqual(tasks[0].tasks, [{ text: "Find the cause", state: "done" }, { text: "Fix the timing", state: "done" }, { text: "Run the tests", state: "now" }]);
    assert.deepEqual(second.filter((part) => part.tasks).map((part) => part.tasks), [[{ text: "Check easy mode", state: "done" }]]);
    const helper = first.find((part) => part.kind === "helper");
    assert.deepEqual([helper.type, helper.model, helper.effort], ["Explore", "Sonnet 5.5", "high"], "the kind, model and effort from its own file");
    assert.deepEqual(helper.acts, [{ act: "search", n: 1 }]);
    const steps = first.filter((part) => part.kind === "step");
    assert.deepEqual(steps.map((part) => part.act), ["tasks", "read", "read", "tasks", "edit", "tasks"]);
  }));

test("chats already in are given the new look once, from Conclavier's own copies, with nothing doubled", () =>
  withWorkspace("h6-look-again", async (workspace) => {
    const { db, importer, conversationId, replies } = await imported(workspace);
    const before = JSON.stringify(replies());
    // As a chat brought in before the new look: no details, no task lists.
    db.run("UPDATE import_parts SET detail = NULL");
    db.run("DELETE FROM import_parts WHERE kind = 'note' AND line = 'tasks'");
    db.run("UPDATE settings SET value_json = '0' WHERE key = 'claude_code_look'");
    const plain = replies()[0];
    assert.equal(plain.find((part) => part.kind === "thinking").seconds, null);
    assert.equal(plain.some((part) => part.tasks), false);
    const done = await importer.refreshLook();
    assert.deepEqual(done, { ok: true, sessions: 1, failed: 0 });
    const after = replies();
    assert.equal(after[0].find((part) => part.kind === "thinking").seconds, 12);
    assert.deepEqual(after[0].find((part) => part.tasks).tasks.map((item) => item.state), ["done", "done", "now"]);
    assert.deepEqual(after[0].find((part) => part.kind === "helper").model, "Sonnet 5.5");
    const strip = (value) => JSON.stringify(value).replace(/"id":"prt_[^"]+"/g, "");
    assert.equal(strip(after), strip(JSON.parse(before)), "the same as a chat that came in with the new look");
    assert.deepEqual(await importer.refreshLook(), { ok: true, sessions: 0 }, "once");
    assert.equal(db.get("SELECT count(*) AS n FROM import_parts p JOIN messages m ON m.id = p.message_id WHERE m.conversation_id = ? AND p.line = 'tasks'", conversationId).n, 2);
  }));

test("every AI is told that its reply is shown formatted, in a chat and in a step", () => {
  for (const text of [chatSystemText({ who: "Claude" }), chatSystemText({ who: "Gemini", work: { folder: "D:\\x", tools: { web: false, files: true, commands: false }, role: "member" } })]) {
    assert.match(text, /Your reply is shown formatted: Markdown headings, lists, tables, bold and code blocks are shown as such\. Links are shown but cannot be opened, and pictures in Markdown are not shown\./);
    assert.doesNotMatch(text, /shown as plain text/);
  }
});
