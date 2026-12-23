// H6, several accounts of one AI (D209 to D215): the person's work Claude
// account beside their own, chosen per project, never used to go on past a
// limit, and never given what belongs to the other.
//
// The AIs are the scripted stand-ins of the tests. Nothing reaches a provider,
// nothing signs in, and no folder of anybody's is read or written.

import assert from "node:assert/strict";
import { mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { createClaudeAdapter } from "../src/claude/adapter.ts";
import { eventually } from "./support/codex.mjs";
import { withWorkspace } from "./support/helpers.mjs";
import { hostFor, scriptedAdapter, ticks } from "./support/scripted-adapter.mjs";

const fast = { acknowledgeMs: 2_000, idleMs: 5_000, totalMs: 10_000, stopConfirmMs: 500 };

// Claude with two accounts: the usual one, and whatever folder the app asks for.
function claudeWithAccounts() {
  const describe = { id: "claude-code", label: "Claude stand-in", providers: ["anthropic"], routes: ["subscription"], models: [{ model: "opus-big" }, { model: "sonnet-mid" }], describes: { label: "Claude", provider: "Anthropic", route: "subscription" } };
  const usual = scriptedAdapter(describe);
  const work = scriptedAdapter(describe);
  const folders = [];
  Object.assign(usual.adapter, {
    accounts: true,
    forAccount(dir) {
      if (dir === null) return usual.adapter;
      folders.push(dir);
      return work.adapter;
    },
  });
  return { usual, work, folders };
}

async function setup(workspace) {
  const claude = claudeWithAccounts();
  const chatgpt = scriptedAdapter({ id: "codex-chat", label: "ChatGPT stand-in", providers: ["openai"], routes: ["subscription"], models: [{ model: "gpt-x" }], describes: { label: "ChatGPT", provider: "OpenAI", route: "subscription" } });
  const home = join(workspace.dir, "home");
  mkdirSync(home, { recursive: true });
  const { db, service } = workspace.open({ adapters: [claude.usual.adapter, chatgpt.adapter], requestLimits: fast, accountsHome: home, usualAccountDirs: [join(home, ".claude")] });
  const { host } = hostFor(service);
  const mine = service.connectionFor({ adapterId: "claude-code" }).id;
  assert.equal((await host.checkConnection({ id: mine })).ok, true);
  const gpt = service.connectionFor({ adapterId: "codex-chat" }).id;
  assert.equal((await host.checkConnection({ id: gpt })).ok, true);
  return { claude, chatgpt, db, service, host, home, mine, gpt };
}

const answer = async (one, text) => {
  one.acknowledge();
  one.content(text);
  one.complete();
  await ticks(20);
};

test("an account is added by name, with a folder of its own the person signs in to; the usual one stays, and each shows under Your AIs", () =>
  withWorkspace("h6-acc-add", async (workspace) => {
    const { claude, service, host, home, mine } = await setup(workspace);
    // One account: one row, as before.
    assert.deepEqual(service.view().ais.filter((ai) => ai.label === "Claude").map((ai) => ai.account), [null]);
    const added = service.addAccount({ adapterId: "claude-code", name: "Work" });
    assert.equal(added.folder, join(home, ".claude-work"));
    assert.equal(added.command, `$env:CLAUDE_CONFIG_DIR="${join(home, ".claude-work")}"; claude auth login`);
    assert.deepEqual(readdirSync(home), [], "the app makes no folder: Claude Code does, when the person signs in");
    // Checking asks the account's own adapter, for its own folder; the plan it names shows at once.
    claude.work.adapter.check = async () => ({ discovered: true, authenticated: true, reachable: true, plan: "Claude Team" });
    assert.equal((await host.checkConnection({ id: added.id })).ok, true);
    assert.equal(service.accountsView()[0].accounts.find((account) => account.connectionId === added.id).plan, "Claude Team");
    assert.deepEqual(claude.folders.at(-1), join(home, ".claude-work"));
    assert.equal(claude.usual.calls.check, 1, "the usual account was checked once, in the setup");
    const rows = service.view().ais.filter((ai) => ai.label === "Claude");
    assert.deepEqual(rows.map((ai) => [ai.account, ai.connectionId]), [["Mine", mine], ["Work", added.id]]);
    assert.deepEqual(service.accountsView()[0].accounts.map((account) => [account.name, account.usual, account.folder]), [["Mine", true, null], ["Work", false, join(home, ".claude-work")]]);
    // A name or a folder that is taken is refused; the usual account cannot be removed.
    assert.throws(() => service.addAccount({ adapterId: "claude-code", name: "work" }), /already have an account named/);
    assert.throws(() => service.addAccount({ adapterId: "claude-code", name: "Mine" }), /already have an account named/);
    assert.throws(() => service.addAccount({ adapterId: "codex-chat", name: "Second" }), /keeps one account/);
    assert.throws(() => service.addAccount({ adapterId: "claude-code", name: "../x" }), /short name/);
    assert.throws(() => service.removeAccount({ connectionId: mine }), /usual account stays/);
    service.renameAccount({ connectionId: mine, name: "Personal" });
    assert.deepEqual(service.view().ais.filter((ai) => ai.label === "Claude").map((ai) => ai.account), ["Personal", "Work"]);
  }));

test("a project on the work account: its chats go to that account only, the reply says so, and chats elsewhere stay on the usual one", () =>
  withWorkspace("h6-acc-project", async (workspace) => {
    const { claude, db, service, host, mine } = await setup(workspace);
    const work = service.addAccount({ adapterId: "claude-code", name: "Work" }).id;
    const job = service.createProject({ name: "Work tools" }).id;
    // Not checked yet: it lists no model, so it cannot be chosen.
    assert.throws(() => service.setProjectAccount({ projectId: job, adapterId: "claude-code", connectionId: work }), /Check/);
    assert.equal((await host.checkConnection({ id: work })).ok, true);
    assert.equal(service.setProjectAccount({ projectId: job, adapterId: "claude-code", connectionId: work }).changed, true);
    assert.deepEqual(service.projectAccounts(job).map((one) => [one.name, one.standIns, one.apart]), [["Work", false, true]]);
    // A new chat in the project talks with Claude on the work account.
    const inJob = service.createConversation({ projectId: job, title: "Bug", mode: "direct" }).id;
    const set = service.chatWith({ conversationId: inJob, connectionId: service.connectionFor({ adapterId: "claude-code", conversationId: inJob }).id });
    assert.equal(set.ok, true);
    const sent = await host.submit({ conversationId: inJob, body: "Where would you look first?" });
    assert.equal(sent.ok, true, sent.message);
    await eventually(() => claude.work.calls.sent.length === 1, 5_000, "the work account was not asked");
    assert.equal(claude.usual.calls.sent.length, 0, "nothing went to the usual account");
    await answer(claude.work, "At the stop path.");
    const reply = service.view().current.messages.at(-1);
    assert.equal(reply.reply?.account ?? reply.account, "Work");
    // A chat outside any project stays on the usual account.
    const loose = service.createConversation({ title: "Mine", mode: "direct" }).id;
    service.chatWith({ conversationId: loose, connectionId: service.connectionFor({ adapterId: "claude-code", conversationId: loose }).id });
    assert.equal(db.get("SELECT connection_id FROM participants WHERE conversation_id = ? AND mode = 'direct' AND role = 'assistant'", loose).connection_id, mine);
    await host.submit({ conversationId: loose, body: "Hello" });
    await eventually(() => claude.usual.calls.sent.length === 1, 5_000, "the usual account was not asked");
    assert.equal(claude.work.calls.sent.length, 1);
    await answer(claude.usual, "Hi.");
    // A seat put on the other account by any other way is refused there, with nothing sent.
    db.run("UPDATE participants SET connection_id = ? WHERE conversation_id = ? AND mode = 'direct' AND role = 'assistant'", mine, inJob);
    const refused = await host.submit({ conversationId: inJob, body: "And then?" });
    assert.equal(refused.ok, false);
    assert.match(refused.message, /another of your accounts/);
    assert.equal(claude.usual.calls.sent.length, 1);
    assert.equal(claude.work.calls.sent.length, 1);
    // And the other way: a seat on Work in a chat outside the project is refused too.
    db.run("UPDATE participants SET connection_id = ? WHERE conversation_id = ? AND mode = 'direct' AND role = 'assistant'", work, loose);
    const elsewhere = await host.submit({ conversationId: loose, body: "Work things?" });
    assert.equal(elsewhere.ok, false);
    assert.match(elsewhere.message, /another of your accounts/);
    assert.equal(claude.work.calls.sent.length, 1, "nothing outside the project went to Work");
    // The note-taker and stand-ins ask with the account's own adapter, and the rule holds for it.
    const workRow = service.records.byId("connections", work);
    assert.equal(service.requests.mayPick(job, workRow, service.requests.adapterFor(workRow)), true);
    assert.equal(service.requests.mayPick(null, workRow, service.requests.adapterFor(workRow)), false);
  }));

test("changing a project's account moves its seats at once and carries its chats to the account chosen; nothing already sent moves", () =>
  withWorkspace("h6-acc-move", async (workspace) => {
    const { claude, db, service, host, mine } = await setup(workspace);
    const work = service.addAccount({ adapterId: "claude-code", name: "Work" }).id;
    await host.checkConnection({ id: work });
    const job = service.createProject({ name: "Work tools" }).id;
    service.setProjectAccount({ projectId: job, adapterId: "claude-code", connectionId: work });
    const chat = service.createConversation({ projectId: job, title: "Bug", mode: "direct" }).id;
    service.chatWith({ conversationId: chat, connectionId: service.connectionFor({ adapterId: "claude-code", conversationId: chat }).id });
    await host.submit({ conversationId: chat, body: "First question" });
    await eventually(() => claude.work.calls.sent.length === 1, 5_000, "the work account was not asked");
    await answer(claude.work, "First answer");
    const before = db.get("SELECT connection_id FROM requests ORDER BY rowid DESC LIMIT 1").connection_id;
    service.setProjectAccount({ projectId: job, adapterId: "claude-code", connectionId: mine });
    assert.equal(db.get("SELECT connection_id FROM participants WHERE conversation_id = ? AND mode = 'direct' AND role = 'assistant'", chat).connection_id, mine);
    assert.equal(db.get("SELECT connection_id FROM requests ORDER BY rowid LIMIT 1").connection_id, before, "a request already made keeps its account");
    await host.submit({ conversationId: chat, body: "Second question" });
    await eventually(() => claude.usual.calls.sent.length === 1, 5_000, "the usual account was not asked");
    assert.deepEqual(claude.usual.lastRequest().input.filter((turn) => turn.role !== "app").map((turn) => [turn.role, turn.text]), [["user", "First question"], ["assistant", "First answer"], ["user", "Second question"]]);
    await answer(claude.usual, "Second answer");
    assert.equal(db.get("SELECT count(*) AS n FROM events WHERE type = 'project.account_chosen'").n, 2);
  }));

test("an account never stands in for another; a project kept apart waits; elsewhere another AI may stand in", () =>
  withWorkspace("h6-acc-limit", async (workspace) => {
    const { claude, chatgpt, service, host, mine, gpt } = await setup(workspace);
    const work = service.addAccount({ adapterId: "claude-code", name: "Work" }).id;
    await host.checkConnection({ id: work });
    const job = service.createProject({ name: "Work tools" }).id;
    service.setProjectAccount({ projectId: job, adapterId: "claude-code", connectionId: work });
    const inJob = service.createConversation({ projectId: job, title: "Bug", mode: "direct" }).id;
    service.chatWith({ conversationId: inJob, connectionId: work });
    const mineProject = service.createProject({ name: "Conclavier" }).id;
    const inMine = service.createConversation({ projectId: mineProject, title: "Idea", mode: "direct" }).id;
    service.chatWith({ conversationId: inMine, connectionId: mine });
    const later = (ms) => Date.parse(service.records.iso()) + ms;
    // Both Claude accounts at their limit.
    for (const [id, adapter] of [[work, claude.work.adapter], [mine, claude.usual.adapter]]) assert.equal(service.requests.recordLimits(id, adapter, [{ id: "five_hour", left: 0, resetsAt: later(3_600_000) }]).ok, true);
    const limits = service.requestLimits;
    // Kept apart: nobody stands in, not the usual account and not ChatGPT.
    assert.equal(service.requests.standInFor(inJob, limits), null);
    service.openConversation({ id: inJob });
    assert.deepEqual([service.view().current.standIn.order, service.view().current.standIn.apart], [[], true], "the right column offers nobody");
    service.openConversation({ id: inMine });
    assert.deepEqual(service.view().current.standIn.order.map((one) => one.name), ["ChatGPT"], "never the work account");
    // Allowed: ChatGPT may, never the other Claude account.
    service.setProjectAccount({ projectId: job, adapterId: "claude-code", connectionId: work, standIns: true });
    assert.equal(service.requests.standInFor(inJob, limits)?.connection.id, gpt);
    // In a project of the person's own, the work account never stands in for the usual one.
    assert.equal(service.requests.recordLimits(gpt, chatgpt.adapter, [{ id: "five_hour", left: 0, resetsAt: later(3_600_000) }]).ok, true);
    assert.equal(service.requests.standInFor(inMine, limits), null);
    // The note-taker follows the same rule.
    const book = service.requests;
    service.setProjectAccount({ projectId: job, adapterId: "claude-code", connectionId: work, standIns: false });
    assert.equal(book.mayPick(job, service.records.byId("connections", gpt), { id: "codex-chat" }), false);
    assert.equal(book.mayPick(job, service.records.byId("connections", work), claude.usual.adapter), true);
    assert.equal(book.mayPick(job, service.records.byId("connections", mine), claude.usual.adapter), false);
    assert.equal(book.mayPick(mineProject, service.records.byId("connections", work), claude.usual.adapter), false);
    assert.equal(book.mayPick(mineProject, service.records.byId("connections", gpt), { id: "codex-chat" }), true);
  }));

test("a new chat in a project kept apart starts with its own account alone; removing an account a project uses is refused, and its folder is left as it is", () =>
  withWorkspace("h6-acc-remove", async (workspace) => {
    const { db, service, host, home, mine } = await setup(workspace);
    const added = service.addAccount({ adapterId: "claude-code", name: "Work" });
    await host.checkConnection({ id: added.id });
    const job = service.createProject({ name: "Work tools" }).id;
    service.setProjectAccount({ projectId: job, adapterId: "claude-code", connectionId: added.id });
    // Two AIs are ready, and the last chat was a group chat, but this project
    // is kept apart: a direct chat with its Claude account.
    service.records.setSetting("last_mode", "group");
    const chat = service.createConversation({ projectId: job, title: "New" }).id;
    assert.equal(db.get("SELECT mode FROM conversations WHERE id = ?", chat).mode, "direct");
    assert.equal(db.get("SELECT connection_id FROM participants WHERE conversation_id = ? AND mode = 'direct' AND role = 'assistant'", chat).connection_id, added.id);
    // A group chat asked for there seats Claude on the project's account, never on Mine.
    const group = service.createConversation({ projectId: job, title: "Group", mode: "group" }).id;
    const claudeSeats = db.all("SELECT p.connection_id FROM participants p JOIN connections c ON c.id = p.connection_id WHERE p.conversation_id = ? AND p.removed_at IS NULL AND c.adapter = 'claude-code'", group).map((seat) => seat.connection_id);
    assert.ok(claudeSeats.length > 0 && claudeSeats.every((id) => id === added.id), JSON.stringify(claudeSeats));
    // A project of the person's own starts with the team, on the usual account.
    const own = service.createConversation({ projectId: service.createProject({ name: "Mine" }).id, title: "New" }).id;
    assert.equal(db.get("SELECT mode FROM conversations WHERE id = ?", own).mode, "orchestra");
    assert.ok(db.all("SELECT connection_id FROM participants WHERE conversation_id = ? AND mode = 'group' AND removed_at IS NULL", own).some((seat) => seat.connection_id === mine));
    // Claude Code's folder, as the person's sign-in left it.
    mkdirSync(added.folder, { recursive: true });
    writeFileSync(join(added.folder, "settings.json"), "{}");
    assert.throws(() => service.removeAccount({ connectionId: added.id }), /Work tools.*uses this account/);
    service.setProjectAccount({ projectId: job, adapterId: "claude-code", connectionId: mine });
    assert.deepEqual(service.removeAccount({ connectionId: added.id }), { ok: true, folder: added.folder });
    assert.deepEqual(readdirSync(added.folder), ["settings.json"], "the folder and what is in it are left as they are");
    assert.deepEqual(service.view().ais.filter((ai) => ai.label === "Claude").map((ai) => ai.account), [null]);
    assert.equal(service.accountsView()[0].accounts.length, 1);
    void home;
  }));

test("Claude Code is started with the account's folder, and the usual account with the person's own setting only", async () => {
  const seen = [];
  const adapter = createClaudeAdapter({
    directory: "C:\\hermesona-test\\claude-chat",
    find: () => "C:\\no\\claude.exe",
    env: { PATH: "C:\\Windows", SECRET_TOKEN: "x" },
    start: (options) => {
      seen.push(options.env);
      throw new Error("not started in a test");
    },
  });
  await adapter.check();
  await adapter.forAccount("C:\\Users\\you\\.claude-work").check();
  assert.equal(seen.length, 2);
  assert.equal(seen[0].CLAUDE_CONFIG_DIR, undefined);
  assert.equal(seen[1].CLAUDE_CONFIG_DIR, "C:\\Users\\you\\.claude-work");
  assert.equal(seen[1].SECRET_TOKEN, undefined, "nothing named like a token goes with it");
  assert.equal(adapter.forAccount("C:\\Users\\you\\.claude-work"), adapter.forAccount("C:\\Users\\you\\.claude-work"), "one adapter per folder");
  assert.equal(adapter.forAccount(null), adapter);
  assert.throws(() => adapter.forAccount("relative\\folder"), /absolute/);
  await adapter.close();
});
