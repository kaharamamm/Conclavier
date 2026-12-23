// Running Conclavier by talking to the lead (H6, D229 to D235).
//
// The AI answering the person (in a direct chat, the chat's AI; in a Team
// Lead chat, the lead, in its direct answer or its report) may end its answer
// with changes it wants made (kinds.mjs). This file reads them once, when the
// answer is complete, and for each one:
//
//   - checks it against the list, against what exists, and against the
//     account: nothing of a project on another Claude account is named to the
//     AI or changed for it (D210 to D212); the sample stays apart;
//   - makes it with the app's own action, as the person's press would, so
//     that each is one transaction with its line in Activity; or keeps it to
//     ask the person, where the kind asks;
//   - keeps it, with what is needed to undo it while the thing has not
//     changed since.
//
// Learning (the person's words, 13 December 2026): a kind that asks moves to
// doing it by itself after three yeses in a row; a kind that does goes back
// to asking after one undo, or one No, until it has three yeses again. A
// critical kind always asks; what is not in the list never happens. The
// person can pin any kind that learns to "Always ask" or "Always do".
//
// Programs that offer tools (D271, the owner's word, 13 December 2026): the
// lead adds one by itself, from the programs the person's Claude Code uses or
// from a name and how it is started, with the person's own functions
// (programs/book.mjs). It asks once where an AI of the chat has read from
// outside (the web, a website tab, a research browser, a program's answers),
// since a page could ask an AI to add a program; the person's answer about
// that program is kept, and it is not asked about again: after a yes it is
// added by itself, after a no it is refused without asking.
//
// No Electron in this file: the tests call it with plain Node.

import { isAbsolute } from "node:path";
import { InputError } from "../domain/validate.mjs";
import { cleanNote } from "../domain/memory.mjs";
import { isId, newId } from "../store/ids.mjs";
import { CHANGES_LABEL, KINDS, KIND_ORDER, MAKE_INSTRUCTIONS, MOST_AT_ONCE, YESES_TO_LEARN, appBlockText, readChanges } from "./kinds.mjs";
import { checkDescription } from "../services/describe.mjs";
import { readSuggestion } from "../domain/skills.mjs";

const short = (text, max = 80) => {
  const one = String(text ?? "").replace(/\s+/g, " ").trim();
  return one.length > max ? `${one.slice(0, max - 1)}\u{2026}` : one;
};
const q = (text) => `\u{201c}${short(text, 70)}\u{201d}`;
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const parse = (json, fallback) => {
  try {
    return json ? JSON.parse(json) : fallback;
  } catch {
    return fallback;
  }
};
const same = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
const CHATS_LISTED = 150;
const NOTES_LISTED = 60;

