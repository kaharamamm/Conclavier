// What the lead is asked, and how its answers are read (H4, D189, D192).
//
// The lead is one AI of the chat, Claude by default. For a goal it is asked
// once for a plan, after each round of steps once to check them, and at the
// end once for its report to the person. A plan and a check are JSON in one
// fenced block; anything else from the lead is read as a plain answer, which
// is how a simple question is answered by the lead alone, with no plan.
//
// A member of the team is given its step and nothing else of the chat: the
// whole goal in one line, its own task, and the results of the steps its
// step comes after, as the lead planned it (R24).

import { SKILL_LIMITS, catalogText, readStepSkills } from "../domain/skills.mjs";
import { HERE_FORM, HERE_TEXT, LEAD_BRIEF_TEXT, SAID_BRIEF_FORM, SAID_BRIEF_TEXT, readBriefChange, readHere } from "../domain/brief.mjs";

export const MAX_STEPS = 8;
// A long run (H7, D280) plans in milestones and may have more steps: a plan
// of up to 24, and up to 16 steps for every half hour it may go, at most 200.
// A run until it is done (D297) has at most 500 steps, as a last net.
export const OPEN_STEPS = 500;
export const stepLimits = (minutes = 30) => (minutes === Infinity ? { plan: 24, total: OPEN_STEPS } : minutes > 30 ? { plan: 24, total: Math.min(200, Math.ceil(minutes / 30) * 16) } : { plan: MAX_STEPS, total: MAX_STEPS * 2 });
// How long a run may go, in words.
export const lengthWords = (minutes) => (minutes % 60 === 0 ? `${minutes / 60} hour${minutes === 60 ? "" : "s"}` : `${minutes} minutes`);
// A time of day, as the lead is told it.
const clockOf = (ms) => {
  const at = new Date(ms);
  return `${String(at.getHours()).padStart(2, "0")}:${String(at.getMinutes()).padStart(2, "0")}`;
};
const backWords = (back) => (back ? `back at ${clockOf(back)}` : "back at a time not known");
// A day and a time, as the lead is told when a week starts again (D297).
const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const dayOf = (ms) => `${DAYS[new Date(ms).getDay()]} ${clockOf(ms)}`;
// Members at their plan limit, before the lead plans and checks (D279), and
// members down to the share of their week the person keeps (D297).
function limitedText(limited) {
  const atLimit = (limited ?? []).filter((member) => !member.kept);
  const kept = (limited ?? []).filter((member) => member.kept);
  return [
    ...(atLimit.length ? [`Members at their plan limit now: ${atLimit.map((member) => `${member.name}, ${backWords(member.back)}`).join("; ")}. Do not give them a step before then.`] : []),
    ...(kept.length ? [`Members keeping the rest of their week for the person: ${kept.map((member) => `${member.name}, until ${dayOf(member.back)}`).join("; ")}. Do not give them a step before then.`] : []),
  ];
}
// The sentence a run until it is done gives the lead instead of its length (D297).
export const OPEN_TEXT = 'This run has no set end: it goes on until the goal is done or the person stops it. Plan it in milestones: name each one in "milestones", and give each step the number of the milestone it belongs to. Make each milestone something that can be finished in a few hours: when no milestone is finished in 6 hours of work, the run stops and the person is asked.';
// Two of the four sentences the owner approved on 22 December 2026 (D364): what
// the lead is told when its answer could not be read, and when a step's work is
// in no commit of the copy.
export const UNREAD_TEXT = "Your last answer could not be read by the app. Answer again in the form asked for below.";
export const notSavedText = (n, why) => `What step ${n} did is not saved in the copy: ${String(why).replace(/[.\s]+$/, "")}. Nothing can be brought in until it is.`;
// A step's note without that sentence, once its work is saved.
export const withoutNotSaved = (note) => String(note ?? "").replace(/\s*What step \d+ did is not saved in the copy: [\s\S]*? Nothing can be brought in until it is\./g, "").trim() || null;
// What the lead is told once, when the person lets it go on after that stop (D297).
export const PROGRESS_TOLD = "The run stopped because no milestone was finished in 6 hours of work, and the person let it go on. Look at what holds the current milestone up, and change the plan if the next steps would not finish it.";
// What the lead is told once: after a restart, or as a new lead (D280).
const toldText = (told) => (told?.length ? [...told, ""] : []);
const TOOL_NAMES = ["web", "files", "commands"];
// A step's result goes to the lead and to the steps that need it whole. At
// 6,000 characters two audits lost half of what they found, and nobody was
// told (benchmark, 21 December 2026, D352). The most of one result, and of
// all the results in one request (a request may carry 400,000 characters).
const RESULT_CHARS = 60_000;
const RESULTS_CHARS = 200_000;
const roomFor = (count) => Math.min(RESULT_CHARS, Math.floor(RESULTS_CHARS / Math.max(1, count)));

// The goal and "Done when" go to every check, the report and the judges: as
// long as a step's task may be, so that no part of what "done" means is lost
// (D375; they were cut at 300 characters, and seven of 48 plans were longer).
const GOAL_MAX = 4_000;
const clip = (text, max) => {
  const value = String(text ?? "").trim();
  return value.length > max ? `${value.slice(0, max - 1)}\u{2026}` : value;
};
// How the person set the project (H7, projects/rules.mjs). A project given
// without its rules is told of as the strictest: nothing comes in by itself.
const internetOf = (project) => project?.rules?.internet === true;
const leadBrings = (project) => project?.rules?.bring === "lead" && Boolean(project.check);
const protectedText = (project) => (project?.rules?.protected?.length ? ` (${project.rules.protected.join(", ")})` : "");
const toolWords = (tools, project = null) => {
  const words = [tools.web && "search the web and read pages", tools.files && (project ? "read and change the project\u{2019}s files, in its copy" : "read and write files in the run\u{2019}s folder"), tools.commands && (project ? `run commands in a sandbox (that copy only, ${internetOf(project) ? "with the internet" : "no network"})` : "run commands in its sandbox (that folder only, no network)")].filter(Boolean);
  return words.length === 0 ? "no tools" : words.join("; ");
};

