// A stand-in for a program that offers tools (an MCP server over its input
// and output), for the tests of programs (D266). Its tools are read from the
// file named by its first argument at each start, so a test can change them
// between starts; each start and each call is written to the file named by
// its second argument. It also asks the app something of its own once, which
// the app must refuse.

import { appendFileSync, readFileSync } from "node:fs";

const [toolsFile, logFile] = process.argv.slice(2);
const tools = JSON.parse(readFileSync(toolsFile, "utf8"));
const log = (line) => appendFileSync(logFile, `${line}\n`);
log(`start ${process.pid} key=${process.env.FAKE_MCP_KEY ? "given" : "none"} openai=${process.env.OPENAI_API_KEY ? "given" : "none"}${process.env.FAKE_SETTING ? ` setting=${process.env.FAKE_SETTING}` : ""}${process.env.FAKE_TOKEN ? " token=given" : ""}`);

const send = (message) => process.stdout.write(`${JSON.stringify(message)}\n`);
let buffer = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  buffer += chunk;
  let at;
  while ((at = buffer.indexOf("\n")) >= 0) {
    const line = buffer.slice(0, at);
    buffer = buffer.slice(at + 1);
    if (line.trim() !== "") handle(JSON.parse(line));
  }
});
process.stdin.on("end", () => process.exit(0));

function handle(message) {
  if (message.method === "initialize") {
    send({ jsonrpc: "2.0", id: message.id, result: { protocolVersion: message.params.protocolVersion, capabilities: { tools: { listChanged: true } }, serverInfo: { name: "fake-mcp", version: "1.2.3" } } });
    // A request of its own, which the app refuses.
    send({ jsonrpc: "2.0", id: "s1", method: "sampling/createMessage", params: {} });
    return;
  }
  if (message.id === "s1") {
    log(`its own request was answered with ${message.error ? message.error.code : "a result"}`);
    return;
  }
  if (message.method === "tools/list") {
    // Two pages, to show paging is followed.
    const half = Math.ceil(tools.length / 2);
    if (!message.params?.cursor) send({ jsonrpc: "2.0", id: message.id, result: { tools: tools.slice(0, half), ...(tools.length > half ? { nextCursor: "two" } : {}) } });
    else send({ jsonrpc: "2.0", id: message.id, result: { tools: tools.slice(half) } });
    return;
  }
  if (message.method === "tools/call") {
    const { name, arguments: args } = message.params;
    log(`call ${name} ${JSON.stringify(args)}`);
    if (name === "fail") send({ jsonrpc: "2.0", id: message.id, result: { content: [{ type: "text", text: "It broke." }], isError: true } });
    else send({ jsonrpc: "2.0", id: message.id, result: { content: [{ type: "text", text: `${name}: ${JSON.stringify(args)} \u{2713}` }] } });
    return;
  }
  if (message.id !== undefined) send({ jsonrpc: "2.0", id: message.id, error: { code: -32601, message: "unknown" } });
}
