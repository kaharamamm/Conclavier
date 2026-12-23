// The parts a sign-in is made of, each by itself: the values of an attempt,
// the address the browser is sent to, what comes back, what is exchanged,
// what an ID token must be before it is believed, how a secret is held, and
// the listener on this computer that receives the end of a sign-in.
//
// No provider is involved. The ID tokens are signed here, with keys made
// here; the only requests are to 127.0.0.1, from this test to the listener.

import assert from "node:assert/strict";
import { createHmac, generateKeyPairSync, sign } from "node:crypto";
import { request } from "node:http";
import test from "node:test";
import { inspect } from "node:util";
import { SIMULATED_ISSUER, createSimulatedOAuth, signIdToken } from "../dev/simulated-oauth.mjs";
import { verifyIdToken } from "../src/auth/idtoken.mjs";
import { listenForCallback } from "../src/auth/loopback.mjs";
import { authorizationUrl, challengeOf, codeExchange, grants, newAttempt, pkcePair, randomToken, readCallback, readContract, readTokenResponse, refreshExchange, revocation, tokenErrorKind } from "../src/auth/oauth.mjs";
import { Secret, secret } from "../src/auth/secret.mjs";
import { createMemoryVault } from "../src/auth/vault.mjs";

const provider = createSimulatedOAuth();
const contract = readContract(provider.contract());
const CALLBACK = "http://127.0.0.1:1455/auth/callback";

test("an attempt has a state, a nonce and a PKCE pair of its own, and the challenge is the SHA-256 of the verifier", () => {
  // RFC 7636, appendix B.
  assert.equal(challengeOf("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk"), "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM");
  const pair = pkcePair();
  assert.match(pair.verifier, /^[A-Za-z0-9_-]{43,128}$/);
  assert.deepEqual([pair.challenge, pair.method], [challengeOf(pair.verifier), "S256"]);
  assert.match(randomToken(), /^[A-Za-z0-9_-]{43}$/);

  const one = newAttempt({ contract, redirectUri: CALLBACK });
  const two = newAttempt({ contract, redirectUri: CALLBACK });
  for (const field of ["state", "nonce", "verifier", "challenge"]) assert.notEqual(one[field], two[field], field);
  assert.equal(new Set([one.state, one.nonce, one.verifier]).size, 3, "the three are three different values");
  assert.deepEqual([one.registering, one.clientId], [true, "dynamic_agent_client"]);
  // The callback is a plain address on 127.0.0.1 with the adapter's path, and nothing else is taken.
  for (const wrong of ["http://localhost:1455/auth/callback", "https://127.0.0.1:1455/auth/callback", "http://127.0.0.1:1455/callback", "http://127.0.0.1:1455/auth/callback?x=1", "http://evil.example/auth/callback"]) {
    assert.throws(() => newAttempt({ contract, redirectUri: wrong }), /plain address on 127\.0\.0\.1/, wrong);
  }
});

test("the address the browser is sent to carries what the documented contract asks for, and nothing of the verifier", () => {
  const first = newAttempt({ contract, redirectUri: CALLBACK });
  const url = new URL(authorizationUrl(contract, first));
  assert.equal(`${url.origin}${url.pathname}`, `${SIMULATED_ISSUER}/api/accounts/authorize`);
  assert.deepEqual(Object.fromEntries(url.searchParams), {
    ext_agent_host_id: "urn:uuid:00000000-0000-4000-8000-000000000000",
    client_id: "dynamic_agent_client",
    response_type: "code",
    redirect_uri: CALLBACK,
    scope: "openid profile email offline_access resource.invoke chatgpt.tokens.use.direct",
    resource: "https://api.simulated.invalid/v1",
    state: first.state,
    nonce: first.nonce,
    code_challenge_method: "S256",
    code_challenge: first.challenge,
    agent_name_hint: "Conclavier",
  });
  assert.equal(url.href.includes(first.verifier), false);

  // A sign-in after the first uses the client that was issued, and leaves out what belongs to a first registration.
  const again = newAttempt({ contract, redirectUri: "http://127.0.0.1:54321/auth/callback", registered: { clientId: "oaiapp_issued", subject: "sub-1" }, idTokenHint: "old.id.token", loginHint: "person@example.invalid", askAgain: true });
  const second = Object.fromEntries(new URL(authorizationUrl(contract, again)).searchParams);
  assert.deepEqual([again.registering, second.client_id, second.agent_name_hint, second.id_token_hint, second.login_hint, second.prompt, second.redirect_uri], [false, "oaiapp_issued", undefined, "old.id.token", "person@example.invalid", "consent", "http://127.0.0.1:54321/auth/callback"]);
  assert.equal(new URL(authorizationUrl(contract, newAttempt({ contract, redirectUri: CALLBACK, registered: { clientId: "oaiapp_issued", subject: "sub-1" } }))).searchParams.has("prompt"), false, "consent is asked for again only when the person asks");
});

