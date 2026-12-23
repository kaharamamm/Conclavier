// What the two test files of updates share (H8, D333): a bare repository that
// stands for GitHub, the folder Conclavier is developed in and the person's
// own copy on main, all in throwaway folders; and one start of an app.

import assert from "node:assert/strict";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { after as afterAll } from "node:test";
import { createGit, findGit } from "../../src/projects/git.mjs";

export const skip = findGit() ? false : "git is not installed here";
export const { git } = createGit();
export const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

export async function sh(cwd, ...args) {
  const done = await git(args, { cwd });
  assert.equal(done.code, 0, `git ${args.join(" ")}: ${done.err}`);
  return done.out.trim();
}
export const put = (folder, path, text) => {
  mkdirSync(join(folder, path, ".."), { recursive: true });
  writeFileSync(join(folder, path), text);
};
export const read = (folder, path) => readFileSync(join(folder, path), "utf8").replace(/\r\n/g, "\n");
async function person(folder) {
  await sh(folder, "config", "user.name", "Person");
  await sh(folder, "config", "user.email", "person@example.invalid");
}

// "GitHub" (a bare repository), the folder Conclavier is developed in, and the
// person's own copy on main. Made once, and copied for each test.
async function makePlaces(base) {
  const hub = join(base, "hub.git");
  const dev = join(base, "dev");
  const copy = join(base, "copy");
  for (const folder of [hub, dev, copy]) mkdirSync(folder, { recursive: true });
  await sh(hub, "init", "--quiet", "--bare", "-b", "main");
  await sh(dev, "init", "--quiet", "-b", "main");
  await person(dev);
  put(dev, ".gitignore", "node_modules/\nnode_modules.next-*/\nnode_modules.before-*/\n");
  put(dev, "workspace/app.mjs", "export const v = 1;\n");
  put(dev, "workspace/package.json", '{ "version": "1" }\n');
  put(dev, "workspace/package-lock.json", '{ "lock": 1 }\n');
  await sh(dev, "add", ".");
  await sh(dev, "commit", "--quiet", "-m", "first");
  await sh(dev, "remote", "add", "origin", hub);
  await sh(dev, "push", "--quiet", "origin", "main");
  await sh(copy, "init", "--quiet", "-b", "main");
  await person(copy);
  await sh(copy, "remote", "add", "origin", hub);
  await sh(copy, "fetch", "--quiet", "origin", "main");
  await sh(copy, "reset", "--quiet", "--hard", "FETCH_HEAD");
  put(copy, "workspace/node_modules/part.txt", "old packages\n");
  return { hub, dev, copy };
}
let made = null;
const template = mkdtempSync(join(tmpdir(), "hermesona-updates-places-"));
afterAll(() => rmSync(template, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
export async function places(base) {
  made ??= makePlaces(template);
  await made;
  cpSync(template, base, { recursive: true });
  const at = { hub: join(base, "hub.git"), dev: join(base, "dev"), copy: join(base, "copy") };
  for (const folder of [at.dev, at.copy]) {
    const config = join(folder, ".git", "config");
    const text = readFileSync(config, "utf8");
    const url = /^(\s*url = ).*$/m;
    assert.match(text, url);
    writeFileSync(config, text.replace(url, (_, start) => start + at.hub.replace(/\\/g, "/")));
  }
  return at;
}
export async function publish(dev, message, files) {
  for (const [path, text] of Object.entries(files)) put(dev, path, text);
  await sh(dev, "add", ".");
  await sh(dev, "commit", "--quiet", "-m", message);
  await sh(dev, "push", "--quiet", "origin", "main");
  return sh(dev, "rev-parse", "HEAD");
}

export function workspaceOf(dataDir, value) {
  mkdirSync(join(dataDir, "workspace"), { recursive: true });
  const db = new DatabaseSync(join(dataDir, "workspace", "workspace.db"));
  db.exec("CREATE TABLE IF NOT EXISTS t (v INTEGER); DELETE FROM t;");
  db.prepare("INSERT INTO t (v) VALUES (?)").run(value);
  db.close();
}
export function valueOf(dataDir) {
  const db = new DatabaseSync(join(dataDir, "workspace", "workspace.db"));
  try {
    return db.prepare("SELECT v FROM t").get().v;
  } finally {
    db.close();
  }
}
// One start of an app each time: `plan(n)` says whether it opens.
export function launcher(plan) {
  const seen = [];
  const launch = ({ startedFile }) => {
    rmSync(startedFile, { force: true });
    const opens = plan(seen.length);
    seen.push(opens);
    if (opens) writeFileSync(startedFile, "open");
    return { refused: async () => false, running: { exited: Promise.resolve({ code: opens ? 0 : 1 }), stderr: () => (opens ? "" : "no such column: x"), end: async () => ({ ended: true }) }, waitStarted: async () => opens };
  };
  return { launch, seen };
}
