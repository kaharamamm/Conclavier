// Find a chat (H6 polish): by its title or by words in its messages, the
// person's own chats only. Ctrl+K or the sidebar opens it; Enter or a press
// opens the chat. Typing waits a moment before it asks, and says so.

import { $, h, replace } from "./dom.js";
import { whenWords } from "./logic.js";

let timer = null;
let asked = 0;
let found = [];
let foundFor = ""; // the words the results are of
let at = 0;

function rows(app) {
  const list = $("#findList");
  const text = $("#findInput").value.trim();
  if (text.length < 2) {
    replace(list, h("p", { class: "find-note", text: "Type two letters or more." }));
    return;
  }
  if (found.length === 0) {
    replace(list, h("p", { class: "find-note", text: `No chat has \u{201c}${text}\u{201d} in it.` }));
    return;
  }
  replace(
    list,
    found.map((one, index) =>
      h(
        "button",
        { type: "button", class: `find-row${index === at ? " at" : ""}`, role: "option", "aria-selected": String(index === at), onclick: () => go(app, one) },
        h("span", { class: "find-title" }, h("b", { text: one.title }), h("small", { text: [one.project ?? "No project", one.archived ? "archived" : null, whenWords(one.at)].filter(Boolean).join(", ") })),
        one.piece && h("span", { class: "find-piece", text: one.piece }),
      ),
    ),
  );
}

async function go(app, one) {
  $("#findDialog").close();
  await app.openChat(one.id);
}

// Enter opens a result of the words that are in the box now: while they are
// still being looked for, it opens nothing until they are found (D362).
async function enter(app) {
  const text = $("#findInput").value.trim();
  if (foundFor !== text) {
    clearTimeout(timer);
    await search(app);
    if (foundFor !== text || $("#findInput").value.trim() !== text || !$("#findDialog").open) return;
  }
  if (found[at]) go(app, found[at]);
}

async function search(app) {
  const text = $("#findInput").value.trim();
  const mine = ++asked;
  if (text.length < 2) {
    found = [];
    foundFor = "";
    rows(app);
    return;
  }
  replace($("#findList"), h("p", { class: "find-note", role: "status" }, h("span", { class: "spinner", "aria-hidden": "true" }), " Looking\u{2026}"));
  const reply = await app.act("searchChats", { text }, { silent: true });
  if (mine !== asked) return;
  found = reply.ok ? reply.result.found : [];
  foundFor = reply.ok ? text : "";
  at = 0;
  if (!reply.ok) replace($("#findList"), h("p", { class: "find-note", text: reply.message ?? "It could not look." }));
  else rows(app);
}

export function openFind(app) {
  const dialog = $("#findDialog");
  if (dialog.open) return;
  clearTimeout(timer);
  asked += 1;
  $("#findInput").value = "";
  found = [];
  foundFor = "";
  rows(app);
  dialog.showModal();
  $("#findInput").focus();
}

export function initFind(app) {
  $("#findNav").addEventListener("click", () => openFind(app));
  $("#findInput").addEventListener("input", () => {
    clearTimeout(timer);
    timer = setTimeout(() => search(app), 200);
  });
  $("#findInput").addEventListener("keydown", (event) => {
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      if (found.length === 0) return;
      at = (at + (event.key === "ArrowDown" ? 1 : found.length - 1)) % found.length;
      rows(app);
      $("#findList .find-row.at")?.scrollIntoView({ block: "nearest" });
    } else if (event.key === "Enter") {
      event.preventDefault();
      enter(app);
    }
  });
  // A press outside the box closes it.
  $("#findDialog").addEventListener("click", (event) => {
    if (event.target === event.currentTarget) event.currentTarget.close();
  });
}
