// What the workspace can do, one function per action.
//
// Every action that changes something does it in one transaction, together
// with the line it leaves in the activity ledger: all of it is kept, or none
// of it is. What the page sends is checked here again before it is used.
//
// What this file cannot do, on purpose:
//
//   - It makes no request to any provider and signs in nowhere. A message is
//     saved on this computer and marked as not sent.
//   - It cannot make a connection look live. The columns that say a
//     connection was reached are written by an adapter, and there is none.
//   - It cannot record a provider's usage. Only an adapter can speak for a
//     provider.
//   - It never invents a path. Files come in as paths the person chose in the
//     system's file dialog, which the shell passes to addFiles().
//
// No Electron in this file: the tests call it with plain Node.

import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { ADAPTERS, EFFORT_PREFERENCES, ROUTES, ROUTE_LABEL, adapterKind, adapterServes, connectionStatus, describeAssignment, modelChoices } from "./domain/capabilities.mjs";
import { codingRuntimeStatus } from "./domain/coding.mjs";
import { createCodingBook } from "./codex/book.mjs";
import { SAMPLE, SAMPLE_SOURCE } from "./domain/fixtures.mjs";
import { detectMedia, formatBytes, previewOf } from "./domain/media.mjs";
import { BRAINSTORM, BRAINSTORM_LABEL, MODES, MODE_LABEL, ROLE_LABEL, checkRoster, composerTarget, kindLabel, kindOfChat, rolesOf } from "./domain/modes.mjs";
import { createTalkBook } from "./talk/book.mjs";
import { SEED_CONNECTIONS, SEED_PRESETS } from "./domain/presets.mjs";
import { resolveLimits } from "./domain/requests.mjs";
import { checkObservation, overviewEntry, summarizeUsage } from "./domain/usage.mjs";
import { InputError, LIMITS, block, flag, line, list, oneOf } from "./domain/validate.mjs";
import { inspectFile, probeFile, readTextPreview } from "./files.mjs";
import { createAuthManager } from "./auth/manager.mjs";
import { createRequestBook } from "./requests/book.mjs";
import { createManager } from "./manage/manager.mjs";
import { createServiceBook } from "./services/book.mjs";
import { createKeyVault } from "./services/vault.mjs";
import { createAiKeys, dollars, onKey } from "./payment/keys.mjs";
import { createProgramBook } from "./programs/book.mjs";
import { createOwnSetupBook } from "./setup/own.mjs";
import { createMemoryBook } from "./memory/book.mjs";
import { findFolded, foldText } from "./domain/memory.mjs";
import { createSkillLibrary } from "./skills/library.mjs";
import { createNoteTaker } from "./memory/taker.mjs";
import { createMemoryImports } from "./memory/imports.mjs";
import { createExportImport } from "./imports/exports/importer.mjs";
import { backAt, tightest } from "./domain/limits.mjs";
import { isId, newId } from "./store/ids.mjs";
import { createRecords, parse } from "./store/records.mjs";
import { TOOL_ADAPTERS, changePolicy, readPolicy } from "./runs/policy.mjs";
import { readRules } from "./projects/rules.mjs";
import { BRIEF_ASK, briefIn, hereText, leadGoalText } from "./domain/brief.mjs";
import { MAX_ROUNDS } from "./domain/brainstorm.mjs";
import { runsView } from "./runs/view.mjs";
import { createClaudeCodeImport } from "./imports/claudecode/importer.mjs";
import { createQueue } from "./requests/queue.mjs";
import { LANGUAGES as VOICE_LANGUAGES, MODELS as VOICE_MODELS } from "./voice/catalog.mjs";
import { programNeeded } from "./domain/programs.mjs";

const TABS = ["conversation", "plan", "brief", "memory", "activity", "files"];
const THEMES = ["dark", "light", "system"];
const TEXT_SIZES = ["small", "normal", "large"];
const SEND_WITH = ["enter", "ctrl_enter"];
const ANSWERS_AS = ["side", "stack", "one"];
const PAGE = { messages: 200, events: 100 };
const FILES_PER_ACTION = 50;
// The colour and the two letters of each AI of this build, by the name its adapter describes.
const AI_LOOK = { claude: { tone: "claude", avatar: "Cl" }, chatgpt: { tone: "chatgpt", avatar: "GP" }, gemini: { tone: "gemini", avatar: "Ge" } };
const MINIMAL_ROSTER = {
  direct: [{ role: "assistant", roleLabel: ROLE_LABEL.assistant }],
  group: [{ role: "member", roleLabel: ROLE_LABEL.member }],
  orchestra: [{ role: "lead", roleLabel: ROLE_LABEL.lead }],
};
const ASSET_STATUS_LABEL = {
  available: null,
  missing: "Missing: the file is no longer where it was",
  changed: "Changed since it was linked",
  unreadable: "The file cannot be read",
  never_provided: "The file was never provided",
};

const sameText = (a, b) => String(a ?? "").trim().toLowerCase() === String(b ?? "").trim().toLowerCase();
const capital = (text) => (text ? text[0].toUpperCase() + text.slice(1) : text);
const short = (text, max = 80) => (text.length > max ? `${text.slice(0, max - 1)}\u{2026}` : text);

// `signIn` is what signing in needs from outside: a way to open the system
// browser, and, for the tests, a vault, a listener, timers and limits of
// their own. Without a way to open a browser nothing can be signed in.
// Where a message brought in from an export came from (D307).
const EXPORT_TAG = Object.freeze({ claude_ai: "FROM CLAUDE.AI", chatgpt: "FROM CHATGPT", gemini: "FROM THE GEMINI APP", codex: "FROM CODEX" });

