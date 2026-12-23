// The app's name (D342): Hermesona became Conclavier on 21 December 2026. What
// was kept under the old name is still found and still read.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { readChanges } from "../src/manage/kinds.mjs";
import { dataHome, personFolder } from "../src/shell/home.mjs";
import { MIGRATIONS } from "../src/store/schema.mjs";

const app = fileURLToPath(new URL("..", import.meta.url));
const read = (...path) => readFileSync(join(app, ...path), "utf8");

test("a workspace made under the old name is used where it is; a new one is made under the new name", () => {
  const old = join("C:", "Roaming", "Hermesona");
  const now = join("C:", "Roaming", "Conclavier");
  const has = (...found) => (path) => found.some((folder) => path === join(folder, "workspace", "workspace.db"));
  assert.equal(dataHome(join("C:", "Roaming"), has(old)), old);
  assert.equal(dataHome(join("C:", "Roaming"), has(old, now)), old, "the person's own workspace is never left behind for a newer one");
  assert.equal(dataHome(join("C:", "Roaming"), has(now)), now);
  assert.equal(dataHome(join("C:", "Roaming"), has()), now, "an old folder with no workspace in it is not one");
});

test("where Windows names no Documents folder, the usual place stands in for it and the app opens", () => {
  const none = () => {
    throw new Error("Failed to get 'documents' path");
  };
  assert.deepEqual(personFolder("documents", () => "E:\\Papers", "C:\\Users\\x"), { path: "E:\\Papers", known: true });
  assert.deepEqual(personFolder("documents", none, join("C:", "Users", "x")), { path: join("C:", "Users", "x", "Documents"), known: false });
  assert.deepEqual(personFolder("home", none, "C:\\Users\\x"), { path: "C:\\Users\\x", known: false });
  assert.doesNotMatch(read("main.mjs"), /getPath\("(?:documents|desktop|downloads|home)"\)/, "main.mjs asks for them only so");
});

test("the app and its starter ask the same place for the workspace's folder", () => {
  assert.match(read("main.mjs"), /: dataHome\(app\.getPath\("appData"\)\)\);/);
  assert.match(read("start.mjs"), /: dataHome\(process\.env\.APPDATA/);
  for (const file of ["main.mjs", "start.mjs"]) assert.doesNotMatch(read(file), /join\([^\n]*"(?:Hermesona|Conclavier)"\)/, `${file} names no folder of its own`);
});

test("changes an AI wrote under the old label are still read, and still not shown as its words", () => {
  for (const label of ["[Conclavier changes]", "[Hermesona changes]", "**[Hermesona changes]**"]) assert.equal(readChanges(`Done.\n${label}\n{"do":"rename_chat","chat":"x","title":"y"}`).found, true, label);
  assert.match(read("renderer", "changes.js"), /\(\?:Conclavier\|Hermesona\) changes/);
  assert.match(read("src", "service.mjs"), /\(\?:Conclavier\|Hermesona\) changes/);
});

test("a step of the workspace file keeps the name it was recorded under", () => {
  assert.equal(MIGRATIONS.find((step) => step.version === 24).name, "Hermesona upgrading itself");
});
