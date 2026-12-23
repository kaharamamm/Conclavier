// H6 polish: finding a chat, and the general settings (theme that follows
// Windows, text size, the send key, being told when something is ready).

import assert from "node:assert/strict";
import { test } from "node:test";
import { withWorkspace } from "./support/helpers.mjs";

test("a chat is found by its title or by words in it, the person's own only, with a short piece around the words", async () => {
  await withWorkspace("find", async (workspace) => {
    const { service } = workspace.open();
    await service.loadSample();
    const project = service.createProject({ name: "Garden" });
    const one = service.createConversation({ projectId: project.id });
    service.renameConversation({ id: one.id, title: "Tomato plan" });
    service.addMessage({ conversationId: one.id, body: "Water the seedlings every morning before the sun is high, and move them out in May." });
    const two = service.createConversation({ projectId: null });
    service.renameConversation({ id: two.id, title: "Holiday" });
    service.addMessage({ conversationId: two.id, body: "A list of what to pack: 100% cotton shirts_and a hat." });

    const byTitle = service.searchChats({ text: "tomato" }).found;
    assert.deepEqual(byTitle.map((row) => [row.title, row.project]), [["Tomato plan", "Garden"]]);
    const byWords = service.searchChats({ text: "seedlings" }).found;
    assert.equal(byWords.length, 1);
    assert.match(byWords[0].piece, /Water the seedlings every morning/);
    assert.equal(service.searchChats({ text: "Holiday" }).found[0].project, null);
    // The characters LIKE treats as patterns are taken as they are.
    assert.equal(service.searchChats({ text: "100%" }).found.length, 1);
    assert.equal(service.searchChats({ text: "s_a" }).found.length, 1);
    assert.equal(service.searchChats({ text: "0% c" }).found.length, 1);
    assert.equal(service.searchChats({ text: "x%y" }).found.length, 0);
    // An AI's change lines are not shown in the chat, so they are neither shown nor found here.
    service.addMessage({ conversationId: two.id, body: 'Packing it now.\n[Conclavier changes]\n{"do":"rename_chat","chat":"x","title":"zebra crossing"}' });
    assert.deepEqual(service.searchChats({ text: "zebra" }).found, []);
    const packing = service.searchChats({ text: "Packing it" }).found;
    assert.equal(packing.length, 1);
    assert.doesNotMatch(packing[0].piece, /Conclavier changes|rename_chat/);
    // Too short, or not text: nothing is looked for.
    assert.deepEqual(service.searchChats({ text: "a" }).found, []);
    assert.deepEqual(service.searchChats({ text: null }).found, []);
    // The sample is never found among the person's own.
    const sampleTitles = service.view().recent.concat(service.view().projects.flatMap((p) => p.conversations)).filter((row) => row.sample).map((row) => row.title);
    assert.ok(sampleTitles.length > 0);
    for (const title of sampleTitles) assert.ok(!service.searchChats({ text: title }).found.some((row) => row.title === title), title);
  });
});

test("the general settings: a theme that follows Windows, text size, the send key and being told when something is ready", async () => {
  await withWorkspace("settings", async (workspace) => {
    const { service } = workspace.open();
    const settings = () => service.view().settings;
    assert.equal(settings().textSize, "normal");
    assert.equal(settings().sendWith, "enter");
    assert.equal(settings().notify, true);
    service.setSetting({ key: "theme", value: "system" });
    service.setSetting({ key: "textSize", value: "large" });
    service.setSetting({ key: "sendWith", value: "ctrl_enter" });
    service.setSetting({ key: "notify", value: false });
    assert.deepEqual([settings().theme, settings().textSize, settings().sendWith, settings().notify], ["system", "large", "ctrl_enter", false]);
    assert.throws(() => service.setSetting({ key: "textSize", value: "huge" }), /text size/i);
    assert.throws(() => service.setSetting({ key: "sendWith", value: "shift" }), /send with/i);
    assert.throws(() => service.setSetting({ key: "notify", value: "yes" }));
    assert.throws(() => service.setSetting({ key: "theme", value: "blue" }));
  });
});

