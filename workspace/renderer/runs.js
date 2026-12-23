// The lead's runs on screen (H4): the plan in the chat, the hand-over line
// before each step's answer, what the app refused, the person's questions,
// the run's limits, the box in the right panel, and the lead's settings.
//
// Everything shown is what the main process said. The page asks for a
// pause, a stop, a go-on or an answer to a question by the run's or the
// question's id; it never says what a yes is for.

import { madeFiles } from "./folder.js";
import { trustTable } from "./changes.js";
import { openSettings } from "./memory.js";
import { $, askHead, h, icon, lineOf, replace, segOf, switchOf } from "./dom.js";
import { square } from "./frame.js";
import { clock, plain, whenWords } from "./logic.js";
import { seenEnough } from "./seen.js";
import { listed } from "./requests.js";
import { changesNodes, checkLine, copyLine, filesLine } from "./projects.js";

import { makesNodes } from "./makes.js";
import { actsWords, doingWords, whoCard, workFold } from "./work.js";
import { avatarOf, judgesCard, judgesSetting, judgingNodes } from "./judges.js";

const TOOL = { web: ["globe", "web"], files: ["file", "files"], commands: ["term", "commands"] };
const STATE_WORDS = { done: "Done", working: "Working", waiting: "Waiting for you", next: "", failed: "Didn\u{2019}t finish", stopped: "Not done", waits: "Waits for its AI", cut: "Cut off" };
// A step in the plan's checklist (D227): done, being done now, next, or not done.
const CHECK_CLASS = { done: "done", working: "now", waiting: "now", next: "next", failed: "bad", stopped: "bad", waits: "next", cut: "bad" };
// The kinds a step's tools report, as the folded line counts them.
const USED_ACT = { read: "read", write: "write", command: "command", web: "web", site: "site", browse: "browse", program: "program", helper: "helper", app: "app", shot: "shot", skill: "skill", note: "note" };
const seatWords = (step) => `${step.to}${step.model ? `, ${step.model}` : ""}${step.effort ? `, ${step.effort}` : ""}`;

const runsOf = (app) => app.state.view.current?.runs ?? [];
// A step ended or taken out while the run goes on, after a word of the person's (D353).
const takenOut = (run, step) => run.open && step.state === "stopped";
export const isLeadChat = (app) => {
  const conversation = app.state.view.current?.conversation;
  return conversation?.mode === "orchestra" && !conversation.sample;
};
export const openRun = (app) => runsOf(app).find((run) => run.open) ?? null;

function avatar(entry) {
  return square(entry?.ai ?? null);
}

function eventLine(mark, kind, ...children) {
  return h("div", { class: `event-line${kind ? ` ${kind}` : ""}`, role: "note" }, h("span", { class: "mark", "aria-hidden": "true" }, icon(mark, "")), h("span", {}, children));
}

// How long a run may go and has gone (H7, D280): only time while it goes counts.
export const lengthWords = (minutes) => (minutes % 60 === 0 ? `${minutes / 60} hour${minutes === 60 ? "" : "s"}` : `${minutes} minutes`);
export const goneWords = (minutes) => (minutes < 60 ? `${minutes} min` : `${Math.floor(minutes / 60)} h${minutes % 60 ? ` ${minutes % 60} min` : ""}`);
// A run's time as words that move on in place once a second while its
// clock goes (D321): before, the minutes, after. `minus` takes off work time
// already counted elsewhere (the time since the last milestone).
const ticking = (tag, run, before, minutes, after, { minus = 0, limit = 0 } = {}) =>
  h(tag, { text: `${before}${goneWords(minutes)}${after}`, dataset: run.clockFrom ? { clockFrom: run.clockFrom, clockMinus: String(minus), clockLimit: String(limit), before, after } : null });
export function tickRuns() {
  for (const node of document.querySelectorAll("[data-clock-from]")) {
    const from = Date.parse(node.dataset.clockFrom);
    if (!Number.isFinite(from)) continue;
    const minutes = Math.max(0, Math.floor((Date.now() - from - Number(node.dataset.clockMinus || 0)) / 60_000));
    const text = `${node.dataset.before ?? ""}${goneWords(minutes)}${node.dataset.after ?? ""}`;
    if (node.textContent !== text) node.textContent = text;
    const limit = Number(node.dataset.clockLimit || 0);
    const bar = limit > 0 ? node.closest(".meter")?.querySelector(".bar i") : null;
    if (bar) {
      bar.style.width = `${Math.round(Math.min(1, minutes / limit) * 100)}%`;
      node.closest(".meter").classList.toggle("full", minutes >= limit);
    }
  }
}
const leadAsk = (run) => run.asks.find((ask) => ask.kind === "lead" && ask.state === "open") ?? null;
// A day and a time: "Thursday 08:58", or only the time today (D297).
const dayWords = (iso) => (new Date(iso).toDateString() === new Date().toDateString() ? clock(iso) : `${new Date(iso).toLocaleDateString("en-GB", { weekday: "long" })} ${clock(iso)}`);

// What the run is doing now, in a few words: planning, a step, a check.
function nowWords(run) {
  if (!run.open) return null;
  if (run.paused) return "Paused. What is running finishes; nothing new starts.";
  if (leadAsk(run)) return `${run.lead.name}, the lead, reached ${leadAsk(run).cap ? "your spending cap" : "its plan limit"}. Choose who leads the rest below.`;
  if (run.waits?.kind === "kept") return `Waiting: every AI is down to the share of its week you keep, until ${dayWords(run.waits.until)}. The time does not count meanwhile.`;
  if (run.waits?.kind === "folder") return `Waiting for your folder: ${run.waits.why} The time does not count meanwhile.`;
  if (run.waits) return `${run.waits.kind === "lead" ? `Waiting for ${run.lead.name}` : "Waiting for an AI\u{2019}s reset"}, at ${whenWords(run.waits.until)}. The time does not count meanwhile.`;
  if (run.asks.some((ask) => ask.state === "open")) return "Waiting for your answer. The rest goes on.";
  if (run.copy?.state === "making") return "Making the copy and getting it ready\u{2026}";
  if (run.steps.length === 0) return `${run.lead.name} is planning\u{2026}`;
  if (run.steps.some((step) => step.state === "working")) return null;
  // The judges (D310) look at the work.
  if (run.judges?.each?.some((judge) => judge.state === "judging")) return "The judges are looking at the work\u{2026}";
  return run.reportMessageId ? null : `${run.lead.name} is checking the work\u{2026}`;
}

