// The list on the left (H8, D371, D372): the person's own projects and chats,
// and the sample workspace in a section of its own. A chat says what kind it
// is by its icon, that something in it waits for the person by a yellow dot,
// and who is working in it by a square in that AI's colour.
//
// Sample records are never listed among the person's own. They sit together
// under Sample workspace, which is there only while the sample is, so no row
// needs a mark of its own and every name can be read whole.

import { $, h, icon, replace } from "./dom.js";
import { KIND_ICON, chatShown, placeOf, square } from "./frame.js";
import { markOf } from "./logic.js";

const plural = (n, one) => `${n} ${one}${n === 1 ? "" : "s"}`;

// A row, and its menu: from the three dots, or a press of the right button.
function rowWithMenu(button, label, items, app) {
  const more = h("button", {
    class: "row-menu",
    type: "button",
    "aria-label": label,
    "aria-haspopup": "menu",
    text: "\u{22ef}",
    onclick: (event) => app.menu(event.currentTarget, items()),
  });
  const row = h("div", { class: "nav-row" }, button, more);
  row.addEventListener("contextmenu", (event) => {
    event.preventDefault();
    app.menu(more, items(), { x: event.clientX, y: event.clientY });
  });
  return row;
}

// Who is working there, and whether something waits for the person.
function marks({ waits, working }) {
  if (!waits && !working?.length) return null;
  return h("em", {}, (working ?? []).map(square), waits && h("i", { class: "wdot" }), h("span", { class: "sr-only", text: [working?.length ? "An AI is working" : null, waits ? "Waiting for you" : null].filter(Boolean).join(". ") }));
}

const sampleItem = (app) => ({ label: "Remove the sample workspace\u{2026}", icon: "x", run: () => app.removeSample() });

const foldedOf = (app) => (app.state.foldedProjects ??= new Set());

function projectRow(app, project, selected, open) {
  const chats = project.conversations;
  const button = h(
    "button",
    {
      class: `nav-btn project${open ? " open" : ""}${selected && placeOf(app) === "project" ? " active" : ""}`,
      type: "button",
      title: project.name,
      "aria-expanded": String(open),
      dataset: { project: project.id },
      // The open project folds and unfolds; any other is opened, at its last chat.
      onclick: () => {
        const folded = foldedOf(app);
        if (selected && chatShown(app)) {
          if (folded.has(project.id)) folded.delete(project.id);
          else folded.add(project.id);
          app.render();
          return;
        }
        folded.delete(project.id);
        app.act("selectProject", { id: project.id });
      },
    },
    icon(open ? "i-down" : "i-right", "icon chev"),
    icon(open ? "i-open" : "folder"),
    h("span", { class: "label", text: project.name }),
    !open && marks({ waits: chats.some((chat) => chat.waits), working: [...new Set(chats.flatMap((chat) => chat.working ?? []))] }),
  );
  return rowWithMenu(
    button,
    `More for ${project.sample ? "sample " : ""}project ${project.name}`,
    () =>
      project.sample
        ? // A sample project holds only sample chats.
          [{ label: "Rename\u{2026}", icon: "i-edit", run: () => app.renameProject(project) }, "-", sampleItem(app)]
        : [
            { label: "New chat here", icon: "plus", run: () => app.newChatIn(project.id) },
            { label: "Project page", icon: "gear", run: () => app.openProjectPage(project.id) },
            project.folder && { label: "Open folder", icon: "i-open", run: () => app.act("revealProjectFolder", { projectId: project.id }, { silent: true }) },
            { label: "Rename\u{2026}", icon: "i-edit", run: () => app.renameProject(project) },
          ].filter(Boolean),
    app,
  );
}

export function chatItems(app, conversation) {
  const archive = conversation.archived
    ? { label: "Restore", icon: "undo", run: () => app.act("archiveConversation", { id: conversation.id, archived: false }) }
    : { label: "Archive", icon: "i-inbox", run: () => app.act("archiveConversation", { id: conversation.id, archived: true }) };
  const rename = { label: "Rename\u{2026}", icon: "i-edit", run: () => app.renameConversation(conversation) };
  // A sample chat stays in the sample workspace: it is not moved among the person's own.
  if (conversation.sample) return [rename, archive, "-", sampleItem(app)];
  const move = { label: "Move to\u{2026}", icon: "folder", run: () => app.moveConversation(conversation) };
  return conversation.archived ? [archive, rename, move] : [rename, move, archive];
}

function chatRow(app, conversation, { sub, active }) {
  const button = h(
    "button",
    {
      class: `nav-btn chat-row${sub ? " side-sub" : ""}${active ? " active" : ""}`,
      type: "button",
      title: conversation.title,
      "aria-current": active ? "page" : null,
      dataset: { conversation: conversation.id },
      onclick: () => app.openChat(conversation.id),
    },
    icon(KIND_ICON[conversation.kind ?? conversation.mode] ?? "chat"),
    h("span", { class: "label", text: conversation.archived ? `${conversation.title} (archived)` : conversation.title }),
    // Brought in from Claude Code (H6).
    conversation.fromClaudeCode && h("small", { class: "from-mark", text: "Claude Code" }),
    marks(conversation),
  );
  return rowWithMenu(button, `More for ${conversation.sample ? "sample " : ""}chat ${conversation.title}`, () => chatItems(app, conversation), app);
}

