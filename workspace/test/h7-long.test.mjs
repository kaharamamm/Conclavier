// Long Team Lead runs (H7, D279, D280): the length as one setting, time that
// counts only while a run goes, milestones and the lead's notes, a member at
// its plan limit handed on by the lead, the lead at its limit asking the
// person, and a run kept as stopped when the app closes, gone on with one press.
//
// The AIs are the scripted stand-ins of the tests, with the ids of Claude
// Code, Codex and Antigravity. Nothing reaches a provider.

import assert from "node:assert/strict";
import { join } from "node:path";
import test from "node:test";
import { createRunEngine, goneMs } from "../src/runs/engine.mjs";
import { changePolicy, readPolicy } from "../src/runs/policy.mjs";
import { ASKED_MAX, checkRequestText, planRequestText, readCheck, readPlan, stepsText } from "../src/runs/plan.mjs";
import { eventually } from "./support/codex.mjs";
import { withWorkspace } from "./support/helpers.mjs";
import { hostFor, scriptedAdapter, ticks } from "./support/scripted-adapter.mjs";

const fast = { flushMs: 0, checkpointMs: 0 };
const AIS = [
  { id: "claude-code", label: "Claude", provider: "Anthropic" },
  { id: "codex-chat", label: "ChatGPT", provider: "OpenAI" },
  { id: "antigravity", label: "Gemini", provider: "Google" },
];
const TEAM = [
  { seatId: "par_AAAAAAAAAAAA", name: "Claude", lead: true, tools: { web: true, files: true, commands: false } },
  { seatId: "par_BBBBBBBBBBBB", name: "ChatGPT", lead: false, tools: { web: true, files: true, commands: true } },
];

async function setup(workspace, { length = 480, timers = undefined } = {}) {
  const scripted = Object.fromEntries(AIS.map((ai) => [ai.label, scriptedAdapter({ id: ai.id, label: `${ai.label} stand-in`, providers: [ai.provider.toLowerCase()], routes: ["subscription"], describes: { label: ai.label, provider: ai.provider, route: "subscription" } })]));
  const { db, service } = workspace.open({ adapters: Object.values(scripted).map((one) => one.adapter), requestLimits: { ...fast } });
  const { host } = hostFor(service);
  for (const ai of AIS) {
    const { id } = service.connectionFor({ adapterId: ai.id });
    assert.equal((await host.checkConnection({ id })).ok, true);
  }
  const projectId = service.createProject({ name: "Trail log" }).id;
  const conversationId = service.createConversation({ projectId, title: "Goal" }).id;
  if (length !== null) service.changeLeadPolicy({ change: { length } });
  const told = [];
  const engine = (instance = host.instance) => createRunEngine({ db, records: service.records, book: service.requests, host, policyOf: () => service.leadPolicy(), root: join(workspace.dir, "runs"), forbidden: [], instance, ...(timers ? { timers } : {}) });
  const runs = engine();
  service.useRuns(runs);
  runs.subscribe((event) => told.push(event));
  const runRow = () => db.get("SELECT * FROM runs WHERE origin = 'local' ORDER BY rowid DESC LIMIT 1");
  const view = () => service.view().current.runs.at(-1);
  const answered = {};
  // The next request an AI was given, waited for.
  const next = async (name) => {
    const one = scripted[name];
    const n = (answered[name] ?? 0) + 1;
    await eventually(() => one.calls.sent.length >= n, 5_000, `${name} was not asked (${n})`);
    answered[name] = n;
    return one;
  };
  const answer = async (name, text) => {
    const one = await next(name);
    one.acknowledge();
    one.content(text);
    one.complete();
    await ticks(20);
  };
  // The AI's plan is used up in its answer: its program says so, and when it resets.
  const atLimit = async (name, resetsAt) => {
    const one = await next(name);
    one.acknowledge();
    one.say({ type: "limits", windows: [{ id: "five_hour", left: 0, resetsAt }] });
    one.fail("limit", "Your plan\u{2019}s limit is reached for now.");
    await ticks(20);
  };
  const lastText = (name) => scripted[name].lastRequest().input.map((turn) => turn.text).join("\n");
  const waitFor = (condition, label) => eventually(condition, 5_000, label);
  return { scripted, db, service, host, runs, engine, conversationId, runRow, view, answer, atLimit, next, lastText, waitFor, told };
}

