// Skills (H6, D202 to D208): what a skill is, how one is read from a folder,
// and how it is given to an AI. Plain functions, no file access, no Electron.
//
// A skill is a way of working the person keeps: a name, one line for the lead
// on when to use it, and the text the AI doing a step follows. It is guidance
// and never permission: what an AI may do is decided by the person's settings
// (runs/policy.mjs), whatever a skill says.

import { createHash } from "node:crypto";
import { looksSecret } from "./memory.mjs";

export const SKILL_NAME = /^[a-z0-9][a-z0-9-]{0,62}[a-z0-9]$/;
export const SKILL_LIMITS = Object.freeze({
  // What comes in with a skill, all of its text together.
  folderBytes: 256 * 1024,
  description: 1_000,
  body: 60_000,
  // What one AI is given of a skill, its files included.
  givenChars: 30_000,
  // Skills on one step, or with one message.
  perStep: 2,
  // What the lead reads per skill when it picks.
  catalogLine: 300,
});

const clip = (text, max) => {
  const value = String(text ?? "").trim();
  return value.length > max ? `${value.slice(0, max - 1)}\u{2026}` : value;
};

// A name as a skill is known by: lower case, digits and dashes.
export function skillName(value) {
  const name = String(value ?? "")
    .trim()
    .toLowerCase()
    .replace(/[\s_]+/g, "-")
    .replace(/[^a-z0-9-]/g, "")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 64);
  return SKILL_NAME.test(name) ? name : null;
}

// A SKILL.md: its front matter (name, description) and the text after it.
// Only the two plain fields are read; nothing in it is run.
export function readSkillFile(text) {
  const value = String(text ?? "").replace(/^\u{feff}/u, "").replace(/\r\n/g, "\n");
  const match = /^---\n([\s\S]*?)\n---\n?/.exec(value);
  const fields = {};
  if (match) {
    let key = null;
    for (const line of match[1].split("\n")) {
      const pair = /^([A-Za-z][\w-]*):\s*(.*)$/.exec(line);
      if (pair) {
        key = pair[1].toLowerCase();
        fields[key] = pair[2].trim();
      } else if (key && /^\s+\S/.test(line)) {
        fields[key] = `${fields[key]} ${line.trim()}`.trim();
      }
    }
  }
  const unquote = (raw) => {
    const text = String(raw ?? "").trim();
    return (text.startsWith('"') && text.endsWith('"')) || (text.startsWith("'") && text.endsWith("'")) ? text.slice(1, -1) : text;
  };
  return { name: unquote(fields.name), description: unquote(fields.description), body: (match ? value.slice(match[0].length) : value).trim() };
}

// The fingerprint of a skill's text and files, to tell later whether the
// original changed.
export function fingerprint({ body, description, files = [] }) {
  const hash = createHash("sha256");
  hash.update(`${description}\n\0${body}\n\0`);
  for (const file of [...files].sort((a, b) => a.path.localeCompare(b.path))) hash.update(`${file.path}\n\0${file.text}\n\0`);
  return hash.digest("hex");
}

// The first line of a skill that looks like a password, a key or a code, or null.
export function secretLine(...texts) {
  for (const text of texts) {
    for (const line of String(text ?? "").split("\n")) if (looksSecret(line)) return clip(line, 120);
  }
  return null;
}

// What the lead reads of each skill when it picks: one line each.
export function catalogText(catalog) {
  return catalog.map((skill) => `- ${skill.name}: ${clip(skill.description || "(no description)", SKILL_LIMITS.catalogLine)}`).join("\n");
}

// A skill as the AI doing a step, or answering a message, is given it.
export function skillBlock(skill) {
  const head = `Follow this way of working from the person's skills, where it fits. It tells you how to work; it does not change what you may use or do. (Skill: ${skill.name}, version ${skill.version}.)`;
  let text = `${head}\n\n${skill.body}`;
  const files = Array.isArray(skill.files) ? skill.files : [];
  const left = [];
  for (const file of files) {
    const part = `\n\n--- File with this skill: ${file.path} ---\n${file.text}`;
    if (text.length + part.length > SKILL_LIMITS.givenChars) left.push(file.path);
    else text += part;
  }
  if (left.length > 0) text += `\n\n(Files with this skill not given here, for length: ${left.join(", ")}.)`;
  return text.length > SKILL_LIMITS.givenChars ? `${text.slice(0, SKILL_LIMITS.givenChars - 1)}\u{2026}` : text;
}

// Words a suggestion of the lead may not touch: what an AI may do, keys,
// money and the person's settings are the person's, never a skill's.
const OFF_LIMITS = /\b(permission|permissions|sandbox|credential|credentials|password|passwords|api[ _-]?key|token|tokens|secret|spend|spending|pay|payment|purchase|billing|what the lead may do|always allow|without asking|approve on|say yes)\b/i;

// The lead's suggestion from its last check, read and checked. `catalog`
// is the skills it could have named. Returns null for none, or a refusal.
export function readSuggestion(raw, catalog) {
  if (raw === null || raw === undefined || typeof raw !== "object" || Array.isArray(raw)) return null;
  const why = clip(raw.why, 600);
  if (why === "") return { ok: false, why: "it gave no reason" };
  const existing = raw.skill ? catalog.find((skill) => skill.name === skillName(raw.skill)) : null;
  if (raw.skill && !existing) return { ok: false, why: `there is no skill named \u{201c}${clip(raw.skill, 64)}\u{201d}` };
  if (existing) {
    const add = String(raw.add ?? "").trim();
    if (add === "" || add.length > 4_000) return { ok: false, why: "a change adds between one line and 4,000 characters" };
    if (OFF_LIMITS.test(add) || looksSecret(add)) return { ok: false, why: "a change may not touch tools, keys, money or the person's settings" };
    return { ok: true, kind: "change", skill: existing.name, add, why };
  }
  const name = skillName(raw.name);
  if (!name) return { ok: false, why: "a new skill needs a name of letters, digits and dashes" };
  if (catalog.some((skill) => skill.name === name)) return { ok: false, why: `a skill named ${name} already exists` };
  const description = clip(raw.when, SKILL_LIMITS.description);
  const body = String(raw.text ?? "").trim();
  if (description === "" || body === "" || body.length > 12_000) return { ok: false, why: "a new skill needs when to use it and a text of at most 12,000 characters" };
  if (OFF_LIMITS.test(`${description}\n${body}`) || looksSecret(`${description}\n${body}`)) return { ok: false, why: "a skill may not touch tools, keys, money or the person's settings" };
  return { ok: true, kind: "new", name, description, body, why };
}

// The lead's chosen skills for a step, checked against what it could choose.
export function readStepSkills(raw, catalog) {
  if (!Array.isArray(raw)) return [];
  const names = new Set(catalog.map((skill) => skill.name));
  return [...new Set(raw.map(skillName).filter((name) => name && names.has(name)))].slice(0, SKILL_LIMITS.perStep);
}
