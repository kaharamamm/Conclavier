// Files: what kind they are, what is recorded when one is linked, and what
// happens when one is no longer there or is no longer the same.
//
// The files are made by the test in its own temp folder.

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { detectMedia, formatBytes, previewOf } from "../src/domain/media.mjs";
import { TEXT_PREVIEW_BYTES } from "../src/files.mjs";
import { withWorkspace } from "./support/helpers.mjs";
import { makePdf, makePng, makeText, makeWav } from "./support/samples.mjs";

const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");

// One of each kind, in a folder of the test's own.
function sampleFiles(dir) {
  const folder = join(dir, "files");
  mkdirSync(folder, { recursive: true });
  const files = {
    png: ["picture.png", makePng()],
    wav: ["tone.wav", makeWav()],
    md: ["notes.md", Buffer.from(`# Notes\n\n${makeText(4)}`)],
    json: ["data.json", Buffer.from('{"a": 1, "b": [true, null]}\n')],
    pdf: ["paper.pdf", makePdf()],
    zip: ["archive.zip", Buffer.from([0x50, 0x4b, 0x03, 0x04, 0, 0, 0, 0])],
    fake: ["not-really.png", Buffer.from("MZ this says it is a picture and is not")],
  };
  return Object.fromEntries(
    Object.entries(files).map(([key, [name, bytes]]) => {
      const path = join(folder, name);
      writeFileSync(path, bytes);
      return [key, { path, name, bytes }];
    }),
  );
}

test("a file's kind comes from its name and its first bytes together", () => {
  const head = (bytes) => new Uint8Array(bytes);
  assert.deepEqual(pick(detectMedia("a.png", head(makePng()))), ["image", "image/png", "image"]);
  assert.deepEqual(pick(detectMedia("A.PNG", head(makePng()))), ["image", "image/png", "image"]);
  assert.deepEqual(pick(detectMedia("a.jpg", head([0xff, 0xd8, 0xff, 0xe0]))), ["image", "image/jpeg", "image"]);
  assert.deepEqual(pick(detectMedia("a.wav", head(makeWav()))), ["audio", "audio/wav", "audio"]);
  assert.deepEqual(pick(detectMedia("a.mp3", head([0x49, 0x44, 0x33, 4]))), ["audio", "audio/mpeg", "audio"]);
  assert.deepEqual(pick(detectMedia("a.webm", head([0x1a, 0x45, 0xdf, 0xa3]))), ["video", "video/webm", "video"]);
  assert.deepEqual(pick(detectMedia("a.mp4", head([0, 0, 0, 0x18, 0x66, 0x74, 0x79, 0x70]))), ["video", "video/mp4", "video"]);
  assert.deepEqual(pick(detectMedia("a.md", head(Buffer.from("# hello")))), ["document", "text/markdown", "text"]);
  assert.deepEqual(pick(detectMedia("empty.txt", head([]))), ["document", "text/plain", "text"]);
  // A PDF is recognised and listed. It is not shown inside the app yet.
  assert.deepEqual(pick(detectMedia("a.pdf", head(makePdf()))), ["document", "application/pdf", null]);

  // A name that says one thing and content that says another: listed, not shown.
  const liar = detectMedia("picture.png", head(Buffer.from("<script>alert(1)</script>")));
  assert.deepEqual(pick(liar), ["other", null, null]);
  assert.match(liar.note, /does not match its name/);
  assert.deepEqual(pick(detectMedia("page.txt", head([0x00, 0x01, 0x02, 0xff]))), ["other", null, null], "bytes that are not text are not shown as text");
  assert.deepEqual(pick(detectMedia("empty.png", head([]))), ["other", null, null]);
  // A kind the workspace does not show is still a file it can keep.
  assert.deepEqual(pick(detectMedia("program.exe", head([0x4d, 0x5a]))), ["other", null, null]);
  assert.deepEqual(pick(detectMedia("no-extension", head([1, 2, 3]))), ["other", null, null]);

  assert.equal(previewOf("image", "image/png"), "image");
  assert.equal(previewOf("document", "application/pdf"), null);
  assert.equal(previewOf("other", null), null);
  assert.equal(formatBytes(null), "size not known");
  assert.equal(formatBytes(900), "900 B");
  assert.equal(formatBytes(2048), "2 KB");
});
const pick = (found) => [found.mediaKind, found.mime, found.preview];

