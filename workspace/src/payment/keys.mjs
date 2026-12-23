// How an AI is paid for (H8, D331, D345): the person's plan, which is what
// every AI starts with, or an API key of theirs that the provider bills by
// use. The app's part of that, and nothing more:
//
//   - each AI is one or the other, on its usual connection, and only the
//     person changes it: a key never stands in for a plan at its limit, and a
//     plan never for a key;
//   - the key is pasted once or read from this computer by its one name, on
//     the person's press; it goes straight into the vault (encrypted by the
//     system for their account), and is never in the workspace file, a view,
//     a log or an AI's text. It leaves the vault only for the environment of
//     the AI's own program as it is started (the adapters' `key`);
//   - what is spent is added up from each answer's cost on record, and a day
//     and a month have a cap. A cap that is reached reads as a used-up window
//     of a plan does, so nothing more is sent anywhere until it starts again
//     or the person raises it.
//
// A try of an upgrade (D301) has no key, so nothing in it can cost money.

import { InputError } from "../domain/validate.mjs";
import { Secret } from "../auth/secret.mjs";
import { MAKER, PRICES_READ, costOfText } from "./prices.mjs";

export const FIRST_CAPS = Object.freeze({ day: 5, month: 50 });
export const MOST_CAP = 100_000;
// The name each provider's own documentation gives the key.
export const KEY_NAMES = Object.freeze({ "claude-code": "ANTHROPIC_API_KEY", "codex-chat": "OPENAI_API_KEY", antigravity: "GEMINI_API_KEY" });
const PROVIDER = Object.freeze({ "claude-code": "Anthropic", "codex-chat": "OpenAI", antigravity: "Google" });
const PROGRAM = Object.freeze({ "claude-code": "Claude Code", "codex-chat": "Codex", antigravity: "Antigravity" });
// Refusals the provider gave before it did any work.
const UNBILLED = Object.freeze(["key_refused", "no_key", "key_no_credit", "key_busy", "key_not_used", "not_started", "unexpected_start", "unexpected_settings", "no_model", "file_not_sendable"]);

export const dollars = (value) => `$${(Math.round(value * 100) / 100).toFixed(2)}`;
export const onKey = (connection) => connection?.route === "api_key";

const startOfDay = (ms) => {
  const at = new Date(ms);
  return new Date(at.getFullYear(), at.getMonth(), at.getDate()).getTime();
};
const nextDay = (ms) => {
  const at = new Date(ms);
  return new Date(at.getFullYear(), at.getMonth(), at.getDate() + 1).getTime();
};
const startOfMonth = (ms) => {
  const at = new Date(ms);
  return new Date(at.getFullYear(), at.getMonth(), 1).getTime();
};
const nextMonth = (ms) => {
  const at = new Date(ms);
  return new Date(at.getFullYear(), at.getMonth() + 1, 1).getTime();
};

