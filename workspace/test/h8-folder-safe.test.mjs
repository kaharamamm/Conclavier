// The person's files are never lost by what puts an answer's files in, takes
// them back, or picks a version (H8, D349): what a second independent review
// found, each on the way it was found. On plain folders of the test's own.

import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, renameSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { createContents } from "../src/folder/store.mjs";
import { REQ, freely, get, has, heldOpen, put } from "./support/folders.mjs";

const all = (dir) => readdirSync(dir, { recursive: true, withFileTypes: true }).filter((one) => one.isFile()).map((one) => join(one.parentPath, one.name).slice(dir.length + 1).replaceAll("\\", "/")).sort();
const files = (change) => change.files.map((file) => `${file.path}:${file.kind}${file.version ? ":version" : ""}${file.already ? ":already" : ""}`);
// A folder the person's account may not list for a while.
const shut = (dir) => {
  execFileSync("icacls", [dir, "/deny", `${process.env.USERNAME}:(RD)`], { stdio: "ignore" });
  return () => execFileSync("icacls", [dir, "/remove:d", process.env.USERNAME], { stdio: "ignore" });
};

test("a folder that cannot be read is neither new nor deleted", () =>
  freely("safe-shut", async ({ root, places, project, chat, changes }) => {
    const top = join(root, "Projects", "G");
    const conversationId = chat(project("G"));
    put(top, "Private/diary.md", "the person's diary");
    const open = shut(join(top, "Private"));
    const work = places.open({ conversationId, requestId: REQ(0), who: "Claude" });
    await work.begin();
    open();
    put(top, "b.md", "by claude");
    await work.finish();
    assert.deepEqual(files(changes()[0]), ["b.md:new"]);
    assert.deepEqual(await places.undo({ requestId: REQ(0) }), { ok: true });
    assert.deepEqual(all(top), ["Private/diary.md"]);
  }));

test("a copy that cannot be read whole waits, and nothing of the person's is taken for deleted", () =>
  freely("safe-room", async ({ root, places, project, chat, changes, logs }) => {
    const top = join(root, "Projects", "G");
    const conversationId = chat(project("G"));
    put(top, "src/one.md", "one");
    put(top, "a.md", "a");
    const work = places.open({ conversationId, requestId: REQ(0), who: "Claude", together: true });
    await work.begin();
    put(work.folder, "a.md", "a by claude");
    const open = shut(join(work.folder, "src"));
    await work.finish();
    assert.equal(changes().length, 0);
    assert.deepEqual(all(top), ["a.md", "src/one.md"]);
    assert.match(places.changesOf(REQ(0)).note, /They are kept/);
    open();
    await places.landLeft();
    assert.deepEqual(files(changes()[0]), ["a.md:changed"]);
    assert.equal(get(top, "a.md"), "a by claude");
    assert.equal(places.changesOf(REQ(0)).canUndo, true);
    assert.match(logs.splice(0).join(), /cannot be read yet/);
  }));

test("what cannot go where the copy has it goes in beside, once, with everything else", () =>
  freely("safe-pile", async ({ root, places, project, chat, changes }) => {
    const top = join(root, "Projects", "G");
    const conversationId = chat(project("G"));
    put(top, "pitch.md", "v0");
    put(top, "old.md", "old text");
    const work = places.open({ conversationId, requestId: REQ(0), who: "Claude", together: true });
    await work.begin();
    put(work.folder, "pitch.md", "by claude");
    rmSync(join(work.folder, "old.md"));
    put(work.folder, "zz/a.md", "a");
    put(work.folder, "zz/b.md", "b");
    put(top, "pitch.md", "the person's");
    put(top, "zz", "a plain file of the person's");
    await work.finish();
    await places.landLeft();
    assert.deepEqual(all(top), ["pitch (Claude).md", "pitch.md", "zz", "zz (Claude)/a.md", "zz (Claude)/b.md"]);
    assert.equal(changes().length, 1);
    assert.deepEqual(await places.undo({ requestId: REQ(0) }), { ok: true });
    assert.deepEqual(all(top), ["old.md", "pitch.md", "zz"]);
    assert.equal(get(top, "pitch.md"), "the person's");
  }));

