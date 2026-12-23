// A lead's runs as the page shows them (H4): the plan card, the hand-lines
// and checks between the replies, the person's questions, and the run's
// limits. Everything is read from the records; nothing here changes them.

import { ENDING_WORDS, goneMs, stoppedShort } from "./engine.mjs";
import { PROGRESS_MS, answersFor, isLong, readJudges, readRunLimits } from "./policy.mjs";
import { commitLine } from "../projects/rules.mjs";

const parse = (json, fallback) => {
  try {
    return json ? JSON.parse(json) : fallback;
  } catch {
    return fallback;
  }
};
const OPEN_RUN = ["planned", "running", "waiting_for_user"];

// Each AI's week as its program last said it (D297): how much is left, the
// share the person keeps, and when the week starts again.
function weeksOf(db, records, run, tasks, keep, nowMs) {
  // The team of the run's chat, in its order, and any AI that had a step.
  // A run's team is the group chat's members (the book's groupState).
  const team = records.roster(run.conversation_id, "group").filter((seat) => seat.role === "member").map((seat) => seat.id);
  const seats = [...new Set([...team, run.lead_participant_id, ...tasks.map((task) => task.to_participant_id)].filter(Boolean))];
  return seats
    .map((seatId) => {
      const seat = records.byId("participants", seatId);
      if (!seat?.connection_id) return null;
      const weeks = db.all("SELECT window, left_fraction, resets_at FROM limit_readings WHERE connection_id = ? AND left_fraction IS NOT NULL AND resets_at IS NOT NULL", seat.connection_id).filter((row) => /^(seven_day|week|weekly)/.test(row.window) && Date.parse(row.resets_at) > nowMs);
      if (weeks.length === 0) return null;
      const tight = weeks.reduce((a, b) => (b.left_fraction < a.left_fraction ? b : a));
      return { seatId, name: seat.role_label, left: Math.round(tight.left_fraction * 100), keep: Math.round(keep * 100), resetsAt: tight.resets_at };
    })
    .filter(Boolean);
}

