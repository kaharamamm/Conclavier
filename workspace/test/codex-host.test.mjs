// The coding-session host, with Codex's app-server stood in for by
// dev/codex-fixture.mjs: a real program, started over real pipes, that makes
// its words up, runs nothing, reaches no network and signs in nowhere. What
// these tests hold is this app's side: what it starts, what it sends, what it
// asks the person, what it says no to by itself, how a turn ends, and that
// nothing leaks.
//
// The host's limits are moved by hand. Only the stand-in runs in real time.

import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { eventually, withCodexWorkspace } from "./support/codex.mjs";
import { ticks } from "./support/scripted-adapter.mjs";

const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

test("installed, signed in, ready and verified are four steps, each from its own evidence, and a check never signs in or keeps the process", () =>
  withCodexWorkspace("codex-ladder", async (workspace, codexSetup) => {
    // A program that is not there: not installed.
    const missing = codexSetup(workspace, { command: join(workspace.dir, "no-such-codex.exe") });
    assert.deepEqual([missing.connection().kind, missing.connection().status.label], ["coding_session", "Not checked"]);
    assert.equal((await missing.requests.checkConnection({ id: missing.connectionId })).ok, false);
    assert.deepEqual([missing.connection().status.ready, missing.connection().status.label], [false, "Could not start"]);
    assert.match(missing.connection().status.reason, /Codex could not be started/);
    missing.db.close();

    for (const [account, label, why] of [
      ["none", "Installed \u{b7} not signed in", /installed and not signed in with ChatGPT\. This version does not start a sign-in\./],
      ["apikey", "Installed \u{b7} not signed in", /signed in with an API key, which this app does not use.*never on paid API billing/],
      ["other", "Installed \u{b7} not signed in", /something other than ChatGPT \(amazonBedrock\)/],
    ]) {
      const t = codexSetup(workspace, { account });
      assert.equal((await t.requests.checkConnection({ id: t.connectionId })).ok, false, account);
      assert.deepEqual([t.connection().status.label, t.connection().status.ready], [label, false], account);
      assert.match(t.connection().status.reason, why, account);
      assert.equal(t.runtime.current(), null, "the process a check started is ended again");
      const refused = await t.coding.startSession({ connectionId: t.connectionId });
      assert.deepEqual([refused.ok, refused.code], [false, "not_ready"]);
      t.db.close();
    }

    const t = codexSetup(workspace);
    assert.equal((await t.requests.checkConnection({ id: t.connectionId })).ok, true);
    assert.deepEqual([t.connection().status.label, t.connection().status.ready, t.connection().status.live], ["Ready", true, false]);
    const row = { ...t.db.get("SELECT adapter, discovered_at, authenticated_at, reachable_at, verified_at FROM connections WHERE id = ?", t.connectionId) };
    assert.deepEqual([row.adapter, row.discovered_at !== null, row.authenticated_at !== null, row.reachable_at !== null, row.verified_at], ["codex", true, true, true, null]);
    assert.equal(t.runtime.current(), null);
    // Verified: a completed turn, and nothing less.
    const { sessionId } = await t.coding.startSession({ connectionId: t.connectionId });
    assert.equal(t.connection().status.live, false, "a session is not a completed turn");
    const turnId = await t.turn(sessionId, "Say hello");
    await t.ended(turnId);
    assert.deepEqual([t.row(turnId).status, t.connection().status.label, t.connection().status.live], ["completed", "Verified", true]);

    // What it was sent, and what it was never sent.
    const started = t.report().filter((entry) => entry.started);
    assert.ok(started.length >= 4);
    for (const entry of started) {
      assert.deepEqual(entry.started.argv, [`--report=${join(workspace.dir, "fixture-report.jsonl")}`, `--account=${entry.started.argv[1].slice(10)}`, "--words-ms=2", "app-server", "--listen", "stdio://"], "no setting on its command line: they are in its own folder's config.toml");
      assert.equal(entry.started.codexHome, join(workspace.dir, "codex-home"), "Codex's own folder, made for it");
      assert.equal(entry.started.cwd, join(workspace.dir, "codex-home"), "it is started in its own folder, not in a project");
      assert.equal(entry.started.env.some((name) => /KEY|TOKEN|SECRET|AUTH/i.test(name)), false, entry.started.env.join());
    }
    // Its settings, written for it, and asked back of every process before it was used.
    const written = readFileSync(join(t.codexHome, "config.toml"), "utf8");
    for (const wanted of ['sandbox = "mxc"', 'default_permissions = "hermesona-pilot"', 'approvals_reviewer = "user"', `set = { TEMP = ${JSON.stringify(t.commandTemp)}, TMP = ${JSON.stringify(t.commandTemp)} }`, "apps = false", "plugins = false", "hooks = false", "multi_agent = false"]) assert.ok(written.includes(wanted), wanted);
    assert.equal(existsSync(t.commandTemp), true, "the commands' TEMP is made, apart from every session's folder");
    assert.equal(t.received("config/read").length, started.length, "every process reported its settings");
    assert.equal(t.received("windowsSandbox/readiness").length, started.length);
    assert.equal(t.received("windowsSandbox/readiness").every((message) => !("params" in message)), true, "readiness takes no parameters");
    assert.deepEqual(t.received("account/read").map((message) => message.params), Array(t.received("account/read").length).fill({ refreshToken: false }));
    assert.deepEqual(t.received("initialize").map((message) => [message.params.clientInfo.name, message.params.capabilities.experimentalApi]), Array(t.received("initialize").length).fill(["conclavier", false]));
    assert.deepEqual(t.violations(), []);
    assert.equal(t.report().some((entry) => /^account\/login|^account\/logout|chatgptAuthTokens/.test(entry.in?.method ?? "")), false, "nothing ever asked Codex to sign in, out, or for a token");
    await t.stop();
    t.assertNothingLeaked();
  }));

