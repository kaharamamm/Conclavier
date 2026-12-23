// Judges for a Team Lead run (H7, D310, D311).
//
// When the lead says a run in a project's copy is done and the project's
// check passes, the judges the person chose look at the work against what
// the person asked: each a new session, side by side, with tools that only
// read. A judge's answer is read strictly: a finding that does not say where,
// what shows it and which words of what was asked it breaks is dropped and
// counted. Findings that break the goal go back to the lead, which fixes or
// answers each; then a new round with new sessions. After the last round a
// finding that still breaks the goal is the person's to decide.
//
// The two texts an AI reads here (JUDGE_TEXT and LEAD_FINDINGS_TEXT) are the
// ones the owner approved on design/h7-judges, section 4, word for word.
// What goes with them (the person's words, the check, the files, the form of
// the lead's answer) is the app's own data and format.

import { jsonOf, saidLines } from "./plan.mjs";

// The judge, each round, a new session (approved, D311).
export const JUDGE_TEXT = [
  "You are an independent judge of finished work. You did not do it and you will not fix it. Judge it only against what the person asked, quoted below: their goal, when it counts as done, and their own words. Look at the work itself with your tools: the files and changes, the output of the project's check, and the running app where there is one.",
  'Answer "approved" when the work does what was asked. That is a complete answer and often the right one: you are not judged by how much you find, and a finding that is not real costs the person time and money.',
  'Raise a finding only for something you have seen that makes the work fail what was asked: it does not do what the goal says, it breaks, it loses or exposes the person\'s data, or it is wrong where the person said how it must be. Give each finding where it is (a file and line, a test, a screen), what you saw that shows it, and which words of what was asked it breaks. Mark it "breaks the goal", or "small fault" when the goal is still met. Do not raise style, naming, taste, extra features, or anything the goal does not ask for. If you are not sure, check; if you still cannot show it, leave it out.',
  'Answer with JSON only: {"verdict": "approved" or "not approved", "findings": [{"where": "\u{2026}", "seen": "\u{2026}", "breaks": "\u{2026}", "kind": "breaks the goal" or "small fault"}]}',
].join("\n\n");

// The lead, when a judge found something that breaks the goal (approved, D311).
export const LEAD_FINDINGS_TEXT = 'Independent judges looked at the finished work. These findings break the goal. For each one, either plan a step that fixes it, or say why it is not a fault, in "answers": [{"finding": number, "step": number} or {"finding": number, "reason": "\u{2026}"}]. Change nothing they did not raise. When your steps are done, new judges will look at the work again.';

const clip = (text, max) => {
  const value = String(text ?? "").trim();
  return value.length > max ? `${value.slice(0, max - 1)}\u{2026}` : value;
};
const quoted = (text) => String(text).split(/\r?\n/).map((line) => `> ${line}`);

// What a judge is given: the approved text, then what the person asked, the
// project's check on the last change and the files the team changed.
export function judgeRequestText({ goal, doneWhen, asked = null, project, check = null, files = [] }) {
  return [
    JUDGE_TEXT,
    "",
    `The person's goal: ${goal}`,
    `Done when: ${doneWhen}`,
    ...(asked?.words ? ["The person's own words, unchanged (each line begins with \">\"):", ...quoted(asked.words)] : asked?.list?.length ? ["What the person asked to keep to, as the lead listed it from their message:", ...asked.list.map((line) => `- ${line}`)] : []),
    ...saidLines(asked?.said),
    "",
    `The work is in a copy of the project ${project.name}: your folder is its top folder.`,
    ...(check ? [`The project's check on the last change: ${check.state} \u{00b7} ${check.summary}${check.command ? ` (${check.command})` : ""}`, ...(check.output ? [`The end of what it wrote:\n${clip(check.output, 3_000)}`] : [])] : ["This project has no check."]),
    ...(files.length ? [`Files the team changed in this run: ${files.slice(0, 80).map((file) => file.path).join(", ")}${files.length > 80 ? `, and ${files.length - 80} more` : ""}.`] : []),
  ].join("\n");
}

export const KINDS = Object.freeze({ blocks: "breaks the goal", small: "small fault" });
const FIELD_MAX = 1_200;