test("linking a file records what it is and where it is, and leaves the file where it was", () =>
  withWorkspace("link", async (workspace) => {
    let opened = workspace.open();
    const files = sampleFiles(workspace.dir);
    const projectId = opened.service.createProject({ name: "Library" }).id;
    const conversationId = opened.service.createConversation({ projectId }).id;

    const result = await opened.service.addFiles({ paths: Object.values(files).map((file) => file.path), target: "library", conversationId });
    assert.equal(result.added.length, 7);
    assert.deepEqual(result.rejected, []);

    opened.db.close();
    opened = workspace.open();
    const library = Object.fromEntries(opened.service.view().current.library.map((asset) => [asset.name, asset]));
    assert.deepEqual(Object.keys(library).sort(), Object.values(files).map((file) => file.name).sort());
    for (const file of Object.values(files)) {
      const asset = library[file.name];
      assert.equal(asset.sha256, sha256(file.bytes), file.name);
      assert.equal(asset.size, file.bytes.length);
      assert.equal(asset.path, file.path);
      assert.equal(asset.status, "available");
      assert.equal(asset.sample, false);
      assert.deepEqual(readFileSync(file.path), file.bytes, "the file was not touched");
    }
    assert.deepEqual([library["picture.png"].mediaKind, library["picture.png"].preview], ["image", "image"]);
    assert.match(library["picture.png"].url, /^asset\/ast_[A-Za-z0-9_-]{12}\?v=[0-9a-f]{12}$/);
    assert.deepEqual([library["tone.wav"].mediaKind, library["tone.wav"].preview], ["audio", "audio"]);
    assert.deepEqual([library["notes.md"].mediaKind, library["notes.md"].preview, library["notes.md"].url], ["document", "text", null]);
    assert.deepEqual([library["paper.pdf"].mediaKind, library["paper.pdf"].preview], ["document", null]);
    assert.deepEqual([library["archive.zip"].mediaKind, library["archive.zip"].preview], ["other", null]);
    assert.deepEqual([library["not-really.png"].mediaKind, library["not-really.png"].preview, library["not-really.png"].url], ["other", null, null]);

    // Only what the workspace shows is ever handed out as bytes.
    assert.deepEqual(opened.service.assetFile(library["picture.png"].id), { path: files.png.path, mime: "image/png" });
    assert.deepEqual(opened.service.assetFile(library["tone.wav"].id), { path: files.wav.path, mime: "audio/wav" });
    for (const name of ["notes.md", "paper.pdf", "archive.zip", "not-really.png"]) assert.equal(opened.service.assetFile(library[name].id), null, name);
    for (const bad of [null, "", "ast_AAAAAAAAAAAA", "../../etc/passwd", files.png.path]) assert.equal(opened.service.assetFile(bad), null);

    // The same file a second time is said to be there already, not added twice.
    const again = await opened.service.addFiles({ paths: [files.png.path], target: "library", conversationId });
    assert.deepEqual([again.added.length, again.skipped.map((entry) => entry.name)], [0, ["picture.png"]]);
  }));

test("a file that cannot be linked is reported by name, and the others still are", () =>
  withWorkspace("reject", async (workspace) => {
    const { service } = workspace.open();
    const files = sampleFiles(workspace.dir);
    const conversationId = service.createConversation({ projectId: null }).id;
    const result = await service.addFiles({ paths: [files.png.path, join(workspace.dir, "gone.png"), workspace.dir], target: "library", conversationId });
    assert.equal(result.added.length, 1);
    assert.deepEqual(result.rejected.map((entry) => entry.message), ["The file is not there.", "That is not a file."]);
    assert.equal(result.rejected[0].name, "gone.png");
    await assert.rejects(service.addFiles({ paths: [files.png.path], target: "library" }), /kept in a project or in a conversation/);
    await assert.rejects(service.addFiles({ paths: [files.png.path], target: "draft", projectId: service.createProject({ name: "P" }).id }), /attached to a conversation/);
    await assert.rejects(service.addFiles({ paths: Array(51).fill(files.png.path), target: "library", conversationId }), /the limit is 50/);
  }));

