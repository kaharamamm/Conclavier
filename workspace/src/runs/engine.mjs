// The lead's runs (H4, D188 to D196).
//
// In a Team Lead chat the person's message is a goal for the lead. The lead
// (Claude by default) is asked for a plan; each step goes to the AI the lead
// chose, with the tools it may use; after each round the lead checks what came
// back, asks again where something is wrong, and adds steps where something is
// missing; at the end it reports to the person. A simple question is answered
// by the lead alone, with no plan.
//
// What holds:
//
//   - Every turn of a run is a request of the request host, on record like
//     any other, with "What it was given", Stop, its limits and its end. The
//     app never sends a request again by itself: a step is asked again only
//     because the lead asked for it in a check, within the run's limit of
//     retries, inside a run the person started (PLAN 4.5).
//   - A run is bounded: time, answers, rounds, AIs at once, retries, and it
//     ends after two rounds in a row in which the lead asked for nothing new.
//     At a limit it stops and says so; it goes on only on the person's press.
//   - Pause lets what is running finish and starts nothing new; Stop ends
//     what is running.
//   - What an AI may do with its tools is decided here, by the person's
//     settings (policy.mjs). A question that is the person's goes to the
//     person as an ask, decided once, by a press; never to the lead.
//   - A member is given its step and the results the lead passed, nothing
//     else of the chat (R24). Each run works in a new, empty folder of its
//     own, made by this app outside every repository.
//   - A run in a project with a linked folder (H5) works in a copy of it
//     instead (projects/copies.mjs): the copy is made before the lead plans,
//     steps that change files take turns in it, each is saved as a commit of
//     the copy, and the project's check is run after it. The person's folder
//     is never written by a run.
//   - (D269) A step is also given the website tabs on for the run's chat, the
//     programs and, where the web is on for it, a research browser of its
//     own, through the chat's own code (chat/tools.mjs): the same checks,
//     turns and cards in the chat, each use a line of the step.
//   - (H7, D279, D280) A run may go on for hours: only time while it goes
//     counts. A long run is planned in milestones, and the lead's short
//     notes are shown at each milestone and at least hourly, waiting for
//     nobody. A member at its plan limit has its step handed on by the lead,
//     or, in a project that lets no other AI stand in, the step waits for
//     the reset. The lead at its limit asks the person, on a card that waits.
//     When the app closes, a run is kept as stopped by the close: a step that
//     was working is "outcome not known", never sent again, and one press of
//     the person goes on, the lead told what happened.

import { checkSessionFolder, createSessionFolder, realOf, within } from "../codex/workspace.mjs";
import { InputError, block, LIMITS } from "../domain/validate.mjs";
import { describeRequest } from "../domain/requests.mjs";
import { isId, newId } from "../store/ids.mjs";
import { ASKED_MAX, PROGRESS_TOLD, UNREAD_TEXT, checkRequestText, leadInstructions, lengthWords, notSavedText, pickOf, picksModels, planRequestText, readCheck, readPlan, readSaid, reportRequestText, saidRequestText, stepRequestText, withoutNotSaved } from "./plan.mjs";
import { readSuggestion } from "../domain/skills.mjs";
import { JUDGE_ROUNDS, PROGRESS_MS, answersFor, changeJudges, decide, isLong, keptWindow, readJudges, readPolicy, readRunLimits, roundsFor, spanOf, toolsFor } from "./policy.mjs";
import { findingsRequestText, judgeRequestText, readAnswers, readVerdict } from "./judges.mjs";
import { jsonOf } from "./plan.mjs";
import { isLimitCode, tightest, windowsFor } from "../domain/limits.mjs";
import { shownText } from "../manage/kinds.mjs";
import { commandRoom } from "../chat/transcript.ts";
import { appOf, findApp } from "../apps/detect.mjs";
import { BRIEF_PATH } from "../domain/brief.mjs";
import { existsSync, readdirSync } from "node:fs";
import { aiTone } from "../folder/places.mjs";
import { join } from "node:path";

const OPEN_RUN = ["planned", "running", "waiting_for_user"];
const ASK_MS = 10 * 60_000;
const systemTimers = { setTimeout: (fn, ms) => setTimeout(fn, ms), clearTimeout: (handle) => clearTimeout(handle) };
const short = (text, max) => (text.length > max ? `${text.slice(0, max - 1)}\u{2026}` : text);
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
// A time of day as the person reads it, with the day when it is not today.
const clockWords = (ms, nowMs) => {
  const at = new Date(ms);
  const time = `${String(at.getHours()).padStart(2, "0")}:${String(at.getMinutes()).padStart(2, "0")}`;
  return new Date(nowMs).toDateString() === at.toDateString() ? time : `${at.toLocaleDateString("en-GB", { weekday: "long" })} ${time}`;
};
// The time a run has gone, in milliseconds: only while it goes (D280). A run
// from before keeps the time from its start to its end.
export function goneMs(run, nowMs) {
  if (!run.clocked) return Math.max(0, (run.ended_at ? Date.parse(run.ended_at) : nowMs) - Date.parse(run.started_at ?? run.created_at));
  return run.time_used_ms + (run.going_since ? Math.max(0, nowMs - Date.parse(run.going_since)) : 0);
}
const NOTE_MS = 60 * 60_000;
// How often a step looks again for a folder whose drive is gone (D349).
const FOLDER_LOOK_MS = 10_000;
// A gap this long between two of the app's own beats is the computer asleep (D362).
const SLEPT_MS = 2 * 60_000;
// Where the lead's own turn failed: the run stops there with its work kept,
// and may go on, as after a limit (D362).
const LEAD_STOPS = ["plan_failed", "plan_unreadable", "check_failed", "check_unreadable", "report_failed"];
export const stoppedShort = (run) => run.status === "interrupted" && (String(run.end_reason ?? "").startsWith("limit_") || LEAD_STOPS.includes(run.end_reason));
const parse = (json, fallback) => {
  try {
    return json ? JSON.parse(json) : fallback;
  } catch {
    return fallback;
  }
};

