// Whether an ID token says what it seems to say.
//
// An ID token is three parts: a header, the claims, and a signature over the
// two. Nothing in the claims is believed until the signature has been checked
// against a key the issuer published, with an algorithm from a short list
// that this file keeps and the token does not get to extend. Then the claims
// are held against this sign-in: who issued it, which client it is for, that
// it has not run out, and that it carries the nonce this attempt made.
//
// This is a small verifier on Node's own crypto, written for the offline
// foundation and held by its tests. The provider's documentation recommends
// a maintained JWT library; whether to take one in is open, and is recorded
// as a condition of connecting a real provider (docs/o2b-report.md).

import { createPublicKey, verify } from "node:crypto";

// Signatures with a public key, and nothing else: no "none", and no
// algorithm that would use a published key as a shared secret.
const ALGORITHMS = {
  RS256: { kty: "RSA", check: (data, key, signature) => verify("sha256", data, key, signature) },
  ES256: { kty: "EC", crv: "P-256", check: (data, key, signature) => verify("sha256", data, { key, dsaEncoding: "ieee-p1363" }, signature) },
};

const MAX_TOKEN = 16_384;
const failed = (reason) => ({ ok: false, reason });

function part(text) {
  if (!/^[A-Za-z0-9_-]+$/.test(text)) return null;
  try {
    const value = JSON.parse(Buffer.from(text, "base64url").toString("utf8"));
    return value !== null && typeof value === "object" && !Array.isArray(value) ? value : null;
  } catch {
    return null;
  }
}

// `jwks` is the issuer's published key set, `issuer` and `audience` what this
// sign-in expects, `nonce` the one this attempt made, `now` the time in
// milliseconds. Returns the claims, or the one reason they are not believed.
export function verifyIdToken({ token, jwks, issuer, audience, nonce, now, toleranceSeconds = 5 }) {
  if (typeof token !== "string" || token.length > MAX_TOKEN) return failed("not_a_token");
  const parts = token.split(".");
  if (parts.length !== 3 || parts.some((piece) => piece === "")) return failed("not_a_token");
  const header = part(parts[0]);
  const claims = part(parts[1]);
  if (!header || !claims || !/^[A-Za-z0-9_-]+$/.test(parts[2])) return failed("not_a_token");

  const algorithm = Object.hasOwn(ALGORITHMS, header.alg) ? ALGORITHMS[header.alg] : null;
  if (!algorithm) return failed("algorithm_not_allowed");
  if (header.crit !== undefined) return failed("algorithm_not_allowed");

  const keys = Array.isArray(jwks?.keys) ? jwks.keys.filter((key) => key !== null && typeof key === "object") : [];
  const fitting = keys.filter(
    (key) =>
      key.kty === algorithm.kty &&
      (algorithm.crv === undefined || key.crv === algorithm.crv) &&
      (key.use === undefined || key.use === "sig") &&
      (key.alg === undefined || key.alg === header.alg) &&
      // A private key has no place in a published set, and is not used.
      key.d === undefined,
  );
  // A token that names its key is checked against that key only.
  const candidates = header.kid !== undefined ? fitting.filter((key) => key.kid === header.kid) : fitting;
  if (candidates.length !== 1) return failed("no_key");

  let good = false;
  try {
    const key = createPublicKey({ key: candidates[0], format: "jwk" });
    good = algorithm.check(Buffer.from(`${parts[0]}.${parts[1]}`, "ascii"), key, Buffer.from(parts[2], "base64url"));
  } catch {
    good = false;
  }
  if (!good) return failed("bad_signature");

  // The signature holds. Now what it signed.
  if (typeof claims.iss !== "string" || claims.iss !== issuer) return failed("wrong_issuer");
  const audiences = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
  if (typeof audience !== "string" || audience === "" || !audiences.includes(audience)) return failed("wrong_audience");
  // A token for several clients says which one it was issued to.
  if (audiences.length > 1 && claims.azp !== audience) return failed("wrong_audience");
  const seconds = Math.floor(now / 1_000);
  if (!Number.isFinite(claims.exp) || claims.exp + toleranceSeconds <= seconds) return failed("expired");
  if (!Number.isFinite(claims.iat) || claims.iat - toleranceSeconds > seconds) return failed("not_yet_valid");
  if (claims.nbf !== undefined && (!Number.isFinite(claims.nbf) || claims.nbf - toleranceSeconds > seconds)) return failed("not_yet_valid");
  if (typeof nonce !== "string" || nonce === "" || claims.nonce !== nonce) return failed("wrong_nonce");
  if (typeof claims.sub !== "string" || claims.sub === "" || claims.sub.length > 255) return failed("no_subject");
  return {
    ok: true,
    subject: claims.sub,
    issuer: claims.iss,
    // Shown to the person so that they can tell accounts apart. Not an identity.
    email: typeof claims.email === "string" && claims.email.length <= 254 && /^[^\s@]+@[^\s@]+$/.test(claims.email) ? claims.email : null,
    expiresAt: claims.exp * 1_000,
  };
}
