// The person's project Your tools (H7, the lead makes skills and tools,
// design/h7-lead-makes, approved by the owner, D326).
//
// What holds:
//
//   - Your tools is a git repository the app keeps in its data, made on the
//     first tool with the app's skeleton below and linked as a project of
//     the person's. A program of tools is written there by a Team Lead run,
//     in a copy like any other run, checked by Node's own test runner in the
//     sandbox, and read by the judges.
//   - Nothing of it runs on this computer outside the sandbox before the
//     person's Add it: the run's card reads a program's tools by running it
//     with --describe in the copy's sandbox, offline, as the check runs.
//   - Add it brings the copy in (one commit, nothing pushed) and adds the
//     program as the person's own (programs/book.mjs, D266): started only
//     through codex/process.mjs, with Node by its absolute path, no shell.
//     A tool new or changed since the person looked stays Off.
//
// No Electron in this file: the tests call it with plain Node.

import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { readFolder } from "../projects/git.mjs";
import { InputError } from "../domain/validate.mjs";

export const TOOLS_FOLDER = "your-tools";
export const TOOL_NAME = /^[a-z][a-z0-9-]{1,39}$/;
export const CODE_MAX = 200_000;

// The app's skeleton: an MCP server over stdio in plain Node, with no packages.
export const SKELETON = `// The app's skeleton for a program of tools (Conclavier): plain Node, no
// packages. A program is tools/<name>/server.mjs:
//
//   import { serve } from "../skeleton.mjs";
//   export default serve(import.meta.url, {
//     name: "score-table",
//     tools: [
//       {
//         name: "read_scores",
//         description: "Reads the judge's log files and returns the score of each case.",
//         readOnly: true,
//         input: { folder: { type: "string", description: "The folder of the logs" } },
//         required: ["folder"],
//         run: async ({ folder }) => "text, or an object shown as JSON",
//       },
//     ],
//   });
//
// Started by Conclavier it answers over stdio (the Model Context Protocol).
// Started with --describe it prints its tools as JSON and ends. Imported, as
// by its test.mjs, it starts nothing: call(name, args) runs one tool.

import { createInterface } from "node:readline";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const same = (a, b) => (process.platform === "win32" ? a.toLowerCase() === b.toLowerCase() : a === b);

export function serve(url, { name, version = "1", tools }) {
  const byName = new Map(tools.map((tool) => [tool.name, tool]));
  const listed = tools.map((tool) => ({
    name: tool.name,
    description: tool.description,
    inputSchema: { type: "object", properties: tool.input ?? {}, ...(tool.required?.length ? { required: tool.required } : {}) },
    annotations: { readOnlyHint: tool.readOnly === true },
  }));
  async function call(toolName, args = {}) {
    const tool = byName.get(toolName);
    if (!tool) throw new Error(\`There is no tool \${toolName}.\`);
    return tool.run(args ?? {});
  }
  const program = { name, version, tools: listed, call };
  const main = Boolean(process.argv[1]) && same(resolve(process.argv[1]), resolve(fileURLToPath(url)));
  if (!main) return program;
  if (process.argv.includes("--describe")) {
    process.stdout.write(\`\${JSON.stringify({ name, tools: listed.map((tool) => ({ name: tool.name, description: tool.description, readOnly: tool.annotations.readOnlyHint, input: Object.keys(tool.inputSchema.properties) })) })}\\n\`);
    return program;
  }
  const send = (message) => process.stdout.write(\`\${JSON.stringify({ jsonrpc: "2.0", ...message })}\\n\`);
  createInterface({ input: process.stdin }).on("line", async (line) => {
    let message;
    try {
      message = JSON.parse(line);
    } catch {
      return;
    }
    const { id, method, params } = message ?? {};
    if (id === undefined || id === null) return;
    if (method === "initialize") return send({ id, result: { protocolVersion: params?.protocolVersion ?? "2025-06-18", capabilities: { tools: {} }, serverInfo: { name, version } } });
    if (method === "ping") return send({ id, result: {} });
    if (method === "tools/list") return send({ id, result: { tools: listed } });
    if (method === "tools/call") {
      try {
        const out = await call(params?.name, params?.arguments ?? {});
        return send({ id, result: { content: [{ type: "text", text: typeof out === "string" ? out : JSON.stringify(out, null, 2) }] } });
      } catch (error) {
        return send({ id, result: { content: [{ type: "text", text: String(error?.message ?? error) }], isError: true } });
      }
    }
    send({ id, error: { code: -32601, message: \`There is no method \${method}.\` } });
  });
  return program;
}
`;

export const README = `# Your tools

Programs of tools that Conclavier's AIs use, made by a Team Lead run and added
by you in Conclavier. Each program is \`tools/<name>/server.mjs\`, written from
the app's skeleton \`tools/skeleton.mjs\` in plain Node with no packages, with
its test \`tools/<name>/test.mjs\`. The check is \`node --test\`.
`;

