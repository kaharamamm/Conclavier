// What the workspace does with projects, conversations, messages, modes,
// teams, presets, connections and settings, and that all of it is still
// there after the app has been closed and opened again.
//
// No provider is involved anywhere here, and none can be: the service has no
// way to reach one.

import assert from "node:assert/strict";
import test from "node:test";
import { checkEffort } from "../renderer/logic.js";
import { InputError, LIMITS } from "../src/domain/validate.mjs";
import { withWorkspace } from "./support/helpers.mjs";
import { readPolicy } from "../src/runs/policy.mjs";

const DEFAULT_LEAD = readPolicy(null);

// Closes the workspace and opens it again, as a restart of the app does.
function restart(workspace, opened) {
  opened.db.close();
  return workspace.open();
}

test("a new workspace holds nothing made up: no project, no conversation, no sample", () =>
  withWorkspace("empty", (workspace) => {
    const { service } = workspace.open();
    const view = service.view();
    assert.deepEqual(view.projects, []);
    assert.deepEqual(view.recent, []);
    assert.equal(view.current, null);
    assert.equal(view.sampleLoaded, false);
    assert.equal(view.liveCount, 0);
    assert.deepEqual(view.connections.map((connection) => [connection.label, connection.status.label, connection.status.live]), [
      ["OpenAI", "Not connected", false],
      ["Anthropic", "Not connected", false],
      ["Local runtime", "Not connected", false],
    ]);
    assert.deepEqual(view.presets.map((preset) => preset.mode).sort(), ["direct", "group", "orchestra"]);
    assert.equal(view.app.adapters, 0);
  }));

test("projects are created, renamed and selected, and are there after a restart", () =>
  withWorkspace("projects", (workspace) => {
    let opened = workspace.open();
    const first = opened.service.createProject({ name: "  Field   notes " }).id;
    const second = opened.service.createProject({ name: "Second" }).id;
    opened.service.renameProject({ id: first, name: "Field notes, renamed" });
    opened.service.selectProject({ id: first });

    opened = restart(workspace, opened);
    const view = opened.service.view();
    assert.deepEqual(view.projects.map((project) => [project.id, project.name]), [[first, "Field notes, renamed"], [second, "Second"]]);
    assert.equal(view.settings.selectedProjectId, first);
    assert.equal(view.current.project.name, "Field notes, renamed");
    assert.equal(view.current.conversation, null, "an empty project is shown as empty");
    assert.equal(opened.service.renameProject({ id: first, name: "Field notes, renamed" }).changed, false, "the same name again is not a change");
  }));

test("conversations are created, renamed, given a topic, moved, archived, restored and reopened, and are there after a restart", () =>
  withWorkspace("conversations", (workspace) => {
    let opened = workspace.open();
    const { service } = opened;
    const projectA = service.createProject({ name: "A" }).id;
    const projectB = service.createProject({ name: "B" }).id;
    const one = service.createConversation({ projectId: projectA, title: "One" }).id;
    const two = service.createConversation({ projectId: projectA }).id;
    const loose = service.createConversation({ projectId: null, title: "No project" }).id;

    service.renameConversation({ id: one, title: "One, renamed", topic: "What this is about" });
    service.moveConversation({ id: two, projectId: projectB });
    service.archiveConversation({ id: loose, archived: true });
    service.openConversation({ id: one });

    opened = restart(workspace, opened);
    let view = opened.service.view();
    const a = view.projects.find((project) => project.id === projectA);
    const b = view.projects.find((project) => project.id === projectB);
    assert.deepEqual(a.conversations.map((row) => row.title), ["One, renamed"]);
    assert.deepEqual(b.conversations.map((row) => row.title), ["New conversation"]);
    assert.deepEqual(view.recent, [], "an archived conversation is not listed");
    assert.deepEqual(view.recentArchived.map((row) => row.title), ["No project"], "and is kept");
    assert.equal(view.current.conversation.id, one, "the conversation that was open is open again");
    assert.equal(view.current.conversation.topic, "What this is about");
    assert.equal(view.current.project.id, projectA);

    opened.service.archiveConversation({ id: loose, archived: false });
    opened.service.moveConversation({ id: two, projectId: null });
    view = opened.service.view();
    assert.deepEqual(view.recent.map((row) => row.title).sort(), ["New conversation", "No project"]);

    // Selecting a project opens what was last open in it.
    opened.service.selectProject({ id: projectB });
    assert.equal(opened.service.view().current.conversation, null);
    opened.service.selectProject({ id: projectA });
    assert.equal(opened.service.view().current.conversation.id, one);
  }));

