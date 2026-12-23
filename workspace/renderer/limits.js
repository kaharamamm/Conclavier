// What each AI's plan says is left (H3, D179, D181): one quiet bar, and a
// card with every window and when it was read. Only what a provider
// reported is shown; nothing reads as full that nobody reported.

import { h, pageZoom, replace } from "./dom.js";
import { clock, limitWords } from "./logic.js";

// One bar. `window` is null when nothing was reported yet.
export function limitBar(window, { emptyNote = "shown after its first answer" } = {}) {
  const words = limitWords(window);
  if (words.kind === "none") {
    return h("div", { class: "limit none" }, h("div", { class: "bar" }), h("div", { class: "words" }, h("span", {}, "Limits, ", h("b", { text: "not reported yet" })), h("span", { text: emptyNote })));
  }
  const fill = h("i");
  fill.style.width = `${words.percent}%`;
  return h(
    "div",
    { class: `limit${words.kind ? ` ${words.kind}` : ""}`, role: "img", "aria-label": `${words.label}: ${words.left}${words.when ? `, ${words.when}` : ""}` },
    h("div", { class: "bar" }, fill),
    h("div", { class: "words" }, h("span", {}, `${words.label}, `, h("b", { text: words.left })), h("span", { text: words.when })),
  );
}

// The card that opens over a seat: every window, and where and when it was read.
let card = null;
let cardFor = null;
export function hideLimitCard() {
  card?.remove();
  card = null;
  cardFor = null;
}
export function showLimitCard(app, anchor, ai) {
  if (!ai?.limits) return;
  if (cardFor !== anchor) hideLimitCard();
  cardFor = anchor;
  const limits = ai.limits;
  const node =
    card ??
    h("div", { class: "limit-card floating", role: "tooltip", onmouseleave: () => hideLimitCard() });
  replace(
    node,
    h("h3", {}, h("span", { class: `avatar small ai-${ai.ai ?? ""}`, "aria-hidden": "true", text: ai.avatar }), ai.label),
    limits.windows.length === 0 ? h("div", { class: "row" }, limitBar(null)) : limits.windows.map((window) => h("div", { class: "row" }, limitBar(window))),
    h("p", { text: limits.spend ? `On your API key: ${limits.spend.about ? "about " : ""}${limits.spend.day} of ${limits.spend.capDay} spent today, ${limits.spend.month} of ${limits.spend.capMonth} this month. Added up from what each answer cost.` : limits.readAt ? `As ${limits.source} reported it at ${clock(limits.readAt)}. Read again after each answer${limits.askable ? " and when you press the bar" : ""}.` : limits.askable ? `Not read yet. Press the bar to ask ${limits.source}.` : `${limits.source} says what is left only with an answer.` }),
  );
  if (!card) {
    card = node;
    document.body.append(card);
  }
  const zoom = pageZoom();
  const at = anchor.getBoundingClientRect();
  const box = { left: at.left / zoom, right: at.right / zoom, top: at.top / zoom };
  const width = 300;
  const before = box.left - width - 10;
  card.style.left = `${before >= 8 ? before : Math.min(innerWidth / zoom - width - 8, box.right + 10)}px`;
  card.style.top = `${Math.max(8, Math.min(innerHeight / zoom - card.offsetHeight - 8, box.top))}px`;
}

export const findAi = (app, connectionId) => (app.state.view.ais ?? []).find((ai) => ai.connectionId === connectionId) ?? null;

