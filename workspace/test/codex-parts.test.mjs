// The parts of the Codex session host, each by itself: the protocol's lines,
// the environment and command line Codex is started with, what is taken out
// of what it writes, the folder of a session, and how each kind of question
// it asks is read.
//
// No Codex runs here, and nothing is started but folders and links in the
// system's temp folder.

import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { fingerprintOf, readApproval } from "../src/codex/approvals.mjs";
import { checkCommand, descendantsOf, redact, serverArguments, serverEnvironment } from "../src/codex/process.mjs";
import { REVIEWED_BUILDS, nativeCodexPath, reviewedBuild, sha256Of, verifyProgram } from "../src/codex/program.mjs";
import { createRpc, lineReader, readMessage } from "../src/codex/rpc.mjs";
import { FEATURES_OFF, PROFILE, checkEffectiveConfig, checkReadiness, checkThreadAnswer, codexSettings, versionOf } from "../src/codex/settings.mjs";
import { checkSessionFolder, createSessionFolder, insideWorkspace, readPath } from "../src/codex/workspace.mjs";
import { CODING_LIMITS, describeTurn, resolveCodingLimits, turnCanMove } from "../src/domain/coding.mjs";
import { fakeTimers, ticks } from "./support/scripted-adapter.mjs";

function scratch(label) {
  const dir = mkdtempSync(join(tmpdir(), `hermesona-o2c-${label}-`));
  return { dir, remove: () => rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }) };
}

test("a line is bounded, and one that is not one of the protocol's three kinds is not used", () => {
  const lines = [];
  const faults = [];
  const reader = lineReader({ maxBytes: 64, onLine: (line) => lines.push(line), onFault: (why) => faults.push(why) });
  reader.push('{"id":1,');
  reader.push('"result":{}}\r\n\n{"method":"a"}\n');
  assert.deepEqual(lines, ['{"id":1,"result":{}}', '{"method":"a"}']);
  reader.push(`${"x".repeat(100)}\n{"method":"b"}\n`);
  assert.deepEqual([faults, lines.length], [["line_too_long"], 2], "after a fault nothing more is read");
  const unended = [];
  lineReader({ maxBytes: 16, onLine: () => {}, onFault: (why) => unended.push(why) }).push("y".repeat(40));
  assert.deepEqual(unended, ["line_too_long"], "a line that never ends is bounded too");

  assert.deepEqual(readMessage('{"id":3,"result":{"ok":1}}'), { kind: "result", id: 3, result: { ok: 1 } });
  assert.deepEqual(readMessage('{"id":"s1","method":"item/commandExecution/requestApproval","params":{"x":1}}'), { kind: "request", id: "s1", method: "item/commandExecution/requestApproval", params: { x: 1 } });
  assert.deepEqual(readMessage('{"method":"turn/started"}'), { kind: "notification", method: "turn/started", params: {} });
  assert.equal(readMessage('{"id":4,"error":{"code":-1,"message":"no"}}').error.message, "no");
  for (const junk of ["not json", "[]", "null", '{"id":{},"result":1}', '{"method":"x y"}', '{"method":"x","params":3}', '{"id":1}', '{"id":1.5,"result":1}', '{"neither":1}']) assert.equal(readMessage(junk), null, junk);
});

