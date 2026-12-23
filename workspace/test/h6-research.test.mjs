// H6, D268: each AI of a chat has a research browser of its own for an
// answer, signed in to nothing, public https pages only; and one answer at a
// time uses a website tab with the person's sign-ins. No page is opened here:
// the research browser is a stand-in with the driver's shape
// (shell/sites.mjs, `research`), and the address checks are proved by table.

import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createChatTools, TURN_IDLE_MS, TURN_WAIT_MS } from "../src/chat/tools.mjs";
import { chatSystemText, workOf } from "../src/chat/transcript.ts";
import { BROWSE_OPEN, BROWSE_PRESS, BROWSE_READ, BROWSE_SEARCH, mcpAnswer, questionOf, toolNames } from "../src/claude/tools.ts";
import { relayWanted, withoutRelayed } from "../src/relay/wanted.ts";
import { DEFAULT_POLICY } from "../src/runs/policy.mjs";
import { privateAddress, publicHttps, publicName, shownAddress } from "../src/shell/addresses.mjs";

const scratch = (label) => mkdtempSync(join(tmpdir(), `hermesona-research-${label}-`));
const NONE = { web: false, files: false, commands: false, pictures: false };
const WEB = { ...NONE, web: true };
const SITE = { id: "svc_aaaaaaaaaaaa", name: "Tripo" };
const CHAT = "cnv_aaaaaaaaaaaa";
const madeFor = (tools, adapter, requestId, who) => ({ package: { work: tools.workFor(CHAT, adapter) }, who, adapter: { id: adapter }, requestId, request: { id: requestId, conversation_id: CHAT } });

test("a research browser opens only public https addresses: never this computer, the home network or a name kept for them", () => {
  for (const url of ["https://en.wikipedia.org/wiki/Hermes", "https://www.bbc.co.uk/news", "https://docs.python.org:443/3/"]) assert.equal(publicHttps(url).ok, true, url);
  const refused = [
    "http://en.wikipedia.org/",
    "ftp://example.org/",
    "file:///C:/Windows/win.ini",
    "https://localhost/",
    "https://127.0.0.1/",
    "https://192.168.1.1/",
    "https://10.0.0.5/admin",
    "https://[::1]/",
    "https://2130706433/",
    "https://0x7f000001/",
    "https://intranet/",
    "https://printer.local/",
    "https://router.lan/",
    "https://nas.home.arpa/",
    "https://app.localhost/",
    "https://something.internal/",
    "https://en.wikipedia.org:8443/",
    "https://user:pass@en.wikipedia.org/",
    "not an address",
    "",
  ];
  for (const url of refused) assert.equal(publicHttps(url).ok, false, url);
  assert.equal(publicName("example.com").ok, true);
  assert.equal(publicName("-bad-.com").ok, false);
  // Where a name really leads is checked on every request by sites.mjs.
  for (const ip of ["127.0.0.1", "10.1.2.3", "172.16.0.1", "172.31.255.255", "192.168.0.10", "169.254.1.1", "100.64.0.1", "0.0.0.0", "224.0.0.1", "::1", "::", "fd00::1", "fe80::1", "::ffff:127.0.0.1", "::ffff:192.168.1.1", "::ffff:7f00:1", "::ffff:c0a8:101", "0:0:0:0:0:ffff:7f00:0001", "2002:7f00:1::", "2002:c0a8:101::1", "::7f00:1", "64:ff9b::7f00:1", "64:ff9b:1::1", "2001:0:4136:e378::1", "2001:db8::1", "fec0::1", "fe80::1%12", "100::1", "::ffff:0:7f00:1", "1:2:3", "::1::2", ""]) assert.equal(privateAddress(ip), true, ip);
  for (const ip of ["8.8.8.8", "142.250.74.14", "172.32.0.1", "2a00:1450:4001:80b::200e", "::ffff:8.8.8.8", "::ffff:808:808", "2002:808:808::1", "2001:4860:4860::8888", "2606:4700:4700::1111", "[2606:4700::1111]"]) assert.equal(privateAddress(ip), false, ip);
});

