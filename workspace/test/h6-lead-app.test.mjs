// Running Conclavier by talking to the lead (H6, D229 to D235): the AI that
// answers the person ends its answer with the changes it wants; the app makes
// those it allows with the person's own actions, asks about the rest, keeps
// each with Undo, and learns from the person's yeses and undos. Nothing that
// is not on the list is ever made, and the critical kinds always ask.
//
// The AI is the scripted stand-in of the tests. Nothing reaches a provider.

import assert from "node:assert/strict";
import test from "node:test";
import { CHANGES_LABEL, MOST_AT_ONCE, readChanges, readLine, shownText } from "../src/manage/kinds.mjs";
import { join } from "node:path";
import { createRunEngine } from "../src/runs/engine.mjs";
import { readPlan } from "../src/runs/plan.mjs";
import { eventually } from "./support/codex.mjs";
import { withWorkspace } from "./support/helpers.mjs";
import { hostFor, scriptedAdapter, ticks } from "./support/scripted-adapter.mjs";

const fast = { flushMs: 0, checkpointMs: 0 };
const line = (value) => JSON.stringify(value);

// ---- plain functions ------------------------------------------------------------------------

test("the block is read line by line, and only the listed changes in their form", () => {
  const text = `Done, I moved it.\n\n${CHANGES_LABEL}\n\`\`\`\n${line({ do: "rename_chat", chat: "cnv_AAAAAAAAAAAA", title: "Phase two" })}\n${line({ do: "set_limits", minutes: 999 })}\nnot json\n${line({ do: "move_chat", chat: "cnv_AAAAAAAAAAAA", project: null })}\n\`\`\``;
  const read = readChanges(text);
  assert.equal(read.found, true);
  assert.deepEqual(read.changes.map((change) => change.do), ["rename_chat", "move_chat"]);
  assert.equal(read.bad.length, 2);
  assert.match(read.bad[0].why, /not a change the app lets an AI make/);
  assert.equal(shownText(text), "Done, I moved it.");
  assert.equal(shownText("No block here."), "No block here.");
  assert.equal(readChanges("Talking about [Conclavier changes] inline only.").found, false);
  // Ids are the app's own, of the right kind; text is text.
  assert.ok(readLine(line({ do: "rename_chat", chat: "prj_AAAAAAAAAAAA", title: "x" })).bad);
  assert.ok(readLine(line({ do: "rename_chat", chat: "cnv_AAAAAAAAAAAA", title: "" })).bad);
  assert.ok(readLine(line({ do: "add_note", kind: "rule", text: "x" })).bad, "a rule is not a note");
  assert.deepEqual(readLine(line({ do: "add_rule", text: "Tests first." })).args, { text: "Tests first.", every_project: false });
});

// ---- in a chat ------------------------------------------------------------------------------

async function setup(workspace) {
  const claude = scriptedAdapter({ id: "ai-claude", label: "Claude stand-in", providers: ["anthropic"], routes: ["subscription"], models: [{ model: "opus-big" }, { model: "sonnet-small" }], describes: { label: "Claude", provider: "Anthropic", route: "subscription" } });
  const opened = workspace.open({ adapters: [claude.adapter], requestLimits: fast });
  const { host } = hostFor(opened.service);
  const { service } = opened;
  const boss = service.createProject({ name: "Boss" }).id;
  const conversationId = service.createConversation({ projectId: boss, title: "Talk", mode: "direct" }).id;
  const { id } = service.connectionFor({ adapterId: "ai-claude" });
  assert.equal((await host.checkConnection({ id })).ok, true);
  assert.equal(service.chatWith({ conversationId, connectionId: id }).ok, true);
  // The person says something; Claude answers with `answer`; the app reads its changes.
  const say = async (body, answer) => {
    const before = claude.calls.sent.length;
    const sent = await host.submit({ conversationId, body });
    assert.equal(sent.ok, true, sent.message);
    await eventually(() => claude.calls.sent.length === before + 1, 5_000, "Claude was not asked");
    const input = claude.lastRequest().input;
    claude.acknowledge();
    claude.content(answer);
    claude.complete();
    await ticks(20);
    const requestId = opened.db.get("SELECT id FROM requests ORDER BY rowid DESC LIMIT 1").id;
    const made = await service.manage.afterRequest(requestId);
    const reply = opened.db.get("SELECT reply_message_id AS id FROM requests WHERE id = ?", requestId).id;
    return { input, made, reply, card: service.manage.ofMessage(reply), requestId };
  };
  return { ...opened, claude, host, boss, conversationId, connectionId: id, say };
}

