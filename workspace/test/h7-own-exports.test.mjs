// H7, your own setup (D307): the exports the person downloads from claude.ai,
// ChatGPT and the Gemini app. Made-up exports only, written as ZIP files here.

import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deflateRawSync } from "node:zlib";
import test from "node:test";
import { chatgptConversations, claudeConversations, claudeMemories, claudeMemoryFiles, claudeProjects, geminiActivity, kindOf, notesOfMemory } from "../src/imports/exports/formats.mjs";
import { openZip } from "../src/imports/exports/zip.mjs";
import { withWorkspace } from "./support/helpers.mjs";

const scratch = (label) => mkdtempSync(join(tmpdir(), `hermesona-exp-${label}-`));

// A ZIP of the given files, the first stored and the rest deflated.
function zipOf(path, files) {
  const locals = [];
  const central = [];
  let offset = 0;
  Object.entries(files).forEach(([name, content], i) => {
    const raw = Buffer.from(typeof content === "string" ? content : JSON.stringify(content));
    const method = i === 0 ? 0 : 8;
    const data = method === 0 ? raw : deflateRawSync(raw);
    const nameBytes = Buffer.from(name);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x800, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(raw.length, 22);
    local.writeUInt16LE(nameBytes.length, 26);
    locals.push(local, nameBytes, data);
    const entry = Buffer.alloc(46);
    entry.writeUInt32LE(0x02014b50, 0);
    entry.writeUInt16LE(20, 4);
    entry.writeUInt16LE(20, 6);
    entry.writeUInt16LE(0x800, 8);
    entry.writeUInt16LE(method, 10);
    entry.writeUInt32LE(data.length, 20);
    entry.writeUInt32LE(raw.length, 24);
    entry.writeUInt16LE(nameBytes.length, 28);
    entry.writeUInt32LE(offset, 42);
    central.push(entry, nameBytes);
    offset += 30 + nameBytes.length + data.length;
  });
  const cd = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(Object.keys(files).length, 8);
  end.writeUInt16LE(Object.keys(files).length, 10);
  end.writeUInt32LE(cd.length, 12);
  end.writeUInt32LE(offset, 16);
  writeFileSync(path, Buffer.concat([...locals, cd, end]));
  return path;
}

const claudeChats = (extra = []) => [
  {
    uuid: "c-1",
    name: "Lighthouse plan",
    created_at: "2026-11-01T10:00:00Z",
    project_uuid: "p-1",
    chat_messages: [
      { uuid: "m-1", sender: "human", text: "How should the build work?", content: [{ type: "text", text: "How should the build work?" }], created_at: "2026-11-01T10:00:00Z" },
      { uuid: "m-2", sender: "assistant", text: "", content: [{ type: "text", text: "Use npm test." }, { type: "tool_use", name: "x" }], created_at: "2026-11-01T10:00:05Z" },
      ...extra,
    ],
  },
  { uuid: "c-2", name: "", created_at: "2026-11-02T10:00:00Z", chat_messages: [{ uuid: "m-3", sender: "human", text: "password: hunter2hunter2\nand hello", created_at: "2026-11-02T10:00:00Z" }] },
];
const chatgptChat = {
  id: "g-1",
  title: "Trip",
  create_time: 1764500000,
  current_node: "n4",
  mapping: {
    n0: { id: "n0", parent: null, message: { id: "n0", author: { role: "system" }, content: { content_type: "text", parts: ["hidden"] } } },
    n1: { id: "n1", parent: "n0", message: { id: "n1", author: { role: "user" }, create_time: 1764500001, content: { content_type: "text", parts: ["Plan a trip"] } } },
    n2: { id: "n2", parent: "n1", message: { id: "n2", author: { role: "assistant" }, recipient: "browser", content: { content_type: "code", text: "search" } } },
    n3: { id: "n3", parent: "n2", message: { id: "n3", author: { role: "assistant" }, recipient: "all", create_time: 1764500003, metadata: { model_slug: "gpt-x" }, content: { content_type: "text", parts: ["Go north."] } } },
    n3b: { id: "n3b", parent: "n2", message: { id: "n3b", author: { role: "assistant" }, content: { content_type: "text", parts: ["A branch not shown."] } } },
    n4: { id: "n4", parent: "n3", message: { id: "n4", author: { role: "user" }, create_time: 1764500004, content: { content_type: "text", parts: ["Thanks"] } } },
  },
};

