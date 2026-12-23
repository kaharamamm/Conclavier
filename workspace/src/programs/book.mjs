// Programs that offer tools, as the person added them in Services (H6, What
// the AIs may use, programs, D266; the approved design page, screens E, F).
//
// What holds:
//
//   - A program is added by the person, after they saw every tool and what
//     each says it does (the card of screen F), or by the lead through the
//     app's list of changes (D271, manage/manager.mjs), made with these same
//     functions; its tools then take their first rule from their own word.
//   - A program on this computer is a program the system can start by itself:
//     a name on PATH or a program chosen in the file dialog, never a script
//     that needs a shell. npm's npx is started as node with npx's own script.
//     One at an address is https, with a public name.
//   - Each tool has the person's rule: Does it, Asks, or Off. The first rule
//     comes from the tool's own word (programs/mcp.mjs). Each time the
//     program starts, its tools are read again; one that is new or changed
//     since the person looked is Off until they look at it, and one that is
//     gone is not offered.
//   - It gets no key but its own: one variable of this computer, read on the
//     person's press, kept encrypted by Windows (services/vault.mjs), given to
//     that program alone (an environment variable, or the one header named).

import { existsSync, mkdirSync, statSync } from "node:fs";
import { delimiter, isAbsolute, join } from "node:path";
import { Secret } from "../auth/secret.mjs";
import { InputError } from "../domain/validate.mjs";
import { goodHost } from "../services/describe.mjs";
import { isId, newId } from "../store/ids.mjs";
import { appToolName, fingerprintOf, firstRule, programKey, riskyTool, toolNote } from "./mcp.mjs";

const RULES = ["does", "asks", "off"];
const parse = (value, fallback) => {
  try {
    return value ? JSON.parse(value) : fallback;
  } catch {
    return fallback;
  }
};

// A program's plain settings (D271): environment variables that are not
// named like a secret, with short plain values, such as DISABLE_TELEMETRY=true.
// Anything else is left out.
const SECRET_SETTING = /KEY|TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIAL|AUTH|COOKIE|SESSION/i;
export function plainSettings(given) {
  const out = {};
  if (!given || typeof given !== "object" || Array.isArray(given)) return out;
  for (const [name, value] of Object.entries(given)) {
    if (Object.keys(out).length >= 10) break;
    if (!/^[A-Za-z_][A-Za-z0-9_]{0,63}$/.test(name) || SECRET_SETTING.test(name) || /^(PATH|PATHEXT|SYSTEMROOT|COMSPEC|HOME|USERPROFILE|APPDATA|LOCALAPPDATA|TEMP|TMP|NODE_OPTIONS)$/i.test(name)) continue;
    if (typeof value !== "string" || value.length > 64 || !/^[A-Za-z0-9 ._:\/,-]*$/.test(value)) continue;
    out[name] = value;
  }
  return out;
}
const settingsWords = (settings) => Object.entries(settings ?? {}).map(([name, value]) => `${name}=${value}`).join(", ");

// A command line's words, with "quoted words" kept whole.
export function wordsOf(line) {
  const words = [];
  const pattern = /"([^"]*)"|(\S+)/g;
  let found;
  while ((found = pattern.exec(String(line ?? ""))) !== null) words.push(found[1] ?? found[2]);
  return words;
}

// The program a typed name means, found on PATH as the system would, or why not.
export function resolveProgram(name, { path = process.env.PATH ?? "", pathext = process.env.PATHEXT ?? ".COM;.EXE;.BAT;.CMD", isFile = (file) => existsSync(file) && statSync(file).isFile(), platform = process.platform } = {}) {
  if (typeof name !== "string" || name === "" || /[\\/:]/.test(name)) return { ok: false, message: "Type the program's name as on your PATH (such as uvx or npx), or choose the program itself." };
  const exts = platform === "win32" ? ["", ...pathext.split(";").filter(Boolean)] : [""];
  for (const dir of path.split(delimiter).filter((one) => one && isAbsolute(one))) {
    for (const ext of exts) {
      const file = join(dir, `${name}${ext.toLowerCase()}`);
      if (!isFile(file)) continue;
      if (/\.(exe|com)$/i.test(file) || (platform !== "win32" && ext === "")) return { ok: true, command: file, prefix: [] };
      // npm's npx and npm: node with their own script, so no shell is needed.
      if (/^(npx|npm)\.cmd$/i.test(`${name}${ext}`)) {
        const node = join(dir, "node.exe");
        const script = join(dir, "node_modules", "npm", "bin", `${name.toLowerCase()}-cli.js`);
        if (isFile(node) && isFile(script)) return { ok: true, command: node, prefix: [script] };
      }
      if (/\.(cmd|bat|ps1)$/i.test(file)) return { ok: false, message: `${name} is a script that needs a shell, which the app does not use. Choose the program it starts instead.` };
    }
  }
  return { ok: false, message: `There is no program called ${name} on your PATH.` };
}

