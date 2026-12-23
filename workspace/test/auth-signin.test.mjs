// Signing in to a connection, from the person's action to the first request,
// and every way it does not get there.
//
// The provider is the simulated one (dev/simulated-oauth.mjs) and the adapter
// the scripted one of the tests: nothing here is OpenAI, nothing is opened in
// a real browser and nothing leaves this computer. What these tests hold is
// the app's own side: that signed in, allowed to use and verified are three
// things, that nothing is believed that was not checked, that nothing starts
// without the person, and that no credential is anywhere it must not be.

import assert from "node:assert/strict";
import { createHash, generateKeyPairSync } from "node:crypto";
import test from "node:test";
import { ADAPTERS } from "../src/domain/capabilities.mjs";
import { ACTION_NAMES, perform } from "../src/shell/actions.mjs";
import { withWorkspace } from "./support/helpers.mjs";
import { scriptedAdapter, ticks } from "./support/scripted-adapter.mjs";
import { START, signInWorkspace } from "./support/sign-in.mjs";

const HOUR = 3_600_000;

test("signed in, allowed to use and verified are three steps: each is reached by its own evidence and named as itself", () =>
  withWorkspace("auth-ladder", async (workspace) => {
    const t = await signInWorkspace(workspace);

    // Described, and nothing more.
    assert.deepEqual([t.connection().status.label, t.connection().status.ready, t.connection().status.live, t.connection().checkable], ["Not signed in", false, false, true]);
    assert.deepEqual([t.connection().signIn.state, t.connection().signIn.useAllowed, t.connection().signIn.account, t.connection().signIn.kept], ["signed_out", null, null, false]);
    assert.equal(t.service.view().current.send.available, false);
    // A check does not sign in: its adapter is not even called.
    const early = await t.act("checkConnection", { id: t.connectionId });
    assert.deepEqual([early.ok, early.code, t.scripted.calls.check, t.browser.opened.length], [false, "not_signed_in", 0, 0]);

    // The person starts it. It is on record before the browser is opened.
    const pending = t.act("signIn", { id: t.connectionId });
    await ticks();
    assert.deepEqual([t.browser.opened.length, t.browser.startedOnRecord], [1, [1]]);
    assert.deepEqual([t.connection().status.label, t.connection().signIn.state, t.row().authenticated_at], ["Waiting for sign-in", "waiting", null]);
    const asked = Object.fromEntries(new URL(t.browser.opened[0]).searchParams);
    assert.deepEqual([asked.client_id, asked.response_type, asked.code_challenge_method, asked.redirect_uri, asked.agent_name_hint], ["dynamic_agent_client", "code", "S256", t.callback.state.redirectUri, "Conclavier"]);

    const done = await t.finish(pending);
    assert.deepEqual([done.ok, done.result.state, done.result.planUsage], [true, "signed_in", "authorized"]);
    assert.equal(t.callback.state.closed, true, "nothing listens once it is over");
    // The provider was handed the verifier whose SHA-256 the browser carried, and one code, once.
    assert.equal(createHash("sha256").update(t.provider.seen.exchange[0].code_verifier, "ascii").digest("base64url"), asked.code_challenge);
    assert.deepEqual([t.provider.seen.exchange.length, t.provider.seen.exchange[0].redirect_uri, t.provider.seen.exchange[0].client_id.startsWith("oaiapp_sim_"), t.provider.seen.jwks], [1, asked.redirect_uri, true, 1]);

    // 1. Signed in, and allowed to use. Not reached, not verified, and nothing can be sent yet.
    assert.deepEqual([t.connection().status.level, t.connection().status.label, t.connection().status.ready, t.connection().status.live], ["authenticated", "Signed in \u{b7} use allowed \u{b7} not checked", false, false]);
    assert.deepEqual([t.connection().signIn.state, t.connection().signIn.useAllowed, t.connection().signIn.account, t.connection().signIn.renewable], ["signed_in", true, "person@example.invalid", true]);
    assert.deepEqual([t.row().adapter, t.row().authenticated_at !== null, t.row().reachable_at, t.row().verified_at], ["scripted", true, null, null]);
    assert.deepEqual([t.service.view().liveCount, t.service.view().current.send.available], [0, false]);

    // 2. Reached: the adapter is checked with the connection's access token, and lists its models.
    let given = null;
    t.scripted.options.check = (connection, context) => {
      given = context.credentials();
      return { discovered: true, authenticated: false, reachable: true };
    };
    const checked = await t.act("checkConnection", { id: t.connectionId });
    assert.equal(checked.ok, true, checked.message);
    assert.equal(given.reveal(), t.provider.issued.accessTokens[0], "the adapter was handed the token the provider issued");
    assert.deepEqual([t.connection().status.level, t.connection().status.ready, t.connection().status.live], ["reachable", true, false]);
    assert.equal(t.row().authenticated_at !== null, true, "signed in is what the app checked, not what the adapter said of itself");
    assert.equal(t.service.view().current.send.available, true);

    // 3. Verified: only a complete request does that.
    const sent = await t.act("sendMessage", { conversationId: t.conversationId, body: "Hello" });
    assert.equal(sent.ok, true, sent.message);
    await ticks();
    const call = t.scripted.calls.sent.at(-1);
    assert.equal(call.signal instanceof AbortSignal, true);
    assert.equal(JSON.stringify(call.request).includes(t.provider.issued.accessTokens[0]), false, "the request itself carries no token");
    assert.equal(t.connection().status.live, false, "handed over is not verified");
    t.scripted.content("Hi.");
    t.scripted.complete();
    await t.host.idle();
    assert.deepEqual([t.connection().status.level, t.connection().status.live, t.service.view().liveCount], ["verified", true, 1]);

    assert.deepEqual(t.ledger().map((line) => line.type), ["sign_in_started", "signed_in"]);
    assert.match(t.ledger()[1].summary, /was signed in: the provider confirmed the account, and use of its plan from this app was allowed\. No request has been made on it yet\.$/);
    assert.deepEqual(t.ledger()[1].data, { adapter: "scripted", simulated: false, useAllowed: true, scopes: ["chatgpt.tokens.use.direct", "email", "offline_access", "openid", "profile", "resource.invoke"] });
    t.assertNothingLeaked();
  }));

