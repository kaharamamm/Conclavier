// Where the person's Unity CLI is (H7, seeing the running app, D285): its
// own folder first, then the alias Windows puts in WindowsApps when it is
// installed from the Store or winget. Only looked for; nothing is run here.

import { existsSync } from "node:fs";
import { join } from "node:path";

export function findUnityCli(env = process.env, exists = existsSync) {
  const local = env.LOCALAPPDATA;
  if (typeof local !== "string" || local === "") return null;
  for (const path of [join(local, "Unity", "bin", "unity.exe"), join(local, "Microsoft", "WindowsApps", "unity.exe")]) if (exists(path)) return path;
  return null;
}
