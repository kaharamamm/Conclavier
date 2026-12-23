// The page itself, run in plain Node on a stand-in for the browser
// (support/dom.mjs) with the real service behind it and the scripted AIs of
// the tests: what a person typed, chose or selected stays through a redraw,
// a refusal and another chat (D362). How it looks, the smoke check shows.

import assert from "node:assert/strict";
import test from "node:test";
import { ACTIONS, createHolds, perform } from "../src/shell/actions.mjs";
import { FakeEvent, key, openPage, press, settled, type } from "./support/dom.mjs";
import { withWorkspace } from "./support/helpers.mjs";
import { hostFor, scriptedAdapter, ticks } from "./support/scripted-adapter.mjs";

const fast = { flushMs: 0, checkpointMs: 0 };
const AIS = [
  { id: "ai-claude", label: "Claude", provider: "Anthropic" },
  { id: "ai-chatgpt", label: "ChatGPT", provider: "OpenAI" },
  { id: "ai-gemini", label: "Gemini", provider: "Google" },
];
let opened = 0;

// A workspace with the three AIs, and the page on it. `over` answers an
// action in place of the service, given the service's own answer to call;
// `patch` changes each picture of the workspace on its way to the page.
async function pageOn(workspace, { mode = "direct", over = {}, before = null, patch = null } = {}) {
  const scripted = Object.fromEntries(AIS.map((ai) => [ai.label, scriptedAdapter({ id: ai.id, label: `${ai.label} stand-in`, providers: [ai.provider.toLowerCase()], routes: ["subscription"], describes: { label: ai.label, provider: ai.provider, route: "subscription" } })]));
  const { db, service } = workspace.open({ adapters: Object.values(scripted).map((one) => one.adapter), requestLimits: fast });
  const { host } = hostFor(service);
  const conversationId = service.createConversation({ projectId: null, title: "First", mode }).id;
  for (const ai of AIS.slice(0, mode === "direct" ? 1 : 3)) {
    const { id } = service.connectionFor({ adapterId: ai.id });
    assert.equal((await host.checkConnection({ id })).ok, true);
    const seated = mode === "direct" ? service.chatWith({ conversationId, connectionId: id }) : service.joinTeam({ conversationId, connectionId: id });
    assert.equal(seated.ok, true, seated.message);
  }
  await before?.({ db, service, host, conversationId });
  const holds = createHolds();
  const shell = { pickFiles: async () => [], reveal: () => {}, hold: (value) => holds.hold(value), take: (token) => holds.take(token), host };
  const real = Object.fromEntries(Object.keys(ACTIONS).map((name) => [name, async (input) => {
    const reply = await perform(name, service, input, shell);
    if (reply.view) patch?.(reply.view);
    return reply;
  }]));
  const page = openPage({ ...real, ...Object.fromEntries(Object.entries(over).map(([name, run]) => [name, (input) => run(input, real[name])])) });
  globalThis.workspaceStream = { subscribe: (listener) => host.subscribe((event) => listener(structuredClone(event))) };
  await import(`../renderer/app.js?${(opened += 1)}`);
  await settled();
  assert.equal(page.document.body.dataset.ready, "true");
  const box = page.$("#messageInput");
  // The page is told that something changed, as an AI's work tells it: everything is drawn anew.
  const redraw = async () => {
    globalThis.dispatchEvent(new FakeEvent("focus"));
    await settled(10);
  };
  const button = (text, root = page.document) => root.querySelectorAll("button").find((one) => one.textContent.trim() === text && !one.closest("[hidden]"));
  return { ...page, scripted, db, service, host, conversationId, real, box, redraw, button, toast: () => (page.$("#toast").hidden ? "" : page.$("#toast").textContent) };
}
// An answer that comes when the test says so.
function later() {
  let come;
  const wait = new Promise((done) => (come = done));
  return { wait, come };
}

test("the page opens on the workspace, and a message sent from it reaches the AI", () =>
  withWorkspace("page-open", async (workspace) => {
    const t = await pageOn(workspace);
    type(t.box, "Hello");
    press(t.$("#send"));
    await settled(20);
    await ticks(10);
    assert.equal(t.scripted.Claude.lastRequest().input.at(-1).text, "Hello");
    assert.equal(t.box.value, "");
  }));

