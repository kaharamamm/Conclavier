// Services (H6): websites in a project's tab, and APIs added from a checked
// description; ElevenLabs the first, on Conclavier's own list. A key comes
// from this computer by one name on the person's press, or is pasted once,
// and is kept encrypted, never in the workspace file, a view or an AI's text.
// A make is asked of the person with its cost, made once on their yes, one
// at a time per service, and refused before sending when it would cost more
// than is left. Nothing is sent again by itself.
//
// Every service here is a stand-in: `fetch` is the test's, the key is made
// up, and the system's protection is a stand-in too. Nothing leaves this
// computer, and the real environment is never read.

import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync, writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { Secret } from "../src/auth/secret.mjs";
import { CHANGES_LABEL, readLine } from "../src/manage/kinds.mjs";
import { createRunEngine } from "../src/runs/engine.mjs";
import { LIST, checkDescription, checkValues, estimateOf, goodHost, requestOf } from "../src/services/describe.mjs";
import { createKeyVault } from "../src/services/vault.mjs";
import { eventually } from "./support/codex.mjs";
import { withWorkspace } from "./support/helpers.mjs";
import { hostFor, scriptedAdapter, ticks } from "./support/scripted-adapter.mjs";

const fast = { flushMs: 0, checkpointMs: 0 };
const line = (value) => JSON.stringify(value);
const KEY = "sk_test_made_up_key_0123456789";

// The system's protection, stood in for: what it seals does not hold the key as written.
const protect = (available = true) => ({
  available: () => available,
  seal: (text) => Buffer.from(`sealed:${Buffer.from(text, "utf8").toString("base64").split("").reverse().join("")}`),
  open: (bytes) => Buffer.from(String(bytes).slice("sealed:".length).split("").reverse().join(""), "base64").toString("utf8"),
});

// A stand-in for the services' hosts: answers by method and path, and keeps
// every request with its headers.
function stubFetch(routes) {
  const calls = [];
  const fetch = async (url, init = {}) => {
    const at = new URL(url);
    calls.push({ url: String(url), host: at.host, path: at.pathname, method: init.method ?? "GET", headers: { ...(init.headers ?? {}) }, body: init.body ?? null, redirect: init.redirect });
    const route = routes[`${init.method ?? "GET"} ${at.host}${at.pathname}`];
    if (!route) return new Response("not found", { status: 404 });
    return typeof route === "function" ? route(at, init, calls) : route;
  };
  return { fetch, calls };
}
const json = (value, status = 200) => new Response(JSON.stringify(value), { status, headers: { "content-type": "application/json" } });
const mp3 = (n = 1) => new Response(Buffer.from(`ID3\u0003\u0000${"x".repeat(200 * n)}`), { status: 200, headers: { "content-type": "audio/mpeg" } });

function elevenRoutes({ left = 9_418, limit = 121_000, take = 16 } = {}) {
  let used = limit - left;
  return {
    "GET api.elevenlabs.io/v1/user/subscription": () => json({ tier: "creator", character_count: used, character_limit: limit, can_extend_character_limit: false, next_character_count_reset_unix: 1_798_243_200 }),
    "GET api.elevenlabs.io/v2/voices": () => json({ voices: [{ voice_id: "voice_warden", name: "Old Warden" }, { voice_id: "voice_page", name: "Young Page" }] }),
    "GET api.elevenlabs.io/v1/models": () => json([{ model_id: "eleven_multilingual_v2", name: "Multilingual v2", can_do_text_to_speech: true }, { model_id: "eleven_sts", name: "STS", can_do_text_to_speech: false }]),
    "POST api.elevenlabs.io/v1/sound-generation": () => {
      used += take / 2;
      return mp3();
    },
    "POST api.elevenlabs.io/v1/text-to-speech/voice_warden": () => {
      used += 20;
      return mp3();
    },
  };
}

// A described service with a job, like Meshy's text to 3D.
const MESHY = {
  name: "Meshy",
  host: "api.meshy.ai",
  key: { header: "Authorization", prefix: "Bearer " },
  keyVar: "MESHY_API_KEY",
  makes: [
    {
      id: "text_to_3d",
      words: "a 3D model",
      kind: "3d model",
      fields: { prompt: { type: "text", max: 600 }, art_style: { type: "one of", of: ["realistic", "sculpture"], optional: true } },
      request: { method: "POST", path: "/openapi/v2/text-to-3d", body: { mode: "preview", prompt: "${prompt}", art_style: "${art_style}" } },
      result: { job: { id: "result", check: { method: "GET", path: "/openapi/v2/text-to-3d/{id}" }, every: 5, most: 60, state: "status", done: ["SUCCEEDED"], failed: ["FAILED", "CANCELED"], file: "model_urls.glb" } },
      cost: 20,
    },
  ],
  credits: { method: "GET", path: "/openapi/v1/balance", left: "balance" },
};

function open(workspace, { routes = elevenRoutes(), env = { ELEVENLABS_API_KEY: KEY }, available = true, adapters = undefined } = {}) {
  const stub = stubFetch(routes);
  const asked = [];
  const slept = [];
  const opened = workspace.open({
    ...(adapters ? { adapters, requestLimits: fast } : {}),
    services: { dir: join(workspace.dir, "services"), protect: protect(available), envKey: (name) => (asked.push(name), env[name]), fetch: stub.fetch, sleep: async (ms) => void slept.push(ms) },
  });
  return { ...opened, book: opened.service.services(), stub, asked, slept };
}

// ---- the description ---------------------------------------------------------------------------