test("an adapter that describes its sign-in badly is refused: no plain http, no replaced parameter, no use without a scope for it", () => {
  const good = provider.contract();
  assert.throws(() => readContract({ ...good, authorizationEndpoint: "http://auth.example.com/authorize" }), /must be an https address/);
  assert.throws(() => readContract({ ...good, tokenEndpoint: "http://127.0.0.1:9/token" }), /must be an https address/, "this computer is not a provider, for an adapter that is not simulated");
  assert.equal(readContract({ ...good, authorizationEndpoint: "http://127.0.0.1:9/authorize" }, { simulated: true }).authorizationEndpoint, "http://127.0.0.1:9/authorize");
  assert.throws(() => readContract({ ...good, authorizationEndpoint: "https://user:pass@auth.example.com/authorize" }), /more than an address/);
  assert.throws(() => readContract({ ...good, extraParams: { state: "fixed" } }), /cannot replace a parameter of the flow itself \(state\)/);
  assert.throws(() => readContract({ ...good, extraParams: { redirect_uri: "https://evil.example" } }), /cannot replace/);
  assert.throws(() => readContract({ ...good, registration: { ...good.registration, params: { code_challenge: "x" } } }), /cannot replace/);
  assert.throws(() => readContract({ ...good, usageScope: "something.else" }), /must be one of the usage scopes/);
  assert.throws(() => readContract({ ...good, scopes: { identity: ["profile"], usage: good.scopes.usage } }), /asks for the scope openid/);
  assert.throws(() => readContract({ ...good, kind: "password" }), /authorization-code flow with PKCE/);
  assert.throws(() => readContract({ ...good, redirect: { path: "/auth/../callback", port: 0 } }), /plain path/);
});

