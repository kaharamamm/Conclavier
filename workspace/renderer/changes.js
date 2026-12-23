// The changes an AI asked the app for in its answer (H6, D229 to D235): one
// list under the answer with Undo for all or one line, a card for each change
// that asks, and a line when the lead learned something from the person.
//
// The page names a change by its id and says yes, no or undo; what it is and
// what undoing it takes are the main process's. A yes or a no is a real press
// of the pointer on a card that has been on screen for a second. Every
// control here is made once and kept while it is shown; what changes around
// it is brought up to date in place.

import { writeBrief } from "./brainstorm.js";
import { $, askHead, h, icon, replace, tableOf } from "./dom.js";
import { seenEnough } from "./seen.js";

// The answer as the person reads it: the block of changes is the app's, not theirs to read.
const BLOCK = /(^|\n)[ \t]*(?:\*\*)?\[(?:Conclavier|Hermesona) changes\](?:\*\*)?[ \t]*(\r?\n|$)/;
export function shownText(text) {
  const value = String(text ?? "");
  const match = BLOCK.exec(value);
  return match ? value.slice(0, match.index + match[1].length).replace(/\s+$/, "") : value;
}

const ICON = { suggest_upgrade: "spark", move_chat: "to", archive_chat: "folder", restore_chat: "folder", archive_project: "folder", restore_project: "folder", new_project: "plus", link_folder: "folder", rename_chat: "file", rename_project: "file", skill_on: "skill", skill_off: "skill", update_skill: "skill", set_mode: "gear", set_model: "gear", set_effort: "gear", set_account: "gear", stand_ins: "gear", add_to_team: "chat", remove_from_team: "chat", set_lead: "chat", add_program: "plus" };
const STATE_WORDS = { undone: "Undone", failed: "Not made", refused: "Refused", declined: "You said no", making: "Adding it\u{2026}" };
const YES_WORDS = { add_rule: "Keep the rule", change_rule: "Change it", forget_rule: "Forget it", link_folder: "Link it", set_account: "Use it", stand_ins: "Yes", add_program: "Add it" };
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

const boxes = new Map();
const lines = new Map();
const asks = new Map();
const learnt = new Map();
const openGroups = new Set();

const keep = (map, key, make) => {
  if (!map.has(key)) map.set(key, make());
  return map.get(key);
};

// Everything under one answer, in order: the list, what was learned, the asks.
export function changesNodes(app, message) {
  const changes = message.changes;
  if (!changes || changes.items.length === 0) return [];
  // What a service was asked to make is shown on its own: its card, what it
  // is making, and what it made (H6, Services).
  // A suggested upgrade the person said no to is forgotten (D301): it leaves no line.
  const settled = changes.items.filter((item) => item.state !== "asking" && item.do !== "make" && !(["suggest_upgrade", "suggest_team"].includes(item.do) && item.state === "declined"));
  const waiting = changes.items.filter((item) => item.state === "asking");
  const out = [];
  if (settled.length > 0) out.push(listBox(app, message.id, settled));
  for (const item of changes.items.filter((one) => one.do === "make" && one.state !== "asking")) out.push(madeNode(app, item));
  for (const item of changes.items.filter((one) => one.learnt)) out.push(learntLine(app, item));
  const batch = waiting.filter((item) => item.batch);
  if (batch.length > 0) out.push(batchCard(app, message.id, batch));
  for (const item of waiting.filter((one) => !one.batch)) out.push(item.do === "suggest_team" && item.card ? teamAsk(app, item) : item.do === "suggest_upgrade" && item.card ? upgradeAsk(app, item) : item.card ? makeCard(app, item) : askCard(app, item));
  return out;
}

// ---- a make: asked with its cost, then made, then played or saved ------------------------------
const KIND_ICON = { audio: "sound", image: "image", video: "film", "3d model": "cube", file: "file" };
const num = (n) => Number(n).toLocaleString("en-US");
const made = new Map();
const players = new Map();

