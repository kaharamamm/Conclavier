// The person's chats in Codex Desktop (H7, your own setup, D309), read from
// Codex's own folder: only `sessions` and `archived_sessions`, and the
// titles in `session_index.jsonl`. Nothing else of that folder is opened,
// never its sign-in or its secrets. Read on the person's press only.
//
// A chat is a thread the person has in Codex Desktop: one they started, or
// one an agent started for them. Approval reviews, helper threads and
// one-off script runs are not chats and are left out. Of each chat only
// what the person saw: their own words and Codex's answers. The text Codex
// adds to a message by itself (its rules file, the environment) and its
// tool steps and reasoning are left out.
import { closeSync, existsSync, openSync, readdirSync, readFileSync, readSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { linesFrom } from "../claudecode/copy.mjs";

const PERSON_THREADS = new Set(["user", "agent_created_thread"]);
const LINE_MAX = 8 * 1024 * 1024;
// What Codex puts into a person's message by itself.
const ADDED_BY_CODEX = /^(#\s*AGENTS\.md|<(environment_context|codex_internal_context|user_instructions|image|turn_aborted)[\s>])/i;

function filesUnder(dir, out = []) {
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const entry of entries) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) filesUnder(path, out);
    else if (entry.isFile() && entry.name.endsWith(".jsonl")) out.push(path);
  }
  return out;
}

// Every session file, with its size; the titles by thread id.
export function codexSessionFiles(codexHome) {
  if (!codexHome || !existsSync(codexHome)) return [];
  const out = [];
  for (const folder of ["sessions", "archived_sessions"]) {
    for (const path of filesUnder(join(codexHome, folder))) {
      try {
        out.push({ path, rel: relative(codexHome, path).replace(/\\/g, "/"), size: statSync(path).size, archived: folder === "archived_sessions" });
      } catch {
        // gone since it was listed
      }
    }
  }
  // In time order (a file's name starts with when it was begun): a chat kept
  // in several files comes in in the order it was written.
  const begun = (file) => /rollout-([0-9T:-]+)/.exec(file.rel)?.[1] ?? file.rel;
  return out.sort((a, b) => (begun(a) < begun(b) ? -1 : begun(a) > begun(b) ? 1 : 0));
}

export function codexTitles(codexHome) {
  const titles = new Map();
  try {
    for (const raw of readFileSync(join(codexHome, "session_index.jsonl"), "utf8").split("\n")) {
      if (!raw.trim()) continue;
      try {
        const row = JSON.parse(raw);
        if (typeof row?.id === "string" && typeof row.thread_name === "string" && row.thread_name.trim()) titles.set(row.id, row.thread_name.trim().slice(0, 200));
      } catch {
        // a damaged line is skipped
      }
    }
  } catch {
    // no titles: the person's first words are the title
  }
  return titles;
}

