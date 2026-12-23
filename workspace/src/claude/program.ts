// The person's own Claude Code: where it is, and how this app starts it.
//
// This app installs no Claude Code, changes none and signs in to none. It
// starts the one the person installed and signed in to, by the absolute path
// of its program. What it is started with here is for a conversation and
// nothing else: text in, text out.
//
//   - No tool at all, no MCP server, no skill, no command, no plugin or hook
//     of the person's, and none of the person's, a project's or a folder's
//     settings. So it can open no file and run nothing.
//   - Nothing that would ask for a permission is asked of anybody: it is denied.
//   - It keeps no session of its own. The conversation is in this app's file.
//   - Its environment holds no variable that is named like a key or a token,
//     so it cannot fall back to an API key it found there, which is billed by
//     use and not by the person's plan. Where the person chose an API key
//     for Claude themself (D345), it is given that one key and nothing else.

import { statSync } from "node:fs";
import { join, isAbsolute } from "node:path";
import { programEnvironment } from "../codex/process.mjs";
import { APP_SERVER_CONFIG, SKILL_TOOL, askedAs, isAppTool } from "./tools.ts";

export type Environment = Readonly<Record<string, string | undefined>>;

// The oldest Claude Code that takes every argument below. Delivering text as
// it was written needs 2.1.248; the rest was used with 2.1.259 in an earlier app.
// This app was built with 2.1.330.
export const OLDEST_CLAUDE = [2, 1, 259] as const;

export function isNewEnough(version: string): boolean {
  const match = /^(\d+)\.(\d+)\.(\d+)/.exec(version);
  if (!match) return false;
  for (const [index, least] of OLDEST_CLAUDE.entries()) {
    const part = Number(match[index + 1]);
    if (part !== least) return part > least;
  }
  return true;
}

const isFile = (path: string): boolean => statSync(path, { throwIfNoEntry: false })?.isFile() === true;

// Where Claude Code's own installer puts it, and then the folders of PATH, as
// a terminal would find it. A folder that PATH names relatively is not looked
// in: what is there depends on where this app was started. A script (.cmd,
// .ps1) is not taken, because it can only be started through a shell.
export function findClaude({ env = process.env as Environment, platform = process.platform as string, exists = isFile } = {}): string | null {
  const name = platform === "win32" ? "claude.exe" : "claude";
  const value = (wanted: string): string => Object.entries(env).find(([key]) => key.toLowerCase() === wanted)?.[1] ?? "";
  const home = platform === "win32" ? value("userprofile") : value("home");
  const folders = [...(home === "" ? [] : [join(home, ".local", "bin")]), ...value("path").split(platform === "win32" ? ";" : ":")];
  for (const folder of folders) {
    const clean = folder.trim().replace(/^"(.*)"$/, "$1");
    if (clean === "" || !isAbsolute(clean)) continue;
    const path = join(clean, name);
    if (exists(path)) return path;
  }
  return null;
}