test("what comes back is judged by its state first: another state is not this attempt's answer, and a refusal ends it", () => {
  const attempt = newAttempt({ contract, redirectUri: CALLBACK });
  const back = (params) => `/auth/callback?${new URLSearchParams(params)}`;
  const good = { code: "the-code", state: attempt.state, client_id: "oaiapp_new", scope: "openid" };
  assert.deepEqual(readCallback(contract, attempt, back(good)), { mine: true, ok: true, code: "the-code", clientId: "oaiapp_new" });

  // Not this attempt's answer: the attempt goes on waiting.
  for (const [params, reason] of [
    [{ ...good, state: "someone-elses" }, "state_mismatch"],
    [{ code: "the-code", client_id: "oaiapp_new" }, "state_mismatch"],
    [{ ...good, state: "" }, "state_mismatch"],
    [{ ...good, state: `${attempt.state}x` }, "state_mismatch"],
    [{ error: "access_denied", state: "someone-elses" }, "state_mismatch"],
  ]) {
    assert.deepEqual(readCallback(contract, attempt, back(params)), { mine: false, ok: false, reason }, JSON.stringify(params));
  }
  assert.equal(readCallback(contract, attempt, `/auth/callback?code=c&state=${attempt.state}&state=${attempt.state}`).mine, false, "two states are not one state");
  assert.deepEqual(readCallback(contract, attempt, `/elsewhere?code=c&state=${attempt.state}`), { mine: false, ok: false, reason: "wrong_address" });
  assert.equal(readCallback(contract, attempt, `http://127.0.0.1:9999/auth/callback?code=c&state=${attempt.state}`).reason, "wrong_address", "another port is another address");

  // This attempt's answer, and not a sign-in.
  assert.deepEqual(readCallback(contract, attempt, back({ error: "access_denied", state: attempt.state })), { mine: true, ok: false, reason: "denied" });
  assert.deepEqual(readCallback(contract, attempt, back({ error: "access_denied", state: attempt.state, code: "ignored" })), { mine: true, ok: false, reason: "denied" }, "a refusal with a code in it is a refusal");
  assert.deepEqual(readCallback(contract, attempt, back({ error: "server_error", state: attempt.state })), { mine: true, ok: false, reason: "provider_error", code: "server_error" });
  assert.equal(readCallback(contract, attempt, back({ error: "<script>", state: attempt.state })).code, "unknown_error", "what the provider called it is not repeated unless it is a plain word");
  assert.equal(readCallback(contract, attempt, back({ state: attempt.state, client_id: "oaiapp_new" })).reason, "no_code");
  // A first registration that issued no client did not finish; the entry point is not a client.
  assert.equal(readCallback(contract, attempt, back({ code: "c", state: attempt.state })).reason, "registration_incomplete");
  assert.equal(readCallback(contract, attempt, back({ code: "c", state: attempt.state, client_id: "dynamic_agent_client" })).reason, "registration_incomplete");

  // A sign-in after the first: the client is the one it was started with, or the answer is refused.
  const later = newAttempt({ contract, redirectUri: CALLBACK, registered: { clientId: "oaiapp_mine", subject: "s" } });
  assert.deepEqual(readCallback(contract, later, back({ code: "c", state: later.state })), { mine: true, ok: true, code: "c", clientId: "oaiapp_mine" });
  assert.equal(readCallback(contract, later, back({ code: "c", state: later.state, client_id: "oaiapp_mine" })).ok, true);
  assert.equal(readCallback(contract, later, back({ code: "c", state: later.state, client_id: "oaiapp_other" })).reason, "client_mismatch");
});

test("what is exchanged is the code with this attempt's verifier and callback, and a token response is read field by field", () => {
  const attempt = newAttempt({ contract, redirectUri: CALLBACK });
  assert.deepEqual(codeExchange(contract, attempt, { code: "the-code", clientId: "oaiapp_new" }), {
    url: `${SIMULATED_ISSUER}/api/accounts/oauth/token`,
    form: { grant_type: "authorization_code", client_id: "oaiapp_new", code: "the-code", code_verifier: attempt.verifier, redirect_uri: CALLBACK, resource: "https://api.simulated.invalid/v1" },
  });
  assert.deepEqual(refreshExchange(contract, { clientId: "oaiapp_new", refreshToken: "rt" }).form, { grant_type: "refresh_token", client_id: "oaiapp_new", refresh_token: "rt", resource: "https://api.simulated.invalid/v1" });
  assert.deepEqual(revocation(contract, { clientId: "oaiapp_new", refreshToken: "rt" }).form, { token: "rt", token_type_hint: "refresh_token", client_id: "oaiapp_new" });

  const now = 1_000_000;
  const whole = { access_token: "at", refresh_token: "rt", id_token: "a.b.c", token_type: "Bearer", expires_in: 3600, scope: "openid email chatgpt.tokens.use.direct", extra: "not read" };
  assert.deepEqual(readTokenResponse(whole, { now }), { ok: true, accessToken: "at", refreshToken: "rt", idToken: "a.b.c", expiresAt: now + 3_600_000, scopes: ["chatgpt.tokens.use.direct", "email", "openid"] });
  for (const [change, reason] of [
    [{ token_type: "mac" }, "not_a_bearer_token"],
    [{ access_token: "" }, "no_access_token"],
    [{ id_token: undefined }, "no_id_token"],
    [{ expires_in: "3600" }, "no_lifetime"],
    [{ expires_in: 0 }, "no_lifetime"],
    [{ expires_in: 10 * 24 * 3600 }, "no_lifetime"],
    [{ refresh_token: 7 }, "bad_refresh_token"],
    [{ scope: ["openid"] }, "bad_scope"],
  ]) {
    assert.deepEqual(readTokenResponse({ ...whole, ...change }, { now }), { ok: false, reason }, JSON.stringify(change));
  }
  for (const junk of [null, "tokens", 7, []]) assert.equal(readTokenResponse(junk, { now }).ok, false);
  assert.equal(readTokenResponse({ ...whole, scope: undefined }, { now }).scopes, null, "what was granted is not known unless the response says");
  assert.equal(readTokenResponse({ ...whole, id_token: undefined }, { now, refreshing: true }).ok, true, "a renewal need not bring an ID token");

  // Signed in, and allowed to use, are two things.
  assert.deepEqual(grants(contract, ["openid", "profile", "email", "offline_access", "resource.invoke", "chatgpt.tokens.use.direct"]), { identity: true, usage: true, missing: [] });
  assert.deepEqual(grants(contract, ["openid", "profile", "email", "offline_access", "resource.invoke"]), { identity: true, usage: false, missing: ["chatgpt.tokens.use.direct"] });
  assert.deepEqual([grants(contract, null).usage, grants(contract, []).identity, grants(contract, ["chatgpt.tokens.use.direct"]).identity], [false, false, false]);
  assert.deepEqual(["invalid_grant", "refresh_token_reused", "refresh_token_expired", "invalid_client", "server_error", undefined].map(tokenErrorKind), ["unusable", "unusable", "unusable", "client", "temporary", "temporary"]);
});

