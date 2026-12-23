// Home (H8, D371, D372; design/h8-screens, home and first): the box for a new
// chat, what waits for the person in any chat, their last chats, and what is
// left on their plans. The first time, what has to be ready comes first.
//
// A question an AI asks is answered in its chat, where it is shown whole: Home
// opens it there. Only a point of a brainstorm is decided here, since its
// answers are whole on the button.

import { $, h, icon, keepingFocus, replace } from "./dom.js";
import { PLAN_NOTE, openPayment } from "./payment.js";
import { clock, limitWords } from "./logic.js";
import { KIND_ICON, planBar, square } from "./frame.js";
import { listed } from "./requests.js";
import { offerImport } from "./claudecode.js";
import { readyFolder } from "./folder.js";
import { updateLine } from "./upgrade.js";
import { seenEnough, unseen } from "./seen.js";

const KINDS = [
  ["direct", "Chat", "chat"],
  ["group", "Group chat", "i-group"],
  ["brainstorm", "Brainstorm", "i-brain"],
  ["orchestra", "Team lead", "i-lead"],
];

const homeState = (app) => (app.state.home ??= { kind: "direct", projectId: undefined, to: null, all: false, box: null });

// "13:59", "Yesterday", "Saturday", "3 Dec".
function shortWhen(iso, now = new Date()) {
  const at = new Date(iso);
  const days = Math.round((new Date(now.toDateString()) - new Date(at.toDateString())) / 86_400_000);
  if (days <= 0) return clock(iso);
  if (days === 1) return "Yesterday";
  if (days < 7) return at.toLocaleDateString("en-GB", { weekday: "long" });
  return at.toLocaleDateString("en-GB", { day: "numeric", month: "short", ...(at.getFullYear() === now.getFullYear() ? {} : { year: "numeric" }) });
}

// ---- the box ------------------------------------------------------------------------
function boxOf(app) {
  const state = homeState(app);
  if (state.box) return state.box;
  const input = h("textarea", { id: "homeInput", "aria-label": "Your message", rows: "2" });
  input.addEventListener("keydown", (event) => {
    if (event.key !== "Enter" || event.shiftKey || event.isComposing) return;
    if ((app.state.view.settings.sendWith ?? "enter") === "ctrl_enter" && !(event.ctrlKey || event.metaKey)) return;
    event.preventDefault();
    start(app);
  });
  state.box = input;
  return input;
}

let starting = false;
// Makes the chat and hands it the words. `then` is done in the new chat
// instead of sending: a file to add, or speaking.
async function start(app, then = null) {
  const state = homeState(app);
  const body = boxOf(app).value;
  if (starting || (then === null && body.trim() === "")) return;
  starting = true;
  try {
    // Who is named under the box is who it goes to; the words leave the box when the new chat has them.
    const took = () => {
      if (boxOf(app).value === body) boxOf(app).value = "";
    };
    await app.startChat({ projectId: projectNow(app)?.id ?? null, mode: state.kind, adapterId: state.kind === "direct" ? (pickedNow(app)?.id ?? null) : null, body, then, took });
  } finally {
    starting = false;
  }
}

function projectNow(app) {
  const state = homeState(app);
  const own = app.state.view.projects.filter((project) => !project.sample);
  const id = state.projectId === undefined ? app.state.view.settings.selectedProjectId : state.projectId;
  return own.find((project) => project.id === id) ?? null;
}

// Who a new chat in the chosen project starts with, as the main process would seat it.
const startsWith = (app) => app.state.view.home?.apart?.[projectNow(app)?.id] ?? app.state.view.home;
function pickedNow(app) {
  const chats = app.state.view.app.chats ?? [];
  return chats.find((chat) => chat.id === homeState(app).to) ?? chats.find((chat) => chat.id === startsWith(app)?.to) ?? chats[0] ?? null;
}

