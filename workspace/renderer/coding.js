// The coding-session dialog: what Codex does in a session's folder, the
// questions it asks, and the person's answers.
//
// The page decides nothing. It shows what the main process says, asks for the
// state again when it is told something happened, and sends a task's text, a
// session's id, or a question's id with a yes or a no.
//
// A yes is a real press of the pointer on a question that has been on screen
// for at least a second. The question's buttons are made once and kept: a
// card is brought up to date where it stands, never made anew under the
// pointer. There is no keyboard shortcut, no default button and no "always".

import { $, h, replace } from "./dom.js";

const KIND_TITLE = {
  command: "Codex asked to run a command with more than its sandbox allows",
  file_change: "Codex asks to change files",
  network: "Codex asked to reach the network",
  permissions: "Codex asked for more access",
  user_input: "A tool asked a question",
  elicitation: "An MCP server asked for something",
  other: "Codex asked for something this version does not answer",
};

// An item's state, in words.
const ITEM_STATUS = { inProgress: "running", completed: "done", failed: "failed", declined: "declined" };
const itemStatus = (status) => ITEM_STATUS[status] ?? status ?? "";

const state = { sessionId: null, connectionId: null, data: null, firstSeen: new Map(), timer: null, busy: false };

// ---- what is shown --------------------------------------------------------------
function subjectNode(kind, subject) {
  const rows = [];
  const pre = (text) => h("pre", { class: "coding-subject", text });
  if (kind === "command" || kind === "network") {
    if (subject.command) rows.push(h("small", { text: "Command" }), pre(subject.command));
    // Where the command starts. Not where it can reach: a command line can name any path.
    if (subject.cwd) rows.push(h("small", { text: "Starts in" }), pre(subject.cwd));
    if (subject.host) rows.push(h("small", { text: "Destination" }), pre(`${subject.protocol ?? "?"}://${subject.host}`));
    if (subject.proposesLastingRule) rows.push(h("small", { text: "Codex also proposed a lasting rule for commands like this one. It is not applied." }));
  } else if (kind === "file_change") {
    for (const change of subject.changes ?? []) {
      rows.push(h("small", { text: `${change.kind} ${change.path}${change.movePath ? ` \u{2192} ${change.movePath}` : ""}` }), change.diff !== null && change.diff !== undefined ? pre(change.diff) : null);
    }
    if (subject.grantRoot) rows.push(h("small", { text: "Lasting leave to write under" }), pre(subject.grantRoot));
  } else {
    for (const [key, value] of Object.entries(subject ?? {})) if (value !== null && value !== undefined && value !== "") rows.push(h("small", { text: key }), pre(String(value)));
  }
  if (subject?.reason) rows.push(h("small", { text: `Codex\u{2019}s reason: ${subject.reason}` }));
  return h("div", { class: "coding-subject-block" }, rows);
}

// One question, as a card. Made once; its words and buttons are brought up to date.
function questionCard(app, approval, visibleMs) {
  const card = h(
    "div",
    { class: "coding-question", dataset: { approval: approval.id, kind: approval.kind } },
    h("b", { text: KIND_TITLE[approval.kind] ?? KIND_TITLE.other }),
    subjectNode(approval.kind, approval.subject),
    h("p", { class: "coding-question-state" }),
    h(
      "div",
      { class: "coding-answer" },
      h("button", { type: "button", class: "primary", dataset: { answer: "accept" }, disabled: true, onclick: (event) => answer(app, approval.id, "accept", event) }, "Allow once"),
      h("button", { type: "button", class: "quiet-btn", dataset: { answer: "decline" }, disabled: true, onclick: (event) => answer(app, approval.id, "decline", event) }, "Decline"),
    ),
  );
  fillCard(card, approval, visibleMs);
  return card;
}

function fillCard(card, approval, visibleMs) {
  const pending = approval.status === "pending" && approval.decidable === true;
  card.dataset.status = approval.status;
  const words =
    approval.status === "pending"
      ? pending
        ? "Waiting for you. A yes is for exactly what is shown, once."
        : "Waiting, and not in this app any more: it cannot be answered here."
      : `${approval.label}.${approval.reason && approval.status === "refused" ? ` ${approval.reason}` : ""}`;
  $(".coding-question-state", card).textContent = words;
  const buttons = $(".coding-answer", card);
  buttons.hidden = !pending;
  if (!pending) return;
  // On screen for a second before a yes is taken.
  if (!state.firstSeen.has(approval.id)) state.firstSeen.set(approval.id, Date.now());
  const shownFor = Date.now() - state.firstSeen.get(approval.id);
  const ready = shownFor >= visibleMs && !state.busy;
  for (const button of buttons.querySelectorAll("button")) button.disabled = !ready;
  if (!ready) setTimeout(() => fillCard(card, approval, visibleMs), Math.max(50, visibleMs - shownFor + 20));
}

