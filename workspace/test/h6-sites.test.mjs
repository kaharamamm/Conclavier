// H6, What the AIs may use, part 3 (D265): a website tab the person turned
// on for a chat is used by Claude through three tools of the app's own
// server. The app reads the page, presses one numbered element or types into
// a search box; a press that may spend, send, publish or delete is asked of
// the person on a card; nothing is pressed or typed on a sign-in page. No
// website is opened here: the tab is a stand-in with the driver's shape
// (shell/sites.mjs, seen working in runtime/h6/probes/site-probe-1.txt).

import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createChatAsks, ASK_MS } from "../src/chat/asks.mjs";
import { createChatTools, RISKY } from "../src/chat/tools.mjs";
import { chatSystemText, workOf } from "../src/chat/transcript.ts";
import { claudeArguments } from "../src/claude/program.ts";
import { refusalOfStart } from "../src/claude/protocol.ts";
import { mcpAnswer, questionOf, RUN_COMMAND, SITE_PRESS, SITE_READ, SITE_SEARCH, toolNames } from "../src/claude/tools.ts";
import { DEFAULT_POLICY } from "../src/runs/policy.mjs";
import { withWorkspace } from "./support/helpers.mjs";

const scratch = (label) => mkdtempSync(join(tmpdir(), `hermesona-sites-${label}-`));
const NONE = { web: false, files: false, commands: false, pictures: false };
const SITE = { id: "svc_aaaaaaaaaaaa", name: "Tripo" };

// The tab, stood in for: a page with a search box, a link and a button that
// spends; a sign-in page on demand.
function standInTab({ signIn = false } = {}) {
  const did = [];
  let using = null;
  const elements = [
    { n: 1, role: "searchbox", name: "Search models", search: true },
    { n: 2, role: "link", name: "Image to 3D", search: false },
    { n: 3, role: "button", name: "Generate \u{b7} 30 credits", search: false },
  ];
  return {
    did,
    usingNow: () => using,
    driver: {
      async read() {
        did.push(["read"]);
        return { ok: true, host: "studio.tripo3d.ai", title: "Tripo Studio", signIn, text: "# Tripo Studio\nMake a model from a picture.", elements };
      },
      elementOf: (_id, n) => elements.find((one) => one.n === n) ?? null,
      async press(_id, n, { allowed = false } = {}) {
        if (signIn) return { ok: false, signIn: true, message: "This is a sign-in or payment page: the person signs in and pays here themselves." };
        did.push(["press", n, allowed]);
        return { ok: true, host: "studio.tripo3d.ai", title: "Image to 3D" };
      },
      async search(_id, n, words) {
        const element = elements.find((one) => one.n === n);
        if (!element?.search) return { ok: false, refused: true, message: "That is not a search box. Only search boxes are typed into." };
        did.push(["search", n, words]);
        return { ok: true, host: "studio.tripo3d.ai", title: "Results" };
      },
      using: (_id, who) => {
        if (who !== undefined) using = who;
        return using;
      },
    },
  };
}

// Questions, stood in for: answered as the test says, and counted.
function standInAsks(answer) {
  const asked = [];
  return {
    asked,
    ask: async (question) => {
      asked.push(question);
      return answer(question);
    },
    withdraw: () => {},
  };
}

function chatWith({ tab = standInTab(), asks = null, on = [SITE], records = null } = {}) {
  const told = [];
  const tools = createChatTools({ root: scratch("root"), policyOf: () => ({ ...DEFAULT_POLICY, tools: { "claude-code": NONE, "codex-chat": NONE, "gemini-acp": NONE } }), sitesOf: () => on, drive: () => tab.driver, asks, tell: (id) => told.push(id), records });
  return { tools, tab, told };
}