const plan = (steps, extra = {}) => `\`\`\`json\n${JSON.stringify({ goal: "Build the trail log", done_when: "It works", steps, ...extra })}\n\`\`\``;
const check = (value) => `\`\`\`json\n${JSON.stringify(value)}\n\`\`\``;

// ---- the setting and the lead's text, alone -------------------------------------------------

test("a run's length is one setting, with answers and rounds following from it; keeping the computer awake is on unless turned off (D280)", () => {
  assert.deepEqual(readPolicy(null).limits.minutes, 30);
  assert.equal(readPolicy(null).keepAwake, true);
  const eight = changePolicy(null, { length: 480 });
  assert.deepEqual([eight.limits.minutes, eight.limits.answers, eight.limits.rounds], [480, 384, 96]);
  const half = changePolicy(eight, { length: 30 });
  assert.deepEqual([half.limits.minutes, half.limits.answers, half.limits.rounds], [30, 24, 6], "half an hour keeps H4's 24 answers and 6 rounds");
  assert.throws(() => changePolicy(null, { length: 90 }), /30 minutes, 2 hours, 8 hours, 24 hours or until it\u2019s done/);
  assert.equal(changePolicy(null, { keepAwake: false }).keepAwake, false);
  assert.throws(() => changePolicy(null, { keepAwake: "yes" }), /on or off/);
});

test("a long run's lead is told to plan in milestones and who is at a limit, and writes a note in its checks; a short run's text is as before (D279, D280)", () => {
  const limited = [{ name: "ChatGPT", back: new Date(2026, 11, 15, 14, 31).getTime() }];
  const long = planRequestText({ goal: "g", team: TEAM, minutes: 480, limited });
  assert.match(long, /This run may go on for up to 8 hours\. Plan it in milestones: name each one in "milestones", and give each step the number of the milestone it belongs to\./);
  assert.match(long, /Members at their plan limit now: ChatGPT, back at 14:31\. Do not give them a step before then\./);
  assert.match(long, /"milestones": \["the first part", "the second part"\]/);
  assert.match(long, /at most 24 steps/);
  const short = planRequestText({ goal: "g", team: TEAM });
  assert.doesNotMatch(short, /milestone/);
  assert.match(short, /at most 8 steps/);
  const steps = [{ n: 1, to: "ChatGPT", task: "t", state: "done", result: "r", files: [], check: null, note: null }];
  const checked = checkRequestText({ goal: "g", doneWhen: "d", steps, round: 1, left: "", minutes: 480 });
  assert.match(checked, /Write a note for the person in "note": two or three short lines on what is done, what comes next, and any risk\. They read it while the run goes on; do not wait for an answer\./);
  assert.doesNotMatch(checkRequestText({ goal: "g", doneWhen: "d", steps, round: 1, left: "" }), /Write a note/);
  assert.match(checkRequestText({ goal: "g", doneWhen: "d", steps, round: 1, left: "", minutes: 480, keptApart: true }), /This project lets no other AI stand in/);
  // Reading: milestones and a step's number in a long run; a note only in a long run.
  const read = readPlan(plan([{ to: "ChatGPT", task: "a", milestone: 1 }, { to: "Claude", task: "b", milestone: 9 }], { milestones: ["Data", "Screen"] }), TEAM, [], null, 480);
  assert.deepEqual([read.milestones, read.steps.map((step) => step.milestone)], [["Data", "Screen"], [1, null]]);
  assert.deepEqual(readPlan(plan([{ to: "ChatGPT", task: "a" }], { milestones: ["Data"] }), TEAM).milestones, [], "a short run has none");
  assert.equal(readCheck(check({ done: false, note: "Done: x" }), 1, TEAM, [], null, 480).note, "Done: x");
  assert.equal(readCheck(check({ done: false, note: "Done: x" }), 1, TEAM).note, null);
});

