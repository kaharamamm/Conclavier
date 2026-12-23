// The sample workspace: it is there only when asked for, everything in it is
// marked, and it can be taken out again without taking anything of the
// person's with it.

import assert from "node:assert/strict";
import test from "node:test";
import { withWorkspace } from "./support/helpers.mjs";

const FIXTURE_TABLES = ["projects", "conversations", "participants", "messages", "assets", "runs", "tasks", "events", "usage_observations"];
const fixtureRows = (db) => Object.fromEntries(FIXTURE_TABLES.map((table) => [table, db.get(`SELECT count(*) AS n FROM ${table} WHERE origin = 'fixture'`).n]));

test("the sample is added only on request, and every record of it is marked as sample", () =>
  withWorkspace("sample", async (workspace) => {
    let opened = workspace.open();
    assert.equal(opened.service.view().sampleLoaded, false);
    assert.ok(Object.values(fixtureRows(opened.db)).every((count) => count === 0), "a new workspace holds no sample row");

    assert.deepEqual(await opened.service.loadSample(), { ok: true });
    opened.db.close();
    opened = workspace.open();
    const view = opened.service.view();
    assert.equal(view.sampleLoaded, true);
    assert.deepEqual(view.projects.map((project) => [project.name, project.sample]), [["Workspace app", true], ["Lore-Forge", true], ["Stage lights", true]]);
    assert.deepEqual(view.projects[0].conversations.map((row) => [row.title, row.sample]), [["Workspace design", true], ["Provider research", true]]);
    assert.deepEqual(view.recent.map((row) => [row.title, row.sample]).sort(), [["A smaller orchestra", true], ["Creative experiments", true]]);

    const current = view.current;
    assert.deepEqual([current.conversation.title, current.conversation.topic, current.conversation.mode, current.sample], ["Workspace design", "One workspace. Your choice of team.", "orchestra", true]);
    assert.deepEqual(current.messages.map((message) => [message.authorLabel, message.modelLabel, message.tag, message.sample]), [["You", null, "SAMPLE", true], ["Team Lead", "GPT", "SAMPLE", true]]);
    assert.deepEqual(current.messages[1].labels, ["Editable roles", "Bounded context", "Human decisions"]);
    assert.ok(current.rosters.orchestra.every((seat) => seat.sample && seat.modelVerified === false && seat.canRun === false));
    assert.deepEqual(current.rosters.orchestra.map((seat) => [seat.roleLabel, seat.model, seat.avatar, seat.tone]), [
      ["Team Lead", "GPT", "G", "lead"],
      ["Orchestrator", "Opus 5.5", "O", "orch"],
      ["Worker", "Fable 5.2", "F", null],
      ["Research", "Sonnet", "S", null],
      ["Media tool", "Local runtime", "\u{25c7}", null],
    ]);

    // The delegated work is a record that can be looked into, marked as a sample.
    const card = current.messages[1].tasks[0];
    assert.deepEqual([card.title, card.subtitle, card.pill, card.sample, card.tone], ["Brief \u{2192} Orchestrator", "Opus 5.5 \u{b7} Medium effort preset", "Sample handoff", true, "orch"]);
    assert.deepEqual(card.items.map((item) => [item.label, item.text]), [
      ["Fable 5.2", "Implementation slice and validation"],
      ["Sonnet", "Interpret relevant files after exact search"],
      ["Local runtime", "Optional compatible media experiment"],
    ]);
    const context = opened.service.taskContext({ taskId: card.id });
    assert.deepEqual([context.sample, context.status, context.fromLabel, context.toLabel], [true, "sample", "GPT", "Opus 5.5"]);
    assert.deepEqual(context.lines.map(([label]) => label), ["Goal", "Scope", "Acceptance", "Reference"]);
    assert.deepEqual([current.run.sample, current.run.status], [true, "sample"]);
    assert.deepEqual(current.run.steps.map((step) => [step.title, step.edge]), [
      ["GPT \u{2192} Opus 5.5", "lead-orch"],
      ["Opus 5.5 \u{2192} Fable 5.2", "orch-workers"],
      ["Opus 5.5 \u{2192} Sonnet", "orch-workers"],
      ["Results \u{2192} GPT", "lead-orch"],
    ]);
    assert.ok(current.run.steps.every((step) => current.rosters.orchestra.some((seat) => seat.id === step.node)));
    assert.equal(opened.db.get("SELECT count(*) AS n FROM runs WHERE status <> 'sample'").n, 0, "no run claims to have happened");
    assert.equal(opened.db.get("SELECT count(*) AS n FROM tasks WHERE dispatched_at IS NOT NULL OR acknowledged_at IS NOT NULL OR ended_at IS NOT NULL").n, 0, "no task claims to have been sent or received");

    // Its events are in the ledger, each marked.
    assert.deepEqual(current.events.map((event) => [event.type, event.sample]), [["task.prepared", true], ["task.dispatched", true], ["task.dispatched", true], ["task.dispatched", true], ["run.results_returned", true]]);
    assert.deepEqual([current.events[0].avatar, current.events[0].tone, current.events[1].avatar], ["G", "lead", "\u{2197}"]);

    // Its usage is called an example, and is nobody's accounting.
    assert.deepEqual([current.usage.sample, current.usage.tokens.display, current.usage.tokens.caption, current.usage.context.display, current.usage.context.caption, current.usage.context.percent], [true, "12.4k", "Example tokens used", "18%", "Example context used", 18]);
    assert.deepEqual(current.usage.providerAccounting, []);
    assert.equal(opened.db.get("SELECT count(*) AS n FROM usage_observations WHERE origin <> 'fixture'").n, 0);
    assert.equal(view.liveCount, 0, "the sample connects nothing");

    // Its files are real files that came with the app.
    assert.deepEqual(current.library.map((asset) => [asset.name, asset.mediaKind, asset.preview, asset.status, asset.sample]), [
      ["Workspace direction", "image", "image", "available", true],
      ["workspace-brief.md", "document", "text", "available", true],
    ]);
    assert.deepEqual(current.messages[1].assets.map((asset) => asset.name), ["workspace-brief.md"]);
    const text = await opened.service.assetText({ id: current.messages[1].assets[0].id });
    assert.match(text.text, /comes with Conclavier as sample data/);

    // Added once.
    assert.deepEqual([(await opened.service.loadSample()).ok, (await opened.service.loadSample()).code], [false, "already_loaded"]);
  }));

