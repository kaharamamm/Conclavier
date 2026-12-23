// Conclavier upgrading itself (H7, D300, D301): the app's side.
//
// An upgrade is a Team Lead run in the project whose folder is Conclavier's
// own repository. The team works in a copy, as in any project; what is new
// is what happens after, and it is the person's at every stop:
//
//   Try it      the app writes "try" for its starter (start.mjs) and closes;
//               the starter opens the copy's version on a copy of the
//               person's workspace, then opens the person's Conclavier again
//               and leaves a note of how the try went.
//   Approve     only after a try that opened, of exactly the files tried:
//               one commit in the person's folder (the copies' own Bring in),
//               and "pending" for the starter: what to watch at the next
//               start, and what to revert if it does not open.
//   Restart     the app writes "restart" and closes; the starter watches.
//   Undo        a revert in the person's folder, the version before at the
//               next restart.
//
// What holds:
//   - Nothing here runs on a timer or on an AI's word. Each step is a
//     person's press, or the starter's note of what it saw.
//   - Not while a run works or a question waits for the person, and never in
//     a try of an upgrade itself.
//   - The page names a run or an upgrade by its id, never a path, a commit
//     or a file of the starter's.

import { InputError } from "../domain/validate.mjs";
import { newId, isId } from "../store/ids.mjs";
import { protectedAmong, readRules } from "../projects/rules.mjs";
import { UPGRADE_NOTES, clearPending, doneWith, hasPending, readNotes, writeNext, writePending } from "./files.mjs";

const OPEN_RUN = "SELECT count(*) AS n FROM runs WHERE status IN ('planned','running','waiting_for_user')";
const parse = (json, fallback) => {
  try {
    return JSON.parse(json) ?? fallback;
  } catch {
    return fallback;
  }
};
const short = (text, max) => (String(text ?? "").length > max ? `${String(text).slice(0, max - 1)}\u{2026}` : String(text ?? ""));

