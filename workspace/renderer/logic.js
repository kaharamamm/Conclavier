// What the page says and where it draws, worked out from the picture of the
// workspace it is given. No page, no window and no clock of its own in here,
// so the tests can run it with plain Node.

import { sendWords } from "./requests.js";

const MONTHS = ["JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC"];
const two = (number) => String(number).padStart(2, "0");
const sameDay = (a, b) => a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();

export function dayKey(iso) {
  const date = new Date(iso);
  return `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}`;
}

export function dayLabel(iso, now = new Date()) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "DATE NOT KNOWN";
  if (sameDay(date, now)) return "TODAY";
  const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
  if (sameDay(date, yesterday)) return "YESTERDAY";
  return `${date.getDate()} ${MONTHS[date.getMonth()]} ${date.getFullYear()}`;
}

export function clock(iso) {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? "" : `${two(date.getHours())}:${two(date.getMinutes())}`;
}

export function whenLabel(iso, now = new Date()) {
  const day = dayLabel(iso, now);
  const pretty = day === "TODAY" ? "Today" : day === "YESTERDAY" ? "Yesterday" : day.replace(/[A-Z]{3}/, (month) => month[0] + month.slice(1).toLowerCase());
  return `${pretty} ${clock(iso)}`.trim();
}

// A message's paragraphs. Single line breaks stay inside their paragraph.
export const paragraphs = (body) => String(body ?? "").split(/\n{2,}/).filter((part) => part.trim() !== "");

// The strip across the top: what kind of thing is on screen, and what of it
// talks to a provider. A build that can talk with an AI in a chat says that
// a request goes only when the person sends one; one that can run Codex
// says the same of a coding session the person starts.
// On a page that is not of the open chat or project, the sample is not on screen.
const APART = ["home", "skills", "services", "settings"];
export function stripFor(view, place = null) {
  const live = `${view.liveCount} live connection${view.liveCount === 1 ? "" : "s"}`;
  const chats = (view.app?.chats ?? []).length > 0;
  const coding = (view.app?.codingAgents ?? 0) > 0;
  const ai = chats ? "AI requests only when you send one" : coding ? "AI requests only in coding sessions you start" : "no AI requests";
  if (view.current?.sample && !APART.includes(place)) return { label: "Sample data", text: `Sample events and usage, ${live}, ${ai}` };
  // A build that carries a simulated adapter says so at the top of every
  // screen: what answers here is a program on this computer, not an AI.
  if ((view.app?.simulatedAdapters ?? 0) > 0) return { label: "Simulated adapter", text: `Demonstration, replies are made up on this PC, ${live}, ${ai}` };
  return { label: "Local workspace", text: `Saved on this PC, ${live}, ${ai}` };
}

// Who is in the open chat, for the app's mark (D341): the colour of each seat
// (Claude, ChatGPT and Gemini, the lead, the three judges), and whether
// something there waits for the person. With no chat open, or in the sample,
// it is the icon as it is everywhere else.
const EVERYONE = { a1: "claude", a2: "chatgpt", a3: "gemini", lead: "white", j1: "white", j2: "white", j3: "white" };
const AI_ORDER = ["claude", "chatgpt", "gemini"];

export function markOf(view) {
  const current = view?.current;
  const chat = current?.conversation;
  const whole = { seats: EVERYONE, waits: false };
  if (!chat || current.sample) return whole;
  const here = new Set(((chat.mode === "orchestra" ? current.team : current.rosters?.[chat.mode]) ?? []).map((seat) => seat.ai).filter((ai) => AI_ORDER.includes(ai)));
  if (here.size === 0) return whole;
  const runs = current.runs ?? [];
  // The judges of the round that is going, those who judged already among them.
  const all = runs.flatMap((run) => run.judges?.each ?? []);
  const now = all.find((judge) => judge.state === "judging");
  const judges = now ? runs.find((run) => run.judges?.each?.includes(now)).judges.each.filter((judge) => judge.round === now.round && judge.state !== "skipped" && AI_ORDER.includes(judge.ai)) : [];
  const seats = {};
  if (chat.mode === "orchestra") seats.lead = "white";
  if (judges.length > 0) for (const judge of judges) seats[`j${AI_ORDER.indexOf(judge.ai) + 1}`] = judge.ai;
  else for (const ai of here) seats[`a${AI_ORDER.indexOf(ai) + 1}`] = ai;
  const waits =
    (current.asks ?? []).some((ask) => ask.state === "open") ||
    runs.some((run) => run.closed || (run.asks ?? []).some((ask) => ask.state === "open")) ||
    (current.messages ?? []).some((message) => message.changes?.items?.some((item) => item.state === "asking"));
  return { seats, waits };
}

