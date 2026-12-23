// The coding-session host: where Codex works, in the main process.
//
// It is not the request host (requests/host.mjs), and it shares nothing with
// it but the workspace file and the ledger. It shares nothing at all with
// the ChatGPT-to-Claude bridge: no process, no record, no approval.
//
// What it holds to:
//
//   - One owner. One Codex process at a time, owned by this host, started on
//     a person's action and ended when no session holds it. One open session
//     at a time, in a folder made for it. One turn of a session at a time.
//   - Recorded first. A turn is on record before Codex is given it, and each
//     of its steps before the page is told. A question is on record before it
//     is shown, and an answer before it is written to Codex.
//   - Asked, not remembered. Whether Codex is signed in with ChatGPT is asked
//     again each time a process is started for a session; a check of last week
//     is not taken for it.
//   - The person alone says yes. A yes is to one question of the turn that is
//     running, of the process that asked it, still waiting, on screen for at
//     least a second, and to exactly what was shown (its fingerprint is held
//     here). Anything else is no: a refusal, a timeout, a closed window, an
//     answer that comes too late, a question this version does not know.
//   - Truthful ends. "completed" only when Codex said so. A process that ends,
//     a stream that stops, a turn nobody could ask about: "unknown", never
//     resent. A stop that Codex does not confirm in time ends its process.
//   - Bounded. Starting, every call, a turn, silence, a question, a stop: each
//     has a time limit of the app's own; what is kept of a turn has a size.
//
// No Electron in this file: the tests run it with plain Node.

import { CODING_LIMITS, describeTurn, turnEnded } from "../domain/coding.mjs";
import { InputError } from "../domain/validate.mjs";
import { newId } from "../store/ids.mjs";
import { readApproval } from "./approvals.mjs";
import { redact } from "./process.mjs";
import { startFailure } from "./program.mjs";
import { APPROVALS_REVIEWER, APPROVAL_POLICY, checkThreadAnswer } from "./settings.mjs";
import { checkSessionFolder, createSessionFolder } from "./workspace.mjs";

const systemTimers = {
  setTimeout(work, ms) {
    const timer = setTimeout(work, ms);
    timer.unref?.();
    return timer;
  },
  clearTimeout: (timer) => clearTimeout(timer),
};

const refuse = (code, message, more = {}) => ({ ok: false, code, message, ...more });
const clip = (value, max) => (typeof value === "string" ? value.slice(0, max) : "");

// The thread and turn settings this app always sends. No sandbox is named
// here: a thread's `sandbox` or a turn's `sandboxPolicy` would override the
// permission profile of Codex's settings (settings.mjs), which confines the
// commands to the session's folder under MXC. What the thread runs with is
// read back from Codex's answer and compared (checkThreadAnswer).
export const THREAD_SETTINGS = Object.freeze({ approvalPolicy: APPROVAL_POLICY, approvalsReviewer: APPROVALS_REVIEWER });
export const TURN_SETTINGS = Object.freeze({ approvalPolicy: APPROVAL_POLICY, approvalsReviewer: APPROVALS_REVIEWER });

// What an end that could not be confirmed leaves on record, in words.
const unconfirmed = (why) => `The app could not confirm that Codex\u{2019}s process and the programs it started have ended${why ? `: ${why}` : ""}.`;

