// Names of folders and files on the person's disk (H8, D349).

const RESERVED = /^(con|prn|aux|nul|com[0-9\u{b9}\u{b2}\u{b3}]|lpt[0-9\u{b9}\u{b2}\u{b3}])(\.|$)/iu;
// What Windows refuses in a name, and marks that turn or hide the letters around them.
const REFUSED = new RegExp("[<>:\"/\\\\|?*\\u0000-\\u001f\\u007f\\u200b-\\u200f\\u202a-\\u202e\\u2066-\\u2069]", "g");

// A project's or a chat's name as a folder of Windows can have it.
export function folderName(name, fallback = "Untitled") {
  const plain = String(name ?? "").normalize("NFC").replace(REFUSED, " ").replace(/\s+/g, " ").trim();
  const clean = [...plain].slice(0, 60).join("").replace(/[. ]+$/, "").replace(/^[. ]+/, "") || fallback;
  return RESERVED.test(clean) ? `${clean} folder` : clean;
}

// "name", "name (2)", "name (3)" ...: the first that is free.
export function firstFree(name, taken) {
  for (let n = 1; n < 1_000; n += 1) {
    const one = n === 1 ? name : `${name} (${n})`;
    if (!taken(one)) return one;
  }
  throw new Error("There are too many of that name.");
}

function split(path) {
  const at = path.lastIndexOf("/") + 1;
  const file = path.slice(at);
  const dot = file.lastIndexOf(".");
  return { dir: path.slice(0, at), stem: dot > 0 ? file.slice(0, dot) : file, ext: dot > 0 ? file.slice(dot) : "" };
}

// "art/pitch.md" written by Claude, while others wrote it too: "art/pitch (Claude).md".
// A name of Windows has at most 255 letters: the front is cut, never the end.
const fitted = (stem, end) => `${stem.slice(0, Math.max(1, 255 - end.length)).replace(/[\ud800-\udbff]$/, "")}${end}`;

export function versionName(path, who, taken) {
  const { dir, stem, ext } = split(path);
  const by = folderName(who, "another AI");
  for (let n = 1; n < 1_000; n += 1) {
    const one = `${dir}${fitted(stem, ` (${by}${n === 1 ? "" : ` ${n}`})${ext}`)}`;
    if (!taken(one)) return one;
  }
  throw new Error("There are too many versions of that file.");
}

// "art/pitch.md", or "art/pitch (2).md" where that is taken.
export function numberedName(path, taken) {
  if (!taken(path)) return path;
  const { dir, stem, ext } = split(path);
  return `${dir}${firstFree(fitted(stem, `${ext} (999)`).slice(0, -`${ext} (999)`.length), (name) => taken(`${dir}${name}${ext}`))}${ext}`;
}

// What Windows opens to be read or looked at. Anything else may be a program,
// or hold one: it is shown in its folder, and the person opens it there.
const OPENS = new Set("txt md markdown log csv tsv json xml yaml yml toml ini png jpg jpeg webp gif bmp tif tiff ico pdf docx xlsx pptx odt ods odp rtf epub mp3 wav ogg flac m4a opus mp4 webm mov mkv avi ttf otf woff woff2 glb gltf fbx obj blend psd".split(" "));
export const opensSafely = (path) => OPENS.has(split(path).ext.slice(1).toLowerCase());
