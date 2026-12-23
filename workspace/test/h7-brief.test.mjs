// A brief for the lead (H7, D289, D290): the person brainstorms with one AI
// in a project's chat; on their press it writes a brief of what they decided,
// given the approved words and every decided note; the person keeps it, as
// it is or changed, as one commit in their own folder, protected from then
// on; a Team Lead chat waits with the first message; the lead is told of the
// brief where the run's copy has it. Real git in throwaway folders, the
// scripted stand-ins for the AIs. Nothing reaches a provider.

import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync as readRaw, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { BRIEF_ASK, BRIEF_INSTRUCTIONS, BRIEF_PATH, BRIEF_UPDATE, LEAD_BRIEF_TEXT, briefBlock, cleanBrief, leadGoalText } from "../src/domain/brief.mjs";
import { commitFile, createGit, findGit } from "../src/projects/git.mjs";
import { createCopies } from "../src/projects/copies.mjs";
import { projectText } from "../src/runs/plan.mjs";
import { ACTIONS } from "../src/shell/actions.mjs";
import { eventually } from "./support/codex.mjs";
import { withWorkspace } from "./support/helpers.mjs";
import { hostFor, scriptedAdapter, ticks } from "./support/scripted-adapter.mjs";

const readFileSync = (path) => readRaw(path, "utf8").replace(/\r\n/g, "\n");
const skip = findGit() ? false : "git is not installed here";
const { git } = createGit();
const fast = { flushMs: 0, checkpointMs: 0 };
const AIS = [
  { id: "claude-code", label: "Claude", provider: "Anthropic" },
  { id: "codex-chat", label: "ChatGPT", provider: "OpenAI" },
];

async function sh(cwd, ...args) {
  const done = await git(args, { cwd });
  assert.equal(done.code, 0, `git ${args.join(" ")}: ${done.err}`);
  return done.out.trim();
}

async function repo(base) {
  const folder = join(base, "person", "game");
  mkdirSync(folder, { recursive: true });
  await sh(folder, "init", "--quiet", "-b", "main");
  await sh(folder, "config", "user.name", "Person");
  await sh(folder, "config", "user.email", "person@example.invalid");
  writeFileSync(join(folder, "README.md"), "A game.\n");
  writeFileSync(join(folder, "notes.txt"), "mine\n");
  await sh(folder, "add", ".");
  await sh(folder, "commit", "--quiet", "-m", "first");
  return folder;
}

test("the words the brainstorm AI is given: the approved instructions, the decided notes oldest first, and for an update the brief kept last", () => {
  const made = briefBlock({ decided: [{ body: "First person." }, { body: "Three endings." }] });
  assert.ok(made.startsWith(BRIEF_INSTRUCTIONS));
  assert.match(made, /Decided notes of this project \(2\), oldest first:\n- First person\.\n- Three endings\./);
  assert.ok(!made.includes(BRIEF_UPDATE));
  assert.match(briefBlock({ decided: [] }), /no decided notes yet: write the brief from the chat/);
  const update = briefBlock({ decided: [{ body: "Four endings." }], previous: "# Brief\n\n- Three endings.\n" });
  assert.ok(update.includes(BRIEF_UPDATE) && update.endsWith("The brief they kept last:\n\n# Brief\n\n- Three endings.\n"));
  assert.equal(cleanBrief("a\r\nb\r\n\r\n  "), "a\nb\n");
  assert.equal(cleanBrief("   "), null);
  assert.equal(cleanBrief("x".repeat(100_001)), null);
  assert.equal(leadGoalText("Lantern Keep"), "Build Lantern Keep from the brief in docs/brief.md.");
  assert.deepEqual(BRIEF_ASK, { make: "Write the brief for the lead.", update: "Update the brief for the lead." });
});

test("the lead is told of the brief only where the run's copy has it", () => {
  const base = { name: "Lantern Keep", check: null, rules: { bring: "me", protected: [] } };
  assert.ok(!projectText(base).includes(LEAD_BRIEF_TEXT));
  assert.ok(projectText({ ...base, brief: true }).includes(LEAD_BRIEF_TEXT));
  assert.match(LEAD_BRIEF_TEXT, /docs\/brief\.md in the copy\. It is their word/);
});

