// The brainstorm's own part in the main process (H8, D358): it asks the AIs
// of a discussion in turn, until none has anything new, four rounds have
// passed, or the person says or presses something. Then one of them writes
// down where they stand.
//
//   - It starts nothing by itself: a discussion begins with a message of the
//     person's, to two AIs or more, while Discuss is on.
//   - One turn at a time after the first round, each a request on record
//     with every limit any request has. A turn that failed is not sent again.
//   - The person's own message always goes first: when one waits, no further
//     turn is asked, and the waiting message is what they read next.
//   - A closed app ends it. Nothing is taken up again by itself.

import { ROUND_TEXT, nextTurn, readStand, standText } from "../domain/brainstorm.mjs";
import { BRIEF_FIX_TEXT, briefCheckText, foundNothing } from "../domain/brief.mjs";
import { InputError } from "../domain/validate.mjs";

export function createTalks({ db, records, talks, book, host, queue, limits = host.limits, decidedOf = () => [], aisOf = () => [], onChange = () => {}, onDone = () => {}, log = () => {} }) {
  let closed = false;
  const tell = (talk) => onChange(talk.conversation_id);

  function ended(talk, last) {
    tell(talk);
    if (last) onDone({ talk, requestId: last });
  }

  // A turn, handed to the host. A refusal ends the discussion and says why.
  function ask(talk, turn, more = {}) {
    let made;
    try {
      made = host.startTalk({ talkId: talk.id, ...turn, ...more });
    } catch (error) {
      made = { ok: false, message: error?.message ?? String(error) };
    }
    if (made.ok) tell(talk);
    return made;
  }

  function askStand(talk) {
    const requests = talks.requestsOf(talk.id);
    const failed = new Set(requests.filter((request) => request.ended_at !== null && request.status !== "completed").map((request) => request.participant_id));
    const able = talks.seatsOf(talk).filter((seat) => !failed.has(seat));
    const last = talks.lastWriter(talk.conversation_id);
    // Another than last time; Claude or whoever sits last at the first one.
    const order = [...able].reverse();
    const from = order.indexOf(last);
    const writers = [...order.slice(from + 1), ...order.slice(0, from + 1)];
    const conversation = records.byId("conversations", talk.conversation_id);
    const names = aisOf(conversation);
    let made = { ok: false, message: "Nobody can write it now." };
    for (const seatId of writers) {
      made = ask(talk, { seatId, kind: "stand", round: 0, words: standText(names.length ? names : talks.seatsOf(talk).map(talks.nameOf)) });
      if (made.ok) break;
    }
    if (!made.ok) {
      log(`where they stand could not be asked: ${made.message}`);
      ended(talks.result(talk, null), requests.at(-1)?.id ?? null);
    }
    return made;
  }

  function over(talk, outcome, reason = null) {
    const summing = outcome === "settled" || outcome === "limit";
    const now = talks.end(talk, { outcome, reason, summing });
    if (summing) return askStand(now);
    return ended(now, talks.requestsOf(talk.id).at(-1)?.id ?? null);
  }

  // The summary came: read, and kept for the card. One that cannot be read is
  // shown as the plain answer it is.
  function readSummary(talk, request) {
    let read = null;
    if (request.status === "completed" && request.reply_message_id) {
      const row = db.get("SELECT body, meta_json FROM messages WHERE id = ?", request.reply_message_id);
      const conversation = records.byId("conversations", talk.conversation_id);
      read = readStand(row?.body, [...new Set([...aisOf(conversation), ...talks.seatsOf(talk).map(talks.nameOf)])]);
      if (!read && row) db.run("UPDATE messages SET meta_json = json_set(meta_json, '$.internal', json('false')) WHERE id = ?", request.reply_message_id);
    }
    ended(talks.result(talk, read), request.id);
  }

  // A brief of a brainstorm (D358): one AI writes it, another compares it with
  // the chat, and the writer corrects it once where something was found. The
  // person reads it on its page; nothing starts by itself.
  function stepBrief(given, requests) {
    let talk = given;
    const last = requests.at(-1);
    if (!last) return;
    if (talk.state === "done") {
      if (!(talk.outcome === "failed" && last.talk_kind === "brief" && last.retry_of && last.status === "completed")) return;
      talk = talks.reopen(talk);
    }
    const finish = (value, outcome = "settled", reason = null) => ended(talks.end(talk, { outcome, reason, value }), last.id);
    const complete = last.status === "completed";
    const textOf = (request) => db.get("SELECT body FROM messages WHERE id = ?", request.reply_message_id)?.body ?? "";
    const conversation = records.byId("conversations", talk.conversation_id);
    if (last.status === "cancelled") return finish(null, "stopped");
    if (last.talk_kind === "brief") {
      if (!complete) return finish(null, "failed", "The brief was not finished.");
      const others = (book.sendState(conversation, limits).members ?? []).filter((member) => member.canRun && member.seat.id !== last.participant_id);
      const words = briefCheckText({ decided: decidedOf(conversation), brief: textOf(last) });
      for (const other of others) if (ask(talk, { seatId: other.seat.id, kind: "brief_check", round: 0, words, skip: [last.reply_message_id] }).ok) return;
      return finish({ by: null });
    }
    if (last.talk_kind === "brief_check") {
      const by = talks.nameOf(last.participant_id);
      if (!complete) return finish({ by, failed: true });
      const found = textOf(last).trim();
      if (foundNothing(found)) return finish({ by, found: null });
      const writer = requests.find((request) => request.talk_kind === "brief");
      if (ask(talk, { seatId: writer.participant_id, kind: "brief_fix", round: 0, words: `${BRIEF_FIX_TEXT}\n\n${found}` }).ok) return;
      return finish({ by, found, fixed: false });
    }
    const check = requests.find((request) => request.talk_kind === "brief_check");
    return finish({ by: check ? talks.nameOf(check.participant_id) : null, found: check ? textOf(check).trim() : null, fixed: complete });
  }

  // What comes next in a discussion, worked out from its records each time.
  function step(talkId) {
    if (closed) return;
    let talk = talks.byId(talkId);
    if (!talk) return;
    const requests = talks.requestsOf(talk.id);
    if (requests.some((request) => request.ended_at === null)) return;
    if (talk.kind === "brief") return stepBrief(talk, requests);
    const last = requests.at(-1);
    if (talk.state === "summing") {
      if (last?.talk_kind === "stand") readSummary(talk, last);
      return;
    }
    if (talk.state === "done") {
      // An answer of the first round, asked again by the person, is there now.
      const redone = talk.outcome === "failed" && last?.retry_of && last.talk_round === 1 && last.status === "completed" && requests.every((request) => request.talk_round === 1);
      if (!redone) return;
      talk = talks.reopen(talk);
    }
    const newest = db.get("SELECT id FROM messages WHERE conversation_id = ? AND author_kind = 'person' ORDER BY seq DESC LIMIT 1", talk.conversation_id)?.id;
    const waiting = queue?.view(talk.conversation_id)[0];
    if (newest !== talk.message_id || (waiting && !waiting.held)) return over(talk, "answered");
    if (requests.some((request) => request.status === "cancelled")) return over(talk, "stopped");
    // The person turned Discuss off meanwhile: no further turn is asked.
    if (records.byId("conversations", talk.conversation_id)?.discuss !== 1) return over(talk, "stopped");
    // One that cannot be asked now, at its limit for example, is passed over
    // like one that failed: the others go on where two are left.
    const turns = talks.turnsOf(talk.id);
    let refused = null;
    let next = null;
    for (;;) {
      next = nextTurn({ seats: talks.seatsOf(talk), turns, max: talk.max_rounds });
      if (next.over) break;
      const made = ask(talk, { seatId: next.seat, kind: "answer", round: next.round, words: ROUND_TEXT, tools: true });
      if (made.ok) return;
      if (made.code !== "not_available") return over(talk, "failed", `Stopped \u{b7} ${made.message}`);
      refused = made.message;
      turns.push({ seat: next.seat, round: next.round, state: "failed" });
    }
    if (next.over === "failed") {
      if (refused) return over(talk, "failed", `Stopped \u{b7} ${refused}`);
      const out = [...new Set(turns.filter((turn) => turn.state === "failed").map((turn) => talks.nameOf(turn.seat)))];
      return over(talk, "failed", out.length ? `Stopped \u{b7} ${out.join(" and ")} did not finish an answer` : "Stopped \u{b7} it takes two to talk");
    }
    return over(talk, next.over);
  }

  const talkOf = (conversationId) => talks.going(conversationId);

  return {
    step,
    // The person presses Stop here: the turn that is being written ends, and
    // no other is asked. What it wrote so far stays in the chat.
    async stop({ conversationId }) {
      const talk = talkOf(conversationId);
      if (!talk || talk.kind !== "discussion") return { ok: false, code: "not_talking", message: "They have already stopped." };
      if (talk.state === "talking") talks.end(talk, { outcome: "stopped" });
      await host.cancelAll({ conversationId });
      const now = talks.byId(talk.id);
      ended(now, talks.requestsOf(talk.id).at(-1)?.id ?? null);
      return { ok: true };
    },
    // The person asks where they stand after a discussion that ended early.
    stand({ messageId }) {
      const talk = talks.ofMessage(messageId);
      if (!talk || talk.kind !== "discussion" || talk.state !== "done" || talk.result_json) throw new InputError("There is nothing to sum up there.");
      if (book.openOf(talk.conversation_id)) return { ok: false, code: "busy", message: "An answer is still coming in this chat." };
      records.update("talks", talk.id, { state: "summing", ended_at: null });
      const made = askStand(talks.byId(talk.id));
      return made.ok ? { ok: true } : { ok: false, code: made.code ?? "refused", message: made.message };
    },
    recover: () => talks.recover(host.instance),
    watch() {
      const off = host.subscribe((event) => {
        if (event.final !== true || closed) return;
        const row = db.get("SELECT talk_id FROM requests WHERE id = ?", event.requestId);
        if (!row?.talk_id) return;
        // After everyone who listens has heard of it. The app may have closed
        // meanwhile, and its workspace with it (D366).
        setTimeout(() => {
          if (closed) return;
          try {
            step(row.talk_id);
          } catch (error) {
            log(`a discussion broke off: ${error?.message ?? error}`);
            const talk = talks.byId(row.talk_id);
            if (talk && talk.state !== "done") talks.end(talk, { outcome: "failed", reason: "The discussion broke off" });
          }
        }, 0);
      });
      return () => {
        closed = true;
        off();
      };
    },
  };
}