export function crumbs(current) {
  if (!current) return { project: "Conclavier", conversation: null, headline: "Your workspace" };
  const project = current.project?.name ?? "No project";
  if (!current.conversation) return { project, conversation: null, headline: current.project ? current.project.name : "Your workspace" };
  const { title, topic } = current.conversation;
  // With a topic, the title sits in the path and the topic is the heading.
  return topic ? { project, conversation: title, headline: topic } : { project, conversation: null, headline: title };
}

// How many seats the team has, and how many of them have a live connection
// behind them. A seat on the map is a seat that is configured; that alone
// says nothing about anything being connected or running.
export function teamCount(roster, sample) {
  const connected = roster.filter((seat) => seat.connected === true).length;
  return `${roster.length} ${sample ? "sample" : "configured"}, ${connected} connected`;
}

// What a seat is, in words, for the pointer and for a screen reader.
export function seatState(seat) {
  const who = `${seat.roleLabel}: ${seat.model || "no model chosen"}`;
  if (seat.connected === true) return `${who}. Connected.`;
  // A simulated adapter behind a seat is not a connection to anything.
  if (seat.simulated === true && seat.canRun === true) return `${who}. A simulated adapter stands behind this seat: a program on this PC, not an AI. Nothing is connected.`;
  return `${who}. Configured, not connected. Nothing is running.`;
}

export function composerNote(view) {
  // Where a message typed here is handed to an adapter, the line says to what.
  const sending = sendWords(view);
  if (sending) return sending.note;
  return `${view.current?.sample ? "Sample conversation. " : ""}Messages are saved here and not sent to an AI. Enter to add, Shift+Enter for a new line`;
}

// The link under a delegated piece of work that opens what the worker was
// given. A sample handoff was sent to nobody, so its link does not say "sent".
// A handoff that a provider's adapter has really dispatched keeps the word.
export const contextLinkLabel = (task) => (task.sample ? "Inspect sample context" : "Inspect sent context");

const MEDIA_WORD = { image: "image", audio: "audio", video: "video", document: "document", other: "file" };

// The small line under a file's name.
export function fileLine(asset) {
  if (asset.statusLabel) return asset.statusLabel;
  if (asset.description) return plain(asset.description);
  return `Linked ${MEDIA_WORD[asset.mediaKind] ?? "file"}, ${asset.sizeLabel}, stays on this PC`;
}

export const fileIcon = (asset) => (asset.statusLabel ? "alert" : asset.mediaKind === "image" ? "image" : asset.mediaKind === "audio" ? "sound" : asset.mediaKind === "video" ? "film" : "file");

// ---- the lines between the seats of an orchestra --------------------------------
// Each box is { x, y, w, h } inside the map. The lines leave the middle of a
// box's lower edge, run down to a shared level, and come in at the middle of
// the upper edge of each box in the first row below.
const middle = (box) => Math.round(box.x + box.w / 2);
const bottom = (box) => Math.round(box.y + box.h);

export function flowPaths({ lead, orchestrator, workers }) {
  const paths = [];
  const from = orchestrator ?? lead;
  if (lead && orchestrator) paths.push({ edge: "lead-orch", d: `M${middle(lead)} ${bottom(lead)}V${Math.round(orchestrator.y)}` });
  const firstRow = workers.length ? workers.filter((box) => Math.abs(box.y - workers[0].y) < 3) : [];
  if (from && firstRow.length) {
    const top = Math.round(firstRow[0].y);
    const level = Math.round(bottom(from) + (top - bottom(from)) * 0.4);
    const parts = [`M${middle(from)} ${bottom(from)}V${level}`];
    for (const box of firstRow) parts.push(`M${middle(from)} ${level}H${middle(box)}V${top}`);
    paths.push({ edge: orchestrator ? "orch-workers" : "lead-workers", d: parts.join("") });
  }
  return paths;
}

// ---- the replay of a sample run ---------------------------------------------------
// It walks through handoffs that are already in the ledger as sample rows. It
// writes nothing, counts nothing and calls nobody.
export const REPLAY_IDLE = Object.freeze({ phase: "idle", shown: -1 });

