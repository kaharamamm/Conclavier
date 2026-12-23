<div align="center">

<img src="media/conclavier-icon.png" alt="Conclavier icon" width="104" height="104">

# Conclavier

**Put Claude, ChatGPT and Gemini in one room: let them argue about your idea, then build it as a team.**

A desktop app for Windows that runs on the AI plans you already pay for. Your chats and projects stay on your PC.

[![Latest release](https://img.shields.io/github/v/release/kaharamamm/Conclavier?label=download&color=2f7d5b&labelColor=101614)](../../releases/latest)
[![Windows 11](https://img.shields.io/badge/Windows-11-2f7d5b?labelColor=101614)](#install)
[![Works with Claude, ChatGPT and Gemini](https://img.shields.io/badge/works%20with-Claude%2C%20ChatGPT%2C%20Gemini-2f7d5b?labelColor=101614)](#what-you-need)
[![Licence: MCVC Games License 1.1](https://img.shields.io/badge/licence-MCVC%20Games%201.1-2f7d5b?labelColor=101614)](LICENSE)

### [Download for Windows](../../releases/latest)

[Features](#from-an-idea-to-a-finished-job) · [What you need](#what-you-need) · [Install](#install) · [Your data](#your-data)

<img src="media/conclavier-brainstorm-v0.1.0.gif" alt="A game idea is typed. ChatGPT and Claude each answer it, then answer each other, and the points left to decide appear as buttons" width="100%">

</div>

---

## What you get

<table>
  <tr><td><b>A second and a third opinion</b></td><td>Ask one AI, or ask all three the same thing and read the answers side by side.</td></tr>
  <tr><td><b>AIs that disagree with you, and each other</b></td><td>In a brainstorm they read each other's answers and push back. You make the decisions.</td></tr>
  <tr><td><b>A team, not a chat</b></td><td>One AI leads: it plans, gives each step to the AI that suits it, checks the work and reports to you.</td></tr>
  <tr><td><b>Your plans, no extra bill</b></td><td>It runs through the AI programs on your PC, signed in with your own accounts. You see how much of each plan is left.</td></tr>
</table>

## From an idea to a finished job

<table>
  <tr>
    <td width="50%" valign="top"><img src="media/conclavier-talk-v0.1.0.jpg" alt="Claude and ChatGPT answer each other in round 2 of a brainstorm" width="100%"><br><b>Let them argue.</b> Each AI answers first without seeing the others. Then they read each other and reply, for up to four rounds. Join in whenever you like, or stop them.</td>
    <td width="50%" valign="top"><img src="media/conclavier-decide-v0.1.0.jpg" alt="A table of where each AI stands, with buttons for the person's own decision" width="100%"><br><b>You decide.</b> See where each one stands, what they agree on and what is still open. Pick an answer or write your own.</td>
  </tr>
  <tr>
    <td width="50%" valign="top"><img src="media/conclavier-brief-v0.1.0.jpg" alt="The brief beside the chat: goal, what was decided, what not to do, and when it is done" width="100%"><br><b>One page everybody works from.</b> Your decisions become a brief. One AI writes it and another checks that nothing you said is missing. Nothing starts until you press.</td>
    <td width="50%" valign="top"><img src="media/conclavier-team-v0.1.0.jpg" alt="A team at work, with the plan and the steps of ChatGPT and Gemini" width="100%"><br><b>Then the team builds it.</b> The lead plans the steps and picks the AI, the model and the effort for each. Change your mind halfway? Tell the lead, and it reads your message right away.</td>
  </tr>
  <tr>
    <td width="50%" valign="top"><img src="media/conclavier-side-by-side-v0.1.0.jpg" alt="Claude, ChatGPT and Gemini answer the same question in three columns" width="100%"><br><b>Compare answers.</b> One question, three columns. Name one AI to ask only that one.</td>
    <td width="50%" valign="top"><img src="media/conclavier-home-v0.1.0.jpg" alt="Home, with two questions waiting for an answer and what is left on each plan" width="100%"><br><b>Know what needs you.</b> Home puts the questions that wait for you first, then your chats and what is left on each plan.</td>
  </tr>
</table>

### Safe with your real projects

- **It works in a copy.** The team never edits your project folder. When the work passes your checks, one press brings it in as a single commit, and Undo takes it back.
- **Judges, if you want them.** When the lead says it is done, other AIs look at the work against your goal before it reaches you.
- **It asks before what matters.** A press on a website that may spend, send, publish or delete waits for your yes.
- **It can use what it builds.** The AIs start your web or desktop app in the copy, look at it and try it like a tester would.

### And the rest

- **It remembers.** Decisions become short notes that you can read, change or forget. Every AI in the project gets them.
- **It keeps going.** Runs can last from half an hour until the work is done. You choose how much of each weekly limit is kept for you.
- **Tools you allow.** The web, files, a command line in a sandbox, pictures and programs that offer tools (MCP). You decide what is on.
- **Skills.** Teach your way of working once, and the AIs use it where it fits.
- **Bring your history.** Chats from Claude Code, Codex, claude.ai, ChatGPT and Gemini can come with you.
- **Say it.** Speak a message; your PC turns it into text without sending the sound anywhere.
- **One folder.** What every AI makes lands in one place, sorted by project.

## What you need

At least one of these on your PC, signed in with your own account:

| AI | Program | Version |
| --- | --- | --- |
| Claude | [Claude Code](https://code.claude.com/docs/en/setup) | 2.1.259 or later |
| ChatGPT | [Codex](https://developers.openai.com/codex/cli) | exactly 0.177.4: `npm install -g @openai/codex@0.177.4` |
| Gemini | [Antigravity CLI](https://antigravity.google/docs/getting-started) | |

The Get ready card shows what is missing. To build in a project you also need [Git](https://git-scm.com/downloads).

**Your plan, or an API key.** Each AI uses your own plan. If you prefer, you can give it an API key in Settings; its provider then bills you, up to the daily and monthly limits you set. Conclavier starts the AI makers' own programs with your account. Whether your plan allows that is up to the maker, and it can change, so check their terms.

## Install

1. Download the setup from [the latest release](../../releases/latest) and run it.
2. Windows may say "Windows protected your PC", because the setup is not signed yet. Press **More info**, then **Run anyway**.
3. Open Conclavier and press **Check them** on the Get ready card.

This is an early version. If something breaks, [open an issue](../../issues).

## Your data

Chats, notes and settings are in one folder on your PC (`%APPDATA%\Conclavier`). There is no Conclavier account, no server of ours, and we collect nothing. What you send to an AI goes to its maker, through the maker's own program. You sign in there, and Conclavier never sees that sign-in. An API key is kept encrypted by Windows.

## For developers

An Electron app in plain JavaScript modules and TypeScript, with SQLite for storage and no web framework. Node.js 22.18 or later:

```
cd workspace
npm install
npm start
```

`npm test` runs the tests. They use stand-ins for the AIs and send nothing.
How the code is laid out and how the work is done: [AGENTS.md](AGENTS.md).

## Licence

Copyright (c) 2026 Ahmet Kadir Zengin, doing business as [MCVC Games](https://mcvcgames.com). Under the [MCVC Games License 1.1](LICENSE), with the permissions in [NOTICE](NOTICE): the app is free to use, for your work too, and you may read the code. You may not publish or pass on copies, changed or not, without permission. Third-party parts keep [their own licences](workspace/THIRD-PARTY-NOTICES.txt).

Questions and security reports: mcvcgamesdev@gmail.com

<sub>The pictures show the real app with a sample project and sample answers. Claude, ChatGPT and Gemini belong to their makers, who have no part in Conclavier.</sub>
