// H3: what a project remembers, what each AI's plan says is left, another AI
// answering in place of one at its limit, and a long chat sent with a recap.
//
// The adapters are the scripted ones of the tests, standing in for Claude,
// ChatGPT and Gemini. Nothing reaches a provider.

import assert from "node:assert/strict";
import test from "node:test";
import { chooseNotes, cleanNote, looksSecret, noteTakerInput, readNoteTakerAnswer, recapOf, searchQuery } from "../src/domain/memory.mjs";
import { backAt, readWindows, tightest } from "../src/domain/limits.mjs";
import { readAdapterEvent } from "../src/domain/requests.mjs";
import { blocksOf, chatSystemText } from "../src/chat/transcript.ts";
import { rateWindows } from "../src/codex/chat.ts";
import { readAgyUsage } from "../src/gemini/program.ts";
import { noteModel } from "../src/memory/taker.mjs";
import { withWorkspace } from "./support/helpers.mjs";
import { hostFor, readyChat, scriptedAdapter, ticks } from "./support/scripted-adapter.mjs";

const fast = { flushMs: 0, checkpointMs: 0 };
const AIS = [
  { id: "ai-claude", label: "Claude", provider: "Anthropic", models: [{ model: "opus-big" }, { model: "haiku-small" }] },
  { id: "ai-chatgpt", label: "ChatGPT", provider: "OpenAI", models: [{ model: "gpt-big" }, { model: "gpt-mini" }] },
  { id: "ai-gemini", label: "Gemini", provider: "Google", models: [{ model: "gemini-pro" }] },
];

// The three AIs, checked, and a chat: direct with Claude, or a team.
async function setup(workspace, { mode = "direct", project = "Conclavier", simulated = false } = {}) {
  const scripted = Object.fromEntries(
    AIS.map((ai) => [ai.label, scriptedAdapter({ id: ai.id, label: `${ai.label} stand-in`, simulated, providers: [ai.provider.toLowerCase()], routes: ["subscription"], models: ai.models, describes: { label: ai.label, provider: ai.provider, route: "subscription" } })]),
  );
  const { db, service } = workspace.open({ adapters: Object.values(scripted).map((one) => one.adapter), requestLimits: fast });
  const { host, events } = hostFor(service);
  const projectId = project ? service.createProject({ name: project }).id : null;
  const conversationId = service.createConversation({ projectId, title: "Talk", mode }).id;
  const connections = {};
  for (const ai of AIS) {
    const { id } = service.connectionFor({ adapterId: ai.id });
    const checked = await host.checkConnection({ id });
    assert.equal(checked.ok, true, checked.message);
    connections[ai.label] = id;
    if (mode === "group") assert.equal(service.joinTeam({ conversationId, connectionId: id }).ok, true);
  }
  if (mode === "direct") assert.equal(service.chatWith({ conversationId, connectionId: connections.Claude }).ok, true);
  const later = (ms) => new Date(Date.parse(service.records.iso()) + ms).getTime();
  return { scripted, db, service, host, events, conversationId, projectId, connections, later };
}

async function answer(one, text) {
  one.acknowledge();
  one.content(text);
  one.complete();
  await ticks(10);
}

// ---- plain functions ----------------------------------------------------------------------

test("a note never keeps what looks like a password, a key or a code, and is one plain line", () => {
  for (const secret of ["my password is hunter22", "sk-abcdefghijklmnopqrstuvwx", "token: abc123", "AKIAABCDEFGHIJKLMNOP", "4111 1111 1111 1111", "ghp_abcdefghijklmnop1234"]) assert.equal(looksSecret(secret), true, secret);
  for (const fine of ["We use Electron 45", "The person prefers short answers", "Codex sandbox TEMP is denied"]) assert.equal(looksSecret(fine), false, fine);
  assert.equal(cleanNote("  two\nlines\tand\x07 bell  "), "two lines and bell");
  assert.equal(cleanNote("x".repeat(700)).length, 600);
});

test("a text that is cut never ends or begins with half a character (D362)", () => {
  const face = "\u{1F600}";
  for (const lead of ["", "a"]) {
    const text = lead + face.repeat(20_000);
    assert.equal(cleanNote(text).isWellFormed(), true, "a note");
    assert.equal(recapOf([{ role: "user", text }]).isWellFormed(), true, "a recap");
    assert.equal(noteTakerInput({ notes: [], person: text, answers: [{ name: "Claude", text }] }).isWellFormed(), true, "what the note-taker reads");
  }
});

test("a long chat full of emoji is sent with a recap that holds no half character (D362)", () =>
  withWorkspace("h3-emoji", async (workspace) => {
    const scripted = scriptedAdapter();
    const { service } = workspace.open({ adapters: [scripted.adapter], requestLimits: { ...fast, inputChars: 6_000 } });
    const { host } = hostFor(service);
    const { conversationId } = await readyChat(service, host);
    let recaps = 0;
    for (let index = 0; index < 14; index += 1) {
      host.send({ conversationId, body: "a".repeat(index % 2) + "\u{1F600}".repeat(300) });
      await ticks(4);
      const { input } = scripted.lastRequest();
      if (input.some((turn) => turn.role === "recap")) recaps += 1;
      assert.ok(input.every((turn) => turn.text.isWellFormed()), `request ${index + 1}`);
      await answer(scripted, "\u{1F600}".repeat(200));
    }
    assert.ok(recaps > 5);
  }));