test("a name whose letters changed, open in another program: nothing is said to be done, and nothing is lost", () =>
  freely("safe-case", async ({ root, places, project, chat, changes }) => {
    const top = join(root, "Projects", "G");
    const conversationId = chat(project("G"));
    put(top, "README.md", "the person's readme");
    const work = places.open({ conversationId, requestId: REQ(0), who: "Claude", together: true });
    await work.begin();
    renameSync(join(work.folder, "README.md"), join(work.folder, "readme.md"));
    const free = await heldOpen(join(top, "README.md"), "Read");
    await work.finish();
    await free();
    assert.equal(changes().length, 0);
    assert.equal((await places.undo({ requestId: REQ(0) })).code, "nothing");
    assert.deepEqual(all(top), ["README.md"]);
  }));

test("the same file from two, or from the person, is undone only by the one who put it there", () =>
  freely("safe-same", async ({ root, places, project, chat, changes }) => {
    const top = join(root, "Projects", "G");
    const conversationId = chat(project("G"));
    put(top, "typo.md", "teh");
    const works = ["Claude", "ChatGPT", "Gemini"].map((who, i) => places.open({ conversationId, requestId: REQ(i), who, roundKey: "m1", together: true }));
    for (const work of works) await work.begin();
    for (const work of works.slice(0, 2)) put(work.folder, "typo.md", "the");
    put(works[2].folder, "logo.svg", "<svg/>");
    put(top, "logo.svg", "<svg/>");
    for (const work of works) await work.finish();
    assert.deepEqual(changes().map(files), [["typo.md:changed"], ["typo.md:changed:already"], ["logo.svg:new:already"]]);
    for (const n of [1, 2]) {
      assert.equal(places.changesOf(REQ(n)).canUndo, false);
      assert.equal((await places.undo({ requestId: REQ(n) })).ok, false);
    }
    assert.deepEqual([get(top, "typo.md"), get(top, "logo.svg")], ["the", "<svg/>"]);
    assert.deepEqual(await places.undo({ requestId: REQ(0) }), { ok: true });
    assert.equal(get(top, "typo.md"), "teh");
  }));

test("a file saved while an undo is under way is kept, and the undo does nothing", () =>
  freely("safe-save", async ({ db, workspace, root, make, project, chat, answer }) => {
    const top = join(root, "Projects", "G");
    const conversationId = chat(project("G"));
    put(top, "a.md", "v0");
    put(top, "b.md", "v0");
    // The save comes between the look at the files and their change.
    const contents = join(workspace.dir, "folder-history", "contents");
    await answer(conversationId, "Claude", () => {
      put(top, "a.md", "by claude");
      put(top, "b.md", "by claude");
    }, { requestId: REQ(0) });
    let saved = false;
    const places = make({
      db: { ...db, run: (sql, ...values) => {
        if (sql.startsWith("INSERT INTO folder_swaps")) {
          put(top, "a.md", "by claude, and the person's page");
          saved = true;
        }
        return db.run(sql, ...values);
      } },
    });
    const no = await places.undo({ requestId: REQ(0) });
    assert.deepEqual([no.ok, no.code, saved, existsSync(contents)], [false, "changed_since", true, true]);
    assert.deepEqual(all(top), ["a.md", "b.md"]);
    assert.deepEqual([get(top, "a.md"), get(top, "b.md")], ["by claude, and the person's page", "by claude"]);
  }));

test("a file saved while an answer is put in is kept, and the answer's is put beside it", () =>
  freely("safe-put", async ({ db, root, make, project, chat, changes }) => {
    const top = join(root, "Projects", "G");
    const conversationId = chat(project("G"));
    put(top, "scene.blend", "v0");
    let saves = 1;
    const places = make({
      db: { ...db, run: (sql, ...values) => {
        if (sql.startsWith("INSERT INTO folder_swaps") && saves-- > 0) put(top, "scene.blend", "the person's save");
        return db.run(sql, ...values);
      } },
    });
    const work = places.open({ conversationId, requestId: REQ(0), who: "Claude", together: true });
    await work.begin();
    put(work.folder, "scene.blend", "by claude");
    await work.finish();
    assert.deepEqual(all(top), ["scene (Claude).blend", "scene.blend"]);
    assert.equal(get(top, "scene.blend"), "the person's save");
    assert.deepEqual(files(changes()[0]), ["scene.blend:changed:version"]);
  }));

