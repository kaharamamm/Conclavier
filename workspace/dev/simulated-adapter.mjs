// A simulated adapter, for the demonstration of O2-A and for nothing else.
//
// It is not an AI and it reaches nothing. It is a few lines of program that
// hand back made-up words one at a time, so that the workspace can be seen
// receiving a reply piece by piece, being stopped, and meeting an adapter
// that fails, falls silent or will not stop.
//
// It is never part of the app that `npm start` runs: main.mjs does not load
// this folder, and a test checks that nothing under src/ or renderer/ does.
// It opens no file, starts no program and makes no network request.
//
// What it does is chosen by the first word of the person's message:
//
//   (anything)   acknowledges, then about 13 seconds of made-up text, then
//                says the response is complete
//   long ...     the same, for about a minute
//   short ...    a dozen words
//   fail ...     some text, then says it failed
//   drop ...     some text, then stops answering without saying how it ended
//   silent ...   never says it has the request, and sends nothing
//   stuck ...    goes on sending after it is told to stop, and never confirms

const FILLER = [
  "This reply is simulated.",
  "No AI wrote it, and nothing left this computer:",
  "a small program inside Conclavier is handing over these words one at a time,",
  "so that a reply can be seen arriving piece by piece and can be stopped part way.",
  "Everything that happens to this request is put on record before it is shown:",
  "that it was made, that it was given to the adapter, that the adapter said it had it,",
  "that content began to arrive, and the one way it ended.",
  "If you press Stop now, what has arrived is kept and marked as incomplete,",
  "and the record says whether the adapter confirmed that it stopped.",
  "If you let it run, the adapter says that the response is complete,",
  "and only then is it recorded as completed.",
  "Nothing here is counted as tokens, because no provider reported any.",
];

const PLANS = {
  long: { words: 520, note: "This is the long one: about a minute of made-up text." },
  short: { words: 12 },
  fail: { words: 30, end: "fail" },
  drop: { words: 30, end: "drop" },
  silent: { silent: true },
  stuck: { words: 400, stuck: true, note: "This one ignores a stop: it goes on, and never confirms that it stopped." },
};

function planFor(text) {
  const first = String(text ?? "").trim().split(/\s+/)[0]?.toLowerCase().replace(/[^a-z]/g, "") ?? "";
  return { name: Object.hasOwn(PLANS, first) ? first : "plain", words: 110, ...(PLANS[first] ?? {}) };
}

function wordsFor(request, plan) {
  const last = request.input.at(-1)?.text ?? "";
  const shown = last.replace(/\s+/g, " ").trim();
  const opening = [
    ...FILLER.slice(0, 4),
    `Your message was ${last.length} character${last.length === 1 ? "" : "s"} long${shown ? ` and began \u{201c}${shown.slice(0, 60)}${shown.length > 60 ? "\u{2026}" : ""}\u{201d}` : ""}.`,
    `The request carried ${request.input.length} message${request.input.length === 1 ? "" : "s"} of this conversation.`,
    ...(plan.note ? [plan.note] : []),
    ...FILLER.slice(4),
  ];
  const words = opening.join(" ").split(" ");
  // Paragraphs, so that the page has something to lay out.
  const out = [];
  for (let index = 0; out.length < plan.words; index += 1) {
    const word = words[index % words.length];
    const sentenceEnd = /[.:]$/.test(out.at(-1) ?? "");
    out.push(index > 0 && index % words.length === 0 ? `\n\n${word}` : sentenceEnd && out.length % 45 === 0 ? `\n\n${word}` : word);
  }
  return out;
}

export function createSimulatedAdapter({ wordsPerSecond = 9 } = {}) {
  let made = 0;
  // Waits, and stops waiting at once when told to stop.
  const wait = (ms, signal) =>
    new Promise((resolve) => {
      if (signal?.aborted) return resolve();
      const timer = setTimeout(resolve, ms);
      signal?.addEventListener(
        "abort",
        () => {
          clearTimeout(timer);
          resolve();
        },
        { once: true },
      );
      return undefined;
    });
  const stuck = new Set();

  return {
    id: "simulated",
    label: "Simulated adapter",
    providers: ["simulated"],
    routes: ["local_runtime"],
    simulated: true,

    // There is nothing to find, nothing to sign in to and nothing to reach.
    // It says it is there and ready, and no more.
    async check() {
      return { discovered: true, reachable: true };
    },

    // Names for made-up answers. Not models of any provider.
    async listModels() {
      return [{ model: "simulated-reply", efforts: null }];
    },

    async *send(request, { signal }) {
      made += 1;
      const plan = planFor(request.input.at(-1)?.text);
      // A stop is honoured at once, except by the one that is there to show a stop that is not.
      const heed = plan.stuck ? null : signal;
      if (plan.stuck) stuck.add(request.requestId);
      const stopped = () => heed?.aborted === true;

      if (plan.silent) {
        // Never says it has the request. The app's own time limit ends it.
        await wait(24 * 60 * 60 * 1_000, signal);
        return;
      }
      await wait(350, heed);
      if (stopped()) return;
      yield { type: "acknowledged", providerRef: `simulated-${made}` };
      await wait(500, heed);

      const words = wordsFor(request, plan);
      for (let index = 0; index < words.length; index += 1) {
        if (stopped()) return;
        const word = words[index];
        yield { type: "content", text: index === 0 || word.startsWith("\n") ? word : ` ${word}` };
        await wait(1_000 / wordsPerSecond, heed);
      }
      if (stopped()) return;
      if (plan.end === "fail") {
        yield { type: "failed", code: "simulated_failure", message: "The simulated adapter was asked to fail here, to show how a failure looks." };
        return;
      }
      // Stops answering without saying how it ended.
      if (plan.end === "drop") return;
      yield { type: "completed" };
    },

    // Confirms a stop at once, except for the one that never does.
    cancel(requestId) {
      return stuck.has(requestId) ? new Promise(() => {}) : Promise.resolve();
    },
  };
}