// The folder, made once: a repository on main with the skeleton, committed
// under the person's own git name. Resolves to readFolder's answer.
export async function setUpToolsFolder(git, folder) {
  if (!existsSync(join(folder, ".git"))) {
    mkdirSync(join(folder, "tools"), { recursive: true });
    const init = await git(["init", "-b", "main"], { cwd: folder });
    if (init.code !== 0) return { ok: false, why: `Git could not make the folder a repository: ${init.err.trim() || init.out.trim()}` };
  }
  // The person's own git name where they have one; where they have none,
  // this repository alone gets a name of its own, so that it can be made.
  for (const [key, value] of [["user.name", "Your tools"], ["user.email", "your-tools@hermesona.invalid"]]) {
    const had = await git(["config", "--get", key], { cwd: folder });
    if (had.code !== 0 || had.out.trim() === "") await git(["config", key, value], { cwd: folder });
  }
  const head = await git(["rev-parse", "--verify", "HEAD"], { cwd: folder });
  if (head.code !== 0) {
    mkdirSync(join(folder, "tools"), { recursive: true });
    writeFileSync(join(folder, "tools", "skeleton.mjs"), SKELETON);
    writeFileSync(join(folder, "README.md"), README);
    for (const args of [["add", "--", "README.md", "tools/skeleton.mjs"], ["commit", "-m", "Your tools: the app's skeleton"]]) {
      const done = await git(args, { cwd: folder });
      if (done.code !== 0) return { ok: false, why: `Git could not keep the skeleton: ${done.err.trim() || done.out.trim()}` };
    }
  }
  return readFolder(git, folder);
}

// The programs a run changed: tools/<name>/ for each name, in order.
export function toolNamesOf(files) {
  const names = [];
  for (const file of Array.isArray(files) ? files : []) {
    const found = /^tools\/([^/]+)\//.exec(String(file?.path ?? file ?? "").replace(/\\/g, "/"));
    if (found && TOOL_NAME.test(found[1]) && !names.includes(found[1])) names.push(found[1]);
  }
  return names;
}

export const describeLine = (name) => `node tools/${name}/server.mjs --describe`;

// What --describe printed: { name, tools: [{ name, description, readOnly, input }] }, or why not.
export function readDescribe(output) {
  const lines = String(output ?? "").split(/\r?\n/).map((line) => line.trim()).filter((line) => line.startsWith("{"));
  for (const line of lines.reverse()) {
    let read;
    try {
      read = JSON.parse(line);
    } catch {
      continue;
    }
    if (!read || !Array.isArray(read.tools)) continue;
    const tools = read.tools
      .filter((tool) => tool && typeof tool.name === "string" && /^[A-Za-z0-9_.-]{1,64}$/.test(tool.name))
      .slice(0, 40)
      .map((tool) => ({ name: tool.name, description: String(tool.description ?? "").slice(0, 600), readOnly: tool.readOnly === true, input: (Array.isArray(tool.input) ? tool.input : []).filter((one) => typeof one === "string").slice(0, 20) }));
    return { ok: true, tools };
  }
  return { ok: false, why: "The program did not say what tools it has." };
}

// A program's code as the card shows it: its server.mjs, whole up to CODE_MAX.
export function codeOf(folder, name) {
  if (!TOOL_NAME.test(name)) return null;
  const file = join(folder, "tools", name, "server.mjs");
  if (!existsSync(file) || !statSync(file).isFile()) return null;
  const text = readFileSync(file, "utf8");
  return { text: text.length > CODE_MAX ? text.slice(0, CODE_MAX) : text, lines: text.split(/\r?\n/).length, cut: text.length > CODE_MAX };
}