test("declined consent, and consent without leave to use: neither can send, and asking again is the person's to do", () =>
  withWorkspace("auth-consent", async (workspace) => {
    const t = await signInWorkspace(workspace);

    const declined = await t.signIn({ decision: "deny" });
    assert.deepEqual([declined.ok, declined.code], [false, "denied"]);
    assert.match(declined.message, /The sign-in was not completed\. Consent was declined at the provider\./);
    assert.equal(t.provider.seen.exchange.length, 0, "nothing is exchanged after a refusal");
    assert.deepEqual([t.connection().status.label, t.connection().signIn.state, t.connection().signIn.note], ["Not signed in", "signed_out", declined.message]);
    assert.deepEqual(Object.values(t.row()), [null, null, null, null, null, null]);
    assert.deepEqual(t.ledger().map((line) => [line.type, line.data.reason ?? null]), [["sign_in_started", null], ["sign_in_not_completed", "denied"]]);

    // Signed in, and use not allowed: signed in is kept, and nothing can be sent.
    const partial = await t.signIn({ decision: "approve_without_use" });
    assert.deepEqual([partial.ok, partial.result.planUsage], [true, "not_authorized"]);
    assert.deepEqual([t.connection().status.level, t.connection().status.label, t.connection().status.ready, t.connection().signIn.useAllowed], ["authenticated", "Signed in \u{b7} use not allowed", false, false]);
    assert.equal(t.row().authenticated_at !== null, true);
    const check = await t.act("checkConnection", { id: t.connectionId });
    assert.deepEqual([check.ok, check.code, t.scripted.calls.check], [false, "not_allowed", 0]);
    assert.equal(t.service.view().current.send.available, false);
    assert.equal(t.host.send({ conversationId: t.conversationId, body: "No" }).code, "not_available");
    assert.equal(t.host.ready && (await t.host.ready({ conversationId: t.conversationId })), null, "there is nothing to renew for something that cannot be sent");
    assert.match(t.ledger().at(-1).summary, /use of its plan from this app was not allowed, so nothing can be sent on it/);

    // The person asks for it again: the issued client, the full set of scopes, and consent asked for anew.
    const pending = t.act("signIn", { id: t.connectionId });
    await ticks();
    const asked = Object.fromEntries(new URL(t.browser.opened.at(-1)).searchParams);
    assert.deepEqual([asked.client_id, asked.agent_name_hint, asked.prompt, asked.scope.includes("chatgpt.tokens.use.direct"), asked.id_token_hint === t.provider.issued.idTokens[0], asked.login_hint], [t.provider.seen.exchange[0].client_id, undefined, "consent", true, true, "person@example.invalid"]);
    const allowed = await t.finish(pending);
    assert.deepEqual([allowed.ok, allowed.result.planUsage, t.connection().signIn.useAllowed], [true, "authorized", true]);
    // Signed in already: a further sign-in is refused without opening anything.
    const again = await t.act("signIn", { id: t.connectionId });
    assert.deepEqual([again.code, t.browser.opened.length], ["already_signed_in", 3]);
    t.assertNothingLeaked();
  }));

test("an answer is used only if it is this attempt's: state, nonce, PKCE, client and signature each stop a sign-in that does not hold", () =>
  withWorkspace("auth-checks", async (workspace) => {
    const t = await signInWorkspace(workspace);
    const nothingKept = (label) => {
      assert.deepEqual([t.connection().signIn.state, t.connection().status.ready, t.row().authenticated_at, t.service.auth.credentials(t.connectionId)], ["signed_out", false, null, null], label);
    };

    // State: an answer with another state, with none, or with two, is not taken, and the attempt goes on waiting.
    const waiting = t.act("signIn", { id: t.connectionId });
    await ticks();
    const real = t.provider.authorize(t.browser.opened.at(-1));
    const swap = (address, change) => {
      const url = new URL(address);
      change(url.searchParams);
      return url.href;
    };
    assert.equal(t.callback.deliver(swap(real, (params) => params.set("state", "forged-state"))), false);
    assert.equal(t.callback.deliver(swap(real, (params) => params.delete("state"))), false);
    assert.equal(t.callback.deliver(swap(real, (params) => params.append("state", params.get("state")))), false);
    assert.equal(t.callback.deliver(swap(real, (params) => (params.delete("code"), params.set("error", "access_denied"), params.set("state", "forged-state")))), false, "a forged refusal does not end somebody's sign-in");
    assert.deepEqual([t.connection().signIn.state, t.provider.seen.exchange.length], ["waiting", 0]);
    // A first registration whose answer names no issued client did not finish.
    assert.equal(t.callback.deliver(swap(real, (params) => params.delete("client_id"))), true);
    assert.equal((await waiting).code, "registration_incomplete");
    assert.equal(t.provider.seen.exchange.length, 0);
    nothingKept("registration incomplete");
    // The answer of an attempt that is over is not the answer of the next one.
    const next = t.act("signIn", { id: t.connectionId });
    await ticks();
    assert.equal(t.callback.deliver(real), false, "a replayed answer carries the old state");
    assert.equal((await t.finish(next, { decision: "deny" })).code, "denied");

    // Nonce, audience, issuer, expiry, signature: the ID token must hold in each.
    const other = generateKeyPairSync("rsa", { modulusLength: 2048 });
    for (const [fault, detail] of [
      [{ claims: { nonce: "another-attempts-nonce" } }, "wrong_nonce"],
      [{ claims: { aud: ["oaiapp_someone_else"] } }, "wrong_audience"],
      [{ claims: { iss: "https://auth.elsewhere.invalid" } }, "wrong_issuer"],
      [{ claims: { exp: Math.floor(START / 1_000) - 3_600 } }, "expired"],
      [{ signWith: other.privateKey }, "bad_signature"],
    ]) {
      Object.assign(t.provider.faults, fault);
      const refused = await t.signIn();
      assert.deepEqual([refused.ok, refused.code, refused.result.detail], [false, "identity_not_verified", detail]);
      nothingKept(detail);
    }
    // What the provider issued could not be read, or it refused, or it did not answer.
    t.provider.faults.response = { token_type: "mac" };
    assert.equal((await t.signIn()).code, "bad_token_response");
    t.provider.faults.response = { access_token: undefined };
    assert.equal((await t.signIn()).code, "bad_token_response");
    t.provider.faults.exchange = { status: 400, body: { error: "invalid_grant", error_description: "<b>do not repeat this</b>" } };
    const refused = await t.signIn();
    assert.deepEqual([refused.code, refused.result.providerCode], ["exchange_refused", "invalid_grant"]);
    assert.equal(JSON.stringify(refused).includes("do not repeat"), false);
    t.provider.faults.exchange = "throw";
    assert.equal((await t.signIn()).code, "exchange_failed");
    t.provider.faults.exchange = "hang";
    const hung = t.signIn();
    await ticks();
    assert.equal((await t.act("cancelSignIn", { id: t.connectionId })).code, "too_late", "once the code is handed in there is nothing left to cancel");
    await t.timers.advance(t.service.auth.limits.callMs + 1);
    const late = await hung;
    assert.equal(late.code, "exchange_failed");
    assert.match(late.message, /Whether it issued anything is not known; nothing was kept\./);
    t.provider.faults.exchange = null;
    t.provider.faults.jwks = "throw";
    assert.equal((await t.signIn()).code, "no_keys");
    t.provider.faults.jwks = null;
    nothingKept("after every failure");
    assert.equal(t.provider.issued.accessTokens.length > 5, true, "tokens were issued in several of these, and none was kept");

    // After all of it, a sign-in that holds still works.
    assert.equal((await t.signIn()).ok, true);
    assert.equal(t.ledger().filter((line) => line.type === "sign_in_not_completed").length, 13);
    t.assertNothingLeaked();
  }));

