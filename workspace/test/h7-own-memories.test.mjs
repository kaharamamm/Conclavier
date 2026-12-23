// H7, bringing in the person's own setup (D305): memories from their other
// apps, merged where they say the same, and every disagreement waiting for
// the person. Made-up memories only; the sorting AI is a stand-in.

import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { MORE_WORDS, notesText } from "../src/domain/memory.mjs";
import { createMemoryImports } from "../src/memory/imports.mjs";
import { claudeCodeMemories, folderKey, memorySources, readSortAnswer, rulesLines } from "../src/setup/memories.mjs";
import { mcpAnswer, questionOf, READ_NOTE, toolNames } from "../src/claude/tools.ts";
import { relayWanted } from "../src/relay/wanted.ts";
import { workOf } from "../src/chat/transcript.ts";
import { withWorkspace } from "./support/helpers.mjs";

const scratch = (label) => mkdtempSync(join(tmpdir(), `hermesona-mem-${label}-`));
const memoryFile = (dir, name, { description, type = "project", body = "Body." }) => {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, name), `---\nname: ${name.replace(/\.md$/, "")}\ndescription: ${description}\nmetadata:\n  type: ${type}\n---\n\n${body}\n`);
};

function fakeHome() {
  const home = scratch("home");
  const projects = join(home, ".claude", "projects");
  const own = join(home, "Work", "Lighthouse").replace(/[^A-Za-z0-9]/g, "-");
  memoryFile(join(projects, own, "memory"), "a.md", { description: "The build uses npm test.", body: "Line one.\napi_key = sk-abcdefghijklmnopqrstuvwxyz123456\nLine three." });
  memoryFile(join(projects, own, "memory"), "b.md", { description: "password: hunter2hunter2" });
  memoryFile(join(projects, own, "memory"), "c.md", { description: "Prefers short status lines.", type: "user" });
  writeFileSync(join(projects, own, "memory", "MEMORY.md"), "- index\n");
  memoryFile(join(projects, home.replace(/[^A-Za-z0-9]/g, "-"), "memory"), "d.md", { description: "Works on Windows.", type: "feedback" });
  mkdirSync(join(home, ".claude"), { recursive: true });
  writeFileSync(join(home, ".claude", "CLAUDE.md"), "# Rules\n\n- Never credit an AI\n  in a commit.\n- token: ghp_abcdefghijklmnopqrstuvwxyz0123456789\n\nShort paragraph rule here.\n");
  return home;
}

test("the other apps' memories are read one per file, with no secret-looking line, and the rules files line by line", () => {
  const home = fakeHome();
  assert.deepEqual(memorySources(home), { claudeCode: { notes: 4, folders: 2 }, rules: [{ ai: "claude", name: "CLAUDE.md" }] });
  // The fake files use metadata.type, as Claude Code writes it; the type is read either way.
  const found = claudeCodeMemories(home);
  assert.deepEqual(found.map((one) => one.body).sort(), ["Prefers short status lines.", "The build uses npm test.", "Works on Windows."], "a memory whose description looks secret is not read");
  const build = found.find((one) => one.body === "The build uses npm test.");
  assert.equal(build.fullText, "Line one.\nLine three.");
  assert.equal(build.person, false);
  assert.equal(build.label, "Claude Code memory \u{b7} Lighthouse");
  assert.equal(found.find((one) => one.body === "Prefers short status lines.").person, true, "about the person");
  assert.equal(found.find((one) => one.body === "Works on Windows.").person, true, "the home folder's");
  assert.deepEqual(rulesLines(home).map((line) => line.text), ["Never credit an AI in a commit.", "Short paragraph rule here."]);
});

test("the sorting AI's answer is read strictly", () => {
  const ids = ["i1", "i2", "i3", "n4"];
  assert.equal(readSortAnswer("no json", ids), null);
  assert.deepEqual(readSortAnswer('Here: {"same": [["i1","i2","zz"],["i2","i3"]], "disagree": [["i1","i2"],["i3","n4"],["i3","n4"],["i3"]]}', ids), { same: [["i1", "i2"]], disagree: [["i3", "n4"]] });
});

// A stand-in for the sorting AI: it says which texts are the same and which disagree.
function sorterSaying(same, disagree) {
  const asked = [];
  return {
    asked,
    candidates: () => [{ connection: { id: "con_stand_in_00" }, adapter: { id: "stand-in", label: "Stand-in" }, model: "small", models: ["small", "x-sonnet"], name: "Claude" }],
    async ask(taker, text, options) {
      asked.push({ text, model: options.model });
      const idOf = (words) => /\[(\w+)\] \([^)]*\) (.*)/.exec(text.split("\n").find((line) => line.endsWith(words)) ?? "")?.[1];
      const pairs = (list) => list.map((group) => group.map(idOf).filter(Boolean)).filter((group) => group.length > 1);
      return { said: JSON.stringify({ same: pairs(same), disagree: pairs(disagree) }), tokens: null };
    },
  };
}

