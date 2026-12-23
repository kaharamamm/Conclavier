// The middle of the window: the conversation's messages, with the delegated
// work and the files they carry, and the box a message is written in.

import { answersTo, briefChangeActs, briefChangeLines, discussChip, hiddenTurn, isBrainstorm, restoreTyping, roundBefore, roundLive, talkAfter, teamLine, typingNow, worthCard, roundsButton, roundsFolded } from "./brainstorm.js";
import { $, $$, grow, h, icon, replace, sentence } from "./dom.js";
import { canUndo, madeFiles, undoLink } from "./folder.js";
import { backWords, clock, composerNote, contextLinkLabel, dayKey, dayLabel, fileIcon, fileLine, paragraphs, plain, shortEnd, whenWords } from "./logic.js";
import { findAi } from "./limits.js";
import { elapsedWords, listed, liveOf, liveWords, requestOf, sendWords, tokenWords } from "./requests.js";
import { isLeadChat, openRun, replyTag, runNodes, runTail } from "./runs.js";
import { skillChip } from "./skills.js";
import { fromBanner, noticeNode, partsNodes } from "./claudecode.js";
import { markdownNodes } from "./markdown.js";
import { changesNodes, shownText } from "./changes.js";
import { actsWords, workFold } from "./work.js";
import { chatAskCard } from "./chatasks.js";
import { briefCard, restoreBriefEdit } from "./brief.js";
import { square } from "./frame.js";

const toneClass = (tone) => (tone === "lead" ? " lead-avatar" : tone === "orch" ? " orch-avatar" : "");
const isGroup = (app) => app.state.view.current?.conversation?.mode === "group";
// A chat whose requests run side by side: a group chat, or a team lead's run (H4).
// Where a message to a working lead stands (D353), or nothing once it was answered.
function saidWords(message) {
  const { read, open, over } = message.during;
  const name = message.toNames?.[0] ?? "The lead";
  if (read === "now") return "";
  if (over) return read === null ? `The run stopped before ${name} read it.` : "";
  if (open) return `${name} is reading it. The team goes on meanwhile.`;
  return read === null ? `${name} reads it as soon as it is free. The team goes on meanwhile.` : `${name} reads it at its next check.`;
}

const isMany = (app) => isGroup(app) || isLeadChat(app);
// What the lead plans and checks is the run's record, shown in the plan, not as an answer.
const INTERNAL = new Set(["lead_plan", "lead_check"]);
// What the page was told of a request of this conversation that has not ended: who it asks.
const openInfo = (app, requestId) => (app.state.view.current?.openRequests ?? []).find((request) => request.id === requestId) ?? null;

// A file a message carries. A picture that is there is shown; anything else
// is a card that opens the file's own view.
export function fileCard(app, asset) {
  if (asset.preview === "image" && asset.url) {
    return h(
      "button",
      { class: "image-btn", type: "button", "aria-label": `Open ${asset.name}`, onclick: () => app.openFile(asset.id) },
      h("img", { class: "inline-image", src: asset.url, alt: asset.name, loading: "lazy" }),
    );
  }
  return h(
    "button",
    { class: `file-card${asset.statusLabel ? " problem" : ""}`, type: "button", dataset: { asset: asset.id }, onclick: () => app.openFile(asset.id) },
    h("span", { class: "file-icon" }, icon(fileIcon(asset))),
    h("span", {}, h("b", { text: asset.name }), h("small", { text: fileLine(asset) })),
  );
}

function taskCard(task) {
  return h(
    "div",
    { class: "delegate", dataset: { task: task.id } },
    h(
      "div",
      { class: "delegate-head" },
      h("span", { class: `avatar${toneClass(task.tone)}`, "aria-hidden": "true", text: task.avatar }),
      h("div", {}, task.title, h("small", { class: "muted", text: task.subtitle })),
      h("span", { class: "pill", text: task.pill }),
    ),
    h(
      "div",
      { class: "delegate-body" },
      task.brief,
      task.items.map((item) => h("div", { class: "delegate-item" }, h("b", { text: item.label }), h("span", { text: item.text }))),
    ),
  );
}

// How a request for a message ended, where it did not complete: what is
// known, what is not, and the way to ask again. A request that is still
// running is shown below the messages, as it arrives.
// A real AI's ended request says what a person needs in a few words (D178);
// the whole wording stays in Activity and in the note's tooltip. What a
// simulated adapter did is said in full, as before.
const AFTER_RESTART = new Set(["app_stopped", "app_stopped_before_sending", "app_closing", "closed_after_restart"]);
const afterRestart = (request) => AFTER_RESTART.has(request.reason);
function askInstead(app, request) {
  const next = app.state.view.current?.standIn?.next ?? null;
  if (!request.canRetry || !request.atLimit || !next || isGroup(app)) return null;
  return h("button", { type: "button", class: "request-again ask-instead", onclick: () => app.askStandIn(request.id) }, `Ask ${next} instead`);
}
function requestNote(app, request) {
  if (request.name && isGroup(app)) {
    return h(
      "div",
      { class: "note-line", role: "note", dataset: { request: request.id, status: request.status }, title: request.simulated ? null : request.sentence },
      h("b", { text: request.name }),
      h("span", { text: request.simulated ? `${request.label}. ${request.sentence}` : shortEnd(request) }),
      request.canRetry && h("button", { type: "button", class: "request-again", onclick: () => app.sendAgain(request.id) }, "Ask again"),
    );
  }
  return h(
    "div",
    { class: "request-note", role: "note", dataset: { request: request.id, status: request.status }, title: request.simulated ? null : request.sentence },
    request.simulated && h("b", { text: request.label }),
    h("span", { text: request.simulated ? request.sentence : shortEnd(request) }),
    request.canRetry && h("button", { type: "button", class: "request-again", onclick: () => app.sendAgain(request.id) }, request.simulated ? "Send again" : "Ask again"),
    askInstead(app, request),
  );
}