function pillOf(run) {
  if (run.open) return run.paused ? "Paused" : run.asks.some((ask) => ask.state === "open") ? "Waiting for you" : `Started ${clock(run.startedAt)}`;
  if (run.atLimit) return String(run.endReason ?? "").startsWith("limit_") ? "Stopped at a limit" : "Stopped";
  if (run.closed) return `Stopped ${clock(run.closed.at)}`;
  if (run.status === "completed") return `Finished ${clock(run.endedAt)}`;
  if (run.status === "cancelled") return "Stopped";
  return "Ended";
}

// ---- in the chat -------------------------------------------------------------------------
// Under the goal: the run in one line, and what works now. The plan itself is
// on its page beside the chat (H8, D372).
export function planCard(app, run) {
  if (run.endReason === "answered_directly") return null;
  const done = run.steps.filter((step) => step.state === "done").length;
  const names = [...new Set(run.steps.map((step) => step.to))];
  const now = nowWords(run);
  const count = `${run.steps.length} step${run.steps.length === 1 ? "" : "s"}`;
  const words = run.steps.length === 0 ? null : run.open ? `${done} of ${count} done` : `${count}${done === run.steps.length ? ", all done" : `, ${done} done`}`;
  const shown = app.state.tabShown === "plan" && shownRun(app)?.id === run.id;
  return h(
    "div",
    { class: "plan-line", dataset: { run: run.id } },
    h(
      "div",
      { class: "event-line" },
      icon("i-lead"),
      h("span", {}, h("b", { text: "Plan" }), " ", [words && `${words}, by ${andNames(names)}`, pillOf(run)].filter(Boolean).join(". ")),
      !shown && h("button", { type: "button", class: "link", onclick: () => openPlan(app, run) }, "Open the plan"),
    ),
    now && h("p", { class: "plan-now", role: "status", text: now }),
    ...run.steps.filter((step) => step.state === "working" || step.state === "waiting").map((step) => liveStep(app, run, step)),
  );
}
const andNames = (names) => (names.length <= 1 ? (names[0] ?? "") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`);
function openPlan(app, run) {
  app.state.planRun = run.id;
  if (app.state.tabShown === "plan") app.render();
  else app.showTab("plan");
}
// The run its page shows: the one asked for in this chat, or the newest.
export function shownRun(app) {
  const all = runsOf(app).filter((run) => run.endReason !== "answered_directly");
  return openRun(app) ?? all.find((run) => run.id === app.state.planRun) ?? all.at(-1) ?? null;
}

// One step in the chat (D372): a line that says which step, whose and how it
// stands; opened, what it was given, what it did, and its answer. A step of
// a plan that went on, or ended, is folded; the newest answer is open.
const stepState = (run, step) => (step.state === "done" ? "Done" : takenOut(run, step) ? "Taken out" : STATE_WORDS[step.state] || "Next");
export function stepFold(app, run, step, message, answer) {
  const state = (app.state.openSteps ??= new Map());
  const answered = run.steps.filter((one) => one.requestId && one.state === "done");
  const byItself = step.state !== "done" || (run.open && answered.at(-1)?.id === step.id);
  const key = `${step.id}:${message.id}`;
  const open = state.get(key) ?? byItself;
  const given = [step.skills?.length > 0 && `the skill${step.skills.length > 1 ? "s" : ""} ${andNames(step.skills.map((skill) => skill.name))}`, step.tools.length > 0 && andNames(step.tools.map((tool) => TOOL[tool]?.[1] ?? tool))].filter(Boolean).join(", with ");
  return h(
    "div",
    { class: `step-fold${open ? " open" : ""}`, dataset: { step: step.id } },
    h(
      "button",
      { type: "button", class: "step-line", "aria-expanded": String(open), title: open ? "" : step.task, onclick: () => (state.set(key, !open), app.render()) },
      icon("i-right", "icon chev"),
      h("b", { text: `Step ${step.n}` }),
      h("span", { class: "task", text: step.task }),
      avatar(step),
      h("span", { class: "to", text: step.to }),
      h("span", { class: `st ${CHECK_CLASS[step.state] ?? ""}`, text: stepState(run, step) }),
    ),
    open &&
      h(
        "div",
        { class: "step-in" },
        h("p", { class: "task-all", text: step.task }),
        h("div", { class: "given-line" }, h("span", { text: given ? `Given ${given}${step.again ? ", asked again" : ""}` : step.again ? "Asked again" : "Answers in words" }), step.requestId && h("button", { type: "button", class: "link", onclick: () => app.showGiven(step.requestId) }, "What it was given")),
        stepTail(app, run, step),
        answer,
      ),
  );
}

// What a step did, folded into one line (D227): its kinds counted, each
// thing it did one bullet line on a press. Null where nothing was kept.
function usedFold(app, run, step, key) {
  const used = step.used ?? {};
  const lines = Array.isArray(used.lines) ? used.lines : [];
  if (lines.length === 0) return null;
  const order = [];
  for (const line of lines) {
    const act = USED_ACT[line.kind] ?? "other";
    if (!order.includes(act)) order.push(act);
  }
  const acts = order.map((act) => ({ act, n: act === "other" ? lines.filter((line) => !USED_ACT[line.kind]).length : Number(used[act]) || lines.filter((line) => line.kind === act).length }));
  const where = run.hasFolder && (used.write || used.command) ? (run.copy ? ", in the copy" : ", in the run\u{2019}s folder") : "";
  return workFold(app, {
    key,
    words: [...actsWords(acts), where],
    count: lines.length + (Number(used.more) || 0),
    items: () => lines.map((line) => ({ nodes: [h("span", { class: "what", title: plain(line.label), text: plain(line.label) || line.kind })] })),
    cls: "step-did",
  });
}

// The pictures a step took of the running app (D285), kept with the run's chat.
function shotsOf(app, step) {
  const shots = (Array.isArray(step.used?.lines) ? step.used.lines : []).filter((line) => line.kind === "shot" && typeof line.asset === "string").slice(-6);
  if (shots.length === 0) return null;
  return h(
    "div",
    { class: "app-shots" },
    shots.map((line) => h("button", { type: "button", class: "app-shot", "aria-label": line.label, onclick: () => app.openFile(line.asset) }, h("img", { src: `asset/${line.asset}`, alt: "", loading: "lazy" }))),
  );
}

// The step that is working now: who has it, and what it is doing (D227).
function liveStep(app, run, step) {
  const lines = Array.isArray(step.used?.lines) ? step.used.lines : [];
  const last = lines.at(-1);
  const count = lines.length + (Number(step.used?.more) || 0);
  return whoCard({
    key: step.id,
    avatar: avatar(step, " small"),
    title: `Step ${step.n}`,
    task: step.task,
    model: seatWords(step),
    state: step.state === "waiting" ? "wait" : "now",
    stateWords: step.state === "waiting" ? "Waiting for you" : "Working",
    since: step.state === "working" ? step.since : null,
    work:
      count > 0
        ? workFold(app, {
            key: `live:${step.id}`,
            words: [h("b", { text: doingWords(last?.label ?? "") || "Working" }), `, ${count} step${count === 1 ? "" : "s"} so far`],
            count,
            items: () => lines.map((line, index) => ({ now: index === lines.length - 1, nodes: [h("span", { class: "what", title: plain(line.label), text: plain(line.label) || line.kind })] })),
          })
        : h("p", { class: "who-did", text: "Starting\u{2026}" }),
  });
}

// After a step's answer: what it did, what the app refused, and the lead's note.
export function stepTail(app, run, step) {
  const used = step.used ?? {};
  const parts = [used.web && `${used.web} web search${used.web === 1 ? "" : "es"}`, used.read && `read ${used.read} file${used.read === 1 ? "" : "s"}`, used.write && `wrote ${used.write} file${used.write === 1 ? "" : "s"}`, used.command && `${used.command} command${used.command === 1 ? "" : "s"}`].filter(Boolean);
  const folded = usedFold(app, run, step, `step:${step.id}`);
  return [
    folded ?? (parts.length > 0 && h("div", { class: "tool-line" }, icon("check", ""), `Used: ${parts.join(", ")}${run.hasFolder && (used.write || used.command) ? (run.copy ? ", in the copy" : ", in the run\u{2019}s folder") : ""}`)),
    shotsOf(app, step),
    filesLine(step.files),
    ...(run.checks ?? []).filter((one) => one.taskId === step.id).map((one) => checkLine(app, one)),
    ...run.notes.filter((note) => note.kind === "refused" && note.taskId === step.id).slice(0, 4).map((note) => eventLine("x", "refused", h("b", { text: "Not allowed: " }), `${note.who} asked to ${note.label || "use a tool"}. ${note.why}`)),
    step.note && !step.limit && h("div", { class: "event-line check", role: "note" }, avatar(run.lead), h("span", { text: `${run.lead.name} checked: ${step.note}` })),
    limitLine(run, step),
  ].filter(Boolean);
}

// A member reached its plan limit in a step (D279): when it is back, and
// whether the lead handed the rest on, or the step waits for it.
function limitLine(run, step) {
  const limit = step.limit;
  if (!limit) return null;
  const back = limit.back ? `back at ${whenWords(limit.back)}` : "back at a time not known";
  // Down to the share of its week the person keeps (D297).
  if (limit.share !== null && limit.share !== undefined)
    return eventLine(
      "shield",
      "limit",
      h("b", { text: limit.who }),
      ` is down to the ${limit.share}% of its week you keep for yourself. This run gives it nothing more until its week starts again${limit.back ? `, ${dayWords(limit.back)}` : ""}.`,
      limit.waits ? ` This project lets no other AI stand in, so step ${step.n} waits until then.` : limit.handedTo && [" ", h("b", { text: `The lead gave step ${limit.handedTo.n} to ${limit.handedTo.to}.` })],
    );
  if (limit.waits) return eventLine("clock", "limit", h("b", { text: limit.who }), ` reached ${limit.cap ? "your spending cap" : "its limit"} in step ${step.n}, ${back}. This project lets no other AI stand in, so step ${step.n} waits until then. The other steps go on.`);
  return eventLine(
    "swap",
    "limit",
    h("b", { text: limit.who }),
    ` reached ${limit.cap ? "your spending cap" : "its plan limit"} in step ${step.n}, ${back}.${limit.kept && run.copy ? " What it had written is kept in the copy." : ""}`,
    limit.handedTo && [" ", h("b", { text: `The lead gave the rest to ${limit.handedTo.to}` }), ` as step ${limit.handedTo.n}.`],
  );
}

// The lead's note to the person (D279), and the line when another AI leads.
function noteNodes(app, run, afterTaskId) {
  const notes = (run.leadNotes ?? []).filter((note) => note.afterTaskId === afterTaskId).map((note) => ({ at: note.at, node: noteCard(run, note) }));
  const lastLead = run.notes.filter((note) => note.kind === "lead").at(-1);
  const leads = run.notes.filter((note) => note.kind === "lead" && note.afterTaskId === afterTaskId).map((note) => ({ at: note.at, node: eventLine("crown", "", note.text.replace(note.to, "\u{0}").split("\u{0}").flatMap((part, index) => (index === 0 ? [part] : [h("b", { text: note.to }), part])), note === lastLead && run.open && note.why === "limit" && note.fromSeatId && note.fromSeatId !== run.lead.seatId && [" ", h("button", { type: "button", class: "link", onclick: () => app.act("setRunLead", { runId: run.id, seatId: note.fromSeatId }) }, `Make ${note.from} lead again`)]) }));
  return [...notes, ...leads].sort((a, b) => (a.at < b.at ? -1 : 1)).map((entry) => entry.node);
}

function noteCard(run, note) {
  // "Done: ... Now: ... Risk: ..." reads as lines; anything else as written.
  const parts = note.body.split(/\s*(?=\b(?:Done|Now|Next|Still on|Risk|Risks):)/).map((part) => part.trim()).filter(Boolean);
  const lines = parts.length > 1 ? parts : note.body.split(/\n+/).map((part) => part.trim()).filter(Boolean);
  return h(
    "div",
    { class: "lead-note", role: "note" },
    h("h2", {}, avatar(run.lead.name === note.by ? run.lead : { name: note.by }), h("b", { text: note.by }), h("span", { text: `Team lead, ${note.kind === "milestone" && note.milestone ? `note at milestone ${note.milestone}` : "hourly note"}` }), h("time", { text: clock(note.at) })),
    lines.map((line) => {
      const head = /^(Done|Now|Next|Still on|Risk|Risks):\s*/.exec(line);
      return h("p", {}, head ? [h("b", { text: `${head[1]}:` }), ` ${line.slice(head[0].length)}`] : line);
    }),
  );
}

// The words beside a reply's author: which step, or the lead's report.
export function replyTag(app, message) {
  const ran = message.run;
  if (!ran) return null;
  const run = runsOf(app).find((candidate) => candidate.id === ran.runId);
  if (!run) return null;
  if (ran.purpose === "step") {
    const step = run.steps.find((candidate) => candidate.id === ran.taskId);
    return step ? `step ${step.n}` : "step";
  }
  if (ran.purpose === "lead_report") return run.endReason === "ended_early" ? "team lead, report, ended early" : "team lead, report";
  if (ran.purpose === "lead_plan") return "team lead";
  return null;
}

// ---- a question that is the person's ----------------------------------------------------------
// Cards are kept by id and brought up to date, never made anew while shown.
const cards = new Map();

export function askCard(app, run, ask) {
  let card = cards.get(ask.id);
  if (!card) {
    card = h(
      "div",
      { class: "ask-card", dataset: { ask: ask.id } },
      askHead(`${ask.who} asks you`),
      h("p", { class: "ask-why" }),
      h("div", { class: "exact" }),
      h(
        "div",
        { class: "ask-acts" },
        h("button", { type: "button", class: "primary", disabled: true, onclick: (event) => answer(app, ask.id, true, event) }, "Allow once"),
        h("button", { type: "button", class: "quiet-btn", disabled: true, onclick: (event) => answer(app, ask.id, false, event) }, "Don\u{2019}t allow"),
        h("small", { class: "ask-note" }),
      ),
    );
    cards.set(ask.id, card);
  }
  fillAsk(card, ask);
  return card;
}

function fillAsk(card, ask) {
  const open = ask.state === "open";
  const count = ask.paths.length;
  $(".ask-title", card).textContent = `${ask.kind === "command" ? "Run this in the copy" : `${ask.action === "read" ? "Read" : "Change"} ${count === 1 ? "a file" : `${count} files`} ${ask.kind === "change" ? "in the project\u{2019}s copy" : "outside the run\u{2019}s folder"}`}${open ? "?" : ""}`;
  $(".pill", card).textContent = open ? (ask.stepN ? `Step ${ask.stepN}` : "") : ask.state === "allowed" ? "Allowed once" : ask.state === "withdrawn" ? "No longer needed" : ask.by === "app" ? "The app said no" : "You said no";
  $(".ask-why", card).textContent = open ? (ask.waits ? "Only this, once." : "Only this, once. The rest of the run goes on meanwhile.") : (ask.reason ?? "");
  // What is asked does not change; made once, so that its scrolling stays.
  if ($(".exact", card).childElementCount === 0) replace($(".exact", card), ask.paths.map((path) => h("div", { text: path })), ask.command && h("pre", { text: ask.command }), ask.detail && h("pre", { text: ask.detail }));
  const acts = $(".ask-acts", card);
  acts.hidden = !open;
  card.classList.toggle("decided", !open);
  if (!open) return;
  const ready = seenEnough(ask.id, acts, () => fillAsk(card, ask));
  for (const button of acts.querySelectorAll("button")) button.disabled = !ready || card.dataset.busy === "1";
  $(".ask-note", card).textContent = ask.waits ? `${ask.stepN ? `Step ${ask.stepN}` : "Its step"} waits for you. The other steps go on.` : "Nobody answering in 10 minutes is a no.";
}

// Opening the run's copy in the person's own Unity (D285, design/h7-see-app,
// screen E): once per run, a real press a second after it was shown.
export function unityCard(app, run, ask) {
  let card = cards.get(ask.id);
  if (!card) {
    const when = ask.startedAt ? new Date(ask.startedAt) : null;
    const runOf = when ? `run of ${when.toLocaleDateString("en-GB", { day: "numeric", month: "short" })}, ${clock(when.getTime())}` : "this run";
    card = h(
      "div",
      { class: "ask-card unity-ask", dataset: { ask: ask.id } },
      askHead(ask.who ? `${ask.who} asks you` : "Your Unity", "Open this run\u{2019}s copy in your Unity?"),
      h("p", { class: "ask-why", text: `${ask.editor ? `Unity ${ask.editor}` : "Unity"} runs the game\u{2019}s C# scripts as soon as it opens them, including ones the AIs wrote in this run. They run with your rights, outside the sandbox: your files, your sign-ins. Your own project folder is not opened.` }),
      h("div", { class: "exact" }, h("div", { text: `Copy: ${ask.game}, ${runOf}${ask.scripts === null ? "" : `, ${ask.scripts === 1 ? "1 C# file" : `${ask.scripts} C# files`} changed so far`}` })),
      h(
        "div",
        { class: "ask-acts" },
        h("button", { type: "button", class: "primary", disabled: true, onclick: (event) => answer(app, ask.id, true, event) }, "Open it for this run"),
        h("button", { type: "button", class: "quiet-btn", disabled: true, onclick: (event) => answer(app, ask.id, false, event) }, "No"),
        h("small", { class: "ask-note" }),
      ),
    );
    cards.set(ask.id, card);
  }
  const open = ask.state === "open";
  $(".pill", card).textContent = open ? "Once per run" : ask.state === "allowed" ? "Opened for this run" : ask.state === "withdrawn" ? "No longer needed" : ask.by === "app" ? "The app said no" : "You said no";
  if (!open && ask.reason) $(".ask-why", card).textContent = ask.reason;
  const acts = $(".ask-acts", card);
  acts.hidden = !open;
  card.classList.toggle("decided", !open);
  if (!open) return card;
  const ready = seenEnough(ask.id, acts, () => unityCard(app, run, ask));
  for (const button of acts.querySelectorAll("button")) button.disabled = !ready || card.dataset.busy === "1";
  $(".ask-note", card).textContent = ask.waits ? `${ask.stepN ? `Step ${ask.stepN}` : "Its step"} waits for you. The other steps go on.` : `${ask.stepN ? `Step ${ask.stepN}` : "Its step"} waits for you. No answer in 10 minutes is a no.`;
  return card;
}