test("bringing in merges what is the same, waits on what disagrees and on folders that are not projects, and reads nothing twice", async () => {
  await withWorkspace("own-memories", async (workspace) => {
    const { service, db } = workspace.open();
    const records = service.records;
    const at = records.iso();
    const mine = "mem_mine00000000";
    records.insert("memory_items", { id: mine, scope: "person", project_id: null, conversation_id: null, kind: "about_you", body: "Likes reports short.", written_by: "person", writer_label: null, source_message_id: null, source_conversation_id: null, pinned: 0, state: "kept", replaced_by: null, seen: 0, created_at: at, updated_at: at });
    const project = service.createProject({ name: "Lighthouse" });
    const projectId = project.project?.id ?? project.id;
    const folder = "C:\\Work\\Lighthouse";
    db.run("INSERT INTO project_folders (project_id, path, linked_at, updated_at) VALUES (?, ?, ?, ?)", projectId, folder, at, at);
    const memory = (key, body, { person = false, folder: where = folderKey(folder), full = null, written = "2026-12-01T00:00:00.000Z" } = {}) => ({ source: "claude_code", key, folder: person ? null : where, person, kind: person ? "about_you" : "fact", body, fullText: full, fingerprint: `f-${key}-${body}`, writtenAt: written, label: "Claude Code memory \u{b7} Lighthouse" });
    let memories = [
      memory("a", "Likes reports short.", { person: true }),
      memory("b", "Likes long, detailed reports.", { person: true }),
      memory("c", "Uses Windows 11.", { person: true, written: "2026-11-01T00:00:00.000Z" }),
      memory("d", "Works on Windows 11 machines.", { person: true, written: "2026-12-05T00:00:00.000Z" }),
      memory("e", "The check line is npm test.", { full: "The whole of it." }),
      memory("f", "Another folder's fact.", { folder: "c--elsewhere" }),
      memory("g", "Never credit an AI in a commit.", { person: true }),
    ];
    const rules = [{ source: "rules", ai: "claude", label: "CLAUDE.md, your rules file", text: "Never credit an AI in a commit.", fingerprint: "r1" }];
    const sorter = sorterSaying([["Uses Windows 11.", "Works on Windows 11 machines."]], [["Likes reports short.", "Likes long, detailed reports."]]);
    const imports = createMemoryImports({ db, records, noteTaker: sorter, sources: { memories: () => memories, rules: () => rules } });
    imports.bringIn();
    await imports.whenDone();
    const states = Object.fromEntries(db.all("SELECT source_key, state, note_id, same_as FROM memory_imports").map((row) => [row.source_key, row]));
    assert.equal(states.a.state, "same");
    assert.equal(states.a.note_id, mine, "the same words as a note kept here add a place to it");
    assert.equal(states.b.state, "disagrees");
    assert.equal(states.c.state, "same");
    assert.equal(states.d.state, "brought", "of two that say the same, the newest comes in");
    assert.equal(states.c.note_id, states.d.note_id);
    assert.equal(states.e.state, "brought");
    assert.equal(states.f.state, "waiting_project");
    assert.equal(states.g.state, "same");
    assert.equal(states.g.same_as, "CLAUDE.md, your rules file", "a rules file already says it");
    assert.equal(sorter.asked[0].model, "x-sonnet");
    assert.ok(!sorter.asked.some((one) => one.text.includes("Another folder")), "a folder that is not a project is not sorted");
    assert.deepEqual(imports.sourcesOf(states.d.note_id).length, 2);
    const view = imports.state();
    assert.equal(view.last.state, "done");
    assert.deepEqual([view.last.counts.brought, view.last.counts.disagree, view.waiting.notes], [2, 1, 1]);
    assert.equal(view.conflicts.length, 1);
    assert.deepEqual([view.conflicts[0].left.label, view.conflicts[0].right.text], ["Conclavier, written by you", "Likes long, detailed reports."]);
    const kept = db.all("SELECT body FROM memory_items WHERE state = 'kept'").map((row) => row.body).sort();
    assert.deepEqual(kept, ["Likes reports short.", "The check line is npm test.", "Works on Windows 11 machines."], "nothing that disagrees came in");
    // The whole text of a note, and only where it has one.
    const note = states.e.note_id;
    assert.deepEqual([...imports.withMore([note, mine])], [note]);
    assert.match(imports.fullTextOf(note).text, /The check line is npm test\.\n\nFrom Claude Code memory · Lighthouse:\nThe whole of it\./);

    // The person decides: their own note stays.
    assert.throws(() => imports.decide({ id: view.conflicts[0].id, choice: "maybe" }), /Choose one side/);
    imports.decide({ id: view.conflicts[0].id, choice: "left" });
    assert.equal(db.get("SELECT state FROM memory_imports WHERE source_key = 'b'").state, "declined");
    assert.equal(db.get("SELECT state FROM memory_items WHERE id = ?", mine).state, "kept");
    assert.throws(() => imports.decide({ id: view.conflicts[0].id, choice: "right" }), /decided already/);

    // Again: nothing is read twice; the folder, once a project, is sorted.
    const other = service.createProject({ name: "Elsewhere" });
    db.run("INSERT INTO project_folders (project_id, path, linked_at, updated_at) VALUES (?, ?, ?, ?)", other.project?.id ?? other.id, "C:\\elsewhere", at, at);
    imports.bringIn();
    await imports.whenDone();
    assert.equal(imports.state().last.counts.already, 7);
    assert.equal(db.get("SELECT state FROM memory_imports WHERE source_key = 'f'").state, "brought");
    assert.equal(db.get("SELECT count(*) AS n FROM memory_conflicts").n, 1, "a disagreement is found once");

    // A changed memory is new; with no AI to sort, nothing comes in unsorted.
    memories = [memory("e", "The check line is npm run check.")];
    const none = createMemoryImports({ db, records, noteTaker: { candidates: () => [], ask: async () => ({}) }, sources: { memories: () => memories, rules: () => [] } });
    none.bringIn();
    await none.whenDone();
    assert.equal(none.state().last.state, "not_sorted");
    assert.equal(db.get("SELECT state FROM memory_imports WHERE body = 'The check line is npm run check.'").state, "to_sort");
  });
});