function makeCard(app, item) {
  const card = keep(asks, item.id, () =>
    h(
      "div",
      { class: "ask-card change-ask make-card", dataset: { change: item.id } },
      askHead(`${item.by} asks you`),
      h("div", { class: "prompt" }),
      h("dl", { class: "what" }),
      h("p", { class: "ask-why" }),
      h(
        "div",
        { class: "ask-acts" },
        h("button", { type: "button", class: "primary", disabled: true, onclick: (event) => answer(app, item.id, true, event) }, "Make it"),
        h("button", { type: "button", class: "quiet-btn", disabled: true, onclick: (event) => answer(app, item.id, false, event) }, "No"),
        h("span", { class: "cost" }),
        h("small", { class: "ask-note" }),
      ),
    ),
  );
  const { card: what, ask } = item;
  $(".ask-title", card).textContent = `Make ${what.words} with ${what.service}?`;
  $(".pill", card).textContent = ask.pill;
  const long = what.fields.find((field) => field.long);
  $(".prompt", card).textContent = long?.value ?? "";
  $(".prompt", card).hidden = !long;
  replace($(".what", card), what.fields.filter((field) => field !== long).flatMap((field) => [h("dt", { text: field.name.replace(/^./, (c) => c.toUpperCase()) }), h("dd", { text: field.value })]), h("dt", { text: "Goes to" }), h("dd", { text: "This chat\u{2019}s Files & media" }));
  $(".ask-why", card).textContent = ask.note ?? "";
  $(".ask-why", card).hidden = !ask.note;
  replace($(".cost", card), what.estimate === null ? [h("span", { class: "chip warn", text: "cost not known" }), " this service does not say what it costs"] : ["about ", h("b", { text: `${num(what.estimate)} credits` }), what.left === null ? ", credits left not read yet" : `, ${num(what.left)} left`]);
  arm(card, item.id);
  return card;
}

// ---- an upgrade for Conclavier, suggested by the lead (D301) -------------------------------------
// A team for a big job, suggested in a chat with one AI (H8, D358): the
// person's yes chooses who builds it, and the brief is written from this chat.
function teamAsk(app, item) {
  const card = keep(asks, item.id, () =>
    h(
      "div",
      { class: "ask-card change-ask team-ask", dataset: { change: item.id } },
      askHead(`${item.by} suggests`, "This looks like a team job"),
      h("p", { class: "why" }),
      h("p", { class: "who" }),
      h("p", { class: "next" }),
      h(
        "div",
        { class: "acts ask-acts" },
        h("button", { type: "button", class: "primary", disabled: true, onclick: async (event) => {
          const conversationId = app.state.view.current?.conversation?.id;
          if (await answer(app, item.id, true, event)) await writeBrief(app, conversationId);
        } }, "Set up the team"),
        h("button", { type: "button", class: "quiet-btn", disabled: true, onclick: (event) => answer(app, item.id, false, event) }, "Keep it in this chat"),
        h("small", { class: "ask-note" }),
      ),
    ),
  );
  $(".why", card).textContent = item.card.why;
  $(".who", card).textContent = item.card.who;
  arm(card, item.id);
  return card;
}

function upgradeAsk(app, item) {
  const card = keep(asks, item.id, () =>
    h(
      "div",
      { class: "ask-card change-ask upgrade-ask", dataset: { change: item.id } },
      askHead(`${item.by} suggests`, "An upgrade for Conclavier"),
      h("p", { class: "prompt" }, h("b"), " ", h("span")),
      h(
        "div",
        { class: "ask-acts" },
        h("button", { type: "button", class: "primary", disabled: true, onclick: (event) => answer(app, item.id, true, event) }, "Start the upgrade"),
        h("button", { type: "button", class: "quiet-btn", disabled: true, onclick: (event) => answer(app, item.id, false, event) }, "Not now"),
        h("small", { class: "ask-note" }),
      ),
    ),
  );
    $(".prompt b", card).textContent = item.card.what;
  $(".prompt span", card).textContent = item.card.why;
  $(".ask-note", card).textContent = `Runs in ${item.card.project}, uses your plans`;
  arm(card, item.id);
  return card;
}