// ---- lines between the messages (H3) ---------------------------------------------------
function eventLine(mark, kind, ...children) {
  return h("div", { class: `event-line${kind ? ` ${kind}` : ""}`, role: "note" }, h("span", { class: "mark", "aria-hidden": "true" }, icon(mark, "")), h("span", {}, children));
}
// What the note-taker kept from the round that followed this message.
function rememberedLine(app, message) {
  const notes = message.noted ?? [];
  if (notes.length === 0) return null;
  const words = notes.slice(0, 2).map((note) => note.body).join(" ");
  return h(
    "div",
    { class: "noted", role: "note" },
    icon("i-note"),
    h("span", {}, h("b", { text: "Remembered" }), ` ${words}`, notes.length > 2 && ` And ${notes.length - 2} more.`),
    h("button", { type: "button", class: "link", onclick: () => Promise.all(notes.map((note) => app.act("forgetNote", { id: note.id, undo: true }, { silent: true }))).then(() => app.act("view", {}, { silent: true })) }, "Undo"),
    h("button", { type: "button", class: "link", onclick: () => app.showTab("memory") }, "Memory"),
  );
}
// Who sat a round out in a team chat because its plan was used up.
function satOutLines(message) {
  return (message.satOut ?? []).map((entry) => eventLine("swap", "switch", h("b", { text: entry.name }), ` sat this one out. ${entry.why}`));
}
// Another AI answered because the chat's own was at its limit.
function switchLine(app, message) {
  const reply = message.reply;
  const back = reply?.standInBackAt ? whenWords(reply.standInBackAt) : null;
  const conversation = app.state.view.current?.conversation;
  const waits = app.state.view.current?.standIn?.waits === true;
  return eventLine(
    "swap",
    "switch",
    h("b", { text: message.standInFor }),
    ` ran out of its plan\u{2019}s limit${back ? `, back at ${back}` : ""}. `,
    h("b", { text: message.authorLabel }),
    " answered instead, with the same chat and memory. ",
    !waits && conversation && h("button", { type: "button", class: "link", onclick: () => app.act("setChatWait", { conversationId: conversation.id, wait: true }) }, `Wait for ${message.standInFor} next time`),
  );
}
// After Conclavier closed while an AI was answering: one line, and one press to ask again.
function restartBanner(app, messages) {
  const last = [...messages].reverse().find((message) => message.authorKind === "person");
  if (!last) return null;
  const stopped = [...(last.requests ?? []).filter((request) => !request.runId), ...messages.filter((message) => message.seq > last.seq && message.reply).map((message) => message.reply)].filter((request) => request && !request.simulated && afterRestart(request));
  if (stopped.length === 0) return null;
  const names = [...new Set(stopped.map((request) => request.name ?? app.state.view.current?.send?.target ?? "The AI"))];
  const again = stopped.find((request) => request.canRetry);
  const arrived = stopped.some((request) => (request.receivedChars ?? 0) > 0);
  return h(
    "div",
    { class: "banner", role: "note" },
    icon("undo"),
    h("b", { text: `Conclavier closed while ${listed(names)} ${names.length === 1 ? "was" : "were"} answering.` }),
    h("span", { text: `${arrived ? "What arrived is kept below, marked unfinished. " : ""}Nothing was sent again.` }),
    again && h("button", { type: "button", class: "quiet-btn", onclick: () => app.sendAgain(again.id) }, `Ask ${again.name ?? "again"}${again.name ? " again" : ""}`),
  );
}

const costWords = (cost) => `${cost.about ? "about " : ""}${cost.usd < 0.01 ? "under $0.01" : `$${cost.usd.toFixed(2)}`}`.replace("about under", "under");
// Under a reply: what it ran on, what it used, and the way to see what it was given.
function replyMeta(app, reply, files = null) {
  if (!reply || reply.simulated) return null;
  const on = reply.onKey ? `on your API key${reply.cost ? `, ${costWords(reply.cost)}` : ""}` : reply.plan ? `on your ${reply.plan} plan` : "";
  const parts = [[tokenWords(reply.tokens), on].filter(Boolean).join(" "), reply.account].filter(Boolean).join(", ");
  return h(
    "div",
    { class: "reply-meta" },
    h("button", { type: "button", class: "text-btn given-link", onclick: () => app.showGiven(reply.id) }, "What it was given"),
    parts && h("span", { text: parts }),
    canUndo(files) && undoLink(app, { requestId: files.requestId }),
  );
}

// A request that is running: what has arrived so far, where it stands, and
// the way to stop it. Everything here was told to the page by the main
// process; the page adds nothing of its own. In a group chat there is one
// for each AI asked, side by side in the order they were asked.
function liveNode(app, entry) {
  // A direct chat has one running request at a time, known by these ids.
  const one = !isMany(app);
  const node = h(
    "article",
    { class: "message live", id: one ? "liveRequest" : null, dataset: { request: entry.requestId } },
    h(
      "div",
      { class: "content" },
      h("h2", {}, h("i", { class: "sq", "aria-hidden": "true" }), h("b", { class: "live-author" }), h("span", { class: "live-model" }), answersTo({ turn: openInfo(app, entry.requestId)?.talk }), entry.simulated && h("span", { text: "Simulated, not an AI" }), h("span", { class: "request-phase", role: "status" }), h("button", { type: "button", class: "request-stop edge-btn", id: one ? "requestStop" : null, onclick: () => app.stopRequest(entry.requestId) }, "Stop")),
      h("div", { class: "request-line" }, h("span")),
    ),
  );
  fillLive(app, node, entry);
  return node;
}

// Who a running request is from, as far as the page was told.
function authorOf(app, entry) {
  const current = app.state.view.current;
  const info = openInfo(app, entry.requestId);
  if (info?.name) return { name: entry.simulated ? `${info.name} (simulated)` : info.name, model: info.model ?? "", ai: info.ai, avatar: info.avatar ?? info.name.slice(0, 2) };
  const seat = (current.rosters.direct ?? []).find((candidate) => candidate.role === "assistant");
  const name = entry.simulated ? "Simulated adapter" : isMany(app) ? "An AI of this chat" : ((seat?.connectionId ? findAi(app, seat.connectionId)?.label : null) ?? seat?.roleLabel ?? "Assistant");
  const model = isMany(app) ? "" : (current.send?.model ?? seat?.model ?? "");
  return { name, model, ai: null, avatar: ((model || name).trim()[0] ?? "?").toUpperCase() };
}