test("no answer begins in the folder from the moment it is being moved", () =>
  freely("safe-move", async ({ workspace, root, places, project, chat }) => {
    const conversationId = chat(project("G"));
    put(join(root, "Projects", "G"), "a.md", "a");
    const to = join(workspace.dir, "new", "Conclavier");
    mkdirSync(to, { recursive: true });
    const moved = places.chooseRoot({ path: to });
    assert.throws(() => places.open({ conversationId, requestId: REQ(0), who: "Claude" }), /being moved/);
    assert.equal((await moved).ok, true);
    const work = places.open({ conversationId, requestId: REQ(0), who: "Claude" });
    await work.begin();
    assert.equal(work.folder, join(to, "Projects", "G"));
    await work.finish();
  }));

test("work whose start cannot be read now is kept, and put in when it can be", () =>
  freely("safe-base", async ({ workspace, root, places, make, project, chat, changes, logs }) => {
    const top = join(root, "Projects", "G");
    const conversationId = chat(project("G"));
    const work = places.open({ conversationId, requestId: REQ(0), who: "Claude", together: true });
    await work.begin();
    put(work.folder, "novel.md", "an hour of work");
    const free = await heldOpen(join(workspace.dir, "folder-history", "base", `${work.id}.json`), "None");
    const next = make();
    await next.recover();
    assert.equal(changes().length, 0);
    assert.equal(has(work.folder, "novel.md"), true);
    await free();
    await next.landLeft();
    assert.equal(get(top, "novel.md"), "an hour of work");
    assert.match(logs.splice(0).join(), /could not be read/);
  }));

test("what is on record is never put in again, whatever fails after it", () =>
  freely("safe-once", async ({ workspace, root, places, project, chat, changes, versions, logs }) => {
    const top = join(root, "Projects", "G");
    const conversationId = chat(project("G"));
    put(top, "a.md", "v0");
    put(top, "b.xlsx", "v0");
    const work = places.open({ conversationId, requestId: REQ(0), who: "Claude", together: true });
    await work.begin();
    put(work.folder, "a.md", "by claude");
    put(work.folder, "b.xlsx", "by claude");
    const last = readdirSync(join(workspace.dir, "folder-history", "last"))[0];
    const free = [await heldOpen(join(workspace.dir, "folder-history", "last", last), "Read"), await heldOpen(join(top, "b.xlsx"), "None")];
    await work.finish();
    await places.landLeft();
    for (const one of free) await one();
    await places.landLeft();
    assert.equal(changes().length, 1);
    assert.deepEqual(versions().map((one) => one.held_path), ["b (Claude).xlsx"]);
    assert.deepEqual(await places.undo({ requestId: REQ(0) }), { ok: true });
    await places.landLeft();
    assert.deepEqual([all(top), get(top, "a.md")], [["a.md", "b.xlsx"], "v0"]);
    logs.splice(0);
  }));

test("a version that is open in another program is not half picked", () =>
  freely("safe-pick", async ({ root, places, project, chat, versions }) => {
    const top = join(root, "Projects", "G");
    const conversationId = chat(project("G"));
    put(top, "pitch.docx", "the person's v0");
    const works = ["Claude", "ChatGPT"].map((who, i) => places.open({ conversationId, requestId: REQ(i), who, roundKey: "m1", together: true }));
    for (const work of works) await work.begin();
    for (const [i, work] of works.entries()) put(work.folder, "pitch.docx", `by ${i}`);
    for (const work of works) await work.finish();
    const versionId = versions().find((one) => one.who === "Claude").id;
    const free = await heldOpen(join(top, "pitch (Claude).docx"), "Read");
    assert.equal((await places.choose({ versionId })).code, "held");
    await free();
    assert.equal(get(top, "pitch.docx"), "the person's v0");
    assert.deepEqual(versions().map((one) => one.state), ["waiting", "waiting"]);
    assert.deepEqual(await places.choose({ versionId }), { ok: true, changed: true });
    assert.deepEqual([all(top), get(top, "pitch.docx")], [["pitch.docx"], "by 0"]);
    assert.deepEqual(await places.undo({ requestId: REQ(0) }), { ok: true });
    assert.deepEqual([all(top), get(top, "pitch.docx")], [["pitch.docx"], "the person's v0"]);
  }));

