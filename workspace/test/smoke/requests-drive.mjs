// Requests to an adapter, in the real window, in two programs.
//
//     npm run smoke:requests
//
//   1. a new workspace with the demonstration's simulated adapter: a reply
//      arrives piece by piece, is stopped, fails, breaks off; the page tries
//      what it must not be able to do; the app's own budget runs out. Then
//      the program is ended in the middle of a request, with no goodbye.
//   2. the same folder, in a new program: the request that was running is
//      closed as handed over with an outcome not known, what had arrived is
//      kept, and nothing is sent again.
//
// The adapter is the simulated one of dev/: a program that makes its words
// up. No provider, no sign-in, no network. Everything is kept in a folder
// under the system's temp folder and removed at the end; the pictures the
// run takes are kept in a folder of their own under runtime/o2a/. The
// workspace of the person whose computer this is, in %APPDATA%\Conclavier, is
// never opened.

import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const electron = createRequire(import.meta.url)("electron");

const stamp = new Date().toISOString().replace(/[-:]/g, "").replace(/\.\d+Z$/, "Z");
// A folder of this run's own. Nothing an earlier run left is written over.
const pictures = resolve(here, "..", "..", "..", "runtime", "o2a", "smoke-requests", stamp);
mkdirSync(pictures, { recursive: true });

function stage(number, data) {
  return new Promise((done) => {
    console.log(`\n===== stage ${number} =====`);
    const child = spawn(electron, [join(here, "requests-run.mjs"), `--stage=${number}`, `--data=${data}`, `--pictures=${pictures}`], { stdio: "inherit" });
    child.on("exit", (code) => done(code ?? 1));
    child.on("error", (error) => {
      console.error(error);
      done(1);
    });
  });
}

const used = mkdtempSync(join(tmpdir(), "hermesona-o2a-smoke-"));
const results = [];
try {
  results.push(await stage(1, used));
  // Stage 2 means nothing unless stage 1 got as far as leaving a request open.
  results.push(results[0] === 0 ? await stage(2, used) : "not run");
} finally {
  try {
    rmSync(used, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  } catch {
    // Left to the system's temp cleaning.
  }
}

const passed = results.every((code) => code === 0);
console.log(`\n${passed ? "REQUEST SMOKE CHECKS PASSED" : "REQUEST SMOKE CHECKS FAILED"}  (stages: ${results.join(", ")})  local only: a throwaway workspace and a simulated adapter; no provider, no sign-in, no network`);
console.log(`pictures of this run: ${pictures}`);
process.exit(passed ? 0 : 1);
