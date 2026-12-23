// A program of an AI's own, as a process this app owns: Codex's app-server,
// and, since H1, the person's own Claude Code (claude/adapter.ts). The only
// file of the app that starts a program.
//
// What it holds to, told for Codex, for which it was made. Claude Code is
// given an environment made the same way (claude/program.ts) and is started
// and ended by the same code:
//
//   - The program is named by the main process, as an absolute path to an
//     executable, never by the page. It is started with no shell, so nothing
//     in its arguments is read as a command.
//   - It is given an environment of its own: a short list of what a Windows or
//     POSIX program needs to run, and CODEX_HOME, the folder this app gives
//     Codex for its own state and its own sign-in. No variable of the person's
//     is passed through by default, and none that names a key, a token, a
//     secret or a password is passed at all. So Codex cannot fall back to an
//     API key it found in the environment.
//   - Its settings are in the config.toml this app writes into CODEX_HOME
//     (settings.mjs), and nowhere else: nothing on its command line can be
//     read as a setting.
//   - What it writes on its error stream is kept, bounded, with anything that
//     looks like a credential taken out.
//   - Ending it ends what it started too, and is said to have done so only
//     when it is seen to have: on Windows the processes descended from it are
//     listed while it runs (by the system's own PowerShell and CIM), the whole
//     tree is ended by the system's own taskkill, and the list is taken again.
//     A process of that tree still in it, or a list that cannot be taken, is
//     an end that is not confirmed.

import { spawn } from "node:child_process";
import { isAbsolute, join } from "node:path";

// What a program needs from the environment to run at all, and nothing else.
const PASSED = ["SystemRoot", "SystemDrive", "windir", "ComSpec", "PATHEXT", "PATH", "TEMP", "TMP", "USERPROFILE", "HOMEDRIVE", "HOMEPATH", "HOME", "APPDATA", "LOCALAPPDATA", "ProgramData", "ProgramFiles", "ProgramFiles(x86)", "ProgramW6432", "CommonProgramFiles", "CommonProgramFiles(x86)", "NUMBER_OF_PROCESSORS", "PROCESSOR_ARCHITECTURE", "OS", "USERNAME", "LANG", "LC_ALL", "TMPDIR"];
// Never passed, whatever list asks for them.
const SECRET_NAME = /KEY|TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIAL|AUTH|COOKIE|SESSION/i;

// What is passed of the person's environment to a program of an AI's own.
// `also` names more variables it may have; none that is named like a secret.
export function programEnvironment(source, also = []) {
  const wanted = new Map([...PASSED, ...also].map((name) => [name.toLowerCase(), name]));
  const env = {};
  for (const [name, value] of Object.entries(source ?? {})) {
    if (typeof value !== "string" || !wanted.has(name.toLowerCase()) || SECRET_NAME.test(name)) continue;
    env[name] = value;
  }
  return env;
}

// The environment the app-server is started with.
export function serverEnvironment(source, { codexHome }) {
  if (typeof codexHome !== "string" || !isAbsolute(codexHome)) throw new Error("Codex's own folder is an absolute path.");
  const env = programEnvironment(source);
  env.CODEX_HOME = codexHome;
  return env;
}

// The app-server, over its standard input and output. No `-c`: every setting
// is in the file this app wrote, so that what Codex reports can be compared
// with one source.
export function serverArguments({ prefix = [] } = {}) {
  return [...prefix, "app-server", "--listen", "stdio://"];
}

// A program started with no shell must be one the system can start by
// itself. A .cmd, .bat or .ps1 script needs a shell, and is refused.
export function checkCommand(command, name = "Codex") {
  if (typeof command !== "string" || !isAbsolute(command)) throw new Error(`${name} is started by an absolute path to its program.`);
  if (/\.(cmd|bat|ps1|vbs|js|sh)$/i.test(command)) throw new Error(`${name} is started as a program, not through a script that needs a shell.`);
  return command;
}

