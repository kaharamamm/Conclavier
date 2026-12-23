// Codex, as a runtime this app owns: one app-server process at a time,
// started when a person's action needs it and ended when nothing does.
//
// It is an adapter of the kind "coding_session" (domain/capabilities.mjs):
// the request host never gives it a message. What it offers the rest of the
// app is a check (installed, signed in, ready), and a connection to its
// process for the coding-session host (host.mjs).
//
// Before a process is used for anything, this runtime has:
//
//   - checked the program: the reviewed build of Codex, by its bytes, and
//     after it started, by the version it reports (program.mjs);
//   - written Codex's settings into Codex's own folder, and had Codex report
//     them back as they are in force: MXC, the permission profile, the
//     approval policy, ChatGPT sign-in only, no connectors, plugins, skills,
//     hooks or sub-agents (settings.mjs). Anything else and the process is
//     ended and not used;
//   - refused to start while ~/.agents/skills exists, which Codex reads from
//     the person's home whatever CODEX_HOME says;
//   - refused to start while an earlier process, or a program it started,
//     may still be running.
//
// Signing in is Codex's own. It keeps its sign-in in its own folder
// (CODEX_HOME, which this app makes and names), and this app never reads it,
// never copies it and never asks Codex to start a sign-in. account/read is
// asked with refreshToken false, so a check does not even renew one. What it
// reports of the account is kept in memory only, and never its address.