function madeNode(app, item) {
  const what = item.card ?? { service: "The service", words: "it", kind: "file", fields: [] };
  if (item.state === "making") {
    const line = keep(made, `${item.id}:making`, () => h("p", { class: "making", role: "status" }, h("span", { class: "spinner", "aria-hidden": "true" }), h("span", { class: "text" })));
    // Waiting its turn behind another make of the same service says so; the
    // time moves on once a second (tickLive), so a long job never looks stuck.
    const text = $(".text", line);
    const words = item.doing === "waiting for the one before" ? `${what.service} will make ${what.words} after the one before it` : `${what.service} is making ${what.words}${item.doing && item.doing !== "asked" && item.doing !== "making" ? `, ${item.doing}` : ""}`;
    text.dataset.words = words;
    if (item.since) text.dataset.since = item.since;
    if (!text.textContent.startsWith(words)) text.textContent = words;
    return line;
  }
  if (item.state !== "done") {
    const box = keep(made, `${item.id}:${item.state}`, () => h("div", { class: "refused" }, h("b"), h("p")));
    $("b", box).textContent = item.notFetched ? "Made, but the file was not fetched" : { declined: "You said no", refused: "Refused", unknown: "Not known whether it was made", failed: "Not made" }[item.state] ?? "Not made";
    $("p", box).textContent = `${what.service}, ${what.words}${item.why ? `: ${item.why}` : "."}${item.takes.length ? ` ${item.takes.length} file${item.takes.length === 1 ? " was" : "s were"} kept in Files & media.` : ""}`;
    return box;
  }
  const box = keep(made, `${item.id}:done`, () => h("div", { class: "takes" }, h("div", { class: "takes-head" }, icon(KIND_ICON[what.kind] ?? "file", "icon"), h("b"), h("span", { class: "muted" })), h("ul"), h("div", { class: "takes-foot" })));
  const lead = what.fields.find((field) => field.long)?.value ?? what.words;
  const label = lead.length > 48 ? `${lead.slice(0, 47)}\u{2026}` : lead;
  const unit = what.kind === "audio" ? ["take", "takes"] : ["file", "files"];
  $(".takes-head b", box).textContent = `${label.replace(/^./, (c) => c.toUpperCase())}, ${item.takes.length} ${item.takes.length === 1 ? unit[0] : unit[1]}`;
  $(".takes-head .muted", box).textContent = `${what.service}, ${what.words}`;
  replace($("ul", box), item.takes.map((take, index) => takeRow(app, take, index, item.takes.length)));
  replace($(".takes-foot", box), item.took !== null && h("span", { text: `Took ${num(item.took)} credits` }), what.free && h("span", { class: "tag", text: "Free plan: not for commercial use" }));
  $(".takes-foot", box).hidden = item.took === null && !what.free;
  return box;
}

function takeRow(app, take, index, count) {
  const save = (event) => event.isTrusted && app.act("saveMadeFile", { assetId: take.id }, { silent: true }).then((reply) => reply.ok || reply.code === "cancelled" || app.toast(reply.message));
  if (take.mediaKind !== "audio") {
    return keep(made, `row:${take.id}`, () =>
      h("li", { class: "take file" }, take.mediaKind === "image" ? h("img", { class: "take-img", src: take.url, alt: "" }) : h("span", { class: "play" }, icon(take.mediaKind === "video" ? "film" : "cube", "")), h("span", { class: "name", text: take.name }), h("span", { text: sizeOf(take.size) }), h("button", { type: "button", class: "link", onclick: save }, "Save\u{2026}")),
    );
  }
  // One sound plays at a time; the bar follows it.
  return keep(made, `row:${take.id}`, () => {
    const audio = new Audio(take.url);
    audio.preload = "metadata";
    const button = h("button", { type: "button", class: "play", "aria-label": "Play" }, icon("icon-play", ""));
    const bar = h("span", { class: "bar" }, h("i"));
    const time = h("span", { class: "time" });
    const draw = () => {
      const playing = !audio.paused && !audio.ended;
      replace(button, icon(playing ? "icon-pause" : "icon-play", ""));
      button.setAttribute("aria-label", playing ? "Pause" : "Play");
      bar.firstChild.style.width = `${audio.duration ? Math.round((audio.currentTime / audio.duration) * 100) : 0}%`;
      time.textContent = Number.isFinite(audio.duration) ? `${audio.duration < 10 ? audio.duration.toFixed(1) : Math.round(audio.duration)} s` : "";
    };
    for (const name of ["play", "pause", "ended", "timeupdate", "loadedmetadata"]) audio.addEventListener(name, draw);
    button.addEventListener("click", (event) => {
      if (!event.isTrusted) return;
      if (audio.paused) {
        for (const [id, other] of players) if (id !== take.id) other.pause();
        audio.play().catch(() => app.toast("It could not be played here: save it and open it."));
      } else audio.pause();
    });
    players.set(take.id, audio);
    return h("li", { class: "take" }, button, h("span", { class: "name", text: count > 1 ? `Take ${index + 1}` : "Play" }), bar, time, h("button", { type: "button", class: "link", onclick: save }, "Save\u{2026}"));
  });
}

