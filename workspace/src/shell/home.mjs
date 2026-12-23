// Where the person's workspace is kept: %APPDATA%\Conclavier. Until 21 December
// 2026 the app was called Hermesona (D342), and a workspace made under that
// name stays where it is: it is found there, never moved, and never left
// behind for an empty one. The app and its starter both ask here, so that
// they always mean the same folder.

import { existsSync } from "node:fs";
import { join } from "node:path";

export const APP_FOLDER = "Conclavier";
export const OLD_FOLDER = "Hermesona";

// One of the person's own folders, as Windows names it. Where Windows has none
// (moved to a drive that is not here, or taken away), the app opens all the
// same: the usual place in their home stands in for it, and `known` says so.
export function personFolder(name, getPath, home) {
  try {
    return { path: getPath(name), known: true };
  } catch {
    return { path: name === "home" ? home : join(home, name[0].toUpperCase() + name.slice(1)), known: false };
  }
}

export function dataHome(appData, exists = existsSync) {
  const old = join(appData, OLD_FOLDER);
  return exists(join(old, "workspace", "workspace.db")) ? old : join(appData, APP_FOLDER);
}
