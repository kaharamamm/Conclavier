// Signing in at a provider, as a contract: the authorization-code flow with
// PKCE and OpenID Connect, for a public client with a loopback callback.
//
// Everything in this file is a plain function of what it is given. It opens
// no browser, listens on nothing and reaches no address: it makes the values
// of one sign-in attempt, builds the address the person is sent to, reads
// what comes back, and says what must be sent to exchange it. Whoever calls
// it does the sending (src/auth/manager.mjs, through an adapter).
//
// What it holds to:
//
//   - Each attempt has a state, a nonce and a PKCE verifier of its own, made
//     here from the system's random source and used once.
//   - What comes back is judged by its state before anything else in it is
//     looked at. An answer with another state is not this attempt's answer:
//     it is refused and the attempt goes on waiting.
//   - A refusal of consent is an answer, and ends the attempt. No code is
//     exchanged after it.
//   - The client a code is exchanged for is the one this attempt was started
//     with, or the one a first registration was issued. Never another.
//   - What a token response grants is read from the response, scope by
//     scope. Signed in, and allowed to use a plan, are two things.

import { createHash, randomBytes, timingSafeEqual } from "node:crypto";

const base64url = (buffer) => Buffer.from(buffer).toString("base64url");

// 32 bytes from the system's random source, as 43 characters.
export const randomToken = (bytes = 32) => base64url(randomBytes(bytes));

// RFC 7636: the verifier is 43 to 128 characters of the unreserved set, and
// the challenge is the SHA-256 of its ASCII form, base64url without padding.
export const challengeOf = (verifier) => base64url(createHash("sha256").update(verifier, "ascii").digest());

export function pkcePair() {
  const verifier = randomToken(48);
  return { verifier, challenge: challengeOf(verifier), method: "S256" };
}

const sameText = (a, b) => {
  const left = Buffer.from(String(a ?? ""), "utf8");
  const right = Buffer.from(String(b ?? ""), "utf8");
  return left.length === right.length && timingSafeEqual(left, right);
};

// ---- the provider's side of the contract ------------------------------------------
// What an adapter says about signing in at its provider. Read here field by
// field: an adapter is not trusted to describe itself well.
//
//   issuer                  who signs the ID token
//   authorizationEndpoint   where the person is sent, in the system browser
//   tokenEndpoint           where a code is exchanged, by the main process
//   revocationEndpoint      where a session is ended on signing out (optional)
//   resource                the API the access token is for (optional)
//   scopes.identity         what makes it a sign-in
//   scopes.usage            what is asked for besides
//   usageScope              the one scope without which nothing may be sent
//   registration            { clientId, dynamic, params }: a fixed client, or
//                           the entry point through which one is issued, with
//                           what is sent on a first registration only
//   redirect                { path, port }: the loopback callback
//   extraParams             further fixed parameters of the provider's own
//   reconsent               parameters added when the person asks again for
//                           what they declined before
const LOOPBACK = new Set(["127.0.0.1", "[::1]", "localhost"]);
const NAME = /^[A-Za-z0-9._:~-]{1,120}$/;
const SCOPE = /^[\x21\x23-\x5b\x5d-\x7e]{1,120}$/;

function endpoint(value, what, simulated) {
  let url;
  try {
    url = new URL(String(value));
  } catch {
    throw new Error(`The ${what} is not an address.`);
  }
  if (url.username || url.password || url.hash) throw new Error(`The ${what} carries more than an address.`);
  // A provider is reached over https. Only an adapter that makes its answers
  // up may name this computer instead, over plain http.
  const local = url.protocol === "http:" && LOOPBACK.has(url.hostname) && simulated === true;
  if (url.protocol !== "https:" && !local) throw new Error(`The ${what} must be an https address.`);
  return url.href;
}