// ---- the part the service holds ------------------------------------------------------------
// `folder` is <data>/your-tools; `copies` and `programs` are the app's own.
export function createYourTools({ db, records, git, folder, copies, programs, log = () => {} }) {
  const KEY = "your_tools_project_id";
  const projectRow = () => {
    const id = records.setting(KEY);
    const row = typeof id === "string" ? records.byId("projects", id) : null;
    return row && !row.archived_at ? row : null;
  };
  const isToolsRun = (copy) => Boolean(copy && copies.isTools(copies.folderOf(copy.project_id)));

  // The project, made on the first tool: the folder, the skeleton, the link.
  async function ensure({ createProject }) {
    const have = projectRow();
    if (have && isToolsRun({ project_id: have.id })) return { ok: true, projectId: have.id, made: false };
    mkdirSync(folder, { recursive: true });
    const set = await setUpToolsFolder(git, folder);
    if (!set.ok) return { ok: false, code: "no_folder", message: set.why };
    const projectId = have?.id ?? createProject({ name: "Your tools", select: false }).id;
    records.tx(() => records.setSetting(KEY, projectId));
    const linked = await copies.link({ projectId, path: folder });
    if (linked && linked.ok === false) return linked;
    return { ok: true, projectId, made: true };
  }

  // What the run's card shows: each program the run changed, its tools as
  // its --describe says in the sandbox, its size, and the last check.
  const described = new Map();
  async function card({ runId }) {
    const copy = copies.copyOfRun(runId);
    if (!isToolsRun(copy)) return null;
    if (copy.state === "removed") return { state: "removed", programs: [] };
    const now = await copies.checkedNow({ runId });
    const files = copy.state === "brought" ? copies.parseFiles(copy.files_json) : now.files;
    const work = copies.workOf(copy);
    const list = [];
    for (const name of toolNamesOf(files).slice(0, 5)) {
      const code = codeOf(copy.state === "brought" ? folder : work, name);
      if (!code) continue;
      const key = `${copy.id}:${name}:${now.last?.commit_id ?? ""}:${code.lines}`;
      let read = described.get(key);
      if (!read && copy.state === "ready") {
        const done = await copies.describeTool({ runId, name });
        read = done.state === "passed" ? readDescribe(done.output) : { ok: false, why: done.summary };
        described.set(key, read);
      }
      const made = db.get("SELECT * FROM made_tools WHERE name = ?", name);
      // Once added, its tools are those on the program's own record.
      if (!read && copy.state === "brought" && made?.program_id) read = { ok: true, tools: db.all("SELECT name, description, read_only FROM program_tools WHERE program_id = ? AND state != 'gone' ORDER BY name", made.program_id).map((tool) => ({ name: tool.name, description: tool.description, readOnly: tool.read_only === 1, input: [] })) };
      list.push({ name, lines: code.lines, tools: read?.ok ? read.tools : [], why: read && !read.ok ? read.why : null, version: made ? made.version + (copy.state === "brought" ? 0 : 1) : 1, update: Boolean(made) && copy.state !== "brought", added: copy.state === "brought" && Boolean(made?.run_id === runId) });
    }
    return { state: copy.state, programs: list, check: now.last ? { state: now.last.state, summary: now.last.summary, current: now.current } : null };
  }

  // The whole code of a program: the run's, or the one added.
  function code({ runId = null, programId = null, name }) {
    if (programId) {
      const made = db.get("SELECT * FROM made_tools WHERE program_id = ?", programId);
      if (!made) throw new InputError("That program was not made in Conclavier.");
      return { name: made.name, ...(codeOf(folder, made.name) ?? { text: "", lines: 0, cut: false }) };
    }
    const copy = copies.copyOfRun(runId);
    if (!isToolsRun(copy) || copy.state === "removed") throw new InputError("That run has no program to show.");
    const shown = codeOf(copy.state === "brought" ? folder : copies.workOf(copy), name);
    if (!shown) throw new InputError("That program is not in the run's copy.");
    return { name, ...shown };
  }

  // The person's Add it: the copy brought into Your tools (one commit,
  // nothing pushed), then the program added as theirs, or looked at again
  // where it was added before, so that a new or changed tool stays Off.
  async function add({ runId, name }, host) {
    if (!TOOL_NAME.test(String(name ?? ""))) throw new InputError("That is not a program's name.");
    const copy = copies.copyOfRun(runId);
    if (!isToolsRun(copy)) throw new InputError("That run is not one of Your tools.");
    if (copy.state === "ready") {
      const brought = await copies.bringIn({ runId, message: `Your tools: ${name}` });
      if (!brought.ok) return brought;
    } else if (copy.state !== "brought") return { ok: false, code: "gone", message: "That run's copy has nothing to add." };
    if (!codeOf(folder, name)) return { ok: false, code: "missing", message: `There is no tools/${name}/server.mjs in Your tools.` };
    const made = db.get("SELECT * FROM made_tools WHERE name = ?", name);
    const program = made?.program_id ? db.get("SELECT * FROM programs WHERE id = ? AND removed_at IS NULL", made.program_id) : null;
    let programId;
    if (program) {
      const checked = await programs.check({ id: program.id }, host);
      if (!checked.ok) return { ok: false, code: "did_not_start", message: `${name} could not be looked at: ${checked.message}` };
      programId = program.id;
    } else {
      const looked = await programs.preview({ name, line: `node tools/${name}/server.mjs`, folder: { cwd: folder } }, host);
      if (!looked.ok) return looked;
      const added = programs.add(looked, { by: null });
      if (!added.ok) return added;
      programId = added.id;
    }
    const commit = copies.copyOfRun(runId)?.brought_commit ?? null;
    const version = made ? made.version + 1 : 1;
    records.tx(() => {
      const at = records.iso();
      if (made) db.run("UPDATE made_tools SET program_id = ?, version = ?, run_id = ?, commit_sha = ?, updated_at = ? WHERE name = ?", programId, version, runId, commit, at, name);
      else db.run("INSERT INTO made_tools (name, program_id, version, run_id, commit_sha, added_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)", name, programId, version, runId, commit, at, at);
      records.event({ type: "tool.added", subjectId: programId, runId, summary: `You added ${name}, made in Conclavier, version ${version}.${program ? " A tool that is new or changed is off until you look at it." : ""}`, data: { name, version } });
    });
    return { ok: true, programId, version };
  }

  // What Services shows of a program made here.
  function madeOf(programId) {
    const made = db.version >= 29 ? db.get("SELECT name, version FROM made_tools WHERE program_id = ?", programId) : null;
    return made ? { version: made.version } : null;
  }

  return { ensure, card, code, add, madeOf, projectId: () => projectRow()?.id ?? null };
}
