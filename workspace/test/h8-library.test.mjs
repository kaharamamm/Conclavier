// The shared library (H8, D350): looked through before something new is made,
// and copied from, never changed.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, test } from "node:test";
import { createLibrary, targetOf } from "../src/library/library.mjs";
import { mcpAnswer, questionOf, toolNames, LIBRARY_COPY, LIBRARY_SEARCH } from "../src/claude/tools.ts";
import { relayWanted, withoutRelayed } from "../src/relay/wanted.ts";
import { chatToolsText, workOf } from "../src/chat/transcript.ts";

const made = [];
after(() => made.forEach((dir) => rmSync(dir, { recursive: true, force: true })));
const put = (root, rel, body = rel) => {
  mkdirSync(dirname(join(root, rel)), { recursive: true });
  writeFileSync(join(root, rel), body);
};
function shelf() {
  const top = mkdtempSync(join(tmpdir(), "conclavier-library-"));
  made.push(top);
  const root = join(top, "Library");
  const folder = join(top, "work");
  mkdirSync(folder, { recursive: true });
  put(root, "Ours/Audio/click/click_1.ogg");
  put(root, "Ours/Images/cover-v1.png");
  put(root, "Ours/Images/cover-v2.png");
  put(root, "Ours/manifest.json", JSON.stringify({ items: [
    { id: "ui-click", category: "Audio/Sound-Effects/UI", files: ["Audio/click/click_1.ogg"], approved: { words: "keep" }, ours_because: "made by us", source_id: "prompts: a soft brass tick for a menu", first_game: "Lantern" },
    { id: "cover-v1", category: "Images/Covers", files: ["Images/cover-v1.png"], approved: {}, superseded_by: "cover-v2" },
    { id: "cover-v2", category: "Images/Covers", files: ["Images/cover-v2.png"], approved: {}, tags: ["winter"] },
    { id: "gone", category: "Images", files: ["Images/not-there.png"], approved: {} },
  ] }));
  put(root, "Downloaded/Sounds/Doors - Anna/door_creak_01.wav");
  put(root, "Downloaded/Sounds/Doors - Anna/License.txt");
  put(root, "Downloaded/Models/Paid Trees/oak_tree.glb");
  put(root, "Downloaded/Icons/loose/heart.svg");
  put(root, "References/Games/heart-screen.png");
  put(root, "Work-in-progress/heart-try.png");
  put(root, "Catalog/manifest-packs.json", JSON.stringify([
    { id: "doors", kind: "sound-pack", title: "Doors", author: "Anna", description: "Creaking doors.", licence: "CC BY 4.0", final_use: "allowed-with-credit", licence_notes: "Credit: Doors by Anna.", path: join(root, "Downloaded/Sounds/Doors - Anna") },
    { id: "trees", kind: "model-pack", title: "Trees", description: "Oak trees.", licence: "All rights reserved", final_use: "not-allowed", path: join(root, "Downloaded/Models/Paid Trees") },
    { id: "elsewhere", kind: "icons", title: "Heart elsewhere", final_use: "allowed", licence: "CC0", path: join(top, "elsewhere") },
  ]));
  const kept = new Map([["library_root", root]]);
  const events = [];
  const records = { setting: (key) => kept.get(key) ?? null, setSetting: (key, value) => kept.set(key, value), tx: (work) => work(), event: (event) => events.push(event) };
  return { root, folder, events, library: createLibrary({ records, refusal: (path) => (path.includes("own files") ? "That folder holds this app\u{2019}s own files." : null) }) };
}
const every = (dir) => readdirSync(dir, { recursive: true }).map(String).sort().map((rel) => `${rel}:${statSync(join(dir, rel)).size}`).join("\n");

