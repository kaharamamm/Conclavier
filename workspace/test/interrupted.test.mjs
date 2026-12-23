// Writes that do not finish: a program that dies in the middle of one, and an
// action that fails half way. In both cases what was finished is all there
// and what was not finished is all gone.

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { makeText } from "./support/samples.mjs";
import { withWorkspace } from "./support/helpers.mjs";
import { writeFileSync } from "node:fs";

const here = dirname(fileURLToPath(import.meta.url));

// Starts the child, waits until it is in the middle of its transaction, and
// ends it at once.
function crashMidway(file) {
  return new Promise((done, fail) => {
    const child = spawn(process.execPath, [join(here, "support", "crash-child.mjs"), file], { stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    let err = "";
    let committed = null;
    child.stdout.on("data", (chunk) => {
      out += chunk;
      const told = /COMMITTED (\S+) (\S+)/.exec(out);
      if (told) committed = { projectId: told[1], conversationId: told[2] };
      if (out.includes("MIDWAY")) child.kill("SIGKILL");
    });
    child.stderr.on("data", (chunk) => {
      err += chunk;
    });
    child.on("error", fail);
    child.on("exit", (code, signal) => (committed && out.includes("MIDWAY") ? done({ ...committed, code, signal }) : fail(new Error(`the child ended before it was half way: ${err || out}`))));
  });
}

test("a program killed in the middle of a write: finished work is all there, the unfinished write is all gone", () =>
  withWorkspace("crash", async (workspace) => {
    const crashed = await crashMidway(workspace.file);
    assert.equal(existsSync(workspace.file), true);

    // Opening runs the file's own integrity check, and refuses a damaged file.
    const { db, service } = workspace.open();
    assert.equal(db.created, false);
    assert.equal(db.get("PRAGMA integrity_check").integrity_check, "ok");

    const view = service.view();
    assert.deepEqual(view.projects.map((project) => project.name), ["Finished before the crash"], "the half-written project is not there");
    service.openConversation({ id: crashed.conversationId });
    const current = service.view().current;
    assert.equal(current.conversation.title, "A finished conversation", "the rename that was half way did not happen");
    assert.deepEqual(current.messages.map((message) => message.body), ["This message was saved."]);
    assert.equal(current.draft.body, "a draft that was saved");
    assert.equal(db.get("SELECT count(*) AS n FROM events WHERE summary LIKE '%never finished%'").n, 0, "no ledger line for a write that did not happen");
    assert.equal(db.get("SELECT count(*) AS n FROM events WHERE type = 'message.added'").n, 1);

    // And the workspace goes on working.
    service.addMessage({ conversationId: crashed.conversationId, body: "Written after the crash." });
    assert.equal(service.view().current.messages.length, 2);
  }));

test("killed three times in a row, the file still opens whole each time", () =>
  withWorkspace("crash-again", async (workspace) => {
    for (let round = 1; round <= 3; round += 1) {
      await crashMidway(workspace.file);
      const { db, service } = workspace.open();
      assert.equal(db.get("PRAGMA integrity_check").integrity_check, "ok");
      assert.equal(service.view().projects.length, round, "one finished project for each round, and no half-written one");
      assert.equal(db.get("SELECT count(*) AS n FROM projects WHERE name = 'Half written'").n, 0);
      db.close();
    }
  }));

// The last thing every action does is write its line in the ledger. Making
// that fail shows that everything the action did before it is undone.
function breakLedger(service) {
  const real = service.records.event;
  service.records.event = () => {
    throw new Error("the disk is full");
  };
  return () => {
    service.records.event = real;
  };
}

test("an action that fails half way leaves nothing behind", () =>
  withWorkspace("half", async (workspace) => {
    const { db, service } = workspace.open();
    const { id: projectId } = service.createProject({ name: "Whole" });
    const { id: conversationId } = service.createConversation({ projectId, title: "Before" });
    const note = join(workspace.dir, "note.txt");
    writeFileSync(note, makeText());
    await service.addFiles({ paths: [note], target: "draft", conversationId });
    service.saveDraft({ conversationId, body: "a draft" });
    const counts = () => Object.fromEntries(["projects", "conversations", "participants", "messages", "message_assets", "draft_assets", "drafts", "assets", "events", "presets", "connections"].map((table) => [table, db.get(`SELECT count(*) AS n FROM ${table}`).n]));
    const before = { counts: counts(), view: JSON.stringify(service.view()) };

    const mend = breakLedger(service);
    const failing = [
      () => service.createProject({ name: "Never" }),
      () => service.renameProject({ id: projectId, name: "Renamed" }),
      () => service.createConversation({ projectId, title: "Never" }),
      () => service.renameConversation({ id: conversationId, title: "After" }),
      () => service.setMode({ id: conversationId, mode: "orchestra" }),
      () => service.archiveConversation({ id: conversationId, archived: true }),
      () => service.moveConversation({ id: conversationId, projectId: null }),
      () => service.addMessage({ conversationId, body: "Never saved" }),
      () => service.saveRoster({ conversationId, mode: "direct", participants: [{ role: "assistant", roleLabel: "Assistant", model: "Another model" }] }),
      () => service.saveConnection({ label: "Never", provider: "Never", route: "unspecified" }),
      () => service.savePreset({ conversationId, mode: "direct", name: "Never" }),
    ];
    for (const action of failing) assert.throws(action, /the disk is full/);
    const other = join(workspace.dir, "other.txt");
    writeFileSync(other, makeText(5));
    await assert.rejects(service.addFiles({ paths: [other], target: "library", conversationId }), /the disk is full/);
    await assert.rejects(service.loadSample(), /the disk is full/);
    mend();

    assert.deepEqual(counts(), before.counts);
    assert.equal(JSON.stringify(service.view()), before.view, "the workspace reads exactly as it did");
    assert.equal(db.inTransaction, false);

    // The message that failed can be written now, and takes its file with it.
    service.addMessage({ conversationId, body: "Saved this time" });
    const last = service.view().current.messages.at(-1);
    assert.equal(last.body, "Saved this time");
    assert.equal(last.assets.length, 1);
  }));
