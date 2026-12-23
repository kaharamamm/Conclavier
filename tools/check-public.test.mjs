// node --test tools/check-public.test.mjs
import assert from "node:assert/strict";
import { test } from "node:test";
import { lookAt, wordsOf } from "./check-public.mjs";

const kinds = (path, text, more) => lookAt(path, text, more).map((one) => one.kind);
const J = (...parts) => parts.join("");

test("what may not be public is found, with its line and never its words", () => {
  const key = J("sk-", "ant-api03-", "Zq8".repeat(14));
  assert.deepEqual(lookAt("a.mjs", `fine\nconst k = "${key}";`), [{ line: 2, kind: "looks like a key" }]);
  for (const path of [J("C:\\\\Users\\\\", "somebody\\\\x"), J("C:/Users/", "somebody/x"), J("/home/", "somebody/x")]) assert.deepEqual(kinds("a.mjs", `"${path}"`), ["a folder of somebody's computer"], path);
  assert.deepEqual(kinds("a.md", J("write to someone", "@company.com")), ["an email address"]);
  assert.deepEqual(kinds("a.mjs", "the Secret-Thing project", { words: ["secret-thing"] }), ["a private word"]);
  assert.deepEqual(kinds("a.mjs", "secretthings", { words: ["secret"] }), [], "a word inside another is another word");
  const owner = J("kahara", "mamm");
  const words = [owner];
  assert.deepEqual(kinds("a.md", `https://github.com/${owner}/Conclavier/releases`, { words }), [], "the public repository's own address");
  for (const text of [owner, `${owner}/Conclavier-private`, `${owner}/Other`, `by ${owner}, ${owner}/Conclavier`]) assert.deepEqual(kinds("a.md", text, { words }), ["a private word"], text);
});

test("what stands for anybody passes", () => {
  for (const text of [String.raw`C:\Users\<name>\AppData`, String.raw`C:\\Users\\x\\bin`, "mcvcgamesdev@gmail.com", "you@example.com", "https://user:pw@host.example.com/x", "git@github.com:a/b.git", J("sk-", "abcdefghijklmnopqrstuvwxyz123456789")]) assert.deepEqual(kinds("a.mjs", text), [], text);
  assert.deepEqual(kinds("workspace/licences/a.txt", J("Some Author <author", "@somewhere.org>")), [], "the authors of others' work are named as their licences ask");
});

test("a link of a document has to lead to something that is there", () => {
  const names = new Set(["README.md", "docs/a.png", "workspace/src/x.mjs"]);
  assert.deepEqual(kinds("README.md", '[a](docs/a.png) <img src="docs/a.png"> [b](workspace/src) [c](#top) [d](https://x.example)', { names }), []);
  assert.deepEqual(kinds("README.md", "[a](docs/HANDOFF.md)", { names }), ["a link that leads nowhere"]);
  assert.deepEqual(kinds("workspace/A.md", "[a](../README.md) [b](../docs/STATE.md)", { names }), ["a link that leads nowhere"]);
});

test("the list of words leaves out its notes", () => {
  assert.deepEqual(wordsOf("# note\n\n one \ntwo"), ["one", "two"]);
});
