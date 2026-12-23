// What a project remembers, on record (H3, D180 to D186).
//
// Each function is one transaction together with its line in the ledger.
// What this file will not do:
//
//   - write a rule for anyone but the person, or let an AI's note be a rule;
//   - delete a note: forgotten, it stays on record and is never given to an
//     AI again, and an AI's later note that says the same is not kept;
//   - keep anything that looks like a password, a key or a code;
//   - show or give one project's notes in another. "About you" and the
//     person's rules kept for every project are the only notes that go
//     everywhere, and only when the person chose that.
//
// No Electron in this file: the tests call it with plain Node.

import { AI_KINDS, KIND_WORDS, NOTE_KINDS, chooseNotes, cleanNote, looksSecret, noteMatcher, sameNote, searchQuery } from "../domain/memory.mjs";
import { InputError } from "../domain/validate.mjs";
import { isId, newId } from "../store/ids.mjs";

const refuse = (code, message) => ({ ok: false, code, message });
const short = (text, max = 120) => (text.length > max ? `${text.slice(0, max - 1)}\u{2026}` : text);

export function createMemoryBook({ db, records }) {
  const capture = () => records.setting("memory_capture", true) !== false;

  // Where a conversation's notes belong: its project, or the chat itself when
  // it is in no project.
  function scopeOf(conversation) {
    return conversation.project_id ? { scope: "project", project_id: conversation.project_id, conversation_id: null } : { scope: "conversation", project_id: null, conversation_id: conversation.id };
  }
  const conversationOf = (id) => {
    const conversation = isId(id, "cnv") ? records.byId("conversations", id) : null;
    if (!conversation) throw new InputError("That conversation does not exist.");
    return conversation;
  };
  const noteOf = (id) => {
    const note = isId(id, "mem") ? records.byId("memory_items", id) : null;
    if (!note) throw new InputError("That note does not exist.");
    return note;
  };

  // The notes a conversation sees: its own, its project's, and the person's
  // own kept for every project. A chat moved into a project keeps the notes
  // it had, for itself alone (D362). `states` says which.
  function seenBy(conversation) {
    return conversation.project_id
      ? { sql: "((m.scope = 'project' AND m.project_id = ?) OR (m.scope = 'conversation' AND m.conversation_id = ?) OR m.scope = 'person')", values: [conversation.project_id, conversation.id] }
      : { sql: "((m.scope = 'conversation' AND m.conversation_id = ?) OR m.scope = 'person')", values: [conversation.id] };
  }
  function notesOf(conversation, states = ["kept"]) {
    const seen = seenBy(conversation);
    const marks = states.map(() => "?").join(", ");
    return db.all(`SELECT m.rowid AS row, m.* FROM memory_items m WHERE ${seen.sql} AND m.state IN (${marks}) ORDER BY m.created_at DESC, m.rowid DESC`, ...seen.values, ...states);
  }

  // The notes given with a message, best first.
  function forMessage(conversation, text) {
    const kept = notesOf(conversation);
    if (kept.length === 0) return [];
    const query = searchQuery(text);
    let ranked = [];
    if (query) {
      try {
        // The best of this chat's notes, not of every project's (D362).
        const seen = seenBy(conversation);
        const rows = db.all(`SELECT s.rowid AS row FROM memory_search s JOIN memory_items m ON m.rowid = s.rowid WHERE s.memory_search MATCH ? AND m.state = 'kept' AND ${seen.sql} ORDER BY s.rank LIMIT 60`, query, ...seen.values);
        const byRow = new Map(kept.map((note) => [note.row, note.id]));
        ranked = rows.map((row) => byRow.get(row.row)).filter(Boolean);
      } catch {
        ranked = [];
      }
    }
    return chooseNotes(kept, ranked);
  }

  // A note as the page shows it. No path, nothing else.
  function noteView(note, titles = new Map(), inProject = false) {
    const source = note.source_conversation_id ? (titles.get(note.source_conversation_id) ?? records.byId("conversations", note.source_conversation_id)?.title ?? null) : null;
    const replacement = note.replaced_by ? records.byId("memory_items", note.replaced_by) : null;
    return {
      id: note.id,
      kind: note.kind,
      kindLabel: KIND_WORDS[note.kind].short,
      body: note.body,
      everyProject: note.scope === "person",
      // In a project's chat: a note only this chat has.
      thisChat: inProject && note.scope === "conversation",
      writtenBy: note.written_by,
      // A rule the lead wrote on the person's word is theirs, with its name beside it (D231).
      writer: note.written_by === "person" ? (note.writer_label ? `${note.writer_label}, for you` : "you") : (note.writer_label ?? "an AI"),
      sourceConversationId: note.source_conversation_id,
      sourceConversation: source || null,
      sourceMessageId: note.source_message_id,
      pinned: note.pinned === 1,
      state: note.state,
      replacedBy: replacement ? replacement.body : null,
      isNew: note.seen === 0 && note.written_by === "ai",
      at: note.created_at,
    };
  }

  // Everything the Memory tab shows for a conversation, grouped by kind.
  function viewOf(conversationId, { search = null } = {}) {
    const conversation = isId(conversationId, "cnv") ? records.byId("conversations", conversationId) : null;
    if (!conversation) return null;
    let notes = notesOf(conversation, ["kept", "replaced"]);
    if (search !== null && search.trim() !== "") {
      const matches = noteMatcher(search);
      notes = notes.filter((note) => matches(note.body));
    }
    const titles = new Map();
    const project = conversation.project_id ? records.byId("projects", conversation.project_id) : null;
    return {
      capture: capture(),
      scope: project ? `the whole ${project.name} project` : "this chat (it is in no project)",
      projectName: project?.name ?? null,
      search: search ?? "",
      groups: NOTE_KINDS.map((kind) => ({ kind, title: KIND_WORDS[kind].title, hint: KIND_WORDS[kind].hint, notes: notes.filter((note) => note.kind === kind).map((note) => noteView(note, titles, project !== null)) })),
      count: notes.filter((note) => note.state === "kept").length,
      newCount: notes.filter((note) => note.state === "kept" && note.seen === 0 && note.written_by === "ai").length,
    };
  }
  // The newest few, for the side panel.
  const recentOf = (conversation, n = 3) => notesOf(conversation).slice(0, n).map((note) => noteView(note));
  // What the messages of a chat led to: the notes kept from each one's round.
  // Read once for the chat, not once for each message (D362).
  function notedIn(conversationId) {
    const byMessage = new Map();
    for (const note of db.all("SELECT * FROM memory_items WHERE source_conversation_id = ? AND source_message_id IS NOT NULL AND written_by = 'ai' AND state = 'kept' ORDER BY created_at, rowid", conversationId)) byMessage.set(note.source_message_id, [...(byMessage.get(note.source_message_id) ?? []), note]);
    return (messageId) => (byMessage.get(messageId) ?? []).map((note) => noteView(note));
  }

  // ---- what the person does --------------------------------------------------------------
  function add({ conversationId, kind, body, everyProject = false }) {
    const conversation = conversationOf(conversationId);
    if (conversation.origin === "fixture") throw new InputError("The sample workspace keeps no notes. Add it in a chat of your own.");
    if (!NOTE_KINDS.includes(kind)) throw new InputError("Choose what kind of note it is.");
    const text = cleanNote(body);
    if (text === "") throw new InputError("Write the note first.");
    if (looksSecret(text)) return refuse("secret", "That looks like a password, a key or a code. Notes never keep those. Nothing was saved.");
    const person = everyProject === true && (kind === "about_you" || kind === "rule");
    const where = kind === "about_you" ? { scope: "person", project_id: null, conversation_id: null } : person ? { scope: "person", project_id: null, conversation_id: null } : scopeOf(conversation);
    const id = newId("mem");
    records.tx(() => {
      const at = records.iso();
      records.insert("memory_items", { id, ...where, kind, body: text, written_by: "person", writer_label: null, source_message_id: null, source_conversation_id: conversation.id, pinned: 0, state: "kept", replaced_by: null, seen: 1, created_at: at, updated_at: at });
      records.event({ type: "memory.added", projectId: conversation.project_id, conversationId: conversation.id, subjectId: id, summary: `You added ${kind === "rule" ? "a rule" : "a note"} to ${where.scope === "person" ? "every project" : "this project\u{2019}s memory"}: \u{201c}${short(text)}\u{201d}`, data: { kind, scope: where.scope } });
    });
    return { ok: true, id };
  }

  // The person's own words replace a note's. An AI's note changed by the
  // person becomes the person's.
  function change({ id, body }) {
    const note = noteOf(id);
    if (note.state !== "kept") return refuse("not_kept", "Only a note that is kept can be changed.");
    const text = cleanNote(body);
    if (text === "") throw new InputError("A note cannot be empty. Forget it instead.");
    if (looksSecret(text)) return refuse("secret", "That looks like a password, a key or a code. Notes never keep those. Nothing was changed.");
    records.tx(() => {
      const at = records.iso();
      records.update("memory_items", id, { body: text, written_by: "person", writer_label: null, seen: 1, updated_at: at });
      records.event({ type: "memory.changed", projectId: note.project_id, subjectId: id, summary: `You changed a note to \u{201c}${short(text)}\u{201d}.`, data: { kind: note.kind } });
    });
    return { ok: true, id };
  }

  function pin({ id, pinned }) {
    const note = noteOf(id);
    if (note.state !== "kept") return refuse("not_kept", "Only a note that is kept can be pinned.");
    records.tx(() => {
      records.update("memory_items", id, { pinned: pinned === true ? 1 : 0, seen: 1, updated_at: records.iso() });
      records.event({ type: pinned === true ? "memory.pinned" : "memory.unpinned", projectId: note.project_id, subjectId: id, summary: `You ${pinned === true ? "pinned" : "unpinned"} the note \u{201c}${short(note.body)}\u{201d}.` });
    });
    return { ok: true, id };
  }

  // A pinned note stays marked as pinned, so that it is pinned again if it is
  // brought back. `undo` takes back what the note-taker wrote: a note it had
  // replaced is kept again (D362).
  function forget({ id, undo = false }) {
    const note = noteOf(id);
    if (note.state === "forgotten") return { ok: true, id };
    records.tx(() => {
      const at = records.iso();
      const back = undo ? db.all("SELECT id, body FROM memory_items WHERE state = 'replaced' AND replaced_by = ?", id) : [];
      records.update("memory_items", id, { state: "forgotten", replaced_by: null, seen: 1, updated_at: at });
      for (const old of back) records.update("memory_items", old.id, { state: "kept", replaced_by: null, updated_at: at });
      records.event({ type: "memory.forgotten", projectId: note.project_id, subjectId: id, summary: `You told the app to forget \u{201c}${short(note.body)}\u{201d}. No AI is given it again.${back.length > 0 ? ` ${back.map((old) => `\u{201c}${short(old.body, 60)}\u{201d}`).join(" and ")}, which it had replaced, ${back.length === 1 ? "is" : "are"} kept again.` : ""}`, data: { kind: note.kind, ...(back.length > 0 ? { keptAgain: back.map((old) => old.id) } : {}) } });
    });
    return { ok: true, id };
  }

  // Undo of a forget, or Bring back on a replaced note: the note is kept
  // again. The note kept in its place is replaced by it in turn, so that the
  // act can be turned round (D362); but one that more chats see than this one
  // stays, and so does a rule in place of a note that was none.
  const WIDTH = { conversation: 0, project: 1, person: 2 };
  function inPlaceOf(note) {
    const met = new Set();
    let next = note;
    while (next?.state === "replaced" && !met.has(next.id)) {
      met.add(next.id);
      next = records.byId("memory_items", next.replaced_by);
    }
    if (!next || next.state !== "kept" || next.id === note.id) return null;
    return WIDTH[next.scope] <= WIDTH[note.scope] && (next.kind !== "rule" || note.kind === "rule") ? next : null;
  }
  function restore({ id }) {
    const note = noteOf(id);
    if (note.state === "kept") return refuse("not_forgotten", "That note is kept already.");
    const other = inPlaceOf(note);
    records.tx(() => {
      const at = records.iso();
      records.update("memory_items", id, { state: "kept", replaced_by: null, updated_at: at });
      if (other) records.update("memory_items", other.id, { state: "replaced", replaced_by: id, updated_at: at });
      records.event({ type: "memory.restored", projectId: note.project_id, subjectId: id, summary: `You brought back the note \u{201c}${short(note.body)}\u{201d}${other ? `, in place of \u{201c}${short(other.body, 60)}\u{201d}` : ""}.`, ...(other ? { data: { replaces: other.id } } : {}) });
    });
    return { ok: true, id };
  }

  // ---- what the lead does for the person (H6, D229 to D235) -------------------------------
  // A note the AI answering the person adds, corrects or forgets because the
  // person asked it to, or would clearly want it. A rule is written only on
  // the person's yes, or because the person let it learn that kind of
  // change: it stays the person's rule (written_by "person", as D180 wants
  // of every rule), with the AI's name kept beside it.
  function addByLead({ conversationId, kind, body, writer, everyProject = false }) {
    const conversation = conversationOf(conversationId);
    if (!NOTE_KINDS.includes(kind)) throw new InputError("Choose what kind of note it is.");
    const text = cleanNote(body);
    if (text === "") throw new InputError("The note is empty.");
    if (looksSecret(text)) return refuse("secret", "That looks like a password, a key or a code. Notes never keep those. Nothing was saved.");
    const rule = kind === "rule";
    const where = kind === "about_you" || (rule && everyProject === true) ? { scope: "person", project_id: null, conversation_id: null } : scopeOf(conversation);
    const label = String(writer ?? "The AI").slice(0, 60);
    const id = newId("mem");
    records.tx(() => {
      const at = records.iso();
      records.insert("memory_items", { id, ...where, kind, body: text, written_by: rule ? "person" : "ai", writer_label: label, source_message_id: null, source_conversation_id: conversation.id, pinned: 0, state: "kept", replaced_by: null, seen: 1, created_at: at, updated_at: at });
      records.event({ type: "memory.added", projectId: conversation.project_id, conversationId: conversation.id, subjectId: id, summary: `${label} added ${rule ? "a rule" : "a note"} to ${where.scope === "person" ? "every project" : "this project\u{2019}s memory"} for you: \u{201c}${short(text)}\u{201d}`, data: { kind, scope: where.scope, by: label } });
    });
    return { ok: true, id };
  }
  function changeByLead({ id, body, writer }) {
    const note = noteOf(id);
    if (note.state !== "kept") return refuse("not_kept", "Only a note that is kept can be changed.");
    const text = cleanNote(body);
    if (text === "") throw new InputError("A note cannot be empty.");
    if (looksSecret(text)) return refuse("secret", "That looks like a password, a key or a code. Notes never keep those. Nothing was changed.");
    const label = String(writer ?? "The AI").slice(0, 60);
    records.tx(() => {
      records.update("memory_items", id, { body: text, written_by: note.kind === "rule" ? "person" : "ai", writer_label: label, seen: 1, updated_at: records.iso() });
      records.event({ type: "memory.changed", projectId: note.project_id, subjectId: id, summary: `${label} changed ${note.kind === "rule" ? "a rule" : "a note"} for you to \u{201c}${short(text)}\u{201d}.`, data: { kind: note.kind, by: label } });
    });
    return { ok: true, id };
  }
  function forgetByLead({ id, writer }) {
    const note = noteOf(id);
    if (note.state === "forgotten") return { ok: true, id };
    const label = String(writer ?? "The AI").slice(0, 60);
    records.tx(() => {
      records.update("memory_items", id, { state: "forgotten", replaced_by: null, seen: 1, updated_at: records.iso() });
      records.event({ type: "memory.forgotten", projectId: note.project_id, subjectId: id, summary: `${label} forgot \u{201c}${short(note.body)}\u{201d} for you. No AI is given it again.`, data: { kind: note.kind, by: label } });
    });
    return { ok: true, id };
  }
  // The person's undo of such a change: the note as it read, by whom it was.
  function undoChange({ id, body, written_by, writer_label }) {
    const note = noteOf(id);
    records.tx(() => {
      records.update("memory_items", id, { body, written_by: note.kind === "rule" ? "person" : written_by, writer_label: writer_label ?? null, updated_at: records.iso() });
      records.event({ type: "memory.changed", projectId: note.project_id, subjectId: id, summary: `You undid a change: the ${note.kind === "rule" ? "rule" : "note"} reads \u{201c}${short(body)}\u{201d} again.`, data: { kind: note.kind, undo: true } });
    });
    return { ok: true, id };
  }

  // The person has looked at the notes: nothing is new any more.
  function markSeen({ conversationId }) {
    const conversation = conversationOf(conversationId);
    const ids = notesOf(conversation).filter((note) => note.seen === 0).map((note) => note.id);
    if (ids.length === 0) return { ok: true, seen: 0 };
    records.tx(() => {
      for (const id of ids) records.update("memory_items", id, { seen: 1 });
    });
    return { ok: true, seen: ids.length };
  }

  function setCapture(on) {
    records.tx(() => {
      records.setSetting("memory_capture", on === true);
      records.event({ type: on === true ? "memory.capture_on" : "memory.capture_off", summary: on === true ? "You turned on remembering by itself." : "You turned off remembering by itself. Notes you add yourself are still kept." });
    });
  }

  // ---- what the note-taker wrote ---------------------------------------------------------
  // Notes an AI wrote after one round. Each is checked again here: a kind an
  // AI may write, nothing that looks secret, nothing kept or forgotten that
  // says the same. A note it says it replaces must be one an AI wrote, in the
  // same place, and not a rule, a decided or a pinned one; else the new note
  // is kept beside it (D362).
  function addFromAi({ conversationId, messageId, notes, writer }) {
    const conversation = conversationOf(conversationId);
    if (!capture()) return { ok: true, added: [] };
    const seen = notesOf(conversation, ["kept", "forgotten", "replaced"]);
    const kept = notesOf(conversation);
    const added = [];
    records.tx(() => {
      const at = records.iso();
      for (const entry of Array.isArray(notes) ? notes : []) {
        if (!AI_KINDS.includes(entry?.kind)) continue;
        const body = cleanNote(entry.body);
        if (body === "" || looksSecret(body) || seen.some((note) => sameNote(note.body, body)) || added.some((note) => sameNote(note.body, body))) continue;
        const where = entry.kind === "about_you" ? { scope: "person", project_id: null, conversation_id: null } : scopeOf(conversation);
        const id = newId("mem");
        records.insert("memory_items", { id, ...where, kind: entry.kind, body, written_by: "ai", writer_label: String(writer ?? "an AI").slice(0, 60), source_message_id: messageId, source_conversation_id: conversation.id, pinned: 0, state: "kept", replaced_by: null, seen: 0, created_at: at, updated_at: at });
        const old = entry.replaces ? kept.find((note) => note.id === entry.replaces && note.written_by === "ai" && note.kind !== "rule" && note.kind !== "decided" && note.pinned === 0 && note.scope === where.scope && note.project_id === where.project_id && note.conversation_id === where.conversation_id) : null;
        if (old) records.update("memory_items", old.id, { state: "replaced", replaced_by: id, updated_at: at });
        added.push({ id, kind: entry.kind, body });
        records.event({ actor: "app", type: "memory.noted", projectId: conversation.project_id, conversationId: conversation.id, subjectId: id, summary: `${writer} noted for ${where.scope === "person" ? "every project" : "this project"}: \u{201c}${short(body)}\u{201d}${old ? ` (it replaces \u{201c}${short(old.body, 60)}\u{201d})` : ""}.`, data: { kind: entry.kind, messageId, replaces: old?.id ?? null } });
      }
    });
    return { ok: true, added };
  }

  return { capture, setCapture, scopeOf, notesOf, forMessage, viewOf, recentOf, notedIn, noteView, add, change, pin, forget, restore, markSeen, addFromAi, addByLead, changeByLead, forgetByLead, undoChange };
}