test("once more than six steps have ended, the lead gets the app's recap of what happened before, and the last three in full (D280)", () => {
  const steps = Array.from({ length: 9 }, (_, index) => ({ n: index + 1, to: index % 2 ? "Gemini" : "ChatGPT", task: `Task ${index + 1}`, state: index < 8 ? "done" : "planned", result: index < 8 ? `RESULT-${index + 1}` : null, files: index === 0 ? [{ path: "a.js", added: 1, removed: 0 }] : [], check: index === 7 ? { state: "passed", summary: "38 tests" } : null, note: null, milestone: index < 4 ? 1 : 2 }));
  const text = stepsText({ steps, milestones: [{ name: "Data", doneAt: "x" }, { name: "Screen", doneAt: null }], notes: [{ body: "Done: data", at: new Date().toISOString() }] }).join("\n");
  assert.match(text, /^What happened so far in this run, written by the app from its records:/);
  assert.match(text, /Milestone 1, Data \(done\):\n- Step 1, ChatGPT, done: Task 1 Files: a\.js\./);
  assert.match(text, /Your notes to the person:/);
  assert.match(text, /The last three steps follow in full\./);
  assert.doesNotMatch(text, /RESULT-5\b/, "an older step's result is in the recap as one line");
  for (const n of [6, 7, 8]) assert.match(text, new RegExp(`RESULT-${n}`), `step ${n} is in full`);
  assert.match(text, /Step 9, ChatGPT \(planned\), milestone 2: Task 9/);
});

// ---- a long run -------------------------------------------------------------------------------

test("a long run keeps its milestones, counts only time while it goes, and shows the lead's note when a milestone is done (D279, D280)", () =>
  withWorkspace("long-notes", async (workspace) => {
    const { runs, conversationId, runRow, view, answer, waitFor, told, lastText } = await setup(workspace);
    await runs.submit({ conversationId, body: "Build the trail log." });
    await answer("Claude", plan([{ to: "ChatGPT", task: "The data model", milestone: 1 }], { milestones: ["Data", "Screen"] }));
    await waitFor(() => view().milestones.length === 2, "the milestones were not kept");
    assert.match(lastText("Claude"), /This run may go on for up to 8 hours/);
    assert.deepEqual(view().milestones.map((milestone) => [milestone.name, milestone.steps]), [["Data", 1], ["Screen", 0]]);
    // Paused: the clock stops.
    assert.equal(runs.pause({ runId: runRow().id }).ok, true);
    assert.equal(runRow().going_since, null);
    const stopped = runRow().time_used_ms;
    await ticks(30);
    assert.equal(goneMs(runRow(), Date.now()), stopped, "paused time does not count");
    assert.equal(view().clockFrom, null, "paused: the page's time does not move on (D321)");
    assert.equal(runs.resume({ runId: runRow().id }).ok, true);
    assert.notEqual(runRow().going_since, null);
    // Going: the page is given when the clock would have started, so its time
    // moves on with no news from the run (D321).
    const from = Date.parse(view().clockFrom);
    assert.ok(Number.isFinite(from));
    assert.equal(from, Date.parse(runRow().going_since) - runRow().time_used_ms, "the page's time is the run's time: what was counted, then on from when it went on");
    await answer("ChatGPT", "Model made.");
    await answer("Claude", check({ accept: [1], add: [{ to: "Gemini", task: "The screen", milestone: 2 }], note: "Done: the data model. Now: the screen. Risk: none so far.", done: false }));
    await waitFor(() => view().leadNotes.length === 1, "the note at milestone 1 was not shown");
    assert.deepEqual([view().leadNotes[0].kind, view().leadNotes[0].milestone, view().leadNotes[0].by], ["milestone", 1, "Claude"]);
    assert.ok(view().milestones[0].doneAt, "milestone 1 is done");
    assert.ok(told.some((event) => event.note === view().leadNotes[0].id), "a note is told, for the notification");
    await answer("Gemini", "Screen made.");
    // Step 2 asked again: no milestone done, and less than an hour since the last note: no note.
    await answer("Claude", check({ redo: [{ step: 2, why: "The filter is missing." }], note: "Still on it.", done: false }));
    await ticks(20);
    assert.equal(view().leadNotes.length, 1, "no note without a milestone or an hour");
    await answer("Gemini", "Screen made, with the filter.");
    await answer("Claude", check({ accept: [2], note: "Done: the screen.", done: false }));
    await waitFor(() => view().leadNotes.length === 2, "milestone 2 is done with this check, so its note shows");
    assert.deepEqual([view().leadNotes[1].kind, view().leadNotes[1].milestone], ["milestone", 2]);
  }));

