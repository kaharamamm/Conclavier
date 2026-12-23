// The Memory tab (H3, D180 to D182): what this project remembers, grouped by
// what each note is, with where it came from. Every note can be changed,
// pinned or forgotten; a rule is only ever the person's. Nothing here is
// written by the page itself: each change is a named action of the main
// process, one transaction with its line in the ledger.
//
// Also here: the Settings page, whose sections fill themselves when opened.

import { renderAccounts } from "./accountspage.js";
import { renderFolderSettings } from "./folder.js";
import { $, $$, h, icon, replace } from "./dom.js";
import { whenLabel } from "./logic.js";
import { renderSettingsRows } from "./claudecode.js";

const when = (iso) => { const words = whenLabel(iso); return words.startsWith("Today") || words.startsWith("Yesterday") ? words[0].toLowerCase() + words.slice(1) : words; };

// What a note says of where it came from.
function fromLine(app, note) {
  const words = [];
  if (note.state === "replaced") words.push(`Replaced by \u{201c}${note.replacedBy ?? "a newer note"}\u{201d}`);
  else words.push(note.writtenBy === "person" ? "You wrote this" : `Noted by ${note.writer}`);
  if (note.state !== "replaced" && note.sourceConversation && note.writtenBy !== "person") words.push(`from ${note.sourceConversation}`);
  if (note.everyProject && note.kind !== "about_you") words.push("every project");
  if (note.thisChat) words.push("this chat only");
  words.push(when(note.at));
  return h("small", { class: "from", text: words.join(", ") });
}

function noteRow(app, note) {
  const gone = note.state === "replaced";
  const elsewhere = note.sourceConversationId && note.sourceConversation && note.sourceConversationId !== app.state.view.current?.conversation?.id;
  const mark = gone ? null : note.pinned ? "Pinned" : note.isNew ? "New" : null;
  return h(
    "div",
    { class: `mem${gone ? " replaced" : ""}`, dataset: { note: note.id } },
    h("span", { class: "words" }, h("b", { text: note.body }), fromLine(app, note)),
    mark && h("span", { class: `tag${mark === "New" ? " new" : ""}`, text: mark }),
    gone
      ? h("button", { type: "button", class: "quiet-btn", onclick: () => app.act("restoreNote", { id: note.id }) }, "Bring back")
      : h(
          "button",
          {
            type: "button",
            class: "icon-btn more-btn",
            "aria-label": "What can be done with this note",
            "aria-haspopup": "menu",
            onclick: (event) =>
              app.menu(event.currentTarget, [
                { label: "Change", icon: "i-edit", run: () => openNote(app, { note }) },
                ...(note.kind === "rule" ? [] : [{ label: note.pinned ? "Unpin" : "Pin", icon: "i-note", run: () => app.act("pinNote", { id: note.id, pinned: !note.pinned }) }]),
                ...(elsewhere ? [{ label: "Open the chat it came from", icon: "chat", run: () => app.openChat(note.sourceConversationId) }] : []),
                "-",
                { label: "Forget", icon: "x", run: () => forget(app, note) },
              ]),
          },
          "\u{22ef}",
        ),
  );
}

async function forget(app, note) {
  const reply = await app.act("forgetNote", { id: note.id });
  if (reply.ok) app.toast("Forgotten. The AIs no longer get it.", false, { label: "Undo", run: () => app.act("restoreNote", { id: note.id }) });
}

// The search is asked of the main process, and its answer is shown in place
// of the groups until the box is emptied.
let searched = null;
let searchTimer = null;
let searchAsked = 0;
// Asked again when the notes may have changed, so that a note forgotten,
// pinned or changed from the results is shown as it is now (D362).
async function ask(app, conversationId, text) {
  const mine = (searchAsked += 1);
  const reply = await app.api.searchMemory({ conversationId, search: text });
  if (mine !== searchAsked || !reply?.ok || app.state.view.current?.conversation?.id !== conversationId) return;
  searched = reply.memory;
  renderMemoryGroups(app);
}
function search(app, text) {
  clearTimeout(searchTimer);
  searchAsked += 1;
  const conversation = app.state.view.current?.conversation;
  if (!conversation) return;
  if (text.trim() === "") {
    searched = null;
    renderMemoryGroups(app);
    return;
  }
  searchTimer = setTimeout(() => ask(app, conversation.id, text), 220);
}

function renderMemoryGroups(app) {
  const holder = $("#memoryGroups");
  if (!holder) return;
  const memory = searched ?? app.state.view.current?.memory;
  if (!memory) return;
  // The person's own rules first: they hold everywhere.
  const groups = memory.groups.filter((group) => group.notes.length > 0).sort((a, b) => (b.kind === "rule") - (a.kind === "rule"));
  if (groups.length === 0) {
    replace(holder, searched ? h("p", { class: "empty-note", text: "No note matches that." }) : h("div", { class: "nothing" }, h("b", { text: "Nothing remembered yet" }), h("p", { text: "Notes come by themselves after an answer, or you add one." })));
    return;
  }
  replace(
    holder,
    groups.map((group) =>
      h("div", { class: "mem-group", dataset: { kind: group.kind } }, h("h3", { title: group.hint, text: group.title }), h("div", { class: "mem-list" }, group.notes.map((note) => noteRow(app, note)))),
    ),
  );
}