// CLAUDE_CONFIG_DIR names the folder of Claude Code's own state, for a person
// who keeps it elsewhere. Without it the program would not find its sign-in.
export function claudeEnvironment(source: Environment, { own = false, key = null }: { own?: boolean; key?: string | null } = {}): Record<string, string> {
  return {
    ...(programEnvironment(source, ["CLAUDE_CONFIG_DIR"]) as Record<string, string>),
    // It does not update itself while this app uses it, and sends nothing it does not have to.
    DISABLE_AUTOUPDATER: "1",
    // With the person's own setup (D305) it fetches the plugins of their
    // account, as in their own Claude Code; that needs this traffic.
    ...(own ? {} : { CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1" }),
    // The person's API key, where they chose one (D345). Claude Code takes
    // credentials out of what it starts itself: hooks, servers, commands.
    ...(key === null ? {} : { ANTHROPIC_API_KEY: key, CLAUDE_CODE_SUBPROCESS_ENV_SCRUB: "1" }),
  };
}

// The person's own setup (D304, D305): their settings, rules file, skills,
// plugins and servers, minus what they have not said yes to in Conclavier.
export type OwnSetup = { deny: readonly string[]; ask: readonly string[]; plugins: Readonly<Record<string, false>> };
const SERVER_RULE = /^mcp__[A-Za-z0-9_-]{1,120}$/;
const PLUGIN_ID = /^[A-Za-z0-9][A-Za-z0-9 ._:\/-]{0,119}@[A-Za-z0-9][A-Za-z0-9._-]{0,119}$/;

// A model's and an effort's name stand on the command line. Neither can be
// read there as another option.
const MODEL = /^[A-Za-z0-9][A-Za-z0-9._:@/[\]-]{0,119}$/;
const EFFORT = /^[a-z]{1,20}$/;

// `tools`, in a step of a lead's run (H4): Claude Code's tools of the web
// and of files, each asked of this app over stdio before it is used, and a
// rule of Claude Code's own that asks before each of them. Otherwise none.
export function claudeArguments({ model = null, effort = null, tools: given = [], own = null, budget = null }: { model?: string | null; effort?: string | null; tools?: readonly string[]; own?: OwnSetup | null; budget?: number | null } = {}): string[] {
  // With the person's own setup, Claude Code's Skill tool too, so that their
  // skills can be used; it is asked of this app like every other tool.
  const tools = own === null ? given : [...new Set([...given, SKILL_TOOL])];
  if (own !== null && (![...own.deny, ...own.ask].every((rule) => SERVER_RULE.test(rule)) || !Object.keys(own.plugins).every((id) => PLUGIN_ID.test(id)) || !Object.values(own.plugins).every((on) => on === false))) throw new Error("That is not a list of servers and plugins of the person's own setup.");
  if (!tools.every((name) => /^[A-Za-z]{2,30}$/.test(name) || isAppTool(name))) throw new Error("That is not the name of a tool of Claude Code.");
  // Its own tools by name; the app's tools through the app's own server.
  const builtIn = tools.filter((name) => !isAppTool(name));
  const appTools = tools.filter((name) => isAppTool(name));
  const app = appTools.length > 0;
  if (model !== null && !MODEL.test(model)) throw new Error("That is not a name Claude Code can be given for a model.");
  if (effort !== null && !EFFORT.test(effort)) throw new Error("That is not a word Claude Code can be given for an effort.");
  return [
    "-p",
    ...["--input-format", "stream-json"],
    ...["--output-format", "stream-json"],
    "--verbose",
    "--include-partial-messages",
    "--no-session-persistence",
    // Bare (D164 to D170), or with the person's own settings and nothing
    // else of theirs (D305): no project's or folder's settings, and every
    // tool still asked of this app first, which its ask rules make sure of
    // whatever their own rules allow.
    ...(own === null ? ["--safe-mode", "--restricted", "--setting-sources", "", "--strict-mcp-config", "--disable-slash-commands"] : ["--setting-sources", "user"]),
    ...["--permission-mode", "manual"],
    ...(tools.length === 0
      ? ["--permission-prompts", "none", "--tools", ""]
      : [
          "--permission-prompts",
          "host",
          "--permission-prompt-tool",
          "stdio",
          "--tools",
          builtIn.join(","),
          ...(app ? ["--mcp-config", APP_SERVER_CONFIG, "--allowedTools", appTools.join(",")] : []),
          "--settings",
          JSON.stringify(own === null ? { permissions: { ask: askedAs(tools) } } : ownSettings(own, askedAs(tools), budget !== null)),
        ]),
    ...(model === null ? [] : ["--model", model]),
    ...(effort === null ? [] : ["--effort", effort]),
    // On an API key: what is left under the person's caps (D345).
    ...(budget === null ? [] : ["--max-budget-usd", Math.max(0.01, budget).toFixed(2)]),
  ];
}

// The settings this app adds over the person's own: every tool asks this app
// (an ask rule wins over their allow rules), servers and plugins without a
// yes are off by name, and Claude Code keeps no memory of its own, so that
// Conclavier's is the one memory (D305).
function ownSettings(own: OwnSetup, asked: readonly string[], onKey: boolean): Json {
  return {
    // A key goes to Anthropic, whatever address the person's own settings name (D345).
    ...(onKey ? { env: { ANTHROPIC_BASE_URL: "https://api.anthropic.com" } } : {}),
    permissions: { ask: [...asked, ...own.ask], ...(own.deny.length ? { deny: [...own.deny] } : {}) },
    ...(Object.keys(own.plugins).length ? { enabledPlugins: { ...own.plugins } } : {}),
    autoMemoryEnabled: false,
  };
}
type Json = Record<string, unknown>;
