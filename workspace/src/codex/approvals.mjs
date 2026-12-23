// What Codex asks in the middle of a turn, read into something that can be
// shown whole and answered for exactly what it is.
//
// Every request the app-server sends is read here into:
//
//   kind        command, file_change, network, permissions, user_input,
//               elicitation or other (domain/coding.mjs)
//   subject     what is asked, as it will be shown: the command and the folder
//               it runs in, every change to every file with its whole diff,
//               the host, the permissions
//   fingerprint the SHA-256 of the method, the thread, the turn, the item, the
//               approval and the subject. A yes is a yes to this and nothing else
//   approvable  whether the person can be asked at all
//   refusal     why not, when not
//   answers     what is written back for a yes, for a no, and for the app's
//               own refusal
//
// Only a file change, inside the session's folder, shown whole, of the turn
// that is running, can be put to the person. A command never is: Codex runs
// the commands its sandbox allows without asking, so a command it asks about
// is one it wants to run with more than that, and the app refuses it. Every
// refusal is shown, with what was asked. The only yes ever written back is
// "accept": once, for this one request. Never "for the session", never a rule
// that would let the next one through.
//
// The answers were checked against the protocol source of the Codex version
// installed here (0.163.0, codex-rs/app-server-protocol and
// codex-rs/app-server/src/bespoke_event_handling.rs): an error in answer to an
// approval is taken as declined, to a permission request as nothing granted,
// and to a question as no answer.

import { createHash } from "node:crypto";
import { insideWorkspace } from "./workspace.mjs";

const COMMAND = "item/commandExecution/requestApproval";
const FILE_CHANGE = "item/fileChange/requestApproval";
const PERMISSIONS = "item/permissions/requestApproval";
const USER_INPUT = "item/tool/requestUserInput";
const ELICITATION = "mcpServer/elicitation/request";

const text = (value, max) => (typeof value === "string" ? value.slice(0, max) : null);
const bounded = (value, max = 2_000) => {
  try {
    const json = JSON.stringify(value ?? null);
    return json.length > max ? `${json.slice(0, max - 1)}\u{2026}` : json;
  } catch {
    return "null";
  }
};

const DECLINE = { result: { decision: "decline" } };
const ACCEPT = { result: { decision: "accept" } };
const REFUSE_ERROR = { error: { code: -32601, message: "Conclavier does not answer this request. Nothing is granted." } };

export function fingerprintOf(parts) {
  return createHash("sha256").update(JSON.stringify(parts), "utf8").digest("hex");
}

