// A project's page (H8, D371, D372; design/h8-screens, project): its folder,
// how the AIs work in it, what gets a copy ready and checks the work, the
// running app, the protected files and its Claude account, in one place.
//
// The page names a project, never a path, a commit or a command that is run:
// the folder is chosen in the system's dialog, and what is shown is what the
// main process said. Each choice is kept as it is made.

import { $, h, icon, keepingFocus, replace } from "./dom.js";
import { chatItems } from "./sidebar.js";
import { KIND_ICON, square } from "./frame.js";
import { hasAccounts, openProjectAccount } from "./accounts.js";
import { openPush } from "./push.js";
import { toggle } from "./skills.js";
import { whenWords } from "./logic.js";
import { eventRows } from "./panels.js";

const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const edge = (words, run, name = null) => h("button", { type: "button", class: "edge-btn", onclick: run }, name && icon(name), words);
const quiet = (words, run, name = null) => h("button", { type: "button", class: "quiet-btn", onclick: run }, name && icon(name), words);
const line = (title, note, ...ends) => h("div", { class: "line" }, h("div", {}, h("b", {}, title), note && h("small", {}, note)), h("div", { class: "ends" }, ends));
const head = (title, ...ends) => h("div", { class: "part-head" }, h("h2", { text: title }), ends);

const FREEDOM = [
  ["free", "Free, asks critical", "They change files and run commands in the project\u{2019}s copy without asking. They ask before anything that costs and anything outside the copy."],
  ["edits", "Commands ask", "They change files in the project\u{2019}s copy without asking. Each command asks you first, and so does anything that costs or is outside the copy."],
  ["ask", "Everything asks", "Each change of a file and each command asks you first."],
];
const BRING = [
  ["lead", "The lead, when the check passes", "One commit on your branch, under your git name. Undo is one press. Nothing is pushed. Without a check, it waits for you."],
  ["me", "Only me", "The work waits in the copy until you bring it in. Nothing is pushed."],
];
const APP_KINDS = [["web", "Web"], ["electron", "Electron"], ["unity", "Unity"], ["none", "None"]];

// What the page knows of the project it shows: read again when it is opened,
// and after each change made here.
const page = { id: null, said: null, reading: false, error: "", adding: false, turn: 0, fields: new Map(), events: [], more: false, allEvents: false };

async function read(app) {
  const { id } = page;
  const turn = ++page.turn;
  page.reading = true;
  const reply = await app.act("describeFolder", { projectId: id }, { silent: true });
  if (page.id !== id || turn !== page.turn) return;
  page.reading = false;
  page.said = reply.ok ? reply.result : null;
  if (!reply.ok) page.error = reply.message;
  renderProjectPage(app);
}
// What was done in the project, newest first: its newest, then further back.
async function readEvents(app, further = false) {
  const { id } = page;
  const reply = await app.act("earlierEvents", { projectId: id, beforeId: further ? page.events[0].id : Number.MAX_SAFE_INTEGER }, { silent: true });
  if (page.id !== id || !reply.ok) return;
  page.events = further ? [...reply.result.events, ...page.events] : reply.result.events;
  page.more = reply.result.hasEarlier;
  renderProjectPage(app);
}

// Asked for, and what came of it said at the top of the page.
async function change(app, name, input) {
  const { id } = page;
  const reply = await app.act(name, { projectId: id, ...input }, { silent: true });
  if (page.id !== id || reply.result?.cancelled) return reply;
  page.error = reply.ok ? "" : reply.message;
  await Promise.all([read(app), readEvents(app)]);
  return reply;
}
const rulesOf = (app, change_) => change(app, "setProjectRules", change_);

const seg = (label, options, value, choose, disabled = false) =>
  h("span", { class: "seg", role: "group", "aria-label": label }, options.map(([id, words]) => h("button", { type: "button", class: id === value ? "on" : "", disabled, "aria-pressed": String(id === value), onclick: () => id !== value && choose(id) }, words)));

