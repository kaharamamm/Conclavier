// The app, ended in the middle of putting files in or back (h8-folder-safe.test.mjs):
//   node folder-crash.mjs <workspace folder> <undo|finish> <n>
// It ends by itself, with no warning to anything, at the n-th thing written
// about the files under way; or, where n is "30ms", after that long.
import { join } from "node:path";
import { createPlaces } from "../../src/folder/places.mjs";
import { openDatabase } from "../../src/store/db.mjs";
import { createRecords } from "../../src/store/records.mjs";

const [dir, what, when] = process.argv.slice(2);
const real = openDatabase({ file: join(dir, "workspace", "workspace.db") });
real.exec("PRAGMA foreign_keys = OFF");
let left = when.endsWith("ms") ? Infinity : Number(when);
const db = {
  ...real,
  get inTransaction() {
    return real.inTransaction;
  },
  run(sql, ...values) {
    const about = sql.includes("folder_swaps");
    if (about && (left -= 1) === 0) process.exit(9);
    return real.run(sql, ...values);
  },
};
const places = createPlaces({ db, records: createRecords(real), defaultRoot: join(dir, "files", "Conclavier"), dir: join(dir, "folder-history"), rooms: join(dir, "rounds"), forbidden: [] });
// Counted from the first thing written: how long a start takes says nothing.
if (when.endsWith("ms")) {
  const run = db.run;
  db.run = (sql, ...values) => {
    if (sql.startsWith("INSERT INTO folder_swaps")) setTimeout(() => process.exit(9), Number(when.slice(0, -2)));
    return run(sql, ...values);
  };
}
if (what === "undo") await places.undo({ requestId: "req_AAAAAAAAAAA0" });
else await places.recover();
process.exit(0);
