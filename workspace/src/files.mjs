// Looking at files on this computer, for the workspace's library.
//
// The workspace links to a file where it is; it does not copy it. So what is
// kept about a file has to be enough to notice that it has gone, or that it
// is no longer the file that was linked: its size, the time it was last
// written, and a SHA-256 of its content.
//
// Nothing here chooses a path. A path comes from the person, through the
// system's own file dialog in the main process, never from the page.

import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { open, stat } from "node:fs/promises";
import { basename, resolve } from "node:path";
import { SNIFF_BYTES } from "./domain/media.mjs";

export function hashFile(path) {
  return new Promise((done, fail) => {
    const hash = createHash("sha256");
    const stream = createReadStream(path);
    stream.on("data", (chunk) => hash.update(chunk));
    stream.on("error", fail);
    stream.on("end", () => done(hash.digest("hex")));
  });
}

export async function readHead(path, bytes = SNIFF_BYTES) {
  const handle = await open(path, "r");
  try {
    const buffer = Buffer.alloc(bytes);
    const { bytesRead } = await handle.read(buffer, 0, bytes, 0);
    return new Uint8Array(buffer.buffer, buffer.byteOffset, bytesRead);
  } finally {
    await handle.close();
  }
}

const gone = (error) => error?.code === "ENOENT" || error?.code === "ENOTDIR";

// Everything the workspace records about a file when it is linked.
export async function inspectFile(path) {
  const full = resolve(String(path));
  let info;
  try {
    info = await stat(full);
  } catch (error) {
    return { ok: false, reason: gone(error) ? "missing" : "unreadable", message: gone(error) ? "The file is not there." : `The file could not be read (${error.code ?? error.message}).` };
  }
  if (!info.isFile()) return { ok: false, reason: "not_a_file", message: "That is not a file." };
  try {
    const [sha256, head] = await Promise.all([hashFile(full), readHead(full)]);
    return { ok: true, path: full, name: basename(full), size: info.size, mtimeMs: Math.round(info.mtimeMs), sha256, head };
  } catch (error) {
    return { ok: false, reason: "unreadable", message: `The file could not be read (${error.code ?? error.message}).` };
  }
}

// What has become of a linked file. Its content is read again only when its
// size or its time of writing differs from what was recorded.
export async function probeFile({ path, size, mtimeMs, sha256 }) {
  if (!path) return { status: "never_provided" };
  let info;
  try {
    info = await stat(path);
  } catch (error) {
    return { status: gone(error) ? "missing" : "unreadable" };
  }
  if (!info.isFile()) return { status: "unreadable" };
  const nowMtime = Math.round(info.mtimeMs);
  if (info.size === size && nowMtime === mtimeMs) return { status: "available", size: info.size, mtimeMs: nowMtime };
  try {
    const current = await hashFile(path);
    return { status: current === sha256 ? "available" : "changed", size: info.size, mtimeMs: nowMtime, sha256: current };
  } catch {
    return { status: "unreadable" };
  }
}

export const TEXT_PREVIEW_BYTES = 64 * 1024;

// The beginning of a text file, for showing. It is handed to the page as
// text and put on screen as text.
export async function readTextPreview(path, max = TEXT_PREVIEW_BYTES) {
  const info = await stat(path);
  const head = await readHead(path, Math.min(max, Math.max(info.size, 1)));
  const text = new TextDecoder("utf-8", { fatal: false }).decode(head, { stream: info.size > head.length });
  return { text, shownBytes: head.length, totalBytes: info.size, truncated: info.size > head.length };
}
