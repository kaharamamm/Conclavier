// One folder for every AI, wired in (H8, D349): a chat's answers, a group's
// round, a drive that is gone, and a lead's run without a repository, all in
// the folder of their project. The AIs are the scripted stand-ins of the
// tests; what "an AI writes" is written by the test into the folder it was
// given. The person's own folder is never opened.

import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { createChatTools } from "../src/chat/tools.mjs";
import { chatSystemText } from "../src/chat/transcript.ts";
import { createPlaces } from "../src/folder/places.mjs";
import { createRunEngine } from "../src/runs/engine.mjs";
import { ACTIONS, createHolds, perform } from "../src/shell/actions.mjs";
import { eventually } from "./support/codex.mjs";
import { withWorkspace } from "./support/helpers.mjs";
import { hostFor, scriptedAdapter } from "./support/scripted-adapter.mjs";

const AIS = [
  { id: "claude-code", label: "Claude", provider: "Anthropic" },
  { id: "codex-chat", label: "ChatGPT", provider: "OpenAI" },
  { id: "antigravity", label: "Gemini", provider: "Google" },
];
const plan = (steps) => `Here is the plan.\n\n\`\`\`json\n${JSON.stringify({ goal: "Write it", done_when: "It is written", steps })}\n\`\`\``;
const check = (value) => `\`\`\`json\n${JSON.stringify(value)}\n\`\`\``;

async function setup(workspace, { mode = "group", limits = {} } = {}) {
  const scripted = Object.fromEntries(AIS.map((ai) => [ai.label, scriptedAdapter({ id: ai.id, label: `${ai.label} stand-in`, providers: [ai.provider.toLowerCase()], routes: ["subscription"], describes: { label: ai.label, provider: ai.provider, route: "subscription" } })]));
  const { db, service } = workspace.open({ adapters: Object.values(scripted).map((one) => one.adapter), requestLimits: { flushMs: 0, checkpointMs: 0, ...limits } });
  const { host } = hostFor(service);
  const logs = [];
  // The drive: a folder the test can take away.
  const drive = join(workspace.dir, "drive");
  mkdirSync(drive);
  const root = join(drive, "Conclavier");
  const places = createPlaces({ db, records: service.records, defaultRoot: root, dir: join(workspace.dir, "folder-history"), rooms: join(workspace.dir, "rounds"), chatsRoot: join(workspace.dir, "chats"), forbidden: [], log: (line) => logs.push(line) });
  service.useFolders(places);
  const chatTools = createChatTools({ root: join(workspace.dir, "chats"), folders: places, policyOf: () => service.leadPolicy(), records: service.records, log: (line) => logs.push(line) });
  service.requests.useChatWork(chatTools.workFor);
  host.useChatTools(chatTools.hooksFor);
  for (const ai of AIS) assert.equal((await host.checkConnection({ id: service.connectionFor({ adapterId: ai.id }).id })).ok, true);
  const projectId = service.createProject({ name: "Trail log" }).id;
  const conversationId = service.createConversation({ projectId, title: "Pitch", mode }).id;
  if (mode === "group") for (const ai of AIS) if (!service.view().current.rosters.group.some((seat) => seat.roleLabel === ai.label)) service.joinTeam({ conversationId, connectionId: service.connectionFor({ adapterId: ai.id }).id });
  const seatOf = (name) => service.view().current.rosters.group.find((seat) => seat.roleLabel === name);
  // What the AI was given last, once it was given it.
  const answered = {};
  const given = async (name) => {
    const n = (answered[name] ?? 0) + 1;
    await eventually(() => scripted[name].calls.sent.length >= n, 5_000, `${name} was not asked (${n})`);
    return scripted[name].calls.sent[n - 1].request;
  };
  const answer = async (name, text, write = () => {}) => {
    const request = await given(name);
    answered[name] = (answered[name] ?? 0) + 1;
    write(request.work?.folder);
    scripted[name].acknowledge(request.requestId);
    scripted[name].content(text, request.requestId);
    scripted[name].complete(request.requestId);
    await eventually(() => db.get("SELECT ended_at FROM requests WHERE id = ?", request.requestId).ended_at, 5_000, `${name}'s answer did not end`);
    return request;
  };
  const replies = () => service.view().current.messages.filter((message) => message.authorKind === "participant");
  const folder = join(root, "Projects", "Trail log");
  return { scripted, db, service, host, places, chatTools, projectId, conversationId, seatOf, given, answer, answered, replies, folder, root, drive, logs };
}

