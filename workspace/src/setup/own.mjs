// The person's own setup of each AI, used live (H7, bringing in your own
// setup, D304, D305; the approved page design/h7-own-setup/, screens A to C).
//
// What holds:
//
//   - Each AI starts with its own rules file, skills, plugins, servers and
//     connectors, read where its own program keeps them, each time it starts.
//     Nothing of them is copied into Conclavier, so nothing goes stale.
//   - A plugin or a server is used only after the person's yes, once, in
//     Settings › Your setup: one that is new, or kept off, is turned off by
//     name where the AI is started (claude/program.ts). One yes covers every
//     AI that has a server of the same name. Skills and rules files are
//     guidance and are on from the start.
//   - Even with a yes, every use of one of their tools is asked of this app
//     first: a tool that only reads runs, any other asks the person on a card
//     in the chat with what it sends shown whole (chat/tools.mjs).
//   - For the page, only names and counts are read: never a server's
//     settings, a plugin's files or a key.
//   - Claude Code reads its own rules file and skills itself. ChatGPT and
//     Gemini are handed theirs when they start (D305, piece 2): the text of
//     AGENTS.md or GEMINI.md, and the list of their skills, each read whole
//     through the app's read_skill only when the AI wants it. Their programs'
//     sandboxes cannot reach the files where their own apps keep them, so
//     nothing is copied anywhere: each is read where it is, at that moment.
//     A line that looks like a secret is never handed over (D221), and a
//     skill with one is left out, as a skill brought in is (D202).

import { existsSync, lstatSync, readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { join, relative, isAbsolute, sep } from "node:path";
import { looksSecret } from "../domain/memory.mjs";
import { InputError } from "../domain/validate.mjs";
import { newId } from "../store/ids.mjs";

export const AIS = Object.freeze(["claude", "codex", "gemini"]);
const NAME = /^[A-Za-z0-9][A-Za-z0-9 ._:@\/-]{0,119}$/;

const readJson = (path) => {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return null;
  }
};
const linesOf = (path) => {
  try {
    return statSync(path).isFile() ? readFileSync(path, "utf8").split(/\r?\n/).filter((line) => line.trim() !== "").length : 0;
  } catch {
    return 0;
  }
};
const foldersIn = (path) => {
  try {
    return readdirSync(path, { withFileTypes: true }).filter((entry) => (entry.isDirectory() || (entry.isSymbolicLink() && isFolder(join(path, entry.name)))) && !entry.name.startsWith(".")).map((entry) => entry.name);
  } catch {
    return [];
  }
};
function isFolder(path) {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}
const named = (list) => [...new Set(list.filter((name) => typeof name === "string" && NAME.test(name)))].sort();

// The sections of a TOML file this needs: [plugins."x"] with enabled, and
// [mcp_servers.x]. No value but `enabled` is read.
export function codexSections(text) {
  const plugins = new Map();
  const servers = new Set();
  let current = null;
  for (const raw of String(text).split(/\r?\n/)) {
    const line = raw.trim();
    const header = /^\[([^\]]+)\]$/.exec(line);
    if (header) {
      const parts = header[1].match(/"[^"]*"|[^.]+/g)?.map((part) => part.replace(/^"|"$/g, "").trim()) ?? [];
      current = null;
      if (parts[0] === "plugins" && parts.length === 2) {
        current = { plugin: parts[1] };
        if (!plugins.has(parts[1])) plugins.set(parts[1], true);
      } else if (parts[0] === "mcp_servers" && parts.length >= 2) servers.add(parts[1]);
      continue;
    }
    const enabled = /^enabled\s*=\s*(true|false)\b/.exec(line);
    if (enabled && current?.plugin) plugins.set(current.plugin, enabled[1] === "true");
  }
  return { plugins: named([...plugins].filter(([, on]) => on).map(([name]) => name)), servers: named([...servers]) };
}

