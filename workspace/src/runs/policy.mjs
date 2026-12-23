// What the AIs of a lead's run may do, and who says yes (H4, D188, D190).
//
// The person sets it in Settings, The lead. The app applies it to every
// "may I?" an AI asks while it works on a step, in the main process, on what
// a path really is on disk:
//
//   - Does on its own: searching the web and reading pages; reading and
//     writing files inside the run's own folder; for Codex, commands inside
//     its own sandbox (the run's folder only, no network).
//   - Asks the person first: reading or changing a file outside the run's
//     folder, shown whole. Only the person says yes, once, by a press.
//   - Never: everything else. Nothing of a run can spend beyond the plan,
//     push, merge, publish, send in the person's name, delete what cannot be
//     restored, install, connect an account, or give a password, a key or
//     the lead's own limits: none of those has a tool in this version.
//
// Since What the AIs may use (H6, D262): the same applies in every chat, with
// the chat's own folder, and Claude's commands are run by the app in that
// Codex sandbox through a tool the app gives it; Claude Code runs none of
// them itself. Antigravity's own command tool stays refused (D261: what its
// sandbox stops on Windows is not established); since D267 Gemini's commands
// are run by the app the same way as Claude's, through the relay's
// run_command. Codex runs commands in MXC, which keeps them in the folder
// with the network off, whatever anybody answers (D191).
//
// In a project's copy (H7, D277) the person's choice for that project is
// applied on top: "free" as above, "edits" asks them before each command,
// "ask" before each change too. Claude Code's own helpers and its to-do list
// are allowed there; what a helper does is asked like anything else.

import { readPath, realOf, within } from "../codex/workspace.mjs";

export const RUN_LIMITS = Object.freeze({ minutes: 30, answers: 24, rounds: 6, atOnce: 3, retries: 1 });
export const RUN_LIMIT_BOUNDS = Object.freeze({ minutes: [5, 1440], answers: [4, 1200], rounds: [1, 300], atOnce: [1, 6], retries: [0, 3] });

// How long a run may go (H7, D280): one setting, from half an hour to a day.
// Its answers and rounds follow from it, about 48 answers and 12 rounds an
// hour, as half an hour had 24 and 6. Only time while the run goes counts.
export const RUN_LENGTHS = Object.freeze([30, 120, 480, 1440]);
export const answersFor = (minutes) => Math.max(4, Math.round((minutes * 48) / 60));
export const roundsFor = (minutes) => Math.max(1, Math.round((minutes * 12) / 60));
// A run longer than half an hour is a long run: milestones, notes, and a
// question that waits for the person instead of a ten-minute no. A run
// until it is done (D297) is a long run with no set end.
export const isLong = (limits) => limits?.open === true || Number(limits?.minutes) > 30;
// How long a run may go, for the lead's texts: Infinity when it has no set end.
export const spanOf = (limits) => (limits?.open === true ? Infinity : limits.minutes);
// A run until it is done stops and asks the person when no milestone was
// finished in this much work time (D296, D297).
export const PROGRESS_MS = 6 * 3_600_000;
// The share of each AI's week the person keeps for their own use (D296):
// a run gives that AI nothing more once this much is left, until its week
// starts again. Nothing, 10%, 20% or 30%.
export const KEEP_SHARES = Object.freeze([0, 0.1, 0.2, 0.3]);
const isWeek = (id) => /^(seven_day|week|weekly)/.test(String(id ?? ""));
// The tightest weekly window of an AI's readings, when it is down to the
// share kept: { left, resetsAt }, else null.
export function keptWindow(windows, share, nowMs) {
  if (!(share > 0)) return null;
  const weeks = (windows ?? []).filter((window) => isWeek(window.id) && window.left !== null && window.resetsAt !== null && window.resetsAt > nowMs);
  if (weeks.length === 0) return null;
  const tight = weeks.reduce((a, b) => (b.left < a.left ? b : a));
  return tight.left <= share + 1e-9 ? { left: tight.left, resetsAt: tight.resetsAt } : null;
}

// The AIs a run can give a tool to, and the tools each could have at all.
// `fixed` names a tool the app cannot turn off for that AI: Gemini searches
// the web without asking (seen 12 December 2026), and Codex's files go with
// its commands, both inside the same sandbox.
export const TOOL_KINDS = Object.freeze(["web", "files", "commands", "pictures"]);
export const TOOL_ADAPTERS = Object.freeze({
  "claude-code": Object.freeze({ web: true, files: true, commands: true, pictures: false, why: Object.freeze({ pictures: "Claude makes no pictures; it can ask a service." }), fixed: Object.freeze({}) }),
  "codex-chat": Object.freeze({ web: true, files: true, commands: true, pictures: true, why: Object.freeze({}), fixed: Object.freeze({ files: "commands" }) }),
  antigravity: Object.freeze({ web: true, files: true, commands: true, pictures: true, why: Object.freeze({}), fixed: Object.freeze({ web: "always" }) }),
});

