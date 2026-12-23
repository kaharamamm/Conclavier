// Running Conclavier by talking to the lead (H6, D229 to D235): what an AI may
// ask the app to change, how each kind starts, and the block it writes them
// in. No Electron and no records here: the tests read it with plain Node.
//
// What holds:
//
//   - An AI only writes the changes it wants, at the end of its answer. The
//     app checks each against this list and makes it as the person's own
//     action would be made, one transaction with its line in Activity.
//   - Nothing outside this list can be asked for. Its own limits, what it may
//     do, the rules of tools, permissions, sign-ins, accounts being added or
//     removed and deleting anything for good are not in it, and never will be
//     by learning. Adding a program that offers tools is (D271, the owner's
//     word): once on the person's yes where the AI may have read something
//     from outside, otherwise as it has learned.
//   - A critical kind always asks the person, whatever was learned. A kind
//     that learns asks until three yeses in a row; one undo or one No makes
//     it ask again.

import { SIZE_TEXT } from "../domain/brainstorm.mjs";

export const CHANGES_LABEL = "[Conclavier changes]";
export const APP_LABEL = "[Conclavier]";
export const YESES_TO_LEARN = 3;
export const MOST_AT_ONCE = 20;
export const MOST_LINES = 60;

// Each kind of change, as the person sees it in Settings. `start` is how it
// starts: "does" or "asks"; `fixed` means it always asks and cannot learn.
export const KINDS = {
  rename: { tag: "chats", group: "Chats and projects", words: "Rename a chat or a project", start: "does" },
  move_chat: { tag: "chats", group: "Chats and projects", words: "Move chats to another project", start: "does" },
  archive_chat: { tag: "chats", group: "Chats and projects", words: "Archive a chat, or bring one back", start: "does" },
  new_project: { tag: "projects", group: "Chats and projects", words: "Make a new project", start: "does" },
  archive_project: { tag: "projects", group: "Chats and projects", words: "Archive a project, or bring one back", start: "asks" },
  link_folder: { group: "Chats and projects", words: "Link a folder on your computer to a project", start: "asks", fixed: "a real folder" },
  note: { tag: "memory", group: "Memory and rules", words: "Add or correct a memory note", start: "does" },
  forget_note: { tag: "memory", group: "Memory and rules", words: "Forget a memory note", start: "does" },
  // A decided note is only what the person decided, and a brief is written
  // from them (D289): one the lead adds or corrects always asks (D299).
  decided_note: { group: "Memory and rules", words: "Add or correct a note of what you decided", start: "asks", fixed: "your decision" },
  rule: { tag: "rules", group: "Memory and rules", words: "Write, change or forget a rule", start: "asks" },
  skill_switch: { tag: "skills", group: "Skills", words: "Turn a skill on or off", start: "does" },
  // The lead keeps a new skill or lines added to one (D326): it asks, and
  // learns from the person's yeses like the kinds above, always with Undo.
  keep_skill: { tag: "skills", group: "Skills", words: "Keep a new skill or a change to one", start: "asks" },
  update_skill: { group: "Skills", words: "Bring in a changed original skill", start: "asks", fixed: "a changed original" },
  team: { tag: "team", group: "Team and settings", words: "Add or take out an AI of a chat\u{2019}s team, choose who leads", start: "does" },
  model: { tag: "settings", group: "Team and settings", words: "Change an AI\u{2019}s model or effort, or a chat\u{2019}s mode", start: "does" },
  set_account: { group: "Team and settings", words: "Change which Claude account a project uses", start: "asks", fixed: "your account" },
  stand_ins: { group: "Team and settings", words: "Let another AI or account stand in for a project", start: "asks", fixed: "your accounts" },
  app_settings: { tag: "settings", group: "Team and settings", words: "Change the theme, motion, or keeping imported chats up to date", start: "does" },
  // Services (H6): adding and removing always ask; a make always asks with its cost.
  service_add: { group: "Services", words: "Add a website or an API to Services", start: "asks", fixed: "a new service" },
  service_remove: { group: "Services", words: "Remove a service and forget its key", start: "asks", fixed: "removing a service" },
  spend: { group: "Services", words: "Make something with a service, which can cost credits", start: "asks", fixed: "it can cost credits" },
  // Programs that offer tools (D271): the lead adds one by itself, except the
  // one time it asks where it may have read something from outside.
  program_add: { tag: "programs", group: "Services", words: "Add a program that offers tools to the AIs", start: "does" },
  // A program tool's rule (D272): never "runs without asking" for one that
  // runs code, may cost, or may send, share, delete or install something.
  tool_rule: { tag: "programs", group: "Services", words: "Choose which program tools run without asking (never one that runs code, may cost, sends or deletes)", start: "does" },
  // Conclavier upgrading itself (D300, D301): the lead suggests, the person starts.
  build_team: { group: "Team and settings", words: "Suggest a team for a big job, which you set up", start: "asks", fixed: "you set it up" },
  upgrade: { group: "Conclavier", words: "Suggest an upgrade to Conclavier, which you start", start: "asks", fixed: "you start it" },
};
export const KIND_ORDER = Object.keys(KINDS);
export const NEVER_WORDS = "Its own limits, what it may do, the rules of tools, the outside-files rule, signing in, adding or removing accounts, deleting anything for good";