export function createWorkspaceService({ db, now = () => new Date(), fixturesDir, adapters = ADAPTERS, appInfo = {}, signInLines = {}, codexVersion = null, requestLimits = {}, signIn = {}, skillsHome = null, accountsHome = null, usualAccountDirs = [], services: serviceParts = null, ownHome = null, memorySources = null }) {
  const records = createRecords(db, { now });
  const knownAdapters = adapters.map((adapter) => adapter.id);
  // The adapters of this build that make their answers up. Said by the build,
  // never by a record.
  const simulatedAdapters = adapters.filter((adapter) => adapter.simulated === true).map((adapter) => adapter.id);
  const limits = resolveLimits(requestLimits);
  // The API keys of AIs a person does not run on a plan (H8, D345), in the
  // same vault as the services' keys, each under its connection's own id.
  const keys = serviceParts ? createAiKeys({ db, records, vault: createKeyVault({ dir: serviceParts.dir, protect: serviceParts.protect ?? null }), envKey: serviceParts.envKey, trial: serviceParts.trial === true }) : null;
  // Requests to an adapter, and what an adapter reported about a connection.
  // Assigned below, once recordUsage exists.
  let requests = null;
  // Signing in and out, for connections whose adapter signs in. Assigned
  // below, with the requests. Where a connection's sign-in stands is asked
  // of it each time a connection is described: the record alone never says.
  let auth = null;
  const authOf = (connection) => auth?.stateFor(connection) ?? null;
  // What a project remembers (H3). Made before the requests, which give an
  // AI the notes that matter for each message.
  const memory = createMemoryBook({ db, records });
  // A brainstorm's discussions and what was decided in them (H8, D358).
  const talks = createTalkBook({ db, records, memory });
  // Messages sent while an answer is still coming (H6): they wait, and go when it is complete.
  const queue = createQueue({ db, records });
  // The person's skills (H6): given with a message or a step, picked by the lead.
  const skills = createSkillLibrary({ db, records, skillsHome });

  const need = (table, id, prefix, what) => {
    const row = isId(id, prefix) ? records.byId(table, id) : null;
    if (!row) throw new InputError(`That ${what} does not exist.`);
    return row;
  };
  const needProject = (id) => need("projects", id, "prj", "project");
  const needConversation = (id) => need("conversations", id, "cnv", "conversation");
  const needAsset = (id) => need("assets", id, "ast", "file");

  // ---- starting a workspace ----------------------------------------------------
  // Once, when the file is new: the starting presets, three unconnected
  // connections, and nothing else. No project and no conversation is made up.
  function bootstrap() {
    if (records.setting("workspace_seeded") === true) return false;
    records.tx(() => {
      const at = records.iso();
      for (const preset of SEED_PRESETS) {
        records.insert("presets", { id: newId("pre"), name: preset.name, mode: preset.mode, definition_json: JSON.stringify({ participants: preset.participants }), seeded: 1, created_at: at, updated_at: at });
      }
      SEED_CONNECTIONS.forEach((connection, position) => {
        records.insert("connections", { id: newId("con"), label: connection.label, provider: connection.provider, route: connection.route, origin: "local", position, created_at: at, updated_at: at });
      });
      records.setSetting("tab", "conversation");
      records.setSetting("reduce_motion", false);
      records.setSetting("workspace_seeded", true);
      records.event({ actor: "app", type: "workspace.created", summary: "This workspace was created on this computer." });
    });
    return true;
  }

  // ---- rosters -------------------------------------------------------------------
  function seatRows(conversationId, mode, definition, origin, at) {
    const connections = records.connections();
    const projectId = db.get("SELECT project_id FROM conversations WHERE id = ?", conversationId)?.project_id ?? null;
    return definition.map((entry, position) => {
      const found = connections.find((candidate) => sameText(candidate.provider, entry.provider) && !candidate.account_dir) ?? connections.find((candidate) => sameText(candidate.provider, entry.provider)) ?? null;
      // An AI with several accounts is seated on the project's own (D210).
      const connection = found && accountAdapters().some((adapter) => adapter.id === found.adapter) ? requests.accountOf(projectId, found.adapter) : found;
      return records.insert("participants", {
        id: newId("par"),
        conversation_id: conversationId,
        mode,
        role: entry.role,
        role_label: entry.roleLabel || ROLE_LABEL[entry.role],
        duty: entry.duty ?? "",
        connection_id: connection?.id ?? null,
        provider: entry.provider ?? "",
        model: entry.model ?? "",
        model_source: "preset",
        effort: entry.effort ?? null,
        position,
        origin,
        created_at: at,
        updated_at: at,
      });
    });
  }
  function presetDefinition(preset) {
    const participants = parse(preset.definition_json, {})?.participants;
    if (!Array.isArray(participants) || !checkRoster(preset.mode, participants).ok) return null;
    return participants;
  }
  function startingRoster(mode) {
    const chosen = records.presets().find((preset) => preset.mode === mode);
    return (chosen && presetDefinition(chosen)) || MINIMAL_ROSTER[mode];
  }

  // ---- what the page is given to show --------------------------------------------
  function participantView(row, connections, models) {
    const seat = describeAssignment(row, connections, models, knownAdapters, simulatedAdapters, authOf);
    return {
      id: row.id,
      mode: row.mode,
      role: row.role,
      roleLabel: row.role_label,
      duty: row.duty,
      connectionId: seat.connection?.id ?? null,
      connectionLabel: seat.connection?.label ?? null,
      connectionState: seat.connection?.status.label ?? "No connection",
      // A seat that is shown is a seat that is configured. Whether anything
      // stands behind it is said separately, and only an adapter can make it so.
      connected: seat.connection?.status.live === true,
      simulated: seat.connection?.status.simulated === true,
      provider: row.provider,
      model: row.model,
      // As it is said: "Opus 5.6" for "opus", where its program says so (D361).
      modelName: seat.model.label,
      modelVerified: seat.model.verified,
      modelNote: seat.model.note,
      effort: row.effort,
      effortState: seat.effort.state,
      effortNote: seat.effort.note,
      canRun: seat.canRun,
      why: seat.why,
      avatar: aiOf(row)?.avatar ?? (row.role === "specialist" ? "\u{25c7}" : (row.model || row.role_label || "?").trim()[0].toUpperCase()),
      tone: row.role === "lead" ? "lead" : row.role === "orchestrator" ? "orch" : null,
      ai: aiOf(row)?.tone ?? null,
      // The AI's own name (Claude, ChatGPT, Gemini), which the person knows it by.
      aiName: aiName(row),
      sample: row.origin === "fixture",
    };
  }
  // Which of the AIs of this build a seat talks with, for its colour and its
  // two letters. Null for any other seat.
  function aiName(row) {
    const connection = row?.connection_id ? records.byId("connections", row.connection_id) : null;
    return connection?.adapter ? (chatAdapters.find((candidate) => candidate.id === connection.adapter)?.describes.label ?? null) : null;
  }
  // The assistant's seat is labelled "Assistant"; the person knows it by its AI's name.
  // The same for an answer being written and a finished one.
  function shownName(seat, label) {
    return seat?.role === "assistant" && label === "Assistant" ? (aiName(seat) ?? label) : label;
  }
  function aiOf(row) {
    const connection = row?.connection_id ? records.byId("connections", row.connection_id) : null;
    const adapter = connection?.adapter ? chatAdapters.find((candidate) => candidate.id === connection.adapter) : null;
    return adapter ? (AI_LOOK[adapter.describes.label.toLowerCase()] ?? null) : null;
  }

  function assetView(row) {
    const shown = row.status === "available" || row.status === "changed" ? previewOf(row.media_kind, row.mime) : null;
    return {
      id: row.id,
      name: row.display_name,
      description: row.description,
      kind: row.kind,
      mediaKind: row.media_kind,
      mime: row.mime,
      preview: shown,
      url: shown && shown !== "text" ? `asset/${row.id}?v=${(row.sha256 ?? "").slice(0, 12)}` : null,
      size: row.size_bytes,
      sizeLabel: formatBytes(row.size_bytes),
      sha256: row.sha256,
      status: row.status,
      statusLabel: ASSET_STATUS_LABEL[row.status],
      path: row.path,
      checkedAt: row.status_checked_at,
      missingSince: row.missing_since,
      sourceModel: row.source_model,
      // Made by an AI or a service, kept in this app's own folder (H6).
      made: row.origin === "provider" && row.kind === "artifact" && row.storage === "managed",
      addedAt: row.created_at,
      sample: row.origin === "fixture",
    };
  }

  function taskCard(task) {
    const context = parse(task.context_json, null);
    const to = task.to_participant_id ? records.byId("participants", task.to_participant_id) : null;
    return {
      id: task.id,
      title: task.title,
      subtitle: context?.toDetail ?? task.to_label,
      avatar: (task.to_label || "?")[0].toUpperCase(),
      tone: to?.role === "lead" ? "lead" : to?.role === "orchestrator" ? "orch" : null,
      pill: task.origin === "fixture" ? "Sample handoff" : capital(task.status.replaceAll("_", " ")),
      brief: task.brief,
      items: records.childTasks(task.id).map((child) => ({ id: child.id, label: child.to_label, text: child.title })),
      hasContext: context !== null,
      sample: task.origin === "fixture",
    };
  }

  function messageView(row, context = {}) {
    const participant = row.participant_id ? records.byId("participants", row.participant_id) : null;
    const meta = parse(row.meta_json, {}) ?? {};
    // The requests made for the person's message, or the request a reply answers.
    const asked = row.origin === "fixture" ? null : requests.forMessage(row, context);
    // A message brought in from Claude Code (H6): its banner says where it came from.
    const cc = row.origin === "import" && typeof meta.cc === "string" ? meta.cc : null;
    const tag = asked
      ? asked.tag
      : cc
        ? null
        : row.origin === "fixture"
        ? "SAMPLE"
        : row.delivery === "local_only"
          ? "SAVED HERE \u{b7} NOT SENT"
          : row.delivery === "imported"
            ? (EXPORT_TAG[meta.ex] ?? "IMPORTED")
            : row.delivery === "failed"
              ? "NOT DELIVERED"
              : null;
    return {
      id: row.id,
      seq: row.seq,
      authorKind: row.author_kind,
      // A direct chat's reply is signed with its AI's name, where the seat is on one of this build's AIs.
      authorLabel: shownName(participant, row.author_kind === "participant" ? row.author_label : null) ?? row.author_label,
      modelLabel: row.model_label,
      avatar: row.author_kind === "person" ? "Y" : cc === "reply" ? AI_LOOK.claude.avatar : (aiOf(participant)?.avatar ?? ((row.model_label || row.author_label || "?").trim()[0] ?? "?").toUpperCase()),
      tone: participant?.role === "lead" ? "lead" : participant?.role === "orchestrator" ? "orch" : null,
      ai: row.author_kind === "participant" ? (cc === "reply" ? AI_LOOK.claude.tone : (aiOf(participant)?.tone ?? null)) : null,
      // What Claude did in a reply brought in from Claude Code, in order (H6).
      imported: cc ? { kind: cc, note: typeof meta.note === "string" ? meta.note : null, queued: meta.queued === true, hidden: Number(meta.hidden) || 0, parts: cc === "reply" && claudeCode ? claudeCode.partsOf(row.id, null, assetById) : null } : null,
      toNames: Array.isArray(meta.toNames) ? meta.toNames.map(String).slice(0, 12) : null,
      // The skills the person chose for this message (H6), by name and version.
      skills: Array.isArray(meta.skills) ? meta.skills.slice(0, 2).map((ref) => ({ name: String(ref?.name ?? ""), version: Number(ref?.version) || null })) : [],
      tag,
      body: row.body,
      labels: Array.isArray(meta.labels) ? meta.labels.map(String) : [],
      assets: records.assetsOfMessage(row.id).map(assetView),
      tasks: records.tasksOfMessage(row.id).map(taskCard),
      requests: asked?.requests ?? [],
      reply: asked?.reply ?? null,
      // What the AI did with its tools in a chat (H6, What the AIs may use).
      used: row.author_kind === "participant" ? (context.used?.(row.id) ?? null) : null,
      // A brief for the lead an AI drafted on the person's press (H7, D290).
      brief: row.author_kind === "participant" && row.origin === "provider" && (meta.brief === "make" || meta.brief === "update") && meta.complete === true ? draftView(row, meta.brief) : null,
      simulated: asked?.reply?.simulated === true,
      // Who sat a round out because their plan's limit was reached (H3).
      // A message of a lead's run (H4): the goal, a step's result, the report.
      run: typeof meta.runId === "string" ? { runId: meta.runId, taskId: typeof meta.taskId === "string" ? meta.taskId : null, purpose: typeof meta.purpose === "string" ? meta.purpose : null } : null,
      // What the person wrote to the lead while its team worked, and the lead's answer (D353).
      during: meta.during === true ? { read: typeof meta.read === "string" ? meta.read : null, open: Boolean(db.get("SELECT 1 AS y FROM requests WHERE message_id = ? AND ended_at IS NULL", row.id)), over: !db.get("SELECT 1 AS y FROM runs WHERE id = ? AND ended_at IS NULL AND status IN ('planned','running','waiting_for_user')", meta.runId) } : null,
      leadSaid: meta.purpose === "lead_said" ? { changed: Array.isArray(meta.changed) ? meta.changed.map(String).slice(0, 60) : [], unread: meta.unread === true } : null,
      // A brainstorm (H8, D358): the discussion of this message, or this
      // answer's round and whose words it answers.
      talk: row.author_kind === "person" && row.origin === "local" ? talks.viewOf(row.id) : null,
      turn: row.author_kind === "participant" && row.origin !== "fixture" && row.origin !== "import" ? talks.turnOf(row.id) : null,
      // The lead's answer to the person (D358): the lines of the brief it
      // changed, and a question it says is worth talking through.
      briefChange: meta.purpose === "lead_said" && meta.briefChange ? { ...meta.briefChange, undone: meta.briefChange.id ? Boolean(db.get("SELECT 1 AS y FROM briefs WHERE id = ? AND undone_at IS NOT NULL", meta.briefChange.id)) : false } : null,
      worth: meta.purpose === "lead_said" && meta.worth ? meta.worth : null,
      from: typeof meta.from === "string" ? meta.from.slice(0, 60) : null,
      satOut: Array.isArray(meta.satOut) ? meta.satOut.slice(0, 12).map((entry) => ({ name: String(entry?.name ?? ""), why: String(entry?.why ?? "") })) : [],
      // A reply written in place of the chat's own AI, which was at its limit.
      standInFor: participant?.duty === "stand_in" ? standInName(row) : null,
      // What the note-taker kept from this round, on the person's message.
      noted: row.author_kind === "person" && row.origin !== "fixture" ? (context.noted?.(row.id) ?? []) : [],
      // The changes an AI asked the app for in this answer (H6), with Undo and asks.
      changes: row.author_kind !== "person" && (row.origin === "local" || row.origin === "provider") ? manage.ofMessage(row.id) : null,
      // What the answer did to the files in the folder (D349), with Undo; on
      // the person's message, that of an AI that ended without an answer.
      files: folders && row.author_kind === "participant" && row.origin === "provider" && typeof meta.runId !== "string" ? filesOfReply(row.id) : null,
      filesLeft: folders && row.author_kind === "person" && row.origin !== "fixture" ? filesLeft(row.id) : [],
      createdAt: row.created_at,
      sample: row.origin === "fixture",
    };
  }

  const filesOfReply = (messageId) => {
    const request = db.get("SELECT id FROM requests WHERE reply_message_id = ?", messageId);
    const files = request ? folders.changesOf(request.id) : null;
    return files ? { requestId: request.id, ...files } : null;
  };

  function eventView(row) {
    const data = parse(row.data_json, {}) ?? {};
    const handoff = row.type === "task.dispatched" || row.type === "run.results_returned";
    // Whose line it is, for its mark: the AI it names first, the person, or the AI whose adapter it is about.
    const named = AI_LOOK[/^[A-Za-z]+/.exec(row.summary ?? "")?.[0].toLowerCase()] ?? null;
    const adapter = chatAdapters.find((one) => one.id === row.actor || one.id === data.adapter);
    const by = named ?? (row.actor === "person" ? null : AI_LOOK[adapter?.describes.label.toLowerCase()]) ?? null;
    return {
      id: row.id,
      at: row.at,
      type: row.type,
      ai: by?.tone ?? null,
      person: !by && row.actor === "person",
      summary: row.summary,
      avatar: handoff ? "\u{2197}" : row.actor === "person" ? "Y" : data.fromLabel ? String(data.fromLabel)[0].toUpperCase() : "\u{b7}",
      tone: !handoff && data.fromRole === "lead" ? "lead" : !handoff && data.fromRole === "orchestrator" ? "orch" : null,
      simulated: data.simulated === true,
      sample: row.origin === "fixture",
    };
  }

  function runView(conversationId) {
    const run = records.latestRun(conversationId);
    if (!run) return null;
    const steps = records
      .runEvents(run.id)
      .filter((row) => row.type === "task.dispatched" || row.type === "run.results_returned")
      .map((row) => {
        const data = parse(row.data_json, {}) ?? {};
        return {
          id: row.id,
          title: row.type === "run.results_returned" ? `Results \u{2192} ${data.toLabel}` : `${data.fromLabel} \u{2192} ${data.toLabel}`,
          detail: data.detail ?? "",
          node: data.to ?? null,
          edge: data.edge ?? null,
        };
      });
    return { id: run.id, title: run.title, status: run.status, sample: run.origin === "fixture", steps };
  }

  // One line per thing a chat's AI did for a reply, kept when its request
  // ended. Read once for the chat, not once for each reply (D362).
  function usedIn(conversationId) {
    const byReply = new Map();
    for (const row of db.all("SELECT r.reply_message_id AS reply, e.data_json FROM events e JOIN requests r ON r.id = e.subject_id WHERE e.conversation_id = ? AND e.type = 'request.tools_used' AND r.run_id IS NULL AND r.reply_message_id IS NOT NULL ORDER BY e.id", conversationId)) byReply.set(row.reply, row.data_json);
    return (messageId) => toolsUsed(byReply.get(messageId));
  }
  function toolsUsed(json) {
    const data = json ? parse(json, null) : null;
    if (!data || !Array.isArray(data.lines)) return null;
    return { lines: data.lines.slice(0, 40).map((line) => ({ kind: String(line?.kind ?? "other"), label: String(line?.label ?? "").slice(0, 400) })), more: Number(data.more) || 0, counts: data.counts ?? {} };
  }

  // The name of the AI a stand-in's reply was written in place of.
  function standInName(row) {
    const request = db.get("SELECT input_json FROM requests WHERE reply_message_id = ?", row.id);
    return request ? (parse(request.input_json, {})?.standIn?.for ?? null) : null;
  }

  // What a provider last said is left of a connection's plan (H3, D179, D181).
  // A window nobody reported is not shown as full; with none, it is "not
  // reported yet", and the AI that says it only when it answers is named.
  function limitsView(connection) {
    const adapter = requests.adapterFor(connection);
    if (!adapter || adapter.simulated === true || adapterKind(adapter) !== "conversation") return null;
    const windows = requests.limitsOf(connection.id);
    const now = Date.parse(records.iso());
    const tight = tightest(windows);
    const back = backAt(windows, now);
    const readAt = windows.reduce((latest, window) => (latest === null || window.readAt > latest ? window.readAt : latest), null);
    const paid = onKey(connection) && keys;
    const spent = paid ? keys.spentOf(connection.id, connection.adapter) : null;
    const caps = paid ? keys.capsOf(connection.id) : null;
    const source = adapter.id === "claude-code" ? "Claude Code" : adapter.id === "codex-chat" ? "Codex" : adapter.id === "antigravity" ? "Antigravity" : (adapter.label ?? adapter.id);
    return {
      windows: windows.map((window) => ({ id: window.id, label: window.label, left: window.left, percent: window.left === null ? null : Math.round(window.left * 100), resetsAt: window.resetsAt === null ? null : new Date(window.resetsAt).toISOString(), readAt: window.readAt })),
      tightest: tight ? { id: tight.id, label: tight.label, percent: Math.round(tight.left * 100), resetsAt: tight.resetsAt === null ? null : new Date(tight.resetsAt).toISOString() } : null,
      backAt: back === null ? null : new Date(back).toISOString(),
      readAt,
      source,
      // Whether it can be asked now, or says it only when it answers.
      askable: !paid && typeof adapter.limits === "function",
      // On an API key: what was spent, and the person's caps (D345).
      spend: paid ? { day: dollars(spent.day), month: dollars(spent.month), capDay: dollars(caps.day), capMonth: dollars(caps.month), about: adapter.id !== "claude-code" } : null,
    };
  }

  function usageView(conversationId, liveCount) {
    const summary = summarizeUsage(conversationId ? records.usageOf(conversationId) : []);
    const connected = liveCount > 0;
    const caption = (entry, what) => {
      if (!entry.available) return `${what} \u{b7} ${entry.reason.toLowerCase()}`;
      if (entry.sample) return `Example ${what.toLowerCase()}`;
      return `${what} \u{b7} ${entry.originLabel.toLowerCase()}`;
    };
    const tokens = overviewEntry(summary, "tokens", { connected });
    const context = overviewEntry(summary, "context", { connected });
    const quota = overviewEntry(summary, "quota", { connected });
    const credits = overviewEntry(summary, "credits", { connected });
    const local = overviewEntry(summary, "local_resource", { connected });
    // On an API key, what the answers of this conversation cost together (D345).
    const billed = conversationId ? db.get("SELECT sum(value) AS usd, sum(certainty <> 'reported') AS about FROM usage_observations WHERE conversation_id = ? AND kind = 'credits' AND unit = 'USD' AND origin IN ('provider_reported', 'app_measured')", conversationId) : null;
    const side = (entry, missing) => (entry.available ? `${entry.display}${entry.sample ? " (sample)" : ""}` : missing);
    return {
      sample: summary.hasSample,
      // Only what a provider itself reported. Empty in this version.
      providerAccounting: summary.providerAccounting,
      tokens: { ...tokens, caption: caption(tokens, "Tokens used") },
      context: { ...context, caption: caption(context, "Context used"), percent: context.available && context.unit === "percent" ? Math.max(0, Math.min(100, context.value)) : null },
      lines: [
        { label: "Provider quota", value: side(quota, connected ? "Not reported" : "Not connected") },
        { label: "Reset window", value: quota.available ? "See provider quota" : "Unavailable" },
        { label: "API billing", value: billed?.usd > 0 ? `${billed.about ? "About " : ""}${dollars(billed.usd)} in this chat` : side(credits, "Not enabled") },
        { label: "Local resources", value: side(local, "Not measured") },
      ],
    };
  }

  function standInView(conversation) {
    const waits = requests.waitsFor(conversation.id);
    const chosen = requests.standInFor(conversation.id, limits);
    const seat = records.roster(conversation.id, "direct").find((row) => row.role === "assistant");
    const connection = seat?.connection_id ? records.byId("connections", seat.connection_id) : null;
    const adapter = connection ? requests.adapterFor(connection) : null;
    // Who would stand in, in order: the other AIs of the person's that are
    // set up and ready, in the order their connections are listed (D183).
    const order = [];
    for (const other of records.connections()) {
      if (other.id === connection?.id || other.removed_at || onKey(other) || onKey(connection)) continue;
      const otherAdapter = requests.adapterFor(other);
      if (!otherAdapter || otherAdapter.simulated === true || adapterKind(otherAdapter) !== "conversation" || other.adapter !== otherAdapter.id || !otherAdapter.describes) continue;
      // Never another account of the same AI, and in a project kept apart nobody (D211, D212): as standInFor.
      if ((adapter && otherAdapter.id === adapter.id) || !requests.mayPick(conversation.project_id ?? null, other, otherAdapter)) continue;
      if (connectionStatus(other, knownAdapters, simulatedAdapters, authOf).ready !== true) continue;
      // Held to the limits of the model it would answer with, as standInFor.
      const back = requests.atLimit(other.id, records.listedModels(other.id)[0] ?? null);
      order.push({ name: otherAdapter.describes.label, connectionId: other.id, backAt: back ? new Date(back).toISOString() : null });
    }
    // A project kept apart on its account waits, and says so (D212).
    const apart = Boolean(conversation.project_id) && accountAdapters().some((one) => one.id === adapter?.id) && requests.keptApart(conversation.project_id);
    return { waits, next: chosen ? chosen.name : null, for: adapter?.describes?.label ?? connection?.label ?? null, order, apart, onKey: onKey(connection) };
  }

  // `marks`: what waits for the person, and which AIs are working, by chat (H8, D372).
  const conversationRow = (row, marks = null) => ({ id: row.id, projectId: row.project_id, title: row.title, topic: row.topic, mode: row.mode, kind: kindOfChat(row), brainstorm: kindOfChat(row) === BRAINSTORM, archived: row.archived_at !== null, sample: row.origin === "fixture", fromClaudeCode: importedChats().has(row.id), updatedAt: row.updated_at, waits: marks?.waits.has(row.id) ?? false, working: [...(marks?.working.get(row.id) ?? [])] });

  // What waits for the person across all their chats, newest first, and who
  // is working where (H8, D372): for Home and the list on the left. Read from
  // the records; a question is answered in its chat, where it is shown whole.
  // Only a point of a brainstorm can be decided from Home: its answers are whole there.
  function homeView() {
    const title = (id) => records.byId("conversations", id);
    const waits = [];
    const add = (conversationId, at, one) => {
      const chat = title(conversationId);
      if (!chat || chat.archived_at !== null || chat.origin === "fixture") return;
      waits.push({ conversationId, title: chat.title, project: chat.project_id ? (records.byId("projects", chat.project_id)?.name ?? null) : null, at, ...one });
    };
    const subject = (row) => {
      try {
        return JSON.parse(row.subject_json) ?? {};
      } catch {
        return {};
      }
    };
    const where = (row, what) => (row.kind === "site_press" ? `Press \u{201c}${what.element}\u{201d} on ${what.site}?` : row.kind === "program_call" ? `Use \u{201c}${what.tool}\u{201d} of ${what.program}?` : row.kind === "command" ? `${row.who} wants to run a command in the project\u{2019}s copy` : row.kind === "change" ? `${row.who} wants to change ${what.paths?.length === 1 ? what.paths[0] : `${what.paths?.length ?? 0} files`} in the project\u{2019}s copy` : null);
    for (const row of db.all("SELECT * FROM chat_asks WHERE state = 'open' ORDER BY created_at DESC")) add(row.conversation_id, row.created_at, { kind: "ask", words: where(row, subject(row)) ?? `${row.who} wants to use a file outside the chat\u{2019}s folder`, who: row.who });
    for (const row of db.all("SELECT a.*, r.conversation_id FROM run_asks a JOIN runs r ON r.id = a.run_id WHERE a.state = 'open' ORDER BY a.created_at DESC")) {
      const words = { lead: "The lead reached its limit. Who leads now?", judges: "The judges are not satisfied. What now?", kept: "Every AI is down to the share you keep. Wait, or use it?", unity: "Open the copy in your Unity for this run?" }[row.kind] ?? where(row, subject(row)) ?? `${row.who} wants to use a file outside the run\u{2019}s folder`;
      add(row.conversation_id, row.created_at, { kind: "ask", words, who: row.who });
    }
    // A run that stopped when the app closed waits for Go on, where it is the chat's last.
    for (const row of db.all("SELECT r.* FROM runs r WHERE r.origin = 'local' AND r.status = 'interrupted' AND r.end_reason = 'app_closed' AND r.rowid = (SELECT max(rowid) FROM runs WHERE conversation_id = r.conversation_id) ORDER BY r.ended_at DESC")) add(row.conversation_id, row.ended_at, { kind: "closed", words: "The run stopped when Conclavier closed. Go on?" });
    for (const row of db.all("SELECT conversation_id, min(words) AS words, by_label, count(*) AS n, max(created_at) AS at FROM app_changes WHERE state = 'asking' GROUP BY conversation_id, by_label ORDER BY at DESC")) add(row.conversation_id, row.at, { kind: "change", words: row.n === 1 ? row.words : `${row.n} changes ${row.by_label} asks you about`, who: row.by_label });
    // The points of each brainstorm's last discussion that are still open.
    if (db.version >= 30) for (const talk of db.all("SELECT * FROM talks t WHERE kind = 'discussion' AND state = 'done' AND result_json IS NOT NULL AND rowid = (SELECT max(rowid) FROM talks WHERE conversation_id = t.conversation_id AND kind = 'discussion') AND conversation_id IN (SELECT id FROM conversations WHERE archived_at IS NULL AND origin = 'local')")) {
      const stand = talks.viewOf(talk.message_id)?.stand;
      for (const one of stand?.decide ?? []) if (!one.choice) add(talk.conversation_id, talk.ended_at ?? talk.created_at, { kind: "decide", words: one.question, messageId: talk.message_id, question: one.question, options: one.options.map((option) => ({ text: option.text, by: (option.by ?? []).map((name) => AI_LOOK[String(name).toLowerCase()]?.tone ?? null).filter(Boolean) })) });
    }
    waits.sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0));
    const working = new Map();
    for (const request of requests.open()) {
      const seat = request.participant_id ? records.byId("participants", request.participant_id) : null;
      const tone = aiOf(seat)?.tone ?? null;
      if (!request.conversation_id || !tone) continue;
      if (!working.has(request.conversation_id)) working.set(request.conversation_id, new Set());
      working.get(request.conversation_id).add(tone);
    }
    return { list: waits, waits: new Set(waits.map((one) => one.conversationId)), working };
  }
  // Who a new chat would talk with, for the box on Home: the AI used last, and
  // the two a brainstorm starts with.
  function newChatWith() {
    const of = (projectId) => {
      const usual = usualChat(projectId);
      return { to: usual ? (requests.adapterFor(records.byId("connections", usual.connection_id))?.id ?? null) : null, pair: brainstormers(projectId).map((one) => one.adapter.describes.label) };
    };
    // A project on an account of its own may start with others than the rest.
    const own = db.version < 9 ? [] : db.all("SELECT DISTINCT pa.project_id FROM project_accounts pa JOIN connections c ON c.id = pa.connection_id JOIN projects p ON p.id = pa.project_id WHERE c.account_dir IS NOT NULL AND p.origin = 'local'");
    return { ...of(null), apart: Object.fromEntries(own.map((row) => [row.project_id, of(row.project_id)])) };
  }
  // The person's last chats, for Home: what is in each, in a few words.
  function lastChats(marks) {
    const open = new Map();
    for (const one of marks.list) if (one.kind === "decide") open.set(one.conversationId, (open.get(one.conversationId) ?? 0) + 1);
    return db.all("SELECT * FROM conversations WHERE origin = 'local' AND archived_at IS NULL ORDER BY updated_at DESC, rowid DESC LIMIT 6").map((row) => {
      const points = open.get(row.id) ?? 0;
      const said = db.get("SELECT count(*) AS n FROM messages WHERE conversation_id = ? AND author_kind <> 'person'", row.id).n;
      return { ...conversationRow(row, marks), project: row.project_id ? (records.byId("projects", row.project_id)?.name ?? null) : null, line: points > 0 ? `${points} point${points === 1 ? "" : "s"} to decide` : said === 0 ? "No answer yet" : `${said} answer${said === 1 ? "" : "s"}` };
    });
  }
  // The chats brought in from Claude Code, asked once for each picture of the workspace.
  let importedSet = null;
  let importedAt = -1;
  const importedChats = () => {
    const count = claudeCode ? db.get("SELECT count(*) AS n FROM import_sources WHERE kind = 'session'").n : 0;
    if (importedSet === null || importedAt !== count) {
      importedSet = new Set(claudeCode ? db.all("SELECT DISTINCT conversation_id AS id FROM import_sources WHERE kind = 'session' AND conversation_id IS NOT NULL").map((row) => row.id) : []);
      importedAt = count;
    }
    return importedSet;
  };
  const assetById = (id) => {
    const row = id ? records.byId("assets", id) : null;
    return row ? assetView(row) : null;
  };

  function view() {
    const settings = records.settings();
    const connections = records.connections();
    const models = records.connectionModels();
    const connectionViews = connections.map((connection) => ({
      id: connection.id,
      label: connection.label,
      provider: connection.provider,
      route: connection.route,
      routeLabel: ROUTE_LABEL[connection.route],
      notes: connection.notes,
      // What its adapter runs: conversations, or coding sessions. Null where
      // no adapter of this build serves it.
      kind: kindOf(connection),
      status: kindOf(connection) === "coding_session" ? codingRuntimeStatus(connection, connectionStatus(connection, knownAdapters, simulatedAdapters, authOf)) : connectionStatus(connection, knownAdapters, simulatedAdapters, authOf),
      // The coding session that is open on it, if there is one.
      codingSession: kindOf(connection) === "coding_session" ? (coding.book.openSessionOf(requests.adapterFor(connection).id)?.connection_id === connection.id ? coding.book.openSessionOf(requests.adapterFor(connection).id).id : null) : null,
      // Where its sign-in stands, for a connection whose adapter signs in. Words
      // and times only: no token, no code and no address is in it.
      signIn: signInView(connection),
      // Whether an adapter of this build could check it. Nothing about whether it did.
      checkable: requests.adapterFor(connection) !== null,
      // What its plan said is left, and when (H3).
      limits: limitsView(connection),
      models: modelChoices(connection, models, knownAdapters, simulatedAdapters, authOf).map((choice) => ({
        ...choice,
        id: models.find((model) => model.connection_id === connection.id && model.model === choice.model)?.id ?? null,
      })),
    }));
    const liveCount = connectionViews.filter((connection) => connection.status.live).length;

    const marks = homeView();
    const markedRow = (row) => conversationRow(row, marks);
    const projects = records.projects().map((project) => {
      const all = records.conversationsOf(project.id);
      return {
        id: project.id,
        name: project.name,
        sample: project.origin === "fixture",
        conversations: all.filter((row) => row.archived_at === null).map(markedRow),
        archived: all.filter((row) => row.archived_at !== null).map(markedRow),
        // The person's folder for it, if they linked one (H5): its path is theirs, shown to them.
        folder: folderView(project.id),
        // Which account of an AI with several the project uses (H6).
        accounts: project.origin === "fixture" ? [] : projectAccounts(project.id),
      };
    });
    const loose = records.looseConversations();

    let conversation = isId(settings.selected_conversation_id, "cnv") ? records.byId("conversations", settings.selected_conversation_id) : null;
    let project = null;
    if (conversation) project = conversation.project_id ? records.byId("projects", conversation.project_id) : null;
    else if (isId(settings.selected_project_id, "prj")) project = records.byId("projects", settings.selected_project_id);

    let current = null;
    if (conversation || project) {
      const rosters = {};
      let team = null;
      let messages = [];
      let hasEarlier = false;
      let draft = { body: "", assets: [] };
      const send = sendView(conversation);
      if (conversation) {
        for (const mode of MODES) rosters[mode] = records.roster(conversation.id, mode).map((row) => participantView(row, connections, models));
        // A Team Lead chat of the person's works with the group's AIs, one of
        // them the lead (H4, D189); the seats of O1's sample orchestra stay its own.
        if (conversation.origin === "local") {
          // Only the AIs of this build: a starting seat nothing can reach is no one.
          const ais = rosters.group.filter((seat) => seat.ai);
          const leadId = leadOf(conversation, ais);
          team = ais.map((seat) => ({ ...seat, lead: seat.id === leadId }));
        }
        const rows = records.messages(conversation.id, { limit: PAGE.messages });
        const context = messageContext(conversation, send);
        messages = rows.map((row) => messageView(row, context));
        hasEarlier = rows.length > 0 && records.firstSeq(conversation.id) < rows[0].seq;
        draft = { body: records.draft(conversation.id)?.body ?? "", assets: records.assetsOfDraft(conversation.id).map(assetView) };
      }
      const eventRows = records.events({ conversationId: conversation?.id ?? null, projectId: conversation ? null : project.id, limit: PAGE.events + 1 });
      current = {
        project: project ? { id: project.id, name: project.name, sample: project.origin === "fixture", accounts: project.origin === "fixture" ? [] : projectAccounts(project.id) } : null,
        conversation: conversation
          ? { id: conversation.id, title: conversation.title, topic: conversation.topic, mode: conversation.mode, kind: kindOfChat(conversation), modeLabel: kindLabel(kindOfChat(conversation)), archived: conversation.archived_at !== null, sample: conversation.origin === "fixture", leadId: conversation.lead_participant_id ?? null }
          : null,
        sample: (conversation ?? project).origin === "fixture",
        rosters,
        composer: conversation ? (conversation.mode === "orchestra" && team ? leadComposer(team) : composerTarget(conversation.mode, rosters[conversation.mode])) : null,
        // The AIs a Team Lead chat works with, the lead marked (H4).
        team,
        // Whether a message typed here can be handed to an adapter, and the
        // request of this conversation that has not ended, if there is one.
        send,
        openRequest: conversation && requests.openOf(conversation.id) ? requests.requestView(requests.openOf(conversation.id)) : null,
        // Every request of this conversation that has not ended: in a group chat, one for each AI asked.
        openRequests: conversation ? requests.open().filter((request) => request.conversation_id === conversation.id).map((request) => {
          const seat = request.participant_id ? records.byId("participants", request.participant_id) : null;
          const shown = requests.requestView(request);
          // A judge's request (D310) is shown on the judge's own card only.
          return { ...shown, name: shownName(seat, shown.name), ai: aiOf(seat)?.tone ?? null, avatar: aiOf(seat)?.avatar ?? null, ...(seat?.duty === "judge" ? { judge: true } : {}), ...(request.talk_id ? { talk: { kind: request.talk_kind, round: request.talk_round, to: talks.turnOfRequest(request)?.to ?? [] } } : {}) };
        }) : [],
        // A brainstorm (H8, D358): whether its AIs answer each other, and what was decided.
        brainstorm: conversation && kindOfChat(conversation) === BRAINSTORM ? brainstormView(conversation) : null,
        messages,
        hasEarlier,
        draft,
        queued: conversation ? queue.view(conversation.id) : [],
        library: records.library({ projectId: project?.id ?? null, conversationId: conversation?.id ?? null }).map(assetView),
        // The newest hundred, oldest first, as a timeline reads.
        events: eventRows.slice(0, PAGE.events).reverse().map(eventView),
        hasEarlierEvents: eventRows.length > PAGE.events,
        run: conversation ? runView(conversation.id) : null,
        // The lead's runs of this chat (H4), each drawn after the goal that began it.
        runs: conversation ? runsView({ db, records, conversation, aiOf, filesOf: (runId) => folders?.changesOfRun(runId) ?? null, workOf: (taskId) => runsEngine?.workOf?.(taskId) ?? null, now: () => Date.parse(records.iso()), keep: leadPolicy().keep, upgradeOf: (copy) => upgrade?.cardOf(copy) ?? null, toolsProject: yourTools?.projectId() ?? null }) : [],
        // Where this project's or chat's files are, and the newest of them (D349).
        folder: folders ? folders.blockOf(conversation ?? { id: null, project_id: project.id, origin: project.origin }) : null,
        usage: usageView(conversation?.id ?? null, liveCount),
        // What this project remembers (H3): the newest few for the side
        // panel, and everything for the Memory tab.
        memory: conversation && conversation.origin !== "fixture" ? { ...memory.viewOf(conversation.id), recent: memory.recentOf(conversation) } : null,
        // In a direct chat: whether it waits for its AI at its limit, and who
        // would answer in its place now.
        standIn: conversation && conversation.mode === "direct" && conversation.origin !== "fixture" ? standInView(conversation) : null,
        recapLine: conversation && conversation.origin !== "fixture" ? requests.recapLine(conversation.id) : null,
        // The websites of Services that are tabs of this project (H6).
        // Each says whether the person turned it on for this chat's AIs, and
        // who is using it now (D265).
        sites: services && project?.origin === "local" ? services.tabsOf(project.id).map((site) => ({ id: site.id, name: site.name, host: site.host, aiOn: conversation ? chatSiteOn(conversation.id, site.id) : false, use: conversation ? (chatSiteState.sitesInUse(conversation.id).find((one) => one.serviceId === site.id) ?? null) : null })) : [],
        // What an AI of this chat asked the person (D265).
        asks: conversation && conversation.origin !== "fixture" && chatSiteState.asks ? chatSiteState.asks.ofChat(conversation.id) : [],
        // The running app of this chat's run, where one runs (D285).
        runningApp: conversation && conversation.origin !== "fixture" ? runningAppOf(conversation.id) : null,
        // A brief for the lead (H7, D290): in a chat of the person's own project.
        brief: conversation && conversation.origin === "local" && project?.origin === "local" ? briefView(project) : null,
        // The project's brief as a page of its own, and where its build is (H8, D358).
        plan: conversation && conversation.origin === "local" && project?.origin === "local" ? planView(project) : null,
        // Brought in from Claude Code (H6): where from, and how much.
        imported: conversation && claudeCode && importedChats().has(conversation.id) ? claudeCode.originOf(conversation.id) : null,
      };
    }

    return {
      // codingAgents: runtimes of this build that can run a real coding agent (Codex), not a stand-in.
      // chats: the AIs of this build a direct chat can talk with, by the adapter's id and a name to show.
      app: { name: "Conclavier", version: appInfo.version ?? "0.0.0", schemaVersion: db.version, adapters: knownAdapters.length, simulatedAdapters: simulatedAdapters.length, codingAgents: adapters.filter((adapter) => adapter.kind === "coding_session" && adapter.simulated !== true).length, chats: chatAdapters.map((adapter) => ({ id: adapter.id, label: adapter.describes.label, tools: TOOL_ADAPTERS[adapter.id] ? { web: TOOL_ADAPTERS[adapter.id].web, files: TOOL_ADAPTERS[adapter.id].files, commands: TOOL_ADAPTERS[adapter.id].commands, pictures: TOOL_ADAPTERS[adapter.id].pictures, why: TOOL_ADAPTERS[adapter.id].why, fixed: TOOL_ADAPTERS[adapter.id].fixed } : null })) },
      // Your Claude Code chats (H6): how many are in, and whether they are coming in now.
      claudeCode: claudeCodeStatus(),
      // An upgrade of Conclavier waiting for its restart, or one that went back; a try (D301).
      upgrade: upgrade ? upgrade.view() : null,
      // A newer Conclavier on GitHub, as the last look found it (D333).
      update: updates ? updates.view() : null,
      // The person's one folder (D349), where this window has it.
      folder: folders ? { ...folders.view(), library: library ? library.view() : null } : null,
      settings: {
        theme: THEMES.includes(settings.theme) ? settings.theme : null,
        reduceMotion: settings.reduce_motion === true,
        textSize: TEXT_SIZES.includes(settings.text_size) ? settings.text_size : "normal",
        sendWith: SEND_WITH.includes(settings.send_with) ? settings.send_with : "enter",
        notify: settings.notify !== false,
        // The list on the left folds to its icons while a page is open beside a chat (H8, D371).
        foldList: settings.fold_list !== false,
        listFolded: settings.list_folded === true,
        // The answers of a group: side by side, one under another, or one at a time.
        answersAs: ANSWERS_AS.includes(settings.answers_as) ? settings.answers_as : "side",
        tab: TABS.includes(settings.tab) ? settings.tab : "conversation",
        ...voiceSettingsOf(settings),
        memoryCapture: settings.memory_capture !== false,
        noteTaker: typeof settings.note_taker === "string" ? settings.note_taker : null,
        leadPolicy: leadPolicy(),
        // What a judge may be (D310): each AI that runs here, with the models
        // its own catalog lists and the efforts each takes.
        judgeChoices: judgeChoices(),
        selectedProjectId: project?.id ?? null,
        selectedConversationId: conversation?.id ?? null,
      },
      projects,
      recent: loose.filter((row) => row.archived_at === null).map(markedRow),
      recentArchived: loose.filter((row) => row.archived_at !== null).map(markedRow),
      // Home (H8, D372): what waits for the person, and their last chats.
      home: { waits: marks.list.slice(0, 12), count: marks.list.length, chats: lastChats(marks), ...newChatWith() },
      connections: connectionViews,
      // The AIs of this build the person can talk with, each with its own
      // connection's state and what its plan last said is left (H3).
      // An AI with several accounts has a row for each, the usual one first (H6).
      ais: chatAdapters.flatMap((adapter) => {
        const look = AI_LOOK[adapter.describes.label.toLowerCase()] ?? null;
        const row = (connection, account) => {
          const shown = connection ? connectionViews.find((candidate) => candidate.id === connection.id) : null;
          return { id: account && connection.account_dir ? `${adapter.id}@${connection.id}` : adapter.id, adapterId: adapter.id, label: adapter.describes.label, account, ai: look?.tone ?? null, avatar: look?.avatar ?? adapter.describes.label.slice(0, 2), connectionId: connection?.id ?? null, ready: shown?.status.ready === true, state: shown ? shown.status.label : "Not set up", why: shown?.status.reason ?? null, limits: shown?.limits ?? null };
        };
        if (adapter.accounts === true) {
          const list = requests.accountsOf(adapter.id);
          if (list.length > 1) return list.map((connection) => row(connection, connection.account_name || (connection.account_dir ? "Another account" : "Mine")));
        }
        const connection = connections.find((candidate) => candidate.adapter === adapter.id && !candidate.removed_at && !candidate.account_dir) ?? null;
        return [row(connection, null)];
      }),
      accounts: accountsView(),
      ready: readyView(),
      pay: payView(),
      liveCount,
      // The person's skills (H6): for the composer's picker and the Skills page's count.
      skills: skills.list(),
      skillsWaiting: db.get("SELECT count(*) AS n FROM skill_suggestions WHERE state = 'waiting'").n,
      // What the lead does in the app by itself, and what it asks (H6).
      leadTrust: manage.trustView(),
      // Services (H6): whether the place is in this window.
      services: services !== null,
      presets: records.presets().map((preset) => ({ id: preset.id, name: preset.name, mode: preset.mode, seeded: preset.seeded === 1 })),
      efforts: EFFORT_PREFERENCES,
      routes: ROUTES.map((route) => ({ value: route, label: ROUTE_LABEL[route] })),
      // A brainstorm beside them (H8, D358): a group whose AIs answer each other.
      brainstormMode: { value: BRAINSTORM, label: BRAINSTORM_LABEL },
      modes: MODES.map((mode) => ({ value: mode, label: MODE_LABEL[mode], roles: rolesOf(mode).map((role) => ({ value: role, label: ROLE_LABEL[role] })) })),
      sampleLoaded: records.count("conversations", "origin = 'fixture'") > 0 || records.count("projects", "origin = 'fixture'") > 0,
      current,
    };
  }

  // ---- projects ------------------------------------------------------------------
  // `select`: false when the lead makes it for the person (H6): what they have open stays open.
  // `ownPath`: a folder the person has and chose for it (D349), from the
  // system's dialog, never from the page.
  function createProject({ name, select = true, ownPath = null }) {
    const clean = line(name, { field: "The project's name", max: LIMITS.name });
    const id = newId("prj");
    if (ownPath && folders) {
      const bad = folders.ownRefusal(ownPath);
      if (bad) throw new InputError(bad);
    }
    records.tx(() => {
      const at = records.iso();
      records.insert("projects", { id, name: clean, origin: "local", position: records.nextProjectPosition(), created_at: at, updated_at: at });
      if (select !== false) {
        records.setSetting("selected_project_id", id);
        records.setSetting("selected_conversation_id", null);
      }
      records.event({ type: "project.created", projectId: id, subjectId: id, summary: `Project \u{201c}${clean}\u{201d} was created.` });
    });
    folders?.projectMade(id, { ownPath });
    return { id };
  }

  // What the person is told of a folder that kept its name.
  const folderSaid = (done) => (done?.message ? { folder: done.message } : {});

  function renameProject({ id, name }) {
    const project = needProject(id);
    const clean = line(name, { field: "The project's name", max: LIMITS.name });
    if (clean === project.name) return { id, changed: false };
    records.tx(() => {
      records.update("projects", id, { name: clean, updated_at: records.iso() });
      records.event({ type: "project.renamed", projectId: id, subjectId: id, summary: `Project \u{201c}${project.name}\u{201d} was renamed to \u{201c}${clean}\u{201d}.`, data: { from: project.name, to: clean } });
    });
    return { id, changed: true, ...folderSaid(folders?.renamed({ projectId: id })) };
  }

  // What is archived leaves the lists, so nothing may go on working in it
  // where nobody sees it (D362): said in plain words, and nothing archived.
  function nothingWorks(name, { conversationId = null, projectId = null }) {
    const [where, value] = conversationId ? ["c.id = ?", conversationId] : ["c.project_id = ?", projectId];
    const at = (table, state) => db.get(`SELECT c.title FROM ${table} w JOIN conversations c ON c.id = w.conversation_id WHERE ${where} AND c.origin <> 'fixture' AND ${state} LIMIT 1`, value);
    const refuse = (found, words, then) => {
      throw new InputError(`\u{201c}${name}\u{201d} was not archived: ${words}${projectId && found?.title ? ` in \u{201c}${found.title}\u{201d}` : ""}. ${then}`);
    };
    let found;
    if ((found = at("runs", "w.status = 'waiting_for_user'"))) refuse(found, "a team waits for your answer", "Answer it, or stop the team first.");
    if ((found = at("runs", "w.status IN ('planned','running')"))) refuse(found, "a team is still working", "Stop it first, or wait until it is done.");
    if (db.version >= 32 && (found = at("talks", "w.state <> 'done'"))) refuse(found, "the AIs are still talking", "Stop them first, or wait until they are done.");
    if ((found = at("requests", "w.ended_at IS NULL"))) refuse(found, "an AI is still answering", "Stop it first, or wait until it is done.");
    if (db.version >= 12 && (found = at("app_changes", "w.state = 'making'"))) refuse(found, "something is still being made", "Wait until it is done.");
    if (projectId && db.version >= 28 && db.get("SELECT 1 AS y FROM pushes WHERE project_id = ? AND state = 'sending' LIMIT 1", projectId)) refuse(null, "a push of it is on its way", "Wait until it has ended.");
  }

  // Archived, a project leaves the list and keeps everything it holds; the
  // lead can bring it back (H6). Nothing in it is deleted.
  function archiveProject({ id, archived }) {
    const project = needProject(id);
    if (project.origin === "fixture") throw new InputError(SAMPLE_APART);
    const want = flag(archived, "Archived");
    if (want === (project.archived_at !== null)) return { id, changed: false };
    if (want) nothingWorks(project.name, { projectId: id });
    records.tx(() => {
      const at = records.iso();
      records.update("projects", id, { archived_at: want ? at : null, updated_at: at });
      if (want && records.setting("selected_project_id") === id) {
        records.setSetting("selected_project_id", null);
        records.setSetting("selected_conversation_id", null);
      }
      records.event({ type: want ? "project.archived" : "project.restored", projectId: id, subjectId: id, summary: `Project \u{201c}${project.name}\u{201d} was ${want ? "archived. Its chats are kept with it" : "brought back"}.` });
    });
    return { id, changed: true };
  }

  // Selecting a project opens the conversation that was last open in it.
  function selectProject({ id }) {
    if (id === null) {
      records.tx(() => {
        records.setSetting("selected_project_id", null);
        records.setSetting("selected_conversation_id", null);
      });
      return { id: null };
    }
    const project = needProject(id);
    records.tx(() => {
      const last = records.lastOpenedIn(project.id);
      records.setSetting("selected_project_id", project.id);
      records.setSetting("selected_conversation_id", last?.id ?? null);
      if (last) records.update("conversations", last.id, { last_opened_at: records.iso() });
    });
    return { id: project.id };
  }

  // ---- conversations -------------------------------------------------------------
  // The sample workspace and the person's own records are kept apart: nothing
  // of one is filed among the other.
  const SAMPLE_APART = "The sample workspace is kept apart from your own. Start a conversation in a project of yours, or in none.";

  function createConversation({ projectId = null, title = "", mode = null } = {}) {
    const project = projectId === null ? null : needProject(projectId);
    if (project?.origin === "fixture") throw new InputError(SAMPLE_APART);
    const given = line(title, { field: "The conversation's title", max: LIMITS.title, required: false });
    // The first chat of a project is its brainstorm, with ChatGPT and Claude
    // (H8, D358); one made with a title of its own is not. A new conversation is a direct chat unless the person last chose otherwise.
    // A new chat in a project, with two AIs or more ready, starts with a team
    // lead (H4, D193).
    const ready = readyChats(project?.id ?? null);
    // A project kept apart on another account starts every chat direct, with that account (D212).
    const starts = mode === BRAINSTORM || (mode === null && given === "" && project !== null && brainstormers(project.id).length >= 2 && !requests.keptApart(project.id) && !brainstormOf(project.id));
    const chosen = starts ? "group" : mode === null ? (project && requests.keptApart(project.id) ? "direct" : project && ready.length >= 2 ? "orchestra" : MODES.includes(records.setting("last_mode")) ? records.setting("last_mode") : "direct") : oneOf(mode, MODES, "The mode");
    const clean = given || (starts && project ? BRAINSTORM_LABEL : "New conversation");
    const id = newId("cnv");
    records.tx(() => {
      const at = records.iso();
      records.insert("conversations", { id, project_id: project?.id ?? null, title: clean, mode: chosen, ...(starts ? { brainstorm: 1 } : {}), origin: "local", created_at: at, updated_at: at, last_opened_at: at });
      for (const each of MODES) seatRows(id, each, startingRoster(each), "local", at);
      const usual = usualChat(project?.id ?? null);
      if (usual) db.run("UPDATE participants SET connection_id = ?, provider = ?, model = ?, model_source = 'adapter_catalog', effort = ?, updated_at = ? WHERE conversation_id = ? AND mode = 'direct' AND role = 'assistant' AND removed_at IS NULL", usual.connection_id, usual.provider, usual.model, usual.effort, at, id);
      if (chosen === "orchestra") seatTeam(id, leadTeam(ready), at);
      if (starts) seatTeam(id, brainstormers(project?.id ?? null), at);
      records.setSetting("selected_project_id", project?.id ?? null);
      records.setSetting("selected_conversation_id", id);
      records.event({ type: "conversation.created", projectId: project?.id ?? null, conversationId: id, subjectId: id, summary: `Conversation \u{201c}${clean}\u{201d} was created. Mode: ${starts ? BRAINSTORM_LABEL : MODE_LABEL[chosen]}.`, data: { mode: chosen, ...(starts ? { brainstorm: true } : {}) } });
    });
    return { id };
  }

  // ---- a brainstorm (H8, D356, D358) ------------------------------------------------
  // Who a new brainstorm starts with, as the owner approved it: ChatGPT on
  // Astra and Claude on Opus, both on high, where their own catalogs list
  // those; else the first model each lists. Without both of them, the first
  // two that are ready.
  const STARTS_WITH = [["codex-chat", /astra/i], ["claude-code", /opus/i]];
  const wantedOf = (one) => STARTS_WITH.find(([adapterId]) => adapterId === one.adapter.id)?.[1] ?? null;
  function best(one, wanted, effort = "high") {
    const models = records.connectionModels();
    const listed = modelChoices(one.connection, models, knownAdapters, simulatedAdapters, authOf).filter((choice) => choice.verified);
    const choice = (wanted && (listed.find((entry) => entry.model.toLowerCase() === "opus" && wanted.test("opus")) ?? listed.find((entry) => wanted.test(entry.model)))) || listed[0];
      return { ...one, model: choice?.model ?? one.model, effort: (choice?.efforts ?? []).includes(effort) ? effort : null };
  }
  function brainstormers(projectId) {
    const ready = readyChats(projectId);
    const first = STARTS_WITH.map(([adapterId, wanted]) => [ready.find((one) => one.adapter.id === adapterId), wanted]).filter(([one]) => one).map(([one, wanted]) => best(one, wanted));
    return first.length >= 2 ? first : [...first, ...ready.filter((one) => !first.some((other) => other.connection.id === one.connection.id)).map((one) => best(one, null))].slice(0, 2);
  }
  // A project's brainstorm chat, and its Team lead chat: the newest not archived.
  const brainstormOf = (projectId) => (projectId ? (db.get("SELECT * FROM conversations WHERE project_id = ? AND brainstorm = 1 AND mode = 'group' AND origin = 'local' AND archived_at IS NULL ORDER BY updated_at DESC, rowid DESC LIMIT 1", projectId) ?? null) : null);
  const DECIDED_SHOWN = 8;
  function brainstormView(conversation) {
    const decided = memory.notesOf(conversation).filter((note) => note.kind === "decided");
    const open = talks.going(conversation.id);
    return {
      discuss: conversation.discuss === 1,
      maxRounds: MAX_ROUNDS,
      talk: open?.kind === "discussion" ? talks.viewOf(open.message_id) : null,
      // What was decided while a team builds, not passed on yet.
      untold: toTell(conversation).rows.map((row) => ({ id: row.id, question: row.question, choice: row.choice || null })),
      builders: conversation.project_id ? buildersOf(conversation) : null,
      decided: decided.slice(0, DECIDED_SHOWN).reverse().map((note) => ({ id: note.id, body: note.body })),
      decidedMore: Math.max(0, decided.length - DECIDED_SHOWN),
    };
  }
  function setDiscuss({ conversationId, on }) {
    const conversation = needConversation(conversationId);
    if (kindOfChat(conversation) !== BRAINSTORM) throw new InputError("Only the AIs of a brainstorm answer each other.");
    const want = flag(on, "Discuss") ? 1 : 0;
    if (conversation.discuss !== want) {
      records.tx(() => {
        records.update("conversations", conversation.id, { discuss: want });
        records.event({ type: "talk.discuss_set", projectId: conversation.project_id, conversationId: conversation.id, summary: want ? "The AIs of this brainstorm read and answer each other, up to 4 rounds a message." : "The AIs of this brainstorm answer once each, and not each other." });
      });
    }
    return { ok: true, on: want === 1 };
  }

  // The assistant of the direct chat that was used last, where it is one that
  // can be sent to now on a real connection: a new direct chat starts with
  // it, in place of a starting preset whose seat nothing can reach.
  function usualChat(projectId = null) {
    const connections = records.connections();
    const models = records.connectionModels();
    const rows = db.all("SELECT p.* FROM participants p JOIN conversations c ON c.id = p.conversation_id WHERE p.mode = 'direct' AND p.role = 'assistant' AND p.removed_at IS NULL AND c.origin = 'local' ORDER BY c.updated_at DESC, c.rowid DESC LIMIT 50");
    // Only an AI this project may be given, on the account it uses (H6).
    const allowed = (seat) => {
      const connection = records.byId("connections", seat.connection_id);
      return connection ? requests.accountProblem({ project_id: projectId }, connection, requests.adapterFor(connection)) === null && (!requests.keptApart(projectId) || accountAdapters().some((one) => one.id === connection.adapter)) : false;
    };
    const found = rows.find((seat) => describeAssignment(seat, connections, models, knownAdapters, simulatedAdapters, authOf).canRun && !simulatedAdapters.includes(records.byId("connections", seat.connection_id)?.adapter) && allowed(seat));
    if (found) return found;
    // The last AI used was on another account: the same AI on this project's.
    const last = rows.find((seat) => describeAssignment(seat, connections, models, knownAdapters, simulatedAdapters, authOf).canRun && !simulatedAdapters.includes(records.byId("connections", seat.connection_id)?.adapter));
    const lastAdapter = last ? requests.adapterFor(records.byId("connections", last.connection_id)) : null;
    const same = readyChats(projectId).find((one) => one.adapter.id === lastAdapter?.id) ?? (projectId && requests.keptApart(projectId) ? readyChats(projectId)[0] : null);
    return same ? { connection_id: same.connection.id, provider: same.connection.provider, model: same.model, effort: null } : null;
  }

  // ---- talking with an AI ------------------------------------------------------------
  // The adapters of this build that hold a conversation with a real AI. Each
  // says how a connection to it is described (`describes`).
  const chatAdapters = adapters.filter((adapter) => adapterKind(adapter) === "conversation" && adapter.simulated !== true && adapter.describes);

  // The connection a chat adapter is reached by: the one it serves, else the
  // starting connection of its provider that was never decided on or
  // checked, described now with the adapter's route, else a new one. Nothing
  // is checked or reached here: that is the adapter's, afterwards.
  function connectionFor({ adapterId, conversationId = null }) {
    const adapter = chatAdapters.find((candidate) => candidate.id === adapterId);
    if (!adapter) throw new InputError("This version of the app has no such AI to talk with.");
    // An AI with several accounts is reached on the account the chat's project uses (H6).
    const projectId = conversationId ? (needConversation(conversationId).project_id ?? null) : null;
    if (adapter.accounts === true && projectId && db.version >= 9 && db.get("SELECT 1 AS x FROM project_accounts WHERE project_id = ? AND adapter = ?", projectId, adapter.id)) {
      const chosen = requests.accountOf(projectId, adapter.id);
      if (!chosen) throw new InputError("The account this project uses for it was removed. Choose one in the project's menu, Claude account\u{2026}");
      return { id: chosen.id };
    }
    const live = records.connections().filter((connection) => !connection.account_dir);
    const serving = usualConnection(adapter, live);
    if (serving) return { id: serving.id };
    const { label, provider, route } = adapter.describes;
    const undecided = live.find((connection) => adapter.providers.includes(String(connection.provider).trim().toLowerCase()) && connection.route === "unspecified" && !connection.adapter && !connection.last_checked_at);
    if (undecided) return saveConnection({ id: undecided.id, label: undecided.label, provider: undecided.provider, route, notes: undecided.notes });
    return saveConnection({ label, provider, route });
  }

  // The usual connection of an AI: the one its adapter is bound to, or one
  // described as what it serves. One that was only described as an API, and
  // never put on a key by the person, is none.
  function usualConnection(adapter, live = records.connections().filter((connection) => !connection.account_dir)) {
    const served = live.filter((connection) => !connection.removed_at && adapterServes(adapter, connection) && (!onKey(connection) || keys?.chosen(connection.id, adapter.id) === true));
    return served.find((connection) => connection.adapter === adapter.id) ?? served[0] ?? null;
  }

  // ---- how each AI is paid for (H8, D331, D345) -----------------------------------------
  // The person's plan, which every AI starts with, or an API key of theirs.
  // One or the other on the AI's usual connection, and only the person changes
  // it; a further account of Claude is always on its own plan.
  const payable = () => (keys ? chatAdapters.filter((adapter) => typeof adapter.forKey === "function") : []);
  function payView() {
    return payable().map((adapter) => {
      const connection = usualConnection(adapter);
      const status = connection ? requests.status(connection) : null;
      return {
        adapterId: adapter.id,
        ai: adapter.describes.label,
        connectionId: connection?.id ?? null,
        by: onKey(connection) ? "key" : "plan",
        ready: status?.ready === true,
        why: status && status.ready !== true ? (status.reason ?? status.label ?? null) : null,
        plan: connection ? planOf(connection.id) : null,
        ...keys.view(connection?.id ?? null, adapter.id),
      };
    });
  }
  function needPayable(adapterId) {
    const adapter = payable().find((candidate) => candidate.id === adapterId);
    if (!adapter) throw new InputError("That AI takes no API key in this version.");
    return adapter;
  }
  // Whatever runs with a key ends when that key is changed, forgotten or no longer used.
  function dropKey(connectionId) {
    for (const adapter of adapters) if (typeof adapter.dropKey === "function") Promise.resolve(adapter.dropKey(connectionId)).catch((error) => console.error(`[conclavier] a program on an API key: ${error?.message ?? error}`));
  }
  function notAnswering(connection, ai) {
    if (db.get("SELECT 1 AS x FROM requests WHERE connection_id = ? AND ended_at IS NULL LIMIT 1", connection.id)) throw new InputError(`${ai} is still answering. Stop it, or wait for it to finish, then change this.`);
    if (onKey(connection) && noteTaker.isAsking(connection.id)) throw new InputError(`${ai} is writing your notes. Wait a moment, then change this.`);
  }
  function payWith({ adapterId, by }) {
    const adapter = needPayable(adapterId);
    const way = oneOf(by, ["plan", "key"], "How it is paid for");
    const ai = adapter.describes.label;
    const { id } = connectionFor({ adapterId });
    const connection = records.byId("connections", id);
    if ((way === "key") === onKey(connection)) return { ok: true, changed: false, connectionId: id };
    notAnswering(connection, ai);
    if (way === "key" && !keys.hasKey(id)) return { ok: false, code: "no_key", message: `There is no API key for ${ai} yet.` };
    saveConnection({ id, label: connection.label, provider: connection.provider, route: way === "key" ? "api_key" : adapter.describes.route, notes: connection.notes ?? "" }, { paying: true });
    const caps = keys.capsOf(id);
    records.tx(() => records.event({ type: "ai_key.paid_by", subjectId: id, summary: way === "key" ? `You put ${ai} on your API key: its provider bills you by use, at most ${dollars(caps.day)} a day and ${dollars(caps.month)} a month from here.` : `You put ${ai} back on your own plan.`, data: { by: way } }));
    dropKey(id);
    return { ok: true, changed: true, connectionId: id };
  }
  // The key is kept, and the AI is put on it: one press of the person's.
  function useAiKey({ adapterId, key = null }) {
    const adapter = needPayable(adapterId);
    const ai = adapter.describes.label;
    const { id } = connectionFor({ adapterId });
    const connection = records.byId("connections", id);
    notAnswering(connection, ai);
    const kept = key === null ? keys.useComputerKey(connection, ai, adapterId) : keys.pasteKey(connection, ai, adapterId, key);
    if (!kept.ok) return kept;
    dropKey(id);
    // Another key on an AI that was on one already is a change too: it is checked.
    const put = payWith({ adapterId, by: "key" });
    return put.ok ? { ...put, changed: true } : put;
  }
  function forgetAiKey({ adapterId }) {
    const adapter = needPayable(adapterId);
    const connection = usualConnection(adapter);
    if (!connection || !keys.hasKey(connection.id)) return { ok: true, changed: false };
    notAnswering(connection, adapter.describes.label);
    keys.forget({ ...connection, adapter: adapterId }, adapter.describes.label);
    dropKey(connection.id);
    return { ok: true, changed: true, connectionId: connection.id, onKey: onKey(connection) };
  }
  function setAiCaps({ adapterId, day, month }) {
    const adapter = needPayable(adapterId);
    const { id } = connectionFor({ adapterId });
    return { ...keys.setCaps({ ...records.byId("connections", id), adapter: adapterId }, adapter.describes.label, { day, month }), connectionId: id };
  }

  // ---- several accounts of one AI (H6, D209 to D215) -----------------------------------
  // An AI that keeps accounts apart (Claude Code) has its usual account, the
  // program's usual folder, and each further account of the person's in a
  // folder of its own in their home folder. The person signs in to each in
  // a terminal; the app keeps the name they gave it and its folder, never an
  // address or an organisation, and reads no file in the folder.
  const accountAdapters = () => chatAdapters.filter((adapter) => adapter.accounts === true);
  const projectsUsing = (connectionId) => db.all("SELECT p.id, p.name FROM project_accounts pa JOIN projects p ON p.id = pa.project_id WHERE pa.connection_id = ? ORDER BY p.position, p.created_at", connectionId);
  const ACCOUNT_NAME = /^[\p{L}\p{N}][\p{L}\p{N} ._-]{0,29}$/u;
  function accountFolderFor(name) {
    if (!accountsHome) throw new InputError("This version keeps no further accounts.");
    const slug = name.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 24);
    if (slug === "") throw new InputError("Give the account a name with a letter or a digit in it.");
    return join(accountsHome, `.claude-${slug}`);
  }
  const samePath = (a, b) => {
    const between = relative(resolve(a), resolve(b));
    return between === "";
  };
  function accountView(adapter, connection, usual) {
    const status = requests.status(connection);
    return {
      connectionId: connection.id,
      adapterId: adapter.id,
      ai: adapter.describes.label,
      name: connection.account_name || (usual ? "Mine" : "Another account"),
      usual,
      folder: connection.account_dir ?? null,
      plan: planOf(connection.id),
      onKey: onKey(connection),
      ready: status.ready === true,
      state: status.label,
      why: status.reason ?? null,
      checkedAt: connection.last_checked_at,
      projects: projectsUsing(connection.id).map((project) => project.name),
    };
  }
  // The plan the account last said it is on, at its last check or answer.
  // The ledger is only added to, so it is read once and from there on only
  // what is new (D362): this is asked for every AI at every view.
  let plansSaid = { upTo: 0, plans: new Map() };
  function planOf(connectionId) {
    if (onKey(records.byId("connections", connectionId))) return null;
    const upTo = db.get("SELECT coalesce(max(id), 0) AS n FROM events").n;
    if (upTo > plansSaid.upTo) {
      const plans = new Map(plansSaid.plans);
      for (const said of db.all("SELECT CASE e.type WHEN 'connection.checked' THEN e.subject_id ELSE (SELECT r.connection_id FROM requests r WHERE r.id = json_extract(e.data_json, '$.requestId')) END AS connection_id, json_extract(e.data_json, '$.plan') AS plan FROM events e WHERE e.id > ? AND e.id <= ? AND e.type IN ('request.acknowledged', 'connection.checked') AND json_extract(e.data_json, '$.plan') IS NOT NULL ORDER BY e.id", plansSaid.upTo, upTo)) plans.set(said.connection_id, said.plan);
      // What is written in a transaction may still be undone.
      if (db.inTransaction) return typeof plans.get(connectionId) === "string" ? plans.get(connectionId) : null;
      plansSaid = { upTo, plans };
    }
    const plan = plansSaid.plans.get(connectionId);
    return typeof plan === "string" ? plan : null;
  }
  // First-run help (H8): each AI a chat can use, as its last check left it.
  // Only read: showing it describes no connection and checks nothing.
  function readyView() {
    const live = records.connections().filter((connection) => !connection.account_dir);
    return chatAdapters.map((adapter) => {
      const connection = live.find((candidate) => candidate.adapter === adapter.id && adapterServes(adapter, candidate)) ?? usualConnection(adapter, live.filter(onKey));
      const status = connection ? requests.status(connection) : null;
      return {
        adapterId: adapter.id,
        ai: adapter.describes.label,
        ready: status?.ready === true,
        checked: Boolean(connection?.last_checked_at),
        why: status && status.ready !== true ? (status.reason ?? status.label ?? null) : null,
        plan: connection ? planOf(connection.id) : null,
        checkedAt: connection?.last_checked_at ?? null,
        // On an API key instead of a plan (D345), and whether it could be.
        onKey: onKey(connection),
        keyable: payable().includes(adapter),
        // The line the person runs in a terminal to sign this app's own folder in.
        signIn: typeof signInLines[adapter.id] === "string" ? signInLines[adapter.id] : null,
        // The program it needs on this computer, and whose site it comes from.
        needs: programNeeded(adapter.id, codexVersion),
      };
    });
  }
  function accountsView() {
    return accountAdapters().map((adapter) => {
      const list = requests.accountsOf(adapter.id);
      return { adapterId: adapter.id, ai: adapter.describes.label, accounts: list.map((connection) => accountView(adapter, connection, !connection.account_dir)) };
    });
  }
  function addAccount({ adapterId, name }) {
    const adapter = accountAdapters().find((candidate) => candidate.id === adapterId);
    if (!adapter) throw new InputError("This AI keeps one account in this version.");
    const clean = line(name, { field: "The account's name", max: 30 });
    if (!ACCOUNT_NAME.test(clean)) throw new InputError("Give the account a short name: letters, digits, spaces, dots, dashes.");
    const list = requests.accountsOf(adapter.id);
    if (list.some((connection) => (connection.account_name || (connection.account_dir ? "" : "Mine")).toLowerCase() === clean.toLowerCase())) throw new InputError(`You already have an account named \u{201c}${clean}\u{201d}.`);
    const folder = accountFolderFor(clean);
    if (!isAbsolute(folder)) throw new InputError("The account's folder is not a full path.");
    if (usualAccountDirs.some((dir) => dir && samePath(dir, folder))) throw new InputError("That is the folder of your usual account.");
    if (list.some((connection) => connection.account_dir && samePath(connection.account_dir, folder))) throw new InputError("Another account already uses that folder.");
    const id = newId("con");
    records.tx(() => {
      const at = records.iso();
      const { label, provider, route } = adapter.describes;
      records.insert("connections", { id, label: `${label} \u{b7} ${clean}`, provider, route, adapter: adapter.id, account_name: clean, account_dir: folder, notes: "", origin: "local", position: records.count("connections", "1 = 1"), created_at: at, updated_at: at });
      records.event({ type: "account.added", subjectId: id, summary: `You added your ${label} account \u{201c}${clean}\u{201d}. You sign in to it in Claude Code; nothing was signed in here.`, data: { adapter: adapter.id } });
    });
    return { id, folder, command: `$env:CLAUDE_CONFIG_DIR="${folder}"; claude auth login` };
  }
  function renameAccount({ connectionId, name }) {
    const connection = need("connections", connectionId, "con", "connection");
    const adapter = accountAdapters().find((candidate) => candidate.id === connection.adapter);
    if (!adapter || connection.removed_at) throw new InputError("That is not one of your accounts.");
    const clean = line(name, { field: "The account's name", max: 30 });
    if (!ACCOUNT_NAME.test(clean)) throw new InputError("Give the account a short name: letters, digits, spaces, dots, dashes.");
    if (requests.accountsOf(adapter.id).some((other) => other.id !== connection.id && (other.account_name || (other.account_dir ? "" : "Mine")).toLowerCase() === clean.toLowerCase())) throw new InputError(`You already have an account named \u{201c}${clean}\u{201d}.`);
    records.tx(() => {
      const at = records.iso();
      records.update("connections", connection.id, { account_name: clean, ...(connection.account_dir ? { label: `${adapter.describes.label} \u{b7} ${clean}` } : {}), updated_at: at });
      records.event({ type: "account.renamed", subjectId: connection.id, summary: `Your ${adapter.describes.label} account is now named \u{201c}${clean}\u{201d}.` });
    });
    return { ok: true };
  }
  function removeAccount({ connectionId }) {
    const connection = need("connections", connectionId, "con", "connection");
    const adapter = accountAdapters().find((candidate) => candidate.id === connection.adapter);
    if (!adapter || connection.removed_at) throw new InputError("That is not one of your accounts.");
    if (!connection.account_dir) throw new InputError("Your usual account stays: it is Claude Code's own.");
    if (requests.busy(connection.id)) throw new InputError("This account is answering something. Remove it when that has ended.");
    removeConnection({ id: connection.id });
    return { ok: true, folder: connection.account_dir };
  }
  // The account of an AI a project uses, and whether other AIs may stand in
  // for it. The project's seats on that AI move to it at once, in one
  // transaction; nothing already sent is moved, and from the next message on
  // the project's chats go to the account chosen.
  function setProjectAccount({ projectId, adapterId, connectionId, standIns = false }) {
    const project = needProject(projectId);
    if (project.origin === "fixture") throw new InputError(SAMPLE_APART);
    const adapter = accountAdapters().find((candidate) => candidate.id === adapterId);
    if (!adapter) throw new InputError("This AI keeps one account in this version.");
    const connection = need("connections", connectionId, "con", "connection");
    if (connection.removed_at || connection.adapter !== adapter.id) throw new InputError("That is not one of your accounts for this AI.");
    const open = db.get("SELECT 1 AS x FROM requests r JOIN conversations c ON c.id = r.conversation_id WHERE c.project_id = ? AND r.ended_at IS NULL LIMIT 1", project.id)
      ?? db.get("SELECT 1 AS x FROM runs r JOIN conversations c ON c.id = r.conversation_id WHERE c.project_id = ? AND r.origin = 'local' AND r.status IN ('planned', 'running', 'waiting_for_user') LIMIT 1", project.id);
    if (open) throw new InputError("Something in this project is running. Change its account when it has ended.");
    const listed = records.listedModels(connection.id);
    if (listed.length === 0) throw new InputError(`Check \u{201c}${connection.account_name || "this account"}\u{201d} in Settings, Your AIs first: it lists no model yet.`);
    const wantStandIns = flag(standIns, "Stand-ins");
    const before = db.get("SELECT * FROM project_accounts WHERE project_id = ? AND adapter = ?", project.id, adapter.id);
    if (before && before.connection_id === connection.id && Boolean(before.stand_ins) === wantStandIns) return { ok: true, changed: false };
    const name = connection.account_name || (connection.account_dir ? "another account" : "Mine");
    records.tx(() => {
      const at = records.iso();
      db.run("INSERT INTO project_accounts (project_id, adapter, connection_id, stand_ins, updated_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT (project_id, adapter) DO UPDATE SET connection_id = excluded.connection_id, stand_ins = excluded.stand_ins, updated_at = excluded.updated_at", project.id, adapter.id, connection.id, wantStandIns ? 1 : 0, at);
      // The project's seats on any account of this AI move to the one chosen.
      const others = requests.accountsOf(adapter.id).map((one) => one.id).filter((one) => one !== connection.id);
      const removedOthers = db.all("SELECT id FROM connections WHERE adapter = ? AND removed_at IS NOT NULL AND id <> ?", adapter.id, connection.id).map((row) => row.id);
      const from = [...others, ...removedOthers];
      if (from.length > 0) {
        const marks = from.map(() => "?").join(", ");
        for (const seat of db.all(`SELECT p.* FROM participants p JOIN conversations c ON c.id = p.conversation_id WHERE c.project_id = ? AND p.removed_at IS NULL AND p.connection_id IN (${marks})`, project.id, ...from)) {
          const model = listed.includes(seat.model) ? seat.model : listed[0];
          records.update("participants", seat.id, { connection_id: connection.id, provider: connection.provider, model, model_source: "adapter_catalog", effort: model === seat.model ? seat.effort : null, updated_at: at });
        }
      }
      records.event({
        type: "project.account_chosen",
        projectId: project.id,
        subjectId: project.id,
        summary: `\u{201c}${project.name}\u{201d} now uses your ${adapter.describes.label} account \u{201c}${name}\u{201d}${connection.account_dir ? (wantStandIns ? ", and other AIs may stand in when it runs out" : "; nothing stands in when it runs out") : ""}. From the next message on, its chats go to that account.`,
        data: { adapter: adapter.id, connectionId: connection.id, standIns: wantStandIns },
      });
    });
    return { ok: true, changed: true };
  }
  function projectAccounts(projectId) {
    if (db.version < 9) return [];
    return accountAdapters().map((adapter) => {
      const row = db.get("SELECT * FROM project_accounts WHERE project_id = ? AND adapter = ?", projectId, adapter.id);
      const chosen = requests.accountOf(projectId, adapter.id);
      return { adapterId: adapter.id, ai: adapter.describes.label, connectionId: chosen?.id ?? null, name: chosen ? chosen.account_name || (chosen.account_dir ? "Another account" : "Mine") : null, usual: chosen ? !chosen.account_dir : false, standIns: row ? row.stand_ins === 1 : false, apart: requests.keptApart(projectId), gone: Boolean(row) && !chosen };
    });
  }

  // Puts a checked connection behind the assistant of a direct chat: its
  // model if the connection lists it, else the first the connection lists.
  // The effort stays where the model takes it.
  function chatWith({ conversationId, connectionId }) {
    const conversation = needConversation(conversationId);
    if (conversation.origin === "fixture") throw new InputError("The sample conversations send nothing.");
    if (conversation.mode !== "direct") throw new InputError("Only a direct chat talks with one AI. Change the mode to Direct first.");
    const connection = need("connections", connectionId, "con", "connection");
    const seat = records.roster(conversation.id, "direct").find((row) => row.role === "assistant");
    if (!seat) throw new InputError("This conversation has no assistant.");
    const listed = modelChoices(connection, records.connectionModels(), knownAdapters, simulatedAdapters, authOf).filter((choice) => choice.verified);
    const choice = listed.find((entry) => entry.model === seat.model && seat.connection_id === connection.id) ?? listed[0];
    if (!choice) return { ok: false, code: "no_catalog", message: `\u{201c}${connection.label}\u{201d} lists no model yet. Check it in Connections first.` };
    const effort = seat.effort && choice.efforts?.includes(seat.effort) ? seat.effort : null;
    if (seat.connection_id === connection.id && seat.model === choice.model && (seat.effort ?? null) === effort) return { ok: true, changed: false, model: choice.model };
    records.tx(() => {
      const at = records.iso();
      records.update("participants", seat.id, { connection_id: connection.id, provider: connection.provider, model: choice.model, model_source: "adapter_catalog", effort, updated_at: at });
      records.update("conversations", conversation.id, { updated_at: at });
      records.event({
        type: "team.updated",
        projectId: conversation.project_id,
        conversationId: conversation.id,
        summary: `The assistant of this chat now talks through \u{201c}${connection.label}\u{201d}, with the model ${choice.model}.`,
        data: { mode: "direct", connectionId: connection.id, model: choice.model, effort },
      });
    });
    return { ok: true, changed: true, model: choice.model };
  }

  // Seats a checked connection in a group chat, named as its adapter
  // describes it (Claude, ChatGPT, Gemini), with the model it lists first
  // unless the seat already has one it lists. A starting seat that nothing
  // can reach and that was never asked anything makes room for it.
  function joinTeam({ conversationId, connectionId }) {
    const conversation = needConversation(conversationId);
    if (conversation.origin === "fixture") throw new InputError("The sample conversations send nothing.");
    const connection = need("connections", connectionId, "con", "connection");
    const adapter = chatAdapters.find((candidate) => candidate.id === connection.adapter);
    if (!adapter) throw new InputError("That connection is not one of the AIs of this build.");
    const listed = modelChoices(connection, records.connectionModels(), knownAdapters, simulatedAdapters, authOf).filter((choice) => choice.verified);
    if (listed.length === 0) return { ok: false, code: "no_catalog", message: `\u{201c}${connection.label}\u{201d} lists no model yet. Check it in Connections first.` };
    const connections = records.connections();
    const models = records.connectionModels();
    const seats = records.roster(conversation.id, "group");
    const name = adapter.describes.label;
    const existing = seats.find((seat) => seat.connection_id === connection.id);
    const choice = listed.find((entry) => entry.model === existing?.model) ?? listed[0];
    records.tx(() => {
      const at = records.iso();
      const idle = seats.filter((seat) => seat !== existing && !describeAssignment(seat, connections, models, knownAdapters, simulatedAdapters, authOf).canRun && !db.get("SELECT 1 AS x FROM requests WHERE participant_id = ? LIMIT 1", seat.id));
      for (const seat of idle) records.update("participants", seat.id, { removed_at: at, updated_at: at });
      if (existing) {
        records.update("participants", existing.id, { role_label: name, provider: connection.provider, model: choice.model, model_source: "adapter_catalog", updated_at: at });
      } else {
        const position = (db.get("SELECT max(position) AS n FROM participants WHERE conversation_id = ? AND mode = 'group'", conversation.id)?.n ?? -1) + 1;
        records.insert("participants", { id: newId("par"), conversation_id: conversation.id, mode: "group", role: "member", role_label: name, duty: "", connection_id: connection.id, provider: connection.provider, model: choice.model, model_source: "adapter_catalog", effort: null, position, origin: "local", created_at: at, updated_at: at });
      }
      records.update("conversations", conversation.id, { updated_at: at });
      records.event({ type: "team.updated", projectId: conversation.project_id, conversationId: conversation.id, summary: `${name} ${existing ? "is" : "joined"} this group chat through \u{201c}${connection.label}\u{201d}, with the model ${choice.model}.`, data: { mode: "group", connectionId: connection.id, model: choice.model } });
    });
    return { ok: true, model: choice.model };
  }

  // Takes a seat out of a group chat. What it said stays in the chat.
  function leaveTeam({ conversationId, participantId }) {
    const conversation = needConversation(conversationId);
    const seat = need("participants", participantId, "par", "participant");
    if (seat.conversation_id !== conversation.id || seat.mode !== "group" || seat.removed_at) throw new InputError("That seat is not in this group chat.");
    if (requests.openOf(conversation.id)) return { ok: false, code: "busy", message: "Wait for this round to end before changing who is in the chat." };
    records.tx(() => {
      const at = records.iso();
      records.update("participants", seat.id, { removed_at: at, updated_at: at });
      records.event({ type: "team.updated", projectId: conversation.project_id, conversationId: conversation.id, summary: `${seat.role_label} left this group chat. What it said stays here.`, data: { mode: "group", participantId: seat.id } });
    });
    return { ok: true };
  }

  // ---- the team lead (H4) --------------------------------------------------------------
  // The seat that leads: the person's choice, else Claude's, else the first
  // that can take a request, else the first.
  function leadOf(conversation, seats) {
    const chosen = seats.find((seat) => seat.id === conversation.lead_participant_id);
    if (chosen) return chosen.id;
    const able = seats.filter((seat) => seat.canRun ?? seat.connected);
    return (able.find((seat) => seat.roleLabel === "Claude") ?? able[0] ?? seats[0])?.id ?? null;
  }
  function leadComposer(seats) {
    const lead = seats.find((seat) => seat.lead);
    const name = lead?.roleLabel || "your lead";
    return { pill: lead ? `${name} \u{b7} lead` : "Team Lead", placeholder: lead ? `Tell ${name}, your lead, what you want done\u{2026}` : "Add the AIs of your team first\u{2026}", lead: true };
  }
  // The AIs of this build that are ready to talk now: a connection its adapter
  // serves, checked, with a model it listed. Claude first, as the usual lead.
  // In a project, an AI with several accounts on the account the project
  // uses; in a project kept apart, only those (H6).
  function readyChats(projectId = null) {
    const live = records.connections();
    const models = records.connectionModels();
    const out = [];
    const apart = requests.keptApart(projectId);
    for (const adapter of chatAdapters) {
      if (apart && adapter.accounts !== true) continue;
      const connection = adapter.accounts === true ? requests.accountOf(projectId, adapter.id) : live.find((candidate) => candidate.adapter === adapter.id && !candidate.account_dir && adapterServes(adapter, candidate));
      if (connection && !adapterServes(adapter, connection)) continue;
      if (!connection || !requests.status(connection).ready) continue;
      const choice = modelChoices(connection, models, knownAdapters, simulatedAdapters, authOf).find((entry) => entry.verified);
      if (choice) out.push({ adapter, connection, model: choice.model });
    }
    return out.sort((a, b) => Number(b.adapter.id === "claude-code") - Number(a.adapter.id === "claude-code"));
  }
  // Who a new team starts with: every AI that is ready, and Claude, who leads
  // unless the person chooses another, on the newest Opus at medium (the
  // owner, 22 December 2026, D361), where its own catalog lists those.
  const LEAD_EFFORT = "medium";
  const leadTeam = (ready) => ready.map((one) => (one.adapter.id === "claude-code" ? best(one, /opus/i, LEAD_EFFORT) : one));
  const teamCanRun = (conversationId) => {
    const connections = records.connections();
    const models = records.connectionModels();
    return records.roster(conversationId, "group").some((seat) => describeAssignment(seat, connections, models, knownAdapters, simulatedAdapters, authOf).canRun);
  };
  // Seats each ready AI in the chat's team (the group's seats), as joinTeam
  // does, in one change that the caller's transaction holds.
  function seatTeam(conversationId, ready, at) {
    if (ready.length === 0) return;
    const seats = records.roster(conversationId, "group");
    const connections = records.connections();
    const models = records.connectionModels();
    // A seat nothing can reach, that nothing was ever asked of, makes room;
    // a seat that can run on one of these connections is the AI's own.
    const kept = [];
    for (const seat of seats) {
      if (describeAssignment(seat, connections, models, knownAdapters, simulatedAdapters, authOf).canRun || db.get("SELECT 1 AS x FROM requests WHERE participant_id = ? LIMIT 1", seat.id)) kept.push(seat);
      else records.update("participants", seat.id, { removed_at: at, updated_at: at });
    }
    let position = (db.get("SELECT max(position) AS n FROM participants WHERE conversation_id = ? AND mode = 'group'", conversationId)?.n ?? -1) + 1;
    for (const one of ready) {
      if (kept.some((seat) => seat.connection_id === one.connection.id)) continue;
      records.insert("participants", { id: newId("par"), conversation_id: conversationId, mode: "group", role: "member", role_label: one.adapter.describes.label, duty: "", connection_id: one.connection.id, provider: one.connection.provider, model: one.model, model_source: "adapter_catalog", effort: one.effort ?? null, position, origin: "local", created_at: at, updated_at: at });
      position += 1;
    }
    records.event({ type: "team.updated", conversationId, summary: `The team of this chat is ${ready.map((one) => one.adapter.describes.label).join(", ")}, each on your own plan.`, data: { mode: "group", team: ready.map((one) => one.connection.id) } });
  }

  // A chat nothing was said in, whose AIs are still the ones the app gave it,
  // takes the AIs of the kind it is made into, as one that began so (D366): a
  // project's first chat is a brainstorm, and as a team its lead would go on
  // at a brainstorm's effort, without the AIs a brainstorm leaves out.
  function reseat(conversation, wanted) {
    if (wanted.length === 0 || conversation.lead_participant_id !== null) return;
    if (db.get("SELECT 1 AS x FROM messages WHERE conversation_id = ? LIMIT 1", conversation.id) || db.get("SELECT 1 AS x FROM requests WHERE conversation_id = ? LIMIT 1", conversation.id)) return;
    const began = conversation.created_at;
    if (db.get("SELECT 1 AS x FROM participants WHERE conversation_id = ? AND mode = 'group' AND (created_at <> ? OR updated_at <> ?) LIMIT 1", conversation.id, began, began)) return;
    db.run("UPDATE participants SET removed_at = ? WHERE conversation_id = ? AND mode = 'group' AND removed_at IS NULL", began, conversation.id);
    seatTeam(conversation.id, wanted, began);
  }

  // Which AI of the chat leads its runs. The person's choice; Claude otherwise.
  function setLead({ conversationId, participantId }) {
    const conversation = needConversation(conversationId);
    if (conversation.origin !== "local") throw new InputError("The sample conversations send nothing.");
    // Back to no choice (an undo, H6): Claude leads, as when nobody chose.
    if (participantId === null) {
      if (conversation.lead_participant_id === null) return { ok: true, changed: false };
      records.tx(() => {
        records.update("conversations", conversation.id, { lead_participant_id: null, updated_at: records.iso() });
        records.event({ type: "team.updated", projectId: conversation.project_id, conversationId: conversation.id, summary: "Nobody is chosen to lead this chat\u{2019}s team: Claude leads, as usual.", data: { lead: null } });
      });
      return { ok: true, changed: true };
    }
    const seat = need("participants", participantId, "par", "participant");
    if (seat.conversation_id !== conversation.id || seat.mode !== "group" || seat.removed_at) throw new InputError("That AI is not in this chat\u{2019}s team.");
    if (conversation.lead_participant_id === seat.id) return { ok: true, changed: false };
    records.tx(() => {
      records.update("conversations", conversation.id, { lead_participant_id: seat.id, updated_at: records.iso() });
      records.event({ type: "team.updated", projectId: conversation.project_id, conversationId: conversation.id, summary: `${seat.role_label} now leads this chat\u{2019}s team. A run that is going on keeps its lead.`, data: { lead: seat.id } });
    });
    return { ok: true, changed: true };
  }

  // A seat's model or effort (H6, the lead running the app). A model only
  // from what the seat's connection listed at its last check; an effort is a
  // word, applied only where that model lists it.
  function setSeatModel({ conversationId, participantId, model = undefined, effort = undefined }) {
    const conversation = needConversation(conversationId);
    if (conversation.origin !== "local") throw new InputError("The sample conversations send nothing.");
    const seat = need("participants", participantId, "par", "participant");
    if (seat.conversation_id !== conversation.id || seat.removed_at) throw new InputError("That seat is not in this chat.");
    const connection = seat.connection_id ? records.byId("connections", seat.connection_id) : null;
    if (!connection || connection.removed_at) throw new InputError(`${seat.role_label} has no connection.`);
    const listed = modelChoices(connection, records.connectionModels(), knownAdapters, simulatedAdapters, authOf).filter((choice) => choice.verified);
    const wantModel = model === undefined ? seat.model : model;
    const choice = listed.find((entry) => entry.model === wantModel);
    if (!choice) throw new InputError(`${wantModel ?? "That"} is not a model listed for ${seat.role_label}.`);
    const wantEffort = effort === undefined ? seat.effort : effort === null || effort === "" ? null : line(effort, { field: "The effort", max: 40 });
    if (wantModel === seat.model && (wantEffort ?? null) === (seat.effort ?? null)) return { ok: true, changed: false };
    records.tx(() => {
      const at = records.iso();
      records.update("participants", seat.id, { model: wantModel, model_source: "adapter_catalog", effort: wantEffort, updated_at: at });
      records.update("conversations", conversation.id, { updated_at: at });
      records.event({ type: "team.updated", projectId: conversation.project_id, conversationId: conversation.id, summary: `${seat.role_label} now uses ${wantModel}${wantEffort ? `, effort \u{201c}${wantEffort}\u{201d}` : ""}.`, data: { participantId: seat.id, model: wantModel, effort: wantEffort } });
    });
    return { ok: true, changed: true };
  }
  // ---- a brief for the lead (H7, D289, D290) ---------------------------------------------
  // What a chat of a project shows of its brief: whether the project has a
  // folder, how many decided notes it has, and the brief kept last.
  const keptRow = (row) => (row ? { id: row.id, path: row.path, keptAt: row.kept_at, commit: row.commit_sha || null, branch: row.branch, edited: row.edited === 1, fromChat: records.byId("conversations", row.conversation_id)?.title ?? null, fromConversationId: row.conversation_id } : null);
  function briefView(project) {
    const decided = db.get("SELECT count(*) AS n FROM memory_items WHERE scope = 'project' AND project_id = ? AND kind = 'decided' AND state = 'kept'", project.id)?.n ?? 0;
    return { projectName: project.name, folder: Boolean(copies?.folderOf(project.id)), decided, kept: keptRow(copies?.briefOf(project.id) ?? null) };
  }
  // A draft in the chat: whether it was kept, and for an update, the brief kept before it.
  function draftView(row, kind) {
    if (db.version < 21) return { kind, kept: null, previous: null };
    const kept = db.get("SELECT id, commit_sha, undone_at FROM briefs WHERE message_id = ? ORDER BY kept_at DESC, rowid DESC LIMIT 1", row.id);
    const conversation = records.byId("conversations", row.conversation_id);
    const previous = kind === "update" && conversation?.project_id ? (db.get("SELECT text FROM briefs WHERE project_id = ? AND kept_at < ? AND undone_at IS NULL ORDER BY kept_at DESC, rowid DESC LIMIT 1", conversation.project_id, row.created_at)?.text ?? null) : null;
    return { kind, kept: kept ? { id: kept.id, commit: kept.commit_sha || null, undone: kept.undone_at !== null } : null, previous };
  }
  // The person pressed Make the brief or Update the brief: what their message
  // says and what it is, for the request host. Only in a chat with one AI in
  // a project of theirs; an update needs a kept brief.
  function briefAsk({ conversationId, kind }) {
    const conversation = needConversation(conversationId);
    if (conversation.origin !== "local") throw new InputError("The sample conversations send nothing.");
    const brainstorm = kindOfChat(conversation) === BRAINSTORM;
    if (conversation.mode !== "direct" && !brainstorm) throw new InputError("A brief is written in a brainstorm, or in a chat with one AI.");
    if (brainstorm && talks.going(conversation.id)) throw new InputError("They are still talking. Stop them first, or wait.");
    if (!conversation.project_id) throw new InputError("A brief is written in a chat of a project.");
    if (kind !== "make" && kind !== "update") throw new InputError("A brief is made or updated.");
    // An update starts from the brief as it is in the folder, the person's own hand included.
    const kept = (kind === "update" ? copies?.syncBrief(conversation.project_id) : copies?.briefOf(conversation.project_id)) ?? null;
    if (kind === "update" && !kept) throw new InputError("This project has no kept brief to update.");
    // In a brainstorm one AI writes it, the first that can; another checks it (D358).
    const writer = brainstorm ? requests.sendState(conversation, limits).members?.find((member) => member.canRun) : null;
    if (brainstorm && !writer) throw new InputError("Nobody in this chat can take a request now.");
    return { body: BRIEF_ASK[kind], brief: kind === "update" ? { kind, briefId: kept.id } : { kind }, to: writer ? [writer.seat.id] : null };
  }
  // ---- one AI, or a team (H8, D358) --------------------------------------------------------
  // Who builds it, as the person chose: { who: "one" | "team", lead, members },
  // each by the name the app shows. Kept with the chat the plan was made in.
  const parsed = (text) => {
    try {
      return JSON.parse(text ?? "null");
    } catch {
      return null;
    }
  };
  function buildersOf(conversation) {
    const names = readyChats(conversation.project_id ?? null).map((one) => one.adapter.describes.label);
    const kept = parsed(conversation.team_json);
    const lead = names.includes(kept?.lead) ? kept.lead : names.includes("Claude") ? "Claude" : (names[0] ?? null);
    const wanted = (kept?.members ?? names).filter((name) => names.includes(name));
    const members = kept?.who === "one" ? [lead] : [...new Set([lead, ...wanted])];
    return { names, chosen: kept !== null, who: members.length > 1 ? "team" : "one", lead, members };
  }
  function setBuilders({ conversationId, who, lead = null, members = null }) {
    const conversation = needConversation(conversationId);
    if (conversation.origin !== "local" || !conversation.project_id) throw new InputError("A team is set up in a project.");
    const names = readyChats(conversation.project_id).map((one) => one.adapter.describes.label);
    if (who !== "one" && who !== "team") throw new InputError("One AI, or a team.");
    const chosen = lead === null ? buildersOf(conversation).lead : lead;
    if (!names.includes(chosen)) throw new InputError("That AI cannot be asked now.");
    const team = who === "one" ? [chosen] : [...new Set([chosen, ...(Array.isArray(members) ? members : names)])];
    if (team.some((name) => !names.includes(name))) throw new InputError("That AI cannot be asked now.");
    records.tx(() => {
      records.update("conversations", conversation.id, { team_json: JSON.stringify({ who: team.length > 1 ? "team" : "one", lead: chosen, members: team }) });
      records.event({ type: "conversation.builders_set", projectId: conversation.project_id, conversationId: conversation.id, summary: team.length > 1 ? `You chose who builds it: ${team.join(", ")}, led by ${chosen}.` : `You chose ${chosen} to build it alone.` });
    });
    return { ok: true, builders: buildersOf(needConversation(conversationId)) };
  }

  // ---- the plan of a project: its brief, and where its build is (H8, D358) ------------------
  const OPEN_RUNS = "('planned','running','waiting_for_user')";
  const lastRunOf = (projectId) => db.get("SELECT r.* FROM runs r JOIN conversations c ON c.id = r.conversation_id WHERE c.project_id = ? AND r.origin = 'local' ORDER BY r.created_at DESC, r.rowid DESC LIMIT 1", projectId) ?? null;
  const openRunOf = (projectId) => db.get(`SELECT r.* FROM runs r JOIN conversations c ON c.id = r.conversation_id WHERE c.project_id = ? AND r.origin = 'local' AND r.status IN ${OPEN_RUNS} ORDER BY r.created_at DESC, r.rowid DESC LIMIT 1`, projectId) ?? null;
  function buildView(run) {
    if (!run) return null;
    const tasks = db.all("SELECT status FROM tasks WHERE run_id = ?", run.id);
    return {
      runId: run.id,
      conversationId: run.conversation_id,
      chat: records.byId("conversations", run.conversation_id)?.title ?? "",
      open: ["planned", "running", "waiting_for_user"].includes(run.status),
      paused: Boolean(run.paused_at),
      waiting: run.status === "waiting_for_user",
      done: tasks.filter((task) => task.status === "completed").length,
      total: tasks.filter((task) => task.status !== "cancelled").length,
      here: parsed(run.here_json),
      hereAt: run.here_at ?? null,
    };
  }
  // What the AIs of the project's brainstorm are told of the build.
  function hereOf(conversation) {
    const run = conversation.project_id ? lastRunOf(conversation.project_id) : null;
    const here = parsed(run?.here_json);
    return here ? hereText({ here, open: ["planned", "running", "waiting_for_user"].includes(run.status) }) : "";
  }
  // The newest brief an AI wrote in the project, whichever chat it was in.
  function newestDraft(projectId) {
    const asked = db.get("SELECT q.id, q.conversation_id, q.created_at FROM requests r JOIN conversations c ON c.id = r.conversation_id JOIN messages q ON q.id = r.message_id WHERE c.project_id = ? AND c.origin = 'local' AND r.run_id IS NULL AND r.simulated = 0 AND q.author_kind = 'person' AND q.body IN (?, ?) ORDER BY r.created_at DESC, r.rowid DESC LIMIT 1", projectId, BRIEF_ASK.make, BRIEF_ASK.update);
    if (!asked) return null;
    const replies = db.all("SELECT m.* FROM requests r JOIN messages m ON m.id = r.reply_message_id WHERE r.message_id = ? AND r.ended_at IS NOT NULL ORDER BY r.created_at DESC, r.rowid DESC", asked.id);
    const row = replies.find((reply) => {
      const meta = parsed(reply.meta_json) ?? {};
      return ["make", "update"].includes(meta.brief) && meta.complete === true && meta.simulated !== true;
    });
    const working = db.get("SELECT * FROM requests WHERE message_id = ? AND ended_at IS NULL LIMIT 1", asked.id) ?? null;
    return { asked, row: row ?? null, working };
  }
  // The lead's name, where its answer to the person changed the brief.
  function leadChanged(messageId) {
    const row = messageId ? records.byId("messages", messageId) : null;
    return row && parsed(row.meta_json)?.briefChange ? row.author_label : null;
  }
  // Who wrote something, by the name of its AI: the one seat of a direct chat
  // is called Assistant on record.
  const byName = (participantId, label) => (participantId ? shownName(records.byId("participants", participantId), label) : label);
  function planView(project) {
    const kept = copies?.briefOf(project.id) ?? null;
    const inFolder = kept ? (copies.briefText(project.id) ?? kept.text) : null;
    const draft = newestDraft(project.id);
    const talk = draft ? talks.briefTalk(draft.asked.id) : null;
    const row = draft?.row ?? null;
    const keptRowOf = row ? db.get("SELECT undone_at FROM briefs WHERE message_id = ? ORDER BY kept_at DESC, rowid DESC LIMIT 1", row.id) : null;
    // A draft that is newer than the brief kept last, and was not kept itself.
    const fresh = row && !(keptRowOf && !keptRowOf.undone_at) && (!kept || row.created_at > kept.kept_at) ? row : null;
    const from = records.byId("conversations", fresh?.conversation_id ?? draft?.asked.conversation_id ?? kept?.conversation_id ?? "") ?? null;
    const run = lastRunOf(project.id);
    return {
      projectName: project.name,
      folder: Boolean(copies?.folderOf(project.id)),
      state: talk && talk.state !== "done" ? talk.state : draft?.working ? "writing" : fresh ? "draft" : kept ? "kept" : "none",
      by: talk?.by ?? (draft?.working ? byName(draft.working.participant_id, records.byId("participants", draft.working.participant_id)?.role_label ?? null) : null),
      draft: fresh ? { messageId: fresh.id, by: byName(fresh.participant_id, fresh.author_label), text: briefIn(fresh.body), at: fresh.created_at, chat: from ? { id: from.id, title: from.title } : null, check: talk?.state === "done" ? talk.result : null, previous: inFolder } : null,
      kept: kept ? { id: kept.id, by: kept.edited ? null : leadChanged(kept.message_id), text: inFolder, byHand: inFolder !== kept.text, at: kept.kept_at, commit: kept.commit_sha || null, path: kept.path } : null,
      // Earlier versions, newest first; the one shown is not among them.
      versions: db.version >= 21 ? db.all("SELECT id, kept_at, text FROM briefs WHERE project_id = ? AND undone_at IS NULL ORDER BY kept_at DESC, rowid DESC LIMIT 13", project.id).filter((one) => one.id !== kept?.id).slice(0, 12).map((one) => ({ id: one.id, at: one.kept_at, text: one.text })) : [],
      // Where the brief is changed and who builds it: the chat it came from.
      chatId: from?.id ?? null,
      builders: from && from.origin === "local" ? buildersOf(from) : null,
      build: buildView(run),
    };
  }
  // The project's Team lead chat, with the AIs that build: the newest one of
  // that name, or a new one. Seats follow what the person chose; Claude on
  // Opus where it is new, as a run from a brief began before.
  const LEAD_CHAT = "Team lead";
  const leadChatOf = (projectId) => db.get("SELECT id FROM conversations WHERE project_id = ? AND mode = 'orchestra' AND title = ? AND origin = 'local' AND archived_at IS NULL ORDER BY updated_at DESC, rowid DESC LIMIT 1", projectId, LEAD_CHAT) ?? null;
  const teamChat = (given) => records.tx(() => setUpTeam(given));
  function setUpTeam({ projectId, builders }) {
    const project = needProject(projectId);
    const had = leadChatOf(project.id);
    const id = had?.id ?? createConversation({ projectId: project.id, title: LEAD_CHAT, mode: "orchestra" }).id;
    const ready = readyChats(project.id);
    const seatOf = (name) => {
      const connection = ready.find((one) => one.adapter.describes.label === name)?.connection;
      return connection ? records.roster(id, "group").find((seat) => seat.connection_id === connection.id) : null;
    };
    const done = (reply, what) => {
      if (reply?.ok === false) throw new InputError(reply.message ?? what);
    };
    const before = new Set(had ? records.roster(id, "group").map((seat) => seat.id) : []);
    for (const name of builders.members) {
      const one = ready.find((entry) => entry.adapter.describes.label === name);
      if (!one || before.has(seatOf(name)?.id)) continue;
      if (!seatOf(name)) done(joinTeam({ conversationId: id, connectionId: one.connection.id }), `${name} could not join the team.`);
      // A new seat begins as a brainstorm's does: Astra, Opus, and on high;
      // Claude where it leads, as every new team's lead does (D361).
      const { model, effort } = best(one, wantedOf(one), name === builders.lead && one.adapter.id === "claude-code" ? LEAD_EFFORT : "high");
      if (seatOf(name)) setSeatModel({ conversationId: id, participantId: seatOf(name).id, model, effort });
    }
    const stay = new Set(builders.members.map((name) => seatOf(name)?.id).filter(Boolean));
    for (const seat of records.roster(id, "group")) if (!stay.has(seat.id)) done(leaveTeam({ conversationId: id, participantId: seat.id }), "The team could not be changed.");
    const lead = seatOf(builders.lead);
    if (!lead) throw new InputError("The one who leads cannot be asked now.");
    if (records.byId("conversations", id).lead_participant_id !== lead.id) done(setLead({ conversationId: id, participantId: lead.id }), "The lead could not be set.");
    if (!had) onOpus(id);
    records.setSetting("selected_project_id", project.id);
    records.setSetting("selected_conversation_id", id);
    return { conversationId: id };
  }
  // A run cannot begin while another works in the project.
  function startable(projectId) {
    const run = openRunOf(projectId);
    if (run) return { ok: false, code: "busy", message: `A team is still working in \u{201c}${records.byId("conversations", run.conversation_id)?.title ?? "another chat"}\u{201d}. Pass the change on to it, or stop it first.` };
    const chat = leadChatOf(projectId);
    if (chat && requests.openOf(chat.id)) return { ok: false, code: "busy", message: `An AI is still answering in \u{201c}${LEAD_CHAT}\u{201d}. Wait for it, or stop it first.` };
    return { ok: true };
  }

  // ---- passing on between the two chats (H8, D358) --------------------------------------------
  // The lead said that a question is worth talking through: what the person
  // answers. The message goes to the project's brainstorm as they wrote it.
  function worthOf(messageId) {
    const row = isId(messageId, "msg") ? records.byId("messages", messageId) : null;
    const meta = parsed(row?.meta_json) ?? {};
    if (meta.purpose !== "lead_said" || !meta.worth) throw new InputError("That is not a question for the brainstorm.");
    if (meta.worth.answer) throw new InputError("You answered that already.");
    const conversation = records.byId("conversations", row.conversation_id);
    const asked = db.get("SELECT message_id FROM requests WHERE reply_message_id = ?", row.id);
    const words = asked?.message_id ? (records.byId("messages", asked.message_id)?.body ?? "") : "";
    return { row, meta, conversation, words };
  }
  const WORTH_SAID = { brainstorm: "You took the lead\u{2019}s question to the brainstorm.", build: "You told the lead to just build it.", later: "You left the lead\u{2019}s question for later." };
  const answerWorth = (found, answer) =>
    records.tx(() => {
      records.update("messages", found.row.id, { meta_json: JSON.stringify({ ...found.meta, worth: { ...found.meta.worth, answer } }) });
      records.event({ actor: "person", type: "lead.question_answered", projectId: found.conversation.project_id, conversationId: found.conversation.id, subjectId: found.row.id, summary: WORTH_SAID[answer] });
    });
  function brainstormChat(projectId) {
    const had = brainstormOf(projectId);
    return had ? had.id : createConversation({ projectId, title: BRAINSTORM_LABEL, mode: BRAINSTORM }).id;
  }
  // When the brief a run began with was asked for: what was decided after that
  // is not in it. Where there was no such brief, when the run began.
  function briefedAt(run, projectId) {
    if (db.version < 21) return run.created_at;
    const row = db.get("SELECT q.created_at FROM briefs b JOIN messages m ON m.id = b.message_id JOIN requests r ON r.reply_message_id = m.id JOIN messages q ON q.id = r.message_id WHERE b.project_id = ? AND b.undone_at IS NULL AND b.kept_at <= ? AND json_extract(m.meta_json, '$.brief') IN ('make','update') ORDER BY b.kept_at DESC, b.rowid DESC LIMIT 1", projectId, run.created_at);
    return row?.created_at ?? run.created_at;
  }
  // Decisions of a brainstorm its team was not told yet, and the run they go to.
  function toTell(conversation) {
    const run = conversation.project_id ? openRunOf(conversation.project_id) : null;
    return { run, rows: run ? talks.untold(conversation.id, briefedAt(run, conversation.project_id)) : [] };
  }
  const tellWords = (rows) => `From the brainstorm, I decided:\n${rows.map((row) => `- ${row.question.replace(/[\s:?.]+$/, "")}: ${row.choice || "I took back what I decided; it is open again."}`).join("\n")}`;

  // After the person kept a brief and asked for the lead: a new Team Lead
  // chat in the project, led by Claude on Opus where it is ready, with their
  // first message waiting in its box. Nothing is sent: the person adds what
  // they like and presses Send, which starts the run (D188).
  function leadChatForBrief({ briefId }) {
    const row = isId(briefId, "brf") && db.version >= 21 ? db.get("SELECT * FROM briefs WHERE id = ?", briefId) : null;
    if (!row || row.undone_at) throw new InputError("That brief is not kept.");
    const project = needProject(row.project_id);
    const made = createConversation({ projectId: project.id, title: `Build ${project.name}`, mode: "orchestra" });
    onOpus(made.id);
    saveDraft({ conversationId: made.id, body: leadGoalText(project.name) });
    return { ok: true, conversationId: made.id };
  }
  function onOpus(conversationId) {
    const claude = records.roster(conversationId, "group").find((seat) => requests.adapterFor(records.byId("connections", seat.connection_id) ?? {})?.id === "claude-code");
    if (claude) {
      const connection = records.byId("connections", claude.connection_id);
      const listed = modelChoices(connection, records.connectionModels(), knownAdapters, simulatedAdapters, authOf).filter((choice) => choice.verified).map((choice) => choice.model);
      const opus = listed.find((model) => /^opus$/i.test(model)) ?? listed.find((model) => /opus/i.test(model));
      if (opus && opus !== claude.model) setSeatModel({ conversationId, participantId: claude.id, model: opus });
      if (records.byId("conversations", conversationId).lead_participant_id === null) setLead({ conversationId, participantId: claude.id });
    }
  }

  // An upgrade the lead suggested, started on the person's press (D301): a
  // Team Lead chat in Conclavier's own project, led by Claude where it can,
  // given the suggestion as its goal. Where the goal cannot be sent now, it
  // waits in the chat's box for the person's Send.
  async function startUpgrade({ projectId, what, why, by }) {
    const project = needProject(projectId);
    const made = createConversation({ projectId: project.id, title: short(String(what).split("\n")[0], 80) || "Upgrade Conclavier", mode: "orchestra" });
    const claude = records.roster(made.id, "group").find((seat) => requests.adapterFor(records.byId("connections", seat.connection_id) ?? {})?.id === "claude-code");
    if (claude && records.byId("conversations", made.id).lead_participant_id === null) setLead({ conversationId: made.id, participantId: claude.id });
    const body = `Upgrade Conclavier: ${String(what).trim()}\n\nWhy (${by ?? "the lead"} suggested it): ${String(why).trim()}`;
    const sent = runsEngine ? await runsEngine.submit({ conversationId: made.id, body }) : { ok: false };
    if (!sent?.ok) saveDraft({ conversationId: made.id, body });
    return { ok: true, conversationId: made.id, sent: sent?.ok === true };
  }

  // Your tools (D326), given by the window.
  let yourTools = null;
  const useYourTools = (given) => {
    yourTools = given;
  };
  const needTools = () => {
    if (!yourTools) throw new InputError("Your tools cannot be made in this build.");
    return yourTools;
  };
  const toolSuggestionOf = (id) => {
    const row = isId(id, "tsg") && db.version >= 29 ? db.get("SELECT * FROM tool_suggestions WHERE id = ?", id) : null;
    if (!row) throw new InputError("That suggestion is not on record.");
    return row;
  };
  // The person's Make it on the lead's suggestion of a program of tools: a
  // Team Lead chat in Your tools, led by Claude where it can, with the
  // suggestion waiting in its box for the person's Send. Nothing is sent.
  async function toolChat({ title, body }) {
    const ready = await needTools().ensure({ createProject });
    if (!ready.ok) return ready;
    const made = createConversation({ projectId: ready.projectId, title, mode: "orchestra" });
    const claude = records.roster(made.id, "group").find((seat) => requests.adapterFor(records.byId("connections", seat.connection_id) ?? {})?.id === "claude-code");
    if (claude && records.byId("conversations", made.id).lead_participant_id === null) setLead({ conversationId: made.id, participantId: claude.id });
    saveDraft({ conversationId: made.id, body });
    return { ok: true, conversationId: made.id, projectId: ready.projectId };
  }
  // The person's own start, from Services (D326): the same chat, with their goal to write.
  const startToolChat = () => toolChat({ title: "A new program of tools", body: "Make a program of tools: " });
  async function makeTool({ suggestionId }) {
    const row = toolSuggestionOf(suggestionId);
    if (row.state !== "waiting") return { ok: false, code: "already_decided", message: "That suggestion was already decided." };
    const ready = await toolChat({ title: `Make ${row.name}`, body: `Make a program of tools, ${row.name}: ${row.does}\n\nWhy (${row.by_label} suggested it): ${row.why}` });
    if (!ready.ok) return ready;
    const made = { id: ready.conversationId };
    records.tx(() => {
      records.update("tool_suggestions", row.id, { state: "made", made_in: made.id, decided_at: records.iso() });
      records.event({ type: "tool.suggestion_made", runId: row.run_id, conversationId: made.id, projectId: ready.projectId, subjectId: row.id, summary: `You asked for ${row.name}: a Team Lead chat in Your tools has it in its box.`, data: { name: row.name } });
    });
    return { ok: true, conversationId: made.id, projectId: ready.projectId };
  }
  function dismissToolSuggestion({ suggestionId }) {
    const row = toolSuggestionOf(suggestionId);
    if (row.state !== "waiting") return { ok: true, changed: false };
    records.tx(() => {
      records.update("tool_suggestions", row.id, { state: "dismissed", decided_at: records.iso() });
      records.event({ type: "tool.suggestion_dismissed", runId: row.run_id, subjectId: row.id, summary: `You left ${row.by_label}\u{2019}s suggestion of ${row.name}. It is not suggested again.`, data: { name: row.name } });
    });
    return { ok: true, changed: true };
  }

  // A seat taken out of a group chat, put back (an undo, H6).
  function seatBack({ conversationId, participantId }) {
    const conversation = needConversation(conversationId);
    const seat = need("participants", participantId, "par", "participant");
    if (seat.conversation_id !== conversation.id || seat.mode !== "group") throw new InputError("That seat is not in this chat.");
    if (!seat.removed_at) return { ok: true, changed: false };
    records.tx(() => {
      records.update("participants", seat.id, { removed_at: null, updated_at: records.iso() });
      records.event({ type: "team.updated", projectId: conversation.project_id, conversationId: conversation.id, summary: `${seat.role_label} is back in this chat\u{2019}s team.`, data: { mode: "group", participantId: seat.id } });
    });
    return { ok: true, changed: true };
  }

  // What the AIs of a run may do, as the person set it (Settings, The lead).
  const leadPolicy = () => readPolicy(records.setting("lead_policy"));

  // Real projects (H5): the copies part, given by the window once it exists.
  let copies = null;
  const useCopies = (given) => {
    copies = given;
  };
  // One folder for every AI (H8, D349), given by the window.
  let folders = null;
  let library = null;
  const useLibrary = (given) => {
    library = given;
  };
  const useFolders = (given) => {
    folders = given;
  };
  // The files of requests that ended with no answer: shown under the message.
  const filesLeft = (messageId) =>
    db
      .all("SELECT id FROM requests WHERE message_id = ? AND reply_message_id IS NULL AND run_id IS NULL AND ended_at IS NOT NULL ORDER BY created_at, rowid", messageId)
      .map(({ id }) => ({ requestId: id, who: db.get("SELECT who FROM file_changes WHERE request_id = ? LIMIT 1", id)?.who ?? "", files: folders.changesOf(id) }))
      .filter((one) => one.files !== null);
  // The lead's runs (H4), for what a working step has done so far (D227).
  let runsEngine = null;
  const useRuns = (given) => {
    runsEngine = given;
  };
  // Conclavier upgrading itself (H7, D301), given by the window.
  let upgrade = null;
  let updates = null;
  const useUpdates = (given) => {
    updates = given;
  };
  const useUpgrade = (given) => {
    upgrade = given;
  };

  // ---- your Claude Code chats (H6, D216 to D223) ------------------------------------
  // Given by the window, with Claude Code's folder and this app's own for the copies.
  let claudeCode = null;
  function useClaudeCodeImport({ root, store, log = () => {} }) {
    claudeCode = createClaudeCodeImport({ db, records, root, store, log, now, ops: { newProject: importProject, newConversation: importConversation, linkFolder: async (projectId, path) => (copies ? copies.link({ projectId, path }) : null) } });
    return claudeCode;
  }
  // A project made for a folder's chats. What is open stays open.
  function importProject({ name, why = null }) {
    const id = newId("prj");
    const at = records.iso();
    records.tx(() => {
      records.insert("projects", { id, name: line(name, { field: "The project's name", max: LIMITS.name }), origin: "local", position: records.nextProjectPosition(), created_at: at, updated_at: at });
      records.event({ type: "project.created", actor: "app", projectId: id, subjectId: id, summary: why ? `Project \u{201c}${name}\u{201d} was made for ${why}.` : `Project \u{201c}${name}\u{201d} was made for your Claude Code chats of that folder.` });
    });
    return id;
  }
  // Many chats come in at once: which AI is usual is asked once for those of
  // one go, not from every chat again for each (D362).
  let usualNow = null;
  function usualOnce(projectId) {
    if (!usualNow) {
      usualNow = new Map();
      setImmediate(() => (usualNow = null));
    }
    if (!usualNow.has(projectId)) usualNow.set(projectId, usualChat(projectId));
    return usualNow.get(projectId);
  }
  // A chat brought in: the person's own from now on, a direct chat with the
  // project's AI, Claude first where it is ready. What is open stays open.
  function importConversation({ projectId, title, at, provenanceId }) {
    const id = newId("cnv");
    const stamp = records.iso();
    records.tx(() => {
      records.insert("conversations", { id, project_id: projectId, title, mode: "direct", origin: "local", provenance_id: provenanceId, created_at: at, updated_at: at });
      for (const each of MODES) seatRows(id, each, startingRoster(each), "local", stamp);
      const ready = readyChats(projectId)[0] ?? null;
      const usual = ready ? null : usualOnce(projectId);
      if (ready) db.run("UPDATE participants SET connection_id = ?, provider = ?, model = ?, model_source = 'adapter_catalog', effort = NULL, updated_at = ? WHERE conversation_id = ? AND mode = 'direct' AND role = 'assistant' AND removed_at IS NULL", ready.connection.id, ready.connection.provider, ready.model, stamp, id);
      else if (usual) db.run("UPDATE participants SET connection_id = ?, provider = ?, model = ?, model_source = 'adapter_catalog', effort = ?, updated_at = ? WHERE conversation_id = ? AND mode = 'direct' AND role = 'assistant' AND removed_at IS NULL", usual.connection_id, usual.provider, usual.model, usual.effort, stamp, id);
    });
    return id;
  }
  const needImport = () => {
    if (!claudeCode) throw new InputError("Claude Code chats are not part of this build.");
    return claudeCode;
  };
  const claudeCodeStatus = () => (claudeCode ? claudeCode.status() : null);
  function claudeCodePreview() {
    return { ok: true, ...needImport().preview() };
  }
  // On the person's press only: the first time, and "Bring in new ones now".
  function importClaudeCode() {
    const started = needImport().start("press");
    return started.ok ? { ok: true } : started;
  }
  // Update from your other apps (D304, D307): on the person's press, Claude
  // Code's new or grown chats (once they were brought in before) and the
  // memories, with Conclavier's own new notes checked the same way.
  function updateOwnSetup() {
    let chats = null;
    if (claudeCode && claudeCode.status().state !== "never") chats = claudeCode.start("press");
    // Codex's chats too, once the person brought them in.
    if (records.setting("codex_sessions_pressed", null) !== null) bringInCodexChats();
    const memories = memoryImports.bringIn();
    return { ok: true, chats: chats?.ok === true, memories: memories.ok === true };
  }
  function claudeCodeNotNow() {
    needImport();
    records.setSetting("claude_code_offer", "dismissed");
    return { ok: true };
  }
  function importedPart({ id }) {
    if (!isId(id, "prt")) throw new InputError("That part does not exist.");
    const part = needImport().partText(id);
    if (!part) throw new InputError("That part does not exist.");
    return { ok: true, ...part };
  }
  function importedHelper({ id }) {
    if (!isId(id, "prt")) throw new InputError("That helper does not exist.");
    const row = db.get("SELECT message_id FROM import_parts WHERE id = ? AND kind = 'helper'", id);
    if (!row) throw new InputError("That helper does not exist.");
    return { ok: true, parts: needImport().partsOf(row.message_id, id, assetById) };
  }
  // The file a chat came from, for the shell to show in the file manager:
  // Claude Code's own, while it is there, else the copy kept here.
  function importedOriginal({ conversationId }) {
    const origin = isId(conversationId, "cnv") ? needImport().originOf(conversationId) : null;
    if (!origin) throw new InputError("That chat did not come from Claude Code.");
    return origin.original ?? origin.copy;
  }
  function folderView(projectId) {
    const row = db.get("SELECT * FROM project_folders WHERE project_id = ?", projectId);
    if (!row) return null;
    const kept = db.get("SELECT count(*) AS n FROM copies WHERE project_id = ? AND state NOT IN ('removed','making')", projectId)?.n ?? 0;
    return { path: row.path, name: row.path.split(/[\\/]/).filter(Boolean).pop() ?? row.path, ready: row.ready_command, readyDir: row.ready_dir, check: row.check_command, checkDir: row.check_dir, rules: readRules(row), copies: kept, self: Boolean(copies?.isSelf(row)) };
  }
  function judgeChoices() {
    return chatAdapters.map((adapter) => {
      const found = requests.judgeConnection(null, adapter.id);
      return { adapter: adapter.id, label: adapter.describes.label, connected: Boolean(found.connection), models: found.connection ? requests.listedModels(found.connection.id) : [] };
    });
  }
  function changeLeadPolicy({ change }) {
    let next;
    try {
      next = changePolicy(records.setting("lead_policy"), change);
    } catch (error) {
      throw new InputError(error.message);
    }
    records.tx(() => {
      records.setSetting("lead_policy", next);
      const words = change?.outside !== undefined ? `files outside the run\u{2019}s folder: ${next.outside === "ask" ? "ask you" : "never"}` : change?.tool ? `${chatAdapters.find((adapter) => adapter.id === change.tool.adapter)?.describes.label ?? change.tool.adapter} ${change.tool.tool}: ${change.tool.on ? "on" : "off"}` : change?.pickModels !== undefined ? `the lead chooses each step\u{2019}s model and effort: ${next.pickModels ? "on" : "off"}` : change?.keepAwake !== undefined ? `keep the computer awake: ${next.keepAwake ? "on" : "off"}` : change?.length !== undefined ? (next.limits.open ? "a run goes on until it\u{2019}s done" : `a run may go on for ${next.limits.minutes} minutes`) : change?.keep !== undefined ? `the share of each AI\u{2019}s week kept for you: ${Math.round(next.keep * 100)}%` : change?.judges !== undefined ? (next.judges.on && next.judges.list.length ? `judges check the finished work: ${next.judges.list.map((judge) => `${chatAdapters.find((adapter) => adapter.id === judge.adapter)?.describes.label ?? judge.adapter}${judge.model ? ` ${judge.model}` : ""}${judge.effort ? ` (${judge.effort})` : ""}`).join(", ")}` : "judges check the finished work: off") : `${change?.limit?.key}: ${change?.limit?.value}`;
      records.event({ type: "settings.lead_changed", summary: `You changed what the lead\u{2019}s team may do: ${words}. It applies from the next run.`, data: { change } });
    });
    return { ok: true };
  }

  // The folder a run worked in, for the person's own press on "Open folder".
  function runFolder({ runId }) {
    const run = isId(runId, "run") ? db.get("SELECT folder, origin, conversation_id FROM runs WHERE id = ?", runId) : null;
    if (!run || run.origin !== "local") return null;
    // Without a copy a run works in its project's or its chat's folder, which
    // may have been renamed since (D349).
    const inPlace = folders && run.folder && !db.get("SELECT 1 AS n FROM copies WHERE run_id = ? OR id = (SELECT copy_id FROM runs WHERE id = ?)", runId, runId) && folders.changesOfRun(runId) ? folders.pathFor(records.byId("conversations", run.conversation_id)) : null;
    return inPlace ?? run.folder;
  }

  // What a request was given, for the drawer "What it was given".
  function givenTo({ requestId }) {
    return requests.givenOf(requestId);
  }

  function renameConversation({ id, title, topic = undefined }) {
    const conversation = needConversation(id);
    const cleanTitle = line(title, { field: "The conversation's title", max: LIMITS.title });
    const cleanTopic = topic === undefined ? conversation.topic : line(topic, { field: "The topic", max: LIMITS.topic, required: false });
    if (cleanTitle === conversation.title && cleanTopic === conversation.topic) return { id, changed: false };
    records.tx(() => {
      records.update("conversations", id, { title: cleanTitle, topic: cleanTopic, updated_at: records.iso() });
      records.event({
        type: "conversation.renamed",
        projectId: conversation.project_id,
        conversationId: id,
        subjectId: id,
        summary:
          cleanTitle === conversation.title
            ? `The topic of \u{201c}${cleanTitle}\u{201d} was changed.`
            : `Conversation \u{201c}${conversation.title}\u{201d} was renamed to \u{201c}${cleanTitle}\u{201d}.`,
        data: { from: { title: conversation.title, topic: conversation.topic }, to: { title: cleanTitle, topic: cleanTopic } },
      });
    });
    return { id, changed: true, ...(cleanTitle !== conversation.title ? folderSaid(folders?.renamed({ conversationId: id })) : {}) };
  }

  function openConversation({ id }) {
    const conversation = needConversation(id);
    records.tx(() => {
      records.setSetting("selected_project_id", conversation.project_id);
      records.setSetting("selected_conversation_id", conversation.id);
      records.update("conversations", conversation.id, { last_opened_at: records.iso() });
    });
    return { id };
  }

  // Moving a conversation takes its files with it.
  function moveConversation({ id, projectId }) {
    const conversation = needConversation(id);
    const target = projectId === null ? null : needProject(projectId);
    if ((target?.id ?? null) === conversation.project_id) return { id, changed: false };
    if (conversation.origin === "fixture") throw new InputError("A sample conversation stays in the sample workspace.");
    if (target?.origin === "fixture") throw new InputError("The sample workspace is kept apart from your own. A conversation of yours cannot be moved into a sample project.");
    records.tx(() => {
      const at = records.iso();
      records.update("conversations", id, { project_id: target?.id ?? null, updated_at: at });
      db.run("UPDATE assets SET project_id = ?, updated_at = ? WHERE conversation_id = ?", target?.id ?? null, at, id);
      if (records.setting("selected_conversation_id") === id) records.setSetting("selected_project_id", target?.id ?? null);
      records.event({
        type: "conversation.moved",
        projectId: target?.id ?? null,
        conversationId: id,
        subjectId: id,
        summary: `Conversation \u{201c}${conversation.title}\u{201d} was moved to ${target ? `project \u{201c}${target.name}\u{201d}` : "no project"}.`,
        data: { from: conversation.project_id, to: target?.id ?? null },
      });
    });
    // Its folder goes with it into the project (D349).
    if (target && folders) folders.movedInto({ conversationId: id, projectId: target.id }).catch((error) => folders.log(`a chat's files could not go with it: ${error?.message ?? error}`));
    return { id, changed: true };
  }

  // Archived, a conversation leaves the lists and keeps everything it holds.
  function archiveConversation({ id, archived }) {
    const conversation = needConversation(id);
    const want = flag(archived, "Archived");
    if (want === (conversation.archived_at !== null)) return { id, changed: false };
    if (want) nothingWorks(conversation.title, { conversationId: id });
    records.tx(() => {
      const at = records.iso();
      records.update("conversations", id, { archived_at: want ? at : null, updated_at: at });
      if (want && records.setting("selected_conversation_id") === id) records.setSetting("selected_conversation_id", null);
      records.event({ type: want ? "conversation.archived" : "conversation.restored", projectId: conversation.project_id, conversationId: id, subjectId: id, summary: `Conversation \u{201c}${conversation.title}\u{201d} was ${want ? "archived" : "restored"}.` });
    });
    return { id, changed: true };
  }

  function setMode({ id, mode }) {
    const conversation = needConversation(id);
    const brainstorm = mode === BRAINSTORM;
    if (brainstorm && conversation.origin === "fixture") throw new InputError("The sample conversations send nothing.");
    const chosen = brainstorm ? "group" : oneOf(mode, MODES, "The mode");
    const before = kindOfChat(conversation);
    if ((brainstorm ? BRAINSTORM : chosen) === before) return { id, changed: false };
    if (talks.going(id)) return { id, changed: false, ok: false, code: "busy", message: "The AIs are still talking. Stop them first." };
    // The team's Pause and Stop, and the lead's ear, are a team lead chat's (D372).
    if (db.get(`SELECT id FROM runs WHERE conversation_id = ? AND origin = 'local' AND status IN ${OPEN_RUNS} LIMIT 1`, id)) return { id, changed: false, ok: false, code: "busy", message: "The team is still working here. Stop it first, or start another chat." };
    records.tx(() => {
      records.update("conversations", id, { mode: chosen, ...(chosen === "group" ? { brainstorm: brainstorm ? 1 : 0 } : {}), updated_at: records.iso() });
      const asBrainstorm = brainstorm ? brainstormers(conversation.project_id ?? null) : [];
      if (brainstorm && !teamCanRun(id)) seatTeam(id, asBrainstorm, records.iso());
      else if (brainstorm) reseat(conversation, asBrainstorm);
      // A team lead needs a team: the AIs that are ready, where the chat has none yet.
      if (chosen === "orchestra" && conversation.origin === "local") {
        const asTeam = leadTeam(readyChats(conversation.project_id ?? null));
        if (!teamCanRun(id)) seatTeam(id, asTeam, records.iso());
        else reseat(conversation, asTeam);
      }
      records.setSetting("last_mode", chosen);
      records.event({ type: "conversation.mode_changed", projectId: conversation.project_id, conversationId: id, subjectId: id, summary: `Mode changed from ${kindLabel(before)} to ${kindLabel(brainstorm ? BRAINSTORM : chosen)}.`, data: { from: conversation.mode, to: chosen } });
    });
    return { id, changed: true };
  }

  // ---- messages ------------------------------------------------------------------
  // The message is saved on this computer. It is not sent anywhere: there is
  // nothing to send it to, and no reply is made up for it.
  function addMessage({ conversationId, body }) {
    const conversation = needConversation(conversationId);
    const attached = records.assetsOfDraft(conversation.id);
    const text = block(body, { field: "The message", max: LIMITS.body, required: attached.length === 0 });
    const id = newId("msg");
    records.tx(() => {
      const at = records.iso();
      records.insert("messages", { id, conversation_id: conversation.id, seq: records.nextSeq(conversation.id), author_kind: "person", author_label: "You", body: text, delivery: "local_only", origin: "local", created_at: at });
      attached.forEach((asset, position) => records.insert("message_assets", { message_id: id, asset_id: asset.id, position }));
      db.run("DELETE FROM draft_assets WHERE conversation_id = ?", conversation.id);
      db.run("DELETE FROM drafts WHERE conversation_id = ?", conversation.id);
      records.update("conversations", conversation.id, { updated_at: at });
      records.event({
        type: "message.added",
        projectId: conversation.project_id,
        conversationId: conversation.id,
        subjectId: id,
        summary: `You wrote a message${attached.length ? ` with ${attached.length} file${attached.length === 1 ? "" : "s"}` : ""}. It was saved on this computer and not sent to any AI.`,
        data: { characters: text.length, files: attached.map((asset) => asset.id) },
      });
    });
    return { id };
  }

  function saveDraft({ conversationId, body }) {
    const conversation = needConversation(conversationId);
    const text = block(body, { field: "The draft", max: LIMITS.body, required: false });
    records.tx(() => {
      if (text === "") db.run("DELETE FROM drafts WHERE conversation_id = ?", conversation.id);
      else db.run("INSERT INTO drafts (conversation_id, body, updated_at) VALUES (?, ?, ?) ON CONFLICT (conversation_id) DO UPDATE SET body = excluded.body, updated_at = excluded.updated_at", conversation.id, text, records.iso());
    });
    return { saved: true };
  }

  // Whether something is being written in a chat, words or files.
  const hasDraft = (conversationId) => (db.get("SELECT body FROM drafts WHERE conversation_id = ?", conversationId)?.body ?? "").trim() !== "" || records.assetsOfDraft(conversationId).length > 0;

  // Finding a chat (H6 polish): by its title or by words in its messages,
  // the person's own chats only, the sample left out, newest first. What
  // comes back is where, and a short piece around the words; nothing else.
  function searchChats({ text }) {
    const words = typeof text === "string" ? text.trim().slice(0, 200) : "";
    if (words.length < 2) return { found: [] };
    // Case, accents and the Turkish I read as in the notes' search (D362).
    const folded = foldText(words);
    if (folded === "") return { found: [] };
    const rows = db.all(
      `SELECT c.id, c.title, c.archived_at, c.updated_at, p.name AS project
         FROM conversations c LEFT JOIN projects p ON p.id = c.project_id
        WHERE c.origin != 'fixture' AND (p.id IS NULL OR p.origin != 'fixture')
          AND (holds_folded(c.title, ?) = 1 OR EXISTS (SELECT 1 FROM messages m WHERE m.conversation_id = c.id AND holds_folded(m.body, ?) = 1))
        ORDER BY c.updated_at DESC LIMIT 30`,
      folded, folded,
    );
    // Only the words as shown: an AI's [Conclavier changes] lines are not
    // shown in the chat (D229), so they are not shown or found here either.
    const shown = (body) => {
      const match = /(^|\n)[ \t]*(?:\*\*)?\[(?:Conclavier|Hermesona) changes\](?:\*\*)?[ \t]*(\r?\n|$)/.exec(body);
      return match ? body.slice(0, match.index) : body;
    };
    const piece = (body) => {
      if (typeof body !== "string") return null;
      const flat = shown(body).replace(/\s+/g, " ");
      const place = findFolded(flat, folded);
      if (!place) return null;
      const from = Math.max(0, place.from - 50);
      return `${from > 0 ? "\u{2026}" : ""}${flat.slice(from, place.to + 70)}${place.to + 70 < flat.length ? "\u{2026}" : ""}`;
    };
    const found = rows.map((row) => ({ id: row.id, title: row.title, project: row.project ?? null, archived: row.archived_at !== null, at: row.updated_at, piece: db.all("SELECT body FROM messages WHERE conversation_id = ? AND holds_folded(body, ?) = 1 ORDER BY seq DESC LIMIT 5", row.id, folded).map((one) => piece(one.body)).find(Boolean) ?? null }));
    // A chat found only inside change lines is not found.
    return { found: found.filter((row) => row.piece !== null || foldText(row.title).includes(folded)) };
  }

  function earlierMessages({ conversationId, beforeSeq }) {
    const conversation = needConversation(conversationId);
    if (!Number.isInteger(beforeSeq) || beforeSeq < 1) throw new InputError("That is not a place in the conversation.");
    const rows = records.messages(conversation.id, { beforeSeq, limit: PAGE.messages });
    const context = messageContext(conversation, sendView(conversation));
    return { messages: rows.map((row) => messageView(row, context)), hasEarlier: rows.length > 0 && records.firstSeq(conversation.id) < rows[0].seq };
  }

  function earlierEvents({ conversationId = null, projectId = null, beforeId }) {
    if (!Number.isInteger(beforeId) || beforeId < 1) throw new InputError("That is not a place in the ledger.");
    const scope = conversationId ? { conversationId: needConversation(conversationId).id } : { projectId: needProject(projectId).id };
    const rows = records.events({ ...scope, beforeId, limit: PAGE.events + 1 });
    return { events: rows.slice(0, PAGE.events).reverse().map(eventView), hasEarlier: rows.length > PAGE.events };
  }

  // ---- the team --------------------------------------------------------------------
  function cleanSeat(entry, mode, connections) {
    if (entry === null || typeof entry !== "object") throw new InputError("A participant is missing.");
    const role = oneOf(entry.role, rolesOf(mode), "The role");
    const connection = entry.connectionId === null || entry.connectionId === undefined ? null : (connections.find((candidate) => candidate.id === entry.connectionId) ?? null);
    if (entry.connectionId && !connection) throw new InputError("That connection does not exist.");
    const effort = entry.effort === null || entry.effort === undefined || entry.effort === "" ? null : line(entry.effort, { field: "The effort", max: 24 }).toLowerCase();
    if (effort !== null && !/^[a-z0-9][a-z0-9 _-]*$/.test(effort)) throw new InputError("The effort is not a word this app can keep.");
    return {
      id: entry.id ?? null,
      role,
      roleLabel: line(entry.roleLabel, { field: "The role's name", max: LIMITS.label, required: false }) || ROLE_LABEL[role],
      duty: line(entry.duty, { field: "What the role does", max: LIMITS.duty, required: false }),
      connectionId: connection?.id ?? null,
      provider: connection ? connection.provider : line(entry.provider, { field: "The provider", max: LIMITS.label, required: false }),
      model: line(entry.model, { field: "The model", max: LIMITS.model, required: false }),
      effort,
    };
  }

  // Replaces one mode's roster with the list given, as one change. A seat that
  // is no longer in the list is marked as removed, not deleted: messages and
  // the ledger still name it.
  function saveRoster({ conversationId, mode, participants }) {
    const conversation = needConversation(conversationId);
    const chosenMode = oneOf(mode, MODES, "The mode");
    const connections = records.connections();
    const models = records.connectionModels();
    const wanted = list(participants, { field: "The team", max: LIMITS.roster }).map((entry) => cleanSeat(entry, chosenMode, connections));
    const verdict = checkRoster(chosenMode, wanted);
    if (!verdict.ok) throw new InputError(verdict.message);

    const existing = records.roster(conversation.id, chosenMode);
    const existingById = new Map(existing.map((row) => [row.id, row]));
    const seen = new Set();
    for (const seat of wanted) {
      if (seat.id === null) continue;
      if (!existingById.has(seat.id) || seen.has(seat.id)) throw new InputError("A participant in the list is not one of this conversation's.");
      seen.add(seat.id);
    }

    const changes = [];
    const describe = (seat) => `${seat.roleLabel}${seat.model ? ` (${seat.model})` : ""}`;
    const sourceFor = (seat, before) => {
      if (before && before.model === seat.model && before.connection_id === seat.connectionId) return before.model_source;
      const connection = connections.find((candidate) => candidate.id === seat.connectionId);
      const listed = connection ? modelChoices(connection, models, knownAdapters, simulatedAdapters, authOf).find((choice) => choice.model === seat.model) : null;
      return listed?.verified ? "adapter_catalog" : "person_entered";
    };

    records.tx(() => {
      const at = records.iso();
      wanted.forEach((seat, position) => {
        const before = seat.id ? existingById.get(seat.id) : null;
        if (!before) {
          records.insert("participants", {
            id: newId("par"),
            conversation_id: conversation.id,
            mode: chosenMode,
            role: seat.role,
            role_label: seat.roleLabel,
            duty: seat.duty,
            connection_id: seat.connectionId,
            provider: seat.provider,
            model: seat.model,
            model_source: sourceFor(seat, null),
            effort: seat.effort,
            position,
            origin: "local",
            created_at: at,
            updated_at: at,
          });
          changes.push(`added ${describe(seat)}`);
          return;
        }
        const fields = {};
        if (before.role !== seat.role) fields.role = seat.role;
        if (before.role_label !== seat.roleLabel) fields.role_label = seat.roleLabel;
        if (before.duty !== seat.duty) fields.duty = seat.duty;
        if (before.connection_id !== seat.connectionId) fields.connection_id = seat.connectionId;
        if (before.provider !== seat.provider) fields.provider = seat.provider;
        if (before.model !== seat.model) fields.model = seat.model;
        if ((before.effort ?? null) !== seat.effort) fields.effort = seat.effort;
        if (before.position !== position) fields.position = position;
        if (Object.keys(fields).length === 0) return;
        if ("model" in fields || "connection_id" in fields) fields.model_source = sourceFor(seat, before);
        records.update("participants", before.id, { ...fields, updated_at: at });
        const told = [];
        if ("model" in fields) told.push(`model ${before.model || "none"} \u{2192} ${seat.model || "none"}`);
        if ("effort" in fields) told.push(`effort ${before.effort ?? "not set"} \u{2192} ${seat.effort ?? "not set"}`);
        if ("role_label" in fields || "role" in fields) told.push(`role ${before.role_label} \u{2192} ${seat.roleLabel}`);
        if ("connection_id" in fields || "provider" in fields) told.push("connection changed");
        if ("duty" in fields) told.push("description changed");
        if (told.length === 0 && "position" in fields) told.push("moved");
        changes.push(`${before.role_label}: ${told.join(", ")}`);
      });
      for (const row of existing) {
        if (seen.has(row.id)) continue;
        records.update("participants", row.id, { removed_at: at, updated_at: at });
        changes.push(`removed ${row.role_label}${row.model ? ` (${row.model})` : ""}`);
      }
      if (changes.length > 0) {
        records.update("conversations", conversation.id, { updated_at: at });
        records.event({ type: "team.updated", projectId: conversation.project_id, conversationId: conversation.id, summary: short(`Team for ${MODE_LABEL[chosenMode]} changed: ${changes.join("; ")}.`, 400), data: { mode: chosenMode, changes } });
      }
    });
    return { changed: changes.length > 0, changes };
  }

  function applyPreset({ conversationId, presetId }) {
    const conversation = needConversation(conversationId);
    const preset = need("presets", presetId, "pre", "preset");
    if (preset.removed_at) throw new InputError("That preset does not exist.");
    const definition = presetDefinition(preset);
    if (!definition) throw new InputError("That preset cannot be used: its roster is not one its mode can hold.");
    records.tx(() => {
      const at = records.iso();
      db.run("UPDATE participants SET removed_at = ?, updated_at = ? WHERE conversation_id = ? AND mode = ? AND removed_at IS NULL", at, at, conversation.id, preset.mode);
      seatRows(conversation.id, preset.mode, definition, "local", at);
      records.update("conversations", conversation.id, { updated_at: at });
      records.event({ type: "team.preset_applied", projectId: conversation.project_id, conversationId: conversation.id, subjectId: preset.id, summary: `Preset \u{201c}${preset.name}\u{201d} was applied to the ${MODE_LABEL[preset.mode]} team.`, data: { mode: preset.mode } });
    });
    return { mode: preset.mode };
  }

  function savePreset({ conversationId, mode, name }) {
    const conversation = needConversation(conversationId);
    const chosenMode = oneOf(mode, MODES, "The mode");
    const clean = line(name, { field: "The preset's name", max: LIMITS.name });
    const roster = records.roster(conversation.id, chosenMode);
    const id = newId("pre");
    records.tx(() => {
      const at = records.iso();
      const participants = roster.map((row) => ({ role: row.role, roleLabel: row.role_label, duty: row.duty, provider: row.provider, model: row.model, effort: row.effort }));
      records.insert("presets", { id, name: clean, mode: chosenMode, definition_json: JSON.stringify({ participants }), seeded: 0, created_at: at, updated_at: at });
      records.event({ type: "preset.saved", conversationId: conversation.id, projectId: conversation.project_id, subjectId: id, summary: `The ${MODE_LABEL[chosenMode]} team was saved as preset \u{201c}${clean}\u{201d}.` });
    });
    return { id };
  }

  function removePreset({ id }) {
    const preset = need("presets", id, "pre", "preset");
    if (preset.removed_at) return { id, changed: false };
    records.tx(() => {
      const at = records.iso();
      records.update("presets", id, { removed_at: at, updated_at: at });
      records.event({ type: "preset.removed", subjectId: id, summary: `Preset \u{201c}${preset.name}\u{201d} was removed.` });
    });
    return { id, changed: true };
  }

  // ---- connections -----------------------------------------------------------------
  // A connection is described here, not made. Only four things can be written:
  // its name, its provider, the route the person intends, and a note. Whether
  // it was ever reached is not something this function can say.
  //
  // It can unsay it. What an adapter found belongs to the provider and the
  // route that were checked. When either is described differently, the
  // adapter is unbound, what it reached and verified is cleared, and the
  // models it listed are no longer listed: nothing is handed over until an
  // adapter has checked the connection as it is now described. Requests that
  // were made before, and the ledger, stay as they are.
  // Whether an AI is on a plan or on an API key is chosen in Plans and API
  // keys and nowhere else (`paying`, D345), and a key's connection stays that AI's.
  function saveConnection({ id = null, label, provider, route, notes = "" }, { paying = false } = {}) {
    const existing = id === null ? null : need("connections", id, "con", "connection");
    if (existing?.removed_at) throw new InputError("That connection does not exist.");
    const fields = {
      label: line(label, { field: "The connection's name", max: LIMITS.label }),
      provider: line(provider, { field: "The provider", max: LIMITS.label }),
      route: oneOf(route, ROUTES, "The route"),
      notes: block(notes, { field: "The note", max: LIMITS.notes, required: false }),
    };
    const newIdValue = existing ? existing.id : newId("con");
    if (!paying && payable().some((adapter) => adapter.providers.includes(fields.provider.toLowerCase()) || (existing && keys.chosen(existing.id, adapter.id)))) {
      const chosen = existing !== null && payable().some((adapter) => keys.chosen(existing.id, adapter.id));
      if (chosen && !sameText(existing.provider, fields.provider)) throw new InputError("This connection has an API key or a cap of its own, so it stays with its provider. Describe another connection for another provider.");
      if (existing?.route !== fields.route && (fields.route === "api_key" || (chosen && onKey(existing)))) throw new InputError("Choose between your plan and an API key in Settings, Accounts & services, Plans and API keys.");
    }
    // The same provider is the same name whatever its capitals, which is how
    // an adapter is matched to it.
    const redescribed = existing !== null && (!sameText(existing.provider, fields.provider) || existing.route !== fields.route);
    // What is signed in belongs to the provider and route it was signed in for.
    if (redescribed && auth.involved(existing.id)) throw new InputError("Sign out of this connection before describing it as another provider or route.");
    if (redescribed && codingSessionOn(existing.id)) throw new InputError("Close the coding session on this connection before describing it as another provider or route.");
    records.tx(() => {
      const at = records.iso();
      if (existing) {
        const found = Boolean(existing.adapter || existing.discovered_at || existing.authenticated_at || existing.reachable_at || existing.verified_at || existing.last_error);
        const listed = records.count("connection_models", "connection_id = ? AND source = 'adapter_catalog' AND removed_at IS NULL", existing.id);
        const undone = redescribed && (found || listed > 0);
        records.update("connections", existing.id, {
          ...fields,
          ...(redescribed ? { adapter: null, discovered_at: null, authenticated_at: null, reachable_at: null, verified_at: null, last_checked_at: null, last_error: null, capabilities_json: null } : {}),
          updated_at: at,
        });
        db.run("UPDATE participants SET provider = ?, updated_at = ? WHERE connection_id = ? AND removed_at IS NULL", fields.provider, at, existing.id);
        if (redescribed) {
          // What a sign-in before left was the earlier provider's too.
          auth.forget(existing.id);
          // The catalog was the earlier provider's. Its rows are kept, as removed and unverified.
          db.run("UPDATE connection_models SET removed_at = ?, verified_at = NULL WHERE connection_id = ? AND source = 'adapter_catalog' AND removed_at IS NULL", at, existing.id);
          db.run("UPDATE participants SET model_source = 'person_entered', updated_at = ? WHERE connection_id = ? AND model_source = 'adapter_catalog' AND removed_at IS NULL", at, existing.id);
        }
        const name = `Connection \u{201c}${fields.label}\u{201d}`;
        records.event({
          type: "connection.updated",
          subjectId: existing.id,
          summary: undone
            ? `${name} was described again, as ${fields.provider} \u{b7} ${ROUTE_LABEL[fields.route]}. What an adapter had found for it as it was described before no longer applies: it is not connected, the models that were listed for it are no longer listed, and nothing is sent on it until it has been checked again.`
            : found
              ? `${name} was edited. Its provider and route are as they were, and so is what its adapter found.`
              : `${name} was edited. It is not connected.`,
          data: redescribed ? { redescribed: true, from: { provider: existing.provider, route: existing.route }, to: { provider: fields.provider, route: fields.route }, adapterUnbound: existing.adapter ?? null, modelsUnlisted: listed } : null,
        });
      } else {
        records.insert("connections", { id: newIdValue, ...fields, origin: "local", position: records.nextConnectionPosition(), created_at: at, updated_at: at });
        records.event({ type: "connection.created", subjectId: newIdValue, summary: `Connection \u{201c}${fields.label}\u{201d} was described. It is not connected.` });
      }
    });
    return { id: newIdValue };
  }

  function removeConnection({ id }) {
    const connection = need("connections", id, "con", "connection");
    if (connection.removed_at) return { id, changed: false };
    if (auth.involved(connection.id)) throw new InputError("Sign out of this connection before removing it.");
    if (codingSessionOn(connection.id)) throw new InputError("Close the coding session on this connection before removing it.");
    const usedBy = projectsUsing(connection.id);
    if (usedBy.length > 0) throw new InputError(`${usedBy.map((project) => `\u{201c}${project.name}\u{201d}`).join(", ")} ${usedBy.length === 1 ? "uses" : "use"} this account. Choose another account there first.`);
    records.tx(() => {
      const at = records.iso();
      records.update("connections", id, { removed_at: at, updated_at: at });
      // Seats that used it keep their provider's name and lose the link.
      db.run("UPDATE participants SET connection_id = NULL, updated_at = ? WHERE connection_id = ? AND removed_at IS NULL", at, id);
      records.event({ type: "connection.removed", subjectId: id, summary: `Connection \u{201c}${connection.label}\u{201d} was removed.` });
    });
    auth.forget(connection.id);
    if (keys?.hasKey(connection.id)) keys.forget({ ...connection, adapter: payable().find((adapter) => keys.chosen(connection.id, adapter.id))?.id ?? connection.adapter }, connection.label);
    dropKey(connection.id);
    return { id, changed: true };
  }

  // A model name somebody typed, kept as a suggestion. It is not checked.
  // That holds for a name an adapter once listed and no longer does: typed
  // again, it comes back as a name somebody typed, with nothing of what the
  // adapter had said about it. Only the adapter's own list makes it listed.
  function addConnectionModel({ connectionId, model }) {
    const connection = need("connections", connectionId, "con", "connection");
    if (connection.removed_at) throw new InputError("That connection does not exist.");
    const clean = line(model, { field: "The model's name", max: LIMITS.model });
    const found = records.connectionModel(connection.id, clean);
    if (found && !found.removed_at) return { id: found.id, changed: false };
    const id = found?.id ?? newId("mdl");
    records.tx(() => {
      const at = records.iso();
      if (found) records.update("connection_models", found.id, { removed_at: null, source: "person_entered", verified_at: null, efforts_json: null, capabilities_json: null });
      else records.insert("connection_models", { id, connection_id: connection.id, model: clean, source: "person_entered", created_at: at });
      records.event({ type: "connection.model_noted", subjectId: connection.id, summary: `Model name \u{201c}${clean}\u{201d} was noted for \u{201c}${connection.label}\u{201d}. It is not checked against any account.` });
    });
    return { id, changed: true };
  }

  function removeConnectionModel({ id }) {
    const model = need("connection_models", id, "mdl", "model name");
    if (model.removed_at) return { id, changed: false };
    if (model.source !== "person_entered") throw new InputError("A model that a connection listed cannot be removed by hand.");
    records.tx(() => {
      records.update("connection_models", id, { removed_at: records.iso() });
      records.event({ type: "connection.model_removed", subjectId: model.connection_id, summary: `Model name \u{201c}${model.model}\u{201d} was removed.` });
    });
    return { id, changed: true };
  }

  // ---- files -----------------------------------------------------------------------
  // `paths` are files the person chose. Each is read once, to record what it
  // is. One that cannot be read is reported back by name; none is dropped
  // without saying so.
  async function addFiles({ paths, target, conversationId = null, projectId = null }) {
    const where = oneOf(target, ["draft", "library"], "The place");
    const wanted = list(paths, { field: "The files", max: FILES_PER_ACTION });
    const conversation = conversationId === null ? null : needConversation(conversationId);
    const project = conversation ? (conversation.project_id ? needProject(conversation.project_id) : null) : projectId === null ? null : needProject(projectId);
    if (where === "draft" && !conversation) throw new InputError("A file is attached to a conversation.");
    if (!conversation && !project) throw new InputError("A file is kept in a project or in a conversation.");

    const inspected = [];
    const rejected = [];
    for (const path of wanted) {
      if (typeof path !== "string" || path === "") throw new InputError("That is not a file.");
      const found = await inspectFile(path);
      if (found.ok) inspected.push(found);
      else rejected.push({ name: path.split(/[\\/]/).pop(), message: found.message });
    }

    const added = [];
    const skipped = [];
    records.tx(() => {
      const at = records.iso();
      const existing = where === "library" ? records.library({ projectId: project?.id ?? null, conversationId: conversation?.id ?? null }) : [];
      for (const file of inspected) {
        if (existing.some((row) => row.path === file.path && row.sha256 === file.sha256)) {
          skipped.push({ name: file.name, message: "It is already in this library." });
          continue;
        }
        const media = detectMedia(file.name, file.head);
        const id = newId("ast");
        records.insert("assets", {
          id,
          project_id: project?.id ?? null,
          conversation_id: conversation?.id ?? null,
          kind: "attachment",
          display_name: line(file.name, { field: "The file's name", max: 255 }),
          storage: "linked",
          path: file.path,
          media_kind: media.mediaKind,
          mime: media.mime,
          size_bytes: file.size,
          sha256: file.sha256,
          file_mtime_ms: file.mtimeMs,
          status: "available",
          status_checked_at: at,
          origin: "local",
          created_at: at,
          updated_at: at,
        });
        if (where === "draft") records.insert("draft_assets", { conversation_id: conversation.id, asset_id: id, position: records.assetsOfDraft(conversation.id).length });
        records.event({
          type: "asset.linked",
          projectId: project?.id ?? null,
          conversationId: conversation?.id ?? null,
          subjectId: id,
          summary: `File \u{201c}${file.name}\u{201d} (${media.mediaKind}, ${formatBytes(file.size)}) was linked${where === "draft" ? " to the message being written" : " to the library"}. It stays where it is on this computer.`,
          data: { sha256: file.sha256, size: file.size, mediaKind: media.mediaKind },
        });
        added.push(id);
      }
    });
    return { added, rejected, skipped };
  }

  // Looks at linked files again. A change of state is written down, with a
  // line in the ledger; the record of the file is never removed because the
  // file went away.
  async function checkAssets({ ids }) {
    const rows = list(ids, { field: "The files", max: 2_000 }).map((id) => (isId(id, "ast") ? records.byId("assets", id) : null)).filter((row) => row && row.storage === "linked");
    const probed = [];
    for (const row of rows) probed.push([row, await probeFile({ path: row.path, size: row.size_bytes, mtimeMs: row.file_mtime_ms, sha256: row.sha256 })]);
    let changed = 0;
    records.tx(() => {
      const at = records.iso();
      for (const [row, found] of probed) {
        if (found.status === row.status) {
          const fields = { status_checked_at: at };
          // The same content, written again at another time.
          if (found.status === "available" && found.mtimeMs !== row.file_mtime_ms) fields.file_mtime_ms = found.mtimeMs;
          records.update("assets", row.id, fields);
          continue;
        }
        changed += 1;
        const fields = { status: found.status, status_checked_at: at, updated_at: at, missing_since: found.status === "missing" ? (row.missing_since ?? at) : null };
        if (found.status === "available") fields.file_mtime_ms = found.mtimeMs;
        records.update("assets", row.id, fields);
        const said = {
          available: "is available again",
          missing: "is no longer where it was. Its record is kept, and it can be linked again",
          changed: "has changed since it was linked",
          unreadable: "can no longer be read",
        }[found.status];
        records.event({ actor: "app", type: "asset.status_changed", projectId: row.project_id, conversationId: row.conversation_id, subjectId: row.id, summary: `File \u{201c}${row.display_name}\u{201d} ${said}.`, data: { from: row.status, to: found.status } });
      }
    });
    return { checked: rows.length, changed };
  }

  // Points a record at a file again. The same content is accepted as it is.
  //
  // A different file is accepted only when the person says so, and a yes is a
  // yes to one content. Asked without a yes, this function says the file is
  // different and returns the fingerprint of what it read. The yes then has to
  // name that fingerprint (`agreedSha256`), and the file must still have it.
  // If the file has changed in between, nothing is linked and the person has
  // to be asked again, about the file as it now is. A yes that names no
  // fingerprint covers nothing. The ledger keeps both fingerprints.
  async function relinkAsset({ id, path, acceptDifferent = false, agreedSha256 = null }) {
    const asset = needAsset(id);
    if (typeof path !== "string" || path === "") throw new InputError("That is not a file.");
    const found = await inspectFile(path);
    if (!found.ok) return { ok: false, code: found.reason, message: found.message };
    const same = asset.sha256 !== null && found.sha256 === asset.sha256;
    if (!same && asset.sha256 !== null) {
      if (acceptDifferent !== true) {
        return { ok: false, code: "different_content", message: `\u{201c}${found.name}\u{201d} is not the file that was linked: its content is different.`, name: found.name, sizeLabel: formatBytes(found.size), sha256: found.sha256 };
      }
      if (typeof agreedSha256 !== "string" || agreedSha256 !== found.sha256) {
        return {
          ok: false,
          code: "changed_since_asked",
          message: `\u{201c}${found.name}\u{201d} has changed since you were asked about it, so your yes does not cover it. Nothing was linked. Ask again, and you will be asked about the file as it is now.`,
        };
      }
    }
    const media = detectMedia(found.name, found.head);
    records.tx(() => {
      const at = records.iso();
      records.update("assets", asset.id, {
        storage: "linked",
        path: found.path,
        size_bytes: found.size,
        sha256: found.sha256,
        file_mtime_ms: found.mtimeMs,
        media_kind: same ? asset.media_kind : media.mediaKind,
        mime: same ? asset.mime : media.mime,
        status: "available",
        status_checked_at: at,
        missing_since: null,
        updated_at: at,
      });
      records.event({
        type: same ? "asset.relinked" : "asset.replaced",
        projectId: asset.project_id,
        conversationId: asset.conversation_id,
        subjectId: asset.id,
        summary: same ? `File \u{201c}${asset.display_name}\u{201d} was linked again at its new place.` : `File \u{201c}${asset.display_name}\u{201d} was linked to a different file, \u{201c}${found.name}\u{201d}, on your say.`,
        data: { previousSha256: asset.sha256, sha256: found.sha256, previousPath: asset.path },
      });
    });
    return { ok: true, same };
  }

  // Takes a changed file, where it is, as the linked one from now on. It is the
  // same question as linking a different file, and is answered the same way:
  // without `agreedSha256` this says what the file is now, and with it, takes
  // the file only if it still is that.
  async function acceptAssetChange({ id, agreedSha256 = null }) {
    const asset = needAsset(id);
    if (asset.storage !== "linked") throw new InputError("That file has no place on this computer.");
    return relinkAsset({ id: asset.id, path: asset.path, acceptDifferent: agreedSha256 !== null, agreedSha256 });
  }

  // A file can be taken out of the library while no message carries it: one
  // that was sent, one that waits to be sent, or a reply brought in (D362).
  function removeAsset({ id }) {
    const asset = needAsset(id);
    if (records.count("message_assets", "asset_id = ?", asset.id) > 0) throw new InputError("That file is attached to a message, so its record is kept.");
    const waiting = Object.values(records.setting("queued_messages", {}) ?? {}).flat().some((entry) => Array.isArray(entry?.files) && entry.files.includes(asset.id));
    if (waiting) throw new InputError("That file goes with a message that is waiting to be sent. Send, edit or remove that message first.");
    if (db.version >= 10 && records.count("import_parts", "asset_id = ?", asset.id) > 0) throw new InputError("That picture is part of a chat you brought in, so its record is kept.");
    records.tx(() => {
      db.run("DELETE FROM draft_assets WHERE asset_id = ?", asset.id);
      db.run("DELETE FROM assets WHERE id = ?", asset.id);
      records.event({ type: "asset.unlinked", projectId: asset.project_id, conversationId: asset.conversation_id, subjectId: asset.id, summary: `File \u{201c}${asset.display_name}\u{201d} was taken out of the workspace. The file itself was not touched.`, data: { path: asset.path, sha256: asset.sha256 } });
    });
    return { id, changed: true };
  }

  async function assetText({ id }) {
    const asset = needAsset(id);
    if (asset.storage !== "linked" || previewOf(asset.media_kind, asset.mime) !== "text") throw new InputError("That file is not shown as text.");
    try {
      return { ok: true, ...(await readTextPreview(asset.path)) };
    } catch (error) {
      return { ok: false, code: "unreadable", message: error?.code === "ENOENT" ? "The file is no longer where it was." : "The file could not be read." };
    }
  }

  // For the shell, which sends a file's bytes to the page. Only a file the
  // workspace has on record, of a kind it shows, is ever named here.
  function assetFile(id) {
    const asset = isId(id, "ast") ? records.byId("assets", id) : null;
    // A picture of a chat brought in from Claude Code is kept in this app's own folder (H6).
    const kept = asset?.storage === "managed" && asset.origin === "import" && claudeCode !== null && typeof asset.path === "string" && asset.path.startsWith(claudeCode.pictureStore.dir);
    // So is what a service made (H6, Services), and a picture an AI made in a chat.
    const made = ownsMadeFile(asset);
    if (!asset || (asset.storage !== "linked" && !kept && !made)) return null;
    const shown = previewOf(asset.media_kind, asset.mime);
    if (shown === null || shown === "text") return null;
    return { path: asset.path, mime: asset.mime };
  }
  const assetPath = (id) => needAsset(id).path;
  // ---- website tabs an AI of a chat may use (H6, D265) ----------------------------------------
  // Turned on and off only by the person, for one chat; only a website that
  // is a tab of the chat's project.
  const chatSiteState = { sitesInUse: () => [], asks: null };
  // The running app of a run (D285): what the page shows in the chat's App tab.
  let runningAppOf = () => null;
  const useRunningApps = (viewOf) => {
    runningAppOf = (conversationId) => {
      const shown = typeof viewOf === "function" ? viewOf(conversationId) : null;
      if (!shown) return null;
      const picture = shown.picture?.id ? records.byId("assets", shown.picture.id) : null;
      return { ...shown, picture: picture ? { id: picture.id, url: `asset/${picture.id}?v=${(picture.sha256 ?? "").slice(0, 12)}` } : null };
    };
  };
  const useChatSites = ({ sitesInUse, asks }) => {
    chatSiteState.sitesInUse = typeof sitesInUse === "function" ? sitesInUse : () => [];
    chatSiteState.asks = asks ?? null;
  };
  const chatSiteOn = (conversationId, serviceId) => Boolean(db.get("SELECT 1 AS on_ FROM chat_sites WHERE conversation_id = ? AND service_id = ?", conversationId, serviceId));
  function sitesOfChat(conversationId) {
    const conversation = records.byId("conversations", conversationId);
    if (!conversation || !services || !conversation.project_id) return [];
    const tabs = services.tabsOf(conversation.project_id);
    return tabs.filter((site) => chatSiteOn(conversationId, site.id)).map((site) => ({ id: site.id, name: site.name, host: site.host }));
  }
  function setChatSite({ conversationId, serviceId, on }) {
    if (!isId(conversationId, "cnv") || !isId(serviceId, "svc") || typeof on !== "boolean") throw new InputError("That is not a website tab of a chat.");
    const conversation = records.byId("conversations", conversationId);
    if (!conversation || conversation.origin === "fixture") throw new InputError("That chat does not exist.");
    const site = services && conversation.project_id ? services.tabsOf(conversation.project_id).find((one) => one.id === serviceId) : null;
    if (!site) throw new InputError("That website is not a tab of this chat's project.");
    if (chatSiteOn(conversationId, serviceId) === on) return { ok: true };
    records.tx(() => {
      if (on) records.insert("chat_sites", { conversation_id: conversationId, service_id: serviceId, created_at: records.iso() });
      else db.run("DELETE FROM chat_sites WHERE conversation_id = ? AND service_id = ?", conversationId, serviceId);
      records.event({ type: on ? "chat.site_on" : "chat.site_off", projectId: conversation.project_id, conversationId, subjectId: serviceId, summary: on ? `You let the AIs of this chat use the website tab \u{201c}${site.name}\u{201d}. A press that may spend, send, publish or delete asks you first.` : `The AIs of this chat may no longer use the website tab \u{201c}${site.name}\u{201d}.`, data: { serviceId } });
    });
    return { ok: true };
  }

  // A file this app made and keeps in its own folder: a service's take, a
  // download in a website's tab, or a picture an AI made in a chat (H6).
  let ownsChatPicture = () => false;
  const useChatPictures = (owns) => {
    ownsChatPicture = typeof owns === "function" ? owns : () => false;
  };
  const ownsMadeFile = (asset) => Boolean(asset) && ((services !== null && services.ownsFile(asset)) || ownsChatPicture(asset) === true);

  // ---- settings --------------------------------------------------------------------
  const voiceSettingsOf = (settings) => ({
    voiceModel: VOICE_MODELS.some((model) => model.id === settings.voice_model) ? settings.voice_model : null,
    voiceLanguage: VOICE_LANGUAGES.some(([code]) => code === settings.voice_language) ? settings.voice_language : "auto",
    voiceMic: typeof settings.voice_mic === "string" ? settings.voice_mic : null,
  });
  const voiceSettings = () => voiceSettingsOf(records.settings());
  function setSetting({ key, value }) {
    if (key === "theme") records.setSetting("theme", oneOf(value, THEMES, "The theme"));
    else if (key === "reduceMotion") records.setSetting("reduce_motion", flag(value, "Reduce motion"));
    else if (key === "textSize") records.setSetting("text_size", oneOf(value, TEXT_SIZES, "The text size"));
    else if (key === "sendWith") records.setSetting("send_with", oneOf(value, SEND_WITH, "Send with"));
    else if (key === "notify") records.setSetting("notify", flag(value, "Tell me when something is ready"));
    else if (key === "foldList") records.setSetting("fold_list", flag(value, "Fold the list when a page opens"));
    else if (key === "listFolded") records.setSetting("list_folded", flag(value, "Fold the list"));
    else if (key === "answersAs") records.setSetting("answers_as", oneOf(value, ANSWERS_AS, "How answers are shown"));
    else if (key === "claudeCodeAuto") records.setSetting("claude_code_auto", flag(value, "Keep them up to date"));
    else if (key === "tab") records.setSetting("tab", oneOf(value, TABS, "The tab"));
    // Speaking a prompt (H6): which speech model, which language for Whisper, which microphone.
    else if (key === "voiceModel") records.setSetting("voice_model", value === null ? null : oneOf(value, VOICE_MODELS.map((model) => model.id), "The speech model"));
    else if (key === "voiceLanguage") records.setSetting("voice_language", oneOf(value, VOICE_LANGUAGES.map(([code]) => code), "The language"));
    else if (key === "voiceMic") {
      if (value !== null && (typeof value !== "string" || value.length === 0 || value.length > 200)) throw new InputError("That is not a microphone.");
      records.setSetting("voice_mic", value);
    }
    else if (key === "memoryCapture") memory.setCapture(flag(value, "Remember by itself"));
    else if (key === "noteTaker") {
      const chosen = value === null || value === "auto" ? null : oneOf(value, chatAdapters.map((adapter) => adapter.id), "The note-taker");
      records.tx(() => {
        records.setSetting("note_taker", chosen);
        records.event({ type: "memory.note_taker_chosen", summary: chosen ? `You chose ${chatAdapters.find((adapter) => adapter.id === chosen).describes.label} to take notes, with the next AI when it cannot.` : "You left the choice of note-taker to the app." });
      });
    } else throw new InputError("That is not a setting.");
    return { key };
  }
  // For the shell only: where the window was. Never offered to the page.
  const windowBounds = () => records.setting("window_bounds", null);
  const rememberWindowBounds = (bounds) => records.setSetting("window_bounds", bounds);

  // ---- usage -----------------------------------------------------------------------
  // The way an adapter will report usage. A provider's own figures can only
  // come from an adapter that this build contains, and it contains none.
  function recordUsage(observation, { adapter = null } = {}) {
    const verdict = checkObservation(observation);
    if (!verdict.ok) throw new InputError(verdict.message);
    if (observation.origin === "provider_reported" && !knownAdapters.includes(adapter)) {
      throw new InputError(knownAdapters.length === 0 ? "Only a provider's adapter can report a provider's usage, and this version has none." : "Only a provider's adapter can report a provider's usage, and that is not an adapter of this version.");
    }
    // An adapter that makes its answers up has no provider to speak for.
    if (observation.origin === "provider_reported" && simulatedAdapters.includes(adapter)) {
      throw new InputError("A simulated adapter reaches no provider, so it cannot report a provider's usage.");
    }
    if (observation.origin === "fixture") throw new InputError("Sample usage comes only with the sample workspace.");
    const id = newId("use");
    records.tx(() => {
      records.insert("usage_observations", {
        id,
        kind: observation.kind,
        origin: observation.origin,
        certainty: observation.certainty,
        scope: observation.scope,
        project_id: observation.projectId ?? null,
        conversation_id: observation.conversationId ?? null,
        run_id: observation.runId ?? null,
        task_id: observation.taskId ?? null,
        connection_id: observation.connectionId ?? null,
        unit: observation.unit,
        value: observation.value ?? null,
        detail_json: observation.detail ? JSON.stringify(observation.detail) : null,
        source_label: observation.sourceLabel,
        observed_at: observation.observedAt,
        recorded_at: records.iso(),
      });
    });
    return { id };
  }

  // ---- requests to an adapter ---------------------------------------------------------
  let memoryImports = null;
  requests = createRequestBook({ keys, db, records, adapters, recordUsage, authOf, signedIn: (connectionId) => auth?.fresh(connectionId) === true, memory, skills, memoryMore: (ids) => memoryImports?.withMore(ids) ?? new Set(), talks, hereOf: (conversation) => hereOf(conversation) });

  // ---- what a project remembers, and limits (H3) -----------------------------------------
  // A direct chat set to wait for its own AI, or to let another answer in its place.
  function setChatWait({ conversationId, wait }) {
    const conversation = needConversation(conversationId);
    if (conversation.mode !== "direct") throw new InputError("Only a direct chat waits for its AI.");
    const on = flag(wait, "Wait");
    const list = (records.setting("standin_wait", []) ?? []).filter((id) => id !== conversation.id);
    records.tx(() => {
      records.setSetting("standin_wait", on ? [...list, conversation.id] : list);
      records.event({ type: on ? "chat.waits_at_limit" : "chat.stand_in_at_limit", projectId: conversation.project_id, conversationId: conversation.id, summary: on ? "This chat now waits for its AI when its plan\u{2019}s limit is reached." : "When this chat\u{2019}s AI reaches its plan\u{2019}s limit, another AI of yours now answers in its place." });
    });
    return { ok: true, wait: on };
  }
  // The note-taker, which the window starts after each round (memory/taker.mjs).
  const noteTaker = createNoteTaker({ db, records, requests, memory, adapters, recordUsage, keys, log: (message) => console.error(`[conclavier] ${message}`) });
  // Memories brought in from the person's other apps (D305), sorted by the
  // note-taker's AI. Only the app's own start gives the real home folder.
  memoryImports = createMemoryImports({ db, records, home: ownHome, noteTaker, recordUsage, log: (message) => console.error(`[conclavier] ${message}`), ...(memorySources ? { sources: memorySources } : {}) });
  // The exports the person downloads from claude.ai, ChatGPT and the Gemini app (D307).
  const exportImport = createExportImport({ db, records, ops: { newProject: importProject, newConversation: importConversation }, memoryImports, codexHome: ownHome ? join(ownHome, ".codex") : null, log: (message) => console.error(`[conclavier] ${message}`) });
  // Codex Desktop's chats (D309): started on the person's press; the page asks how it stands.
  function bringInCodexChats() {
    if (exportImport.codexPreview().busy) return { ok: true, already: true };
    exportImport.bringInCodex().catch((error) => console.error(`[conclavier] Codex chats: ${error?.message ?? error}`));
    return { ok: true };
  }
  // The whole of a note for read_note: only one the chat is given.
  function readImportedNote(conversationId, noteId) {
    const conversation = records.byId("conversations", conversationId);
    if (!conversation || !memory.notesOf(conversation).some((note) => note.id === noteId)) return { ok: false, text: "That note is not one of this chat\u{2019}s." };
    const found = memoryImports.fullTextOf(noteId);
    return found ? { ok: true, text: found.text } : { ok: false, text: "That note has nothing more to read." };
  }

  // ---- the lead running the app (H6, D229 to D235) ----------------------------------------
  // The changes an AI asks for at the end of its answer, made with the same
  // actions as the person's presses, or asked; and what it is told it may name.
  // The person's services (H6): only where the shell gave their folder; the
  // key's protection, the computer's environment and the network come from
  // the shell too, or from a test's stand-ins.
  const services = serviceParts ? createServiceBook({ db, records, ...serviceParts, log: (message) => console.error(`[conclavier] ${message}`) }) : null;
  // Programs that offer tools (D266), in Services beside them; each its own
  // folder under <data>/programs unless the person chose one, its key in the
  // same vault as the services' keys.
  // The person's own setup of each AI, used live (D304, D305). Only the
  // app's own start (main.mjs) gives the real home folder.
  const ownSetup = createOwnSetupBook({ db, records, home: ownHome });
  const programs = serviceParts ? createProgramBook({ db, records, vault: createKeyVault({ dir: serviceParts.dir, protect: serviceParts.protect ?? null }), dir: serviceParts.programsDir ?? join(dirname(serviceParts.dir), "programs"), envKey: serviceParts.envKey, ...(serviceParts.resolveProgram ? { resolve: serviceParts.resolveProgram } : {}) }) : null;
  const manage = createManager({
    db,
    services,
    programs,
    records,
    memory,
    skills,
    requests,
    copies: () => copies,
    service: { renameConversation, renameProject, moveConversation, archiveConversation, createProject, archiveProject, setMode, joinTeam, leaveTeam, setLead, setSeatModel, seatBack, setProjectAccount, readyChats, setSetting, startUpgrade },
    log: (message) => console.error(`[conclavier] ${message}`),
  });
  requests.useAppBlock((conversationId) => manage.blockFor(conversationId));
  const memoryActions = {
    addNote: ({ conversationId, kind, body, everyProject }) => memory.add({ conversationId, kind, body, everyProject: everyProject === true }),
    changeNote: ({ id, body }) => memory.change({ id, body }),
    pinNote: ({ id, pinned }) => memory.pin({ id, pinned: pinned === true }),
    forgetNote: ({ id, undo }) => memory.forget({ id, undo: undo === true }),
    restoreNote: ({ id }) => memory.restore({ id }),
    markNotesSeen: ({ conversationId }) => memory.markSeen({ conversationId }),
    searchMemory: ({ conversationId, search }) => ({ ok: true, memory: memory.viewOf(conversationId, { search: typeof search === "string" ? search.slice(0, 200) : "" }) }),
  };

  // ---- coding sessions ----------------------------------------------------------------
  // Their records. What runs them is the coding-session host (codex/host.mjs),
  // which is made where Codex's process is (src/shell/window.mjs, and the
  // tests); this build has no Codex runtime, so it is never made by the app.
  const codingBook = createCodingBook({ db, records });
  const kindOf = (connection) => {
    const adapter = requests.adapterFor(connection);
    return adapter ? adapterKind(adapter) : null;
  };
  const codingSessionOn = (connectionId) => db.get("SELECT count(*) AS n FROM coding_sessions WHERE connection_id = ? AND closed_at IS NULL", connectionId).n > 0;
  const coding = {
    book: codingBook,
    // Whether a connection can have a coding session started on it, now.
    readyOf(connectionId) {
      const connection = isId(connectionId, "con") ? records.byId("connections", connectionId) : null;
      if (!connection || connection.removed_at) throw new InputError("That connection does not exist.");
      const adapter = requests.adapterFor(connection);
      if (!adapter || adapterKind(adapter) !== "coding_session") return { ok: false, message: "This connection does not run coding sessions." };
      const status = connectionStatus(connection, knownAdapters, simulatedAdapters, authOf);
      if (!status.ready) return { ok: false, message: `${codingRuntimeStatus(connection, status).reason} No coding session was started.` };
      return { ok: true, connection, adapter };
    },
    // What Codex itself reported about its sign-in while it ran.
    recordAccount(connectionId, report) {
      const connection = records.byId("connections", connectionId);
      const adapter = connection ? requests.adapterFor(connection) : null;
      if (adapter) requests.recordCheck(connection.id, adapter, report);
    },
  };

  // ---- signing in ---------------------------------------------------------------------
  // The auth manager, in the main process. This build has no adapter that
  // signs in, so there is nothing for it to do: every action of it is refused.
  auth = createAuthManager({
    adapters,
    hooks: { connectionOf: requests.connectionOf, adapterFor: requests.adapterFor, recordAuth: requests.recordAuth, busy: requests.busy, connections: () => records.connections() },
    now: () => now().getTime(),
    ...signIn,
  });

  // What the page is told of a connection's sign-in.
  function signInView(connection) {
    const state = authOf(connection);
    if (!state) return null;
    return {
      required: true,
      simulated: state.simulated,
      label: state.label,
      state: state.state,
      checking: state.checking === true,
      useAllowed: state.planUsage === null ? null : state.planUsage === "authorized",
      account: state.account,
      expiresAt: state.expiresAt,
      renewable: state.renewable,
      note: state.outcome?.message ?? null,
      // Credentials are kept only while the app runs, in this version.
      kept: auth.vault.persistent,
    };
  }

  // What the page is told about sending from a conversation. Nothing of the
  // records behind it: only whether, to what, and how much of the app's own
  // budget is used.
  function sendView(conversation) {
    const state = requests.sendState(conversation, limits);
    return {
      available: state.available,
      reason: state.reason,
      simulated: state.simulated,
      // One of the AIs of this build, on the person's own plan: the screen says less of how (D178).
      ...(state.adapter && chatAdapters.some((adapter) => adapter.id === state.adapter.id) ? { chat: true } : {}),
      target: state.target,
      model: state.model,
      budget: state.budget,
      // In a group chat: everyone in it, and whether each can be sent to now.
      ...(state.group ? { members: state.members.map((member) => ({ id: member.seat.id, name: member.name, canRun: member.canRun, why: member.why, backAt: member.backAt ? new Date(member.backAt).toISOString() : null, model: member.seat.model, ai: aiOf(member.seat)?.tone ?? null, avatar: aiOf(member.seat)?.avatar ?? member.name.slice(0, 2) })) } : {}),
    };
  }
  const messageContext = (conversation, send) => ({
    canSend: send.available && requests.openOf(conversation.id) === null,
    latestId: requests.latestOf(conversation.id)?.id ?? null,
    group: conversation.mode === "group",
    latestPersonId: db.get("SELECT id FROM messages WHERE conversation_id = ? AND author_kind = 'person' ORDER BY seq DESC LIMIT 1", conversation.id)?.id ?? null,
    noted: memory.notedIn(conversation.id),
    used: usedIn(conversation.id),
  });

  // ---- delegated work --------------------------------------------------------------
  function taskContext({ taskId }) {
    const task = need("tasks", taskId, "tsk", "task");
    const context = parse(task.context_json, null);
    return {
      id: task.id,
      title: task.title,
      fromLabel: task.from_label,
      toLabel: task.to_label,
      brief: task.brief,
      summary: context?.summary ?? null,
      lines: context ? [["Goal", context.goal], ["Scope", context.scope], ["Acceptance", context.acceptance], ["Reference", (context.references ?? []).join(", ")]].filter(([, text]) => text) : [],
      sample: task.origin === "fixture",
      status: task.status,
    };
  }

  // ---- the sample workspace --------------------------------------------------------
  async function loadSample() {
    if (records.count("projects", "origin = 'fixture'") > 0 || records.count("conversations", "origin = 'fixture'") > 0) {
      return { ok: false, code: "already_loaded", message: "The sample workspace is already here." };
    }
    const files = new Map();
    for (const asset of SAMPLE.assets) {
      const found = await inspectFile(join(fixturesDir, asset.file));
      if (!found.ok) return { ok: false, code: "sample_incomplete", message: `The sample file \u{201c}${asset.file}\u{201d} that comes with the app could not be read. Nothing was added.` };
      files.set(asset.key, found);
    }
    const seedRoster = (mode) => SEED_PRESETS.find((preset) => preset.mode === mode).participants;

    records.tx(() => {
      const at = records.iso();
      const projectIds = {};
      const conversationIds = {};
      const rosters = {};
      const addConversation = (definition, projectId) => {
        const id = newId("cnv");
        records.insert("conversations", { id, project_id: projectId, title: definition.title, topic: definition.topic, mode: definition.mode, origin: "fixture", created_at: at, updated_at: at, last_opened_at: at });
        rosters[definition.key] = {};
        for (const mode of MODES) rosters[definition.key][mode] = seatRows(id, mode, seedRoster(mode), "fixture", at);
        conversationIds[definition.key] = id;
      };
      SAMPLE.projects.forEach((definition) => {
        const id = newId("prj");
        records.insert("projects", { id, name: definition.name, origin: "fixture", position: records.nextProjectPosition(), created_at: at, updated_at: at });
        projectIds[definition.key] = id;
        definition.conversations.forEach((conversation) => addConversation(conversation, id));
      });
      SAMPLE.loose.forEach((conversation) => addConversation(conversation, null));

      const projectOf = (conversationKey) => SAMPLE.projects.find((project) => project.conversations.some((conversation) => conversation.key === conversationKey))?.key ?? null;
      const seat = (conversationKey, name) => {
        if (name === null) return null;
        const [role, index = "0"] = name.split(":");
        return rosters[conversationKey].orchestra.filter((row) => row.role === role)[Number(index)] ?? null;
      };

      // Files first, so that messages can carry them.
      const assetIds = {};
      for (const definition of SAMPLE.assets) {
        const file = files.get(definition.key);
        const media = detectMedia(file.name, file.head);
        const id = newId("ast");
        records.insert("assets", {
          id,
          project_id: projectIds[definition.project] ?? null,
          conversation_id: definition.conversation ? conversationIds[definition.conversation] : null,
          kind: definition.kind,
          display_name: definition.name,
          description: definition.description,
          storage: "linked",
          path: file.path,
          media_kind: media.mediaKind,
          mime: media.mime,
          size_bytes: file.size,
          sha256: file.sha256,
          file_mtime_ms: file.mtimeMs,
          status: "available",
          status_checked_at: at,
          origin: "fixture",
          created_at: at,
          updated_at: at,
        });
        assetIds[definition.key] = id;
      }

      const messageIds = {};
      for (const [conversationKey, messages] of Object.entries(SAMPLE.messages)) {
        const conversationId = conversationIds[conversationKey];
        messages.forEach((definition, index) => {
          const id = newId("msg");
          const author = definition.author === "person" ? null : seat(conversationKey, definition.author);
          records.insert("messages", {
            id,
            conversation_id: conversationId,
            seq: index + 1,
            author_kind: author ? "participant" : "person",
            participant_id: author?.id ?? null,
            author_label: author ? author.role_label : "You",
            model_label: author?.model ?? null,
            body: definition.body,
            meta_json: definition.labels ? JSON.stringify({ labels: definition.labels }) : null,
            delivery: "sample",
            origin: "fixture",
            created_at: at,
          });
          (definition.assets ?? []).forEach((key, position) => records.insert("message_assets", { message_id: id, asset_id: assetIds[key], position }));
          messageIds[`${conversationKey}:${definition.key}`] = id;
        });
      }

      const run = SAMPLE.run;
      const runConversation = conversationIds[run.conversation];
      const runProject = projectIds[projectOf(run.conversation)] ?? null;
      const runId = newId("run");
      records.insert("runs", { id: runId, conversation_id: runConversation, mode: "orchestra", title: run.title, status: "sample", origin: "fixture", created_at: at });
      const taskIds = {};
      run.tasks.forEach((definition, position) => {
        const from = seat(run.conversation, definition.from);
        const to = seat(run.conversation, definition.to);
        const id = newId("tsk");
        const context = definition.context ? { ...definition.context, toDetail: `${to.model}${to.effort ? ` \u{b7} ${capital(to.effort)} effort preset` : ""}` } : null;
        records.insert("tasks", {
          id,
          run_id: runId,
          parent_task_id: definition.parent ? taskIds[definition.parent] : null,
          message_id: definition.message ? messageIds[`${run.conversation}:${definition.message}`] : null,
          from_participant_id: from.id,
          to_participant_id: to.id,
          from_label: from.model,
          to_label: to.model,
          title: definition.title,
          brief: definition.brief,
          context_json: context ? JSON.stringify(context) : null,
          status: "sample",
          position,
          origin: "fixture",
          created_at: at,
        });
        taskIds[definition.key] = id;
      });
      for (const definition of SAMPLE.assets) {
        if (definition.sourceTask) records.update("assets", assetIds[definition.key], { source_task_id: taskIds[definition.sourceTask], source_model: seat(run.conversation, "lead").model });
      }
      for (const definition of run.events) {
        const from = seat(run.conversation, definition.from);
        const to = seat(run.conversation, definition.to);
        const roles = [from?.role, to?.role];
        const edge = !to ? null : roles.includes("lead") && roles.includes("orchestrator") ? "lead-orch" : from.role === "orchestrator" ? "orch-workers" : "lead-workers";
        const summary =
          definition.type === "task.prepared"
            ? definition.detail
            : definition.type === "run.results_returned"
              ? `Results \u{2192} ${to.model} \u{2014} ${definition.detail}`
              : `${from.model} \u{2192} ${to.model} \u{2014} ${definition.detail}`;
        records.event({
          origin: "fixture",
          actor: from.id,
          type: definition.type,
          projectId: runProject,
          conversationId: runConversation,
          runId,
          taskId: taskIds[definition.task],
          summary,
          data: { from: from.id, to: to?.id ?? null, fromLabel: from.model, toLabel: to?.model ?? null, fromRole: from.role, toRole: to?.role ?? null, detail: definition.detail, edge },
        });
      }

      for (const reading of SAMPLE.usage) {
        records.insert("usage_observations", {
          id: newId("use"),
          kind: reading.kind,
          origin: "fixture",
          certainty: "reported",
          scope: reading.scope,
          project_id: projectIds[projectOf(reading.conversation)] ?? null,
          conversation_id: conversationIds[reading.conversation],
          unit: reading.unit,
          value: reading.value,
          source_label: SAMPLE_SOURCE,
          observed_at: at,
          recorded_at: at,
        });
      }

      const open = conversationIds[SAMPLE.open];
      records.setSetting("selected_conversation_id", open);
      records.setSetting("selected_project_id", projectIds[projectOf(SAMPLE.open)] ?? null);
      records.event({ type: "sample.added", summary: "The sample workspace was added. Everything in it is made up and marked as sample." });
    });
    return { ok: true };
  }

  // Takes the sample out again. A sample conversation that holds something
  // the person wrote or attached is kept whole, with its project, and counted.
  function removeSample() {
    const outcome = { removed: 0, kept: 0 };
    records.tx(() => {
      const conversations = db.all("SELECT * FROM conversations WHERE origin = 'fixture'");
      for (const conversation of conversations) {
        const own =
          records.count("messages", "conversation_id = ? AND origin <> 'fixture'", conversation.id) +
          records.count("assets", "conversation_id = ? AND origin <> 'fixture'", conversation.id) +
          records.count("drafts", "conversation_id = ? AND body <> ''", conversation.id) +
          records.count("draft_assets", "conversation_id = ?", conversation.id);
        if (own > 0) {
          outcome.kept += 1;
          continue;
        }
        outcome.removed += 1;
        const id = conversation.id;
        db.run("DELETE FROM usage_observations WHERE conversation_id = ? AND origin = 'fixture'", id);
        db.run("DELETE FROM events WHERE conversation_id = ? AND origin = 'fixture'", id);
        db.run("DELETE FROM message_assets WHERE message_id IN (SELECT id FROM messages WHERE conversation_id = ?)", id);
        db.run("DELETE FROM drafts WHERE conversation_id = ?", id);
        db.run("UPDATE tasks SET parent_task_id = NULL WHERE run_id IN (SELECT id FROM runs WHERE conversation_id = ?)", id);
        db.run("DELETE FROM tasks WHERE run_id IN (SELECT id FROM runs WHERE conversation_id = ?)", id);
        db.run("DELETE FROM runs WHERE conversation_id = ?", id);
        db.run("DELETE FROM messages WHERE conversation_id = ?", id);
        db.run("DELETE FROM participants WHERE conversation_id = ?", id);
        db.run("DELETE FROM assets WHERE conversation_id = ? AND origin = 'fixture'", id);
        db.run("DELETE FROM conversations WHERE id = ?", id);
      }
      // Sample files and projects that nothing uses any more.
      db.run("DELETE FROM assets WHERE origin = 'fixture' AND id NOT IN (SELECT asset_id FROM message_assets) AND (conversation_id IS NULL OR conversation_id NOT IN (SELECT id FROM conversations))");
      db.run("DELETE FROM projects WHERE origin = 'fixture' AND id NOT IN (SELECT project_id FROM conversations WHERE project_id IS NOT NULL) AND id NOT IN (SELECT project_id FROM assets WHERE project_id IS NOT NULL)");
      const selectedConversation = records.setting("selected_conversation_id");
      const selectedProject = records.setting("selected_project_id");
      if (selectedConversation && !records.byId("conversations", selectedConversation)) records.setSetting("selected_conversation_id", null);
      if (selectedProject && !records.byId("projects", selectedProject)) records.setSetting("selected_project_id", null);
      records.event({
        type: "sample.removed",
        summary: `The sample workspace was removed.${outcome.kept > 0 ? ` ${outcome.kept} sample conversation${outcome.kept === 1 ? " was" : "s were"} kept because ${outcome.kept === 1 ? "it holds" : "they hold"} something you wrote or attached.` : ""}`,
        data: outcome,
      });
    });
    return { ok: true, ...outcome };
  }

  return {
    records,
    adapters,
    requests,
    auth,
    coding,
    requestLimits: limits,
    memory,
    noteTaker,
    ...memoryActions,
    setChatWait,
    bootstrap,
    view,
    createProject,
    renameProject,
    selectProject,
    createConversation,
    connectionFor,
    payView,
    payWith,
    useAiKey,
    forgetAiKey,
    setAiCaps,
    accountsView,
    addAccount,
    renameAccount,
    removeAccount,
    setProjectAccount,
    projectAccounts,
    chatWith,
    joinTeam,
    leaveTeam,
    setLead,
    leadPolicy,
    manage,
    services: () => services,
    programs: () => programs,
    ownSetup: () => ownSetup,
    memoryImports: () => memoryImports,
    exportImport: () => exportImport,
    updateOwnSetup,
    bringInCodexChats,
    readImportedNote,
    archiveProject,
    setSeatModel,
    briefAsk,
    talks,
    setDiscuss,
    setBuilders,
    buildersOf: (conversationId) => buildersOf(needConversation(conversationId)),
    // Whose brief a start is for: a draft's message, or a kept brief.
    briefSource({ messageId = null, briefId = null }) {
      const row = messageId ? (isId(messageId, "msg") ? records.byId("messages", messageId) : null) : isId(briefId, "brf") ? records.byId("briefs", briefId) : null;
      if (!row || row.undone_at) throw new InputError("That brief is not there.");
      const conversation = needConversation(row.conversation_id);
      if (!conversation.project_id) throw new InputError("A brief is kept in a project.");
      return { projectId: conversation.project_id, conversationId: conversation.id };
    },
    teamChat,
    startable,
    worthOf,
    answerWorth,
    brainstormChat,
    toTell: (conversationId) => toTell(needConversation(conversationId)),
    tellWords,
    leadGoal: (projectId) => leadGoalText(needProject(projectId).name),
    decidedOf: (conversation) => memory.notesOf(conversation).filter((note) => note.kind === "decided").reverse(),
    // The AIs the person can use in a project, by the names the app shows.
    aisOf: (conversation) => readyChats(conversation?.project_id ?? null).map((one) => one.adapter.describes.label),
    leadChatForBrief,
    changeLeadPolicy,
    runFolder,
    useCopies,
    useFolders,
    folders: () => folders,
    useLibrary,
    library: () => library,
    useYourTools,
    yourTools: () => yourTools,
    makeTool,
    startToolChat,
    dismissToolSuggestion,
    useRuns,
    useUpgrade,
    useUpdates,
    upgrade: () => upgrade,
    copies: () => copies,
    useClaudeCodeImport,
    claudeCode: () => claudeCode,
    claudeCodeStatus,
    claudeCodePreview,
    importClaudeCode,
    claudeCodeNotNow,
    importedPart,
    importedHelper,
    importedOriginal,
    skills,
    givenTo,
    renameConversation,
    openConversation,
    moveConversation,
    archiveConversation,
    setMode,
    addMessage,
    saveDraft,
    hasDraft,
    earlierMessages,
    searchChats,
    queue,
    earlierEvents,
    saveRoster,
    applyPreset,
    savePreset,
    removePreset,
    saveConnection,
    removeConnection,
    addConnectionModel,
    removeConnectionModel,
    addFiles,
    checkAssets,
    relinkAsset,
    acceptAssetChange,
    removeAsset,
    assetText,
    assetFile,
    assetPath,
    ownsMadeFile,
    useChatPictures,
    useChatSites,
    useRunningApps,
    sitesOfChat,
    setChatSite,
    setSetting,
    voiceSettings,
    windowBounds,
    rememberWindowBounds,
    recordUsage,
    taskContext,
    loadSample,
    removeSample,
  };
}
