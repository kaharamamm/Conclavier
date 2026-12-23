// How long a card that asks has been in sight. A decision is a press on a
// card that has been on screen for a second: the second is counted only while
// the card's buttons can be seen, and starts again when they were gone (a
// page over the chat, another place, scrolled away).

import { h } from "./dom.js";

export const VISIBLE_MS = 1_000;
const sights = new Map();

export function inSight(node) {
  if (!node.checkVisibility()) return false;
  const at = node.getBoundingClientRect();
  if (at.bottom < 0 || at.top > innerHeight) return false;
  const box = node.closest("#scroll, #whole, #pageBody")?.getBoundingClientRect();
  return !box || (at.bottom >= box.top && at.top <= box.bottom);
}

// Whether what `key` names has been seen long enough in `node`. Until then
// `again` is called to look once more; one look waits at a time for each key.
export function seenEnough(key, node, again = null) {
  const one = sights.get(key) ?? { at: null, timer: 0, lost: 0 };
  sights.set(key, one);
  // A card that is only being made is not in the page yet: what is known stays.
  if (node.isConnected) {
    one.lost = 0;
    if (!inSight(node)) one.at = null;
    else one.at ??= Date.now();
  } else one.lost += 1;
  const been = one.at === null ? 0 : Date.now() - one.at;
  if (been >= VISIBLE_MS) return true;
  clearTimeout(one.timer);
  // A card that never came into the page, or left it, is not asked about for ever.
  if (again && one.lost < 40) one.timer = setTimeout(again, one.at === null ? 120 : Math.max(50, VISIBLE_MS - been + 20));
  return false;
}

// A button that takes a press only once it has been in sight for a second.
// `more` may hold a `disabled` of its own, which the second does not lift.
export function waitButton(key, label, primary, onPress, more = {}) {
  const press = (event) => event.isTrusted && event.detail >= 1 && seenEnough(key, button) && onPress(event);
  const button = h("button", { type: "button", class: primary ? "primary" : "quiet-btn", ...more, disabled: true, onclick: press }, label);
  const look = () => {
    if (seenEnough(key, button, look) && button.dataset.busy !== "1" && !more.disabled) button.disabled = false;
  };
  look();
  return button;
}

// Forgets what `mine` picks and `keep` does not hold: gone from the screen,
// it is new when it comes back.
export function unseen(mine, keep = new Set()) {
  for (const [key, one] of sights) {
    if (!mine(key) || keep.has(key)) continue;
    clearTimeout(one.timer);
    sights.delete(key);
  }
}
