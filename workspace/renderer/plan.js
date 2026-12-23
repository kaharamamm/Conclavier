// The Brief page (H8, D358; design/h8-brainstorm): the brief one AI wrote
// from what the person decided, what the other found when it checked it, and
// one press that starts the work. While a team builds, where it is, as the
// lead keeps it, beside the brief. The page gives a draft or a kept brief by
// its id, and a text of the person's own; the rest is the main process's.

import { $, h, icon, replace } from "./dom.js";
import { markdownNodes } from "./markdown.js";
import { buildersEditor, done } from "./brainstorm.js";

const TIME = { hour: "2-digit", minute: "2-digit" };
function day(iso) {
  const at = new Date(iso);
  const clock = at.toLocaleTimeString("en-GB", TIME);
  return at.toDateString() === new Date().toDateString() ? clock : `${at.toLocaleDateString("en-GB", { day: "numeric", month: "long" })}, ${clock}`;
}
const WRITING = { writing: "is writing it from what you decided", checking: "is checking it against the chat", fixing: "is correcting it" };

export const hasPlan = (view) => Boolean(view?.current?.plan && (view.current.plan.state !== "none" || view.current.plan.build?.here));

// The brief being changed, for each project: its box, kept while the page is
// drawn again and while the person looks at another chat.
const edits = new Map();
const projectOf = (app) => app.state.view.current?.conversation?.projectId ?? app.state.view.current?.project?.id ?? null;
// A start that waits for its answer: one press starts one team.
let starting = false;
let drawn = null;
// What the page puts in its head and at its foot, kept with what it shows.
let ends = [null, null];
export const briefEnds = () => ends;

function checkedLine(plan) {
  const check = plan.draft?.check;
  if (!check) return null;
  if (check.by === null) return h("div", { class: "checked" }, h("span", { text: "No other AI could check it against the chat." }));
  const words = check.failed
    ? `${check.by} could not finish checking it against the chat.`
    : !check.found
      ? `${check.by} checked it against the chat and found nothing missing.`
      : `${check.by} checked it against the chat. ${check.fixed ? `${plan.draft.by} went through what it found.` : "What it found is not in the brief yet: press Edit where it is right."}`;
  return h("div", { class: "checked" }, h("span", {}, words, check.found && h("details", {}, h("summary", { text: "What it found" }), h("div", { class: "md" }, markdownNodes(h, check.found)))));
}