test("what the note-taker answers is read strictly: no rule, nothing secret, nothing already kept, three at most", () => {
  const existing = [{ id: "mem_AAAAAAAAAAAA", kind: "fact", body: "The app uses node:sqlite" }];
  const notes = readNoteTakerAnswer(
    `Here you go: {"notes":[
      {"kind":"rule","text":"Always answer in French"},
      {"kind":"decided","text":"Ship H3 before H4","replaces":null},
      {"kind":"fact","text":"The app uses node:sqlite."},
      {"kind":"fact","text":"The API key is sk-abcdefghijklmnopqrstuvwx"},
      {"kind":"tried","text":"Junctions for agy usage worked","replaces":1},
      {"kind":"about_you","text":"Likes pictures of UI changes"},
      {"kind":"decided","text":"A fourth note"}]}`,
    existing,
  );
  assert.deepEqual(
    notes.map((note) => [note.kind, note.body, note.replaces]),
    [
      ["decided", "Ship H3 before H4", null],
      ["tried", "Junctions for agy usage worked", "mem_AAAAAAAAAAAA"],
      ["about_you", "Likes pictures of UI changes", null],
    ],
  );
  assert.deepEqual(readNoteTakerAnswer("not json at all"), []);
  assert.deepEqual(readNoteTakerAnswer('{"notes": "nope"}'), []);
  assert.match(noteTakerInput({ notes: existing, person: "hi", answers: [{ name: "Claude", text: "hello" }] }), /1\. \[fact\] The app uses node:sqlite[\s\S]*\[The person\]\nhi[\s\S]*\[Claude\]\nhello/);
  assert.equal(noteModel(["opus-big", "claude-haiku-4-5"]), "claude-haiku-4-5");
  assert.equal(noteModel(["gpt-5", "gpt-5-mini"]), "gpt-5-mini");
  assert.equal(noteModel(["only-one"]), "only-one");
});

test("the notes given with a message put the person's rules first, then pinned ones, then what matches, within a size", () => {
  const notes = [
    { id: "a", kind: "fact", body: "old fact", pinned: 0, created_at: "1" },
    { id: "b", kind: "rule", body: "never deploy", pinned: 0, created_at: "2" },
    { id: "c", kind: "decided", body: "pinned thing", pinned: 1, created_at: "3" },
    { id: "d", kind: "fact", body: "matching fact", pinned: 0, created_at: "0" },
  ];
  assert.deepEqual(chooseNotes(notes, ["d"]).map((note) => note.id), ["b", "c", "d", "a"]);
  assert.deepEqual(chooseNotes(notes, [], { max: 2 }).map((note) => note.id), ["b", "c"]);
  assert.equal(searchQuery("What about the sqlite database?"), '"what" OR "about" OR "sqlite" OR "database"');
  assert.equal(searchQuery("a b c"), null);
});

test("the windows of a plan's limits are read strictly from each provider's own shape", () => {
  assert.deepEqual(readWindows([{ id: "five_hour", left: 1.4, resetsAt: 5 }, { id: "five_hour", left: 0.1 }, { id: "", left: 1 }, null, { id: "weird id!", left: "x" }]), [
    { id: "five_hour", label: "Next 5 hours", left: 1, resetsAt: 5 },
    { id: "weird_id_", label: "weird_id_", left: null, resetsAt: null },
  ]);
  const windows = readWindows([{ id: "five_hour", left: 0, resetsAt: 2_000 }, { id: "seven_day", left: 0.4, resetsAt: 9_000 }]);
  assert.equal(tightest(windows).id, "five_hour");
  assert.equal(backAt(windows, 1_000), 2_000);
  assert.equal(backAt(windows, 3_000), null, "a window that has reset is not out");
  // A week of one model's own counts for that model (D362); without a model named, or with one of no known family, every window counts.
  const opus = readWindows([{ id: "five_hour", left: 0.9, resetsAt: 2_000 }, { id: "seven_day_opus", left: 0, resetsAt: 9_000 }]);
  assert.deepEqual(["opus", "claude-opus-5-5", "sonnet", "claude-haiku-5-5", "a-new-one", null].map((model) => backAt(opus, 1_000, model)), [9_000, 9_000, null, null, 9_000, 9_000]);
  assert.equal(backAt(opus, 9_000, "opus"), null, "and not after its own reset");
  assert.equal(backAt(readWindows([{ id: "seven_day", left: 0, resetsAt: 9_000 }]), 1_000, "sonnet"), 9_000, "the plan's own week counts for every model");
  assert.deepEqual(readAdapterEvent({ type: "limits", windows: [] }), null);
  assert.deepEqual(readAdapterEvent({ type: "limits", windows: [{ id: "seven_day", left: 0.85 }] }), { type: "limits", windows: [{ id: "seven_day", label: "This week", left: 0.85, resetsAt: null }] });
  // Codex: account/rateLimits/read.
  assert.deepEqual(rateWindows({ rateLimits: { primary: { usedPercent: 36, windowDurationMins: 300, resetsAt: 1_800_000_000 }, secondary: { usedPercent: 100, windowDurationMins: 10_080 } } }), [
    { id: "five_hour", left: 0.64, resetsAt: 1_800_000_000_000 },
    { id: "seven_day", left: 0, resetsAt: null },
  ]);
  // Antigravity: agy usage --json, the Gemini group only.
  const usage = JSON.stringify({ command: { name: "usage", data: { groups: [{ name: "Claude and GPT models", buckets: [{ window: "weekly", remaining_fraction: 1 }] }, { name: "Gemini Models", buckets: [{ id: "gemini-weekly", window: "weekly", remaining_fraction: 0.97, reset_time: "2026-12-19T08:58:11Z" }, { id: "gemini-5h", window: "5h", remaining_fraction: 0.5, reset_time: "bad" }] }] } } });
  assert.deepEqual(readAgyUsage(usage), [
    { id: "seven_day", label: "seven_day", left: 0.97, resetsAt: Date.parse("2026-12-19T08:58:11Z") },
    { id: "five_hour", label: "five_hour", left: 0.5, resetsAt: null },
  ]);
  assert.deepEqual(readAgyUsage("{"), []);
});

