// ChatGPT reads files only with its shell (D317): the lead is told so in its
// plan and in every check, only where ChatGPT is on the team and may read.
import assert from "node:assert/strict";
import test from "node:test";
import { checkRequestText, planRequestText, shellReadText, stepRequestText } from "../src/runs/plan.mjs";

const all = { web: true, files: true, commands: true };
const member = (name, adapterId, tools = all, lead = false) => ({ seatId: name, name, adapterId, lead, tools, models: [] });
const team = [member("Claude", "claude-code", all, true), member("ChatGPT", "codex-chat"), member("Gemini", "antigravity")];
const LINE = "ChatGPT reads files only by running commands in its shell. For a step of ChatGPT\u2019s that should only look, give it \"files\" and \"commands\" and write \u201cchange no files\u201d, never \u201crun no commands\u201d.";

test("the lead is told, in its plan and every check, how to word a step of ChatGPT's that only looks", () => {
  assert.deepEqual(shellReadText(team), [LINE]);
  assert.ok(planRequestText({ goal: "g", team }).includes(LINE));
  const check = (members) => checkRequestText({ goal: "g", doneWhen: "d", steps: [], round: 1, left: "", team: members });
  assert.ok(check(team).includes(LINE));
  assert.ok(!check([]).includes("reads files only"), "a check given no team says nothing of it");
  assert.deepEqual(shellReadText([member("Claude", "claude-code", all, true), member("Gemini", "antigravity")]), [], "no ChatGPT, no line");
  assert.deepEqual(shellReadText([member("ChatGPT", "codex-chat", { web: true, files: true, commands: false })]), [], "a ChatGPT that may not run commands cannot read: no line");
  assert.deepEqual(shellReadText([member("ChatGPT", "codex-chat", all, true)]), [LINE], "ChatGPT as the lead may give itself a step, and is told the same (D352)");
});

// An AI in a copy has no git: each step is told the files the team changed so far (D321).
test("a step in a copy is told the files the team changed so far; elsewhere, or with none, nothing is said", () => {
  const step = { n: 2, task: "Review the change", after: [] };
  const project = { name: "Calc", check: "npm test" };
  const files = (n) => Array.from({ length: n }, (_, i) => ({ path: `src/f${i}.js` }));
  const text = stepRequestText({ goal: "g", lead: "Claude", step, total: 2, inputs: [], project, changed: files(2) });
  assert.match(text, /Your step \(2 of 2\): Review the change\nFiles the team changed in this run so far: src\/f0\.js, src\/f1\.js\./);
  assert.doesNotMatch(stepRequestText({ goal: "g", lead: "Claude", step, total: 2, inputs: [], project, changed: [] }), /Files the team changed/);
  assert.doesNotMatch(stepRequestText({ goal: "g", lead: "Claude", step, total: 2, inputs: [], changed: files(2) }), /Files the team changed/, "not in a copy: nothing");
  assert.match(stepRequestText({ goal: "g", lead: "Claude", step, total: 2, inputs: [], project, changed: files(83) }), /src\/f79\.js, and 3 more\./);
});
