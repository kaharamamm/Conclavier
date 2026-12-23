// What the page knows of requests that are running: only what the main
// process has told it, one event after another. No page, no window and no
// clock in here, so the tests can run it with plain Node.
//
// The page decides nothing about a request. It shows what it was told, and
// when it has missed something it asks what the state is; it never fills a
// gap in by guessing. When a request ends, the page asks for the picture of
// the workspace again, and what is on record is what is then shown.

const LIVE = ["queued", "dispatched", "acknowledged", "receiving"];
const ENDED = ["completed", "failed", "cancelled", "interrupted", "unknown"];
const PHASES = [...LIVE, ...ENDED];

const ID = /^req_[A-Za-z0-9_-]{12}$/;
const CONVERSATION = /^cnv_[A-Za-z0-9_-]{12}$/;
// More than the main process ever puts in one event.
const MAX_PIECE = 200_000;

export const newRequests = () => new Map();

// An event as the page will use it, or null. What arrives is data from the
// main process; it is still read field by field, and anything that is not
// what an event looks like is not used.
export function readEvent(raw) {
  if (raw === null || typeof raw !== "object" || raw.v !== 1) return null;
  if (typeof raw.requestId !== "string" || !ID.test(raw.requestId)) return null;
  if (typeof raw.conversationId !== "string" || !CONVERSATION.test(raw.conversationId)) return null;
  if (!Number.isInteger(raw.n) || raw.n < 1) return null;
  if (!PHASES.includes(raw.phase)) return null;
  const hasText = raw.text !== undefined;
  if (hasText && (typeof raw.text !== "string" || raw.text.length > MAX_PIECE || !Number.isInteger(raw.offset) || raw.offset < 0)) return null;
  return {
    requestId: raw.requestId,
    conversationId: raw.conversationId,
    n: raw.n,
    phase: raw.phase,
    text: hasText ? raw.text : null,
    offset: hasText ? raw.offset : null,
    simulated: raw.simulated === true,
    stopRequested: raw.stopRequested === true,
    final: raw.final === true,
    saved: raw.saved !== false,
    label: typeof raw.label === "string" ? raw.label.slice(0, 200) : null,
    sentence: typeof raw.sentence === "string" ? raw.sentence.slice(0, 2_000) : null,
  };
}

// When this page first heard of the request, when its phase last changed and
// when its text last grew: the page's own clock, for "thinking · 12 s". They
// say how long the page has watched, never what the record holds.
const clock = () => Date.now();
function blank(event) {
  const at = clock();
  return { requestId: event.requestId, conversationId: event.conversationId, n: 0, phase: "queued", text: "", simulated: event.simulated, stopRequested: false, stopAsked: false, ended: false, saved: true, running: true, label: null, sentence: null, resync: false, seenAt: at, phaseAt: at, textAt: null };
}
function stamp(entry, phase, grew) {
  const at = clock();
  if (phase !== entry.phase) entry.phaseAt = at;
  if (grew) entry.textAt = at;
}

// Takes one event. Says whether anything on screen changed, whether the page
// must ask for the request's state because it missed something, and whether
// the request has ended.
//
//   a repeat          an event numbered at or below the last one: not used
//   a gap             an event numbered past the next one: its text is not
//                     used, and the state is asked for
//   after the end     not used
export function applyEvent(requests, raw) {
  const event = readEvent(raw);
  const nothing = { changed: false, resync: false, ended: false, requestId: event?.requestId ?? null };
  if (!event) return nothing;
  let entry = requests.get(event.requestId);
  if (!entry) {
    entry = blank(event);
    requests.set(event.requestId, entry);
  }
  if (entry.ended || event.n <= entry.n) return nothing;

  const inOrder = event.n === entry.n + 1;
  const fits = event.text === null || event.offset === entry.text.length;
  if (event.final) {
    // The end is the end, whatever was missed on the way to it. What was
    // received is read from the record, which the page asks for next.
    if (inOrder && fits && event.text !== null) entry.text += event.text;
    Object.assign(entry, { n: event.n, phase: event.phase, ended: true, saved: event.saved, label: event.label, sentence: event.sentence, stopRequested: event.stopRequested, resync: false });
    return { changed: true, resync: false, ended: true, requestId: entry.requestId };
  }
  if (!inOrder || !fits) {
    entry.resync = true;
    return { changed: false, resync: true, ended: false, requestId: entry.requestId };
  }
  stamp(entry, event.phase, Boolean(event.text));
  if (event.text !== null) entry.text += event.text;
  Object.assign(entry, { n: event.n, phase: event.phase, simulated: event.simulated, stopRequested: event.stopRequested });
  return { changed: true, resync: false, ended: false, requestId: entry.requestId };
}

