// The window around the chats (H8, D371, D372; design/h8-screens): which place
// is shown, the one top row, the AIs' names with what is left of their plans,
// and the page beside the chat.
//
// One place at a time fills the window: Home, a chat, a project, or one of
// the pages at the foot of the list. Beside a chat one page can be open; the
// list on the left folds to its icons while it is, so the chat keeps its room.

import { $, $$, h, icon, pageZoom, replace } from "./dom.js";
import { backWords, clock, limitWords, whenWords } from "./logic.js";
import { findAi } from "./limits.js";
import { hasAccounts, openProjectAccount } from "./accounts.js";
import { openPayment } from "./payment.js";
import { isLeadChat, openRun } from "./runs.js";
import { isBrainstorm } from "./brainstorm.js";
import { hasPlan } from "./plan.js";
import { openTeam } from "./dialogs.js";

export const KIND_ICON = { direct: "chat", group: "i-group", brainstorm: "i-brain", orchestra: "i-lead" };
const PAGE_TITLE = { plan: "Plan", brief: "Brief", files: "Files", app: "App", memory: "Memory", activity: "Activity" };
const NARROW = "(max-width: 860px)";

// A square in the AI's colour. Its name is always written beside it.
export const square = (ai) => h("i", { class: `sq${ai ? ` ai-${ai}` : ""}`, "aria-hidden": "true" });

// ---- where the person is ---------------------------------------------------------------
export function placeOf(app) {
  const { state } = app;
  if (state.site && !state.site.app) return "site";
  if (state.page) return state.page;
  if (state.view?.current?.conversation) return "chat";
  return state.view?.current?.project ? "project" : "home";
}
export const chatShown = (app) => placeOf(app) === "chat";
export const filesShown = (app) => placeOf(app) === "files" || (chatShown(app) && app.state.tabShown === "files");

const WHOLE = { home: "homePage", project: "projectPage", files: "filesPage", skills: "skillsPage", services: "servicesPage", site: "sitePanel", settings: "settingsPage" };

// The page that can be open beside this chat: some kinds of chat have no
// plan, and a chat that can have no brief has no page for one.
export function pagesOf(app) {
  const current = app.state.view?.current;
  if (!current?.conversation) return [];
  const pages = [];
  // A chat that had a team and is another kind now still has its plan.
  if (current.conversation.mode === "orchestra" || (current.runs ?? []).some((run) => run.endReason !== "answered_directly")) pages.push("plan");
  if (hasPlan(app.state.view) || isBrainstorm(app) || current.brief) pages.push("brief");
  pages.push("files");
  if (current.runningApp) pages.push("app");
  return [...pages, "memory", "activity"];
}

export function applyBeside(app, wanted) {
  const pages = pagesOf(app);
  const tab = app.state.site?.app ? "app" : pages.includes(wanted) ? wanted : "conversation";
  app.state.tabShown = tab;
  const open = chatShown(app) && tab !== "conversation";
  for (const button of $$("#views .tab")) {
    const page = button.dataset.tab ?? "app";
    const on = page === tab;
    button.hidden = !pages.includes(page);
    button.setAttribute("aria-selected", String(on));
  }
  const first = $$("#views .tab").find((button) => !button.hidden);
  for (const button of $$("#views .tab")) button.tabIndex = button.getAttribute("aria-selected") === "true" || (tab === "conversation" && button === first) ? 0 : -1;
  $("#inspector").hidden = !open;
  for (const panel of $$("#pageBody > section")) panel.hidden = panel.id !== tab;
  $("#pageTitle").textContent = PAGE_TITLE[tab] ?? "";
  $("#stage").className = `stage${open ? ` with-page page-${tab}` : ""}`;
  return tab;
}

// The list on the left: folded by the person, or by itself while a page is
// open beside the chat (Settings, General). A window with no room for the
// whole list always has it folded, and shows it over the chat when asked; the
// smallest has it behind its button, whole.
const MIDDLE = "(min-width: 861px) and (max-width: 1050px)";
const middle = () => matchMedia(MIDDLE).matches;
function folded(app) {
  const { settings } = app.state.view;
  if (matchMedia(NARROW).matches) return false;
  if (middle()) return !listOpen();
  return settings.listFolded === true || (settings.foldList !== false && !$("#inspector").hidden);
}

