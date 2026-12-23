// What the exports of claude.ai, ChatGPT and the Gemini app hold, read as
// data (H7, your own setup, D307). Nothing written in an export is followed:
// its words become messages and notes, never instructions to this app. Each
// reader takes parsed JSON and gives plain records; unknown shapes give none.
import { cleanNote, looksSecret, NOTE_MAX } from "../../domain/memory.mjs";
import { fingerprint, keptText } from "../../setup/memories.mjs";

export const APPS = Object.freeze({
  claude_ai: { label: "claude.ai", ai: "Claude" },
  chatgpt: { label: "ChatGPT", ai: "ChatGPT" },
  gemini: { label: "the Gemini app", ai: "Gemini" },
  // Codex Desktop's chats on this computer (D309): ChatGPT's models, in Codex.
  codex: { label: "Codex", ai: "ChatGPT", project: "Codex chats" },
});

const text = (value) => (typeof value === "string" ? value : "");
// A time as the export gave it, or null: a time out of range is no time (finding 9).
const when = (value) => {
  let date = null;
  if (typeof value === "number" && Number.isFinite(value)) date = new Date(value * (value < 1e12 ? 1000 : 1));
  else if (typeof value === "string") date = new Date(value);
  return date && !Number.isNaN(date.getTime()) ? date.toISOString() : null;
};
const isList = (value) => Array.isArray(value) && value.length > 0;

const CHATGPT_OTHER = new Set(["user.json", "user_settings.json", "library_files.json", "export_manifest.json", "conversation_asset_file_names.json", "conversation_summaries.json", "ads.json"]);

// Which kind of file this is, by what is in it (the names differ between exports).
export function kindOf(name, json) {
  const base = String(name).split("/").pop().toLowerCase();
  const first = Array.isArray(json) ? json.find((each) => each && typeof each === "object") : null;
  if (first && typeof first.mapping === "object" && first.mapping !== null) return "chatgpt_conversations";
  if (first && Array.isArray(first.chat_messages)) return "claude_conversations";
  if (first && ("conversations_memory" in first || "project_memories" in first)) return "claude_memories";
  if (json && !Array.isArray(json) && typeof json === "object" && ("conversations_memory" in json || "project_memories" in json)) return "claude_memories";
  if (first && typeof first.uuid === "string" && typeof first.name === "string" && ("prompt_template" in first || "docs" in first)) return "claude_projects";
  // Since late 2026 claude.ai gives one file per project, and its memory as files.
  const one = json && !Array.isArray(json) && typeof json === "object" ? json : null;
  if (one && typeof one.uuid === "string" && typeof one.name === "string" && ("prompt_template" in one || "docs" in one)) return "claude_projects";
  if (one && Array.isArray(one.memory_files)) return "claude_memory_files";
  // What an export holds that is not a chat or a memory: left out on purpose.
  if (one && (Array.isArray(one.login_events) || Array.isArray(one.reflections) || Array.isArray(one.artifacts) || Array.isArray(one.claude_profile) || Array.isArray(one.claude_code_cloud))) return "left_out";
  if (first && typeof first.email_address === "string") return "left_out";
  // ChatGPT's group chats: its export marks every message "user", the answers
  // too, so who wrote what is not known and they are not brought in (D334).
  if (one && Array.isArray(one.chats) && base === "group_chats.json") return "group_chats";
  // ChatGPT's own files beside the chats: the account, its settings, and lists of files.
  if (CHATGPT_OTHER.has(base) && !(first && "mapping" in first)) return "left_out";
  if (first && /gemini/i.test(text(first.header)) && typeof first.title === "string" && "time" in first) return "gemini_activity";
  if (Array.isArray(json) && json.length === 0 && /conversations|memories|projects/.test(base)) return "empty";
  return null;
}

// ---- conversations -----------------------------------------------------------------
// A conversation: { app, oid, title, createdAt, projectOid, messages: [{ oid, role, text, at, model }] },
// role "person" or "ai". Only what a person reads in the app: no tool calls,
// no hidden system text.

export function claudeConversations(json) {
  if (!Array.isArray(json)) return [];
  return json
    .filter((c) => c && Array.isArray(c.chat_messages))
    .map((c) => ({
      app: "claude_ai",
      oid: text(c.uuid) || null,
      title: text(c.name).trim() || null,
      createdAt: when(c.created_at),
      projectOid: text(c.project_uuid) || text(c.project?.uuid) || null,
      messages: c.chat_messages
        .map((m) => {
          const parts = Array.isArray(m?.content) ? m.content.filter((part) => part?.type === "text").map((part) => text(part.text)) : [];
          const body = (parts.length ? parts.join("\n\n") : text(m?.text)).trim();
          return { oid: text(m?.uuid) || null, role: m?.sender === "human" ? "person" : m?.sender === "assistant" ? "ai" : null, text: body, at: when(m?.created_at), model: null };
        })
        .filter((m) => m.role && m.text !== ""),
    }))
    .filter((c) => c.oid && c.messages.length > 0);
}

