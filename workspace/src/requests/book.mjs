// The book of requests: every request to an adapter, and what an adapter
// reported about a connection, written to the workspace file.
//
// The request host (host.mjs) runs an adapter and decides nothing about what
// is on record; this file writes, and knows nothing about running. Each
// function here is one transaction together with its line in the ledger, as
// every action of the workspace is.
//
// What this file will not do:
//
//   - It takes nothing from the page but a conversation, a message text, and
//     the id of a request or of a connection. Which adapter, which model,
//     which effort and what is sent are worked out here, from the records.
//   - It never says a request completed unless the caller says the adapter
//     said so, and the file refuses a "completed" without its reply.
//   - It never writes a provider's own usage figure for an adapter that makes
//     its answers up.
//
// No Electron in this file: the tests call it with plain Node.

import { gatherFiles } from "./files.mjs";
import { ADAPTER_KINDS, adapterKind, adapterServes, connectionStatus, describeAssignment, modelChoices } from "../domain/capabilities.mjs";
import { DAY_MS, ENDED_STATES, askedTag, canMove, describeRequest, hasEnded, replyTag } from "../domain/requests.mjs";
import { InputError, LIMITS, block } from "../domain/validate.mjs";
import { isId, newId } from "../store/ids.mjs";
import { parse } from "../store/records.mjs";
import { backAt, isLimitCode, readWindows } from "../domain/limits.mjs";
import { onKey } from "../payment/keys.mjs";
import { headOf, notesText, recapOf, tailOf } from "../domain/memory.mjs";
import { briefBlock } from "../domain/brief.mjs";
import { isNothingNew } from "../domain/brainstorm.mjs";

const refuse = (code, message) => ({ ok: false, code, message });
// The adapter of Claude Code: a chat brought in from Claude Code goes on with it as its own (H6).
const CLAUDE_CODE = "claude-code";
const short = (text, max = 300) => (text.length > max ? `${headOf(text, max - 1)}\u{2026}` : text);
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

