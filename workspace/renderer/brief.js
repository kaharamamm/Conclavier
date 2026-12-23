// A brief for the lead (H7, D289, D290; design/h7-brief): the card an AI's
// draft is shown in, the side panel's card that asks for one, and the line in
// the project's box. The page names a draft by its message and a kept brief
// by its id; where it goes and what it commits are the main process's.

import { $, h, icon } from "./dom.js";
import { markdownNodes } from "./markdown.js";
import { whenWords } from "./logic.js";
import { findAi } from "./limits.js";

// The draft being changed: its message, the text so far, and where the caret
// was, so that a redraw of the chat gives it back as it was.
let editing = null;

const characters = (text) => `${text.length.toLocaleString("en-US")} characters`;
const short = (commit) => (commit ? commit.slice(0, 7) : "");

// The lines of two texts, as kept, removed and added: the longest common
// run of lines kept, the rest marked. Small texts only, as a brief is.
export function lineDiff(before, after) {
  const a = String(before ?? "").replace(/\r\n?/g, "\n").split("\n");
  const b = String(after ?? "").replace(/\r\n?/g, "\n").split("\n");
  if (a.length * b.length > 4_000_000) return null;
  const rows = Array.from({ length: a.length + 1 }, () => new Uint32Array(b.length + 1));
  for (let i = a.length - 1; i >= 0; i -= 1) for (let j = b.length - 1; j >= 0; j -= 1) rows[i][j] = a[i] === b[j] ? rows[i + 1][j + 1] + 1 : Math.max(rows[i + 1][j], rows[i][j + 1]);
  const out = [];
  let i = 0;
  let j = 0;
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && a[i] === b[j]) {
      out.push({ kind: "same", text: a[i] });
      i += 1;
      j += 1;
    } else if (i < a.length && (j === b.length || rows[i + 1][j] >= rows[i][j + 1])) {
      // What was taken out comes before what took its place.
      out.push({ kind: "del", text: a[i] });
      i += 1;
    } else {
      out.push({ kind: "add", text: b[j] });
      j += 1;
    }
  }
  return out;
}

async function keep(app, message) {
  const text = editing?.messageId === message.id ? editing.text : null;
  const reply = await app.act("keepBrief", { messageId: message.id, ...(text !== null ? { text } : {}), startLead: false }, { silent: true });
  const result = reply.result ?? {};
  if (!reply.ok || result.ok === false) {
    app.toast(result.message ?? reply.message, true);
    return;
  }
  editing = null;
  app.toast(result.same ? "Your folder already has this brief, so nothing was committed." : `Kept as docs/brief.md: commit ${short(result.commit)} on ${result.branch}, not pushed.`);
  app.render();
}

async function undo(app, briefId) {
  const reply = await app.act("undoBrief", { briefId }, { silent: true });
  const result = reply.result ?? {};
  if (!reply.ok || result.ok === false) app.toast(result.message ?? reply.message, true);
  else app.toast(`The brief was taken back out, with a new commit, ${short(result.commit)}.`);
}

function editor(app, message) {
  const area = h("textarea", { class: "brief-edit", spellcheck: "false", "aria-label": "The brief, yours to change", dataset: { brief: message.id } });
  area.value = editing.text;
  const note = () => {
    editing.text = area.value;
    editing.start = area.selectionStart;
    editing.end = area.selectionEnd;
    editing.scroll = area.scrollTop;
  };
  for (const kind of ["input", "select", "keyup", "click", "scroll"]) area.addEventListener(kind, note);
  area.addEventListener("focus", () => (editing.focused = true));
  area.addEventListener("blur", () => (editing.focused = false));
  return area;
}

// After the chat is drawn again: the draft being changed gets its caret back.
export function restoreBriefEdit() {
  if (!editing?.focused) return;
  const area = $(`textarea.brief-edit[data-brief="${editing.messageId}"]`);
  if (!area || document.activeElement === area) return;
  area.focus({ preventScroll: true });
  area.setSelectionRange(editing.start ?? area.value.length, editing.end ?? area.value.length);
  area.scrollTop = editing.scroll ?? 0;
}

