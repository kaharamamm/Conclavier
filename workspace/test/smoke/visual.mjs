// The workspace beside the screens the owner approved (D372).
//
//     npm run visual
//
// It draws two things, in the dark and in the light theme:
//
//   1. the workspace, with a chat of a person's own and then the sample, in a
//      throwaway folder;
//   2. the approved drawings themselves (design/h8-screens/screens.html),
//      drawn by this computer, so that both are drawn with the same fonts;
//
// and holds the workspace to these:
//
//   - the colours of the theme are the drawing's;
//   - the parts of the window's frame sit where the drawing has them;
//   - on every place, no letters are smaller than 12.5 px, and all of them
//     stand out from what is behind them;
//   - at each size the list and the page beside the chat are as they are
//     recorded for it, nothing is scrolled sideways, nothing is cut off, and
//     every control a person needs can be reached;
//   - the page raises no error and no warning.
//
// THE CHECK FAILS, with exit code 1, when anything is not as expected. What is
// expected is in visual-verdict.mjs. Exit code 0 means that nothing at all was
// found.
//
// A size is never measured on trust. After a window is given a size, the
// check waits until the window's content has it, the page itself believes it
// has it, and two readings of the page's layout in a row are the same. Found
// on 14 November 2026: in a window that is not shown, a page can still hold
// the size before last half a second after the window was given a new one,
// and the columns read at that moment were the old size's (D92).
//
// Every run writes into a folder of its own under runtime/o1/visual-runs/ in
// the repository, which is gitignored: the pictures, report.json, and, when
// something is found, a picture of the page at that moment. A folder that
// already holds something is never written into, so no earlier evidence is
// lost. Nothing is shown on screen. No provider, no bridge and no network are
// involved. Local evidence only.
//
//     --out=<folder>     where to write; it must be empty or not exist yet
//     --fault=<name>     a controlled fault, to show that the check fails when
//                        it should: see FAULTS below, and visual-selfcheck.mjs

