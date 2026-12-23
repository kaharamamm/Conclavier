// The page. It shows the picture of the workspace that the main process
// gives it, and asks for changes through the named actions in preload.cjs.
// It keeps nothing of its own that matters: everything that is to last is in
// the workspace file, and comes back in the next picture.

import { renderTalkStrip } from "./brainstorm.js";
import { briefEnds, renderPlan } from "./plan.js";
import { $, $$, h, icon, pageZoom, replace } from "./dom.js";
import { renderComposer, renderConversation, renderLive, tickLive } from "./conversation.js";
import { applyBeside, chatShown, headActs, placeOf, renderFrame, renderPeopleStates, wireFrame } from "./frame.js";
import { askName, confirm, initConnections, initDialogs, initTeam, openConnections, openContext, openFile, openTeam } from "./dialogs.js";
import { renderInspector, replayControls, watchTeamMap } from "./inspector.js";
import { REPLAY_IDLE, stripFor } from "./logic.js";
import { renderActivity, renderFiles } from "./panels.js";
import { initFolder, projectPlace, showEverything } from "./folder.js";
import { initCoding, onCodingEvent, openCoding } from "./coding.js";
import { addressees, applyEvent, applyState, heldFor, listed, liveOf, newRequests, settle } from "./requests.js";
import { projectAddItems, renderSidebar } from "./sidebar.js";
import { initSettings, memoryActs, memoryOpened, openSettings, renderMemory, renderSettings } from "./memory.js";
import { initFind, openFind } from "./find.js";
import { renderHome } from "./home.js";
import { initLead, isLeadChat, openLead, openRun, planTime, runFoot, tickRuns } from "./runs.js";
import { renderProjectPage } from "./project.js";
import { initUpgrade, renderUpgradeBar } from "./upgrade.js";
import { initOwnSetup } from "./ownsetup.js";
import { initClaudeCodeSettings, offerClaudeCode, onImportEvent } from "./claudecode.js";
import { appEnds, hideSite, initSites, leaveServices, openServices, openSite, renderServicesMode, renderSite, settleSite, siteCovered } from "./services.js";
import { initVoice, toggleListening } from "./voice.js";
import { initToolGrid } from "./aitools.js";
import { chosenSkillIds, clearChosenSkills, composerAddItems, initComposerSkills, openSkills, renderSkillChips, renderSkillsMode } from "./skills.js";

const api = window.workspace;

const state = {
  view: null,
  // The messages and events of what is open, including earlier pages that
  // were asked for. Kept only while the same thing stays open.
  loaded: { key: null, messages: new Map(), events: new Map(), moreEvents: null },
  showArchived: new Set(),
  replay: REPLAY_IDLE,
  draftFor: undefined,
  draftDirty: false,
  // The messages being handed over now, by chat: what the box of each holds,
  // and whether handing over waits for the AI's own program (D362).
  handing: new Map(),
  // Requests that are running, as the main process has told of them.
  requests: newRequests(),
};

// Actions that change what is open. What is being typed is saved first.
// A new chat in Your tools (D326) leaves the page it was started from, too.
const LEAVING = new Set(["openConversation", "selectProject", "createConversation", "archiveConversation", "loadSample", "removeSample", "startToolChat", "makeTool"]);

// The project a new conversation of the person's own goes into: the open
// project when it is theirs, and none while a sample project is open.
const ownProjectId = () => (state.view.current?.project && !state.view.current.project.sample ? state.view.current.project.id : null);

const scopeKey = (view = state.view) => (view?.current?.conversation ? `c:${view.current.conversation.id}` : view?.current?.project ? `p:${view.current.project.id}` : null);
const darkNow = () => matchMedia("(prefers-color-scheme: dark)").matches;
// "system" (or nothing chosen) follows Windows, and changes with it.
const themeNow = () => (state.view.settings.theme === "dark" || state.view.settings.theme === "light" ? state.view.settings.theme : darkNow() ? "dark" : "light");

// ---- telling the person -------------------------------------------------------------
let toastTimer = null;
// Above everything, an open dialog included: what is shown last is on top,
// so a notice that is on screen is raised again when a dialog opens (D362).
function raiseToast() {
  const node = $("#toast");
  if (node.hidden) return;
  node.hidePopover();
  node.showPopover();
}
document.addEventListener("toggle", (event) => {
  if (event.target.localName === "dialog" && event.newState === "open") raiseToast();
}, true);
// A toast may carry one action, such as Undo.
function toast(text, problem = false, action = null) {
  const node = $("#toast");
  replace(node, text, action && h("button", { type: "button", class: "toast-action", onclick: () => {
    node.hidden = true;
    action.run();
  } }, action.label));
  node.classList.toggle("problem", problem);
  node.hidden = false;
  raiseToast();
  clearTimeout(toastTimer);
  // A button on it cannot be pressed while a dialog is open: its time runs
  // from when the dialog is closed (D366).
  const stay = action ? 6_000 : problem ? 7_000 : 2_800;
  let covered = false;
  const look = () => {
    const now = action !== null && $("dialog[open]") !== null;
    if (now || covered) {
      toastTimer = setTimeout(look, now ? 300 : stay);
      covered = now;
      return;
    }
    node.hidden = true;
  };
  toastTimer = setTimeout(look, stay);
}

