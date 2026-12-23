// Conclavier - the workspace.
//
//     npm start                              your workspace, in %APPDATA%\Conclavier,
//                                            started by its starter (start.mjs)
//     npx electron . --data-dir=<folder>     a workspace kept in another folder,
//                                            for trying things without touching yours
//
// From its starter (H7, Conclavier upgrading itself, D301): --starter=<folder>,
// where the app leaves what the starter is to do next and reads what it saw;
// --started=<file>, written once the workspace is open, so that the starter
// knows an upgraded version opened; --trial, a try of an upgrade on a copy of
// the person's workspace.
//
// A local-first desktop workspace: projects, conversations, files and an
// activity ledger, kept on this computer. Since H1 a direct chat can talk
// with Claude, through the person's own Claude Code, installed and signed in
// by them: when they send a message, it is given to Claude Code, which sends
// it to Anthropic on their Claude plan. This app never sees that sign-in, and
// gives Claude Code no tool and no file. Coding sessions run Codex (OpenAI's
// coding agent, installed with npm) when the person starts one: Codex sends
// the person's tasks to OpenAI under its own ChatGPT sign-in, which this app
// never reads, and runs its commands in Windows' MXC sandbox, confined to a
// folder made for the session. Nothing of Codex starts until the person
// presses Check or starts a session on a Codex connection. This app does not
// start or touch the ChatGPT-to-Claude bridge or its control window (bridge/,
// window/), which keep working as before.

import { writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { app, dialog } from "electron";
import { createClaudeAdapter } from "./src/claude/adapter.ts";
import { CLAUDE_ADAPTER_ID } from "./src/claude/adapter.ts";
import { createCodexChatAdapter } from "./src/codex/chat.ts";
import { CODEX_CHAT_ADAPTER_ID } from "./src/codex/chat.ts";
import { nativeCodexPath, reviewedBuild } from "./src/codex/program.mjs";
import { createGeminiAdapter } from "./src/gemini/adapter.ts";
import { GEMINI_ADAPTER_ID } from "./src/gemini/adapter.ts";
import { geminiFolders, geminiKeyFolder } from "./src/gemini/program.ts";
import { dataHome, personFolder } from "./src/shell/home.mjs";
import { registerAppScheme } from "./src/shell/lockdown.mjs";
import { FOLDER_NAME } from "./src/folder/places.mjs";
import { startWorkspace, workspaceFile } from "./src/shell/window.mjs";
import { hasPending, lastBackup, setupNotOpened } from "./src/upgrade/files.mjs";

registerAppScheme();

app.setName("Conclavier");
// An installed copy is one app to Windows, under the name its shortcut has.
if (app.isPackaged) app.setAppUserModelId("games.mcvc.conclavier");
const dataDirArg = process.argv.find((arg) => arg.startsWith("--data-dir="));
// %APPDATA%\Conclavier, or the folder the app made under its old name.
app.setPath("userData", dataDirArg ? resolve(dataDirArg.slice("--data-dir=".length)) : dataHome(app.getPath("appData")));
const dataDir = app.getPath("userData");
// The browser engine's own caches go in a folder of their own, apart from
// the workspace.
app.setPath("sessionData", resolve(dataDir, "session"));
const devTools = process.argv.includes("--devtools");
const flag = (name) => process.argv.find((arg) => arg.startsWith(`--${name}=`))?.slice(name.length + 3) ?? null;
const starter = flag("starter") ? resolve(flag("starter")) : null;
const startedFile = flag("started") ? resolve(flag("started")) : null;
const trial = process.argv.includes("--trial");
// Where Node is, from the starter: an update's packages are fetched with its npm (D333).
const node = flag("node") ? resolve(flag("node")) : null;

// Codex: its native program by absolute path, checked against the build
// reviewed for this app before every start. Its own folder (settings and its
// sign-in), the TEMP of its commands, and the folders of coding sessions are
// kept apart in the workspace's folder, and none of them is in the system's
// temp folder, which Codex's settings deny to its commands.
const codex = {
  command: nativeCodexPath({ appData: process.env.APPDATA }) ?? join(dataDir, "codex-not-found", "codex.exe"),
  build: reviewedBuild(),
  codexHome: join(dataDir, "codex-home"),
  commandTemp: join(dataDir, "codex-command-temp"),
  root: join(dataDir, "coding-sessions"),
};

// Claude, through the person's own Claude Code. It runs in an empty folder of
// this app's own and keeps nothing there.
// With the person's own setup (D305): their settings, plugins and servers,
// minus what they have not said yes to, read when Claude Code starts.
let ownSetup = null;
const claude = createClaudeAdapter({
  directory: join(dataDir, "claude-chat"),
  own: () => ownSetup?.claudeLimits() ?? null,
  loaded: (plugins) => ownSetup?.claudeLoaded(plugins) ?? false,
  log: (message) => console.error(`[conclavier] ${message}`),
});

// ChatGPT, through the person's own Codex, signed in with ChatGPT: a Codex
// of its own for chats, with its own folder (apart from the coding
// sessions'), its tools off, in an empty folder, keeping no thread.
const chatgpt = createCodexChatAdapter({
  command: codex.command,
  build: codex.build,
  codexHome: join(dataDir, "codex-chat-home"),
  commandTemp: join(dataDir, "codex-chat-command-temp"),
  room: join(dataDir, "codex-chat-room"),
  // On an API key, where the person chose one (D345): a folder of its own.
  keyHome: join(dataDir, "codex-key-home"),
  keyTemp: join(dataDir, "codex-key-command-temp"),
  log: (message) => console.error(`[conclavier] ${message}`),
});

// Gemini, through the person's own Antigravity CLI, on their Google plan: its
// settings and sign-in in a folder of this app's own, in an empty folder.
// Its folder is "<home>/.gemini" in a home folder of this app's own, which
// "agy usage" reads to say what is left of the plan (H3).
const geminiPlace = geminiFolders(dataDir);
const gemini = createGeminiAdapter({
  geminiDir: geminiPlace.geminiDir,
  geminiHome: geminiPlace.home,
  room: join(dataDir, "gemini-room"),
  keyDir: geminiKeyFolder(dataDir),
  log: (message) => console.error(`[conclavier] ${message}`),
});

async function start() {
  const own = (name) => personFolder(name, (one) => app.getPath(one), homedir());
  // Your Claude Code chats (H6): Claude Code's own folder, only read.
  const workspace = await startWorkspace({ dataDir, devTools, codex, adapters: [claude, chatgpt, gemini], claudeProjects: join(homedir(), ".claude", "projects"),
    // Programs Claude Code uses (D271): its settings file, only read, and of it only the programs.
    claudeCodeSettings: join(homedir(), ".claude.json"),
    // The person's services (H6): a key on this computer is read by its one
    // name, only on the person's press; makes go out only on their yes.
    services: { envKey: (name) => process.env[name], fetch: globalThis.fetch },
    upgrade: { state: starter, trial, node, lookAtStart: true, installed: app.isPackaged ? { version: app.getVersion(), elsewhere: Boolean(dataDirArg) } : null },
    // One folder for every AI (D349): in Documents until the person chooses,
    // or beside a workspace that was started with a place of its own.
    folder: {
      root: dataDirArg ? join(dataDir, "files") : join(own("documents").path, FOLDER_NAME),
      rootKnown: Boolean(dataDirArg) || own("documents").known,
      homes: ["home", "documents", "desktop", "downloads"].map((name) => own(name).path),
      denied: [dataDir, app.getPath("temp"), app.getPath("appData"), ...[".codex", ".claude", ".gemini", ".ssh"].map((name) => join(homedir(), name))],
    },
    // The person's own setup of each AI (D305), read by name from their home.
    ownSetup: { home: homedir(), bind: (book) => { ownSetup = book; } },
    // First-run help (H8): the lines that sign this app's own folders in, in
    // PowerShell. The person runs them; the app runs none.
    codexVersion: reviewedBuild()?.version ?? null,
    signInLines: {
      [CLAUDE_ADAPTER_ID]: "claude auth login",
      [CODEX_CHAT_ADAPTER_ID]: `$env:CODEX_HOME="${join(dataDir, "codex-chat-home")}"; codex login`,
      [GEMINI_ADAPTER_ID]: `agy acp --login --gemini-dir "${geminiPlace.geminiDir}"`,
    },
  });
  // The starter's sign that this version opened (D301).
  if (startedFile) {
    try {
      writeFileSync(startedFile, new Date().toISOString());
      workspace.followUpgrade();
    } catch (error) {
      console.error(`[conclavier] the starter could not be told the app opened: ${error?.message ?? error}`);
    }
  }
  app.on("second-instance", () => {
    if (workspace.win.isDestroyed()) return;
    if (workspace.win.isMinimized()) workspace.win.restore();
    workspace.win.show();
    workspace.win.focus();
  });
  // Closing the window ends the program, once Codex, if it runs, has ended.
  // Everything else was already saved.
  app.on("window-all-closed", () => {
    workspace
      .stop()
      .catch((error) => console.error(`[conclavier] closing: ${error?.message ?? error}`))
      .then(() => workspace.installUpdate())
      // An update whose setup did not start: this version opens again and says so.
      .then((started) => started === false && app.relaunch(), (error) => console.error(`[conclavier] the update: ${error?.message ?? error}`))
      .finally(() => app.quit());
  });
}

// A workspace that cannot be opened is left exactly as it is, and the reason
// is shown. It is never replaced by an empty one.
function failed(error) {
  const where = workspaceFile(dataDir);
  // Under its starter, an upgraded version that does not open is taken back
  // by the starter, which shows the reason when the version before opens.
  if (startedFile) {
    console.error(`[conclavier] could not open the workspace: ${String(error?.message ?? error)}`);
    if (trial || (starter && hasPending(starter))) {
      app.exit(1);
      return;
    }
  }
  // After the starter went back from an upgrade, the workspace may be the one the new version left.
  const back = starter && !trial ? lastBackup(starter) : null;
  if (back) {
    dialog.showErrorBox("Conclavier could not open your workspace", `${String(error?.message ?? error)}\n\nThe workspace file:\n${where}\n\nAn upgrade did not start and was undone, but the workspace could not be put back. Its copy from just before the upgrade is:\n${back}\n\nClose Conclavier, put that copy in place of the workspace file, then start it again.`);
    app.exit(1);
    return;
  }
  // An installed copy that was just updated: how the person goes back.
  let updated = null;
  try {
    updated = app.isPackaged ? setupNotOpened(dataDir, app.getVersion()) : null;
  } catch (failure) {
    console.error(`[conclavier] the update's note could not be read: ${failure?.message ?? failure}`);
  }
  if (updated) {
    dialog.showErrorBox(`Conclavier ${app.getVersion()} could not open your workspace`, `${String(error?.message ?? error)}\n\nIt was just updated from ${updated.before}, and your workspace was copied first. How to go back is written in:\n${updated.note}`);
    app.exit(1);
    return;
  }
  dialog.showErrorBox("Conclavier could not open your workspace", `${String(error?.message ?? error)}\n\nThe workspace file:\n${where}\n\nNothing in it was changed.`);
  app.exit(1);
}

// Nothing is awaited at the top of this file: Electron becomes ready only once
// its entry point has finished.
if (!app.requestSingleInstanceLock()) {
  // One window per workspace. A second start brings the first one forward.
  // Under its starter it says so by its exit code, so that the starter never
  // takes it for an upgrade that does not open (D301).
  if (startedFile) app.exit(75);
  else app.quit();
} else {
  start().catch(failed);
}
