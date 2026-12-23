// What the page says, worked out from the picture it is given. These are the
// page's own functions (renderer/logic.js), run here without a page.

import assert from "node:assert/strict";
import test from "node:test";
import { CUSTOM_EFFORT, EFFORT_MAX, REPLAY_IDLE, checkEffort, clock, composerNote, contextLinkLabel, crumbs, dayLabel, effortChoices, fileIcon, fileLine, flowPaths, markOf, paragraphs, plain, replay, replayTexts, seatState, standRows, stripFor, teamCount, whenLabel } from "../renderer/logic.js";

const local = (year, month, day, hour = 12, minute = 0) => new Date(year, month - 1, day, hour, minute).toISOString();
const now = new Date(2026, 10, 13, 15, 30);

test("days and times are said in words a person uses", () => {
  assert.equal(dayLabel(local(2026, 11, 13, 9), now), "TODAY");
  assert.equal(dayLabel(local(2026, 11, 13, 0, 1), now), "TODAY");
  assert.equal(dayLabel(local(2026, 11, 12, 23, 59), now), "YESTERDAY");
  assert.equal(dayLabel(local(2026, 11, 11), now), "11 NOV 2026");
  assert.equal(dayLabel(local(2025, 1, 2), now), "2 JAN 2025");
  assert.equal(dayLabel("not a date", now), "DATE NOT KNOWN");
  assert.equal(clock(local(2026, 11, 13, 9, 5)), "09:05");
  assert.equal(clock("nonsense"), "");
  assert.equal(whenLabel(local(2026, 11, 13, 9, 5), now), "Today 09:05");
  assert.equal(whenLabel(local(2026, 11, 12, 18, 0), now), "Yesterday 18:00");
  assert.equal(whenLabel(local(2026, 3, 4, 7, 30), now), "4 Mar 2026 07:30");
});

test("a message is split where the writer left a blank line, and nowhere else", () => {
  assert.deepEqual(paragraphs("one\ntwo\n\nthree\n\n\n\nfour"), ["one\ntwo", "three", "four"]);
  assert.deepEqual(paragraphs("  kept as written  "), ["  kept as written  "]);
  assert.deepEqual(paragraphs(""), []);
  assert.deepEqual(paragraphs(null), []);
});

test("the strip across the top says what is on screen, and never that anything is live when nothing is", () => {
  assert.deepEqual(stripFor({ liveCount: 0, current: null }), { label: "Local workspace", text: "Saved on this PC, 0 live connections, no AI requests" });
  assert.deepEqual(stripFor({ liveCount: 0, current: { sample: true } }), { label: "Sample data", text: "Sample events and usage, 0 live connections, no AI requests" });
  assert.match(stripFor({ liveCount: 1, current: { sample: false } }).text, /1 live connection,/);
  // A build that can run Codex does not say that nothing makes an AI request.
  assert.deepEqual(stripFor({ liveCount: 0, current: null, app: { adapters: 1, simulatedAdapters: 0, codingAgents: 1 } }), { label: "Local workspace", text: "Saved on this PC, 0 live connections, AI requests only in coding sessions you start" });
  assert.doesNotMatch(stripFor({ liveCount: 0, current: { sample: true }, app: { codingAgents: 1 } }).text, /no AI requests/i);
  assert.match(composerNote({ current: { sample: false } }), /^Messages are saved here and not sent to an AI\./);
  assert.match(composerNote({ current: { sample: true } }), /^Sample conversation\. Messages are saved here and not sent to an AI\./);
});

test("the link to a sample handoff's context does not say that anything was sent", () => {
  assert.equal(contextLinkLabel({ sample: true }), "Inspect sample context");
  assert.doesNotMatch(contextLinkLabel({ sample: true }), /sent/i);
  // A handoff that was really dispatched, which only an adapter can record, keeps the word.
  assert.equal(contextLinkLabel({ sample: false }), "Inspect sent context");
});

test("the path and the heading", () => {
  assert.deepEqual(crumbs(null), { project: "Conclavier", conversation: null, headline: "Your workspace" });
  assert.deepEqual(crumbs({ project: { name: "A" }, conversation: null }), { project: "A", conversation: null, headline: "A" });
  // Without a topic the title is the heading and is not said twice.
  assert.deepEqual(crumbs({ project: { name: "A" }, conversation: { title: "Talk", topic: "" } }), { project: "A", conversation: null, headline: "Talk" });
  assert.deepEqual(crumbs({ project: { name: "A" }, conversation: { title: "Talk", topic: "What it is about" } }), { project: "A", conversation: "Talk", headline: "What it is about" });
  assert.deepEqual(crumbs({ project: null, conversation: { title: "Loose", topic: "" } }), { project: "No project", conversation: null, headline: "Loose" });
});

