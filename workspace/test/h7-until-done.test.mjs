// A run until it is done (H7, D296, D297): a fifth length with no set end,
// which stops and asks the person when no milestone was finished in 6 hours
// of work; "Go on" giving a run its own length again; and the share of each
// AI's week the person keeps, which a run does not use.
//
// The AIs are the scripted stand-ins of the tests. Nothing reaches a provider.

import assert from "node:assert/strict";
import { join } from "node:path";
import test from "node:test";
import { createRunEngine } from "../src/runs/engine.mjs";
import { KEEP_SHARES, PROGRESS_MS, changePolicy, isLong, keptWindow, readPolicy, readRunLimits, spanOf } from "../src/runs/policy.mjs";
import { OPEN_STEPS, OPEN_TEXT, PROGRESS_TOLD, checkRequestText, planRequestText, stepLimits } from "../src/runs/plan.mjs";
import { eventually } from "./support/codex.mjs";
import { withWorkspace } from "./support/helpers.mjs";
import { hostFor, scriptedAdapter, ticks } from "./support/scripted-adapter.mjs";

const fast = { flushMs: 0, checkpointMs: 0 };
const AIS = [
  { id: "claude-code", label: "Claude", provider: "Anthropic" },
  { id: "codex-chat", label: "ChatGPT", provider: "OpenAI" },
  { id: "antigravity", label: "Gemini", provider: "Google" },
];
const plan = (value) => `\`\`\`json\n${JSON.stringify({ goal: "g", done_when: "d", ...value })}\n\`\`\``;
const check = (value) => `\`\`\`json\n${JSON.stringify(value)}\n\`\`\``;
const HOUR = 3_600_000;

test("until it is done is a fifth length; the share kept is nothing, 10%, 20% or 30% of each AI's week", () => {
  const open = changePolicy(null, { length: "done" });
  assert.equal(open.limits.open, true);
  assert.equal(isLong(open.limits), true);
  assert.equal(spanOf(open.limits), Infinity);
  const back = changePolicy(open, { length: 120 });
  assert.equal(back.limits.open, undefined, "a set length takes the open run away");
  assert.equal(back.limits.minutes, 120);
  assert.deepEqual(KEEP_SHARES, [0, 0.1, 0.2, 0.3]);
  assert.equal(readPolicy(null).keep, 0.2, "20% at first");
  assert.equal(changePolicy(null, { keep: 0 }).keep, 0);
  assert.equal(readPolicy({ keep: 0.5 }).keep, 0.2, "anything not offered is the default");
  assert.throws(() => changePolicy(null, { keep: 0.25 }), /nothing, 10%, 20% or 30%/);
  assert.deepEqual(readRunLimits({ minutes: 1440, open: true }).open, true);
  assert.equal(readRunLimits({ minutes: 545, length: 480 }).length, 480, "a run keeps the length it was given, which Go on gives again");
  assert.equal(readRunLimits({ minutes: 120 }).length, 120);
  assert.deepEqual(stepLimits(Infinity), { plan: 24, total: OPEN_STEPS });
  assert.equal(OPEN_STEPS, 500);
  assert.equal(PROGRESS_MS, 6 * HOUR);
});

test("an AI is down to the share kept by its tightest weekly window that has not started again; five-hour windows do not count", () => {
  const now = Date.parse("2026-12-19T12:00:00Z");
  const later = now + 2 * 24 * HOUR;
  assert.deepEqual(keptWindow([{ id: "seven_day", left: 0.15, resetsAt: later }], 0.2, now), { left: 0.15, resetsAt: later });
  assert.equal(keptWindow([{ id: "seven_day", left: 0.25, resetsAt: later }], 0.2, now), null);
  assert.equal(keptWindow([{ id: "five_hour", left: 0.01, resetsAt: later }], 0.2, now), null, "a five-hour window is waited for as a limit, not kept");
  assert.equal(keptWindow([{ id: "seven_day", left: 0.1, resetsAt: now - 1 }], 0.2, now), null, "a week that started again since the reading");
  assert.equal(keptWindow([{ id: "seven_day", left: 0.1, resetsAt: later }], 0, now), null, "nothing kept");
  assert.equal(keptWindow([{ id: "seven_day", left: 0.5, resetsAt: later }, { id: "seven_day_opus", left: 0.18, resetsAt: later + 1 }], 0.2, now)?.left, 0.18, "the tightest week counts");
  assert.equal(keptWindow([{ id: "seven_day", left: null, resetsAt: later }], 0.2, now), null, "a window that did not say how much is left");
});