test("the four research tools are offered only where the web is on, by the same server for every AI, and a use goes to the app", async () => {
  assert.deepEqual(toolNames({ web: false, files: false, commands: false, browse: true }), [BROWSE_OPEN, BROWSE_READ, BROWSE_PRESS, BROWSE_SEARCH]);
  assert.deepEqual(toolNames({ web: false, files: false, commands: false }), []);
  assert.deepEqual(questionOf(BROWSE_OPEN, { url: "https://x.org" }, "C:/f"), { kind: "browse", label: "Use its research browser" });
  const listed = await mcpAnswer("r1", { jsonrpc: "2.0", id: 1, method: "tools/list" }, [BROWSE_OPEN, BROWSE_READ, BROWSE_PRESS, BROWSE_SEARCH]);
  assert.deepEqual(listed.response.response.mcp_response.result.tools.map((tool) => tool.name), ["browse_open", "browse_read", "browse_press", "browse_search"]);
  const given = [];
  const browse = async (asked) => (given.push(asked), { ok: true, text: "done" });
  await mcpAnswer("r2", { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "browse_open", arguments: { url: "https://en.wikipedia.org/wiki/Hermes", why: "the myth" } } }, [BROWSE_OPEN], { browse });
  await mcpAnswer("r3", { jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "browse_search", arguments: { element: 4, text: "caduceus" } } }, [BROWSE_SEARCH], { browse });
  assert.deepEqual(given, [
    { action: "open", url: "https://en.wikipedia.org/wiki/Hermes", element: null, text: "", why: "the myth" },
    { action: "search", url: "", element: 4, text: "caduceus", why: "" },
  ]);
  const notOffered = await mcpAnswer("r4", { jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "browse_press", arguments: { element: 1 } } }, [BROWSE_OPEN], { browse });
  assert.equal(notOffered.response.response.mcp_response.result.isError, true);
  // The relay gives them to ChatGPT and Gemini; without it nothing is said of them.
  const work = workOf({ role: "chat", folder: "C:/f", tools: WEB, sites: [], programs: [], browse: true });
  assert.equal(work.browse, true);
  assert.deepEqual(relayWanted(work, false).names, [BROWSE_OPEN, BROWSE_READ, BROWSE_PRESS, BROWSE_SEARCH]);
  assert.equal(withoutRelayed(work, false).browse, undefined);
  assert.equal(workOf({ role: "chat", folder: "C:/f", tools: NONE, browse: true }).browse, undefined, "no research browser where the web is off");
  assert.equal(workOf({ role: "member", folder: "C:/f", tools: WEB, browse: true }).browse, true, "a step of a run has one too (D269)");
  assert.equal(workOf({ role: "lead", folder: null, tools: WEB, browse: true }).browse, undefined, "the lead plans and has none");
  assert.match(chatSystemText({ who: "Gemini", work }), /search and read the web, and open public pages in a research browser of your own/);
});

// The research browser, stood in for: one page per answer, with a search
// box, a link and a button that spends.
function standInResearch() {
  const did = [];
  const open = new Map();
  const elements = [
    { n: 1, role: "searchbox", name: "Search Wikipedia", search: true },
    { n: 2, role: "link", name: "Caduceus", search: false },
    { n: 3, role: "button", name: "Donate now", search: false },
  ];
  const page = { ok: true, host: "en.wikipedia.org", title: "Hermes", signIn: false, text: "# Hermes\nHermes is a god.", elements };
  return {
    did,
    open,
    driver: {
      async open(key, url) {
        const checked = publicHttps(url);
        if (!checked.ok) return { ok: false, refused: true, message: checked.why };
        did.push(["open", key, url]);
        open.set(key, url);
        return page;
      },
      async read(key) {
        return open.has(key) ? page : { ok: false, message: "Nothing is open in your research browser. Open a page first." };
      },
      elementOf: (key, n) => (open.has(key) ? (elements.find((one) => one.n === n) ?? null) : null),
      async press(key, n) {
        did.push(["press", key, n]);
        return { ok: true, host: "en.wikipedia.org", title: "Caduceus" };
      },
      async search(key, n, words) {
        if (!elements.find((one) => one.n === n)?.search) return { ok: false, refused: true, message: "That is not a search box. Only search boxes are typed into." };
        did.push(["search", key, n, words]);
        return { ok: true, host: "en.wikipedia.org", title: "Search results" };
      },
      close(key) {
        did.push(["close", key]);
        open.delete(key);
      },
    },
  };
}

function chatWith({ research = standInResearch(), web = true, asks = null, tab = null, clock, wait } = {}) {
  const tools = WEB;
  const policy = { ...DEFAULT_POLICY, tools: { "claude-code": web ? tools : NONE, "codex-chat": web ? tools : NONE, antigravity: web ? tools : NONE } };
  const chat = createChatTools({ root: scratch("root"), policyOf: () => policy, research: () => research?.driver ?? null, drive: () => tab?.driver ?? null, sitesOf: () => (tab ? [SITE] : []), asks, ...(clock ? { clock } : {}), ...(wait ? { wait } : {}) });
  return { chat, research };
}