// Puts what is known of the request now into the node that shows it, and
// leaves the node, and the Stop button in it, the ones they were. A press is
// the pointer going down and coming up on one and the same button: a button
// that is made anew each time a piece of text arrives is, to a press that
// takes longer than the time between two pieces, never there to be pressed.
function fillLive(app, node, entry) {
  const author = authorOf(app, entry);
  const words = liveWords(entry, { name: author.name });
  const stopping = entry.stopRequested || entry.stopAsked;
  node.dataset.phase = entry.phase;
  node.dataset.ended = String(entry.ended);
  $(".sq", node).className = `sq${author.ai ? ` ai-${author.ai}` : ""}`;
  $(".live-author", node).textContent = author.name;
  $(".live-model", node).textContent = author.model;
  $(".live-model", node).hidden = author.model === "";
  $(".request-phase", node).textContent = words.short ?? words.label;
  const line = $(".request-line", node);
  // The text as it grows, formatted (D225), before the status line. What is
  // there already stays the same nodes, so that it can be selected.
  let body = $(".content > .md", node);
  if (!body) {
    body = h("div", { class: "md" });
    line.before(body);
  }
  if (body.dataset.text !== entry.text) {
    body.dataset.text = entry.text;
    // The block of changes at the end of an answer is the app's to read (H6).
    grow(body, markdownNodes(h, shownText(entry.text)));
  }
  // While the AI waits for the person's answer on a card (D265), the line
  // says so, not that it is thinking.
  const waitingFor = words.busy ? (app.state.view.current?.asks ?? []).find((ask) => ask.state === "open" && ask.requestId === entry.requestId) : null;
  $("span", line).textContent = waitingFor ? `${waitingFor.who} is waiting for your answer on the card, for ${elapsedWords(Date.now() - Date.parse(waitingFor.createdAt))}` : words.busy ? (words.more ?? "") : words.note;
  line.hidden = $("span", line).textContent === "";
  if (waitingFor) $(".request-phase", node).textContent = "Waiting for you";
  const stop = $(".request-stop", node);
  if (!words.busy) {
    // No longer running: there is nothing to stop.
    stop?.remove();
  } else if (stop) {
    stop.disabled = stopping;
    stop.textContent = stopping ? "Stopping\u{2026}" : "Stop";
  }
}

// Once a second while anything runs: the times and the quiet-for lines move
// on, in place. The nodes and their Stop buttons stay the ones they were.
export function tickLive(app) {
  // Anything else that says how long it has been working: "Working, 1 min 05 s".
  for (const node of document.querySelectorAll("[data-since]")) {
    const at = Date.parse(node.dataset.since);
    if (Number.isFinite(at)) node.textContent = `${node.dataset.words ? `${node.dataset.words}, ` : ""}${elapsedWords(Date.now() - at)}`;
  }
  for (const node of document.querySelectorAll(".message.live[data-request]")) {
    const entry = app.state.requests.get(node.dataset.request);
    if (entry && !entry.ended) fillLive(app, node, entry);
  }
}
// ---- several answers to one message -----------------------------------------------------------
// The answers of one round, in columns while there is room for them, one
// under the other, or one at a time with the names above (H8, D371). How they
// are shown is the person's (the chooser beside the message); an answer can
// be widened by itself, and goes back with the same button.
const VIEWS = [
  ["side", "Side by side"],
  ["stack", "One under another"],
  ["one", "One at a time"],
];
const answersAs = (app) => app.state.view.settings.answersAs ?? "side";
function answerSet(app, key, round) {
  return h("div", { class: "answers", dataset: { answers: key, round: String(round) } }, h("div", { class: "who-tabs", role: "group", "aria-label": "Whose answer" }));
}
const answersIn = (box) => [...box.children].filter((node) => node.classList.contains("message"));
// Counts the answers, and brings the names above them up to date.
function tidyAnswers(app, box) {
  const all = answersIn(box);
  const key = `${box.dataset.answers}:${box.dataset.round}`;
  const shown = (app.state.answerShown ??= new Map());
  const names = all.map((node) => $(".by-name, .live-author", node)?.textContent ?? "");
  if (!names.includes(shown.get(key))) shown.set(key, names[0] ?? "");
  box.dataset.n = String(all.length);
  box.dataset.view = (app.state.answerWide ??= new Set()).has(key) ? "wide" : answersAs(app);
  const tabs = $(".who-tabs", box);
  const wanted = names.join("\n");
  if (tabs.dataset.names !== wanted) {
    tabs.dataset.names = wanted;
    replace(
      tabs,
      all.map((node, index) =>
        h("button", { type: "button", onclick: () => {
          shown.set(key, names[index]);
          tidyAnswers(app, box);
        } }, h("i", { class: $(".sq", node)?.className ?? "sq", "aria-hidden": "true" }), names[index]),
      ),
    );
  }
  all.forEach((node, index) => {
    const on = names[index] === shown.get(key);
    node.classList.toggle("shown", on);
    tabs.children[index]?.setAttribute("aria-pressed", String(on));
    const wide = $(".widen", node);
    if (wide) wide.title = box.dataset.view === "wide" ? "Show them all again" : "Show this answer alone";
  });
}
function widen(app, button) {
  const box = button.closest(".answers");
  const key = `${box.dataset.answers}:${box.dataset.round}`;
  if (app.state.answerWide.has(key)) app.state.answerWide.delete(key);
  else {
    app.state.answerWide.add(key);
    app.state.answerShown.set(key, $(".by-name", button.closest(".message")).textContent);
  }
  tidyAnswers(app, box);
}
// Beside the person's last message: Stop all while they answer, and how the
// answers are shown once there are several. The buttons stay the ones they are.
function besideAsked(app, list, entries) {
  const mine = $$(".message.user", list).at(-1);
  if (!mine || !isGroup(app)) return;
  const head = $("h2", mine);
  let end = $(".asked-end", head);
  if (!end) {
    end = h(
      "span",
      { class: "asked-end" },
      h("button", { type: "button", class: "stop-all edge-btn", onclick: () => app.stopAll() }, icon("i-stop"), "Stop all"),
      h("button", { type: "button", class: "quiet-btn answers-as", "aria-haspopup": "menu", onclick: (event) => app.menu(event.currentTarget, VIEWS.map(([value, label]) => ({ label, on: answersAs(app) === value, run: () => {
        app.state.answerWide?.clear();
        app.act("setSetting", { key: "answersAs", value });
      } }))) }, h("span", { class: "as-words" }), h("span", { class: "as-one", text: "One at a time" }), icon("i-down", "icon chev")),
    );
    head.append(end);
  }
  // Where columns have no room, one is shown at a time, and the chooser says so.
  end.dataset.view = answersAs(app);
  end.dataset.n = $$(".answers", list).at(-1)?.dataset.n ?? "0";
  const running = entries.filter((entry) => !entry.ended);
  const stop = $(".stop-all", end);
  stop.hidden = running.length < 2;
  stop.disabled = running.every((entry) => entry.stopRequested || entry.stopAsked);
  const several = $$(".answers", list).some((box) => box.dataset.n > 1 && mine.compareDocumentPosition(box) & Node.DOCUMENT_POSITION_FOLLOWING);
  $(".answers-as", end).hidden = running.length > 0 || !several;
  $(".as-words", end).textContent = VIEWS.find(([value]) => value === answersAs(app))?.[1] ?? "";
}

