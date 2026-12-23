// What this app keeps of Claude Code's files (D218, D219). Claude Code's
// folder is only read: nothing here writes, moves or deletes anything there.
//
// Each picture is kept once, as an image file named by the SHA-256 of its
// bytes. Each of Claude Code's files is kept whole, compressed, with every
// picture in it swapped for a marker that names that file, so that the
// original can be made again from the copy byte for byte (restoreCopy). A
// picture is swapped only where it is written in its one canonical base64
// form, which is what makes the swap exact; anything else stays as it was.

import { createHash } from "node:crypto";
import { closeSync, createReadStream, createWriteStream, existsSync, mkdirSync, openSync, readFileSync, readSync, renameSync, statSync, truncateSync, unlinkSync, writeSync } from "node:fs";
import { dirname, join } from "node:path";
import { pipeline } from "node:stream/promises";
import { createGzip, gunzipSync } from "node:zlib";

const MARK = "@@hermesona-picture:";
const MARK_END = "@@";
const MIN_PICTURE = 64;

// The kinds of picture Claude Code holds, by the first bytes of their base64.
const KINDS = [
  { prefix: "iVBORw0KGgo", ext: "png", mime: "image/png" },
  { prefix: "/9j/", ext: "jpg", mime: "image/jpeg" },
  { prefix: "R0lGOD", ext: "gif", mime: "image/gif" },
  { prefix: "UklGR", ext: "webp", mime: "image/webp" },
];
const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;

export const pictureKind = (data) => (typeof data === "string" && data.length >= MIN_PICTURE ? (KINDS.find((kind) => data.startsWith(kind.prefix)) ?? null) : null);

// Every picture in a parsed record, wherever it is, each once: its base64 as
// it is written there, its bytes, and its fingerprint. Only a picture in its
// canonical base64 form is found.
export function picturesIn(value) {
  const found = new Map();
  const walk = (node, depth) => {
    if (depth > 40 || node === null) return;
    if (typeof node === "string") {
      if (found.has(node)) return;
      const kind = pictureKind(node);
      if (!kind || node.length % 4 !== 0 || !BASE64.test(node)) return;
      const bytes = Buffer.from(node, "base64");
      if (bytes.toString("base64") !== node) return;
      found.set(node, { data: node, bytes, sha256: createHash("sha256").update(bytes).digest("hex"), ext: kind.ext, mime: kind.mime });
      return;
    }
    if (typeof node !== "object") return;
    for (const child of Array.isArray(node) ? node : Object.values(node)) walk(child, depth + 1);
  };
  walk(value, 0);
  return [...found.values()];
}

// The pictures, kept once each under `dir`.
export function createPictureStore(dir) {
  const known = new Set();
  const pathOf = (sha256, ext) => join(dir, sha256.slice(0, 2), `${sha256}.${ext}`);
  return {
    dir,
    pathOf,
    // Keeps a picture if it is not kept yet. Returns where it is.
    put(picture) {
      const path = pathOf(picture.sha256, picture.ext);
      if (known.has(path)) return { path, added: false };
      if (!existsSync(path)) {
        mkdirSync(dirname(path), { recursive: true });
        const part = `${path}.${process.pid}.part`;
        const out = openSync(part, "w");
        try {
          let at = 0;
          while (at < picture.bytes.length) at += writeSyncAll(out, picture.bytes, at);
        } finally {
          closeSync(out);
        }
        renameSync(part, path);
        known.add(path);
        return { path, added: true };
      }
      known.add(path);
      return { path, added: false };
    },
    // The bytes of a kept picture, found by its fingerprint whatever its kind.
    bytesOf(sha256) {
      for (const kind of KINDS) {
        const path = pathOf(sha256, kind.ext);
        if (existsSync(path)) return readFileSync(path);
      }
      return null;
    },
  };
}

function writeSyncAll(fd, buffer, offset) {
  return writeSync(fd, buffer, offset, buffer.length - offset);
}

// One line of the file as it is kept: each picture swapped for its marker.
// A line that already holds the marker's text is kept exactly as it was.
export function strippedLine(raw, pictures) {
  if (pictures.length === 0 || raw.includes(MARK)) return raw;
  let line = raw;
  for (const picture of pictures) {
    const needle = Buffer.from(picture.data, "latin1");
    const marker = Buffer.from(`${MARK}${picture.sha256}${MARK_END}`, "latin1");
    const pieces = [];
    let from = 0;
    for (let at = line.indexOf(needle, from); at !== -1; at = line.indexOf(needle, from)) {
      pieces.push(line.subarray(from, at), marker);
      from = at + needle.length;
    }
    if (pieces.length > 0) {
      pieces.push(line.subarray(from));
      line = Buffer.concat(pieces);
    }
  }
  return line;
}