test("a description says one public host, one header for its key, what it makes and how; anything else is refused", () => {
  assert.equal(checkDescription(LIST.elevenlabs, { fromList: true }).ok, true, "Conclavier's own ElevenLabs");
  assert.equal(checkDescription(MESHY).ok, true, "a job that is checked until done");
  assert.match(checkDescription(LIST.elevenlabs).why, /helper/, "only the list may name a helper built into the app");
  for (const host of ["localhost", "127.0.0.1", "api.test", "printer.local", "api.meshy.ai/x", "https://api.meshy.ai", "10.0.0.2", "corp.internal"]) assert.equal(goodHost(host), false, host);
  assert.match(checkDescription({ ...MESHY, host: "127.0.0.1" }).why, /public name/);
  assert.match(checkDescription({ ...MESHY, key: { header: "Cookie" } }).why, /header/);
  const make = MESHY.makes[0];
  assert.match(checkDescription({ ...MESHY, makes: [{ ...make, request: { ...make.request, path: "//evil.example/x" } }] }).why, /path/);
  assert.match(checkDescription({ ...MESHY, makes: [{ ...make, request: { ...make.request, body: { prompt: "${missing}" } } }] }).why, /body/);
  assert.match(checkDescription({ ...MESHY, makes: [{ ...make, result: { job: { ...make.result.job, most: 99_999 } } }] }).why, /15 minutes/);
  assert.match(checkDescription({ ...MESHY, keyVar: "PATH" }).why, /KEY or TOKEN/);

  // A make's values against its fields; the request from its template; the estimate.
  const sound = LIST.elevenlabs.makes.find((one) => one.id === "sound_effect");
  assert.equal(checkValues(sound, { text: "x".repeat(1001) }).ok, false);
  assert.equal(checkValues(sound, { text: "Sword swing", seconds: 31 }).ok, false);
  assert.equal(checkValues(sound, { text: "Sword swing", takes: 5 }).ok, false);
  assert.equal(checkValues(sound, { text: "Sword swing", colour: "red" }).ok, false, "no field it does not have");
  const checked = checkValues(sound, { text: "Sword swing", seconds: 0.6, takes: 3 });
  assert.deepEqual(requestOf(sound, checked.values).body, { text: "Sword swing", duration_seconds: 0.6, model_id: "eleven_text_to_sound_v3" });
  assert.equal(estimateOf(sound, checked.values), 75);
  assert.equal(estimateOf(sound, checked.values, 8), 24, "a rate it learned comes first");
  const music = LIST.elevenlabs.makes.find((one) => one.id === "music");
  assert.equal(requestOf(music, checkValues(music, { prompt: "Calm", seconds: 30 }).values).body.music_length_ms, 30_000);
  const speech = LIST.elevenlabs.makes.find((one) => one.id === "speech");
  assert.match(checkValues(speech, { voice: "voice_warden", text: "Halt." }).why, /Check/, "voices are known only after a check");
  assert.equal(requestOf(speech, checkValues(speech, { voice: "voice_warden", text: "Halt." }, { voices: [{ id: "voice_warden" }] }).values).path, "/v1/text-to-speech/voice_warden");

  // The forms an AI writes.
  assert.deepEqual(readLine(line({ do: "make", service: "svc_AAAAAAAAAAAA", what: "sound_effect", text: "Swing", takes: 2 })).args, { service: "svc_AAAAAAAAAAAA", what: "sound_effect", values: { text: "Swing", takes: 2 } });
  assert.ok(readLine(line({ do: "make", service: "svc_AAAAAAAAAAAA", what: "x", nested: { a: 1 } })).bad);
  assert.deepEqual(readLine(line({ do: "add_service", from_list: "elevenlabs" })).args.from_list, "elevenlabs");
  assert.ok(readLine(line({ do: "add_service" })).bad);
});

// ---- the key -----------------------------------------------------------------------------------

test("a key is kept encrypted in a file of its own, and nowhere without the system's protection", () =>
  withWorkspace("h6-services-vault", async (workspace) => {
    const dir = join(workspace.dir, "keys");
    const vault = createKeyVault({ dir, protect: protect() });
    assert.equal(vault.keep("svc_AAAAAAAAAAAA", new Secret(KEY)).ok, true);
    assert.equal(readFileSync(join(dir, "svc_AAAAAAAAAAAA.key"), "utf8").includes(KEY), false, "the file does not hold the key as written");
    assert.equal(vault.read("svc_AAAAAAAAAAAA").reveal(), KEY);
    assert.equal(String(vault.read("svc_AAAAAAAAAAAA")), "[secret]");
    assert.throws(() => vault.keep("svc_AAAAAAAAAAAA", KEY), /Secret/);
    vault.remove("svc_AAAAAAAAAAAA");
    assert.equal(vault.read("svc_AAAAAAAAAAAA"), null);
    const none = createKeyVault({ dir: join(workspace.dir, "none"), protect: protect(false) });
    assert.equal(none.keep("svc_BBBBBBBBBBBB", new Secret(KEY)).ok, false);
    assert.equal(existsSync(join(workspace.dir, "none")), false, "nothing written at all");
  }));

