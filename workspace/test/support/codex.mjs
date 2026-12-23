// What the tests of the coding-session host share: a workspace with one
// connection to "Codex", where Codex is the stand-in of dev/codex-fixture.mjs,
// started as a real program over real pipes, and a host with a clock and
// timers that the test moves by hand.
//
// The stand-in is not Codex and not an AI. It runs nothing, reaches no
// network and signs in nowhere; it writes down everything it was sent.

import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { createCodingHost } from "../../src/codex/host.mjs";
import { createCodexRuntime } from "../../src/codex/runtime.mjs";
import { resolveCodingLimits } from "../../src/domain/coding.mjs";
import { PACKAGE_DIR } from "./helpers.mjs";
import { fakeTimers, hostFor } from "./scripted-adapter.mjs";

export const FIXTURE = join(PACKAGE_DIR, "dev", "codex-fixture.mjs");

// Credentials in the environment of the program that starts Codex. None may reach it.
export const PARENT_SECRETS = { OPENAI_API_KEY: "sk-parent-SECRET-aaaaaaaaaaaaaaaa", CODEX_API_KEY: "sk-parent-SECRET-bbbbbbbbbbbbbbbb", CODEX_ACCESS_TOKEN: "parent-SECRET-access-token-cccccccc" };

// Waits on the stand-in, which runs in real time. Not for a limit: those move by hand.
// On a computer that is busy with other work, TEST_PATIENCE=6 waits six times
// as long before giving up; what is waited for stays the same.
const PATIENCE = Math.min(20, Math.max(1, Number(process.env.TEST_PATIENCE) || 1));
export async function eventually(condition, timeoutMs = 10_000, label = "it did not happen in time") {
  const deadline = Date.now() + timeoutMs * PATIENCE;
  while (!(await condition())) {
    if (Date.now() > deadline) throw new Error(label);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

export function codexSetup(workspace, { account = "chatgpt", simulated = false, limits = {}, command = process.execPath, build = null, drift = null, processes = undefined, userSkills = join(workspace.dir, "no-agents-skills"), instance = undefined, db: existing = null, reportFile = join(workspace.dir, "fixture-report.jsonl") } = {}) {
  const logs = [];
  const log = (line) => logs.push(String(line));
  const codexHome = join(workspace.dir, "codex-home");
  const commandTemp = join(workspace.dir, "codex-command-temp");
  const root = join(workspace.dir, "coding");
  const resolved = resolveCodingLimits(limits);
  const runtime = createCodexRuntime({
    command,
    prefixArgs: [FIXTURE, `--report=${reportFile}`, `--account=${account}`, "--words-ms=2", ...(drift ? [`--drift=${drift}`] : [])],
    codexHome,
    commandTemp,
    build,
    userSkills,
    processes,
    simulated,
    limits: resolved,
    sourceEnv: { ...process.env, ...PARENT_SECRETS },
    log,
  });
  const clock = { at: Date.parse("2026-11-17T09:00:00.000Z") };
  const timers = fakeTimers();
  const { db, service } = existing ?? workspace.open({ adapters: [runtime], requestLimits: { flushMs: 0, checkpointMs: 0 } });
  const { host: requests } = hostFor(service);
  const connectionId = service.view().connections.find((entry) => entry.provider === "Codex")?.id ?? service.saveConnection({ label: "Codex", provider: "Codex", route: "subscription" }).id;
  const coding = createCodingHost({
    book: service.coding.book,
    runtime,
    readyOf: service.coding.readyOf,
    recordAccount: service.coding.recordAccount,
    root,
    forbidden: [join(PACKAGE_DIR, ".."), PACKAGE_DIR, join(workspace.dir, "workspace"), codexHome, commandTemp],
    limits: resolved,
    timers,
    now: () => clock.at,
    log,
    ...(instance ? { instance } : {}),
  });
  const events = [];
  coding.subscribe((event) => events.push(event));

  const report = () => (existsSync(reportFile) ? readFileSync(reportFile, "utf8").trim().split("\n").filter(Boolean).map((line) => JSON.parse(line)) : []);
  const received = (method) => report().filter((entry) => entry.in?.method === method).map((entry) => entry.in);
  const answers = () => report().filter((entry) => entry.answered).map((entry) => entry.answered);
  const violations = () => report().filter((entry) => entry.violation);
  const connection = () => service.view().connections.find((entry) => entry.id === connectionId);
  const turns = (sessionId) => db.all("SELECT * FROM coding_turns WHERE session_id = ? ORDER BY seq", sessionId).map((row) => ({ ...row }));
  const approvals = (sessionId) => db.all("SELECT * FROM coding_approvals WHERE session_id = ? ORDER BY created_at, rowid", sessionId).map((row) => ({ ...row, subject: JSON.parse(row.subject_json) }));

  // Checked, ready, and a session open on it.
  async function ready() {
    const checked = await requests.checkConnection({ id: connectionId });
    assert.equal(checked.ok, true, checked.message);
    const started = await coding.startSession({ connectionId });
    assert.equal(started.ok, true, started.message);
    return started;
  }
  // A turn, and its end.
  async function turn(sessionId, text) {
    const sent = coding.sendTurn({ sessionId, text });
    assert.equal(sent.ok, true, sent.message);
    return sent.turnId;
  }
  const row = (turnId) => ({ ...db.get("SELECT * FROM coding_turns WHERE id = ?", turnId) });
  const ended = (turnId, label) => eventually(() => db.get("SELECT ended_at FROM coding_turns WHERE id = ?", turnId).ended_at !== null, 10_000, label ?? `the turn ${turnId} did not end`);
  const pendingOf = (sessionId) => db.all("SELECT * FROM coding_approvals WHERE session_id = ? AND status = 'pending'", sessionId);
  // Waits until a question is on record and told, then lets a second pass on the clock.
  async function asked(sessionId, count = 1) {
    await eventually(() => pendingOf(sessionId).length >= count, 10_000, "no question came");
    clock.at += resolved.approvalVisibleMs;
    return pendingOf(sessionId);
  }
  async function stop() {
    await coding.shutdown();
    return runtime.kill();
  }

  // Everything that must be found nowhere: credentials of the parent's
  // environment, and what the stand-in planted as credentials.
  const SECRETS = [...Object.values(PARENT_SECRETS), "sk-fixture-SECRET-0123456789abcdef", "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJmaXh0dXJlIn0.c2lnbmF0dXJlLWZpeHR1cmU", "fixture-person@example.invalid"];
  function assertNothingLeaked(extra = []) {
    const tables = db.all("SELECT name FROM sqlite_master WHERE type = 'table'").map((table) => table.name);
    const places = { "the workspace file": tables.map((name) => JSON.stringify(db.all(`SELECT * FROM "${name}"`))).join("\n"), "the log": logs.join("\n"), "the events": JSON.stringify(events), "the picture": JSON.stringify(service.view()), "the coding state": JSON.stringify(coding.state()), "what Codex wrote on its error stream": runtime.stderr(), ...Object.fromEntries(extra) };
    for (const [where, text] of Object.entries(places)) for (const secret of SECRETS) assert.equal(text.includes(secret), false, `${secret.slice(0, 16)}\u{2026} is in ${where}`);
  }

  return { runtime, coding, requests, service, db, clock, timers, logs, events, connectionId, report, received, answers, violations, connection, turns, approvals, ready, turn, row, ended, asked, pendingOf, stop, assertNothingLeaked, root, codexHome, commandTemp, limits: resolved };
}

// A workspace for a test of the coding host, and everything the test started
// ended before its folder is removed, whether the test passed or not: a
// running program holds its folder on Windows, and would hide the test's own
// failure behind a failure to clean up.
export async function withCodexWorkspace(label, body) {
  const { tempWorkspace } = await import("./helpers.mjs");
  const workspace = tempWorkspace(label);
  const made = [];
  const setup = (ws, options = {}) => {
    const t = codexSetup(ws, options);
    made.push(t);
    return t;
  };
  try {
    return await body(workspace, setup);
  } finally {
    for (const t of made) {
      await Promise.resolve()
        .then(() => t.coding.shutdown())
        .catch(() => {
          // Already shut, or its file closed.
        });
      await t.runtime.kill().catch(() => {});
      for (const entry of t.report()) {
        if (!entry.grandchild) continue;
        try {
          process.kill(entry.grandchild);
        } catch {
          // Gone already, as it should be.
        }
      }
    }
    workspace.remove();
  }
}