// ---- small menus ----------------------------------------------------------------------
let openMenu = null;
function closeMenu() {
  if (!openMenu) return;
  openMenu.node.remove();
  openMenu.anchor.setAttribute("aria-expanded", "false");
  openMenu = null;
  siteCovered(app);
}
// An item is { label, run }, and may have an icon or a mark of its own, a
// note at its end, `on` for the one that holds now, and `disabled`. With `at`,
// the menu opens where the right button was pressed.
function menu(anchor, items, at = null) {
  if (openMenu?.anchor === anchor && at === null) {
    closeMenu();
    return;
  }
  closeMenu();
  const node = h(
    "div",
    { class: "menu", role: "menu" },
    items.map((item) =>
      item === "-"
        ? h("hr")
        : h(
            "button",
            {
              type: "button",
              role: item.on === undefined ? "menuitem" : "menuitemradio",
              "aria-checked": item.on === undefined ? null : String(item.on),
              disabled: item.disabled === true,
              onclick: () => {
                closeMenu();
                item.run();
              },
            },
            item.mark ?? (item.icon && icon(item.icon)),
            h("span", { text: item.label }),
            item.note && h("em", { text: item.note }),
            item.on && icon("check", "icon menu-on"),
          ),
    ),
  );
  document.body.append(node);
  const zoom = pageZoom();
  const box = at ? { left: at.x, top: at.y, bottom: at.y } : anchor.getBoundingClientRect();
  const [top, bottom] = [box.top / zoom, box.bottom / zoom];
  node.style.left = `${Math.max(8, Math.min(box.left / zoom, innerWidth / zoom - node.offsetWidth - 8))}px`;
  node.style.top = `${bottom + 4 + node.offsetHeight > innerHeight / zoom ? Math.max(8, top - node.offsetHeight - 4) : bottom + 4}px`;
  anchor.setAttribute("aria-expanded", "true");
  openMenu = { node, anchor };
  siteCovered(app);
  $("button:not([disabled])", node)?.focus();
}
document.addEventListener("pointerdown", (event) => {
  if (openMenu && !openMenu.node.contains(event.target) && !openMenu.anchor.contains(event.target)) closeMenu();
}, true);
document.addEventListener("keydown", (event) => {
  if (!openMenu) return;
  const buttons = $$("button:not([disabled])", openMenu.node);
  const at = buttons.indexOf(document.activeElement);
  if (event.key === "Escape") {
    const anchor = openMenu.anchor;
    closeMenu();
    if (anchor.isConnected) anchor.focus();
  } else if (event.key === "ArrowDown") buttons[(at + 1) % buttons.length]?.focus();
  else if (event.key === "ArrowUp") buttons[(at - 1 + buttons.length) % buttons.length]?.focus();
  else return;
  event.preventDefault();
});

// ---- asking for a change ----------------------------------------------------------------
let draftTimer = null;
async function flushDraft() {
  clearTimeout(draftTimer);
  if (!state.draftDirty || !state.draftFor) return;
  state.draftDirty = false;
  await keepDraft(state.draftFor, $("#messageInput").value);
}
async function keepDraft(conversationId, body) {
  const handed = state.handing.get(conversationId);
  if (handed) handed.box = body;
  try {
    await api.saveDraft({ conversationId, body });
  } catch {
    // The words are still in the box, and are saved with the next change.
  }
}

// The button a person pressed last, and when: an action that takes longer
// than a quarter of a second marks it as working, so a slow check never looks
// like a press that did nothing. Only how it looks changes: it is not
// disabled or made anew, and a second press on it is ignored while it works.
let pressed = { button: null, at: 0 };
document.addEventListener("pointerdown", (event) => {
  const button = event.target instanceof Element ? event.target.closest("button") : null;
  pressed = { button, at: Date.now() };
}, true);

function working(button) {
  if (!button) return () => {};
  const timer = setTimeout(() => {
    if (!button.isConnected) return;
    button.classList.add("is-busy");
    button.setAttribute("aria-busy", "true");
  }, 250);
  return () => {
    clearTimeout(timer);
    button.classList.remove("is-busy");
    button.removeAttribute("aria-busy");
  };
}

async function act(name, input = {}, { silent = false } = {}) {
  const button = pressed.button && Date.now() - pressed.at < 1500 && pressed.button.isConnected ? pressed.button : null;
  pressed = { button: null, at: 0 };
  const done = working(button);
  try {
    return await actNow(name, input, { silent });
  } finally {
    done();
  }
}

// Back to the chat that is open: no page of its own, no website over it.
function leavePages() {
  leaveServices(app);
  state.page = null;
  if (state.site && !state.site.app) hideSite(app);
}

async function actNow(name, input, { silent }) {
  if (LEAVING.has(name)) {
    await flushDraft();
    leavePages();
  }
  let reply;
  try {
    reply = await api[name](input);
  } catch {
    reply = { ok: false, code: "failed", message: "The window could not reach the workspace. Nothing was changed." };
  }
  if (reply.view) setView(reply.view);
  if (!reply.ok && !silent && reply.result?.cancelled !== true) toast(reply.message, true);
  return reply;
}

// ---- the picture ----------------------------------------------------------------------
// While a button is held down nothing is drawn anew, so that the press comes
// up on the button it went down on. What waited is drawn when it is let go.
let held = null;
// The same while text of the chat is being selected with the pointer; what an
// AI is writing goes on being shown meanwhile, in its own place (D362).
let selecting = null;
const waiting = [];
function letGo() {
  if (held === null && selecting === null) return;
  clearTimeout(held);
  clearTimeout(selecting);
  held = null;
  selecting = null;
  for (const paint of waiting.splice(0)) paint();
}
const whenFree = (paint) => {
  // What waits is drawn in its order: an answer that has ended is not taken
  // away before the message it became is there.
  if (held === null && (selecting === null || (paint === drawLive && waiting.length === 0))) paint();
  else if (!waiting.includes(paint)) waiting.push(paint);
};
document.addEventListener("pointerdown", (event) => {
  if (!(event.target instanceof Element)) return;
  if (!event.target.closest("button, summary")) {
    if (event.button !== 0 || !event.target.closest("#messages")) return;
    clearTimeout(selecting);
    selecting = setTimeout(letGo, 10_000);
    return;
  }
  clearTimeout(held);
  held = setTimeout(letGo, 3000);
}, true);
// The click comes after the pointer is up: it is let through first.
for (const name of ["pointerup", "pointercancel"]) document.addEventListener(name, () => setTimeout(letGo, 0), true);
addEventListener("blur", letGo);

