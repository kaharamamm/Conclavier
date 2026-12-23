// Gemini and refusals (D323, D324): Antigravity ends Gemini's whole turn
// when the app refuses it a tool, with nothing said. Gemini is told which
// command tool is the app's, or that it has none here, wherever it has tools;
// the other AIs are told nothing new.
import assert from "node:assert/strict";
import test from "node:test";
import { GEMINI_REFUSAL_TOLD, GEMINI_RUN_TOLD, chatSystemText, workOf } from "../src/chat/transcript.ts";

const folder = process.platform === "win32" ? "C:\\copies\\run\\work" : "/copies/run/work";
const project = { name: "Calc", freedom: "free", internet: true, bring: "lead", check: true, protected: ["CLAUDE.md"] };
const told = (who, value) => chatSystemText({ who, instructions: "", group: null, work: workOf(value) });
const count = (text, line) => text.split(line.trim()).length - 1;

test("Gemini is told that a refused tool ends its turn, once, wherever it has tools; the others are told nothing new", () => {
  const judge = { role: "member", folder, tools: { files: true }, project, judge: true };
  const reader = { role: "member", folder, tools: { files: true }, project };
  const runner = { role: "member", folder, tools: { files: true, commands: true }, project };
  const chatFiles = { role: "chat", folder, tools: { files: true } };
  const chatCommands = { role: "chat", folder, tools: { files: true, commands: true } };
  const chatWeb = { role: "chat", folder: null, tools: { web: true } };

  // A judge and a step that may not run commands: none of its own, and why.
  assert.equal(count(told("Gemini", judge), GEMINI_REFUSAL_TOLD), 1, told("Gemini", judge));
  assert.equal(count(told("Gemini", reader), GEMINI_REFUSAL_TOLD), 1);
  // A step that may: the app's run_command, as before, and not the other line too.
  assert.equal(count(told("Gemini", runner), GEMINI_RUN_TOLD), 1);
  assert.equal(count(told("Gemini", runner), GEMINI_REFUSAL_TOLD), 0);
  // In a chat with tools: the same two cases.
  assert.equal(count(told("Gemini", chatFiles), GEMINI_REFUSAL_TOLD), 1);
  assert.equal(count(told("Gemini", chatCommands), GEMINI_RUN_TOLD), 1);
  assert.equal(count(told("Gemini", chatWeb), GEMINI_REFUSAL_TOLD), 1);
  // No tools, or the lead: nothing about tools.
  assert.doesNotMatch(chatSystemText({ who: "Gemini", instructions: "", group: null, work: null }), /run_command/);
  assert.doesNotMatch(told("Gemini", { role: "lead", folder: null, tools: {} }), /run_command/);
  // Claude and ChatGPT: neither line.
  for (const who of ["Claude", "ChatGPT"]) for (const work of [judge, reader, runner, chatFiles, chatCommands]) {
    assert.equal(count(told(who, work), GEMINI_REFUSAL_TOLD), 0, who);
    assert.equal(count(told(who, work), GEMINI_RUN_TOLD), 0, who);
  }
  // A chat's text has no empty paragraph where a line was left out.
  assert.doesNotMatch(told("Gemini", chatFiles), /\n\n\n/);
  assert.doesNotMatch(chatSystemText({ who: "Gemini", instructions: "", group: null, work: null }), /\n\n\n|null|undefined/);
});