// Draws the running requests again, and nothing else on the page.
export function renderLive(app) {
  const conversation = app.state.view?.current?.conversation ?? null;
  const list = $("#messages");
  const all = conversation ? (isMany(app) ? liveOf(app.state.requests, conversation.id) : [requestOf(app.state.requests, conversation.id)].filter(Boolean)) : [];
  // In a team lead's chat, an answer is shown as it arrives once the page
  // knows it is one to show: a step's, or the lead's report.
  const entries = isLeadChat(app) ? all.filter((entry) => {
    const info = openInfo(app, entry.requestId);
    return info !== null && !INTERNAL.has(info.purpose) && info.judge !== true;
  }) : isBrainstorm(app) ? all.filter((entry) => {
    // A turn the app asked for is shown once the page knows which it is (D358).
    const info = openInfo(app, entry.requestId);
    return info !== null && !hiddenTurn(info, entry);
  }) : all;
  const wanted = new Set(entries.map((entry) => entry.requestId));
  for (const node of $$("article.live")) if (!wanted.has(node.dataset.request)) node.remove();
  if (entries.length === 0) $(".round-line.live-round")?.remove();
  if (!list) return;
  // The first thing to arrive takes the place of the note that says nothing was written.
  if (entries.length > 0) $(".empty-note", list)?.remove();
  for (const entry of entries) {
    const shown = $(`article.live[data-request="${entry.requestId}"]`);
    if (shown) {
      fillLive(app, shown, entry);
      continue;
    }
    const info = openInfo(app, entry.requestId);
    list.append(...roundLive(info, list));
    if (!isGroup(app)) list.append(liveNode(app, entry));
    else {
      // With the other answers of the same round, where there are some.
      const round = String(info?.talk?.round ?? 0);
      const mine = $$(".message.user", list).at(-1);
      let box = $$(".answers", list).at(-1);
      if (!box || (box.dataset.round !== round && round !== "0") || (mine && !(mine.compareDocumentPosition(box) & Node.DOCUMENT_POSITION_FOLLOWING))) {
        box = answerSet(app, mine?.dataset.message ?? "first", round);
        list.append(box);
      }
      box.append(liveNode(app, entry));
    }
  }
  for (const box of $$(".answers", list)) if (answersIn(box).length === 0) box.remove();
  else tidyAnswers(app, box);
  besideAsked(app, list, entries);
}

// One line for what a chat's AI did with its tools, and on a press one line
// for each thing: "Ran 2 commands, read 3 files · in this chat's folder".
const USED_KIND = { web: "web", read: "read", write: "write", command: "command", picture: "picture", site: "site", browse: "browse", program: "program", skill: "skill", note: "note" };
function usedNode(app, message) {
  const used = message.used;
  const lines = Array.isArray(used?.lines) ? used.lines : [];
  if (lines.length === 0) return null;
  const order = [];
  for (const line of lines) {
    const act = USED_KIND[line.kind];
    if (act && !order.includes(act)) order.push(act);
  }
  const refused = lines.filter((line) => line.kind === "refused").length;
  const acts = order.map((act) => ({ act, n: lines.filter((line) => line.kind === act).length }));
  const where = used.counts?.write || used.counts?.command ? ", in this chat\u{2019}s folder" : "";
  const words = acts.length > 0 ? [...actsWords(acts, 0), where, refused > 0 ? h("span", { class: "did-bad", text: `, ${refused} not allowed` }) : ""] : [h("b", { text: `${refused} not allowed` })];
  return workFold(app, {
    key: `used:${message.id}`,
    words,
    count: lines.length + (Number(used.more) || 0),
    items: () => lines.map((line) => ({ bad: line.kind === "refused", nodes: [h("span", { class: "what", title: plain(line.label), text: plain(line.label) || line.kind })] })),
  });
}

// A picture an AI made: shown as a card with its name, its size and Save.
const isMadePicture = (asset) => asset.made === true && asset.preview === "image" && Boolean(asset.url);
function madePictures(app, pictures) {
  if (pictures.length === 0) return null;
  return h(
    "div",
    { class: `made-pics${pictures.length === 1 ? " one" : ""}` },
    pictures.map((picture) => {
      const dims = /(\d+) \u{d7} (\d+)/u.exec(picture.description ?? "");
      const save = (event) => event.isTrusted && app.act("saveMadeFile", { assetId: picture.id }, { silent: true }).then((reply) => reply.ok || reply.code === "cancelled" || app.toast(reply.message));
      return h(
        "div",
        { class: "made-pic", dataset: { asset: picture.id } },
        h("button", { type: "button", class: "made-img", "aria-label": `Open ${picture.name}`, onclick: () => app.openFile(picture.id) }, h("img", { src: picture.url, alt: picture.name, loading: "lazy" })),
        h("div", { class: "foot" }, h("span", { class: "name", title: picture.name, text: `${picture.name}${dims ? `, ${dims[1]} \u{d7} ${dims[2]}` : ""}` }), h("button", { type: "button", class: "link", onclick: save }, "Save\u{2026}")),
      );
    }),
  );
}

// In a brainstorm the brief is a page of its own (D358): the chat says that it is there.
const briefLink = (app, message) => h("p", { class: "brief-link" }, message.brief.kind === "update" ? "The brief is updated. " : "The brief is written. ", h("button", { type: "button", class: "link", onclick: () => app.showTab("brief") }, "Open the brief"));