function archivedRows(app, key, archived, sub, selected) {
  if (archived.length === 0) return [];
  const shown = app.state.showArchived.has(key);
  const toggle = h(
    "button",
    {
      class: `nav-btn more-rows${sub ? " side-sub" : ""}`,
      type: "button",
      "aria-expanded": String(shown),
      onclick: () => {
        if (shown) app.state.showArchived.delete(key);
        else app.state.showArchived.add(key);
        app.render();
      },
    },
    h("span", { class: "label", text: `${shown ? "Hide" : "Show"} archived (${archived.length})` }),
  );
  return [toggle, ...(shown ? archived.map((conversation) => chatRow(app, conversation, { sub, active: conversation.id === selected })) : [])];
}

// Projects, each followed by its chats while it is the open one.
function projectRows(app, projects, selectedProject, selectedChat) {
  const rows = [];
  for (const project of projects) {
    const selected = selectedProject === project.id;
    const open = selected && !foldedOf(app).has(project.id);
    rows.push(projectRow(app, project, selected, open));
    if (!open) continue;
    const chats = [...project.conversations.map((conversation) => chatRow(app, conversation, { sub: true, active: conversation.id === selectedChat })), ...archivedRows(app, project.id, project.archived, true, selectedChat)];
    if (chats.length > 0) rows.push(h("div", { class: "threads" }, chats));
  }
  return rows;
}

// The app's mark (D341): who is in the open chat, and a round mark in the
// middle when something there waits for the person.
function renderMark(view) {
  const { seats, waits } = markOf(view);
  const mark = $("#brandMark");
  mark.classList.toggle("waits", waits);
  for (const seat of mark.querySelectorAll(".seat")) seat.setAttribute("class", `seat ${seats[seat.dataset.seat] ?? ""}`.trim());
}

function count(node, n, words) {
  node.hidden = n === 0;
  node.textContent = n > 99 ? "99+" : String(n);
  node.title = words;
}

export function renderSidebar(app) {
  const { view } = app.state;
  const place = placeOf(app);
  renderMark(view);
  // What is marked is what is on screen: no chat while a page of its own is.
  const selected = place === "chat" ? view.settings.selectedConversationId : null;
  const selectedProject = view.settings.selectedProjectId;
  const own = (rows) => rows.filter((row) => !row.sample);
  const sample = (rows) => rows.filter((row) => row.sample);

  const waiting = view.home?.count ?? 0;
  count($("#homeCount"), waiting, `${plural(waiting, "thing")} waiting for you`);
  for (const [id, on] of [["homeNav", "home"], ["libraryNav", "files"], ["skillsNav", "skills"], ["servicesNav", "services"], ["sitesNav", "site"], ["settingsBtn", "settings"]]) {
    $(`#${id}`).classList.toggle("active", place === on);
    if (place === on) $(`#${id}`).setAttribute("aria-current", "page");
    else $(`#${id}`).removeAttribute("aria-current");
  }
  $("#servicesNav").hidden = view.services !== true;
  $("#sitesNav").hidden = (view.current?.sites ?? []).length === 0;
  const skills = view.skillsWaiting ?? 0;
  const skillCount = $("#skillsNav .count") ?? $("#skillsNav").appendChild(h("span", { class: "count" }));
  count(skillCount, skills, `${plural(skills, "suggestion")} waiting for you`);

  // ---- the person's own ---------------------------------------------------------
  const projects = projectRows(app, own(view.projects), selectedProject, selected);
  if (projects.length === 0) projects.push(h("p", { class: "side-empty", text: "No project yet." }));
  replace($("#projectList"), projects);

  const recent = own(view.recent).map((conversation) => chatRow(app, conversation, { sub: false, active: conversation.id === selected }));
  recent.push(...archivedRows(app, "loose", own(view.recentArchived), false, selected));
  $("#recentSection").hidden = recent.length === 0;
  replace($("#recentList"), recent);

  // ---- the sample workspace, apart ------------------------------------------------
  const samples = [
    ...projectRows(app, sample(view.projects), selectedProject, selected),
    ...sample(view.recent).map((conversation) => chatRow(app, conversation, { sub: false, active: conversation.id === selected })),
    ...archivedRows(app, "sample-loose", sample(view.recentArchived), false, selected),
  ];
  $("#sampleSection").hidden = samples.length === 0;
  replace($("#sampleList"), samples);
}

// The menu behind the plus beside Projects.
export const projectAddItems = (app) => [
  { label: "New project\u{2026}", icon: "folder", run: () => app.newProject() },
  app.state.view.sampleLoaded ? sampleItem(app) : { label: "Add the sample workspace", icon: "copy", run: () => app.act("loadSample", {}) },
];