export function renderMemory(app) {
  const panel = $("#memory");
  const current = app.state.view.current;
  const memory = current?.memory ?? null;
  // New notes are marked on the button of the page.
  $("#tab-memory").dataset.new = memory?.newCount ? String(memory.newCount) : "";
  $("#tab-memory").title = memory?.newCount ? `${memory.newCount} new note${memory.newCount === 1 ? "" : "s"}` : "";
  if (!memory) {
    searched = null;
    replace(panel, h("p", { class: "empty-note", text: current?.sample ? "The sample workspace has no memory." : "Open a conversation to see what its project remembers." }));
    return;
  }
  // The box and the switch are kept while the tab is redrawn, so typing is not lost.
  let box = $("#memorySearch", panel);
  if (!box || panel.dataset.for !== current.conversation.id) {
    searched = null;
    panel.dataset.for = current.conversation.id;
    box = h("input", { type: "search", id: "memorySearch", placeholder: "Search", "aria-label": "Search memory", oninput: (event) => search(app, event.target.value) });
    replace(
      panel,
      h(
        "div",
        { class: "memory" },
        h("label", { class: "find-field" }, icon("search"), box),
        h(
          "div",
          { class: "line capture" },
          h("div", {}, h("b", { text: "Remember by itself" }), h("small", { id: "captureWho" })),
          h("button", { type: "button", class: "toggle", id: "captureToggle", role: "switch", "aria-label": "Remember by itself", onclick: () => app.act("setSetting", { key: "memoryCapture", value: !app.state.view.current.memory.capture }) }),
        ),
        h("div", { id: "memoryGroups" }),
        h("p", { class: "memory-how", id: "memoryHow" }),
      ),
    );
  }
  const toggle = $("#captureToggle", panel);
  toggle.setAttribute("aria-checked", String(memory.capture));
  toggle.classList.toggle("off", !memory.capture);
  toggle.title = memory.capture ? "Notes are kept by themselves after each answer." : "Nothing is noted by itself. Your own notes still work.";
  renderMemoryGroups(app);
  const taker = app.state.view.settings.noteTaker ? (app.state.view.ais ?? []).find((ai) => ai.id === app.state.view.settings.noteTaker)?.label : null;
  $("#captureWho", panel).textContent = !memory.capture ? "Off. Your own notes still work." : taker ? `${taker} takes the notes` : "After each answer";
  replace($("#memoryHow", panel), `For ${memory.scope}. Each AI is given only the notes that matter for the message, shown in \u{201c}What it was given\u{201d}. A forgotten note is gone for the AIs; the messages are kept. Who takes the notes, on your own plan: `, h("button", { type: "button", class: "link", onclick: () => app.openSettings("memory") }, "Change"));
  if (searched && box.value.trim() !== "") ask(app, current.conversation.id, box.value);
}

// At the head of the page.
export const memoryActs = (app) => app.state.view.current?.memory && h("button", { type: "button", class: "quiet-btn", id: "noteAdd", onclick: () => openNote(app, {}) }, icon("plus"), "Add a note");

// Opening the tab marks its new notes as seen.
export async function memoryOpened(app) {
  const memory = app.state.view.current?.memory;
  if (memory?.newCount > 0) await app.act("markNotesSeen", { conversationId: app.state.view.current.conversation.id }, { silent: true });
}

// ---- adding or changing a note ---------------------------------------------------------
export function openNote(app, { note = null } = {}) {
  const dialog = $("#noteDialog");
  const conversation = app.state.view.current?.conversation;
  if (!conversation) return;
  $("#noteTitle").textContent = note ? "Change the note" : "Add a note";
  $("#noteKindField").hidden = note !== null;
  let kind = note?.kind ?? "decided";
  $("#noteBody").value = note?.body ?? "";
  $("#noteError").textContent = "";
  const every = () => {
    for (const chip of $$("#noteKind .chip")) {
      chip.classList.toggle("on", chip.dataset.value === kind);
      chip.setAttribute("aria-checked", String(chip.dataset.value === kind));
    }
    $("#noteEveryField").hidden = note !== null || kind !== "rule";
    $("#noteHint").textContent = kind === "about_you" ? "About you is shared with every project." : kind === "rule" ? "Only you can add or change a rule. Every AI gets it." : "One short line. Never a password or a key.";
  };
  for (const chip of $$("#noteKind .chip"))
    chip.onclick = () => {
      kind = chip.dataset.value;
      every();
    };
  $("#noteEvery").checked = false;
  every();
  $("#noteForm").onsubmit = async (event) => {
    event.preventDefault();
    const body = $("#noteBody").value;
    const reply = note
      ? await app.act("changeNote", { id: note.id, body }, { silent: true })
      : await app.act("addNote", { conversationId: conversation.id, kind, body, everyProject: $("#noteEvery").checked }, { silent: true });
    if (!reply.ok) {
      $("#noteError").textContent = reply.message;
      return;
    }
    dialog.close();
  };
  dialog.showModal();
  $("#noteBody").focus();
}