export function renderFrame(app) {
  const { view } = app.state;
  const place = placeOf(app);
  const current = view.current;
  const chat = place === "chat" ? current.conversation : null;
  const shell = $(".shell");
  shell.dataset.place = place;
  shell.dataset.kind = chat?.kind ?? chat?.mode ?? "";
  $("#stage").hidden = place !== "chat";
  $("#whole").hidden = place === "chat";
  for (const [name, id] of Object.entries(WHOLE)) $(`#${id}`).hidden = name !== place;
  shell.classList.toggle("page-open", !$("#inspector").hidden && place === "chat");
  const slim = folded(app);
  shell.classList.toggle("folded", slim);
  $("#foldBtn").setAttribute("aria-label", slim ? "Unfold the list" : "Fold the list");
  $("#foldBtn").title = slim ? "Unfold the list" : "Fold the list";

  // The top row. Home has a heading of its own, and no row but in the smallest
  // window, where the button of the list is in it.
  $(".topbar").hidden = place === "home" && !matchMedia(NARROW).matches;
  $("#modeLabel").hidden = !chat;
  $("#people").hidden = !chat;
  $("#views").hidden = !chat;
  $("#sideBtn").hidden = !chat;
  $("#headEnd").hidden = Boolean(chat);
  $("#headNote").hidden = true;
  $("#headIcon").hidden = true;
  if (place !== app.state.headFor) {
    replace($("#headEnd"));
    app.state.headFor = place;
  }
  const mode = $("#mode");
  mode.disabled = !chat;
  mode.value = chat?.kind ?? chat?.mode ?? "direct";
  replace($("#modeIcon"), icon(KIND_ICON[mode.value] ?? "chat"));
  $("#modeLabel").title = "What kind of chat this is";
  if (chat) {
    // With a topic, it is the heading, and the chat's own title is beside it.
    $("#headline").textContent = chat.topic || chat.title;
    $("#headline").title = chat.topic ? chat.title : "";
    renderPeople(app);
  } else if (place === "project") $("#headline").textContent = current.project.name;
  else if (place === "files") $("#headline").textContent = "Files";
  else if (place === "settings") $("#headline").textContent = "Settings";
  if (!chat) closeCard();
  else redrawCard(app);
}

// What a page of its own puts at the right of the top row.
export function headActs(...nodes) {
  replace($("#headEnd"), nodes);
}

// ---- who is in the chat -----------------------------------------------------------------
const nameOf = (app, seat) => (seat.connectionId ? findAi(app, seat.connectionId)?.label : null) ?? seat.aiName ?? seat.roleLabel;

function seatsOf(app) {
  const current = app.state.view.current;
  const mode = current.conversation.mode;
  if (isLeadChat(app) && current.team) return current.team;
  const roster = current.rosters[mode] ?? [];
  return roster.some((seat) => seat.ai) ? roster.filter((seat) => seat.ai) : roster;
}

// The plan bar under a name: the window that ends first. Nothing is drawn as
// full that nobody reported.
export function planBar(limits, ai) {
  const tight = limits?.tightest ? limits.windows.find((window) => window.id === limits.tightest.id) : null;
  const words = limitWords(tight ?? null);
  const fill = h("i");
  fill.style.width = `${words.percent ?? 0}%`;
  return h("span", { class: `plan-bar${ai ? ` ai-${ai}` : ""}${words.kind ? ` ${words.kind}` : ""}`, "aria-hidden": "true" }, words.percent === null ? null : fill);
}
function leftWords(limits) {
  const tight = limits?.tightest ? limits.windows.find((window) => window.id === limits.tightest.id) : null;
  const words = limitWords(tight ?? null);
  return words.kind === "none" ? "not reported yet" : `${words.label}: ${words.left}${words.when ? `, ${words.when}` : ""}`;
}