test("in a direct chat the AI is told what it may change, and its changes are made with Undo", () =>
  withWorkspace("h6-lead-app-make", async (workspace) => {
    const { service, db, boss, conversationId, say } = await setup(workspace);
    const other = service.createConversation({ title: "Old boss notes", mode: "direct" }).id;
    service.selectProject({ id: boss });
    service.openConversation({ id: conversationId });

    const first = await say("Put the old boss notes in Boss and call this chat Phase two timing.", `Done.\n\n${CHANGES_LABEL}\n${line({ do: "move_chat", chat: other, project: boss })}\n${line({ do: "rename_chat", chat: conversationId, title: "Phase two timing" })}`);
    // What it was told: the block first, with the ids it may name.
    assert.equal(first.input[0].role, "app");
    assert.match(first.input[0].text, /You can also run Conclavier for the person/);
    assert.ok(first.input[0].text.includes(`${boss}  Boss  (this chat is in it)`));
    assert.ok(first.input[0].text.includes(`${other}  Old boss notes  in no project`));
    assert.deepEqual([first.made.done, first.made.asking, first.made.refused], [2, 0, 0]);
    assert.equal(db.get("SELECT project_id FROM conversations WHERE id = ?", other).project_id, boss);
    assert.equal(db.get("SELECT title FROM conversations WHERE id = ?", conversationId).title, "Phase two timing");
    assert.deepEqual(first.card.items.map((item) => item.state), ["done", "done"]);
    // What the person has open stays open.
    assert.equal(service.view().current.conversation.id, conversationId);
    // In Activity, each like the person's own, and one line for the answer.
    assert.equal(db.get("SELECT count(*) AS n FROM events WHERE type = 'lead.changes'").n, 1);
    assert.equal(db.get("SELECT count(*) AS n FROM events WHERE type = 'conversation.moved'").n, 1);
    // Read once: a second reading makes nothing again.
    assert.equal((await service.manage.afterRequest(first.requestId)).ok, false);
    // The next request says what became of them.
    const second = await say("Thanks.", "You're welcome.");
    assert.match(second.input[0].text, /What happened to the changes of your last answer:\n- made: Moved \u{201c}Old boss notes\u{201d} to Boss/u);
    assert.equal(second.made.changes, 0);

    // Undo: made back, and that kind asks again.
    const moved = first.card.items[0];
    assert.equal((await service.manage.undo({ changeId: moved.id })).ok, true);
    assert.equal(db.get("SELECT project_id FROM conversations WHERE id = ?", other).project_id, null);
    assert.equal(service.manage.ofMessage(first.reply).items[0].learnt, "asks");
    assert.equal(service.manage.doesItself("move_chat"), false);
    assert.equal((await service.manage.undo({ changeId: moved.id })).ok, false, "undone once");
    // Changed since: left as it is.
    service.renameConversation({ id: conversationId, title: "My own title" });
    const renamed = await service.manage.undo({ changeId: first.card.items[1].id });
    assert.deepEqual([renamed.ok, renamed.code], [false, "changed_since"]);
    assert.equal(db.get("SELECT title FROM conversations WHERE id = ?", conversationId).title, "My own title");
  }));