// ---- Services ------------------------------------------------------------------------------
const PROGRAM = { id: "prg_1", kind: "program", name: "Blender", transport: "stdio", runs: "uvx blender-mcp", tools: [], key: null };
const SITE = { id: "svc_site", kind: "website", name: "Tripo", host: "studio.example.com", address: "https://studio.example.com", tabs: [], makes: [] };
const API = (kept) => ({ id: "svc_api", kind: "api", name: "Eleven", host: "api.example.com", key: { kept, source: "pasted" }, credits: null, makes: [{ kind: "audio", words: "a sound", cost: 1 }] });
const services = (page) => ({ servicesPage: async () => ({ ok: true, result: { apis: [], websites: [], programs: [], list: [], ...page } }) });

test("removing a program, a key or a service from Services does it once the question is answered with yes", async () => {
  for (const [page, words, action] of [
    [{ programs: [PROGRAM] }, "Remove the program\u{2026}", "removeProgram"],
    [{ apis: [API(true)] }, "Remove the key\u{2026}", "removeServiceKey"],
    [{ websites: [SITE] }, "Remove\u{2026}", "removeService"],
  ])
    await withWorkspace("page-remove", async (workspace) => {
      const t = await pageOn(workspace, { over: { ...services(page), [action]: async () => ({ ok: true, result: {} }) } });
      press(t.$("#servicesNav"));
      await settled();
      press(t.button(words));
      await settled();
      assert.equal(t.$("#confirmDialog").open, true);
      press(t.$("#confirmYes"));
      await settled();
      assert.equal(t.calls.filter((call) => call.name === action).length, 1, words);
    });
});

test("a key being pasted and the project chosen for a tab stay when the page is drawn anew; the key is only in its own field, and is gone when Services is left", () =>
  withWorkspace("page-key", async (workspace) => {
    const t = await pageOn(workspace, {
      before: ({ service }) => ["One", "Two"].map((name) => service.createProject({ name })),
      over: services({ apis: [API(false)], websites: [SITE] }),
    });
    const { service } = t;
    service.openConversation({ id: t.conversationId });
    await t.redraw();
    press(t.$("#servicesNav"));
    await settled();
    const field = t.$("#serviceSide input[type=password]");
    field.focus();
    type(field, "not-a-real-key");
    await t.redraw();
    assert.ok(t.$("#serviceSide input[type=password]") === field, "the same field, not a copy of what was in it");
    assert.equal(field.value, "not-a-real-key");
    assert.ok(t.document.activeElement === field);
    assert.ok(!t.calls.some((call) => JSON.stringify(call.input ?? {}).includes("not-a-real-key")));
    // Another service: the field is emptied, and does not come back.
    press(t.$$(".svc-row").find((row) => row.textContent.includes("Tripo")));
    await settled();
    assert.equal(field.value, "");
    const select = t.$("#serviceSide select");
    const second = select.options[1].value;
    select.value = second;
    select.dispatchEvent(new FakeEvent("change", { bubbles: true }));
    await t.redraw();
    assert.equal(t.$("#serviceSide select").value, second);
    // Leaving the page empties a field, too.
    press(t.$$(".svc-row").find((row) => row.textContent.includes("Eleven")));
    await settled();
    const again = t.$("#serviceSide input[type=password]");
    assert.equal(again.value, "");
    type(again, "not-a-real-key");
    press(t.$("#newChat"));
    await settled(10);
    assert.equal(again.value, "");
  }));

