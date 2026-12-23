// Messages sent while an AI is still answering (H6). The person pressed Send;
// the message waits under the answer and is sent the moment that answer is
// complete, as Claude desktop does. Nothing in the queue is a message on
// record yet: it is saved, numbered and handed over only when its turn comes,
// so the chat's order and what each AI was given stay true.
//
//   sent by itself    only after the answer (or run) before it completed, and
//                     only the first in line, once
//   held              when what was before it did not complete (stopped,
//                     failed, not known, or the app closed): it waits for the
//                     person's Send now, and is never sent by itself after that
//   sent now          the person's press while an answer is coming (D353): that
//                     answer is stopped, and the message goes at once
//   being sent        from its turn until its message is on record it stays
//                     here, marked and not shown (D362): an app that closed in
//                     between has it still, held, and never sends it twice
//   taken back        Edit puts the words and files back in the box; Remove
//                     drops the words (the files stay in the library)
//
// Kept in the workspace file's settings, so a closed app loses nothing; after
// a restart every entry is held.

import { randomBytes } from "node:crypto";
import { InputError, block } from "../domain/validate.mjs";

const KEY = "queued_messages";
const MAX_PER_CHAT = 10;
const MAX_TEXT = 100_000;
// How long Send now waits for the answer it stopped to have ended.
const STOP_WAIT_MS = 20_000;

const newId = () => `que_${randomBytes(9).toString("base64url")}`;