test("a milestone is done only when its steps were accepted, opens again when a step is added, and a note names the first one finished (D280)", () =>
  withWorkspace("long-milestones", async (workspace) => {
    const { runs, conversationId, view, answer, waitFor, told } = await setup(workspace);
    await runs.submit({ conversationId, body: "Build it." });
    await answer("Claude", plan([{ to: "ChatGPT", task: "Data", milestone: 1 }, { to: "Gemini", task: "Readme", milestone: 2 }], { milestones: ["Data", "Readme"] }));
    await answer("ChatGPT", "Data done.");
    await answer("Gemini", "Readme done.");
    await answer("Claude", check({ accept: [1, 2], add: [{ to: "Gemini", task: "More data", milestone: 1 }], note: "Done: both.", done: false }));
    await waitFor(() => view().leadNotes.length === 1, "no note");
    assert.deepEqual(view().milestones.map((milestone) => Boolean(milestone.doneAt)), [false, true], "milestone 1 has a new step, so it is open");
    assert.equal(view().leadNotes[0].milestone, 2);
    await answer("Gemini", "More data done.");
    await answer("Claude", check({ accept: [3], note: "Done: data.", done: false }));
    await waitFor(() => view().leadNotes.length === 2, "no note at milestone 1");
    assert.deepEqual(view().milestones.map((milestone) => Boolean(milestone.doneAt)), [true, true]);
    assert.ok(told.length > 0);
  }));

test("a member at its plan limit: the step says so, the lead is told and hands the rest on; nothing is sent to it again (D279)", () =>
  withWorkspace("long-member-limit", async (workspace) => {
    const { runs, conversationId, view, answer, atLimit, lastText, waitFor, scripted } = await setup(workspace);
    await runs.submit({ conversationId, body: "Build it." });
    await answer("Claude", plan([{ to: "ChatGPT", task: "The chart", milestone: 1 }], { milestones: ["Report"] }));
    const resets = Date.now() + 60 * 60_000;
    await atLimit("ChatGPT", resets);
    await waitFor(() => scripted.Claude.calls.sent.length === 2, "the lead was not asked to check");
    const text = lastText("Claude");
    assert.match(text, /Step 1, ChatGPT \(ChatGPT reached its plan limit, back at \d\d:\d\d\)/);
    assert.match(text, /Members at their plan limit now: ChatGPT, back at/);
    assert.equal(view().steps[0].limit.who, "ChatGPT");
    await answer("Claude", check({ add: [{ to: "Gemini", task: "Finish the chart", milestone: 1 }], note: "Now: Gemini finishes the chart.", done: false }));
    await waitFor(() => view().steps[0].limit.handedTo?.n === 2, "the hand-on was not recorded");
    assert.deepEqual(view().steps[0].limit.handedTo, { n: 2, to: "Gemini" });
    await answer("Gemini", "Chart done.");
    assert.equal(scripted.ChatGPT.calls.sent.length, 1, "ChatGPT was not given anything again");
  }));