function messageNode(app, message) {
  // A note of Claude Code's between turns, in a chat that came in (H6).
  if (message.imported?.kind === "note") return [noticeNode(app, message)];
  const mine = message.authorKind === "person";
  const fromClaudeCode = message.imported?.kind === "reply";
  const first = message.tasks[0];
  // Once sent, a message carries no label (D178).
  const tag = mine && message.tag === "SENT" ? null : message.tag;
  const model = [message.modelLabel, message.standInFor && `standing in for ${message.standInFor}`, replyTag(app, message)].filter(Boolean).join(", ");
  const long = mine && ((message.body ?? "").length > 220 || paragraphs(message.body).length > 1);
  const node = h(
    "article",
    { class: `message${mine ? " user" : ""}${long ? " long" : ""}`, dataset: { message: message.id, ...(message.reply?.id ? { reply: message.reply.id } : {}) } },
    h(
      "div",
      { class: "content" },
      h(
        "h2",
        {},
        !mine && square(message.ai),
        h("b", { class: "by-name", text: message.authorLabel }),
        model && h("span", { text: model }),
        !mine && answersTo(message),
        mine && message.from && h("span", { text: `from ${message.from}` }),
        mine && message.run && message.toNames?.length === 1 && h("span", { text: `to ${message.toNames[0]}, your lead` }),
        mine && message.imported?.queued && h("span", { text: "while Claude worked" }),
        mine && isGroup(app) && message.toNames && message.toNames.length < (app.state.view.current.send?.members ?? []).length && h("span", { text: `to ${listed(message.toNames)}` }),
        tag && h("span", { text: plain(sentence(tag)) }),
        // A sample message was not written at any time worth showing.
        !message.sample && h("time", { text: clock(message.createdAt) }),
        // Copy what is shown of the message, as text (H6 polish). Only the
        // words: the lead's change lines are left out, as they are on screen.
        (message.body ?? "").trim() !== "" && h("button", { type: "button", class: "copy-msg", "aria-label": "Copy this message", title: "Copy", onclick: (event) => copyMessage(app, event.currentTarget, mine ? message.body : shownText(message.body)) }, icon("copy")),
        mine && roundsButton(app, message),
        !mine && isGroup(app) && h("button", { type: "button", class: "copy-msg widen", "aria-label": `Show ${message.authorLabel}\u{2019}s answer alone`, onclick: (event) => widen(app, event.currentTarget) }, icon("i-wide")),
      ),
      mine && message.skills?.length > 0 && h("p", { class: "skill-chips-line" }, message.skills.map((skill) => skillChip(skill.name))),
      // What the AI did with its tools for this answer, folded (H6, What the AIs may use).
      !mine && usedNode(app, message),
      // An AI's reply is shown formatted (D225); what the person wrote, as written.
      fromClaudeCode ? partsNodes(app, message.imported.parts ?? [], message.id) : !mine && message.brief ? (isBrainstorm(app) ? briefLink(app, message) : briefCard(app, message)) : mine || message.authorKind === "system" ? paragraphs(message.body).map((text) => h("p", { text })) : h("div", { class: "md" }, markdownNodes(h, shownText(message.body))),
      // What the AI asked the app to change, with Undo, and what asks you (H6).
      !mine && changesNodes(app, message),
      // Written to the lead while its team works, and what its answer changed (D353).
      mine && message.during && saidWords(message) && h("p", { class: "said-note", text: saidWords(message) }),
      !mine && (message.leadSaid?.changed.length > 0 || message.briefChange) && h("ul", { class: "said-changes", "aria-label": "What changed in the plan" }, (message.leadSaid?.changed ?? []).map((text) => h("li", { text })), briefChangeLines(message)),
      !mine && briefChangeActs(app, message),
      !mine && worthCard(app, message),
      !mine && message.leadSaid?.unread && h("p", { class: "said-note", text: "The changes it wrote could not be read. It makes them at its next check." }),
      message.labels.length > 0 && h("div", { class: "agent-list" }, message.labels.map((label) => h("span", { class: "agent-tag" }, h("i"), label))),
      message.tasks.map(taskCard),
      // Pictures the AI made in this chat, as cards with Save (H6, D264).
      !mine && madePictures(app, message.assets.filter(isMadePicture)),
      message.assets.filter((asset) => mine || !isMadePicture(asset)).map((asset) => fileCard(app, asset)),
      // What the answer did to the files in the folder (D349).
      message.files && madeFiles(app, message.files, { undo: message.reply?.complete && !message.reply.simulated ? null : { requestId: message.files.requestId } }),
      (message.filesLeft ?? []).map((left) => madeFiles(app, left.files, { who: left.who, undo: { requestId: left.requestId } })),
      !mine && message.reply?.complete && replyMeta(app, message.reply, message.files),
      fromClaudeCode && h("div", { class: "reply-meta" }, h("span", { text: "From Claude Code" })),
      // In a group chat, how an answer ended is said under the answer, where there is one.
      !mine && isGroup(app) && message.reply && !message.reply.complete && requestNote(app, message.reply),
      // A run's own requests are told in its plan; they are never asked again from here.
      (message.requests ?? []).filter((request) => !request.runId && !request.open && !request.complete && !(isGroup(app) && request.replyMessageId) && !(afterRestart(request) && !request.simulated)).map((request) => requestNote(app, request)),
      first &&
        h(
          "div",
          { class: "chat-tools" },
          first.hasContext && h("button", { type: "button", onclick: () => app.openContext(first.id) }, contextLinkLabel(first)),
          h("button", { type: "button", onclick: () => app.showTab("activity") }, "View handoffs"),
        ),
    ),
  );
  return [!mine && message.standInFor && switchLine(app, message), node, ...(mine ? satOutLines(message) : [])].filter(Boolean);
}

// Messages sent while an answer was coming (H6): each waits above the box,
// says when it goes, and can be taken back (Edit) or removed. One that is
// held says why, and goes only on Send now.
function renderQueued(app, busy, running = null) {
  const list = $("#queuedList");
  const queued = app.state.view.current?.queued ?? [];
  list.hidden = queued.length === 0;
  const conversationId = app.state.view.current?.conversation?.id ?? null;
  // Each entry keeps its node and its buttons while it is shown; only the
  // words and which buttons show change in place.
  const kept = new Map([...list.children].map((node) => [node.dataset.queued, node]));
  const order = [];
  queued.forEach((entry, index) => {
    let node = kept.get(entry.id);
    if (!node) {
      node = h(
        "div",
        { class: "queued", role: "listitem", dataset: { queued: entry.id } },
        h("span", { class: "queued-mark", "aria-hidden": "true" }, icon("clock")),
        h("div", { class: "queued-body" }, h("p", { class: "queued-text" }), h("small", { class: "queued-files" }), h("small", { class: "queued-when" })),
        h(
          "div",
          { class: "queued-actions" },
          h("button", { type: "button", class: "quiet-btn queued-now", onclick: () => app.act("sendQueuedNow", { conversationId: node.dataset.conversation }) }, "Send now"),
          h("button", { type: "button", class: "text-btn", onclick: async () => {
            // What is typed in the box now is kept first, so nothing is lost.
            await app.act("saveDraft", { conversationId: node.dataset.conversation, body: $("#messageInput").value }, { silent: true });
            const reply = await app.act("unqueueMessage", { conversationId: node.dataset.conversation, id: entry.id, back: true });
            // The words are back in the box, after anything already typed there.
            if (reply.ok) app.state.draftFor = null;
            if (reply.ok) app.render();
          } }, "Edit"),
          h("button", { type: "button", class: "text-btn", onclick: () => app.act("unqueueMessage", { conversationId: node.dataset.conversation, id: entry.id }) }, "Remove"),
        ),
      );
    }
    node.dataset.conversation = conversationId;
    node.classList.toggle("held", Boolean(entry.held));
    $(".queued-text", node).textContent = entry.body || "(files only)";
    const files = $(".queued-files", node);
    files.hidden = entry.files.length === 0;
    files.textContent = entry.files.map((file) => file.name).join(", ");
    $(".queued-when", node).textContent = entry.held ? entry.held : index === 0 ? (busy ? (running ? "Waiting, goes when the team is done" : "Waiting, goes when the answer is complete") : "Sending\u{2026}") : `Waiting, ${index + 1} in line`;
    $(".queued-now", node).hidden = !(index === 0 && !running && (entry.held || busy));
    $(".queued-now", node).title = busy ? "Stops the answer that is coming and sends this" : "";
    order.push(node);
  });
  for (const [id, node] of kept) if (!queued.some((entry) => entry.id === id)) node.remove();
  order.forEach((node, index) => {
    if (list.children[index] !== node) list.insertBefore(node, list.children[index] ?? null);
  });
}

