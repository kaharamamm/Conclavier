// Memories brought in from the person's other apps (H7, your own setup, D305;
// the approved page design/h7-own-setup/, screens D to I).
//
// What holds:
//
//   - Nothing is read before the person's Bring in or Update; nothing runs by
//     itself. What was read once (the same source, place and words) is never
//     read in again.
//   - Exact repeats are merged by their words. What is left is sorted by one
//     AI of the person's (the note-taker's choice, Claude first), which only
//     says which notes say the same and which disagree: it writes nothing and
//     chooses nothing. When no AI can sort, nothing comes in unsorted.
//   - The same thing said twice becomes one note that keeps every place it
//     came from. A note the same as a line of the person's rules files does
//     not come in: the rules file already says it.
//   - Two that disagree wait for the person, side by side, with no choice made
//     in advance. Neither side of a disagreement is given to an AI until the
//     person has decided; a note of Conclavier already kept stays as it is
//     meanwhile, and a rules file is never written.
//   - A memory of a folder that is not a project here waits until the folder
//     is linked to a project.
//   - A memory becomes a note an AI wrote (never a rule, never a decision),
//     with its whole text kept beside it for read_note.
//   - Each check also sorts Conclavier's own notes made or changed since the
//     last one, so a note the note-taker or the lead wrote that repeats or
//     contradicts another is found the same way. Of notes that say the same,
//     one the person wrote is never changed; a disagreement is a card.

import { cleanNote, looksSecret, sameNote } from "../domain/memory.mjs";
import { InputError } from "../domain/validate.mjs";
import { newId } from "../store/ids.mjs";
import { claudeCodeMemories, folderKey, memorySources, readSortAnswer, rulesLines, SORT_INSTRUCTIONS, sortInput } from "../setup/memories.mjs";

const SORT_MS = 300_000;
// How many new memories one sorting request reads at most, beside what is kept.
const SORT_NEW = 150;
const DECISIONS = ["left", "right", "both", "own"];

// The model that sorts: a middle one where the AI has it, else the note-taker's.
export function sortModel(models, fallback) {
  return models.find((model) => /sonnet/i.test(model)) ?? fallback;
}

