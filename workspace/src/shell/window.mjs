// The workspace's window, and the workspace behind it.
//
// Where things live:
//
//   - This file runs in Electron's main process. It opens the workspace file,
//     owns the window, and is the only place that talks to the service.
//   - The page (renderer/) displays and has controls. It is sandboxed, has no
//     Node, loads only its own files and the library's pictures and media,
//     and reaches this process through the named actions in preload.cjs.
//   - Everything the page asks for is checked here to have come from the
//     window's own page, and checked again by the service.
//
// The window starts nothing else: no bridge, no tunnel, no provider. It holds
// no key and makes no request to any network address.
//
// Requests to an adapter run here, in the request host, and nowhere else. The
// app that is started with `npm start` is given no adapter, so its host has
// nothing to run. What a request does reaches the page on one channel that
// only this process speaks on.

import { homedir, tmpdir } from "node:os";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, join } from "node:path";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { app, BrowserWindow, clipboard, dialog, ipcMain, Menu, nativeTheme, Notification, powerMonitor, powerSaveBlocker, safeStorage, screen, session, shell, systemPreferences } from "electron";
import { createAttention } from "./attention.mjs";
import { aboutInfo, aboutSites, licenceText, noticesText } from "./about.mjs";
import { createQueueSender } from "../requests/queue.mjs";
import { createTalks } from "../talk/engine.mjs";
import { ADAPTERS } from "../domain/capabilities.mjs";
import { createCodingHost } from "../codex/host.mjs";
import { createCodexRuntime } from "../codex/runtime.mjs";
import { resolveCodingLimits } from "../domain/coding.mjs";
import { createRequestHost } from "../requests/host.mjs";
import { createRelay } from "../relay/relay.mjs";
import { createRunEngine } from "../runs/engine.mjs";
import { createChecker } from "../projects/check.mjs";
import { COMMAND_MINUTES, createChatTools } from "../chat/tools.mjs";
import { createChatAsks } from "../chat/asks.mjs";
import { createProgramHost } from "../programs/host.mjs";
import { claudeCodePrograms, claudeCodeReader } from "../programs/claudecode.mjs";
import { codexServerCommands } from "../setup/own.mjs";
import { createServiceClient } from "../services/client.mjs";
import { programEnvironment, runProgram, startServer } from "../codex/process.mjs";
import { createCopies } from "../projects/copies.mjs";
import { createYourTools } from "../tools/yours.mjs";
import { createReleases } from "../upgrade/releases.mjs";
import { createUpdates } from "../upgrade/update.mjs";
import { createUpgrade } from "../upgrade/upgrade.mjs";
import { createGit } from "../projects/git.mjs";
import { createWorkspaceService } from "../service.mjs";
import { openDatabase } from "../store/db.mjs";
import { ACTION_NAMES, createHolds, perform } from "./actions.mjs";
import { confine, fromOwnPage, lockSession, lockedPreferences, servePages } from "./lockdown.mjs";
import { createVoice } from "../voice/voice.mjs";
import { createSites } from "./sites.mjs";
import { createAppViews } from "./appviews.mjs";
import { createAppRunner } from "../apps/runner.mjs";
import { createAppTools } from "../apps/tools.mjs";
import { findUnityCli } from "../apps/unitycli.mjs";
import { createPlaces } from "../folder/places.mjs";
import { createLibrary } from "../library/library.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const PACKAGE_DIR = join(here, "..", "..");
// The version in this app's package.json; the person sees it in Settings.
const ownVersion = () => {
  try {
    return String(JSON.parse(readFileSync(join(PACKAGE_DIR, "package.json"), "utf8")).version ?? "0.0.0");
  } catch {
    return "0.0.0";
  }
};
const HOST = "workspace";
// The same name is in preload.cjs.
export const REQUEST_EVENTS = "workspace:request-event";

// The page's files, by name. Nothing else is ever served.
const PAGE_FILES = {
  "index.html": "text/html; charset=utf-8",
  "style.css": "text/css; charset=utf-8",
  "frame.css": "text/css; charset=utf-8",
  "look.css": "text/css; charset=utf-8",
  "chat.css": "text/css; charset=utf-8",
  "places.css": "text/css; charset=utf-8",
  "settings.css": "text/css; charset=utf-8",
  "dialogs.css": "text/css; charset=utf-8",
  "frame.js": "text/javascript; charset=utf-8",
  "home.js": "text/javascript; charset=utf-8",
  "seen.js": "text/javascript; charset=utf-8",
  "project.js": "text/javascript; charset=utf-8",
  "accountspage.js": "text/javascript; charset=utf-8",
  "app.js": "text/javascript; charset=utf-8",
  "voice.js": "text/javascript; charset=utf-8",
  "aitools.js": "text/javascript; charset=utf-8",
  "chatasks.js": "text/javascript; charset=utf-8",
  "brief.js": "text/javascript; charset=utf-8",
  "brainstorm.js": "text/javascript; charset=utf-8",
  "plan.js": "text/javascript; charset=utf-8",
  "makes.js": "text/javascript; charset=utf-8",
  "upgrade.js": "text/javascript; charset=utf-8",
  "mcvc-games.svg": "image/svg+xml",
  "ownsetup.js": "text/javascript; charset=utf-8",
  "speech.js": "text/javascript; charset=utf-8",
  "voice-worklet.js": "text/javascript; charset=utf-8",
  "dom.js": "text/javascript; charset=utf-8",
  "logic.js": "text/javascript; charset=utf-8",
  "sidebar.js": "text/javascript; charset=utf-8",
  "find.js": "text/javascript; charset=utf-8",
  "conversation.js": "text/javascript; charset=utf-8",
  "runs.js": "text/javascript; charset=utf-8",
  "work.js": "text/javascript; charset=utf-8",
  "judges.js": "text/javascript; charset=utf-8",
  "push.js": "text/javascript; charset=utf-8",
  "changes.js": "text/javascript; charset=utf-8",
  "projects.js": "text/javascript; charset=utf-8",
  "skills.js": "text/javascript; charset=utf-8",
  "services.js": "text/javascript; charset=utf-8",
  "accounts.js": "text/javascript; charset=utf-8",
  "payment.js": "text/javascript; charset=utf-8",
  "claudecode.js": "text/javascript; charset=utf-8",
  "markdown.js": "text/javascript; charset=utf-8",
  "requests.js": "text/javascript; charset=utf-8",
  "coding.js": "text/javascript; charset=utf-8",
  "limits.js": "text/javascript; charset=utf-8",
  "memory.js": "text/javascript; charset=utf-8",
  "panels.js": "text/javascript; charset=utf-8",
  "inspector.js": "text/javascript; charset=utf-8",
  "dialogs.js": "text/javascript; charset=utf-8",
  "folder.js": "text/javascript; charset=utf-8",
};

