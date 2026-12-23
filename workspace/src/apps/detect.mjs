// What a project's running app is, found from its own files (H7, seeing the
// running app, D284, D285): read only, nothing run to find out.
//
//   - A Unity game: ProjectSettings/ProjectVersion.txt names its Editor.
//   - An Electron app: package.json has Electron among its packages; it is
//     started from the copy's own Electron.
//   - A web app: package.json has a "dev" script, or else a "start" script;
//     it is started with that script, and the address it prints is the app.
//   - Anything else has none until the person says what it is.
//
// The person's own choice, in the project's card, comes before what is found.

import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";

export const APP_KINDS = Object.freeze(["web", "electron", "unity", "none"]);
export const START_MAX = 400;
const FILE_MOST = 256 * 1024;

function readSmall(path) {
  try {
    if (statSync(path).size > FILE_MOST) return null;
    return readFileSync(path, "utf8");
  } catch {
    return null;
  }
}

// What the project's files say, or { kind: "none" }.
export function findApp(folder) {
  if (typeof folder !== "string" || folder === "") return { kind: "none", start: "", found: "" };
  const version = readSmall(join(folder, "ProjectSettings", "ProjectVersion.txt"));
  if (version !== null) {
    const editor = /m_EditorVersion:\s*([0-9][0-9A-Za-z.]{2,30})/.exec(version)?.[1] ?? null;
    return { kind: "unity", start: "", found: "ProjectSettings/ProjectVersion.txt", ...(editor ? { editor } : {}) };
  }
  const text = readSmall(join(folder, "package.json"));
  if (text === null) return { kind: "none", start: "", found: "" };
  let pkg;
  try {
    pkg = JSON.parse(text);
  } catch {
    return { kind: "none", start: "", found: "" };
  }
  if (pkg === null || typeof pkg !== "object") return { kind: "none", start: "", found: "" };
  const has = (name) => [pkg.dependencies, pkg.devDependencies].some((list) => list && typeof list === "object" && typeof list[name] === "string");
  const scripts = pkg.scripts && typeof pkg.scripts === "object" ? pkg.scripts : {};
  if (has("electron")) return { kind: "electron", start: "", found: "package.json: Electron among its packages" };
  if (typeof scripts.dev === "string") return { kind: "web", start: "npm run dev", found: `package.json: a dev script${/\bvite\b/.test(scripts.dev) ? " with Vite" : ""}` };
  if (typeof scripts.start === "string") return { kind: "web", start: "npm start", found: "package.json: a start script" };
  return { kind: "none", start: "", found: "" };
}

// The app a run's steps see: the person's choice, or else what was found.
export function appOf(rules, found) {
  const chosen = rules?.app?.kind ?? null;
  const kind = APP_KINDS.includes(chosen) ? chosen : (found?.kind ?? "none");
  const start = kind === "web" ? (rules?.app?.start || (found?.kind === "web" ? found.start : "")) : "";
  return { kind: kind === "web" && start === "" ? "none" : kind, start, chosen: chosen !== null, found: chosen === null ? (found?.found ?? "") : "", unityAsk: rules?.app?.unityAsk !== false, ...(found?.editor ? { editor: found.editor } : {}) };
}