// The chat follows what arrives, except while the pointer is on a Stop: a
// growing answer would take the button away from under it. What was held back
// is caught up with once the pointer has left.
let behind = false;
const atEndOf = (scroll) => behind || scroll.scrollHeight - scroll.scrollTop - scroll.clientHeight < 140;
function scrollToEnd() {
  const scroll = $("#scroll");
  behind = false;
  scroll.scrollTop = scroll.scrollHeight;
}
function followToEnd() {
  if ($$(".request-stop").some((button) => button.matches(":hover"))) behind = true;
  else scrollToEnd();
}
$("#scroll").addEventListener("wheel", () => { behind = false; }, { passive: true });

function setView(view) {
  const key = scopeKey(view);
  const sameThing = key === state.loaded.key;
  const lastBefore = sameThing ? Math.max(0, ...[...state.loaded.messages.values()].map((message) => message.seq)) : 0;
  if (!sameThing) {
    replayControls.reset(app);
    state.loaded = { key, messages: new Map(), events: new Map(), moreEvents: null };
  }
  for (const message of view.current?.messages ?? []) state.loaded.messages.set(message.id, message);
  for (const event of view.current?.events ?? []) state.loaded.events.set(event.id, event);
  state.view = view;
  // What the record now accounts for is shown from the record.
  settle(state.requests, view);
  // Every request still open here that the page has not heard of is asked about.
  for (const open of view.current?.openRequests ?? []) if (!state.requests.has(open.id)) resync(open.id);
  whenFree(() => paint({ sameThing, lastBefore }));
}

function paint({ sameThing, lastBefore }) {
  const { view } = state;
  const scroll = $("#scroll");
  if (!sameThing) behind = false;
  const atEnd = atEndOf(scroll);
  const heightBefore = scroll.scrollHeight;
  const cards = sameThing ? $$("#messages .stand").length : null;
  render();
  // They have stopped, and where they stand is there: shown from its top (H8, D358).
  if (cards !== null && atEnd && chatShown(app) && $$("#messages .stand").length > cards) {
    const card = $$("#messages .stand").at(-1);
    (card.previousElementSibling?.classList.contains("round-line") ? card.previousElementSibling : card).scrollIntoView({ block: "start" });
    return;
  }
  // Something new is shown at the end, unless the person reads further up;
  // their own message is always shown.
  const fresh = (view.current?.messages ?? []).filter((message) => message.seq > lastBefore);
  // So is whatever makes the chat longer: a round's line, a card under an answer.
  const news = fresh.length > 0 || scroll.scrollHeight > heightBefore;
  if (!chatShown(app)) return;
  if (!sameThing || fresh.some((message) => message.authorKind === "person")) scrollToEnd();
  else if (atEnd && news) followToEnd();
}

const loadedMessages = () => {
  const messages = [...state.loaded.messages.values()].sort((a, b) => a.seq - b.seq);
  // Messages of a conversation are numbered from one with no gaps.
  return { messages, hasEarlier: messages.length > 0 && messages[0].seq > 1 };
};
const loadedEvents = () => ({ events: [...state.loaded.events.values()].sort((a, b) => a.id - b.id), hasEarlier: state.loaded.moreEvents ?? state.view.current?.hasEarlierEvents ?? false });

function render() {
  const { view } = state;
  document.documentElement.dataset.theme = themeNow();
  document.documentElement.dataset.textSize = view.settings.textSize ?? "normal";
  document.body.classList.toggle("reduce", view.settings.reduceMotion);
  // The strip across the top is there only when what is on screen is not
  // the person's own and real: the sample, or a simulated adapter (D178).
  const strip = stripFor(view, placeOf(app));
  $("#strip").hidden = strip.label === "Local workspace";
  $("#stripLabel").textContent = strip.label[0] + strip.label.slice(1).toLowerCase();
  $("#stripText").textContent = strip.text;
  renderUpgradeBar(app);

  // What is shown is settled first: the website or the app that is gone, the
  // page beside the chat, then the window around them.
  settleSite(app);
  applyBeside(app, view.settings.tab);
  renderFrame(app);
  renderSidebar(app);

  renderConversation(app);
  renderPlan(app);
  renderMemory(app);
  renderActivity(app);
  // What the open page puts in its head and at its foot.
  const [headActs, footActs] = app.state.site?.app ? appEnds(app) : app.state.tabShown === "plan" ? [planTime(app), runFoot(app)] : app.state.tabShown === "brief" ? briefEnds() : app.state.tabShown === "memory" ? [memoryActs(app), null] : [null, null];
  replace($("#pageActs"), headActs);
  replace($("#pageFoot"), footActs);
  renderFiles(app);
  renderComposer(app);
  renderTalkStrip(app);
  renderSkillChips(app);
  renderInspector(app);
  renderSkillsMode(app);
  renderServicesMode(app);
  renderSite(app);
  renderHome(app);
  renderProjectPage(app);
  renderSettings(app);
}