// Where an AI stands now: writing, ready, back at a time, or what is missing.
export function standing(app, seat) {
  const current = app.state.view.current;
  const mode = isLeadChat(app) ? "group" : current.conversation.mode;
  const open = current.openRequests ?? [];
  const running = open.find((request) => request.participantId === seat.id) ?? (mode === "direct" ? open[0] : null);
  const entry = running ? app.state.requests.get(running.id) : null;
  const member = mode === "group" ? (current.send?.members ?? []).find((one) => one.id === seat.id) : { canRun: current.send?.available === true, why: current.send?.reason ?? null };
  const ai = seat.connectionId ? findAi(app, seat.connectionId) : null;
  const back = backWords(member?.backAt ?? ai?.limits?.backAt ?? null);
  if (entry && !entry.ended) return { words: entry.phase === "receiving" ? "Writing" : entry.phase === "acknowledged" ? "Thinking" : "Asked", kind: "busy", why: "" };
  if (back) return { words: back, kind: "waiting", why: "" };
  if (member?.canRun) return { words: "Ready", kind: "ready", why: "" };
  return { words: "Not ready", kind: "waiting", why: member?.why ?? seat.why ?? "" };
}

let peopleKey = null;
function renderPeople(app) {
  const box = $("#people");
  const current = app.state.view.current;
  const seats = seatsOf(app);
  const lead = isLeadChat(app);
  const key = JSON.stringify([current.conversation.id, current.conversation.kind, lead, seats.map((seat) => [seat.id, nameOf(app, seat), seat.ai, seat.lead])]);
  // A name stays the same button while it is shown: a press on it always lands.
  if (key !== peopleKey || box.childElementCount === 0) {
    peopleKey = key;
    replace(
      box,
      seats.map((seat) =>
        h(
          "button",
          { type: "button", class: `person${seat.ai ? ` ai-${seat.ai}` : ""}`, dataset: { seat: seat.id }, "aria-haspopup": "dialog", onclick: (event) => openCard(app, event.currentTarget, seat.id) },
          h("span", { class: "person-name" }, square(seat.ai), h("span", { class: "person-words", text: nameOf(app, seat) }), seat.lead && h("span", { class: "leads", title: "Leads the team" }, icon("i-lead"), h("span", { class: "sr-only", text: "leads" }))),
          h("span", { class: "person-bar" }),
        ),
      ),
      !current.sample && current.conversation.mode !== "direct" && h("button", { type: "button", class: "icon-btn people-add", "aria-label": "Add an AI, or change the team", title: "Add an AI, or change the team", "aria-haspopup": "menu", onclick: (event) => app.menu(event.currentTarget, addItems(app)) }, icon("plus")),
    );
  }
  renderPeopleStates(app);
}

// Brought up to date in place as answers arrive.
export function renderPeopleStates(app) {
  if (!app.state.view?.current?.conversation) return;
  const seats = seatsOf(app);
  for (const node of $$("#people .person")) {
    const seat = seats.find((one) => one.id === node.dataset.seat);
    if (!seat) continue;
    const ai = seat.connectionId ? findAi(app, seat.connectionId) : null;
    const now = standing(app, seat);
    node.dataset.state = now.kind;
    replace($(".person-bar", node), seat.ai ? planBar(ai?.limits, seat.ai) : null);
    node.title = seat.ai ? `${nameOf(app, seat)}: ${now.words}. Plan: ${leftWords(ai?.limits)}` : `${seat.roleLabel}. ${seat.modelNote}`;
    node.setAttribute("aria-label", node.title);
  }
  redrawCard(app);
}