test("each AI has a research browser of its own where the web is on: it opens, reads, searches and presses there, asks before a spending press, and it is thrown away when the answer ends", async () => {
  const asked = [];
  const asks = { ask: async (question) => (asked.push(question), { allow: false, why: "You said no." }), withdraw: () => {} };
  const { chat, research } = chatWith({ asks });
  for (const adapter of ["claude-code", "codex-chat", "antigravity"]) assert.equal(chat.workFor(CHAT, adapter).browse, true, adapter);
  assert.equal(chatWith({ web: false }).chat.workFor(CHAT, "claude-code"), null, "the web off: no research browser");
  assert.equal(chatWith({ research: null }).chat.workFor(CHAT, "claude-code").browse, undefined, "no browser in this build: none offered");

  const claude = chat.hooksFor(madeFor(chat, "claude-code", "req_aaaaaaaaaaaa", "Claude"));
  const gemini = chat.hooksFor(madeFor(chat, "antigravity", "req_bbbbbbbbbbbb", "Gemini"));
  assert.deepEqual(await claude.permit({ kind: "browse", label: "Use its research browser" }), { allow: true });
  assert.equal((await claude.browse({ action: "read" })).ok, false, "nothing open yet");
  const refused = await claude.browse({ action: "open", url: "https://192.168.1.1/" });
  assert.equal(refused.ok, false);
  assert.match(refused.text, /numbers/);
  const opened = await claude.browse({ action: "open", url: "https://en.wikipedia.org/wiki/Hermes", why: "the myth" });
  assert.equal(opened.ok, true);
  assert.match(opened.text, /^Page: Hermes \(en\.wikipedia\.org\)/);
  assert.match(opened.text, /\[1\] searchbox, search box: Search Wikipedia/);
  assert.equal((await gemini.browse({ action: "open", url: "https://en.wikipedia.org/wiki/Caduceus" })).ok, true);
  assert.deepEqual([...research.open.keys()], ["req_aaaaaaaaaaaa", "req_bbbbbbbbbbbb"], "one browser for each answer, never shared");
  assert.equal((await claude.browse({ action: "search", element: 2, text: "staff" })).ok, false, "only a search box is typed into");
  assert.equal((await claude.browse({ action: "search", element: 1, text: "staff" })).ok, true);
  assert.equal((await claude.browse({ action: "press", element: 2 })).ok, true, "a plain link is pressed without asking");
  const donate = await claude.browse({ action: "press", element: 3, why: "?" });
  assert.equal(donate.ok, false);
  assert.equal(asked.length, 1);
  assert.equal(asked[0].kind, "site_press");
  assert.deepEqual(asked[0].subject, { site: "en.wikipedia.org, in its research browser", serviceId: null, element: "Donate now", why: "?" });
  assert.ok(!research.did.some((one) => one[0] === "press" && one[2] === 3), "the spending press never reached the browser");
  assert.equal((await claude.browse({ action: "press", element: 9 })).ok, false);

  claude.ended({ id: "req_aaaaaaaaaaaa", conversation_id: CHAT });
  assert.deepEqual(research.did.filter((one) => one[0] === "close"), [["close", "req_aaaaaaaaaaaa"]], "thrown away when its answer ends");
  assert.equal((await claude.browse({ action: "open", url: "https://en.wikipedia.org/" })).text, "Your answer has ended.");
  assert.ok(research.open.has("req_bbbbbbbbbbbb"), "the other AI's browser is its own");

  // An AI whose web is off gets no browser, even if asked by name.
  const off = chatWith({ web: false });
  const noWeb = off.chat.hooksFor({ package: { work: { role: "chat", folder: scratch("f"), tools: NONE, sites: [], programs: [] } }, who: "Claude", requestId: "req_cccccccccccc", request: { id: "req_cccccccccccc", conversation_id: CHAT } });
  assert.equal((await noWeb.browse({ action: "open", url: "https://en.wikipedia.org/" })).ok, false);
  assert.equal((await noWeb.permit({ kind: "browse" })).allow, false);
});