// `authOf` says where a connection's sign-in stands now, and `signedIn`
// whether it is signed in, allowed to use and in date at this moment; both
// come from the auth manager (auth/manager.mjs), for a connection whose
// adapter signs in. Without them no such connection is ever ready.
export function createRequestBook({ db, records, adapters, recordUsage, authOf = null, signedIn = () => false, memory = null, skills = null, memoryMore = () => new Set(), keys = null, talks = null, hereOf = () => "" }) {
  // What an AI of a chat may use, and where (chat/tools.mjs, H6): set once by
  // the window, which knows where the app's data is. Without it a chat has no tools.
  let chatWork = () => null;
  const workOfChat = (conversation, adapter) => {
    if (adapter.simulated === true || adapter.kind === "coding_session") return null;
    try {
      return chatWork(conversation.id, adapter.id);
    } catch {
      return null;
    }
  };
  const packedWork = (work) => (work ? { work: Object.freeze({ role: "chat", folder: work.folder, tools: Object.freeze({ ...work.tools }), sites: Object.freeze((work.sites ?? []).map((site) => Object.freeze({ id: site.id, name: site.name }))), programs: Object.freeze((work.programs ?? []).map((program) => Object.freeze({ id: program.id, name: program.name, tools: Object.freeze(program.tools.map((tool) => Object.freeze({ ...tool }))) }))), ...(work.browse === true ? { browse: true } : {}), ...(work.place ? { place: Object.freeze({ kind: work.place.kind, name: work.place.name }) } : {}), ...(work.shared === true ? { shared: true } : {}), ...(work.gone === true ? { gone: true } : {}), ...(work.notes === true ? { notes: true } : {}), ...(work.library === true ? { library: true } : {}), ...(typeof work.ownRules === "string" ? { ownRules: work.ownRules } : {}), ...(Array.isArray(work.skills) && work.skills.length ? { skills: Object.freeze(work.skills.map((skill) => Object.freeze({ name: skill.name, description: skill.description }))) } : {}), ...(work.project ? { project: Object.freeze({ ...work.project, protected: Object.freeze([...work.project.protected]) }) } : {}) }) } : {});
  // What the AI answering the person may change in the app, and what became
  // of its last changes (H6, manage/manager.mjs): given by the service.
  let appBlock = null;
  const useAppBlock = (fn) => {
    appBlock = typeof fn === "function" ? fn : null;
  };
  for (const adapter of adapters) {
    if (!ADAPTER_KINDS.includes(adapterKind(adapter))) throw new Error(`The adapter "${adapter.id}" says it runs "${adapter.kind}", which is not a thing an adapter runs.`);
  }
  const needsSignIn = (adapter) => adapter?.auth !== undefined && adapter?.auth !== null;
  const knownAdapters = adapters.map((adapter) => adapter.id);
  const simulatedAdapters = adapters.filter((adapter) => adapter.simulated === true).map((adapter) => adapter.id);
  const adapterById = (id) => adapters.find((adapter) => adapter.id === id) ?? null;
  const adapterName = (adapter) => (adapter.simulated === true ? "the simulated adapter" : `the adapter \u{201c}${adapter.label ?? adapter.id}\u{201d}`);

  const byId = (id) => (isId(id, "req") ? (db.get("SELECT * FROM requests WHERE id = ?", id) ?? null) : null);
  const need = (id) => {
    const request = byId(id);
    if (!request) throw new InputError("That request does not exist.");
    return request;
  };
  const openOf = (conversationId) => db.get("SELECT * FROM requests WHERE conversation_id = ? AND ended_at IS NULL", conversationId) ?? null;
  const latestOf = (conversationId) => db.get("SELECT * FROM requests WHERE conversation_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1", conversationId) ?? null;
  const askedBy = (messageId) => db.all("SELECT * FROM requests WHERE message_id = ? ORDER BY created_at, rowid", messageId);
  const replyOf = (messageId) => db.get("SELECT * FROM requests WHERE reply_message_id = ?", messageId) ?? null;
  const open = () => db.all("SELECT * FROM requests WHERE ended_at IS NULL ORDER BY created_at, rowid");
  // The lead's planning and checking turns: records of a run, not of the chat.
  // A judge's answer (D310) is shown on its card, not in the chat.
  const isJudgeSeat = (participantId) => Boolean(participantId) && db.get("SELECT duty FROM participants WHERE id = ?", participantId)?.duty === "judge";
  const isInternal = (request) => request?.purpose === "lead_plan" || request?.purpose === "lead_check" || isJudgeSeat(request?.participant_id);
  // A message of the lead's that is a record of its run, not a message of
  // the chat: its plan or its check. A plain answer of the lead's is shown.
  const isInternalRow = (row) => {
    try {
      return JSON.parse(row.meta_json ?? "{}")?.internal === true;
    } catch {
      return false;
    }
  };

  // ---- the connection, as an adapter found it ------------------------------------
  // The adapter of this build that can reach a connection: the one it was
  // bound to before, while that one still serves the provider and route the
  // connection names now, or else the one that does. Never one the page
  // named, and never one that was bound to an earlier description.
  function adapterFor(connection) {
    const bound = connection.adapter ? adapterById(connection.adapter) : null;
    if (bound && adapterServes(bound, connection)) return accountAdapter(bound, connection);
    const serving = adapters.filter((adapter) => adapterServes(adapter, connection));
    return serving.length === 1 ? accountAdapter(serving[0], connection) : null;
  }

  // ---- several accounts of one AI (H6, D209 to D215) ---------------------------------
  // An adapter that keeps accounts apart gives the one for the connection's
  // folder, from the app's own record. A connection without a folder is the
  // program's usual account.
  // A connection the person put on an API key (D345) is reached by the
  // adapter of that AI made for it, with that key and nothing of the plan.
  function accountAdapter(adapter, connection) {
    if (adapter && onKey(connection)) {
      if (connection.account_dir || !keys) return null;
      // One that was only described as an API was never put on a key.
      if (typeof adapter.forKey === "function") return keys.chosen(connection.id, adapter.id) ? adapter.forKey(keys.accessOf(connection.id, adapter.id)) : null;
    }
    if (!adapter || adapter.accounts !== true || typeof adapter.forAccount !== "function") return adapter;
    return adapter.forAccount(connection?.account_dir ?? null);
  }
  // A workspace file from before step 9 has no project accounts (tests open such files).
  const accountsKept = () => typeof db.version !== "number" || db.version >= 9;
  // The accounts of an AI, the usual one first.
  const accountsOf = (adapterId) => {
    const list = records.connections().filter((connection) => connection.adapter === adapterId);
    return [...list.filter((connection) => !connection.account_dir), ...list.filter((connection) => connection.account_dir)];
  };
  // The account of an AI a project uses: the one the person chose for it,
  // else the usual one. Outside a project, the usual one.
  function accountOf(projectId, adapterId) {
    const list = accountsOf(adapterId);
    const chosen = projectId && accountsKept() ? db.get("SELECT connection_id FROM project_accounts WHERE project_id = ? AND adapter = ?", projectId, adapterId) : null;
    // A chosen account that is gone is nobody: never the usual one in its place.
    if (chosen) return list.find((connection) => connection.id === chosen.connection_id) ?? null;
    return list.find((connection) => !connection.account_dir) ?? null;
  }
  const accountName = (connection) => connection?.account_name || "your usual";
  // Whether an adapter is one of an AI with several accounts. Asked of the
  // adapter of this build by its id: an account's own adapter is a copy of
  // it for one folder, and does not say so itself.
  const hasAccounts = (adapter) => Boolean(adapter?.id) && adapterById(adapter.id)?.accounts === true;
  // Why a seat on this connection may not be handed this conversation's
  // messages, or null: an AI with several accounts is reached in a project
  // only on the account the project uses.
  function accountProblem(conversation, connection, adapter) {
    if (!hasAccounts(adapter) || !connection) return null;
    const mine = accountOf(conversation.project_id ?? null, adapter.id);
    if (mine && mine.id === connection.id) return null;
    const label = adapter.describes?.label ?? adapter.id;
    return `This chat uses ${label} on ${mine ? `the \u{201c}${accountName(mine)}\u{201d}` : "another"} account, and this seat is on another of your accounts. It is never sent there.`;
  }
  // A project kept apart: one of its AIs is on an account other than the
  // usual one, and the person did not let other AIs stand in for it. Its
  // messages then go only to the accounts it uses, and nothing stands in.
  function keptApart(projectId) {
    if (!projectId || !accountsKept()) return false;
    return db.all("SELECT pa.stand_ins, c.account_dir FROM project_accounts pa JOIN connections c ON c.id = pa.connection_id WHERE pa.project_id = ?", projectId).some((row) => row.account_dir && row.stand_ins === 0);
  }
  // Whether an AI the app picks by itself (a stand-in, the note-taker) may be
  // given this project's messages: in a project kept apart, only an account
  // the project uses; otherwise any, except another account of an AI that
  // has several, which never stands in for anything (D155).
  function mayPick(projectId, connection, adapter) {
    if (hasAccounts(adapter)) {
      const mine = accountOf(projectId ?? null, adapter.id);
      return Boolean(mine && mine.id === connection.id);
    }
    return !keptApart(projectId ?? null);
  }

  // What a request is made to: a connection, the adapter of this build bound
  // to it, and the provider and route the connection names at that moment.
  // A message was handed over "here" only where all four are the same.
  const contextOf = (connection, adapter) => ({ connection: connection.id, adapter: adapter.id, provider: String(connection.provider ?? "").trim().toLowerCase(), route: connection.route });
  // How an AI is paid for is not another place (D345): a chat goes on where it
  // was when the person changes from their plan to an API key, or back.
  const paidRoute = (context) => (context.route === "api_key" && typeof adapterById(context.adapter)?.forKey === "function" ? "subscription" : context.route);
  // The person's accounts of one AI are one context: a project moved to
  // another account carries its chats with it (H6, D213).
  const sameContext = (a, b) => a !== null && typeof a === "object" && (a.connection === b.connection || adapterById(a.adapter)?.accounts === true) && a.adapter === b.adapter && a.provider === b.provider && paidRoute(a) === paidRoute(b);
  const recordOf = (request) => {
    try {
      const record = JSON.parse(request.input_json);
      return record !== null && typeof record === "object" ? record : {};
    } catch {
      return {};
    }
  };

  // What of a request's record is asked for again and again: where it went,
  // and whom its AI stood in for. The record itself holds the id of every
  // message it carried and never changes, so it is read once (D362).
  const facts = new Map();
  function factsOf(request) {
    let known = facts.get(request.id);
    if (!known) {
      const record = recordOf(request);
      known = { to: record.to ?? null, standIn: record.standIn ?? null };
      if (facts.size >= 5_000) facts.clear();
      facts.set(request.id, known);
    }
    return known;
  }

  // The person's messages that the requests of a chat really handed over,
  // each set with where it went and whose request it was. A record is read
  // once: a request that was handed over is never taken back.
  const handedOver = new Map();
  function handedIn(conversationId) {
    let known = handedOver.get(conversationId);
    if (!known) {
      if (handedOver.size >= 20) handedOver.clear();
      handedOver.set(conversationId, (known = { read: new Set(), sets: new Map() }));
    }
    for (const { id, participant_id } of db.all("SELECT id, participant_id FROM requests WHERE conversation_id = ? AND dispatched_at IS NOT NULL", conversationId)) {
      if (known.read.has(id)) continue;
      const record = recordOf(byId(id));
      const key = JSON.stringify([record.to ?? null, participant_id]);
      if (!known.sets.has(key)) known.sets.set(key, { to: record.to, participantId: participant_id, ids: new Set() });
      const { ids } = known.sets.get(key);
      for (const carried of Array.isArray(record.messages) ? record.messages : []) if (carried?.role === "user") ids.add(carried.id);
      known.read.add(id);
    }
    return [...known.sets.values()];
  }

  function connectionOf(id) {
    const connection = isId(id, "con") ? records.byId("connections", id) : null;
    if (!connection || connection.removed_at) throw new InputError("That connection does not exist.");
    return connection;
  }

  // What the adapter's check earned. Each step counts only on top of the one
  // before it, and the time is the time the report was received here.
  function recordCheck(connectionId, adapter, report) {
    const found = connectionOf(connectionId);
    // Of an adapter that signs in, whether it is signed in is not taken from
    // what it reports: it is what the main process itself checked.
    const held = needsSignIn(adapter) ? signedIn(found.id) === true : null;
    // What another adapter earned on this connection is not this one's.
    const connection = found.adapter === adapter.id ? found : { ...found, discovered_at: null, authenticated_at: null, verified_at: null };
    const at = records.iso();
    const said = report !== null && typeof report === "object" ? report : {};
    const simulated = adapter.simulated === true;
    const discovered = said.discovered === true;
    // An adapter that makes its answers up signs in nowhere, whatever it
    // reports: the record never says that it did.
    const authenticated = !simulated && discovered && (held === null ? said.authenticated === true : held);
    const reachable = (simulated ? discovered && held !== false : authenticated) && said.reachable === true;
    const error = typeof said.error === "string" && said.error.trim() !== "" ? short(said.error.replace(/[\x00-\x1f\x7f]/g, " ").trim(), 400) : null;
    const problem = error ?? (reachable ? null : "The adapter could not reach it.");
    records.tx(() => {
      // Nor is the list of models another adapter gave for it.
      if (found.adapter && found.adapter !== adapter.id) {
        db.run("UPDATE connection_models SET removed_at = ?, verified_at = NULL WHERE connection_id = ? AND source = 'adapter_catalog' AND removed_at IS NULL", at, connection.id);
      }
      records.update("connections", connection.id, {
        adapter: adapter.id,
        discovered_at: discovered ? (connection.discovered_at ?? at) : null,
        authenticated_at: authenticated ? (connection.authenticated_at ?? at) : null,
        reachable_at: reachable ? at : null,
        // A connection that can no longer be reached is no longer verified.
        verified_at: reachable ? connection.verified_at : null,
        last_checked_at: at,
        last_error: problem,
        updated_at: at,
      });
      records.event({
        actor: adapter.id,
        type: "connection.checked",
        subjectId: connection.id,
        summary: reachable
          ? `Connection \u{201c}${connection.label}\u{201d} was checked by ${adapterName(adapter)}: found, ${adapter.simulated === true ? "and ready. Nothing is signed in and no provider is reached" : "signed in and reachable"}.`
          : `Connection \u{201c}${connection.label}\u{201d} was checked by ${adapterName(adapter)} and could not be reached: ${problem}`,
        // The plan the AI's own program named at the check (H6), as words to show.
        data: { adapter: adapter.id, simulated: adapter.simulated === true, discovered, authenticated, reachable, ...(reachable && !simulated && typeof said.plan === "string" && said.plan.trim() !== "" ? { plan: short(said.plan.replace(/[\x00-\x1f\x7f]/g, " ").trim(), 40) } : {}) },
      });
    });
    return { reachable, error: problem };
  }

  // The catalog the adapter listed for the connection. A model that is no
  // longer listed is marked as removed; a name the person typed is left alone.
  function recordCatalog(connectionId, adapter, listed) {
    const connection = connectionOf(connectionId);
    const clean = new Map();
    for (const entry of Array.isArray(listed) ? listed.slice(0, 500) : []) {
      if (entry === null || typeof entry !== "object" || typeof entry.model !== "string") continue;
      const model = entry.model.replace(/[\x00-\x1f\x7f]/g, " ").trim();
      if (model === "" || model.length > LIMITS.model) continue;
      const efforts = Array.isArray(entry.efforts) ? entry.efforts.filter((effort) => typeof effort === "string" && /^[a-z0-9][a-z0-9 _-]{0,23}$/.test(effort)).slice(0, 12) : null;
      const name = typeof entry.name === "string" ? entry.name.replace(/[\x00-\x1f\x7f]/g, " ").trim().slice(0, 40) : "";
      clean.set(model, { efforts, about: { ...(name === "" ? {} : { name }), place: clean.get(model)?.about.place ?? clean.size } });
    }
    records.tx(() => {
      const at = records.iso();
      const existing = db.all("SELECT * FROM connection_models WHERE connection_id = ?", connection.id);
      for (const [model, { efforts, about }] of clean) {
        const row = existing.find((candidate) => candidate.model === model);
        const fields = { source: "adapter_catalog", efforts_json: efforts === null ? null : JSON.stringify(efforts), capabilities_json: JSON.stringify(about), verified_at: at, removed_at: null };
        if (row) records.update("connection_models", row.id, fields);
        else records.insert("connection_models", { id: newId("mdl"), connection_id: connection.id, model, ...fields, created_at: at });
      }
      for (const row of existing) {
        if (row.source === "adapter_catalog" && !row.removed_at && !clean.has(row.model)) records.update("connection_models", row.id, { removed_at: at });
      }
      // A seat that names a listed model on this connection now holds a listed model.
      for (const model of clean.keys()) {
        db.run("UPDATE participants SET model_source = 'adapter_catalog', updated_at = ? WHERE connection_id = ? AND model = ? AND removed_at IS NULL AND model_source <> 'adapter_catalog'", at, connection.id, model);
      }
      records.event({
        actor: adapter.id,
        type: "connection.catalog_listed",
        subjectId: connection.id,
        summary: `${capital(adapterName(adapter))} listed ${plural(clean.size, "model")} for \u{201c}${connection.label}\u{201d}${adapter.simulated === true ? ". They are names for made-up answers, not models of any provider" : ""}.`,
        data: { adapter: adapter.id, simulated: adapter.simulated === true, models: [...clean.keys()] },
      });
    });
    return { models: [...clean.keys()] };
  }

  // ---- a connection's sign-in, as the auth manager found it ---------------------------
  // What a sign-in changed, on the connection's record and in the ledger. No
  // token, no code and no account is written: what is kept is that it
  // happened, with which adapter, and what was allowed.
  function recordAuth(connectionId, adapter, change) {
    const found = connectionOf(connectionId);
    const simulated = adapter.simulated === true;
    const at = records.iso();
    const name = `\u{201c}${found.label}\u{201d}`;
    const unreal = simulated ? " This sign-in is simulated: no account and no provider are involved, and nothing is signed in." : "";
    const types = { started: "connection.sign_in_started", signed_in: "connection.signed_in", not_completed: "connection.sign_in_not_completed", renewed: "connection.sign_in_renewed", signed_out: "connection.signed_out", ended: "connection.sign_in_ended", lapsed: "connection.sign_in_lapsed" };
    if (!Object.hasOwn(types, change.kind)) throw new Error(`"${change.kind}" is not a thing that happens to a sign-in.`);
    const allowed = change.usage === true;
    let fields = null;
    let summary;
    switch (change.kind) {
      case "started":
        summary = `A sign-in for ${name} was started: the system browser was opened at ${simulated ? "a simulated sign-in page on this computer" : "the provider\u{2019}s sign-in page"}. Nothing is signed in yet.`;
        break;
      case "signed_in":
        // What another adapter earned on this connection is not this one's.
        fields = {
          adapter: adapter.id,
          discovered_at: found.adapter === adapter.id ? (found.discovered_at ?? at) : at,
          // An adapter that makes its answers up signs in nowhere, and the record never says that it did.
          authenticated_at: simulated ? null : at,
          reachable_at: null,
          verified_at: null,
          last_checked_at: at,
          last_error: null,
        };
        summary = simulated
          ? `A simulated sign-in for ${name} was finished. The made-up answer ${allowed ? "allowed use" : "did not allow use"}.`
          : `${name} was signed in: the provider confirmed the account, and ${allowed ? "use of its plan from this app was allowed" : "use of its plan from this app was not allowed, so nothing can be sent on it"}. No request has been made on it yet.`;
        break;
      case "not_completed":
        summary = `The sign-in for ${name} was not completed (${String(change.reason).replaceAll("_", " ")}). What was there before is as it was.`;
        break;
      case "renewed":
        summary = `The sign-in for ${name} was renewed${allowed ? "" : ", and use of the plan from this app is no longer allowed"}.`;
        break;
      case "signed_out":
        fields = { authenticated_at: null, reachable_at: null, verified_at: null, last_error: null };
        summary = `${name} was signed out. Its credentials were cleared from this app. ${
          change.revoked === true ? "The provider confirmed that the session was ended." : change.revoked === false ? "The provider did not confirm that the session was ended." : "There was no session to end at the provider."
        }`;
        break;
      case "ended":
        fields = { authenticated_at: null, reachable_at: null, verified_at: null, last_error: null };
        summary = `The sign-in for ${name} has ended at the provider and cannot be renewed. Its credentials were cleared from this app.`;
        break;
      default:
        fields = { authenticated_at: null, reachable_at: null, verified_at: null, last_error: null };
        summary = `${name} is no longer signed in: this version of the app does not keep credentials after it closes.`;
    }
    records.tx(() => {
      if (fields) {
        // The list of models another adapter gave for it is not this one's either.
        if (change.kind === "signed_in" && found.adapter && found.adapter !== adapter.id) {
          db.run("UPDATE connection_models SET removed_at = ?, verified_at = NULL WHERE connection_id = ? AND source = 'adapter_catalog' AND removed_at IS NULL", at, found.id);
        }
        records.update("connections", found.id, { ...fields, updated_at: at });
      }
      records.event({
        actor: change.kind === "started" || change.kind === "signed_out" ? "person" : change.kind === "lapsed" ? "app" : adapter.id,
        type: types[change.kind],
        subjectId: found.id,
        summary: `${summary}${unreal}`,
        data: {
          adapter: adapter.id,
          simulated,
          ...(change.reason ? { reason: String(change.reason) } : {}),
          ...(change.providerCode ? { providerCode: String(change.providerCode) } : {}),
          ...(change.kind === "signed_in" || change.kind === "renewed" ? { useAllowed: allowed } : {}),
          ...(Array.isArray(change.scopes) ? { scopes: change.scopes.map(String) } : {}),
          ...(change.kind === "signed_out" ? { revoked: change.revoked ?? null } : {}),
        },
      });
    });
  }

  // Whether a request is still open on a connection.
  const busy = (connectionId) => db.get("SELECT count(*) AS n FROM requests WHERE connection_id = ? AND ended_at IS NULL", connectionId).n > 0;

  // ---- what a plan said is left of its limits (H3, D179, D181) ------------------------
  // Only a real adapter's word is kept: a window it reported replaces what was
  // there for that window, and a window it did not report keeps its older
  // reading, with its own time.
  function recordLimits(connectionId, adapter, reported) {
    if (!adapter || adapter.simulated === true) return { ok: false, recorded: 0 };
    const connection = connectionOf(connectionId);
    const windows = readWindows(reported);
    if (windows.length === 0) return { ok: true, recorded: 0 };
    records.tx(() => {
      const at = records.iso();
      for (const window of windows) {
        db.run(
          "INSERT INTO limit_readings (connection_id, window, label, left_fraction, resets_at, read_at, adapter) VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT (connection_id, window) DO UPDATE SET label = excluded.label, left_fraction = excluded.left_fraction, resets_at = excluded.resets_at, read_at = excluded.read_at, adapter = excluded.adapter",
          connection.id,
          window.id,
          window.label,
          window.left,
          window.resetsAt === null ? null : new Date(window.resetsAt).toISOString(),
          at,
          adapter.id,
        );
      }
      records.event({
        actor: adapter.id,
        type: "connection.limits_read",
        subjectId: connection.id,
        summary: short(`${capital(adapterName(adapter))} reported what is left of the plan behind \u{201c}${connection.label}\u{201d}: ${windows.map((window) => `${window.label.toLowerCase()} ${window.left === null ? "not said" : `${Math.round(window.left * 100)}% left`}`).join(", ")}.`, 400),
        data: { adapter: adapter.id, windows },
      });
    });
    return { ok: true, recorded: windows.length };
  }
  const onKeyNow = (connectionId) => onKey(connectionId ? db.get("SELECT route FROM connections WHERE id = ?", connectionId) : null);
  // Why nothing is sent to an AI on an API key now, or null: the person's own
  // cap on what it may spend is reached (D345).
  function capReached(connectionId, name = "It") {
    if (!keys || !onKeyNow(connectionId)) return null;
    const back = atLimit(connectionId);
    return back === null ? null : `${name} reached ${keys.capWords(connectionId)} on your API key, which starts again at ${clock(back)}. You can raise it in Settings, Accounts & services.`;
  }
  // The windows on record for a connection, as numbers and times; for one on
  // an API key, what is left under the person's caps.
  function limitsOf(connectionId) {
    if (keys && onKeyNow(connectionId)) return keys.windowsOf(connectionId);
    return db.all("SELECT * FROM limit_readings WHERE connection_id = ? ORDER BY window", connectionId).map((row) => ({ id: row.window, label: row.label, left: row.left_fraction, resetsAt: row.resets_at ? Date.parse(row.resets_at) : null, readAt: row.read_at, adapter: row.adapter }));
  }
  // When a connection that has used up a window is back, or null; for the
  // model that would answer, where it is known (D362).
  const atLimit = (connectionId, model = null) => backAt(limitsOf(connectionId), Date.parse(records.iso()), model);
  const clock = (ms) => {
    const at = new Date(ms);
    const day = Date.parse(records.iso()) + 20 * 60 * 60 * 1000 < ms ? `${at.toLocaleDateString("en-GB", { weekday: "short" })} ` : "";
    return `${day}${String(at.getHours()).padStart(2, "0")}:${String(at.getMinutes()).padStart(2, "0")}`;
  };

  // ---- a stand-in, when a direct chat's AI is at its limit (H3, D183) -----------------
  // A direct chat's AI by the name the person knows it by, not its seat's.
  const aiName = (state) => state.adapter.describes?.label ?? state.connection.label;
  // The same, for the assistant's seat of a direct chat, whose label is "Assistant".
  const seatAiName = (seat) => {
    if (!seat || seat.mode !== "direct" || seat.role !== "assistant" || !seat.connection_id) return null;
    const connection = records.byId("connections", seat.connection_id);
    const adapter = connection ? adapterFor(connection) : null;
    return adapter?.describes?.label ?? connection?.label ?? null;
  };
  // The person may set a chat to wait instead.
  const waitsFor = (conversationId) => (records.setting("standin_wait", []) ?? []).includes(conversationId);
  // Who stands in: another AI of this build that the person has connected,
  // checked and reachable now, not at its own limit, in the order the
  // connections are listed. Never a made-up one for a real one, nor the other way.
  function standInFor(state) {
    const live = (connection) => connectionStatus(connection, knownAdapters, simulatedAdapters, authOf).ready === true;
    const projectId = state.conversation?.project_id ?? null;
    for (const connection of records.connections()) {
      if (connection.id === state.connection.id || connection.removed_at) continue;
      // A key never stands in for a plan, nor a plan for a key (D331).
      if (onKey(connection) || onKey(state.connection)) continue;
      const adapter = adapterFor(connection);
      if (!adapter || adapterKind(adapter) !== "conversation" || connection.adapter !== adapter.id) continue;
      // Never another account of the same AI, and only what the project allows.
      if (adapter.id === state.adapter.id || !mayPick(projectId, connection, adapter)) continue;
      if ((adapter.simulated === true) !== (state.adapter.simulated === true)) continue;
      if (!live(connection) || (needsSignIn(adapter) && signedIn(connection.id) !== true)) continue;
      const [model] = records.listedModels(connection.id);
      if (!model || atLimit(connection.id, model) !== null) continue;
      return { connection, adapter, model, name: adapter.describes?.label ?? connection.label };
    }
    return null;
  }
  // The stand-in's own seat in the chat, made the first time it stands in.
  // It is never on the chat's team: it is off the roster from the start, and
  // is there so that its requests and replies have a seat on record.
  function standInSeat(conversation, chosen) {
    const found = db.get("SELECT * FROM participants WHERE conversation_id = ? AND mode = 'direct' AND role = 'member' AND duty = 'stand_in' AND connection_id = ?", conversation.id, chosen.connection.id);
    if (found) {
      if (found.model !== chosen.model) records.update("participants", found.id, { model: chosen.model, model_source: "adapter_catalog", updated_at: records.iso() });
      return records.byId("participants", found.id);
    }
    const at = records.iso();
    const position = db.get("SELECT coalesce(max(position), 0) + 1 AS n FROM participants WHERE conversation_id = ? AND mode = 'direct'", conversation.id).n;
    return records.insert("participants", { id: newId("par"), conversation_id: conversation.id, mode: "direct", role: "member", role_label: chosen.name, duty: "stand_in", connection_id: chosen.connection.id, provider: chosen.connection.provider, model: chosen.model, model_source: "adapter_catalog", effort: null, position, origin: "local", created_at: at, updated_at: at, removed_at: at });
  }
  const standInSeats = (conversationId) => db.all("SELECT * FROM participants WHERE conversation_id = ? AND mode = 'direct' AND duty = 'stand_in'", conversationId);

  // The connection a judge of one AI uses in a project (D310): the one the
  // run's team uses for that AI, else the first that is ready and that the
  // project lets the app pick by itself (mayPick). Null, with why not.
  function judgeConnection(projectId, adapterId, preferred = null) {
    let seen = false;
    let kept = false;
    const first = preferred ? records.byId("connections", preferred) : null;
    for (const connection of [...(first ? [first] : []), ...records.connections()]) {
      if (!connection || connection.removed_at || connection.adapter !== adapterId) continue;
      const adapter = adapterFor(connection);
      if (!adapter || adapter.simulated === true || adapterKind(adapter) !== "conversation" || connection.adapter !== adapter.id) continue;
      seen = true;
      if (connection.id !== preferred && !mayPick(projectId, connection, adapter)) {
        kept = true;
        continue;
      }
      if (connectionStatus(connection, knownAdapters, simulatedAdapters, authOf).ready !== true || (needsSignIn(adapter) && signedIn(connection.id) !== true)) continue;
      return { connection, name: adapter.describes?.label ?? connection.label };
    }
    return { connection: null, why: !seen ? "it is not connected in Conclavier" : kept ? "this project does not let the app give its work to that account" : "its connection is not ready or not signed in" };
  }

  // A judge's own seat in a Team Lead chat (D310), one for each place in the
  // run's list of judges and each account: never on the chat's team, off the
  // roster from the start, there so that its requests have a seat on record.
  function judgeSeat(conversation, { connection, model, effort = null, name, place }) {
    const position = 1000 + place;
    const found = db.get("SELECT * FROM participants WHERE conversation_id = ? AND mode = 'group' AND duty = 'judge' AND connection_id = ? AND position = ?", conversation.id, connection.id, position);
    if (found) {
      if (found.model !== model || (found.effort ?? null) !== effort || found.role_label !== name) records.update("participants", found.id, { model, effort, role_label: name, model_source: "adapter_catalog", updated_at: records.iso() });
      return records.byId("participants", found.id);
    }
    const at = records.iso();
    return records.insert("participants", { id: newId("par"), conversation_id: conversation.id, mode: "group", role: "member", role_label: name, duty: "judge", connection_id: connection.id, provider: connection.provider, model, model_source: "adapter_catalog", effort, position, origin: "local", created_at: at, updated_at: at, removed_at: at });
  }

  // The lead's second seat (D353): it answers the person while its own AI may
  // be working on a step in the team's seat. Off the team, like a judge's.
  function leadSeat(conversation, seatId) {
    const seat = records.byId("participants", seatId);
    const found = db.get("SELECT * FROM participants WHERE conversation_id = ? AND duty = 'lead_aside' AND connection_id = ?", conversation.id, seat.connection_id);
    const now = { model: seat.model, effort: seat.effort ?? null, role_label: seat.role_label, model_source: seat.model_source };
    const at = records.iso();
    if (found) {
      if (Object.entries(now).some(([key, value]) => (found[key] ?? null) !== (value ?? null))) records.update("participants", found.id, { ...now, updated_at: at });
      return records.byId("participants", found.id);
    }
    return records.insert("participants", { id: newId("par"), conversation_id: conversation.id, mode: "group", role: "member", duty: "lead_aside", connection_id: seat.connection_id, provider: seat.provider, ...now, position: 2000, origin: "local", created_at: at, updated_at: at, removed_at: at });
  }

  // ---- the notes and the recap that go with a request (H3, D184, D185) -----------------
  // The notes that matter for the message, first; when the conversation no
  // longer fits in one request, a recap of its earlier part from this app's
  // own record; then the newest messages in full. The new message always goes
  // whole: if it alone does not fit, nothing is sent.
  // The skills the person chose for the message being answered (H6), each at
  // the version it had when the message was sent.
  function skillsOfMessage(messageId) {
    if (!skills || !isId(messageId, "msg")) return [];
    const row = db.get("SELECT meta_json FROM messages WHERE id = ? AND author_kind = 'person'", messageId);
    let refs = [];
    try {
      refs = JSON.parse(row?.meta_json ?? "{}")?.skills ?? [];
    } catch {
      refs = [];
    }
    return skills.blocks(refs);
  }

  // A brief for the lead (H7, D290): where the person's message is their
  // press of Make the brief or Update the brief, the AI is given the approved
  // words, every decided note of the project and, for an update, the brief
  // kept last. Worked out from the records, never from the page.
  function briefOfMessage(conversation, messageId) {
    const row = messageId ? db.get("SELECT meta_json FROM messages WHERE id = ? AND author_kind = 'person'", messageId) : null;
    let mark = null;
    try {
      mark = JSON.parse(row?.meta_json ?? "{}")?.brief ?? null;
    } catch {
      mark = null;
    }
    if (!mark || !["make", "update"].includes(mark.kind)) return "";
    const decided = memory ? memory.notesOf(conversation).filter((note) => note.kind === "decided").reverse() : [];
    const previous = mark.kind === "update" && typeof mark.briefId === "string" && db.version >= 21 ? (db.get("SELECT text FROM briefs WHERE id = ?", mark.briefId)?.text ?? null) : null;
    return briefBlock({ decided, previous });
  }

  function shape(conversation, input, text, limits, { app = false, readNotes = false, about = null, brief = true } = {}) {
    // The person's message the skills and the brief belong to: the newest one,
    // or, in a later round of a discussion, the one it is about.
    const aboutId = about ?? input.messages[input.messages.length - 1]?.id;
    const chosen = memory ? memory.forMessage(conversation, text) : [];
    // A note brought in with more to read says so, where the AI can read it (D305).
    const more = readNotes && chosen.length ? memoryMore(chosen.map((note) => note.id)) : new Set();
    const notes = chosen.map((note) => (more.has(note.id) ? { ...note, more: true } : note));
    const notesBlock = notes.length > 0 ? notesText(notes) : "";
    const given = skillsOfMessage(aboutId);
    const skillChars = given.reduce((sum, block) => sum + block.text.length, 0);
    // The block for running the app (H6): in a direct chat, before everything else.
    // Left out, rather than the message refused, where it does not fit beside it.
    let appText = app && appBlock ? appBlock(conversation.id) : "";
    const newest = input.messages[input.messages.length - 1]?.text.length ?? 0;
    if (appText && limits.inputChars - input.instructions.length - notesBlock.length - skillChars - appText.length < newest) appText = "";
    const briefText = brief ? briefOfMessage(conversation, aboutId) : "";
    // Where the team's build is, for the AIs of the project's brainstorm (H8, D358).
    const hereWords = conversation.brainstorm === 1 && conversation.mode === "group" ? hereOf(conversation) : "";
    const room = limits.inputChars - input.instructions.length - notesBlock.length - skillChars - appText.length - briefText.length - hereWords.length;
    let messages = input.messages;
    let recap = null;
    const total = messages.reduce((sum, message) => sum + message.text.length, 0);
    if (total > room) {
      const last = messages[messages.length - 1];
      if (!last || last.text.length > room) return null;
      const recapRoom = Math.min(20_000, Math.floor(room * 0.2));
      const kept = [last];
      let used = last.text.length;
      for (let index = messages.length - 2; index >= 0; index -= 1) {
        if (used + messages[index].text.length > room - recapRoom) break;
        kept.unshift(messages[index]);
        used += messages[index].text.length;
      }
      const earlier = messages.slice(0, messages.length - kept.length);
      let recapText = recapOf(earlier);
      if (recapText.length > recapRoom) recapText = `\u{2026}${tailOf(recapText, recapRoom - 1)}`;
      recap = { ids: earlier.map((message) => message.id), text: recapText };
      messages = kept;
    }
    const turns = [...(appText ? [{ role: "app", text: appText }] : []), ...(notesBlock ? [{ role: "notes", text: notesBlock }] : []), ...(hereWords ? [{ role: "app", text: hereWords }] : []), ...(recap ? [{ role: "recap", text: recap.text }] : []), ...given.map((block) => ({ role: "skill", text: block.text })), ...messages.slice(0, -1), ...(briefText ? [{ role: "app", text: briefText }] : []), ...messages.slice(-1)];
    const chars = turns.reduce((sum, turn) => sum + turn.text.length, input.instructions.length);
    return { turns, messages, notes, recap, chars, skills: given.map((block) => block.ref), app: appText, brief: briefText !== "", here: hereWords };
  }
  const tooLarge = (input, limits) => refuse("input_too_large", `Your message is ${input.messages.at(-1)?.text.length ?? 0} characters, and one request may carry ${limits.inputChars}. Nothing was sent.`);
  const shapedRecord = (shaped) => ({ ...(shaped.app ? { app: shaped.app } : {}), ...(shaped.here ? { here: shaped.here } : {}), ...(shaped.brief ? { brief: true } : {}), memory: shaped.notes.map((note) => note.id), ...(shaped.recap ? { recap: { ids: shaped.recap.ids, chars: shaped.recap.text.length } } : {}), ...(shaped.skills.length ? { skills: shaped.skills } : {}) });
  // The skills the person chose for a new message, checked, as they go into its record.
  function chooseSkills(conversation, skillIds) {
    if (skillIds === null || skillIds === undefined || (Array.isArray(skillIds) && skillIds.length === 0)) return { ok: true, refs: [] };
    if (!skills) return refuse("no_skills", "This version has no skills. Nothing was sent.");
    return skills.chosen(skillIds, conversation.project_id ?? null);
  }
  // Whether a new message goes with files: those named, or the draft's (H6).
  const hasFiles = (conversationId, attach) => (Array.isArray(attach) ? attach.length > 0 : records.assetsOfDraft(conversationId).length > 0);
  const turnsOf = (shaped) => Object.freeze(shaped.turns.map((turn) => Object.freeze({ role: turn.role, text: turn.text, ...(turn.name ? { name: turn.name } : {}), ...(turn.files?.length ? { files: Object.freeze([...turn.files]) } : {}) })));
  // The conversation as one request carries it, with the files the person's
  // carried messages hold, for this AI (H6, requests/files.mjs). A refusal
  // ends the making of the request. A text file's words count as what the
  // request carries (D362): the newest message's own files come first, and
  // what was before makes room for them; if they do not fit, nothing is sent.
  // An older message's file that does not fit is left out, and counted.
  function shapeWithFiles(conversation, input, text, limits, options, adapter, lastMessageId) {
    let shaped = shape(conversation, input, text, limits, options);
    if (!shaped) return { refusal: tooLarge(input, limits) };
    const gather = () => gatherFiles({ db, messages: shaped.messages, adapter, aiName: adapter.describes?.label ?? adapter.label ?? "This AI", lastMessageId, textRoom: limits.inputChars - shaped.chars });
    let gathered = gather();
    if (!gathered.ok) return { refusal: refuse(gathered.code, gathered.message) };
    const own = (gathered.byMessage.get(lastMessageId) ?? []).filter((file) => file.kind === "text");
    const ownChars = own.reduce((sum, file) => sum + file.text.length, 0);
    if (shaped.chars + ownChars > limits.inputChars) {
      shaped = shape(conversation, input, text, { ...limits, inputChars: limits.inputChars - ownChars }, options);
      if (!shaped) return { refusal: textTooLarge(own, ownChars, limits) };
      gathered = gather();
      if (!gathered.ok) return { refusal: refuse(gathered.code, gathered.message) };
    }
    // A message of files only, to an AI that is given none of them, is nothing to send.
    const newest = shaped.messages.find((message) => message.id === lastMessageId);
    if (newest && newest.text.trim() === "" && !gathered.byMessage.has(lastMessageId)) return { refusal: refuse("empty", `${adapter.describes?.label ?? adapter.label ?? "This AI"} is not given files here, and the message has no text. Nothing was sent.`) };
    const turns = shaped.turns.map((turn) => (turn.id && gathered.byMessage.has(turn.id) ? { ...turn, files: gathered.byMessage.get(turn.id) } : turn));
    return { shaped: { ...shaped, turns, chars: shaped.chars + gathered.textChars }, carried: gathered.carried, notSent: Math.max(0, input.filesNotSent - gathered.carried.length) };
  }
  function textTooLarge(files, chars, limits) {
    const count = (n) => n.toLocaleString("en-US");
    const largest = files.reduce((a, b) => (b.text.length > a.text.length ? b : a));
    return refuse(
      "file_not_sendable",
      files.length === 1
        ? `\u{201c}${largest.name}\u{201d} does not fit: it has ${count(chars)} characters, and one request may carry ${count(limits.inputChars)} with your message. Remove it, or attach a smaller part of it. Nothing was sent.`
        : `The text files of your message do not fit together: they have ${count(chars)} characters, and one request may carry ${count(limits.inputChars)} with your message. Remove \u{201c}${largest.name}\u{201d}, the largest with ${count(largest.text.length)}, or send them in several messages. Nothing was sent.`,
    );
  }

  // What a message typed in a conversation would be handed to, if anything:
  // one target in a direct chat, one for each AI it is for in a group chat.
  function targetsOf(conversationId, limits, to = null, { standIn = false } = {}) {
    const conversation = isId(conversationId, "cnv") ? records.byId("conversations", conversationId) : null;
    const state = conversation ? sendState(conversation, limits) : null;
    if (!state?.available) return [];
    const project = conversation.project_id ? records.byId("projects", conversation.project_id) : null;
    const instructions = project?.instructions ?? "";
    // Its tools, as the request will name them: an adapter that gets ready for
    // the answer gets ready for that one (D362).
    const work = (adapter) => packedWork(workOfChat(conversation, adapter)).work ?? null;
    if (!state.group && standIn) {
      const chosen = standInFor(state);
      if (!chosen) return [];
      const seatName = aiName(state);
      return [{ direct: true, seatId: null, name: chosen.name, connection: chosen.connection, adapter: chosen.adapter, model: chosen.model, effort: null, instructions, group: { self: chosen.name, others: [seatName], standInFor: seatName }, work: work(chosen.adapter) }];
    }
    if (!state.group) return [{ direct: true, seatId: state.seat.id, name: aiName(state), connection: state.connection, adapter: state.adapter, model: state.model, effort: state.effort, instructions, group: directGroup(conversation, state.seat), work: work(state.adapter) }];
    const chosen = pickMembers(state, to);
    if (!chosen.ok) return [];
    return chosen.members.map((member) => ({ direct: false, seatId: member.seat.id, name: member.name, connection: member.connection, adapter: member.adapter, model: member.seat.model, effort: member.described.effort.applied, instructions, group: groupFor(state, member), work: work(member.adapter) }));
  }
  const targetOf = (conversationId, limits) => targetsOf(conversationId, limits)[0] ?? null;

  // ---- whether a message typed in a conversation can be handed over ---------------
  function seatOf(conversation) {
    return records.roster(conversation.id, "direct").find((seat) => seat.role === "assistant") ?? null;
  }

  // What the chats used of their 24 hours. A run's requests are not among
  // them: it is bounded by its own limits (D362).
  function budget() {
    const since = new Date(Date.parse(records.iso()) - DAY_MS).toISOString();
    return { used: db.get("SELECT count(*) AS n FROM requests WHERE dispatched_at >= ? AND run_id IS NULL", since).n };
  }

  // Everything that has to hold before a request can be made in a
  // conversation, short of the message itself. The answer is for the page to
  // show, and is worked out again when a request is really made.
  function sendState(conversation, limits) {
    const none = (reason) => ({ available: false, reason, simulated: false, target: null, model: null, budget: null });
    if (!conversation) return none("No conversation is open.");
    if (adapters.length === 0) return none("This version of the app has no adapter. A message is saved here and not sent.");
    if (conversation.origin === "fixture") return none("The sample workspace sends nothing. A message written here is saved and not sent.");
    if (conversation.archived_at) return none("This conversation is archived.");
    // Team Lead (orchestra) works with the same AIs as the group chat (H4, D189).
    if (conversation.mode === "group" || conversation.mode === "orchestra") return groupState(conversation, limits, none);
    if (conversation.mode !== "direct") return none("Sending is built for direct chat and group chat. In this mode a message is saved here and not sent.");
    const seat = seatOf(conversation);
    if (!seat) return none("This conversation has no assistant.");
    const described = describeAssignment(seat, records.connections(), records.connectionModels(), knownAdapters, simulatedAdapters, authOf);
    if (!described.canRun) return none(described.why);
    const connection = records.byId("connections", seat.connection_id);
    const adapter = accountAdapter(adapterById(connection.adapter), connection);
    if (!adapter) return none("This version of the app has no adapter that can reach the assistant\u{2019}s connection.");
    const otherAccount = accountProblem(conversation, connection, adapter);
    if (otherAccount) return none(otherAccount);
    // A message is a request for one reply. An agent that works in a folder
    // is another thing, and is not given one.
    if (adapterKind(adapter) !== "conversation") return none("The assistant\u{2019}s connection runs coding sessions, not conversations. This version runs no coding session, and a message is not given to one.");
    // What the adapter reached was a provider and a route. A connection that
    // now names another is not the one that was checked, whatever its record says.
    if (!adapterServes(adapter, connection)) return none("The assistant\u{2019}s connection is not described as what its adapter checked. Check the connection again.");
    const used = budget().used;
    return {
      available: true,
      reason: null,
      simulated: adapter.simulated === true,
      target: adapter.simulated === true ? "the simulated adapter" : connection.label,
      model: seat.model,
      effort: described.effort.applied,
      budget: { used, limit: limits.requestsPerDay },
      seat,
      connection,
      adapter,
      described,
      conversation,
    };
  }

  // ---- a group chat (H2) -------------------------------------------------------------
  // Every member of the group, each with whether a message can be handed to
  // it now and why not. A message can be sent while at least one can take it.
  function groupState(conversation, limits, none) {
    const seats = records.roster(conversation.id, "group").filter((seat) => seat.role === "member");
    if (seats.length === 0) return none("This group chat has nobody in it yet.");
    const connections = records.connections();
    const models = records.connectionModels();
    const members = seats.map((seat) => memberOfSeat(conversation, seat, connections, models));
    const runnable = members.filter((member) => member.canRun);
    const used = budget().used;
    if (runnable.length === 0) return { ...none(`Nobody in this group chat can be sent to now: ${members.map((member) => `${member.name}: ${member.why}`).join(" ")}`), group: true, members };
    return {
      available: true,
      reason: null,
      group: true,
      simulated: runnable.every((member) => member.adapter.simulated === true),
      target: runnable.map((member) => member.name).join(", "),
      model: null,
      effort: null,
      budget: { used, limit: limits.requestsPerDay },
      members,
      brainstorm: conversation.brainstorm === 1 && conversation.mode === "group",
    };
  }

  // One seat of a group chat, or a judge's seat (D310), with whether a request
  // can be handed to it now and why not.
  function memberOfSeat(conversation, seat, connections = records.connections(), models = records.connectionModels()) {
    const name = (seat.role_label || seat.model || "AI").trim();
    const described = describeAssignment(seat, connections, models, knownAdapters, simulatedAdapters, authOf);
    const connection = seat.connection_id ? records.byId("connections", seat.connection_id) : null;
    const adapter = connection?.adapter ? accountAdapter(adapterById(connection.adapter), connection) : null;
    let why = described.canRun ? null : described.why;
    if (why === null && !adapter) why = "This version of the app has no adapter that can reach its connection.";
    if (why === null) why = accountProblem(conversation, connection, adapter);
    if (why === null && adapterKind(adapter) !== "conversation") why = "Its connection runs coding sessions, not conversations.";
    if (why === null && !adapterServes(adapter, connection)) why = "Its connection is not described as what its adapter checked. Check the connection again.";
    if (why === null && needsSignIn(adapter) && signedIn(connection.id) !== true) why = "Its connection is not signed in.";
    const back = why === null && adapter.simulated !== true ? atLimit(connection.id, seat.model) : null;
    if (back !== null) why = capReached(connection.id) ?? `It has used up its plan\u{2019}s limit for now and is back at ${clock(back)}.`;
    return { seat, name, described, connection, adapter, canRun: why === null, why, backAt: back };
  }

  // The members a message is for: those named, or everyone who can take it.
  // A member named that cannot take it now is refused, not left out quietly.
  function pickMembers(state, to) {
    if (to === null || to === undefined) {
      const members = state.members.filter((member) => member.canRun);
      return { ok: true, members };
    }
    if (!Array.isArray(to) || to.length === 0 || to.length > 12 || !to.every((id) => isId(id, "par"))) throw new InputError("Say who the message is for.");
    const members = [];
    for (const id of new Set(to)) {
      const member = state.members.find((candidate) => candidate.seat.id === id);
      if (!member) throw new InputError("That AI is not in this group chat.");
      if (!member.canRun) return { ok: false, refusal: refuse("not_available", `${member.name} cannot be sent to now: ${member.why} Nothing was sent.`) };
      members.push(member);
    }
    return { ok: true, members };
  }

  // A message brought in from Claude Code (H6, D221) goes on with the chat it
  // came with: the person's words as theirs, Claude's replies (its words, and
  // each step as one line) as Claude's own to Claude, and to any other AI as
  // what Claude said in Claude Code. Notes of Claude Code's are not turns.
  // A reply brought in is the AI's own where the same AI answers now; any
  // other AI is told whose it was. An export says which app it came from (D307).
  const EXPORT_AI = Object.freeze({ claude_ai: [CLAUDE_CODE, "Claude, on claude.ai"], chatgpt: ["codex-chat", "ChatGPT, in the ChatGPT app"], gemini: ["antigravity", "Gemini, in the Gemini app"], codex: ["codex-chat", "ChatGPT, in Codex"] });
  function importedTurn(row, adapterId) {
    if (row.author_kind === "person") return row.body.trim() === "" ? null : { id: row.id, role: "user", text: row.body };
    if (row.author_kind !== "participant" || row.body.trim() === "") return null;
    let ex = null;
    try {
      ex = EXPORT_AI[JSON.parse(row.meta_json ?? "{}")?.ex] ?? null;
    } catch {
      ex = null;
    }
    const [own, name] = ex ?? [CLAUDE_CODE, "Claude, in Claude Code"];
    return adapterId === own ? { id: row.id, role: "assistant", text: row.body } : { id: row.id, role: "peer", name, text: row.body };
  }
  const adapterIdOfSeat = (seat) => (seat?.connection_id ? (records.byId("connections", seat.connection_id)?.adapter ?? null) : null);

  // Who else takes part, as a member is told: by the names the chat shows.
  const groupFor = (state, member) => ({ self: member.name, others: state.members.filter((other) => other.seat.id !== member.seat.id).map((other) => other.name), ...(state.brainstorm ? { brainstorm: true } : {}) });

  // What a request of a group chat carries: the person's messages that were
  // sent here, and every complete reply of every member, the member's own as
  // its own and the others' by their names. A message saved and never sent
  // is not carried, nor a reply that did not complete. The answers of the
  // others to the same message are not carried either: they come after it.
  function composeGroupInput(conversation, lastMessageId, seat, simulated) {
    const rows = db.all("SELECT id, seq, author_kind, author_label, participant_id, body, origin, meta_json FROM messages WHERE conversation_id = ? ORDER BY seq", conversation.id);
    const cut = rows.findIndex((row) => row.id === lastMessageId);
    // The person's messages that a request of this chat really handed over, to anybody in it.
    const handed = new Set();
    for (const { ids } of handedIn(conversation.id)) for (const id of ids) handed.add(id);
    const messages = [];
    const omitted = [];
    let filesNotSent = 0;
    for (const row of cut >= 0 ? rows.slice(0, cut + 1) : rows) {
      if (row.origin === "fixture") {
        omitted.push({ id: row.id, why: "sample" });
      } else if (row.origin === "import") {
        const turn = importedTurn(row, adapterIdOfSeat(seat));
        if (turn) messages.push(turn);
        else omitted.push({ id: row.id, why: "not_a_turn" });
        if (row.author_kind === "person") filesNotSent += db.get("SELECT count(*) AS n FROM message_assets WHERE message_id = ?", row.id).n;
      } else if (row.author_kind === "person") {
        if (row.id !== lastMessageId && !handed.has(row.id)) {
          omitted.push({ id: row.id, why: "not_sent" });
          continue;
        }
        if (row.body.trim() !== "" || db.get("SELECT 1 AS y FROM message_assets WHERE message_id = ?", row.id)) messages.push({ id: row.id, role: "user", text: row.body });
        filesNotSent += db.get("SELECT count(*) AS n FROM message_assets WHERE message_id = ?", row.id).n;
      } else if (row.author_kind === "participant") {
        const answered = replyOf(row.id);
        // What a simulated adapter made up is never handed to a real one as said.
        if (isInternalRow(row)) omitted.push({ id: row.id, why: "lead_working" });
        else if (answered?.status !== "completed") omitted.push({ id: row.id, why: "incomplete" });
        else if (answered.simulated === 1 && !simulated) omitted.push({ id: row.id, why: "simulated" });
        else if (answered.participant_id === seat.id) messages.push({ id: row.id, role: "assistant", text: row.body });
        else {
          const author = answered.participant_id ? records.byId("participants", answered.participant_id) : null;
          messages.push({ id: row.id, role: "peer", name: (seatAiName(author) || author?.role_label || row.author_label || "Another AI").trim(), text: row.body });
        }
      } else {
        omitted.push({ id: row.id, why: "not_a_turn" });
      }
    }
    const project = conversation.project_id ? records.byId("projects", conversation.project_id) : null;
    const instructions = project?.instructions ?? "";
    const chars = messages.reduce((sum, message) => sum + message.text.length, instructions.length);
    return { messages, omitted, filesNotSent, instructions, chars };
  }

  // One message of the person's, and a request for each member it is for,
  // written together. `retryOf` asks one member again, by the person's choice.
  function beginGroup({ conversation, text, to, retryOf, instance, limits, state, skipped = [], skillIds = null, attach = null, brief = null, from = null }) {
    let previous = null;
    let chosen;
    const picked = retryOf === null ? chooseSkills(conversation, skillIds) : { ok: true, refs: [] };
    if (!picked.ok) return picked;
    if (retryOf !== null) {
      previous = need(retryOf);
      if (previous.conversation_id !== conversation.id) throw new InputError("That request does not belong to this conversation.");
      if (!hasEnded(previous.status) || previous.status === "completed") return refuse("not_again", "Only a request that ended without completing can be made again.");
      const later = db.get("SELECT id FROM requests WHERE conversation_id = ? AND participant_id IS ? AND rowid > (SELECT rowid FROM requests WHERE id = ?) LIMIT 1", conversation.id, previous.participant_id, previous.id);
      const newer = db.get("SELECT id FROM messages WHERE conversation_id = ? AND author_kind = 'person' AND seq > (SELECT seq FROM messages WHERE id = ?) LIMIT 1", conversation.id, previous.message_id);
      if (later || newer) return refuse("not_again", "Only the last answer of the chat can be asked again.");
      // A discussion that went on without it is not taken back to its start (D358).
      if (previous.talk_id && wentOn(previous)) return refuse("not_again", "The discussion went on without that answer. Write to them again instead.");
      chosen = pickMembers(state, [previous.participant_id]);
    } else {
      if (text.trim() === "" && !hasFiles(conversation.id, attach)) return refuse("empty", "There is nothing to send: no text and no file.");
      chosen = pickMembers(state, to);
    }
    if (!chosen.ok) return chosen.refusal;
    if (chosen.members.length === 0) return refuse("not_available", "Nobody this message is for can take it now. Nothing was sent.");
    if (openOf(conversation.id)) return refuse("busy", "The AIs are still answering in this chat. Stop them, or wait for them to finish. Nothing was sent.");
    if (open().length + chosen.members.length > limits.concurrent) return refuse("too_many_running", `This would run more than ${plural(limits.concurrent, "request")} at once, which is this app\u{2019}s limit. Nothing was sent.`);
    if (state.budget.used + chosen.members.length > limits.requestsPerDay) return refuse("budget_exhausted", `This app\u{2019}s own limit of ${plural(limits.requestsPerDay, "request")} in 24 hours would be passed. Nothing was sent. This is not a provider\u{2019}s quota.`);

    const messageId = previous ? previous.message_id : newId("msg");
    const made = [];
    // A message to two AIs or more of a brainstorm starts a discussion, while
    // the person has Discuss on (D358). A brief is written by one of them.
    const discusses = Boolean(talks) && state.brainstorm && previous === null && brief === null && conversation.discuss === 1 && chosen.members.length >= 2;
    let talkId = previous?.talk_id ?? null;
    let refusal = null;
    try {
      records.tx(() => {
        const at = records.iso();
        if (!previous) {
          const attached = Array.isArray(attach) ? attach.map((assetId) => records.byId("assets", assetId)).filter(Boolean) : records.assetsOfDraft(conversation.id);
          const names = chosen.members.map((member) => member.name);
          // Those who sat this round out because they were at their limit, by name and why.
          const atTheirLimit = state.members.filter((member) => member.backAt !== null && member.backAt !== undefined && (to === null || to === undefined)).map((member) => ({ name: member.name, why: member.why }));
          const sat = [...(Array.isArray(skipped) ? skipped : []), ...atTheirLimit].slice(0, 12).map((entry) => ({ name: short(String(entry.name ?? "An AI"), 40), why: short(String(entry.why ?? ""), 300) }));
          records.insert("messages", { id: messageId, conversation_id: conversation.id, seq: records.nextSeq(conversation.id), author_kind: "person", author_label: "You", body: text, meta_json: JSON.stringify({ to: chosen.members.map((member) => member.seat.id), toNames: names, ...(sat.length ? { satOut: sat } : {}), ...(picked.refs.length ? { skills: picked.refs } : {}), ...(brief ? { brief } : {}), ...(from ? { from } : {}) }), delivery: "local_only", origin: "local", created_at: at });
          if (picked.refs.length) skills.markUsed(picked.refs);
          attached.forEach((asset, position) => records.insert("message_assets", { message_id: messageId, asset_id: asset.id, position }));
          if (!Array.isArray(attach)) {
            db.run("DELETE FROM draft_assets WHERE conversation_id = ?", conversation.id);
            db.run("DELETE FROM drafts WHERE conversation_id = ?", conversation.id);
          }
          records.event({ type: "message.added", projectId: conversation.project_id, conversationId: conversation.id, subjectId: messageId, summary: `You wrote a message to ${names.join(", ")}${attached.length ? ` with ${plural(attached.length, "file")}` : ""}. It was saved on this computer.`, data: { characters: text.length, to: names, files: attached.map((asset) => asset.id) } });
        }
        if (discusses || (brief !== null && talks)) talkId = talks.begin({ conversationId: conversation.id, messageId, kind: brief === null ? "discussion" : "brief", seats: chosen.members.map((member) => member.seat.id), instance });
        for (const member of chosen.members) {
          const id = newId("req");
          const input = composeGroupInput(conversation, messageId, member.seat, member.adapter.simulated === true);
          const memberWork = workOfChat(conversation, member.adapter);
          const filed = shapeWithFiles(conversation, input, previous ? (db.get("SELECT body FROM messages WHERE id = ?", messageId)?.body ?? "") : text, limits, { readNotes: memberWork !== null }, member.adapter, messageId);
          if (filed.refusal) {
            refusal = { ...filed.refusal, message: filed.refusal.message };
            throw refusal;
          }
          const shaped = filed.shaped;
          const group = groupFor(state, member);
          if (memberWork && shaped.notes.some((note) => note.more)) memberWork.notes = true;
          const record = {
            to: contextOf(member.connection, member.adapter),
            group,
            ...(memberWork ? { tools: memberWork.tools } : {}),
            messages: shaped.messages.map((message) => ({ id: message.id, role: message.role, ...(message.name ? { name: message.name } : {}), chars: message.text.length })),
            ...shapedRecord(shaped),
            omitted: input.omitted,
            filesNotSent: filed.notSent,
            ...(filed.carried.length ? { files: filed.carried } : {}),
            instructionsChars: input.instructions.length,
          };
          records.insert("requests", {
            id,
            conversation_id: conversation.id,
            message_id: messageId,
            retry_of: previous?.id ?? null,
            participant_id: member.seat.id,
            connection_id: member.connection.id,
            adapter: member.adapter.id,
            simulated: member.adapter.simulated === true ? 1 : 0,
            model: member.seat.model,
            effort_requested: member.seat.effort ?? null,
            effort_applied: member.described.effort.applied,
            owner_instance: instance,
            status: "queued",
            input_json: JSON.stringify(record),
            input_chars: shaped.chars,
            limits_json: JSON.stringify(limits),
            ...(talkId ? { talk_id: talkId, talk_round: 1, talk_kind: previous?.talk_kind ?? (brief === null ? "answer" : "brief") } : {}),
            created_at: at,
          });
          records.event({
            type: previous ? "request.made_again" : "request.created",
            projectId: conversation.project_id,
            conversationId: conversation.id,
            subjectId: id,
            summary: short(`${previous ? `You asked ${member.name} again` : `A request was made for your message to ${member.name}`}: to ${adapterName(member.adapter)}, model \u{201c}${member.seat.model}\u{201d}, carrying ${plural(shaped.messages.length, "message")}${shaped.notes.length ? ` and ${plural(shaped.notes.length, "note")} from memory` : ""}${shaped.recap ? `, with a recap of ${plural(shaped.recap.ids.length, "earlier message")}` : ""} (${shaped.chars} characters). It has not been sent yet.`, 500),
            data: { requestId: id, retryOf: previous?.id ?? null, adapter: member.adapter.id, simulated: member.adapter.simulated === true, model: member.seat.model, effortApplied: member.described.effort.applied, ...record },
          });
          made.push({
            requestId: id,
            messageId,
            adapter: member.adapter,
            package: Object.freeze({
              requestId: id,
              connection: Object.freeze({ id: member.connection.id, label: member.connection.label, provider: member.connection.provider, route: member.connection.route }),
              model: member.seat.model,
              effort: member.described.effort.applied,
              instructions: input.instructions,
              group: Object.freeze({ ...group, others: Object.freeze([...group.others]) }),
              input: turnsOf(shaped),
              limits: Object.freeze({ outputChars: limits.outputChars }),
              ...packedWork(memberWork),
            }),
            who: member.name,
          });
        }
        records.update("conversations", conversation.id, { updated_at: at });
      });
    } catch (error) {
      if (error === refusal) return refusal;
      throw error;
    }
    const all = made.map((one) => ({ ...one, request: byId(one.requestId) }));
    return previous ? { ok: true, ...all[0] } : { ok: true, group: true, messageId, made: all };
  }

  const wentOn = (request) => Boolean(db.get("SELECT 1 AS y FROM requests WHERE talk_id = ? AND (talk_round > 1 OR talk_kind <> ?) LIMIT 1", request.talk_id, request.talk_kind));

  // ---- a turn the app asks for in a brainstorm (H8, D358) ------------------------------
  // One request to one AI of the discussion: a later round, the summary, or
  // the check or correction of a brief. It carries the chat up to now, every
  // complete answer of the others included, and the app's own words last.
  // `skip`: messages left out because the app's words hold them already.
  function beginTalkTurn({ talkId, seatId, kind, round, words, tools = false, skip = [], instance, limits }) {
    const talk = talks?.byId(talkId) ?? null;
    if (!talk || talk.state === "done") throw new InputError("That discussion is over.");
    const conversation = records.byId("conversations", talk.conversation_id);
    const state = sendState(conversation, limits);
    if (!state.available) return refuse("not_available", state.reason);
    // A brief of a chat with one AI is written by that AI, and by it alone.
    const member = state.group ? state.members.find((one) => one.seat.id === seatId) : state.seat?.id === seatId ? { seat: state.seat, name: aiName(state), connection: state.connection, adapter: state.adapter, described: state.described, canRun: true } : null;
    if (!member) return refuse("not_available", "That AI is no longer in this chat.");
    if (!member.canRun) return refuse("not_available", `${member.name} cannot be asked now: ${member.why}`);
    if (openOf(conversation.id)) return refuse("busy", "An answer is still coming in this chat.");
    if (open().length >= limits.concurrent) return refuse("too_many_running", `${plural(limits.concurrent, "request is", "requests are")} already running, which is this app\u{2019}s limit.`);
    if (state.budget.used >= limits.requestsPerDay) return refuse("budget_exhausted", `This app\u{2019}s own limit of ${plural(limits.requestsPerDay, "request")} in 24 hours is used up. This is not a provider\u{2019}s quota.`);
    const simulated = member.adapter.simulated === true;
    const input = composeGroupInput(conversation, null, member.seat, simulated);
    input.messages = input.messages.filter((message) => !skip.includes(message.id));
    const work = tools ? workOfChat(conversation, member.adapter) : null;
    const text = db.get("SELECT body FROM messages WHERE id = ?", talk.message_id)?.body ?? "";
    const filed = shapeWithFiles(conversation, input, text, { ...limits, inputChars: limits.inputChars - words.length }, { readNotes: work !== null, about: talk.message_id, brief: kind === "brief_fix" }, member.adapter, talk.message_id);
    if (filed.refusal) return filed.refusal.code === "input_too_large" ? refuse("input_too_large", "The chat no longer fits in one request.") : filed.refusal;
    const shaped = { ...filed.shaped, turns: [...filed.shaped.turns, { role: "app", text: words }], chars: filed.shaped.chars + words.length };
    if (work && shaped.notes.some((note) => note.more)) work.notes = true;
    const group = state.group ? groupFor(state, member) : directGroup(conversation, member.seat);
    const id = newId("req");
    const record = {
      to: contextOf(member.connection, member.adapter),
      ...(group ? { group } : {}),
      talk: { id: talk.id, round, kind, words },
      ...(work ? { tools: work.tools } : {}),
      messages: shaped.messages.map((message) => ({ id: message.id, role: message.role, ...(message.name ? { name: message.name } : {}), chars: message.text.length })),
      ...shapedRecord(shaped),
      omitted: input.omitted,
      filesNotSent: filed.notSent,
      ...(filed.carried.length ? { files: filed.carried } : {}),
      instructionsChars: input.instructions.length,
    };
    records.tx(() => {
      const at = records.iso();
      records.insert("requests", {
        id,
        conversation_id: conversation.id,
        message_id: talk.message_id,
        participant_id: member.seat.id,
        connection_id: member.connection.id,
        adapter: member.adapter.id,
        simulated: simulated ? 1 : 0,
        model: member.seat.model,
        effort_requested: member.seat.effort ?? null,
        effort_applied: member.described.effort.applied,
        owner_instance: instance,
        status: "queued",
        input_json: JSON.stringify(record),
        input_chars: shaped.chars,
        limits_json: JSON.stringify(limits),
        talk_id: talk.id,
        talk_round: round,
        talk_kind: kind,
        created_at: at,
      });
      records.event({
        actor: "app",
        type: "request.created",
        projectId: conversation.project_id,
        conversationId: conversation.id,
        subjectId: id,
        summary: short(`The app asked ${member.name} ${TALK_WORDS[kind]}${kind === "answer" ? ` (round ${round})` : ""}: to ${adapterName(member.adapter)}, model \u{201c}${member.seat.model}\u{201d}, carrying ${plural(shaped.messages.length, "message")}.`, 600),
        data: { requestId: id, adapter: member.adapter.id, simulated, model: member.seat.model, effortApplied: member.described.effort.applied, ...record },
      });
      records.update("conversations", conversation.id, { updated_at: at });
    });
    return {
      ok: true,
      requestId: id,
      messageId: talk.message_id,
      adapter: member.adapter,
      package: Object.freeze({
        requestId: id,
        connection: Object.freeze({ id: member.connection.id, label: member.connection.label, provider: member.connection.provider, route: member.connection.route }),
        model: member.seat.model,
        effort: member.described.effort.applied,
        instructions: input.instructions,
        ...(group ? { group: Object.freeze({ ...group, others: Object.freeze([...group.others]) }) } : {}),
        input: turnsOf(shaped),
        limits: Object.freeze({ outputChars: limits.outputChars }),
        ...packedWork(work),
      }),
      request: byId(id),
      who: member.name,
    };
  }

  // ---- the requests of a lead's run (H4, D189, D192) ----------------------------------
  // One request of a run: the lead's plan, check or report, or a step for a
  // member. What it carries is worked out by the run, in the main process,
  // and kept here whole as it was given (`given`), so that "What it was
  // given" shows the very text. `carries` names the person's message when it
  // goes with the request (the goal, to the lead's plan). The same limits as
  // any request hold: at most one open request for each AI of the chat, the
  // app's limit of requests at once, and the size of one. The limit in 24
  // hours is not a run's: its own answers, time and rounds bound it (D362).
  // The models an AI's connection lists now, with the efforts each takes, as
  // its adapter's own catalog said at its last check (D294). A name somebody
  // typed is not among them.
  function listedModels(connectionId) {
    const connection = isId(connectionId, "con") ? records.byId("connections", connectionId) : null;
    if (!connection || connection.removed_at) return [];
    return modelChoices(connection, records.connectionModels(), knownAdapters, simulatedAdapters, authOf)
      .filter((choice) => choice.verified)
      .map((choice) => ({ model: choice.model, efforts: choice.efforts }));
  }

  function beginWork({ conversationId, seatId, messageId, instructions = "", turns, given, carries = null, purpose, runId, taskId = null, work = null, instance, limits, choice = null, judge = false, aside = false }) {
    const conversation = isId(conversationId, "cnv") ? records.byId("conversations", conversationId) : null;
    if (!conversation) throw new InputError("That conversation does not exist.");
    // A judge (D310) has a seat of its own, off the chat's team.
    const judgeRow = judge && isId(seatId, "par") ? db.get("SELECT * FROM participants WHERE id = ? AND conversation_id = ? AND duty = 'judge'", seatId, conversation.id) : null;
    if (judge && (!judgeRow || conversation.mode !== "orchestra" || !work)) return refuse("not_available", "That judge has no seat in this chat. Nothing was sent.");
    // The lead answering the person beside the run's work has one too (D353).
    const asideRow = aside && isId(seatId, "par") ? db.get("SELECT * FROM participants WHERE id = ? AND conversation_id = ? AND duty = 'lead_aside'", seatId, conversation.id) : null;
    if (aside && (!asideRow || conversation.mode !== "orchestra")) return refuse("not_available", "The lead has no seat to answer from in this chat. Nothing was sent.");
    const state = judge ? null : sendState(conversation, limits);
    if (!judge && (!state.available || !state.group)) return refuse("not_available", `${state.reason ?? "This chat has no team."} Nothing was sent.`);
    const member = judge || aside ? memberOfSeat(conversation, judge ? judgeRow : asideRow) : state.members.find((candidate) => candidate.seat.id === seatId);
    if (!member) return refuse("not_available", "That AI is no longer in this chat. Nothing was sent.");
    // With a model of the step's own, that model's limits count, not the seat's (D362).
    const now = choice?.model && choice.model !== member.seat.model ? memberOfSeat(conversation, { ...member.seat, model: choice.model }) : member;
    if (!now.canRun) return refuse("not_available", `${member.name} cannot be sent to now: ${now.why} Nothing was sent.`);
    if (db.get("SELECT 1 AS x FROM requests WHERE conversation_id = ? AND participant_id = ? AND ended_at IS NULL", conversation.id, seatId)) return refuse("busy", `${member.name} is still working on something in this chat. Nothing was sent.`);
    if (open().length >= limits.concurrent) return refuse("too_many_running", `${plural(limits.concurrent, "request is", "requests are")} already running, which is this app\u{2019}s limit. Nothing was sent.`);
    const chars = turns.reduce((sum, turn) => sum + turn.text.length, instructions.length);
    if (chars > limits.inputChars) return refuse("input_too_large", `This would carry ${chars} characters, and one request may carry ${limits.inputChars}. Nothing was sent.`);
    // The lead's choice for a step (D294): a model the AI's own catalog lists
    // and an effort that model takes; otherwise what the person chose for
    // the seat. An effort the catalog does not list is not applied.
    let model = member.seat.model;
    let effortRequested = member.seat.effort ?? null;
    let effortApplied = member.described.effort.applied;
    if (choice && (choice.model || choice.effort)) {
      const wantModel = choice.model || member.seat.model;
      const wantEffort = choice.effort || (wantModel === member.seat.model ? (member.seat.effort ?? null) : null);
      const described = describeAssignment({ ...member.seat, model: wantModel, effort: wantEffort }, records.connections(), records.connectionModels(), knownAdapters, simulatedAdapters, authOf);
      if (!described.canRun) return refuse("not_available", `${member.name} does not list the model \u{201c}${wantModel}\u{201d} now. Nothing was sent.`);
      model = wantModel;
      effortRequested = wantEffort;
      effortApplied = described.effort.applied;
    }
    const id = newId("req");
    const group = judge ? { self: member.name, others: [] } : groupFor(state, member);
    const record = {
      to: contextOf(member.connection, member.adapter),
      group,
      run: { runId, taskId, purpose },
      messages: (carries ? [carries].flat() : []).map((messageId) => ({ id: messageId, role: "user", chars: db.get("SELECT length(body) AS n FROM messages WHERE id = ?", messageId)?.n ?? 0 })),
      given: given.map((entry) => ({ from: String(entry.from), text: String(entry.text), ...(entry.kind === "skill" ? { kind: "skill" } : {}) })),
      ...(work ? { work: { folder: work.folder, tools: work.tools } } : {}),
      instructionsChars: instructions.length,
    };
    records.tx(() => {
      const at = records.iso();
      records.insert("requests", {
        id,
        conversation_id: conversation.id,
        message_id: messageId,
        participant_id: member.seat.id,
        connection_id: member.connection.id,
        adapter: member.adapter.id,
        simulated: member.adapter.simulated === true ? 1 : 0,
        model,
        effort_requested: effortRequested,
        effort_applied: effortApplied,
        owner_instance: instance,
        status: "queued",
        input_json: JSON.stringify(record),
        input_chars: chars,
        limits_json: JSON.stringify(limits),
        run_id: runId,
        task_id: taskId,
        purpose,
        created_at: at,
      });
      records.event({
        type: "request.created",
        projectId: conversation.project_id,
        conversationId: conversation.id,
        runId,
        subjectId: id,
        summary: short(`A request was made for ${member.name} (${judge ? "a judge of the run" : (PURPOSE_WORDS[purpose] ?? purpose)}): to ${adapterName(member.adapter)}, model \u{201c}${model}\u{201d}${effortApplied ? `, effort ${effortApplied}` : ""}, ${chars} characters${work ? `, with ${toolList(work.tools)}` : ""}. It has not been sent yet.`, 500),
        data: { requestId: id, adapter: member.adapter.id, simulated: member.adapter.simulated === true, model, effortApplied, runId, taskId, purpose, chars, ...(work ? { tools: work.tools } : {}) },
      });
    });
    return {
      ok: true,
      requestId: id,
      messageId,
      adapter: member.adapter,
      name: member.name,
      request: byId(id),
      package: Object.freeze({
        requestId: id,
        connection: Object.freeze({ id: member.connection.id, label: member.connection.label, provider: member.connection.provider, route: member.connection.route }),
        model,
        effort: effortApplied,
        instructions,
        group: Object.freeze({ self: group.self, others: Object.freeze([...group.others]) }),
        input: Object.freeze(turns.map((turn) => Object.freeze({ role: turn.role, text: turn.text, ...(turn.name ? { name: turn.name } : {}) }))),
        limits: Object.freeze({ outputChars: limits.outputChars }),
        work: work ? Object.freeze({ ...packedWork(work).work, role: "member", ...(judge ? { judge: true } : {}), ...(work.looks === true ? { looks: true } : {}) }) : Object.freeze({ role: "lead", folder: null, tools: Object.freeze({ web: false, files: false, commands: false }) }),
      }),
    };
  }
  const TALK_WORDS = { answer: "to answer the others", stand: "to write down where they stand", brief: "to write the brief", brief_check: "to check the brief", brief_fix: "to correct the brief" };
  const PURPOSE_WORDS = { lead_plan: "the lead\u{2019}s plan", lead_check: "the lead\u{2019}s check", lead_report: "the lead\u{2019}s report", step: "a step of the run" };
  const toolList = (tools) => [tools.web && "the web", tools.files && "files in the run\u{2019}s folder", tools.commands && "commands in its sandbox"].filter(Boolean).join(", ") || "no tools";

  // What a request carries: the message it is made for, and of what came
  // before it only what was already handed over here, to this connection as
  // it is now described and bound, with the whole replies that came back.
  //
  // A message that was saved on this computer and never handed over is not
  // carried by a later request: writing a new message sends that message, and
  // nothing that was kept back before. Nor is what was exchanged under
  // another connection, adapter, provider or route. A reply that did not
  // complete is left out too, so that a cut-off text is never handed back as
  // if it had been said. Everything left out is counted, with the reason.
  // A direct chat's AI is told who stood in for it while it was at its limit.
  function directGroup(conversation, seat) {
    const names = [...new Set(standInSeats(conversation.id).filter((other) => db.get("SELECT 1 AS x FROM requests WHERE participant_id = ? AND status = 'completed' LIMIT 1", other.id)).map((other) => other.role_label))];
    if (names.length === 0) return null;
    return { self: seat.role_label || "Assistant", others: names, standIns: names };
  }

  function composeInput(conversation, lastMessageId, to) {
    const rows = db.all("SELECT id, seq, author_kind, body, origin, meta_json FROM messages WHERE conversation_id = ? ORDER BY seq", conversation.id);
    const cut = rows.findIndex((row) => row.id === lastMessageId);
    // What a stand-in of this chat said and was given belongs to the chat (H3, D183).
    const standIns = new Set(standInSeats(conversation.id).map((seat) => seat.id));
    // The person's messages that a request really handed over: here, and anywhere.
    const handedHere = new Set();
    const handedAnywhere = new Set();
    for (const request of handedIn(conversation.id)) {
      const here = sameContext(request.to, to) || standIns.has(request.participantId);
      for (const id of request.ids) {
        handedAnywhere.add(id);
        if (here) handedHere.add(id);
      }
    }
    const messages = [];
    const omitted = [];
    let filesNotSent = 0;
    for (const row of cut >= 0 ? rows.slice(0, cut + 1) : rows) {
      if (row.origin === "fixture") {
        omitted.push({ id: row.id, why: "sample" });
      } else if (row.origin === "import") {
        const turn = importedTurn(row, to?.adapter ?? null);
        if (turn) messages.push(turn);
        else omitted.push({ id: row.id, why: "not_a_turn" });
        if (row.author_kind === "person") filesNotSent += db.get("SELECT count(*) AS n FROM message_assets WHERE message_id = ?", row.id).n;
      } else if (row.author_kind === "person") {
        if (row.id !== lastMessageId && !handedHere.has(row.id)) {
          omitted.push({ id: row.id, why: handedAnywhere.has(row.id) ? "other_context" : "not_sent" });
          continue;
        }
        if (row.body.trim() !== "" || db.get("SELECT 1 AS y FROM message_assets WHERE message_id = ?", row.id)) messages.push({ id: row.id, role: "user", text: row.body });
        filesNotSent += db.get("SELECT count(*) AS n FROM message_assets WHERE message_id = ?", row.id).n;
      } else if (row.author_kind === "participant") {
        const answered = replyOf(row.id);
        if (isInternalRow(row)) omitted.push({ id: row.id, why: "lead_working" });
        else if (answered?.status !== "completed") omitted.push({ id: row.id, why: "incomplete" });
        else if (standIns.has(answered.participant_id)) messages.push({ id: row.id, role: "peer", name: records.byId("participants", answered.participant_id)?.role_label ?? "Another AI", text: row.body });
        else if (!sameContext(factsOf(answered).to, to)) omitted.push({ id: row.id, why: "other_context" });
        else messages.push({ id: row.id, role: "assistant", text: row.body });
      } else {
        omitted.push({ id: row.id, why: "not_a_turn" });
      }
    }
    const project = conversation.project_id ? records.byId("projects", conversation.project_id) : null;
    const instructions = project?.instructions ?? "";
    const chars = messages.reduce((sum, message) => sum + message.text.length, instructions.length);
    return { messages, omitted, filesNotSent, instructions, chars };
  }

  // ---- making a request ------------------------------------------------------------
  // The person's message and the request for it are written together: either
  // both are there, or neither is. `body` is the only thing here that the
  // page wrote. `retryOf` is a request to make again, by the person's choice.
  // `attach`, for a message that waited in the queue: the files it was queued
// with, by id. Then the draft and its files are left as they are: they are
// what the person is writing next.
  function begin({ conversationId, body = null, to = null, retryOf = null, instance, limits, standIn = false, skipped = [], skillIds = null, attach = null, brief = null, from = null }) {
    const conversation = isId(conversationId, "cnv") ? records.byId("conversations", conversationId) : null;
    if (!conversation) throw new InputError("That conversation does not exist.");
    // What the page wrote is checked before anything else is looked at.
    const text = retryOf === null ? block(body, { field: "The message", max: LIMITS.body, required: false }) : null;
    const state = sendState(conversation, limits);
    if (!state.available) return refuse("not_available", `${state.reason} Nothing was sent.`);
    if (brief !== null && ((state.group && !state.brainstorm) || retryOf !== null)) return refuse("not_a_brief", "A brief is written in a brainstorm, or in a chat with one AI. Nothing was sent.");
    if (state.group) return beginGroup({ conversation, text, to, retryOf, instance, limits, state, skipped, skillIds, attach, brief, from });
    const picked = retryOf === null ? chooseSkills(conversation, skillIds) : { ok: true, refs: [] };
    if (!picked.ok) return picked;
    // Signed in, allowed to use and in date at this very moment: asked here,
    // where the request is made, and not taken from what a picture showed.
    if (standIn !== true && needsSignIn(state.adapter) && signedIn(state.connection.id) !== true) {
      return refuse("not_signed_in", "The assistant\u{2019}s connection is not signed in, or its sign-in has run out. Nothing was sent.");
    }
    if (openOf(conversation.id)) return refuse("busy", "A request is still running in this conversation. Stop it, or wait for it to end. Nothing was sent.");
    if (open().length >= limits.concurrent) return refuse("too_many_running", `${plural(limits.concurrent, "request is", "requests are")} already running, which is this app\u{2019}s limit. Nothing was sent.`);
    if (state.budget.used >= limits.requestsPerDay) {
      return refuse("budget_exhausted", `This app\u{2019}s own limit of ${plural(limits.requestsPerDay, "request")} in 24 hours is used up. Nothing was sent. This is not a provider\u{2019}s quota.`);
    }

    let previous = null;
    if (retryOf !== null) {
      previous = need(retryOf);
      if (previous.conversation_id !== conversation.id) throw new InputError("That request does not belong to this conversation.");
      if (!hasEnded(previous.status) || previous.status === "completed") return refuse("not_again", "Only a request that ended without completing can be made again.");
      if (latestOf(conversation.id).id !== previous.id) return refuse("not_again", "Only the last request of a conversation can be made again.");
    } else if (text.trim() === "" && !hasFiles(conversation.id, attach)) {
      return refuse("empty", "There is nothing to send: no text and no file.");
    }

    // Another AI answers in place of the chat's own, which is at its limit.
    // Worked out here, from the records: the page never names who stands in.
    let standing = null;
    if (standIn === true) {
      const chosen = standInFor(state);
      if (!chosen) return refuse("no_stand_in", "No other AI of yours can answer now. Nothing was sent.");
      standing = { chosen, for: aiName(state), backAt: atLimit(state.connection.id, state.model) };
    }
    const { seat: ownSeat, connection: ownConnection, adapter: ownAdapter, described } = state;
    const id = newId("req");
    const messageId = previous ? previous.message_id : newId("msg");
    let made = null;
    let refusal = null;
    try {
      records.tx(() => {
        const at = records.iso();
        if (!previous) {
          const attached = Array.isArray(attach) ? attach.map((assetId) => records.byId("assets", assetId)).filter(Boolean) : records.assetsOfDraft(conversation.id);
          records.insert("messages", { id: messageId, conversation_id: conversation.id, seq: records.nextSeq(conversation.id), author_kind: "person", author_label: "You", body: text, ...(picked.refs.length || brief ? { meta_json: JSON.stringify({ ...(picked.refs.length ? { skills: picked.refs } : {}), ...(brief ? { brief } : {}) }) } : {}), delivery: "local_only", origin: "local", created_at: at });
          if (picked.refs.length) skills.markUsed(picked.refs);
          attached.forEach((asset, position) => records.insert("message_assets", { message_id: messageId, asset_id: asset.id, position }));
          if (!Array.isArray(attach)) {
            db.run("DELETE FROM draft_assets WHERE conversation_id = ?", conversation.id);
            db.run("DELETE FROM drafts WHERE conversation_id = ?", conversation.id);
          }
          records.event({
            type: "message.added",
            projectId: conversation.project_id,
            conversationId: conversation.id,
            subjectId: messageId,
            summary: `You wrote a message${attached.length ? ` with ${plural(attached.length, "file")}` : ""}. It was saved on this computer.`,
            data: { characters: text.length, files: attached.map((asset) => asset.id) },
          });
        }
        const seat = standing ? standInSeat(conversation, standing.chosen) : ownSeat;
        const connection = standing ? standing.chosen.connection : ownConnection;
        const adapter = standing ? standing.chosen.adapter : ownAdapter;
        const to = contextOf(connection, adapter);
        const group = standing ? { self: standing.chosen.name, others: [standing.for], standInFor: standing.for } : directGroup(conversation, seat);
        const input = standing ? composeGroupInput(conversation, messageId, seat, adapter.simulated === true) : composeInput(conversation, messageId, to);
        const work = workOfChat(conversation, adapter);
        const filed = shapeWithFiles(conversation, input, text ?? db.get("SELECT body FROM messages WHERE id = ?", messageId)?.body ?? "", limits, { app: Boolean(adapter.describes), readNotes: work !== null }, adapter, messageId);
        if (filed.refusal) {
          refusal = filed.refusal;
          throw refusal;
        }
        const shaped = filed.shaped;
        if (work && shaped.notes.some((note) => note.more)) work.notes = true;
        const record = {
          // What this request is made to. A later request carries a message
          // of this one only if it is made to the same.
          to,
          ...(work ? { tools: work.tools } : {}),
          ...(group ? { group } : {}),
          ...(standing ? { standIn: { for: standing.for, backAt: standing.backAt } } : {}),
          messages: shaped.messages.map((message) => ({ id: message.id, role: message.role, ...(message.name ? { name: message.name } : {}), chars: message.text.length })),
          ...shapedRecord(shaped),
          omitted: input.omitted,
          filesNotSent: filed.notSent,
          ...(filed.carried.length ? { files: filed.carried } : {}),
          instructionsChars: input.instructions.length,
        };
        records.insert("requests", {
          id,
          conversation_id: conversation.id,
          message_id: messageId,
          retry_of: previous?.id ?? null,
          participant_id: seat.id,
          connection_id: connection.id,
          adapter: adapter.id,
          simulated: adapter.simulated === true ? 1 : 0,
          model: seat.model,
          effort_requested: standing ? null : (seat.effort ?? null),
          effort_applied: standing ? null : described.effort.applied,
          owner_instance: instance,
          status: "queued",
          input_json: JSON.stringify(record),
          input_chars: shaped.chars,
          limits_json: JSON.stringify(limits),
          created_at: at,
        });
        records.update("conversations", conversation.id, { updated_at: at });
        const left = [];
        const leftOut = (reasons) => input.omitted.filter((entry) => reasons.includes(entry.why)).length;
        const unsent = leftOut(["not_sent"]);
        const elsewhere = leftOut(["other_context"]);
        const partial = leftOut(["incomplete", "not_a_turn", "sample"]);
        if (unsent > 0) left.push(`${plural(unsent, "earlier message of yours was", "earlier messages of yours were")} left out because ${unsent === 1 ? "it was" : "they were"} saved here and never sent`);
        if (elsewhere > 0) left.push(`${plural(elsewhere, "earlier message was", "earlier messages were")} left out because ${elsewhere === 1 ? "it was" : "they were"} not exchanged on this connection as it is now described`);
        if (partial > 0) left.push(`${plural(partial, "earlier message was", "earlier messages were")} left out because ${partial === 1 ? "it is" : "they are"} not a complete turn`);
        if (filed.notSent > 0) left.push(`${plural(filed.notSent, "attached file is", "attached files are")} not part of it: ${adapter.accepts ? "this AI cannot take them, or they did not fit" : "this AI is not given files"}`);
        if (filed.carried.length > 0) left.push(`it carries ${plural(filed.carried.length, "file")}`);
        records.event({
          type: previous ? "request.made_again" : "request.created",
          projectId: conversation.project_id,
          conversationId: conversation.id,
          subjectId: id,
          summary: short(
            `${standing ? `${standing.chosen.name} was asked in place of ${standing.for}, which is at its plan\u{2019}s limit` : previous ? "You asked for the last request to be made again" : "A request was made for your message"}: to ${adapterName(adapter)}, model \u{201c}${seat.model}\u{201d}, carrying ${plural(shaped.messages.length, "message")}${shaped.notes.length ? ` and ${plural(shaped.notes.length, "note")} from memory` : ""}${shaped.recap ? `, with a recap of ${plural(shaped.recap.ids.length, "earlier message")}` : ""} (${shaped.chars} characters). It has not been sent yet.${left.length ? ` ${capital(left.join("; "))}.` : ""}`,
            500,
          ),
          data: { requestId: id, retryOf: previous?.id ?? null, adapter: adapter.id, simulated: adapter.simulated === true, model: seat.model, effortApplied: standing ? null : described.effort.applied, ...record },
        });
        made = {
          requestId: id,
          messageId,
          adapter,
          // What the adapter is given, and all it is given.
          package: Object.freeze({
            requestId: id,
            connection: Object.freeze({ id: connection.id, label: connection.label, provider: connection.provider, route: connection.route }),
            model: seat.model,
            effort: standing ? null : described.effort.applied,
            instructions: input.instructions,
            ...(group ? { group: Object.freeze({ self: group.self, others: Object.freeze([...group.others]), ...(group.standInFor ? { standInFor: group.standInFor } : {}), ...(group.standIns ? { standIns: Object.freeze([...group.standIns]) } : {}) }) } : {}),
            input: turnsOf(shaped),
            limits: Object.freeze({ outputChars: limits.outputChars }),
            ...packedWork(work),
          }),
          who: adapterName(adapter),
        };
      });
    } catch (error) {
      if (error === refusal) return refusal;
      throw error;
    }
    return { ok: true, ...made, request: byId(id) };
  }

  // ---- as a request runs -----------------------------------------------------------
  const target = (request) => (request.simulated ? "the simulated adapter" : adapterName(adapterById(request.adapter) ?? { id: request.adapter }));
  const scope = (request) => {
    const conversation = records.byId("conversations", request.conversation_id);
    return { projectId: conversation?.project_id ?? null, conversationId: request.conversation_id, subjectId: request.id };
  };
  function move(request, to) {
    if (!canMove(request.status, to)) throw new Error(`A request cannot go from ${request.status} to ${to}.`);
  }

  function dispatched(id) {
    const request = need(id);
    move(request, "dispatched");
    records.tx(() => {
      const at = records.iso();
      records.update("requests", id, { status: "dispatched", dispatched_at: at });
      // A message of the person's was handed to something outside this app
      // only when the adapter is a real one, and only if this request
      // carries it. A message that was left out stays as it reads: not sent.
      if (!request.simulated) {
        const carried = recordOf(request).messages;
        for (const message of Array.isArray(carried) ? carried : []) if (message?.role === "user") records.update("messages", message.id, { delivery: "sent" });
      }
      records.event({
        actor: "app",
        type: "request.dispatched",
        ...scope(request),
        summary: request.simulated ? "The request was given to the simulated adapter. It is a program on this computer and not an AI: nothing left this computer." : `The request was given to ${target(request)}.`,
        data: { requestId: id, simulated: request.simulated === 1 },
      });
    });
    return byId(id);
  }

  // `about` is what the adapter said of how the request runs: who pays for
  // it ("plan" for the person's own plan), the plan's name, and the model.
  function acknowledged(id, providerRef = null, about = {}) {
    const request = need(id);
    move(request, "acknowledged");
    const paidBy = (about.paidBy === "plan" || about.paidBy === "key") && !request.simulated ? about.paidBy : null;
    const runs = [paidBy === "key" ? "It runs on your API key, which its provider bills by use." : paidBy ? `It runs on your plan${about.plan ? ` (${about.plan})` : ""}, not on an API key.` : "", about.model ? `Model: ${about.model}.` : ""].filter(Boolean).join(" ");
    records.tx(() => {
      records.update("requests", id, { status: "acknowledged", acknowledged_at: records.iso(), provider_ref: providerRef });
      records.event({
        actor: request.adapter,
        type: "request.acknowledged",
        ...scope(request),
        summary: `${capital(target(request))} said it has the request.${runs ? ` ${runs}` : ""} No content has arrived yet.`,
        data: { requestId: id, simulated: request.simulated === 1, ...(paidBy ? { paidBy } : {}), ...(about.plan ? { plan: about.plan } : {}), ...(about.model ? { model: about.model } : {}) },
      });
    });
    return byId(id);
  }

  function receiving(id) {
    const request = need(id);
    move(request, "receiving");
    records.tx(() => {
      records.update("requests", id, { status: "receiving", first_content_at: records.iso() });
      records.event({ actor: request.adapter, type: "request.receiving", ...scope(request), summary: `Content began to arrive from ${target(request)}. The response is not complete.`, data: { requestId: id, simulated: request.simulated === 1 } });
    });
    return byId(id);
  }

  // What has arrived so far, kept so that a program that dies leaves it. Not
  // an action of the person's, so it leaves no line in the ledger.
  function checkpoint(id, text) {
    db.run("UPDATE requests SET partial_text = ?, received_chars = ? WHERE id = ? AND ended_at IS NULL", text, text.length, id);
  }

  // What an open request on an API key has cost up to now, about: counted
  // against the person's caps at once, and kept for a program that dies.
  // Gives what may still be spent (D345).
  function spending(id, { cost = null, outputChars = 0, sinceChars = 0 } = {}) {
    const request = byId(id);
    if (!keys || !request) return null;
    const usd = keys.soFar({ adapterId: request.adapter, model: request.model, cost, inputChars: request.input_chars ?? 0, outputChars, sinceChars });
    keys.runs(id, request.connection_id, usd);
    db.run("UPDATE requests SET cost_so_far = ? WHERE id = ? AND ended_at IS NULL", usd, id);
    return keys.roomOf(request.connection_id);
  }
  const paidByKey = (request) => Boolean(keys) && request.simulated !== 1 && recordOf(request).to?.route === "api_key";

  function stopRequested(id) {
    const request = need(id);
    if (hasEnded(request.status) || request.stop_requested_at) return request;
    records.tx(() => {
      records.update("requests", id, { stop_requested_at: records.iso() });
      records.event({ type: "request.stop_requested", ...scope(request), summary: "You asked for the request to be stopped.", data: { requestId: id } });
    });
    return byId(id);
  }

  // The one way a request ends. What arrived becomes a message; the request
  // names it, and is never changed again.
  // Whether a request answers the person's press of Make or Update the brief.
  function briefKindOf(request) {
    if (request.run_id || !request.message_id) return null;
    try {
      const kind = JSON.parse(db.get("SELECT meta_json FROM messages WHERE id = ?", request.message_id)?.meta_json ?? "{}")?.brief?.kind;
      return kind === "make" || kind === "update" ? kind : null;
    } catch {
      return null;
    }
  }

  // An answer of a later round that says only "Nothing new.", the summary and
  // the check of a brief are records, not messages of the chat (D358).
  function talkMeta(request, status, received) {
    if (!request.talk_id) return {};
    if (request.talk_kind === "stand" || request.talk_kind === "brief_check") return { talk: request.talk_kind, internal: true };
    if (request.talk_kind === "answer" && request.talk_round > 1 && status === "completed" && isNothingNew(received)) return { passed: true, internal: true };
    return {};
  }
  function finish(id, { status, reason = null, detail = null, errorCode = null, text = null, stopConfirmed = null, usage = null, sinceChars = 0, recovered = false }) {
    const request = need(id);
    if (!ENDED_STATES.includes(status)) throw new Error(`"${status}" is not a way a request ends.`);
    move(request, status);
    const received = text ?? request.partial_text ?? "";
    const sent = request.dispatched_at !== null;
    const adapter = adapterById(request.adapter);
    let replyId = null;
    records.tx(() => {
      const at = records.iso();
      if (received !== "" || status === "completed") {
        const seat = request.participant_id ? records.byId("participants", request.participant_id) : null;
        replyId = newId("msg");
        records.insert("messages", {
          id: replyId,
          conversation_id: request.conversation_id,
          seq: records.nextSeq(request.conversation_id),
          author_kind: "participant",
          participant_id: request.participant_id,
          author_label: request.simulated ? "Simulated adapter" : (seat?.role_label ?? "Assistant"),
          model_label: request.model,
          body: received,
          meta_json: JSON.stringify({ requestId: id, simulated: request.simulated === 1, complete: status === "completed", ...(["stand", "brief_check"].includes(request.talk_kind) || !briefKindOf(request) ? {} : { brief: briefKindOf(request) }), ...talkMeta(request, status, received), ...(request.run_id ? { runId: request.run_id, taskId: request.task_id, purpose: request.purpose, ...(isInternal(request) ? { internal: true } : {}) } : {}) }),
          delivery: "received",
          // A provider's own words only when a real adapter brought them.
          // What a simulated adapter made up was made on this computer.
          origin: request.simulated ? "local" : "provider",
          created_at: at,
        });
      }
      records.update("requests", id, {
        status,
        reason,
        detail: detail === null ? null : short(String(detail), 400),
        error_code: errorCode,
        reply_message_id: replyId,
        received_chars: received.length,
        partial_text: null,
        // Null where no stop was asked of the adapter.
        stop_confirmed: stopConfirmed === null ? null : stopConfirmed === true ? 1 : 0,
        ended_at: at,
      });
      const ended = byId(id);
      const said = describeRequest(ended);
      records.update("conversations", request.conversation_id, { updated_at: at });

      if (status === "completed" && !request.simulated) {
        const connection = records.byId("connections", request.connection_id);
        if (connection && !connection.verified_at) {
          records.update("connections", connection.id, { verified_at: at, updated_at: at });
          records.event({ actor: request.adapter, type: "connection.verified", subjectId: connection.id, summary: `A complete request finished on \u{201c}${connection.label}\u{201d}. The connection is verified.`, data: { requestId: id } });
        }
      }

      // Usage: a provider's own figures only from a real adapter that gave
      // them. Otherwise the reading is kept as unavailable, with no number.
      if (sent) {
        const about = { scope: "request", conversationId: request.conversation_id, connectionId: request.connection_id, observedAt: at };
        const tokens = usage?.tokens ?? null;
        if (tokens && adapter && adapter.simulated !== true) {
          recordUsage(
            { kind: "tokens", origin: "provider_reported", certainty: "reported", unit: "tokens", value: (tokens.input ?? 0) + (tokens.output ?? 0), detail: { requestId: id, ...tokens }, sourceLabel: `Reported by ${adapter.label ?? adapter.id}`, ...about },
            { adapter: adapter.id },
          );
        } else {
          recordUsage({
            kind: "tokens",
            origin: "app_measured",
            certainty: "unavailable",
            unit: "tokens",
            value: null,
            detail: { requestId: id },
            sourceLabel: request.simulated ? "Simulated adapter: no provider, so nothing to measure" : "The adapter reported no usage for this request",
            ...about,
          });
        }
        // On an API key, what it cost: counted against the person's caps (D345).
        const paid = keys && adapter && adapter.simulated !== true && recordOf(request).to?.route === "api_key"
          ? keys.costOf({ adapterId: adapter.id, model: request.model, cost: usage?.cost ?? null, acknowledged: request.acknowledged_at !== null || received !== "", errorCode, inputChars: request.input_chars ?? 0, outputChars: received.length, sinceChars: status === "completed" ? 0 : sinceChars })
          : null;
        if (paid) recordUsage({ kind: "credits", unit: "USD", ...paid, detail: { requestId: id }, ...about }, { adapter: adapter.id });
      }

      records.event({
        actor: recovered || status === "interrupted" ? "app" : status === "cancelled" ? "person" : request.adapter,
        type: recovered ? "request.closed_after_restart" : "request.ended",
        ...scope(request),
        summary: short(`${recovered ? "A request that was open when the app last stopped was closed" : "The request ended"}: ${said.label.toLowerCase()}. ${said.sentence}`, 600),
        data: { requestId: id, status, reason, errorCode, sent, receivedChars: received.length, replyMessageId: replyId, stopConfirmed: ended.stop_confirmed, simulated: request.simulated === 1 },
      });
    });
    // On record now, so no longer counted as running.
    keys?.ran(id);
    return byId(id);
  }

  // At the start of the app: a request that is still open belongs to a run of
  // the app that is gone. One that was never handed over was not sent; one
  // that was handed over ended in a way nobody saw. Neither is sent again.
  function recover(instance) {
    const closed = [];
    for (const request of open()) {
      if (request.owner_instance === instance) continue;
      const sent = request.dispatched_at !== null;
      closed.push(finish(request.id, { status: sent ? "unknown" : "interrupted", reason: sent ? "app_stopped" : "app_stopped_before_sending", usage: Number.isFinite(request.cost_so_far) ? { cost: { usd: request.cost_so_far, certainty: "estimated" } } : null, recovered: true }));
    }
    return closed;
  }

  // ---- for the page ------------------------------------------------------------------
  // What the adapter said a request ran on, and the tokens it reported.
  // What the chat's ledger and usage say of its requests, each by its id:
  // read once for a whole page of messages, not again for each (D362).
  function saidOfAll(conversationId) {
    const byRequest = (rows, field) => {
      const map = new Map();
      for (const row of rows) {
        const detail = parse(row[field]);
        if (typeof detail?.requestId === "string" && !map.has(detail.requestId)) map.set(detail.requestId, { ...row, detail });
      }
      return map;
    };
    return {
      acknowledged: byRequest(db.all("SELECT data_json FROM events WHERE conversation_id = ? AND type = 'request.acknowledged' ORDER BY id DESC", conversationId), "data_json"),
      tokens: byRequest(db.all("SELECT value, detail_json FROM usage_observations WHERE conversation_id = ? AND kind = 'tokens' AND certainty = 'reported'", conversationId), "detail_json"),
      costs: byRequest(db.all("SELECT value, certainty, detail_json FROM usage_observations WHERE conversation_id = ? AND kind = 'credits' AND unit = 'USD'", conversationId), "detail_json"),
    };
  }

  function aboutOf(request, said = saidOfAll(request.conversation_id)) {
    const data = said.acknowledged.get(request.id)?.detail ?? {};
    const used = said.tokens.get(request.id);
    const cost = data.paidBy === "key" ? said.costs.get(request.id) : null;
    return { plan: data.paidBy === "plan" ? (typeof data.plan === "string" ? data.plan : "your plan") : null, onKey: data.paidBy === "key", cost: cost ? { usd: cost.value, about: cost.certainty !== "reported" } : null, account: accountWords(request.connection_id), ranModel: typeof data.model === "string" ? data.model : null, tokens: used ? used.value : null };
  }
  // Which of the person's accounts a request went to, where an AI has more than one (H6).
  function accountWords(connectionId) {
    const connection = connectionId ? db.get("SELECT * FROM connections WHERE id = ?", connectionId) : null;
    if (!connection?.adapter || adapterById(connection.adapter)?.accounts !== true) return null;
    if (connection.account_dir) return connection.account_name || "Another account";
    return accountsOf(connection.adapter).length > 1 ? connection.account_name || "Mine" : null;
  }

  // What a request was given, for the person to read: who each message is
  // from, what was left out and why, and the text itself, from the records.
  function givenOf(requestId) {
    const request = need(requestId);
    const record = recordOf(request);
    const seat = request.participant_id ? records.byId("participants", request.participant_id) : null;
    const conversation = records.byId("conversations", request.conversation_id);
    const project = conversation?.project_id ? records.byId("projects", conversation.project_id) : null;
    const instructions = project?.instructions ?? "";
    const carried = Array.isArray(record.given)
      ? record.given.map((entry, index) => ({ id: `given-${index}`, role: entry.kind === "skill" ? "skill" : "user", from: String(entry.from ?? ""), text: String(entry.text ?? ""), chars: String(entry.text ?? "").length }))
      : (Array.isArray(record.messages) ? record.messages : []).map((entry) => {
      const row = isId(entry?.id, "msg") ? db.get("SELECT body FROM messages WHERE id = ?", entry.id) : null;
      const from = entry.role === "user" ? "You" : entry.role === "assistant" ? (seatAiName(seat) ?? seat?.role_label ?? "It") : String(entry.name ?? "Another AI");
      return { id: entry.id, role: entry.role, from, text: row?.body ?? "", chars: entry.chars };
    });
    // What it was told it may change in the app (H6), as it was given.
    if (!Array.isArray(record.given) && typeof record.app === "string" && record.app !== "") carried.unshift({ id: "app", role: "app", from: "Conclavier, what you can change", text: record.app, chars: record.app.length });
    // Where the team's build was, and the app's own words of a brainstorm's turn (H8, D358).
    if (!Array.isArray(record.given) && typeof record.here === "string") carried.unshift({ id: "here", role: "app", from: "Conclavier, where the build is", text: record.here, chars: record.here.length });
    if (typeof record.talk?.words === "string") carried.push({ id: "talk", role: "app", from: "Conclavier, for the brainstorm", text: record.talk.words, chars: record.talk.words.length });
    // The skills it was given with the message (H6), each at its own version.
    if (!Array.isArray(record.given) && skills && Array.isArray(record.skills)) {
      carried.unshift(...skills.blocks(record.skills).map((block, index) => ({ id: `skill-${index}`, role: "skill", from: block.from, text: block.text, chars: block.text.length })));
    }
    // The notes it was given, as they read now, and the recap, written again
    // from the same messages as then.
    const notes = (Array.isArray(record.memory) ? record.memory : []).map((noteId) => (isId(noteId, "mem") ? db.get("SELECT id, kind, body, state FROM memory_items WHERE id = ?", noteId) : null)).filter(Boolean);
    const recapIds = Array.isArray(record.recap?.ids) ? record.recap.ids : [];
    const recapText = recapIds.length > 0 ? recapOf(recapIds.map((messageId) => db.get("SELECT author_kind, body FROM messages WHERE id = ?", messageId)).filter(Boolean).map((row) => ({ role: row.author_kind === "person" ? "user" : "assistant", text: row.body }))) : null;
    // The others asked with the same message: none of their answers to it was carried.
    // A run's requests share the goal's message and are not "asked at the same time": none is listed.
    const alongside = request.run_id ? [] : db.all("SELECT r.participant_id FROM requests r WHERE r.message_id = ? AND r.participant_id IS NOT NULL AND r.participant_id IS NOT ?", request.message_id, request.participant_id).map((row) => records.byId("participants", row.participant_id)?.role_label).filter(Boolean);
    const omitted = (Array.isArray(record.omitted) ? record.omitted : []).reduce((counts, entry) => ({ ...counts, [entry.why]: (counts[entry.why] ?? 0) + 1 }), {});
    return {
      requestId: request.id,
      name: seatAiName(seat) ?? seat?.role_label ?? null,
      group: record.group ?? null,
      model: request.model,
      effort: request.effort_applied,
      instructions: instructions.length === record.instructionsChars ? instructions : null,
      instructionsChars: record.instructionsChars ?? 0,
      carried,
      notes: notes.map((note) => ({ id: note.id, kind: note.kind, body: note.body, forgotten: note.state === "forgotten" })),
      recap: recapText ? { messages: recapIds.length, text: recapText } : null,
      standInFor: record.standIn?.for ?? null,
      notGiven: [...new Set(alongside)],
      omitted,
      filesNotSent: record.filesNotSent ?? 0,
      // The files it carried (H6): their names as on record now, and the fingerprint they were sent with.
      files: (Array.isArray(record.files) ? record.files : []).map((file) => ({ name: (isId(file.assetId, "ast") ? db.get("SELECT display_name FROM assets WHERE id = ?", file.assetId)?.display_name : null) ?? "A file", kind: file.kind, bytes: file.bytes })),
      chars: request.input_chars,
      status: request.status,
      ...aboutOf(request),
    };
  }

  function requestView(request, { retry = false, said = undefined } = {}) {
    const words = describeRequest(request);
    const { standIn } = factsOf(request);
    const seat = request.participant_id ? records.byId("participants", request.participant_id) : null;
    return {
      name: seat?.role_label ?? null,
      participantId: request.participant_id,
      ...(hasEnded(request.status) ? aboutOf(request, said?.()) : { plan: null, ranModel: null, tokens: null }),
      id: request.id,
      status: request.status,
      open: !hasEnded(request.status),
      label: words.label,
      sentence: words.sentence,
      sent: words.sent,
      complete: words.complete,
      simulated: request.simulated === 1,
      model: request.model,
      receivedChars: request.received_chars,
      replyMessageId: request.reply_message_id,
      stopRequested: request.stop_requested_at !== null,
      canRetry: retry,
      standInFor: standIn?.for ?? null,
      standInBackAt: standIn?.backAt ?? null,
      errorCode: request.error_code ?? null,
      // For the short words on screen (H3, D178): why it ended, whether a stop was confirmed.
      reason: request.reason ?? null,
      stopConfirmed: request.stop_confirmed === null || request.stop_confirmed === undefined ? null : request.stop_confirmed === 1,
      atLimit: isLimitCode(request.error_code),
      at: request.ended_at ?? request.created_at,
      // A request of a lead's run (H4): which run, which step, and what for.
      runId: request.run_id ?? null,
      taskId: request.task_id ?? null,
      purpose: request.purpose ?? null,
    };
  }

  // What a message has to do with requests: the requests made for it, if it
  // is the person's, or the request it answers, if it is a reply.
  // `context` is one object for all the messages of a page.
  const saidFor = new WeakMap();
  function forMessage(row, context = {}) {
    const said = () => {
      if (!saidFor.has(context)) saidFor.set(context, saidOfAll(row.conversation_id));
      return saidFor.get(context);
    };
    if (row.author_kind === "person") {
      const asked = askedBy(row.id);
      if (asked.length === 0) return null;
      if (context.group === true) {
        // One request for each AI the message was for; the last for each is what stands.
        // Of a discussion, only the first round is asked again, and only while nothing came after it.
        const lastFor = new Map();
        for (const request of asked) if (!request.talk_id || request.talk_round === 1 || request.ended_at === null || request.status !== "completed") lastFor.set(request.participant_id, request);
        const standing = [...lastFor.values()];
        const latestPerson = context.latestPersonId === row.id;
        const views = standing.map((request) => requestView(request, { said, retry: context.canSend === true && latestPerson && hasEnded(request.status) && request.status !== "completed" && !(request.talk_id && wentOn(request)) }));
        const tag = askedTag(standing.find((request) => request.dispatched_at !== null) ?? standing[0]);
        return { tag, requests: views, reply: null };
      }
      const last = asked[asked.length - 1];
      const retry = context.canSend === true && context.latestId === last.id && hasEnded(last.status) && last.status !== "completed";
      return { tag: askedTag(last), requests: asked.map((request) => requestView(request, { said, retry: retry && request.id === last.id })), reply: null };
    }
    const answered = replyOf(row.id);
    if (!answered) return null;
    // In a group chat a reply that did not complete is asked again from under itself,
    // while it is that AI's last answer to the last message.
    const retry =
      context.group === true &&
      context.canSend === true &&
      answered.status !== "completed" &&
      answered.message_id === context.latestPersonId &&
      !(answered.talk_id && wentOn(answered)) &&
      !db.get("SELECT 1 AS x FROM requests WHERE conversation_id = ? AND participant_id IS ? AND rowid > (SELECT rowid FROM requests WHERE id = ?) LIMIT 1", answered.conversation_id, answered.participant_id, answered.id);
    return { tag: replyTag(answered), requests: [], reply: requestView(answered, { said, retry }) };
  }

  return {
    useAppBlock,
    knownAdapters,
    simulatedAdapters,
    adapterById,
    adapterFor,
    accountsOf,
    accountOf,
    accountProblem,
    keptApart,
    mayPick,
    connectionOf,
    needsSignIn,
    recordAuth,
    busy,
    targetOf,
    targetsOf,
    recordCheck,
    recordCatalog,
    sendState,
    budget,
    begin,
    useChatWork(given) {
      chatWork = typeof given === "function" ? given : () => null;
    },
    beginWork,
    beginTalkTurn,
    listedModels,
    judgeSeat,
    leadSeat,
    judgeConnection,
    memberOfSeat,
    dispatched,
    acknowledged,
    receiving,
    checkpoint,
    stopRequested,
    finish,
    recover,
    byId,
    openOf,
    latestOf,
    open,
    requestView,
    forMessage,
    givenOf,
    recordLimits,
    limitsOf,
    atLimit,
    capReached,
    spending,
    paidByKey,
    // What an answer that is running may still cost, or null where its AI is not on a key.
    roomOf: (connectionId) => (keys && onKeyNow(connectionId) ? keys.roomOf(connectionId) : null),
    waitsFor,
    standInFor: (conversationId, limits) => {
      const conversation = isId(conversationId, "cnv") ? records.byId("conversations", conversationId) : null;
      const state = conversation ? sendState(conversation, limits) : null;
      return state?.available && !state.group ? standInFor(state) : null;
    },
    standInSeats,
    wasStandIn: (request) => recordOf(request).standIn !== undefined,
    // Where the newest recap of a long chat starts, for one quiet line on screen (D185).
    recapLine(conversationId) {
      const row = db.get("SELECT id, input_json FROM requests WHERE conversation_id = ? AND json_extract(input_json, '$.recap') IS NOT NULL ORDER BY created_at DESC, rowid DESC LIMIT 1", conversationId);
      const ids = row ? recordOf(row).recap?.ids : null;
      return Array.isArray(ids) && ids.length > 0 ? { afterMessageId: ids.at(-1), count: ids.length, requestId: row.id } : null;
    },
    status: (connection) => connectionStatus(connection, knownAdapters, simulatedAdapters, authOf),
  };
}

function capital(text) {
  return text ? text[0].toUpperCase() + text.slice(1) : text;
}