async function answer(app, askId, allow, event) {
  // A real press of the pointer, and nothing else.
  if (!event.isTrusted || event.detail < 1) return;
  const card = event.currentTarget.closest(".ask-card");
  card.dataset.busy = "1";
  for (const button of card.querySelectorAll("button")) button.disabled = true;
  const reply = await app.act("answerAsk", { askId, allow });
  card.dataset.busy = "0";
  // Refused, it still waits: its buttons can be pressed again (D362).
  if (!reply.ok) for (const button of card.querySelectorAll("button")) button.disabled = false;
}

// The lead reached its plan limit (D279): who leads the rest, or waiting for
// the reset. One press, a second after it was shown; no answer, the run waits.
export function leadCard(app, run, ask) {
  let card = cards.get(ask.id);
  const backWords = ask.back ? `${new Date(ask.back).toDateString() === new Date().toDateString() ? "" : `${new Date(ask.back).toLocaleDateString("en-GB", { weekday: "long" })} at `}${clock(ask.back)}` : null;
  if (!card) {
    card = h(
      "div",
      { class: "ask-card lead-ask", dataset: { ask: ask.id } },
      askHead("The run waits", ask.cap ? `${ask.who}, your lead, reached your spending cap` : `${ask.who}, your lead, reached its ${ask.window ? ask.window.toLowerCase().replace(/^next /, "").replace(/^this week.*/, "weekly") : "plan"} limit`),
      h("p", { class: "ask-why", text: `${backWords ? `It is back ${/^\d/.test(backWords) ? "at " : "on "}${backWords}` : "When it is back is not known"}. ${ask.total === 0 ? "Nothing is planned yet" : `${ask.done} of ${ask.total} step${ask.total === 1 ? "" : "s"} ${ask.done === 1 ? "is" : "are"} done`}${ask.check === "passed" ? "; the check passes" : ask.check === "failed" ? "; the last check failed" : ""}. Who should lead the rest?` }),
      ask.options.some((option) => option.left) && h("div", { class: "exact" }, ask.options.filter((option) => option.left).map((option) => h("div", { text: `${option.name}, ${option.left.percent}% of its ${option.left.label.toLowerCase().replace(/^next /, "")} left` }))),
      h(
        "div",
        { class: "ask-acts" },
        [...[...ask.options].sort((a, b) => (b.left?.percent ?? -1) - (a.left?.percent ?? -1)).map((option) => ({ choice: option.seatId, words: `${option.name} leads` })), ...(ask.back ? [{ choice: "wait", words: `Wait for ${backWords}` }] : [])].map((one, index) =>
          h("button", { type: "button", class: "pick-btn", disabled: true, onclick: (event) => chooseLead(app, ask.id, one.choice, event) }, one.words),
        ),
        h("small", { class: "ask-note", text: "No answer: the run waits" }),
      ),
    );
    cards.set(ask.id, card);
  }
  const open = ask.state === "open";
  $(".pill", card).textContent = open ? "" : ask.state === "allowed" ? "You chose" : "No longer needed";
  $(".ask-acts", card).hidden = !open;
  card.classList.toggle("decided", !open);
  if (open) {
    const ready = seenEnough(ask.id, $(".ask-acts", card), () => leadCard(app, run, ask));
    for (const button of card.querySelectorAll(".ask-acts button")) button.disabled = !ready || card.dataset.busy === "1";
  }
  return card;
}