test("the lead is told the run has no set end, about milestones and the 6 hours, and who keeps the rest of their week", () => {
  const team = [{ seatId: "par_AAAAAAAAAAAA", name: "Claude", lead: true, tools: { web: true, files: true, commands: false } }];
  const text = planRequestText({ goal: "g", team, minutes: Infinity, limited: [{ name: "ChatGPT", back: Date.parse("2026-12-25T19:38:00"), kept: true }, { name: "Gemini", back: Date.parse("2026-12-19T14:31:00") }] });
  assert.ok(text.includes(OPEN_TEXT));
  assert.doesNotMatch(text, /may go on for up to/);
  assert.match(text, /Members at their plan limit now: Gemini, back at 14:31\. Do not give them a step before then\./);
  assert.match(text, /Members keeping the rest of their week for the person: ChatGPT, until Friday 19:38\. Do not give them a step before then\./);
  assert.match(planRequestText({ goal: "g", team, minutes: 480 }), /may go on for up to 8 hours/);
  const checked = checkRequestText({ goal: "g", doneWhen: "d", steps: [], round: 1, left: "This run has no set end: it goes on until the goal is done or the person stops it.", minutes: Infinity, told: [PROGRESS_TOLD] });
  assert.ok(checked.startsWith(PROGRESS_TOLD));
  assert.match(checked, /Write a note for the person in "note"/, "a run until it is done is a long run");
});

async function setup(workspace, policy = [], { offset = { ms: 0 }, timers = undefined } = {}) {
  const scripted = Object.fromEntries(AIS.map((ai) => [ai.label, scriptedAdapter({ id: ai.id, label: `${ai.label} stand-in`, providers: [ai.provider.toLowerCase()], routes: ["subscription"], describes: { label: ai.label, provider: ai.provider, route: "subscription" } })]));
  const { db, service } = workspace.open({ adapters: Object.values(scripted).map((one) => one.adapter), requestLimits: fast });
  const { host } = hostFor(service);
  const connections = {};
  for (const ai of AIS) {
    const { id } = service.connectionFor({ adapterId: ai.id });
    connections[ai.label] = id;
    assert.equal((await host.checkConnection({ id })).ok, true);
  }
  const projectId = service.createProject({ name: "Research" }).id;
  const conversationId = service.createConversation({ projectId, title: "Goal" }).id;
  for (const change of policy) service.changeLeadPolicy({ change });
  const now = () => Date.parse(service.records.iso()) + offset.ms;
  const runs = createRunEngine({ db, records: service.records, book: service.requests, host, policyOf: () => service.leadPolicy(), root: join(workspace.dir, "runs"), forbidden: [], instance: host.instance, now, ...(timers ? { timers } : {}) });
  service.useRuns(runs);
  const answered = {};
  const answer = async (name, text) => {
    const one = scripted[name];
    const n = (answered[name] ?? 0) + 1;
    await eventually(() => one.calls.sent.length >= n, 5_000, `${name} was not asked (${n})`);
    answered[name] = n;
    one.acknowledge();
    one.content(text);
    one.complete();
    await ticks(20);
  };
  const waitFor = (condition, label) => eventually(condition, 5_000, label);
  // A week's reading, as an AI's own program would have reported it.
  const week = (name, left, resetsAt) => db.run("INSERT OR REPLACE INTO limit_readings (connection_id, window, label, left_fraction, resets_at, read_at, adapter) VALUES (?, 'seven_day', 'This week', ?, ?, ?, ?)", connections[name], left, new Date(resetsAt).toISOString(), service.records.iso(), AIS.find((ai) => ai.label === name).id);
  const runRow = () => db.get("SELECT * FROM runs ORDER BY rowid DESC LIMIT 1");
  return { scripted, db, service, runs, conversationId, answer, waitFor, week, runRow, now, view: () => service.view().current.runs.at(-1) };
}

