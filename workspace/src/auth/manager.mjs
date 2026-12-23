// Signing in and out of a connection: the one place that does it.
//
// It lives in the main process. The page names a connection and nothing
// else; it is never given a token, a code, a state, a verifier, or the
// address the browser was sent to. What it is told is where a sign-in
// stands, in words.
//
// Three things are kept apart, here and in everything shown:
//
//   signed in        the provider confirmed who the account is: an ID token
//                    whose signature, issuer, audience, expiry and nonce hold
//   allowed to use   the scope that permits use was granted. Signed in
//                    without it is signed in, and nothing may be sent
//   verified         a complete request finished on the connection. That is
//                    the request host's to say (requests/book.mjs), not this
//                    file's: a sign-in verifies nothing
//
// What it holds to:
//
//   - A sign-in starts on a person's action and on nothing else. Nothing here
//     runs on a timer, and nothing signs in, renews or reaches a provider
//     while the person is doing something else.
//   - One attempt at a time, bounded in time, with values of its own that
//     are used once. An answer that is not that attempt's is not used.
//   - Recorded first. That a sign-in was started is in the ledger before the
//     browser is opened; that it succeeded is on record before anything is
//     allowed to use it. A success that cannot be recorded is not kept.
//   - A new sign-in replaces what was there only after it has been checked
//     whole. A failed attempt leaves what was there as it was.
//   - Credentials live in the vault and in no other place: not the workspace
//     file, not the ledger, not a log line, not anything the page is sent.
//     This version's vault is the program's memory (vault.mjs).
//
// What reaches a provider is done by the adapter's own functions (exchange,
// refresh, jwks, revoke), which this file calls and bounds. This build has no
// adapter for a provider, so nothing here reaches anything.
//
// No Electron in this file: the tests run it with plain Node.

import { InputError } from "../domain/validate.mjs";
import { verifyIdToken } from "./idtoken.mjs";
import { listenForCallback } from "./loopback.mjs";
import { authorizationUrl, codeExchange, grants, newAttempt, readCallback, readContract, readTokenResponse, refreshExchange, revocation, safeCode, tokenErrorKind } from "./oauth.mjs";
import { secret } from "./secret.mjs";
import { createMemoryVault } from "./vault.mjs";

const systemTimers = {
  setTimeout(work, ms) {
    const timer = setTimeout(work, ms);
    timer.unref?.();
    return timer;
  },
  clearTimeout: (timer) => clearTimeout(timer),
};

export const AUTH_LIMITS = Object.freeze({
  // How long a sign-in may wait for the person to finish in the browser.
  attemptMs: 5 * 60_000,
  // How long the provider may take to answer one call.
  callMs: 30_000,
  // How long signing out waits for the provider to confirm.
  revokeMs: 10_000,
  // An access token this close to its end is renewed before it is used.
  renewAheadMs: 60_000,
});

const refuse = (code, message, more = {}) => ({ ok: false, code, message, ...more });

// Why a sign-in was not completed, in words. None of them repeats anything
// the provider or the browser sent.
const NOT_COMPLETED = {
  cancelled: "It was cancelled here before it was finished.",
  app_closing: "The app was closed before it was finished.",
  timed_out: "It was not finished in the browser within this app\u{2019}s time limit.",
  not_the_answer: "What came back to this computer was not the answer to this sign-in, too many times.",
  browser_failed: "The system browser could not be opened.",
  denied: "Consent was declined at the provider.",
  provider_error: "The provider answered with an error instead of a sign-in.",
  no_code: "The provider\u{2019}s answer carried nothing to exchange.",
  malformed: "The provider\u{2019}s answer could not be read.",
  registration_incomplete: "The provider did not issue a client for this app, so the registration did not finish.",
  client_mismatch: "The provider answered for another client than the one this sign-in was started with.",
  exchange_failed: "The provider did not answer when the sign-in was handed in. Whether it issued anything is not known; nothing was kept.",
  exchange_refused: "The provider refused the sign-in when it was handed in.",
  bad_token_response: "What the provider issued could not be read.",
  no_keys: "The provider\u{2019}s signing keys could not be read, so who signed in could not be checked.",
  identity_not_verified: "Who signed in could not be confirmed: the provider\u{2019}s proof of identity did not hold.",
  different_account: "A different account signed in than the one this connection is registered with. Describe another connection for another account.",
  not_recorded: "It could not be written to the workspace file, so it was not kept.",
};