test("the person's own words settle a disagreement, and replace the note it was about", async () => {
  await withWorkspace("own-memories-2", async (workspace) => {
    const { service, db } = workspace.open();
    const records = service.records;
    const at = records.iso();
    records.insert("memory_items", { id: "mem_aiwrote00000", scope: "person", project_id: null, conversation_id: null, kind: "about_you", body: "Commits end with an AI line.", written_by: "ai", writer_label: "Claude", source_message_id: null, source_conversation_id: null, pinned: 0, state: "kept", replaced_by: null, seen: 0, created_at: at, updated_at: at });
    const memories = [{ source: "claude_code", key: "x", folder: null, person: true, kind: "about_you", body: "Commits never name an AI.", fullText: null, fingerprint: "fx", writtenAt: at, label: "Claude Code memory \u{b7} your home folder" }];
    const imports = createMemoryImports({ db, records, noteTaker: sorterSaying([], [["Commits end with an AI line.", "Commits never name an AI."]]), sources: { memories: () => memories, rules: () => [] } });
    imports.bringIn();
    await imports.whenDone();
    const [conflict] = imports.state().conflicts;
    assert.throws(() => imports.decide({ id: conflict.id, choice: "own", text: "  " }), /Write the note/);
    const { noteId } = imports.decide({ id: conflict.id, choice: "own", text: "My commits name no AI." });
    const own = db.get("SELECT * FROM memory_items WHERE id = ?", noteId);
    assert.deepEqual([own.body, own.written_by, own.scope], ["My commits name no AI.", "person", "person"]);
    assert.deepEqual({ ...db.get("SELECT state, replaced_by FROM memory_items WHERE id = 'mem_aiwrote00000'") }, { state: "replaced", replaced_by: noteId });
    assert.equal(db.get("SELECT state FROM memory_imports WHERE source_key = 'x'").state, "declined");
  });
});

test("an AI is told a note has more only where it can read it with read_note", async () => {
  const note = { id: "mem_aaaaaaaaaaaa", kind: "fact", body: "The check line is npm test." };
  assert.match(notesText([{ ...note, more: true }]), new RegExp(MORE_WORDS(note.id).replace(/[()]/g, "\\$&")));
  assert.doesNotMatch(notesText([note]), /read_note/);
  const work = workOf({ role: "chat", folder: "C:/chat", tools: {}, sites: [], programs: [], notes: true });
  assert.equal(work.notes, true);
  assert.equal(workOf({ role: "lead", folder: null, tools: {}, notes: true }).notes, undefined);
  assert.deepEqual(relayWanted(work, true).names, [READ_NOTE]);
  assert.ok(toolNames({ web: false, files: false, commands: false, notes: true }).includes(READ_NOTE));
  assert.equal(questionOf(READ_NOTE, { id: "x" }, "C:/f").kind, "note");
  const read = await mcpAnswer("r", { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "read_note", arguments: { id: note.id } } }, [READ_NOTE], { note: async ({ id }) => ({ ok: true, text: `whole ${id}` }) });
  assert.equal(read.response.response.mcp_response.result.content[0].text, `whole ${note.id}`);
});