// Each change an AI may write: which kind it is, and its fields. A field is
// "id:<prefix>", "id?:<prefix>" (an id or null), "text", "text?", "bool",
// or a list of words.
export const FORMS = {
  rename_chat: { kind: "rename", fields: { chat: "id:cnv", title: "text" } },
  rename_project: { kind: "rename", fields: { project: "id:prj", name: "text" } },
  move_chat: { kind: "move_chat", fields: { chat: "id:cnv", project: "id?:prj" } },
  archive_chat: { kind: "archive_chat", fields: { chat: "id:cnv" } },
  restore_chat: { kind: "archive_chat", fields: { chat: "id:cnv" } },
  new_project: { kind: "new_project", fields: { name: "text" } },
  archive_project: { kind: "archive_project", fields: { project: "id:prj" } },
  restore_project: { kind: "archive_project", fields: { project: "id:prj" } },
  link_folder: { kind: "link_folder", fields: { project: "id:prj", folder: "text" } },
  add_note: { kind: "note", fields: { kind: ["decided", "tried", "fact", "about_you"], text: "text" } },
  change_note: { kind: "note", fields: { note: "id:mem", text: "text" } },
  forget_note: { kind: "forget_note", fields: { note: "id:mem" } },
  add_rule: { kind: "rule", fields: { text: "text", every_project: "bool?" } },
  change_rule: { kind: "rule", fields: { rule: "id:mem", text: "text" } },
  forget_rule: { kind: "rule", fields: { rule: "id:mem" } },
  skill_on: { kind: "skill_switch", fields: { skill: "id:skl", project: "id?:prj" } },
  skill_off: { kind: "skill_switch", fields: { skill: "id:skl", project: "id?:prj" } },
  update_skill: { kind: "update_skill", fields: { skill: "id:skl" } },
  add_skill: { kind: "keep_skill", fields: { name: "text", when: "text", text: "long" } },
  add_to_skill: { kind: "keep_skill", fields: { skill: "id:skl", add: "long" } },
  add_to_team: { kind: "team", fields: { ai: "id:con" } },
  remove_from_team: { kind: "team", fields: { seat: "id:par" } },
  set_lead: { kind: "team", fields: { seat: "id:par" } },
  set_model: { kind: "model", fields: { seat: "id:par", model: "text" } },
  set_effort: { kind: "model", fields: { seat: "id:par", effort: "text?" } },
  set_mode: { kind: "model", fields: { mode: ["direct", "group", "orchestra"] } },
  set_account: { kind: "set_account", fields: { project: "id:prj", account: "id:con" } },
  stand_ins: { kind: "stand_ins", fields: { project: "id:prj", on: "bool" } },
  set_theme: { kind: "app_settings", fields: { theme: ["dark", "light"] } },
  reduce_motion: { kind: "app_settings", fields: { on: "bool" } },
  keep_imports: { kind: "app_settings", fields: { on: "bool" } },
  add_website: { kind: "service_add", fields: { address: "text", name: "text?", project: "id?:prj" } },
  // Its own reading below: a name on Conclavier's list, or a description.
  add_service: { kind: "service_add", fields: {} },
  remove_service: { kind: "service_remove", fields: { service: "id:svc" } },
  // Its own reading below: the service, what it makes, and that make's fields.
  make: { kind: "spend", fields: {} },
  // Its own reading below: a program Claude Code uses, or a name and how it starts.
  add_program: { kind: "program_add", fields: {} },
  set_tool_rule: { kind: "tool_rule", fields: { program: "id:prg", tool: "text", rule: ["does", "asks", "off"] } },
  suggest_upgrade: { kind: "upgrade", fields: { what: "text", why: "text" } },
  suggest_team: { kind: "build_team", fields: { why: "text", lead: "text", who: "text" } },
};
const MOST_VALUES = 16;

