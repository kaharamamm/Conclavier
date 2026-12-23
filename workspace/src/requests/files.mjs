// Files that go with a message to an AI (H6). Until now a file attached to a
// message was kept and never handed over; now each AI is given the files it
// can take, in the form it takes them, and nothing else.
//
//   what an AI takes   its adapter says so (`accepts`): pictures, PDFs, text
//                      files, videos, sounds. An adapter that says nothing
//                      takes no files, as before.
//   read when sent     from the file on disk, at the moment the request is
//                      made, and only if it still has the content on record:
//                      a file that changed or went away is refused, never
//                      sent as something else (the standing fingerprint rule)
//   how much           per file and per request, below; the newest message's
//                      files first. A file of the newest message that this AI
//                      cannot take refuses the request, with the reason; an
//                      older one that does not fit is left out and counted.
//                      A text file's words count against the characters one
//                      request may carry (D362)
//   kept out           the bytes are never written to the workspace file, a
//                      request's record or the ledger: the record keeps which
//                      file, its fingerprint and that it was handed over

import { createHash } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import { formatBytes, previewOf } from "../domain/media.mjs";

const MB = 1024 * 1024;
export const FILE_LIMITS = Object.freeze({ image: 5 * MB, pdf: 20 * MB, text: 256 * 1024, video: 20 * MB, audio: 20 * MB, perRequest: 25 * MB, count: 10 });
const PICTURES = new Set(["image/png", "image/jpeg", "image/gif", "image/webp"]);
const KIND_WORDS = { image: "pictures", pdf: "PDFs", text: "text files", video: "videos", audio: "sounds" };

// What a file is, as far as handing it to an AI goes.
export function sendKindOf(asset) {
  if (asset.media_kind === "image" && PICTURES.has(asset.mime)) return "image";
  if (asset.mime === "application/pdf") return "pdf";
  if (previewOf(asset.media_kind, asset.mime) === "text" || asset.mime === "image/svg+xml") return "text";
  if (asset.media_kind === "video") return "video";
  if (asset.media_kind === "audio") return "audio";
  return null;
}

const takes = (accepts, kind) => Boolean(accepts && kind && accepts[kind]);

// The files of the person's messages a request carries, for one AI.
// `messages` are the turns, oldest first, with `id` and `role`. `textRoom` is
// how many characters of text files fit beside them: an older message's file
// that does not fit is left out; the newest message's own are all taken, and
// it is for the caller to make room for them or to refuse.
export function gatherFiles({ db, messages, adapter, aiName, lastMessageId, textRoom = Infinity }) {
  const accepts = adapter?.accepts ?? null;
  const byMessage = new Map();
  const carried = [];
  let notCarried = 0;
  let total = 0;
  let textChars = 0;
  // The newest message's first. Of one that is no longer among the turns (it
  // went into the recap) no file is carried: there is no turn to hold it.
  const ids = messages.filter((message) => message.role === "user" && message.id).map((message) => message.id).reverse();
  for (const messageId of ids.includes(lastMessageId) ? [lastMessageId, ...ids.filter((id) => id !== lastMessageId)] : ids) {
    const rows = db.all("SELECT a.* FROM message_assets m JOIN assets a ON a.id = m.asset_id WHERE m.message_id = ? ORDER BY m.position", messageId);
    const newest = messageId === lastMessageId;
    for (const asset of rows) {
      const kind = sendKindOf(asset);
      const name = asset.display_name;
      const refuse = (why) => ({ ok: false, code: "file_not_sendable", message: `${why} Nothing was sent.` });
      if (!accepts) {
        notCarried += 1;
        continue;
      }
      if (!takes(accepts, kind)) {
        if (newest) return refuse(`${aiName} cannot be given \u{201c}${name}\u{201d} here: it takes ${listKinds(accepts)}${kind ? `, not ${KIND_WORDS[kind]}` : ""}. Remove it, or ask an AI that takes it.`);
        notCarried += 1;
        continue;
      }
      const limit = FILE_LIMITS[kind];
      const size = Number(asset.size_bytes) || 0;
      if (size > limit) {
        if (newest) return refuse(`\u{201c}${name}\u{201d} is ${formatBytes(size)}; ${KIND_WORDS[kind]} may be at most ${formatBytes(limit)} each.`);
        notCarried += 1;
        continue;
      }
      if (carried.length >= FILE_LIMITS.count || total + size > FILE_LIMITS.perRequest) {
        if (newest) return refuse(`One message may carry at most ${FILE_LIMITS.count} files and ${formatBytes(FILE_LIMITS.perRequest)} in all.`);
        notCarried += 1;
        continue;
      }
      const read = readChecked(asset);
      if (!read.ok) {
        if (newest) return refuse(read.message);
        notCarried += 1;
        continue;
      }
      const file = kind === "text" ? { name, kind, mime: asset.mime ?? "text/plain", text: read.bytes.toString("utf8") } : { name, kind, mime: asset.mime, data: read.bytes.toString("base64") };
      const chars = file.text?.length ?? 0;
      if (!newest && chars > 0 && textChars + chars > textRoom) {
        notCarried += 1;
        continue;
      }
      total += read.bytes.length;
      textChars += chars;
      if (!byMessage.has(messageId)) byMessage.set(messageId, []);
      byMessage.get(messageId).push(Object.freeze(file));
      carried.push({ assetId: asset.id, messageId, kind, sha256: read.sha256, bytes: read.bytes.length });
    }
  }
  return { ok: true, byMessage, carried, notCarried, textChars };
}

function listKinds(accepts) {
  const kinds = Object.keys(KIND_WORDS).filter((kind) => accepts[kind]).map((kind) => KIND_WORDS[kind]);
  return kinds.length <= 1 ? (kinds[0] ?? "no files") : `${kinds.slice(0, -1).join(", ")} and ${kinds.at(-1)}`;
}

// The file as it is on disk, if it still has the content on record.
function readChecked(asset) {
  const name = asset.display_name;
  if (!asset.path) return { ok: false, message: `\u{201c}${name}\u{201d} has no file on this computer.` };
  if (asset.status !== "available") return { ok: false, message: `\u{201c}${name}\u{201d} is ${asset.status === "changed" ? "changed since it was linked" : asset.status}. Open it in Files & media first.` };
  let bytes;
  try {
    if (statSync(asset.path).size > FILE_LIMITS.perRequest) return { ok: false, message: `\u{201c}${name}\u{201d} is too large to send.` };
    bytes = readFileSync(asset.path);
  } catch {
    return { ok: false, message: `\u{201c}${name}\u{201d} could not be read where it was linked. Open it in Files & media to find it again.` };
  }
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  if (asset.sha256 && sha256 !== asset.sha256) return { ok: false, message: `\u{201c}${name}\u{201d} has changed since it was linked, so it is not sent as it is now. Open it in Files & media to keep this version.` };
  return { ok: true, bytes, sha256 };
}