import { sleep, throwawayData, until } from "./harness.mjs";
import { existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { app, BrowserWindow } from "electron";
import { registerAppScheme } from "../../src/shell/lockdown.mjs";
import { startWorkspace } from "../../src/shell/window.mjs";
import { FULL_SIZE, LAYOUTS, exitCodeFor, judge, judgeColours, judgeControls, judgeLayout, judgeParts, judgeSize, judgeText } from "./visual-verdict.mjs";

// Drawn by the processor, so that a window that is never shown can be captured,
// and at one picture point per pixel whatever the screen's scaling is.
app.disableHardwareAcceleration();
app.commandLine.appendSwitch("force-device-scale-factor", "1");
registerAppScheme();
const argument = (name) => process.argv.find((entry) => entry.startsWith(`--${name}=`))?.slice(name.length + 3) ?? null;
// The folder is given by visual-run.mjs, which removes it once this program has ended.
const data = throwawayData("visual", argument("data"));

const here = dirname(fileURLToPath(import.meta.url));
const REPO = join(here, "..", "..", "..");
const DRAWINGS = join(REPO, "design", "h8-screens", "screens.html");
const SIZE = { ...FULL_SIZE };

// Faults that can be put into a run on purpose. Each one is a real fault in
// the real page or in what the check is told, of a kind the check exists to
// find. A run with a fault in it must end with exit code 1.
const FAULTS = {
  "stale-size": "at 1200 x 800 the page is reported as still believing it has the full size",
  "moved-part": "the list on the left is made five pixels narrower",
  "layout": "at 1200 x 800 the page beside the chat is taken away",
  "cut-off": "the message box is pushed out below the window",
  "hidden-control": "the Send button is put out of reach at the narrowest size",
  "small-text": "the words under a setting are made 11 px",
  "contrast": "the soft words are given a colour close to what is behind them",
  "covered": "a bar is laid over the foot of the list",
  "page-error": "the page logs an error",
};
const FAULT = argument("fault");

// Where this run writes. Never into a folder that already holds something.
const stamp = () => new Date().toISOString().replace(/\.\d+Z$/, "Z").replaceAll(":", "-");
const OUT = argument("out") ?? join(REPO, "runtime", "o1", "visual-runs", `${stamp()}-${process.pid}`);

const SETTLE_LIMIT_MS = 10_000;
const SETTLE_STEP_MS = 100;
const TIME_LIMIT_S = 150;

// The parts of the frame that are the same whatever is in the chat: [name, in
// the app, in the drawing, what of the box is compared]. The height of the
// message box and what is under the last chat depend on what is in them.
const DIRECT = [
  ["list", "#sidebar", ".side", "xywh"],
  ["mark", "#brandMark", ".mark", "xywh"],
  ["new chat", "#newChat", ".new", "xywh"],
  ["Home in the list", "#homeNav", ".new ~ .nav", "xywh"],
  ["Find a chat", "#findNav", ".new ~ .nav + .nav", "xywh"],
  ["Settings in the list", "#settingsBtn .icon", ".foot .nav:last-of-type .ic", "x"],
  ["top row", ".topbar", ".top", "xywh"],
  ["title", "#headline", ".top h1", "x"],
  ["message box", "#composer", ".field", "xw"],
];
const PAGE = [
  ["folded list", "#sidebar", ".side", "xywh"],
  ["new chat, folded", "#newChat", ".new", "xywh"],
  ["page beside the chat", "#inspector", "aside", "xywh"],
  ["the page's heading", "#pageTitle", "aside h2", "x"],
];
const HOME = [
  ["Home: New chat", ".begin h1", ".begin h1", "xy"],
  ["Home: the kinds of chat", ".kind-picker", ".picker", "xywh"],
  ["Home: the box", ".home-box", ".field", "xywh"],
  ["Home: Send", ".home-box .send", ".send", "yh"],
];
const COLOURS = ["--bg", "--side", "--raise", "--field", "--ink", "--text", "--soft", "--rule", "--edge", "--you", "--on-you", "--tint", "--you-text", "--claude", "--chatgpt", "--gemini"];

const boxesOf = (selectors, frame = "document.body") =>
  `(() => { const frame = ${frame}; const o = frame.getBoundingClientRect(); return (${JSON.stringify(selectors)}).map((selector) => { const node = frame.querySelector(selector); if (!node) return null; const r = node.getBoundingClientRect(); return { x: Math.round(r.left - o.left), y: Math.round(r.top - o.top), w: Math.round(r.width), h: Math.round(r.height) }; }); })()`;
const coloursOf = (node) => `(() => { const s = getComputedStyle(${node}); const pen = document.createElement("canvas").getContext("2d"); return ${JSON.stringify(COLOURS)}.map((name) => { pen.fillStyle = "#010203"; pen.fillStyle = s.getPropertyValue(name).trim(); return pen.fillStyle; }).join(" "); })()`;

// Every piece of text on screen: its size, and how far it stands out.
const TEXT_PROBE = `(() => {
  const pen = document.createElement("canvas").getContext("2d", { willReadFrequently: true });
  pen.canvas.width = pen.canvas.height = 1;
  const read = (colour) => { pen.clearRect(0, 0, 1, 1); pen.fillStyle = colour; pen.fillRect(0, 0, 1, 1); const [r, g, b, a] = pen.getImageData(0, 0, 1, 1).data; return [r, g, b, a / 255]; };
  const over = (top, under) => [0, 1, 2].map((i) => top[i] * top[3] + under[i] * (1 - top[3])).concat(1);
  const light = (c) => { const [r, g, b] = c.map((v) => { v /= 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
  const behind = (node) => { const layers = []; for (let at = node; at; at = at.parentElement) { const c = read(getComputedStyle(at).backgroundColor); if (c[3] > 0) layers.push(c); if (c[3] === 1) break; } return layers.reverse().reduce((under, top) => over(top, under), [255, 255, 255, 1]); };
  const out = new Map();
  let looked = 0;
  const root = document.querySelector("dialog[open]") ?? document.body;
  const walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  while (walk.nextNode()) {
    const words = walk.currentNode.textContent.trim();
    const node = walk.currentNode.parentElement;
    if (!words || !node || node.closest(".sr-only, script, style, option, [hidden], [aria-hidden=true]")) continue;
    if (!node.checkVisibility({ opacityProperty: true, visibilityProperty: true }) || node.closest(":disabled, [aria-disabled=true]")) continue;
    const range = document.createRange(); range.selectNodeContents(walk.currentNode);
    const r = range.getBoundingClientRect();
    if (r.width < 2 || r.height < 2) continue;
    const s = getComputedStyle(node);
    let seen = 1; for (let at = node; at; at = at.parentElement) seen *= Number(getComputedStyle(at).opacity);
    const under = behind(node);
    const ink = read(s.color); ink[3] *= seen;
    const [a, b] = [light(over(ink, under)), light(under)].sort((x, y) => y - x);
    const size = Math.round(parseFloat(s.fontSize) * 100) / 100;
    const contrast = Math.floor(((a + 0.05) / (b + 0.05)) * 100) / 100;
    const large = size >= 24 || (size >= 18.66 && Number(s.fontWeight) >= 700);
    const at = node.localName + (node.id ? "#" + node.id : "") + (node.className && typeof node.className === "string" ? "." + node.className.trim().split(/\\s+/).join(".") : "") + " in " + (node.parentElement?.id || node.parentElement?.className || node.parentElement?.localName);
    looked += 1;
    const key = [at, size, contrast].join("|");
    if (!out.has(key)) out.set(key, { words: words.slice(0, 60), at: at.slice(0, 110), size, contrast, large });
  }
  return { looked, texts: [...out.values()] };
})()`;

// Everything that can be pressed or typed in, and is in sight, is on top at its
// middle: nothing lies over it. What is scrolled out of its own box is not in
// sight, and what lies behind a window over the page is not looked at.
const COVERED_PROBE = `(() => {
  const root = document.querySelector("dialog[open]") ?? document.body;
  const out = []; let looked = 0;
  for (const el of root.querySelectorAll("button, input, select, textarea, a[href]")) {
    if (!el.checkVisibility({ opacityProperty: true, visibilityProperty: true })) continue;
    const r = el.getBoundingClientRect();
    if (r.width < 2 || r.height < 2) continue;
    const x = r.left + r.width / 2; const y = r.top + r.height / 2;
    if (x < 0 || y < 0 || x >= innerWidth || y >= innerHeight) continue;
    let clipped = false;
    for (let at = el.parentElement; at; at = at.parentElement) { const s = getComputedStyle(at); if (s.overflowX === "visible" && s.overflowY === "visible") continue; const b = at.getBoundingClientRect(); if (x < b.left || x > b.right || y < b.top || y > b.bottom) { clipped = true; break; } }
    if (clipped) continue;
    looked += 1;
    const top = document.elementFromPoint(x, y);
    if (top === el || el.contains(top) || top?.closest("label")?.contains(el)) continue;
    out.push({ name: (el.getAttribute("aria-label") || el.textContent.trim() || el.id || el.localName).slice(0, 50), under: top ? top.localName + (top.id ? "#" + top.id : "." + String(top.className?.baseVal ?? top.className).trim().split(/\\s+/).join(".")) : "nothing" });
  }
  return { pressable: looked, covered: out };
})()`;

// What a size shows of the list and of a page beside the chat.
const LAYOUT_PROBE = `(() => {
  const box = (selector) => { const node = document.querySelector(selector); if (!node || !node.checkVisibility()) return null; const r = node.getBoundingClientRect(); return r.width > 0 && r.height > 0 && r.right > 1 && r.left < innerWidth - 1 ? r : null; };
  const list = box("#sidebar"); const page = box("#inspector"); const chat = box("#chatCol");
  const cut = [];
  for (const [name, selector] of [["the top row", ".topbar"], ["the message box", "#composer"], ["the page beside the chat", "#inspector"], ["the list", "#sidebar"]]) { const r = box(selector); if (r && (r.bottom > innerHeight + 1 || r.right > innerWidth + 1 || r.left < -1)) cut.push(name); }
  return { list: !list ? "hidden" : list.width < 100 ? (box(".brand-name") ? "folded, with its words lying over the rest" : "folded") : "whole", beside: !page ? null : Boolean(chat && chat.right <= page.left + 1), sideways: document.documentElement.scrollWidth > innerWidth, cut };
})()`;

// The controls a person needs, each brought into view as a person would, then
// looked for at the place where it is drawn. The list is behind a button at
// the narrowest size, and the pages under "Pages" below 1050.
const CONTROLS = [
  ["New chat", "#newChat", (one) => one.list !== "hidden"],
  ["Home", "#homeNav", (one) => one.list !== "hidden"],
  ["Settings", "#settingsBtn", (one) => one.list !== "hidden"],
  ["the button of the list", "#listBtn", (one) => one.list === "hidden"],
  ["the kind of chat", "#mode", (one) => one.beside !== false],
  ["the AI's name", "#people .person", (one) => one.beside !== false],
  ["the Memory page", "#tab-memory", (one) => one.width > 1050],
  ["Pages", "#sideBtn", (one) => one.width <= 1050],
  ["the message box", "#messageInput", (one) => one.beside !== false],
  ["the plus for a file", "#attach", (one) => one.beside !== false],
  ["Send", "#send", (one) => one.beside !== false],
  ["the page's close button", "#pageClose", (one) => one.page],
];
const controlsProbe = (list) => `(${JSON.stringify(list)}).map(([name, selector]) => {
  const el = document.querySelector(selector);
  if (!el) return { name, reachable: false, why: "it is not in the page" };
  el.scrollIntoView({ block: "nearest", inline: "nearest" });
  const r = el.getBoundingClientRect();
  let why = null;
  if (r.width < 1 || r.height < 1) why = "it has no size";
  else if (r.left < -0.5 || r.top < -0.5 || r.right > innerWidth + 0.5 || r.bottom > innerHeight + 0.5) why = "it lies partly outside the window and cannot be scrolled into it";
  else { const top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); if (!(top === el || el.contains(top))) why = "something else lies over it"; }
  return { name, reachable: why === null, why };
})`;

// A window that is not shown draws only when it is asked to, and the first
// picture after a change can be of the frame before it. So: ask, wait, ask
// again, and keep the second.
// It is also told to draw afresh each time, and a picture that does not come
// within two seconds is not waited for: a page with nothing new to draw may
// never answer.
async function drawn(win) {
  const once = async () => {
    win.webContents.invalidate();
    return Promise.race([win.webContents.capturePage(), sleep(2_000).then(() => null)]);
  };
  const first = await once();
  await sleep(200);
  const second = await once();
  const picture = second ?? first;
  if (!picture) throw new Error("the window could not be drawn");
  return picture;
}

// ---- what this run found ------------------------------------------------------------------
const report = {
  at: new Date().toISOString(),
  size: SIZE,
  electron: process.versions.electron,
  out: OUT,
  fault: FAULT ? { name: FAULT, what: FAULTS[FAULT] } : null,
  sizes: [],
  themes: {},
  texts: [],
  layouts: [],
  controls: [],
  complaints: [],
  errors: [],
  evidence: [],
};
let workspace = null;
let drawing = null;
let finished = false;

// The size the page believes it has, and a fingerprint of where everything in
// it is: two readings with the same fingerprint are a layout that has stopped
// changing.
const PROBE = `(() => { let hash = 5381; let count = 0; for (const el of document.body.querySelectorAll("*")) { const r = el.getBoundingClientRect(); for (const value of [r.left, r.top, r.width, r.height]) hash = ((hash * 33) ^ Math.round(value)) >>> 0; count += 1; } return { inner: [innerWidth, innerHeight], layout: count + ":" + hash }; })()`;

const slug = (text) => text.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 60);

