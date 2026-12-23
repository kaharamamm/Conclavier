// What ChatGPT's and Gemini's adapters take from the relay (relay.mjs, D267),
// and how each hands it to its program.

import { toolNames, type ProgramToolSpec } from "../claude/tools.ts";
import { commandRoom, type Work } from "../chat/transcript.ts";
import type { CommandRoom } from "../claude/tools.ts";

export interface Relayed {
  url: string;
  header: string;
  secret: string;
  listed: string[];
  close(): void;
}
export interface Wanted {
  names: string[];
  programs: ProgramToolSpec[];
  folder: string;
  // How commands are run in a project's copy (H7); null in a chat or a run's own folder.
  room: CommandRoom | null;
}
export type OpenRelay = (wanted: Wanted) => Promise<Relayed | null>;

// The tools an AI that is not Claude is given through the relay: the website
// tabs, the research browser (D268) and the programs' tools of its work, and, where `commands`, the app's
// run_command (Gemini, whose own command tool stays refused).
export function relayWanted(work: Work, commands: boolean): Wanted {
  const programs = work.programs.flatMap((program) => program.tools.map((tool) => ({ name: tool.app, program: program.name, description: tool.description, inputSchema: tool.inputSchema })));
  return { names: toolNames({ web: false, files: false, commands: commands && work.tools.commands, sites: work.sites.length > 0, browse: work.browse === true, app: work.project?.app ?? null, skills: (work.skills?.length ?? 0) > 0, notes: work.notes === true, library: work.library === true, looks: work.looks === true, programs: programs.map((tool) => tool.name) }), programs, folder: work.folder ?? "", room: commandRoom(work) };
}

// The work as the AI is told it when the relay did not open: nothing it
// would have given is said to be there.
export function withoutRelayed(work: Work, commands: boolean): Work {
  const { browse: _browse, skills: _skills, library: _library, ...rest } = work;
  // Nor the running app's tools (D285).
  const project = rest.project ? (({ app: _app, ...kept }) => kept)(rest.project) : undefined;
  return { ...rest, ...(project ? { project } : {}), sites: [], programs: [], tools: { ...work.tools, commands: commands ? false : work.tools.commands } };
}

// For Codex: one MCP server for this thread only, in thread/start's config,
// whose tools it calls without asking anybody: the relay asks the app's own
// rules, and the person where those say so. A call may wait on a card (ten
// minutes at most) and then run (ten minutes at most, or a project's
// `minutes`). Nothing of it is written to Codex's config.toml.
export function codexRelayConfig(opened: Relayed, minutes = 10): Record<string, unknown> {
  return {
    "mcp_servers.hermesona.url": opened.url,
    "mcp_servers.hermesona.http_headers": { [opened.header]: opened.secret },
    "mcp_servers.hermesona.default_tools_approval_mode": "approve",
    "mcp_servers.hermesona.required": true,
    "mcp_servers.hermesona.startup_timeout_sec": 20,
    "mcp_servers.hermesona.tool_timeout_sec": (10 + minutes) * 60 + 60,
  };
}

// For Antigravity: the server as ACP's session/new takes it.
export function agyRelayServer(opened: Relayed): Record<string, unknown> {
  return { type: "http", name: "hermesona", url: opened.url, headers: [{ name: opened.header, value: opened.secret }] };
}