test("from outside the window: a moving taskbar bar while anything works, and a notification that says where, only when the person looks elsewhere and wants it", async () => {
  const { createAttention } = await import("../src/shell/attention.mjs");
  const calls = [];
  let focused = true;
  let wanted = true;
  const win = { isDestroyed: () => false, isFocused: () => focused, isMinimized: () => false, isVisible: () => true, setProgressBar: (value) => calls.push(["bar", value]), flashFrame: (on) => calls.push(["flash", on]), on: () => {}, show() {}, focus() {}, restore() {} };
  class Notification {
    static isSupported = () => true;
    constructor(options) { this.options = options; }
    on() {}
    show() { calls.push(["note", this.options.title, this.options.body]); }
  }
  const rows = {
    requests: { req_A: { run_id: null, reply_message_id: "msg_R", status: "completed" }, req_B: { run_id: "run_1", reply_message_id: null, status: "completed" }, req_C: { run_id: null, reply_message_id: null, status: "failed" } },
    messages: { msg_R: { author_label: "Claude", body: "the secret answer" } },
    conversations: { cnv_1: { title: "Tomato plan" } },
    runs: { run_1: { status: "running", title: "Build the page" } },
  };
  const db = { get: (sql, id) => rows[/FROM (\w+)/.exec(sql)[1]][id] };
  const attention = createAttention({ win, db, notifyOn: () => wanted, Notification });

  attention.request({ requestId: "req_A", conversationId: "cnv_1", final: false });
  assert.deepEqual(calls.at(-1), ["bar", 2]);
  attention.request({ requestId: "req_A", conversationId: "cnv_1", final: true });
  assert.deepEqual(calls.at(-1), ["bar", -1]);
  assert.ok(!calls.some((call) => call[0] === "note"), "looking at the window: no notification");

  focused = false;
  attention.request({ requestId: "req_C", conversationId: "cnv_1", final: false });
  attention.request({ requestId: "req_C", conversationId: "cnv_1", final: true });
  assert.ok(calls.some((call) => call[0] === "note" && call[1] === "An answer did not finish" && /Tomato plan/.test(call[2])));
  rows.requests.req_D = { run_id: null, reply_message_id: "msg_R", status: "completed" };
  attention.request({ requestId: "req_D", conversationId: "cnv_1", final: true });
  const note = calls.filter((call) => call[0] === "note").at(-1);
  assert.deepEqual(note, ["note", "Claude answered", "In \u{201c}Tomato plan\u{201d}."]);
  assert.ok(!JSON.stringify(calls).includes("secret"), "never what was written");
  assert.ok(calls.some((call) => call[0] === "flash" && call[1] === true));
  // Told once; a run's own step is told by the run; off is off.
  const count = () => calls.filter((call) => call[0] === "note").length;
  const before = count();
  attention.request({ requestId: "req_D", conversationId: "cnv_1", final: true });
  attention.request({ requestId: "req_B", conversationId: "cnv_1", final: true });
  assert.equal(count(), before);
  attention.run({ runId: "run_1", ask: "ask_1" });
  assert.equal(calls.filter((call) => call[0] === "note").at(-1)[1], "The lead is waiting for you");
  wanted = false;
  rows.runs.run_1.status = "completed";
  attention.run({ runId: "run_1" });
  assert.equal(count(), before + 1);
});

// ---- sending while an answer is coming (H6) -------------------------------------------------

async function directChat(workspace) {
  const { hostFor, scriptedAdapter, ticks } = await import("./support/scripted-adapter.mjs");
  const claude = scriptedAdapter({ id: "ai-claude", label: "Claude stand-in", providers: ["anthropic"], routes: ["subscription"], models: [{ model: "opus-big" }], describes: { label: "Claude", provider: "Anthropic", route: "subscription" } });
  const { db, service } = workspace.open({ adapters: [claude.adapter], requestLimits: { flushMs: 0, checkpointMs: 0 } });
  const { host } = hostFor(service);
  const conversationId = service.createConversation({ projectId: null, title: "Talk" }).id;
  const { id } = service.connectionFor({ adapterId: "ai-claude" });
  assert.equal((await host.checkConnection({ id })).ok, true);
  assert.equal(service.chatWith({ conversationId, connectionId: id }).ok, true);
  const { createQueueSender } = await import("../src/requests/queue.mjs");
  const changed = [];
  const sender = createQueueSender({ db, queue: service.queue, records: service.records, openOf: (cid) => service.requests.openOf(cid), host, runs: null, onChange: (cid) => changed.push(cid) });
  const stop = sender.watch();
  const answer = async (text, requestId) => {
    claude.acknowledge(requestId);
    claude.content(text, requestId);
    claude.complete(requestId);
    await ticks(20);
    await new Promise((resolve) => setTimeout(resolve, 5));
    await ticks(20);
  };
  return { claude, db, service, host, conversationId, sender, stop, answer, ticks, changed };
}