test("what is taken while old copies are cleared away is not cleared", () =>
  freely("safe-clear", async ({ workspace }) => {
    const contents = createContents(join(workspace.dir, "contents"));
    const path = join(workspace.dir, "novel.md");
    writeFileSync(path, "what the person wrote");
    const early = createContents(contents.dir);
    const { sha } = await early.take(path, 21);
    // Taken again after the list of what is named was made, before the end of the clearing.
    const [, gone] = await Promise.all([contents.take(path, 21), contents.prune(new Set())]);
    assert.equal(await contents.has(sha), true);
    assert.equal(typeof gone, "number");
  }));

test("a chat's work that is not in its folder yet goes there before the chat's files go into a project", () =>
  freely("safe-into", async ({ root, db, places, project, chat, answer, changes, logs }) => {
    const conversationId = chat(null, "Loose");
    await answer(conversationId, "Claude", (at) => put(at, "l.md", "l0"), { requestId: REQ(0) });
    const work = places.open({ conversationId, requestId: REQ(1), who: "Claude", together: true });
    await work.begin();
    put(work.folder, "m.md", "m");
    const open = shut(work.folder);
    await work.finish();
    open();
    const projectId = project("G");
    const top = join(root, "Projects", "G");
    put(top, "person.md", "the person's");
    db.run("UPDATE conversations SET project_id = ? WHERE id = ?", projectId, conversationId);
    assert.deepEqual(await places.movedInto({ conversationId, projectId }), { waits: true });
    await places.landLeft();
    assert.deepEqual(all(top), ["Loose/l.md", "Loose/m.md", "person.md"]);
    assert.deepEqual(changes().map(files), [["Loose/l.md:new"], ["Loose/m.md:new"]]);
    logs.splice(0);
  }));

test("a file the person adds while an AI works, and the AI rewrites, can be put back", () =>
  freely("safe-added", async ({ workspace, root, places, project, chat }) => {
    const id = project("G");
    const top = join(root, "Projects", "G");
    const work = places.open({ conversationId: chat(id), requestId: REQ(0), who: "Claude" });
    await work.begin();
    put(workspace.dir, "mine/plan.md", "my plan");
    await places.addFiles({ projectId: id, paths: [join(workspace.dir, "mine", "plan.md")] });
    put(top, "plan.md", "by claude");
    await work.finish();
    assert.deepEqual(await places.undo({ requestId: REQ(0) }), { ok: true });
    assert.equal(get(top, "plan.md"), "my plan");
  }));

test("what is undone goes to the Recycle Bin, and what the app has no copy of is never thrown away", () => {
  const binned = [];
  return freely("safe-bin", async ({ root, make, project, chat, changes }) => {
    const places = make({ trash: async (path) => {
      binned.push([basename(path), get(path, "")]);
      unlinkSync(path);
    } });
    const top = join(root, "Projects", "G");
    const conversationId = chat(project("G"));
    put(top, "novel.md", "chapter 1");
    put(top, "film.bin", Buffer.alloc(51 * 1024 * 1024));
    const work = places.open({ conversationId, requestId: REQ(0), who: "Claude" });
    await work.begin();
    // Saved by the person while the AI worked in the folder: it cannot be told apart.
    put(top, "novel.md", "chapter 1, and the person's page");
    put(top, "ai.md", "by ai");
    await work.finish();
    assert.deepEqual(await places.undo({ requestId: REQ(0) }), { ok: true });
    assert.equal(get(top, "novel.md"), "chapter 1");
    assert.deepEqual(binned.splice(0), [["ai (undone).md", "by ai"], ["novel (undone).md", "chapter 1, and the person's page"]]);
    const other = places.open({ conversationId, requestId: REQ(1), who: "Claude", together: true });
    await other.begin();
    rmSync(join(other.folder, "film.bin"));
    await other.finish();
    assert.deepEqual(files(changes().at(-1)), ["film.bin:deleted"]);
    assert.deepEqual([all(top), binned.map(([name]) => name)], [["novel.md"], ["film (before).bin"]]);
  });
});

