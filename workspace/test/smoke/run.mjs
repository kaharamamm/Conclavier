// The real window, on a throwaway workspace, driven the way a person drives
// it: real presses of the pointer and of keys, sent through Electron.
//
//     npm run smoke          (starts this three times; see drive.mjs)
//
//   stage 1   a new workspace: the page is shut in; nothing is made up; a
//             project, a conversation, a message, a mode, a team, files, the
//             sample. Then the program ends.
//   stage 2   the same folder, a new program: everything is still there.
//   stage 3   a folder whose workspace file is not a database: the app
//             refuses to open it and leaves it as it is.
//
// The window is shown on screen, without taking the keyboard, for about half
// a minute. No provider, no bridge, no tunnel and no network are involved.
// Two things are stood in for, and only these: the system's file dialog (the
// script hands over files it made itself) and the system's file manager.
// Where a value is set by the script and not by a press, the check says so.
// Local evidence only.

import { giveUpAfter, sleep, throwawayData, until, showOffScreen } from "./harness.mjs";
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { app, BrowserWindow, session } from "electron";
import { ACTION_NAMES } from "../../src/shell/actions.mjs";
import { registerAppScheme } from "../../src/shell/lockdown.mjs";
import { startWorkspace, workspaceFile } from "../../src/shell/window.mjs";
import { makePdf, makePng, makeText, makeWav } from "../support/samples.mjs";

const arg = (name) => process.argv.find((entry) => entry.startsWith(`--${name}=`))?.slice(name.length + 3) ?? null;
const sha256 = (content) => createHash("sha256").update(content).digest("hex");
const STAGE = Number(arg("stage") ?? 1);
const DATA = arg("data");
if (!DATA) {
  console.error("run this through drive.mjs: it needs --stage and --data");
  app.exit(2);
}

giveUpAfter(150);
// A window behind another one still counts as visible, so the run does not
// depend on what else is on the screen.
app.commandLine.appendSwitch("disable-features", "CalculateNativeWinOcclusion");
app.commandLine.appendSwitch("force-device-scale-factor", "1");
registerAppScheme();
throwawayData("smoke", DATA);

const FILES = join(DATA, "files-for-the-test");
const NOTES = join(DATA, "stage-1-left-this.json");
const SIZE = { width: 1360, height: 900 };

let failures = 0;
let checks = 0;
function check(label, ok, detail = "") {
  checks += 1;
  if (!ok) failures += 1;
  console.log(`  ${ok ? "PASS" : "FAIL"}  ${label}${detail !== "" && detail !== undefined ? `  (${String(detail).slice(0, 220)})` : ""}`);
}
function finish(name) {
  console.log(failures === 0 ? `\nSTAGE ${STAGE} PASSED: ${checks} checks. ${name}` : `\nSTAGE ${STAGE}: ${failures} of ${checks} CHECKS FAILED`);
  app.exit(failures === 0 ? 0 : 1);
}

// What the system's file dialog would have returned, set before each press.
let nextPick = [];
const revealed = [];
const stoodIn = { pickFiles: async () => nextPick, reveal: (path) => revealed.push(path) };

function driver(win) {
  const page = (script) => win.webContents.executeJavaScript(script, true);
  const text = (selector) => page(`document.querySelector(${JSON.stringify(selector)})?.textContent ?? null`);
  const count = (selector) => page(`document.querySelectorAll(${JSON.stringify(selector)}).length`);
  const byText = (selector, label) => `[...document.querySelectorAll(${JSON.stringify(selector)})].find((node) => node.textContent.trim().startsWith(${JSON.stringify(label)}))`;
  // A real press and release of the left button on the middle of an element.
  async function press(expression) {
    const spot = await page(`(() => { const el = ${expression}; if (!el) return null; el.scrollIntoView({ block: "center" }); const r = el.getBoundingClientRect(); return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) }; })()`);
    if (!spot) return false;
    await sleep(50);
    win.webContents.sendInputEvent({ type: "mouseMove", x: spot.x, y: spot.y });
    await sleep(30);
    win.webContents.sendInputEvent({ type: "mouseDown", x: spot.x, y: spot.y, button: "left", clickCount: 1 });
    win.webContents.sendInputEvent({ type: "mouseUp", x: spot.x, y: spot.y, button: "left", clickCount: 1 });
    await sleep(140);
    return true;
  }
  const pressId = (id) => press(`document.getElementById(${JSON.stringify(id)})`);
  async function key(keyCode, modifiers = []) {
    win.webContents.sendInputEvent({ type: "keyDown", keyCode, modifiers });
    if (keyCode === "Enter" || keyCode === "Return") win.webContents.sendInputEvent({ type: "char", keyCode: "\r", modifiers });
    win.webContents.sendInputEvent({ type: "keyUp", keyCode, modifiers });
    await sleep(90);
  }
  // Replaces what is in a field with typed text.
  async function type(id, value) {
    await pressId(id);
    await page(`(() => { const el = document.getElementById(${JSON.stringify(id)}); el.focus(); el.select?.(); return 0; })()`);
    await win.webContents.insertText(value);
    await sleep(60);
  }
  // A choice in a drop-down list, set by the script: a native list cannot be pressed from here.
  const choose = (expression, value) => page(`(() => { const el = ${expression}; el.value = ${JSON.stringify(value)}; el.dispatchEvent(new Event("change", { bubbles: true })); return el.value; })()`);
  const menuItem = (label) => press(byText(".menu button", label));
  const view = () => page("window.workspace.view({}).then((reply) => reply.view)");
  return { page, text, count, byText, press, pressId, key, type, choose, menuItem, view };
}

