// What the AIs may use, in every chat (H6, the approved design page
// `design/h6-ai-tools/`, D262 to D264).
//
// A chat whose AI has tools works in a folder of its own, made by this app
// under <data>/chats/<conversation>, never in, or around, this app's files,
// the workspace file, a Codex's own folder or the system's temp folder. The
// person's settings (Settings, What the AIs may use) say which tools each AI
// has; the fence is the same as in a lead's run (runs/policy.mjs):
//
//   - Searching and reading the web, and reading and writing files in the
//     chat's folder, are done without asking.
//   - A command is run by this app in a Codex of its own started in the
//     folder: the folder only, no network, ten minutes at most, one at a
//     time. Claude asks the app to run it through a tool the app gives it;
//     ChatGPT runs it in its own Codex, in the same kind of sandbox.
//   - A picture an AI makes on its plan (ChatGPT's picture tool, Gemini's
//     picture helper) is kept in this app's own folder for the chat,
//     <data>/chats/<conversation>/pictures, never in the folder the AI can
//     write: listed in Files & media, and shown under the answer.
//   - A file outside the folder is asked of the person on a card in the
//     chat (chat/asks.mjs, D265), as in a lead's run; with no way to ask, it
//     is not used, and the AI is told the person can attach it.
//   - A website tab the person turned on for the chat (D265) is used by
//     Claude through the app: it reads the page, presses a numbered element,
//     or types into a search box. A press whose words may spend, send,
//     publish or delete is asked of the person first; nothing is pressed or
//     typed on a sign-in or payment page; every action is a line.
//   - (D268) One answer at a time uses a website tab: another waits its turn
//     until the first answer ends, the person stops it, or it has not used
//     the tab for TURN_IDLE_MS; it waits ten minutes at most.
//   - (D268) Where the web is on for it, an AI in a chat has a research
//     browser of its own for the answer (shell/sites.mjs): signed in to
//     nothing, public https pages only, thrown away when the answer ends.
//     It is read, pressed and searched like a tab, and a press that may
//     spend, send, publish or delete is asked on the same card.
//   - Everything else is refused, and the AI is told why.
//
// What the AI did is kept as one line per action, saved with its request
// in the ledger when the request ends (`request.tools_used`), the chat's
// folder left out of each path.

import { onlyReads } from "../setup/own.mjs";
import { mkdirSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { join, sep } from "node:path";
import { detectMedia } from "../domain/media.mjs";
import { newId } from "../store/ids.mjs";
import { checkSessionFolder, createSessionFolder } from "../codex/workspace.mjs";
import { decide, readPolicy, toolsFor } from "../runs/policy.mjs";
import { answerOf } from "../programs/mcp.mjs";
import { aiTone } from "../folder/places.mjs";

export const COMMAND_MINUTES = 10;
// The folder of an answer that is chosen when it starts.
const LATER = "the folder chosen when it starts";
const LINES_KEPT = 40;
const OUTPUT_TO_AI = 30_000;
const CHAT_ID = /^[a-z]{2,5}_[A-Za-z0-9_-]{12}$/;
// The largest picture kept, and the most kept for one answer.
const PICTURE_BYTES = 40 * 1024 * 1024;
const PICTURES_PER_ANSWER = 8;
const PICTURE_EXTENSION = { "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp", "image/gif": "gif" };

const anyTool = (tools) => tools.web || tools.files || tools.commands || tools.pictures;
// The words of an element that may spend, send, publish or delete: a press on
// it is asked of the person first (design, section 5).
export const RISKY = /\b(buy|pay|purchase|order|checkout|check out|subscribe|upgrade|generate|create|render|submit|send|post|publish|share|delete|remove|erase|confirm|book|donate|transfer|sign ?up|register|accept|agree|credits?)\b/i;
const SITE_STEPS = 12;
// Turns on a website tab (D268): how long a holder may leave it unused before
// another answer may take it, and how long another waits at most.
export const TURN_IDLE_MS = 30_000;
export const TURN_WAIT_MS = 10 * 60_000;
// The most pages an answer opens in its research browser.
const BROWSE_OPENS = 30;
// Who an AI is, as the person knows it: a member's name in a group, and in a
// direct chat the AI's own name, never the adapter's wording.
const AI_NAMES = { "claude-code": "Claude", "codex-chat": "ChatGPT", antigravity: "Gemini" };
// Which AI's own setup a request is of (D305).
const ownAiOf = (made) => (made.adapter?.id === "codex-chat" ? "codex" : made.adapter?.id === "antigravity" ? "gemini" : "claude");
const whoOf = (made) => (typeof made.who === "string" && made.who !== "" && !/^the (simulated )?adapter\b/.test(made.who) ? made.who : (AI_NAMES[made.adapter?.id] ?? "The AI"));

// A program's tool the person set to Asks: its arguments are shown whole on
// the card, so arguments too long to show are not sent (D266).
const MOST_SHOWN = 20_000;

const pause = (ms) =>
  new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    timer.unref?.();
  });