// A field keeps what is typed while the page is drawn again: the same node
// until the value it was made with is another.
// Escape puts back what was there; `drop` is what else it does.
function field(name, value, props, keep, drop = null) {
  const had = page.fields.get(name);
  if (had && had.value === value) {
    // What it does is what the page shows now, not what it was made with.
    had.keep = keep;
    return had.node;
  }
  const node = h("input", { type: "text", value, maxlength: "400", autocomplete: "off", spellcheck: "false", ...props });
  const one = { value, node, keep };
  node.addEventListener("change", () => one.keep(node.value));
  node.addEventListener("keydown", (event) => {
    if (event.key === "Enter") {
      event.preventDefault();
      node.blur();
    } else if (event.key === "Escape") {
      event.preventDefault();
      node.value = value;
      node.blur();
      drop?.();
    }
  });
  page.fields.set(name, one);
  return node;
}

// The two lines the app runs in a copy: get it ready, and check the work.
function lines(app, said) {
  const now = { ready: said.ready ?? "", readyDir: said.readyDir ?? "", check: said.check ?? "", checkDir: said.checkDir ?? "" };
  const keep = (key) => (value) => value.trim() !== now[key] && change(app, "setFolderLines", { [key]: value });
  const row = (label, key, example, note) => [
    h("label", { class: "f", for: `line-${key}`, text: label }),
    h("div", { class: "cmd-row" }, field(key, now[key], { id: `line-${key}`, placeholder: example }, keep(key)), h("span", { class: "muted", text: "in" }), field(`${key}Dir`, now[`${key}Dir`], { class: "dir", placeholder: "folder", "aria-label": `${label}: folder inside the project` }, keep(`${key}Dir`))),
    h("small", { class: "note", text: note }),
  ];
  return h(
    "div",
    { class: "part" },
    row("Get a new copy ready", "ready", "npm ci", "Runs in each new copy before any AI touches it, as you would run it yourself, with the internet."),
    row("Check the work with", "check", "npm test", "Runs in a sandbox after each change, only inside the copy. A run is done only when it passes."),
  );
}

function folderPart(app, project, said) {
  if (!said) return h("div", { class: "part" }, head("Folder"), page.reading ? h("p", { class: "thin" }, icon("clock"), "Reading the folder\u{2026}") : null);
  const choose = () => change(app, "linkFolder", {});
  if (said.linked !== true) {
    const place = app.state.view.current?.project?.id === project.id ? (app.state.view.current.folder ?? null) : null;
    return h(
      "div",
      { class: "part" },
      head("Folder"),
      place?.path && line(place.path, place.gone ? place.gone.why : "What your AIs make in this project goes here.", place.gone ? edge("Look again", () => app.act("lookForFolder", {})) : quiet("Open folder", () => app.act("openInFolder", { key: place.top }, { silent: true }))),
      line("A git folder for a team", "Link one, and a team works in a copy of it, never in the folder itself. You see everything it changed, and can take it back with one press.", edge("Link a folder\u{2026}", choose)),
    );
  }
  const git = said.git ?? {};
  const kept = app.state.view.current?.project?.id === project.id ? app.state.view.current?.brief?.kept : null;
  const chat = project.conversations.find((one) => one.kind === "brainstorm") ?? project.conversations.find((one) => one.kind === "orchestra") ?? null;
  return h(
    "div",
    { class: "part" },
    head("Folder"),
    git.problem
      ? h("div", { class: "line wrong" }, h("div", {}, h("b", { text: said.path }), h("small", { class: "bad", text: git.problem })), h("div", { class: "ends" }, quiet("Look again", () => read(app)), edge("Choose a folder\u{2026}", choose)))
      : line(said.path, [`Git, branch ${git.branch}, last commit ${git.head}: ${git.subject}.`, git.changed > 0 && ` ${plural(git.changed, "file")} changed and not committed: a copy starts from the last commit, so the team won\u{2019}t see them, and they stay as they are.`], edge("Change\u{2026}", choose)),
    line("Copies of runs", project.folder?.copies ? `${project.folder.copies} kept, each in the chat of its run` : "None yet"),
    kept && line("The brief", `${kept.path}, kept ${whenWords(kept.keptAt)}${kept.fromChat ? ` from \u{201c}${kept.fromChat}\u{201d}` : ""}`, chat && quiet("Open", async () => {
      await app.openChat(chat.id);
      await app.showTab("brief");
    })),
  );
}