// A session's first record, from the start of its file only (for counting).
export function firstRecordOf(path) {
  let fd;
  try {
    fd = openSync(path, "r");
    const buffer = Buffer.alloc(256 * 1024);
    const n = readSync(fd, buffer, 0, buffer.length, 0);
    const line = buffer.subarray(0, n).toString("utf8").split("\n")[0];
    const record = JSON.parse(line);
    return record?.type === "session_meta" ? record.payload ?? null : null;
  } catch {
    return null;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

// Whether a session's first record says it is a person's chat.
export function isPersonThread(meta) {
  return meta?.source === "vscode" && PERSON_THREADS.has(meta.thread_source);
}

// A person's message as they wrote it: Codex's own additions left out, a
// reply to Codex's question kept without its wrapper.
export function personText(content) {
  const parts = [];
  for (const part of Array.isArray(content) ? content : []) {
    if (part?.type !== "input_text" || typeof part.text !== "string") continue;
    const text = part.text.trim();
    if (text === "" || ADDED_BY_CODEX.test(text)) continue;
    parts.push(text.replace(/^<send_user_message_question_reply>\s*([\s\S]*?)\s*<\/send_user_message_question_reply>$/i, "$1"));
  }
  return parts.join("\n\n").trim();
}

// The records of one line: a message of the person or of Codex, the
// model of a turn, or the session's first record.
export function readCodexLine(record, state) {
  const p = record?.payload ?? {};
  if (record?.type === "session_meta") {
    if (!state.meta) state.meta = p;
    return [];
  }
  // A turn that ended: what Codex said along the way of one with no answer.
  if (record?.type === "event_msg" && (p.type === "task_complete" || p.type === "turn_aborted")) {
    state.open = false;
    return flush(state);
  }
  if (record?.type === "turn_context") {
    if (typeof p.model === "string") state.model = p.model;
    return [];
  }
  if (record?.type !== "response_item" || p.type !== "message") return [];
  const at = typeof record.timestamp === "string" ? record.timestamp : null;
  if (p.role === "user") {
    const text = personText(p.content);
    const out = flush(state);
    state.open = true;
    if (text !== "") out.push({ oid: typeof p.id === "string" ? p.id : null, role: "person", text, at, model: null });
    return out;
  }
  if (p.role === "assistant") {
    const text = (Array.isArray(p.content) ? p.content : []).filter((part) => part?.type === "output_text" && typeof part.text === "string").map((part) => part.text).join("\n\n").trim();
    if (text === "") return [];
    // Codex's words along the way are kept only for a turn that ended
    // without an answer; the answer is what the person read at the end.
    if (p.phase === "commentary") {
      state.along.push({ oid: typeof p.id === "string" ? p.id : null, text, at });
      return [];
    }
    state.along = [];
    return [{ oid: typeof p.id === "string" ? p.id : null, role: "ai", text, at, model: state.model ?? null }];
  }
  return [];
}

// The words along the way of a turn that had no answer, as one message.
export function flush(state) {
  if (state.along.length === 0) return [];
  const along = state.along;
  state.along = [];
  return [{ oid: along[0].oid, role: "ai", text: along.map((one) => one.text).join("\n\n"), at: along.at(-1).at, model: state.model ?? null }];
}

// One session from `start`: its first record (read from the start when
// `start` is past it), its messages, and where to read from next time. A
// turn still going at the end is left to be read again from its start.
export async function readCodexSession(path, start = 0, known = null) {
  const state = { meta: known, model: null, along: [], open: false };
  if (!known && start > 0) {
    for await (const { raw } of linesFrom(path, 0)) {
      try {
        readCodexLine(JSON.parse(raw.toString("utf8")), state);
      } catch {
        // a damaged line is skipped
      }
      if (state.meta) break;
    }
  }
  const messages = [];
  let end = start;
  let turnStart = start;
  let turnFirst = 0;
  for await (const { raw, end: after } of linesFrom(path, start)) {
    const lineStart = end;
    end = after;
    if (raw.length > LINE_MAX) continue;
    let record;
    try {
      record = JSON.parse(raw.toString("utf8"));
    } catch {
      continue;
    }
    const wasOpen = state.open;
    const found = readCodexLine(record, state);
    if (!wasOpen && state.open) {
      turnStart = lineStart;
      turnFirst = messages.length;
    }
    messages.push(...found);
    // Not a chat of the person's: nothing more is read.
    if (state.meta && !isPersonThread(state.meta)) return { meta: state.meta, messages: [], end: statSync(path).size, person: false };
  }
  // A turn with no end yet: its messages so far are kept (the person's own
  // words are known by their id), and it is read again from its start.
  if (state.open) {
    const answered = messages.slice(turnFirst).some((m) => m.role === "ai");
    if (!answered) state.along = [];
    return { meta: state.meta, messages, end: turnStart, person: isPersonThread(state.meta) };
  }
  messages.push(...flush(state));
  return { meta: state.meta, messages, end, person: isPersonThread(state.meta) };
}