test("an ID token is believed only with a good signature from a published key, for this issuer, this client, this moment and this nonce", () => {
  const now = Date.parse("2026-11-16T12:00:00Z");
  const at = Math.floor(now / 1_000);
  const claims = { iss: SIMULATED_ISSUER, sub: "user-1", aud: ["oaiapp_mine"], nonce: "the-nonce", iat: at, exp: at + 3600, email: "person@example.invalid" };
  const jwks = { keys: [provider.jwk] };
  const expected = { jwks, issuer: SIMULATED_ISSUER, audience: "oaiapp_mine", nonce: "the-nonce", now };
  const verdict = (token, more = {}) => verifyIdToken({ token, ...expected, ...more });
  const make = (changed = {}, options = {}) => signIdToken({ ...claims, ...changed }, { privateKey: provider.privateKey, ...options });

  assert.deepEqual(verdict(make()), { ok: true, subject: "user-1", issuer: SIMULATED_ISSUER, email: "person@example.invalid", expiresAt: (at + 3600) * 1_000 });
  assert.equal(verdict(make({ aud: "oaiapp_mine" })).ok, true, "an audience that is one name");

  // The signature.
  const [head, body, signature] = make().split(".");
  const forged = Buffer.from(JSON.stringify({ ...claims, sub: "someone-else" })).toString("base64url");
  assert.equal(verdict(`${head}.${forged}.${signature}`).reason, "bad_signature", "claims changed after signing");
  const other = generateKeyPairSync("rsa", { modulusLength: 2048 });
  assert.equal(verdict(make({}, { privateKey: other.privateKey })).reason, "bad_signature", "signed by a key the issuer did not publish");
  assert.equal(verdict(make({}, { kid: "unknown" })).reason, "no_key");
  assert.equal(verdict(make(), { jwks: { keys: [] } }).reason, "no_key");
  assert.equal(verdict(make(), { jwks: null }).reason, "no_key");
  // No signature at all, and a published key used as a shared secret.
  const none = `${Buffer.from(JSON.stringify({ alg: "none", typ: "JWT" })).toString("base64url")}.${body}.`;
  assert.equal(verdict(none).reason, "not_a_token");
  assert.equal(verdict(`${none}AA`).reason, "algorithm_not_allowed");
  const hsHead = Buffer.from(JSON.stringify({ alg: "HS256", typ: "JWT", kid: "sim-1" })).toString("base64url");
  const hsSignature = createHmac("sha256", JSON.stringify(provider.jwk)).update(`${hsHead}.${body}`).digest("base64url");
  assert.equal(verdict(`${hsHead}.${body}.${hsSignature}`).reason, "algorithm_not_allowed");
  assert.equal(verdict(make({}, { header: { alg: "RS512" } })).reason, "algorithm_not_allowed");
  assert.equal(verdict(make({}, { header: { crit: ["exp"] } })).reason, "algorithm_not_allowed");
  for (const junk of ["", "a.b", "a.b.c.d", "not a token", 7, null, `${head}.${body}.`]) assert.equal(verdict(junk).reason, "not_a_token", String(junk));

  // A key of another kind signs nothing here: an EC key published as such is used only for ES256.
  const ec = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const ecJwk = { ...ec.publicKey.export({ format: "jwk" }), kid: "ec-1", use: "sig" };
  const ecHead = Buffer.from(JSON.stringify({ alg: "ES256", typ: "JWT", kid: "ec-1" })).toString("base64url");
  const ecToken = `${ecHead}.${body}.${sign("sha256", Buffer.from(`${ecHead}.${body}`), { key: ec.privateKey, dsaEncoding: "ieee-p1363" }).toString("base64url")}`;
  assert.equal(verdict(ecToken, { jwks: { keys: [provider.jwk, ecJwk] } }).ok, true);
  assert.equal(verdict(ecToken, { jwks: { keys: [provider.jwk] } }).reason, "no_key");

  // What it signed.
  assert.equal(verdict(make({ iss: "https://auth.elsewhere.invalid" })).reason, "wrong_issuer");
  assert.equal(verdict(make({ aud: ["oaiapp_other"] })).reason, "wrong_audience");
  assert.equal(verdict(make({ aud: ["oaiapp_mine", "oaiapp_other"] })).reason, "wrong_audience", "a token for several clients says which it was issued to");
  assert.equal(verdict(make({ aud: ["oaiapp_mine", "oaiapp_other"], azp: "oaiapp_mine" })).ok, true);
  assert.equal(verdict(make(), { audience: "dynamic_agent_client" }).reason, "wrong_audience");
  assert.equal(verdict(make({ exp: at - 60 })).reason, "expired");
  assert.equal(verdict(make({ exp: at - 3 })).ok, true, "a few seconds of difference between clocks");
  assert.equal(verdict(make({ iat: at + 600 })).reason, "not_yet_valid");
  assert.equal(verdict(make({ exp: undefined })).reason, "expired");
  assert.equal(verdict(make({ nonce: "another-nonce" })).reason, "wrong_nonce");
  assert.equal(verdict(make({ nonce: undefined })).reason, "wrong_nonce");
  assert.equal(verdict(make(), { nonce: "" }).reason, "wrong_nonce", "an attempt with no nonce accepts no token");
  assert.equal(verdict(make({ sub: "" })).reason, "no_subject");
  assert.equal(verdict(make({ email: "not an address" })).email, null);
});