// Says what was found and keeps a picture of each window concerned, as it is
// at this moment. Returns whether anything was found.
async function found(failures, what, windows = [["workspace", workspace.win]]) {
  if (failures.length === 0) return false;
  for (const failure of failures) console.log(`  FAIL  [${failure.kind}] ${failure.where}: ${failure.message}`);
  const number = String(report.evidence.length + 1).padStart(2, "0");
  const kept = { what, failures: failures.map((failure) => `[${failure.kind}] ${failure.where}: ${failure.message}`), pictures: [] };
  report.evidence.push(kept);
  for (const [label, win] of windows) {
    const file = `failure-${number}-${slug(what)}-${label}.png`;
    try {
      writeFileSync(join(OUT, file), (await drawn(win)).toPNG());
      kept.pictures.push(file);
    } catch (error) {
      kept.pictures.push(`no picture of the ${label}: ${error?.message ?? error}`);
    }
  }
  return true;
}

// Gives a window a size and comes back when the window's content has it, the
// page believes it has it, and the page's layout has stopped changing; or when
// that has not happened within the limit, which is a failure and is said.
// Returns whether the size can be measured in.
async function sized(win, read, label, size, step) {
  win.setContentSize(size.width, size.height);
  const started = Date.now();
  let before = null;
  let entry = null;
  for (;;) {
    // A window that is not shown draws only when it is asked to.
    win.webContents.invalidate();
    await sleep(SETTLE_STEP_MS);
    const content = win.getContentSize();
    const seen = await read(PROBE);
    if (FAULT === "stale-size" && label === "workspace" && size.width === 1200) seen.inner = [SIZE.width, SIZE.height];
    const right = content[0] === size.width && content[1] === size.height && seen.inner[0] === size.width && seen.inner[1] === size.height;
    const waitedMs = Date.now() - started;
    const settled = right && before !== null && before.right && before.layout === seen.layout;
    entry = { window: label, step, asked: { width: size.width, height: size.height }, content, inner: seen.inner, waitedMs, settled };
    if (settled || waitedMs > SETTLE_LIMIT_MS) break;
    before = { right, layout: seen.layout };
  }
  report.sizes.push(entry);
  return !(await found(judgeSize(entry), `size of the ${label} at ${size.width}x${size.height}, ${step}`, [[label, win]]));
}