test("whether Codex is signed in is asked again when a session starts, and a check of before is not taken for it", () =>
  withCodexWorkspace("codex-asked-again", async (workspace, codexSetup) => {
    const before = codexSetup(workspace);
    assert.equal((await before.requests.checkConnection({ id: before.connectionId })).ok, true);
    before.db.close();
    // The same workspace, now with a Codex that is signed out. The record still says ready.
    const t = codexSetup(workspace, { account: "none" });
    assert.equal(t.connection().status.ready, true);
    const refused = await t.coding.startSession({ connectionId: t.connectionId });
    assert.deepEqual([refused.ok, refused.code], [false, "not_signed_in"]);
    assert.match(refused.message, /not signed in with ChatGPT\. This version does not start a sign-in, and does not use an API key\./);
    const session = t.db.get("SELECT * FROM coding_sessions");
    assert.deepEqual([session.close_reason, session.thread_id], ["codex_not_ready", null], "on record, and closed: nothing was given to Codex");
    assert.equal(t.received("thread/start").length, 0);
    assert.equal(t.runtime.current(), null);
    await t.stop();
  }));

test("a session gets a new, empty folder of its own, one at a time, and no thread or turn is sent anything that would override the permission profile", () =>
  withCodexWorkspace("codex-session", async (workspace, codexSetup) => {
    const t = codexSetup(workspace);
    const { sessionId, workspace: folder } = await t.ready();
    assert.equal(dirname(dirname(folder)), t.root);
    assert.ok(existsSync(join(dirname(folder), "hermesona-coding-session.json")));
    const [thread] = t.received("thread/start");
    assert.deepEqual(thread.params, { cwd: folder, approvalPolicy: "on-request", approvalsReviewer: "user", serviceName: "conclavier", ephemeral: false });
    // One open session at a time, and the connection cannot be changed or removed under it.
    const second = await t.coding.startSession({ connectionId: t.connectionId });
    assert.deepEqual([second.code, second.sessionId], ["session_open", sessionId]);
    assert.throws(() => t.service.saveConnection({ id: t.connectionId, label: "Codex", provider: "Something else", route: "subscription" }), /Close the coding session/);
    assert.throws(() => t.service.removeConnection({ id: t.connectionId }), /Close the coding session/);
    assert.equal(t.connection().codingSession, sessionId);

    const turnId = await t.turn(sessionId, "Explain what you would do");
    assert.equal(t.coding.sendTurn({ sessionId, text: "A second, at once" }).code, "busy", "one turn at a time");
    await t.ended(turnId);
    const [turnStart] = t.received("turn/start");
    assert.deepEqual(turnStart.params, { threadId: t.db.get("SELECT thread_id FROM coding_sessions").thread_id, input: [{ type: "text", text: "Explain what you would do" }], cwd: folder, approvalPolicy: "on-request", approvalsReviewer: "user" });
    const ended = t.row(turnId);
    assert.deepEqual([ended.status, ended.seq, ended.dispatched_at !== null, ended.started_at !== null, ended.codex_turn_id], ["completed", 1, true, true, "turn_fixture_1"]);
    assert.match(ended.output_text, /^This reply was made up by a test program, not by Codex\. Your task was 25 characters long\.$/);
    const phases = t.events.filter((event) => event.kind === "turn" && event.turnId === turnId).map((event) => event.phase);
    assert.deepEqual(phases, ["queued", "dispatched", "running", "completed"]);
    const ledger = t.db.all("SELECT type FROM events WHERE type LIKE 'coding.%' ORDER BY id").map((line) => line.type);
    assert.deepEqual(ledger, ["coding.session_created", "coding.thread_started", "coding.turn_given", "coding.turn_dispatched", "coding.turn_started", "coding.turn_ended"]);

    // Closing: refused while a turn runs; then the process is ended and a new session can start.
    const slow = await t.turn(sessionId, "slow and long");
    await eventually(() => t.row(slow).status === "running");
    assert.equal((await t.coding.closeSession({ sessionId })).code, "turn_open");
    t.coding.interrupt({ sessionId });
    await t.ended(slow);
    assert.equal((await t.coding.closeSession({ sessionId })).ok, true);
    await eventually(() => t.runtime.current() === null);
    assert.equal(t.coding.sendTurn({ sessionId, text: "more" }).code, "closed");
    const next = await t.coding.startSession({ connectionId: t.connectionId });
    assert.equal(next.ok, true);
    assert.notEqual(next.workspace, folder);
    assert.deepEqual(t.violations(), []);
    await t.stop();
  }));