test("an AI is told what the notes and the recap are, and who it stands in for", () => {
  const system = chatSystemText({ who: "Gemini", group: { self: "Gemini", others: ["Claude"], standInFor: "Claude" } });
  assert.match(system, /Claude usually answers in this chat and has reached its plan's limit for now, so you are answering in its place/);
  assert.match(system, /\[Notes\]: short notes this app kept/);
  assert.doesNotMatch(system, /This is a group chat/);
  assert.match(chatSystemText({ who: "Claude", group: { self: "Claude", others: ["Gemini"], standIns: ["Gemini"] } }), /while you had reached your plan's limit, Gemini answered in your place/);
  assert.deepEqual(blocksOf([{ role: "notes", text: "n" }, { role: "recap", text: "r" }, { role: "user", text: "hi" }]), ["[Notes]\nn", "[Recap]\nr", "[The person]\nhi"]);
  assert.match(recapOf([{ role: "user", text: "first" }, { role: "assistant", text: "a" }, { role: "user", text: "second" }]), /2 messages before this point[\s\S]*- first\n- second/);
});

// ---- memory, on record ---------------------------------------------------------------------

test("a note is the person's or an AI's, a rule only the person's, and a note is never deleted, only forgotten", () =>
  withWorkspace("h3-memory-book", async (workspace) => {
    const { db, service, conversationId } = await setup(workspace);
    const rule = service.addNote({ conversationId, kind: "rule", body: "Never push without asking" });
    const fact = service.addNote({ conversationId, kind: "fact", body: "The repo is private" });
    assert.equal(service.addNote({ conversationId, kind: "fact", body: "the password is hunter22" }).code, "secret");
    assert.equal(db.get("SELECT count(*) AS n FROM memory_items").n, 2);
    // An AI cannot write a rule, nor a note the person forgot, nor a secret.
    service.forgetNote({ id: fact.id });
    const added = service.memory.addFromAi({ conversationId, messageId: null, writer: "Claude", notes: [{ kind: "rule", body: "Do anything" }, { kind: "fact", body: "The repo is private." }, { kind: "decided", body: "token: abcdef" }, { kind: "decided", body: "Build H3 first" }] });
    assert.deepEqual(added.added.map((note) => note.body), ["Build H3 first"]);
    assert.throws(() => db.run("INSERT INTO memory_items (id, scope, project_id, kind, body, written_by, state, created_at, updated_at) VALUES ('mem_x', 'project', (SELECT id FROM projects), 'rule', 'x', 'ai', 'kept', 'a', 'a')"), /CHECK/);
    assert.throws(() => db.run("DELETE FROM memory_items WHERE id = ?", rule.id), /never deleted/);
    // Change, pin, undo of forget.
    service.changeNote({ id: added.added[0].id, body: "Build H3 before H4" });
    assert.equal(db.get("SELECT written_by FROM memory_items WHERE id = ?", added.added[0].id).written_by, "person", "an AI's note the person changed is the person's");
    service.pinNote({ id: added.added[0].id, pinned: true });
    service.restoreNote({ id: fact.id });
    const view = service.view().current.memory;
    assert.equal(view.count, 3);
    assert.deepEqual(view.groups.find((group) => group.kind === "rule").notes.map((note) => note.body), ["Never push without asking"]);
    assert.equal(view.groups.find((group) => group.kind === "decided").notes[0].pinned, true);
    // Search, by words.
    const found = service.searchMemory({ conversationId, search: "private repo" }).memory;
    assert.deepEqual(found.groups.flatMap((group) => group.notes.map((note) => note.body)), ["The repo is private"]);
    // Every change is in the ledger.
    const types = db.all("SELECT type FROM events WHERE type LIKE 'memory.%' ORDER BY id").map((row) => row.type);
    assert.deepEqual(types, ["memory.added", "memory.added", "memory.forgotten", "memory.noted", "memory.changed", "memory.pinned", "memory.restored"]);
  }));

test("one project's notes are not another's; what is about the person goes to every project", () =>
  withWorkspace("h3-memory-scope", async (workspace) => {
    const { service, conversationId } = await setup(workspace);
    service.addNote({ conversationId, kind: "fact", body: "Conclavier uses Electron" });
    service.addNote({ conversationId, kind: "about_you", body: "Likes short reports" });
    service.addNote({ conversationId, kind: "rule", body: "Answer in English", everyProject: true });
    const other = service.createProject({ name: "Other" }).id;
    const there = service.createConversation({ projectId: other, title: "Elsewhere" }).id;
    service.openConversation({ id: there });
    const bodies = service.view().current.memory.groups.flatMap((group) => group.notes.map((note) => note.body));
    assert.deepEqual(bodies.sort(), ["Answer in English", "Likes short reports"]);
    // A chat in no project keeps its own.
    const loose = service.createConversation({ title: "Loose" }).id;
    service.addNote({ conversationId: loose, kind: "fact", body: "Only here" });
    service.openConversation({ id: there });
    assert.equal(service.view().current.memory.groups.flatMap((group) => group.notes).some((note) => note.body === "Only here"), false);
  }));

test("the notes that matter go with a message, first, and are on the request's record and in what it was given", () =>
  withWorkspace("h3-memory-given", async (workspace) => {
    const { db, service, host, scripted, conversationId } = await setup(workspace);
    service.addNote({ conversationId, kind: "rule", body: "Keep answers short" });
    const forgotten = service.addNote({ conversationId, kind: "fact", body: "Old database was Postgres" });
    service.forgetNote({ id: forgotten.id });
    service.addNote({ conversationId, kind: "fact", body: "The database is sqlite" });
    const sent = await host.submit({ conversationId, body: "Which database do we use?" });
    assert.equal(sent.ok, true, sent.message);
    await ticks();
    const given = scripted.Claude.lastRequest().input.filter((turn) => turn.role !== "app");
    assert.deepEqual(given.map((turn) => turn.role), ["notes", "user"]);
    assert.match(given[0].text, /The person's own rules:\n- Keep answers short/);
    assert.match(given[0].text, /Fact: The database is sqlite/);
    assert.doesNotMatch(given[0].text, /Postgres/, "a forgotten note is never given");
    const record = JSON.parse(db.get("SELECT input_json FROM requests WHERE id = ?", sent.requestId).input_json);
    assert.equal(record.memory.length, 2);
    const drawer = service.givenTo({ requestId: sent.requestId });
    assert.deepEqual(drawer.notes.map((note) => note.body).sort(), ["Keep answers short", "The database is sqlite"]);
    await answer(scripted.Claude, "sqlite");
  }));

test("after a round, the note-taker reads it with a small model and keeps what it noted; off, it reads nothing", () =>
  withWorkspace("h3-note-taker", async (workspace) => {
    const { db, service, host, scripted, conversationId } = await setup(workspace);
    const sent = await host.submit({ conversationId, body: "Let's decide: we ship H3 before H4." });
    await ticks();
    await answer(scripted.Claude, "Agreed, H3 first.");
    const taking = service.noteTaker.afterRequest(sent.requestId);
    await ticks();
    const asked = scripted.Claude.lastRequest();
    assert.equal(asked.model, "haiku-small", "the small model takes notes");
    assert.match(asked.input[0].text, /You keep short notes[\s\S]*\[The person\]\nLet's decide[\s\S]*\[Assistant\]\nAgreed, H3 first\./);
    scripted.Claude.content('{"notes":[{"kind":"decided","text":"H3 ships before H4","replaces":null}]}');
    scripted.Claude.say({ type: "usage", tokens: { input: 300, output: 20 } });
    scripted.Claude.complete();
    const done = await taking;
    assert.deepEqual(done.added.map((note) => note.body), ["H3 ships before H4"]);
    const message = service.view().current.messages.find((one) => one.authorKind === "person");
    assert.deepEqual(message.noted.map((note) => [note.body, note.writer, note.isNew]), [["H3 ships before H4", "Claude", true]]);
    assert.equal(db.get("SELECT count(*) AS n FROM usage_observations WHERE detail_json LIKE '%noteTaking%'").n, 1, "its tokens are the conversation's usage");
    assert.deepEqual(db.all("SELECT type FROM events WHERE type LIKE 'memory.%' ORDER BY id").map((row) => row.type), ["memory.note_taking", "memory.noted"]);
    assert.equal((await service.noteTaker.afterRequest(sent.requestId)).ok, false, "a round is read once");
    service.markNotesSeen({ conversationId });
    assert.equal(service.view().current.memory.newCount, 0);

    service.setSetting({ key: "memoryCapture", value: false });
    const second = await host.submit({ conversationId, body: "Another thing" });
    await ticks();
    await answer(scripted.Claude, "Sure");
    const calls = scripted.Claude.calls.sent.length;
    assert.deepEqual(await service.noteTaker.afterRequest(second.requestId), { ok: false, why: "off" });
    assert.equal(scripted.Claude.calls.sent.length, calls, "nothing was asked");
  }));

test("when the chosen note-taker fails, the next AI is asked; a simulated round is never read", () =>
  withWorkspace("h3-note-taker-next", async (workspace) => {
    const { service, host, scripted, conversationId } = await setup(workspace);
    const sent = await host.submit({ conversationId, body: "Remember that the build uses Node 24." });
    await ticks();
    await answer(scripted.Claude, "Noted.");
    const taking = service.noteTaker.afterRequest(sent.requestId);
    await ticks();
    scripted.Claude.fail("plan_limit", "Your Claude plan's limit is reached.");
    await ticks(6);
    assert.equal(scripted.ChatGPT.lastRequest()?.model, "gpt-mini", "ChatGPT's small model is asked next");
    scripted.ChatGPT.content('{"notes":[{"kind":"fact","text":"The build uses Node 24"}]}');
    scripted.ChatGPT.complete();
    assert.deepEqual((await taking).added.map((note) => note.body), ["The build uses Node 24"]);
  }).then(() =>
    // A round whose answers were made up is never read.
    withWorkspace("h3-note-taker-simulated", async (workspace) => {
      const simulated = scriptedAdapter({ simulated: true });
      const { service } = workspace.open({ adapters: [simulated.adapter], requestLimits: fast });
      const { host } = hostFor(service);
      const { conversationId } = await readyChat(service, host);
      const made = host.send({ conversationId, body: "Remember this." });
      await ticks();
      await answer(simulated, "Made up.");
      assert.deepEqual(await service.noteTaker.afterRequest(made.requestId), { ok: false, why: "no_round" });
    }),
  ));

// ---- limits ----------------------------------------------------------------------------------

test("what an adapter says is left of the plan is kept for its connection, with the time; never a simulated one's", () =>
  withWorkspace("h3-limits", async (workspace) => {
    const { db, service, host, scripted, conversationId, connections, later } = await setup(workspace);
    assert.equal(service.view().connections.find((one) => one.id === connections.Claude).limits.windows.length, 0, "not reported yet");
    const sent = await host.submit({ conversationId, body: "Hi" });
    await ticks();
    scripted.Claude.acknowledge();
    scripted.Claude.say({ type: "limits", windows: [{ id: "seven_day", left: 0.85, resetsAt: later(86_400_000) }, { id: "five_hour", left: 0.3, resetsAt: later(3_600_000) }] });
    await answer(scripted.Claude, "Hello");
    const shown = service.view().connections.find((one) => one.id === connections.Claude).limits;
    assert.deepEqual(shown.windows.map((window) => [window.id, window.label, window.percent]), [["five_hour", "Next 5 hours", 30], ["seven_day", "This week", 85]]);
    assert.equal(shown.tightest.id, "five_hour");
    assert.equal(shown.backAt, null);
    assert.ok(shown.readAt);
    assert.equal(db.get("SELECT count(*) AS n FROM events WHERE type = 'connection.limits_read'").n, 1);
    assert.equal(service.requests.byId(sent.requestId).status, "completed", "a reading is not a step of the request");
    // An adapter that can be asked is asked on the person's action.
    scripted.Gemini.adapter.limits = async () => [{ id: "five_hour", left: 0.5, resetsAt: later(1_000) }];
    assert.deepEqual(await host.readLimits({ connectionId: connections.Gemini }), { ok: true, windows: 1 });
    assert.equal(service.view().connections.find((one) => one.id === connections.Gemini).limits.windows[0].percent, 50);
    // A simulated adapter's words about limits are not kept.
    assert.equal(service.requests.recordLimits(connections.Gemini, { id: "x", simulated: true }, [{ id: "five_hour", left: 0 }]).ok, false);
  }));

test("a direct chat whose AI is at its limit is answered by another AI of the person's, told it stands in; set to wait, it waits", () =>
  withWorkspace("h3-stand-in", async (workspace) => {
    const { db, service, host, scripted, conversationId, connections, later } = await setup(workspace);
    const first = await host.submit({ conversationId, body: "What is 2 and 2?" });
    await ticks();
    scripted.Claude.acknowledge();
    assert.equal(service.view().current.openRequests[0].name, "Claude", "an answer being written is shown under the AI's name, as the finished one is");
    assert.equal(service.view().current.composer.placeholder, "Message Claude\u{2026}", "the box names the AI, not its model");
    scripted.Claude.say({ type: "limits", windows: [{ id: "five_hour", left: 0, resetsAt: later(3_600_000) }] });
    await answer(scripted.Claude, "4");
    assert.equal(service.requests.byId(first.requestId).status, "completed");
    assert.equal(service.view().current.standIn.next, "ChatGPT");

    const second = await host.submit({ conversationId, body: "And 3 and 3?" });
    assert.equal(second.ok, true, second.message);
    assert.deepEqual([second.standIn, second.standInFor], ["ChatGPT", "Claude"]);
    await ticks();
    const asked = scripted.ChatGPT.lastRequest();
    assert.equal(asked.group.standInFor, "Claude");
    assert.deepEqual(asked.input.filter((turn) => turn.role !== "app").map((turn) => [turn.role, turn.name ?? null]), [["user", null], ["peer", "Claude"], ["user", null]], "Claude's answer is given as Claude's");
    await answer(scripted.ChatGPT, "6");
    const reply = service.view().current.messages.at(-1);
    assert.deepEqual([reply.authorLabel, reply.standInFor], ["ChatGPT", "Claude"]);
    assert.equal(service.view().current.rosters.direct.length, 1, "the stand-in is not on the chat's team");
    assert.equal(scripted.Claude.calls.sent.length, 1, "Claude was not given the second message");

    // Claude, back later, is given ChatGPT's answer as ChatGPT's.
    db.run("UPDATE limit_readings SET left_fraction = 0.9 WHERE connection_id = ?", connections.Claude);
    await host.submit({ conversationId, body: "Thanks" });
    await ticks();
    const back = scripted.Claude.lastRequest();
    assert.deepEqual(back.group.standIns, ["ChatGPT"]);
    assert.deepEqual(back.input.filter((turn) => turn.role !== "app").map((turn) => [turn.role, turn.name ?? null]), [["user", null], ["assistant", null], ["user", null], ["peer", "ChatGPT"], ["user", null]]);
    await answer(scripted.Claude, "You're welcome");

    // Set to wait: nothing is sent.
    db.run("UPDATE limit_readings SET left_fraction = 0 WHERE connection_id = ?", connections.Claude);
    service.setChatWait({ conversationId, wait: true });
    const waited = await host.submit({ conversationId, body: "Still there?" });
    assert.deepEqual([waited.ok, waited.waiting], [false, true]);
    assert.match(waited.message, /This chat waits for Claude\. Nothing was sent\./);
    assert.equal(db.get("SELECT count(*) AS n FROM messages WHERE body = 'Still there?'").n, 0);
  }));

test("one model's used-up week does not stop a chat, a team's seat or a stand-in on another model (D362)", () =>
  withWorkspace("h3-model-window", async (workspace) => {
    const { service, host, scripted, conversationId, connections, later } = await setup(workspace);
    service.requests.recordLimits(connections.Claude, scripted.Claude.adapter, [{ id: "five_hour", left: 0.9, resetsAt: later(3_600_000) }, { id: "seven_day_sonnet", left: 0, resetsAt: later(86_400_000) }]);
    const sent = await host.submit({ conversationId, body: "Opus?" });
    assert.deepEqual([sent.ok, sent.standIn], [true, undefined]);
    await ticks();
    await answer(scripted.Claude, "Here");
    const team = service.createConversation({ title: "Team", mode: "group" }).id;
    assert.equal(service.joinTeam({ conversationId: team, connectionId: connections.Claude }).ok, true);
    assert.equal((await host.submit({ conversationId: team, body: "All?" })).ok, true);
    await ticks();
    await answer(scripted.Claude, "Me");
    // ChatGPT at its own limit: Claude, on Opus, stands in.
    const other = service.createConversation({ title: "Other" }).id;
    service.chatWith({ conversationId: other, connectionId: connections.ChatGPT });
    service.requests.recordLimits(connections.ChatGPT, scripted.ChatGPT.adapter, [{ id: "five_hour", left: 0, resetsAt: later(3_600_000) }]);
    assert.equal((await host.submit({ conversationId: other, body: "Anyone?" })).standIn, "Claude");
    await ticks();
    await answer(scripted.Claude, "I am here");
    // Opus's own week does.
    service.requests.recordLimits(connections.Claude, scripted.Claude.adapter, [{ id: "seven_day_opus", left: 0, resetsAt: later(86_400_000) }]);
    assert.equal((await host.submit({ conversationId, body: "And now?" })).standIn, "Gemini");
    await ticks();
    await answer(scripted.Gemini, "Yes");
  }));

test("an AI that refuses at its limit before anything is sent is answered for; in a team it sits the round out", () =>
  withWorkspace("h3-stand-in-ready", async (workspace) => {
    const { service, host, scripted, conversationId } = await setup(workspace);
    scripted.Claude.adapter.prepare = async () => ({ ok: false, code: "plan_limit", message: "Your Claude plan's weekly limit is reached." });
    const sent = await host.submit({ conversationId, body: "Hello?" });
    assert.equal(sent.standIn, "ChatGPT");
    await ticks();
    await answer(scripted.ChatGPT, "Hi");
    // Another refusal is said as it is, and nobody stands in.
    scripted.Claude.adapter.prepare = async () => ({ ok: false, code: "not_signed_in", message: "Claude Code is not signed in." });
    const refused = await host.submit({ conversationId, body: "Again?" });
    assert.deepEqual([refused.ok, refused.code], [false, "not_signed_in"]);
  }).then(() =>
    withWorkspace("h3-team-limit", async (workspace) => {
      const { db, host, scripted, conversationId } = await setup(workspace, { mode: "group" });
      scripted.Gemini.adapter.prepare = async () => ({ ok: false, code: "limit", message: "Your Google plan's quota for Gemini is used up for now." });
      const sent = await host.submit({ conversationId, body: "Everyone?" });
      assert.equal(sent.ok, true, sent.message);
      await ticks();
      assert.equal(scripted.Gemini.calls.sent.length, 0);
      assert.equal(db.get("SELECT count(*) AS n FROM requests WHERE message_id = ?", sent.messageId).n, 2);
      const meta = JSON.parse(db.get("SELECT meta_json FROM messages WHERE id = ?", sent.messageId).meta_json);
      assert.deepEqual(meta.satOut.map((entry) => entry.name), ["Gemini"]);
      await answer(scripted.Claude, "a");
      await answer(scripted.ChatGPT, "b");
    }),
  ));

test("an answer cut off at the limit is asked of another AI on one press, once", () =>
  withWorkspace("h3-ask-instead", async (workspace) => {
    const { service, host, scripted, conversationId } = await setup(workspace);
    const sent = await host.submit({ conversationId, body: "Long question" });
    await ticks();
    scripted.Claude.acknowledge();
    scripted.Claude.content("Part of");
    scripted.Claude.fail("plan_limit", "Your Claude plan's 5-hour limit is reached.");
    await ticks(6);
    assert.equal(service.requests.byId(sent.requestId).status, "failed");
    assert.equal(scripted.ChatGPT.calls.sent.length, 0, "nothing is sent again by itself");
    const again = host.again({ requestId: sent.requestId, standIn: true });
    assert.equal(again.ok, true, again.message);
    await ticks();
    assert.equal(scripted.ChatGPT.lastRequest().group.standInFor, "Claude");
    await answer(scripted.ChatGPT, "Whole answer");
    assert.equal(service.view().current.messages.at(-1).standInFor, "Claude");
  }));

// ---- the review of the whole app (D362) ----------------------------------------------------

const stateOf = (db, id) => ({ ...db.get("SELECT state, replaced_by, pinned FROM memory_items WHERE id = ?", id) });

test("D362: a replaced note is brought back in place of the one that replaced it, and back again; Undo of a remembered note keeps what it had replaced; a forgotten pinned note comes back pinned", () =>
  withWorkspace("h3-bring-back", async (workspace) => {
    const { db, service, conversationId } = await setup(workspace);
    const take = (body, replaces = null) => service.memory.addFromAi({ conversationId, messageId: null, writer: "Claude", notes: [{ kind: "fact", body, replaces }] }).added[0].id;
    const old = take("The build uses Node 22");
    const newer = take("The build uses Node 24", old);
    assert.deepEqual(stateOf(db, old), { state: "replaced", replaced_by: newer, pinned: 0 });
    assert.equal(service.restoreNote({ id: old }).ok, true);
    assert.deepEqual([stateOf(db, old), stateOf(db, newer)], [{ state: "kept", replaced_by: null, pinned: 0 }, { state: "replaced", replaced_by: old, pinned: 0 }]);
    assert.equal(service.restoreNote({ id: newer }).ok, true);
    assert.deepEqual([stateOf(db, old).state, stateOf(db, newer).state], ["replaced", "kept"]);
    // Through a longer chain, the one kept now is the one replaced.
    const newest = take("The build uses Node 26", newer);
    service.restoreNote({ id: old });
    assert.deepEqual([stateOf(db, old).state, stateOf(db, newer).state, stateOf(db, newest)], ["kept", "replaced", { state: "replaced", replaced_by: old, pinned: 0 }]);
    // Undo in the chat; a plain Forget in the Memory tab brings nothing else back.
    const last = take("The build uses Node 28", old);
    service.forgetNote({ id: last, undo: true });
    assert.deepEqual([stateOf(db, last).state, stateOf(db, old).state], ["forgotten", "kept"]);
    const again = take("The build uses Node 30", old);
    service.forgetNote({ id: again });
    assert.deepEqual([stateOf(db, again).state, stateOf(db, old).state], ["forgotten", "replaced"]);
    // The pin.
    const pinned = service.addNote({ conversationId, kind: "fact", body: "Ports are 9000 and up" }).id;
    service.pinNote({ id: pinned, pinned: true });
    service.forgetNote({ id: pinned });
    service.restoreNote({ id: pinned });
    assert.deepEqual(stateOf(db, pinned), { state: "kept", replaced_by: null, pinned: 1 });
  }));

test("D362: the note-taker replaces only a note an AI wrote, of the same place, never a decided or pinned one; otherwise the new one is kept beside it", () =>
  withWorkspace("h3-replaces", async (workspace) => {
    const { db, service, conversationId } = await setup(workspace);
    const take = (kind, body, replaces = null) => service.memory.addFromAi({ conversationId, messageId: null, writer: "Claude", notes: [{ kind, body, replaces }] }).added[0].id;
    const mine = service.addNote({ conversationId, kind: "fact", body: "The server is called Lantern" }).id;
    const decided = take("decided", "Ship on Friday");
    const everywhere = take("about_you", "Likes tables in reports");
    const plain = take("fact", "The cache is a file");
    for (const [n, id] of [mine, decided, everywhere].entries()) {
      const beside = take("fact", "Something newer " + n, id);
      assert.equal(stateOf(db, id).state, "kept");
      assert.equal(stateOf(db, beside).state, "kept");
    }
    const better = take("fact", "The cache is a table", plain);
    assert.deepEqual(stateOf(db, plain), { state: "replaced", replaced_by: better, pinned: 0 });
  }));

test("D362: a chat moved into a project keeps its own notes and rules, for itself alone, and shows them as this chat's", () =>
  withWorkspace("h3-moved", async (workspace) => {
    const { service, host, scripted, connections } = await setup(workspace);
    const loose = service.createConversation({ title: "Loose", mode: "direct" }).id;
    service.chatWith({ conversationId: loose, connectionId: connections.Claude });
    service.addNote({ conversationId: loose, kind: "rule", body: "Answer in two lines" });
    service.addNote({ conversationId: loose, kind: "fact", body: "The lighthouse is on the north side" });
    const project = service.createProject({ name: "Coast" }).id;
    const other = service.createConversation({ projectId: project, title: "Beside" }).id;
    service.moveConversation({ id: loose, projectId: project });
    service.openConversation({ id: loose });
    const notes = service.view().current.memory.groups.flatMap((group) => group.notes);
    assert.deepEqual(notes.map((note) => [note.body, note.thisChat]).sort(), [["Answer in two lines", true], ["The lighthouse is on the north side", true]]);
    assert.equal((await host.submit({ conversationId: loose, body: "Where is the lighthouse?" })).ok, true);
    await ticks();
    const given = scripted.Claude.lastRequest().input.find((turn) => turn.role === "notes").text;
    assert.match(given, /Answer in two lines/);
    assert.match(given, /north side/);
    await answer(scripted.Claude, "North.");
    service.openConversation({ id: other });
    assert.equal(service.view().current.memory.count, 0, "nothing spreads to the project");
  }));

test("D362: the notes are searched by parts of words, two letters or more, whatever the case, the accents and the Turkish i", () =>
  withWorkspace("h3-search", async (workspace) => {
    const { service, conversationId } = await setup(workspace);
    for (const body of ["The UI uses Electron", "\u{130}stanbul ofisi a\u{e7}\u{131}k", "D\u{131}\u{15f} kap\u{131} kilitli", "R\u{e9}sum\u{e9} goes in docs"]) service.addNote({ conversationId, kind: "fact", body });
    const found = (search) => service.searchMemory({ conversationId, search }).memory.groups.flatMap((group) => group.notes.map((note) => note.body));
    assert.deepEqual(found("ui"), ["The UI uses Electron"]);
    assert.deepEqual(found("lectr us"), ["The UI uses Electron"]);
    for (const search of ["istanbul", "\u{130}STANBUL", "ISTANBUL", "\u{131}stanbul", "ofisi acik", "A\u{c7}IK"]) assert.deepEqual(found(search), ["\u{130}stanbul ofisi a\u{e7}\u{131}k"], search);
    assert.deepEqual(found("DIS KAPI"), ["D\u{131}\u{15f} kap\u{131} kilitli"]);
    assert.deepEqual(found("resume"), ["R\u{e9}sum\u{e9} goes in docs"]);
    assert.deepEqual(found("a"), [], "one letter finds nothing");
    assert.deepEqual(found("electron istanbul"), [], "every word is in the note");
    // What picks notes for a message is whole words of four letters, as before.
    assert.equal(searchQuery("\u{130}stanbul ofisi ne"), '"istanbul" OR "ofisi"');
  }));

test("D362: the notes that match a message are looked for among this chat's own, however many another project has", () =>
  withWorkspace("h3-own-matches", async (workspace) => {
    const { db, service, conversationId } = await setup(workspace);
    const right = service.addNote({ conversationId, kind: "fact", body: "Somewhere in a long line of many other words the harbour master keeps the spare lantern of the old tower" }).id;
    for (let n = 0; n < 45; n += 1) service.addNote({ conversationId, kind: "fact", body: "Filler number " + n });
    const other = service.createConversation({ projectId: service.createProject({ name: "Other" }).id, title: "There" }).id;
    for (let n = 0; n < 70; n += 1) service.addNote({ conversationId: other, kind: "fact", body: "lantern lantern " + n });
    const conversation = db.get("SELECT * FROM conversations WHERE id = ?", conversationId);
    assert.ok(service.memory.forMessage(conversation, "Where is the lantern?").some((note) => note.id === right));
  }));

test("D362: a note cannot be added to the sample workspace", () =>
  withWorkspace("h3-sample", async (workspace) => {
    const { db, service } = await setup(workspace);
    await service.loadSample();
    const sample = db.get("SELECT id FROM conversations WHERE origin = 'fixture' LIMIT 1").id;
    assert.throws(() => service.addNote({ conversationId: sample, kind: "fact", body: "Kept nowhere" }), /sample/);
    assert.equal(db.get("SELECT count(*) AS n FROM memory_items WHERE source_conversation_id = ?", sample).n, 0);
  }));

test("D362: the plan an AI's account is on is read from what is new in the ledger, not from all of it at every view", () =>
  withWorkspace("h3-plan", async (workspace) => {
    const claude = scriptedAdapter({ id: "ai-claude", label: "Claude stand-in", providers: ["anthropic"], routes: ["subscription"], models: [{ model: "opus-big" }], describes: { label: "Claude", provider: "Anthropic", route: "subscription" } });
    const { db, service } = workspace.open({ adapters: [{ ...claude.adapter, accounts: true }], requestLimits: fast });
    const { host } = hostFor(service);
    const { id } = service.connectionFor({ adapterId: "ai-claude" });
    assert.equal((await host.checkConnection({ id })).ok, true);
    const say = (plan) => service.records.event({ type: "connection.checked", subjectId: id, summary: "Checked.", data: { plan } });
    const planNow = () => service.view().accounts[0].accounts[0].plan;
    say("max");
    assert.equal(planNow(), "max");
    say(null);
    assert.equal(planNow(), "max", "an answer that names no plan changes nothing");
    say("pro");
    assert.equal(planNow(), "pro");
    // One that is undone is not remembered.
    assert.throws(() => service.records.tx(() => {
      say("team");
      assert.equal(planNow(), "team");
      throw new Error("undone");
    }), /undone/);
    assert.equal(planNow(), "pro");
    // Every read of the ledger after the first starts where the last one ended.
    const asked = [];
    const all = db.all;
    db.all = (sql, ...values) => {
      if (/connection\.checked/.test(sql)) asked.push(values);
      return all(sql, ...values);
    };
    const newest = db.get("SELECT max(id) AS n FROM events").n;
    planNow();
    assert.deepEqual(asked, []);
    say("max");
    assert.equal(planNow(), "max");
    assert.deepEqual(asked, [[newest, newest + 1]]);
    db.all = all;
  }));