// `request` is { id, method, params } from the app-server. `turn` is the turn
// that is running: { threadId, codexTurnId }. `items` the items of that turn
// seen so far, by id. `workspace` the real path of the session's folder.
export function readApproval(request, { turn, items, workspace, limits }) {
  const p = request.params ?? {};
  const refuse = (kind, why, subject, answers = { refuse: kind === "command" || kind === "file_change" || kind === "network" ? DECLINE : REFUSE_ERROR }) => finish(kind, subject, why, answers);
  function finish(kind, subject, refusal, answers) {
    const itemId = text(p.itemId, 200);
    const fingerprint = fingerprintOf({ method: request.method, threadId: text(p.threadId, 200), turnId: text(p.turnId, 200), itemId, approvalId: text(p.approvalId, 200), kind, subject });
    return { kind, method: request.method, itemId, subject, fingerprint, approvable: refusal === null, refusal, answers: refusal === null ? { accept: ACCEPT, decline: DECLINE, refuse: DECLINE } : answers };
  }
  // A question for another thread or another turn is not one of this turn's.
  const ofThisTurn = turn && p.threadId === turn.threadId && p.turnId === turn.codexTurnId;

  if (request.method === COMMAND) {
    const item = items.get(p.itemId) ?? null;
    const command = text(p.command ?? item?.command, limits.itemTextChars + 1);
    const cwdNamed = text(p.cwd ?? item?.cwd, 4_096);
    if (p.networkApprovalContext && typeof p.networkApprovalContext === "object") {
      const subject = { host: text(p.networkApprovalContext.host, 300), protocol: text(p.networkApprovalContext.protocol, 40), command, reason: text(p.reason, 1_000) };
      return refuse("network", "This version grants no network access.", subject);
    }
    const subject = { command, cwd: cwdNamed, reason: text(p.reason, 1_000), proposesLastingRule: Boolean(p.proposedExecpolicyAmendment || p.proposedNetworkPolicyAmendments) };
    if (!ofThisTurn) return refuse("command", "It is not a question of the turn that is running.", subject);
    if (p.kind !== undefined && p.kind !== "command") return refuse("command", "It asks to type into a program that is already running, which this version does not allow.", subject);
    if (p.additionalPermissions) return refuse("command", "It asks for more access than the sandbox gives, which this version does not grant.", subject);
    if (!command) return refuse("command", "It does not say which command.", subject);
    if (command.length > limits.itemTextChars) return refuse("command", "The command is too long to be shown whole.", { ...subject, command: `${command.slice(0, 500)}\u{2026}` });
    if (!cwdNamed) return refuse("command", "It does not say in which folder the command runs.", subject);
    const where = insideWorkspace(workspace, cwdNamed);
    if (!where.ok) return refuse("command", `The command would run ${where.why}.`, subject);
    // A command the sandbox allows runs without a question. One that asks is
    // asking to run with more than the sandbox gives (an escalation), which
    // this version never grants: refused, whatever it is.
    return refuse("command", "It asks to run a command with more than Codex\u{2019}s sandbox allows. This version runs commands only inside the sandbox, so it never allows that.", { ...subject, cwd: where.path });
  }

  if (request.method === FILE_CHANGE) {
    const item = items.get(p.itemId) ?? null;
    const subject = { reason: text(p.reason, 1_000), changes: [] };
    if (!ofThisTurn) return refuse("file_change", "It is not a question of the turn that is running.", subject);
    if (p.grantRoot !== undefined && p.grantRoot !== null) return refuse("file_change", "It asks for lasting leave to write under a folder, which this version does not grant.", { ...subject, grantRoot: text(String(p.grantRoot), 4_096) });
    if (!item || item.type !== "fileChange" || !Array.isArray(item.changes) || item.changes.length === 0) return refuse("file_change", "The changes were not shown before the question, so there is nothing whole to say yes to.", subject);
    if (item.changes.length > 50) return refuse("file_change", "It changes too many files to be shown whole.", subject);
    for (const change of item.changes) {
      const kind = typeof change?.kind === "string" ? change.kind : change?.kind?.type;
      const movedTo = change?.kind?.move_path ?? change?.kind?.movePath ?? null;
      const diff = typeof change?.diff === "string" ? change.diff : null;
      const shown = { path: text(change?.path, 4_096), kind: ["add", "delete", "update"].includes(kind) ? kind : String(kind ?? "?").slice(0, 20), movePath: movedTo ? text(String(movedTo), 4_096) : null, diff: diff === null ? null : diff.slice(0, limits.diffChars) };
      subject.changes.push(shown);
      if (!["add", "delete", "update"].includes(kind)) return refuse("file_change", "A change is of a kind this version does not know.", subject);
      if (diff === null || diff.length > limits.diffChars) return refuse("file_change", "A change is too large to be shown whole.", subject);
      const where = insideWorkspace(workspace, change.path);
      if (!where.ok) return refuse("file_change", `A change is to a file ${where.why}.`, subject);
      shown.path = where.path;
      if (movedTo) {
        const to = insideWorkspace(workspace, String(movedTo));
        if (!to.ok) return refuse("file_change", `A change moves a file ${to.why}.`, subject);
        shown.movePath = to.path;
      }
    }
    return finish("file_change", subject, null);
  }

  if (request.method === PERMISSIONS) {
    return refuse("permissions", "This version grants no further filesystem or network access.", { cwd: text(p.cwd, 4_096), reason: text(p.reason, 1_000), asked: bounded(p.permissions) });
  }
  if (request.method === USER_INPUT) {
    return refuse("user_input", "This version does not answer a tool\u{2019}s questions.", { asked: bounded(p.questions ?? p) });
  }
  if (request.method === ELICITATION) {
    return refuse("elicitation", "This version does not answer an MCP server\u{2019}s requests.", { server: text(p.serverName, 200), mode: text(p.mode, 40), message: text(p.message, 1_000), url: text(p.url, 2_000) }, { refuse: { result: { action: "decline", content: null } } });
  }
  return refuse("other", `This version does not answer \u{201c}${request.method}\u{201d}.`, { method: request.method });
}