test("counts, usage and files are labelled as what they are", () => {
  // A seat on the map is configured. Whether anything is connected is counted apart.
  const seat = (connected) => ({ roleLabel: "Team Lead", model: "GPT", connected });
  assert.equal(teamCount([seat(false), seat(false), seat(false), seat(false), seat(false)], true), "5 sample, 0 connected");
  assert.equal(teamCount([seat(false)], false), "1 configured, 0 connected");
  assert.equal(teamCount([], false), "0 configured, 0 connected");
  assert.equal(teamCount([seat(true), seat(false), {}], false), "3 configured, 1 connected", "only a seat that is said to be connected counts");
  assert.equal(seatState(seat(false)), "Team Lead: GPT. Configured, not connected. Nothing is running.");
  assert.equal(seatState({ roleLabel: "Worker", model: "" }), "Worker: no model chosen. Configured, not connected. Nothing is running.");
  assert.equal(seatState(seat(true)), "Team Lead: GPT. Connected.");

  const asset = { mediaKind: "image", sizeLabel: "12 KB", description: "", statusLabel: null };
  assert.equal(fileLine(asset), "Linked image, 12 KB, stays on this PC");
  assert.equal(fileLine({ ...asset, description: "Sample illustration" }), "Sample illustration");
  // What is wrong with a file comes before anything else about it.
  assert.equal(fileLine({ ...asset, description: "Sample illustration", statusLabel: "Missing: the file is no longer where it was" }), "Missing: the file is no longer where it was");
  assert.deepEqual(["image", "audio", "video", "document", "other"].map((mediaKind) => fileIcon({ mediaKind, statusLabel: null })), ["image", "sound", "film", "file", "file"]);
  assert.equal(fileIcon({ mediaKind: "image", statusLabel: "Missing" }), "alert");
});

test("the lines of an orchestra run from seat to seat, wherever the seats are", () => {
  // The seats as the approved reference places them.
  const lead = { x: 54, y: 2, w: 174, h: 68 };
  const orchestrator = { x: 54, y: 95, w: 174, h: 71 };
  const workers = [{ x: 0, y: 209, w: 88, h: 80 }, { x: 97, y: 209, w: 88, h: 80 }, { x: 194, y: 209, w: 88, h: 80 }];
  // The reference draws M141 70V95 and M141 166V183H43V209 M141 183V209 M141 183H239V209.
  assert.deepEqual(flowPaths({ lead, orchestrator, workers }), [
    { edge: "lead-orch", d: "M141 70V95" },
    { edge: "orch-workers", d: "M141 166V183M141 183H44V209M141 183H141V209M141 183H238V209" },
  ]);
  // No orchestrator: the lead's line goes straight to the workers.
  assert.deepEqual(flowPaths({ lead, orchestrator: null, workers }).map((path) => path.edge), ["lead-workers"]);
  // No workers: one line. Nobody but a lead: none.
  assert.deepEqual(flowPaths({ lead, orchestrator, workers: [] }).map((path) => path.edge), ["lead-orch"]);
  assert.deepEqual(flowPaths({ lead, orchestrator: null, workers: [] }), []);
  // A second row of workers is not drawn to: only the row directly below.
  const twoRows = [...workers, { x: 0, y: 297, w: 88, h: 80 }];
  assert.equal(flowPaths({ lead, orchestrator, workers: twoRows })[1].d, flowPaths({ lead, orchestrator, workers })[1].d);
});

test("the replay of a sample run only ever moves through the steps it was given", () => {
  let state = REPLAY_IDLE;
  assert.deepEqual(replay(state, "tick", 4), REPLAY_IDLE, "nothing moves until play is pressed");
  assert.deepEqual(replay(state, "pause", 4), REPLAY_IDLE);
  state = replay(state, "play", 4);
  assert.deepEqual(state, { phase: "running", shown: 0 });
  assert.equal(replay(state, "play", 4), state, "pressing play again while it runs changes nothing");
  state = replay(replay(state, "tick", 4), "tick", 4);
  assert.deepEqual(state, { phase: "running", shown: 2 });
  state = replay(state, "pause", 4);
  assert.deepEqual(state, { phase: "paused", shown: 2 });
  assert.deepEqual(replay(state, "tick", 4), state, "paused, it does not move");
  state = replay(state, "play", 4);
  assert.deepEqual(state, { phase: "running", shown: 3 });
  state = replay(state, "tick", 4);
  assert.deepEqual(state, { phase: "done", shown: -1 });
  assert.deepEqual(replay(state, "play", 4), { phase: "running", shown: 0 }, "it can be replayed");
  assert.deepEqual(replay({ phase: "running", shown: 1 }, "stop", 4), { phase: "stopped", shown: -1 });
  assert.deepEqual(replay(REPLAY_IDLE, "play", 0), REPLAY_IDLE, "with no steps there is nothing to play");
  assert.deepEqual(replay({ phase: "paused", shown: 3 }, "play", 4), { phase: "done", shown: -1 });
});

