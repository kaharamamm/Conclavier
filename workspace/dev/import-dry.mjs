// A dry run of bringing in Claude Code's sessions, into a folder given on the
// command line: a workspace of its own and the copies. Prints counts only.
import { homedir } from "node:os";
import { join } from "node:path";
import { createWorkspaceService } from "../src/service.mjs";
import { openDatabase } from "../src/store/db.mjs";

const out = process.argv[2];
if (!out) throw new Error("Give the folder to write into.");
const db = openDatabase({ file: join(out, "workspace", "workspace.db") });
const service = createWorkspaceService({ db, fixturesDir: join(import.meta.dirname, "..", "fixtures"), appInfo: { version: "dry" } });
service.bootstrap();
const importer = service.useClaudeCodeImport({ root: join(homedir(), ".claude", "projects"), store: join(out, "imports", "claude-code"), log: (m) => console.error(m.split("\n")[0]) });
const started = Date.now();
let lastPrint = 0;
importer.subscribe((event) => {
  if (Date.now() - lastPrint > 15000 || event.state === "done") {
    lastPrint = Date.now();
    console.log(`${Math.round((Date.now() - started) / 1000)}s ${event.state} ${event.done}/${event.total} left=${event.left ?? "-"} rss=${Math.round(process.memoryUsage().rss / 2 ** 20)}MB`);
  }
});
const run = importer.start("press");
await run.promise;
const s = importer.status();
const n = (sql) => db.get(sql).n;
console.log(JSON.stringify({ seconds: Math.round((Date.now() - started) / 1000), sessions: s.sessions, projects: s.projects, keptGB: (s.keptBytes / 2 ** 30).toFixed(2), messages: n("SELECT count(*) AS n FROM messages"), person: n("SELECT count(*) AS n FROM messages WHERE author_kind='person'"), replies: n("SELECT count(*) AS n FROM messages WHERE author_kind='participant'"), notes: n("SELECT count(*) AS n FROM messages WHERE author_kind='system'"), parts: n("SELECT count(*) AS n FROM import_parts"), steps: n("SELECT count(*) AS n FROM import_parts WHERE kind='step'"), helpers: n("SELECT count(*) AS n FROM import_parts WHERE kind='helper'"), noResult: n("SELECT count(*) AS n FROM import_parts WHERE kind='step' AND ok IS NULL"), pictures: n("SELECT count(DISTINCT sha256) AS n FROM assets"), hidden: n("SELECT coalesce(sum(hidden_lines),0) AS n FROM import_parts"), damaged: n("SELECT coalesce(sum(lines_damaged),0) AS n FROM import_sources"), failed: n("SELECT count(*) AS n FROM events WHERE type='import.session_failed'"), orphanHelpers: n("SELECT count(*) AS n FROM import_sources WHERE kind='helper' AND helper_part_id IN (SELECT id FROM import_parts WHERE tool_use_id IS NULL)") }));
db.close();