test("a run until it is done counts no answers or time, stops and asks after 6 hours of work with no milestone finished, and goes on with 6 more", () => {
  const offset = { ms: 0 };
  return withWorkspace("until-done", async (workspace) => {
    const { scripted, runs, conversationId, answer, waitFor, runRow, view, db } = await setup(workspace, [{ length: "done" }, { limit: { key: "answers", value: 4 } }], { offset });
    assert.equal((await runs.submit({ conversationId, body: "Build it all" })).ok, true);
    await waitFor(() => scripted.Claude.calls.sent.length === 1, "the lead was not asked");
    assert.ok(scripted.Claude.lastRequest().input[0].text.includes(OPEN_TEXT));
    assert.equal(view().limits.open, true);
    await answer("Claude", plan({ milestones: ["first", "second"], steps: [{ to: "ChatGPT", task: "one", tools: ["web"], milestone: 1 }, { to: "Gemini", task: "two", tools: ["web"], after: [1], milestone: 2 }] }));
    await answer("ChatGPT", "one done");
    await answer("Gemini", "two, thin");
    await waitFor(() => scripted.Claude.calls.sent.length === 2, "the lead was not asked to check");
    assert.match(scripted.Claude.lastRequest().input[0].text, /This run has no set end/);
    await answer("Claude", check({ accept: [1], redo: [{ step: 2, task: "two, fully", why: "thin" }], note: "Done: one. Now: two." }));
    await waitFor(() => JSON.parse(runRow().milestones_json)[0].doneAt, "milestone 1 was not finished");
    // Seven hours of work later, milestone 2 has a new step: no milestone finished.
    offset.ms = 7 * HOUR;
    await answer("Gemini", "two, still thin");
    await waitFor(() => scripted.Claude.calls.sent.length === 3, "the lead was not asked to check again");
    await answer("Claude", check({ accept: [2], add: [{ to: "Gemini", task: "three", tools: ["web"], milestone: 2 }], note: "Still on two." }));
    await waitFor(() => view().status === "interrupted", "the run did not stop");
    assert.ok(db.get("SELECT answers_used FROM runs").answers_used > 4, "no limit of answers in a run until it is done");
    assert.equal(view().endReason, "limit_progress");
    assert.equal(view().atLimit, true);
    assert.match(db.get("SELECT summary FROM events WHERE type = 'run.ended' ORDER BY id DESC LIMIT 1").summary, /no milestone was finished in 6 hours of work/);
    // The test's clock moved by hand: from here on, time goes as it does.
    offset.ms = 0;
    const going = runs.goOn({ runId: runRow().id });
    assert.equal(going.ok, true, going.message);
    assert.ok(runRow().progress_ms >= 7 * HOUR - 60_000, "the 6 hours start again from now");
    assert.match(db.get("SELECT summary FROM events WHERE type = 'run.went_on' ORDER BY id DESC LIMIT 1").summary, /6 more hours of work to finish a milestone/);
    await answer("Gemini", "three done");
    await waitFor(() => scripted.Claude.calls.sent.length === 4, "the lead was not asked after going on");
    assert.ok(scripted.Claude.lastRequest().input[0].text.startsWith(PROGRESS_TOLD), "the lead is told why it stopped");
    await answer("Claude", check({ accept: [3], done: true, note: "Done." }));
    await answer("Claude", "All done.");
    await waitFor(() => view().status === "completed", "the run did not end");
  });
});

test("Go on after a run's time ran out gives it its own length again, with the answers and rounds that follow", () => {
  const offset = { ms: 0 };
  return withWorkspace("go-on-length", async (workspace) => {
    const { scripted, runs, conversationId, answer, waitFor, runRow, view, db } = await setup(workspace, [{ length: 120 }], { offset });
    assert.equal((await runs.submit({ conversationId, body: "Do it" })).ok, true);
    await answer("Claude", plan({ milestones: ["one"], steps: [{ to: "ChatGPT", task: "one", tools: ["web"], milestone: 1 }, { to: "Gemini", task: "two", tools: ["web"], after: [1], milestone: 1 }] }));
    offset.ms = 2 * HOUR + 60_000;
    await answer("ChatGPT", "one done");
    await waitFor(() => view().status === "interrupted", "the run did not stop at its time");
    assert.equal(view().endReason, "limit_minutes");
    offset.ms = 0;
    const before = JSON.parse(runRow().limits_json);
    const extra = runRow().extra_answers;
    assert.equal(runs.goOn({ runId: runRow().id }).ok, true);
    const after = JSON.parse(runRow().limits_json);
    assert.ok(after.minutes >= 241 && after.minutes <= 243, `two hours more, not 15 minutes (${after.minutes})`);
    assert.equal(after.length, 120);
    assert.equal(after.rounds, before.rounds + 24);
    assert.equal(runRow().extra_answers, extra + 96);
    assert.match(db.get("SELECT summary FROM events WHERE type = 'run.went_on' ORDER BY id DESC LIMIT 1").summary, /with 2 hours more/);
    await answer("Gemini", "two done");
    await answer("Claude", check({ accept: [1, 2], done: true, note: "Done." }));
    await answer("Claude", "Done.");
    await waitFor(() => view().status === "completed", "the run did not end");
  });
});