// The judges who check a run's finished work (H7, D310): any AI that runs in
// Conclavier, a model from its own catalog and an effort that model takes,
// one to five of them; on at first with the owner's three, all at medium.
// A model or an effort is what the person chose: the run checks it against
// the AI's catalog where it starts and again when the judge is asked (D294).
export const JUDGE_MAX = 5;
export const JUDGE_ROUNDS = 2;
export const DEFAULT_JUDGES = Object.freeze([
  Object.freeze({ adapter: "claude-code", model: "opus", effort: "medium" }),
  Object.freeze({ adapter: "codex-chat", model: "gpt-6.3-astra", effort: "medium" }),
  Object.freeze({ adapter: "antigravity", model: "gemini-4-neon", effort: "medium" }),
]);
const MODEL_NAME = /^[A-Za-z0-9][A-Za-z0-9._:\-\[\] ]{0,119}$/;
// One judge as kept, read strictly; null when it is not one.
export function readJudge(value) {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return null;
  if (!Object.hasOwn(TOOL_ADAPTERS, value.adapter)) return null;
  const model = typeof value.model === "string" && MODEL_NAME.test(value.model.trim()) ? value.model.trim() : null;
  const effort = typeof value.effort === "string" && /^[a-z]{1,24}$/.test(value.effort) ? value.effort : null;
  return { adapter: value.adapter, model, effort };
}
// The judges as kept: a list from the settings, or the owner's three.
export function readJudges(value) {
  const given = value !== null && typeof value === "object" && !Array.isArray(value) ? value : null;
  const list = Array.isArray(given?.list) ? given.list.map(readJudge).filter(Boolean).slice(0, JUDGE_MAX) : DEFAULT_JUDGES.map((judge) => ({ ...judge }));
  return { on: given ? bool(given.on, true) : true, list };
}

export const DEFAULT_POLICY = Object.freeze({
  outside: "ask",
  tools: Object.freeze(Object.fromEntries(Object.entries(TOOL_ADAPTERS).map(([id, can]) => [id, Object.freeze(Object.fromEntries(TOOL_KINDS.map((kind) => [kind, can[kind]])))]))),
  limits: RUN_LIMITS,
  keepAwake: true,
  // The lead picks each step's model and effort from the AI's own list (D294).
  pickModels: true,
  // The share of each AI's week kept for the person (D296).
  keep: 0.2,
  // The judges of a run's finished work (D310).
  judges: Object.freeze({ on: true, list: DEFAULT_JUDGES }),
});

const bool = (value, fallback) => (typeof value === "boolean" ? value : fallback);
const bounded = (value, [low, high], fallback) => (Number.isInteger(value) && value >= low && value <= high ? value : fallback);

// The policy as kept in the settings, read strictly: anything not understood
// falls back to the default, and no AI gets a tool it cannot have.
export function readPolicy(stored) {
  const given = stored !== null && typeof stored === "object" && !Array.isArray(stored) ? stored : {};
  const tools = {};
  for (const [id, can] of Object.entries(TOOL_ADAPTERS)) {
    const mine = given.tools?.[id] ?? {};
    const one = Object.fromEntries(TOOL_KINDS.map((kind) => [kind, can[kind] && bool(mine[kind], true)]));
    if (can.fixed.web === "always") one.web = true;
    if (can.fixed.files === "commands") one.files = one.commands;
    tools[id] = one;
  }
  const limits = {};
  for (const [key, fallback] of Object.entries(RUN_LIMITS)) limits[key] = bounded(given.limits?.[key], RUN_LIMIT_BOUNDS[key], fallback);
  if (given.limits?.open === true) limits.open = true;
  const keep = KEEP_SHARES.includes(given.keep) ? given.keep : DEFAULT_POLICY.keep;
  return { outside: given.outside === "never" ? "never" : "ask", tools, limits, keepAwake: bool(given.keepAwake, true), pickModels: bool(given.pickModels, true), keep, judges: readJudges(given.judges) };
}