export function createCodingHost({ book, runtime, readyOf, recordAccount = () => {}, root, forbidden = [], limits = CODING_LIMITS, timers = systemTimers, instance = newId("ins"), now = () => Date.now(), log = () => {} }) {
  // Sessions whose thread is loaded in the running process: id -> { generation, threadId, workspace }.
  const attached = new Map();
  // The one turn that runs.
  let active = null;
  const listeners = new Set();
  let n = 0;

  function emit(sessionId, kind, more = {}) {
    n += 1;
    const event = { v: 1, stream: "coding", n, sessionId, kind, ...more };
    for (const listener of listeners) {
      try {
        listener(event);
      } catch (error) {
        log(`a listener failed: ${error?.message ?? error}`);
      }
    }
  }

  // ---- what the process says -----------------------------------------------------------
  runtime.subscribe({
    onNotification: (generation, message) => notification(generation, message),
    onRequest: (generation, message) => serverRequest(generation, message),
    onExit: (how) => processEnded(how),
  });

  const ofActive = (generation, params) => active && !active.closed && active.generation === generation && params?.threadId === active.threadId && (active.codexTurnId === null || params?.turnId === undefined || params.turnId === active.codexTurnId);

  function notification(generation, { method, params }) {
    if (method === "account/updated" && params?.authMode !== "chatgpt") {
      // Signed out, or signed in some other way, while it runs: no new turn is
      // given to it, and the connection no longer reads as ready.
      for (const [sessionId] of attached) {
        emit(sessionId, "account", { signedIn: false });
        try {
          recordAccount(book.sessionById(sessionId).connection_id, { discovered: true, authenticated: false, reachable: false, error: "Codex reported that it is no longer signed in with ChatGPT." });
        } catch (error) {
          log(`a change of Codex's sign-in could not be recorded: ${error?.message ?? error}`);
        }
      }
      return;
    }
    if (method === "warning" || method === "configWarning") {
      log(`Codex: ${redact(params?.message ?? params?.summary ?? "").slice(0, 300)}`);
      return;
    }
    if (method === "serverRequest/resolved") return resolved(generation, params);
    if (!active || active.closed || active.generation !== generation || params?.threadId !== active.threadId) return;
    const entry = active;
    if (method === "turn/started") {
      const id = clip(params?.turn?.id, 200);
      if (id && entry.codexTurnId === null) started(entry, id);
      return;
    }
    if (entry.codexTurnId !== null && params?.turnId !== undefined && params.turnId !== entry.codexTurnId) return;
    heard(entry);
    switch (method) {
      case "item/started":
      case "item/completed":
        return item(entry, params?.item, method === "item/completed");
      case "item/agentMessage/delta":
        return delta(entry, clip(params?.itemId, 200), typeof params?.delta === "string" ? params.delta : "");
      case "item/commandExecution/outputDelta": {
        const kept = entry.items.get(clip(params?.itemId, 200));
        if (kept && typeof params?.delta === "string") kept.output = `${kept.output ?? ""}${params.delta}`.slice(0, limits.itemTextChars);
        return changed(entry);
      }
      case "error":
        if (params?.willRetry !== true) entry.lastError = redact(clip(params?.error?.message, 400));
        return undefined;
      case "turn/completed": {
        const turn = params?.turn ?? {};
        if (entry.codexTurnId !== null && turn.id !== entry.codexTurnId) return undefined;
        return completed(entry, turn);
      }
      default:
        return undefined;
    }
  }

  // ---- one turn ---------------------------------------------------------------------------
  function arm(entry, name, ms, reason) {
    disarm(entry, name);
    entry.clocks[name] = timers.setTimeout(() => {
      entry.clocks[name] = null;
      appStop(entry, reason);
    }, ms);
  }
  function disarm(entry, name) {
    if (entry.clocks[name] !== null && entry.clocks[name] !== undefined) timers.clearTimeout(entry.clocks[name]);
    entry.clocks[name] = null;
  }
  // Something was heard. While a question waits for the person, silence is not counted.
  function heard(entry) {
    if (entry.pending.size === 0) arm(entry, "idle", limits.idleMs, "idle_timeout");
  }

  function started(entry, codexTurnId) {
    entry.codexTurnId = codexTurnId;
    try {
      book.turnStarted(entry.id, codexTurnId);
    } catch (error) {
      log(`the start of a turn could not be recorded: ${error?.message ?? error}`);
      return appStop(entry, "not_recorded");
    }
    emit(entry.sessionId, "turn", { turnId: entry.id, phase: "running" });
    return undefined;
  }

  const ITEM_TYPES = new Set(["agentMessage", "commandExecution", "fileChange", "userMessage", "plan", "webSearch", "mcpToolCall", "imageView", "contextCompaction", "dynamicToolCall", "collabToolCall", "reasoning"]);
  // What is kept of an item: what it is and what it did. Raw reasoning is not kept.
  function item(entry, raw, final) {
    if (raw === null || typeof raw !== "object") return;
    const id = clip(raw.id, 200);
    if (!id) return;
    let kept = entry.items.get(id);
    if (!kept) {
      if (entry.items.size >= limits.items) return;
      kept = { id, type: ITEM_TYPES.has(raw.type) ? raw.type : "other" };
      entry.items.set(id, kept);
    }
    kept.status = clip(raw.status, 40) || kept.status || null;
    if (kept.type === "agentMessage") {
      if (typeof raw.text === "string" && (final || raw.text.length >= (kept.text ?? "").length)) kept.text = raw.text;
    } else if (kept.type === "commandExecution") {
      kept.command = clip(raw.command, limits.itemTextChars);
      kept.cwd = clip(raw.cwd, 4_096);
      if (Number.isInteger(raw.exitCode)) kept.exitCode = raw.exitCode;
      if (typeof raw.aggregatedOutput === "string") kept.output = raw.aggregatedOutput.slice(0, limits.itemTextChars);
    } else if (kept.type === "fileChange") {
      // Kept whole for the question that may follow; only the paths are kept on record.
      kept.changes = Array.isArray(raw.changes) ? raw.changes.slice(0, 51) : [];
    } else if (kept.type === "webSearch") {
      kept.query = clip(raw.query, 300);
    }
    if (outputLength(entry) > limits.outputChars) return appStop(entry, "output_limit");
    return changed(entry);
  }

  function delta(entry, itemId, text) {
    if (!itemId || !text) return;
    let kept = entry.items.get(itemId);
    if (!kept) {
      if (entry.items.size >= limits.items) return;
      kept = { id: itemId, type: "agentMessage", status: "inProgress", text: "" };
      entry.items.set(itemId, kept);
    }
    if (kept.type !== "agentMessage") return;
    kept.text = `${kept.text ?? ""}${text}`;
    if (outputLength(entry) > limits.outputChars) {
      kept.text = kept.text.slice(0, Math.max(0, kept.text.length - (outputLength(entry) - limits.outputChars)));
      return appStop(entry, "output_limit");
    }
    changed(entry);
  }

  const outputLength = (entry) => [...entry.items.values()].reduce((sum, kept) => sum + (kept.type === "agentMessage" ? (kept.text ?? "").length : 0), 0);
  const outputOf = (entry) =>
    [...entry.items.values()]
      .filter((kept) => kept.type === "agentMessage" && kept.text)
      .map((kept) => kept.text)
      .join("\n\n");
  // What is kept of the items on record: no file contents, no raw reasoning.
  const itemsOf = (entry) =>
    [...entry.items.values()]
      .filter((kept) => kept.type !== "agentMessage" && kept.type !== "reasoning" && kept.type !== "userMessage")
      .map((kept) =>
        kept.type === "commandExecution"
          ? { id: kept.id, type: kept.type, status: kept.status, command: kept.command, cwd: kept.cwd, exitCode: kept.exitCode ?? null, output: kept.output ?? "" }
          : kept.type === "fileChange"
            ? { id: kept.id, type: kept.type, status: kept.status, files: (kept.changes ?? []).map((change) => ({ path: clip(change?.path, 4_096), kind: typeof change?.kind === "string" ? change.kind : clip(change?.kind?.type, 20) })) }
            : { id: kept.id, type: kept.type, status: kept.status, ...(kept.query ? { query: kept.query } : {}) },
      );

  // The page is told, at most every so often; the file, at most once a second.
  function changed(entry) {
    if (entry.closed) return;
    if (entry.tellTimer === null) {
      entry.tellTimer = timers.setTimeout(() => {
        entry.tellTimer = null;
        if (!entry.closed) emit(entry.sessionId, "progress", { turnId: entry.id });
      }, 50);
    }
    if (entry.saveTimer === null) {
      entry.saveTimer = timers.setTimeout(() => {
        entry.saveTimer = null;
        if (entry.closed) return;
        try {
          book.turnCheckpoint(entry.id, { text: outputOf(entry), items: itemsOf(entry) });
        } catch (error) {
          log(`a checkpoint failed: ${error?.message ?? error}`);
        }
      }, 1_000);
    }
  }

  function completed(entry, turn) {
    const status = turn.status;
    if (status === "completed") return settle(entry, { status: "completed" });
    if (status === "failed") return settle(entry, { status: "failed", reason: "codex_failed", detail: redact(clip(turn.error?.message, 400)) || entry.lastError || null });
    if (status === "interrupted") {
      if (entry.stop?.by === "person") return settle(entry, { status: "cancelled", reason: "stopped_by_person", stopConfirmed: true });
      if (entry.stop?.by === "app") return settle(entry, { status: "interrupted", reason: entry.stop.reason, stopConfirmed: true });
      return settle(entry, { status: "interrupted", reason: "codex_interrupted" });
    }
    return undefined;
  }

  // The app stops a turn: a limit, a fault, or closing.
  function appStop(entry, reason) {
    if (entry.closed || entry.stop) return;
    entry.stop = { by: "app", reason };
    stopTurn(entry);
  }

  // Asks Codex to stop, and waits a bounded time to hear the turn end. If it
  // does not, Codex's process is ended, with what it started, and the turn
  // says that the process ended only once that is seen.
  function stopTurn(entry) {
    for (const name of ["idle", "total"]) disarm(entry, name);
    const end = (stopConfirmed, killed = null) => {
      const processEnded = killed?.ended === true;
      const detail = killed && !processEnded ? unconfirmed(killed.why) : null;
      settle(entry, entry.stop.by === "person" ? { status: "cancelled", reason: killed ? (processEnded ? "stop_not_confirmed" : "process_not_ended") : "stopped_by_person", stopConfirmed, processEnded, detail } : { status: "interrupted", reason: entry.stop.reason, stopConfirmed, processEnded, detail });
    };
    if (!entry.dispatched) return end(null);
    const current = runtime.current();
    if (entry.codexTurnId === null || !current || current.generation !== entry.generation) {
      // There is no turn to name, or no process to ask: the process is ended.
      return killFor(entry).then((killed) => end(false, killed));
    }
    current.rpc.request("turn/interrupt", { threadId: entry.threadId, turnId: entry.codexTurnId }, { timeoutMs: limits.interruptMs }).catch(() => {});
    entry.clocks.stop = timers.setTimeout(() => {
      entry.clocks.stop = null;
      if (entry.closed) return;
      killFor(entry).then((killed) => end(false, killed));
    }, limits.interruptMs);
    return undefined;
  }

  // Ends Codex's process for a turn. While that is seen to, the end of the
  // process is not taken for the turn's end: the turn ends with the result.
  function killFor(entry) {
    entry.killing = true;
    return runtime.kill().catch((error) => ({ ended: false, why: error?.message ?? String(error) }));
  }

  // Writes the end, tells the page, and lets the turn go.
  function settle(entry, outcome) {
    if (entry.closed) return;
    entry.closed = true;
    for (const name of Object.keys(entry.clocks)) disarm(entry, name);
    if (entry.tellTimer !== null) timers.clearTimeout(entry.tellTimer);
    if (entry.saveTimer !== null) timers.clearTimeout(entry.saveTimer);
    // Questions still waiting are not answered: Codex clears them as the turn
    // ends, or its process is gone.
    for (const [approvalId, pending] of entry.pending) {
      timers.clearTimeout(pending.timer);
      runtime.current()?.rpc.forget(pending.serverId);
      try {
        book.decideApproval(approvalId, { status: outcome.processEnded || outcome.status === "unknown" || entry.killing ? "abandoned" : "cleared", decidedBy: "app" });
      } catch (error) {
        log(`a question could not be closed on record: ${error?.message ?? error}`);
      }
    }
    entry.pending.clear();
    let row = null;
    try {
      row = book.finishTurn(entry.id, { ...outcome, text: outputOf(entry), items: itemsOf(entry) });
    } catch (error) {
      log(`the end of a turn could not be recorded: ${error?.stack ?? error}`);
    }
    if (active === entry) active = null;
    emit(entry.sessionId, "turn", { turnId: entry.id, phase: outcome.status, final: true, saved: row !== null, label: row ? describeTurn(row).label : "Not recorded" });
    entry.resolve({ status: outcome.status, reason: outcome.reason ?? null, saved: row !== null, stopConfirmed: outcome.stopConfirmed ?? null, processEnded: outcome.processEnded === true });
  }

  // ---- questions -----------------------------------------------------------------------------
  function serverRequest(generation, message) {
    const current = runtime.current();
    const answerWith = (answer) => current?.generation === generation && current.rpc.answer(message.id, answer);
    if (!active || active.closed || active.generation !== generation || !ofActive(generation, message.params)) {
      // Not a question of the turn that is running. It is not put to anybody.
      const read = readApproval(message, { turn: null, items: new Map(), workspace: "", limits });
      answerWith(read.answers.refuse);
      log(`a question came that belongs to no turn that is running (${message.method}); it was refused`);
      return;
    }
    const entry = active;
    heard(entry);
    const session = book.sessionById(entry.sessionId);
    const read = readApproval(message, { turn: { threadId: entry.threadId, codexTurnId: entry.codexTurnId }, items: entry.items, workspace: entry.workspace, limits });
    const turn = book.turnById(entry.id);
    if (!read.approvable) {
      try {
        book.recordApproval({ session, turn, read, status: "refused", decidedBy: "app", answer: "error" in read.answers.refuse ? "error" : "decline" });
      } catch (error) {
        log(`a refused question could not be recorded: ${error?.message ?? error}`);
      }
      answerWith(read.answers.refuse);
      emit(entry.sessionId, "approval", { turnId: entry.id, status: "refused" });
      return;
    }
    let row;
    try {
      row = book.recordApproval({ session, turn, read, status: "pending" });
    } catch (error) {
      // Not on record, so not asked: no, and the turn is stopped.
      log(`a question could not be recorded: ${error?.message ?? error}`);
      answerWith(read.answers.refuse);
      return appStop(entry, "not_recorded");
    }
    disarm(entry, "idle");
    const pending = { serverId: message.id, read, generation, toldAt: now(), timer: null };
    pending.timer = timers.setTimeout(() => expire(entry, row.id), limits.approvalMs);
    entry.pending.set(row.id, pending);
    emit(entry.sessionId, "approval", { turnId: entry.id, approvalId: row.id, status: "pending" });
    return undefined;
  }

  // Nobody answered in time. No.
  function expire(entry, approvalId) {
    const pending = entry.pending.get(approvalId);
    if (!pending || entry.closed) return;
    entry.pending.delete(approvalId);
    try {
      book.decideApproval(approvalId, { status: "expired", decidedBy: "app", answer: "decline" });
    } catch (error) {
      log(`an expired question could not be recorded: ${error?.message ?? error}`);
    }
    runtime.current()?.generation === pending.generation && runtime.current().rpc.answer(pending.serverId, pending.read.answers.decline);
    heard(entry);
    emit(entry.sessionId, "approval", { turnId: entry.id, approvalId, status: "expired" });
  }

  // Codex says it no longer waits for an answer to one of its questions.
  function resolved(generation, params) {
    if (!active || active.generation !== generation) return;
    const entry = active;
    for (const [approvalId, pending] of entry.pending) {
      if (JSON.stringify(pending.serverId) !== JSON.stringify(params?.requestId)) continue;
      entry.pending.delete(approvalId);
      timers.clearTimeout(pending.timer);
      runtime.current()?.rpc.forget(pending.serverId);
      try {
        book.decideApproval(approvalId, { status: "cleared", decidedBy: "app" });
      } catch (error) {
        log(`a withdrawn question could not be recorded: ${error?.message ?? error}`);
      }
      heard(entry);
      emit(entry.sessionId, "approval", { turnId: entry.id, approvalId, status: "cleared" });
    }
  }

  // The person's answer to one question.
  function decide({ approvalId, decision }) {
    if (decision !== "accept" && decision !== "decline") throw new InputError("An answer is yes (accept) or no (decline).");
    const row = book.approvalById(approvalId);
    if (!row) throw new InputError("That question does not exist.");
    if (row.status !== "pending") return refuse("already_answered", `That question was already answered (${row.status}). Nothing more was sent.`, { status: row.status });
    const entry = active;
    const pending = entry && !entry.closed ? entry.pending.get(approvalId) : null;
    const current = runtime.current();
    if (!pending || !current || current.generation !== pending.generation || !current.rpc.isOpen(pending.serverId)) {
      return refuse("stale", "That question no longer waits for an answer here. Nothing was sent.");
    }
    if (now() - pending.toldAt < limits.approvalVisibleMs) return refuse("too_soon", "That question has not been on screen long enough to be answered. Nothing was sent.");
    // On record first; then written, once.
    entry.pending.delete(approvalId);
    timers.clearTimeout(pending.timer);
    const status = decision === "accept" ? "accepted" : "declined";
    try {
      book.decideApproval(approvalId, { status, decidedBy: "person", answer: decision });
    } catch (error) {
      log(`an answer could not be recorded: ${error?.message ?? error}`);
      current.rpc.answer(pending.serverId, pending.read.answers.decline);
      appStop(entry, "not_recorded");
      return refuse("not_recorded", "Your answer could not be written to the workspace file, so the app said no and stopped the turn.");
    }
    const written = current.rpc.answer(pending.serverId, decision === "accept" ? pending.read.answers.accept : pending.read.answers.decline);
    heard(entry);
    emit(entry.sessionId, "approval", { turnId: entry.id, approvalId, status });
    return { ok: true, status, written };
  }

  // ---- the process ------------------------------------------------------------------------------
  // Told once the process has ended and what it started has been seen to:
  // `treeEnded` says whether all of it was seen to end.
  function processEnded(how) {
    for (const [sessionId, held] of [...attached]) {
      if (held.generation !== how.generation) continue;
      attached.delete(sessionId);
      runtime.release();
      emit(sessionId, "process", { running: false, expected: how.expected });
    }
    if (!active || active.closed || active.generation !== how.generation || active.killing) return;
    const entry = active;
    const processEnded = how.treeEnded === true;
    const detail = processEnded ? null : unconfirmed(how.why);
    if (entry.stop && entry.clocks.stop !== null && entry.clocks.stop !== undefined) {
      // It ended while a stop waited for Codex: the stop is not confirmed.
      return settle(entry, entry.stop.by === "person" ? { status: "cancelled", reason: processEnded ? "stop_not_confirmed" : "process_not_ended", stopConfirmed: false, processEnded, detail } : { status: "interrupted", reason: entry.stop.reason, stopConfirmed: false, processEnded, detail });
    }
    return settle(entry, entry.dispatched ? { status: "unknown", reason: how.fault ? "stream_fault" : "process_ended", processEnded, detail } : { status: "interrupted", reason: "process_ended", processEnded, detail });
  }

  // Asks where Codex's sign-in stands, on the process that is running. Never
  // starts a sign-in and never renews one.
  async function signedIn(entry) {
    const account = await runtime.accountOf(entry);
    if (runtime.simulated) return account.type !== null;
    return account.signedIn && account.requiresOpenaiAuth;
  }

  // Starts the process if it is not running, and checks the sign-in on it.
  async function takeProcess() {
    runtime.hold();
    let entry;
    try {
      entry = await runtime.ensure();
    } catch (error) {
      runtime.release();
      return { ok: false, refusal: refuse("not_started", startFailure(error, redact(error?.message ?? error).slice(0, 300))) };
    }
    let ok = false;
    try {
      ok = await signedIn(entry);
    } catch (error) {
      runtime.release();
      return { ok: false, refusal: refuse("no_account", `Codex did not say where its sign-in stands: ${redact(error?.message ?? error).slice(0, 300)}`) };
    }
    if (!ok) {
      runtime.release();
      if (attached.size === 0) await runtime.stop();
      return { ok: false, refusal: refuse("not_signed_in", "Codex is not signed in with ChatGPT. This version does not start a sign-in, and does not use an API key.") };
    }
    return { ok: true, entry };
  }

  // ---- sessions -------------------------------------------------------------------------------
  async function startSession({ connectionId, title = "Coding session" }) {
    const connection = readyOf(connectionId);
    if (!connection.ok) return refuse("not_ready", connection.message);
    const open = book.openSessionOf(runtime.id);
    if (open) return refuse("session_open", "A coding session is open already. Close it first: this version runs one at a time.", { sessionId: open.id });
    const id = newId("cse");
    let folder;
    try {
      folder = createSessionFolder({ root, sessionId: id, forbidden });
    } catch (error) {
      return refuse("no_folder", `No folder could be made for the session: ${error.message}`);
    }
    const session = book.createSession({ id, connection: connection.connection, runtime, title: clip(title, 120) || "Coding session", workspace: folder.workspace, instance });
    emit(id, "session", { phase: "created" });
    const taken = await takeProcess();
    if (!taken.ok) {
      book.closeSession(id, "codex_not_ready", { actor: "app" });
      emit(id, "session", { phase: "closed" });
      return taken.refusal;
    }
    let threadId;
    let problems = [];
    try {
      const result = await taken.entry.rpc.request("thread/start", { cwd: folder.workspace, ...THREAD_SETTINGS, serviceName: "conclavier", ephemeral: false }, { timeoutMs: limits.callMs });
      threadId = clip(result?.thread?.id, 200);
      if (!threadId) throw new Error("Codex\u{2019}s answer named no thread.");
      // What the thread runs with, as Codex says: checked before anything is given to it.
      problems = checkThreadAnswer(result, { workspace: folder.workspace });
    } catch (error) {
      runtime.release();
      book.closeSession(id, "thread_not_started", { actor: "app" });
      if (attached.size === 0) await runtime.stop();
      emit(id, "session", { phase: "closed" });
      return refuse("thread_not_started", `Codex did not open a thread: ${redact(error?.message ?? error).slice(0, 300)}`);
    }
    if (problems.length > 0) {
      runtime.release();
      book.closeSession(id, "settings_not_confirmed", { actor: "app" });
      if (attached.size === 0) await runtime.stop();
      emit(id, "session", { phase: "closed" });
      return refuse("settings_not_confirmed", `Codex opened a thread that does not run with the settings this app requires, so nothing was given to it and the session was closed: ${redact(problems.slice(0, 6).join("; ")).slice(0, 900)}.`);
    }
    book.sessionThread(id, threadId);
    attached.set(id, { generation: taken.entry.generation, threadId, workspace: folder.workspace });
    emit(id, "session", { phase: "attached" });
    return { ok: true, sessionId: session.id, workspace: folder.workspace };
  }

  // Takes a session up again in a new process, after Codex's process ended or
  // the app was started again. Nothing that was running is given to it again.
  async function resumeSession({ sessionId }) {
    const session = book.sessionById(sessionId);
    if (!session) throw new InputError("That coding session does not exist.");
    if (session.closed_at) return refuse("closed", "That coding session is closed.");
    const held = attached.get(sessionId);
    if (held && runtime.current()?.generation === held.generation) return refuse("attached", "That coding session is running already.");
    if (held && attached.delete(sessionId)) runtime.release();
    if (!session.thread_id) return refuse("no_thread", "Codex never opened a thread for that session, so there is nothing to take up again.");
    const connection = readyOf(session.connection_id);
    if (!connection.ok) return refuse("not_ready", connection.message);
    const folder = checkSessionFolder({ root, sessionId, workspace: session.workspace_path });
    if (!folder.ok) return refuse("folder_changed", `The session\u{2019}s folder is not the one that was made for it: ${folder.why}. It is not given to Codex.`);
    const taken = await takeProcess();
    if (!taken.ok) return taken.refusal;
    try {
      const result = await taken.entry.rpc.request("thread/resume", { threadId: session.thread_id, cwd: folder.workspace, ...THREAD_SETTINGS, excludeTurns: true }, { timeoutMs: limits.callMs });
      if (clip(result?.thread?.id, 200) !== session.thread_id) throw new Error("Codex took up another thread than the one asked for.");
      const problems = checkThreadAnswer(result, { workspace: folder.workspace });
      if (problems.length > 0) throw new Error(`the thread does not run with the settings this app requires: ${problems.slice(0, 6).join("; ")}`);
    } catch (error) {
      runtime.release();
      if (attached.size === 0) await runtime.stop();
      return refuse("not_resumed", `Codex did not take the session up again: ${redact(error?.message ?? error).slice(0, 300)}`);
    }
    book.sessionThread(sessionId, session.thread_id, { resumed: true });
    attached.set(sessionId, { generation: taken.entry.generation, threadId: session.thread_id, workspace: folder.workspace });
    emit(sessionId, "session", { phase: "attached" });
    return { ok: true, sessionId };
  }

  async function closeSession({ sessionId }) {
    const session = book.sessionById(sessionId);
    if (!session) throw new InputError("That coding session does not exist.");
    if (session.closed_at) return refuse("closed", "That coding session is closed already.");
    if (book.openTurnOf(sessionId)) return refuse("turn_open", "A turn is running in this session. Stop it, or wait for it to end, first.");
    book.closeSession(sessionId, "closed_by_person");
    if (attached.delete(sessionId)) runtime.release();
    if (attached.size === 0) await runtime.stop();
    emit(sessionId, "session", { phase: "closed" });
    return { ok: true };
  }

  // ---- turns ------------------------------------------------------------------------------------
  function sendTurn({ sessionId, text }) {
    const session = book.sessionById(sessionId);
    if (!session) throw new InputError("That coding session does not exist.");
    if (session.closed_at) return refuse("closed", "That coding session is closed. Nothing was given to Codex.");
    if (typeof text !== "string" || text.trim() === "") throw new InputError("There is no task to give.");
    if (text.length > limits.inputChars) throw new InputError(`A task may be ${limits.inputChars} characters long.`);
    const held = attached.get(sessionId);
    const current = runtime.current();
    if (!held || !current || current.generation !== held.generation) return refuse("not_running", "Codex is not running for this session. Take it up again first. Nothing was given to Codex.");
    if (active || book.openTurnOf(sessionId)) return refuse("busy", "A turn is running. Stop it, or wait for it to end. Nothing was given to Codex.");
    const account = runtime.account();
    if (account?.changed) return refuse("not_signed_in", "Codex reported that it is no longer signed in with ChatGPT. Nothing was given to Codex.");
    const turn = book.beginTurn({ session, input: text, instance });
    let resolve;
    const entry = {
      id: turn.id,
      sessionId,
      generation: held.generation,
      threadId: held.threadId,
      workspace: held.workspace,
      codexTurnId: null,
      dispatched: false,
      items: new Map(),
      pending: new Map(),
      clocks: {},
      tellTimer: null,
      saveTimer: null,
      stop: null,
      closed: false,
      lastError: null,
    };
    entry.settled = new Promise((done) => {
      resolve = done;
    });
    entry.resolve = resolve;
    active = entry;
    emit(sessionId, "turn", { turnId: turn.id, phase: "queued" });
    // After this returns, so that the caller has the turn's id first.
    Promise.resolve().then(() => dispatch(entry, current, text));
    return { ok: true, turnId: turn.id };
  }

  async function dispatch(entry, current, text) {
    if (entry.closed) return;
    if (entry.stop) return settle(entry, entry.stop.by === "person" ? { status: "cancelled", reason: "stopped_by_person" } : { status: "interrupted", reason: entry.stop.reason });
    try {
      book.turnDispatched(entry.id);
    } catch (error) {
      log(`a turn could not be recorded as given: ${error?.message ?? error}`);
      return settle(entry, { status: "interrupted", reason: "not_recorded" });
    }
    entry.dispatched = true;
    emit(entry.sessionId, "turn", { turnId: entry.id, phase: "dispatched" });
    arm(entry, "idle", limits.idleMs, "idle_timeout");
    arm(entry, "total", limits.turnMs, "turn_timeout");
    let result;
    try {
      result = await current.rpc.request("turn/start", { threadId: entry.threadId, input: [{ type: "text", text }], cwd: entry.workspace, ...TURN_SETTINGS }, { timeoutMs: limits.callMs });
    } catch (error) {
      if (entry.closed) return;
      if (error?.kind === "server") return settle(entry, { status: "failed", reason: "codex_refused", detail: redact(error.message) });
      // Not answered in time, or the process went: whether a turn began is not
      // known, and it cannot be named to stop it. The process is ended.
      const killed = await killFor(entry);
      return settle(entry, { status: "unknown", reason: "process_ended", processEnded: killed.ended === true, detail: killed.ended === true ? null : unconfirmed(killed.why) });
    }
    if (entry.closed) return;
    const codexTurnId = clip(result?.turn?.id, 200);
    if (codexTurnId && entry.codexTurnId === null) started(entry, codexTurnId);
    // A stop that was asked for while turn/start was on its way.
    if (entry.stop && !entry.closed) stopTurn(entry);
  }

  // The person stops the turn of a session.
  function interrupt({ sessionId }) {
    const entry = active;
    if (!entry || entry.sessionId !== sessionId || entry.closed) {
      const open = book.openTurnOf(sessionId);
      return open ? refuse("not_running", "That turn is not running in this app, so there is nothing to stop. It is closed when the app is next started.") : refuse("nothing_running", "No turn is running in that session.");
    }
    if (entry.stop) return { ok: true, already: true };
    try {
      book.turnStopRequested(entry.id);
    } catch (error) {
      log(`a stop could not be recorded: ${error?.message ?? error}`);
    }
    entry.stop = { by: "person", reason: "stopped_by_person" };
    emit(entry.sessionId, "turn", { turnId: entry.id, phase: "stopping" });
    // Not given to Codex yet: dispatch() ends it. Given and not yet named: dispatch() stops it once it is.
    if (!entry.dispatched || entry.codexTurnId === null) return { ok: true };
    stopTurn(entry);
    return { ok: true };
  }

  // ---- for the page ------------------------------------------------------------------------------
  function state({ sessionId = null } = {}) {
    const row = sessionId ? book.sessionById(sessionId) : (book.openSessionOf(runtime.id) ?? book.latestSession(runtime.id));
    if (sessionId && !row) throw new InputError("That coding session does not exist.");
    const view = book.sessionView(row);
    const account = runtime.account();
    const current = runtime.current();
    const live = {
      process: current ? "running" : "stopped",
      attached: row ? attached.has(row.id) && current?.generation === attached.get(row.id).generation : false,
      // What Codex said of the account, in memory: the kind and the plan, never the address.
      account: account ? { type: account.type, planType: account.planType, signedIn: account.signedIn && !account.changed } : null,
      simulated: runtime.simulated === true,
      visibleMs: limits.approvalVisibleMs,
    };
    if (view && active && active.sessionId === view.id) {
      const turn = view.turns.find((candidate) => candidate.id === active.id);
      if (turn) {
        turn.output = outputOf(active);
        turn.items = itemsOf(active);
        turn.stopping = active.stop !== null;
        for (const approval of turn.approvals) {
          const pending = active.pending.get(approval.id);
          if (pending) approval.decidable = true;
        }
      }
    }
    return { session: view, live };
  }

  return {
    instance,
    limits,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    // Closes what an earlier run of the app left open. Call once, at the start.
    recover: () => book.recover(instance),
    startSession,
    resumeSession,
    closeSession,
    sendTurn,
    interrupt,
    decide,
    state,
    // The app is closing: the process is ended, with what it started; then the
    // turn that was running ends on record, saying whether that end was seen.
    // Resolves to the end: { ended, why }.
    async shutdown() {
      const entry = active && !active.closed ? active : null;
      if (entry) {
        entry.stop = entry.stop ?? { by: "app", reason: "app_closing" };
        entry.killing = true;
        for (const name of Object.keys(entry.clocks)) disarm(entry, name);
      }
      attached.clear();
      const killed = await runtime.kill().catch((error) => ({ ended: false, why: error?.message ?? String(error) }));
      if (entry) settle(entry, entry.dispatched ? { status: "interrupted", reason: "app_closing", stopConfirmed: false, processEnded: killed.ended === true, detail: killed.ended === true ? null : unconfirmed(killed.why) } : { status: "interrupted", reason: "app_closing" });
      return killed;
    },
    // For the tests.
    idle: async () => {
      while (active && !active.closed) await active.settled;
    },
    activeTurn: () => (active && !active.closed ? active.id : null),
  };
}