// The plus after the last name.
function addItems(app) {
  const { view } = app.state;
  const current = view.current;
  const here = new Set(seatsOf(app).map((seat) => nameOf(app, seat)));
  const team = isLeadChat(app);
  const free = team && openRun(app) !== null;
  const add = (view.app.chats ?? [])
    .filter((chat) => !here.has(chat.label))
    .map((chat) => {
      const ai = (view.ais ?? []).find((one) => one.adapterId === chat.id);
      return { label: app.state.joining === chat.id ? `Checking ${chat.label}\u{2026}` : `Add ${chat.label}`, mark: square(ai?.ai ?? chat.label.toLowerCase()), note: ai?.ready ? "ready" : "not ready", disabled: Boolean(app.state.joining) || free, run: () => app.joinTeam(chat.id) };
    });
  const items = [...add];
  if (current.conversation.mode === "group") {
    if (items.length > 0) items.push("-");
    items.push({ label: "Edit the team\u{2026}", icon: "i-edit", run: () => openTeam(app) });
  }
  if (items.length === 0) items.push({ label: "Every AI you have is here", disabled: true, run: () => {} });
  return items;
}

// ---- an AI's name, pressed ---------------------------------------------------------------
let card = null; // { node, anchor, seatId, key }
export function closeCard() {
  if (!card) return;
  const { app } = card;
  card.anchor.setAttribute("aria-expanded", "false");
  card.node.remove();
  card = null;
  app.covered();
}
document.addEventListener("pointerdown", (event) => {
  if (card && !card.node.contains(event.target) && !card.anchor.contains(event.target) && !event.target.closest?.("dialog, .toast")) closeCard();
}, true);
document.addEventListener("keydown", (event) => {
  if (event.key !== "Escape" || !card || document.querySelector("dialog[open]")) return;
  const { anchor } = card;
  closeCard();
  event.preventDefault();
  if (anchor.isConnected) anchor.focus();
});

function openCard(app, anchor, seatId) {
  if (card?.seatId === seatId) {
    closeCard();
    return;
  }
  closeCard();
  card = { app, node: h("div", { class: "ai-card", role: "dialog", "aria-label": "About this AI" }), anchor, seatId, key: null };
  document.body.append(card.node);
  anchor.setAttribute("aria-expanded", "true");
  redrawCard(app);
  place();
  app.covered();
  askLimits(app, seatId);
}
function place() {
  if (!card?.anchor.isConnected) return;
  const zoom = pageZoom();
  const at = card.anchor.getBoundingClientRect();
  const width = card.node.offsetWidth;
  card.node.style.left = `${Math.max(8, Math.min(at.left / zoom, innerWidth / zoom - width - 8))}px`;
  card.node.style.top = `${at.bottom / zoom + 8}px`;
}

// Opening the card reads the plan's limits again, at most every two minutes
// for each AI, and only for one that can be asked without a message.
const asked = new Map();
async function askLimits(app, seatId) {
  const seat = seatsOf(app).find((one) => one.id === seatId);
  const ai = seat?.connectionId ? findAi(app, seat.connectionId) : null;
  if (!ai?.connectionId || !ai.limits?.askable || !ai.ready) return;
  if (Date.now() - (asked.get(ai.connectionId) ?? 0) < 120_000) return;
  asked.set(ai.connectionId, Date.now());
  await app.act("readLimits", { connectionId: ai.connectionId }, { silent: true });
}

const seatToSave = (seat) => ({ id: seat.id, role: seat.role, roleLabel: seat.roleLabel, duty: seat.duty, connectionId: seat.connectionId || null, provider: seat.provider, model: seat.model, effort: seat.effort || null });
// One seat's model or effort, changed where it is; the rest of the team is
// given as it stands.
async function changeSeat(app, seatId, change) {
  const current = app.state.view.current;
  const mode = isLeadChat(app) ? "group" : current.conversation.mode;
  const participants = (current.rosters[mode] ?? []).map((seat) => seatToSave(seat.id === seatId ? { ...seat, ...change } : seat));
  if (card) card.key = null;
  await app.act("saveRoster", { conversationId: current.conversation.id, mode, participants });
}

const fact = (words, value) => h("div", { class: "fact" }, h("span", { text: words }), value);