test("the sample workspace and the person's own records are kept apart", () =>
  withWorkspace("sample-apart", async (workspace) => {
    const { service } = workspace.open();
    const mine = service.createProject({ name: "Mine" }).id;
    const talk = service.createConversation({ projectId: mine, title: "My talk" }).id;
    await service.loadSample();
    const view = service.view();
    const sampleProject = view.projects.find((project) => project.sample);
    const sampleTalk = sampleProject.conversations[0];
    const sampleLoose = view.recent.find((row) => row.sample);

    // Every row says which it is, so the page can list them apart.
    assert.deepEqual(view.projects.map((project) => [project.name, project.sample]), [["Mine", false], ["Workspace app", true], ["Lore-Forge", true], ["Stage lights", true]]);
    assert.ok(view.recent.every((row) => row.sample === true));

    // Nothing of the person's is filed in the sample, and nothing of the sample among the person's.
    assert.throws(() => service.createConversation({ projectId: sampleProject.id }), /kept apart from your own/);
    assert.throws(() => service.moveConversation({ id: talk, projectId: sampleProject.id }), /cannot be moved into a sample project/);
    assert.throws(() => service.moveConversation({ id: sampleTalk.id, projectId: mine }), /stays in the sample workspace/);
    assert.throws(() => service.moveConversation({ id: sampleTalk.id, projectId: null }), /stays in the sample workspace/);
    assert.throws(() => service.moveConversation({ id: sampleLoose.id, projectId: mine }), /stays in the sample workspace/);
    const after = service.view();
    assert.deepEqual(after.projects.find((project) => project.id === mine).conversations.map((row) => row.title), ["My talk"]);
    assert.deepEqual(after.projects.find((project) => project.id === sampleProject.id).conversations.map((row) => row.title), ["Workspace design", "Provider research"]);

    // A conversation of the person's own still starts in their project, or in none.
    const own = service.createConversation({ projectId: null, title: "Outside" }).id;
    assert.deepEqual(service.view().recent.filter((row) => !row.sample).map((row) => row.id), [own]);

    // No seat of any team is said to be connected, the sample's included.
    service.openConversation({ id: sampleTalk.id });
    assert.ok(Object.values(service.view().current.rosters).flat().every((seat) => seat.connected === false && seat.canRun === false));
  }));