export const notCompletedText = (reason) => NOT_COMPLETED[reason] ?? "It did not finish.";

export function createAuthManager({ adapters = [], hooks, vault = createMemoryVault(), now = () => Date.now(), timers = systemTimers, openBrowser = null, listen = listenForCallback, limits: given = {}, log = () => {} }) {
  const limits = Object.freeze({ ...AUTH_LIMITS, ...given });
  // How each adapter of this build signs in, read once. One that describes
  // itself badly is a defect of the build, and stops it here.
  const contracts = new Map();
  for (const adapter of adapters) {
    if (adapter.auth !== undefined && adapter.auth !== null) contracts.set(adapter.id, readContract(adapter.auth, { simulated: adapter.simulated === true }));
  }
  // The one attempt that may be waiting.
  let attempt = null;
  // The last thing that happened to a connection's sign-in, for the page.
  const outcomes = new Map();
  // Renewals of one connection follow one another.
  const renewing = new Map();

  const iso = (ms) => new Date(ms).toISOString();
  const note = (connectionId, code, message) => outcomes.set(connectionId, { code, message, at: iso(now()) });

  // Resolves to the work's value, or to `late` once the time is up.
  function within(work, ms, late = { late: true }) {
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

  // What a provider's endpoint answered: a status and a body, or nothing usable.
  const answer = (called) => {
    const value = called.ok === true ? called.value : null;
    if (value === null || typeof value !== "object" || !Number.isInteger(value.status)) return null;
    return { status: value.status, body: value.body !== null && typeof value.body === "object" ? value.body : {} };
  };

  function target(id) {
    const connection = hooks.connectionOf(id);
    const adapter = hooks.adapterFor(connection);
    const contract = adapter ? (contracts.get(adapter.id) ?? null) : null;
    return { connection, adapter, contract };
  }

  const record = (connectionId, adapter, change) => hooks.recordAuth(connectionId, adapter, change);
  const recordQuietly = (connectionId, adapter, change) => {
    try {
      record(connectionId, adapter, change);
      return true;
    } catch (error) {
      log(`a change of sign-in could not be recorded: ${error?.message ?? error}`);
      return false;
    }
  };

  const held = (connectionId) => {
    const kept = vault.get(connectionId);
    return kept && kept.accessToken ? kept : null;
  };

  // ---- where a connection's sign-in stands -----------------------------------------
  // For a connection whose adapter signs in. Null for any other.
  function stateFor(connection) {
    const adapter = hooks.adapterFor(connection);
    const contract = adapter ? contracts.get(adapter.id) : null;
    if (!contract) return null;
    const base = { required: true, simulated: adapter.simulated === true, label: contract.label, state: "signed_out", planUsage: null, account: null, expiresAt: null, renewable: false, usable: false, outcome: outcomes.get(connection.id) ?? null };
    if (attempt?.connectionId === connection.id) return { ...base, state: "waiting", checking: attempt.phase === "exchanging" };
    const kept = held(connection.id);
    if (!kept) return base;
    const expired = kept.expiresAt <= now();
    const renewable = kept.refreshToken !== null && typeof adapter.auth.refresh === "function";
    return {
      ...base,
      state: expired ? "expired" : "signed_in",
      planUsage: kept.usage ? "authorized" : "not_authorized",
      account: kept.account,
      expiresAt: iso(kept.expiresAt),
      renewable,
      // Something can be sent: allowed to use, and in date or renewable when
      // it is next used. Whether it is in date at that moment is asked again
      // then, by fresh().
      usable: kept.usage && (!expired || renewable),
    };
  }

  // Signed in, allowed to use, and in date at this moment.
  function fresh(connectionId) {
    const kept = held(connectionId);
    return kept !== null && kept.usage === true && kept.expiresAt > now();
  }

  // The access token of a connection, for the adapter that is about to use
  // it. Null unless fresh(). Never given to anything but an adapter's call.
  const credentials = (connectionId) => (fresh(connectionId) ? held(connectionId).accessToken : null);

  // ---- signing in --------------------------------------------------------------------
  // Resolves when the attempt is over, however it ended.
  async function begin({ id }) {
    const { connection, adapter, contract } = target(id);
    if (!adapter) return refuse("no_adapter", "This version of the app has no adapter that can reach it. Nothing was started.");
    if (!contract) return refuse("no_sign_in", "This connection has nothing to sign in to. Nothing was started.");
    if (attempt) return refuse("busy", "A sign-in is already waiting to be finished in your browser. Finish it, or cancel it, first.");
    if (typeof openBrowser !== "function") return refuse("no_browser", "This app was started without a way to open the system browser. Nothing was started.");
    // What an earlier sign-in left belongs to the adapter and the issuer it
    // was made with. For any other it is not there.
    const left = vault.get(connection.id);
    const kept = left && left.adapterId === adapter.id && left.issuer === contract.issuer ? left : null;
    if (left && !kept) vault.remove(connection.id);
    if (held(connection.id) && fresh(connection.id)) return refuse("already_signed_in", "This connection is signed in already.");

    const mine = { connectionId: connection.id, phase: "starting", answer: null, cancel: null, end: null };
    attempt = mine;
    let listener = null;
    // How an attempt ends without a sign-in. It is put on record at the
    // moment it ends, and once: whoever comes to it afterwards is told the same.
    let ended = null;
    const over = (reason, more = {}) => {
      if (ended === null) {
        listener?.close();
        if (attempt === mine) attempt = null;
        const message = `The sign-in was not completed. ${notCompletedText(reason)}`;
        note(connection.id, reason, message);
        recordQuietly(connection.id, adapter, { kind: "not_completed", reason, ...more });
        ended = refuse(reason, message, more);
      }
      return ended;
    };
    mine.end = over;

    try {
      try {
        listener = await listen({ port: contract.redirect.port, path: contract.redirect.path, judge: (url) => judge(url) });
      } catch (error) {
        log(`the callback listener could not be started: ${error?.message ?? error}`);
        attempt = null;
        return refuse("no_listener", "This computer would not let the app listen for the end of the sign-in. Nothing was started.");
      }
      // Ended while the listener was being started (the app is closing):
      // nothing more is done, and the browser is not opened.
      if (ended !== null) {
        listener.close();
        return ended;
      }
      const signedIn = kept?.accessToken ? kept : null;
      const values = newAttempt({
        contract,
        redirectUri: listener.redirectUri,
        registered: kept ? { clientId: kept.clientId, subject: kept.subject } : null,
        // A hint of who is expected, kept from the last sign-in. Not after signing out.
        idTokenHint: signedIn?.idToken ? signedIn.idToken.reveal() : null,
        loginHint: signedIn?.account ?? null,
        // Signed in without leave to use: the person is asking for it again.
        askAgain: signedIn !== null && signedIn.usage !== true,
      });
      // The first answer that is this attempt's is the answer. Anything else is refused.
      function judge(url) {
        if (mine.answer !== null) return false;
        const read = readCallback(contract, values, url);
        if (!read.mine) return false;
        mine.answer = read;
        return true;
      }

      // On record before the browser is opened.
      try {
        record(connection.id, adapter, { kind: "started" });
      } catch (error) {
        log(`the start of a sign-in could not be recorded: ${error?.message ?? error}`);
        listener.close();
        attempt = null;
        return refuse("not_recorded", "The sign-in could not be written to the workspace file, so it was not started.");
      }
      mine.phase = "waiting";
      const cancelled = new Promise((stop) => {
        mine.cancel = (reason) => stop({ cancelled: reason });
      });
      const opened = await within(() => openBrowser(authorizationUrl(contract, values)), limits.callMs);
      if (opened.ok !== true) return over("browser_failed");

      let clock = null;
      const tooLong = new Promise((stop) => {
        clock = timers.setTimeout(() => stop({ timedOut: true }), limits.attemptMs);
      });
      const waited = await Promise.race([listener.done, cancelled, tooLong]);
      timers.clearTimeout(clock);
      if (waited.cancelled) return over(waited.cancelled);
      if (waited.timedOut) return over("timed_out");
      if (waited.gaveUp || mine.answer === null) return over("not_the_answer");
      const back = mine.answer;
      if (!back.ok) return over(back.reason, back.code ? { providerCode: back.code } : {});

      // The code is handed in. From here the attempt cannot be cancelled: it
      // is with the provider, and what comes back is checked whole.
      mine.phase = "exchanging";
      const exchanged = answer(await within(() => adapter.auth.exchange(codeExchange(contract, values, back)), limits.callMs));
      if (!exchanged) return over("exchange_failed");
      if (exchanged.status !== 200) return over("exchange_refused", { providerCode: safeCode(exchanged.body.error) });
      const tokens = readTokenResponse(exchanged.body, { now: now() });
      if (!tokens.ok) return over("bad_token_response", { detail: tokens.reason });

      const keys = await within(() => adapter.auth.jwks(), limits.callMs);
      if (keys.ok !== true) return over("no_keys");
      const identity = verifyIdToken({ token: tokens.idToken, jwks: keys.value, issuer: contract.issuer, audience: back.clientId, nonce: values.nonce, now: now() });
      if (!identity.ok) return over("identity_not_verified", { detail: identity.reason });
      // A connection is one registration for one account.
      if (values.subject !== null && identity.subject !== values.subject) return over("different_account");

      const granted = grants(contract, tokens.scopes);
      const entry = {
        connectionId: connection.id,
        adapterId: adapter.id,
        issuer: identity.issuer,
        subject: identity.subject,
        clientId: back.clientId,
        account: identity.email,
        scopes: tokens.scopes ?? [],
        usage: granted.usage,
        accessToken: secret(tokens.accessToken),
        refreshToken: tokens.refreshToken ? secret(tokens.refreshToken) : null,
        idToken: secret(tokens.idToken),
        expiresAt: tokens.expiresAt,
        obtainedAt: now(),
      };
      const before = kept;
      vault.put(connection.id, entry);
      try {
        record(connection.id, adapter, { kind: "signed_in", usage: granted.usage, scopes: entry.scopes });
      } catch (error) {
        log(`a sign-in could not be recorded: ${error?.message ?? error}`);
        // Not on record, so not kept: what was there before is put back.
        if (before) vault.put(connection.id, before);
        else vault.remove(connection.id);
        return over("not_recorded");
      }
      listener.close();
      attempt = null;
      const message = granted.usage ? "Signed in, and allowed to use the plan from this app. No request has been made yet." : "Signed in. Use of the plan from this app was not allowed, so nothing can be sent on this connection.";
      note(connection.id, granted.usage ? "signed_in" : "signed_in_without_use", message);
      return { ok: true, state: "signed_in", planUsage: granted.usage ? "authorized" : "not_authorized", message };
    } catch (error) {
      log(`a sign-in broke off inside the app: ${error?.stack ?? error}`);
      listener?.close();
      if (attempt === mine) attempt = null;
      if (error instanceof InputError) throw error;
      const message = "The sign-in broke off inside the app. Nothing was kept.";
      note(connection.id, "failed", message);
      recordQuietly(connection.id, adapter, { kind: "not_completed", reason: "failed" });
      return refuse("failed", message);
    }
  }

  // Stops waiting for the person. Once the provider's answer has arrived and
  // is being checked, there is nothing left to cancel.
  function cancel({ id }) {
    const { connection } = target(id);
    if (!attempt || attempt.connectionId !== connection.id) return refuse("nothing_waiting", "No sign-in is waiting for this connection.");
    if (attempt.phase !== "waiting" || !attempt.cancel) return refuse("too_late", "The provider\u{2019}s answer has arrived and is being checked. There is nothing left to cancel.");
    attempt.cancel("cancelled");
    return { ok: true, cancelled: true };
  }

  // ---- renewing ------------------------------------------------------------------------
  // Makes sure a connection's access token is in date, renewing it if it is
  // about to run out. Called when the person does something that will use it,
  // and never otherwise.
  function prepare(connectionId) {
    const next = (renewing.get(connectionId) ?? Promise.resolve()).then(
      () => renew(connectionId),
      () => renew(connectionId),
    );
    renewing.set(connectionId, next);
    return next.finally(() => {
      if (renewing.get(connectionId) === next) renewing.delete(connectionId);
    });
  }

  async function renew(connectionId) {
    const { connection, adapter, contract } = target(connectionId);
    if (!contract) return { ok: true, renewed: false };
    const kept = held(connection.id);
    if (!kept) return refuse("not_signed_in", "This connection is not signed in.");
    if (!kept.usage) return refuse("not_allowed", "This connection is signed in, and use of the plan from this app was not allowed.");
    if (kept.expiresAt - now() > limits.renewAheadMs) return { ok: true, renewed: false };
    const stillGood = () => kept.expiresAt > now();
    if (kept.refreshToken === null || typeof adapter.auth.refresh !== "function") {
      if (stillGood()) return { ok: true, renewed: false };
      return refuse("expired", "The sign-in has run out and cannot be renewed. Sign in again.");
    }
    const answered = answer(await within(() => adapter.auth.refresh(refreshExchange(contract, { clientId: kept.clientId, refreshToken: kept.refreshToken.reveal() })), limits.callMs));
    const tokens = answered?.status === 200 ? readTokenResponse(answered.body, { now: now(), refreshing: true }) : null;
    if (tokens?.ok) {
      const scopes = tokens.scopes ?? kept.scopes;
      const usage = grants(contract, scopes).usage;
      // The new access token, its expiry, what is granted and the refresh
      // token that replaces the old one are put in place together.
      vault.put(connection.id, { ...kept, scopes, usage, accessToken: secret(tokens.accessToken), refreshToken: tokens.refreshToken ? secret(tokens.refreshToken) : kept.refreshToken, expiresAt: tokens.expiresAt, renewedAt: now() });
      recordQuietly(connection.id, adapter, { kind: "renewed", usage });
      if (!usage) return refuse("not_allowed", "The sign-in was renewed, and use of the plan from this app is no longer allowed.");
      return { ok: true, renewed: true };
    }
    const kind = answered && answered.status !== 200 ? tokenErrorKind(answered.body.error) : "temporary";
    if (kind === "unusable") {
      // It will never work again. The tokens are cleared; who the connection
      // is registered for is kept, for signing in again.
      vault.put(connection.id, { connectionId: connection.id, adapterId: kept.adapterId, issuer: kept.issuer, subject: kept.subject, clientId: kept.clientId, account: null, scopes: [], usage: false, accessToken: null, refreshToken: null, idToken: null, expiresAt: 0 });
      const message = "The sign-in has ended at the provider and cannot be renewed. Sign in again.";
      note(connection.id, "ended", message);
      recordQuietly(connection.id, adapter, { kind: "ended", providerCode: safeCode(answered.body.error) });
      return refuse("ended", message);
    }
    // Anything else may pass. The credentials are kept.
    if (stillGood()) return { ok: true, renewed: false };
    return refuse(kind === "client" ? "client_refused" : "renewal_unavailable", kind === "client" ? "The provider refused this app\u{2019}s registration when the sign-in was to be renewed. The credentials were kept." : "The sign-in has run out and could not be renewed just now. The credentials were kept; try again.");
  }

  // ---- signing out -----------------------------------------------------------------------
  async function signOut({ id }) {
    const { connection, adapter, contract } = target(id);
    if (!contract) return refuse("no_sign_in", "This connection has nothing to sign out of.");
    if (attempt?.connectionId === connection.id) return refuse("busy", "A sign-in is waiting for this connection. Cancel it first.");
    const kept = held(connection.id);
    if (!kept) return refuse("not_signed_in", "This connection is not signed in.");
    if (hooks.busy(connection.id)) return refuse("in_use", "A request is running on this connection. Stop it, or wait for it to end, before signing out.");

    // The credentials leave this app first: whatever the provider then says,
    // nothing here can use them again.
    vault.put(connection.id, { connectionId: connection.id, adapterId: kept.adapterId, issuer: kept.issuer, subject: kept.subject, clientId: kept.clientId, account: null, scopes: [], usage: false, accessToken: null, refreshToken: null, idToken: null, expiresAt: 0 });
    // Null where there was no session to end at the provider.
    let revoked = null;
    const request = kept.refreshToken ? revocation(contract, { clientId: kept.clientId, refreshToken: kept.refreshToken.reveal() }) : null;
    if (request && typeof adapter.auth.revoke === "function") {
      const answered = answer(await within(() => adapter.auth.revoke(request), limits.revokeMs));
      revoked = answered?.status === 200;
    }
    const message =
      revoked === true
        ? "Signed out. The credentials were cleared from this app, and the provider confirmed that the session was ended."
        : revoked === false
          ? "Signed out here: the credentials were cleared from this app. The provider did not confirm that the session was ended. To be sure, disconnect this app in the provider\u{2019}s own settings."
          : "Signed out. The credentials were cleared from this app.";
    note(connection.id, "signed_out", message);
    const recorded = recordQuietly(connection.id, adapter, { kind: "signed_out", revoked });
    return { ok: true, state: "signed_out", revoked, recorded, message };
  }

  // ---- the app starting and closing ----------------------------------------------------------
  // At the start: a connection that is on record as signed in, with no
  // credentials in the vault, is not signed in. Its record is made to say so.
  function reconcile() {
    const lapsed = [];
    for (const connection of hooks.connections()) {
      const adapter = hooks.adapterFor(connection);
      if (!adapter || !contracts.has(adapter.id) || held(connection.id)) continue;
      if (!connection.authenticated_at && !connection.reachable_at && !connection.verified_at) continue;
      if (recordQuietly(connection.id, adapter, { kind: "lapsed", vault: vault.kind })) lapsed.push(connection.id);
    }
    return lapsed;
  }

  // The app is closing. An attempt that has not been handed in is over, and
  // is on record as over before this returns: nothing is left for later.
  function shutdown() {
    const open = attempt;
    if (!open || open.phase === "exchanging" || !open.end) return;
    open.end("app_closing");
    open.cancel?.("app_closing");
  }

  // Lets go of everything about a connection's sign-in that is not in use:
  // what a sign-in before left, and what was last said of it. For a
  // connection that is described as something else, or removed.
  function forget(connectionId) {
    if (involved(connectionId)) return false;
    vault.remove(connectionId);
    outcomes.delete(connectionId);
    return true;
  }

  // A text with every credential this app holds taken out of it. What an
  // adapter says in an error is written down and shown; if it repeats a
  // token, the token is not.
  function scrub(text) {
    let clean = String(text ?? "");
    for (const id of vault.ids()) {
      const kept = vault.get(id);
      for (const field of ["accessToken", "refreshToken", "idToken"]) {
        const value = kept?.[field]?.reveal?.();
        if (value) clean = clean.split(value).join("[secret]");
      }
    }
    return clean;
  }

  // Whether anything of a connection's sign-in is held or waiting: what must
  // be signed out before the connection is described again or removed.
  const involved = (connectionId) => attempt?.connectionId === connectionId || held(connectionId) !== null;

  return { limits, vault: { kind: vault.kind, persistent: vault.persistent }, requires: (adapter) => contracts.has(adapter?.id), stateFor, fresh, credentials, begin, cancel, prepare, signOut, reconcile, shutdown, involved, forget, scrub, waiting: () => attempt !== null };
}
