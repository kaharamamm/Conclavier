// Seeing the running app (H7, D284, D285): what a project's app is, the
// page an AI reads and uses, the runner that starts and stops it, the tools
// a step has, and the words an AI reads, as the owner approved them.

import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { appOf, findApp } from "../src/apps/detect.mjs";
import { createPage, withLimit } from "../src/apps/page.mjs";
import { createAppRunner, unityReady } from "../src/apps/runner.mjs";
import { createAppTools, TOOLS_OF_KIND } from "../src/apps/tools.mjs";
import { findUnityCli } from "../src/apps/unitycli.mjs";
import { APP_TOOLS_OF, mcpAnswer, questionOf, toolNames } from "../src/claude/tools.ts";
import { APP_TOLD, workOf } from "../src/chat/transcript.ts";
import { relayWanted, withoutRelayed } from "../src/relay/wanted.ts";
import { chatSystemText } from "../src/chat/transcript.ts";

const folder = (files) => {
  const dir = mkdtempSync(join(tmpdir(), "hermesona-apps-"));
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(join(dir, path, ".."), { recursive: true });
    writeFileSync(join(dir, path), text);
  }
  return dir;
};

test("a project's app is found from its own files, and the person's choice comes first", () => {
  const dirs = [];
  try {
    const unity = folder({ "ProjectSettings/ProjectVersion.txt": "m_EditorVersion: 6000.3.26f1\nm_EditorVersionWithRevision: x\n" });
    const electron = folder({ "package.json": JSON.stringify({ scripts: { start: "electron ." }, devDependencies: { electron: "45.2.0" } }) });
    const vite = folder({ "package.json": JSON.stringify({ scripts: { dev: "vite", start: "node x" } }) });
    const start = folder({ "package.json": JSON.stringify({ scripts: { start: "node server.js" } }) });
    const none = folder({ "package.json": JSON.stringify({ scripts: { test: "node --test" } }) });
    const broken = folder({ "package.json": "{ not json" });
    dirs.push(unity, electron, vite, start, none, broken);
    assert.deepEqual(findApp(unity), { kind: "unity", start: "", found: "ProjectSettings/ProjectVersion.txt", editor: "6000.3.26f1" });
    assert.equal(findApp(electron).kind, "electron");
    assert.deepEqual(findApp(vite), { kind: "web", start: "npm run dev", found: "package.json: a dev script with Vite" });
    assert.deepEqual(findApp(start), { kind: "web", start: "npm start", found: "package.json: a start script" });
    assert.equal(findApp(none).kind, "none");
    assert.equal(findApp(broken).kind, "none");
    assert.equal(findApp(join(none, "missing")).kind, "none");
    const found = findApp(vite);
    assert.deepEqual(appOf({ app: { kind: null, start: "", unityAsk: true } }, found), { kind: "web", start: "npm run dev", chosen: false, found: "package.json: a dev script with Vite", unityAsk: true });
    assert.equal(appOf({ app: { kind: "none", start: "", unityAsk: true } }, found).kind, "none", "the person's None wins");
    assert.equal(appOf({ app: { kind: "web", start: "pnpm dev", unityAsk: true } }, found).start, "pnpm dev");
    assert.equal(appOf({ app: { kind: "web", start: "", unityAsk: true } }, findApp(none)).kind, "none", "a web app with no start line cannot run");
    assert.equal(appOf({ app: { kind: "unity", start: "", unityAsk: false } }, found).unityAsk, false);
  } finally {
    for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
  }
});

test("a game opens in the person's Unity only with the Pipeline package, and with Library and Temp left out of git", () => {
  const ok = folder({ "Packages/manifest.json": '{ "dependencies": { "com.unity.pipeline": "1.1.0" } }', ".gitignore": "/[Ll]ibrary/\n/[Tt]emp/\n" });
  const plain = folder({ "Packages/manifest.json": '{ "dependencies": { "com.unity.pipeline": "1.1.0" } }', ".gitignore": "Library/\nTemp/\n" });
  const noPipeline = folder({ "Packages/manifest.json": '{ "dependencies": {} }', ".gitignore": "Library/\nTemp/\n" });
  const noIgnore = folder({ "Packages/manifest.json": '{ "dependencies": { "com.unity.pipeline": "1.1.0" } }' });
  const noManifest = folder({});
  try {
    assert.equal(unityReady(ok).ok, true);
    assert.equal(unityReady(plain).ok, true);
    assert.match(unityReady(noPipeline).why, /Pipeline package/);
    assert.match(unityReady(noIgnore).why, /Library and Temp/);
    assert.match(unityReady(noManifest).why, /manifest/);
  } finally {
    for (const dir of [ok, plain, noPipeline, noIgnore, noManifest]) rmSync(dir, { recursive: true, force: true });
  }
});

