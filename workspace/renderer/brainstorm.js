// A brainstorm on screen (H8, D358; design/h8-brainstorm): the rounds, who
// answers whom, where they stand and what is the person's to decide, one AI
// or a team, and what passes between the brainstorm and the Team lead chat.
// Of all of it the page gives a message, a question, an answer or a name;
// who is asked, and what is written, are the main process's.

import { $, $$, askHead, h, icon, replace } from "./dom.js";
import { standRows } from "./logic.js";
import { square } from "./frame.js";

const TONE = { Claude: "claude", ChatGPT: "chatgpt", Gemini: "gemini" };
const listed = (names) => (names.length <= 1 ? (names[0] ?? "") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`);

export const isBrainstorm = (app) => Boolean(app.state.view?.current?.brainstorm);

// One action, with what it says when it did not happen. Null then.
export async function done(app, action, input, words = null) {
  const reply = await app.act(action, input, { silent: true });
  const result = reply.result ?? {};
  if (!reply.ok || result.ok === false) {
    app.toast(result.message ?? reply.message, true);
    return null;
  }
  if (words) app.toast(words);
  return result;
}

// ---- the rounds ----------------------------------------------------------------------
const roundLine = (title, words, round = null) => h("div", { class: "round-line", dataset: round === null ? {} : { round } }, h("span", { text: words ? `${title}, ${words}` : title }));

// Before an answer: the line that begins its round, where it is the first of it.
export function roundBefore(message, state) {
  const turn = message.turn;
  if (!turn || state.round === turn.round) return [];
  state.round = turn.round;
  if (turn.round === 1) return [roundLine("First thoughts", "each without seeing the other", 1)];
  return [roundLine(`Round ${turn.round}`, "they read each other", turn.round)];
}
// The same line over an answer that is being written now.
export function roundLive(info, list) {
  const turn = info?.talk;
  if (turn?.kind !== "answer") return [];
  // Looked for after the person's last message only: an earlier talk had its own.
  const mine = $$(".message.user", list).at(-1);
  const lines = $$(".round-line[data-round]", list).filter((line) => !mine || mine.compareDocumentPosition(line) & Node.DOCUMENT_POSITION_FOLLOWING);
  if (lines.at(-1)?.dataset.round === String(turn.round)) return [];
  const [line] = roundBefore({ turn }, { round: 0 });
  line.classList.add("live-round");
  return [line];
}
export const answersTo = (message) => (message.turn?.to?.length ? h("span", { class: "answers-to", text: `to ${listed(message.turn.to)}` }) : null);

// After the last answer to a message: how the talk ended, and where they stand.
export function talkAfter(app, message) {
  const talk = message.talk;
  if (!talk || talk.state === "talking") return [];
  const [title, ...rest] = String(talk.over ?? "").split(" \u{b7} ");
  const out = [];
  if (title && !talk.stand) out.push(roundLine(title, rest.join(", ")));
  if (talk.stand) {
    out.push(standCard(app, talk, message.id));
    if (talk.stand.size) out.push(sizeCard(app, talk, message.id));
  } else if (talk.canStand) {
    out.push(h("div", { class: "stand-ask" }, h("button", { type: "button", class: "edge-btn", disabled: (app.state.view.current.openRequests ?? []).length > 0, onclick: () => done(app, "standNow", { messageId: message.id }) }, "Where do they stand?")));
  }
  return out;
}

// ---- where they stand --------------------------------------------------------------------
// An answer of the person's own that is being typed: one at a time, its box
// kept while the chat is drawn again.
let typing = null;
// What was typed for another question, for when the person comes back to it.
const typedFor = new Map();
const typedKey = (messageId, question) => `${messageId}|${question}`;
function typeBox(app, messageId, question) {
  if (typing?.messageId !== messageId || typing?.question !== question) return null;
  if (!typing.node) {
    const input = h("input", { type: "text", maxlength: "400", placeholder: "What you decided", "aria-label": `Your own answer: ${question}`, value: typedFor.get(typedKey(messageId, question)) ?? "" });
    const save = async () => {
      const choice = input.value.trim();
      if (!choice) return;
      const reply = await done(app, "decide", { messageId, question, choice, typed: true });
      if (!reply) return;
      typedFor.delete(typedKey(messageId, question));
      typing = null;
      app.render();
    };
    input.addEventListener("keydown", (event) => {
      if (event.key === "Enter") {
        event.preventDefault();
        save();
      } else if (event.key === "Escape") {
        event.stopPropagation();
        typing = null;
        app.render();
      }
    });
    typing.input = input;
    typing.fresh = true;
    typing.node = h("span", { class: "pick-own" }, input, h("button", { type: "button", class: "on", onclick: save }, "Decide"), h("button", { type: "button", class: "other", onclick: () => {
      typing = null;
      app.render();
    } }, "Cancel"));
  }
  return typing.node;
}
// Before and after the chat is drawn again: the box being typed in keeps its caret.
export const typingNow = () => Boolean(typing?.input && document.activeElement === typing.input);
export function restoreTyping(was) {
  if (!typing?.input?.isConnected || !(was || typing.fresh)) return;
  typing.fresh = false;
  typing.input.focus({ preventScroll: true });
}

// A decision that is being changed: its answers are shown again until one is pressed.
let reopened = null;
function decisionNode(app, messageId, one, title) {
  const key = typedKey(messageId, one.question);
  const decide = async (choice) => {
    if (!(await done(app, "decide", { messageId, question: one.question, choice: choice === one.choice ? null : choice }))) return;
    reopened = null;
    app.render();
    // What the press brought, Tell the team, is seen without scrolling.
    $(`[data-talk="${messageId}"] .told`)?.scrollIntoView({ block: "nearest" });
  };
  if (one.choice && reopened !== key) {
    return h(
      "div",
      { class: "chosen", role: "group", "aria-label": one.question, title: one.told ? "Decided. The team was told." : app.state.view.current.plan ? "Decided. It goes in the brief." : "Decided." },
      icon("check"),
      h("b", { text: one.choice }),
      h("button", { type: "button", class: "icon-btn", "aria-label": `Change what you decided: ${one.question}`, title: "Change it", onclick: () => {
        reopened = key;
        app.render();
      } }, icon("i-edit")),
    );
  }
  const own = typeBox(app, messageId, one.question);
  return h(
    "div",
    { class: "mine", role: "group", "aria-label": one.question },
    title !== one.question && h("small", { text: one.question }),
    one.options.map((option) => {
      const on = !one.typed && one.choice === option.text;
      const words = on ? "Press again to take it back" : option.by.length > 0 ? `${listed(option.by)} ${option.by.length === 1 ? "is" : "are"} for this` : "";
      return h("button", { type: "button", class: `pick-btn${on ? " on" : ""}`, "aria-pressed": String(on), title: words, dataset: { key: `${messageId}|${one.question}|${option.text}` }, onclick: () => decide(option.text) }, on ? icon("check") : option.by.map((name) => square(TONE[name])), h("span", { text: option.text }));
    }),
    one.typed && one.choice && h("button", { type: "button", class: "pick-btn on", "aria-pressed": "true", title: "Press again to take it back", onclick: () => decide(one.choice) }, icon("check"), h("span", { text: one.choice })),
    own ?? h("button", { type: "button", class: "quiet-btn other", onclick: () => {
      if (typing?.input) typedFor.set(typedKey(typing.messageId, typing.question), typing.input.value);
      typing = { messageId, question: one.question };
      app.render();
    } }, icon("i-edit"), "Write my own"),
    one.choice && h("button", { type: "button", class: "quiet-btn", onclick: () => {
      reopened = null;
      app.render();
    } }, "Leave it as it is"),
  );
}

// Where they stand: a row for each point, with what each AI holds and what the
// person decided. In a narrow window a row is read from top to bottom.
function standCard(app, talk, messageId) {
  const stand = talk.stand;
  const current = app.state.view.current;
  const rows = standRows(stand);
  const said = new Set([...rows.flatMap((row) => [...row.sides.map((side) => side.name), ...(row.ask?.options ?? []).flatMap((option) => option.by)]), ...(current.send?.members ?? []).map((member) => member.name)]);
  const names = [...said].filter((name) => rows.some((row) => row.sides.some((side) => side.name === name) || row.ask?.options.some((option) => option.by.includes(name))));
  const count = rows.filter((row) => row.ask).length;
  const decided = rows.filter((row) => row.ask?.choice).length;
  const plan = current.plan;
  const busy = (current.openRequests ?? []).length > 0;
  const cell = (row, name) => {
    const side = row.sides.find((one) => one.name === name);
    const option = row.ask?.options.find((one) => one.by.includes(name));
    return h("div", { class: "holds" }, square(TONE[name]), h("p", {}, h("span", { class: "sr-only", text: `${name}: ` }), option && !row.ask.choice && h("b", { text: option.text }), side ? `${option && !row.ask.choice ? " " : ""}${side.holds}` : option ? (row.ask.choice ? option.text : "") : ""));
  };
  const node = h(
    "div",
    { class: "stand", dataset: { talk: messageId, n: String(names.length) } },
    rows.length > 0 && h("div", { class: "tr th" }, h("span", { text: "Where they stand" }), names.map((name) => h("b", {}, square(TONE[name]), name)), h("b", { text: "Your decision" })),
    rows.map((row) =>
      h(
        "div",
        { class: `tr${row.ask && !row.ask.choice ? " open" : ""}` },
        h("b", { text: row.title }),
        names.map((name) => cell(row, name)),
        row.ask ? decisionNode(app, messageId, row.ask, row.title) : h("div", { class: "none", text: "Nothing to decide yet" }),
      ),
    ),
    stand.agree.length > 0 && h("div", { class: "agreed" }, h("b", { text: "They agree" }), h("ul", {}, stand.agree.map((text) => h("li", { text })))),
    h(
      "div",
      { class: "stand-foot" },
      icon("file"),
      h("span", {}, h("b", { text: plan ? "Brief" : "Decided" }), count > 0 ? ` ${decided} of ${count} point${count === 1 ? "" : "s"} decided` : " Nothing is left to decide"),
      h("small", { text: `Written by ${stand.by ?? "one of them"}, ${stand.answers} ${stand.answers === 1 ? "answer" : "answers"} read` }),
      plan && (plan.state !== "none" || !decided
        ? h("button", { type: "button", class: "edge-btn", onclick: () => app.showTab("brief") }, "Open the brief")
        : h("button", { type: "button", class: "edge-btn", disabled: busy, title: busy ? "Wait until they have answered." : "", onclick: () => writeBrief(app, current.conversation.id) }, "Write the brief")),
    ),
    tellButtons(app, stand),
  );
  return node;
}

// Once it is written down, the rounds are folded behind one button beside the
// person's message. A talk that was followed as it went stays open.
const followed = new Set();
const unfolded = new Set();
export function roundsFolded(message) {
  const talk = message.talk;
  if (!talk) return false;
  if (!talk.stand) {
    if (talk.state !== "done") followed.add(message.id);
    return false;
  }
  return !unfolded.has(message.id) && !followed.has(message.id);
}
export function roundsButton(app, message) {
  if (!message.talk?.stand) return null;
  const folded = roundsFolded(message);
  const rounds = message.talk.rounds ?? message.talk.round ?? 0;
  return h("button", { type: "button", class: "quiet-btn rounds-btn", "aria-expanded": String(!folded), onclick: () => {
    if (folded) unfolded.add(message.id);
    else {
      unfolded.delete(message.id);
      followed.delete(message.id);
    }
    app.render();
  } }, icon("i-group"), folded ? (rounds > 0 ? `Read their ${rounds} round${rounds === 1 ? "" : "s"}` : "Read their answers") : "Fold their answers", icon("i-right", "icon chev"));
}

// While a team builds: what was decided goes to its lead, on a press.
function tellButtons(app, stand) {
  const untold = app.state.view.current?.brainstorm?.untold ?? [];
  if (!untold.some((one) => stand.decide.some((asked) => asked.question === one.question && asked.choice === one.choice))) return null;
  const conversationId = app.state.view.current.conversation.id;
  return h(
    "div",
    { class: "told" },
    h("button", { type: "button", class: "go-btn", title: untold.map((one) => `${one.question}: ${one.choice ?? "taken back"}`).join("\n"), onclick: () => done(app, "tellTeam", { conversationId }, "Told the lead. Its answer comes in the Team lead chat.") }, "Tell the team"),
    h("button", { type: "button", class: "quiet-btn", onclick: () => done(app, "tellTeam", { conversationId, later: true }, "Kept for later, with what you decided.") }, "Keep it for later"),
  );
}

// ---- one AI, or a team ----------------------------------------------------------------------
export function buildersEditor({ names, lead, members, onsave = null, onchange = null, save = "" }) {
  const state = { lead, members: new Set(members) };
  const box = h("div", { class: "who-builds" });
  const value = () => ({ who: state.members.size > 1 ? "team" : "one", lead: state.lead, members: names.filter((name) => state.members.has(name)) });
  const changed = () => {
    draw();
    onchange?.(value());
  };
  const lead_ = (event) => {
    // One AI alone stays one: another is chosen in its place.
    if (state.members.size <= 1) state.members.clear();
    state.lead = event.target.value;
    state.members.add(state.lead);
    changed();
  };
  const toggle = (name) => {
    if (state.members.has(name)) state.members.delete(name);
    else state.members.add(name);
    changed();
  };
  function draw() {
    const onKey = box.contains(document.activeElement) ? document.activeElement.dataset.key : null;
    replace(
      box,
      h("label", {}, h("span", { text: "Leads" }), h("select", { "aria-label": "Who leads", dataset: { key: "leads" }, onchange: lead_ }, names.map((name) => h("option", { value: name, selected: name === state.lead }, name)))),
      h("div", { class: "who-chips", role: "group", "aria-label": "Who builds it" }, names.map((name) => h("button", { type: "button", class: "who-chip", "aria-pressed": String(state.members.has(name)), disabled: name === state.lead, dataset: { key: name }, onclick: () => toggle(name) }, square(TONE[name]), name))),
      onsave && h("button", { type: "button", class: "go-btn", onclick: () => onsave(value()) }, save),
    );
    if (onKey) $(`[data-key="${CSS.escape(onKey)}"]`, box)?.focus({ preventScroll: true });
  }
  draw();
  return box;
}

// The size card whose team is being changed, and its editor while it is.
let changing = null;
async function choose(app, messageId, value) {
  const conversationId = app.state.view.current.conversation.id;
  if (!(await done(app, "chooseBuilders", { conversationId, ...value }))) return;
  // The card is answered once the brief is being written, not before.
  const kind = app.state.view.current?.plan?.kept ? "update" : "make";
  if (!(await done(app, "makeBrief", { conversationId, kind }))) return;
  changing = null;
  await done(app, "chooseBuilders", { conversationId, messageId, ...value });
  await app.showTab("brief");
}
export async function writeBrief(app, conversationId) {
  const kind = app.state.view.current?.plan?.kept ? "update" : "make";
  if (await done(app, "makeBrief", { conversationId, kind })) await app.showTab("brief");
}

function sizeCard(app, talk, messageId) {
  const current = app.state.view.current;
  const size = talk.stand.size;
  const team = size.who === "team";
  const names = current.brainstorm?.builders?.names ?? [];
  const lead = names.includes(size.lead) ? size.lead : (names[0] ?? null);
  const parts = size.parts ?? [];
  const members = [...new Set([lead, ...parts.map((part) => part.name)])].filter((name) => names.includes(name));
  const busy = (current.openRequests ?? []).length > 0;
  // Answered, and a brief came of it; one that was stopped can be asked for again.
  const answered = busy || current.plan?.state !== "none" ? talk.stand.sizeAnswer : null;
  const act = (cls, words, value) => h("button", { type: "button", class: cls, disabled: busy || !lead, onclick: () => choose(app, messageId, value) }, words);
  const one = (cls) => act(cls, "One AI is enough", { who: "one", lead, members: [lead] });
  let acts = null;
  if (!current.plan) acts = h("p", { text: "To write a brief and build it, move this chat to a project." });
  else if (answered) acts = h("div", { class: "ask-acts" }, h("small", { class: "first", text: `You chose ${answered === "team" ? "a team" : "one AI"}.` }), h("button", { type: "button", class: "quiet-btn", onclick: () => app.showTab("brief") }, "Open the brief"));
  else if (current.plan?.build?.open === true) acts = null;
  else if (changing?.messageId === messageId) {
    changing.node ??= buildersEditor({ names, lead, members: team ? members : names, save: "Write the brief", onsave: (value) => choose(app, messageId, value) });
    acts = changing.node;
  } else {
    const change = h("button", { type: "button", class: "quiet-btn", disabled: busy || names.length < 2, onclick: () => {
      changing = { messageId };
      app.render();
      changing.node?.scrollIntoView({ block: "nearest" });
    } }, team ? "Change who does what" : "Use a team");
    acts = h("div", { class: "ask-acts" }, team ? [act("pick-btn", "Write the brief", { who: "team", lead, members }), one("pick-btn")] : one("pick-btn"), change);
  }
  return h(
    "div",
    { class: `ask-card${acts && !answered ? "" : " decided"}`, dataset: { size: messageId } },
    askHead(talk.stand.by ? `${talk.stand.by} suggests` : "Who builds it", team ? "This is a team job" : "This is a job for one AI"),
    h("p", { text: size.why }),
    parts.length > 0 && h("div", { class: "who-does" }, parts.map((part) => h("div", {}, square(TONE[part.name]), h("b", { text: part.name }), h("span", { text: part.does })))),
    acts,
  );
}

// ---- above the chat and above the box ----------------------------------------------------------
export function teamLine(app) {
  const current = app.state.view.current;
  const build = current?.plan?.build;
  if (!current?.brainstorm || !build?.open) return null;
  const names = (current.send?.members ?? []).map((member) => member.name);
  const steps = build.total > 0 ? ` ${build.done} of ${build.total} steps done.` : " The lead is planning.";
  const know = build.here && names.length > 0 ? ` ${listed(names)} ${names.length === 1 ? "knows" : "know"} what is built and what changed.` : "";
  return h(
    "div",
    { class: "team-line" },
    icon("crown"),
    h("span", {}, h("b", { text: build.waiting ? "The team waits for you." : build.paused ? "The team is paused." : "The team is building." }), steps, know),
    h("button", { type: "button", class: "quiet-btn", onclick: () => app.act("openConversation", { id: build.conversationId }) }, "Open Team lead"),
  );
}

// While they talk: who answers whom, which round, and Stop here. Its button
// stays the same one while it is shown, so a press on it always lands.
const PLAN_WORDS = {
  writing: (who) => `${who ?? "One of them"} is writing the brief`,
  checking: (who) => `${who ?? "Another AI"} is checking the brief against the chat`,
  fixing: (who) => `${who ?? "The writer"} is correcting the brief`,
};
export function renderTalkStrip(app) {
  const strip = $("#talkStrip");
  const current = app.state.view?.current;
  const talk = current?.brainstorm?.talk ?? null;
  const plan = current?.brainstorm && current.plan?.chatId === current.conversation?.id && PLAN_WORDS[current.plan?.state] ? current.plan : null;
  const summing = talk?.state === "summing";
  const going = talk !== null && (summing || talk.round > 1);
  strip.hidden = !going && plan === null;
  if (strip.hidden) return;
  if (!strip.firstChild) {
    strip.append(
      h("span", { class: "talk-steps", "aria-hidden": "true" }),
      h("span", { class: "talk-words", role: "status" }),
      h("button", { type: "button", class: "edge-btn", id: "stopTalk", onclick: () => done(app, "stopTalk", { conversationId: app.state.view.current.conversation.id }) }, icon("i-stop"), "Stop here"),
    );
  }
  const steps = $(".talk-steps", strip);
  steps.hidden = !going;
  if (going) replace(steps, Array.from({ length: talk.maxRounds }, (_, index) => h("i", { class: index + 1 < talk.round || summing ? "done" : index + 1 === talk.round ? "now" : "" })));
  const words = $(".talk-words", strip);
  if (!going) replace(words, h("b", { text: PLAN_WORDS[plan.state](plan.by) }));
  else if (summing) replace(words, h("b", { text: `${talk.writing || "One of them"} is writing down where they stand` }));
  else replace(words, h("b", { text: talk.speaking ? `${talk.speaking.name} is answering${talk.speaking.to ? ` ${talk.speaking.to}` : ""}` : "They are reading each other" }), `, round ${talk.round} of up to ${talk.maxRounds}`);
  $("#stopTalk", strip).hidden = !going;
}

// A turn that is not shown as it is written: the summary, a brief's check,
// and an answer that may turn out to be only "Nothing new.".
export function hiddenTurn(info, entry) {
  const kind = info?.talk?.kind;
  if (kind === "stand" || kind === "brief_check") return true;
  if (kind !== "answer" || info.talk.round < 2) return false;
  const text = entry.text.trim().toLowerCase().replace(/^[*_"\s]+/, "");
  return text.length < 16 && "nothing new.".startsWith(text.slice(0, 12));
}

export function discussChip(app) {
  const brainstorm = app.state.view.current?.brainstorm;
  if (!brainstorm) return null;
  const on = brainstorm.discuss;
  const set = (value) => () => value !== on && done(app, "setDiscuss", { conversationId: app.state.view.current.conversation.id, on: value });
  const talk = `They discuss, up to ${brainstorm.maxRounds} rounds`;
  return h(
    "button",
    {
      type: "button",
      class: "to-btn discuss",
      id: "discuss",
      "aria-haspopup": "menu",
      title: on ? "They read and answer each other, then one writes where they stand." : "Each answers once.",
      onclick: (event) => app.menu(event.currentTarget, [
        { label: talk, on, run: set(true) },
        { label: "Each answers once", on: !on, run: set(false) },
      ]),
    },
    on ? talk : "Each answers once",
    icon("i-down", "icon chev"),
  );
}

// ---- beside the chat ------------------------------------------------------------------------------
export function hereSide(app) {
  const build = app.state.view.current?.plan?.build;
  if (!build?.here || !build.open) return null;
  const line = (title, list) => list.length > 0 && h("div", {}, h("b", { text: title }), " ", h("span", { text: list.map((one) => one.replace(/[.\s]+$/, "")).join("; ") }));
  return [
    h("h2", { text: "Where we are" }),
    h("div", { class: "side-here" }, line("Built", build.here.built), line("Different from the brief", build.here.differs), line("Left", build.here.left)),
    h("button", { type: "button", class: "quiet-btn", onclick: () => app.showTab("brief") }, "Open the brief"),
  ];
}
export function decidedSide(app) {
  const current = app.state.view.current;
  const { decided, decidedMore } = current.brainstorm;
  const busy = (current.openRequests ?? []).length > 0;
  return [
    h("h2", { text: "Decided here" }),
    decided.length > 0
      ? h("div", { class: "decided-list" }, decidedMore > 0 && h("div", {}, h("span"), h("span", { class: "muted", text: `and ${decidedMore} earlier` })), decided.map((note) => h("div", {}, icon("check"), h("span", { text: note.body }))))
      : h("p", { text: current.plan ? "Nothing yet. What you press or say is decided goes here, and into the brief." : "Nothing yet. What you press or say is decided goes here." }),
    h(
      "div",
      { class: "side-acts" },
      current.plan && decided.length > 0 && h("button", { type: "button", class: "quiet-btn", id: "writeBrief", disabled: busy, title: busy ? "Wait until they have answered." : "", onclick: () => writeBrief(app, current.conversation.id) }, current.plan.kept ? "Update the brief" : "Write the brief"),
      h("button", { type: "button", class: "quiet-btn", onclick: () => app.showTab("memory") }, "Open memory"),
    ),
  ];
}

// ---- the Team lead chat: the brief's line, and a question worth talking through ----------------------
export function briefChangeLines(message) {
  const change = message.briefChange;
  if (!change) return [];
  if (change.refused) return [h("li", { text: `The brief could not be changed: ${change.refused}` })];
  // A line of the brief is Markdown: shown here as plain words.
  const plain = (text) => String(text ?? "").replace(/\*\*|__|`/g, "");
  return change.lines.map((given) => {
    const line = { was: plain(given.was), now: plain(given.now) };
    const words = !line.was ? "Added to the brief: " : line.now ? "Changed the brief: " : "Took out of the brief: ";
    return h("li", {}, words, line.was && h("del", { text: line.was }), line.was && line.now ? " " : null, line.now, change.undone && h("span", { class: "muted", text: ", undone" }));
  });
}
export function briefChangeActs(app, message) {
  const change = message.briefChange;
  if (!change?.id) return null;
  return h(
    "div",
    { class: "reply-meta" },
    !change.undone && h("button", { type: "button", class: "text-btn given-link", onclick: () => done(app, "undoBrief", { briefId: change.id }, "The brief is as it was before.") }, "Undo the brief change"),
    h("button", { type: "button", class: "text-btn given-link", onclick: () => app.showTab("brief") }, "Open the brief"),
  );
}
const WORTH_WORDS = { brainstorm: "You took it to Brainstorm.", build: "You said: just build it.", later: "You said: not now." };
export function worthCard(app, message) {
  const worth = message.worth;
  if (!worth) return null;
  if (worth.answer) return h("p", { class: "said-note", text: WORTH_WORDS[worth.answer] ?? "" });
  const answer = (value) => () => done(app, "answerWorth", { messageId: message.id, answer: value });
  return h(
    "div",
    { class: "ask-card inside" },
    askHead(message.authorLabel ? `${message.authorLabel} suggests` : "A suggestion", "Worth talking through before anyone builds it"),
    h("p", { text: worth.why }),
    h(
      "div",
      { class: "ask-acts" },
      h("button", { type: "button", class: "pick-btn", onclick: answer("brainstorm") }, "Take it to Brainstorm"),
      h("button", { type: "button", class: "pick-btn", onclick: answer("later") }, "Not now"),
      // Only a team that works can be told to go on with it.
      app.state.view.current.plan?.build?.open === true && h("button", { type: "button", class: "pick-btn", onclick: answer("build") }, "Just build it"),
    ),
  );
}
