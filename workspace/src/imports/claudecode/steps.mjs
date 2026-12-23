// One line for each tool Claude used in a Claude Code session (D217): what it
// did, in words, as the chat shows it and as an AI is told it when the chat
// goes on. The tool's whole input and result stay in the copy of the file,
// and the result is one press away in the chat.

const MAX = 160;

// Claude Code's own scratch folder, under the system's temp folder, reads
// "scratchpad": its long name says nothing to the person.
const SCRATCH = /(?:[A-Za-z]:|\/[a-z])?[\\/](?:[^\s"'\\/]+[\\/])*?Temp[\\/]claude[\\/](?:[^\s"'\\/]+[\\/]){1,3}?scratchpad(?=[\\/"'\s]|$)/gi;

const clip = (text, max = MAX) => {
  const one = String(text ?? "").replace(SCRATCH, "scratchpad").replace(/\s+/g, " ").trim();
  return one.length > max ? `${one.slice(0, max - 1)}\u{2026}` : one;
};

const firstLine = (text) => String(text ?? "").split(/\r?\n/).find((line) => line.trim() !== "") ?? "";

const linesIn = (text) => (typeof text === "string" && text !== "" ? text.split(/\r?\n/).length : 0);

// A path as the person knows it: inside the session's folder, from there.
export function shortPath(path, cwd) {
  const value = String(path ?? "");
  if (!cwd || !value) return value;
  const base = cwd.replace(/[\\/]+$/, "");
  const lower = value.toLowerCase();
  const start = base.toLowerCase();
  if (lower.startsWith(`${start}\\`) || lower.startsWith(`${start}/`)) return value.slice(base.length + 1);
  return value;
}

const firstText = (input) => {
  for (const value of Object.values(input ?? {})) if (typeof value === "string" && value.trim() !== "") return value;
  return "";
};

// "mcp__claude-in-chrome__computer" reads "computer (claude-in-chrome)".
function toolName(name) {
  const parts = String(name ?? "").split("__");
  if (parts[0] === "mcp" && parts.length >= 3) return `${parts.slice(2).join("__")} (${parts[1]})`;
  return String(name ?? "a tool");
}

// What one tool use did, in a line.
export function stepLine(name, input = {}, cwd = null) {
  const path = (key = "file_path") => shortPath(input[key] ?? input.path ?? input.notebook_path ?? "", cwd);
  switch (name) {
    case "Bash":
    case "PowerShell":
      return clip(`Ran ${firstLine(input.command) || input.description || "a command"}`);
    case "Read":
      return clip(`Read ${path()}`);
    case "Edit": {
      const added = linesIn(input.new_string);
      const removed = linesIn(input.old_string);
      return clip(`Edited ${path()} +${added} \u{2212}${removed}`);
    }
    case "MultiEdit":
      return clip(`Edited ${path()} (${Array.isArray(input.edits) ? input.edits.length : 0} changes)`);
    case "Write":
      return clip(`Wrote ${path()} (${linesIn(input.content)} lines)`);
    case "NotebookEdit":
      return clip(`Edited the notebook ${path("notebook_path")}`);
    case "Grep":
      return clip(`Searched for \u{201c}${input.pattern ?? ""}\u{201d}${input.path ? ` in ${shortPath(input.path, cwd)}` : ""}`);
    case "Glob":
      return clip(`Looked for ${input.pattern ?? "files"}`);
    case "WebSearch":
      return clip(`Searched the web for \u{201c}${input.query ?? ""}\u{201d}`);
    case "WebFetch":
      return clip(`Read the page ${input.url ?? ""}`);
    case "TodoWrite":
    case "mcp__ccd_turn__update_plan":
      return "Updated the task list";
    case "Skill":
      return clip(`Used the skill ${input.skill ?? input.name ?? ""}`);
    case "ToolSearch":
      return clip(`Loaded tools: ${input.query ?? ""}`);
    case "AskUserQuestion":
      return "Asked you a question";
    case "ExitPlanMode":
      return "Showed you a plan";
    default: {
      const detail = firstText(input);
      return clip(`${toolName(name)}${detail ? ` ${firstLine(detail)}` : ""}`);
    }
  }
}

// What kind of step a line is, for the line a reply's work is folded into
// (D226), and what it was done to: the same file read twice counts once.
export function actOf(line) {
  const text = String(line ?? "");
  const after = (prefix) => text.slice(prefix.length).replace(/ (\+\d+ \u{2212}\d+|\(\d+ (changes|lines)\))$/u, "").trim();
  if (text === "Updated the task list") return { act: "tasks", target: "" };
  if (text.startsWith("Searched the web")) return { act: "web", target: text };
  if (text.startsWith("Read the page ")) return { act: "page", target: after("Read the page ") };
  if (text.startsWith("Read ")) return { act: "read", target: after("Read ") };
  if (text.startsWith("Edited the notebook ")) return { act: "edit", target: after("Edited the notebook ") };
  if (text.startsWith("Edited ")) return { act: "edit", target: after("Edited ") };
  if (text.startsWith("Wrote ")) return { act: "edit", target: after("Wrote ") };
  if (text.startsWith("Ran ")) return { act: "run", target: text };
  if (text.startsWith("Searched for ") || text.startsWith("Looked for ")) return { act: "search", target: text };
  if (text.startsWith("Used the skill ")) return { act: "skill", target: after("Used the skill ") };
  if (text === "Asked you a question") return { act: "ask", target: "" };
  if (text === "Showed you a plan") return { act: "plan", target: "" };
  return { act: "other", target: text };
}

// The kinds of a list of steps, in the order each first happened, with how
// many: of files, each file once.
export function actsOf(lines) {
  const seen = new Map();
  for (const line of lines) {
    const { act, target } = actOf(line);
    if (act === "tasks") continue;
    if (!seen.has(act)) seen.set(act, { act, n: 0, targets: new Set() });
    const entry = seen.get(act);
    if ((act === "read" || act === "edit" || act === "page" || act === "skill") && target) entry.targets.add(target);
    else entry.n += 1;
  }
  return [...seen.values()].map((entry) => ({ act: entry.act, n: entry.n + entry.targets.size }));
}

// A tool that started a helper of its own (a subagent).
export const isHelperTool = (name) => name === "Agent" || name === "Task";

export function helperLine(input = {}) {
  const what = input.description || firstLine(input.prompt) || "a task";
  const type = input.subagent_type ? `${input.subagent_type} \u{b7} ` : "";
  return clip(`${type}${what}`);
}

// A step as an AI is told it when the chat goes on: one line, no result.
export function carriedStep(line, ok) {
  return ok === false ? `[step, failed] ${line}` : `[step] ${line}`;
}
