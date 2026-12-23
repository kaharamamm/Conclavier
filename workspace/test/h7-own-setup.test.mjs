// H7, bringing in the person's own setup (D304, D305): each AI's own rules
// file, skills, plugins and servers used live; a plugin or server only after
// the person's yes; every tool of theirs asked of this app first.

import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createChatTools } from "../src/chat/tools.mjs";
import { claudeArguments, claudeEnvironment } from "../src/claude/program.ts";
import { refusalOfStart } from "../src/claude/protocol.ts";
import { questionOf } from "../src/claude/tools.ts";
import { DEFAULT_POLICY } from "../src/runs/policy.mjs";
import { codexSections, codexServerCommands, onlyReads, POINTED_RULES_HEAD, pointsTo, readOwnSetup, readSkillFile, rulesHandedOf, rulesTextOf, serverOfTool, skillsOf, toolPrefixOf } from "../src/setup/own.mjs";
import { chatSystemText, OWN_RULES_HEAD, OWN_SETUP_TEXT, workOf } from "../src/chat/transcript.ts";
import { mcpAnswer, READ_SKILL, toolNames } from "../src/claude/tools.ts";
import { relayWanted, withoutRelayed } from "../src/relay/wanted.ts";
import { withWorkspace } from "./support/helpers.mjs";

const scratch = (label) => mkdtempSync(join(tmpdir(), `hermesona-own-${label}-`));

// A home folder with a little of each AI's setup, made up for the test.
function fakeHome() {
  const home = scratch("home");
  mkdirSync(join(home, ".claude", "skills", "a-skill"), { recursive: true });
  mkdirSync(join(home, ".claude", "skills", "b-skill"), { recursive: true });
  mkdirSync(join(home, ".claude", "plugins"), { recursive: true });
  writeFileSync(join(home, ".claude", "CLAUDE.md"), "# Rules\n\nOne rule.\nTwo rules.\n");
  writeFileSync(join(home, ".claude", "settings.json"), JSON.stringify({ enabledPlugins: { "tidy@market": true, "gone@market": false }, permissions: { allow: ["Read(//c/**)"] } }));
  writeFileSync(join(home, ".claude", "plugins", "installed_plugins.json"), JSON.stringify({ plugins: { "tidy@market": [{}], "gone@market": [{}] } }));
  writeFileSync(join(home, ".claude.json"), JSON.stringify({ mcpServers: { "lore-forge": { command: "x", env: { SECRET_KEY: "never read" } }, tripo: { url: "https://example.invalid" } } }));
  mkdirSync(join(home, ".codex", "skills", "horror-writing"), { recursive: true });
  writeFileSync(join(home, ".codex", "AGENTS.md"), "Be brief.\n");
  writeFileSync(join(home, ".codex", "config.toml"), ['model = "x"', '[plugins."pdf@runtime"]', "enabled = true", '[plugins."off@runtime"]', "enabled = false", "[mcp_servers.lore-forge]", 'command = "x"', "[mcp_servers.lore-forge.env]", 'TOKEN = "never read"'].join("\n"));
  mkdirSync(join(home, ".gemini"), { recursive: true });
  writeFileSync(join(home, ".gemini", "GEMINI.md"), "Hello.\n");
  // Skills of Codex: one of the person's, one with a secret-looking line, and one of a plugin.
  writeFileSync(join(home, ".codex", "skills", "horror-writing", "SKILL.md"), "---\nname: horror-writing\ndescription: Dread, not gore.\n---\nWrite slowly.\n");
  mkdirSync(join(home, ".codex", "skills", "horror-writing", "references"), { recursive: true });
  writeFileSync(join(home, ".codex", "skills", "horror-writing", "references", "style.md"), "Short sentences.\n");
  mkdirSync(join(home, ".codex", "skills", "leaky"), { recursive: true });
  writeFileSync(join(home, ".codex", "skills", "leaky", "SKILL.md"), "---\nname: leaky\n---\napi_key = sk-abcdefghijklmnopqrstuvwxyz123456\n");
  for (const version of ["1.0.0", "1.2.0"]) {
    mkdirSync(join(home, ".codex", "plugins", "cache", "runtime", "pdf", version, "skills", "pdf"), { recursive: true });
    writeFileSync(join(home, ".codex", "plugins", "cache", "runtime", "pdf", version, "skills", "pdf", "SKILL.md"), `---\nname: pdf\ndescription: PDFs, ${version}.\n---\nRead PDFs.\n`);
  }
  return home;
}