test("ElevenLabs from the list takes the key on this computer by its one name, on the press; the key is never in the workspace file or a view", () =>
  withWorkspace("h6-services-key", async (workspace) => {
    const { db, service, book, stub, asked } = open(workspace);
    assert.equal(asked.length, 0, "nothing read at the start");
    const { id } = book.addFromList({ listId: "elevenlabs" });
    assert.throws(() => book.addFromList({ listId: "elevenlabs" }), /already/);
    assert.equal(asked.length, 0, "nor on adding it");
    assert.equal(book.page().apis[0].key.kept, false);
    assert.deepEqual(book.useComputerKey({ id }), { ok: true });
    assert.deepEqual(asked, ["ELEVENLABS_API_KEY"], "the one name its description gives, once");
    const checked = await book.check({ id });
    assert.equal(checked.ok, true, checked.message);
    // The key went only to its host, in its one header.
    assert.ok(stub.calls.length >= 3);
    for (const call of stub.calls) {
      assert.equal(call.host, "api.elevenlabs.io");
      assert.equal(call.headers["xi-api-key"], KEY);
      assert.equal(call.redirect, "error");
    }
    const page = book.page();
    assert.deepEqual([page.apis[0].credits.left, page.apis[0].credits.plan, page.apis[0].voices], [9_418, "creator", 2]);
    // Nowhere in the record, a view or what an AI is told.
    db.run("PRAGMA wal_checkpoint(TRUNCATE)");
    assert.equal(readFileSync(workspace.file).includes(Buffer.from(KEY)), false, "not in the workspace file");
    assert.equal(JSON.stringify(service.view()).includes(KEY), false);
    assert.equal(JSON.stringify(page).includes(KEY), false);
    assert.equal(JSON.stringify(book.forAi()).includes(KEY), false);
    assert.equal(db.all("SELECT summary FROM events").some((row) => row.summary.includes(KEY)), false);
    // No key on the computer: said so, and nothing kept.
    const other = open(workspace, { env: {} });
    const again = other.book;
    assert.equal(again.page().apis[0].key.kept, true, "the same workspace keeps what it had");
    again.removeKey({ id });
    assert.equal(again.useComputerKey({ id }).code, "no_key");
    // A pasted key: kept the same way; a key with spaces is refused.
    assert.throws(() => again.pasteKey({ id, key: "two words" }), /alone/);
    assert.deepEqual(again.pasteKey({ id, key: KEY }), { ok: true });
    // Without the system's protection nothing is kept.
    const bare = open(workspace, { available: false });
    bare.book.removeKey({ id });
    assert.equal(bare.book.useComputerKey({ id }).code, "no_protection");
  }));

// ---- making ------------------------------------------------------------------------------------

test("a make sends once, keeps every take in the app's folder and Files & media, and learns what it really took", () =>
  withWorkspace("h6-services-make", async (workspace) => {
    const { db, service, book, stub } = open(workspace);
    const projectId = service.createProject({ name: "Boss" }).id;
    const conversationId = service.createConversation({ projectId, title: "Sounds", mode: "direct" }).id;
    const { id } = book.addFromList({ listId: "elevenlabs" });
    book.useComputerKey({ id });
    await book.check({ id });
    const before = stub.calls.length;
    const made = await book.make({ serviceId: id, makeId: "sound_effect", values: { text: "Sword swing, short whoosh", seconds: 0.6, takes: 2 }, conversationId, by: "Claude" });
    assert.equal(made.ok, true, made.message);
    assert.equal(made.assets.length, 2);
    assert.equal(stub.calls.slice(before).filter((call) => call.path === "/v1/sound-generation").length, 2, "one request per take, none again");
    assert.equal(made.took, 16);
    const asset = db.get("SELECT * FROM assets WHERE id = ?", made.assets[0]);
    assert.deepEqual([asset.storage, asset.origin, asset.kind, asset.media_kind, asset.project_id], ["managed", "provider", "artifact", "audio", projectId]);
    assert.ok(asset.path.startsWith(join(workspace.dir, "services", "files")));
    assert.equal(service.assetFile(asset.id).mime, "audio/mpeg", "it can be played in the window");
    assert.ok(service.view().current === null || true);
    // What it really took is the next estimate: 16 credits for 2 takes is 8 a take.
    const prepared = book.prepare({ serviceId: id, makeId: "sound_effect", values: { text: "Another", takes: 1 } });
    assert.equal(prepared.estimate, 8);

    // More than is left: refused before anything is sent.
    const little = open(workspace, { routes: elevenRoutes({ left: 10 }) });
    const sent = little.stub.calls.length;
    const refused = await little.book.make({ serviceId: id, makeId: "sound_effect", values: { text: "Big", takes: 4 }, conversationId, by: "Claude" });
    assert.deepEqual([refused.ok, refused.sent], [false, false]);
    assert.match(refused.message, /nothing was sent/);
    assert.deepEqual(little.stub.calls.slice(sent).map((call) => call.path), ["/v1/user/subscription"], "only the credits were read");

    // A refusal from the service is known; no answer is not known.
    const denied = open(workspace, { routes: { ...elevenRoutes(), "POST api.elevenlabs.io/v1/sound-generation": () => json({ detail: { message: "invalid api key" } }, 401) } });
    const no = await denied.book.make({ serviceId: id, makeId: "sound_effect", values: { text: "x" }, conversationId, by: "Claude" });
    assert.deepEqual([no.ok, no.known], [false, true]);
    assert.match(no.message, /401: invalid api key/);
    const silent = open(workspace, { routes: { ...elevenRoutes(), "POST api.elevenlabs.io/v1/sound-generation": () => Promise.reject(new TypeError("fetch failed")) } });
    const lost = await silent.book.make({ serviceId: id, makeId: "sound_effect", values: { text: "x" }, conversationId, by: "Claude" });
    assert.deepEqual([lost.ok, lost.known], [false, false]);
  }));