test("one file is committed into the person's folder beside their own work: their index and other changes untouched, their own change in the file refused", { skip }, async () => {
  const base = mkdtempSync(join(tmpdir(), "hermesona-brief-"));
  try {
    const folder = await repo(base);
    const before = await sh(folder, "rev-parse", "HEAD");
    // The person's own work in progress: a staged change and an unstaged one.
    writeFileSync(join(folder, "README.md"), "A game, staged.\n");
    await sh(folder, "add", "README.md");
    writeFileSync(join(folder, "notes.txt"), "mine, not committed\n");
    const done = await commitFile(git, { folder, path: BRIEF_PATH, text: "# Brief\n\n- One.\n", message: "Add the brief for the lead (docs/brief.md)", scratch: join(base, "scratch1") });
    assert.equal(done.ok, true, done.why);
    assert.equal(done.same, false);
    assert.equal(await sh(folder, "rev-parse", "HEAD"), done.commit);
    assert.equal(await sh(folder, "rev-parse", "HEAD~1"), before, "one commit on top of theirs");
    assert.equal(await sh(folder, "log", "-1", "--format=%an|%s"), "Person|Add the brief for the lead (docs/brief.md)", "under their own git name");
    assert.equal(await sh(folder, "show", "--name-only", "--format=", "HEAD"), "docs/brief.md", "the commit holds the brief only");
    assert.equal(readFileSync(join(folder, "docs", "brief.md")), "# Brief\n\n- One.\n");
    assert.equal(await sh(folder, "diff", "--cached", "--name-only"), "README.md", "their staged change is still staged");
    assert.equal(readFileSync(join(folder, "notes.txt")), "mine, not committed\n", "their unstaged change is still there");
    // The same text again commits nothing.
    const again = await commitFile(git, { folder, path: BRIEF_PATH, text: "# Brief\n\n- One.\n", message: "x", scratch: join(base, "scratch2") });
    assert.deepEqual([again.ok, again.same, again.commit], [true, true, done.commit]);
    // Their own change in the brief is never written over.
    writeFileSync(join(folder, "docs", "brief.md"), "# Brief\n\n- Mine.\n");
    const refused = await commitFile(git, { folder, path: BRIEF_PATH, text: "# Brief\n\n- Two.\n", message: "x", scratch: join(base, "scratch3") });
    assert.deepEqual([refused.ok, refused.code], [false, "own_changes"]);
    assert.equal(await sh(folder, "rev-parse", "HEAD"), done.commit);
    assert.equal(readFileSync(join(folder, "docs", "brief.md")), "# Brief\n\n- Mine.\n");
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

async function setup(workspace) {
  const folder = await repo(workspace.dir);
  const scripted = Object.fromEntries(AIS.map((ai) => [ai.label, scriptedAdapter({ id: ai.id, label: `${ai.label} stand-in`, providers: [ai.provider.toLowerCase()], routes: ["subscription"], describes: { label: ai.label, provider: ai.provider, route: "subscription" } })]));
  const { db, service } = workspace.open({ adapters: Object.values(scripted).map((one) => one.adapter), requestLimits: fast });
  const { host } = hostFor(service);
  const connections = {};
  for (const ai of AIS) {
    const { id } = service.connectionFor({ adapterId: ai.id });
    connections[ai.label] = id;
    assert.equal((await host.checkConnection({ id })).ok, true);
  }
  const projectId = service.createProject({ name: "Lantern Keep" }).id;
  const conversationId = service.createConversation({ projectId, title: "Lantern Keep ideas", mode: "direct" }).id;
  service.chatWith({ conversationId, connectionId: connections.ChatGPT });
  const copies = createCopies({ db, records: service.records, git, root: join(workspace.dir, "data", "copies"), forbidden: [] });
  service.useCopies(copies);
  assert.equal((await copies.link({ projectId, path: folder })).ok, true);
  const shell = { host };
  const act = (name, input) => ACTIONS[name].run(service, input, shell);
  const answer = async (text) => {
    const one = scripted.ChatGPT;
    const n = one.calls.sent.length;
    await eventually(() => one.calls.sent.length >= n, 5_000, "ChatGPT was not asked");
    one.acknowledge();
    one.content(text);
    one.complete();
    await ticks(20);
  };
  return { db, service, host, copies, scripted, projectId, conversationId, folder, act, answer };
}

const BRIEF = "# Lantern Keep: the brief\n\n## Goal\nOne night in a lighthouse.\n\n## Decided\n- First person.\n- Three endings.\n\n## Open\n- A fourth ending.\n\n## Not in scope\n- Combat.\n";

test("Make the brief: the AI is given the approved words and every decided note before the person's message; its answer is a draft that is kept as one commit, protected from then on, and undone by a revert", { skip }, () =>
  withWorkspace("h7-brief", async (workspace) => {
    const s = await setup(workspace);
    s.service.addNote({ conversationId: s.conversationId, kind: "decided", body: "Played in first person, one hand for the lantern." });
    s.service.addNote({ conversationId: s.conversationId, kind: "decided", body: "Three endings, set by the keeper's log." });
    s.service.addNote({ conversationId: s.conversationId, kind: "fact", body: "Phones only." });
    const side = s.service.view().current.brief;
    assert.deepEqual([side.folder, side.decided, side.kept, side.projectName], [true, 2, null, "Lantern Keep"]);

    // Only in a chat with one AI, and an update needs a kept brief.
    assert.throws(() => s.service.briefAsk({ conversationId: s.conversationId, kind: "update" }), /no kept brief/);
    assert.throws(() => s.service.briefAsk({ conversationId: s.conversationId, kind: "rewrite" }), /made or updated/);

    const made = await s.act("makeBrief", { conversationId: s.conversationId, kind: "make" });
    assert.equal(made.ok, true, made.message);
    await eventually(() => s.scripted.ChatGPT.calls.sent.length === 1, 5_000, "ChatGPT was not asked");
    const input = s.scripted.ChatGPT.lastRequest().input;
    const last = input.at(-1);
    const before = input.at(-2);
    assert.deepEqual([last.role, last.text], ["user", BRIEF_ASK.make], "the person's message is what they see");
    assert.equal(before.role, "app");
    assert.ok(before.text.startsWith(BRIEF_INSTRUCTIONS));
    assert.match(before.text, /Decided notes of this project \(2\), oldest first:\n- Played in first person, one hand for the lantern\.\n- Three endings, set by the keeper's log\./);
    assert.doesNotMatch(before.text, /Phones only/, "only decided notes are listed");
    await s.answer(BRIEF);

    const draft = s.service.view().current.messages.find((message) => message.brief);
    assert.deepEqual([draft.brief.kind, draft.brief.kept, draft.body], ["make", null, BRIEF.trimEnd() === draft.body.trimEnd() ? draft.body : BRIEF]);

    // Kept, with the person's change: their text, as they wrote it.
    const mine = BRIEF.replace("- Combat.", "- Combat, a map screen.");
    const kept = await s.act("keepBrief", { messageId: draft.id, text: mine });
    assert.equal(kept.ok, true, kept.message);
    assert.equal(kept.protectedAdded, true);
    assert.equal(readFileSync(join(s.folder, "docs", "brief.md")), mine);
    assert.equal(await sh(s.folder, "log", "-1", "--format=%an|%s"), "Person|Add the brief for the lead (docs/brief.md)");
    assert.ok(s.copies.rulesOf(s.projectId).protected.includes("docs/brief.md"), "protected from then on");
    const row = s.db.get("SELECT * FROM briefs WHERE id = ?", kept.briefId);
    assert.deepEqual([row.edited, row.text, row.commit_sha, row.branch], [1, mine, kept.commit, "main"]);
    assert.throws(() => s.db.run("UPDATE briefs SET text = 'x' WHERE id = ?", kept.briefId), /not changed/);
    assert.throws(() => s.db.run("DELETE FROM briefs WHERE id = ?", kept.briefId), /never deleted/);
    const shown = s.service.view().current;
    assert.equal(shown.brief.kept.id, kept.briefId);
    assert.equal(shown.messages.find((message) => message.id === draft.id).brief.kept.id, kept.briefId);
    assert.match(s.db.get("SELECT summary FROM events WHERE type = 'project.brief_kept'").summary, /with your changes, in Lantern Keep as docs\/brief\.md: commit [0-9a-f]{7} on main, under your git name, not pushed\. docs\/brief\.md is now among the project’s protected files\./);

    // Update: the AI is given the kept brief, and the draft shows it beside the new one.
    await s.act("makeBrief", { conversationId: s.conversationId, kind: "update" });
    await eventually(() => s.scripted.ChatGPT.calls.sent.length === 2, 5_000, "ChatGPT was not asked again");
    const updateText = s.scripted.ChatGPT.lastRequest().input.at(-2).text;
    assert.ok(updateText.includes(BRIEF_UPDATE) && updateText.endsWith(`The brief they kept last:\n\n${mine}`));
    await s.answer(mine.replace("- Three endings.", "- Four endings."));
    const second = s.service.view().current.messages.filter((message) => message.brief).at(-1);
    assert.deepEqual([second.brief.kind, second.brief.previous], ["update", mine]);

    // Undo the first: a revert, kept on record.
    const undone = await s.act("undoBrief", { briefId: kept.briefId });
    assert.equal(undone.ok, true, undone.message);
    assert.equal(await sh(s.folder, "log", "-1", "--format=%s"), 'Revert "Add the brief for the lead (docs/brief.md)"');
    assert.equal(s.service.view().current.brief.kept, null);
    assert.equal((await s.act("undoBrief", { briefId: kept.briefId })).code, "undone");

    // Committed already, and by whom is not on record: kept as it is, with no commit of the app's to undo (D362).
    const text = second.body.trimEnd() + "\n";
    const lost = await commitFile(git, { folder: s.folder, path: "docs/brief.md", text, message: "Add the brief for the lead (docs/brief.md)", scratch: join(workspace.dir, "scratch-lost") });
    assert.equal(lost.ok, true, lost.why);
    const found = await s.act("keepBrief", { messageId: second.id, text });
    assert.deepEqual([found.ok, found.same, found.commit], [true, true, null], found.message);
    assert.equal(await sh(s.folder, "rev-parse", "HEAD"), lost.commit);
  }));

test("Keep it and start the lead: a Team Lead chat in the project, led by Claude, with the first message waiting in its box and nothing sent", { skip }, () =>
  withWorkspace("h7-brief-lead", async (workspace) => {
    const s = await setup(workspace);
    await s.act("makeBrief", { conversationId: s.conversationId, kind: "make" });
    await eventually(() => s.scripted.ChatGPT.calls.sent.length === 1, 5_000, "ChatGPT was not asked");
    await s.answer(BRIEF);
    const draft = s.service.view().current.messages.find((message) => message.brief);
    const sentBefore = s.scripted.Claude.calls.sent.length;
    const kept = await s.act("keepBrief", { messageId: draft.id, startLead: true });
    assert.equal(kept.ok, true, kept.message);
    const chat = s.db.get("SELECT * FROM conversations WHERE id = ?", kept.conversationId);
    assert.deepEqual([chat.mode, chat.project_id, chat.title], ["orchestra", s.projectId, "Build Lantern Keep"]);
    const current = s.service.view().current;
    assert.equal(current.conversation.id, kept.conversationId, "the new chat is the one on screen");
    assert.equal(current.draft.body, "Build Lantern Keep from the brief in docs/brief.md.");
    assert.equal(current.team.find((seat) => seat.lead)?.roleLabel, "Claude");
    assert.equal(s.scripted.Claude.calls.sent.length, sentBefore, "nothing is sent: the person presses Send");
    assert.equal(s.db.get("SELECT count(*) AS n FROM runs").n, 0);
  }));

test("a brief is refused where it does not belong: a draft that is not one, a project with no folder, the person's own change in the file", { skip }, () =>
  withWorkspace("h7-brief-refused", async (workspace) => {
    const s = await setup(workspace);
    await s.act("makeBrief", { conversationId: s.conversationId, kind: "make" });
    await eventually(() => s.scripted.ChatGPT.calls.sent.length === 1, 5_000, "ChatGPT was not asked");
    await s.answer(BRIEF);
    const draft = s.service.view().current.messages.find((message) => message.brief);
    const person = s.service.view().current.messages.find((message) => message.authorKind === "person");
    assert.throws(() => s.copies.keepBrief({ messageId: person.id }), /not a brief an AI wrote/);
    assert.throws(() => s.copies.keepBrief({ messageId: draft.id, text: " " }), /at most 100,000/);
    mkdirSync(join(s.folder, "docs"));
    writeFileSync(join(s.folder, "docs", "brief.md"), "mine\n");
    const refused = await s.copies.keepBrief({ messageId: draft.id });
    assert.deepEqual([refused.ok, refused.code], [false, "own_changes"]);
    assert.equal(readFileSync(join(s.folder, "docs", "brief.md")), "mine\n");
    assert.equal(s.db.get("SELECT count(*) AS n FROM briefs").n, 0);
    s.copies.unlink({ projectId: s.projectId });
    assert.throws(() => s.copies.keepBrief({ messageId: draft.id }), /has no folder linked/);
    // A team chat does not make a brief.
    const team = s.service.createConversation({ projectId: s.projectId, title: "Team", mode: "group" }).id;
    assert.throws(() => s.service.briefAsk({ conversationId: team, kind: "make" }), /chat with one AI/);
  }));