function redrawCard(app) {
  if (!card) return;
  const current = app.state.view.current;
  const seat = current?.conversation ? seatsOf(app).find((one) => one.id === card.seatId) : null;
  if (!seat || !card.anchor.isConnected) {
    const next = seat ? $(`#people [data-seat="${CSS.escape(card.seatId)}"]`) : null;
    if (!next) {
      closeCard();
      return;
    }
    card.anchor = next;
    next.setAttribute("aria-expanded", "true");
  }
  const ai = seat.connectionId ? findAi(app, seat.connectionId) : null;
  const connection = (app.state.view.connections ?? []).find((one) => one.id === seat.connectionId) ?? null;
  const now = standing(app, seat);
  const lead = isLeadChat(app);
  const policy = app.state.view.settings.leadPolicy;
  const project = app.state.view.projects.find((one) => one.id === current.project?.id) ?? null;
  const key = JSON.stringify([seat, now, ai?.limits ?? null, connection?.models ?? null, current.standIn ?? null, lead && openRun(app) !== null, policy?.pickModels, policy?.keep, project?.accounts ?? null]);
  // A list that is open under the pointer is left alone until it is chosen from.
  if (card.key === key || (card.key !== null && document.activeElement?.localName === "select" && card.node.contains(document.activeElement))) return;
  card.key = key;
  const name = nameOf(app, seat);
  const limits = ai?.limits ?? null;
  replace(
    card.node,
    h("div", { class: "card-head" }, square(seat.ai), h("h2", { text: name }), seat.lead && h("span", { class: "tag", text: "Leads" }), h("span", { class: `state ${now.kind}`, text: now.words })),
    now.why && h("p", { class: "card-why", text: now.why }),
    seat.ai ? aiFacts(app, { seat, ai, connection, lead, project }) : [fact("Model", h("b", { text: seat.modelName || seat.model || "None chosen" })), seat.duty && fact("Does", h("b", { text: seat.duty }))],
    seat.ai && limitsPart(app, ai, limits, name, lead ? policy?.keep : 0),
    cardActs(app, { seat, ai, name, lead, now, limits }),
    current.conversation.mode === "direct" && seat.ai && standInPart(app, name, current),
  );
  place();
}

function aiFacts(app, { seat, connection, lead, project }) {
  const pick = lead && app.state.view.settings.leadPolicy?.pickModels !== false && !seat.lead;
  const models = (connection?.models ?? []).filter((one) => one.verified);
  const listed = models.find((one) => one.model === seat.model) ?? null;
  const efforts = listed?.efforts ?? null;
  const running = lead && openRun(app) !== null;
  const account = project && hasAccounts(app, connection?.adapter ?? undefined) ? (project.accounts ?? []).find((one) => one.connectionId === seat.connectionId) : null;
  const select = (label, options, value, change) => h("select", { "aria-label": label, disabled: running, onchange: (event) => change(event.target.value) }, options.map(([id, words]) => h("option", { value: id, selected: id === value, text: words })));
  return [
    account && fact("Account", h("button", { type: "button", class: "quiet-btn", onclick: () => openProjectAccount(app, project) }, account.name ?? "Mine", icon("i-down", "icon chev"))),
    pick
      ? fact("Model", h("b", { text: "The lead chooses" }))
      : models.length > 0
        ? fact("Model", select("Model", [...(listed || !seat.model ? [] : [[seat.model, seat.modelName || seat.model]]), ...models.map((one) => [one.model, one.name ?? one.model])], seat.model, (model) => {
            const takes = models.find((one) => one.model === model)?.efforts ?? [];
            changeSeat(app, seat.id, { model, effort: takes.includes(seat.effort) ? seat.effort : null });
          }))
        : fact("Model", h("b", { text: seat.modelName || seat.model || "None chosen" })),
    !pick && efforts?.length > 0 && fact("Effort", select("Effort", [["", "Its own"], ...efforts.map((one) => [one, one[0].toUpperCase() + one.slice(1)])], seat.effort ?? "", (effort) => changeSeat(app, seat.id, { effort: effort || null }))),
  ];
}