test("a question is put to the person only after it is on record, is answered once, after it has been on screen, and only for what was shown; a command never is", () =>
  withCodexWorkspace("codex-approve", async (workspace, codexSetup) => {
    const t = codexSetup(workspace);
    const { sessionId, workspace: folder } = await t.ready();

    // A command Codex asks about is one it wants to run with more than its sandbox allows:
    // refused by the app, shown with why, and the person is never asked.
    const first = await t.turn(sessionId, "command please");
    await t.ended(first);
    const [command] = t.approvals(sessionId);
    assert.deepEqual([command.kind, command.status, command.decided_by, command.answer, command.subject.command, command.subject.cwd], ["command", "refused", "app", "decline", "echo hello", folder]);
    assert.match(command.reason, /more than Codex’s sandbox allows/u);
    assert.deepEqual(t.answers().map((answer) => answer.result), [{ decision: "decline" }]);
    assert.equal(t.events.some((event) => event.kind === "approval" && event.status === "pending"), false, "nothing was put to the person");

    // A change: the whole diff is shown; too soon is refused; no, and nothing is written.
    const second = await t.turn(sessionId, "write a note");
    const [change] = await t.asked(sessionId);
    const shown = t.coding.state().session.turns.at(-1).approvals[0];
    assert.deepEqual([shown.kind, shown.status, shown.decidable], ["file_change", "pending", true]);
    assert.deepEqual(JSON.parse(change.subject_json).changes.map((one) => [one.kind, one.path, one.diff]), [["add", join(folder, "notes.txt"), "+Written by a test program, in the session's own folder.\n"]]);
    assert.equal(t.events.some((event) => event.kind === "approval" && event.approvalId === change.id && event.status === "pending"), true);
    // Too soon: the clock is put back to the moment it was told.
    t.clock.at -= t.limits.approvalVisibleMs;
    assert.equal(t.coding.decide({ approvalId: change.id, decision: "accept" }).code, "too_soon");
    t.clock.at += t.limits.approvalVisibleMs;
    assert.throws(() => t.coding.decide({ approvalId: change.id, decision: "acceptForSession" }), /yes \(accept\) or no \(decline\)/);
    assert.deepEqual(t.coding.decide({ approvalId: change.id, decision: "decline" }).status, "declined");
    assert.equal(t.coding.decide({ approvalId: change.id, decision: "accept" }).code, "already_answered");
    await t.ended(second);
    assert.equal(existsSync(join(folder, "notes.txt")), false, "a change declined is not made");
    // Asked again, and allowed once: the change is made, in the session's folder and nowhere else.
    const third = await t.turn(sessionId, "write a note");
    const [again] = await t.asked(sessionId);
    const yes = t.coding.decide({ approvalId: again.id, decision: "accept" });
    assert.deepEqual([yes.ok, yes.status, yes.written], [true, "accepted", true]);
    assert.equal(t.coding.decide({ approvalId: again.id, decision: "decline" }).code, "already_answered");
    await t.ended(third);
    assert.equal(readFileSync(join(folder, "notes.txt"), "utf8"), "Written by a test program, in the session's own folder.\n");
    const recorded = t.approvals(sessionId).find((row) => row.id === again.id);
    assert.deepEqual([recorded.status, recorded.decided_by, recorded.answer, recorded.fingerprint.length], ["accepted", "person", "accept", 64]);

    // Nobody answers: no, when the time is up, and that is what is written.
    const fourth = await t.turn(sessionId, "write another");
    const [unanswered] = await t.asked(sessionId);
    await t.timers.advance(t.limits.approvalMs + 1);
    await t.ended(fourth);
    const expired = t.approvals(sessionId).find((row) => row.id === unanswered.id);
    assert.deepEqual([expired.status, expired.decided_by, expired.answer], ["expired", "app", "decline"]);
    assert.equal(t.coding.decide({ approvalId: unanswered.id, decision: "accept" }).code, "already_answered");
    assert.deepEqual(t.answers().map((answer) => answer.result.decision), ["decline", "decline", "accept", "decline"]);
    assert.deepEqual(t.violations(), []);
    await t.stop();
    t.assertNothingLeaked();
  }));