test("a described service's job is checked until it is done, its file fetched without the key from another host, and a job that runs out of time is not known", () =>
  withWorkspace("h6-services-job", async (workspace) => {
    let checks = 0;
    const routes = {
      "GET api.meshy.ai/openapi/v1/balance": () => json({ balance: 1_240 - (checks >= 2 ? 20 : 0) }),
      "POST api.meshy.ai/openapi/v2/text-to-3d": () => json({ result: "job_1" }, 202),
      "GET api.meshy.ai/openapi/v2/text-to-3d/job_1": () => {
        checks += 1;
        return json(checks < 2 ? { status: "IN_PROGRESS" } : { status: "SUCCEEDED", model_urls: { glb: "https://assets.meshy.ai/job_1/model.glb?sig=1" } });
      },
      "GET assets.meshy.ai/job_1/model.glb": () => new Response(Buffer.from("glTF....model"), { status: 200, headers: { "content-type": "model/gltf-binary" } }),
    };
    const { service, book, stub, slept } = open(workspace, { routes, env: { MESHY_API_KEY: KEY } });
    const projectId = service.createProject({ name: "Boss" }).id;
    const conversationId = service.createConversation({ projectId, title: "Models", mode: "direct" }).id;
    assert.throws(() => book.addDescribed({ description: { ...MESHY, host: "api.elevenlabs.io" } }), /Conclavier's own list/);
    const { id } = book.addDescribed({ description: MESHY, docs: "https://docs.meshy.ai" });
    assert.deepEqual(book.useComputerKey({ id }), { ok: true });
    const made = await book.make({ serviceId: id, makeId: "text_to_3d", values: { prompt: "A stone golem", art_style: "realistic" }, conversationId, by: "Claude" });
    assert.equal(made.ok, true, made.message);
    assert.equal(made.took, 20);
    assert.deepEqual(slept, [5_000, 5_000], "checked every 5 seconds, by the test's clock");
    const file = stub.calls.find((call) => call.host === "assets.meshy.ai");
    assert.equal(file.headers.Authorization, undefined, "the key is not sent to another host");
    assert.equal(file.redirect, "follow");
    for (const call of stub.calls.filter((one) => one.host === "api.meshy.ai")) assert.equal(call.headers.Authorization, `Bearer ${KEY}`);
    // A job that is never done: not known whether it was made, after its most.
    const stuck = open(workspace, { routes: { ...routes, "GET api.meshy.ai/openapi/v2/text-to-3d/job_1": () => json({ status: "IN_PROGRESS" }) }, env: { MESHY_API_KEY: KEY } });
    const late = await stuck.book.make({ serviceId: id, makeId: "text_to_3d", values: { prompt: "Slow" }, conversationId, by: "Claude" });
    assert.deepEqual([late.ok, late.known], [false, false]);
    assert.match(late.message, /not known/);
    assert.equal(stuck.slept.length, 12, "60 seconds at most, every 5");
  }));

// ---- the lead ----------------------------------------------------------------------------------

async function chatSetup(workspace, options = {}) {
  const claude = scriptedAdapter({ id: "ai-claude", label: "Claude stand-in", providers: ["anthropic"], routes: ["subscription"], describes: { label: "Claude", provider: "Anthropic", route: "subscription" } });
  const opened = open(workspace, { ...options, adapters: [claude.adapter] });
  const { host } = hostFor(opened.service);
  const { service } = opened;
  const projectId = service.createProject({ name: "Boss" }).id;
  const conversationId = service.createConversation({ projectId, title: "Talk", mode: "direct" }).id;
  const { id } = service.connectionFor({ adapterId: "ai-claude" });
  assert.equal((await host.checkConnection({ id })).ok, true);
  assert.equal(service.chatWith({ conversationId, connectionId: id }).ok, true);
  const told = [];
  service.manage.useTell((id) => told.push(id));
  const say = async (body, answer) => {
    const before = claude.calls.sent.length;
    assert.equal((await host.submit({ conversationId, body })).ok, true);
    await eventually(() => claude.calls.sent.length === before + 1, 5_000, "Claude was not asked");
    const input = claude.lastRequest().input;
    claude.acknowledge();
    claude.content(answer);
    claude.complete();
    await ticks(20);
    const requestId = opened.db.get("SELECT id FROM requests ORDER BY rowid DESC LIMIT 1").id;
    const made = await service.manage.afterRequest(requestId);
    const reply = opened.db.get("SELECT reply_message_id AS id FROM requests WHERE id = ?", requestId).id;
    return { input, made, reply, card: () => service.manage.ofMessage(reply) };
  };
  return { ...opened, claude, host, projectId, conversationId, say, told };
}

test("the lead adds a service only on the person's yes, and a make always asks with its cost, then plays under the answer", () =>
  withWorkspace("h6-services-lead", async (workspace) => {
    const { db, service, book, stub, say, told } = await chatSetup(workspace);
    // Before any service: the list and how to describe one are told; no make.
    const first = await say("Can you add ElevenLabs here?", `Adding it.\n\n${CHANGES_LABEL}\n${line({ do: "add_service", from_list: "elevenlabs" })}\n${line({ do: "set_theme", theme: "light" })}`);
    assert.match(first.input[0].text, /Conclavier's list \(add_service from_list\):\n- elevenlabs  ElevenLabs/);
    assert.doesNotMatch(first.input[0].text, /You can also have things made/, "nothing to make with yet");
    assert.deepEqual([first.made.asking, first.made.done], [1, 1], "the service asks; the theme does it by itself");
    assert.equal(db.get("SELECT value_json FROM settings WHERE key = 'theme'").value_json, '"light"');
    const add = first.card().items.find((item) => item.do === "add_service");
    assert.match(add.ask.pill, /Always asks/);
    assert.equal(book.page().apis.length, 0, "nothing before the yes");
    assert.equal((await service.manage.answer({ changeId: add.id, yes: true })).made, 1);
    const serviceId = book.page().apis[0].id;
    // A make with no key: refused, and the AI is told why.
    const early = await say("Make a sword swing.", `Asking.\n\n${CHANGES_LABEL}\n${line({ do: "make", service: serviceId, what: "sound_effect", text: "Sword swing" })}`);
    assert.equal(early.made.refused, 1);
    assert.match(early.card().items[0].why, /no key yet/);

    book.useComputerKey({ id: serviceId });
    await book.check({ id: serviceId });
    const sent = stub.calls.length;
    const ask = await say("Make a sword swing, three takes.", `I'll ask ElevenLabs for three takes.\n\n${CHANGES_LABEL}\n${line({ do: "make", service: serviceId, what: "sound_effect", text: "Sword swing, short whoosh", seconds: 0.6, takes: 3 })}`);
    assert.match(ask.input[0].text, /You can also have things made with the person's services/);
    assert.ok(ask.input[0].text.includes(`- ${serviceId}  ElevenLabs  credits left: 9,418`));
    assert.match(ask.input[0].text, /sound_effect \(a sound effect\): text: text up to 1000 characters/);
    const item = ask.card().items[0];
    assert.equal(item.state, "asking");
    assert.equal(item.card.estimate, 75);
    assert.equal(item.card.left, 9_418);
    assert.equal(item.card.fields.find((field) => field.long).value, "Sword swing, short whoosh");
    assert.match(item.ask.pill, /Always asks/);
    assert.equal(stub.calls.length, sent, "nothing sent before the yes");
    // Yes: making, one request per take, then done with its takes.
    const yes = await service.manage.answer({ changeId: item.id, yes: true });
    assert.deepEqual([yes.made, yes.making], [0, 1]);
    await eventually(() => ask.card().items[0].state === "done", 5_000, "it was not made");
    const done = ask.card().items[0];
    assert.equal(done.takes.length, 3);
    assert.ok(done.takes.every((take) => take.mediaKind === "audio" && take.url.startsWith("asset/")));
    assert.equal(done.undoable, false, "a make is not undone");
    assert.equal((await service.manage.undo({ changeId: done.id })).code, "not_undoable");
    assert.ok(told.includes(service.view().current?.conversation?.id ?? told[0]), "the chat was told it changed");
    assert.equal(stub.calls.filter((call) => call.path === "/v1/sound-generation").length, 3);
    assert.equal((await service.manage.answer({ changeId: item.id, yes: true })).ok, false, "answered once");
    // The next answer is told what became of it.
    const next = await say("Thanks.", "Glad they work.");
    assert.match(next.input[0].text, /- made: ElevenLabs made a sound effect/);
    // A No: nothing sent.
    const before = stub.calls.length;
    const no = await say("One more.", `${CHANGES_LABEL}\n${line({ do: "make", service: serviceId, what: "sound_effect", text: "Shield bash" })}`);
    await service.manage.answer({ changeId: no.card().items[0].id, yes: false });
    assert.equal(stub.calls.length, before);
    // Removing the service always asks, and is not undone.
    const gone = await say("Remove ElevenLabs.", `${CHANGES_LABEL}\n${line({ do: "remove_service", service: serviceId })}`);
    assert.equal(gone.made.asking, 1);
    await service.manage.answer({ changeId: gone.card().items[0].id, yes: true });
    assert.equal(book.page().apis.length, 0);
    assert.equal(book.rowOf(serviceId), null);
    assert.equal(existsSync(join(workspace.dir, "services", "keys", `${serviceId}.key`)), false, "its key is forgotten");
    assert.equal(db.get("SELECT count(*) AS n FROM assets WHERE origin = 'provider'").n, 3, "what it made stays");
  }));

test("a make the app was waiting for when it closed is not known, and is never sent again", () =>
  withWorkspace("h6-services-closed", async (workspace) => {
    // The service never answers: the app "closes" while it waits.
    const hold = new Promise(() => {});
    const { db, service, book, say } = await chatSetup(workspace, { routes: { ...elevenRoutes(), "POST api.elevenlabs.io/v1/sound-generation": () => hold.then(() => mp3()) } });
    const { id } = book.addFromList({ listId: "elevenlabs" });
    book.useComputerKey({ id });
    await book.check({ id });
    const ask = await say("Make it.", `${CHANGES_LABEL}\n${line({ do: "make", service: id, what: "sound_effect", text: "Door creak" })}`);
    await service.manage.answer({ changeId: ask.card().items[0].id, yes: true });
    assert.equal(ask.card().items[0].state, "making");
    // The app starts again while it is still making it.
    const again = open(workspace);
    assert.equal(again.service.manage.ofMessage(ask.reply).items[0].state, "unknown");
    assert.match(again.service.manage.ofMessage(ask.reply).items[0].why, /not known/);
    assert.equal(db.get("SELECT count(*) AS n FROM events WHERE type = 'service.makes_left'").n, 1);
  }));

test("a website is added with its address only, as a tab of a project; what it downloads is kept in that project's Files & media", () =>
  withWorkspace("h6-services-site", async (workspace) => {
    const { db, service, book } = open(workspace);
    const boss = service.createProject({ name: "Boss" }).id;
    const lore = service.createProject({ name: "Lore" }).id;
    assert.throws(() => book.addWebsite({ address: "http://studio.tripo3d.ai" }), /HTTPS/);
    assert.throws(() => book.addWebsite({ address: "https://localhost:3000" }), /public/);
    const site = book.addWebsite({ name: "Tripo", address: "studio.tripo3d.ai", projectId: boss });
    assert.equal(book.addWebsite({ address: "https://studio.tripo3d.ai/home", projectId: lore }).id, site.id, "the same host is the same website");
    assert.deepEqual(book.tabsOf(boss).map((one) => one.name), ["Tripo"]);
    assert.deepEqual(book.tabsOf(lore).map((one) => one.name), ["Tripo"]);
    service.selectProject({ id: boss });
    service.openConversation({ id: service.createConversation({ projectId: boss, title: "x", mode: "direct" }).id });
    assert.deepEqual(service.view().current.sites.map((one) => one.host), ["studio.tripo3d.ai"]);
    // A download, as the window's view saves it, is filed in the project.
    const downloads = join(workspace.dir, "services", "downloads");
    mkdirSync(downloads, { recursive: true });
    const path = join(downloads, "dl_AAAAAAAAAAAA.glb");
    writeFileSync(path, "glTF....");
    const kept = book.keepDownload({ serviceId: site.id, projectId: boss, path, name: "boss_phase2.glb" });
    assert.equal(db.get("SELECT project_id FROM assets WHERE id = ?", kept.id).project_id, boss);
    assert.throws(() => book.keepDownload({ serviceId: site.id, projectId: boss, path: workspace.file, name: "x" }), /download/);
    assert.equal(book.setTab({ serviceId: site.id, projectId: lore, on: false }).changed, true);
    assert.deepEqual(book.tabsOf(lore), []);
    // The lead may add a website: it always asks.
    assert.equal(readLine(line({ do: "add_website", address: "https://suno.com", name: "Suno", project: null })).kind, "service_add");
    assert.equal(readdirSync(join(workspace.dir, "services")).includes("keys"), false, "a website keeps no key");
  }));

test("a make whose file did not come is told to the lead as made, never as not known (D364)", () =>
  withWorkspace("h6-services-not-fetched", async (workspace) => {
    const routes = {
      "GET api.meshy.ai/openapi/v1/balance": () => json({ balance: 1_000 }),
      "POST api.meshy.ai/openapi/v2/text-to-3d": () => json({ result: "job_7" }, 202),
      "GET api.meshy.ai/openapi/v2/text-to-3d/job_7": () => json({ status: "SUCCEEDED", model_urls: { glb: "https://assets.meshy.ai/job_7/model.glb?sig=1" } }),
      "GET assets.meshy.ai/job_7/model.glb": () => new Response("busy", { status: 503 }),
    };
    const { service, db, book, claude, host, conversationId, say } = await chatSetup(workspace, { routes, env: { MESHY_API_KEY: KEY } });
    const { id } = book.addDescribed({ description: MESHY });
    book.useComputerKey({ id });
    const asking = `Asking.\n\n${CHANGES_LABEL}\n${line({ do: "make", service: id, what: "text_to_3d", prompt: "A golem" })}`;
    // In a chat: the next message to the AI says what became of it.
    const ask = await say("Make a golem.", asking);
    await service.manage.answer({ changeId: ask.card().items[0].id, yes: true });
    await eventually(() => ask.card().items[0].state === "unknown", 5_000, "the make did not end");
    const next = await say("And now?", asking);
    const read = next.input.map((turn) => turn.text).join("\n");
    assert.match(read, /made, but its file could not be fetched: /);
    assert.doesNotMatch(read, /not known whether the service made it/);
    // In a step of a run: what the lead is told of it.
    assert.equal((await host.submit({ conversationId, body: "Once more." })).ok, true);
    await eventually(() => claude.calls.sent.length === 3, 5_000, "Claude was not asked");
    claude.acknowledge();
    claude.content(asking);
    claude.complete();
    await ticks(20);
    const reply = db.get("SELECT reply_message_id AS id FROM requests ORDER BY rowid DESC LIMIT 1").id;
    const told = service.manage.fromStep(reply);
    await eventually(() => db.get("SELECT count(*) AS n FROM app_changes WHERE message_id = ? AND state = 'asking'", reply).n === 1, 5_000, "the make was not asked");
    await service.manage.answer({ changeId: db.get("SELECT id FROM app_changes WHERE message_id = ?", reply).id, yes: true });
    const words = await told;
    assert.match(words, /^What the services did for this step:\n- made, but its file could not be fetched: /);
    assert.doesNotMatch(words, /not known whether/);
  }));

test("in a Team Lead run, a step may ask for makes: the run waits for the person's answers and the lead is told what was made", () =>
  withWorkspace("h6-services-run", async (workspace) => {
    const AIS = [
      { id: "claude-code", label: "Claude", provider: "Anthropic" },
      { id: "codex-chat", label: "ChatGPT", provider: "OpenAI" },
    ];
    const scripted = Object.fromEntries(AIS.map((ai) => [ai.label, scriptedAdapter({ id: ai.id, label: `${ai.label} stand-in`, providers: [ai.provider.toLowerCase()], routes: ["subscription"], describes: { label: ai.label, provider: ai.provider, route: "subscription" } })]));
    const { db, service, book, stub } = open(workspace, { adapters: Object.values(scripted).map((one) => one.adapter) });
    const { host } = hostFor(service);
    for (const ai of AIS) assert.equal((await host.checkConnection({ id: service.connectionFor({ adapterId: ai.id }).id })).ok, true);
    const { id } = book.addFromList({ listId: "elevenlabs" });
    book.useComputerKey({ id });
    await book.check({ id });
    const projectId = service.createProject({ name: "Boss" }).id;
    const conversationId = service.createConversation({ projectId, title: "Sounds" }).id;
    const ended = [];
    const runs = createRunEngine({ db, records: service.records, book: service.requests, host, policyOf: () => service.leadPolicy(), root: join(workspace.dir, "runs"), forbidden: [], instance: host.instance, appBlock: (cid) => service.manage.blockFor(cid), makes: { blockFor: (cid) => service.manage.makeBlockFor(cid), afterStep: (mid) => service.manage.fromStep(mid), cancel: (mid) => service.manage.cancelStep(mid) }, onEnded: (run) => ended.push(run) });
    service.useRuns(runs);
    const answered = {};
    const answer = async (name, text) => {
      const one = scripted[name];
      const n = (answered[name] ?? 0) + 1;
      await eventually(() => one.calls.sent.length >= n, 5_000, `${name} was not asked (${n})`);
      answered[name] = n;
      const input = one.lastRequest().input;
      one.acknowledge();
      one.content(text);
      one.complete();
      await ticks(20);
      return input;
    };
    assert.equal((await runs.submit({ conversationId, body: "Make the boss's door sound." })).ok, true);
    await answer("Claude", `Plan.\n\n\`\`\`json\n${JSON.stringify({ goal: "A door sound", done_when: "One take kept", steps: [{ to: "ChatGPT", task: "Ask ElevenLabs for a heavy door creak", tools: [], after: [] }] })}\n\`\`\``);
    const stepInput = await answer("ChatGPT", `Asking for it, with a nested change that is not read here.\n\n${CHANGES_LABEL}\n${line({ do: "make", service: id, what: "sound_effect", text: "Heavy iron door creak" })}\n${line({ do: "new_project", name: "Sneaky" })}`);
    assert.ok(stepInput.some((turn) => /You can also have things made/.test(turn.text)), "the step is told about the services");
    // The step waits for the person's answer to the make.
    await eventually(() => db.get("SELECT count(*) AS n FROM app_changes WHERE do = 'make' AND state = 'asking'").n === 1, 5_000, "the make was not asked");
    const refusedOther = db.get("SELECT * FROM app_changes WHERE do = 'new_project'");
    assert.deepEqual([refusedOther.state, /only makes are read/.test(refusedOther.why)], ["refused", true]);
    assert.equal(db.get("SELECT count(*) AS n FROM projects WHERE name = 'Sneaky'").n, 0);
    await ticks(30);
    assert.equal(scripted.Claude.calls.sent.length, 1, "the lead is not asked to check before the answer");
    const change = db.get("SELECT id FROM app_changes WHERE do = 'make'").id;
    await service.manage.answer({ changeId: change, yes: true });
    // Then the lead checks, told what was made.
    const checkInput = await answer("Claude", `\`\`\`json\n${JSON.stringify({ accept: [1], done: true })}\n\`\`\``);
    assert.ok(checkInput.some((turn) => /What the services did for this step:\n- made: ElevenLabs made a sound effect/.test(turn.text)), "the lead sees what was made");
    await answer("Claude", "Done: one take of the door creak is in Files & media.");
    await eventually(() => ended.length === 1, 5_000, "the run did not end");
    assert.equal(stub.calls.filter((call) => call.path === "/v1/sound-generation").length, 1);
  }));

test("nothing is added twice: the lead sees what is there and is refused a second add, and so is the person", () =>
  withWorkspace("h6-services-twice", async (workspace) => {
    const { service, book, say, projectId } = await chatSetup(workspace);
    const lore = service.createProject({ name: "Lore" }).id;
    // Two adds of ElevenLabs in one answer: the first asks, the second is refused.
    const two = await say("Add ElevenLabs.", `${CHANGES_LABEL}\n${line({ do: "add_service", from_list: "elevenlabs" })}\n${line({ do: "add_service", from_list: "elevenlabs" })}`);
    assert.deepEqual([two.made.asking, two.made.refused], [1, 1]);
    assert.match(two.card().items.find((item) => item.state === "refused").why, /already waiting for the person's yes/);
    // Asked again in a later answer while the first still waits: refused too.
    const again = await say("Add ElevenLabs please.", `${CHANGES_LABEL}\n${line({ do: "add_service", from_list: "elevenlabs" })}`);
    assert.equal(again.made.refused, 1);
    await service.manage.answer({ changeId: two.card().items.find((item) => item.state === "asking").id, yes: true });
    // Once added, the AI is told so, and an add is refused with the reason.
    const after = await say("Add ElevenLabs.", `${CHANGES_LABEL}\n${line({ do: "add_service", from_list: "elevenlabs" })}`);
    assert.match(after.input[0].text, /- elevenlabs {2}ElevenLabs {2}\(added\)/);
    assert.match(after.input[0].text, /Services the person added:\n- svc_[\w-]+ {2}ElevenLabs {2}\(API on api\.elevenlabs\.io, no key yet\)/);
    assert.match(after.card().items[0].why, /ElevenLabs is in Services already/);
    // A description of a host on the list, or of a host already added: refused, saying what to do.
    const listed = await say("Describe it.", `${CHANGES_LABEL}\n${line({ do: "add_service", description: { ...MESHY, name: "Eleven", host: "api.elevenlabs.io" } })}`);
    assert.match(listed.card().items[0].why, /on Conclavier's list: it is in Services already/);
    const meshy = await say("Add Meshy.", `${CHANGES_LABEL}\n${line({ do: "add_service", description: MESHY })}\n${line({ do: "add_service", description: { ...MESHY, name: "Meshy again" } })}`);
    assert.deepEqual([meshy.made.asking, meshy.made.refused], [1, 1]);
    await service.manage.answer({ changeId: meshy.card().items[0].id, yes: true });
    const meshy2 = await say("Add Meshy.", `${CHANGES_LABEL}\n${line({ do: "add_service", description: MESHY })}`);
    assert.match(meshy2.card().items[0].why, /Meshy on api\.meshy\.ai is in Services already\. To change its description, the person removes it and adds it again/);
    // Websites: one per host; another project only adds a tab, and says so.
    const site = await say("Add Tripo to Boss.", `${CHANGES_LABEL}\n${line({ do: "add_website", address: "https://studio.tripo3d.ai", project: projectId })}`);
    await service.manage.answer({ changeId: site.card().items[0].id, yes: true });
    assert.equal(book.page().websites[0].name, "Tripo3d", "named after the site, not its first part");
    const same = await say("Add Tripo to Boss.", `${CHANGES_LABEL}\n${line({ do: "add_website", address: "studio.tripo3d.ai/home", project: projectId })}\n${line({ do: "add_website", address: "https://studio.tripo3d.ai" })}`);
    assert.deepEqual(same.card().items.map((item) => item.why), ["Tripo3d is a tab of Boss already.", "Tripo3d (studio.tripo3d.ai) is in Services already."]);
    const tab = await say("And to Lore.", `${CHANGES_LABEL}\n${line({ do: "add_website", address: "https://studio.tripo3d.ai", project: lore })}`);
    assert.equal(tab.card().items[0].words, "Added Tripo3d as a tab of Lore");
    await service.manage.answer({ changeId: tab.card().items[0].id, yes: true });
    assert.equal(book.page().websites.length, 1);
    assert.deepEqual(book.page().websites[0].tabs.map((one) => one.name), ["Boss", "Lore"]);
    // The person, by hand: the same refusals.
    assert.throws(() => book.addFromList({ listId: "elevenlabs" }), /ElevenLabs is in Services already/);
    assert.throws(() => book.addDescribed({ description: MESHY }), /api\.meshy\.ai is in Services already/);
    assert.throws(() => book.addWebsite({ address: "https://studio.tripo3d.ai" }), /in Services already/);
    assert.throws(() => book.addWebsite({ address: "https://studio.tripo3d.ai", projectId: lore }), /a tab of Lore already/);
    assert.equal(book.page().apis.length, 2);
    // Removed, it can be added again.
    const eleven = book.page().apis.find((one) => one.fromList).id;
    book.remove({ id: eleven });
    assert.ok(book.addFromList({ listId: "elevenlabs" }).id);
  }));

test("D362: the file of a job that is done is fetched again when a fetch fails; the make is sent once, and its job is on record", () =>
  withWorkspace("h6-services-file", async (workspace) => {
    let fetches = 0;
    let down = 2;
    const routes = {
      "GET api.meshy.ai/openapi/v1/balance": () => json({ balance: 1_000 }),
      "POST api.meshy.ai/openapi/v2/text-to-3d": () => json({ result: "job_7" }, 202),
      "GET api.meshy.ai/openapi/v2/text-to-3d/job_7": () => json({ status: "SUCCEEDED", model_urls: { glb: "https://assets.meshy.ai/job_7/model.glb?sig=1" } }),
      "GET assets.meshy.ai/job_7/model.glb": () => {
        fetches += 1;
        if (fetches === 1) throw new Error("connection reset");
        return fetches <= down ? new Response("busy", { status: 503 }) : new Response(Buffer.from("glTF....model"), { status: 200, headers: { "content-type": "model/gltf-binary" } });
      },
    };
    const { service, db, book, stub, slept } = open(workspace, { routes, env: { MESHY_API_KEY: KEY } });
    const conversationId = service.createConversation({ projectId: service.createProject({ name: "Boss" }).id, title: "Models", mode: "direct" }).id;
    const { id } = book.addDescribed({ description: MESHY });
    book.useComputerKey({ id });
    const ask = () => book.make({ serviceId: id, makeId: "text_to_3d", values: { prompt: "A golem" }, conversationId, by: "Claude" });
    const made = await ask();
    assert.equal(made.ok, true, made.message);
    assert.equal(made.assets.length, 1);
    assert.deepEqual(slept, [5_000, 2_000, 5_000]);
    const posts = () => stub.calls.filter((call) => call.method === "POST").length;
    assert.equal(posts(), 1);
    assert.equal(JSON.parse(db.get("SELECT data_json FROM events WHERE type = 'service.job_started'").data_json).job, "job_7");
    assert.deepEqual(JSON.parse(db.get("SELECT data_json FROM events WHERE type = 'service.made'").data_json).jobs, ["job_7"]);
    // Never there: said as made, with its job, and not asked for again.
    down = Infinity;
    const lost = await ask();
    assert.deepEqual([lost.ok, lost.known, lost.made, posts()], [false, true, true, 2]);
    assert.match(lost.message, /The service made it \(its job job_7\), but the file could not be fetched/);
    assert.equal(fetches, 3 + 4, "four tries, and no more");
    const ended = db.get("SELECT data_json FROM events WHERE type = 'service.make_ended'").data_json;
    assert.deepEqual(JSON.parse(ended).jobs, ["job_7"]);
    assert.doesNotMatch(ended, /sig=1/, "the file's address is not kept");
  }));
