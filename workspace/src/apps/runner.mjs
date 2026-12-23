// A run's running app (H7, seeing the running app, D284, D285): started by
// a step's AI in the run's copy, seen and used by the AIs and the person,
// and gone when the run ends.
//
// What holds:
//
//   - One running app per run, in the run's copy. It stops at the end of the
//     run, on the person's Stop, on an AI's app_stop, and when the app closes.
//   - A web app and an Electron app run in Codex's sandbox (command/exec of a
//     Codex of their own, started in the copy): they write in the copy only.
//     Windows' sandbox lets this app reach them on 127.0.0.1 only with the
//     network on, so that Codex has it (D284: the running app alone; the
//     AIs' other commands stay as the project says).
//   - A web app is shown in a view of its own (shell/appviews.mjs): signed
//     in to nothing, its own address and public https pages only.
//   - An Electron app is started from the copy's own Electron with its own
//     profile in the sandbox's temp folder, Chromium's own sandbox off (it
//     cannot nest in Windows' one) and a debugging port on 127.0.0.1; its
//     window shows on the person's screen. Its Electron folder is made
//     readable to sandboxed programs, in the copy only.
//   - A Unity game opens in the person's own Unity, through their Unity
//     CLI, on the run's copy, never their own folder. It runs outside the
//     sandbox, with their rights, so it opens only after the person's yes
//     for this run (or their setting that it need not ask): the caller asks.
//     A Unity this app opened is closed by it; another is never touched.
//
// Every program is started through codex/process.mjs (the caller's `run`).