test("each AI's own setup is read by name and count only", () => {
  const found = readOwnSetup(fakeHome());
  assert.deepEqual(found.claude, { found: true, rules: 3, skills: 2, plugins: ["tidy@market"], servers: ["lore-forge", "tripo"], connectors: "account" });
  assert.deepEqual(found.codex, { found: true, rules: 1, skills: 2, plugins: ["pdf@runtime"], servers: ["lore-forge"], connectors: "account" });
  assert.deepEqual(found.gemini, { found: true, rules: 1, skills: 0, plugins: [], servers: [], connectors: "none" });
  assert.doesNotMatch(JSON.stringify(found), /never read|example\.invalid|Read\(/, "no setting, address, key or rule of theirs is read");
  assert.deepEqual(readOwnSetup(scratch("empty")).claude.found, false);
  assert.deepEqual(codexSections('[plugins."a@b"]\n[mcp_servers."c d"]\n[plugins.e]\nenabled = false'), { plugins: ["a@b"], servers: ["c d"] });
});

test("a plugin or server waits for the person's yes; one yes covers every AI that has it; each press is in the ledger", async () => {
  await withWorkspace("own-setup", async (workspace) => {
    const { service, db } = workspace.open({ ownHome: fakeHome() });
    const book = service.ownSetup();
    const limits = book.claudeLimits();
    assert.deepEqual(limits.deny, ["mcp__lore-forge", "mcp__tripo"], "servers without a yes are off by name");
    assert.deepEqual(limits.plugins, { "tidy@market": false }, "and plugins too");
    assert.deepEqual(limits.ask, []);
    const lore = book.page().items.find((item) => item.name === "lore-forge");
    assert.deepEqual(lore.ais, ["claude", "codex"], "one item for the same server of two AIs");
    assert.equal(book.page().waiting, 4);
    book.decide({ id: lore.id, state: "on" });
    assert.deepEqual(book.claudeLimits().ask, ["mcp__lore-forge"], "a server with a yes is still asked about");
    assert.deepEqual(book.claudeLimits().deny, ["mcp__tripo"]);
    assert.equal(book.serverState("codex", "lore-forge"), "on", "the yes counts for ChatGPT too");
    assert.equal(book.serverState("claude", "claude_ai_Gmail"), "waiting", "a server never seen before waits");
    assert.equal(book.page().items.find((item) => item.name === "claude_ai_Gmail").label, "claude.ai Gmail");
    assert.equal(book.claudeLoaded([{ name: "data", source: "data@synced" }, { name: "x", source: "x@builtin" }]), true, "a plugin synced from the account is on record once seen");
    assert.equal(book.claudeLoaded([{ name: "data", source: "data@synced" }]), false);
    assert.deepEqual(book.claudeLimits().plugins, { "data@synced": false, "tidy@market": false });
    assert.throws(() => book.decide({ id: lore.id, state: "maybe" }), /not a choice/);
    const events = db.all("SELECT type, summary FROM events WHERE type LIKE 'own_setup.%' ORDER BY rowid");
    assert.equal(events.filter((event) => event.type === "own_setup.seen").length, 6);
    assert.match(events.find((event) => event.type === "own_setup.decided").summary, /You said yes to your server lore-forge: Claude and ChatGPT may use it/);
  });
});

test("Claude Code with the person's own setup: their settings, minus what has no yes, every tool asked first, no memory of its own", () => {
  const own = { deny: ["mcp__tripo"], ask: ["mcp__lore-forge"], plugins: { "tidy@market": false } };
  const args = claudeArguments({ tools: ["Read"], own });
  for (const bare of ["--safe-mode", "--restricted", "--strict-mcp-config", "--disable-slash-commands"]) assert.ok(!args.includes(bare), `${bare} is left out`);
  assert.equal(args[args.indexOf("--setting-sources") + 1], "user", "the person's own settings, not a project's");
  assert.equal(args[args.indexOf("--permission-mode") + 1], "manual");
  assert.equal(args[args.indexOf("--permission-prompt-tool") + 1], "stdio");
  assert.equal(args[args.indexOf("--tools") + 1], "Read,Skill", "their skills can be used");
  const settings = JSON.parse(args[args.indexOf("--settings") + 1]);
  assert.deepEqual(settings, { permissions: { ask: ["Read", "Skill", "mcp__lore-forge"], deny: ["mcp__tripo"] }, enabledPlugins: { "tidy@market": false }, autoMemoryEnabled: false });
  const bare = claudeArguments({ tools: [] });
  assert.ok(bare.includes("--safe-mode") && bare.includes("--strict-mcp-config"), "without it, bare as before");
  assert.throws(() => claudeArguments({ tools: [], own: { deny: ["Bash"], ask: [], plugins: {} } }), /own setup/);
  assert.throws(() => claudeArguments({ tools: [], own: { deny: [], ask: [], plugins: { "x@y": true } } }), /own setup/);
  assert.equal(claudeEnvironment({ PATH: "p" }, { own: true }).CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC, undefined, "it may sync the account's plugins");
  assert.equal(claudeEnvironment({ PATH: "p" }).CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC, "1");
});

test("a start with the person's own setup is refused if a built-in tool or a server without a yes shows up", () => {
  const own = { deny: ["mcp__tripo"] };
  const start = (tools) => ({ type: "system", subtype: "init", apiKeySource: "none", permissionMode: "default", tools, mcp_servers: [{ name: "lore-forge", status: "connected" }, { name: "tripo", status: "connected" }] });
  assert.equal(refusalOfStart(start(["Read", "Skill", "mcp__lore-forge__list_books", "mcp__plugin_tidy_x__y"]), ["Read", "Skill"], own), null, "their servers and plugins may be listed");
  assert.equal(refusalOfStart(start(["Read", "Skill", "mcp__tripo__make"]), ["Read", "Skill"], own)?.code, "unexpected_start", "a server kept off is not there");
  assert.equal(refusalOfStart(start(["Read", "Skill", "Bash"]), ["Read", "Skill"], own)?.code, "unexpected_start", "nor a built-in tool not given");
  assert.equal(refusalOfStart({ ...start(["Read", "Skill"]), apiKeySource: "user" }, ["Read", "Skill"], own)?.code, "api_key");
});

test("a tool of the person's servers: refused without a yes, run when it only reads, asked on a card otherwise", async () => {
  assert.deepEqual(questionOf("mcp__tripo__tripo_text_to_model", { prompt: "a cat" }, "C:/f"), { kind: "own_tool", server: "tripo", tool: "tripo_text_to_model", label: "Used tripo_text_to_model of tripo", sends: '{\n  "prompt": "a cat"\n}' });
  assert.equal(questionOf("Skill", { skill: "horror-writing" }, "C:/f").kind, "skill");
  assert.deepEqual(serverOfTool("mcp__lore-forge__list_books"), { server: "lore-forge", tool: "list_books" });
  assert.equal(toolPrefixOf("claude.ai Gmail"), "claude_ai_Gmail");
  for (const reads of ["list_books", "get_scene_info", "search_assets", "look", "lore_forge_guide", "tripo_get_model_task"]) assert.ok(onlyReads(reads), `${reads} only reads`);
  for (const changes of ["execute_blender_code", "generate_3d", "tripo_text_to_model", "save_entries", "get_and_delete", "send_message"]) assert.ok(!onlyReads(changes), `${changes} asks`);

  const states = { tripo: "on", "lore-forge": "on", gmail: "waiting", slack: "off" };
  const asked = [];
  let answer = { allow: true };
  const tools = createChatTools({
    root: scratch("chats"),
    policyOf: () => ({ ...DEFAULT_POLICY }),
    ownSetup: { serverState: (ai, server) => states[server] ?? "waiting" },
    asks: { ask: async (question) => (asked.push(question), answer), withdraw: () => {} },
  });
  const work = tools.workFor("cnv_aaaaaaaaaaaa", "claude-code");
  const hooks = tools.hooksFor({ package: { work }, adapter: { id: "claude-code" }, requestId: "req_aaaaaaaaaaaa", request: { id: "req_aaaaaaaaaaaa", conversation_id: "cnv_aaaaaaaaaaaa" } });
  const own = (tool, input = {}) => hooks.permit(questionOf(tool, input, work.folder));
  assert.equal((await own("mcp__gmail__send")).allow, false, "waiting for the person's yes");
  assert.match((await own("mcp__gmail__send")).why, /Settings › Your setup/);
  assert.match((await own("mcp__slack__post")).why, /keeps that server off/);
  assert.equal((await own("mcp__lore-forge__list_books")).allow, true, "a tool that only reads runs");
  assert.equal(asked.length, 0);
  assert.equal((await own("mcp__tripo__tripo_text_to_model", { prompt: "a cat" })).allow, true, "the person said yes on the card");
  assert.equal(asked.length, 1);
  assert.deepEqual(asked[0].subject, { program: "tripo", programId: null, tool: "tripo_text_to_model", sends: '{\n  "prompt": "a cat"\n}', own: true });
  answer = { allow: false, why: "The person said no." };
  const refused = await own("mcp__tripo__tripo_text_to_model", { prompt: "a dog" });
  assert.equal(refused.allow, false);
  assert.match(refused.why, /said no/);
  assert.equal((await hooks.permit({ kind: "skill", label: "Used the skill x" })).allow, true, "a skill is guidance");
});

test("ChatGPT and Gemini are handed their rules file and their skills, never a secret-looking line, and read a skill only from inside it", () => {
  const home = fakeHome();
  writeFileSync(join(home, ".codex", "AGENTS.md"), "Be brief.\ntoken: ghp_abcdefghijklmnopqrstuvwxyz0123456789\nNo emoji.\n");
  assert.equal(rulesTextOf(home, "codex"), "Be brief.\nNo emoji.");
  assert.equal(rulesTextOf(home, "gemini"), "Hello.");
  assert.equal(rulesTextOf(home, "claude"), null, "Claude Code reads its own");
  const mine = skillsOf(home, "codex");
  assert.deepEqual(mine.map((skill) => skill.name), ["horror-writing"], "a skill with a secret-looking line is left out");
  const withPlugin = skillsOf(home, "codex", ["pdf@runtime"]);
  assert.deepEqual(withPlugin.map((skill) => [skill.name, skill.description]), [["horror-writing", "Dread, not gore."], ["pdf:pdf", "PDFs, 1.2.0."]], "a plugin's skills, from its newest version, only with the yes");
  const horror = mine[0];
  const read = readSkillFile(horror);
  assert.ok(read.ok);
  assert.match(read.text, /Write slowly\.[\s\S]*references\/style\.md/);
  assert.equal(readSkillFile(horror, "references/style.md").text, "Short sentences.\n");
  assert.equal(readSkillFile(horror, "../../AGENTS.md").ok, false);
  assert.equal(readSkillFile(horror, join(home, ".codex", "AGENTS.md")).ok, false);
  assert.deepEqual(codexServerCommands('[mcp_servers.lore]\ncommand = "C:\\\\Tools\\\\Lore.exe"\nargs = ["--mcp", \'x\']\n[mcp_servers.lore.env]\nTOKEN = "never"\n[mcp_servers.web]\nurl = "https://x.invalid"'), [{ name: "lore", command: "C:\\Tools\\Lore.exe", args: ["--mcp", "x"] }], "a command and its arguments only; no settings, no address");
});

test("ChatGPT and Gemini are told their own setup, and read_skill reaches them through the relay's list", async () => {
  const work = { role: "chat", folder: "C:/chat", tools: { web: false, files: false, commands: false, pictures: false }, sites: [], programs: [], ownRules: "Be brief.", skills: [{ name: "horror-writing", description: "Dread, not gore." }] };
  const told = chatSystemText({ who: "ChatGPT", work, own: true });
  assert.ok(told.includes(OWN_SETUP_TEXT));
  assert.ok(told.includes(`${OWN_RULES_HEAD}\n\nBe brief.`));
  assert.match(told, /read_skill[\s\S]*- horror-writing: Dread, not gore\./);
  assert.ok(!chatSystemText({ who: "ChatGPT", work }).includes(OWN_SETUP_TEXT), "said only where the setup is handed over");
  assert.deepEqual(relayWanted(work, true).names, [READ_SKILL]);
  assert.equal(withoutRelayed(work, true).skills, undefined, "without the relay, no skill is said to be there");
  assert.equal(withoutRelayed(work, true).ownRules, "Be brief.");
  assert.ok(!toolNames({ web: false, files: false, commands: false }).includes(READ_SKILL));
  const listed = await mcpAnswer("r", { jsonrpc: "2.0", id: 1, method: "tools/list" }, [READ_SKILL]);
  assert.deepEqual(listed.response.response.mcp_response.result.tools.map((tool) => tool.name), ["read_skill"]);
  const called = await mcpAnswer("r", { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "read_skill", arguments: { name: "horror-writing" } } }, [READ_SKILL], { skill: async ({ name, file }) => ({ ok: true, text: `${name}|${file}` }) });
  assert.equal(called.response.response.mcp_response.result.content[0].text, "horror-writing|");
  assert.equal(questionOf(READ_SKILL, { name: "x" }, "C:/f").kind, "skill");
  // What reaches the adapter keeps them (seen missing in the first live check).
  const kept = workOf(JSON.parse(JSON.stringify(work)));
  assert.equal(kept.ownRules, "Be brief.");
  assert.deepEqual(kept.skills, work.skills);
  assert.equal(workOf({ ...work, skills: [{ name: "../x", description: "" }], ownRules: "" }).skills, undefined);
  assert.equal(workOf({ ...work, role: "lead" }).ownRules, undefined, "the lead is handed nothing of it");
});

