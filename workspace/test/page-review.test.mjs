// What the independent review of the redesign found (D372), kept from coming
// back: who a message from Home goes to, how long a question was in sight,
// and what a field or a button acts on after the page was drawn again. The
// same stand-in for the browser as page.test.mjs, with the real service.

import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import test from "node:test";
import { ACTIONS, createHolds, perform } from "../src/shell/actions.mjs";
import { FakeEvent, key, openPage, press, settled, type } from "./support/dom.mjs";
import { withWorkspace } from "./support/helpers.mjs";
import { hostFor, scriptedAdapter, ticks } from "./support/scripted-adapter.mjs";

const fast = { flushMs: 0, checkpointMs: 0 };
const AIS = [
  { id: "ai-claude", label: "Claude", provider: "Anthropic" },
  { id: "ai-chatgpt", label: "ChatGPT", provider: "OpenAI" },
];
const wait = (ms) => new Promise((done) => setTimeout(done, ms));
let opened = 0;

// The page on a chat with Claude. `over` answers an action in place of the
// service; `patch` changes each picture of the workspace on its way.
async function pageOn(workspace, { over = {}, before = null, patch = null } = {}) {
  const scripted = Object.fromEntries(AIS.map((ai) => [ai.label, scriptedAdapter({ id: ai.id, label: `${ai.label} stand-in`, providers: [ai.provider.toLowerCase()], routes: ["subscription"], describes: { label: ai.label, provider: ai.provider, route: "subscription" } })]));
  const { service } = workspace.open({ adapters: Object.values(scripted).map((one) => one.adapter), requestLimits: fast });
  const { host } = hostFor(service);
  const conversationId = service.createConversation({ projectId: null, title: "First", mode: "direct" }).id;
  for (const ai of AIS) assert.equal((await host.checkConnection({ id: service.connectionFor({ adapterId: ai.id }).id })).ok, true);
  assert.equal(service.chatWith({ conversationId, connectionId: service.connectionFor({ adapterId: "ai-claude" }).id }).ok, true);
  await before?.({ service, conversationId });
  const holds = createHolds();
  const shell = { pickFiles: async () => [], reveal: () => {}, hold: (value) => holds.hold(value), take: (token) => holds.take(token), host };
  const real = Object.fromEntries(Object.keys(ACTIONS).map((name) => [name, async (input) => {
    const reply = await perform(name, service, input, shell);
    if (reply.view) patch?.(reply.view);
    return reply;
  }]));
  const page = openPage({ ...real, ...Object.fromEntries(Object.entries(over).map(([name, run]) => [name, (input) => run(input, real[name])])) });
  globalThis.workspaceStream = { subscribe: (listener) => host.subscribe((event) => listener(structuredClone(event))) };
  await import(`../renderer/app.js?review${(opened += 1)}`);
  await settled();
  assert.equal(page.document.body.dataset.ready, "true");
  const redraw = async () => {
    globalThis.dispatchEvent(new FakeEvent("focus"));
    await settled(10);
  };
  const button = (text, root = page.document) => root.querySelectorAll("button").find((one) => one.textContent.trim() === text && !one.closest("[hidden]"));
  return { ...page, scripted, service, conversationId, box: page.$("#messageInput"), redraw, button, called: (name) => page.calls.filter((call) => call.name === name), toast: () => (page.$("#toast").hidden ? "" : page.$("#toast").textContent) };
}

