// Writes the SHA-512 of the setup `npm run dist` made beside it, as
// "<setup>.sha512": a release carries both, and an installed Conclavier keeps
// a setup only if it has the sum its release names (src/upgrade/releases.mjs).

import { createHash } from "node:crypto";
import { createReadStream, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { RELEASES, setupName } from "../src/upgrade/releases.mjs";

const PACKAGE = fileURLToPath(new URL("..", import.meta.url));
const { version } = JSON.parse(readFileSync(join(PACKAGE, "package.json"), "utf8"));
const setup = join(PACKAGE, "dist", setupName(version));
const hash = createHash("sha512");
for await (const chunk of createReadStream(setup)) hash.update(chunk);
writeFileSync(`${setup}.sha512`, `${hash.digest("hex")}  ${setupName(version)}\n`);
console.log(`${setupName(version)}.sha512 written`);
if (RELEASES === null) console.log("NOTE: src/upgrade/releases.mjs names no public repository, so this setup will not update itself.");