test("a sign-in waits a bounded time, one at a time, can be cancelled while it waits, and starts only on the person's action", () =>
  withWorkspace("auth-bounds", async (workspace) => {
    const t = await signInWorkspace(workspace, { limits: { attemptMs: 60_000 } });
    const second = t.service.saveConnection({ label: "Another", provider: "Test provider", route: "subscription" }).id;

    const first = t.act("signIn", { id: t.connectionId });
    await ticks();
    // One at a time: a second is refused, for this connection and for any other, and opens nothing.
    assert.equal((await t.act("signIn", { id: t.connectionId })).code, "busy");
    assert.equal((await t.act("signIn", { id: second })).code, "busy");
    assert.equal(t.browser.opened.length, 1);
    assert.equal((await t.act("cancelSignIn", { id: second })).code, "nothing_waiting");
    assert.equal((await t.act("signOut", { id: t.connectionId })).code, "busy");
    // Left alone, it ends by itself.
    await t.timers.advance(59_000);
    assert.equal(t.connection().signIn.state, "waiting");
    await t.timers.advance(2_000);
    const timedOut = await first;
    assert.deepEqual([timedOut.code, t.callback.state.closed, t.connection().signIn.state], ["timed_out", true, "signed_out"]);

    // Cancelled by the person.
    const waiting = t.act("signIn", { id: t.connectionId });
    await ticks();
    assert.deepEqual((await t.act("cancelSignIn", { id: t.connectionId })).result, { ok: true, cancelled: true });
    assert.deepEqual([(await waiting).code, t.callback.state.closed, t.provider.seen.exchange.length], ["cancelled", true, 0]);
    // The app closing ends a sign-in that is waiting.
    const closing = t.act("signIn", { id: second });
    await ticks();
    t.service.auth.shutdown();
    assert.equal((await closing).code, "app_closing");

    // Signed in, nothing runs by itself: no timer is left, and time passing calls nobody.
    assert.equal((await t.signIn()).ok, true);
    const calls = () => [t.provider.seen.exchange.length, t.provider.seen.refresh.length, t.provider.seen.jwks, t.provider.seen.revoke.length, t.scripted.calls.check, t.browser.opened.length];
    const before = calls();
    assert.equal(t.timers.pending(), 0, "no timer of the sign-in is left running");
    t.clock.at += 5 * HOUR;
    await t.timers.advance(5 * HOUR);
    assert.deepEqual(calls(), before, "nothing was renewed, checked or opened while the person did nothing");
    assert.equal(t.connection().signIn.state, "expired");

    // Without a way to open a browser, nothing is started.
    const bare = workspace.open({ adapters: [t.scripted.adapter] });
    const refused = await bare.service.auth.begin({ id: t.connectionId });
    assert.equal(refused.code, "no_browser");
    t.assertNothingLeaked();
  }));