// The team as the lead is told about it: name, and what each may use; and,
// where the person lets the lead choose (D294), the models each AI lists,
// with the efforts each model takes.
const modelWords = (member) =>
  member.models
    .map((entry) => `${entry.model}${entry.efforts?.length ? ` [${entry.efforts.join(", ")}]` : ""}${entry.model === member.model ? " (this chat\u{2019}s)" : ""}`)
    .join("; ");
// The lead's own AI is listed too: it may give itself a step, on another of its models (D352).
export const picksModels = (team) => team.some((member) => member.models?.length > 0);
export function teamText(team, project = null) {
  return team
    .map((member) => `- ${member.name}${member.lead ? " (you, the lead)" : ""}: ${toolWords(member.tools, project)}${member.models?.length ? `\n  Models, with their efforts: ${modelWords(member)}` : ""}`)
    .join("\n");
}

// ChatGPT reads files only with its shell: told a step should run no
// commands, it read nothing (live run of 20 December 2026, D317). Told to the
// lead in its plan and every check, where ChatGPT is on the team and may read. A lead’s own steps
// read the same way, so it is told of itself too (D352).
// Approved by the owner ("yes add it and try it live if its going to fix it").
export const shellReaders = (team) => team.filter((member) => member.adapterId === "codex-chat" && member.tools?.files && member.tools?.commands).map((member) => member.name);
export const shellReadText = (team) =>
  shellReaders(team).map((name) => `${name} reads files only by running commands in its shell. For a step of ${name}\u{2019}s that should only look, give it "files" and "commands" and write \u{201c}change no files\u{201d}, never \u{201c}run no commands\u{201d}.`);

// How big a team a goal needs, and who checks the finished work (D352). The
// benchmark of 21 December 2026: told neither, both leads split a job one AI
// did in three minutes into five to eight steps that each read everything
// again, most of them reviews, before the judges had looked at all.
export const TEAM_SIZE_TEXT =
  "Use as few steps as the goal needs. Each step starts with nothing but its task and reads everything again, so a job that one AI can do from start to end is one step: it reads, makes, tests and corrects its own work, and says so in its result. Add a step only for a part that can go on at the same time as another, that needs what another AI does better, or that is too big for one answer (hours of work).";
export const checkedByText = (judges, checked = false) =>
  judges.length > 0
    ? `When you say the goal is done, independent judges (${judges.join(", ")}) look at the finished work against the goal, each in a new session, and you are given what they find. So plan no step whose only purpose is to review, audit or verify the team\u{2019}s work${checked ? ", and add none at your checks" : ""}: that is theirs.`
    : `Nobody looks at the finished work after you${checked ? "" : ", so for work that matters plan one review by another AI at the end, and no more than one"}.`;

// What the lead is told of choosing a step's model and effort (D294).
export const PICK_TEXT =
  '"model" and "effort" are optional: a model from that AI\u{2019}s list and an effort that model takes. Without them the step uses that AI\u{2019}s model in this chat. Match them to the step: a strong model and a high effort for hard or critical work, a small model and a low effort for a simple step. A bigger model or a higher effort uses more of the person\u{2019}s plan.';

// A run in Conclavier's own project (design/h7-self-upgrade, section 4,
// approved by the owner, D301): told to the lead and to every step.
export const UPGRADE_RUN_TEXT = "This is Conclavier's own code. Your work is tried by the person on a copy of their data, then brought in only on their approval. The files on the protected list keep the person's safety rules (what asks them, keys, spending, what starts programs): change one only where the goal needs it, and say why in your report.";

// A run in the person's project Your tools (design/h7-lead-makes, section 4,
// approved by the owner, D326): told to the lead and to every step.
export const TOOLS_RUN_TEXT = "This run makes a program of tools for the person. Write it in tools/<name>/server.mjs of this copy, from the app's skeleton tools/skeleton.mjs: plain Node, no packages, each tool with a name, one sentence of what it does, its inputs, and whether it only reads. Add tools/<name>/test.mjs, which calls every tool; the project's check runs it. Do not reach the network or files outside what a tool is given. The person reads the code and decides whether to add it.";

// The lead's suggestion of a program of tools (D326), with its report.
export const SUGGEST_TOOL_TEXT = 'When this run did the same task by hand several times and a program of tools would do it in one call for every AI, you may suggest one: "suggest_tool": {"name": "short-name", "does": "what its tools do, in one sentence", "why": "what this run showed"}. The person decides whether it is made.';

// A run in a linked project (H5): what the lead is told of the copy and the check.
export function projectText(project) {
  if (!project) return [];
  return [
    `This chat's project is ${project.name}. The team works in a copy of its folder, made for this run: each step's folder is the copy's top folder. ${
      leadBrings(project)
        ? `When you are done and the project's check passed on the last change, the app brings the work into the person's own folder as one commit, which the person can undo. Work whose check did not pass, and a change to a protected file${protectedText(project)}, waits for the person, who sees every change and brings it in, or not.`
        : "Nothing the team changes reaches the person's own folder by itself; at the end the person sees every change and brings it in, or not."
    }`,
    "Steps that change files run one at a time, in the order you give them. A step that only looks (it reads, searches or runs tests and probes) gets \"looks\": true: the app then lets it change no file, and such steps run at the same time, each by another AI. Give a file change to the AI whose tools fit it.",
    project.check
      ? `After each step that changed files, the app runs the project's check (${project.check}${project.checkDir ? `, in ${project.checkDir}` : ""}) in a sandbox and tells you the result. The goal is done only when the check passes. A step with commands may run the project's tests as it works; the app runs the check after it in any case.`
      : "This project has no check set, so judge the changes by reading them.",
    ...(project.app ? [leadAppText(project.app)] : []),
    ...(project.self ? [UPGRADE_RUN_TEXT] : []),
    ...(project.tools ? [TOOLS_RUN_TEXT] : []),
    // The person's approved brief, where the run's copy has it (H7, D290).
    ...(project.brief ? [LEAD_BRIEF_TEXT] : []),
  ];
}