// ChatGPT keeps a tree of messages; the conversation as shown is the branch
// that ends at `current_node`.
export function chatgptConversations(json) {
  if (!Array.isArray(json)) return [];
  const out = [];
  for (const c of json) {
    if (!c || typeof c.mapping !== "object" || c.mapping === null) continue;
    const branch = [];
    const seen = new Set();
    let id = text(c.current_node) || null;
    while (id && c.mapping[id] && !seen.has(id)) {
      seen.add(id);
      branch.push(c.mapping[id]);
      id = c.mapping[id].parent ?? null;
    }
    branch.reverse();
    const messages = [];
    for (const node of branch) {
      const m = node?.message;
      if (!m || m.metadata?.is_visually_hidden_from_conversation) continue;
      const role = m.author?.role === "user" ? "person" : m.author?.role === "assistant" ? "ai" : null;
      if (!role || (role === "ai" && m.recipient && m.recipient !== "all")) continue;
      const type = m.content?.content_type;
      if (type !== "text" && type !== "multimodal_text") continue;
      const body = (Array.isArray(m.content.parts) ? m.content.parts.filter((part) => typeof part === "string") : []).join("\n\n").trim();
      if (body === "") continue;
      messages.push({ oid: text(m.id) || text(node.id) || null, role, text: body, at: when(m.create_time), model: role === "ai" ? text(m.metadata?.model_slug) || null : null });
    }
    const oid = text(c.conversation_id) || text(c.id) || null;
    if (oid && messages.length > 0) out.push({ app: "chatgpt", oid, title: text(c.title).trim() || null, createdAt: when(c.create_time), projectOid: null, archived: c.is_archived === true, messages });
  }
  return out;
}

const stripHtml = (html) =>
  text(html)
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|li|h\d|div)>/gi, "\n")
    .replace(/<[^>]*>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, "&")
    .replace(/\n{3,}/g, "\n\n")
    .trim();

// The day it was for the person, not in Greenwich (D362).
const localDay = (at) => {
  const day = new Date(at);
  return `${day.getFullYear()}-${String(day.getMonth() + 1).padStart(2, "0")}-${String(day.getDate()).padStart(2, "0")}`;
};

// Google keeps the Gemini app's activity as one entry per prompt: each day's
// prompts and answers become one conversation.
export function geminiActivity(json) {
  if (!Array.isArray(json)) return [];
  const days = new Map();
  for (const entry of json) {
    if (!entry || !/gemini/i.test(text(entry.header))) continue;
    const at = when(entry.time);
    const asked = text(entry.title).replace(/^Prompted\s+/i, "").trim();
    if (!at || asked === "") continue;
    const answer = Array.isArray(entry.safeHtmlItem) ? entry.safeHtmlItem.map((item) => stripHtml(item?.html)).join("\n\n").trim() : "";
    const day = localDay(at);
    if (!days.has(day)) days.set(day, []);
    days.get(day).push({ at, asked, answer });
  }
  return [...days.entries()].map(([day, turns]) => {
    turns.sort((a, b) => a.at.localeCompare(b.at));
    const messages = [];
    // A turn's id is its time and words, not its place in the day (finding 5).
    turns.forEach((turn) => {
      const id = `${turn.at}-${fingerprint(turn.asked).slice(0, 12)}`;
      messages.push({ oid: `${id}-q`, role: "person", text: turn.asked, at: turn.at, model: null });
      if (turn.answer) messages.push({ oid: `${id}-a`, role: "ai", text: turn.answer, at: turn.at, model: null });
    });
    return { app: "gemini", oid: `day-${day}`, title: `Gemini, ${day}`, createdAt: turns[0].at, projectOid: null, messages };
  });
}

// ---- projects and memory -------------------------------------------------------------
// claude.ai's projects: their names and the instructions the person gave them.
export function claudeProjects(json) {
  const all = Array.isArray(json) ? json : json && typeof json === "object" ? [json] : [];
  return all
    .filter((p) => p && typeof p.uuid === "string" && typeof p.name === "string" && p.name.trim() !== "")
    .map((p) => ({ oid: p.uuid, name: p.name.trim().slice(0, 120), instructions: keptText(text(p.prompt_template)), docs: Array.isArray(p.docs) ? p.docs.length : 0, starter: p.is_starter_project === true }));
}