test("a sign-in that has run out is renewed when the person next uses it, once, and one that cannot be renewed is ended and says so", () =>
  withWorkspace("auth-expiry", async (workspace) => {
    const t = await signInWorkspace(workspace);
    assert.equal((await t.signIn()).ok, true);
    assert.equal((await t.act("checkConnection", { id: t.connectionId })).ok, true);
    const firstToken = t.provider.issued.accessTokens.at(-1);
    assert.equal(t.service.auth.credentials(t.connectionId).reveal(), firstToken);

    // It runs out. It still reads as ready, because it can be renewed; and no token is handed out.
    t.clock.at += HOUR + 60_000;
    assert.deepEqual([t.connection().signIn.state, t.connection().signIn.renewable, t.connection().status.ready, t.service.view().current.send.available], ["expired", true, true, true]);
    assert.equal(t.service.auth.credentials(t.connectionId), null, "a token that has run out is not handed to anything");
    // Made where the request is made, without the renewal that the action does first: refused, and nothing is saved.
    const messages = t.db.get("SELECT count(*) AS n FROM messages").n;
    assert.equal(t.host.send({ conversationId: t.conversationId, body: "Too early" }).code, "not_signed_in");
    assert.equal(t.db.get("SELECT count(*) AS n FROM messages").n, messages);

    // The person sends: renewed first, once, though two things ask at the same moment.
    const [sent] = await Promise.all([t.act("sendMessage", { conversationId: t.conversationId, body: "Hello again" }), t.service.auth.prepare(t.connectionId)]);
    assert.equal(sent.ok, true, sent.message);
    assert.equal(t.provider.seen.refresh.length, 1, "one renewal, not two");
    assert.deepEqual([t.provider.seen.refresh[0].grant_type, t.provider.seen.refresh[0].client_id, t.provider.seen.refresh[0].refresh_token, "scope" in t.provider.seen.refresh[0]], ["refresh_token", t.provider.seen.exchange[0].client_id, t.provider.issued.refreshTokens[0], false]);
    await ticks();
    const given = t.scripted.calls.sent.at(-1);
    t.scripted.content("Still here.");
    t.scripted.complete();
    await t.host.idle();
    const renewed = t.provider.issued.accessTokens.at(-1);
    assert.notEqual(renewed, firstToken);
    assert.equal(t.service.auth.credentials(t.connectionId).reveal(), renewed, "the new token, with the refresh token that replaced the old one");
    assert.equal(given.request.input.at(-1).text, "Hello again");
    assert.deepEqual([t.connection().signIn.state, t.connection().status.live], ["signed_in", true]);
    assert.equal(t.ledger().at(-1).type, "sign_in_renewed");

    // The provider cannot be asked just now: the credentials are kept, and the request is not made.
    t.clock.at += HOUR + 60_000;
    t.provider.faults.refresh = { status: 503, body: { error: "server_error" } };
    const unavailable = await t.act("sendMessage", { conversationId: t.conversationId, body: "Later" });
    assert.deepEqual([unavailable.ok, unavailable.code], [false, "renewal_unavailable"]);
    assert.match(unavailable.message, /could not be renewed just now\. The credentials were kept; try again\. Nothing was sent\./);
    assert.deepEqual([t.connection().signIn.state, t.connection().signIn.renewable], ["expired", true]);
    t.provider.faults.refresh = "hang";
    const slow = t.act("checkConnection", { id: t.connectionId });
    await ticks();
    await t.timers.advance(t.service.auth.limits.callMs + 1);
    assert.equal((await slow).code, "renewal_unavailable");
    assert.equal(t.connection().signIn.renewable, true);

    // The provider says the session is over: the tokens are cleared, and it says so.
    t.provider.faults.refresh = { status: 400, body: { error: "refresh_token_invalidated" } };
    const ended = await t.act("sendMessage", { conversationId: t.conversationId, body: "Never" });
    assert.deepEqual([ended.ok, ended.code], [false, "ended"]);
    assert.deepEqual([t.connection().signIn.state, t.connection().status.label, t.connection().status.ready, t.service.auth.credentials(t.connectionId)], ["signed_out", "Not signed in", false, null]);
    assert.match(t.connection().signIn.note, /has ended at the provider and cannot be renewed\. Sign in again\./);
    assert.deepEqual([t.row().authenticated_at, t.row().reachable_at, t.row().verified_at], [null, null, null]);
    assert.deepEqual([t.ledger().at(-1).type, t.ledger().at(-1).data.providerCode], ["sign_in_ended", "refresh_token_invalidated"]);
    assert.equal(t.db.get("SELECT count(*) AS n FROM messages WHERE body IN ('Later', 'Never')").n, 0, "nothing of what was not sent was saved");
    t.provider.faults.refresh = null;

    // Signing in again is the same registration: the same client, and it must be the same account.
    const stranger = await t.signIn({ account: { sub: "sim-user-2", email: "other@example.invalid" } });
    assert.equal(stranger.code, "different_account");
    assert.equal(t.connection().signIn.state, "signed_out");
    const back = t.act("signIn", { id: t.connectionId });
    await ticks();
    const asked = Object.fromEntries(new URL(t.browser.opened.at(-1)).searchParams);
    assert.deepEqual([asked.client_id, asked.id_token_hint, asked.agent_name_hint], [t.provider.seen.exchange[0].client_id, undefined, undefined], "the issued client, and no hint from a session that is gone");
    assert.equal((await t.finish(back)).ok, true);
    assert.deepEqual([t.connection().status.level, t.connection().status.ready], ["authenticated", false], "a new sign-in is not reached and not verified until it is checked and used again");
    t.assertNothingLeaked();
  }));

test("a sign-in with no way to renew it runs out for good, and what was signed in is not shown as ready", () =>
  withWorkspace("auth-no-renewal", async (workspace) => {
    const t = await signInWorkspace(workspace, { contract: { scopes: { identity: ["openid", "profile", "email"], usage: ["resource.invoke", "chatgpt.tokens.use.direct"] } } });
    assert.equal((await t.signIn()).ok, true);
    assert.equal((await t.act("checkConnection", { id: t.connectionId })).ok, true);
    assert.deepEqual([t.connection().signIn.renewable, t.connection().status.ready, t.provider.issued.refreshTokens.length], [false, true, 0]);
    t.clock.at += HOUR + 1_000;
    assert.deepEqual([t.connection().signIn.state, t.connection().status.label, t.connection().status.ready, t.service.view().current.send.available], ["expired", "Sign-in ran out", false, false]);
    const sent = await t.act("sendMessage", { conversationId: t.conversationId, body: "Hello" });
    assert.equal(sent.ok, false);
    assert.deepEqual([(await t.act("checkConnection", { id: t.connectionId })).code, t.provider.seen.refresh.length], ["expired", 0]);
    t.assertNothingLeaked();
  }));