export function createRunEngine({ db, records, book, host, policyOf, root, forbidden = [], copies = null, skills = null, appBlock = null, makes = null, runCommand = null, chatTools = null, apps = null, folders = null, instance = host.instance, timers = systemTimers, now = () => Date.parse(records.iso()), onEnded = () => {}, log = () => {} }) {
  // The runs this app is driving now, by id: what is running, the asks that
  // wait, and whether a stop or a pause was asked for.
  const live = new Map();
  const listeners = new Set();
  // What each step that is working has done so far, by task.
  const working = new Map();
  // The end of a run still being settled in its copy, by conversation.
  const bringing = new Map();
  // Runs whose judges all answered and none could be read: the app does not
  // bring their work in by itself (D314).
  const holdBring = new Set();
  const tell = (run, more = {}) => {
    for (const listener of listeners) {
      try {
        listener({ v: 1, kind: "run", runId: run.id, conversationId: run.conversation_id, ...more });
      } catch (error) {
        log(`a listener of runs failed: ${error?.message ?? error}`);
      }
    }
  };
  const runOf = (id) => (isId(id, "run") ? (db.get("SELECT * FROM runs WHERE id = ?", id) ?? null) : null);
  const needRun = (id) => {
    const run = runOf(id);
    if (!run || run.origin !== "local") throw new InputError("That run does not exist.");
    return run;
  };
  const tasksOf = (runId) => db.all("SELECT * FROM tasks WHERE run_id = ? ORDER BY position", runId);
  const limitsOf = (run) => readRunLimits(parse(run.limits_json, {}));
  // The run's clock (D280): it stops while the run is paused, waits for a
  // reset or for the person's choice of lead, and while the app is closed.
  const clockStop = (run) => (run.going_since ? { time_used_ms: goneMs(run, now()), going_since: null } : {});
  // Never while it is paused, or while the computer sleeps (D362).
  const clockGo = (run) => (run.going_since || run.paused_at || asleepAt !== null ? {} : { going_since: records.iso() });
  // Whether it waits with its clock stopped: for a reset, a folder, or a card.
  const clockWaits = (run) => Boolean(run.waits_json) || Boolean(db.get("SELECT 1 AS x FROM run_asks WHERE run_id = ? AND state = 'open' AND kind IN ('lead','kept','judges') LIMIT 1", run.id));
  // The computer asleep is not the run at work (D362). Windows says when it
  // sleeps and wakes; where it did not, the gap in the app's own beat does.
  let asleepAt = null;
  let beatAt = now();
  const goingRuns = () => [...live.keys()].map(runOf).filter((run) => run && OPEN_RUN.includes(run.status));
  const slept = (run, change) => {
    records.tx(() => {
      records.update("runs", run.id, change);
      event(run, "run.slept", "The computer slept. That time is not counted as the run\u{2019}s work.");
    });
    tell(run);
  };
  function suspended() {
    if (asleepAt !== null) return;
    for (const run of goingRuns()) if (run.going_since) update(run.id, clockStop(run));
    asleepAt = now();
  }
  function resumed() {
    if (asleepAt === null) return beat();
    asleepAt = null;
    beatAt = now();
    for (const run of goingRuns()) {
      const go = clockWaits(run) ? {} : clockGo(run);
      if (go.going_since) slept(run, go);
    }
  }
  function beat() {
    const at = now();
    const before = beatAt;
    beatAt = at;
    if (asleepAt !== null) {
      // Awake for a while, and nothing said so.
      if (at - before <= SLEPT_MS && at - asleepAt > SLEPT_MS) resumed();
      return;
    }
    if (at - before <= SLEPT_MS) return;
    for (const run of goingRuns()) if (run.going_since) slept(run, { going_since: new Date(at - Math.max(0, before - Date.parse(run.going_since))).toISOString() });
  }
  // What the lead is told once, at its next turn (D280).
  const toldOf = (run) => parse(run.told_json, []);
  const addTold = (run, text) => records.update("runs", run.id, { told_json: JSON.stringify([...toldOf(runOf(run.id)), text]) });
  const event = (run, type, summary, data = {}) => {
    const conversation = records.byId("conversations", run.conversation_id);
    records.event({ actor: "app", type, projectId: conversation?.project_id ?? null, conversationId: run.conversation_id, runId: run.id, subjectId: run.id, summary: short(summary, 600), data: { runId: run.id, ...data } });
  };
  const update = (id, change) => records.tx(() => records.update("runs", id, change));

  // ---- what the lead suggests (D326) ------------------------------------------------------
  // A skill: kept to wait for the person's press, or kept by the lead where it
  // has learned that, or refused and said why.
  function suggestSkill(entry, read) {
    if (!read) return;
    const run = runOf(entry.id);
    try {
      if (!read.ok) return event(run, "skill.suggestion_refused", `${entry.lead.name} suggested a skill, and the app did not keep it: ${read.why}.`, { why: read.why });
      const made = skills.suggest({ runId: run.id, conversationId: run.conversation_id, by: entry.lead.name, read });
      if (made?.refused) event(run, "skill.suggestion_refused", `${entry.lead.name} suggested a skill, and the app did not keep it: ${made.refused}.`, { why: made.refused });
    } catch (error) {
      log(`a skill suggestion could not be kept: ${error?.message ?? error}`);
    }
  }
  // A program of tools: one per run, never in Your tools itself, and never
  // one the person turned down; made only on the person's press.
  function suggestTool(entry, read) {
    const run = runOf(entry.id);
    if (db.version < 29 || projectOf(run)?.tools) return;
    if (db.get("SELECT 1 AS x FROM tool_suggestions WHERE run_id = ? LIMIT 1", run.id)) return;
    if (db.get("SELECT 1 AS x FROM tool_suggestions WHERE name = ? AND state = 'dismissed' LIMIT 1", read.name)) return;
    records.tx(() => {
      records.insert("tool_suggestions", { id: newId("tsg"), run_id: run.id, conversation_id: run.conversation_id, name: read.name, does: read.does, why: read.why, by_label: entry.lead.name, state: "waiting", made_in: null, created_at: records.iso(), decided_at: null });
      event(run, "tool.suggested", `${entry.lead.name} suggested a program of tools, ${read.name}. It is made only if you say so.`, { name: read.name });
    });
  }

  // ---- the team -------------------------------------------------------------------------
  // The AIs of the chat that can take a request now, with the lead first
  // marked: the one the person chose, else Claude, else the first.
  function teamOf(conversation, policy) {
    const state = book.sendState(conversation, host.limits);
    if (!state.available || !state.group) return { ok: false, why: state.reason ?? "This chat has nobody in it yet." };
    const able = state.members.filter((member) => member.canRun && member.adapter.simulated !== true);
    if (able.length === 0) return { ok: false, why: "Nobody in this chat can take a request now." };
    const lead = able.find((member) => member.seat.id === conversation.lead_participant_id) ?? able.find((member) => member.adapter.id === "claude-code") ?? able[0];
    // Each AI's model in the chat, and, where the person lets the lead choose
    // (D294), every model its connection's own catalog lists with its efforts.
    const team = able.map((member) => ({
      seatId: member.seat.id,
      name: member.name,
      adapterId: member.adapter.id,
      lead: member === lead,
      tools: toolsFor(policy, member.adapter.id),
      model: member.seat.model,
      effort: member.described?.effort?.applied ?? null,
      models: policy.pickModels === false ? [] : book.listedModels(member.connection?.id ?? member.seat.connection_id),
    }));
    return { ok: true, lead: team.find((member) => member.lead), team };
  }

  function instructionsFor(conversation, lead) {
    const project = conversation.project_id ? records.byId("projects", conversation.project_id) : null;
    const own = project?.instructions?.trim() ? `The person gave these instructions for this project:\n\n${project.instructions}` : "";
    return lead ? [leadInstructions({ name: lead.name }), own].filter(Boolean).join("\n\n") : own;
  }

  // The linked project a run works in a copy of (H5), as the lead is told it; null for none.
  // With how the person set that the AIs work in it (H7, projects/rules.mjs).
  function projectOf(run) {
    const copy = copies?.copyOfRun(run.id);
    if (!copy || copy.state !== "ready") return null;
    const project = records.byId("projects", copy.project_id);
    const folder = copies.folderOf(copy.project_id);
    const app = appSetupOf(run);
    // The brief is what the copy holds: a run keeps the brief it started with (D290).
    const brief = Boolean(run.folder && existsSync(join(run.folder, ...BRIEF_PATH.split("/"))));
    // Conclavier's own code (D301): the lead and every step are told so.
    const self = Boolean(copies.isSelf?.(folder));
    // The person's project Your tools (D326): the same.
    const tools = Boolean(copies.isTools?.(folder));
    return { name: project?.name ?? "the project", check: folder?.check_command || null, checkDir: folder?.check_dir || "", rules: copies.rulesOf(copy.project_id), ...(app && app.kind !== "none" ? { app: app.kind } : {}), ...(brief ? { brief: true } : {}), ...(self ? { self: true } : {}), ...(tools ? { tools: true } : {}) };
  }
  // The same, as a step's AI and the app's own check of it are given it.
  function workProjectOf(run) {
    const project = projectOf(run);
    if (!project) return null;
    const { freedom, internet, bring, protected: files } = project.rules;
    const { app } = project;
    return { name: project.name, freedom, internet, bring, check: project.check !== null, protected: files, ...(app ? { app } : {}) };
  }
  // The run's running app (D285): what the person set for the project, or
  // what its files say, read in the run's copy; null where no app can run.
  function appSetupOf(run) {
    if (!apps || !run.folder) return null;
    const copy = copies?.copyOfRun(run.id);
    if (!copy || copy.state !== "ready") return null;
    return appOf(copies.rulesOf(copy.project_id), findApp(run.folder));
  }
  const projectPathOf = (run) => {
    const copy = copies?.copyOfRun(run.id);
    return copy ? (copies.folderOf(copy.project_id)?.path ?? null) : null;
  };

  // The person's skills the lead may give out in this run's project (H6).
  const catalogOf = (conversation) => (skills ? skills.catalogFor(conversation.project_id ?? null) : []);

  // What was said in the chat before the goal, shown, for the lead's background.
  function recentOf(conversation, beforeSeq) {
    const rows = db.all("SELECT author_kind, author_label, body, meta_json FROM messages WHERE conversation_id = ? AND seq < ? AND origin <> 'fixture' AND author_kind IN ('person','participant') ORDER BY seq DESC LIMIT 12", conversation.id, beforeSeq);
    return rows
      .filter((row) => parse(row.meta_json, {})?.internal !== true && row.body.trim() !== "")
      .slice(0, 6)
      .reverse()
      .map((row) => ({ from: row.author_kind === "person" ? "The person" : row.author_label, text: row.body }));
  }

  // ---- starting a run ------------------------------------------------------------------
  // The person pressed Send in a Team Lead chat. The goal is saved and the
  // run begun with the lead's plan, together; the lead is given it afterwards.
  async function submit({ conversationId, body, skills: skillIds = null, keepDraft = false }) {
    const conversation = isId(conversationId, "cnv") ? records.byId("conversations", conversationId) : null;
    if (!conversation) throw new InputError("That conversation does not exist.");
    const text = block(body, { field: "The message", max: LIMITS.body, required: false });
    if (text.trim() === "") return { ok: false, code: "empty", message: "There is no text to send." };
    if (conversation.origin !== "local" || conversation.mode !== "orchestra") return { ok: false, code: "not_a_run", message: "This chat has no team lead." };
    if (db.get(`SELECT id FROM runs WHERE conversation_id = ? AND status IN (${OPEN_RUN.map(() => "?").join(",")}) AND origin = 'local'`, conversation.id, ...OPEN_RUN)) return { ok: false, code: "busy", message: "The team is still working on your last goal. Pause or stop it first. Nothing was sent." };
    if (book.openOf(conversation.id)) return { ok: false, code: "busy", message: "An AI is still answering in this chat. Wait for it, or stop it. Nothing was sent." };
    // A goal's files are not given to the lead in this version (H6): refused
    // rather than dropped, so the files stay with the message being written.
    if (!keepDraft && records.assetsOfDraft(conversation.id).length > 0) return { ok: false, code: "no_files_for_lead", message: "The lead is not given files yet. Remove them, or give them to one AI with @name. Nothing was sent." };
    // The skills the person chose for this goal, checked: the lead is told to use them.
    const picked = skillIds === null || (Array.isArray(skillIds) && skillIds.length === 0) ? { ok: true, refs: [] } : skills ? skills.chosen(skillIds, conversation.project_id ?? null) : { ok: false, code: "no_skills", message: "This version has no skills. Nothing was sent." };
    if (!picked.ok) return picked;
    const policy = readPolicy(policyOf());
    const team = teamOf(conversation, policy);
    if (!team.ok) return { ok: false, code: "not_available", message: `${team.why} Nothing was sent.` };
    // Asked before anything is written, as a person's Send asks (host.ready).
    const target = book.targetsOf(conversation.id, host.limits, [team.lead.seatId])[0] ?? null;
    if (target) {
      const refused = await host.readyTarget({ ...target, instructions: "", group: null });
      if (refused) return { ...refused, message: `${team.lead.name}: ${refused.message}` };
    }
    // Asked again after the wait: another press may have begun one meanwhile.
    if (db.get(`SELECT id FROM runs WHERE conversation_id = ? AND status IN (${OPEN_RUN.map(() => "?").join(",")}) AND origin = 'local'`, conversation.id, ...OPEN_RUN)) return { ok: false, code: "busy", message: "The team is still working on your last goal. Pause or stop it first. Nothing was sent." };

    const runId = newId("run");
    const messageId = newId("msg");
    const at = records.iso();
    records.tx(() => {
      records.insert("messages", { id: messageId, conversation_id: conversation.id, seq: records.nextSeq(conversation.id), author_kind: "person", author_label: "You", body: text, meta_json: JSON.stringify({ to: [team.lead.seatId], toNames: [team.lead.name], runId, ...(picked.refs.length ? { skills: picked.refs } : {}) }), delivery: "local_only", origin: "local", created_at: at });
      if (picked.refs.length) skills.markUsed(picked.refs);
      if (!keepDraft) {
        db.run("DELETE FROM draft_assets WHERE conversation_id = ?", conversation.id);
        db.run("DELETE FROM drafts WHERE conversation_id = ?", conversation.id);
      }
      records.insert("runs", { id: runId, conversation_id: conversation.id, mode: "orchestra", title: short(text.split("\n")[0], 120), status: "planned", origin: "local", created_at: at, started_at: at, message_id: messageId, lead_participant_id: team.lead.seatId, limits_json: JSON.stringify(policy.limits), owner_instance: instance, clocked: 1, going_since: at, judges_json: JSON.stringify(policy.judges) });
      records.update("conversations", conversation.id, { updated_at: at });
      records.event({ type: "message.added", projectId: conversation.project_id, conversationId: conversation.id, runId, subjectId: messageId, summary: `You gave ${team.lead.name}, your lead, a goal. It was saved on this computer.`, data: { characters: text.length, runId } });
      records.event({ actor: "app", type: "run.started", projectId: conversation.project_id, conversationId: conversation.id, runId, subjectId: runId, summary: `A run began for your goal, led by ${team.lead.name}, with ${team.team.map((member) => member.name).join(", ")}. ${policy.limits.open ? "It goes on until it is done or you stop it." : `It may go on for ${lengthWords(policy.limits.minutes)}, with ${policy.limits.answers} answers and ${policy.limits.rounds} rounds.`}`, data: { runId, lead: team.lead.name, team: team.team.map((member) => member.name), limits: policy.limits } });
    });
    const run = runOf(runId);
    const entry = { id: runId, stop: null, wakers: new Set(), running: new Set(), makesOf: new Set(), asks: new Map(), policy, team: team.team, lead: team.lead, completedSeen: 0 };
    waitsForPlan(entry);
    live.set(runId, entry);
    tell(run);
    void drive(entry, conversation, { goal: text, messageId, chosen: picked.refs.map((ref) => ref.name) }).catch((error) => {
      log(`a run broke off: ${error?.stack ?? error}`);
      finish(entry, "failed", "app_error", "The app itself broke off during the run.");
    });
    return { ok: true, runId, messageId };
  }

  // ---- asking an AI --------------------------------------------------------------------
  // One request of the run, made, started and waited for. Resolves to
  // { ok, text, status, request } or to a refusal; counts as one answer.
  async function ask(entry, { seat, purpose, taskId = null, turns, given, work = null, carries = null, choice = null, judge = null, aside = null }) {
    // Stopped while this was being got ready: nobody is asked (D362).
    if (entry.stop) return { ok: false, stopped: true, text: null };
    const run = runOf(entry.id);
    // The lead, where it answers the person, may change the app for them (H6, D229).
    if (appBlock && (purpose === "lead_plan" || purpose === "lead_report")) {
      const block = appBlock(run.conversation_id);
      if (block) {
        const text = purpose === "lead_plan" ? `${block}\n\nIn this turn, write changes only if you answer the person directly instead of planning. When you plan, write them at the end of your report.` : block;
        turns = [{ role: "app", text }, ...turns];
        given = [{ from: "Conclavier, what you can change", text }, ...given];
      }
    }
    // An AI working on a step may ask for makes with the person's services
    // (H6, Services): each is asked of the person, with its cost.
    if (makes && purpose === "step" && !judge) {
      const text = makes.blockFor(run.conversation_id);
      if (text) {
        turns = [{ role: "app", text }, ...turns];
        given = [{ from: "Conclavier, your services", text }, ...given];
      }
    }
    const conversation = records.byId("conversations", run.conversation_id);
    const limits = limitsOf(run);
    // A run until it is done counts no answers or time against a limit (D297).
    if (!limits.open && run.answers_used >= limits.answers + run.extra_answers) return { ok: false, limit: "answers" };
    if (!limits.open && goneMs(run, now()) / 60_000 >= limits.minutes) return { ok: false, limit: "minutes" };
    const made = book.beginWork({
      conversationId: run.conversation_id,
      seatId: aside ? aside.seatId : seat.seatId,
      messageId: aside ? aside.messageId : run.message_id,
      instructions: instructionsFor(conversation, purpose === "step" ? null : seat),
      turns,
      given,
      carries,
      purpose,
      runId: run.id,
      taskId,
      work,
      instance,
      limits: host.limits,
      choice,
      judge: Boolean(judge),
      aside: Boolean(aside),
    });
    if (!made.ok) return { ok: false, refusal: made };
    db.run("UPDATE runs SET answers_used = answers_used + 1 WHERE id = ?", run.id);
    if (taskId) records.tx(() => records.update("tasks", taskId, { request_id: made.requestId, status: "running", dispatched_at: records.iso() }));
    if (judge) records.tx(() => records.update("run_judges", judge, { request_id: made.requestId }));
    // What a step, or a judge (D310), has done so far, kept by its id.
    const track = taskId ?? judge;
    const used = { web: 0, read: 0, write: 0, command: 0, refused: 0, lines: [] };
    // Each thing it did, as one line (D227): kept while the step works, for
    // the line under it, and saved with the step when it ends.
    let toldAt = 0;
    const didOne = (said) => {
      used[said.kind] = (used[said.kind] ?? 0) + 1;
      if (used.lines.length < LINES_KEPT) used.lines.push({ kind: String(said.kind ?? "other"), label: shortLabel(String(said.label ?? ""), work?.folder), ...(typeof said.asset === "string" && isId(said.asset, "ast") ? { asset: said.asset } : {}) });
      else used.more = (used.more ?? 0) + 1;
      if (track && now() - toldAt > TELL_MS) {
        toldAt = now();
        tell(run);
      }
    };
    // A command of an answer that has ended is ended with it.
    const gone = new AbortController();
    // The tabs, programs and research browser of a step (D269).
    const extra = work && chatTools && !judge ? chatTools.hooksFor({ ...made, who: seat.name }, { say: didOne }) : null;
    const hooks = work
      ? {
          permit: (question) => (question?.kind === "app" ? { allow: Boolean(apps && work.project?.app), ...(apps && work.project?.app ? {} : { why: "This project has no running app for you here." }) } : judge ? judgePermit(entry, { seat, work, question, used }) : extra && ["site", "program", "browse", "skill", "own_tool", "library"].includes(question?.kind) ? extra.permit(question) : permit(entry, { taskId, requestId: made.requestId, seat, work, question, used })),
          used: didOne,
          ...(extra ? { skill: (asked) => extra.skill(asked), library: (asked) => extra.library(asked), site: (asked) => extra.site(asked), program: (asked) => extra.program(asked), browse: (asked) => extra.browse(asked), ended: (request) => extra.ended(request) } : {}),
          // The project's running app (D285): started, seen and used in the run's copy.
          ...(apps && work.project?.app
            ? {
                app: async ({ tool, input }) => {
                  // A judge only looks at the app where it runs: it never
                  // starts, uses or stops it, and nothing of it asks the person.
                  if (judge && tool !== "app_look" && tool !== "app_read") return { ok: false, text: "A judge only looks at the running app (app_look, app_read); it does not start, use or stop it." };
                  const given = input !== null && typeof input === "object" ? input : {};
                  const setup = appSetupOf(runOf(entry.id));
                  if (!setup || setup.kind === "none") return { ok: false, text: "This project has no running app now." };
                  return apps.use(tool, given, {
                    runId: run.id,
                    conversationId: run.conversation_id,
                    folder: work.folder,
                    projectFolder: projectPathOf(run),
                    app: setup,
                    who: seat.name,
                    why: typeof given.why === "string" ? given.why : "",
                    say: didOne,
                    askUnity: ({ editor }) => askUnity(entry, { taskId, requestId: made.requestId, seat, editor }),
                  });
                },
              }
            : {}),
          // A command an AI asked the app to run (Claude's, H6, D262): in the
          // app's Codex sandbox, in the run's folder, with the network off.
          ...(runCommand && work.tools.commands && !judge
            ? {
                command: async ({ command, why = "" }) => {
                  const asked = String(command ?? "").trim();
                  if (asked === "") return { ok: false, text: "No command was given." };
                  const room = commandRoom(work);
                  const ran = await runCommand({ workDir: work.folder, command: asked, network: room?.internet === true, ...(work.looks === true ? { looks: true } : {}), ...(room ? { minutes: room.minutes } : {}), signal: gone.signal });
                  didOne({ kind: "command", label: `Ran ${asked.slice(0, 200)}${why ? ` (${String(why).slice(0, 120)})` : ""} \u{b7} in the sandbox, ${room ? (room.internet ? "internet on" : "internet off") : "network off"} \u{b7} ${ran.state === "not_run" ? ran.summary : `exit ${ran.exitCode}`}` });
                  const output = String(ran.output ?? "");
                  return { ok: ran.state !== "not_run", text: ran.state === "not_run" ? `The app could not run it: ${ran.summary}` : `exit code ${ran.exitCode}\n${output.length > 30_000 ? `\u{2026}${output.slice(output.length - 30_000)}` : output}` };
                },
              }
            : {}),
        }
      : null;
    if (track) working.set(track, used);
    entry.running.add(made.requestId);
    host.startWork({ ...made, hooks });
    tell(run);
    const result = await host.whenDone(made.requestId).finally(() => {
      gone.abort();
      if (track) working.delete(track);
    });
    entry.running.delete(made.requestId);
    withdrawAsks(entry, made.requestId);
    const ended = book.byId(made.requestId);
    const reply = ended?.reply_message_id ? db.get("SELECT body FROM messages WHERE id = ?", ended.reply_message_id) : null;
    return { ok: ended?.status === "completed", status: ended?.status ?? result?.status ?? "unknown", text: reply?.body ?? null, request: ended, used, said: ended ? describeRequest(ended) : null };
  }

  // A "may I?" of an AI working on a step, answered by the person's settings,
  // or put to the person.
  async function permit(entry, { taskId, requestId, seat, work, question, used }) {
    const given = decide(question, { folder: work.folder, tools: work.tools, policy: entry.policy, project: work.project ?? null });
    // A step that only looks changes nothing (D352): refused, not asked.
    const decided = work.looks === true && question?.kind === "write" ? { answer: "refuse", why: "This step only looks: it changes no file." } : given;
    if (decided.answer === "allow") return { allow: true };
    const run = runOf(entry.id);
    if (decided.answer === "refuse") {
      used.refused += 1;
      event(run, "run.tool_refused", `Not allowed: ${seat.name} asked to ${question.label || question.kind}. ${decided.why}`, { taskId, requestId, kind: question.kind, label: short(String(question.label ?? ""), 300), why: decided.why, who: seat.name });
      tell(run);
      return { allow: false, why: `${decided.why} The app refused it.` };
    }
    // The person's to answer: put to them, the rest of the run going on.
    const askId = newId("ask");
    records.tx(() => {
      records.insert("run_asks", { id: askId, run_id: run.id, task_id: taskId, request_id: requestId, participant_id: seat.seatId, who: seat.name, kind: decided.kind, subject_json: JSON.stringify(decided.subject), state: "open", created_at: records.iso() });
      event(run, "run.asked", `${seat.name} wants to ${decided.kind === "command" ? "run a command in the project\u{2019}s copy" : `${decided.subject.action === "read" ? "read" : "change"} ${plural(decided.subject.paths.length, "file")} ${decided.kind === "change" ? "in the project\u{2019}s copy" : "outside the run\u{2019}s folder"}`}. You were asked.`, { askId, taskId, requestId, who: seat.name, subject: decided.subject });
    });
    tell(run, { ask: askId });
    // In a long run the question waits for the person; only its step waits (D280).
    const waits = isLong(limitsOf(run));
    const answer = await new Promise((resolve) => {
      const timer = waits ? null : timers.setTimeout(() => decideAsk(entry, askId, "refused", "app", "Nobody answered within ten minutes, so the app said no."), ASK_MS);
      entry.asks.set(askId, { resolve, timer, requestId });
    });
    if (!answer.allow) used.refused += 1;
    return answer;
  }

  // A judge's "may I?" (D310): reading a file of the copy, and nothing else.
  // Nothing of a judge's is put to the person.
  function judgePermit(entry, { seat, work, question, used }) {
    if (question?.kind === "read") {
      const decided = decide(question, { folder: work.folder, tools: work.tools, policy: entry.policy, project: work.project ?? null });
      if (decided.answer === "allow") return { allow: true };
    }
    used.refused += 1;
    const run = runOf(entry.id);
    const why = question?.kind === "read" ? "A judge reads only this copy." : "A judge changes nothing: it only reads this copy.";
    event(run, "run.tool_refused", `Not allowed: ${seat.name}, a judge, asked to ${question?.label || question?.kind}. ${why}`, { kind: question?.kind, label: short(String(question?.label ?? ""), 300), why, who: seat.name, judge: true });
    return { allow: false, why: `${why} The app refused it.` };
  }

  // Opening the run's copy in the person's own Unity (D284, D285): asked
  // once per run, before Unity runs any of the game's C#, the AIs' included.
  async function askUnity(entry, { taskId, requestId, seat, editor }) {
    const run = runOf(entry.id);
    const copy = copies?.copyOfRun(run.id);
    const project = copy ? records.byId("projects", copy.project_id) : null;
    let scripts = null;
    try {
      scripts = (await copies.changes({ runId: run.id })).files.filter((file) => /\.cs$/i.test(file.path)).length;
    } catch {
      scripts = null;
    }
    const askId = newId("ask");
    const subject = { game: project?.name ?? "the game", editor: editor ?? null, scripts, startedAt: run.started_at ?? run.created_at };
    records.tx(() => {
      records.insert("run_asks", { id: askId, run_id: run.id, task_id: taskId, request_id: requestId, participant_id: seat.seatId, who: seat.name, kind: "unity", subject_json: JSON.stringify(subject), state: "open", created_at: records.iso() });
      event(run, "run.asked", `${seat.name} wants to open this run\u{2019}s copy in your Unity. You were asked.`, { askId, taskId, requestId, who: seat.name, subject });
    });
    tell(run, { ask: askId });
    const waits = isLong(limitsOf(run));
    return new Promise((resolve) => {
      const timer = waits ? null : timers.setTimeout(() => decideAsk(entry, askId, "refused", "app", "Nobody answered within ten minutes, so the app said no."), ASK_MS);
      entry.asks.set(askId, { resolve, timer, requestId });
    });
  }

  function decideAsk(entry, askId, state, by, reason = null) {
    const waiting = entry.asks.get(askId);
    const row = db.get("SELECT * FROM run_asks WHERE id = ?", askId);
    if (!row || row.state !== "open") return false;
    records.tx(() => {
      records.update("run_asks", askId, { state, decided_by: by, reason, decided_at: records.iso() });
      const run = runOf(row.run_id);
      event(run, "run.ask_answered", state === "allowed" ? (row.kind === "unity" ? `You let ${row.who} open this run\u{2019}s copy in your Unity.` : `You allowed ${row.who} once.`) : state === "withdrawn" ? (row.kind === "lead" ? "The question of who leads was withdrawn." : row.kind === "kept" ? "The run went on: a week started again." : row.kind === "judges" ? "The judges\u{2019} question was withdrawn." : `${row.who}\u{2019}s question was withdrawn: its step had ended.`) : `${by === "person" ? "You" : "The app"} said no to ${row.who}.${reason ? ` ${reason}` : ""}`, { askId, state, by });
    });
    if (waiting) {
      if (waiting.timer !== null) timers.clearTimeout(waiting.timer);
      entry.asks.delete(askId);
      waiting.resolve(state === "allowed" ? { allow: true } : { allow: false, why: state === "withdrawn" ? "The step ended." : by === "person" ? "The person said no." : (reason ?? "The app said no.") });
    }
    tell(runOf(row.run_id));
    return true;
  }

  function withdrawAsks(entry, requestId = null) {
    for (const [askId, waiting] of [...entry.asks]) if (requestId === null || waiting.requestId === requestId) decideAsk(entry, askId, "withdrawn", "app");
  }

  // ---- driving a run -------------------------------------------------------------------
  const lastCheck = (taskId) => db.get("SELECT state, summary, output FROM run_checks WHERE task_id = ? ORDER BY started_at DESC, rowid DESC LIMIT 1", taskId) ?? null;
  const stepView = (task) => {
    const limit = parse(task.limit_json, null);
    return { n: task.position, to: task.to_label, model: task.model ?? null, effort: task.effort ?? null, task: task.brief, skills: parse(task.skills_json, []).map((ref) => ref.name), state: task.status === "completed" ? "done" : task.status, result: task.result_summary, note: task.check_note, after: parse(task.after_json, []), redoWhy: parse(task.context_json, {})?.redoWhy ?? null, looks: looks(task), files: parse(task.files_json, []), check: lastCheck(task.id), milestone: task.milestone ?? null, cutOff: task.status === "unknown" && parse(task.context_json, {})?.cutOff === true, limit: limit && (task.status !== "completed") ? { back: limit.back ? Date.parse(limit.back) : null, waits: limit.waits === true } : null };
  };
  const milestonesOf = (run) => parse(run.milestones_json, []);
  // The person's first message, for every check and the report (D282): in
  // their own words, or as the lead listed it when the message was long.
  const askedOf = (run) => {
    const body = run.message_id ? db.get("SELECT body FROM messages WHERE id = ?", run.message_id)?.body ?? "" : "";
    const said = saidOf(run).filter((one) => one.read !== null).map((one) => ({ at: one.at, words: one.body }));
    const later = said.length ? { said } : {};
    if (!body) return said.length ? later : null;
    return body.length <= ASKED_MAX ? { words: body, ...later } : { list: parse(run.asked_json, []), ...later };
  };
  // What the person wrote to the lead while this run went on (D353), oldest
  // first. `read` is null until the lead was given it, or its turn passed it on.
  const saidOf = (run) =>
    db
      .all("SELECT id, body, created_at AS at, meta_json FROM messages WHERE conversation_id = ? AND author_kind = 'person' AND json_extract(meta_json, '$.runId') = ? AND json_extract(meta_json, '$.during') = 1 ORDER BY seq", run.conversation_id, run.id)
      .map((row) => ({ id: row.id, body: row.body, at: row.at, meta: parse(row.meta_json, {}), read: parse(row.meta_json, {}).read ?? null }));
  const markSaid = (messageId, fields) => {
    const row = db.get("SELECT meta_json FROM messages WHERE id = ?", messageId);
    records.update("messages", messageId, { meta_json: JSON.stringify({ ...parse(row?.meta_json, {}), ...fields }) });
  };
  const notesOf = (runId) => db.all("SELECT body, created_at AS at FROM run_notes WHERE run_id = ? ORDER BY created_at, rowid", runId);

  // ---- who is at a limit (H3's readings, D181, D279) --------------------------------------
  // The members of the run's team whose plan is used up now, by what their
  // own programs last reported; never read on a timer.
  // A step that names a model of its own is held only to that model's windows (D362).
  function limitedOf(entry, step = null) {
    const run = runOf(entry.id);
    const conversation = records.byId("conversations", run.conversation_id);
    let state;
    try {
      state = book.sendState(conversation, host.limits);
    } catch {
      return [];
    }
    const at = now();
    const inTeam = (state.members ?? []).filter((member) => entry.team.some((seat) => seat.seatId === member.seat.id));
    const modelOf = (member) => (step?.model && step.seatId === member.seat.id ? step.model : member.seat.model);
    const backOf = (member) => (step?.model && step.seatId === member.seat.id && member.connection && member.adapter?.simulated !== true ? book.atLimit(member.connection.id, step.model) : (member.backAt ?? null));
    const atLimit = inTeam.map((member) => ({ seatId: member.seat.id, name: member.name, back: backOf(member) })).filter((member) => member.back !== null && member.back > at);
    // Down to the share of its week the person keeps (D296, D297): given no
    // step until its week starts again, unless the person let this run use it.
    const share = readPolicy(policyOf()).keep;
    const off = parse(run.kept_off_json, []);
    const kept = inTeam
      .filter((member) => member.connection && !off.includes(member.seat.id) && !atLimit.some((one) => one.seatId === member.seat.id))
      .map((member) => ({ member, window: keptWindow(windowsFor(book.limitsOf(member.connection.id), modelOf(member)), share, at) }))
      .filter(({ window }) => window !== null)
      .map(({ member, window }) => ({ seatId: member.seat.id, name: member.name, back: window.resetsAt, kept: true, left: window.left, share }));
    return [...atLimit, ...kept];
  }
  // Only the members at their plan limit: the lead's own turns are not held
  // back by the share kept for the person (D297).
  const atLimitOf = (entry) => limitedOf(entry).filter((member) => !member.kept);
  // How much one member has left, as its program last said: "51% of its next 5 hours".
  function leftOf(entry, seatId) {
    const run = runOf(entry.id);
    const conversation = records.byId("conversations", run.conversation_id);
    try {
      const member = book.sendState(conversation, host.limits).members?.find((one) => one.seat.id === seatId);
      const window = member?.connection ? tightest(book.limitsOf(member.connection.id)) : null;
      return window ? { percent: Math.round(window.left * 100), label: window.label } : null;
    } catch {
      return null;
    }
  }
  const keptApartOf = (run) => {
    const conversation = records.byId("conversations", run.conversation_id);
    return Boolean(conversation?.project_id) && book.keptApart(conversation.project_id);
  };
  // What an AI ran into, in words for the person: its plan's limit, or on an
  // API key the most they let it spend (D345).
  const limitWords = (seatId) => (book.roomOf(records.byId("participants", seatId)?.connection_id ?? null) === null ? "its plan limit" : "your spending cap");
  // Its cap raised, or put back on a plan, while the person was asked: there
  // is nothing to wait for. While it is still being checked, the check's end
  // wakes the run (limitsChanged).
  const backAlready = (seatId) => {
    const seat = records.byId("participants", seatId);
    const connection = records.byId("connections", seat?.connection_id ?? "");
    return Boolean(connection) && book.atLimit(connection.id, seat.model) === null && book.status(connection).ready === true;
  };
  // Whether a request ended because its AI's plan limit was reached, and when it is back.
  function limitOf(asked) {
    const code = asked?.request?.error_code ?? asked?.refusal?.code ?? null;
    if (!isLimitCode(code)) return null;
    const back = asked.request?.connection_id ? book.atLimit(asked.request.connection_id, asked.request.model) : null;
    return { back };
  }

  // The person raised what an AI may spend on its API key (D345), or changed
  // how it is paid for: a run that waits for that AI looks again now.
  function limitsChanged(connectionId) {
    const free = (model) => book.atLimit(connectionId, model) === null;
    for (const entry of live.values()) {
      const seats = new Map(entry.team.map((member) => records.byId("participants", member.seatId)).filter((seat) => seat?.connection_id === connectionId).map((seat) => [seat.id, seat.model]));
      const back = tasksOf(entry.id).filter((task) => task.status === "planned" && task.wait_until && seats.has(task.to_participant_id) && free(task.model ?? seats.get(task.to_participant_id)));
      if (back.length === 0 && ![...seats.values()].some(free)) continue;
      records.tx(() => {
        for (const task of back) records.update("tasks", task.id, { wait_until: null, limit_json: null });
      });
      entry.recheck = true;
      wake(entry);
    }
  }

  // Whoever of a run waits (for its Resume, a time, a place) looks again: all
  // of them, each to its own reason (D362).
  function wake(entry) {
    const waiting = [...entry.wakers];
    entry.wakers.clear();
    for (const waker of waiting) waker();
  }

  // ---- a free place (D362) ------------------------------------------------------------------
  // The app runs only so many requests at once, chats and runs together. A
  // turn of a run waits for a place and holds none meanwhile. Whether there
  // is one is asked again right before the request is made, with nothing
  // awaited in between, because another may have taken it.
  const forPlace = new Set();
  const placeFree = () => db.get("SELECT count(*) AS n FROM requests WHERE ended_at IS NULL").n < host.limits.concurrent;
  const unwatch = host.subscribe((said) => {
    if (said.final !== true) return;
    const waiting = [...forPlace];
    forPlace.clear();
    for (const waker of waiting) waker();
  });
  async function waitForPlace(entry, who, { taskId = null, over = () => false } = {}) {
    const key = `${who} ${taskId ?? ""}`;
    if (!entry.placeTold?.has(key)) {
      (entry.placeTold ??= new Set()).add(key);
      event(runOf(entry.id), "run.waits_for_place", `${who} waits for a free place: this app runs at most ${plural(host.limits.concurrent, "request")} at once, and that many are running.`, { taskId });
    }
    if (taskId) working.set(taskId, { place: true, lines: [] });
    tell(runOf(entry.id));
    while (!entry.stop && !placeFree() && !over()) {
      await new Promise((resolve) => {
        const waker = () => {
          forPlace.delete(waker);
          entry.wakers.delete(waker);
          resolve();
        };
        forPlace.add(waker);
        entry.wakers.add(waker);
      });
    }
    if (taskId) working.delete(taskId);
    if (!entry.stop) tell(runOf(entry.id));
  }

  // Sleeping until a time: woken early by a stop or the app closing. A timer
  // holds at most about 24 days, so a longer wait sleeps in parts.
  async function sleepUntil(entry, ms, over = () => false) {
    while (!entry.stop && !over() && ms - now() > 0) {
      await new Promise((resolve) => {
        const waker = () => {
          timers.clearTimeout(timer);
          resolve();
        };
        const timer = timers.setTimeout(() => {
          entry.wakers.delete(waker);
          resolve();
        }, Math.min(ms - now(), 2_000_000_000));
        entry.wakers.add(waker);
      });
    }
  }
  // A step that may change files: in a copy, these take turns.
  // A step the lead said only looks (D352) changes none: the app holds it to
  // that, so such steps run side by side, and never beside one that changes files.
  const looks = (task) => parse(task.context_json, {})?.looks === true;
  const worksOnFiles = (task) => parse(task.tools_json, []).some((tool) => tool === "files" || tool === "commands");
  const writes = (task) => worksOnFiles(task) && !looks(task);

  async function waitWhilePaused(entry) {
    while (!entry.stop && runOf(entry.id)?.paused_at) {
      await new Promise((resolve) => entry.wakers.add(resolve));
    }
  }

  async function drive(entry, conversation, { goal, messageId, chosen = [] }) {
    // The chat's last run may still be bringing its work in (H7).
    await bringing.get(conversation.id);
    if (entry.stop) return;
    // 0. In a linked project, the copy, ready before anyone is given anything.
    if (copies && copies.folderOf(conversation.project_id) && !copies.copyOfRun(entry.id)) {
      tell(runOf(entry.id));
      const copy = copies.continueIn({ run: runOf(entry.id), conversation }) ?? (await copies.make({ run: runOf(entry.id), conversation }));
      if (entry.stop) return;
      if (copy?.state !== "ready") return finish(entry, "failed", "copy_failed", copy?.failure ?? "The copy of the project could not be made.");
      update(entry.id, { folder: copies.workOf(copy) });
      tell(runOf(entry.id));
    }
    // 1. The plan.
    const goalRow = db.get("SELECT seq FROM messages WHERE id = ?", messageId);
    const catalog = catalogOf(conversation);
    const minutes = spanOf(limitsOf(runOf(entry.id)));
    const { asked: planned, read: plan } = await askLeadRead(
      entry,
      "lead_plan",
      (told) => planRequestText({ goal, team: entry.team, recent: recentOf(conversation, goalRow.seq), project: projectOf(runOf(entry.id)), catalog, chosen, minutes, limited: limitedOf(entry), told, judges: judgeNames(runOf(entry.id)) }),
      (text) => readPlan(shownText(text), entry.team, catalog, projectOf(runOf(entry.id)), minutes),
      (plan) => plan.kind !== "bad",
      messageId,
    );
    if (entry.stop || planned.handled) return;
    if (planned.limit) return stopAtLimit(entry, planned.limit);
    if (!planned.ok) return finish(entry, "interrupted", "plan_failed", planned.refusal?.message ?? planned.said?.sentence ?? "The lead did not answer.");
    if (plan.kind === "bad") return finish(entry, "interrupted", "plan_unreadable", plan.why);
    // From here a message of the person's is read (D353): once the plan is on record.
    entry.planned?.();
    if (plan.kind === "answer") {
      // A simple goal: the lead's answer is shown as it is, and the run ends.
      db.run("UPDATE messages SET meta_json = json_set(meta_json, '$.internal', json('false'), '$.answered', json('true')) WHERE id = ?", planned.request.reply_message_id);
      await heard(entry);
      if (entry.stop) return;
      if (!entry.replanned) return finish(entry, "completed", "answered_directly", null, planned.request.reply_message_id);
      records.tx(() => records.update("runs", entry.id, { status: "running", goal: runOf(entry.id).goal ?? short(goal, 300), done_when: runOf(entry.id).done_when ?? "The lead judges the goal reached." }));
      return rounds(entry, conversation);
    }
    records.tx(() => {
      const at = records.iso();
      records.update("runs", entry.id, { goal: plan.goal ?? short(goal, 300), done_when: plan.doneWhen, status: "running", milestones_json: plan.milestones.length ? JSON.stringify(plan.milestones.map((name) => ({ name, doneAt: null }))) : null, asked_json: String(goal).length > ASKED_MAX && plan.personSaid.length ? JSON.stringify(plan.personSaid) : null });
      for (const step of plan.steps) insertTask(entry.id, step, at, null, conversation);
      const given = plan.steps.filter((step) => step.skills?.length).map((step) => `step ${step.n} with ${step.skills.join(" and ")}`);
      event(runOf(entry.id), "run.planned", `${entry.lead.name} planned ${plural(plan.steps.length, "step")}${plan.milestones.length ? ` in ${plural(plan.milestones.length, "milestone")}` : ""}: ${plan.steps.map((step) => `${step.n}. ${step.to}`).join(", ")}.${given.length ? ` Your skills: ${given.join("; ")}.` : ""}`, { steps: plan.steps });
    });
    tell(runOf(entry.id));
    await rounds(entry, conversation);
  }

  function insertTask(runId, step, at, redoWhy = null, conversation = null) {
    // A step's skills, each at the version it has now: the AI is given that version.
    const refs = skills && step.skills?.length ? skills.refsByName(step.skills, conversation?.project_id ?? null) : [];
    records.insert("tasks", {
      id: newId("tsk"),
      run_id: runId,
      from_participant_id: null,
      to_participant_id: step.seatId,
      from_label: "",
      to_label: step.to,
      title: short(step.task.split("\n")[0], 120),
      brief: step.task,
      context_json: redoWhy || step.looks ? JSON.stringify({ ...(redoWhy ? { redoWhy } : {}), ...(step.looks ? { looks: true } : {}) }) : null,
      status: "planned",
      position: step.n,
      origin: "local",
      created_at: at,
      tools_json: JSON.stringify(step.tools),
      after_json: JSON.stringify(step.after),
      skills_json: refs.length ? JSON.stringify(refs) : null,
      milestone: step.milestone ?? null,
      model: step.model ?? null,
      effort: step.effort ?? null,
    });
  }

  // Rounds of steps, each followed by the lead's check, until the lead is
  // done, a limit is reached, or the person stops it.
  async function rounds(entry, conversation) {
    for (;;) {
      if (entry.stop) return;
      const stepped = await runSteps(entry);
      if (entry.stop) return;
      if (stepped.limit) return stopAtLimit(entry, stepped.limit);
      const run = runOf(entry.id);
      const limits = limitsOf(run);
      if (!limits.open && run.rounds_used >= limits.rounds) return report(entry, conversation, `the run\u{2019}s limit of ${plural(limits.rounds, "round")} was reached`);
      await waitWhilePaused(entry);
      await heard(entry);
      if (entry.stop) return;
      if (entry.replanned) continue;
      const catalog = catalogOf(conversation);
      const { asked: checked, read: check } = await askLeadRead(entry, "lead_check", (told) => {
        const current = runOf(entry.id);
        const left = limits.open ? "This run has no set end: it goes on until the goal is done or the person stops it." : `Left in this run: ${limits.answers + current.extra_answers - current.answers_used} answers, ${limits.rounds - current.rounds_used - 1} more checks.`;
        return checkRequestText({ goal: current.goal, doneWhen: current.done_when, steps: tasksOf(entry.id).map(stepView), round: current.rounds_used + 1, left, project: projectOf(current), catalog, minutes: spanOf(limits), milestones: milestonesOf(current), notes: notesOf(current.id), limited: limitedOf(entry), keptApart: keptApartOf(current), told, asked: askedOf(current), judges: judgeNames(current), picks: picksModels(entry.team), team: entry.team, here: Boolean(conversation.project_id && copies?.briefOf?.(conversation.project_id)) });
      }, (text) => readCheck(text, tasksOf(entry.id).length, entry.team, catalog, projectOf(runOf(entry.id)), spanOf(limits), milestonesOf(runOf(entry.id)).length), (check) => check.ok);
      if (entry.stop || checked.handled) return;
      if (checked.limit) return stopAtLimit(entry, checked.limit);
      db.run("UPDATE runs SET rounds_used = rounds_used + 1 WHERE id = ?", entry.id);
      if (!checked.ok) return finish(entry, "interrupted", "check_failed", checked.refusal?.message ?? checked.said?.sentence ?? "The lead did not answer its check.");
      if (!check.ok) return finish(entry, "interrupted", "check_unreadable", check.why);
      const changed = applyCheck(entry, check, conversation);
      noteOf(entry, check);
      if (check.here) records.tx(() => records.update("runs", entry.id, { here_json: JSON.stringify(check.here), here_at: records.iso() }));
      // The lead's suggestions, at any check (D326): a skill, kept as the
      // person's settings say; a program of tools, made only on their press.
      if (skills && check.suggestion) suggestSkill(entry, readSuggestion(check.suggestion, catalog));
      if (check.tool) suggestTool(entry, check.tool);
      // What the person wrote meanwhile comes before "done" (D353).
      await heard(entry);
      if (entry.stop) return;
      if (entry.replanned) {
        update(entry.id, { quiet_rounds: 0 });
        tell(runOf(entry.id));
        continue;
      }
      if (check.done) {
        // The judges look at the work first (D310): the lead's fix steps run
        // as a new round, or the run goes on to the report.
        const judged = await judging(entry, conversation);
        if (judged === "handled" || entry.stop) return;
        await heard(entry);
        if (entry.stop) return;
        if (judged === "again" || entry.replanned) {
          update(entry.id, { quiet_rounds: 0 });
          tell(runOf(entry.id));
          continue;
        }
        return report(entry, conversation, null);
      }
      const quiet = changed ? 0 : runOf(entry.id).quiet_rounds + 1;
      update(entry.id, { quiet_rounds: quiet });
      if (quiet >= 2) return report(entry, conversation, "two rounds in a row brought nothing new");
      // A run until it is done that finished no milestone in 6 hours of work
      // stops and asks the person (D296, D297).
      const after = runOf(entry.id);
      if (limits.open && goneMs(after, now()) - after.progress_ms >= PROGRESS_MS) return stopAtLimit(entry, "progress");
      tell(runOf(entry.id));
    }
  }

  // What the lead's check says, put on record. Returns whether it asked for
  // anything new: a step again, or a new step.
  function applyCheck(entry, check, conversation = null, { said = false } = {}) {
    const run = runOf(entry.id);
    const limits = limitsOf(run);
    const tasks = tasksOf(entry.id);
    const byN = (n) => tasks.find((task) => task.position === n);
    let changed = false;
    const lines = [];
    records.tx(() => {
      const at = records.iso();
      for (const { n, note } of check.notes) {
        const task = byN(n);
        if (!task) continue;
        records.update("tasks", task.id, { check_note: note });
        lines.push(`step ${n}: ${note}`);
      }
      for (const redo of check.redo) {
        const task = byN(redo.n);
        if (!task || task.status === "planned" || task.status === "running") continue;
        // Asked for by the person (D353), it is not held to the run's own limit.
        if (!said && task.attempts >= limits.retries) {
          records.update("tasks", task.id, { check_note: `${task.check_note ? `${task.check_note} ` : ""}Not asked again: the run\u{2019}s limit of ${plural(limits.retries, "retry", "retries")} for a step was reached.` });
          continue;
        }
        // A model or an effort named for it again, from its AI's list (D294);
        // otherwise it keeps what it had.
        const member = entry.team.find((one) => one.seatId === task.to_participant_id);
        const repick = redo.model !== undefined || redo.effort !== undefined ? pickOf(member, redo.model ?? task.model, redo.effort ?? (redo.model !== undefined ? null : task.effort)) : null;
        records.update("tasks", task.id, { status: "planned", brief: redo.task ?? task.brief, context_json: JSON.stringify({ redoWhy: redo.why, ...(looks(task) ? { looks: true } : {}) }), attempts: task.attempts + 1, result_summary: task.result_summary, ended_at: null, commit_id: null, ...(repick ? { model: repick.model, effort: repick.effort } : {}) });
        lines.push(`step ${redo.n} again: ${redo.why}`);
        changed = true;
      }
      for (const step of check.add) {
        insertTask(entry.id, step, at, null, conversation);
        lines.push(`new step ${step.n} for ${step.to}`);
        changed = true;
        // The rest of a step whose AI reached its limit, given to another (D279).
        const left = tasks.find((task) => task.limit_json && task.to_participant_id !== step.seatId && !parse(task.limit_json, {}).waits && !parse(task.limit_json, {}).handedTo);
        if (left) {
          records.update("tasks", left.id, { limit_json: JSON.stringify({ ...parse(left.limit_json, {}), handedTo: { n: step.n, to: step.to } }) });
          event(run, "run.handed_on", `${entry.lead.name} gave the rest of step ${left.position} to ${step.to} as step ${step.n}.`, { from: left.position, to: step.n, who: step.to });
        }
      }
      // A step at its limit that the lead looked at and did not hand on: the
      // steps after it may go on without it.
      for (const task of tasks) {
        const limit = task.status === "failed" ? parse(task.limit_json, null) : null;
        if (!limit || limit.seen) continue;
        const current = parse(db.get("SELECT limit_json FROM tasks WHERE id = ?", task.id)?.limit_json, {}) ?? {};
        if (!current.handedTo) records.update("tasks", task.id, { limit_json: JSON.stringify({ ...current, seen: true }) });
      }
      if (!said) event(run, "run.checked", `${entry.lead.name} checked round ${run.rounds_used}${lines.length ? `: ${lines.join("; ")}` : ": nothing to change"}.${check.done ? " Done." : ""}`, { accept: check.accept, redo: check.redo, add: check.add.map((step) => step.n), notes: check.notes, done: check.done });
    });
    return changed;
  }

  // Runs every step that can run now, side by side within the limits, until
  // none is left to run. Resolves to { limit } when a limit stopped it.
  async function runSteps(entry) {
    const going = new Map();
    let limit = null;
    entry.replanned = false;
    for (;;) {
      // The person's word to the lead comes before anything new starts (D353).
      await heard(entry);
      if (entry.stop || limit) break;
      entry.replanned = false;
      const run = runOf(entry.id);
      const limits = limitsOf(run);
      const tasks = tasksOf(entry.id);
      // A step whose AI reached its limit has not ended for the steps after it
      // until the lead has looked at it; one it handed on ends with the step
      // that took it over (D279).
      const byPosition = new Map(tasks.map((task) => [task.position, task]));
      // A step has not ended either while its commit and check go on (D362).
      const hasEnded = (task, depth = 0) => {
        if (!task || task.status === "planned" || task.status === "running" || going.has(task.id)) return false;
        const limit = task.status === "failed" ? parse(task.limit_json, null) : null;
        if (!limit) return true;
        if (limit.handedTo) return depth < 8 && hasEnded(byPosition.get(limit.handedTo.n), depth + 1);
        return limit.seen === true;
      };
      const ended = new Set(tasks.filter((task) => hasEnded(task)).map((task) => task.position));
      const at = tasks.filter((task) => going.has(task.id));
      const busySeats = new Set(at.filter((task) => task.status === "planned" || task.status === "running").map((task) => task.to_participant_id));
      // In a copy, one step that changes files at a time, to the end of its
      // commit and its check (D362).
      // So too in the folder of the project or the chat (D349).
      const inTurn = Boolean(copies?.copyOfRun(entry.id)) || folders !== null;
      let writing = inTurn && at.some((task) => writes(task));
      // Steps that only look share the copy with each other, not with a change.
      let looking = inTurn && at.some((task) => worksOnFiles(task) && looks(task));
      const waitingFor = (task) => (task.wait_until ? Date.parse(task.wait_until) > now() : false);
      const ready = run.paused_at ? [] : tasks.filter((task) => task.status === "planned" && !going.has(task.id) && !waitingFor(task) && parse(task.after_json, []).every((n) => ended.has(n)));
      let started = false;
      for (const task of ready) {
        if (going.size >= limits.atOnce || busySeats.has(task.to_participant_id)) continue;
        if (inTurn && writing && worksOnFiles(task) && looks(task)) continue;
        if (inTurn && writes(task)) {
          if (writing || looking) continue;
          writing = true;
        }
        const seat = entry.team.find((member) => member.seatId === task.to_participant_id);
        if (!seat) {
          records.tx(() => records.update("tasks", task.id, { status: "failed", result_summary: null, check_note: "That AI is no longer in the team.", ended_at: records.iso() }));
          continue;
        }
        busySeats.add(task.to_participant_id);
        if (inTurn && worksOnFiles(task) && looks(task)) looking = true;
        const promise = runStep(entry, task, seat, tasks).then((outcome) => {
          going.delete(task.id);
          if (outcome?.limit) limit = outcome.limit;
          return outcome;
        });
        going.set(task.id, promise);
        started = true;
      }
      if (going.size === 0) {
        if (run.paused_at && tasks.some((task) => task.status === "planned")) {
          await waitWhilePaused(entry);
          continue;
        }
        // Only steps that wait for an AI's reset are left: the run waits with
        // them, its clock stopped, and goes on at the reset (D279).
        const waits = tasks.filter((task) => task.status === "planned" && waitingFor(task));
        if (waits.length > 0) {
          const until = Math.min(...waits.map((task) => Date.parse(task.wait_until)));
          records.tx(() => records.update("runs", entry.id, { ...clockStop(runOf(entry.id)), waits_json: JSON.stringify({ kind: "reset", until: new Date(until).toISOString() }) }));
          tell(runOf(entry.id));
          entry.recheck = false;
          await sleepUntil(entry, until, () => entry.recheck === true || entry.replanned === true);
          if (entry.stop) break;
          records.tx(() => records.update("runs", entry.id, { ...clockGo(runOf(entry.id)), waits_json: null }));
          tell(runOf(entry.id));
          continue;
        }
        // Nothing can run: every step has ended, or waits on one that cannot.
        // A step that waits on one at its limit waits for the lead's check.
        const onLimit = (task) => parse(task.after_json, []).some((n) => {
          const before = byPosition.get(n);
          const limit = before?.status === "failed" ? parse(before.limit_json, null) : null;
          return Boolean(limit && (!limit.seen || limit.handedTo));
        });
        const stuck = tasks.filter((task) => task.status === "planned" && !onLimit(task));
        if (stuck.length > 0 && !started) {
          records.tx(() => {
            for (const task of stuck) records.update("tasks", task.id, { status: "failed", check_note: "It waited on a step that could not run.", ended_at: records.iso() });
          });
        }
        break;
      }
      await Promise.race([...going.values(), new Promise((resolve) => (entry.saidWake = resolve))]);
      entry.saidWake = null;
    }
    await Promise.all(going.values());
    return limit ? { limit } : {};
  }

  async function runStep(entry, task, seat, tasks) {
    const run = runOf(entry.id);
    // An AI known to be at its plan limit is not given the step (D279).
    const limited = limitedOf(entry, { seatId: seat.seatId, model: task.model });
    const known = limited.find((member) => member.seatId === seat.seatId);
    // Every AI of the team is down to the share kept or at its limit, and
    // one of them only by the share: the run waits, on a card (D297).
    // Judged by the models of their seats, as the card's wait is: where only
    // the step's own model is held, the lead looks at it instead (D362).
    const seats = known?.kept ? limitedOf(entry) : [];
    if (known?.kept && seats.some((one) => one.kept) && entry.team.every((member) => seats.some((one) => one.seatId === member.seatId))) {
      await keptWait(entry);
      return {};
    }
    if (known) return reachedLimit(entry, task, seat, { back: known.back, kept: known.kept ? known : null }, null);
    // Every place taken: the step waits, still planned, and is looked at
    // again when there is one, as the plan is then (D362).
    const noPlace = async () => {
      await waitForPlace(entry, `Step ${task.position}, ${seat.name},`, { taskId: task.id, over: () => entry.replanned === true });
      return {};
    };
    if (!placeFree()) return noPlace();
    const all = tasksOf(entry.id);
    const step = stepView(task);
    const inputs = step.after.map((n) => all.find((other) => other.position === n)).filter(Boolean).map(stepView);
    // In a copy, the files the team changed so far: an AI there has no git
    // to see them (trial run 3, D321).
    let changed = [];
    if (projectOf(run)) {
      try {
        changed = (await copies.changes({ runId: run.id })).files ?? [];
      } catch {
        changed = [];
      }
    }
    const text = stepRequestText({ goal: run.goal, lead: entry.lead.name, step, total: all.length, inputs, project: projectOf(run), changed });
    const wanted = parse(task.tools_json, []);
    const tools = { web: wanted.includes("web") && seat.tools.web, files: wanted.includes("files") && seat.tools.files, commands: wanted.includes("commands") && seat.tools.commands };
    // Codex's files go with its commands, in its sandbox.
    if (seat.adapterId === "codex-chat") tools.files = tools.files && tools.commands;
    // In a project's copy, an AI that works on its files has all the tools
    // the person's settings give it, as in its own program (H7, D277).
    const project = workProjectOf(run);
    if (project && worksOnFiles(task)) Object.assign(tools, { web: seat.tools.web, files: seat.tools.files && (seat.adapterId !== "codex-chat" || seat.tools.commands), commands: seat.tools.commands });
    // Without a copy, a step works in the folder of the project or the chat
    // (D349); what it changes there is put on record when it ends.
    let room = null;
    let noRoom = null;
    if (folders && !copies?.copyOfRun(run.id) && !ownFiles(run)) {
      if (writes(task)) {
        try {
          room = await roomFor(entry, task, seat);
        } catch (error) {
          noRoom = `The folder for its files could not be used: ${error?.message ?? error}`;
        }
        if (entry.stop) {
          if (entry.stop !== "app") await room?.finish();
          return {};
        }
      }
      const there = room?.folder ?? folders.readFolder(records.byId("conversations", run.conversation_id));
      if (there) update(run.id, { folder: there });
    }
    // A copy is taken away: without a folder of the chat's, the run has none.
    const leaveRoom = async () => {
      await room.finish();
      update(run.id, { folder: folders.readFolder(records.byId("conversations", run.conversation_id)) });
    };
    if (!noRoom && !entry.stop && !placeFree()) {
      if (room) await leaveRoom();
      return noPlace();
    }
    const work = { folder: runOf(run.id).folder ?? ensureFolder(entry), tools, ...(project ? { project } : {}), ...(project && worksOnFiles(task) && looks(task) ? { looks: true } : {}), ...(chatTools ? chatTools.stepExtras(run.conversation_id, seat.adapterId, tools) : {}) };
    // The skills the lead gave this step (H6), at their versions on record:
    // their text goes with the step, and each shows as its own part.
    const given = skills ? skills.blocks(parse(task.skills_json, [])) : [];
    if (given.length > 0) skills.markUsed(given.map((block) => block.ref));
    const turnText = [text, ...given.map((block) => block.text)].join("\n\n");
    // The model and effort the lead chose for the step (D294), if any.
    const choice = task.model || task.effort ? { model: task.model ?? null, effort: task.effort ?? null } : null;
    const done = noRoom ? { ok: false, refusal: { code: "folder", message: noRoom }, text: null } : await ask(entry, { seat, purpose: "step", taskId: task.id, turns: [{ role: "user", text: turnText }], given: [{ from: `${entry.lead.name}, your lead`, text }, ...given.map((block) => ({ from: block.from, text: block.text, kind: "skill" }))], work, choice });
    // The app closed while it worked: the close says what became of it, and
    // the next start what it did to its files.
    if (entry.stop === "app") return {};
    if (room) await leaveRoom();
    if (done.stopped) return {};
    const hit = !done.ok && !entry.stop ? limitOf(done) : null;
    if (hit) return reachedLimit(entry, task, seat, hit, done);
    if (done.limit) {
      records.tx(() => records.update("tasks", task.id, { status: "planned" }));
      return { limit: done.limit };
    }
    // The makes it asked for: the step ends when the person has answered
    // each and each is made; the lead is told what became of them.
    let made = "";
    const replyId = done.request?.reply_message_id ?? null;
    if (makes && done.ok && replyId && !entry.stop) {
      entry.makesOf.add(replyId);
      made = await makes.afterStep(replyId).catch((error) => {
        log(`a step's makes broke off: ${error?.message ?? error}`);
        return "";
      });
      entry.makesOf.delete(replyId);
    }
    records.tx(() => {
      const at = records.iso();
      records.update("tasks", task.id, {
        status: done.ok ? "completed" : done.refusal ? "failed" : done.status === "cancelled" ? "cancelled" : "failed",
        result_summary: done.text !== null && done.text !== undefined ? [made ? shownText(done.text) : done.text, made].filter(Boolean).join("\n\n") : done.refusal ? null : task.result_summary,
        result_message_id: done.request?.reply_message_id ?? task.result_message_id,
        used_json: JSON.stringify(done.used ?? {}),
        // Read again: the lead may have ended it after the person's word (D353).
        check_note: done.refusal ? done.refusal.message : (db.get("SELECT check_note FROM tasks WHERE id = ?", task.id)?.check_note ?? null),
        ended_at: at,
      });
      event(run, "run.step_ended", `Step ${task.position}, ${seat.name}: ${done.ok ? "done" : (done.refusal?.message ?? done.said?.label ?? "ended without a result")}.`, { taskId: task.id, requestId: done.request?.id ?? null, used: done.used ?? {} });
    });
    tell(runOf(entry.id));
    // In a copy: what the step changed is saved, and the project's check run on it.
    if (copies?.copyOfRun(run.id) && writes(task) && !entry.stop) {
      const saved = await saveWork(run, task, seat.name);
      tell(runOf(entry.id));
      if (saved.ok && saved.commit && !entry.stop) {
        await copies.check({ runId: run.id, taskId: task.id });
        tell(runOf(entry.id));
      }
    }
    return {};
  }

  // What a step left in the copy, as its commit. Where git could not make it,
  // the step did not finish, and it says why where the lead reads it (D362).
  async function saveWork(run, task, who, more = {}) {
    const saved = await copies.saveStep({ runId: run.id, task: db.get("SELECT * FROM tasks WHERE id = ?", task.id), who, ...more }).catch((error) => ({ ok: false, why: error?.message ?? String(error) }));
    if (saved.ok) return saved;
    const why = short(String(saved.why || "git gave no reason").trim(), 300);
    records.tx(() => {
      const now = db.get("SELECT status, check_note, context_json FROM tasks WHERE id = ?", task.id);
      // `unsaved`: it was done but for this, and is done once its work is saved.
      records.update("tasks", task.id, { ...(now.status === "completed" ? { status: "failed", context_json: JSON.stringify({ ...parse(now.context_json, {}), unsaved: true }) } : {}), check_note: [withoutNotSaved(now.check_note), notSavedText(task.position, why)].filter(Boolean).join(" ") });
      event(run, "run.step_not_saved", `What step ${task.position}, ${who}, changed could not be saved in the copy, so it was not checked: ${why}`, { taskId: task.id, why });
    });
    return saved;
  }

  // The folder a step works in (D349). While its drive is gone the step waits,
  // the run's clock stopped, and looks again every few seconds.
  async function roomFor(entry, task, seat) {
    let waited = false;
    for (;;) {
      if (entry.stop) return null;
      try {
        const room = folders.open({ conversationId: runOf(entry.id).conversation_id, runId: entry.id, taskId: task.id, who: seat.name, ai: aiTone(seat.adapterId) });
        try {
          await room.begin();
        } catch (error) {
          await room.finish();
          throw error;
        }
        if (waited) {
          records.tx(() => records.update("runs", entry.id, { waits_json: null, ...clockGo(runOf(entry.id)) }));
          tell(runOf(entry.id));
        }
        return room;
      } catch (error) {
        if (error?.code !== "folder_gone") throw error;
        if (!waited) {
          waited = true;
          records.tx(() => {
            records.update("runs", entry.id, { waits_json: JSON.stringify({ kind: "folder", until: null, why: short(String(error.message), 300) }), ...clockStop(runOf(entry.id)) });
            event(runOf(entry.id), "run.waits_for_folder", `Step ${task.position} waits: ${error.message}`, { taskId: task.id });
          });
          tell(runOf(entry.id));
        }
        await sleepUntil(entry, now() + FOLDER_LOOK_MS);
      }
    }
  }

  // A member reached its plan limit in a step (D279). What it wrote is kept
  // in the copy. Where the project lets no other AI stand in and the reset is
  // known, the step waits for it; otherwise the lead is told, and hands the
  // rest to another member.
  async function reachedLimit(entry, task, seat, { back, kept = null }, done) {
    const run = runOf(entry.id);
    const waits = back !== null && keptApartOf(run);
    const inCopy = Boolean(copies?.copyOfRun(run.id)) && writes(task);
    const when = back ? `back at ${clockWords(back, now())}` : "back at a time not known";
    // Down to the share of its week the person keeps (D297), not at its limit.
    const keptWords = kept ? `${seat.name} is down to the ${Math.round(kept.share * 100)}% of its week you keep for yourself. This run gives it nothing more until its week starts again, ${clockWords(back, now())}.` : null;
    records.tx(() => {
      const at = records.iso();
      const limit = JSON.stringify({ back: back ? new Date(back).toISOString() : null, waits, who: seat.name, ...(limitWords(seat.seatId) === "your spending cap" ? { cap: true } : {}), ...(kept ? { kept: true, share: kept.share } : {}) });
      if (waits) records.update("tasks", task.id, { status: "planned", wait_until: new Date(back).toISOString(), limit_json: limit, ...(done ? { used_json: JSON.stringify(done.used ?? {}), result_message_id: done.request?.reply_message_id ?? task.result_message_id } : {}) });
      else records.update("tasks", task.id, { status: "failed", limit_json: limit, result_summary: done?.text ?? task.result_summary, result_message_id: done?.request?.reply_message_id ?? task.result_message_id, used_json: JSON.stringify(done?.used ?? {}), check_note: keptWords ?? `${seat.name} reached ${limitWords(seat.seatId)}; ${when}.`, ended_at: at });
      event(
        run,
        "run.member_limit",
        kept
          ? `${keptWords}${waits ? ` This project lets no other AI stand in, so step ${task.position} waits until then.` : ""}`
          : waits
            ? `${seat.name} reached its limit in step ${task.position}, ${when}. This project lets no other AI stand in, so step ${task.position} waits until then. The other steps go on.`
            : `${seat.name} reached ${limitWords(seat.seatId)} in step ${task.position}, ${when}.${done && inCopy ? " What it had written is kept in the copy." : ""}`,
        { taskId: task.id, who: seat.name, back, waits, kept: Boolean(kept) },
      );
    });
    tell(runOf(entry.id));
    // What it wrote before the limit is kept as the step's commit.
    if (done && inCopy && !entry.stop) {
      await saveWork(run, task, seat.name);
      tell(runOf(entry.id));
    }
    return {};
  }

  // ---- the share kept for the person (D296, D297) ---------------------------------------------
  // Every AI of the team is down to the share the person keeps, or at its
  // limit: the run waits, its clock stopped, on a card. It goes on by itself
  // when the first week starts again, or at once when the person lets it use
  // one AI's share. One card at a time.
  function keptWait(entry) {
    if (entry.keptWaiting) return entry.keptWaiting;
    entry.keptWaiting = (async () => {
      const run = runOf(entry.id);
      const kept = limitedOf(entry).filter((member) => member.kept);
      const back = Math.min(...limitedOf(entry).map((member) => member.back).filter((ms) => Number.isFinite(ms)));
      if (kept.length === 0 || !Number.isFinite(back)) return;
      const tasks = tasksOf(run.id);
      const subject = { back: new Date(back).toISOString(), share: kept[0].share, options: kept.map((member) => ({ seatId: member.seatId, name: member.name, left: Math.round(member.left * 100), back: new Date(member.back).toISOString() })), done: tasks.filter((task) => task.status === "completed").length, total: tasks.length };
      const askId = newId("ask");
      records.tx(() => {
        records.insert("run_asks", { id: askId, run_id: run.id, task_id: null, request_id: null, participant_id: null, who: "The team", kind: "kept", subject_json: JSON.stringify(subject), state: "open", created_at: records.iso() });
        records.update("runs", run.id, { status: "waiting_for_user", waits_json: JSON.stringify({ kind: "kept", until: subject.back }), ...clockStop(run) });
        event(run, "run.kept_waits", `Every AI of this run is down to the share of its week you keep. The run waits until ${clockWords(back, now())}, when the first week starts again.`, { askId, until: subject.back });
      });
      tell(runOf(run.id), { ask: askId });
      let answered = null;
      const answer = new Promise((resolve) => entry.asks.set(askId, { resolve, timer: null, requestId: null })).then((given) => {
        answered = given;
        if (given?.choice && given.choice !== "wait") wake(entry);
      });
      void answer;
      entry.recheck = false;
      await sleepUntil(entry, back, () => entry.recheck === true || (answered !== null && answered.choice !== "wait"));
      if (entry.stop) return;
      // The week started again with nobody's answer: the card is withdrawn.
      if (answered === null && db.get("SELECT state FROM run_asks WHERE id = ?", askId)?.state === "open") decideAsk(entry, askId, "withdrawn", "app");
      if (!OPEN_RUN.includes(runOf(run.id)?.status)) return;
      records.tx(() => records.update("runs", run.id, { status: "running", waits_json: null, ...clockGo(runOf(run.id)) }));
      tell(runOf(run.id));
    })().finally(() => {
      entry.keptWaiting = null;
    });
    return entry.keptWaiting;
  }

  // ---- the judges (D310) -------------------------------------------------------------------
  const JUDGE_NAMES = { "claude-code": "Claude", "codex-chat": "ChatGPT", antigravity: "Gemini" };
  // Who judges a run: Settings as they were at its start, or as the person
  // changed them on its plan card. A run from before judges has none.
  const judgesOf = (run) => readJudges(parse(run.judges_json, null) ?? { on: false, list: [] });
  // Their names, for the lead (D352): null where no judge ever looks, which
  // is a run without a project's copy.
  const judgeNames = (run) => {
    if (!projectOf(run)) return null;
    const panel = judgesOf(run);
    return panel.on ? [...new Set(panel.list.map((judge) => JUDGE_NAMES[judge.adapter] ?? judge.adapter))] : [];
  };
  const judgeRows = (runId, round = null) => (round === null ? db.all("SELECT * FROM run_judges WHERE run_id = ? ORDER BY round, position", runId) : db.all("SELECT * FROM run_judges WHERE run_id = ? AND round = ? ORDER BY position", runId, round));
  // The project's last check of the run's copy (a run that goes on in an
  // earlier run's copy keeps that run's checks), or of the run without one.
  const lastRunCheck = (runId) => {
    const copy = copies?.copyOfRun(runId);
    return (copy ? db.get("SELECT command, state, summary, output FROM run_checks WHERE copy_id = ? ORDER BY started_at DESC, rowid DESC LIMIT 1", copy.id) : db.get("SELECT command, state, summary, output FROM run_checks WHERE run_id = ? ORDER BY started_at DESC, rowid DESC LIMIT 1", runId)) ?? null;
  };
  // Why the judges did not look (D320), as the person reads it.
  const NOT_JUDGED = Object.freeze({
    no_change: "The judges did not look: the team changed no files, so there was no work for them to judge.",
    failed: "The judges did not look at the work: the project\u{2019}s check did not pass on the last change.",
    not_run: "The judges did not look at the work: the project\u{2019}s check could not run on the last change.",
  });

  // Where the lead says the run is done. Resolves to "report" (approved, the
  // person accepted, or not judged), "again" (the lead planned fix steps) or
  // "handled" (the run stopped or ended meanwhile).
  async function judging(entry, conversation) {
    for (;;) {
      // Paused, nothing new starts; the judges are read after the pause, so a
      // change the person made meanwhile is the one that holds.
      await waitWhilePaused(entry);
      if (entry.stop) return "handled";
      const run = runOf(entry.id);
      const panel = judgesOf(run);
      const project = projectOf(run);
      if (!panel.on || panel.list.length === 0 || !project) return "report";
      // The judges look at changed work, checked as it is now (D320). A change
      // the check has not seen (a step cut off when the app closed) is checked
      // first; nothing changed is not "did not pass".
      const seen = await copies.checkedNow({ runId: run.id });
      if (entry.stop) return "handled";
      let why = seen.files.length === 0 ? "no_change" : null;
      if (!why && project.check) {
        let last = seen.current ? seen.last : null;
        if (!last) {
          last = await copies.check({ runId: run.id });
          tell(runOf(run.id));
          if (entry.stop) return "handled";
        }
        why = last?.state === "passed" ? null : last?.state === "failed" ? "failed" : "not_run";
      }
      if (why) {
        event(runOf(run.id), "run.not_judged", NOT_JUDGED[why], { why });
        tell(runOf(run.id));
        return "report";
      }
      // The app closed on the person's card, and nothing changed since: the
      // same card again, with no new round.
      const left = cardLeft(run);
      if (left) {
        const choice = await judgesCard(entry, left.round, left.blocking);
        if (choice === null || entry.stop) return "handled";
        if (choice === "said") return moreRoom(entry), "again";
        if (choice === "accept") return "report";
        moreRoom(entry);
      }
      const round = run.judge_rounds + 1;
      const ended = await judgeRound(entry, conversation, round);
      if (entry.stop) return "handled";
      if (ended.limit) {
        stopAtLimit(entry, ended.limit);
        return "handled";
      }
      const rows = judgeRows(run.id, round);
      const judged = rows.filter((row) => row.state === "approved" || row.state === "findings");
      if (judged.length === 0) {
        const looked = rows.some((row) => row.state === "unreadable" || row.state === "failed");
        if (looked) holdBring.add(run.id);
        event(runOf(run.id), "run.not_judged", looked ? `No judge\u{2019}s answer could be read in round ${round}. The run ends, and its work waits for you.` : `No judge could look at the work in round ${round}. The run ends as it would without judges.`, { round, looked });
        tell(runOf(run.id));
        return "report";
      }
      const blocking = blockingOf(rows);
      const names = (list) => (list.length <= 1 ? (list[0] ?? "") : `${list.slice(0, -1).join(", ")} and ${list.at(-1)}`);
      if (blocking.length === 0) {
        event(runOf(run.id), "run.judged", `Round ${round}: approved by ${names(judged.map((row) => row.label))}.`, { round, approved: true });
        tell(runOf(run.id));
        return "report";
      }
      event(runOf(run.id), "run.judged", `Round ${round}: ${plural(blocking.length, "finding")} that ${blocking.length === 1 ? "breaks" : "break"} the goal, from ${names([...new Set(blocking.map((finding) => finding.by))])}.`, { round, approved: false, findings: blocking.length });
      tell(runOf(run.id));
      if (roundsDone(run.id) >= JUDGE_ROUNDS + runOf(run.id).judge_extra) {
        const choice = await judgesCard(entry, round, blocking);
        if (choice === null || entry.stop) return "handled";
        if (choice === "said") return moreRoom(entry), "again";
        if (choice === "accept") return "report";
        moreRoom(entry);
      }
      const answered = await leadAnswers(entry, conversation, blocking);
      if (answered.handled) return "handled";
      if (answered.added) return "again";
      // The lead changed nothing: judges would see the same work again. The
      // person decides now, with the lead's answers on the card.
      const choice = await judgesCard(entry, round, blocking);
      if (choice === null || entry.stop) return "handled";
      if (choice === "said") return moreRoom(entry), "again";
      if (choice === "accept") return "report";
      moreRoom(entry);
    }
  }

  // Rounds every judge of which ended: one cut short by a close or a limit is
  // not counted (it is judged again).
  const roundsDone = (runId) => db.get("SELECT COUNT(DISTINCT round) AS n FROM run_judges WHERE run_id = ? AND round NOT IN (SELECT round FROM run_judges WHERE run_id = ? AND state IN ('judging','stopped'))", runId, runId).n;
  const blockingOf = (rows) => rows.flatMap((row) => (row.state === "findings" ? parse(row.findings_json, []).map((finding, index) => ({ ...finding, index, judgeId: row.id, by: row.label })).filter((finding) => finding.kind === "blocks") : []));
  // The last complete round's card, where the app closed while it waited,
  // and no step was planned, or asked again (D362), since.
  function cardLeft(run) {
    const last = db.get("SELECT round, max(created_at) AS at FROM run_judges WHERE run_id = ? AND round NOT IN (SELECT round FROM run_judges WHERE run_id = ? AND state IN ('judging','stopped')) GROUP BY round ORDER BY round DESC LIMIT 1", run.id, run.id);
    if (!last) return null;
    const asked = db.all("SELECT state, subject_json FROM run_asks WHERE run_id = ? AND kind = 'judges'", run.id).filter((row) => parse(row.subject_json, {}).round === last.round);
    if (asked.length === 0 || asked.some((row) => row.state === "allowed")) return null;
    if (db.get("SELECT id FROM tasks WHERE run_id = ? AND (created_at > ? OR dispatched_at > ?) LIMIT 1", run.id, last.at, last.at)) return null;
    const blocking = blockingOf(judgeRows(run.id, last.round));
    return blocking.length > 0 ? { round: last.round, blocking } : null;
  }
  // "One more round": one more round of the judges, and room for it in a run
  // that has a set length (the lead's answer and a check).
  function moreRoom(entry) {
    const run = runOf(entry.id);
    const limits = parse(run.limits_json, {});
    const roomy = { ...limits };
    if (Number.isFinite(limits.rounds) && run.rounds_used + 2 > limits.rounds) roomy.rounds = run.rounds_used + 2;
    if (Number.isFinite(limits.answers)) roomy.answers = Math.max(limits.answers, run.answers_used + judgesOf(run).list.length + 4);
    records.tx(() => records.update("runs", run.id, { judge_extra: run.judge_extra + 1, ...(JSON.stringify(roomy) !== JSON.stringify(limits) ? { limits_json: JSON.stringify(roomy) } : {}) }));
  }

  // One round: every judge a new session, side by side, at most as many at
  // once as the run's own limit of AIs at once.
  async function judgeRound(entry, conversation, round) {
    const run = runOf(entry.id);
    const panel = judgesOf(run).list;
    const at = records.iso();
    const share = readPolicy(policyOf()).keep;
    const ready = [];
    records.tx(() => {
      records.update("runs", run.id, { judge_rounds: round });
      for (const [place, judge] of panel.entries()) {
        const target = targetOfJudge(entry, conversation, judge, share);
        const id = newId("jdg");
        records.insert("run_judges", { id, run_id: run.id, round, position: place + 1, adapter: judge.adapter, label: target.name, model: target.model ?? judge.model, effort: target.effort ?? null, participant_id: null, request_id: null, state: target.skip ? "skipped" : "judging", why: target.skip ?? target.note ?? null, findings_json: null, dropped: 0, created_at: at, ended_at: target.skip ? at : null });
        if (!target.skip) ready.push({ id, place, target });
      }
      event(run, "run.judging", `The judges look at the work, round ${round}: ${ready.length ? ready.map((one) => one.target.name).join(", ") : "nobody could"}.`, { round, judges: ready.length });
    });
    tell(runOf(run.id));
    let seen = { files: [], last: null };
    try {
      seen = await copies.checkedNow({ runId: run.id });
    } catch {
      seen = { files: [], last: null };
    }
    const text = judgeRequestText({ goal: run.goal, doneWhen: run.done_when, asked: askedOf(run), project: projectOf(run), check: projectOf(run)?.check ? seen.last : null, files: seen.files ?? [] });
    const atOnce = Math.max(1, limitsOf(run).atOnce);
    let limit = null;
    const queue = [...ready];
    await Promise.all(
      Array.from({ length: Math.min(atOnce, queue.length) }, async () => {
        while (queue.length > 0 && !entry.stop && !limit) {
          // Paused, a judge not started yet waits.
          await waitWhilePaused(entry);
          if (entry.stop || limit || queue.length === 0) break;
          if (!placeFree()) {
            await waitForPlace(entry, "A judge");
            continue;
          }
          const one = queue.shift();
          // It may have waited: who it is, and what is left of its plan, now (D362).
          const target = targetOfJudge(entry, conversation, panel[one.place], readPolicy(policyOf()).keep);
          if (target.skip) {
            records.tx(() => records.update("run_judges", one.id, { state: "skipped", why: target.skip, ended_at: records.iso() }));
            tell(runOf(run.id));
            continue;
          }
          const done = await runJudge(entry, conversation, { ...one, target }, text);
          if (done?.limit) limit = done.limit;
        }
      }),
    );
    // The app closing says what became of the run's judges itself.
    if (entry.stop === "app") return {};
    if (entry.stop || limit) records.tx(() => db.run("UPDATE run_judges SET state = 'stopped', ended_at = ? WHERE run_id = ? AND round = ? AND state = 'judging'", records.iso(), run.id, round));
    tell(runOf(run.id));
    return limit ? { limit } : {};
  }

  // Who a judge is in this run: its AI's connection for the project, a model
  // its catalog lists and an effort that model takes (D294), or why it is
  // skipped: not connected, at its plan limit, or down to the share kept.
  function targetOfJudge(entry, conversation, judge, share) {
    const fallbackName = JUDGE_NAMES[judge.adapter] ?? judge.adapter;
    const onTeam = entry.team.find((member) => member.adapterId === judge.adapter) ?? null;
    const preferred = onTeam ? (records.byId("participants", onTeam.seatId)?.connection_id ?? null) : null;
    const found = book.judgeConnection(conversation.project_id ?? null, judge.adapter, preferred);
    if (!found.connection) return { name: fallbackName, skip: `${fallbackName} did not judge: ${found.why}.` };
    const name = found.name ?? fallbackName;
    const listed = book.listedModels(found.connection.id);
    if (listed.length === 0) return { name, skip: `${name} did not judge: it lists no model now.` };
    const wanted = (judge.model ?? "").toLowerCase();
    const hit = listed.find((entry) => entry.model.toLowerCase() === wanted) ?? null;
    const seatModel = onTeam?.model ?? null;
    const of = hit ?? listed.find((entry) => entry.model === seatModel) ?? listed[0];
    const back = book.atLimit(found.connection.id, of.model);
    if (back !== null && back > now()) return { name, skip: `${name} did not judge: it reached ${book.roomOf(found.connection.id) === null ? "its plan limit" : "your spending cap"}, back at ${clockWords(back, now())}.` };
    const kept = keptWindow(windowsFor(book.limitsOf(found.connection.id), of.model), share, now());
    if (kept && !parse(runOf(entry.id).kept_off_json, []).includes(onTeam?.seatId)) return { name, skip: `${name} did not judge: it is down to the ${Math.round(share * 100)}% of its week you keep.` };
    const effort = judge.effort && of.efforts?.includes(judge.effort) ? judge.effort : null;
    const note = !hit && judge.model ? `${name} does not list ${judge.model} now; it judged with ${of.model}.` : judge.effort && !effort ? `${of.model} takes no effort \u{201c}${judge.effort}\u{201d}; its own was used.` : null;
    return { name, connection: found.connection, model: of.model, effort, note };
  }

  // One judge, one new session: asked, read strictly, kept.
  async function runJudge(entry, conversation, { id, place, target }, text) {
    const run = runOf(entry.id);
    const seat = records.tx(() => book.judgeSeat(conversation, { connection: target.connection, model: target.model, effort: target.effort, name: target.name, place }));
    records.tx(() => records.update("run_judges", id, { participant_id: seat.id }));
    tell(runOf(run.id));
    const work = { folder: run.folder, tools: { web: false, files: true, commands: false, pictures: false }, project: workProjectOf(run) };
    const done = await ask(entry, { seat: { seatId: seat.id, name: target.name, adapterId: target.connection.adapter, tools: work.tools }, purpose: "step", judge: id, turns: [{ role: "user", text }], given: [{ from: "The app, for the judges", text }], work });
    const end = (change) => records.tx(() => records.update("run_judges", id, { ended_at: records.iso(), ...change }));
    if (entry.stop === "app") return {};
    if (entry.stop) return end({ state: "stopped" }), {};
    if (done.limit) return end({ state: "stopped", why: "The run reached a limit." }), { limit: done.limit };
    if (!done.ok) {
      const hit = limitOf(done);
      end(hit ? { state: "skipped", why: `${target.name} did not judge: it reached ${book.roomOf(target.connection.id) === null ? "its plan limit" : "your spending cap"}${hit.back ? `, back at ${clockWords(hit.back, now())}` : ""}.` } : { state: "failed", why: `${target.name} did not judge: ${done.refusal?.message ?? done.said?.sentence ?? "its answer did not complete."}` });
      tell(runOf(run.id));
      return {};
    }
    const read = readVerdict(shownText(done.text ?? ""));
    if (!read.ok) end({ state: "unreadable", why: `${target.name}\u{2019}s answer could not be read: ${read.why}` });
    else end({ state: read.findings.some((finding) => finding.kind === "blocks") ? "findings" : "approved", findings_json: JSON.stringify(read.findings), dropped: read.dropped });
    tell(runOf(run.id));
    return {};
  }

  // The lead answers each finding that breaks the goal: a step that fixes it,
  // or why it is not a fault. Its answers are kept with the findings.
  async function leadAnswers(entry, conversation, blocking) {
    await waitWhilePaused(entry);
    if (entry.stop) return { handled: true };
    const catalog = catalogOf(conversation);
    const run = runOf(entry.id);
    let count = 0;
    const { asked: answered, read: text } = await askLeadRead(entry, "lead_check", () => (count = tasksOf(entry.id).length) >= 0 && findingsRequestText({ findings: blocking, count, team: entry.team, project: projectOf(runOf(entry.id)), asked: askedOf(runOf(entry.id)), goal: run.goal, doneWhen: run.done_when, picks: picksModels(entry.team) }), (given) => shownText(given ?? ""), (given) => jsonOf(given) !== null);
    if (entry.stop || answered.handled) return { handled: true };
    if (answered.limit) return stopAtLimit(entry, answered.limit), { handled: true };
    db.run("UPDATE runs SET rounds_used = rounds_used + 1 WHERE id = ?", entry.id);
    if (!answered.ok) return finish(entry, "interrupted", "check_failed", answered.refusal?.message ?? answered.said?.sentence ?? "The lead did not answer the judges."), { handled: true };
    const parsed = jsonOf(text);
    if (parsed === null) return finish(entry, "interrupted", "check_unreadable", "The lead\u{2019}s answer to the judges could not be read."), { handled: true };
    const limits = limitsOf(runOf(entry.id));
    const check = readCheck(text, count, entry.team, catalog, projectOf(runOf(entry.id)), spanOf(limits), milestonesOf(runOf(entry.id)).length);
    const added = check.ok ? check.add : [];
    const answers = readAnswers(parsed, blocking.length, added);
    let fixed = 0;
    let kept = 0;
    records.tx(() => {
      const at = records.iso();
      for (const step of added) insertTask(entry.id, step, at, null, conversation);
      const byJudge = new Map();
      for (const [index, finding] of blocking.entries()) {
        const answer = answers.get(index + 1) ?? null;
        if (answer?.step) fixed += 1;
        else if (answer?.reason) kept += 1;
        const list = byJudge.get(finding.judgeId) ?? parse(db.get("SELECT findings_json FROM run_judges WHERE id = ?", finding.judgeId)?.findings_json, []);
        const step = answer?.step ? added.find((one) => one.n === answer.step) : null;
        list[finding.index] = { ...list[finding.index], answer: answer?.step ? { step: answer.step, to: step?.to ?? null } : answer?.reason ? { reason: answer.reason } : { none: true } };
        byJudge.set(finding.judgeId, list);
      }
      for (const [judgeId, list] of byJudge) records.update("run_judges", judgeId, { findings_json: JSON.stringify(list) });
      const none = blocking.length - fixed - kept;
      event(runOf(entry.id), "run.findings_answered", `${entry.lead.name} answered the judges: ${[fixed && `${plural(fixed, "finding")} to fix in ${plural(added.length, "new step")}`, kept && `${plural(kept, "finding")} not changed, with its reason`, none && `${plural(none, "finding")} not answered`].filter(Boolean).join("; ")}.`, { fixed, kept, none, steps: added.map((step) => step.n) });
    });
    tell(runOf(entry.id));
    return { added: added.length > 0 };
  }

  // After the last round a finding still breaks the goal: the run stops and
  // asks the person, on a card that waits for them (D310). Resolves to the
  // person's choice, "accept" or "more", or null when the run ended meanwhile.
  async function judgesCard(entry, round, blocking) {
    // The person already told the lead what to do next (D353): no question.
    await heard(entry);
    if (entry.stop) return null;
    if (entry.replanned) return "said";
    const run = runOf(entry.id);
    const tasks = tasksOf(run.id);
    const rows = judgeRows(run.id, round);
    const subject = {
      round,
      done: tasks.filter((task) => task.status === "completed").length,
      total: tasks.length,
      check: lastRunCheck(run.id)?.state ?? null,
      approved: rows.filter((row) => row.state === "approved").map((row) => row.label),
      findings: blocking.map((finding) => ({ by: finding.by, where: finding.where, breaks: finding.breaks, seen: finding.seen })),
      answered: judgeRows(run.id).filter((row) => row.round <= round).flatMap((row) => parse(row.findings_json, []).filter((finding) => finding.answer?.reason).map((finding) => ({ by: row.label, reason: finding.answer.reason }))).slice(-4),
    };
    const askId = newId("ask");
    records.tx(() => {
      records.insert("run_asks", { id: askId, run_id: run.id, task_id: null, request_id: null, participant_id: null, who: "The judges", kind: "judges", subject_json: JSON.stringify(subject), state: "open", created_at: records.iso() });
      records.update("runs", run.id, { status: "waiting_for_user", ...clockStop(run) });
      event(run, "run.judges_ask", `The judges still find ${plural(blocking.length, "thing")} after ${plural(round, "round")}. You were asked.`, { askId, round, findings: blocking.length });
    });
    tell(runOf(run.id), { ask: askId });
    const answer = await new Promise((resolve) => entry.asks.set(askId, { resolve, timer: null, requestId: null }));
    if (entry.stop || !answer?.choice || !OPEN_RUN.includes(runOf(run.id)?.status)) return null;
    const after = runOf(run.id);
    records.tx(() => records.update("runs", run.id, { status: "running", ...clockGo(after) }));
    tell(runOf(run.id));
    return answer.choice;
  }

  // ---- the lead's turns (D279, D280) ---------------------------------------------------------
  // One turn of the lead: its plan, a check or its report. What it is told
  // once goes with it, and is let go of when it was handed over and answered.
  // When the lead is at its plan limit, the person is asked who leads, or
  // whether to wait for the reset; resolves to { handled: true } when the run
  // ended or stopped meanwhile.
  // One turn at a time: a check, and an answer to the person (D353), each see
  // what the other changed.
  async function askLead(entry, purpose, textOf, carries = null) {
    const free = await leadTurn(entry);
    try {
      return await leadAsked(entry, purpose, textOf, carries);
    } finally {
      free();
    }
  }
  // The same turn, with its answer read. An answer that came and could not be
  // read, or a request that was never handed over, is asked for once more, in
  // the same words, after a line that says so where it could not be read (D364).
  // One that was handed over and has no answer never is: only the person's Go
  // on takes the run up then (D362).
  async function askLeadRead(entry, purpose, textOf, readOf, readable, carries = null) {
    let unread = null;
    for (let again = false; ; again = true) {
      let told = [];
      // Only the lead whose answer it was is told: another may lead by now.
      const asked = await askLead(entry, purpose, (given) => `${unread === entry.lead.seatId ? `${UNREAD_TEXT}\n\n` : ""}${textOf((told = given))}`, carries);
      if (entry.stop || asked.handled || asked.limit) return { asked, read: null };
      const read = asked.ok ? readOf(asked.text) : null;
      if (asked.ok && readable(read)) return { asked, read };
      // What it was told once goes with the next turn again.
      if (asked.ok && told.length > 0) records.tx(() => records.update("runs", entry.id, { told_json: JSON.stringify([...told, ...toldOf(runOf(entry.id))]) }));
      unread = asked.ok ? entry.lead.seatId : null;
      if (again || !(asked.ok || asked.refusal || asked.request?.dispatched_at === null)) return { asked, read };
      event(runOf(entry.id), "run.lead_asked_again", `${asked.ok ? `${entry.lead.name}\u{2019}s answer could not be read` : `${entry.lead.name} was not given its turn`}. It is asked once more.`, { purpose });
      await waitWhilePaused(entry);
    }
  }
  async function leadTurn(entry) {
    const before = entry.turn ?? Promise.resolve();
    let free = null;
    entry.turn = new Promise((resolve) => (free = resolve));
    await before;
    return free;
  }

  // ---- the person writes to the lead while it works (D353) ----------------------------------
  // The message is saved in the chat and given to the lead at once, beside
  // whatever the team is doing; nothing new starts until it answered. Its
  // answer is shown, and what it changes in the plan is made here. A message
  // is given once: when the lead did not answer it, it goes with its next check.
  // `from`: the chat it was passed on from, on the person's press (H8, D358).
  function say({ conversationId, body, skills: skillIds = null, from = null }) {
    const conversation = isId(conversationId, "cnv") ? records.byId("conversations", conversationId) : null;
    if (!conversation) throw new InputError("That conversation does not exist.");
    const text = block(body, { field: "The message", max: LIMITS.body, required: false });
    if (text.trim() === "") return { ok: false, code: "empty", message: "There is no text to send." };
    const run = db.get(`SELECT * FROM runs WHERE conversation_id = ? AND status IN (${OPEN_RUN.map(() => "?").join(",")}) ORDER BY rowid DESC LIMIT 1`, conversation.id, ...OPEN_RUN);
    const entry = run ? live.get(run.id) : null;
    if (!entry || entry.stop || entry.reporting) return { ok: false, code: "not_working", message: "The lead is not working now." };
    if (from === null && records.assetsOfDraft(conversation.id).length > 0) return { ok: false, code: "no_files_for_lead", message: "The lead is not given files yet. Remove them, or give them to one AI with @name. Nothing was sent." };
    const picked = !Array.isArray(skillIds) || skillIds.length === 0 ? { ok: true, refs: [] } : skills ? skills.chosen(skillIds, conversation.project_id ?? null) : { ok: false, code: "no_skills", message: "This version has no skills. Nothing was sent." };
    if (!picked.ok) return picked;
    const messageId = newId("msg");
    records.tx(() => {
      const at = records.iso();
      records.insert("messages", { id: messageId, conversation_id: conversation.id, seq: records.nextSeq(conversation.id), author_kind: "person", author_label: "You", body: text, meta_json: JSON.stringify({ to: [entry.lead.seatId], toNames: [entry.lead.name], runId: run.id, during: true, ...(from ? { from } : {}), ...(picked.refs.length ? { skills: picked.refs } : {}) }), delivery: "local_only", origin: "local", created_at: at });
      if (picked.refs.length) skills.markUsed(picked.refs);
      // What the person is writing there stays when a message is passed on to it.
      if (from === null) {
        db.run("DELETE FROM draft_assets WHERE conversation_id = ?", conversation.id);
        db.run("DELETE FROM drafts WHERE conversation_id = ?", conversation.id);
      }
      records.update("conversations", conversation.id, { updated_at: at });
      records.event({ type: "message.added", projectId: conversation.project_id, conversationId: conversation.id, runId: run.id, subjectId: messageId, summary: `You wrote to ${entry.lead.name}, your lead, while the run goes on. It was saved on this computer.`, data: { characters: text.length, runId: run.id } });
    });
    void readSaidOf(entry, conversation);
    tell(runOf(run.id));
    return { ok: true, runId: run.id, messageId };
  }

  // Before there is a plan the lead has nothing to change: a message waits for it.
  function waitsForPlan(entry) {
    entry.ready = new Promise((resolve) => (entry.planned = resolve));
  }

  // The main line of the run waits here until every message was looked at.
  async function heard(entry) {
    while (entry.reading && !entry.stop) await entry.reading;
  }

  function readSaidOf(entry, conversation) {
    if (!entry.reading) {
      entry.reading = (async () => {
        await entry.ready;
        for (;;) {
          const free = await leadTurn(entry);
          try {
            // What the lead's last turn asked for is put on record first.
            await new Promise((resolve) => setImmediate(resolve));
            if (entry.stop || !OPEN_RUN.includes(runOf(entry.id)?.status)) return;
            const unread = saidOf(runOf(entry.id)).filter((one) => one.read === null);
            if (unread.length === 0) return;
            await answerSaid(entry, conversation, unread);
          } finally {
            free();
          }
        }
      })()
        .catch((error) => log(`a message to the lead was not read: ${error?.stack ?? error}`))
        .finally(() => {
          entry.reading = null;
          wake(entry);
          entry.saidWake?.();
          if (entry.replanned) letJudgesCardGo(entry);
        });
      // Steps that are at work go on; whoever waits for them looks up.
      entry.saidWake?.();
    }
    return entry.reading;
  }

  async function answerSaid(entry, conversation, unread) {
    while (!entry.stop && !placeFree()) await waitForPlace(entry, `${entry.lead.name}, with your message,`);
    if (entry.stop) return;
    const run = runOf(entry.id);
    const last = unread.at(-1);
    const later = (why) => {
      records.tx(() => {
        for (const one of unread) markSaid(one.id, { read: "next" });
        event(runOf(entry.id), "run.said_later", `${entry.lead.name} did not answer your message now (${why}). It is given your words at its next check.`, { messageId: last.id });
      });
      tell(runOf(entry.id));
    };
    const limited = atLimitOf(entry).find((member) => member.seatId === entry.lead.seatId);
    if (limited) return later(`it reached ${limitWords(entry.lead.seatId)}`);
    const steps = tasksOf(entry.id).map(stepView);
    const project = projectOf(run);
    const catalog = catalogOf(conversation);
    const briefNow = conversation.project_id && copies?.briefText ? copies.briefText(conversation.project_id) : null;
    const text = saidRequestText({ goal: run.goal ?? run.title, doneWhen: run.done_when ?? "The lead judges the goal reached.", steps, words: unread.map((one) => one.body), chosen: unread.flatMap((one) => (one.meta.skills ?? []).map((ref) => ref.name)), asked: askedOf(run), project, team: entry.team, catalog, milestones: milestonesOf(run), notes: notesOf(run.id), picks: picksModels(entry.team), paused: Boolean(run.paused_at), brief: briefNow });
    // Given once: marked before it goes, so that a closed app never sends it again.
    records.tx(() => {
      for (const one of unread) markSaid(one.id, { read: "next" });
      // The person's own question does not use up the run's answers.
      db.run("UPDATE runs SET extra_answers = extra_answers + 1 WHERE id = ?", entry.id);
    });
    const asked = await ask(entry, { seat: entry.lead, purpose: "lead_check", turns: [{ role: "user", text }], given: [{ from: "The app, with your message", text }], carries: unread.map((one) => one.id), aside: { seatId: book.leadSeat(conversation, entry.lead.seatId).id, messageId: last.id } });
    if (entry.stop) return;
    if (!asked.ok) return later(asked.limit ? "the run is at its limit" : (asked.refusal?.message ?? asked.said?.label ?? "it gave no answer"));
    const limits = limitsOf(runOf(entry.id));
    // Steps may have ended while it wrote: what it changes is held to how they are now.
    const said = readSaid(shownText(asked.text ?? ""), tasksOf(entry.id).map(stepView), entry.team, catalog, project, spanOf(limits), milestonesOf(runOf(entry.id)).length);
    const changed = said.any ? await applySaid(entry, said, conversation) : [];
    // The lines of the brief that the person's message changed, in their own
    // folder as one commit they can undo (H8, D358). It is the brief's words
    // only: the run works on in its copy.
    let brief = null;
    if (said.brief?.length && briefNow !== null) {
      const done = await copies.changeBrief({ projectId: conversation.project_id, conversationId: conversation.id, messageId: asked.request.reply_message_id, changes: said.brief, by: entry.lead.name }).catch((error) => ({ ok: false, message: error?.message ?? String(error) }));
      brief = done.ok ? { id: done.briefId, lines: done.changed, missed: done.missed } : { refused: done.message ?? "The brief could not be changed.", lines: said.brief };
      if (!done.ok || done.missed) records.tx(() => addTold(runOf(entry.id), `Your change to the brief was ${done.ok ? "made in part" : "not made"}: ${done.ok ? "a line you gave is not in it as you wrote it" : done.message}.`));
    }
    if (said.bad) records.tx(() => addTold(runOf(entry.id), "The changes in your last answer to the person could not be read, so none was made. Make them now, in this check, if they are still needed."));
    records.tx(() => {
      for (const one of unread) markSaid(one.id, { read: "now" });
      const replyId = asked.request.reply_message_id;
      const row = db.get("SELECT body, meta_json FROM messages WHERE id = ?", replyId);
      const words = said.words || (changed.length ? `${changed.join(". ")}.` : row.body);
      const worth = said.worth && conversation.project_id ? { why: said.worth, answer: null } : null;
      records.update("messages", replyId, { body: words, meta_json: JSON.stringify({ ...parse(row.meta_json, {}), internal: false, purpose: "lead_said", changed, ...(brief ? { briefChange: brief } : {}), ...(worth ? { worth } : {}), ...(said.bad ? { unread: true } : {}), ...(words !== row.body ? { whole: row.body } : {}) }) });
      event(runOf(entry.id), "run.said_answered", `${entry.lead.name} answered your message${changed.length ? `: ${changed.join("; ")}` : said.bad ? "; the changes it wrote could not be read, so none was made" : ", and changed nothing in the plan"}.`, { messageId: last.id, changed });
    });
    tell(runOf(entry.id));
  }

  // The changes of the lead's answer, on record. Returns what changed, in words.
  async function applySaid(entry, said, conversation) {
    const lines = [];
    const byN = (n) => tasksOf(entry.id).find((task) => task.position === n);
    records.tx(() => {
      const at = records.iso();
      if (said.goal || said.doneWhen) {
        records.update("runs", entry.id, { ...(said.goal ? { goal: said.goal } : {}), ...(said.doneWhen ? { done_when: said.doneWhen } : {}) });
        if (said.goal) lines.push("Changed the goal");
      }
      for (const { n, task } of said.change) {
        records.update("tasks", byN(n).id, { brief: task, title: short(task.split("\n")[0], 120) });
        lines.push(`Changed step ${n}`);
      }
      for (const n of said.drop) {
        records.update("tasks", byN(n).id, { status: "cancelled", check_note: "Taken out after the person\u{2019}s message.", ended_at: at });
        lines.push(`Took out step ${n}`);
      }
    });
    if (said.redo.length || said.add.length) {
      const before = new Map(tasksOf(entry.id).map((task) => [task.id, task.attempts]));
      applyCheck(entry, { notes: [], accept: [], redo: said.redo, add: said.add, done: false }, conversation, { said: true });
      for (const { n } of said.redo) if (byN(n).attempts > before.get(byN(n).id)) lines.push(`Asked step ${n} again`);
      for (const step of said.add) lines.push(`Added step ${step.n} for ${step.to}`);
    }
    for (const n of said.stop) {
      const task = byN(n);
      if (task?.status !== "running" || !task.request_id) continue;
      records.tx(() => records.update("tasks", task.id, { check_note: "Stopped after the person\u{2019}s message." }));
      lines.push(`Stopped step ${n}`);
      withdrawAsks(entry, task.request_id);
      await host.cancel({ requestId: task.request_id }).catch((error) => log(`a step could not be stopped: ${error?.message ?? error}`));
    }
    if (lines.length) entry.replanned = true;
    return lines;
  }

  // The judges' card waits for the person; their word to the lead, where it
  // changed the plan, is their answer: the new steps run, and new judges look.
  function letJudgesCardGo(entry) {
    for (const [askId, waiting] of [...entry.asks]) {
      if (db.get("SELECT kind FROM run_asks WHERE id = ?", askId)?.kind !== "judges") continue;
      records.tx(() => {
        records.update("run_asks", askId, { state: "withdrawn", decided_by: "person", reason: "You told the lead what to do.", decided_at: records.iso() });
        event(runOf(entry.id), "run.ask_answered", "You told the lead what to do, so the judges\u{2019} question was closed.", { askId, state: "withdrawn", by: "person" });
      });
      entry.asks.delete(askId);
      waiting.resolve({ choice: "said" });
    }
  }

  async function leadAsked(entry, purpose, textOf, carries = null) {
    const from = purpose === "lead_plan" ? "The app, for your goal" : purpose === "lead_check" ? "The app, for your check" : "The app, for your report";
    for (;;) {
      const known = atLimitOf(entry).find((member) => member.seatId === entry.lead.seatId);
      if (!known && !placeFree()) {
        await waitForPlace(entry, `${entry.lead.name}, your lead,`);
        await waitWhilePaused(entry);
        if (entry.stop) return { handled: true };
      } else if (!known) {
        const told = toldOf(runOf(entry.id));
        const text = textOf(told);
        const asked = await ask(entry, { seat: entry.lead, purpose, turns: [{ role: "user", text }], given: [{ from, text }], ...(carries ? { carries } : {}) });
        if (entry.stop) return { handled: true };
        if (asked.ok && told.length > 0) records.tx(() => records.update("runs", entry.id, { told_json: null }));
        const hit = asked.ok || asked.limit ? null : limitOf(asked);
        if (!hit) return asked;
        if (!(await leadAtLimit(entry, hit.back))) return { handled: true };
      } else if (!(await leadAtLimit(entry, known.back))) return { handled: true };
    }
  }

  // The lead reached its plan limit: steps already working have finished,
  // nothing new starts, and the person chooses on a card that waits for them.
  async function leadAtLimit(entry, back) {
    const run = runOf(entry.id);
    const limited = limitedOf(entry);
    const options = entry.team.filter((member) => member.seatId !== entry.lead.seatId && !limited.some((one) => one.seatId === member.seatId)).map((member) => ({ seatId: member.seatId, name: member.name, left: leftOf(entry, member.seatId) }));
    if (options.length === 0 && back === null) {
      stopAtLimit(entry, "lead");
      return false;
    }
    const tasks = tasksOf(run.id);
    const lastRunCheck = db.get("SELECT state FROM run_checks WHERE run_id = ? ORDER BY started_at DESC, rowid DESC LIMIT 1", run.id);
    const window = leadWindows(entry).find((one) => one.left !== null && one.left <= 0) ?? null;
    const subject = { lead: entry.lead.name, leadSeatId: entry.lead.seatId, back: back ? new Date(back).toISOString() : null, window: window?.label ?? null, ...(limitWords(entry.lead.seatId) === "your spending cap" ? { cap: true } : {}), options, done: tasks.filter((task) => task.status === "completed").length, total: tasks.length, check: lastRunCheck?.state ?? null };
    const askId = newId("ask");
    records.tx(() => {
      records.insert("run_asks", { id: askId, run_id: run.id, task_id: null, request_id: null, participant_id: entry.lead.seatId, who: entry.lead.name, kind: "lead", subject_json: JSON.stringify(subject), state: "open", created_at: records.iso() });
      records.update("runs", run.id, { status: "waiting_for_user", ...clockStop(run) });
      event(run, "run.lead_at_limit", `${entry.lead.name}, your lead, reached ${limitWords(entry.lead.seatId)}${back ? `, back at ${clockWords(back, now())}` : ""}. You were asked who leads the rest.`, { askId, back, options: options.map((option) => option.name) });
    });
    tell(runOf(run.id), { ask: askId });
    const answer = await new Promise((resolve) => entry.asks.set(askId, { resolve, timer: null, requestId: null }));
    if (entry.stop || !answer.choice || !OPEN_RUN.includes(runOf(run.id)?.status)) return false;
    if (answer.choice === "wait") {
      records.tx(() => {
        records.update("runs", run.id, { status: "running", waits_json: JSON.stringify({ kind: "lead", until: subject.back }) });
        event(run, "run.waits_for_lead", `You chose to wait for ${entry.lead.name}. The run goes on at ${clockWords(back, now())}.`, { until: subject.back });
      });
      tell(runOf(run.id));
      entry.recheck = back !== null && backAlready(entry.lead.seatId);
      if (!entry.recheck) await sleepUntil(entry, back, () => entry.recheck === true);
      if (entry.stop) return false;
      records.tx(() => records.update("runs", run.id, { waits_json: null, ...clockGo(runOf(run.id)) }));
      tell(runOf(run.id));
      return true;
    }
    const chosen = entry.team.find((member) => member.seatId === answer.choice);
    if (!chosen) return false;
    const from = entry.lead.name;
    setLeadOf(entry, chosen);
    records.tx(() => {
      records.update("runs", run.id, { status: "running", lead_participant_id: chosen.seatId, ...clockGo(runOf(run.id)) });
      addTold(run, `You take over as the lead of this run from ${from}, which reached its plan limit; the person chose you. What happened so far is below. Go on with the plan, or change what is left of it.`);
      event(run, "run.lead_changed", `You chose ${chosen.name} as the lead for the rest of this run. It was given the app\u{2019}s recap of the run.`, { from, to: chosen.name, fromSeatId: subject.leadSeatId, toSeatId: chosen.seatId, why: "limit" });
    });
    tell(runOf(run.id));
    return true;
  }
  const setLeadOf = (entry, chosen) => {
    entry.team = entry.team.map((member) => ({ ...member, lead: member.seatId === chosen.seatId }));
    entry.lead = entry.team.find((member) => member.lead);
  };
  function leadWindows(entry) {
    const run = runOf(entry.id);
    try {
      const member = book.sendState(records.byId("conversations", run.conversation_id), host.limits).members?.find((one) => one.seat.id === entry.lead.seatId);
      return member?.connection ? book.limitsOf(member.connection.id) : [];
    } catch {
      return [];
    }
  }

  // ---- the lead's notes (D279) ---------------------------------------------------------------
  // After a check of a long run: a milestone whose steps have all ended is
  // done; the lead's note is shown when one was, or when an hour went by
  // since the last note (or the start). It waits for nobody.
  function noteOf(entry, check) {
    const run = runOf(entry.id);
    if (!isLong(limitsOf(run))) return;
    const milestones = milestonesOf(run);
    const tasks = tasksOf(run.id);
    // A milestone is done when each of its steps was accepted, dropped, or
    // handed on at a limit; a step added to it later opens it again.
    const finished = (task) => task.status === "completed" || task.status === "cancelled" || (task.status === "failed" && parse(task.limit_json, {})?.handedTo);
    const doneNow = [];
    const reopened = [];
    for (const [index, milestone] of milestones.entries()) {
      const mine = tasks.filter((task) => task.milestone === index + 1);
      const done = mine.some((task) => task.status === "completed") && mine.every(finished);
      if (done && !milestone.doneAt) doneNow.push(index + 1);
      if (!done && milestone.doneAt) reopened.push(index + 1);
    }
    const at = records.iso();
    // A milestone finished, or in a run without milestones a step accepted:
    // the progress a run until it is done is measured by (D297).
    const completed = tasks.filter((task) => task.status === "completed").length;
    const progressed = doneNow.length > 0 || (milestones.length === 0 && completed > (entry.completedSeen ?? 0));
    entry.completedSeen = completed;
    if (progressed) records.tx(() => records.update("runs", run.id, { progress_ms: goneMs(runOf(run.id), now()) }));
    if (doneNow.length || reopened.length) records.tx(() => records.update("runs", run.id, { milestones_json: JSON.stringify(milestones.map((milestone, index) => (doneNow.includes(index + 1) ? { ...milestone, doneAt: at } : reopened.includes(index + 1) ? { ...milestone, doneAt: null } : milestone))) }));
    if (!check.note) return;
    const last = db.get("SELECT max(created_at) AS at FROM run_notes WHERE run_id = ?", run.id)?.at ?? run.started_at;
    const hour = Date.parse(at) - Date.parse(last) >= NOTE_MS;
    if (doneNow.length === 0 && !hour) return;
    const id = newId("rnt");
    records.tx(() => {
      records.insert("run_notes", { id, run_id: run.id, kind: doneNow.length ? "milestone" : "hourly", milestone: doneNow[0] ?? null, by_label: entry.lead.name, body: check.note, created_at: at });
      const named = doneNow.length > 1 ? `milestones ${doneNow.slice(0, -1).join(", ")} and ${doneNow.at(-1)}` : `milestone ${doneNow[0]}`;
      event(run, "run.note", `${entry.lead.name} wrote a note${doneNow.length ? ` at ${named}` : ""}.`, { noteId: id });
    });
    tell(runOf(run.id), { note: id });
  }

  // A run from before there was one folder keeps its files where they are.
  function ownFiles(run) {
    if (!run.folder || !within(realOf(root), realOf(run.folder))) return false;
    try {
      return readdirSync(run.folder).length > 0;
    } catch {
      return false;
    }
  }

  function ensureFolder(entry) {
    const run = runOf(entry.id);
    if (run.folder) return run.folder;
    // Made once: a run whose chat had no folder for a while comes back to it.
    const own = join(root, run.id, "work");
    const had = existsSync(own) ? checkSessionFolder({ root, sessionId: run.id, workspace: realOf(own) }) : null;
    if (had && !had.ok) throw new Error(`The run\u{2019}s folder cannot be used: ${had.why}.`);
    update(run.id, { folder: had?.workspace ?? createSessionFolder({ root, sessionId: run.id, forbidden }).workspace });
    return runOf(run.id).folder;
  }

  async function report(entry, conversation, ending) {
    await heard(entry);
    if (entry.stop) return;
    // From here a new message waits for the report, and is the next goal (D353).
    entry.reporting = true;
    const { asked: reported } = await askLeadRead(entry, "lead_report", (told) => {
      const run = runOf(entry.id);
      return reportRequestText({ goal: run.goal, doneWhen: run.done_when, steps: tasksOf(entry.id).map(stepView), ending, project: projectOf(run), milestones: milestonesOf(run), notes: notesOf(run.id), told, asked: askedOf(run) });
    }, () => true, () => true);
    if (entry.stop || reported.handled) return;
    if (reported.limit) return stopAtLimit(entry, reported.limit);
    if (!reported.ok) return finish(entry, "interrupted", "report_failed", reported.refusal?.message ?? reported.said?.sentence ?? "The lead did not write its report.");
    return finish(entry, "completed", ending ? "ended_early" : "done", ending, reported.request.reply_message_id);
  }

  function stopAtLimit(entry, limit) {
    const run = runOf(entry.id);
    const limits = limitsOf(run);
    const words = limit === "progress" ? "no milestone finished in 6 hours of work" : limit === "answers" ? `the run\u{2019}s limit of ${plural(limits.answers + run.extra_answers, "answer")}` : limit === "lead" ? `${limitWords(entry.lead.seatId) === "its plan limit" ? "the lead\u{2019}s plan limit" : "your spending cap for the lead"}, with no other AI able to lead and no reset known` : `the run\u{2019}s time, ${lengthWords(limits.minutes)}`;
    finish(entry, "interrupted", `limit_${limit}`, `Stopped at ${words}.`);
  }

  // The end of a run, on record, told, and let go of.
  function finish(entry, status, reason, detail = null, reportMessageId = null) {
    const run = runOf(entry.id);
    if (!run || !OPEN_RUN.includes(run.status)) return;
    withdrawAsks(entry);
    records.tx(() => {
      records.update("runs", run.id, { status, end_reason: reason, ended_at: records.iso(), paused_at: null, waits_json: null, ...clockStop(run), ...(reportMessageId ? { report_message_id: reportMessageId } : {}) });
      for (const task of tasksOf(run.id)) if (task.status === "planned") records.update("tasks", task.id, { status: status === "cancelled" ? "cancelled" : "interrupted", ended_at: records.iso() });
      db.run("UPDATE run_judges SET state = 'stopped', ended_at = ? WHERE run_id = ? AND state = 'judging'", records.iso(), run.id);
      event(run, "run.ended", `The run ended: ${ENDING_WORDS[reason] ?? reason}.${detail ? ` ${detail}` : ""}`, { status, reason, detail });
    });
    live.delete(entry.id);
    entry.planned?.();
    wake(entry);
    tell(runOf(run.id), { ended: true });
    settleCopy(run, status === "completed" && reason === "done");
    try {
      onEnded(runOf(run.id));
    } catch (error) {
      log(`after a run: ${error?.message ?? error}`);
    }
  }

  // What the copy changed, for the card under the report (H5).
  function settleCopy(run, done) {
    // The run's running app stops first, so that nothing writes in the copy
    // while it is read or brought in (D285).
    const appStopped = apps
      ? apps
          .endRun(run.id, "Stopped \u{b7} the run ended")
          .then((done) => done?.was && noteAppStopped(run, "end", done))
          .catch((error) => log(`a run's app could not be stopped: ${error?.message ?? error}`))
      : Promise.resolve();
    if (copies?.copyOfRun(run.id)) {
      // Where the person set the project so, and the lead is done, the app
      // then brings it in, or the copy says why it waits for them (H7, D277).
      const settled = appStopped
        .then(() => copies.settle({ runId: run.id }))
        .then(() => (done ? copies.bringByLead({ runId: run.id, began: () => tell(runOf(run.id)), hold: holdBring.has(run.id) ? "not_judged" : null }) : null))
        .catch((error) => log(`a run's copy could not be read or brought in: ${error?.message ?? error}`))
        .then(() => {
          if (bringing.get(run.conversation_id) === settled) bringing.delete(run.conversation_id);
          tell(runOf(run.id));
        })
        // The app may have closed its workspace file meanwhile.
        .catch((error) => log(`a run's copy could not be shown: ${error?.message ?? error}`));
      bringing.set(run.conversation_id, settled);
    }
  }

  // A run's running app was stopped (D285): a line in the run, for the person.
  function noteAppStopped(run, by, done) {
    const minutes = Math.max(1, Math.round((done.ranMs ?? 0) / 60_000));
    const ran = minutes < 60 ? `${minutes} min` : `${Math.floor(minutes / 60)} h${minutes % 60 ? ` ${minutes % 60} min` : ""}`;
    const how = done.kind === "web" ? (done.start || "its start line") : done.kind === "electron" ? "its own Electron" : "Unity";
    const summary = by === "person" ? `You stopped the app.${done.who ? ` ${done.who} is told when it next uses it.` : ""}` : done.unity ? `The run ended, so Unity, opened by this run, was closed (ran ${ran}).` : `The run ended, so the app was stopped (${how}, ran ${ran}).`;
    try {
      event(runOf(run.id), "run.app_stopped", summary, { by, kind: done.kind, start: done.start ?? "", ranMs: done.ranMs ?? 0, unity: done.unity === true, who: done.who ?? "" });
      tell(runOf(run.id));
    } catch (error) {
      log(`a stopped app could not be noted: ${error?.message ?? error}`);
    }
  }

  // The person's Stop in the chat's App tab (D285).
  async function stopApp({ runId }) {
    const run = needRun(runId);
    if (!apps) return { ok: false, code: "no_app", message: "No app runs in this window." };
    const done = await apps.stopByPerson(run.id);
    if (done.was) noteAppStopped(run, "person", done);
    return { ok: true };
  }

  // ---- the person's presses --------------------------------------------------------------
  function pause({ runId }) {
    const run = needRun(runId);
    if (!live.has(run.id) || !OPEN_RUN.includes(run.status)) return { ok: false, code: "not_running", message: "That run is not running." };
    if (run.paused_at) return { ok: true, changed: false };
    records.tx(() => {
      records.update("runs", run.id, { paused_at: records.iso(), ...clockStop(run) });
      event(run, "run.paused", "You paused the run. What is running finishes; nothing new starts.");
    });
    tell(run);
    return { ok: true, changed: true };
  }

  function resume({ runId }) {
    const run = needRun(runId);
    const entry = live.get(run.id);
    if (!entry || !run.paused_at) return { ok: true, changed: false };
    records.tx(() => {
      records.update("runs", run.id, { paused_at: null, ...(clockWaits(run) ? {} : clockGo({ ...run, paused_at: null })) });
      event(run, "run.resumed", "You let the run go on.");
    });
    wake(entry);
    tell(run);
    return { ok: true, changed: true };
  }

  async function stop({ runId }) {
    const run = needRun(runId);
    const entry = live.get(run.id);
    if (!entry) return { ok: false, code: "not_running", message: "That run is not running." };
    entry.stop = "person";
    withdrawAsks(entry);
    for (const replyId of entry.makesOf) makes?.cancel(replyId);
    wake(entry);
    await Promise.all([...entry.running].map((requestId) => host.cancel({ requestId }).catch(() => null)));
    records.tx(() => {
      for (const task of tasksOf(run.id)) if (task.status === "running") records.update("tasks", task.id, { status: "cancelled", ended_at: records.iso() });
    });
    finish(entry, "cancelled", "stopped_by_person");
    return { ok: true };
  }

  // After a stop at a limit: the person lets it go on, with half as many
  // answers again and a quarter of an hour more. Steps that ended stay done.
  function goOn({ runId }) {
    const run = needRun(runId);
    const closed = run.status === "interrupted" && run.end_reason === "app_closed";
    if (!closed && !stoppedShort(run)) return { ok: false, code: "not_stopped", message: "Only a run that stopped at a limit, or when Conclavier closed, can go on." };
    const conversation = records.byId("conversations", run.conversation_id);
    if (db.get(`SELECT id FROM runs WHERE conversation_id = ? AND id <> ? AND status IN (${OPEN_RUN.map(() => "?").join(",")})`, run.conversation_id, run.id, ...OPEN_RUN)) return { ok: false, code: "busy", message: "Another run is going on in this chat." };
    const policy = readPolicy(policyOf());
    const team = teamOf(conversation, policy);
    if (!team.ok) return { ok: false, code: "not_available", message: team.why };
    const limits = limitsOf(run);
    // "Go on" gives the run its own length again, with the answers and rounds
    // that follow from it (D297); after the progress stop of a run until it
    // is done, 6 more hours of work to finish a milestone.
    const progress = run.end_reason === "limit_progress";
    const more = closed || progress || limits.open ? 0 : answersFor(limits.length);
    const grown = closed || progress || limits.open ? null : { ...limits, minutes: Math.max(limits.minutes, Math.floor(goneMs(run, now()) / 60_000)) + limits.length, rounds: Math.max(limits.rounds, run.rounds_used) + roundsFor(limits.length) };
    const cut = closed ? tasksOf(run.id).filter((task) => task.status === "unknown" && parse(task.context_json, {})?.cutOff === true && !parse(task.context_json, {})?.told) : [];
    records.tx(() => {
      const at = records.iso();
      records.update("runs", run.id, { status: "running", end_reason: null, ended_at: null, extra_answers: run.extra_answers + more, ...(grown ? { limits_json: JSON.stringify(grown) } : {}), ...(progress ? { progress_ms: goneMs(run, now()) } : {}), owner_instance: instance, quiet_rounds: 0, waits_json: null, ...(run.clocked ? { going_since: at } : {}) });
      for (const task of tasksOf(run.id)) if (task.status === "interrupted") records.update("tasks", task.id, { status: "planned", ended_at: null });
      if (closed) {
        addTold(run, restartText(run, cut, at));
        for (const task of cut) records.update("tasks", task.id, { context_json: JSON.stringify({ ...parse(task.context_json, {}), told: true }) });
        event(run, "run.went_on", "You let the run go on after Conclavier closed.", { closed: true, cutOff: cut.map((task) => task.position) });
      } else if (progress) {
        addTold(run, PROGRESS_TOLD);
        event(run, "run.went_on", "You let the run go on: it has 6 more hours of work to finish a milestone.", { progress: true });
      } else event(run, "run.went_on", grown ? `You let the run go on, with ${lengthWords(limits.length)} more.` : "You let the run go on.", { more, ...(grown ? { minutes: limits.length } : {}) });
    });
    const lead = team.team.find((member) => member.seatId === run.lead_participant_id) ?? team.lead;
    const entry = { id: run.id, stop: null, wakers: new Set(), running: new Set(), makesOf: new Set(), asks: new Map(), policy, team: team.team.map((member) => ({ ...member, lead: member.seatId === lead.seatId })), lead, completedSeen: tasksOf(run.id).filter((task) => task.status === "completed").length };
    if (!run.goal) waitsForPlan(entry);
    live.set(run.id, entry);
    tell(runOf(run.id));
    const continued = (async () => {
      if (closed) await keepCutOffs(run.id);
      if (entry.stop) return;
      // What the person wrote just before the run stopped (D353).
      if (saidOf(runOf(run.id)).some((one) => one.read === null)) void readSaidOf(entry, conversation);
      return runOf(run.id).goal ? rounds(entry, conversation) : drive(entry, conversation, { goal: db.get("SELECT body FROM messages WHERE id = ?", run.message_id).body, messageId: run.message_id });
    })();
    void continued.catch((error) => {
      log(`a run broke off: ${error?.stack ?? error}`);
      finish(entry, "failed", "app_error", "The app itself broke off during the run.");
    });
    return { ok: true, more };
  }

  // The person's answer to an ask: once, by a press on a card that was shown.
  function answerAsk({ askId, allow }) {
    if (!isId(askId, "ask") || typeof allow !== "boolean") throw new InputError("That is not an answer to a question of a run.");
    const row = db.get("SELECT * FROM run_asks WHERE id = ?", askId);
    if (!row || row.kind === "lead" || row.kind === "kept" || row.kind === "judges") throw new InputError("That question does not exist.");
    if (row.state !== "open") return { ok: false, code: "already_decided", message: "That question was already answered." };
    const entry = live.get(row.run_id);
    if (!entry || !entry.asks.has(askId)) {
      if (entry) decideAsk(entry, askId, "withdrawn", "app");
      return { ok: false, code: "not_waiting", message: "Nobody is waiting for that answer any more." };
    }
    decideAsk(entry, askId, allow ? "allowed" : "refused", "person");
    return { ok: true };
  }

  // The person's choice of lead, once, by a press on the card (D279): another
  // AI of the team, or waiting for the reset.
  function answerLead({ askId, choice }) {
    if (!isId(askId, "ask") || typeof choice !== "string") throw new InputError("That is not an answer to a question of a run.");
    const row = db.get("SELECT * FROM run_asks WHERE id = ?", askId);
    if (!row || (row.kind !== "lead" && row.kind !== "kept")) throw new InputError("That question does not exist.");
    if (row.state !== "open") return { ok: false, code: "already_decided", message: "That question was already answered." };
    const subject = parse(row.subject_json, {});
    const ok = choice === "wait" ? Boolean(subject.back) : (subject.options ?? []).some((option) => option.seatId === choice);
    if (!ok) throw new InputError("That is not one of the card\u{2019}s choices.");
    if (row.kind === "kept") return answerKept(row, subject, choice);
    const entry = live.get(row.run_id);
    const waiting = entry?.asks.get(askId);
    if (!waiting) {
      if (entry) decideAsk(entry, askId, "withdrawn", "app");
      return { ok: false, code: "not_waiting", message: "Nobody is waiting for that answer any more." };
    }
    const named = choice === "wait" ? "to wait" : (subject.options.find((option) => option.seatId === choice)?.name ?? "another AI");
    records.tx(() => {
      records.update("run_asks", askId, { state: "allowed", decided_by: "person", answer: choice, reason: choice === "wait" ? "Wait for the reset." : `${named} leads.`, decided_at: records.iso() });
      event(runOf(row.run_id), "run.ask_answered", choice === "wait" ? `You chose to wait for ${row.who}.` : `You chose ${named} to lead.`, { askId, state: "allowed", by: "person", choice });
    });
    entry.asks.delete(askId);
    waiting.resolve({ choice });
    tell(runOf(row.run_id));
    return { ok: true };
  }

  // The person's answer on the card of a run whose AIs are all down to the
  // share kept (D297): wait for the first week to start again, or let this
  // run use one AI's share. Once, by a press.
  function answerKept(row, subject, choice) {
    const entry = live.get(row.run_id);
    const waiting = entry?.asks.get(row.id);
    if (!waiting) {
      if (entry) decideAsk(entry, row.id, "withdrawn", "app");
      return { ok: false, code: "not_waiting", message: "Nobody is waiting for that answer any more." };
    }
    const named = choice === "wait" ? null : (subject.options.find((option) => option.seatId === choice)?.name ?? "that AI");
    records.tx(() => {
      records.update("run_asks", row.id, { state: "allowed", decided_by: "person", answer: choice, reason: named ? `Use ${named}\u{2019}s share.` : "Wait for the week to start again.", decided_at: records.iso() });
      const run = runOf(row.run_id);
      if (named) records.update("runs", run.id, { kept_off_json: JSON.stringify([...new Set([...parse(run.kept_off_json, []), choice])]) });
      event(run, "run.ask_answered", named ? `You let this run use ${named}\u{2019}s share of its week.` : "You chose to wait for the first week to start again.", { askId: row.id, state: "allowed", by: "person", choice });
    });
    entry.asks.delete(row.id);
    waiting.resolve({ choice });
    tell(runOf(row.run_id));
    return { ok: true };
  }

  // The person's answer on the judges' card (D310): accept the work as it is,
  // or one more round (the lead answers, then new judges). Once, by a press.
  function answerJudges({ askId, choice }) {
    if (!isId(askId, "ask") || (choice !== "accept" && choice !== "more")) throw new InputError("That is not an answer to the judges\u{2019} question.");
    const row = db.get("SELECT * FROM run_asks WHERE id = ?", askId);
    if (!row || row.kind !== "judges") throw new InputError("That question does not exist.");
    if (row.state !== "open") return { ok: false, code: "already_decided", message: "That question was already answered." };
    const entry = live.get(row.run_id);
    const waiting = entry?.asks.get(askId);
    if (!waiting) {
      if (entry) decideAsk(entry, askId, "withdrawn", "app");
      return { ok: false, code: "not_waiting", message: "Nobody is waiting for that answer any more." };
    }
    records.tx(() => {
      records.update("run_asks", askId, { state: "allowed", decided_by: "person", answer: choice, reason: choice === "accept" ? "Accept the work." : "One more round.", decided_at: records.iso() });
      event(runOf(row.run_id), "run.ask_answered", choice === "accept" ? "You accepted the work as it is." : "You asked for one more round of the judges.", { askId, state: "allowed", by: "person", choice });
    });
    entry.asks.delete(askId);
    waiting.resolve({ choice });
    tell(runOf(row.run_id));
    return { ok: true };
  }

  // The person changes who judges one run, from its plan card (D310): only
  // while the run goes and before its judging started.
  function changeRunJudges({ runId, change }) {
    const run = needRun(runId);
    if (!OPEN_RUN.includes(run.status)) return { ok: false, code: "not_running", message: "That run is not running." };
    if (run.judge_rounds > 0) return { ok: false, code: "judging", message: "The judges already started; they are not changed now." };
    let next;
    try {
      next = changeJudges(judgesOf(run), change);
    } catch (error) {
      throw new InputError(error.message);
    }
    records.tx(() => {
      records.update("runs", run.id, { judges_json: JSON.stringify(next) });
      event(run, "run.judges_changed", next.on && next.list.length ? `You changed the judges of this run: ${next.list.length} ${next.list.length === 1 ? "judge" : "judges"}.` : "You turned the judges off for this run.", { judges: next });
    });
    tell(runOf(run.id));
    return { ok: true };
  }

  // The person makes an AI of the team the lead again, while the run goes
  // and no card waits (D280: "Make Claude lead again").
  function setLead({ runId, seatId }) {
    const run = needRun(runId);
    const entry = live.get(run.id);
    if (!entry || !OPEN_RUN.includes(run.status)) return { ok: false, code: "not_running", message: "That run is not running." };
    if (db.get("SELECT id FROM run_asks WHERE run_id = ? AND kind = 'lead' AND state = 'open'", run.id)) return { ok: false, code: "asked", message: "Choose on the card first." };
    const chosen = entry.team.find((member) => member.seatId === seatId);
    if (!chosen) throw new InputError("That AI is not in this run\u{2019}s team.");
    if (chosen.seatId === entry.lead.seatId) return { ok: true, changed: false };
    if (limitedOf(entry).some((member) => member.seatId === chosen.seatId)) return { ok: false, code: "at_limit", message: `${chosen.name} is still at ${limitWords(chosen.seatId)}.` };
    setLeadOf(entry, chosen);
    records.tx(() => {
      records.update("runs", run.id, { lead_participant_id: chosen.seatId });
      event(run, "run.lead_changed", `You made ${chosen.name} the lead again.`, { to: chosen.name, toSeatId: chosen.seatId, why: "person" });
    });
    tell(runOf(run.id));
    return { ok: true, changed: true };
  }

  // What the lead is told after a restart (D280).
  function restartText(run, cut, at) {
    const closedAt = Date.parse(run.ended_at ?? at);
    const head = `The app closed at ${clockWords(closedAt, Date.parse(at))} and the person let the run go on at ${clockWords(Date.parse(at), Date.parse(at))}.`;
    if (cut.length === 0) return head;
    const inCopy = Boolean(copies?.copyOfRun(run.id));
    const one = cut.length === 1;
    const which = one ? `Step ${cut[0].position} (${cut[0].to_label}) was` : `Steps ${cut.map((task) => task.position).join(", ")} (${cut.map((task) => task.to_label).join(", ")}) were`;
    const left = inCopy ? `What ${one ? "it" : "they"} left in the copy is kept as ${one ? "its own commit" : "their own commits"}, marked as cut off and not checked: look at it, then plan the rest.` : `What ${one ? "it" : "they"} left in the run\u{2019}s folder is kept as it was: look at it, then plan the rest.`;
    return `${head} ${which} working when it closed; whether ${one ? "it" : "they"} finished is not known. ${left}`;
  }

  // What a step cut off by the close left in the copy: saved as its own
  // commit, marked so, and not checked. Nothing is lost, nothing is taken as checked.
  async function keepCutOffs(runId) {
    if (!copies?.copyOfRun(runId)) return;
    for (const task of tasksOf(runId)) {
      const context = parse(task.context_json, {});
      if (task.status !== "unknown" || context?.cutOff !== true || context.saved || !writes(task)) continue;
      const saved = await saveWork(runOf(runId), task, task.to_label, { cutOff: true });
      records.tx(() => records.update("tasks", task.id, { context_json: JSON.stringify({ ...parse(db.get("SELECT context_json FROM tasks WHERE id = ?", task.id)?.context_json, {}), saved: saved.ok === true }) }));
    }
  }

  // The person ends a run that stopped when the app closed: what was cut
  // off is kept, and the changes card shows what the copy changed.
  // Ending a run that stopped when Conclavier closed (D280), or at a limit
  // (D297), or where the lead's own turn failed (D362), so that it no longer
  // offers to go on.
  async function endClosed({ runId }) {
    const run = needRun(runId);
    const atLimit = stoppedShort(run);
    const byLead = LEAD_STOPS.includes(run.end_reason);
    if (run.status !== "interrupted" || (run.end_reason !== "app_closed" && !atLimit)) return { ok: false, code: "not_closed", message: "Only a run that stopped when Conclavier closed, or at a limit, is ended this way." };
    if (!atLimit) await keepCutOffs(run.id);
    const reason = byLead ? "ended_after_stop" : atLimit ? "ended_after_limit" : "ended_after_close";
    records.tx(() => {
      records.update("runs", run.id, { end_reason: reason });
      event(run, "run.ended", byLead ? "You ended the run after it stopped." : atLimit ? "You ended the run after it stopped at a limit." : "You ended the run after Conclavier closed.", { status: "interrupted", reason });
    });
    tell(runOf(run.id), { ended: true });
    settleCopy(runOf(run.id), false);
    return { ok: true };
  }

  // A run the app closed on, kept as stopped by the close (D280): a step that
  // was working is "outcome not known", a step not begun waits, its open
  // questions are withdrawn, and its clock stops when the app did.
  function closeRun(run, at) {
    records.tx(() => {
      const ended = at ?? records.iso();
      const gone = run.clocked && run.going_since ? Math.max(run.time_used_ms, run.time_used_ms + Date.parse(ended) - Date.parse(run.going_since)) : run.time_used_ms;
      records.update("runs", run.id, { status: "interrupted", end_reason: "app_closed", ended_at: ended, paused_at: null, waits_json: null, time_used_ms: gone, going_since: null });
      for (const task of tasksOf(run.id)) {
        if (task.status === "running") records.update("tasks", task.id, { status: "unknown", ended_at: ended, context_json: JSON.stringify({ ...parse(task.context_json, {}), cutOff: true }), check_note: "Conclavier closed while it worked; whether it finished is not known." });
        else if (task.status === "planned") records.update("tasks", task.id, { status: "interrupted", ended_at: ended });
      }
      for (const ask of db.all("SELECT id FROM run_asks WHERE run_id = ? AND state = 'open'", run.id)) records.update("run_asks", ask.id, { state: "withdrawn", decided_by: "app", reason: "The app closed.", decided_at: records.iso() });
      db.run("UPDATE run_judges SET state = 'stopped', ended_at = ? WHERE run_id = ? AND state = 'judging'", ended, run.id);
      event(run, "run.closed", "Conclavier closed during the run. It waits for you: one press goes on.", { status: "interrupted", reason: "app_closed" });
    });
  }

  // At the start of the app: a run left open by a run of the app that is
  // gone is kept as stopped by the close, from its last record. It is never
  // taken up by itself.
  function recover() {
    for (const run of db.all(`SELECT * FROM runs WHERE origin = 'local' AND status IN (${OPEN_RUN.map(() => "?").join(",")})`, ...OPEN_RUN)) {
      if (run.owner_instance === instance) continue;
      const last = db.get("SELECT max(at) AS at FROM events WHERE run_id = ?", run.id)?.at ?? null;
      closeRun(run, last);
    }
  }

  // The app is closing: every run is kept as stopped by the close.
  function shutdown() {
    unwatch();
    for (const entry of [...live.values()]) {
      entry.stop = "app";
      const run = runOf(entry.id);
      if (run && OPEN_RUN.includes(run.status)) closeRun(run, null);
      live.delete(entry.id);
      for (const waiting of entry.asks.values()) {
        if (waiting.timer !== null) timers.clearTimeout(waiting.timer);
        waiting.resolve({ allow: false, why: "The app closed." });
      }
      entry.asks.clear();
      wake(entry);
    }
  }

  return { submit, say, pause, resume, stop, suspended, resumed, beat, stopApp, limitsChanged, goOn, answerAsk, answerLead, answerJudges, changeRunJudges, setLead, endClosed, recover, shutdown, running: () => live.size, workOf: (taskId) => working.get(taskId) ?? null, subscribe: (listener) => (listeners.add(listener), () => listeners.delete(listener)) };
}