function newChat(app) {
  const { view } = app.state;
  const state = homeState(app);
  const chats = view.app.chats ?? [];
  const project = projectNow(app);
  const own = view.projects.filter((one) => !one.sample);
  const choose = (id) => () => {
    state.projectId = id;
    app.render();
  };
  const picked = pickedNow(app);
  const tone = (label) => square(label.toLowerCase());
  const everyone = state.kind === "brainstorm" ? (startsWith(app)?.pair ?? []) : [];
  const to =
    chats.length === 0
      ? null
      : state.kind === "direct"
        ? h("button", { type: "button", class: "to-pick", id: "homeTo", "aria-haspopup": "menu", onclick: (event) => app.menu(event.currentTarget, chats.map((chat) => ({ label: chat.label, mark: tone(chat.label), on: chat.id === picked?.id, run: () => {
            state.to = chat.id;
            app.render();
          } }))) }, "To ", picked && tone(picked.label), h("b", { text: picked?.label ?? "" }), icon("i-down", "icon chev"))
        : h("span", { class: "to-pick" }, "To ", everyone.length > 0 ? [everyone.map(tone), h("b", { text: listed(everyone) })] : state.kind === "orchestra" ? [icon("i-lead"), h("b", { text: "The lead" })] : h("b", { text: "Everyone" }));
  return h(
    "section",
    { class: "home-new", "aria-label": "New chat" },
    h(
      "div",
      { class: "begin" },
      h("h1", { text: "New chat" }),
      h("button", { type: "button", class: "edge-btn", id: "homeProject", "aria-haspopup": "menu", onclick: (event) => app.menu(event.currentTarget, [...own.map((one) => ({ label: one.name, icon: "folder", on: one.id === project?.id, run: choose(one.id) })), ...(own.length > 0 ? ["-"] : []), { label: "No project", icon: "chat", on: project === null, run: choose(null) }, { label: "New project\u{2026}", icon: "plus", run: () => app.newProject() }]) }, icon("folder"), project?.name ?? "No project", icon("i-down", "icon chev")),
    ),
    h("div", { class: "kind-picker", role: "radiogroup", "aria-label": "What kind of chat" }, KINDS.map(([kind, label, mark]) => h("button", { type: "button", role: "radio", "aria-checked": String(state.kind === kind), class: state.kind === kind ? "on" : "", onclick: () => {
      state.kind = kind;
      app.render();
      boxOf(app).focus();
    } }, icon(mark), label))),
    h(
      "div",
      { class: "composer home-box" },
      boxOf(app),
      h(
        "div",
        { class: "composer-bottom" },
        h("button", { type: "button", class: "icon-btn", "aria-label": "Add a file or a skill", title: "Starts the chat, and adds a file or a skill to it", onclick: () => start(app, "attach") }, icon("i-clip")),
        h("button", { type: "button", class: "icon-btn", id: "homeSpeak", "aria-label": "Speak your message", title: "Starts the chat, and listens", onclick: () => start(app, "speak") }, icon("mic")),
        to,
        h("button", { type: "button", class: "send", id: "homeSend", onclick: () => start(app) }, chats.length > 0 ? "Send" : "Save", icon("arrow")),
      ),
    ),
  );
}

// ---- what waits for the person ----------------------------------------------------------
function waits(app) {
  const list = app.state.view.home?.waits ?? [];
  const more = (app.state.view.home?.count ?? 0) - list.length;
  if (list.length === 0) return null;
  // The question with its answers: another one is new, and so is one that comes back.
  const keyOf = (one) => `home|${JSON.stringify([one.conversationId, one.messageId ?? null, one.kind, one.words, one.options ?? null])}`;
  unseen((key) => key.startsWith("home|"), new Set(list.map(keyOf)));
  return h(
    "section",
    { class: "waits-list", "aria-label": "Waiting for you" },
    list.map((one, index) => {
      const key = keyOf(one);
      const open = () => app.openChat(one.conversationId, { at: one.kind === "decide" ? one.messageId : "ask" });
      const node = h(
        "div",
        { class: "waits" },
        h("div", {}, h("small", {}, index === 0 && [icon("i-inbox"), h("b", { text: "Waiting for you" })], [one.title, one.project].filter(Boolean).join(", ")), h("h2", { text: one.words })),
        one.kind === "decide"
          ? h(
              "div",
              { class: "picks" },
              one.options.map((option) =>
                h("button", { type: "button", class: "pick-btn", onclick: (event) => {
                  // A decision: a real press, on words that have been there to read.
                  if (!event.isTrusted || event.detail < 1 || !seenEnough(key, node)) return;
                  app.act("decide", { messageId: one.messageId, question: one.question, choice: option.text });
                } }, option.by.map(square), option.text),
              ),
              h("button", { type: "button", class: "quiet-btn", onclick: open }, "Open the chat"),
            )
          : h("div", { class: "picks" }, h("button", { type: "button", class: "pick-btn", onclick: open }, "Open the chat")),
      );
      if (one.kind === "decide") {
        const look = () => seenEnough(key, node, look);
        look();
      }
      return node;
    }),
    more > 0 && h("p", { class: "home-note", text: `and ${more} more, marked in the list` }),
  );
}