// What each AI's own program has, by name, from this computer's files.
// `home` is the person's home folder; only main.mjs gives the real one.
export function readOwnSetup(home) {
  const claudeDir = join(home, ".claude");
  const settings = readJson(join(claudeDir, "settings.json")) ?? {};
  const installed = readJson(join(claudeDir, "plugins", "installed_plugins.json"));
  const enabled = Object.entries(settings.enabledPlugins ?? {}).filter(([, on]) => on === true).map(([id]) => id);
  const known = installed ? Object.keys(installed.plugins ?? installed) : [];
  const claudeJson = readJson(join(home, ".claude.json")) ?? {};
  const codexDir = join(home, ".codex");
  let codex = { plugins: [], servers: [] };
  try {
    codex = codexSections(readFileSync(join(codexDir, "config.toml"), "utf8"));
  } catch {}
  const geminiDir = join(home, ".gemini");
  const gemini = readJson(join(geminiDir, "settings.json")) ?? {};
  return {
    claude: {
      found: existsSync(claudeDir),
      rules: linesOf(join(claudeDir, "CLAUDE.md")),
      skills: foldersIn(join(claudeDir, "skills")).length,
      plugins: named(enabled.filter((id) => known.includes(id) || id.includes("@"))),
      servers: named(Object.keys(claudeJson.mcpServers ?? {})),
      connectors: settings.disableClaudeAiConnectors === true ? "off" : "account",
    },
    codex: {
      found: existsSync(codexDir),
      rules: linesOf(join(codexDir, "AGENTS.md")),
      skills: foldersIn(join(codexDir, "skills")).length + foldersIn(join(home, ".agents", "skills")).length,
      plugins: codex.plugins,
      servers: codex.servers,
      connectors: "account",
    },
    gemini: {
      found: existsSync(geminiDir),
      rules: linesOf(join(geminiDir, "GEMINI.md")),
      skills: foldersIn(join(geminiDir, "skills")).length,
      plugins: named(foldersIn(join(geminiDir, "extensions"))),
      servers: named(Object.keys(gemini.mcpServers ?? {})),
      connectors: "none",
    },
  };
}

// ---- what ChatGPT and Gemini are handed (D305, piece 2) --------------------------------------
const RULES_FILE = { codex: [".codex", "AGENTS.md"], gemini: [".gemini", "GEMINI.md"] };
const MOST_RULES = 32 * 1024;
const MOST_SKILL_FILE = 256 * 1024;
const MOST_SKILLS = 60;
const SKILL_NAME = /^[A-Za-z0-9][A-Za-z0-9 ._:-]{0,79}$/;

// A rules file's text, without the lines that look like a secret; null when
// there is none.
export function rulesTextOf(home, ai) {
  const where = RULES_FILE[ai];
  if (!home || !where) return null;
  let text;
  try {
    const path = join(home, ...where);
    if (!statSync(path).isFile()) return null;
    text = readFileSync(path, "utf8").slice(0, MOST_RULES);
  } catch {
    return null;
  }
  const kept = text.split(/\r?\n/).filter((line) => !looksSecret(line)).join("\n").trim();
  return kept === "" ? null : kept;
}

// Another AI's rules file or skills folder that the person's rules file
// points to (D321): the owner's AGENTS.md and GEMINI.md say "read
// C:\Users\...\.claude\CLAUDE.md first", which their sandboxes cannot reach, so
// they read nothing of it. Only these places, written as a full path or from
// the home folder (~, %USERPROFILE%, $HOME); anything else is not followed.
const POINTABLE_RULES = Object.freeze({ claude: [".claude", "CLAUDE.md"], codex: [".codex", "AGENTS.md"], gemini: [".gemini", "GEMINI.md"] });
const POINTABLE_SKILLS = Object.freeze({ claude: [".claude", "skills"], codex: [".codex", "skills"], gemini: [".gemini", "skills"] });
export function pointsTo(text, home, parts) {
  if (!text || !home) return false;
  const said = String(text).toLowerCase().replace(/\\/g, "/");
  const tail = parts.join("/").toLowerCase();
  const full = join(home, ...parts).toLowerCase().replace(/\\/g, "/");
  return [full, `~/${tail}`, `%userprofile%/${tail}`, `$home/${tail}`, `$env:userprofile/${tail}`].some((form) => said.includes(form));
}
// What the AI is told before a rules file read for it. Waits for the owner's approval (D321).
export const POINTED_RULES_HEAD = (path) => `Your rules file above asks you to read ${path}. Your sandbox cannot open it, so Conclavier read it for you, and it follows here whole. Do not try to open it yourself.`;
// The rules file's text with every rules file it points to, read here (D321).
export function rulesHandedOf(home, ai) {
  const own = rulesTextOf(home, ai);
  if (own === null) return null;
  const parts = [own];
  for (const [other, where] of Object.entries(POINTABLE_RULES)) {
    if (other === ai || !pointsTo(own, home, where)) continue;
    let text = null;
    try {
      const path = join(home, ...where);
      if (statSync(path).isFile()) text = readFileSync(path, "utf8").slice(0, MOST_RULES).split(/\r?\n/).filter((line) => !looksSecret(line)).join("\n").trim() || null;
    } catch {}
    if (text) parts.push(`${POINTED_RULES_HEAD(join(home, ...where))}\n\n${text}`);
  }
  return parts.join("\n\n");
}
// The other AIs' skills folders the rules file points to (D321).
export function pointedSkillDirs(home, ai) {
  const own = rulesTextOf(home, ai);
  return Object.entries(POINTABLE_SKILLS).filter(([other, where]) => other !== ai && pointsTo(own, home, where)).map(([, where]) => join(home, ...where));
}