const ID = /^[a-z]{2,5}_[A-Za-z0-9_-]{12}$/;

// One line of the block, read: { do, kind, args } or { bad: why }.
export function readLine(line) {
  let value;
  try {
    value = JSON.parse(line);
  } catch {
    return { bad: "It was not one change in the form the app reads." };
  }
  if (value === null || typeof value !== "object" || Array.isArray(value)) return { bad: "It was not one change in the form the app reads." };
  const name = value.do;
  const form = typeof name === "string" && Object.hasOwn(FORMS, name) ? FORMS[name] : null;
  if (!form) return { bad: `\u{201c}${String(name ?? "").slice(0, 40)}\u{201d} is not a change the app lets an AI make.` };
  if (name === "make") return readMake(value);
  if (name === "add_service") return readAddService(value);
  if (name === "add_program") return readAddProgram(value);
  const args = {};
  for (const [field, shape] of Object.entries(form.fields)) {
    const given = value[field];
    if (Array.isArray(shape)) {
      if (!shape.includes(given)) return { bad: `${field} must be one of ${shape.join(", ")}.` };
      args[field] = given;
    } else if (shape.startsWith("id")) {
      const optional = shape.startsWith("id?");
      const prefix = shape.split(":")[1];
      if (optional && (given === null || given === undefined)) args[field] = null;
      else if (typeof given === "string" && ID.test(given) && given.startsWith(`${prefix}_`)) args[field] = given;
      else return { bad: `${field} is not an id the app gave.` };
    } else if (shape === "long") {
      if (typeof given === "string" && given.trim() !== "" && given.length <= 12_000) args[field] = given.trim();
      else return { bad: `${field} is missing, or longer than 12,000 characters.` };
    } else if (shape === "text" || shape === "text?") {
      if (shape === "text?" && (given === null || given === undefined || given === "")) args[field] = null;
      else if (typeof given === "string" && given.trim() !== "" && given.length <= 2000) args[field] = given.trim();
      else return { bad: `${field} is missing.` };
    } else if (shape === "bool" || shape === "bool?") {
      if (shape === "bool?" && (given === undefined || given === null)) args[field] = false;
      else if (typeof given === "boolean") args[field] = given;
      else return { bad: `${field} must be true or false.` };
    }
  }
  return { do: name, kind: name === "add_note" && args.kind === "decided" ? "decided_note" : form.kind, args };
}

