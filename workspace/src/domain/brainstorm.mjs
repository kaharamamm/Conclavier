// A brainstorm (H8, D356, D358): the AIs of a chat read each other's answers
// and answer them, by themselves, until neither has anything new or four
// rounds have passed. Then one of them writes down where they stand, and the
// person decides. The words marked "approved" were approved by the owner as
// written (design/h8-brainstorm/, section 6): a change to them is his. The
// form each answer is asked in (STAND_FORM) is approved too (D359).

export const MAX_ROUNDS = 4;

// approved: in the system text of every AI of a brainstorm.
export const BRAINSTORM_TEXT =
  "This is a brainstorm. The person wants the best result, not agreement. Look as hard as you can for what is wrong, missing or risky, in their idea and in the other AIs' answers, and for something better. Start with the problem that matters most. An objection counts only if it could change what the person decides; put small remarks in one line at the end, or leave them out. Say why, and what you would do instead. When an idea is good, say so plainly and do not invent a problem. Change your mind only for a new reason, and say which one. Nothing is decided until the person says so.";

// approved: with every turn from round 2 on.
export const ROUND_TEXT =
  "The app is asking you now, not the person. Read what the others wrote since your last answer, and answer it. Say where you still disagree and why, and what changed your mind, if anything did. Do not repeat yourself and do not praise. If you have nothing new that could change what the person decides, answer only: Nothing new.";

// approved: to the one that writes where they stand.
export const STAND_TEXT =
  "The discussion is over. Write down where it stands, for the person: what all of you hold; each point still open, with what each of you holds and why, in one fair line each; and the questions only the person can answer, at most three, the most important first, each with two or three options. Do not count votes and do not say who won.";

// approved: with the same turn.
export const SIZE_TEXT =
  "When enough is decided to build, say whether one AI can do it from start to end or a team is better, and why in one or two lines. A team is better only where parts can go on at the same time, where it needs what different AIs do best, or where it is too big for one answer. For a team, name the lead and what each one does.";

export const STAND_FORM = (names) =>
  [
    "Answer with only one JSON object in a ```json block, every line short and plain:",
    '```json\n{"agree": ["what all of you hold"], "open": [{"about": "the point, in a few words", "sides": [{"name": "Claude", "holds": "what it holds, and why"}]}], "decide": [{"question": "the question, in a few words", "options": [{"text": "an answer that can be read alone", "by": ["Claude"]}, {"text": "another", "by": []}]}], "size": null}\n```',
    'Leave a list empty when there is nothing for it. Do not ask again what the person already decided. "by" names who is for that option. "size" stays null until enough is decided to build; then it is {"who": "one", "why": "...", "lead": "Claude", "parts": []} for one AI, or {"who": "team", "why": "...", "lead": "Claude", "parts": [{"name": "Claude", "does": "..."}]} for a team.',
    `The AIs the person can use: ${names.join(", ")}.`,
  ].join("\n");

export const standText = (names) => [STAND_TEXT, SIZE_TEXT, STAND_FORM(names)].join("\n\n");

// Whether an answer says only that there is nothing new.
export const isNothingNew = (text) => /^[\s\W_]*nothing\s+new[\s\W_]*$/i.test(String(text ?? "")) && String(text).length <= 60;

