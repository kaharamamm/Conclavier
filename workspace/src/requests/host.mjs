// The request host: where an adapter runs.
//
// It lives in the main process and is the only thing that calls an adapter.
// The page never does: it names a conversation and a text, or the id of a
// request, and is told what happened through events it can only receive.
//
// What the host holds to, for every request:
//
//   - One owner. A request belongs to the host that made it, by an instance
//     name kept on its record. What an earlier run of the app left open is
//     closed by recover(), and is never taken up again.
//   - Recorded first. A request is on record before the adapter is given it,
//     and each step is on record before the page is told. A step that cannot
//     be recorded stops the request.
//   - Bounded. Each request has a limit on what it carries, what it may
//     receive, how long the adapter may take to say it has it, how long it
//     may be silent, and how long it may run. A stop waits a bounded time
//     for the adapter to confirm.
//   - Truthful ends. "completed" only when the adapter said so. An adapter
//     that says it failed is "failed". A stream that just ends, or an
//     adapter that throws, is "unknown": handed over, outcome not known.
//   - Nothing is sent twice by the host. A request that ended in any way but
//     completing is made again only by the person, as a new request.
//
// No Electron in this file: the tests run it with plain Node.

import { DEFAULT_LIMITS, describeRequest, hasEnded, readAdapterEvent, reasonText, resolveLimits } from "../domain/requests.mjs";
import { InputError } from "../domain/validate.mjs";
import { isLimitCode } from "../domain/limits.mjs";
import { newId } from "../store/ids.mjs";

// The host's own timers never keep the program running: a limit that is
// still counting is no reason for the app to stay open.
const systemTimers = {
  setTimeout(work, ms) {
    const timer = setTimeout(work, ms);
    timer.unref?.();
    return timer;
  },
  clearTimeout: (timer) => clearTimeout(timer),
};
// How many turns a stop waits for something the adapter had already said.
// How long the folder of an answer may take to be read before it, and after it.
const FOLDER_MS = 10 * 60_000;
const TURNS_FOR_WHAT_WAS_SAID = 10;
const clean = (value, max = 300) => String(value ?? "").replace(/[\x00-\x1f\x7f]/g, " ").trim().slice(0, max);
const refuse = (code, message, more = {}) => ({ ok: false, code, message, ...more });

// `auth` is the auth manager (auth/manager.mjs), for adapters that sign in.
// The host asks it for a connection's access token at the moment an adapter
// is called, hands that to the adapter and to nothing else, and keeps none.
// How much an answer on an API key writes before its cost is counted again.
const COUNT_CHARS = 2_000;