// ---- Skills --------------------------------------------------------------------------------
const SKILL = { id: "skl_1", name: "release-notes", description: "Writing release notes", body: "Short.", source: "yours", on: true, uses: 0, projects: null, projectNames: [], version: 1, versions: [{ version: 1, madeBy: "person", at: "2026-12-01T10:00:00Z" }], files: [], usedIn: [] };
test("what is typed in an open skill stays when the page is drawn anew, and is what Save sends", () =>
  withWorkspace("page-skill", async (workspace) => {
    const saves = [];
    const t = await pageOn(workspace, {
      over: {
        skillsPage: async () => ({ ok: true, result: { skills: [SKILL], waiting: [] } }),
        skillDetail: async () => ({ ok: true, result: structuredClone(SKILL) }),
        saveSkill: async (input) => (saves.push(input), saves.length === 1 ? { ok: false, message: "Not now." } : { ok: true, result: { changed: true } }),
      },
    });
    press(t.$("#skillsNav"));
    await settled();
    press(t.$(".skill-row"));
    await settled();
    press(t.button("Change"));
    const text = t.$("textarea.text-edit");
    text.focus();
    type(text, "Short, and in plain words.");
    await t.redraw();
    assert.equal(t.$("textarea.text-edit").value, "Short, and in plain words.");
    assert.ok(t.document.activeElement === t.$("textarea.text-edit"));
    press(t.button("Save as a new version"));
    await settled();
    assert.equal(t.$("textarea.text-edit").value, "Short, and in plain words.", "a refused save keeps the words");
    press(t.button("Save as a new version"));
    await settled(10);
    assert.deepEqual(saves[1], { id: SKILL.id, description: SKILL.description, body: "Short, and in plain words." });
    // Opened again, the editor starts from the record.
    press(t.button("Change"));
    assert.equal(t.$("textarea.text-edit").value, SKILL.body);
    press(t.button("Cancel"));
    assert.ok(!t.$("textarea.text-edit"));
  }));

test("a skill from the plus menu is found by typing, and what was typed to find it leaves the box", () =>
  withWorkspace("page-picker", async (workspace) => {
    const t = await pageOn(workspace, { patch: (view) => (view.skills = [{ ...SKILL, id: "skl_0", name: "code-review", description: "Reviews" }, SKILL]) });
    type(t.box, "Please write them");
    press(t.$("#attach"));
    press(t.button("Use a skill\u2026"));
    assert.equal(t.$$(".picker .pi").length, 2);
    type(t.box, "Please write themrel");
    assert.deepEqual(t.$$(".picker .pi b").map((one) => one.textContent), ["release-notes"]);
    key(t.box, "Enter");
    assert.equal(t.box.value, "Please write them");
    assert.match(t.$("#skillChips").textContent, /release-notes/);
    assert.equal(t.calls.some((call) => call.name === "sendMessage"), false);
    // A word that finds nothing and goes on is the message itself: the picker goes away.
    press(t.$("#attach"));
    press(t.button("Use a skill\u2026"));
    type(t.box, "Please write them all now");
    assert.ok(!t.$(".picker"));
    assert.equal(t.box.value, "Please write them all now");
  }));

// ---- the message box -----------------------------------------------------------------------
test("a message that was refused stays in the box, and is there again after another chat", () =>
  withWorkspace("page-refused", async (workspace) => {
    const t = await pageOn(workspace, { over: { sendMessage: async () => ({ ok: false, code: "not_ready", message: "Claude is not signed in." }) } });
    type(t.box, "Do not lose me");
    press(t.$("#send"));
    await settled(20);
    assert.equal(t.box.value, "Do not lose me");
    assert.equal(t.service.view().current.draft.body, "Do not lose me", "kept as the chat's draft");
    press(t.$("#newChat"));
    await settled(20);
    assert.equal(t.box.value, "");
    press(t.$(`[data-conversation="${t.conversationId}"]`));
    await settled(20);
    assert.equal(t.box.value, "Do not lose me");
  }));

test("words typed while a message is handed over stay, in the box and as the draft, and only one message goes", () =>
  withWorkspace("page-typed", async (workspace) => {
    const gate = later();
    const t = await pageOn(workspace, { over: { sendMessage: async (input, real) => (await gate.wait, real(input)) } });
    type(t.box, "First message");
    press(t.$("#send"));
    await settled();
    type(t.box, "First message and more");
    key(t.box, "Enter");
    await settled();
    gate.come();
    await settled(30);
    assert.equal(t.calls.filter((call) => call.name === "sendMessage" || call.name === "queueMessage").length, 1);
    assert.equal(t.box.value, "and more");
    assert.equal(t.service.view().current.draft.body, "and more");
  }));

