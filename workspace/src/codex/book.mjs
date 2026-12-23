// The book of coding sessions: every session, turn and approval, written to
// the workspace file, each change one transaction together with its line in
// the ledger.
//
// The host (host.mjs) runs Codex and decides nothing about what is on record;
// this file writes, and knows nothing about running. What it will not do:
//
//   - It never says a turn completed unless the caller says Codex said so.
//   - It never writes an approval as accepted unless the person said yes, and
//     the file itself refuses one that is.
//   - It never writes a credential or an account: Codex keeps its sign-in in
//     its own folder, and what it says of the account stays in memory.
//   - It marks a connection verified only when a turn completed on Codex
//     itself, never on a simulated stand-in.
//
// No Electron in this file: the tests call it with plain Node.

import { approvalLabel, describeTurn, turnCanMove, turnEnded } from "../domain/coding.mjs";
import { redact } from "./process.mjs";
import { isId, newId } from "../store/ids.mjs";

const short = (text, max = 300) => {
  const value = String(text ?? "");
  return value.length > max ? `${value.slice(0, max - 1)}\u{2026}` : value;
};
const parse = (json, fallback) => {
  try {
    return JSON.parse(json);
  } catch {
    return fallback;
  }
};
const quote = (text, max = 160) => `\u{201c}${short(redact(text), max)}\u{201d}`;