import { cmdLine } from "../codex/cmdline.mjs";
import { existsSync, readFileSync } from "node:fs";
import { cp, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { createPage } from "./page.mjs";
import { connectPort } from "./port.mjs";

export const START_WAIT_MS = 3 * 60_000;
export const UNITY_WAIT_MS = 25 * 60_000;
const OUTPUT_KEPT = 20_000;
const STEPS_KEPT = 12;
const SHELL = "C:\\Windows\\System32\\cmd.exe";
const ICACLS = "C:\\Windows\\System32\\icacls.exe";
// Sandboxed programs, as Windows names all of them (ALL APPLICATION PACKAGES).
const ALL_PACKAGES = "*S-1-15-2-1:(OI)(CI)(RX)";
// The address a dev server prints: on this computer, with a port.
// What Chromium prints when its debugging channel is open.
const DEVTOOLS = /DevTools listening on ws:\/\/127\.0\.0\.1:(\d{2,5})\//;
const ADDRESS = /\bhttps?:\/\/(?:localhost|127\.0\.0\.1|\[::1\]):(\d{2,5})(?:\/[^\s"'<>]*)?/i;
// eslint-disable-next-line no-control-regex
const ANSI = /\u001b\[[0-9;?]*[ -/]*[@-~]/g;

const settle = (ms) =>
  new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    timer.unref?.();
  });

// Whether a Unity game's copy may be opened: Unity's Pipeline package is in
// it, and git leaves out what Unity writes (Library, Temp), so that nothing of
// it is ever saved with a step.
export function unityReady(folder) {
  let manifest = "";
  try {
    manifest = readFileSync(join(folder, "Packages", "manifest.json"), "utf8");
  } catch {
    return { ok: false, why: "This game has no Packages/manifest.json, so it is not a Unity project the AIs can open." };
  }
  if (!/"com\.unity\.pipeline"\s*:/.test(manifest)) return { ok: false, why: "This game does not have Unity\u{2019}s Pipeline package, which the Unity CLI needs to drive it. Add it with \u{201c}unity pipeline install\u{201d} in your project, then run again." };
  let ignore = "";
  try {
    ignore = readFileSync(join(folder, ".gitignore"), "utf8");
  } catch {
    ignore = "";
  }
  const left = (name) => new RegExp(`^\\s*/?(?:\\[${name[0].toUpperCase()}${name[0].toLowerCase()}\\]|${name[0]})${name.slice(1)}/?\\s*$`, "mi").test(ignore);
  if (!left("Library") || !left("Temp")) return { ok: false, why: "This game\u{2019}s .gitignore does not leave out Unity\u{2019}s Library and Temp folders, so what Unity writes could be saved with the AIs\u{2019} work. Add them to .gitignore, then run again." };
  return { ok: true };
}

export function createAppRunner({ makeRuntime = null, views = null, run = null, unityPath = null, connect = connectPort, clock = () => Date.now(), log = () => {}, tell = () => {}, wait = settle }) {
  const apps = new Map();

  const stepOf = (app, kind, label) => {
    app.steps.push({ kind, label: String(label).slice(0, 300), at: clock() });
    if (app.steps.length > STEPS_KEPT) app.steps.shift();
    tell(app.conversationId);
  };

  // What the page shows of a chat's running app, or null.
  function viewOf(conversationId) {
    for (const app of apps.values()) {
      if (app.conversationId !== conversationId || app.state === "stopped") continue;
      return { runId: app.runId, kind: app.kind, state: app.state, address: app.kind === "web" ? app.address : null, start: app.start, title: app.title ?? "", who: app.who, why: app.why, steps: app.steps.slice(-4), picture: app.picture ?? null, size: app.size ?? null, since: app.startedAt };
    }
    return null;
  }

  const appOfRun = (runId) => {
    const app = apps.get(runId);
    return app && app.state !== "stopped" ? app : null;
  };

  // Who uses the app now, for the line above it.
  function using(runId, who, why = "") {
    const app = appOfRun(runId);
    if (!app) return;
    app.who = who;
    if (why) app.why = String(why).slice(0, 160);
    tell(app.conversationId);
  }

  // ---- starting -----------------------------------------------------------------------
  async function start({ runId, conversationId, kind, folder, start: line = "", projectFolder = null, who = "", why = "" }) {
    const had = appOfRun(runId);
    if (had && had.state === "up") return { ok: true, already: true, app: had };
    if (had && had.state === "starting") return { ok: false, message: "The app is starting already. Wait for it, then look at it." };
    const app = { runId, conversationId, kind, folder, start: line, state: "starting", steps: [], who, why: String(why).slice(0, 160), output: "", startedAt: clock(), stop: null };
    apps.set(runId, app);
    tell(conversationId);
    try {
      if (kind === "web") await startWeb(app);
      else if (kind === "electron") await startElectron(app);
      else if (kind === "unity") await startUnity(app, projectFolder);
      else throw new Error("This project has no running app set.");
      if (app.state === "stopped") return { ok: false, message: "The app was stopped while it started." };
      app.state = "up";
      stepOf(app, "start", kind === "web" ? `Started the app \u{b7} ${app.address}` : kind === "electron" ? "Started the app \u{b7} its window is open" : "Opened the game in your Unity");
      return { ok: true, app };
    } catch (error) {
      const message = String(error?.message ?? error).slice(0, 600);
      log(`a run's app did not start: ${message}`);
      await end(app, "failed");
      app.failed = message;
      tell(conversationId);
      return { ok: false, message, output: tailOf(app.output, 3_000) };
    }
  }

  // A command in the app's own Codex, its output streamed, its end awaited apart.
  async function sandboxed(app, command, env) {
    if (!makeRuntime) throw new Error("Codex is not set up on this computer, so the app cannot be run in its sandbox.");
    const runtime = makeRuntime(app.folder, { network: true });
    app.runtime = runtime;
    const entry = await runtime.ensure();
    const processId = `app-${app.runId}`;
    app.processId = processId;
    app.unsubscribe = runtime.subscribe({
      onNotification: (_generation, message) => {
        if (message?.method !== "command/exec/outputDelta" || message.params?.processId !== processId) return;
        const text = Buffer.from(String(message.params.deltaBase64 ?? ""), "base64").toString("utf8").replace(ANSI, "");
        app.output = (app.output + text).slice(-OUTPUT_KEPT);
      },
    });
    app.exec = entry.rpc
      .request("command/exec", { command, processId, streamStdoutStderr: true, disableTimeout: true, disableOutputCap: true, cwd: app.folder, env }, { timeoutMs: 7 * 24 * 3_600_000 })
      .then(
        (answer) => ({ exitCode: Number.isInteger(answer?.exitCode) ? answer.exitCode : null }),
        (error) => ({ exitCode: null, error: String(error?.message ?? error) }),
      );
    app.exec.then((ended) => {
      app.exited = ended;
      if (app.state === "up") {
        stepOf(app, "stopped", `The app ended by itself${ended.exitCode !== null ? ` (exit ${ended.exitCode})` : ""}`);
        end(app, "ended").catch(() => null);
      }
    });
    return entry;
  }

  async function startWeb(app) {
    if (!views) throw new Error("This window cannot show a web app.");
    const line = cmdLine(app.start);
    await sandboxed(app, line.command, { NODE_OPTIONS: "--preserve-symlinks --preserve-symlinks-main", BROWSER: "none", FORCE_COLOR: "0", NO_COLOR: "1", ...line.env });
    const until = clock() + START_WAIT_MS;
    let found = null;
    while (!found && clock() < until && !app.exited && app.state !== "stopped") {
      found = ADDRESS.exec(app.output);
      if (!found) await wait(300);
    }
    if (app.state === "stopped") return;
    if (!found) throw new Error(app.exited ? `The start line ended before the app was up${app.exited.exitCode !== null ? ` (exit ${app.exited.exitCode})` : ""}. What it printed:\n${tailOf(app.output, 1_500)}` : `The start line printed no address on this computer within ${Math.round(START_WAIT_MS / 60_000)} minutes.`);
    const port = Number(found[1]);
    app.address = `http://localhost:${port}${(found[0].split(`:${port}`)[1] ?? "") || "/"}`;
    app.origin = `http://localhost:${port}`;
    const shown = await views.open(app.runId, app.address, { port });
    app.view = shown;
    app.page = createPage({ send: shown.send, onEvent: shown.onEvent, clock });
    await app.page.prepare();
    const at = await app.page.where().catch(() => ({ title: "" }));
    app.title = at.title;
  }

  async function startElectron(app) {
    const dist = join(app.folder, "node_modules", "electron", "dist");
    const program = join(dist, "electron.exe");
    if (!existsSync(program)) throw new Error("The copy has no Electron of its own (node_modules\\electron). Set the project\u{2019}s get-ready line, such as npm ci, so that each copy has it.");
    if (!run) throw new Error("This window cannot start an Electron app.");
    // Sandboxed programs may read the copy's Electron (seen: it stops at its start otherwise).
    const granted = await run({ name: "icacls", command: ICACLS, args: [dist, "/grant", ALL_PACKAGES, "/T", "/Q"], cwd: app.folder, timeoutMs: 120_000 });
    if (granted.code !== 0) throw new Error("The copy\u{2019}s Electron could not be made readable to the sandbox.");
    // Electron picks its debugging port itself and says which (Chromium's
    // "DevTools listening on" line): this app opens no port of its own.
    // Each its own argument: Codex quotes one with a space as a C program
    // reads it, and cmd keeps a command line whose only quotes are around the
    // program. Through cmd, for the sandbox's own %TEMP%.
    await sandboxed(app, [SHELL, "/d", "/c", program, "--no-sandbox", `--user-data-dir=%TEMP%\\hermesona-app-${app.runId}`, "--remote-debugging-port=0", "."], { ELECTRON_ENABLE_LOGGING: "1" });
    const until = clock() + START_WAIT_MS;
    let said = null;
    while (!said && clock() < until && !app.exited && app.state !== "stopped") {
      said = DEVTOOLS.exec(app.output);
      if (!said) await wait(250);
    }
    if (app.state === "stopped") return;
    if (!said) throw new Error(app.exited ? `The Electron app ended before its window opened${app.exited.exitCode !== null ? ` (exit ${app.exited.exitCode})` : ""}. What it printed:\n${tailOf(app.output, 1_500)}` : "The Electron app did not open its debugging channel within three minutes.");
    const port = Number(said[1]);
    app.port = port;
    const channel = await connect(port, { clock, waitMs: 60_000, stopped: () => app.state === "stopped" || Boolean(app.exited) });
    if (app.state === "stopped") {
      channel?.close();
      return;
    }
    if (!channel) throw new Error(app.exited ? `The Electron app ended before its window opened. What it printed:\n${tailOf(app.output, 1_500)}` : "The Electron app opened no window within three minutes.");
    app.channel = channel;
    app.title = channel.title;
    app.page = createPage({ send: channel.send, onEvent: channel.onEvent, clock });
    await app.page.prepare();
  }

  async function unity(app, args, timeoutMs = 120_000) {
    const done = await run({ name: "Unity CLI", command: unityPath(), args: ["--no-banner", "--non-interactive", ...args], cwd: app.folder, timeoutMs });
    return done;
  }
  const unityJson = (done) => {
    try {
      return JSON.parse(String(done.out ?? "").trim() || "null");
    } catch {
      return null;
    }
  };

  async function startUnity(app, projectFolder) {
    if (!run || !unityPath || !unityPath()) throw new Error("The Unity CLI was not found on this computer. Install it (winget install Unity.CLI), sign in with \u{201c}unity auth login\u{201d}, then run again.");
    const ready = unityReady(app.folder);
    if (!ready.ok) throw new Error(ready.why);
    // The person's Library, copied in, read only, so that the first open does not import everything (D285).
    const library = projectFolder ? join(projectFolder, "Library") : null;
    if (library && existsSync(library) && !existsSync(join(app.folder, "Library"))) {
      try {
        await cp(library, join(app.folder, "Library"), { recursive: true, errorOnExist: false, force: false, preserveTimestamps: true });
        stepOf(app, "start", "Copied your project\u{2019}s Library into the copy, so that Unity imports less");
      } catch (error) {
        log(`a game's Library could not be copied in; Unity imports it instead: ${error?.message ?? error}`);
        await rm(join(app.folder, "Library"), { recursive: true, force: true }).catch(() => null);
      }
    }
    const opened = await unity(app, ["open", app.folder]);
    if (opened.code !== 0) throw new Error(`Your Unity did not open the copy: ${String(opened.err || opened.out).trim().slice(0, 400)}`);
    app.unityOpened = true;
    stepOf(app, "start", "Your Unity is opening the copy; the first time, it imports the game");
    const until = clock() + UNITY_WAIT_MS;
    while (clock() < until && app.state !== "stopped") {
      const status = unityJson(await unity(app, ["status", "--json"], 30_000));
      // The CLI says { success, data: { instances: [...] } }.
      const instances = Array.isArray(status) ? status : Array.isArray(status?.data?.instances) ? status.data.instances : [];
      const mine = instances.find((one) => samePath(String(one?.projectPath ?? one?.project ?? ""), app.folder));
      if (mine?.state === "ready") return;
      await wait(5_000);
    }
    if (app.state !== "stopped") throw new Error("Your Unity did not have the copy ready within 25 minutes.");
  }

  // A command of the Unity CLI on the copy's Editor, as JSON.
  async function unityCommand(app, group, name, params = {}, timeoutMs = 120_000) {
    const flags = Object.entries(params).flatMap(([key, value]) => [`--${key}`, String(value)]);
    const done = await unity(app, ["command", "--project-path", app.folder, "--json", "--result-only", group, name, ...flags], timeoutMs);
    const said = unityJson(done);
    if (done.code !== 0 || (said && said.success === false)) {
      const why = said?.errors?.[0]?.message ?? String(done.err || done.out).trim();
      return { ok: false, message: `Unity said: ${String(why).slice(0, 600)}` };
    }
    return { ok: true, result: said };
  }

  // ---- using ----------------------------------------------------------------------------
  async function look(runId) {
    const app = appOfRun(runId);
    if (!app || app.state !== "up") return { ok: false, message: "The app is not running. Start it with app_start." };
    if (app.kind === "unity") {
      const path = join(app.folder, "..", `unity-look-${clock()}.png`);
      const shot = await unityCommand(app, "capture", "game_view", { "output-path": path, width: 1280, height: 720 });
      if (!shot.ok) return shot;
      try {
        const bytes = await readFile(path);
        return { ok: true, bytes };
      } finally {
        rm(path, { force: true }).catch(() => null);
      }
    }
    return app.page.look();
  }

  async function read(runId) {
    const app = appOfRun(runId);
    if (!app || app.state !== "up") return { ok: false, message: "The app is not running. Start it with app_start." };
    if (app.kind === "unity") return { ok: false, message: "A game is not read like a page: look at it with app_look, and read its console with unity_console." };
    const page = await app.page.read();
    const output = app.kind === "web" ? tailOf(app.output, 2_000) : "";
    return { ...page, output };
  }

  async function press(runId, { element = null, x = null, y = null, key = "" } = {}) {
    const app = appOfRun(runId);
    if (!app || app.state !== "up") return { ok: false, message: "The app is not running. Start it with app_start." };
    if (app.kind === "unity") {
      if (typeof key === "string" && key !== "") return unityCommand(app, "runtime", "simulate_key", { key: key.slice(0, 40) });
      if (Number.isFinite(x) && Number.isFinite(y)) return unityCommand(app, "runtime", "simulate_pointer", { x: Math.round(x), y: Math.round(y) });
      return { ok: false, message: "In a game, press a key (key) or a point of the Game view (x and y, from its bottom left)." };
    }
    return app.page.press(element);
  }

  async function type(runId, { element, text, enter = false }) {
    const app = appOfRun(runId);
    if (!app || app.state !== "up") return { ok: false, message: "The app is not running. Start it with app_start." };
    if (app.kind === "unity") return { ok: false, message: "Typing goes into a web or Electron app\u{2019}s fields; in a game, press keys with app_press." };
    return app.page.type(element, text, { enter });
  }

  async function size(runId, { width, height }) {
    const app = appOfRun(runId);
    if (!app || app.state !== "up") return { ok: false, message: "The app is not running. Start it with app_start." };
    if (app.kind === "unity") return { ok: false, message: "A game\u{2019}s size is its Game view\u{2019}s; app_look takes it at 1280 \u{d7} 720." };
    const done = await app.page.size(width, height);
    if (done.ok) {
      app.size = { width: done.width, height: done.height };
      tell(app.conversationId);
    }
    return done;
  }

  async function go(runId, path) {
    const app = appOfRun(runId);
    if (!app || app.state !== "up") return { ok: false, message: "The app is not running. Start it with app_start." };
    if (app.kind !== "web") return { ok: false, message: "Only a web app is opened by its path." };
    const clean = String(path ?? "").trim();
    if (!/^\/[^\s]*$/.test(clean) || clean.startsWith("//")) return { ok: false, message: "Give a path of the app that starts with /, such as /settings." };
    return app.page.go(`${app.origin}${clean}`);
  }

  async function play(runId, on) {
    const app = appOfRun(runId);
    if (!app || app.state !== "up" || app.kind !== "unity") return { ok: false, message: "No game is open in Unity for this run. Start it with app_start." };
    return unityCommand(app, "editor.playmode", on ? "start" : "stop");
  }

  async function console(runId) {
    const app = appOfRun(runId);
    if (!app || app.state !== "up" || app.kind !== "unity") return { ok: false, message: "No game is open in Unity for this run. Start it with app_start." };
    return unityCommand(app, "console", "get", { level: "warn", tail: 40 });
  }

  async function tests(runId, mode = "editor") {
    const app = appOfRun(runId);
    if (!app || app.state !== "up" || app.kind !== "unity") return { ok: false, message: "No game is open in Unity for this run. Start it with app_start." };
    return unityCommand(app, "test", "run", { mode: mode === "playmode" ? "playmode" : "editor" }, 15 * 60_000);
  }

  // The newest errors of a web or Electron app.
  const errorsOf = (runId) => appOfRun(runId)?.page?.errors() ?? [];

  // The person's "Show its window" for an Electron app.
  async function front(runId) {
    const app = appOfRun(runId);
    if (!app || app.state !== "up") return { ok: false };
    if (app.kind === "unity") {
      const done = await unityCommand(app, "editor", "focus").catch(() => ({ ok: false }));
      return { ok: done.ok };
    }
    return app.page.front();
  }

  // ---- stopping -------------------------------------------------------------------------
  async function end(app, state) {
    if (app.state === "stopped") return;
    app.state = "stopped";
    app.endedAs = state;
    try {
      app.channel?.close();
    } catch {
      // Already closed.
    }
    if (app.view) await views.close(app.runId).catch(() => null);
    if (app.runtime) {
      try {
        if (app.processId && !app.exited) await (await app.runtime.ensure()).rpc.request("command/exec/terminate", { processId: app.processId }, { timeoutMs: 10_000 }).catch(() => null);
      } finally {
        app.unsubscribe?.();
        await app.runtime.stop().catch((error) => log(`a run's app could not be ended: ${error?.message ?? error}`));
      }
    }
    if (app.unityOpened) {
      const closed = await unity(app, ["close", app.folder, "--timeout", "60"], 90_000).catch(() => ({ code: 1 }));
      if (closed.code !== 0) await unity(app, ["close", app.folder, "--force"], 60_000).catch(() => null);
    }
    tell(app.conversationId);
  }

  async function stop(runId, why = "") {
    const app = apps.get(runId);
    if (!app || app.state === "stopped") return { ok: true, was: false };
    if (why) stepOf(app, "stopped", why);
    await end(app, "stopped");
    return { ok: true, was: true, kind: app.kind, start: app.start, ranMs: clock() - app.startedAt, unity: app.unityOpened === true, who: app.who ?? "" };
  }

  async function stopAll() {
    await Promise.all([...apps.keys()].map((runId) => stop(runId)));
  }

  const runningNow = () => [...apps.values()].filter((app) => app.state !== "stopped").length;

  // The person's tab shows or hides the web app's view.
  const show = (runId, bounds) => (appOfRun(runId)?.view ? views.show(runId, bounds) : { ok: false });
  const hide = () => views?.hide() ?? { ok: true };
  const noteSteps = (runId, kind, label) => {
    const app = appOfRun(runId);
    if (app) stepOf(app, kind, label);
  };
  const setPicture = (runId, picture) => {
    const app = appOfRun(runId);
    if (!app) return;
    app.picture = picture;
    tell(app.conversationId);
  };

  return { start, look, read, press, type, size, go, play, console, tests, errorsOf, front, stop, stopAll, viewOf, appOfRun, using, show, hide, noteSteps, setPicture, runningNow };
}

function tailOf(text, most) {
  const all = String(text ?? "");
  return all.length > most ? `\u{2026}${all.slice(all.length - most)}` : all;
}

function samePath(a, b) {
  const clean = (path) => path.replaceAll("/", "\\").replace(/\\+$/, "").toLowerCase();
  return clean(a) === clean(b);
}
