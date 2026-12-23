// The parts every screen of the new look is drawn from. The look itself is
// design/h8-redesign/ad.css ("A and D together", D370); screens.css adds what
// the other screens need.
import { ic, sq, bar, person, box, pick, asked, answer, step, NAME, LEFT, MODEL, levels, wide, recent } from "../h8-redesign/ad.mjs";
export { ic, sq, bar, person, box, pick, asked, answer, step, NAME, LEFT, MODEL, levels, wide, recent };

export const mark = (on = ["claude", "chatgpt", "gemini"]) => {
  const at = [["claude", "c1", 3, 3], ["chatgpt", "c2", 12, 3], ["gemini", "c3", 21, 3], ["", "", 3, 12], ["", "", 21, 12], ["", "", 3, 21], ["", "", 12, 21], ["", "", 21, 21]];
  return `<svg class="mark" viewBox="0 0 31 31" aria-hidden="true">${at.map(([w, c, x, y]) => `<rect x="${x}" y="${y}" width="7" height="7" rx="1.75" class="${on.includes(w) ? c : "off"}"/>`).join("")}<circle class="you" cx="15.5" cy="15.5" r="3"/></svg>`;
};
const waits = '<em><i class="wdot"></i></em>';
const busy = (...who) => `<em class="busy">${who.map(sq).join("")}</em>`;
export const PROJECTS = [
  ["Mirror puzzle game", [["pitch", "group", "Pitch"], ["ideas", "brain", "First release", waits], ["beam", "chat", "Light beam reflection"], ["name", "chat", "Name ideas"]]],
  ["Trail map", [["offline", "lead", "Works without internet", waits]], busy("chatgpt")],
  ["Website redesign", []],
  ["Reading notes", []],
];
export const nav = (on, id, icon, words, end = "") => `<div class="nav ${on === id ? "on" : ""}">${ic(icon)}<span>${words}</span>${end}</div>`;
export const side = (on, who, { slim = false, open = "", fresh = false } = {}) => {
  if (slim) return `<nav class="side slim">${mark(who)}<div class="new">${ic("plus", 19)}</div>${[["home", "home"], ["find", "search"], ["proj", "fold"]].map(([id, icon]) => `<div class="nav ${on === id ? "on" : ""}">${ic(icon)}${id === "home" ? '<em class="count">2</em>' : ""}</div>`).join("")}<div class="foot">${["media", "skills", "services", "globe", "settings"].map((n) => `<div class="nav">${ic(n)}</div>`).join("")}</div></nav>`;
  const project = ([name, chats, end = ""]) => {
    const isOpen = open === name || chats.some(([id]) => id === on);
    return `<div class="nav proj ${isOpen ? "open" : ""} ${on === name ? "on" : ""}">${ic(isOpen ? "down" : "right", 14)}${ic(isOpen ? "open" : "fold")}<span>${name}</span>${isOpen ? `<em>${ic("menu", 17)}</em>` : end}</div>${isOpen && chats.length ? `<div class="threads">${chats.map(([id, icon, words, e]) => nav(on, id, icon, words, e)).join("")}</div>` : ""}`;
  };
  return `<nav class="side"><div class="brand">${mark(who)}Conclavier<em>${ic("panel")}</em></div><div class="new">${ic("plus", 19)}New chat</div>
  ${nav(on, "home", "home", "Home", fresh ? "" : '<em class="count">2</em>')}${nav(on, "find", "search", "Find a chat", "<em>Ctrl K</em>")}
  <h3>Projects<em>${ic("plus")}</em></h3>${fresh ? '<div class="nav soft">None yet</div>' : PROJECTS.map(project).join("")}
  ${fresh ? "" : `<h3>Outside projects</h3>${nav(on, "logo", "group", "Logo ideas")}`}
  <div class="foot">${nav(on, "files", "media", "Files")}${nav(on, "skills", "skills", "Skills", fresh ? "" : '<em class="count">1</em>')}${nav(on, "services", "services", "Services")}${nav(on, "tabs", "globe", "Website tabs")}<div class="set">${nav(on, "settings", "settings", "Settings", `<em>${ic("sun", 19)}</em>`)}</div></div></nav>`;
};
export const VIEWS = ["Brief", "Files", "Memory", "Activity"];
export const RUN_VIEWS = ["Plan", "Brief", "Files", "App", "Memory", "Activity"];
const MODES = { chat: "Direct chat", group: "Group chat", brain: "Brainstorm", lead: "Team lead" };
export const top = (title, kind, who, view = "", views = VIEWS) => `<header class="top"><h1>${title}</h1><span class="mode">${ic(kind, 16)}${MODES[kind]}${ic("down", 13)}</span><div class="people">${who.map(person).join("")}</div><div class="views">${views.map((v) => `<span class="${v === view ? "on" : ""}">${v}</span>`).join("")}</div></header>`;
/** A page that is open beside the chat. */
export const beside = (title, head, body, acts = "") => `<aside><div class="head"><h2>${title}</h2>${head}${ic("close", 16)}</div><div class="scroll">${body}</div>${acts ? `<div class="acts">${acts}</div>` : ""}</aside>`;
export const app = (inner, { w = 1440, h = 900, cls = "" } = {}) => `<div class="app AD ${cls}" style="width:${w}px;height:${h}px">${inner}</div>`;
export const chat = ({ on, title, kind, who, view, views, page, body, slim, strip = "", w }) => app(`${side(on, who, { slim })}<main class="${strip ? "striped" : ""}">${strip}${top(title, kind, who, view, views)}${page ? `<div class="beside"><div class="work">${body}</div>${page}</div>` : `<div class="work">${body}</div>`}</main>`, { w, cls: slim ? "slimmed" : "" });
/** A page of its own, in place of a chat. */
export const whole = ({ on, open, title, sub = "", acts = "", body, cls = "" }) => app(`${side(on, undefined, { open })}<main><header class="top"><h1>${title}</h1><span class="soft">${sub}</span><div class="end">${acts}</div></header><div class="whole ${cls}">${body}</div></main>`);
const SECTIONS = ["General", "Your folder", "Memory", "The lead", "What the AIs may use", "Your setup", "Accounts", "Imports", "Voice", "Keyboard", "Your Conclavier"];
export const settings = (on, body) => app(`${side("settings")}<main><header class="top"><h1>Settings</h1></header><div class="settle"><nav>${SECTIONS.map((s) => `<span class="${s === on ? "on" : ""}">${s}</span>`).join("")}</nav><section><h2>${on}</h2>${body}</section></div></main>`);
/** Pieces shown on their own: menus, cards, dialogs. */
export const board = (...pieces) => app(`<div class="board">${pieces.join("")}</div>`, { cls: "loose" });
export const piece = (name, html, w = 430) => `<div class="piece" style="width:${w}px"><small>${name}</small>${html}</div>`;