test("what is outside the folder, more than a command or a change, or not shown whole is refused by the app, says why, and is never answered yes", () =>
  withCodexWorkspace("codex-refuse", async (workspace, codexSetup) => {
    const t = codexSetup(workspace);
    const { sessionId, workspace: folder } = await t.ready();
    const cases = [
      ["command inside", "command", /more than Codex’s sandbox allows/u, { decision: "decline" }],
      ["escape now", "command", /would run outside the session/, { decision: "decline" }],
      ["outside file", "file_change", /a file outside the session/, { decision: "decline" }],
      ["network call", "network", /no network access/, { decision: "decline" }],
      ["stdin input", "command", /type into a program/, { decision: "decline" }],
      ["grant me", "file_change", /lasting leave to write/, { decision: "decline" }],
      ["early change", "file_change", /were not shown before the question/, { decision: "decline" }],
      ["permissions please", "permissions", /no further filesystem or network access/, null],
      ["ask me", "user_input", /does not answer a tool/, null],
      ["elicit something", "elicitation", /MCP server/, { action: "decline", content: null }],
      ["strange request", "other", /does not answer \u{201c}weird\/method\u{201d}/u, null],
    ];
    for (const [task, kind, why, answer] of cases) {
      const turnId = await t.turn(sessionId, task);
      await t.ended(turnId, task);
      assert.equal(t.row(turnId).status, "completed", task);
      const [refused] = t.db.all("SELECT * FROM coding_approvals WHERE turn_id = ?", turnId);
      assert.deepEqual([refused.kind, refused.status, refused.decided_by], [kind, "refused", "app"], task);
      assert.match(refused.reason, why, task);
      const written = t.answers().at(-1);
      if (answer) assert.deepEqual(written.result, answer, task);
      else assert.equal(written.error.code, -32601, task);
      assert.equal(t.pendingOf(sessionId).length, 0, "the person was never asked");
    }
    assert.equal(JSON.parse(t.db.get("SELECT subject_json FROM coding_approvals WHERE kind = 'network'").subject_json).host, "example.com", "the destination is shown with the refusal");
    assert.equal(existsSync(join(dirname(folder), "outside.txt")), false);
    assert.deepEqual(t.violations(), [], "no yes was given to anything the app refused");
    await t.stop();
  }));

test("a question Codex withdraws is not answered, the same question sent twice is one question, and an answer that comes too late writes nothing", () =>
  withCodexWorkspace("codex-stale", async (workspace, codexSetup) => {
    const t = codexSetup(workspace);
    const { sessionId } = await t.ready();
    const withdrawn = await t.turn(sessionId, "withdraw it");
    const [question] = await t.asked(sessionId);
    await eventually(() => t.db.get("SELECT status FROM coding_approvals WHERE id = ?", question.id).status === "cleared");
    assert.equal(t.coding.decide({ approvalId: question.id, decision: "accept" }).code, "already_answered");
    await t.ended(withdrawn);
    assert.equal(t.report().some((entry) => entry.answerToNothing), false, "nothing was written to a question Codex had withdrawn");

    const twice = await t.turn(sessionId, "twice please");
    const [only] = await t.asked(sessionId);
    await eventually(() => t.report().some((entry) => entry.in?.error?.message?.includes("already waiting for an answer")));
    assert.equal(t.db.get("SELECT count(*) AS n FROM coding_approvals WHERE turn_id = ?", twice).n, 1, "one question on record");
    t.coding.decide({ approvalId: only.id, decision: "decline" });
    await t.ended(twice);

    // A question of a turn that has ended is stale, and nothing is written.
    const later = await t.turn(sessionId, "write");
    const [left] = await t.asked(sessionId);
    t.coding.interrupt({ sessionId });
    await t.ended(later);
    assert.equal(t.db.get("SELECT status FROM coding_approvals WHERE id = ?", left.id).status, "cleared");
    const writtenBefore = t.answers().length;
    assert.equal(t.coding.decide({ approvalId: left.id, decision: "accept" }).code, "already_answered");
    assert.equal(t.answers().length, writtenBefore);
    assert.throws(() => t.coding.decide({ approvalId: "cap_AAAAAAAAAAAA", decision: "accept" }), /does not exist/);
    assert.deepEqual(t.violations(), []);
    await t.stop();
  }));

