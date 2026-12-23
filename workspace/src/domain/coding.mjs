// A coding session: what it can be, how a turn of it can end, what an
// approval can be, and the words for each. No storage, no process and no
// window in here.
//
// A coding session is not a conversation. It is an agent (Codex, through its
// app-server) working in one folder over many turns: it reads files, runs
// commands, proposes changes, and asks before it does what its sandbox does
// not allow. A turn is one task the person gives it. An approval is a
// question it asks in the middle of a turn, and only the person answers yes.
//
// A turn runs through three states, each something that happened and was seen:
//
//   queued       made, and not yet given to Codex
//   dispatched   given to Codex (turn/start was written to its process)
//   running      Codex said the turn started
//
// It ends in exactly one of five:
//
//   completed    Codex said the turn completed
//   failed       Codex said the turn failed, or refused to start it
//   cancelled    the person stopped it
//   interrupted  the app stopped it (a limit, or the app closing), or Codex
//                ended it as interrupted when nobody here had asked
//   unknown      given to Codex, and how it ended cannot be said: its process
//                ended, or its stream stopped without a word
//
// Whether it was given to Codex, how it ended, and whether Codex confirmed a
// stop are three things, kept apart here as they are for requests.

export const TURN_OPEN = ["queued", "dispatched", "running"];
export const TURN_ENDED = ["completed", "failed", "cancelled", "interrupted", "unknown"];
export const turnEnded = (status) => TURN_ENDED.includes(status);

const NEXT = {
  queued: ["dispatched", "cancelled", "interrupted"],
  dispatched: ["running", "completed", "failed", "cancelled", "interrupted", "unknown"],
  running: ["completed", "failed", "cancelled", "interrupted", "unknown"],
};
export const turnCanMove = (from, to) => (NEXT[from] ?? []).includes(to);

// ---- approvals -----------------------------------------------------------------
// What Codex asks, as this app reads it.
//
//   command       run one command, as shown, in the folder shown
//   file_change   make the changes shown to the files shown
//   network       reach a host over the network
//   permissions   grant more filesystem or network access
//   user_input    answer a question of a tool
//   elicitation   answer a form or open an address for an MCP server
//   other         anything else Codex might send
//
// Only a file change can be answered yes in this version, and only by the
// person, once, for exactly what was shown. A command is refused by the app:
// Codex asks about one only to run it with more than its sandbox allows.
// Everything else is refused by the app too, and the refusal is shown.
export const APPROVAL_KINDS = ["command", "file_change", "network", "permissions", "user_input", "elicitation", "other"];
export const APPROVABLE = ["file_change"];

//   pending     waiting for the person
//   accepted    the person said yes; "accept" was given to Codex
//   declined    the person said no; "decline" was given to Codex
//   refused     the app said no without asking, for the reason recorded
//   expired     nobody answered in time; "decline" was given to Codex
//   cleared     Codex withdrew the question before it was answered
//   abandoned   the process that asked is gone; nothing was answered
export const APPROVAL_STATES = ["pending", "accepted", "declined", "refused", "expired", "cleared", "abandoned"];

// ---- limits ---------------------------------------------------------------------
// The app's own, on this computer. None is a provider's quota.
export const CODING_LIMITS = Object.freeze({
  // From starting the process to its answer to initialize.
  startMs: 20_000,
  // One request to the process (account/read, thread/start, turn/start, ...).
  callMs: 30_000,
  // A turn with nothing heard from Codex, and no question waiting for the person.
  idleMs: 10 * 60_000,
  // One turn, in all.
  turnMs: 60 * 60_000,
  // How long a question waits for the person before the app says no.
  approvalMs: 10 * 60_000,
  // The least time a question is on screen before a yes to it is taken.
  approvalVisibleMs: 1_000,
  // How long a stop waits for Codex to confirm, before the app ends its process.
  interruptMs: 10_000,
  // How long the process may take to exit when it is asked to.
  exitMs: 5_000,
  // The longest line the process may write. Anything longer ends it.
  lineBytes: 4 * 1024 * 1024,
  // What one turn may carry, and what of a reply is kept.
  inputChars: 20_000,
  outputChars: 400_000,
  // The items of one turn that are kept, and how much of each is shown.
  items: 200,
  itemTextChars: 8_000,
  // A change to one file is shown whole or not offered at all.
  diffChars: 64_000,
  // What the process says on its error stream that is kept in memory.
  stderrBytes: 16_384,
});

