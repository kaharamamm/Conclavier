// One folder for every AI (H8, D348, D349): where files are, what an answer
// did to them, versions where several wrote the same file, undo, renaming,
// moving, and a drive that is gone. On plain folders of the test's own; no AI
// is run and the person's own folder is never opened.

import assert from "node:assert/strict";
import { existsSync, mkdirSync, readdirSync, renameSync, rmSync, symlinkSync, truncateSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { folderName, numberedName, opensSafely, versionName } from "../src/folder/names.mjs";
import { FolderGone } from "../src/folder/places.mjs";
import { changesBetween, countLines, createContents, snapshot } from "../src/folder/store.mjs";
import { REQ, freely, get, has, heldOpen, inFolder, put } from "./support/folders.mjs";
import { withWorkspace } from "./support/helpers.mjs";

test("a name as a folder of Windows can have it", () => {
  assert.equal(folderName("Rust: the <game>?"), "Rust the game");
  assert.equal(folderName("  ends in a dot. "), "ends in a dot");
  assert.equal(folderName("CON"), "CON folder");
  assert.equal(folderName("com1.txt"), "com1.txt folder");
  assert.equal(folderName("..\\..\\up"), "up");
  assert.equal(folderName("///", "Project"), "Project");
  assert.equal([...folderName("\u{e7}".repeat(200))].length, 60);
  assert.equal(folderName("a\u{202e}txt.exe"), "a txt.exe");
  const none = () => false;
  assert.equal(versionName("art/pitch.md", "Claude", none), "art/pitch (Claude).md");
  assert.equal(versionName("pitch.md", "Claude", (path) => path === "pitch (Claude).md"), "pitch (Claude 2).md");
  assert.equal(numberedName("a/b.txt", (path) => path === "a/b.txt"), "a/b (2).txt");
  assert.equal(opensSafely("a/b.PNG"), true);
  for (const name of ["a.exe", "a.bat", "a.js", "a.html", "a.lnk", "a.docm", "a", "a.svg"]) assert.equal(opensSafely(name), false, name);
});

test("lines added and taken out are counted, and a file that is no text is not", () => {
  assert.deepEqual(countLines(Buffer.from("a\nb\nc\n"), Buffer.from("a\nx\nc\nd\n")), { add: 2, del: 1 });
  assert.deepEqual(countLines(Buffer.from("a\r\nb\r\n"), Buffer.from("a\nb\n")), { add: 0, del: 0 });
  assert.equal(countLines(Buffer.from([0, 1, 2]), Buffer.from("a")), null);
});

test("a snapshot says what is new, changed and deleted, and leaves out what programs make again", () =>
  withWorkspace("folder-snap", async ({ dir }) => {
    const root = join(dir, "one");
    const contents = createContents(join(dir, "contents"));
    put(root, "a.txt", "one");
    put(root, "b/c.txt", "two");
    put(root, "node_modules/x/index.js", "no");
    put(root, ".git/HEAD", "no");
    put(root, "~$open.docx", "no");
    const before = await snapshot(root, { contents });
    assert.deepEqual(Object.keys(before.files).sort(), ["a.txt", "b/c.txt"]);
    put(root, "a.txt", "ONE");
    put(root, "d.txt", "new");
    rmSync(join(root, "b"), { recursive: true });
    const after = await snapshot(root, { prior: before, contents });
    assert.deepEqual(changesBetween(before, after).map((one) => [one.path, one.kind]), [["a.txt", "changed"], ["b/c.txt", "deleted"], ["d.txt", "new"]]);
    assert.equal((await contents.read(before.files["a.txt"].sha)).toString(), "one");
  }));

test("where Windows no longer names Documents, the folder made before is the one meant, and nothing is made beside it", () =>
  inFolder("folder-no-documents", async ({ workspace, records, root, make, project, chat, answer }) => {
    const id = project("Trail log");
    await answer(chat(id), "Claude", (folder) => put(folder, "a.txt", "one"));
    assert.equal(records.setting("folder_made"), root);
    const other = join(workspace.dir, "home", "Documents", "Conclavier");
    assert.equal(make({ defaultRoot: other, rootKnown: false }).view().path, root);
    renameSync(root, `${root}-away`);
    const gone = make({ defaultRoot: other, rootKnown: false }).view();
    assert.deepEqual([gone.path, gone.state, existsSync(other)], [root, "gone", false]);
  }));

test("a project's folder is made by its name, and every AI works in that one folder", () =>
  inFolder("folder-one", async ({ root, places, project, chat, answer, changes }) => {
    const id = project("Trail log");
    assert.ok(has(root, "Projects/Trail log"));
    const conversation = chat(id);
    await answer(conversation, "Claude", (folder) => {
      assert.equal(folder.toLowerCase(), join(root, "Projects", "Trail log").toLowerCase());
      put(folder, "notes.md", "one\ntwo\n");
    });
    // Another AI, another chat of the project: the same folder, and the first one's file is there.
    await answer(chat(id, "Second"), "ChatGPT", (folder) => {
      assert.equal(get(folder, "notes.md"), "one\ntwo\n");
      put(folder, "notes.md", "one\nTWO\nthree\n");
    });
    assert.deepEqual(changes().map((one) => [one.who, one.files[0].kind, one.files[0].add ?? null, one.files[0].del ?? null]), [["Claude", "new", null, null], ["ChatGPT", "changed", 2, 1]]);
    const { rows } = await places.list({ conversationId: conversation });
    assert.deepEqual(rows.map((row) => [row.name, row.by, row.ai]), [["notes.md", "ChatGPT", "chatgpt"]]);
    // Changed by the person in Windows: theirs.
    put(join(root, "Projects", "Trail log"), "notes.md", "mine now");
    assert.equal((await places.list({ conversationId: conversation })).rows[0].by, "You");
  }));

test("a chat outside a project gets a folder with its first file, and none before", () =>
  inFolder("folder-chat", async ({ root, places, chat, answer, records }) => {
    const id = chat(null, "Pasta: ideas");
    const { change } = await answer(id, "Claude", () => {});
    assert.equal(change, null);
    assert.equal(existsSync(join(root, "Chats")), false);
    await answer(id, "Claude", (folder) => put(folder, "list.txt", "x"));
    assert.equal(get(root, "Chats/Pasta ideas/list.txt"), "x");
    assert.equal(places.blockOf(records.byId("conversations", id)).recent[0].name, "list.txt");
    // The copy it worked in is taken away.
    assert.deepEqual(readdirSync(join(root, "..", "..", "rounds")), []);
  }));

test("several AIs write the same file at once: all of them stay until one is picked", () =>
  inFolder("folder-round", async ({ root, places, project, chat, versions, changes, db }) => {
    const id = project("Game");
    const top = join(root, "Projects", "Game");
    put(top, "pitch.md", "before");
    const conversation = chat(id);
    const open = (who) => places.open({ conversationId: conversation, who, ai: who.toLowerCase(), roundKey: "msg_1", together: true });
    const three = ["Claude", "ChatGPT", "Gemini"].map(open);
    assert.equal(new Set(three.map((one) => one.folder)).size, 3);
    await Promise.all(three.map((one) => one.begin()));
    for (const [at, work] of three.entries()) {
      assert.equal(get(work.folder, "pitch.md"), "before");
      put(work.folder, "pitch.md", `by ${at}`);
      put(work.folder, `own-${at}.md`, "mine");
    }
    for (const work of three) await work.finish();
    assert.deepEqual(readdirSync(top).sort(), ["own-0.md", "own-1.md", "own-2.md", "pitch (ChatGPT).md", "pitch (Claude).md", "pitch (Gemini).md", "pitch.md"]);
    assert.equal(get(top, "pitch.md"), "before");
    assert.deepEqual(versions().map((one) => [one.who, one.state]), [["Claude", "waiting"], ["ChatGPT", "waiting"], ["Gemini", "waiting"]]);

    const [claude, chatgpt] = versions();
    assert.deepEqual(await places.choose({ versionId: chatgpt.id }), { ok: true, changed: true });
    assert.equal(get(top, "pitch.md"), "by 1");
    assert.deepEqual(readdirSync(top).filter((name) => name.startsWith("pitch")), ["pitch.md"]);
    // Another can still be picked: the others stay in the app.
    assert.equal((await places.choose({ versionId: claude.id })).ok, true);
    assert.equal(get(top, "pitch.md"), "by 0");
    // Changed since by the person: nothing of theirs is replaced.
    put(top, "pitch.md", "the person's");
    assert.equal((await places.choose({ versionId: chatgpt.id })).code, "changed_since");
    assert.equal(get(top, "pitch.md"), "the person's");
    assert.equal(changes().length, 3);
    assert.equal(db.get("SELECT count(*) AS n FROM folder_work").n, 0);
  }));

test("an AI that worked in a copy never writes over what somebody else changed in between", () =>
  inFolder("folder-between", async ({ root, places, project, chat, answer, versions }) => {
    const id = project("Game");
    const top = join(root, "Projects", "Game");
    put(top, "a.md", "before");
    const first = places.open({ conversationId: chat(id), who: "Claude", ai: "claude" });
    await first.begin();
    const second = places.open({ conversationId: chat(id), who: "Gemini", ai: "gemini" });
    await second.begin();
    assert.equal(first.mode, "there");
    assert.equal(second.mode, "copy");
    put(first.folder, "a.md", "claude's");
    put(second.folder, "a.md", "gemini's");
    put(second.folder, "b.md", "new");
    await second.finish();
    // What the second one made is not taken for the first one's.
    const change = await first.finish();
    assert.equal(get(top, "a.md"), "claude's");
    assert.equal(get(top, "a (Gemini).md"), "gemini's");
    assert.equal(get(top, "b.md"), "new");
    assert.ok(change);
    assert.deepEqual((await places.list({ projectId: id })).rows.map((row) => [row.name, row.by]), [["a (Gemini).md", "Gemini"], ["a.md", "Claude"], ["b.md", "Gemini"]]);
    // Picked by the person, it takes the other's place, and what was there is kept.
    assert.equal((await places.choose({ versionId: versions()[0].id })).ok, true);
    assert.equal(get(top, "a.md"), "gemini's");
    await answer(chat(id), "Claude", () => {});
  }));

test("undo puts back what an answer changed, only while nobody changed it since, and all of it or nothing", () =>
  inFolder("folder-undo", async ({ db, root, places, project, chat, records }) => {
    const id = project("Game");
    const top = join(root, "Projects", "Game");
    put(top, "keep.md", "before");
    put(top, "gone.md", "was here");
    const conversation = chat(id);
    db.exec("PRAGMA foreign_keys = OFF");
    const work = places.open({ conversationId: conversation, requestId: "req_AAAAAAAAAAAA", who: "Claude", ai: "claude" });
    await work.begin();
    put(top, "keep.md", "after");
    put(top, "deep/new.md", "new");
    rmSync(join(top, "gone.md"));
    await work.finish();
    const shown = places.changesOf("req_AAAAAAAAAAAA");
    assert.deepEqual(shown.files.map((file) => [file.name, file.state]), [["deep/new.md", "in"], ["gone.md", "deleted"], ["keep.md", "in"]]);
    put(top, "keep.md", "the person's");
    const refused = await places.undo({ requestId: "req_AAAAAAAAAAAA" });
    assert.equal(refused.code, "changed_since");
    assert.match(refused.message, /^keep\.md was changed since/);
    assert.ok(has(top, "deep/new.md"));
    put(top, "keep.md", "after");
    assert.deepEqual(await places.undo({ requestId: "req_AAAAAAAAAAAA" }), { ok: true });
    assert.equal(get(top, "keep.md"), "before");
    assert.equal(get(top, "gone.md"), "was here");
    assert.equal(existsSync(join(top, "deep")), false);
    assert.equal((await places.undo({ requestId: "req_AAAAAAAAAAAA" })).code, "nothing");
    assert.equal(places.changesOf("req_AAAAAAAAAAAA").undone, true);
    assert.deepEqual(places.blockOf(records.byId("conversations", conversation)).recent, []);
  }));

test("undoing a round's answer takes back its version, chosen or waiting", () =>
  inFolder("folder-undo-round", async ({ db, root, places, project, chat, versions }) => {
    const id = project("Game");
    const top = join(root, "Projects", "Game");
    const conversation = chat(id);
    db.exec("PRAGMA foreign_keys = OFF");
    const works = ["Claude", "Gemini"].map((who, at) => places.open({ conversationId: conversation, requestId: `req_AAAAAAAAAAA${at}`, who, roundKey: "msg_1", together: true }));
    for (const work of works) await work.begin();
    for (const [at, work] of works.entries()) put(work.folder, "a.md", `by ${at}`);
    for (const work of works) await work.finish();
    assert.deepEqual(readdirSync(top).sort(), ["a (Claude).md", "a (Gemini).md"]);
    await places.choose({ versionId: versions()[0].id });
    assert.equal((await places.undo({ requestId: "req_AAAAAAAAAAA0" })).ok, true);
    assert.deepEqual(readdirSync(top), []);
    // The other one is still there to be picked.
    assert.equal((await places.choose({ versionId: versions()[1].id })).ok, true);
    assert.equal(get(top, "a.md"), "by 1");
  }));

test("a folder follows its project's name, and one renamed in Windows is followed", () =>
  inFolder("folder-rename", async ({ root, places, service, project, chat, answer }) => {
    const id = project("Old name");
    project("Taken");
    service.renameProject({ id, name: "Taken" });
    assert.deepEqual(places.renamed({ projectId: id }), { renamed: true });
    assert.ok(has(root, "Projects/Taken (2)"));
    service.renameProject({ id, name: "TAKEN" });
    renameSync(join(root, "Projects", "Taken (2)"), join(root, "Projects", "By hand"));
    await answer(chat(id), "Claude", (folder) => {
      assert.ok(folder.endsWith("By hand"));
      put(folder, "a.md", "x");
    });
    // While an AI works there, the new name waits.
    const work = places.open({ conversationId: chat(id), who: "Claude" });
    await work.begin();
    service.renameProject({ id, name: "Later" });
    assert.deepEqual(places.renamed({ projectId: id }), { waits: true });
    assert.ok(has(root, "Projects/By hand"));
    await work.finish();
    assert.equal(get(root, "Projects/Later/a.md"), "x");
  }));

test("a chat's files go with it into a project", () =>
  inFolder("folder-move", async ({ db, root, places, project, chat, answer, records }) => {
    const conversation = chat(null, "Loose");
    await answer(conversation, "Claude", (folder) => put(folder, "a.md", "x"));
    const id = project("Game");
    records.update("conversations", conversation, { project_id: id });
    assert.deepEqual(await places.movedInto({ conversationId: conversation, projectId: id }), { moved: true });
    assert.equal(get(root, "Projects/Game/Loose/a.md"), "x");
    assert.deepEqual(readdirSync(join(root, "Chats")), []);
    assert.equal(db.get("SELECT path FROM place_files").path, "Loose/a.md");
    assert.equal(JSON.parse(db.get("SELECT files_json FROM file_changes").files_json)[0].path, "Loose/a.md");
  }));

test("a chat's folder goes whole to a project on another drive, and what cannot go stays and is named (D362)", () =>
  inFolder("folder-other-drive", async ({ db, root, make, project, chat, answer, records, workspace }) => {
    const conversation = chat(null, "Loose");
    await answer(conversation, "Claude", (folder) => put(folder, "a.md", "x"));
    const from = join(root, "Chats", "Loose");
    put(from, ".git/HEAD", "ref: refs/heads/main");
    put(from, "node_modules/one/index.js", "1");
    put(from, "~$note.docx", "held by Word");
    mkdirSync(join(from, "empty"));
    const elsewhere = join(workspace.dir, "linked-to");
    put(elsewhere, "kept.txt", "not the chat's");
    symlinkSync(elsewhere, join(from, "link"), "junction");
    const id = project("Game");
    records.update("conversations", conversation, { project_id: id });
    const drive = make({ rename: () => { throw Object.assign(new Error("cross-device link"), { code: "EXDEV" }); } });
    assert.deepEqual(await drive.movedInto({ conversationId: conversation, projectId: id }), { moved: true });
    for (const [path, text] of [["a.md", "x"], [".git/HEAD", "ref: refs/heads/main"], ["node_modules/one/index.js", "1"], ["~$note.docx", "held by Word"]]) assert.equal(get(root, `Projects/Game/Loose/${path}`), text);
    assert.ok(has(root, "Projects/Game/Loose/empty"));
    assert.deepEqual(readdirSync(from), ["link"]);
    assert.equal(get(elsewhere, "kept.txt"), "not the chat's");
    assert.match(db.get("SELECT summary FROM events WHERE type = 'folder.moved_in'").summary, /One thing in it could not be moved to the other drive \(link\) and stayed in .*Loose\./);
  }));

const crossing = (make, more) => make({ rename: (from, to) => { more?.(from, to); throw Object.assign(new Error("cross-device link"), { code: "EXDEV" }); } });

test("a file saved while the chat's folder is copied to another drive stays, the newer one, and is named (D362)", () =>
  inFolder("folder-saved-while", async ({ db, root, make, project, chat, answer, records }) => {
    const conversation = chat(null, "Loose");
    await answer(conversation, "Claude", (folder) => put(folder, "a.md", "old"));
    const from = join(root, "Chats", "Loose");
    for (let n = 0; n < 300; n += 1) put(from, `more/${n}.txt`, String(n));
    const id = project("Game");
    records.update("conversations", conversation, { project_id: id });
    let going = true;
    const moved = crossing(make).movedInto({ conversationId: conversation, projectId: id }).finally(() => (going = false));
    while (going && !has(root, "Projects/Game/Loose/more")) await new Promise((next) => setImmediate(next));
    assert.ok(going, "the save came too late to show anything");
    put(from, "a.md", "saved just now");
    assert.deepEqual(await moved, { moved: true });
    assert.equal(get(from, "a.md"), "saved just now");
    assert.equal(get(root, "Projects/Game/Loose/a.md"), "old");
    assert.deepEqual(readdirSync(from), ["a.md"]);
    assert.match(db.get("SELECT summary FROM events WHERE type = 'folder.moved_in'").summary, /\(a\.md\) and stayed in .*Loose\. a\.md was changed while it was copied: the newer one is there\./);
  }));

test("a move to another drive that cannot be made takes away nothing it did not make (D362)", () =>
  inFolder("folder-not-ours", async ({ root, make, project, chat, answer, records, logs }) => {
    const conversation = chat(null, "Loose");
    await answer(conversation, "Claude", (folder) => (put(folder, "a.md", "x"), put(folder, "z/late.md", "the chat's")));
    for (let n = 0; n < 200; n += 1) put(root, `Chats/Loose/more/${n}.txt`, String(n));
    const id = project("Game");
    records.update("conversations", conversation, { project_id: id });
    const to = join(root, "Projects", "Game", "Loose");
    // Somebody made a folder of that name at the same moment.
    const first = await crossing(make, () => put(to, "theirs.txt", "not the app's")).movedInto({ conversationId: conversation, projectId: id });
    assert.equal(first.waits, true);
    assert.equal(get(to, "theirs.txt"), "not the app's");
    assert.equal(get(root, "Chats/Loose/a.md"), "x");
    // Somebody put a file in the one the app made.
    let going = true;
    const second = crossing(make).movedInto({ conversationId: conversation, projectId: id }).finally(() => (going = false));
    const next = join(root, "Projects", "Game", "Loose (2)");
    while (going && !existsSync(next)) await new Promise((done) => setImmediate(done));
    put(next, "z/late.md", "theirs too");
    const said = await second;
    assert.equal(said.waits, true);
    assert.match(said.message, /Loose \(2\) holds files that Conclavier did not put there/);
    assert.deepEqual([readdirSync(next), get(next, "z/late.md")], [["z"], "theirs too"]);
    assert.deepEqual([get(root, "Chats/Loose/a.md"), get(root, "Chats/Loose/z/late.md")], ["x", "the chat's"]);
    assert.equal(logs.length, 2);
    logs.length = 0;
  }));

test("an answer in a copy of a large folder loses none of its new files, and one that makes too many keeps its copy and says so (D362)", () =>
  inFolder("folder-many", async ({ root, make, project, chat, changes, workspace }) => {
    const id = project("Game");
    const first = make({ filesMax: 5 });
    for (let n = 0; n < 9; n += 1) put(root, `Projects/Game/old/${n}.txt`, String(n));
    const turn = async (write, places = first) => {
      const work = places.open({ conversationId: chat(id), who: "Claude", ai: "claude", together: true });
      await work.begin();
      await write(work.folder);
      await work.finish();
      return work.folder;
    };
    const gone = await turn((folder) => put(folder, "zz/new.md", "n"));
    assert.equal(get(root, "Projects/Game/zz/new.md"), "n");
    assert.equal(existsSync(gone), false, "a copy whose work is all in the folder goes");
    const kept = await turn((folder) => {
      for (let n = 0; n < 9; n += 1) put(folder, `made/${n}.txt`, String(n));
    });
    assert.equal(readdirSync(join(kept, "made")).length, 9, "all of it is kept");
    assert.match(changes().at(-1).note, /more files than Conclavier keeps track of, and not all of them are in the folder\. All of them are kept in /);
    assert.ok(changes().at(-1).note.includes(kept));
    await turn((folder) => put(folder, "after.md", "x"), make());
    assert.equal(readdirSync(join(kept, "made")).length, 9, "no later sweep takes it");
    assert.ok(kept.startsWith(join(workspace.dir, "rounds")));
  }));

test("where the drive or the folder is gone, nothing is made anywhere else", () =>
  inFolder("folder-gone", async ({ root, places, project, chat, records }) => {
    const id = project("Game");
    const conversation = chat(id);
    renameSync(root, `${root}-away`);
    assert.equal(places.rootState().state, "gone");
    assert.throws(() => places.open({ conversationId: conversation, who: "Claude" }), FolderGone);
    assert.ok(places.blockOf(records.byId("conversations", conversation)).gone);
    assert.equal(existsSync(root), false);
    assert.equal((await places.list({ scope: "all" })).gone.path, root);
    renameSync(`${root}-away`, root);
    assert.equal(places.rootState().state, "ok");
    const work = places.open({ conversationId: conversation, who: "Claude" });
    await work.begin();
    await work.finish();
  }));

test("the folder is moved by a copy that is compared, and the old one stays", () =>
  inFolder("folder-root", async ({ workspace, root, places, project, chat, answer, records }) => {
    const id = project("Game");
    await answer(chat(id), "Claude", (folder) => put(folder, "a/b.md", "x"));
    put(root, "Projects/Game/.git/HEAD", "whatever is in it goes too");
    const to = join(workspace.dir, "other");
    mkdirSync(to);
    put(to, "something.txt", "of the person's");
    const done = await places.chooseRoot({ path: to });
    assert.equal(done.ok, true);
    assert.equal(done.path, join(to, "Conclavier"));
    assert.equal(done.old, root);
    assert.equal(get(to, "Conclavier/Projects/Game/a/b.md"), "x");
    assert.ok(has(to, "Conclavier/Projects/Game/.git/HEAD"));
    assert.ok(has(root, "Projects/Game/a/b.md"));
    await answer(chat(id), "Gemini", (folder) => assert.ok(folder.startsWith(join(to, "Conclavier"))));
    assert.equal(records.setting("folder_root"), join(to, "Conclavier"));
    assert.equal((await places.chooseRoot({ path: join(workspace.dir, "workspace") })).code, "not_allowed");
    assert.equal((await places.chooseRoot({ path: "\\\\server\\share" })).code, "not_allowed");
  }));

test("a folder the person has is a project's own, stays where it is, and is not one that holds much more", () =>
  inFolder("folder-own", async ({ workspace, places, service, chat, answer }) => {
    const own = join(workspace.dir, "mine", "Album");
    put(own, "song.txt", "la");
    const { id } = service.createProject({ name: "Album" });
    places.projectMade(id, { ownPath: own });
    await answer(chat(id), "Claude", (folder) => {
      assert.equal(get(folder, "song.txt"), "la");
      put(folder, "song.txt", "la la");
    });
    assert.equal(get(own, "song.txt"), "la la");
    assert.equal(places.renamed({ projectId: id }), null);
    assert.match(places.ownRefusal(own), /already belongs/);
    assert.match(places.ownRefusal(join(workspace.dir, "workspace")), /own files/);
    assert.match(places.ownRefusal(join(workspace.dir, "nowhere")), /not a folder that is there/);
    mkdirSync(join(workspace.dir, "repo", ".git"), { recursive: true });
    mkdirSync(join(workspace.dir, "repo", "sub"));
    assert.match(places.ownRefusal(join(workspace.dir, "repo", "sub")), /git repository/);
    assert.match(places.ownRefusal(process.env.SystemRoot ?? "C:\\Windows"), /Windows/);
  }));

test("work the app was closed on is put on record at the next start", () =>
  inFolder("folder-crash", async ({ root, places, make, project, chat, changes, db }) => {
    const id = project("Game");
    const top = join(root, "Projects", "Game");
    const there = places.open({ conversationId: chat(id), who: "Claude", ai: "claude" });
    await there.begin();
    const copy = places.open({ conversationId: chat(id), who: "Gemini", ai: "gemini" });
    await copy.begin();
    const never = places.open({ conversationId: chat(null, "Loose"), who: "ChatGPT", ai: "chatgpt" });
    put(there.folder, "a.md", "by claude");
    put(copy.folder, "b.md", "by gemini");
    put(never.folder, "c.md", "nobody was asked");
    const again = make();
    await again.recover();
    assert.deepEqual(changes().map((one) => [one.who, one.files.map((file) => file.path)]), [["Claude", ["a.md"]], ["Gemini", ["b.md"]]]);
    assert.equal(get(top, "b.md"), "by gemini");
    assert.equal(db.get("SELECT count(*) AS n FROM folder_work").n, 0);
    assert.deepEqual(readdirSync(join(root, "..", "..", "rounds")), []);
    // Everything that can be undone is still kept after the clean-up.
    await again.recover();
  }));

test("a chat's files from before are put in its folder once, never over what is there", () =>
  inFolder("folder-old", async ({ workspace, root, chat, answer }) => {
    const id = chat(null, "Older");
    const old = join(workspace.dir, "chats", id, "work");
    put(old, "a.md", "from before");
    await answer(id, "Claude", (folder) => {
      assert.equal(get(folder, "a.md"), "from before");
      put(folder, "b.md", "now");
    });
    assert.deepEqual(readdirSync(join(root, "Chats", "Older")).sort(), ["a.md", "b.md"]);
    assert.equal(existsSync(old), false);
    assert.equal(readdirSync(join(workspace.dir, "chats", id)).filter((name) => name.startsWith("work-moved-")).length, 1);
  }));

test("the page's keys lead only to what is in the folder, and the person's files are added beside", () =>
  inFolder("folder-keys", async ({ workspace, root, places, project }) => {
    const id = project("Game");
    const top = join(root, "Projects", "Game");
    put(top, "art/a.png", "x");
    put(top, "run.exe", "x");
    const listed = await places.list({ projectId: id });
    assert.deepEqual(listed.rows.map((row) => [row.name, row.folder, row.by]), [["art", true, "You"], ["run.exe", false, "You"]]);
    const art = await places.list({ key: listed.rows[0].key });
    assert.deepEqual(art.crumbs.map((one) => one.name), ["art"]);
    assert.equal(places.whereIs(art.rows[0].key).opens, true);
    assert.equal(places.whereIs(listed.rows[1].key).opens, false);
    assert.equal(places.whereIs("../../secret").ok, false);
    assert.equal(places.whereIs(join(root, "x")).ok, false);
    rmSync(join(top, "run.exe"));
    assert.equal(places.whereIs(listed.rows[1].key).code, "missing");
    const mine = join(workspace.dir, "mine");
    put(mine, "a.png", "y");
    assert.deepEqual(await places.addFiles({ key: listed.rows[0].key, paths: [join(mine, "a.png"), mine] }), { ok: true, added: 1 });
    assert.deepEqual(readdirSync(join(top, "art")).sort(), ["a (2).png", "a.png"]);
    const all = await places.list({ scope: "all" });
    assert.deepEqual(all.rows.map((row) => row.name), ["Projects / Game"]);
  }));

test("in a try of an upgrade the person's own folders are not touched", () =>
  inFolder("folder-try", async ({ workspace, root, places, make, service, chat, records }) => {
    const own = join(workspace.dir, "mine", "Album");
    put(own, "song.txt", "la");
    const { id } = service.createProject({ name: "Album" });
    places.projectMade(id, { ownPath: own });
    records.setSetting("folder_root", root);
    const tried = make({ trial: true, defaultRoot: join(workspace.dir, "try", "files") });
    const work = tried.open({ conversationId: chat(id), who: "Claude" });
    await work.begin();
    put(work.folder, "song.txt", "changed in the try");
    await work.finish();
    assert.equal(get(own, "song.txt"), "la");
    assert.equal((await tried.chooseRoot({ path: join(workspace.dir, "z") })).code, "trial");
  }));

// ---- what an independent review found (D349) --------------------------------------------------
test("a file renamed only in its letters' case is not lost, and undo gives the old name back", () =>
  freely("folder-case", async ({ root, places, project, chat, answer }) => {
    const id = project("G");
    const top = join(root, "Projects", "G");
    put(top, "README.md", "the person's readme");
    put(top, "Docs/a.md", "doc a");
    await answer(chat(id), "Claude", (at) => {
      renameSync(join(at, "README.md"), join(at, "readme.md"));
      renameSync(join(at, "Docs"), join(at, "docs"));
    }, { requestId: REQ(0), together: true });
    // A folder keeps the letters it has: to Windows it is the same one.
    assert.deepEqual(readdirSync(top).sort(), ["Docs", "readme.md"]);
    assert.equal(get(top, "readme.md"), "the person's readme");
    assert.equal(get(top, "docs/a.md"), "doc a");
    assert.deepEqual(await places.undo({ requestId: REQ(0) }), { ok: true });
    assert.equal(readdirSync(top).includes("README.md"), true);
    assert.equal(get(top, "README.md"), "the person's readme");
    assert.equal(get(top, "docs/a.md"), "doc a");
  }));

test("what could not be read before an answer is never taken for its work", () => {
  const file = (sha) => ({ sha, size: 1, mtime: 1 });
  const seen = (before, after) => changesBetween({ files: {}, unread: [], tooMany: false, ...before }, { files: {}, unread: [], tooMany: false, ...after }).map(({ path, kind }) => [path, kind]);
  // Held by another program at the first look.
  assert.deepEqual(seen({ unread: ["budget.xlsx"] }, { files: { "budget.xlsx": file("a"), "ai.md": file("b") } }), [["ai.md", "new"]]);
  // Beyond the most files that are read.
  assert.deepEqual(seen({ tooMany: true, files: { "a.md": file("a") } }, { tooMany: true, files: { "a.md": file("b"), "z.md": file("c") } }), [["a.md", "changed"]]);
});

test("a file the person adds while an AI works is not the AI's, and its undo leaves it", () =>
  freely("folder-added", async ({ workspace, root, places, project, chat }) => {
    const id = project("G");
    const top = join(root, "Projects", "G");
    const work = places.open({ conversationId: chat(id), requestId: REQ(0), who: "Claude" });
    await work.begin();
    put(workspace.dir, "mine/photo.png", "p");
    assert.equal((await places.addFiles({ projectId: id, paths: [join(workspace.dir, "mine", "photo.png")] })).added, 1);
    put(top, "ai.md", "by ai");
    await work.finish();
    assert.deepEqual(places.changesOf(REQ(0)).files.map((file) => file.name), ["ai.md"]);
    assert.equal(places.changesOf(REQ(0)).canUndo, true);
    assert.deepEqual(await places.undo({ requestId: REQ(0) }), { ok: true });
    assert.deepEqual(readdirSync(top), ["photo.png"]);
  }));

test("after a close, what the person did since is never undone as the AI's", () =>
  freely("folder-late", async ({ root, places, make, project, chat }) => {
    const id = project("G");
    const top = join(root, "Projects", "G");
    put(top, "novel.md", "chapter 1");
    const work = places.open({ conversationId: chat(id), requestId: REQ(0), who: "Claude" });
    await work.begin();
    put(top, "ai.md", "by ai");
    put(top, "novel.md", "chapter 1, and the person's chapter 2");
    const again = make();
    await again.recover();
    const files = again.changesOf(REQ(0));
    assert.equal(files.canUndo, false);
    assert.match(files.note, /may be yours/);
    assert.equal((await again.undo({ requestId: REQ(0) })).code, "unsure");
    assert.equal(get(top, "novel.md"), "chapter 1, and the person's chapter 2");
  }));

test("a run is not undone over what the person wrote between two of its steps", () =>
  freely("folder-between", async ({ root, places, project, chat, answer }) => {
    const id = project("G");
    const top = join(root, "Projects", "G");
    const conversationId = chat(id);
    const run = { runId: "run_AAAAAAAAAAAA" };
    put(top, "a.md", "v0");
    await answer(conversationId, "Claude", (at) => put(at, "a.md", "v1"), { ...run, taskId: "tsk_1" });
    await answer(conversationId, "Claude", (at) => put(at, "a.md", "v2"), { ...run, taskId: "tsk_2" });
    assert.deepEqual(await places.undo(run), { ok: true });
    assert.equal(get(top, "a.md"), "v0");
    const other = { runId: "run_BBBBBBBBBBBB" };
    await answer(conversationId, "Claude", (at) => put(at, "a.md", "v1"), { ...other, taskId: "tsk_3" });
    put(top, "a.md", "v1 and the person's paragraph");
    await answer(conversationId, "Claude", (at) => put(at, "a.md", "v1 and the person's paragraph, tidied"), { ...other, taskId: "tsk_4" });
    assert.equal((await places.undo(other)).code, "changed_since");
    assert.equal(get(top, "a.md"), "v1 and the person's paragraph, tidied");
  }));

test("while the folder is being moved nothing works in it, and an old folder that came back is taken again", () =>
  freely("folder-moving", async ({ workspace, root, places, project, chat }) => {
    const id = project("G");
    const conversationId = chat(id);
    for (let i = 0; i < 200; i += 1) put(join(root, "Projects", "G"), `f/${i}.txt`, `x${i}`);
    const to = join(workspace.dir, "moved");
    mkdirSync(to);
    const moving = places.chooseRoot({ path: to });
    while (!places.view().moving) await new Promise((resolve) => setTimeout(resolve, 1));
    assert.throws(() => places.open({ conversationId, who: "Claude" }), FolderGone);
    assert.equal((await places.undo({ requestId: REQ(0) })).code, "busy");
    await assert.rejects(places.addFiles({ projectId: id, paths: [] }), /being moved/);
    assert.equal((await moving).ok, true);
    const work = places.open({ conversationId, who: "Claude" });
    assert.equal(work.folder.startsWith(to) || work.folder.includes("moved"), true);
    await work.begin();
    await work.finish();
    // Its drive is away, another is chosen, and it is back.
    renameSync(to, `${to}-away`);
    const third = join(workspace.dir, "third");
    mkdirSync(third);
    assert.equal((await places.chooseRoot({ path: third })).ok, true);
    renameSync(`${to}-away`, to);
    const back = await places.chooseRoot({ path: to });
    assert.deepEqual([back.ok, back.path], [true, to]);
    assert.equal(get(to, "Projects/G/f/7.txt"), "x7");
  }));

test("a version too large to be kept here stays in the folder when another is picked", () =>
  freely("folder-big", async ({ root, places, project, chat, versions }) => {
    const top = join(root, "Projects", "G");
    const conversationId = chat(project("G"));
    const works = ["Claude", "ChatGPT"].map((who, i) => places.open({ conversationId, requestId: REQ(i), who, roundKey: "m1", together: true }));
    for (const work of works) await work.begin();
    for (const [i, work] of works.entries()) {
      put(work.folder, "film.mp4", `by ${i}`);
      truncateSync(join(work.folder, "film.mp4"), 51 * 1024 * 1024);
    }
    for (const work of works) await work.finish();
    const [claude, gpt] = versions();
    assert.equal((await places.choose({ versionId: claude.id })).ok, true);
    assert.equal((await places.choose({ versionId: gpt.id })).ok, true);
    assert.deepEqual(readdirSync(top).sort(), ["film (Claude).mp4", "film.mp4"]);
    assert.equal(get(top, "film (Claude).mp4").startsWith("by 0"), true);
    assert.equal((await places.choose({ versionId: claude.id })).ok, true);
    assert.equal(get(top, "film.mp4").startsWith("by 0"), true);
    assert.equal(get(top, "film (ChatGPT).mp4").startsWith("by 1"), true);
  }));

test("a file open in another program: undo does nothing at all, and an AI's change is put beside it", () =>
  freely("folder-held", async ({ root, places, project, chat, answer }) => {
    const top = join(root, "Projects", "G");
    const conversationId = chat(project("G"));
    put(top, "a.md", "a0");
    put(top, "b.docx", "b0");
    await answer(conversationId, "Claude", () => {
      put(top, "a.md", "a1");
      put(top, "b.docx", "b1");
    }, { requestId: REQ(0) });
    let free = await heldOpen(join(top, "b.docx"), "Read");
    const no = await places.undo({ requestId: REQ(0) });
    assert.deepEqual([no.ok, no.code], [false, "held"]);
    assert.deepEqual([get(top, "a.md"), get(top, "b.docx")], ["a1", "b1"]);
    assert.deepEqual(readdirSync(top).sort(), ["a.md", "b.docx"]);
    await answer(conversationId, "ChatGPT", (at) => {
      put(at, "b.docx", "b2");
      put(at, "z.md", "z");
    }, { requestId: REQ(1), together: true });
    assert.deepEqual(readdirSync(top).sort(), ["a.md", "b (ChatGPT).docx", "b.docx", "z.md"]);
    await free();
    assert.equal(get(top, "b.docx"), "b1");
    assert.deepEqual(await places.undo({ requestId: REQ(0) }), { ok: true });
    assert.deepEqual([get(top, "a.md"), get(top, "b.docx")], ["a0", "b0"]);
  }));

test("undo of a version nobody picked says so, and is not offered", () =>
  freely("folder-aside", async ({ root, places, project, chat, versions }) => {
    const top = join(root, "Projects", "G");
    const conversationId = chat(project("G"));
    put(top, "p.md", "0");
    const works = ["Claude", "ChatGPT"].map((who, i) => places.open({ conversationId, requestId: REQ(i), who, roundKey: "m1", together: true }));
    for (const work of works) await work.begin();
    for (const [i, work] of works.entries()) put(work.folder, "p.md", `by ${i}`);
    for (const work of works) await work.finish();
    await places.choose({ versionId: versions()[0].id });
    assert.equal(places.changesOf(REQ(0)).canUndo, true);
    assert.equal(places.changesOf(REQ(1)).canUndo, false);
    assert.equal((await places.undo({ requestId: REQ(1) })).code, "nothing");
    assert.equal(get(top, "p.md"), "by 0");
  }));

test("undo is not offered while an AI works there, or after a later answer wrote the same file", () =>
  freely("folder-offer", async ({ root, places, project, chat, answer }) => {
    const conversationId = chat(project("G"));
    await answer(conversationId, "Claude", (at) => put(at, "a.md", "1"), { requestId: REQ(0) });
    assert.equal(places.changesOf(REQ(0)).canUndo, true);
    await new Promise((resolve) => setTimeout(resolve, 5));
    const work = places.open({ conversationId, requestId: REQ(1), who: "Gemini" });
    await work.begin();
    assert.equal(places.changesOf(REQ(0)).canUndo, false);
    put(work.folder, "a.md", "2");
    await work.finish();
    assert.equal(places.changesOf(REQ(0)).canUndo, false);
    assert.equal(places.changesOf(REQ(1)).canUndo, true);
    assert.equal(get(join(root, "Projects", "G"), "a.md"), "2");
  }));

test("a picture is not written through a link an AI put in the folder", () =>
  freely("folder-picture-link", async ({ workspace, root, places, project, chat }) => {
    const top = join(root, "Projects", "G");
    const outside = join(workspace.dir, "outside");
    mkdirSync(outside);
    const work = places.open({ conversationId: chat(project("G")), requestId: REQ(0), who: "ChatGPT" });
    await work.begin();
    symlinkSync(outside, join(top, "pictures"), "junction");
    await assert.rejects(work.keepPicture(Buffer.from("png"), "cat_1.png"), /outside its folder/);
    await work.finish();
    assert.deepEqual(readdirSync(outside), []);
  }));

test("the shared library and the folders the AIs work in are kept apart, both ways", () =>
  freely("folder-library", async ({ workspace, service, records, root, places }) => {
    const library = join(workspace.dir, "library");
    const own = join(workspace.dir, "mine");
    mkdirSync(library);
    mkdirSync(own);
    assert.equal(places.libraryRefusal(library), null);
    const { id } = service.createProject({ name: "Mine" });
    places.projectMade(id, { ownPath: own });
    assert.match(places.libraryRefusal(own), /Your AIs work in that folder/);
    mkdirSync(root, { recursive: true });
    assert.match(places.libraryRefusal(root), /Your AIs work in that folder/);
    assert.match(places.libraryRefusal(join(root, "..")), /Your AIs work in that folder/);
    records.setSetting("library_root", library);
    assert.match(places.ownRefusal(library), /shared library/);
    const asRoot = await places.chooseRoot({ path: library });
    assert.deepEqual([asRoot.ok, asRoot.code], [false, "not_allowed"]);
    assert.equal(places.libraryRefusal(library), null);
  }));