// A make: { service, what, values }, its values checked against its
// description when the manager checks the change.
function readMake(value) {
  if (typeof value.service !== "string" || !ID.test(value.service) || !value.service.startsWith("svc_")) return { bad: "service is not an id the app gave." };
  if (typeof value.what !== "string" || !/^[a-z][a-z0-9_]{0,39}$/.test(value.what)) return { bad: "what must be the id of something the service makes." };
  const values = {};
  for (const [key, one] of Object.entries(value)) {
    if (["do", "service", "what"].includes(key)) continue;
    if (Object.keys(values).length >= MOST_VALUES || !/^[a-z][a-z0-9_]{0,39}$/.test(key)) return { bad: `${key.slice(0, 40)} is not a field the app reads.` };
    if (!(["number", "boolean"].includes(typeof one) || (typeof one === "string" && one.length <= 10_000))) return { bad: `${key} must be text, a number, or true or false.` };
    values[key] = one;
  }
  return { do: "make", kind: "spend", args: { service: value.service, what: value.what, values } };
}

// A service added: from Conclavier's list by its name there, or from a
// description the AI wrote from the service's documentation.
function readAddService(value) {
  if (typeof value.from_list === "string" && value.description === undefined) {
    if (!/^[a-z][a-z0-9_]{0,39}$/.test(value.from_list)) return { bad: "from_list is not a name on Conclavier's list." };
    return { do: "add_service", kind: "service_add", args: { from_list: value.from_list, description: null, docs: null } };
  }
  if (value.description && typeof value.description === "object" && !Array.isArray(value.description) && value.from_list === undefined) {
    if (value.docs !== undefined && value.docs !== null && !(typeof value.docs === "string" && value.docs.length <= 500)) return { bad: "docs must be the address of its documentation." };
    return { do: "add_service", kind: "service_add", args: { from_list: null, description: value.description, docs: value.docs ?? null } };
  }
  return { bad: "add_service takes either from_list or a description." };
}

// A program added: one Claude Code uses on this computer, by its name there,
// or a name and how it is started.
function readAddProgram(value) {
  if (typeof value.from_claude_code === "string" && value.line === undefined) {
    if (!/^[A-Za-z0-9][A-Za-z0-9 _.-]{0,39}$/.test(value.from_claude_code)) return { bad: "from_claude_code is not a name on the list of Claude Code's programs." };
    return { do: "add_program", kind: "program_add", args: { from_claude_code: value.from_claude_code, name: null, line: null } };
  }
  if (typeof value.line === "string" && value.from_claude_code === undefined) {
    if (typeof value.name !== "string" || value.name.trim() === "" || value.name.length > 40) return { bad: "name must be a name of up to 40 characters." };
    if (value.line.trim() === "" || value.line.length > 2000) return { bad: "line must say how the program is started." };
    return { do: "add_program", kind: "program_add", args: { from_claude_code: null, name: value.name.trim(), line: value.line.trim() } };
  }
  return { bad: "add_program takes either from_claude_code, or a name and a line." };
}

// Where the block starts in an answer, or -1: the label on a line of its own.
export function blockStart(text) {
  const match = /(^|\n)[ \t]*(?:\*\*)?\[(?:Conclavier|Hermesona) changes\](?:\*\*)?[ \t]*(\r?\n|$)/.exec(String(text ?? ""));
  return match ? match.index + match[1].length : -1;
}

// The answer as the person reads it: everything before the block.
export function shownText(text) {
  const at = blockStart(text);
  return at < 0 ? String(text ?? "") : String(text).slice(0, at).replace(/\s+$/, "");
}

// The changes an answer asks for, in order. Fences and blank lines are
// passed over; every other line is one change, or a line the app could not
// read, which is said back to the AI.
export function readChanges(text) {
  const at = blockStart(text);
  if (at < 0) return { found: false, changes: [], bad: [] };
  const lines = String(text).slice(at).split(/\r?\n/).slice(1);
  const changes = [];
  const bad = [];
  for (const raw of lines) {
    const line = raw.trim();
    if (line === "" || line.startsWith("```")) continue;
    if (changes.length + bad.length >= MOST_LINES) {
      bad.push({ line: line.slice(0, 120), why: `More than ${MOST_LINES} lines: the rest were not read.` });
      break;
    }
    const read = readLine(line);
    if (read.bad) bad.push({ line: line.slice(0, 120), why: read.bad });
    else changes.push(read);
  }
  return { found: true, changes, bad };
}