const BACKGROUND = { dark: "#191c20", light: "#fbfaf7" };
const DEFAULT_SIZE = { width: 1536, height: 1000 };
const MIN_SIZE = { width: 720, height: 600 };

export const workspaceFile = (dataDir) => join(dataDir, "workspace", "workspace.db");

// Where the window was, if that place is still on a screen.
function startingBounds(saved) {
  const area = screen.getPrimaryDisplay().workAreaSize;
  const fallback = { width: Math.min(DEFAULT_SIZE.width, area.width), height: Math.min(DEFAULT_SIZE.height, area.height) };
  if (!saved || ![saved.x, saved.y, saved.width, saved.height].every(Number.isFinite)) return fallback;
  const visible = screen.getAllDisplays().some(({ workArea }) => saved.x < workArea.x + workArea.width - 80 && saved.x + saved.width > workArea.x + 80 && saved.y < workArea.y + workArea.height - 80 && saved.y >= workArea.y - 10);
  return visible ? { x: saved.x, y: saved.y, width: Math.max(saved.width, MIN_SIZE.width), height: Math.max(saved.height, MIN_SIZE.height) } : fallback;
}

// Opens the system browser at a sign-in page. The address is built in the
// main process from the adapter's own contract (auth/oauth.mjs); the page
// never supplies it. It is opened only if it is an https address, or, for a
// simulated sign-in, a plain one on this computer.
async function openSignInPage(address) {
  const url = new URL(address);
  const local = url.protocol === "http:" && url.hostname === "127.0.0.1";
  if (url.protocol !== "https:" && !local) throw new Error("A sign-in page is an https address.");
  await shell.openExternal(url.href);
}

// Opens the workspace kept in `dataDir` and shows it.
//
//   pickFiles, pickFolder, reveal   what the tests replace: the system's file and folder dialogs and
//                       its file manager. Everything after them is the same.
//   adapters            the adapters of this build. The app itself has none;
//                       the tests and the demonstration bring their own.
//   requestLimits       the app's own limits on a request, where they are not
//                       the defaults.
//   openBrowser         what the tests replace: opening the system browser at
//                       a sign-in page. The app itself has no adapter that
//                       signs in, so it never opens one.
//   signIn              what else signing in is given, for the tests.
//   codex               where Codex's app-server is: { command, prefixArgs,
//                       codexHome, commandTemp, root, build, simulated,
//                       limits }. The app (main.mjs) gives the native Codex of
//                       the npm package, checked against the reviewed `build`;
//                       the tests and the demonstration give the stand-in.
//                       Without one, no Codex is started and no coding session
//                       runs. With one, this program must hold the workspace
//                       alone: a second program on the same folder runs no Codex.
//
// Throws a StoreError, with nothing changed, when the workspace file cannot
// or must not be opened.
// A server of the person's own setup, as Services' Add would be given it.
function ownServerGiven(name, { claudeCodeSettings, home }) {
  const wanted = String(name ?? "").toLowerCase();
  const quote = (word) => (/\s/.test(word) ? `"${word}"` : word);
  const asGiven = (entry) => (isAbsolute(entry.command) ? { name: entry.name.slice(0, 40), line: entry.args.map(quote).join(" "), folder: { program: entry.command }, settings: entry.settings ?? null } : { name: entry.name.slice(0, 40), line: [entry.command, ...entry.args].map(quote).join(" "), settings: entry.settings ?? null });
  const fromClaude = claudeCodeSettings ? claudeCodePrograms(claudeCodeSettings).find((entry) => entry.name.toLowerCase() === wanted) : null;
  if (fromClaude) return asGiven(fromClaude);
  if (!home) return null;
  let text = "";
  try {
    text = readFileSync(join(home, ".codex", "config.toml"), "utf8");
  } catch {
    return null;
  }
  const fromCodex = codexServerCommands(text).find((entry) => entry.name.toLowerCase() === wanted);
  if (!fromCodex || fromCodex.args.some((word) => /(key|token|secret|password|credential|auth|bearer)\s*[=:]/i.test(word))) return null;
  if (isAbsolute(fromCodex.command) ? !/\.(exe|com)$/i.test(fromCodex.command) : /[\\/:]/.test(fromCodex.command)) return null;
  return asGiven(fromCodex);
}