// A short film, made by a browser page of its own: a canvas recorded for a second.
async function makeWebm() {
  const scratch = new BrowserWindow({ width: 220, height: 180, show: false, webPreferences: { partition: "scratch-page", sandbox: true, contextIsolation: true } });
  try {
    await scratch.loadURL("about:blank");
    showOffScreen(scratch);
    const encoded = await scratch.webContents.executeJavaScript(
      `(async () => {
        const canvas = document.createElement("canvas");
        canvas.width = 160; canvas.height = 120;
        document.body.append(canvas);
        const context = canvas.getContext("2d");
        const recorder = new MediaRecorder(canvas.captureStream(20), { mimeType: "video/webm" });
        const chunks = [];
        recorder.ondataavailable = (event) => chunks.push(event.data);
        const stopped = new Promise((done) => { recorder.onstop = done; });
        recorder.start();
        for (let frame = 0; frame < 16; frame += 1) {
          context.fillStyle = "hsl(" + frame * 22 + ", 70%, 45%)";
          context.fillRect(0, 0, 160, 120);
          context.fillStyle = "#ffffff";
          context.fillRect(10 + frame * 6, 45, 30, 30);
          await new Promise((done) => setTimeout(done, 60));
        }
        recorder.stop();
        await stopped;
        const bytes = new Uint8Array(await new Blob(chunks).arrayBuffer());
        let binary = "";
        for (const byte of bytes) binary += String.fromCharCode(byte);
        return btoa(binary);
      })()`,
      true,
    );
    return Buffer.from(encoded, "base64");
  } catch (error) {
    console.log(`  NOTE  a film could not be recorded on this computer (${error?.message ?? error}); the checks that need one are skipped`);
    return null;
  } finally {
    scratch.destroy();
  }
}