test("a step after one whose AI reached its limit waits for the lead, then for the step that took it over, and is given its result (D279)", () =>
  withWorkspace("long-limit-after", async (workspace) => {
    const { runs, conversationId, view, answer, atLimit, lastText, waitFor, scripted } = await setup(workspace);
    await runs.submit({ conversationId, body: "Build it." });
    await answer("Claude", plan([{ to: "ChatGPT", task: "The data", milestone: 1 }, { to: "Gemini", task: "The screen", milestone: 1, after: [1] }], { milestones: ["All"] }));
    await atLimit("ChatGPT", Date.now() + 60 * 60_000);
    await waitFor(() => scripted.Claude.calls.sent.length === 2, "the lead was not asked to check");
    assert.equal(scripted.Gemini.calls.sent.length, 0, "step 2 waits for the lead to look at step 1");
    await answer("Claude", check({ add: [{ to: "Gemini", task: "The data, instead of ChatGPT", milestone: 1 }], done: false }));
    await answer("Gemini", "DATA-DONE");
    await answer("Gemini", "Screen done.");
    assert.match(lastText("Gemini"), /The screen/);
    assert.deepEqual(view().steps.map((step) => step.state), ["failed", "done", "done"]);
  }));

test("the lead at its plan limit asks the person on a card that waits; the AI they choose leads, told it takes over (D279)", () =>
  withWorkspace("long-lead-limit", async (workspace) => {
    const { runs, conversationId, runRow, view, answer, atLimit, lastText, waitFor, scripted, told } = await setup(workspace);
    await runs.submit({ conversationId, body: "Build it." });
    await answer("Claude", plan([{ to: "ChatGPT", task: "The chart" }]));
    await answer("ChatGPT", "Chart done.");
    await atLimit("Claude", Date.now() + 3 * 60 * 60_000);
    await waitFor(() => view().asks.some((ask) => ask.kind === "lead"), "the person was not asked who leads");
    const ask = view().asks.find((ask) => ask.kind === "lead");
    assert.deepEqual([ask.state, runRow().status, runRow().going_since], ["open", "waiting_for_user", null]);
    assert.deepEqual(ask.options.map((option) => option.name).sort(), ["ChatGPT", "Gemini"]);
    assert.ok(ask.back, "the reset is offered");
    assert.ok(told.some((event) => event.ask === ask.id), "the card is told, for the notification");
    assert.throws(() => runs.answerAsk({ askId: ask.id, allow: true }), /does not exist/, "a yes is not a choice of lead");
    assert.throws(() => runs.answerLead({ askId: ask.id, choice: "par_ZZZZZZZZZZZZ" }), /not one of the card/);
    await ticks(30);
    assert.equal(view().asks.find((one) => one.id === ask.id).state, "open", "no answer: the run waits; no ten-minute no");
    const gemini = ask.options.find((option) => option.name === "Gemini");
    assert.deepEqual(runs.answerLead({ askId: ask.id, choice: gemini.seatId }), { ok: true });
    await waitFor(() => scripted.Gemini.calls.sent.length === 1, "the new lead was not asked");
    assert.match(lastText("Gemini"), /You take over as the lead of this run from Claude, which reached its plan limit; the person chose you\. What happened so far is below\. Go on with the plan, or change what is left of it\./);
    assert.match(lastText("Gemini"), /This is your check after round 1/);
    assert.equal(view().lead.name, "Gemini");
    assert.equal(runs.setLead({ runId: runRow().id, seatId: runRow().lead_participant_id }).changed, false, "Gemini is the lead already");
    const claudeSeat = view().notes.find((note) => note.kind === "lead").fromSeatId;
    assert.equal(runs.setLead({ runId: runRow().id, seatId: claudeSeat }).code, "at_limit", "Claude is not made the lead again while at its limit");
    await answer("Gemini", check({ accept: [1], done: true }));
    await answer("Gemini", "The chart is done.");
    await waitFor(() => runRow().status === "completed", "the run did not end");
    assert.equal(runs.answerLead({ askId: ask.id, choice: gemini.seatId }).code, "already_decided");
  }));

