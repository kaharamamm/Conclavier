// What still works, in the person's words, or null: an update waits for it.
export function whatWorks(db, importing = () => false) {
  const some = (sql) => db.get(sql).n > 0;
  if (some("SELECT count(*) AS n FROM runs WHERE status IN ('planned','running','waiting_for_user')")) return "Not while a run works. Press Update again once it has ended.";
  if (some("SELECT count(*) AS n FROM requests WHERE status IN ('queued','dispatched','acknowledged','receiving')")) return "Not while an AI is answering. Press Update again once the answer has ended.";
  if (some("SELECT count(*) AS n FROM coding_turns WHERE ended_at IS NULL")) return "Not while Codex works in a coding session. Press Update again once its turn has ended.";
  if (db.version >= 26 && some("SELECT count(*) AS n FROM memory_import_batches WHERE state = 'sorting'")) return "Not while memories are being sorted. Press Update again once that has ended.";
  if (some("SELECT count(*) AS n FROM app_changes WHERE state = 'making'")) return "Not while Conclavier is making a change. Press Update again once it is made.";
  if (some("SELECT count(*) AS n FROM pushes WHERE state = 'sending'")) return "Not while a push is on its way. Press Update again once that has ended.";
  if (importing()) return "Not while chats are being brought in. Press Update again once that has ended.";
  return null;
}