// A run's own limits, as they were given it and grown by "Go on": read as
// they are. The top of a setting is not theirs: a run of a day that goes on
// has two days (D362). Only what is no limit at all falls back.
const GROWS = ["minutes", "answers", "rounds"];
const GROWN_MAX = 10_000_000;
export function readRunLimits(stored) {
  const given = stored !== null && typeof stored === "object" && !Array.isArray(stored) ? stored : {};
  const limits = {};
  for (const [key, fallback] of Object.entries(RUN_LIMITS)) limits[key] = bounded(given[key], GROWS.includes(key) ? [RUN_LIMIT_BOUNDS[key][0], GROWN_MAX] : RUN_LIMIT_BOUNDS[key], fallback);
  // The length it was given at its start, which "Go on" gives again (D297).
  limits.length = RUN_LENGTHS.includes(given.length) ? given.length : Math.min(limits.minutes, 1440);
  if (given.open === true) limits.open = true;
  return limits;
}

// A change the person made, checked before it is kept. Throws on anything
// that is not a choice the settings offer.
export function changePolicy(current, change) {
  const next = readPolicy(current);
  if (change === null || typeof change !== "object") throw new Error("That is not a change of the lead's settings.");
  if (change.outside !== undefined) {
    if (change.outside !== "ask" && change.outside !== "never") throw new Error("Files outside the run's folder are \u{201c}Ask me\u{201d} or \u{201c}Never\u{201d}.");
    next.outside = change.outside;
  }
  if (change.tool !== undefined) {
    const { adapter, tool, on } = change.tool ?? {};
    const can = TOOL_ADAPTERS[adapter];
    if (!can || !TOOL_KINDS.includes(tool) || typeof on !== "boolean") throw new Error("That is not a tool of an AI of this app.");
    if (on && !can[tool]) throw new Error(can.why[tool] ?? "That AI cannot have that tool.");
    if (can.fixed[tool] === "always") throw new Error("Gemini searches the web without asking, so the app cannot turn that off.");
    if (can.fixed[tool] === "commands") throw new Error("Codex\u{2019}s files go with its commands: both are inside its sandbox.");
    next.tools[adapter][tool] = on;
    if (can.fixed.files === "commands") next.tools[adapter].files = next.tools[adapter].commands;
  }
  if (change.length !== undefined) {
    if (change.length === "done") next.limits = { ...next.limits, open: true };
    else {
      if (!RUN_LENGTHS.includes(change.length)) throw new Error("A run may go on for 30 minutes, 2 hours, 8 hours, 24 hours or until it\u{2019}s done.");
      const { open: _open, ...rest } = next.limits;
      next.limits = { ...rest, minutes: change.length, answers: answersFor(change.length), rounds: roundsFor(change.length) };
    }
  }
  if (change.keep !== undefined) {
    if (!KEEP_SHARES.includes(change.keep)) throw new Error("The share kept for you is nothing, 10%, 20% or 30% of each AI\u{2019}s week.");
    next.keep = change.keep;
  }
  if (change.keepAwake !== undefined) {
    if (typeof change.keepAwake !== "boolean") throw new Error("Keeping the computer awake is on or off.");
    next.keepAwake = change.keepAwake;
  }
  if (change.pickModels !== undefined) {
    if (typeof change.pickModels !== "boolean") throw new Error("The lead choosing each step\u{2019}s model is on or off.");
    next.pickModels = change.pickModels;
  }
  if (change.judges !== undefined) next.judges = changeJudges(next.judges, change.judges);
  if (change.limit !== undefined) {
    const { key, value } = change.limit ?? {};
    const bounds = RUN_LIMIT_BOUNDS[key];
    if (!bounds) throw new Error("That is not a limit of a run.");
    if (!Number.isInteger(value) || value < bounds[0] || value > bounds[1]) throw new Error(`That limit is a whole number from ${bounds[0]} to ${bounds[1]}.`);
    next.limits[key] = value;
  }
  return next;
}

// A change of the judges, checked: turned on or off, one added, one changed,
// or one removed. Throws on anything else.
export function changeJudges(current, change) {
  const judges = readJudges(current);
  if (change === null || typeof change !== "object") throw new Error("That is not a change of the judges.");
  const index = (value) => {
    if (!Number.isInteger(value) || value < 0 || value >= judges.list.length) throw new Error("That judge is not in the list.");
    return value;
  };
  const one = (value) => {
    const judge = readJudge(value);
    if (!judge) throw new Error("A judge is one of the AIs that run in Conclavier.");
    if (value.model !== undefined && value.model !== null && judge.model === null) throw new Error("That is not a model\u{2019}s name.");
    if (value.effort !== undefined && value.effort !== null && judge.effort === null) throw new Error("That is not an effort.");
    return judge;
  };
  if (change.on !== undefined) {
    if (typeof change.on !== "boolean") throw new Error("Judges are on or off.");
    return { ...judges, on: change.on };
  }
  if (change.add !== undefined) {
    if (judges.list.length >= JUDGE_MAX) throw new Error(`A run has at most ${JUDGE_MAX} judges.`);
    return { ...judges, list: [...judges.list, one(change.add)] };
  }
  if (change.set !== undefined) {
    const at = index(change.set?.index);
    return { ...judges, list: judges.list.map((judge, n) => (n === at ? one(change.set) : judge)) };
  }
  if (change.remove !== undefined) {
    const at = index(change.remove);
    if (judges.list.length === 1) throw new Error("One judge is the fewest: to have none, turn judges off.");
    return { ...judges, list: judges.list.filter((_, n) => n !== at) };
  }
  throw new Error("That is not a change of the judges.");
}