// The running app (D285): what the lead is told so that it plans with the
// steps' app tools. Its wording was approved by the owner (D288).
const APP_WORD = { web: "web app", electron: "Electron app", unity: "Unity game" };
export const leadAppText = (kind) =>
  `This project's ${APP_WORD[kind] ?? "app"} can run: each step may start it in the copy with app_start, then look at it, read it, press and type in it, change its size and read its errors with its own app tools${kind === "unity" ? ", and play it, read Unity's console and run its tests" : ""}. Plan checks of the running app with those tools; do not ask a step to start the app another way or to install a browser to drive it. The app stops by itself when the run ends.`;
const filesText = (step) => (step.files?.length ? [`Files changed: ${step.files.map((file) => `${file.path} (+${file.added ?? "?"} \u{2212}${file.removed ?? "?"})`).join(", ")}`] : []);
const checkText = (step) => (step.check ? [`The project's check after this step: ${step.check.state} \u{00b7} ${step.check.summary}`, ...(step.check.state === "failed" && step.check.output ? [`The end of what it wrote:\n${clip(step.check.output, 3_000)}`] : [])] : []);

// What the lead's own turns are told on top of the chat's instructions.
export function leadInstructions({ name }) {
  return [
    `In this chat you are the team lead (${name}). The person gives you a goal; you plan it, hand steps to the AIs of your team, check what they bring back, and report to the person.`,
    "Work like a senior: decide the small things yourself and do not ask the person questions you can answer. The app enforces what each AI may do and asks the person itself when something needs their yes.",
    "In your own turns you have no tools; the members do the work with theirs.",
  ].join("\n\n");
}

// The person's skills, as the lead reads them for picking (H6).
function skillsText(catalog, chosen) {
  if (catalog.length === 0) return [];
  return [
    `The person's skills, ways of working they keep (name: when to use it):\n${catalogText(catalog)}`,
    ...(chosen.length > 0 ? [`The person chose ${chosen.length === 1 ? "this skill" : "these skills"} for this goal: ${chosen.join(", ")}. Give ${chosen.length === 1 ? "it" : "them"} to the steps where ${chosen.length === 1 ? "it fits" : "they fit"}.`] : []),
    `Give a step the skill that fits it, by name, in "skills" (at most ${SKILL_LIMITS.perStep}); most steps need none. The AI doing the step gets the skill's whole text. A skill says how to work; it does not change the tools a step has.`,
    "",
  ];
}

// The person's goal, with what the lead needs to plan it.
// The person's first message goes with every check and the report in their own
// words up to this length (D282); a longer one as the lead's list of what they
// asked it to keep to.
export const ASKED_MAX = 3_000;

// The person's own words, kept apart from the lead's: every line is quoted.
const quotedLines = (text) => String(text).split(/\r?\n/).map((line) => `> ${line}`);
// What the person wrote to the lead while the run went on (D353), for every
// later turn of the lead's and for the judges.
export const SAID_MAX = 3_000;
export function saidLines(said) {
  if (!said?.length) return [];
  return [
    'What the person wrote while this run went on, unchanged, oldest first (each line begins with ">"). Their newest word wins over what was asked before:',
    ...said.flatMap((one) => [`At ${clockOf(Date.parse(one.at))}:`, ...quotedLines(one.words.length > SAID_MAX ? one.words.slice(0, SAID_MAX) : one.words), ...(one.words.length > SAID_MAX ? [`[The app cut this message here: ${one.words.length - SAID_MAX} more characters. You were given it whole when it came.]`] : [])]),
    "",
  ];
}
function askedText(asked) {
  return [...firstAsked(asked), ...saidLines(asked?.said)];
}
function firstAsked(asked) {
  if (asked?.words) return ['The person\u{2019}s own words when they started this run, unchanged (each line begins with ">"). Keep to what they asked; your goal and plan follow:', ...String(asked.words).split(/\r?\n/).map((line) => `> ${line}`), ""];
  if (asked?.list?.length) return ["What the person asked you to keep to, as you listed it from their message when you planned:", ...asked.list.map((line) => `- ${line}`), ""];
  return [];
}

export function planRequestText({ goal, team, recent = [], project = null, catalog = [], chosen = [], minutes = 30, limited = [], told = [], judges = null }) {
  const long = minutes > 30;
  const picks = picksModels(team);
  const most = stepLimits(minutes).plan;
  return [
    ...toldText(told),
    ...(recent.length > 0 ? ["What was said in this chat before, for background:", ...recent.map((entry) => `${entry.from}: ${clip(entry.text, 1_500)}`), ""] : []),
    `The person's goal:\n${goal}`,
    "",
    `Your team:\n${teamText(team, project)}`,
    ...shellReadText(team),
    "",
    ...(project ? [...projectText(project), ""] : []),
    ...skillsText(catalog, chosen),
    ...(minutes === Infinity ? [OPEN_TEXT] : long ? [`This run may go on for up to ${lengthWords(minutes)}. Plan it in milestones: name each one in "milestones", and give each step the number of the milestone it belongs to.`] : []),
    ...(String(goal).length > ASKED_MAX ? ['The person\u{2019}s message is long. In "person_said", list what they asked you to keep to (instructions, limits, preferences), at most 12 short lines; it is given back to you at every check.'] : []),
    ...limitedText(limited),
    ...(long || limited.length ? [""] : []),
    "If this is a question or a small task you can answer well yourself, just answer it in plain text, with no JSON, and nothing more happens.",
    `Otherwise reply with only a plan, as one JSON object in a \`\`\`json block, like this:`,
    planExample(catalog.length > 0, long, picks, project !== null),
    TEAM_SIZE_TEXT,
    ...(judges ? [checkedByText(judges)] : []),
    `Rules: at most ${most} steps. "to" is a name from your team (you may give a step to yourself). "tools" lists what the step needs from web, files and commands, and only what that AI may use. "after" lists the numbers of earlier steps whose results this step needs; those results are given to it. Steps with nothing in "after" run at the same time. Give each step to the AI best suited to it.`,
    ...(picks ? [PICK_TEXT] : []),
  ].join("\n");
}