test("the Unity CLI is looked for in its own folder, then the WindowsApps alias", () => {
  const seen = new Set(["C:\\L\\Microsoft\\WindowsApps\\unity.exe"]);
  assert.equal(findUnityCli({ LOCALAPPDATA: "C:\\L" }, (path) => seen.has(path)), "C:\\L\\Microsoft\\WindowsApps\\unity.exe");
  seen.add("C:\\L\\Unity\\bin\\unity.exe");
  assert.equal(findUnityCli({ LOCALAPPDATA: "C:\\L" }, (path) => seen.has(path)), "C:\\L\\Unity\\bin\\unity.exe");
  assert.equal(findUnityCli({}, () => true), null);
});

// A call the app never answers ends at the time limit, and the step goes
// on: a picture of a view that drew nothing never came (19 December 2026).
test("every call to a running app has a time limit; one that never answers fails with words the AI can act on", async () => {
  const never = () => new Promise(() => {});
  await assert.rejects(withLimit(never, 50)("Page.captureScreenshot"), /The app did not answer in 0 seconds\./);
  assert.deepEqual(await withLimit(async (method) => ({ method }), 50)("Runtime.evaluate"), { method: "Runtime.evaluate" });
  await assert.rejects(withLimit(async () => { throw new Error("refused"); }, 50)("Page.enable"), /refused/);
  const page = createPage({ send: async (method) => (method === "Page.captureScreenshot" ? never() : {}), callMs: 50 });
  await assert.rejects(page.look(), /did not answer/);
});

// A page over a stand-in debugging channel.
function standInPage({ nodes, url = "http://localhost:5173/", title = "Trail log" }) {
  const sent = [];
  let handler = () => {};
  const send = async (method, params = {}) => {
    sent.push([method, params]);
    if (method === "Runtime.evaluate") return { result: { value: params.expression === "document.readyState" ? "complete" : params.expression === "location.href" ? url : title } };
    if (method === "Accessibility.getFullAXTree") return { nodes };
    if (method === "DOM.getBoxModel") return { model: { content: [10, 10, 30, 10, 30, 30, 10, 30] } };
    if (method === "Page.captureScreenshot") return { data: Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3, 4, 5]).toString("base64") };
    return {};
  };
  const page = createPage({ send, onEvent: (one) => (handler = one) });
  return { page, sent, fire: (method, params) => handler(method, params) };
}

const node = (role, name, id, extra = {}) => ({ role: { value: role }, name: { value: name }, backendDOMNodeId: id, ...extra });

test("an AI reads the app's text and numbered controls, presses by number, types test data only into fields, and sees its errors", async () => {
  const { page, sent, fire } = standInPage({ nodes: [node("heading", "Walks", 1), node("StaticText", "Ridge loop 14.2 km", 2), node("button", "Distance", 3), node("textbox", "", 4, { value: { value: "old" } }), node("link", "", 5), node("button", "Hidden", 6, { ignored: true })] });
  fire("Runtime.exceptionThrown", { exceptionDetails: { exception: { description: "TypeError: walks.sort is not a function" } } });
  fire("Runtime.consoleAPICalled", { type: "log", args: [{ value: "not an error" }] });
  const read = await page.read();
  assert.equal(read.text, "# Walks\nRidge loop 14.2 km");
  assert.deepEqual(read.elements, [
    { n: 1, role: "button", name: "Distance", field: false, value: "" },
    { n: 2, role: "textbox", name: "(no label)", field: true, value: "old" },
  ]);
  assert.deepEqual(read.errors, ["TypeError: walks.sort is not a function"]);
  assert.equal((await page.press(1)).name, "Distance");
  assert.deepEqual(
    sent.filter(([method]) => method === "Input.dispatchMouseEvent").map(([, params]) => [params.type, params.x, params.y]),
    [
      ["mousePressed", 20, 20],
      ["mouseReleased", 20, 20],
    ],
  );
  assert.equal((await page.press(9)).ok, false, "a number not read is refused");
  assert.match((await page.type(1, "x")).message, /not a field/);
  assert.equal((await page.type(2, "Test walk", { enter: true })).ok, true);
  assert.deepEqual(sent.find(([method]) => method === "Input.insertText")[1], { text: "Test walk" });
  assert.equal((await page.size(100, 800)).ok, false, "a size out of bounds is refused");
  assert.deepEqual(await page.size(390, 844), { ok: true, width: 390, height: 844 });
  assert.equal(sent.find(([method]) => method === "Emulation.setDeviceMetricsOverride")[1].mobile, true);
  const shot = await page.look();
  assert.equal(shot.ok, true);
  assert.equal(shot.bytes[0], 0x89);
  // Nothing of Conclavier's is put into the page: it is only asked where it is.
  assert.deepEqual([...new Set(sent.filter(([method]) => method === "Runtime.evaluate").map(([, params]) => params.expression))].sort(), ["document.readyState", "document.title", "location.href"]);
});

