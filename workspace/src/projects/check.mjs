// The project's check, run by this app in a copy (H5).
//
// The check runs code the AIs wrote, so it never runs outside a sandbox: a
// Codex of the app's own is started with the copy's work folder as its
// folder (the only one its sandbox lets a command write, and with network
// off), the person's check line is run there once by `command/exec`, and
// that Codex is ended. Nothing is sent to an AI and no ChatGPT limit is used.
// In a project whose commands may use the internet (H7, D277), the Codex has
// the network on: what runs there still writes in the copy only.
//
// Found on 12 December 2026 with Codex 0.163.0 (runtime/h5/probes):
//   - command/exec runs in the folder Codex was started in; a `cwd` outside
//     it is refused by the sandbox, so each check starts its own Codex.
//   - Node resolves every path from the drive's root, which the sandbox
//     denies; it runs with --preserve-symlinks and --preserve-symlinks-main.
// And on 14 December 2026 with Codex 0.177.4 (runtime/h7/probes/temp-*.txt):
// the sandbox gives its commands a TEMP of its own, outside the copy, that
// they can write. Until then a check was given one inside the copy, which the
// sandbox denied: a listing of the copy failed on it (seen live).

import { isAbsolute, relative, resolve } from "node:path";
import { cmdLine } from "../codex/cmdline.mjs";

const KEEP = 60_000;

// The last part of what a check wrote, which is where a test runner says how it went.
export function tail(text, max = KEEP) {
  const all = String(text ?? "");
  return all.length > max ? `\u{2026}${all.slice(all.length - max)}` : all;
}

// One line of what a check found, read from the usual test runners' totals.
export function summarize(output, exitCode) {
  const text = String(output ?? "");
  const pick = (re) => {
    const all = [...text.matchAll(re)];
    return all.length ? Number(all[all.length - 1][1]) : null;
  };
  const pass = pick(/(?:^|\n)\s*(?:ℹ|#)\s*pass\s+(\d+)/g) ?? pick(/(\d+)\s+(?:tests?\s+)?passed/g) ?? pick(/(\d+)\s+passing/g);
  const fail = pick(/(?:^|\n)\s*(?:ℹ|#)\s*fail\s+(\d+)/g) ?? pick(/(\d+)\s+(?:tests?\s+)?failed/g) ?? pick(/(\d+)\s+failing/g);
  if (pass !== null || fail !== null) return fail ? `${pass ?? 0} passed, ${fail} failed` : `${pass ?? 0} passed`;
  return exitCode === 0 ? "it ended with code 0" : `it ended with code ${exitCode}`;
}

// A folder inside the copy, given as the person wrote it ("workspace", or "" for the top).
export function folderIn(workDir, dir) {
  const place = resolve(workDir, String(dir ?? "").trim() || ".");
  const rel = relative(workDir, place);
  if (rel.startsWith("..") || isAbsolute(rel)) return null;
  return place;
}

// makeRuntime(workDir, { network }) gives a Codex runtime (codex/runtime.mjs) whose folder is workDir.
// `signal` ends a command whose asker is gone, or takes it out of the queue.
export function createChecker({ makeRuntime, timeoutMs = 20 * 60_000, shell = undefined, log = () => {} }) {
  // One at a time, of those with the network and of those without: each
  // starts a Codex of its own on the same folder of the app's.
  const queues = { on: Promise.resolve(), off: Promise.resolve(), looks: Promise.resolve() };
  function run(given) {
    // Of a step that only looks (D352): the copy to read, with a Codex folder of its own.
    const which = given?.looks === true ? "looks" : given?.network === true ? "on" : "off";
    const turn = queues[which].then(() => runOne(given));
    queues[which] = turn.catch(() => {});
    return turn;
  }
  const STOPPED = { state: "not_run", exitCode: null, output: "", summary: "It was stopped: the answer that asked for it had ended." };
  async function runOne({ workDir, command, dir = "", timeoutMs: limit = timeoutMs, network = false, looks = false, signal = null }) {
    if (signal?.aborted) return STOPPED;
    const line = String(command ?? "").trim();
    if (!line) return { state: "not_run", exitCode: null, output: "", summary: "No check is set for this project." };
    const cwd = folderIn(workDir, dir);
    if (!cwd) return { state: "not_run", exitCode: null, output: "", summary: `The folder ${dir} is not inside the project.` };
    let runtime;
    let onAbort = null;
    const aborted = signal ? new Promise((resolve) => signal.addEventListener("abort", (onAbort = () => resolve("aborted")), { once: true })) : null;
    try {
      runtime = makeRuntime(workDir, { network: network === true && !looks, ...(looks ? { looks: true } : {}) });
      const entry = await runtime.ensure();
      const given = cmdLine(line, { shell });
      const asked = entry.rpc.request(
        "command/exec",
        {
          command: given.command,
          cwd,
          env: { NODE_OPTIONS: "--preserve-symlinks --preserve-symlinks-main", ...given.env },
          timeoutMs: limit,
          outputBytesCap: 4_000_000,
        },
        { timeoutMs: limit + 30_000 },
      );
      const answer = await (aborted ? Promise.race([asked, aborted]) : asked);
      if (answer === "aborted") {
        asked.catch(() => {});
        return STOPPED;
      }
      const exitCode = Number.isInteger(answer?.exitCode) ? answer.exitCode : null;
      const output = tail(`${answer?.stdout ?? ""}${answer?.stderr ? `\n${answer.stderr}` : ""}`);
      const timedOut = exitCode === 124 || exitCode === null;
      return {
        state: exitCode === 0 ? "passed" : "failed",
        exitCode,
        output,
        summary: timedOut && exitCode !== 0 ? `it did not finish within ${Math.round(limit / 60_000)} minutes` : summarize(output, exitCode),
      };
    } catch (error) {
      log(`a check could not run: ${error?.message ?? error}`);
      return { state: "not_run", exitCode: null, output: tail(String(error?.message ?? error)), summary: `Codex's sandbox could not run it: ${String(error?.message ?? error).slice(0, 200)}` };
    } finally {
      if (onAbort) signal.removeEventListener("abort", onAbort);
      try {
        await runtime?.stop?.();
      } catch (error) {
        log(`a check's Codex did not stop cleanly: ${error?.message ?? error}`);
      }
    }
  }
  return { run };
}
