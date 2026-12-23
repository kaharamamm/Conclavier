// The note-taker (H3, D182): after a round of a chat has ended, one AI of the
// person's reads the person's message and the complete answers to it, with
// the notes the project already has, and says what is worth remembering.
//
// What it will not do:
//
//   - run when "Remember by itself" is off, for the sample, or for a round
//     whose answers were all made up by a simulated adapter;
//   - use a simulated adapter, an AI that is at its plan's limit, or one that
//     signs in through this app;
//   - write a rule, or anything that looks like a password, a key or a code
//     (memory/book.mjs checks each note again);
//   - read a round twice in one run of the app, or retry when it fails.
//
// It is not a request of the chat: nothing of it is shown as a message, and
// the chat's own requests are not held up by it. It is in the ledger before
// the AI is asked and after it answered, and the tokens its provider
// reported are recorded as the conversation's usage.

import { NOTE_TAKER_INSTRUCTIONS, noteTakerInput, readNoteTakerAnswer } from "../domain/memory.mjs";
import { ENDED_STATES, readAdapterEvent } from "../domain/requests.mjs";
import { connectionStatus } from "../domain/capabilities.mjs";
import { onKey } from "../payment/keys.mjs";
import { newId } from "../store/ids.mjs";

const TAKE_MS = 120_000;
const ANSWER_CHARS = 8_000;

// Which model of a connection takes notes: a small one where the AI offers it.
const SMALL = [/haiku/i, /mini/i, /flash|hydrogen|lite/i];
export function noteModel(models) {
  for (const pattern of SMALL) {
    const found = models.find((model) => pattern.test(model));
    if (found) return found;
  }
  return models[0] ?? null;
}