test("a stop is confirmed by Codex, or Codex's process is ended, with what it started, and the turn says which", () =>
  withCodexWorkspace("codex-stop", async (workspace, codexSetup) => {
    const t = codexSetup(workspace);
    const { sessionId } = await t.ready();
    const slow = await t.turn(sessionId, "slow and long");
    await eventually(() => t.row(slow).output_text !== "" || t.coding.state().session.turns.at(-1).output.length > 50);
    assert.deepEqual(t.coding.interrupt({ sessionId }), { ok: true });
    assert.deepEqual(t.coding.interrupt({ sessionId }), { ok: true, already: true });
    await t.ended(slow);
    const stopped = t.row(slow);
    assert.deepEqual([stopped.status, stopped.reason, stopped.stop_confirmed, stopped.process_ended, stopped.stop_requested_at !== null], ["cancelled", "stopped_by_person", 1, 0, true]);
    assert.ok(stopped.output_text.length > 50, "what arrived is kept");
    assert.deepEqual(t.received("turn/interrupt").map((message) => message.params), [{ threadId: t.db.get("SELECT thread_id FROM coding_sessions").thread_id, turnId: stopped.codex_turn_id }]);
    assert.notEqual(t.runtime.current(), null, "a confirmed stop leaves the process as it was");

    // Codex will not stop, and has started a program of its own.
    const stubborn = await t.turn(sessionId, "grandchild stubborn");
    await eventually(() => t.report().some((entry) => entry.grandchild));
    const grandchild = t.report().find((entry) => entry.grandchild).grandchild;
    const processPid = t.runtime.current().handle.pid;
    assert.equal(alive(grandchild), true);
    t.coding.interrupt({ sessionId });
    await ticks();
    assert.equal(t.row(stubborn).status, "running", "it waits for a confirmation first");
    await t.timers.advance(t.limits.interruptMs + 1);
    await t.ended(stubborn);
    const forced = t.row(stubborn);
    assert.deepEqual([forced.status, forced.reason, forced.stop_confirmed, forced.process_ended], ["cancelled", "stop_not_confirmed", 0, 1]);
    await eventually(() => !alive(processPid) && !alive(grandchild), 10_000, "Codex's process, or what it started, is still running");
    assert.equal(t.coding.sendTurn({ sessionId, text: "more" }).code, "not_running");
    await t.stop();
  }));

test("a process that ends in the middle leaves the turn not known and its question unanswered; a person takes the session up again, and nothing is sent twice", () =>
  withCodexWorkspace("codex-crash", async (workspace, codexSetup) => {
    const t = codexSetup(workspace);
    const { sessionId } = await t.ready();
    const crashed = await t.turn(sessionId, "crash now");
    await t.ended(crashed);
    assert.deepEqual([t.row(crashed).status, t.row(crashed).reason, t.row(crashed).process_ended], ["unknown", "process_ended", 1]);
    assert.ok(t.row(crashed).output_text.startsWith("About to stop"), "what arrived is kept");
    assert.equal(t.events.some((event) => event.kind === "process" && event.running === false), true);

    // A question waiting when the process is ended: never answered.
    const resumed = await t.coding.resumeSession({ sessionId });
    assert.equal(resumed.ok, true, resumed.message);
    assert.equal(t.received("thread/resume").at(-1).params.excludeTurns, true);
    const waiting = await t.turn(sessionId, "write");
    const [question] = await t.asked(sessionId);
    await t.runtime.kill();
    await t.ended(waiting);
    assert.deepEqual([t.row(waiting).status, t.db.get("SELECT status, answer FROM coding_approvals WHERE id = ?", question.id).status], ["unknown", "abandoned"]);
    assert.equal(t.coding.decide({ approvalId: question.id, decision: "accept" }).code, "already_answered");

    // Taken up again: a new process, the same thread, and no turn sent again.
    const turnStarts = t.received("turn/start").length;
    assert.equal((await t.coding.resumeSession({ sessionId })).ok, true);
    assert.equal(t.received("turn/start").length, turnStarts, "taking a session up again sends no turn");
    const after = await t.turn(sessionId, "Still here?");
    await t.ended(after);
    assert.equal(t.row(after).status, "completed");
    assert.equal(t.received("turn/start").length, turnStarts + 1);
    assert.equal(t.db.get("SELECT count(*) AS n FROM events WHERE type = 'coding.session_resumed'").n, 2);
    await t.stop();
  }));

