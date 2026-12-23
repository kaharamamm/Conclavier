// First-run help (H8): each AI a chat can use, as its last check left it.
import assert from "node:assert/strict";
import test from "node:test";
import { programNeeded } from "../src/domain/programs.mjs";
import { ACTIONS } from "../src/shell/actions.mjs";
import { withWorkspace } from "./support/helpers.mjs";
import { hostFor, scriptedAdapter } from "./support/scripted-adapter.mjs";

const AIS = [
  { id: "claude-code", label: "Claude", provider: "Anthropic", check: { discovered: true, authenticated: true, reachable: true } },
  { id: "codex-chat", label: "ChatGPT", provider: "OpenAI", check: { discovered: true, authenticated: false, reachable: true } },
];

test("the Get ready card: not checked until a check, then ready or why not, with the line that signs this app's folder in; showing it describes nothing", () =>
  withWorkspace("h8-ready", async (workspace) => {
    const scripted = AIS.map((ai) => scriptedAdapter({ id: ai.id, label: `${ai.label} stand-in`, providers: [ai.provider.toLowerCase()], routes: ["subscription"], check: ai.check, describes: { label: ai.label, provider: ai.provider, route: "subscription" } }));
    const lines = { "codex-chat": '$env:CODEX_HOME="C:\\data\\codex-chat-home"; codex login' };
    const { db, service } = workspace.open({ adapters: scripted.map((one) => one.adapter), signInLines: lines });
    const { host } = hostFor(service);
    const connections = () => db.get("SELECT COUNT(*) AS n FROM connections").n;
    const before = connections();
    const first = service.view().ready;
    assert.deepEqual(first.map((ai) => [ai.adapterId, ai.ai, ai.ready, ai.checked, ai.signIn]), [["claude-code", "Claude", false, false, null], ["codex-chat", "ChatGPT", false, false, lines["codex-chat"]]]);
    assert.equal(connections(), before, "showing the card describes no connection");

    // "Check them": each as Accounts & services checks one.
    for (const ai of service.view().ready) await host.checkConnection({ id: service.connectionFor({ adapterId: ai.adapterId }).id });
    const after = service.view().ready;
    assert.deepEqual(after.map((ai) => [ai.ready, ai.checked]), [[true, true], [false, true]]);
    assert.ok(after[1].why, "says why ChatGPT is not ready");
    assert.ok(after.every((ai) => ai.checkedAt));
  }));

test("each row says which program its AI needs and whose site has it; the page names the AI, and only a maker's own https page is opened", async () => {
  const claude = programNeeded("claude-code", "0.177.4");
  assert.deepEqual([claude.program, claude.version, claude.installLine, claude.host], ["Claude Code", null, null, "code.claude.com"]);
  const codex = programNeeded("codex-chat", "0.177.4");
  assert.deepEqual([codex.version, codex.installLine], ["0.177.4", "npm install -g @openai/codex@0.177.4"], "the one version this app starts");
  assert.equal(programNeeded("constructor"), null);
  const opened = [];
  const shell = { openSite: async (address) => opened.push(address) };
  assert.deepEqual(await ACTIONS.openInstallPage.run({}, { adapterId: "antigravity", address: "https://elsewhere.invalid" }, shell), { ok: true });
  assert.equal((await ACTIONS.openInstallPage.run({}, { adapterId: "https://elsewhere.invalid" }, shell)).ok, false);
  assert.deepEqual(opened, ["https://antigravity.google/docs/getting-started"]);
});