async function chooseLead(app, askId, choice, event) {
  // A real press of the pointer, and nothing else.
  if (!event.isTrusted || event.detail < 1) return;
  const card = event.currentTarget.closest(".ask-card");
  card.dataset.busy = "1";
  for (const button of card.querySelectorAll("button")) button.disabled = true;
  const reply = await app.act("answerLeadAsk", { askId, choice });
  card.dataset.busy = "0";
  // Refused, it still waits: its buttons can be pressed again (D362).
  if (!reply.ok) for (const button of card.querySelectorAll("button")) button.disabled = false;
}

// Every AI of the run is down to the share of its week the person keeps
// (D297): the run waits for the first week to start again, or the person
// lets this run use one AI's share. One press, a second after it was shown;
// no answer, the run waits, and goes on by itself at that time.
export function keptCard(app, run, ask) {
  let card = cards.get(ask.id);
  if (!card) {
    // Whose week starts again first, and the AI with the most of its week left: one button for it.
    const first = ask.options.find((option) => option.back === ask.back) ?? null;
    const most = ask.options.reduce((best, option) => (best === null || (option.left ?? 0) > (best.left ?? 0) ? option : best), null);
    card = h(
      "div",
      { class: "ask-card lead-ask", dataset: { ask: ask.id } },
      askHead("The run waits", "Every AI is down to the share you keep"),
      h("p", { class: "ask-why", text: `${ask.total === 0 ? "Nothing is planned yet" : `${ask.done} of ${ask.total} step${ask.total === 1 ? "" : "s"} ${ask.total === 1 ? "is" : "are"} done`}. The first week to start again is ${first ? `${first.name}\u{2019}s, on ` : "on "}${ask.back ? dayWords(ask.back) : "a day not known"}; the run goes on then by itself.` }),
      h("div", { class: "exact" }, ask.options.map((option) => h("div", { text: `${option.name}, ${option.left ?? "?"}% of its week left${option.back ? `, starts again ${dayWords(option.back)}` : ""}` }))),
      h(
        "div",
        { class: "ask-acts" },
        [{ choice: "wait", words: `Wait for ${ask.back ? dayWords(ask.back) : "the reset"}` }, ...(most ? [{ choice: most.seatId, words: `Let this run use ${most.name}\u{2019}s share` }] : [])].map((one, index) =>
          h("button", { type: "button", class: "pick-btn", disabled: true, onclick: (event) => chooseLead(app, ask.id, one.choice, event) }, one.words),
        ),
        h("small", { class: "ask-note", text: "No answer: the run waits" }),
      ),
    );
    cards.set(ask.id, card);
  }
  const open = ask.state === "open";
  $(".pill", card).textContent = open ? "" : ask.state === "allowed" ? "You chose" : "No longer needed";
  $(".ask-acts", card).hidden = !open;
  card.classList.toggle("decided", !open);
  if (open) {
    const ready = seenEnough(ask.id, $(".ask-acts", card), () => keptCard(app, run, ask));
    for (const button of card.querySelectorAll(".ask-acts button")) button.disabled = !ready || card.dataset.busy === "1";
  }
  return card;
}