async function copyMessage(app, button, text) {
  try {
    await navigator.clipboard.writeText(text);
    button.classList.add("copied");
    button.title = "Copied";
    setTimeout(() => {
      button.classList.remove("copied");
      button.title = "Copy";
    }, 1500);
  } catch {
    app.toast("It could not be copied.", true);
  }
}

// ---- what the person is reading ------------------------------------------------------------
// The chat is drawn anew when something in it changes. What was selected in it
// is selected again after that, and code that was scrolled sideways is where it
// was (D362). A place is a number of letters into the text of a message, or of
// the whole chat; it is used only while the text up to it is the same.
function lettersTo(scope, node, offset) {
  let count = 0;
  const walk = (at) => {
    if (at === node) {
      count += at.nodeType === 3 ? offset : [...at.childNodes].slice(0, offset).reduce((sum, child) => sum + child.textContent.length, 0);
      return true;
    }
    if (at.nodeType === 3) count += at.data.length;
    return [...at.childNodes].some(walk);
  };
  walk(scope);
  return count;
}
function nodeAt(scope, letters) {
  let left = letters;
  const walk = (at) => {
    if (at.nodeType === 3) {
      if (left <= at.data.length) return [at, left];
      left -= at.data.length;
      return null;
    }
    for (const child of at.childNodes) {
      const found = walk(child);
      if (found) return found;
    }
    return null;
  };
  return walk(scope);
}
const elementOf = (node) => (node.nodeType === 3 ? node.parentElement : node);
function messageAround(node) {
  const article = elementOf(node)?.closest("article.message");
  if (!article) return null;
  const { message, request } = article.dataset;
  // An answer that was arriving is found again as the message it became.
  return { article, again: () => $(message ? `[data-message="${message}"]` : `article.live[data-request="${request}"]`) ?? $(`[data-reply="${request}"]`) };
}
function placeOf(panel, node, offset) {
  const around = messageAround(node);
  const text = elementOf(node).closest(".md");
  const index = around && text ? $$(".md", around.article).indexOf(text) : -1;
  const scope = index >= 0 ? text : around ? around.article : panel;
  const letters = lettersTo(scope, node, offset);
  const before = scope.textContent.slice(0, letters);
  return () => {
    const article = around ? around.again() : panel;
    const now = article && index >= 0 ? $$(".md", article)[index] : article;
    return now?.textContent.startsWith(before) ? nodeAt(now, letters) : null;
  };
}
const WIDE = ".md-code, .md-table";
function keepReading(panel) {
  const selection = getSelection();
  const chosen = selection && !selection.isCollapsed && panel.contains(selection.anchorNode) && panel.contains(selection.focusNode);
  const from = chosen ? placeOf(panel, selection.anchorNode, selection.anchorOffset) : null;
  const to = chosen ? placeOf(panel, selection.focusNode, selection.focusOffset) : null;
  const scrolled = [];
  for (const node of $$(WIDE, panel)) {
    const around = node.scrollLeft > 0 ? messageAround(node) : null;
    if (around) scrolled.push({ again: around.again, index: $$(WIDE, around.article).indexOf(node), left: node.scrollLeft });
  }
  return () => {
    const start = from?.();
    const end = to?.();
    if (start && end) selection.setBaseAndExtent(...start, ...end);
    for (const { again, index, left } of scrolled) {
      const article = again();
      const node = article && $$(WIDE, article)[index];
      if (node) node.scrollLeft = left;
    }
  };
}