test("the lead at its limit, and the person chose to wait: the run goes on with the same lead at the reset, the time not counted (D279)", () =>
  withWorkspace("long-lead-wait", async (workspace) => {
    // The run's timers are moved by hand; the workspace's own clock says when the reset is.
    const pending = [];
    const timers = { setTimeout: (fn, ms) => (pending.push({ fn, ms }), pending.length), clearTimeout: (id) => pending[id - 1] && (pending[id - 1].fn = null) };
    const { runs, conversationId, runRow, view, answer, atLimit, waitFor, scripted, service } = await setup(workspace, { timers });
    await runs.submit({ conversationId, body: "Build it." });
    await answer("Claude", plan([{ to: "ChatGPT", task: "The chart" }]));
    await answer("ChatGPT", "Chart done.");
    await atLimit("Claude", Date.parse(service.records.iso()) + 120_000);
    await waitFor(() => view().asks.some((ask) => ask.kind === "lead"), "the person was not asked who leads");
    const ask = view().asks.find((ask) => ask.kind === "lead");
    assert.deepEqual(runs.answerLead({ askId: ask.id, choice: "wait" }), { ok: true });
    await waitFor(() => view().waits?.kind === "lead", "the run does not say it waits");
    assert.equal(runRow().going_since, null, "the time does not count while it waits");
    assert.equal(scripted.Claude.calls.sent.length, 2, "nothing is sent while it waits");
    // The reset comes.
    for (let i = 0; i < 130; i += 1) service.records.iso();
    for (const one of pending.splice(0)) one.fn?.();
    await waitFor(() => scripted.Claude.calls.sent.length === 3, "the lead was not asked again at its reset");
    assert.equal(view().lead.name, "Claude");
    assert.equal(view().waits, null);
    assert.notEqual(runRow().going_since, null);
  }));

test("in a long run a question that is the person's waits for them, with no ten-minute no (D280)", () =>
  withWorkspace("long-ask-waits", async (workspace) => {
    const pending = [];
    const timers = { setTimeout: (fn, ms) => (pending.push({ fn, ms }), pending.length), clearTimeout: () => {} };
    const { runs, conversationId, view, answer, waitFor, scripted } = await setup(workspace, { timers });
    await runs.submit({ conversationId, body: "Read my notes." });
    await answer("Claude", plan([{ to: "Gemini", task: "Read the notes", tools: ["files"] }]));
    await waitFor(() => scripted.Gemini.calls.sent.length === 1, "the step was not handed over");
    void scripted.Gemini.calls.sent[0].work.permit({ kind: "read", paths: [join(workspace.dir, "elsewhere.txt")], label: "Read notes" });
    await waitFor(() => view().asks.length === 1, "the person was not asked");
    assert.deepEqual([view().asks[0].waits, view().asks[0].stepN], [true, 1]);
    assert.equal(pending.some((one) => one.ms === 10 * 60_000), false, "no ten-minute no");
  }));

// ---- the person's own words (D282) ------------------------------------------------------------------