test("a message sent while an answer is coming waits, is not on record, and goes by itself, once, when the answer completes; the draft being written is left alone", async () => {
  await withWorkspace("queue", async (workspace) => {
    const { claude, db, service, host, conversationId, stop, answer, ticks } = await directChat(workspace);
    const first = await host.submit({ conversationId, body: "first question" });
    assert.equal(first.ok, true, first.message);
    await ticks(5);
    // While it answers: two messages wait, and something is being typed.
    assert.equal(service.queue.add({ conversationId, body: "second, sent while it answered" }).ok, true);
    assert.equal(service.queue.add({ conversationId, body: "third" }).ok, true);
    service.saveDraft({ conversationId, body: "still typing this" });
    assert.equal(db.get("SELECT count(*) AS n FROM messages WHERE conversation_id = ?", conversationId).n, 1, "nothing waiting is a message on record");
    assert.equal(claude.calls.sent.length, 1);
    assert.equal(service.view().current.queued.length, 2);

    await answer("first answer", first.requestId);
    assert.equal(claude.calls.sent.length, 2, "the first waiting message went by itself");
    assert.match(JSON.stringify(claude.calls.sent[1].request), /second, sent while it answered/);
    assert.equal(service.view().current.queued.length, 1, "only the first in line, once");
    const bodies = db.all("SELECT body FROM messages WHERE conversation_id = ? ORDER BY seq", conversationId).map((row) => row.body);
    assert.deepEqual(bodies, ["first question", "first answer", "second, sent while it answered"], "in order after the answer");
    assert.equal(db.get("SELECT body FROM drafts WHERE conversation_id = ?", conversationId)?.body, "still typing this", "the draft is untouched");

    await answer("second answer", claude.calls.sent[1].request.requestId);
    assert.equal(claude.calls.sent.length, 3);
    await answer("third answer", claude.calls.sent[2].request.requestId);
    assert.equal(claude.calls.sent.length, 3, "nothing more is sent");
    assert.equal(service.view().current.queued.length, 0);
    stop();
  });
});

test("after an answer that did not complete, a waiting message is held and goes only on Send now; Edit puts it back in the box; a restart holds everything", async () => {
  await withWorkspace("queue-held", async (workspace) => {
    const { claude, db, service, host, conversationId, sender, stop, ticks } = await directChat(workspace);
    const first = await host.submit({ conversationId, body: "first" });
    await ticks(5);
    service.queue.add({ conversationId, body: "waits" });
    claude.acknowledge(first.requestId);
    claude.fail("boom", "It broke.", first.requestId);
    await ticks(20);
    await new Promise((resolve) => setTimeout(resolve, 5));
    assert.equal(claude.calls.sent.length, 1, "not sent by itself after a failure");
    const [held] = service.view().current.queued;
    assert.match(held.held, /did not finish/);
    const now = await sender.send(conversationId, { byItself: false });
    assert.equal(now.ok, true, now.message);
    assert.equal(claude.calls.sent.length, 2, "Send now sent it");
    assert.equal(service.view().current.queued.length, 0);
    // While an answer is coming it is not sent by itself; the person's press
    // stops that answer and sends it (D353, h8-say.test.mjs).
    service.queue.add({ conversationId, body: "edit me" });
    assert.equal((await sender.send(conversationId, { byItself: true })).code, "busy");
    service.saveDraft({ conversationId, body: "typed" });
    const [entry] = service.view().current.queued;
    assert.equal(service.queue.take({ conversationId, id: entry.id, back: true }).ok, true);
    assert.equal(db.get("SELECT body FROM drafts WHERE conversation_id = ?", conversationId).body, "typed\n\nedit me");
    service.queue.add({ conversationId, body: "kept over a restart" });
    service.queue.holdAll();
    assert.match(service.view().current.queued[0].held, /app was closed/);
    assert.throws(() => service.queue.add({ conversationId, body: "   " }), /empty/);
    stop();
  });
});