export function readContract(raw, { simulated = false } = {}) {
  if (raw === null || typeof raw !== "object") throw new Error("An adapter that signs in says how.");
  if (raw.kind !== "oauth_pkce") throw new Error("The only way of signing in this app knows is the authorization-code flow with PKCE.");
  const list = (value, what) => {
    if (!Array.isArray(value) || value.some((scope) => typeof scope !== "string" || !SCOPE.test(scope))) throw new Error(`${what} must be a list of scope names.`);
    return [...new Set(value)];
  };
  const identity = list(raw.scopes?.identity, "The identity scopes");
  if (!identity.includes("openid")) throw new Error("A sign-in asks for the scope openid.");
  const usage = list(raw.scopes?.usage ?? [], "The usage scopes");
  if (typeof raw.usageScope !== "string" || !usage.includes(raw.usageScope)) throw new Error("The scope that allows use must be one of the usage scopes.");
  const registration = raw.registration ?? {};
  if (typeof registration.clientId !== "string" || !NAME.test(registration.clientId)) throw new Error("A sign-in names a client.");
  const path = String(raw.redirect?.path ?? "");
  if (!/^\/[A-Za-z0-9/_-]{1,80}$/.test(path)) throw new Error("The callback has a plain path.");
  const port = raw.redirect?.port ?? 0;
  if (!Number.isInteger(port) || port < 0 || port > 65_535) throw new Error("The callback's port is a port number.");
  const params = (value, what) => {
    const out = {};
    for (const [key, text] of Object.entries(value ?? {})) {
      if (!/^[a-z][a-z0-9_]{0,40}$/.test(key) || typeof text !== "string" || text.length > 400) throw new Error(`${what} are names with short texts.`);
      if (RESERVED.has(key)) throw new Error(`${what} cannot replace a parameter of the flow itself (${key}).`);
      out[key] = text;
    }
    return out;
  };
  let issuer;
  try {
    issuer = new URL(String(raw.issuer));
  } catch {
    throw new Error("The issuer is not an address.");
  }
  return Object.freeze({
    kind: "oauth_pkce",
    // Compared with the ID token's own claim, character for character.
    issuer: String(raw.issuer),
    issuerOrigin: issuer.origin,
    authorizationEndpoint: endpoint(raw.authorizationEndpoint, "authorization endpoint", simulated),
    tokenEndpoint: endpoint(raw.tokenEndpoint, "token endpoint", simulated),
    revocationEndpoint: raw.revocationEndpoint ? endpoint(raw.revocationEndpoint, "revocation endpoint", simulated) : null,
    resource: typeof raw.resource === "string" && raw.resource !== "" ? raw.resource : null,
    scopes: Object.freeze({ identity: Object.freeze(identity), usage: Object.freeze(usage) }),
    usageScope: raw.usageScope,
    registration: Object.freeze({ clientId: registration.clientId, dynamic: registration.dynamic === true, params: Object.freeze(params(registration.params, "The parameters of a first registration")) }),
    redirect: Object.freeze({ path, port }),
    extraParams: Object.freeze(params(raw.extraParams, "The provider's own parameters")),
    reconsent: Object.freeze(params(raw.reconsent, "The parameters for asking again")),
    label: typeof raw.label === "string" && raw.label.trim() !== "" ? raw.label.trim().slice(0, 60) : "Sign in",
  });
}

const RESERVED = new Set(["client_id", "response_type", "redirect_uri", "scope", "state", "nonce", "code_challenge", "code_challenge_method", "resource", "code", "code_verifier", "grant_type", "refresh_token", "id_token_hint", "login_hint"]);

