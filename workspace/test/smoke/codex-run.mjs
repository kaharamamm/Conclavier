// A coding session in the real window, driven the way a person drives it:
// real presses of the pointer, held as long as a person holds them, on the
// Connections dialog and the coding-session dialog.
//
// Run through codex-drive.mjs. What answers is dev/codex-fixture.mjs, a
// stand-in for Codex's app-server started over real pipes: not Codex, not an
// AI, no sign-in, no network. Local evidence only.

import { giveUpAfter, sleep, throwawayData, until, showOffScreen } from "./harness.mjs";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { app } from "electron";
import { ACTION_NAMES } from "../../src/shell/actions.mjs";
import { registerAppScheme } from "../../src/shell/lockdown.mjs";
import { startWorkspace } from "../../src/shell/window.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const arg = (name) => process.argv.find((entry) => entry.startsWith(`--${name}=`))?.slice(name.length + 3) ?? null;
const DATA = arg("data");
const PICTURES = arg("pictures");
const NODE = arg("node");
if (!DATA || !PICTURES || !NODE) {
  console.error("run this through codex-drive.mjs: it needs --data, --pictures and --node");
  app.exit(2);
}
giveUpAfter(150);
app.commandLine.appendSwitch("disable-features", "CalculateNativeWinOcclusion");
app.commandLine.appendSwitch("force-device-scale-factor", "1");
registerAppScheme();
throwawayData("o2c-codex", DATA);
// Closing the last window does not end this check: it ends when its checks are done.
app.on("window-all-closed", () => {});

const FIXTURE = join(here, "..", "..", "dev", "codex-fixture.mjs");
const REPORT = join(DATA, "fixture-report.jsonl");
let failures = 0;
let checks = 0;
function check(label, ok, detail = "") {
  checks += 1;
  if (!ok) failures += 1;
  console.log(`  ${ok ? "PASS" : "FAIL"}  ${label}${detail !== "" && detail !== undefined ? `  (${String(detail).slice(0, 260)})` : ""}`);
}
const fixtureReport = () => (existsSync(REPORT) ? readFileSync(REPORT, "utf8").trim().split("\n").filter(Boolean).map((line) => JSON.parse(line)) : []);

