// Looks for what must never be in this public repository, in every file git
// keeps and every new file it does not ignore:
//
//     node tools/check-public.mjs
//
// Found: a path of a person's own computer, an email that is not the studio's,
// a word of private-words.txt (kept beside the repository's files and ignored
// by git, because the words are private), a line that looks like a key and a
// link in a document that leads nowhere. It prints where something was found and of
// what kind, never what it was. Without private-words.txt it says so and fails.

import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, posix, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "..");

// Texts of others, copied as their licences ask, with their authors' addresses.
const OF_OTHERS = Object.freeze(["workspace/THIRD-PARTY-NOTICES.txt", "workspace/licences/"]);
// The public repository's own address, which its page and its updates have to name.
const OWN_ADDRESS = new RegExp(`(?<![A-Za-z0-9])${["kahara", "mamm/Conclavier"].join("")}(?![A-Za-z0-9-])`, "g");
const STUDIO_EMAIL = "mcvcgamesdev@gmail.com";
const BINARY = /\.(png|jpe?g|gif|webp|ico|mp4|webm|mov|woff2?|ttf|otf|wav|mp3|ogg|bin|onnx)$/i;
// Names that stand for anybody in the tests and the documents.
const ANYBODY = new Set(["...", "...\u{201d}", "you", "me", "name", "<name>", "person", "someone", "user", "public", "test", "%username%"]);

const KEYS = [
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
  /\bsk-(?:ant-|proj-)?[A-Za-z0-9_-]{32,}/,
  /\bgh[pousr]_[A-Za-z0-9]{30,}/,
  /\bgithub_pat_[A-Za-z0-9_]{40,}/,
  /\bAIza[0-9A-Za-z_-]{35}/,
  /\bAKIA[0-9A-Z]{16}\b/,
  /\bxox[abprs]-[A-Za-z0-9-]{20,}/,
  /\beyJ[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{20,}/,
];

// The alphabet written out is a key somebody made up for a test.
const MADE_UP = /abcdefghijklmnop/i;

const escape = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
export const wordsOf = (text) =>
  text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line !== "" && !line.startsWith("#"));

// What is wrong with one file's text: { line, kind } for each. `names` are
// every path there is, for the links of a Markdown file.
export function lookAt(path, text, { words = [], names = new Set() } = {}) {
  const found = [];
  const others = OF_OTHERS.some((one) => (one.endsWith("/") ? path.startsWith(one) : path === one));
  const private_ = words.map((word) => new RegExp(`(?<![A-Za-z0-9])${escape(word)}(?![A-Za-z0-9])`, "i"));
  text.split(/\r?\n/).forEach((line, index) => {
    const add = (kind) => found.push({ line: index + 1, kind });
    if (KEYS.some((key) => key.test(line)) && !MADE_UP.test(line)) add("looks like a key");
    if (others) return;
    for (const [, name] of line.matchAll(/(?:[A-Za-z]:[\\/]+|\/)(?:Users|home)[\\/]+([^\\/\s"'`,;)]+)/gi)) if (name.length > 2 && !ANYBODY.has(name.toLowerCase()) && !name.includes("$")) add("a folder of somebody's computer");
    // "name:password@host" of an address, and git@host, are no email address.
    for (const [email] of line.matchAll(/(?<![:/A-Za-z0-9._%+-])(?!git@)[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/g)) if (email.toLowerCase() !== STUDIO_EMAIL && !/@(?:[a-z0-9-]+\.)*(?:example|invalid|test)(?:\.(?:com|org|net))?$/i.test(email)) add("an email address");
    const said = line.replace(OWN_ADDRESS, "");
    if (private_.some((word) => word.test(said))) add("a private word");
    if (path.endsWith(".md"))
      for (const [, , target] of line.matchAll(/(\]\(|(?:src|href)=")([^)"#\s]+)/g)) {
        if (/^[a-z][a-z0-9+.-]*:/i.test(target)) continue;
        // The repository's own releases and issues on GitHub, wherever it is.
        if (path === "README.md" && /^\.\.\/\.\.\/(?:releases|issues)\b/.test(target)) continue;
        const to = posix.normalize(posix.join(posix.dirname(path), decodeURIComponent(target)));
        if (!names.has(to) && ![...names].some((name) => name.startsWith(`${to.replace(/\/$/, "")}/`))) add("a link that leads nowhere");
      }
  });
  return found;
}

const git = (...args) => execFileSync("git", ["-C", REPO, ...args], { maxBuffer: 512 * 1024 * 1024, windowsHide: true }).toString("utf8");

export function check(say = console.log) {
  const list = join(REPO, "private-words.txt");
  if (!existsSync(list)) return say("NOT CHECKED  private-words.txt is not here. Put the private names in it, one a line."), false;
  const words = wordsOf(readFileSync(list, "utf8"));
  const names = new Set(git("ls-files", "-z", "--cached", "--others", "--exclude-standard").split("\0").filter((name) => name !== "" && existsSync(join(REPO, name))));
  let found = 0;
  const tell = (path, line, kind) => {
    found += 1;
    if (found <= 80) say(`${path}${line ? `:${line}` : ""}  ${kind}`);
  };
  for (const path of names) {
    const bytes = readFileSync(join(REPO, path));
    const binary = BINARY.test(path);
    const text = binary ? bytes.toString("latin1").replace(/[^\x20-\x7e\n]/g, " ") : bytes.toString("utf8");
    for (const one of lookAt(path, text, { words, names })) if (!binary || one.kind === "a private word" || one.kind.startsWith("a folder")) tell(path, one.line, one.kind);
    if (words.some((word) => path.toLowerCase().includes(word.toLowerCase()))) tell(path, 0, "a private word in its name");
  }
  say(found === 0 ? `CLEAN  ${names.size} files` : `FOUND  ${found} in ${names.size} files. Do not push.`);
  return found === 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) process.exitCode = check() ? 0 : 1;