// A run that stopped when Conclavier closed (D280): where it stopped, what
// comes next, and one press that goes on. Nothing is sent before it.
export function closedCard(app, run) {
  const closed = run.closed;
  if (!closed) return null;
  const fact = (label, ...value) => [h("span", { text: label }), h("span", {}, ...value)];
  return h(
    "div",
    { class: "ask-card resume", role: "note" },
    askHead("This run stopped", "Conclavier closed", `Stopped ${clock(closed.at)}`),
    h(
      "div",
      { class: "facts" },
      fact("Done", h("b", { text: closed.total === 0 ? "nothing planned yet" : `${closed.done} of ${closed.total} step${closed.total === 1 ? "" : "s"}` }), closed.milestonesDone.length ? `, milestone${closed.milestonesDone.length === 1 ? "" : "s"} ${closed.milestonesDone.join(" and ")}` : "", closed.check ? `, the check ${closed.check === "passed" ? "passes" : closed.check === "failed" ? "failed" : "did not run"}` : ""),
      closed.cut.length > 0 && fact("Cut off", `${closed.cut.map((step) => `step ${step.n}, ${step.to}`).join("; ")}, `, h("b", { text: `whether ${closed.cut.length === 1 ? "it" : "they"} finished is not known` }), run.copy ? `, what ${closed.cut.length === 1 ? "it" : "they"} left in the copy is kept as ${closed.cut.length === 1 ? "its own commit" : "their own commits"}, marked as cut off, for the lead to look at` : ""),
      fact("Next", closed.next.join(", then ")),
      fact("Time", run.limits.open ? `${goneWords(run.used.minutes)} of work, no set end` : `${goneWords(run.used.minutes)} of ${lengthWords(run.limits.minutes)} used`),
    ),
    h(
      "div",
      { class: "acts ask-acts" },
      h("button", { type: "button", class: "primary", onclick: () => app.act("goOnRun", { runId: run.id }) }, "Go on"),
      run.hasFolder && h("button", { type: "button", class: "quiet-btn", onclick: () => app.act("openRunFolder", { runId: run.id }, { silent: true }) }, run.copy ? "See the copy" : "Open folder"),
      h("button", { type: "button", class: "quiet-btn", onclick: () => app.act("endClosedRun", { runId: run.id }) }, "End the run"),
      h("small", { text: "Nothing is sent until you press Go on" }),
    ),
  );
}