// Takes credentials out of text that is about to be kept or shown.
const SHAPES = [
  /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g, // a JWT
  /\b(sk|rk|pk|sess)-[A-Za-z0-9_-]{12,}/g, // an API key
  /\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}/gi, // an authorization header's value
  /\b(access_token|refresh_token|id_token|api_key|apikey|password|secret)(["'\s]*[:=]\s*["']?)[^\s"',}]{6,}/gi, // key=value
];
export function redact(text) {
  let clean = String(text ?? "");
  clean = clean.replace(SHAPES[0], "[secret]").replace(SHAPES[1], "[secret]").replace(SHAPES[2], (_, scheme) => `${scheme} [secret]`).replace(SHAPES[3], (_, name, between) => `${name}${between}[secret]`);
  return clean;
}

// ---- programs of the system, to end a tree and to see that it ended -----------------------------
// Runs one program of the system by its full path, with no shell, for a bounded
// time. Resolves to its exit code (null if it could not run or did not end in
// time) and what it wrote on its output.
function runSystem(file, args, timeoutMs) {
  return new Promise((resolve) => {
    let out = "";
    let done = false;
    let child;
    const finish = (code) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve({ code, out });
    };
    const timer = setTimeout(() => {
      try {
        child?.kill();
      } catch {
        // It is gone.
      }
      finish(null);
    }, timeoutMs);
    try {
      child = spawn(file, args, { shell: false, windowsHide: true, stdio: ["ignore", "pipe", "ignore"] });
    } catch {
      finish(null);
      return;
    }
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk) => {
      if (out.length < 16_000_000) out += chunk;
    });
    child.on("error", () => finish(null));
    child.on("close", (code) => finish(code));
  });
}

