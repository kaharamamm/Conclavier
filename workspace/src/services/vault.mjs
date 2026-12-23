// The keys of the person's services (H6, Services), kept between starts.
//
// This is the vault that keeps things, planned with O2-B (src/auth/vault.mjs)
// and approved by the owner on 13 December 2026 for service keys only:
//
//   - each key is encrypted by the system's protection for the signed-in
//     person (Electron's safeStorage, which on Windows is DPAPI) before it
//     touches the disk, and written whole to a file of its own beside the
//     workspace, never into the workspace file;
//   - a file is replaced by writing a new one and renaming it, and removed
//     when the key is forgotten;
//   - where the system offers no such protection, nothing is kept: the vault
//     refuses, it never falls back to plain text;
//   - a key leaves here only as a Secret, revealed where it is put into the
//     one header of the one host its service names (client.mjs).
//
// `protect` is { available(), seal(text) -> Buffer, open(Buffer) -> text }.
// The app gives Electron's; the tests give a stand-in of their own.

import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { isId } from "../store/ids.mjs";
import { Secret } from "../auth/secret.mjs";

export function createKeyVault({ dir, protect = null }) {
  const fileOf = (serviceId) => {
    // A service's key, since D266 a program's, or since D345 an AI's.
    if (!isId(serviceId, "svc") && !isId(serviceId, "prg") && !isId(serviceId, "con")) throw new Error("Not a service.");
    return join(dir, `${serviceId}.key`);
  };
  const usable = () => Boolean(protect) && protect.available() === true;
  return {
    usable,
    has: (serviceId) => existsSync(fileOf(serviceId)),
    // The key, or null. A file that cannot be opened is no key.
    read(serviceId) {
      const file = fileOf(serviceId);
      if (!usable() || !existsSync(file)) return null;
      try {
        const text = protect.open(readFileSync(file));
        return typeof text === "string" && text !== "" ? new Secret(text) : null;
      } catch {
        return null;
      }
    },
    keep(serviceId, key) {
      if (!(key instanceof Secret)) throw new Error("A key is kept only as a Secret.");
      if (!usable()) return { ok: false, message: "This computer cannot protect a key for your account here, so it was not kept." };
      mkdirSync(dir, { recursive: true });
      const file = fileOf(serviceId);
      const next = `${file}.new`;
      writeFileSync(next, protect.seal(key.reveal()), { mode: 0o600 });
      renameSync(next, file);
      return { ok: true };
    },
    remove(serviceId) {
      rmSync(fileOf(serviceId), { force: true });
      rmSync(`${fileOf(serviceId)}.new`, { force: true });
    },
  };
}
