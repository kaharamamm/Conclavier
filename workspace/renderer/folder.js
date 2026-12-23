// One folder for every AI (H8, D349), as it is on screen: what an answer did
// to the files, the folder beside a chat, the list in Files & media, a new
// project's folder, and Settings, Your folder. The page is told names and
// keys. Where a file really is, the main process knows.

import { $, h, icon, lineOf, replace } from "./dom.js";
import { clock, whenLabel } from "./logic.js";
import { filesShown, headActs, placeOf } from "./frame.js";

const button = (text, onclick, more = {}) => h("button", { type: "button", class: "edge-btn", onclick, ...more }, text);
const quiet = (text, onclick, more = {}) => h("button", { type: "button", class: "quiet-btn", onclick, ...more }, text);
const day = (iso) => new Date(iso).toDateString();
// "just now", a time today, "yesterday", or the day.
function when(iso, now = new Date()) {
  if (!iso) return "";
  if (now - new Date(iso) < 60_000) return "just now";
  if (day(iso) === now.toDateString()) return clock(iso);
  const label = whenLabel(iso, now).replace(/ \d\d:\d\d$/, "");
  return label === "Yesterday" ? "yesterday" : label.replace(` ${now.getFullYear()}`, "");
}

// ---- under an answer, or a run ------------------------------------------------------
const open = (app, what) => app.act("openInFolder", what, { silent: false });

function madeFile(app, file) {
  const acts = [];
  if (file.version) {
    if (file.state !== "undone") acts.push(quiet("Open", () => open(app, { versionId: file.version }), { "aria-label": `Open ${file.name}` }));
    if (file.state === "chosen") acts.push(h("span", { class: "chosen-word", text: "In the folder" }));
    else if (file.state !== "undone") acts.push(quiet("Use this one", () => app.act("chooseVersion", { versionId: file.version })));
  } else if (file.key && file.state === "in") acts.push(quiet("Open", () => open(app, { key: file.key }), { "aria-label": `Open ${file.name}` }));
  if (file.state === "undone") acts.push(h("span", { class: "undone-word", text: "Undone" }));
  return h("div", { class: `made-file${file.state === "chosen" ? " chosen" : ""}` }, icon("file"), h("span", {}, h("b", { text: file.name, title: file.name }), h("small", { text: file.small })), h("span", { class: "acts" }, acts));
}
const undoOf = (app, what) => app.act("undoFiles", what).then((reply) => reply.ok && app.toast("The files are as they were before."));

export const canUndo = (files) => Boolean(files?.canUndo);
export const undoLink = (app, what) => h("button", { type: "button", class: "text-btn given-link", onclick: () => undoOf(app, what) }, "Undo these files");

// `undo`: what the link under the files undoes; without it, the reply's own line has it.
export function madeFiles(app, files, { undo = null, who = "" } = {}) {
  if (!files) return null;
  return h(
    "div",
    { class: "made-files" },
    who && h("small", { class: "made-who", text: `${who} ended without an answer. What it did to the files is here.` }),
    files.files.map((file) => madeFile(app, file)),
    files.more > 0 && h("small", { class: "made-who", text: `and ${files.more} more` }),
    files.note && h("small", { class: "made-who", text: files.note }),
    undo && canUndo(files) && h("div", {}, undoLink(app, undo)),
  );
}

// ---- where the drive or the folder is gone -------------------------------------------
function goneNode(app, gone) {
  const [first, ...rest] = [gone.why, "Chats still work. Anything that needs this folder waits until it is back."];
  return h(
    "div",
    { class: "folder-gone", role: "note" },
    icon("alert"),
    h("span", {}, h("b", { text: first }), ` ${rest.join(" ")}`),
    quiet("Look again", () => app.act("lookForFolder", {}).then((reply) => reply.ok && reply.result.state === "gone" && app.toast("It is still not there."))),
    !gone.own && quiet("Choose another place\u{2026}", () => chooseRoot(app)),
  );
}