test("signing out clears the credentials here first, says whether the provider confirmed, and is needed before a connection is changed or removed", () =>
  withWorkspace("auth-sign-out", async (workspace) => {
    const t = await signInWorkspace(workspace);
    assert.equal((await t.act("signOut", { id: t.connectionId })).code, "not_signed_in");
    assert.equal((await t.signIn()).ok, true);
    assert.equal((await t.act("checkConnection", { id: t.connectionId })).ok, true);

    // What is signed in belongs to the provider and route it was signed in for.
    assert.match((await t.act("saveConnection", { id: t.connectionId, label: "Plan connection", provider: "Another provider", route: "api_key" })).message, /Sign out of this connection before describing it as another provider or route\./);
    assert.match((await t.act("removeConnection", { id: t.connectionId })).message, /Sign out of this connection before removing it\./);
    assert.equal((await t.act("saveConnection", { id: t.connectionId, label: "Renamed", provider: "Test provider", route: "subscription" })).ok, true, "its name can change");

    // Not while a request is running on it.
    assert.equal((await t.act("sendMessage", { conversationId: t.conversationId, body: "Hello" })).ok, true);
    await ticks();
    assert.equal((await t.act("signOut", { id: t.connectionId })).code, "in_use");
    t.scripted.complete();
    await t.host.idle();
    assert.equal(t.connection().status.live, true);

    const out = await t.act("signOut", { id: t.connectionId });
    assert.deepEqual([out.ok, out.result.revoked, out.result.recorded], [true, true, true]);
    assert.deepEqual([t.provider.seen.revoke.length, t.provider.seen.revoke[0].token, t.provider.seen.revoke[0].token_type_hint], [1, t.provider.issued.refreshTokens.at(-1), "refresh_token"]);
    assert.deepEqual([t.connection().signIn.state, t.connection().signIn.account, t.connection().status.label, t.connection().status.live, t.service.auth.credentials(t.connectionId)], ["signed_out", null, "Not signed in", false, null]);
    assert.deepEqual([t.row().authenticated_at, t.row().reachable_at, t.row().verified_at], [null, null, null]);
    assert.equal(t.service.view().current.send.available, false);
    assert.match(t.ledger().at(-1).summary, /was signed out\. Its credentials were cleared from this app\. The provider confirmed that the session was ended\.$/);
    // What was sent before stays as it was.
    assert.equal(t.db.get("SELECT count(*) AS n FROM requests WHERE status = 'completed'").n, 1);

    // The provider does not answer: signed out here all the same, and it says what is not known.
    assert.equal((await t.signIn()).ok, true);
    t.provider.faults.revoke = "hang";
    const pending = t.act("signOut", { id: t.connectionId });
    await ticks();
    assert.equal(t.service.auth.credentials(t.connectionId), null, "the credentials are gone from here before the provider has said anything");
    await t.timers.advance(t.service.auth.limits.revokeMs + 1);
    const unconfirmed = await pending;
    assert.deepEqual([unconfirmed.ok, unconfirmed.result.revoked], [true, false]);
    assert.match(unconfirmed.result.message, /The provider did not confirm that the session was ended\. To be sure, disconnect this app in the provider\u{2019}s own settings\./u);
    assert.equal(t.connection().signIn.state, "signed_out");

    // Signed out, it can be described as something else, and removed.
    assert.equal((await t.act("saveConnection", { id: t.connectionId, label: "Renamed", provider: "Another provider", route: "api_key" })).ok, true);
    assert.equal((await t.act("removeConnection", { id: t.connectionId })).ok, true);
    t.assertNothingLeaked();
  }));

test("a sign-in that cannot be put on record is not started, and one that cannot be recorded as done is not kept", () =>
  withWorkspace("auth-record", async (workspace) => {
    const t = await signInWorkspace(workspace);
    const block = (type) => t.db.exec(`CREATE TEMP TRIGGER blocked BEFORE INSERT ON events WHEN NEW.type = '${type}' BEGIN SELECT RAISE(ABORT, 'the disk is full'); END;`);
    const unblock = () => t.db.exec("DROP TRIGGER blocked");

    block("connection.sign_in_started");
    const unstarted = await t.act("signIn", { id: t.connectionId });
    assert.deepEqual([unstarted.code, t.browser.opened.length, t.callback.state.closed, t.service.auth.waiting()], ["not_recorded", 0, true, false]);
    unblock();

    block("connection.signed_in");
    const unkept = await t.signIn();
    assert.equal(unkept.code, "not_recorded");
    assert.deepEqual([t.connection().signIn.state, t.service.auth.credentials(t.connectionId), t.row().authenticated_at, t.provider.issued.accessTokens.length], ["signed_out", null, null, 1]);
    unblock();

    // A sign-in that is in place survives a later one that cannot be recorded.
    assert.equal((await t.signIn({ decision: "approve_without_use" })).ok, true);
    block("connection.signed_in");
    assert.equal((await t.signIn()).code, "not_recorded");
    assert.deepEqual([t.connection().signIn.state, t.connection().signIn.useAllowed], ["signed_in", false], "what was there before is as it was");
    unblock();
    assert.equal(t.logs.some((line) => /could not be recorded/.test(line)), true);
    t.assertNothingLeaked();
  }));