test("a request waits a bounded time, a server's question is answered once, and a repeated question is refused", async () => {
  const timers = fakeTimers();
  const written = [];
  const asked = [];
  const rpc = createRpc({ write: (text) => written.push(JSON.parse(text)), timers, onRequest: (message) => asked.push(message) });
  const answered = rpc.request("thread/start", { cwd: "x" }, { timeoutMs: 1_000 });
  assert.deepEqual(written[0], { method: "thread/start", id: 1, params: { cwd: "x" } });
  rpc.line('{"id":1,"result":{"thread":{"id":"t"}}}');
  assert.deepEqual(await answered, { thread: { id: "t" } });
  const refused = rpc.request("turn/start", {}, { timeoutMs: 1_000 });
  rpc.line('{"id":2,"error":{"code":-32600,"message":"no such thread"}}');
  await assert.rejects(refused, (error) => error.kind === "server" && error.message === "no such thread");
  const late = assert.rejects(rpc.request("account/read", {}, { timeoutMs: 1_000 }), (error) => error.kind === "timeout");
  await timers.advance(1_001);
  await late;
  rpc.line('{"id":3,"result":{}}');
  assert.equal(rpc.ignored(), 1, "an answer after the wait is over is not used");

  rpc.line('{"id":"q1","method":"item/fileChange/requestApproval","params":{}}');
  rpc.line('{"id":"q1","method":"item/fileChange/requestApproval","params":{}}');
  assert.equal(asked.length, 1, "the same question twice, while the first is open, is one question");
  assert.deepEqual(written.at(-1), { id: "q1", error: { code: -32600, message: "Conclavier refused this request: its id is already waiting for an answer." } });
  assert.equal(rpc.answer("q1", { result: { decision: "decline" } }), true);
  assert.equal(rpc.answer("q1", { result: { decision: "accept" } }), false, "a second answer is not written");
  assert.deepEqual(written.filter((message) => message.id === "q1" && message.result), [{ id: "q1", result: { decision: "decline" } }]);
  rpc.line('{"id":"q2","method":"x","params":{}}');
  rpc.forget("q2");
  assert.equal(rpc.answer("q2", { result: {} }), false, "a question Codex withdrew is not answered");
  const waiting = rpc.request("turn/interrupt", {}, { timeoutMs: 1_000 });
  rpc.close("the process ended");
  await assert.rejects(waiting, (error) => error.kind === "closed");
  await assert.rejects(rpc.request("x", {}, { timeoutMs: 1 }), (error) => error.kind === "closed");
  await ticks();
});

test("Codex is started with no shell, an environment of its own without any credential, and no setting on its command line", () => {
  const source = { PATH: "C:\\bin", Path: "C:\\other", SystemRoot: "C:\\Windows", USERPROFILE: "C:\\Users\\p", TEMP: "C:\\t", OPENAI_API_KEY: "sk-1", CODEX_API_KEY: "sk-2", CODEX_ACCESS_TOKEN: "at", OPENAI_BASE_URL: "https://elsewhere", GITHUB_TOKEN: "ghp", CONCLAVIER_RUNTIME_KEY: "k", NODE_OPTIONS: "--require x", ELECTRON_RUN_AS_NODE: "1", RANDOM: "1", HOME_AUTH: "x" };
  const env = serverEnvironment(source, { codexHome: "C:\\codex-home" });
  assert.deepEqual(Object.keys(env).sort(), ["CODEX_HOME", "PATH", "Path", "SystemRoot", "TEMP", "USERPROFILE"]);
  assert.equal(env.CODEX_HOME, "C:\\codex-home");
  assert.equal(/sk-|ghp|elsewhere|--require/.test(JSON.stringify(env)), false);
  assert.throws(() => serverEnvironment(source, { codexHome: "relative" }), /absolute path/);

  // Every setting is in the file the app writes, so that one source is compared with what Codex reports.
  assert.deepEqual(serverArguments({ prefix: ["fixture.mjs"] }), ["fixture.mjs", "app-server", "--listen", "stdio://"]);

  assert.equal(checkCommand("C:\\Program Files\\nodejs\\node.exe"), "C:\\Program Files\\nodejs\\node.exe");
  for (const bad of ["codex", "C:\\Users\\p\\AppData\\Roaming\\npm\\codex.cmd", "C:\\x\\codex.ps1", "C:\\x\\run.bat", "./codex.exe", null]) assert.throws(() => checkCommand(bad), /absolute path|not through a script/, String(bad));
});