export function createNoteTaker({ db, records, requests, memory, adapters, recordUsage, keys = null, log = () => {}, timeoutMs = TAKE_MS }) {
  const done = new Set();
  const running = new Set();
  const controllers = new Set();
  // What is being asked of an AI on an API key now, by its connection (D345).
  const asking = new Map();
  const isAsking = (connectionId) => [...asking.values()].includes(connectionId);
  const knownAdapters = adapters.map((adapter) => adapter.id);
  const simulatedAdapters = adapters.filter((adapter) => adapter.simulated === true).map((adapter) => adapter.id);

  // The AIs that may take notes now, the person's choice first, then in the
  // order their connections are listed.
  // In a project, only an AI that may be given its messages (H6): its own
  // account of an AI with several, and nobody else where it is kept apart.
  // An AI on an API key (D345) costs the person money: it takes notes only of
  // an exchange it was in itself (`answered`), and sorts memories only where
  // no AI on a plan can.
  function candidates(projectId = null, answered = null) {
    const chosen = records.setting("note_taker", null);
    const out = [];
    // An AI on a plan that is only at its limit: it is waited for, and no key
    // is used in its place.
    let resting = false;
    for (const connection of records.connections()) {
      if (connection.removed_at) continue;
      const adapter = requests.adapterFor(connection);
      if (!adapter || adapter.simulated === true || adapter.kind !== "conversation" || connection.adapter !== adapter.id) continue;
      if (typeof requests.mayPick === "function" && !requests.mayPick(projectId, connection, adapter)) continue;
      if (adapter.auth !== undefined && adapter.auth !== null) continue;
      if (connectionStatus(connection, knownAdapters, simulatedAdapters, null).ready !== true) continue;
      const models = records.listedModels(connection.id);
      const model = noteModel(models);
      if (!model) continue;
      if (requests.atLimit(connection.id, model) !== null) {
        if (!onKey(connection)) resting = true;
        continue;
      }
      out.push({ connection, adapter, model, models, name: adapter.describes?.label ?? connection.label });
    }
    // The person's choice first; otherwise Claude, whose small model writes
    // notes well (D182); then the others, in the order of their connections.
    const plans = out.filter((one) => !onKey(one.connection));
    const mine = answered ? [...plans, ...out.filter((one) => onKey(one.connection) && answered.has(one.connection.id))] : plans.length > 0 || resting ? plans : out;
    const rank = (one) => (chosen ? (one.adapter.id === chosen ? 0 : 1) : one.name === "Claude" ? 0 : 1);
    return mine.sort((a, b) => rank(a) - rank(b));
  }

  // The round of a person's message, once all its requests have ended.
  function roundOf(messageId) {
    const message = db.get("SELECT m.*, c.origin AS conversation_origin, c.project_id FROM messages m JOIN conversations c ON c.id = m.conversation_id WHERE m.id = ?", messageId);
    if (!message || message.author_kind !== "person" || message.conversation_origin === "fixture") return null;
    const all = db.all("SELECT * FROM requests WHERE message_id = ? ORDER BY created_at, rowid", messageId);
    // A brainstorm is read once, when its AIs have stopped talking (D358).
    if (all.some((request) => request.talk_id && db.get("SELECT state FROM talks WHERE id = ?", request.talk_id)?.state !== "done")) return null;
    if (all.length === 0 || all.some((request) => !ENDED_STATES.includes(request.status))) return null;
    // A goal given to the lead is one round once its run has ended, and what
    // counts of it is what the person was shown: the lead's report, or its
    // plain answer (H4). The plan, the checks and the steps are its workings.
    const run = db.get("SELECT status FROM runs WHERE message_id = ?", messageId);
    if (run && ["planned", "running", "waiting_for_user"].includes(run.status)) return null;
    const answers = [];
    for (const request of all) {
      if (request.status !== "completed" || request.simulated === 1 || !request.reply_message_id) continue;
      if (request.purpose === "step" || request.purpose === "lead_check") continue;
      const reply = db.get("SELECT body, participant_id, meta_json FROM messages WHERE id = ?", request.reply_message_id);
      if (!reply || JSON.parse(reply.meta_json ?? "{}")?.internal === true) continue;
      const seat = request.participant_id ? records.byId("participants", request.participant_id) : null;
      answers.push({ name: seat?.role_label || "The AI", text: reply.body.length > ANSWER_CHARS ? `${reply.body.slice(0, ANSWER_CHARS)}\u{2026}` : reply.body });
    }
    if (answers.length === 0) return null;
    return { message, conversationId: message.conversation_id, answers, connections: new Set(all.map((request) => request.connection_id)) };
  }

  // Asks one AI, and reads what it said. Resolves to its text and tokens, or
  // throws. The sorting of memories brought in asks the same way (D305).
  async function ask(taker, text, { outputChars = 6_000, mostChars = 12_000, ms = timeoutMs, model = taker.model } = {}) {
    const controller = new AbortController();
    controllers.add(controller);
    const requestId = newId("not");
    const timer = setTimeout(() => controller.abort(), ms);
    timer.unref?.();
    let said = "";
    let tokens = null;
    let cost = null;
    let code = null;
    let begun = false;
    const paid = onKey(taker.connection);
    let costAt = 0;
    if (paid) asking.set(requestId, taker.connection.id);
    try {
      // Chosen a while ago, for a long sorting: is it still paid for so?
      const now = records.byId("connections", taker.connection.id);
      if (!now || now.removed_at || now.route !== taker.connection.route || requests.adapterFor(now) !== taker.adapter) throw Object.assign(new Error("how it is paid for was changed"), { code: "changed" });
      const capped = paid ? requests.capReached?.(taker.connection.id, taker.name) : null;
      if (capped) throw Object.assign(new Error(capped.replace(/\.$/, "")), { code: "spend_cap" });
      const given = Object.freeze({
        requestId,
        connection: Object.freeze({ id: taker.connection.id, label: taker.connection.label, provider: taker.connection.provider, route: taker.connection.route }),
        model,
        effort: null,
        instructions: "",
        input: Object.freeze([Object.freeze({ role: "user", text })]),
        limits: Object.freeze({ outputChars }),
      });
      for await (const raw of taker.adapter.send(given, { signal: controller.signal })) {
        const heard = readAdapterEvent(raw);
        if (heard === null) continue;
        begun ||= heard.type === "acknowledged" || heard.type === "content";
        if (heard.type === "usage" && heard.cost) {
          cost = heard.cost;
          costAt = said.length;
          if (paid) keys?.runs(requestId, taker.connection.id, cost.usd);
          const room = requests.roomOf?.(taker.connection.id) ?? null;
          if (paid && room !== null && room <= 0 && cost.certainty !== "reported") {
            controller.abort();
            throw new Error("the most you let it spend on your API key was reached");
          }
        }
        if (heard.type === "content") said += heard.text;
        else if (heard.type === "usage") tokens = heard.tokens ?? tokens;
        else if (heard.type === "limits") requests.recordLimits(taker.connection.id, taker.adapter, heard.windows);
        else if (heard.type === "failed") throw Object.assign(new Error(heard.message), { code: heard.code });
        else if (heard.type === "completed") {
          costAt = said.length;
          return { said, tokens };
        }
        if (said.length > mostChars) throw new Error("its answer was longer than it may be");
      }
      throw new Error(controller.signal.aborted ? "it did not answer in time" : "it stopped without saying it was done");
    } catch (error) {
      code = error?.code ?? null;
      if (controller.signal.aborted) {
        Promise.resolve()
          .then(() => taker.adapter.cancel(requestId))
          .catch(() => {});
      }
      throw error;
    } finally {
      clearTimeout(timer);
      controllers.delete(controller);
      // What it cost on an API key counts against the person's caps, however it ended.
      asking.delete(requestId);
      const line = paid && keys ? keys.costOf({ adapterId: taker.adapter.id, model, cost, acknowledged: begun, errorCode: code, inputChars: text.length, outputChars: said.length, sinceChars: said.length - costAt }) : null;
      if (!line) keys?.ran(requestId);
      else {
        try {
          recordUsage({ kind: "credits", unit: "USD", scope: "connection", connectionId: taker.connection.id, detail: { byTheApp: true }, observedAt: records.iso(), ...line }, { adapter: taker.adapter.id });
          // On record now. One that could not be written goes on counting.
          keys.ran(requestId);
        } catch (failure) {
          log(`what taking notes cost could not be recorded: ${failure?.message ?? failure}`);
        }
      }
    }
  }

  // After a request of a chat has ended. When it was the last of its round,
  // the round is read. Resolves when the notes are written, for the tests.
  async function afterRequest(requestId) {
    const request = db.get("SELECT message_id FROM requests WHERE id = ?", requestId);
    if (!request?.message_id || done.has(request.message_id) || running.has(request.message_id)) return { ok: false, why: "not_now" };
    if (!memory.capture()) return { ok: false, why: "off" };
    const round = roundOf(request.message_id);
    if (!round) return { ok: false, why: "no_round" };
    const conversation = records.byId("conversations", round.conversationId);
    const takers = candidates(conversation?.project_id ?? null, round.connections);
    if (takers.length === 0) return { ok: false, why: "no_taker" };
    running.add(request.message_id);
    try {
      const existing = memory.notesOf(conversation).filter((note) => note.kind !== "rule").slice(0, 60);
      const text = `${NOTE_TAKER_INSTRUCTIONS}\n\n${noteTakerInput({ notes: existing, person: round.message.body, answers: round.answers })}`;
      for (const taker of takers) {
        const writer = `${taker.name} (${taker.model})`;
        records.tx(() => records.event({ actor: "app", type: "memory.note_taking", projectId: conversation.project_id, conversationId: conversation.id, subjectId: round.message.id, summary: `${writer} was asked to read the last exchange and note what is worth remembering.`, data: { adapter: taker.adapter.id, model: taker.model, messageId: round.message.id } }));
        let answer;
        try {
          answer = await ask(taker, text);
        } catch (error) {
          const why = String(error?.message ?? error).slice(0, 300);
          records.tx(() => records.event({ actor: "app", type: "memory.note_taking_failed", projectId: conversation.project_id, conversationId: conversation.id, subjectId: round.message.id, summary: `${writer} could not take notes: ${why}${takers.indexOf(taker) < takers.length - 1 ? " The next AI is asked." : " Nothing was noted."}`, data: { adapter: taker.adapter.id, code: error?.code ?? null } }));
          continue;
        }
        if (answer.tokens) {
          try {
            recordUsage(
              { kind: "tokens", origin: "provider_reported", certainty: "reported", scope: "conversation", conversationId: conversation.id, connectionId: taker.connection.id, unit: "tokens", value: (answer.tokens.input ?? 0) + (answer.tokens.output ?? 0), detail: { noteTaking: true, messageId: round.message.id, ...answer.tokens }, sourceLabel: `Reported by ${taker.adapter.label ?? taker.adapter.id}, for taking notes`, observedAt: records.iso() },
              { adapter: taker.adapter.id },
            );
          } catch (error) {
            log(`the note-taker's usage could not be recorded: ${error?.message ?? error}`);
          }
        }
        const notes = readNoteTakerAnswer(answer.said, existing);
        const written = memory.addFromAi({ conversationId: conversation.id, messageId: round.message.id, notes, writer: taker.name });
        if (written.added.length === 0) records.tx(() => records.event({ actor: "app", type: "memory.nothing_noted", projectId: conversation.project_id, conversationId: conversation.id, subjectId: round.message.id, summary: `${writer} read the last exchange and found nothing new to remember.` }));
        done.add(round.message.id);
        return { ok: true, added: written.added };
      }
      done.add(round.message.id);
      return { ok: false, why: "failed" };
    } finally {
      running.delete(request.message_id);
    }
  }

  // The app is closing: whatever is being asked is stopped.
  function stop() {
    for (const controller of controllers) controller.abort();
  }

  return { afterRequest, candidates, ask, isAsking, stop };
}