test("a message still being handed over in one chat neither holds another chat back nor moves the person out of it", () =>
  withWorkspace("page-two", async (workspace) => {
    const gate = later();
    const t = await pageOn(workspace, { over: { sendMessage: async (input, real) => (input.conversationId === first && (await gate.wait), real(input)) } });
    const first = t.conversationId;
    type(t.box, "For the first");
    press(t.$("#send"));
    await settled();
    type(t.box, "For the first, then this");
    press(t.$("#newChat"));
    await settled(20);
    const second = t.service.view().current.conversation.id;
    assert.notEqual(second, first);
    assert.equal(t.$("#send").disabled, false, "this chat hands nothing over");
    type(t.box, "Words of the second");
    press(t.$('[data-tab="files"]'));
    await settled(20);
    gate.come();
    await settled(40);
    assert.equal(t.service.view().current.conversation.id, second);
    assert.equal(t.$('[data-tab="files"]').getAttribute("aria-selected"), "true");
    assert.equal(t.box.value, "Words of the second");
    assert.equal(t.scripted.Claude.lastRequest().input.at(-1).text, "For the first");
    press(t.$(`[data-conversation="${first}"]`));
    await settled(20);
    assert.equal(t.box.value, ", then this", "what was typed after it is still there");
  }));

test("a message to an AI that cannot answer now, or to a name close to one, is held and asked about", () =>
  withWorkspace("page-named", async (workspace) => {
    const t = await pageOn(workspace, {
      mode: "group",
      patch: (view) => {
        for (const member of view.current?.send?.members ?? []) if (member.name === "Gemini") Object.assign(member, { canRun: false, why: "Its plan limit is reached." });
      },
    });
    type(t.box, "@Gemini what do you think?");
    press(t.$("#send"));
    await settled(20);
    assert.equal(t.box.value, "@Gemini what do you think?");
    assert.match(t.toast(), /Gemini cannot answer now.*Its plan limit is reached/);
    type(t.box, "@Cluade what do you think?");
    press(t.$("#send"));
    await settled(20);
    assert.match(t.toast(), /Did you mean @Claude\?/);
    assert.equal(t.calls.some((call) => call.name === "sendMessage"), false);
    type(t.box, "@property is a decorator");
    press(t.$("#send"));
    await settled(20);
    assert.equal(t.box.value, "");
    assert.equal(t.scripted.ChatGPT.lastRequest().input.at(-1).text, "@property is a decorator");
  }));

test("what the lead is asked after the branch came in names the files marked inside and those there twice (D364)", async () => {
  openPage();
  const { updateWords } = await import("../renderer/projects.js");
  const twice = { path: "p.png", name: "p.from-main.png" };
  const start = "Your copy now has main\u{2019}s newest commits.";
  const beside = "p.png could not be marked inside: the branch\u{2019}s version is beside it as p.from-main.png. Keep one under the first name and delete the other.";
  const end = (what) => `Resolve ${what}, keeping what each side meant, and make sure the check passes.`;
  assert.equal(updateWords("main", ["a.txt"], []), `${start} a.txt changed on both sides and keeps both, marked. ${end("it")}`);
  assert.equal(updateWords("main", ["p.png", "p.from-main.png"], [twice]), `${start} ${beside} ${end("it")}`);
  assert.equal(updateWords("main", ["a.txt", "p.png", "p.from-main.png"], [twice]), `${start} a.txt changed on both sides and keeps both, marked. ${beside} ${end("them")}`);
});

test("words the app prepares go after what is waiting in the box, on a line of their own", async () => {
  openPage();
  const { putWords } = await import("../renderer/dom.js");
  const box = document.querySelector("#messageInput");
  let heard = 0;
  box.addEventListener("input", () => (heard += 1));
  putWords("Fix the check.");
  assert.equal(box.value, "Fix the check.");
  box.value = "My own words";
  putWords("Fix the check.");
  assert.equal(box.value, "My own words\nFix the check.");
  putWords("Fix the check.");
  assert.equal(box.value, "My own words\nFix the check.", "a second press adds nothing");
  assert.equal(heard, 3);
  assert.ok(document.activeElement === box);
});

test("a notice is raised over a dialog that is open, or that opens while it is shown", () =>
  withWorkspace("page-toast", async (workspace) => {
    const t = await pageOn(workspace, { over: { sendMessage: async () => ({ ok: false, message: "Refused." }) } });
    assert.equal(t.$("#toast").getAttribute("popover"), "manual");
    type(t.box, "Hello");
    press(t.$("#send"));
    await settled(20);
    assert.equal(t.toast(), "Refused.");
    assert.ok(t.document.top.at(-1) === t.$("#toast"));
    t.document.top = [];
    press(t.$("#findNav"));
    assert.ok(t.document.top.at(-1) === t.$("#toast"), "raised again, over the dialog");
  }));

