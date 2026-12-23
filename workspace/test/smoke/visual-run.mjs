// Starts visual.mjs in a program of its own and keeps everything it says.
//
// Used by visual-drive.mjs (npm run visual) and visual-selfcheck.mjs
// (npm run visual:selfcheck). Each run gets:
//
//   - a throwaway folder for its workspace, under the system's temp folder,
//     removed once the program that used it has ended (while it runs, the
//     browser engine holds files in it);
//   - a folder of its own for what it writes, which did not exist before, so
//     that no run ever writes over the evidence of another;
//   - output.txt in that folder: every line the run printed, and how it ended.

import { spawn } from "node:child_process";
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const electron = createRequire(import.meta.url)("electron");

// Where the runs of the visual check are kept: runtime/o1/visual-runs/ in the
// repository, which is gitignored.
export const RUNS = join(here, "..", "..", "..", "runtime", "o1", "visual-runs");

// A folder for one run, named by the moment it was made. It is created here,
// and creating it fails if it is already there.
export function newRunFolder(label = "") {
  mkdirSync(RUNS, { recursive: true });
  const stamp = new Date().toISOString().replace(/\.\d+Z$/, "Z").replaceAll(":", "-");
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const dir = join(RUNS, `${stamp}-${process.pid}${attempt === 0 ? "" : `-${attempt}`}${label ? `-${label}` : ""}`);
    try {
      mkdirSync(dir);
      return dir;
    } catch (error) {
      if (error.code !== "EEXIST") throw error;
    }
  }
  throw new Error(`no free folder for this run under ${RUNS}`);
}

// Runs the check once, writing into `out`. Resolves with its exit code:
// 0 nothing was found; 1 something was found; 2 it ran out of time; 3 it
// refused to start. `quiet` keeps its output off this terminal; it is in
// output.txt either way.
export async function runVisual({ out, fault = null, quiet = false }) {
  mkdirSync(out, { recursive: true });
  const log = join(out, "output.txt");
  const args = [join(here, "visual.mjs"), `--out=${out}`];
  if (fault) args.push(`--fault=${fault}`);
  const data = mkdtempSync(join(tmpdir(), "hermesona-o1-visual-"));
  args.push(`--data=${data}`);
  writeFileSync(log, `started ${new Date().toISOString()}${fault ? `  with the controlled fault "${fault}"` : ""}\n\n`);
  const code = await new Promise((done) => {
    const child = spawn(electron, args, { stdio: ["ignore", "pipe", "pipe"] });
    const keep = (stream, target) =>
      stream.on("data", (chunk) => {
        appendFileSync(log, chunk);
        if (!quiet) target.write(chunk);
      });
    keep(child.stdout, process.stdout);
    keep(child.stderr, process.stderr);
    child.on("exit", (exit) => done(exit ?? 1));
    child.on("error", (error) => {
      appendFileSync(log, `\nthe program could not be started: ${error?.stack ?? error}\n`);
      if (!quiet) console.error(error);
      done(1);
    });
  });
  appendFileSync(log, `\nended ${new Date().toISOString()}  exit code ${code}\n`);
  try {
    rmSync(data, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  } catch {
    // Left to the system's temp cleaning.
  }
  return code;
}