test("a kind that asks waits for the person's yes; three yeses in a row and it does it by itself; a No starts it asking again", () =>
  withWorkspace("h6-lead-app-learn", async (workspace) => {
    const { service, db, say } = await setup(workspace);
    const ruleAnswer = (text) => `I'd keep that as a rule.\n\n${CHANGES_LABEL}\n${line({ do: "add_rule", text })}`;
    const one = await say("Tests first, remember.", ruleAnswer("Run the tests before a screenshot."));
    assert.deepEqual([one.made.done, one.made.asking], [0, 1]);
    const ask = one.card.items[0];
    assert.equal(ask.state, "asking");
    assert.match(ask.ask.title, /^Claude wants to write a rule for Boss/);
    assert.equal(ask.ask.exact, "Run the tests before a screenshot.");
    assert.equal(ask.ask.yeses, 0);
    assert.equal(db.get("SELECT count(*) AS n FROM memory_items WHERE kind = 'rule'").n, 0, "nothing before the yes");
    // A No: nothing made, and the count starts again.
    assert.equal((await service.manage.answer({ changeId: ask.id, yes: false })).ok, true);
    assert.equal(db.get("SELECT count(*) AS n FROM memory_items WHERE kind = 'rule'").n, 0);
    assert.equal((await service.manage.answer({ changeId: ask.id, yes: true })).ok, false, "answered once");
    for (let index = 1; index <= 3; index += 1) {
      const next = await say(`Rule ${index}`, ruleAnswer(`Rule number ${index}.`));
      assert.equal(next.made.asking, 1, `rule ${index} asks`);
      assert.equal((await service.manage.answer({ changeId: next.card.items[0].id, yes: true })).made, 1);
      if (index === 3) assert.equal(service.manage.ofMessage(next.reply).items[0].learnt, "does");
    }
    // The rule is the person's, written on their word, with the AI's name beside it.
    const rule = db.get("SELECT * FROM memory_items WHERE kind = 'rule' ORDER BY rowid DESC LIMIT 1");
    assert.deepEqual([rule.written_by, rule.writer_label], ["person", "Claude"]);
    // Now it does it by itself, and shows it with Undo.
    const by = await say("And one more.", ruleAnswer("Short reports."));
    assert.deepEqual([by.made.done, by.made.asking], [1, 0]);
    assert.equal(service.manage.trustView().find((row) => row.kind === "rule").how, "3 yeses in a row");
    // The person pins it to Always ask.
    service.manage.setPin({ kind: "rule", pin: "ask" });
    const pinned = await say("Another.", ruleAnswer("Plain words."));
    assert.equal(pinned.made.asking, 1);
    assert.throws(() => service.manage.setPin({ kind: "link_folder", pin: "do" }), /always asks/);
  }));

test("what is not on the list, on another account, in the sample or too much at once is refused or asked", () =>
  withWorkspace("h6-lead-app-limits", async (workspace) => {
    const { service, db, boss, conversationId, say } = await setup(workspace);
    await service.loadSample();
    const sample = db.get("SELECT id FROM conversations WHERE origin = 'fixture' LIMIT 1").id;
    const refused = await say(
      "Do things.",
      `Trying.\n\n${CHANGES_LABEL}\n${line({ do: "set_limits", answers: 999 })}\n${line({ do: "archive_chat", chat: sample })}\n${line({ do: "rename_chat", chat: "cnv_ZZZZZZZZZZZZ", title: "x" })}\n${line({ do: "link_folder", project: boss, folder: "C:/nowhere" })}\n${line({ do: "stand_ins", project: boss, on: true })}`,
    );
    assert.deepEqual(refused.card.items.map((item) => item.state), ["refused", "refused", "refused", "refused", "asking"]);
    assert.match(refused.card.items[3].why, /cannot have a folder in this build/);
    assert.match(refused.card.items[1].why, /not one the app may change/);
    // A critical kind asks, whatever the person pinned.
    assert.match(refused.card.items[4].ask.pill, /^Always asks/);
    // The sample is never named to the AI.
    assert.ok(!refused.input[0].text.includes(sample));
    // More than twenty at once: one ask for all of them, which teaches nothing.
    const many = Array.from({ length: MOST_AT_ONCE + 1 }, (_, index) => line({ do: "add_note", kind: "fact", text: `Fact ${index}.` })).join("\n");
    const batch = await say("Note all of it.", `OK.\n\n${CHANGES_LABEL}\n${many}`);
    assert.equal(batch.made.asking, MOST_AT_ONCE + 1);
    assert.equal(batch.card.items[0].batch, true);
    const yes = await service.manage.answer({ changeId: batch.card.items[0].id, yes: true });
    assert.equal(yes.made, MOST_AT_ONCE + 1);
    assert.equal(service.manage.trustOf("note").yeses, 0, "a batch teaches nothing");
    // Undo all.
    const all = await service.manage.undoAll({ messageId: batch.reply });
    assert.equal(all.undone, MOST_AT_ONCE + 1);
    assert.equal(db.get("SELECT count(*) AS n FROM memory_items WHERE kind = 'fact' AND state = 'kept'").n, 0);
    assert.equal(db.get("SELECT title FROM conversations WHERE id = ?", conversationId).title, "Talk");
  }));