test("files attached while writing go with the message, in order, and stay with it after a restart", () =>
  withWorkspace("attach", async (workspace) => {
    let opened = workspace.open();
    const files = sampleFiles(workspace.dir);
    const conversationId = opened.service.createConversation({ projectId: null }).id;
    await opened.service.addFiles({ paths: [files.png.path, files.md.path], target: "draft", conversationId });
    assert.deepEqual(opened.service.view().current.draft.assets.map((asset) => asset.name), ["picture.png", "notes.md"]);

    opened.db.close();
    opened = workspace.open();
    assert.deepEqual(opened.service.view().current.draft.assets.map((asset) => asset.name), ["picture.png", "notes.md"], "an unsent attachment waits through a restart");
    // A message may be nothing but its files.
    opened.service.addMessage({ conversationId, body: "" });
    const message = opened.service.view().current.messages[0];
    assert.equal(message.body, "");
    assert.deepEqual(message.assets.map((asset) => asset.name), ["picture.png", "notes.md"]);
    assert.deepEqual(opened.service.view().current.draft.assets, []);
    assert.throws(() => opened.service.addMessage({ conversationId, body: "" }), /cannot be empty/);

    // An attached file's record cannot be taken out; one that is only in the library can.
    assert.throws(() => opened.service.removeAsset({ id: message.assets[0].id }), /attached to a message/);
    const extra = (await opened.service.addFiles({ paths: [files.wav.path], target: "library", conversationId })).added[0];
    opened.service.removeAsset({ id: extra });
    assert.equal(opened.service.view().current.library.some((asset) => asset.id === extra), false);
    assert.equal(existsSync(files.wav.path), true, "taking a record out does not touch the file");
    assert.match(opened.service.view().current.events.at(-1).summary, /The file itself was not touched/);
  }));

test("a file that goes away is marked missing and its record is kept; found again elsewhere, it is linked again", () =>
  withWorkspace("missing", async (workspace) => {
    let opened = workspace.open();
    const files = sampleFiles(workspace.dir);
    const conversationId = opened.service.createConversation({ projectId: null }).id;
    await opened.service.addFiles({ paths: [files.png.path], target: "draft", conversationId });
    opened.service.addMessage({ conversationId, body: "with a picture" });
    const id = opened.service.view().current.messages[0].assets[0].id;

    // Checked while the file is there: nothing changes and nothing is written.
    const events = opened.service.records.eventCount();
    assert.deepEqual(await opened.service.checkAssets({ ids: [id] }), { checked: 1, changed: 0 });
    assert.equal(opened.service.records.eventCount(), events);

    const moved = join(workspace.dir, "moved-away.png");
    copyFileSync(files.png.path, moved);
    rmSync(files.png.path);
    assert.deepEqual(await opened.service.checkAssets({ ids: [id] }), { checked: 1, changed: 1 });

    opened.db.close();
    opened = workspace.open();
    let asset = opened.service.view().current.messages[0].assets[0];
    assert.equal(asset.status, "missing");
    assert.match(asset.statusLabel, /Missing: the file is no longer where it was/);
    assert.equal(asset.preview, null, "a missing file is not offered for showing");
    assert.equal(asset.url, null);
    assert.ok(asset.missingSince);
    assert.equal(asset.name, "picture.png", "what it was is still known");
    assert.equal(asset.sha256, sha256(files.png.bytes));
    assert.equal(asset.path, files.png.path, "and where it was");
    assert.match(opened.service.view().current.events.at(-1).summary, /no longer where it was\. Its record is kept, and it can be linked again/);
    // Checked again, still missing: said once, not once per look.
    const afterMissing = opened.service.records.eventCount();
    assert.deepEqual(await opened.service.checkAssets({ ids: [id] }), { checked: 1, changed: 0 });
    assert.equal(opened.service.records.eventCount(), afterMissing);

    // A different file is not taken for it.
    const refused = await opened.service.relinkAsset({ id, path: files.wav.path });
    assert.deepEqual([refused.ok, refused.code], [false, "different_content"]);
    assert.equal(opened.service.view().current.messages[0].assets[0].status, "missing");
    const absent = await opened.service.relinkAsset({ id, path: join(workspace.dir, "nowhere.png") });
    assert.deepEqual([absent.ok, absent.code], [false, "missing"]);

    // The same content at its new place is.
    assert.deepEqual(await opened.service.relinkAsset({ id, path: moved }), { ok: true, same: true });
    asset = opened.service.view().current.messages[0].assets[0];
    assert.deepEqual([asset.status, asset.path, asset.preview, asset.missingSince], ["available", moved, "image", null]);
    assert.match(opened.service.view().current.events.at(-1).summary, /linked again at its new place/);
  }));