// ---- settings ----------------------------------------------------------------------------
// A page of its own (D371): the sections on the left, one at a time on the right.
export function openSettings(app, section = null) {
  app.state.section = section ?? app.state.section ?? "general";
  app.goTo("settings");
  $(`#settingsPage [role=tab][data-section="${app.state.section}"]`)?.click();
}

// The same buttons through every redraw: only which one is on is brought up to date.
function mark(id, value) {
  for (const one of $$(`${id} button`)) {
    one.classList.toggle("on", one.dataset.value === value);
    one.setAttribute("aria-checked", String(one.dataset.value === value));
  }
}
export function renderSettings(app) {
  if ($("#settingsPage").hidden) return renderAccounts(app, false);
  const { settings, ais = [] } = app.state.view;
  $("#memoryCaptureSetting").checked = settings.memoryCapture !== false;
  $("#reduceMotion").checked = settings.reduceMotion;
  $("#foldListSetting").checked = settings.foldList !== false;
  mark("#themeSetting", settings.theme ?? "system");
  mark("#textSizeSetting", settings.textSize ?? "normal");
  mark("#sendWithSetting", settings.sendWith ?? "enter");
  $("#notifySetting").checked = settings.notify !== false;
  renderFolderSettings(app);
  const ctrl = settings.sendWith === "ctrl_enter";
  $("#keysSend").textContent = ctrl ? "Ctrl+Enter" : "Enter";
  $("#keysLine").textContent = ctrl ? "Enter" : "Shift+Enter";
  // One row for each AI: the note-taker is chosen by AI, and a project on
  // another account of it has its notes taken there (H6).
  const takers = ais.filter((ai) => ai.connectionId && ai.id === ai.adapterId);
  const taker = $("#noteTakerSetting");
  if (document.activeElement !== taker) {
    replace(
      taker,
      h("option", { value: "auto", text: takers.length > 0 ? `Chosen by itself, ${takers[0].label} first` : "Chosen by itself", selected: !settings.noteTaker }),
      takers.map((ai) => h("option", { value: ai.id, text: ai.label, selected: settings.noteTaker === ai.id })),
    );
  }
  taker.closest(".setting-row").hidden = ais.length === 0;
  renderSettingsRows(app);
  showSection(app.state.section ?? "general");
  renderAccounts(app, app.state.section === "accounts");
}

function showSection(name) {
  for (const tab of $$("#settingsPage [role=tab]")) {
    const on = tab.dataset.section === name;
    tab.setAttribute("aria-selected", String(on));
    if (on) $("#settingsTitle").textContent = tab.textContent;
  }
  for (const pane of $$("#settingsPage [data-pane]")) pane.hidden = pane.dataset.pane !== name;
}

export function initSettings(app) {
  $("#settingsBtn").addEventListener("click", () => openSettings(app));
  $("#memoryCaptureSetting").addEventListener("change", (event) => app.act("setSetting", { key: "memoryCapture", value: event.target.checked }));
  $("#noteTakerSetting").addEventListener("change", (event) => app.act("setSetting", { key: "noteTaker", value: event.target.value === "auto" ? null : event.target.value }));
  $("#reduceMotion").addEventListener("change", (event) => app.act("setSetting", { key: "reduceMotion", value: event.target.checked }));
  for (const one of $$("#themeSetting button")) one.addEventListener("click", () => app.act("setSetting", { key: "theme", value: one.dataset.value }));
  for (const one of $$("#textSizeSetting button")) one.addEventListener("click", () => app.act("setSetting", { key: "textSize", value: one.dataset.value }));
  for (const one of $$("#sendWithSetting button")) one.addEventListener("click", () => app.act("setSetting", { key: "sendWith", value: one.dataset.value }));
  $("#notifySetting").addEventListener("change", (event) => app.act("setSetting", { key: "notify", value: event.target.checked }));
  $("#foldListSetting").addEventListener("change", (event) => app.act("setSetting", { key: "foldList", value: event.target.checked }));
  for (const tab of $$("#settingsPage [role=tab]")) {
    tab.addEventListener("click", () => {
      app.state.section = tab.dataset.section;
      showSection(tab.dataset.section);
      renderAccounts(app, tab.dataset.section === "accounts");
      $("#whole").scrollTop = 0;
    });
  }
}