function limitsPart(app, ai, limits, name, keep) {
  if (!limits) return null;
  const spend = limits.spend;
  if (spend) {
    return [
      h("h3", { text: "On your API key" }),
      fact("Today", h("b", { text: `${spend.about ? "about " : ""}${spend.day} of ${spend.capDay}` })),
      fact("This month", h("b", { text: `${spend.about ? "about " : ""}${spend.month} of ${spend.capMonth}` })),
      h("button", { type: "button", class: "quiet-btn", onclick: () => openPayment(app, ai.adapterId) }, "Change the cap"),
    ];
  }
  const kept = keep > 0 ? `${Math.round(keep * 100)}% of each week is kept for you.` : null;
  return [
    h("h3", { text: "Left on your plan" }),
    limits.windows.length === 0
      ? h("p", { class: "card-note", text: limits.askable ? "Reading it now\u{2026}" : "Not reported yet. It shows after the first answer." })
      : limits.windows.map((window) => {
          const words = limitWords(window);
          const fill = h("i");
          fill.style.width = `${words.percent ?? 0}%`;
          return h("div", { class: "window" }, h("div", {}, h("span", { text: `${words.label}, ${words.percent === null ? "not reported" : `${words.percent}%`}` }), h("small", { text: words.when })), h("span", { class: `plan-bar${ai.ai ? ` ai-${ai.ai}` : ""}${words.kind ? ` ${words.kind}` : ""}` }, fill));
        }),
    h("p", { class: "card-note", text: [limits.readAt ? `As ${limits.source} reported it at ${clock(limits.readAt)}.` : null, kept].filter(Boolean).join(" ") }),
  ];
}

function cardActs(app, { seat, name, lead, now, limits, ai }) {
  const current = app.state.view.current;
  const mode = current.conversation.mode;
  if (current.sample) return null;
  const ready = (app.state.view.ready ?? []).find((one) => one.adapterId === ai?.adapterId) ?? null;
  const acts = [];
  if (now.words === "Not ready" && ready) {
    if (ready.signIn && !ready.ready && !ready.onKey) acts.push(h("button", { type: "button", class: "edge-btn", onclick: () => copyLine(app, ready.signIn) }, "Copy the sign-in line"));
    acts.push(h("button", { type: "button", class: "quiet-btn", onclick: () => (mode === "direct" ? app.chatWith(ready.adapterId) : app.joinTeam(ready.adapterId)) }, "Check again"));
  }
  if (mode === "group" && now.kind !== "waiting" && (current.send?.members ?? []).length > 1) {
    const only = app.state.toChosen?.size === 1 && app.state.toChosen.has(seat.id);
    acts.push(h("button", { type: "button", class: "edge-btn", onclick: () => {
      app.chooseTo(null);
      if (!only) app.chooseTo(seat.id);
      closeCard();
      $("#messageInput").focus();
    } }, only ? "Ask everyone again" : `Ask only ${name}`));
  }
  if (lead && !seat.lead) acts.push(h("button", { type: "button", class: "edge-btn make-lead", disabled: openRun(app) !== null, title: openRun(app) !== null ? "Not while the team works" : "", onclick: () => app.act("setLead", { conversationId: current.conversation.id, participantId: seat.id }) }, "Make lead"));
  if (mode !== "direct") acts.push(h("button", { type: "button", class: "quiet-btn", disabled: lead && openRun(app) !== null, onclick: () => app.leaveTeam(seat.id) }, `Take out of the ${lead ? "team" : "chat"}`));
  return acts.length > 0 ? h("div", { class: "card-acts" }, acts) : null;
}
async function copyLine(app, text) {
  try {
    await navigator.clipboard.writeText(text);
    app.toast("Copied. Paste it into PowerShell, sign in, then press Check again.");
  } catch {
    app.toast("It could not be copied.", true);
  }
}