async function run() {
  mkdirSync(OUT, { recursive: true });
  if (FAULT) console.log(`A CONTROLLED FAULT IS IN THIS RUN (${FAULT}): ${FAULTS[FAULT]}. It must end as failed.\n`);

  // ---- the workspace, with a chat of a person's own ---------------------------------
  workspace = await startWorkspace({
    dataDir: data.dir,
    show: false,
    size: SIZE,
    prepare(service) {
      const project = service.createProject({ name: "Mirror puzzle game" });
      const chat = service.createConversation({ projectId: project.id, title: "Light beam reflection" });
      service.addMessage({ conversationId: chat.id, body: "How should the light beam reflect off a mirror?\nIt has to feel fair to the player." });
    },
  });
  const page = (script) => workspace.win.webContents.executeJavaScript(script, true);
  // Anything the page complains about is a finding, so that a broken page is
  // not photographed as if it were fine.
  workspace.win.webContents.on("console-message", (event) => {
    if (event.level !== "error" && event.level !== "warning") return;
    report.complaints.push({ level: event.level, message: event.message, source: `${event.sourceId}:${event.lineNumber}` });
    console.log(`  FAIL  [page-error] the page said (${event.level}): ${event.message}  [${event.sourceId}:${event.lineNumber}]`);
  });
  workspace.win.webContents.on("render-process-gone", (_event, details) => {
    report.complaints.push({ level: "gone", message: `the page's process ended: ${details.reason}`, source: "" });
    console.log(`  FAIL  [page-error] the page's process ended: ${details.reason}`);
  });
  await until(() => page("document.body.dataset.ready === 'true'"));
  // Transitions do not run in a window that is not shown: they are switched
  // off in the page, as Reduce motion does. The setting is not changed.
  await page('document.body.classList.add("reduce"); 0');
  if (FAULT === "page-error") await page('console.error("controlled fault: an error from the page"); 0');

  // ---- the approved drawings, drawn here ----------------------------------------------
  // In a session of its own: the workspace's session fetches nothing but app://.
  drawing = new BrowserWindow({ width: 1560, height: 1000, useContentSize: true, show: false, webPreferences: { partition: "drawings-page", sandbox: true, contextIsolation: true, nodeIntegration: false } });
  await drawing.loadFile(DRAWINGS);
  const drawn_ = (script) => drawing.webContents.executeJavaScript(script, true);

  const seen = async (what, condition) => {
    if (!(await until(condition))) throw new Error(`the page never showed ${what}`);
  };
  const click = (expression) => page(`(${expression}).click(); 0`);
  const shown = (id) => page(`document.getElementById("${id}").checkVisibility()`);
  const setTheme = async (theme) => {
    // Through the page's own theme button, as a person would.
    await page(`if (document.documentElement.dataset.theme !== ${JSON.stringify(theme)}) document.getElementById("theme").click(); 0`);
    await seen(`the ${theme} theme`, () => page(`document.documentElement.dataset.theme === ${JSON.stringify(theme)}`));
    await drawn_(`document.querySelector('.look [data-to="${theme}"]').click(); 0`);
  };
  const chat = 'document.querySelector(".nav-btn.chat-row")';
  const openPage = async (id) => {
    if ((await page(`document.getElementById("tab-${id}").getAttribute("aria-selected")`)) !== "true") await click(`document.getElementById("tab-${id}")`);
    await seen(`the ${id} page`, () => shown(id));
  };
  const closePage = async () => {
    if (await shown("inspector")) await click('document.getElementById("pageClose")');
    await seen("the chat alone", async () => !(await shown("inspector")));
  };
  await seen("the chat", () => shown("composer"));
  if (!(await sized(workspace.win, page, "workspace", SIZE, "full size"))) console.log("    the page is not at the full size: what follows is measured all the same, and the run has failed");

  // One place: its words are read, and a picture is kept.
  const look = async (theme, place) => {
    await page('document.body.classList.add("reduce"); 0');
    await sleep(120);
    const entry = { theme, place, ...(await page(TEXT_PROBE)), ...(await page(COVERED_PROBE)) };
    report.texts.push(entry);
    writeFileSync(join(OUT, `${slug(place)}-${theme}.png`), (await drawn(workspace.win)).toPNG());
    if (!(await found(judgeText(entry), `${place} in the ${theme} theme`))) console.log(`    ${place}: ${entry.looked} pieces of text, all large and clear enough; ${entry.pressable} controls, nothing over them`);
  };

  for (const theme of ["dark", "light"]) {
    console.log(`[${theme}]`);
    await setTheme(theme);
    const parts = [];
    const measure = async (list, screen) => {
      if (FAULT === "moved-part") await page('document.getElementById("sidebar").style.width = (document.getElementById("sidebar").offsetWidth - 5) + "px"; 0');
      const mine = await page(boxesOf(list.map((part) => part[1])));
      const theirs = await drawn_(boxesOf(list.map((part) => part[2]), `document.getElementById(${JSON.stringify(screen)}).querySelector(".app")`));
      if (FAULT === "moved-part") await page('document.getElementById("sidebar").style.width = ""; 0');
      list.forEach(([name, , , keys], index) => {
        const [a, b] = [mine[index], theirs[index]];
        parts.push(!a || !b ? { name, missing: !a ? "in the app" : "in the drawing" } : { name, app: a, drawing: b, delta: Object.fromEntries([...keys].map((key) => [key, a[key] - b[key]])) });
      });
    };
    await closePage();
    await measure(DIRECT, "direct");
    await openPage("memory");
    await measure(PAGE, "memory");
    await click('document.getElementById("homeNav")');
    await seen("Home", () => shown("homePage"));
    await measure(HOME, "home");
    await click(chat);
    await openPage("memory");
    const colours = { workspace: await page(coloursOf("document.documentElement")), drawing: await drawn_(coloursOf('document.querySelector("#direct .AD")')) };
    report.themes[theme] = { colours, parts };
    if (!(await found([...judgeColours(theme, colours), ...judgeParts(theme, parts)], `${theme} theme beside the drawing`, [["workspace", workspace.win]]))) console.log(`    the drawing's colours, and all ${parts.length} parts of the frame where it has them`);

    if (FAULT === "small-text") await page('for (const sheet of document.styleSheets) if (sheet.href?.endsWith("settings.css")) sheet.insertRule(".settings-panes small { font-size: 11px !important; }", sheet.cssRules.length); 0');
    if (FAULT === "covered") await page('document.body.append(Object.assign(document.createElement("p"), { id: "overIt", textContent: "over it" })); Object.assign(document.getElementById("overIt").style, { position: "fixed", left: "0", bottom: "60px", margin: "0", width: "240px", height: "90px", zIndex: "50" }); 0');
    if (FAULT === "contrast") await page('document.documentElement.style.setProperty("--soft", getComputedStyle(document.documentElement).getPropertyValue("--edge")); 0');
    await look(theme, "Memory");
    await openPage("activity");
    await look(theme, "Activity");
    await openPage("files");
    await look(theme, "Files beside the chat");
    await closePage();
    await look(theme, "Chat");
    for (const [name, button, id] of [["Home", "homeNav", "homePage"], ["Files", "libraryNav", "filesPage"], ["Skills", "skillsNav", "skillsPage"], ["Services", "servicesNav", "servicesPage"], ["Settings", "settingsBtn", "settingsPage"]]) {
      await click(`document.getElementById("${button}")`);
      await seen(name, () => shown(id));
      await look(theme, name);
    }
    const panes = await page('[...document.querySelectorAll(".settings-nav button")].map((node) => node.textContent.trim())');
    if (panes.length < 5) throw new Error("the sections of Settings were not found");
    for (const pane of panes.slice(1)) {
      await click(`[...document.querySelectorAll(".settings-nav button")].find((node) => node.textContent.trim() === ${JSON.stringify(pane)})`);
      await look(theme, `Settings, ${pane}`);
    }
    await click(chat);
    await seen("the chat", () => shown("composer"));
  }

  // ---- the sizes a window can have --------------------------------------------------
  const layoutsOf = LAYOUTS.toSorted((a, b) => b.width - a.width);
  for (const meant of layoutsOf) {
    const at = `${meant.width}x${meant.height}${meant.page ? ", with a page open" : ""}`;
    if (!meant.page) await closePage();
    if (!(await sized(workspace.win, page, "workspace", meant, meant.page ? "with a page" : "the chat alone"))) {
      console.log(`[${at}] NOT MEASURED: the page did not take the size`);
      continue;
    }
    if (meant.page && !(await shown("inspector"))) {
      await click('document.getElementById("tab-memory")');
      await seen("the page", () => shown("inspector"));
    }
    if (FAULT === "layout" && meant.width === 1200) await page('document.getElementById("inspector").style.display = "none"; 0');
    if (FAULT === "cut-off") await page('document.getElementById("composer").style.transform = "translateY(160px)"; 0');
    if (FAULT === "hidden-control" && meant.width === 720) await page('document.getElementById("send").style.display = "none"; 0');
    const entry = { size: { width: meant.width, height: meant.height }, page: meant.page, ...(await page(LAYOUT_PROBE)) };
    report.layouts.push(entry);
    writeFileSync(join(OUT, `size-${meant.width}x${meant.height}${meant.page ? "-page" : ""}.png`), (await drawn(workspace.win)).toPNG());
    if (!(await found(judgeLayout(entry), `layout at ${at}`))) console.log(`[${at}] the list is ${entry.list}${entry.beside === null ? "" : entry.beside ? ", the page beside the chat" : ", the page over the chat"}; nothing cut off or sideways`);
    const controls = { size: entry.size, page: meant.page, controls: await page(controlsProbe(CONTROLS.filter(([, , when]) => when(meant)).map(([name, selector]) => [name, selector]))) };
    report.controls.push(controls);
    if (!(await found(judgeControls(controls), `controls at ${at}`))) console.log(`    all ${controls.controls.length} controls that this size shows can be reached`);
    // Where the list is folded or hidden for want of room, its button shows the whole of it over the chat.
    if (meant.width <= 1050) {
      const button = meant.list === "hidden" ? "listBtn" : "foldBtn";
      await click(`document.getElementById("${button}")`);
      const open = { ...(await page(LAYOUT_PROBE)) };
      const over = { size: entry.size, page: meant.page, controls: [{ name: "the whole list, opened by its button", reachable: open.list === "whole", why: `the list is ${open.list}` }, ...(await page(controlsProbe([["New chat", "#newChat"], ["Settings", "#settingsBtn"]])))] };
      report.controls.push(over);
      if (!(await found(judgeControls(over), `the list opened at ${at}`))) console.log("    and the whole list opens over the chat");
      await click('document.getElementById("drawerShade")');
    }
    await page('for (const id of ["inspector", "composer", "send"]) { document.getElementById(id).style.display = ""; document.getElementById(id).style.transform = ""; } 0');
  }
  if (!(await sized(workspace.win, page, "workspace", SIZE, "back to the full size")) || FAULT) return;

  // ---- the sample, and the windows over the page -----------------------------------------
  await closePage();
  // The page is told by the next thing that is saved: the theme.
  await workspace.service.loadSample();
  await click('document.getElementById("theme")');
  await seen("the sample", () => page('document.getElementById("stripLabel").textContent === "Sample data"'));
  for (const theme of ["light", "dark"]) {
    console.log(`[the sample, ${theme}]`);
    await setTheme(theme);
    await closePage();
    await look(theme, "Sample chat");
    await openPage("plan");
    await look(theme, "Sample plan");
    await click('document.getElementById("play")');
    await seen("the replay", () => page('document.querySelector("#teamMap .node.active") !== null'));
    await look(theme, "Sample plan, replayed");
    await click('document.getElementById("stop")');
    await click('document.getElementById("findNav")');
    await look(theme, "Find a chat");
    await page('for (const dialog of document.querySelectorAll("dialog[open]")) dialog.close(); 0');
  }
}