async function chooseRoot(app) {
  const reply = await app.act("chooseFolderRoot", {});
  if (!reply.ok || reply.result.cancelled) return;
  app.toast(reply.result.old ? `Copied and compared. Your files are in ${reply.result.path} now. The old folder is still there: delete it yourself when you like.` : reply.result.changed ? `Your AIs keep their files in ${reply.result.path} now.` : "It is there already.");
}

// ---- beside a chat --------------------------------------------------------------------

// ---- Files & media ----------------------------------------------------------------------
// What is shown: the open project's or chat's files, or everything. The list
// is read from the disk each time it is looked at.
const shown = { scope: "place", key: null, of: null, data: null, asked: 0 };
const placeId = (current) => current?.project?.id ?? current?.conversation?.id ?? null;

export function showEverything(app) {
  Object.assign(shown, { scope: "all", key: null, of: placeId(app.state.view.current) });
}

function row(app, file, whole) {
  const press = file.folder ? () => go(app, { scope: "place", key: file.key }) : () => open(app, { key: file.key });
  const by = file.by === "Your own folder, linked" || !file.ai ? [h("span", { text: file.by })] : [h("i", { class: `sq ai-${file.ai}`, "aria-hidden": "true" }), h("span", { text: file.by })];
  return h(
    file.key ? "button" : "div",
    { class: "folder-row", ...(file.key ? { type: "button", onclick: press } : {}) },
    icon(file.folder ? "folder" : "file"),
    h("span", { class: "name", text: file.name, title: whole ? file.name : [file.name, file.by, file.size].filter(Boolean).join(", ") }),
    whole && h("span", { class: "by" }, by),
    h("span", { class: "at", text: when(file.at) }),
    whole && h("span", { class: "size", text: file.size ?? "" }),
  );
}

function go(app, to) {
  Object.assign(shown, { ...to, data: null });
  renderFolder(app);
}

async function load(app) {
  const current = app.state.view.current;
  const asked = ++shown.asked;
  const input = { scope: shown.scope, key: shown.key, projectId: current?.project?.id ?? null, conversationId: current?.conversation?.id ?? null };
  const reply = await app.act("folderList", input, { silent: true });
  if (asked !== shown.asked) return;
  const data = reply.ok ? reply.result : { rows: [], title: "", path: null, gone: null, failed: reply.message };
  if (JSON.stringify(data) === JSON.stringify(shown.data)) return;
  shown.data = data;
  draw(app);
}

