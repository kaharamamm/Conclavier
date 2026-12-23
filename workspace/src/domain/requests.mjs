// One request to an adapter: what it can be, how it can end, and the words
// for each. No storage, no adapter and no window in here.
//
// A request is the app's own account. Three things are kept apart everywhere:
//
//   not handed over   the adapter was never given it. Nothing was sent.
//   ended, and how    the adapter said it completed or failed; the person
//                     stopped it; the app stopped it.
//   handed over, and  the app cannot say how it ended. It is never said to
//   not known         have completed, never said to have failed, and never
//                     sent again by the app itself.
//
// While it runs, a request is in one of four states, each of which is
// something that happened and was seen:
//
//   queued        made, and not yet given to the adapter
//   dispatched    given to the adapter
//   acknowledged  the adapter said it has it
//   receiving     content has started to arrive
//
// It ends in exactly one of five:
//
//   completed     the adapter said the response is complete
//   failed        the adapter said it failed
//   cancelled     the person stopped it
//   interrupted   the app stopped it: a limit was reached, or the app closed
//   unknown       handed over, and how it ended cannot be said

export const OPEN_STATES = ["queued", "dispatched", "acknowledged", "receiving"];
export const ENDED_STATES = ["completed", "failed", "cancelled", "interrupted", "unknown"];
export const REQUEST_STATES = [...OPEN_STATES, ...ENDED_STATES];

export const isOpen = (status) => OPEN_STATES.includes(status);
export const hasEnded = (status) => ENDED_STATES.includes(status);

// What may follow what. Anything else is a defect, and is refused.
const NEXT = {
  queued: ["dispatched", "cancelled", "interrupted"],
  dispatched: ["acknowledged", "completed", "failed", "cancelled", "interrupted", "unknown"],
  acknowledged: ["receiving", "completed", "failed", "cancelled", "interrupted", "unknown"],
  receiving: ["completed", "failed", "cancelled", "interrupted", "unknown"],
};
export const canMove = (from, to) => (NEXT[from] ?? []).includes(to);

// ---- limits ------------------------------------------------------------------
// Every request is bounded. These are the app's own limits, on this computer.
// They are not a provider's quota, and nothing here measures one.
export const DEFAULT_LIMITS = Object.freeze({
  // What one request may carry: the conversation so far, with the new message.
  inputChars: 400_000,
  // What one request may receive.
  outputChars: 200_000,
  // From handing a request over to the adapter saying it has it.
  acknowledgeMs: 60_000,
  // Between two things heard from the adapter.
  idleMs: 120_000,
  // One request, from handing over to its end.
  totalMs: 900_000,
  // The same, for an answer that works on files in a folder (H7, D351): in a
  // project's copy its commands alone may take thirty minutes each, and in a
  // project's own folder an AI alone was cut off in the middle of its work.
  projectTotalMs: 7_200_000,
  // How long a stop waits for the adapter to say it stopped.
  stopConfirmMs: 5_000,
  // Requests running at once, in the whole workspace. A group chat asks up
  // to three AIs at once (H2, D176).
  concurrent: 4,
  // Requests handed over within any 24 hours, in the chats. A run's are
  // bounded by its own answers, time and rounds, and not counted here (D362).
  requestsPerDay: 200,
  // The largest piece of text given to the page in one event.
  eventChars: 4_000,
  // The page is told about new text at most this often.
  flushMs: 40,
  // The text received so far is written to the workspace file at most this often.
  checkpointMs: 1_000,
});

const LIMIT_RANGES = {
  inputChars: [1, 4_000_000],
  outputChars: [1, 4_000_000],
  acknowledgeMs: [1, 600_000],
  idleMs: [1, 3_600_000],
  totalMs: [1, 14_400_000],
  projectTotalMs: [1, 43_200_000],
  stopConfirmMs: [0, 60_000],
  concurrent: [1, 16],
  requestsPerDay: [0, 100_000],
  eventChars: [1, 100_000],
  flushMs: [0, 5_000],
  checkpointMs: [0, 600_000],
};

