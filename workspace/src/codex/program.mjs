// Which Codex program this app starts, and how it knows that it is that one.
//
// The program is Codex's own native executable inside the npm package, named
// by its absolute path: never `codex.cmd`, which needs a shell, and never a
// name looked up on PATH. Before every start its bytes are hashed and must be
// those of a build reviewed for this app; after it starts, the version it
// reports must be that build's. Anything else: it is not started, or it is
// ended at once.

import { createHash } from "node:crypto";
import { createReadStream, lstatSync, realpathSync } from "node:fs";
import { join } from "node:path";

// Builds reviewed for this app. The SHA-256 is of codex.exe as installed by
// `npm install -g @openai/codex@<version>`, checked together with its
// Authenticode signature (valid, OpenAI OpCo, LLC). One build per platform:
// 0.163.0 (2692c8c7…0993, 20 November 2026) was replaced by 0.177.4 on
// 14 December 2026, after its features and protocol were compared with
// 0.163.0's at their source tags and it was run in the check folder.
export const REVIEWED_BUILDS = Object.freeze([Object.freeze({ version: "0.177.4", platform: "win32-x64", sha256: "a7e945068d6eee4c2f6ffbaf0e7532fb1f2fbee787f87c967c0303d81a19b03b" })]);

// Where the npm package of Codex keeps its native program on Windows.
export function nativeCodexPath({ appData }) {
  if (typeof appData !== "string" || appData === "") return null;
  return join(appData, "npm", "node_modules", "@openai", "codex", "node_modules", "@openai", "codex-win32-x64", "vendor", "x86_64-pc-windows-msvc", "bin", "codex.exe");
}

// The build Codex is expected to be, for this platform, or null.
export function reviewedBuild({ platform = process.platform, arch = process.arch } = {}) {
  return REVIEWED_BUILDS.find((build) => build.platform === `${platform}-${arch}`) ?? null;
}

export function sha256Of(path) {
  return new Promise((resolve, reject) => {
    const hash = createHash("sha256");
    const stream = createReadStream(path);
    stream.on("error", reject);
    stream.on("data", (chunk) => hash.update(chunk));
    stream.on("end", () => resolve(hash.digest("hex")));
  });
}

// What a person can put right themselves is said as it is, with nothing before it.
const plain = (message) => Object.assign(new Error(message), { plain: true });
export const startFailure = (error, said = error?.message ?? String(error)) => (error?.plain ? said : `Codex could not be started: ${said}`);

// Whether the program at `path` is `build`: a plain file, not a link, whose
// bytes have the build's SHA-256. Throws, saying why, when it is not.
export async function verifyProgram(path, build) {
  if (!build) throw new Error("No build of Codex has been reviewed for this computer, so none is started.");
  let info;
  try {
    info = lstatSync(path);
  } catch {
    throw plain(`Codex was not found on this computer. Install version ${build.version} (npm install -g @openai/codex@${build.version}), then try again.`);
  }
  if (!info.isFile() || info.isSymbolicLink()) throw new Error(`${path} is not a plain file, so it is not started.`);
  if (realpathSync.native(path).toLowerCase() !== path.toLowerCase()) throw new Error(`${path} leads somewhere else, so it is not started.`);
  const sha256 = await sha256Of(path);
  if (sha256 !== build.sha256) throw plain(`The Codex on this computer is not version ${build.version}, the one Conclavier works with, so it is not started. Install it (npm install -g @openai/codex@${build.version}), then try again.`);
  return { version: build.version, sha256 };
}
