// The tests as they run inside a project check's Codex sandbox (D301):
//
//     npm run test:sandbox
//
// It is the check line of Conclavier's own folder (`SELF_LINES` in
// src/projects/copies.mjs), so that an upgrade's work is tested before the
// person can try it. The check's sandbox has no network and refuses a few
// things by design, and the tests that need one of them are left out here
// (they still run in `npm test`, outside it):
//
//   - listing and ending the processes of the computer (the Codex session
//     host, a stop seen to end, a program's tree ended);
//   - making a symbolic link or a junction;
//   - changing who may read a folder;
//   - copying a repository with git clone, whose helper (git-upload-pack)
//     cannot start inside the sandbox: a project's copy, Bring in, a run in
//     a linked project, an upgrade's copy;
//   - reading folders above the sandbox's own temp folder (C:\Users\<name>\AppData);
//   - reading the person's own git settings: git is given a home of its own
//     here, whose only setting trusts the folders the tests make (inside the
//     sandbox they belong to the sandbox's own account, which git would call
//     dubious and refuse to read).
//
// Nothing else is changed: every other test runs as in `npm test`.

import { spawn } from "node:child_process";
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));

// Whole files whose tests all need what the sandbox refuses.
export const LEFT_OUT_FILES = Object.freeze([
  // The Codex session host lists and ends Codex's process tree.
  "codex-host.test.mjs",
  // Every run here works in a copy of a repository.
  "projects-runs.test.mjs",
]);

