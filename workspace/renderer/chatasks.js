// What an AI of a chat asks the person (H6, What the AIs may use, D265): a
// press on a website that may spend, send, publish or delete, or a file
// outside the chat's folder. A card answered by a real press of the pointer
// after it has been on screen for a second, once; no keyboard, no default.
// Cards are kept by id and brought up to date, never made anew while shown.

import { $, askHead, h, replace } from "./dom.js";
import { seenEnough } from "./seen.js";

const cards = new Map();

export function chatAskCard(app, ask) {
  let card = cards.get(ask.id);
  if (!card) {
    const site = ask.kind === "site_press" || ask.kind === "program_call";
    card = h(
      "div",
      { class: `ask-card chat-ask${site ? " make-card" : ""}`, dataset: { ask: ask.id } },
      askHead(`${ask.who} asks you`),
      h("dl", { class: "what" }),
      h("div", { class: "exact" }),
      h(
        "div",
        { class: "ask-acts" },
        h("button", { type: "button", class: "primary", disabled: true, onclick: (event) => answer(app, ask.id, true, event) }, ask.kind === "site_press" ? "Press it" : ask.kind === "program_call" ? "Use it once" : "Allow once"),
        h("button", { type: "button", class: "quiet-btn", disabled: true, onclick: (event) => answer(app, ask.id, false, event) }, site ? "No" : "Don\u{2019}t allow"),
        h("small", { class: "ask-note" }),
      ),
    );
    cards.set(ask.id, card);
    // A new question is brought into view once, when it first appears.
    if (ask.state === "open") requestAnimationFrame(() => card.isConnected && card.scrollIntoView({ block: "nearest" }));
  }
  fill(card, ask);
  return card;
}

function fill(card, ask) {
  const open = ask.state === "open";
  const subject = ask.subject ?? {};
  if (ask.kind === "site_press") {
    $(".ask-title", card).textContent = open ? `Press \u{201c}${subject.element}\u{201d} on ${subject.site}?` : `${ask.who} wanted to press \u{201c}${subject.element}\u{201d} on ${subject.site}`;
    replace($(".what", card), h("dt", { text: "Why" }), h("dd", { text: subject.why ? `\u{201c}${subject.why}\u{201d}` : "It did not say." }));
  } else if (ask.kind === "program_call") {
    $(".ask-title", card).textContent = open ? `Use \u{201c}${subject.tool}\u{201d} of ${subject.program}?` : `${ask.who} wanted to use \u{201c}${subject.tool}\u{201d} of ${subject.program}`;
    replace($(".what", card), h("dt", { text: "It sends" }), h("dd", { text: "Everything below, as it is" }));
    // What the tool is given, shown whole: what a press says yes to.
    replace($(".exact", card), h("pre", { text: subject.sends ?? "{}" }));
  } else {
    const count = subject.paths?.length ?? 0;
    $(".ask-title", card).textContent = open ? `${subject.action === "read" ? "Read" : "Change"} ${count === 1 ? "a file" : `${count} files`} outside this chat\u{2019}s folder?` : `${ask.who} wanted to ${subject.action === "read" ? "read" : "change"} ${count === 1 ? "a file" : `${count} files`} outside this chat\u{2019}s folder`;
    replace($(".exact", card), (subject.paths ?? []).map((path) => h("div", { text: path })));
  }
  $(".pill", card).textContent = open
    ? ask.kind === "site_press"
      ? "It may spend or send"
      : ask.kind === "program_call"
        ? subject.own
          ? "It does more than read"
          : "Your rule for this tool"
        : "Outside its folder"
    : ask.state === "allowed"
      ? "Allowed once"
      : ask.state === "withdrawn"
        ? "No longer needed"
        : ask.decidedBy === "app"
          ? "The app said no"
          : "You said no";
  const acts = $(".ask-acts", card);
  acts.hidden = !open;
  card.classList.toggle("decided", !open);
  if (!open) return;
  const ready = seenEnough(ask.id, acts, () => fill(card, ask));
  for (const button of acts.querySelectorAll("button")) button.disabled = !ready || card.dataset.busy === "1";
  $(".ask-note", card).textContent = "Only this, once. Nobody answering in 10 minutes is a no.";
}

async function answer(app, askId, allow, event) {
  // A real press of the pointer, and nothing else.
  if (!event.isTrusted || event.detail < 1) return;
  const card = event.currentTarget.closest(".ask-card");
  card.dataset.busy = "1";
  for (const button of card.querySelectorAll("button")) button.disabled = true;
  const reply = await app.act("answerChatAsk", { askId, allow }, { silent: true });
  if (!reply.ok && reply.code !== "already_decided") app.toast(reply.message);
  card.dataset.busy = "0";
  // Refused, it still waits: its buttons can be pressed again (D362).
  if (!reply.ok) for (const button of card.querySelectorAll("button")) button.disabled = false;
}