test("a direct chat has one assistant and needs no team lead and no orchestrator", () =>
  withWorkspace("direct", (workspace) => {
    const { service } = workspace.open();
    const id = service.createConversation({ projectId: null }).id;
    const current = service.view().current;
    assert.equal(current.conversation.mode, "direct", "a new conversation is a direct chat");
    assert.deepEqual(current.rosters.direct.map((seat) => seat.role), ["assistant"]);
    assert.equal(current.composer.pill, "GPT \u{b7} Direct");

    // It works as a conversation by itself.
    service.addMessage({ conversationId: id, body: "Just the two of us." });
    assert.equal(service.view().current.messages.length, 1);

    // A lead or an orchestrator is not a seat a direct chat has.
    assert.throws(() => service.saveRoster({ conversationId: id, mode: "direct", participants: [{ role: "lead", model: "GPT" }] }), InputError);
    assert.throws(() => service.saveRoster({ conversationId: id, mode: "direct", participants: [{ role: "assistant" }, { role: "assistant" }] }), /at most one Assistant/);
    assert.throws(() => service.saveRoster({ conversationId: id, mode: "direct", participants: [] }), /needs one Assistant/);

    // The assistant can be any model, or none yet.
    service.saveRoster({ conversationId: id, mode: "direct", participants: [{ id: current.rosters.direct[0].id, role: "assistant", roleLabel: "Assistant", model: "" }] });
    assert.equal(service.view().current.composer.pill, "No model chosen \u{b7} Direct");
  }));

test("an orchestra works without an orchestrator, and no model is tied to a role", () =>
  withWorkspace("orchestra", (workspace) => {
    const { service } = workspace.open();
    const id = service.createConversation({ projectId: null, mode: "orchestra" }).id;
    const seats = service.view().current.rosters.orchestra;
    assert.deepEqual(seats.map((seat) => seat.role), ["lead", "orchestrator", "worker", "worker", "specialist"]);

    // Drop the orchestrator, and put other models in every remaining seat.
    const kept = seats.filter((seat) => seat.role !== "orchestrator").map((seat, index) => ({ id: seat.id, role: seat.role, roleLabel: seat.roleLabel, duty: seat.duty, model: `Some other model ${index}`, effort: null }));
    const saved = service.saveRoster({ conversationId: id, mode: "orchestra", participants: kept });
    assert.equal(saved.changed, true);
    const after = service.view().current;
    assert.deepEqual(after.rosters.orchestra.map((seat) => seat.role), ["lead", "worker", "worker", "specialist"]);
    assert.deepEqual(after.rosters.orchestra.map((seat) => seat.model), ["Some other model 0", "Some other model 1", "Some other model 2", "Some other model 3"]);
    // Since H4 a chat of the person's in this mode talks to the lead of its
    // team, the group's AIs (runs.test.mjs); the roster above is O1's.
    assert.equal(after.composer.lead, true);

    assert.throws(() => service.saveRoster({ conversationId: id, mode: "orchestra", participants: [{ role: "worker", model: "A worker alone" }] }), /needs one Team Lead/);
  }));