test("after the app was stopped mid-turn, the next start closes what was left as it was, and the session is taken up again only by the person", () =>
  withCodexWorkspace("codex-restart", async (workspace, codexSetup) => {
    const first = codexSetup(workspace, { instance: "ins_FIRSTFIRST12" });
    const { sessionId } = await first.ready();
    const left = await first.turn(sessionId, "write");
    const [question] = await first.asked(sessionId);
    // The app dies: nothing is ended, nothing is told. Its process is left behind, and then killed.
    await first.runtime.kill();
    await eventually(() => first.row(left).ended_at !== null);
    // The end above was written by the dying host. Now the same with a host that never saw the end:
    first.db.close();

    const second = codexSetup(workspace, { instance: "ins_SECONDSECON" });
    const before = second.db.get("SELECT count(*) AS n FROM coding_turns WHERE ended_at IS NULL").n;
    assert.equal(before, 0);
    // A run that died before it could write anything: a turn left running, with a question waiting.
    second.db.run("INSERT INTO coding_turns (id, session_id, seq, input, owner_instance, status, created_at, dispatched_at, started_at, codex_turn_id) VALUES ('ctn_LEFTOPEN1234', ?, 99, 'left', 'ins_FIRSTFIRST12', 'running', '2026-11-17T09:00:00.000Z', '2026-11-17T09:00:01.000Z', '2026-11-17T09:00:02.000Z', 'turn_x')", sessionId);
    second.db.run("INSERT INTO coding_approvals (id, session_id, turn_id, method, kind, item_id, subject_json, fingerprint, status, created_at) VALUES ('cap_LEFTOPEN1234', ?, 'ctn_LEFTOPEN1234', 'item/commandExecution/requestApproval', 'command', 'i', '{}', 'f', 'pending', '2026-11-17T09:00:03.000Z')", sessionId);
    // Two open turns in one session cannot be: the file itself refuses the second.
    assert.throws(() => second.db.run("INSERT INTO coding_turns (id, session_id, seq, input, owner_instance, status, created_at) VALUES ('ctn_SECONDOPEN1', ?, 100, 'x', 'ins_FIRSTFIRST12', 'queued', '2026-11-17T09:00:04.000Z')", sessionId), /UNIQUE constraint failed: coding_turns.session_id/);
    let closed = second.coding.recover();
    assert.deepEqual(closed.map((turn) => [turn.id, turn.status, turn.reason]), [["ctn_LEFTOPEN1234", "unknown", "app_stopped"]]);
    assert.equal(second.db.get("SELECT status FROM coding_approvals WHERE id = 'cap_LEFTOPEN1234'").status, "abandoned");
    assert.equal(second.db.get("SELECT status FROM coding_approvals WHERE id = ?", question.id).status, "abandoned");
    // And one that was never given to Codex: interrupted, and nothing was sent.
    second.db.run("INSERT INTO coding_turns (id, session_id, seq, input, owner_instance, status, created_at) VALUES ('ctn_NEVERSENT123', ?, 100, 'queued', 'ins_FIRSTFIRST12', 'queued', '2026-11-17T09:00:04.000Z')", sessionId);
    closed = second.coding.recover();
    assert.deepEqual(closed.map((turn) => [turn.id, turn.status, turn.reason]), [["ctn_NEVERSENT123", "interrupted", "app_stopped_before_sending"]]);
    assert.deepEqual(second.coding.recover(), [], "said once");
    assert.equal(second.db.get("SELECT count(*) AS n FROM events WHERE type = 'coding.turn_closed_after_restart'").n, 2);
    // Not running here, and not given anything until the person takes it up again.
    assert.equal(second.coding.state().live.attached, false);
    assert.equal(second.coding.sendTurn({ sessionId, text: "hello" }).code, "not_running");
    assert.equal((await second.requests.checkConnection({ id: second.connectionId })).ok, true);
    assert.equal((await second.coding.resumeSession({ sessionId })).ok, true);
    const after = await second.turn(sessionId, "hello again");
    await second.ended(after);
    assert.equal(second.row(after).status, "completed");
    await second.stop();
  }));

test("silence, a stream that is not the protocol, a failure, a sign-out part way and a refused turn each end the turn as what they are", () =>
  withCodexWorkspace("codex-ends", async (workspace, codexSetup) => {
    // A line of one megabyte at most, so that the stand-in's flood of two is past it.
    const t = codexSetup(workspace, { limits: { lineBytes: 1_048_576 } });
    const { sessionId } = await t.ready();

    const silent = await t.turn(sessionId, "silent one");
    await eventually(() => t.row(silent).status === "running");
    await t.timers.advance(t.limits.idleMs + 1);
    await t.timers.advance(t.limits.interruptMs + 1);
    await t.ended(silent);
    assert.deepEqual([t.row(silent).status, t.row(silent).reason, t.row(silent).process_ended], ["interrupted", "idle_timeout", 1]);

    await t.coding.resumeSession({ sessionId });
    const failed = await t.turn(sessionId, "fail please");
    await t.ended(failed);
    assert.deepEqual([t.row(failed).status, t.row(failed).reason, t.row(failed).detail], ["failed", "codex_failed", "usage limit reached"]);

    const refused = await t.turn(sessionId, "refuse this");
    await t.ended(refused);
    assert.deepEqual([t.row(refused).status, t.row(refused).reason, t.row(refused).detail], ["failed", "codex_refused", "the fixture refuses this turn"]);

    const junk = await t.turn(sessionId, "junk lines");
    await t.ended(junk);
    assert.equal(t.row(junk).status, "completed", "what is not the protocol is not used, and the turn goes on");

    const flood = await t.turn(sessionId, "flood");
    await t.ended(flood);
    assert.deepEqual([t.row(flood).status, t.row(flood).reason], ["unknown", "stream_fault"]);

    await t.coding.resumeSession({ sessionId });
    const signedOut = await t.turn(sessionId, "account change");
    await t.ended(signedOut);
    assert.deepEqual([t.connection().status.ready, t.connection().status.label], [false, "Installed \u{b7} not signed in"]);
    assert.equal(t.coding.sendTurn({ sessionId, text: "more" }).code, "not_signed_in");
    assert.deepEqual(t.violations(), []);
    await t.stop();
  }));

