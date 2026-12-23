# Conclavier: start here

For any person or AI taking up the work without earlier chats. Check a fact here against the files before you act on it.

## What it is

A desktop app for Windows that puts Claude, ChatGPT and Gemini in one room, each through the person's own program and plan (Claude Code, Codex, Antigravity CLI). Electron, plain JavaScript modules and TypeScript, one SQLite file, no web framework. What a person can do with it is in [README.md](README.md).

## Read in this order

1. This page.
2. [docs/RULES.md](docs/RULES.md). Every rule is binding.
3. [docs/STATE.md](docs/STATE.md): what is true now, what is not verified, what comes next.
4. [docs/DECISIONS.md](docs/DECISIONS.md).

## How the work is done

- The owner decides. Ask up front what only they can answer, and record the answer as a decision.
- Check what the app already does before you build anything. Argue a suggestion out first.
- A new or changed screen is drawn and approved before it is built. **A sentence that an AI reads always needs the owner's approval.**
- Never answer a card, approve a permission, sign in or enter a key for the person, in a script or otherwise.
- Work on a branch or on `main`; push when a piece is finished and its checks pass. A release, a force-push and a change of history wait for the owner's word.
- **This repository is public.** No name, account, address or path of a person's computer, no private project's name, no key, no reference picture and no research note goes in. `node tools/check-public.mjs` looks for them; run it before every push.
- Commits carry the owner's name and GitHub's no-reply address. No AI is credited anywhere.

## Run and check

From `workspace/`, with Node.js 22.18 or later:

```powershell
npm install
npm start                                   # the person's real workspace: never use it for a check
npx electron . --data-dir=C:\some\folder    # a workspace of its own
npm test                                    # about 850 tests; TEST_PATIENCE=6 on a busy computer
npm run types
npm run smoke                               # on its own, not beside the tests
npm run visual                              # the app against the approved screens
npm run dist                                # the Windows setup and its .sha512, in dist/
```

Unset every `ANTHROPIC*`, `CLAUDE*`, `GEMINI*`, `OPENAI*` and `GOOGLE*` variable before you start the app or a check. A smoke check passes only if it printed `PASSED`. Keep whole outputs in `runtime/`, which git ignores. A live check never brings a window onto the owner's screen: start the app through `tools/offscreen.mjs`.

## Where the code is

`workspace/main.mjs` starts the app. `src/shell/window.mjs` builds the window. `src/service.mjs` holds the workspace. `src/store/schema.mjs` has the migrations. The page is `renderer/`; a new file of it goes on `PAGE_FILES` in `window.mjs`. Actions are named in `src/shell/actions.mjs`.

| Area | Files |
| --- | --- |
| Claude, ChatGPT and Gemini | `src/claude/`, `src/codex/chat.ts`, `src/gemini/` |
| Requests, queue, limits | `src/requests/` |
| The lead's runs | `src/runs/`: `engine.mjs`, `plan.mjs` (what the lead reads), `policy.mjs`, `view.mjs` |
| Projects and copies | `src/projects/` |
| Tools for the AIs | `src/chat/tools.mjs`, `src/chat/asks.mjs`, `src/shell/sites.mjs`, `src/programs/`, `src/relay/` |
| The project's app, running | `src/apps/`, `src/shell/appviews.mjs` |
| Memory, skills, briefs, the app run by the lead | `src/memory/`, `src/skills/`, `src/domain/brief.mjs`, `src/manage/` |
| The person's folder | `src/folder/` |
| Services, voice, updates | `src/services/`, `src/voice/`, `src/upgrade/` |

One file for each kind of reach; do not add another. Programs start from `src/codex/process.mjs`; services are reached from `src/services/client.mjs`; speech models come through `src/voice/voice.mjs`; setups through `src/upgrade/releases.mjs`; the system browser opens from `src/shell/window.mjs`; only `src/auth/loopback.mjs` and `src/relay/relay.mjs` listen, on 127.0.0.1; only `src/apps/port.mjs` reaches an app's debugging port.

## A release

1. Raise `version` in `workspace/package.json`. Refresh the pictures if they no longer match (`tools/media/`). Checks, commit, push.
2. `npm ci` and `npm run dist` in a fresh clone. Try the packaged program in `dist/win-unpacked` with an empty profile.
3. A draft release `v<version>` with the setup and its `.sha512`, and notes in plain words. It is a full release, not a pre-release: the download link and an installed copy's Update read only the newest full release.
4. Publish on the owner's word.