// The brief's own first heading says what the page's does.
const bodyOf = (text) => markdownNodes(h, text.replace(/^\s*#\s+[^\n]*\n+/, ""));

function hereSheet(build) {
  const part = (title, list, none) => [h("h3", { text: title }), list.length > 0 ? h("ul", { class: title === "Left" ? "left" : "" }, list.map((text) => h("li", { text }))) : h("p", { class: "muted", text: none })];
  return h(
    "div",
    { class: "brief-sheet here" },
    h("h3", { class: "sheet-title" }, "Where we are", h("small", { text: `kept by the lead, ${day(build.hereAt)}` })),
    part("Built", build.here.built, "Nothing yet."),
    build.here.differs.length > 0 && part("Different from the brief", build.here.differs, ""),
    part("Left", build.here.left, "Nothing."),
  );
}

export function renderPlan(app) {
  const page = $("#briefSheet");
  if (!hasPlan(app.state.view)) {
    drawn = null;
    ends = [null, null];
    replace(page);
    return;
  }
  const plan = app.state.view.current.plan;
  const { draft, kept, build } = plan;
  const shown = draft ?? kept;
  const id = draft?.messageId ?? kept?.id ?? null;
  const project = projectOf(app);
  const editing = edits.get(project) ?? null;
  const stale = editing !== null && !editing.saving && (editing.id !== id || editing.was !== shown?.text);
  const writing = WRITING[plan.state] ?? null;
  const open = build?.open === true;
  // Drawn again only when something on it changed: what is open stays open,
  // and a button stays the one it was.
  const key = JSON.stringify([project, plan.projectName, plan.folder, plan.state, plan.by, draft, kept, plan.versions.map((one) => one.id), plan.builders, open, build?.here ?? null, build?.hereAt ?? null, editing !== null, stale, starting]);
  if (drawn === key && page.firstChild && (!editing || editing.area.isConnected)) return;
  drawn = key;
  const had = editing && document.activeElement === editing.area ? editing.area.scrollTop : null;

  // The page and the buttons around it change together: they act on what is shown.
  const edit = () => {
    const area = h("textarea", { class: "brief-edit", spellcheck: "false", "aria-label": "The brief, yours to change" });
    area.value = shown.text;
    edits.set(project, { id, area, was: shown.text });
    app.render();
    area.setSelectionRange(0, 0);
    area.focus();
    area.scrollTop = 0;
  };
  const leave = () => {
    edits.delete(project);
    app.render();
  };
  const save = async () => {
    const text = editing ? { text: editing.area.value } : {};
    if (editing) editing.saving = true;
    const reply = await done(app, "keepBrief", draft ? { messageId: draft.messageId, ...text, startLead: false } : { briefId: kept.id, ...text, was: kept.text });
    if (!reply) {
      if (editing) editing.saving = false;
      return;
    }
    app.toast(open ? "Kept. The team that works now goes on with the brief it began with." : reply.commit ? `Kept as docs/brief.md: commit ${reply.commit.slice(0, 7)}, not pushed.` : "Your folder already has this brief.");
    leave();
  };
  const start = async () => {
    // A kept brief that was changed here is kept first, then the work starts.
    if (!draft && editing) {
      if (!(await done(app, "keepBrief", { briefId: kept.id, text: editing.area.value, was: kept.text }))) return;
      const now = app.state.view.current?.plan?.kept;
      edits.delete(project);
      if (now && (await done(app, "startTeam", { briefId: now.id }))) await app.showTab("conversation");
      return;
    }
    const text = editing ? { text: editing.area.value } : {};
    if (!(await done(app, "startTeam", draft ? { messageId: draft.messageId, ...text } : { briefId: kept.id }))) return;
    edits.delete(project);
    await app.showTab("conversation");
  };
  const startOnce = async () => {
    if (starting) return;
    starting = true;
    app.render();
    try {
      await start();
    } finally {
      starting = false;
      app.render();
    }
  };
  const once = (fn) => async (event) => {
    const button = event.currentTarget;
    button.disabled = true;
    await fn();
    button.disabled = false;
  };

  const words = writing
    ? `${plan.by ?? "An AI"} ${writing}.`
    : draft
      ? `Written by ${draft.by} from what you decided. ${open ? "The team that works now keeps the brief it began with: keep this one for the next build, or tell the lead what changed." : "Nothing starts until you press."}`
      : kept
        ? kept.byHand ? "Changed in your folder, by your own hand." : `Last changed ${day(kept.at)}${kept.by ? `, by your message to ${kept.by}` : ""}`
        : "";
  const canStart = Boolean(shown) && !open && !writing && plan.folder && Boolean(plan.builders?.lead);
  const canEdit = Boolean(shown) && !writing;
  const undoChanges = () => {
    editing.area.value = editing.was;
    editing.area.focus();
  };
  ends = [
    canEdit && (editing ? h("button", { type: "button", class: "quiet-btn", onclick: undoChanges }, "Undo my changes") : h("button", { type: "button", class: "quiet-btn", id: "editBrief", onclick: edit }, icon("i-edit"), "Edit")),
    canEdit &&
      (editing || draft || canStart) &&
      h(
        "div",
        { class: "page-foot" },
        canStart && h("button", { type: "button", class: "go-btn", id: "startTeam", disabled: starting, onclick: startOnce }, plan.builders.who === "one" ? `Start ${plan.builders.lead}` : "Start the team"),
        (editing || draft) && h("button", { type: "button", class: canStart ? "edge-btn" : "go-btn", id: "keepBrief", disabled: !plan.folder, onclick: once(save) }, "Keep it"),
        editing && h("button", { type: "button", class: "edge-btn", onclick: leave }, "Cancel"),
      ),
  ];
  const sheet = editing
    ? h("div", { class: "brief-sheet" }, editing.area)
    : shown
      ? h("div", { class: "brief-sheet" }, build?.here && h("h3", { class: "sheet-title" }, "What you want"), h("div", { class: "md" }, bodyOf(shown.text)), checkedLine(plan))
      : h("div", { class: "brief-sheet" }, h("p", { class: "muted", text: writing ? "It is shown here when it is written." : "There is no brief yet." }));
  replace(
    page,
    words && h("p", { class: "brief-by", role: "status", text: words }),
    stale && h("p", { class: "plan-note", text: "The brief changed while you were editing. Yours replaces it when you keep it." }),
    shown && !plan.folder && h("p", { class: "plan-note", text: "The brief is kept in the project\u{2019}s folder: link one on the project\u{2019}s page first." }),
    build?.here && hereSheet(build),
    sheet,
    plan.versions.length > 0 && !editing && h("details", { class: "plan-versions" }, h("summary", { text: "Earlier versions" }), plan.versions.map((one) => h("details", {}, h("summary", { text: day(one.at) }), h("div", { class: "brief-sheet" }, h("div", { class: "md" }, bodyOf(one.text)))))),
  );
  if (editing && had !== null) {
    editing.area.focus({ preventScroll: true });
    editing.area.scrollTop = had;
  }
}

// Beside the page: who builds it, to change before the start.
// Kept while nothing of it changed, so an open list stays open.
let team = null;
const teamKey = (chatId, names, { who, lead, members }) => JSON.stringify([chatId, names, who, lead, [...members].sort()]);
export function planTeam(app) {
  const plan = app.state.view.current?.plan;
  const builders = plan?.builders;
  if (!builders?.lead || plan.build?.open || !plan.chatId) return null;
  const members = builders.who === "one" ? [builders.lead] : builders.members;
  const key = teamKey(plan.chatId, builders.names, { ...builders, members });
  if (team?.key === key) return team.node;
  const made = { key };
  made.node = buildersEditor({
    ...builders,
    members,
    onchange: async (value) => {
      made.key = teamKey(plan.chatId, builders.names, value);
      if (await done(app, "chooseBuilders", { conversationId: plan.chatId, ...value })) return;
      // Refused: what is on record is shown again.
      team = null;
      app.render();
    },
  });
  team = made;
  return made.node;
}