test("credentials are not kept after the app closes: at the next start the record says so, and nothing reads as signed in", () =>
  withWorkspace("auth-restart", async (workspace) => {
    const t = await signInWorkspace(workspace);
    assert.equal((await t.signIn()).ok, true);
    assert.equal((await t.act("checkConnection", { id: t.connectionId })).ok, true);
    assert.equal((await t.act("sendMessage", { conversationId: t.conversationId, body: "Hello" })).ok, true);
    await ticks();
    t.scripted.complete();
    await t.host.idle();
    assert.deepEqual([t.connection().status.level, t.row().verified_at !== null], ["verified", true]);
    t.assertNothingLeaked("before the restart:");
    t.db.close();

    // The same file, in a program started afresh, with the same adapter.
    const again = workspace.open({ adapters: [t.scripted.adapter], signIn: { openBrowser: async () => {} } });
    const before = again.service.view().connections.find((entry) => entry.id === t.connectionId);
    assert.deepEqual([before.status.label, before.status.ready, before.status.live, before.signIn.state], ["Not signed in", false, false, "signed_out"], "the record alone never makes it signed in");
    assert.deepEqual(again.service.auth.reconcile(), [t.connectionId]);
    const row = again.db.get("SELECT adapter, authenticated_at, reachable_at, verified_at FROM connections WHERE id = ?", t.connectionId);
    assert.deepEqual([row.adapter, row.authenticated_at, row.reachable_at, row.verified_at], ["scripted", null, null, null]);
    const line = again.db.get("SELECT summary, actor FROM events WHERE type = 'connection.sign_in_lapsed'");
    assert.deepEqual([line.actor, line.summary], ["app", "\u{201c}Plan connection\u{201d} is no longer signed in: this version of the app does not keep credentials after it closes."]);
    assert.deepEqual(again.service.auth.reconcile(), [], "said once");
    assert.equal(again.service.view().current.send.available, false);
    assert.equal(again.db.get("SELECT count(*) AS n FROM requests WHERE status = 'completed'").n, 1, "what was done before is as it was");
  }));

test("the page gives the id of a connection and nothing else, and is told where a sign-in stands, never what it is made of", () =>
  withWorkspace("auth-page", async (workspace) => {
    const t = await signInWorkspace(workspace);
    // Whatever else it puts in is not read: not an address, not a state, not a code, not a client.
    const pending = t.act("signIn", { id: t.connectionId, url: "https://evil.example/authorize", authorizationEndpoint: "https://evil.example", state: "page-state", nonce: "page-nonce", code: "page-code", clientId: "page-client", redirectUri: "https://evil.example/cb", scopes: ["everything"], accessToken: "page-token" });
    await ticks();
    const opened = new URL(t.browser.opened[0]);
    assert.equal(`${opened.origin}${opened.pathname}`, "https://auth.simulated.invalid/api/accounts/authorize");
    assert.equal(/evil|page-state|page-nonce|page-code|page-client|everything|page-token/.test(t.browser.opened[0]), false);
    const done = await t.finish(pending);
    assert.deepEqual(Object.keys(done.result).sort(), ["message", "ok", "planUsage", "state"]);
    assert.deepEqual(Object.keys(t.connection().signIn).sort(), ["account", "checking", "expiresAt", "kept", "label", "note", "renewable", "required", "simulated", "state", "useAllowed"]);

    // No action says a sign-in succeeded, names an adapter, or hands in a token: the three are start, stop waiting, and sign out.
    assert.deepEqual(ACTION_NAMES.filter((name) => /sign/i.test(name)), ["signIn", "cancelSignIn", "signOut"]);
    assert.deepEqual(ACTION_NAMES.filter((name) => /token|credential|secret|oauth|callback|authori[sz]e|consent|verif|refresh|renew/i.test(name)), []);
    for (const name of ["completeSignIn", "setCredentials", "authorize", "callback", "refreshToken"]) assert.equal((await t.act(name, { id: t.connectionId })).code, "unknown_action");
    // An id that is not a connection of this workspace.
    for (const id of ["con_AAAAAAAAAAAA", "not-an-id", null, { id: t.connectionId }]) {
      for (const name of ["signIn", "cancelSignIn", "signOut"]) assert.equal((await t.act(name, { id })).code, "invalid_input", `${name} ${JSON.stringify(id)}`);
    }
    // A connection whose adapter does not sign in, and one no adapter serves.
    const plain = scriptedAdapter({ id: "plain", providers: ["plain provider"] });
    const other = workspace.open({ adapters: [plain.adapter], signIn: { openBrowser: async () => assert.fail("nothing is opened") } });
    const plainId = other.service.saveConnection({ label: "Plain", provider: "Plain provider", route: "local_runtime" }).id;
    assert.equal((await perform("signIn", other.service, { id: plainId }, {})).code, "no_sign_in");
    assert.equal(other.service.view().connections.find((entry) => entry.id === plainId).signIn, null);
    const unserved = other.service.view().connections.find((entry) => entry.provider === "OpenAI");
    assert.deepEqual([(await perform("signIn", other.service, { id: unserved.id }, {})).code, (await perform("signOut", other.service, { id: unserved.id }, {})).code, unserved.signIn], ["no_adapter", "no_sign_in", null]);
    t.assertNothingLeaked();
  }));

