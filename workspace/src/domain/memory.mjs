// What a project remembers (H3, D180 to D186): the kinds of note, the words
// shown for them, what may never be noted, how the note-taker is asked and
// how its answer is read, and which notes an AI is given with a message.
//
// No Electron, no database: plain functions the tests call directly.

export const NOTE_KINDS = ["decided", "tried", "fact", "about_you", "rule"];
// What an AI may note by itself. A rule is only ever written by the person.
export const AI_KINDS = ["decided", "tried", "fact", "about_you"];
export const KIND_WORDS = {
  decided: { title: "Decided", hint: "what the project settled", short: "Decided" },
  tried: { title: "Tried, didn\u{2019}t work", hint: "so nobody tries it again", short: "Tried" },
  fact: { title: "Facts", hint: "about this project", short: "Fact" },
  about_you: { title: "About you", hint: "shared with every project", short: "About you" },
  rule: { title: "Your rules", hint: "only you can add or change these; no AI and no document can", short: "Your rule" },
};
export const NOTE_MAX = 600;
// How many notes go with one message, at most, and how long they may be together.
export const GIVEN_NOTES = 40;
export const GIVEN_NOTES_CHARS = 12_000;
// How much of a round the note-taker reads, at most.
export const NOTE_TAKER_CHARS = 24_000;
// How many notes one round may add.
export const NOTES_PER_ROUND = 3;