test("a waiting message is kept until it is on record: closed while the AI gets ready, it waits, held, and is not sent twice (D362)", async () => {
  await withWorkspace("queue-crash", async (workspace) => {
    const t = await directChat(workspace);
    const { conversationId } = t;
    const first = await t.host.submit({ conversationId, body: "first" });
    await t.ticks(5);
    t.service.queue.add({ conversationId, body: "do not lose me\r\nplease" });
    t.service.queue.add({ conversationId, body: "nor me" });
    // Its turn comes, and Claude's program takes long to get ready.
    let ready = null;
    t.claude.adapter.prepare = () => new Promise((resolve) => (ready = () => resolve({ ok: true })));
    await t.answer("done", first.requestId);
    for (let i = 0; i < 400 && ready === null; i += 1) await new Promise((resolve) => setTimeout(resolve, 10));
    assert.ok(ready, "it is being sent");
    assert.equal(t.service.view().current.queued.length, 1, "it is not shown as waiting while it is being sent");
    const [entry] = t.service.records.setting("queued_messages", {})[conversationId];
    assert.throws(() => t.service.queue.take({ conversationId, id: entry.id, back: true }), /being sent/);

    // The app is gone at that moment, and is started again.
    const again = workspace.open({ adapters: [t.claude.adapter] });
    again.service.queue.holdAll();
    again.service.openConversation({ id: conversationId });
    assert.deepEqual(again.service.view().current.queued.map((one) => [one.body, one.held]), [["do not lose me\r\nplease", "The app was closed before it was sent."], ["nor me", "The app was closed before it was sent."]]);
    assert.equal(again.service.queue.next(conversationId, { byItself: true }), null, "not sent by itself");

    // Here it goes on: on record, it is out of the line, once.
    again.service.queue.take({ conversationId, id: entry.id });
    again.service.queue.take({ conversationId, id: again.service.view().current.queued[0].id });
    t.service.queue.add({ conversationId, body: "do not lose me\r\nplease" });
    const waiting = t.service.queue.next(conversationId, { byItself: true });
    ready();
    await t.ticks(20);
    assert.equal(t.db.get("SELECT count(*) AS n FROM messages WHERE body = 'do not lose me\nplease'").n, 1);
    // Closed after it was saved and before it was taken out: it is not offered again.
    assert.equal(waiting.body, "do not lose me\r\nplease");
    t.service.queue.holdAll();
    assert.deepEqual(t.service.view().current.queued, []);
    t.stop();
  });
});

test("Send now leaves the next waiting message to go when the one it sent is answered (D362)", async () => {
  await withWorkspace("queue-send-now", async (workspace) => {
    const t = await directChat(workspace);
    const { conversationId } = t;
    const first = await t.host.submit({ conversationId, body: "first" });
    await t.ticks(5);
    t.claude.acknowledge(first.requestId);
    t.service.queue.add({ conversationId, body: "second" });
    t.service.queue.add({ conversationId, body: "third" });
    // Getting ready takes a moment, as a real program's does.
    t.claude.adapter.prepare = () => new Promise((resolve) => setTimeout(() => resolve({ ok: true }), 30));
    assert.equal((await t.sender.send(conversationId, { byItself: false })).ok, true);
    await t.ticks(20);
    assert.deepEqual(t.service.view().current.queued.map((one) => [one.body, one.held]), [["third", null]]);
    await t.answer("second answer", t.claude.lastRequest().requestId);
    for (let i = 0; i < 400 && t.claude.calls.sent.length < 3; i += 1) await new Promise((resolve) => setTimeout(resolve, 10));
    assert.equal(t.claude.lastRequest().input.at(-1).text, "third");
    assert.equal(t.claude.calls.sent.length, 3);
    // An answer the person stops themself still holds what waits.
    t.service.queue.add({ conversationId, body: "fourth" });
    await t.host.cancel({ requestId: t.claude.lastRequest().requestId });
    for (let i = 0; i < 400 && !t.service.view().current.queued[0].held; i += 1) await new Promise((resolve) => setTimeout(resolve, 10));
    assert.match(t.service.view().current.queued[0].held, /did not finish/);
    t.stop();
  });
});