export function createMemoryImports({ db, records, home = null, noteTaker = null, recordUsage = () => {}, log = () => {}, sources = null }) {
  let busy = null;
  const now = () => records.iso();
  // The sources, as tests give them or as read from the home folder.
  const readMemories = () => (sources?.memories ? sources.memories() : claudeCodeMemories(home));
  const readRules = () => (sources?.rules ? sources.rules() : rulesLines(home));

  // The project a folder of Claude Code's belongs to: the project linked to it.
  function projectOfFolder(folder) {
    if (!folder) return null;
    // A claude.ai project's memory (D308): the Conclavier project made for that project.
    if (folder.startsWith("claude.ai:")) {
      const id = (records.setting("export_projects", {}) ?? {})[`claude_ai:${folder.slice("claude.ai:".length)}`] ?? null;
      return id && db.get("SELECT 1 FROM projects WHERE id = ? AND archived_at IS NULL", id) ? id : null;
    }
    const key = folder.toLowerCase();
    for (const row of db.all("SELECT f.project_id, f.path FROM project_folders f JOIN projects p ON p.id = f.project_id WHERE p.archived_at IS NULL")) if (folderKey(row.path) === key) return row.project_id;
    return null;
  }

  const keptNotes = (projectId) =>
    projectId ? db.all("SELECT * FROM memory_items WHERE state = 'kept' AND ((scope = 'project' AND project_id = ?) OR scope = 'person') ORDER BY created_at, rowid", projectId) : db.all("SELECT * FROM memory_items WHERE state = 'kept' AND scope = 'person' ORDER BY created_at, rowid");

  function insertNote(item, { body = item.body, kind = item.kind, by = "ai", label = item.label } = {}) {
    const id = newId("mem");
    const at = now();
    const person = item.project_id === null;
    records.insert("memory_items", { id, scope: person ? "person" : "project", project_id: person ? null : item.project_id, conversation_id: null, kind: person && kind !== "rule" ? "about_you" : kind, body, written_by: by, writer_label: by === "ai" ? label : null, source_message_id: null, source_conversation_id: null, pinned: 0, state: "kept", replaced_by: null, seen: 0, created_at: at, updated_at: at });
    return id;
  }
  const addSource = (noteId, importId) => db.run("INSERT OR IGNORE INTO memory_sources (note_id, import_id) VALUES (?, ?)", noteId, importId);
  const setImport = (id, fields) => {
    const keys = Object.keys(fields);
    db.run(`UPDATE memory_imports SET ${keys.map((key) => `${key} = ?`).join(", ")}, updated_at = ? WHERE id = ?`, ...keys.map((key) => fields[key]), now(), id);
  };
  // The same words read twice in one Bring in wait on the first of them.
  const twinsOf = (id) => db.all("SELECT id FROM memory_imports WHERE same_as = ? AND note_id IS NULL", `id:${id}`).map((row) => row.id);
  function bring(item) {
    const noteId = insertNote(item);
    addSource(noteId, item.id);
    setImport(item.id, { state: "brought", note_id: noteId });
    for (const twin of twinsOf(item.id)) {
      addSource(noteId, twin);
      setImport(twin, { state: "same", note_id: noteId });
    }
    return noteId;
  }
  function sameAs(importId, noteId) {
    addSource(noteId, importId);
    setImport(importId, { state: "same", note_id: noteId });
    for (const twin of twinsOf(importId)) {
      addSource(noteId, twin);
      setImport(twin, { note_id: noteId });
    }
  }

  // ---- reading ------------------------------------------------------------------------
  // Reads every source and keeps what is new. Exact repeats are merged here.
  function read(batchId, extra = []) {
    const counts = { read: 0, already: 0, same: 0, waiting: 0, toSort: 0 };
    const memories = [...readMemories(), ...extra];
    const rules = readRules();
    for (const memory of memories) {
      counts.read += 1;
      if (db.get("SELECT 1 FROM memory_imports WHERE source = ? AND source_key = ? AND fingerprint = ?", memory.source, memory.key, memory.fingerprint)) {
        counts.already += 1;
        continue;
      }
      // A memory of an export names its Conclavier project itself.
      const projectId = memory.person ? null : memory.projectId !== undefined ? memory.projectId : projectOfFolder(memory.folder);
      const id = newId("imp");
      const at = now();
      const row = { id, batch_id: batchId, source: memory.source, source_key: memory.key, label: memory.label, fingerprint: memory.fingerprint, folder: memory.folder ?? null, person: memory.person ? 1 : 0, kind: memory.person ? "about_you" : memory.kind, body: memory.body, full_text: memory.fullText ?? null, written_at: memory.writtenAt ?? null, state: "to_sort", project_id: projectId, note_id: null, same_as: null, created_at: at, updated_at: at };
      if (!memory.person && !projectId) row.state = "waiting_project";
      records.insert("memory_imports", row);
      if (row.state === "waiting_project") {
        counts.waiting += 1;
        continue;
      }
      // The same words as a line of the person's rules files, or a note kept here.
      const rule = rules.find((line) => sameNote(line.text, row.body));
      if (rule) {
        setImport(id, { state: "same", same_as: rule.label });
        counts.same += 1;
        continue;
      }
      const note = keptNotes(projectId).find((kept) => sameNote(kept.body, row.body));
      if (note) {
        sameAs(id, note.id);
        counts.same += 1;
        continue;
      }
      // Or the same words as a memory read before (this time or earlier): one
      // waiting to be sorted or on a card waits with it, and one the person
      // turned down stays turned down (review of D307, finding 1).
      const twin = db.all("SELECT * FROM memory_imports WHERE id <> ? AND state IN ('to_sort','disagrees','declined') AND project_id IS ? ORDER BY rowid", id, projectId).find((other) => sameNote(other.body, row.body));
      if (twin) {
        setImport(id, { state: twin.state === "to_sort" ? "same" : twin.state, same_as: `id:${twin.id}` });
        counts.same += 1;
        continue;
      }
      counts.toSort += 1;
    }
    // A memory that waited for its folder, now linked to a project, is sorted now.
    for (const waiting of db.all("SELECT id, folder FROM memory_imports WHERE state = 'waiting_project'")) {
      const projectId = projectOfFolder(waiting.folder);
      if (projectId) {
        setImport(waiting.id, { state: "to_sort", project_id: projectId, batch_id: batchId });
        counts.toSort += 1;
        counts.waiting = Math.max(0, counts.waiting - 1);
      }
    }
    return { counts, rules };
  }

  // ---- sorting ------------------------------------------------------------------------
  // One place at a time: the person's own notes, then each project's.
  // Conclavier's own notes made or changed since the last check are sorted
  // with them (D307, the owner: "yes add it"), against everything kept.
  async function sortPlace(sorter, projectId, rules, batchId, counts, freshNotes) {
    const mine = freshNotes.filter((note) => (note.scope === "person" ? null : note.project_id) === projectId);
    const fresh = [...db.all("SELECT * FROM memory_imports WHERE state = 'to_sort' AND project_id IS ? ORDER BY written_at, rowid", projectId).map((item) => ({ item })), ...mine.map((note) => ({ note }))];
    if (fresh.length === 0) return;
    for (let start = 0; start < fresh.length; start += SORT_NEW) {
      const chunk = fresh.slice(start, start + SORT_NEW);
      // What is kept now, read again for each part: notes brought in by an
      // earlier part, and fresh notes already sorted, are compared too.
      const later = new Set(fresh.slice(start).filter((entry) => entry.note).map((entry) => entry.note.id));
      const kept = keptNotes(projectId).filter((note) => !later.has(note.id));
      const items = new Map();
      let n = 0;
      const add = (type, ref, text, from, extra = {}) => {
        n += 1;
        const id = `${type[0]}${n}`;
        items.set(id, { id, type, ref, text, from, ...extra });
      };
      for (const line of rules) add("rule", line.fingerprint, line.text, line.label, { line });
      for (const note of kept) add("note", note.id, note.body, note.written_by === "person" ? "kept in Conclavier, written by the person" : "kept in Conclavier", { note });
      for (const { item, note } of chunk) {
        if (item) add("import", item.id, item.body, `${item.label}${item.written_at ? `, ${item.written_at.slice(0, 10)}` : ""}`, { item });
        else add("fresh", note.id, note.body, note.written_by === "person" ? "new in Conclavier, written by the person" : "new in Conclavier", { note });
      }
      const text = `${SORT_INSTRUCTIONS}\n\n${sortInput([...items.values()])}`;
      const answer = await noteTaker.ask(sorter, text, { outputChars: 16_000, mostChars: 24_000, ms: SORT_MS, model: sorter.sortModel });
      if (answer.tokens) {
        try {
          recordUsage({ kind: "tokens", origin: "provider_reported", certainty: "reported", scope: "connection", connectionId: sorter.connection.id, unit: "tokens", value: (answer.tokens.input ?? 0) + (answer.tokens.output ?? 0), detail: { memorySorting: true, batchId, ...answer.tokens }, sourceLabel: `Reported by ${sorter.adapter.label ?? sorter.adapter.id}, for sorting memories brought in`, observedAt: now() }, { adapter: sorter.adapter.id });
        } catch (error) {
          log(`the sorting's usage could not be recorded: ${error?.message ?? error}`);
        }
      }
      const sorted = readSortAnswer(answer.said, [...items.keys()]);
      if (!sorted) throw new Error("its answer could not be read");
      records.tx(() => apply(sorted, items, projectId, batchId, counts));
    }
  }

  const sideOf = (entry) => {
    if (entry.type === "rule") return { type: "rule", ref: entry.ref, text: entry.line.text, label: entry.line.label, at: null };
    if (entry.type === "note" || entry.type === "fresh") return { type: "note", ref: entry.ref, text: entry.note.body, label: entry.note.written_by === "person" ? "Conclavier, written by you" : `Conclavier${entry.note.writer_label ? `, ${entry.note.writer_label}` : ""}`, at: entry.note.created_at };
    return { type: "import", ref: entry.ref, text: entry.item.body, label: entry.item.label, at: entry.item.written_at };
  };
  // Which side of a disagreement is shown on the left: what was here first.
  const RANK = Object.freeze({ rule: 0, note: 1, fresh: 2, import: 3 });
  const pairKey = (a, b) => [`${a.type}:${a.type === "rule" ? a.ref : a.text}`, `${b.type}:${b.type === "rule" ? b.ref : b.text}`].sort().join("\n");

  function apply(sorted, items, projectId, batchId, counts) {
    const held = new Set();
    const settled = new Set();
    const before = { disagree: counts.disagree, same: counts.same, brought: counts.brought };
    for (const [a, b] of sorted.disagree) {
      const left = items.get(a);
      const right = items.get(b);
      const isNew = (entry) => entry.type === "import" || entry.type === "fresh";
      if (!isNew(left) && !isNew(right) && !(left.type === "rule" && right.type === "rule")) continue;
      // What was here on the left, what is newer on the right.
      const [l, r] = RANK[left.type] <= RANK[right.type] ? [sideOf(left), sideOf(right)] : [sideOf(right), sideOf(left)];
      const key = pairKey(l, r);
      const existing = db.get("SELECT * FROM memory_conflicts WHERE pair_key = ?", key);
      if (existing) {
        // The same disagreement again: a new memory waits with the one on the
        // card, or is turned down or merged as that one was (finding 1).
        for (const entry of [left, right]) {
          if (entry.type !== "import" || settled.has(entry.ref)) continue;
          const side = [[existing.left_type, existing.left_ref], [existing.right_type, existing.right_ref]].find(([type, ref]) => type === "import" && ref !== entry.ref);
          const other = side ? db.get("SELECT * FROM memory_imports WHERE id = ?", side[1]) : null;
          if (!other) continue;
          if (other.state === "brought" && other.note_id) sameAs(entry.ref, other.note_id);
          else setImport(entry.ref, { state: other.state === "declined" ? "declined" : "disagrees", same_as: `id:${other.id}` });
          settled.add(entry.ref);
        }
        continue;
      }
      // Two lines of the person's rules files are theirs everywhere, not one project's.
      records.insert("memory_conflicts", { id: newId("mcf"), batch_id: batchId, project_id: l.type === "rule" && r.type === "rule" ? null : projectId, left_type: l.type, left_ref: l.ref, left_text: l.text, left_label: l.label, left_at: l.at, right_type: r.type, right_ref: r.ref, right_text: r.text, right_label: r.label, right_at: r.at, pair_key: key, state: "open", decision: null, note_id: null, created_at: now(), decided_at: null });
      counts.disagree += 1;
      for (const entry of [left, right]) if (entry.type === "import") held.add(entry.ref);
    }
    for (const id of held) setImport(id, { state: "disagrees" });
    const done = new Set([...held, ...settled]);
    for (const group of sorted.same) {
      const members = group.map((id) => items.get(id)).filter((entry) => !(entry.type === "import" && done.has(entry.ref)));
      const fresh = members.filter((entry) => entry.type === "import");
      if (members.length < 2 || (fresh.length === 0 && !members.some((entry) => entry.type === "fresh"))) continue;
      const rule = members.find((entry) => entry.type === "rule");
      if (rule) {
        // A rules file already says it: a memory does not come in. A note of
        // Conclavier is left as it is: the person may change the file.
        for (const entry of fresh) setImport(entry.ref, { state: "same", same_as: rule.line.label });
      } else {
        const notes = members.filter((entry) => entry.type === "note" || entry.type === "fresh").map((entry) => entry.note);
        const into = notes.find((note) => note.written_by === "person") ?? [...notes].sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)))[0];
        // Notes of Conclavier that say the same: the person's own, or the newest,
        // stays; another an AI wrote is replaced by it. One the person wrote is
        // never changed by the sorting.
        // Only a note of the same place and kind, never pinned, never a decision
        // or a rule (review of D307, finding 2).
        for (const note of notes) {
          if (note.id === into.id || note.written_by === "person") continue;
          if (note.pinned || note.kind === "decided" || note.kind === "rule" || note.kind !== into.kind || note.scope !== into.scope || (note.project_id ?? null) !== (into.project_id ?? null)) continue;
          if (db.run("UPDATE memory_items SET state = 'replaced', replaced_by = ?, updated_at = ? WHERE id = ? AND state = 'kept'", into.id, now(), note.id).changes > 0) counts.same += 1;
        }
        let noteId = into?.id ?? null;
        if (!noteId) {
          // Only memories: the newest of them comes in, with all of them as its places.
          const newest = [...fresh].sort((a, b) => String(b.item.written_at ?? "").localeCompare(String(a.item.written_at ?? "")))[0];
          noteId = bring(newest.item);
          counts.brought += 1;
        }
        for (const entry of fresh) {
          if (db.get("SELECT state FROM memory_imports WHERE id = ?", entry.ref).state === "brought") continue;
          sameAs(entry.ref, noteId);
        }
      }
      counts.same += fresh.filter((entry) => db.get("SELECT state FROM memory_imports WHERE id = ?", entry.ref).state === "same").length;
      fresh.forEach((entry) => done.add(entry.ref));
    }
    for (const entry of items.values()) {
      if (entry.type !== "import" || done.has(entry.ref)) continue;
      if (db.get("SELECT state FROM memory_imports WHERE id = ?", entry.ref).state !== "to_sort") continue;
      bring(entry.item);
      counts.brought += 1;
    }
    const changed = { disagree: counts.disagree - before.disagree, same: counts.same - before.same, brought: counts.brought - before.brought };
    if (changed.disagree + changed.same + changed.brought > 0) records.event({ type: "memory.import_sorted", projectId, summary: `Memories sorted: ${changed.brought} new notes, ${changed.same} the same as another, ${changed.disagree} that disagree wait for you.`, data: { batchId, ...changed } });
  }

  // ---- the person's press -------------------------------------------------------------
  // Bring in (or Update): read, merge what is the same, and sort the rest.
  // `sorters` may be given by a test.
  // Resolves when it is done; the page polls `state`.
  // `extra`: memories read from an export the person chose (claude.ai).
  function bringIn({ extra = [] } = {}) {
    if (busy) throw new InputError("Your memories are being brought in already.");
    if (!home && !sources && extra.length === 0) throw new InputError("Your other apps' memories cannot be read here.");
    const batchId = newId("mib");
    const at = now();
    // Conclavier's own notes made or changed since the last check began, taken
    // now: one changed while that check ran was not seen by it (D362). The
    // notes that check itself brought in are not among them.
    const before = db.get("SELECT id, started_at, ended_at FROM memory_import_batches WHERE state = 'done' ORDER BY ended_at DESC, rowid DESC LIMIT 1") ?? null;
    const freshNotes = before
      ? db.all("SELECT * FROM memory_items m WHERE state = 'kept' AND scope IN ('person','project') AND updated_at > ? AND NOT (updated_at = created_at AND created_at <= ? AND EXISTS (SELECT 1 FROM memory_imports i WHERE i.note_id = m.id AND i.batch_id = ? AND i.state = 'brought')) ORDER BY created_at, rowid", before.started_at, before.ended_at, before.id)
      : db.all("SELECT * FROM memory_items WHERE state = 'kept' AND scope IN ('person','project') ORDER BY created_at, rowid");
    let read0;
    records.tx(() => {
      records.insert("memory_import_batches", { id: batchId, started_at: at, ended_at: null, state: "sorting", sorter: null, counts_json: "{}", failure: null });
      read0 = read(batchId, extra);
      records.event({ type: "memory.import_started", summary: `Your memories were read: ${read0.counts.read} found, ${read0.counts.read - read0.counts.already} new or changed.`, data: { batchId, ...read0.counts } });
    });
    const counts = { ...read0.counts, checked: freshNotes.length, disagree: 0, brought: 0 };
    busy = (async () => {
      const finish = (state, failure = null, sorter = null) =>
        records.tx(() => {
          db.run("UPDATE memory_import_batches SET state = ?, ended_at = ?, counts_json = ?, failure = ?, sorter = COALESCE(?, sorter) WHERE id = ?", state, now(), JSON.stringify(counts), failure, sorter, batchId);
          records.event({ type: state === "done" ? "memory.import_done" : "memory.import_not_sorted", summary: state === "done" ? `Your memories were brought in: ${counts.brought} new notes, ${counts.same} the same as one already here, ${counts.disagree} that disagree wait for you, ${counts.waiting} wait for their folder to be a project.` : `Your memories were read but not sorted: ${failure} Nothing came in unsorted.`, data: { batchId, ...counts } });
        });
      const places = [...new Set([...db.all("SELECT DISTINCT project_id FROM memory_imports WHERE state = 'to_sort'").map((row) => row.project_id), ...freshNotes.map((note) => (note.scope === "person" ? null : note.project_id))])];
      if (places.length === 0) return finish("done");
      const sorters = noteTaker ? noteTaker.candidates(null) : [];
      if (sorters.length === 0) return finish("not_sorted", "No AI of yours could sort them now.");
      const sorter = { ...sorters[0], sortModel: sortModel(sorters[0].models ?? [], sorters[0].model) };
      const label = `${sorter.name} (${sorter.sortModel})`;
      db.run("UPDATE memory_import_batches SET sorter = ? WHERE id = ?", label, batchId);
      try {
        for (const projectId of places.sort((a, b) => (a === null ? -1 : b === null ? 1 : 0))) await sortPlace(sorter, projectId, read0.rules, batchId, counts, freshNotes);
      } catch (error) {
        return finish("not_sorted", `${label} could not sort them: ${String(error?.message ?? error).slice(0, 200)}.`, label);
      }
      return finish("done", null, label);
    })()
      .catch((error) => log(`bringing in memories failed: ${error?.message ?? error}`))
      .finally(() => {
        busy = null;
      });
    return { ok: true, batchId };
  }

  // What the page shows: the sources (counts only), the last batch, the
  // disagreements waiting, and what waits for a project.
  function state() {
    const last = db.get("SELECT * FROM memory_import_batches ORDER BY started_at DESC, rowid DESC LIMIT 1");
    const open = db.all("SELECT * FROM memory_conflicts WHERE state = 'open' ORDER BY created_at, rowid");
    const waiting = db.get("SELECT count(*) AS n, count(DISTINCT folder) AS folders FROM memory_imports WHERE state = 'waiting_project'");
    const totals = Object.fromEntries(db.all("SELECT state, count(*) AS n FROM memory_imports GROUP BY state").map((row) => [row.state, row.n]));
    return {
      sources: memorySources(home),
      busy: busy !== null,
      last: last ? { at: last.ended_at ?? last.started_at, state: last.state, sorter: last.sorter, failure: last.failure, counts: JSON.parse(last.counts_json || "{}") } : null,
      totals,
      waiting: { notes: waiting.n, folders: waiting.folders },
      conflicts: open.map((row) => ({ id: row.id, left: { text: row.left_text, label: row.left_label, at: row.left_at, rule: row.left_type === "rule" }, right: { text: row.right_text, label: row.right_label, at: row.right_at, rule: row.right_type === "rule" }, project: row.project_id ? (records.byId("projects", row.project_id)?.name ?? null) : null })),
    };
  }

  // The person's decision on one disagreement. Nothing is picked for them.
  function decide({ id, choice, text = null }) {
    const row = typeof id === "string" ? db.get("SELECT * FROM memory_conflicts WHERE id = ?", id) : null;
    if (!row) throw new InputError("That disagreement does not exist.");
    if (row.state !== "open") throw new InputError("That disagreement was decided already.");
    if (!DECISIONS.includes(choice)) throw new InputError("Choose one side, both, or your own words.");
    const own = choice === "own" ? cleanNote(text) : null;
    if (choice === "own" && !own) throw new InputError("Write the note you want to keep.");
    if (own && looksSecret(own)) throw new InputError("That looks like a password, a key or a code. Notes never keep those. Nothing was saved.");
    let noteId = null;
    records.tx(() => {
      const sides = [
        { type: row.left_type, ref: row.left_ref, text: row.left_text },
        { type: row.right_type, ref: row.right_ref, text: row.right_text },
      ];
      const winners = choice === "left" ? [sides[0]] : choice === "right" ? [sides[1]] : choice === "both" ? sides : [];
      const losers = sides.filter((side) => !winners.includes(side));
      const scopeItem = { project_id: row.project_id, label: null };
      // The person's own words, or a line of a rules file chosen over another, become theirs.
      if (choice === "own") noteId = insertNote(scopeItem, { body: own, kind: sides.some((side) => side.type === "rule") ? "rule" : row.project_id ? (importOf(sides)?.kind ?? "fact") : "about_you", by: "person" });
      else if (winners.length === 1 && losers[0].type === "rule" && winners[0].type === "rule") noteId = insertNote(scopeItem, { body: cleanNote(winners[0].text), kind: "rule", by: "person" });
      for (const side of losers) {
        if (side.type === "import") for (const one of [side.ref, ...twinsOf(side.ref)]) setImport(one, { state: "declined" });
        else if (side.type === "note") {
          const winner = winners.find((other) => other.type !== "rule");
          const replacement = noteId ?? (winner?.type === "note" ? winner.ref : winner?.type === "import" ? bringIfFree(winner.ref, row.id) : null);
          if (replacement) db.run("UPDATE memory_items SET state = 'replaced', replaced_by = ?, updated_at = ? WHERE id = ? AND state = 'kept'", replacement, now(), side.ref);
          else db.run("UPDATE memory_items SET state = 'forgotten', updated_at = ? WHERE id = ? AND state = 'kept'", now(), side.ref);
        }
      }
      db.run("UPDATE memory_conflicts SET state = 'decided', decision = ?, note_id = ?, decided_at = ? WHERE id = ?", choice, noteId, now(), row.id);
      for (const side of winners) if (side.type === "import") bringIfFree(side.ref, row.id);
      records.event({ type: "memory.disagreement_decided", projectId: row.project_id, subjectId: row.id, summary: choice === "own" ? "You wrote your own note where two notes disagreed." : choice === "both" ? "You kept both notes that seemed to disagree." : "You chose one of two notes that disagreed." });
    });
    return { ok: true, noteId };
  }
  const importOf = (sides) => {
    const side = sides.find((one) => one.type === "import");
    return side ? db.get("SELECT * FROM memory_imports WHERE id = ?", side.ref) : null;
  };
  // A memory comes in once no disagreement about it is open and it lost none.
  function bringIfFree(importId, exceptConflict) {
    const item = db.get("SELECT * FROM memory_imports WHERE id = ?", importId);
    if (!item) return null;
    if (item.state === "brought") return item.note_id;
    if (item.state !== "disagrees") return null;
    const open = db.get("SELECT 1 FROM memory_conflicts WHERE state = 'open' AND id <> ? AND ((left_type = 'import' AND left_ref = ?) OR (right_type = 'import' AND right_ref = ?))", exceptConflict, importId, importId);
    if (open) return null;
    return bring(item);
  }

  // The whole of a note, for read_note: its own words and the whole text of
  // each memory it came from. Only a note the asking chat is given.
  function fullTextOf(noteId) {
    const note = db.get("SELECT * FROM memory_items WHERE id = ? AND state = 'kept'", noteId);
    if (!note) return null;
    // Only the memories of the note's own place: a project's text is never read elsewhere (finding 7).
    const parts = db.all("SELECT i.label, i.full_text FROM memory_sources s JOIN memory_imports i ON i.id = s.import_id WHERE s.note_id = ? AND i.full_text IS NOT NULL AND i.project_id IS ? ORDER BY i.written_at DESC, i.rowid", noteId, note.project_id ?? null);
    if (parts.length === 0) return null;
    return { note, text: [note.body, ...parts.map((part) => `From ${part.label}:\n${part.full_text}`)].join("\n\n") };
  }
  // Which of these notes have more to read.
  function withMore(ids) {
    if (ids.length === 0) return new Set();
    const marks = ids.map(() => "?").join(", ");
    return new Set(db.all(`SELECT DISTINCT s.note_id FROM memory_sources s JOIN memory_imports i ON i.id = s.import_id JOIN memory_items m ON m.id = s.note_id WHERE i.full_text IS NOT NULL AND i.project_id IS m.project_id AND s.note_id IN (${marks})`, ...ids).map((row) => row.note_id));
  }
  // Where a note came from, for the page.
  function sourcesOf(noteId) {
    return db.all("SELECT i.label, i.written_at FROM memory_sources s JOIN memory_imports i ON i.id = s.import_id WHERE s.note_id = ? ORDER BY i.written_at DESC, i.rowid", noteId).map((row) => ({ label: row.label, at: row.written_at }));
  }

  return { bringIn, state, decide, fullTextOf, withMore, sourcesOf, whenDone: () => busy ?? Promise.resolve() };
}