// =====================================================================================
async function stageOne() {
  mkdirSync(FILES, { recursive: true });
  // The workspace first: its page address has to be registered before any
  // other window exists (see servePages in lockdown.mjs).
  const workspace = await startWorkspace({ dataDir: DATA, show: false, size: SIZE, ...stoodIn });
  const film = await makeWebm();
  const files = {
    png: ["picture.png", makePng(120, 80)],
    wav: ["tone.wav", makeWav(0.5)],
    md: ["notes.md", Buffer.from(`# Notes for the test\n\n${makeText(3)}`)],
    pdf: ["paper.pdf", makePdf()],
    fake: ["not-really.png", Buffer.from("this file says it is a picture and is not one")],
    ...(film ? { webm: ["film.webm", film] } : {}),
  };
  for (const [key, [name, bytes]] of Object.entries(files)) {
    writeFileSync(join(FILES, name), bytes);
    files[key] = { name, path: join(FILES, name), bytes };
  }

  const { win, service } = workspace;
  showOffScreen(win);
  const { page, text, count, byText, press, pressId, key, type, choose, menuItem, view } = driver(win);
  await until(() => page("document.body.dataset.ready === 'true'"));

  console.log("[the page is shut in]");
  check("it has no Node: no require, no process, no module, no Buffer", (await page("[typeof require, typeof process, typeof module, typeof Buffer].join()")) === "undefined,undefined,undefined,undefined");
  const names = await page("Object.keys(window.workspace).sort().join()");
  check("it can reach exactly the named actions, the same list as the main process has", names === [...ACTION_NAMES].sort().join(), `${names.split(",").length} actions`);
  check("it cannot fetch from the network", (await page("fetch('https://example.com/').then(() => 'fetched', () => 'refused')")) === "refused");
  check("it cannot read a file", (await page("fetch('file:///C:/Windows/win.ini').then(() => 'fetched', () => 'refused')")) === "refused");
  check("it cannot fetch even its own address by script", (await page("fetch('app://workspace/index.html').then(() => 'fetched', () => 'refused')")) === "refused");
  check("it cannot load a script that is not its own", (await page("new Promise((done) => { const s = document.createElement('script'); s.src = 'https://example.com/x.js'; s.onload = () => done('loaded'); s.onerror = () => done('refused'); document.head.append(s); })")) === "refused");
  check("it cannot load a picture from the network", (await page("new Promise((done) => { const i = new Image(); i.onload = () => done('loaded'); i.onerror = () => done('refused'); i.src = 'https://example.com/x.png'; })")) === "refused");
  check("it cannot run script given as text", (await page("(() => { try { return new Function('return 1')() === 1 ? 'ran' : 'odd'; } catch { return 'refused'; } })()")) === "refused");
  check("a style attribute written into the page is not applied", (await page("(() => { const d = document.createElement('div'); d.setAttribute('style', 'position:fixed;width:321px'); document.body.append(d); const w = getComputedStyle(d).width; d.remove(); return w; })()")) !== "321px");
  await page("window.open('https://example.com/'); location.href = 'https://example.com/'; 0");
  await sleep(400);
  check("it cannot leave its page or open another window", (await page("location.href")) === "app://workspace/index.html" && BrowserWindow.getAllWindows().length === 1, await page("location.href"));
  // Not the page's words (it says in words that it asks for no key), but its
  // fields and the names of everything it is handed.
  const credentialPlaces = await page(`window.workspace.view({}).then((reply) => {
    const names = new Set();
    JSON.stringify(reply, (name, value) => { names.add(name); return value; });
    const asked = /key|token|secret|password|credential|bearer/i;
    return {
      passwordFields: document.querySelectorAll("input[type=password]").length,
      fields: [...document.querySelectorAll("input, textarea, select")].filter((field) => asked.test([field.id, field.name, field.placeholder, field.getAttribute("aria-label")].join(" "))).map((field) => field.id),
      names: [...names].filter((name) => asked.test(name)),
    };
  })`);
  check("the page has no field for a key, a token or a password, and is handed nothing named like one", credentialPlaces.passwordFields === 0 && credentialPlaces.fields.length === 0 && credentialPlaces.names.length === 0, JSON.stringify(credentialPlaces));
  const served = async (path, headers = {}) => {
    const reply = await session.defaultSession.fetch(`app://workspace/${path}`, { headers });
    return { status: reply.status, type: reply.headers.get("content-type"), policy: reply.headers.get("content-security-policy"), range: reply.headers.get("content-range"), bytes: (await reply.arrayBuffer()).byteLength };
  };
  const index = await served("index.html");
  check("the page is served with its content security policy", index.status === 200 && /default-src 'none'/.test(index.policy) && /connect-src 'none'/.test(index.policy) && /script-src 'self'/.test(index.policy) && !/unsafe/.test(index.policy), index.policy);
  check("nothing outside the page's own named files is served", [(await served("../package.json")).status, (await served("main.mjs")).status, (await served("%2e%2e/%2e%2e/package.json")).status, (await served("asset/..%2f..%2fpackage.json")).status, (await served("asset/ast_AAAAAAAAAAAA")).status].join() === "404,404,404,404,404");

  console.log("[a new workspace holds nothing made up]");
  check("no project, no conversation, and the page says so", (await count("#projectList .nav-btn")) === 0 && (await text("#projectList")) === "No project yet." && (await count(".message")) === 0 && (await page("document.getElementById('homePage').hidden")) === false && (await count("#homePage .recent-row")) === 0, await text("#homePage"));
  // Since D372 there is no strip for what is simply the person's own workspace: a strip is there only while what is on screen is not that.
  check("nothing on screen is a sample or made up, so no strip says so", (await page("document.getElementById('strip').hidden")) === true);
  const described = (await view()).connections;
  check("three connections, each not connected, and none counted as live", described.length === 3 && described.every((connection) => connection.status.label === "Not connected") && (await view()).liveCount === 0, described.map((connection) => connection.status.label).join());
  check("with nothing open there is no chat on screen: no top row, no page beside it and no kind to choose", (await page("document.querySelector('.topbar').hidden && document.getElementById('stage').hidden && document.getElementById('mode').disabled")) === true);
  // Since H3 (D186) the right column has no usage box of "not reported" rows: what a plan has left is shown on an AI's own seat, from what its provider reported.
  check("no usage box claims anything in the right column", (await count("#usagePill, #quota, #tokens")) === 0);

  console.log("[a project and a conversation]");
  await pressId("projectAdd");
  await menuItem("New project");
  await until(() => page("document.getElementById('nameDialog').open"));
  await pressId("nameOk");
  check("a project needs a name: an empty one is refused in the dialog, which stays open", (await page("document.getElementById('nameDialog').open")) === true && /cannot be empty/.test(await text("#nameError")), await text("#nameError"));
  await type("nameInput", "Field notes");
  await key("Enter");
  await until(async () => (await count("#projectList .nav-btn.project")) === 1);
  check("typed and confirmed with Enter, the project is in the list and its page is open", (await text("#projectList .nav-btn.project .label")) === "Field notes" && (await text("#headline")) === "Field notes" && (await page("document.getElementById('nameDialog').open")) === false);

  await pressId("newChat");
  await until(async () => (await count("#projectList .side-sub")) === 1);
  const seatsNow = async (kind) => (await view()).current.rosters[kind];
  check("a new conversation is a direct chat, with one assistant and no lead or orchestrator", (await page("document.getElementById('mode').value")) === "direct" && (await count("#people .person")) === 1 && (await count("#people .leads")) === 0 && (await seatsNow("direct")).length === 1, await text("#people"));
  check("the message box has the keyboard, and the page says messages are not sent", (await page("document.activeElement?.id")) === "messageInput" && /saved here and not sent to an AI/.test(await text("#composerNote")), `${await page("`${document.activeElement?.tagName}#${document.activeElement?.id} in a page ${document.hasFocus() ? 'with' : 'without'} the keyboard, visible ${document.visibilityState}, dialog ${document.querySelector('dialog[open]')?.id ?? 'none'}`")} \u{b7} ${await text("#composerNote")}`);

  console.log("[writing]");
  await win.webContents.insertText("A first line");
  await key("Enter", ["shift"]);
  await sleep(400);
  check("Shift+Enter starts a new line and does not send", (await count(".message")) === 0 && (await page("document.getElementById('messageInput').value")) === "A first line\n");
  await win.webContents.insertText("and a second.");
  await key("Enter");
  await until(async () => (await count(".message")) === 1);
  check("Enter saves the message, with its line break, as yours", (await text(".message.user p")) === "A first line\nand a second." && (await text(".message.user h2")).startsWith("You"), await text(".message.user p"));
  check("it is marked as saved here and not sent", (await text(".message.user h2")) .toLowerCase().includes("saved here, not sent"), await text(".message.user h2"));
  await sleep(700);
  check("nothing answers: no reply is made up", (await count(".message")) === 1 && (await count(".message:not(.user)")) === 0);
  check("the box is empty again", (await page("document.getElementById('messageInput').value")) === "");

  await press("document.querySelector('#projectList .side-sub')?.parentElement.querySelector('.row-menu')");
  await menuItem("Rename");
  await until(() => page("document.getElementById('nameDialog').open"));
  await type("nameInput", "Planning");
  await type("topicInput", "What we decide this week");
  await pressId("nameOk");
  await until(async () => (await text("#headline")) === "What we decide this week");
  check("renamed, with a topic: the topic is the heading and the title is in the list and beside it", (await page("document.getElementById('headline').title")) === "Planning" && (await text("#headline")) === "What we decide this week" && (await text("#projectList .side-sub .label")) === "Planning");

  console.log("[modes and the team]");
  // Since H4 (D193) a chat of the person's in this mode is a Team Lead chat:
  // its team is the group chat's AIs, and nothing is configured by hand.
  // O1's hand-built orchestra is the sample's, checked with the sample below.
  check("the mode is set to Team Lead (by the script; a native list cannot be pressed from here)", (await choose("document.getElementById('mode')", "orchestra")) === "orchestra" && (await page("document.getElementById('mode').selectedOptions[0].textContent")) === "Team lead");
  const askedFirst = async () => (await page("document.getElementById('messageInput').placeholder")) === "Add the AIs of your team first\u{2026}";
  await until(askedFirst);
  check("with no AI of this build, the team is empty, and an AI can be added beside the names; there is no handoff preview", (await count("#people .person")) === 0 && (await count("#people .people-add")) === 1 && (await page("document.getElementById('handoffBlock').hidden || document.getElementById('inspector').hidden")) === true, await text("#people"));
  check("the box asks for the AIs first", (await page("document.getElementById('messageInput').placeholder")) === "Add the AIs of your team first\u{2026}", await page("document.getElementById('messageInput').placeholder"));
  check("back to Direct chat (set by the script): the direct team is as it was", (await choose("document.getElementById('mode')", "direct")) === "direct" && (await until(async () => (await count("#people .person")) === 1 && !(await askedFirst()))));
  await choose("document.getElementById('mode')", "orchestra");
  check("and Team lead is as it was left", (await until(askedFirst)) && (await count("#people .person")) === 0);

  console.log("[the theme, reduced motion and the tabs]");
  const before = await page("document.documentElement.dataset.theme");
  await pressId("theme");
  await until(async () => (await page("document.documentElement.dataset.theme")) !== before);
  const themeNow = await page("document.documentElement.dataset.theme");
  check("the theme button changes the theme", themeNow !== before && ["dark", "light"].includes(themeNow), `${before} -> ${themeNow}`);
  // Reduce motion is in Settings since H3 (D178).
  await pressId("settingsBtn");
  const general = "document.querySelector('#settingsPage [data-pane=general]')";
  await until(() => page(`!document.getElementById('settingsPage').hidden && ${general}.hidden === false`));
  await pressId("reduceMotion");
  await until(() => page("document.body.classList.contains('reduce')"));
  // The page drawn again after a change leaves the section in Settings shown (H6, D264).
  check("a change in Settings leaves its section shown when the page is drawn again", (await page(`${general}.hidden`)) === false && (await page("document.getElementById('reduceMotion').getBoundingClientRect().height")) > 0);
  await press("document.querySelector('#projectList .side-sub')");
  await until(() => page("document.getElementById('settingsPage').offsetParent === null && !document.getElementById('stage').hidden"));
  check("Reduce motion turns animation off for the whole page", (await page("document.body.classList.contains('reduce') && getComputedStyle(document.querySelector('#send')).transitionDuration")) === "0s");
  await pressId("tab-activity");
  await until(() => page("!document.getElementById('activity').hidden"));
  const ledger = await page("[...document.querySelectorAll('#timeline .timeline-row')].map((row) => row.dataset.type).join()");
  check("the Activity page shows the ledger of this conversation, the newest first", ledger === "conversation.mode_changed,conversation.mode_changed,conversation.mode_changed,conversation.renamed,message.added,conversation.created", ledger);
  // Pages beside a chat (D372): Files, Memory, Activity here.
  await page("document.getElementById('tab-activity').focus(); 0");
  await key("Left");
  check("the arrow keys go from one page's button to the next, and open nothing by themselves", (await page("document.activeElement.id")) === "tab-memory" && (await page("document.getElementById('memory').hidden")) === true);
  await key("Enter");
  await until(() => page("!document.getElementById('memory').hidden"));
  check("Enter opens the page", (await page("document.getElementById('tab-memory').getAttribute('aria-selected')")) === "true");

  console.log("[files, chosen through a stood-in file dialog]");
  nextPick = Object.values(files).map((file) => file.path);
  await pressId("tab-files");
  await until(() => page("!document.getElementById('files').hidden"));
  await press(byText("#files button", "Add"));
  await until(async () => (await count("#assetGrid .asset")) === Object.keys(files).length);
  check("every chosen file is in the library", (await count("#assetGrid .asset")) === Object.keys(files).length, `${Object.keys(files).length} files`);
  const card = (name) => `[...document.querySelectorAll("#assetGrid .asset")].find((node) => node.querySelector("b").textContent === ${JSON.stringify(name)})`;
  await until(() => page(`${card("picture.png")}?.querySelector("img")?.naturalWidth > 0`));
  check("a picture is shown from the file itself", (await page(`(() => { const i = ${card("picture.png")}.querySelector("img"); return [i.naturalWidth, i.naturalHeight].join("x"); })()`)) === "120x80");
  check("a file that claims to be a picture and is not is listed, and not shown", (await page(`${card("not-really.png")}.querySelector("img") === null`)) === true);
  check("the files were not touched", Object.values(files).every((file) => readFileSync(file.path).equals(file.bytes)));

  const openCard = async (name) => {
    await press(card(name));
    await until(() => page("document.getElementById('fileDialog').open && document.querySelector('#fileView').textContent !== 'Opening\u{2026}'"));
  };
  const closeFile = async () => {
    await press(byText("#fileActions button", "Close"));
    await until(() => page("!document.getElementById('fileDialog').open"));
  };
  await openCard("tone.wav");
  await until(() => page("document.querySelector('#fileView audio')?.readyState >= 1"));
  const sound = await page("(() => { const a = document.querySelector('#fileView audio'); return a ? [a.readyState >= 1, a.duration > 0.3 && a.duration < 0.8, a.controls].join() : 'none'; })()");
  check("a sound can be played: the player has loaded it and knows how long it is", sound === "true,true,true", sound);
  check("its view says where the file is and that it is linked, not copied", /tone\.wav/.test(await text("#fileFacts")) && (await text("#fileFacts")).includes(files.wav.path) && /\.wav/.test(await text("#fileFacts")));
  await press(byText("#fileActions button", "Show in folder"));
  check("Show in folder asks the system's file manager for that file, and nothing else", revealed.length === 1 && revealed[0] === files.wav.path, revealed.join());
  await closeFile();
  if (files.webm) {
    await openCard("film.webm");
    await until(() => page("document.querySelector('#fileView video')?.videoWidth > 0"), 10_000);
    const moving = await page("(() => { const v = document.querySelector('#fileView video'); return v ? [v.videoWidth, v.videoHeight, v.controls].join() : 'none'; })()");
    check("a film can be played: the player has loaded it and knows its size", moving === "160,120,true", moving);
    await closeFile();
    const part = await served(`asset/${(await view()).current.library.find((asset) => asset.name === "film.webm").id}`, { range: "bytes=0-99" });
    check("media is sent in the parts that are asked for", part.status === 206 && part.bytes === 100 && part.range === `bytes 0-99/${files.webm.bytes.length}` && part.type === "video/webm" && /sandbox/.test(part.policy), JSON.stringify(part));
  }
  await openCard("notes.md");
  check("a text file is shown as text, exactly as it is", (await text("#fileView pre")) === files.md.bytes.toString("utf8"));
  await closeFile();
  await openCard("paper.pdf");
  check("a PDF is listed with what is known about it, and the page says it is not shown inside the app yet", /not shown inside the app yet/.test(await text("#fileView")) && /Document|PDF|Other/i.test(await text("#fileFacts")), await text("#fileView"));
  await closeFile();
  const library = (await view()).current.library;
  const textId = library.find((asset) => asset.name === "notes.md").id;
  check("only what is shown as a picture or as media is ever sent as bytes", (await served(`asset/${textId}`)).status === 404 && (await served(`asset/${library.find((asset) => asset.name === "not-really.png").id}`)).status === 404 && (await served(`asset/${library.find((asset) => asset.name === "paper.pdf").id}`)).status === 404);

  console.log("[a file that goes away, and comes back]");
  const moved = join(FILES, "tone-moved.wav");
  copyFileSync(files.wav.path, moved);
  rmSync(files.wav.path);
  await pressId("tab-activity");
  await pressId("tab-files");
  await until(async () => (await page(`${card("tone.wav")}?.classList.contains("problem")`)) === true);
  check("looked at again, the file is shown as missing, and its record is still there", /Missing: the file is no longer where it was/.test(await page(`${card("tone.wav")}.textContent`)) && (await count("#assetGrid .asset")) === Object.keys(files).length);
  await openCard("tone.wav");
  nextPick = [files.png.path];
  await pressId("fileRelink");
  await until(() => page("document.getElementById('confirmDialog').open"));
  check("offered a different file, the app says it is a different file and asks", (await text("#confirmTitle")) === "That is a different file" && /content is different/.test(await text("#confirmNote")), await text("#confirmNote"));
  await pressId("confirmNo");
  await until(() => page("!document.getElementById('confirmDialog').open"));
  check("declined, the record still says missing", (await view()).current.library.find((asset) => asset.name === "tone.wav").status === "missing");
  nextPick = [moved];
  await pressId("fileRelink");
  await until(async () => (await view()).current.library.find((asset) => asset.name === "tone.wav").status === "available");
  const relinked = (await view()).current.library.find((asset) => asset.name === "tone.wav");
  check("given the same sound at its new place, it is linked again", relinked.status === "available" && relinked.path === moved, relinked.path);
  await until(() => page("document.querySelector('#fileView audio')?.readyState >= 1"));
  check("and plays again", (await page("document.querySelector('#fileView audio')?.duration > 0.3")) === true);
  await closeFile();

  // From the independent review of 1b1da72: a yes to a file whose content is
  // not the one that was linked is a yes to one content.
  console.log("[a file whose content changes where it is]");
  const notes = async () => (await view()).current.library.find((asset) => asset.name === "notes.md");
  const linkedAs = (await notes()).sha256;
  writeFileSync(files.md.path, "A second version of the notes.\n");
  await pressId("tab-activity");
  await pressId("tab-files");
  await until(async () => (await page(`${card("notes.md")}?.classList.contains("problem")`)) === true);
  check("looked at again, the file is shown as changed since it was linked", /Changed since it was linked/.test(await page(`${card("notes.md")}.textContent`)) && (await notes()).sha256 === linkedAs);
  await openCard("notes.md");
  await pressId("fileKeep");
  await until(() => page("document.getElementById('confirmDialog').open"));
  const question = await text("#confirmNote");
  check(
    "Keep this version asks first, and names the content the yes would be for; nothing is taken yet",
    (await text("#confirmTitle")) === "Keep the file as it is now?" && new RegExp(`fingerprint beginning ${sha256("A second version of the notes.\n").slice(0, 16)}\\.`).test(question) && /Your yes is to exactly this content/.test(question) && (await notes()).status === "changed",
    question,
  );
  // The file changes once more while the question is on screen.
  const third = "A third version, written while the question was open.\n";
  writeFileSync(files.md.path, third);
  await pressId("confirmYes");
  await until(async () => /changed since you were asked/.test((await text("#fileError")) ?? ""));
  check("the file changed while the question was open: the yes does not cover it, nothing is linked, and the page says so", /has changed since you were asked about it, so your yes does not cover it\. Nothing was linked\./.test(await text("#fileError")) && (await notes()).status === "changed" && (await notes()).sha256 === linkedAs, await text("#fileError"));
  await pressId("fileKeep");
  await until(() => page("document.getElementById('confirmDialog').open"));
  await pressId("confirmYes");
  await until(async () => (await notes()).status === "available");
  await until(async () => (await text("#fileView pre")) === third);
  check("asked again about the file as it is now, and answered, that content is the linked file", (await notes()).status === "available" && (await notes()).sha256 === sha256(third) && (await text("#fileView pre")) === third);
  await closeFile();

  console.log("[a file attached to a message]");
  await pressId("pageClose");
  nextPick = [files.png.path];
  await pressId("attach");
  await menuItem("Attach");
  await until(async () => (await count("#draftFiles .draft-file")) === 1);
  check("the attached file waits with the message being written", (await text("#draftFiles .draft-file span")) === "picture.png");
  await pressId("messageInput");
  await win.webContents.insertText("With a picture.");
  await pressId("send");
  await until(async () => (await count(".message")) === 2);
  await until(() => page("document.querySelector('.message .inline-image')?.naturalWidth > 0"));
  check("sent, the message carries the picture", (await page("document.querySelector('.message:last-of-type .inline-image')?.naturalWidth")) === 120 && (await count("#draftFiles .draft-file")) === 0);
  await pressId("messageInput");
  await win.webContents.insertText("An unfinished thought, left in the box.");
  await sleep(900);

  console.log("[the sample workspace]");
  const ownEvents = service.records.eventCount();
  await pressId("projectAdd");
  await menuItem("Add the sample workspace");
  await until(async () => (await text("#stripLabel")) === "Sample data" && (await page("document.getElementById('strip').hidden")) === false);
  check("added on request, and the strip says that what is on screen is sample data", (await text("#stripLabel")) === "Sample data" && (await page("document.getElementById('strip').hidden")) === false && /Sample events and usage/.test(await text("#stripText")));
  const labels = (selector) => page(`[...document.querySelectorAll(${JSON.stringify(selector)})].map((n) => n.textContent).join()`);
  check(
    "the sample sits in a section of its own, named Sample workspace, with every name whole",
    (await page("document.getElementById('sampleSection').hidden")) === false &&
      (await text("#sampleTitle")).startsWith("Sample workspace") &&
      (await labels("#sampleList .nav-btn.project .label")) === "Workspace app,Lore-Forge,Stage lights" &&
      (await labels("#sampleList .nav-btn:not(.project):not(.side-sub) .label")) === "A smaller orchestra,Creative experiments" &&
      (await labels("#sampleList .side-sub .label")) === "Workspace design,Provider research",
    await labels("#sampleList .label"),
  );
  check(
    "the person's own project stays under PROJECTS, with nothing of the sample among it, and no row carries a pill",
    (await labels("#projectList .nav-btn.project .label")) === "Field notes" && (await page("document.getElementById('recentSection').hidden")) === true && (await count("#projectList .pill, #recentList .pill, #sampleList .pill")) === 0,
    await labels("#projectList .label"),
  );
  // The sample's team and its replay are on the Plan page beside the chat (D372).
  await pressId("tab-plan");
  await until(async () => (await count("#teamMap .node")) === 5);
  const heads = await page("[...document.querySelectorAll('.message h2')].map((n) => n.textContent)");
  check("its messages, its handoff and its team are each marked as sample", heads.length === 2 && heads.every((head) => /sample/i.test(head)) && (await text(".delegate")).includes("Sample") && (await text("#teamCount")) === "5 sample, 0 connected" && /^Sample data/.test(await text(".day")), `${heads.join(" | ")} | ${await text(".delegate")} | ${await text("#teamCount")} | ${await text(".day")}`);
  check(
    "every seat on the map says it is configured and not connected: being shown is not being active",
    (await page("[...document.querySelectorAll('#teamMap .node')].every((n) => n.dataset.connected === 'false' && /Configured, not connected\\. Nothing is running\\./.test(n.getAttribute('aria-label')) && !n.classList.contains('active'))")) === true && (await count("#teamMap .node")) === 5,
    await page("document.querySelector('#teamMap .node').getAttribute('aria-label')"),
  );
  check("it connects nothing", (await view()).liveCount === 0);

  const eventsBefore = service.records.eventCount();
  const tokensNow = async () => JSON.stringify((await view()).current.usage ?? null);
  const tokensBefore = await tokensNow();
  await pressId("play");
  await until(async () => (await text("#runLabel")) === "Simulated");
  check("Preview run replays the recorded sample handoffs, labelled as simulated", (await text("#runLabel")) === "Simulated" && (await text("#eventTitle")) === "GPT \u{2192} Opus 5.5" && (await count("#teamMap .node.active")) === 1 && (await page("document.querySelector('#teamMap .node.active').dataset.role")) === "orchestrator" && (await count("#teamMap .flow-lines path.active")) === 1, await text("#eventTitle"));
  await pressId("pause");
  check("paused, nothing is lit: no animation implies work that is not happening", (await text("#runLabel")) === "Demo paused" && (await count("#teamMap .node.active")) === 0 && (await count("#teamMap .flow-lines path.active")) === 0 && (await text("#eventDetail")) === "No model or background task is running.");
  await sleep(1_700);
  check("and it stays paused", (await text("#runLabel")) === "Demo paused");
  await pressId("stop");
  check("the replay wrote nothing: the ledger and the usage figures are as they were", service.records.eventCount() === eventsBefore && (await tokensNow()) === tokensBefore && (await text("#runLabel")) === "Not live", `${eventsBefore} events, ${tokensBefore} tokens`);
  check("the link to the sample handoff's context says sample, and no link in the sample says that anything was sent", (await page(byText(".chat-tools button", "Inspect sample context") + " !== undefined")) && (await page(`[...document.querySelectorAll(".chat-tools button")].every((node) => !/sent/i.test(node.textContent))`)), await page(`[...document.querySelectorAll(".chat-tools button")].map((node) => node.textContent.trim()).join(" | ")`));
  await press(byText(".chat-tools button", "Inspect sample context"));
  await until(() => page("document.getElementById('contextDialog').open"));
  check("the sample handoff can be looked into, and says nothing was sent", /Sample context package/.test(await text("#contextNote")) && /Nothing was sent to any model/.test(await text("#contextBody")) && /Goal: Build the smallest useful workspace slice\./.test(await text("#contextBody")));
  await press("document.querySelector('#contextDialog .close')");
  await until(() => page("!document.getElementById('contextDialog').open"));
  check("adding the sample left the person's own ledger whole and added one line to it", service.records.count("events", "origin <> 'fixture'") === ownEvents + 1);

  // With a sample project open, a new conversation is the person's own: it
  // is filed among theirs, not in the sample.
  await pressId("newChat");
  await until(async () => (await count("#recentList .nav-btn")) === 1);
  check(
    "a conversation started while the sample is open is the person's own, listed under RECENT and not in the sample",
    (await labels("#recentList .nav-btn .label")) === "New conversation" && (await labels("#sampleList .side-sub .label")) === "" && (await page("document.getElementById('strip').hidden")) === true && (await view()).current.project === null && (await count("#sampleList .nav-btn.project")) === 3,
    JSON.stringify([await labels("#recentList .nav-btn .label"), await labels("#sampleList .label"), (await view()).current.project, await page("document.getElementById('strip').hidden")]),
  );
  check("the sample can be removed from its section's own control, which asks first and was not pressed here", (await page("document.getElementById('sampleRemove').getAttribute('aria-label')")) === "Remove the sample workspace" && (await view()).sampleLoaded === true);

  // Back to the person's own conversation, where stage 2 will look.
  await press("document.querySelector('#projectList .nav-btn.project')");
  await until(async () => (await view()).current?.project?.name === "Field notes");
  await until(async () => (await page("document.getElementById('strip').hidden")) === true);
  check("the unfinished thought is back in the box of the conversation it was typed in", (await page("document.getElementById('messageInput').value")) === "An unfinished thought, left in the box.", JSON.stringify([(await view()).current?.conversation?.title, await page("document.getElementById('messageInput').value"), await page("document.querySelector('.shell').dataset.place")]));

  const final = await view();
  writeFileSync(
    NOTES,
    JSON.stringify({
      theme: themeNow,
      conversationId: final.current.conversation.id,
      events: service.records.eventCount(),
      lastEvents: final.current.events.slice(-3).map((event) => event.summary),
      library: final.current.library.map((asset) => [asset.name, asset.status, asset.sha256]),
      files: Object.keys(files).length,
    }),
  );
  workspace.stop();
  finish("A new workspace, used through the real window.");
}

// =====================================================================================
async function stageTwo() {
  const left = JSON.parse(readFileSync(NOTES, "utf8"));
  const workspace = await startWorkspace({ dataDir: DATA, show: false, size: SIZE, ...stoodIn });
  const { win, service, db } = workspace;
  showOffScreen(win);
  const { page, text, count, pressId, view } = driver(win);
  await until(() => page("document.body.dataset.ready === 'true'"));

  console.log("[the same workspace, in a program that was started afresh]");
  check("the file was opened, not made anew, and nothing was seeded twice", db.created === false && db.migratedFrom === null && service.records.count("presets") === 3 && service.records.count("connections") === 3);
  check("the same project and the same conversation are open", (await view()).current?.project?.name === "Field notes" && (await page("document.getElementById('headline').title")) === "Planning" && (await text("#headline")) === "What we decide this week" && (await view()).current.conversation.id === left.conversationId);
  const labels = (selector) => page(`[...document.querySelectorAll(${JSON.stringify(selector)})].map((n) => n.textContent).join()`);
  check(
    "the person's own project is under PROJECTS and the sample is still apart, under Sample workspace",
    (await labels("#projectList .nav-btn.project .label")) === "Field notes" && (await labels("#sampleList .nav-btn.project .label")) === "Workspace app,Lore-Forge,Stage lights" && (await text("#sampleTitle")).startsWith("Sample workspace") && (await labels("#recentList .nav-btn .label")) === "New conversation",
    await labels("#sampleList .label"),
  );
  check("the mode is Team Lead, as it was left", (await page("document.getElementById('mode').value")) === "orchestra" && (await page("document.getElementById('messageInput').placeholder")) === "Add the AIs of your team first\u{2026}");
  check("the other modes' teams are there too", (await view()).current.rosters.direct.length === 1 && (await view()).current.rosters.group.length === 3);
  check("both messages are there, in order, marked as not sent", (await page("[...document.querySelectorAll('.message p')].map((n) => n.textContent).join(' | ')")) === "A first line\nand a second. | With a picture." && (await count(".message.user")) === 2);
  await until(() => page("document.querySelector('.message .inline-image')?.naturalWidth > 0"));
  check("the attached picture is shown again from its file", (await page("document.querySelector('.message:last-of-type .inline-image')?.naturalWidth")) === 120);
  check("the unfinished thought is still in the box", (await page("document.getElementById('messageInput').value")) === "An unfinished thought, left in the box.");
  check("the theme and reduced motion are as they were chosen", (await page("document.documentElement.dataset.theme")) === left.theme && (await page("document.body.classList.contains('reduce')")) === true && (await view()).settings.reduceMotion === true, left.theme);
  check("the chat is shown alone, as it was left", (await page("document.getElementById('inspector').hidden")) === true);
  check("the ledger has every line it had, and no more", service.records.eventCount() === left.events && JSON.stringify((await view()).current.events.slice(-3).map((event) => event.summary)) === JSON.stringify(left.lastEvents), `${left.events} lines`);
  check("it cannot be rewritten in the file either", (() => { try { db.run("UPDATE events SET summary = 'x'"); return false; } catch (error) { return /append-only/.test(error.message); } })());
  await pressId("tab-files");
  await until(async () => (await count("#assetGrid .asset")) === left.files);
  check("the library holds the same files, with the same fingerprints", JSON.stringify((await view()).current.library.map((asset) => [asset.name, asset.status, asset.sha256])) === JSON.stringify(left.library), `${left.files} files`);
  check("the file that had moved is still linked at its new place", (await view()).current.library.find((asset) => asset.name === "tone.wav").path === join(FILES, "tone-moved.wav"));
  check("connections are as they were: described, none live", (await view()).connections.every((connection) => connection.status.live === false));
  await pressId("pageClose");

  workspace.stop();
  finish("Everything written in stage 1 survived the restart.");
}

// =====================================================================================
async function stageThree() {
  const file = workspaceFile(DATA);
  const before = readFileSync(file);
  console.log("[a workspace file that is not a database]");
  let error = null;
  try {
    const workspace = await startWorkspace({ dataDir: DATA, show: false, size: SIZE, ...stoodIn });
    workspace.stop();
  } catch (caught) {
    error = caught;
  }
  check("the app refuses to open it, and says it was left as it is", error?.code === "not_a_database" && /left as it is/.test(error.message), error?.message);
  check("no window was opened", BrowserWindow.getAllWindows().length === 0);
  check("the file is byte for byte what it was, and no empty workspace took its place", readFileSync(file).equals(before) && !existsSync(join(DATA, "workspace", "backups")));
  finish("A file that cannot be read is refused and left alone.");
}

// Nothing is awaited at the top of the file: Electron becomes ready only once
// its entry point has finished.
(STAGE === 1 ? stageOne : STAGE === 2 ? stageTwo : stageThree)();
