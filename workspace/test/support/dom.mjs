// A small stand-in for a page, so that the renderer's own modules run in
// plain Node: index.html is read into a tree, app.js is imported on it, and
// events are given to it. It lays nothing out (every size is zero) and
// covers only what the renderer uses. What a real window does, the smoke
// check shows.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { PACKAGE_DIR } from "./helpers.mjs";

const VOID = new Set(["area", "br", "col", "hr", "img", "input", "link", "meta", "source", "use"]);
const camel = (name) => name.replace(/-([a-z])/g, (_, letter) => letter.toUpperCase());
const kebab = (name) => name.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`);

class Target {
  listeners = [];
  addEventListener(type, run, options) {
    const capture = options === true || options?.capture === true;
    if (!this.listeners.some((one) => one.type === type && one.run === run && one.capture === capture)) this.listeners.push({ type, run, capture, once: options?.once === true });
  }
  removeEventListener(type, run) {
    this.listeners = this.listeners.filter((one) => one.type !== type || one.run !== run);
  }
  dispatchEvent(event) {
    const path = [];
    for (let at = this; at; at = at.parentNode) path.push(at);
    event.target = this;
    const tell = (node, wants) => {
      for (const one of [...node.listeners]) {
        if (event.halted || one.type !== event.type || !wants(one)) continue;
        if (one.once) node.listeners = node.listeners.filter((other) => other !== one);
        event.currentTarget = node;
        one.run.call(node, event);
      }
    };
    for (const node of [...path].reverse()) if (!event.stopped) tell(node, (one) => one.capture);
    for (const node of path) if (!event.stopped && (node === this || event.bubbles)) tell(node, (one) => !one.capture);
    // As in a browser: gone as soon as the event has been given out.
    event.currentTarget = null;
    return !event.defaultPrevented;
  }
}

export class FakeEvent {
  constructor(type, init = {}) {
    Object.assign(this, { bubbles: false, isTrusted: false, detail: 0, defaultPrevented: false, stopped: false, halted: false }, init, { type });
  }
  preventDefault() {
    this.defaultPrevented = true;
  }
  stopPropagation() {
    this.stopped = true;
  }
  stopImmediatePropagation() {
    this.stopped = this.halted = true;
  }
}

class FakeNode extends Target {
  parentNode = null;
  childNodes = [];
  get parentElement() {
    return this.parentNode instanceof FakeElement ? this.parentNode : null;
  }
  get firstChild() {
    return this.childNodes[0] ?? null;
  }
  get lastChild() {
    return this.childNodes.at(-1) ?? null;
  }
  get nextSibling() {
    return this.parentNode?.childNodes[this.parentNode.childNodes.indexOf(this) + 1] ?? null;
  }
  get previousSibling() {
    return this.parentNode?.childNodes[this.parentNode.childNodes.indexOf(this) - 1] ?? null;
  }
  get isConnected() {
    for (let at = this; at; at = at.parentNode) if (at === document) return true;
    return false;
  }
  // Only what the page asks: whether the other comes after this one.
  compareDocumentPosition(other) {
    const all = [];
    const walk = (node) => (all.push(node), (node.childNodes ?? []).forEach(walk));
    walk(this.ownerDocument?.body ?? document.body);
    return all.indexOf(other) > all.indexOf(this) ? 4 : 2;
  }
  contains(node) {
    for (let at = node; at; at = at.parentNode) if (at === this) return true;
    return false;
  }
  isEqualNode(other) {
    const attributes = (node) => JSON.stringify([...(node.attributes_ ?? [])].sort());
    return this.nodeType === other.nodeType && this.tagName === other.tagName && this.data === other.data && attributes(this) === attributes(other) && this.childNodes.length === other.childNodes.length && this.childNodes.every((node, index) => node.isEqualNode(other.childNodes[index]));
  }
  remove() {
    if (!this.parentNode) return;
    const active = document.activeElement;
    this.parentNode.childNodes = this.parentNode.childNodes.filter((node) => node !== this);
    this.parentNode = null;
    // Taken out of the page, an element loses the focus.
    if (active !== document.body && this.contains(active)) document.active = null;
  }
  insertAt(index, nodes) {
    const made = nodes.map((node) => (node instanceof FakeNode ? node : new FakeText(String(node))));
    const before = this.childNodes[index] ?? null;
    for (const node of made) node.remove();
    const at = before && this.childNodes.includes(before) ? this.childNodes.indexOf(before) : this.childNodes.length;
    this.childNodes.splice(at, 0, ...made);
    for (const node of made) node.parentNode = this;
  }
  append(...nodes) {
    this.insertAt(this.childNodes.length, nodes);
  }
  appendChild(node) {
    this.append(node);
    return node;
  }
  prepend(...nodes) {
    this.insertAt(0, nodes);
  }
  insertBefore(node, before) {
    this.insertAt(before ? this.childNodes.indexOf(before) : this.childNodes.length, [node]);
    return node;
  }
  before(...nodes) {
    this.parentNode.insertAt(this.parentNode.childNodes.indexOf(this), nodes);
  }
  after(...nodes) {
    this.parentNode.insertAt(this.parentNode.childNodes.indexOf(this) + 1, nodes);
  }
  replaceWith(...nodes) {
    this.after(...nodes);
    this.remove();
  }
  replaceChildren(...nodes) {
    for (const node of [...this.childNodes]) node.remove();
    this.append(...nodes);
  }
  get children() {
    return this.childNodes.filter((node) => node instanceof FakeElement);
  }
  get firstElementChild() {
    return this.children[0] ?? null;
  }
  get lastElementChild() {
    return this.children.at(-1) ?? null;
  }
  get textContent() {
    return this.childNodes.map((node) => node.textContent).join("");
  }
  set textContent(text) {
    this.replaceChildren(...(String(text ?? "") === "" ? [] : [new FakeText(String(text))]));
  }
  querySelectorAll(selector) {
    const wanted = parse(selector);
    const found = [];
    const walk = (node) => {
      for (const child of node.children) {
        if (wanted.some((parts) => fits(child, parts))) found.push(child);
        walk(child);
      }
    };
    walk(this);
    return found;
  }
  querySelector(selector) {
    return this.querySelectorAll(selector)[0] ?? null;
  }
}

class FakeText extends FakeNode {
  nodeType = 3;
  constructor(data) {
    super();
    this.data = data;
  }
  get nodeValue() {
    return this.data;
  }
  set nodeValue(data) {
    this.data = data;
  }
  get length() {
    return this.data.length;
  }
  appendData(more) {
    this.data += more;
  }
  get textContent() {
    return this.data;
  }
  set textContent(text) {
    this.data = String(text);
  }
}

class FakeElement extends FakeNode {
  nodeType = 1;
  attributes_ = new Map();
  style = { cssText: "", setProperty() {}, removeProperty() {} };
  scrollTop = 0;
  scrollLeft = 0;
  scrollHeight = 0;
  clientHeight = 0;
  clientWidth = 0;
  offsetWidth = 0;
  offsetHeight = 0;
  value_ = null;
  constructor(tag) {
    super();
    this.localName = tag.toLowerCase();
    this.tagName = tag.toUpperCase();
    const element = this;
    this.dataset = new Proxy(
      {},
      {
        get: (_, key) => (typeof key === "string" ? (element.getAttribute(`data-${kebab(key)}`) ?? undefined) : undefined),
        set: (_, key, value) => (element.setAttribute(`data-${kebab(key)}`, String(value)), true),
        deleteProperty: (_, key) => (element.removeAttribute(`data-${kebab(key)}`), true),
        has: (_, key) => element.hasAttribute(`data-${kebab(String(key))}`),
        ownKeys: () => element.getAttributeNames().filter((name) => name.startsWith("data-")).map((name) => camel(name.slice(5))),
        getOwnPropertyDescriptor: () => ({ enumerable: true, configurable: true }),
      },
    );
    this.classList = {
      list: () => this.className.split(/\s+/).filter(Boolean),
      contains: (name) => this.classList.list().includes(name),
      add: (...names) => (this.className = [...new Set([...this.classList.list(), ...names])].join(" ")),
      remove: (...names) => (this.className = this.classList.list().filter((name) => !names.includes(name)).join(" ")),
      toggle: (name, on = !this.classList.contains(name)) => (on ? this.classList.add(name) : this.classList.remove(name), on),
    };
  }
  // The element alone, as the renderer asks for it.
  cloneNode() {
    const made = new FakeElement(this.localName);
    for (const [name, value] of this.attributes_) made.setAttribute(name, value);
    return made;
  }
  getAttribute(name) {
    return this.attributes_.get(name) ?? null;
  }
  setAttribute(name, value) {
    this.attributes_.set(name, String(value));
  }
  removeAttribute(name) {
    this.attributes_.delete(name);
  }
  hasAttribute(name) {
    return this.attributes_.has(name);
  }
  toggleAttribute(name, on = !this.hasAttribute(name)) {
    if (on) this.setAttribute(name, "");
    else this.removeAttribute(name);
    return on;
  }
  getAttributeNames() {
    return [...this.attributes_.keys()];
  }
  get className() {
    return this.getAttribute("class") ?? "";
  }
  set className(value) {
    this.setAttribute("class", value);
  }
  get options() {
    return this.querySelectorAll("option");
  }
  get selectedOptions() {
    const chosen = this.options.filter((option) => option.selected);
    return chosen.length ? [chosen.at(-1)] : this.options.slice(0, 1);
  }
  get value() {
    if (this.localName === "select") return this.selectedOptions[0]?.value ?? "";
    if (this.localName === "option") return this.getAttribute("value") ?? this.textContent;
    return this.value_ ?? this.getAttribute("value") ?? "";
  }
  set value(value) {
    if (this.localName === "select") for (const option of this.options) option.selected = option.value === String(value);
    else if (this.localName === "option") this.setAttribute("value", value);
    else this.value_ = String(value);
    this.selectionStart = this.selectionEnd = this.value.length;
  }
  selectionStart = 0;
  selectionEnd = 0;
  select() {
    this.setSelectionRange(0, this.value.length);
  }
  setSelectionRange(start, end) {
    this.selectionStart = start;
    this.selectionEnd = end;
  }
  focus() {
    // As in a browser: a control that is off takes no focus.
    if (!this.isConnected || this.disabled || document.activeElement === this) return;
    document.activeElement.blur?.();
    document.active = this;
    this.dispatchEvent(new FakeEvent("focus"));
  }
  blur() {
    if (document.active !== this) return;
    document.active = null;
    this.dispatchEvent(new FakeEvent("blur"));
  }
  matches(selector) {
    return parse(selector).some((parts) => fits(this, parts));
  }
  closest(selector) {
    for (let at = this; at instanceof FakeElement; at = at.parentNode) if (at.matches(selector)) return at;
    return null;
  }
  get previousElementSibling() {
    const all = this.parentNode?.children ?? [];
    return all[all.indexOf(this) - 1] ?? null;
  }
  get nextElementSibling() {
    const all = this.parentNode?.children ?? [];
    return all[all.indexOf(this) + 1] ?? null;
  }
  getBoundingClientRect() {
    return { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0, x: 0, y: 0 };
  }
  // Seen where nothing around it is hidden; the test page has no style sheets.
  checkVisibility() {
    if (!this.isConnected) return false;
    for (let at = this; at; at = at.parentNode) if (at.hidden === true) return false;
    return true;
  }
  getClientRects() {
    return [];
  }
  scrollIntoView() {}
  setPointerCapture() {}
  showModal() {
    this.open = true;
    this.dispatchEvent(new FakeEvent("toggle", { newState: "open", oldState: "closed" }));
  }
  close(value) {
    if (!this.open) return;
    if (value !== undefined) this.returnValue = value;
    this.open = false;
    this.dispatchEvent(new FakeEvent("toggle", { newState: "closed", oldState: "open" }));
    this.dispatchEvent(new FakeEvent("close"));
  }
  // What is in the top layer, newest last, as far as a popover asks.
  showPopover() {
    document.top.push(this);
  }
  hidePopover() {
    document.top = document.top.filter((node) => node !== this);
  }
  click() {
    this.dispatchEvent(new FakeEvent("click", { bubbles: true }));
  }
}
for (const name of ["hidden", "disabled", "checked", "open", "selected", "readOnly", "multiple", "inert"]) {
  const attribute = name.toLowerCase();
  Object.defineProperty(FakeElement.prototype, name, {
    get() {
      return this.hasAttribute(attribute);
    },
    set(on) {
      this.toggleAttribute(attribute, Boolean(on));
    },
  });
}
for (const name of ["id", "title", "type", "placeholder", "src", "alt", "href", "name", "popover"]) {
  Object.defineProperty(FakeElement.prototype, name, {
    get() {
      return this.getAttribute(name) ?? "";
    },
    set(value) {
      this.setAttribute(name, value);
    },
  });
}

// ---- selectors: tag, #id, .class, [attribute], :not(), :nth-child(), " ", ">", "~", "," ------
const known = new Map();
function parse(selector) {
  if (!known.has(selector)) {
    const outside = (text, split) => {
      const parts = [""];
      let depth = 0;
      let quote = null;
      for (const c of text) {
        if (quote) quote = c === quote ? null : quote;
        else if (c === '"' || c === "'") quote = c;
        else if (c === "(" || c === "[") depth += 1;
        else if (c === ")" || c === "]") depth -= 1;
        if (depth === 0 && !quote && split.test(c)) parts.push(c.trim(), "");
        else parts[parts.length - 1] += c;
      }
      return parts;
    };
    known.set(
      selector,
      outside(selector, /,/)
        .filter((part) => part !== "," && part.trim())
        .map((part) => outside(part.trim().replace(/\s*([>~])\s*/g, "$1"), /[\s>~]/)),
    );
  }
  return known.get(selector);
}
function fits(node, parts) {
  if (!simple(node, parts.at(-1))) return false;
  if (parts.length === 1) return true;
  const rest = parts.slice(0, -2);
  const how = parts.at(-2);
  if (how === ">") return node.parentNode instanceof FakeElement && fits(node.parentNode, rest);
  if (how === "~") return node.parentNode.children.slice(0, node.parentNode.children.indexOf(node)).some((one) => fits(one, rest));
  for (let at = node.parentNode; at instanceof FakeElement; at = at.parentNode) if (fits(at, rest)) return true;
  return false;
}
function simple(node, text) {
  let rest = text;
  while (rest) {
    const part = /^(\*|[a-z][\w-]*)|^#([\w-]+)|^\.([\w-]+)|^\[([\w-]+)(?:=(?:"([^"]*)"|'([^']*)'|([^\]]*)))?\]|^:not\(([^)]*)\)|^:nth-child\((\d+)\)/i.exec(rest);
    if (!part) throw new Error(`The stand-in page does not know the selector ${text}`);
    rest = rest.slice(part[0].length);
    const [, tag, id, name, attribute, a, b, c, not, nth] = part;
    if (tag && tag !== "*" && node.localName !== tag.toLowerCase()) return false;
    if (id && node.id !== id) return false;
    if (name && !node.classList.contains(name)) return false;
    if (attribute && !node.hasAttribute(attribute)) return false;
    if (attribute && (a ?? b ?? c) !== undefined && node.getAttribute(attribute) !== (a ?? b ?? c)) return false;
    if (not && node.matches(not)) return false;
    if (nth && node.parentNode.children.indexOf(node) !== Number(nth) - 1) return false;
  }
  return true;
}

// ---- the page itself -----------------------------------------------------------------------
const plain = (text) => text.replace(/&#x([0-9a-f]+);/gi, (_, code) => String.fromCodePoint(parseInt(code, 16))).replace(/&#(\d+);/g, (_, code) => String.fromCodePoint(Number(code))).replace(/&(lt|gt|quot|nbsp|amp);/g, (_, name) => ({ lt: "<", gt: ">", quot: '"', nbsp: String.fromCodePoint(0xa0), amp: "&" })[name]);
function read(html, root) {
  let at = root;
  for (const [, closing, tag, attributes, self, text] of html.replace(/<!--[\s\S]*?-->|<!doctype[^>]*>/gi, "").matchAll(/<(\/?)([a-z][\w-]*)((?:[^>"']|"[^"]*"|'[^']*')*?)(\/?)>|([^<]+)/gi)) {
    if (text !== undefined) {
      if (at !== root) at.append(plain(text));
    } else if (closing) {
      for (let node = at; node !== root; node = node.parentNode)
        if (node.localName === tag.toLowerCase()) {
          at = node.parentNode;
          break;
        }
    } else {
      const node = new FakeElement(tag);
      for (const [, name, a, b, c] of attributes.matchAll(/([^\s=/]+)(?:=(?:"([^"]*)"|'([^']*)'|([^\s"']+)))?/g)) node.setAttribute(name, plain(a ?? b ?? c ?? ""));
      at.append(node);
      if (!self && !VOID.has(node.localName)) at = node;
    }
  }
}

class FakeDocument extends FakeNode {
  active = null;
  top = [];
  createElement(tag) {
    return new FakeElement(tag);
  }
  createElementNS(_, tag) {
    return new FakeElement(tag);
  }
  createTextNode(text) {
    return new FakeText(String(text));
  }
  get documentElement() {
    return this.children[0];
  }
  get body() {
    return this.querySelector("body");
  }
  get activeElement() {
    return this.active?.isConnected ? this.active : this.body;
  }
  getSelection() {
    return globalThis.getSelection();
  }
}

const realInterval = globalThis.setInterval;
// Puts a page in place of the one before. `workspace` answers the page's
// named actions, as preload.cjs does; one it does not name answers `{ ok: true }`.
export function openPage(workspace = {}) {
  const page = new FakeDocument();
  const windowTarget = new Target();
  const calls = [];
  const nothing = class {
    observe() {}
    disconnect() {}
  };
  const globals = {
    document: page,
    Node: FakeNode,
    Element: FakeElement,
    Event: FakeEvent,
    CustomEvent: FakeEvent,
    MutationObserver: nothing,
    ResizeObserver: nothing,
    innerWidth: 1536,
    innerHeight: 1000,
    CSS: { escape: (text) => String(text) },
    matchMedia: () => ({ matches: false, addEventListener() {} }),
    getSelection: () => ({ isCollapsed: true, rangeCount: 0, removeAllRanges() {} }),
    getComputedStyle: () => ({ getPropertyValue: () => "" }),
    requestAnimationFrame: (run) => setTimeout(run, 0).unref(),
    addEventListener: (...args) => windowTarget.addEventListener(...args),
    removeEventListener: (...args) => windowTarget.removeEventListener(...args),
    dispatchEvent: (event) => windowTarget.dispatchEvent(event),
  };
  for (const [name, value] of Object.entries(globals)) Object.defineProperty(globalThis, name, { value, writable: true, configurable: true });
  globalThis.window = globalThis;
  // The page's clock does not keep a test's program open.
  globalThis.setInterval = (run, ms) => realInterval(run, ms).unref();
  globalThis.workspace = new Proxy(workspace, {
    get: (own, name) => async (input) => {
      calls.push({ name, input });
      return own[name] ? own[name](input) : { ok: true, result: {} };
    },
  });
  read(readFileSync(join(PACKAGE_DIR, "renderer", "index.html"), "utf8"), page);
  return { document: page, calls, $: (selector) => page.querySelector(selector), $$: (selector) => page.querySelectorAll(selector) };
}

// A real press of the pointer, or a key, as a person makes one.
export function press(node) {
  if (!node) throw new Error("There is nothing there to press");
  if (node.disabled) return false;
  node.dispatchEvent(new FakeEvent("click", { bubbles: true, isTrusted: true, detail: 1 }));
  return true;
}
export function type(node, text) {
  node.value = text;
  node.dispatchEvent(new FakeEvent("input", { bubbles: true, isTrusted: true }));
}
export const key = (node, name, more = {}) => node.dispatchEvent(new FakeEvent("keydown", { bubbles: true, isTrusted: true, key: name, ...more }));
export const settled = async (times = 6) => {
  for (let n = 0; n < times; n += 1) await new Promise((done) => setTimeout(done, 0));
};