export function createChatTools({ root, forbidden = [], policyOf, runCommand = null, records = null, sitesOf = () => [], drive = () => null, research = () => null, asks = null, tell = () => {}, library = null, programs = null, programHost = null, ownSetup = null, notes = null, folders = null, log = () => {}, clock = () => Date.now(), wait = pause }) {
  // What an AI is doing in each website tab now, for the line above it.
  const siteWork = new Map();
  // The chat's own folder: made the first time one of its AIs has tools, and
  // checked on disk again each time after that.
  function folderOf(conversationId) {
    if (!CHAT_ID.test(String(conversationId))) throw new Error("That is not the id of a chat.");
    const checked = checkSessionFolder({ root, sessionId: conversationId, workspace: join(root, conversationId, "work") });
    if (checked.ok) return checked.workspace;
    return createSessionFolder({ root, sessionId: conversationId, forbidden }).workspace;
  }

  // The person's own setup for this AI (D305): Claude Code loads its servers
  // itself, so a program of the same name is not offered to it twice; ChatGPT
  // and Gemini are handed their rules file and the list of their skills.
  function ownOf(adapterId, offered) {
    if (!ownSetup) return { programs: offered };
    const ai = adapterId === "codex-chat" ? "codex" : adapterId === "antigravity" ? "gemini" : adapterId === "claude-code" ? "claude" : null;
    if (ai === "claude") return { programs: offered.filter((program) => !ownSetup.ownsServer("claude", program.name)) };
    let handed = null;
    try {
      handed = ai ? ownSetup.handedTo(ai) : null;
    } catch (error) {
      log(`the person's own setup could not be read, so it is not handed over this time: ${error?.message ?? error}`);
    }
    return { programs: offered, ...(handed?.rules ? { ownRules: handed.rules } : {}), ...(handed?.skills?.length ? { skills: handed.skills } : {}) };
  }

  // What one AI of a chat may use there, or null when it has no tools.
  // `adapterId` is the AI's program; an AI the settings do not know has none.
  function workFor(conversationId, adapterId) {
    const tools = toolsFor(readPolicy(policyOf()), adapterId);
    // ChatGPT's files go with its commands, in its sandbox.
    if (adapterId === "codex-chat") tools.files = tools.files && tools.commands;
    if (!runCommand) tools.commands = adapterId === "codex-chat" ? tools.commands : false;
    // Website tabs, through the app's own tools (D265): Claude's own server,
    // and since D267 the relay for ChatGPT and Gemini.
    const every = adapterId === "claude-code" || adapterId === "codex-chat" || adapterId === "antigravity";
    const sites = every && drive() ? sitesOf(conversationId).map((site) => ({ id: site.id, name: site.name })) : [];
    // Programs added in Services: every chat, each tool by its rule (D266, D267).
    let offered = [];
    try {
      offered = every && programs && programHost ? programs.forAi() : [];
    } catch (error) {
      log(`the programs could not be read, so none is offered this time: ${error?.message ?? error}`);
    }
    // A research browser of its own, where the web is on for it (D268).
    const browse = every && tools.web && research() !== null;
    if (!anyTool(tools) && sites.length === 0 && offered.length === 0) return null;
    // One folder for every AI (D349): the project's, or the chat's own. Which
    // one, and whether it is a copy, is settled when the answer starts
    // (hooksFor). Where its drive is gone, no file is read or written.
    const conversation = folders ? (records?.byId("conversations", conversationId) ?? null) : null;
    const gone = conversation ? folders.goneFor(conversation) !== null : false;
    if (gone) Object.assign(tools, { files: false, commands: false });
    const inPlace = conversation !== null && !gone && (tools.files || tools.commands || tools.pictures);
    let folder;
    try {
      folder = inPlace ? LATER : folderOf(conversationId);
    } catch (error) {
      log(`a chat's folder could not be made, so its AI has no tools this time: ${error?.message ?? error}`);
      return null;
    }
    return { role: "chat", folder, ...(inPlace ? { place: folders.toldOf(conversation) } : {}), ...(gone ? { gone: true } : {}), tools, sites, ...ownOf(adapterId, offered), ...(browse ? { browse: true } : {}), ...(inPlace && tools.files && library?.on() ? { library: true } : {}) };
  }

  // What a step of a lead's run is given besides its own tools (D269): the
  // website tabs on for the run's chat, the programs, and, where the web is on
  // for the step, a research browser of its own. The same as in a chat.
  function stepExtras(conversationId, adapterId, tools) {
    const every = adapterId === "claude-code" || adapterId === "codex-chat" || adapterId === "antigravity";
    if (!every) return { sites: [], programs: [] };
    const sites = drive() ? sitesOf(conversationId).map((site) => ({ id: site.id, name: site.name })) : [];
    let offered = [];
    try {
      offered = programs && programHost ? programs.forAi() : [];
    } catch (error) {
      log(`the programs could not be read, so none is offered to this step: ${error?.message ?? error}`);
    }
    return { sites, ...ownOf(adapterId, offered), ...(tools.web && research() !== null ? { browse: true } : {}), ...(tools.files && library?.on() ? { library: true } : {}) };
  }

  // The hooks a request of a chat is given (requests/host.mjs, workHooks).
  // A step of a run (D269) is given them too, for its tabs, programs and
  // research browser only: its lines go to the run (`say`), and its other
  // tools are the run's own (runs/engine.mjs).
  function hooksFor(made, { say = null, together = false } = {}) {
    let work = made.package?.work;
    if (work?.role !== "chat" && !(work?.role === "member" && say)) return null;
    // The folder this answer works in, and what it changes there (D349).
    let room = null;
    if (work.role === "chat" && work.place && folders) {
      try {
        room = folders.open({ conversationId: made.request.conversation_id, requestId: made.requestId, roundKey: made.request.message_id ?? null, who: whoOf(made), ai: aiTone(made.adapter?.id), together });
      } catch (error) {
        error.folder = true;
        throw error;
      }
      work = { ...work, folder: room.folder, shared: room.shared };
    }
    if (!work.folder) return null;
    const kept = [];
    const policy = readPolicy(policyOf());
    const used = { web: 0, read: 0, write: 0, command: 0, picture: 0, refused: 0, lines: [], more: 0 };
    const pictures = [];
    // Whether the answer has ended, and how many pages its research browser opened (D268).
    let finished = false;
    let browsed = 0;
    let browsedHost = "";
    const asked = [...(made.package?.input ?? [])].reverse().find((turn) => turn?.role === "user")?.text ?? "";
    const line = (kind, label) => {
      if (say) {
        say({ kind, label });
        return;
      }
      used[kind] = (used[kind] ?? 0) + 1;
      if (used.lines.length < LINES_KEPT) used.lines.push({ kind, label: shortLabel(label, work.folder) });
      else used.more += 1;
    };
    // A tool of the person's own servers or plugins (D305): only after their
    // yes in Settings › Your setup; one that only reads runs, any other is
    // asked of them on a card with what it sends shown whole.
    async function ownTool(question) {
      const server = String(question.server ?? "");
      const tool = String(question.tool ?? "");
      const named = `\u{201c}${tool}\u{201d} of ${server}`;
      const state = ownSetup ? ownSetup.serverState(ownAiOf(made), server) : "waiting";
      if (state !== "on") {
        line("refused", `Not used: ${named}, ${state === "off" ? "kept off by you" : "waiting for your yes in Settings \u{203a} Your setup"}`);
        return { allow: false, why: state === "off" ? "The person keeps that server off in Conclavier." : "The person has not said yes to that server in Conclavier yet. Tell them it waits in Settings \u{203a} Your setup." };
      }
      if (onlyReads(tool)) return { allow: true };
      const shown = String(question.sends ?? "{}");
      if (shown.length > MOST_SHOWN || !asks) {
        line("refused", `Not used: ${named}: ${asks ? "what it would send is too long to show you whole" : "it asks you, and there is no way to ask here"}`);
        return { allow: false, why: "It could not be shown to the person whole, so it was not used." };
      }
      const said = await asks.ask({ conversationId: made.request?.conversation_id, requestId: made.requestId ?? made.request?.id ?? null, who: whoOf(made), kind: "program_call", subject: { program: server, programId: null, tool, sends: shown, own: true } });
      if (!said.allow) {
        line("refused", `Not used: ${named}. ${said.why}`);
        return { allow: false, why: `${said.why} Do not try another way around it.` };
      }
      return { allow: true };
    }
    return {
      ...(room
        ? {
            work: { folder: room.folder, shared: room.shared },
            begin: () => room.begin(),
            finish: async () => {
              await Promise.all(kept);
              return room.finish();
            },
          }
        : {}),
      async permit(question) {
        // A use of a website tab is decided where it is done (site, below).
        if (question?.kind === "site") return { allow: (work.sites ?? []).length > 0 };
        // So is a program's tool, by its rule at that moment (program, below).
        if (question?.kind === "program") return { allow: (work.programs ?? []).length > 0 };
        // A skill of the person's own (D305): guidance, never permission.
        if (question?.kind === "skill") return { allow: true };
        // So is a note kept from earlier, only one the chat is given (D305).
        if (question?.kind === "note") return { allow: work.notes === true };
        // Looking in the person's library; a copy from it is asked as a new file (D350).
        if (question?.kind === "library") return { allow: work.library === true };
        // A tool of the person's own servers or plugins (D305).
        if (question?.kind === "own_tool") return ownTool(question);
        // And the research browser, where the web is on for this AI (D268).
        if (question?.kind === "browse") return work.browse === true && work.tools.web ? { allow: true } : { allow: false, why: "The web is off for you in this chat." };
        const decided = decide(question, { folder: work.folder, tools: work.tools, policy });
        if (decided.answer === "allow") return { allow: true };
        if (decided.answer === "ask" && asks) {
          const said = await asks.ask({ conversationId: made.request?.conversation_id, requestId: made.requestId ?? made.request?.id ?? null, who: whoOf(made), kind: "outside_folder", subject: decided.subject });
          line(said.allow ? (decided.subject.action === "read" ? "read" : "write") : "refused", said.allow ? `${question.label || "A file outside the folder"} \u{b7} you allowed it` : `Not used: ${question.label || "a file"}, outside this chat\u{2019}s folder. ${said.why}`);
          return said.allow ? { allow: true } : { allow: false, why: `${said.why} Do not try another way around it.` };
        }
        if (decided.answer === "ask") {
          line("refused", `Not used: ${question.label || "a file"} is outside this chat\u{2019}s folder`);
          return { allow: false, why: "That file is outside this chat\u{2019}s folder. In a chat the app does not use files outside it; tell the person, who can attach the file to their message." };
        }
        line("refused", `Not allowed: ${question.label || question.kind}. ${decided.why}`);
        return { allow: false, why: `${decided.why} The app refused it.` };
      },
      used(event) {
        line(String(event?.kind ?? "other"), String(event?.label ?? ""));
      },
      // A command an AI asked the app to run (Claude's run_command).
      async command({ command, why = "" }) {
        if (!work.tools.commands || !runCommand) return { ok: false, text: "Commands are off for you in this chat." };
        const asked = String(command ?? "").trim();
        if (asked === "") return { ok: false, text: "No command was given." };
        const ran = await runCommand({ workDir: work.folder, command: asked });
        const exit = ran.exitCode ?? null;
        line("command", `Ran ${asked.slice(0, 200)}${why ? ` (${String(why).slice(0, 120)})` : ""} \u{b7} in the sandbox, network off \u{b7} ${ran.state === "not_run" ? ran.summary : `exit ${exit}`}`);
        const output = String(ran.output ?? "");
        return {
          ok: ran.state !== "not_run",
          text: ran.state === "not_run" ? `The app could not run it: ${ran.summary}` : `exit code ${exit}\n${output.length > OUTPUT_TO_AI ? `\u{2026}${output.slice(output.length - OUTPUT_TO_AI)}` : output}`,
        };
      },
      // A picture the AI made on its plan: kept in this app's folder for the
      // chat, and listed in Files & media. Returns whether it was kept.
      picture({ bytes, by = "" } = {}) {
        if (!records) return false;
        if (!work.tools.pictures) {
          line("refused", "Not kept: a picture, while pictures are off for this AI");
          return false;
        }
        if (!(bytes instanceof Uint8Array) || bytes.length === 0 || bytes.length > PICTURE_BYTES || pictures.length >= PICTURES_PER_ANSWER) {
          line("refused", "Not kept: a picture that was empty, too large, or one too many");
          return false;
        }
        const mime = sniffPicture(bytes);
        if (!mime) {
          line("refused", "Not kept: a file that is not a picture this app shows");
          return false;
        }
        const conversationId = made.request?.conversation_id ?? null;
        const conversation = conversationId ? records.byId("conversations", conversationId) : null;
        if (!conversation || !CHAT_ID.test(conversation.id)) return false;
        const extension = PICTURE_EXTENSION[mime];
        const media = detectMedia(`picture.${extension}`, bytes.subarray(0, 64));
        if (media.mediaKind !== "image") return false;
        const id = newId("ast");
        const folder = join(root, conversation.id, "pictures");
        const path = join(folder, `${id}.${extension}`);
        const size = pictureSize(bytes);
        const who = whoOf(made);
        const number = pictures.length + 1;
        const name = `${slug(asked) || "picture"}_${number}.${extension}`;
        try {
          mkdirSync(folder, { recursive: true });
          writeFileSync(path, bytes, { flag: "wx" });
          const at = records.iso();
          records.tx(() => {
            records.insert("assets", {
              id,
              project_id: conversation.project_id ?? null,
              conversation_id: conversation.id,
              kind: "artifact",
              display_name: name,
              description: `Made by ${who} in this chat, on your plan${size ? ` \u{b7} ${size.width} \u{d7} ${size.height}` : ""}.`,
              storage: "managed",
              path,
              media_kind: media.mediaKind,
              mime: media.mime,
              size_bytes: bytes.length,
              sha256: createHash("sha256").update(bytes).digest("hex"),
              file_mtime_ms: Date.now(),
              status: "available",
              status_checked_at: at,
              source_model: `${who} \u{b7} picture${by ? ` \u{b7} ${String(by).slice(0, 60)}` : ""}`,
              origin: "provider",
              created_at: at,
              updated_at: at,
            });
            records.event({
              type: "asset.made",
              projectId: conversation.project_id ?? null,
              conversationId: conversation.id,
              subjectId: id,
              summary: `${who} made a picture in this chat on your plan (${name}). It is kept in Files & media.`,
              data: { requestId: made.requestId ?? made.request?.id ?? null, size: bytes.length, width: size?.width ?? null, height: size?.height ?? null },
            });
          });
        } catch (error) {
          log(`a picture an AI made could not be kept: ${error?.message ?? error}`);
          return false;
        }
        pictures.push(id);
        // In the folder too, with everything else that was made (D349).
        if (room) kept.push(room.keepPicture(bytes, name).catch((error) => log(`a picture could not be put in the folder: ${error?.message ?? error}`)));
        line("picture", `Made a picture: ${name}${size ? ` \u{b7} ${size.width} \u{d7} ${size.height}` : ""}`);
        return true;
      },
      // A website tab the person turned on for this chat (D265).
      async site({ action, site: name, element = null, text = "", why = "" } = {}) {
        const conversationId = made.request?.conversation_id ?? null;
        const requestId = made.requestId ?? made.request?.id ?? null;
        const given = (work.sites ?? []).find((one) => one.name.toLowerCase() === String(name ?? "").trim().toLowerCase());
        const still = given && conversationId ? sitesOf(conversationId).some((one) => one.id === given.id) : false;
        const driver = drive();
        if (!given || !still || !driver) return { ok: false, text: "That website tab is not turned on for this chat now. Tell the person; only they turn it on." };
        let now = siteWork.get(given.id);
        if (now?.stopped && now.requestId === requestId) return { ok: false, text: "The person stopped your use of this tab for this answer. Do not use it again in this answer." };
        // Turns (D268): another answer holds the tab while it uses it.
        const busy = (held) => Boolean(held) && held.requestId !== requestId && !held.stopped && clock() - held.lastAt < TURN_IDLE_MS;
        if (busy(now)) {
          const holder = now.who;
          const until = clock() + TURN_WAIT_MS;
          while (busy(siteWork.get(given.id)) && clock() < until && !finished) await wait(500);
          if (finished) return { ok: false, text: "Your answer has ended." };
          now = siteWork.get(given.id);
          if (busy(now)) {
            line("refused", `Not used: ${given.name}: ${holder} was using it for ten minutes`);
            return { ok: false, text: `${holder} is using that tab, and it was not free in ten minutes. Say so in your answer.` };
          }
          line("wait", `Waited for ${given.name}: ${holder} was using it`);
        }
        const state = now?.requestId === requestId ? now : { requestId, conversationId, serviceId: given.id, who: whoOf(made), why: "", since: records?.iso?.() ?? new Date().toISOString(), steps: [], stopped: false, lastAt: clock() };
        state.lastAt = clock();
        if (why) state.why = String(why).slice(0, 120);
        siteWork.set(given.id, state);
        driver.using(given.id, { who: state.who, requestId });
        const step = (kind, label) => {
          state.lastAt = clock();
          state.steps.push({ kind, label });
          if (state.steps.length > SITE_STEPS) state.steps.shift();
          line(kind === "refused" ? "refused" : "site", label);
          tell(conversationId);
        };
        tell(conversationId);
        try {
          if (action === "read") {
            const page = await driver.read(given.id);
            if (!page.ok) return { ok: false, text: page.message };
            step("site", `Read the page \u{201c}${page.title || page.host}\u{201d} on ${given.name}`);
            return {
              ok: true,
              text: [
                `Page: ${page.title} (${page.address || page.host})`,
                page.signIn ? "This is a sign-in or payment page: the person signs in and pays here themselves. Nothing is pressed or typed here; tell the person." : "",
                "",
                "Text:",
                page.text,
                "",
                "Elements (press with site_press, type into a search box with site_search):",
                ...page.elements.map((one) => `[${one.n}] ${one.role}${one.search ? ", search box" : ""}: ${one.name}`),
              ].filter((one, index) => index !== 1 || one !== "").join("\n"),
            };
          }
          const target = Number.isInteger(element) ? driver.elementOf(given.id, element) : null;
          if (!target) return { ok: false, text: "There is no such element on the page you last read. Read the page again." };
          if (action === "search") {
            const words = String(text ?? "").trim().slice(0, 200);
            if (words === "") return { ok: false, text: "No words were given to search for." };
            const done = await driver.search(given.id, element, words);
            if (!done.ok) {
              step(done.refused || done.signIn ? "refused" : "site", `${done.refused || done.signIn ? "Not typed" : "Could not type"}: \u{201c}${words}\u{201d} on ${given.name}. ${done.message}`);
              return { ok: false, text: done.message };
            }
            step("site", `Searched \u{201c}${words}\u{201d} on ${given.name}`);
            return { ok: true, text: `Searched. Now on \u{201c}${done.title}\u{201d} (${done.address || done.host}). Read the page to see it.` };
          }
          if (action !== "press") return { ok: false, text: "That is not something done on a website here." };
          let allowed = false;
          if (RISKY.test(target.name)) {
            if (!asks) {
              step("refused", `Not pressed: \u{201c}${target.name}\u{201d} on ${given.name}: it may spend or send, and there is no way to ask the person here.`);
              return { ok: false, text: "That press may spend, send, publish or delete, and the person could not be asked. It was not pressed." };
            }
            step("asked", `Wants to press \u{201c}${target.name}\u{201d} \u{b7} asked you`);
            const said = await asks.ask({ conversationId, requestId, who: state.who, kind: "site_press", subject: { site: given.name, serviceId: given.id, element: target.name, why: String(why || state.why || "").slice(0, 200) } });
            if (!said.allow) {
              step("refused", `Not pressed: \u{201c}${target.name}\u{201d} on ${given.name}. ${said.why}`);
              return { ok: false, text: `${said.why} It was not pressed. Do not try another way around it.` };
            }
            allowed = true;
          }
          const done = await driver.press(given.id, element, { allowed });
          if (!done.ok) {
            step(done.signIn ? "refused" : "site", `${done.signIn ? "Not pressed" : "Could not press"}: \u{201c}${target.name}\u{201d} on ${given.name}. ${done.message}`);
            return { ok: false, text: done.message };
          }
          step("site", `Pressed \u{201c}${target.name}\u{201d} on ${given.name}${allowed ? " \u{b7} you allowed it" : ""}`);
          return { ok: true, text: `Pressed. Now on \u{201c}${done.title}\u{201d} (${done.address || done.host}). Read the page to see it.` };
        } catch (error) {
          log(`a website tab could not be used: ${error?.message ?? error}`);
          return { ok: false, text: "The app could not do that in the tab." };
        }
      },
      // One of the person's own skills, read for ChatGPT or Gemini (D305).
      async skill({ name = "", file = "" } = {}) {
        const ai = ownAiOf(made);
        if (!ownSetup || !work.skills?.length || (ai !== "codex" && ai !== "gemini")) return { ok: false, text: "No skills of the person's are offered to you here." };
        if (finished) return { ok: false, text: "Your answer has ended." };
        const read = ownSetup.readSkill(ai, name, file);
        line(read.ok ? "skill" : "refused", read.ok ? `Read the skill ${String(name).slice(0, 80)}${file ? `, ${String(file).slice(0, 120)}` : ""}` : `Not read: the skill ${String(name).slice(0, 80)}. ${read.text}`);
        return read;
      },
      // The whole of a note brought in from the person's other apps (D305):
      // only a note this chat is given.
      async note({ id = "" } = {}) {
        const conversationId = made.request?.conversation_id ?? null;
        if (!notes || work.notes !== true || !conversationId) return { ok: false, text: "No note of that kind is given to you here." };
        if (finished) return { ok: false, text: "Your answer has ended." };
        const read = notes.read(conversationId, String(id));
        line(read.ok ? "note" : "refused", read.ok ? "Read a note kept from earlier" : "Not read: a note kept from earlier. It is not one of this chat\u{2019}s.");
        return read;
      },
      // The person's shared library (D350): looked through, or copied from
      // into the folder this answer works in.
      async library({ action, text = "", kind = "", path = "", to = "" } = {}) {
        if (!library || work.library !== true) return { ok: false, text: "No library is offered to you here." };
        if (finished) return { ok: false, text: "Your answer has ended." };
        if (action === "search") {
          const found = await library.search({ text, kind });
          line("library", `Looked in your library for ${String(text).slice(0, 120)}${found.ok ? ` \u{b7} ${found.count === 0 ? "nothing fits" : `${found.count} found`}` : ""}`);
          return found;
        }
        const copied = await library.copy({ path, to, folder: work.folder });
        line(copied.ok ? "library" : "refused", copied.ok ? `Copied ${copied.from} from your library to ${copied.into}` : `Not copied from your library: ${String(path).slice(0, 200)}. ${copied.text}`);
        return copied;
      },
      // The AI's research browser for this answer (D268).
      async browse({ action, url = "", element = null, text = "", why = "" } = {}) {
        const conversationId = made.request?.conversation_id ?? null;
        const requestId = made.requestId ?? made.request?.id ?? null;
        const driver = research();
        if (!work.browse || !work.tools.web || !driver || !requestId) {
          line("refused", "Not used: a research browser, while the web is off for this AI");
          return { ok: false, text: "You have no research browser here: the web is off for you in this chat." };
        }
        if (finished) return { ok: false, text: "Your answer has ended." };
        const page = (read) =>
          [
            `Page: ${read.title} (${read.address || read.host})`,
            read.signIn ? "This is a sign-in or payment page. Your research browser is signed in to nothing, and nothing is pressed or typed here." : "",
            "",
            "Text:",
            read.text,
            "",
            "Elements (press with browse_press, type into a search box with browse_search):",
            ...read.elements.map((one) => `[${one.n}] ${one.role}${one.search ? ", search box" : ""}: ${one.name}`),
          ]
            .filter((one, index) => index !== 1 || one !== "")
            .join("\n");
        try {
          if (action === "open") {
            if (browsed >= BROWSE_OPENS) return { ok: false, text: `You opened ${BROWSE_OPENS} pages in this answer, the most for one answer.` };
            browsed += 1;
            const opened = await driver.open(requestId, String(url ?? "").trim());
            if (!opened.ok) {
              line(opened.refused ? "refused" : "browse", `${opened.refused ? "Not opened" : "Could not open"}: ${String(url).slice(0, 200)} in its research browser. ${opened.message}`);
              return { ok: false, text: opened.message };
            }
            browsedHost = opened.host;
            line("browse", `Opened \u{201c}${opened.title || opened.host}\u{201d} (${opened.host}) in its research browser`);
            return { ok: true, text: page(opened) };
          }
          if (action === "read") {
            const read = await driver.read(requestId);
            if (!read.ok) {
              line("note", `Could not read its research browser: ${read.message}`);
              return { ok: false, text: read.message };
            }
            browsedHost = read.host;
            return { ok: true, text: page(read) };
          }
          const target = Number.isInteger(element) ? driver.elementOf(requestId, element) : null;
          if (!target) {
            line("note", "Could not use its research browser: no such element on the page it last read");
            return { ok: false, text: "There is no such element on the page you last read. Read the page again." };
          }
          if (action === "search") {
            const words = String(text ?? "").trim().slice(0, 200);
            if (words === "") return { ok: false, text: "No words were given to search for." };
            const done = await driver.search(requestId, element, words);
            if (!done.ok) {
              line(done.refused || done.signIn ? "refused" : "browse", `${done.refused || done.signIn ? "Not typed" : "Could not type"}: \u{201c}${words}\u{201d} in its research browser. ${done.message}`);
              return { ok: false, text: done.message };
            }
            line("browse", `Searched \u{201c}${words}\u{201d} on ${done.host} in its research browser`);
            return { ok: true, text: `Searched. Now on \u{201c}${done.title}\u{201d} (${done.address || done.host}). Read the page to see it.` };
          }
          if (action !== "press") return { ok: false, text: "That is not something done in a research browser." };
          let allowed = false;
          if (RISKY.test(target.name)) {
            if (!asks) {
              line("refused", `Not pressed: \u{201c}${target.name}\u{201d} in its research browser: it may spend or send, and there is no way to ask the person here.`);
              return { ok: false, text: "That press may spend, send, publish or delete, and the person could not be asked. It was not pressed." };
            }
            line("asked", `Wants to press \u{201c}${target.name}\u{201d} in its research browser \u{b7} asked you`);
            const said = await asks.ask({ conversationId, requestId, who: whoOf(made), kind: "site_press", subject: { site: `${browsedHost || "a page"}, in its research browser`, serviceId: null, element: target.name, why: String(why || "").slice(0, 200) } });
            if (!said.allow) {
              line("refused", `Not pressed: \u{201c}${target.name}\u{201d} in its research browser. ${said.why}`);
              return { ok: false, text: `${said.why} It was not pressed. Do not try another way around it.` };
            }
            allowed = true;
          }
          const done = await driver.press(requestId, element);
          if (!done.ok) {
            line(done.signIn ? "refused" : "browse", `${done.signIn ? "Not pressed" : "Could not press"}: \u{201c}${target.name}\u{201d} in its research browser. ${done.message}`);
            return { ok: false, text: done.message };
          }
          line("browse", `Pressed \u{201c}${target.name}\u{201d} on ${done.host} in its research browser${allowed ? " \u{b7} you allowed it" : ""}`);
          return { ok: true, text: `Pressed. Now on \u{201c}${done.title}\u{201d} (${done.address || done.host}). Read the page to see it.` };
        } catch (error) {
          log(`a research browser could not be used: ${error?.message ?? error}`);
          line("note", "Could not use its research browser: the app could not do it");
          return { ok: false, text: "The app could not do that in your research browser." };
        }
      },
      // A tool of a program the person added (D266), by its rule now.
      async program({ app, args = {} } = {}) {
        const conversationId = made.request?.conversation_id ?? null;
        const requestId = made.requestId ?? made.request?.id ?? null;
        const offered = (work.programs ?? []).some((program) => program.tools.some((tool) => tool.app === app));
        const found = offered && programs ? programs.toolByApp(app) : null;
        if (!found || found.rule === "off" || found.state !== "ok") {
          line("refused", `Not used: a program\u{2019}s tool that is off now${found ? ` (${found.tool} of ${found.program.name})` : ""}`);
          return { ok: false, text: "That tool is off now. Only the person turns a tool on, in Services." };
        }
        const who = whoOf(made);
        const named = `\u{201c}${found.tool}\u{201d} of ${found.program.name}`;
        let allowed = false;
        if (found.rule === "asks") {
          const shown = JSON.stringify(args, null, 2) ?? "{}";
          if (shown.length > MOST_SHOWN) {
            line("refused", `Not used: ${named}: what it would send is too long to show you whole`);
            return { ok: false, text: "What you would send is too long to show the person whole, so it was not sent." };
          }
          if (!asks) {
            line("refused", `Not used: ${named}: it asks you, and there is no way to ask here`);
            return { ok: false, text: "This tool asks the person first, and they could not be asked here. It was not used." };
          }
          const said = await asks.ask({ conversationId, requestId, who, kind: "program_call", subject: { program: found.program.name, programId: found.program.id, tool: found.tool, sends: shown } });
          if (!said.allow) {
            line("refused", `Not used: ${named}. ${said.why}`);
            return { ok: false, text: `${said.why} The tool was not used. Do not try another way around it.` };
          }
          allowed = true;
        }
        try {
          const running = await programHost.use(found.spec, found.key, requestId);
          // Read again as it started: a tool that changed since the person looked is off.
          programs.reconcile(found.program.id, running.tools, { why: "started for an answer" });
          const now = programs.toolByApp(app);
          if (!now || now.state !== "ok" || now.rule === "off") {
            line("refused", `Not used: ${named}: it changed since you looked at it, so it is off until you look again in Services`);
            return { ok: false, text: "The program changed this tool since the person looked at it, so it is off until they look again." };
          }
          const result = await running.call(found.tool, args);
          const answer = answerOf(result);
          line("program", `${answer.isError ? "Used, and it said it failed" : "Used"} ${named}${allowed ? " \u{b7} you allowed it" : ""}`);
          return { ok: !answer.isError, text: answer.content.find((item) => item.type === "text")?.text ?? "", content: answer.content };
        } catch (error) {
          line("program", `Could not use ${named}: ${String(error?.message ?? error).slice(0, 200)}`);
          return { ok: false, text: `The program could not be used: ${String(error?.message ?? error).slice(0, 300)}` };
        }
      },
      // When the request has ended: what it did, kept in the ledger.
      ended(request) {
        finished = true;
        research()?.close(request.id);
        asks?.withdraw(request.id);
        programHost?.release(request.id).catch((error) => log(`a program could not be ended: ${error?.message ?? error}`));
        for (const [serviceId, state] of [...siteWork]) {
          if (state.requestId !== request.id) continue;
          siteWork.delete(serviceId);
          drive()?.using(serviceId, null);
          tell(state.conversationId);
        }
        // A step's lines are the run's to keep.
        if (say) return;
        if (records && pictures.length > 0 && request.reply_message_id) {
          try {
            records.tx(() => {
              const message = request.reply_message_id;
              const start = records.assetsOfMessage(message).length;
              pictures.forEach((assetId, index) => records.insert("message_assets", { message_id: message, asset_id: assetId, position: start + index }));
            });
          } catch (error) {
            log(`a picture could not be put with its answer; it stays in Files & media: ${error?.message ?? error}`);
          }
        }
        if (!records || used.lines.length === 0) return;
        try {
          records.tx(() =>
            records.event({
              type: "request.tools_used",
              conversationId: request.conversation_id,
              subjectId: request.id,
              summary: `${whoOf(made)} used its tools in this chat: ${counts(used)}.`,
              data: { requestId: request.id, lines: used.lines, more: used.more, counts: { web: used.web, read: used.read, write: used.write, command: used.command, picture: used.picture, browse: used.browse ?? 0, refused: used.refused } },
            }),
          );
        } catch (error) {
          log(`what a chat's AI did could not be kept: ${error?.message ?? error}`);
        }
      },
    };
  }

  // A picture of a run's running app (D285), taken by a step's AI: kept with
  // the run's chat like the pictures the AIs make, never in the run's copy.
  // Returns its id, or null.
  function keepAppPicture({ conversationId, bytes, who, name, description }) {
    if (!records || !(bytes instanceof Uint8Array) || bytes.length === 0 || bytes.length > PICTURE_BYTES) return null;
    const conversation = records.byId("conversations", conversationId);
    if (!conversation || !CHAT_ID.test(conversation.id) || sniffPicture(bytes) !== "image/png") return null;
    const media = detectMedia("picture.png", bytes.subarray(0, 64));
    if (media.mediaKind !== "image") return null;
    const id = newId("ast");
    const folder = join(root, conversation.id, "pictures");
    const path = join(folder, `${id}.png`);
    const size = pictureSize(bytes);
    mkdirSync(folder, { recursive: true });
    writeFileSync(path, bytes, { flag: "wx" });
    const at = records.iso();
    records.tx(() => {
      records.insert("assets", { id, project_id: conversation.project_id ?? null, conversation_id: conversation.id, kind: "artifact", display_name: String(name).slice(0, 120), description: `${String(description).slice(0, 300)}${size ? ` \u{b7} ${size.width} \u{d7} ${size.height}` : ""}`, storage: "managed", path, media_kind: media.mediaKind, mime: media.mime, size_bytes: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex"), file_mtime_ms: Date.now(), status: "available", status_checked_at: at, source_model: `${String(who).slice(0, 60)} \u{b7} the running app`, origin: "provider", created_at: at, updated_at: at });
    });
    return id;
  }

  // A picture of a chat is this app's own file only where this app put it.
  const picturesRoot = join(root, "");
  const ownsPicture = (asset) =>
    asset?.storage === "managed" && asset.origin === "provider" && asset.kind === "artifact" && typeof asset.path === "string" && asset.path.startsWith(picturesRoot + sep) && asset.path.split(sep).at(-2) === "pictures";

  // What an AI is doing in a chat's website tabs now, for the page.
  function sitesInUse(conversationId) {
    return [...siteWork.values()].filter((state) => state.conversationId === conversationId).map((state) => ({ serviceId: state.serviceId, who: state.who, why: state.why, since: state.since, steps: state.steps.slice(), stopped: state.stopped }));
  }
  // The person's Stop on the line above a tab: the AI uses it no more in that answer.
  function stopSite({ serviceId }) {
    const state = siteWork.get(serviceId);
    if (!state) return { ok: true };
    state.stopped = true;
    state.steps.push({ kind: "refused", label: "You stopped it" });
    tell(state.conversationId);
    return { ok: true };
  }

  return { workFor, stepExtras, hooksFor, folderOf, ownsPicture, keepAppPicture, sitesInUse, stopSite };
}

// What kind of picture the bytes are, from their first bytes, or null.
function sniffPicture(bytes) {
  if (bytes.length > 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return "image/png";
  if (bytes.length > 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "image/jpeg";
  if (bytes.length > 12 && String.fromCharCode(...bytes.subarray(0, 4)) === "RIFF" && String.fromCharCode(...bytes.subarray(8, 12)) === "WEBP") return "image/webp";
  if (bytes.length > 6 && String.fromCharCode(...bytes.subarray(0, 4)) === "GIF8") return "image/gif";
  return null;
}

// A picture's width and height, where its header says them (PNG, JPEG), or null.
export function pictureSize(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (sniffPicture(bytes) === "image/png" && bytes.length >= 24) return { width: view.getUint32(16), height: view.getUint32(20) };
  if (sniffPicture(bytes) === "image/jpeg") {
    let at = 2;
    while (at + 9 < bytes.length) {
      if (bytes[at] !== 0xff) return null;
      const marker = bytes[at + 1];
      const length = view.getUint16(at + 2);
      if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) return { width: view.getUint16(at + 7), height: view.getUint16(at + 5) };
      at += 2 + length;
    }
  }
  return null;
}

// A few words of the person's message as a file name: "warden_gate".
const FILLER = new Set("the and you can could would please make made draw create generate picture pictures image images photo one small big little plain nothing else with your this that for from into some just only then them they what when have give show".split(" "));
function slug(words) {
  return String(words).toLowerCase().replace(/[^a-z0-9]+/g, " ").trim().split(" ").filter((word) => word.length > 2 && !FILLER.has(word)).slice(0, 3).join("_").slice(0, 32);
}

function counts(used) {
  const parts = [
    used.web && `${used.web} web`,
    used.read && `${used.read} read`,
    used.write && `${used.write} written`,
    used.command && `${used.command} ${used.command === 1 ? "command" : "commands"}`,
    used.picture && `${used.picture} ${used.picture === 1 ? "picture" : "pictures"}`,
    used.skill && `${used.skill} ${used.skill === 1 ? "skill" : "skills"}`,
    used.note && `${used.note} ${used.note === 1 ? "note" : "notes"}`,
    used.library && `${used.library} from your library`,
    used.site && `${used.site} on a website`,
    used.browse && `${used.browse} in a research browser`,
    used.program && `${used.program} with a program`,
    used.refused && `${used.refused} refused`,
  ].filter(Boolean);
  return parts.join(", ") || "nothing";
}

// A label as the person reads it: the chat's own folder is left out of a path.
function shortLabel(label, folder) {
  let text = String(label ?? "").slice(0, 400);
  if (folder) {
    for (const form of [folder, folder.replaceAll("\\", "/")]) {
      text = text.split(`${form}\\`).join("").split(`${form}/`).join("").split(form).join("this chat\u{2019}s folder");
    }
  }
  return text;
}
