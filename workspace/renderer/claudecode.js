// Your Claude Code chats (H6, D216 to D223): the first time they are brought
// in (one sheet: what was found, then how it goes), a chat that came in (its
// banner, each reply's steps, thinking and helpers, pictures as pictures), the
// box in the right column, and Settings.
//
// The page names nothing on disk and starts nothing by itself: bringing them
// in is the person's press, and the main process finds the folders.

import { $, h, icon, replace } from "./dom.js";
import { markdownNodes } from "./markdown.js";
import { actsOf, actsWords, checklist, thoughtWords, whoCard, workFold } from "./work.js";

const STEPS_SHOWN = 6;
const VERBS = new Set(["Read", "Edited", "Wrote", "Ran", "Searched", "Looked", "Used", "Loaded", "Updated", "Asked", "Showed"]);

const number = (n) => Number(n ?? 0).toLocaleString("en-US");
const plural = (n, word) => `${number(n)} ${word}${n === 1 ? "" : "s"}`;
const bytes = (n) => (n >= 2 ** 30 ? `${(n / 2 ** 30).toFixed(1)} GB` : n >= 2 ** 20 ? `${Math.round(n / 2 ** 20)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const day = (iso) => {
  if (!iso) return "";
  const at = new Date(iso);
  return `${at.getDate()} ${MONTHS[at.getMonth()]}`;
};
const span = (first, last) => (day(first) === day(last) ? day(first) : `${day(first)} to ${day(last)}`);
const minutes = (seconds) => (seconds === null || seconds === undefined ? null : seconds < 90 ? "about a minute left" : `about ${Math.round(seconds / 60)} minutes left`);

// What is open of a chat that came in, kept while the page is redrawn.
function memo(app) {
  app.state.claudeCode ??= { open: new Map(), texts: new Map(), helpers: new Map(), expanded: new Set(), allSteps: false, offered: false };
  return app.state.claudeCode;
}

// ---- a reply that came in -------------------------------------------------------------------
function stepIcon(line) {
  if (/^(Read the page|Searched the web)/.test(line)) return "globe";
  if (/^(Read|Edited|Wrote)\b/.test(line)) return "file";
  if (/^Ran\b/.test(line)) return "term";
  if (/^(Searched|Looked|Loaded)\b/.test(line)) return "search";
  if (/^Used the skill/.test(line)) return "skill";
  return "flow";
}

function stepWords(line) {
  const changed = /^(.*) (\+\d+ −\d+)$/.exec(line);
  const text = changed ? changed[1] : line;
  const space = text.indexOf(" ");
  const verb = space > 0 ? text.slice(0, space) : "";
  const words = VERBS.has(verb) && !/^(Read the page|Searched the web|Looked for|Searched for|Used the skill|Loaded tools|Updated the|Asked you|Showed you)/.test(text) ? [verb, " ", h("span", { class: "what", text: text.slice(space + 1) })] : [h("span", { class: VERBS.has(verb) ? "" : "what", text })];
  return [...words, changed && h("span", { class: "ok", text: ` ${changed[2]}` })];
}

// The words kept for a part (a result, the thinking, a report), asked for on a press.
async function toggleText(app, part, redraw) {
  const state = memo(app);
  if (state.open.has(part.id)) {
    state.open.delete(part.id);
    redraw();
    return;
  }
  state.open.set(part.id, true);
  if (part.localText !== undefined) state.texts.set(part.id, part.localText);
  if (!state.texts.has(part.id)) {
    const reply = await app.act("importedPart", { id: part.id }, { silent: true });
    state.texts.set(part.id, reply.ok ? reply.result.text : reply.message);
  }
  redraw();
}

function stepNode(app, part, redraw) {
  const state = memo(app);
  const open = state.open.has(part.id);
  return [
    h(
      "div",
      { class: "cc-step", dataset: { part: part.id } },
      icon(stepIcon(part.line)),
      ...stepWords(part.line),
      part.ok === false && h("span", { class: "bad", text: " failed" }),
      part.resultChars > 0 && h("button", { type: "button", class: "link", "aria-expanded": String(open), onclick: () => toggleText(app, part, redraw) }, open ? "Hide result" : "Result"),
    ),
    open && h("div", { class: "cc-step-out", text: state.texts.get(part.id) ?? "\u{2026}" }),
    part.pictures?.length > 0 && h("div", { class: "pics" }, part.pictures.filter(Boolean).map((asset) => picture(app, asset))),
  ];
}

function picture(app, asset) {
  if (!asset?.url) return h("div", { class: "pic" }, icon("image"));
  return h("button", { class: "pic image-btn", type: "button", "aria-label": `Open ${asset.name}`, onclick: () => app.openFile(asset.id) }, h("img", { src: asset.url, alt: asset.name, loading: "lazy" }));
}

// A run of steps, folded into one line (D226). Claude's thinking between
// them is one bullet line of its own.
function workOf(app, items, key) {
  const steps = items.filter((part) => part.kind === "step");
  const failed = steps.filter((part) => part.ok === false).length;
  const redraw = () => fold.redraw();
  const fold = workFold(app, {
    key,
    open: memo(app).allSteps,
    words: actsWords(actsOf(steps), failed),
    count: items.length,
    items: () => items.map((part) => (part.kind === "thinking" ? { nodes: thoughtButton(app, part, redraw) } : { bad: part.ok === false, nodes: stepNode(app, part, redraw) })),
  });
  return fold;
}

function thoughtButton(app, part, redraw) {
  const state = memo(app);
  const open = state.open.has(part.id);
  return [
    h("button", { type: "button", class: "link cc-thought", "aria-expanded": String(open), onclick: () => toggleText(app, part, redraw) }, thoughtWords(part.seconds)),
    open && h("div", { class: "cc-thinking", text: state.texts.get(part.id) ?? "\u{2026}" }),
  ];
}

function fold(app, part, label) {
  const state = memo(app);
  const box = h("div", { class: "cc-fold-wrap" });
  const draw = () => {
    const open = state.open.has(part.id);
    replace(
      box,
      h("button", { type: "button", class: `fold${open ? " open" : ""}`, "aria-expanded": String(open), onclick: () => toggleText(app, part, draw) }, label),
      open && h("div", { class: "cc-thinking", text: state.texts.get(part.id) ?? "\u{2026}" }),
    );
  };
  draw();
  return box;
}

// A helper Claude started: which kind, its model, its job and how it went,
// with its work folded; its own steps and report on a press (D226).
function helperBox(app, part) {
  const state = memo(app);
  const job = part.type && part.line.startsWith(`${part.type} \u{b7} `) ? part.line.slice(part.type.length + 3) : part.line;
  const done = part.ok === true || (part.ok === null && part.resultChars > 0);
  const extra = h("div", { class: "helper-more" });
  const drawExtra = () => {
    const open = state.helpers.has(part.id);
    const reportOpen = state.open.has(part.id);
    replace(
      extra,
      h(
        "div",
        { class: "helper-links" },
        h(
          "button",
          {
            type: "button",
            class: "link",
            "aria-expanded": String(open),
            onclick: async () => {
              if (state.helpers.has(part.id)) state.helpers.delete(part.id);
              else {
                const reply = await app.act("importedHelper", { id: part.id }, { silent: true });
                state.helpers.set(part.id, reply.ok ? reply.result.parts : []);
              }
              drawExtra();
            },
          },
          open ? "Hide its work" : part.steps > 0 ? "Its work" : "Open",
        ),
        part.resultChars > 0 && h("button", { type: "button", class: "link", "aria-expanded": String(reportOpen), onclick: () => toggleText(app, part, drawExtra) }, reportOpen ? "Hide report" : "Report"),
      ),
      reportOpen && h("div", { class: "cc-step-out", text: state.texts.get(part.id) ?? "\u{2026}" }),
      open && h("div", { class: "helper-work" }, partsNodes(app, state.helpers.get(part.id) ?? [], `helper:${part.id}`)),
    );
  };
  drawExtra();
  const summary = actsWords(part.acts ?? [], part.failed ?? 0);
  return whoCard({
    key: part.id,
    avatar: h("span", { class: "avatar ai-claude", "aria-hidden": "true", text: "Cl" }),
    title: `Helper${part.type ? `, ${part.type}` : ""}`,
    model: `Claude${part.model ? `, ${part.model}` : ""}`,
    state: done ? "done" : part.ok === false ? "bad" : "",
    stateWords: done ? "done" : part.ok === false ? "failed" : "",
    job,
    work: summary.length > 0 && h("p", { class: "who-did" }, summary),
    extra: [extra],
  });
}

const NOTE_WORDS = { task: "Background task", peer: "From another session", stopped: "", error: "", info: "", away: "While you were away", other: "" };

// A note in a reply; a long one (a report from another session) folded to
// one quiet line, its words on a press.
function noteLine(app, part) {
  const lead = NOTE_WORDS[part.line] ?? "";
  const text = String(part.text ?? "");
  if (text.length > 240 || text.includes("\n")) {
    const first = text.split("\n")[0].slice(0, 90);
    return h("div", { class: "cc-note-fold" }, fold(app, { id: `note:${part.id}`, localText: text }, `${lead || "Note"}: ${first}${first.length < text.length ? "\u{2026}" : ""}`));
  }
  return h("p", { class: "cc-note-line", text: lead ? `${lead}: ${text}` : text });
}

// Every part of a reply, as the Claude desktop app shows it (D226): between
// two pieces of text, the thinking that came first as a quiet line, the steps
// folded into one line, then the helpers; the task list where it changed,
// before the words that follow; the words formatted (D224).
export function partsNodes(app, parts, key) {
  const nodes = [];
  let run = null;
  let tasks = null;
  const flushTasks = () => {
    if (tasks) nodes.push(checklist("Tasks", tasks.map((item) => ({ text: item.text, state: item.state })) ));
    tasks = null;
  };
  const flush = () => {
    if (run) {
      nodes.push(...run.lead);
      if (run.items.some((part) => part.kind === "step")) nodes.push(workOf(app, run.items, `${key}:${run.items[0].id}`));
      nodes.push(...run.after);
    }
    run = null;
    flushTasks();
  };
  const open = () => (run ??= { lead: [], items: [], after: [] });
  for (const part of parts) {
    if (part.kind === "text") {
      flush();
      nodes.push(h("div", { class: "md" }, markdownNodes(h, part.text)));
    } else if (part.kind === "asked") {
      flush();
      nodes.push(h("p", { class: "cc-asked", text: `Asked: ${part.text}` }));
    } else if (part.kind === "thinking") {
      const current = open();
      if (current.items.length > 0) current.items.push(part);
      else current.lead.push(fold(app, part, thoughtWords(part.seconds)));
    } else if (part.kind === "step") {
      if (part.act === "tasks") continue;
      open().items.push(part);
    } else if (part.kind === "helper") open().after.push(helperBox(app, part));
    else if (part.kind === "picture") open().after.push(h("div", { class: "pics" }, picture(app, part.asset)));
    else if (part.kind === "note" && part.tasks) tasks = part.tasks;
    else if (part.kind === "note") open().after.push(noteLine(app, part));
  }
  flush();
  return nodes;
}

// A note of Claude Code's between turns: a command, a compaction, a notice.
export function noticeNode(app, message) {
  const note = message.imported?.note;
  if (note === "summary") return h("div", { class: "cc-notice" }, fold(app, { id: `summary:${message.id}`, localText: message.body }, "Claude Code\u{2019}s summary of the chat so far"));
  if (note === "output") return h("div", { class: "cc-notice cc-output", dataset: { message: message.id }, text: message.body });
  const words = note === "command" ? `You ran ${message.body}` : note === "task" ? `Background task: ${message.body}` : note === "peer" ? `From another session: ${message.body}` : message.body;
  return h("div", { class: "cc-notice", dataset: { message: message.id }, text: words });
}

// ---- the chat's banner and the right column ---------------------------------------------------
export function fromBanner(app, imported) {
  const state = memo(app);
  return h(
    "div",
    { class: "from-banner" },
    icon("term"),
    h("span", {}, h("b", { text: "From Claude Code" }), imported.folder ? [", started in ", h("code", { text: imported.folder })] : null, `, ${span(imported.first, imported.last)}, ${plural(imported.messages, "message")}, ${plural(imported.steps, "step")}, ${plural(imported.pictures, "picture")}`, `, last there ${day(imported.last)}, ${bytes(imported.kept)} kept here`),
    h("button", { type: "button", class: "link", onclick: async () => {
      const reply = await app.act("revealImported", { conversationId: app.state.view.current.conversation.id }, { silent: true });
      if (!reply.ok) app.toast?.(reply.message, true);
    } }, imported.original ? "Open the original file" : "Open the kept copy"),
    imported.steps > STEPS_SHOWN &&
      h(
        "button",
        {
          type: "button",
          class: "link",
          "aria-pressed": String(state.allSteps),
          onclick: () => {
            state.allSteps = !state.allSteps;
            app.render();
          },
        },
        state.allSteps ? "Fewer steps" : "All steps",
      ),
  );
}

// ---- bringing them in -------------------------------------------------------------------------
let sheetNode = null;
let sheetBody = null;

function closeSheet() {
  sheetNode?.close();
}

function rowsOf(preview) {
  const own = preview.projects.filter((project) => !project.other).sort((a, b) => b.sessions - a.sessions);
  const other = preview.projects.find((project) => project.other);
  const top = own.slice(0, 4);
  const rest = own.slice(4);
  const goes = (project) => h("span", { class: "goes" }, "into ", h("b", { text: project.name }), project.existing ? ", your project" : project.made ? "" : ", new project");
  return [
    ...top.map((project) => h("div", { class: "cc-row" }, h("span", {}, project.folders[0] ?? project.name, h("small", { text: span(project.first, project.last) })), h("span", { class: "n", text: plural(project.sessions, "session") }), goes(project))),
    rest.length > 0 &&
      h(
        "div",
        { class: "cc-row" },
        h("span", {}, `${plural(rest.length, "more folder")}`, h("small", { text: rest.slice(0, 6).map((project) => project.name).join(", ") + (rest.length > 6 ? " \u{2026}" : "") })),
        h("span", { class: "n", text: plural(rest.reduce((sum, project) => sum + project.sessions, 0), "session") }),
        h("span", { class: "goes", text: "each into its own project" }),
      ),
    other && h("div", { class: "cc-row" }, h("span", {}, "Temporary and helper folders", h("small", { text: plural(other.folders.length, "folder") })), h("span", { class: "n", text: plural(other.sessions, "session") }), goes(other)),
  ];
}

function drawFound(app, preview) {
  replace(
    sheetBody,
    h("p", { class: "dialog-note tight", text: "Found on this PC, in Claude Code\u{2019}s own folder. Conclavier brings all of them in and keeps them up to date. Claude Code\u{2019}s folder is only read." }),
    h(
      "div",
      { class: "cc" },
      h(
        "div",
        { class: "cc-figures" },
        h("div", {}, h("b", { text: number(preview.sessions) }), h("small", { text: "sessions" })),
        h("div", {}, h("b", { text: number(preview.projects.length) }), h("small", { text: "projects" })),
        h("div", {}, h("b", { text: number(preview.folders) }), h("small", { text: "folders" })),
        h("div", {}, h("b", { text: bytes(preview.bytes) }), h("small", { text: "in Claude Code\u{2019}s folder" })),
      ),
      h("div", { class: "cc-list" }, rowsOf(preview)),
      h("p", { class: "cc-note", text: "Kept in Conclavier\u{2019}s own folder: every message and step, each picture once, and a compressed copy of every original file. That is less than Claude Code\u{2019}s own size, which is mostly repeated bookkeeping and the same pictures many times over. Lines that look like a password or key are kept in the original copy only, never shown or sent to an AI." }),
    ),
    h(
      "div",
      { class: "dialog-actions" },
      h(
        "button",
        {
          type: "button",
          class: "quiet-btn",
          onclick: async () => {
            await app.act("claudeCodeNotNow", {}, { silent: true });
            closeSheet();
          },
        },
        "Not now",
      ),
      h(
        "button",
        {
          type: "button",
          class: "primary",
          id: "importClaudeCode",
          onclick: async () => {
            const reply = await app.act("importClaudeCode", {});
            if (reply.ok) drawProgress(app);
          },
        },
        "Bring them in",
      ),
    ),
  );
}

// The page allows no inline style: the width is set on the element itself.
function barOf(percent) {
  const bar = h("i");
  bar.style.width = `${percent}%`;
  return bar;
}

function drawProgress(app) {
  if (!sheetBody) return;
  const status = app.state.view.claudeCode ?? {};
  const progress = status.progress ?? (status.state === "done" ? { done: 1, total: 1 } : { done: 0, total: 0 });
  const share = progress.total > 0 ? Math.round((progress.done / progress.total) * 100) : 0;
  const now = progress.current?.title ? `, ${progress.current.project ? `${progress.current.project}, ` : ""}\u{201c}${progress.current.title}\u{201d}` : "";
  const done = status.state === "done";
  replace(
    sheetBody,
    h("p", { class: "dialog-note tight", text: done ? `${plural(status.sessions, "session")} are in, each in its project. New ones come in when the app starts.` : "Newest first. You can close this; it goes on, and you can use the chats that are already in." }),
    h(
      "div",
      { class: "cc" },
      h("div", { class: "progress", role: "progressbar", "aria-valuenow": String(done ? 100 : share), "aria-valuemin": "0", "aria-valuemax": "100" }, barOf(done ? 100 : share)),
      !done && h("p", { class: "cc-note" }, `${number(progress.done)} of ${number(progress.total)} sessions${now}`, minutes(progress.left) ? h("span", { class: "cc-left", text: `, ${minutes(progress.left)}` }) : null),
    ),
    h("div", { class: "dialog-actions" }, h("button", { type: "button", class: "primary", onclick: closeSheet }, done ? "Done" : "Close")),
  );
}

export async function openClaudeCode(app) {
  if (sheetNode) return;
  sheetBody = h("div", { class: "cc-sheet-body" });
  sheetNode = h(
    "dialog",
    { class: "cc-dialog", "aria-label": "Your Claude Code chats" },
    h("div", { class: "dialog-head" }, h("h2", { id: "claudeCodeTitle", text: "Your Claude Code chats" }), h("button", { type: "button", class: "icon-btn close", "aria-label": "Close", onclick: closeSheet }, icon("x"))),
    sheetBody,
  );
  sheetNode.addEventListener("close", () => {
    sheetNode.remove();
    sheetNode = null;
    sheetBody = null;
  });
  document.body.append(sheetNode);
  sheetNode.showModal();
  const status = app.state.view.claudeCode ?? {};
  if (status.state === "running" || status.state === "done") {
    $("#claudeCodeTitle").textContent = "Bringing in your Claude Code chats";
    drawProgress(app);
    return;
  }
  replace(sheetBody, h("p", { class: "dialog-note tight", text: "Looking in Claude Code\u{2019}s folder\u{2026}" }));
  const reply = await app.act("claudeCodePreview", {}, { silent: true });
  if (!sheetBody) return;
  if (!reply.ok || !reply.result.found || reply.result.sessions === 0) {
    replace(sheetBody, h("p", { class: "dialog-note tight", text: reply.ok ? "There are no Claude Code sessions on this PC." : reply.message }), h("div", { class: "dialog-actions" }, h("button", { type: "button", class: "primary", onclick: closeSheet }, "Close")));
    return;
  }
  drawFound(app, reply.result);
}

// Once, the first time the app starts with this: what was found, on a sheet.
export function offerClaudeCode(app) {
  const state = memo(app);
  const status = app.state.view?.claudeCode;
  if (state.offered || !status?.available || status.state !== "never" || status.offered) return;
  state.offered = true;
  openClaudeCode(app);
}

export const offerImport = (app) => openClaudeCode(app);

// How it goes, as the main process tells it.
let refreshAt = 0;
export function onImportEvent(app) {
  const now = Date.now();
  if (now - refreshAt < 1200) return;
  refreshAt = now;
  app.act("view", {}, { silent: true }).then(() => {
    if (sheetBody && $("#claudeCodeTitle")?.textContent.startsWith("Bringing")) drawProgress(app);
    else if (sheetBody && app.state.view.claudeCode?.state === "running") {
      $("#claudeCodeTitle").textContent = "Bringing in your Claude Code chats";
      drawProgress(app);
    }
    renderSettingsRows(app);
  });
}

// ---- Settings ---------------------------------------------------------------------------------
export function renderSettingsRows(app) {
  const row = $("#settingsClaudeCode");
  if (!row) return;
  const status = app.state.view.claudeCode;
  row.hidden = !status?.available;
  if (!status?.available) return;
  const words =
    status.state === "never"
      ? "Not brought in yet. Claude Code\u{2019}s folder is only read."
      : status.state === "running"
        ? `Coming in now: ${number(status.progress?.done ?? 0)} of ${number(status.progress?.total ?? 0)} sessions.`
        : status.state === "part"
          ? `${plural(status.sessions, "session")} in so far. The app was closed before the rest; they come in when it starts, or now.`
        : `${plural(status.sessions, "session")} in ${plural(status.projects, "project")}${status.lastAt ? `, last brought in ${day(status.lastAt)} ${new Date(status.lastAt).toTimeString().slice(0, 5)}` : ""}. ${bytes(status.keptBytes)} kept in Conclavier\u{2019}s folder. Claude Code\u{2019}s folder is only read.`;
  $("#settingsClaudeCodeWords").textContent = words;
  const button = $("#settingsClaudeCodeBtn");
  button.textContent = status.state === "never" ? "Bring them in\u{2026}" : status.state === "part" ? "Bring in the rest" : "Bring in new ones now";
  button.disabled = status.state === "running";
  $("#claudeCodeAutoRow").hidden = status.state === "never";
  $("#claudeCodeAuto").checked = status.auto === true;
}

export function initClaudeCodeSettings(app) {
  $("#settingsClaudeCodeBtn")?.addEventListener("click", async () => {
    const status = app.state.view.claudeCode;
    if (status?.state === "never") {
      openClaudeCode(app);
      return;
    }
    const reply = await app.act("importClaudeCode", {}, { silent: true });
    if (!reply.ok) app.toast?.(reply.message, true);
    renderSettingsRows(app);
  });
  $("#claudeCodeAuto")?.addEventListener("change", (event) => app.act("setSetting", { key: "claudeCodeAuto", value: event.target.checked }));
}