test("an answer opens at most thirty pages in its research browser", async () => {
  const { chat } = chatWith();
  const hooks = chat.hooksFor(madeFor(chat, "codex-chat", "req_aaaaaaaaaaaa", "ChatGPT"));
  for (let i = 0; i < 30; i += 1) assert.equal((await hooks.browse({ action: "open", url: `https://en.wikipedia.org/wiki/P${i}` })).ok, true);
  assert.match((await hooks.browse({ action: "open", url: "https://en.wikipedia.org/wiki/More" })).text, /the most for one answer/);
});

// The tab with the person's sign-ins, stood in for.
function standInTab() {
  const elements = [{ n: 1, role: "link", name: "Models", search: false }];
  return {
    driver: {
      read: async () => ({ ok: true, host: "studio.tripo3d.ai", title: "Tripo Studio", signIn: false, text: "", elements }),
      elementOf: (_id, n) => elements.find((one) => one.n === n) ?? null,
      press: async () => ({ ok: true, host: "studio.tripo3d.ai", title: "Models" }),
      search: async () => ({ ok: false, refused: true, message: "no" }),
      using: () => null,
    },
  };
}

test("one answer at a time uses a website tab: another waits until the first ends, is stopped, or leaves it unused; and waits ten minutes at most", async () => {
  let now = 1_000_000;
  const clock = () => now;
  const tab = standInTab();
  // Waiting moves time by hand; what happens meanwhile is in `during`.
  let during = () => {};
  const wait = async (ms) => {
    now += ms;
    during();
  };
  const { chat } = chatWith({ tab, clock, wait });
  const first = chat.hooksFor(madeFor(chat, "claude-code", "req_aaaaaaaaaaaa", "Claude"));
  const second = chat.hooksFor(madeFor(chat, "codex-chat", "req_bbbbbbbbbbbb", "ChatGPT"));
  assert.equal((await first.site({ action: "read", site: "Tripo" })).ok, true);

  // The first ends after five seconds: the second goes on, and says it waited.
  during = () => now >= 1_005_000 && first.ended({ id: "req_aaaaaaaaaaaa", conversation_id: CHAT });
  assert.equal((await second.site({ action: "read", site: "Tripo" })).ok, true);
  assert.ok(now >= 1_005_000 && now < 1_006_000);
  second.ended({ id: "req_bbbbbbbbbbbb", conversation_id: CHAT, tools_used: true });

  // A holder that leaves the tab unused for TURN_IDLE_MS lets the next one in.
  during = () => {};
  const third = chat.hooksFor(madeFor(chat, "claude-code", "req_cccccccccccc", "Claude"));
  const fourth = chat.hooksFor(madeFor(chat, "antigravity", "req_dddddddddddd", "Gemini"));
  const started = now;
  await third.site({ action: "read", site: "Tripo" });
  assert.equal((await fourth.site({ action: "read", site: "Tripo" })).ok, true);
  assert.ok(now - started >= TURN_IDLE_MS && now - started < TURN_IDLE_MS + 1_000, String(now - started));

  // A holder that keeps using it: the other waits ten minutes, then is told.
  const fifth = chat.hooksFor(madeFor(chat, "claude-code", "req_eeeeeeeeeeee", "Claude"));
  const sixth = chat.hooksFor(madeFor(chat, "codex-chat", "req_ffffffffffff", "ChatGPT"));
  fourth.ended({ id: "req_dddddddddddd", conversation_id: CHAT });
  third.ended({ id: "req_cccccccccccc", conversation_id: CHAT });
  await fifth.site({ action: "read", site: "Tripo" });
  let busyUntil = 0;
  during = () => {
    if (now - busyUntil >= 10_000) {
      busyUntil = now;
      fifth.site({ action: "read", site: "Tripo" });
    }
  };
  const waited = now;
  const told = await sixth.site({ action: "read", site: "Tripo" });
  assert.equal(told.ok, false);
  assert.match(told.text, /Claude is using that tab/);
  assert.ok(now - waited >= TURN_WAIT_MS && now - waited < TURN_WAIT_MS + 1_000);

  // The person's Stop frees it at once.
  during = () => {};
  const seventh = chat.hooksFor(madeFor(chat, "antigravity", "req_gggggggggggg", "Gemini"));
  chat.stopSite({ serviceId: SITE.id });
  const before = now;
  assert.equal((await seventh.site({ action: "read", site: "Tripo" })).ok, true);
  assert.equal(now, before, "no wait after a Stop");

  // An answer that ends while it waits is told so and uses nothing.
  const eighth = chat.hooksFor(madeFor(chat, "claude-code", "req_hhhhhhhhhhhh", "Claude"));
  during = () => eighth.ended({ id: "req_hhhhhhhhhhhh", conversation_id: CHAT });
  assert.equal((await eighth.site({ action: "read", site: "Tripo" })).text, "Your answer has ended.");
});