// What the answering AI is told: the approved words (design section 4), the
// forms, and then what it may name.
export const MANAGE_INSTRUCTIONS = [
  "You can also run Conclavier for the person: their projects and chats, memory notes and rules, skills, and the team and settings of a chat. The names of their projects and chats on this account are listed below, with their ids. To change something, end your answer with a block labelled [Conclavier changes] holding one change per line, in the form shown below. The app makes the changes it allows, asks the person about the rest, and tells you in the next message what was done and what was refused. Do only what the person asked or would clearly want; say in your answer what you are changing. You cannot change your own limits, what you may do, accounts or sign-ins, and the app refuses anything it does not list.",
].join("\n");

export const FORM_LINES = [
  '{"do":"rename_chat","chat":"<chat id>","title":"<new title>"}',
  '{"do":"move_chat","chat":"<chat id>","project":"<project id, or null for no project>"}',
  '{"do":"archive_chat","chat":"<chat id>"}   and   {"do":"restore_chat","chat":"<chat id>"}',
  '{"do":"new_project","name":"<name>"}',
  '{"do":"rename_project","project":"<project id>","name":"<new name>"}',
  '{"do":"archive_project","project":"<project id>"}   and   {"do":"restore_project","project":"<project id>"}',
  '{"do":"link_folder","project":"<project id>","folder":"<full path of a git repository>"}',
  '{"do":"add_note","kind":"decided | tried | fact | about_you","text":"<the note>"}',
  '{"do":"change_note","note":"<note id>","text":"<the note as it should read>"}',
  '{"do":"forget_note","note":"<note id>"}',
  '{"do":"add_rule","text":"<the rule>","every_project":false}',
  '{"do":"change_rule","rule":"<rule id>","text":"<the rule as it should read>"}',
  '{"do":"forget_rule","rule":"<rule id>"}',
  '{"do":"skill_on","skill":"<skill id>","project":"<project id, or null for every project>"}   and   {"do":"skill_off", ...the same}',
  '{"do":"update_skill","skill":"<skill id>"}   (brings in a changed original)',
  '{"do":"add_skill","name":"<a-new-name>","when":"<when to use it, in one line>","text":"<the whole way of working>"}   and   {"do":"add_to_skill","skill":"<skill id>","add":"<the lines to add>"}   (keeps the person\u{2019}s way of working as a skill; nothing about tools, permissions, keys or money)',
  '{"do":"add_to_team","ai":"<AI id>"}   {"do":"remove_from_team","seat":"<seat id>"}   {"do":"set_lead","seat":"<seat id>"}',
  '{"do":"set_model","seat":"<seat id>","model":"<a model listed for it>"}   {"do":"set_effort","seat":"<seat id>","effort":"<a word, or null>"}',
  '{"do":"set_mode","mode":"direct | group | orchestra"}   (this chat)',
  '{"do":"set_account","project":"<project id>","account":"<account id>"}   {"do":"stand_ins","project":"<project id>","on":true}',
  '{"do":"set_theme","theme":"dark | light"}   {"do":"reduce_motion","on":true}   {"do":"keep_imports","on":true}   (keep imported Claude Code chats up to date)',
  '{"do":"add_website","address":"<https address>","name":"<name, or null>","project":"<project id to show it as a tab in, or null>"}',
  '{"do":"add_service","from_list":"<a name on Conclavier\u{2019}s list>"}   or   {"do":"add_service","description":{...},"docs":"<its documentation\u{2019}s address>"}',
  '{"do":"remove_service","service":"<service id>"}',
  '{"do":"set_tool_rule","program":"<program id>","tool":"<tool name>","rule":"does | asks | off"}   (does: it runs without asking)',
  '{"do":"add_program","from_claude_code":"<a name on the list of Claude Code\u{2019}s programs>"}   or   {"do":"add_program","name":"<name>","line":"<how it is started, such as uvx some-mcp-server>"}',
];