test("the handoff panel says only what is so", () => {
  const run = { steps: [{ title: "A \u{2192} B", detail: "Do the thing.", node: "par_b", edge: "lead-orch" }, { title: "Results \u{2192} A", detail: "Review.", node: "par_a", edge: "lead-orch" }] };
  const say = (state, theRun = run, mode = "orchestra") => replayTexts(state, theRun, mode);

  assert.deepEqual([say(REPLAY_IDLE).title, say(REPLAY_IDLE).label, say(REPLAY_IDLE).play, say(REPLAY_IDLE).controls, say(REPLAY_IDLE).step], ["Ready to explore", "Not live", "Preview run", true, null]);
  const running = say({ phase: "running", shown: 0 });
  assert.deepEqual([running.title, running.detail, running.label, running.play, running.step.node, running.step.edge], ["A \u{2192} B", "Do the thing.", "Simulated", "Preview running", "par_b", "lead-orch"]);
  const paused = say({ phase: "paused", shown: 0 });
  assert.deepEqual([paused.title, paused.detail, paused.label, paused.play, paused.pause, paused.step], ["Preview paused", "No model or background task is running.", "Demo paused", "Resume preview", "\u{25b6}", null], "paused, no seat is lit");
  assert.deepEqual([say({ phase: "done", shown: -1 }).label, say({ phase: "done", shown: -1 }).detail, say({ phase: "done", shown: -1 }).play], ["Demo complete", "All events were simulated. No connection or AI usage occurred.", "Replay preview"]);
  assert.deepEqual([say({ phase: "stopped", shown: -1 }).label, say({ phase: "stopped", shown: -1 }).detail], ["Not live", "No live provider was connected or cancelled."]);
  // No state of the replay is ever called live.
  for (const phase of ["idle", "running", "paused", "done", "stopped"]) assert.doesNotMatch(say({ phase, shown: 0 }).label, /^LIVE|RUNNING|CONNECTED/);

  // With no run, there is nothing to press and nothing is implied.
  const none = say(REPLAY_IDLE, null);
  assert.deepEqual([none.title, none.controls, none.label], ["No handoffs yet", false, "Not live"]);
  assert.match(none.detail, /needs a live connection, and this version has none/);
  assert.equal(say(REPLAY_IDLE, { steps: [] }).controls, false);
  assert.deepEqual([say(REPLAY_IDLE, run, "direct").title, say(REPLAY_IDLE, run, "direct").controls], ["Handoffs belong to Team Lead", false]);
  assert.deepEqual([say(REPLAY_IDLE, run, "group").controls, say(REPLAY_IDLE, null, null).title], [false, "Nothing is open"]);
});

test("the efforts offered for a seat are the model's own when known, a set value is never dropped, and a word of the person's own can always be given", () => {
  const values = (choices) => choices.map((choice) => choice.value);
  const SUGGESTED = ["low", "medium", "high"];
  assert.deepEqual(values(effortChoices(null, SUGGESTED, "")), ["", "low", "medium", "high", CUSTOM_EFFORT]);
  assert.deepEqual(values(effortChoices(["minimal", "max"], SUGGESTED, "")), ["", "minimal", "max", CUSTOM_EFFORT], "the model's own list replaces the suggested one");
  assert.deepEqual(values(effortChoices(["minimal", "max"], SUGGESTED, "medium")), ["", "minimal", "max", "medium", CUSTOM_EFFORT], "a value already set stays selectable");
  assert.deepEqual(effortChoices(null, ["low"], "")[0], { value: "", label: "Not set" });
  assert.equal(effortChoices(null, ["low"], "")[1].label, "Low");

  // Found by the independent review of 1b1da72: with no catalog, only low,
  // medium and high could be chosen. A word of the person's own, such as
  // extra-high, is now offered, kept, and marked as theirs.
  const own = effortChoices(null, SUGGESTED, "extra-high");
  assert.deepEqual(values(own), ["", "low", "medium", "high", "extra-high", CUSTOM_EFFORT]);
  assert.deepEqual(own.at(-2), { value: "extra-high", label: "Extra-high (custom)" }, "a word that is not in the list is said to be the person's own");
  assert.deepEqual(own.at(-1), { value: CUSTOM_EFFORT, label: "Custom\u{2026}" });
  assert.ok(own.filter((choice) => SUGGESTED.includes(choice.value)).every((choice) => !/custom/i.test(choice.label)));
  // A word that a model's own catalog lists is not marked as custom: it is the model's.
  assert.deepEqual(effortChoices(["low", "extra-high"], SUGGESTED, "extra-high").map((choice) => choice.label), ["Not set", "Low", "Extra-high", "Custom\u{2026}"]);
  // The entry that asks for a custom word can never itself be kept as an effort.
  assert.equal(checkEffort(CUSTOM_EFFORT).ok, false);
});