// Writes the report, says the verdict and ends the program with it. The
// verdict is worked out from the whole report, in one place.
function finish(giveUp = null) {
  if (finished) return;
  finished = true;
  if (giveUp) report.errors.push({ where: "the check", message: giveUp });
  const failures = judge(report);
  report.failures = failures;
  report.passed = failures.length === 0;
  report.pageComplaints = report.complaints.length;
  try {
    mkdirSync(OUT, { recursive: true });
    writeFileSync(join(OUT, "report.json"), JSON.stringify(report, null, 2));
  } catch (error) {
    console.error(`the report could not be written: ${error?.message ?? error}`);
  }
  console.log(report.complaints.length === 0 ? "The page raised no error or warning during the run." : `The page raised ${report.complaints.length} error(s) or warning(s) during the run.`);
  if (failures.length > 0) {
    console.log(`\nWhat was found (${failures.length}):`);
    for (const failure of failures) console.log(`  [${failure.kind}] ${failure.where}: ${failure.message}`);
  }
  console.log(`\n${report.passed ? "VISUAL CHECK PASSED" : "VISUAL CHECK FAILED"}${FAULT ? `  (with the controlled fault "${FAULT}" in it)` : ""}  local only: a throwaway workspace, a window that is not shown, no provider, no bridge`);
  console.log(`Pictures and report: ${OUT}`);
  try {
    if (drawing && !drawing.isDestroyed()) drawing.destroy();
    workspace?.stop();
  } catch {
    // The program is ending anyway.
  }
  app.exit(giveUp ? 2 : exitCodeFor(failures));
}