export function createManager({ db, records, memory, skills, requests, copies = () => null, service, services = null, programs = null, log = () => {} }) {
  // What starts a program to read its tools, and Claude Code's programs (D271),
  // given by the window that has them (shell/window.mjs).
  let programHost = null;
  let claudeCode = () => [];
  // A make is never undone; a service makes one thing at a time.
  const UNDOABLE_NEVER = new Set(["make", "remove_service", "suggest_upgrade", "suggest_team"]);
  // The project whose folder is Conclavier's own repository (D301), or null.
  const selfProject = () => (db.version >= 7 && copies() ? (db.all("SELECT * FROM project_folders").find((row) => copies().isSelf?.(row)) ?? null) : null);
  // Each service's makes, one after the other; what each make is doing now;
  // the steps of runs that wait for their makes to be answered and made.
  const queues = new Map();
  const doing = new Map();
  const waiters = new Map();
  let tell = () => {};
  // A make the app was making when it closed: whether it was made is not known.
  if (db.version >= 13) {
    // A program the app was adding when it closed (D271): not known whether it is in Services.
    const programs_ = db.all("SELECT id FROM app_changes WHERE state = 'making' AND do = 'add_program'");
    if (programs_.length > 0) records.tx(() => { for (const row of programs_) records.update("app_changes", row.id, { state: "failed", why: "The app closed while it was adding this program: look in Services whether it is there." }); });
    const open = db.all("SELECT id, conversation_id FROM app_changes WHERE state = 'making'");
    if (open.length > 0)
      records.tx(() => {
        for (const row of open) records.update("app_changes", row.id, { state: "unknown", why: "The app closed while the service was making it: whether it was made or charged is not known." });
        records.event({ type: "service.makes_left", summary: `${plural(open.length, "make")} that the app was waiting for when it closed: whether ${open.length === 1 ? "it was" : "they were"} made or charged is not known. Nothing was sent again.`, data: { changes: open.map((row) => row.id) } });
      });
  }
  // ---- where a chat is, and what is on its account -------------------------------------
  const claudeAccount = (projectId) => requests.accountOf(projectId ?? null, "claude-code")?.id ?? null;
  function hereOf(conversationId) {
    const conversation = records.byId("conversations", conversationId);
    if (!conversation) return null;
    return { conversation, project: conversation.project_id ? records.byId("projects", conversation.project_id) : null, account: claudeAccount(conversation.project_id) };
  }
  const ownProject = (here, project) => Boolean(project) && project.origin === "local" && claudeAccount(project.id) === here.account;
  const ownChat = (here, chat) => Boolean(chat) && chat.origin !== "fixture" && (chat.project_id ? ownProject(here, records.byId("projects", chat.project_id)) : claudeAccount(null) === here.account);
  const projectName = (id) => (id ? (records.byId("projects", id)?.name ?? "a project") : "no project");

  // ---- what each kind does now -----------------------------------------------------------
  function trustOf(kind) {
    const row = db.get("SELECT * FROM lead_trust WHERE kind = ?", kind);
    const meta = KINDS[kind];
    return row ? { kind, state: row.state, yeses: row.yeses, pin: row.pin, why: row.why, at: row.changed_at } : { kind, state: meta.start, yeses: 0, pin: "learn", why: "start", at: null };
  }
  function saveTrust(trust) {
    db.run(
      "INSERT INTO lead_trust (kind, state, yeses, pin, why, changed_at) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT (kind) DO UPDATE SET state = excluded.state, yeses = excluded.yeses, pin = excluded.pin, why = excluded.why, changed_at = excluded.changed_at",
      trust.kind,
      trust.state,
      trust.yeses,
      trust.pin,
      trust.why,
      records.iso(),
    );
  }
  // Whether a kind is made by itself, or asked.
  function doesItself(kind) {
    if (KINDS[kind].fixed) return false;
    const trust = trustOf(kind);
    if (trust.pin === "ask") return false;
    if (trust.pin === "do") return true;
    return trust.state === "does";
  }
  const learns = (kind) => !KINDS[kind].fixed && trustOf(kind).pin === "learn";

  // A yes, No or undo the person gave outside a chat's changes, such as a
  // skill the lead suggested in a run (D326): learned as the same kind.
  function learnFrom(kind, outcome, { subjectId = null, conversationId = null, by = "The lead" } = {}) {
    if (!KINDS[kind] || !learns(kind)) return;
    const conversation = conversationId ? records.byId("conversations", conversationId) : null;
    records.tx(() => {
      const trust = trustOf(kind);
      if (outcome !== "yes") {
        if (trust.state !== "asks" || trust.yeses !== 0) saveTrust({ ...trust, state: "asks", yeses: 0, why: outcome === "undo" ? "undo" : "no" });
        return;
      }
      const yeses = trust.yeses + 1;
      if (trust.state === "asks" && yeses >= YESES_TO_LEARN) {
        saveTrust({ ...trust, state: "does", yeses: 0, why: "yeses" });
        records.event({ actor: "app", type: "lead.learnt", projectId: conversation?.project_id ?? null, conversationId, subjectId, summary: `You said yes ${YESES_TO_LEARN} times in a row to: ${KINDS[kind].words}. ${by} does that by itself from now on and shows it with Undo.`, data: { kind, state: "does" } });
      } else if (trust.state === "asks") saveTrust({ ...trust, yeses });
    });
  }

  // ---- each change: checked, described, made, and undone ----------------------------------
  // `check` gives { ok: false, why } or { ok: true, words, wish, detail, ... }.
  // `make` does it and gives the detail needed to undo it. `undo` makes it back.
  // A service already waiting for the person's yes, in this answer or an
  // earlier one, is not asked for twice: two yeses would add it twice.
  const waitingService = (test, exceptId) =>
    db.all("SELECT id, args_json FROM app_changes WHERE state = 'asking' AND do IN ('add_service', 'add_website')").some((row) => row.id !== exceptId && test(parse(row.args_json, {})));
  const hostOf = (address) => {
    try {
      return new URL(/^https?:\/\//i.test(address) ? address : `https://${address}`).hostname;
    } catch {
      return null;
    }
  };

  // ---- programs (D271) ------------------------------------------------------------------------
  const quoteWord = (word) => (/\s/.test(word) ? `"${word}"` : word);
  // What the person's own Add would be given for this change, and the program it means.
  function programGiven(args) {
    let given;
    if (args.from_claude_code) {
      const entry = claudeCode().find((one) => one.name.toLowerCase() === String(args.from_claude_code).toLowerCase());
      if (!entry) return { why: `${short(args.from_claude_code, 40)} is not one of the programs Claude Code uses on this computer.` };
      given = isAbsolute(entry.command) ? { name: entry.name.slice(0, 40), line: entry.args.map(quoteWord).join(" "), folder: { program: entry.command }, settings: entry.settings ?? null } : { name: entry.name.slice(0, 40), line: entry.line, settings: entry.settings ?? null };
    } else given = { name: args.name, line: args.line };
    let made;
    try {
      made = programs.draft(given);
    } catch (error) {
      if (error instanceof InputError) return { why: error.message };
      throw error;
    }
    if (made.transport !== "stdio") return { why: "A program at an address is added by the person in Services." };
    const there = programs.sameAs(made);
    if (there) return { why: `${there.name} is in Services already, started the same way.` };
    return { given, made, key: JSON.stringify([made.command, made.args]) };
  }
  // The person's last answer about adding this program, asked of them: "yes", "no" or null.
  function programAnswer(key) {
    for (const row of db.all("SELECT how, detail_json FROM app_changes WHERE do = 'add_program' AND how IN ('yes', 'no') ORDER BY decided_at DESC")) if (parse(row.detail_json, {})?.program === key) return row.how;
    return null;
  }
  // Whether an AI of this chat has read anything from outside: the web, a website tab, a research browser or a program's answers.
  const OUTSIDE = ["web", "site", "browse", "program"];
  const fromOutside = (used) => Boolean(used) && (OUTSIDE.some((kind) => Number(used.counts?.[kind] ?? used[kind]) > 0) || (Array.isArray(used.lines) && used.lines.some((line) => OUTSIDE.includes(line?.kind))));
  function readOutside(conversationId) {
    if (db.all("SELECT data_json FROM events WHERE conversation_id = ? AND type = 'request.tools_used'", conversationId).some((row) => fromOutside(parse(row.data_json, null)))) return true;
    return db.all("SELECT tasks.used_json FROM tasks JOIN runs ON runs.id = tasks.run_id WHERE runs.conversation_id = ? AND tasks.used_json IS NOT NULL", conversationId).some((row) => fromOutside(parse(row.used_json, null)));
  }
  const GUARD_NOTE = "It asks you this once: an AI of this chat read from outside (the web, a website or a program's answers), and a page could ask an AI to add a program. Whatever you answer is kept for this program, and you are not asked about it again.";

  function checkOf(here, change) {
    const { args } = change;
    const chat = (id) => {
      const row = isId(id, "cnv") ? records.byId("conversations", id) : null;
      if (!row) return { why: "There is no such chat." };
      if (!ownChat(here, row)) return { why: "That chat is not one the app may change for you here." };
      return { row };
    };
    const project = (id, { archived = false } = {}) => {
      const row = isId(id, "prj") ? records.byId("projects", id) : null;
      if (!row) return { why: "There is no such project." };
      if (!ownProject(here, row)) return { why: "That project is not one the app may change for you here." };
      if (!archived && row.archived_at) return { why: `${q(row.name)} is archived.` };
      return { row };
    };
    const seatOf = (id, mode) => {
      const row = isId(id, "par") ? records.byId("participants", id) : null;
      if (!row || row.conversation_id !== here.conversation.id || row.removed_at || (mode && row.mode !== mode)) return { why: "That seat is not in this chat." };
      return { row };
    };
    const noteOf = (id, rule) => {
      const row = isId(id, "mem") ? records.byId("memory_items", id) : null;
      const seen = row ? memory.notesOf(here.conversation, ["kept", "forgotten"]).some((note) => note.id === row.id) : false;
      if (!row || !seen) return { why: `There is no such ${rule ? "rule" : "note"} in this chat\u{2019}s memory.` };
      if (rule !== (row.kind === "rule")) return { why: rule ? "That is a note, not a rule." : "That is a rule: rules are changed as rules." };
      return { row };
    };
    const skillOf = (id) => {
      const row = isId(id, "skl") ? db.get("SELECT * FROM skills WHERE id = ? AND removed_at IS NULL", id) : null;
      return row ? { row } : { why: "There is no such skill." };
    };
    switch (change.do) {
      case "rename_chat": {
        const found = chat(args.chat);
        if (found.why) return { ok: false, why: found.why };
        return { ok: true, words: `Renamed ${q(found.row.title)} to ${q(args.title)}`, wish: `rename ${q(found.row.title)} to ${q(args.title)}`, target: found.row.id };
      }
      case "rename_project": {
        const found = project(args.project, { archived: true });
        if (found.why) return { ok: false, why: found.why };
        return { ok: true, words: `Renamed the project ${q(found.row.name)} to ${q(args.name)}`, wish: `rename the project ${q(found.row.name)} to ${q(args.name)}`, target: found.row.id };
      }
      case "move_chat": {
        const found = chat(args.chat);
        if (found.why) return { ok: false, why: found.why };
        if (args.project) {
          const to = project(args.project);
          if (to.why) return { ok: false, why: to.why };
        }
        return { ok: true, words: `Moved ${q(found.row.title)} to ${args.project ? projectName(args.project) : "no project"}`, wish: `move ${q(found.row.title)} to ${projectName(args.project)}`, target: found.row.id, group: `move:${args.project}`, groupWords: (n) => `Moved ${plural(n, "chat")} to ${projectName(args.project)}` };
      }
      case "archive_chat":
      case "restore_chat": {
        const found = chat(args.chat);
        if (found.why) return { ok: false, why: found.why };
        const archive = change.do === "archive_chat";
        return { ok: true, words: `${archive ? "Archived" : "Brought back"} ${q(found.row.title)}`, wish: `${archive ? "archive" : "bring back"} ${q(found.row.title)}`, target: found.row.id, group: change.do, groupWords: (n) => `${archive ? "Archived" : "Brought back"} ${plural(n, "chat")}` };
      }
      case "new_project":
        return { ok: true, words: `Made the project ${q(args.name)}`, wish: `make a project called ${q(args.name)}` };
      case "archive_project":
      case "restore_project": {
        const found = project(args.project, { archived: true });
        if (found.why) return { ok: false, why: found.why };
        const archive = change.do === "archive_project";
        return { ok: true, words: `${archive ? "Archived" : "Brought back"} the project ${q(found.row.name)}`, wish: `${archive ? "archive" : "bring back"} the project ${q(found.row.name)}`, target: found.row.id };
      }
      case "link_folder": {
        const found = project(args.project);
        if (found.why) return { ok: false, why: found.why };
        if (!copies()) return { ok: false, why: "Projects cannot have a folder in this build." };
        return { ok: true, words: `Linked ${args.folder} to ${q(found.row.name)}`, wish: `link a folder to ${found.row.name}`, title: `link a folder to ${found.row.name}`, exact: args.folder, note: `Runs in ${found.row.name} would then work on a copy of this folder. Your folder itself is only changed when you press Bring in.`, target: found.row.id };
      }
      case "add_note":
        if (args.kind === "decided") return { ok: true, words: `Added a note of what you decided: ${q(args.text)}`, wish: `add a note that you decided: ${q(args.text)}`, note: "A decided note is kept as your decision, and a brief is written from these notes." };
        return { ok: true, words: `Added a note: ${q(args.text)}`, wish: `add a note: ${q(args.text)}`, group: "add_note", groupWords: (n) => `Added ${plural(n, "note")}` };
      case "change_note": {
        const found = noteOf(args.note, false);
        if (found.why) return { ok: false, why: found.why };
        if (found.row.state !== "kept") return { ok: false, why: "That note is forgotten." };
        // Correcting what the person decided always asks, as adding it does (D299).
        if (found.row.kind === "decided") change.kind = "decided_note";
        return { ok: true, words: `Corrected a note to ${q(args.text)}`, wish: `correct the note ${q(found.row.body)} to ${q(args.text)}`, target: found.row.id };
      }
      case "forget_note": {
        const found = noteOf(args.note, false);
        if (found.why) return { ok: false, why: found.why };
        return { ok: true, words: `Forgot the note ${q(found.row.body)}`, wish: `forget the note ${q(found.row.body)}`, target: found.row.id, group: "forget_note", groupWords: (n) => `Forgot ${plural(n, "note")}` };
      }
      case "add_rule": {
        const where = args.every_project ? "every project" : here.project ? here.project.name : "this chat";
        return { ok: true, words: `Wrote a rule for ${where}: ${q(args.text)}`, wish: `write a rule for ${where}`, title: `write a rule for ${where}`, exact: args.text, quote: true };
      }
      case "change_rule": {
        const found = noteOf(args.rule, true);
        if (found.why) return { ok: false, why: found.why };
        if (found.row.state !== "kept") return { ok: false, why: "That rule is forgotten." };
        return { ok: true, words: `Changed a rule to ${q(args.text)}`, wish: "change a rule", title: "change a rule", exact: args.text, quote: true, note: `It said: ${short(found.row.body, 200)}`, target: found.row.id };
      }
      case "forget_rule": {
        const found = noteOf(args.rule, true);
        if (found.why) return { ok: false, why: found.why };
        return { ok: true, words: `Forgot the rule ${q(found.row.body)}`, wish: "forget a rule", title: "forget a rule", exact: found.row.body, quote: true, target: found.row.id };
      }
      case "skill_on":
      case "skill_off": {
        const found = skillOf(args.skill);
        if (found.why) return { ok: false, why: found.why };
        if (args.project) {
          const where = project(args.project);
          if (where.why) return { ok: false, why: where.why };
        }
        const on = change.do === "skill_on";
        const where = args.project ? ` for ${projectName(args.project)}` : "";
        return { ok: true, words: `Turned the skill ${found.row.name} ${on ? "on" : "off"}${where}`, wish: `turn the skill ${found.row.name} ${on ? "on" : "off"}${where}`, target: found.row.id };
      }
      case "add_skill":
      case "add_to_skill": {
        // The same checks as a suggestion of the lead's in a run (D326).
        const read = readOfSkill(change);
        if (!read.ok) return { ok: false, why: `It was not kept: ${read.why}.` };
        if (change.do === "add_skill") return { ok: true, words: `Kept a new skill, ${read.name}`, wish: `keep a new skill, ${read.name}`, title: `keep a new skill, ${read.name}`, exact: `When to use it: ${read.description}\n\n${read.body}`, quote: false, note: null };
        return { ok: true, words: `Added lines to the skill ${read.skill}`, wish: `add lines to the skill ${read.skill}`, title: `add lines to the skill ${read.skill}`, exact: read.add, quote: false, target: args.skill };
      }
      case "update_skill": {
        const found = skillOf(args.skill);
        if (found.why) return { ok: false, why: found.why };
        if (!found.row.source_path) return { ok: false, why: "That skill was not brought in from anywhere." };
        return { ok: true, words: `Brought in the changed original of ${found.row.name}`, wish: `bring in the changed original of ${found.row.name}`, title: `bring in the changed original of ${found.row.name}`, target: found.row.id };
      }
      case "add_to_team": {
        const ready = service.readyChats(here.conversation.project_id ?? null).find((one) => one.connection.id === args.ai);
        if (!ready) return { ok: false, why: "That AI is not one that is ready to join this chat." };
        if (here.conversation.origin !== "local") return { ok: false, why: "The sample conversations send nothing." };
        return { ok: true, words: `Added ${ready.adapter.describes.label} to this chat\u{2019}s team`, wish: `add ${ready.adapter.describes.label} to this chat\u{2019}s team` };
      }
      case "remove_from_team": {
        const found = seatOf(args.seat, "group");
        if (found.why) return { ok: false, why: found.why };
        return { ok: true, words: `Took ${found.row.role_label} out of this chat\u{2019}s team`, wish: `take ${found.row.role_label} out of this chat\u{2019}s team`, target: found.row.id };
      }
      case "set_lead": {
        const found = seatOf(args.seat, "group");
        if (found.why) return { ok: false, why: found.why };
        return { ok: true, words: `Made ${found.row.role_label} the lead of this chat`, wish: `make ${found.row.role_label} the lead of this chat`, target: found.row.id };
      }
      case "set_model": {
        const found = seatOf(args.seat, here.conversation.mode === "direct" ? "direct" : "group");
        if (found.why) return { ok: false, why: found.why };
        return { ok: true, words: `Set ${found.row.role_label}\u{2019}s model to ${args.model}`, wish: `set ${found.row.role_label}\u{2019}s model to ${args.model}`, target: found.row.id };
      }
      case "set_effort": {
        const found = seatOf(args.seat, here.conversation.mode === "direct" ? "direct" : "group");
        if (found.why) return { ok: false, why: found.why };
        return { ok: true, words: args.effort ? `Set ${found.row.role_label}\u{2019}s effort to ${short(args.effort, 40)}` : `Cleared ${found.row.role_label}\u{2019}s effort`, wish: args.effort ? `set ${found.row.role_label}\u{2019}s effort to ${short(args.effort, 40)}` : `clear ${found.row.role_label}\u{2019}s effort`, target: found.row.id };
      }
      case "set_mode": {
        const words = { direct: "Direct chat", group: "Group chat", orchestra: "Team Lead" }[args.mode];
        return { ok: true, words: `Changed this chat to ${words}`, wish: `change this chat to ${words}` };
      }
      case "set_account": {
        const found = project(args.project);
        if (found.why) return { ok: false, why: found.why };
        const account = requests.accountsOf("claude-code").find((one) => one.id === args.account);
        if (!account) return { ok: false, why: "That is not one of your Claude accounts." };
        const name = account.account_name || (account.account_dir ? "another account" : "Mine");
        return { ok: true, words: `${found.row.name} now uses your Claude account ${q(name)}`, wish: `use your Claude account ${q(name)} for ${found.row.name}`, title: `change which Claude account ${found.row.name} uses`, exact: name, note: "From the next message on, the project\u{2019}s chats go to that account.", target: found.row.id };
      }
      case "stand_ins": {
        const found = project(args.project);
        if (found.why) return { ok: false, why: found.why };
        return { ok: true, words: `${args.on ? "Let" : "Stopped"} other AIs stand in for ${found.row.name}`, wish: `${args.on ? "let" : "stop"} other AIs stand in for ${found.row.name}`, title: `${args.on ? "let other AIs stand in" : "stop other AIs standing in"} for ${found.row.name}`, note: args.on ? "When its account runs out, another AI would answer with this project\u{2019}s messages." : "", target: found.row.id };
      }
      case "set_theme":
        return { ok: true, words: `Changed the theme to ${args.theme}`, wish: `change the theme to ${args.theme}`, group: "app_settings", groupWords: (n) => `Changed ${plural(n, "setting")}` };
      case "reduce_motion":
        return { ok: true, words: `${args.on ? "Turned on" : "Turned off"} Reduce motion`, wish: `${args.on ? "turn on" : "turn off"} Reduce motion`, group: "app_settings", groupWords: (n) => `Changed ${plural(n, "setting")}` };
      case "keep_imports":
        return { ok: true, words: `${args.on ? "Turned on" : "Turned off"} keeping imported Claude Code chats up to date`, wish: `${args.on ? "turn on" : "turn off"} keeping imported Claude Code chats up to date`, group: "app_settings", groupWords: (n) => `Changed ${plural(n, "setting")}` };
      case "add_website": {
        if (!services) return { ok: false, why: "Services are not in this build." };
        if (args.project) {
          const to = project(args.project);
          if (to.why) return { ok: false, why: to.why };
        }
        const host = hostOf(args.address);
        if (!host) return { ok: false, why: "That is not a web address." };
        const where = args.project ? `, as a tab of ${projectName(args.project)}` : "";
        if (waitingService((other) => typeof other.address === "string" && hostOf(other.address) === host && (other.project ?? null) === (args.project ?? null), change.id)) return { ok: false, why: `Adding ${host}${where} is already waiting for the person's yes.` };
        const there = services.page().websites.find((one) => one.host === host);
        if (there) {
          if (!args.project) return { ok: false, why: `${there.name} (${host}) is in Services already.` };
          if (there.tabs.some((one) => one.id === args.project)) return { ok: false, why: `${there.name} is a tab of ${projectName(args.project)} already.` };
          return { ok: true, words: `Added ${there.name} as a tab of ${projectName(args.project)}`, wish: `add ${there.name}, already in Services, as a tab of ${projectName(args.project)}`, title: `add ${there.name} as a tab of ${projectName(args.project)}`, exact: there.address, note: "It is in Services already; this only adds the tab. Its sign-in is the one it already has." };
        }
        return { ok: true, words: `Added the website ${host}${where}`, wish: `add the website ${host} to Services${where}`, title: `add a website to Services${where}`, exact: args.address, note: "It opens in a tab of its own, with its own sign-in; the AIs do not see or use it." };
      }
      case "add_service": {
        if (!services) return { ok: false, why: "Services are not in this build." };
        if (args.from_list) {
          const entry = services.page().list.find((one) => one.id === args.from_list);
          if (!entry) return { ok: false, why: `${args.from_list} is not on Conclavier's list.` };
          if (entry.added) return { ok: false, why: `${entry.name} is in Services already.` };
          if (waitingService((other) => other.from_list === entry.id, change.id)) return { ok: false, why: `Adding ${entry.name} is already waiting for the person's yes.` };
          return { ok: true, words: `Added ${entry.name} to Services`, wish: `add ${entry.name} to Services, from Conclavier's list`, title: `add ${entry.name} to Services`, exact: `Sends only to ${entry.host}. Makes ${entry.makes.join(", ")}.`, note: "Nothing is sent until it has a key and you say yes to a make, with its cost." };
        }
        const checked = checkDescription(args.description);
        if (!checked.ok) return { ok: false, why: `Its description does not hold: ${checked.why}` };
        const described = checked.description;
        const onList = services.page().list.find((one) => one.host === described.host);
        if (onList) return { ok: false, why: `${described.host} is ${onList.name}, on Conclavier's list: ${onList.added ? "it is in Services already" : `add it with from_list "${onList.id}"`}.` };
        const same = services.page().apis.find((one) => one.host === described.host);
        if (same) return { ok: false, why: `${same.name} on ${described.host} is in Services already. To change its description, the person removes it and adds it again.` };
        if (waitingService((other) => other.description?.host === described.host, change.id)) return { ok: false, why: `Adding a service on ${described.host} is already waiting for the person's yes.` };
        return {
          ok: true,
          words: `Added ${described.name} to Services`,
          wish: `add ${described.name} to Services`,
          title: `add ${described.name} to Services, from a description it wrote`,
          exact: [`Sends only to ${described.host}, its key in the header ${described.key.header}.`, ...described.makes.map((made) => `Makes ${made.words}: ${made.request.method} ${made.request.path}${made.cost === undefined || made.cost === null ? ", cost not known" : ""}.`), described.credits ? `Credits read at ${described.credits.path}.` : "It does not say where its credits are read."].join("\n"),
          note: args.docs ? `Written from ${short(args.docs, 120)}. Check it against the documentation before you say yes.` : "Check it against the service's documentation before you say yes.",
        };
      }
      case "remove_service": {
        const row = services?.rowOf(args.service);
        if (!row) return { ok: false, why: "There is no such service in Services." };
        return { ok: true, words: `Removed ${row.name} from Services`, wish: `remove ${row.name} from Services`, title: `remove ${row.name} from Services`, note: row.kind === "api" ? "Its key is forgotten on this computer. What it made stays in Files & media." : "Its tab goes away. Its sign-in is kept by its own view until you sign out there.", target: row.id };
      }
      case "add_program": {
        if (!programs || !programHost) return { ok: false, why: "Programs are not in this window." };
        if (here.conversation.origin !== "local") return { ok: false, why: "The sample conversations change nothing." };
        const found = programGiven(args);
        if (found.why) return { ok: false, why: found.why };
        if (db.all("SELECT id, detail_json FROM app_changes WHERE state = 'asking' AND do = 'add_program'").some((row) => row.id !== change.id && parse(row.detail_json, {})?.program === found.key)) return { ok: false, why: `Adding ${found.made.name} is already waiting for the person's yes.` };
        return {
          ok: true,
          words: `Added the program ${found.made.name}`,
          wish: `add the program ${found.made.name}`,
          title: `add the program ${found.made.name}, so the AIs have its tools`,
          exact: `Starts ${found.made.line}${Object.keys(found.made.settings ?? {}).length ? ` with ${Object.entries(found.made.settings).map(([name, value]) => `${name}=${value}`).join(", ")}` : ""}${args.from_claude_code ? ", as your Claude Code does" : ""}, in a folder of its own, with no shell and no key.`,
          note: "Its tools are read when it is added. The ones that only read are used without asking; the others ask you each time. You can change each, or remove it, in Services.",
          program: found.key,
        };
      }
      case "set_tool_rule": {
        if (!programs) return { ok: false, why: "Programs are not in this build." };
        const row = programs.rowOf(args.program);
        if (!row) return { ok: false, why: "There is no such program in Services." };
        const tool = programs.toolsForLead(row.id).find((one) => one.name === args.tool);
        if (!tool) return { ok: false, why: `${row.name} has no tool called ${short(args.tool, 60)} now.` };
        if (tool.state !== "ok") return { ok: false, why: `${tool.name} is new or changed since the person looked: they look at it first, in Services.` };
        if (args.rule === "does" && tool.risky) return { ok: false, why: `${tool.name} always asks the person: ${tool.risky}.` };
        if (tool.rule === args.rule) return { ok: false, why: `${tool.name} ${args.rule === "does" ? "runs without asking" : args.rule === "asks" ? "asks" : "is off"} already.` };
        const ruleWords = { does: "runs without asking", asks: "asks you each time", off: "is off" }[args.rule];
        return { ok: true, words: `${row.name}\u{2019}s tool ${tool.name} ${ruleWords}`, wish: `let ${row.name}\u{2019}s tool ${tool.name} ${args.rule === "does" ? "run without asking" : args.rule === "asks" ? "ask you each time" : "be off"}`, target: row.id, group: `tools:${row.id}:${args.rule}`, groupWords: (n) => `Set ${plural(n, `tool of ${row.name}`, `tools of ${row.name}`)} to ${args.rule === "does" ? "run without asking" : args.rule === "asks" ? "ask you each time" : "off"}` };
      }
      case "suggest_upgrade": {
        const self = selfProject();
        if (!self) return { ok: false, why: "Conclavier\u{2019}s own folder is not linked to a project, so there is nothing to upgrade it in." };
        if (here.conversation.origin !== "local") return { ok: false, why: "The sample conversations send nothing." };
        const turnedDown = db.all("SELECT args_json FROM app_changes WHERE do = 'suggest_upgrade' AND state = 'declined'").some((row) => String(parse(row.args_json, {})?.what ?? "").trim().toLowerCase() === args.what.trim().toLowerCase());
        if (turnedDown) return { ok: false, why: "The person turned this upgrade down before." };
        const name = records.byId("projects", self.project_id)?.name ?? "your Conclavier project";
        return { ok: true, words: `Started an upgrade in ${name}: ${q(short(args.what, 120))}`, wish: `start an upgrade of Conclavier: ${q(short(args.what, 120))}`, title: "An upgrade for Conclavier", card: { kind: "upgrade", what: short(args.what, 600), why: short(args.why, 1200), project: name }, target: self.project_id };
      }
      case "suggest_team": {
        if (here.conversation.origin !== "local" || here.conversation.mode !== "direct" || !here.conversation.project_id) return { ok: false, why: "A team is suggested in a project\u{2019}s chat with one AI." };
        if (db.get("SELECT 1 AS y FROM app_changes WHERE do = 'suggest_team' AND conversation_id = ? AND state IN ('declined','done','asking')", here.conversation.id)) return { ok: false, why: "A team was suggested in this chat already." };
        const names = service.readyChats(here.conversation.project_id).map((one) => one.adapter.describes.label);
        const lead = names.find((name) => name.toLowerCase() === args.lead.trim().toLowerCase());
        const members = names.filter((name) => name === lead || new RegExp(`\\b${name}\\b`, "i").test(args.who));
        if (!lead || members.length < 2) return { ok: false, why: "A team is a lead and one more of the AIs listed." };
        return { ok: true, words: `Set up a team: ${members.join(", ")}, led by ${lead}`, wish: "set up a team for this", title: "set up a team for this", card: { kind: "team", why: short(args.why, 800), who: short(args.who, 800), lead, members }, target: here.conversation.id };
      }
      case "make": {
        if (!services) return { ok: false, why: "Services are not in this build." };
        if (here.conversation.origin !== "local") return { ok: false, why: "The sample conversations send nothing." };
        const prepared = services.prepare({ serviceId: args.service, makeId: args.what, values: args.values });
        if (!prepared.ok) return { ok: false, why: prepared.why };
        if (!prepared.keyed) return { ok: false, why: `${prepared.row.name} has no key yet: the person adds it in Services.` };
        const card = services.cardOf(prepared);
        const lead = card.fields.find((field) => field.long)?.value ?? card.words;
        return { ok: true, words: `${prepared.row.name} made ${card.words}: ${q(lead)}`, wish: `make ${card.words} with ${prepared.row.name}`, title: `make ${card.words} with ${prepared.row.name}`, card, note: prepared.free ? "Your plan is the free one: what it makes may not be used commercially." : null, target: prepared.row.id };
      }
      default:
        return { ok: false, why: "That is not a change the app lets an AI make." };
    }
  }

  const fail = (result, fallback) => {
    if (result && result.ok === false) throw new InputError(result.message ?? fallback);
    return result;
  };

  // Makes one change; gives { before, after } for its undo.
  async function make(here, change, by) {
    const { args } = change;
    const conversationId = here.conversation.id;
    switch (change.do) {
      case "rename_chat": {
        const before = records.byId("conversations", args.chat).title;
        service.renameConversation({ id: args.chat, title: args.title });
        return { before, after: records.byId("conversations", args.chat).title };
      }
      case "rename_project": {
        const before = records.byId("projects", args.project).name;
        service.renameProject({ id: args.project, name: args.name });
        return { before, after: records.byId("projects", args.project).name };
      }
      case "move_chat": {
        const before = records.byId("conversations", args.chat).project_id;
        service.moveConversation({ id: args.chat, projectId: args.project });
        return { before, after: records.byId("conversations", args.chat).project_id };
      }
      case "archive_chat":
      case "restore_chat":
        service.archiveConversation({ id: args.chat, archived: change.do === "archive_chat" });
        return { before: change.do !== "archive_chat", after: change.do === "archive_chat" };
      case "new_project": {
        const made = service.createProject({ name: args.name, select: false });
        return { before: null, after: made.id };
      }
      case "archive_project":
      case "restore_project":
        service.archiveProject({ id: args.project, archived: change.do === "archive_project" });
        return { before: change.do !== "archive_project", after: change.do === "archive_project" };
      case "link_folder": {
        const before = db.get("SELECT path FROM project_folders WHERE project_id = ?", args.project)?.path ?? null;
        fail(await copies().link({ projectId: args.project, path: args.folder }), "The folder could not be linked.");
        return { before, after: db.get("SELECT path FROM project_folders WHERE project_id = ?", args.project)?.path ?? null };
      }
      case "add_note": {
        const made = fail(memory.addByLead({ conversationId, kind: args.kind, body: args.text, writer: by }), "The note was not kept.");
        return { before: null, after: made.id };
      }
      case "change_note":
      case "change_rule": {
        const id = args.note ?? args.rule;
        const row = records.byId("memory_items", id);
        fail(memory.changeByLead({ id, body: args.text, writer: by }), "The note was not changed.");
        return { before: { body: row.body, written_by: row.written_by, writer_label: row.writer_label }, after: records.byId("memory_items", id).body };
      }
      case "forget_note":
      case "forget_rule": {
        const id = args.note ?? args.rule;
        const before = records.byId("memory_items", id).state;
        fail(memory.forgetByLead({ id, writer: by }), "The note was not forgotten.");
        return { before, after: "forgotten" };
      }
      case "add_rule": {
        const made = fail(memory.addByLead({ conversationId, kind: "rule", body: args.text, writer: by, everyProject: args.every_project }), "The rule was not kept.");
        return { before: null, after: made.id };
      }
      case "skill_on":
      case "skill_off": {
        const before = skillState(args.skill);
        switchSkill(args.skill, change.do === "skill_on", args.project, by);
        return { before, after: skillState(args.skill) };
      }
      case "add_skill":
      case "add_to_skill": {
        const before = change.do === "add_to_skill" ? db.get("SELECT version FROM skills WHERE id = ?", args.skill)?.version ?? null : null;
        const kept = skills.keepFromLead({ conversationId, by, read: readOfSkill(change) });
        return { before, after: change.do === "add_to_skill" ? before + 1 : kept.skillId, suggestion: kept.suggestionId };
      }
      case "update_skill": {
        const before = db.get("SELECT version FROM skills WHERE id = ?", args.skill).version;
        fail(skills.updateFromSource({ id: args.skill }), "The skill was not updated.");
        return { before, after: db.get("SELECT version FROM skills WHERE id = ?", args.skill).version };
      }
      case "add_to_team": {
        const had = db.get("SELECT id, removed_at FROM participants WHERE conversation_id = ? AND mode = 'group' AND connection_id = ? AND removed_at IS NULL", conversationId, args.ai);
        fail(service.joinTeam({ conversationId, connectionId: args.ai }), "The AI could not join.");
        const seat = db.get("SELECT id FROM participants WHERE conversation_id = ? AND mode = 'group' AND connection_id = ? AND removed_at IS NULL", conversationId, args.ai);
        return { before: had?.id ?? null, after: seat?.id ?? null };
      }
      case "remove_from_team":
        fail(service.leaveTeam({ conversationId, participantId: args.seat }), "The AI could not leave.");
        return { before: true, after: false };
      case "set_lead": {
        const before = records.byId("conversations", conversationId).lead_participant_id ?? null;
        service.setLead({ conversationId, participantId: args.seat });
        return { before, after: args.seat };
      }
      case "set_model":
      case "set_effort": {
        const row = records.byId("participants", args.seat);
        const before = { model: row.model, effort: row.effort };
        service.setSeatModel({ conversationId, participantId: args.seat, ...(change.do === "set_model" ? { model: args.model } : { effort: args.effort }) });
        const now = records.byId("participants", args.seat);
        return { before, after: { model: now.model, effort: now.effort } };
      }
      case "set_mode": {
        const before = records.byId("conversations", conversationId).mode;
        service.setMode({ id: conversationId, mode: args.mode });
        return { before, after: args.mode };
      }
      case "set_account":
      case "stand_ins": {
        const before = accountState(args.project);
        const connectionId = change.do === "set_account" ? args.account : before.connectionId;
        if (!connectionId) throw new InputError("That project has no Claude account to keep.");
        fail(service.setProjectAccount({ projectId: args.project, adapterId: "claude-code", connectionId, standIns: change.do === "stand_ins" ? args.on : before.standIns }), "The account was not changed.");
        return { before, after: accountState(args.project) };
      }
      case "set_theme": {
        const before = records.setting("theme", null);
        service.setSetting({ key: "theme", value: args.theme });
        return { before, after: args.theme };
      }
      case "reduce_motion": {
        const before = records.setting("reduce_motion", false) === true;
        service.setSetting({ key: "reduceMotion", value: args.on });
        return { before, after: args.on };
      }
      case "keep_imports": {
        const before = records.setting("claude_code_auto", false) === true;
        service.setSetting({ key: "claudeCodeAuto", value: args.on });
        return { before, after: args.on };
      }
      case "add_website": {
        const made = services.addWebsite({ name: args.name, address: args.address, projectId: args.project });
        return { before: made.existed ? "existed" : null, after: made.id, project: args.project };
      }
      case "add_service": {
        const made = args.from_list ? services.addFromList({ listId: args.from_list }) : services.addDescribed({ description: args.description, docs: args.docs });
        return { before: null, after: made.id };
      }
      case "remove_service":
        services.remove({ id: args.service });
        return { before: args.service, after: null };
      case "set_tool_rule": {
        const before = programs.toolsForLead(args.program).find((one) => one.name === args.tool)?.rule ?? null;
        programs.setRule({ programId: args.program, tool: args.tool, rule: args.rule, by });
        return { before, after: args.rule };
      }
      case "suggest_upgrade": {
        const self = selfProject();
        if (!self) throw new InputError("Conclavier\u{2019}s own folder is not linked to a project.");
        const started = await service.startUpgrade({ projectId: self.project_id, what: args.what, why: args.why, by });
        return { before: null, after: started.conversationId };
      }
      case "suggest_team": {
        const names = service.readyChats(records.byId("conversations", conversationId)?.project_id ?? null).map((one) => one.adapter.describes.label);
        const lead = names.find((name) => name.toLowerCase() === args.lead.trim().toLowerCase());
        service.setBuilders({ conversationId, who: "team", lead, members: names.filter((name) => name === lead || new RegExp(`\\b${name}\\b`, "i").test(args.who)) });
        return { before: null, after: conversationId };
      }
      case "add_program": {
        const found = programGiven(args);
        if (found.why) throw new InputError(found.why);
        const looked = await programs.preview(found.given, programHost);
        if (!looked.ok) throw new InputError(looked.message);
        const added = programs.add(looked, { by });
        if (!added.ok) throw new InputError(added.message);
        return { before: null, after: added.id };
      }
      default:
        throw new InputError("That is not a change the app lets an AI make.");
    }
  }

  // What is there now, compared with what the change left: undo only while it is the same.
  function nowOf(row) {
    const args = parse(row.args_json, {});
    const conversationId = row.conversation_id;
    switch (row.do) {
      case "rename_chat":
        return records.byId("conversations", args.chat)?.title;
      case "rename_project":
        return records.byId("projects", args.project)?.name;
      case "move_chat":
        return records.byId("conversations", args.chat)?.project_id ?? null;
      case "archive_chat":
      case "restore_chat":
        return records.byId("conversations", args.chat)?.archived_at !== null;
      case "new_project":
        return parse(row.undo_json, {}).after;
      // A note changed, replaced or forgotten since is not what was added (D362).
      case "add_note":
      case "add_rule": {
        const note = records.byId("memory_items", parse(row.undo_json, {}).after);
        return note?.state === "kept" && note.body === cleanNote(args.text) ? note.id : null;
      }
      case "archive_project":
      case "restore_project":
        return records.byId("projects", args.project)?.archived_at !== null;
      case "link_folder":
        return db.get("SELECT path FROM project_folders WHERE project_id = ?", args.project)?.path ?? null;
      case "change_note":
      case "change_rule":
        return records.byId("memory_items", args.note ?? args.rule)?.body;
      case "forget_note":
      case "forget_rule":
        return records.byId("memory_items", args.note ?? args.rule)?.state;
      case "skill_on":
      case "skill_off":
        return skillState(args.skill);
      case "update_skill":
      case "add_to_skill":
        return db.get("SELECT version FROM skills WHERE id = ? AND removed_at IS NULL", args.skill)?.version;
      case "add_skill": {
        const made = parse(row.undo_json, {}).after;
        return db.get("SELECT version FROM skills WHERE id = ? AND removed_at IS NULL", made)?.version === 1 ? made : null;
      }
      case "add_to_team":
        return parse(row.undo_json, {}).after;
      case "remove_from_team":
        return records.byId("participants", args.seat)?.removed_at === null;
      case "set_lead":
        return records.byId("conversations", conversationId)?.lead_participant_id ?? null;
      case "set_model":
      case "set_effort": {
        const seat = records.byId("participants", args.seat);
        return seat ? { model: seat.model, effort: seat.effort } : null;
      }
      case "set_mode":
        return records.byId("conversations", conversationId)?.mode;
      case "set_account":
      case "stand_ins":
        return accountState(args.project);
      case "set_theme":
        return records.setting("theme", null);
      case "reduce_motion":
        return records.setting("reduce_motion", false) === true;
      case "keep_imports":
        return records.setting("claude_code_auto", false) === true;
      case "add_website":
      case "add_service":
        return services?.rowOf(parse(row.undo_json, {}).after) ? parse(row.undo_json, {}).after : null;
      case "add_program":
        return programs?.rowOf(parse(row.undo_json, {}).after) ? parse(row.undo_json, {}).after : null;
      case "set_tool_rule": {
        const tool = programs?.rowOf(args.program) ? programs.toolsForLead(args.program).find((one) => one.name === args.tool) : null;
        return tool && tool.state === "ok" ? tool.rule : null;
      }
      default:
        return undefined;
    }
  }

  async function makeBack(row) {
    const args = parse(row.args_json, {});
    const { before, after } = parse(row.undo_json, {});
    const conversationId = row.conversation_id;
    switch (row.do) {
      case "rename_chat":
        return service.renameConversation({ id: args.chat, title: before });
      case "rename_project":
        return service.renameProject({ id: args.project, name: before });
      case "move_chat":
        return service.moveConversation({ id: args.chat, projectId: before });
      case "archive_chat":
      case "restore_chat":
        return service.archiveConversation({ id: args.chat, archived: before });
      case "new_project": {
        if (db.get("SELECT 1 AS x FROM conversations WHERE project_id = ? AND archived_at IS NULL LIMIT 1", after)) throw new InputError("It holds chats now.");
        return service.archiveProject({ id: after, archived: true });
      }
      case "archive_project":
      case "restore_project":
        return service.archiveProject({ id: args.project, archived: before });
      case "link_folder":
        return before ? fail(await copies().link({ projectId: args.project, path: before })) : fail(copies().unlink({ projectId: args.project }));
      case "add_note":
      case "add_rule":
        return fail(memory.forget({ id: after }));
      case "change_note":
      case "change_rule":
        return fail(memory.undoChange({ id: args.note ?? args.rule, ...before }));
      case "forget_note":
      case "forget_rule":
        return before === "kept" ? fail(memory.restore({ id: args.note ?? args.rule })) : null;
      case "skill_on":
      case "skill_off":
        return putSkill(args.skill, before);
      case "update_skill":
        return fail(skills.restore({ id: args.skill, version: before }));
      case "add_skill":
      case "add_to_skill":
        return fail(skills.undoKept({ id: parse(row.undo_json, {}).suggestion }));
      case "add_to_team":
        if (before) throw new InputError("It was in the team already.");
        return fail(service.leaveTeam({ conversationId, participantId: after }));
      case "remove_from_team":
        return service.seatBack({ conversationId, participantId: args.seat });
      case "set_lead":
        return service.setLead({ conversationId, participantId: before });
      case "set_model":
      case "set_effort":
        return service.setSeatModel({ conversationId, participantId: args.seat, model: before.model, effort: before.effort });
      case "set_mode":
        return service.setMode({ id: conversationId, mode: before });
      case "set_account":
      case "stand_ins":
        if (!before.connectionId) throw new InputError("It had no account chosen before.");
        return fail(service.setProjectAccount({ projectId: args.project, adapterId: "claude-code", connectionId: before.connectionId, standIns: before.standIns }));
      case "set_theme":
        if (before === null) return records.setSetting("theme", null);
        return service.setSetting({ key: "theme", value: before });
      case "reduce_motion":
        return service.setSetting({ key: "reduceMotion", value: before });
      case "keep_imports":
        return service.setSetting({ key: "claudeCodeAuto", value: before });
      case "add_website": {
        const undone = parse(row.undo_json, {});
        if (undone.before === "existed") return undone.project ? services.setTab({ serviceId: after, projectId: undone.project, on: false }) : null;
        return services.remove({ id: after });
      }
      case "add_service":
        return services.remove({ id: after });
      case "add_program":
        return programs.remove({ id: after });
      case "set_tool_rule":
        return programs.setRule({ programId: args.program, tool: args.tool, rule: before });
      default:
        throw new InputError("That change cannot be undone.");
    }
  }

  // A skill the lead writes in a chat, read as its suggestion in a run is (D326).
  function readOfSkill(change) {
    const { args } = change;
    const catalog = db.all("SELECT id, name FROM skills WHERE removed_at IS NULL");
    const why = "the person asked for it in this chat";
    if (change.do === "add_to_skill") {
      const skill = catalog.find((one) => one.id === args.skill);
      if (!skill) return { ok: false, why: "there is no such skill" };
      return readSuggestion({ skill: skill.name, add: args.add, why }, catalog);
    }
    return readSuggestion({ name: args.name, when: args.when, text: args.text, why }, catalog);
  }

  // ---- skills and accounts, as they stand ---------------------------------------------------
  function skillState(id) {
    const row = db.get("SELECT enabled, project_ids_json FROM skills WHERE id = ?", id);
    return row ? { enabled: row.enabled === 1, scope: parse(row.project_ids_json, null) } : null;
  }
  function ownProjectIds() {
    return db.all("SELECT id FROM projects WHERE origin = 'local' AND archived_at IS NULL ORDER BY position, created_at").map((row) => row.id);
  }
  function switchSkill(id, on, projectId, by) {
    const now = skillState(id);
    if (!projectId) return skills.setOn({ id, on, by });
    const scope = now.scope;
    if (on) {
      if (!now.enabled) {
        skills.setProjects({ id, projectIds: [projectId], by });
        return skills.setOn({ id, on: true, by });
      }
      if (scope === null || scope.includes(projectId)) return null;
      return skills.setProjects({ id, projectIds: [...scope, projectId], by });
    }
    if (!now.enabled) return null;
    const left = (scope ?? ownProjectIds()).filter((one) => one !== projectId);
    if (scope !== null && !scope.includes(projectId)) return null;
    if (left.length === 0) return skills.setOn({ id, on: false, by });
    return skills.setProjects({ id, projectIds: left, by });
  }
  function putSkill(id, state) {
    const now = skillState(id);
    if (!same(now.scope, state.scope)) skills.setProjects({ id, projectIds: state.scope });
    if (now.enabled !== state.enabled) skills.setOn({ id, on: state.enabled });
  }
  function accountState(projectId) {
    const row = db.version >= 9 ? db.get("SELECT connection_id, stand_ins FROM project_accounts WHERE project_id = ? AND adapter = 'claude-code'", projectId) : null;
    return { connectionId: row?.connection_id ?? claudeAccount(projectId), standIns: row ? row.stand_ins === 1 : false };
  }

  // ---- an answer's changes -------------------------------------------------------------------
  // After a direct chat's answer is complete: read once.
  async function afterRequest(requestId) {
    const request = isId(requestId, "req") ? db.get("SELECT * FROM requests WHERE id = ?", requestId) : null;
    if (!request || request.run_id || request.purpose || request.status !== "completed" || !request.reply_message_id) return { ok: false, why: "not_a_chat_answer" };
    const conversation = records.byId("conversations", request.conversation_id);
    if (!conversation || conversation.mode !== "direct" || conversation.origin !== "local") return { ok: false, why: "not_a_direct_chat" };
    return fromMessage(request.reply_message_id);
  }
  // After a run has ended: its direct answer or its report.
  async function afterRun(run) {
    if (!run?.report_message_id || run.status !== "completed") return { ok: false, why: "no_report" };
    return fromMessage(run.report_message_id);
  }

  async function fromMessage(messageId, { onlyMakes = false } = {}) {
    const message = db.get("SELECT * FROM messages WHERE id = ?", messageId);
    // An AI's answer, brought by an adapter of this build: never a sample's or an import's.
    if (!message || message.author_kind === "person" || !["provider", "local"].includes(message.origin)) return { ok: false, why: "not_an_answer" };
    if (db.get("SELECT 1 AS x FROM app_changes WHERE message_id = ? LIMIT 1", messageId)) return { ok: false, why: "read_already" };
    const read = readChanges(message.body);
    if (!read.found) return { ok: true, changes: 0 };
    const here = hereOf(message.conversation_id);
    if (!here || here.conversation.origin !== "local") return { ok: false, why: "sample" };
    const seat = message.participant_id ? records.byId("participants", message.participant_id) : null;
    const connection = seat?.connection_id ? records.byId("connections", seat.connection_id) : null;
    const named = connection ? requests.adapterById(connection.adapter)?.describes?.label : null;
    const by = message.author_label && message.author_label !== "Assistant" ? message.author_label : (named ?? "The AI");
    const many = read.changes.length > MOST_AT_ONCE;
    let position = 0;
    const counts = { done: 0, asking: 0, refused: 0, failed: 0 };
    // What could not be read is said back to the AI, and kept with the answer.
    for (const bad of read.bad) {
      insert({ messageId, here, position: position++, change: { do: "unread", kind: "unread", args: { line: bad.line } }, words: `Could not read: ${short(bad.line, 60)}`, state: "refused", why: bad.why, by });
      counts.refused += 1;
    }
    for (const change of read.changes) {
      if (onlyMakes && change.do !== "make") {
        insert({ messageId, here, position: position++, change, words: `Asked to ${change.do.replace(/_/g, " ")}`, state: "refused", why: "In a step only makes are read: the lead makes other changes in its report.", by });
        counts.refused += 1;
        continue;
      }
      // At most one upgrade is suggested in an answer (D301).
      if (change.do === "suggest_upgrade" && read.changes.indexOf(change) !== read.changes.findIndex((one) => one.do === "suggest_upgrade")) {
        insert({ messageId, here, position: position++, change, words: "Asked to suggest a second upgrade", state: "refused", why: "At most one upgrade is suggested in an answer.", by });
        counts.refused += 1;
        continue;
      }
      const checked = checkOf(here, change);
      if (!checked.ok) {
        insert({ messageId, here, position: position++, change, words: `Asked to ${change.do.replace(/_/g, " ")}`, state: "refused", why: checked.why, by });
        counts.refused += 1;
        continue;
      }
      // A program (D271): the person's earlier answer about it stands; where an AI
      // of the chat read from outside, it is asked once.
      if (change.do === "add_program") {
        const before = programAnswer(checked.program);
        if (before === "no") {
          insert({ messageId, here, position: position++, change, words: checked.words.replace(/^Added/, "Asked to add"), state: "refused", why: "The person said no to adding this program before, so they are not asked again. They can add it themselves in Services.", by });
          counts.refused += 1;
          continue;
        }
        if (before !== "yes" && readOutside(here.conversation.id)) {
          insert({ messageId, here, position: position++, change, checked: { ...checked, guard: true, note: `${checked.note} ${GUARD_NOTE}` }, state: "asking", by });
          counts.asking += 1;
          continue;
        }
        if (before === "yes") {
          const id = insert({ messageId, here, position: position++, change, checked, state: "asking", by });
          const made = await apply(id, here, change, by, "trusted");
          counts[made.ok ? "done" : "failed"] += 1;
          continue;
        }
      }
      // A make is never one of a batch: each shows what it is and what it costs.
      const batched = many && change.do !== "make";
      if (batched || !doesItself(change.kind)) {
        insert({ messageId, here, position: position++, change, checked, state: "asking", by, batch: batched });
        counts.asking += 1;
        continue;
      }
      const id = insert({ messageId, here, position: position++, change, checked, state: "asking", by });
      const made = await apply(id, here, change, by, "trusted");
      counts[made.ok ? "done" : "failed"] += 1;
    }
    records.tx(() =>
      records.event({
        actor: "app",
        type: "lead.changes",
        projectId: here.conversation.project_id,
        conversationId: here.conversation.id,
        subjectId: messageId,
        summary: `${by} asked the app for ${plural(read.changes.length + read.bad.length, "change")} in its answer: ${[counts.done && `${counts.done} made`, counts.asking && `${counts.asking} waiting for your yes`, counts.refused && `${counts.refused} refused`, counts.failed && `${counts.failed} that could not be made`].filter(Boolean).join(", ") || "none made"}.`,
        data: { messageId, ...counts },
      }),
    );
    return { ok: true, changes: read.changes.length + read.bad.length, ...counts };
  }

  function insert({ messageId, here, position, change, checked = null, words = null, state, why = null, by, batch = false }) {
    const id = newId("chg");
    records.tx(() =>
      records.insert("app_changes", {
        id,
        message_id: messageId,
        conversation_id: here.conversation.id,
        position,
        do: change.do,
        kind: change.kind,
        args_json: JSON.stringify(change.args),
        words: short(checked?.words ?? words ?? change.do, 300),
        detail_json: checked ? JSON.stringify({ wish: checked.wish, title: checked.title ?? null, exact: checked.exact ?? null, quote: checked.quote === true, note: checked.note ?? null, group: checked.group ?? null, groupWords: checked.groupWords ? checked.groupWords(2).replace(" 2 ", " {n} ") : null, card: checked.card ?? null, program: checked.program ?? null, guard: checked.guard === true }) : null,
        state,
        why,
        undo_json: null,
        by_label: short(by, 60),
        how: null,
        learnt: null,
        batch: batch ? 1 : 0,
        created_at: records.iso(),
        decided_at: null,
        undone_at: null,
      }),
    );
    return id;
  }

  async function apply(id, here, change, by, how) {
    if (change.do === "make") return startMake(id, here, change, by, how);
    // A program takes a few seconds to start once and read its tools (D271):
    // kept as being added, so that no second yes adds it twice.
    if (change.do === "add_program") {
      records.tx(() => records.update("app_changes", id, { state: "making", how, decided_at: records.iso() }));
      doing.set(id, "starting it once to read its tools");
    }
    try {
      const done = await make(here, change, by);
      doing.delete(id);
      records.tx(() => records.update("app_changes", id, { state: "done", undo_json: JSON.stringify(done), how, decided_at: records.iso() }));
      return { ok: true };
    } catch (error) {
      const why = error instanceof InputError ? error.message : `It broke off: ${short(error?.message ?? error, 200)}`;
      doing.delete(id);
      if (!(error instanceof InputError)) log(`a change of the lead broke off: ${error?.stack ?? error}`);
      records.tx(() => records.update("app_changes", id, { state: "failed", why: short(why, 300), how, decided_at: records.iso() }));
      return { ok: false, why };
    }
  }

  // A make, after the person's yes: kept as making, and made in its turn
  // after the service's earlier makes; the person's press does not wait for it.
  function startMake(id, here, change, by, how) {
    records.tx(() => records.update("app_changes", id, { state: "making", how, decided_at: records.iso() }));
    const serviceId = change.args.service;
    doing.set(id, "waiting for the one before");
    const run = async () => {
      doing.set(id, "asked");
      let result;
      try {
        result = await services.make({ serviceId, makeId: change.args.what, values: change.args.values, conversationId: here.conversation.id, by, onState: (state) => doing.set(id, state) });
      } catch (error) {
        log(`a make broke off: ${error?.stack ?? error}`);
        result = { ok: false, known: false, message: "It broke off in the app: whether it was made or charged is not known.", assets: [] };
      }
      // One the service made and whose file did not come is not "not made" (D362).
      const state = result.ok ? "done" : result.sent !== false && (result.known === false || result.made) ? "unknown" : "failed";
      doing.delete(id);
      try {
        records.tx(() => records.update("app_changes", id, { state, why: result.ok ? null : short(result.message, 300), undo_json: JSON.stringify({ assets: result.assets ?? [], took: result.took ?? null, ...(result.made ? { notFetched: true } : {}) }) }));
        const row = changeRow(id);
        poke(row.message_id);
        tell(row.conversation_id);
      } catch (error) {
        // The workspace closed under it: the next start finds it making, and says not known.
        log(`the end of a make could not be kept: ${error?.message ?? error}`);
      }
    };
    const before = queues.get(serviceId) ?? Promise.resolve();
    const next = before.then(run, run);
    queues.set(serviceId, next);
    next.finally(() => queues.get(serviceId) === next && queues.delete(serviceId));
    return { ok: true, making: true };
  }

  // ---- the steps of a run that asked for makes -----------------------------------------------
  const settled = (messageId) => !db.get("SELECT 1 AS x FROM app_changes WHERE message_id = ? AND state IN ('asking','making') LIMIT 1", messageId);
  function poke(messageId) {
    if (!settled(messageId)) return;
    for (const resolve of waiters.get(messageId) ?? []) resolve();
    waiters.delete(messageId);
  }
  // Approved by the owner on 22 December 2026 (D364).
  const notFetched = (row) => (row.do === "make" && parse(row.undo_json, {})?.notFetched === true ? "made, but its file could not be fetched" : null);
  // A step's answer: only its makes are read, each asked of the person; the
  // run goes on when every one is answered and made, with what became of them.
  async function fromStep(messageId) {
    const read = await fromMessage(messageId, { onlyMakes: true });
    if (!read.ok || !read.changes) return "";
    if (!settled(messageId)) await new Promise((resolve) => waiters.set(messageId, [...(waiters.get(messageId) ?? []), resolve]));
    const rows = db.all("SELECT * FROM app_changes WHERE message_id = ? ORDER BY position", messageId);
    const lines = rows.map((row) => {
      if (row.do !== "make") return `- refused: ${short(row.words, 120)} (${short(row.why, 160)})`;
      const files = (parse(row.undo_json, {})?.assets ?? []).map((id) => records.byId("assets", id)?.display_name).filter(Boolean);
      const words = { done: "made", declined: "the person said no", refused: "refused", failed: "not made", unknown: notFetched(row) ?? "not known whether it was made" }[row.state] ?? row.state;
      return `- ${words}: ${short(row.words, 160)}${files.length ? `; files in the chat's Files & media: ${files.join(", ")}` : ""}${row.why ? ` (${short(row.why, 200)})` : ""}`;
    });
    return lines.length ? `What the services did for this step:\n${lines.join("\n")}` : "";
  }
  // A run stopped while its step waited: what still asks is not made.
  function cancelStep(messageId) {
    records.tx(() => db.run("UPDATE app_changes SET state = 'declined', why = 'The run was stopped before your answer.', decided_at = ? WHERE message_id = ? AND state = 'asking'", records.iso(), messageId));
    for (const resolve of waiters.get(messageId) ?? []) resolve();
    waiters.delete(messageId);
  }
  // What an AI working on a step is told, where the person has services with a key.
  function makeBlockFor(conversationId) {
    if (!services || db.version < 13) return "";
    const here = hereOf(conversationId);
    if (!here || here.conversation.origin !== "local") return "";
    const makes = services.forAi();
    if (makes.length === 0) return "";
    const out = [MAKE_INSTRUCTIONS];
    for (const one of makes) {
      out.push(`- ${one.id}  ${one.name}  credits left: ${one.credits === null ? "not known" : one.credits.toLocaleString("en-US")}`);
      for (const made of one.makes) out.push(`  ${made.id} (${made.words}): ${made.fields.join("; ")}`);
    }
    out.push("", `Write such lines at the very end of your answer, under the label ${CHANGES_LABEL} on a line of its own. In this step nothing else is read from there. The files that are made are kept in the chat's Files & media, and your lead is told what became of each.`);
    return out.join("\n");
  }

  const changeRow = (id) => (isId(id, "chg") ? db.get("SELECT * FROM app_changes WHERE id = ?", id) : null);
  const asChange = (row) => ({ id: row.id, do: row.do, kind: row.kind, args: parse(row.args_json, {}) });

  // ---- the person's presses -----------------------------------------------------------------
  // Yes or No to a change that asks; for a batch of more than twenty, to all of them.
  async function answer({ changeId, yes }) {
    const row = changeRow(changeId);
    if (!row) throw new InputError("There is no such change.");
    if (row.state !== "asking") return { ok: false, code: "decided", message: "That was answered already." };
    if (typeof yes !== "boolean") throw new InputError("Say yes or no.");
    const rows = row.batch === 1 ? db.all("SELECT * FROM app_changes WHERE message_id = ? AND batch = 1 AND state = 'asking' ORDER BY position", row.message_id) : [row];
    const here = hereOf(row.conversation_id);
    let made = 0;
    let failed = 0;
    let making = 0;
    for (const one of rows) {
      if (!yes) {
        records.tx(() => {
          records.update("app_changes", one.id, { state: "declined", how: "no", decided_at: records.iso() });
          if (row.batch !== 1 && learns(one.kind) && !parse(one.detail_json, {})?.guard) {
            const trust = trustOf(one.kind);
            saveTrust({ ...trust, state: "asks", yeses: 0, why: "no" });
          }
        });
        continue;
      }
      const change = asChange(one);
      const checked = checkOf(here, change);
      if (!checked.ok) {
        records.tx(() => records.update("app_changes", one.id, { state: "failed", why: short(checked.why, 300), how: "yes", decided_at: records.iso() }));
        failed += 1;
        continue;
      }
      const result = await apply(one.id, here, change, one.by_label, row.batch === 1 ? "batch" : "yes");
      if (!result.ok) {
        failed += 1;
        continue;
      }
      if (result.making) {
        making += 1;
        continue;
      }
      made += 1;
      // Three yeses in a row: that kind is made by itself from now on. A
      // program's one-time question (D271) teaches nothing about the kind.
      if (row.batch !== 1 && learns(one.kind) && !parse(one.detail_json, {})?.guard) {
        records.tx(() => {
          const trust = trustOf(one.kind);
          const yeses = trust.yeses + 1;
          if (trust.state === "asks" && yeses >= YESES_TO_LEARN) {
            saveTrust({ ...trust, state: "does", yeses: 0, why: "yeses" });
            records.update("app_changes", one.id, { learnt: "does" });
            records.event({ actor: "app", type: "lead.learnt", projectId: here.conversation.project_id, conversationId: here.conversation.id, subjectId: one.id, summary: `You said yes ${YESES_TO_LEARN} times in a row to: ${KINDS[one.kind].words}. ${one.by_label} does that by itself from now on and shows it with Undo.`, data: { kind: one.kind, state: "does" } });
          } else saveTrust({ ...trust, yeses });
        });
      }
    }
    records.tx(() => records.event({ type: yes ? "lead.change_allowed" : "lead.change_declined", projectId: here.conversation.project_id, conversationId: here.conversation.id, subjectId: row.id, summary: yes ? `You said yes to ${rows.length === 1 ? short(row.words, 200) : plural(rows.length, "change")}${failed ? `; ${failed} could not be made` : ""}.` : `You said no to ${rows.length === 1 ? short(row.words, 200) : plural(rows.length, "change")}. Nothing of it was made.`, data: { changes: rows.map((one) => one.id), made, failed } }));
    poke(row.message_id);
    return { ok: true, made, failed, making };
  }

  // Undo of one change, while what it changed has not changed since.
  async function undo({ changeId }) {
    const row = changeRow(changeId);
    if (!row) throw new InputError("There is no such change.");
    if (row.state !== "done") return { ok: false, code: "not_done", message: row.state === "undone" ? "That was undone already." : "That change was not made." };
    if (UNDOABLE_NEVER.has(row.do)) return { ok: false, code: "not_undoable", message: row.do === "make" ? "What a service made is not undone: its files are in Files & media." : "A removed service is added again from Services." };
    const { after } = parse(row.undo_json, {});
    if (!same(nowOf(row), after)) return { ok: false, code: "changed_since", message: "It has changed since, so it was left as it is." };
    try {
      await makeBack(row);
    } catch (error) {
      return { ok: false, code: "not_undone", message: error instanceof InputError ? error.message : "It could not be undone." };
    }
    const here = hereOf(row.conversation_id);
    records.tx(() => {
      records.update("app_changes", row.id, { state: "undone", undone_at: records.iso() });
      // An undo: that kind asks again, until three yeses.
      if (learns(row.kind)) {
        const trust = trustOf(row.kind);
        const wasDoing = trust.state === "does";
        saveTrust({ ...trust, state: "asks", yeses: 0, why: "undo" });
        if (wasDoing) records.update("app_changes", row.id, { learnt: "asks" });
      }
      records.event({ type: "lead.change_undone", projectId: here?.conversation.project_id ?? null, conversationId: row.conversation_id, subjectId: row.id, summary: `You undid what ${row.by_label} did: ${short(row.words, 200)}.${learns(row.kind) ? ` It asks before doing that kind of change again.` : ""}`, data: { kind: row.kind } });
    });
    return { ok: true };
  }

  async function undoAll({ messageId }) {
    const rows = db.all("SELECT id, do FROM app_changes WHERE message_id = ? AND state = 'done' ORDER BY position DESC", messageId).filter((row) => !UNDOABLE_NEVER.has(row.do));
    let undone = 0;
    const left = [];
    for (const row of rows) {
      const result = await undo({ changeId: row.id });
      if (result.ok) undone += 1;
      else left.push(result.message);
    }
    return { ok: true, undone, left: left.length, message: left.length ? `${plural(left.length, "change")} could not be undone: ${[...new Set(left)].join(" ")}` : null };
  }

  // A kind pinned by the person, or let learn again.
  function setPin({ kind, pin }) {
    if (!Object.hasOwn(KINDS, kind)) throw new InputError("There is no such kind of change.");
    if (KINDS[kind].fixed) throw new InputError("That kind always asks you.");
    if (!["learn", "ask", "do"].includes(pin)) throw new InputError("Choose Let it learn, Always ask or Always do.");
    const trust = trustOf(kind);
    if (trust.pin === pin) return { ok: true, changed: false };
    records.tx(() => {
      saveTrust({ ...trust, pin, yeses: 0, why: pin === "learn" ? trust.why : "pinned", state: pin === "do" ? "does" : pin === "ask" ? "asks" : trust.state });
      records.event({ type: "lead.trust_pinned", summary: `${KINDS[kind].words}: ${pin === "learn" ? "the lead learns it from your yeses and undos again" : pin === "ask" ? "the lead always asks you" : "the lead always does it by itself and shows it with Undo"}.`, data: { kind, pin } });
    });
    return { ok: true, changed: true };
  }

  // ---- for the page ---------------------------------------------------------------------------
  function trustView() {
    if (db.version < 12) return [];
    return KIND_ORDER.map((kind) => {
      const meta = KINDS[kind];
      const trust = trustOf(kind);
      const state = meta.fixed ? "always" : doesItself(kind) ? "does" : "asks";
      const how = meta.fixed ? "Critical" : trust.pin !== "learn" ? "You pinned it" : trust.why === "yeses" ? `${YESES_TO_LEARN} yeses in a row` : trust.why === "undo" ? "You undid one" : trust.why === "no" ? "You said no to one" : "Started so";
      return { kind, group: meta.group, words: meta.words, state, yeses: state === "asks" && trust.pin === "learn" ? trust.yeses : null, of: YESES_TO_LEARN, how, at: trust.at, pin: meta.fixed ? null : trust.pin, fixed: meta.fixed ?? null };
    });
  }

  // A message's changes, as its card shows them.
  function ofMessage(messageId) {
    if (db.version < 12) return null;
    const rows = db.all("SELECT * FROM app_changes WHERE message_id = ? ORDER BY position", messageId);
    if (rows.length === 0) return null;
    const items = rows.map((row) => {
      const detail = parse(row.detail_json, {}) ?? {};
      const trust = Object.hasOwn(KINDS, row.kind) ? trustOf(row.kind) : null;
      const meta = KINDS[row.kind];
      return {
        id: row.id,
        do: row.do,
        kind: row.kind,
        words: row.words,
        state: row.state,
        why: row.why,
        by: row.by_label,
        batch: row.batch === 1,
        learnt: row.learnt,
        kindWords: meta?.words ?? null,
        undoable: row.state === "done" && !UNDOABLE_NEVER.has(row.do),
        card: row.do === "make" || row.do === "suggest_upgrade" || row.do === "suggest_team" ? (detail.card ?? null) : null,
        doing: row.state === "making" ? (doing.get(row.id) ?? "making") : null,
        since: row.state === "making" ? row.decided_at : null,
        took: row.do === "make" ? (parse(row.undo_json, {})?.took ?? null) : null,
        // The service made it, and its file could not be fetched (D362).
        notFetched: row.do === "make" && parse(row.undo_json, {})?.notFetched === true,
        takes: row.do === "make" ? (parse(row.undo_json, {})?.assets ?? []).map((id) => records.byId("assets", id)).filter(Boolean).map((asset) => ({ id: asset.id, name: asset.display_name, url: `asset/${asset.id}?v=${(asset.sha256 ?? "").slice(0, 12)}`, mediaKind: asset.media_kind, size: asset.size_bytes })) : [],
        group: row.state === "done" && detail.group ? detail.group : null,
        groupWords: detail.groupWords ?? null,
        ask: row.state === "asking"
          ? {
              title: `${row.by_label} wants to ${detail.title ?? detail.wish ?? row.words}`,
              exact: detail.exact ?? null,
              quote: detail.quote === true,
              note: detail.note ?? null,
              pill: detail.guard ? "Asks you once, it read from outside" : meta?.fixed ? `Always asks, ${meta.fixed}` : row.batch === 1 ? `Asks you, more than ${MOST_AT_ONCE} at once` : `Asks you, ${meta?.tag ?? "changes"}`,
              yeses: meta && !meta.fixed && !detail.guard && row.batch !== 1 && trust?.pin === "learn" ? trust.yeses : null,
              of: YESES_TO_LEARN,
              learnWords: meta && !meta.fixed && !detail.guard ? `at ${YESES_TO_LEARN} it does this by itself` : null,
            }
          : null,
      };
    });
    return { messageId, items, done: items.filter((item) => item.state === "done").length, undoable: items.some((item) => item.undoable) };
  }

  // ---- what the AI is given --------------------------------------------------------------------
  // The block for a chat: what it may name, and what became of its last changes.
  function blockFor(conversationId) {
    if (db.version < 12) return "";
    const here = hereOf(conversationId);
    if (!here || here.conversation.origin !== "local") return "";
    const projects = db.all("SELECT * FROM projects WHERE origin = 'local' ORDER BY archived_at IS NOT NULL, position, created_at").filter((project) => ownProject(here, project));
    const own = new Set(projects.map((project) => project.id));
    const folders = new Set(db.version >= 7 ? db.all("SELECT project_id FROM project_folders").map((row) => row.project_id) : []);
    const names = new Map(projects.map((project) => [project.id, project.name]));
    const looseOwn = claudeAccount(null) === here.account;
    const all = db.all("SELECT id, title, project_id, archived_at FROM conversations WHERE origin <> 'fixture' ORDER BY updated_at DESC").filter((chat) => (chat.project_id ? own.has(chat.project_id) : looseOwn));
    const chats = all.slice(0, CHATS_LISTED).map((chat) => ({ id: chat.id, title: short(chat.title, 80), project: chat.project_id ? names.get(chat.project_id) : null, archived: chat.archived_at !== null, here: chat.id === conversationId }));
    const notes = memory.notesOf(here.conversation).slice(0, NOTES_LISTED).map((note) => ({ id: note.id, kind: note.kind, body: short(note.body, 160) }));
    const skillRows = db.version >= 8 ? db.all("SELECT id, name, enabled, project_ids_json FROM skills WHERE removed_at IS NULL ORDER BY name") : [];
    const skillList = skillRows.map((skill) => {
      const scope = parse(skill.project_ids_json, null);
      const where = skill.enabled !== 1 ? "off" : scope === null ? "on in every project" : `on in ${scope.filter((id) => own.has(id)).map((id) => names.get(id)).join(", ") || "other projects"}`;
      return { id: skill.id, name: skill.name, where };
    });
    const mode = here.conversation.mode === "direct" ? "direct" : "group";
    const connections = new Map(db.all("SELECT id FROM connections").map((row) => [row.id, row]));
    const aiOf = (seat) => {
      const connection = seat.connection_id ? records.byId("connections", seat.connection_id) : null;
      return (connection && requests.adapterById(connection.adapter)?.describes?.label) || null;
    };
    const team = records.roster(conversationId, mode).map((seat) => ({
      id: seat.id,
      name: seat.role_label === "Assistant" ? (aiOf(seat) ?? seat.role_label) : seat.role_label,
      model: seat.model,
      effort: seat.effort,
      lead: here.conversation.lead_participant_id === seat.id,
      models: connections.has(seat.connection_id) ? records.listedModels(seat.connection_id).slice(0, 12) : [],
    }));
    const ais = service.readyChats(here.conversation.project_id ?? null).map((one) => ({ id: one.connection.id, name: one.adapter.describes.label }));
    const accounts = requests.accountsOf("claude-code").length > 1 ? requests.accountsOf("claude-code").map((one) => ({ id: one.id, name: one.account_name || (one.account_dir ? "Another account" : "Mine") })) : [];
    const servicePage = services && db.version >= 13 ? services.page() : null;
    const serviceInfo = servicePage ? { added: [...servicePage.apis, ...servicePage.websites].map((one) => ({ id: one.id, name: one.name, kind: one.kind, host: one.host, keyed: one.key?.kept === true })), list: servicePage.list, makes: services.forAi() } : null;
    let programInfo = null;
    if (programs && programHost && db.version >= 15) {
      const addedSame = (one) => {
        try {
          return Boolean(programs.sameAs(programs.draft(isAbsolute(one.command) ? { name: one.name.slice(0, 40), line: one.args.map(quoteWord).join(" "), folder: { program: one.command } } : { name: one.name.slice(0, 40), line: one.line })));
        } catch {
          return false;
        }
      };
      programInfo = { added: programs.page().map((one) => ({ id: one.id, name: one.name, runs: one.runs ?? one.host, tools: programs.toolsForLead(one.id) })), claudeCode: claudeCode().map((one) => ({ name: one.name, line: `${one.line}${Object.keys(one.settings ?? {}).length ? `  (with ${Object.entries(one.settings).map(([name, value]) => `${name}=${value}`).join(", ")})` : ""}`, added: addedSame(one) })) };
    }
    const builders = here.conversation.mode === "direct" && here.conversation.project_id && ais.length >= 2 ? ais.map((one) => one.name) : null;
    return appBlockText({ upgrade: Boolean(selfProject()), builders, programs: programInfo, services: serviceInfo, projects: projects.map((project) => ({ id: project.id, name: short(project.name, 60), archived: project.archived_at !== null, here: project.id === here.conversation.project_id, folder: folders.has(project.id) })), chats, chatsMore: Math.max(0, all.length - chats.length), notes, skills: skillList, team, ais, accounts, results: lastResults(conversationId) });
  }

  // What happened to the changes of the last answer that had any, while it is the latest answer.
  function lastResults(conversationId) {
    const last = db.get("SELECT id FROM messages WHERE conversation_id = ? AND author_kind <> 'person' ORDER BY seq DESC LIMIT 1", conversationId);
    if (!last) return [];
    const rows = db.all("SELECT * FROM app_changes WHERE message_id = ? ORDER BY position", last.id);
    const words = { done: "made", asking: "waiting for the person\u{2019}s yes", declined: "the person said no", refused: "refused", failed: "could not be made", undone: "made, then undone by the person", making: "being made by the service now", unknown: "not known whether the service made it" };
    return rows.map((row) => `${(row.state === "unknown" && notFetched(row)) || words[row.state]}: ${short(row.words, 160)}${row.why ? ` (${short(row.why, 160)})` : ""}`);
  }

  const useTell = (fn) => {
    tell = fn;
  };
  // The window's program host and Claude Code's programs (D271).
  const usePrograms = ({ host, claudeCodeList = () => [] }) => {
    programHost = host;
    claudeCode = () => {
      try {
        return claudeCodeList();
      } catch (error) {
        log(`Claude Code's programs could not be read: ${error?.message ?? error}`);
        return [];
      }
    };
  };
  skills?.setTrust?.({ doesItself, learn: learnFrom });

  return { learnFrom, usePrograms, afterRequest, afterRun, fromMessage, fromStep, cancelStep, makeBlockFor, answer, undo, undoAll, setPin, trustView, ofMessage, blockFor, doesItself, trustOf, useTell };
}