// Opens a page beside the chat, or with "conversation" closes it. The button
// of the page that is open closes it too.
async function showTab(tab, { toggle = false } = {}) {
  const wasApp = Boolean(state.site?.app);
  if (wasApp) hideSite(app);
  const to = toggle && !wasApp && state.tabShown === tab ? "conversation" : tab;
  if (state.view.settings.tab === to && state.tabShown === to) {
    if (wasApp || !chatShown(app)) render();
    return;
  }
  // Shown before it is kept, so that a press answers at once.
  state.view.settings.tab = to;
  const scroll = $("#scroll");
  const atEnd = scroll.scrollHeight - scroll.scrollTop - scroll.clientHeight < 140;
  render();
  // The chat has another width now: what was at its end still is.
  if (atEnd) scrollToEnd();
  $("#pageBody").scrollTop = 0;
  await act("setSetting", { key: "tab", value: to }, { silent: true });
  // The library is looked at again when it is opened, so a file that went
  // away while the app was open is shown as missing.
  if (to === "files") await act("view", {}, { silent: true });
  if (to === "memory") await memoryOpened(app);
}

// ---- things the page does through more than one step ----------------------------------------
const newProject = () => {
  const place = projectPlace(app);
  return askName({
    title: "New project",
    label: "Project name",
    max: 120,
    ok: "Create project",
    extra: place,
    submit: async ({ name }) => {
      // The person's choice of a folder is good once: it is not used up on an empty name.
      if (name.trim() === "") return { ok: false, message: "The project\u2019s name cannot be empty." };
      return folderSaid(await act("createProject", { name, folder: place?.token() ?? null }, { silent: true }));
    },
  });
};

// A folder that could not follow its project or chat is said (D349).
const folderSaid = (reply) => {
  if (reply.ok && reply.result?.folder) toast(reply.result.folder);
  return reply;
};
const renameProject = (project) =>
  askName({ title: "Rename project", label: "Project name", value: project.name, max: 120, submit: async ({ name }) => folderSaid(await act("renameProject", { id: project.id, name }, { silent: true })) });

const renameConversation = (conversation) =>
  askName({
    title: "Rename chat",
    label: "Title",
    value: conversation.title,
    topic: conversation.topic ?? "",
    submit: async ({ name, topic }) => folderSaid(await act("renameConversation", { id: conversation.id, title: name, topic }, { silent: true })),
  });

const moveConversation = (conversation) =>
  askName({
    title: `Move \u{201c}${conversation.title}\u{201d}`,
    note: "Its files go with it.",
    label: null,
    ok: "Move",
    // Only the person's own projects: the sample workspace is kept apart.
    projects: [{ value: "", label: "No project", selected: !conversation.projectId }, ...state.view.projects.filter((project) => !project.sample).map((project) => ({ value: project.id, label: project.name, selected: project.id === conversation.projectId }))],
    submit: ({ project }) => act("moveConversation", { id: conversation.id, projectId: project || null }, { silent: true }),
  });

async function removeSample() {
  const yes = await confirm({
    title: "Remove the sample workspace?",
    note: "The sample projects, conversations, files and events are taken out. A sample conversation that holds something you wrote or attached is kept. Nothing of your own is removed.",
    yes: "Remove the sample",
  });
  if (!yes) return;
  const reply = await act("removeSample", {});
  if (reply.ok) toast(reply.result.kept > 0 ? `Sample removed. ${reply.result.kept} conversation${reply.result.kept === 1 ? " was" : "s were"} kept because of what you added.` : "Sample removed.");
}

async function addFiles(target) {
  const current = state.view.current;
  if (!current) return;
  const reply = await act("attachFiles", { target, conversationId: current.conversation?.id ?? null, projectId: current.project?.id ?? null });
  const result = reply.result ?? {};
  if (!reply.ok || result.cancelled) return;
  const said = [];
  if (result.added.length > 0) said.push(`${result.added.length} file${result.added.length === 1 ? "" : "s"} linked. ${result.added.length === 1 ? "It stays" : "They stay"} where ${result.added.length === 1 ? "it is" : "they are"}.`);
  for (const entry of [...result.rejected, ...result.skipped]) said.push(`${entry.name}: ${entry.message}`);
  if (said.length > 0) toast(said.join(" "), result.rejected.length > 0);
  if (target === "library" && placeOf(app) !== "files") showTab("files");
}

async function loadEarlierMessages() {
  const conversation = state.view.current?.conversation;
  const { messages } = loadedMessages();
  if (!conversation || messages.length === 0) return;
  const reply = await api.earlierMessages({ conversationId: conversation.id, beforeSeq: messages[0].seq });
  if (!reply.ok) return toast(reply.message, true);
  if (scopeKey() !== `c:${conversation.id}`) return undefined;
  const scroll = $("#scroll");
  const fromEnd = scroll.scrollHeight - scroll.scrollTop;
  for (const message of reply.result.messages) state.loaded.messages.set(message.id, message);
  renderConversation(app);
  // What was on screen stays where it was.
  scroll.scrollTop = scroll.scrollHeight - fromEnd;
  return undefined;
}

async function loadEarlierEvents() {
  const current = state.view.current;
  const { events } = loadedEvents();
  if (!current || events.length === 0) return;
  const key = scopeKey();
  const reply = await api.earlierEvents({ conversationId: current.conversation?.id ?? null, projectId: current.conversation ? null : current.project.id, beforeId: events[0].id });
  if (!reply.ok) return toast(reply.message, true);
  if (scopeKey() !== key) return undefined;
  for (const event of reply.result.events) state.loaded.events.set(event.id, event);
  state.loaded.moreEvents = reply.result.hasEarlier;
  renderActivity(app);
  return undefined;
}

// ---- requests to an adapter, as they are told of ---------------------------------------------
// The page asked what a request's state is, because it missed something.
async function resync(requestId) {
  let reply;
  try {
    reply = await api.requestState({ requestId });
  } catch {
    return;
  }
  if (reply?.ok && applyState(state.requests, reply.result)) followLive();
}

// What is arriving is drawn in its own place; the rest of the page is left
// as it is. The view stays at the end while the person has not scrolled away.
function followLive() {
  whenFree(drawLive);
}
function drawLive() {
  const scroll = $("#scroll");
  const atEnd = atEndOf(scroll);
  renderLive(app);
  renderComposer(app);
  renderPeopleStates(app);
  if (atEnd && chatShown(app)) followToEnd();
}