test("a ZIP is read without unpacking it, stored and deflated entries alike", () => {
  const path = zipOf(join(scratch("zip"), "a.zip"), { "one.json": [1, 2], "dir/two.json": { a: "b" } });
  const zip = openZip(path);
  try {
    assert.deepEqual(zip.entries.map((e) => e.name), ["one.json", "dir/two.json"]);
    assert.deepEqual(JSON.parse(zip.read("one.json").toString()), [1, 2]);
    assert.deepEqual(JSON.parse(zip.read("dir/two.json").toString()), { a: "b" });
    assert.throws(() => zip.read("dir/two.json", 3), /larger than can be read/);
  } finally {
    zip.close();
  }
  const notZip = join(scratch("zip"), "b.zip");
  writeFileSync(notZip, "hello");
  assert.throws(() => openZip(notZip), /not a ZIP/);
});

test("each export's chats are read as a person sees them: no tool steps, no hidden text, the branch that is shown", () => {
  assert.equal(kindOf("conversations.json", claudeChats()), "claude_conversations");
  assert.equal(kindOf("conversations.json", [chatgptChat]), "chatgpt_conversations");
  const claude = claudeConversations(claudeChats());
  assert.deepEqual(claude[0].messages.map((m) => [m.role, m.text]), [["person", "How should the build work?"], ["ai", "Use npm test."]]);
  assert.equal(claude[0].projectOid, "p-1");
  const [gpt] = chatgptConversations([chatgptChat]);
  assert.deepEqual(gpt.messages.map((m) => [m.role, m.text, m.model]), [["person", "Plan a trip", null], ["ai", "Go north.", "gpt-x"], ["person", "Thanks", null]]);
  const gemini = geminiActivity([{ header: "Gemini Apps", title: "Prompted Hello there", time: "2026-11-03T09:00:00Z", safeHtmlItem: [{ html: "<p>Hi &amp; welcome</p>" }] }]);
  assert.deepEqual(gemini[0].messages.map((m) => m.text), ["Hello there", "Hi & welcome"]);
});

test("claude.ai's memory becomes one note per bullet or paragraph, under its heading, with no secret-looking line", () => {
  const notes = notesOfMemory("**Work context**\n\n- Builds a desktop AI workspace.\n- api_key = sk-abcdefghijklmnopqrstuvwxyz123456\n\nPrefers short answers.");
  assert.deepEqual(notes.map((n) => [n.heading, n.body]), [["Work context", "Builds a desktop AI workspace."], ["Work context", "Prefers short answers."]]);
  const items = claudeMemories([{ conversations_memory: "- Lives in Istanbul.", project_memories: { "p-1": "- The build uses npm test." } }], (oid) => (oid === "p-1" ? "prj_x" : null));
  assert.deepEqual(items.map((i) => [i.person, i.projectId, i.kind, i.label]), [[true, null, "about_you", "claude.ai memory"], [false, "prj_x", "fact", "claude.ai project memory"]]);
});