// ---- the last chats ------------------------------------------------------------------------
function recent(app) {
  const { view } = app.state;
  const state = homeState(app);
  const lines = new Map((view.home?.chats ?? []).map((chat) => [chat.id, chat]));
  const every = [...view.projects.filter((project) => !project.sample).flatMap((project) => project.conversations.map((chat) => ({ ...chat, project: project.name }))), ...view.recent.filter((chat) => !chat.sample)].sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : -1));
  if (every.length === 0) return null;
  const shown = state.all ? every : (view.home?.chats ?? []);
  return h(
    "section",
    { class: "home-recent", "aria-label": "Recent chats" },
    h("div", { class: "begin small" }, h("h2", { text: "Recent chats" }), every.length > (view.home?.chats ?? []).length && h("button", { type: "button", class: "quiet-btn", onclick: () => {
      state.all = !state.all;
      app.render();
    } }, state.all ? "Show fewer" : `View all ${every.length}`, icon(state.all ? "i-down" : "i-right", "icon chev"))),
    shown.map((chat) => h("button", { type: "button", class: "recent-row", onclick: () => app.openChat(chat.id) }, icon(KIND_ICON[chat.kind] ?? "chat"), h("b", { text: chat.title }), h("span", { text: chat.project ?? "Outside projects" }), h("span", { class: "said" }, (chat.working ?? []).map(square), chat.waits ? h("i", { class: "wdot" }) : null, lines.get(chat.id)?.line ?? ""), h("time", { text: shortWhen(chat.updatedAt) }))),
  );
}

// ---- what is left on the plans ---------------------------------------------------------------
function plans(app) {
  const ais = (app.state.view.ais ?? []).filter((ai) => ai.limits);
  if (ais.length === 0) return null;
  return h(
    "section",
    { class: "home-plans", "aria-label": "Left on your plans" },
    h("div", { class: "begin small" }, h("h2", { text: ais.some((ai) => ai.limits.spend) ? "Left on your plans and keys" : "Left on your plans" })),
    h(
      "div",
      { class: "plans" },
      ais.map((ai) => {
        const tight = ai.limits.tightest ? ai.limits.windows.find((window) => window.id === ai.limits.tightest.id) : null;
        const words = limitWords(tight ?? null);
        return h("button", { type: "button", class: "plan-row", title: `Every limit of ${ai.label}, in Accounts`, onclick: () => app.openSettings("accounts") }, h("span", {}, square(ai.ai), ai.label, ai.account && h("small", { text: ai.account }), h("em", { text: ai.limits.spend ? `${ai.limits.spend.day} of ${ai.limits.spend.capDay} today` : words.percent === null ? "Not reported yet" : `${words.percent}%` })), planBar(ai.limits, ai.ai), words.percent !== null && h("small", { text: [words.label, words.when].filter(Boolean).join(", ") }));
      }),
    ),
  );
}