// A skill's name and description, from the head of its SKILL.md.
function headOf(text) {
  const head = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text);
  const field = (name) => {
    const match = head ? new RegExp(`^${name}:\\s*(.+)$`, "m").exec(head[1]) : null;
    return match ? match[1].trim().replace(/^["']|["']$/g, "") : "";
  };
  return { name: field("name"), description: field("description") };
}

// A plugin's folder in Codex's own cache: <marketplace>/<plugin>/<newest version>.
function codexPluginFolder(home, id) {
  const [plugin, market] = String(id).split("@");
  if (!plugin || !market || /[\\/.]{2}|[\\/]/.test(plugin + market)) return null;
  const base = join(home, ".codex", "plugins", "cache", market, plugin);
  const versions = foldersIn(base).sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
  return versions.length ? join(base, versions.at(-1)) : null;
}

// The skills an AI has in its own app, each { name, description, folder,
// from }: its own skills folder, and the skills of its plugins the person
// said yes to (`pluginsOn`). A skill whose SKILL.md has a secret-looking
// line, or that is not a plain folder, is left out.
export function skillsOf(home, ai, pluginsOn = []) {
  if (!home) return [];
  const roots = [];
  if (ai === "codex") {
    roots.push({ dir: join(home, ".codex", "skills"), from: "yours" });
    for (const id of pluginsOn) {
      const folder = codexPluginFolder(home, id);
      if (folder) roots.push({ dir: join(folder, "skills"), from: id.split("@")[0] });
    }
  } else if (ai === "gemini") roots.push({ dir: join(home, ".gemini", "skills"), from: "yours" });
  // Where its rules file points to another AI's skills, those too, after its
  // own: a name it already has stays its own (D321).
  if (ai === "codex" || ai === "gemini") for (const dir of pointedSkillDirs(home, ai)) roots.push({ dir, from: "yours" });
  const found = new Map();
  for (const root of roots) {
    for (const entry of foldersIn(root.dir)) {
      if (found.size >= MOST_SKILLS) break;
      try {
        // A skill folder may be a link to where the person keeps it; its
        // files are then read only from inside the folder it leads to.
        const folder = realpathSync(join(root.dir, entry));
        const file = join(folder, "SKILL.md");
        if (!lstatSync(file).isFile() || statSync(file).size > MOST_SKILL_FILE) continue;
        const text = readFileSync(file, "utf8");
        if (text.split(/\r?\n/).some((line) => looksSecret(line))) continue;
        const head = headOf(text);
        const name = (head.name || entry).slice(0, 80);
        const key = root.from === "yours" ? name : `${root.from}:${name}`;
        if (!SKILL_NAME.test(key) || found.has(key.toLowerCase())) continue;
        found.set(key.toLowerCase(), { name: key, description: head.description.slice(0, 300), folder, from: root.from });
      } catch {}
    }
  }
  return [...found.values()];
}

// One file of a skill, read whole for the AI that asked: SKILL.md, or a
// file of the skill's folder by its path there. Never a path outside it, a
// link, a large file, or one with a secret-looking line.
export function readSkillFile(skill, file = "SKILL.md") {
  const asked = String(file || "SKILL.md").replace(/\\/g, "/");
  if (isAbsolute(asked) || asked.split("/").includes("..")) return { ok: false, text: "Only a file inside the skill's own folder can be read." };
  const path = join(skill.folder, ...asked.split("/"));
  try {
    const real = realpathSync(path);
    const rel = relative(realpathSync(skill.folder), real);
    if (rel === "" || rel.startsWith("..") || isAbsolute(rel)) return { ok: false, text: "Only a file inside the skill's own folder can be read." };
    if (lstatSync(path).isSymbolicLink() || !statSync(real).isFile()) return { ok: false, text: `${asked} is not a file of the skill ${skill.name}.` };
    if (statSync(real).size > MOST_SKILL_FILE) return { ok: false, text: `${asked} is too large to read here.` };
    const text = readFileSync(real, "utf8");
    if (text.split(/\r?\n/).some((line) => looksSecret(line))) return { ok: false, text: `${asked} has a line that looks like a secret, so it is not read here.` };
    const others = asked === "SKILL.md" ? filesIn(skill.folder).filter((one) => one !== "SKILL.md") : [];
    return { ok: true, text: `${text}${others.length ? `\n\n[Other files of this skill, read with read_skill and their path: ${others.join(", ")}]` : ""}` };
  } catch {
    return { ok: false, text: `The skill ${skill.name} has no file ${asked}.` };
  }
}

function filesIn(folder, prefix = "", out = []) {
  if (out.length >= 80) return out;
  let entries = [];
  try {
    entries = readdirSync(folder, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const entry of entries) {
    if (entry.name.startsWith(".") || entry.isSymbolicLink()) continue;
    const shown = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) filesIn(join(folder, entry.name), shown, out);
    else if (entry.isFile()) out.push(shown);
    if (out.length >= 80) break;
  }
  return out;
}

// The servers an AI's own app starts, as Conclavier's programs would be given
// them: { name, command, args, settings } from Codex's config.toml (only a
// command and its arguments; no other value is read). Claude Code's are read
// by programs/claudecode.mjs.
export function codexServerCommands(text) {
  const out = new Map();
  let current = null;
  const value = (raw) => {
    const trimmed = raw.trim();
    if (/^"(?:[^"\\]|\\.)*"$/.test(trimmed)) return JSON.parse(trimmed);
    if (/^'[^']*'$/.test(trimmed)) return trimmed.slice(1, -1);
    if (/^\[.*\]$/.test(trimmed)) {
      const items = trimmed.slice(1, -1).match(/"(?:[^"\\]|\\.)*"|'[^']*'/g) ?? [];
      return items.map((item) => (item.startsWith('"') ? JSON.parse(item) : item.slice(1, -1)));
    }
    return undefined;
  };
  for (const raw of String(text).split(/\r?\n/)) {
    const line = raw.trim();
    const header = /^\[([^\]]+)\]$/.exec(line);
    if (header) {
      const parts = header[1].match(/"[^"]*"|[^.]+/g)?.map((part) => part.replace(/^"|"$/g, "").trim()) ?? [];
      current = parts[0] === "mcp_servers" && parts.length === 2 ? parts[1] : null;
      if (current && !out.has(current)) out.set(current, { name: current, command: null, args: [] });
      continue;
    }
    if (!current) continue;
    const pair = /^(command|args)\s*=\s*(.+)$/.exec(line);
    if (!pair) continue;
    const read = value(pair[2]);
    if (pair[1] === "command" && typeof read === "string") out.get(current).command = read;
    if (pair[1] === "args" && Array.isArray(read)) out.get(current).args = read;
  }
  return [...out.values()].filter((one) => one.command && NAME.test(one.name));
}

