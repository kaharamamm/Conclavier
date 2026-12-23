// A simulated sign-in provider, for the tests and the demonstration of O2-B
// and for nothing else.
//
// It is not OpenAI and it reaches nothing. It is a program in this folder
// that plays the provider's part of a sign-in: it takes an authorization
// request, hands back a code or a refusal, exchanges the code for made-up
// tokens, signs a made-up ID token with a key it made itself, renews and
// revokes. Its addresses end in ".invalid", a name that can never be looked
// up, so that nothing built on it could reach a real place by mistake.
//
// It follows the shape of the contract OpenAI documents for "Sign in with
// ChatGPT" plan usage (developers.openai.com/siwc, read on 16 November 2026):
// the same parameters, scopes and answers. That makes the tests a check
// against the documented shape. It is not evidence that OpenAI behaves so,
// and it says nothing about whether this app may use that sign-in.
//
// It is strict where a provider is strict, so that the app's own checks are
// met by something that was not written to agree with them: the code is good
// once, for the client and callback it was issued to, and only with the
// verifier whose SHA-256 was sent at the start.
//
// It is never part of the app that `npm start` runs.

import { createHash, generateKeyPairSync, randomBytes, sign } from "node:crypto";
import { createServer } from "node:http";

const b64 = (value) => Buffer.from(typeof value === "string" ? value : JSON.stringify(value)).toString("base64url");
const word = (prefix, bytes = 18) => `${prefix}${randomBytes(bytes).toString("base64url")}`;

export const SIMULATED_ISSUER = "https://auth.simulated.invalid";
export const SIMULATED_SCOPES = Object.freeze({ identity: ["openid", "profile", "email"], usage: ["offline_access", "resource.invoke", "chatgpt.tokens.use.direct"] });
export const USE_SCOPE = "chatgpt.tokens.use.direct";
const ENTRY_POINT = "dynamic_agent_client";

// Signs claims as an ID token. Exported so that a test can make one that is
// wrong in exactly one way.
export function signIdToken(claims, { privateKey, kid = "sim-1", header = {} }) {
  const head = { alg: "RS256", typ: "JWT", kid, ...header };
  const body = `${b64(head)}.${b64(claims)}`;
  return `${body}.${sign("sha256", Buffer.from(body, "ascii"), privateKey).toString("base64url")}`;
}