function howPart(app, said) {
  const { rules } = said;
  const say = (options, value) => options.find(([id]) => id === value)?.[2] ?? "";
  return h(
    "div",
    { class: "part" },
    head("How the AIs work here"),
    h("div", { class: "line tall" }, h("div", {}, h("b", { text: "Freedom" }), h("small", { text: say(FREEDOM, rules.freedom) })), seg("Freedom", FREEDOM, rules.freedom, (id) => rulesOf(app, { freedom: id }))),
    line("Internet for commands", rules.internet ? "A command could also send the copy\u{2019}s files somewhere. The copy holds only what is committed, never ignored files such as .env." : "Commands run offline, so installs do not work.", toggle(rules.internet, "Internet for commands", () => rulesOf(app, { internet: !rules.internet }))),
    // Conclavier's own code comes in only by Approve, after a try (D301).
    said.self === true
      ? line("Who brings work in", "An upgrade is tried on a copy of your data first. Approve brings it in as one commit; nothing is pushed.", h("span", { class: "muted", text: "You, after Try it" }))
      : h("div", { class: "line tall" }, h("div", {}, h("b", { text: "Who brings work in" }), h("small", { text: say(BRING, rules.bring) })), seg("Who brings work in", BRING, rules.bring, (id) => rulesOf(app, { bring: id }))),
  );
}

function appPart(app, said) {
  const { rules, found } = said;
  const chosen = rules.app?.kind ?? null;
  const kind = chosen ?? found?.kind ?? "none";
  const source = chosen === null && found?.found ? `Found from ${found.found}.` : chosen === null ? "Nothing in the project\u{2019}s files says." : "Your choice.";
  const save = (value) => rulesOf(app, { app: value });
  const start = rules.app?.start || found?.start || "";
  const asks = rules.app?.unityAsk !== false;
  return h(
    "div",
    { class: "part" },
    head("The running app"),
    line("Kind", [source, kind === "none" ? " The AIs start no app here." : kind === "unity" ? `${found?.editor ? ` Unity ${found.editor}.` : ""} Your Unity CLI drives it.` : " The AIs start it when a step needs to see it."], seg("The running app", APP_KINDS, kind, (id) => save({ kind: id }))),
    kind === "web" && [h("label", { class: "f", for: "line-start", text: "How it starts" }), field("start", start, { id: "line-start", class: "wide-field", placeholder: "npm run dev" }, (value) => value.trim() !== start && save({ start: value })), h("small", { class: "note", text: "Run in the run\u{2019}s copy, after the get-ready line. The address it prints is where the AIs and the App page look." })],
    kind === "electron" && line("How it starts", "From the copy\u{2019}s own Electron. Each copy needs its node_modules: set the get-ready line, such as npm ci."),
    (kind === "web" || kind === "electron") && line("Internet for the app", "On while it runs, so that the AIs and the App page can reach it."),
    kind === "unity" && [
      line("Opens in your Unity", "On the run\u{2019}s copy, never your own folder. Your project\u{2019}s Library is copied into it first, so that Unity imports less. The game needs Unity\u{2019}s Pipeline package."),
      line("Ask me once per run", "Before your Unity opens a run\u{2019}s copy. Off: it opens without asking, the same trust as your Claude Code game sessions.", toggle(asks, "Ask me once per run", () => save({ unityAsk: !asks }))),
    ],
  );
}

function protectedPart(app, said) {
  const { rules } = said;
  const add = field("protect", "", { placeholder: "docs/legal/**", maxlength: "200", "aria-label": "A file or folder to protect" }, async (value) => {
    page.fields.delete("protect");
    page.adding = false;
    if (value.trim() !== "") await rulesOf(app, { protected: [...rules.protected, value.trim()] });
    else renderProjectPage(app);
  }, () => {
    page.fields.delete("protect");
    page.adding = false;
    renderProjectPage(app);
  });
  return h(
    "div",
    { class: "part" },
    head("Always ask me before these change", quiet("Add\u{2026}", () => {
      page.adding = true;
      renderProjectPage(app);
      add.focus();
    }, "plus")),
    h("div", { class: "chips" }, rules.protected.map((path) => h("span", { class: "chip" }, path, h("button", { type: "button", "aria-label": `Stop protecting ${path}`, title: "Stop protecting it", onclick: () => rulesOf(app, { protected: rules.protected.filter((one) => one !== path) }) }, icon("x")))), page.adding && add),
    h("small", { class: "note", text: "Work that changes one of these always waits for you, whatever the freedom." }),
  );
}

