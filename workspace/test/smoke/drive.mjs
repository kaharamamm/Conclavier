// Runs the real window three times, each in a program of its own.
//
//     npm run smoke
//
//   1. a new workspace, used through the window;
//   2. the same folder again, in a new program: what stage 1 wrote is there;
//   3. a folder whose workspace file is not a database: refused, left alone.
//
// Each stage is a separate start of Electron, so stage 2 really is a restart:
// nothing is carried over in memory. Everything is kept in a folder under the
// system's temp folder and removed at the end. The workspace of the person
// whose computer this is, in %APPDATA%\Conclavier, is never opened.

import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const electron = createRequire(import.meta.url)("electron");

function stage(number, data) {
  return new Promise((done) => {
    console.log(`\n===== stage ${number} =====`);
    const child = spawn(electron, [join(here, "run.mjs"), `--stage=${number}`, `--data=${data}`], { stdio: "inherit" });
    child.on("exit", (code) => done(code ?? 1));
    child.on("error", (error) => {
      console.error(error);
      done(1);
    });
  });
}

const used = mkdtempSync(join(tmpdir(), "hermesona-o1-smoke-"));
const damaged = mkdtempSync(join(tmpdir(), "hermesona-o1-smoke-damaged-"));
mkdirSync(join(damaged, "workspace"), { recursive: true });
writeFileSync(join(damaged, "workspace", "workspace.db"), Buffer.from("this is somebody's file and not a database\n".repeat(300)));

const results = [];
try {
  results.push(await stage(1, used));
  // Stage 2 means nothing unless stage 1 finished what it set out to write.
  results.push(results[0] === 0 ? await stage(2, used) : "not run");
  results.push(await stage(3, damaged));
} finally {
  for (const dir of [used, damaged]) {
    try {
      rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    } catch {
      // Left to the system's temp cleaning.
    }
  }
}

const passed = results.every((code) => code === 0);
console.log(`\n${passed ? "WORKSPACE SMOKE CHECKS PASSED" : "WORKSPACE SMOKE CHECKS FAILED"}  (stages: ${results.join(", ")})  local only: a throwaway workspace, a stood-in file dialog, no provider, no bridge`);
process.exit(passed ? 0 : 1);