// A memory's text as separate notes: each bullet or paragraph, with the
// heading it is under. A line that looks like a secret is left out.
export function notesOfMemory(memoryText) {
  const out = [];
  let heading = "";
  for (const block of text(memoryText).split(/\n\s*\n|\n(?=\s*[-*\u{2022}]\s)/u)) {
    const line = block.trim();
    if (line === "") continue;
    const head = /^(#{1,6}\s+|\*\*)(.+?)(\*\*)?:?$/.exec(line);
    if (head && line.length < 120 && !line.includes("\n")) {
      heading = head[2].replace(/\*\*/g, "").trim();
      continue;
    }
    if (looksSecret(line)) continue;
    const body = cleanNote(line.replace(/^\s*[-*\u{2022}]\s+/u, ""));
    if (body.length < 8) continue;
    out.push({ heading, body: body.length > NOTE_MAX ? `${body.slice(0, NOTE_MAX - 1)}\u{2026}` : body, whole: body.length > NOTE_MAX ? keptText(line) : null });
  }
  return out;
}

// claude.ai's memory: the person's own, and one per project, as memory items
// for the sorting (D307). `projectOf(oid)` gives a Conclavier project or null.
export function claudeMemories(json, projectOf = () => null) {
  const all = Array.isArray(json) ? json : json && typeof json === "object" ? [json] : [];
  const out = [];
  const add = (memoryText, projectOid) => {
    notesOfMemory(memoryText).forEach((note, i) => {
      const words = note.heading ? `${note.heading}: ${note.body}` : note.body;
      const body = cleanNote(words).slice(0, NOTE_MAX);
      out.push({
        source: "claude_export",
        key: `${projectOid ?? "you"}/${i}`,
        // Where a project's memory belongs: its claude.ai project.
        folder: projectOid === null ? null : `claude.ai:${projectOid}`,
        person: projectOid === null,
        projectId: projectOid === null ? null : projectOf(projectOid),
        projectOid,
        kind: projectOid === null ? "about_you" : "fact",
        body,
        fullText: note.whole,
        fingerprint: fingerprint(body),
        writtenAt: null,
        label: projectOid === null ? "claude.ai memory" : "claude.ai project memory",
      });
    });
  };
  for (const entry of all) {
    if (!entry || typeof entry !== "object") continue;
    if (typeof entry.conversations_memory === "string") add(entry.conversations_memory, null);
    if (entry.project_memories && typeof entry.project_memories === "object") {
      for (const [oid, memoryText] of Object.entries(entry.project_memories)) if (typeof memoryText === "string") add(memoryText, oid);
    }
  }
  return out;
}

// claude.ai's memory as files (late 2026): each a header (name, description,
// aliases) and bullets. “profile” is about the person; an “area” belongs to
// the Conclavier project of its name or alias (`projectByName`), else it is
// the person's, its name before each note.
function headerOf(content) {
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(content);
  const fields = {};
  if (match) {
    for (const line of match[1].split(/\r?\n/)) {
      const kv = /^([A-Za-z_]+):\s*(.*)$/.exec(line);
      if (kv) fields[kv[1].toLowerCase()] = kv[2].trim();
    }
  }
  const list = (value) => text(value).replace(/^\[|\]$/g, "").split(",").map((one) => one.trim().replace(/^["']|["']$/g, "")).filter(Boolean);
  return { name: text(fields.name).replace(/^["']|["']$/g, ""), aliases: list(fields.aliases), body: match ? content.slice(match[0].length) : content };
}
export function claudeMemoryFiles(json, projectByName = () => null) {
  const out = [];
  for (const file of Array.isArray(json?.memory_files) ? json.memory_files : []) {
    const path = text(file?.path);
    const content = text(file?.content);
    if (path === "" || content === "") continue;
    const head = headerOf(content);
    const base = path.split("/").pop().replace(/\.md$/i, "");
    const about = /^profile$/i.test(base);
    const area = head.name || base;
    const projectId = about ? null : (projectByName([area, base, ...head.aliases]) ?? null);
    notesOfMemory(head.body).forEach((note, i) => {
      const words = cleanNote(about || projectId ? note.body : `${area}: ${note.body}`).slice(0, NOTE_MAX);
      out.push({
        source: "claude_export",
        key: `${path}/${i}`,
        folder: projectId ? `claude.ai:${path}` : null,
        person: projectId === null,
        projectId,
        kind: about ? "about_you" : "fact",
        body: words,
        fullText: note.whole,
        fingerprint: fingerprint(words),
        writtenAt: when(file.updated_at),
        label: about ? "claude.ai memory" : `claude.ai memory \u{b7} ${area}`.slice(0, 80),
      });
    });
  }
  return out;
}

// What is in a set of JSON files: { conversations, projects, memories(projectOf), counts, unknown }.
export function readExport(files) {
  const conversations = [];
  const projects = [];
  const memoryFiles = [];
  const memoryFilesNew = [];
  const unknown = [];
  const leftOut = [];
  let groupChats = 0;
  for (const { name, json } of files) {
    const kind = kindOf(name, json);
    if (kind === "claude_conversations") conversations.push(...claudeConversations(json));
    else if (kind === "chatgpt_conversations") conversations.push(...chatgptConversations(json));
    else if (kind === "gemini_activity") conversations.push(...geminiActivity(json));
    else if (kind === "claude_projects") projects.push(...claudeProjects(json));
    else if (kind === "claude_memories") memoryFiles.push(json);
    else if (kind === "claude_memory_files") memoryFilesNew.push(json);
    else if (kind === "group_chats") groupChats += json.chats.length;
    else if (kind === "left_out") leftOut.push(name);
    else if (kind !== "empty") unknown.push(name);
  }
  return {
    conversations,
    projects,
    memories: (projectOf, projectByName = () => null) => [...memoryFiles.flatMap((json) => claudeMemories(json, projectOf)), ...memoryFilesNew.flatMap((json) => claudeMemoryFiles(json, projectByName))],
    unknown,
    leftOut,
    groupChats,
  };
}
