// What the tests share. Every test works in a folder of its own under the
// system's temp folder and removes it afterwards. No test opens the
// workspace of the person whose computer this is.

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createWorkspaceService } from "../../src/service.mjs";
import { openDatabase } from "../../src/store/db.mjs";

export const TEST_DATA_PREFIX = "hermesona-o1-test-";

const here = dirname(fileURLToPath(import.meta.url));
export const PACKAGE_DIR = join(here, "..", "..");
export const FIXTURES_DIR = join(PACKAGE_DIR, "fixtures");

// A clock that moves on by one second each time it is read, so that the
// order of things does not depend on how fast the test ran.
export function tickingClock(start = "2026-11-13T09:00:00.000Z") {
  let at = Date.parse(start);
  return () => {
    at += 1_000;
    return new Date(at);
  };
}

export function tempWorkspace(label) {
  const dir = mkdtempSync(join(tmpdir(), `${TEST_DATA_PREFIX}${label}-`));
  const file = join(dir, "workspace", "workspace.db");
  const opened = [];
  return {
    dir,
    file,
    // Opens the workspace as the app does at its start.
    open({ now = tickingClock(), migrations = undefined, adapters = undefined, requestLimits = undefined, signIn = undefined, skillsHome = undefined, accountsHome = undefined, usualAccountDirs = undefined, services = undefined, ownHome = undefined, signInLines = undefined } = {}) {
      const db = openDatabase({ file, now, migrations });
      opened.push(db);
      const service = createWorkspaceService({ db, now, fixturesDir: FIXTURES_DIR, appInfo: { version: "test" }, ...(adapters ? { adapters } : {}), ...(requestLimits ? { requestLimits } : {}), ...(signIn ? { signIn } : {}), ...(skillsHome ? { skillsHome } : {}), ...(accountsHome ? { accountsHome } : {}), ...(usualAccountDirs ? { usualAccountDirs } : {}), ...(services ? { services } : {}), ...(ownHome ? { ownHome } : {}), ...(signInLines ? { signInLines } : {}) });
      service.bootstrap();
      return { db, service };
    },
    remove() {
      for (const db of opened) db.close();
      rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    },
  };
}

// Runs the body with a workspace folder and removes the folder whatever happens.
export async function withWorkspace(label, body) {
  const workspace = tempWorkspace(label);
  try {
    return await body(workspace);
  } finally {
    workspace.remove();
  }
}