export function runsView({ db, records, conversation, aiOf, filesOf = () => null, workOf = () => null, now = () => Date.now(), keep = 0, upgradeOf = () => null, toolsProject = null }) {
  // How an AI is told apart on screen: its tint and its two letters.
  const look = (seat) => {
    const found = seat ? aiOf(seat) : null;
    return found ? { ai: found.tone, avatar: found.avatar, model: seat.model || null } : {};
  };
  if (!conversation || conversation.origin !== "local") return [];
  const rows = db.all("SELECT * FROM runs WHERE conversation_id = ? AND origin = 'local' ORDER BY created_at, rowid", conversation.id);
  return rows.slice(-20).map((run) => {
    const lead = run.lead_participant_id ? records.byId("participants", run.lead_participant_id) : null;
    const asks = db.all("SELECT * FROM run_asks WHERE run_id = ? ORDER BY created_at, rowid", run.id);
    const openAskTasks = new Set(asks.filter((ask) => ask.state === "open").map((ask) => ask.task_id));
    const tasks = db.all("SELECT * FROM tasks WHERE run_id = ? ORDER BY position", run.id);
    const events = db.all("SELECT type, at, summary, data_json FROM events WHERE run_id = ? AND type IN ('run.tool_refused','run.checked','run.lead_changed','run.handed_on','run.app_stopped') ORDER BY id", run.id);
    const runNotes = db.all("SELECT id, kind, milestone, by_label, body, created_at FROM run_notes WHERE run_id = ? ORDER BY created_at, rowid", run.id);
    const copy = db.get("SELECT * FROM copies WHERE id = coalesce(?, (SELECT id FROM copies WHERE run_id = ?))", run.copy_id ?? null, run.id) ?? null;
    // The changes card goes under the last run that worked in the copy.
    const latest = copy ? db.get("SELECT id FROM runs WHERE copy_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1", copy.id)?.id === run.id : false;
    const checks = copy ? db.all("SELECT id, task_id, command, state, exit_code, summary, started_at, ended_at FROM run_checks WHERE run_id = ? ORDER BY started_at, rowid", run.id) : [];
    const notBrought = copy ? db.all("SELECT data_json, at FROM events WHERE run_id = ? AND type = 'copy.not_brought' ORDER BY id DESC LIMIT 1", run.id)[0] : null;
    const limits = readRunLimits(parse(run.limits_json, {}));
    const long = isLong(limits);
    const milestones = parse(run.milestones_json, []);
    const waits = parse(run.waits_json, null);
    // After which step's answer a line of the run goes, by its time: the
    // step that ended last before it (D279).
    const afterOf = (at) => tasks.filter((task) => task.result_message_id && task.ended_at && task.ended_at <= at).sort((a, b) => (a.ended_at < b.ended_at ? -1 : 1)).at(-1)?.id ?? null;
    // The lead's suggestions for the person's skills (H6, D326), and what came of each.
    const v29 = db.version >= 29;
    const suggestionRows = db.all(`SELECT id, kind, name, why, description, body, by_label, state, skill_id${v29 ? ", how, kept_version" : ""} FROM skill_suggestions WHERE run_id = ? ORDER BY created_at, rowid`, run.id);
    const suggestionOf = (row) => {
      const skill = row.skill_id ? db.get("SELECT s.version, s.removed_at, v.body FROM skills s JOIN skill_versions v ON v.skill_id = s.id AND v.version = s.version WHERE s.id = ?", row.skill_id) : null;
      return { id: row.id, kind: row.kind, name: row.name, why: row.why, description: row.description, add: row.kind === "change" ? row.body : null, text: row.kind === "new" ? row.body : null, currentText: row.kind === "change" ? (skill?.body ?? null) : null, by: row.by_label, state: row.state, how: row.how ?? null, skillId: row.skill_id, undoable: row.state === "kept" && Boolean(skill) && !skill.removed_at && skill.version === row.kept_version };
    };
    // A program of tools the lead suggested (D326), and whether the run is in Your tools.
    const toolRow = v29 ? db.get("SELECT id, name, does, why, by_label, state, made_in FROM tool_suggestions WHERE run_id = ? ORDER BY created_at LIMIT 1", run.id) : null;
    const open = OPEN_RUN.includes(run.status);
    const closed = run.status === "interrupted" && run.end_reason === "app_closed";
    // The clock is read once, so every time below is of the same moment.
    const at = now();
    const usedMs = goneMs(run, at);
    // The judges (D310): who judges this run, and each round as it went.
    const panel = readJudges(parse(run.judges_json, null) ?? { on: false, list: [] });
    const judgeRows = db.all("SELECT * FROM run_judges WHERE run_id = ? ORDER BY round, position", run.id);
    const judgeEvents = db.all("SELECT type, at, summary, data_json FROM events WHERE run_id = ? AND type IN ('run.judged','run.not_judged','run.findings_answered') ORDER BY id", run.id);
    return {
      id: run.id,
      messageId: run.message_id,
      status: run.status,
      startedAt: run.started_at,
      endedAt: run.ended_at,
      open,
      paused: run.paused_at !== null,
      endReason: run.end_reason,
      ending: run.end_reason ? (ENDING_WORDS[run.end_reason] ?? run.end_reason) : null,
      // At a limit, or where the lead's own turn failed (D362): Go on is offered.
      atLimit: stoppedShort(run),
      goal: run.goal,
      doneWhen: run.done_when,
      lead: { name: lead?.role_label ?? "The lead", seatId: run.lead_participant_id, ...look(lead) },
      limits: { minutes: limits.minutes, answers: limits.answers + run.extra_answers, rounds: limits.rounds, open: limits.open === true, length: limits.length },
      // A run until it is done (D297): work time since a milestone was last
      // finished, and when it stops to ask.
      progress: limits.open ? { minutes: Math.max(0, Math.floor((usedMs - (run.progress_ms ?? 0)) / 60_000)), limit: PROGRESS_MS / 60_000 } : null,
      weeks: open && long ? weeksOf(db, records, run, tasks, keep, now()) : [],
      used: { answers: run.answers_used, rounds: run.rounds_used, minutes: Math.max(0, Math.floor(usedMs / 60_000)) },
      // While the run's clock goes: when it would have started, had it never
      // stopped, so the page moves its time on by itself (D321). A long step
      // sends no news, and the time once stood still at 5 minutes of 23.
      clockFrom: open && run.going_since ? new Date(at - usedMs).toISOString() : null,
      progressMs: run.progress_ms ?? 0,
      long,
      // The run waits for an AI's reset, the clock stopped (D279).
      waits: waits?.until ? { kind: waits.kind, until: waits.until } : waits?.kind === "folder" ? { kind: "folder", until: null, why: String(waits.why ?? "") } : null,
      milestones: milestones.map((milestone, index) => {
        const mine = tasks.filter((task) => task.milestone === index + 1);
        return { n: index + 1, name: String(milestone.name ?? ""), doneAt: milestone.doneAt ?? null, steps: mine.length, done: mine.filter((task) => task.status === "completed").length };
      }),
      lastNoteAt: runNotes.at(-1)?.created_at ?? null,
      // Stopped when the app closed (D280): where it stopped and what comes next.
      closed: closed
        ? (() => {
            const cut = tasks.filter((task) => task.status === "unknown" && parse(task.context_json, {})?.cutOff === true);
            const next = milestones.findIndex((milestone) => !milestone.doneAt);
            const planned = tasks.find((task) => task.status === "interrupted" || task.status === "planned");
            const lastCheck = checks.at(-1) ?? null;
            return {
              at: run.ended_at,
              done: tasks.filter((task) => task.status === "completed").length,
              total: tasks.length,
              milestonesDone: milestones.filter((milestone) => milestone.doneAt).map((_, index) => index + 1),
              check: lastCheck?.state ?? null,
              cut: cut.map((task) => ({ n: task.position, to: task.to_label })),
              next: [cut.length ? `the lead looks at step${cut.length === 1 ? "" : "s"} ${cut.map((task) => task.position).join(", ")}` : null, planned ? `step ${planned.position} (${planned.to_label})${planned.milestone && milestones[planned.milestone - 1] ? `, milestone ${planned.milestone}: ${milestones[planned.milestone - 1].name}` : ""}` : next >= 0 ? `milestone ${next + 1}: ${milestones[next].name}` : !run.goal ? "the lead plans the goal" : "the lead checks the work"].filter(Boolean),
            };
          })()
        : null,
      // What "Go on" gives (D297): the run's own length again.
      more: limits.open ? 0 : answersFor(limits.length),
      hasFolder: run.folder !== null,
      // What it did to the files of its project's or its chat's folder (D349).
      files: filesOf(run.id),
      judges: {
        on: panel.on && panel.list.length > 0,
        list: panel.list.map((judge) => ({ adapter: judge.adapter, model: judge.model, effort: judge.effort })),
        // The plan card's Change is pressed until the judging starts.
        changeable: open && (run.judge_rounds ?? 0) === 0 && Boolean(copy),
        inProject: Boolean(copy),
        rounds: run.judge_rounds ?? 0,
        each: judgeRows.map((row) => {
          const seat = row.participant_id ? records.byId("participants", row.participant_id) : null;
          const used = row.state === "judging" ? workOf(row.id) : null;
          return {
            id: row.id,
            round: row.round,
            n: row.position,
            name: row.label,
            adapter: row.adapter,
            ...look(seat),
            model: row.model,
            effort: row.effort,
            state: row.state,
            why: row.why,
            findings: parse(row.findings_json, []).map((finding) => ({ where: finding.where, seen: finding.seen, breaks: finding.breaks, kind: finding.kind, answer: finding.answer ?? null })),
            dropped: row.dropped,
            requestId: row.request_id,
            since: row.state === "judging" ? row.created_at : null,
            doing: used ? { last: used.lines?.at(-1)?.label ?? null, count: (used.lines?.length ?? 0) + (used.more ?? 0) } : null,
            endedAt: row.ended_at,
          };
        }),
        lines: judgeEvents.map((row) => ({ kind: row.type === "run.judged" ? "judged" : row.type === "run.not_judged" ? "not" : "answered", at: row.at, text: row.summary, approved: parse(row.data_json, {}).approved === true })),
      },
      reportMessageId: run.report_message_id,
      // In a linked project (H5): the copy the run works in, what it changed,
      // each check, and where bringing it in stands.
      copy: copy
        ? {
            state: copy.state,
            latest,
            continued: copy.run_id !== run.id,
            conflicts: parse(copy.conflicts_json, []),
            branch: copy.source_branch,
            base: copy.base_commit ? copy.base_commit.slice(0, 7) : null,
            failure: copy.failure,
            files: parse(copy.files_json, null),
            message: copy.message,
            // What the commit says unless the person writes something else.
            proposed: commitLine(run.goal),
            broughtBy: copy.brought_by ?? (copy.brought_commit ? "person" : null),
            // Why the lead did not bring it in, where it would have (H7).
            waits: parse(copy.waits_json, null),
            brought: copy.brought_commit ? copy.brought_commit.slice(0, 7) : null,
            broughtAt: copy.brought_at,
            // Sent to a remote on the person's press, and read back (D313).
            pushed: Boolean(copy.brought_commit && db.get("SELECT id FROM pushes WHERE project_id = ? AND state = 'pushed' AND commits_json LIKE ? LIMIT 1", copy.project_id, `%"${copy.brought_commit}"%`)),
            undone: copy.undone_commit ? copy.undone_commit.slice(0, 7) : null,
            lastRefusal: notBrought && (!copy.brought_at || notBrought.at > copy.brought_at) ? (parse(notBrought.data_json, {}).code ?? null) : null,
            // In Conclavier's own project (D301): where its upgrade stands.
            upgrade: upgradeOf(copy),
          }
        : null,
      suggestions: suggestionRows.map(suggestionOf),
      suggestion: suggestionRows.length ? suggestionOf(suggestionRows.at(-1)) : null,
      toolSuggestion: toolRow ? { id: toolRow.id, name: toolRow.name, does: toolRow.does, why: toolRow.why, by: toolRow.by_label, state: toolRow.state, madeIn: toolRow.made_in } : null,
      inTools: Boolean(copy && toolsProject && copy.project_id === toolsProject),
      checks: checks.map((check) => ({ id: check.id, taskId: check.task_id, command: check.command, state: check.state, exitCode: check.exit_code, summary: check.summary, startedAt: check.started_at, endedAt: check.ended_at })),
      steps: tasks.map((task) => {
        const seat = task.to_participant_id ? records.byId("participants", task.to_participant_id) : null;
        const limit = parse(task.limit_json, null);
        const state = task.status === "completed" ? "done" : task.status === "running" ? (openAskTasks.has(task.id) ? "waiting" : "working") : task.status === "planned" ? (task.wait_until || workOf(task.id)?.place === true ? "waits" : "next") : task.status === "failed" ? "failed" : task.status === "unknown" && parse(task.context_json, {})?.cutOff === true ? "cut" : "stopped";
        return {
          id: task.id,
          n: task.position,
          to: task.to_label,
          ...look(seat),
          // The model and effort the lead chose for it (D294), else the seat's.
          ...(task.model ? { model: task.model } : {}),
          effort: task.effort ?? null,
          chosen: Boolean(task.model || task.effort),
          task: task.brief,
          tools: parse(task.tools_json, []),
          skills: parse(task.skills_json, []).map((ref) => ({ name: String(ref.name ?? ""), version: Number(ref.version) || null })),
          state,
          note: task.check_note,
          again: task.attempts > 0,
          requestId: task.request_id,
          since: task.status === "running" ? task.dispatched_at : null,
          resultMessageId: task.result_message_id,
          used: (task.status === "running" ? workOf(task.id) : null) ?? parse(task.used_json, {}),
          files: parse(task.files_json, []),
          milestone: task.milestone ?? null,
          // Its AI reached its plan limit in it (D279): when it is back, whether the step waits, and who has the rest.
          limit: limit && task.status !== "completed" ? { who: limit.who ?? task.to_label, back: limit.back ?? null, waits: limit.waits === true, cap: limit.cap === true, handedTo: limit.handedTo ?? null, kept: Boolean(task.commit_id), share: limit.kept === true ? Math.round(Number(limit.share ?? 0) * 100) : null } : null,
        };
      }),
      asks: asks.map((ask) => {
        const subject = parse(ask.subject_json, {});
        const seat = ask.participant_id ? records.byId("participants", ask.participant_id) : null;
        const step = ask.task_id ? tasks.find((task) => task.id === ask.task_id) : null;
        return {
          id: ask.id,
          who: ask.who,
          ...look(seat),
          kind: ask.kind,
          action: subject.action,
          command: subject.command ?? "",
          detail: subject.detail ?? "",
          paths: Array.isArray(subject.paths) ? subject.paths.slice(0, 20) : [],
          label: subject.label ?? "",
          state: ask.state,
          by: ask.decided_by,
          reason: ask.reason,
          taskId: ask.task_id,
          createdAt: ask.created_at,
          // A long run's question waits for the person; only its step waits (D280).
          waits: long,
          stepN: step?.position ?? null,
          // The lead at its limit (D279): who may lead, and the reset.
          // Opening the run's copy in the person's Unity (D285): the game, the Editor, the C# changed so far.
          ...(ask.kind === "unity" ? { game: subject.game ?? "the game", editor: subject.editor ?? null, scripts: Number.isInteger(subject.scripts) ? subject.scripts : null, startedAt: subject.startedAt ?? null } : {}),
          // Every AI down to the share the person keeps (D297): the AIs, and the first week to start again.
          ...(ask.kind === "kept" ? { back: subject.back ?? null, share: subject.share ?? null, options: (subject.options ?? []).map((option) => ({ seatId: option.seatId, name: option.name, left: option.left ?? null, back: option.back ?? null })), done: subject.done ?? 0, total: subject.total ?? 0 } : {}),
          // The judges still find something after the last round (D310).
          ...(ask.kind === "judges" ? { round: subject.round ?? 0, done: subject.done ?? 0, total: subject.total ?? 0, check: subject.check ?? null, approved: subject.approved ?? [], findings: (subject.findings ?? []).slice(0, 12), answered: subject.answered ?? [], answer: ask.answer ?? null } : {}),
          ...(ask.kind === "lead" ? { back: subject.back ?? null, window: subject.window ?? null, cap: subject.cap === true, options: (subject.options ?? []).map((option) => ({ seatId: option.seatId, name: option.name, left: option.left ?? null })), done: subject.done ?? 0, total: subject.total ?? 0, check: subject.check ?? null, answer: ask.answer ?? null } : {}),
        };
      }),
      notes: events.map((row) => {
        const data = parse(row.data_json, {});
        if (row.type === "run.tool_refused") return { kind: "refused", at: row.at, taskId: data.taskId ?? null, who: data.who ?? "", label: data.label ?? "", why: data.why ?? "" };
        if (row.type === "run.lead_changed") return { kind: "lead", at: row.at, text: row.summary, to: data.to ?? "", from: data.from ?? null, fromSeatId: data.fromSeatId ?? null, why: data.why ?? null, afterTaskId: afterOf(row.at) };
        if (row.type === "run.app_stopped") return { kind: "app", at: row.at, text: row.summary, by: data.by ?? "end", start: data.start ?? "", unity: data.unity === true };
        if (row.type === "run.handed_on") return { kind: "handed", at: row.at, from: data.from ?? null, to: data.to ?? null, who: data.who ?? "" };
        return { kind: "checked", at: row.at, text: row.summary };
      }),
      // The lead's notes to the person (D279), each after the step that ended before it.
      leadNotes: runNotes.map((note) => ({ id: note.id, kind: note.kind, milestone: note.milestone, by: note.by_label, body: note.body, at: note.created_at, afterTaskId: afterOf(note.created_at) })),
    };
  });
}
