// What kind of file something is, and whether the workspace can show it.
//
// A file is believed only when its name and its first bytes agree. The type
// that is sent to the page comes from this table, never from the file. A file
// whose name says one thing and whose content says another is kept and listed
// like any other, and is not shown.

const TYPES = [
  // extension, media kind, type, how it is shown, how its first bytes are recognised
  ["png", "image", "image/png", "image", (b) => starts(b, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])],
  ["jpg", "image", "image/jpeg", "image", (b) => starts(b, [0xff, 0xd8, 0xff])],
  ["jpeg", "image", "image/jpeg", "image", (b) => starts(b, [0xff, 0xd8, 0xff])],
  ["gif", "image", "image/gif", "image", (b) => ascii(b, 0, 6) === "GIF87a" || ascii(b, 0, 6) === "GIF89a"],
  ["webp", "image", "image/webp", "image", (b) => ascii(b, 0, 4) === "RIFF" && ascii(b, 8, 4) === "WEBP"],
  ["bmp", "image", "image/bmp", "image", (b) => ascii(b, 0, 2) === "BM"],
  ["svg", "image", "image/svg+xml", "image", (b) => /<svg[\s>]/i.test(text(b))],
  ["wav", "audio", "audio/wav", "audio", (b) => ascii(b, 0, 4) === "RIFF" && ascii(b, 8, 4) === "WAVE"],
  ["mp3", "audio", "audio/mpeg", "audio", (b) => ascii(b, 0, 3) === "ID3" || (b[0] === 0xff && (b[1] & 0xe0) === 0xe0)],
  ["ogg", "audio", "audio/ogg", "audio", (b) => ascii(b, 0, 4) === "OggS"],
  ["oga", "audio", "audio/ogg", "audio", (b) => ascii(b, 0, 4) === "OggS"],
  ["flac", "audio", "audio/flac", "audio", (b) => ascii(b, 0, 4) === "fLaC"],
  ["m4a", "audio", "audio/mp4", "audio", (b) => ascii(b, 4, 4) === "ftyp"],
  ["mp4", "video", "video/mp4", "video", (b) => ascii(b, 4, 4) === "ftyp"],
  ["m4v", "video", "video/mp4", "video", (b) => ascii(b, 4, 4) === "ftyp"],
  ["webm", "video", "video/webm", "video", (b) => starts(b, [0x1a, 0x45, 0xdf, 0xa3])],
  ["pdf", "document", "application/pdf", null, (b) => ascii(b, 0, 5) === "%PDF-"],
  ["txt", "document", "text/plain", "text", isText],
  ["md", "document", "text/markdown", "text", isText],
  ["markdown", "document", "text/markdown", "text", isText],
  ["json", "document", "application/json", "text", isText],
  ["csv", "document", "text/csv", "text", isText],
  ["log", "document", "text/plain", "text", isText],
];

const BY_EXTENSION = new Map(TYPES.map((entry) => [entry[0], entry]));

function starts(bytes, expected) {
  return expected.every((value, index) => bytes[index] === value);
}
function ascii(bytes, from, length) {
  return String.fromCharCode(...bytes.subarray(from, from + length));
}
function text(bytes) {
  return new TextDecoder("utf-8", { fatal: false }).decode(bytes);
}
// Text is whatever decodes as UTF-8 and holds no control characters other
// than tab, line feed, carriage return and form feed.
function isText(bytes) {
  let decoded;
  try {
    // The sample may end in the middle of a character.
    decoded = new TextDecoder("utf-8", { fatal: true }).decode(bytes, { stream: true });
  } catch {
    return false;
  }
  for (let index = 0; index < decoded.length; index += 1) {
    const code = decoded.charCodeAt(index);
    if (code < 0x20 && code !== 0x09 && code !== 0x0a && code !== 0x0d && code !== 0x0c) return false;
  }
  return true;
}

export const extensionOf = (name) => {
  const match = /\.([A-Za-z0-9]{1,10})$/.exec(String(name));
  return match ? match[1].toLowerCase() : "";
};

// How many bytes of a file are looked at.
export const SNIFF_BYTES = 4096;

// `head` is the beginning of the file. Returns the kind of media, the type to
// serve it as, and how the page may show it: "image", "audio", "video",
// "text", or null for a file that is listed and not shown.
export function detectMedia(name, head) {
  const bytes = head instanceof Uint8Array ? head : new Uint8Array(head ?? []);
  const known = BY_EXTENSION.get(extensionOf(name));
  if (!known) return { mediaKind: "other", mime: null, preview: null, confirmed: false, note: "This kind of file is listed and not shown." };
  const [, mediaKind, mime, preview, recognise] = known;
  // An empty file is empty text, and nothing else.
  const matches = bytes.length === 0 ? preview === "text" : recognise(bytes);
  if (!matches) {
    return { mediaKind: "other", mime: null, preview: null, confirmed: false, note: "Its content does not match its name, so it is listed and not shown." };
  }
  return { mediaKind, mime, preview, confirmed: true, note: preview === null ? "This kind of document is listed and not shown inside the app yet." : null };
}

// How a stored file may be shown, from what was recorded when it was linked.
export function previewOf(mediaKind, mime) {
  const known = TYPES.find((entry) => entry[1] === mediaKind && entry[2] === mime);
  return known ? known[3] : null;
}

export function formatBytes(size) {
  if (size === null || size === undefined) return "size not known";
  if (size < 1024) return `${size} B`;
  if (size < 1_048_576) return `${Math.ceil(size / 1024)} KB`;
  if (size < 1_073_741_824) return `${(size / 1_048_576).toFixed(1)} MB`;
  return `${(size / 1_073_741_824).toFixed(2)} GB`;
}