// ---- reading while an AI works -------------------------------------------------------------
test("text selected in the chat stays selected while an answer comes and when the chat is drawn anew, and the answer is still shown", () =>
  withWorkspace("page-select", async (workspace) => {
    const t = await pageOn(workspace);
    const selection = {
      isCollapsed: true,
      rangeCount: 0,
      setBaseAndExtent(anchorNode, anchorOffset, focusNode, focusOffset) {
        Object.assign(this, { anchorNode, anchorOffset, focusNode, focusOffset, isCollapsed: false });
      },
      words() {
        return this.anchorNode === this.focusNode && this.anchorNode.isConnected ? this.anchorNode.data.slice(this.anchorOffset, this.focusOffset) : null;
      },
    };
    globalThis.getSelection = () => selection;
    const { Claude } = t.scripted;
    type(t.box, "Explain it");
    press(t.$("#send"));
    await settled(20);
    Claude.acknowledge();
    Claude.content("The first part.\n\n```\na long line\n```\n\nThe sec");
    await settled(20);
    const text = () => t.$$("#messages .md").at(-1);
    const first = text().childNodes[0].childNodes[0];
    selection.setBaseAndExtent(first, 4, first, 9);
    text().childNodes[1].scrollLeft = 40;
    Claude.content("ond **part**.");
    await settled(20);
    assert.equal(selection.words(), "first");
    assert.match(text().textContent, /The second part\.$/, "what arrives is shown");
    assert.equal(text().childNodes[1].scrollLeft, 40);
    await t.redraw();
    assert.equal(selection.words(), "first", "drawn anew while it arrives");
    // Held only while the pointer is down on the text: the whole is drawn when it is let go.
    text().dispatchEvent(new FakeEvent("pointerdown", { bubbles: true, isTrusted: true, button: 0 }));
    Claude.complete();
    await settled(20);
    assert.ok(t.$("article.live"), "nothing is taken from under the pointer");
    text().dispatchEvent(new FakeEvent("pointerup", { bubbles: true, isTrusted: true, button: 0 }));
    await settled(20);
    assert.ok(!t.$("article.live"));
    assert.equal(selection.words(), "first", "and in the message the answer became");
    assert.equal(text().childNodes[1].scrollLeft, 40);
    await t.redraw();
    assert.equal(selection.words(), "first");
  }));

// ---- finding, opening, asking --------------------------------------------------------------
test("Enter in Find a chat opens a result of the words in the box, never one of the words before", () =>
  withWorkspace("page-find", async (workspace) => {
    const gate = later();
    let rounds = 0;
    const t = await pageOn(workspace, {
      over: {
        searchChats: async ({ text }) => {
          if ((rounds += 1) > 1) await gate.wait;
          return { ok: true, result: { found: [{ id: `cnv_${text}`, title: text, at: "2026-12-01T10:00:00Z" }] } };
        },
        openConversation: async () => ({ ok: true, result: {} }),
      },
    });
    press(t.$("#findNav"));
    type(t.$("#findInput"), "alpha");
    await new Promise((done) => setTimeout(done, 260));
    assert.equal(t.$$(".find-row").length, 1);
    type(t.$("#findInput"), "beta");
    key(t.$("#findInput"), "Enter");
    await settled();
    assert.equal(t.calls.some((call) => call.name === "openConversation"), false);
    gate.come();
    await settled(20);
    assert.deepEqual(t.calls.filter((call) => call.name === "openConversation").map((call) => call.input.id), ["cnv_beta"]);
  }));

test("a chat opened from the list is shown, whatever place was open", () =>
  withWorkspace("page-row", async (workspace) => {
    const t = await pageOn(workspace);
    press(t.$("#homeNav"));
    await settled(20);
    assert.equal(t.$("#stage").hidden, true);
    const other = t.service.createConversation({ projectId: null, title: "Second" }).id;
    t.service.openConversation({ id: t.conversationId });
    await t.redraw();
    press(t.$(`[data-conversation="${other}"]`));
    await settled(20);
    assert.equal(t.service.view().current.conversation.id, other);
    assert.equal(t.$("#stage").hidden, false);
    assert.equal(t.$("#whole").hidden, true);
    assert.equal(t.$("#headline").textContent, "Second");
  }));