// The plan's example, with skills where the person has some, and milestones in a long run.
function planExample(withSkills, long, picks = false, copy = false) {
  const skills = (names) => (withSkills ? `, "skills": [${names}]` : "");
  const milestone = (n) => (long ? `, "milestone": ${n}` : "");
  const pick = picks ? ', "model": "...", "effort": "..."' : "";
  return `\`\`\`json\n{"goal": "the goal in one line", "done_when": "how you will know it is done", ${long ? '"milestones": ["the first part", "the second part"], ' : ""}"steps": [{"to": "Gemini", "task": "what to do, complete enough to do it alone", ${copy ? '"looks": true, "tools": ["files", "commands"]' : '"tools": ["web"]'}${skills("")}, "after": []${milestone(1)}}, {"to": "ChatGPT"${pick}, "task": "...", "tools": ["files"]${skills('"a-skill-name"')}, "after": [1]${milestone(2)}}]}\n\`\`\``;
}

// A step's result as the lead and later steps are given it.
// One that is cut says so, and how much is missing.
function resultText(step, room) {
  if (step.result === null) return `(no result: ${step.state})`;
  const text = String(step.result).trim();
  return text.length <= room ? text : `${text.slice(0, room)}\n[The app cut this result here: ${text.length - room} more characters were not given to you.]`;
}
// A step's state as the lead reads it: a limit, or a cut-off, says so (D279).
const stateOf = (step) => (step.cutOff ? "cut off when the app closed; whether it finished is not known" : step.limit ? `${step.to} reached its plan limit, ${backWords(step.limit.back)}${step.limit.waits ? "; it waits for it" : ""}` : step.state);
const onWords = (step) => (step.model || step.effort ? ` on ${[step.model, step.effort && `${step.effort} effort`].filter(Boolean).join(", ")}` : "");
const stepLine = (step) => `Step ${step.n}, ${step.to}${onWords(step)} (${stateOf(step)})${step.milestone ? `, milestone ${step.milestone}` : ""}: ${step.task}`;
const fullStep = (step, noteWord, room) => [stepLine(step), ...(step.state === "done" || step.result !== null ? [`Result:\n${resultText(step, room)}`] : []), ...filesText(step), ...checkText(step), ...(step.note ? [`${noteWord}: ${step.note}`] : []), ""];

// A long run's steps, as the lead reads them (D280): once more than six
// steps have ended, what happened before the last three is a recap the app
// writes from its records, and the last three follow in full.
const RECAP_AFTER = 6;
export function stepsText({ steps, milestones = [], notes = [], noteWord = "Your earlier note" }) {
  const ended = steps.filter((step) => step.state !== "planned" && step.state !== "running");
  if (ended.length <= RECAP_AFTER) return steps.flatMap((step) => fullStep(step, noteWord, roomFor(ended.length)));
  const recent = new Set(ended.slice(-3).map((step) => step.n));
  const older = ended.filter((step) => !recent.has(step.n));
  const files = [...new Set(older.flatMap((step) => (step.files ?? []).map((file) => file.path)))];
  const lastCheck = [...steps].reverse().find((step) => step.check)?.check ?? null;
  const line = (step) => `- Step ${step.n}, ${step.to}, ${stateOf(step)}: ${clip(step.task.split("\n")[0], 160)}${step.files?.length ? ` Files: ${step.files.map((file) => file.path).slice(0, 8).join(", ")}${step.files.length > 8 ? ", and more" : ""}.` : ""}${step.note ? ` Your note: ${clip(step.note, 200)}` : ""}`;
  const groups = milestones.length > 0 ? milestones.map((milestone, index) => ({ title: `Milestone ${index + 1}, ${milestone.name}${milestone.doneAt ? " (done)" : ""}:`, steps: older.filter((step) => step.milestone === index + 1) })) : [];
  const loose = older.filter((step) => !milestones.length || !step.milestone || step.milestone > milestones.length);
  return [
    "What happened so far in this run, written by the app from its records:",
    ...groups.flatMap((group) => (group.steps.length ? [group.title, ...group.steps.map(line)] : [])),
    ...(loose.length ? [milestones.length ? "Other steps:" : "Steps:", ...loose.map(line)] : []),
    ...(notes.length ? ["Your notes to the person:", ...notes.slice(-6).map((note) => `- ${clockOf(Date.parse(note.at))}: ${clip(note.body, 400)}`)] : []),
    ...(files.length ? [`Files changed in those steps: ${files.slice(0, 40).join(", ")}${files.length > 40 ? `, and ${files.length - 40} more` : ""}.`] : []),
    ...(lastCheck ? [`The last check: ${lastCheck.state} \u{00b7} ${lastCheck.summary}`] : []),
    "The last three steps follow in full.",
    "",
    ...steps.filter((step) => recent.has(step.n) || !ended.includes(step)).flatMap((step) => (recent.has(step.n) ? fullStep(step, noteWord, roomFor(recent.size)) : [stepLine(step), ""])),
  ];
}