const sizeOf = (bytes) => (bytes >= 1_048_576 ? `${(bytes / 1_048_576).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`);

// ---- the list, with Undo ---------------------------------------------------------------------
function listBox(app, messageId, items) {
  const box = keep(boxes, messageId, () =>
    h(
      "div",
      { class: "changes", dataset: { changes: messageId } },
      h("div", { class: "changes-head" }, h("b"), h("span", { class: "muted" }), h("button", { type: "button", class: "quiet-btn", onclick: (event) => undoAll(app, messageId, event) }, "Undo all")),
      h("ul"),
      h("p", { class: "changes-note", role: "status" }),
    ),
  );
  const done = items.filter((item) => item.state === "done").length;
  const undone = items.filter((item) => item.state === "undone").length;
  const making = items.filter((item) => item.state === "making").length;
  const not = items.length - done - undone - making;
  $(".changes-head b", box).textContent = done > 0 ? `Changed ${plural(done, "thing")}` : making > 0 ? `Making ${plural(making, "change")}` : undone > 0 ? `Undid ${plural(undone, "change")}` : `${plural(not, "change")} not made`;
  $(".changes-head .muted", box).textContent = [done > 0 && undone > 0 && `${undone} undone`, done + undone > 0 && not > 0 && `${not} not made`].filter(Boolean).join(", ");
  $(".changes-head button", box).hidden = done < 2;
  // Lines in order; a run of the same change to the same place is one line until opened.
  const rows = [];
  for (let index = 0; index < items.length; index += 1) {
    const item = items[index];
    if (item.group && item.groupWords) {
      let end = index;
      while (end + 1 < items.length && items[end + 1].group === item.group) end += 1;
      if (end > index) {
        const members = items.slice(index, end + 1);
        const key = `${messageId}:${item.id}`;
        rows.push(groupLine(app, key, item, members));
        if (openGroups.has(key)) for (const member of members) rows.push(itemLine(app, member, true));
        index = end;
        continue;
      }
    }
    rows.push(itemLine(app, item, false));
  }
  replace($("ul", box), rows);
  return box;
}

function groupLine(app, key, first, members) {
  const line = keep(lines, `group:${key}`, () =>
    h(
      "li",
      { class: "group" },
      icon(ICON[first.do] ?? "check"),
      h("span", { class: "text" }),
      h("button", {
        type: "button",
        class: "link",
        onclick: () => {
          if (openGroups.has(key)) openGroups.delete(key);
          else openGroups.add(key);
          app.render();
        },
      }),
    ),
  );
  $(".text", line).textContent = first.groupWords.replace("{n}", String(members.length));
  $("button", line).textContent = openGroups.has(key) ? "Hide" : "Show";
  return line;
}