// Every process on this computer: its id, its parent's id, when it was made, and its name.
const LIST_SCRIPT = "Get-CimInstance -ClassName Win32_Process | ForEach-Object { if ($_.CreationDate) { '{0} {1} {2} {3}' -f $_.ProcessId, $_.ParentProcessId, $_.CreationDate.ToUniversalTime().ToString('o'), $_.Name } }";
export async function listProcesses({ systemRoot = process.env.SystemRoot ?? "C:\\Windows" } = {}) {
  const powershell = join(systemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  const { code, out } = await runSystem(powershell, ["-NoProfile", "-NonInteractive", "-Command", LIST_SCRIPT], 30_000);
  if (code !== 0) return null;
  const list = [];
  for (const line of out.split(/\r?\n/)) {
    const match = line.trim().match(/^(\d+) (\d+) (\S+)(?: (.*))?$/);
    const created = match ? Date.parse(match[3]) : NaN;
    if (match && Number.isFinite(created)) list.push({ pid: Number(match[1]), ppid: Number(match[2]), created, name: match[4] ?? "" });
  }
  return list.length > 0 ? list : null;
}

// The processes descended from `root` ({ pid, created }), by their parents'
// ids. Windows uses an id again once its process has ended, so a process is
// not taken for a child of a parent it could not have had: one made before
// that parent, one made after the root had ended, or one whose parent's id
// now belongs to a later process that made it.
export function descendantsOf(list, root, { endedAt = null, slackMs = 1_000 } = {}) {
  const found = new Map();
  const queue = [root];
  while (queue.length > 0) {
    const parent = queue.shift();
    const reused = list.find((other) => other.pid === parent.pid && other.created > parent.created + slackMs);
    for (const one of list) {
      const key = `${one.pid}@${one.created}`;
      if (one.ppid !== parent.pid || one.pid === parent.pid || one.created < parent.created - slackMs || found.has(key)) continue;
      if (reused && one.created >= reused.created - slackMs) continue;
      if (parent === root && endedAt !== null && one.created > endedAt + slackMs) continue;
      found.set(key, one);
      queue.push(one);
    }
  }
  return [...found.values()];
}
const sameProcess = (a, b) => a.pid === b.pid && a.created === b.created;

// Starts the app-server, or another AI's program, whose `name` is what is said
// of it. Returns the running process's handle:
//
//   write(text)    writes to its input; false if it cannot
//   end(graceMs)   ends it and what it started (after `graceMs` with its input
//                  closed, if it is given), and resolves to whether that was
//                  seen: { ended, survivors, taskkill, why }
//   kill()         end(0)
//   pid, exited    its id, and a promise of how it exited: { code, signal }
//   closed         a promise kept once its output has ended as well
//   closeInput()   closes its input, which tells a program that reads it to finish
//   stderr()       the last of what it wrote on its error stream, without credentials
//
// `onData` is given what it writes on its output, as it comes; `onExit` how it ended.
export function startServer({ name = "Codex", command, args, env, cwd, onData, onExit, stderrBytes, platform = process.platform, systemRoot = process.env.SystemRoot ?? "C:\\Windows", processes = () => listProcesses({ systemRoot }) }) {
  checkCommand(command, name);
  const startedAt = Date.now();
  const child = spawn(command, args, { cwd, env, shell: false, windowsHide: true, stdio: ["pipe", "pipe", "pipe"] });
  let errors = "";
  let ending = null;
  let spawnFailed = false;
  let endedAt = null;
  const exited = new Promise((resolve) => {
    child.once("exit", (code, signal) => {
      endedAt = Date.now();
      resolve({ code, signal });
    });
    child.once("error", (error) => {
      spawnFailed = true;
      resolve({ code: null, signal: null, error: error.code ?? "spawn_failed" });
    });
  });
  exited.then((how) => onExit?.(how));
  // What it wrote may still be on its way when it has exited.
  const closed = new Promise((resolve) => {
    child.once("close", () => resolve());
    child.once("error", () => resolve());
  });
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (chunk) => onData?.(chunk));
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (chunk) => {
    errors = redact(`${errors}${chunk}`);
    if (errors.length > stderrBytes) errors = errors.slice(errors.length - stderrBytes);
  });
  // A write to a process that has gone is an error of the pipe, not of the app.
  child.stdin.on("error", () => {});

  const running = () => !spawnFailed && child.exitCode === null && child.signalCode === null && Boolean(child.pid);
  const within = (promise, ms) => Promise.race([promise.then(() => true), new Promise((resolve) => setTimeout(() => resolve(false), ms).unref?.())]);
  const taskkill = join(systemRoot, "System32", "taskkill.exe");

  async function endWindows(graceMs) {
    if (!child.pid) return { ended: true, survivors: [], taskkill: null, why: null };
    // The tree while it is still a tree: a child whose parent has ended can no
    // longer be found from the root.
    const before = running() ? await processes() : null;
    const root = before?.find((one) => one.pid === child.pid && one.created >= startedAt - 5_000) ?? { pid: child.pid, created: startedAt - 5_000 };
    let killed = null;
    if (running()) {
      try {
        child.stdin.end();
      } catch {
        // Already closed.
      }
      if (graceMs > 0) await within(exited, graceMs);
      // The system's own taskkill, by its full path, with no shell: /T ends
      // the processes this one started, /F does not wait to be asked twice.
      if (running()) killed = (await runSystem(taskkill, ["/PID", String(child.pid), "/T", "/F"], 15_000)).code;
      await within(exited, 10_000);
    }
    let after = await processes();
    if (!after) return { ended: false, survivors: [], taskkill: killed, why: `the processes on this computer could not be listed, so it is not known whether those ${name} started have ended` };
    const tree = [...(before ? descendantsOf(before, root) : []), ...descendantsOf(after, root, { endedAt })];
    let survivors = tree.filter((one, index) => tree.findIndex((other) => sameProcess(other, one)) === index && after.some((now) => sameProcess(now, one)));
    if (survivors.length > 0) {
      // Each one still there, as the same process it was: ended by its own id.
      for (const one of survivors) await runSystem(taskkill, ["/PID", String(one.pid), "/T", "/F"], 15_000);
      after = await processes();
      survivors = after ? survivors.filter((one) => after.some((now) => sameProcess(now, one))) : survivors;
    }
    const rootGone = !running();
    return { ended: rootGone && survivors.length === 0, survivors: survivors.map((one) => one.pid), taskkill: killed, why: rootGone ? (survivors.length > 0 ? `programs ${name} started are still running (process ids ${survivors.map((one) => one.pid).join(", ")})` : null) : `${name}'s process ${child.pid} is still running` };
  }

  async function endElsewhere(graceMs) {
    if (running()) {
      try {
        child.stdin.end();
      } catch {
        // Already closed.
      }
      if (graceMs > 0) await within(exited, graceMs);
      if (running()) {
        try {
          child.kill("SIGKILL");
        } catch {
          // It is already gone.
        }
      }
      await within(exited, 10_000);
    }
    return { ended: !running(), survivors: [], taskkill: null, why: running() ? `${name}'s process ${child.pid} is still running` : null };
  }

  // One end at a time. Asked again once it is over, it looks again: for what
  // a process that ended by itself left behind, or for what an end before
  // could not end.
  function end(graceMs = 0) {
    if (!ending) {
      ending = (platform === "win32" ? endWindows(graceMs) : endElsewhere(graceMs))
        .catch((error) => ({ ended: false, survivors: [], taskkill: null, why: `ending ${name}'s process failed: ${error?.message ?? error}` }))
        .finally(() => {
          ending = null;
        });
    }
    return ending;
  }

  return {
    pid: child.pid,
    exited,
    closed,
    startedAt,
    closeInput() {
      try {
        child.stdin.end();
      } catch {
        // Already closed.
      }
    },
    write(text) {
      if (!running() || child.stdin.destroyed || !child.stdin.writable) return false;
      try {
        child.stdin.write(text);
        return true;
      } catch {
        return false;
      }
    },
    stderr: () => errors,
    running,
    end,
    kill: () => end(0),
  };
}

