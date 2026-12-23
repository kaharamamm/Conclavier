// The workspace file itself: how it is created, how its tables are brought up
// to date, and what happens to a file that cannot or must not be opened.

import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { StoreError, openDatabase } from "../src/store/db.mjs";
import { APPLICATION_ID, LATEST_VERSION, MIGRATIONS } from "../src/store/schema.mjs";
import { withWorkspace } from "./support/helpers.mjs";

const refusal = (work) => {
  try {
    work();
  } catch (error) {
    return error;
  }
  return null;
};

test("a new workspace file is made at the latest step and marked as this app's", () =>
  withWorkspace("new", (workspace) => {
    const { db } = workspace.open();
    assert.equal(db.created, true);
    assert.equal(db.version, LATEST_VERSION);
    assert.equal(db.get("PRAGMA application_id").application_id, APPLICATION_ID);
    assert.equal(db.get("PRAGMA journal_mode").journal_mode, "wal");
    assert.equal(db.get("PRAGMA synchronous").synchronous, 2, "synchronous is FULL");
    assert.equal(db.get("PRAGMA foreign_keys").foreign_keys, 1);
    assert.equal(db.backupFile, null, "there was nothing to copy");
  }));

test("what was written is there when the file is closed and opened again, and nothing is made twice", () =>
  withWorkspace("reopen", (workspace) => {
    const first = workspace.open();
    const { id } = first.service.createProject({ name: "Kept" });
    const presets = first.service.view().presets.length;
    first.db.close();

    const second = workspace.open();
    assert.equal(second.db.created, false);
    assert.equal(second.db.migratedFrom, null);
    assert.equal(second.service.view().projects.find((project) => project.id === id)?.name, "Kept");
    assert.equal(second.service.view().presets.length, presets, "the starting presets were written once");
    assert.equal(second.service.view().connections.length, 3);
  }));

test("a file written by a newer version of the app is refused and left byte for byte as it was", () =>
  withWorkspace("newer", (workspace) => {
    const { db, service } = workspace.open();
    service.createProject({ name: "From the future" });
    db.close();
    const raw = new DatabaseSync(workspace.file);
    raw.exec(`PRAGMA user_version = ${LATEST_VERSION + 5}`);
    raw.close();
    const before = readFileSync(workspace.file);

    const error = refusal(() => openDatabase({ file: workspace.file }));
    assert.ok(error instanceof StoreError);
    assert.equal(error.code, "newer_schema");
    assert.match(error.message, /newer version of the app/);
    assert.match(error.message, /left as it is/);
    assert.deepEqual(readFileSync(workspace.file), before);
    assert.equal(existsSync(join(dirname(workspace.file), "backups")), false, "nothing was copied or changed");
  }));

test("a file that is not a database is refused and left as it was, not replaced by an empty workspace", () =>
  withWorkspace("garbage", (workspace) => {
    mkdirSync(dirname(workspace.file), { recursive: true });
    const garbage = Buffer.from("this is somebody's file and not a database\n".repeat(200));
    writeFileSync(workspace.file, garbage);

    const error = refusal(() => openDatabase({ file: workspace.file }));
    assert.ok(error instanceof StoreError);
    assert.equal(error.code, "not_a_database");
    assert.deepEqual(readFileSync(workspace.file), garbage);
  }));

test("another program's database at the workspace's place is refused and left as it was", () =>
  withWorkspace("foreign", (workspace) => {
    mkdirSync(dirname(workspace.file), { recursive: true });
    const other = new DatabaseSync(workspace.file);
    other.exec("CREATE TABLE theirs (a TEXT); INSERT INTO theirs VALUES ('their data');");
    other.close();
    const before = readFileSync(workspace.file);

    const error = refusal(() => openDatabase({ file: workspace.file }));
    assert.equal(error?.code, "foreign_database");
    assert.deepEqual(readFileSync(workspace.file), before);

    const check = new DatabaseSync(workspace.file);
    assert.equal(check.prepare("SELECT a FROM theirs").get().a, "their data");
    assert.equal(check.prepare("SELECT count(*) AS n FROM sqlite_master WHERE name = 'projects'").get().n, 0, "no table of ours was added to it");
    check.close();
  }));

// A step after the last one the app has. (Step 2 was made up here until the
// app got a step 2 of its own, in O2-A.)
const NEXT = LATEST_VERSION + 1;
const STEP_NEXT = { version: NEXT, name: "a made-up later step", sql: "ALTER TABLE projects ADD COLUMN colour TEXT;" };

