// About Conclavier (H8): read from the app's own files, never from the code.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { aboutInfo, aboutSites, licenceText, noticesText, readNotice } from "../src/shell/about.mjs";

const PACKAGE_DIR = join(dirname(fileURLToPath(import.meta.url)), "..");

test("NOTICE says who makes it, its licence and the contact, read line by line", () => {
  const read = readNotice("Thing\nCopyright (c) 2026 A Person, doing business as A Studio\nLicensed under the Studio License 1.1 (see LICENSE).\nContact (permissions, security reports): someone@example.invalid\n");
  assert.deepEqual(read, { maker: "A Person, doing business as A Studio", year: "2026", licence: "Studio License 1.1", contact: { address: "someone@example.invalid", for: "permissions, security reports" } });
  assert.deepEqual(readNotice(""), { maker: null, year: null, licence: null, contact: null });
});

test("the app's own files: the version of package.json, the NOTICE beside it or one folder up, and the parts inside", () => {
  const about = aboutInfo({ packageDir: PACKAGE_DIR, versions: { electron: "45.2.0", chrome: "1", node: "2" } });
  const own = JSON.parse(readFileSync(join(PACKAGE_DIR, "package.json"), "utf8"));
  assert.equal(about.version, own.version);
  assert.equal(about.name, "Conclavier");
  assert.equal(about.published, false);
  assert.ok(about.maker && about.licence && about.contact?.address, "NOTICE was read");
  assert.equal(about.hasLicence, true);
  assert.match(licenceText(PACKAGE_DIR), /License/);
  assert.equal(about.inside[0].name, "Electron 45.2.0");
  assert.ok(about.inside.some((part) => part.name.startsWith("sherpa-onnx ")));
  assert.equal(about.year, "2026");
  assert.deepEqual(about.sites.map((site) => site.id), ["studio", "maker"]);
  assert.ok(about.sites.every((site) => site.host && site.name && !("address" in site)), "the page is given no address to open");
  assert.ok(aboutSites(PACKAGE_DIR).every((site) => site.address.startsWith("https://")));
  assert.ok(about.downloaded.length >= 1 && about.downloaded.every((model) => model.name && model.licence));
});

test("the open-source licences are whole, and of the versions this app is built with", () => {
  const text = noticesText(PACKAGE_DIR);
  const lock = JSON.parse(readFileSync(join(PACKAGE_DIR, "package-lock.json"), "utf8")).packages;
  for (const name of ["electron", "sherpa-onnx-node", "sherpa-onnx-win-x64"]) assert.ok(text.includes(`\n${name} ${lock[`node_modules/${name}`].version} (`), `${name} changed: run npm run notices`);
  for (const words of ["onnxruntime ", "Copyright (c) Electron contributors", "Apache License", "Copyright (c) Microsoft Corporation"]) assert.ok(text.includes(words), words);
});

test("a copy without NOTICE or LICENSE says nothing it does not know", () => {
  const dir = mkdtempSync(join(tmpdir(), "h8-about-"));
  try {
    const pkg = join(dir, "app");
    mkdirSync(pkg);
    writeFileSync(join(pkg, "package.json"), JSON.stringify({ version: "9.9.9" }));
    const about = aboutInfo({ packageDir: pkg, versions: {} });
    assert.deepEqual([about.version, about.maker, about.licence, about.contact, about.hasLicence], ["9.9.9", null, null, null, false]);
    assert.equal(licenceText(pkg), null);
    assert.equal(noticesText(pkg), null);
    assert.deepEqual([about.sites, about.hasNotices], [[], false]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