// After a round: everything the lead needs to check it.
export function checkRequestText({ goal, doneWhen, steps, round, left, project = null, catalog = [], minutes = 30, milestones = [], notes = [], limited = [], keptApart = false, told = [], asked = null, picks = false, team = [], judges = null, here = false }) {
  const long = minutes > 30;
  return [
    ...toldText(told),
    ...askedText(asked),
    `Goal: ${goal}`,
    `Done when: ${doneWhen}`,
    ...(milestones.length ? [`Milestones: ${milestones.map((milestone, index) => `${index + 1}. ${milestone.name}${milestone.doneAt ? " (done)" : ""}`).join("; ")}.`] : []),
    `This is your check after round ${round}. ${left}`,
    "",
    ...stepsText({ steps, milestones, notes }),
    ...(project?.check ? ["When the project's check failed, ask for a fix (a step again, or a new step) unless nothing more can be done.", ""] : []),
    "Check each step that has a result: is it right and enough? Correct small things yourself in a note. Ask for a step again only when it is clearly wrong or missing, with what to do differently.",
    ...(judges?.length ? [checkedByText(judges, true)] : []),
    ...(long ? ['Write a note for the person in "note": two or three short lines on what is done, what comes next, and any risk. They read it while the run goes on; do not wait for an answer. When a member reached its limit in a step, that step is marked so, with what it left in the copy: give the rest to another member with "add", unless the app says this project lets no other AI stand in.'] : []),
    ...(keptApart ? ["This project lets no other AI stand in: a step whose AI reached its limit waits for it."] : []),
    ...limitedText(limited),
    "Reply with only one JSON object in a ```json block:",
    long
      ? '```json\n{"accept": [1, 2], "redo": [{"step": 3, "task": "what to do differently", "why": "what was wrong"}], "add": [{"to": "Claude", "task": "...", "tools": ["files", "commands"], "after": [1], "milestone": 2}], "notes": [{"step": 2, "note": "corrected: the release is 1.1, not 1.0"}], "note": "Done: ... Now: ... Risk: none so far.", "done": false}\n```'
      : '```json\n{"accept": [1, 2], "redo": [{"step": 3, "task": "what to do differently", "why": "what was wrong"}], "add": [{"to": "Claude", "task": "...", "tools": ["files", "commands"], "after": [1]}], "notes": [{"step": 2, "note": "corrected: the release is 1.1, not 1.0"}], "done": false}\n```',
    // The page the person reads while the team builds (H8, D358).
    ...(here ? [`${HERE_TEXT} ${HERE_FORM}`] : []),
    'Set "done" to true when the goal is reached, or when nothing more can be done; the person then gets your report. Leave "redo" and "add" empty unless they are needed.',
    ...(catalog.length > 0 ? [`New steps may have "skills" too, from the person's skills: ${catalog.map((skill) => skill.name).join(", ")}.`] : []),
    ...(picks ? ['A step in "redo" or "add" may name a "model" and an "effort" from that AI\u{2019}s list, as in your plan; a step asked again keeps its model unless you name another.'] : []),
    ...shellReadText(team),
    `At any of your checks, when this run showed that one of the person's skills misses something or that a new skill would save the person explaining the same thing again, you may add one suggestion; it is kept as the person's settings say, and the person can undo it. To add lines to a skill: "suggest_skill": {"skill": "its-name", "add": "the lines to add", "why": "what this run showed"}. For a new skill: "suggest_skill": {"name": "a-new-name", "when": "when to use it, in one line", "text": "the whole way of working", "why": "what this run showed"}. Nothing about tools, permissions, keys or money. Most runs need no suggestion; then leave it out.`,
    ...(project?.tools ? [] : [SUGGEST_TOOL_TEXT]),
  ].join("\n");
}

// The person wrote to the lead while the run goes on (D353): the lead reads it
// at once, answers in plain words, and changes the plan only where the message
// changes the work.
export function saidRequestText({ goal, doneWhen, steps, words, chosen = [], asked = null, project = null, team = [], catalog = [], milestones = [], notes = [], picks = false, paused = false, brief = null }) {
  const count = steps.length;
  return [
    ...askedText(asked),
    'The person wrote to you while the run goes on. Their message, unchanged (each line begins with ">"):',
    ...words.flatMap((one) => [...quotedLines(one), ""]),
    ...(chosen.length ? [`The person chose ${chosen.length === 1 ? "this skill" : "these skills"} for it: ${chosen.join(", ")}.`, ""] : []),
    "Read it and answer it now. Their newest word wins over the goal, the plan and any brief.",
    "",
    `Goal: ${goal}`,
    `Done when: ${doneWhen}`,
    ...(milestones.length ? [`Milestones: ${milestones.map((milestone, index) => `${index + 1}. ${milestone.name}${milestone.doneAt ? " (done)" : ""}`).join("; ")}.`] : []),
    `Your team:\n${teamText(team, project)}`,
    "",
    ...(count ? stepsText({ steps, milestones, notes }) : ["No steps are planned yet.", ""]),
    `Steps marked "running" are being worked on now, and go on while you answer; "planned" ones have not started.${paused ? " The person paused the run: nothing new starts until they let it go on." : ""}`,
    "First write your answer to the person, in plain words and short. If they only asked something, that is all. Where their message changes the work, end with one JSON object in a ```json block, holding only the parts you need:",
    `\`\`\`json\n{"goal": "the goal as it now is, in one line", "done_when": "how you will know it is done", "change": [{"step": 4, "task": "the whole task as it now should be"}], "stop": [2], "drop": [5], "redo": [{"step": 1, "task": "what to do differently", "why": "what the person changed"}], "add": [{"to": "${team[0]?.name ?? "Claude"}", "task": "...", "tools": ["files", "commands"], "after": []}]}\n\`\`\``,
    ...(brief !== null ? [SAID_BRIEF_TEXT, SAID_BRIEF_FORM, ...quotedLines(brief)] : []),
    `"change" rewrites a step that has not started, and "drop" takes one out. "stop" ends a running step now: use it only when what it is doing would be wrong or wasted, and add a step that puts right what it already changed. "redo" asks a step that has ended again. "add" makes new steps, numbered from ${count + 1}. Tell the person in your answer what you changed; do not say that something is done which still has to be made.`,
    ...(catalog.length > 0 ? [`New steps may have "skills" too, from the person's skills: ${catalog.map((skill) => skill.name).join(", ")}.`] : []),
    ...(picks ? ['A step in "redo" or "add" may name a "model" and an "effort" from that AI\u{2019}s list, as in your plan.'] : []),
    ...shellReadText(team),
  ].join("\n");
}