// The tools one AI has in a run.
export function toolsFor(policy, adapterId) {
  const can = TOOL_ADAPTERS[adapterId];
  const mine = policy.tools[adapterId];
  if (!can || !mine) return { web: false, files: false, commands: false, pictures: false };
  return { web: mine.web, files: mine.files, commands: mine.commands, pictures: mine.pictures };
}

// A path an AI named, as it really is on disk, or why it cannot be read as
// one. "/C:/x" (a file address without its scheme) is read as "C:/x".
export function realPathOf(value, folder) {
  const plain = typeof value === "string" ? value.replace(/^\/(?=[A-Za-z]:[\\/])/, "") : value;
  const read = readPath(plain, folder);
  if (!read.ok) return read;
  return { ok: true, path: realOf(read.path) };
}

// A file of the copy, by its path from the project's top.
const shownIn = (folder, path) => (path.toLowerCase().startsWith(folder.toLowerCase()) ? path.slice(folder.length).replace(/^[\\/]+/, "").replaceAll("\\", "/") || "." : path);

// What the app answers to one "may I?" of an AI in a run:
//   { answer: "allow" } | { answer: "ask", subject } | { answer: "refuse", why }
// `question` is { kind: "web" | "read" | "write" | "command" | "other",
// paths?: string[], label }. `folder` is the run folder's real path;
// `project` the project whose copy it is ({ freedom }), or null.
// A yes is to what the person could read, so what is asked is shown whole,
// and what is too long for that is refused.
const SHOWN_WHOLE = 60_000;
const PATHS_MAX = 500;
export function decide(question, { folder, tools, policy, project = null }) {
  const kind = question?.kind;
  if ((kind === "helper" || kind === "todo") && project) return question.not ? { answer: "refuse", why: question.not } : { answer: "allow" };
  if (kind === "web") return tools.web ? { answer: "allow" } : { answer: "refuse", why: "Searching the web is turned off for this AI in your settings." };
  if (kind === "command") {
    if (!tools.commands) return { answer: "refuse", why: "Commands are off for this AI." };
    if (!project || project.freedom === "free") return { answer: "allow" };
    const command = String(question.command ?? "");
    if (command.length > SHOWN_WHOLE) return { answer: "refuse", why: "The command is too long to show the person whole. Put it in a script file, or run it in parts." };
    return { answer: "ask", kind: "command", subject: { action: "command", paths: [], command, label: String(question.label ?? "").slice(0, 300) } };
  }
  if (kind === "picture") return tools.pictures ? { answer: "allow" } : { answer: "refuse", why: "Pictures are turned off for this AI in your settings." };
  if (kind === "read" || kind === "write") {
    if (!tools.files) return { answer: "refuse", why: "Files are turned off for this AI in your settings." };
    const paths = Array.isArray(question.paths) ? question.paths : [];
    if (paths.length === 0) return { answer: "refuse", why: "It did not say which file." };
    if (paths.length > PATHS_MAX) return { answer: "refuse", why: "That is too many files at once. Do it in parts." };
    const real = [];
    for (const named of paths) {
      const read = realPathOf(named, folder);
      if (!read.ok) return { answer: "refuse", why: `That is not a file the app can check (${read.why}).` };
      real.push(read.path);
    }
    const outside = real.filter((path) => !within(folder, path));
    if (outside.length === 0) {
      if (kind === "write" && project && project.freedom === "ask") {
        const detail = String(question.detail ?? "");
        if (detail.length > SHOWN_WHOLE) return { answer: "refuse", why: "The change is too long to show the person whole. Make it in smaller parts." };
        return { answer: "ask", kind: "change", subject: { action: "write", paths: real.map((path) => shownIn(folder, path)), detail, label: String(question.label ?? "").slice(0, 300) } };
      }
      return { answer: "allow", paths: real };
    }
    if (policy.outside === "never") return { answer: "refuse", why: "Files outside the folder are set to Never in your settings." };
    return { answer: "ask", kind: "outside_folder", subject: { action: kind, paths: outside, label: String(question.label ?? "").slice(0, 300) } };
  }
  return { answer: "refuse", why: "This kind of tool is not one an AI may use here." };
}
