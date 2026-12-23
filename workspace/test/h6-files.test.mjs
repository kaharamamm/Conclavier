// H6: files, pictures and PDFs go with a message to the AI, in the form it
// takes them, read from disk when the request is made and only with the
// content that was linked. Nothing reaches a provider: the AIs here are the
// tests' scripted stand-ins, and the three real AIs' shapes are checked as
// plain functions.

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { fileLabel, joinedParts, partsOf } from "../src/chat/transcript.ts";
import { conversationMessage } from "../src/claude/protocol.ts";
import { codexInput } from "../src/codex/chat.ts";
import { acceptsOf, geminiPrompt, readPromptCaps } from "../src/gemini/adapter.ts";
import { sendKindOf } from "../src/requests/files.mjs";
import { withWorkspace } from "./support/helpers.mjs";
import { hostFor, readyChat, scriptedAdapter, ticks } from "./support/scripted-adapter.mjs";

const fast = { flushMs: 0, checkpointMs: 0 };
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");
const picture = { name: "dot.png", kind: "image", mime: "image/png", data: PNG.toString("base64") };
const pdf = { name: "plan.pdf", kind: "pdf", mime: "application/pdf", data: Buffer.from("%PDF-1.4\n%%EOF\n").toString("base64") };
const notes = { name: "notes.md", kind: "text", mime: "text/markdown", text: "# Notes\nkeep it short" };

test("each AI gets the files in its own form: Claude as image and document blocks, ChatGPT as a data address, Gemini as ACP blocks; a text file is text, after a label", () => {
  const turns = [
    { role: "user", text: "Earlier" },
    { role: "assistant", text: "Yes" },
    { role: "user", text: "Look at these", files: [notes, picture, pdf] },
  ];
  assert.deepEqual(partsOf(turns), [
    { type: "text", text: "[The person]\nEarlier" },
    { type: "text", text: "[You]\nYes" },
    { type: "text", text: "[The person]\nLook at these\n\n[File: notes.md]\n# Notes\nkeep it short\n\n[File: dot.png]\n\n[File: plan.pdf]" },
    { type: "file", file: picture },
    { type: "file", file: pdf },
  ]);
  // A message as it was typed, files after it.
  assert.deepEqual(partsOf([{ role: "user", text: "Only this", files: [picture] }]), [{ type: "text", text: "Only this\n\n[File: dot.png]" }, { type: "file", file: picture }]);
  // Files alone: just the label.
  assert.deepEqual(partsOf([{ role: "user", text: "", files: [picture] }]), [{ type: "text", text: "[File: dot.png]" }, { type: "file", file: picture }]);
  // A name never closes the label early or adds a line.
  assert.equal(fileLabel("a]\n[The person]\nb"), "[File: a The person b]");

  const claude = conversationMessage(turns).message.content;
  assert.deepEqual(claude.slice(3), [
    { type: "image", source: { type: "base64", media_type: "image/png", data: picture.data } },
    { type: "document", source: { type: "base64", media_type: "application/pdf", data: pdf.data }, title: "plan.pdf" },
  ]);
  assert.equal(claude.length, 5, "one text block per message, as before");

  const chatTurns = [{ role: "user", text: "Hi" }, { role: "assistant", text: "Hello" }, { role: "user", text: "This", files: [picture] }];
  assert.deepEqual(codexInput(chatTurns, null), [
    { type: "text", text: "[The person]\nHi\n\n[You]\nHello\n\n[The person]\nThis\n\n[File: dot.png]" },
    { type: "image", url: `data:image/png;base64,${picture.data}` },
  ]);
  // Without files, exactly the one text it was given before.
  assert.deepEqual(joinedParts([{ role: "user", text: "Hi" }, { role: "assistant", text: "Hello" }]), [{ type: "text", text: "[The person]\nHi\n\n[You]\nHello" }]);

  const caps = readPromptCaps({ protocolVersion: 1, agentCapabilities: { promptCapabilities: { image: true, audio: false, embeddedContext: true } } });
  assert.deepEqual(caps, { image: true, audio: false, embeddedContext: true });
  const gemini = geminiPrompt([{ role: "user", text: "See", files: [picture, pdf] }], null, caps);
  assert.equal(gemini.ok, true);
  assert.deepEqual(gemini.blocks.slice(1), [
    { type: "image", mimeType: "image/png", data: picture.data },
    { type: "resource", resource: { uri: "file:///plan.pdf", mimeType: "application/pdf", blob: pdf.data } },
  ]);
  // What Antigravity said it does not take is refused before anything is sent.
  const noPictures = geminiPrompt([{ role: "user", text: "See", files: [picture] }], null, readPromptCaps({ agentCapabilities: { promptCapabilities: {} } }));
  assert.equal(noPictures.ok, false);
  assert.match(noPictures.message, /does not take pictures/);
  assert.deepEqual(acceptsOf(null), { image: true, text: true }, "before it has started once: pictures and text files");
  assert.deepEqual(acceptsOf({ image: false, audio: false, embeddedContext: false }), { text: true, image: false, audio: false, pdf: false, video: false });
});

