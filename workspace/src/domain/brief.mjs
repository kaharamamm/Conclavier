// A brief for the lead (H7, D289, D290): the person brainstorms with one AI
// in a direct chat of a project; on their press that AI writes one brief of
// only what they approved and decided. The person reads it whole, may change
// it, and keeps it: it goes into their project as one file, and a Team Lead
// chat can start from it. The words an AI reads here were approved by the
// owner as written (design/h7-brief/, section 3): a change to them is his.

export const BRIEF_PATH = "docs/brief.md";
// A brief is a document, not a book.
export const BRIEF_MAX = 100_000;
// Decided notes given with the brief, at most.
export const DECIDED_MAX = 200;

// What the person's message says in the chat when they press.
export const BRIEF_ASK = Object.freeze({ make: "Write the brief for the lead.", update: "Update the brief for the lead." });

export const BRIEF_INSTRUCTIONS =
  "Write the brief for the team lead who will build this. Put in it only what the person approved or decided, in this chat and in the decided notes below: nothing they turned down, and no idea of yours they did not agree to. Where the chat and a note differ, the later one wins. Use these headings: Goal, Decided, Open, Not in scope. Under Decided, one line for each decision, in the person's own words where you can. Put anything you are not sure they decided under Open. Write it so that someone who never saw this chat can build from it.";
export const BRIEF_UPDATE = "Here is the brief they kept last. Keep every line they did not change their mind about, word for word.";

// What the lead is told where the project has a brief (D290).
export const LEAD_BRIEF_TEXT = `The person's approved brief for this project is ${BRIEF_PATH} in the copy. It is their word: plan from it, give each step what it needs of it, and do not change it. What it lists as open is not decided: ask the person before building on it. Where something in it seems wrong or missing, say so in your report.`;

// ---- the brief of a brainstorm (H8, D356, D358) ----------------------------------------
// approved: to the AI that checks the brief another wrote.
export const BRIEF_CHECK_TEXT =
  "Another AI wrote this brief from the brainstorm. Compare it with the chat and the decided notes. List only what the person decided that is missing or different, and what it calls decided that the person never agreed to. If there is nothing, answer only: Nothing.";
// approved (D359): to the writer, where the other found something.
export const BRIEF_FIX_TEXT = "Another AI compared your brief with the chat and the decided notes, and lists the following. Correct the brief where it is right; where it is not, leave the line as it is. Answer with the whole brief and nothing else.";
export const foundNothing = (text) => /^[\s\W_]*nothing[\s\W_]*$/i.test(String(text ?? ""));
export function briefCheckText({ decided = [], brief }) {
  const notes = decided.slice(0, DECIDED_MAX);
  return [BRIEF_CHECK_TEXT, notes.length > 0 ? `Decided notes of this project (${notes.length}), oldest first:\n${notes.map((note) => `- ${note.body}`).join("\n")}` : "This project has no decided notes yet.", `The brief:\n\n${brief}`].join("\n\n");
}

// approved: to the lead, when the person writes to it and there is a brief.
export const SAID_BRIEF_TEXT =
  "Where the person's message changes something in the brief, give the line as it was and as it now is, and change no other line. Where it opens a question with several good answers that would change much of the work, do not pick one: say that it is worth a brainstorm, and why. The team goes on with what the question does not touch.";
// approved (D359): the form of it, in the lead's JSON.
export const SAID_BRIEF_FORM = 'In the JSON, a changed line of the brief is "brief": [{"was": "the whole line as it is in the brief", "now": "the whole line as it now is"}], and "was" is "" for a line that is new under Decided. A question worth a brainstorm is "brainstorm": "why, in one or two lines for the person". The brief as it is now:';
// approved: to the lead, at each check, for the page the person reads.
export const HERE_TEXT = "At each check, write where the build is, in plain words and at most 12 lines for each part: what is built and checked, what differs from the brief and why, and what is left.";
// approved (D359): the form of it.
export const HERE_FORM = 'Give it in the same JSON object, as "here": {"built": ["..."], "differs": ["..."], "left": ["..."]}.';
const HERE_LINES = 12;
export function readHere(raw) {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return null;
  const lines = (value) => (Array.isArray(value) ? value : []).map((one) => (typeof one === "string" ? one.replace(/\s+/g, " ").trim().slice(0, 300) : "")).filter(Boolean).slice(0, HERE_LINES);
  const here = { built: lines(raw.built), differs: lines(raw.differs), left: lines(raw.left) };
  return here.built.length + here.differs.length + here.left.length > 0 ? here : null;
}
// approved (D359): to the AIs of the brainstorm while a team builds.
export function hereText({ here, open }) {
  const part = (title, lines) => (lines.length ? [`${title}:`, ...lines.map((line) => `- ${line}`)] : []);
  return [`${open ? "A team is building this now" : "A team built this"}, led in another chat; you are not building it. Where the build is, as its lead wrote at its last check:`, ...part("Built and checked", here.built), ...part("Differs from the brief, and why", here.differs), ...part("Left", here.left)].join("\n");
}