export function renderConversation(app) {
  const { view } = app.state;
  const current = view.current;
  const panel = $("#conversation");
  if (!current?.conversation) {
    replace(panel);
    return;
  }
  const { messages, hasEarlier } = app.loadedMessages();

  const nodes = [];
  // Where a chat brought in from Claude Code came from (H6).
  if (current.imported) nodes.push(fromBanner(app, current.imported));
  if (hasEarlier) nodes.push(h("button", { class: "earlier", type: "button", onclick: () => app.loadEarlierMessages() }, "Show earlier messages"));
  let day = null;
  let sampleDay = null;
  let remembered = null;
  // A brainstorm's rounds, and what comes after the last answer to a message (D358).
  let talk = null;
  let rounds = { round: 0 };
  let asked = "first";
  let box = null;
  let folded = false;
  const talked = () => (talk ? talkAfter(app, talk) : []);
  // The run's questions and its limit go after the last of its messages on screen.
  const lastOfRun = new Map();
  for (const message of messages) if (message.run) lastOfRun.set(message.run.runId, message.id);
  for (const message of messages) {
    const key = dayKey(message.createdAt);
    if (key !== day || message.sample !== sampleDay) {
      // The first line of a chat of today needs no day above it.
      if (key !== dayKey(new Date().toISOString()) || message.sample || day !== null) nodes.push(h("div", { class: "day", text: `${message.sample ? "Sample data, " : ""}${sentence(dayLabel(message.createdAt))}` }));
      day = key;
      sampleDay = message.sample;
    }
    // What was remembered from a round is said after its answers: before the
    // next message of the person's, or at the end.
    if (message.authorKind === "person") {
      nodes.push(...talked());
      if (remembered) nodes.push(remembered);
      remembered = null;
      talk = message.talk ? message : null;
      rounds = { round: 0 };
      asked = message.id;
      box = null;
      folded = roundsFolded(message);
    } else if (folded && message.turn) continue;
    else {
      const lines = roundBefore(message, rounds);
      if (lines.length > 0) box = null;
      nodes.push(...lines);
    }
    const [own, ...rest] = messageNode(app, message).reverse();
    const inBox = isGroup(app) && message.authorKind !== "person" && message.authorKind !== "system" && own.classList.contains("message");
    if (inBox) {
      // Answers of one round are shown together, whatever was said between them.
      if (!box) nodes.push((box = answerSet(app, asked, message.turn?.round ?? 0)));
      nodes.splice(nodes.indexOf(box), 0, ...rest.reverse());
      box.append(own);
    } else {
      box = null;
      nodes.push(...runNodes(app, message, [own, ...rest].reverse()));
    }
    const tail = message.run && lastOfRun.get(message.run.runId) === message.id ? (current.runs ?? []).find((run) => run.id === message.run.runId) : null;
    if (tail) nodes.push(...runTail(app, tail));
    if (message.authorKind === "person") remembered = rememberedLine(app, message);
    if (current.recapLine?.afterMessageId === message.id) {
      const line = current.recapLine;
      nodes.push(h("div", { class: "divider-line", role: "note" }, `The AIs get a recap of the ${line.count} messages above, plus what matters `, h("button", { type: "button", class: "link", onclick: () => app.showGiven(line.requestId) }, "See the recap")));
    }
  }
  nodes.push(...talked());
  if (remembered) nodes.push(remembered);
  // What an AI of this chat asked you (D265), after the messages.
  if ((current.asks ?? []).length > 0) nodes.push(h("div", { class: "chat-asks" }, current.asks.map((ask) => chatAskCard(app, ask))));
  const banner = restartBanner(app, messages);
  if (banner) nodes.unshift(banner);
  const building = teamLine(app);
  if (building) nodes.unshift(building);
  const live = requestOf(app.state.requests, current.conversation.id);
  if (current.conversation.mode === "group" && !current.sample) {
    const panelNode = connectPanel(app);
    if (panelNode) nodes.unshift(panelNode);
  }
  if (messages.length === 0 && !live) {
    const empty = sendWords(view)?.empty ?? "Nothing has been written here yet. A message you write is saved on this PC. No AI is connected, so nothing answers.";
    // A team lead's chat starts with the one question that matters.
    if (isLeadChat(app) && empty.startsWith("What should the team do? ")) nodes.push(h("div", { class: "empty-note lead-empty" }, h("h3", { text: "What should the team do?" }), h("p", { text: empty.slice("What should the team do? ".length) })));
    else nodes.push(h("p", { class: "empty-note", text: empty }));
  }
  const wasTyping = typingNow();
  const reading = keepReading(panel);
  // The button the keyboard is on is found again after the drawing.
  const onKey = panel.contains(document.activeElement) ? (document.activeElement.dataset.key ?? null) : null;
  replace(panel, h("div", { id: "messages" }, nodes));
  renderLive(app);
  restoreBriefEdit();
  reading();
  if (onKey) $(`[data-key="${CSS.escape(onKey)}"]`, panel)?.focus({ preventScroll: true });
  restoreTyping(wasTyping);
}

// How each AI of this build is reached: on the person's own plan, through
// the person's own program for it.
const THROUGH = {
  Claude: "Your Claude plan, through your Claude Code. Sign in there with \u{201c}claude\u{201d}.",
  ChatGPT: "Your ChatGPT plan, through Codex, signed in with ChatGPT for this app.",
  Gemini: "Your Google plan, through Antigravity CLI, signed in for this app.",
};

// The team of a group chat: each AI of this build, whether it is in the chat
// and ready, and the way to bring it in. Shown while one is not.
function connectPanel(app) {
  const current = app.state.view.current;
  const chats = app.state.view.app.chats ?? [];
  if (chats.length === 0) return null;
  const members = current.send?.members ?? [];
  const rosters = current.rosters.group ?? [];
  const rows = chats.map((chat) => {
    const seat = rosters.find((candidate) => candidate.roleLabel === chat.label && candidate.connectionId);
    const member = seat ? members.find((candidate) => candidate.id === seat.id) : null;
    return { chat, seat, ready: member?.canRun === true, why: member?.why ?? null };
  });
  // The names above the chat say the same once something was written (H8, D371).
  if (rows.every((row) => row.ready) || current.messages.length > 0) return null;
  const joining = app.state.joining ?? null;
  return h(
    "section",
    { class: "connect", "aria-label": "Your team for this chat" },
    h("h3", { text: "Your team for this chat" }),
    h("p", { text: "Each AI answers on your own plan, through your own program for it. Bring in the ones you want; a message goes to everyone in the chat unless you choose who it is for." }),
    rows.map(({ chat, seat, ready, why }) =>
      h(
        "div",
        { class: "connect-row", dataset: { adapter: chat.id } },
        square(seat?.ai ?? AI_TONE[chat.label] ?? null),
        h("span", {}, h("b", { text: chat.label }), seat?.model && h("small", { text: seat.model })),
        h("small", { text: app.state.joinErrors?.[chat.id] ?? (ready ? "Ready" : (why ?? THROUGH[chat.label] ?? "")) }),
        ready
          ? h("button", { type: "button", class: "text-btn", onclick: () => app.leaveTeam(seat.id) }, "Remove")
          : h("button", { type: "button", class: "quiet-btn", disabled: joining !== null, onclick: () => app.joinTeam(chat.id) }, joining === chat.id ? `Checking ${chat.label}\u{2026}` : "Add to chat"),
      ),
    ),
  );
}
const AI_TONE = { Claude: "claude", ChatGPT: "chatgpt", Gemini: "gemini" };