test("D362: a chat is found whatever the case, the accents and the Turkish i, in its title and its messages, with the piece as it was written", async () => {
  await withWorkspace("find-fold", async (workspace) => {
    const { service } = workspace.open();
    const one = service.createConversation({ projectId: null }).id;
    service.renameConversation({ id: one, title: "\u{130}\u{15f} plan\u{131}" });
    service.addMessage({ conversationId: one, body: "\u{130}lk ad\u{131}m \u{c7}ar\u{15f}amba g\u{fc}n\u{fc} at\u{131}lacak, sonra d\u{131}\u{15f} kap\u{131}." });
    for (const text of ["is plani", "\u{130}\u{15e} PLANI", "carsamba", "\u{c7}AR\u{15e}AMBA GUNU", "DI\u{15e} KAPI", "ilk"]) assert.deepEqual(service.searchChats({ text }).found.map((row) => row.id), [one], text);
    assert.match(service.searchChats({ text: "carsamba" }).found[0].piece, /\u{130}lk ad\u{131}m \u{c7}ar\u{15f}amba g\u{fc}n\u{fc}/u);
    assert.deepEqual(service.searchChats({ text: "persembe" }).found, []);
  });
});

test("D362: a file of a message that waits to be sent is not removed under it", async () => {
  await withWorkspace("queue-file", async (workspace) => {
    const { db, service, host, conversationId, stop, ticks } = await directChat(workspace);
    assert.equal((await host.submit({ conversationId, body: "first" })).ok, true);
    await ticks(5);
    const { writeFileSync } = await import("node:fs");
    const { join } = await import("node:path");
    const path = join(workspace.dir, "notes.txt");
    writeFileSync(path, "words");
    await service.addFiles({ paths: [path], target: "draft", conversationId });
    const asset = db.get("SELECT id FROM assets WHERE display_name = 'notes.txt'").id;
    assert.equal(service.queue.add({ conversationId, body: "with a file" }).ok, true);
    assert.throws(() => service.removeAsset({ id: asset }), /waiting to be sent/);
    assert.ok(db.get("SELECT id FROM assets WHERE id = ?", asset));
    service.queue.take({ conversationId, id: service.queue.view(conversationId)[0].id });
    service.removeAsset({ id: asset });
    stop();
  });
});

test("D362: a chat or a project is not archived while something in it still works, and the words say what", async () => {
  await withWorkspace("archive-busy", async (workspace) => {
    const { db, service, host, conversationId, stop, answer, ticks } = await directChat(workspace);
    const project = service.createProject({ name: "Garden" }).id;
    service.moveConversation({ id: conversationId, projectId: project });
    const sent = await host.submit({ conversationId, body: "first" });
    assert.equal(sent.ok, true, sent.message);
    await ticks(5);
    assert.throws(() => service.archiveConversation({ id: conversationId, archived: true }), /was not archived: an AI is still answering\. Stop it first/);
    assert.throws(() => service.archiveProject({ id: project, archived: true }), /an AI is still answering in \u{201c}Talk\u{201d}/u);
    assert.equal(db.get("SELECT archived_at FROM projects WHERE id = ?", project).archived_at, null);
    await answer("done", sent.requestId);
    service.archiveConversation({ id: conversationId, archived: true });
    service.archiveProject({ id: project, archived: true });
    // Taking it out again asks nothing.
    service.archiveProject({ id: project, archived: false });
    service.archiveConversation({ id: conversationId, archived: false });
    // A team that waits for the person, and AIs that talk with each other.
    const at = service.records.iso();
    service.records.insert("runs", { id: "run_waiting00000", conversation_id: conversationId, mode: "orchestra", title: "Plant", status: "waiting_for_user", origin: "local", created_at: at });
    assert.throws(() => service.archiveProject({ id: project, archived: true }), /a team waits for your answer in/);
    stop();
  });
});