if (FAULT !== null && !Object.hasOwn(FAULTS, FAULT)) {
  console.error(`There is no controlled fault named "${FAULT}". The ones there are: ${Object.keys(FAULTS).join(", ")}.`);
  app.exit(3);
} else if (existsSync(OUT) && readdirSync(OUT).some((name) => name !== "output.txt")) {
  // Earlier evidence is never written over. (output.txt is this run's own, begun by visual-run.mjs.)
  console.error(`${OUT} already holds something. This check writes only into a folder that is empty or does not exist yet.`);
  app.exit(3);
} else {
  // Nothing here should take minutes. If it does, say so, keep what there is, and stop.
  setTimeout(() => finish(`gave up after ${TIME_LIMIT_S} seconds`), TIME_LIMIT_S * 1_000).unref();
  run()
    .catch(async (error) => {
      report.errors.push({ where: "the check", message: String(error?.stack ?? error) });
      console.log(`  FAIL  [error] ${error?.stack ?? error}`);
      try {
        if (workspace && !workspace.win.isDestroyed()) writeFileSync(join(OUT, "failure-at-the-error-workspace.png"), (await drawn(workspace.win)).toPNG());
      } catch {
        // No picture, then. The error itself is in the report.
      }
    })
    .finally(() => finish());
}