test("a secret shows as [secret] wherever it is looked at, and a vault takes no token as plain text", () => {
  const held = secret("sk-the-real-token-value");
  assert.equal(held.reveal(), "sk-the-real-token-value");
  const record = { connectionId: "con_1", account: "person@example.invalid", accessToken: held, refreshToken: secret("rt-the-refresh-token"), idToken: null };
  for (const shown of [JSON.stringify(record), inspect(record, { depth: 5, showHidden: true }), `${held}`, String(held), `${[held]}`, Object.prototype.toString.call(held), JSON.stringify(Object.entries(held)), JSON.stringify(structuredClone({ ...held }))]) {
    assert.equal(/the-real-token|the-refresh-token/.test(shown), false, shown);
  }
  assert.equal(JSON.stringify(record), '{"connectionId":"con_1","account":"person@example.invalid","accessToken":"[secret]","refreshToken":"[secret]","idToken":null}');
  // What Electron does with what an action returns: a copy with nothing of the value in it.
  assert.throws(() => structuredClone(held).reveal(), TypeError);
  assert.deepEqual(Object.keys(held), []);
  assert.throws(() => new Secret(""), /not empty/);
  assert.throws(() => new Secret(7), /not empty/);
  assert.equal(secret(held), held);

  const vault = createMemoryVault();
  assert.deepEqual([vault.kind, vault.persistent], ["memory", false]);
  vault.put("con_1", record);
  assert.equal(vault.get("con_1").accessToken.reveal(), "sk-the-real-token-value");
  assert.throws(() => vault.put("con_2", { accessToken: "plain text", refreshToken: null, idToken: null }), /kept as a secret, not as text/);
  assert.throws(() => vault.put("con_2", { accessToken: held, refreshToken: null, idToken: "plain.id.token" }), /idToken .* kept as a secret/);
  assert.equal(vault.get("con_2"), null);
  assert.throws(() => {
    vault.get("con_1").accessToken = secret("swapped");
  }, TypeError);
  vault.remove("con_1");
  assert.deepEqual([vault.get("con_1"), vault.ids()], [null, []]);
});

