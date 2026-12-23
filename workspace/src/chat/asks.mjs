// Questions an AI of a chat puts to the person (H6, What the AIs may use,
// D265): a press on a website that may spend, send, publish or delete, and
// a file outside the chat's folder. As in a lead's run (D188):
//
//   - It is put to the person on a card in the chat, answered by a real
//     press after a second on screen, once. Nothing else answers it: not an
//     AI, not a rule, not a timer that says yes.
//   - Nobody answering within ten minutes is a no, said by the app.
//   - An answer that ends, an app that stops: the question is withdrawn.
//   - Every question and its answer are kept (chat_asks, never changed once
//     decided, never deleted) with a line in the ledger.

import { InputError } from "../domain/validate.mjs";
import { isId, newId } from "../store/ids.mjs";

export const ASK_MS = 10 * 60_000;

export function createChatAsks({ db, records, timers = { setTimeout, clearTimeout }, tell = () => {} }) {
  const waiting = new Map();

  function words(row, subject) {
    if (row.kind === "site_press") return `${row.who} wants to press \u{201c}${subject.element}\u{201d} on ${subject.site}`;
    if (row.kind === "program_call") return `${row.who} wants to use \u{201c}${subject.tool}\u{201d} of ${subject.program}`;
    return `${row.who} wants to ${subject.action === "read" ? "read" : "change"} ${subject.paths?.length === 1 ? "a file" : `${subject.paths?.length ?? 0} files`} outside this chat\u{2019}s folder`;
  }

  // Puts a question to the person. Resolves with their answer, once.
  function ask({ conversationId, requestId = null, who, kind, subject }) {
    const id = newId("ask");
    const row = { id, conversation_id: conversationId, request_id: requestId, who: String(who).slice(0, 60), kind, subject_json: JSON.stringify(subject), state: "open", created_at: records.iso() };
    records.tx(() => {
      records.insert("chat_asks", row);
      records.event({ type: "chat.asked", conversationId, subjectId: id, summary: `${words(row, subject)}. You were asked.`, data: { askId: id, requestId, kind, subject: kind === "program_call" ? { ...subject, sends: undefined } : subject } });
    });
    tell(conversationId);
    return new Promise((resolve) => {
      const timer = timers.setTimeout(() => decide(id, "refused", "app", "Nobody answered within ten minutes, so the app said no."), ASK_MS);
      timer?.unref?.();
      waiting.set(id, { resolve, timer, requestId });
    });
  }

  function decide(id, state, by, reason = null) {
    const row = db.get("SELECT * FROM chat_asks WHERE id = ?", id);
    if (!row || row.state !== "open") return false;
    const subject = JSON.parse(row.subject_json);
    records.tx(() => {
      records.update("chat_asks", id, { state, decided_by: by, reason, decided_at: records.iso() });
      records.event({
        type: "chat.ask_answered",
        conversationId: row.conversation_id,
        subjectId: id,
        summary: state === "allowed" ? `You allowed it once: ${words(row, subject)}.` : state === "withdrawn" ? `Withdrawn, as the answer ended: ${words(row, subject)}.` : `${by === "person" ? "You" : "The app"} said no: ${words(row, subject)}.${reason ? ` ${reason}` : ""}`,
        data: { askId: id, state, by },
      });
    });
    const held = waiting.get(id);
    if (held) {
      timers.clearTimeout(held.timer);
      waiting.delete(id);
      held.resolve(state === "allowed" ? { allow: true } : { allow: false, why: state === "withdrawn" ? "The answer ended." : by === "person" ? "The person said no." : (reason ?? "The app said no.") });
    }
    tell(row.conversation_id);
    return true;
  }

  // The person's press on a card.
  function answer({ askId, allow }) {
    if (!isId(askId, "ask") || typeof allow !== "boolean") throw new InputError("That is not an answer to a question of a chat.");
    const row = db.get("SELECT * FROM chat_asks WHERE id = ?", askId);
    if (!row) throw new InputError("That question does not exist.");
    if (row.state !== "open") return { ok: false, code: "already_decided", message: "That question was already answered." };
    if (!waiting.has(askId)) {
      decide(askId, "withdrawn", "app", "Nobody is waiting for that answer any more.");
      return { ok: false, code: "not_waiting", message: "Nobody is waiting for that answer any more." };
    }
    decide(askId, allow ? "allowed" : "refused", "person");
    return { ok: true };
  }

  // The questions of an answer that ended are withdrawn.
  function withdraw(requestId) {
    for (const [id, held] of [...waiting]) if (held.requestId === requestId) decide(id, "withdrawn", "app");
  }

  // At the start of the app: a question left open by a run of the app that
  // is gone is withdrawn. Nobody is waiting for it.
  function recover() {
    for (const row of db.all("SELECT id FROM chat_asks WHERE state = 'open'")) if (!waiting.has(row.id)) decide(row.id, "withdrawn", "app", "The app stopped.");
  }

  // The questions of a chat the page shows: those still open, and those
  // answered in the last minute, so a press is seen to have landed.
  function ofChat(conversationId, now = Date.now()) {
    return db
      .all("SELECT * FROM chat_asks WHERE conversation_id = ? AND (state = 'open' OR decided_at > ?) ORDER BY created_at", conversationId, new Date(now - 60_000).toISOString())
      .map((row) => ({ id: row.id, requestId: row.request_id, kind: row.kind, who: row.who, state: row.state, subject: JSON.parse(row.subject_json), createdAt: row.created_at, decidedBy: row.decided_by, reason: row.reason }));
  }

  return { ask, answer, withdraw, recover, ofChat };
}