test("an AI down to the share of its week the person keeps is given no step, and the lead hands it on", () =>
  withWorkspace("kept-share", async (workspace) => {
    const { scripted, runs, conversationId, answer, waitFor, week, view } = await setup(workspace, [{ length: 480 }]);
    const reset = Date.now() + 2 * 24 * HOUR;
    week("ChatGPT", 0.15, reset);
    week("Gemini", 0.9, reset);
    assert.equal((await runs.submit({ conversationId, body: "Do it" })).ok, true);
    await waitFor(() => scripted.Claude.calls.sent.length === 1, "the lead was not asked");
    assert.match(scripted.Claude.lastRequest().input[0].text, /Members keeping the rest of their week for the person: ChatGPT, until \w+day \d\d:\d\d\. Do not give them a step before then\./);
    await answer("Claude", plan({ milestones: ["one"], steps: [{ to: "ChatGPT", task: "one", tools: ["web"], milestone: 1 }] }));
    await waitFor(() => view().steps[0]?.limit, "the step was not held back");
    assert.equal(scripted.ChatGPT.calls.sent.length, 0, "nothing was handed to ChatGPT");
    assert.equal(view().steps[0].limit.share, 20);
    const weeks = Object.fromEntries(view().weeks.map((one) => [one.name, [one.left, one.keep]]));
    assert.deepEqual([weeks.ChatGPT, weeks.Gemini], [[15, 20], [90, 20]]);
    assert.ok(!("Assistant" in weeks), "only the seats of the run's own team");
    await waitFor(() => scripted.Claude.calls.sent.length === 2, "the lead was not asked to check");
    await answer("Claude", check({ add: [{ to: "Gemini", task: "one, by Gemini", tools: ["web"], milestone: 1 }], note: "Gave it to Gemini." }));
    await answer("Gemini", "one done");
    await waitFor(() => view().steps[0].limit?.handedTo, "the step was not handed on");
    assert.deepEqual(view().steps[0].limit.handedTo, { n: 2, to: "Gemini" });
    await answer("Claude", check({ accept: [2], done: true, note: "Done." }));
    await answer("Claude", "Done.");
    await waitFor(() => view().status === "completed", "the run did not end");
  }));

test("every AI down to the share kept: the run waits on a card; the person's press lets it use one AI's share", () =>
  withWorkspace("kept-card", async (workspace) => {
    const { scripted, runs, conversationId, answer, waitFor, week, runRow, view, db } = await setup(workspace, [{ length: 480 }]);
    const reset = Date.now() + 2 * 24 * HOUR;
    for (const name of ["Claude", "ChatGPT", "Gemini"]) week(name, 0.1, reset);
    assert.equal((await runs.submit({ conversationId, body: "Do it" })).ok, true);
    await answer("Claude", plan({ milestones: ["one"], steps: [{ to: "ChatGPT", task: "one", tools: ["web"], milestone: 1 }] }));
    await waitFor(() => view().asks.some((ask) => ask.kind === "kept" && ask.state === "open"), "no card");
    const card = view().asks.find((ask) => ask.kind === "kept");
    assert.equal(runRow().status, "waiting_for_user");
    assert.equal(view().waits.kind, "kept");
    assert.deepEqual(card.options.map((option) => option.name).sort(), ["ChatGPT", "Claude", "Gemini"]);
    assert.equal(scripted.ChatGPT.calls.sent.length, 0);
    assert.throws(() => runs.answerLead({ askId: card.id, choice: "par_XXXXXXXXXXXX" }), /not one of the card/);
    const chatgpt = card.options.find((option) => option.name === "ChatGPT");
    assert.equal(runs.answerLead({ askId: card.id, choice: chatgpt.seatId }).ok, true);
    assert.deepEqual(JSON.parse(runRow().kept_off_json), [chatgpt.seatId]);
    await answer("ChatGPT", "one done");
    await answer("Claude", check({ accept: [1], done: true, note: "Done." }));
    await answer("Claude", "Done.");
    await waitFor(() => view().status === "completed", "the run did not end");
    assert.equal(db.get("SELECT state FROM run_asks WHERE id = ?", card.id).state, "allowed");
  }));

