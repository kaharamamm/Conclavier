// Programs that offer tools, running (H6, What the AIs may use, programs,
// D266). A program is started when an AI's answer first uses one of its
// tools, shared by the answers that use it, and ended when the last of them
// has ended. At most three run at once. A program on this computer is started
// only through codex/process.mjs (the one file that starts programs), from an
// absolute path with no shell, with the short environment programs get and
// its own key alone; one at an https address is reached only through
// services/client.mjs (the one file that reaches services).
//
// Each time a program starts, its tool list is read again: the caller
// compares it with what the person looked at (programs/book.mjs).

import { createSession, lineReader } from "./mcp.mjs";

export const MOST_RUNNING = 3;
const BEGIN_MS = 120_000;
const CALL_MS = 10 * 60_000;

export function createProgramHost({ startServer, client, environment, clientVersion = "0", most = MOST_RUNNING, log = () => {} }) {
  // programId -> { program, session, server, users: Set<requestId>, tools, ready: Promise, stopping }
  const running = new Map();

  // Starts one, begins and reads its tools. Gives { session, tools, stop }.
  async function open(program, key) {
    let stopped = false;
    if (program.transport === "stdio") {
      let session;
      const read = lineReader((message) => session.receive(message));
      const env = environment();
      // Its plain settings (D271), never in place of one the app passes.
      const passed = new Set(Object.keys(env).map((name) => name.toUpperCase()));
      for (const [name, value] of Object.entries(program.settings ?? {})) if (!passed.has(name.toUpperCase()) && !/KEY|TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIAL|AUTH|COOKIE|SESSION/i.test(name)) env[name] = String(value);
      if (program.keyVar && key) env[program.keyVar] = key.reveal();
      const server = startServer({ name: program.name, command: program.command, args: program.args, env, cwd: program.cwd, onData: read, onExit: () => session?.close(`${program.name} stopped by itself.`), stderrBytes: 20_000 });
      session = createSession({ send: (message) => server.write(`${JSON.stringify(message)}\n`), clientVersion, timeoutMs: BEGIN_MS });
      const stop = async () => {
        if (stopped) return { ended: true };
        stopped = true;
        session.close(`${program.name} was stopped.`);
        return server.end(2_000);
      };
      try {
        const about = await session.begin();
        const tools = await session.tools();
        return { session, tools, about, stop, stderr: () => server.stderr() };
      } catch (error) {
        const said = server.stderr().split("\n").filter(Boolean).slice(-3).join(" ").slice(0, 300);
        await stop();
        throw new Error(`${error.message}${said ? ` It wrote: ${said}` : ""}`);
      }
    }
    // An https program: each message is one exchange; what comes back is read
    // as if it had arrived on a stream.
    let sessionId = null;
    let protocol = null;
    let session;
    const send = (message) => {
      client
        .mcpExchange({ url: program.url, message, sessionId, protocol, key: program.keyHeader && key ? key : null, keyHeader: program.keyHeader ?? "Authorization", keyPrefix: program.keyPrefix ?? "Bearer ", ms: message.method === "tools/call" ? CALL_MS : BEGIN_MS })
        .then((answer) => {
          if (answer.sessionId) sessionId = answer.sessionId;
          for (const one of answer.messages) session.receive(one);
          if (!answer.ok && message.id !== undefined) session.receive({ jsonrpc: "2.0", id: message.id, error: { message: answer.message } });
        })
        .catch((error) => message.id !== undefined && session.receive({ jsonrpc: "2.0", id: message.id, error: { message: String(error?.message ?? error) } }));
      return true;
    };
    session = createSession({ send, clientVersion, timeoutMs: BEGIN_MS });
    const stop = async () => {
      if (stopped) return { ended: true };
      stopped = true;
      session.close(`${program.name} was let go.`);
      await client.mcpEnd({ url: program.url, sessionId, key: program.keyHeader && key ? key : null, keyHeader: program.keyHeader ?? "Authorization", keyPrefix: program.keyPrefix ?? "Bearer " });
      return { ended: true };
    };
    try {
      const about = await session.begin();
      protocol = about.protocol || null;
      const tools = await session.tools();
      return { session, tools, about, stop, stderr: () => "" };
    } catch (error) {
      await stop();
      throw error;
    }
  }

  // Started, looked at and ended at once: for adding a program and Check now.
  async function peek(program, key) {
    const opened = await open(program, key);
    const ended = await opened.stop();
    return { tools: opened.tools, about: opened.about, ended: ended?.ended !== false };
  }

  // A program for an answer: started if it is not running. Gives { tools, call }.
  async function use(program, key, requestId) {
    let entry = running.get(program.id);
    if (!entry || entry.stopping) {
      if ([...running.values()].filter((one) => !one.stopping).length >= most) throw new Error(`${most} programs are running already. One ends when its answer ends.`);
      entry = { program, users: new Set(), stopping: false, ready: open(program, key) };
      running.set(program.id, entry);
      entry.ready.catch(() => running.get(program.id) === entry && running.delete(program.id));
    }
    entry.users.add(requestId);
    const opened = await entry.ready;
    return {
      tools: opened.tools,
      call: async (name, args) => opened.session.call(name, args, CALL_MS),
    };
  }

  // An answer has ended: the programs it alone used are ended.
  async function release(requestId) {
    for (const [id, entry] of [...running]) {
      if (!entry.users.delete(requestId) || entry.users.size > 0) continue;
      entry.stopping = true;
      running.delete(id);
      try {
        const opened = await entry.ready;
        const ended = await opened.stop();
        if (ended?.ended === false) log(`${entry.program.name} could not be seen to end: ${ended.why ?? "not known"}`);
      } catch {
        // It never started.
      }
    }
  }

  async function stopAll() {
    for (const [id, entry] of [...running]) {
      running.delete(id);
      try {
        await (await entry.ready).stop();
      } catch {
        // It never started.
      }
    }
  }

  const runningNow = () => [...running.values()].filter((one) => !one.stopping).map((one) => one.program.id);

  return { peek, use, release, stopAll, runningNow };
}