// What a block that changes the plan may hold.
const SAID_KEYS = ["goal", "done_when", "change", "stop", "drop", "redo", "add", "brief", "brainstorm", "accept", "notes", "done"];
const SAID_WORDS = new RegExp(`"(?:${SAID_KEYS.join("|")})"\\s*:`);
// The lead's answer to it: the words for the person, and the changes. A
// change block that cannot be read changes nothing, and says so.
export function readSaid(text, steps, team, catalog = [], project = null, minutes = 30, milestones = 0) {
  const whole = String(text ?? "").trim();
  // A block that is no change of the plan is an example for the person, and
  // stays in the words (D362).
  const block = jsonBlocks(whole).filter((one) => (one.value ? Object.keys(one.value).length === 0 || SAID_KEYS.some((key) => Object.hasOwn(one.value, key)) : SAID_WORDS.test(one.text))).at(-1) ?? null;
  if (!block) return { words: whole, bad: false, any: false };
  const parsed = block.value;
  if (parsed === null) return { words: whole.slice(0, block.start).trim(), bad: true, any: false };
  if (block.end < whole.length) return { words: whole, bad: true, any: false };
  const words = whole.slice(0, block.start).trim();
  const check = readCheck(whole.slice(block.start), steps.length, team, catalog, project, minutes, milestones);
  const is = (n, state) => steps.some((step) => step.n === n && step.state === state);
  const ofState = (list, state) => [...new Set((Array.isArray(list) ? list : []).filter((n) => is(n, state)))];
  const change = (Array.isArray(parsed.change) ? parsed.change : []).filter((one) => is(one?.step, "planned") && typeof one.task === "string" && one.task.trim() !== "").map((one) => ({ n: one.step, task: clip(one.task, 4_000) }));
  const drop = ofState(parsed.drop, "planned").filter((n) => !change.some((one) => one.n === n));
  const redo = check.redo.filter((one) => !is(one.n, "planned") && !is(one.n, "running"));
  const read = { words, bad: false, goal: clip(parsed.goal, GOAL_MAX) || null, doneWhen: clip(parsed.done_when, GOAL_MAX) || null, change, stop: ofState(parsed.stop, "running"), drop, redo, add: check.add };
  // A line of the brief, and a question worth talking through first (H8, D358).
  read.brief = readBriefChange(parsed.brief);
  read.worth = clip(parsed.brainstorm, 600) || null;
  return { ...read, any: Boolean(read.goal || read.doneWhen || change.length || read.stop.length || drop.length || redo.length || check.add.length) };
}

// The end: the lead writes to the person.
export function reportRequestText({ goal, doneWhen, steps, ending, project = null, milestones = [], notes = [], told = [], asked = null }) {
  return [
    ...toldText(told),
    ...askedText(asked),
    `Goal: ${goal}`,
    `Done when: ${doneWhen}`,
    ending ? `The run ended early: ${ending}` : "The run is finished.",
    "",
    ...stepsText({ steps, milestones, notes, noteWord: "Your note" }),
    ...(project ? [`The changes are in a copy of ${project.name}. ${leadBrings(project) && !ending ? "If the check passed on the last change and no protected file changed, the app brings them into the person's folder after your report and says so itself; otherwise they wait for the person. Do not say that they were brought in." : "The person sees each changed file under your report and decides whether to bring them in."} Say whether the project's check passed at the end.`] : []),
    "Now write your report to the person: the answer or the result first, in plain words, then anything that is still open or uncertain. Name the files that were made in the run's folder, if any. Do not describe the steps one by one; the app shows them. No JSON.",
  ].join("\n");
}

// One step, as the AI that does it is given it.
// The files the team changed in a copy so far (D321): the AIs there have no
// git. Waits for the owner's approval with the rest of D321's wording.
export const changedText = (files) => (files.length ? [`Files the team changed in this run so far: ${files.slice(0, 80).map((file) => file.path).join(", ")}${files.length > 80 ? `, and ${files.length - 80} more` : ""}.`] : []);
export function stepRequestText({ goal, lead, step, total, inputs, project = null, changed = [] }) {
  return [
    `You are doing one step of a task for the person. ${lead} leads the team and checks your work.`,
    ...(project ? [`You work in a copy of the project ${project.name}: its files are in your folder. ${step.looks ? "Your step only looks: the app refuses a change of any file, in your own tools and in commands, so write no probe into a file; give a script to its program on the command line or through its input." : "Change only what your step needs."}${project.check && !step.looks ? ` After your step the app runs the project\u{2019}s check (${project.check}) and gives the result to your lead; where you can run commands, run what you need of it as you work.` : ""} The project\u{2019}s own notes for AI helpers (AGENTS.md, CLAUDE.md and the like), if it has them, are among its files: follow them where they fit your step.${project.self ? ` ${UPGRADE_RUN_TEXT}` : ""}`] : []),
    ...(project?.tools ? [TOOLS_RUN_TEXT] : []),
    `The whole task: ${clip(goal, 1_000)}`,
    `Your step (${step.n} of ${total}): ${step.task}`,
    ...(project ? changedText(changed) : []),
    ...(step.redoWhy ? [`This step is asked again. What was wrong before: ${step.redoWhy}`] : []),
    ...(inputs.length > 0 ? ["", "Results of earlier steps that your step needs:", ...inputs.map((input) => `Step ${input.n} (${input.to}):\n${resultText(input, roomFor(inputs.length))}`)] : []),
    "",
    "Reply with the result of your step: what you found or made, with sources or file names. Say plainly what you could not do. Keep it as short as the result allows.",
  ].join("\n");
}