test("each mode keeps a team of its own; the mode and all three teams are there after a restart", () =>
  withWorkspace("modes", (workspace) => {
    let opened = workspace.open();
    const id = opened.service.createConversation({ projectId: null }).id;
    const before = opened.service.view().current.rosters;

    opened.service.saveRoster({ conversationId: id, mode: "group", participants: [{ role: "member", roleLabel: "Critic", model: "Model G1" }, { role: "member", roleLabel: "Builder", model: "Model G2", effort: "high" }] });
    opened.service.setMode({ id, mode: "group" });
    assert.equal(opened.service.view().current.composer.pill, "Group chat \u{b7} asked at the same time");
    opened.service.setMode({ id, mode: "orchestra" });

    opened = restart(workspace, opened);
    const current = opened.service.view().current;
    assert.equal(current.conversation.mode, "orchestra");
    assert.deepEqual(current.rosters.group.map((seat) => [seat.roleLabel, seat.model, seat.effort]), [["Critic", "Model G1", null], ["Builder", "Model G2", "high"]]);
    assert.deepEqual(current.rosters.direct.map((seat) => seat.id), before.direct.map((seat) => seat.id), "the direct team was not touched");
    assert.deepEqual(current.rosters.orchestra.map((seat) => seat.id), before.orchestra.map((seat) => seat.id), "nor the orchestra");

    // The next new conversation starts in the mode last chosen.
    const next = opened.service.createConversation({ projectId: null }).id;
    assert.equal(opened.service.view().current.conversation.id, next);
    assert.equal(opened.service.view().current.conversation.mode, "orchestra");
    assert.equal(opened.service.setMode({ id: next, mode: "orchestra" }).changed, false);
    assert.throws(() => opened.service.setMode({ id: next, mode: "swarm" }), InputError);
  }));

