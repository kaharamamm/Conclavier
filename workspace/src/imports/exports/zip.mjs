// Reading the files of an export's ZIP, without unpacking it anywhere (H7,
// your own setup, D307). An export is data from another company: its names
// are only names (nothing is written to disk by them), its entries are read
// with a size limit, and only stored or deflated entries are read.
import { closeSync, fstatSync, openSync, readSync } from "node:fs";
import { inflateRawSync } from "node:zlib";

// The most one entry may be, unpacked: a JSON file larger than this is not read.
export const ENTRY_MAX = 400 * 1024 * 1024;
const EOCD = 0x06054b50;
const EOCD64 = 0x06064b50;
const EOCD64_LOCATOR = 0x07064b50;
const CENTRAL = 0x02014b50;
const LOCAL = 0x04034b50;

function readAt(fd, position, length) {
  const buffer = Buffer.alloc(length);
  let done = 0;
  while (done < length) {
    const n = readSync(fd, buffer, done, length - done, position + done);
    if (n === 0) break;
    done += n;
  }
  return done === length ? buffer : buffer.subarray(0, done);
}

const big = (buffer, offset) => {
  const value = buffer.readBigUInt64LE(offset);
  if (value > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error("The ZIP file is larger than can be read.");
  return Number(value);
};

// The entries of a ZIP file: each with its name, sizes and a reader. The file
// stays open until `close`.
export function openZip(path) {
  const fd = openSync(path, "r");
  try {
    const size = fstatSync(fd).size;
    const tailLength = Math.min(size, 65_557);
    const tail = readAt(fd, size - tailLength, tailLength);
    let at = -1;
    for (let i = tail.length - 22; i >= 0; i -= 1) {
      if (tail.readUInt32LE(i) === EOCD) {
        at = i;
        break;
      }
    }
    if (at < 0) throw new Error("This is not a ZIP file.");
    let count = tail.readUInt16LE(at + 10);
    let cdSize = tail.readUInt32LE(at + 12);
    let cdOffset = tail.readUInt32LE(at + 16);
    // ZIP64: the real numbers are in the record the locator points to.
    if (at >= 20 && tail.readUInt32LE(at - 20) === EOCD64_LOCATOR) {
      const record = readAt(fd, big(tail, at - 20 + 8), 56);
      if (record.readUInt32LE(0) === EOCD64) {
        count = big(record, 32);
        cdSize = big(record, 40);
        cdOffset = big(record, 48);
      }
    }
    if (cdOffset + cdSize > size) throw new Error("The ZIP file is not whole.");
    const cd = readAt(fd, cdOffset, cdSize);
    const entries = [];
    let p = 0;
    for (let n = 0; n < count && p + 46 <= cd.length; n += 1) {
      if (cd.readUInt32LE(p) !== CENTRAL) throw new Error("The ZIP file's list of files is damaged.");
      const flags = cd.readUInt16LE(p + 8);
      const method = cd.readUInt16LE(p + 10);
      let packed = cd.readUInt32LE(p + 20);
      let unpacked = cd.readUInt32LE(p + 24);
      const nameLength = cd.readUInt16LE(p + 28);
      const extraLength = cd.readUInt16LE(p + 30);
      const commentLength = cd.readUInt16LE(p + 32);
      let local = cd.readUInt32LE(p + 42);
      const name = cd.subarray(p + 46, p + 46 + nameLength).toString(flags & 0x800 ? "utf8" : "latin1");
      // ZIP64 sizes and offset, in that order, only for the fields that say so.
      let e = p + 46 + nameLength;
      const end = e + extraLength;
      while (e + 4 <= end) {
        const id = cd.readUInt16LE(e);
        const length = cd.readUInt16LE(e + 2);
        if (id === 0x0001) {
          let q = e + 4;
          if (unpacked === 0xffffffff) [unpacked, q] = [big(cd, q), q + 8];
          if (packed === 0xffffffff) [packed, q] = [big(cd, q), q + 8];
          if (local === 0xffffffff) local = big(cd, q);
        }
        e += 4 + length;
      }
      p = end + commentLength;
      if (name.endsWith("/")) continue;
      entries.push({ name, method, packed, unpacked, local, encrypted: (flags & 1) === 1 });
    }
    return {
      entries: entries.map(({ name, unpacked }) => ({ name, size: unpacked })),
      // An entry's bytes, unpacked; refused when too large or not readable.
      read(name, max = ENTRY_MAX) {
        const entry = entries.find((each) => each.name === name);
        if (!entry) throw new Error("That file is not in the ZIP.");
        if (entry.encrypted) throw new Error(`${name} is locked with a password.`);
        if (entry.unpacked > max) throw new Error(`${name} is larger than can be read.`);
        const header = readAt(fd, entry.local, 30);
        if (header.length < 30 || header.readUInt32LE(0) !== LOCAL) throw new Error("The ZIP file is damaged.");
        const start = entry.local + 30 + header.readUInt16LE(26) + header.readUInt16LE(28);
        const data = readAt(fd, start, entry.packed);
        if (entry.method === 0) return data;
        if (entry.method === 8) return inflateRawSync(data, { maxOutputLength: Math.max(1, Math.min(max, entry.unpacked || max)) });
        throw new Error(`${name} is packed in a way that cannot be read.`);
      },
      close: () => closeSync(fd),
    };
  } catch (error) {
    closeSync(fd);
    throw error;
  }
}