export async function startWorkspace({ dataDir, show = true, devTools = false, size = null, pickFiles = null, pickFolder = null, pickSave = null, reveal = null, pastedPicture = null, prepare = null, adapters = ADAPTERS, requestLimits = {}, title = "Conclavier", openBrowser = null, signIn = {}, codex = null, skillsHome = join(homedir(), ".claude", "skills"), accountsHome = homedir(), usualAccountDirs = [join(homedir(), ".claude"), process.env.CLAUDE_CONFIG_DIR ?? null].filter(Boolean), claudeProjects = null, claudeCodeSettings = null, services = {}, voice: voiceOptions = {}, upgrade: upgradeOptions = {}, ownSetup: ownSetupOptions = null, signInLines = {}, codexVersion = null, folder: folderOptions = null, openPath = null }) {
  // Conclavier upgrading itself (H7, D301): the starter's folder where start.mjs
  // started this app, and whether this is a try of an upgrade, on a copy of
  // the person's workspace. `self` is this app's own repository.
  const starterState = typeof upgradeOptions.state === "string" ? upgradeOptions.state : null;
  const trial = upgradeOptions.trial === true;
  const selfRepo = upgradeOptions.self === undefined ? join(PACKAGE_DIR, "..") : upgradeOptions.self;
  await app.whenReady();

  const log = (message) => console.error(`[conclavier] ${message}`);
  // Codex, where this run was given one: one process, owned by this program.
  const codingLimits = codex ? resolveCodingLimits(codex.limits ?? {}) : null;
  const codexHome = codex ? (codex.codexHome ?? join(dataDir, "codex-home")) : null;
  // The TEMP and TMP of the commands Codex runs, which its settings deny.
  const commandTemp = codex ? (codex.commandTemp ?? join(dataDir, "codex-command-temp")) : null;
  const runtime = codex
    ? createCodexRuntime({
        command: codex.command,
        prefixArgs: codex.prefixArgs ?? [],
        codexHome,
        commandTemp,
        build: codex.build ?? null,
        simulated: codex.simulated === true,
        clientInfo: { name: "conclavier", title: "Conclavier", version: app.getVersion() },
        limits: codingLimits,
        // The workspace belongs to one program. Electron's lock is per data folder.
        exclusive: () => app.requestSingleInstanceLock(),
        log,
      })
    : null;
  const db = openDatabase({ file: workspaceFile(dataDir) });
  const service = createWorkspaceService({
    db,
    fixturesDir: join(PACKAGE_DIR, "fixtures"),
    // Conclavier's own version (H8): Electron started on a file, not on this
    // folder, gives its own version for app.getVersion().
    appInfo: { version: ownVersion() },
    signInLines,
    codexVersion,
    adapters: runtime ? [...adapters, runtime] : adapters,
    requestLimits,
    signIn: { openBrowser: openBrowser ?? openSignInPage, log, ...signIn },
    // The person's Claude Code skills, read and never written (H6).
    skillsHome,
    accountsHome,
    usualAccountDirs,
    // The person's own setup of each AI (D305): read by name from their home
    // folder, given only by the app's own start.
    ownHome: ownSetupOptions?.home ?? null,
    // The person's services (H6): keys protected by the system for the
    // person's account (DPAPI on Windows), under <data>/services. Only the
    // app's own start (main.mjs) gives the computer's environment and the
    // network; a check or the demo reaches neither.
    // null leaves Services out of the window: the visual check of the O1
    // baseline is measured without its sidebar row.
    services: services === null ? null : {
      dir: join(dataDir, "services"),
      protect: services.protect ?? { available: () => safeStorage.isEncryptionAvailable(), seal: (text) => safeStorage.encryptString(text), open: (bytes) => safeStorage.decryptString(bytes) },
      envKey: services.envKey ?? (() => undefined),
      fetch: services.fetch ?? (() => Promise.reject(new Error("this window reaches no service"))),
      ...(services.resolveProgram ? { resolveProgram: services.resolveProgram } : {}),
      // A try of an upgrade makes nothing with a service, so nothing can cost money (D301).
      trial,
    },
  });
  service.bootstrap();
  // Claude Code is started with the person's own setup through this (D305).
  ownSetupOptions?.bind?.(service.ownSetup());
  // The app's own tools for ChatGPT and Gemini (D267): listens on 127.0.0.1
  // only while an answer uses it.
  const relay = createRelay({ log: (message) => console.error(`[conclavier] ${message}`) });
  const host = createRequestHost({ book: service.requests, auth: service.auth, limits: service.requestLimits, log: (message) => console.error(`[conclavier] ${message}`), relay });
  // A request that an earlier run of the app left open is closed before
  // anything else: as not sent, or as handed over with an outcome not known.
  // It is never taken up again.
  try {
    host.recover();
  } catch (error) {
    console.error(`[conclavier] requests left open by an earlier run could not be closed: ${error?.stack ?? error}`);
  }
  // What waited in the queue when the app closed waits for the person now.
  try {
    service.queue.holdAll();
  } catch (error) {
    console.error(`[conclavier] the waiting messages could not be read: ${error?.stack ?? error}`);
  }
  // A connection on record as signed in, with no credentials held, is not
  // signed in. This version keeps none after it closes, so at every start
  // that is each of them, and the record is made to say so.
  try {
    service.auth.reconcile();
  } catch (error) {
    console.error(`[conclavier] the record of what is signed in could not be brought up to date: ${error?.stack ?? error}`);
  }
  // Real projects (H5): a run in a project with a linked folder works in a
  // copy of it under <data>/copies, never in, or around, the folders below.
  // The project's check runs in a Codex of its own, started in the copy, so
  // that its sandbox lets the check write there and nowhere else.
  const appFolders = [join(PACKAGE_DIR, ".."), PACKAGE_DIR, join(dataDir, "workspace"), join(dataDir, "imports"), join(dataDir, "codex-home"), join(dataDir, "codex-command-temp"), join(dataDir, "codex-chat-home"), join(dataDir, "codex-chat-command-temp"), join(dataDir, "codex-key-home"), join(dataDir, "codex-key-command-temp"), join(dataDir, "codex-check-home"), join(dataDir, "codex-check-command-temp"), join(dataDir, "codex-project-home"), join(dataDir, "codex-project-command-temp"), join(dataDir, "codex-app-home"), join(dataDir, "codex-app-command-temp"), join(dataDir, "services"), join(dataDir, "pasted"), join(dataDir, "voice"), join(homedir(), ".codex"), tmpdir()];
  // The speech models of the mic (H6), kept in the app's own folder.
  const voice = createVoice({ dir: join(dataDir, "voice"), log, ...voiceOptions });
  const checker = codex
    ? createChecker({
        // With the network, for a project's copy (H7): its own folder and
        // config.toml, so that neither kind ever reads the other's.
        makeRuntime: (workDir, { network = false, looks = false } = {}) =>
          createCodexRuntime({
            command: codex.command,
            prefixArgs: codex.prefixArgs ?? [],
            codexHome: join(dataDir, looks ? "codex-look-home" : network ? "codex-project-home" : "codex-check-home"),
            commandTemp: join(dataDir, looks ? "codex-look-command-temp" : network ? "codex-project-command-temp" : "codex-check-command-temp"),
            network,
            looks,
            cwd: workDir,
            build: codex.build ?? null,
            simulated: codex.simulated === true,
            clientInfo: { name: "conclavier", title: "Conclavier", version: app.getVersion() },
            limits: codingLimits,
            exclusive: () => app.requestSingleInstanceLock(),
            log,
          }),
        log,
      })
    : null;
  // What the AIs may use in every chat (H6): each chat's own folder under
  // <data>/chats, the person's settings, and commands run by the app in the
  // same kind of Codex sandbox as the project's check, one at a time.
  // What an AI of a chat asks the person (D265): a card in the chat.
  const chatAsks = createChatAsks({ db, records: service.records, tell: (conversationId) => tellChanged(conversationId) });
  chatAsks.recover();
  // Programs that offer tools (D266): started when an AI's answer uses one,
  // through codex/process.mjs; at an https address, through services/client.mjs.
  const programHost = service.programs()
    ? createProgramHost({ startServer, client: createServiceClient({ fetch: services?.fetch ?? (() => Promise.reject(new Error("this window reaches no service"))) }), environment: () => programEnvironment(process.env), clientVersion: app.getVersion(), log })
    : null;
  // The lead adds programs too (D271): with this host, and Claude Code's
  // programs read from the settings file main.mjs names (only read).
  if (programHost) service.manage.usePrograms({ host: programHost, claudeCodeList: claudeCodeReader(claudeCodeSettings) });
  // One folder for every AI (H8, D349): only the app's own start says where
  // it is until the person chooses; without that, each chat has its own.
  const folders = folderOptions
    ? createPlaces({
        db,
        records: service.records,
        defaultRoot: folderOptions.root,
        rootKnown: folderOptions.rootKnown ?? true,
        dir: join(dataDir, "folder-history"),
        rooms: join(dataDir, "rounds"),
        chatsRoot: join(dataDir, "chats"),
        forbidden: [...appFolders, ...["chats", "copies", "runs", "rounds", "folder-history", "services", "voice", "session", "claude-chat", "trial"].map((name) => join(dataDir, name))],
        denied: folderOptions.denied ?? [],
        homes: folderOptions.homes ?? [],
        // What the person undoes and the app has no copy of can be taken back there.
        trash: (path) => shell.trashItem(path),
        trial,
        tell: (conversationId) => tellChanged(conversationId),
        log,
      })
    : null;
  if (folders) {
    service.useFolders(folders);
    folders.recover().catch((error) => log(`what earlier answers did to their files could not be read: ${error?.message ?? error}`));
  }
  // The person's shared library (D350): looked through by every AI first.
  const library = folders ? createLibrary({ records: service.records, refusal: folders.libraryRefusal, tell: () => tellChanged(null), log }) : null;
  if (library) service.useLibrary(library);
  const chatTools = createChatTools({
    library,
    root: join(dataDir, "chats"),
    folders,
    programs: service.programs(),
    programHost,
    ownSetup: service.ownSetup(),
    notes: { read: (conversationId, noteId) => service.readImportedNote(conversationId, noteId) },
    sitesOf: (conversationId) => service.sitesOfChat(conversationId),
    drive: () => sites?.drive ?? null,
    research: () => sites?.research ?? null,
    asks: chatAsks,
    tell: (conversationId) => tellChanged(conversationId),
    forbidden: appFolders,
    policyOf: () => service.leadPolicy(),
    runCommand: checker ? ({ workDir, command }) => checker.run({ workDir, command, timeoutMs: COMMAND_MINUTES * 60_000 }) : null,
    records: service.records,
    log,
  });
  service.requests.useChatWork(chatTools.workFor);
  host.useChatTools(chatTools.hooksFor);
  service.useChatPictures(chatTools.ownsPicture);
  service.useChatSites({ sitesInUse: chatTools.sitesInUse, asks: chatAsks });
  // Your tools (D326): a repository the app keeps in its data, made on the first tool.
  const toolsFolder = join(dataDir, "your-tools");
  const copies = createCopies({ db, records: service.records, git: createGit().git, root: join(dataDir, "copies"), forbidden: appFolders, checker, self: selfRepo, tools: toolsFolder, trial, log });
  service.useCopies(copies);
  if (service.programs()) service.useYourTools(createYourTools({ db, records: service.records, git: createGit().git, folder: toolsFolder, copies, programs: service.programs(), log }));
  // An upgrade is tried, approved and restarted into on the person's presses;
  // closing the window is how the app steps aside for its starter.
  let closeWindow = () => {};
  const upgrade = createUpgrade({ db, records: service.records, copies, state: starterState, dataDir, trial, git: createGit().git, quit: () => closeWindow(), log });
  service.useUpgrade(upgrade);
  try {
    upgrade.atStart();
  } catch (error) {
    log(`what the starter saw could not be read: ${error?.message ?? error}`);
  }
  // Updates: of an installed Conclavier from the public releases (D347), and
  // otherwise from GitHub's main (H8, D333), of the folder this app runs from.
  const updates = upgradeOptions.installed ? createReleases({ db, records: service.records, dataDir, trial, quit: () => closeWindow(), tell: () => tellChanged(null), log, ...upgradeOptions.installed }) : createUpdates({ db, records: service.records, git: createGit().git, folder: selfRepo, state: starterState, dataDir, trial, node: upgradeOptions.node ?? null, quit: () => closeWindow(), tell: () => tellChanged(null), ...(upgradeOptions.packages ? { packages: upgradeOptions.packages } : {}), log });
  service.useUpdates(updates);
  updates.useImporting(() => claudeCode?.status().state === "running" || service.exportImport().working());
  try {
    updates.atStart();
  } catch (error) {
    log(`what the starter saw of an update could not be read: ${error?.message ?? error}`);
  }
  // Your Claude Code chats (H6): Claude Code's folder is only read; what is
  // kept of it is under <data>/imports/claude-code.
  const claudeCode = claudeProjects && !trial ? service.useClaudeCodeImport({ root: claudeProjects, store: join(dataDir, "imports", "claude-code"), log }) : null;
  // A copy left half-made by an earlier run of the app is failed; what the
  // others changed is read where it was not kept.
  copies.recover().catch((error) => log(`copies left by an earlier run could not be read: ${error?.message ?? error}`));
  // The lead's runs (H4): each in a new folder of its own under <data>/runs,
  // never in, or around, this app's files, the workspace file, a Codex's own
  // folder or its commands' TEMP, the person's ~/.codex or the system's temp
  // folder, which Codex's settings deny to its commands.
  // A run's running app (H7, D284, D285): web and Electron apps in a Codex
  // of their own with the network on, started in the run's copy; a Unity
  // game in the person's own Unity, through their Unity CLI. Programs are
  // started only through codex/process.mjs.
  // The window is made later; the views look it up when they are shown.
  const appViews = createAppViews({ windowOf: () => win, log });
  const appRunner = createAppRunner({
    makeRuntime: codex
      ? (workDir) =>
          createCodexRuntime({
            command: codex.command,
            prefixArgs: codex.prefixArgs ?? [],
            codexHome: join(dataDir, "codex-app-home"),
            commandTemp: join(dataDir, "codex-app-command-temp"),
            network: true,
            cwd: workDir,
            build: codex.build ?? null,
            simulated: codex.simulated === true,
            clientInfo: { name: "conclavier", title: "Conclavier", version: app.getVersion() },
            limits: codingLimits,
            exclusive: () => app.requestSingleInstanceLock(),
            log,
          })
      : null,
    views: appViews,
    run: ({ name, command, args, cwd, timeoutMs }) => runProgram({ name, command, args, cwd, timeoutMs, env: programEnvironment(process.env) }),
    unityPath: () => findUnityCli(process.env),
    tell: (conversationId) => tellChanged(conversationId),
    log,
  });
  const apps = createAppTools({ runner: appRunner, keepPicture: (picture) => chatTools.keepAppPicture(picture), log });
  service.useRunningApps((conversationId) => appRunner.viewOf(conversationId));
  const runs = createRunEngine({
    db,
    records: service.records,
    book: service.requests,
    host,
    policyOf: () => service.leadPolicy(),
    root: join(dataDir, "runs"),
    forbidden: appFolders,
    copies,
    skills: service.skills,
    appBlock: (conversationId) => service.manage.blockFor(conversationId),
    runCommand: checker ? ({ workDir, command, network = false, looks = false, minutes = COMMAND_MINUTES, signal = null }) => checker.run({ workDir, command, network, looks, signal, timeoutMs: minutes * 60_000 }) : null,
    chatTools,
    apps,
    folders,
    makes: { blockFor: (conversationId) => service.manage.makeBlockFor(conversationId), afterStep: (messageId) => service.manage.fromStep(messageId), cancel: (messageId) => service.manage.cancelStep(messageId) },
    onEnded: (run) => {
      // The lead's answer or report may ask the app for changes (H6).
      service.manage
        .afterRun(run)
        .then((made) => made?.ok && made.changes > 0 && tellChanged(run.conversation_id))
        .catch((error) => log(`the lead's changes broke off: ${error?.message ?? error}`));
      // The round is over: the note-taker may read what the person was shown.
      const last = db.get("SELECT id FROM requests WHERE run_id = ? AND status = 'completed' AND purpose IN ('lead_report','lead_plan') ORDER BY created_at DESC, rowid DESC LIMIT 1", run.id);
      if (last) service.noteTaker.afterRequest(last.id).catch((error) => log(`the note-taker broke off after a run: ${error?.message ?? error}`));
    },
    log,
  });
  service.useRuns(runs);
  // While a run goes, Windows does not put the computer to sleep, where the
  // person left that on (Settings, The lead; H7, D280). The screen still
  // turns off and locks as they set it.
  let awake = null;
  const keepAwake = () => {
    const want = runs.running() > 0 && service.leadPolicy().keepAwake === true;
    try {
      if (want && awake === null) awake = powerSaveBlocker.start("prevent-app-suspension");
      else if (!want && awake !== null) {
        powerSaveBlocker.stop(awake);
        awake = null;
      }
    } catch (error) {
      log(`keeping the computer awake: ${error?.message ?? error}`);
    }
  };
  const stopKeepingAwake = runs.subscribe(() => keepAwake());
  // The computer sleeping (a closed lid, a manual sleep) is not work: the
  // runs' time stops meanwhile (D362). The beat finds a sleep nobody told of.
  const onSuspend = () => runs.suspended();
  const onResume = () => runs.resumed();
  powerMonitor.on("suspend", onSuspend);
  powerMonitor.on("resume", onResume);
  const beating = setInterval(() => runs.beat(), 30_000);
  beating.unref?.();
  try {
    runs.recover();
  } catch (error) {
    console.error(`[conclavier] runs left open by an earlier run could not be closed: ${error?.stack ?? error}`);
  }
  const coding = runtime
    ? createCodingHost({
        book: service.coding.book,
        runtime,
        readyOf: service.coding.readyOf,
        recordAccount: service.coding.recordAccount,
        root: codex.root,
        // A coding session's folder is never in, or around, this app's own files,
        // the workspace file, Codex's own folder with its sign-in, or a folder
        // Codex's settings deny to its commands: their own TEMP, and the
        // person's ~/.codex. Inside a denied folder it would be denied whole.
        forbidden: [join(PACKAGE_DIR, ".."), PACKAGE_DIR, join(dataDir, "workspace"), codexHome, commandTemp, join(homedir(), ".codex")],
        limits: codingLimits,
        log,
      })
    : null;
  // A coding turn that an earlier run left open is closed: as not given to
  // Codex, or as given to it with an outcome not known. Never given again.
  try {
    coding?.recover();
  } catch (error) {
    console.error(`[conclavier] coding turns left open by an earlier run could not be closed: ${error?.stack ?? error}`);
  }
  // For the tests and the demonstration: put something in the workspace
  // before the window opens.
  if (prepare) await prepare(service, host, coding);

  const origin = servePages({ host: HOST, directory: join(PACKAGE_DIR, "renderer"), files: PAGE_FILES, fileFor: (id) => service.assetFile(id) });
  Menu.setApplicationMenu(null);
  lockSession(session.defaultSession, { origin, devTools });

  const chosen = service.view().settings.theme;
  const theme = chosen === "dark" || chosen === "light" ? chosen : nativeTheme.shouldUseDarkColors ? "dark" : "light";
  const bounds = size ?? startingBounds(service.windowBounds());
  const win = new BrowserWindow({
    ...bounds,
    useContentSize: size !== null,
    minWidth: MIN_SIZE.width,
    minHeight: MIN_SIZE.height,
    show: false,
    title,
    icon: join(PACKAGE_DIR, "renderer", "conclavier.ico"),
    autoHideMenuBar: true,
    backgroundColor: BACKGROUND[theme],
    webPreferences: lockedPreferences({ preload: join(PACKAGE_DIR, "preload.cjs"), devTools }),
  });
  confine(win);
  // The window keeps the title it was given. The page's own title is the
  // app's name; a demonstration says in its title that it is one.
  win.on("page-title-updated", (event) => event.preventDefault());

  const holds = createHolds();
  // What a website's tab downloaded reaches the page as "the library changed".
  const sites = service.services() ? createSites({ win, book: service.services(), dir: join(dataDir, "services"), onKept: () => tellChanged(null), log }) : null;
  const context = {
    pickFiles:
      pickFiles ??
      (async ({ title, single }) => {
        const chosen = await dialog.showOpenDialog(win, { title, properties: single ? ["openFile"] : ["openFile", "multiSelections"] });
        return chosen.canceled ? [] : chosen.filePaths;
      }),
    pickFolder:
      pickFolder ??
      (async ({ title }) => {
        const chosen = await dialog.showOpenDialog(win, { title, properties: ["openDirectory"] });
        return chosen.canceled ? null : (chosen.filePaths[0] ?? null);
      }),
    reveal: reveal ?? ((path) => shell.showItemInFolder(path)),
    // Only a document, a picture or a folder is opened (folder/names.mjs).
    openPath: openPath ?? ((path) => shell.openPath(path)),
    // About Conclavier (H8): read from the app's own files.
    about: { info: () => aboutInfo({ packageDir: PACKAGE_DIR }), licence: () => licenceText(PACKAGE_DIR), notices: () => noticesText(PACKAGE_DIR), site: (id) => aboutSites(PACKAGE_DIR).find((one) => one.id === id) ?? null, workspaceFile: workspaceFile(dataDir) },
    // Where a copy of a made file goes: the person chooses, in the system's dialog.
    pickSave:
      pickSave ??
      (async ({ title, name }) => {
        const chosen = await dialog.showSaveDialog(win, { title, defaultPath: name });
        return chosen.canceled ? null : (chosen.filePath ?? null);
      }),
    // The websites of Services, in views of their own (sites.mjs); and the
    // one place that opens the person's browser, at a website's own address.
    sites,
    openSite: (address) => (openBrowser ?? openSignInPage)(address),
    copies,
    upgrade,
    updates,
    hold: (value) => holds.hold(value),
    take: (token) => holds.take(token),
    host,
    coding,
    runs,
    chatAsks,
    chatTools,
    appRunner,
    programHost,
    // A server of the person's own setup (D305), as a program of Services
    // would be given it: from Claude Code's list, or Codex's config.toml,
    // read now. Only its program, arguments and plain settings are taken.
    ownServerGiven: (name) => ownServerGiven(name, { claudeCodeSettings, home: ownSetupOptions?.home ?? null }),
    sendQueued: (conversationId, how) => sendQueued(conversationId, how),
    voice,
    // Whether the system lets this app use the microphone (H6). A Mac asks
    // the person the first time; Windows says whether desktop apps may use
    // it; Linux has no such setting, and the browser engine asks the sound
    // server.
    micAccess: async () => {
      if (process.platform === "darwin") {
        const status = systemPreferences.getMediaAccessStatus("microphone");
        if (status === "not-determined") return { access: (await systemPreferences.askForMediaAccess("microphone")) ? "granted" : "denied", platform: "darwin" };
        return { access: status === "granted" ? "granted" : "denied", platform: "darwin" };
      }
      if (process.platform === "win32") {
        const status = systemPreferences.getMediaAccessStatus("microphone");
        return { access: status === "denied" || status === "restricted" ? "denied" : "granted", platform: "win32" };
      }
      return { access: "granted", platform: process.platform };
    },
    // The system's own microphone setting, at a fixed address (Windows, Mac).
    openMicSettings: async () => {
      const address = process.platform === "win32" ? "ms-settings:privacy-microphone" : process.platform === "darwin" ? "x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone" : null;
      if (!address) return { ok: false, code: "no_setting", message: "This system has no microphone setting the app can open." };
      await shell.openExternal(address);
      return { ok: true };
    },
    // A picture the person copied (H6): read from the clipboard here, never
    // from the page, and kept as a PNG in the app's own folder. Null when the
    // clipboard holds no picture.
    pastedPicture:
      pastedPicture ??
      (async () => {
        // Electron 45's clipboard is the asynchronous one: items, each with
        // the kinds it holds; the first picture is taken, as PNG where it is one.
        const items = await clipboard.read();
        const item = items.find((one) => one.types.some((type) => type.startsWith("image/")));
        if (!item) return null;
        const type = item.types.includes("image/png") ? "image/png" : item.types.find((one) => one.startsWith("image/"));
        const blob = await item.getType(type);
        if (!blob || typeof blob.arrayBuffer !== "function" || blob.size === 0 || blob.size > 25 * 1024 * 1024) return null;
        const ending = { "image/png": "png", "image/jpeg": "jpg", "image/gif": "gif", "image/webp": "webp" }[type] ?? "png";
        const folder = join(dataDir, "pasted");
        await mkdir(folder, { recursive: true });
        const path = join(folder, `Pasted picture ${new Date().toISOString().replace(/[:.]/g, "-")}.${ending}`);
        await writeFile(path, Buffer.from(await blob.arrayBuffer()), { flag: "wx" });
        return path;
      }),
  };
  const notThePage = { ok: false, code: "not_the_window", message: "That did not come from the window's own page." };
  for (const name of ACTION_NAMES) {
    ipcMain.handle(`workspace:${name}`, (event, args) => (fromOwnPage(win, event, origin) ? perform(name, service, args, context) : notThePage));
  }

  let closed = false;
  // The taskbar's moving bar while anything works, and a notification when
  // something is ready while the person looks elsewhere (H6 polish).
  const attention = createAttention({ win, db, notifyOn: () => service.records.setting("notify", true) !== false, Notification, log });
  const stopAttending = host.subscribe((event) => {
    if (closed || win.isDestroyed()) return;
    attention.request(event);
  });
  const stopAttendingRuns = runs.subscribe((event) => {
    if (closed || win.isDestroyed()) return;
    attention.run(event);
  });
  // Messages that waited (H6): the first in line goes when what was before it
  // completed, and only then; otherwise it is held for the person's Send now.
  const queueSender = createQueueSender({ db, queue: service.queue, records: service.records, openOf: (id) => service.requests.openOf(id), host, runs, onChange: (conversationId) => tellChanged(conversationId), log });
  const sendQueued = (conversationId, how) => queueSender.send(conversationId, how);
  // A brainstorm's AIs answer each other (H8, D358): each turn is asked here,
  // after the one before it is on record.
  const talks = createTalks({
    db,
    records: service.records,
    talks: service.talks,
    book: service.requests,
    host,
    queue: service.queue,
    aisOf: (conversation) => service.aisOf(conversation),
    decidedOf: (conversation) => service.decidedOf(conversation),
    onChange: (conversationId) => tellChanged(conversationId),
    // The round is over: the note-taker may read what was said.
    onDone: ({ talk, requestId }) => {
      tellTaken(talk.conversation_id, requestId);
      if (talk.state === "done" && !["stopped", "answered"].includes(talk.outcome)) attention.talk?.(talk);
    },
    log,
  });
  talks.recover();
  const stopTalking = talks.watch();
  context.talks = talks;
  const stopQueueing = queueSender.watch();
  // What happens to a request is told to the window's own page, and to
  // nothing else: one channel, one way, and only while the page is the page.
  const stopTelling = host.subscribe((event) => {
    if (closed || win.isDestroyed()) return;
    const frame = win.webContents.mainFrame;
    if (!frame || !String(frame.url).startsWith(origin)) return;
    frame.send(REQUEST_EVENTS, event);
  });
  // After a direct chat's answer has ended, the changes it asked for are read
  // once (H6, D229); the page is told only that the chat changed.
  function tellChanged(conversationId) {
    if (closed || win.isDestroyed()) return;
    const frame = win.webContents.mainFrame;
    if (!frame || !String(frame.url).startsWith(origin)) return;
    frame.send(REQUEST_EVENTS, { v: 1, kind: "app_changed", conversationId });
  }
  // A make that ended, after the person's yes: the chat changed.
  service.manage.useTell((conversationId) => tellChanged(conversationId));
  const stopManaging = host.subscribe((event) => {
    if (event.final !== true || event.saved !== true) return;
    service.manage
      .afterRequest(event.requestId)
      .then((made) => made?.ok && made.changes > 0 && tellChanged(event.conversationId))
      .catch((error) => console.error(`[conclavier] the lead's changes broke off: ${error?.stack ?? error}`));
  });
  // After a round of a chat has ended, the note-taker reads it (H3, D182),
  // when "Remember by itself" is on. What it noted reaches the page as an
  // event that says only that the memory of a conversation changed.
  const stopNoting = host.subscribe((event) => {
    if (event.final !== true || event.saved !== true) return;
    tellTaken(event.conversationId, event.requestId);
  });
  function tellTaken(conversationId, requestId) {
    service.noteTaker
      .afterRequest(requestId)
      .then((noted) => {
        if (closed || win.isDestroyed() || !noted?.ok || noted.added.length === 0) return;
        const frame = win.webContents.mainFrame;
        if (!frame || !String(frame.url).startsWith(origin)) return;
        frame.send(REQUEST_EVENTS, { v: 1, kind: "memory", conversationId, added: noted.added.length });
      })
      .catch((error) => console.error(`[conclavier] the note-taker broke off: ${error?.stack ?? error}`));
  }
  // A run's steps reach the page the same one way: that the run changed.
  const stopTellingRuns = runs.subscribe((event) => {
    if (closed || win.isDestroyed()) return;
    const frame = win.webContents.mainFrame;
    if (!frame || !String(frame.url).startsWith(origin)) return;
    frame.send(REQUEST_EVENTS, event);
  });
  // What happens in a coding session goes the same one way, marked as such.
  const stopTellingCoding = coding?.subscribe((event) => {
    if (closed || win.isDestroyed()) return;
    const frame = win.webContents.mainFrame;
    if (!frame || !String(frame.url).startsWith(origin)) return;
    frame.send(REQUEST_EVENTS, event);
  }) ?? (() => {});
  // How the bringing in of Claude Code chats goes, the same one way.
  const stopTellingImport = claudeCode?.subscribe((event) => {
    if (closed || win.isDestroyed()) return;
    const frame = win.webContents.mainFrame;
    if (!frame || !String(frame.url).startsWith(origin)) return;
    frame.send(REQUEST_EVENTS, event);
  }) ?? (() => {});
  // Remembered so that the window comes back where it was. Not a ledger line.
  win.on("close", () => {
    if (size !== null || win.isMinimized() || win.isFullScreen()) return;
    try {
      service.rememberWindowBounds(win.getBounds());
    } catch {
      // Where the window was is a convenience. Losing it loses nothing else.
    }
  });
  win.on("closed", () => {
    closed = true;
    stopNoting();
    stopTalking();
    stopManaging();
    stopAttending();
    stopAttendingRuns();
    stopQueueing();
    stopTelling();
    stopTellingRuns();
    stopTellingCoding();
    stopTellingImport();
    relay.stopAll();
    sites?.research.closeAll();
    appRunner.stopAll().catch((error) => log(`a run's app could not be ended: ${error?.message ?? error}`));
    programHost?.stopAll().catch((error) => log(`a program could not be ended: ${error?.message ?? error}`));
    for (const name of ACTION_NAMES) ipcMain.removeHandler(`workspace:${name}`);
  });

  closeWindow = () => {
    if (!win.isDestroyed()) win.close();
  };
  await win.loadURL(`${origin}index.html`);
  if (show) win.show();
  // What is new in Claude Code comes in, once the person brought them in once
  // and while "Keep them up to date" is on.
  try {
    claudeCode?.atStart();
  } catch (error) {
    log(`new Claude Code chats could not be brought in at the start: ${error?.message ?? error}`);
  }
  // Whether GitHub has a newer Conclavier: one look, once the window is open.
  // The app itself asks for it; a check or a demonstration does not.
  if (upgradeOptions.lookAtStart === true) updates.look().then((seen) => seen.ok || ["branch", "installed", "trial"].includes(seen.code) || log(`the look for a new version: ${seen.message}`));
  return {
    win,
    service,
    host,
    coding,
    // Once the app has closed: an installed copy's setup starts, if one was fetched.
    // null: none was on its way; otherwise whether its setup was started.
    installUpdate: async () => (await updates.afterClose?.()) ?? null,
    // Once main.mjs has told the starter this version is open (D301).
    followUpgrade: () => Promise.all([upgrade.followStart({ tell: () => tellChanged(null) }), updates.followStart()]).catch((error) => log(`the starter's note was not read: ${error?.message ?? error}`)),
    runs,
    runtime,
    db,
    origin,
    // Ends the workspace: everything written is already on disk; this folds
    // the write-ahead log back into the file and lets go of it.
    // A request that is still running is ended first, on record, as
    // interrupted by the app closing. Where Codex runs, its process and what
    // it started are ended and seen to end before the file is let go of, so
    // that a turn's end is written saying whether they did. Resolves then.
    stop() {
      updates.stop?.();
      try {
        // A sign-in that is waiting in the browser is over.
        service.auth.shutdown();
      } catch (error) {
        console.error(`[conclavier] a sign-in could not be ended on closing: ${error?.stack ?? error}`);
      }
      stopTalking();
      try {
        runs.shutdown();
      } catch (error) {
        console.error(`[conclavier] runs could not be ended on closing: ${error?.stack ?? error}`);
      }
      // A run's running app ends with the app (D285); a Unity this app opened is closed.
      const appsEnded = Promise.race([appRunner.stopAll().catch((error) => console.error(`[conclavier] a run's app could not be ended on closing: ${error?.stack ?? error}`)), new Promise((resolve) => setTimeout(resolve, 90_000).unref?.())]);
      stopKeepingAwake();
      powerMonitor.removeListener("suspend", onSuspend);
      powerMonitor.removeListener("resume", onResume);
      clearInterval(beating);
      keepAwake();
      try {
        host.shutdown();
      } catch (error) {
        console.error(`[conclavier] requests could not be ended on closing: ${error?.stack ?? error}`);
      }
      claudeCode?.stop();
      stopNoting();
      stopManaging();
      service.noteTaker.stop();
      stopAttending();
      stopAttendingRuns();
      stopQueueing();
      stopTelling();
      stopTellingCoding();
      if (!closed && !win.isDestroyed()) win.destroy();
      const letGo = () => db.close();
      // An adapter that runs a program of its own ends it, and is waited for
      // a bounded time. What it was running is already ended on record.
      const closing = Promise.all([
        appsEnded,
        Promise.race([
          Promise.allSettled(service.adapters.map((adapter) => (typeof adapter.close === "function" ? adapter.close() : null))),
          new Promise((resolve) => setTimeout(resolve, 20_000).unref?.()),
        ]),
      ]);
      if (!coding) return closing.then(letGo);
      // A coding turn that is running ends on record, once Codex's process has ended.
      return coding
        .shutdown()
        .then((ended) => {
          if (!ended.ended) console.error(`[conclavier] Codex's process could not be confirmed ended on closing: ${ended.why}`);
        })
        .catch((error) => console.error(`[conclavier] a coding session could not be ended on closing: ${error?.stack ?? error}`))
        .finally(() => closing.then(letGo));
    },
  };
}
