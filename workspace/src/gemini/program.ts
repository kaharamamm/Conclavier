// Antigravity CLI ("agy"), Google's program for Gemini: where it is, how it is
// started for this app, and the settings it is started with (H2, D173).
//
// It runs as an ACP server ("agy acp") with a folder of this app's own for
// its settings and sign-in (--gemini-dir), apart from the person's own
// ~/.gemini, so that what it runs with here is what this app wrote:
//
//   - permission mode "default" and the strictest tool setting, so that it
//     asks before every tool, and this app refuses every question;
//   - paid AI credits off ("useG1Credits": false), so that a plan's quota
//     that runs out stops it, and nothing is bought;
//   - no Gemini API key ("modelProvider" left empty, and no variable named
//     like a key in its environment), so that it runs on the person's plan;
//     where they chose an API key for it (D345), a folder of its own, with
//     Google's Gemini API named and that one key in its environment;
//   - the terminal sandbox on, and no reach outside its folder.
//
// The person signs in once, in a terminal: agy acp --login --gemini-dir <folder>.

import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, statSync, writeFileSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { programEnvironment } from "../codex/process.mjs";

export type Environment = Readonly<Record<string, string | undefined>>;

const isFile = (path: string): boolean => {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
};

// The installer's own place for it, and nothing found by searching.
export function findAgy({ env = process.env as Environment, exists = isFile }: { env?: Environment; exists?: (path: string) => boolean } = {}): string | null {
  const local = env["LOCALAPPDATA"];
  if (typeof local !== "string" || !isAbsolute(local)) return null;
  const path = join(local, "agy", "bin", "agy.exe");
  return exists(path) ? path : null;
}

export function agyArguments({ geminiDir }: { geminiDir: string }): string[] {
  if (!isAbsolute(geminiDir)) throw new Error("Antigravity's folder is an absolute path.");
  return ["acp", "--sandbox", "--disable-telemetry", "--gemini-dir", geminiDir];
}

export function agyEnvironment(source: Environment, key: string | null = null): Record<string, string> {
  return { ...(programEnvironment(source) as Record<string, string>), ...(key === null ? {} : { GEMINI_API_KEY: key }) };
}

// What this app writes as Antigravity's settings, and checks before each message.
export const AGY_SETTINGS = Object.freeze({
  agentMode: "",
  toolPermission: "strict",
  useG1Credits: false,
  enableTerminalSandbox: true,
  allowNonWorkspaceAccess: false,
  modelProvider: "",
  showTips: false,
  showFeedbackSurvey: false,
  notifications: false,
});

// How Antigravity names Google's own Gemini API, which takes the key (1.6.1).
const KEY_PROVIDER = "gemini";

export const settingsFile = (geminiDir: string): string => join(geminiDir, "antigravity-cli", "settings.json");