// A run that stopped at a limit (D297): where it stands, and one press that
// lets it go on with its own length again, or ends it. A run until it is
// done that finished no milestone in 6 hours of work shows where it is stuck.
export function limitBanner(app, run) {
  if (!run.atLimit) return null;
  const fact = (label, ...value) => [h("span", { text: label }), h("span", {}, ...value)];
  const progress = run.endReason === "limit_progress";
  const done = run.steps.filter((step) => step.state === "done").length;
  const milestonesDone = run.milestones.filter((milestone) => milestone.doneAt);
  const stuck = run.milestones.find((milestone) => !milestone.doneAt) ?? null;
  const lastDone = milestonesDone.map((milestone) => milestone.doneAt).sort().at(-1) ?? null;
  const next = run.steps.find((step) => step.state === "stopped" || step.state === "next") ?? null;
  const lastNote = run.leadNotes.at(-1) ?? null;
  const stepWords = (step) => `step ${step.n} ${step.state === "done" ? "accepted" : step.again ? "asked again" : step.state === "failed" ? "did not finish" : STATE_WORDS[step.state]?.toLowerCase() || "not done"}`;
  const title = progress ? "No milestone in 6 hours of work" : run.endReason === "limit_minutes" ? `It used its ${lengthWords(run.limits.minutes)}` : run.ending ? run.ending.replace(/^./, (first) => first.toUpperCase()) : "Stopped at a limit";
  return h(
    "div",
    { class: "ask-card resume", role: "note" },
    askHead("This run stopped", title, `Stopped ${clock(run.endedAt)}`),
    h(
      "div",
      { class: "facts" },
      progress && stuck && fact("Stuck on", `milestone ${stuck.n}, ${stuck.name}, `, h("b", { text: `${stuck.done} of ${stuck.steps} step${stuck.steps === 1 ? "" : "s"}` }), ` done${lastDone ? ` since ${dayWords(lastDone)}` : ""}`),
      progress && fact("Last steps", run.steps.slice(-3).map(stepWords).join(", ")),
      progress && lastNote && fact("The lead\u{2019}s note", `\u{201c}${lastNote.body.length > 220 ? `${lastNote.body.slice(0, 219)}\u{2026}` : lastNote.body}\u{201d}`),
      progress && fact("Time", `${goneWords(run.used.minutes)} of work, steps ${run.steps.length} of at most 500`),
      !progress && fact("Done", h("b", { text: run.steps.length === 0 ? "nothing planned yet" : `${done} of ${run.steps.length} step${run.steps.length === 1 ? "" : "s"}` }), milestonesDone.length ? `, milestone${milestonesDone.length === 1 ? "" : "s"} ${milestonesDone.map((milestone) => milestone.n).join(", ")}` : "", run.checks.length ? `, the check ${run.checks.at(-1).state === "passed" ? "passes" : run.checks.at(-1).state === "failed" ? "failed" : "did not run"}` : ""),
      !progress && (stuck || next) && fact("Next", stuck ? `milestone ${stuck.n}: ${stuck.name}` : `step ${next.n} (${next.to})`),
    ),
    h(
      "div",
      { class: "acts ask-acts" },
      h("button", { type: "button", class: "primary", onclick: () => app.act("goOnRun", { runId: run.id }) }, "Go on"),
      progress && run.hasFolder && h("button", { type: "button", class: "quiet-btn", onclick: () => app.act("openRunFolder", { runId: run.id }, { silent: true }) }, run.copy ? "See the copy" : "Open folder"),
      h("button", { type: "button", class: "quiet-btn", onclick: () => app.act("endClosedRun", { runId: run.id }) }, "End the run"),
      h("small", { text: progress ? "Go on gives it 6 more hours to finish a milestone" : `Go on gives it ${lengthWords(run.limits.length)} more` }),
    ),
  );
}

// Everything of the runs that goes after a message: the plan after its goal,
// the hand-over before a step's answer and what follows it, the questions
// and the limit after the run's last message.
export function runNodes(app, message, own) {
  const ran = message.run;
  const run = ran ? runsOf(app).find((candidate) => candidate.id === ran.runId) : null;
  if (!run) return own;
  if (ran.purpose === "step") {
    const step = run.steps.find((candidate) => candidate.id === ran.taskId);
    return step ? [stepFold(app, run, step, message, own), ...noteNodes(app, run, step.id)] : own;
  }
  return message.id === run.messageId ? [...own, planCard(app, run)].filter(Boolean) : own;
}

export function runTail(app, run) {
  // A step held back for the share kept (D297) was never handed over, so it
  // has no answer to carry its line: the line is shown here.
  const keptLines = run.steps.filter((step) => step.limit?.share !== null && step.limit?.share !== undefined && !step.requestId).map((step) => limitLine(run, step));
  // What its steps did to the files of the folder (D349), undone together.
  const files = run.files ? [madeFiles(app, run.files, { undo: run.open ? null : { runId: run.id } })] : [];
  return [...files, ...keptLines, ...noteNodes(app, run, null), ...run.notes.filter((note) => note.kind === "app").map((note) => eventLine("power", "", note.text)), ...judgingNodes(app, run), ...run.asks.filter((ask) => ask.state === "open" || Date.now() - Date.parse(ask.createdAt) < 60_000).map((ask) => (ask.kind === "lead" ? leadCard(app, run, ask) : ask.kind === "judges" ? judgesCard(app, run, ask) : ask.kind === "kept" ? keptCard(app, run, ask) : ask.kind === "unity" ? unityCard(app, run, ask) : askCard(app, run, ask))), closedCard(app, run), limitBanner(app, run), ...(run.closed || (run.inTools && !run.open) ? [] : changesNodes(app, run)), ...makesNodes(app, run)].filter(Boolean);
}