// The limits a host runs with: the defaults, with any that were given in
// their place. A value outside its range is a mistake of whoever started the
// host, and is refused; no limit can be switched off.
export function resolveLimits(given = {}) {
  const limits = { ...DEFAULT_LIMITS };
  for (const [name, value] of Object.entries(given ?? {})) {
    if (!Object.hasOwn(LIMIT_RANGES, name)) throw new Error(`"${name}" is not a limit of a request.`);
    const [min, max] = LIMIT_RANGES[name];
    if (!Number.isInteger(value) || value < min || value > max) throw new Error(`The limit ${name} must be a whole number from ${min} to ${max}.`);
    limits[name] = value;
  }
  return Object.freeze(limits);
}

export const DAY_MS = 24 * 60 * 60 * 1_000;

// ---- what an adapter may say while a request runs ---------------------------------
// An adapter is not trusted to be well behaved. Each thing it yields is read
// here into one of five known shapes, or is not used at all.
//
//   { type: "acknowledged", providerRef?, paidBy?, plan?, model? }
//                                             it has the request; and, where
//                                             it can tell, that the person's
//                                             plan pays for it ("plan") or
//                                             their API key does ("key"), the
//                                             plan's name and the model
//   { type: "content", text }                 a piece of the response
//   { type: "usage", tokens: { input?, output?, cached? },
//     cost?: { usd, certainty } }             what it used so far, and on an
//                                             API key what that costs (D345):
//                                             "reported" or "estimated"
//   { type: "completed" }                     the response is complete
//   { type: "failed", code?, message? }       it failed, and says so
//   { type: "limits", windows: [{ id, label?, left?, resetsAt? }] }
//                                             what the person's plan said is
//                                             left of its limits (H3, D181):
//                                             kept for the connection, and
//                                             not a step of the request
import { readWindows } from "./limits.mjs";

const word = (value, max) => (typeof value === "string" ? value.replace(/[\x00-\x1f\x7f]/g, " ").trim().slice(0, max) : "");
const count = (value) => (Number.isFinite(value) && value >= 0 && value <= 1e12 ? Math.round(value) : null);

export function readAdapterEvent(raw) {
  if (raw === null || typeof raw !== "object") return null;
  if (raw.type === "acknowledged") return { type: "acknowledged", providerRef: word(raw.providerRef, 200) || null, paidBy: raw.paidBy === "plan" || raw.paidBy === "key" ? raw.paidBy : null, plan: word(raw.plan, 60) || null, model: word(raw.model, 120) || null };
  if (raw.type === "content") return typeof raw.text === "string" && raw.text !== "" ? { type: "content", text: raw.text } : null;
  if (raw.type === "completed") return { type: "completed" };
  if (raw.type === "failed") return { type: "failed", code: word(raw.code, 80) || "adapter_failed", message: word(raw.message, 400) || "The adapter reported a failure and gave no reason." };
  if (raw.type === "limits") {
    const windows = readWindows(raw.windows);
    return windows.length === 0 ? null : { type: "limits", windows };
  }
  if (raw.type === "usage") {
    const tokens = raw.tokens !== null && typeof raw.tokens === "object" ? raw.tokens : {};
    const read = { input: count(tokens.input), output: count(tokens.output), cached: count(tokens.cached) };
    const usd = raw.cost !== null && typeof raw.cost === "object" ? raw.cost.usd : null;
    const cost = typeof usd === "number" && Number.isFinite(usd) && usd >= 0 && usd <= 1e6 ? { usd, certainty: raw.cost.certainty === "reported" ? "reported" : "estimated" } : null;
    const none = read.input === null && read.output === null;
    return none && cost === null ? null : { type: "usage", tokens: none ? null : read, ...(cost ? { cost } : {}) };
  }
  return null;
}

// ---- words -------------------------------------------------------------------
const REASON_TEXT = {
  stopped_by_person: "You stopped it.",
  output_limit: "The response reached this app\u{2019}s limit for one response, and the app stopped it there.",
  acknowledge_timeout: "The adapter did not say it had the request within this app\u{2019}s time limit, and the app stopped waiting.",
  idle_timeout: "Nothing more was heard from the adapter within this app\u{2019}s time limit, and the app stopped waiting.",
  total_timeout: "The request reached this app\u{2019}s time limit for one request, and the app stopped it.",
  spend_cap: "The most you let this AI spend on its API key was reached, and the app stopped it there.",
  app_closing: "The app was closed while it was running.",
  app_stopped_before_sending: "The app stopped before the request was given to the adapter.",
  app_stopped: "The app stopped while the request was with the adapter.",
  stream_ended: "The adapter stopped answering without saying whether the response was complete.",
  adapter_error: "The adapter broke off with an error of its own, without saying how the request ended.",
  adapter_missing: "The adapter this request was made for is not in this version of the app.",
  adapter_failed: "The adapter reported a failure.",
  folder_gone: "The folder for your files could not be used, so nothing was given to the adapter.",
  not_recorded: "The end of this request could not be written to the workspace file.",
};