test("each chat's work: ChatGPT gets its rules and skills, Claude is not offered a program it already has as its own server", async () => {
  const handed = { rules: "Be brief.", skills: [{ name: "horror-writing", description: "" }] };
  const ownSetup = { handedTo: (ai) => (ai === "codex" ? handed : null), ownsServer: (ai, name) => ai === "claude" && name === "Lore-Forge", readSkill: (ai, name) => ({ ok: true, text: `${ai}:${name}` }), serverState: () => "on" };
  const lore = { id: "prg_1", name: "Lore-Forge", tools: [] };
  const other = { id: "prg_2", name: "Blender", tools: [] };
  const tools = createChatTools({ root: scratch("chats2"), policyOf: () => ({ ...DEFAULT_POLICY }), ownSetup, programs: { forAi: () => [lore, other] }, programHost: {}, asks: { ask: async () => ({ allow: true }), withdraw: () => {} } });
  const claude = tools.workFor("cnv_bbbbbbbbbbbb", "claude-code");
  assert.deepEqual(claude.programs.map((program) => program.name), ["Blender"]);
  assert.equal(claude.skills, undefined);
  const chatgpt = tools.workFor("cnv_bbbbbbbbbbbb", "codex-chat");
  assert.deepEqual(chatgpt.programs.map((program) => program.name), ["Lore-Forge", "Blender"]);
  assert.equal(chatgpt.ownRules, "Be brief.");
  assert.deepEqual(chatgpt.skills, handed.skills);
  const hooks = tools.hooksFor({ package: { work: chatgpt }, adapter: { id: "codex-chat" }, requestId: "req_bbbbbbbbbbbb", request: { id: "req_bbbbbbbbbbbb", conversation_id: "cnv_bbbbbbbbbbbb" } });
  assert.deepEqual(await hooks.skill({ name: "horror-writing" }), { ok: true, text: "codex:horror-writing" });
  const claudeHooks = tools.hooksFor({ package: { work: claude }, adapter: { id: "claude-code" }, requestId: "req_cccccccccccc", request: { id: "req_cccccccccccc", conversation_id: "cnv_bbbbbbbbbbbb" } });
  assert.equal((await claudeHooks.skill({ name: "horror-writing" })).ok, false, "Claude reads its skills with its own tool");
});

