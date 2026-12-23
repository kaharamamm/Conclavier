// Reading and writing the workspace's records. Persistence only: no rule
// about what is allowed lives here. That is service.mjs, which calls these
// inside one transaction per action.
//
// Table and column names below are written in this file. Nothing that comes
// from the page is ever put into the text of a statement; values are bound.

const bind = (value) => (value === undefined ? null : typeof value === "boolean" ? (value ? 1 : 0) : value);
const json = (value) => (value === undefined || value === null ? null : JSON.stringify(value));
export const parse = (text, fallback = null) => {
  if (text === null || text === undefined) return fallback;
  try {
    return JSON.parse(text);
  } catch {
    return fallback;
  }
};


// A message that is shown in the chat: not one of the lead\u2019s internal turns.
const SHOWN = "coalesce(json_extract(meta_json, '$.internal'), 0) = 0";
const CATALOG_ORDER = "coalesce(json_extract(capabilities_json, '$.place'), 1000000), created_at, rowid";

export function createRecords(db, { now = () => new Date() } = {}) {
  const iso = () => now().toISOString();

  const insert = (table, row) => {
    const keys = Object.keys(row);
    db.run(`INSERT INTO ${table} (${keys.join(", ")}) VALUES (${keys.map(() => "?").join(", ")})`, ...keys.map((key) => bind(row[key])));
    return row;
  };
  const update = (table, id, fields, idColumn = "id") => {
    const keys = Object.keys(fields);
    if (keys.length === 0) return 0;
    return db.run(`UPDATE ${table} SET ${keys.map((key) => `${key} = ?`).join(", ")} WHERE ${idColumn} = ?`, ...keys.map((key) => bind(fields[key])), id).changes;
  };
  const byId = (table, id) => db.get(`SELECT * FROM ${table} WHERE id = ?`, id) ?? null;

  return {
    db,
    iso,
    insert,
    update,
    byId,
    tx: (work) => db.tx(work),

    // ---- settings ------------------------------------------------------------
    setting(key, fallback = null) {
      const row = db.get("SELECT value_json FROM settings WHERE key = ?", key);
      return row ? parse(row.value_json, fallback) : fallback;
    },
    setSetting(key, value) {
      db.run(
        "INSERT INTO settings (key, value_json, updated_at) VALUES (?, ?, ?) ON CONFLICT (key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at",
        key,
        JSON.stringify(value),
        iso(),
      );
    },
    settings() {
      return Object.fromEntries(db.all("SELECT key, value_json FROM settings").map((row) => [row.key, parse(row.value_json)]));
    },

    // ---- the ledger ----------------------------------------------------------
    // Written in the same transaction as the change it describes.
    event({ origin = "local", actor = "person", type, projectId = null, conversationId = null, runId = null, taskId = null, subjectId = null, summary, data = null, at = null }) {
      const result = db.run(
        "INSERT INTO events (at, origin, actor, type, project_id, conversation_id, run_id, task_id, subject_id, summary, data_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        at ?? iso(),
        origin,
        actor,
        type,
        projectId,
        conversationId,
        runId,
        taskId,
        subjectId,
        summary,
        json(data),
      );
      return Number(result.lastInsertRowid);
    },
    // Newest first, `limit` rows older than `beforeId`.
    events({ conversationId = null, projectId = null, beforeId = null, limit = 100 }) {
      const where = [];
      const values = [];
      if (conversationId) {
        where.push("conversation_id = ?");
        values.push(conversationId);
      } else if (projectId) {
        where.push("project_id = ?");
        values.push(projectId);
      }
      if (beforeId !== null) {
        where.push("id < ?");
        values.push(beforeId);
      }
      return db.all(`SELECT * FROM events ${where.length ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY id DESC LIMIT ?`, ...values, limit);
    },
    eventCount: () => db.get("SELECT count(*) AS n FROM events").n,

    // ---- projects and conversations ------------------------------------------
    projects: () => db.all("SELECT * FROM projects WHERE archived_at IS NULL ORDER BY position, created_at"),
    nextProjectPosition: () => db.get("SELECT coalesce(max(position), -1) + 1 AS n FROM projects").n,
    conversationsOf: (projectId) => db.all("SELECT * FROM conversations WHERE project_id = ? ORDER BY created_at, rowid", projectId),
    looseConversations: () => db.all("SELECT * FROM conversations WHERE project_id IS NULL ORDER BY coalesce(last_opened_at, created_at) DESC"),
    lastOpenedIn: (projectId) =>
      db.get("SELECT * FROM conversations WHERE project_id = ? AND archived_at IS NULL ORDER BY coalesce(last_opened_at, created_at) DESC LIMIT 1", projectId) ?? null,

    // ---- connections and their models ----------------------------------------
    connections: () => db.all("SELECT * FROM connections WHERE removed_at IS NULL ORDER BY position, created_at"),
    nextConnectionPosition: () => db.get("SELECT coalesce(max(position), -1) + 1 AS n FROM connections").n,
    // In the order the AI's own program listed them at the last check, its
    // default first (D362); one it did not list, or listed before the order
    // was kept, comes after, oldest first.
    connectionModels: () => db.all(`SELECT * FROM connection_models WHERE removed_at IS NULL ORDER BY ${CATALOG_ORDER}`),
    listedModels: (connectionId) =>
      db.all(`SELECT model FROM connection_models WHERE connection_id = ? AND source = 'adapter_catalog' AND removed_at IS NULL ORDER BY ${CATALOG_ORDER}`, connectionId).map((row) => row.model),
    connectionModel: (connectionId, model) => db.get("SELECT * FROM connection_models WHERE connection_id = ? AND model = ?", connectionId, model) ?? null,

    // ---- rosters and presets -------------------------------------------------
    roster: (conversationId, mode) => db.all("SELECT * FROM participants WHERE conversation_id = ? AND mode = ? AND removed_at IS NULL ORDER BY position", conversationId, mode),
    presets: () => db.all("SELECT * FROM presets WHERE removed_at IS NULL ORDER BY seeded DESC, created_at, rowid"),

    // ---- messages ------------------------------------------------------------
    nextSeq: (conversationId) => db.get("SELECT coalesce(max(seq), 0) + 1 AS n FROM messages WHERE conversation_id = ?", conversationId).n,
    // The newest `limit` messages older than `beforeSeq`, oldest first. The
    // lead's planning and checking replies are records of a run, drawn as its
    // plan; they are not messages of the chat (H4).
    messages(conversationId, { beforeSeq = null, limit = 200 } = {}) {
      const rows =
        beforeSeq === null
          ? db.all(`SELECT * FROM messages WHERE conversation_id = ? AND ${SHOWN} ORDER BY seq DESC LIMIT ?`, conversationId, limit)
          : db.all(`SELECT * FROM messages WHERE conversation_id = ? AND seq < ? AND ${SHOWN} ORDER BY seq DESC LIMIT ?`, conversationId, beforeSeq, limit);
      return rows.reverse();
    },
    messageCount: (conversationId) => db.get("SELECT count(*) AS n FROM messages WHERE conversation_id = ?", conversationId).n,
    firstSeq: (conversationId) => db.get("SELECT min(seq) AS n FROM messages WHERE conversation_id = ?", conversationId).n,

    // ---- assets --------------------------------------------------------------
    assetsOfMessage: (messageId) =>
      db.all("SELECT a.* FROM assets a JOIN message_assets m ON m.asset_id = a.id WHERE m.message_id = ? ORDER BY m.position", messageId),
    assetsOfDraft: (conversationId) =>
      db.all("SELECT a.* FROM assets a JOIN draft_assets d ON d.asset_id = a.id WHERE d.conversation_id = ? ORDER BY d.position", conversationId),
    // A project's library is every file of the project. A conversation with no
    // project has a library of its own.
    library: ({ projectId = null, conversationId = null }) =>
      projectId
        ? db.all("SELECT * FROM assets WHERE project_id = ? ORDER BY created_at, rowid", projectId)
        : conversationId
          ? db.all("SELECT * FROM assets WHERE conversation_id = ? AND project_id IS NULL ORDER BY created_at, rowid", conversationId)
          : [],
    draft: (conversationId) => db.get("SELECT * FROM drafts WHERE conversation_id = ?", conversationId) ?? null,

    // ---- delegated work ------------------------------------------------------
    latestRun: (conversationId) => db.get("SELECT * FROM runs WHERE conversation_id = ? ORDER BY created_at DESC, id DESC LIMIT 1", conversationId) ?? null,
    tasksOfRun: (runId) => db.all("SELECT * FROM tasks WHERE run_id = ? ORDER BY position", runId),
    tasksOfMessage: (messageId) => db.all("SELECT * FROM tasks WHERE message_id = ? ORDER BY position", messageId),
    childTasks: (taskId) => db.all("SELECT * FROM tasks WHERE parent_task_id = ? ORDER BY position", taskId),
    runEvents: (runId) => db.all("SELECT * FROM events WHERE run_id = ? ORDER BY id", runId),

    // ---- usage ---------------------------------------------------------------
    usageOf: (conversationId) => db.all("SELECT * FROM usage_observations WHERE conversation_id = ? ORDER BY observed_at", conversationId),

    // ---- counts, for checks --------------------------------------------------
    count: (table, where = "1 = 1", ...values) => db.get(`SELECT count(*) AS n FROM ${table} WHERE ${where}`, ...values).n,
  };
}