test("each check also sorts Conclavier's own new notes: a repeat an AI wrote is replaced, a contradiction is a card, the person's own words are never changed", async () => {
  await withWorkspace("own-memories-3", async (workspace) => {
    const { service, db } = workspace.open();
    const records = service.records;
    const note = (id, body, by, at) => records.insert("memory_items", { id, scope: "person", project_id: null, conversation_id: null, kind: "about_you", body, written_by: by, writer_label: by === "ai" ? "Claude" : null, source_message_id: null, source_conversation_id: null, pinned: 0, state: "kept", replaced_by: null, seen: 0, created_at: at, updated_at: at });
    note("mem_person000001", "Wants answers short.", "person", records.iso());
    const sorter = sorterSaying([["Wants answers short.", "Prefers brief answers."]], [["Runs tests on Linux.", "Runs tests only on Windows."]]);
    const imports = createMemoryImports({ db, records, noteTaker: sorter, sources: { memories: () => [], rules: () => [] } });
    imports.bringIn();
    await imports.whenDone();
    assert.equal(imports.state().last.counts.checked, 1, "the first check reads every note of Conclavier");
    // The note-taker writes two more after the check, and the person one.
    note("mem_aiwrote00001", "Prefers brief answers.", "ai", records.iso());
    note("mem_aiwrote00002", "Runs tests only on Windows.", "ai", records.iso());
    note("mem_person000002", "Runs tests on Linux.", "person", records.iso());
    imports.bringIn();
    await imports.whenDone();
    const view = imports.state();
    assert.equal(view.last.counts.checked, 3, "only what changed since the last check");
    assert.deepEqual({ ...db.get("SELECT state, replaced_by FROM memory_items WHERE id = 'mem_aiwrote00001'") }, { state: "replaced", replaced_by: "mem_person000001" });
    assert.equal(db.get("SELECT state FROM memory_items WHERE id = 'mem_person000001'").state, "kept");
    assert.equal(view.conflicts.length, 1);
    assert.deepEqual([view.conflicts[0].left.text, view.conflicts[0].right.text], ["Runs tests on Linux.", "Runs tests only on Windows."], "what was here first on the left");
    imports.decide({ id: view.conflicts[0].id, choice: "left" });
    assert.deepEqual({ ...db.get("SELECT state, replaced_by FROM memory_items WHERE id = 'mem_aiwrote00002'") }, { state: "replaced", replaced_by: "mem_person000002" });
  });
});

test("review of D307: a memory turned down stays turned down when its file changes, one on a card waits with it, and sorting never replaces a pinned note or one of another place", async () => {
  await withWorkspace("own-memories-4", async (workspace) => {
    const { service, db } = workspace.open();
    const records = service.records;
    const at = records.iso();
    const note = (id, body, extra = {}) => records.insert("memory_items", { id, scope: "person", project_id: null, conversation_id: null, kind: "about_you", body, written_by: "ai", writer_label: "Claude", source_message_id: null, source_conversation_id: null, pinned: 0, state: "kept", replaced_by: null, seen: 0, created_at: at, updated_at: at, ...extra });
    note("mem_keptnote0001", "Works on Linux.", { written_by: "person", writer_label: null });
    note("mem_pinnednote01", "Prefers tea.", { pinned: 1 });
    let fingerprintOf = "v1";
    const memories = () => [
      { source: "claude_code", key: "home/a.md", folder: null, person: true, kind: "about_you", body: "Works only on Windows.", fullText: null, fingerprint: `a-${fingerprintOf}`, writtenAt: at, label: "Claude Code memory" },
      { source: "claude_code", key: "home/b.md", folder: null, person: true, kind: "about_you", body: "Likes tea best.", fullText: null, fingerprint: "b", writtenAt: at, label: "Claude Code memory" },
    ];
    const sorter = sorterSaying([["Prefers tea.", "Likes tea best."]], [["Works on Linux.", "Works only on Windows."]]);
    const imports = createMemoryImports({ db, records, noteTaker: sorter, sources: { memories, rules: () => [] } });
    imports.bringIn();
    await imports.whenDone();
    assert.equal(db.get("SELECT state FROM memory_items WHERE id = 'mem_pinnednote01'").state, "kept", "a pinned note is never replaced by the sorting");
    const [card] = imports.state().conflicts;
    // The file changes while the card waits: the new reading waits with it.
    fingerprintOf = "v2";
    imports.bringIn();
    await imports.whenDone();
    assert.equal(imports.state().conflicts.length, 1);
    assert.deepEqual(db.all("SELECT state FROM memory_imports WHERE source_key = 'home/a.md' ORDER BY rowid").map((row) => row.state), ["disagrees", "disagrees"]);
    imports.decide({ id: card.id, choice: "left" });
    assert.deepEqual(db.all("SELECT state FROM memory_imports WHERE source_key = 'home/a.md' ORDER BY rowid").map((row) => row.state), ["declined", "declined"]);
    // And changes again after the person turned it down: it stays out.
    fingerprintOf = "v3";
    imports.bringIn();
    await imports.whenDone();
    assert.equal(db.all("SELECT state FROM memory_imports WHERE source_key = 'home/a.md' ORDER BY rowid").at(-1).state, "declined");
    assert.equal(db.get("SELECT count(*) AS n FROM memory_items WHERE state = 'kept' AND body = 'Works only on Windows.'").n, 0);
  });
});

