// A command line reaches cmd.exe as it was written, quotation marks and all (D357).

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { cmdLine } from "../src/codex/cmdline.mjs";

test("no quotation mark is left for a program's own quoting to change", () => {
  const made = cmdLine('node -e "1 + 1"');
  assert.deepEqual(made.command, ["C:\\Windows\\System32\\cmd.exe", "/d", "/s", "/c", "node -e %CONCLAVIER_QUOTE%1 + 1%CONCLAVIER_QUOTE%"]);
  assert.deepEqual(made.env, { CONCLAVIER_QUOTE: '"' });
  assert.deepEqual(cmdLine("npm test"), { shell: made.shell, args: ["/d", "/s", "/c", "npm test"], command: [made.shell, "/d", "/s", "/c", "npm test"], env: {} });
});

test("cmd reads the line as it was written", { skip: process.platform !== "win32" }, () => {
  const folder = mkdtempSync(join(tmpdir(), "conclavier-line-"));
  try {
    mkdirSync(join(folder, "a dir"));
    writeFileSync(join(folder, "a dir", "x.txt"), "hello");
    const said = (line) => {
      const { shell, args, env } = cmdLine(line);
      const ran = spawnSync(shell, args, { cwd: folder, env: { ...process.env, ...env }, encoding: "utf8" });
      return ran.status === 0 ? ran.stdout.trim() : `failed: ${ran.stderr}`;
    };
    assert.equal(said('echo "a b"'), '"a b"');
    assert.equal(said('type "a dir\\x.txt"'), "hello");
    assert.equal(said('node -p "1 + 1"'), "2");
    assert.equal(said(`node -e "console.log('x & y | z > w')"`), "x & y | z > w");
    assert.equal(said('for %i in ("a dir\\*.txt") do @type "%i"'), "hello");
    assert.deepEqual(said(`"${process.execPath}" -p "2 + 2" && echo "ok"`).split(/\s+/), ["4", '"ok"']);
    assert.equal(said('echo 100%"x"'), '100%"x"');
    assert.notEqual(said('echo "%TEMP%"'), '"%TEMP%"');
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});