// Single tests, by the start of their names.
export const LEFT_OUT_TESTS = Object.freeze([
  // A stopped stand-in for Claude Code is listed and seen to end.
  "Stop ends Claude Code, and the request is stopped only once it is seen to have ended",
  // The same, for Claude Code on an API key (D345): stopped at the cap or while it answers.
  "an AI is not changed over while it answers, a further Claude account takes no key",
  "once a cap is reached nothing is sent, in words that say which",
  "an answer that goes past what is left is stopped by the app, its cost kept",
  // The run's folder is found by its real path, through C:\Users\<name>\AppData.
  "in a step, Claude Code gets exactly the step's tools, works in the run's folder",
  "Gemini in a step of a lead's run: each tool call is asked of the run",
  // A symbolic link is made.
  "the program started is the reviewed build, by its bytes, at its own path",
  "a session's folder is made empty, outside",
  // A program's tree is listed and seen to end.
  "a program is started through process.mjs, its tools read page by page",
  // A junction is made.
  "a try opens the copy's version on a copy of the workspace, beside the sign-in folders",
  "a junction is taken away alone, never what it leads to",
  "a try's workspace names the try's folder where the person's named their data folder",
  "a picture is not written through a link an AI put in the folder",
  "a chat's folder goes whole to a project on another drive",
  // A folder is closed to the account for a while (icacls), which the sandbox's account may not do.
  "a folder that cannot be read is neither new nor deleted",
  "a copy that cannot be read whole waits, and nothing of the person's is taken for deleted",
  "a chat's work that is not in its folder yet goes there before the chat's files go into a project",
  // A copy of a repository is made (git clone).
  "Conclavier's own folder links as a project, with its lines and safety files filled in",
  "Try it, Approve, Restart and Undo: the person's presses, in order",
  "only what was tried comes in: a copy changed after its try is tried again first",
  "an upgrade that did not start: the card says so, its copy waits",
  "a try of an upgrade reaches no folder of the person's and makes nothing with a service",
  "without its starter Conclavier cannot try or restart, and says how it is started",
  "Bring in makes one commit on the person's branch by a fast forward",
  "Bring in is refused, with the folder unchanged, for the person's own uncommitted change",
  "a copy starts at the branch's last commit, leaves the person's folder",
  "each step is saved as its own commit of the copy, under the person's name",
  "a .git file or setting an AI writes in the work folder is never read as the copy's own",
  "a file the person's git ignores is never written over: Bring in",
  "a file renamed only in its capitals, a file that becomes a folder",
  "while the person has a merge, a cherry-pick or a revert of their own under way",
  "an Undo that cannot be made leaves nothing under way",
  "a file another program holds is seen before anything changes",
  "a move that stops half way puts back only what it wrote",
  "a path longer than Windows' 260 characters in the copy is in the copy",
  "a repository made inside the copy is not brought in as a link",
  "a picture changed on both sides, and a file one side deleted",
  "a commit made at the same moment is never read as the team's",
  "work that is in already is never committed twice",
  "after the app closed on a move git never began",
  "a move git did begin is put back whole",
  "a branch that cannot be moved leaves neither files",
  "the same work committed by the person's own hand is there already",
  "a file kept in Git LFS comes in with its content",
  // A remote repository is cloned and pushed to (git clone, git push: D313).
  "what a push would send: the commits ahead of the remote's branch",
  "nothing is sent where the branch moved on",
  "a branch the remote does not have yet goes to origin",
  "Push sends only what Look showed, by its token, once",
  // A run of the judges works in a copy of a repository (git clone: D311, D320).
  "the judges find what breaks the goal; the lead fixes it",
  "a finding the lead answers without changing anything goes to the person's card",
  "after 2 rounds a finding that still breaks the goal stops the run",
  "a judge whose AI is not here is skipped and said",
  "the plan card's Change: judges of one run changed until judging starts",
  "paused while the lead says done, then the judges turned off",
  "every judge answered and none could be read",
  "nothing changed: the judges do not look",
  "the check failed on the last change, or could not run: the judges do not look",
  "a change the check has not seen is checked before the judges look",
  // A stand-in for GitHub is pushed to (git push: D333).
  "Update asks the starter for exactly the commit that was shown, and closes; new packages are fetched first",
  "Update refuses what would lose something, and changes nothing",
  "a commit found by a look the person has not seen yet is never brought in, and a run that began meanwhile stops it",
  "a file git is told to ignore is never written over by an update",
  "a folder that changed after Update was pressed is left exactly as it is, and the version before opens",
  // It lists the computer's processes too.
  "a start after a merge of the person's own, or with something of theirs staged",
  "a git that fails part-way leaves nothing of the update, and the version before is what opens",
  "a look says how many changes GitHub's main has, newest first, and changes no file",
  "a look that cannot reach GitHub says so, and keeps what the last one found",
  "a new version that cannot even be started goes back; a workspace changed under another Conclavier is copied anew",
  "a new version that had opened when its starter ended is kept, and the packages before go",
  "a starter of another folder on the same workspace leaves the update to its own folder",
  "a starter that ended half-way goes on from where it was",
  "an update that does not open goes back whole: the version, its packages and the workspace",
  "ended on the way back: the next start goes on with it, and never opens the version that failed",
  "ended while the packages changed places, either way: the next start finishes it",
  "git ended between the two versions: the update is put in whole at the next start",
  "only a copy on main takes updates: another branch, an installed app and a try do not look",
  "the app keeps what the starter saw, shows it, and names an update that did not open",
  "the starter puts the update in, with its packages, and keeps it once it has opened",
  "the way back refuses rather than lose an edit made since, and stays watched",
  "the workspace put back is the one from before the new version first opened it, however many starts it took",
  "without its starter it looks, and Update says why it cannot restart",
  // A skill folder is read by its real path, through C:\Users\<name>\AppData (D306, D321).
  "ChatGPT and Gemini are handed their rules file and their skills",
  "a rules file that points to another AI's rules or skills",
]);

const escape = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

export function sandboxArguments(files = readdirSync(here)) {
  const tests = files.filter((name) => name.endsWith(".test.mjs") && !LEFT_OUT_FILES.includes(name)).sort();
  return ["--test", "--test-timeout=180000", ...LEFT_OUT_TESTS.map((name) => `--test-skip-pattern=^${escape(name)}`), ...tests.map((name) => join("test", name))];
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const home = mkdtempSync(join(tmpdir(), "hermesona-sandbox-home-"));
  writeFileSync(join(home, ".gitconfig"), "[safe]\n\tdirectory = *\n");
  const child = spawn(process.execPath, sandboxArguments(), { cwd: join(here, ".."), stdio: "inherit", env: { ...process.env, HOME: home }, windowsHide: true });
  child.on("exit", (code, signal) => {
    rmSync(home, { recursive: true, force: true });
    process.exit(code ?? (signal ? 1 : 0));
  });
}