// The lines the lead changed for the person, read from its answer.
export function readBriefChange(raw) {
  const line = (value) => (typeof value === "string" ? value.replace(/\s*[\r\n]+\s*/g, " ").trimEnd().slice(0, 2_000) : null);
  return (Array.isArray(raw) ? raw : []).slice(0, 12).map((one) => ({ was: line(one?.was), now: line(one?.now) })).filter((one) => one.was !== null && one.now !== null && (one.was.trim() || one.now.trim()) && one.was !== one.now);
}
// The brief with those lines changed and no other. A line that is not there
// once exactly, as it was given, changes nothing: { text, changed, missed }.
export function changeLines(text, changes) {
  let lines = String(text).replace(/\r\n?/g, "\n").split("\n");
  const bare = (value) => value.trim().replace(/^[-*]\s+/, "");
  const changed = [];
  const missed = [];
  for (const { was, now } of changes) {
    if (bare(was) === "") {
      const head = lines.findIndex((line) => /^#{1,4}\s*decided\s*:?\s*$/i.test(line.trim()));
      if (head < 0) {
        missed.push({ was, now });
        continue;
      }
      let end = lines.findIndex((line, index) => index > head && /^#{1,4}\s/.test(line));
      if (end < 0) end = lines.length;
      while (end > head + 1 && lines[end - 1].trim() === "") end -= 1;
      lines.splice(end, 0, `- ${bare(now)}`);
      changed.push({ was: "", now: bare(now) });
      continue;
    }
    const at = lines.flatMap((line, index) => (bare(line) === bare(was) ? [index] : []));
    if (at.length !== 1) {
      missed.push({ was, now });
      continue;
    }
    const old = lines[at[0]];
    const lead = old.slice(0, old.length - old.trimStart().length) + (/^\s*([-*]\s+)/.exec(old)?.[1] ?? "");
    if (bare(now) === "") lines.splice(at[0], 1);
    else lines[at[0]] = `${lead}${bare(now)}`;
    changed.push({ was: bare(was), now: bare(now) });
  }
  return { text: lines.join("\n"), changed, missed };
}

// The person's first message to the lead, which they can add to before it goes.
export const leadGoalText = (projectName) => `Build ${projectName} from the brief in ${BRIEF_PATH}.`;

// The block the brainstorm AI is given with the person's press: the words
// above, every decided note of the project, oldest first, and for an update
// the brief that was kept last, whole.
export function briefBlock({ decided = [], previous = null }) {
  const notes = decided.slice(0, DECIDED_MAX);
  return [
    BRIEF_INSTRUCTIONS,
    ...(previous !== null ? [BRIEF_UPDATE] : []),
    notes.length > 0 ? `Decided notes of this project (${notes.length}), oldest first:\n${notes.map((note) => `- ${note.body}`).join("\n")}` : "This project has no decided notes yet: write the brief from the chat.",
    ...(previous !== null ? [`The brief they kept last:\n\n${previous}`] : []),
  ].join("\n\n");
}

// The brief as kept: the text the person approved, with one newline at its end
// and Windows' line ends made plain.
// The brief in an AI's answer: what it says to the person before the first
// heading stays in the chat. Only where the headings asked for follow, the
// goal among them, so that nothing of a brief is ever left out.
export function briefIn(answer) {
  const lines = String(answer ?? "").split("\n");
  const heading = /^#{1,4}\s+\S/;
  const first = lines.findIndex((line) => heading.test(line));
  if (first < 1 || !lines.slice(first).some((line) => /^#{1,4}\s+(\d+[.)]\s*)?goal\b/i.test(line))) return String(answer ?? "");
  return lines.slice(first).join("\n");
}
export function cleanBrief(text) {
  if (typeof text !== "string") return null;
  const plain = text.replace(/\r\n?/g, "\n").replace(/\s+$/, "");
  return plain === "" || plain.length > BRIEF_MAX ? null : `${plain}\n`;
}