function draw(app) {
  const box = $("#folderFiles");
  if (!box) return;
  const current = app.state.view.current;
  const place = current && !current.sample ? (current.project ? "This project" : "This chat") : null;
  const data = shown.data;
  const all = shown.scope === "all";
  const whole = placeOf(app) === "files";
  const add = !all && data?.path && !data.gone;
  const name = current?.project?.name ?? "This chat";
  const seg =
    place &&
    h(
      "div",
      { class: "seg folder-scope", role: "group", "aria-label": "Which files" },
      h("button", { type: "button", class: all ? "" : "on", "aria-pressed": String(!all), onclick: () => go(app, { scope: "place", key: null }) }, whole ? h("span", { class: "cut", text: name }) : place),
      h("button", { type: "button", class: all ? "on" : "", "aria-pressed": String(all), onclick: () => go(app, { scope: "all", key: null }) }, "Everything"),
    );
  const acts = [
    add && h("button", { type: "button", class: "edge-btn", id: "folderAdd", onclick: () => app.act("addToFolder", { key: data.here ?? null, projectId: current?.project?.id ?? null, conversationId: current?.conversation?.id ?? null }).then(() => load(app)) }, icon("i-clip"), "Add a file"),
    data?.path && !data.gone && !all && h("button", { type: "button", class: "edge-btn", onclick: () => open(app, { key: data.here ?? data.top }) }, icon("i-open"), "Open folder"),
  ];
  if (whole) headActs(seg, ...acts);
  const crumbs = data?.crumbs ?? [];
  const top = data?.title || (all ? "Everything your AIs made" : (current?.project?.name ?? current?.conversation?.title ?? ""));
  replace(
    box,
    !whole && seg,
    h(
      "p",
      { class: "folder-crumbs", title: data?.path ?? "" },
      crumbs.length > 0 ? h("button", { type: "button", class: "link", onclick: () => go(app, { scope: "place", key: data.top }) }, top) : h("b", { text: top }),
      crumbs.map((crumb, index) => [h("i", { text: "/" }), index === crumbs.length - 1 ? h("b", { text: crumb.name }) : h("button", { type: "button", class: "link", onclick: () => go(app, { scope: "place", key: crumb.key }) }, crumb.name)]),
      whole && data?.path && h("span", { class: "where", text: data.path }),
    ),
    data?.failed && h("p", { class: "empty-note", text: data.failed }),
    data?.gone && goneNode(app, { ...data.gone, own: data.own }),
    data && !data.gone && !data.failed && data.rows.length === 0 && h("div", { class: "nothing" }, h("b", { text: "Nothing here yet" }), h("p", { text: "What your AIs make goes here, by project." })),
    data?.rows.length > 0 &&
      h(
        "div",
        { class: `folder-list${whole ? "" : " short"}` },
        whole && h("div", { class: "folder-row head" }, h("span"), h("span", { text: "Name" }), h("span", { text: all ? "Last by" : "Made by" }), h("span", { text: "Changed" }), h("span", { class: "size", text: "Size" })),
        data.rows.map((file) => row(app, file, whole)),
      ),
    data?.tooMany && h("p", { class: "empty-note", text: "There is more in this folder than fits here. Open the folder to see everything." }),
    !whole && acts.some(Boolean) && h("div", { class: "side-acts" }, acts),
  );
}

// The list in Files & media; false where this window has no folder.
export function renderFolder(app) {
  const { view } = app.state;
  if (!view.folder) return false;
  const of = placeId(view.current);
  if (shown.of !== of) Object.assign(shown, { of, scope: of && !view.current.sample ? "place" : "all", key: null, data: null });
  if (!of) shown.scope = shown.key ? shown.scope : "all";
  if (!filesShown(app)) return true;
  draw(app);
  load(app);
  return true;
}

// ---- a new project ------------------------------------------------------------------------
// Its folder is made for the person, or is one they have.
export function projectPlace(app) {
  const folder = app.state.view.folder;
  if (!folder) return null;
  const base = `${folder.path}\\Projects`;
  const state = { own: null };
  const made = h("small", { text: base });
  const chosen = h("small", { text: "It stays where it is." });
  const mine = h("button", { type: "button", class: "place on", "aria-pressed": "true" }, h("i", { class: "place-mark" }), h("span", {}, h("b", { text: "Make its folder for me" }), made), h("span"));
  const have = h("div", { class: "place" }, h("i", { class: "place-mark" }), h("span", {}, h("b", { text: "Use a folder I have" }), chosen), quiet("Choose\u{2026}", () => pick(), { id: "projectFolderPick" }));
  const mark = () => {
    mine.classList.toggle("on", state.own === null);
    mine.setAttribute("aria-pressed", String(state.own === null));
    have.classList.toggle("on", state.own !== null);
  };
  async function pick() {
    const reply = await app.act("pickProjectFolder", {}, { silent: true });
    if (reply.ok && reply.result.cancelled) return;
    if (!reply.ok) {
      chosen.textContent = reply.message;
      return;
    }
    state.own = reply.result.token;
    chosen.textContent = reply.result.repository ? `${reply.result.path}. A git repository: the lead works in a copy, and you bring the work in` : `${reply.result.path}. It stays where it is`;
    mark();
  }
  mine.addEventListener("click", () => {
    state.own = null;
    chosen.textContent = "It stays where it is.";
    mark();
  });
  let turn = 0;
  return {
    node: h("div", { class: "place-choice", role: "group", "aria-label": "Its folder" }, mine, have),
    async named(name) {
      const mineTurn = ++turn;
      if (name.trim() === "") {
        made.textContent = base;
        return;
      }
      const reply = await app.act("projectFolderPath", { name }, { silent: true });
      if (mineTurn === turn && reply.ok) made.textContent = reply.result.path;
    },
    token: () => state.own,
  };
}