// A judge's answer, read strictly. Returns { ok: false } when it cannot be
// read at all, else { ok, verdict, findings, dropped }: findings are only
// those with a place, what shows it, the words they break and a kind; every
// other one is dropped and counted. A judge that says "not approved" with no
// finding that holds is read as having found nothing that holds.
export function readVerdict(text) {
  // An escape JSON does not have, such as \` (seen from Gemini, 20 December
  // 2026), is read as the character itself.
  const parsed = jsonOf(text) ?? jsonOf(String(text ?? "").replace(/\\([^"\\/bfnrtu])/g, "$1"));
  if (parsed === null) return { ok: false, why: "it was not the JSON asked for." };
  const verdict = typeof parsed.verdict === "string" ? parsed.verdict.trim().toLowerCase() : "";
  if (verdict !== "approved" && verdict !== "not approved") return { ok: false, why: "Its answer gave no verdict." };
  const raw = Array.isArray(parsed.findings) ? parsed.findings.slice(0, 40) : [];
  const findings = [];
  let dropped = 0;
  for (const entry of raw) {
    const where = clip(entry?.where, FIELD_MAX);
    const seen = clip(entry?.seen, FIELD_MAX * 2);
    const breaks = clip(entry?.breaks, FIELD_MAX);
    const kind = typeof entry?.kind === "string" ? entry.kind.trim().toLowerCase() : "";
    if (where.length < 3 || seen.length < 10 || breaks.length < 3 || (kind !== KINDS.blocks && kind !== KINDS.small)) {
      dropped += 1;
      continue;
    }
    findings.push({ where, seen, breaks, kind: kind === KINDS.blocks ? "blocks" : "small" });
  }
  return { ok: true, verdict, findings: findings.slice(0, 12), dropped: dropped + Math.max(0, findings.length - 12) };
}

// What the lead is given: the approved text, the findings numbered, and the
// form of its answer, with new steps as in its checks.
export function findingsRequestText({ findings, count, team, project, asked = null, goal, doneWhen, picks = false }) {
  return [
    LEAD_FINDINGS_TEXT,
    "",
    `Goal: ${goal}`,
    `Done when: ${doneWhen}`,
    ...(asked?.words ? ["The person\u{2019}s own words when they started this run, unchanged (each line begins with \">\"):", ...quoted(asked.words)] : []),
    ...saidLines(asked?.said),
    "",
    ...findings.flatMap((finding, index) => [`Finding ${index + 1}, by ${finding.by}:`, `Where: ${finding.where}`, `What shows it: ${finding.seen}`, `What it breaks: ${finding.breaks}`, ""]),
    `Your team: ${team.map((member) => member.name).join(", ")}.${project?.check ? ` After each step that changes files, the app runs the project\u{2019}s check (${project.check}).` : ""}`,
    `Plan fix steps in "add" as in your checks; they are numbered from ${count + 1}. Reply with only one JSON object in a \`\`\`json block:`,
    `\`\`\`json\n{"add": [{"to": "${team[0]?.name ?? "Claude"}", "task": "what to fix, complete enough to do it alone", "tools": ["files", "commands"], "after": []}], "answers": [{"finding": 1, "step": ${count + 1}}, {"finding": 2, "reason": "why it is not a fault"}]}\n\`\`\``,
    ...(picks ? ['A step in "add" may name a "model" and an "effort" from that AI\u{2019}s list, as in your plan.'] : []),
  ].join("\n");
}

// The lead's answers to the findings: for each finding, the step that fixes
// it or the reason it is not a fault. A finding it left out has no answer.
export function readAnswers(parsed, findings, steps) {
  const numbers = new Set(steps.map((step) => step.n));
  const answers = new Map();
  for (const entry of Array.isArray(parsed?.answers) ? parsed.answers : []) {
    const n = entry?.finding;
    if (!Number.isInteger(n) || n < 1 || n > findings || answers.has(n)) continue;
    if (Number.isInteger(entry.step) && numbers.has(entry.step)) answers.set(n, { step: entry.step });
    else if (typeof entry.reason === "string" && entry.reason.trim() !== "") answers.set(n, { reason: clip(entry.reason, 1_000) });
  }
  return answers;
}