// ---- one attempt -------------------------------------------------------------------
// `redirectUri` is the exact callback of this attempt, its port included: the
// same text goes into the authorization request and into the code exchange.
// `registered` is what a sign-in before this one left: the client that was
// issued, and the account it was issued for.
export function newAttempt({ contract, redirectUri, registered = null, idTokenHint = null, loginHint = null, askAgain = false }) {
  const callback = new URL(redirectUri);
  if (callback.protocol !== "http:" || callback.hostname !== "127.0.0.1" || callback.pathname !== contract.redirect.path || callback.search || callback.hash) {
    throw new Error("The callback of a sign-in is a plain address on 127.0.0.1 with the adapter's path.");
  }
  const pkce = pkcePair();
  // A first sign-in goes through the registration entry point, which is not a
  // client: the client is issued in the answer.
  const registering = contract.registration.dynamic && !registered?.clientId;
  return Object.freeze({
    state: randomToken(),
    nonce: randomToken(),
    verifier: pkce.verifier,
    challenge: pkce.challenge,
    redirectUri: callback.href,
    clientId: registering ? contract.registration.clientId : (registered?.clientId ?? contract.registration.clientId),
    registering,
    subject: registered?.subject ?? null,
    idTokenHint,
    loginHint,
    askAgain,
  });
}

// The address the person's own browser is sent to.
export function authorizationUrl(contract, attempt) {
  const url = new URL(contract.authorizationEndpoint);
  const set = (key, value) => url.searchParams.set(key, value);
  for (const [key, value] of Object.entries(contract.extraParams)) set(key, value);
  set("client_id", attempt.clientId);
  set("response_type", "code");
  set("redirect_uri", attempt.redirectUri);
  set("scope", [...contract.scopes.identity, ...contract.scopes.usage].join(" "));
  if (contract.resource) set("resource", contract.resource);
  set("state", attempt.state);
  set("nonce", attempt.nonce);
  set("code_challenge_method", "S256");
  set("code_challenge", attempt.challenge);
  // What belongs to a first registration is sent with nothing else.
  if (attempt.registering) for (const [key, value] of Object.entries(contract.registration.params)) set(key, value);
  if (!attempt.registering && attempt.idTokenHint) set("id_token_hint", attempt.idTokenHint);
  if (!attempt.registering && attempt.loginHint) set("login_hint", attempt.loginHint);
  if (attempt.askAgain) for (const [key, value] of Object.entries(contract.reconsent)) set(key, value);
  return url.href;
}

// What came back to the callback. `mine` says whether it is this attempt's
// answer at all; only then does `ok` or `reason` mean anything, and only then
// is the attempt over.
export function readCallback(contract, attempt, rawUrl) {
  const notMine = (reason) => ({ mine: false, ok: false, reason });
  let url;
  try {
    url = new URL(String(rawUrl), attempt.redirectUri);
  } catch {
    return notMine("malformed");
  }
  const expected = new URL(attempt.redirectUri);
  if (url.origin !== expected.origin || url.pathname !== expected.pathname) return notMine("wrong_address");
  const one = (key) => {
    const all = url.searchParams.getAll(key);
    return all.length === 1 ? all[0] : all.length === 0 ? null : undefined;
  };
  const state = one("state");
  // No state, two states, or another attempt's state: not this attempt's answer.
  if (typeof state !== "string" || !sameText(state, attempt.state)) return notMine("state_mismatch");

  const ended = (reason, more = {}) => ({ mine: true, ok: false, reason, ...more });
  const error = one("error");
  if (error === undefined) return ended("malformed");
  if (error !== null) {
    return error === "access_denied" ? ended("denied") : ended("provider_error", { code: /^[a-z0-9_]{1,60}$/.test(error) ? error : "unknown_error" });
  }
  const code = one("code");
  if (typeof code !== "string" || code === "" || code.length > 4_096) return ended("no_code");
  const given = one("client_id");
  if (given === undefined) return ended("malformed");
  let clientId = attempt.clientId;
  if (attempt.registering) {
    // The entry point is not a client. Without an issued one the registration did not finish.
    if (given === null || given === contract.registration.clientId || !NAME.test(given)) return ended("registration_incomplete");
    clientId = given;
  } else if (given !== null && given !== attempt.clientId) {
    return ended("client_mismatch");
  }
  return { mine: true, ok: true, code, clientId };
}

