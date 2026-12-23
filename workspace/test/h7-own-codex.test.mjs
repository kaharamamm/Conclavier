// H7, your own setup (D309): the person's chats in Codex Desktop, read from a
// made-up Codex folder. Only the person's threads; only their words and
// Codex's answers; read again only from where it was left.

import assert from "node:assert/strict";
import { appendFileSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { personText } from "../src/imports/codex/sessions.mjs";
import { createExportImport } from "../src/imports/exports/importer.mjs";
import { withWorkspace } from "./support/helpers.mjs";

const line = (type, payload, timestamp = "2026-12-10T10:00:00.000Z") => `${JSON.stringify({ timestamp, type, payload })}\n`;
const meta = (id, thread, cwd) => line("session_meta", { id, source: thread === "guardian_review" ? { subagent: "x" } : "vscode", thread_source: thread, cwd, timestamp: "2026-12-10T10:00:00.000Z" });
const user = (id, ...texts) => line("response_item", { type: "message", id, role: "user", content: texts.map((text) => ({ type: "input_text", text })) });
const said = (id, phase, text) => line("response_item", { type: "message", id, role: "assistant", phase, content: [{ type: "output_text", text }] });
const done = () => line("event_msg", { type: "task_complete" });

function codexHome(cwd) {
  const home = mkdtempSync(join(tmpdir(), "hermesona-codex-"));
  const day = join(home, "sessions", "2026", "12", "10");
  mkdirSync(day, { recursive: true });
  mkdirSync(join(home, "archived_sessions"), { recursive: true });
  writeFileSync(join(day, "rollout-a.jsonl"), meta("t-1", "user", cwd) + line("turn_context", { model: "gpt-x" }) + user("u1", "# AGENTS.md instructions for C:\\x\n<INSTRUCTIONS>rules</INSTRUCTIONS>", "<environment_context>cwd</environment_context>", "Fix the build") + said("a1", "commentary", "Looking at it.") + said("a2", "final_answer", "Fixed it.") + done() + user("u2", "api_key = sk-abcdefghijklmnopqrstuvwxyz123456\nand thanks") + said("a3", "commentary", "Working on it.") + line("event_msg", { type: "turn_aborted" }));
  writeFileSync(join(day, "rollout-b.jsonl"), meta("t-2", "guardian_review", cwd) + user("g1", "Review this") + said("g2", "final_answer", "Approved"));
  writeFileSync(join(home, "archived_sessions", "rollout-c.jsonl"), meta("t-3", "agent_created_thread", "C:\\elsewhere") + user("c1", "Old question") + said("c2", "final_answer", "Old answer") + done());
  // A long chat goes on in a second file after a compaction: the same thread.
  writeFileSync(join(day, "rollout-2026-12-10T12-00-00-t-4.jsonl"), meta("t-4", "user", cwd) + user("d1", "First part") + said("d2", "final_answer", "Answer one") + done());
  writeFileSync(join(day, "rollout-2026-12-10T13-00-00-t-4_w2.jsonl"), meta("t-4", "user", cwd) + user("d3", "Second part") + said("d4", "final_answer", "Answer two") + done());
  writeFileSync(join(home, "session_index.jsonl"), `${JSON.stringify({ id: "t-1", thread_name: "Build fix", updated_at: "x" })}\n`);
  return { home, day };
}

test("a person's message keeps only their words: Codex's rules file and environment are left out", () => {
  assert.equal(personText([{ type: "input_text", text: "# AGENTS.md instructions" }, { type: "input_text", text: "<environment_context>x</environment_context>" }, { type: "input_text", text: "Hello" }, { type: "input_image", image_url: "x" }]), "Hello");
  assert.equal(personText([{ type: "input_text", text: "<send_user_message_question_reply>Yes, go on</send_user_message_question_reply>" }]), "Yes, go on");
});

test("Codex Desktop's chats come in on the person's press: only their threads, their words and the answers, once, and a grown chat only grows", async () => {
  await withWorkspace("own-codex", async (workspace) => {
    const { service, db } = workspace.open();
    const records = service.records;
    const at = records.iso();
    const cwd = "C:\\Work\\Lighthouse";
    records.insert("projects", { id: "prj_lighthouse01", name: "Lighthouse", origin: "local", position: records.nextProjectPosition(), created_at: at, updated_at: at });
    db.run("INSERT INTO project_folders (project_id, path, linked_at, updated_at) VALUES (?, ?, ?, ?)", "prj_lighthouse01", cwd, at, at);
    const { home, day } = codexHome(cwd);
    const ops = { newProject: ({ name }) => {
      const id = `prj_${Math.random().toString(36).slice(2, 14)}`;
      records.insert("projects", { id, name, origin: "local", position: records.nextProjectPosition(), created_at: at, updated_at: at });
      return id;
    }, newConversation: ({ projectId, title, at: when, provenanceId }) => {
      const id = `cnv_${Math.random().toString(36).slice(2, 14)}`;
      records.insert("conversations", { id, project_id: projectId, title, mode: "direct", origin: "local", provenance_id: provenanceId, created_at: when, updated_at: when });
      return id;
    } };
    const codex = createExportImport({ db, records, ops, codexHome: home });
    assert.deepEqual([codex.codexPreview().files, codex.codexPreview().chats, codex.codexPreview().pressed], [5, 3, false]);
    const first = await codex.bringInCodex();
    assert.deepEqual([first.chats, first.grew, first.already, first.skipped], [3, 0, 0, 1]);
    const split = db.get("SELECT c.id FROM conversations c JOIN provenance p ON p.id = c.provenance_id WHERE p.original_id = 't-4'");
    assert.deepEqual(db.all("SELECT body FROM messages WHERE conversation_id = ? ORDER BY seq", split.id).map((m) => m.body), ["First part", "Answer one", "Second part", "Answer two"], "one chat, in the order it was written");
    const chat = db.get("SELECT c.id, c.title, c.project_id, c.archived_at FROM conversations c JOIN provenance p ON p.id = c.provenance_id WHERE p.source_app = 'codex' AND p.original_id = 't-1'");
    assert.deepEqual([chat.title, chat.project_id, chat.archived_at], ["Build fix", "prj_lighthouse01", null]);
    const bodies = db.all("SELECT author_kind, author_label, model_label, body FROM messages WHERE conversation_id = ? ORDER BY seq", chat.id).map((m) => [m.author_kind, m.body]);
    assert.deepEqual(bodies.map(([kind]) => kind), ["person", "participant", "person", "participant"]);
    assert.equal(bodies[0][1], "Fix the build");
    assert.equal(bodies[1][1], "Fixed it.", "the answer, not the words along the way");
    assert.match(bodies[2][1], /^\[A line that looked like a password/);
    assert.equal(bodies[3][1], "Working on it.", "a turn that ended with no answer keeps what Codex said");
    const archived = db.get("SELECT c.archived_at, p2.name FROM conversations c JOIN provenance p ON p.id = c.provenance_id JOIN projects p2 ON p2.id = c.project_id WHERE p.original_id = 't-3'");
    assert.ok(archived.archived_at, "archived there, archived here");
    assert.equal(archived.name, "Codex chats");
    // The chat grows, its new turn still going: the person's words come in, the turn is read again later.
    const path = join(day, "rollout-a.jsonl");
    appendFileSync(path, user("u3", "One more") + said("a4", "commentary", "Hmm."));
    const second = await codex.bringInCodex();
    assert.deepEqual([second.chats, second.grew, second.messages], [0, 1, 1]);
    appendFileSync(path, said("a5", "final_answer", "Done.") + done());
    const third = await codex.bringInCodex();
    assert.deepEqual([third.grew, third.messages], [1, 1]);
    assert.deepEqual(db.all("SELECT body FROM messages WHERE conversation_id = ? ORDER BY seq", chat.id).slice(-2).map((m) => m.body), ["One more", "Done."]);
    const fourth = await codex.bringInCodex();
    assert.deepEqual([fourth.files, fourth.chats, fourth.messages], [0, 0, 0], "nothing is read again");
    assert.equal(codex.codexPreview().inHere, 3);
  });
});