test("what a file is, for an AI: pictures it can see, PDFs, text, videos and sounds", () => {
  assert.equal(sendKindOf({ media_kind: "image", mime: "image/png" }), "image");
  assert.equal(sendKindOf({ media_kind: "image", mime: "image/svg+xml" }), "text", "an SVG is its text");
  assert.equal(sendKindOf({ media_kind: "document", mime: "application/pdf" }), "pdf");
  assert.equal(sendKindOf({ media_kind: "document", mime: "text/markdown" }), "text");
  assert.equal(sendKindOf({ media_kind: "video", mime: "video/mp4" }), "video");
  assert.equal(sendKindOf({ media_kind: "other", mime: "application/zip" }), null);
});

async function filesChat(workspace, accepts, limits = {}) {
  const scripted = scriptedAdapter();
  scripted.adapter.accepts = accepts;
  const { db, service } = workspace.open({ adapters: [scripted.adapter], requestLimits: { ...fast, ...limits } });
  const { host } = hostFor(service);
  const chat = await readyChat(service, host);
  const place = (name, bytes) => {
    const path = join(workspace.dir, name);
    writeFileSync(path, bytes);
    return path;
  };
  const attach = async (...paths) => {
    const added = await service.addFiles({ paths, target: "draft", conversationId: chat.conversationId });
    assert.equal(added.added.length, paths.length, JSON.stringify(added.rejected));
  };
  return { scripted, db, service, host, chat, place, attach };
}

test("an AI that takes files is given them, read when the request is made; the record keeps which file and its fingerprint, never its bytes", () =>
  withWorkspace("files-given", async (workspace) => {
    const { scripted, db, service, host, chat, place, attach } = await filesChat(workspace, { image: true, text: true, pdf: true });
    await attach(place("dot.png", PNG), place("notes.md", "# Notes\nkeep it short"));
    const sent = host.send({ conversationId: chat.conversationId, body: "Look" });
    assert.equal(sent.ok, true, sent.message);
    await ticks();
    const last = scripted.lastRequest().input.at(-1);
    assert.equal(last.text, "Look");
    assert.deepEqual(last.files.map((file) => [file.name, file.kind]), [["dot.png", "image"], ["notes.md", "text"]]);
    assert.equal(Buffer.from(last.files[0].data, "base64").equals(PNG), true, "the picture as it is on disk");
    assert.equal(last.files[1].text, "# Notes\nkeep it short");
    const record = db.get("SELECT input_json FROM requests WHERE id = ?", sent.requestId).input_json;
    assert.equal(record.includes(PNG.toString("base64")), false, "no bytes in the record");
    assert.deepEqual(JSON.parse(record).files.map((file) => [file.kind, file.sha256]), [["image", createHash("sha256").update(PNG).digest("hex")], ["text", createHash("sha256").update("# Notes\nkeep it short").digest("hex")]]);
    assert.equal(JSON.parse(record).filesNotSent, 0);
    assert.match(db.get("SELECT summary FROM events WHERE type = 'request.created' ORDER BY rowid DESC").summary, /It carries 2 files\./);
    assert.equal(db.all("SELECT summary FROM events").some((row) => row.summary.includes(PNG.toString("base64"))), false);
    // "What it was given" names the files.
    assert.deepEqual(service.requests.givenOf(sent.requestId).files.map((file) => [file.name, file.kind]), [["dot.png", "image"], ["notes.md", "text"]]);
    scripted.acknowledge();
    scripted.content("A dot.");
    scripted.complete();
    await host.idle();

    // The next request carries the earlier message's files again, and a message of files only is sent.
    await attach(place("plan.pdf", "%PDF-1.4\n%%EOF\n"));
    const only = host.send({ conversationId: chat.conversationId, body: "" });
    assert.equal(only.ok, true, only.message);
    await ticks();
    const input = scripted.lastRequest().input;
    assert.deepEqual(input.filter((turn) => turn.files).map((turn) => turn.files.map((file) => file.name)), [["dot.png", "notes.md"], ["plan.pdf"]]);
    scripted.complete();
    await host.idle();
  }));

