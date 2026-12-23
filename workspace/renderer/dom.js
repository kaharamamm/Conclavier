// Building the page. Everything that comes from the workspace is put on
// screen as text, never as markup: no innerHTML anywhere in the page.

const SVG = "http://www.w3.org/2000/svg";

export const $ = (selector, root = document) => root.querySelector(selector);
export const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];

// h("button", { class: "tab", onclick: fn }, "Label")
export function h(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props ?? {})) {
    if (value === null || value === undefined || value === false) continue;
    if (key === "class") node.className = value;
    else if (key === "text") node.textContent = value;
    else if (key === "dataset") Object.assign(node.dataset, value);
    // The page allows no inline style attribute: a style is set on the element itself.
    else if (key === "style") node.style.cssText = String(value);
    else if (key.startsWith("on") && typeof value === "function") node.addEventListener(key.slice(2), value);
    else if (key === "value" || key === "checked" || key === "disabled" || key === "hidden" || key === "selected") node[key] = value;
    else node.setAttribute(key, value === true ? "" : String(value));
  }
  append(node, children);
  return node;
}

export function append(node, children) {
  for (const child of [children].flat(Infinity)) {
    if (child === null || child === undefined || child === false) continue;
    node.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
  return node;
}

export function replace(node, ...children) {
  node.replaceChildren();
  return append(node, children);
}

// What was being typed in (or was chosen) keeps the focus and its place while
// what is around it is drawn anew: the same node, put back (D362).
export function keepingFocus(draw) {
  const on = document.activeElement;
  const at = on && "selectionStart" in on ? [on.selectionStart, on.selectionEnd] : null;
  const top = on?.scrollTop ?? 0;
  draw();
  if (!on || on === document.activeElement || !on.isConnected) return;
  on.focus({ preventScroll: true });
  if (at && at[0] !== null) on.setSelectionRange(at[0], at[1]);
  on.scrollTop = top;
}

// How much larger the text size makes the page (D362). A place on the screen,
// as the browser measures it, is that much more than the same place in a style.
export const pageZoom = () => document.body.currentCSSZoom || 1;

// Makes a node's children read as the ones given, and leaves every node that
// did not change the one it was: what is selected in it, and how far it is
// scrolled, stay as text is added at its end (D362). For text only: a control
// that is alike keeps doing what it was made for.
export function grow(node, wanted) {
  const have = [...node.childNodes];
  wanted.forEach((want, index) => {
    const now = have[index];
    if (!now) node.append(want);
    else if (now.isEqualNode(want)) return;
    else if (now.nodeType === 3 && want.nodeType === 3) {
      if (want.data.startsWith(now.data)) now.appendData(want.data.slice(now.data.length));
      else now.data = want.data;
    } else if (now.nodeType === 1 && now.tagName === want.tagName && now.cloneNode(false).isEqualNode(want.cloneNode(false))) grow(now, [...want.childNodes]);
    else now.replaceWith(want);
  });
  for (const left of have.slice(wanted.length)) left.remove();
}

// Words the app prepares for the person, who sends them. What waits in the
// box is theirs: the new words go after it, on a line of their own (D362).
export function putWords(words) {
  const box = $("#messageInput");
  const now = box.value;
  if (now.trim() === "") box.value = words;
  else if (!now.trimEnd().endsWith(words.trimEnd())) box.value = `${now}${now.endsWith("\n") ? "" : "\n"}${words}`;
  box.dispatchEvent(new Event("input", { bubbles: true }));
  box.focus();
}

export function icon(name, className = "icon") {
  const svg = document.createElementNS(SVG, "svg");
  svg.setAttribute("class", className || "icon");
  svg.setAttribute("aria-hidden", "true");
  const use = document.createElementNS(SVG, "use");
  use.setAttribute("href", `#${name}`);
  svg.append(use);
  return svg;
}

// The head of a card that waits for the person: who asks, a few words at the
// right, and below them what is asked, in its own line.
export function askHead(who, title = "", pill = "") {
  return [h("div", { class: "ask-head" }, icon("i-inbox"), h("b", { class: "ask-who", text: who }), h("span", { class: "pill", text: pill })), h("h2", { class: "ask-title", text: title })];
}
// Words the record keeps in capitals are shown as a sentence.
export const sentence = (text) => (/[a-z]/.test(text ?? "") ? text : `${String(text ?? "").slice(0, 1)}${String(text ?? "").slice(1).toLowerCase()}`.replace(/\bai\b/g, "AI").replace(/\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)\b/g, (month) => month[0].toUpperCase() + month.slice(1)));

export function svgPath(d, id) {
  const path = document.createElementNS(SVG, "path");
  path.setAttribute("d", d);
  if (id) path.dataset.edge = id;
  return path;
}
export const svgElement = (className) => {
  const svg = document.createElementNS(SVG, "svg");
  svg.setAttribute("class", className);
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("preserveAspectRatio", "none");
  return svg;
};

// ---- the parts of a page of settings (D372) -------------------------------------------------
// A line: what it is, a few words, and what can be done with it.
export const lineOf = (title, small, ...ends) => {
  const shown = ends.flat().filter(Boolean);
  return h("div", { class: "line" }, h("div", {}, typeof title === "string" ? h("b", { text: title }) : title, small && h("small", {}, small)), shown.length > 0 && h("div", { class: "ends" }, shown));
};
// One of a few: [value, words] pairs.
export const segOf = (label, options, value, pick, more = {}) =>
  h("span", { class: "seg", role: "radiogroup", "aria-label": label, ...more }, options.map(([one, words]) => h("button", { type: "button", class: one === value ? "on" : "", role: "radio", "aria-checked": String(one === value), dataset: { value: String(one) }, onclick: () => pick(one) }, words)));
export const switchOf = (on, label, onclick, more = {}) => h("button", { type: "button", class: `toggle${on ? "" : " off"}`, role: "switch", "aria-checked": String(on), "aria-label": label, onclick, ...more });
// Rows under a head, in columns: [head, ...rows], each a list of cells.
export const tableOf = (kind, head, rows) => h("div", { class: `grid-table ${kind}`, role: "table" }, h("div", { class: "head", role: "row" }, head.map((words) => h("span", { role: "columnheader" }, words))), rows.filter(Boolean).map((cells) => h("div", { role: "row" }, cells.map((cell) => h("span", { role: "cell" }, cell)))));