test("a note forgotten from a search leaves the search's list; the note-taker's change link opens Memory in Settings", () =>
  withWorkspace("page-memory", async (workspace) => {
    const t = await pageOn(workspace, { before: ({ service, conversationId }) => ["The door is blue", "The door is locked"].map((body) => service.addNote({ conversationId, kind: "decided", body })) });
    press(t.$('[data-tab="memory"]'));
    await settled(20);
    type(t.$("#memorySearch"), "door");
    await new Promise((done) => setTimeout(done, 280));
    await settled();
    assert.equal(t.$$("#memoryGroups .mem").length, 2);
    press(t.$("#memoryGroups .more-btn"));
    press(t.button("Forget", t.$(".menu")));
    await settled(20);
    assert.equal(t.$$("#memoryGroups .mem").length, 1);
    press(t.button("Change", t.$("#memory")));
    await settled(20);    assert.equal(t.$("#settingsPage").hidden, false);
    assert.equal(t.$('#settingsPage [data-section="memory"]').getAttribute("aria-selected"), "true");
  }));

test("the mic pressed twice while it gets ready starts listening once", () =>
  withWorkspace("page-mic", async (workspace) => {
    const gate = later();
    const t = await pageOn(workspace, { over: { voiceState: async () => (await gate.wait, { ok: true, result: null }) } });
    const before = t.calls.filter((call) => call.name === "voiceState").length;
    press(t.$("#micBtn"));
    press(t.$("#micBtn"));
    await settled();
    assert.equal(t.calls.filter((call) => call.name === "voiceState").length - before, 1);
    gate.come();
    await settled();
    press(t.$("#micBtn"));
    await settled();
    assert.equal(t.calls.filter((call) => call.name === "voiceState").length - before, 2, "and works again after that");
  }));

// ---- buttons after a refusal ---------------------------------------------------------------
test("an answer that could not be given leaves its buttons to press again, and the card its words", () =>
  withWorkspace("page-cards", async (workspace) => {
    const no = async () => ({ ok: false, message: "Not now." });
    const t = await pageOn(workspace, { over: { answerAsk: no, answerLeadAsk: no, answerJudgesAsk: no, answerChatAsk: no, answerChange: no, undoSuggestion: no, dismissSuggestion: no } });
    const { askCard, keptCard, leadCard } = await import("../renderer/runs.js");
    const { judgesCard } = await import("../renderer/judges.js");
    const { suggestCard } = await import("../renderer/skills.js");
    const act = async () => ({ ok: false, message: "Not now." });
    const app = { state: { view: { skills: [] } }, act, toast() {}, render() {} };
    const run = { id: "run_1", steps: [], lead: { name: "Claude" } };
    const cards = [
      leadCard(app, run, { id: "ask_lead", state: "open", who: "Claude", options: [{ seatId: "s1", name: "Gemini" }], total: 0, done: 0 }),
      keptCard(app, run, { id: "ask_kept", state: "open", options: [{ seatId: "s1", name: "Gemini", left: 5 }], total: 0, done: 0 }),
      judgesCard(app, run, { id: "ask_judge", state: "open", findings: [], answered: [], approved: [], done: 1, total: 1, round: 2 }),
      suggestCard(app, { id: "sg_1", kind: "new", name: "a-skill", by: "Claude", why: "It helps", text: "Do it.", state: "waiting" }),
    ];
    for (const card of cards) t.document.body.append(card);
    await new Promise((done) => setTimeout(done, 1_300));
    for (const card of cards) {
      const first = card.querySelectorAll("button").find((one) => !one.hidden && !one.classList.contains("see"));
      assert.equal(first.disabled, false, card.className);
      press(first);
      assert.equal(first.disabled, true);
      await settled();
      assert.equal(first.disabled, false, `${card.dataset.ask ?? card.dataset.suggestion} can be pressed again`);
    }
    assert.equal(typeof askCard, "function");
  }));