test("an export comes in on the person's files: chats once, a later export adds only new messages, projects by name, memory to the sorting", async () => {
  await withWorkspace("own-exports", async (workspace) => {
    const { service, db } = workspace.open();
    const records = service.records;
    const at = records.iso();
    records.insert("projects", { id: "prj_lighthouse01", name: "Lighthouse", origin: "local", position: records.nextProjectPosition(), created_at: at, updated_at: at });
    const dir = scratch("in");
    const first = zipOf(join(dir, "conversations-000.zip"), { "conversations.json": claudeChats() });
    const second = zipOf(join(dir, "projects-000.zip"), {
      "projects.json": [{ uuid: "p-1", name: "lighthouse", prompt_template: "Answer briefly.", docs: [] }, { uuid: "p-2", name: "Garden", prompt_template: "Talk about plants.", docs: [{}] }],
      "memories.json": [{ conversations_memory: "- Lives in Istanbul.", project_memories: { "p-2": "- Grows tomatoes." } }],
      "users.json": [{ uuid: "u" }],
    });
    const done = await service.exportImport().bringIn([second, first]);
    assert.equal(done.chats, 2);
    assert.equal(done.projectsMatched, 1, "the project of the same name is used");
    assert.equal(done.projectsMade, 1);
    assert.equal(done.memories, 2);
    assert.deepEqual(done.unknown, ["users.json"]);
    assert.equal(done.hidden, 1);
    const chat = db.get("SELECT c.id, c.project_id, c.title FROM conversations c JOIN provenance p ON p.id = c.provenance_id WHERE p.original_id = 'c-1'");
    assert.equal(chat.project_id, "prj_lighthouse01");
    assert.equal(chat.title, "Lighthouse plan");
    const garden = db.get("SELECT instructions FROM projects WHERE name = 'Garden'");
    assert.equal(garden.instructions, "Talk about plants.");
    assert.equal(db.get("SELECT instructions FROM projects WHERE id = 'prj_lighthouse01'").instructions, "", "a project already here keeps its instructions");
    const other = db.get("SELECT p.name FROM conversations c JOIN projects p ON p.id = c.project_id JOIN provenance v ON v.id = c.provenance_id WHERE v.original_id = 'c-2'");
    assert.equal(other.name, "Claude chats");
    assert.match(db.get("SELECT body FROM messages WHERE body LIKE '%hello%'").body, /^\[A line that looked like a password/);
    assert.deepEqual(done.problems, []);
    assert.equal(db.get("SELECT count(*) AS n FROM memory_imports WHERE source = 'claude_export'").n, 2);
    // A later export of the same chat, grown by one message.
    const later = zipOf(join(dir, "later.zip"), { "conversations.json": claudeChats([{ uuid: "m-9", sender: "human", text: "One more thing", created_at: "2026-11-05T10:00:00Z" }]) });
    const again = await service.exportImport().bringIn([later]);
    assert.deepEqual([again.chats, again.grew, again.already, again.messages], [0, 1, 1, 1]);
    assert.equal(db.get("SELECT count(*) AS n FROM messages WHERE conversation_id = ?", chat.id).n, 3);
    assert.equal(service.exportImport().state().chats.claude_ai, 2);
  });
});

test("ChatGPT's export of late 2026: an archived chat stays archived, its account files are left out, and a group chat is named and not guessed at (D334)", async () => {
  await withWorkspace("own-exports-gpt", async (workspace) => {
    const { service, db } = workspace.open();
    const file = zipOf(join(scratch("gpt"), "chatgpt.zip"), {
      "conversations.json": [chatgptChat, { ...chatgptChat, conversation_id: "g-archived", id: "g-archived", title: "Old plan", is_archived: true }],
      "group_chats.json": { chats: [{ id: "grp", name: "Trip", members: [{ id: "u" }], messages: [{ id: "a", role: "user", text: "Where?" }, { id: "b", role: "user", text: "North." }] }] },
      "user.json": { id: "u", chatgpt_plus_user: true },
      "user_settings.json": [{ user_id: "u", settings: {} }],
      "library_files.json": [{ file_id: "f" }],
      "export_manifest.json": { version: 1 },
      "conversation_summaries.json": [{ x: "y" }],
      "ads.json": {},
    });
    const done = await service.exportImport().bringIn([file]);
    assert.deepEqual([done.chats, done.groupChats, done.leftOut, done.unknown, done.problems], [2, 1, 6, [], []]);
    const chats = db.all("SELECT title, archived_at FROM conversations WHERE provenance_id IS NOT NULL ORDER BY title");
    assert.deepEqual(chats.filter((chat) => chat.archived_at !== null).map((chat) => chat.title), ["Old plan"]);
    assert.equal(db.get("SELECT count(*) AS n FROM messages WHERE body = 'North.'").n, 0);
  });
});

test("claude.ai's export of late 2026: one file per project, memory as files with a header, and account files left out on purpose", () => {
  const memory = { account_uuid: "u", memory_files: [
    { path: "/profile.md", updated_at: "2026-12-01T00:00:00Z", content: "---\nname: Profile\ndescription: about\nsources: []\naliases: []\n---\n\n- Lives by the sea.\n- Codes at night.\n" },
    { path: "/areas/light-house.md", updated_at: "2026-12-02T00:00:00Z", content: "---\nname: Lighthouse\ndescription: d\nsources: []\naliases: [LH]\n---\n\n- The lamp is solar.\n" },
    { path: "/areas/garden.md", updated_at: "2026-12-02T00:00:00Z", content: "---\nname: Garden\n---\n\n- Tomatoes in May.\n" },
  ] };
  assert.equal(kindOf("memories/u.json", memory), "claude_memory_files");
  const items = claudeMemoryFiles(memory, (names) => (names.includes("Lighthouse") ? "prj_light" : null));
  assert.deepEqual(items.map((i) => [i.person, i.projectId, i.kind, i.body]), [[true, null, "about_you", "Lives by the sea."], [true, null, "about_you", "Codes at night."], [false, "prj_light", "fact", "The lamp is solar."], [true, null, "fact", "Garden: Tomatoes in May."]]);
  const project = { uuid: "p", name: "How to use Claude", is_starter_project: true, prompt_template: "", docs: [{}] };
  assert.equal(kindOf("projects/p.json", project), "claude_projects");
  assert.deepEqual(claudeProjects(project).map((p) => [p.name, p.starter]), [["How to use Claude", true]]);
  for (const json of [{ login_events: [] }, { reflections: [] }, { artifacts: [] }, { claude_profile: [] }, { claude_code_cloud: [] }, [{ uuid: "u", email_address: "x" }]]) assert.equal(kindOf("x.json", json), "left_out");
  assert.equal(kindOf("conversations.json", []), "empty");
});

test("review of D307: a time out of range is no time, and a Gemini turn keeps its id when another turn of the day is gone", () => {
  assert.equal(chatgptConversations([{ id: "g", current_node: "a", create_time: 1e17, mapping: { a: { id: "a", parent: null, message: { id: "a", author: { role: "user" }, create_time: 1e17, content: { content_type: "text", parts: ["hi"] } } } } }])[0].messages[0].at, null);
  const entry = (time, words) => ({ header: "Gemini Apps", title: `Prompted ${words}`, time, safeHtmlItem: [] });
  const full = geminiActivity([entry("2026-11-03T09:00:00Z", "one"), entry("2026-11-03T10:00:00Z", "two")])[0].messages;
  const less = geminiActivity([entry("2026-11-03T10:00:00Z", "two")])[0].messages;
  assert.equal(less[0].oid, full[1].oid);
});

test("D362: a ChatGPT chat left on another branch comes in as a chat of its own, and the first stays as it was", async () => {
  await withWorkspace("own-exports-branch", async (workspace) => {
    const { service, db } = workspace.open();
    const node = (id, parent, role, words) => [id, { id, parent, children: [], message: { id, author: { role }, create_time: 1_790_000_000 + Number(id.slice(1)), content: { content_type: "text", parts: [words] } } }];
    const chat = (current) => [{ conversation_id: "c-1", title: "Tower", create_time: 1_790_000_000, current_node: current, mapping: Object.fromEntries([["root", { id: "root", parent: null, children: [], message: null }], node("m1", "root", "user", "How tall?"), node("m2", "m1", "assistant", "Ten metres."), node("m3", "m2", "user", "In feet?"), node("m4", "m3", "assistant", "33 feet."), node("m5", "m2", "user", "In yards?"), node("m6", "m5", "assistant", "11 yards.")]) }];
    const dir = scratch("branch");
    const bring = (current, name) => service.exportImport().bringIn([zipOf(join(dir, name), { "conversations.json": chat(current) })]);
    const chats = () => db.all("SELECT c.id FROM conversations c JOIN provenance p ON p.id = c.provenance_id WHERE p.original_id = 'c-1' ORDER BY c.rowid").map((row) => db.all("SELECT body FROM messages WHERE conversation_id = ? ORDER BY seq", row.id).map((one) => one.body));
    await bring("m2", "a.zip");
    await bring("m4", "b.zip");
    assert.deepEqual(chats(), [["How tall?", "Ten metres.", "In feet?", "33 feet."]], "the same branch grew");
    await bring("m6", "c.zip");
    const both = [["How tall?", "Ten metres.", "In feet?", "33 feet."], ["How tall?", "Ten metres.", "In yards?", "11 yards."]];
    assert.deepEqual(chats(), both);
    await bring("m6", "d.zip");
    await bring("m4", "e.zip");
    assert.deepEqual(chats(), both, "either branch again adds nothing");
  });
});

test("D362: bringing in many chats does not look through every chat again for each one", async () => {
  await withWorkspace("own-exports-many", async (workspace) => {
    const { service, db } = workspace.open();
    const chats = Array.from({ length: 120 }, (_, n) => ({ uuid: "c-" + n, name: "Chat " + n, created_at: "2026-11-01T00:00:00Z", chat_messages: [{ uuid: "m-" + n, sender: "human", text: "Hello " + n, created_at: "2026-11-01T00:00:00Z" }] }));
    const asked = { usual: 0, before: 0 };
    const all = db.all;
    db.all = (sql, ...values) => {
      if (/ORDER BY c\.updated_at DESC, c\.rowid DESC LIMIT 50/.test(sql)) asked.usual += 1;
      if (/JOIN provenance/.test(sql)) asked.before += 1;
      return all(sql, ...values);
    };
    const done = await service.exportImport().bringIn([zipOf(join(scratch("many"), "a.zip"), { "conversations.json": chats })]);
    db.all = all;
    assert.equal(done.chats, 120);
    assert.deepEqual(asked, { usual: 3, before: 1 }, "once for each part of forty, and once for all");
  });
});

test("D362: Gemini's turns are put in the day it was for the person, and one here already under another day is not brought in twice", async () => {
  await withWorkspace("own-exports-day", async (workspace) => {
    const { service, db } = workspace.open();
    // Half past midnight here, whatever this computer's zone is.
    const late = new Date(2026, 10, 4, 0, 30).toISOString();
    const evening = new Date(2026, 10, 3, 23, 30).toISOString();
    const entry = (time, words) => ({ header: "Gemini Apps", title: "Prompted " + words, time, safeHtmlItem: [] });
    assert.deepEqual(geminiActivity([entry(late, "one"), entry(evening, "two")]).map((day) => day.oid).sort(), ["day-2026-11-03", "day-2026-11-04"]);
    const dir = scratch("day");
    const bring = (name, entries) => service.exportImport().bringIn([zipOf(join(dir, name), { "Takeout/My Activity/Gemini Apps/MyActivity.json": entries })]);
    await bring("a.zip", [entry(late, "one")]);
    // As it was brought in before: the same turn under another day.
    db.run("UPDATE provenance SET original_id = 'day-2026-11-02' WHERE source_app = 'gemini'");
    const again = await bring("b.zip", [entry(late, "one"), entry(evening, "two")]);
    assert.deepEqual([again.messages, again.chats], [1, 1]);
    assert.deepEqual(db.all("SELECT body FROM messages ORDER BY body").map((row) => row.body), ["one", "two"]);
    // The same turn twice in one export is one.
    const twice = await bring("c.zip", [entry(evening, "three"), entry(evening, "three")]);
    assert.equal(twice.messages, 1);
  });
});
