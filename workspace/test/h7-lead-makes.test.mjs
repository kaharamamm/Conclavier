// The lead makes skills and tools (H7, D326, design/h7-lead-makes): a skill
// it suggests at any check, kept as the person's settings say and learned
// from their yeses like the other kinds, always with Undo; a skill it writes
// in a chat through the same kind; a program of tools it suggests, made in
// the person's project Your tools from the app's skeleton, and added only on
// the person's press.
//
// The AIs are the scripted stand-ins of the tests. Nothing reaches a provider.

import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createGit, findGit } from "../src/projects/git.mjs";
import { createCopies } from "../src/projects/copies.mjs";
import { join } from "node:path";
import test from "node:test";
import { CHANGES_LABEL, KINDS, readLine } from "../src/manage/kinds.mjs";
import { createRunEngine } from "../src/runs/engine.mjs";
import { SUGGEST_TOOL_TEXT, TOOLS_RUN_TEXT, checkRequestText, projectText, readCheck, readToolSuggestion, stepRequestText } from "../src/runs/plan.mjs";
import { SUGGESTIONS_PER_RUN } from "../src/skills/library.mjs";
import { SKELETON, codeOf, createYourTools, readDescribe, toolNamesOf } from "../src/tools/yours.mjs";
import { eventually } from "./support/codex.mjs";
import { withWorkspace } from "./support/helpers.mjs";
import { hostFor, scriptedAdapter, ticks } from "./support/scripted-adapter.mjs";

const fast = { flushMs: 0, checkpointMs: 0 };
const json = (value) => `\`\`\`json\n${JSON.stringify(value)}\n\`\`\``;
const line = (value) => JSON.stringify(value);

// ---- plain functions ----------------------------------------------------------------------------

test("a check may carry a skill at any check and a tool only with done, read strictly", () => {
  const notDone = readCheck(json({ accept: [1], redo: [], add: [], notes: [], done: false, suggest_skill: { name: "a-skill", when: "x", text: "y", why: "z" }, suggest_tool: { name: "score-table", does: "Reads logs.", why: "Done by hand three times." } }), 1);
  assert.equal(notDone.ok, true);
  assert.deepEqual(notDone.suggestion, { name: "a-skill", when: "x", text: "y", why: "z" }, "a skill is read at any check");
  assert.deepEqual(notDone.tool, { name: "score-table", does: "Reads logs.", why: "Done by hand three times." });
  for (const bad of [null, "x", [], { name: "Score Table", does: "a", why: "b" }, { name: "x", does: "a", why: "b" }, { name: "score-table", does: "", why: "b" }, { name: "score-table", does: "a" }, { name: "a".repeat(41), does: "a", why: "b" }]) assert.equal(readToolSuggestion(bad), null, JSON.stringify(bad));
  assert.equal(readToolSuggestion({ name: "Score-Table", does: "a", why: "b" }).name, "score-table");
});