// The server a tool of Claude Code's belongs to: mcp__<server>__<tool>.
export function serverOfTool(tool) {
  const match = /^mcp__([^_]+(?:_[^_]+)*?)__(.+)$/.exec(String(tool));
  return match ? { server: match[1], tool: match[2] } : null;
}

// Claude Code names a server's tools with the server's name made safe:
// every character that is not a letter, digit, "_" or "-" becomes "_".
export const toolPrefixOf = (server) => String(server).replace(/[^A-Za-z0-9_-]/g, "_");

// A tool that only reads, by its name: it runs without asking (D305). Any
// other tool of the person's own servers asks them first.
const READ_WORDS = new Set(["get", "list", "read", "search", "find", "look", "view", "show", "describe", "check", "fetch", "query", "count", "inspect", "status", "whoami", "explain", "guide", "info"]);
const CHANGE_WORDS = new Set(["create", "delete", "remove", "update", "edit", "write", "set", "add", "send", "post", "publish", "upload", "generate", "execute", "exec", "run", "install", "import", "export", "buy", "pay", "charge", "deploy", "move", "rename", "save", "render", "make", "clone", "merge", "cancel", "rig", "texture", "remesh", "retarget", "upscale", "segment", "complete", "copy", "split", "mark", "link", "illustrate", "transcribe", "design", "outbound", "call", "submit", "attach", "detach", "erase", "duplicate", "publish", "resolve", "restore", "record", "disable", "enable", "reply", "pin", "unpin", "watch", "archive", "crawl", "scrape", "enrich", "estimate", "run"]);
const wordsOfTool = (tool) => String(tool).toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
export const onlyReads = (tool) => {
  const words = wordsOfTool(tool);
  return words.some((word) => READ_WORDS.has(word)) && !words.some((word) => CHANGE_WORDS.has(word));
};

