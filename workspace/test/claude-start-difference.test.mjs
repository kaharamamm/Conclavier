// What did not match when Claude Code started, by name only (H8).
import assert from "node:assert/strict";
import test from "node:test";
import { refusalOfStart, startDifference } from "../src/claude/protocol.ts";

test("a start that does not match says, in the log, which tool names and servers differ, and nothing else", () => {
  const message = { type: "system", subtype: "init", apiKeySource: "none", permissionMode: "default", tools: ["Read", "Grep", "NewTool"], mcp_servers: [{ name: "hermesona", source: "sdk", status: "connected", secret: "not shown" }] };
  assert.equal(refusalOfStart(message, ["Read", "Grep", "Glob"])?.code, "unexpected_start");
  const said = startDifference(message, ["Read", "Grep", "Glob"]);
  assert.equal(said, "not given: NewTool; given and not listed: Glob; servers: hermesona (sdk, connected); permission mode: default");
  assert.doesNotMatch(said, /not shown/);
});