test("the lead is told the approved words: a skill at any check, a tool outside Your tools, the run text inside it", () => {
  const text = checkRequestText({ goal: "g", doneWhen: "d", steps: [], round: 1, left: 3 });
  assert.match(text, /At any of your checks, when this run showed that one of the person's skills misses something/);
  assert.match(text, /it is kept as the person's settings say, and the person can undo it\./);
  assert.doesNotMatch(text, /Only together with "done": true/);
  assert.ok(text.includes(SUGGEST_TOOL_TEXT));
  assert.equal(SUGGEST_TOOL_TEXT, 'When this run did the same task by hand several times and a program of tools would do it in one call for every AI, you may suggest one: "suggest_tool": {"name": "short-name", "does": "what its tools do, in one sentence", "why": "what this run showed"}. The person decides whether it is made.');
  assert.equal(TOOLS_RUN_TEXT, "This run makes a program of tools for the person. Write it in tools/<name>/server.mjs of this copy, from the app's skeleton tools/skeleton.mjs: plain Node, no packages, each tool with a name, one sentence of what it does, its inputs, and whether it only reads. Add tools/<name>/test.mjs, which calls every tool; the project's check runs it. Do not reach the network or files outside what a tool is given. The person reads the code and decides whether to add it.");
  const tools = { name: "Your tools", check: "node --test", checkDir: "", rules: { bring: "me" }, tools: true };
  assert.ok(projectText(tools).includes(TOOLS_RUN_TEXT));
  assert.ok(!projectText({ ...tools, tools: undefined }).includes(TOOLS_RUN_TEXT));
  assert.ok(!checkRequestText({ goal: "g", doneWhen: "d", steps: [], round: 1, left: 3, project: tools }).includes(SUGGEST_TOOL_TEXT), "Your tools is not offered a tool of its own");
  const step = stepRequestText({ goal: "g", lead: "Claude", step: { n: 1, task: "Write it" }, total: 1, inputs: [], project: tools });
  assert.equal(step.split(TOOLS_RUN_TEXT).length, 2, "a step in Your tools is told once");
});

test("keep_skill is a kind that learns, and its two forms are read as the person's lines", () => {
  assert.deepEqual([KINDS.keep_skill.start, KINDS.keep_skill.fixed ?? null], ["asks", null]);
  assert.deepEqual(readLine(line({ do: "add_skill", name: "solver-comparison", when: "Comparing two solvers", text: "Fifty cases." })).args, { name: "solver-comparison", when: "Comparing two solvers", text: "Fifty cases." });
  assert.ok(readLine(line({ do: "add_to_skill", skill: "prj_AAAAAAAAAAAA", add: "x" })).bad, "a skill is named by a skill id");
  assert.ok(readLine(line({ do: "add_skill", name: "x", when: "y", text: "z".repeat(12_001) })).bad);
});

test("the skeleton answers as a program of tools, describes itself, and starts nothing when imported", () =>
  withWorkspace("h7-makes-skeleton", async (workspace) => {
  const root = join(workspace.dir, "your-tools");
  mkdirSync(join(root, "tools", "demo"), { recursive: true });
  writeFileSync(join(root, "tools", "skeleton.mjs"), SKELETON);
  writeFileSync(join(root, "tools", "demo", "server.mjs"), `import { serve } from "../skeleton.mjs";\nexport default serve(import.meta.url, { name: "demo", tools: [{ name: "add", description: "Adds two numbers.", readOnly: true, input: { a: { type: "number" }, b: { type: "number" } }, required: ["a", "b"], run: async ({ a, b }) => ({ sum: a + b }) }, { name: "boom", description: "Fails.", run: async () => { throw new Error("no"); } }] });\n`);
  const server = join(root, "tools", "demo", "server.mjs");
  const described = readDescribe(execFileSync(process.execPath, [server, "--describe"], { encoding: "utf8" }));
  assert.deepEqual(described, { ok: true, tools: [{ name: "add", description: "Adds two numbers.", readOnly: true, input: ["a", "b"] }, { name: "boom", description: "Fails.", readOnly: false, input: [] }] });
  const asked = [
    { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18" } },
    { jsonrpc: "2.0", method: "notifications/initialized" },
    { jsonrpc: "2.0", id: 2, method: "tools/list" },
    { jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "add", arguments: { a: 2, b: 3 } } },
    { jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "boom", arguments: {} } },
    { jsonrpc: "2.0", id: 5, method: "nothing" },
  ];
  const out = spawnSync(process.execPath, [server], { input: `${asked.map((one) => JSON.stringify(one)).join("\n")}\n`, encoding: "utf8", timeout: 10_000 });
  const answers = out.stdout.trim().split("\n").map((one) => JSON.parse(one)).sort((a, b) => a.id - b.id);
  assert.deepEqual(answers.map((one) => one.id), [1, 2, 3, 4, 5], "a notification gets no answer");
  assert.equal(answers[0].result.serverInfo.name, "demo");
  assert.deepEqual(answers[1].result.tools.map((tool) => [tool.name, tool.annotations.readOnlyHint, tool.inputSchema.required ?? null]), [["add", true, ["a", "b"]], ["boom", false, null]]);
  assert.deepEqual(JSON.parse(answers[2].result.content[0].text), { sum: 5 });
  assert.deepEqual([answers[3].result.isError, answers[3].result.content[0].text], [true, "no"]);
  assert.equal(answers[4].error.code, -32601);
  // Imported, as by its test, it starts nothing and calls a tool directly.
  const imported = spawnSync(process.execPath, ["--input-type=module", "-e", `const m = await import(${JSON.stringify(`file:///${server.replace(/\\/g, "/")}`)}); console.log(JSON.stringify(await m.default.call("add", { a: 1, b: 1 })));`], { encoding: "utf8", timeout: 10_000 });
  assert.equal(imported.stdout.trim(), '{"sum":2}');
  assert.deepEqual(codeOf(root, "demo").lines > 0, true);
  assert.equal(codeOf(root, "../demo"), null);
  assert.deepEqual(toolNamesOf([{ path: "tools/demo/server.mjs" }, { path: "tools/demo/test.mjs" }, { path: "tools/skeleton.mjs" }, { path: "README.md" }, { path: "tools/Bad Name/x" }]), ["demo"]);
  assert.deepEqual(readDescribe("noise\nnot json"), { ok: false, why: "The program did not say what tools it has." });
  }));

// ---- skills, kept as the person's settings say ------------------------------------------------------

const AIS = [
  { id: "claude-code", label: "Claude", provider: "Anthropic" },
  { id: "antigravity", label: "Gemini", provider: "Google" },
];

async function runSetup(workspace) {
  const scripted = Object.fromEntries(AIS.map((ai) => [ai.label, scriptedAdapter({ id: ai.id, label: `${ai.label} stand-in`, providers: [ai.provider.toLowerCase()], routes: ["subscription"], describes: { label: ai.label, provider: ai.provider, route: "subscription" } })]));
  const { db, service } = workspace.open({ adapters: Object.values(scripted).map((one) => one.adapter), requestLimits: fast, skillsHome: join(workspace.dir, "no-skills") });
  const { host } = hostFor(service);
  for (const ai of AIS) {
    const { id } = service.connectionFor({ adapterId: ai.id });
    assert.equal((await host.checkConnection({ id })).ok, true);
  }
  service.skills.create({ name: "solver-check", description: "Comparing two solvers", body: "Compare them." });
  const projectId = service.createProject({ name: "Contest" }).id;
  const conversationId = service.createConversation({ projectId, title: "Goal" }).id;
  const runs = createRunEngine({ db, records: service.records, book: service.requests, host, policyOf: () => service.leadPolicy(), root: join(workspace.dir, "runs"), forbidden: [], skills: service.skills, instance: host.instance });
  const answered = {};
  const answer = async (name, text) => {
    const one = scripted[name];
    const n = (answered[name] ?? 0) + 1;
    await eventually(() => one.calls.sent.length >= n, 5_000, `${name} was not asked (${n})`);
    answered[name] = n;
    one.acknowledge();
    one.content(text);
    one.complete();
    await ticks(20);
  };
  const runRow = () => db.get("SELECT * FROM runs WHERE origin = 'local' ORDER BY rowid DESC LIMIT 1");
  // One run whose lead suggests at its first check (not done) and again when done.
  const goal = async ({ first = null, last = null, tool = null }) => {
    const started = await runs.submit({ conversationId, body: "Compare the two solvers." });
    assert.equal(started.ok, true, started.message);
    await answer("Claude", json({ goal: "Compare", done_when: "Compared", steps: [{ to: "Gemini", task: "Compare them", tools: [], after: [] }] }));
    await answer("Gemini", "Done.");
    await answer("Claude", json({ accept: [1], redo: [], add: [{ to: "Gemini", task: "Check again", tools: [], after: [] }], notes: [], done: false, ...(first ? { suggest_skill: first } : {}) }));
    await answer("Gemini", "Checked.");
    await answer("Claude", json({ accept: [2], redo: [], add: [], notes: [], done: true, ...(last ? { suggest_skill: last } : {}), ...(tool ? { suggest_tool: tool } : {}) }));
    await answer("Claude", "Compared.");
    await eventually(() => runRow().status === "completed", 5_000, "the run did not end");
    return runRow();
  };
  return { scripted, db, service, runs, conversationId, answer, runRow, goal };
}

test("a skill suggested at a check that is not done waits at once; three keeps in a row and the lead keeps them itself, with Undo", () =>
  withWorkspace("h7-makes-skills", async (workspace) => {
    const { db, service, goal } = await runSetup(workspace);
    const skill = () => service.skills.list().find((one) => one.name === "solver-check");
    const keptRows = [];
    for (let n = 1; n <= 3; n += 1) {
      const run = await goal({ first: { skill: "solver-check", add: `Rule ${n}.`, why: `Seen ${n}.` } });
      const row = db.get("SELECT * FROM skill_suggestions WHERE run_id = ?", run.id);
      assert.equal(row.state, "waiting", "at a check that is not done, it waits for the person");
      assert.equal(service.manage.trustView().find((kind) => kind.kind === "keep_skill").state, "asks");
      assert.equal(service.skills.keep({ id: row.id }).ok, true);
      keptRows.push(row.id);
    }
    const trust = service.manage.trustView().find((kind) => kind.kind === "keep_skill");
    assert.equal(trust.state, "does", "three yeses in a row: it keeps them itself");
    assert.equal(db.get("SELECT count(*) AS n FROM events WHERE type = 'lead.learnt'").n, 1);
    assert.equal(skill().version, 4);
    // Now kept by itself, shown with Undo.
    const fourth = await goal({ first: { skill: "solver-check", add: "Rule 4.", why: "Seen 4." } });
    const kept = db.get("SELECT * FROM skill_suggestions WHERE run_id = ?", fourth.id);
    assert.deepEqual([kept.state, kept.how, kept.kept_version], ["kept", "itself", 5]);
    assert.equal(skill().version, 5);
    const shown = service.view().current.runs.at(-1).suggestions[0];
    assert.deepEqual([shown.how, shown.undoable], ["itself", true]);
    // Undo: the version before the newest again, and the lead asks again.
    assert.equal(service.skills.undoKept({ id: kept.id }).ok, true);
    assert.equal(service.skills.detail({ id: skill().id }).body.includes("Rule 4."), false);
    assert.equal(db.get("SELECT state FROM skill_suggestions WHERE id = ?", kept.id).state, "undone");
    assert.equal(service.manage.trustView().find((kind) => kind.kind === "keep_skill").state, "asks", "an undo: it asks again");
    assert.equal(service.skills.undoKept({ id: kept.id }).code, "not_kept");
    // An earlier keep, the skill changed since: left as it is.
    assert.equal(service.skills.undoKept({ id: keptRows[0] }).code, "changed_since");
    // A No resets the yeses too.
    const fifth = await goal({ first: { skill: "solver-check", add: "Rule 5.", why: "Seen 5." } });
    const waiting = db.get("SELECT * FROM skill_suggestions WHERE run_id = ?", fifth.id);
    assert.equal(service.skills.keep({ id: waiting.id }).ok, true);
    assert.equal(service.manage.trustView().find((kind) => kind.kind === "keep_skill").yeses, 1);
  }));

test("at most three suggestions are kept in one run, and a pinned kind always asks", () =>
  withWorkspace("h7-makes-limit", async (workspace) => {
    const { db, service, runs, conversationId, answer, runRow } = await runSetup(workspace);
    service.manage.setPin({ kind: "keep_skill", pin: "ask" });
    const started = await runs.submit({ conversationId, body: "Many checks." });
    assert.equal(started.ok, true);
    await answer("Claude", json({ goal: "Many", done_when: "Done", steps: [{ to: "Gemini", task: "One", tools: [], after: [] }] }));
    for (let n = 1; n <= 4; n += 1) {
      await answer("Gemini", `Done ${n}.`);
      const done = n === 4;
      await answer("Claude", json({ accept: [n], redo: [], add: done ? [] : [{ to: "Gemini", task: `Step ${n + 1}`, tools: [], after: [] }], notes: [], done, suggest_skill: { name: `skill-${n}`, when: "When.", text: `Text ${n}.`, why: "Why." } }));
    }
    await answer("Claude", "All done.");
    await eventually(() => runRow().status === "completed", 5_000, "the run did not end");
    assert.equal(SUGGESTIONS_PER_RUN, 3);
    assert.deepEqual(db.all("SELECT name, state FROM skill_suggestions ORDER BY created_at, rowid").map((row) => [row.name, row.state]), [["skill-1", "waiting"], ["skill-2", "waiting"], ["skill-3", "waiting"]]);
    assert.match(db.get("SELECT summary FROM events WHERE type = 'skill.suggestion_refused'").summary, /at most 3 suggestions are kept in one run/);
  }));

test("in a chat the lead writes a skill through the same kind: asked, kept on the person's yes, undone back", () =>
  withWorkspace("h7-makes-chat", async (workspace) => {
    const claude = scriptedAdapter({ id: "ai-claude", label: "Claude stand-in", providers: ["anthropic"], routes: ["subscription"], describes: { label: "Claude", provider: "Anthropic", route: "subscription" } });
    const { db, service } = workspace.open({ adapters: [claude.adapter], requestLimits: fast, skillsHome: join(workspace.dir, "no-skills") });
    const { host } = hostFor(service);
    const conversationId = service.createConversation({ title: "Talk", mode: "direct" }).id;
    const { id } = service.connectionFor({ adapterId: "ai-claude" });
    assert.equal((await host.checkConnection({ id })).ok, true);
    assert.equal(service.chatWith({ conversationId, connectionId: id }).ok, true);
    const existing = service.skills.create({ name: "solver-check", description: "Comparing two solvers", body: "Compare them." });
    const say = async (body, reply) => {
      const sent = await host.submit({ conversationId, body });
      assert.equal(sent.ok, true, sent.message);
      await eventually(() => claude.calls.sent.length >= 1, 5_000, "Claude was not asked");
      const input = JSON.stringify(claude.lastRequest());
      claude.acknowledge();
      claude.content(reply);
      claude.complete();
      await ticks(20);
      const requestId = db.get("SELECT id FROM requests ORDER BY rowid DESC LIMIT 1").id;
      await service.manage.afterRequest(requestId);
      const replyId = db.get("SELECT reply_message_id AS id FROM requests WHERE id = ?", requestId).id;
      return { input, card: service.manage.ofMessage(replyId) };
    };
    const first = await say("Remember how we compare solvers as a skill.", `Here it is.\n\n${CHANGES_LABEL}\n${line({ do: "add_skill", name: "solver-comparison", when: "Comparing two versions of a contest solver", text: "Fifty cases; inside the judge's noise it is a tie." })}\n${line({ do: "add_to_skill", skill: existing.id, add: "Also read the judge's log." })}\n${line({ do: "add_skill", name: "keys", when: "Using a key", text: "Read the api key from the settings." })}`);
    assert.match(first.input, /\{\\"do\\":\\"add_skill\\",\\"name\\":\\"<a-new-name>\\"/, "the lead is told the form");
    assert.deepEqual(first.card.items.map((item) => item.state), ["asking", "asking", "refused"]);
    assert.match(first.card.items[2].why ?? first.card.items[2].words, /tools, keys, money|not kept/);
    assert.equal(service.skills.list().some((one) => one.name === "solver-comparison"), false, "nothing is kept before the yes");
    assert.equal((await service.manage.answer({ changeId: first.card.items[0].id, yes: true })).ok, true);
    assert.equal((await service.manage.answer({ changeId: first.card.items[1].id, yes: true })).ok, true);
    const made = service.skills.list().find((one) => one.name === "solver-comparison");
    assert.equal(service.skills.detail({ id: made.id }).body, "Fifty cases; inside the judge's noise it is a tie.");
    assert.equal(service.skills.detail({ id: existing.id }).version, 2);
    // Undo, from the chat's card: the new skill removed, the change gone back.
    assert.equal((await service.manage.undo({ changeId: first.card.items[0].id })).ok, true);
    assert.equal((await service.manage.undo({ changeId: first.card.items[1].id })).ok, true);
    assert.equal(service.skills.list().some((one) => one.name === "solver-comparison"), false);
    assert.equal(service.skills.detail({ id: existing.id }).body.includes("judge's log"), false);
    assert.equal(db.get("SELECT count(*) AS n FROM skill_suggestions WHERE state = 'undone'").n, 2);
  }));

// ---- a program of tools ----------------------------------------------------------------------------

test("a tool the lead suggests when done waits for Make it, which opens a Team Lead chat in Your tools with the goal in its box", () =>
  withWorkspace("h7-makes-tool", async (workspace) => {
    const { db, service, goal } = await runSetup(workspace);
    const run = await goal({ tool: { name: "score-table", does: "Reads the judge's logs and returns the score table.", why: "Three steps read the logs by hand." } });
    const row = db.get("SELECT * FROM tool_suggestions WHERE run_id = ?", run.id);
    assert.deepEqual([row.name, row.state, row.by_label], ["score-table", "waiting", "Claude"]);
    assert.deepEqual(service.view().current.runs.at(-1).toolSuggestion.state, "waiting");
    // A stand-in of the window's part: the project and its folder are the window's.
    const ensured = [];
    service.useYourTools({
      ensure: async ({ createProject }) => {
        const projectId = createProject({ name: "Your tools", select: false }).id;
        ensured.push(projectId);
        return { ok: true, projectId };
      },
      projectId: () => ensured[0] ?? null,
      madeOf: () => null,
    });
    const made = await service.makeTool({ suggestionId: row.id });
    assert.equal(made.ok, true, made.message);
    const chat = db.get("SELECT * FROM conversations WHERE id = ?", made.conversationId);
    assert.deepEqual([chat.project_id, chat.mode, chat.title], [ensured[0], "orchestra", "Make score-table"]);
    assert.match(db.get("SELECT body FROM drafts WHERE conversation_id = ?", chat.id).body, /^Make a program of tools, score-table: Reads the judge's logs/);
    assert.equal(db.get("SELECT count(*) AS n FROM messages WHERE conversation_id = ?", chat.id).n, 0, "nothing is sent");
    assert.equal((await service.makeTool({ suggestionId: row.id })).code, "already_decided");
    // Not now is never suggested again, by name.
    const again = await goal({ tool: { name: "other-tool", does: "Does.", why: "Why." } });
    const other = db.get("SELECT * FROM tool_suggestions WHERE run_id = ?", again.id);
    assert.equal(service.dismissToolSuggestion({ suggestionId: other.id }).changed, true);
    const third = await goal({ tool: { name: "other-tool", does: "Does.", why: "Why." } });
    assert.equal(db.get("SELECT count(*) AS n FROM tool_suggestions WHERE run_id = ?", third.id).n, 0);
  }));

test("Add it brings the run in and adds the program; a later version is looked at again and its changed tools stay off", () =>
  withWorkspace("h7-makes-add", async (workspace) => {
  const brought = [];
  const peeked = [];
  const checked = [];
  const rows = new Map();
  const events = [];
  const db = {
    version: 29,
    get: (sql, ...args) => (sql.includes("FROM made_tools WHERE name") ? (rows.get(args[0]) ?? null) : sql.includes("FROM programs") ? { id: "prg_AAAAAAAAAAAA" } : null),
    run: (sql, ...args) => {
      if (sql.startsWith("INSERT INTO made_tools")) rows.set(args[0], { name: args[0], program_id: args[1], version: args[2], run_id: args[3] });
      else rows.set(args[5], { ...rows.get(args[5]), program_id: args[0], version: args[1], run_id: args[2] });
    },
  };
  const records = { tx: (work) => work(), iso: () => "2026-12-21T00:00:00.000Z", event: (one) => events.push(one), setting: () => null, setSetting: () => {} };
  const folder = join(workspace.dir, "your-tools");
  mkdirSync(join(folder, "tools", "score-table"), { recursive: true });
  writeFileSync(join(folder, "tools", "score-table", "server.mjs"), "// code\n");
  let state = "ready";
  const copies = {
    copyOfRun: () => ({ id: "cop_AAAAAAAAAAAA", project_id: "prj_AAAAAAAAAAAA", state, brought_commit: state === "brought" ? "abc" : null }),
    folderOf: () => ({ path: folder }),
    isTools: () => true,
    bringIn: async ({ message }) => {
      brought.push(message);
      state = "brought";
      return { ok: true };
    },
  };
  const programs = {
    preview: async (given) => {
      peeked.push(given);
      return { ok: true, made: { id: "prg_AAAAAAAAAAAA" } };
    },
    add: () => ({ ok: true, id: "prg_AAAAAAAAAAAA" }),
    check: async ({ id }) => {
      checked.push(id);
      return { ok: true };
    },
  };
  const tools = createYourTools({ db, records, git: null, folder, copies, programs });
  await assert.rejects(() => tools.add({ runId: "run_AAAAAAAAAAAA", name: "../x" }, {}), /not a program's name/);
  const first = await tools.add({ runId: "run_AAAAAAAAAAAA", name: "score-table" }, {});
  assert.deepEqual([first.ok, first.version], [true, 1]);
  assert.deepEqual(brought, ["Your tools: score-table"]);
  assert.deepEqual(peeked.map((one) => [one.name, one.line, one.folder.cwd]), [["score-table", "node tools/score-table/server.mjs", folder]]);
  assert.equal(tools.madeOf("prg_AAAAAAAAAAAA")?.version ?? rows.get("score-table").version, 1);
  // A second run: brought in, and the program looked at again, not added twice.
  state = "ready";
  const second = await tools.add({ runId: "run_BBBBBBBBBBBB", name: "score-table" }, {});
  assert.deepEqual([second.ok, second.version, peeked.length, checked], [true, 2, 1, ["prg_AAAAAAAAAAAA"]]);
  assert.match(events.at(-1).summary, /A tool that is new or changed is off until you look at it\./);
  // A copy that was thrown away adds nothing.
  state = "removed";
  assert.equal((await tools.add({ runId: "run_CCCCCCCCCCCC", name: "score-table" }, {})).code, "gone");
  }));

test("Your tools is made once: a repository with the skeleton, linked with node --test as its check, brought in only by the person", { skip: findGit() ? false : "git is not installed here" }, () =>
  withWorkspace("h7-makes-folder", async (workspace) => {
    const { db, service } = workspace.open({ requestLimits: fast });
    const { git } = createGit();
    const folder = join(workspace.dir, "data", "your-tools");
    const copies = createCopies({ db, records: service.records, git, root: join(workspace.dir, "data", "copies"), forbidden: [join(workspace.dir, "data")], tools: folder });
    service.useCopies(copies);
    const tools = createYourTools({ db, records: service.records, git, folder, copies, programs: {} });
    const first = await tools.ensure({ createProject: service.createProject });
    assert.equal(first.ok, true, first.message);
    assert.equal(first.made, true);
    assert.equal(readFileSync(join(folder, "tools", "skeleton.mjs"), "utf8"), SKELETON);
    const row = copies.folderOf(first.projectId);
    assert.deepEqual([row.check_command, row.bring, copies.isTools(row), copies.isSelf(row)], ["node --test", "me", true, false]);
    assert.equal((await git(["log", "--format=%s"], { cwd: folder })).out.trim(), "Your tools: the app's skeleton");
    const again = await tools.ensure({ createProject: service.createProject });
    assert.deepEqual([again.ok, again.projectId, again.made], [true, first.projectId, false]);
    assert.equal(db.get("SELECT count(*) AS n FROM projects WHERE name = 'Your tools'").n, 1);
    // Any other folder of the app's data is still refused as a project.
    const other = join(workspace.dir, "data", "elsewhere");
    mkdirSync(other, { recursive: true });
    const refused = await copies.link({ projectId: service.createProject({ name: "Other" }).id, path: other });
    assert.equal(refused.ok, false);
  }));