function onRequestEvent(raw) {
  // What happens in a coding session comes the same one way, marked as such.
  if (raw !== null && typeof raw === "object" && raw.stream === "coding") return onCodingEvent(app, raw);
  // The note-taker kept something from a round: the picture is read again.
  // A lead's run changed (H4): the picture is read again, plan and all.
  if (raw !== null && typeof raw === "object" && raw.kind === "run") {
    act("view", {}, { silent: true }).then(() => followLive());
    return undefined;
  }
  // Claude Code chats coming in (H6): the picture is read again, now and then.
  if (raw !== null && typeof raw === "object" && raw.kind === "import") {
    onImportEvent(app);
    return undefined;
  }
  if (raw !== null && typeof raw === "object" && (raw.kind === "memory" || raw.kind === "app_changed")) {
    act("view", {}, { silent: true });
    return undefined;
  }
  const outcome = applyEvent(state.requests, raw);
  if (outcome.resync) resync(outcome.requestId);
  // An end is read from the record: the picture of the workspace is asked
  // for again, and shows what was kept.
  if (outcome.ended) {
    followLive();
    act("view", {}, { silent: true });
  } else if (outcome.changed) followLive();
}

async function stopRequest(requestId) {
  const entry = state.requests.get(requestId);
  if (entry) entry.stopAsked = true;
  followLive();
  const reply = await act("stopRequest", { requestId }, { silent: true });
  if (!reply.ok && reply.code !== "already_ended") toast(reply.message, true);
}

// A group chat's round, stopped whole.
async function stopAll() {
  const conversation = state.view.current?.conversation;
  if (!conversation) return;
  for (const entry of liveOf(state.requests, conversation.id)) if (!entry.ended) entry.stopAsked = true;
  followLive();
  const reply = await act("stopAll", { conversationId: conversation.id }, { silent: true });
  if (!reply.ok) toast(reply.message, true);
}

// Who the next group message is for: everyone (null), or one more or one
// fewer of the AIs in the chat.
function chooseTo(id) {
  const chosen = state.toChosen ?? new Set();
  if (id === null) chosen.clear();
  else if (chosen.has(id)) chosen.delete(id);
  else chosen.add(id);
  state.toChosen = chosen;
  renderComposer(app);
}

// Brings an AI of this build into the open group chat: its connection is
// found or described, checked by its adapter, and seated. What a failed
// check says is kept beside it.
async function joinTeam(adapterId) {
  const conversation = state.view.current?.conversation;
  if (!conversation || state.joining) return;
  state.joining = adapterId;
  state.joinErrors = { ...(state.joinErrors ?? {}), [adapterId]: undefined };
  render();
  const reply = await act("joinTeam", { adapterId, conversationId: conversation.id }, { silent: true });
  state.joining = null;
  if (!reply.ok) state.joinErrors = { ...state.joinErrors, [adapterId]: reply.message };
  render();
}

async function leaveTeam(participantId) {
  const conversation = state.view.current?.conversation;
  if (!conversation) return;
  await act("leaveTeam", { conversationId: conversation.id, participantId });
}

// The drawer "What it was given": read from the record of the request.
async function showGiven(requestId) {
  const reply = await act("givenTo", { requestId });
  if (!reply.ok) return;
  const given = reply.result;
  const name = given.name ?? "The AI";
  $("#givenTitle").textContent = `What ${name} was given`;
  $("#givenNote").textContent = given.notGiven.length > 0 ? `Not given: the answers of ${listed(given.notGiven)} to the same message. They were asked at the same time.` : "Exactly what this app handed over, in order.";
  const cut = (text, n) => (text.length > n ? `${text.slice(0, n - 1)}\u{2026}` : text);
  replace(
    $("#givenList"),
    // What came from memory and the recap first, as they went in (H3).
    given.notes?.length > 0 && h("li", {}, h("span", { class: "from-memory", text: "From memory" }), h("span", { text: `${given.notes.length} note${given.notes.length === 1 ? "" : "s"}: ${given.notes.map((note) => cut(note.body, 90)).join(", ")}` })),
    given.recap && h("li", {}, h("small", { text: "Recap" }), h("span", {}, `The ${given.recap.messages} earlier messages, in short, written from this app\u{2019}s own record. `, h("button", { type: "button", class: "text-btn given-link", onclick: () => { $("#givenFull").closest("details").open = true; } }, "Read it"))),
    given.carried.map((entry) =>
      entry.role === "skill"
        ? // A skill it was given, as its own part (H6).
          h("li", { class: "skill" }, h("span", { class: "from-skill", text: "Your skill" }), h("span", {}, h("b", { text: entry.from.replace(/^Your skill \u{b7} /u, "") }), " ", cut(entry.text, 280)))
        : h("li", {}, h("b", { text: entry.from }), h("span", { text: cut(entry.text, 280) })),
    ),
  );
  const left = Object.entries(given.omitted ?? {}).map(([why, count]) => `${count} ${OMITTED[why] ?? why}`);
  const facts = [
    given.standInFor && ["Standing in for", given.standInFor],
    ["Instructions", given.instructionsChars > 0 ? `${given.instructionsChars} characters of the project\u{2019}s instructions` : "None"],
    ["Files", (given.files ?? []).length > 0 ? given.files.map((file) => file.name).join(", ") : given.filesNotSent > 0 ? `None given (${given.filesNotSent} attached, not taken by this AI)` : "None"],
    ["Left out", left.length > 0 ? left.join("; ") : "Nothing"],
    ["Ran on", given.onKey ? "Your API key" : given.plan ? `Your ${given.plan} plan` : "Not reported"],
    ["Model", [given.ranModel ?? given.model, given.effort].filter(Boolean).join(", ")],
    given.cost && ["Cost", `${given.cost.about ? "About " : ""}$${given.cost.usd.toFixed(given.cost.usd < 0.01 ? 4 : 2)}`],
    ["Tokens", typeof given.tokens === "number" ? String(Math.round(given.tokens)) : "Not reported"],
  ];
  replace($("#givenFacts"), facts.filter(Boolean).map(([term, value]) => [h("dt", { text: term }), h("dd", { text: value })]));
  const lines = [];
  if (given.instructions) lines.push(`[Instructions]\n${given.instructions}`);
  if (given.notes?.length > 0) lines.push(`[Notes, as they read now]\n${given.notes.map((note) => `- ${note.body}`).join("\n")}`);
  if (given.recap) lines.push(`[Recap]\n${given.recap.text}`);
  for (const entry of given.carried) lines.push(`[${entry.from}]\n${entry.text}`);
  $("#givenFull").textContent = lines.join("\n\n");
  $("#givenDialog").showModal();
}
const OMITTED = { not_sent: "saved here and never sent", other_context: "exchanged on another connection", incomplete: "not complete", sample: "sample", simulated: "made up by a simulated adapter", not_a_turn: "not a turn" };

