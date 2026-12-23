// The judges of a Team Lead run on screen (D310): who judges, in Settings
// and on a run's plan card; each judge's card while it works and its
// verdict after; the lead's answer to each finding; the line of a judge that
// was skipped; and the person's card when a finding still breaks the goal
// after the last round.
//
// Everything shown is what the main process said. The page asks for a
// change of the judges, or gives its answer on the card, by ids; it never
// says what a judge found.

import { $, askHead, h, icon, lineOf, replace, switchOf } from "./dom.js";
import { square } from "./frame.js";
import { doingWords, whoCard } from "./work.js";
import { seenEnough } from "./seen.js";

const TONE = { "claude-code": ["claude", "Cl", "Claude"], "codex-chat": ["chatgpt", "GP", "ChatGPT"], antigravity: ["gemini", "Ge", "Gemini"] };
const EFFORTS = ["low", "medium", "high"];
const MAX = 5;

const nameOf = (adapter, choices = []) => choices.find((choice) => choice.adapter === adapter)?.label ?? TONE[adapter]?.[2] ?? adapter;
export const avatarOf = (entry) => {
  const tone = entry.ai ?? TONE[entry.adapter]?.[0] ?? null;
  return square(tone);
};
const modelWords = (judge) => [judge.model, judge.effort && `${judge.effort}`].filter(Boolean).join(", ");
// "Claude, ChatGPT and Gemini"
export const andList = (names) => (names.length <= 1 ? (names[0] ?? "") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`);

// ---- who judges: Settings and one run ---------------------------------------------------------
// The list with Change, Remove and Add a judge. `change` sends one change,
// as policy.mjs's changeJudges reads it; the row being changed is held in
// app.state.judgeEdit, by where it is shown.
export function judgeList(app, { where, judges, choices, change, redraw }) {
  const editing = app.state.judgeEdit?.where === where ? app.state.judgeEdit : null;
  const edit = (next) => {
    app.state.judgeEdit = next ? { where, ...next } : null;
    redraw();
  };
  const editor = (index) => {
    // Every AI that runs here; one not connected now can be kept, not chosen anew.
    const ais = choices.filter((choice) => choice.connected || choice.adapter === editing.adapter);
    const chosen = ais.find((choice) => choice.adapter === editing.adapter) ?? ais[0] ?? null;
    const models = chosen?.models ?? [];
    const model = models.find((entry) => entry.model === editing.model) ?? models[0] ?? null;
    const efforts = model?.efforts?.length ? model.efforts : EFFORTS;
    const save = async () => {
      const judge = { adapter: chosen.adapter, model: model?.model ?? null, effort: efforts.includes(editing.effort) ? editing.effort : null };
      const ok = await change(index === "new" ? { add: judge } : { set: { index, ...judge } });
      if (ok) edit(null);
    };
    return h(
      "div",
      { class: "judge-row editing" },
      avatarOf({ adapter: chosen?.adapter }),
      h(
        "span",
        { class: "judge-pick" },
        h("select", { "aria-label": "AI", onchange: (event) => edit({ ...editing, adapter: event.target.value, model: null }) }, ais.map((choice) => h("option", { value: choice.adapter, text: choice.connected ? choice.label : `${choice.label} (not connected)`, selected: choice.adapter === chosen?.adapter }))),
        h("select", { "aria-label": "Model", disabled: models.length === 0, onchange: (event) => edit({ ...editing, model: event.target.value }) }, models.length ? models.map((entry) => h("option", { value: entry.model, text: entry.model, selected: entry.model === model?.model })) : h("option", { text: "its own model" })),
        h("select", { "aria-label": "Effort", onchange: (event) => edit({ ...editing, effort: event.target.value }) }, efforts.map((effort) => h("option", { value: effort, text: `${effort} effort`, selected: effort === (efforts.includes(editing.effort) ? editing.effort : efforts.includes("medium") ? "medium" : efforts[0]) }))),
      ),
      h("span", { class: "jacts" }, h("button", { type: "button", class: "primary", disabled: !chosen, onclick: save }, "Save"), h("button", { type: "button", class: "quiet-btn", onclick: () => edit(null) }, "Cancel")),
    );
  };
  return h(
    "div",
    { class: "judge-list" },
    judges.map((judge, index) =>
      editing?.index === index
        ? editor(index)
        : h(
            "div",
            { class: "judge-row" },
            avatarOf(judge),
            h("span", {}, h("b", { text: nameOf(judge.adapter, choices) }), h("small", { text: [judge.model ?? "its own model", judge.effort ? `${judge.effort} effort` : null].filter(Boolean).join(", ") })),
            h(
              "span",
              { class: "jacts" },
              h("button", { type: "button", class: "quiet-btn", onclick: () => edit({ index, adapter: judge.adapter, model: judge.model, effort: judge.effort ?? "medium" }) }, "Change"),
              h("button", { type: "button", class: "quiet-btn", disabled: judges.length === 1, title: judges.length === 1 ? "One judge is enough; turn judges off to have none." : "", onclick: () => change({ remove: index }) }, "Remove"),
            ),
          ),
    ),
    editing?.index === "new" && editor("new"),
    judges.length < MAX && editing?.index !== "new" && h("div", { class: "add" }, h("button", { type: "button", class: "quiet-btn", disabled: !choices.some((choice) => choice.connected), onclick: () => edit({ index: "new", adapter: choices.find((choice) => choice.connected)?.adapter ?? null, model: null, effort: "medium" }) }, "Add a judge")),
  );
}

// The row in Settings, The lead: on or off, and the list.
export function judgesSetting(app, { policy, choices, change, redraw }) {
  const judges = policy.judges ?? { on: false, list: [] };
  return [
    lineOf("Judges check the finished work", "Each is new every time, and looks at the work against your goal. The lead fixes or answers what they find. After 2 rounds you decide.", switchOf(judges.on, "Judges check the finished work", () => change({ judges: { on: !judges.on } }))),
    judges.on && h("div", { class: "judges-setting" }, judgeList(app, { where: "settings", judges: judges.list, choices, change: async (one) => change({ judges: one }), redraw })),
  ];
}

// The Plan page's row: who judges this run, and Change until judging starts.
export function judgesRow(app, run) {
  const judges = run?.judges;
  if (!judges?.inProject || (!judges.on && !judges.changeable)) return null;
  const choices = app.state.view.settings.judgeChoices ?? [];
  const names = andList(judges.list.map((judge) => nameOf(judge.adapter, choices)));
  return h(
    "div",
    { class: "page-row" },
    h("span", {}, h("b", { text: judges.on ? "Judges check this run" : "This run is not judged" }), judges.on && h("small", { text: names })),
    judges.changeable && run.open && h("button", { type: "button", class: "quiet-btn", onclick: () => openRunJudges(app, run.id) }, "Change"),
  );
}

// Change for one run: a small dialog with the same list.
export function openRunJudges(app, runId) {
  app.state.judgeEdit = null;
  renderRunJudges(app, runId);
  $("#judgesDialog").showModal();
}

function renderRunJudges(app, runId) {
  const run = (app.state.view.current?.runs ?? []).find((candidate) => candidate.id === runId);
  const choices = app.state.view.settings.judgeChoices ?? [];
  const redraw = () => renderRunJudges(app, runId);
  if (!run || !run.judges.changeable) {
    replace($("#judgesSheet"), h("p", { class: "dialog-note", text: "The judges of this run started; they are not changed now." }));
    return;
  }
  const change = async (one) => {
    const reply = await app.act("changeRunJudges", { runId, change: one }, { silent: true });
    $("#judgesError").textContent = reply.ok ? "" : reply.message;
    redraw();
    return reply.ok;
  };
  replace(
    $("#judgesSheet"),
    h("button", { type: "button", class: "switch-row", "aria-pressed": String(run.judges.on), onclick: () => change({ on: !run.judges.on }) }, h("span", { class: `toggle${run.judges.on ? "" : " off"}`, "aria-hidden": "true" }), run.judges.on ? "Judges check this run\u{2019}s finished work" : "This run is not judged"),
    run.judges.on && judgeList(app, { where: `run:${runId}`, judges: run.judges.list, choices, change, redraw }),
  );
}

// ---- the judging, in the chat ------------------------------------------------------------------

// A: a judge at work, its card saying what it does now.
function judgingCard(app, judge) {
  const count = judge.doing?.count ?? 0;
  return whoCard({
    key: judge.id,
    avatar: avatarOf(judge),
    title: `${judge.name} is looking`,
    model: modelWords(judge),
    state: "now",
    stateWords: "",
    since: judge.since,
    work: count > 0 ? h("p", { class: "who-did" }, h("b", { text: doingWords(judge.doing.last ?? "") || "Looking" }), `, ${count} step${count === 1 ? "" : "s"} so far`) : h("p", { class: "who-did", text: "Starting\u{2026}" }),
  });
}

// B and C: a judge's verdict, each finding with the lead's answer to it.
function verdictCard(judge) {
  const blocking = judge.findings.filter((finding) => finding.kind === "blocks");
  const small = judge.findings.filter((finding) => finding.kind !== "blocks");
  const fact = (label, value) => [h("span", { text: label }), h("span", { text: value })];
  const verdict = { approved: "approves", findings: blocking.length > 0 ? "does not approve" : "approves, with small things", skipped: "was skipped", unreadable: "could not be read", failed: "did not finish", stopped: "was stopped" }[judge.state] ?? judge.state;
  return h(
    "div",
    { class: "judge" },
    h("div", { class: "top" }, avatarOf(judge), h("b", { text: `${judge.name} ${verdict}` }), h("small", { text: modelWords(judge) })),
    judge.state === "approved" && h("p", { class: "doing", text: "Found nothing that keeps the goal from being met." }),
    judge.why && h("p", { class: "doing", text: judge.why }),
    [...blocking, ...small].map((finding) =>
      h(
        "div",
        { class: "finding" },
        h("p", {}, h("span", { class: `tag${finding.kind === "blocks" ? " blocks" : ""}`, text: finding.kind === "blocks" ? "Breaks the goal" : "Small" }), finding.breaks),
        ...fact("Where", finding.where),
        ...fact("Shows it", finding.seen),
        finding.answer &&
          h(
            "div",
            { class: "answer" },
            finding.answer.step ? [h("b", { text: "Fixed by" }), `step ${finding.answer.step}${finding.answer.to ? `, ${finding.answer.to}` : ""}`] : finding.answer.reason ? [h("b", { text: "Not changed" }), finding.answer.reason] : [h("b", { text: "Not answered" }), "The lead gave this finding no step and no reason."],
          ),
      ),
    ),
    judge.dropped > 0 && h("p", { class: "dropped", text: `${judge.dropped} remark${judge.dropped === 1 ? "" : "s"} left out: it named no place and no evidence.` }),
  );
}

// Every round of the run's judging: the cards, the skipped lines (E) and what
// came of each round.
export function judgingNodes(app, run) {
  const judges = run.judges;
  if (!judges || judges.each.length === 0) return [];
  const nodes = [];
  for (let round = 1; round <= judges.rounds; round += 1) {
    const mine = judges.each.filter((judge) => judge.round === round);
    if (mine.length === 0) continue;
    const skipped = mine.filter((judge) => judge.state === "skipped");
    const judged = mine.filter((judge) => judge.state !== "skipped");
    nodes.push(
      h(
        "div",
        { class: "judges", dataset: { judges: `${run.id}:${round}` } },
        h("div", { class: "round-line judges-head" }, `The judges, round ${round}`),
        judged.map((judge) => (judge.state === "judging" ? judgingCard(app, judge) : verdictCard(judge))),
      ),
    );
    if (skipped.length) {
      const by = mine.filter((judge) => judge.state === "approved" || judge.state === "findings").map((judge) => judge.name);
      nodes.push(h("div", { class: "event-line", role: "note" }, h("span", { class: "mark", "aria-hidden": "true" }, icon("shield", "")), h("span", {}, `${skipped.map((judge) => judge.why).join(" ")}${by.length ? ` Judged by ${andList(by)}.` : ""}`)));
    }
  }
  for (const line of judges.lines.filter((one) => one.kind === "not")) nodes.push(h("div", { class: "event-line", role: "note" }, h("span", { class: "mark", "aria-hidden": "true" }, icon("shield", "")), h("span", { text: line.text })));
  return nodes;
}

// D: after the last round a finding still breaks the goal. One press, a
// second after the card was shown; no answer, the run waits. The card is
// made once and brought up to date in place.
const cards = new Map();

async function answer(app, askId, choice, event) {
  // A real press of the pointer, and nothing else.
  if (!event.isTrusted || event.detail < 1) return;
  const card = event.currentTarget.closest(".ask-card");
  card.dataset.busy = "1";
  for (const button of card.querySelectorAll("button")) button.disabled = true;
  const reply = await app.act("answerJudgesAsk", { askId, choice });
  card.dataset.busy = "0";
  // Refused, it still waits: its buttons can be pressed again (D362).
  if (!reply.ok) for (const button of card.querySelectorAll("button")) button.disabled = false;
}

export function judgesCard(app, run, ask) {
  let card = cards.get(ask.id);
  if (!card) {
    const things = ask.findings.length;
    // "ChatGPT found the cache still grows with no limit."
    const lower = (text) => text.replace(/[.\s]+$/, "").replace(/^([A-Z])(?=[a-z\s])/, (first) => first.toLowerCase());
    const said = ask.findings.map((finding) => `${finding.by} found ${lower(finding.seen)}`).join("; ");
    // The first sentence of each answer: the whole of it is in the findings.
    const first = (text) => { const sentence = String(text).match(/^.*?[.!?](?=\s|$)/)?.[0] ?? String(text); return sentence.length > 200 ? `${sentence.slice(0, 199).trimEnd()}\u{2026}` : sentence.replace(/[.\s]+$/, ""); };
    const answered = ask.answered.length ? ` The lead had answered: \u{201c}${[...new Set(ask.answered.map((one) => first(one.reason)))].join("; ")}.\u{201d}` : "";
    card = h(
      "div",
      { class: "ask-card lead-ask", dataset: { ask: ask.id } },
      askHead("Yours to decide", `The judges still find ${things} thing${things === 1 ? "" : "s"} after ${ask.round} round${ask.round === 1 ? "" : "s"}`),
      h("p", { class: "ask-why", text: `${ask.done} of ${ask.total} step${ask.total === 1 ? "" : "s"} ${ask.done === 1 ? "is" : "are"} done${ask.check === "passed" ? " and the check passes" : ""}. Round ${ask.round}, new sessions: ${ask.approved.length ? `${andList(ask.approved)} approved, ` : ""}${said}.${answered}` }),
      h(
        "div",
        { class: "ask-acts" },
        h("button", { type: "button", class: "primary", disabled: true, onclick: (event) => answer(app, ask.id, "accept", event) }, "Accept the work"),
        h("button", { type: "button", class: "quiet-btn", disabled: true, onclick: (event) => answer(app, ask.id, "more", event) }, "One more round"),
        h("button", { type: "button", class: "quiet-btn see", onclick: () => document.querySelector(`[data-judges="${run.id}:${ask.round}"]`)?.scrollIntoView({ block: "start", behavior: "smooth" }) }, "See the findings"),
        h("small", { class: "ask-note", text: "No answer: the run waits" }),
      ),
    );
    cards.set(ask.id, card);
  }
  const open = ask.state === "open";
  $(".pill", card).textContent = open ? "The run waits" : ask.state === "allowed" ? (ask.answer === "accept" ? "You accepted the work" : "You asked for one more round") : "No longer needed";
  for (const button of card.querySelectorAll(".ask-acts button:not(.see), .ask-acts .ask-note")) button.hidden = !open;
  card.classList.toggle("decided", !open);
  if (open) {
    const ready = seenEnough(ask.id, $(".ask-acts", card), () => judgesCard(app, run, ask));
    for (const button of card.querySelectorAll(".ask-acts button:not(.see)")) button.disabled = !ready || card.dataset.busy === "1";
  }
  return card;
}