test("a note of what the person decided, added or corrected by the AI, always asks, even where notes are made without asking (D299)", () =>
  withWorkspace("h6-lead-app-decided", async (workspace) => {
    const { service, db, say } = await setup(workspace);
    const first = await say("Note it.", `OK.\n\n${CHANGES_LABEL}\n${line({ do: "add_note", kind: "fact", text: "The app uses km." })}\n${line({ do: "add_note", kind: "decided", text: "How undated walks count is open." })}`);
    assert.deepEqual(first.card.items.map((item) => item.state), ["done", "asking"]);
    assert.match(first.card.items[1].ask.pill, /^Always asks, your decision/);
    assert.equal(db.get("SELECT count(*) AS n FROM memory_items WHERE kind = 'decided'").n, 0, "nothing decided is kept before the person's yes");
    assert.throws(() => service.manage.setPin({ kind: "decided_note", pin: "do" }), /always asks you/);
    const yes = await service.manage.answer({ changeId: first.card.items[1].id, yes: true });
    assert.equal(yes.made, 1);
    const decided = db.get("SELECT id FROM memory_items WHERE kind = 'decided' AND state = 'kept'").id;
    const fact = db.get("SELECT id FROM memory_items WHERE kind = 'fact' AND state = 'kept'").id;
    const second = await say("Fix them.", `OK.\n\n${CHANGES_LABEL}\n${line({ do: "change_note", note: fact, text: "The app uses kilometres." })}\n${line({ do: "change_note", note: decided, text: "Undated walks are left out." })}`);
    assert.deepEqual(second.card.items.map((item) => item.state), ["done", "asking"], "correcting a decision asks too");
    assert.equal(service.manage.trustOf("decided_note").yeses, 0, "a kind that always asks learns nothing");
  }));

// ---- in a Team Lead chat ------------------------------------------------------------------------