function accountPart(app, project) {
  if (project.sample || !hasAccounts(app)) return null;
  const mine = (project.accounts ?? []).find((one) => one.adapterId === "claude-code");
  if (!mine) return null;
  return h("div", { class: "part" }, head("Claude account"), line([square("claude"), mine.gone ? "None: choose one" : mine.name], mine.usual ? "Every chat, run and step here uses it." : mine.standIns ? "When it runs out, another AI answers." : "When it runs out, the chat waits.", edge("Change\u{2026}", () => openProjectAccount(app, project))));
}

// Its chats, where it has any: the page is also what a project without an
// open chat shows.
function chatsPart(app, project) {
  if (project.conversations.length === 0) return h("div", { class: "part" }, head("Chats"), h("p", { class: "muted", text: project.sample ? "No chat here." : "No chat yet. The first one starts as a brainstorm where two of your AIs are ready." }));
  return h("div", { class: "part" }, head("Chats"), project.conversations.slice(0, 8).map((chat) => h("button", { type: "button", class: "recent-row short", onclick: () => app.openChat(chat.id), oncontextmenu: (event) => {
    event.preventDefault();
    app.menu(event.currentTarget, chatItems(app, chat), { x: event.clientX, y: event.clientY });
  } }, icon(KIND_ICON[chat.kind] ?? "chat"), h("b", { text: chat.title }), h("time", { text: whenWords(chat.updatedAt) }))));
}

const SHOWN_EVENTS = 6;
function activityPart(app) {
  const shown = page.allEvents ? page.events : page.events.slice(-SHOWN_EVENTS);
  return h(
    "div",
    { class: "part", id: "projectActivity" },
    head("Activity"),
    page.events.length === 0 ? h("p", { class: "muted", text: "Nothing has been recorded here yet." }) : eventRows(app, shown),
    !page.allEvents && page.events.length > SHOWN_EVENTS
      ? quiet("Show all", () => {
          page.allEvents = true;
          renderProjectPage(app);
        })
      : page.more && page.allEvents && edge("Show earlier", () => readEvents(app, true)),
  );
}

export function renderProjectPage(app) {
  const node = $("#projectPage");
  if (node.hidden) {
    // Read again the next time it is opened.
    page.id = null;
    page.fields.clear();
    return;
  }
  const { view } = app.state;
  const project = view.projects.find((one) => one.id === view.current?.project?.id);
  if (!project) return;
  if (page.id !== project.id) {
    Object.assign(page, { id: project.id, said: null, reading: true, error: "", adding: false, events: [], more: false, allEvents: false });
    page.fields.clear();
    readEvents(app);
    if (!project.sample) read(app);
    else page.reading = false;
  }
  const { said } = page;
  const linked = said?.linked === true;
  app.headActs(
    linked && edge("Open folder", () => app.act("revealProjectFolder", { projectId: project.id }, { silent: true }), "i-open"),
    linked && edge("Push\u{2026}", () => openPush(app, project.id)),
    !project.sample && edge("New chat", () => app.newChatIn(project.id), "plus"),
  );
  keepingFocus(() =>
    replace(
      node,
      page.error && h("p", { class: "page-error", role: "alert", text: page.error }),
      h(
        "div",
        { class: "pair" },
        h("div", {}, project.sample ? chatsPart(app, project) : [folderPart(app, project, said), linked && said.rules && howPart(app, said), linked && lines(app, said), !linked && chatsPart(app, project)]),
        h(
          "div",
          {},
          linked && said.rules && [appPart(app, said), protectedPart(app, said)],
          accountPart(app, project),
          h("div", { class: "part" }, head("This project"), h("div", { class: "home-acts" }, edge("Rename\u{2026}", () => app.renameProject(project)), linked && edge("Unlink the folder", () => change(app, "unlinkFolder", {})), project.sample && edge("Remove the sample workspace\u{2026}", () => app.removeSample()))),
          linked && chatsPart(app, project),
          activityPart(app),
        ),
      ),
    ),
  );
}