// The app serves the page's files from a list of their names: one that is not on it leaves the window empty.
test("every file of the page is one the app serves", () => {
  const list = readFileSync(new URL("../src/shell/window.mjs", import.meta.url), "utf8").match(/const PAGE_FILES = \{([\s\S]*?)\n\};/)[1];
  const served = new Set([...list.matchAll(/^\s*"([^"]+)":/gm)].map((one) => one[1]));
  const there = readdirSync(new URL("../renderer/", import.meta.url), { withFileTypes: true }).filter((one) => one.isFile() && /\.(js|css|html)$/.test(one.name)).map((one) => one.name);
  assert.deepEqual(there.filter((name) => !served.has(name)), []);
});

async function writeOnHome(t, words, to) {
  press(t.$("#homeNav"));
  await settled();
  press(t.$("#homeTo"));
  press(t.$$(".menu button").find((one) => one.textContent.includes(to)));
  await settled();
  type(t.$("#homeInput"), words);
  press(t.$("#homeSend"));
}

test("a message from Home goes only to the AI named under it: where that one fails its check, nothing is sent to anyone", () =>
  withWorkspace("review-home-fails", async (workspace) => {
    const t = await pageOn(workspace, { over: { chatWith: async () => ({ ok: false, message: "ChatGPT is not signed in." }) } });
    await writeOnHome(t, "Only for ChatGPT", "ChatGPT");
    await settled(30);
    await ticks(10);
    for (const name of ["sendMessage", "queueMessage", "addMessage"]) assert.equal(t.called(name).length, 0, name);
    assert.equal(t.scripted.Claude.calls.sent.length, 0);
    assert.equal(t.box.value, "Only for ChatGPT", "the words wait in the new chat");
    assert.equal(t.$("#homeInput").value, "");
    assert.equal(t.toast(), "ChatGPT is not signed in.");
  }));

test("a chat being made from Home never writes into, or sends, the chat the person went to meanwhile", () =>
  withWorkspace("review-home-leaves", async (workspace) => {
    let come;
    const gate = new Promise((done) => (come = done));
    const t = await pageOn(workspace, {
      before: ({ service, conversationId }) => service.saveDraft({ conversationId, body: "My other draft" }),
      over: { chatWith: async (input, real) => (await gate, real(input)) },
    });
    await writeOnHome(t, "For the new chat", "ChatGPT");
    await settled(10);
    const made = t.service.view().settings.selectedConversationId;
    assert.notEqual(made, t.conversationId);
    press(t.$(`[data-conversation="${t.conversationId}"]`));
    await settled(10);
    assert.equal(t.box.value, "My other draft");
    come();
    await settled(30);
    assert.equal(t.box.value, "My other draft");
    assert.equal(t.called("sendMessage").length, 0);
    press(t.$(`[data-conversation="${made}"]`));
    await settled(10);
    assert.equal(t.box.value, "For the new chat");
  }));

test("a card's second is counted only while it is in sight", () =>
  withWorkspace("review-in-sight", async (workspace) => {
    const t = await pageOn(workspace);
    const { chatAskCard } = await import("../renderer/chatasks.js");
    const app = { act: async () => ({ ok: true }), toast() {} };
    const ask = { id: "ask_hidden", state: "open", kind: "path", who: "Claude", subject: { action: "read", paths: ["C:\\other\\notes.txt"] } };
    const place = t.document.createElement("div");
    t.document.body.append(place);
    place.hidden = true;
    const card = chatAskCard(app, ask);
    place.append(card);
    const yes = card.querySelectorAll("button")[0];
    await wait(1_300);
    assert.equal(yes.disabled, true, "nobody could see it");
    place.hidden = false;
    await wait(500);
    assert.equal(yes.disabled, true, "seen for half a second");
    await wait(900);
    assert.equal(yes.disabled, false);
    // Gone from sight when it was drawn again: it has to be seen anew.
    place.hidden = true;
    chatAskCard(app, ask);
    assert.equal(yes.disabled, true);
  }));

test("a point on Home is decided only on what was there to read: other answers to the same words are another question", () =>
  withWorkspace("review-home-decides", async (workspace) => {
    let options = ["Dice", "Cards"];
    const t = await pageOn(workspace, {
      patch: (view) => {
        view.home.waits = [{ conversationId: view.settings.selectedConversationId, title: "First", project: null, at: "2026-12-22T10:00:00.000Z", kind: "decide", words: "Which one?", messageId: "msg_1", question: "Which one?", options: options.map((text) => ({ text, by: [] })) }];
        view.home.count = 1;
      },
      over: { decide: async () => ({ ok: true, result: {} }) },
    });
    press(t.$("#homeNav"));
    await settled();
    press(t.button("Dice"));
    assert.equal(t.called("decide").length, 0);
    await wait(1_150);
    options = ["Dice", "Coins"];
    await t.redraw();
    press(t.button("Dice"));
    assert.equal(t.called("decide").length, 0, "the answers changed a moment ago");
    await wait(1_150);
    press(t.button("Dice"));
    assert.equal(t.called("decide").length, 1);
  }));

test("a project's fields keep each other's changes, Escape drops a protected path, and what was done in it is on its page", () =>
  withWorkspace("review-project", async (workspace) => {
    const said = { linked: true, path: "C:\\p", branch: "main", ready: "npm ci", readyDir: "", check: "npm test", checkDir: "", rules: { freedom: "free", internet: true, bring: "me", protected: ["a.md", "b.md"], app: {} }, found: null };
    const named = (change) => Object.fromEntries(Object.entries(change).filter(([name, value]) => name !== "projectId" && value !== undefined));
    const t = await pageOn(workspace, {
      before: ({ service }) => service.createProject({ name: "Trail map" }),
      over: {
        describeFolder: async () => ({ ok: true, result: structuredClone(said) }),
        setFolderLines: async (input) => (Object.assign(said, named(input)), { ok: true, result: {} }),
        setProjectRules: async (input) => (Object.assign(said.rules, named(input)), { ok: true, result: {} }),
      },
    });
    await settled(20);
    const change = async (node, value) => {
      node.value = value;
      node.dispatchEvent(new FakeEvent("change", { bubbles: true }));
      await settled(10);
    };
    assert.ok(t.$("#line-ready"), "the project's page is open");
    await change(t.$("#line-ready"), "npm install");
    await change(t.$("#line-check"), "npm run check");
    assert.deepEqual([said.ready, said.check], ["npm install", "npm run check"]);
    const path = () => t.$$("#projectPage input").find((one) => one.getAttribute("aria-label") === "A file or folder to protect");
    press(t.button("Add\u{2026}"));
    await settled();
    type(path(), "half-typed");
    key(path(), "Escape");
    await settled();
    assert.equal(path(), undefined);
    press(t.button("Add\u{2026}"));
    await settled();
    assert.equal(path().value, "");
    press(t.$$("#projectPage .chip button")[0]);
    await settled(10);
    await change(path(), "c.md");
    assert.deepEqual(said.rules.protected, ["b.md", "c.md"]);
    assert.match(t.$("#projectActivity").textContent, /Trail map/);
  }));

test("the buttons around the brief are those of what is shown: while it is edited, they take the words in the editor", () =>
  withWorkspace("review-brief", async (workspace) => {
    const plan = { state: "draft", by: "Claude", projectName: "Trail map", folder: true, kept: null, draft: { messageId: "msg_1", by: "Claude", text: "# Goal\n\nOld words" }, versions: [], build: null, builders: { lead: "Claude", who: "team", members: [], models: [] } };
    const t = await pageOn(workspace, {
      patch: (view) => {
        if (view.current?.conversation) view.current.plan = structuredClone(plan);
        view.settings.tab = "brief";
      },
      over: { startTeam: async () => ({ ok: true, result: {} }) },
    });
    press(t.$("#editBrief"));
    await settled();
    assert.ok(t.button("Cancel"), "the way back is there at once");
    type(t.$(".brief-edit"), "# Goal\n\nNew words");
    press(t.$("#startTeam"));
    await settled(10);
    assert.equal(t.called("startTeam")[0].input.text, "# Goal\n\nNew words");
  }));

test("Bring in and Approve wait until their card was in sight for a second, and wait anew when it was gone", () =>
  withWorkspace("review-second", async (workspace) => {
    const t = await pageOn(workspace);
    const { changesNodes } = await import("../renderer/projects.js");
    const { upgradeNodes } = await import("../renderer/upgrade.js");
    const sent = [];
    const app = { state: { view: { projects: [], current: null, upgrade: null } }, act: async (name) => (sent.push(name), { ok: false, code: "other", message: "Not now." }), toast() {}, render() {} };
    const run = { id: "run_second", open: false, checks: [], copy: { state: "ready", latest: true, branch: "main", files: [{ path: "a.js", added: 1, removed: 0 }], proposed: "Add a", waits: null, upgrade: null } };
    const place = t.document.createElement("div");
    t.document.body.append(place);
    const shown = (nodes) => (place.replaceChildren(...nodes), place.querySelectorAll("button").find((one) => /^(Bring into main|Approve)$/.test(one.textContent)));
    const bring = shown(changesNodes(app, run));
    const approve = t.document.createElement("div");
    t.document.body.append(approve);
    approve.append(...upgradeNodes(app, { ...run, copy: { ...run.copy, upgrade: { tried: true, triedAt: null, safety: [] } } }, { openDiff() {} }));
    const yes = approve.querySelectorAll("button").find((one) => one.textContent === "Approve");
    assert.deepEqual([bring.disabled, yes.disabled], [true, true]);
    await wait(1_300);
    assert.deepEqual([bring.disabled, yes.disabled], [false, false]);
    assert.equal(shown(changesNodes(app, run)), bring, "drawn again in sight, it is the same button");
    press(bring);
    press(yes);
    await settled(10);
    assert.deepEqual(sent, ["bringIn", "approveUpgrade"]);
    assert.equal(bring.disabled, false, "refused, it can be pressed again");
    place.replaceChildren();
    const again = shown(changesNodes(app, run));
    assert.equal(again.disabled, true, "back on screen, its second starts again");
    press(again);
    await settled(10);
    assert.equal(sent.length, 2);
  }));