// What the main process says the state of a request is now. It replaces what
// the page had; events numbered at or below it are then repeats.
export function applyState(requests, state) {
  if (state === null || typeof state !== "object" || typeof state.requestId !== "string" || !ID.test(state.requestId)) return false;
  if (typeof state.conversationId !== "string" || !PHASES.includes(state.phase) || typeof state.text !== "string") return false;
  const had = requests.get(state.requestId);
  if (had?.ended) return false;
  const n = Number.isInteger(state.n) ? state.n : (had?.n ?? 0);
  // A state older than what has arrived since is not used.
  if (had && !had.resync && n < had.n) return false;
  const before = had ?? blank(state);
  if (had) stamp(had, state.phase, state.text.length > had.text.length);
  requests.set(state.requestId, {
    ...before,
    n,
    phase: state.phase,
    text: state.text.slice(0, 4_000_000),
    simulated: state.simulated === true,
    stopRequested: state.stopRequested === true,
    ended: state.open === false,
    saved: state.saved !== false,
    running: state.running !== false,
    resync: false,
  });
  return true;
}

// The request of a conversation that the page is following, if there is one.
export function requestOf(requests, conversationId) {
  let found = null;
  for (const entry of requests.values()) if (entry.conversationId === conversationId && (found === null || !entry.ended)) found = entry;
  return found;
}

// Every request of a conversation the page is following, in the order they
// were first told of: in a group chat, one for each AI asked.
export function liveOf(requests, conversationId) {
  return [...requests.values()].filter((entry) => entry.conversationId === conversationId);
}

// Lets go of what the record now accounts for: a request that has ended and
// whose end is in the picture of the workspace. One whose end could not be
// written is kept, because the page is then the only place it can be read.
export function settle(requests, view) {
  const current = view?.current;
  if (!current?.conversation) return;
  const onRecord = new Map();
  for (const message of current.messages ?? []) for (const request of message.requests ?? []) onRecord.set(request.id, request);
  // A turn of a discussion that ended is on no message (D358): one that ended,
  // was saved, and is not open in this picture is on the record.
  const open = Array.isArray(current.openRequests) ? new Set(current.openRequests.map((request) => request.id)) : null;
  for (const [id, entry] of [...requests]) {
    if (entry.conversationId !== current.conversation.id) continue;
    if (entry.ended && entry.saved && open && !open.has(id)) requests.delete(id);
    const recorded = onRecord.get(id);
    if (recorded && recorded.open === false && entry.saved) requests.delete(id);
  }
}

// ---- words ---------------------------------------------------------------------
// For a request that is running. How one ended is worded by the main process,
// from its record.
// A time as it is shown while something runs: "8 s", "2 min 05 s".
export function elapsedWords(ms) {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  if (seconds < 60) return `${seconds} s`;
  return `${Math.floor(seconds / 60)} min ${String(seconds % 60).padStart(2, "0")} s`;
}