async function sendAgain(requestId) {
  const from = scopeKey();
  const reply = await act("sendAgain", { requestId });
  if (reply.ok && scopeKey() === from) scrollToEnd();
}

// One press: the AI that stands in answers the message whose own AI ran out
// mid-answer. Never done by itself (D183).
async function askStandIn(requestId) {
  const from = scopeKey();
  const reply = await act("askStandIn", { requestId });
  if (reply.ok && scopeKey() === from) scrollToEnd();
}

// Sets the open direct chat up to talk with an AI of this build. The main
// process finds or describes its connection, has its adapter check it, and
// puts it behind the chat's assistant; what it says is shown as it is.
async function chatWith(adapterId) {
  const conversation = state.view.current?.conversation;
  if (!conversation || state.connecting) return false;
  state.connecting = true;
  renderComposer(app);
  const reply = await act("chatWith", { adapterId, conversationId: conversation.id });
  state.connecting = false;
  renderComposer(app);
  if (reply.ok) toast(`This chat now talks with ${state.view.app.chats.find((chat) => chat.id === adapterId)?.label ?? "the AI"} (${reply.result.model}).`);
  return reply.ok;
}

async function send() {
  const conversation = state.view.current?.conversation;
  // One message of a chat at a time; another chat is not held back by it. The
  // box is this chat's once it has been drawn with it.
  if (!conversation || state.handing.has(conversation.id) || state.draftFor !== conversation.id) return;
  const input = $("#messageInput");
  const body = input.value;
  if (body.trim() === "" && state.view.current.draft.assets.length === 0) return;
  // Where an adapter can be given the message, it is, with its files (H6);
  // otherwise it is saved here as it always was.
  const handOver = state.view.current.send?.available === true && (body.trim() !== "" || state.view.current.draft.assets.length > 0);
  // A message to one AI by name is not everyone's when that AI cannot take it.
  const members = state.view.current.send?.members;
  const held = handOver && (conversation.mode === "group" || isLeadChat(app)) ? heldFor(members, (state.view.app.chats ?? []).map((chat) => chat.label), body) : null;
  if (held) return toast(held, true);
  // While an answer is coming (or the team works), the message waits in
  // line and goes when it is complete (H6), files and all.
  const running = liveOf(state.requests, conversation.id).some((entry) => !entry.ended);
  const runOpen = isLeadChat(app) && openRun(app) !== null;
  const waits = handOver && Boolean(state.view.current.openRequest || running || runOpen || (state.view.current.queued ?? []).length > 0);
  // In a group chat the chips or "@name" say who it is for; in a team lead's chat only "@name" does,
  // and then that one AI is asked directly instead of a run starting (H4).
  const to = handOver && conversation.mode === "group" ? addressees(members, state.toChosen, body) : handOver && isLeadChat(app) ? addressees(members, null, body) : null;
  // The lead reads what you write while its team works, at once (D353).
  const action = !handOver ? "addMessage" : !waits ? "sendMessage" : runOpen && to === null && (state.view.current.queued ?? []).length === 0 ? "tellLead" : "queueMessage";
  // The skills chosen for this message go with it, and only with it (H6).
  const skills = handOver ? chosenSkillIds(app) : [];
  // Handing a message over may first wait for the AI's own program to say it
  // is ready. Meanwhile nothing else is sent here, and what is typed is kept.
  const handed = { box: body, told: action === "sendMessage" };
  state.handing.set(conversation.id, handed);
  renderComposer(app);
  // Kept as the draft first: a message that is refused, or an app that is
  // closed meanwhile, loses no words. What goes takes its draft with it.
  state.draftDirty = true;
  let reply;
  try {
    await flushDraft();
    reply = await act(action, { conversationId: conversation.id, body, ...(to ? { to } : {}), ...(skills.length ? { skills } : {}) });
  } finally {
    state.handing.delete(conversation.id);
  }
  // The person may have gone to another chat while it went: nothing there is
  // changed, and they are not brought back.
  const boxIsHere = state.draftFor === conversation.id;
  if (!reply.ok) {
    if (boxIsHere) renderComposer(app);
    return;
  }
  // Only what was sent leaves the box: anything typed while it went stays,
  // and is this chat's draft again.
  const typed = boxIsHere ? input.value : handed.box;
  const rest = typed.startsWith(body) ? typed.slice(body.length).replace(/^\s+/, "") : typed;
  if (boxIsHere) {
    if (input.value !== rest) input.value = rest;
    clearTimeout(draftTimer);
    state.draftDirty = false;
  }
  await keepDraft(conversation.id, rest);
  if (!boxIsHere || state.view.current?.conversation?.id !== conversation.id) return;
  renderComposer(app);
  if (skills.length) {
    clearChosenSkills(app);
    renderSkillChips(app);
  }
  if (!chatShown(app)) return;
  scrollToEnd();
  // A team that starts to work shows its plan, where there is room for both.
  if (action === "sendMessage" && isLeadChat(app) && to === null && state.tabShown === "conversation" && roomBeside()) await showTab("plan");
}