// The programs part (D271): what the AI is told about adding programs that offer tools.
export const PROGRAM_INSTRUCTIONS = "You can also add programs that offer tools (MCP servers) to Conclavier when the work needs them; the team's AIs then have their tools. Add one when it helps the person's work, and say in your answer what you added and why. A program runs on the person's computer: add only one you know, from its own documentation or from the programs their Claude Code already uses, listed below. One that needs a key is added by the person in Services. Its tools that only read are used without asking; the others ask the person each time. You can choose which of a program's tools run without asking (set_tool_rule): let one run without asking when it only reads or makes small changes the person can see, so they are not asked the same thing again and again. A tool that runs code, may cost, or may send, share, delete or install something always asks, and a new or changed tool waits for the person to look at it.";

// Conclavier upgrading itself (design/h7-self-upgrade, section 4, approved by
// the owner, D301): told only where Conclavier's own folder is linked.
export const UPGRADE_INSTRUCTIONS = "If you find something in Conclavier itself that holds the work back (a tool that is missing, a fault, a slow step), you may suggest an upgrade with one line: {\"do\":\"suggest_upgrade\",\"what\":\"\u{2026}\",\"why\":\"\u{2026}\"}. The person decides whether it starts. At most one per answer, and never one the person already turned down.";

// A team for a big job, suggested in a chat with one AI (H8, D358): the words
// about one AI or a team are the approved ones; the form is approved
// too (D359).
export const TEAM_INSTRUCTIONS = `${SIZE_TEXT} In this chat, when a team is better, you may suggest it: add one line to the changes at the end of your answer, in the block labelled ${CHANGES_LABEL}, not among your words: {"do":"suggest_team","why":"\u{2026}","lead":"<name>","who":"<name>: what it does; <name>: what it does"}. The person decides. Never suggest one the person already turned down here, and suggest none for a small job.`;

// The services part (design section 4): added only when the person has a
// service, or Conclavier's list has one to add.
export const MAKE_INSTRUCTIONS = "You can also have things made with the person's services. Each make can cost them money, so the app always shows them what will be made and its cost (or that its cost is not known) and makes nothing until they say yes. Ask only for what they asked for, and say in your answer what you asked for and why. To ask, add a line to your changes: {\"do\":\"make\",\"service\":\"<service id>\",\"what\":\"<make id>\", \u{2026}its fields}. Their services:";
export const DESCRIBE_INSTRUCTIONS = "To add an API that is not on Conclavier's list, write its description from its documentation, as JSON: {\"name\", \"host\" (the API's host only), \"key\":{\"header\",\"prefix\"}, \"keyVar\" (optional: the usual name of its key on a computer, ending in KEY or TOKEN), \"makes\":[{\"id\", \"words\", \"kind\" (audio, image, video, 3d model or file), \"fields\":{\"<name>\":{\"type\":\"text\",\"max\"} or {\"type\":\"number\",\"min\",\"max\"} or {\"type\":\"one of\",\"of\":[...]} or {\"type\":\"yes or no\"}, with \"optional\":true where it may be left out}, \"request\":{\"method\",\"path\",\"body\" with \"${field}\" where a field goes}, \"result\":{\"reply\":\"file\"} or {\"job\":{\"id\",\"check\":{\"method\":\"GET\",\"path\" with {id}},\"every\",\"most\",\"state\",\"done\":[...],\"failed\":[...],\"file\"}}, \"cost\" (credits, if the docs say)}], \"credits\":{\"method\":\"GET\",\"path\",\"left\"} if it reports them}. Use only what the documentation says, and say in your answer what you could not find. The app checks it and shows it to the person before anything is added.";