test("two AIs of a project work in its one folder, one after the other, and each answer says what it did to the files", () =>
  withWorkspace("folder-chat", async (workspace) => {
    const { service, host, conversationId, seatOf, answer, replies, folder, logs } = await setup(workspace);
    host.send({ conversationId, body: "Write the pitch", to: [seatOf("Claude").id] });
    const first = await answer("Claude", "Written.", (at) => writeFileSync(join(at, "pitch.md"), "one\n"));
    assert.equal(first.work.folder, folder, "the project's folder, not one of the chat's or the AI's");
    assert.deepEqual(first.work.place, { kind: "project", name: "Trail log" });
    assert.match(chatSystemText({ who: "Claude", work: first.work }), /read and write files in the folder of the person's project \u{201c}Trail log\u{201d}/u);
    host.send({ conversationId, body: "Make it longer", to: [seatOf("Gemini").id] });
    const second = await answer("Gemini", "Longer.", (at) => {
      assert.equal(readFileSync(join(at, "pitch.md"), "utf8"), "one\n", "what the other AI made is there");
      writeFileSync(join(at, "pitch.md"), "one\ntwo\n");
    });
    assert.equal(second.work.folder, folder);
    const [one, two] = replies();
    assert.deepEqual([one.files.files.length, one.files.files[0].name], [1, "pitch.md"]);
    assert.deepEqual([two.files.files.length, two.files.files[0].name], [1, "pitch.md"]);
    // Undo of the newer one, by its request, through the page's own action.
    const undone = await perform("undoFiles", service, { requestId: two.files.requestId }, {});
    assert.equal(undone.ok, true, undone.message);
    assert.equal(readFileSync(join(folder, "pitch.md"), "utf8"), "one\n");
    assert.deepEqual(logs, []);
  }));

test("a round of several AIs works in copies, and one that wrote the same file is picked", () =>
  withWorkspace("folder-round", async (workspace) => {
    const { host, conversationId, given, answer, folder, places, db, logs } = await setup(workspace);
    host.send({ conversationId, body: "Each write a pitch" });
    const all = await Promise.all(AIS.map((ai) => given(ai.label)));
    assert.equal(new Set(all.map((one) => one.work.folder)).size, 3, "a copy each");
    assert.ok(all.every((one) => one.work.shared === true && one.work.folder !== folder));
    assert.match(chatSystemText({ who: "Claude", work: all[0].work }), /you work in a copy of that folder/);
    for (const ai of AIS) await answer(ai.label, "Done.", (at) => writeFileSync(join(at, "pitch.md"), `${ai.label}'s\n`));
    for (const ai of AIS) assert.equal(readFileSync(join(folder, `pitch (${ai.label}).md`), "utf8"), `${ai.label}'s\n`);
    const version = db.get("SELECT id FROM file_versions WHERE who = 'ChatGPT'").id;
    const picked = await places.choose({ versionId: version });
    assert.equal(picked.ok, true, picked.message);
    assert.equal(readFileSync(join(folder, "pitch.md"), "utf8"), "ChatGPT's\n");
    assert.equal(existsSync(join(folder, "pitch (Claude).md")), false);
    assert.equal(existsSync(all[0].work.folder), false, "the copies are gone");
    assert.deepEqual(logs, []);
  }));

test("while the drive is gone a chat still answers, without files, and nothing is made anywhere else", () =>
  withWorkspace("folder-gone", async (workspace) => {
    const { service, host, conversationId, seatOf, answer, given, drive, root } = await setup(workspace);
    host.send({ conversationId, body: "Write it", to: [seatOf("Claude").id] });
    await answer("Claude", "Written.", (at) => writeFileSync(join(at, "a.md"), "one\n"));
    renameSync(drive, `${drive}-away`);
    host.send({ conversationId, body: "And now?", to: [seatOf("Claude").id] });
    const without = await answer("Claude", "I cannot reach your folder.");
    assert.deepEqual([without.work.tools.files, without.work.tools.commands, without.work.gone], [false, false, true]);
    assert.match(chatSystemText({ who: "Claude", work: without.work }), /cannot be reached now/);
    assert.equal(existsSync(drive), false);
    assert.equal(service.view().folder.state, "gone");
    // Back again: the next answer has the folder, with what was in it.
    renameSync(`${drive}-away`, drive);
    host.send({ conversationId, body: "Again", to: [seatOf("Claude").id] });
    assert.equal((await given("Claude")).work.tools.files, true);
    assert.equal(service.view().folder.state, "ok");
    assert.ok(existsSync(join(root, "Projects", "Trail log", "a.md")));
  }));

test("an answer whose folder went away as it started is not sent, and says so", () =>
  withWorkspace("folder-late", async (workspace) => {
    const { scripted, db, host, conversationId, seatOf, drive, chatTools } = await setup(workspace);
    host.useChatTools((made, more) => {
      renameSync(drive, `${drive}-away`);
      return chatTools.hooksFor(made, more);
    });
    // The project's folder was made and used before.
    mkdirSync(join(drive, "Conclavier"), { recursive: true });
    const sent = host.send({ conversationId, body: "Write it", to: [seatOf("Claude").id] });
    assert.equal(sent.ok, true);
    const row = () => db.get("SELECT * FROM requests WHERE message_id = ?", sent.messageId);
    await eventually(() => row().ended_at, 5_000, "it did not end");
    assert.equal(row().dispatched_at, null, "nothing was given to the AI");
    assert.equal(scripted.Claude.calls.sent.length, 0);
    assert.match(row().detail ?? "", /folder for your files could not be used/);
  }));

test("a run without a repository works in its project's folder, a writing step at a time, and the run's files are undone together", () =>
  withWorkspace("folder-run", async (workspace) => {
    const { scripted, db, service, host, places, chatTools, projectId, answer, folder, logs } = await setup(workspace, { mode: "orchestra" });
    const conversationId = service.createConversation({ projectId, title: "Goal" }).id;
    const runs = createRunEngine({ db, records: service.records, book: service.requests, host, policyOf: () => service.leadPolicy(), root: join(workspace.dir, "runs"), forbidden: [], instance: host.instance, chatTools, folders: places });
    service.useRuns(runs);
    await runs.submit({ conversationId, body: "Write two files." });
    await answer("Claude", plan([
      { to: "Gemini", task: "Write a.md", tools: ["files"], after: [] },
      { to: "ChatGPT", task: "Write b.md", tools: ["files", "commands"], after: [] },
    ]));
    const wrote = await answer("Gemini", "a.md is written.", (at) => {
      assert.equal(scripted.ChatGPT.calls.sent.length, 0, "the other writing step waits its turn");
      writeFileSync(join(at, "a.md"), "a\n");
    });
    assert.equal(wrote.work.folder, folder);
    await answer("ChatGPT", "b.md is written.", (at) => writeFileSync(join(at, "b.md"), "b\n"));
    await answer("Claude", check({ accept: [1, 2], done: true }));
    await answer("Claude", "Both are written.");
    const runRow = () => db.get("SELECT * FROM runs WHERE origin = 'local' ORDER BY rowid DESC LIMIT 1");
    await eventually(() => runRow().status === "completed", 5_000, "the run did not end");
    const view = service.view().current.runs.at(-1);
    assert.deepEqual(view.files.files.map((file) => file.name).sort(), ["a.md", "b.md"]);
    assert.equal(service.runFolder({ runId: runRow().id }), folder);
    const undone = await perform("undoFiles", service, { runId: runRow().id }, {});
    assert.equal(undone.ok, true, undone.message);
    assert.deepEqual([existsSync(join(folder, "a.md")), existsSync(join(folder, "b.md"))], [false, false]);
    assert.deepEqual(logs, []);
  }));

test("a step waits while the drive is gone, the run's clock stopped, and goes on when it is back", () =>
  withWorkspace("folder-run-gone", async (workspace) => {
    const { scripted, db, service, host, places, chatTools, projectId, conversationId: first, answer, drive, folder } = await setup(workspace, { mode: "orchestra" });
    assert.ok(first);
    const conversationId = service.createConversation({ projectId, title: "Goal" }).id;
    // The run's own waits, moved on by the test.
    const waiting = [];
    const timers = { setTimeout: (fn, ms) => (ms > 0 && ms <= 10_000 ? (waiting.push(fn), waiting.length) : setTimeout(fn, ms)), clearTimeout: (handle) => typeof handle === "object" && clearTimeout(handle) };
    const runs = createRunEngine({ db, records: service.records, book: service.requests, host, policyOf: () => service.leadPolicy(), root: join(workspace.dir, "runs"), forbidden: [], instance: host.instance, chatTools, folders: places, timers });
    service.useRuns(runs);
    mkdirSync(folder, { recursive: true });
    await runs.submit({ conversationId, body: "Write a file." });
    renameSync(drive, `${drive}-away`);
    await answer("Claude", plan([{ to: "Gemini", task: "Write a.md", tools: ["files"], after: [] }]));
    const view = () => service.view().current.runs.at(-1);
    await eventually(() => view().waits?.kind === "folder", 5_000, "the run did not say that it waits");
    assert.equal(scripted.Gemini.calls.sent.length, 0);
    assert.equal(view().clockFrom, null, "the clock is stopped");
    renameSync(`${drive}-away`, drive);
    await eventually(() => waiting.length > 0, 5_000, "it did not look again");
    for (const go of waiting.splice(0)) go();
    await answer("Gemini", "Written.", (at) => writeFileSync(join(at, "a.md"), "a\n"));
    assert.equal(view().waits, null);
    await answer("Claude", check({ accept: [1], done: true }));
    await answer("Claude", "Done.");
    await eventually(() => view().status === "completed", 5_000, "the run did not end");
    assert.equal(readFileSync(join(folder, "a.md"), "utf8"), "a\n");
  }));

test("the page names no path: a folder is a token of the person's choice, a file a key, and what could run is only shown", () =>
  withWorkspace("folder-actions", async (workspace) => {
    const { service, places } = await setup(workspace);
    const holds = createHolds();
    const own = join(workspace.dir, "My notes");
    mkdirSync(own);
    const seen = { opened: [], shown: [] };
    const shell = { hold: (value) => holds.hold(value), take: (token) => holds.take(token), pickFolder: async () => own, pickFiles: async () => [], reveal: (path) => seen.shown.push(path), openPath: async (path) => (seen.opened.push(path), "") };
    const forged = await perform("createProject", service, { name: "Forged", folder: own }, shell);
    assert.equal(forged.code, "gone", "a path in place of the token makes nothing");
    assert.equal(service.view().projects.some((project) => project.name === "Forged"), false);
    const picked = await ACTIONS.pickProjectFolder.run(service, {}, shell);
    assert.deepEqual([picked.ok, picked.path, picked.repository], [true, own, false]);
    const made = await perform("createProject", service, { name: "Notes", folder: picked.token }, shell);
    assert.equal(made.ok, true, made.message);
    writeFileSync(join(own, "read me.md"), "x");
    writeFileSync(join(own, "run me.bat"), "x");
    const listed = await ACTIONS.folderList.run(service, { projectId: made.result.id });
    const keyOf = (name) => listed.rows.find((file) => file.name === name).key;
    await ACTIONS.openInFolder.run(service, { key: keyOf("read me.md") }, shell);
    await ACTIONS.openInFolder.run(service, { key: keyOf("run me.bat") }, shell);
    assert.deepEqual(seen, { opened: [join(own, "read me.md")], shown: [join(own, "run me.bat")] });
    assert.equal(places.view().state, "ok");
  }));

const engineOf = (workspace, made, folders, instance = made.host.instance) => {
  const runs = createRunEngine({ db: made.db, records: made.service.records, book: made.service.requests, host: made.host, policyOf: () => made.service.leadPolicy(), root: join(workspace.dir, "runs"), forbidden: [], instance, chatTools: made.chatTools, folders });
  made.service.useRuns(runs);
  return runs;
};

test("a run in a chat with no folder yet: a writing step that writes nothing leaves the next step a folder that is there", () =>
  withWorkspace("folder-run-loose", async (workspace) => {
    const made = await setup(workspace, { mode: "orchestra" });
    const conversationId = made.service.createConversation({ projectId: null, title: "Loose goal", mode: "orchestra" }).id;
    const runs = engineOf(workspace, made, made.places);
    assert.equal((await runs.submit({ conversationId, body: "Look." })).ok, true);
    await made.answer("Claude", plan([{ to: "Gemini", task: "Look at it", tools: ["files"], after: [] }, { to: "ChatGPT", task: "Search", tools: ["web"], after: [1] }]));
    const one = await made.answer("Gemini", "Nothing to change.");
    const two = await made.given("ChatGPT");
    assert.notEqual(two.work.folder, one.work.folder);
    assert.equal(existsSync(two.work.folder), true);
    runs.shutdown();
  }));

test("a run from before there was one folder goes on with the files it made", () =>
  withWorkspace("folder-run-before", async (workspace) => {
    const made = await setup(workspace, { mode: "orchestra" });
    const conversationId = made.service.createConversation({ projectId: made.projectId, title: "Goal" }).id;
    const before = engineOf(workspace, made, null, "before");
    await before.submit({ conversationId, body: "Write two files." });
    await made.answer("Claude", plan([{ to: "Gemini", task: "Write a.md", tools: ["files"], after: [] }, { to: "ChatGPT", task: "Use a.md to write b.md", tools: ["files", "commands"], after: [1] }]));
    const one = await made.answer("Gemini", "a.md is written.", (at) => writeFileSync(join(at, "a.md"), "a\n"));
    await made.given("ChatGPT");
    before.shutdown();
    made.answered.ChatGPT = 1;
    const runs = engineOf(workspace, made, made.places);
    const { id } = made.db.get("SELECT id FROM runs WHERE origin = 'local' ORDER BY rowid DESC LIMIT 1");
    assert.equal(runs.goOn({ runId: id }).ok, true);
    await made.answer("Claude", check({ accept: [1], done: false, add: [{ to: "Gemini", task: "Use a.md to write b.md", tools: ["files"] }] }));
    const next = await made.given("Gemini");
    assert.equal(next.work.folder, one.work.folder);
    assert.equal(readFileSync(join(next.work.folder, "a.md"), "utf8"), "a\n");
    runs.shutdown();
  }));

test("an answer that works on files in a folder is not cut off at the time limit of a plain answer", () =>
  withWorkspace("folder-time", async (workspace) => {
    const { host, conversationId, seatOf, answer, given, db } = await setup(workspace, { limits: { totalMs: 150, projectTotalMs: 60_000 } });
    host.send({ conversationId, body: "Write the pitch", to: [seatOf("Claude").id] });
    await given("Claude");
    await new Promise((resolve) => setTimeout(resolve, 400));
    const request = await answer("Claude", "Written.");
    assert.equal(db.get("SELECT status FROM requests WHERE id = ?", request.requestId).status, "completed");
  }));