export function renderComposer(app) {
  const { view } = app.state;
  const current = view.current;
  const conversation = current?.conversation ?? null;
  const on = conversation !== null;
  const input = $("#messageInput");

  // While a request of this conversation has not ended, no other is made.
  const live = on ? requestOf(app.state.requests, conversation.id) : null;
  // In a team lead's chat, one goal at a time: the next waits for the run to end.
  const running = on && isLeadChat(app) ? openRun(app) : null;
  const handing = on && app.state.handing.get(conversation.id)?.told === true;
  const busy = on && (current.openRequest !== null || (live !== null && !live.ended) || handing || running !== null);
  $("#composer").classList.toggle("off", !on);
  input.disabled = !on;
  $("#attach").disabled = !on;
  $("#micBtn").disabled = !on;
  // While an answer is coming, Send still works: the message waits under it
  // and goes when the answer is complete (H6). Only the moment of handing
  // over blocks it.
  $("#send").disabled = !on || handing;
  $("#send").classList.toggle("queues", busy && !handing);
  $("#send").setAttribute("aria-label", sendWords(view)?.button ?? "Save this message on this PC");
  input.placeholder = on ? (current.brainstorm?.talk ? "Say something any time. They read it next." : current.brainstorm && current.messages.length > 0 ? `Answer, or push back on ${(current.send?.members ?? []).length === 2 ? "either" : "any"} of them` : current.composer.placeholder) : "Open or start a conversation to write";
  const waiting = current?.queued?.length ?? 0;
  const note = handing
    ? "Getting ready to send\u{2026}"
    : running && waiting === 0
      ? `The team is working. ${running.lead?.name ?? "The lead"} reads what you send right away. Enter to send`
      : current?.brainstorm?.talk && waiting === 0
      ? "They read what you send when this answer is done. Enter to send"
      : busy
      ? `${running ? "The team is working on your goal." : "An answer is coming."} What you send now waits${waiting ? ` (${waiting} waiting)` : ""} and goes when it is complete. Enter to send`
      : composerNote(view);
  // The send key the person chose (Settings, General).
  const line = $("#composerNote");
  line.textContent = view.settings.sendWith === "ctrl_enter" ? note.replace(/\bEnter to (send|add)/, "Ctrl+Enter to $1").replace(/Shift\+Enter for a new line/, "Enter for a new line") : note;
  // Said on screen only while there is something to know; how to send is on the button.
  line.classList.toggle("sr-only", !handing && /^(Ctrl\+)?Enter to (send|add)[^\d]*$/.test(line.textContent));
  $("#send").title = view.settings.sendWith === "ctrl_enter" ? "Ctrl+Enter to send" : "Enter to send, Shift+Enter for a new line";

  renderQueued(app, busy, running);

  // Who the message is for: everyone in the chat, or the ones that were chosen.
  const toRow = $("#toRow");
  const members = on && conversation.mode === "group" && current.send?.available ? (current.send.members ?? []) : [];
  const chosen = (app.state.toChosen ??= new Set());
  for (const id of [...chosen]) if (!members.some((member) => member.id === id && member.canRun)) chosen.delete(id);
  const talking = isBrainstorm(app) && members.length > 1 ? current.brainstorm : null;
  const lead = on && isLeadChat(app) ? (current.team ?? []).find((seat) => seat.lead) : null;
  const assistant = on && conversation.mode === "direct" ? (current.rosters.direct ?? []).find((seat) => seat.ai) : null;
  const ai = assistant?.connectionId ? findAi(app, assistant.connectionId) : null;
  const down = icon("i-down", "icon chev");
  if (members.length > 0) {
    const names = members.filter((member) => chosen.has(member.id));
    const all = isBrainstorm(app) && members.length === 2 ? "Both" : "Everyone";
    replace(
      toRow,
      h(
        "button",
        { type: "button", class: "to-btn", id: "toBtn", "aria-haspopup": "menu", title: names.length === 0 && members.length > 1 ? "They answer at the same time, and none sees the others\u{2019} answers." : "", onclick: (event) => app.menu(event.currentTarget, [
          { label: all, on: chosen.size === 0, run: () => app.chooseTo(null) },
          ...members.map((member) => ({ label: member.name, mark: square(member.ai), on: chosen.has(member.id), disabled: !member.canRun, note: member.canRun ? "" : (backWords(member.backAt) ?? "not ready"), run: () => app.chooseTo(member.id) })),
        ]) },
        "To ",
        names.map((member) => square(member.ai)),
        h("b", { text: names.length === 0 ? all : listed(names.map((member) => member.name)) }),
        down,
      ),
      talking && discussChip(app),
    );
  } else if (lead) replace(toRow, h("span", { class: "to-btn" }, "To ", square(lead.ai), h("b", { text: `${ai?.label ?? lead.roleLabel}, your lead` })));
  else if (ai) {
    // An AI at its limit says who answers until it is back.
    const standIn = current.standIn;
    const back = backWords(ai.limits?.backAt ?? null);
    replace(
      toRow,
      h("button", { type: "button", class: "to-btn", title: `About ${ai.label}`, onclick: () => $("#people .person")?.click() }, "To ", square(ai.ai), h("b", { text: ai.label }), down),
      back && h("span", { class: "to-note", text: `${back.toLowerCase()}. ${standIn?.waits ? `Waits until ${ai.label} is back` : standIn?.next ? `${standIn.next} answers until then` : "No other AI of yours is ready"}` }),
    );
  } else replace(toRow);
  toRow.hidden = toRow.childElementCount === 0;

  // A direct chat of the person's own that nothing can be sent from yet is
  // offered the AI this build can talk with.
  const chat = (view.app.chats ?? [])[0] ?? null;
  const offer = on && chat !== null && !current.send?.available && conversation.mode === "direct" && !current.sample;
  const connect = $("#chatWith");
  connect.hidden = !offer;
  if (offer) {
    connect.textContent = app.state.connecting ? `Checking ${chat.label}\u{2026}` : `Chat with ${chat.label}`;
    connect.disabled = app.state.connecting === true;
    connect.onclick = () => app.chatWith(chat.id);
  }

  // What was typed and not sent comes back with its conversation.
  if (app.state.draftFor !== (conversation?.id ?? null)) {
    // One that is still being handed over is shown as it was left (D362).
    input.value = on ? (app.state.handing.get(conversation.id)?.box ?? current.draft.body) : "";
    app.state.draftFor = conversation?.id ?? null;
    app.state.draftDirty = false;
  }

  const files = on ? current.draft.assets : [];
  const strip = $("#draftFiles");
  strip.hidden = files.length === 0;
  replace(
    strip,
    files.map((asset) =>
      h(
        "span",
        { class: "draft-file", title: fileLine(asset) },
        h("span", { text: asset.name }),
        h("button", { type: "button", "aria-label": `Do not attach ${asset.name}`, text: "\u{d7}", onclick: () => app.act("removeFile", { id: asset.id }) }),
      ),
    ),
  );
}
