// A reply's work as the Claude desktop app shows it (H6, D226 and D227): the
// steps folded into one line that says what was done, opened into bullet
// lines; Claude's thinking as one quiet line; a task list as a checklist; and
// who is doing what, with their AI and model. Used by chats that came in from
// Claude Code and by the lead's runs.
//
// Folding changes only what is shown: every step is still one press away.

import { h, icon, replace } from "./dom.js";

const PAGE = 40;

const number = (n) => Number(n ?? 0).toLocaleString("en-US");
const times = (n) => (n === 1 ? "once" : n === 2 ? "twice" : `${number(n)} times`);
const many = (n, one, more = `${one}s`) => `${number(n)} ${n === 1 ? one : more}`;

// What each kind of step reads as in the folded line.
const ACT_WORDS = {
  read: (n) => `read ${many(n, "file")}`,
  edit: (n) => `edited ${many(n, "file")}`,
  write: (n) => `changed ${many(n, "file")}`,
  run: (n) => `ran ${many(n, "command")}`,
  command: (n) => `ran ${many(n, "command")}`,
  picture: (n) => `made ${many(n, "picture")}`,
  site: (n) => `${many(n, "step")} on a website`,
  browse: (n) => `${many(n, "step")} in a research browser`,
  program: (n) => `used a program\u{2019}s tool ${times(n)}`,
  app: (n) => `used the app ${times(n)}`,
  shot: (n) => `took ${many(n, "picture")} of the app`,
  search: (n) => `searched ${times(n)}`,
  web: (n) => `searched the web ${times(n)}`,
  page: (n) => `read ${many(n, "page")}`,
  skill: (n) => `used ${many(n, "skill")}`,
  note: (n) => `read ${many(n, "note")}`,
  ask: (n) => (n === 1 ? "asked you a question" : `asked you ${number(n)} questions`),
  plan: () => "showed you a plan",
  helper: (n) => `used ${many(n, "helper")}`,
  other: (n) => many(n, "other step"),
};

// The kinds of some steps, in the order each first happened; a file read or
// changed twice counts once. Each step is { act, target }.
export function actsOf(steps) {
  const seen = new Map();
  for (const step of steps) {
    const act = ACT_WORDS[step.act] ? step.act : "other";
    if (!seen.has(act)) seen.set(act, { act, n: 0, targets: new Set() });
    const entry = seen.get(act);
    if (["read", "edit", "page", "skill"].includes(act) && step.target) entry.targets.add(step.target);
    else entry.n += 1;
  }
  return [...seen.values()].map((entry) => ({ act: entry.act, n: entry.n + entry.targets.size }));
}

// "Read 9 files, searched 6 times, edited 2 files": the first kind in bold.
export function actsWords(acts, failed = 0) {
  const words = acts.filter((entry) => entry.n > 0).map((entry) => (ACT_WORDS[entry.act] ?? ACT_WORDS.other)(entry.n));
  if (words.length === 0) return [];
  const first = words[0][0].toUpperCase() + words[0].slice(1);
  return [h("b", { text: first }), words.length > 1 ? `, ${words.slice(1).join(", ")}` : "", failed > 0 && h("span", { class: "did-bad", text: `, ${failed} failed` })];
}

// What is being done right now, from the last thing done: "Reading PhaseTwo.cs".
const DOING = [
  [/^Read the page /, "Reading the page "],
  [/^Read /, "Reading "],
  [/^Searched the web/, "Searching the web"],
  [/^Searched /, "Searching "],
  [/^Looked for /, "Looking for "],
  [/^Edited /, "Editing "],
  [/^Changed /, "Changing "],
  [/^Wrote /, "Writing "],
  [/^Ran /, "Running "],
];
export function doingWords(label) {
  const text = String(label ?? "");
  for (const [from, to] of DOING) if (from.test(text)) return text.replace(from, to);
  return text;
}

// What stays open while the page is drawn again.
function memo(app) {
  app.state.work ??= { open: new Set(), shown: new Map() };
  return app.state.work;
}

// The folded line. `items()` gives the bullet lines, each a list item's
// contents and whether it failed; they are made only when it is opened.
// The line is one button, kept while it is shown; only its words change.
export function workFold(app, { key, words, items, count, open: openAll = false, cls = "" }) {
  const state = memo(app);
  const box = h("div", { class: `did${cls ? ` ${cls}` : ""}`, dataset: { work: key } });
  const line = h("button", { type: "button", class: "did-line" });
  const list = h("ul", { class: "did-list" });
  const isOpen = () => openAll || state.open.has(key);
  const draw = () => {
    const open = isOpen();
    box.classList.toggle("open", open);
    line.setAttribute("aria-expanded", String(open));
    replace(line, words);
    if (!open) {
      list.remove();
      return;
    }
    const all = items();
    const shown = Math.min(all.length, state.shown.get(key) ?? PAGE);
    replace(
      list,
      all.slice(0, shown).map((item) => h("li", { class: item.bad ? "bad" : item.now ? "now" : "" }, item.nodes)),
      shown < all.length &&
        h(
          "li",
          { class: "did-more" },
          h(
            "button",
            {
              type: "button",
              class: "link",
              onclick: () => {
                state.shown.set(key, shown + PAGE);
                draw();
              },
            },
            `Show ${number(Math.min(PAGE, all.length - shown))} more of ${number(count ?? all.length)}`,
          ),
        ),
    );
    if (!list.isConnected) box.append(list);
  };
  line.addEventListener("click", () => {
    if (state.open.has(key)) state.open.delete(key);
    else state.open.add(key);
    draw();
  });
  box.append(line);
  draw();
  // Drawn again in place when something inside it opens or closes.
  box.redraw = draw;
  return box;
}

// Claude's thinking as one quiet line; its words on a press.
export function thoughtWords(seconds) {
  if (seconds === null || seconds === undefined) return "Thought";
  if (seconds < 1) return "Thought for a moment";
  if (seconds < 90) return `Thought for ${many(Math.round(seconds), "second")}`;
  return `Thought for ${many(Math.round(seconds / 60), "minute")}`;
}

// A task list as a checklist: each item done, being done now, or next, and
// who has it where that is known.
const CHECK = "check";
export function checklist(title, items) {
  if (!items || items.length === 0) return null;
  const done = items.filter((item) => item.state === "done").length;
  return h(
    "div",
    { class: "checklist" },
    h("b", { text: `${title}, ${done} of ${items.length} done` }),
    h(
      "ul",
      {},
      items.map((item) =>
        h(
          "li",
          { class: item.state },
          h("span", { class: "box", "aria-hidden": "true" }, item.state === "done" && icon(CHECK, "")),
          h("span", { class: "task", title: item.text, text: item.text }),
          item.small,
          item.by && h("span", { class: "by" }, item.by),
        ),
      ),
    ),
  );
}

// Who is doing a piece of the work: their avatar, what they are, the AI and
// model, how it stands, the job they were given, and their work folded.
export function whoCard({ avatar, title, task = null, model, state, stateWords, job, work, extra = [], key, since = null }) {
  return h(
    "div",
    { class: "who", dataset: key ? { who: key } : {} },
    h("div", { class: "who-head" }, avatar, h("b", { text: title }), task && h("span", { class: "task", title: task, text: task }), model && h("span", { class: "m", text: model }), (stateWords || since) && h("span", { class: `state${state ? ` ${state}` : ""}`, text: stateWords, dataset: since ? { since, words: stateWords } : {} })),
    job && h("div", { class: "job", title: job, text: job }),
    work,
    ...extra,
  );
}
