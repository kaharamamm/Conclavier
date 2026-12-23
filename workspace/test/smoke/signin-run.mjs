// Signing in, in the real window, driven the way a person drives it: real
// presses of the pointer on the buttons of the Connections dialog.
//
//     npm run smoke:signin
//
// What is signed in to is the simulated provider of dev/simulated-oauth.mjs,
// and what answers afterwards is the simulated adapter: no OpenAI, no
// account, no network. One thing is replaced, as the file dialog is in the
// other checks: opening the system browser. In its place this check plays the
// person, by handing the address to the simulated provider and then asking
// for the answer at the app's own listener on 127.0.0.1, as a browser would.
// Everything else is the app's: the action, the listener, the exchange, the
// checks, the record and the page. Local evidence only.

import { giveUpAfter, sleep, throwawayData, until, showOffScreen } from "./harness.mjs";
import { request } from "node:http";
import { app } from "electron";
import { createSimulatedOAuth } from "../../dev/simulated-oauth.mjs";
import { createSimulatedSignInAdapter, prepareSignInDemonstration } from "../../dev/simulated-signin.mjs";
import { ACTION_NAMES } from "../../src/shell/actions.mjs";
import { registerAppScheme } from "../../src/shell/lockdown.mjs";
import { startWorkspace } from "../../src/shell/window.mjs";

giveUpAfter(120);
app.commandLine.appendSwitch("disable-features", "CalculateNativeWinOcclusion");
app.commandLine.appendSwitch("force-device-scale-factor", "1");
registerAppScheme();
const data = throwawayData("o2b-signin");

let failures = 0;
let checks = 0;
function check(label, ok, detail = "") {
  checks += 1;
  if (!ok) failures += 1;
  console.log(`  ${ok ? "PASS" : "FAIL"}  ${label}${detail !== "" && detail !== undefined ? `  (${String(detail).slice(0, 260)})` : ""}`);
}

// A request to this computer, as the browser makes it when a sign-in is over.
function get(address) {
  return new Promise((resolve, reject) => {
    const url = new URL(address);
    const sent = request({ host: url.hostname, port: url.port, path: `${url.pathname}${url.search}`, method: "GET", agent: false }, (response) => {
      response.resume();
      response.on("end", () => resolve(response.statusCode));
    });
    sent.on("error", reject);
    sent.end();
  });
}

const ROW = "[...document.querySelectorAll('#connectionItems .connection-item')].find((n) => n.querySelector('b').textContent === 'Simulated sign-in')";