test("the app itself has no adapter, so nothing in it can be signed in; a simulated sign-in says it is one, and a coding session is not a conversation", () =>
  withWorkspace("auth-kinds", async (workspace) => {
    // The app as it is started: no adapter, nothing to sign in to.
    assert.deepEqual([...ADAPTERS], []);
    const app = workspace.open();
    assert.equal(app.service.view().connections.every((entry) => entry.signIn === null && entry.status.label === "Not connected"), true);
    for (const entry of app.service.view().connections) assert.equal((await app.service.auth.begin({ id: entry.id })).code, "no_adapter");
    assert.deepEqual([app.service.auth.vault.kind, app.service.auth.vault.persistent, app.service.auth.reconcile()], ["memory", false, []]);
    app.db.close();

    // A simulated adapter that signs in: it is never recorded as signed in, never live, and every word says simulated.
    const t = await signInWorkspace(workspace, { adapterOptions: { simulated: true } });
    assert.equal(t.connection().status.label, "Simulated \u{b7} Not signed in");
    assert.equal((await t.signIn()).ok, true);
    assert.deepEqual([t.connection().status.label, t.connection().status.live, t.connection().signIn.simulated, t.row().authenticated_at], ["Simulated \u{b7} sign-in simulated \u{b7} not checked", false, true, null]);
    assert.equal((await t.act("checkConnection", { id: t.connectionId })).ok, true);
    assert.deepEqual([t.connection().status.label, t.connection().status.ready, t.connection().status.live, t.row().authenticated_at, t.row().verified_at], ["Simulated", true, false, null, null]);
    assert.ok(t.ledger().every((line) => line.data.simulated === true && /This sign-in is simulated: no account and no provider are involved, and nothing is signed in\.$/.test(line.summary)));
    assert.equal((await t.act("signOut", { id: t.connectionId })).ok, true);
    assert.equal(t.connection().status.label, "Simulated \u{b7} Not signed in");
    t.db.close();

    // A coding session is another thing than a conversation, even on the same account and the same sign-in.
    const coding = scriptedAdapter({ id: "coding", providers: ["test provider"], routes: ["subscription"] });
    coding.adapter.kind = "coding_session";
    const c = await signInWorkspace(workspace, { adapterOptions: { id: "coding" } });
    c.scripted.adapter.kind = "coding_session";
    assert.equal((await c.signIn()).ok, true, "it can be signed in");
    assert.equal((await c.act("checkConnection", { id: c.connectionId })).ok, true);
    assert.deepEqual([c.connection().status.ready, c.service.view().current.send.available], [true, false]);
    assert.match(c.service.view().current.send.reason, /runs coding sessions, not conversations\. This version runs no coding session, and a message is not given to one\./);
    assert.equal(c.host.send({ conversationId: c.conversationId, body: "Run the tests" }).code, "not_available");
    assert.equal(c.scripted.calls.sent.length, 0);
    assert.throws(() => workspace.open({ adapters: [{ ...coding.adapter, kind: "everything" }] }), /which is not a thing an adapter runs/);
    // An adapter that describes its sign-in badly stops the build that contains it.
    assert.throws(() => workspace.open({ adapters: [{ ...coding.adapter, kind: "conversation", auth: { ...c.scripted.adapter.auth, tokenEndpoint: "http://tokens.example.com/token" } }] }), /must be an https address/);
  }));

test("what an adapter repeats of a credential is taken out before it is written down or shown", () =>
  withWorkspace("auth-scrub", async (workspace) => {
    const t = await signInWorkspace(workspace);
    assert.equal((await t.signIn()).ok, true);
    const token = t.provider.issued.accessTokens[0];
    const refresh = t.provider.issued.refreshTokens[0];

    // A check that breaks, and one that reports a failure, each repeating the token.
    t.scripted.options.check = (connection, context) => {
      throw new Error(`401 for Authorization: Bearer ${context.credentials().reveal()}`);
    };
    const broke = await t.act("checkConnection", { id: t.connectionId });
    assert.deepEqual([broke.ok, broke.message.includes(token)], [false, false]);
    assert.match(t.row().last_error, /The adapter\u{2019}s check failed: 401 for Authorization: Bearer \[secret\]$/u);
    t.scripted.options.check = (connection, context) => ({ discovered: true, reachable: false, error: `refused ${context.credentials().reveal()} and ${refresh}` });
    assert.equal((await t.act("checkConnection", { id: t.connectionId })).ok, false);
    assert.equal(t.row().last_error, "refused [secret] and [secret]");

    // A request that fails, breaks off, or is acknowledged with the token in what the adapter says.
    t.scripted.options.check = { discovered: true, reachable: true };
    assert.equal((await t.act("checkConnection", { id: t.connectionId })).ok, true);
    assert.equal((await t.act("sendMessage", { conversationId: t.conversationId, body: "One" })).ok, true);
    await ticks();
    t.scripted.say({ type: "acknowledged", providerRef: `ref-${token}` });
    t.scripted.fail(`code-${token}`.slice(0, 60), `The provider said no to ${token}`);
    await t.host.idle();
    assert.equal((await t.act("sendMessage", { conversationId: t.conversationId, body: "Two" })).ok, true);
    await ticks();
    t.scripted.breakOff(new Error(`socket closed while sending ${token}`));
    await t.host.idle();
    const requests = t.db.all("SELECT status, detail, error_code, provider_ref FROM requests ORDER BY created_at").map((request) => ({ ...request }));
    assert.deepEqual(requests.map((request) => request.status), ["failed", "unknown"]);
    assert.deepEqual([requests[0].detail, requests[0].provider_ref], ["The provider said no to [secret]", "ref-[secret]"]);
    assert.match(requests[1].detail, /\(socket closed while sending \[secret\]\)$/);
    t.assertNothingLeaked();
  }));

