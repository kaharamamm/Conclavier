// The programs that offer tools which the person's Claude Code uses on this
// computer (D271), so that the lead can add one to Conclavier without the
// person typing how it is started.
//
// What holds:
//
//   - Only main.mjs gives the path of Claude Code's settings file. It is only
//     read, never written, and of it only the programs' names, programs and
//     arguments are kept: nothing else of the file (its account, its
//     projects, its history) is kept, shown or given to an AI.
//   - Of its environment variables only plain settings are kept (a name not
//     like a secret's, a short plain value, such as DISABLE_TELEMETRY=true;
//     programs/book.mjs, plainSettings); every other value is never kept.
//   - A program whose arguments look like they hold a secret is left out.
//   - Only programs on this computer started without a shell (an .exe, or a
//     name the app finds on PATH) are listed; a script, an address with
//     headers, or anything else is left out.

import { readFileSync, statSync } from "node:fs";
import { basename, isAbsolute } from "node:path";
import { plainSettings } from "./book.mjs";

const SECRET = /(key|token|secret|password|passwd|credential|auth|bearer)\s*[=:]|^sk-|^ghp_|^xox[bap]-|^AIza/i;
const MOST = 40;

// Each program Claude Code lists, as { name, command, args, line }.
export function claudeCodePrograms(file, { read = (path) => readFileSync(path, "utf8") } = {}) {
  let parsed;
  try {
    parsed = JSON.parse(read(file));
  } catch {
    return [];
  }
  if (!parsed || typeof parsed !== "object") return [];
  const found = new Map();
  const take = (servers) => {
    if (!servers || typeof servers !== "object" || Array.isArray(servers)) return;
    for (const [name, config] of Object.entries(servers)) {
      if (found.size >= MOST || found.has(name.toLowerCase())) continue;
      const one = programOf(name, config);
      if (one) found.set(name.toLowerCase(), one);
    }
  };
  take(parsed.mcpServers);
  if (parsed.projects && typeof parsed.projects === "object") for (const project of Object.values(parsed.projects)) take(project?.mcpServers);
  return [...found.values()];
}

function programOf(name, config) {
  if (typeof name !== "string" || !/^[A-Za-z0-9][A-Za-z0-9 _.-]{0,39}$/.test(name)) return null;
  if (!config || typeof config !== "object" || (config.type !== undefined && config.type !== "stdio")) return null;
  const command = config.command;
  const args = Array.isArray(config.args) ? config.args : [];
  if (typeof command !== "string" || command === "" || command.length > 500) return null;
  if (args.length > 40 || args.some((one) => typeof one !== "string" || one.length > 500 || SECRET.test(one))) return null;
  if (isAbsolute(command)) {
    if (!/\.(exe|com)$/i.test(command)) return null;
  } else if (/[\\/:]/.test(command)) return null;
  const quote = (word) => (/\s/.test(word) ? `"${word}"` : word);
  return { name, command, args: [...args], settings: plainSettings(config.env), line: [isAbsolute(command) ? basename(command).replace(/\.(exe|com)$/i, "") : command, ...args].map(quote).join(" ") };
}

// Read again only when the file changed.
export function claudeCodeReader(file) {
  let seen = null;
  let list = [];
  return () => {
    if (!file) return [];
    let stamp;
    try {
      const stat = statSync(file);
      stamp = `${stat.size}:${stat.mtimeMs}`;
    } catch {
      return [];
    }
    if (stamp !== seen) {
      list = claudeCodePrograms(file);
      seen = stamp;
    }
    return list;
  };
}