test("the sample is taken out whole, and nothing of the person's goes with it", () =>
  withWorkspace("sample-remove", async (workspace) => {
    const { service, db } = workspace.open();
    const mine = service.createProject({ name: "Mine" }).id;
    const talk = service.createConversation({ projectId: mine, title: "My talk" }).id;
    service.addMessage({ conversationId: talk, body: "my own words" });
    const before = { events: service.records.eventCount(), view: service.view().projects };

    await service.loadSample();
    assert.ok(fixtureRows(db).conversations === 4);
    assert.equal(service.view().current.sample, true);

    assert.deepEqual(service.removeSample(), { ok: true, removed: 4, kept: 0 });
    assert.ok(Object.values(fixtureRows(db)).every((count) => count === 0), JSON.stringify(fixtureRows(db)));
    const view = service.view();
    assert.equal(view.sampleLoaded, false);
    assert.deepEqual(view.projects, before.view);
    assert.deepEqual(view.recent, []);
    assert.equal(view.current, null, "what was open is gone, so nothing is open");
    // The person's own ledger is whole, with a line for adding and for removing.
    assert.equal(service.records.eventCount(), before.events + 2);
    service.openConversation({ id: talk });
    assert.deepEqual(service.view().current.messages.map((message) => message.body), ["my own words"]);

    // It can be added again afterwards.
    assert.deepEqual(await service.loadSample(), { ok: true });
  }));

test("a sample conversation that holds something the person wrote is kept, and said to be kept", () =>
  withWorkspace("sample-keep", async (workspace) => {
    const { service, db } = workspace.open();
    await service.loadSample();
    const design = service.view().current.conversation.id;
    service.addMessage({ conversationId: design, body: "a real note, written into the sample" });
    const creative = service.view().recent.find((row) => row.title === "Creative experiments").id;
    service.saveDraft({ conversationId: creative, body: "a draft I have not finished" });

    const outcome = service.removeSample();
    assert.deepEqual(outcome, { ok: true, removed: 2, kept: 2 });
    const view = service.view();
    assert.deepEqual(view.projects.map((project) => project.name), ["Workspace app"], "the project of the kept conversation stays; the empty sample projects go");
    assert.deepEqual(view.projects[0].conversations.map((row) => row.title), ["Workspace design"]);
    assert.deepEqual(view.recent.map((row) => row.title), ["Creative experiments"]);
    service.openConversation({ id: design });
    const current = service.view().current;
    assert.deepEqual(current.messages.map((message) => message.tag), ["SAMPLE", "SAMPLE", "SAVED HERE \u{b7} NOT SENT"], "it is kept whole, with its sample parts still marked");
    assert.equal(current.messages.at(-1).body, "a real note, written into the sample");
    service.openConversation({ id: creative });
    assert.equal(service.view().current.draft.body, "a draft I have not finished");
    assert.match(db.get("SELECT summary FROM events WHERE type = 'sample.removed'").summary, /2 sample conversations were kept because they hold something you wrote or attached/);
    assert.equal(view.sampleLoaded, true);
  }));
