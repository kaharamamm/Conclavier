// Reading Claude Code's session files (H6, your Claude Code chats, D216).
//
// A session file is one JSON record per line. Most records are Claude Code's
// own bookkeeping; what a person saw in the session is in a few of them: what
// the person typed (also while Claude was busy, as a queued command), each
// part of Claude's replies (its words, its thinking, each tool it used), the
// result of each tool, and a few notes (a compaction, a command, a background
// task that finished, a message from another session). This file says, of one
// record, which of these it holds. It reads nothing from disk and keeps
// nothing: every record, whatever it holds, is also kept whole in the copy of
// the file (copy.mjs).

const REMINDER = /<system-reminder>[\s\S]*?<\/system-reminder>\s*/g;
const INTERRUPTED = /^\[Request interrupted by user[^\]]*\]$/;

// The text of a message's content: a string, or the text blocks of a list.
export function textOf(content) {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .filter((block) => block && typeof block === "object" && block.type === "text" && typeof block.text === "string")
    .map((block) => block.text)
    .join("\n\n");
}

// The pictures of a message's content, as Claude Code kept them.
export function picturesOf(content) {
  if (!Array.isArray(content)) return [];
  const found = [];
  for (const block of content) {
    if (block?.type !== "image") continue;
    const source = block.source;
    if (source?.type === "base64" && typeof source.data === "string" && source.data !== "") found.push({ media: typeof source.media_type === "string" ? source.media_type : "image/png", data: source.data });
  }
  return found;
}

// What Claude Code adds to a person's message for Claude, and nobody typed.
export const withoutReminders = (text) => String(text ?? "").replace(REMINDER, "").trim();

// Claude Code's desktop app wraps what the person pasted in a tag of its own;
// the words are the person's, the tag is not.
const PASTED = /<\/?pasted_content(?:\s[^>]*)?>\n?/g;
export const withoutPasteTags = (text) => String(text ?? "").replace(PASTED, "").trim();