// `state` is the starter's folder (null where Conclavier was started another
// way), `trial` whether this is a try of an upgrade, `git` the app's runner
// of git, and `quit` closes the app once a reply has gone back.
export function createUpgrade({ db, records, copies, state = null, dataDir, trial = false, git, quit = () => {}, log = () => {} }) {
  const has = () => db.version >= 24;
  // When this Conclavier started: an upgrade undone before it no longer runs.
  const startedAt = records.iso();
  const rowOfCopy = (copyId) => (has() ? (db.get("SELECT * FROM upgrades WHERE copy_id = ?", copyId) ?? null) : null);
  const event = (type, summary, row, data = {}) => records.event({ actor: type === "upgrade.went_back" || type === "upgrade.tried" || type === "upgrade.opened" ? "app" : "person", type, projectId: row.project_id, runId: row.run_id, subjectId: row.id, summary: short(summary, 600), data });

  function selfCopyOf(runId) {
    if (!has()) throw new InputError("This workspace cannot keep upgrades yet.");
    const row = isId(runId, "run") ? copies.copyOfRun(runId) : null;
    const folder = row ? copies.folderOf(row.project_id) : null;
    if (!row || !folder || !copies.isSelf(folder)) throw new InputError("That run did not work on Conclavier itself.");
    return { copy: row, folder };
  }
  const busy = () => {
    if (db.get(OPEN_RUN).n > 0) return "Not while a run works: try it once the run has ended.";
    if (db.get("SELECT count(*) AS n FROM run_asks WHERE state = 'open'").n > 0) return "Not while a question waits for you: answer it first.";
    return null;
  };
  const starterMissing = () => (state ? null : "Conclavier was not started by its starter (npm start), so it cannot try or restart into an upgrade.");
  const filesOf = (copy) => copies.parseFiles(copy.files_json);
  const titleOf = (copy) => {
    const run = db.get("SELECT goal, title FROM runs WHERE id = ?", copy.run_id);
    return short(String(run?.title || run?.goal || "An upgrade of Conclavier").split("\n")[0].trim(), 120) || "An upgrade of Conclavier";
  };
  const pendingRow = () => (has() ? (db.get("SELECT * FROM upgrades WHERE state = 'approved' ORDER BY approved_at DESC LIMIT 1") ?? null) : null);
  // The packages Conclavier uses: an upgrade that changes them cannot come in
  // yet, since nothing installs them in the person's folder (D301).
  const PACKAGES = new Set(["workspace/package.json", "workspace/package-lock.json"]);
  const PACKAGES_NO = "This upgrade changes the packages Conclavier uses, and this version cannot bring that in safely yet. Ask the lead to do it without a new or changed package.";
  const changesPackages = (copy) => filesOf(copy).some((file) => PACKAGES.has(file.path));

  // ---- at the start: what the starter saw -------------------------------------------------
  // Each note is applied only to the state it speaks of: a late "upgraded"
  // never turns an upgrade the person undid back into a running one.
  // A start that was not undone is watched again at the next start, so it may still open, or go back.
  const NOTE_FROM = { tried: ["trying"], upgraded: ["approved", "not_undone"], went_back: ["approved", "not_undone"], not_undone: ["approved"] };
  function atStart() {
    if (!has() || trial) return 0;
    // An upgrade undone before this start: this start runs the version
    // before, so the strip asks for no restart it already had (D323).
    const ran = db.all("SELECT id FROM upgrades WHERE state = 'undone' AND seen_at IS NULL AND ended_at < ?", startedAt);
    if (ran.length > 0) records.tx(() => ran.forEach((one) => records.update("upgrades", one.id, { seen_at: startedAt })));
    if (!state) return 0;
    let applied = 0;
    for (const note of readNotes(state)) {
      // An update's notes are update.mjs's.
      if (!UPGRADE_NOTES.includes(note.kind)) continue;
      try {
        const row = note.copyId ? (db.get("SELECT * FROM upgrades WHERE copy_id = ?", note.copyId) ?? null) : null;
        if (row && !NOTE_FROM[note.kind].includes(row.state)) log(`a note of the starter (${note.kind}) was left: the upgrade is ${row.state} now`);
        else if (row) {
          applied += 1;
          records.tx(() => {
            if (note.kind === "tried") {
              records.update("upgrades", row.id, { state: "tried", tried_at: note.at || records.iso(), try_ok: note.ok ? 1 : 0, try_why: note.ok ? null : short(note.why || "The new version did not open.", 400) });
              event("upgrade.tried", note.ok ? "You tried the upgrade on a copy of your data, and closed it." : `The upgrade did not open when you tried it: ${note.why || "no reason was given"}.`, row, { ok: note.ok });
            } else if (note.kind === "upgraded") {
              records.update("upgrades", row.id, { state: "running", ran_at: note.at || records.iso() });
              event("upgrade.opened", "Conclavier restarted into the upgrade, and it opened.", row);
            } else if (note.kind === "went_back") {
              records.update("upgrades", row.id, { state: "went_back", revert_commit: note.revert, why: short(note.why, 400), ended_at: note.at || records.iso(), seen_at: null });
              const copy = db.get("SELECT * FROM copies WHERE id = ?", row.copy_id);
              if (copy?.state === "brought" && note.revert) records.update("copies", copy.id, { state: "undone", undone_commit: note.revert, undone_at: note.at || records.iso() });
              const said = note.notOpened
                ? `Conclavier did not open the new version: ${note.why || "no reason was given"}. The upgrade was undone in your folder${note.revert ? ` by ${note.revert.slice(0, 7)}` : ""}. Your workspace was not touched.`
                : `The new version did not start, so Conclavier went back: ${note.why || "no reason was given"}. The upgrade was undone in your folder${note.revert ? ` by ${note.revert.slice(0, 7)}` : ""}. ${note.workspaceAt ? "Your workspace was put back as it was just before the restart." : "Your workspace was not put back."}`;
              event("upgrade.went_back", said, row, { revert: note.revert, putBack: Boolean(note.workspaceAt), backup: note.backup, notOpened: note.notOpened });
            } else if (note.kind === "not_undone") {
              records.update("upgrades", row.id, { state: "not_undone", why: short(note.why, 400), ended_at: note.at || records.iso(), seen_at: null });
              event("upgrade.went_back", `The new version did not start, and it could not be undone by itself: ${note.why}.${note.backup ? ` Your workspace was copied first, to ${note.backup}.` : ""}`, row, { backup: note.backup });
            }
          });
        }
        doneWith(note);
      } catch (error) {
        log(`a note of the starter could not be read: ${error?.message ?? error}`);
      }
    }
    // A try that left no note ended with the starter: it is a try that did not report.
    for (const row of db.all("SELECT * FROM upgrades WHERE state = 'trying'")) records.tx(() => records.update("upgrades", row.id, { state: "tried", tried_at: records.iso(), try_ok: 0, try_why: "The try ended without a word from the starter." }));
    return applied;
  }

  // After this version told its starter it is open: the starter's note of
  // that comes a moment later, and is applied then, so that the window does
  // not ask for a restart it already had. `tell` redraws the window.
  async function followStart({ tell = () => {}, everyMs = 500, forMs = 30_000 } = {}) {
    if (!has() || trial || !state || !pendingRow()) return;
    const until = Date.now() + forMs;
    while (Date.now() < until && pendingRow()) {
      await new Promise((done) => setTimeout(done, everyMs).unref?.());
      if (atStart() > 0) tell();
    }
  }

  // ---- what the copy's card shows -------------------------------------------------------------
  function cardOf(copy) {
    const folder = copies.folderOf(copy.project_id);
    if (!folder || !copies.isSelf(folder)) return null;
    const row = rowOfCopy(copy.id);
    const files = filesOf(copy);
    const same = row?.files_json === copy.files_json && (!row?.tried_commit || row.tried_commit === db.get("SELECT commit_id FROM run_checks WHERE copy_id = ? ORDER BY started_at DESC, rowid DESC LIMIT 1", copy.id)?.commit_id);
    return {
      id: row?.id ?? null,
      state: row ? row.state : "ready",
      // A try counts for exactly the files that were tried.
      tried: Boolean(row && row.try_ok === 1 && same && ["tried", "approved", "running"].includes(row.state)),
      tries: row?.tries ?? 0,
      triedAt: row?.tried_at ?? null,
      tryFailed: row && row.try_ok === 0 && same ? row.try_why : null,
      safety: protectedAmong(readRules(folder).protected, files.map((file) => file.path)),
      noStarter: starterMissing(),
      packages: changesPackages(copy) ? PACKAGES_NO : null,
      trial,
    };
  }

  // ---- the person's presses -------------------------------------------------------------------
  async function tryIt({ runId }) {
    if (trial) return { ok: false, code: "trial", message: "This is already a try of an upgrade." };
    const why = starterMissing() ?? busy();
    if (why) return { ok: false, code: "not_now", message: why };
    if (pendingRow() || hasPending(state)) return { ok: false, code: "not_now", message: "An approved upgrade waits for its restart: restart into it first." };
    const { copy } = selfCopyOf(runId);
    if (copy.state !== "ready" || filesOf(copy).length === 0) return { ok: false, code: "gone", message: "That copy has no changes to try." };
    if (changesPackages(copy)) return { ok: false, code: "packages", message: PACKAGES_NO };
    // What is tried is one commit of the copy, the one the check passed on.
    const head = await copies.cleanHead(copy);
    if (!head) return { ok: false, code: "unsaved", message: "The copy holds changes that are not saved in it: ask the lead to finish the run first." };
    const check = db.get("SELECT state, commit_id FROM run_checks WHERE copy_id = ? ORDER BY started_at DESC, rowid DESC LIMIT 1", copy.id);
    if (check?.state !== "passed" || check.commit_id !== head) return { ok: false, code: "not_checked", message: "The tests and types have not passed on the copy as it is now: ask the lead to fix it first." };
    const had = rowOfCopy(copy.id);
    const at = records.iso();
    records.tx(() => {
      if (had) records.update("upgrades", had.id, { state: "trying", tries: had.tries + 1, files_json: copy.files_json, tried_commit: head, try_ok: null, try_why: null });
      else records.insert("upgrades", { id: newId("upg"), project_id: copy.project_id, run_id: copy.run_id, copy_id: copy.id, title: titleOf(copy), state: "trying", tries: 1, files_json: copy.files_json, tried_commit: head, created_at: at });
      const row = rowOfCopy(copy.id);
      event("upgrade.trying", "You tried the upgrade: Conclavier closed, and the new version opens on a copy of your data.", row);
    });
    writeNext(state, { kind: "try", work: copies.workOf(copy), dataDir, copyId: copy.id });
    setTimeout(quit, 400);
    return { ok: true, closing: true };
  }

  async function approve({ runId, message }) {
    if (trial) return { ok: false, code: "trial", message: "Not while you try an upgrade." };
    const why = starterMissing() ?? (db.get(OPEN_RUN).n > 0 ? "Not while a run works." : null);
    if (why) return { ok: false, code: "not_now", message: why };
    const { copy, folder } = selfCopyOf(runId);
    const row = rowOfCopy(copy.id);
    if (!row || row.try_ok !== 1 || row.files_json !== copy.files_json || row.state !== "tried") return { ok: false, code: "not_tried", message: "Try this upgrade first: Approve comes after a try of exactly these changes." };
    if (pendingRow()) return { ok: false, code: "not_now", message: "An approved upgrade waits for its restart: restart into it first." };
    if (changesPackages(copy)) return { ok: false, code: "packages", message: PACKAGES_NO };
    // Only the commit that was tried comes in.
    const head = await copies.cleanHead(copy);
    if (!row.tried_commit || head !== row.tried_commit) return { ok: false, code: "not_tried", message: "The copy changed after you tried it. Try it again first. Nothing in your folder was changed." };
    const before = await git(["rev-parse", "HEAD"], { cwd: folder.path });
    if (before.code !== 0) return { ok: false, code: "folder", message: "Conclavier\u{2019}s folder could not be read. Nothing was changed." };
    const done = await copies.bringUpgrade({ runId, message: message || row.title, tip: row.tried_commit });
    if (!done.ok) return done;
    records.tx(() => {
      records.update("upgrades", row.id, { state: "approved", message: short(message || row.title, 300), before_commit: before.out.trim(), after_commit: done.commit, approved_at: records.iso() });
      event("upgrade.approved", `You approved the upgrade: one commit in Conclavier\u{2019}s folder, ${done.commit.slice(0, 7)}. Nothing was pushed. It runs from the next restart.`, row, { commit: done.commit });
    });
    writePending(state, { repo: folder.path, dataDir, before: before.out.trim(), after: done.commit, copyId: copy.id, title: row.title, branch: copy.source_branch });
    return { ok: true, commit: done.commit };
  }

  function restart({ fromTrial = false } = {}) {
    // Closing a try: its starter opens the person's Conclavier again.
    if (trial) {
      if (!fromTrial) return { ok: false, code: "trial", message: "Close the try to go back." };
      setTimeout(quit, 200);
      return { ok: true, closing: true };
    }
    const why = starterMissing() ?? (db.get(OPEN_RUN).n > 0 ? "Not while a run works: it waits for the run to end." : null);
    if (why) return { ok: false, code: "not_now", message: why };
    writeNext(state, { kind: "restart" });
    setTimeout(quit, 400);
    return { ok: true, closing: true };
  }

  function throwAway({ runId }) {
    const { copy } = selfCopyOf(runId);
    const row = rowOfCopy(copy.id);
    if (row && ["approved", "running"].includes(row.state)) return { ok: false, code: "approved", message: "That upgrade is approved. Undo it in Settings, Your Conclavier." };
    const removed = copies.remove({ runId });
    if (!removed.ok) return removed;
    records.tx(() => {
      if (row) records.update("upgrades", row.id, { state: "thrown", ended_at: records.iso() });
      else records.insert("upgrades", { id: newId("upg"), project_id: copy.project_id, run_id: copy.run_id, copy_id: copy.id, title: titleOf(copy), state: "thrown", tries: 0, files_json: copy.files_json, created_at: records.iso(), ended_at: records.iso() });
    });
    return { ok: true };
  }

  // Undo, while nothing newer came in on top of it.
  async function undo({ upgradeId }) {
    if (trial) return { ok: false, code: "trial", message: "Not while you try an upgrade." };
    const row = isId(upgradeId, "upg") && has() ? db.get("SELECT * FROM upgrades WHERE id = ?", upgradeId) : null;
    if (!row || !["approved", "running"].includes(row.state)) throw new InputError("That upgrade is not in your Conclavier.");
    const newer = db.get("SELECT id FROM upgrades WHERE state IN ('approved','running') AND approved_at > ?", row.approved_at);
    if (newer) return { ok: false, code: "newer", message: "A newer upgrade came in on top of it: undo that one first." };
    const done = await copies.undo({ runId: row.run_id });
    if (!done.ok) return done;
    records.tx(() => {
      records.update("upgrades", row.id, { state: "undone", revert_commit: done.commit, ended_at: records.iso() });
      event("upgrade.undone", `You undid the upgrade with a new commit, ${done.commit.slice(0, 7)}. Nothing was rewritten. The version before runs from the next restart.`, row, { commit: done.commit });
    });
    // An approved upgrade never restarted into is no longer waited for.
    if (row.state === "approved" && state) clearPending(state);
    return { ok: true, commit: done.commit };
  }

  function seen({ upgradeId }) {
    const row = isId(upgradeId, "upg") && has() ? db.get("SELECT * FROM upgrades WHERE id = ?", upgradeId) : null;
    if (!row) throw new InputError("That upgrade does not exist.");
    if (!row.seen_at) records.tx(() => records.update("upgrades", row.id, { seen_at: records.iso() }));
    return { ok: true, runId: row.run_id, conversationId: db.get("SELECT conversation_id FROM runs WHERE id = ?", row.run_id)?.conversation_id ?? null };
  }

  // ---- what the window shows at its top, and Settings, Your Conclavier -------------------------
  function view() {
    if (trial) return { trial: true, bar: null };
    if (!has()) return { trial: false, bar: null };
    const back = db.get("SELECT * FROM upgrades WHERE state IN ('went_back','not_undone') AND seen_at IS NULL ORDER BY ended_at DESC LIMIT 1");
    if (back) return { trial: false, bar: { kind: back.state, id: back.id, title: back.title, why: back.why, at: back.ended_at, revert: back.revert_commit ? back.revert_commit.slice(0, 7) : null } };
    const ready = pendingRow();
    const runs = db.all("SELECT r.conversation_id, c.title FROM runs r JOIN conversations c ON c.id = r.conversation_id WHERE r.status IN ('planned','running','waiting_for_user') LIMIT 1");
    if (ready) return { trial: false, bar: { kind: "ready", id: ready.id, title: ready.title, waitsFor: runs[0]?.title ?? null, canRestart: state !== null } };
    const undone = db.get("SELECT * FROM upgrades WHERE state = 'undone' AND ran_at IS NOT NULL AND seen_at IS NULL ORDER BY ended_at DESC LIMIT 1");
    if (undone) return { trial: false, bar: { kind: "undone", id: undone.id, title: undone.title, waitsFor: runs[0]?.title ?? null, canRestart: state !== null } };
    return { trial: false, bar: null };
  }

  async function page() {
    const self = db.all("SELECT * FROM project_folders").find((row) => copies.isSelf(row)) ?? null;
    if (!self) return { ok: true, linked: false };
    const project = records.byId("projects", self.project_id);
    const head = await git(["log", "-8", "--format=%H%x09%cI%x09%s"], { cwd: self.path });
    const branch = await git(["symbolic-ref", "--short", "-q", "HEAD"], { cwd: self.path });
    const rows = has() ? db.all("SELECT * FROM upgrades WHERE state <> 'trying' ORDER BY created_at DESC LIMIT 30") : [];
    const byCommit = new Map(rows.filter((row) => row.after_commit).map((row) => [row.after_commit, row]));
    const newest = rows.filter((row) => ["approved", "running"].includes(row.state)).sort((a, b) => String(b.approved_at).localeCompare(String(a.approved_at)))[0] ?? null;
    const commits = head.code === 0 ? head.out.split("\n").filter(Boolean).map((line) => line.split("\t")) : [];
    return {
      ok: true,
      linked: true,
      project: project ? { id: project.id, name: project.name } : null,
      branch: branch.code === 0 ? branch.out.trim() : null,
      starter: state !== null,
      versions: commits.map(([sha, at, subject]) => {
        const row = byCommit.get(sha) ?? null;
        return { commit: sha.slice(0, 7), at, subject: short(subject, 120), upgrade: row ? { id: row.id, state: row.state, runId: row.run_id, canUndo: newest?.id === row.id } : null };
      }),
      others: rows.filter((row) => !row.after_commit || !commits.some(([sha]) => sha === row.after_commit)).map((row) => ({ id: row.id, title: row.title, state: row.state, at: row.ended_at ?? row.tried_at ?? row.created_at, runId: row.run_id })),
    };
  }

  return { atStart, followStart, cardOf, tryIt, approve, restart, throwAway, undo, seen, view, page, trial };
}