test("Claude is given the three website tools through the app's own server only where a tab is on, and its start must list exactly them", async () => {
  assert.deepEqual(toolNames({ web: false, files: false, commands: false, sites: true }), [SITE_READ, SITE_PRESS, SITE_SEARCH]);
  assert.deepEqual(toolNames({ web: false, files: false, commands: false }), [], "no tab on, no website tool");
  const tools = toolNames({ web: true, files: false, commands: true, sites: true });
  const args = claudeArguments({ tools });
  const at = (flag) => args[args.indexOf(flag) + 1];
  assert.equal(at("--tools"), "WebSearch,WebFetch", "the app's tools are not Claude Code's own");
  assert.equal(at("--allowedTools"), [RUN_COMMAND, SITE_READ, SITE_PRESS, SITE_SEARCH].join(","));
  assert.throws(() => claudeArguments({ tools: ["mcp__hermesona__site_type"] }), /not the name of a tool/, "only the app's own tools by name");
  const start = { apiKeySource: "none", permissionMode: "default", tools: [SITE_READ, SITE_PRESS, SITE_SEARCH], mcp_servers: [{ name: "hermesona", status: "connected", source: "sdk" }] };
  assert.equal(refusalOfStart(start, [SITE_READ, SITE_PRESS, SITE_SEARCH]), null);
  assert.equal(refusalOfStart({ ...start, mcp_servers: [] }, [SITE_READ, SITE_PRESS, SITE_SEARCH])?.code, "unexpected_start");
  // The server lists only what was offered and hands a use to the app.
  const listed = await mcpAnswer("r1", { jsonrpc: "2.0", id: 1, method: "tools/list" }, [SITE_READ, SITE_PRESS, SITE_SEARCH]);
  assert.deepEqual(listed.response.response.mcp_response.result.tools.map((tool) => tool.name), ["site_read", "site_press", "site_search"]);
  const given = [];
  const pressed = await mcpAnswer("r2", { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "site_press", arguments: { site: "Tripo", element: 2, why: "the model" } } }, [SITE_READ, SITE_PRESS], {
    site: async (asked) => (given.push(asked), { ok: true, text: "Pressed." }),
  });
  assert.deepEqual(given, [{ action: "press", site: "Tripo", element: 2, text: "", why: "the model" }]);
  assert.equal(pressed.response.response.mcp_response.result.content[0].text, "Pressed.");
  const notOffered = await mcpAnswer("r3", { jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "site_search", arguments: { site: "Tripo", element: 1, text: "x" } } }, [SITE_READ], { site: async () => ({ ok: true, text: "typed" }) });
  assert.equal(notOffered.response.response.mcp_response.result.isError, true);
  assert.deepEqual(questionOf(SITE_READ, { site: "Tripo" }, "C:/x"), { kind: "site", label: "Use the website tab Tripo" });
});

test("a chat's Claude is told the website tabs on for it, with the approved words, and nothing else gets them", () => {
  const work = workOf({ role: "chat", folder: "C:/f", tools: NONE, sites: [SITE, { id: "nope", name: "Bad" }, { id: "svc_bbbbbbbbbbbb", name: "" }] });
  assert.deepEqual(work.sites, [SITE], "a site with a bad id or no name is dropped");
  assert.match(chatSystemText({ who: "Claude", work }), /You can use these tools in this chat: use the website tab \u201cTripo\u201d\./);
  assert.deepEqual(workOf({ role: "member", folder: "C:/f", tools: NONE, sites: [SITE] }).sites, [SITE], "a step of a run has the chat's tabs too (D269)");
  assert.deepEqual(workOf({ role: "lead", folder: null, tools: NONE, sites: [SITE] }).sites, [], "the lead plans and has none");
  const { tools } = chatWith();
  assert.deepEqual(tools.workFor("cnv_aaaaaaaaaaaa", "claude-code").sites, [SITE]);
  // Since D267 ChatGPT and Gemini have the tab too, through the relay.
  assert.deepEqual(tools.workFor("cnv_aaaaaaaaaaaa", "codex-chat").sites, [SITE], "ChatGPT has the tab through the relay");
  assert.equal(tools.workFor("cnv_aaaaaaaaaaaa", "gemini-acp"), null);
  const without = chatWith({ on: [] });
  assert.equal(without.tools.workFor("cnv_aaaaaaaaaaaa", "claude-code"), null, "with no tool and no tab, no folder");
});