const between = (text, tag) => {
  const match = new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`).exec(text);
  return match ? match[1].trim() : null;
};

// A message of Claude Code's own that came in as the person's: a command the
// person ran, what it printed, a background task's notice.
function machineNote(text) {
  if (text.startsWith("<command-name>") || text.startsWith("<command-message>")) {
    const name = between(text, "command-name") ?? "";
    const args = between(text, "command-args") ?? "";
    return { note: "command", text: `${name}${args ? ` ${args}` : ""}`.trim() || "A command" };
  }
  if (text.startsWith("<local-command-stdout>") || text.startsWith("<local-command-stderr>")) {
    const out = between(text, "local-command-stdout") ?? between(text, "local-command-stderr") ?? "";
    return { note: "output", text: out || "A command printed nothing." };
  }
  if (text.startsWith("<task-notification>")) return taskNote(text);
  return null;
}

// Claude Code writes a notice's words with &gt; and &amp; for > and &.
const ENTITIES = { "&lt;": "<", "&gt;": ">", "&quot;": "\"", "&#39;": "'", "&apos;": "'", "&amp;": "&" };
const unescaped = (text) => String(text ?? "").replace(/&(?:lt|gt|quot|#39|apos|amp);/g, (entity) => ENTITIES[entity]);

function taskNote(text) {
  const summary = between(text, "summary") ?? between(text, "status") ?? text.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
  return { note: "task", text: unescaped(summary) || "A background task ended." };
}

// A message from another Claude Code session, without the tag it came in.
export const peerText = (text) => unescaped(String(text ?? "").replace(/<\/?agent-message(?:\s[^>]*)?>\n?/g, "").trim());
const peerNote = (text) => ({ note: "peer", text: unescaped(String(text ?? "").replace(/<\/?agent-message(?:\s[^>]*)?>\n?/g, "").trim()) });

const at = (record) => (typeof record.timestamp === "string" ? record.timestamp : null);
const uuid = (record) => (typeof record.uuid === "string" ? record.uuid : null);

// What one record holds, as a list of items (most records hold none):
//   { kind: "title", title, from: "custom" | "ai" }
//   { kind: "cwd", cwd }
//   { kind: "person", uuid, at, text, pictures }
//   { kind: "note", uuid, at, note, text }
//   { kind: "reply", uuid, at, model, blocks }      one record of Claude's reply
//   { kind: "results", uuid, at, results }          tools' results, by tool use id
export function itemsOf(record) {
  if (!record || typeof record !== "object") return [];
  const items = [];
  if (typeof record.cwd === "string" && record.cwd !== "") items.push({ kind: "cwd", cwd: record.cwd });
  switch (record.type) {
    case "custom-title":
      if (typeof record.customTitle === "string" && record.customTitle.trim()) items.push({ kind: "title", title: record.customTitle.trim(), from: "custom" });
      break;
    case "ai-title":
      if (typeof record.aiTitle === "string" && record.aiTitle.trim()) items.push({ kind: "title", title: record.aiTitle.trim(), from: "ai" });
      break;
    case "relocated":
      if (typeof record.relocatedCwd === "string" && record.relocatedCwd !== "") items.push({ kind: "cwd", cwd: record.relocatedCwd });
      break;
    case "user":
      items.push(...userItems(record));
      break;
    case "assistant":
      items.push(...assistantItems(record));
      break;
    case "system":
      items.push(...systemItems(record));
      break;
    case "attachment":
      items.push(...attachmentItems(record));
      break;
    default:
      break;
  }
  return items;
}

function userItems(record) {
  const content = record.message?.content;
  if (record.isCompactSummary) return [{ kind: "note", uuid: uuid(record), at: at(record), note: "summary", text: withoutReminders(textOf(content)) }];
  // Claude Code's own messages to Claude: a skill's text, a caveat. Kept in the copy.
  if (record.isMeta) return [];
  const results = Array.isArray(content) ? content.filter((block) => block?.type === "tool_result") : [];
  if (results.length > 0) {
    const items = [
      {
        kind: "results",
        uuid: uuid(record),
        at: at(record),
        results: results.map((block) => ({
          toolUseId: typeof block.tool_use_id === "string" ? block.tool_use_id : null,
          ok: block.is_error !== true,
          text: textOf(block.content),
          pictures: picturesOf(block.content),
        })),
      },
    ];
    // Words that came back beside the results: a stop the person pressed, a hook's words.
    const beside = withoutReminders(textOf(content));
    if (beside) items.push(INTERRUPTED.test(beside) ? { kind: "note", uuid: uuid(record), at: at(record), note: "stopped", text: "You stopped Claude here." } : { kind: "note", uuid: uuid(record), at: at(record), note: "info", text: beside });
    return items;
  }
  const origin = record.origin && typeof record.origin === "object" ? record.origin.kind : null;
  const text = withoutReminders(textOf(content));
  const pictures = picturesOf(content);
  if (origin === "task-notification") return [{ kind: "note", uuid: uuid(record), at: at(record), ...taskNote(text) }];
  if (origin !== null && origin !== "human") return text ? [{ kind: "note", uuid: uuid(record), at: at(record), ...peerNote(text) }] : [];
  if (text === "" && pictures.length === 0) return [];
  if (INTERRUPTED.test(text)) return [{ kind: "note", uuid: uuid(record), at: at(record), note: "stopped", text: "You stopped Claude here." }];
  const machine = machineNote(text);
  if (machine) return [{ kind: "note", uuid: uuid(record), at: at(record), ...machine }];
  return [{ kind: "person", uuid: uuid(record), at: at(record), text: withoutPasteTags(text), pictures }];
}

function assistantItems(record) {
  const message = record.message ?? {};
  const blocks = [];
  for (const block of Array.isArray(message.content) ? message.content : []) {
    if (!block || typeof block !== "object") continue;
    if (block.type === "text" && typeof block.text === "string") blocks.push({ type: "text", text: block.text });
    else if (block.type === "thinking" && typeof block.thinking === "string") blocks.push({ type: "thinking", text: block.thinking });
    else if (block.type === "redacted_thinking") blocks.push({ type: "thinking", text: "" });
    else if (block.type === "tool_use" || block.type === "server_tool_use") blocks.push({ type: "tool_use", id: typeof block.id === "string" ? block.id : null, name: typeof block.name === "string" ? block.name : "a tool", input: block.input && typeof block.input === "object" ? block.input : {} });
    else blocks.push({ type: "other", what: String(block.type ?? "something") });
  }
  if (blocks.length === 0) return [];
  const model = typeof message.model === "string" && message.model !== "<synthetic>" ? message.model : null;
  return [{ kind: "reply", uuid: uuid(record), at: at(record), model, blocks }];
}

function systemItems(record) {
  const content = typeof record.content === "string" ? withoutReminders(record.content) : "";
  switch (record.subtype) {
    case "compact_boundary":
      return [{ kind: "note", uuid: uuid(record), at: at(record), note: "compact", text: "Claude Code made the chat shorter for Claude here, with a summary." }];
    case "away_summary":
      return content ? [{ kind: "note", uuid: uuid(record), at: at(record), note: "away", text: content }] : [];
    case "api_error":
      return [{ kind: "note", uuid: uuid(record), at: at(record), note: "error", text: content || "Claude could not be reached for a moment." }];
    case "informational":
    case "local_command": {
      const machine = content ? machineNote(content) : null;
      return content ? [{ kind: "note", uuid: uuid(record), at: at(record), ...(machine ?? { note: "info", text: content.replace(/<[^>]+>/g, "").trim() }) }] : [];
    }
    default:
      return [];
  }
}

function attachmentItems(record) {
  const attachment = record.attachment ?? {};
  if (attachment.type !== "queued_command") return [];
  const origin = attachment.origin && typeof attachment.origin === "object" ? attachment.origin.kind : null;
  const prompt = attachment.prompt;
  const text = withoutReminders(typeof prompt === "string" ? prompt : textOf(prompt));
  const pictures = typeof prompt === "string" ? [] : picturesOf(prompt);
  if (attachment.commandMode === "task-notification" || origin === "task-notification") return [{ kind: "note", uuid: uuid(record), at: at(record), ...taskNote(text) }];
  if (origin === "human") {
    if (text === "" && pictures.length === 0) return [];
    const machine = machineNote(text);
    return [machine ? { kind: "note", uuid: uuid(record), at: at(record), ...machine } : { kind: "person", uuid: uuid(record), at: at(record), text: withoutPasteTags(text), pictures, queued: true }];
  }
  return text ? [{ kind: "note", uuid: uuid(record), at: at(record), ...peerNote(text) }] : [];
}