test("a typed effort is kept as a short plain word, or refused with the reason", () => {
  assert.deepEqual(checkEffort("extra-high"), { ok: true, value: "extra-high" });
  assert.deepEqual(checkEffort("  Extra   High "), { ok: true, value: "extra high" }, "case and spacing are evened out");
  assert.deepEqual(checkEffort("xhigh"), { ok: true, value: "xhigh" });
  assert.deepEqual(checkEffort("max_2"), { ok: true, value: "max_2" });
  assert.deepEqual(checkEffort("x".repeat(EFFORT_MAX)), { ok: true, value: "x".repeat(EFFORT_MAX) });
  assert.match(checkEffort("").message, /Type the effort/);
  assert.match(checkEffort("   ").message, /Type the effort/);
  assert.match(checkEffort(null).message, /Type the effort/);
  assert.match(checkEffort("x".repeat(EFFORT_MAX + 1)).message, /25 characters long; the limit is 24/);
  for (const bad of ["-high", "high!", "max; DROP", "<b>high</b>", "h\u{e9}", "+custom"]) assert.equal(checkEffort(bad).ok, false, bad);
});

// ---- the words on screen (H3, D178, D179) ------------------------------------------------
test("a limit reads as what is left and when it is full again; low under a fifth; used up only with a reset to come; nothing reported says so", async () => {
  const { limitWords, whenWords, backWords, shortEnd } = await import("../renderer/logic.js");
  const now = Date.parse("2026-12-12T10:00:00");
  const at = (hours) => new Date(now + hours * 3_600_000).toISOString();
  assert.deepEqual(limitWords({ label: "Next 5 hours", percent: 64, resetsAt: at(2) }, now), { kind: "", label: "Next 5 hours", left: "64% left", when: "full at 12:00", percent: 64 });
  assert.equal(limitWords({ label: "Next 5 hours", percent: 18, resetsAt: at(2) }, now).kind, "low");
  assert.deepEqual(limitWords({ label: "Next 5 hours", percent: 0, resetsAt: at(4) }, now), { kind: "out", label: "Next 5 hours", left: "used up", when: "back at 14:00", percent: 0 });
  assert.notEqual(limitWords({ label: "Next 5 hours", percent: 0, resetsAt: at(-1) }, now).kind, "out", "a reset that has passed is not used up");
  assert.match(limitWords({ label: "This week", percent: 85, resetsAt: at(48) }, now).when, /^resets [A-Z][a-z]{2} \d\d:\d\d$/);
  assert.equal(limitWords(null, now).kind, "none");
  assert.equal(limitWords({ label: "This week", percent: null }, now).left, "not reported");
  assert.equal(whenWords(null), null);
  // Past or to come, the same way (D362): today the time, within a week the day too, beyond it the date.
  assert.deepEqual([2, -2, 15, -15, 48, -48, 6 * 24, -6 * 24].map((hours) => whenWords(at(hours), now)), ["12:00", "08:00", "Sun 01:00", "Fri 19:00", "Mon 10:00", "Thu 10:00", "Fri 10:00", "Sun 10:00"]);
  assert.deepEqual([7 * 24, -7 * 24, 30 * 24, -400 * 24].map((hours) => whenWords(at(hours), now)), ["19 Dec", "5 Dec", "11 Jan 2027", "7 Nov 2025"]);
  assert.equal(backWords(at(4), now), "Back at 14:00");
  assert.equal(backWords(at(-1), now), null);

  const stopped = { status: "cancelled", sent: true, receivedChars: 0, stopConfirmed: true, sentence: "whole" };
  assert.equal(shortEnd(stopped), "Stopped. Nothing had arrived.");
  assert.equal(shortEnd({ ...stopped, receivedChars: 12 }), "Stopped. What arrived is kept.");
  assert.match(shortEnd({ ...stopped, stopConfirmed: false }), /not known/, "a stop not confirmed never reads as stopped and done");
  assert.equal(shortEnd({ ...stopped, sent: false }), "Stopped before it was sent.");
  assert.match(shortEnd({ status: "unknown", sent: true, receivedChars: 0 }), /How it ended is not known; it was not sent again\./);
  assert.equal(shortEnd({ status: "failed", sentence: "Claude says the plan's limit is reached." }), "Claude says the plan's limit is reached.");
});