// The owner's AGENTS.md and GEMINI.md say to read ~/.claude/CLAUDE.md first,
// which ChatGPT's and Gemini's sandboxes cannot reach (live, 20 December 2026).
test("a rules file that points to another AI's rules or skills: they are read here and handed over, and nothing else is followed (D321)", () => {
  const home = fakeHome();
  writeFileSync(join(home, ".claude", "CLAUDE.md"), "# Rules\n\nOne rule.\npassword: hunter2-hunter2-hunter2\nTwo rules.\n");
  mkdirSync(join(home, ".claude", "skills", "contest"), { recursive: true });
  writeFileSync(join(home, ".claude", "skills", "contest", "SKILL.md"), "---\nname: contest\ndescription: Contest work.\n---\nRead the rules first.\n");
  mkdirSync(join(home, ".claude", "skills", "horror-writing"), { recursive: true });
  writeFileSync(join(home, ".claude", "skills", "horror-writing", "SKILL.md"), "---\nname: horror-writing\ndescription: Claude's copy.\n---\nOther.\n");
  // No pointer: as before.
  assert.equal(rulesHandedOf(home, "codex"), "Be brief.");
  assert.deepEqual(skillsOf(home, "codex").map((skill) => skill.name), ["horror-writing"]);
  // A full path with back slashes, and the skills folder from the home folder.
  writeFileSync(join(home, ".codex", "AGENTS.md"), `1. Before any work, read \`${join(home, ".claude", "CLAUDE.md")}\` and follow it.\n2. Skills are in \`~/.claude/skills/<name>/SKILL.md\`.\n`);
  const handed = rulesHandedOf(home, "codex");
  assert.ok(handed.startsWith("1. Before any work"), "its own rules first");
  assert.ok(handed.includes(`${POINTED_RULES_HEAD(join(home, ".claude", "CLAUDE.md"))}\n\n# Rules\n\nOne rule.\nTwo rules.`));
  assert.doesNotMatch(handed, /hunter2/, "a secret-looking line is never handed over");
  const skills = skillsOf(home, "codex");
  assert.deepEqual(skills.map((skill) => [skill.name, skill.description]), [["horror-writing", "Dread, not gore."], ["contest", "Contest work."]], "Claude's skills too; a name it has stays its own");
  assert.equal(readSkillFile(skills[1]).ok, true);
  // %USERPROFILE% and forward slashes; GEMINI.md pointing at AGENTS.md.
  writeFileSync(join(home, ".gemini", "GEMINI.md"), "Read %USERPROFILE%/.codex/AGENTS.md too.\n");
  assert.match(rulesHandedOf(home, "gemini"), /Read %USERPROFILE%[\s\S]*Do not try to open it yourself\.\n\n1\. Before any work/);
  // Not followed: its own file, a file that is not there, any other file.
  assert.equal(pointsTo("see ~/.claude/settings.json", home, [".claude", "CLAUDE.md"]), false);
  writeFileSync(join(home, ".gemini", "GEMINI.md"), "Read ~/.gemini/GEMINI.md and ~/.claude/settings.json and C:/elsewhere/CLAUDE.md.\n");
  assert.equal(rulesHandedOf(home, "gemini"), "Read ~/.gemini/GEMINI.md and ~/.claude/settings.json and C:/elsewhere/CLAUDE.md.");
  const gone = fakeHome();
  writeFileSync(join(gone, ".gemini", "GEMINI.md"), "Read ~/.codex/skills and ~/.claude/CLAUDE.md.\n");
  writeFileSync(join(gone, ".claude", "CLAUDE.md"), "");
  assert.equal(rulesHandedOf(gone, "gemini"), "Read ~/.codex/skills and ~/.claude/CLAUDE.md.", "an empty file adds nothing");
  assert.deepEqual(skillsOf(gone, "gemini").map((skill) => skill.name), ["horror-writing"], "Codex's skills, where it points to them");
});