test("Codex's settings name MXC, the folder-only profile with network off, a TEMP of the commands' own, and every outside capability off", () => {
  const codexHome = "C:\\data\\codex-home";
  const commandTemp = "C:\\data\\codex-command-temp";
  const settings = codexSettings({ codexHome, commandTemp });
  const lines = settings.text.split("\n");
  for (const wanted of [
    'forced_login_method = "chatgpt"',
    'approval_policy = "on-request"',
    'approvals_reviewer = "user"',
    `default_permissions = "${PROFILE}"`,
    'web_search = "disabled"',
    "[windows]",
    'sandbox = "mxc"',
    `set = { TEMP = ${JSON.stringify(commandTemp)}, TMP = ${JSON.stringify(commandTemp)} }`,
    `[permissions.${PROFILE}]`,
    'extends = ":workspace"',
    '":root" = "deny"',
    '":minimal" = "read"',
    '":tmpdir" = "deny"',
    '":slash_tmp" = "deny"',
    '"~/.codex" = "deny"',
    `${JSON.stringify(codexHome)} = "deny"`,
    `[permissions.${PROFILE}.network]`,
    "[skills.bundled]",
  ]) {
    assert.ok(lines.includes(wanted), wanted);
  }
  for (const name of ["apps", "plugins", "hooks", "multi_agent", "tool_suggest", "skill_mcp_dependency_install", "computer_use", "browser_use", "memories", "daemon_auto_start"]) assert.ok(FEATURES_OFF.includes(name) && lines.includes(`${name} = false`), name);
  // Nothing that would override the profile, widen it, or bring in an API key.
  assert.doesNotMatch(settings.text, /sandbox_mode|danger|auto_review|never|untrusted|api_key|= "write"|enabled = true/);
  // A name with an apostrophe or a quote is written as itself; a control character, a relative path,
  // or the commands' TEMP inside Codex's own folder is refused.
  const odd = codexSettings({ codexHome: "C:\\Users\\O'Brien \"x\"\\codex-home", commandTemp });
  assert.ok(odd.text.split("\n").includes('"C:\\\\Users\\\\O\'Brien \\"x\\"\\\\codex-home" = "deny"'), "escaped as a TOML basic string");
  assert.throws(() => codexSettings({ codexHome: "C:\\a\nb\\codex-home", commandTemp }), /cannot be written/);
  assert.throws(() => codexSettings({ codexHome: "relative", commandTemp }), /absolute path/);
  assert.throws(() => codexSettings({ codexHome, commandTemp: join(codexHome, "tmp") }), /apart from Codex's own folder/);
});

test("what Codex reports of its settings and of a thread is compared with what was written, and anything else is named", () => {
  const settings = codexSettings({ codexHome: "C:\\data\\codex-home", commandTemp: "C:\\data\\codex-command-temp" });
  const good = {
    sandbox_mode: null,
    model_provider: null,
    approval_policy: "on-request",
    forced_login_method: "chatgpt",
    web_search: "disabled",
    default_permissions: PROFILE,
    windows: { sandbox: "mxc" },
    shell_environment_policy: { inherit: "core", set: { TEMP: settings.commandTemp, TMP: settings.commandTemp } },
    permissions: { [PROFILE]: { description: "x", extends: ":workspace", filesystem: { ...settings.filesystem, glob_scan_max_depth: null }, network: { enabled: false } } },
    features: Object.fromEntries(FEATURES_OFF.map((name) => [name, false])),
    skills: { bundled: { enabled: false }, include_instructions: false },
    mcp_servers: {},
  };
  assert.deepEqual(checkEffectiveConfig({ config: good, origins: {} }, settings), []);
  const variants = [
    [{ sandbox_mode: "read-only" }, /sandbox_mode is "read-only"; it must not be set/],
    [{ windows: { sandbox: "elevated" } }, /windows\.sandbox is "elevated", not "mxc"/],
    [{ default_permissions: ":workspace" }, /default_permissions/],
    [{ model_provider: "ollama" }, /model_provider is "ollama"/],
    [{ shell_environment_policy: { inherit: "core", set: {} } }, /set\.TEMP is null/],
    [{ features: { ...good.features, apps: true } }, /features\.apps is true, not false/],
    [{ mcp_servers: { docs: {} } }, /MCP servers are configured: docs/],
    [{ skills: {} }, /skills\.bundled\.enabled/],
    [{ permissions: { [PROFILE]: { ...good.permissions[PROFILE], filesystem: { ...settings.filesystem, "C:\\Users": "read" } } } }, /an entry this app did not write: "C:\\Users"/],
    [{ permissions: { [PROFILE]: { ...good.permissions[PROFILE], network: { enabled: true } } } }, /network\.enabled is true/],
    [{ permissions: {} }, /not in Codex's configuration/],
  ];
  for (const [change, why] of variants) assert.match(checkEffectiveConfig({ config: { ...good, ...change } }, settings).join("; "), why, JSON.stringify(change));
  assert.deepEqual(checkEffectiveConfig({}, settings), ["Codex did not report its configuration."]);
  assert.deepEqual(checkReadiness({ status: "ready" }), []);
  assert.match(checkReadiness({ status: "notConfigured" })[0], /notConfigured/);

  const workspace = "C:\\data\\coding-sessions\\cse_AAAAAAAAAAAA\\work";
  const thread = { modelProvider: "openai", approvalPolicy: "on-request", approvalsReviewer: "user", cwd: workspace, sandbox: { type: "workspaceWrite", writableRoots: [], networkAccess: false, excludeTmpdirEnvVar: true, excludeSlashTmp: true }, instructionSources: [] };
  assert.deepEqual(checkThreadAnswer(thread, { workspace }), []);
  assert.deepEqual(checkThreadAnswer({ ...thread, cwd: `\\\\?\\${workspace.toUpperCase()}`, instructionSources: [join(workspace, "AGENTS.md")] }, { workspace }), [], "a verbatim path, another case, and instructions inside the folder are the same");
  for (const [change, why] of [
    [{ modelProvider: "ollama" }, /model provider is "ollama"/],
    [{ approvalPolicy: "never" }, /approval policy is "never"/],
    [{ approvalsReviewer: "auto_review" }, /approvals go to "auto_review"/],
    [{ cwd: "C:\\elsewhere" }, /not in the session's folder/],
    [{ sandbox: { type: "readOnly", networkAccess: false } }, /not the folder alone/],
    [{ sandbox: { type: "dangerFullAccess" } }, /dangerFullAccess/],
    [{ sandbox: { ...thread.sandbox, networkAccess: true } }, /allows the network/],
    [{ sandbox: { ...thread.sandbox, excludeTmpdirEnvVar: false } }, /temporary folder/],
    [{ sandbox: { ...thread.sandbox, writableRoots: ["C:\\Users\\p"] } }, /can write to "C:\\\\Users\\\\p"/],
    [{ instructionSources: ["C:\\data\\codex-home\\AGENTS.md"] }, /loaded instructions from/],
    [{ instructionSources: undefined }, /did not say which instruction files/],
  ]) {
    assert.match(checkThreadAnswer({ ...thread, ...change }, { workspace }).join("; "), why, JSON.stringify(change));
  }
  assert.deepEqual([versionOf("codex_cli_rs/0.163.0 (Windows 10.0.26300; x86_64) unknown (hermesona; 0.1.0)"), versionOf("codex_fixture/0.162.0 (stand-in)"), versionOf("no version here")], ["0.163.0", "0.162.0", null]);
});

test("the program started is the reviewed build, by its bytes, at its own path, and the tree of what it started is found by parents and times", async () => {
  const space = scratch("program");
  try {
    assert.equal(nativeCodexPath({ appData: "C:\\Users\\p\\AppData\\Roaming" }), "C:\\Users\\p\\AppData\\Roaming\\npm\\node_modules\\@openai\\codex\\node_modules\\@openai\\codex-win32-x64\\vendor\\x86_64-pc-windows-msvc\\bin\\codex.exe");
    assert.equal(nativeCodexPath({ appData: "" }), null);
    assert.deepEqual(reviewedBuild({ platform: "win32", arch: "x64" }), REVIEWED_BUILDS[0]);
    assert.equal(reviewedBuild({ platform: "linux", arch: "x64" }), null);
    const program = join(space.dir, "program.exe");
    writeFileSync(program, "not really a program");
    const build = { version: "0.163.0", sha256: await sha256Of(program) };
    assert.deepEqual(await verifyProgram(program, build), { version: "0.163.0", sha256: build.sha256 });
    await assert.rejects(verifyProgram(program, { ...build, sha256: "0".repeat(64) }), /^Error: The Codex on this computer is not version 0\.163\.0/);
    await assert.rejects(verifyProgram(join(space.dir, "absent.exe"), build), /^Error: Codex was not found on this computer/);
    await assert.rejects(verifyProgram(program, null), /No build of Codex has been reviewed/);
    mkdirSync(join(space.dir, "real"));
    writeFileSync(join(space.dir, "real", "program.exe"), "not really a program");
    symlinkSync(join(space.dir, "real"), join(space.dir, "linked"), "junction");
    await assert.rejects(verifyProgram(join(space.dir, "linked", "program.exe"), build), /leads somewhere else/);
  } finally {
    space.remove();
  }

  // The root 100 made 200 and 300; 200 made 400; 500 is not of the tree; 600 names 100 as its parent
  // but was made before it, so its parent was an earlier program with that id.
  const t = 1_000_000;
  const list = [
    { pid: 100, ppid: 1, created: t },
    { pid: 200, ppid: 100, created: t + 10 },
    { pid: 300, ppid: 100, created: t + 20 },
    { pid: 400, ppid: 200, created: t + 30 },
    { pid: 500, ppid: 2, created: t + 40 },
    { pid: 600, ppid: 100, created: t - 60_000 },
  ];
  assert.deepEqual(descendantsOf(list, { pid: 100, created: t }).map((one) => one.pid).sort(), [200, 300, 400]);
  // The root has ended and left 200 (and 400) running. Its id 100 now belongs to a later program, which made 900.
  const after = [
    { pid: 100, ppid: 5, created: t + 90_000 },
    { pid: 200, ppid: 100, created: t + 10 },
    { pid: 400, ppid: 200, created: t + 30 },
    { pid: 900, ppid: 100, created: t + 95_000 },
  ];
  assert.deepEqual(descendantsOf(after, { pid: 100, created: t }).map((one) => one.pid).sort(), [200, 400], "what the root left is found; what a later program with its id made is not");
  assert.deepEqual(descendantsOf([...list, { pid: 800, ppid: 100, created: t + 120_000 }], { pid: 100, created: t }, { endedAt: t + 50 }).map((one) => one.pid).sort(), [200, 300, 400], "nothing made after the root ended is its child");
});

test("what looks like a credential is taken out of what is kept or shown", () => {
  const jwt = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJmaXh0dXJlIn0.c2lnbmF0dXJlLWZpeHR1cmU";
  const text = `Authorization: Bearer abcdefghij123456 key sk-proj-ABCDEFGHIJKLMNOP token ${jwt} access_token="zzzzzzzzzz" refresh_token: yyyyyyyyyyyy password=hunter2hunter2`;
  const clean = redact(text);
  for (const secret of ["abcdefghij123456", "sk-proj-ABCDEFGHIJKLMNOP", jwt, "zzzzzzzzzz", "yyyyyyyyyyyy", "hunter2hunter2"]) assert.equal(clean.includes(secret), false, secret);
  assert.match(clean, /Authorization: Bearer \[secret\]/);
  assert.equal(redact("ls -la && echo done"), "ls -la && echo done", "ordinary text is left as it is");
});

test("a session's folder is made empty, outside every repository and this app's own files, and a path inside it is what it really is on disk", () => {
  const space = scratch("folder");
  try {
    const root = join(space.dir, "coding");
    const made = createSessionFolder({ root, sessionId: "cse_AAAAAAAAAAAA" });
    assert.equal(dirname(made.workspace).endsWith("cse_AAAAAAAAAAAA"), true);
    assert.deepEqual(checkSessionFolder({ root, sessionId: "cse_AAAAAAAAAAAA", workspace: made.workspace }), { ok: true, workspace: made.workspace });
    assert.throws(() => createSessionFolder({ root, sessionId: "cse_AAAAAAAAAAAA" }), /EEXIST/, "a folder that exists is never taken");
    assert.throws(() => createSessionFolder({ root, sessionId: "not-an-id" }), /not the id/);

    // Inside a repository, inside or around a forbidden place, the root of a drive: refused.
    mkdirSync(join(space.dir, "repo", ".git"), { recursive: true });
    assert.throws(() => createSessionFolder({ root: join(space.dir, "repo", "deep", "coding"), sessionId: "cse_BBBBBBBBBBBB" }), /inside a git repository/);
    assert.throws(() => createSessionFolder({ root: join(space.dir, "app", "coding"), sessionId: "cse_CCCCCCCCCCCC", forbidden: [join(space.dir, "app")] }), /never given a folder inside, or around/);
    assert.throws(() => createSessionFolder({ root: space.dir, sessionId: "cse_DDDDDDDDDDDD", forbidden: [join(space.dir, "app", "codex-home")] }), /inside, or around/);
    assert.throws(() => createSessionFolder({ root: "C:\\", sessionId: "cse_EEEEEEEEEEEE" }), /root of a drive|inside a git repository|EPERM|EACCES|EEXIST/);
    assert.throws(() => createSessionFolder({ root: "relative\\path", sessionId: "cse_FFFFFFFFFFFF" }), /absolute path/);

    const ws = made.workspace;
    assert.equal(insideWorkspace(ws, "notes.txt").ok, true);
    assert.equal(insideWorkspace(ws, join(ws, "sub", "deep", "x.txt")).ok, true, "a file that does not exist yet, inside");
    assert.equal(insideWorkspace(ws, ws).ok, true);
    for (const [path, why] of [
      ["../outside.txt", /outside the session/],
      [join(dirname(ws), "hermesona-coding-session.json"), /outside the session/],
      ["sub/../../escape.txt", /outside the session/],
      [join(space.dir, "elsewhere"), /outside the session/],
      ["\\\\server\\share\\x", /network share/],
      ["\\\\?\\C:\\x", /device path/],
      ["notes.txt:hidden", /colon/],
      ["C:relative", /drive-relative/],
      ["", /not a path/],
    ]) {
      const read = insideWorkspace(ws, path);
      assert.equal(read.ok, false, path);
      assert.match(read.why, why, path);
    }
    assert.equal(readPath("a\0b", ws).ok, false);

    // A link inside that leads outside is outside, whatever its name says.
    const outside = join(space.dir, "outside-target");
    mkdirSync(outside);
    writeFileSync(join(outside, "secret.txt"), "not yours");
    symlinkSync(outside, join(ws, "innocent"), "junction");
    assert.match(insideWorkspace(ws, "innocent/secret.txt").why, /outside the session/);
    assert.match(insideWorkspace(ws, "innocent/new.txt").why, /outside the session/);
    // And a session's folder that was swapped for a link is not taken up again.
    const second = createSessionFolder({ root, sessionId: "cse_GGGGGGGGGGGG" });
    rmSync(second.workspace, { recursive: true });
    symlinkSync(outside, second.workspace, "junction");
    assert.equal(checkSessionFolder({ root, sessionId: "cse_GGGGGGGGGGGG", workspace: second.workspace }).ok, false);
    assert.equal(checkSessionFolder({ root, sessionId: "cse_AAAAAAAAAAAA", workspace: second.workspace }).ok, false, "nor another session's folder");
  } finally {
    space.remove();
  }
});

test("each kind of question is read into what is shown and what a yes is for; only a change inside the folder can be put to the person, and a command never", () => {
  const space = scratch("approvals");
  try {
    const { workspace } = createSessionFolder({ root: join(space.dir, "coding"), sessionId: "cse_HHHHHHHHHHHH" });
    const turn = { threadId: "thr_1", codexTurnId: "turn_1" };
    const items = new Map();
    const read = (method, params) => readApproval({ id: "s1", method, params: { threadId: "thr_1", turnId: "turn_1", itemId: "i1", startedAtMs: 1, ...params } }, { turn, items, workspace, limits: CODING_LIMITS });

    // A command inside the folder, shown whole: Codex asks only to run it with more than its
    // sandbox allows, so it is refused, and what was asked is kept to be shown.
    const command = read("item/commandExecution/requestApproval", { command: "npm test", cwd: workspace, reason: "to run the tests" });
    assert.deepEqual([command.kind, command.approvable, command.subject.command, command.subject.cwd], ["command", false, "npm test", workspace]);
    assert.match(command.refusal, /more than Codex’s sandbox allows\. This version runs commands only inside the sandbox/u);
    assert.deepEqual(command.answers, { refuse: { result: { decision: "decline" } } });
    // The fingerprint is of exactly this question: another command, folder, item or turn is another fingerprint.
    assert.equal(command.fingerprint, read("item/commandExecution/requestApproval", { command: "npm test", cwd: workspace, reason: "to run the tests" }).fingerprint);
    for (const other of [{ command: "npm test -- --all" }, { cwd: join(workspace, "sub") }, { itemId: "i2" }, { approvalId: "a2" }]) {
      assert.notEqual(read("item/commandExecution/requestApproval", { command: "npm test", cwd: workspace, reason: "to run the tests", ...other }).fingerprint, command.fingerprint, JSON.stringify(other));
    }
    assert.equal(fingerprintOf({ a: 1 }).length, 64);

    const refusals = [
      [read("item/commandExecution/requestApproval", { command: "cat x", cwd: dirname(workspace) }), "command", /outside the session/],
      [read("item/commandExecution/requestApproval", { command: "y", cwd: workspace, kind: "writeStdin" }), "command", /type into a program/],
      [read("item/commandExecution/requestApproval", { command: "x", cwd: workspace, additionalPermissions: { network: true } }), "command", /more access/],
      [read("item/commandExecution/requestApproval", { cwd: workspace }), "command", /which command/],
      [read("item/commandExecution/requestApproval", { command: "ls" }), "command", /which folder/],
      [read("item/commandExecution/requestApproval", { command: "x".repeat(CODING_LIMITS.itemTextChars + 1), cwd: workspace }), "command", /too long/],
      [read("item/commandExecution/requestApproval", { command: "curl x", cwd: workspace, networkApprovalContext: { host: "example.com", protocol: "https" } }), "network", /no network access/],
      [readApproval({ id: "s", method: "item/commandExecution/requestApproval", params: { threadId: "thr_1", turnId: "turn_other", itemId: "i", command: "ls", cwd: workspace } }, { turn, items, workspace, limits: CODING_LIMITS }), "command", /not a question of the turn that is running/],
      [read("item/fileChange/requestApproval", {}), "file_change", /were not shown/],
      [read("item/permissions/requestApproval", { cwd: workspace, permissions: { fileSystem: { write: ["C:\\"] } } }), "permissions", /no further/],
      [read("item/tool/requestUserInput", { questions: [] }), "user_input", /does not answer a tool/],
      [read("mcpServer/elicitation/request", { serverName: "s", mode: "url", url: "https://x" }), "elicitation", /MCP server/],
      [read("account/chatgptAuthTokens/refresh", {}), "other", /does not answer/],
      [read("attestation/generate", {}), "other", /does not answer/],
      [read("applyPatchApproval", {}), "other", /does not answer/],
    ];
    for (const [result, kind, why] of refusals) {
      assert.deepEqual([result.kind, result.approvable], [kind, false], result.method);
      assert.match(result.refusal, why, result.method);
      assert.equal(result.answers.accept, undefined, "there is no yes to give");
    }
    assert.deepEqual(refusals[6][0].subject.host, "example.com", "the network destination is shown");
    assert.deepEqual(refusals[11][0].answers.refuse, { result: { action: "decline", content: null } });
    assert.equal(refusals[9][0].answers.refuse.error.code, -32601, "a permission request is answered with an error, which Codex takes as nothing granted");

    // A change: shown whole, inside the folder, or not offered.
    items.set("i1", { type: "fileChange", changes: [{ path: join(workspace, "a.txt"), kind: { type: "add" }, diff: "+a" }, { path: "b.txt", kind: { type: "update", move_path: join(workspace, "c.txt") }, diff: "-b\n+c" }] });
    const change = read("item/fileChange/requestApproval", {});
    assert.deepEqual([change.kind, change.approvable, change.subject.changes.map((one) => [one.kind, one.path, one.movePath, one.diff])], ["file_change", true, [["add", join(workspace, "a.txt"), null, "+a"], ["update", join(workspace, "b.txt"), join(workspace, "c.txt"), "-b\n+c"]]]);
    assert.deepEqual(change.answers, { accept: { result: { decision: "accept" } }, decline: { result: { decision: "decline" } }, refuse: { result: { decision: "decline" } } });
    assert.equal(JSON.stringify(change.answers).includes("acceptForSession"), false, "no yes is ever for more than this one question");
    for (const [changes, why] of [
      [[{ path: "../x.txt", kind: { type: "add" }, diff: "+x" }], /outside the session/],
      [[{ path: "a.txt", kind: { type: "update", move_path: "../../moved.txt" } , diff: "x" }], /moves a file outside/],
      [[{ path: "a.txt", kind: { type: "add" }, diff: "x".repeat(CODING_LIMITS.diffChars + 1) }], /too large/],
      [[{ path: "a.txt", kind: { type: "chmod" }, diff: "x" }], /kind this version does not know/],
      [[{ path: "a.txt", kind: { type: "add" } }], /too large to be shown whole/],
      [Array.from({ length: 51 }, (_, index) => ({ path: `f${index}.txt`, kind: { type: "add" }, diff: "+" })), /too many files/],
    ]) {
      items.set("i1", { type: "fileChange", changes });
      assert.match(read("item/fileChange/requestApproval", {}).refusal, why);
    }
    items.set("i1", { type: "fileChange", changes: [{ path: "a.txt", kind: { type: "add" }, diff: "+a" }] });
    assert.match(read("item/fileChange/requestApproval", { grantRoot: dirname(workspace) }).refusal, /lasting leave to write/);
  } finally {
    space.remove();
  }
});

test("a turn's steps go one way, its words keep given, ended and confirmed apart, and the limits are whole numbers in range", () => {
  assert.equal(turnCanMove("queued", "dispatched") && turnCanMove("dispatched", "running") && turnCanMove("running", "completed"), true);
  for (const [from, to] of [["queued", "completed"], ["queued", "unknown"], ["completed", "failed"], ["unknown", "completed"], ["running", "queued"]]) assert.equal(turnCanMove(from, to), false, `${from} -> ${to}`);
  const base = { reason: null, detail: null, stop_confirmed: null, process_ended: 0 };
  assert.match(describeTurn({ ...base, status: "unknown", reason: "process_ended", dispatched_at: "x" }).sentence, /how it ended is not known\. Codex’s process ended while the turn was with it\. It was not given to Codex again\./u);
  assert.match(describeTurn({ ...base, status: "cancelled", dispatched_at: "x", stop_confirmed: 0, process_ended: 1 }).sentence, /did not confirm in time, so its process was ended/);
  // An end the app could not see to is said, and never as an end.
  const unseen = "The app could not confirm that Codex\u{2019}s process and the programs it started have ended: programs Codex started are still running (process ids 42).";
  assert.match(describeTurn({ ...base, status: "cancelled", reason: "process_not_ended", dispatched_at: "x", stop_confirmed: 0, process_ended: 0, detail: unseen }).sentence, /did not confirm that it stopped\. The app could not confirm .* \(process ids 42\)\.$/u);
  assert.doesNotMatch(describeTurn({ ...base, status: "cancelled", reason: "process_not_ended", dispatched_at: "x", stop_confirmed: 0, process_ended: 0, detail: unseen }).sentence, /its process was ended/);
  assert.match(describeTurn({ ...base, status: "unknown", reason: "process_ended", dispatched_at: "x", detail: unseen }).sentence, /Codex’s process ended while the turn was with it\. The app could not confirm .* It was not given to Codex again\.$/u);
  assert.match(describeTurn({ ...base, status: "interrupted", reason: "idle_timeout", dispatched_at: "x", stop_confirmed: 0, process_ended: 0, detail: unseen }).sentence, /^Nothing was heard .* Codex did not confirm that it stopped\. The app could not confirm/u);
  assert.match(describeTurn({ ...base, status: "cancelled", dispatched_at: null }).sentence, /Nothing was sent\./);
  for (const status of ["queued", "dispatched", "running"]) assert.doesNotMatch(describeTurn({ ...base, status, dispatched_at: "x" }).label, /Completed|Failed|not known/);
  assert.equal(resolveCodingLimits({ approvalMs: 5 }).approvalMs, 5);
  assert.throws(() => resolveCodingLimits({ approvalMs: 0 }), /whole number/);
  assert.throws(() => resolveCodingLimits({ nothing: 1 }), /not a limit/);
});

test("a workspace at step 2 is brought to step 3 and on, with a copy made first, and keeps everything it had", async () => {
  const { withWorkspace } = await import("./support/helpers.mjs");
  const { LATEST_VERSION, MIGRATIONS } = await import("../src/store/schema.mjs");
  await withWorkspace("codex-step3", (workspace) => {
    const old = workspace.open({ migrations: MIGRATIONS.slice(0, 2) });
    const { id } = old.service.createProject({ name: "Made at step 2" });
    old.service.addMessage({ conversationId: old.service.createConversation({ projectId: id }).id, body: "Kept" });
    const events = old.service.records.eventCount();
    assert.equal(old.db.version, 2);
    old.db.close();
    // The service needs the latest step; the copy is named after the first step taken.
    const { db, service } = workspace.open({ migrations: MIGRATIONS });
    assert.deepEqual([db.version, db.migratedFrom, LATEST_VERSION >= 3], [LATEST_VERSION, 2, true]);
    assert.match(db.backupFile, /workspace-before-step-3-/);
    assert.equal(service.view().projects[0].name, "Made at step 2");
    assert.equal(service.view().current.messages[0].body, "Kept");
    assert.equal(service.records.eventCount(), events);
    assert.deepEqual(["coding_sessions", "coding_turns", "coding_approvals"].map((table) => db.get(`SELECT count(*) AS n FROM ${table}`).n), [0, 0, 0]);
    assert.equal(db.get("SELECT count(*) AS n FROM requests").n, 0, "the requests table of step 2 is still there");
  });
});