const LINES_KEPT = 300;
const TELL_MS = 1500;
// A label as the person reads it: the run's own folder is left out of a path.
function shortLabel(label, folder) {
  let text = label.replace(/\s+/g, " ").trim().slice(0, 300);
  if (folder) {
    for (const form of [folder, folder.replaceAll("\\", "/")]) {
      const at = text.toLowerCase().indexOf(form.toLowerCase());
      if (at >= 0) text = `${text.slice(0, at)}${text.slice(at + form.length).replace(/^[\\/]/, "")}`;
    }
    // "Searched files in <the folder itself>".
    text = text.replace(/ in (?=\s*(?:\u{b7}|$))/u, " ").trim();
  }
  return text;
}

export const ENDING_WORDS = {
  done: "the lead reported",
  answered_directly: "the lead answered by itself",
  ended_early: "the lead reported early",
  stopped_by_person: "you stopped it",
  limit_answers: "it reached its limit of answers",
  limit_minutes: "it reached its time limit",
  limit_progress: "no milestone was finished in 6 hours of work",
  plan_failed: "the lead could not plan it",
  plan_unreadable: "the lead\u{2019}s plan could not be read",
  check_failed: "the lead could not check a round",
  check_unreadable: "the lead\u{2019}s check could not be read",
  report_failed: "the lead could not write its report",
  app_closing: "the app was closed",
  app_closed: "Conclavier closed during it",
  ended_after_close: "you ended it after Conclavier closed",
  ended_after_limit: "you ended it after it stopped at a limit",
  ended_after_stop: "you ended it after it stopped",
  limit_lead: "the lead reached its limit",
  app_stopped: "the app stopped",
  app_error: "the app broke off",
  copy_failed: "the copy of the project could not be made",
};