// Where it stands, said plainly, with how long the page has watched it, so
// nobody has to wonder whether it froze. Not sent, sent and not started, and
// started stay three different things (the standing rule); nothing here ever
// says it is done.
export function liveWords(entry, { name = null, now = Date.now() } = {}) {
  const who = entry.simulated ? "the simulated adapter" : (name ?? "the AI");
  const Who = who[0].toUpperCase() + who.slice(1);
  if (entry.ended) {
    return { label: entry.saved ? (entry.label ?? "Ended") : "Not recorded", note: entry.sentence ?? "", busy: false };
  }
  if (!entry.running) return { label: "Not running", note: "This request is on record as open, and is not running in this app. It is closed when the app is next started.", busy: false };
  const stopping = entry.stopRequested || entry.stopAsked ? " Stopping\u{2026}" : "";
  const since = (at) => now - (at ?? entry.seenAt ?? now);
  const total = elapsedWords(since(entry.seenAt));
  const phrase = (text) => `${text}${stopping}`.trim();
  if (entry.phase === "queued") return { label: "Waiting", short: `Not sent yet, ${total}`, more: phrase(""), note: `Not sent yet: waiting its turn, ${total}.${stopping}`, busy: true };
  if (entry.phase === "dispatched") {
    const long = since(entry.phaseAt) >= 20_000 ? " Starting can take up to a minute." : "";
    return { label: "Sent", short: `Sent, starting, ${total}`, more: phrase(long), note: `Sent to ${who}, waiting for it to start, ${total}.${long}${stopping}`, busy: true };
  }
  if (entry.phase === "acknowledged") {
    const long = since(entry.phaseAt) >= 60_000 ? " Long questions can take a few minutes; Stop is always here." : "";
    return { label: "Thinking", short: `Thinking, ${total}`, more: phrase(long), note: `${Who} is thinking, ${total}.${long}${stopping}`, busy: true };
  }
  const words = (entry.text.match(/\S+/g) ?? []).length;
  const quiet = entry.textAt ? since(entry.textAt) : 0;
  const pause = quiet >= 20_000 ? ` No new words for ${elapsedWords(quiet)}; it is still open.` : "";
  const many = `${words.toLocaleString("en-US")} word${words === 1 ? "" : "s"}`;
  return { label: "Writing", short: `Writing, ${many}`, more: phrase(pause), note: `${Who} is writing, ${many}, ${total}.${pause}${stopping}`, busy: true };
}

// The line under the message box, and what the send button says it does.
export function sendWords(view) {
  const send = view?.current?.send;
  if (!send?.available) return null;
  const budget = send.budget ? ` ${send.budget.used} of ${send.budget.limit} requests in 24 hours (this app\u{2019}s own limit).` : "";
  if (send.simulated) {
    return {
      note: `Simulated adapter, not an AI. Replies are made up here, and nothing leaves this PC.${budget} Enter to send, Shift+Enter for a new line`,
      button: "Give this message to the simulated adapter",
      empty: "Nothing has been written here yet. A message you write is given to the simulated adapter, which answers with made-up text. It is not an AI.",
    };
  }
  // The app's own daily limit is mentioned only when it is near (D178).
  const near = send.budget && send.budget.limit - send.budget.used < 20 ? `, ${send.budget.limit - send.budget.used} requests left today (this app\u{2019}s own limit)` : "";
  // A team lead's chat (H4): the message is a goal for the lead.
  if (Array.isArray(send.members) && view.current.conversation?.mode === "orchestra") {
    const lead = (view.current.team ?? []).find((seat) => seat.lead);
    const name = lead?.roleLabel ?? "your lead";
    const others = (view.current.team ?? []).filter((seat) => !seat.lead).map((seat) => seat.roleLabel);
    return {
      note: `Enter to send, @name to ask one AI directly${near}`,
      button: `Give this goal to ${name}, your lead`,
      empty: `What should the team do? ${name} will plan it${others.length > 0 ? `, hand the steps to ${listed(others)}` : ""}, check their work and come back with one result.`,
    };
  }
  if (Array.isArray(send.members)) {
    const ready = send.members.filter((member) => member.canRun).map((member) => member.name);
    return {
      note: `Enter to send, @name to ask one${near}`,
      button: `Send this message to ${listed(ready)}`,
      empty: view.current?.brainstorm?.discuss && ready.length > 1 ? `Say what you have in mind. ${listed(ready)} each answer you first, then they read each other and push back, up to ${view.current.brainstorm.maxRounds} rounds. You decide.` : `Nothing has been written here yet. A message you write is asked of ${listed(ready)} at the same time; none of them sees the others\u{2019} answers to it.`,
    };
  }
  return {
    note: send.chat !== true ? `Messages are sent to ${send.target} (${send.model}).${budget} Enter to send, Shift+Enter for a new line` : `Enter to send${near}`,
    button: `Send this message to ${send.target}`,
    empty: `Nothing has been written here yet. A message you write is sent to ${send.target}.`,
  };
}