// Whether a page beside the chat leaves the chat on screen.
const roomBeside = () => !matchMedia("(max-width: 860px)").matches;

// A chat the person opens is shown by itself; a team's, with its plan beside
// it where there is room. With `at: "ask"`, what waits there is brought in
// sight; with a message's id, where the AIs stand after it.
async function openChat(id, { at = null } = {}) {
  const reply = await act("openConversation", { id });
  if (!reply.ok) return;
  await showTab(isLeadChat(app) && (state.view.current?.runs ?? []).length > 0 && roomBeside() ? "plan" : "conversation");
  if (at === "ask") whenFree(() => $$("#messages .ask-card:not(.decided), #messages .closed-card").at(-1)?.scrollIntoView({ block: "center" }));
  else if (at) whenFree(() => ($(`#messages .stand[data-talk="${at}"] .tr.open`) ?? $(`#messages .stand[data-talk="${at}"]`))?.scrollIntoView({ block: "center" }));
}

// A new chat from the box on Home: made, given the words, set to the AI
// chosen, and only then sent. `then` is done in it instead of sending. All of
// it is this chat's: where the AI cannot take it, or the person went to
// another chat or changed the words meanwhile, the words wait in its box.
async function startChat({ projectId, mode, adapterId = null, body, then = null, took = () => {} }) {
  const reply = await act("createConversation", { projectId, mode });
  if (!reply.ok) return false;
  const { id } = reply.result;
  const here = () => state.view.current?.conversation?.id === id && state.draftFor === id;
  await new Promise((drawn) => whenFree(drawn));
  if (!here()) {
    await keepDraft(id, body);
    took();
    if (body.trim() !== "") toast("Your message waits in the new chat. It was not sent.");
    return true;
  }
  const input = $("#messageInput");
  input.value = body;
  input.dispatchEvent(new Event("input", { bubbles: true }));
  took();
  if (state.view.settings.tab !== "conversation") await showTab("conversation");
  input.focus();
  const seat = (state.view.current?.rosters?.direct ?? []).find((one) => one.connectionId);
  const now = (state.view.ais ?? []).find((ai) => ai.connectionId === seat?.connectionId)?.adapterId ?? null;
  // Why it cannot answer is said by the check itself.
  if (mode === "direct" && adapterId && now !== adapterId && !(await chatWith(adapterId))) return true;
  if (!here()) {
    if (body.trim() !== "") toast("Your message waits in the new chat. It was not sent.");
    return true;
  }
  if (input.value !== body) return true;
  if (then === "attach") $("#attach").click();
  else if (then === "speak") toggleListening();
  else await send();
  return true;
}

// ---- places --------------------------------------------------------------------------------
async function goTo(place) {
  await flushDraft();
  leavePages();
  state.page = place;
  render();
  $("#whole").scrollTop = 0;
  if (place === "files") await act("view", {}, { silent: true });
}
async function openProject(id) {
  await act("selectProject", { id });
}
async function openProjectPage(id) {
  if (state.view.settings.selectedProjectId !== id) await act("selectProject", { id });
  await goTo("project");
}
async function newChatIn(projectId) {
  const reply = await act("createConversation", { projectId });
  if (!reply.ok) return;
  // As soon as the chat is drawn, not once its page is put away: a chat made
  // before the button is let go of is drawn after it, and until then the box
  // takes nothing, so that Enter would press the button again (D366).
  const shown = showTab("conversation");
  whenFree(() => $("#messageInput").focus());
  await shown;
}

const app = {
  api,
  state,
  act,
  render,
  toast,
  menu,
  showTab,
  openChat,
  roomBeside,
  startChat,
  goTo,
  openProject,
  openProjectPage,
  newChatIn,
  headActs,
  covered: () => siteCovered(app),
  scopeKey,
  ownProjectId,
  loadedMessages,
  loadedEvents,
  newProject,
  renameProject,
  renameConversation,
  moveConversation,
  removeSample,
  addFiles,
  loadEarlierMessages,
  loadEarlierEvents,
  stopRequest,
  stopAll,
  sendAgain,
  askStandIn,
  openSettings: (section = null) => openSettings(app, section),
  openLeadSettings: () => openLead(app),
  chatWith,
  chooseTo,
  joinTeam,
  leaveTeam,
  showGiven,
  openFile: (id) => openFile(app, id),
  openContext: (id) => openContext(app, id),
  openConnections: () => openConnections(app),
  openCoding: (options) => openCoding(app, options),
};