export function createQueue({ db, records }) {
  const all = () => {
    const kept = records.setting(KEY, {});
    return kept && typeof kept === "object" && !Array.isArray(kept) ? kept : {};
  };
  const save = (map) => records.setSetting(KEY, map);
  const listOf = (conversationId) => (Array.isArray(all()[conversationId]) ? all()[conversationId] : []);

  const waitingOf = (conversationId) => listOf(conversationId).filter((entry) => !entry.sending);

  // Whether a message that was being sent when the app closed is on record:
  // one of the person's written since then, with its words.
  function onRecord(conversationId, entry) {
    const body = block(entry.body, { field: "The message", max: Infinity, required: false });
    return db.get("SELECT 1 AS y FROM messages WHERE conversation_id = ? AND author_kind = 'person' AND seq > ? AND body = ?", conversationId, entry.sending.seq, body) !== undefined;
  }

  // After a restart nothing in the queue goes by itself: what it waited for
  // was ended by the app closing.
  function holdAll() {
    const map = all();
    let changed = false;
    for (const [conversationId, list] of Object.entries(map)) {
      if (!Array.isArray(list)) continue;
      const left = list.filter((entry) => !(entry.sending && onRecord(conversationId, entry)));
      for (const entry of left) {
        if (!entry.held || entry.sending) {
          entry.held = "The app was closed before it was sent.";
          delete entry.sending;
          changed = true;
        }
      }
      if (left.length === list.length) continue;
      changed = true;
      if (left.length > 0) map[conversationId] = left;
      else delete map[conversationId];
    }
    if (changed) save(map);
  }

  // The person's Send while something runs. The draft's files go with it.
  function add({ conversationId, body, to = null, skills = null }) {
    const conversation = records.byId("conversations", conversationId);
    if (!conversation) throw new InputError("That conversation does not exist.");
    const text = typeof body === "string" ? body : "";
    if (text.length > MAX_TEXT) throw new InputError("The message is too long.");
    const files = records.assetsOfDraft(conversation.id).map((asset) => asset.id);
    if (text.trim() === "" && files.length === 0) throw new InputError("The message is empty.");
    const map = all();
    const list = Array.isArray(map[conversation.id]) ? map[conversation.id] : [];
    if (list.length >= MAX_PER_CHAT) throw new InputError(`At most ${MAX_PER_CHAT} messages can wait in one chat.`);
    const entry = { id: newId(), body: text, files, to: Array.isArray(to) ? to.slice(0, 12) : null, skills: Array.isArray(skills) ? skills.slice(0, 8) : null, at: records.iso(), held: null };
    records.tx(() => {
      map[conversation.id] = [...list, entry];
      save(map);
      db.run("DELETE FROM draft_assets WHERE conversation_id = ?", conversation.id);
      db.run("DELETE FROM drafts WHERE conversation_id = ?", conversation.id);
      records.event({ type: "message.queued", projectId: conversation.project_id, conversationId: conversation.id, subjectId: entry.id, summary: `You sent a message while an answer was still coming${files.length ? `, with ${files.length} file${files.length === 1 ? "" : "s"}` : ""}. It waits, and is sent when that answer is complete.`, data: { characters: text.length, files } });
    });
    return { ok: true, id: entry.id };
  }

  // Edit (back into the box) or Remove. Edit refuses while the box has words.
  function take({ conversationId, id, back = false, quiet = false }) {
    const map = all();
    const list = Array.isArray(map[conversationId]) ? map[conversationId] : [];
    const entry = list.find((one) => one.id === id);
    if (!entry) throw new InputError("That message is not waiting any more.");
    if (entry.sending && !quiet) throw new InputError("That message is being sent.");
    records.tx(() => {
      if (back) {
        const draft = db.get("SELECT body FROM drafts WHERE conversation_id = ?", conversationId)?.body ?? "";
        const joined = draft.trim() === "" ? entry.body : `${draft}\n\n${entry.body}`;
        db.run("INSERT INTO drafts (conversation_id, body, updated_at) VALUES (?, ?, ?) ON CONFLICT (conversation_id) DO UPDATE SET body = excluded.body, updated_at = excluded.updated_at", conversationId, joined, records.iso());
        let position = db.get("SELECT COALESCE(MAX(position), -1) AS n FROM draft_assets WHERE conversation_id = ?", conversationId).n;
        for (const assetId of entry.files) {
          if (records.byId("assets", assetId) && !db.get("SELECT 1 AS y FROM draft_assets WHERE conversation_id = ? AND asset_id = ?", conversationId, assetId)) db.run("INSERT INTO draft_assets (conversation_id, asset_id, position) VALUES (?, ?, ?)", conversationId, assetId, ++position);
        }
      }
      map[conversationId] = list.filter((one) => one.id !== id);
      if (map[conversationId].length === 0) delete map[conversationId];
      save(map);
      if (!quiet) records.event({ type: "message.unqueued", conversationId, projectId: records.byId("conversations", conversationId)?.project_id ?? null, subjectId: id, summary: back ? "You took a waiting message back into the message box. It was not sent." : "You removed a waiting message. It was not sent.", data: { back } });
    });
    return { ok: true, body: back ? entry.body : null };
  }

  // The first in line, to be sent now. It stays in the file, marked, until
  // `sent` or `putBack` says what became of it (D362).
  function next(conversationId, { byItself }) {
    const map = all();
    const first = (Array.isArray(map[conversationId]) ? map[conversationId] : []).find((entry) => !entry.sending);
    if (!first || (byItself && first.held)) return null;
    first.sending = { seq: db.get("SELECT coalesce(max(seq), 0) AS n FROM messages WHERE conversation_id = ?", conversationId).n };
    save(map);
    return first;
  }

  // Its message is on record: it is out of the line.
  function sent(conversationId, entry) {
    if (listOf(conversationId).some((one) => one.id === entry.id)) take({ conversationId, id: entry.id, quiet: true });
  }

  // What was before the first in line did not complete: it waits for the person.
  function hold(conversationId, why) {
    const map = all();
    const first = (Array.isArray(map[conversationId]) ? map[conversationId] : []).find((entry) => !entry.sending);
    if (!first || first.held) return;
    first.held = why;
    save(map);
  }

  // A send that was refused when its turn came: it is first in line again, held.
  function putBack(conversationId, entry, why) {
    const map = all();
    const { sending: _marked, ...plain } = entry;
    map[conversationId] = [{ ...plain, held: why }, ...(Array.isArray(map[conversationId]) ? map[conversationId] : []).filter((one) => one.id !== entry.id)];
    save(map);
  }

  const view = (conversationId) =>
    waitingOf(conversationId).map((entry) => ({ id: entry.id, body: entry.body, files: entry.files.map((assetId) => records.byId("assets", assetId)).filter(Boolean).map((asset) => ({ id: asset.id, name: asset.display_name, kind: asset.media_kind })), at: entry.at, held: entry.held }));

  return { add, take, next, sent, hold, putBack, holdAll, view, count: (conversationId) => waitingOf(conversationId).length };
}

