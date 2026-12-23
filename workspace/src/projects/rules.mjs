// How the AIs work in a project (H7, D276, D277): the person's choices for
// one linked project, and what is checked against them.
//
//   - freedom: "free", they change files and run commands in the project's
//     copy without asking; "edits", they change files, and each command is
//     asked of the person; "ask", each change and each command is asked.
//     Whatever it is, a file outside the copy and anything that costs is
//     asked as everywhere.
//   - internet: whether commands in the copy may use the network. They write
//     in the copy only, either way.
//   - bring: "lead", the app brings the copy's work into the person's folder
//     by itself when the lead is done, the project's check passed on exactly
//     that work, and no protected file changed; "me", only the person's press.
//   - protected: files whose change always waits for the person's press.
//   - app (D284, D285): what the project's running app is ("web",
//     "electron", "unity", "none"; null: found from its files), how a web
//     app starts, and whether the person's Unity asks once per run.
//
// Only the person changes these, in the project's folder dialog: no kind of
// the lead's changes (manage/kinds.mjs) names them.

import { APP_KINDS, START_MAX } from "../apps/detect.mjs";

export const FREEDOMS = Object.freeze(["free", "edits", "ask"]);
export const BRINGERS = Object.freeze(["lead", "me"]);
// The files that tell an AI what to do, what runs elsewhere, and keys.
export const DEFAULT_PROTECTED = Object.freeze([".github/workflows/**", "CLAUDE.md", "AGENTS.md", "**/*.pem"]);
export const PROTECTED_MAX = 40;
const PATTERN_MAX = 200;

const parse = (json) => {
  try {
    const value = JSON.parse(json);
    return Array.isArray(value) ? value : null;
  } catch {
    return null;
  }
};

// One pattern as kept: "/" between folders, relative to the project's top.
// Returns null where it is not one.
export function cleanPattern(value) {
  if (typeof value !== "string") return null;
  const text = value.trim().replaceAll("\\", "/").replace(/^(?:\.?\/)+/, "").replace(/\/{2,}/g, "/");
  // eslint-disable-next-line no-control-regex
  if (text === "" || text.length > PATTERN_MAX || /[\u0000-\u001f\u007f:]/.test(text) || text.split("/").includes("..")) return null;
  return text;
}

// The rules of a project's row, read strictly. What is not understood is the
// stricter choice, never the freer one; a row with no list has the defaults.
export function readRules(row) {
  const list = row?.protected_json ? parse(row.protected_json) : null;
  return {
    freedom: FREEDOMS.includes(row?.freedom) ? row.freedom : "ask",
    internet: row?.internet === 1,
    bring: row?.bring === "lead" ? "lead" : "me",
    protected: list === null ? [...DEFAULT_PROTECTED] : list.map(cleanPattern).filter(Boolean).slice(0, PROTECTED_MAX),
    app: { kind: APP_KINDS.includes(row?.app_kind) ? row.app_kind : null, start: typeof row?.app_start === "string" ? row.app_start.slice(0, START_MAX) : "", unityAsk: row?.unity_ask !== 0 },
  };
}

// A pattern as a test of a path: "**" any folders, "*" and "?" within one
// name. One with no "/" is a name, protected in every folder; one that names
// a folder protects everything in it.
function testOf(pattern) {
  const clean = cleanPattern(pattern);
  if (!clean) return () => false;
  const named = clean.replace(/\/$/, "");
  const full = named.includes("/") ? named : `**/${named}`;
  let source = "";
  for (let at = 0; at < full.length; ) {
    if (full.startsWith("**/", at)) {
      source += "(?:[^/]+/)*";
      at += 3;
    } else if (full.startsWith("**", at)) {
      source += ".*";
      at += 2;
    } else {
      const one = full[at];
      source += one === "*" ? "[^/]*" : one === "?" ? "[^/]" : one.replace(/[.+^${}()|[\]\\]/g, "\\$&");
      at += 1;
    }
  }
  // Windows' file names have no case of their own, so neither has a match.
  const test = new RegExp(`^${source}(?:/.*)?$`, "i");
  return (path) => test.test(path);
}

// Which of these paths (relative to the project's top) are protected.
export function protectedAmong(patterns, paths) {
  const tests = patterns.map(testOf);
  return paths.filter((path) => {
    const plain = String(path).replaceAll("\\", "/");
    return tests.some((test) => test(plain));
  });
}

// The goal's first sentence, as a commit's first line: at most 72 characters, cut between words.
export function commitLine(goal) {
  let first = String(goal ?? "").split("\n")[0].trim();
  // What is in brackets is a detail; a sentence ends where the next one starts with a capital.
  const bracket = first.indexOf(" (");
  if (bracket > 20) first = first.slice(0, bracket);
  const sentence = first.split(/(?<=[.!?])\s+(?=[A-Z])/)[0].replace(/[.\s]+$/, "");
  if (sentence.length <= 72) return sentence || "Changes from the team";
  const cut = sentence.slice(0, 72);
  // Better a whole part of it than half of the next one.
  const part = Math.max(...[", ", " if ", " when ", " so ", " and ", " using ", " with ", " which ", " that "].map((word) => cut.lastIndexOf(word)));
  if (part >= 30) return cut.slice(0, part).replace(/[,;:\s]+$/, "");
  return cut.slice(0, Math.max(cut.lastIndexOf(" "), 40)).replace(/(?:[,;:(\s]|\s(?:and|or|in|on|of|to|for|with|from|by|a|an|the))+$/i, "");
}