export function createCodingBook({ db, records }) {
  const sessionById = (id) => (isId(id, "cse") ? (db.get("SELECT * FROM coding_sessions WHERE id = ?", id) ?? null) : null);
  const turnById = (id) => (isId(id, "ctn") ? (db.get("SELECT * FROM coding_turns WHERE id = ?", id) ?? null) : null);
  const approvalById = (id) => (isId(id, "cap") ? (db.get("SELECT * FROM coding_approvals WHERE id = ?", id) ?? null) : null);
  const openSessionOf = (runtime) => db.get("SELECT * FROM coding_sessions WHERE runtime = ? AND closed_at IS NULL", runtime) ?? null;
  const openTurnOf = (sessionId) => db.get("SELECT * FROM coding_turns WHERE session_id = ? AND ended_at IS NULL", sessionId) ?? null;
  const latestSession = (runtime) => db.get("SELECT * FROM coding_sessions WHERE runtime = ? ORDER BY created_at DESC, rowid DESC LIMIT 1", runtime) ?? null;
  const turnsOf = (sessionId, limit = 50) => db.all("SELECT * FROM (SELECT * FROM coding_turns WHERE session_id = ? ORDER BY seq DESC LIMIT ?) ORDER BY seq", sessionId, limit);
  const approvalsOf = (turnId) => db.all("SELECT * FROM coding_approvals WHERE turn_id = ? ORDER BY created_at, rowid", turnId);
  const pendingOf = (turnId) => db.all("SELECT * FROM coding_approvals WHERE turn_id = ? AND status = 'pending' ORDER BY created_at, rowid", turnId);

  const event = (session, entry) => records.event({ ...entry, subjectId: entry.subjectId ?? session.id, data: { sessionId: session.id, simulated: session.simulated === 1, ...(entry.data ?? {}) } });
  const unreal = (session) => (session.simulated === 1 ? " It is simulated: a test program on this computer answered, not Codex." : "");

  // ---- sessions -----------------------------------------------------------------
  function createSession({ connection, runtime, title, workspace, instance, id = newId("cse") }) {
    records.tx(() => {
      const at = records.iso();
      records.insert("coding_sessions", { id, connection_id: connection.id, runtime: runtime.id, simulated: runtime.simulated === true ? 1 : 0, title, workspace_path: workspace, owner_instance: instance, created_at: at, updated_at: at });
      event(
        { id, simulated: runtime.simulated === true ? 1 : 0 },
        {
          actor: "person",
          type: "coding.session_created",
          summary: `You started a coding session with ${runtime.simulated === true ? "a simulated Codex" : "Codex"}, in a new folder made for it: ${workspace}. Nothing has been given to Codex yet.`,
          data: { connectionId: connection.id, runtime: runtime.id },
        },
      );
    });
    return sessionById(id);
  }

  function sessionThread(id, threadId, { resumed = false } = {}) {
    const session = sessionById(id);
    records.tx(() => {
      const at = records.iso();
      if (!resumed) records.update("coding_sessions", id, { thread_id: threadId, updated_at: at });
      else records.update("coding_sessions", id, { updated_at: at });
      event(session, { actor: session.runtime, type: resumed ? "coding.session_resumed" : "coding.thread_started", summary: `${resumed ? "The session was taken up again in a new Codex process. Nothing that was running before was given to Codex again." : "Codex opened a thread for the session."}${unreal(session)}`, data: { resumed } });
    });
    return sessionById(id);
  }

  function closeSession(id, reason, { actor = "person" } = {}) {
    const session = sessionById(id);
    if (!session || session.closed_at) return session;
    records.tx(() => {
      const at = records.iso();
      records.update("coding_sessions", id, { closed_at: at, close_reason: reason, updated_at: at });
      event(session, { actor, type: "coding.session_closed", summary: `The coding session was closed (${reason.replaceAll("_", " ")}). Its folder stays on this computer: ${session.workspace_path}.`, data: { reason } });
    });
    return sessionById(id);
  }

  // ---- turns --------------------------------------------------------------------------
  function beginTurn({ session, input, instance }) {
    const id = newId("ctn");
    records.tx(() => {
      const at = records.iso();
      const seq = db.get("SELECT coalesce(max(seq), 0) + 1 AS n FROM coding_turns WHERE session_id = ?", session.id).n;
      records.insert("coding_turns", { id, session_id: session.id, seq, input, owner_instance: instance, status: "queued", created_at: at });
      records.update("coding_sessions", session.id, { updated_at: at });
      event(session, { actor: "person", type: "coding.turn_given", subjectId: id, summary: `You gave Codex a task (${input.length} characters). It has not been given to Codex yet.`, data: { turnId: id, characters: input.length } });
    });
    return turnById(id);
  }

  function move(turn, to) {
    if (!turnCanMove(turn.status, to)) throw new Error(`A coding turn cannot go from ${turn.status} to ${to}.`);
  }

  function turnDispatched(id) {
    const turn = turnById(id);
    move(turn, "dispatched");
    const session = sessionById(turn.session_id);
    records.tx(() => {
      records.update("coding_turns", id, { status: "dispatched", dispatched_at: records.iso() });
      event(session, { actor: "app", type: "coding.turn_dispatched", subjectId: id, summary: `The task was given to ${session.simulated === 1 ? "the simulated Codex" : "Codex"}.${unreal(session)}`, data: { turnId: id } });
    });
    return turnById(id);
  }

  function turnStarted(id, codexTurnId) {
    const turn = turnById(id);
    move(turn, "running");
    const session = sessionById(turn.session_id);
    records.tx(() => {
      records.update("coding_turns", id, { status: "running", started_at: records.iso(), codex_turn_id: codexTurnId });
      event(session, { actor: session.runtime, type: "coding.turn_started", subjectId: id, summary: "Codex said the turn started. It is not complete.", data: { turnId: id } });
    });
    return turnById(id);
  }

  // What has arrived so far, kept so that a program that dies leaves it. Not
  // an action of anybody's, so it leaves no line in the ledger.
  function turnCheckpoint(id, { text, items }) {
    db.run("UPDATE coding_turns SET output_text = ?, items_json = ? WHERE id = ? AND ended_at IS NULL", text, JSON.stringify(items), id);
  }

  function turnStopRequested(id) {
    const turn = turnById(id);
    if (!turn || turnEnded(turn.status) || turn.stop_requested_at) return turn;
    const session = sessionById(turn.session_id);
    records.tx(() => {
      records.update("coding_turns", id, { stop_requested_at: records.iso() });
      event(session, { actor: "person", type: "coding.turn_stop_requested", subjectId: id, summary: "You asked for the turn to be stopped.", data: { turnId: id } });
    });
    return turnById(id);
  }

  // The one way a turn ends.
  function finishTurn(id, { status, reason = null, detail = null, text = null, items = null, stopConfirmed = null, processEnded = false, recovered = false }) {
    const turn = turnById(id);
    if (!turnEnded(status)) throw new Error(`"${status}" is not a way a coding turn ends.`);
    move(turn, status);
    const session = sessionById(turn.session_id);
    records.tx(() => {
      const at = records.iso();
      records.update("coding_turns", id, {
        status,
        reason,
        detail: detail === null ? null : short(redact(detail), 400),
        output_text: text ?? turn.output_text,
        items_json: items === null ? turn.items_json : JSON.stringify(items),
        stop_confirmed: stopConfirmed === null ? null : stopConfirmed ? 1 : 0,
        process_ended: processEnded ? 1 : 0,
        ended_at: at,
      });
      records.update("coding_sessions", session.id, { updated_at: at });
      const ended = turnById(id);
      const said = describeTurn(ended);
      // Verified: a turn completed on Codex itself. Never on a stand-in.
      if (status === "completed" && session.simulated === 0) {
        const connection = records.byId("connections", session.connection_id);
        if (connection && !connection.verified_at) {
          records.update("connections", connection.id, { verified_at: at, updated_at: at });
          records.event({ actor: session.runtime, type: "connection.verified", subjectId: connection.id, summary: `A coding turn completed on \u{201c}${connection.label}\u{201d}. The connection is verified.`, data: { turnId: id, sessionId: session.id } });
        }
      }
      event(session, {
        actor: recovered || status === "interrupted" ? "app" : status === "cancelled" ? "person" : session.runtime,
        type: recovered ? "coding.turn_closed_after_restart" : "coding.turn_ended",
        subjectId: id,
        summary: short(`${recovered ? "A turn that was open when the app last stopped was closed" : "The turn ended"}: ${said.label.toLowerCase()}. ${said.sentence}${unreal(session)}`, 600),
        data: { turnId: id, status, reason, stopConfirmed: ended.stop_confirmed, processEnded: ended.process_ended === 1, sent: said.sent },
      });
    });
    return turnById(id);
  }

  // ---- approvals -------------------------------------------------------------------------
  // What Codex asked, as it was read (approvals.mjs). Pending if the person is
  // to be asked; refused, with the reason, if the app said no by itself.
  function recordApproval({ session, turn, read, status, decidedBy = null, answer = null }) {
    const id = newId("cap");
    const what = describeSubject(read.kind, read.subject);
    records.tx(() => {
      const at = records.iso();
      records.insert("coding_approvals", {
        id,
        session_id: session.id,
        turn_id: turn.id,
        method: read.method,
        kind: read.kind,
        item_id: read.itemId,
        subject_json: JSON.stringify(read.subject),
        fingerprint: read.fingerprint,
        status,
        reason: read.refusal,
        decided_by: decidedBy,
        answer,
        created_at: at,
        decided_at: status === "pending" ? null : at,
      });
      event(session, {
        actor: status === "pending" ? session.runtime : "app",
        type: status === "pending" ? "coding.approval_asked" : "coding.approval_refused",
        subjectId: id,
        summary: short(status === "pending" ? `Codex asked to ${what}. Waiting for you.` : `Codex asked to ${what}. The app refused it without asking you: ${read.refusal}`, 600),
        data: { approvalId: id, turnId: turn.id, kind: read.kind, fingerprint: read.fingerprint, status },
      });
    });
    return approvalById(id);
  }

  // How a pending approval ended. Once.
  function decideApproval(id, { status, decidedBy, answer = null, reason = null }) {
    const approval = approvalById(id);
    if (!approval || approval.status !== "pending") throw new Error("That approval is not waiting for an answer.");
    const session = sessionById(approval.session_id);
    const words = {
      accepted: "You allowed it, once.",
      declined: "You declined it.",
      expired: "Nobody answered in time, so the app declined it.",
      cleared: "Codex withdrew the question before it was answered. Nothing was answered.",
      abandoned: "It was never answered: the process that asked is gone.",
      refused: `The app refused it: ${reason}`,
    };
    records.tx(() => {
      records.update("coding_approvals", id, { status, decided_by: decidedBy, answer, reason: reason ?? approval.reason, decided_at: records.iso() });
      event(session, { actor: decidedBy ?? "app", type: `coding.approval_${status}`, subjectId: id, summary: words[status] ?? status, data: { approvalId: id, turnId: approval.turn_id, fingerprint: approval.fingerprint, answer } });
    });
    return approvalById(id);
  }

  // ---- the start of the app ----------------------------------------------------------------
  // A turn that is still open belongs to a run of the app that is gone. One
  // that was never given to Codex was not sent; one that was ended in a way
  // nobody saw. Neither is given to Codex again. A question that waited is
  // never answered.
  function recover(instance) {
    const closed = [];
    for (const turn of db.all("SELECT * FROM coding_turns WHERE ended_at IS NULL ORDER BY created_at")) {
      if (turn.owner_instance === instance) continue;
      for (const approval of pendingOf(turn.id)) decideApproval(approval.id, { status: "abandoned", decidedBy: "app" });
      const sent = turn.dispatched_at !== null;
      closed.push(finishTurn(turn.id, { status: sent ? "unknown" : "interrupted", reason: sent ? "app_stopped" : "app_stopped_before_sending", recovered: true }));
    }
    return closed;
  }

  // ---- for the page ---------------------------------------------------------------------------
  function approvalView(row) {
    return { id: row.id, kind: row.kind, status: row.status, label: approvalLabel(row.status), reason: row.reason, subject: parse(row.subject_json, {}), answer: row.answer, at: row.decided_at ?? row.created_at };
  }
  function turnView(row) {
    const said = describeTurn(row);
    return {
      id: row.id,
      seq: row.seq,
      input: row.input,
      status: row.status,
      open: !turnEnded(row.status),
      label: said.label,
      sentence: said.sentence,
      sent: said.sent,
      output: row.output_text,
      items: parse(row.items_json, []),
      stopRequested: row.stop_requested_at !== null,
      approvals: approvalsOf(row.id).map(approvalView),
      at: row.ended_at ?? row.created_at,
    };
  }
  function sessionView(row) {
    if (!row) return null;
    return { id: row.id, title: row.title, runtime: row.runtime, connectionId: row.connection_id, simulated: row.simulated === 1, workspace: row.workspace_path, threadStarted: row.thread_id !== null, open: row.closed_at === null, closeReason: row.close_reason, createdAt: row.created_at, turns: turnsOf(row.id).map(turnView) };
  }

  return { sessionById, turnById, approvalById, openSessionOf, openTurnOf, latestSession, turnsOf, approvalsOf, pendingOf, createSession, sessionThread, closeSession, beginTurn, turnDispatched, turnStarted, turnCheckpoint, turnStopRequested, finishTurn, recordApproval, decideApproval, recover, sessionView, turnView, approvalView };
}

// What an approval asks, in a few words, for the ledger.
export function describeSubject(kind, subject) {
  switch (kind) {
    case "command":
      return `run the command ${quote(subject.command)} in ${subject.cwd ?? "a folder it did not name"}`;
    case "file_change": {
      const changes = subject.changes ?? [];
      return changes.length === 0 ? "change files it did not show" : `change ${changes.length === 1 ? "a file" : `${changes.length} files`}: ${changes.map((change) => `${change.kind} ${change.path}`).join(", ")}`;
    }
    case "network":
      return `reach ${subject.host ?? "a host"} over ${subject.protocol ?? "the network"}`;
    case "permissions":
      return "be given more filesystem or network access";
    case "user_input":
      return "have a tool's question answered";
    case "elicitation":
      return `have a request of the MCP server ${subject.server ?? ""} answered`;
    default:
      return `have ${quote(subject.method ?? "a request")} answered`;
  }
}