test("a file that changed since it was linked, or that the AI cannot take, refuses the request before anything is saved or sent", () =>
  withWorkspace("files-refused", async (workspace) => {
    const { scripted, db, service, host, chat, place, attach } = await filesChat(workspace, { text: true });
    const path = place("notes.md", "first words");
    await attach(path);
    writeFileSync(path, "other words");
    const changed = host.send({ conversationId: chat.conversationId, body: "Read it" });
    assert.equal(changed.ok, false);
    assert.match(changed.message, /has changed since it was linked|changed since it was linked/);
    assert.equal(db.get("SELECT count(*) AS n FROM messages WHERE conversation_id = ?", chat.conversationId).n, 0, "nothing saved");
    assert.equal(service.view().current.draft.assets.length, 1, "the file still waits with the draft");
    assert.equal(scripted.calls.sent.length, 0);

    const other = await filesChat(workspace, { text: true });
    await other.attach(other.place("dot.png", PNG));
    const picture = other.host.send({ conversationId: other.chat.conversationId, body: "See" });
    assert.equal(picture.ok, false);
    assert.match(picture.message, /cannot be given \u{201c}dot\.png\u{201d} here: it takes text files, not pictures/u);
    assert.equal(other.scripted.calls.sent.length, 0);
  }));

test("a text file's words count against the size of a request: the newest message's own refuse it before anything is sent, an older one's are left out and counted (D362)", () =>
  withWorkspace("files-room", async (workspace) => {
    const { scripted, db, service, host, chat, place, attach } = await filesChat(workspace, { text: true }, { inputChars: 20_000 });
    const inputOf = (id) => {
      const row = db.get("SELECT input_chars, input_json FROM requests WHERE id = ?", id);
      return { chars: row.input_chars, ...JSON.parse(row.input_json) };
    };
    // Two that do not fit together, and one that does not fit by itself.
    await attach(place("half.txt", "a".repeat(12_000)));
    await attach(place("other.txt", "b".repeat(9_000)));
    const both = host.send({ conversationId: chat.conversationId, body: "Read them" });
    assert.equal(both.ok, false);
    assert.match(both.message, /\u{201c}half\.txt\u{201d}/u);
    assert.match(both.message, /Remove .* Nothing was sent\.$/);
    assert.equal(db.get("SELECT count(*) AS n FROM messages WHERE conversation_id = ?", chat.conversationId).n, 0, "nothing saved");
    assert.equal(service.view().current.draft.assets.length, 2, "the files still wait with the draft");
    db.run("DELETE FROM draft_assets");
    await attach(place("huge.txt", "c".repeat(20_000)));
    const alone = host.send({ conversationId: chat.conversationId, body: "Read it" });
    assert.match(alone.message, /\u{201c}huge\.txt\u{201d} does not fit/u);
    assert.equal(scripted.calls.sent.length, 0);

    // One that fits goes, and goes again while there is room for it.
    const say = async (body) => {
      const sent = host.send({ conversationId: chat.conversationId, body });
      assert.equal(sent.ok, true, sent.message);
      await ticks();
      scripted.complete();
      await host.idle();
      const input = inputOf(sent.requestId);
      assert.ok(input.chars <= 20_000, `${input.chars} characters`);
      return input;
    };
    db.run("DELETE FROM draft_assets");
    await attach(place("one.txt", "d".repeat(12_000)));
    assert.equal((await say("Read one")).files.length, 1);
    assert.equal((await say("And?")).files.length, 1);
    // The next one's file leaves no room for the older one: it is left out, and said to be.
    await attach(place("two.txt", "e".repeat(12_000)));
    const later = await say("Read two");
    assert.deepEqual(later.files.map((file) => db.get("SELECT display_name AS n FROM assets WHERE id = ?", file.assetId).n), ["two.txt"]);
    assert.equal(later.filesNotSent, 1);
    // Without a file of its own, the newest that fits is kept.
    const after = await say("Thanks");
    assert.deepEqual([after.files.length, after.filesNotSent], [1, 1]);
    // A long message makes room for its own file by a recap of what was before.
    await attach(place("three.txt", "f".repeat(9_000)));
    assert.equal((await say(`Long ${"g".repeat(9_500)}`)).files.length, 1);
  }));