function itemLine(app, item, inGroup) {
  const line = keep(lines, item.id, () => h("li", { dataset: { change: item.id } }, icon(ICON[item.do] ?? "check"), h("span", { class: "text" }), h("button", { type: "button", class: "link", onclick: (event) => undoOne(app, item.id, event) }, "Undo"), h("small", { class: "state" })));
  line.classList.toggle("inner", inGroup);
  line.classList.toggle("undone", item.state === "undone");
  $(".text", line).textContent = item.state === "refused" || item.state === "failed" ? `${item.words}: ${item.why ?? ""}` : item.state === "making" ? item.words.replace(/^Added/, "Adding") : item.words;
  $("button", line).hidden = item.state !== "done";
  $(".state", line).textContent = STATE_WORDS[item.state] ?? "";
  $(".state", line).hidden = item.state === "done";
  return line;
}

async function undoOne(app, changeId, event) {
  if (!event.isTrusted || event.detail < 1) return;
  const button = event.currentTarget;
  button.disabled = true;
  const reply = await app.act("undoChange", { changeId }, { silent: true });
  button.disabled = false;
  const box = button.closest(".changes");
  if (box) $(".changes-note", box).textContent = reply.ok ? "" : reply.message;
}

async function undoAll(app, messageId, event) {
  if (!event.isTrusted || event.detail < 1) return;
  const button = event.currentTarget;
  button.disabled = true;
  const reply = await app.act("undoChanges", { messageId }, { silent: true });
  button.disabled = false;
  const box = button.closest(".changes");
  if (box) $(".changes-note", box).textContent = reply.ok ? (reply.result?.message ?? "") : reply.message;
}

// ---- what the lead learned, said once in the chat ---------------------------------------------
function learntLine(app, item) {
  const line = keep(learnt, item.id, () => h("p", { class: "learnt" }, icon(item.learnt === "does" ? "check" : "undo"), h("span", { class: "text" }), h("button", { type: "button", class: "link", onclick: () => app.openLeadSettings() }, "Change in Settings")));
  line.classList.toggle("back", item.learnt === "asks");
  const kind = (item.kindWords ?? "this kind of change").replace(/^./, (c) => c.toLowerCase());
  $(".text", line).textContent = item.learnt === "does" ? `You said yes 3 times in a row. ${item.by} now does this by itself and shows it with Undo: ${kind}.` : `You undid it, so ${item.by} asks you again before it does this: ${kind}.`;
  return line;
}

// ---- a change that asks -------------------------------------------------------------------------
function askCard(app, item) {
  const card = keep(asks, item.id, () =>
    h(
      "div",
      { class: "ask-card change-ask", dataset: { change: item.id } },
      askHead(`${item.by} asks you`),
      h("div", { class: "rule-text" }),
      h("div", { class: "exact" }),
      h("p", { class: "ask-why" }),
      h(
        "div",
        { class: "ask-acts" },
        h("button", { type: "button", class: "primary", disabled: true, onclick: (event) => answer(app, item.id, true, event) }, YES_WORDS[item.do] ?? "Yes, do it"),
        h("button", { type: "button", class: "quiet-btn", disabled: true, onclick: (event) => answer(app, item.id, false, event) }, "No"),
        h("small", { class: "ask-note" }, h("span", { class: "progress" }), h("span", { class: "words" })),
      ),
    ),
  );
  const ask = item.ask;
  $(".ask-title", card).textContent = ask.title;
  $(".pill", card).textContent = ask.pill;
  $(".rule-text", card).textContent = ask.quote ? (ask.exact ?? "") : "";
  $(".rule-text", card).hidden = !ask.quote || !ask.exact;
  $(".exact", card).textContent = !ask.quote ? (ask.exact ?? "") : "";
  $(".exact", card).hidden = ask.quote || !ask.exact;
  $(".ask-why", card).textContent = ask.note ?? "";
  $(".ask-why", card).hidden = !ask.note;
  const progress = $(".progress", card);
  if (ask.yeses === null) replace(progress);
  else replace(progress, "Yeses in a row ", h("span", { class: "progress-dots" }, Array.from({ length: ask.of }, (_, index) => h("i", { class: index < ask.yeses ? "on" : "" }))), ", ");
  $(".words", card).textContent = ask.yeses === null ? "" : ask.learnWords ?? "";
  arm(card, item.id);
  return card;
}