export function createOwnSetupBook({ db, records, home = null, read = readOwnSetup }) {
  const rows = () => db.all("SELECT * FROM own_setup_items ORDER BY kind, name");
  const rowOf = (kind, name) => db.get("SELECT * FROM own_setup_items WHERE kind = ? AND name = ?", kind, name);
  const aisOf = (row) => {
    try {
      return JSON.parse(row.ais_json);
    } catch {
      return [];
    }
  };

  // A plugin or server an AI has: on record as waiting the first time, with
  // a line in the ledger. Seeing it again only adds the AI and the time.
  function see({ ai, kind, name, label = null }) {
    if (!AIS.includes(ai) || !["plugin", "server"].includes(kind) || !NAME.test(String(name))) return null;
    const at = records.iso();
    const row = rowOf(kind, name);
    if (row) {
      const ais = aisOf(row);
      if (!ais.includes(ai) || row.last_seen_at.slice(0, 10) !== at.slice(0, 10)) records.update("own_setup_items", row.id, { ais_json: JSON.stringify([...new Set([...ais, ai])].sort()), last_seen_at: at });
      return row.state;
    }
    const shown = String(label ?? name).slice(0, 120);
    records.tx(() => {
      records.insert("own_setup_items", { id: newId("own"), kind, name, label: shown, ais_json: JSON.stringify([ai]), state: "waiting", first_seen_at: at, last_seen_at: at, decided_at: null });
      records.event({ type: "own_setup.seen", summary: `Your ${kind === "plugin" ? "plugin" : "server"} ${shown} was found in ${aiName(ai)}\u{2019}s own setup. It waits for your yes in Settings \u{203a} Your setup.`, data: { ai, kind, name } });
    });
    return "waiting";
  }

  // Everything each AI's own program has now, on record.
  function refresh() {
    if (!home) return null;
    const found = read(home);
    for (const ai of AIS) {
      for (const name of found[ai].plugins) see({ ai, kind: "plugin", name, label: name.split("@")[0] });
      for (const name of found[ai].servers) see({ ai, kind: "server", name });
    }
    return found;
  }

  // The person's press: Use it, or Keep it off.
  function decide({ id, state }) {
    if (!["on", "off"].includes(state)) throw new InputError("That is not a choice for a plugin or server.");
    const row = db.get("SELECT * FROM own_setup_items WHERE id = ?", id);
    if (!row) throw new InputError("That plugin or server is not on record.");
    if (row.state === state) return { ok: true };
    records.tx(() => {
      records.update("own_setup_items", row.id, { state, decided_at: records.iso() });
      records.event({ type: "own_setup.decided", summary: state === "on" ? `You said yes to your ${row.kind} ${row.label}: ${aisOf(row).map(aiName).join(" and ")} may use it. Its tools that do more than read still ask you each time.` : `You kept your ${row.kind} ${row.label} off in Conclavier.`, data: { kind: row.kind, name: row.name, state } });
    });
    return { ok: true };
  }

  // A server's state where its tools are asked about: on, off or waiting.
  // A server never seen before is seen now, and waits.
  function serverState(ai, server) {
    const exact = rowOf("server", server);
    if (exact) return exact.state;
    // Claude Code names tools with the server's name made safe.
    const match = rows().find((row) => row.kind === "server" && toolPrefixOf(row.name) === server);
    if (match) return match.state;
    // A plugin's own server (mcp__plugin_<plugin>_<server>__…) goes with its plugin.
    if (server.startsWith("plugin_")) {
      const plugin = rows().find((row) => row.kind === "plugin" && server.startsWith(`plugin_${toolPrefixOf(row.label)}_`));
      if (plugin) return plugin.state;
    }
    const label = server.startsWith("claude_ai_") ? `claude.ai ${server.slice(10).replace(/_/g, " ")}` : server;
    return see({ ai, kind: "server", name: server, label }) ?? "waiting";
  }

  // What Claude Code is started without: servers and plugins not said yes to.
  function claudeLimits() {
    const found = refresh();
    const items = rows().filter((row) => aisOf(row).includes("claude"));
    const offServers = items.filter((row) => row.kind === "server" && row.state !== "on").map((row) => toolPrefixOf(row.name));
    const onServers = items.filter((row) => row.kind === "server" && row.state === "on").map((row) => toolPrefixOf(row.name));
    const offPlugins = items.filter((row) => row.kind === "plugin" && row.state !== "on").map((row) => row.name);
    return { deny: offServers.map((server) => `mcp__${server}`), ask: onServers.map((server) => `mcp__${server}`), plugins: Object.fromEntries(offPlugins.map((id) => [id, false])), found: found !== null };
  }

  // What Claude Code said it loaded when it started: plugins synced from the
  // person's account are known only then. Returns whether one was new.
  function claudeLoaded(plugins = []) {
    let fresh = false;
    for (const plugin of plugins) {
      const id = typeof plugin?.source === "string" ? plugin.source : null;
      if (!id || id.endsWith("@builtin")) continue;
      const before = rowOf("plugin", id);
      see({ ai: "claude", kind: "plugin", name: id, label: plugin.name ?? id.split("@")[0] });
      if (!before) fresh = true;
    }
    return fresh;
  }

  function page() {
    const found = home ? read(home) : null;
    return {
      found,
      items: rows().map((row) => ({ id: row.id, kind: row.kind, name: row.name, label: row.label, ais: aisOf(row), state: row.state, firstSeenAt: row.first_seen_at, decidedAt: row.decided_at })),
      waiting: rows().filter((row) => row.state === "waiting").length,
    };
  }

  // What ChatGPT or Gemini is handed when it starts (D305, piece 2): its
  // rules file's text and its skills, those of plugins only with the yes.
  function handedTo(ai) {
    if (!home || !["codex", "gemini"].includes(ai)) return null;
    const pluginsOn = rows().filter((row) => row.kind === "plugin" && row.state === "on" && aisOf(row).includes(ai)).map((row) => row.name);
    const skills = skillsOf(home, ai, pluginsOn);
    const rules = rulesHandedOf(home, ai);
    if (rules === null && skills.length === 0) return null;
    return { rules, skills: skills.map(({ name, description }) => ({ name, description })) };
  }

  // One file of one of the AI's skills, read now, for read_skill.
  function readSkill(ai, name, file) {
    if (!home) return { ok: false, text: "There are no skills of yours here." };
    const pluginsOn = rows().filter((row) => row.kind === "plugin" && row.state === "on" && aisOf(row).includes(ai)).map((row) => row.name);
    const skill = skillsOf(home, ai, pluginsOn).find((one) => one.name.toLowerCase() === String(name ?? "").trim().toLowerCase());
    if (!skill) return { ok: false, text: `There is no skill called ${String(name ?? "").slice(0, 80)} in your list.` };
    return readSkillFile(skill, file);
  }

  // Whether a server of the AI's own setup has the person's yes: for the
  // programs of the same name, which that AI is then not offered twice.
  const ownsServer = (ai, name) => rows().some((row) => row.kind === "server" && row.state === "on" && aisOf(row).includes(ai) && row.name.toLowerCase() === String(name).toLowerCase());

  return { see, refresh, decide, serverState, claudeLimits, claudeLoaded, page, handedTo, readSkill, ownsServer, rowById: (id) => db.get("SELECT * FROM own_setup_items WHERE id = ?", id) ?? null, aisOf };
}

export const aiName = (ai) => (ai === "claude" ? "Claude" : ai === "codex" ? "ChatGPT" : ai === "gemini" ? "Gemini" : String(ai));