test("the app ended in the middle: at the next start all of the files are in, or none, as the record says", () =>
  freely("safe-crash", async ({ db, workspace, root, make, project, chat, answer }) => {
    const crash = (what, when) => new Promise((resolve, no) => {
      const child = spawn(process.execPath, ["--no-warnings", fileURLToPath(new URL("./support/folder-crash.mjs", import.meta.url)), workspace.dir, what, when], { stdio: ["ignore", "ignore", "pipe"] });
      let said = "";
      child.stderr.on("data", (part) => (said += part));
      child.once("exit", (code) => (code === 9 || code === 0 ? resolve(code) : no(new Error(said))));
    });
    const top = join(root, "Projects", "G");
    const conversationId = chat(project("G"));
    const names = Array.from({ length: 30 }, (_, n) => `d${n % 3}/${n}.md`);
    for (const name of names) put(top, name, `old ${name}`);
    const last = make();
    const ended = [];
    for (const when of ["2", "3", "4", "15ms", "40ms", "80ms"]) {
      db.run("DELETE FROM file_changes");
      for (const name of names) put(top, name, `old ${name}`);
      rmSync(join(top, "made.md"), { force: true });
      await answer(conversationId, "Claude", () => {
        for (const name of names) put(top, name, `new ${name}`);
        put(top, "made.md", "made");
      }, { requestId: REQ(0) });
      ended.push(await crash("undo", when));
      await last.recover();
      const { state } = db.get("SELECT state FROM file_changes");
      const word = state === "undone" ? "old" : "new";
      assert.deepEqual(all(top), state === "undone" ? [...names].sort() : [...names, "made.md"].sort(), `after ${when}`);
      for (const name of names) assert.equal(get(top, name), `${word} ${name}`, `after ${when}`);
      assert.equal(db.get("SELECT count(*) AS n FROM folder_swaps").n, 0);
    }
    assert.equal(ended.filter((code) => code === 9).length >= 3, true);
  }));

const RUN = "run_AAAAAAAAAAA0";
const crashed = (dir, what, when) =>
  new Promise((resolve) => spawn(process.execPath, ["--no-warnings", fileURLToPath(new URL("./support/folder-crash.mjs", import.meta.url)), dir, what, when], { stdio: "ignore" }).once("exit", resolve));

test("files that could not all be put back at once are put back later, before anything else is done, and nothing newer is taken out", () =>
  freely("safe-left", async ({ db, workspace, root, places, make, project, chat, changes, logs }) => {
    const top = join(root, "Projects", "G");
    const conversationId = chat(project("G"));
    put(top, "a.md", "v0");
    const work = places.open({ conversationId, requestId: REQ(0), who: "Claude", together: true });
    await work.begin();
    put(work.folder, "a.md", "by claude");
    put(work.folder, "x.md", "new by claude");
    assert.equal(await crashed(workspace.dir, "finish", "3"), 9);
    // The person has the new file open when Conclavier starts again.
    const free = await heldOpen(join(top, "a.md"), "Read");
    const next = make();
    await next.recover();
    assert.deepEqual([changes().length, get(top, "a (before).md"), has(work.folder, "x.md")], [0, "v0", true]);
    // Nothing else is done there until it is put back.
    const later = next.open({ conversationId, requestId: REQ(1), who: "Gemini" });
    await assert.rejects(later.begin(), /still being put back/);
    await later.finish();
    await free();
    await next.landLeft();
    assert.deepEqual([all(top), get(top, "a.md"), get(top, "x.md")], [["a.md", "x.md"], "by claude", "new by claude"]);
    assert.equal(db.get("SELECT count(*) AS n FROM folder_swaps").n, 0);
    assert.deepEqual(await next.undo({ requestId: REQ(0) }), { ok: true });
    assert.deepEqual([all(top), get(top, "a.md")], [["a.md"], "v0"]);
    logs.splice(0);
  }));

