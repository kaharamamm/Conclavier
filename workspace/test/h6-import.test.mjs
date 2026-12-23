// H6, your Claude Code chats (D216 to D223): every session brought in as a
// chat of a project, with its steps, results, pictures and helpers; kept up to
// date as Claude Code's files grow; Claude Code's folder only read; the
// original made again from what is kept, byte for byte; a line that looks
// like a key never shown or sent.
//
// Claude Code's folder here is one the test writes, with invented sessions.
// No folder of anybody's is read.

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { appendFileSync, cpSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { restoreCopy } from "../src/imports/claudecode/copy.mjs";
import { HIDDEN_LINE, modelLabel } from "../src/imports/claudecode/importer.mjs";
import { itemsOf } from "../src/imports/claudecode/records.mjs";
import { baseFolder, folderKey } from "../src/imports/claudecode/scan.mjs";
import { stepLine } from "../src/imports/claudecode/steps.mjs";
import { eventually } from "./support/codex.mjs";
import { withWorkspace } from "./support/helpers.mjs";
import { hostFor, scriptedAdapter, ticks } from "./support/scripted-adapter.mjs";

const PNG_A = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
const PNG_B = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
const CWD = "D:\\Games\\Boss";
const SID = "11111111-2222-3333-4444-555555555555";
const SECRET = "api_key = sk-abcdefghijklmnopqrstuvwx";

const fast = { acknowledgeMs: 2_000, idleMs: 5_000, totalMs: 10_000, stopConfirmMs: 500 };
let clock = Date.parse("2026-12-09T10:00:00.000Z");
const at = () => new Date((clock += 1_000)).toISOString();
const base = (extra) => ({ cwd: CWD, sessionId: SID, timestamp: at(), ...extra });
const person = (uuid, content) => base({ type: "user", uuid, origin: { kind: "human" }, message: { role: "user", content } });
const claude = (uuid, content) => base({ type: "assistant", uuid, message: { model: "claude-opus-5-5", role: "assistant", content } });
const result = (uuid, toolUseId, content, isError = false) => base({ type: "user", uuid, toolUseResult: { stdout: "" }, message: { role: "user", content: [{ type: "tool_result", tool_use_id: toolUseId, content, is_error: isError }] } });
const png = (data) => ({ type: "image", source: { type: "base64", media_type: "image/png", data } });
const lines = (records) => `${records.map((record) => (typeof record === "string" ? record : JSON.stringify(record))).join("\n")}\n`;

function sessionRecords() {
  return [
    { type: "permission-mode", permissionMode: "default", sessionId: SID },
    person("u1", [{ type: "text", text: "<system-reminder>Not typed by anybody.</system-reminder>\nThe boss starts too early. Fix it." }, png(PNG_A)]),
    claude("a1", [{ type: "thinking", thinking: "Look at the phase timer.", signature: "sig" }]),
    claude("a2", [{ type: "tool_use", id: "toolu_1", name: "Read", input: { file_path: `${CWD}\\Assets\\Boss.cs` } }]),
    result("r1", "toolu_1", "class Boss {}"),
    claude("a3", [{ type: "tool_use", id: "toolu_2", name: "Bash", input: { command: "npm test\necho done" } }]),
    result("r2", "toolu_2", [{ type: "text", text: "1 failed" }, png(PNG_B)], true),
    claude("a4", [{ type: "tool_use", id: "toolu_3", name: "Agent", input: { description: "find boss phases", subagent_type: "Explore", prompt: "Find where boss phases are set." } }]),
    result("r3", "toolu_3", [{ type: "text", text: "Found it in Boss.cs" }]),
    base({ type: "attachment", uuid: "q1", attachment: { type: "queued_command", prompt: "also check easy mode", origin: { kind: "human" }, commandMode: "prompt" } }),
    base({ type: "attachment", uuid: "q2", attachment: { type: "queued_command", prompt: "<task-notification><summary>Build finished</summary></task-notification>", origin: { kind: "task-notification" }, commandMode: "task-notification" } }),
    claude("a5", [{ type: "text", text: `Fixed: the timer starts at 60% health.\n${SECRET}` }]),
    "{not json",
    { type: "custom-title", customTitle: "Boss phase two timings", sessionId: SID },
    base({ type: "system", subtype: "compact_boundary", content: "Conversation compacted", uuid: "s1" }),
    base({ type: "user", uuid: "c1", isCompactSummary: true, message: { role: "user", content: "Summary: the boss timer was fixed." } }),
    person("u2", [{ type: "text", text: "Thanks. The same picture again:" }, png(PNG_A)]),
    claude("a6", [{ type: "text", text: "You're welcome." }]),
  ];
}

function helperRecords() {
  return [
    base({ type: "user", uuid: "h1", isSidechain: true, message: { role: "user", content: "Find where boss phases are set." } }),
    base({ type: "assistant", uuid: "h2", isSidechain: true, message: { model: "claude-haiku-5-5", content: [{ type: "tool_use", id: "toolu_h1", name: "Grep", input: { pattern: "phase" } }] } }),
    base({ type: "user", uuid: "h3", isSidechain: true, message: { role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_h1", content: "Boss.cs:12" }] } }),
    base({ type: "assistant", uuid: "h4", isSidechain: true, message: { model: "claude-haiku-5-5", content: [{ type: "text", text: "Found it in Boss.cs" }] } }),
  ];
}

// Claude Code's folder, as it lays sessions out, with one session in a
// project folder and one in a scratch folder.
function claudeFolder(dir) {
  const root = join(dir, "claude-projects");
  const folder = join(root, folderKey(CWD));
  mkdirSync(join(folder, SID, "subagents"), { recursive: true });
  const session = join(folder, `${SID}.jsonl`);
  writeFileSync(session, lines(sessionRecords()));
  const helper = join(folder, SID, "subagents", "agent-a1.jsonl");
  writeFileSync(helper, lines(helperRecords()));
  writeFileSync(join(folder, SID, "subagents", "agent-a1.meta.json"), JSON.stringify({ toolUseId: "toolu_3", description: "find boss phases", agentType: "Explore", spawnDepth: 1 }));
  writeFileSync(join(folder, SID, "custom-title.json"), JSON.stringify({ title: "Boss phase two timings" }));
  const scratchCwd = "C:\\Users\\someone\\AppData\\Local\\Temp\\claude\\abc\\scratchpad";
  const scratch = join(root, folderKey(scratchCwd));
  mkdirSync(scratch, { recursive: true });
  writeFileSync(join(scratch, "99999999-0000-0000-0000-000000000000.jsonl"), lines([{ type: "user", uuid: "x1", cwd: scratchCwd, sessionId: "9", timestamp: at(), origin: { kind: "human" }, message: { role: "user", content: "Scratch work." } }]));
  return { root, session, helper };
}

// Every file under a folder, with its fingerprint.
function fingerprints(dir) {
  const out = {};
  const walk = (at) => {
    for (const entry of readdirSync(at, { withFileTypes: true })) {
      const path = join(at, entry.name);
      if (entry.isDirectory()) walk(path);
      else out[path] = `${statSync(path).size}:${createHash("sha256").update(readFileSync(path)).digest("hex")}`;
    }
  };
  walk(dir);
  return out;
}

async function setup(workspace, { before = null } = {}) {
  const claudeAdapter = scriptedAdapter({ id: "claude-code", label: "Claude stand-in", providers: ["anthropic"], routes: ["subscription"], models: [{ model: "opus-big" }], describes: { label: "Claude", provider: "Anthropic", route: "subscription" } });
  const chatgpt = scriptedAdapter({ id: "codex-chat", label: "ChatGPT stand-in", providers: ["openai"], routes: ["subscription"], models: [{ model: "gpt-x" }], describes: { label: "ChatGPT", provider: "OpenAI", route: "subscription" } });
  const { db, service } = workspace.open({ adapters: [claudeAdapter.adapter, chatgpt.adapter], requestLimits: fast });
  const { host } = hostFor(service);
  for (const adapterId of ["claude-code", "codex-chat"]) assert.equal((await host.checkConnection({ id: service.connectionFor({ adapterId }).id })).ok, true);
  const folder = claudeFolder(workspace.dir);
  if (before) before({ db, service });
  const store = join(workspace.dir, "imports", "claude-code");
  const importer = service.useClaudeCodeImport({ root: folder.root, store });
  return { db, service, host, importer, store, claude: claudeAdapter, chatgpt, ...folder };
}

const bringIn = async (service, importer) => {
  const started = service.importClaudeCode();
  assert.equal(started.ok, true, started.message);
  await eventually(() => !importer.running, 10_000, "the import did not end");
};

const conversationOf = (db, path) => db.get("SELECT conversation_id AS id FROM import_sources WHERE path = ?", path).id;

test("a record says what it holds: the person's words without Claude Code's reminders, a queued message, a task's notice, a step", () => {
  const [first] = itemsOf(person("x", [{ type: "text", text: "<system-reminder>hidden</system-reminder>\nHello" }])).filter((item) => item.kind === "person");
  assert.equal(first.text, "Hello");
  const queued = itemsOf({ type: "attachment", attachment: { type: "queued_command", prompt: "also this", origin: { kind: "human" } } });
  assert.deepEqual(queued.map((item) => [item.kind, item.text, item.queued]), [["person", "also this", true]]);
  const notice = itemsOf({ type: "user", origin: { kind: "task-notification" }, message: { content: "<task-notification><summary>Done</summary></task-notification>" } });
  assert.deepEqual(notice.map((item) => [item.kind, item.note, item.text]), [["note", "task", "Done"]]);
  assert.equal(itemsOf({ type: "user", isMeta: true, message: { content: "skill text" } }).length, 0);
  // A command the person ran and what it printed are two notes; a paste's tag is not the person's.
  const ran = itemsOf(person("c", "<command-name>/model</command-name>\n<command-args></command-args>"));
  const printed = itemsOf(person("o", "<local-command-stdout>Set model</local-command-stdout>"));
  assert.deepEqual([...ran, ...printed].filter((item) => item.kind === "note").map((item) => [item.note, item.text]), [["command", "/model"], ["output", "Set model"]]);
  const pasted = itemsOf(person("p", "<pasted_content id=\"9ab5\">\nthe text\n</pasted_content>")).find((item) => item.kind === "person");
  assert.equal(pasted.text, "the text");
  const peer = itemsOf({ type: "user", origin: { kind: "peer" }, message: { content: "<agent-message from=\"ab8d\">\nDone &gt; all</agent-message>" } });
  assert.deepEqual(peer.map((item) => [item.note, item.text]), [["peer", "Done > all"]]);
  const task = itemsOf({ type: "user", origin: { kind: "task-notification" }, message: { content: "<task-notification><summary>A &amp; B &gt; 2</summary></task-notification>" } });
  assert.equal(task[0].text, "A & B > 2");
  assert.equal(stepLine("Read", { file_path: "C:\\Users\\a\\AppData\\Local\\Temp\\claude\\0f\\d1-e2\\scratchpad\\docs\\m.txt" }), "Read scratchpad\\docs\\m.txt");
  assert.equal(stepLine("Edit", { file_path: "D:\\G\\a.cs", old_string: "a\nb", new_string: "a\nb\nc" }, "D:\\G"), "Edited a.cs +3 \u{2212}2");
  assert.equal(stepLine("mcp__claude-in-chrome__navigate", { url: "https://example.com" }), "navigate (claude-in-chrome) https://example.com");
  assert.equal(modelLabel("claude-opus-5-5"), "Opus 5.5");
  assert.equal(modelLabel("claude-sonnet-4-5-20250929"), "Sonnet 4.5");
  assert.equal(baseFolder("D:\\Unity Projects\\Boss\\.claude\\worktrees\\happy"), "D:\\Unity Projects\\Boss");
  assert.equal(baseFolder("C:\\P\\Some-Game-worktrees\\f31"), "C:\\P\\Some-Game");
});

test("what is found is shown before anything is read: each folder into its project, the scratch folders together", () =>
  withWorkspace("h6-imp-preview", async (workspace) => {
    const { service } = await setup(workspace);
    const seen = service.claudeCodePreview();
    assert.equal(seen.sessions, 2);
    assert.deepEqual(seen.projects.map((project) => [project.name, project.sessions, project.other]).sort(), [["Boss", 1, false], ["Other Claude Code folders", 1, true]]);
    assert.equal(service.view().claudeCode.state, "never");
    assert.equal(service.view().projects.length, 0, "nothing is made before the press");
  }));

test("a session comes in whole: messages, steps with results, pictures once each, the helper's own work, notes; secrets hidden; Claude Code's folder untouched; the original made again byte for byte", () =>
  withWorkspace("h6-imp-whole", async (workspace) => {
    const { db, service, importer, root, session, helper, store } = await setup(workspace);
    const before = fingerprints(root);
    const selected = service.view().settings.selectedConversationId;
    await bringIn(service, importer);
    assert.deepEqual(fingerprints(root), before, "Claude Code's folder was not changed");
    assert.equal(service.view().settings.selectedConversationId, selected, "what was open stays open");

    const id = conversationOf(db, session);
    const project = service.view().projects.find((each) => each.name === "Boss");
    assert.ok(project, "a project for the folder");
    const row = project.conversations.find((each) => each.id === id);
    assert.equal(row.title, "Boss phase two timings");
    assert.equal(row.fromClaudeCode, true);
    assert.ok(service.view().projects.some((each) => each.name === "Other Claude Code folders"));

    service.openConversation({ id });
    const current = service.view().current;
    assert.equal(current.imported.from, "Claude Code");
    assert.equal(current.imported.folder, CWD);
    const messages = current.messages;
    assert.deepEqual(
      messages.map((message) => [message.authorKind, message.imported?.kind ?? null]),
      [
        ["person", "person"],
        ["participant", "reply"],
        ["person", "person"],
        ["system", "note"],
        ["participant", "reply"],
        ["system", "note"],
        ["system", "note"],
        ["person", "person"],
        ["participant", "reply"],
      ],
    );
    assert.equal(messages[0].body, "The boss starts too early. Fix it.");
    assert.equal(messages[0].assets.length, 1);
    assert.equal(messages[2].imported.queued, true);
    assert.equal(messages[3].imported.note, "task");
    assert.equal(messages[1].modelLabel, "Opus 5.5");

    const parts = messages[1].imported.parts;
    assert.deepEqual(parts.map((part) => part.kind), ["thinking", "step", "step", "helper"]);
    assert.equal(parts[1].line, "Read Assets\\Boss.cs");
    assert.equal(parts[1].ok, true);
    assert.equal(parts[2].line, "Ran npm test");
    assert.equal(parts[2].ok, false);
    assert.equal(parts[2].pictures.length, 1, "the screenshot sits under its step");
    assert.equal(parts[3].steps, 1);
    assert.equal(service.importedPart({ id: parts[1].id }).text, "class Boss {}");
    assert.equal(service.importedPart({ id: parts[0].id }).text, "Look at the phase timer.");
    const helperParts = service.importedHelper({ id: parts[3].id }).parts;
    assert.deepEqual(helperParts.map((part) => [part.kind, part.line || part.text]), [["asked", "Find where boss phases are set."], ["step", "Searched for \u{201c}phase\u{201d}"], ["text", "Found it in Boss.cs"]]);

    // The key is hidden where it is shown and where it would be sent; the copy keeps it.
    const fixed = messages[4];
    assert.ok(fixed.imported.parts[0].text.includes(HIDDEN_LINE));
    assert.ok(!JSON.stringify(service.view()).includes("sk-abcdefghij"), "the key is nowhere in what the page is given");
    assert.ok(!db.get("SELECT group_concat(body, '|') AS all_ FROM messages").all_.includes("sk-abcdefghij"));

    // One file for each picture, one record of the person's picture used twice.
    const kept = readdirSync(join(store, "pictures"), { recursive: true }).filter((name) => String(name).endsWith(".png"));
    assert.equal(kept.length, 2);
    assert.equal(messages[7].assets[0].id, messages[0].assets[0].id);
    assert.ok(service.assetFile(messages[0].assets[0].id), "the page may be given the picture");

    // The originals, made again from what is kept.
    for (const original of [session, helper]) {
      const source = db.get("SELECT copy_path FROM import_sources WHERE path = ?", original);
      assert.ok(restoreCopy(join(store, "copies", source.copy_path), importer.pictureStore).equals(readFileSync(original)), `${original} is made again byte for byte`);
    }
    assert.ok(readFileSync(session, "utf8").includes(SECRET));
    assert.equal(db.get("SELECT lines_damaged AS n FROM import_sources WHERE path = ?", session).n, 1);
    assert.equal(db.get("SELECT count(*) AS n FROM import_sources WHERE kind = 'file'").n, 2, "the helper's settings and the title file are kept too");
    assert.ok(db.get("SELECT count(*) AS n FROM events WHERE type = 'import.session'").n >= 2);
  }));

test("a session that grew comes in from where it was left, nothing twice; one written over comes in again as a chat of its own", () =>
  withWorkspace("h6-imp-grow", async (workspace) => {
    const { db, service, importer, session, store } = await setup(workspace);
    await bringIn(service, importer);
    const id = conversationOf(db, session);
    const count = () => db.get("SELECT count(*) AS n FROM messages WHERE conversation_id = ?", id).n;
    const had = count();
    // Nothing new: nothing changes.
    await bringIn(service, importer);
    assert.equal(count(), had);
    // A half-written last line waits; once whole, it and what follows come in.
    appendFileSync(session, JSON.stringify(person("u3", "One more thing.")).slice(0, 30));
    await bringIn(service, importer);
    assert.equal(count(), had);
    const whole = readFileSync(session, "utf8");
    writeFileSync(session, `${whole.slice(0, whole.lastIndexOf("\n") + 1)}${lines([person("u3", "One more thing."), claude("a7", [{ type: "text", text: "Done." }])])}`);
    await bringIn(service, importer);
    assert.equal(count(), had + 2);
    service.openConversation({ id });
    assert.deepEqual(service.view().current.messages.slice(-2).map((message) => message.body), ["One more thing.", "Done."]);
    const source = db.get("SELECT copy_path FROM import_sources WHERE path = ?", session);
    assert.ok(restoreCopy(join(store, "copies", source.copy_path), importer.pictureStore).equals(readFileSync(session)), "the copy grew with it");

    // Written over: read again into a new chat; the first stays as it was.
    writeFileSync(session, lines([person("n1", "A different start.")]));
    await bringIn(service, importer);
    const again = conversationOf(db, session);
    assert.notEqual(again, id);
    assert.equal(count(), had + 2);
    assert.equal(db.get("SELECT count(*) AS n FROM messages WHERE conversation_id = ?", again).n, 1);
  }));

test("closed part way through the first time: what is left comes in when the app starts again, and nothing twice", () =>
  withWorkspace("h6-imp-part", async (workspace) => {
    const { db, service, importer, root, store, session } = await setup(workspace);
    assert.equal(service.claudeCodeStatus().state, "never");
    assert.equal(service.importClaudeCode().ok, true);
    importer.stop();
    await eventually(() => !importer.running, 10_000, "the import did not stop");
    assert.equal(service.claudeCodeStatus().state, "part", "the press is kept, though nothing finished");
    // The next start of the app: a new importer on the same workspace carries on.
    const next = service.useClaudeCodeImport({ root, store });
    assert.equal(next.atStart().ok, true);
    await eventually(() => !next.running, 10_000, "the rest did not come in");
    assert.equal(service.claudeCodeStatus().state, "done");
    assert.equal(db.get("SELECT count(*) AS n FROM import_sources WHERE path = ?", session).n, 1);
    assert.equal(db.get("SELECT count(*) AS n FROM conversations WHERE id = ?", conversationOf(db, session)).n, 1);
  }));

test("an empty session makes no chat and no project until something is in it", () =>
  withWorkspace("h6-imp-empty", async (workspace) => {
    const { db, service, importer, session } = await setup(workspace);
    const empty = join(dirname(session), "99999999-0000-0000-0000-000000000000.jsonl");
    writeFileSync(empty, "");
    await bringIn(service, importer);
    assert.equal(db.get("SELECT count(*) AS n FROM import_sources WHERE path = ?", empty).n, 0);
    assert.equal(db.get("SELECT count(*) AS n FROM conversations c WHERE NOT EXISTS (SELECT 1 FROM messages m WHERE m.conversation_id = c.id) AND c.provenance_id IS NOT NULL").n, 0);
    writeFileSync(empty, lines([person("e1", "Now something.")]));
    await bringIn(service, importer);
    assert.equal(db.get("SELECT count(*) AS n FROM messages WHERE conversation_id = ?", conversationOf(db, empty)).n, 1);
  }));

test("a folder already linked to a project brings its sessions there", () =>
  withWorkspace("h6-imp-existing", async (workspace) => {
    let mine = null;
    const { db, service, importer, session } = await setup(workspace, {
      before: ({ db: database, service: svc }) => {
        mine = svc.createProject({ name: "My boss game" }).id;
        database.run("INSERT INTO project_folders (project_id, path, linked_at, updated_at) VALUES (?, ?, ?, ?)", mine, CWD, "2026-12-01T00:00:00.000Z", "2026-12-01T00:00:00.000Z");
      },
    });
    assert.equal(service.claudeCodePreview().projects.find((project) => !project.other).existing, true);
    await bringIn(service, importer);
    assert.equal(db.get("SELECT project_id FROM conversations WHERE id = ?", conversationOf(db, session)).project_id, mine);
    assert.ok(!service.view().projects.some((project) => project.name === "Boss"));
  }));

test("going on in a chat that came in: Claude is given the chat with each step as one line, never the thinking, results or a key; another AI is told it was Claude's", () =>
  withWorkspace("h6-imp-carry", async (workspace) => {
    const { db, service, host, importer, session, claude: claudeAdapter, chatgpt } = await setup(workspace);
    await bringIn(service, importer);
    const id = conversationOf(db, session);
    const sent = await host.submit({ conversationId: id, body: "Now make phase two slower on easy." });
    assert.equal(sent.ok, true, sent.message);
    await eventually(() => claudeAdapter.calls.sent.length === 1, 5_000, "Claude was not asked");
    const given = JSON.stringify(claudeAdapter.calls.sent[0].request);
    assert.ok(given.includes("The boss starts too early. Fix it."));
    assert.ok(given.includes("[step] Read Assets\\\\Boss.cs"));
    assert.ok(given.includes("[step, failed] Ran npm test"));
    assert.ok(given.includes("[helper] Explore \u{b7} find boss phases: Found it in Boss.cs"));
    assert.ok(!given.includes("Look at the phase timer."), "the thinking is not sent");
    assert.ok(!given.includes("class Boss {}"), "an old result is not sent");
    assert.ok(!given.includes("sk-abcdefghij"), "a key is never sent");
    assert.ok(!given.includes("Build finished"), "a note of Claude Code's is not a turn");
    claudeAdapter.acknowledge();
    claudeAdapter.content("Lowered to 0.8.");
    claudeAdapter.complete();
    await ticks(20);

    // The same chat with ChatGPT: Claude's replies are Claude's, not its own.
    const gpt = service.connectionFor({ adapterId: "codex-chat", conversationId: id });
    assert.equal(service.chatWith({ conversationId: id, connectionId: gpt.id }).ok, true);
    const next = await host.submit({ conversationId: id, body: "Check it, please." });
    assert.equal(next.ok, true, next.message);
    await eventually(() => chatgpt.calls.sent.length === 1, 5_000, "ChatGPT was not asked");
    assert.ok(JSON.stringify(chatgpt.calls.sent[0].request).includes("Claude, in Claude Code"));
  }));

test("a reply's Markdown is read into blocks: headings, lists, a table, code kept as written, and a link that is only shown", async () => {
  const { blocksOf, inlineOf } = await import("../renderer/markdown.js");
  const text = ["## The order of work", "", "| Step | What you get |", "|---|:---:|", "| **H1** | A chat \\| with Claude |", "", "- one `two`", "- three", "  - nested", "", "1. first", "2. second", "", "```js", "const a = 1; // **not bold**", "```", "", "> quoted", "", "---", "Plain [the page](https://example.com) and *em*."].join("\n");
  const blocks = blocksOf(text);
  assert.deepEqual(blocks.map((block) => block.type), ["heading", "table", "list", "list", "code", "quote", "rule", "para"]);
  assert.deepEqual([blocks[0].level, blocks[0].text], [2, "The order of work"]);
  assert.deepEqual(blocks[1].head, ["Step", "What you get"]);
  assert.deepEqual(blocks[1].align, [null, "center"]);
  assert.deepEqual(blocks[1].rows, [["**H1**", "A chat | with Claude"]]);
  assert.deepEqual(blocks[2].items.map((item) => [item.text, item.depth]), [["one `two`", 0], ["three", 0], ["\u{2022} nested", 1]]);
  assert.equal(blocks[3].ordered, true);
  assert.deepEqual([blocks[4].lang, blocks[4].text], ["js", "const a = 1; // **not bold**"]);
  assert.deepEqual(inlineOf("a **b** `c*d*` [x](y) \\*z\\* snake_case_name"), [{ text: "a " }, { bold: [{ text: "b" }] }, { text: " " }, { code: "c*d*" }, { text: " " }, { link: [{ text: "x" }], href: "y" }, { text: " *z* snake_case_name" }]);
  // A code fence that never closes keeps the rest as code, and nothing is lost.
  assert.deepEqual(blocksOf("```\nopen").map((block) => [block.type, block.text]), [["code", "open"]]);
});

test("fences with a title, of four marks, or inside a list are code, whole; numbered steps with bullets under them count on (D362)", async () => {
  const { blocksOf, markdownNodes } = await import("../renderer/markdown.js");
  const code = (text) => blocksOf(text).map((block) => [block.type, block.lang ?? null, block.text]);
  assert.deepEqual(code("```c#\nvar a;\n```\nafter"), [["code", "c#", "var a;"], ["para", null, "after"]]);
  assert.deepEqual(code('```js title="a.js"\nlet a;\n```\nafter'), [["code", "js", "let a;"], ["para", null, "after"]]);
  assert.deepEqual(code("````md\n```js\nlet a;\n```\n````\nafter"), [["code", "md", "```js\nlet a;\n```"], ["para", null, "after"]]);
  assert.deepEqual(code("~~~\n```\n~~~~\nafter"), [["code", null, "```"], ["para", null, "after"]]);
  assert.deepEqual(code("```one line``` of code"), [["para", null, "```one line``` of code"]]);

  const steps = ["1. First", "", "   ```py", "   if a*b*c:", "       go()", "   ```", "   then", "   - one", "   - two", "2. Second", "3. Third <b>"].join("\n");
  const [list, ...rest] = blocksOf(steps);
  assert.equal(rest.length, 0);
  assert.deepEqual(list.items[0], { text: "First", depth: 0, more: [{ type: "code", lang: "py", text: "if a*b*c:\n    go()" }, { type: "para", text: "then" }] });
  assert.deepEqual(blocksOf("- ```js\n  let a;\n  ```\n- next")[0].items, [{ text: "", depth: 0, more: [{ type: "code", lang: "js", text: "let a;" }] }, { text: "next", depth: 0 }]);
  // As elements: a stand-in for `h` that keeps what it was given.
  const h = (tag, props, ...children) => ({ tag, props, children: children.flat(Infinity).filter((child) => child !== null) });
  const [ol] = markdownNodes(h, steps);
  assert.deepEqual(ol.children.map((li) => [li.props.class, li.props.value]), [[null, 1], ["md-sub", null], ["md-sub", null], [null, 2], [null, 3]]);
  assert.equal(ol.children[0].children[1].tag, "pre");
  assert.deepEqual(ol.children[4].children, ["Third <b>"], "what looks like markup is text");
  // With nothing under them, a list's items are as they were.
  assert.equal(markdownNodes(h, "4. a\n5. b")[0].props.start, "4");
  assert.deepEqual(markdownNodes(h, "4. a\n5. b")[0].children.map((li) => li.props.value), [null, null]);
});

// ---- the review of the whole app (D362) ----------------------------------------------------

test("D362: a session whose folder moved goes on in the chat it is, in its project; one copied to a second folder is not brought in twice", () =>
  withWorkspace("h6-import-moved", async (workspace) => {
    const { db, service, importer, root, session, store } = await setup(workspace);
    await bringIn(service, importer);
    const id = conversationOf(db, session);
    const project = db.get("SELECT project_id AS id FROM conversations WHERE id = ?", id).id;
    const count = () => ({ ...db.get("SELECT (SELECT count(*) FROM conversations) AS chats, (SELECT count(*) FROM projects) AS projects, (SELECT count(*) FROM messages) AS messages, (SELECT count(*) FROM import_parts) AS parts, (SELECT count(*) FROM import_sources) AS sources") });
    const before = count();
    // Moved, with its folder beside it, and then it grew.
    const moved = join(root, folderKey("E:\\Elsewhere\\Boss"));
    mkdirSync(moved);
    renameSync(session, join(moved, SID + ".jsonl"));
    renameSync(join(dirname(session), SID), join(moved, SID));
    await bringIn(service, importer);
    assert.deepEqual(count(), before, "moved only: nothing new");
    appendFileSync(join(moved, SID + ".jsonl"), lines([person("u9", [{ type: "text", text: "After the move." }])]));
    await bringIn(service, importer);
    assert.deepEqual(count(), { ...before, messages: before.messages + 1 });
    assert.equal(conversationOf(db, join(moved, SID + ".jsonl")), id);
    assert.equal(db.get("SELECT project_id AS id FROM conversations WHERE id = ?", id).id, project, "the chat stays in its project");
    assert.equal(db.get("SELECT body FROM messages WHERE conversation_id = ? ORDER BY seq DESC LIMIT 1", id).body, "After the move.");
    // The folder copied whole: the same session a second time.
    const copied = join(root, folderKey("E:\\Copy\\Boss"));
    cpSync(moved, copied, { recursive: true });
    const copyOf = (path) => restoreCopy(join(store, "copies", db.get("SELECT copy_path FROM import_sources WHERE path = ?", path).copy_path), importer.pictureStore);
    await bringIn(service, importer);
    assert.deepEqual(count(), { ...before, messages: before.messages + 1 }, "a copy adds nothing");
    // Going on in the copy goes on in the chat; the older file adds nothing after that.
    appendFileSync(join(copied, SID + ".jsonl"), lines([person("u10", [{ type: "text", text: "In the copy." }])]));
    await bringIn(service, importer);
    await bringIn(service, importer);
    assert.deepEqual(count(), { ...before, messages: before.messages + 2 });
    // Then the first goes on its own way: a chat of its own.
    appendFileSync(join(moved, SID + ".jsonl"), lines([person("u11", [{ type: "text", text: "Another way." }])]));
    await bringIn(service, importer);
    assert.equal(count().chats, before.chats + 1);
    // A new one in the very first folder, whose kept copy the chat still uses.
    mkdirSync(dirname(session), { recursive: true });
    writeFileSync(session, lines([person("u12", [{ type: "text", text: "Back at the start." }])]));
    await bringIn(service, importer);
    for (const path of [session, join(moved, SID + ".jsonl"), join(copied, SID + ".jsonl")]) assert.ok(copyOf(path).equals(readFileSync(path)), "each has its own copy, whole");
  }));

test("D362: a session copied before the first import comes in once", () =>
  withWorkspace("h6-import-two", async (workspace) => {
    const { db, service, importer, root, session } = await setup(workspace);
    const copied = join(root, folderKey("E:\\Copy\\Boss"));
    cpSync(dirname(session), copied, { recursive: true });
    await bringIn(service, importer);
    assert.equal(db.get("SELECT count(*) AS n FROM import_sources WHERE kind = 'session' AND session_id = ?", SID).n, 1);
  }));

test("D362: a session that grew and was then copied, the copy the newer file, comes in once", () =>
  withWorkspace("h6-import-grown-copy", async (workspace) => {
    const { db, service, importer, root, session } = await setup(workspace);
    await bringIn(service, importer);
    const count = () => ({ ...db.get("SELECT (SELECT count(*) FROM conversations) AS chats, (SELECT count(*) FROM messages) AS messages") });
    const before = count();
    appendFileSync(session, lines([person("u9", [{ type: "text", text: "One more." }])]));
    const copied = join(root, folderKey("E:\\Copy\\Boss"));
    cpSync(dirname(session), copied, { recursive: true });
    const later = new Date(Date.now() + 60_000);
    utimesSync(join(copied, SID + ".jsonl"), later, later);
    await bringIn(service, importer);
    assert.deepEqual(count(), { chats: before.chats, messages: before.messages + 1 });
  }));

test("D362: when a session was written over, its helpers come whole into the new chat, and the first chat keeps its own", () =>
  withWorkspace("h6-import-helpers", async (workspace) => {
    const { db, service, importer, session, helper } = await setup(workspace);
    await bringIn(service, importer);
    const first = conversationOf(db, session);
    const helperParts = (id) => db.get("SELECT count(*) AS n FROM import_parts p JOIN messages m ON m.id = p.message_id WHERE m.conversation_id = ? AND p.helper_of IS NOT NULL", id).n;
    const had = helperParts(first);
    assert.ok(had > 0);
    writeFileSync(session, lines([person("n1", [{ type: "text", text: "Begun again." }]), claude("n2", [{ type: "tool_use", id: "toolu_3", name: "Agent", input: { description: "find boss phases", subagent_type: "Explore", prompt: "Find them." } }])]));
    appendFileSync(helper, lines([base({ type: "assistant", uuid: "h5", isSidechain: true, message: { model: "claude-haiku-5-5", content: [{ type: "text", text: "And in Phase.cs" }] } })]));
    await bringIn(service, importer);
    const second = conversationOf(db, session);
    assert.notEqual(second, first);
    assert.equal(helperParts(first), had, "the first chat is not added to");
    assert.equal(helperParts(second), had + 1, "the new one has all of it");
    assert.equal(conversationOf(db, helper), second);
    // And it is read on from there.
    await bringIn(service, importer);
    assert.equal(helperParts(second), had + 1);
  }));

test("D362: a picture of a chat that was brought in is not taken out of the library", () =>
  withWorkspace("h6-import-picture", async (workspace) => {
    const { db, service, importer } = await setup(workspace);
    await bringIn(service, importer);
    const { id } = db.get("SELECT asset_id AS id FROM import_parts WHERE asset_id IS NOT NULL AND asset_id NOT IN (SELECT asset_id FROM message_assets) LIMIT 1");
    assert.throws(() => service.removeAsset({ id }), /part of a chat you brought in/);
  }));