async function run() {
  const provider = createSimulatedOAuth();
  // What "the person" does when the browser would open: "wait" leaves the
  // sign-in unfinished.
  const person = { decision: "approve", opened: [], callbacks: [] };
  async function openBrowser(address) {
    person.opened.push(address);
    if (person.decision === "wait") return;
    const back = provider.authorize(address, { decision: person.decision });
    person.callbacks.push(back);
    setTimeout(() => get(back).catch((error) => console.log(`  NOTE  the callback could not be delivered: ${error.message}`)), 120);
  }
  const workspace = await startWorkspace({ dataDir: data.dir, show: false, size: { width: 1360, height: 900 }, adapters: [createSimulatedSignInAdapter(provider, { wordsPerSecond: 60 })], requestLimits: { checkpointMs: 200 }, openBrowser, prepare: (service) => prepareSignInDemonstration(service) });
  const { win, service, db } = workspace;
  showOffScreen(win);
  const page = (script) => win.webContents.executeJavaScript(script, true);
  await until(() => page("document.body.dataset.ready === 'true'"));
  // The pointer stays down as long as a person's does.
  async function press(expression) {
    const spot = await page(`(() => { const el = ${expression}; if (!el) return null; el.scrollIntoView({ block: "center" }); const r = el.getBoundingClientRect(); return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) }; })()`);
    if (!spot) return false;
    await sleep(40);
    win.webContents.sendInputEvent({ type: "mouseMove", x: spot.x, y: spot.y });
    await sleep(25);
    win.webContents.sendInputEvent({ type: "mouseDown", x: spot.x, y: spot.y, button: "left", clickCount: 1 });
    await sleep(120);
    win.webContents.sendInputEvent({ type: "mouseUp", x: spot.x, y: spot.y, button: "left", clickCount: 1 });
    await sleep(80);
    return true;
  }
  const row = () => page(`(() => { const el = ${ROW}; if (!el) return null; return { pill: el.querySelector('.tag').textContent, notes: [...el.querySelectorAll('small')].map((n) => n.textContent), buttons: [...el.querySelectorAll('button')].map((n) => n.textContent), check: Boolean(el.querySelector('[data-check]')) }; })()`);
  const button = (name) => `(${ROW})?.querySelector('[data-${name}]')`;
  const pill = async (label, timeoutMs = 8_000) => until(async () => (await row())?.pill === label, timeoutMs);
  const record = () => ({ ...db.get("SELECT adapter, discovered_at, authenticated_at, reachable_at, verified_at FROM connections WHERE provider = 'Simulated sign-in'") });
  const events = (type) => db.get("SELECT count(*) AS n FROM events WHERE type = ?", type).n;
  const connectionId = db.get("SELECT id FROM connections WHERE provider = 'Simulated sign-in'").id;

  console.log("[what the page can reach]");
  const names = await page("Object.keys(window.workspace).sort().join()");
  check("the page reaches exactly the named actions, with the three of signing in among them", names === [...ACTION_NAMES].sort().join() && ["signIn", "cancelSignIn", "signOut"].every((name) => names.split(",").includes(name)), `${names.split(",").length} actions`);
  check("and nothing else of signing in: one other thing is in the page, the way to listen, and no action hands in or reads a credential", (await page("[Object.keys(window.workspaceStream).join(), Object.keys(window.workspace).filter((key) => /token|oauth|credential|vault|secret|callback|consent/i.test(key)).join(), typeof window.require, typeof window.process].join('|')")) === "subscribe||undefined|undefined");

  console.log("[the Connections dialog, before anything]");
  // The connections are opened from Settings, Accounts (D372).
  const openConnections = async () => {
    await press("document.getElementById('settingsBtn')");
    await press("[...document.querySelectorAll('#settingsPage button')].find((node) => node.textContent.trim() === 'Accounts')");
    await press("document.querySelector('#accConnections button')");
    await until(() => page("document.getElementById('connectionsDialog').open"));
  };
  await openConnections();
  const before = await row();
  check("the connection reads as not signed in, and says the sign-in is simulated", before.pill === "Simulated, Not signed in" && /Nothing is signed in, and nothing is sent\. This sign-in is simulated: no account and no provider are involved\./.test(before.notes.join(" ")), JSON.stringify(before));
  check("it offers to sign in, and not to check or to sign out", before.buttons.join() === "Sign in (simulated),Edit" && before.check === false, before.buttons.join());

  console.log("[consent declined]");
  person.decision = "deny";
  await press(button("sign-in"));
  await until(() => events("connection.sign_in_not_completed") === 1);
  await until(async () => /Consent was declined/.test((await row()).notes.join(" ")));
  const declined = await row();
  check("a real press on the button starts it: on record first, the browser is asked for once, and the answer arrives at the app's own listener on 127.0.0.1", events("connection.sign_in_started") === 1 && person.opened.length === 1 && /^http:\/\/127\.0\.0\.1:\d+\/auth\/callback\?/.test(person.callbacks[0]));
  check("declined: nothing is signed in, nothing was exchanged, and the page says why", declined.pill === "Simulated, Not signed in" && /The sign-in was not completed\. Consent was declined at the provider\./.test(declined.notes.join(" ")) && provider.seen.exchange.length === 0 && record().discovered_at === null, declined.notes.join(" | "));

  console.log("[signed in, and use not allowed]");
  person.decision = "approve_without_use";
  await press(button("sign-in"));
  await pill("Simulated, Signed in, use not allowed");
  const partial = await row();
  check("signed in without leave to use reads as exactly that, and nothing can be checked or sent", partial.pill === "Simulated, Signed in, use not allowed" && partial.check === false && /use of its plan from this app was not allowed\. Nothing can be sent on this connection\./.test(partial.notes.join(" ")), JSON.stringify(partial));
  check("it offers to ask again and to sign out, and says nothing is kept after the app closes", partial.buttons.join() === "Ask to allow use,Sign out,Edit" && /^A simulated sign-in: no account, in date until .+, not kept after the app closes$/u.test(partial.notes.at(-1)), `${partial.buttons.join()} | ${partial.notes.at(-1)}`);

  console.log("[asked again, and allowed]");
  person.decision = "approve";
  await press(button("sign-in"));
  await pill("Simulated, sign-in simulated, not checked");
  const allowed = await row();
  const asked = Object.fromEntries(new URL(person.opened.at(-1)).searchParams);
  check("asked again with the client that was issued and consent asked for anew; now it can be checked", allowed.check === true && allowed.buttons.join() === "Sign out,Check,Edit" && asked.prompt === "consent" && asked.client_id.startsWith("oaiapp_sim_"), allowed.buttons.join());
  check("each sign-in had values of its own: three states, three nonces, three challenges", new Set(provider.seen.authorize.flatMap((one) => [one.state, one.nonce, one.code_challenge])).size === 9);
  let refusedAfter = null;
  try {
    refusedAfter = await get(person.callbacks.at(-1));
  } catch (error) {
    refusedAfter = error.code ?? error.message;
  }
  check("once a sign-in is over, nothing listens at its callback any more", typeof refusedAfter === "string", String(refusedAfter));
  await press(button("check"));
  await pill("Simulated");
  const reached = record();
  check("checked: ready, and on record as a simulated adapter that was never signed in to and is not verified", (await row()).pill === "Simulated" && reached.adapter === "simulated-signin" && reached.authenticated_at === null && reached.reachable_at !== null && reached.verified_at === null && (await page("window.workspace.view({}).then((reply) => reply.view.liveCount)")) === 0, JSON.stringify(reached));

  console.log("[what the page is told, and what it is not]");
  const told = await page(`Promise.all([window.workspace.view({}), window.workspace.signIn({ id: ${JSON.stringify(connectionId)}, url: "https://evil.example/authorize", state: "page-state", code: "page-code", accessToken: "page-token" }), window.workspace.checkConnection({ id: ${JSON.stringify(connectionId)} })]).then((replies) => JSON.stringify(replies))`);
  const secrets = [...provider.secrets(), ...provider.seen.authorize.flatMap((one) => [one.state, one.nonce, one.code_challenge]), ...provider.seen.exchange.map((form) => form.code_verifier)];
  check("a sign-in asked for by the page with an address, a state, a code and a token of its own is refused as signed in already, and opens nothing", JSON.parse(told)[1].code === "already_signed_in" && person.opened.length === 3);
  check("nothing the page is sent holds a credential or a value of any attempt", secrets.length >= 12 && secrets.every((value) => !told.includes(value)) && !/sim_at_|sim_rt_|sim_code_|eyJhbGciOi/.test(told), `${secrets.length} values looked for`);
  const shown = await page("document.documentElement.outerHTML");
  check("nor does anything the page shows", secrets.every((value) => !shown.includes(value)));

  console.log("[a message, on the connection that is signed in]");
  await press("document.querySelector('#connectionsDialog .close')");
  await until(() => page("!document.getElementById('connectionsDialog').open"));
  await press("document.querySelector('.nav-btn.chat-row')");
  await until(() => page("!document.getElementById('stage').hidden"));
  await press("document.getElementById('messageInput')");
  await win.webContents.insertText("short hello, after signing in");
  await sleep(60);
  win.webContents.sendInputEvent({ type: "keyDown", keyCode: "Enter" });
  win.webContents.sendInputEvent({ type: "char", keyCode: "\r" });
  win.webContents.sendInputEvent({ type: "keyUp", keyCode: "Enter" });
  await until(() => db.get("SELECT count(*) AS n FROM requests WHERE status = 'completed'").n === 1, 20_000);
  const made = db.get("SELECT status, simulated, adapter FROM requests ORDER BY created_at DESC LIMIT 1");
  check("a message written there is given to the simulated adapter and answered, and it is still neither signed in on record nor live", made?.status === "completed" && made.simulated === 1 && made.adapter === "simulated-signin" && record().authenticated_at === null && record().verified_at === null, JSON.stringify(made ?? null));

  console.log("[signing out, and a sign-in that is left waiting]");
  await openConnections();
  await press(button("sign-out"));
  await pill("Simulated, Not signed in");
  check("signed out: the provider's part was asked to end the session, the page says not signed in, and nothing can be sent", provider.seen.revoke.length === 1 && events("connection.signed_out") === 1 && (await page("window.workspace.view({}).then((reply) => reply.view.current.send.available)")) === false && record().reachable_at === null);
  person.decision = "wait";
  await press(button("sign-in"));
  await pill("Simulated, Waiting for sign-in");
  const waiting = await row();
  check("left unfinished, it reads as waiting, and offers only to cancel", waiting.pill === "Simulated, Waiting for sign-in" && waiting.buttons.join() === "Cancel sign-in,Edit" && /Waiting for the sign-in to be finished in your browser\. Nothing is signed in yet\./.test(waiting.notes.join(" ")), JSON.stringify(waiting));
  await press(button("cancel-sign-in"));
  await until(async () => /It was cancelled here/.test((await row()).notes.join(" ")));
  const cancelled = await row();
  check("a real press on Cancel ends the wait: not signed in, and it says it was cancelled here", cancelled.pill === "Simulated, Not signed in" && cancelled.buttons.join() === "Sign in (simulated),Edit" && service.auth.waiting() === false, cancelled.notes.join(" | "));

  console.log("[what was left behind]");
  const tables = db.all("SELECT name FROM sqlite_master WHERE type = 'table'").map((table) => table.name);
  const file = tables.map((name) => JSON.stringify(db.all(`SELECT * FROM "${name}"`))).join("\n");
  const all = [...provider.secrets(), ...provider.seen.authorize.flatMap((one) => [one.state, one.nonce, one.code_challenge]), ...provider.seen.exchange.map((form) => form.code_verifier)];
  check("the workspace file holds no credential, no value of an attempt and no account", all.every((value) => !file.includes(value)) && !/sim_at_|sim_rt_|sim_code_|eyJhbGciOi|person@example\.invalid/.test(file), `${all.length} values looked for in ${tables.length} tables`);
  check("the ledger has every step, each marked as simulated", ["connection.sign_in_started", "connection.sign_in_not_completed", "connection.signed_in", "connection.signed_out"].every((type) => events(type) >= 1) && db.all("SELECT data_json FROM events WHERE type LIKE 'connection.sign%'").every((line) => JSON.parse(line.data_json).simulated === true), `${db.get("SELECT count(*) AS n FROM events WHERE type LIKE 'connection.sign%'").n} lines`);

  workspace.stop();
  data.remove();
  console.log(failures === 0 ? `\nSIGN-IN SMOKE CHECKS PASSED: ${checks} checks.  local only: a throwaway workspace, a simulated provider and a simulated adapter; no OpenAI, no account, no system browser, no network beyond 127.0.0.1` : `\nSIGN-IN SMOKE: ${failures} of ${checks} CHECKS FAILED`);
  app.exit(failures === 0 ? 0 : 1);
}

// Nothing is awaited at the top of the file: Electron becomes ready only once
// its entry point has finished.
run();