// The draft, as a card under the AI's name: read whole, changed, kept.
export function briefCard(app, message) {
  const brief = message.brief;
  const kept = brief.kept && !brief.kept.undone ? brief.kept : null;
  const mine = editing?.messageId === message.id;
  const text = mine ? editing.text : message.body;
  const changes = brief.kind === "update" && brief.previous !== null && !mine ? lineDiff(brief.previous, message.body) : null;
  const changed = changes ? changes.filter((line) => line.kind !== "same").length : 0;
  const who = message.authorLabel;
  const pill = kept ? "Kept" : brief.kept?.undone ? "Taken back out" : "Not kept yet";
  const body = mine
    ? editor(app, message)
    : changes
      ? [
          h("div", { class: "brief-diff", role: "group", "aria-label": "What changed" }, changed === 0 ? h("div", { class: "same", text: "Nothing changed from the brief kept last." }) : changes.filter((line, index) => line.kind !== "same" || changes[index - 1]?.kind !== "same" || changes[index + 1]?.kind !== "same").map((line) => h("div", { class: line.kind, text: `${line.kind === "add" ? "+ " : line.kind === "del" ? "\u{2212} " : "  "}${line.text}` }))),
          h("details", { class: "brief-whole" }, h("summary", { text: "The whole brief" }), h("div", { class: "md" }, markdownNodes(h, message.body))),
        ]
      : h("div", { class: "md" }, markdownNodes(h, message.body));
  // One place starts the work: the Brief page (H8, D358).
  const open = () => h("button", { type: "button", class: "primary", onclick: () => app.showTab("brief") }, "Open the brief");
  const acts = kept
    ? [
        open(),
        kept.commit && h("button", { type: "button", class: "quiet-btn", onclick: () => undo(app, kept.id) }, "Undo"),
        h("button", { type: "button", class: "quiet-btn", onclick: () => app.act("revealBrief", { projectId: app.state.view.current?.project?.id }, { silent: true }).then((reply) => (reply.result?.ok === false ? app.toast(reply.result.message, true) : null)) }, "Open it"),
        h("small", { text: kept.commit ? `Kept as docs/brief.md: commit ${short(kept.commit)}, under your git name, not pushed.` : "Kept as docs/brief.md: your folder already had it." }),
      ]
    : [
        !mine && open(),
        h("button", { type: "button", class: mine ? "primary" : "quiet-btn", onclick: () => keep(app, message) }, "Keep it"),
        mine
          ? h("button", { type: "button", class: "quiet-btn", onclick: () => ((editing = null), app.render()) }, "Undo my changes")
          : h("button", { type: "button", class: "quiet-btn", onclick: () => ((editing = { messageId: message.id, text: message.body, focused: true }), app.render()) }, "Change it"),
        h("button", { type: "button", class: "quiet-btn", onclick: () => app.act("makeBrief", { conversationId: app.state.view.current.conversation.id, kind: brief.kind }) }, `Ask ${who} again`),
        h("small", { text: "Goes into your folder as docs/brief.md: one commit under your git name, nothing pushed. Undo is one press." }),
      ];
  return h(
    "div",
    { class: "brief-card", dataset: { briefMessage: message.id } },
    h("div", { class: "brief-head" }, icon("file"), h("b", { text: brief.kind === "update" ? "The brief, updated" : "The brief for the lead" }), h("span", { class: "muted", text: `${changes ? `${changed} ${changed === 1 ? "line" : "lines"} changed, ` : ""}draft by ${who}, ${characters(text)}${mine ? ", with your changes" : ""}` }), h("span", { class: "pill", text: pill })),
    h("div", { class: "brief-body" }, body),
    h("div", { class: "brief-foot" }, acts),
  );
}

// The side panel of a chat with one AI in a project: the brief, asked for on a press.
export function briefSide(app) {
  const current = app.state.view.current;
  const brief = current?.brief;
  const conversation = current?.conversation;
  if (!brief || conversation?.mode !== "direct" || conversation.sample) return null;
  const ai = (current.rosters?.direct ?? []).find((seat) => seat.ai);
  const who = (ai?.connectionId ? findAi(app, ai.connectionId)?.label : null) ?? ai?.roleLabel ?? "the AI";
  const busy = (current.openRequests ?? []).length > 0;
  const kind = brief.kept ? "update" : "make";
  return h(
    "div",
    { class: "brief-side" },
    h("h2", { text: "A brief for the lead" }),
    h("p", { text: brief.kept ? `${brief.projectName} has a brief, kept ${whenWords(brief.kept.keptAt)}. When you have settled more, ${who} writes the new one and you see what changed.` : `When the plan is complete, ${who} writes what you approved as one brief for the Team Lead. You read it before anything goes.` }),
    h("div", { class: "count" }, icon("check"), `${brief.decided} decided ${brief.decided === 1 ? "note" : "notes"} in ${brief.projectName}, `, h("button", { type: "button", class: "link", onclick: () => app.showTab("memory") }, "Memory")),
    !brief.folder && h("small", { text: "The brief is kept in the project\u{2019}s folder: link one on the project\u{2019}s page first." }),
    h("div", {}, h("button", { type: "button", class: "primary", disabled: busy, title: busy ? `Wait until ${who} has answered.` : "", onclick: () => app.act("makeBrief", { conversationId: conversation.id, kind }) }, brief.kept ? "Update the brief" : "Make the brief")),
  );
}
