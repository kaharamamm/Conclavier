// Where credentials are kept.
//
// A vault holds one record for each connection that is signed in: who the
// provider said it is, which client was issued, what was granted, and the
// tokens themselves. Tokens are held as Secret values (secret.mjs): a record
// that is logged, serialized or copied to the page shows "[secret]" in their
// place, or nothing.
//
// What every vault promises, whichever one it is:
//
//   - put() replaces a connection's record whole. The access token, the
//     refresh token that came with it, the granted scopes and the expiry are
//     replaced together, never one without the others.
//   - get() returns the record or null. It never returns a copy in which a
//     token is plain text.
//   - remove() leaves nothing of the record behind.
//   - `persistent` says whether a record outlives the program.
//
// THIS VERSION HAS ONE VAULT, AND IT KEEPS NOTHING. createMemoryVault() holds
// records in the memory of the running program. When the program ends they
// are gone, and every connection has to be signed in again. Nothing is
// written to the workspace file, to any other file, or to the system's
// credential store.
//
// A vault that keeps credentials is a later step that needs the owner's
// decision. It is to be built on the operating system's protection for the
// signed-in person (Electron's safeStorage, which on Windows is DPAPI): each
// record encrypted before it touches the disk, written whole to a file of
// its own beside the workspace, readable by the owner only, replaced by
// writing a new file and renaming it, and removed on signing out. It must
// refuse to work where the system offers no such protection, instead of
// falling back to plain text. Tokens never go into the workspace file.

import { isSecret } from "./secret.mjs";

const SECRET_FIELDS = ["accessToken", "refreshToken", "idToken"];

// A record is taken only if every token in it is wrapped. One plain-text
// token is a defect of the caller, and is refused here where it would land.
function checked(record) {
  if (record === null || typeof record !== "object") throw new Error("A credential record is an object.");
  for (const field of SECRET_FIELDS) {
    const value = record[field];
    if (value !== null && value !== undefined && !isSecret(value)) throw new Error(`The ${field} of a credential record is kept as a secret, not as text.`);
  }
  return Object.freeze({ ...record });
}

export function createMemoryVault() {
  const records = new Map();
  return {
    kind: "memory",
    persistent: false,
    put(connectionId, record) {
      records.set(connectionId, checked(record));
    },
    get: (connectionId) => records.get(connectionId) ?? null,
    remove: (connectionId) => records.delete(connectionId),
    ids: () => [...records.keys()],
    clear: () => records.clear(),
  };
}

export { SECRET_FIELDS };