// "Claude", "Claude and Gemini", "Claude, ChatGPT and Gemini".
export function listed(names) {
  if (names.length <= 1) return names[0] ?? "nobody";
  return `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
}

// Who a group message is for: the chips pressed, or a name typed with @ at
// its start. Null is everyone who can take it now.
export function addressees(members, chosen, body) {
  const ready = (members ?? []).filter((member) => member.canRun);
  const typed = /^\s*@([A-Za-z][\w.-]{0,30})\b/.exec(body ?? "");
  if (typed) {
    const named = ready.find((member) => member.name.toLowerCase() === typed[1].toLowerCase());
    if (named) return [named.id];
  }
  const picked = ready.filter((member) => chosen?.has(member.id));
  return picked.length === 0 || picked.length === ready.length ? null : picked.map((member) => member.id);
}

// How many letters apart two names are: one put in, left out, changed, or
// swapped with its neighbour counts as one.
function lettersApart(a, b) {
  const rows = Array.from({ length: a.length + 1 }, (_, i) => Array.from({ length: b.length + 1 }, (_, j) => i || j));
  for (let i = 1; i <= a.length; i += 1)
    for (let j = 1; j <= b.length; j += 1) {
      rows[i][j] = Math.min(rows[i - 1][j] + 1, rows[i][j - 1] + 1, rows[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) rows[i][j] = Math.min(rows[i][j], rows[i - 2][j - 2] + 1);
    }
  return rows[a.length][b.length];
}

// Why a message that starts with "@" and an AI's name is not sent to
// everyone instead (D362): that AI cannot answer now, or is not in this chat,
// or the name is nearly one of theirs. Null for any other word after "@",
// such as an address or a line of code. `known` are the app's own AIs.
export function heldFor(members, known, body) {
  const written = /^\s*@([A-Za-z][\w.-]{0,30})\b/.exec(body ?? "")?.[1];
  if (!written) return null;
  const typed = written.toLowerCase();
  const all = members ?? [];
  const member = all.find((one) => one.name.toLowerCase() === typed);
  if (member) return member.canRun ? null : `Not sent: ${member.name} cannot answer now${member.why ? `. ${member.why}` : "."}`;
  const others = (known ?? []).filter((name) => !all.some((one) => one.name.toLowerCase() === name.toLowerCase()));
  const other = others.find((name) => name.toLowerCase() === typed);
  if (other) return `Not sent: ${other} is not in this chat.`;
  const near = [...all.map((one) => one.name), ...others].find((name) => {
    const whole = name.toLowerCase();
    return (typed.length >= 3 && (whole.startsWith(typed) || whole.endsWith(typed))) || lettersApart(typed, whole) <= (whole.length > 6 ? 2 : 1);
  });
  return near ? `Not sent: no AI is called \u{201c}${written}\u{201d}. Did you mean @${near}?` : null;
}

// Tokens as the reply line shows them: 950, 1.2k, 12k.
export function tokenWords(tokens) {
  if (typeof tokens !== "number" || !Number.isFinite(tokens)) return null;
  if (tokens < 1_000) return `${Math.round(tokens)} tokens`;
  return `${tokens < 10_000 ? (tokens / 1_000).toFixed(1) : Math.round(tokens / 1_000)}k tokens`;
}
