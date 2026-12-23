// Opening the workspace's database file, and keeping it whole.
//
// The file is SQLite, through the module that is built into Node and into
// Electron's main process, so there is nothing to install or compile.
//
// What this file promises:
//
//   - A change is whole or absent. Every action runs inside one transaction;
//     if the program dies in the middle, the file comes back as it was before
//     that action began. Finished actions are on disk before they are
//     reported as done (write-ahead log, synchronous = FULL).
//   - A file is never replaced because it could not be read. One that is
//     damaged, belongs to another program, or was written by a newer version
//     of this app is left exactly as it is, and the error says which.
//   - Before the tables of an existing file are changed by a new version, a
//     complete copy of it is put in the backups folder beside it.
//
// No Electron in this file: the tests open it with plain Node.

import { existsSync, mkdirSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { foldText } from "../domain/memory.mjs";
import { APPLICATION_ID, MIGRATIONS } from "./schema.mjs";

export class StoreError extends Error {
  constructor(code, message, detail = {}) {
    super(message);
    this.name = "StoreError";
    this.code = code;
    this.detail = detail;
  }
}

const stamp = (date) => date.toISOString().replace(/[-:]/g, "").replace(/\.\d+Z$/, "Z");

export function openDatabase({ file, migrations = MIGRATIONS, now = () => new Date() }) {
  const latest = migrations[migrations.length - 1].version;
  const existed = existsSync(file) && statSync(file).size > 0;
  if (!existed) mkdirSync(dirname(file), { recursive: true });

  let db;
  try {
    db = new DatabaseSync(file);
  } catch (error) {
    throw new StoreError("cannot_open", `The workspace file could not be opened: ${error.message}`, { file });
  }
  const closeQuietly = () => {
    try {
      db.close();
    } catch {
      // Nothing more can be done for it.
    }
  };
  const refuse = (code, message, detail = {}) => {
    closeQuietly();
    return new StoreError(code, message, { file, ...detail });
  };

  // ---- look, before anything is changed --------------------------------------
  let version = 0;
  if (existed) {
    let applicationId;
    let tables;
    try {
      applicationId = db.prepare("PRAGMA application_id").get().application_id;
      version = db.prepare("PRAGMA user_version").get().user_version;
      tables = db.prepare("SELECT count(*) AS n FROM sqlite_master WHERE type = 'table'").get().n;
    } catch (error) {
      throw refuse("not_a_database", `The workspace file is not a database this app can read. It was left as it is. (${error.message})`);
    }
    if (applicationId !== APPLICATION_ID && (applicationId !== 0 || tables > 0)) {
      throw refuse("foreign_database", "The file at the workspace's place belongs to another program. It was left as it is.", { applicationId });
    }
    if (version > latest) {
      throw refuse(
        "newer_schema",
        `This workspace was last written by a newer version of the app (its tables are at step ${version}; this version knows up to ${latest}). It was left as it is.`,
        { version, latest },
      );
    }
    let check;
    try {
      check = db.prepare("PRAGMA quick_check").all();
    } catch (error) {
      throw refuse("damaged", `The workspace file is damaged and was left as it is. (${error.message})`);
    }
    const first = check[0] ? Object.values(check[0])[0] : null;
    if (check.length !== 1 || first !== "ok") {
      throw refuse("damaged", "The workspace file did not pass its integrity check. It was left as it is.", { check: check.slice(0, 5) });
    }
  }

  // ---- how the file is written -----------------------------------------------
  try {
    db.exec("PRAGMA journal_mode = WAL");
    db.exec("PRAGMA synchronous = FULL");
    db.exec("PRAGMA foreign_keys = ON");
    db.exec("PRAGMA busy_timeout = 4000");
    db.exec("PRAGMA trusted_schema = OFF");
    // LIKE knows only A to Z: the search asks this instead, with words folded already (D362).
    db.function("holds_folded", { deterministic: true }, (text, folded) => (foldText(text).includes(folded) ? 1 : 0));
  } catch (error) {
    throw refuse("cannot_open", `The workspace file could not be prepared for writing: ${error.message}`);
  }

  // ---- bring the tables up to date -------------------------------------------
  const startedAt = version;
  let backupFile = null;
  if (version < latest) {
    if (existed && version > 0) {
      const backups = join(dirname(file), "backups");
      mkdirSync(backups, { recursive: true });
      backupFile = join(backups, `workspace-before-step-${version + 1}-${stamp(now())}.db`);
      try {
        db.exec(`VACUUM INTO '${backupFile.replaceAll("'", "''")}'`);
      } catch (error) {
        throw refuse("backup_failed", `A copy of the workspace could not be made before updating its tables, so nothing was changed. (${error.message})`, { backupFile });
      }
    }
    for (const step of migrations) {
      if (step.version <= version) continue;
      try {
        db.exec("BEGIN IMMEDIATE");
        if (version === 0) db.exec(`PRAGMA application_id = ${APPLICATION_ID}`);
        db.exec(step.sql);
        db.exec(`PRAGMA user_version = ${step.version}`);
        db.exec("COMMIT");
        version = step.version;
      } catch (error) {
        try {
          db.exec("ROLLBACK");
        } catch {
          // The transaction was already gone.
        }
        throw refuse(
          "migration_failed",
          `Updating the workspace's tables to step ${step.version} failed, and that step was undone. The workspace is still at step ${version}. (${error.message})`,
          { step: step.version, version, backupFile },
        );
      }
    }
  }

  // ---- what the rest of the app uses -----------------------------------------
  const prepared = new Map();
  const statement = (sql) => {
    let found = prepared.get(sql);
    if (!found) {
      found = db.prepare(sql);
      prepared.set(sql, found);
    }
    return found;
  };
  let depth = 0;

  return {
    file,
    version,
    created: !existed,
    migratedFrom: existed && startedAt < version ? startedAt : null,
    backupFile,
    run: (sql, ...values) => statement(sql).run(...values),
    get: (sql, ...values) => statement(sql).get(...values),
    all: (sql, ...values) => statement(sql).all(...values),
    exec: (sql) => db.exec(sql),
    get inTransaction() {
      return depth > 0;
    },
    // Everything done inside is kept together, or none of it is kept. Calls
    // made inside another one join it.
    tx(work) {
      if (depth > 0) return work();
      db.exec("BEGIN IMMEDIATE");
      depth = 1;
      try {
        const result = work();
        db.exec("COMMIT");
        return result;
      } catch (error) {
        try {
          db.exec("ROLLBACK");
        } catch {
          // Already undone by the database itself.
        }
        throw error;
      } finally {
        depth = 0;
      }
    },
    close() {
      prepared.clear();
      try {
        db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
      } catch {
        // A checkpoint is housekeeping. What was committed is already safe.
      }
      closeQuietly();
    },
  };
}