// ---- the controls that are always on the page -----------------------------------------------
function wire() {
  $("#newChat").addEventListener("click", () => newChatIn(ownProjectId()));
  $("#libraryNav").addEventListener("click", () => {
    // The list's entry is everything the AIs made; the page beside a chat, this project's (D349).
    if (!state.view.current?.sample) showEverything(app);
    goTo("files");
  });
  $("#skillsNav").addEventListener("click", () => {
    leavePages();
    openSkills(app);
  });
  $("#servicesNav").addEventListener("click", () => {
    leavePages();
    openServices(app);
  });
  $("#sitesNav").addEventListener("click", (event) => menu(event.currentTarget, (state.view.current?.sites ?? []).map((site) => ({ label: site.name, icon: "globe", on: state.site?.id === site.id, note: site.use ? "in use" : "", run: () => {
    leavePages();
    openSite(app, site);
  } }))));
  wireFrame(app);
  $("#projectAdd").addEventListener("click", (event) => menu(event.currentTarget, projectAddItems(app)));
  $("#sampleRemove").addEventListener("click", () => removeSample());
  $("#theme").addEventListener("click", () => act("setSetting", { key: "theme", value: themeNow() === "dark" ? "light" : "dark" }));
  $("#teamBtn").addEventListener("click", () => openTeam(app));

  $("#mode").addEventListener("change", async (event) => {
    const conversation = state.view.current?.conversation;
    if (!conversation) return;
    const label = event.target.selectedOptions[0].textContent;
    const reply = await act("setMode", { id: conversation.id, mode: event.target.value });
    if (reply.ok && reply.result?.ok === false) toast(reply.result.message, true);
    else if (reply.ok) toast(`${label} selected.`);
    event.target.value = state.view.current?.conversation?.kind ?? "direct";
  });

  for (const button of $$("#views [data-tab]")) button.addEventListener("click", () => showTab(button.dataset.tab, { toggle: true }));
  $("#tab-app").addEventListener("click", () => {
    const running = state.view.current?.runningApp;
    if (state.site?.app) showTab("conversation");
    else if (running) openSite(app, { app: true, runId: running.runId });
  });
  $("#views").addEventListener("keydown", (event) => {
    const tabs = $$("#views .tab");
    const at = tabs.indexOf(document.activeElement);
    if (at < 0 || (event.key !== "ArrowRight" && event.key !== "ArrowLeft")) return;
    event.preventDefault();
    const step = event.key === "ArrowRight" ? 1 : tabs.length - 1;
    let to = (at + step) % tabs.length;
    while (tabs[to].hidden) to = (to + step) % tabs.length;
    tabs[to].focus();
  });

  const input = $("#messageInput");
  $("#send").addEventListener("click", send);
  // Enter sends, or Ctrl+Enter, as chosen in Settings; the other makes a new line.
  input.addEventListener("keydown", (event) => {
    if (event.key !== "Enter" || event.shiftKey || event.isComposing) return;
    const ctrl = event.ctrlKey || event.metaKey;
    if ((state.view.settings.sendWith ?? "enter") === "ctrl_enter" && !ctrl) return;
    event.preventDefault();
    send();
  });
  // A copied picture pasted into the box goes with the message (H6). The page
  // only sees that a picture is there; the app reads it from the clipboard.
  input.addEventListener("paste", (event) => {
    const conversation = state.view.current?.conversation;
    const picture = [...(event.clipboardData?.items ?? [])].some((item) => item.kind === "file" && item.type.startsWith("image/"));
    if (!conversation || !picture) return;
    event.preventDefault();
    act("pastePicture", { conversationId: conversation.id }).then((reply) => {
      const result = reply.result ?? {};
      if (!reply.ok) return;
      if (result.empty) toast("The clipboard holds no picture this app can paste.", true);
      else if (result.rejected?.length) toast(result.rejected.map((entry) => entry.message).join(" "), true);
    });
  });
  // Ways around the app, never a decision (no key says yes, answers or stops).
  document.addEventListener("keydown", (event) => {
    if (!(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey) return;
    if (document.querySelector("dialog[open]") && event.key !== ",") return;
    if (event.key === "n" || event.key === "N") {
      event.preventDefault();
      $("#newChat").click();
    } else if (event.key === "k" || event.key === "K") {
      event.preventDefault();
      openFind(app);
    } else if (event.key === ",") {
      event.preventDefault();
      if (placeOf(app) !== "settings") openSettings(app);
    }
  });
  matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => {
    document.documentElement.dataset.theme = themeNow();
  });
  input.addEventListener("input", () => {
    state.draftDirty = true;
    clearTimeout(draftTimer);
    draftTimer = setTimeout(flushDraft, 500);
  });
  $("#attach").addEventListener("click", (event) => {
    const items = composerAddItems(app);
    if (items.length === 1) items[0].run();
    else menu(event.currentTarget, items);
  });
  initComposerSkills(app);

  $("#play").addEventListener("click", () => replayControls.play(app));
  $("#pause").addEventListener("click", () => replayControls.pause(app));
  $("#stop").addEventListener("click", () => replayControls.stop(app));

  matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => state.view && render());
  window.addEventListener("pagehide", () => {
    flushDraft();
  });
  // Coming back to the window, the files on screen are looked at again.
  window.addEventListener("focus", () => {
    if (state.view && !document.querySelector("dialog[open]")) act("view", {}, { silent: true });
  });
}

async function start() {
  initDialogs();
  initSites(app);
  initFind(app);
  // The times on whatever is running move on once a second (display only).
  setInterval(() => {
    tickLive(app);
    tickRuns();
  }, 1000);
  initTeam(app);
  initConnections(app);
  initCoding(app);
  initSettings(app);
  initFolder(app);
  initVoice(app);
  initToolGrid(app);
  initClaudeCodeSettings(app);
  initLead(app);
  initUpgrade(app);
  initOwnSetup(app);
  wire();
  // Listening only: the page is told what happens to a request and can say
  // nothing back on that channel.
  window.workspaceStream?.subscribe(onRequestEvent);
  const reply = await api.view({});
  if (!reply?.ok) {
    $("#headline").textContent = "The workspace could not be read.";
    toast(reply?.message ?? "The workspace could not be read.", true);
    return;
  }
  setView(reply.view);
  watchTeamMap();
  document.body.dataset.ready = "true";
  // The first time the app starts with this: the Claude Code chats it found.
  offerClaudeCode(app);
}
start();