test("no credential reaches Codex's environment, and none that Codex writes is kept, logged or shown", () =>
  withCodexWorkspace("codex-leak", async (workspace, codexSetup) => {
    const t = codexSetup(workspace);
    const { sessionId } = await t.ready();
    const leak = await t.turn(sessionId, "leak something");
    await eventually(() => t.runtime.stderr().includes("upstream said"));
    const stderr = t.runtime.stderr();
    assert.match(stderr, /Authorization: Bearer \[secret\]/);
    await t.ended(leak);
    assert.deepEqual([t.row(leak).status, t.row(leak).detail], ["failed", "401 for Bearer [secret]"]);
    const started = t.report().filter((entry) => entry.started);
    for (const entry of started) assert.deepEqual(entry.started.env.filter((name) => /KEY|TOKEN|SECRET/i.test(name)), []);
    assert.equal(t.coding.state().live.account?.type, "chatgpt");
    assert.equal(JSON.stringify(t.coding.state()).includes("@"), false, "the account's address is not shown, kept or logged");
    t.assertNothingLeaked([["the stderr seen while it ran", stderr]]);
    await t.stop();
  }));

test("a simulated Codex is never verified and says so, and a session's folder that was changed is not taken up again", () =>
  withCodexWorkspace("codex-simulated", async (workspace, codexSetup) => {
    const t = codexSetup(workspace, { simulated: true });
    assert.equal((await t.requests.checkConnection({ id: t.connectionId })).ok, true);
    assert.deepEqual([t.connection().status.label, t.connection().status.ready, t.connection().status.simulated], ["Simulated \u{b7} Ready", true, true]);
    const { sessionId, workspace: folder } = await t.coding.startSession({ connectionId: t.connectionId });
    const done = await t.turn(sessionId, "hello");
    await t.ended(done);
    assert.equal(t.row(done).status, "completed");
    const row = t.db.get("SELECT authenticated_at, verified_at FROM connections WHERE id = ?", t.connectionId);
    assert.deepEqual([row.authenticated_at, row.verified_at, t.connection().status.live], [null, null, false]);
    assert.match(t.db.get("SELECT summary FROM events WHERE type = 'coding.turn_ended'").summary, /It is simulated: a test program on this computer answered, not Codex\.$/);

    // The folder is changed under the session: taken up again, it is refused.
    await t.runtime.kill();
    await eventually(() => t.coding.state().live.attached === false);
    const { rmSync, mkdirSync, symlinkSync } = await import("node:fs");
    rmSync(folder, { recursive: true });
    const elsewhere = join(workspace.dir, "elsewhere");
    mkdirSync(elsewhere);
    symlinkSync(elsewhere, folder, "junction");
    const refused = await t.coding.resumeSession({ sessionId });
    assert.deepEqual([refused.ok, refused.code], [false, "folder_changed"]);
    assert.equal(t.received("thread/resume").length, 0, "Codex was not given the folder");
    await t.stop();
  }));

test("a Codex that does not report the settings this app wrote is not used: the check says why, and no session starts on it", () =>
  withCodexWorkspace("codex-settings", async (workspace, codexSetup) => {
    for (const [drift, why] of [
      ["sandbox", /windows\.sandbox is "elevated", not "mxc"/],
      ["legacy", /sandbox_mode is "read-only"; it must not be set/],
      ["feature", /features\.apps is true, not false/],
      ["mcp", /MCP servers are configured: docs/],
      ["readiness", /Windows sandbox as "notConfigured"/],
      ["home", /works from .*elsewhere, not from the folder this app made for it/],
    ]) {
      const t = codexSetup(workspace, { drift });
      assert.equal((await t.requests.checkConnection({ id: t.connectionId })).ok, false, drift);
      const status = t.connection().status;
      assert.deepEqual([status.label, status.ready], ["Installed \u{b7} not used", false], drift);
      assert.match(status.reason, why, drift);
      assert.match(status.reason, /Nothing was given to it\.$/, drift);
      assert.equal(t.runtime.current(), null, `${drift}: the process is ended`);
      assert.equal(t.received("account/read").length, 0, `${drift}: not even asked about its sign-in`);
      const refused = await t.coding.startSession({ connectionId: t.connectionId });
      assert.deepEqual([refused.ok, refused.code], [false, "not_ready"], drift);
      assert.deepEqual(t.violations(), [], drift);
      t.db.close();
    }
  }));