test("Claude reads, searches and presses in a tab; a press that may spend is asked first, and a no is not pressed", async () => {
  const asks = standInAsks((question) => ({ allow: question.subject.element.startsWith("Never") ? false : !question.subject.element.startsWith("Generate") }));
  const { tools, tab } = chatWith({ asks });
  const work = tools.workFor("cnv_aaaaaaaaaaaa", "claude-code");
  const hooks = tools.hooksFor({ package: { work }, who: "Claude", requestId: "req_aaaaaaaaaaaa", request: { id: "req_aaaaaaaaaaaa", conversation_id: "cnv_aaaaaaaaaaaa" } });
  const read = await hooks.site({ action: "read", site: "tripo", why: "the golem model" });
  assert.equal(read.ok, true);
  assert.match(read.text, /^Page: Tripo Studio \(studio\.tripo3d\.ai\)/);
  assert.match(read.text, /\[1\] searchbox, search box: Search models/);
  assert.match(read.text, /\[3\] button: Generate · 30 credits/);
  assert.deepEqual(tab.usingNow(), { who: "Claude", requestId: "req_aaaaaaaaaaaa" }, "the tab says who is using it");
  assert.equal((await hooks.site({ action: "search", site: "Tripo", element: 2, text: "golem" })).ok, false, "only a search box is typed into");
  assert.equal((await hooks.site({ action: "search", site: "Tripo", element: 1, text: "golem" })).ok, true);
  assert.equal((await hooks.site({ action: "press", site: "Tripo", element: 2 })).ok, true, "a plain link is pressed without asking");
  assert.equal(asks.asked.length, 0);
  const spend = await hooks.site({ action: "press", site: "Tripo", element: 3, why: "make the model" });
  assert.equal(spend.ok, false);
  assert.match(spend.text, /not pressed/);
  assert.equal(asks.asked.length, 1);
  assert.equal(asks.asked[0].kind, "site_press");
  assert.deepEqual(asks.asked[0].subject, { site: "Tripo", serviceId: SITE.id, element: "Generate \u{b7} 30 credits", why: "make the model" });
  assert.deepEqual(tab.did, [["read"], ["search", 1, "golem"], ["press", 2, false]], "the spending press never reached the tab");
  assert.equal((await hooks.site({ action: "press", site: "Tripo", element: 9 })).ok, false, "an element that was not read");
  assert.equal((await hooks.site({ action: "read", site: "Meshy" })).ok, false, "a tab that is not on");
  const steps = tools.sitesInUse("cnv_aaaaaaaaaaaa")[0].steps.map((step) => step.label);
  assert.ok(steps.includes("Not typed: \u{201c}golem\u{201d} on Tripo. That is not a search box. Only search boxes are typed into."), steps.join(" | "));
  assert.ok(steps.includes("Searched \u{201c}golem\u{201d} on Tripo"), steps.join(" | "));
  assert.ok(steps.includes("Pressed \u{201c}Image to 3D\u{201d} on Tripo"));
  assert.ok(steps.some((label) => /^Not pressed: \u201cGenerate · 30 credits\u201d on Tripo/.test(label)));
  // A yes presses once, and lets a download through for that press.
  const yes = chatWith({ asks: standInAsks(() => ({ allow: true })) });
  const yesHooks = yes.tools.hooksFor({ package: { work: yes.tools.workFor("cnv_aaaaaaaaaaaa", "claude-code") }, who: "Claude", requestId: "req_bbbbbbbbbbbb", request: { id: "req_bbbbbbbbbbbb", conversation_id: "cnv_aaaaaaaaaaaa" } });
  await yesHooks.site({ action: "read", site: "Tripo" });
  assert.equal((await yesHooks.site({ action: "press", site: "Tripo", element: 3 })).ok, true);
  assert.deepEqual(yes.tab.did.at(-1), ["press", 3, true]);
  // In a direct chat the request names the adapter; the tab names the AI.
  const direct = chatWith({ asks });
  const directHooks = direct.tools.hooksFor({ package: { work: direct.tools.workFor("cnv_aaaaaaaaaaaa", "claude-code") }, who: "the adapter \u{201c}Claude Code\u{201d}", adapter: { id: "claude-code" }, requestId: "req_cccccccccccc", request: { id: "req_cccccccccccc", conversation_id: "cnv_aaaaaaaaaaaa" } });
  await directHooks.site({ action: "read", site: "Tripo" });
  assert.equal(direct.tools.sitesInUse("cnv_aaaaaaaaaaaa")[0].who, "Claude");
  // When the answer ends, the tab is nobody's and the line goes.
  hooks.ended({ id: "req_aaaaaaaaaaaa", conversation_id: "cnv_aaaaaaaaaaaa" });
  assert.equal(tab.usingNow(), null);
  assert.deepEqual(tools.sitesInUse("cnv_aaaaaaaaaaaa"), []);
});