// In a chat with one AI: who answers when its plan runs out.
function standInPart(app, name, current) {
  const standIn = current.standIn;
  if (!standIn) return null;
  const part = (...children) => h("div", { class: "stand-in" }, h("h3", { text: standIn.onKey ? `When ${name} reaches your cap` : `When ${name} runs out` }), children);
  if (standIn.onKey) return part(h("p", { class: "card-note", text: "Nothing more is sent until the cap starts again, or you raise it. No plan stands in for a key." }), h("button", { type: "button", class: "quiet-btn", onclick: () => openPayment(app) }, "Plans and API keys"));
  const order = standIn.order ?? [];
  if (standIn.apart) return part(h("p", { class: "card-note", text: `This project keeps ${name} on its own account, so nobody stands in: the chat waits. You can change that on the project\u{2019}s page.` }));
  if (order.length === 0) return part(h("p", { class: "card-note", text: `No other AI of yours is ready to stand in for ${name}.` }));
  return part(
    h("ol", {}, order.map((entry) => h("li", {}, h("span", {}, square(entry.name.toLowerCase()), entry.name), h("small", { text: entry.backAt ? `back at ${whenWords(entry.backAt)}` : "ready" })))),
    h("button", { type: "button", class: "switch-row", id: "waitToggle", "aria-pressed": String(standIn.waits), onclick: () => app.act("setChatWait", { conversationId: current.conversation.id, wait: !standIn.waits }) }, h("span", { text: `Wait for ${name} instead` }), h("span", { class: `toggle${standIn.waits ? "" : " off"}` })),
  );
}

// ---- the list over a small window -----------------------------------------------------------
export const listOpen = () => $(".shell").classList.contains("list-open");
export function showList(app, open) {
  $(".shell").classList.toggle("list-open", open);
  $("#drawerShade").hidden = !open;
  app.covered();
  $("#listBtn").setAttribute("aria-expanded", String(open));
  if (app.state.view) renderFrame(app);
}

export function wireFrame(app) {
  $("#homeNav").addEventListener("click", () => app.goTo("home"));
  // Folded by a page that is open: the button closes neither, it unfolds the
  // list from now on, and folds it again when pressed once more.
  $("#foldBtn").addEventListener("click", async () => {
    const { settings } = app.state.view;
    if (matchMedia(NARROW).matches || middle()) showList(app, !listOpen());
    else if (!folded(app)) await app.act("setSetting", { key: "listFolded", value: true });
    else {
      if (settings.listFolded) await app.act("setSetting", { key: "listFolded", value: false });
      if (folded(app)) await app.act("setSetting", { key: "foldList", value: false });
    }
  });
  $("#listBtn").addEventListener("click", () => showList(app, !listOpen()));
  $("#drawerShade").addEventListener("click", () => showList(app, false));
  $("#sidebar").addEventListener("click", (event) => {
    if (listOpen() && event.target.closest("button") && !event.target.closest("[aria-haspopup], #foldBtn, #theme, .fold-project")) showList(app, false);
  });
  document.addEventListener("keydown", (event) => {
    if (event.key !== "Escape" || event.defaultPrevented || !listOpen() || document.querySelector("dialog[open]")) return;
    showList(app, false);
    $(middle() ? "#foldBtn" : "#listBtn").focus();
  });
  // Another size of window: a list that lay over the chat is put away.
  for (const size of [NARROW, MIDDLE]) matchMedia(size).addEventListener("change", () => app.state.view && showList(app, false));
  $("#pageClose").addEventListener("click", () => app.showTab("conversation"));
  // In a small window the pages are one menu.
  $("#sideBtn").addEventListener("click", (event) =>
    app.menu(
      event.currentTarget,
      pagesOf(app).map((page) => ({ label: PAGE_TITLE[page], on: app.state.tabShown === page, run: () => (page === "app" ? $("#tab-app").click() : app.showTab(page)) })),
    ),
  );
  $("#projectsNav").addEventListener("click", (event) => {
    const { view } = app.state;
    app.menu(event.currentTarget, [
      ...view.projects.filter((project) => !project.sample).map((project) => ({ label: project.name, icon: "folder", on: project.id === view.settings.selectedProjectId, run: () => app.openProject(project.id) })),
      ...(view.projects.some((project) => !project.sample) ? ["-"] : []),
      { label: "New project\u{2026}", icon: "plus", run: () => app.newProject() },
    ]);
  });
}