// A stand-in Codex runtime for the runner: command/exec, its output, terminate.
function standInRuntime() {
  const listeners = new Set();
  const calls = [];
  let finish = null;
  const rpc = {
    request: (method, params) => {
      calls.push([method, params]);
      if (method === "command/exec") return new Promise((resolve) => (finish = resolve));
      if (method === "command/exec/terminate") {
        finish?.({ exitCode: 1 });
        return Promise.resolve({});
      }
      return Promise.resolve({});
    },
  };
  const runtime = {
    stopped: false,
    ensure: async () => ({ rpc }),
    subscribe: (listener) => (listeners.add(listener), () => listeners.delete(listener)),
    stop: async () => {
      runtime.stopped = true;
    },
  };
  const print = (processId, text) => {
    for (const listener of listeners) listener.onNotification(1, { method: "command/exec/outputDelta", params: { processId, deltaBase64: Buffer.from(text).toString("base64") } });
  };
  return { runtime, calls, print, end: (code) => finish?.({ exitCode: code }) };
}

const flush = () => new Promise((resolve) => setImmediate(resolve));

test("a web app starts in the sandbox with the network on, its printed address is where it is shown, and it stops with the run", async () => {
  const made = standInRuntime();
  const given = [];
  const views = {
    opened: [],
    open: async (runId, address, { port }) => (views.opened.push({ runId, address, port }), { send: async (method, params = {}) => (method === "Runtime.evaluate" ? { result: { value: params.expression === "document.readyState" ? "complete" : "Trail log" } } : {}), onEvent: () => {} }),
    close: async (runId) => views.opened.push({ closed: runId }),
    show: () => ({ ok: true }),
    hide: () => ({ ok: true }),
  };
  let at = 0;
  const runner = createAppRunner({ makeRuntime: (workDir, options) => (given.push({ workDir, ...options }), made.runtime), views, clock: () => at, wait: async () => ((at += 300), flush()) });
  const starting = runner.start({ runId: "run_aaaaaaaaaaaa", conversationId: "cnv_aaaaaaaaaaaa", kind: "web", folder: "C:\\copy\\work", start: "npm run dev", who: "ChatGPT" });
  await flush();
  await flush();
  made.print("app-run_aaaaaaaaaaaa", "\u001b[32m  VITE v6 ready\u001b[0m\n  ➜  Local:   http://localhost:5173/\n");
  const started = await starting;
  assert.equal(started.ok, true, started.message);
  assert.deepEqual(given, [{ workDir: "C:\\copy\\work", network: true }], "its own Codex, with the network, in the copy");
  const exec = made.calls.find(([method]) => method === "command/exec")[1];
  assert.deepEqual(exec.command, ["C:\\Windows\\System32\\cmd.exe", "/d", "/s", "/c", "npm run dev"]);
  assert.equal(exec.cwd, "C:\\copy\\work");
  assert.equal(exec.streamStdoutStderr, true);
  assert.equal(exec.env.BROWSER, "none");
  assert.equal(views.opened[0].address, "http://localhost:5173/");
  assert.equal(views.opened[0].port, 5173);
  const shown = runner.viewOf("cnv_aaaaaaaaaaaa");
  assert.deepEqual([shown.kind, shown.state, shown.address, shown.title], ["web", "up", "http://localhost:5173/", "Trail log"]);
  assert.equal((await runner.go("run_aaaaaaaaaaaa", "//elsewhere.example")).ok, false, "only a path of the app");
  const stopped = await runner.stop("run_aaaaaaaaaaaa", "Stopped \u{b7} the run ended");
  assert.deepEqual([stopped.was, stopped.kind, stopped.start], [true, "web", "npm run dev"]);
  assert.ok(made.calls.some(([method, params]) => method === "command/exec/terminate" && params.processId === "app-run_aaaaaaaaaaaa"));
  assert.equal(made.runtime.stopped, true);
  assert.deepEqual(views.opened.at(-1), { closed: "run_aaaaaaaaaaaa" });
  assert.equal(runner.viewOf("cnv_aaaaaaaaaaaa"), null);
  assert.equal((await runner.stop("run_aaaaaaaaaaaa")).was, false);
});