async function run() {
  const workspace = await startWorkspace({
    dataDir: DATA,
    show: false,
    size: { width: 1360, height: 900 },
    codex: { command: NODE, prefixArgs: [FIXTURE, `--report=${REPORT}`, "--account=chatgpt", "--words-ms=4"], codexHome: join(DATA, "codex-home"), root: join(DATA, "coding"), simulated: true },
    async prepare(service, host) {
      const id = service.saveConnection({ label: "Simulated Codex", provider: "Codex", route: "subscription", notes: "A stand-in for Codex's app-server, for this check." }).id;
      const checked = await host.checkConnection({ id });
      if (!checked.ok) throw new Error(`the stand-in could not be checked: ${checked.message}`);
    },
  });
  const { win, db } = workspace;
  showOffScreen(win);
  const page = (script) => win.webContents.executeJavaScript(script, true);
  await until(() => page("document.body.dataset.ready === 'true'"));
  async function press(expression, { hold = 120 } = {}) {
    const spot = await page(`(() => { const el = ${expression}; if (!el) return null; el.scrollIntoView({ block: "center" }); const r = el.getBoundingClientRect(); return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) }; })()`);
    if (!spot) return false;
    await sleep(40);
    win.webContents.sendInputEvent({ type: "mouseMove", x: spot.x, y: spot.y });
    await sleep(25);
    win.webContents.sendInputEvent({ type: "mouseDown", x: spot.x, y: spot.y, button: "left", clickCount: 1 });
    await sleep(hold);
    win.webContents.sendInputEvent({ type: "mouseUp", x: spot.x, y: spot.y, button: "left", clickCount: 1 });
    await sleep(80);
    return true;
  }
  async function picture(name) {
    try {
      win.webContents.invalidate();
      await sleep(250);
      const image = await win.webContents.capturePage();
      if (!image.isEmpty()) writeFileSync(join(PICTURES, `${name}.png`), image.toPNG());
    } catch {
      console.log(`  NOTE  the picture "${name}" could not be taken`);
    }
  }
  const text = (selector) => page(`document.querySelector(${JSON.stringify(selector)})?.textContent ?? null`);
  const lastTurn = () => db.get("SELECT * FROM coding_turns ORDER BY created_at DESC, rowid DESC LIMIT 1");
  const pendingCard = "document.querySelector('.coding-question[data-status=\"pending\"]')";
  async function give(task) {
    await page("document.getElementById('codingInput').focus(); 0");
    await win.webContents.insertText(task);
    await sleep(60);
    await press("document.getElementById('codingSend')");
  }

  console.log("[what the page can reach]");
  const names = await page("Object.keys(window.workspace).sort().join()");
  check("the page reaches exactly the named actions, the seven of coding sessions among them", names === [...ACTION_NAMES].sort().join() && ["startCodingSession", "sendCodingTurn", "answerCodingQuestion", "interruptCodingTurn"].every((name) => names.split(",").includes(name)), `${names.split(",").length} actions`);

  console.log("[the Connections dialog]");
  // The connections are opened from Settings, Accounts (D372).
  const openConnections = async () => {
    await press("document.getElementById('settingsBtn')");
    await press("[...document.querySelectorAll('#settingsPage button')].find((node) => node.textContent.trim() === 'Accounts')");
    await press("document.querySelector('#accConnections button')");
    await until(() => page("document.getElementById('connectionsDialog').open"));
  };
  await openConnections();
  const row = await page("(() => { const el = [...document.querySelectorAll('#connectionItems .connection-item')].find((n) => n.querySelector('b').textContent === 'Simulated Codex'); return { pill: el.querySelector('.tag').textContent, notes: [...el.querySelectorAll('small')].map((n) => n.textContent).join(' | '), buttons: [...el.querySelectorAll('button')].map((n) => n.textContent).join() }; })()");
  check("the connection reads as a simulated, ready runtime of coding sessions, and offers to start one", row.pill === "Simulated, Ready" && /not Codex: nothing is signed in, and no AI is involved/.test(row.notes) && row.buttons.includes("Start coding session"), JSON.stringify(row));

  console.log("[a session, and a command Codex asks about]");
  await press("document.querySelector('#connectionItems [data-coding]')");
  await until(() => page("document.getElementById('codingDialog').open"));
  await until(async () => /This session\u{2019}s folder/u.test((await text("#codingIntro")) ?? ""));
  const session = db.get("SELECT * FROM coding_sessions");
  check("a real press starts a session in a new folder of its own, and the dialog says where, and that it is simulated and runs nothing", session !== undefined && (await text("#codingIntro")).includes(session.workspace_path) && /Simulated: a test program on this PC answers, not Codex\. It runs no command and reaches nothing\./.test(await text("#codingIntro")), await text("#codingIntro"));
  // A command Codex asks about is one it wants to run with more than its sandbox allows: the app says no by itself.
  await give("command please");
  await until(() => lastTurn().status === "completed", 10_000);
  const commandCard = await page("(() => { const el = [...document.querySelectorAll('.coding-question')].at(-1); return { title: el.querySelector('b').textContent, status: el.dataset.status, state: el.querySelector('.coding-question-state').textContent, pres: [...el.querySelectorAll('pre')].map((n) => n.textContent), labels: [...el.querySelectorAll('small')].map((n) => n.textContent), buttons: el.querySelector('.coding-answer').hidden }; })()");
  check("a command Codex asks about is refused by the app, shown with where it starts and why, and offers no yes", commandCard.title === "Codex asked to run a command with more than its sandbox allows" && commandCard.status === "refused" && /Refused by the app\. It asks to run a command with more than Codex\u{2019}s sandbox allows/u.test(commandCard.state) && commandCard.pres[0] === "echo hello" && commandCard.labels.includes("Starts in") && commandCard.buttons === true, JSON.stringify(commandCard));
  check("nothing but a no was written to Codex for it", fixtureReport().filter((entry) => entry.answered).map((entry) => entry.answered.result?.decision).join() === "decline");
  await picture("01-question");

  console.log("[a change: a key is not a yes; declined; allowed once]");
  await give("write a note");
  await until(() => page(`Boolean(${pendingCard})`), 10_000);
  const card = await page(`(() => { const el = ${pendingCard}; return { title: el.querySelector('b').textContent, pres: [...el.querySelectorAll('pre')].map((n) => n.textContent).join('|'), disabled: [...el.querySelectorAll('.coding-answer button')].map((b) => b.disabled) }; })()`);
  check("a change is shown whole, the file and every line of it, and cannot be answered at first", card.title === "Codex asks to change files" && card.pres === "+Written by a test program, in the session's own folder.\n" && card.disabled.every(Boolean), JSON.stringify(card));
  await picture("02-change");
  await until(() => page(`[...${pendingCard}.querySelectorAll('.coding-answer button')].every((b) => !b.disabled)`), 4_000);
  // A key on the focused button is not a press of the pointer: no answer.
  await page(`${pendingCard}.querySelector('[data-answer="accept"]').focus(); 0`);
  win.webContents.sendInputEvent({ type: "keyDown", keyCode: "Enter" });
  win.webContents.sendInputEvent({ type: "char", keyCode: "\r" });
  win.webContents.sendInputEvent({ type: "keyUp", keyCode: "Enter" });
  win.webContents.sendInputEvent({ type: "keyDown", keyCode: "Space" });
  win.webContents.sendInputEvent({ type: "keyUp", keyCode: "Space" });
  await sleep(400);
  check("Enter or Space on the focused yes is not a yes: the question still waits, and nothing more was written to Codex", db.get("SELECT status FROM coding_approvals ORDER BY created_at DESC LIMIT 1").status === "pending" && fixtureReport().filter((entry) => entry.answered).length === 1);
  await press(`${pendingCard}.querySelector('[data-answer="decline"]')`);
  await until(() => lastTurn().status === "completed", 10_000);
  check("a real press on Decline is a no, and nothing is written in the folder", db.get("SELECT status FROM coding_approvals ORDER BY created_at DESC LIMIT 1").status === "declined" && !existsSync(join(session.workspace_path, "notes.txt")));
  await give("write a note");
  await until(() => page(`Boolean(${pendingCard})`), 10_000);
  await until(() => page(`[...${pendingCard}.querySelectorAll('.coding-answer button')].every((b) => !b.disabled)`), 4_000);
  await press(`${pendingCard}.querySelector('[data-answer="accept"]')`);
  await until(() => lastTurn().status === "completed", 10_000);
  const accepted = db.get("SELECT status, decided_by, answer FROM coding_approvals ORDER BY created_at DESC LIMIT 1");
  check("a real press on Allow once is a yes, on record as the person's, written once, and the change is made in the folder", accepted.status === "accepted" && accepted.decided_by === "person" && fixtureReport().filter((entry) => entry.answered).map((entry) => entry.answered.result?.decision).join() === "decline,decline,accept" && existsSync(join(session.workspace_path, "notes.txt")), JSON.stringify(accepted));

  console.log("[one the app refuses]");
  await give("escape now");
  await until(() => lastTurn().status === "completed", 10_000);
  const refused = await page("(() => { const el = [...document.querySelectorAll('.coding-question')].at(-1); return { status: el.dataset.status, state: el.querySelector('.coding-question-state').textContent, buttons: el.querySelector('.coding-answer').hidden }; })()");
  check("a command outside the folder is refused by the app, says so and why, and offers no yes", refused.status === "refused" && /Refused by the app\. The command would run outside the session/.test(refused.state) && refused.buttons === true, JSON.stringify(refused));
  await picture("03-refused");

  console.log("[stopping, and a process that ends]");
  await give("slow and long");
  await until(() => page("!document.getElementById('codingStop').hidden && !document.getElementById('codingStop').disabled"), 10_000);
  await sleep(300);
  await press("document.getElementById('codingStop')");
  await until(() => lastTurn().ended_at !== null, 10_000);
  check("a real press on Stop stops the turn, confirmed by Codex", lastTurn().status === "cancelled" && lastTurn().stop_confirmed === 1);
  await give("crash now");
  await until(() => lastTurn().ended_at !== null, 10_000);
  await until(() => page("!document.getElementById('codingResume').hidden"), 5_000);
  check("a process that ends in the middle: outcome not known, and the dialog offers to take the session up again", lastTurn().status === "unknown" && (await text("#codingStatus")) === "Codex is not running for this session");
  await picture("04-process-ended");
  await press("document.getElementById('codingResume')");
  await until(async () => (await text("#codingStatus")) === "Ready for a task", 10_000);
  await give("Still there?");
  await until(() => lastTurn().status === "completed", 10_000);
  check("taken up again by a press, a new task completes, and nothing was given to Codex twice", fixtureReport().filter((entry) => entry.in?.method === "turn/start").length === 7);

  console.log("[a question left waiting when the window closes]");
  await give("write");
  await until(() => page(`Boolean(${pendingCard})`), 10_000);
  await press("document.querySelector('#codingDialog .close')");
  await until(() => page("!document.getElementById('codingDialog').open"));
  const answersBefore = fixtureReport().filter((entry) => entry.answered).length;
  // Codex's process, and what it started, are seen to end before the file is let go of.
  await workspace.stop();
  const { DatabaseSync } = await import("node:sqlite");
  const file = new DatabaseSync(join(DATA, "workspace", "workspace.db"), { readOnly: true });
  const left = file.prepare("SELECT status, answer FROM coding_approvals ORDER BY created_at DESC LIMIT 1").get();
  const turn = file.prepare("SELECT status, reason FROM coding_turns ORDER BY created_at DESC LIMIT 1").get();
  const tables = file.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((one) => one.name);
  const everything = tables.map((name) => JSON.stringify(file.prepare(`SELECT * FROM "${name}"`).all())).join("\n");
  file.close();
  await sleep(300);
  check("closing the window and the app answers nothing: the question is abandoned, never a yes, and the turn ends as interrupted", left.status === "abandoned" && left.answer === null && turn.status === "interrupted" && fixtureReport().filter((entry) => entry.answered).length === answersBefore, JSON.stringify({ ...left, ...turn }));

  console.log("[what was left behind]");
  const violations = fixtureReport().filter((entry) => entry.violation);
  check("the stand-in saw no sign-in, no lasting grant, no setting but the strictest, and no yes to anything refused", violations.length === 0, JSON.stringify(violations));
  check("no credential and no account is in the workspace file", !/fixture-person@example\.invalid|sk-|eyJhbGci/.test(everything), `${tables.length} tables`);
  check("the pictures of this run were kept", ["01-question", "02-change", "03-refused", "04-process-ended"].every((name) => existsSync(join(PICTURES, `${name}.png`))));
  console.log(failures === 0 ? `\nCODEX SESSION SMOKE: ${checks} checks passed.` : `\nCODEX SESSION SMOKE: ${failures} of ${checks} CHECKS FAILED`);
  // Written only here, at the true end: a run that stops before it is not a pass.
  writeFileSync(join(DATA, "result.json"), JSON.stringify({ checks, failures }));
  app.exit(failures === 0 ? 0 : 1);
}

// Nothing is awaited at the top of the file: Electron becomes ready only once
// its entry point has finished.
run().catch((error) => {
  console.error(error);
  app.exit(1);
});