const objectIn = (text) => {
  try {
    const parsed = JSON.parse(text);
    return parsed !== null && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
};
// Where the object that starts at `start` ends, by its own braces; -1 when it never does.
function objectEnd(text, start) {
  let depth = 0;
  let inString = false;
  for (let at = start; at < text.length; at += 1) {
    const char = text[at];
    if (inString) {
      if (char === "\\") at += 1;
      else if (char === '"') inString = false;
    } else if (char === '"') inString = true;
    else if (char === "{") depth += 1;
    else if (char === "}") {
      depth -= 1;
      if (depth === 0) return at + 1;
    }
  }
  return -1;
}
// The objects in a text's ```json blocks, in order; `value` is null for one
// that cannot be parsed. Each is read to its own last brace, so that a task
// that shows a code block does not cut the block it is in (D362).
function jsonBlocks(text) {
  const blocks = [];
  const fence = /```(?:json)?\s*(?=\{)/gi;
  for (let found = fence.exec(text); found; found = fence.exec(text)) {
    const from = found.index + found[0].length;
    const last = objectEnd(text, from);
    const closing = text.indexOf("```", last > 0 ? last : from);
    const end = closing < 0 ? text.length : closing + 3;
    blocks.push({ start: found.index, end, text: text.slice(from, closing < 0 ? text.length : closing), value: last > 0 ? objectIn(text.slice(from, last)) : null });
    fence.lastIndex = end;
  }
  return blocks;
}
// The objects of a text that is one by itself, or of its ```json blocks.
function objectsOf(text) {
  const value = String(text ?? "").trim();
  const alone = value.startsWith("{") ? objectIn(value.slice(0, value.lastIndexOf("}") + 1)) : null;
  return alone ? [alone] : jsonBlocks(value).map((block) => block.value).filter(Boolean);
}
// The object a text ends with, on lines of its own after some words (a judge
// wrote a sentence and then its verdict, D366). Nothing may follow it.
function objectAtEnd(text) {
  const value = String(text ?? "").trim();
  if (!value.endsWith("}")) return null;
  const starts = /^[ \t]*(?=\{)/gm;
  for (let found = starts.exec(value); found; found = starts.exec(value)) {
    const from = found.index + found[0].length;
    if (objectEnd(value, from) === value.length) {
      const read = objectIn(value.slice(from));
      if (read) return read;
    }
    starts.lastIndex = from + 1;
  }
  return null;
}
// The last ```json block of a text that can be read, or the text itself,
// parsed; else the object it ends with. For a verdict and a check, never for
// a plan: there, a bare object may be an example shown to the person.
export const jsonOf = (text) => objectsOf(text).at(-1) ?? objectAtEnd(text);

// A plan, and not an example the lead shows the person: "steps" alone is
// also what a build file has (D362).
const isPlan = (one) => Array.isArray(one.steps) && (one.steps.length === 0 || Object.hasOwn(one, "goal") || Object.hasOwn(one, "done_when") || one.steps.some((step) => step !== null && typeof step === "object" && (Object.hasOwn(step, "to") || Object.hasOwn(step, "task"))));
// A plan that broke: its own words in a block that cannot be read, a plan
// with no list of steps, or an answer that is nothing but such a block.
function brokenPlan(text) {
  if (objectsOf(text).some((one) => Object.hasOwn(one, "done_when") || (Object.hasOwn(one, "goal") && Object.hasOwn(one, "steps")))) return true;
  if (text.startsWith("{")) return objectsOf(text).length === 0;
  return jsonBlocks(text).some((block) => block.value === null && (block.start === 0 || /"(?:goal|done_when|steps)"\s*:/.test(block.text)));
}

const nameKey = (name) => String(name ?? "").trim().toLowerCase();
const memberOf = (team, name) => team.find((member) => nameKey(member.name) === nameKey(name)) ?? null;
const numbers = (value, below) => (Array.isArray(value) ? [...new Set(value.filter((n) => Number.isInteger(n) && n >= 1 && n < below))] : []);

// The model and effort the lead named for a step, checked against the AI's
// own list (D294): a model it does not list, or an effort that model does not
// take, is dropped, never sent. Nothing listed (the person turned it off, or
// nothing is known): nothing is chosen.
export function pickOf(member, model, effort) {
  const listed = member?.models ?? [];
  if (listed.length === 0) return { model: null, effort: null };
  const wanted = typeof model === "string" ? model.trim().toLowerCase() : "";
  const found = wanted ? (listed.find((entry) => entry.model.toLowerCase() === wanted) ?? null) : null;
  const of = found ?? listed.find((entry) => entry.model === member.model) ?? null;
  const want = typeof effort === "string" ? effort.trim().toLowerCase() : "";
  const takes = want && of?.efforts?.includes(want) ? want : null;
  return { model: found ? found.model : null, effort: takes };
}

// A step the lead named, checked against the team. Tools the AI may not use
// are dropped, never granted.
//
// In a project (H7) a step named with no tools has all of its AI's: there a
// step without them can do nothing, and the lead leaves them out of steps it
// adds (seen live).
function readStep(raw, team, n, catalog = [], project = null) {
  if (raw === null || typeof raw !== "object") return { ok: false, why: `step ${n} is not a step` };
  const member = memberOf(team, raw.to);
  if (!member) return { ok: false, why: `step ${n} is for \u{201c}${clip(raw.to, 40)}\u{201d}, who is not in the team` };
  const task = clip(raw.task, 4_000);
  if (task === "") return { ok: false, why: `step ${n} has no task` };
  const wanted = Array.isArray(raw.tools) ? raw.tools.map((tool) => String(tool).toLowerCase()) : [];
  const named = TOOL_NAMES.filter((tool) => wanted.includes(tool) && member.tools[tool]);
  const tools = project && named.length === 0 ? TOOL_NAMES.filter((tool) => member.tools[tool]) : named;
  const milestone = Number.isInteger(raw.milestone) && raw.milestone >= 1 && raw.milestone <= 50 ? raw.milestone : null;
  const pick = pickOf(member, raw.model, raw.effort);
  // A step that only looks (D352): kept by the app in a project's copy, where it can.
  const looks = project !== null && raw.looks === true && tools.some((tool) => tool === "files" || tool === "commands");
  return { ok: true, step: { n, seatId: member.seatId, to: member.name, task, tools, ...(looks ? { looks: true } : {}), skills: readStepSkills(raw.skills, catalog), after: numbers(raw.after, n), milestone, model: pick.model, effort: pick.effort } };
}

// The lead's first answer: a plain answer, or a plan.
export function readPlan(text, team, catalog = [], project = null, minutes = 30) {
  const parsed = objectsOf(text).filter(isPlan).at(-1) ?? null;
  if (parsed === null) {
    const whole = String(text ?? "").trim();
    return brokenPlan(whole) ? { kind: "bad", why: "The lead\u{2019}s plan could not be read." } : { kind: "answer", text: whole };
  }
  if (parsed.steps.length === 0) return { kind: "bad", why: "The lead\u{2019}s plan has no steps." };
  const steps = [];
  for (const [index, raw] of parsed.steps.slice(0, stepLimits(minutes).plan).entries()) {
    const read = readStep(raw, team, index + 1, catalog, project);
    if (!read.ok) return { kind: "bad", why: `The lead\u{2019}s plan could not be used: ${read.why}.` };
    steps.push(read.step);
  }
  // A long run's milestones (D280): names, at most 12; a step's number for
  // one that is not there is left out.
  const milestones = minutes > 30 && Array.isArray(parsed.milestones) ? parsed.milestones.map((name) => clip(name, 120)).filter(Boolean).slice(0, 12) : [];
  for (const step of steps) if (!step.milestone || step.milestone > milestones.length) step.milestone = null;
  // What the person asked it to keep to, from a long message (D282).
  const personSaid = Array.isArray(parsed.person_said) ? parsed.person_said.map((line) => clip(line, 300)).filter(Boolean).slice(0, 12) : [];
  return { kind: "plan", goal: clip(parsed.goal, GOAL_MAX) || null, doneWhen: clip(parsed.done_when, GOAL_MAX) || "The lead judges the goal reached.", steps, milestones, personSaid };
}

// The lead's suggestion of a program of tools (D326): a short name of
// letters, digits and dashes, what its tools do, and why; otherwise none.
export function readToolSuggestion(raw) {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return null;
  const name = String(raw.name ?? "").trim().toLowerCase();
  if (!/^[a-z][a-z0-9-]{1,39}$/.test(name)) return null;
  const does = clip(raw.does, 300);
  const why = clip(raw.why, 600);
  if (does === "" || why === "") return null;
  return { name, does, why };
}

// The lead's check after a round. `count` is how many steps there are now.
export function readCheck(text, count, team, catalog = [], project = null, minutes = 30, milestones = 0) {
  const parsed = jsonOf(text);
  if (parsed === null) return { ok: false, why: "The lead\u{2019}s check could not be read." };
  const valid = (n) => Number.isInteger(n) && n >= 1 && n <= count;
  const redo = (Array.isArray(parsed.redo) ? parsed.redo : []).filter((entry) => valid(entry?.step)).slice(0, MAX_STEPS).map((entry) => ({ n: entry.step, task: clip(entry.task, 4_000) || null, why: clip(entry.why, 600) || "The lead asked for it again.", ...(typeof entry.model === "string" ? { model: entry.model } : {}), ...(typeof entry.effort === "string" ? { effort: entry.effort } : {}) }));
  const add = [];
  for (const raw of (Array.isArray(parsed.add) ? parsed.add : []).slice(0, Math.max(0, stepLimits(minutes).total - count))) {
    const read = readStep(raw, team, count + add.length + 1, catalog, project);
    if (read.ok) add.push({ ...read.step, milestone: read.step.milestone && read.step.milestone <= milestones ? read.step.milestone : null });
  }
  const notes = (Array.isArray(parsed.notes) ? parsed.notes : []).filter((entry) => valid(entry?.step) && String(entry.note ?? "").trim() !== "").map((entry) => ({ n: entry.step, note: clip(entry.note, 600) }));
  const accept = numbers(parsed.accept, count + 1);
  const done = parsed.done === true;
  // The lead's note to the person, in a long run (D279).
  const note = minutes > 30 ? clip(parsed.note, 1_200) || null : null;
  // A suggestion may come with any check (D326); a tool's is read with its own rules.
  return { ok: true, accept, redo, add, notes, done, note, here: readHere(parsed.here), suggestion: parsed.suggest_skill ?? null, tool: readToolSuggestion(parsed.suggest_tool) };
}