import { existsSync, mkdirSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { NOT_USED } from "../domain/coding.mjs";
import { startFailure, verifyProgram } from "./program.mjs";
import { RpcError, createRpc, lineReader } from "./rpc.mjs";
import { KEY_VARIABLE, checkEffectiveConfig, checkReadiness, codexSettings, versionOf } from "./settings.mjs";
import { redact, serverArguments, serverEnvironment, startServer } from "./process.mjs";

const systemTimers = {
  setTimeout(work, ms) {
    const timer = setTimeout(work, ms);
    timer.unref?.();
    return timer;
  },
  clearTimeout: (timer) => clearTimeout(timer),
};

// Notifications this app does not want: raw reasoning is not shown.
const OPT_OUT = ["item/reasoning/textDelta", "item/reasoning/summaryTextDelta", "item/reasoning/summaryPartAdded"];

// A process that started and is not what this app requires. Not used.
export class SettingsError extends Error {
  constructor(message, problems = []) {
    super(message);
    this.name = "SettingsError";
    this.problems = problems;
  }
}

const caseless = process.platform === "win32";
const samePath = (a, b) => typeof a === "string" && typeof b === "string" && (caseless ? resolve(a).toLowerCase() === resolve(b).toLowerCase() : resolve(a) === resolve(b));

export function createCodexRuntime({
  command,
  prefixArgs = [],
  codexHome,
  // The TEMP and TMP of the commands Codex runs: denied to them, and never
  // around a session's folder.
  commandTemp = join(codexHome, "..", "codex-command-temp"),
  cwd = codexHome,
  simulated = false,
  // A chat, not a coding session: Codex's own tools are turned off too.
  chat = false,
  // (H7, D277) The profile with the network on: the Codex that runs a
  // project's commands. And, for ChatGPT's own Codex, a second profile with
  // the network on, that a thread in a project's copy names.
  network = false,
  projects = false,
  // The Codex that runs the commands of a step that only looks (D352): the
  // copy to read, never to write.
  looks = false,
  // On the person's API key instead of a ChatGPT sign-in (D345): what gives
  // the key as the process is started, or null for the plan.
  key = null,
  // The build the program must be ({ version, sha256 }), or null where none is
  // checked: the stand-in of the tests and the demonstration.
  build = null,
  // Skills Codex reads from the person's home, which no setting turns off.
  userSkills = join(homedir(), ".agents", "skills"),
  label = simulated ? "Simulated Codex" : "Codex",
  clientInfo = { name: "conclavier", title: "Conclavier", version: "0.1.0" },
  limits,
  timers = systemTimers,
  start = startServer,
  processes = undefined,
  sourceEnv = process.env,
  exclusive = () => true,
  log = () => {},
}) {
  // Settings that cannot be written stop Codex from starting, and nothing else.
  let settings = null;
  let settingsError = null;
  try {
    settings = codexSettings({ codexHome: resolve(codexHome), commandTemp: resolve(commandTemp), chat, network, projects, looks, key: key !== null });
  } catch (error) {
    settingsError = error;
  }
  let running = null;
  let starting = null;
  let generation = 0;
  // The end of the last process, while it is being seen to, and what an end
  // could not confirm: { handle, why }.
  let ending = null;
  let leftover = null;
  // Sessions that hold the process open.
  let holders = 0;
  const listeners = new Set();
  const tell = (method, ...args) => {
    for (const listener of listeners) {
      try {
        listener[method]?.(...args);
      } catch (error) {
        log(`a listener of the runtime failed: ${error?.message ?? error}`);
      }
    }
  };

  // Ends a process and what it started, and remembers an end that could not
  // be confirmed, so that no other process is started until it is.
  function endOf(handle, graceMs) {
    const done = handle.end(graceMs).then((result) => {
      if (result.ended) {
        if (leftover?.handle === handle) leftover = null;
      } else {
        leftover = { handle, why: result.why ?? "it was not seen to end" };
        log(`Codex's process could not be confirmed ended: ${leftover.why}`);
      }
      return result;
    });
    ending = done;
    done.finally(() => {
      if (ending === done) ending = null;
    });
    return done;
  }

  // Whatever an earlier process left is seen to before another is started.
  async function settled() {
    if (ending) await ending;
    if (leftover) {
      const again = await endOf(leftover.handle, 0);
      if (!again.ended) throw new Error(`An earlier Codex process, or a program it started, may still be running: ${again.why}. End it (Task Manager), then try again.`);
    }
  }

  function writeSettings() {
    mkdirSync(codexHome, { recursive: true });
    mkdirSync(settings.commandTemp, { recursive: true });
    const file = join(codexHome, "config.toml");
    const draft = `${file}.hermesona-${process.pid}.tmp`;
    writeFileSync(draft, settings.text, { encoding: "utf8", mode: 0o600 });
    renameSync(draft, file);
  }

  // Starts the process, initializes it, and has it report its settings.
  // Bounded: a process that does not answer in time is ended.
  async function launch() {
    if (!exclusive()) throw new Error("Another program holds this workspace, so Codex is not started from this one.");
    if (settingsError) throw new SettingsError(`Codex's settings cannot be written: ${settingsError.message}`);
    const secret = key === null ? null : key();
    if (key !== null && !secret) throw new SettingsError("There is no API key for it.");
    await settled();
    if (build) await verifyProgram(command, build);
    if (!simulated && userSkills && existsSync(userSkills)) throw new SettingsError(`Codex reads skills from ${userSkills}, and no setting turns that off. This app does not start Codex while that folder exists.`);
    writeSettings();
    generation += 1;
    const mine = generation;
    let rpc = null;
    let handle = null;
    let fault = null;
    const reader = lineReader({
      maxBytes: limits.lineBytes,
      onLine: (line) => rpc?.line(line),
      onFault: (why) => {
        fault = why;
        log(`Codex's process wrote something that is not its protocol (${why}); it is ended`);
        if (running?.generation === mine) running.stopping = true;
        endOf(handle, 0);
      },
    });
    handle = start({
      command,
      args: serverArguments({ prefix: prefixArgs }),
      env: { ...serverEnvironment(sourceEnv, { codexHome }), ...(secret ? { [KEY_VARIABLE]: secret.reveal() } : {}) },
      cwd,
      stderrBytes: limits.stderrBytes,
      ...(processes ? { processes } : {}),
      onData: (chunk) => reader.push(chunk),
      onExit: (how) => {
        const expected = running?.generation === mine ? running.stopping : true;
        rpc?.close("Codex\u{2019}s process ended.");
        if (running?.generation === mine) running = null;
        // Told once the end is seen to: what it started, ended too, or not.
        (ending ?? endOf(handle, 0)).then((result) => {
          tell("onExit", { generation: mine, code: how.code ?? null, signal: how.signal ?? null, error: how.error ?? null, fault, expected: expected === true && fault === null, treeEnded: result.ended, why: result.why ?? null });
        });
      },
    });
    rpc = createRpc({
      write: (text) => handle.write(text),
      timers,
      log,
      onRequest: (message) => tell("onRequest", mine, message),
      onNotification: (message) => {
        if (message.method === "account/updated") {
          const mode = message.params?.authMode;
          if (mode !== "chatgpt" && entry.account) entry.account = { ...entry.account, signedIn: false, changed: true };
        }
        tell("onNotification", mine, message);
      },
    });
    const entry = { generation: mine, rpc, handle, stopping: false, platform: null, account: null, settings: null };
    running = entry;
    try {
      const result = await rpc.request("initialize", { clientInfo, capabilities: { experimentalApi: false, optOutNotificationMethods: OPT_OUT } }, { timeoutMs: limits.startMs });
      if (result === null || typeof result !== "object" || typeof result.userAgent !== "string") throw new RpcError("protocol", "Codex\u{2019}s answer to initialize is not what its documentation describes.");
      entry.platform = { userAgent: result.userAgent.slice(0, 200), family: typeof result.platformFamily === "string" ? result.platformFamily.slice(0, 40) : null, os: typeof result.platformOs === "string" ? result.platformOs.slice(0, 40) : null, version: versionOf(result.userAgent) };
      if (build && entry.platform.version !== build.version) throw new SettingsError(`Codex reports version ${entry.platform.version ?? "(none)"}, not ${build.version} as reviewed for this app.`);
      if (result.codexHome !== undefined && !samePath(result.codexHome, codexHome)) throw new SettingsError(`Codex works from ${result.codexHome}, not from the folder this app made for it.`);
      if (!rpc.notify("initialized", {})) throw new RpcError("closed", "Codex\u{2019}s process could not be written to.");
      const problems = [...checkEffectiveConfig(await rpc.request("config/read", { includeLayers: false }, { timeoutMs: limits.callMs }), settings), ...checkReadiness(await rpc.request("windowsSandbox/readiness", null, { timeoutMs: limits.callMs }))];
      if (problems.length > 0) throw new SettingsError(`Codex does not run with the settings this app requires: ${problems.slice(0, 6).join("; ")}${problems.length > 6 ? `; and ${problems.length - 6} more` : ""}.`, problems);
      entry.settings = { checked: true, version: entry.platform.version };
      return entry;
    } catch (error) {
      entry.stopping = true;
      const result = await endOf(handle, 0);
      if (!result.ended) throw new Error(`${error?.message ?? error} And Codex's process could not be confirmed ended: ${result.why}.`);
      throw error;
    }
  }

  // The running process, started if it is not. One start at a time.
  async function ensure() {
    if (running && !running.stopping && !running.rpc.closed) return running;
    if (!starting) {
      starting = launch().finally(() => {
        starting = null;
      });
    }
    return starting;
  }

  const nothing = { ended: true, survivors: [], taskkill: null, why: null };

  // Asks it to end (its input closed, then ended after `graceMs`), and
  // resolves once that is seen to: { ended, why }.
  // With `started`, a process that is only being started is waited for first,
  // so that none is left with a key that was changed (D345).
  async function stop({ graceMs = limits.exitMs, started = false } = {}) {
    if (started && starting) await starting.catch(() => {});
    const entry = running;
    if (!entry) return ending ?? (leftover ? endOf(leftover.handle, 0) : nothing);
    entry.stopping = true;
    entry.rpc.close("Codex\u{2019}s process was ended by the app.");
    return endOf(entry.handle, graceMs);
  }

  // Ends it now, and what it started with it.
  async function kill() {
    const entry = running;
    if (!entry) return ending ?? (leftover ? endOf(leftover.handle, 0) : nothing);
    entry.stopping = true;
    return endOf(entry.handle, 0);
  }

  // What account/read says, read field by field. The address is not kept.
  function readAccount(result) {
    const value = result?.account;
    const type = value === null || value === undefined ? null : typeof value.type === "string" ? value.type.slice(0, 40) : "unknown";
    return {
      type,
      signedIn: type === "chatgpt",
      planType: type === "chatgpt" && typeof value.planType === "string" ? value.planType.slice(0, 40) : null,
      requiresOpenaiAuth: result?.requiresOpenaiAuth === true,
      changed: false,
    };
  }

  // Asks the process where its sign-in stands, and remembers the answer with
  // that process. Never renews a sign-in: refreshToken is false.
  async function accountOf(entry) {
    entry.account = readAccount(await entry.rpc.request("account/read", { refreshToken: false }, { timeoutMs: limits.callMs }));
    return entry.account;
  }

  return {
    id: "codex",
    label,
    kind: "coding_session",
    providers: ["codex"],
    routes: ["subscription"],
    simulated,

    // Installed, signed in with ChatGPT, and ready. Starts the process to ask,
    // and ends it again unless a session holds it. Never starts a sign-in.
    async check() {
      let entry;
      try {
        entry = await ensure();
      } catch (error) {
        const message = redact(error?.message ?? error).slice(0, 600);
        if (error instanceof SettingsError) return { discovered: true, authenticated: false, reachable: false, error: `${NOT_USED}${message}` };
        return { discovered: false, authenticated: false, reachable: false, error: startFailure(error, message) };
      }
      // Read into a value of this check's own: the process may be ended below.
      let said;
      try {
        said = await accountOf(entry);
      } catch (error) {
        return { discovered: true, authenticated: false, reachable: false, error: `Codex did not say where its sign-in stands: ${redact(error?.message ?? error).slice(0, 300)}` };
      } finally {
        if (holders === 0) await stop();
      }
      if (key !== null) {
        if (said.type !== null || said.requiresOpenaiAuth) return { discovered: true, authenticated: false, reachable: false, error: "Codex did not say that it runs on the API key this app gave it, so this app does not use it." };
        return { discovered: true, authenticated: true, reachable: true };
      }
      if (said.type === "apiKey") return { discovered: true, authenticated: false, reachable: false, error: "Codex is signed in with an API key, which this app does not use: it runs Codex only with a ChatGPT sign-in, and never on paid API billing." };
      if (said.type === null) return { discovered: true, authenticated: false, reachable: false, error: "Codex is installed and not signed in with ChatGPT." };
      if (!said.signedIn) return { discovered: true, authenticated: false, reachable: false, error: `Codex is signed in with something other than ChatGPT (${said.type}), which this app does not use.` };
      if (!said.requiresOpenaiAuth) return { discovered: true, authenticated: true, reachable: false, error: "Codex is set up for a provider that needs no OpenAI sign-in, which this app does not use." };
      return { discovered: true, authenticated: true, reachable: true };
    },

    // Codex chooses its own model. Its catalog is not a list of what this
    // account is entitled to, so none is recorded as one.
    async listModels() {
      return [];
    },

    ensure,
    stop,
    kill,
    settings,
    current: () => (running && !running.stopping && !running.rpc.closed ? running : null),
    generation: () => generation,
    accountOf,
    // What the running process last said of its account, if it is running.
    account: () => (running && !running.stopping ? running.account : null),
    hold: () => {
      holders += 1;
    },
    release: () => {
      holders = Math.max(0, holders - 1);
    },
    stderr: () => running?.handle.stderr() ?? "",
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}