test("a team is edited seat by seat: role name, provider, model, effort, order, added and removed", () =>
  withWorkspace("team", (workspace) => {
    let opened = workspace.open();
    const { service } = opened;
    const id = service.createConversation({ projectId: null, mode: "orchestra" }).id;
    const view = service.view();
    const anthropic = view.connections.find((connection) => connection.label === "Anthropic");
    const [lead, orchestrator, worker, research, media] = view.current.rosters.orchestra;
    assert.equal(orchestrator.effort, "medium");
    assert.equal(orchestrator.effortState, "unverified", "an effort asked for is not an effort a model was seen to take");
    assert.equal(orchestrator.modelVerified, false);
    assert.equal(orchestrator.canRun, false);

    const result = service.saveRoster({
      conversationId: id,
      mode: "orchestra",
      participants: [
        { id: lead.id, role: "lead", roleLabel: "Team Lead", duty: lead.duty, connectionId: anthropic.id, model: "Opus 5.5", effort: "high" },
        { id: research.id, role: "worker", roleLabel: "Reader", duty: "Reads", connectionId: research.connectionId, model: research.model },
        { id: worker.id, role: "worker", roleLabel: worker.roleLabel, duty: worker.duty, connectionId: worker.connectionId, model: worker.model },
        { role: "specialist", roleLabel: "Voice", duty: "Speech", provider: "Somewhere local", model: "A local voice model" },
      ],
    });
    assert.equal(result.changed, true);

    opened = restart(workspace, opened);
    const seats = opened.service.view().current.rosters.orchestra;
    assert.deepEqual(seats.map((seat) => [seat.role, seat.roleLabel, seat.model, seat.effort]), [
      ["lead", "Team Lead", "Opus 5.5", "high"],
      ["worker", "Reader", "Sonnet", null],
      ["worker", "Worker", "Fable 5.2", null],
      ["specialist", "Voice", "A local voice model", null],
    ]);
    assert.equal(seats[0].connectionLabel, "Anthropic");
    assert.equal(seats[0].provider, "Anthropic");
    assert.equal(seats[3].provider, "Somewhere local");
    assert.equal(seats[3].connectionLabel, null);

    // The seats that left are marked, not erased.
    const db = opened.db;
    assert.equal(db.get("SELECT removed_at IS NOT NULL AS gone FROM participants WHERE id = ?", orchestrator.id).gone, 1);
    assert.equal(db.get("SELECT removed_at IS NOT NULL AS gone FROM participants WHERE id = ?", media.id).gone, 1);

    const ledger = opened.service.view().current.events.map((event) => event.summary).join("\n");
    assert.match(ledger, /Team for Team Lead changed: .*model GPT \u{2192} Opus 5\.5.*removed Orchestrator \(Opus 5\.5\)/su);
    assert.match(ledger, /was created\. Mode: Team Lead\./);

    // Saving the same team again changes nothing and writes nothing.
    const events = opened.service.records.eventCount();
    const same = opened.service.saveRoster({ conversationId: id, mode: "orchestra", participants: seats.map((seat) => ({ id: seat.id, role: seat.role, roleLabel: seat.roleLabel, duty: seat.duty, connectionId: seat.connectionId, provider: seat.provider, model: seat.model, effort: seat.effort })) });
    assert.equal(same.changed, false);
    assert.equal(opened.service.records.eventCount(), events);

    // A seat from another conversation cannot be slipped in.
    const other = opened.service.createConversation({ projectId: null }).id;
    assert.throws(() => opened.service.saveRoster({ conversationId: other, mode: "orchestra", participants: [{ id: seats[0].id, role: "lead", model: "x" }] }), /not one of this conversation's/);
  }));

// From the independent review of 1b1da72: with no catalog, the team's
// settings offered only low, medium and high.
test("an effort in the person's own words, such as extra-high, is kept as what was asked for, and never as supported", () =>
  withWorkspace("custom-effort", (workspace) => {
    let opened = workspace.open();
    const id = opened.service.createConversation({ projectId: null, mode: "orchestra" }).id;
    const asSent = (seats) => seats.map((seat) => ({ id: seat.id, role: seat.role, roleLabel: seat.roleLabel, duty: seat.duty, connectionId: seat.connectionId, provider: seat.provider, model: seat.model, effort: seat.effort }));
    const wanted = asSent(opened.service.view().current.rosters.orchestra);
    wanted[0].effort = "extra-high";
    wanted[2].effort = "  Extra   High ";
    wanted[3].effort = "xhigh";
    opened.service.saveRoster({ conversationId: id, mode: "orchestra", participants: wanted });
    const preset = opened.service.savePreset({ conversationId: id, mode: "orchestra", name: "With efforts of my own" }).id;

    opened = restart(workspace, opened);
    const { service } = opened;
    const seats = service.view().current.rosters.orchestra;
    assert.deepEqual(seats.map((seat) => seat.effort), ["extra-high", "medium", "extra high", "xhigh", null], "kept as typed, with case and spacing evened out");
    // Asked for, and no more: not checked against anything, not applied, and nothing can run.
    for (const seat of seats.filter((entry) => entry.effort !== null)) assert.deepEqual([seat.effortState, seat.modelVerified, seat.canRun], ["unverified", false, false], seat.effort);
    assert.equal(seats[0].effortNote, "Asked for. Whether the model takes an effort setting is not known.");
    assert.deepEqual(service.view().efforts, ["low", "medium", "high"], "what is suggested is unchanged: a word of one's own is not added to it");
    assert.match(service.view().current.events.map((event) => event.summary).join("\n"), /Team Lead: effort not set \u{2192} extra-high/u);

    // A preset carries it to another conversation.
    const other = service.createConversation({ projectId: null, mode: "orchestra" }).id;
    service.applyPreset({ conversationId: other, presetId: preset });
    assert.deepEqual(service.view().current.rosters.orchestra.map((seat) => seat.effort), ["extra-high", "medium", "extra high", "xhigh", null]);

    // What cannot be kept is refused whole, and the team stays as it was.
    const current = () => asSent(service.view().current.rosters.orchestra);
    const before = JSON.stringify(current());
    for (const bad of ["x".repeat(25), "high!", "-high", "<b>high</b>", "max; DROP TABLE", "+custom"]) {
      const attempt = current();
      attempt[1].effort = bad;
      assert.throws(() => service.saveRoster({ conversationId: other, mode: "orchestra", participants: attempt }), InputError, bad);
    }
    assert.equal(JSON.stringify(current()), before);

    // The page tells the person at once what the service will say on saving: the two agree.
    for (const typed of ["extra-high", " Extra  High ", "XHIGH", "max_2", "a".repeat(24)]) {
      const checked = checkEffort(typed);
      assert.equal(checked.ok, true, typed);
      const attempt = current();
      attempt[4].effort = typed;
      service.saveRoster({ conversationId: other, mode: "orchestra", participants: attempt });
      assert.equal(service.view().current.rosters.orchestra[4].effort, checked.value, typed);
    }
    for (const typed of ["high!", "-high", "x".repeat(25), "+custom"]) assert.equal(checkEffort(typed).ok, false, typed);

    // Set back to nothing, it is nothing again.
    const cleared = current();
    cleared[4].effort = "";
    service.saveRoster({ conversationId: other, mode: "orchestra", participants: cleared });
    assert.deepEqual([service.view().current.rosters.orchestra[4].effort, service.view().current.rosters.orchestra[4].effortState], [null, "not_set"]);
  }));

test("a preset is a starting point: applied, saved, removed, and no mode depends on one", () =>
  withWorkspace("presets", (workspace) => {
    let opened = workspace.open();
    const { service } = opened;
    const id = service.createConversation({ projectId: null, mode: "group" }).id;
    service.saveRoster({ conversationId: id, mode: "group", participants: [{ role: "member", roleLabel: "Solo", model: "My model", effort: "low" }] });
    const mine = service.savePreset({ conversationId: id, mode: "group", name: "Just one" }).id;

    const other = service.createConversation({ projectId: null, mode: "group" }).id;
    assert.equal(service.view().current.rosters.group.length, 3, "a new conversation starts from the first preset of its mode");
    service.applyPreset({ conversationId: other, presetId: mine });
    assert.deepEqual(service.view().current.rosters.group.map((seat) => [seat.roleLabel, seat.model, seat.effort]), [["Solo", "My model", "low"]]);

    // Remove every preset, the ones that came with the app included.
    for (const preset of service.view().presets) service.removePreset({ id: preset.id });
    opened = restart(workspace, opened);
    assert.deepEqual(opened.service.view().presets, [], "they stay removed; nothing puts them back");

    const bare = opened.service.createConversation({ projectId: null, mode: "orchestra" }).id;
    const rosters = opened.service.view().current.rosters;
    assert.deepEqual(rosters.orchestra.map((seat) => [seat.role, seat.model]), [["lead", ""]], "an orchestra then starts with an empty lead seat and no model");
    assert.deepEqual(rosters.direct.map((seat) => [seat.role, seat.model]), [["assistant", ""]]);
    assert.deepEqual(rosters.group.map((seat) => seat.role), ["member"]);
    opened.service.addMessage({ conversationId: bare, body: "Still a conversation." });
    assert.throws(() => opened.service.applyPreset({ conversationId: bare, presetId: mine }), /does not exist/);
  }));

test("messages are kept in order with their author, marked as not sent, and no reply is made up", () =>
  withWorkspace("messages", (workspace) => {
    let opened = workspace.open();
    const id = opened.service.createConversation({ projectId: null }).id;
    opened.service.addMessage({ conversationId: id, body: "First.\r\nWith a second line." });
    opened.service.addMessage({ conversationId: id, body: "  Second, with its spaces kept.  " });

    opened = restart(workspace, opened);
    const messages = opened.service.view().current.messages;
    assert.deepEqual(messages.map((message) => message.body), ["First.\nWith a second line.", "  Second, with its spaces kept.  "]);
    assert.deepEqual(messages.map((message) => message.seq), [1, 2]);
    assert.ok(messages.every((message) => message.authorKind === "person" && message.authorLabel === "You" && message.tag === "SAVED HERE \u{b7} NOT SENT" && message.sample === false));
    const rows = opened.db.all("SELECT author_kind, delivery, origin, provenance_id FROM messages WHERE conversation_id = ?", id);
    assert.deepEqual(rows.map((row) => ({ ...row })), [
      { author_kind: "person", delivery: "local_only", origin: "local", provenance_id: null },
      { author_kind: "person", delivery: "local_only", origin: "local", provenance_id: null },
    ]);
    assert.equal(opened.db.get("SELECT count(*) AS n FROM messages WHERE author_kind <> 'person'").n, 0, "nothing answered, because nothing was asked");
    assert.match(opened.service.view().current.events.at(-1).summary, /saved on this computer and not sent to any AI/);
  }));

test("a long conversation is read in pages, and none of it is lost", () =>
  withWorkspace("paging", (workspace) => {
    const { service } = workspace.open();
    const id = service.createConversation({ projectId: null }).id;
    for (let index = 1; index <= 205; index += 1) service.addMessage({ conversationId: id, body: `message ${index}` });
    const current = service.view().current;
    assert.equal(current.messages.length, 200);
    assert.equal(current.messages[0].body, "message 6");
    assert.equal(current.messages.at(-1).body, "message 205");
    assert.equal(current.hasEarlier, true);
    const earlier = service.earlierMessages({ conversationId: id, beforeSeq: current.messages[0].seq });
    assert.deepEqual(earlier.messages.map((message) => message.body), ["message 1", "message 2", "message 3", "message 4", "message 5"]);
    assert.equal(earlier.hasEarlier, false);

    assert.equal(current.events.length, 100);
    assert.equal(current.hasEarlierEvents, true);
    const older = service.earlierEvents({ conversationId: id, beforeId: current.events[0].id });
    assert.equal(older.events.length, 100);
    assert.ok(older.events.at(-1).id < current.events[0].id);
  }));

test("a text that is too long is refused whole; nothing is stored shorter than it was written", () =>
  withWorkspace("limits", (workspace) => {
    const { service, db } = workspace.open();
    const id = service.createConversation({ projectId: null }).id;
    const tooLong = "x".repeat(LIMITS.body + 1);
    assert.throws(() => service.addMessage({ conversationId: id, body: tooLong }), /the limit is 100000\. Nothing was saved/);
    assert.throws(() => service.saveDraft({ conversationId: id, body: tooLong }), InputError);
    assert.throws(() => service.createProject({ name: "n".repeat(LIMITS.name + 1) }), /the limit is 120/);
    assert.equal(db.get("SELECT count(*) AS n FROM messages").n, 0);
    assert.equal(db.get("SELECT count(*) AS n FROM drafts").n, 0);

    const exactly = "y".repeat(LIMITS.body);
    service.addMessage({ conversationId: id, body: exactly });
    assert.equal(service.view().current.messages[0].body.length, LIMITS.body);
  }));

test("what the page sends is checked again: ids, types, empty names and hidden characters", () =>
  withWorkspace("input", (workspace) => {
    const { service } = workspace.open();
    const projectId = service.createProject({ name: "Checked" }).id;
    const id = service.createConversation({ projectId }).id;

    for (const bad of [undefined, null, 7, {}, "", "prj_", "cnv_AAAAAAAAAAAA", "prj_AAAAAAAAAAAA", `${projectId}' OR 1=1 --`, ["x"]]) {
      assert.throws(() => service.renameProject({ id: bad, name: "x" }), /does not exist/, `id ${JSON.stringify(bad)}`);
      assert.throws(() => service.openConversation({ id: bad }), /does not exist/);
    }
    assert.throws(() => service.createProject({ name: "   " }), /cannot be empty/);
    assert.throws(() => service.createProject({ name: 12 }), /must be text/);
    assert.throws(() => service.addMessage({ conversationId: id, body: "   \n " }), /cannot be empty/);
    assert.throws(() => service.archiveConversation({ id, archived: "yes" }), /yes or no/);
    assert.throws(() => service.moveConversation({ id, projectId: "prj_AAAAAAAAAAAA" }), /does not exist/);
    assert.throws(() => service.saveRoster({ conversationId: id, mode: "direct", participants: "everyone" }), /must be a list/);
    assert.throws(() => service.saveRoster({ conversationId: id, mode: "direct", participants: [{ role: "assistant", connectionId: "con_AAAAAAAAAAAA" }] }), /connection does not exist/);
    assert.throws(() => service.saveRoster({ conversationId: id, mode: "direct", participants: [{ role: "assistant", effort: "max; DROP" }] }), /not a word/);

    // A name that carries characters which cannot be seen, or which turn the
    // text around, is stored without them.
    service.renameProject({ id: projectId, name: "Pay\u{202e}roll\u{200b} \u{0007}plan" });
    assert.equal(service.view().projects[0].name, "Payroll plan");
  }));

test("a draft waits with its conversation, and is there after a restart", () =>
  withWorkspace("draft", (workspace) => {
    let opened = workspace.open();
    const one = opened.service.createConversation({ projectId: null, title: "One" }).id;
    const two = opened.service.createConversation({ projectId: null, title: "Two" }).id;
    opened.service.saveDraft({ conversationId: one, body: "half a thought" });

    opened = restart(workspace, opened);
    assert.equal(opened.service.view().current.conversation.id, two);
    assert.equal(opened.service.view().current.draft.body, "");
    opened.service.openConversation({ id: one });
    assert.equal(opened.service.view().current.draft.body, "half a thought");
    opened.service.addMessage({ conversationId: one, body: "half a thought, finished" });
    assert.equal(opened.service.view().current.draft.body, "", "sent, the draft is gone");
    opened.service.saveDraft({ conversationId: one, body: "again" });
    opened.service.saveDraft({ conversationId: one, body: "" });
    assert.equal(opened.db.get("SELECT count(*) AS n FROM drafts").n, 0);
  }));

test("a connection can be described and edited, and nothing that is sent can make it look connected", () =>
  withWorkspace("connections", (workspace) => {
    let opened = workspace.open();
    const { service } = opened;
    const at = new Date().toISOString();
    // Everything a page might send to claim that a connection works.
    const claim = { adapter: "anything", discovered_at: at, authenticated_at: at, reachable_at: at, verified_at: at, verifiedAt: at, capabilities_json: '{"text":true}', status: { live: true }, live: true };
    const id = service.saveConnection({ label: "My account", provider: "OpenAI", route: "subscription", notes: "Plus plan", ...claim }).id;
    service.saveConnection({ id, label: "My account, edited", provider: "OpenAI", route: "api_key", notes: "", ...claim });
    service.addConnectionModel({ connectionId: id, model: "a model I typed" });

    opened = restart(workspace, opened);
    const view = opened.service.view();
    const mine = view.connections.find((connection) => connection.id === id);
    assert.equal(mine.label, "My account, edited");
    assert.equal(mine.routeLabel, "API key (billed separately)");
    assert.deepEqual([mine.status.level, mine.status.live, mine.status.label], ["configured", false, "Not connected"]);
    assert.match(mine.status.reason, /no adapter/);
    assert.deepEqual(mine.models.map((model) => [model.model, model.verified, model.efforts]), [["a model I typed", false, null]]);
    assert.equal(view.liveCount, 0);

    const row = opened.db.get("SELECT * FROM connections WHERE id = ?", id);
    for (const column of ["adapter", "discovered_at", "authenticated_at", "reachable_at", "verified_at", "capabilities_json", "last_error"]) assert.equal(row[column], null, column);
    assert.equal(Object.keys(row).some((column) => /key|secret|token|password/i.test(column)), false, "there is no column a credential could be put in");

    // Used in a team, it is shown as what it is.
    const conversation = opened.service.createConversation({ projectId: null }).id;
    const seat = opened.service.view().current.rosters.direct[0];
    opened.service.saveRoster({ conversationId: conversation, mode: "direct", participants: [{ id: seat.id, role: "assistant", connectionId: id, model: "a model I typed", effort: "medium" }] });
    const after = opened.service.view().current.rosters.direct[0];
    assert.deepEqual([after.connectionLabel, after.connectionState, after.modelVerified, after.effortState, after.canRun], ["My account, edited", "Not connected", false, "unverified", false]);

    // Removed, it leaves the seat with its provider's name and no link.
    opened.service.removeConnection({ id });
    const left = opened.service.view();
    assert.equal(left.connections.some((connection) => connection.id === id), false);
    assert.deepEqual([left.current.rosters.direct[0].connectionId, left.current.rosters.direct[0].provider, left.current.rosters.direct[0].connectionState], [null, "OpenAI", "No connection"]);
    assert.throws(() => opened.service.saveConnection({ label: "x", provider: "y", route: "oauth-magic" }), InputError);
  }));

test("the theme, reduced motion, the open tab and how memory is kept are kept; nothing else can be set from the page", () =>
  withWorkspace("settings", (workspace) => {
    let opened = workspace.open();
    assert.equal(opened.service.view().settings.theme, null, "no theme is chosen until the person chooses one");
    opened.service.setSetting({ key: "theme", value: "light" });
    opened.service.setSetting({ key: "reduceMotion", value: true });
    opened.service.setSetting({ key: "tab", value: "files" });

    opened = restart(workspace, opened);
    assert.deepEqual(opened.service.view().settings, { theme: "light", reduceMotion: true, answersAs: "side", foldList: true, listFolded: false, textSize: "normal", sendWith: "enter", notify: true, tab: "files", voiceModel: null, voiceLanguage: "auto", voiceMic: null, memoryCapture: true, noteTaker: null, leadPolicy: DEFAULT_LEAD, judgeChoices: [], selectedProjectId: null, selectedConversationId: null });
    opened.service.setSetting({ key: "memoryCapture", value: false });
    opened = restart(workspace, opened);
    assert.equal(opened.service.view().settings.memoryCapture, false);
    for (const [key, value] of [["theme", "neon"], ["reduceMotion", "yes"], ["tab", "secrets"], ["memoryCapture", "yes"], ["noteTaker", "some-ai"], ["memory_capture", true], ["note_taker", "x"], ["textSize", "huge"], ["sendWith", "space"], ["notify", 1], ["text_size", "large"], ["send_with", "enter"], ["standin_wait", []], ["workspace_seeded", false], ["selected_conversation_id", "cnv_AAAAAAAAAAAA"], ["window_bounds", {}], ["lead_policy", {}], ["__proto__", {}]]) {
      assert.throws(() => opened.service.setSetting({ key, value }), InputError, key);
    }
    assert.deepEqual(opened.service.view().settings.theme, "light");
  }));

test("every change leaves a line in the ledger, in order, and the ledger is there after a restart", () =>
  withWorkspace("events", (workspace) => {
    let opened = workspace.open();
    const { service } = opened;
    const projectId = service.createProject({ name: "Ledger" }).id;
    const id = service.createConversation({ projectId, title: "Talk" }).id;
    service.renameConversation({ id, title: "Talk, renamed" });
    service.setMode({ id, mode: "group" });
    service.addMessage({ conversationId: id, body: "hello" });
    service.archiveConversation({ id, archived: true });
    service.archiveConversation({ id, archived: false });
    service.openConversation({ id });

    opened = restart(workspace, opened);
    const events = opened.service.view().current.events;
    assert.deepEqual(events.map((event) => event.type), ["conversation.created", "conversation.renamed", "conversation.mode_changed", "message.added", "conversation.archived", "conversation.restored"]);
    assert.ok(events.every((event, index) => index === 0 || event.id > events[index - 1].id));
    assert.ok(events.every((event) => event.sample === false && !Number.isNaN(Date.parse(event.at))));
    // Looking is not a change: opening, selecting and settings write nothing.
    const count = opened.service.records.eventCount();
    opened.service.openConversation({ id });
    opened.service.selectProject({ id: projectId });
    opened.service.setSetting({ key: "tab", value: "activity" });
    opened.service.view();
    assert.equal(opened.service.records.eventCount(), count);
  }));