export const b = (words, kind = "", icon = "") => `<span class="${kind === "bare" ? "quiet" : `edge ${kind}`}">${icon ? ic(icon, 16) : ""}${words}</span>`;
export const sel = (words) => `<span class="edge sel">${words}${ic("down", 13)}</span>`;
export const sw = (on) => `<span class="sw ${on ? "on" : ""}"><i></i></span>`;
export const seg = (list, on) => `<span class="seg">${list.map((x) => `<span class="${x === on ? "on" : ""}">${x}</span>`).join("")}</span>`;
export const inp = (words, ghost = false) => `<span class="inp ${ghost ? "ghost" : ""}">${words}</span>`;
export const area = (words, h = 90) => `<div class="inp area" style="min-height:${h}px"><div>${words}</div></div>`;
export const tick = (on, words, note = "") => `<div class="tick ${on ? "on" : ""}"><i>${on ? ic("check", 13) : ""}</i><span>${words}${note ? `<small>${note}</small>` : ""}</span></div>`;
export const radio = (on, words, note = "") => `<div class="tick round ${on ? "on" : ""}"><i></i><span>${words}${note ? `<small>${note}</small>` : ""}</span></div>`;
export const line = (words, note, ...ends) => `<div class="line"><div><b>${words}</b>${note ? `<small>${note}</small>` : ""}</div><div class="ends">${ends.join("")}</div></div>`;
export const facts = (...rows) => `<dl>${rows.map(([k, v]) => `<dt>${k}</dt><dd>${v}</dd>`).join("")}</dl>`;
export const diff = (...rows) => `<pre class="diff">${rows.map((r) => `<span class="${r[0] === "+" ? "add" : r[0] === "-" ? "cut" : ""}">${r}</span>`).join("")}</pre>`;
/** A card that asks the person. Its answers weigh the same: none is a default. */
export const ask = ({ from, end = "", title, body = "", acts, note = "" }) => `<section class="question"><small>${ic("inbox")}<b>${from}</b><time>${end}</time></small><h2>${title}</h2>${body}<div>${acts.map((a) => pick(a)).join("")}</div>${note ? `<small class="foot-note">${note}</small>` : ""}</section>`;
export const card = ({ title, tag = "", body = "", acts = "" }) => `<section class="card-in"><div class="hd"><b>${title}</b><em>${tag}</em></div>${body}${acts ? `<div class="acts-in">${acts}</div>` : ""}</section>`;
export const dialog = ({ title, body, acts, w = 520 }) => `<section class="dlg" style="width:${w}px"><div class="hd"><h2>${title}</h2>${ic("close", 17)}</div>${body}<div class="acts-in end">${acts}</div></section>`;
export const over = (base, dlg) => base.replace(/<\/main><\/div>$/, `</main><div class="shade">${dlg}</div></div>`);
export const said = (who, body, { note = "", time = "", state = "" } = {}) => `<div class="says"><div class="who">${sq(who)}<b>${NAME[who]}</b><small>${note}</small><time>${time}</time>${state ? `<em>${state}</em>` : ""}</div>${body}</div>`;
export const menu = (...items) => `<div class="menu">${items.map((x) => (x === "-" ? "<hr>" : `<span>${Array.isArray(x) ? `${ic(x[0], 16)}${x[1]}${x[2] ? `<em>${x[2]}</em>` : ""}` : x}</span>`)).join("")}</div>`;
export const thin = (icon, html, end = "") => `<div class="thin">${ic(icon, 16)}<span>${html}</span>${end ? `<em>${end}</em>` : ""}</div>`;
export const table = (cols, head, ...rows) => `<div class="grid-t"><div class="gr gh" style="grid-template-columns:${cols}">${head.map((h) => `<span>${h}</span>`).join("")}</div>${rows.map((r) => `<div class="gr" style="grid-template-columns:${cols}">${r.map((c) => `<span>${c}</span>`).join("")}</div>`).join("")}</div>`;
export const h3 = (words, end = "") => `<h3 class="h">${words}${end ? `<em>${end}</em>` : ""}</h3>`;
export const p = (words) => `<p>${words}</p>`;
export const soft = (words) => `<p class="soft">${words}</p>`;