export function createProgramBook({ db, records, vault, dir, envKey = () => undefined, resolve = resolveProgram }) {
  const all = () => db.all("SELECT * FROM programs WHERE removed_at IS NULL ORDER BY created_at");
  const rowOf = (id) => (isId(id, "prg") ? (db.get("SELECT * FROM programs WHERE id = ? AND removed_at IS NULL", id) ?? null) : null);
  const need = (id) => {
    const row = rowOf(id);
    if (!row) throw new InputError("That program is not in Services.");
    return row;
  };
  const toolsOf = (id) => db.all("SELECT * FROM program_tools WHERE program_id = ? ORDER BY rowid", id);

  // What host.mjs starts.
  function specOf(row) {
    return {
      id: row.id,
      name: row.name,
      transport: row.transport,
      command: row.command,
      args: parse(row.args_json, []),
      settings: parse(row.env_json, {}),
      cwd: row.cwd,
      url: row.url,
      keyVar: row.transport === "stdio" ? row.key_var : null,
      keyHeader: row.transport === "http" && row.key_var ? (row.key_header ?? "Authorization") : null,
      keyPrefix: (row.key_header ?? "Authorization").toLowerCase() === "authorization" ? "Bearer " : "",
    };
  }
  const keyOf = (row) => (row.key_source ? vault.read(row.id) : null);

  // What the person typed, made into a program the app may start, not yet kept.
  function draft({ name, line = "", url = "", folder = null, keyVar = "", keyHeader = "", settings = null }) {
    const shown = String(name ?? "").trim();
    if (shown === "" || shown.length > 40) throw new InputError("Give the program a name of up to 40 characters.");
    const variable = String(keyVar ?? "").trim();
    if (variable !== "" && !/^[A-Za-z_][A-Za-z0-9_]{1,63}$/.test(variable)) throw new InputError("A key's name on this computer is letters, digits and _, such as BLENDER_API_KEY.");
    const header = String(keyHeader ?? "").trim();
    if (header !== "" && !/^[A-Za-z][A-Za-z0-9-]{1,40}$/.test(header)) throw new InputError("That is not the name of a header.");
    if (/^(cookie|host|content-type|content-length|mcp-session-id|mcp-protocol-version)$/i.test(header)) throw new InputError("A key is not sent in that header.");
    const id = newId("prg");
    if (String(url ?? "").trim() !== "") {
      let address;
      try {
        address = new URL(String(url).trim());
      } catch {
        throw new InputError("That is not an address.");
      }
      if (address.protocol !== "https:" || !goodHost(address.host) || address.username || address.password) throw new InputError("A program at an address is reached at an https address with a public name.");
      return { id, name: shown, transport: "http", line: address.toString(), url: address.toString(), command: null, args: [], cwd: null, keyVar: variable || null, keyHeader: variable ? header || "Authorization" : null };
    }
    const words = wordsOf(line);
    if (words.length === 0 && !folder?.program) throw new InputError("Type how the program is started, such as uvx blender-mcp.");
    let command;
    let prefix = [];
    let args;
    if (folder?.program) {
      // Chosen in the file dialog: the program itself.
      if (!isAbsolute(folder.program) || !/\.(exe|com)$/i.test(folder.program)) throw new InputError("Choose the program itself (an .exe), not a script.");
      command = folder.program;
      args = words;
    } else {
      const found = resolve(words[0]);
      if (!found.ok) throw new InputError(found.message);
      command = found.command;
      prefix = found.prefix;
      args = words.slice(1);
    }
    if (args.length > 40 || args.some((one) => one.length > 500)) throw new InputError("That is too long to be a program's arguments.");
    const cwd = folder?.cwd ?? join(dir, id);
    const plain = plainSettings(settings);
    return { id, name: shown, transport: "stdio", line: [folder?.program ? `"${command}"` : words[0], ...args].join(" "), command, args: [...prefix, ...args], settings: plain, cwd, url: null, keyVar: variable || null, keyHeader: null };
  }

  // The program as host.mjs takes it, from a draft.
  const draftSpec = (made) => ({ id: made.id, name: made.name, transport: made.transport, command: made.command, args: made.args, settings: made.settings ?? {}, cwd: made.cwd, url: made.url, keyVar: made.transport === "stdio" ? made.keyVar : null, keyHeader: made.transport === "http" ? made.keyHeader : null, keyPrefix: (made.keyHeader ?? "Authorization").toLowerCase() === "authorization" ? "Bearer " : "" });

  // On the person's press: the key named, read from this computer once.
  function keyFromComputer(name) {
    if (!name) return null;
    const value = envKey(name);
    return typeof value === "string" && value.trim() !== "" ? new Secret(value.trim()) : null;
  }

  // The card of screen F: the program started once, its tools read, ended.
  async function preview(given, host) {
    const made = draft(given);
    if (made.transport === "stdio") mkdirSync(made.cwd, { recursive: true });
    const key = keyFromComputer(made.keyVar);
    if (made.keyVar && !key) return { ok: false, code: "no_key", message: `There is no ${made.keyVar} on this computer for your account.` };
    let peeked;
    try {
      peeked = await host.peek(draftSpec(made), key);
    } catch (error) {
      return { ok: false, code: "did_not_start", message: `${made.name} could not be looked at: ${String(error?.message ?? error).slice(0, 400)}` };
    }
    const tools = peeked.tools.map((tool) => ({ ...tool, rule: firstRule(tool), note: toolNote(tool) }));
    return { ok: true, made, key, tools, about: peeked.about, ended: peeked.ended };
  }

  // What the card shows of a preview.
  function cardOf(held) {
    const { made, tools } = held;
    const reads = tools.filter((tool) => tool.rule === "does").length;
    return {
      name: made.name,
      runs: made.transport === "stdio" ? `${made.line}${made.cwd.startsWith(dir) ? ", in a folder of its own" : ", from the folder you chose"}` : made.url,
      transport: made.transport,
      key: made.keyVar ? (made.transport === "stdio" ? `${made.keyVar} from this computer, given to this program alone` : `${made.keyVar} from this computer, sent only to ${new URL(made.url).host}`) : null,
      count: tools.length,
      reads,
      asks: tools.length - reads,
      about: held.about?.name ? `${held.about.name}${held.about.version ? ` ${held.about.version}` : ""}` : null,
      tools: tools.map((tool) => ({ name: tool.name, words: tool.note.words, also: tool.note.also, rule: tool.rule })),
    };
  }

  // The person's Add it on the card, or the lead's change (D271), named by `by`.
  function add(held, { by = null } = {}) {
    const { made, tools, key } = held;
    const taken = db.all("SELECT key FROM programs").map((row) => row.key);
    const at = records.iso();
    if (key) {
      const kept = vault.keep(made.id, key);
      if (!kept.ok) return { ok: false, code: "no_protection", message: kept.message };
    }
    records.tx(() => {
      records.insert("programs", { id: made.id, key: programKey(made.name, taken), name: made.name, transport: made.transport, line: made.line, command: made.command, args_json: made.transport === "stdio" ? JSON.stringify(made.args) : null, env_json: Object.keys(made.settings ?? {}).length ? JSON.stringify(made.settings) : null, cwd: made.cwd, url: made.url, key_var: made.keyVar, key_header: made.keyHeader, key_source: key ? "computer" : null, about_json: JSON.stringify(held.about ?? {}), checked_at: at, check_ok: 1, check_message: null, created_at: at, updated_at: at });
      for (const tool of tools) insertTool(made.id, tool, tool.rule, "ok", at);
      records.event({ type: "program.added", subjectId: made.id, summary: `${by ? `${by} added` : "You added"} the program ${made.name} (${made.transport === "stdio" ? `${made.line}${Object.keys(made.settings ?? {}).length ? `, with ${settingsWords(made.settings)}` : ""}` : made.url}): ${tools.length} tools, ${tools.filter((tool) => tool.rule === "does").length} that do without asking, the rest ask you.`, data: { tools: tools.length, by } });
    });
    return { ok: true, id: made.id };
  }

  function insertTool(programId, tool, rule, state, at) {
    records.insert("program_tools", { program_id: programId, name: tool.name, title: tool.title, description: tool.description, schema_json: JSON.stringify(tool.inputSchema), read_only: tool.readOnly ? 1 : 0, destructive: tool.destructive ? 1 : 0, fingerprint: fingerprintOf(tool), rule, state, updated_at: at });
  }

  // The tools a program has now, against what the person looked at. A new or
  // changed tool is Off until the person looks; a gone one is marked gone.
  function reconcile(programId, tools, { why = "started" } = {}) {
    const before = new Map(toolsOf(programId).map((row) => [row.name, row]));
    const at = records.iso();
    const news = [];
    const changed = [];
    const gone = [];
    records.tx(() => {
      for (const tool of tools) {
        const old = before.get(tool.name);
        before.delete(tool.name);
        if (!old) {
          insertTool(programId, tool, "off", "new", at);
          news.push(tool.name);
        } else if (old.fingerprint !== fingerprintOf(tool)) {
          db.run("UPDATE program_tools SET title = ?, description = ?, schema_json = ?, read_only = ?, destructive = ?, fingerprint = ?, rule = 'off', state = 'changed', updated_at = ? WHERE program_id = ? AND name = ?", tool.title, tool.description, JSON.stringify(tool.inputSchema), tool.readOnly ? 1 : 0, tool.destructive ? 1 : 0, fingerprintOf(tool), at, programId, tool.name);
          changed.push(tool.name);
        } else if (old.state === "gone") db.run("UPDATE program_tools SET state = 'new', rule = 'off', updated_at = ? WHERE program_id = ? AND name = ?", at, programId, tool.name);
      }
      for (const [name, old] of before) {
        if (old.state === "gone") continue;
        db.run("UPDATE program_tools SET state = 'gone', updated_at = ? WHERE program_id = ? AND name = ?", at, programId, name);
        gone.push(name);
      }
      if (news.length || changed.length || gone.length) {
        const row = rowOf(programId);
        records.event({ type: "program.tools_changed", subjectId: programId, summary: `${row?.name ?? "A program"}, ${why}, has ${[news.length && `${news.length} new tool${news.length === 1 ? "" : "s"}`, changed.length && `${changed.length} changed`, gone.length && `${gone.length} gone`].filter(Boolean).join(", ")}. New and changed tools are off until you look at them in Services.`, data: { news, changed, gone } });
      }
    });
    return { news, changed, gone };
  }

  // The person's rule for one tool; setting it is looking at it. The lead
  // sets one only through manage/manager.mjs (D272), named by `by`.
  function setRule({ programId, tool, rule, by = null }) {
    const row = need(programId);
    if (!RULES.includes(rule) || typeof tool !== "string") throw new InputError("That is not a rule for a tool.");
    const found = db.get("SELECT * FROM program_tools WHERE program_id = ? AND name = ?", row.id, tool);
    if (!found || found.state === "gone") throw new InputError("That program has no such tool now.");
    records.tx(() => {
      db.run("UPDATE program_tools SET rule = ?, state = 'ok', updated_at = ? WHERE program_id = ? AND name = ?", rule, records.iso(), row.id, tool);
      records.event({ type: "program.rule_set", subjectId: row.id, summary: `${by ? `${by} set ` : ""}${row.name}\u{2019}s tool ${tool}: ${rule === "does" ? "the AIs use it without asking" : rule === "asks" ? "the AIs ask you each time" : "off"}.`, data: { tool, rule } });
    });
    return { ok: true };
  }

  // Check now: started, its tools read again, ended.
  async function check({ id }, host) {
    const row = need(id);
    const key = keyOf(row);
    let peeked;
    try {
      peeked = await host.peek(specOf(row), key);
    } catch (error) {
      const message = String(error?.message ?? error).slice(0, 400);
      records.tx(() => {
        records.update("programs", row.id, { checked_at: records.iso(), check_ok: 0, check_message: message, updated_at: records.iso() });
        records.event({ type: "program.checked", subjectId: row.id, summary: `${row.name} was checked and did not answer: ${message}`, data: { ok: false } });
      });
      return { ok: false, message };
    }
    const found = reconcile(row.id, peeked.tools, { why: "checked" });
    records.tx(() => {
      records.update("programs", row.id, { checked_at: records.iso(), check_ok: 1, check_message: null, about_json: JSON.stringify(peeked.about ?? {}), updated_at: records.iso() });
      records.event({ type: "program.checked", subjectId: row.id, summary: `${row.name} answered with ${peeked.tools.length} tools.`, data: { ok: true } });
    });
    return { ok: true, ...found };
  }

  function remove({ id }) {
    const row = need(id);
    vault.remove(row.id);
    records.tx(() => {
      records.update("programs", row.id, { removed_at: records.iso(), key_source: null, updated_at: records.iso() });
      records.event({ type: "program.removed", subjectId: row.id, summary: `You removed the program ${row.name}. The AIs no longer have its tools.` });
    });
    return { ok: true };
  }

  // The person's press: its key read again from this computer.
  function useKey({ id }) {
    const row = need(id);
    if (!row.key_var) throw new InputError(`${row.name} takes no key.`);
    const key = keyFromComputer(row.key_var);
    if (!key) return { ok: false, code: "no_key", message: `There is no ${row.key_var} on this computer for your account.` };
    const kept = vault.keep(row.id, key);
    if (!kept.ok) return { ok: false, code: "no_protection", message: kept.message };
    records.tx(() => {
      records.update("programs", row.id, { key_source: "computer", updated_at: records.iso() });
      records.event({ type: "program.key_kept", subjectId: row.id, summary: `${row.name} keeps the key ${row.key_var} from this computer, encrypted by Windows, given to it alone.` });
    });
    return { ok: true };
  }

  function viewOf(row) {
    return {
      id: row.id,
      kind: "program",
      name: row.name,
      transport: row.transport,
      runs: `${row.line}${row.env_json && Object.keys(parse(row.env_json, {})).length ? `, with ${settingsWords(parse(row.env_json, {}))}` : ""}`,
      cwdOwn: row.transport === "stdio" && row.cwd.startsWith(dir),
      host: row.url ? new URL(row.url).host : null,
      key: row.key_var ? { name: row.key_var, kept: Boolean(row.key_source) && vault.has(row.id) } : null,
      checkedAt: row.checked_at,
      checkOk: row.check_ok === null ? null : row.check_ok === 1,
      checkMessage: row.check_message,
      tools: toolsOf(row.id)
        .filter((tool) => tool.state !== "gone")
        .map((tool) => {
          const note = toolNote({ name: tool.name, title: tool.title, description: tool.description, readOnly: tool.read_only === 1 });
          return { name: tool.name, words: note.words, also: note.also, rule: tool.rule, state: tool.state };
        }),
      addedAt: row.created_at,
    };
  }
  const page = () => all().map(viewOf);

  // What a chat's Claude is offered: every program's tools that are not off
  // and that the person has looked at since they last changed.
  function forAi() {
    const out = [];
    for (const row of all()) {
      if (row.key_var && !row.key_source) continue;
      const tools = toolsOf(row.id)
        .filter((tool) => tool.state === "ok" && tool.rule !== "off")
        .map((tool) => ({ name: tool.name, app: appToolName(row.key, tool.name), description: tool.description, inputSchema: parse(tool.schema_json, { type: "object" }) }));
      if (tools.length > 0) out.push({ id: row.id, name: row.name, tools });
    }
    return out;
  }

  // A tool by the name Claude knows it, with its rule now.
  function toolByApp(app) {
    for (const row of all()) {
      if (typeof app !== "string" || !app.startsWith(`mcp__hermesona__p_${row.key}_`)) continue;
      for (const tool of toolsOf(row.id)) if (appToolName(row.key, tool.name) === app) return { program: row, spec: specOf(row), key: keyOf(row), tool: tool.name, rule: tool.rule, state: tool.state };
    }
    return null;
  }

  // A program already in Services that is started the same way, or null.
  function sameAs(made) {
    return all().find((row) => (made.transport === "http" ? row.url === made.url : row.command === made.command && row.args_json === JSON.stringify(made.args))) ?? null;
  }

  // A program's tools as the lead is told them (D272): each rule, and why one always asks.
  function toolsForLead(id) {
    return toolsOf(id)
      .filter((tool) => tool.state !== "gone")
      .map((tool) => ({ name: tool.name, rule: tool.rule, state: tool.state, risky: riskyTool({ name: tool.name, description: tool.description, destructive: tool.destructive === 1 }) }));
  }

  return { toolsForLead, draft, sameAs, preview, cardOf, add, setRule, check, remove, useKey, page, viewOf, forAi, toolByApp, reconcile, rowOf, specOf };
}