test("a search finds what is described and what is only named, says what its licence asks, and leaves out what may not be used", async () => {
  const { library } = shelf();
  const click = await library.search({ text: "menu clicks", kind: "sound" });
  assert.match(click.text, /ui-click/);
  assert.match(click.text, /a soft brass tick for a menu/);
  assert.match(click.text, /Ours\/Audio\/click\/click_1\.ogg/);
  assert.match(click.text, /own work: free to use\. Made for Lantern/);
  const doors = await library.search({ text: "door creak" });
  assert.match(doors.text, /CC BY 4\.0, by Anna\. It must be credited: Credit: Doors by Anna\./);
  assert.match(doors.text, /door_creak_01\.wav/);
  const heart = await library.search({ text: "heart icon", kind: "icon" });
  assert.match(heart.text, /Downloaded\/Icons\/loose\/heart\.svg/);
  assert.match(heart.text, /No licence is on record/);
  assert.doesNotMatch(heart.text, /References|Work-in-progress|elsewhere/);
  assert.match((await library.search({ text: "oak tree" })).text, /Nothing in the person's library fits/);
  const covers = await library.search({ text: "cover" });
  assert.match(covers.text, /cover-v2/);
  assert.doesNotMatch(covers.text, /cover-v1/);
  assert.equal((await library.search({ text: "the of" })).ok, false);
});

test("a copy goes into the folder, never over a file or out of it, and the library stays as it was", async () => {
  const { library, root, folder } = shelf();
  const before = every(root);
  const one = await library.copy({ path: "Downloaded/Sounds/Doors - Anna/door_creak_01.wav", to: "assets/door.wav", folder });
  assert.equal(one.ok, true, one.text);
  assert.equal(one.into, "assets/door.wav");
  assert.match(one.text, /must be credited/);
  assert.equal(readFileSync(join(folder, "assets/door.wav"), "utf8"), "Downloaded/Sounds/Doors - Anna/door_creak_01.wav");
  writeFileSync(join(folder, "assets/door.wav"), "changed");
  const again = await library.copy({ path: "Downloaded/Sounds/Doors - Anna/door_creak_01.wav", to: "assets/door.wav", folder });
  assert.match(again.text, /already there/);
  assert.equal(readFileSync(join(folder, "assets/door.wav"), "utf8"), "changed");
  const whole = await library.copy({ path: "Downloaded/Sounds/Doors - Anna", to: "doors/", folder });
  assert.equal(whole.files, 2);
  assert.ok(existsSync(join(folder, "doors/Doors - Anna/License.txt")), "a pack's licence comes with it");
  for (const [path, to] of [["../work/x", ""], ["References/Games/heart-screen.png", ""], ["Downloaded/Models/Paid Trees/oak_tree.glb", ""], ["Ours/Images/cover-v1.png", ""], ["Ours/Images/cover-v2.png", "../out.png"], ["Ours/Images/cover-v2.png", ".git/hooks/x.png"], ["Ours/nothing.png", ""], ["Ours/Images/cover-v1.png::$DATA", ""], ["Ours/Images/cover-v1.png.", ""], ["", ""]]) assert.equal((await library.copy({ path, to, folder })).ok, false, `${path} to ${to}`);
  assert.equal(existsSync(join(dirname(folder), "out.png")), false);
  assert.equal(every(root), before);
});

test("a folder with something refused in it is copied without that", async () => {
  const { library, folder } = shelf();
  const done = await library.copy({ path: "Ours/Images", folder });
  assert.equal(done.files, 1);
  assert.deepEqual(readdirSync(join(folder, "Images")), ["cover-v2.png"]);
});

test("the person chooses it and stops using it; a library whose drive is gone is said, and nothing breaks", async () => {
  const { library, root, events } = shelf();
  assert.equal(library.choose({ path: join(root, "own files") }).ok, false);
  assert.equal(library.choose({ path: root }).ok, true);
  await library.ready();
  assert.equal(library.view().path, root);
  assert.ok(library.view().files > 0);
  rmSync(root, { recursive: true });
  assert.match((await library.search({ text: "door" })).text, /cannot be reached now/);
  assert.match((await library.copy({ path: "Ours/x.png", folder: dirname(root) })).text, /cannot be reached now/);
  assert.equal(library.choose({ path: null }).ok, true);
  assert.equal(library.on(), false);
  assert.equal(events.length, 2);
});

test("every AI is offered it where the library is on, a judge never, and a copy is asked as a new file in its folder", async () => {
  const folder = join(tmpdir(), "a-folder");
  const work = workOf({ role: "chat", folder, tools: { web: false, files: true, commands: false, pictures: false }, library: true });
  assert.equal(work.library, true);
  assert.match(chatToolsText(work), /library_search/);
  assert.doesNotMatch(chatToolsText({ ...work, library: false }), /library/);
  assert.deepEqual(relayWanted(work, true).names, [LIBRARY_SEARCH, LIBRARY_COPY]);
  assert.equal(withoutRelayed(work, true).library, undefined);
  assert.ok(toolNames({ web: false, files: true, commands: false, library: true }).includes(LIBRARY_COPY));
  assert.ok(!toolNames({ web: false, files: true, commands: false, library: true, readOnly: true }).includes(LIBRARY_COPY));
  assert.equal(questionOf(LIBRARY_SEARCH, { text: "door" }, folder).kind, "library");
  const asked = questionOf(LIBRARY_COPY, { path: "Ours/a/b.png", to: "../b.png" }, folder);
  assert.equal(asked.kind, "write");
  assert.deepEqual(asked.paths, [join(tmpdir(), "b.png")]);
  assert.equal(targetOf(folder, "Ours/a/b.png", "art"), join(folder, "art", "b.png"));
  const listed = await mcpAnswer("1", { id: 1, method: "tools/list" }, [LIBRARY_SEARCH, LIBRARY_COPY]);
  assert.equal(listed.response.response.mcp_response.result.tools.length, 2);
  const seen = [];
  await mcpAnswer("2", { id: 2, method: "tools/call", params: { name: "library_copy", arguments: { path: "Ours/a.png", to: "x/" } } }, [LIBRARY_COPY], { library: async (input) => (seen.push(input), { ok: true, text: "done" }) });
  assert.equal(seen[0].action, "copy");
  assert.equal(seen[0].to, "x/");
});