async function answer(app, approvalId, decision, event) {
  // A real press of the pointer, and nothing else.
  if (!event.isTrusted || event.detail < 1) return;
  const card = event.currentTarget.closest(".coding-question");
  for (const button of card.querySelectorAll("button")) button.disabled = true;
  const reply = await app.act("answerCodingQuestion", { approvalId, decision }, { silent: true });
  if (!reply.ok) showError(reply.message);
  await refresh(app);
}

function turnNode(app, turn) {
  const node = h(
    "div",
    { class: "coding-turn", dataset: { turn: turn.id } },
    h("div", { class: "coding-turn-head" }, h("b", { text: turn.input }), h("span", { class: "pill" })),
    h("p", { class: "coding-sentence" }),
    h("div", { class: "coding-output" }),
    h("ul", { class: "coding-items" }),
    h("div", { class: "coding-questions" }),
  );
  fillTurn(app, node, turn);
  return node;
}

function fillTurn(app, node, turn) {
  node.dataset.status = turn.status;
  $(".pill", node).textContent = turn.stopping ? "Stopping\u{2026}" : turn.label;
  $(".coding-sentence", node).textContent = turn.open ? "" : turn.sentence;
  const output = $(".coding-output", node);
  const paragraphs = String(turn.output ?? "").split(/\n{2,}/).filter((text) => text.trim() !== "");
  const shown = [...output.children];
  paragraphs.forEach((text, index) => {
    if (!shown[index]) output.append(h("p", { text }));
    else if (shown[index].textContent !== text) shown[index].textContent = text;
  });
  for (const extra of shown.slice(paragraphs.length)) extra.remove();
  replace(
    $(".coding-items", node),
    (turn.items ?? []).map((item) =>
      item.type === "commandExecution"
        ? h("li", { text: `Command, ${itemStatus(item.status)}: ${item.command}${item.exitCode !== null && item.exitCode !== undefined ? ` (exit ${item.exitCode})` : ""}` })
        : item.type === "fileChange"
          ? h("li", { text: `Change, ${itemStatus(item.status)}: ${(item.files ?? []).map((file) => `${file.kind} ${file.path}`).join(", ")}` })
          : h("li", { text: `${item.type}, ${itemStatus(item.status)}` }),
    ),
  );
  // Question cards are kept by id and brought up to date, never made anew.
  const holder = $(".coding-questions", node);
  const visibleMs = state.data?.live?.visibleMs ?? 1_000;
  for (const approval of turn.approvals ?? []) {
    const existing = holder.querySelector(`[data-approval="${approval.id}"]`);
    if (existing) fillCard(existing, approval, visibleMs);
    else {
      holder.append(questionCard(app, approval, visibleMs));
      state.grew = true;
    }
  }
}