export function createRequestHost({ book, auth = null, limits: given = {}, timers = systemTimers, instance = newId("ins"), log = () => {}, relay = null }) {
  // The tools of a chat's AI (chat/tools.mjs, H6): hooks for a request whose
  // package says it works in a chat's folder. Set once by the window.
  let chatHooks = () => null;
  // What an adapter that signs in is given besides the request: a way to
  // read the connection's access token, good for as long as the sign-in is.
  const credentialsFor = (adapter, connectionId) => (book.needsSignIn(adapter) && auth ? { credentials: () => auth.credentials(connectionId) } : {});
  // What an adapter says in words is written down and shown. Any credential
  // it repeats there is taken out first.
  const worded = (value, max = 300) => clean(auth ? auth.scrub(value) : value, max);
  const limits = resolveLimits({ ...given });
  const active = new Map();
  // Requests whose end could not be written. Held so that what was received
  // can still be shown while the app runs.
  const unrecorded = new Map();
  const listeners = new Set();

  // ---- telling whoever listens ------------------------------------------------------
  // Events of one request are numbered from one with no gaps, so that a
  // listener can tell a repeat from something new, and a gap from neither.
  function emit(entry, phase, more = {}) {
    entry.n += 1;
    entry.phase = phase;
    const event = {
      v: 1,
      requestId: entry.id,
      conversationId: entry.conversationId,
      n: entry.n,
      phase,
      received: entry.text.length,
      simulated: entry.simulated,
      stopRequested: entry.stop?.by === "person",
      ...more,
    };
    for (const listener of listeners) {
      try {
        listener(event);
      } catch (error) {
        log(`a listener failed: ${error?.message ?? error}`);
      }
    }
  }

  // New text goes to the page in pieces of a bounded size, each saying where
  // in the response it begins.
  function flush(entry) {
    if (entry.flushTimer !== null) {
      timers.clearTimeout(entry.flushTimer);
      entry.flushTimer = null;
    }
    while (entry.told < entry.text.length) {
      const piece = entry.text.slice(entry.told, entry.told + limits.eventChars);
      const offset = entry.told;
      entry.told += piece.length;
      emit(entry, "receiving", { text: piece, offset });
    }
  }
  function flushSoon(entry) {
    if (limits.flushMs === 0) return flush(entry);
    if (entry.flushTimer === null) entry.flushTimer = timers.setTimeout(() => flush(entry), limits.flushMs);
    return undefined;
  }

  function checkpoint(entry) {
    if (entry.checkpointTimer !== null) {
      timers.clearTimeout(entry.checkpointTimer);
      entry.checkpointTimer = null;
    }
    if (entry.closed || entry.saved === entry.text.length) return;
    try {
      book.checkpoint(entry.id, entry.text);
      entry.saved = entry.text.length;
    } catch (error) {
      // What arrived is still in memory and is written at the end.
      log(`a checkpoint failed: ${error?.message ?? error}`);
    }
  }
  function checkpointSoon(entry) {
    if (limits.checkpointMs === 0) return checkpoint(entry);
    if (entry.checkpointTimer === null) entry.checkpointTimer = timers.setTimeout(() => checkpoint(entry), limits.checkpointMs);
    return undefined;
  }

  // ---- stopping ----------------------------------------------------------------------
  // One stop per request: the first reason stands.
  function stop(entry, by, reason) {
    if (entry.stop || entry.closed) return false;
    entry.stop = { by, reason };
    try {
      entry.controller.abort();
    } catch {
      // An adapter's own handler threw. The stop stands.
    }
    entry.wake();
    return true;
  }

  function arm(entry, name, ms, reason) {
    disarm(entry, name);
    entry.clocks[name] = timers.setTimeout(() => {
      entry.clocks[name] = null;
      stop(entry, "app", reason);
    }, ms);
  }
  function disarm(entry, name) {
    if (entry.clocks[name] !== null && entry.clocks[name] !== undefined) timers.clearTimeout(entry.clocks[name]);
    entry.clocks[name] = null;
  }

  // Resolves to the work's value, or to `late` once the time is up. The work
  // itself is left to finish or not; nothing waits for it.
  function within(work, ms, late) {
    return new Promise((resolve) => {
      const timer = timers.setTimeout(() => resolve(late), ms);
      Promise.resolve()
        .then(work)
        .then(
          (value) => {
            timers.clearTimeout(timer);
            resolve({ ok: true, value });
          },
          (error) => {
            timers.clearTimeout(timer);
            resolve({ ok: false, error });
          },
        );
    });
  }

  // Asks the adapter to stop and waits, a bounded time, to hear that it did:
  // its cancel returned, and its stream closed.
  async function confirmStop(entry, iterator) {
    const asked = await within(
      async () => {
        await Promise.all([Promise.resolve().then(() => entry.adapter.cancel(entry.id)), Promise.resolve().then(() => iterator?.return?.())]);
        return true;
      },
      limits.stopConfirmMs,
      { ok: false, late: true },
    );
    return asked.ok === true;
  }

  // An answer that ended by itself: its adapter's stream is closed too, so
  // that what it holds (its program, its session) is let go (D362). Nobody
  // waits for it, and nothing on record depends on it.
  function letGo(entry, iterator) {
    if (typeof iterator?.return !== "function") return;
    within(() => iterator.return(), limits.stopConfirmMs, { ok: false, late: true }).then((closed) => {
      if (!closed.ok) log(`an adapter did not let go of an answer that had ended: ${closed.late ? "it took too long" : (closed.error?.message ?? closed.error)}`);
    });
  }

  // ---- one request, from the adapter being given it to its end -----------------------
  async function run(entry) {
    const outcome = { status: null, reason: null, detail: null, errorCode: null, stopConfirmed: null, usage: null };
    const end = (status, reason = null, more = {}) => Object.assign(outcome, { status, reason }, more);
    let iterator = null;
    let ignored = 0;

    // A step is put on record before anything is said about it. One that
    // cannot be recorded stops the request.
    const record = (work) => {
      try {
        work();
        return true;
      } catch (error) {
        log(`a step could not be recorded: ${error?.message ?? error}`);
        stop(entry, "app", "not_recorded");
        return false;
      }
    };

    try {
      if (entry.closed) return undefined;
      // An AI on an API key that has no more to spend is given nothing (D345).
      if (!entry.stop && !entry.simulated && book.capReached(entry.connectionId) !== null) return end("interrupted", "spend_cap", { errorCode: "spend_cap" });
      // Stopped before the adapter was given anything: nothing was sent.
      if (entry.stop) return end(entry.stop.by === "person" ? "cancelled" : "interrupted", entry.stop.reason);
      // Its folder is made ready before anything is given to the AI (D349).
      if (entry.blocked) return end("interrupted", "folder_gone", { detail: entry.blocked });
      if (typeof entry.hooks?.begin === "function") {
        const ready = await Promise.race([within(() => entry.hooks.begin(), FOLDER_MS, { ok: false, late: true }), entry.stopped.then(() => null)]);
        if (entry.closed) return undefined;
        if (entry.stop) return end(entry.stop.by === "person" ? "cancelled" : "interrupted", entry.stop.reason);
        if (!ready.ok) {
          log(`a folder could not be made ready: ${ready.late ? "it took too long" : (ready.error?.message ?? ready.error)}`);
          return end("interrupted", "folder_gone", { detail: ready.late ? "The folder for your files could not be read in time." : `The folder for your files could not be used: ${worded(ready.error?.message ?? ready.error, 300)}` });
        }
      }
      if (!record(() => book.dispatched(entry.id))) return end("interrupted", "not_recorded");
      entry.sent = true;
      // What it was given counts from here, before its program says anything.
      if (entry.onKey) record(() => book.spending(entry.id));
      emit(entry, "dispatched");
      arm(entry, "acknowledge", limits.acknowledgeMs, "acknowledge_timeout");
      arm(entry, "idle", limits.idleMs, "idle_timeout");
      arm(entry, "total", entry.package?.work?.project || entry.package?.work?.folder ? limits.projectTotalMs : limits.totalMs, "total_timeout");

      try {
        iterator = entry.adapter.send(entry.package, { signal: entry.controller.signal, ...credentialsFor(entry.adapter, entry.connectionId), ...(entry.hooks ? { work: workHooks(entry) } : {}) })[Symbol.asyncIterator]();
      } catch (error) {
        return end("unknown", "adapter_error", { detail: `${reasonText("adapter_error")} (${worded(error?.message ?? error, 200)})` });
      }

      for (;;) {
        let said = null;
        const next = Promise.resolve()
          .then(() => iterator.next())
          .then(
            (result) => (said = { kind: "next", result }),
            (error) => (said = { kind: "threw", error }),
          );
        let step = await Promise.race([next, entry.stopped.then(() => ({ kind: "stop" }))]);
        if (entry.closed) return undefined;

        // A stop wins over whatever the adapter says after it. One thing
        // stands: if the very next thing the adapter had to say, already on
        // its way when the stop was asked for, is that the response is
        // complete, then the response is whole, and it is recorded as
        // completed. Saying it was cut short would be untrue.
        if (entry.stop) {
          for (let turn = 0; turn < TURNS_FOR_WHAT_WAS_SAID && said === null; turn += 1) await null;
          if (entry.closed) return undefined;
          const already = said?.kind === "next" && !said.result.done ? readAdapterEvent(said.result.value) : null;
          if (already?.type !== "completed") break;
          step = said;
        }
        const heard = step.kind === "next" && !step.result.done ? readAdapterEvent(step.result.value) : null;

        if (step.kind === "threw") return end("unknown", "adapter_error", { detail: `${reasonText("adapter_error")} (${worded(step.error?.message ?? step.error, 200)})` });
        if (step.result.done) return end("unknown", "stream_ended");
        if (heard === null) {
          // Not one of the things an adapter may say. It is not used.
          ignored += 1;
          continue;
        }
        if (entry.waiting === 0) arm(entry, "idle", limits.idleMs, "idle_timeout");

        if (heard.type === "completed") {
          flush(entry);
          return end("completed");
        }
        if (heard.type === "failed") {
          flush(entry);
          return end("failed", "adapter_failed", { detail: worded(heard.message, 400), errorCode: worded(heard.code, 80) });
        }
        if (heard.type === "usage") {
          const counted = outcome.usage?.tokens?.output ?? 0;
          outcome.usage = { tokens: heard.tokens ?? outcome.usage?.tokens ?? null, ...(heard.cost ?? outcome.usage?.cost ? { cost: heard.cost ?? outcome.usage.cost } : {}) };
          entry.usage = outcome.usage;
          // The text so far is in this cost only if as much was counted as it
          // may hold: a new call, or a helper's, is told before the text is.
          const pending = entry.text.length - entry.costAt;
          if (heard.cost && (!heard.tokens || ((heard.tokens.output ?? 0) - counted) * 8 >= pending)) entry.costAt = entry.text.length;
          if (heard.cost && !withinCap(entry)) break;
          continue;
        }
        // What the plan said is left. Kept for the connection; a reading that
        // cannot be written changes nothing about the request.
        if (heard.type === "limits") {
          keepLimits(entry.connectionId, entry.adapter, heard.windows);
          continue;
        }
        // Content proves the adapter has the request, said or not.
        if (!entry.acknowledged) {
          const said = heard.type === "acknowledged" ? heard : {};
          if (!record(() => book.acknowledged(entry.id, said.providerRef ? worded(said.providerRef, 200) : null, { paidBy: said.paidBy ?? null, plan: said.plan ? worded(said.plan, 60) : null, model: said.model ? worded(said.model, 120) : null }))) break;
          entry.acknowledged = true;
          disarm(entry, "acknowledge");
          emit(entry, "acknowledged");
        }
        if (heard.type === "acknowledged") continue;

        if (!entry.receiving) {
          if (!record(() => book.receiving(entry.id))) break;
          entry.receiving = true;
        }
        const room = limits.outputChars - entry.text.length;
        if (heard.text.length > room) {
          entry.text += heard.text.slice(0, Math.max(0, room));
          flush(entry);
          stop(entry, "app", "output_limit");
          break;
        }
        entry.text += heard.text;
        flushSoon(entry);
        checkpointSoon(entry);
        // What it writes costs too, before its program counts it.
        if (entry.onKey && entry.text.length - entry.countedAt >= COUNT_CHARS && !withinCap(entry)) break;
      }

      // Stopped while with the adapter.
      flush(entry);
      const confirmed = await confirmStop(entry, iterator);
      if (entry.closed) return undefined;
      return end(entry.stop.by === "person" ? "cancelled" : "interrupted", entry.stop.reason, { stopConfirmed: confirmed, ...(entry.stop.reason === "spend_cap" ? { errorCode: "spend_cap" } : {}) });
    } catch (error) {
      log(`a request broke off inside the host: ${error?.stack ?? error}`);
      if (entry.closed) return undefined;
      return entry.sent ? end("unknown", "adapter_error", { detail: "The app itself broke off while the request was with the adapter." }) : end("interrupted", "not_recorded");
    } finally {
      if (outcome.status === "completed" || outcome.status === "failed") letGo(entry, iterator);
      // What it did to the files is on record before its end is said (D349).
      if (!entry.closed && typeof entry.hooks?.finish === "function") {
        for (const name of Object.keys(entry.clocks)) disarm(entry, name);
        await within(() => entry.hooks.finish(), FOLDER_MS, null);
      }
      if (!entry.closed) settle(entry, outcome, ignored);
    }
  }

  // On an API key: what this answer has cost so far is counted against what
  // the person lets the AI spend, together with every other answer on it
  // (D345). False once nothing is left, and the answer is stopped. A cost its
  // program reported is said at the end of an answer, which is then whole.
  function withinCap(entry) {
    if (!entry.onKey) return true;
    entry.countedAt = entry.text.length;
    const cost = entry.usage?.cost ?? null;
    let room = null;
    // What cannot be counted is not let go on.
    try {
      room = book.spending(entry.id, { cost, outputChars: entry.text.length, sinceChars: entry.text.length - entry.costAt });
    } catch (error) {
      log(`what an answer has cost could not be recorded: ${error?.message ?? error}`);
      stop(entry, "app", "not_recorded");
      return false;
    }
    if (room === null || room > 0 || cost?.certainty === "reported") return true;
    stop(entry, "app", "spend_cap");
    return false;
  }

  // Writes the end, tells the page, and lets the request go.
  function settle(entry, outcome, ignored = 0) {
    entry.closed = true;
    for (const opened of entry.relayed.splice(0)) opened.close();
    for (const name of Object.keys(entry.clocks)) disarm(entry, name);
    if (entry.flushTimer !== null) timers.clearTimeout(entry.flushTimer);
    if (entry.checkpointTimer !== null) timers.clearTimeout(entry.checkpointTimer);
    entry.flushTimer = null;
    entry.checkpointTimer = null;
    // Whatever arrived and was not yet told is told before the end is.
    while (entry.told < entry.text.length) {
      const piece = entry.text.slice(entry.told, entry.told + limits.eventChars);
      const offset = entry.told;
      entry.told += piece.length;
      emit(entry, "receiving", { text: piece, offset });
    }

    let row = null;
    try {
      row = book.finish(entry.id, { status: outcome.status, reason: outcome.reason, detail: outcome.detail, errorCode: outcome.errorCode, text: entry.text, stopConfirmed: outcome.stopConfirmed, usage: outcome.usage, sinceChars: entry.text.length - entry.costAt });
    } catch (error) {
      log(`the end of a request could not be recorded: ${error?.stack ?? error}`);
    }
    active.delete(entry.id);
    if (row !== null) {
      try {
        entry.hooks?.ended?.(row);
      } catch (error) {
        log(`what a request's tools did could not be kept: ${error?.message ?? error}`);
      }
    }
    const result = { status: outcome.status, reason: outcome.reason, saved: row !== null, stopConfirmed: outcome.stopConfirmed, sent: entry.sent, ignoredEvents: ignored };
    if (row === null) {
      // Never reported as saved. The record still holds the request as open;
      // the next start of the app will close it as not known or interrupted.
      unrecorded.set(entry.id, { ...result, conversationId: entry.conversationId, text: entry.text, simulated: entry.simulated });
      emit(entry, outcome.status, {
        final: true,
        saved: false,
        label: "Not recorded",
        sentence: `${reasonText("not_recorded")} What is shown is held in memory only and will be gone when the app closes. Close and start the app to go on in this conversation; the request will then be recorded as ${entry.sent ? "outcome not known" : "interrupted"}.`,
      });
    } else {
      const said = describeRequest(row);
      emit(entry, row.status, { final: true, saved: true, label: said.label, sentence: said.sentence, replyMessageId: row.reply_message_id });
    }
    entry.resolve(result);
    // After an answer, on the person's own press that made it: an adapter
    // that can say what is left of the plan, and does not say it on the way,
    // is asked now. Never on a timer.
    afterAnswer(entry);
  }

  function keepLimits(connectionId, adapter, windows) {
    try {
      book.recordLimits(connectionId, adapter, windows);
    } catch (error) {
      log(`what a plan said is left could not be recorded: ${error?.message ?? error}`);
    }
  }
  // Asks an adapter what is left of the plan behind a connection, once at a
  // time for each connection.
  const reading = new Map();
  function askLimits(connectionId, adapter) {
    if (!adapter || adapter.simulated === true || typeof adapter.limits !== "function") return Promise.resolve({ ok: false, code: "not_reported", message: "This AI says what is left of its plan only when it answers." });
    if (reading.has(connectionId)) return reading.get(connectionId);
    const asked = within(() => adapter.limits(), limits.acknowledgeMs, { ok: false, late: true }).then((answer) => {
      reading.delete(connectionId);
      if (!answer.ok) return { ok: false, code: "not_read", message: answer.late ? "It did not say in time." : `It could not say: ${worded(answer.error?.message ?? answer.error, 200)}` };
      const windows = Array.isArray(answer.value) ? answer.value : [];
      keepLimits(connectionId, adapter, windows);
      return { ok: true, windows: windows.length };
    });
    reading.set(connectionId, asked);
    return asked;
  }
  function afterAnswer(entry) {
    if (entry.simulated || !entry.sent || typeof entry.adapter.limits !== "function" || entry.adapter.limitsInStream === true) return;
    askLimits(entry.connectionId, entry.adapter).catch(() => {});
  }
  // A refusal's words without its last sentence, to say more after them.
  const bare = (message) => String(message ?? "").replace(/\s*Nothing was sent\.$/, "");

  // A step of a lead's run (H4): the adapter asks the run "may I?" for each
  // tool, and says what it used. While a question waits for the person, the
  // limit on silence does not run: the AI is waiting, not silent.
  function workHooks(entry) {
    // What the AI waits for is counted on the request, so that what it still
    // says meanwhile does not start the limit again (D362).
    const whileItWaits = async (work) => {
      entry.waiting += 1;
      disarm(entry, "idle");
      try {
        return await work();
      } finally {
        entry.waiting -= 1;
        if (entry.waiting === 0 && !entry.closed && !entry.stop) arm(entry, "idle", limits.idleMs, "idle_timeout");
      }
    };
    const hooks = Object.freeze({
      async permit(question) {
        return whileItWaits(() => entry.hooks.permit(question));
      },
      used(event) {
        try {
          entry.hooks.used?.(event);
        } catch (error) {
          log(`a run could not count a tool: ${error?.message ?? error}`);
        }
      },
      // Whether pictures the AI makes are kept, and keeping one (a chat's
      // hooks only, chat/tools.mjs).
      keepsPictures: typeof entry.hooks.picture === "function",
      picture(made) {
        try {
          return entry.hooks.picture?.(made) === true;
        } catch (error) {
          log(`a picture could not be kept: ${error?.message ?? error}`);
          return false;
        }
      },
      // A command the AI asked the app to run: while it runs, the request is
      // not idle, as while a question waits for an answer.
      async command(asked) {
        if (typeof entry.hooks.command !== "function") return { ok: false, text: "Commands are off for you here." };
        return whileItWaits(() => entry.hooks.command(asked));
      },
      // A program's tool the AI uses (D266): while it runs, or waits for the
      // person's answer on a card, the request is not idle.
      async program(asked) {
        if (typeof entry.hooks.program !== "function") return { ok: false, text: "No program is offered to you here." };
        return whileItWaits(() => entry.hooks.program(asked));
      },
      // A website tab the AI uses (D265): while the app reads, presses or
      // waits for the person's answer on a card, the request is not idle.
      async site(asked) {
        if (typeof entry.hooks.site !== "function") return { ok: false, text: "No website tab is turned on for you here." };
        return whileItWaits(() => entry.hooks.site(asked));
      },
      // The AI's research browser (D268): while a page opens or a card
      // waits for the person, the request is not idle.
      async browse(asked) {
        if (typeof entry.hooks.browse !== "function") return { ok: false, text: "No research browser is offered to you here." };
        return whileItWaits(() => entry.hooks.browse(asked));
      },
      // The run's running app (D285): while it starts, or a card waits for
      // the person before their Unity opens, the request is not idle.
      async app(asked) {
        if (typeof entry.hooks.app !== "function") return { ok: false, text: "No running app is offered to you here." };
        return whileItWaits(() => entry.hooks.app(asked));
      },
      // One of the person's own skills, read for ChatGPT or Gemini (D305).
      async skill(asked) {
        if (typeof entry.hooks.skill !== "function") return { ok: false, text: "No skills of the person's are offered to you here." };
        return await entry.hooks.skill(asked);
      },
      // The whole of a note brought in from the person's other apps (D305).
      async note(asked) {
        if (typeof entry.hooks.note !== "function") return { ok: false, text: "No note of that kind is given to you here." };
        return await entry.hooks.note(asked);
      },
      // The person's shared library (D350): searched, or copied from.
      async library(asked) {
        if (typeof entry.hooks.library !== "function") return { ok: false, text: "No library is offered to you here." };
        return await entry.hooks.library(asked);
      },
      // The relay (D267): the app's own tools for an AI that is not Claude,
      // put to these same hooks. One registration per answer; it is closed
      // by the adapter when the answer ends, and here when the request ends.
      ...(relay
        ? {
            async relay(wanted) {
              if (entry.closed || entry.stop) return null;
              const opened = await relay.open({ ...wanted, hooks });
              if (opened === null) return null;
              if (entry.closed) {
                opened.close();
                return null;
              }
              entry.relayed.push(opened);
              return opened;
            },
          }
        : {}),
    });
    return hooks;
  }

  function newEntry(made) {
    let wake;
    let resolve;
    const entry = {
      id: made.requestId,
      conversationId: made.request.conversation_id,
      connectionId: made.request.connection_id,
      simulated: made.request.simulated === 1,
      onKey: book.paidByKey(made.request),
      // The latest usage its adapter gave, how much text there was then, and
      // when what it wrote was last counted (D345).
      usage: null,
      costAt: 0,
      countedAt: 0,
      adapter: made.adapter,
      package: made.package,
      hooks: made.hooks ?? null,
      // Why its folder cannot be used, where it cannot (D349): nothing is sent.
      blocked: made.blocked ?? null,
      relayed: [],
      // How many questions, commands and tools of its the app is busy with.
      waiting: 0,
      controller: new AbortController(),
      n: 0,
      phase: "queued",
      text: "",
      told: 0,
      saved: 0,
      sent: false,
      acknowledged: false,
      receiving: false,
      stop: null,
      closed: false,
      clocks: {},
      flushTimer: null,
      checkpointTimer: null,
    };
    entry.stopped = new Promise((done) => {
      wake = done;
    });
    entry.settled = new Promise((done) => {
      resolve = done;
    });
    entry.wake = wake;
    entry.resolve = resolve;
    return entry;
  }

  // `keep` says that the answer asked for next is this target's own, so that
  // a program started for it may wait for it. Where the folder it works in is
  // settled only when the answer starts (D349), it could not be used, and is
  // not kept waiting (D362).
  async function readyOne(target, { keep = true } = {}) {
    const same = keep && !target.work?.place;
    const capped = target.adapter.simulated === true ? null : book.capReached(target.connection.id, target.name);
    if (capped) return refuse("spend_cap", `${capped} Nothing was sent.`);
    if (auth && book.needsSignIn(target.adapter)) {
      const prepared = await auth.prepare(target.connection.id);
      if (!prepared.ok) return refuse(prepared.code, `${prepared.message} Nothing was sent.`);
    }
    if (typeof target.adapter.prepare !== "function") return null;
    const asked = await within(() => target.adapter.prepare({ model: target.model, effort: target.effort, instructions: target.instructions, group: target.group, ...(same ? { work: target.work ?? null } : { keep: false }) }), limits.acknowledgeMs, { ok: false, late: true });
    if (asked.ok && asked.value?.ok === true) return null;
    const why = asked.ok ? worded(asked.value?.message, 400) || "The adapter would not take the request." : asked.late ? "The adapter did not get ready within this app\u{2019}s time limit." : `The adapter could not get ready: ${worded(asked.error?.message ?? asked.error, 200)}`;
    return refuse(asked.ok ? worded(asked.value?.code, 80) || "not_ready" : "not_ready", `${why} Nothing was sent.`);
  }

  function start(made) {
    if (!made.ok) return made;
    // A group chat's message: one request for each AI it is for, run side by side.
    if (made.group) {
      const together = made.made.length > 1;
      const started = made.made.map((one) => start({ ok: true, ...one, together }));
      return { ok: true, group: true, messageId: made.messageId, requestIds: started.map((one) => one.requestId) };
    }
    if (!made.hooks && made.package?.work?.role === "chat") {
      let hooks = null;
      try {
        hooks = chatHooks(made, { together: made.together === true });
      } catch (error) {
        log(`a chat's tools could not be prepared: ${error?.message ?? error}`);
        if (error?.folder === true) made = { ...made, blocked: `The folder for your files could not be used: ${worded(error?.message ?? error, 300)}` };
      }
      // The folder is chosen now, when the answer starts, not when it was asked.
      made = { ...made, hooks, ...(hooks?.work ? { package: Object.freeze({ ...made.package, work: Object.freeze({ ...made.package.work, ...hooks.work }) }) } : {}) };
    }
    const entry = newEntry(made);
    active.set(entry.id, entry);
    emit(entry, "queued");
    // After this returns, so that the caller has the request's id before
    // anything is said about it.
    Promise.resolve().then(() => run(entry));
    return { ok: true, requestId: entry.id, messageId: made.messageId };
  }

  return {
    instance,
    limits,

    // Listeners are told of every step of every request. Returns the way to
    // stop listening.
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },

    // Closes what an earlier run of the app left open. Call once, at the
    // start, before anything else.
    recover: () => book.recover(instance),

    // The person's message, and a request for it. The message is saved and
    // the request made together; the adapter is given it afterwards.
    send({ conversationId, body, to = null, skills = null, attach = null, brief = null }) {
      return start(book.begin({ conversationId, body, to, instance, limits, skillIds: skills, attach, brief }));
    },

    // The person pressed Send (H3, D183). What is in the way is asked first,
    // as `ready` does. An AI at its plan's limit, known before anything is
    // sent, is not given the message: in a direct chat another AI of the
    // person's answers in its place, unless the chat is set to wait; in a
    // group chat it sits the round out and the others answer. Still one
    // request for each AI the one press is for, and nothing is sent twice.
    async submit({ conversationId, body, to = null, skills = null, attach = null, brief = null, from = null }) {
      let targets;
      try {
        targets = book.targetsOf(conversationId, limits, to);
      } catch {
        targets = [];
      }
      if (targets.length === 0) return this.send({ conversationId, body, to, skills, attach, brief });
      if (targets[0].direct !== true) {
        const answers = await Promise.all(targets.map((target) => readyOne(target)));
        const skipped = [];
        const left = [];
        for (const [index, answer] of answers.entries()) {
          if (answer !== null && isLimitCode(answer.code)) skipped.push({ name: targets[index].name, why: bare(answer.message) });
          else if (answer !== null) return { ...answer, message: `${targets[index].name}: ${answer.message}` };
          else left.push(targets[index]);
        }
        if (left.length === 0) return refuse("plan_limit", `${skipped.map((entry) => `${entry.name}: ${entry.why}`).join(" ")} Nothing was sent.`);
        return start(book.begin({ conversationId, body, to: skipped.length > 0 ? left.map((target) => target.seatId) : to, instance, limits, skipped, skillIds: skills, attach, brief, from }));
      }
      const [own] = targets;
      const back = own.adapter.simulated === true ? null : book.atLimit(own.connection.id, own.model);
      const capped = back !== null ? book.capReached(own.connection.id, own.name) : null;
      if (capped) return refuse("spend_cap", `${capped} Nothing was sent.`);
      let limited = back !== null ? refuse("plan_limit", `${own.name} has used up its plan\u{2019}s limit for now. Nothing was sent.`) : null;
      if (!limited) {
        const answer = await readyOne(own);
        if (answer === null) return this.send({ conversationId, body, to, skills, attach, brief });
        if (!isLimitCode(answer.code)) return answer;
        limited = answer;
      }
      if (book.waitsFor(conversationId)) return { ...limited, message: `${bare(limited.message)} This chat waits for ${own.name}. Nothing was sent.`, waiting: true };
      const [standIn] = book.targetsOf(conversationId, limits, null, { standIn: true });
      if (!standIn) return { ...limited, message: `${bare(limited.message)} No other AI of yours can answer in its place now. Nothing was sent.` };
      const ready = await readyOne(standIn);
      if (ready !== null) return { ...limited, message: `${bare(limited.message)} ${standIn.name} could not answer in its place either: ${ready.message}` };
      const made = start(book.begin({ conversationId, body, instance, limits, standIn: true, skillIds: skills, attach, brief }));
      return made.ok ? { ...made, standIn: standIn.name, standInFor: own.name } : made;
    },

    // The last request of a conversation, made again because the person
    // asked. It is a new request with a name of its own. `standIn` asks
    // another AI of the person's, in place of one that ran out mid-answer:
    // on the person's own press, once (H3, D183). A stand-in's request made
    // again is made of a stand-in again.
    again({ requestId, standIn = false }) {
      const previous = book.byId(requestId);
      if (!previous) throw new InputError("That request does not exist.");
      // A request of a lead's run is asked again by its lead, inside the run, never from here (H4).
      if (previous.run_id) return { ok: false, code: "part_of_a_run", message: "That was a step of a run. Give the lead the goal again to run it again. Nothing was sent." };
      return start(book.begin({ conversationId: previous.conversation_id, retryOf: previous.id, instance, limits, standIn: standIn === true || book.wasStandIn(previous) }));
    },

    // What the plan behind a connection says is left, asked of its adapter
    // on the person's action (opening the card, adding the AI).
    async readLimits({ connectionId }) {
      const connection = book.connectionOf(connectionId);
      return askLimits(connection.id, book.adapterFor(connection));
    },

    // Before a message is handed over, on the person's own action of
    // sending, and at no other time. On a connection that signs in, its
    // access token is brought in date, if it is about to run out. An adapter
    // that can tell beforehand whether it would take the request is asked
    // (Claude Code: how it is signed in), so that a refusal comes before any
    // request is made, and nothing reads as sent. Resolves to null when there
    // is nothing in the way, or to the refusal.
    // In a group chat every AI the message is for is asked, side by side, and
    // the first refusal is the answer, named by who refused.
    async ready({ conversationId = null, requestId = null, to = null }) {
      const previous = requestId ? book.byId(requestId) : null;
      let targets;
      try {
        targets = book.targetsOf(conversationId ?? previous?.conversation_id ?? null, limits, previous?.participant_id ? [previous.participant_id] : to);
      } catch {
        // What the page named is judged again where the request is made.
        return null;
      }
      const group = targets.some((target) => target.group !== null);
      const answers = await Promise.all(targets.map((target) => readyOne(target)));
      const refused = answers.findIndex((answer) => answer !== null);
      if (refused < 0) return null;
      const answer = answers[refused];
      return group ? { ...answer, message: `${targets[refused].name}: ${answer.message}` } : answer;
    },

    // Whether one target would take a request now: the same as `ready`, for
    // one AI the main process chose.
    // A run's lead is given its own words, so what is started here is not for it.
    readyTarget: (target) => readyOne(target, { keep: target.group !== null }),

    // Stops a request. Resolves once the request has ended, which a stop
    // brings about within a bounded time.
    async cancel({ requestId }) {
      const entry = active.get(requestId);
      if (!entry) {
        const row = book.byId(requestId);
        if (!row) throw new InputError("That request does not exist.");
        if (hasEnded(row.status)) return refuse("already_ended", `That request had already ended (${describeRequest(row).label.toLowerCase()}). Stopping it changed nothing.`, { status: row.status });
        return refuse("not_running", "That request is not running in this app, so there is nothing to stop. It is closed when the app is next started.", { status: row.status });
      }
      if (!entry.stop && !entry.closed) {
        try {
          book.stopRequested(entry.id);
        } catch (error) {
          log(`a stop could not be recorded: ${error?.message ?? error}`);
        }
        if (stop(entry, "person", "stopped_by_person")) emit(entry, entry.phase);
      }
      const result = await entry.settled;
      return { ok: true, ...result, stoppedByYou: result.status === "cancelled" };
    },

    // Stops every request running in a conversation: a group chat's "Stop all".
    async cancelAll({ conversationId }) {
      const running = [...active.values()].filter((entry) => entry.conversationId === conversationId);
      const results = await Promise.all(running.map((entry) => this.cancel({ requestId: entry.id })));
      return { ok: true, stopped: results.filter((result) => result.ok && result.stoppedByYou).length, of: running.length };
    },

    // What is known of a request now, for a page that opened late or missed
    // an event.
    state({ requestId }) {
      const entry = active.get(requestId);
      if (entry) return { requestId: entry.id, conversationId: entry.conversationId, open: true, running: true, phase: entry.phase === "receiving" || entry.receiving ? "receiving" : entry.phase, n: entry.n, text: entry.text.slice(0, entry.told), received: entry.told, simulated: entry.simulated, stopRequested: entry.stop?.by === "person" };
      const left = unrecorded.get(requestId);
      if (left) return { requestId, conversationId: left.conversationId, open: false, running: false, phase: left.status, saved: false, label: "Not recorded", text: left.text, received: left.text.length, simulated: left.simulated, stopRequested: false };
      const row = book.byId(requestId);
      if (!row) throw new InputError("That request does not exist.");
      // Open on record and not running here: left by a run of the app that is gone.
      return { requestId, conversationId: row.conversation_id, open: !hasEnded(row.status), running: false, phase: row.status, saved: true, text: row.partial_text ?? "", received: row.received_chars, simulated: row.simulated === 1, stopRequested: row.stop_requested_at !== null };
    },

    // Asks the adapter of a connection to find it and reach it, and to list
    // its models. What it reports is what the connection then says.
    //
    // A check never signs in. A connection whose adapter signs in is checked
    // only while it is signed in and allowed to use; otherwise its adapter is
    // not called at all, and the person is told to sign in.
    async checkConnection({ id }) {
      const connection = book.connectionOf(id);
      const adapter = book.adapterFor(connection);
      if (!adapter) return refuse("no_adapter", "This version of the app has no adapter that can reach it. Nothing was checked.");
      if (book.needsSignIn(adapter)) {
        if (!auth) return refuse("not_signed_in", "This connection has to be signed in first. Nothing was checked.");
        const prepared = await auth.prepare(connection.id);
        if (!prepared.ok) return refuse(prepared.code, `${prepared.message} Nothing was checked.`);
        if (!auth.fresh(connection.id)) return refuse("not_signed_in", "This connection has to be signed in first. Nothing was checked.");
      }
      const described = Object.freeze({ id: connection.id, label: connection.label, provider: connection.provider, route: connection.route });
      const given = credentialsFor(adapter, connection.id);
      const late = { ok: false, error: new Error("it did not answer in time") };
      // Put on a plan or on a key meanwhile (D345), its answer is about what it was.
      const changed = () => {
        const now = book.connectionOf(id);
        return now.route !== connection.route || now.provider !== connection.provider || book.adapterFor(now) !== adapter;
      };
      const old = () => refuse("changed", "It was changed while it was being checked. The newer check says how it is.");
      const checked = await within(() => adapter.check(described, given), limits.acknowledgeMs, late);
      if (changed()) return old();
      // What the adapter says went wrong is written down: without any credential it repeats.
      const reported = checked.ok && checked.value !== null && typeof checked.value === "object" && typeof checked.value.error === "string" ? { ...checked.value, error: worded(checked.value.error, 400) } : checked.value;
      const outcome = book.recordCheck(connection.id, adapter, checked.ok ? reported : { error: `The adapter\u{2019}s check failed: ${worded(checked.error?.message ?? checked.error, 200)}` });
      if (!outcome.reachable) return refuse("not_reachable", outcome.error);
      const listed = await within(() => adapter.listModels(described, given), limits.acknowledgeMs, late);
      if (changed()) return old();
      if (!listed.ok) {
        book.recordCheck(connection.id, adapter, { discovered: true, authenticated: true, reachable: true, error: `The adapter could not list its models: ${worded(listed.error?.message ?? listed.error, 200)}` });
        return refuse("no_catalog", "The adapter reached it and could not list its models.");
      }
      const catalog = book.recordCatalog(connection.id, adapter, listed.value);
      // Added or checked on the person's action: what is left of its plan is asked too.
      askLimits(connection.id, adapter).catch(() => {});
      return { ok: true, adapter: adapter.id, simulated: adapter.simulated === true, ...catalog };
    },

    // The app is closing. Every request is ended now, in this very call: one
    // that was never handed over as not sent, one that was as interrupted,
    // with nothing confirmed, because nothing was waited for.
    shutdown() {
      for (const entry of [...active.values()]) {
        if (entry.closed) continue;
        try {
          entry.controller.abort();
        } catch {
          // An adapter's own handler threw.
        }
        if (entry.sent) {
          Promise.resolve()
            .then(() => entry.adapter.cancel(entry.id))
            .catch(() => {});
        }
        settle(entry, { status: "interrupted", reason: "app_closing", detail: null, errorCode: null, stopConfirmed: entry.sent ? false : null, usage: entry.usage });
      }
    },

    // A request that was started here, once it has ended: its result, as
    // `cancel` gives it. Null for one that is not running here.
    whenDone: (requestId) => active.get(requestId)?.settled ?? Promise.resolve(null),
    useChatTools(given) {
      chatHooks = typeof given === "function" ? given : () => null;
    },

    // Starts a request a lead's run made (runs/engine.mjs), with the run's
    // hooks for the tools of a step.
    startWork: (made) => start(made),

    // One turn the app asks for in a brainstorm (talk/engine.mjs, D358).
    startTalk: (turn) => start(book.beginTalkTurn({ ...turn, instance, limits })),

    // For the tests: resolves when nothing is running.
    async idle() {
      while (active.size > 0) await Promise.all([...active.values()].map((entry) => entry.settled));
    },
    running: () => active.size,
  };
}

export { DEFAULT_LIMITS };