// ---- first start ----------------------------------------------------------------------------
export function readyFolder(app) {
  const folder = app.state.view.folder;
  if (!folder || folder.chosen) return null;
  return h("div", { class: "ready-folder" }, icon("folder"), h("span", {}, h("b", { text: "Your folder" }), h("small", { text: `${folder.path}. Everything your AIs make goes here, by project` })), h("span", { class: "folder-acts" }, quiet("Choose another\u{2026}", () => chooseRoot(app))));
}

// ---- Settings, Your folder ---------------------------------------------------------------------
let seeOwn = false;
const count = (n) => n.toLocaleString("en-US");
const plural = (n, one) => `${n} ${one}${n === 1 ? "" : "s"}`;
export function renderFolderSettings(app) {
  const pane = $('#settingsPage [data-pane="folder"]');
  const folder = app.state.view.folder;
  $('#settingsPage [data-section="folder"]').hidden = !folder;
  if (!folder) return;
  const line = (title, words, ...acts) => lineOf(title, words, ...acts);
  const held = [folder.projects > 0 && plural(folder.projects, "project"), folder.chats > 0 && plural(folder.chats, "chat")].filter(Boolean).join(", ");
  const own = folder.own ?? [];
  replace(
    pane,
    line(
      "Where your AIs keep their files",
      folder.moving ? `Copying to ${folder.moving.to}: ${plural(folder.moving.files, "file")} so far` : folder.state === "gone" ? `${folder.path}. ${folder.why}` : `${folder.path}${held ? `, ${held}` : ""}`,
      folder.state === "ok" && button("Open", () => open(app, { root: true })),
      button(held && folder.state === "ok" ? "Move\u{2026}" : "Choose\u{2026}", () => chooseRoot(app), { id: "folderMove", disabled: Boolean(folder.moving) }),
    ),
    folder.library &&
      line(
        "Shared library",
        folder.library.path
          ? `${folder.library.path}. Every AI looks here before it makes something new. It may copy from it, not change it.${folder.library.files !== null ? ` ${count(folder.library.files)} files${folder.library.items ? `, ${count(folder.library.items)} described` : ""}.` : ""}`
          : "A folder of pictures, sounds, music, models and icons you already have. Every AI looks there before it makes something new, and copies what fits. It never changes it.",
        folder.library.path && quiet("Stop using", () => app.act("chooseLibrary", { none: true })),
        button(folder.library.path ? "Change\u{2026}" : "Choose\u{2026}", () => app.act("chooseLibrary", {}), { id: "libraryPick" }),
      ),
    own.length > 0 &&
      line("Your own folders", seeOwn ? own.map((one) => h("span", { class: "own-folder", text: `${one.name}, ${one.path}` })) : `${own.length > 2 ? plural(own.length, "folder") : own.map((one) => one.name).join(", ")}. ${own.length === 1 ? "It stays where it is, linked to its project" : "They stay where they are, linked to their projects"}`, button(seeOwn ? "Hide" : "See", () => {
        seeOwn = !seeOwn;
        renderFolderSettings(app);
      })),
    line("Not in this folder", "Your sign-ins, keys, chats and memory. They stay in Conclavier\u{2019}s own data, so a backup of this folder never has them in it."),
  );
}
export function initFolder(app) {
  $('#settingsPage [data-section="folder"]').addEventListener("click", () => renderFolderSettings(app));
}