export function replay(state, action, total) {
  if (action === "stop") return { phase: "stopped", shown: -1 };
  if (action === "pause") return state.phase === "running" ? { phase: "paused", shown: state.shown } : state;
  if (action === "play") {
    if (total === 0 || state.phase === "running") return state;
    if (state.phase === "paused") return state.shown + 1 < total ? { phase: "running", shown: state.shown + 1 } : { phase: "done", shown: -1 };
    return { phase: "running", shown: 0 };
  }
  if (action === "tick") {
    if (state.phase !== "running") return state;
    return state.shown + 1 < total ? { phase: "running", shown: state.shown + 1 } : { phase: "done", shown: -1 };
  }
  return state;
}

// What the handoff panel says. `run` is the sample run of the conversation,
// or null; `mode` is the conversation's mode, or null when nothing is open.
export function replayTexts(state, run, mode) {
  const none = { play: "Preview run", pause: "\u{2161}", label: "Not live", controls: false, step: null };
  if (mode === null) return { ...none, title: "Nothing is open", detail: "Open a conversation to see its team and its handoffs." };
  if (mode !== "orchestra") return { ...none, title: "Handoffs belong to Team Lead", detail: "In this mode nobody delegates. Change the mode to Team Lead to see a team\u{2019}s handoffs." };
  if (!run || run.steps.length === 0) {
    return { ...none, title: "No handoffs yet", detail: "Nothing has been delegated here. Delegation needs a live connection, and this version has none." };
  }
  const shared = { controls: true, pause: "\u{2161}", step: null };
  if (state.phase === "running") {
    const step = run.steps[state.shown];
    return { ...shared, title: step.title, detail: step.detail, play: "Preview running", label: "Simulated", step };
  }
  if (state.phase === "paused") return { ...shared, title: "Preview paused", detail: "No model or background task is running.", play: "Resume preview", pause: "\u{25b6}", label: "Demo paused" };
  if (state.phase === "done") return { ...shared, title: "Preview completed", detail: "All events were simulated. No connection or AI usage occurred.", play: "Replay preview", label: "Demo complete" };
  if (state.phase === "stopped") return { ...shared, title: "Preview stopped", detail: "No live provider was connected or cancelled.", play: "Preview run", label: "Not live" };
  return { ...shared, title: "Ready to explore", detail: "Preview who delegates what, without making an AI request.", play: "Preview run", label: "Not live" };
}

// The entry in the list of efforts that asks for one in the person's own
// words. It can never be an effort itself: an effort begins with a letter or
// a digit.
export const CUSTOM_EFFORT = "+custom";

// The choices of effort for one seat: what the model's own catalog lists when
// that is known, otherwise the three that are suggested; then the person's own
// word, if they gave one; then the way to give one.
//
// None of this says that a provider takes any of them. An effort here is what
// the person asks for. Whether it is applied is decided elsewhere, from the
// connected model's own catalog (describeAssignment in capabilities.mjs), and
// a word of the person's own is marked as theirs.
export function effortChoices(listed, preferences, current) {
  const base = Array.isArray(listed) ? listed : preferences;
  const label = (value) => value[0].toUpperCase() + value.slice(1);
  const choices = [{ value: "", label: "Not set" }, ...base.map((value) => ({ value, label: label(value) }))];
  // A value that is set and is not in the list stays, so that opening the settings never changes it.
  if (current && !base.includes(current)) choices.push({ value: current, label: `${label(current)} (custom)` });
  choices.push({ value: CUSTOM_EFFORT, label: "Custom\u{2026}" });
  return choices;
}

export const EFFORT_MAX = 24;

// Whether a typed word can be kept as an effort. The service applies the same
// rule when the team is saved, and is the one that decides; this is so that
// the person is told at once.
export function checkEffort(text) {
  const value = String(text ?? "").replace(/\s+/g, " ").trim().toLowerCase();
  if (value === "") return { ok: false, message: "Type the effort you want to ask for." };
  if (value.length > EFFORT_MAX) return { ok: false, message: `That is ${value.length} characters long; the limit is ${EFFORT_MAX}.` };
  if (!/^[a-z0-9][a-z0-9 _-]*$/.test(value)) return { ok: false, message: "Use letters, digits, spaces, hyphens and underscores, beginning with a letter or a digit." };
  return { ok: true, value };
}