// Written whole before each start. What Antigravity added of its own (the
// folders it trusts, the model it last used) is dropped.
export function writeAgySettings(geminiDir: string, key = false): void {
  const file = settingsFile(geminiDir);
  mkdirSync(join(geminiDir, "antigravity-cli"), { recursive: true });
  const draft = `${file}.hermesona-${process.pid}.tmp`;
  writeFileSync(draft, `${JSON.stringify({ ...AGY_SETTINGS, ...(key ? { modelProvider: KEY_PROVIDER } : {}) }, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
  renameSync(draft, file);
}

// What differs, in words, between what is in force and what this app needs.
// An empty list is a match.
export function checkAgySettings(geminiDir: string, key = false): string[] {
  const problems: string[] = [];
  let settings: Record<string, unknown> = {};
  try {
    const read = JSON.parse(readFileSync(settingsFile(geminiDir), "utf8")) as unknown;
    if (read !== null && typeof read === "object" && !Array.isArray(read)) settings = read as Record<string, unknown>;
    else problems.push("its settings file is not a set of settings");
  } catch {
    problems.push("its settings file cannot be read");
  }
  if (settings["useG1Credits"] === true) problems.push("paid AI credits are turned on");
  if (key && settings["modelProvider"] !== KEY_PROVIDER) problems.push("it is not set to use your Gemini API key");
  if (!key && typeof settings["modelProvider"] === "string" && settings["modelProvider"] !== "") problems.push(`it is set to send requests to ${JSON.stringify(settings["modelProvider"]).slice(0, 40)} with an API key`);
  if (settings["toolPermission"] !== undefined && settings["toolPermission"] !== "strict" && settings["toolPermission"] !== "request-review") problems.push("its tools are set to run without asking");
  if (settings["allowNonWorkspaceAccess"] === true) problems.push("it may reach files outside its folder");
  // Hooks run programs at points of a turn; MCP servers give it more tools.
  const config = join(geminiDir, "config");
  if (existsSync(join(config, "hooks.json"))) problems.push("hooks are configured for it");
  try {
    for (const name of readdirSync(config)) {
      if (!/mcp/i.test(name)) continue;
      // Antigravity makes an empty one itself: only servers in it count.
      if (mcpServers(join(config, name)) > 0) problems.push(`MCP servers are configured for it (${name.slice(0, 60)})`);
    }
  } catch {
    // No folder of settings: nothing configured.
  }
  return problems;
}

// How many MCP servers a configuration file names; an empty file names none,
// and one that cannot be read is taken as naming some.
function mcpServers(file: string): number {
  let raw: string;
  try {
    raw = readFileSync(file, "utf8").trim();
  } catch {
    return 1;
  }
  if (raw === "") return 0;
  try {
    const read = JSON.parse(raw) as unknown;
    if (read === null || typeof read !== "object" || Array.isArray(read)) return 1;
    const servers = (read as Record<string, unknown>)["mcpServers"];
    if (servers === undefined) return Object.keys(read).length === 0 ? 0 : 1;
    return servers !== null && typeof servers === "object" ? Object.keys(servers).length : 1;
  } catch {
    return 1;
  }
}

// ---- what is left of the plan (H3, D181) ---------------------------------------------
// "agy usage --json" says what is left of the Google plan's quotas. It has no
// --gemini-dir: it reads the folder ".gemini" in the home folder it is
// given. So this app's folder for Antigravity is "<home>/.gemini", and
// "agy usage" is started with that home, and the person's own is never read.
export const agyUsageArguments = (): string[] => ["usage", "--json"];
export function agyUsageEnvironment(source: Environment, home: string): Record<string, string> {
  if (!isAbsolute(home)) throw new Error("Antigravity's home folder for this app is an absolute path.");
  const env = agyEnvironment(source);
  for (const name of Object.keys(env)) if (/^(HOMEDRIVE|HOMEPATH)$/i.test(name)) delete env[name];
  env["USERPROFILE"] = home;
  env["HOME"] = home;
  return env;
}

// The folders, made or moved: an earlier version kept Antigravity's folder
// at "<data>/gemini". It is moved into the home folder once, whole.
export const geminiKeyFolder = (dataDir: string): string => join(dataDir, "gemini-key-home", ".gemini");
export function geminiFolders(dataDir: string): { home: string; geminiDir: string } {
  const home = join(dataDir, "gemini-home");
  const geminiDir = join(home, ".gemini");
  const old = join(dataDir, "gemini");
  if (!existsSync(geminiDir) && existsSync(old)) {
    mkdirSync(home, { recursive: true });
    renameSync(old, geminiDir);
  }
  return { home, geminiDir };
}

// The windows of the Gemini models' group, read strictly. The other groups
// (Antigravity's other models) are not Gemini's.
export function readAgyUsage(raw: string): { id: string; label: string; left: number | null; resetsAt: number | null }[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return [];
  }
  const record = (value: unknown): Record<string, unknown> | null => (value !== null && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null);
  const groups = record(record(record(parsed)?.["command"])?.["data"])?.["groups"];
  if (!Array.isArray(groups)) return [];
  const gemini = groups.map(record).find((group) => group !== null && typeof group["name"] === "string" && /^gemini/i.test(group["name"]));
  const buckets = Array.isArray(gemini?.["buckets"]) ? gemini["buckets"] : [];
  const out: { id: string; label: string; left: number | null; resetsAt: number | null }[] = [];
  for (const bucket of buckets.slice(0, 6).map(record)) {
    if (bucket === null) continue;
    const window = typeof bucket["window"] === "string" ? bucket["window"] : "";
    const id = window === "5h" ? "five_hour" : window === "weekly" ? "seven_day" : window.replace(/[^a-z0-9_]/gi, "").slice(0, 30);
    if (id === "") continue;
    const left = typeof bucket["remaining_fraction"] === "number" && Number.isFinite(bucket["remaining_fraction"]) ? Math.max(0, Math.min(1, bucket["remaining_fraction"])) : null;
    const at = typeof bucket["reset_time"] === "string" ? Date.parse(bucket["reset_time"]) : Number.NaN;
    out.push({ id, label: id, left, resetsAt: Number.isFinite(at) ? at : null });
  }
  return out;
}
