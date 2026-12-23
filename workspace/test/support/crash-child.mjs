// A program that is killed in the middle of a write. Started by
// interrupted.test.mjs, which waits for the word MIDWAY and then ends this
// process without warning, as a crash or a power cut would.
//
//     node crash-child.mjs <workspace file>

import { createWorkspaceService } from "../../src/service.mjs";
import { newId } from "../../src/store/ids.mjs";
import { openDatabase } from "../../src/store/db.mjs";
import { FIXTURES_DIR } from "./helpers.mjs";

const db = openDatabase({ file: process.argv[2] });
const service = createWorkspaceService({ db, fixturesDir: FIXTURES_DIR });
service.bootstrap();

// Finished work: each of these returned, so each must be found afterwards.
const { id: projectId } = service.createProject({ name: "Finished before the crash" });
const { id: conversationId } = service.createConversation({ projectId, title: "A finished conversation" });
service.addMessage({ conversationId, body: "This message was saved." });
service.saveDraft({ conversationId, body: "a draft that was saved" });
console.log(`COMMITTED ${projectId} ${conversationId}`);

// Unfinished work: a transaction that has written rows and has not ended.
const at = new Date().toISOString();
db.exec("BEGIN IMMEDIATE");
service.records.insert("projects", { id: newId("prj"), name: "Half written", origin: "local", position: 99, created_at: at, updated_at: at });
service.records.insert("messages", { id: newId("msg"), conversation_id: conversationId, seq: 2, author_kind: "person", author_label: "You", body: "This message was never finished.", delivery: "local_only", origin: "local", created_at: at });
service.records.event({ type: "message.added", conversationId, summary: "A line for a message that was never finished." });
db.exec("UPDATE conversations SET title = 'Renamed half way' WHERE id = '" + conversationId + "'");
console.log("MIDWAY");

// Stay alive, holding the transaction open, until the test ends this process.
setInterval(() => {}, 1_000);