test("a change that could not be answered keeps its card whole for the next drawing; a commit's typed words stay", () =>
  withWorkspace("page-change", async (workspace) => {
    const t = await pageOn(workspace);
    const { changesNodes } = await import("../renderer/changes.js");
    const app = { state: { view: {} }, act: async () => ({ ok: false, message: "Not now." }), toast() {}, render() {} };
    const message = { id: "msg_1", changes: { items: [{ id: "chg_1", do: "add_note", by: "Claude", state: "asking", words: "a note", ask: { title: "Claude wants to add a note", pill: "Asks", yeses: 1, of: 3, learnWords: "Three in a row and it is done by itself." } }] } };
    const draw = () => t.$("#messages").replaceChildren(...[changesNodes(app, message)].flat().filter(Boolean));
    draw();
    await new Promise((done) => setTimeout(done, 1_300));
    press(t.button("No", t.$(".change-ask")));
    await settled();
    assert.equal(t.$(".change-ask .words").textContent, "Not now.");
    draw();
    assert.match(t.$(".change-ask .words").textContent, /^Three in a row/);

    const { changesNodes: copyNodes } = await import("../renderer/projects.js");
    const run = { id: "run_1", checks: [], copy: { latest: true, state: "ready", files: [{ path: "a.txt", added: 1, removed: 0 }], branch: "main", proposed: "Team Lead: the goal" } };
    const field = () => {
      t.$("#messages").replaceChildren(...copyNodes({ ...app, state: { view: {}, keptCopies: new Set() } }, run));
      return t.$("#messages .changes-msg").querySelector("input, textarea");
    };
    type(field(), "My own words");
    assert.equal(field().value, "My own words");
  }));

test("a page opens beside the chat with its name, and goes with the same name or its own Close", () =>
  withWorkspace("page-side", async (workspace) => {
    const t = await pageOn(workspace);
    const open = () => !t.$("#inspector").hidden;
    assert.equal(open(), false);
    press(t.$('[data-tab="files"]'));
    await settled(20);
    assert.equal(open(), true);
    assert.equal(t.$("#pageTitle").textContent, "Files");
    assert.equal(t.$("#stage").hidden, false, "the chat stays beside it");
    press(t.$("#pageClose"));
    await settled(20);
    assert.equal(open(), false);
    press(t.$('[data-tab="memory"]'));
    await settled(20);
    assert.equal(open(), true);
    press(t.$('[data-tab="memory"]'));
    await settled(20);
    assert.equal(open(), false);
  }));

test("a key or a cap typed for one AI stays when a button of another is pressed; put back on the plan, it is gone (D366)", async () => {
  const page = openPage();
  const { openPayment } = await import("../renderer/payment.js");
  const one = (adapterId, ai) => ({ adapterId, ai, provider: "Its maker", program: "Its program", by: "key", ready: true, kept: false, protectable: true, caps: { day: 5, month: 50 }, spent: { day: 0, month: 0 } });
  const pay = [one("claude-code", "Claude"), { ...one("codex-chat", "ChatGPT"), by: "plan" }];
  const calls = [];
  openPayment({ state: { view: { pay } }, act: async (name, input) => (calls.push({ name, input }), { ok: true, result: {} }) });
  const dialog = page.$$(".pay-dialog").at(-1);
  const field = (label) => dialog.querySelectorAll("input").find((node) => node.getAttribute("aria-label") === label);
  const button = (adapter, words) => dialog.querySelectorAll(".pay-card").find((node) => node.dataset.adapter === adapter).querySelectorAll("button").find((node) => node.textContent === words);
  type(field("Claude\u{2019}s API key"), "typed-not-sent");
  type(field("Claude, the most for a day, in dollars"), "7");
  press(button("codex-chat", "API key"));
  await settled();
  assert.ok(field("ChatGPT\u{2019}s API key"), "the other card was drawn anew");
  assert.deepEqual([field("Claude\u{2019}s API key").value, field("Claude, the most for a day, in dollars").value], ["typed-not-sent", "7"]);
  type(field("ChatGPT\u{2019}s API key"), "another");
  press(button("codex-chat", "Your plan"));
  press(button("codex-chat", "API key"));
  await settled();
  assert.equal(field("ChatGPT\u{2019}s API key").value, "");
  press(button("claude-code", "Use this key"));
  await settled();
  assert.deepEqual(calls.map((call) => [call.name, call.input.key]), [["pasteAiKey", "typed-not-sent"]]);
  assert.equal(field("Claude\u{2019}s API key").value, "", "used, it is nowhere on the page");
});