test("a thread that does not run with the required settings, as Codex says when it opens it, is closed before anything is given to it", () =>
  withCodexWorkspace("codex-thread", async (workspace, codexSetup) => {
    for (const [drift, why] of [
      ["provider", /model provider is "some-other-provider"/],
      ["instructions", /loaded instructions from .*AGENTS\.md/],
      ["network", /its sandbox allows the network/],
    ]) {
      const t = codexSetup(workspace, { drift });
      assert.equal((await t.requests.checkConnection({ id: t.connectionId })).ok, true, drift);
      const refused = await t.coding.startSession({ connectionId: t.connectionId });
      assert.deepEqual([refused.ok, refused.code], [false, "settings_not_confirmed"], drift);
      assert.match(refused.message, why, drift);
      const session = t.db.get("SELECT * FROM coding_sessions ORDER BY rowid DESC LIMIT 1");
      assert.deepEqual([session.close_reason, session.thread_id], ["settings_not_confirmed", null], drift);
      assert.equal(t.received("turn/start").length, 0, `${drift}: nothing was given to Codex`);
      await eventually(() => t.runtime.current() === null);
      t.db.close();
    }
  }));

test("only the reviewed program is started, by its bytes and by the version it reports; and not while ~/.agents/skills exists", () =>
  withCodexWorkspace("codex-program", async (workspace, codexSetup) => {
    const { sha256Of } = await import("../src/codex/program.mjs");
    const { mkdirSync } = await import("node:fs");
    // The stand-in runs on Node: Node's own bytes stand for the reviewed build here.
    const build = { version: "0.163.0", sha256: await sha256Of(process.execPath) };

    const wrongBytes = codexSetup(workspace, { build: { ...build, sha256: "0".repeat(64) } });
    assert.equal((await wrongBytes.requests.checkConnection({ id: wrongBytes.connectionId })).ok, false);
    assert.deepEqual([wrongBytes.connection().status.label], ["Could not start"]);
    assert.match(wrongBytes.connection().status.reason, /^The Codex on this computer is not version 0\.163\.0/);
    assert.equal(wrongBytes.report().some((entry) => entry.started), false, "it was never started");
    wrongBytes.db.close();

    const wrongVersion = codexSetup(workspace, { build, drift: "version" });
    assert.equal((await wrongVersion.requests.checkConnection({ id: wrongVersion.connectionId })).ok, false);
    assert.match(wrongVersion.connection().status.reason, /reports version 0\.162\.0, not 0\.163\.0/);
    assert.equal(wrongVersion.runtime.current(), null);
    wrongVersion.db.close();

    const skills = join(workspace.dir, "home", ".agents", "skills");
    mkdirSync(skills, { recursive: true });
    const withSkills = codexSetup(workspace, { build, userSkills: skills });
    assert.equal((await withSkills.requests.checkConnection({ id: withSkills.connectionId })).ok, false);
    assert.equal(withSkills.connection().status.label, "Installed \u{b7} not used");
    assert.match(withSkills.connection().status.reason, /reads skills from .*skills, and no setting turns that off/);
    withSkills.db.close();

    const right = codexSetup(workspace, { build, userSkills: join(workspace.dir, "home", "none") });
    assert.equal((await right.requests.checkConnection({ id: right.connectionId })).ok, true, right.connection().status.reason);
    assert.equal(right.connection().status.label, "Ready");
    await right.stop();
  }));

test("an end of Codex's process that cannot be seen to is never recorded as one, and no other process is started until it is", () =>
  withCodexWorkspace("codex-unseen", async (workspace, codexSetup) => {
    const { listProcesses } = await import("../src/codex/process.mjs");
    // The list of processes can be taken; then, while a turn runs, it cannot; then it can again.
    let listing = () => listProcesses();
    const t = codexSetup(workspace, { processes: () => listing() });
    const { sessionId } = await t.ready();
    const stubborn = await t.turn(sessionId, "stubborn");
    await eventually(() => t.row(stubborn).status === "running");
    listing = async () => null;
    t.coding.interrupt({ sessionId });
    await t.timers.advance(t.limits.interruptMs + 1);
    await t.ended(stubborn);
    const row = t.row(stubborn);
    assert.deepEqual([row.status, row.reason, row.stop_confirmed, row.process_ended], ["cancelled", "process_not_ended", 0, 0]);
    assert.match(row.detail, /could not confirm that Codex’s process and the programs it started have ended: the processes on this computer could not be listed/u);
    // Not started again while that is so.
    const refused = await t.coding.resumeSession({ sessionId });
    assert.deepEqual([refused.ok, refused.code], [false, "not_started"]);
    assert.match(refused.message, /may still be running/);
    // Once it can be seen, the end is confirmed and the session is taken up again.
    listing = () => listProcesses();
    assert.equal((await t.coding.resumeSession({ sessionId })).ok, true);
    await t.stop();
  }));