// ---- what is sent to the token endpoint ---------------------------------------------
export function codeExchange(contract, attempt, { code, clientId }) {
  const form = { grant_type: "authorization_code", client_id: clientId, code, code_verifier: attempt.verifier, redirect_uri: attempt.redirectUri };
  if (contract.resource) form.resource = contract.resource;
  return { url: contract.tokenEndpoint, form };
}

// `scope` is left out, which keeps what was granted.
export function refreshExchange(contract, { clientId, refreshToken }) {
  const form = { grant_type: "refresh_token", client_id: clientId, refresh_token: refreshToken };
  if (contract.resource) form.resource = contract.resource;
  return { url: contract.tokenEndpoint, form };
}

export function revocation(contract, { clientId, refreshToken }) {
  if (!contract.revocationEndpoint) return null;
  return { url: contract.revocationEndpoint, form: { token: refreshToken, token_type_hint: "refresh_token", client_id: clientId } };
}

// ---- what comes back from it ----------------------------------------------------------
const MAX_LIFETIME_S = 24 * 60 * 60;

// A token response, read field by field. `now` is the time it was received.
export function readTokenResponse(raw, { now, refreshing = false }) {
  const bad = (reason) => ({ ok: false, reason });
  if (raw === null || typeof raw !== "object") return bad("not_a_response");
  const text = (value, max = 16_384) => (typeof value === "string" && value !== "" && value.length <= max ? value : null);
  if (typeof raw.token_type !== "string" || raw.token_type.toLowerCase() !== "bearer") return bad("not_a_bearer_token");
  const accessToken = text(raw.access_token);
  if (!accessToken) return bad("no_access_token");
  const idToken = text(raw.id_token);
  // A first exchange is a sign-in, and a sign-in has an ID token.
  if (!idToken && !refreshing) return bad("no_id_token");
  if (!Number.isInteger(raw.expires_in) || raw.expires_in <= 0 || raw.expires_in > MAX_LIFETIME_S) return bad("no_lifetime");
  if (raw.refresh_token !== undefined && !text(raw.refresh_token)) return bad("bad_refresh_token");
  if (raw.scope !== undefined && typeof raw.scope !== "string") return bad("bad_scope");
  const scopes = typeof raw.scope === "string" ? [...new Set(raw.scope.split(/\s+/).filter((scope) => SCOPE.test(scope)))].sort() : null;
  return {
    ok: true,
    accessToken,
    refreshToken: text(raw.refresh_token),
    idToken,
    expiresAt: now + raw.expires_in * 1_000,
    // Null where the response did not say: what was granted is then not known.
    scopes,
  };
}

// What a set of granted scopes allows. A sign-in is the identity scopes; use
// is the one scope the adapter names. Neither follows from the other.
export function grants(contract, scopes) {
  const held = new Set(Array.isArray(scopes) ? scopes : []);
  return {
    identity: contract.scopes.identity.every((scope) => held.has(scope)),
    usage: held.has(contract.usageScope),
    missing: [...contract.scopes.identity, ...contract.scopes.usage].filter((scope) => !held.has(scope)),
  };
}

// What an error of the token endpoint means for the credentials that were
// used. "unusable": they will never work again. "client": the client itself
// is refused. Anything else may pass, and the credentials are kept.
const UNUSABLE = new Set(["invalid_grant", "invalid_refresh_token", "token_expired", "refresh_token_expired", "refresh_token_invalidated", "refresh_token_reused"]);
export function tokenErrorKind(code) {
  if (UNUSABLE.has(code)) return "unusable";
  if (code === "invalid_client") return "client";
  return "temporary";
}

export const safeCode = (value) => (typeof value === "string" && /^[a-z0-9_.-]{1,80}$/i.test(value) ? value : "unknown_error");