// ---- the listener on this computer ------------------------------------------------------------------
function get(address, { method = "GET", host = null } = {}) {
  return new Promise((resolve, reject) => {
    const url = new URL(address);
    const sent = request({ host: url.hostname, port: url.port, path: `${url.pathname}${url.search}`, method, headers: host ? { host } : {}, agent: false }, (response) => {
      let body = "";
      response.setEncoding("utf8");
      response.on("data", (piece) => (body += piece));
      response.on("end", () => resolve({ status: response.statusCode, body, headers: response.headers }));
    });
    sent.on("error", reject);
    sent.end();
  });
}

test("the listener answers one path on 127.0.0.1, takes the answer it is told is the right one, and then is gone", async () => {
  const asked = [];
  const listener = await listenForCallback({ port: 0, path: "/auth/callback", judge: (url) => (asked.push(url), url.includes("state=right")) });
  assert.match(listener.redirectUri, /^http:\/\/127\.0\.0\.1:\d+\/auth\/callback$/);
  const base = listener.redirectUri;
  let over = null;
  listener.done.then((value) => (over = value));

  assert.equal((await get(base.replace("/auth/callback", "/"))).status, 404);
  assert.equal((await get(base.replace("/auth/callback", "/auth/callback/more"))).status, 404);
  assert.equal((await get(`${base}?state=right`, { method: "POST" })).status, 404, "only GET");
  assert.equal((await get(`${base}?state=right`, { host: "evil.example" })).status, 404, "only when asked for by its own address");
  assert.equal((await get(`${base}?state=right`, { host: `localhost:${new URL(base).port}` })).status, 404);
  assert.deepEqual(asked, [], "none of those was even looked at");

  const wrong = await get(`${base}?code=stolen-code&state=wrong`);
  assert.equal(wrong.status, 400);
  assert.equal(/stolen-code|wrong/.test(wrong.body), false, "nothing that arrived is repeated");
  assert.equal(over, null, "it goes on waiting");

  const right = await get(`${base}?code=the-code&state=right`);
  assert.equal(right.status, 200);
  assert.equal(/the-code/.test(right.body), false);
  assert.match(right.headers["cache-control"], /no-store/);
  assert.match(right.headers["content-security-policy"], /default-src 'none'/);
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(over, { url: "/auth/callback?code=the-code&state=right" });
  await assert.rejects(get(`${base}?state=right`), /ECONNREFUSED|ECONNRESET|socket hang up/, "after the answer nothing listens there");
});

test("the listener takes another port when the one it is asked for is in use, gives up after too many wrong answers, and closes when told", async () => {
  const first = await listenForCallback({ port: 0, path: "/auth/callback", judge: () => false });
  const taken = Number(new URL(first.redirectUri).port);
  const second = await listenForCallback({ port: taken, path: "/auth/callback", judge: () => false });
  assert.notEqual(Number(new URL(second.redirectUri).port), taken);
  second.close();
  await assert.rejects(get(second.redirectUri), /ECONNREFUSED|ECONNRESET|socket hang up/);

  let over = null;
  first.done.then((value) => (over = value));
  for (let index = 0; index < 20; index += 1) assert.equal((await get(`${first.redirectUri}?state=guess-${index}`)).status, 400);
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(over, { gaveUp: true });
  await assert.rejects(get(first.redirectUri), /ECONNREFUSED|ECONNRESET|socket hang up/);

  // A judge that breaks is a wrong answer, not a crash.
  const broken = await listenForCallback({ port: 0, path: "/auth/callback", judge: () => {
    throw new Error("broken");
  } });
  assert.equal((await get(`${broken.redirectUri}?state=x`)).status, 400);
  broken.close();
});
