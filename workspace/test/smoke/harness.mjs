// For the scripts that run inside Electron: make every failure end the
// program with a message on the terminal, and keep everything they write out
// of the owner's own folders.
//
// Left alone, Electron shows a failure of its main process in a dialog box and
// waits for someone to press OK. A script that nobody is watching would then
// sit there for ever, with a box on the screen. Import this first.

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { app, dialog } from "electron";

dialog.showErrorBox = (title, content) => {
  console.error(`[electron] ${title}: ${content}`);
};

function fail(kind, error) {
  console.error(`${kind}: ${error?.stack ?? error}`);
  app.exit(1);
}
process.on("uncaughtException", (error) => fail("uncaught exception", error));
process.on("unhandledRejection", (error) => fail("unhandled rejection", error));

// Nothing here should take minutes. If it does, say so and stop.
export function giveUpAfter(seconds) {
  setTimeout(() => {
    console.error(`gave up after ${seconds} seconds`);
    app.exit(2);
  }, seconds * 1_000).unref();
}

export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// A check's window is shown, because a window that is never shown does not
// paint, but far outside every screen, with no taskbar button and never
// focused: the person keeps their own screen while a check runs.
export function showOffScreen(win) {
  win.setSkipTaskbar(true);
  win.setPosition(-32000, -32000);
  win.showInactive();
  win.setPosition(-32000, -32000);
}

export async function until(condition, timeoutMs = 8_000, stepMs = 25) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if (await condition()) return true;
    if (Date.now() > deadline) return false;
    await sleep(stepMs);
  }
}

// A folder for this run's workspace and for the browser engine's own files,
// under the system's temp folder. Must be called before Electron is ready.
// The workspace of the person whose computer this is, in %APPDATA%\Conclavier,
// is never opened by a test.
export function throwawayData(label, given = null) {
  const dir = given ?? mkdtempSync(join(tmpdir(), `hermesona-o1-${label}-`));
  app.setPath("userData", dir);
  app.setPath("sessionData", join(dir, "session"));
  return {
    dir,
    remove() {
      try {
        rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
      } catch {
        // Left to the system's temp cleaning.
      }
    },
  };
}