test("nothing is pressed or typed on a sign-in page, a spending press with no way to ask is refused, and Stop ends the AI's use for that answer", async () => {
  const signIn = chatWith({ tab: standInTab({ signIn: true }), asks: standInAsks(() => ({ allow: true })) });
  const hooks = signIn.tools.hooksFor({ package: { work: signIn.tools.workFor("cnv_aaaaaaaaaaaa", "claude-code") }, who: "Claude", requestId: "req_aaaaaaaaaaaa", request: { id: "req_aaaaaaaaaaaa", conversation_id: "cnv_aaaaaaaaaaaa" } });
  assert.match((await hooks.site({ action: "read", site: "Tripo" })).text, /sign-in or payment page/);
  assert.equal((await hooks.site({ action: "press", site: "Tripo", element: 2 })).ok, false);
  assert.deepEqual(signIn.tab.did, [["read"]]);
  const noAsk = chatWith({ asks: null });
  const noAskHooks = noAsk.tools.hooksFor({ package: { work: noAsk.tools.workFor("cnv_aaaaaaaaaaaa", "claude-code") }, who: "Claude", requestId: "req_aaaaaaaaaaaa", request: { id: "req_aaaaaaaaaaaa", conversation_id: "cnv_aaaaaaaaaaaa" } });
  await noAskHooks.site({ action: "read", site: "Tripo" });
  assert.equal((await noAskHooks.site({ action: "press", site: "Tripo", element: 3 })).ok, false);
  assert.deepEqual(noAsk.tab.did, [["read"]]);
  assert.equal(noAsk.tools.stopSite({ serviceId: SITE.id }).ok, true);
  assert.equal(noAsk.tools.sitesInUse("cnv_aaaaaaaaaaaa")[0].stopped, true);
  assert.match((await noAskHooks.site({ action: "read", site: "Tripo" })).text, /stopped your use/);
  assert.deepEqual(noAsk.tab.did, [["read"]], "after Stop, nothing more is done in the tab");
  for (const words of ["Generate", "Buy credits", "Publish", "Delete model", "Check out", "Subscribe", "Send"]) assert.ok(RISKY.test(words), words);
  for (const words of ["Image to 3D", "My models", "Next page", "Search"]) assert.ok(!RISKY.test(words), words);
});

test("a website tab is turned on for one chat by the person, only a tab of its project, and the view says so", () =>
  withWorkspace("h6-sites-on", async (workspace) => {
    const { db, service } = workspace.open({ services: { dir: join(workspace.dir, "services"), protect: { available: () => false, seal: () => Buffer.alloc(0), open: () => "" }, envKey: () => undefined, fetch: async () => new Response("", { status: 404 }) } });
    const boss = service.createProject({ name: "Boss" }).id;
    const lore = service.createProject({ name: "Lore" }).id;
    const book = service.services();
    const site = book.addWebsite({ name: "Tripo", address: "studio.tripo3d.ai", projectId: boss });
    const chat = service.createConversation({ projectId: boss }).id;
    const other = service.createConversation({ projectId: lore }).id;
    assert.deepEqual(service.sitesOfChat(chat), [], "off until the person turns it on");
    assert.throws(() => service.setChatSite({ conversationId: other, serviceId: site.id, on: true }), /not a tab of this chat/);
    assert.deepEqual(service.setChatSite({ conversationId: chat, serviceId: site.id, on: true }), { ok: true });
    assert.deepEqual(service.sitesOfChat(chat).map((one) => one.name), ["Tripo"]);
    service.openConversation?.({ id: chat });
    const event = db.get("SELECT * FROM events WHERE type = 'chat.site_on'");
    assert.match(event.summary, /asks you first/);
    assert.equal(service.setChatSite({ conversationId: chat, serviceId: site.id, on: false }).ok, true);
    assert.deepEqual(service.sitesOfChat(chat), []);
    assert.equal(db.get("SELECT count(*) AS n FROM events WHERE type = 'chat.site_off'").n, 1);
  }));

