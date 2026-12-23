// The brief of a brainstorm (H8, D358): one AI writes it from what the person
// decided, another checks it against the chat, one press starts the team; the
// lead changes only the lines a message changes, with Undo, says where the
// build is at each check, and passes a big question on to the brainstorm.
// Real git in throwaway folders, scripted stand-ins for the AIs.

import assert from "node:assert/strict";
import { mkdirSync, readFileSync as readRaw, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { BRIEF_CHECK_TEXT, BRIEF_FIX_TEXT, HERE_TEXT, SAID_BRIEF_TEXT, briefIn, changeLines, foundNothing, readBriefChange, readHere } from "../src/domain/brief.mjs";
import { SIZE_TEXT } from "../src/domain/brainstorm.mjs";
import { commitFile, createGit, findGit } from "../src/projects/git.mjs";
import { createCopies } from "../src/projects/copies.mjs";
import { createRunEngine } from "../src/runs/engine.mjs";
import { ACTIONS } from "../src/shell/actions.mjs";
import { createTalks } from "../src/talk/engine.mjs";
import { eventually } from "./support/codex.mjs";
import { withWorkspace } from "./support/helpers.mjs";
import { hostFor, scriptedAdapter, ticks } from "./support/scripted-adapter.mjs";

const skip = findGit() ? false : "git is not installed here";
const { git } = createGit();
const readFileSync = (path) => readRaw(path, "utf8").replace(/\r\n/g, "\n");
const json = (value) => `\`\`\`json\n${JSON.stringify(value)}\n\`\`\``;
const AIS = [
  { id: "claude-code", label: "Claude", provider: "Anthropic", models: ["opus"] },
  { id: "codex-chat", label: "ChatGPT", provider: "OpenAI", models: ["gpt-6.3-astra"] },
  { id: "antigravity", label: "Gemini", provider: "Google", models: ["gemini-4-neon"] },
];
const BRIEF = "# Brief\n\n## Goal\n\nA lamp game.\n\n## Decided\n\n- Runs last five minutes.\n- No music.\n\n## Open\n\n- The name.";

async function sh(cwd, ...args) {
  const done = await git(args, { cwd });
  assert.equal(done.code, 0, `git ${args.join(" ")}: ${done.err}`);
  return done.out.trim();
}

async function setup(workspace) {
  const folder = join(workspace.dir, "person", "game");
  mkdirSync(folder, { recursive: true });
  await sh(folder, "init", "--quiet", "-b", "main");
  await sh(folder, "config", "user.name", "Person");
  await sh(folder, "config", "user.email", "person@example.invalid");
  writeFileSync(join(folder, "README.md"), "A game.\n");
  await sh(folder, "add", ".");
  await sh(folder, "commit", "--quiet", "-m", "first");
  const scripted = Object.fromEntries(AIS.map((ai) => [ai.label, scriptedAdapter({ id: ai.id, label: `${ai.label} stand-in`, providers: [ai.provider.toLowerCase()], routes: ["subscription"], models: ai.models.map((model) => ({ model, efforts: ["low", "medium", "high"] })), describes: { label: ai.label, provider: ai.provider, route: "subscription" } })]));
  const { db, service } = workspace.open({ adapters: Object.values(scripted).map((one) => one.adapter), requestLimits: { flushMs: 0, checkpointMs: 0 } });
  const { host } = hostFor(service);
  for (const ai of AIS) assert.equal((await host.checkConnection({ id: service.connectionFor({ adapterId: ai.id }).id })).ok, true);
  service.changeLeadPolicy({ change: { judges: { on: false } } });
  const copies = createCopies({ db, records: service.records, root: join(workspace.dir, "copies"), git, gitAt: findGit(), check: null });
  service.useCopies(copies);
  const projectId = service.createProject({ name: "Lamp" }).id;
  const linked = await copies.link({ projectId, path: folder });
  assert.equal(linked.ok ?? true, true, linked.message);
  const conversationId = service.createConversation({ projectId }).id;
  const runs = createRunEngine({ db, records: service.records, book: service.requests, host, policyOf: () => service.leadPolicy(), root: join(workspace.dir, "runs"), copies, instance: host.instance });
  service.useRuns(runs);
  const talks = createTalks({ db, records: service.records, talks: service.talks, book: service.requests, host, queue: service.queue, aisOf: service.aisOf, decidedOf: service.decidedOf });
  talks.watch();
  const shell = { host, runs, talks };
  const act = (name, input) => ACTIONS[name].run(service, input, shell);
  const waitFor = (condition, label) => eventually(condition, 15_000, label);
  const given = async (name, n) => {
    await waitFor(() => scripted[name].calls.sent.length >= n, `${name} was not asked (${n})`).catch((error) => {
      // Failed once in a whole run of the suite and never alone (22 December
      // 2026): where the team was says why, if it comes back.
      const rows = (sql) => JSON.stringify(db.all(sql));
      throw new Error(`${error.message}. Runs: ${rows("SELECT status, end_reason, waits_json FROM runs")}. Steps: ${rows("SELECT position, status, commit_id, check_note FROM tasks")}. Requests: ${rows("SELECT purpose, status, ended_at FROM requests ORDER BY rowid DESC LIMIT 4")}. Last: ${rows("SELECT type, at FROM events ORDER BY rowid DESC LIMIT 8")}`);
    });
    return scripted[name].calls.sent[n - 1].request;
  };
  const textOf = async (name, n) => (await given(name, n)).input.map((turn) => turn.text).join("\n");
  const answer = async (name, n, text) => {
    const { requestId } = await given(name, n);
    scripted[name].acknowledge(requestId);
    scripted[name].content(text, requestId);
    scripted[name].complete(requestId);
    await ticks(20);
  };
  const current = () => service.view().current;
  return { folder, scripted, db, service, host, copies, runs, projectId, conversationId, act, waitFor, given, textOf, answer, current };
}

test("only the lines given are changed; one that is not there once exactly changes nothing", () => {
  const done = changeLines(BRIEF, [{ was: "Runs last five minutes.", now: "Runs last ten minutes." }, { was: "", now: "Phones first." }, { was: "Never written.", now: "x" }]);
  assert.match(done.text, /- Runs last ten minutes\.\n- No music\.\n- Phones first\.\n\n## Open/);
  assert.equal(done.missed.length, 1);
  assert.equal(done.text.replace("- Runs last ten minutes.", "- Runs last five minutes.").replace("- Phones first.\n", ""), BRIEF);
  assert.equal(changeLines("- a\n- a", [{ was: "a", now: "b" }]).changed.length, 0, "a line that is there twice is not guessed at");
  assert.equal(foundNothing("Nothing."), true);
  assert.equal(foundNothing("Nothing is missing but the name."), false);
  assert.equal(readHere({ built: Array(30).fill("x"), left: "no list" }).built.length, 12);
  assert.equal(readHere({}), null);
});

test("one writes the brief, another checks it against the chat, the writer corrects it, and one press starts the team, which changes the brief as the person asks", { skip }, () =>
  withWorkspace("brief-page", async (workspace) => {
    const s = await setup(workspace);
    s.service.setDiscuss({ conversationId: s.conversationId, on: false });
    await s.host.submit({ conversationId: s.conversationId, body: "Five minutes a run, and no music." });
    await s.answer("ChatGPT", 1, "Fine.");
    await s.answer("Claude", 1, "Fine by me.");
    // What the person is writing stays theirs: a press on a button sends none of it.
    s.service.saveDraft({ conversationId: s.conversationId, body: "Half a thought" });
    const asked = await s.act("makeBrief", { conversationId: s.conversationId, kind: "make" });
    assert.equal(asked.ok, true, asked.message);
    assert.equal(s.service.hasDraft(s.conversationId), true);
    assert.equal(s.current().plan.state, "writing");
    await s.answer("ChatGPT", 2, BRIEF.replace("- No music.\n", ""));
    const check = await s.textOf("Claude", 2);
    assert.ok(check.includes(BRIEF_CHECK_TEXT));
    assert.match(check, /Five minutes a run, and no music\./);
    assert.equal(check.split("Runs last five minutes.").length, 2, "the brief is given once");
    assert.equal(s.current().plan.state, "checking");
    await s.answer("Claude", 2, "- \"No music\" is missing.");
    assert.match(await s.textOf("ChatGPT", 3), new RegExp(`${BRIEF_FIX_TEXT.slice(0, 40)}[\\s\\S]*"No music" is missing`));
    await s.answer("ChatGPT", 3, `Corrected.\n\n${BRIEF}`);
    await s.waitFor(() => s.current().plan.state === "draft", "no draft");
    const plan = s.current().plan;
    assert.equal(plan.draft.text, BRIEF);
    assert.deepEqual(plan.draft.check, { by: "Claude", found: "- \"No music\" is missing.", fixed: true });
    assert.equal(s.current().messages.some((message) => message.body.includes("is missing")), false, "the check is on the page, not in the chat");
    assert.equal(s.db.get("SELECT count(*) AS n FROM runs").n, 0, "nothing starts by itself");

    // Changed on the page after it was kept: a version of its own, by its id.
    assert.equal((await s.act("keepBrief", { messageId: plan.draft.messageId, text: `${BRIEF}\n- Mine.` })).ok, true);
    const mine = s.current().plan.kept;
    assert.equal((await s.act("keepBrief", { briefId: mine.id, text: BRIEF })).ok, true);
    assert.equal(s.current().plan.kept.text.trim(), BRIEF);
    assert.equal(s.current().plan.kept.by, null);
    assert.equal(s.current().plan.versions[0].id, mine.id);
    await assert.rejects(() => s.act("keepBrief", { briefId: mine.id, text: "old" }), /not the brief as it is kept now/);

    // Two build it: Claude leads, Gemini stays out.
    await s.act("chooseBuilders", { conversationId: s.conversationId, who: "team", lead: "Claude", members: ["Claude", "ChatGPT"] });
    const [started, twice] = await Promise.all([1, 2].map(() => s.act("startTeam", { briefId: s.current().plan.kept.id })));
    assert.equal(twice.ok, false, "two presses start one team");
    assert.equal(s.db.get("SELECT count(*) AS n FROM runs WHERE origin = 'local'").n, 1);
    assert.equal(started.ok, true, started.message);
    assert.equal(readFileSync(join(s.folder, "docs", "brief.md")), `${BRIEF}\n`);
    const chat = s.current();
    assert.equal(chat.conversation.title, "Team lead");
    assert.deepEqual(s.db.all("SELECT role_label FROM participants WHERE conversation_id = ? AND mode = 'group' AND removed_at IS NULL ORDER BY role_label", chat.conversation.id).map((row) => row.role_label), ["ChatGPT", "Claude"]);
    // A new seat of the team begins on high, as the brainstorm did, and Claude, who leads, at medium (D361).
    assert.deepEqual(s.db.all("SELECT role_label, effort FROM participants WHERE conversation_id = ? AND mode = 'group' AND removed_at IS NULL ORDER BY role_label", chat.conversation.id).map((row) => [row.role_label, row.effort]), [["ChatGPT", "high"], ["Claude", "medium"]]);
    assert.match((await s.act("startTeam", { briefId: chat.plan.kept.id })).message, /still working in \u{201c}Team lead\u{201d}/u);
    await s.answer("Claude", 3, json({ goal: "Lamp", done_when: "It runs", steps: [{ to: "ChatGPT", task: "Write the rules", tools: ["files"] }] }));
    await s.given("ChatGPT", 4);

    // The person writes to the lead: the brief's line changes, in their folder, with Undo; a big question goes to the brainstorm.
    const said = s.runs.say({ conversationId: chat.conversation.id, body: "Make runs ten minutes. And should it be online?" });
    assert.equal(said.ok, true, said.message);
    const told = await s.textOf("Claude", 4);
    assert.ok(told.includes(SAID_BRIEF_TEXT));
    assert.match(told, /> - Runs last five minutes\./);
    await s.answer("Claude", 4, `Ten it is. Online is a big one.\n\n${json({ brief: [{ was: "- Runs last five minutes.", now: "- Runs last ten minutes." }], brainstorm: "Online changes most of the work." })}`);
    await s.waitFor(() => s.current().messages.some((message) => message.leadSaid), "no answer");
    const reply = s.current().messages.find((message) => message.leadSaid);
    assert.equal(reply.body, "Ten it is. Online is a big one.");
    assert.deepEqual(reply.briefChange.lines, [{ was: "Runs last five minutes.", now: "Runs last ten minutes." }]);
    assert.equal(readFileSync(join(s.folder, "docs", "brief.md")), `${BRIEF.replace("five", "ten")}\n`);
    // The team's own copy has the changed line too, and loses it with Undo.
    const inCopy = () => readFileSync(join(s.copies.workOf(s.copies.copyOfRun(started.runId)), "docs", "brief.md"));
    assert.equal(inCopy(), `${BRIEF.replace("five", "ten")}\n`);
    assert.equal((await s.act("undoBrief", { briefId: reply.briefChange.id })).ok, true);
    assert.equal(inCopy(), `${BRIEF}\n`);
    assert.equal(readFileSync(join(s.folder, "docs", "brief.md")), `${BRIEF}\n`);
    assert.equal(s.current().messages.find((message) => message.leadSaid).briefChange.undone, true);
    assert.deepEqual(reply.worth, { why: "Online changes most of the work.", answer: null });

    // Where the build is, at the check.
    await s.answer("ChatGPT", 4, "Rules are written.");
    assert.ok((await s.textOf("Claude", 5)).includes(HERE_TEXT));
    await s.answer("Claude", 5, json({ accept: [1], add: [{ to: "ChatGPT", task: "Write the page", tools: ["files"] }], here: { built: ["The rules, checked."], differs: [], left: ["The page."] }, done: false }));
    await s.given("ChatGPT", 5);
    assert.deepEqual(s.current().plan.build.here, { built: ["The rules, checked."], differs: [], left: ["The page."] });

    // Take it to Brainstorm: the person's own message, and the AIs there know where the build is.
    s.service.setDiscuss({ conversationId: s.conversationId, on: true });
    const taken = await s.act("answerWorth", { messageId: reply.id, answer: "brainstorm" });
    assert.equal(taken.ok, true, taken.message);
    assert.equal(taken.conversationId, s.conversationId);
    const there = await s.textOf("Claude", 6);
    assert.match(there, /should it be online\?/);
    assert.match(there, /A team is building this now[\s\S]*- The rules, checked\./);
    assert.equal(s.current().messages.filter((message) => message.authorKind === "person").at(-1).from, "Team lead");
    await assert.rejects(() => s.act("answerWorth", { messageId: reply.id, answer: "later" }), /answered that already/);

    // Decided there, told to the team in the person's name.
    await s.answer("Claude", 6, "Offline.");
    await s.answer("ChatGPT", 6, "Offline.");
    await s.answer("ChatGPT", 7, "Nothing new.");
    await s.answer("Claude", 7, "Nothing new.");
    const stand = s.scripted.ChatGPT.calls.sent.length > 7 ? ["ChatGPT", 8] : ["Claude", 8];
    await s.answer(...stand, json({ agree: [], open: [], decide: [{ question: "Online?", options: [{ text: "Offline", by: ["Claude"] }, { text: "Online", by: [] }] }], size: null }));
    await s.waitFor(() => s.current().messages.some((message) => message.talk?.stand), "no summary");
    s.act("decide", { messageId: taken.messageId, question: "Online?", choice: "Offline" });
    assert.deepEqual(s.current().brainstorm.untold.map((one) => one.choice), ["Offline"]);
    const passed = await s.act("tellTeam", { conversationId: s.conversationId });
    assert.equal(passed.ok, true, passed.message);
    assert.deepEqual(s.current().brainstorm.untold, []);
    const decided = (choice) => s.act("decide", { messageId: taken.messageId, question: "Online?", choice });
    // Taken back after the team was told: that is for the team too.
    decided(null);
    assert.deepEqual(s.current().brainstorm.untold.map((one) => one.choice), [null]);
    assert.equal(s.current().messages.find((message) => message.id === taken.messageId).talk.stand.decide[0].choice, null);
    assert.match(s.service.tellWords(s.service.toTell(s.conversationId).rows), /^- Online: I took back what I decided; it is open again\.$/m);
    // Its note forgotten in Memory: the same answer pressed again is a decision again.
    decided("Offline");
    const note = s.db.get("SELECT note_id FROM decisions").note_id;
    s.service.forgetNote({ id: note });
    assert.equal(decided("Offline").changed, true);
    assert.notEqual(s.db.get("SELECT note_id FROM decisions").note_id, note);
    s.act("tellTeam", { conversationId: s.conversationId, later: true });
    assert.deepEqual(s.current().brainstorm.untold, []);
    assert.equal(s.db.get("SELECT count(*) AS n FROM events WHERE type IN ('talk.told', 'talk.kept_for_later', 'lead.question_answered')").n, 3);
    const last = s.db.get("SELECT body, meta_json FROM messages WHERE id = ?", passed.messageId);
    assert.equal(last.body, "From the brainstorm, I decided:\n- Online: Offline");
    assert.equal(JSON.parse(last.meta_json).from, "Brainstorm");
    // The same line in both is no change of the copy's: a protected file that
    // the person had changed never keeps the team's own work from coming in.
    assert.equal((await s.copies.changeBrief({ projectId: s.projectId, conversationId: chat.conversation.id, messageId: passed.messageId, changes: [{ was: "- No music.", now: "- Quiet music." }], by: "Claude" })).ok, true);
    assert.match(inCopy(), /Quiet music/);
    const runId = started.runId;
    writeFileSync(join(s.copies.workOf(s.copies.copyOfRun(runId)), "rules.md"), "Rules.\n");
    await s.runs.stop({ runId });
    await s.waitFor(() => s.db.get("SELECT status FROM runs WHERE id = ?", runId).status !== "running", "still running");
    await s.copies.saveStep({ runId, task: s.db.get("SELECT * FROM tasks WHERE run_id = ? ORDER BY position DESC", runId), who: "ChatGPT" });
    const met = await s.copies.update({ runId });
    assert.equal(met.ok, true, met.message);
    assert.deepEqual(met.conflicts, []);
    assert.deepEqual((await s.copies.changes({ runId })).files.map((file) => file.path), ["rules.md"]);
  }));

test("what an AI says to the person before the brief stays in the chat", () => {
  assert.equal(briefIn(`Saved as brief.md. Two things are open.\n\n${BRIEF}`), BRIEF);
  assert.equal(briefIn(BRIEF), BRIEF);
  // Nothing that could be the brief's own is ever left out.
  for (const text of ["Goal: a lamp.\n\n## Decided\n\n- One.", "No heading at all.", ""]) assert.equal(briefIn(text), text);
});

test("a brief whose check finds nothing is not written again; one AI is enough starts it alone", { skip }, () =>
  withWorkspace("brief-one", async (workspace) => {
    const s = await setup(workspace);
    await s.act("makeBrief", { conversationId: s.conversationId, kind: "make" });
    await s.answer("ChatGPT", 1, BRIEF);
    await s.answer("Claude", 1, "Nothing.");
    await s.waitFor(() => s.current().plan.state === "draft", "no draft");
    assert.deepEqual(s.current().plan.draft.check, { by: "Claude", found: null });
    assert.equal(s.scripted.ChatGPT.calls.sent.length, 1);
    await s.act("chooseBuilders", { conversationId: s.conversationId, who: "one", lead: "ChatGPT" });
    const started = await s.act("startTeam", { messageId: s.current().plan.draft.messageId, text: `${BRIEF}\n- Mine.` });
    assert.equal(started.ok, true, started.message);
    assert.match(readFileSync(join(s.folder, "docs", "brief.md")), /- Mine\.\n$/);
    assert.match(await s.textOf("ChatGPT", 2), /Build Lamp from the brief/);
    assert.equal(s.db.get("SELECT count(*) AS n FROM participants WHERE conversation_id = ? AND mode = 'group' AND removed_at IS NULL", started.conversationId).n, 1);
    await s.runs.stop({ runId: started.runId });
  }));

test("in a chat with one AI a team is suggested once, and set up only on the person's word", () =>
  withWorkspace("brief-solo", async (workspace) => {
    const { TEAM_INSTRUCTIONS, readChanges } = await import("../src/manage/kinds.mjs");
    assert.ok(TEAM_INSTRUCTIONS.startsWith(SIZE_TEXT));
    assert.match(TEAM_INSTRUCTIONS, /in the block labelled \[Conclavier changes\]/);
    const read = readChanges('Ok.\n\n[Conclavier changes]\n{"do":"suggest_team","why":"Big","lead":"Claude","who":"Claude: rules; ChatGPT: art"}');
    assert.equal(read.bad.length, 0, JSON.stringify(read.bad));
    assert.equal(read.changes[0].kind, "build_team");
  }));

test("a brief changed in the person's own folder is shown as it is there and never written over unseen; an older change taken back stays out", { skip }, () =>
  withWorkspace("brief-hand", async (workspace) => {
    const s = await setup(workspace);
    const file = join(s.folder, "docs", "brief.md");
    await s.act("makeBrief", { conversationId: s.conversationId, kind: "make" });
    await s.answer("ChatGPT", 1, BRIEF);
    await s.answer("Claude", 1, "Nothing.");
    await s.waitFor(() => s.current().plan.state === "draft", "no draft");
    await s.act("keepBrief", { messageId: s.current().plan.draft.messageId });
    const kept = s.current().plan.kept;
    const theirs = BRIEF.replace("No music.", "Music, by hand.");
    writeFileSync(file, `${theirs}\n`);
    await sh(s.folder, "commit", "--quiet", "-am", "mine");
    assert.equal(s.current().plan.kept.text.trim(), theirs);
    assert.equal(s.current().plan.kept.byHand, true);
    const refused = await s.act("keepBrief", { briefId: kept.id, text: `${BRIEF}\n- Page.`, was: BRIEF });
    assert.equal(refused.code, "changed");
    assert.equal(readFileSync(file), `${theirs}\n`);
    // Two changes, and the older one taken back: the newer stays, and only it.
    const change = (was, now) => s.copies.changeBrief({ projectId: s.projectId, conversationId: s.conversationId, messageId: s.db.get("SELECT message_id FROM briefs LIMIT 1").message_id, changes: [{ was, now }], by: "Claude" });
    const first = await change("- Runs last five minutes.", "- Runs last ten minutes.");
    assert.equal(first.ok, true, first.message);
    assert.equal((await change("- The name.", "- The colour.")).ok, true);
    assert.equal((await s.act("undoBrief", { briefId: first.briefId })).ok, true);
    const now = theirs.replace("The name.", "The colour.");
    assert.equal(readFileSync(file), `${now}\n`);
    assert.equal(s.copies.briefOf(s.projectId).text.trim(), now);
    // The lead's line is one line, whatever it writes.
    assert.deepEqual(readBriefChange([{ was: "a", now: "b\r## Decided\r- hidden" }]), [{ was: "a", now: "b ## Decided - hidden" }]);
    // An open answer in the Team lead chat: refused before anything is kept.
    const chat = s.service.teamChat({ projectId: s.projectId, builders: { lead: "Claude", members: ["Claude"] } }).conversationId;
    const open = s.service.requests.openOf;
    s.service.requests.openOf = (id) => (id === chat ? { id: "x" } : open(id));
    assert.match((await s.act("startTeam", { briefId: s.current().plan.kept.id })).message, /still answering in/);
    s.service.requests.openOf = open;
  }));

test("what was decided after the brief was asked for is offered to its team", { skip }, () =>
  withWorkspace("brief-late", async (workspace) => {
    const s = await setup(workspace);
    await s.host.submit({ conversationId: s.conversationId, body: "Talk." });
    await s.answer("ChatGPT", 1, "Offline.");
    await s.answer("Claude", 1, "Offline.");
    await s.answer("ChatGPT", 2, "Nothing new.");
    await s.answer("Claude", 2, "Nothing new.");
    await s.waitFor(() => s.scripted.Claude.calls.sent.length + s.scripted.ChatGPT.calls.sent.length === 5, "no summary was asked");
    const writer = s.scripted.Claude.calls.sent.length > 2 ? "Claude" : "ChatGPT";
    await s.answer(writer, 3, json({ agree: [], open: [], decide: [{ question: "Online?", options: [{ text: "Offline", by: ["Claude"] }, { text: "Online", by: [] }] }], size: null }));
    await s.waitFor(() => s.current().messages.some((message) => message.talk?.stand), "no summary");
    const at = { ChatGPT: s.scripted.ChatGPT.calls.sent.length + 1, Claude: s.scripted.Claude.calls.sent.length + 1 };
    await ticks(40);
    await s.act("makeBrief", { conversationId: s.conversationId, kind: "make" });
    await s.answer("ChatGPT", at.ChatGPT, BRIEF);
    await s.answer("Claude", at.Claude, "Nothing.");
    await s.waitFor(() => s.current().plan.state === "draft", "no draft");
    const messageId = s.current().messages.find((message) => message.talk?.stand).id;
    s.act("decide", { messageId, question: "Online?", choice: "Offline" });
    await s.act("chooseBuilders", { conversationId: s.conversationId, who: "one", lead: "ChatGPT" });
    const started = await s.act("startTeam", { messageId: s.current().plan.draft.messageId });
    assert.equal(started.ok, true, started.message);
    assert.deepEqual(s.service.toTell(s.conversationId).rows.map((row) => row.choice), ["Offline"]);
    await s.given("ChatGPT", s.scripted.ChatGPT.calls.sent.length === at.ChatGPT ? at.ChatGPT + 1 : s.scripted.ChatGPT.calls.sent.length);
    await s.runs.stop({ runId: started.runId });
  }));
