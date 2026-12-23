// Writes THIRD-PARTY-NOTICES.txt: every part Conclavier ships that somebody
// else made, with its licence's text. Settings, Your Conclavier shows it and
// the installer carries it. Run it when a package changes:
//
//     npm run notices
//
// A test (test/h8-about.test.mjs) fails when the file names other versions
// than package-lock.json does.

import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (...path) => readFileSync(join(root, ...path), "utf8").replace(/\r\n/g, "\n").trim();
const own = JSON.parse(read("package.json"));

// Packages that carry no licence file of their own: its text, from the
// project's own repository at the version used.
const TEXTS = { "sherpa-onnx-node": "sherpa-onnx.txt", "sherpa-onnx-win-x64": "sherpa-onnx.txt" };

function part(name) {
  const folder = join(root, "node_modules", name);
  const said = JSON.parse(readFileSync(join(folder, "package.json"), "utf8"));
  const file = readdirSync(folder).find((one) => /^(licen[cs]e|copying)(\.|-|$)/i.test(one));
  const text = file ? readFileSync(join(folder, file), "utf8").replace(/\r\n/g, "\n").trim() : TEXTS[name] ? read("licences", TEXTS[name]) : null;
  if (!text) throw new Error(`${name} has no licence text. Put it in licences/ and name it in scripts/notices.mjs.`);
  return { name, version: said.version, licence: said.license ?? "see its text", text };
}

// What the app runs with, and what those bring along that is installed here.
const names = new Set(["electron"]);
const add = (name) => {
  if (names.has(name) || !existsSync(join(root, "node_modules", name))) return;
  names.add(name);
  const said = JSON.parse(readFileSync(join(root, "node_modules", name, "package.json"), "utf8"));
  for (const next of Object.keys({ ...said.dependencies, ...said.optionalDependencies })) add(next);
};
for (const name of Object.keys(own.dependencies ?? {})) add(name);

const parts = [...names].map(part);
// Inside sherpa-onnx-win-x64, as files of their own.
parts.push({ name: "onnxruntime", version: "1.28.2", licence: "MIT", text: `${read("licences", "onnxruntime.txt")}\n\n${read("licences", "onnxruntime-third-party-notices.txt")}` });
parts.sort((a, b) => a.name.localeCompare(b.name));

const rule = "-".repeat(72);
const lines = [
  `Open-source parts of ${own.productName}`,
  "",
  `${own.productName} itself is under the licence in its LICENSE file. The parts below are other people's work,`,
  "each under its own licence. Electron also holds Chromium and Node.js: their licences are in",
  "LICENSES.chromium.html, beside Electron's program.",
  "",
  `Parts: ${parts.length}`,
  "",
  ...parts.flatMap((one) => [rule, `${one.name} ${one.version} (${one.licence})`, "", one.text, ""]),
];
writeFileSync(join(root, "THIRD-PARTY-NOTICES.txt"), lines.join("\n"));
console.log(`THIRD-PARTY-NOTICES.txt: ${parts.map((one) => `${one.name} ${one.version}`).join(", ")}`);