// ---- the first time ------------------------------------------------------------------------------
// The AIs a chat can use, as their last check left them, until all are ready.
// "Check them" checks each as Accounts does; a check never signs in, and the
// app runs no sign-in line.
function getReady(app) {
  const all = app.state.view.ready ?? [];
  if (all.length === 0 || all.every((ai) => ai.ready)) return null;
  const ready = all.filter((ai) => ai.ready);
  const rest = all.filter((ai) => !ai.ready);
  if (ready.length > 0 && !app.state.readyOpen) {
    return h("div", { class: "home-line ready-card folded" }, h("span", { text: `${listed(ready.map((ai) => ai.ai))} ${ready.length === 1 ? "is" : "are"} ready. ${listed(rest.map((ai) => ai.ai))} ${rest.length === 1 ? "is" : "are"} not set up yet.` }), h("button", { type: "button", class: "quiet-btn", onclick: () => ((app.state.readyOpen = true), app.render()) }, "Show"));
  }
  const last = all.map((ai) => ai.checkedAt).filter(Boolean).sort().at(-1) ?? null;
  const check = h("button", { type: "button", class: "primary", id: "checkAllAIs" }, "Check them");
  check.onclick = async () => {
    // What the check found stays in sight, folded or not.
    app.state.readyOpen = true;
    check.disabled = true;
    check.textContent = "Checking\u{2026}";
    await app.act("checkAllAIs", {}, { silent: true });
    check.disabled = false;
    check.textContent = "Check them";
  };
  const copy = async (text, words) => {
    try {
      await navigator.clipboard.writeText(text);
      app.toast(words);
    } catch {
      app.toast("It could not be copied.", true);
    }
  };
  const edge = (words, run) => h("button", { type: "button", class: "edge-btn", onclick: run }, words);
  const bare = (words, run) => h("button", { type: "button", class: "quiet-btn", onclick: run }, words);
  return h(
    "section",
    { class: "ready-card", "aria-label": "Get ready" },
    all.map((ai) => {
      const missing = !ai.ready && !ai.checked;
      return h(
        "div",
        { class: "line ready-ai", dataset: { adapter: ai.adapterId } },
        h("div", {}, h("b", {}, square(ai.ai.toLowerCase()), ai.ai), h("small", { text: ai.ready ? (ai.onKey ? "Runs on your API key, billed to you by use" : ai.plan ? `${ai.plan} plan, signed in` : "Signed in for this app") : [ai.checked ? ai.why || "It could not be used." : null, ai.needs ? `Needs ${ai.needs.program}${ai.needs.version ? ` ${ai.needs.version}` : ""}.` : null, missing ? "Not looked at yet." : null].filter(Boolean).join(" ") })),
        h(
          "div",
          { class: "ends" },
          ai.ready
            ? [h("span", { class: "muted", text: "Ready" }), icon("check")]
            : [
                ai.signIn && !ai.onKey && edge("Copy the sign-in line", () => copy(ai.signIn, "Copied. Paste it into PowerShell, sign in, then press Check them.")),
                ai.needs && bare(`Get it at ${ai.needs.host}`, () => app.act("openInstallPage", { adapterId: ai.adapterId }, { silent: true })),
                ai.needs?.installLine && bare("Copy the install line", () => copy(ai.needs.installLine, "Copied. Paste it into PowerShell; it needs Node.js. Then press Check them.")),
                ai.keyable && bare(ai.onKey ? "Plans and API keys" : "Use an API key instead", () => openPayment(app, ai.adapterId)),
              ],
        ),
      );
    }),
    readyFolder(app),
    h("div", { class: "home-acts" }, check, h("span", { class: "muted", text: last ? `Checked ${clock(last)}` : "Not checked yet" })),
    h("p", { class: "home-note", text: PLAN_NOTE }),
  );
}

function first(app, card) {
  const { view } = app.state;
  const claude = view.claudeCode?.available && view.claudeCode.state === "never";
  return [
    h("div", { class: "begin" }, h("h1", { text: "Welcome to Conclavier" })),
    h("p", { class: "home-lead", text: (view.app.chats ?? []).length > 0 ? "It uses the AI programs you already have, on your own plans." : "Projects, chats and files are kept on this PC. This version connects to no AI: what you write is saved here and is not sent anywhere." }),
    card,
    h("div", { class: "begin small" }, h("h2", { text: "Then start" })),
    h(
      "div",
      { class: "home-acts" },
      h("button", { type: "button", class: "edge-btn", id: "emptyNewConversation", onclick: () => $("#newChat").click() }, icon("plus"), "New chat"),
      h("button", { type: "button", class: "edge-btn", id: "emptyNewProject", onclick: () => app.newProject() }, icon("folder"), "New project"),
      claude && h("button", { type: "button", class: "edge-btn", onclick: () => offerImport(app) }, "Bring in your Claude Code chats\u{2026}"),
      !view.sampleLoaded && h("button", { type: "button", class: "quiet-btn", id: "emptySample", onclick: () => app.act("loadSample", {}) }, "Add the sample workspace"),
    ),
  ];
}

export function renderHome(app) {
  const page = $("#homePage");
  if (page.hidden) {
    unseen((key) => key.startsWith("home|"));
    return;
  }
  const { view } = app.state;
  const own = view.projects.some((project) => !project.sample) || view.recent.some((chat) => !chat.sample) || view.recentArchived.some((chat) => !chat.sample);
  const card = getReady(app);
  keepingFocus(() => replace(page, h("div", { class: "home" }, updateLine(app), own ? [newChat(app), card, waits(app), recent(app), plans(app)] : first(app, card))));
}