export function createAiKeys({ db, records, vault, envKey = () => undefined, trial = false }) {
  const kept = () => typeof db.version !== "number" || db.version >= 30;
  const rowOf = (connectionId) => (kept() ? (db.get("SELECT * FROM ai_keys WHERE connection_id = ?", connectionId) ?? null) : null);
  const now = () => Date.parse(records.iso());
  // The caps are the AI's, not one connection's: a connection that was removed
  // and described again goes on with them, and with what was spent.
  const lastOf = (adapterId) => (kept() && adapterId ? (db.get("SELECT * FROM ai_keys WHERE adapter = ? ORDER BY updated_at DESC, rowid DESC LIMIT 1", adapterId) ?? null) : null);

  function write(connection, fields) {
    const connectionId = connection.id;
    const at = records.iso();
    const last = lastOf(connection.adapter);
    const row = rowOf(connectionId) ?? { adapter: connection.adapter, key_source: null, cap_day: last?.cap_day ?? FIRST_CAPS.day, cap_month: last?.cap_month ?? FIRST_CAPS.month };
    const next = { ...row, ...fields };
    db.run(
      "INSERT INTO ai_keys (connection_id, adapter, key_source, cap_day, cap_month, updated_at) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT (connection_id) DO UPDATE SET key_source = excluded.key_source, cap_day = excluded.cap_day, cap_month = excluded.cap_month, updated_at = excluded.updated_at",
      connectionId,
      next.adapter,
      next.key_source,
      next.cap_day,
      next.cap_month,
      at,
    );
  }

  // ---- the key -------------------------------------------------------------------------
  const hasKey = (connectionId) => Boolean(rowOf(connectionId)?.key_source) && vault.has(connectionId);
  // Whether the person ever chose a key for this AI on this connection. One
  // that was only described as an API is not on a key.
  const chosen = (connectionId, adapterId) => rowOf(connectionId)?.adapter === adapterId;
  // For the start of the AI's own program, and nothing else: never another's.
  // Nor once the person went back to their plan.
  const usesKey = (connectionId) => db.get("SELECT route FROM connections WHERE id = ? AND removed_at IS NULL", connectionId)?.route === "api_key";
  const secretOf = (connectionId, adapterId) => (!trial && chosen(connectionId, adapterId) && usesKey(connectionId) && hasKey(connectionId) ? vault.read(connectionId) : null);

  function keep(connection, ai, secret, source, words) {
    if (trial) return { ok: false, code: "trial", message: "A try of an upgrade uses no API key." };
    const before = rowOf(connection.id);
    if (before && before.adapter !== connection.adapter) throw new InputError("This connection was used with another AI\u{2019}s key.");
    const done = vault.keep(connection.id, secret);
    if (!done.ok) return { ok: false, code: "no_protection", message: done.message };
    records.tx(() => {
      write(connection, { key_source: source });
      records.event({ type: "ai_key.kept", subjectId: connection.id, summary: `${ai} keeps ${words}, encrypted by Windows for your account, given only to ${PROGRAM[connection.adapter] ?? "its own program"}.` });
    });
    return { ok: true };
  }
  function useComputerKey(connection, ai, adapterId) {
    const name = KEY_NAMES[adapterId];
    const value = envKey(name);
    if (typeof value !== "string" || value.trim() === "") return { ok: false, code: "no_key", message: `There is no ${name} on this computer for your account.` };
    return keep({ ...connection, adapter: adapterId }, ai, new Secret(value.trim()), "computer", `the key ${name} already on this computer`);
  }
  function pasteKey(connection, ai, adapterId, key) {
    if (typeof key !== "string" || key.trim() === "" || key.length > 2_000 || /\s/.test(key.trim())) throw new InputError("Paste the key alone.");
    return keep({ ...connection, adapter: adapterId }, ai, new Secret(key.trim()), "pasted", "a key you pasted");
  }
  function forget(connection, ai) {
    vault.remove(connection.id);
    records.tx(() => {
      write(connection, { key_source: null });
      records.event({ type: "ai_key.forgotten", subjectId: connection.id, summary: `${ai}\u{2019}s API key was forgotten on this computer. It still works at ${PROVIDER[connection.adapter] ?? "its provider"} until you end it there.` });
    });
    return { ok: true };
  }

  // ---- what may be spent, and what was -----------------------------------------------------
  function capsOf(connectionId, adapterId = null) {
    const row = rowOf(connectionId) ?? lastOf(adapterId);
    return { day: row?.cap_day ?? FIRST_CAPS.day, month: row?.cap_month ?? FIRST_CAPS.month };
  }
  function setCaps(connection, ai, { day, month }) {
    const amount = (value, what) => {
      const number = typeof value === "number" ? value : Number.NaN;
      if (!Number.isFinite(number) || number < 0 || number > MOST_CAP) throw new InputError(`${what} is an amount in dollars, from 0 to ${MOST_CAP.toLocaleString("en-US")}.`);
      return Math.round(number * 100) / 100;
    };
    const caps = { day: amount(day, "The most for a day"), month: amount(month, "The most for a month") };
    records.tx(() => {
      write(connection, { cap_day: caps.day, cap_month: caps.month });
      records.event({ type: "ai_key.caps_set", subjectId: connection.id, summary: `${ai} may spend at most ${dollars(caps.day)} a day and ${dollars(caps.month)} a month on its API key.`, data: caps });
    });
    return { ok: true, caps };
  }
  // What the answers that are running now have cost so far, by their request.
  // It counts as spent until what each cost is on record.
  const running = new Map();
  const runs = (id, connectionId, usd) => running.set(id, { connectionId, usd });
  const ran = (id) => running.delete(id);
  // Every connection this AI's key was ever used on.
  const familyOf = (connectionId, adapterId = null) => {
    const adapter = rowOf(connectionId)?.adapter ?? adapterId;
    return [...new Set([connectionId, ...(adapter && kept() ? db.all("SELECT connection_id AS id FROM ai_keys WHERE adapter = ?", adapter).map((row) => row.id) : [])])].filter(Boolean);
  };
  const sumSince = (connectionId, ms) => db.get("SELECT coalesce(sum(value), 0) AS usd FROM usage_observations WHERE connection_id = ? AND kind = 'credits' AND unit = 'USD' AND origin IN ('provider_reported', 'app_measured') AND observed_at >= ?", connectionId, new Date(ms).toISOString()).usd;
  function spentOf(connectionId, adapterId = null) {
    const family = familyOf(connectionId, adapterId);
    const since = (ms) => family.reduce((sum, id) => sum + sumSince(id, ms), 0);
    const open = [...running.values()].filter((one) => family.includes(one.connectionId)).reduce((sum, one) => sum + one.usd, 0);
    return { day: since(startOfDay(now())) + open, month: since(startOfMonth(now())) + open };
  }

  // The caps as the windows a plan has (domain/limits.mjs): how much is left,
  // and when each starts again.
  function windowsOf(connectionId) {
    const at = now();
    const caps = capsOf(connectionId);
    const spent = spentOf(connectionId);
    const left = (cap, used) => (cap <= 0 ? 0 : Math.max(0, Math.min(1, 1 - used / cap)));
    const readAt = records.iso();
    return [
      { id: "spend_day", label: "Your cap for today", left: left(caps.day, spent.day), resetsAt: nextDay(at), readAt, adapter: null },
      { id: "spend_month", label: "Your cap for this month", left: left(caps.month, spent.month), resetsAt: nextMonth(at), readAt, adapter: null },
    ];
  }
  // What an answer that is running may still cost before a cap is reached.
  function roomOf(connectionId) {
    const caps = capsOf(connectionId);
    const spent = spentOf(connectionId);
    return Math.max(0, Math.min(caps.day - spent.day, caps.month - spent.month));
  }
  function capWords(connectionId) {
    const caps = capsOf(connectionId);
    const spent = spentOf(connectionId);
    return spent.month >= caps.month ? `its cap of ${dollars(caps.month)} for this month` : `its cap of ${dollars(caps.day)} for today`;
  }

  // What an answer has cost up to now, about: what its program counted, and
  // what it wrote since. Claude Code counts what a call was given as the call
  // starts; the others count a call only once it has ended.
  function soFar({ adapterId, model, cost = null, inputChars = 0, outputChars = 0, sinceChars = 0 }) {
    const maker = MAKER[adapterId];
    if (!maker) return 0;
    if (!cost) return costOfText(maker, model, { inputChars, outputChars });
    if (cost.certainty === "reported" || sinceChars <= 0) return cost.usd;
    return cost.usd + costOfText(maker, model, { inputChars: adapterId === "claude-code" ? 0 : inputChars, outputChars: sinceChars });
  }

  // What one answer cost, as a line of the usage record, or null where the
  // provider did no work for it. A cost its program reported is kept as that;
  // one worked out from tokens, or for an answer that was cut off from the
  // length of its text, is kept as an estimate.
  // `sinceChars` is what was written after the last cost its program gave, in
  // an answer that did not end whole: a call that was cut off, which the
  // program had not counted yet.
  function costOf({ adapterId, model, cost = null, acknowledged = true, errorCode = null, inputChars = 0, outputChars = 0, sinceChars = 0 }) {
    const maker = MAKER[adapterId];
    if (!maker) return null;
    const about = `Worked out from the tokens, at ${PROVIDER[adapterId]}\u{2019}s listed prices of ${PRICES_READ}`;
    // A cost that was seen is kept, however the answer ended.
    if (cost && Number.isFinite(cost.usd)) {
      if (cost.certainty === "reported") return cost.usd > 0 ? { origin: "provider_reported", certainty: "reported", value: cost.usd, sourceLabel: `Reported by ${PROGRAM[adapterId]}` } : null;
      const usd = soFar({ adapterId, model, cost, inputChars, sinceChars });
      return usd > 0 ? { origin: "app_measured", certainty: "estimated", value: usd, sourceLabel: about } : null;
    }
    if (!acknowledged || UNBILLED.includes(errorCode)) return null;
    return { origin: "app_measured", certainty: "estimated", value: costOfText(maker, model, { inputChars, outputChars }), sourceLabel: `Worked out from the length of the text, at ${PROVIDER[adapterId]}\u{2019}s listed prices of ${PRICES_READ}` };
  }

  // What the adapter of an AI on its key is given (payment/access.ts): one for
  // a connection, so that its program is one too.
  const given = new Map();
  function accessOf(connectionId, adapterId) {
    const id = `${adapterId} ${connectionId}`;
    if (!given.has(id)) given.set(id, Object.freeze({ id: connectionId, key: () => secretOf(connectionId, adapterId), room: () => roomOf(connectionId) }));
    return given.get(id);
  }

  // For the page: words and amounts, never the key.
  function view(connectionId, adapterId) {
    const row = connectionId ? rowOf(connectionId) : null;
    return {
      kept: connectionId ? hasKey(connectionId) : false,
      source: row?.key_source ?? null,
      computerName: KEY_NAMES[adapterId] ?? null,
      provider: PROVIDER[adapterId] ?? null,
      program: PROGRAM[adapterId] ?? null,
      protectable: vault.usable(),
      caps: capsOf(connectionId, adapterId),
      spent: spentOf(connectionId, adapterId),
      // Only Claude Code says what an answer cost.
      about: adapterId !== "claude-code",
    };
  }

  return { hasKey, chosen, secretOf, soFar, runs, ran, useComputerKey, pasteKey, forget, capsOf, setCaps, spentOf, windowsOf, roomOf, capWords, costOf, accessOf, view };
}