test("a question of a chat's AI is answered once by the person; nobody answering in ten minutes is a no; an ended answer or a stopped app withdraws it; it is kept", () =>
  withWorkspace("h6-sites-asks", async (workspace) => {
    const { db, service } = workspace.open();
    const chat = service.createConversation({ projectId: null }).id;
    let fire = null;
    const timers = { setTimeout: (fn) => ((fire = fn), { unref() {} }), clearTimeout: () => {} };
    const told = [];
    const asks = createChatAsks({ db, records: service.records, timers, tell: (id) => told.push(id) });
    const subject = { site: "Tripo", serviceId: SITE.id, element: "Generate", why: "the model" };
    const first = asks.ask({ conversationId: chat, who: "Claude", kind: "site_press", subject });
    const open = asks.ofChat(chat);
    assert.equal(open.length, 1);
    assert.equal(open[0].state, "open");
    assert.deepEqual(asks.answer({ askId: open[0].id, allow: true }), { ok: true });
    assert.deepEqual(await first, { allow: true });
    assert.equal(asks.answer({ askId: open[0].id, allow: false }).code, "already_decided", "once");
    assert.throws(() => db.run("UPDATE chat_asks SET state = 'refused' WHERE id = ?", open[0].id), /not changed/);
    assert.throws(() => db.run("DELETE FROM chat_asks WHERE id = ?", open[0].id), /never deleted/);
    // Nobody answers: the app's no, after ten minutes.
    const second = asks.ask({ conversationId: chat, who: "Claude", kind: "site_press", subject });
    assert.equal(typeof fire, "function");
    fire();
    const timedOut = await second;
    assert.equal(timedOut.allow, false);
    assert.match(timedOut.why, /ten minutes/);
    assert.equal(ASK_MS, 600_000);
    // An answer that ends withdraws its questions.
    const third = asks.ask({ conversationId: chat, requestId: null, who: "Claude", kind: "outside_folder", subject: { action: "read", paths: ["C:/elsewhere/a.txt"], label: "Read a.txt" } });
    asks.withdraw(null);
    assert.deepEqual(await third, { allow: false, why: "The answer ended." });
    // A question left open by an app that stopped is withdrawn at the start.
    service.records.insert("chat_asks", { id: "ask_aaaaaaaaaaaa", conversation_id: chat, request_id: null, who: "Claude", kind: "site_press", subject_json: JSON.stringify(subject), state: "open", created_at: service.records.iso() });
    createChatAsks({ db, records: service.records, timers }).recover();
    assert.equal(db.get("SELECT state FROM chat_asks WHERE id = 'ask_aaaaaaaaaaaa'").state, "withdrawn");
    const states = db.all("SELECT state, decided_by FROM chat_asks ORDER BY created_at").map((row) => `${row.state}/${row.decided_by}`);
    assert.deepEqual(states, ["allowed/person", "refused/app", "withdrawn/app", "withdrawn/app"]);
    assert.equal(db.get("SELECT count(*) AS n FROM events WHERE type = 'chat.ask_answered'").n, 4);
    assert.throws(() => asks.answer({ askId: "nope", allow: true }), /not an answer/);
    assert.ok(told.length >= 3, "the page is told the chat changed");
  }));