const RANGES = {
  startMs: [1, 600_000],
  callMs: [1, 600_000],
  idleMs: [1, 86_400_000],
  turnMs: [1, 86_400_000],
  approvalMs: [1, 86_400_000],
  approvalVisibleMs: [0, 60_000],
  interruptMs: [1, 600_000],
  exitMs: [1, 600_000],
  lineBytes: [1_024, 64 * 1024 * 1024],
  inputChars: [1, 1_000_000],
  outputChars: [1, 10_000_000],
  items: [1, 10_000],
  itemTextChars: [1, 1_000_000],
  diffChars: [1, 10_000_000],
  stderrBytes: [0, 1_048_576],
};

export function resolveCodingLimits(given = {}) {
  const limits = { ...CODING_LIMITS };
  for (const [name, value] of Object.entries(given ?? {})) {
    if (!Object.hasOwn(RANGES, name)) throw new Error(`"${name}" is not a limit of a coding session.`);
    const [min, max] = RANGES[name];
    if (!Number.isInteger(value) || value < min || value > max) throw new Error(`The limit ${name} must be a whole number from ${min} to ${max}.`);
    limits[name] = value;
  }
  return Object.freeze(limits);
}

// ---- words ------------------------------------------------------------------------
const REASONS = {
  stopped_by_person: "You stopped it.",
  stop_not_confirmed: "You stopped it. Codex did not confirm in time, so the app ended Codex\u{2019}s process.",
  process_not_ended: "You stopped it. Codex did not confirm in time, and the app could not confirm that Codex\u{2019}s process and the programs it started have ended.",
  codex_interrupted: "Codex ended it as interrupted, and nobody here had asked it to stop.",
  codex_failed: "Codex said the turn failed.",
  codex_refused: "Codex refused to start the turn.",
  idle_timeout: "Nothing was heard from Codex within this app\u{2019}s time limit, and the app stopped the turn.",
  turn_timeout: "The turn reached this app\u{2019}s time limit for one turn, and the app stopped it.",
  output_limit: "The reply reached this app\u{2019}s limit for one turn, and the app stopped it there.",
  app_closing: "The app was closed while the turn was running.",
  process_ended: "Codex\u{2019}s process ended while the turn was with it.",
  app_stopped: "The app stopped while the turn was with Codex.",
  app_stopped_before_sending: "The app stopped before the turn was given to Codex.",
  stream_fault: "Codex wrote something that is not its protocol, so the app ended its process.",
  not_recorded: "A step of the turn could not be written to the workspace file, so the app stopped it.",
};
export const codingReasonText = (reason) => REASONS[reason] ?? "";