// ---- the Plan page ------------------------------------------------------------------------
// The time of the run, at the head of its page: what went, of what it may take.
export function planTime(app) {
  const run = shownRun(app);
  if (!run) return null;
  const items = [
    { label: `${run.used.answers} answer${run.used.answers === 1 ? "" : "s"}, ${run.used.rounds} round${run.used.rounds === 1 ? "" : "s"}`, disabled: true },
    ...runsOf(app).filter((one) => one.endReason !== "answered_directly").length > 1 && !run.open
      ? ["-", ...runsOf(app).filter((one) => one.endReason !== "answered_directly").slice(-6).reverse().map((one) => ({ label: `Run of ${dayWords(one.startedAt)}`, on: one.id === run.id, run: () => openPlan(app, one) }))]
      : [],
    "-",
    { label: "How long a run may go\u{2026}", run: () => openLead(app) },
  ];
  return h(
    "button",
    { type: "button", class: "page-pick", id: "planTime", "aria-haspopup": "menu", onclick: (event) => app.menu(event.currentTarget, items) },
    icon("clock"),
    ticking("span", run, "", run.used.minutes, run.limits.open ? ", until it\u{2019}s done" : ` of ${run.limits.minutes % 60 === 0 ? lengthWords(run.limits.minutes) : `${run.limits.minutes} min`}`),
    icon("i-down", "icon chev"),
  );
}

function circle(state, n, title, small, { task = null, onclick = null } = {}) {
  return h("li", { class: state }, h("i", { "aria-hidden": "true" }, state === "done" ? icon("check", "") : String(n)), h("span", {}, onclick ? h("button", { type: "button", class: "goal-link", title: task ?? "", onclick }, title) : h("b", { title: task ?? "", text: title }), small && h("small", {}, small)));
}
// A step's task is a whole message to an AI: its first sentence names it.
function taskTitle(task) {
  const first = /^.*?[.!?:](?=\s|$)/s.exec(String(task).trim())?.[0] ?? String(task).trim();
  return first.replace(/[.:]$/, "");
}
function goToStep(app, step) {
  // Where the page lies over the chat it is closed first; the chat is drawn anew by that.
  if (!app.roomBeside()) app.showTab("conversation");
  const still = document.body.classList.contains("reduce") || matchMedia("(prefers-reduced-motion: reduce)").matches;
  document.querySelector(`[data-step="${step.id}"], [data-who="${step.id}"]`)?.scrollIntoView({ block: "start", behavior: still ? "auto" : "smooth" });
}

// The goal in the lead's words; a long one is cut, and whole on a press.
function goalOf(app, run) {
  const long = run.goal.length + (run.doneWhen?.length ?? 0) > 260;
  const open = !long || app.state.goalOpen === run.id;
  return h(
    "div",
    { class: `run-goal${open ? "" : " cut"}` },
    h("p", {}, h("b", { text: "Goal" }), run.goal),
    run.doneWhen && h("p", {}, h("b", { text: "Done when" }), run.doneWhen),
    long && h("button", { type: "button", class: "link", onclick: () => ((app.state.goalOpen = open ? null : run.id), app.render()) }, open ? "Show less" : "Show all of it"),
  );
}

export function runBox(app, run) {
  const now = nowWords(run);
  const nowMilestone = run.milestones?.find((milestone) => !milestone.doneAt)?.n ?? null;
  const stepNode = (step) => {
    const state = takenOut(run, step) ? "out" : CHECK_CLASS[step.state] || "next";
    const words = step.state === "working" ? "working" : step.state === "done" ? "" : step.state === "next" ? "" : stepState(run, step).toLowerCase();
    return circle(state, step.n, taskTitle(step.task), [avatar(step), " ", h("span", { text: step.to }), words && `, ${words}`, step.state === "working" && step.since && [" ", h("span", { dataset: { since: step.since, words: "" } })]], { task: step.task, onclick: step.requestId ? () => goToStep(app, step) : null });
  };
  const milestones = run.milestones ?? [];
  const inOrder = [];
  for (const milestone of milestones)
    inOrder.push(
      h("li", { class: `milestone ${milestone.doneAt ? "done" : milestone.n === nowMilestone ? "now" : "next"}` }, icon("flag", ""), h("b", { text: milestone.name }), h("small", { text: milestone.doneAt ? `Done ${clock(milestone.doneAt)}` : milestone.n === nowMilestone ? `${milestone.done} of ${milestone.steps} steps` : `${milestone.steps} step${milestone.steps === 1 ? "" : "s"}` })),
      ...run.steps.filter((step) => step.milestone === milestone.n).map(stepNode),
    );
  inOrder.push(...run.steps.filter((step) => !step.milestone || step.milestone > milestones.length).map(stepNode));
  const judges = run.judges;
  const judged = judges?.inProject && judges.on ? judges : null;
  if (judged && run.steps.length > 0) {
    const last = judged.each.filter((judge) => judge.round === judged.rounds);
    const looking = last.some((judge) => judge.state === "judging");
    const fine = last.length > 0 && !looking && last.every((judge) => judge.state === "approved" || judge.state === "skipped") && last.some((judge) => judge.state === "approved");
    inOrder.push(circle(fine ? "done" : last.length > 0 && run.open ? "now" : "next", run.steps.length + 1, "Judges look at the work", fine ? "Approved" : last.length > 0 ? `Round ${judged.rounds}` : [judged.list.map((judge) => avatarOf(judge)), " ", run.open ? "At the end" : "Did not look"]));
  }
  const progress = run.progress && run.open ? run.progress : null;
  return h(
    "div",
    { class: "run-page" },
    now && h("p", { class: "plan-now", role: "status" }, icon("clock"), h("span", { text: now })),
    run.goal && goalOf(app, run),
    inOrder.length > 0 && h("ol", { class: "run-steps" }, inOrder),
    copyLine(app, run),
    progress && h("p", { class: "run-say" }, milestones.some((milestone) => milestone.doneAt) ? "The last milestone was done " : "Started ", ticking("span", run, "", progress.minutes, "", { minus: run.progressMs ?? 0 }), ` of work ago. It stops and asks you after ${goneWords(progress.limit)} with none.`),
    !run.open && h("p", { class: "run-say", text: `${run.used.answers} answer${run.used.answers === 1 ? "" : "s"} in ${goneWords(run.used.minutes)}. ${pillOf(run)}${run.ending && run.status !== "completed" ? `: ${run.ending}` : ""}.` }),
    run.weeks?.length > 0 &&
      h(
        "div",
        { class: "weeks" },
        h("h3", { text: run.weeks.some((week) => week.keep > 0) ? "Kept for you this week" : "Left of the week" }),
        run.weeks.map((week) => h("div", { class: `week${week.keep > 0 && week.left <= week.keep ? " kept" : ""}` }, square(aiTone(week.name)), h("span", { text: week.name }), h("small", { text: `${week.left}% left${week.keep > 0 ? (week.left <= week.keep ? ", all of it yours" : `, ${week.keep}% yours`) : ""}` }), h("span", { class: `plan-bar ai-${aiTone(week.name)}` }, h("i", { style: `width:${week.left}%` })))),
      ),
  );
}
const aiTone = (name) => ({ claude: "claude", chatgpt: "chatgpt", gemini: "gemini" })[String(name).toLowerCase().split(/[\s,]/)[0]] ?? null;