export function createSimulatedOAuth({ now = () => Date.now(), issuer = SIMULATED_ISSUER, lifetimeSeconds = 3_600 } = {}) {
  const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const jwk = { ...publicKey.export({ format: "jwk" }), kid: "sim-1", use: "sig", alg: "RS256" };
  const codes = new Map();
  const refreshTokens = new Map();
  const clients = new Set();
  // Everything it was asked, and every secret it handed out, kept so that a
  // test can look for any of them where they must not be.
  const seen = { authorize: [], exchange: [], refresh: [], revoke: [], jwks: 0 };
  const issued = { codes: [], accessTokens: [], refreshTokens: [], idTokens: [] };
  // What a test makes go wrong: for each call, "hang", "throw", or an answer
  // to give instead. `claims` and `response` change the next token response.
  const faults = { exchange: null, refresh: null, jwks: null, revoke: null, claims: null, response: null, signWith: null };
  let authorizeAt = `${issuer}/api/accounts/authorize`;

  const faulted = (name) => {
    const fault = faults[name];
    if (fault === "hang") return new Promise(() => {});
    if (fault === "throw") return Promise.reject(new Error(`simulated ${name} failure`));
    return fault ? Promise.resolve(fault) : null;
  };

  function tokenResponse({ clientId, account, scopes, nonce }) {
    const at = Math.floor(now() / 1_000);
    const accessToken = word("sim_at_", 32);
    issued.accessTokens.push(accessToken);
    const response = { access_token: accessToken, token_type: "Bearer", expires_in: lifetimeSeconds, scope: [...scopes].sort().join(" "), earliest_refresh_at: at + Math.floor(lifetimeSeconds / 2) };
    if (scopes.includes("offline_access")) {
      const refreshToken = word("sim_rt_", 32);
      issued.refreshTokens.push(refreshToken);
      refreshTokens.set(refreshToken, { clientId, account, scopes, valid: true });
      response.refresh_token = refreshToken;
    }
    if (nonce !== undefined) {
      const claims = { iss: issuer, sub: account.sub, aud: [clientId], nonce, auth_time: at, email: account.email, email_verified: true, name: account.name ?? "Simulated Person", iat: at, exp: at + lifetimeSeconds, jti: word("", 12), ...(faults.claims ?? {}) };
      response.id_token = signIdToken(claims, { privateKey: faults.signWith ?? privateKey });
      issued.idTokens.push(response.id_token);
    }
    const changed = { ...response, ...(faults.response ?? {}) };
    for (const [key, value] of Object.entries(changed)) if (value === undefined) delete changed[key];
    faults.claims = null;
    faults.response = null;
    faults.signWith = null;
    return { status: 200, body: changed };
  }

  // The token endpoint: a code for tokens, or a refresh token for new ones.
  async function token(request) {
    const form = request?.form ?? {};
    if (form.grant_type === "refresh_token") {
      seen.refresh.push({ ...form });
      const fault = faulted("refresh");
      if (fault) return fault;
      const held = refreshTokens.get(form.refresh_token);
      if (!held) return { status: 400, body: { error: "invalid_grant" } };
      if (!held.valid) return { status: 400, body: { error: "refresh_token_reused" } };
      if (held.clientId !== form.client_id) return { status: 401, body: { error: "invalid_client" } };
      // A refresh token is good once: the one that replaces it comes back.
      held.valid = false;
      return tokenResponse({ clientId: held.clientId, account: held.account, scopes: held.scopes });
    }
    seen.exchange.push({ ...form });
    const fault = faulted("exchange");
    if (fault) return fault;
    const code = codes.get(form.code);
    const refused = { status: 400, body: { error: "invalid_grant" } };
    if (form.grant_type !== "authorization_code" || !code || code.used) return refused;
    code.used = true;
    if (code.clientId !== form.client_id || code.redirectUri !== form.redirect_uri) return refused;
    if (typeof form.code_verifier !== "string" || createHash("sha256").update(form.code_verifier, "ascii").digest("base64url") !== code.challenge) return refused;
    if (code.resource && form.resource !== code.resource) return refused;
    return tokenResponse({ clientId: code.clientId, account: code.account, scopes: code.scopes, nonce: code.nonce });
  }

  // What the person does in the browser, done here: the authorization request
  // is answered with the address the browser would be sent back to.
  //
  //   decision   "approve", "approve_without_use" (signs in, and does not
  //              allow use of the plan), or "deny"
  function authorize(address, { decision = "approve", account = { sub: "sim-user-1", email: "person@example.invalid" } } = {}) {
    const url = new URL(address);
    const asked = Object.fromEntries(url.searchParams);
    seen.authorize.push(asked);
    const bad = (why) => {
      throw new Error(`the simulated provider refused the authorization request: ${why}`);
    };
    if (`${url.origin}${url.pathname}` !== authorizeAt) bad("not its authorization endpoint");
    if (asked.response_type !== "code") bad("response_type");
    if (asked.code_challenge_method !== "S256" || !/^[A-Za-z0-9_-]{43}$/.test(asked.code_challenge ?? "")) bad("PKCE");
    if (!asked.state || !asked.nonce) bad("state or nonce");
    const scopes = (asked.scope ?? "").split(" ").filter(Boolean);
    if (!scopes.includes("openid")) bad("scope");
    let callback;
    try {
      callback = new URL(asked.redirect_uri);
    } catch {
      bad("redirect_uri");
    }
    if (callback.protocol !== "http:" || callback.hostname !== "127.0.0.1" || callback.pathname !== "/auth/callback") bad("redirect_uri");
    const registering = asked.client_id === ENTRY_POINT;
    if (!registering && !clients.has(asked.client_id)) bad("client_id");
    if (registering && !/^urn:uuid:/.test(asked.ext_agent_host_id ?? "")) bad("ext_agent_host_id");

    callback.searchParams.set("state", asked.state);
    if (decision === "deny") {
      callback.searchParams.set("error", "access_denied");
      return callback.href;
    }
    const clientId = registering ? word("oaiapp_sim_", 12) : asked.client_id;
    clients.add(clientId);
    const granted = decision === "approve_without_use" ? scopes.filter((scope) => scope !== USE_SCOPE) : scopes;
    const code = word("sim_code_", 24);
    issued.codes.push(code);
    codes.set(code, { clientId, redirectUri: asked.redirect_uri, challenge: asked.code_challenge, nonce: asked.nonce, scopes: granted, account, resource: asked.resource ?? null, used: false });
    callback.searchParams.set("code", code);
    callback.searchParams.set("scope", [...granted].sort().join(" "));
    if (registering) callback.searchParams.set("client_id", clientId);
    return callback.href;
  }

  // What an adapter says of signing in at this provider, with its own calls.
  function contract(overrides = {}) {
    return {
      kind: "oauth_pkce",
      label: "Sign in (simulated)",
      issuer,
      authorizationEndpoint: authorizeAt,
      tokenEndpoint: `${issuer}/api/accounts/oauth/token`,
      revocationEndpoint: `${issuer}/oauth/revoke`,
      resource: "https://api.simulated.invalid/v1",
      scopes: { identity: [...SIMULATED_SCOPES.identity], usage: [...SIMULATED_SCOPES.usage] },
      usageScope: USE_SCOPE,
      registration: { clientId: ENTRY_POINT, dynamic: true, params: { agent_name_hint: "Conclavier" } },
      redirect: { path: "/auth/callback", port: 0 },
      extraParams: { ext_agent_host_id: "urn:uuid:00000000-0000-4000-8000-000000000000" },
      reconsent: { prompt: "consent" },
      exchange: (request) => token(request),
      refresh: (request) => token(request),
      async jwks() {
        seen.jwks += 1;
        const fault = faulted("jwks");
        if (fault) return fault;
        return { keys: [jwk] };
      },
      async revoke(request) {
        seen.revoke.push({ ...(request?.form ?? {}) });
        const fault = faulted("revoke");
        if (fault) return fault;
        const held = refreshTokens.get(request?.form?.token);
        if (held) held.valid = false;
        return { status: 200, body: {} };
      },
      ...overrides,
    };
  }

  // For the demonstration: the provider's sign-in page, served on this
  // computer, so that a person can see the system browser open, choose, and
  // be sent back. Three choices, each a plain link. Nothing typed, nothing
  // kept, and every page says what it is.
  function serve() {
    return new Promise((resolve, reject) => {
      const page = (title, body) =>
        `<!doctype html><meta charset="utf-8"><title>${title}</title><body style="font:16px system-ui,sans-serif;margin:3em auto;max-width:36em;line-height:1.55"><p style="font:600 12px system-ui;letter-spacing:.08em;color:#a14">SIMULATED SIGN-IN \u{b7} NOT OPENAI \u{b7} NO ACCOUNT</p><h1 style="font-size:1.35em">${title}</h1>${body}</body>`;
      const server = createServer((request, response) => {
        const url = new URL(request.url ?? "", authorizeAt);
        const html = (status, text) => {
          response.writeHead(status, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'" });
          response.end(text);
        };
        if (request.method !== "GET") return html(404, page("Nothing here", ""));
        if (url.pathname === "/api/accounts/authorize") {
          const link = (decision, text) => `<p><a href="/decide?decision=${decision}&amp;${url.searchParams.toString().replaceAll("&", "&amp;").replaceAll('"', "%22").replaceAll("<", "%3C")}">${text}</a></p>`;
          return html(
            200,
            page(
              "A made-up sign-in page",
              `<p>This page is part of Conclavier\u{2019}s own demonstration. It stands in for a provider\u{2019}s sign-in page so that the app\u{2019}s side of signing in can be seen working. Nothing is signed in to anything, and no account is involved.</p>${link("approve", "Sign in, and allow use of the plan")}${link("approve_without_use", "Sign in, and do not allow use of the plan")}${link("deny", "Decline")}`,
            ),
          );
        }
        if (url.pathname === "/decide") {
          const decision = url.searchParams.get("decision");
          url.searchParams.delete("decision");
          try {
            const back = authorize(`${authorizeAt}?${url.searchParams.toString()}`, { decision: ["approve", "approve_without_use", "deny"].includes(decision) ? decision : "deny" });
            response.writeHead(302, { location: back, "cache-control": "no-store" });
            return response.end();
          } catch (error) {
            return html(400, page("The made-up provider refused this request", `<p>${String(error.message).replace(/[<>&]/g, "")}</p>`));
          }
        }
        return html(404, page("Nothing here", ""));
      });
      server.unref();
      server.once("error", reject);
      server.listen({ host: "127.0.0.1", port: 0, exclusive: true }, () => {
        authorizeAt = `http://127.0.0.1:${server.address().port}/api/accounts/authorize`;
        resolve({ authorizationEndpoint: authorizeAt, close: () => server.close() });
      });
    });
  }

  return { issuer, jwk, privateKey, contract, authorize, serve, seen, issued, faults, secrets: () => [...issued.codes, ...issued.accessTokens, ...issued.refreshTokens, ...issued.idTokens] };
}
