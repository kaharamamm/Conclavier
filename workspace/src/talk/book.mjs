// The records of a brainstorm (H8, D358): its discussions, where they stand,
// and what the person decided there. The engine (talk/engine.mjs) asks the
// AIs; this file only reads and writes the workspace file.
//
// A discussion belongs to one message of the person's. The first answers to
// it are its round 1. Every later turn is a request of its own, marked with
// the discussion and the round. An answer that says only "Nothing new." is a
// record and not a message of the chat.
//
// What is decided is the person's: a press on an option, or their own words
// typed there. It is kept as a decided note of theirs, changed where they
// change it, and forgotten where they take it back.

import { MAX_ROUNDS } from "../domain/brainstorm.mjs";
import { InputError } from "../domain/validate.mjs";
import { newId } from "../store/ids.mjs";

const parse = (text, or) => {
  try {
    return JSON.parse(text ?? "null") ?? or;
  } catch {
    return or;
  }
};
const names = (list) => (list.length <= 1 ? (list[0] ?? "") : `${list.slice(0, -1).join(", ")} and ${list.at(-1)}`);

export function createTalkBook({ db, records, memory }) {
  const kept = () => typeof db.version !== "number" || db.version >= 32;
  const byId = (id) => db.get("SELECT * FROM talks WHERE id = ?", id) ?? null;
  const ofMessage = (messageId) => (kept() ? (db.get("SELECT * FROM talks WHERE message_id = ?", messageId) ?? null) : null);
  // The discussion or brief of a chat that is not over yet.
  const going = (conversationId) => (kept() ? (db.get("SELECT * FROM talks WHERE conversation_id = ? AND state <> 'done' ORDER BY created_at DESC, rowid DESC LIMIT 1", conversationId) ?? null) : null);
  const seatsOf = (talk) => parse(talk.seats_json, []);
  const nameOf = (seatId) => records.byId("participants", seatId)?.role_label || "The AI";

  // Inside the caller's transaction, with the requests of round 1.
  function begin({ conversationId, messageId, kind = "discussion", seats, instance, maxRounds = MAX_ROUNDS }) {
    const id = newId("tlk");
    records.insert("talks", { id, conversation_id: conversationId, message_id: messageId, kind, seats_json: JSON.stringify(seats), max_rounds: maxRounds, state: "talking", owner_instance: instance, created_at: records.iso() });
    return id;
  }

  // What was asked in it, oldest first; of one asked again, the last.
  function requestsOf(talkId) {
    return db.all("SELECT * FROM requests WHERE talk_id = ? AND id NOT IN (SELECT retry_of FROM requests WHERE retry_of IS NOT NULL) ORDER BY created_at, rowid", talkId);
  }
  const passed = (request) => {
    const row = request.reply_message_id ? db.get("SELECT meta_json FROM messages WHERE id = ?", request.reply_message_id) : null;
    return parse(row?.meta_json, {}).passed === true;
  };
  function turnsOf(talkId) {
    return requestsOf(talkId)
      .filter((request) => request.talk_kind === "answer")
      .map((request) => ({ seat: request.participant_id, round: request.talk_round, state: request.ended_at === null ? "open" : request.status !== "completed" ? "failed" : passed(request) ? "passed" : "said", requestId: request.id, replyId: request.reply_message_id }));
  }

  function end(talk, { outcome, reason = null, summing = false, value = null }) {
    records.tx(() => {
      const at = records.iso();
      records.update("talks", talk.id, { state: summing ? "summing" : "done", outcome, reason, ended_at: summing ? null : at, ...(value === null ? {} : { result_json: JSON.stringify(value) }) });
      if (talk.kind === "discussion") records.event({ actor: outcome === "stopped" || outcome === "answered" ? "person" : "app", type: "talk.ended", conversationId: talk.conversation_id, projectId: records.byId("conversations", talk.conversation_id)?.project_id ?? null, subjectId: talk.id, summary: `The discussion ended: ${overWords({ ...talk, outcome, reason }) || outcome}.`, data: { talkId: talk.id, outcome } });
    });
    return byId(talk.id);
  }
  function reopen(talk) {
    records.update("talks", talk.id, { state: "talking", outcome: null, reason: null, ended_at: null });
    return byId(talk.id);
  }
  function result(talk, value) {
    records.update("talks", talk.id, { state: "done", result_json: value === null ? null : JSON.stringify(value), ended_at: records.iso() });
    return byId(talk.id);
  }

  // A discussion an earlier run of the app left open is over: nothing is
  // asked again by itself.
  function recover(instance) {
    if (!kept()) return 0;
    const left = db.all("SELECT * FROM talks WHERE state <> 'done' AND owner_instance <> ?", instance);
    for (const talk of left) end(talk, { outcome: talk.outcome ?? "app_closed", reason: talk.outcome ? talk.reason : "The app was closed while they talked." });
    return left.length;
  }

  // Who wrote the last summary in this chat, so that the next is another's.
  const lastWriter = (conversationId) => db.get("SELECT participant_id FROM requests WHERE conversation_id = ? AND talk_kind = 'stand' ORDER BY created_at DESC, rowid DESC LIMIT 1", conversationId)?.participant_id ?? null;

  // ---- for the page --------------------------------------------------------------------
  const lastRound = (turns) => turns.reduce((most, turn) => Math.max(most, turn.round), 1);
  function overWords(talk) {
    const turns = turnsOf(talk.id);
    const round = lastRound(turns);
    if (talk.outcome === "settled") {
      const said = turns.findLastIndex((turn) => turn.state === "said");
      const quiet = [...new Set(turns.slice(said + 1).filter((turn) => turn.state === "passed").map((turn) => nameOf(turn.seat)))];
      const all = seatsOf(talk).length;
      return `Stopped after round ${round} \u{b7} ${quiet.length >= all && all === 2 ? "neither had anything new to say" : quiet.length >= all ? "nobody had anything new to say" : `${names(quiet)} had nothing new to say`}`;
    }
    if (talk.outcome === "limit") return `Stopped after round ${round} \u{b7} that is the most they talk without you`;
    if (talk.outcome === "stopped") return "Stopped here by you";
    if (talk.outcome === "failed") return talk.reason ?? "The discussion could not go on";
    if (talk.outcome === "app_closed") return "Stopped when the app closed";
    return null;
  }

  // The discussion of a person's message, as the chat draws it.
  function viewOf(messageId) {
    const talk = ofMessage(messageId);
    if (!talk || talk.kind !== "discussion") return null;
    const turns = turnsOf(talk.id);
    const open = turns.find((turn) => turn.state === "open") ?? null;
    const stand = requestsOf(talk.id).filter((request) => request.talk_kind === "stand").at(-1) ?? null;
    const newest = [...turns].reverse().find((turn) => turn.state === "said" && turn.seat !== open?.seat) ?? null;
    const read = parse(talk.result_json, null);
    const picks = new Map(decisionsOf(messageId).map((row) => [row.question, row]));
    return {
      id: talk.id,
      messageId,
      state: talk.state,
      outcome: talk.outcome,
      over: talk.state === "talking" ? null : overWords(talk),
      round: lastRound(turns),
      maxRounds: talk.max_rounds,
      seats: seatsOf(talk).map(nameOf),
      // Who speaks now, and to whom, once they read each other.
      speaking: open && open.round > 1 ? { name: nameOf(open.seat), to: newest ? nameOf(newest.seat) : null } : null,
      writing: talk.state === "summing" ? (stand ? nameOf(stand.participant_id) : "") : null,
      stand: read
        ? {
            agree: read.agree ?? [],
            open: read.open ?? [],
            decide: (read.decide ?? []).map((one) => {
              const pick = picks.get(one.question);
              return { ...one, choice: pick?.choice || null, typed: pick?.typed === 1, told: Boolean(pick?.told_run_id) };
            }),
            size: read.size ?? null,
            sizeAnswer: read.sizeAnswer ?? null,
            by: stand ? nameOf(stand.participant_id) : null,
            answers: turns.filter((turn) => turn.state === "said").length,
          }
        : null,
      // Whether the person can still ask where they stand.
      canStand: talk.state === "done" && !read && turns.filter((turn) => turn.state === "said").length >= 2,
    };
  }

  // Of a reply: its round, and whose words it answers.
  const turnOf = (messageId) => (kept() ? turnOfRequest(db.get("SELECT * FROM requests WHERE reply_message_id = ?", messageId)) : null);
  function turnOfRequest(request) {
    if (!request?.talk_id || request.talk_kind !== "answer") return null;
    const turns = turnsOf(request.talk_id);
    const at = turns.findIndex((turn) => turn.requestId === request.id);
    if (at < 0) return null;
    let before = -1;
    for (let index = 0; index < at; index += 1) if (turns[index].seat === request.participant_id) before = index;
    const to = turns.slice(0, at).filter((turn, index) => turn.state === "said" && turn.seat !== request.participant_id && (index > before || turns[before]?.round === turn.round));
    return { round: request.talk_round, to: request.talk_round > 1 ? [...new Set(to.map((turn) => nameOf(turn.seat)))] : [] };
  }

  // ---- what the person decided ------------------------------------------------------------
  const decisionsOf = (messageId) => db.all("SELECT * FROM decisions WHERE message_id = ? ORDER BY created_at, rowid", messageId);
  const noteOf = (question, choice) => {
    const head = question.replace(/[\s:?.]+$/, "");
    return `${head}: ${choice}`.slice(0, 600);
  };
  // A press on an option, or the person's own words for a question of the
  // summary. `choice` null takes the decision back; where a team was told of
  // it, it stays on record as taken back (an empty choice), to be told too.
  function decide({ messageId, question, choice = null, typed = false }) {
    const talk = ofMessage(messageId);
    const asked = parse(talk?.result_json, null)?.decide?.find((one) => one.question === question);
    if (!talk || !asked) throw new InputError("That is not a question of a discussion here.");
    const text = choice === null ? null : String(choice).replace(/\s+/g, " ").trim();
    if (text === "") throw new InputError("Write what you decided.");
    if (text !== null && text.length > 400) throw new InputError("Say it in at most 400 characters.");
    if (text !== null && !typed && !asked.options.some((option) => option.text === text)) throw new InputError("That is not one of the answers offered.");
    const conversation = records.byId("conversations", talk.conversation_id);
    return records.tx(() => {
      const at = records.iso();
      const had = db.get("SELECT * FROM decisions WHERE message_id = ? AND question = ?", messageId, question);
      const note = had?.note_id ? records.byId("memory_items", had.note_id) : null;
      if (text === null) {
        if (!had || had.choice === "") return { ok: true, changed: false };
        if (note?.state === "kept") memory.forget({ id: note.id });
        if (had.told_run_id) records.update("decisions", had.id, { choice: "", typed: 0, note_id: null, told_run_id: null, later: 0, updated_at: at });
        else db.run("DELETE FROM decisions WHERE id = ?", had.id);
        return { ok: true, changed: true };
      }
      if (had?.choice === text && note?.state === "kept") return { ok: true, changed: false };
      const body = noteOf(question, text);
      let noteId = null;
      const saved = note?.state === "kept" ? memory.change({ id: note.id, body }) : memory.add({ conversationId: conversation.id, kind: "decided", body });
      if (!saved.ok) return saved;
      noteId = saved.id;
      if (had) records.update("decisions", had.id, { choice: text, typed: typed ? 1 : 0, note_id: noteId, told_run_id: null, later: 0, updated_at: at });
      else records.insert("decisions", { id: newId("dcn"), conversation_id: conversation.id, message_id: messageId, question, choice: text, typed: typed ? 1 : 0, note_id: noteId, created_at: at, updated_at: at });
      return { ok: true, changed: true, noteId };
    });
  }
  const line = (conversationId, type, summary) => records.event({ actor: "person", type, conversationId, projectId: records.byId("conversations", conversationId)?.project_id ?? null, summary });
  // The person's answer to "One AI, or a team".
  function answerSize({ messageId, answer }) {
    if (!["one", "team"].includes(answer)) throw new InputError("One AI, or a team.");
    const talk = ofMessage(messageId);
    const read = parse(talk?.result_json, null);
    if (!read?.size) throw new InputError("Nothing about a team was suggested there.");
    records.tx(() => {
      records.update("talks", talk.id, { result_json: JSON.stringify({ ...read, sizeAnswer: answer }) });
      line(talk.conversation_id, "talk.size_answered", answer === "team" ? "You chose a team for what was talked through." : "You chose one AI for what was talked through.");
    });
    return { ok: true };
  }
  // What was decided in a chat since a moment (the ask for the brief a run was
  // started from), and is not with its lead yet.
  const untold = (conversationId, since) => db.all("SELECT * FROM decisions WHERE conversation_id = ? AND told_run_id IS NULL AND later = 0 AND updated_at > ? ORDER BY updated_at, rowid", conversationId, since);
  const count = (rows) => (rows.length === 1 ? "one decision" : `${rows.length} decisions`);
  const told = (rows, runId) =>
    records.tx(() => {
      rows.forEach((row) => records.update("decisions", row.id, { told_run_id: runId }));
      if (rows.length) line(rows[0].conversation_id, "talk.told", `You told the team of ${count(rows)}.`);
    });
  const later = (rows) =>
    records.tx(() => {
      rows.forEach((row) => records.update("decisions", row.id, { later: 1 }));
      if (rows.length) line(rows[0].conversation_id, "talk.kept_for_later", `You kept ${count(rows)} for later; the team was not told.`);
    });
  // How a brief of a brainstorm came to be: who checked it, and what they found.
  function briefTalk(messageId) {
    const talk = ofMessage(messageId);
    if (!talk || talk.kind !== "brief") return null;
    const open = requestsOf(talk.id).find((request) => request.ended_at === null) ?? null;
    return { state: talk.state === "done" ? "done" : open?.talk_kind === "brief_check" ? "checking" : open?.talk_kind === "brief_fix" ? "fixing" : "writing", by: open ? nameOf(open.participant_id) : null, result: parse(talk.result_json, null), outcome: talk.outcome, reason: talk.reason };
  }

  return { byId, ofMessage, going, seatsOf, nameOf, begin, requestsOf, turnsOf, end, reopen, result, recover, lastWriter, viewOf, turnOf, turnOfRequest, decisionsOf, decide, answerSize, told, later, untold, briefTalk, kept };
}