test("with nobody's answer, the run goes on by itself when the first week starts again, and the card is withdrawn", () =>
  withWorkspace("kept-reset", async (workspace) => {
    // The run's timers are moved by hand; the workspace's own clock says when the week starts again.
    const pending = [];
    const timers = { setTimeout: (fn, ms) => (pending.push({ fn, ms }), pending.length), clearTimeout: (id) => pending[id - 1] && (pending[id - 1].fn = null) };
    const { scripted, runs, conversationId, answer, waitFor, week, view, db, service, now } = await setup(workspace, [{ length: 480 }], { timers });
    const soon = now() + 120_000;
    for (const name of ["Claude", "ChatGPT", "Gemini"]) week(name, 0.1, name === "Gemini" ? soon : Date.now() + 2 * 24 * HOUR);
    assert.equal((await runs.submit({ conversationId, body: "Do it" })).ok, true);
    await answer("Claude", plan({ milestones: ["one"], steps: [{ to: "Gemini", task: "one", tools: ["web"], milestone: 1 }] }));
    await waitFor(() => view().asks.some((ask) => ask.kind === "kept"), "no card");
    assert.equal(scripted.Gemini.calls.sent.length, 0, "nothing is sent while it waits");
    assert.equal(view().waits.kind, "kept");
    // The week starts again.
    for (let i = 0; i < 130; i += 1) service.records.iso();
    for (const one of pending.splice(0)) one.fn?.();
    await waitFor(() => scripted.Gemini.calls.sent.length === 1, "the run did not go on at the reset");
    const card = db.get("SELECT state, decided_by FROM run_asks WHERE kind = 'kept'");
    assert.deepEqual([card.state, card.decided_by], ["withdrawn", "app"]);
    await answer("Gemini", "one done");
    await answer("Claude", check({ accept: [1], done: true, note: "Done." }));
    await answer("Claude", "Done.");
    await waitFor(() => view().status === "completed", "the run did not end");
  }));

test("Go on after a run of 24 hours gives it a second day, read as it is and not as a setting (D362)", () => {
  assert.deepEqual([readRunLimits({ minutes: 2_880, answers: 2_400, rounds: 600, length: 1440 }).minutes, readRunLimits({ answers: 2_400 }).answers, readRunLimits({ rounds: 600 }).rounds], [2_880, 2_400, 600]);
  assert.deepEqual([readRunLimits({ minutes: "x" }).minutes, readRunLimits({ minutes: -5 }).minutes, readRunLimits({ minutes: 1e300 }).minutes, readRunLimits({ atOnce: 50 }).atOnce], [30, 30, 30, readRunLimits({}).atOnce], "nonsense still falls back");
  const offset = { ms: 0 };
  return withWorkspace("go-on-day", async (workspace) => {
    const { runs, conversationId, answer, waitFor, runRow, view, scripted } = await setup(workspace, [{ length: 1440 }], { offset });
    assert.equal((await runs.submit({ conversationId, body: "Do it" })).ok, true);
    await answer("Claude", plan({ milestones: ["one"], steps: [{ to: "ChatGPT", task: "one", tools: ["web"], milestone: 1 }, { to: "Gemini", task: "two", tools: ["web"], after: [1], milestone: 1 }] }));
    offset.ms = 24 * HOUR + 60_000;
    await answer("ChatGPT", "one done");
    await waitFor(() => view().status === "interrupted", "the run did not stop at its time");
    offset.ms = 0;
    assert.equal(runs.goOn({ runId: runRow().id }).ok, true);
    assert.ok(view().limits.minutes >= 2_880, `a second day (${view().limits.minutes})`);
    await waitFor(() => scripted.Gemini.calls.sent.length === 1, "the run did not go on");
    await answer("Gemini", "two done");
    await answer("Claude", check({ accept: [1, 2], done: true, note: "Done." }));
    await answer("Claude", "Done.");
    await waitFor(() => view().status === "completed", "the run did not end");
  });
});
