// A coding session in the real window, with Codex stood in for.
//
//     npm run smoke:codex
//
// Starts the check (codex-run.mjs) in Electron, and tells it where Node is:
// the stand-in for Codex's app-server (dev/codex-fixture.mjs) runs on Node,
// as a real program over real pipes. Nothing here is Codex, nothing signs in,
// and nothing reaches a network. The pictures the run takes are kept under
// runtime/o2c/smoke-codex/, for a person to look at.

import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const electron = createRequire(import.meta.url)("electron");
const stamp = new Date().toISOString().replace(/[-:]/g, "").replace(/\.\d+Z$/, "Z");
const pictures = resolve(here, "..", "..", "..", "runtime", "o2c", "smoke-codex", stamp);
mkdirSync(pictures, { recursive: true });
const data = mkdtempSync(join(tmpdir(), "hermesona-o2c-smoke-"));

const code = await new Promise((done) => {
  const child = spawn(electron, [join(here, "codex-run.mjs"), `--data=${data}`, `--pictures=${pictures}`, `--node=${process.execPath}`], { stdio: "inherit" });
  child.on("exit", (exit) => done(exit ?? 1));
  child.on("error", (error) => {
    console.error(error);
    done(1);
  });
});
// A run passes only if it got to its end and said so, whatever its exit code:
// Electron ends with 0 when its last window closes, which is not a pass.
// How many checks the run has. A run that ran fewer skipped some.
const CHECKS = 17;
const result = existsSync(join(data, "result.json")) ? JSON.parse(readFileSync(join(data, "result.json"), "utf8")) : null;
const passed = code === 0 && result !== null && result.failures === 0 && result.checks >= CHECKS;
if (result === null) console.error("the check stopped before its end: no result was written");
else if (result.checks < CHECKS) console.error(`only ${result.checks} checks ran`);
try {
  rmSync(data, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
} catch {
  // Left to the system's temp cleaning.
}
console.log(`\n${passed ? "CODEX SESSION SMOKE CHECKS PASSED" : "CODEX SESSION SMOKE CHECKS FAILED"}  local only: a throwaway workspace and a stand-in for Codex's app-server; no Codex, no sign-in, no network`);
console.log(`pictures of this run: ${pictures}`);
process.exit(passed ? 0 : 1);
