// The demonstration of O2-A: the workspace with a simulated adapter.
//
//     npm run demo                            a new throwaway workspace each time
//     npx electron dev/demo.mjs --data-dir=<folder>   one you name, to open it again
//
// What it shows: a message being handed to an adapter, a reply arriving piece
// by piece, the reply being stopped, and how each way of ending is recorded.
// What answers is a small program in this folder that makes its words up. It
// is not an AI. No provider is involved, nothing is signed in, and nothing
// leaves this computer.
//
// Since O2-B it also shows signing in: a second connection, "Simulated
// sign-in", has to be signed in before anything is given to it. Its sign-in
// page is a made-up page served by this program on 127.0.0.1, opened in your
// own browser. It is not OpenAI, no account is involved, and what it hands
// back are made-up values that open nothing.
//
// Since the Codex session host it also shows a coding session: a third
// connection, "Simulated Codex", is answered by dev/codex-fixture.mjs, a
// stand-in for Codex's app-server that runs on Node. It is not Codex, not an
// AI, signs in nowhere and runs no command. Its sessions get folders of
// their own in the system's temp folder, never in a repository. It is there
// only when the launcher is started by npm, which says where Node is.
//
// One program at a time holds a demonstration's folder.
//
// It never opens your own workspace. It keeps its own in a folder made for
// this run under the repository's gitignored runtime/o2a/demo/, and refuses a
// folder inside %APPDATA%\Conclavier (or Hermesona, its old name).

import { mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { app, dialog } from "electron";
import { APP_FOLDER, OLD_FOLDER } from "../src/shell/home.mjs";
import { registerAppScheme } from "../src/shell/lockdown.mjs";
import { startWorkspace } from "../src/shell/window.mjs";
import { DEMO_LIMITS, DEMO_TITLE, prepareDemonstration } from "./demo-workspace.mjs";
import { createSimulatedAdapter } from "./simulated-adapter.mjs";
import { createSimulatedOAuth } from "./simulated-oauth.mjs";
import { createSimulatedSignInAdapter, prepareSignInDemonstration } from "./simulated-signin.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(here, "..", "..");

registerAppScheme();

const given = process.argv.find((arg) => arg.startsWith("--data-dir="));
const stamp = new Date().toISOString().replace(/[-:]/g, "").replace(/\.\d+Z$/, "Z");
const dataDir = given ? resolve(given.slice("--data-dir=".length)) : join(REPO, "runtime", "o2a", "demo", stamp);

// The person's own workspace is not for a demonstration. %APPDATA% itself is
// asked for, never the app's own folder inside it: asking for that creates it.
const own = [APP_FOLDER, OLD_FOLDER].map((name) => join(app.getPath("appData"), name));
const inside = (parent, child) => {
  const rel = relative(parent.toLowerCase(), child.toLowerCase());
  return rel === "" || (!rel.startsWith("..") && !rel.includes(`:${sep}`));
};
const refused = own.some((folder) => inside(folder, dataDir));

if (!refused) {
  mkdirSync(dataDir, { recursive: true });
  app.setPath("userData", dataDir);
  app.setPath("sessionData", join(dataDir, "session"));
}

async function start() {
  // The made-up sign-in page, on this computer only.
  const provider = createSimulatedOAuth();
  const pages = await provider.serve();
  // Node, as npm names it: the stand-in for Codex runs on it.
  const node = process.env.npm_node_execpath ?? null;
  const codex = node ? { command: node, prefixArgs: [join(here, "codex-fixture.mjs"), "--account=chatgpt", "--words-ms=40"], codexHome: join(dataDir, "codex-home"), root: join(tmpdir(), "hermesona-demo-coding", stamp), simulated: true } : null;
  const workspace = await startWorkspace({
    dataDir,
    codex,
    adapters: [createSimulatedAdapter(), createSimulatedSignInAdapter(provider)],
    requestLimits: DEMO_LIMITS,
    title: DEMO_TITLE,
    devTools: process.argv.includes("--devtools"),
    async prepare(service, host) {
      const made = await prepareDemonstration(service, host);
      prepareSignInDemonstration(service, { projectId: made?.projectId ?? null });
      if (codex && !service.view().connections.some((connection) => connection.provider === "Codex")) {
        service.saveConnection({ label: "Simulated Codex", provider: "Codex", route: "subscription", notes: "For demonstration. A stand-in for Codex's app-server on this computer. It is not Codex and not an AI; it signs in nowhere and runs no command." });
      }
      // The chat that needs no sign-in is the one that is open at the start.
      if (made) service.openConversation({ id: made.conversationId });
    },
  });
  console.log(
    [
      "",
      "Conclavier O2-A demonstration. What answers is a simulated adapter: a program on this computer, not an AI.",
      `Its workspace is kept in ${dataDir}`,
      "Type a message and press Enter. Begin it with one of these words to see another way of ending:",
      "  long    about a minute of text, to press Stop on",
      "  short   a dozen words",
      "  fail    the adapter says it failed, part way",
      "  drop    the adapter stops answering without saying how it ended",
      "  silent  the adapter never says it has the request (the app stops waiting after 8 seconds)",
      "  stuck   the adapter ignores a stop and never confirms it (press Stop; the app waits 4 seconds)",
      "",
      "Signing in (simulated): open Connections in the sidebar. \u{201c}Simulated sign-in\u{201d} reads \u{201c}Not signed in\u{201d}.",
      "Press \u{201c}Sign in (simulated)\u{201d}: your browser opens a made-up page on this computer, with three choices.",
      `  That page is ${pages.authorizationEndpoint} : it is not OpenAI, and no account is involved.`,
      "  Then press Check, open the chat \u{201c}Signing in (simulated)\u{201d} and write to it. Nothing signed in is kept after the app closes.",
      "",
      ...(codex
        ? [
            "Coding session (simulated): in Connections, press Check on \u{201c}Simulated Codex\u{201d}, then \u{201c}Start coding session\u{201d}.",
            "  What answers is a test program, not Codex. Begin a task with one of these words:",
            "  command  it asks to run a command with more than its sandbox allows: the app refuses it by itself",
            "  write    it asks to add a file to the session's folder, with the whole change shown",
            "  escape   it asks to run a command outside the folder: the app refuses it by itself",
            "  network  it asks for network access: refused",
            "  slow     a long reply, to press Stop on",
            "  crash    its process ends part way: outcome not known; then \u{201c}Take up again\u{201d}",
            `  Session folders are made under ${codex.root}`,
            "",
          ]
        : ["Coding session: not shown, because the launcher was not started by npm (run \u{201c}npm run demo\u{201d}).", ""]),
    ].join("\n"),
  );
  app.on("window-all-closed", () => {
    workspace.stop().finally(() => app.quit());
  });
}

function failed(error) {
  dialog.showErrorBox("The demonstration could not start", String(error?.message ?? error));
  app.exit(1);
}

// Nothing is awaited at the top of this file: Electron becomes ready only once
// its entry point has finished.
if (refused) {
  console.error(`The demonstration does not use your own workspace. Choose a folder outside ${own}.`);
  app.exit(2);
} else if (!app.requestSingleInstanceLock()) {
  // Another program holds this folder: one at a time.
  console.error(`Another program holds ${dataDir}. Close it first.`);
  app.exit(3);
} else {
  start().catch(failed);
}