test("what a sign-in left is let go when the connection is described as something else, and an attempt ended by the app closing is on record at once", () =>
  withWorkspace("auth-forget", async (workspace) => {
    const t = await signInWorkspace(workspace);
    assert.equal((await t.signIn()).ok, true);
    assert.equal((await t.act("signOut", { id: t.connectionId })).ok, true);

    // Signed out, the connection still knows which client it was issued: a sign-in after it is not a first one.
    const returning = t.act("signIn", { id: t.connectionId });
    await ticks();
    assert.equal(new URL(t.browser.opened.at(-1)).searchParams.get("client_id"), t.provider.seen.exchange[0].client_id);
    assert.equal((await t.finish(returning, { decision: "deny" })).code, "denied");

    // Described as something else and back again: nothing of the earlier registration is used.
    assert.equal((await t.act("saveConnection", { id: t.connectionId, label: "Plan connection", provider: "Another provider", route: "api_key" })).ok, true);
    assert.equal((await t.act("saveConnection", { id: t.connectionId, label: "Plan connection", provider: "Test provider", route: "subscription" })).ok, true);
    assert.equal(t.connection().signIn.note, null, "and nothing is said of the sign-in that was");
    const first = t.act("signIn", { id: t.connectionId });
    await ticks();
    const asked = Object.fromEntries(new URL(t.browser.opened.at(-1)).searchParams);
    assert.deepEqual([asked.client_id, asked.agent_name_hint, asked.id_token_hint], ["dynamic_agent_client", "Conclavier", undefined]);

    // The app closes while that sign-in waits: over, and on record as over, before anything else happens.
    const before = t.ledger().length;
    t.service.auth.shutdown();
    assert.deepEqual([t.ledger().length, t.ledger().at(-1).type, t.ledger().at(-1).data.reason, t.callback.state.closed, t.service.auth.waiting()], [before + 1, "sign_in_not_completed", "app_closing", true, false]);
    assert.equal((await first).code, "app_closing");
    assert.equal(t.ledger().length, before + 1, "said once");

    // Closing in the very moment a sign-in is being started: it does not go on to open a browser.
    const opened = t.browser.opened.length;
    const starting = t.act("signIn", { id: t.connectionId });
    t.service.auth.shutdown();
    assert.equal((await starting).code, "app_closing");
    await ticks();
    assert.deepEqual([t.browser.opened.length, t.callback.state.closed, t.service.auth.waiting(), t.ledger().filter((line) => line.type === "sign_in_started").length], [opened, true, false, 3]);
    t.assertNothingLeaked();
  }));

test("the demonstration's sign-in: a made-up page on this computer, the app's own listener, and a simulated adapter that is ready only once signed in", () =>
  withWorkspace("auth-demo", async (workspace) => {
    const { request } = await import("node:http");
    const { createSimulatedOAuth } = await import("../dev/simulated-oauth.mjs");
    const { createSimulatedSignInAdapter, prepareSignInDemonstration } = await import("../dev/simulated-signin.mjs");
    const get = (address) =>
      new Promise((resolve, reject) => {
        const url = new URL(address);
        const sent = request({ host: url.hostname, port: url.port, path: `${url.pathname}${url.search}`, agent: false }, (response) => {
          let body = "";
          response.setEncoding("utf8");
          response.on("data", (piece) => (body += piece));
          response.on("end", () => resolve({ status: response.statusCode, location: response.headers.location ?? null, body }));
        });
        sent.on("error", reject);
        sent.end();
      });

    const provider = createSimulatedOAuth();
    const pages = await provider.serve();
    assert.match(pages.authorizationEndpoint, /^http:\/\/127\.0\.0\.1:\d+\/api\/accounts\/authorize$/);
    // The person, in their browser: the page is read, one of its three links is followed, and the browser is sent back.
    const person = { choice: "approve", pagesSeen: [] };
    async function openBrowser(address) {
      const shown = await get(address);
      person.pagesSeen.push(shown.body);
      const link = new RegExp(`href="(/decide[?]decision=${person.choice}&amp;[^"]+)"`).exec(shown.body)[1].replaceAll("&amp;", "&");
      const decided = await get(new URL(link, address).href);
      assert.equal(decided.status, 302);
      // Not awaited: the app is waiting for exactly this.
      setTimeout(() => get(decided.location), 20);
    }
    // The app's own listener on 127.0.0.1 is used: nothing stands in for it here.
    // The app and the made-up provider read the same clock, as on a real computer.
    const { db, service } = workspace.open({ now: () => new Date(), adapters: [createSimulatedSignInAdapter(provider, { wordsPerSecond: 500 })], requestLimits: { flushMs: 0, checkpointMs: 0 }, signIn: { openBrowser } });
    const { hostFor } = await import("./support/scripted-adapter.mjs");
    const { host } = hostFor(service);
    const made = prepareSignInDemonstration(service);
    assert.equal(prepareSignInDemonstration(service), null, "set up once");
    const connection = () => service.view().connections.find((entry) => entry.id === made.connectionId);
    assert.deepEqual([connection().status.label, connection().signIn.label, service.view().current.send.available], ["Simulated \u{b7} Not signed in", "Sign in (simulated)", false]);

    person.choice = "deny";
    assert.equal((await service.auth.begin({ id: made.connectionId })).code, "denied");
    assert.match(person.pagesSeen[0], /SIMULATED SIGN-IN \u{b7} NOT OPENAI \u{b7} NO ACCOUNT/u);
    assert.match(person.pagesSeen[0], /Nothing is signed in to anything, and no account is involved\./);
    person.choice = "approve";
    const done = await service.auth.begin({ id: made.connectionId });
    assert.deepEqual([done.ok, done.planUsage], [true, "authorized"], done.message);
    assert.equal((await host.checkConnection({ id: made.connectionId })).ok, true);
    assert.deepEqual([connection().status.label, connection().status.ready, connection().status.live, service.view().liveCount], ["Simulated", true, false, 0]);
    const sent = host.send({ conversationId: made.conversationId, body: "short one" });
    assert.equal(sent.ok, true, sent.message);
    await host.idle();
    const row = db.get("SELECT status, simulated FROM requests WHERE id = ?", sent.requestId);
    assert.deepEqual([row.status, row.simulated], ["completed", 1]);
    assert.deepEqual({ ...db.get("SELECT authenticated_at, verified_at FROM connections WHERE id = ?", made.connectionId) }, { authenticated_at: null, verified_at: null }, "a simulated sign-in is never on record as signed in");
    // The made-up page refuses what is not an authorization request, and says nothing of what it was sent.
    const refused = await get(`${pages.authorizationEndpoint.replace("/api/accounts/authorize", "/decide")}?decision=approve&client_id=<script>alert(1)</script>`);
    assert.deepEqual([refused.status, /<script>/.test(refused.body)], [400, false]);
    pages.close();
  }));