test("Gemini may read what Antigravity wrote of the relay's server, also in a folder hermesona_<hex>, and nothing else in its folder of tools", async () => {
  const { relayDescriptions, RELAY_SERVER_NAME } = await import("../src/gemini/adapter.ts");
  const mcp = join(scratch("agy"), "antigravity-cli", "mcp");
  assert.equal(relayDescriptions([join(mcp, "hermesona", "browse_open.json")], mcp), true);
  assert.equal(relayDescriptions([join(mcp, "hermesona")], mcp), true, "the folder itself, listed");
  assert.equal(relayDescriptions([join(mcp, "hermesona", "instructions.md")], mcp), true, "anything it keeps there");
  assert.equal(relayDescriptions([join(mcp, "hermesona_503a89f8", "run_command.json")], mcp), true, "the folder Antigravity makes when the name is taken (seen live)");
  assert.equal(relayDescriptions(["/" + join(mcp, "hermesona_503a89f8", "run_command.json").replaceAll("\\", "/")], mcp), true, "as Antigravity writes a path once done");
  assert.equal(relayDescriptions([mcp], mcp), false, "the folder of every server");
  assert.equal(relayDescriptions([join(mcp, "other", "browse_open.json")], mcp), false, "another server's folder");
  assert.equal(relayDescriptions([join(mcp, "hermesona_zz", "browse_open.json")], mcp), false);
  assert.equal(relayDescriptions([join(mcp, "hermesona", "..", "..", "secret.json")], mcp), false);
  assert.equal(relayDescriptions([join(mcp, "hermesona", "browse_open.json"), join(mcp, "..", "x.json")], mcp), false, "every path must be one");
  assert.equal(relayDescriptions([], mcp), false);
  for (const name of ["hermesona", "hermesona_503a89f8"]) assert.equal(RELAY_SERVER_NAME.test(name), true, name);
  for (const name of ["hermesona2", "other", "hermesona_", "xhermesona"]) assert.equal(RELAY_SERVER_NAME.test(name), false, name);
});

test("a page read gives the AI its full address; for a signed-in tab, parts named like a secret and what follows # are left out (D270)", async () => {
  assert.equal(shownAddress("https://en.wikipedia.org/wiki/Rod_of_Asclepius#History"), "https://en.wikipedia.org/wiki/Rod_of_Asclepius#History", "a research browser: whole");
  assert.equal(shownAddress("https://example.org/a?q=caduceus&page=2"), "https://example.org/a?q=caduceus&page=2");
  assert.equal(shownAddress("https://studio.tripo3d.ai/model/123?tab=mesh", { signedIn: true }), "https://studio.tripo3d.ai/model/123?tab=mesh");
  const hidden = shownAddress("https://app.example.com/cb?code=abc123&state=xyz&session_id=s1&api_key=k&view=grid#access_token=t0k", { signedIn: true });
  for (const secret of ["abc123", "xyz", "s1", "=k&", "t0k", "#"]) assert.ok(!hidden.includes(secret), `${secret} in ${hidden}`);
  assert.match(hidden, /view=grid/, "the rest stays");
  assert.equal(shownAddress("https://user:pw@example.org/x"), "https://example.org/x", "never a name or password");
  assert.equal(shownAddress("file:///C:/x"), "");
  assert.equal(shownAddress("nonsense"), "");
  assert.ok(shownAddress(`https://example.org/${"a".repeat(3000)}`).length <= 2000);
  // The page as the AI reads it names the address.
  const research = standInResearch();
  const page = { ok: true, host: "en.wikipedia.org", address: "https://en.wikipedia.org/wiki/Rod_of_Asclepius", title: "Rod of Asclepius - Wikipedia", signIn: false, text: "", elements: [] };
  research.driver.open = async () => page;
  const { chat } = chatWith({ research });
  const hooks = chat.hooksFor(madeFor(chat, "claude-code", "req_aaaaaaaaaaaa", "Claude"));
  assert.match((await hooks.browse({ action: "open", url: "https://en.wikipedia.org/wiki/Rod_of_Asclepius" })).text, /^Page: Rod of Asclepius - Wikipedia \(https:\/\/en\.wikipedia\.org\/wiki\/Rod_of_Asclepius\)/);
});