// Sends the first waiting message of a chat when what was before it
// completed: an answer (every AI asked in its round) or a lead's run. Held
// otherwise. `send` is also the person's Send now. One at a time per chat.
export function createQueueSender({ db, queue, records, openOf, host, runs, onChange = () => {}, log = () => {} }) {
  const runOpen = (conversationId) => db.get("SELECT 1 AS y FROM runs WHERE conversation_id = ? AND status IN ('planned','running','waiting_for_user')", conversationId) !== undefined;
  const sending = new Set();
  let stopped = false;

  // Send now while an answer is still coming (D353): that answer is stopped,
  // and what it wrote so far stays in the chat; then the message goes.
  // Its end is what the person asked for, so it neither holds what waits nor
  // sends it (D362).
  const cleared = new Set();
  const answering = (conversationId) => db.all("SELECT id FROM requests WHERE conversation_id = ? AND run_id IS NULL AND ended_at IS NULL", conversationId);
  async function makeWay(conversationId) {
    if (runOpen(conversationId)) return;
    const running = answering(conversationId);
    for (const row of running) cleared.add(row.id);
    await Promise.all(running.map((row) => host.cancel({ requestId: row.id }).catch((error) => log(`an answer could not be stopped: ${error?.message ?? error}`))));
    for (let waited = 0; answering(conversationId).length > 0 && waited < STOP_WAIT_MS && !stopped; waited += 100) await new Promise((resolve) => setTimeout(resolve, 100));
    // One that could not be stopped ends like any other.
    for (const row of answering(conversationId)) cleared.delete(row.id);
  }

  async function sendNow(conversationId, { byItself }) {
    const conversation = records.byId("conversations", conversationId);
    if (!conversation) return { ok: false, code: "no_conversation", message: "That conversation does not exist." };
    if (!byItself && queue.count(conversationId) > 0) await makeWay(conversationId);
    if (openOf(conversationId) || runOpen(conversationId)) return { ok: false, code: "busy", message: "An answer is still coming. The message waits and goes when it is complete." };
    const entry = queue.next(conversationId, { byItself });
    if (!entry) return { ok: false, code: "nothing_waiting", message: byItself ? "No message is waiting to go by itself." : "No message is waiting." };
    const toLead = conversation.mode === "orchestra" && conversation.origin === "local" && entry.to === null;
    if (toLead && entry.files.length > 0) {
      queue.putBack(conversationId, entry, "Not sent: the lead is not given files yet. Edit it, and give the files to one AI with @name.");
      onChange(conversationId);
      return { ok: false, code: "no_files_for_lead", message: "The lead is not given files yet." };
    }
    let made;
    try {
      made = toLead ? await runs.submit({ conversationId, body: entry.body, skills: entry.skills }) : await host.submit({ conversationId, body: entry.body, to: entry.to, skills: entry.skills, attach: entry.files });
    } catch (error) {
      made = { ok: false, message: error?.message ?? String(error) };
    }
    if (made?.ok) queue.sent(conversationId, entry);
    else queue.putBack(conversationId, entry, `Not sent: ${made?.message ?? "it was refused."}`);
    onChange(conversationId);
    return made;
  }

  async function send(conversationId, how) {
    if (sending.has(conversationId)) return { ok: false, code: "busy", message: "A waiting message is being sent." };
    sending.add(conversationId);
    try {
      return await sendNow(conversationId, how);
    } finally {
      sending.delete(conversationId);
    }
  }

  function afterEnd(conversationId, completed, why) {
    if (stopped || queue.count(conversationId) === 0) return;
    if (!completed) {
      queue.hold(conversationId, why);
      onChange(conversationId);
      return;
    }
    send(conversationId, { byItself: true }).catch((error) => log(`a waiting message could not be sent: ${error?.message ?? error}`));
  }

  // Listens to the host and the runs. Returns the way to stop listening.
  function watch() {
    const safely = (work) => () => {
      try {
        if (!stopped) work();
      } catch (error) {
        log(`the waiting messages could not be looked at: ${error?.message ?? error}`);
      }
    };
    const offHost = host.subscribe((event) => {
      if (event.final !== true || stopped || cleared.delete(event.requestId)) return;
      const look = (again) => safely(() => {
        const row = db.get("SELECT run_id, talk_id, talk_round, message_id FROM requests WHERE id = ?", event.requestId);
        if (!row || row.run_id) return;
        // In a discussion the next turn is thought of first, with the message
        // still waiting: it ends the talk, which would else go on while the
        // message gets ready to go (D362).
        if (row.talk_id !== null && !again) return void setTimeout(look(true), 0);
        if (openOf(event.conversationId)) return;
        // Something was asked since, and has ended too: its own end is looked at.
        const newest = db.get("SELECT message_id, talk_round FROM requests WHERE conversation_id = ? AND run_id IS NULL ORDER BY rowid DESC LIMIT 1", event.conversationId);
        if (newest.message_id !== row.message_id || newest.talk_round !== row.talk_round) return;
        // Every AI asked in this round must have completed (a group chat asks several).
        const round = db.all("SELECT status FROM requests WHERE message_id = ? AND id NOT IN (SELECT retry_of FROM requests WHERE retry_of IS NOT NULL)", row.message_id);
        // In a discussion the others go on without one that failed: its own end is what counts (D358).
        const completed = event.phase === "completed" && (row.talk_id !== null || round.every((one) => one.status === "completed"));
        afterEnd(event.conversationId, completed, "The answer before it did not finish, so it was not sent by itself.");
      });
      setTimeout(look(false), 0);
    });
    const offRuns = runs?.subscribe?.((event) => {
      if (stopped) return;
      const run = db.get("SELECT status FROM runs WHERE id = ?", event.runId);
      if (!run || ["planned", "running", "waiting_for_user"].includes(run.status)) return;
      setTimeout(safely(() => afterEnd(event.conversationId, run.status === "completed", "The run before it did not finish, so it was not sent by itself.")), 0);
    }) ?? (() => {});
    return () => {
      stopped = true;
      offHost();
      offRuns();
    };
  }

  return { send, watch };
}