// ---- who speaks next -------------------------------------------------------------------
// `seats`: the AIs of the discussion in the order they sit. `turns`: what each
// was asked, oldest first: { seat, round, state: "said"|"passed"|"failed" }.
// The first round is answered side by side; after it one speaks at a time,
// and only one who has not answered the newest words yet. Over when all of
// them had nothing new since then, or the last round is through.
export function nextTurn({ seats, turns, max = MAX_ROUNDS }) {
  const out = new Set(turns.filter((turn) => turn.state === "failed").map((turn) => turn.seat));
  const able = seats.filter((seat) => !out.has(seat));
  if (able.length < 2) return { over: "failed" };
  let last = -1;
  turns.forEach((turn, index) => {
    if (turn.state === "said") last = index;
  });
  const newest = turns[last];
  const since = new Set(turns.slice(last + 1).filter((turn) => turn.state === "passed").map((turn) => turn.seat));
  // The first answers were given side by side: each still has the others' to read.
  const waiting = able.filter((seat) => !since.has(seat) && !(newest && newest.round > 1 && newest.seat === seat));
  if (waiting.length === 0) return { over: "settled" };
  const round = Math.max(2, ...turns.map((turn) => turn.round));
  const asked = new Set(turns.filter((turn) => turn.round === round).map((turn) => turn.seat));
  // In the order they sit, and after the one who spoke last in this round.
  const at = turns.filter((turn) => turn.round === round && round > 1).map((turn) => seats.indexOf(turn.seat)).at(-1) ?? -1;
  const now = waiting.find((seat) => !asked.has(seat) && seats.indexOf(seat) > at);
  if (now) return { seat: now, round };
  if (round >= max) return { over: "limit" };
  return { seat: waiting[0], round: round + 1 };
}

// ---- where they stand ------------------------------------------------------------------
const line = (value, max) => (typeof value === "string" ? value.replace(/\s+/g, " ").trim().slice(0, max) : "");
const list = (value, max) => (Array.isArray(value) ? value.slice(0, max) : []);
const known = (names, value) => {
  const wanted = line(value, 60).toLowerCase();
  return names.find((name) => name.toLowerCase() === wanted) ?? null;
};
// The last JSON object of an answer, in a block or alone. Null where there is none.
export function objectOf(text) {
  const whole = String(text ?? "");
  const blocks = [...whole.matchAll(/```(?:json)?\s*\n([\s\S]*?)```/gi)].map((match) => match[1]).reverse();
  for (const candidate of [...blocks, whole.slice(whole.indexOf("{"), whole.lastIndexOf("}") + 1)]) {
    try {
      const read = JSON.parse(candidate);
      if (read !== null && typeof read === "object" && !Array.isArray(read)) return read;
    } catch {
      // Not this one.
    }
  }
  return null;
}
export function readSize(raw, names) {
  if (raw === null || typeof raw !== "object") return null;
  const who = raw.who === "team" ? "team" : raw.who === "one" ? "one" : null;
  const why = line(raw.why, 500);
  if (!who || why === "") return null;
  const parts = [];
  for (const part of list(raw.parts, 8)) {
    const name = known(names, part?.name);
    const does = line(part?.does, 200);
    if (name && does && !parts.some((one) => one.name === name)) parts.push({ name, does });
  }
  const lead = known(names, raw.lead);
  // A team of one is one AI.
  return { who: who === "team" && new Set([...parts.map((part) => part.name), ...(lead ? [lead] : [])]).size > 1 ? "team" : "one", why, lead: lead ?? parts[0]?.name ?? null, parts };
}
export function readStand(text, names) {
  const raw = objectOf(text);
  if (!raw) return null;
  const agree = list(raw.agree, 8).map((one) => line(one, 400)).filter(Boolean);
  const open = [];
  for (const point of list(raw.open, 6)) {
    const about = line(point?.about, 160);
    const sides = list(point?.sides, 6).map((side) => ({ name: known(names, side?.name), holds: line(side?.holds, 500) })).filter((side) => side.name && side.holds);
    if (about && sides.length > 0) open.push({ about, sides });
  }
  const decide = [];
  for (const one of list(raw.decide, 3)) {
    const question = line(one?.question, 160);
    const options = [];
    for (const option of list(one?.options, 3)) {
      const said = line(typeof option === "string" ? option : option?.text, 200);
      if (said && !options.some((other) => other.text === said)) options.push({ text: said, by: [...new Set(list(option?.by, 6).map((name) => known(names, name)).filter(Boolean))] });
    }
    if (question && options.length >= 2 && !decide.some((other) => other.question === question)) decide.push({ question, options });
  }
  const size = readSize(raw.size, names);
  return agree.length || open.length || decide.length || size ? { agree, open, decide, size } : null;
}
