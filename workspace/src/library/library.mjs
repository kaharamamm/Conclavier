// The person's shared library (D350): one folder of pictures, sounds, music,
// models, icons and the rest, which every AI looks through before it makes or
// downloads something new, and copies from. Nothing here ever writes in it.
//
// It works with any folder. Where the folder has lists of what is in it (a
// `manifest*.json` with `items`, at the top or one folder down), their names,
// descriptions, tags and licences are what is searched first; the rest is
// found by the names of its files and folders. What a list says may not be
// used, or was replaced, is not offered, and neither is what is kept there to
// study, to decide about or to work with.

import { constants } from "node:fs";
import { copyFile, mkdir, readFile, readdir, realpath, rm, stat, lstat } from "node:fs/promises";
import { basename, dirname, extname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { realOf, within } from "../codex/workspace.mjs";

export const LIBRARY_FILES = 400;
export const LIBRARY_BYTES = 500 * 1024 * 1024;
const MOST_FILES = 300_000;
const FRESH_MS = 5 * 60_000;
const SHOWN = 12;
const MANIFEST_BYTES = 24 * 1024 * 1024;
// Folders of a library that hold no finished work.
const NOT_OFFERED = /^(\..*|references?|work-in-progress|wip|drafts?|review.*|tools|scripts|catalog(ue)?|node_modules|_.*)$/i;
const MANIFEST = /^manifest[\w.-]*\.json$/i;
const LICENCE_FILE = /^(licen[cs]e|credits?|copying|attribution|readme)\b/i;

// What a kind is called in lists and folders of this sort.
export const LIBRARY_KINDS = Object.freeze({
  sound: /sound|sfx|audio(?!.*(voice|music))|jingle|ambien|foley/i,
  music: /music|song|soundtrack/i,
  voice: /voice|narrat|speech/i,
  model: /model|3d/i,
  animation: /animation/i,
  picture: /image|picture|art|illustration|photo|background/i,
  icon: /icon/i,
  ui: /\bui\b|interface|screen-kit|kit/i,
  font: /font/i,
  texture: /texture|material/i,
  effect: /vfx|effect|particle/i,
});

const text = (value, most = 400) => (typeof value === "string" ? value.replace(/\s+/g, " ").trim().slice(0, most) : "");
// "TitleScreen_v2-final" is read as the words it is made of.
const wordsOf = (value) => ` ${String(value ?? "").replace(/([a-z])([A-Z])/g, "$1 $2").toLowerCase().normalize("NFKD").replace(/[\u0300-\u036f]/g, "").replace(/[^\p{L}\p{N}]+/gu, " ").trim()} `;
const LEFT_OUT = new Set(["a", "an", "the", "of", "for", "and", "or", "with", "in", "on", "to", "file", "files", "asset", "assets", "some", "any"]);
const SAME = { sfx: "sound", audio: "sound", image: "picture", pic: "picture", photo: "picture", vfx: "effect", particle: "effect", song: "music", soundtrack: "music" };
// A word asked for, and the forms it is looked for in.
function formsOf(word) {
  const forms = [word];
  if (word.length > 3 && word.endsWith("s") && !word.endsWith("ss")) forms.push(word.slice(0, -1));
  if (word.length > 4 && word.endsWith("es")) forms.push(word.slice(0, -2));
  const base = forms.at(-1);
  for (const [other, main] of Object.entries(SAME)) if (forms.includes(other)) forms.push(main);
    else if (forms.includes(main)) forms.push(other);
  if (base.length > 5 && base.endsWith("ing")) forms.push(base.slice(0, -3));
  return [...new Set(forms)];
}
const slashed = (path) => path.split(sep).join("/");
const sized = (bytes) => (bytes < 1024 ? `${bytes} B` : bytes < 1024 * 1024 ? `${Math.round(bytes / 1024)} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`);

export function createLibrary({ records, refusal = () => null, tell = () => {}, now = Date.now, log = () => {} }) {
  const chosen = () => records.setting("library_root") ?? null;
  let index = null;
  let building = null;

  const offered = (rel) => rel !== "" && !rel.split("/").some((part, at) => (at === 0 ? NOT_OFFERED.test(part) : /^(\.|node_modules$)/.test(part)));

  async function manifestsOf(root) {
    const found = [];
    const look = async (dir) => {
      for (const entry of await readdir(dir, { withFileTypes: true }).catch(() => [])) if (entry.isFile() && MANIFEST.test(entry.name) && !/backup|\bold\b/i.test(entry.name)) found.push(join(dir, entry.name));
    };
    await look(root);
    for (const entry of await readdir(root, { withFileTypes: true })) if (entry.isDirectory() && !entry.name.startsWith(".")) await look(join(root, entry.name));
    return found;
  }

  // Every file that may be offered, by its path in the library. A link is not followed.
  async function filesOf(root) {
    const files = [];
    let more = false;
    const left = [""];
    while (left.length > 0) {
      const batch = left.splice(0, 32);
      const read = await Promise.all(batch.map(async (rel) => ({ rel, entries: await readdir(join(root, rel), { withFileTypes: true }).catch(() => []) })));
      for (const { rel, entries } of read) {
        for (const entry of entries) {
          const path = rel ? `${rel}/${entry.name}` : entry.name;
          if (!offered(path)) continue;
          if (entry.isDirectory()) left.push(path);
          else if (entry.isFile() && rel !== "" && !MANIFEST.test(entry.name) && !/^(readme|thumbs\.db|desktop\.ini)/i.test(entry.name)) {
            if (files.length >= MOST_FILES) more = true;
            else files.push(path);
          }
        }
      }
      if (more) break;
    }
    return { files, more };
  }

  // Where an item of a list is, as paths of the library; null when it is
  // nowhere in it. An item's own files are given from the list's folder.
  function placeOf(root, base, item, known) {
    const given = Array.isArray(item.files) ? item.files.map((file) => (typeof file === "string" ? file : file?.path)) : [item.path];
    const at = [];
    for (const path of given) {
      if (typeof path !== "string" || path.trim() === "") continue;
      const full = isAbsolute(path) ? resolve(path) : resolve(base, path);
      if (!within(root, full)) continue;
      const rel = slashed(relative(root, full));
      if (offered(rel) && known.has(rel.toLowerCase())) at.push(rel);
    }
    return at.length > 0 ? at : null;
  }

  async function build(root) {
    const { files, more } = await filesOf(root);
    // Every file and folder there is, so that a list's item that is gone is not offered.
    const known = new Set();
    for (const file of files) {
      known.add(file.toLowerCase());
      for (let dir = dirname(file); dir !== "." && !known.has(dir.toLowerCase()); dir = dirname(dir)) known.add(dir.toLowerCase());
    }
    const items = [];
    const refused = [];
    for (const manifest of await manifestsOf(root)) {
      let list;
      try {
        if ((await stat(manifest)).size > MANIFEST_BYTES) continue;
        const parsed = JSON.parse((await readFile(manifest, "utf8")).replace(/^\u{feff}/u, ""));
        list = Array.isArray(parsed) ? parsed : parsed?.items;
      } catch (error) {
        log(`a list of the library could not be read: ${basename(manifest)}: ${error?.message ?? error}`);
        continue;
      }
      if (!Array.isArray(list)) continue;
      for (const item of list) {
        if (item === null || typeof item !== "object") continue;
        const at = placeOf(root, dirname(manifest), item, known);
        if (!at) continue;
        const use = text(item.final_use, 40).toLowerCase();
        if (/^not/.test(use) || item.superseded_by || /superseded|replaced|dropped/i.test(text(item.status, 40)) || item.downloaded === false) {
          refused.push(...at.map((path) => path.toLowerCase()));
          continue;
        }
        const ours = !item.licence && Boolean(item.ours_because || item.approved);
        const kind = text(item.category ?? item.kind, 120);
        const title = text(item.title ?? item.name ?? item.id, 160) || basename(at[0]);
        const says = [text(item.what, 600), text(item.description, 600)].filter(Boolean).join(" ");
        const tags = Array.isArray(item.tags) ? item.tags.map((tag) => text(tag, 60)).join(" ") : "";
        items.push({
          title,
          kind,
          says: says || (ours ? promptOf(text(item.source_id, 1_200)) : ""),
          at,
          ours,
          licence: text(item.licence ?? item.license, 200),
          use: ours ? "ours" : /credit/.test(use) ? "credit" : /^allowed/.test(use) ? "allowed" : "unclear",
          credit: text(item.licence_notes, 400),
          by: text(item.author, 120),
          first: text(item.first_game ?? "", 80),
          top: wordsOf(`${title} ${item.id ?? ""}`),
          mid: wordsOf(`${tags} ${kind}`),
          low: wordsOf(`${says} ${ours ? text(item.source_id, 1_200) : ""} ${text(item.notes, 400)} ${at.slice(0, 6).join(" ")}`),
        });
      }
    }
    const blocked = (path) => {
      const lower = path.toLowerCase();
      return refused.some((one) => lower === one || lower.startsWith(`${one}/`));
    };
    return { root, at: now(), items, files: refused.length > 0 ? files.filter((file) => !blocked(file)) : files, more, blocked };
  }
  // A made sound's or picture's request says what it is where nothing else does.
  const promptOf = (source) => (/prompts?:/i.test(source) ? source.slice(source.search(/prompts?:/i)).replace(/^prompts?:\s*/i, "").slice(0, 300) : "");

  // The list of what is there: read when it is first asked for, and again,
  // behind what is already known, when that is a few minutes old.
  async function ready() {
    const root = chosen();
    if (root === null) return null;
    if (index && index.root === root && now() - index.at < FRESH_MS) return index;
    if (!building || building.root !== root) {
      const work = build(root)
        .then((made) => {
          if (chosen() === root) index = made;
          tell();
          return made;
        })
        .finally(() => {
          if (building?.work === work) building = null;
        });
      building = { root, work };
      work.catch((error) => log(`the library could not be read: ${error?.message ?? error}`));
    }
    return index && index.root === root ? index : building.work;
  }

  async function reachable() {
    const root = chosen();
    if (root === null) return null;
    try {
      return (await stat(root)).isDirectory() ? root : null;
    } catch {
      return null;
    }
  }

  // The list's item a path belongs to, for what its licence says.
  const itemOf = (found, path) => {
    const lower = path.toLowerCase();
    let best = null;
    for (const item of found.items) for (const at of item.at) if ((lower === at.toLowerCase() || lower.startsWith(`${at.toLowerCase()}/`) || at.toLowerCase().startsWith(`${lower}/`)) && (best === null || at.length > best.length)) best = { item, length: at.length };
    return best?.item ?? null;
  };
  function useWords(item) {
    if (item === null) return "No licence is on record for it: look for one in its folder, and tell the person before it goes into anything published.";
    if (item.ours) return `The person's own work: free to use${item.first ? `. Made for ${item.first}; its named characters belong to that` : ""}.`;
    const by = [item.licence || "licence not named", item.by && `by ${item.by}`].filter(Boolean).join(", ");
    if (item.use === "credit") return `${by}. It must be credited: ${item.credit || "name its author and licence where the work is published"}`;
    if (item.use === "allowed") return `${by}. Free to use.`;
    return `${by}. Whether it may be used is not clear: ask the person before it goes into anything published.`;
  }

  async function search({ text: asked = "", kind = "" } = {}) {
    if ((await reachable()) === null) return { ok: false, text: "The person's library cannot be reached now. Go on without it, and say so." };
    let found;
    try {
      found = await ready();
    } catch {
      found = null;
    }
    if (!found) return { ok: false, text: "The person's library could not be read now. Go on without it, and say so." };
    const every = [...new Set(wordsOf(asked).trim().split(" ").filter((word) => word !== "" && !LEFT_OUT.has(word)))].slice(0, 12);
    // "heart icon" among the icons is asked as "heart": the kind says the rest.
    const named = Object.hasOwn(LIBRARY_KINDS, kind) ? every.filter((word) => !formsOf(word).includes(kind)) : every;
    const words = named.length > 0 ? named : every;
    if (words.length === 0) return { ok: false, text: "Say in a few words what you look for, such as \u{201c}door creak\u{201d} or \u{201c}low poly tree\u{201d}." };
    const forms = words.map(formsOf);
    const only = Object.hasOwn(LIBRARY_KINDS, kind) ? LIBRARY_KINDS[kind] : null;
    const enough = Math.max(1, Math.ceil(words.length / 2));
    const has = (hay, options) => options.some((form) => hay.includes(` ${form}`));
    const hits = [];
    for (const item of found.items) {
      if (only && !only.test(`${item.kind} ${item.at[0]}`)) continue;
      let matched = 0;
      let score = 0;
      for (const options of forms) {
        const worth = has(item.top, options) ? 6 : has(item.mid, options) ? 4 : has(item.low, options) ? 2 : 0;
        if (worth > 0) matched += 1;
        score += worth;
      }
      if (matched >= enough) hits.push({ item, matched, score: score + (item.ours ? 1 : 0) });
    }
    hits.sort((a, b) => b.matched - a.matched || b.score - a.score || a.item.title.localeCompare(b.item.title));
    // Files no list describes, by the folder they are in; and the files of a
    // described pack that are named like what was asked for.
    const groups = new Map();
    for (const file of found.files) {
      const slash = file.lastIndexOf("/");
      if (LICENCE_FILE.test(file.slice(slash + 1))) continue;
      if (only && !only.test(file)) continue;
      const name = wordsOf(file.slice(slash + 1));
      const path = wordsOf(file.slice(0, slash));
      let matched = 0;
      let inName = 0;
      for (const options of forms) {
        if (has(name, options)) {
          matched += 1;
          inName += 1;
        } else if (has(path, options)) matched += 1;
      }
      if (inName === 0 || matched < enough) continue;
      const dir = file.slice(0, slash);
      const group = groups.get(dir) ?? { dir, files: [], matched: 0, inName: 0 };
      group.files.push(file);
      if (matched > group.matched || (matched === group.matched && inName > group.inName)) Object.assign(group, { matched, inName });
      groups.set(dir, group);
    }
    const listed = new Set(hits.filter((hit) => hit.item.ours).flatMap((hit) => hit.item.at.map((path) => path.toLowerCase())));
    const loose = [...groups.values()].map((group) => ({ ...group, files: group.files.filter((file) => !listed.has(file.toLowerCase())) })).filter((group) => group.files.length > 0).sort((a, b) => b.matched - a.matched || b.inName - a.inName || a.dir.localeCompare(b.dir));
    const shown = hits.slice(0, loose.length > 0 ? SHOWN - 4 : SHOWN);
    const rest = loose.slice(0, SHOWN - shown.length);
    if (shown.length + rest.length === 0) return { ok: true, count: 0, text: `Nothing in the person's library fits \u{201c}${words.join(" ")}\u{201d}${only ? ` among its ${kind} files` : ""}. Try other words once; after that, make it new.` };
    const partly = (matched) => (matched < words.length ? "Fits only part of what you asked. " : "");
    const lines = shown.map(({ item, matched }, at) => {
      const first = item.at.slice(0, 4).join("; ");
      return `${at + 1}. ${item.title} (${item.kind || "no kind given"})\n   ${item.says ? `${item.says.slice(0, 260)}\n   ` : ""}Path: ${first}${item.at.length > 4 ? `; and ${item.at.length - 4} more` : ""}\n   ${partly(matched)}${useWords(item)}`;
    });
    for (const group of rest) lines.push(`${lines.length + 1}. Files in ${group.dir}\n   Path: ${group.files.slice(0, 5).join("; ")}${group.files.length > 5 ? `; and ${group.files.length - 5} more named like this` : ""}\n   ${partly(group.matched)}${useWords(itemOf(found, group.files[0]))}`);
    const total = hits.length + loose.length;
    return { ok: true, count: total, text: `${total === 1 ? "One thing fits" : `${total} things fit`} in the person's library${total > lines.length ? `; the best ${lines.length} are` : ":"}${total > lines.length ? " here:" : ""}\n\n${lines.join("\n")}\n\nCopy one with library_copy and its path. A folder's path copies the whole folder.` };
  }

  // One file or folder of the library, copied into the folder an AI works in.
  // Never over what is there, never out of that folder.
  async function copy({ path = "", to = "", folder }) {
    const root = await reachable();
    if (root === null) return { ok: false, text: "The person's library cannot be reached now." };
    const rel = slashed(relative(root, isAbsolute(path) ? resolve(path) : resolve(root, String(path).replace(/^[\\/]+/, ""))));
    if (rel === "" || rel.startsWith("..") || isAbsolute(rel) || /[:*?"<>|\u0000-\u001f]/.test(rel) || !offered(rel)) return { ok: false, text: "That is not something of the library you can copy. Use a path that library_search gave." };
    let found = null;
    try {
      found = await ready();
    } catch {
      /* said below */
    }
    if (!found) return { ok: false, text: "The person's library could not be read now." };
    if (found.blocked(rel)) return { ok: false, text: "That one may not be used: its licence does not allow it, or a newer one replaced it. Search again." };
    const from = join(root, rel);
    let info;
    try {
      info = await lstat(from);
      if (!within(await realpath(root), await realpath(from)) || info.isSymbolicLink()) return { ok: false, text: "That path leads out of the library, so it is not copied." };
    } catch {
      return { ok: false, text: "Nothing is at that path in the library. Use a path that library_search gave." };
    }
    const target = targetOf(folder, path, to);
    const home = realOf(resolve(folder));
    if (!within(home, realOf(target)) || target === resolve(folder)) return { ok: false, text: "That is outside the folder you work in. Give a path inside it." };
    if (slashed(relative(resolve(folder), target)).split("/").some((part) => /^\.git$/i.test(part))) return { ok: false, text: "Nothing is copied into a repository's own .git folder." };
    // What is copied: every file of a folder, but not what a list refuses.
    const files = [];
    let bytes = 0;
    const gather = async (at, under) => {
      for (const entry of await readdir(at, { withFileTypes: true })) {
        const next = under ? `${under}/${entry.name}` : entry.name;
        if (files.length > LIBRARY_FILES || found.blocked(`${rel}/${next}`)) continue;
        if (entry.isDirectory()) await gather(join(at, entry.name), next);
        else if (entry.isFile()) {
          const size = (await stat(join(at, entry.name))).size;
          files.push({ from: join(at, entry.name), rel: next, size });
          bytes += size;
        }
      }
    };
    try {
      if (info.isDirectory()) await gather(from, "");
      else {
        files.push({ from, rel: "", size: info.size });
        bytes = info.size;
      }
    } catch (error) {
      return { ok: false, text: `It could not be read: ${error?.code ?? "unknown"}.` };
    }
    if (files.length === 0) return { ok: false, text: "That folder has no files to copy." };
    if (files.length > LIBRARY_FILES || bytes > LIBRARY_BYTES) return { ok: false, text: `That is ${files.length > LIBRARY_FILES ? `more than ${LIBRARY_FILES} files` : sized(bytes)}, too much at once. Copy only the files you use.` };
    const made = [];
    try {
      for (const file of files) {
        const into = file.rel ? join(target, file.rel) : target;
        await mkdir(dirname(into), { recursive: true });
        if (!within(home, realOf(into))) throw Object.assign(new Error("outside"), { code: "outside its folder" });
        await copyFile(file.from, into, constants.COPYFILE_EXCL);
        made.push(into);
      }
    } catch (error) {
      for (const path of made) await rm(path, { force: true }).catch(() => {});
      return { ok: false, text: error?.code === "EEXIST" ? "A file is already there, and it is not written over. Copy it under another name with `to`." : `It could not be copied: ${error?.code ?? "unknown"}. Nothing of it was left behind.` };
    }
    const into = slashed(relative(resolve(folder), target));
    return { ok: true, files: files.length, into, from: rel, text: `Copied ${files.length === 1 ? sized(bytes) : `${files.length} files, ${sized(bytes)},`} to ${into}. ${useWords(itemOf(found, rel))}` };
  }

  function choose({ path }) {
    if (path === null) {
      records.tx(() => {
        records.setSetting("library_root", null);
        records.event({ type: "library.none", summary: "Your AIs no longer look in a shared library. Nothing in it was changed." });
      });
      index = null;
      tell();
      return { ok: true, path: null };
    }
    const bad = refusal(path);
    if (bad) return { ok: false, code: "not_allowed", message: bad };
    const root = resolve(path);
    records.tx(() => {
      records.setSetting("library_root", root);
      records.event({ type: "library.chosen", summary: `Every AI looks in ${root} first. It may copy from it, not change it.` });
    });
    index = null;
    ready()?.catch(() => {});
    tell();
    return { ok: true, path: root };
  }

  return {
    choose,
    search,
    copy,
    ready,
    // Whether an AI is told of it: chosen, whatever its drive does now; a
    // search says when it cannot be reached.
    on: () => chosen() !== null,
    view: () => ({ path: chosen(), items: index && index.root === chosen() ? index.items.length : null, files: index && index.root === chosen() ? index.files.length : null }),
  };
}

// Where a copy goes: `to`, or the thing's own name; `to` ending with a slash
// is a folder to put it in. The "may I?" asks about this same path.
export function targetOf(folder, path, to) {
  const name = basename(String(path ?? "").replace(/[\\/]+$/, "")) || "from-library";
  const given = String(to ?? "").trim();
  if (given === "" || given === ".") return resolve(folder, name);
  if (/[\\/]$/.test(given)) return resolve(folder, given, name);
  const full = resolve(folder, given);
  // A folder is meant where a file's copy is given a name with no ending.
  return extname(name) !== "" && extname(full) === "" ? join(full, name) : full;
}