test("review of D307: a project's whole memory text is read only in that project", async () => {
  await withWorkspace("own-memories-5", async (workspace) => {
    const { service, db } = workspace.open();
    const records = service.records;
    const at = records.iso();
    const project = service.createProject({ name: "Lighthouse" });
    const projectId = project.project?.id ?? project.id;
    records.insert("memory_items", { id: "mem_personnote01", scope: "person", project_id: null, conversation_id: null, kind: "about_you", body: "Builds with npm.", written_by: "person", writer_label: null, source_message_id: null, source_conversation_id: null, pinned: 0, state: "kept", replaced_by: null, seen: 0, created_at: at, updated_at: at });
    const imports = createMemoryImports({ db, records, noteTaker: sorterSaying([], []), sources: { memories: () => [], rules: () => [] } });
    imports.bringIn({ extra: [{ source: "claude_export", key: "p/0", folder: "claude.ai:x", person: false, projectId, kind: "fact", body: "Builds with npm.", fullText: "The project's whole text.", fingerprint: "p0", writtenAt: at, label: "claude.ai project memory" }] });
    await imports.whenDone();
    assert.equal(db.get("SELECT state FROM memory_imports WHERE source_key = 'p/0'").state, "same");
    assert.equal(imports.fullTextOf("mem_personnote01"), null);
    assert.equal(imports.withMore(["mem_personnote01"]).size, 0);
  });
});

test("D362: a note changed while a check runs is read by the next one, the notes the check brought in are not, and a card keeps no secret", async () => {
  await withWorkspace("own-memories-during", async (workspace) => {
    const { service, db } = workspace.open();
    const records = service.records;
    const conversationId = service.createConversation({ projectId: null, title: "Talk" }).id;
    const note = service.addNote({ conversationId, kind: "about_you", body: "Works in the morning" }).id;
    const sorter = sorterSaying([], [["Works in the evening", "Works only at noon"]]);
    const ask = sorter.ask;
    sorter.ask = async (...given) => {
      if (sorter.asked.length === 0) service.changeNote({ id: note, body: "Works in the evening" });
      return ask(...given);
    };
    const memory = (key, body) => ({ source: "claude_code", key, folder: null, person: true, kind: "about_you", body, fullText: null, fingerprint: key, writtenAt: records.iso(), label: "Claude Code memory" });
    let memories = [memory("a", "Drinks tea")];
    const imports = createMemoryImports({ db, records, noteTaker: sorter, sources: { memories: () => memories, rules: () => [] } });
    imports.bringIn();
    await imports.whenDone();
    imports.bringIn();
    await imports.whenDone();
    assert.equal(imports.state().last.counts.checked, 1, "the changed note, and not the one that came in");
    assert.match(sorter.asked.at(-1).text, /Works in the evening/);
    memories = [memory("b", "Works only at noon")];
    imports.bringIn();
    await imports.whenDone();
    const [card] = imports.state().conflicts;
    assert.throws(() => imports.decide({ id: card.id, choice: "own", text: "password: hunter2hunter2" }), /password/);
    assert.equal(imports.state().conflicts.length, 1, "the card still waits");
  });
});