test("a file whose content changes is marked changed, not silently taken as the same file", () =>
  withWorkspace("changed", async (workspace) => {
    const { service, db } = workspace.open();
    const files = sampleFiles(workspace.dir);
    const conversationId = service.createConversation({ projectId: null }).id;
    const id = (await service.addFiles({ paths: [files.md.path], target: "library", conversationId })).added[0];
    const original = sha256(files.md.bytes);

    // Written again with the same content: still the same file.
    const later = new Date(Date.now() + 60_000);
    utimesSync(files.md.path, later, later);
    assert.deepEqual(await service.checkAssets({ ids: [id] }), { checked: 1, changed: 0 });
    assert.equal(service.view().current.library[0].status, "available");

    writeFileSync(files.md.path, "something else entirely\n");
    assert.deepEqual(await service.checkAssets({ ids: [id] }), { checked: 1, changed: 1 });
    let asset = service.view().current.library[0];
    assert.equal(asset.status, "changed");
    assert.equal(asset.statusLabel, "Changed since it was linked");
    assert.equal(asset.sha256, original, "the fingerprint on record is still the one of the file that was linked");

    // Put back as it was, it is the linked file again.
    writeFileSync(files.md.path, files.md.bytes);
    assert.deepEqual(await service.checkAssets({ ids: [id] }), { checked: 1, changed: 1 });
    assert.equal(service.view().current.library[0].status, "available");

    // Changed again, and this time the person takes the new content.
    writeFileSync(files.md.path, "the version I want now\n");
    await service.checkAssets({ ids: [id] });
    const wanted = sha256(Buffer.from("the version I want now\n"));
    // Asked first: the service says what the file is now, and takes nothing.
    const asked = await service.acceptAssetChange({ id });
    assert.deepEqual([asked.ok, asked.code, asked.sha256], [false, "different_content", wanted]);
    assert.deepEqual([service.view().current.library[0].status, service.view().current.library[0].sha256], ["changed", original]);
    // A yes that names no content, or some other content, covers nothing.
    for (const agreed of [undefined, null, "", original, "0".repeat(64), wanted.toUpperCase(), wanted.slice(0, 16), 7]) {
      const refused = await service.relinkAsset({ id, path: files.md.path, acceptDifferent: true, agreedSha256: agreed });
      assert.deepEqual([refused.ok, refused.code], [false, "changed_since_asked"], `a yes naming ${JSON.stringify(agreed)}`);
    }
    assert.deepEqual([service.view().current.library[0].status, service.view().current.library[0].sha256], ["changed", original], "nothing was taken");
    // The yes that names the content that was read is taken.
    assert.deepEqual(await service.acceptAssetChange({ id, agreedSha256: wanted }), { ok: true, same: false });
    asset = service.view().current.library[0];
    assert.deepEqual([asset.status, asset.sha256], ["available", sha256(Buffer.from("the version I want now\n"))]);
    const line = db.get("SELECT summary, data_json FROM events WHERE type = 'asset.replaced' ORDER BY id DESC LIMIT 1");
    assert.match(line.summary, /on your say/);
    assert.equal(JSON.parse(line.data_json).previousSha256, original, "the ledger keeps the fingerprint of what it replaced");
  }));

test("text is shown from its beginning, and a long file says that it was cut for showing", () =>
  withWorkspace("text", async (workspace) => {
    const { service } = workspace.open();
    const files = sampleFiles(workspace.dir);
    const big = join(workspace.dir, "big.log");
    writeFileSync(big, "0123456789abcdef".repeat(8_192)); // twice the preview size
    const conversationId = service.createConversation({ projectId: null }).id;
    const [md, log, png] = (await service.addFiles({ paths: [files.md.path, big, files.png.path], target: "library", conversationId })).added;

    const shown = await service.assetText({ id: md });
    assert.deepEqual([shown.ok, shown.text, shown.truncated], [true, files.md.bytes.toString("utf8"), false]);
    const cut = await service.assetText({ id: log });
    assert.deepEqual([cut.ok, cut.text.length, cut.truncated, cut.totalBytes], [true, TEXT_PREVIEW_BYTES, true, 131_072]);
    await assert.rejects(service.assetText({ id: png }), /not shown as text/);

    rmSync(files.md.path);
    const goneNow = await service.assetText({ id: md });
    assert.deepEqual([goneNow.ok, goneNow.message], [false, "The file is no longer where it was."]);
  }));

test("a conversation takes its files with it when it moves to another project", () =>
  withWorkspace("move-files", async (workspace) => {
    const { service } = workspace.open();
    const files = sampleFiles(workspace.dir);
    const projectId = service.createProject({ name: "Target" }).id;
    const conversationId = service.createConversation({ projectId: null }).id;
    await service.addFiles({ paths: [files.png.path], target: "library", conversationId });
    assert.equal(service.view().current.library.length, 1);
    service.moveConversation({ id: conversationId, projectId });
    const current = service.view().current;
    assert.equal(current.project.id, projectId);
    assert.deepEqual(current.library.map((asset) => asset.name), ["picture.png"]);
  }));
