// The named actions between the page and the workspace: that the page can
// ask only for what is listed, that it can never hand over a file's path or
// a connection's state, and that a failure is reported as one.
//
// The actions are run here without a window. The file dialog is stood in for
// by a function that returns paths the test chose.

import assert from "node:assert/strict";
import { copyFileSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { ACTIONS, ACTION_NAMES, createHolds, perform, shownAssetIds } from "../src/shell/actions.mjs";
import { PACKAGE_DIR, withWorkspace } from "./support/helpers.mjs";
import { makePng, makeText, makeWav } from "./support/samples.mjs";

// The shell as the window gives it to the actions, with the dialog stood in for.
function shellWith(picks = []) {
  const holds = createHolds();
  const shell = { asked: [], revealed: [], next: picks, pickFiles: async (options) => (shell.asked.push(options), shell.next), reveal: (path) => shell.revealed.push(path), hold: (value) => holds.hold(value), take: (token) => holds.take(token) };
  return shell;
}

test("the page's list of actions and the main process's list are the same list", () => {
  const preload = readFileSync(join(PACKAGE_DIR, "preload.cjs"), "utf8");
  const listed = /const ACTIONS = \[([^\]]+)\]/.exec(preload)[1].match(/"[A-Za-z]+"/g).map((name) => name.slice(1, -1));
  assert.deepEqual(listed, ACTION_NAMES);
  assert.equal(new Set(listed).size, listed.length);
  // The page is given nothing but these: no general way to send a message.
  assert.equal((preload.match(/ipcRenderer\.invoke/g) ?? []).length, 1);
  assert.match(preload, /ipcRenderer\.invoke\(`workspace:\$\{name\}`, input\)/);
  // Since O2-A one thing comes the other way: what happens to a request. The
  // page can listen on that one channel, whose name is fixed in the preload
  // and is not the page's to give, and it can send nothing at all.
  assert.match(preload, /const REQUEST_EVENTS = "workspace:request-event";/);
  assert.deepEqual(
    preload.match(/ipcRenderer\.\w+\([^,)]*/g).map((call) => call.replace(/`[^`]*`/, "`...`")),
    ["ipcRenderer.invoke(`...`", "ipcRenderer.removeListener(REQUEST_EVENTS", "ipcRenderer.on(REQUEST_EVENTS"],
  );
  assert.doesNotMatch(preload, /ipcRenderer\.(send|sendSync|sendToHost|postMessage|once|addListener|removeAllListeners)\b|require\("(?!electron")/);
  assert.deepEqual(preload.match(/exposeInMainWorld\("\w+"/g), ['exposeInMainWorld("workspace"', 'exposeInMainWorld("workspaceStream"']);
  // The listener is handed the data of an event and nothing of how it came.
  assert.match(preload, /listening = \(_event, data\) => listener\(data\);/);
});

test("an action that is not on the list is refused, whatever it is called", () =>
  withWorkspace("unknown-action", async (workspace) => {
    const { service } = workspace.open();
    for (const name of ["recordUsage", "bootstrap", "assetFile", "rememberWindowBounds", "records", "__proto__", "constructor", "toString", "", "exec"]) {
      const reply = await perform(name, service, {}, shellWith());
      assert.deepEqual([reply.ok, reply.code], [false, "unknown_action"], name);
    }
    assert.equal(service.records.eventCount(), 1, "nothing was done");
  }));

test("what an action sends back: the new picture for a change, an answer for a question, a reason for a refusal", () =>
  withWorkspace("replies", async (workspace) => {
    const { service } = workspace.open();
    const shell = shellWith();
    const created = await perform("createProject", service, { name: "From the page" }, shell);
    assert.equal(created.ok, true);
    assert.equal(created.view.projects[0].name, "From the page");

    const refused = await perform("createProject", service, { name: "" }, shell);
    assert.deepEqual([refused.ok, refused.code, refused.message], [false, "invalid_input", "The project's name cannot be empty."]);
    assert.equal(refused.view.projects.length, 1, "a refusal still carries the picture, unchanged");

    // What is not an object is treated as nothing sent.
    for (const input of [null, undefined, "x", 7, ["name"], true]) assert.equal((await perform("createProject", service, input, shell)).code, "invalid_input");

    const conversation = await perform("createConversation", service, {}, shell);
    const quiet = await perform("saveDraft", service, { conversationId: conversation.result.id, body: "typing" }, shell);
    assert.deepEqual([quiet.ok, "view" in quiet], [true, false], "an answer to a question brings no picture");

    // Something that goes wrong inside is said to have changed nothing, and has not.
    const before = JSON.stringify(service.view());
    const real = service.records.event;
    service.records.event = () => {
      throw new Error("the disk is full");
    };
    const failed = await perform("createProject", service, { name: "Never" }, shell);
    service.records.event = real;
    assert.deepEqual([failed.ok, failed.code], [false, "failed"]);
    assert.match(failed.message, /^That could not be done, and nothing was changed\. \(the disk is full\)$/);
    assert.equal(JSON.stringify(service.view()), before);
  }));

test("the page cannot hand over a path: files come only from the file dialog", () =>
  withWorkspace("no-paths", async (workspace) => {
    const { service } = workspace.open();
    const picture = join(workspace.dir, "picture.png");
    const secret = join(workspace.dir, "not-chosen.txt");
    writeFileSync(picture, makePng());
    writeFileSync(secret, "a file the person did not choose");
    const conversationId = service.createConversation({ projectId: null }).id;

    // Everything a page might send to name a file itself.
    const smuggled = { target: "library", conversationId, paths: [secret], path: secret, files: [secret], filePaths: [secret] };
    const shell = shellWith([picture]);
    const reply = await perform("attachFiles", service, smuggled, shell);
    assert.equal(reply.ok, true);
    assert.deepEqual(reply.view.current.library.map((asset) => asset.path), [picture], "only the file the dialog returned was linked");
    assert.deepEqual(shell.asked, [{ title: "Add files to the library", single: false }]);

    // The dialog closed without a choice: nothing happens.
    shell.next = [];
    const cancelled = await perform("attachFiles", service, smuggled, shell);
    assert.deepEqual([cancelled.ok, cancelled.result.cancelled, cancelled.view.current.library.length], [true, true, 1]);

    const id = reply.view.current.library[0].id;
    const relink = await perform("relinkFile", service, { id, path: secret, acceptDifferent: true }, shellWith([]));
    assert.equal(relink.result.cancelled, true, "relinking asks the dialog too, and takes no path from the page");
    assert.equal(service.view().current.library[0].path, picture);

    // Show in folder is given an id, and shows that file or nothing.
    const reveal = shellWith();
    assert.equal((await perform("revealFile", service, { id, path: secret }, reveal)).ok, true);
    assert.deepEqual(reveal.revealed, [picture]);
    assert.equal((await perform("revealFile", service, { id: secret }, reveal)).ok, false);
    assert.equal((await perform("revealFile", service, { id: "ast_AAAAAAAAAAAA" }, reveal)).ok, false);
    assert.deepEqual(reveal.revealed, [picture]);
    assert.equal(readFileSync(secret, "utf8"), "a file the person did not choose");
    assert.equal(service.records.count("assets"), 1);
  }));

test("a different file is linked only on a second, separate yes, which is good once", () =>
  withWorkspace("relink-yes", async (workspace) => {
    const { service } = workspace.open();
    const sound = join(workspace.dir, "tone.wav");
    const other = join(workspace.dir, "other.wav");
    writeFileSync(sound, makeWav(0.3));
    writeFileSync(other, makeWav(0.6));
    const conversationId = service.createConversation({ projectId: null }).id;
    const id = (await service.addFiles({ paths: [sound], target: "library", conversationId })).added[0];
    rmSync(sound);
    await service.checkAssets({ ids: [id] });

    const shell = shellWith([other]);
    const asked = await perform("relinkFile", service, { id }, shell);
    assert.deepEqual([asked.ok, asked.code], [false, "different_content"]);
    assert.match(asked.result.token, /^[A-Za-z0-9_-]{16}$/);
    assert.equal(asked.view.current.library[0].status, "missing", "nothing was linked yet");
    assert.equal(JSON.stringify(asked).includes(other), false, "the page is told the file's name, not handed its path");
    // What the person is asked about is named: the beginning of its fingerprint, to show. The whole of it stays held with the question.
    assert.match(asked.result.fingerprint, /^[0-9a-f]{16}$/);
    assert.equal("sha256" in asked.result, false);

    // The page cannot say which content the yes is for: only the held question can.
    const forged = await perform("confirmRelink", service, { token: "not-the-word", agreedSha256: "0".repeat(64), sha256: "0".repeat(64), path: other, acceptDifferent: true }, shell);
    assert.equal(forged.code, "invalid_input");

    // A made-up word is not a yes.
    for (const token of ["", "guess", null, 12, asked.result.token.slice(0, -1)]) assert.equal((await perform("confirmRelink", service, { token }, shell)).code, "invalid_input");
    assert.equal(service.view().current.library[0].status, "missing");

    const yes = await perform("confirmRelink", service, { token: asked.result.token }, shell);
    assert.deepEqual([yes.ok, yes.result.same, yes.view.current.library[0].status, yes.view.current.library[0].path], [true, false, "available", other]);
    const again = await perform("confirmRelink", service, { token: asked.result.token }, shell);
    assert.deepEqual([again.ok, again.message], [false, "That choice is no longer open. Find the file again."]);
  }));

// Found by the independent review of 1b1da72: the yes was kept with the
// file's path, not with what the file was when the person was asked. A file
// that changed between the warning and the yes was linked all the same.
test("a yes is a yes to one content: a file that changes between the warning and the yes is not linked, and is asked about again", () =>
  withWorkspace("relink-swap", async (workspace) => {
    const { service, db } = workspace.open();
    const sound = join(workspace.dir, "tone.wav");
    const other = join(workspace.dir, "other.wav");
    writeFileSync(sound, makeWav(0.3));
    writeFileSync(other, makeWav(0.6));
    const conversationId = service.createConversation({ projectId: null }).id;
    const id = (await service.addFiles({ paths: [sound], target: "library", conversationId })).added[0];
    const original = service.view().current.library[0].sha256;
    rmSync(sound);
    await service.checkAssets({ ids: [id] });

    const shell = shellWith([other]);
    const asked = await perform("relinkFile", service, { id }, shell);
    assert.deepEqual([asked.ok, asked.code], [false, "different_content"]);

    // Between the warning and the yes, the file at that place becomes something else.
    writeFileSync(other, makePng());
    const yes = await perform("confirmRelink", service, { token: asked.result.token }, shell);
    assert.deepEqual([yes.ok, yes.code], [false, "changed_since_asked"], "the yes was to the file as it was, and it is no longer that");
    assert.match(yes.message, /changed .*since you were asked/i);
    const after = yes.view.current.library[0];
    assert.deepEqual([after.status, after.sha256, after.path], ["missing", original, sound], "nothing was linked");
    assert.equal(db.get("SELECT count(*) AS n FROM events WHERE type IN ('asset.replaced', 'asset.relinked')").n, 0, "and nothing was written in the ledger as linked");

    // The yes is used up: the same word cannot be tried again on the changed file.
    assert.equal((await perform("confirmRelink", service, { token: asked.result.token }, shell)).code, "invalid_input");
    assert.equal(service.view().current.library[0].status, "missing");

    // Asked again about the file as it is now, and answered, it is linked.
    const askedAgain = await perform("relinkFile", service, { id }, shell);
    assert.deepEqual([askedAgain.ok, askedAgain.code], [false, "different_content"]);
    assert.notEqual(askedAgain.result.token, asked.result.token);
    const yesAgain = await perform("confirmRelink", service, { token: askedAgain.result.token }, shell);
    assert.deepEqual([yesAgain.ok, yesAgain.result.same, yesAgain.view.current.library[0].status], [true, false, "available"]);
    const line = db.get("SELECT data_json FROM events WHERE type = 'asset.replaced'");
    assert.equal(JSON.parse(line.data_json).sha256, yesAgain.view.current.library[0].sha256, "the ledger records the content that was agreed to");
  }));

// The same question, for a file that changed where it is. Before the review's
// correction "Keep this version" took whatever the file was at that moment,
// with no question and no fingerprint.
test("keeping a changed file is asked about and answered the same way, and is bound to the same content", () =>
  withWorkspace("keep-version", async (workspace) => {
    const { service } = workspace.open();
    const note = join(workspace.dir, "note.txt");
    writeFileSync(note, makeText(2));
    const conversationId = service.createConversation({ projectId: null }).id;
    const id = (await service.addFiles({ paths: [note], target: "library", conversationId })).added[0];
    const original = service.view().current.library[0].sha256;
    writeFileSync(note, "a second version\n");
    await service.checkAssets({ ids: [id] });
    assert.equal(service.view().current.library[0].status, "changed");

    const shell = shellWith();
    // One press asks; it does not take the file.
    const asked = await perform("acceptFileChange", service, { id, agreedSha256: "0".repeat(64), acceptDifferent: true }, shell);
    assert.deepEqual([asked.ok, asked.code], [false, "different_content"]);
    assert.match(asked.result.fingerprint, /^[0-9a-f]{16}$/);
    assert.deepEqual([asked.view.current.library[0].status, asked.view.current.library[0].sha256], ["changed", original], "nothing was taken yet");
    assert.deepEqual(shell.asked, [], "the file is where it is: no dialog is needed to find it");

    // It changes once more before the answer: the answer does not cover that.
    writeFileSync(note, "a third version, written while the question was open\n");
    const yes = await perform("confirmRelink", service, { token: asked.result.token }, shell);
    assert.deepEqual([yes.ok, yes.code], [false, "changed_since_asked"]);
    assert.equal(yes.view.current.library[0].sha256, original);

    // Asked again about the third version, and answered.
    const askedAgain = await perform("acceptFileChange", service, { id }, shell);
    assert.notEqual(askedAgain.result.fingerprint, asked.result.fingerprint);
    const yesAgain = await perform("confirmRelink", service, { token: askedAgain.result.token }, shell);
    const now = yesAgain.view.current.library[0];
    assert.deepEqual([yesAgain.ok, now.status], [true, "available"]);
    assert.ok(now.sha256.startsWith(askedAgain.result.fingerprint), "what was taken is what was asked about");

    // A file that is back to what was linked needs no question at all.
    writeFileSync(note, "a fourth\n");
    await service.checkAssets({ ids: [id] });
    writeFileSync(note, "a third version, written while the question was open\n");
    const back = await perform("acceptFileChange", service, { id }, shell);
    assert.deepEqual([back.ok, back.result.same, back.view.current.library[0].status], [true, true, "available"]);
    assert.equal((await perform("acceptFileChange", service, { id: "ast_AAAAAAAAAAAA" }, shell)).code, "invalid_input");
  }));

test("a held choice lapses after five minutes", () => {
  let now = 1_000_000;
  const holds = createHolds(() => now);
  const first = holds.hold({ id: "a" });
  now += 4 * 60_000;
  assert.deepEqual(holds.take(first), { id: "a" });
  assert.equal(holds.take(first), null, "good once");
  const second = holds.hold({ id: "b" });
  now += 5 * 60_000 + 1;
  assert.equal(holds.take(second), null);
  assert.equal(holds.take(undefined), null);
});

test("a connection's state is not among the things an action passes on", () =>
  withWorkspace("connection-claims", async (workspace) => {
    const { service, db } = workspace.open();
    const at = new Date().toISOString();
    const reply = await perform(
      "saveConnection",
      service,
      { label: "Claimed", provider: "OpenAI", route: "subscription", notes: "", adapter: "x", verified_at: at, verifiedAt: at, reachable_at: at, authenticated_at: at, discovered_at: at, capabilities_json: "{}", live: true, status: { live: true } },
      shellWith(),
    );
    assert.equal(reply.ok, true);
    const mine = reply.view.connections.find((connection) => connection.label === "Claimed");
    assert.deepEqual([mine.status.live, mine.status.label], [false, "Not connected"]);
    assert.equal(reply.view.liveCount, 0);
    const row = db.get("SELECT adapter, verified_at, reachable_at, authenticated_at, discovered_at, capabilities_json FROM connections WHERE id = ?", mine.id);
    assert.deepEqual(Object.values(row), [null, null, null, null, null, null]);
    // And there is no action at all that reports usage or a connection's state.
    assert.deepEqual(ACTION_NAMES.filter((name) => /usage|verify|connect\b|login|authenticate|credential|token|secret|oauth|callback|consent|adapter|budget|limit/i.test(name) && name !== "readLimits"), []);
    // Since H3 the page can ask, by a connection's id and nothing else, for
    // the connection's own adapter to be asked what is left of its plan. What
    // is kept is what the adapter said; the page says nothing of it.
    assert.deepEqual(ACTION_NAMES.filter((name) => /limit/i.test(name)), ["readLimits"]);
    // Since O2-B the page can ask for a sign-in to be started, for the wait
    // for it to be stopped, and for a connection to be signed out, each by a
    // connection's id. The person signs in at the provider, in their own
    // browser; no action says that a sign-in succeeded or hands in a credential.
    assert.deepEqual(ACTION_NAMES.filter((name) => /sign/i.test(name)), ["signIn", "cancelSignIn", "signOut"]);
    // Since O2-A the page can ask for a request to be made, made again or
    // stopped, ask what its state is, and ask for a connection to be checked
    // by its adapter. It says nothing about the outcome of any of them.
    // Since H6 Services the page can also ask, by a service's id and nothing
    // else, for that service to be checked: its credits and lists read again.
    // Since H6 the page can also ask for the first message waiting in a chat
    // to be sent now, by the chat's id; the main process says what it sends.
    // Since H6 programs (D266) the page can ask, by a program's id, for it to
    // be started once and its tools read again.
    // Since H8 the page can also ask, with nothing but the press, for each AI
    // of this build to be checked as checkConnection checks one (Get ready).
    assert.deepEqual(ACTION_NAMES.filter((name) => /send|request|check/i.test(name) && !/coding/i.test(name)), ["sendQueuedNow", "sendMessage", "sendAgain", "checkService", "checkProgram", "stopRequest", "requestState", "checkConnection", "checkAllAIs"]);
    // Since the Codex session host: seven actions of coding sessions, each taking
    // ids and a task's text, and one yes or no to a question named by its id.
    assert.deepEqual(ACTION_NAMES.filter((name) => /coding/i.test(name)), ["startCodingSession", "resumeCodingSession", "closeCodingSession", "sendCodingTurn", "interruptCodingTurn", "answerCodingQuestion", "codingState"]);
    // Since H5: a project's folder, chosen in the system's dialog, and a run's
    // copy, each named by the project's or the run's id. Bring in and Undo are
    // the person's presses; no action names a path, a commit or a command to run.
    // Since D309, bringInCodexChats reads Codex Desktop's chats from Codex's own folder on the person's press; it names nothing.
    // Since D349: the one folder for every AI. A folder is chosen in the system's dialog and a file is named by a key the main process looks up; no path comes from the page.
    // Since D307, bringInExport reads the export files the person chose in the system's dialog; no path comes from the page.
    // Since D305, bringInMemories reads the memories of the person's other
    // apps on their press; it names nothing either.
    assert.deepEqual(ACTION_NAMES.filter((name) => /folder|library|copy|bring|output/i.test(name)), ["pickProjectFolder", "projectFolderPath", "folderList", "openInFolder", "addToFolder", "chooseFolderRoot", "chooseLibrary", "lookForFolder", "openRunFolder", "linkFolder", "setFolderLines", "unlinkFolder", "describeFolder", "copyDiff", "bringIn", "undoBringIn", "updateCopy", "removeCopy", "seeOutput", "revealProjectFolder", "bringInMemories", "bringInCodexChats", "bringInExport"]);
  }));

test("looking at something looks at its files again", () =>
  withWorkspace("look", async (workspace) => {
    const { service } = workspace.open();
    const note = join(workspace.dir, "note.txt");
    const copy = join(workspace.dir, "copy.txt");
    writeFileSync(note, makeText());
    copyFileSync(note, copy);
    const conversationId = service.createConversation({ projectId: null }).id;
    await service.addFiles({ paths: [note], target: "draft", conversationId });
    service.addMessage({ conversationId, body: "with a note" });
    const libraryOnly = (await service.addFiles({ paths: [copy], target: "library", conversationId })).added[0];
    assert.deepEqual(shownAssetIds(service.view()).length, 2);
    assert.deepEqual(shownAssetIds({ current: null }), []);

    rmSync(note);
    // A change does not look; a look does.
    const changed = await perform("setSetting", service, { key: "tab", value: "files" }, shellWith());
    assert.equal(changed.view.current.messages[0].assets[0].status, "available", "not looked at yet");
    const looked = await perform("view", service, {}, shellWith());
    assert.equal(looked.view.current.messages[0].assets[0].status, "missing");
    assert.equal(looked.view.current.library.find((asset) => asset.id === libraryOnly).status, "available");
    assert.equal(ACTIONS.view.look && ACTIONS.openConversation.look && ACTIONS.selectProject.look, true);
  }));