function render(app) {
  const data = state.data;
  const session = data?.session ?? null;
  const live = data?.live ?? {};
  const intro = $("#codingIntro");
  if (!session) {
    intro.textContent = "No coding session.";
    replace($("#codingTurns"));
    return;
  }
  const account = live.account?.signedIn ? `Codex is signed in with ChatGPT${live.account.planType ? ` (${live.account.planType})` : ""}. ` : "";
  // What the session runs with, as far as it is known: the settings Codex
  // reported back when it started. Not a claim that MXC was seen to hold.
  const how = live.simulated
    ? "Simulated: a test program on this PC answers, not Codex. It runs no command and reaches nothing. "
    : "Codex sends your tasks, and what it reads to work on them, to OpenAI. It was set to run its commands in Windows\u{2019} MXC sandbox, and said so when it started: they may read and change files only in this folder, read Windows\u{2019} own program folders, and have no network. A command that asks for more is refused by the app. ";
  intro.textContent = `${how}${account}This session\u{2019}s folder: ${session.workspace}.${session.open ? "" : ` Closed (${session.closeReason?.replaceAll("_", " ")}).`}`;
  const list = $("#codingTurns");
  const turns = session.turns ?? [];
  for (const turn of turns) {
    const existing = list.querySelector(`[data-turn="${turn.id}"]`);
    if (existing) fillTurn(app, existing, turn);
    else {
      list.append(turnNode(app, turn));
      state.grew = true;
    }
  }
  // What arrived is brought into view: a new turn, or a new question.
  if (state.grew) {
    state.grew = false;
    list.scrollTop = list.scrollHeight;
  }
  if (turns.length === 0 && !list.querySelector(".empty-note")) list.append(h("p", { class: "empty-note", text: "Nothing has been given to Codex in this session yet." }));
  if (turns.length > 0) list.querySelector(".empty-note")?.remove();
  const open = turns.find((turn) => turn.open) ?? null;
  $("#codingSend").disabled = !session.open || !live.attached || open !== null;
  $("#codingInput").disabled = !session.open;
  $("#codingStop").hidden = open === null;
  $("#codingStop").disabled = open === null || open.stopping === true || open.stopRequested;
  $("#codingResume").hidden = !session.open || live.attached || !session.threadStarted;
  $("#codingClose").hidden = !session.open;
  $("#codingClose").disabled = open !== null;
  $("#codingStatus").textContent = !session.open ? "Closed" : live.attached ? (open ? "Codex is working" : "Ready for a task") : "Codex is not running for this session";
}

function showError(message) {
  $("#codingError").textContent = message ?? "";
}

async function refresh(app) {
  if (!state.sessionId && !state.connectionId) return;
  const reply = await app.act("codingState", state.sessionId ? { sessionId: state.sessionId } : {}, { silent: true });
  if (!reply.ok) return showError(reply.message);
  state.data = reply.result;
  state.sessionId = reply.result.session?.id ?? state.sessionId;
  render(app);
  return undefined;
}

// Told that something happened in a session: the state is asked for again,
// at most every so often.
export function onCodingEvent(app, event) {
  if (!$("#codingDialog")?.open) return;
  if (event?.sessionId && state.sessionId && event.sessionId !== state.sessionId) return;
  if (state.timer !== null) return;
  state.timer = setTimeout(
    () => {
      state.timer = null;
      refresh(app);
    },
    event?.kind === "approval" ? 0 : 120,
  );
}

// Opens the dialog for a connection: its open session, or a new one.
export async function openCoding(app, { connectionId, sessionId = null }) {
  showError("");
  state.connectionId = connectionId;
  state.sessionId = sessionId;
  if (!sessionId) {
    const started = await app.act("startCodingSession", { connectionId }, { silent: true });
    if (!started.ok) {
      app.toast(started.message, true);
      return;
    }
    state.sessionId = started.result.sessionId;
  }
  replace($("#codingTurns"));
  state.firstSeen.clear();
  const dialog = $("#codingDialog");
  if (!dialog.open) dialog.showModal();
  await refresh(app);
}

export function initCoding(app) {
  const dialog = $("#codingDialog");
  for (const close of dialog.querySelectorAll(".close")) close.addEventListener("click", () => dialog.close());
  $("#codingSend").addEventListener("click", async () => {
    const text = $("#codingInput").value;
    if (text.trim() === "") return;
    showError("");
    $("#codingSend").disabled = true;
    const reply = await app.act("sendCodingTurn", { sessionId: state.sessionId, text }, { silent: true });
    if (!reply.ok) showError(reply.message);
    else $("#codingInput").value = "";
    await refresh(app);
  });
  $("#codingStop").addEventListener("click", async () => {
    $("#codingStop").disabled = true;
    const reply = await app.act("interruptCodingTurn", { sessionId: state.sessionId }, { silent: true });
    if (!reply.ok) showError(reply.message);
    await refresh(app);
  });
  $("#codingResume").addEventListener("click", async () => {
    $("#codingResume").disabled = true;
    const reply = await app.act("resumeCodingSession", { sessionId: state.sessionId }, { silent: true });
    $("#codingResume").disabled = false;
    if (!reply.ok) showError(reply.message);
    await refresh(app);
  });
  $("#codingClose").addEventListener("click", async () => {
    const reply = await app.act("closeCodingSession", { sessionId: state.sessionId }, { silent: true });
    if (!reply.ok) showError(reply.message);
    await refresh(app);
  });
}