test("the app's mark shows who is in the open chat, and a round mark when something there waits for the person", () => {
  const seat = (ai) => ({ ai });
  const three = [seat("claude"), seat("chatgpt"), seat("gemini")];
  const chat = (mode, more = {}) => markOf({ current: { conversation: { mode }, rosters: { direct: [seat("gemini")], group: three }, team: three, asks: [], runs: [], messages: [], ...more } });
  const everyone = { a1: "claude", a2: "chatgpt", a3: "gemini", lead: "white", j1: "white", j2: "white", j3: "white" };
  assert.deepEqual(markOf({ current: null }), { seats: everyone, waits: false }, "no chat open: the icon as it is everywhere");
  assert.deepEqual(chat("group", { sample: true }).seats, everyone, "the sample says nothing of who is there");
  assert.deepEqual(chat("direct", { rosters: { direct: [{ ai: null }] } }).seats, everyone, "an AI this build does not know");
  assert.deepEqual(chat("direct"), { seats: { a3: "gemini" }, waits: false });
  assert.deepEqual(chat("group").seats, { a1: "claude", a2: "chatgpt", a3: "gemini" });
  assert.deepEqual(chat("orchestra").seats, { a1: "claude", a2: "chatgpt", a3: "gemini", lead: "white" });
  const judge = (ai, state, round = 2) => ({ ai, state, round });
  const judged = chat("orchestra", { runs: [{ judges: { each: [judge("gemini", "approved", 1), judge("claude", "judging"), judge("chatgpt", "found"), judge("gemini", "skipped")] } }] });
  assert.deepEqual(judged.seats, { lead: "white", j1: "claude", j2: "chatgpt" }, "the round that is going, without the one who does not judge");
  assert.equal(chat("orchestra", { runs: [{ judges: { each: [judge("claude", "approved")] } }] }).seats.a1, "claude", "judged: the team is back");
  for (const more of [{ asks: [{ state: "open" }] }, { runs: [{ asks: [{ state: "open" }] }] }, { runs: [{ closed: { at: "x" } }] }, { messages: [{ changes: { items: [{ state: "asking" }] } }] }]) assert.equal(chat("orchestra", more).waits, true, JSON.stringify(more));
  assert.equal(chat("orchestra", { asks: [{ state: "allowed" }], runs: [{ asks: [{ state: "answered" }], closed: null }], messages: [{ changes: null }, { changes: { items: [{ state: "done" }] } }] }).waits, false);
});

test("a line kept with middle dots is shown with commas (D372)", () => {
  assert.equal(plain("Claude \u{b7} Opus \u{b7} medium"), "Claude, Opus, medium");
  assert.equal(plain("a\u{b7}b"), "a\u{b7}b");
  assert.equal(plain(null), "");
});

test("where a brainstorm stands: a question sits with the point it is about, and nothing is shown twice or left out (D372)", () => {
  const stand = {
    open: [
      { about: "The price of the game", sides: [{ ai: "claude" }] },
      { about: "Whether levels have a timer", sides: [{ ai: "chatgpt" }, { ai: "gemini" }] },
    ],
    decide: [{ question: "Should a level have a timer?" }, { question: "Which language comes first?" }],
  };
  const rows = standRows(stand);
  assert.deepEqual(rows.map((row) => [row.title, row.ask?.question ?? null, row.sides.length]), [
    ["Whether levels have a timer", "Should a level have a timer?", 2],
    ["Which language comes first?", "Which language comes first?", 0],
    ["The price of the game", null, 1],
  ]);
  // Two questions about one point: the point goes to the first, and both are there.
  const two = standRows({ open: stand.open.slice(1), decide: [stand.decide[0], { question: "How long is the timer of a level?" }] });
  assert.deepEqual(two.map((row) => row.title), ["Whether levels have a timer", "How long is the timer of a level?"]);
  assert.deepEqual(standRows({}), []);
});