// A program run once to its end (H5): git, and the person's own "get ready"
// line for a copy of their project. Started like the others, from an absolute
// path with no shell, and ended with what it started if it outlives
// `timeoutMs`. Resolves to { code, out, err, timedOut, ended }: what it wrote
// on its output (bounded to `outBytes`), its error stream (bounded, without
// credentials), and whether an end it was given was seen.
export async function runProgram({ name = "A program", command, args, env, cwd, timeoutMs, outBytes = 4_000_000, errBytes = 200_000, platform, systemRoot, processes }) {
  let out = "";
  let more = false;
  const running = startServer({
    name,
    command,
    args,
    env,
    cwd,
    stderrBytes: errBytes,
    onData: (chunk) => {
      if (out.length < outBytes) out += chunk;
      else more = true;
    },
    ...(platform ? { platform } : {}),
    ...(systemRoot ? { systemRoot } : {}),
    ...(processes ? { processes } : {}),
  });
  running.closeInput();
  let timer;
  const late = new Promise((resolve) => {
    timer = setTimeout(() => resolve("late"), timeoutMs);
    timer.unref?.();
  });
  const first = await Promise.race([running.exited, late]);
  clearTimeout(timer);
  if (first === "late") {
    const ended = await running.end(0);
    return { code: null, out, err: running.stderr(), timedOut: true, ended: ended.ended, cut: more };
  }
  await running.closed;
  return { code: first.code ?? null, out, err: running.stderr(), timedOut: false, ended: true, spawnError: first.error ?? null, cut: more };
}

// Starts Conclavier's own setup (upgrade/releases.mjs) and leaves it running:
// it has to go on once this program has ended, and nothing is read from it.
// Resolves to { ok } once it runs, or { ok: false, why }.
export function startSetup({ command, args, env }) {
  checkCommand(command, "The setup");
  return new Promise((resolve) => {
    const child = spawn(command, args, { env, shell: false, detached: true, stdio: "ignore" });
    child.once("error", (error) => resolve({ ok: false, why: error.code ?? "spawn_failed" }));
    child.once("spawn", () => {
      child.unref();
      resolve({ ok: true });
    });
  });
}