function batchCard(app, messageId, items) {
  const card = keep(asks, `batch:${messageId}`, () =>
    h(
      "div",
      { class: "ask-card change-ask", dataset: { batch: messageId } },
      askHead(`${items[0].by} asks you`),
      h("ul", { class: "batch-list" }),
      h(
        "div",
        { class: "ask-acts" },
        h("button", { type: "button", class: "primary", disabled: true, onclick: (event) => answer(app, items[0].id, true, event) }, "Make them"),
        h("button", { type: "button", class: "quiet-btn", disabled: true, onclick: (event) => answer(app, items[0].id, false, event) }, "No"),
        h("small", { class: "ask-note" }),
      ),
    ),
  );
  $(".ask-title", card).textContent = `Make ${items.length} changes at once?`;
  $(".pill", card).textContent = items[0].ask.pill;
  const shown = items.slice(0, 30).map((item) => h("li", { text: item.words }));
  replace($(".batch-list", card), shown, items.length > 30 ? h("li", { class: "muted", text: `and ${items.length - 30} more` }) : null);
  arm(card, `batch:${messageId}`);
  return card;
}

// The card's buttons work once it has been on screen for a second.
function arm(card, key) {
  const ready = seenEnough(key, $(".ask-acts", card), () => arm(card, key));
  for (const button of card.querySelectorAll(".ask-acts button")) button.disabled = !ready || card.dataset.busy === "1";
}

async function answer(app, changeId, yes, event) {
  // A real press of the pointer, and nothing else.
  if (!event.isTrusted || event.detail < 1) return false;
  const card = event.currentTarget.closest(".ask-card");
  card.dataset.busy = "1";
  for (const button of card.querySelectorAll(".ask-acts button")) button.disabled = true;
  const reply = await app.act("answerChange", { changeId, yes }, { silent: true });
  card.dataset.busy = "0";
  if (!reply.ok) {
    // The note's own places stay: the card is filled in again with every redraw.
    const note = $(".ask-note .words", card) ?? $(".ask-note", card);
    if (note) note.textContent = reply.message;
    for (const button of card.querySelectorAll(".ask-acts button")) button.disabled = false;
  }
  return reply.ok && reply.result?.ok !== false;
}

// ---- Settings, The lead: what it does in the app -------------------------------------------------
const NOW_WORDS = { does: "Does it", asks: "Asks", always: "Always asks" };
export function trustTable(app, rows, onChanged = () => {}) {
  if (!rows || rows.length === 0) return null;
  const choice = (row) =>
    row.fixed
      ? null
      : h(
          "select",
          { "aria-label": `Your choice for ${row.words}`, onchange: (event) => pin(app, row.kind, event.target.value, onChanged) },
          h("option", { value: "learn", text: "Let it learn", selected: row.pin === "learn" }),
          h("option", { value: "ask", text: "Always ask", selected: row.pin === "ask" }),
          h("option", { value: "do", text: "Always do", selected: row.pin === "do" }),
        );
  return h(
    "div",
    { class: "trust" },
    h("h3", { class: "own-head", text: "Changes the AIs make in Conclavier" }),
    h("p", { class: "page-lead", text: "Three yeses in a row and it stops asking. One undo or No and it asks again." }),
    tableOf("trust-kinds", ["Change", "Now", "How it got there", "Your choice"], [
      ...rows.map((row) => [h("b", { text: row.words }), row.state === "asks" && row.yeses !== null ? `Asks, ${row.yeses} of ${row.of}` : NOW_WORDS[row.state], h("small", { text: row.how }), choice(row)]),
      [h("b", { text: "Its own limits and tools, files outside, signing in, accounts, deleting for good" }), "Never", h("small", { text: "Fixed" }), null],
    ]),
  );
}

async function pin(app, kind, value, onChanged) {
  const reply = await app.act("setLeadTrust", { kind, pin: value }, { silent: true });
  onChanged();
  const error = $("#leadError");
  if (error) error.textContent = reply.ok ? "" : reply.message;
}