// A turn as words: a label, and a sentence that says what is known and what is not.
export function describeTurn(turn) {
  const sent = turn.dispatched_at !== null && turn.dispatched_at !== undefined;
  // An end the app could not see to is said beside the reason, not instead of it.
  const unseen = typeof turn.detail === "string" && turn.detail.startsWith("The app could not confirm");
  const why = unseen ? codingReasonText(turn.reason) : turn.detail || codingReasonText(turn.reason);
  const stop =
    turn.stop_confirmed === 1 ? " Codex confirmed that it stopped." : turn.stop_confirmed === 0 ? (turn.process_ended === 1 ? " Codex did not confirm in time, so its process was ended." : unseen ? ` Codex did not confirm that it stopped. ${turn.detail}` : " Codex did not confirm that it stopped.") : "";
  const unseenAlone = unseen && turn.stop_confirmed !== 0 ? ` ${turn.detail}` : "";
  switch (turn.status) {
    case "queued":
      return { label: "Not given to Codex yet", sentence: "Waiting to be given to Codex.", sent };
    case "dispatched":
      return { label: "Given to Codex \u{b7} not started", sentence: "Given to Codex, which has not yet said that the turn started.", sent };
    case "running":
      return { label: "Running", sentence: "Codex is working on it. The turn is not complete.", sent };
    case "completed":
      return { label: "Completed", sentence: "Codex said the turn completed.", sent };
    case "failed":
      return { label: "Failed", sentence: why || "Codex said the turn failed.", sent };
    case "cancelled":
      return sent ? { label: "Stopped by you", sentence: `You stopped it after it was given to Codex.${stop}`, sent } : { label: "Stopped by you \u{b7} not given to Codex", sentence: "You stopped it before it was given to Codex. Nothing was sent.", sent };
    case "interrupted":
      return sent ? { label: "Interrupted", sentence: `${why}${stop}${unseenAlone}`.trim(), sent } : { label: "Interrupted \u{b7} not given to Codex", sentence: `${why} Nothing was sent.`.trim(), sent };
    case "unknown":
      return { label: "Outcome not known", sentence: `It was given to Codex, and how it ended is not known. ${why}${unseenAlone} It was not given to Codex again.`.replace(/\s+/g, " ").trim(), sent };
    default:
      return { label: "Not known", sentence: "", sent };
  }
}

const APPROVAL_WORDS = {
  pending: "Waiting for you",
  accepted: "Allowed once, by you",
  declined: "Declined by you",
  refused: "Refused by the app",
  expired: "Not answered in time \u{b7} declined",
  cleared: "Withdrawn by Codex",
  abandoned: "Not answered \u{b7} Codex\u{2019}s process ended",
};
export const approvalLabel = (status) => APPROVAL_WORDS[status] ?? "Not known";

// How a check's error begins when Codex started and was not used, because it
// does not run with the settings this app requires.
export const NOT_USED = "Not used: ";

// Where a Codex connection stands, in the words of a coding runtime. The
// steps are the connection's own (discovered, authenticated, reachable,
// verified), read for what they mean here: installed, signed in, ready, and
// verified by a completed real turn.
export function codingRuntimeStatus(connection, status) {
  const made = status.simulated ? "Simulated \u{b7} " : "";
  const unreal = status.simulated ? " What answers is a test program on this computer, not Codex: nothing is signed in, and no AI is involved." : "";
  if (!connection.discovered_at && connection.last_error) {
    return { ...status, label: `${made}Could not start`, reason: `${connection.last_error}${unreal}` };
  }
  if (status.level === "configured" && !connection.discovered_at) {
    return { ...status, label: `${made}Not checked`, reason: `Codex has not been looked for. Press Check to start it, compare the settings it runs with against this app's, and ask where its sign-in stands. A check never signs in.${unreal}` };
  }
  if (!status.ready && typeof connection.last_error === "string" && connection.last_error.startsWith(NOT_USED)) {
    return { ...status, label: `${made}Installed \u{b7} not used`, reason: `${connection.last_error.slice(NOT_USED.length)} Nothing was given to it.${unreal}` };
  }
  if (!status.ready && connection.discovered_at && !connection.authenticated_at && !status.simulated) {
    return { ...status, label: "Installed \u{b7} not signed in", reason: `${connection.last_error ?? "Codex answered and is not signed in with ChatGPT."} This version does not start a sign-in.` };
  }
  if (status.level === "reachable" && status.ready) {
    return { ...status, label: `${made}Ready`, reason: status.simulated ? `A coding session can be started.${unreal}` : "Codex is signed in with ChatGPT, reported the settings this app requires, and a coding session can be started. A check does not show that its sandbox holds on this computer. No turn has completed on it yet." };
  }
  if (status.level === "verified") return { ...status, label: "Verified", reason: "A coding turn completed on this connection." };
  return { ...status, label: `${made}${status.label}`, reason: `${status.reason}${unreal}` };
}