// The original bytes again, from a kept copy and the pictures.
export function restoreCopy(copyPath, pictures) {
  const kept = gunzipSync(readFileSync(copyPath));
  const mark = Buffer.from(MARK, "latin1");
  const pieces = [];
  let from = 0;
  for (let at = kept.indexOf(mark, from); at !== -1; at = kept.indexOf(mark, from)) {
    const shaStart = at + mark.length;
    const sha256 = kept.subarray(shaStart, shaStart + 64).toString("latin1");
    const end = shaStart + 64;
    const bytes = /^[0-9a-f]{64}$/.test(sha256) && kept.subarray(end, end + MARK_END.length).toString("latin1") === MARK_END ? pictures.bytesOf(sha256) : null;
    if (!bytes) {
      pieces.push(kept.subarray(from, shaStart));
      from = shaStart;
      continue;
    }
    pieces.push(kept.subarray(from, at), Buffer.from(bytes.toString("base64"), "latin1"));
    from = end + MARK_END.length;
  }
  pieces.push(kept.subarray(from));
  return Buffer.concat(pieces);
}

// The lines of a file from byte `start`, each with the byte where the next
// begins. A last line with no line end yet is still being written: it is not
// read now, and is read whole next time.
export async function* linesFrom(path, start = 0) {
  const stream = createReadStream(path, { start, highWaterMark: 1 << 20 });
  let held = Buffer.alloc(0);
  let position = start;
  for await (const chunk of stream) {
    let buffer = held.length ? Buffer.concat([held, chunk]) : chunk;
    let from = 0;
    for (let at = buffer.indexOf(10, from); at !== -1; at = buffer.indexOf(10, from)) {
      const raw = buffer.subarray(from, at);
      position += at - from + 1;
      from = at + 1;
      yield { raw, end: position };
    }
    held = Buffer.from(buffer.subarray(from));
    buffer = null;
  }
}

// The fingerprint of the last bytes read, to see next time that the file
// only grew after them.
export function tailOf(path, end, size = 4096) {
  if (end <= 0) return null;
  const from = Math.max(0, end - size);
  const buffer = Buffer.alloc(end - from);
  const fd = openSync(path, "r");
  try {
    readSync(fd, buffer, 0, buffer.length, from);
  } finally {
    closeSync(fd);
  }
  return createHash("sha256").update(buffer).digest("hex");
}

// A compressed copy, written a pass at a time: what a pass read goes into a
// part file of its own, and is added to the copy only when the pass is kept.
// Each pass is one gzip member; members one after another are one gzip file.
export function createCopyPass(copyPath) {
  mkdirSync(dirname(copyPath), { recursive: true });
  const part = `${copyPath}.${process.pid}.part`;
  const gzip = createGzip({ level: 6 });
  const out = createWriteStream(part);
  const done = pipeline(gzip, out);
  let failed = null;
  done.catch((error) => {
    failed = error;
  });
  return {
    write(line) {
      gzip.write(line);
      gzip.write("\n");
    },
    // Waits until what was written has gone to the part file.
    async finish() {
      gzip.end();
      await done;
      if (failed) throw failed;
      return statSync(part).size;
    },
    // Adds the part to the copy, after cutting the copy back to `keptSize`:
    // whatever a pass that was not kept added is taken out again.
    async keep(keptSize) {
      if (existsSync(copyPath)) {
        if (statSync(copyPath).size > keptSize) truncateSync(copyPath, keptSize);
        await pipeline(createReadStream(part), createWriteStream(copyPath, { flags: "a" }));
        unlinkSync(part);
      } else {
        renameSync(part, copyPath);
      }
      return statSync(copyPath).size;
    },
    drop() {
      try {
        gzip.destroy();
        out.destroy();
        if (existsSync(part)) unlinkSync(part);
      } catch {
        // nothing to drop
      }
    },
  };
}

// A whole file kept as it is, compressed (a helper's settings, a saved
// result, a title file). Written aside first, then put in place.
export async function copyWhole(source, copyPath) {
  mkdirSync(dirname(copyPath), { recursive: true });
  const part = `${copyPath}.${process.pid}.part`;
  await pipeline(createReadStream(source), createGzip({ level: 6 }), createWriteStream(part));
  renameSync(part, copyPath);
  return statSync(copyPath).size;
}