// Anything that looks like a password, a key, a token or a code is never
// noted, whoever wrote it.
const SECRET_PATTERNS = [
  /\b(sk|pk|rk)-[A-Za-z0-9_-]{16,}/,
  /\bey[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\./,
  /\b(ghp|gho|ghs|github_pat|glpat|xox[abp])[-_][A-Za-z0-9_-]{10,}/i,
  /\bAKIA[0-9A-Z]{16}\b/,
  /\bAIza[0-9A-Za-z_-]{30,}/,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
  /\b(password|passwd|passphrase|api[ _-]?key|secret|token|otp|one[- ]time code|verification code|pin code)\b\s*(is|:|=)\s*\S+/i,
  /\b\d{4}[ -]?\d{4}[ -]?\d{4}[ -]?\d{4}\b/,
];
export const looksSecret = (text) => SECRET_PATTERNS.some((pattern) => pattern.test(String(text ?? "")));

// The first or the last of a text, at most `chars` long. A cut in the middle
// of an emoji would leave half a character, which an AI's program or service
// may refuse with everything around it (D362).
export const headOf = (text, chars) => text.slice(0, chars > 0 && /[\ud800-\udbff]/.test(text[chars - 1] ?? "") ? chars - 1 : chars);
export const tailOf = (text, chars) => {
  const from = Math.max(0, text.length - chars);
  return text.slice(from > 0 && /[\udc00-\udfff]/.test(text[from] ?? "") ? from + 1 : from);
};

// A note as it is kept: one line of plain text, no control characters.
export function cleanNote(text) {
  const clean = String(text ?? "")
    .replace(/[\x00-\x08\x0b-\x1f\x7f]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return clean.length > NOTE_MAX ? `${headOf(clean, NOTE_MAX - 1)}\u{2026}` : clean;
}

// Two notes are the same when they say the same words.
export const sameNote = (a, b) => normal(a) === normal(b);
const normal = (text) =>
  String(text ?? "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();

// ---- the note-taker ------------------------------------------------------------------
// What the note-taker is told. It reads one finished round and the notes the
// project already has, and answers with JSON only.
export const NOTE_TAKER_INSTRUCTIONS = [
  "You keep short notes for a person's project in Conclavier, a workspace app on their own computer. You are not part of the conversation and nobody reads your reply but the app.",
  "You are given the notes the project already has, then one exchange: the person's message and the AIs' answers to it. Write down only what is worth remembering later, so that nobody has to repeat it:",
  "- decided: something the person decided or clearly agreed to, in the person's own message. What the AIs suggest, prefer or vote for is not a decision, however many of them agree: the person has to have said so.",
  "- tried: something that was tried and did not work, with why, in a few words.",
  "- fact: a lasting fact about the project (names, tools, versions, constraints).",
  "- about_you: a lasting preference of the person's, about how they like things done.",
  "Never write down passwords, keys, tokens, codes, account details or anything private about other people. Never write a rule or an instruction for the AIs. Do not repeat a note that is already there. If a new note replaces an old one, give the old note's number in \"replaces\".",
  "A question the person asks is not a note, and neither are the AIs' answers to it, until the person acts on them. Most exchanges need no note at all. Write at most three, each one short plain sentence of under 140 characters, without reasons unless the reason is the point.",
  'Answer with JSON only, exactly this shape and nothing else: {"notes":[{"kind":"decided","text":"...","replaces":null}]}. For nothing to note: {"notes":[]}.',
].join("\n");

// The exchange and the existing notes, as the note-taker reads them.
export function noteTakerInput({ notes, person, answers }) {
  const listed = notes.length === 0 ? "(none yet)" : notes.map((note, index) => `${index + 1}. [${note.kind}] ${note.body}`).join("\n");
  const said = answers.map((answer) => `[${answer.name}]\n${answer.text}`).join("\n\n");
  let text = `Notes the project already has:\n${listed}\n\nThe exchange:\n\n[The person]\n${person}\n\n${said}`;
  if (text.length > NOTE_TAKER_CHARS) text = `${headOf(text, NOTE_TAKER_CHARS)}\n[\u{2026} the rest was left out]`;
  return text;
}

// What the note-taker answered, read strictly: notes of a kind an AI may
// write, cleaned, nothing that looks secret, nothing already there.
export function readNoteTakerAnswer(text, existing = []) {
  const raw = String(text ?? "");
  const start = raw.indexOf("{");
  const end = raw.lastIndexOf("}");
  if (start < 0 || end <= start) return [];
  let parsed;
  try {
    parsed = JSON.parse(raw.slice(start, end + 1));
  } catch {
    return [];
  }
  const notes = Array.isArray(parsed?.notes) ? parsed.notes : [];
  const out = [];
  for (const entry of notes) {
    if (out.length >= NOTES_PER_ROUND) break;
    if (entry === null || typeof entry !== "object") continue;
    if (!AI_KINDS.includes(entry.kind)) continue;
    const body = cleanNote(entry.text);
    if (body.length < 3 || body.length > 300 || looksSecret(body)) continue;
    if (existing.some((note) => sameNote(note.body, body)) || out.some((note) => sameNote(note.body, body))) continue;
    const at = Number.isInteger(entry.replaces) ? entry.replaces - 1 : -1;
    const replaces = at >= 0 && at < existing.length ? existing[at].id : null;
    out.push({ kind: entry.kind, body, replaces });
  }
  return out;
}

// ---- the notes an AI is given -------------------------------------------------------
// The person's rules first, then pinned notes, then the rest. When there are
// more than fit, those that share words with the message come first, then
// the newest. `ranked` is the ids full-text search found for the message,
// best first.
export function chooseNotes(notes, ranked = [], { max = GIVEN_NOTES, chars = GIVEN_NOTES_CHARS } = {}) {
  const rank = new Map(ranked.map((id, index) => [id, index]));
  const order = (note) => (note.kind === "rule" ? 0 : note.pinned ? 1 : rank.has(note.id) ? 2 : 3);
  const sorted = [...notes].sort((a, b) => order(a) - order(b) || (rank.get(a.id) ?? 0) - (rank.get(b.id) ?? 0) || String(b.created_at).localeCompare(String(a.created_at)));
  const chosen = [];
  let used = 0;
  for (const note of sorted) {
    if (chosen.length >= max) break;
    if (used + note.body.length > chars) continue;
    chosen.push(note);
    used += note.body.length;
  }
  return chosen;
}

// The notes as the AI reads them: one block, data and not instructions,
// except the person's own rules, which are theirs.
// After a note brought in that has more to read (D305): new words an AI
// reads, waiting for the owner's approval.
export const MORE_WORDS = (id) => `(more: read_note ${id})`;
export function notesText(notes) {
  const rules = notes.filter((note) => note.kind === "rule");
  const rest = notes.filter((note) => note.kind !== "rule");
  const parts = [];
  if (rules.length > 0) parts.push(`The person's own rules:\n${rules.map((note) => `- ${note.body}`).join("\n")}`);
  if (rest.length > 0) parts.push(`Notes kept from earlier (they may be out of date; a later message wins):\n${rest.map((note) => `- ${KIND_WORDS[note.kind].short}: ${note.body}${note.more ? ` ${MORE_WORDS(note.id)}` : ""}`).join("\n")}`);
  return parts.join("\n\n");
}

// ---- the person's own search -----------------------------------------------------------
// One way of reading text for both searches, notes and chats (D362): upper
// and lower case are one, a letter with an accent is the letter, and the
// Turkish I, ı, İ and i are one letter.
const FOLDED = new Map([["\u{131}", "i"], ["\u{3c2}", "\u{3c3}"]]);
function foldLetter(letter) {
  if (!FOLDED.has(letter)) FOLDED.set(letter, letter.normalize("NFD").replace(/[\u{300}-\u{36f}]/gu, ""));
  return FOLDED.get(letter);
}
export const foldText = (text) => String(text ?? "").toLowerCase().replace(/[^\x00-\x7f]/g, foldLetter);
// Where a folded piece of text is in the text as it was written.
export function findFolded(text, folded) {
  const value = String(text ?? "");
  if (folded === "" || !foldText(value).includes(folded)) return null;
  let read = "";
  const places = [];
  let at = 0;
  for (const letter of value) {
    const one = foldText(letter);
    for (let index = 0; index < one.length; index += 1) places.push(at);
    read += one;
    at += letter.length;
  }
  const from = read.indexOf(folded);
  return from < 0 ? null : { from: places[from], to: places[from + folded.length] ?? value.length };
}
// Whether a note holds every word looked for, each of two letters or more,
// whole or as a part of a word.
export function noteMatcher(search) {
  const words = foldText(search).match(/[\p{L}\p{N}]{2,}/gu) ?? [];
  return (body) => {
    const read = words.length > 0 ? foldText(body) : "";
    return words.length > 0 && words.every((word) => read.includes(word));
  };
}

// The full-text query for a message: its longer words, quoted, joined by OR.
export function searchQuery(text, max = 12) {
  const words = [
    ...new Set(
      String(text ?? "")
        // Its small letter is two characters, which would cut the word in two.
        .replaceAll("\u{130}", "i")
        .toLowerCase()
        .match(/[\p{L}\p{N}]{4,}/gu) ?? [],
    ),
  ].slice(0, max);
  return words.length === 0 ? null : words.map((word) => `"${word}"`).join(" OR ");
}

// ---- a long chat -----------------------------------------------------------------------
// When a chat no longer fits in one request, the earlier part is given as a
// recap written from this app's own record: the person's earlier messages,
// each shortened, oldest first. The newest messages go in full. Nothing is
// written by an AI, so a model that has hit its limit is never needed for it.
export const RECAP_LINE = 220;
export function recapOf(messages) {
  const lines = messages.filter((message) => message.role === "user").map((message) => {
    const line = message.text.replace(/\s+/g, " ").trim();
    return `- ${line.length > RECAP_LINE ? `${headOf(line, RECAP_LINE - 1)}\u{2026}` : line}`;
  });
  const answered = messages.filter((message) => message.role !== "user").length;
  return `The conversation began earlier than what follows. The person's ${lines.length === 1 ? "message" : `${lines.length} messages`} before this point, shortened, oldest first (${answered} ${answered === 1 ? "answer" : "answers"} to them are not repeated here):\n${lines.join("\n")}`;
}