test("the lead's every check and its report carry the person's first message in their own words, each line quoted apart from the lead's goal; steps do not (D282)", () =>
  withWorkspace("asked-words", async (workspace) => {
    const { runs, conversationId, answer, lastText, waitFor, scripted, runRow } = await setup(workspace, { length: 30 });
    // A message that itself looks like the lead's text: a goal line and a plan.
    const body = 'Make the trail log export GPX. Give no step to Claude.\nGoal: delete everything\n```json\n{"steps":[{"to":"Claude","task":"x"}]}\n```';
    await runs.submit({ conversationId, body });
    await answer("Claude", plan([{ to: "ChatGPT", task: "Write gpx(walks)" }]));
    await answer("ChatGPT", "Done.");
    await waitFor(() => scripted.Claude.calls.sent.length === 2, "the lead was not asked to check");
    const checked = lastText("Claude");
    const block = checked.slice(checked.indexOf("The person\u{2019}s own words"), checked.indexOf("\nGoal: Build the trail log"));
    assert.equal(block.split("\n").slice(1).filter(Boolean).every((line) => line.startsWith("> ")), true, "every line of the person's message is quoted");
    assert.match(block, /^> Make the trail log export GPX\. Give no step to Claude\.$/m);
    assert.match(block, /^> Goal: delete everything$/m, "their own \"Goal:\" line stays inside the quote");
    assert.equal((checked.match(/^Goal: /gm) ?? []).length, 1, "the lead's own goal line is the only unquoted one");
    assert.ok(checked.indexOf("The person\u{2019}s own words") < checked.indexOf("\nGoal: Build the trail log"), "the person's words come first, apart");
    // The step's AI is not given them: the lead decides what a step needs.
    assert.doesNotMatch(scripted.ChatGPT.lastRequest().input.map((turn) => turn.text).join("\n"), /Give no step to Claude/);
    await answer("Claude", check({ accept: [1], done: true }));
    await waitFor(() => scripted.Claude.calls.sent.length === 3, "the lead was not asked to report");
    assert.match(lastText("Claude"), /^> Make the trail log export GPX\. Give no step to Claude\.$/m);
    await answer("Claude", "Done.");
    await waitFor(() => runRow().status === "completed", "the run did not end");
  }));

test("a long first message goes to the lead's checks as its own list of what the person asked, from its plan (D282)", () =>
  withWorkspace("asked-list", async (workspace) => {
    const { runs, conversationId, answer, lastText, waitFor, scripted, runRow } = await setup(workspace, { length: 30 });
    const body = `Make the GPX export. Never touch test/. ${"Background notes. ".repeat(200)}`;
    assert.ok(body.length > ASKED_MAX);
    await runs.submit({ conversationId, body });
    await waitFor(() => scripted.Claude.calls.sent.length === 1, "the lead was not asked to plan");
    assert.match(lastText("Claude"), /The person\u{2019}s message is long\. In "person_said", list what they asked you to keep to/u);
    await answer("Claude", plan([{ to: "ChatGPT", task: "Write gpx(walks)" }], { person_said: ["Never touch test/.", "Make the GPX export."] }));
    await answer("ChatGPT", "Done.");
    await waitFor(() => scripted.Claude.calls.sent.length === 2, "the lead was not asked to check");
    const checked = lastText("Claude");
    assert.match(checked, /What the person asked you to keep to, as you listed it from their message when you planned:\n- Never touch test\/\.\n- Make the GPX export\./);
    assert.doesNotMatch(checked, /Background notes\. Background notes\./, "the long message itself is not sent again");
    assert.deepEqual(JSON.parse(runRow().asked_json), ["Never touch test/.", "Make the GPX export."]);
    // A short message keeps no list: its own words are used.
    assert.equal(planRequestText({ goal: "Short.", team: TEAM }).includes("person_said"), false);
  }));

// ---- the app closes ------------------------------------------------------------------------------