test("before an existing file's tables are changed, a complete copy of it is put beside it", () =>
  withWorkspace("migrate", (workspace) => {
    const first = workspace.open();
    const { id } = first.service.createProject({ name: "Older than the update" });
    first.service.createConversation({ projectId: id, title: "A conversation to keep" });
    const events = first.service.records.eventCount();
    first.db.close();

    const db = openDatabase({ file: workspace.file, migrations: [...MIGRATIONS, STEP_NEXT] });
    try {
      assert.equal(db.version, NEXT);
      assert.equal(db.migratedFrom, LATEST_VERSION);
      assert.equal(db.get("SELECT name FROM projects WHERE id = ?", id).name, "Older than the update");
      assert.equal(db.get("SELECT count(*) AS n FROM events").n, events);
      assert.equal(db.all("PRAGMA table_info(projects)").some((column) => column.name === "colour"), true);

      const backups = readdirSync(join(dirname(workspace.file), "backups"));
      assert.equal(backups.length, 1);
      assert.match(backups[0], new RegExp(`^workspace-before-step-${NEXT}-\\d{8}T\\d{6}Z\\.db$`));
      const copy = new DatabaseSync(join(dirname(workspace.file), "backups", backups[0]));
      assert.equal(copy.prepare("PRAGMA user_version").get().user_version, LATEST_VERSION, "the copy is the file as it was before");
      assert.equal(copy.prepare("SELECT name FROM projects WHERE id = ?").get(id).name, "Older than the update");
      assert.equal(copy.prepare("SELECT count(*) AS n FROM events").get().n, events);
      copy.close();
    } finally {
      db.close();
    }
  }));

test("a step that fails is undone whole: the file stays at the step before, with everything in it", () =>
  withWorkspace("migrate-fail", (workspace) => {
    const first = workspace.open();
    const { id } = first.service.createProject({ name: "Must survive" });
    first.db.close();

    // The first statement would work; the second cannot.
    const broken = { version: NEXT, name: "a step that breaks half way", sql: "ALTER TABLE projects ADD COLUMN colour TEXT; CREATE TABLE settings (again TEXT);" };
    const error = refusal(() => openDatabase({ file: workspace.file, migrations: [...MIGRATIONS, broken] }));
    assert.equal(error?.code, "migration_failed");
    assert.match(error.message, /that step was undone/);
    assert.equal(existsSync(error.detail.backupFile), true, "the copy made beforehand is still there");

    const { db, service } = workspace.open();
    assert.equal(db.version, LATEST_VERSION);
    assert.equal(db.all("PRAGMA table_info(projects)").some((column) => column.name === "colour"), false, "the half that worked was undone too");
    assert.equal(service.view().projects.find((project) => project.id === id)?.name, "Must survive");
  }));

test("the activity ledger can be added to and cannot be changed", () =>
  withWorkspace("ledger", (workspace) => {
    const { db, service } = workspace.open();
    service.createProject({ name: "Ledger" });
    const count = service.records.eventCount();
    assert.ok(count >= 2);

    assert.throws(() => db.run("UPDATE events SET summary = 'rewritten'"), /append-only/);
    assert.throws(() => db.run("DELETE FROM events"), /append-only/);
    assert.throws(() => db.run("DELETE FROM events WHERE id = (SELECT min(id) FROM events)"), /append-only/);
    assert.equal(service.records.eventCount(), count);
    assert.equal(db.get("SELECT count(*) AS n FROM events WHERE summary = 'rewritten'").n, 0);

    // Sample rows are the one exception: they can be taken out again.
    service.records.event({ origin: "fixture", actor: "app", type: "sample.row", summary: "a sample line" });
    assert.equal(db.run("DELETE FROM events WHERE origin = 'fixture'").changes, 1);
    assert.throws(() => db.run("UPDATE events SET origin = 'fixture'"), /append-only/, "a real line cannot be relabelled as sample to delete it");
    assert.equal(service.records.eventCount(), count);
  }));

test("the tables themselves refuse what should not be stored", () =>
  withWorkspace("checks", (workspace) => {
    const { db } = workspace.open();
    const at = new Date().toISOString();
    const reading = (certainty, value) =>
      db.run(
        "INSERT INTO usage_observations (id, kind, origin, certainty, scope, unit, value, source_label, observed_at, recorded_at) VALUES (?, 'tokens', 'app_measured', ?, 'conversation', 'tokens', ?, 'test', ?, ?)",
        `use_${certainty}_${value}`,
        certainty,
        value,
        at,
        at,
      );
    assert.throws(() => reading("unavailable", 5), /CHECK/, "a reading that is unavailable has no value");
    assert.throws(() => reading("reported", null), /CHECK/, "a reading that is reported has one");
    assert.throws(
      () => db.run("INSERT INTO usage_observations (id, kind, origin, certainty, scope, unit, value, source_label, observed_at, recorded_at) VALUES ('use_x', 'wallet', 'app_measured', 'reported', 'conversation', 'tokens', 1, 't', ?, ?)", at, at),
      /CHECK/,
      "there is no universal kind of usage",
    );
    assert.throws(() => db.run("INSERT INTO conversations (id, title, mode, origin, created_at, updated_at) VALUES ('cnv_x', 't', 'swarm', 'local', ?, ?)", at, at), /CHECK/);
    assert.throws(() => db.run("INSERT INTO messages (id, conversation_id, seq, author_kind, author_label, body, delivery, origin, created_at) VALUES ('msg_x', 'cnv_missing', 1, 'person', 'You', 'b', 'local_only', 'local', ?)", at), /FOREIGN KEY/);
  }));