test("what the person saved while a round's copies were made stays when both AIs wrote the file", () =>
  freely("safe-between", async ({ root, places, project, chat }) => {
    const top = join(root, "Projects", "G");
    const conversationId = chat(project("G"));
    put(top, "a.md", "v0");
    const open = (n, who) => places.open({ conversationId, requestId: REQ(n), who, roundKey: "m1", together: true });
    const [first, second] = [open(0, "ChatGPT"), open(1, "Claude")];
    await first.begin();
    put(top, "a.md", "v0, and the person's page");
    put(top, "n.md", "the person's new file");
    await second.begin();
    for (const [work, by] of [[first, "gpt"], [second, "claude"]]) for (const name of ["a.md", "n.md"]) put(work.folder, name, by);
    await second.finish();
    await first.finish();
    assert.deepEqual([get(top, "a.md"), get(top, "n.md")], ["v0, and the person's page", "the person's new file"]);
    for (const n of [0, 1]) assert.deepEqual(await places.undo({ requestId: REQ(n) }), { ok: true });
    assert.deepEqual(all(top), ["a.md", "n.md"]);
  }));

test("a very long name, and a version whose name the answer itself uses, go in at once", () =>
  freely("safe-names", async ({ root, places, project, chat, changes }) => {
    const top = join(root, "Projects", "G");
    const conversationId = chat(project("G"));
    const long = `${"n".repeat(245)}.md`;
    put(top, long, "v0");
    put(top, "LICENSE", "v0");
    const work = places.open({ conversationId, requestId: REQ(0), who: "Claude", together: true });
    await work.begin();
    put(work.folder, long, "by claude");
    put(work.folder, "LICENSE", "by claude");
    put(work.folder, "LICENSE (Claude)", "one of its own");
    put(top, "LICENSE", "the person's");
    await work.finish();
    assert.equal(changes().length, 1);
    assert.deepEqual([get(top, long), get(top, "LICENSE"), get(top, "LICENSE (Claude)"), get(top, "LICENSE (Claude 2)")], ["by claude", "the person's", "one of its own", "by claude"]);
    assert.deepEqual(await places.undo({ requestId: REQ(0) }), { ok: true });
    assert.deepEqual(all(top), ["LICENSE", long]);
  }));

test("a run is undone whole where a later step merged the versions, or wrote on in the one picked", () =>
  freely("safe-run", async ({ root, places, project, chat, versions }) => {
    const top = join(root, "Projects", "G");
    const conversationId = chat(project("G"));
    put(top, "a.md", "v0");
    const step = (n, runId, who = "Claude") => places.open({ conversationId, runId, taskId: `tsk_AAAAAAAAAAA${n}`, who });
    const both = async (n, runId) => {
      const works = [step(n, runId), step(n + 1, runId, "ChatGPT")];
      for (const work of works) await work.begin();
      for (const [i, work] of works.entries()) put(work.folder, "a.md", `by ${i}`);
      for (const work of works) await work.finish();
    };
    await both(0, RUN);
    const merge = step(2, RUN);
    await merge.begin();
    for (const name of all(top)) if (name !== "a.md") rmSync(join(top, name));
    put(top, "a.md", "merged");
    await merge.finish();
    assert.deepEqual(await places.undo({ runId: RUN }), { ok: true });
    assert.deepEqual([all(top), get(top, "a.md")], [["a.md"], "v0"]);

    const other = "run_AAAAAAAAAAA1";
    await both(3, other);
    const picked = versions().find((one) => one.state === "waiting" && one.who === "ChatGPT") ?? versions().find((one) => one.state === "waiting");
    assert.equal((await places.choose({ versionId: picked.id })).ok, true);
    const on = step(5, other);
    await on.begin();
    put(top, "a.md", "picked, and more");
    await on.finish();
    assert.deepEqual(await places.undo({ runId: other }), { ok: true });
    assert.deepEqual([all(top), get(top, "a.md")], [["a.md"], "v0"]);
  }));
