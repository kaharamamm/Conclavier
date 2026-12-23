// Letting the person know from outside the window (H6 polish): while anything
// works, the taskbar button shows a moving bar; when an answer is ready or a
// run ends or waits for them, and the window is not the one they are looking
// at, a notification says so and the taskbar button flashes once.
//
// What is said is where, never what: the AI's name and the chat's title,
// which are the person's own. Nothing of an answer's text is shown, and the
// notification is only a pointer back to the window. It is the person's to
// turn off (Settings, "Tell me when something is ready").

export function createAttention({ win, db, notifyOn, Notification, log = () => {} }) {
  const working = new Set();
  const told = new Set();
  let shown = null;

  const away = () => !win.isDestroyed() && (!win.isFocused() || win.isMinimized() || !win.isVisible());

  function progress() {
    if (win.isDestroyed()) return;
    // A value above 1 is the moving bar Windows shows for work of no known length.
    win.setProgressBar(working.size > 0 ? 2 : -1);
  }

  function tell(title, body, key) {
    if (told.has(key) || !away() || notifyOn() !== true) return;
    told.add(key);
    try {
      if (Notification?.isSupported?.() === false) return;
      shown = new Notification({ title, body, silent: false });
      shown.on("click", () => {
        if (win.isDestroyed()) return;
        if (win.isMinimized()) win.restore();
        win.show();
        win.focus();
      });
      shown.show();
      win.flashFrame(true);
    } catch (error) {
      log(`a notification could not be shown: ${error?.message ?? error}`);
    }
  }

  const chatTitle = (conversationId) => db.get("SELECT title FROM conversations WHERE id = ?", conversationId)?.title ?? "a chat";

  // Every event of a request: running while it has not ended.
  function request(event) {
    if (event.final === true) working.delete(event.requestId);
    else working.add(event.requestId);
    progress();
    if (event.final !== true) return;
    const row = db.get("SELECT run_id, talk_id, reply_message_id, status FROM requests WHERE id = ?", event.requestId);
    // A run's steps are told by the run, once, at its end; so are the turns of a brainstorm.
    if (!row || row.run_id || row.talk_id) return;
    const by = row.reply_message_id ? db.get("SELECT author_label FROM messages WHERE id = ?", row.reply_message_id)?.author_label : null;
    if (row.status === "completed") tell(`${by ?? "Your AI"} answered`, `In \u{201c}${chatTitle(event.conversationId)}\u{201d}.`, `req:${event.requestId}`);
    else tell("An answer did not finish", `In \u{201c}${chatTitle(event.conversationId)}\u{201d}. Open it to see why.`, `req:${event.requestId}`);
  }

  // A brainstorm's AIs stopped talking, or its brief is ready to read.
  function talk(ended) {
    const title = chatTitle(ended.conversation_id);
    const tag = `talk:${ended.id}`;
    if (ended.kind === "brief") tell(ended.outcome === "failed" ? "The brief was not finished" : "Your brief is ready", `In \u{201c}${title}\u{201d}.`, tag);
    else if (!ended.result_json) tell("They stopped talking", `In \u{201c}${title}\u{201d}.`, tag);
    else tell("They are done talking", `In \u{201c}${title}\u{201d}: what is yours to decide is there.`, tag);
  }

  // A run's events: it waits for the person, or it ended.
  function run(event) {
    const row = db.get("SELECT status, title FROM runs WHERE id = ?", event.runId);
    if (!row) return;
    if (event.ask) tell("The lead is waiting for you", `\u{201c}${row.title}\u{201d} needs your answer.`, `ask:${event.ask}`);
    // The lead's note in a long run (H7, D279): which chat, never what it says.
    if (event.note) tell("The lead wrote a note", `In \u{201c}${chatTitle(event.conversationId)}\u{201d}.`, `note:${event.note}`);
    if (["completed", "failed", "cancelled", "interrupted", "stopped"].includes(row.status)) tell(row.status === "completed" ? "The lead finished" : "A run ended", `\u{201c}${row.title}\u{201d}.`, `run:${event.runId}`);
  }

  if (!win.isDestroyed()) win.on("focus", () => win.flashFrame(false));
  return { request, run, talk, progress, workingCount: () => working.size };
}