test("in a Team Lead chat the lead is told what it may change when it plans and reports, and its direct answer's changes are made", () =>
  withWorkspace("h6-lead-app-run", async (workspace) => {
    const AIS = [
      { id: "claude-code", label: "Claude", provider: "Anthropic" },
      { id: "codex-chat", label: "ChatGPT", provider: "OpenAI" },
    ];
    const scripted = Object.fromEntries(AIS.map((ai) => [ai.label, scriptedAdapter({ id: ai.id, label: `${ai.label} stand-in`, providers: [ai.provider.toLowerCase()], routes: ["subscription"], describes: { label: ai.label, provider: ai.provider, route: "subscription" } })]));
    const { db, service } = workspace.open({ adapters: Object.values(scripted).map((one) => one.adapter), requestLimits: fast });
    const { host } = hostFor(service);
    for (const ai of AIS) assert.equal((await host.checkConnection({ id: service.connectionFor({ adapterId: ai.id }).id })).ok, true);
    const projectId = service.createProject({ name: "Research" }).id;
    const conversationId = service.createConversation({ projectId, title: "Goal" }).id;
    assert.equal(db.get("SELECT mode FROM conversations WHERE id = ?", conversationId).mode, "orchestra");
    const ended = [];
    const runs = createRunEngine({ db, records: service.records, book: service.requests, host, policyOf: () => service.leadPolicy(), root: join(workspace.dir, "runs"), forbidden: [], instance: host.instance, appBlock: (id) => service.manage.blockFor(id), onEnded: (run) => ended.push(run) });
    service.useRuns(runs);
    const started = await runs.submit({ conversationId, body: "Call this chat License check." });
    assert.equal(started.ok, true, started.message);
    await eventually(() => scripted.Claude.calls.sent.length === 1, 5_000, "the lead was not asked");
    const input = scripted.Claude.lastRequest().input;
    assert.equal(input[0].role, "app");
    assert.match(input[0].text, /In this turn, write changes only if you answer the person directly/);
    scripted.Claude.acknowledge();
    scripted.Claude.content(`Renamed it.\n\n${CHANGES_LABEL}\n${line({ do: "rename_chat", chat: conversationId, title: "License check" })}`);
    scripted.Claude.complete();
    await eventually(() => ended.length === 1, 5_000, "the run did not end");
    const made = await service.manage.afterRun(ended[0]);
    assert.deepEqual([made.ok, made.done], [true, 1]);
    assert.equal(db.get("SELECT title FROM conversations WHERE id = ?", conversationId).title, "License check");
    // A plan with changes at its end is still read as a plan.
    const team = [{ seatId: "par_AAAAAAAAAAAA", name: "Claude", lead: true, tools: { web: true, files: false, commands: false } }];
    const planText = `Plan.\n\n\`\`\`json\n${JSON.stringify({ goal: "g", done_when: "d", steps: [{ to: "Claude", task: "t", tools: [], after: [] }] })}\n\`\`\`\n\n${CHANGES_LABEL}\n\`\`\`json\n${line({ do: "new_project", name: "X" })}\n\`\`\``;
    assert.equal(readPlan(shownText(planText), team).kind, "plan");
  }));

test("D362: Keep them up to date reads as off until it is turned on, so turning it on can be undone; and a note changed since is not undone", () =>
  withWorkspace("h6-lead-app-undo", async (workspace) => {
    const { service, db, say } = await setup(workspace);
    service.manage.setPin({ kind: "note", pin: "do" });
    const noted = await say("Remember the port.", `Noted.\n\n${CHANGES_LABEL}\n${line({ do: "add_note", kind: "fact", text: "The port is 9000" })}`);
    const item = noted.card.items[0];
    assert.equal(item.state, "done", item.why);
    const id = db.get("SELECT id FROM memory_items WHERE body = 'The port is 9000'").id;
    service.changeNote({ id, body: "The port is 9001, always" });
    const undone = await service.manage.undo({ changeId: item.id });
    assert.deepEqual([undone.ok, undone.code], [false, "changed_since"]);
    assert.equal(db.get("SELECT state FROM memory_items WHERE id = ?", id).state, "kept", "the person's own words are not taken away");
    // One left as it was is.
    const second = await say("And the host.", `Noted.\n\n${CHANGES_LABEL}\n${line({ do: "add_note", kind: "fact", text: "The host is local" })}`);
    assert.equal((await service.manage.undo({ changeId: second.card.items[0].id })).ok, true);
    assert.equal(db.get("SELECT state FROM memory_items WHERE body = 'The host is local'").state, "forgotten");

    assert.equal(service.records.setting("claude_code_auto", null), null);
    const on = await say("Keep my Claude Code chats up to date.", `On.\n\n${CHANGES_LABEL}\n${line({ do: "keep_imports", on: true })}`);
    let kept = on.card.items[0];
    if (kept.state === "asking") {
      await service.manage.answer({ changeId: kept.id, yes: true });
      kept = service.manage.ofMessage(on.reply).items[0];
    }
    assert.equal(kept.state, "done", kept.why);
    assert.equal(service.records.setting("claude_code_auto", null), true);
    assert.equal((await service.manage.undo({ changeId: kept.id })).ok, true);
    assert.equal(service.records.setting("claude_code_auto", null), false);
  }));
