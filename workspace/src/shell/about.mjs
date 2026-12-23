// About Conclavier (H8): the version, who makes it, its licence and the
// third-party parts in it, for Settings › Your Conclavier. Everything is read
// from the files that come with the app (package.json, NOTICE, LICENSE and
// the parts' own package.json), never written into the code, so nothing of
// it is tied to one person's computer.

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { MODELS } from "../voice/catalog.mjs";

const readJson = (file) => {
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return null;
  }
};

// LICENSE and NOTICE sit beside the app's package.json in an installed copy,
// and one folder up in the repository.
export function fileOf(packageDir, name) {
  for (const folder of [packageDir, join(packageDir, "..")]) {
    const file = join(folder, name);
    if (existsSync(file)) return file;
  }
  return null;
}

// What NOTICE says, line by line: "Copyright (c) <year> <maker>", "Licensed
// under the <licence> (see LICENSE).", "Contact (<what for>): <address>".
export function readNotice(text) {
  const lines = String(text ?? "").split(/\r?\n/);
  const maker = lines.map((line) => /^Copyright \(c\) \d{4}(?:-\d{4})? (.+)$/.exec(line.trim())?.[1]).find(Boolean) ?? null;
  const licence = lines.map((line) => /^Licensed under the (.+?)(?: \(see LICENSE\))?\.?$/.exec(line.trim())?.[1]).find(Boolean) ?? null;
  const contactLine = lines.map((line) => /^Contact(?: \(([^)]*)\))?: (\S+@\S+)$/.exec(line.trim())).find(Boolean) ?? null;
  const year = lines.map((line) => /^Copyright \(c\) (\d{4}(?:-\d{4})?) /.exec(line.trim())?.[1]).find(Boolean) ?? null;
  return { maker, year, licence, contact: contactLine ? { address: contactLine[2], for: contactLine[1] ?? null } : null };
}

// Who makes it, on the web: the addresses package.json names, and only
// https ones. The window opens one by its id; the page never gives an address.
export function aboutSites(packageDir) {
  const own = readJson(join(packageDir, "package.json")) ?? {};
  return [
    { id: "studio", from: own.author },
    { id: "maker", from: own.contributors?.[0] },
  ].flatMap(({ id, from }) => {
    try {
      const url = new URL(from.url);
      return url.protocol === "https:" ? [{ id, name: String(from.name ?? ""), host: url.host, address: url.href }] : [];
    } catch {
      return [];
    }
  });
}

export function aboutInfo({ packageDir, versions = process.versions, published = false }) {
  const own = readJson(join(packageDir, "package.json")) ?? {};
  const noticeFile = fileOf(packageDir, "NOTICE");
  const notice = readNotice(noticeFile ? readFileSync(noticeFile, "utf8") : "");
  const part = (name) => readJson(join(packageDir, "node_modules", name, "package.json"));
  const electron = part("electron");
  const sherpa = part("sherpa-onnx-node");
  return {
    name: own.productName ?? "Conclavier",
    version: String(own.version ?? "0.0.0"),
    published,
    maker: notice.maker,
    licence: notice.licence,
    hasLicence: fileOf(packageDir, "LICENSE") !== null,
    hasNotices: existsSync(join(packageDir, "THIRD-PARTY-NOTICES.txt")),
    year: notice.year,
    sites: aboutSites(packageDir).map(({ id, name, host }) => ({ id, name, host })),
    contact: notice.contact,
    inside: [
      { name: `Electron ${versions.electron ?? electron?.version ?? ""}`.trim(), what: `with Chromium ${versions.chrome ?? ""} and Node.js ${versions.node ?? ""}`.replace(/ +/g, " ").trim(), licence: `${electron?.license ?? "MIT"}, and the licences of Chromium\u{2019}s parts` },
      ...(sherpa ? [{ name: `sherpa-onnx ${sherpa.version}`, what: "speech to text, on this computer", licence: sherpa.license ?? "" }] : []),
    ],
    downloaded: MODELS.map((model) => ({ name: model.label, by: model.by, licence: model.license })),
    yours: ["Claude Code", "Codex", "Antigravity CLI", "git", "Unity"],
  };
}

// The third-party parts' licences, whole (npm run notices writes the file).
export function noticesText(packageDir) {
  const file = join(packageDir, "THIRD-PARTY-NOTICES.txt");
  return existsSync(file) ? readFileSync(file, "utf8") : null;
}

// The licence's text, for the app's own text view.
export function licenceText(packageDir) {
  const file = fileOf(packageDir, "LICENSE");
  return file ? readFileSync(file, "utf8") : null;
}