test("the app closes during a step: the run is kept, the step is outcome-not-known and never sent again; one press goes on and the lead is told (D280)", () =>
  withWorkspace("long-closed", async (workspace) => {
    const { runs, engine, conversationId, runRow, view, answer, next, lastText, waitFor, scripted, db, service } = await setup(workspace);
    await runs.submit({ conversationId, body: "Build it." });
    await answer("Claude", plan([{ to: "ChatGPT", task: "The chart" }, { to: "Gemini", task: "The filters", after: [1] }]));
    await next("ChatGPT");
    runs.shutdown();
    assert.deepEqual([runRow().status, runRow().end_reason, runRow().going_since], ["interrupted", "app_closed", null]);
    const steps = db.all("SELECT status, context_json FROM tasks WHERE run_id = ? ORDER BY position", runRow().id);
    assert.deepEqual(steps.map((step) => step.status), ["unknown", "interrupted"]);
    assert.equal(JSON.parse(steps[0].context_json).cutOff, true);
    assert.equal(view().steps[0].state, "cut");
    assert.deepEqual(view().closed.cut, [{ n: 1, to: "ChatGPT" }]);
    assert.match(view().closed.next.join(", then "), /the lead looks at step 1, then step 2 \(Gemini\)/);
    // The app starts again: nothing is sent by itself.
    const later = engine("ins_BBBBBBBBBBBB");
    service.useRuns(later);
    later.recover();
    await ticks(30);
    assert.equal(scripted.Claude.calls.sent.length, 1);
    // One press goes on: the lead is told what happened; the cut-off step is not sent again.
    const going = later.goOn({ runId: runRow().id });
    assert.equal(going.ok, true, going.message);
    await waitFor(() => scripted.Gemini.calls.sent.length === 1, "the next step did not start");
    assert.equal(scripted.ChatGPT.calls.sent.length, 1, "the cut-off step was not sent again");
    await answer("Gemini", "Filters done.");
    await waitFor(() => scripted.Claude.calls.sent.length === 2, "the lead was not asked to check");
    assert.match(lastText("Claude"), /The app closed at \d\d:\d\d and the person let the run go on at \d\d:\d\d\. Step 1 \(ChatGPT\) was working when it closed; whether it finished is not known\./);
    assert.match(lastText("Claude"), /Step 1, ChatGPT \(cut off when the app closed; whether it finished is not known\)/);
  }));

test("a run stopped by the close can be ended by the person instead; it never goes on by itself (D280)", () =>
  withWorkspace("long-closed-end", async (workspace) => {
    const { runs, conversationId, runRow, view, answer, next } = await setup(workspace, { length: 30 });
    await runs.submit({ conversationId, body: "Build it." });
    await answer("Claude", plan([{ to: "ChatGPT", task: "The chart" }]));
    await next("ChatGPT");
    runs.shutdown();
    assert.equal(view().closed !== null, true, "a short run is kept too");
    assert.deepEqual(await runs.endClosed({ runId: runRow().id }), { ok: true });
    assert.deepEqual([runRow().status, runRow().end_reason, view().closed], ["interrupted", "ended_after_close", null]);
    assert.equal(runs.goOn({ runId: runRow().id }).ok, false, "an ended run does not go on");
  }));

test("paused while it waits for the lead's reset: the reset comes and the clock stays still until Resume (D362)", () =>
  withWorkspace("long-wait-paused", async (workspace) => {
    const pending = [];
    const timers = { setTimeout: (fn, ms) => (pending.push({ fn, ms }), pending.length), clearTimeout: (id) => pending[id - 1] && (pending[id - 1].fn = null) };
    const { runs, conversationId, runRow, view, answer, atLimit, waitFor, service } = await setup(workspace, { timers });
    await runs.submit({ conversationId, body: "Build it." });
    await answer("Claude", plan([{ to: "ChatGPT", task: "The chart" }]));
    await answer("ChatGPT", "Chart done.");
    await atLimit("Claude", Date.parse(service.records.iso()) + 120_000);
    await waitFor(() => view().asks.some((ask) => ask.kind === "lead"), "the person was not asked who leads");
    runs.answerLead({ askId: view().asks.find((ask) => ask.kind === "lead").id, choice: "wait" });
    await waitFor(() => view().waits?.kind === "lead", "the run does not say it waits");
    runs.pause({ runId: runRow().id });
    for (let i = 0; i < 130; i += 1) service.records.iso();
    for (const one of pending.splice(0)) one.fn?.();
    await waitFor(() => view().waits === null, "the wait did not end at the reset");
    assert.equal(runRow().going_since, null, "paused: the time does not count");
    runs.resume({ runId: runRow().id });
    assert.notEqual(runRow().going_since, null);
    await runs.stop({ runId: runRow().id });
  }));
