// What the tests of the one folder share (H8, D349): plain folders of the
// test's own, answers that write what the test writes, and another program
// that holds a file. The person's own folder is never opened.

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { createPlaces } from "../../src/folder/places.mjs";
import { createRecords } from "../../src/store/records.mjs";
import { withWorkspace } from "./helpers.mjs";

export const put = (root, rel, text) => {
  const path = join(root, ...rel.split("/"));
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
};
export const get = (root, rel) => readFileSync(join(root, ...rel.split("/")), "utf8");
export const has = (root, rel) => existsSync(join(root, ...rel.split("/")));

export const inFolder = (label, body, more = {}) =>
  withWorkspace(label, async (workspace) => {
    const { db, service } = workspace.open();
    const records = createRecords(db);
    const root = join(workspace.dir, "files", "Conclavier");
    const logs = [];
    const make = (extra = {}) =>
      createPlaces({ db, records, defaultRoot: root, dir: join(workspace.dir, "folder-history"), rooms: join(workspace.dir, "rounds"), chatsRoot: join(workspace.dir, "chats"), forbidden: [join(workspace.dir, "workspace")], log: (line) => logs.push(line), ...more, ...extra });
    const places = make();
    const project = (name) => {
      const { id } = service.createProject({ name });
      places.projectMade(id);
      return id;
    };
    const chat = (projectId = null, title = "A chat") => service.createConversation({ projectId, title, mode: "direct" }).id;
    // One answer from start to end: `write` does what the AI would do.
    const answer = async (conversationId, who, write, extra = {}) => {
      const work = places.open({ conversationId, who, ai: who.toLowerCase(), ...extra });
      await work.begin();
      await write(work.folder);
      const change = await work.finish();
      return { work, change };
    };
    const changes = () => db.all("SELECT * FROM file_changes ORDER BY created_at, rowid").map((row) => ({ ...row, files: JSON.parse(row.files_json) }));
    const versions = () => db.all("SELECT * FROM file_versions ORDER BY created_at, rowid");
    await body({ workspace, db, service, records, root, places, make, project, chat, answer, changes, versions, logs });
    assert.deepEqual(logs, []);
  });

export const REQ = (n) => `req_AAAAAAAAAAA${n}`;
// These name answers and runs that are not on record.
export const freely = (label, body) =>
  inFolder(label, async (made) => {
    made.db.exec("PRAGMA foreign_keys = OFF");
    await body(made);
  });
// Another program that has the file open, as Word has its document.
export async function heldOpen(path, share) {
  const other = spawn("powershell", ["-NoProfile", "-Command", `$f=[IO.File]::Open('${path}','Open','ReadWrite','${share}'); 'held'; Start-Sleep 60`]);
  await new Promise((resolve) => other.stdout.once("data", resolve));
  return async () => {
    other.kill();
    await new Promise((resolve) => other.once("exit", resolve));
  };
}