test("a notice with a button waits while a dialog covers it, and has its whole time once the dialog is closed (D366)", () =>
  withWorkspace("page-toast-waits", async (workspace) => {
    const t = await pageOn(workspace, { before: ({ service, conversationId }) => service.addNote({ conversationId, kind: "fact", body: "Ships on Friday" }) });
    const waits = [];
    const real = globalThis.setTimeout;
    globalThis.setTimeout = (run, ms, ...more) => ([300, 6_000].includes(ms) ? (waits.push({ run, ms }), 0) : real(run, ms, ...more));
    try {
      press(t.$("#tab-memory"));
      await settled(20);
      press(t.$("#memoryGroups .more-btn"));
      press(t.button("Forget"));
      await settled(20);
      assert.match(t.toast(), /^Forgotten/);
      const dialog = t.$("dialog");
      dialog.showModal();
      let one = waits.shift();
      assert.equal(one.ms, 6_000);
      one.run();
      assert.match(t.toast(), /^Forgotten/, "covered, it stays");
      one = waits.shift();
      assert.equal(one.ms, 300);
      dialog.close();
      one.run();
      one = waits.shift();
      assert.deepEqual([one.ms, /^Forgotten/.test(t.toast())], [6_000, true], "its whole time again");
      one.run();
      assert.equal(t.toast(), "");
    } finally {
      globalThis.setTimeout = real;
    }
  }));

test("a new chat has the keyboard at once, not when the tab it opens on is saved; what was chosen meanwhile keeps it (D366)", () =>
  withWorkspace("page-new-chat", async (workspace) => {
    const saved = later();
    const t = await pageOn(workspace, { over: { setSetting: async (input, real) => (input.key === "tab" && input.value === "conversation" ? (await saved.wait, real(input)) : real(input)) } });
    press(t.$('[data-tab="activity"]'));
    await settled(20);
    press(t.$("#newChat"));
    await settled(20);
    assert.equal(t.document.activeElement?.id, "messageInput");
    t.$("#findNav")?.focus();
    const on = t.document.activeElement;
    saved.come();
    await settled(20);
    assert.equal(t.document.activeElement, on);
  }));

test("a first chat that is made before the button is let go of still gets the keyboard, and Enter makes no second one (D366)", () =>
  withWorkspace("page-new-chat-fast", async (workspace) => {
    const t = await pageOn(workspace, { before: ({ service, conversationId }) => service.archiveConversation({ id: conversationId, archived: true }) });
    const button = t.$("#newChat");
    assert.equal(t.box.disabled, true, "nothing is open");
    button.focus();
    button.dispatchEvent(new FakeEvent("pointerdown", { bubbles: true, isTrusted: true, button: 0 }));
    press(button);
    await settled(20);
    button.dispatchEvent(new FakeEvent("pointerup", { bubbles: true, isTrusted: true, button: 0 }));
    await settled(5);
    assert.equal(t.box.disabled, false);
    assert.equal(t.document.activeElement?.id, "messageInput");
  }));

test("a Claude account added and left with Close, unsigned, is taken out again; a checked one stays", async () => {
  for (const signedIn of [false, true])
    await withWorkspace("page-account", async (workspace) => {
      const t = await pageOn(workspace, { over: { addAccount: async () => ({ ok: true, result: { id: "con_work", command: "claude" } }), checkConnection: async () => ({ ok: true, result: {} }), removeAccount: async () => ({ ok: true, result: {} }) } });
      const { openAccounts } = await import("../renderer/accounts.js");
      openAccounts({ state: { view: { accounts: [{ adapterId: "claude-code", accounts: [] }] } }, act: (name, input) => globalThis.workspace[name](input), toast() {} });
      press(t.button("Add another\u{2026}"));
      const dialog = t.$$(".accounts-dialog").at(-1);
      press(t.button("Continue", dialog));
      await settled();
      if (signedIn) press(t.button("Check", dialog));
      await settled();
      press(dialog.querySelector(".close"));
      await settled();
      assert.equal(t.calls.filter((call) => call.name === "removeAccount").length, signedIn ? 0 : 1);
    });
});