test("a web app whose start line ends before it prints an address did not start, and says what it printed", async () => {
  const made = standInRuntime();
  let at = 0;
  const runner = createAppRunner({ makeRuntime: () => made.runtime, views: { open: async () => ({}), close: async () => {} }, clock: () => at, wait: async () => ((at += 300), flush()) });
  const starting = runner.start({ runId: "run_bbbbbbbbbbbb", conversationId: "cnv_bbbbbbbbbbbb", kind: "web", folder: "C:\\copy\\work", start: "npm run dev" });
  await flush();
  await flush();
  made.print("app-run_bbbbbbbbbbbb", "npm ERR! missing script: dev\n");
  made.end(1);
  const started = await starting;
  assert.equal(started.ok, false);
  assert.match(started.message, /ended before the app was up \(exit 1\)/);
  assert.match(started.message, /missing script: dev/);
});

test("an Electron app runs from the copy's own Electron, its debugging port read from what it prints", async () => {
  const work = folder({ "node_modules/electron/dist/electron.exe": "x", "package.json": "{}" });
  try {
    const made = standInRuntime();
    const ran = [];
    let at = 0;
    const connected = [];
    const runner = createAppRunner({
      makeRuntime: () => made.runtime,
      run: async (asked) => (ran.push(asked), { code: 0, out: "", err: "" }),
      connect: async (port) => (connected.push(port), { send: async (method, params = {}) => (method === "Runtime.evaluate" ? { result: { value: params.expression === "document.readyState" ? "complete" : "" } } : {}), onEvent: () => {}, close: () => {}, title: "Lore notes" }),
      clock: () => at,
      wait: async () => ((at += 250), flush()),
    });
    const starting = runner.start({ runId: "run_cccccccccccc", conversationId: "cnv_cccccccccccc", kind: "electron", folder: work, who: "Claude" });
    await flush();
    await flush();
    await flush();
    made.print("app-run_cccccccccccc", "\nDevTools listening on ws://127.0.0.1:53111/devtools/browser/abc\n");
    const started = await starting;
    assert.equal(started.ok, true, started.message);
    assert.deepEqual([ran[0].command, ran[0].args.slice(1)], ["C:\\Windows\\System32\\icacls.exe", ["/grant", "*S-1-15-2-1:(OI)(CI)(RX)", "/T", "/Q"]]);
    assert.equal(ran[0].args[0], join(work, "node_modules", "electron", "dist"), "only the copy's Electron is made readable to the sandbox");
    const line = made.calls.find(([method]) => method === "command/exec")[1].command;
    assert.deepEqual(line, ["C:\\Windows\\System32\\cmd.exe", "/d", "/c", join(work, "node_modules", "electron", "dist", "electron.exe"), "--no-sandbox", "--user-data-dir=%TEMP%\\hermesona-app-run_cccccccccccc", "--remote-debugging-port=0", "."], "no quotes inside an argument");
    assert.deepEqual(connected, [53111]);
    assert.equal(runner.viewOf("cnv_cccccccccccc").title, "Lore notes");
    await runner.stopAll();
    assert.equal(runner.runningNow(), 0);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});

test("an Electron app with no Electron in the copy says to set the get-ready line", async () => {
  const work = folder({ "package.json": "{}" });
  try {
    const runner = createAppRunner({ makeRuntime: () => standInRuntime().runtime, run: async () => ({ code: 0 }) });
    const started = await runner.start({ runId: "run_dddddddddddd", conversationId: "cnv_dddddddddddd", kind: "electron", folder: work });
    assert.equal(started.ok, false);
    assert.match(started.message, /get-ready line/);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});

test("a game opens in the person's Unity through their Unity CLI, on the copy, and is closed by the app that opened it", async () => {
  const work = folder({ "Packages/manifest.json": '{ "dependencies": { "com.unity.pipeline": "1.1.0" } }', ".gitignore": "Library/\nTemp/\n" });
  const project = folder({ "Library/ArtifactDB": "cache" });
  try {
    const ran = [];
    let at = 0;
    const unity = async (asked) => {
      ran.push(asked.args.slice(2));
      if (asked.args[2] === "status") return { code: 0, out: JSON.stringify({ success: true, command: "status", data: { count: 1, instances: [{ port: 7800, projectPath: `${work}\\`, state: "ready" }] } }) };
      if (asked.args[2] === "command") {
        const group = asked.args.slice(2).join(" ");
        if (/capture game_view/.test(group)) {
          writeFileSync(asked.args[asked.args.indexOf("--output-path") + 1], Buffer.from([0x89, 0x50, 0x4e, 0x47, 9]));
          return { code: 0, out: JSON.stringify({ success: true }) };
        }
        if (/runtime simulate_pointer/.test(group)) return { code: 1, out: JSON.stringify({ success: false, errors: [{ message: "needs the Input System package" }] }) };
        return { code: 0, out: JSON.stringify({ success: true, entries: [] }) };
      }
      return { code: 0, out: "" };
    };
    const runner = createAppRunner({ run: unity, unityPath: () => "C:\\L\\Unity\\bin\\unity.exe", clock: () => at, wait: async () => ((at += 5_000), flush()) });
    const started = await runner.start({ runId: "run_eeeeeeeeeeee", conversationId: "cnv_eeeeeeeeeeee", kind: "unity", folder: work, projectFolder: project, who: "Gemini" });
    assert.equal(started.ok, true, started.message);
    assert.deepEqual(ran[0], ["open", work]);
    assert.deepEqual(ran[1], ["status", "--json"]);
    assert.equal(ran.every((args) => !args.includes(project)), true, "the person's own folder is never opened");
    const shot = await runner.look("run_eeeeeeeeeeee");
    assert.equal(shot.ok, true);
    assert.equal(shot.bytes[0], 0x89);
    assert.match((await runner.press("run_eeeeeeeeeeee", { x: 10, y: 10 })).message, /Input System/);
    assert.match((await runner.read("run_eeeeeeeeeeee")).message, /not read like a page/);
    const stopped = await runner.stop("run_eeeeeeeeeeee");
    assert.equal(stopped.unity, true);
    assert.deepEqual(ran.at(-1), ["close", work, "--timeout", "60"]);
  } finally {
    rmSync(work, { recursive: true, force: true });
    rmSync(project, { recursive: true, force: true });
  }
});

test("a game without the Pipeline package does nothing and says why", async () => {
  const work = folder({ "Packages/manifest.json": '{ "dependencies": {} }', ".gitignore": "Library/\nTemp/\n" });
  try {
    const ran = [];
    const runner = createAppRunner({ run: async (asked) => (ran.push(asked), { code: 0 }), unityPath: () => "C:\\L\\unity.exe" });
    const started = await runner.start({ runId: "run_ffffffffffff", conversationId: "cnv_ffffffffffff", kind: "unity", folder: work });
    assert.equal(started.ok, false);
    assert.match(started.message, /Pipeline package/);
    assert.equal(ran.length, 0, "nothing was run");
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});

// A stand-in runner for the tools.
function standInRunner() {
  const state = { up: false, lines: [], pictures: [], started: 0 };
  return {
    state,
    using: () => {},
    noteSteps: (runId, kind, label) => state.lines.push([kind, label]),
    setPicture: (runId, picture) => state.pictures.push(picture),
    appOfRun: () => (state.up ? { kind: "unity" } : null),
    start: async ({ kind }) => ((state.up = true), (state.started += 1), { ok: true, app: { kind, address: "http://localhost:5173/", title: "Trail log" } }),
    stop: async () => {
      const was = state.up;
      state.up = false;
      return { ok: true, was, kind: "web", who: "ChatGPT" };
    },
    look: async () => ({ ok: true, bytes: Buffer.from([0x89, 0x50, 0x4e, 0x47]) }),
    errorsOf: () => ["TypeError: x"],
    read: async () => ({ ok: true, url: "http://localhost:5173/", title: "Trail log", text: "Walks", elements: [{ n: 1, role: "button", name: "Distance", field: false, value: "" }], errors: [], output: "" }),
    press: async () => ({ ok: true, name: "Distance", url: "u", title: "t" }),
  };
}

test("a step's app tools: each kind has its own, the person's Unity is asked once per run, pictures are kept with the chat, and a Stop is told", async () => {
  const runner = standInRunner();
  const kept = [];
  const tools = createAppTools({ runner, keepPicture: (picture) => (kept.push(picture), "ast_aaaaaaaaaaaa") });
  const said = [];
  const asked = [];
  const where = (app, answer = { allow: true }) => ({ runId: "run_aaaaaaaaaaaa", conversationId: "cnv_aaaaaaaaaaaa", folder: "C:\\copy\\work", app, who: "Gemini", say: (line) => said.push(line), askUnity: async (given) => (asked.push(given), answer) });
  const unity = { kind: "unity", start: "", unityAsk: true, editor: "6000.3.26f1" };
  assert.equal((await tools.use("app_read", {}, where(unity))).ok, false, "a game is not read like a page");
  const no = await tools.use("app_start", {}, where(unity, { allow: false, why: "The person said no." }));
  assert.equal(no.ok, false);
  assert.match(no.text, /not opened/);
  assert.equal(runner.state.started, 0);
  assert.equal(said.at(-1).kind, "refused");
  assert.equal((await tools.use("app_start", {}, where(unity))).ok, true);
  await tools.use("app_stop", {}, where(unity));
  assert.equal((await tools.use("app_start", {}, where(unity))).ok, true, "started again");
  assert.deepEqual(asked, [{ editor: "6000.3.26f1" }, { editor: "6000.3.26f1" }], "a no is asked again the next time; a yes holds for the run");
  await tools.endRun("run_aaaaaaaaaaaa");
  assert.equal((await tools.use("app_start", {}, where({ ...unity, unityAsk: false }))).ok, true);
  assert.equal(asked.length, 2, "not asked where the person turned it off");

  const web = { kind: "web", start: "npm run dev", unityAsk: true };
  const look = await tools.use("app_look", {}, where(web));
  assert.deepEqual(look.image, { data: Buffer.from([0x89, 0x50, 0x4e, 0x47]).toString("base64"), mimeType: "image/png" });
  assert.match(look.text, /1 error/);
  assert.equal(kept[0].name, "app_1.png");
  assert.deepEqual(said.at(-1), { kind: "shot", label: "Took a picture", asset: "ast_aaaaaaaaaaaa" });
  assert.match((await tools.use("app_read", {}, where(web))).text, /\[1\] button: Distance/);
  assert.equal((await tools.use("unity_play", { on: true }, where(web))).ok, false, "a web app has no Play mode");
  assert.deepEqual(TOOLS_OF_KIND.electron.includes("app_go"), false);
  await tools.stopByPerson("run_aaaaaaaaaaaa");
  const after = await tools.use("app_press", { element: 1 }, where(web));
  assert.match(after.text, /^The person stopped the app while you used it\./);
  assert.doesNotMatch((await tools.use("app_press", { element: 1 }, where(web))).text, /stopped/, "told once");
});

test("the app tools Claude and the relay offer, in the words the owner approved (design/h7-see-app, section 4)", async () => {
  const base = { web: false, files: true, commands: false, project: true };
  const names = (kind) => toolNames({ ...base, app: kind }).filter((name) => /__(app|unity)_/.test(name));
  assert.deepEqual(names("web"), [...APP_TOOLS_OF.web]);
  assert.deepEqual(names("unity"), [...APP_TOOLS_OF.unity]);
  assert.deepEqual(names(null), []);
  for (const kind of ["web", "electron", "unity"]) assert.deepEqual(APP_TOOLS_OF[kind].map((name) => name.replace("mcp__hermesona__", "")), TOOLS_OF_KIND[kind], `the same tools for ${kind} on both sides`);
  const listed = (await mcpAnswer("r1", { jsonrpc: "2.0", id: 1, method: "tools/list" }, [...APP_TOOLS_OF.web, ...APP_TOOLS_OF.unity.filter((one) => !APP_TOOLS_OF.web.includes(one))], {})).response.response.mcp_response.result.tools;
  const words = Object.fromEntries(listed.map((tool) => [tool.name, tool.description]));
  assert.deepEqual(words, {
    app_start: "Start this project's app in the run's copy and wait until it is up. Says where it is: its address, its window, or Unity with the project open.",
    app_look: "Take a picture of the running app as it is now. For Unity, the Game view.",
    app_read: "Read the running app: its text and controls, each with a number, and the newest errors from its console and its own output.",
    app_press: "Press a control by its number from app_read. In a game, press a key (key), or a point of the Game view (x and y, in pixels from its bottom left).",
    app_type: "Type into a field by its number from app_read. Test data only: made-up names and values, never a real password, card or account.",
    app_size: "Set the app's size, such as 390 \u{d7} 844 for a phone or 1440 \u{d7} 900 for a desktop.",
    app_go: "Open a page of the app by its path, such as /settings.",
    unity_play: "Enter or leave Play mode.",
    unity_console: "Read Unity's console: errors and warnings since Play mode or the last compile.",
    unity_tests: "Run the game's EditMode or PlayMode tests and give the results.",
    app_stop: "Stop the running app, or close Unity if this run opened it.",
  });
  assert.equal(APP_TOLD, "This project's app can run: start it with app_start after you change what it shows, look at it with app_look, use it, and read its errors before you say a change works.");
  assert.deepEqual(questionOf("mcp__hermesona__app_look", {}, "C:/x"), { kind: "app", label: "Use the project's running app" });
  // A picture goes back to the AI as an image.
  const called = await mcpAnswer("r2", { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "app_look", arguments: {} } }, [...APP_TOOLS_OF.web], { app: async () => ({ ok: true, text: "A picture.", image: { data: "iVBO", mimeType: "image/png" } }) });
  assert.deepEqual(called.response.response.mcp_response.result.content, [
    { type: "text", text: "A picture." },
    { type: "image", data: "iVBO", mimeType: "image/png" },
  ]);
  const refused = await mcpAnswer("r3", { jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "app_look", arguments: {} } }, [...APP_TOOLS_OF.web], {});
  assert.equal(refused.response.response.mcp_response.result.isError, true, "no handler, no use");
});

test("a step is told about the app only where the project has one, and not where the relay did not open", () => {
  const NONE = { web: false, files: true, commands: true, pictures: false };
  const project = { name: "Trail log", freedom: "free", internet: false, bring: "me", check: true, protected: [] };
  const withApp = workOf({ role: "member", folder: "C:/copy/work", tools: NONE, project: { ...project, app: "web" } });
  assert.equal(withApp.project.app, "web");
  assert.equal(workOf({ role: "member", folder: "C:/copy/work", tools: NONE, project: { ...project, app: "phone" } }).project.app, undefined, "only the three kinds");
  assert.ok(chatSystemText({ who: "ChatGPT", work: withApp }).includes(APP_TOLD));
  assert.ok(!chatSystemText({ who: "ChatGPT", work: workOf({ role: "member", folder: "C:/copy/work", tools: NONE, project }) }).includes(APP_TOLD));
  assert.ok(relayWanted(withApp, true).names.includes("mcp__hermesona__app_start"));
  const without = withoutRelayed(withApp, true);
  assert.equal(without.project.app, undefined);
  assert.ok(!chatSystemText({ who: "Gemini", work: without }).includes(APP_TOLD));
});

test("the lead is told the steps can start and use the project's app, so it plans with those tools", async () => {
  const { planRequestText, leadAppText } = await import("../src/runs/plan.mjs");
  const team = [{ name: "Claude", tools: { web: true, files: true, commands: true } }];
  const project = { name: "Trail log", check: "npm test", checkDir: "", rules: { freedom: "free", internet: true, bring: "me", protected: [] } };
  assert.ok(planRequestText({ goal: "Sort by distance", team, project: { ...project, app: "web" } }).includes(leadAppText("web")));
  assert.ok(leadAppText("unity").includes("run its tests"));
  assert.ok(!leadAppText("web").includes("Unity"));
  assert.ok(!planRequestText({ goal: "Sort by distance", team, project }).includes("app_start"));
});