// The block the AI is given, from what the manager found (manager.mjs).
export function appBlockText({ projects, chats, chatsMore = 0, notes, skills, team, ais, accounts, results, services = null, programs = null, upgrade = false, builders = null }) {
  const out = [MANAGE_INSTRUCTIONS, "", "Forms, one per line:", ...FORM_LINES];
  if (upgrade) out.push("", UPGRADE_INSTRUCTIONS);
  if (builders) out.push("", TEAM_INSTRUCTIONS, `The AIs a team can have: ${builders.join(", ")}.`);
  if (results.length > 0) out.push("", "What happened to the changes of your last answer:", ...results.map((line) => `- ${line}`));
  out.push("", "Projects:", ...(projects.length ? projects.map((p) => `- ${p.id}  ${p.name}${p.archived ? "  (archived)" : ""}${p.here ? "  (this chat is in it)" : ""}${p.folder ? "  (folder linked)" : ""}`) : ["- none"]));
  out.push("", `Chats${chatsMore ? `, the newest ${chats.length}` : ""}:`, ...(chats.length ? chats.map((c) => `- ${c.id}  ${c.title}  in ${c.project ?? "no project"}${c.archived ? "  (archived)" : ""}${c.here ? "  (this chat)" : ""}`) : ["- none"]));
  if (chatsMore) out.push(`  and ${chatsMore} older chats not listed.`);
  out.push("", "Memory of this chat's project (ids for changing or forgetting):", ...(notes.length ? notes.map((n) => `- ${n.id}  ${n.kind === "rule" ? "rule" : n.kind}: ${n.body}`) : ["- none"]));
  out.push("", "Skills:", ...(skills.length ? skills.map((s) => `- ${s.id}  ${s.name}  (${s.where})`) : ["- none"]));
  out.push("", "This chat's team:", ...(team.length ? team.map((s) => `- ${s.id}  ${s.name}  model ${s.model ?? "none"}${s.models.length ? ` (listed: ${s.models.join(", ")})` : ""}${s.effort ? `, effort ${s.effort}` : ""}${s.lead ? "  (leads)" : ""}`) : ["- none"]));
  out.push("", "AIs that can be added to a team:", ...(ais.length ? ais.map((a) => `- ${a.id}  ${a.name}`) : ["- none"]));
  if (accounts.length) out.push("", "Claude accounts:", ...accounts.map((a) => `- ${a.id}  ${a.name}`));
  if (services) {
    out.push("", "Services the person added:", ...(services.added.length ? services.added.map((s) => `- ${s.id}  ${s.name}  (${s.kind === "api" ? `API on ${s.host}${s.keyed ? "" : ", no key yet"}` : `website ${s.host}`})`) : ["- none"]));
    out.push("", "Conclavier's list (add_service from_list):", ...services.list.map((s) => `- ${s.id}  ${s.name}${s.added ? "  (added)" : ""}`));
    out.push("", DESCRIBE_INSTRUCTIONS);
    if (services.makes.length) {
      out.push("", MAKE_INSTRUCTIONS);
      for (const s of services.makes) {
        out.push(`- ${s.id}  ${s.name}  credits left: ${s.credits === null ? "not known" : s.credits.toLocaleString("en-US")}`);
        for (const m of s.makes) out.push(`  ${m.id} (${m.words}): ${m.fields.join("; ")}`);
      }
    }
  }
  if (programs) {
    out.push("", PROGRAM_INSTRUCTIONS);
    out.push("", "Programs in Conclavier, with their tools:");
    if (programs.added.length === 0) out.push("- none");
    for (const p of programs.added) {
      out.push(`- ${p.id}  ${p.name}  (${p.runs})`);
      for (const t of p.tools) out.push(`  ${t.name}: ${t.rule === "does" ? "runs without asking" : t.rule === "asks" ? "asks" : "off"}${t.state !== "ok" ? "  (new or changed: the person looks at it first)" : t.risky ? `  (always asks: ${t.risky})` : ""}`);
    }
    out.push("", "Programs the person's Claude Code uses on this computer (add_program from_claude_code):", ...(programs.claudeCode.length ? programs.claudeCode.map((p) => `- ${p.name}  ${p.line}${p.added ? "  (in Conclavier)" : ""}`) : ["- none"]));
  }
  return out.join("\n");
}