// ---- limits left (H3, D179, D181) ---------------------------------------------------
const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
// A time, past or to come, as a person reads it: the time of day today, the
// day and time within a week, and the date beyond it (D362).
export function whenWords(iso, now = Date.now()) {
  if (!iso) return null;
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return null;
  const time = `${two(at.getHours())}:${two(at.getMinutes())}`;
  const today = new Date(now);
  const midnight = (day) => Date.UTC(day.getFullYear(), day.getMonth(), day.getDate());
  const days = Math.abs(midnight(at) - midnight(today)) / 86_400_000;
  if (days === 0) return time;
  if (days < 7) return `${DAYS[at.getDay()]} ${time}`;
  const month = MONTHS[at.getMonth()];
  return `${at.getDate()} ${month[0]}${month.slice(1).toLowerCase()}${at.getFullYear() === today.getFullYear() ? "" : ` ${at.getFullYear()}`}`;
}
// One window of a plan's limits, in words: how much is left and when it is full again.
// Below a fifth left it is low; at nothing it is used up, with when it is back.
export function limitWords(window, now = Date.now()) {
  if (!window || window.percent === null || window.percent === undefined) return { kind: "none", label: window?.label ?? "Limits", left: "not reported", when: "", percent: null };
  const when = whenWords(window.resetsAt, now);
  const out = window.percent <= 0 && window.resetsAt && Date.parse(window.resetsAt) > now;
  if (out) return { kind: "out", label: window.label, left: "used up", when: when ? `back at ${when}` : "", percent: 0 };
  const near = window.resetsAt && Date.parse(window.resetsAt) - now < 20 * 60 * 60 * 1000;
  return { kind: window.percent < 20 ? "low" : "", label: window.label, left: `${window.percent}% left`, when: when ? (near ? `full at ${when}` : `resets ${when}`) : "", percent: window.percent };
}
// The AI's state in a word, from what its plan said: ready, or back at a time.
export const backWords = (iso, now = Date.now()) => (iso && Date.parse(iso) > now ? `Back at ${whenWords(iso, now)}` : null);

// ---- the short words for how a request ended (H3, D178) ------------------------------
// The whole wording stays in Activity. Here, what a person needs to know.
export function shortEnd(request) {
  const arrived = (request.receivedChars ?? 0) > 0;
  if (request.status === "cancelled") {
    if (!request.sent) return "Stopped before it was sent.";
    if (request.stopConfirmed === false) return `Stopped. Whether it went on is not known.${arrived ? " What arrived is kept." : ""}`;
    return arrived ? "Stopped. What arrived is kept." : "Stopped. Nothing had arrived.";
  }
  if (request.status === "failed") return request.sentence;
  if (request.status === "unknown") return `${arrived ? "Unfinished. What arrived is kept." : "No answer arrived."} How it ended is not known; it was not sent again.`;
  if (request.status === "interrupted") return request.sent ? `Interrupted.${arrived ? " What arrived is kept." : " Nothing had arrived."}` : "Not sent.";
  return request.sentence;
}

// ---- where the AIs of a brainstorm stand, as rows ------------------------------------------
// One row for each thing: the point, what each AI holds, and what the person
// decides. The points and the questions come as two lists in the summary's own
// words: a question goes with the point that shares the most words with it.
const COMMON = new Set("about after also and any are because but can could each first for from has have how into its just many more most much need not one only other our should some than that the their them then they this two use what when where which who why will with would you your".split(" "));
const stems = (text) => new Set((String(text ?? "").toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) ?? []).filter((word) => !COMMON.has(word)).map((word) => word.slice(0, 5)));
export function standRows(stand) {
  const points = (stand.open ?? []).map((point) => ({ point, words: stems(point.about), taken: false }));
  const rows = (stand.decide ?? []).map((ask) => {
    const words = stems(ask.question);
    let best = null;
    let most = 0;
    for (const one of points) {
      const shared = one.taken ? 0 : [...one.words].filter((word) => words.has(word)).length;
      if (shared > most) [best, most] = [one, shared];
    }
    if (best) best.taken = true;
    return { title: best?.point.about ?? ask.question, ask, sides: best?.point.sides ?? [] };
  });
  return [...rows, ...points.filter((one) => !one.taken).map(({ point }) => ({ title: point.about, ask: null, sides: point.sides ?? [] }))];
}

// Records keep "a \u{b7} b"; the page says "a, b".
export const plain = (text) => String(text ?? "").replaceAll(" \u{b7} ", ", ");