export const reasonText = (reason) => REASON_TEXT[reason] ?? "";

// A request as words: one short label, and one sentence that says what is
// known and what is not. `request` is a row of the requests table.
export function describeRequest(request) {
  const sent = request.dispatched_at !== null && request.dispatched_at !== undefined;
  const to = request.simulated ? "the simulated adapter" : "the adapter";
  const received = request.received_chars > 0;
  const kept = received ? " What had arrived is kept, and is marked as incomplete." : " Nothing had arrived.";
  // Whether the adapter confirmed a stop is said wherever a stop was asked
  // of it, by the person or by the app.
  const stop =
    !sent || request.stop_confirmed === null || request.stop_confirmed === undefined
      ? ""
      : request.stop_confirmed === 1
        ? " The adapter confirmed that it stopped."
        : " The adapter did not confirm that it stopped, so whether it went on is not known.";
  const why = request.detail || reasonText(request.reason);
  switch (request.status) {
    case "queued":
      return { label: "Not sent yet", sentence: `Waiting to be given to ${to}. Nothing has been sent.`, sent, complete: false };
    case "dispatched":
      return { label: "Sent \u{b7} not acknowledged", sentence: `Given to ${to}, which has not yet said that it has it.`, sent, complete: false };
    case "acknowledged":
      return { label: "Acknowledged \u{b7} no content yet", sentence: `${capital(to)} has the request. No content has arrived yet.`, sent, complete: false };
    case "receiving":
      return { label: "Receiving", sentence: "Content is arriving. The response is not complete.", sent, complete: false };
    case "completed":
      return { label: "Completed", sentence: `${capital(to)} said the response is complete.`, sent, complete: true };
    case "failed":
      return { label: "Failed", sentence: `${why}${request.error_code ? ` (${request.error_code})` : ""}${kept}`.trim(), sent, complete: false };
    case "cancelled":
      return sent
        ? { label: "Stopped by you", sentence: `You stopped it after it was given to ${to}.${stop}${kept}`, sent, complete: false }
        : { label: "Stopped by you \u{b7} not sent", sentence: `You stopped it before it was given to ${to}. Nothing was sent.`, sent, complete: false };
    case "interrupted":
      return sent
        ? { label: "Interrupted", sentence: `${why}${stop}${kept}`.trim(), sent, complete: false }
        : { label: "Interrupted \u{b7} not sent", sentence: `${why} Nothing was sent.`.trim(), sent, complete: false };
    case "unknown":
      return {
        label: "Outcome not known",
        sentence: `It was given to ${to}, and how it ended is not known. ${why}${kept} It was not sent again.`.replace(/\s+/g, " ").trim(),
        sent,
        complete: false,
      };
    default:
      return { label: "Not known", sentence: "", sent, complete: false };
  }
}

function capital(text) {
  return text ? text[0].toUpperCase() + text.slice(1) : text;
}

// The small tag beside a reply: whether a program made it up, and whether it
// is whole.
export function replyTag(request) {
  const parts = [];
  if (request.simulated) parts.push("SIMULATED \u{b7} NOT AN AI");
  if (request.status !== "completed") parts.push("INCOMPLETE");
  return parts.length ? parts.join(" \u{b7} ") : null;
}

// The small tag beside the person's own message, once a request was made for it.
export function askedTag(request) {
  const sent = request.dispatched_at !== null && request.dispatched_at !== undefined;
  if (!sent) return "SAVED HERE \u{b7} NOT SENT";
  return request.simulated ? "GIVEN TO THE SIMULATED ADAPTER \u{b7} NOT SENT TO AN AI" : "SENT";
}