// The run's buttons, at the foot of its page.
export const runFoot = (app) => {
  const run = shownRun(app);
  return run && runActs(app, run);
};
export function runActs(app, run) {
  const folder = run.hasFolder && (!run.copy || run.copy.state !== "removed");
  if (!run.open && !folder) return null;
  return h(
    "div",
    { class: "page-foot" },
    run.open && h("button", { type: "button", class: "edge-btn", onclick: () => app.act(run.paused ? "resumeRun" : "pauseRun", { runId: run.id }) }, icon(run.paused ? "icon-play" : "icon-pause"), run.paused ? "Resume" : "Pause"),
    run.open && h("button", { type: "button", class: "edge-btn", onclick: () => app.act("stopRun", { runId: run.id }) }, icon("i-stop"), "Stop"),
    folder && h("button", { type: "button", class: "edge-btn", onclick: () => app.act("openRunFolder", { runId: run.id }, { silent: true }) }, run.copy ? "Open the copy" : "Open folder"),
  );
}

// What the lead may do, in short, under the team, with the way to change it.
export function mayDoBlock(app, leadName = null) {
  const view = app.state.view;
  const policy = view.settings.leadPolicy;
  const lead = (view.current?.team ?? []).find((seat) => seat.lead);
  const name = leadName ?? lead?.roleLabel ?? "The lead";
  const can = new Set();
  for (const chat of view.app.chats ?? []) {
    const tools = policy?.tools?.[chat.id];
    if (tools?.web) can.add("search the web");
    if (tools?.files) can.add("use files in the run\u{2019}s own folder");
    if (tools?.commands) can.add("run commands in a sandbox");
  }
  return h(
    "div",
    { class: "page-row" },
    h("span", {}, h("b", { text: `What ${name} may do` }), h("small", { text: `Its team may ${listed([...can]) || "only answer in words"}. Files outside the folder: ${policy?.outside === "never" ? "never" : "it asks you"}.` })),
    h("button", { type: "button", class: "quiet-btn", onclick: () => openLead(app) }, "Change"),
  );
}

// ---- settings: what the lead may do ---------------------------------------------------------
const ASK_FIRST = ["Install software", "Spend beyond your plan", "Push, merge or publish", "Send anything in your name", "Delete what can\u{2019}t be restored", "Connect an account"];
const NEVER = ["Use another of your accounts to get around a limit", "Let a skill change its tools or these settings", "Write to your Claude Code skill files", "Write in your project folder itself", "Run commands outside a sandbox", "Read or share passwords and keys", "Say yes to its own questions", "Hide or change its record", "Change its own limits or these settings"];
// How long a run may go (H7, D280): one setting; answers and rounds follow.
const LENGTHS = [
  [30, "30 min"],
  [120, "2 hours"],
  [480, "8 hours"],
  [1440, "24 hours"],
  ["done", "Until it\u{2019}s done"],
];
// The share of each AI's week kept for the person (D297).
const KEEPS = [
  [0, "Nothing"],
  [0.1, "10%"],
  [0.2, "20%"],
  [0.3, "30%"],
];

async function change(app, value) {
  const reply = await app.act("changeLeadPolicy", { change: value }, { silent: true });
  $("#leadError").textContent = reply.ok ? "" : reply.message;
  renderLead(app);
  return reply.ok;
}

function renderLead(app) {
  const view = app.state.view;
  // What the lead does in the app by itself, and what it learned (H6).
  const trust = trustTable(app, view.leadTrust, () => renderLead(app));
  const policy = view.settings.leadPolicy;
  const limits = policy.limits;
  const few = (key, label, values) => {
    // A number of the person's own, from before, stays among them.
    const all = [...new Set([...values, limits[key]])].sort((a, b) => a - b);
    return segOf(label, all.map((n) => [n, String(n)]), limits[key], (value) => change(app, { limit: { key, value } }));
  };
  replace(
    $("#leadSheet"),
    lineOf(
      "A run may go on for",
      limits.open ? "It goes on until the lead says it is done or you stop it. With no milestone in 6 hours of work, it stops and asks you." : `At most ${limits.answers} answers and ${limits.rounds} rounds. Then it stops, says what is left, and Go on gives it the same time again.`,
      segOf("A run may go on for", LENGTHS, limits.open ? "done" : limits.minutes, (length) => change(app, { length })),
    ),
    lineOf("Leave for your own use", "Of each AI\u{2019}s week. A run gives that AI nothing more until its week starts again.", segOf("Leave for your own use", KEEPS, policy.keep, (keep) => change(app, { keep }))),
    lineOf("The lead chooses a model for each step", "The smallest that does the step well. Off: the model you chose for that AI in the chat.", switchOf(policy.pickModels !== false, "The lead chooses a model for each step", () => change(app, { pickModels: policy.pickModels === false }))),
    // The judges (D310): on or off, and who.
    judgesSetting(app, { policy, choices: view.settings.judgeChoices ?? [], change: (value) => change(app, value), redraw: () => renderLead(app) }),
    lineOf("AIs at once", null, few("atOnce", "AIs at once", [1, 2, 3, 4])),
    lineOf("Tries again per step", null, few("retries", "Tries again per step", [0, 1, 2])),
    lineOf("Keep the PC awake during a run", "The screen still turns off and locks as you set it", switchOf(policy.keepAwake !== false, "Keep the PC awake during a run", () => change(app, { keepAwake: policy.keepAwake === false }))),
    lineOf("Files outside the copy", null, segOf("Files outside the copy", [["ask", "Ask me"], ["never", "Never"]], policy.outside, (outside) => change(app, { outside }))),
    lineOf("Which tools each AI has", "In runs and in every chat", h("button", { type: "button", class: "edge-btn", onclick: () => openSettings(app, "tools") }, "Open")),
    lineOf("Without asking", "Plans, hands out steps, picks skills, works in a copy, runs the check, asks for corrections, reports"),
    lineOf("Always asks you", "Bringing changes into your project, where the project says so. A new skill or a change to one, until it has learned."),
    lineOf("No AI can yet", ASK_FIRST.map((text) => text[0].toLowerCase() + text.slice(1)).join(", ")),
    lineOf("Never", NEVER.map((text) => text[0].toLowerCase() + text.slice(1)).join(", ")),
    trust,
  );
}

export function openLead(app) {
  openSettings(app, "team");
}

export function initLead(app) {
  $('#settingsPage [data-section="team"]').addEventListener("click", () => {
    $("#leadError").textContent = "";
    renderLead(app);
  });
}
