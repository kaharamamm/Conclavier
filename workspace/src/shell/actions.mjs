// The named actions the page can ask for. There is no general "run this":
// the page names one of these, the main process checks where the request
// came from, and the service checks what it carries.
//
// Three kinds:
//
//   look    changes nothing but what is selected. Afterwards the files that
//           are on screen are looked at again, so a file that went away is
//           shown as missing.
//   quiet   answers a question and sends no new picture of the workspace.
//   (else)  changes something and sends the new picture back.
//
// A path never comes from the page. Where a file is needed, the main process
// opens the system's file dialog and the person chooses.
//
// Nothing about a request comes from the page but a conversation and a text,
// or the id of a request or of a connection. Which adapter is used, which
// model, what is sent and where to are worked out in the main process from
// the workspace's own records. Anything else the page puts in is not read.
//
// Of signing in the page gives the id of a connection, and that is all. It
// is never given a token, a code, or the address the browser was sent to,
// and it cannot say that a sign-in succeeded: what it is told is where the
// sign-in stands, in words.
//
// Of a coding session the page gives a connection's id, a session's id, a
// task's text, or a question's id and a yes or a no. It never names a
// folder, a command, a change or what a yes is for: the main process holds
// the question as it was shown, and a yes is to that.
//
// The same names are listed in preload.cjs. The smoke test checks that the
// two lists are the same.

import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { copyFile, readFile, stat } from "node:fs/promises";
import { InputError } from "../domain/validate.mjs";
import { isId } from "../store/ids.mjs";
import { AI_PROGRAMS } from "../domain/programs.mjs";

const needPrograms = (service, shell) => {
  const book = service.programs?.();
  if (!book || !shell?.programHost) throw new InputError("Programs are not in this window.");
  return book;
};
// After an AI was put on a plan or a key: its own program is asked whether it
// can be used so, and a run that waited for it looks again.
async function paid(service, shell, done) {
  if (!done.ok || !done.changed) return { ok: done.ok, changed: false, ...(done.ok ? {} : { code: done.code, message: done.message }) };
  const checked = await shell.host.checkConnection({ id: done.connectionId });
  shell.runs?.limitsChanged(done.connectionId);
  return { ok: true, changed: true, ready: checked.ok === true, ...(checked.ok ? {} : { message: checked.message ?? null }) };
}
const needFolders = (service) => {
  const folders = service.folders?.();
  if (!folders) throw new InputError("The folder for your files is not in this window.");
  return folders;
};
const needServices = (service) => {
  const book = service.services();
  if (!book) throw new InputError("Services are not in this window.");
  return book;
};

const HELD_FOR_MS = 5 * 60_000;

// When the service says a file is different from the one that was linked, the
// question is put to the person. What is held for their answer is the record,
// the place, and the fingerprint of the file as it was read for the question,
// so that the answer can only ever be about that content. The page is told
// the file's name, its size and the beginning of the fingerprint, to show; the
// place and the whole fingerprint stay here.
function askBeforeLinking(outcome, shell, id, path) {
  if (!(outcome.ok === false && outcome.code === "different_content")) return outcome;
  const { sha256, ...told } = outcome;
  return { ...told, fingerprint: sha256.slice(0, 16), token: shell.hold({ id, path, sha256 }) };
}

export const ACTIONS = {
  view: { look: true, run: () => ({}) },

  // A new project's folder is made by the app, or is one the person has and
  // chose in the system's dialog: the page gives back the token of that
  // choice, never a path. A repository of theirs is linked instead (H5).
  createProject: {
    async run(service, input, shell) {
      const chosen = input.folder ? shell.take(input.folder) : null;
      if (input.folder && !chosen?.ownFolder) return { ok: false, code: "gone", message: "Choose the folder again." };
      if (chosen?.repository) {
        const made = service.createProject({ name: input.name });
        const linked = await service.copies().link({ projectId: made.id, path: chosen.ownFolder });
        return linked?.ok === false ? { ...made, folder: linked.message } : made;
      }
      return service.createProject({ name: input.name, ownPath: chosen?.ownFolder ?? null });
    },
  },
  pickProjectFolder: {
    quiet: true,
    async run(service, input, shell) {
      const folders = needFolders(service);
      const path = await shell.pickFolder({ title: "Choose the project\u{2019}s folder" });
      if (!path) return { cancelled: true };
      const repository = existsSync(join(path, ".git"));
      const bad = repository ? null : folders.ownRefusal(path);
      if (bad) return { ok: false, code: "not_allowed", message: bad };
      return { ok: true, token: shell.hold({ ownFolder: path, repository }), path, repository };
    },
  },
  projectFolderPath: { quiet: true, run: (service, input) => ({ ok: true, path: needFolders(service).nextPath(String(input.name ?? "").slice(0, 200)) }) },
  // The files of a project, a chat, or everything (D349). A row has a key,
  // which the main process looks up; a path never comes from the page.
  folderList: { quiet: true, run: (service, input) => needFolders(service).list({ scope: input.scope === "all" ? "all" : "place", conversationId: input.conversationId ?? null, projectId: input.projectId ?? null, key: input.key ?? null }) },
  openInFolder: {
    quiet: true,
    async run(service, input, shell) {
      const folders = needFolders(service);
      const found = input.root === true ? { ok: true, path: folders.view().path, folder: folders.view().state === "ok" } : input.versionId ? await folders.whereIsVersion(input.versionId) : folders.whereIs(input.key);
      if (!found.ok) return found;
      // A document or a picture is opened by its own program. What could run
      // is shown in its folder, and so is anything on "show".
      if (input.show === true || !(found.folder || found.opens)) {
        shell.reveal(found.path);
        return { ok: true, shown: true };
      }
      const failed = await shell.openPath(found.path);
      if (!failed) return { ok: true };
      shell.reveal(found.path);
      return { ok: true, shown: true };
    },
  },
  addToFolder: {
    async run(service, input, shell) {
      const folders = needFolders(service);
      const paths = await shell.pickFiles({ title: "Add files to the folder", single: false });
      if (paths.length === 0) return { cancelled: true };
      return folders.addFiles({ key: input.key ?? null, conversationId: input.conversationId ?? null, projectId: input.projectId ?? null, paths });
    },
  },
  undoFiles: { run: (service, input) => needFolders(service).undo({ requestId: input.requestId ?? null, runId: input.runId ?? null }) },
  chooseVersion: { run: (service, input) => needFolders(service).choose({ versionId: input.versionId }) },
  chooseFolderRoot: {
    async run(service, input, shell) {
      const folders = needFolders(service);
      const path = await shell.pickFolder({ title: "Choose where your AIs keep their files" });
      if (!path) return { cancelled: true };
      return folders.chooseRoot({ path });
    },
  },
  // The library every AI looks through first (D350): only the person says which.
  chooseLibrary: {
    async run(service, input, shell) {
      const library = service.library();
      if (!library) return { ok: false, code: "no_folder", message: "This window has no shared library." };
      if (input.none === true) return library.choose({ path: null });
      const path = await shell.pickFolder({ title: "Choose your shared library" });
      return path ? library.choose({ path }) : { cancelled: true };
    },
  },
  lookForFolder: {
    async run(service) {
      const folders = needFolders(service);
      if (folders.rootState().state !== "gone") await folders.landLeft();
      return { ok: true, ...folders.rootState() };
    },
  },
  renameProject: { run: (service, input) => service.renameProject({ id: input.id, name: input.name }) },
  selectProject: { look: true, run: (service, input) => service.selectProject({ id: input.id ?? null }) },

  createConversation: { run: (service, input) => service.createConversation({ projectId: input.projectId ?? null, title: input.title ?? "", mode: input.mode ?? null }) },
  renameConversation: { run: (service, input) => service.renameConversation({ id: input.id, title: input.title, topic: input.topic }) },
  openConversation: { look: true, run: (service, input) => service.openConversation({ id: input.id }) },
  moveConversation: { run: (service, input) => service.moveConversation({ id: input.id, projectId: input.projectId ?? null }) },
  archiveConversation: { run: (service, input) => service.archiveConversation({ id: input.id, archived: input.archived }) },
  setMode: { run: (service, input) => service.setMode({ id: input.id, mode: input.mode }) },

  addMessage: { run: (service, input) => service.addMessage({ conversationId: input.conversationId, body: input.body }) },
  saveDraft: { quiet: true, run: (service, input) => service.saveDraft({ conversationId: input.conversationId, body: input.body }) },
  // A message sent while an answer is still coming waits (H6). The main
  // process sends it when that answer is complete; Send now is the person's.
  queueMessage: { run: (service, input) => service.queue.add({ conversationId: input.conversationId, body: input.body, to: input.to ?? null, skills: input.skills ?? null }) },
  unqueueMessage: { run: (service, input) => service.queue.take({ conversationId: input.conversationId, id: input.id, back: input.back === true }) },
  sendQueuedNow: { run: (service, input, shell) => shell.sendQueued(input.conversationId, { byItself: false }) },
  searchChats: { quiet: true, run: (service, input) => service.searchChats({ text: input.text }) },
  earlierMessages: { quiet: true, run: (service, input) => service.earlierMessages({ conversationId: input.conversationId, beforeSeq: input.beforeSeq }) },
  earlierEvents: { quiet: true, run: (service, input) => service.earlierEvents({ conversationId: input.conversationId ?? null, projectId: input.projectId ?? null, beforeId: input.beforeId }) },

  saveRoster: { run: (service, input) => service.saveRoster({ conversationId: input.conversationId, mode: input.mode, participants: input.participants }) },
  applyPreset: { run: (service, input) => service.applyPreset({ conversationId: input.conversationId, presetId: input.presetId }) },
  savePreset: { run: (service, input) => service.savePreset({ conversationId: input.conversationId, mode: input.mode, name: input.name }) },
  removePreset: { run: (service, input) => service.removePreset({ id: input.id }) },

  // Only these four things about a connection can be said from the page.
  saveConnection: { run: (service, input) => service.saveConnection({ id: input.id ?? null, label: input.label, provider: input.provider, route: input.route, notes: input.notes ?? "" }) },
  removeConnection: { run: (service, input) => service.removeConnection({ id: input.id }) },
  addConnectionModel: { run: (service, input) => service.addConnectionModel({ connectionId: input.connectionId, model: input.model }) },
  removeConnectionModel: { run: (service, input) => service.removeConnectionModel({ id: input.id }) },

  attachFiles: {
    async run(service, input, shell) {
      const paths = await shell.pickFiles({ title: input.target === "draft" ? "Attach files to your message" : "Add files to the library", single: false });
      if (paths.length === 0) return { cancelled: true, added: [], rejected: [], skipped: [] };
      return service.addFiles({ paths, target: input.target, conversationId: input.conversationId ?? null, projectId: input.projectId ?? null });
    },
  },
  // A picture the person copied, pasted into the message being written (H6).
  pastePicture: {
    async run(service, input, shell) {
      const path = await shell.pastedPicture();
      if (path === null) return { empty: true, added: [], rejected: [], skipped: [] };
      return service.addFiles({ paths: [path], target: "draft", conversationId: input.conversationId });
    },
  },
  // Speaking a prompt (H6). The page gives sound and nothing else: which
  // model hears it and in which language comes from the person's settings
  // here. A model is downloaded only on the person's press, and only one of
  // the app's own list (src/voice/catalog.mjs).
  voiceState: { quiet: true, run: async (service, input, shell) => ({ ...(await shell.voice.state()), platform: process.platform }) },
  voiceAccess: { quiet: true, run: (service, input, shell) => shell.micAccess() },
  voiceDownload: {
    async run(service, input, shell) {
      const started = await shell.voice.startDownload(input.model);
      if (started.ok) service.setSetting({ key: "voiceModel", value: input.model });
      return started;
    },
  },
  voiceCancel: { quiet: true, run: (service, input, shell) => shell.voice.cancelDownload() },
  voiceRemove: {
    async run(service, input, shell) {
      const removed = await shell.voice.remove(input.model);
      if (removed.ok && service.voiceSettings().voiceModel === input.model) service.setSetting({ key: "voiceModel", value: null });
      return removed;
    },
  },
  voiceWarm: {
    quiet: true,
    run: (service, input, shell) => {
      const { voiceModel, voiceLanguage } = service.voiceSettings();
      return voiceModel ? shell.voice.warm({ model: voiceModel, language: voiceLanguage }) : { ok: false, code: "no_model", message: "No speech model is chosen yet." };
    },
  },
  voiceTranscribe: {
    quiet: true,
    run: (service, input, shell) => {
      const { voiceModel, voiceLanguage } = service.voiceSettings();
      return voiceModel ? shell.voice.transcribe({ model: voiceModel, language: voiceLanguage, samples: input.samples }) : { ok: false, code: "no_model", message: "No speech model is chosen yet." };
    },
  },
  voiceOpenSettings: { quiet: true, run: (service, input, shell) => shell.openMicSettings() },
  // The person finds the file again. The same content is taken at once. A
  // different file is held back, and taken only on a second, explicit yes.
  relinkFile: {
    async run(service, input, shell) {
      const [path] = await shell.pickFiles({ title: "Find the file again", single: true });
      if (!path) return { cancelled: true };
      return askBeforeLinking(await service.relinkAsset({ id: input.id, path }), shell, input.id, path);
    },
  },
  // The yes. It covers the content the person was asked about and no other:
  // the service takes the file only if it still has the fingerprint that was
  // held with the question.
  confirmRelink: {
    run(service, input, shell) {
      const held = shell.take(input.token);
      if (!held) throw new InputError("That choice is no longer open. Find the file again.");
      return service.relinkAsset({ id: held.id, path: held.path, acceptDifferent: true, agreedSha256: held.sha256 });
    },
  },
  // A file that changed where it is: the same question, asked about what the
  // file is now, and answered through confirmRelink like any other.
  acceptFileChange: {
    async run(service, input, shell) {
      const path = service.assetPath(input.id);
      if (!path) throw new InputError("That file has no place on this computer.");
      return askBeforeLinking(await service.relinkAsset({ id: input.id, path }), shell, input.id, path);
    },
  },
  removeFile: { run: (service, input) => service.removeAsset({ id: input.id }) },
  fileText: { quiet: true, run: (service, input) => service.assetText({ id: input.id }) },
  revealFile: {
    quiet: true,
    run(service, input, shell) {
      const path = service.assetPath(input.id);
      if (!path || !existsSync(path)) return { ok: false, code: "missing", message: "The file is no longer where it was." };
      shell.reveal(path);
      return { shown: true };
    },
  },

  // ---- requests to an adapter ---------------------------------------------------
  // The message is saved and a request for it is made, together. The adapter
  // is given it afterwards; what happens then reaches the page as events.
  // Where the connection signs in, its sign-in is brought in date first, on
  // this action of the person's and at no other time.
  // In a group chat `to` names the seats the message is for, or is left out
  // for everyone in it who can take it now.
  // An AI at its plan's limit is not given the message: in a direct chat
  // another AI of the person's answers in its place, unless the chat waits;
  // in a group chat it sits the round out (H3). Who stands in is worked out
  // in the main process, never named by the page.
  // In a Team Lead chat the message is a goal for the lead, and starts a run
  // (H4), unless it names one AI with @, which asks that one directly.
  sendMessage: {
    run: (service, input, shell) => {
      const conversation = service.records.byId("conversations", input.conversationId);
      const skills = input.skills ?? null;
      if (conversation?.mode === "orchestra" && conversation.origin === "local" && (input.to ?? null) === null) return shell.runs.submit({ conversationId: input.conversationId, body: input.body, skills });
      return shell.host.submit({ conversationId: input.conversationId, body: input.body, to: input.to ?? null, skills });
    },
  },
  // ---- a brainstorm (H8, D358) -------------------------------------------------------
  // Of a discussion the page gives its message; of a decision the question,
  // as the summary asked it, and an answer. Who speaks next, and what each is
  // given, are the main process's.
  setDiscuss: { run: (service, input) => service.setDiscuss({ conversationId: input.conversationId, on: input.on }) },
  stopTalk: { run: (service, input, shell) => shell.talks.stop({ conversationId: input.conversationId }) },
  standNow: { run: (service, input, shell) => shell.talks.stand({ messageId: input.messageId }) },
  decide: { run: (service, input) => service.talks.decide({ messageId: input.messageId, question: input.question, choice: input.choice ?? null, typed: input.typed === true }) },

  // One AI, or a team: who builds it, by the names the app shows. Of the card
  // in the chat the page gives its message too.
  chooseBuilders: {
    run(service, input) {
      return service.records.tx(() => {
        const done = service.setBuilders({ conversationId: input.conversationId, who: input.who, lead: input.lead ?? null, members: Array.isArray(input.members) ? input.members.map(String) : null });
        if (input.messageId) service.talks.answerSize({ messageId: input.messageId, answer: done.builders.who });
        return done;
      });
    },
  },
  // Start the team, on the Brief page: the brief is kept in the project's
  // folder, and the run begins, in one press (D358). Refused before anything
  // is kept where a team is still working.
  startTeam: {
    async run(service, input, shell) {
      const copies = service.copies();
      if (!copies) throw new InputError("Projects cannot have a folder in this build.");
      const current = service.briefSource({ messageId: input.messageId ?? null, briefId: input.briefId ?? null });
      const free = service.startable(current.projectId);
      if (!free.ok) return free;
      if (input.messageId) {
        const kept = await copies.keepBrief({ messageId: input.messageId, text: typeof input.text === "string" ? input.text : null });
        if (!kept.ok) return kept;
      }
      let conversationId;
      try {
        ({ conversationId } = service.teamChat({ projectId: current.projectId, builders: service.buildersOf(current.conversationId) }));
      } catch (error) {
        if (!(error instanceof InputError)) throw error;
        return { ok: false, code: "no_team", message: `The brief is kept. The team could not be set up: ${error.message}` };
      }
      const body = service.leadGoal(current.projectId);
      // What the person was writing in that chat stays there.
      const started = await shell.runs.submit({ conversationId, body, keepDraft: true });
      if (started.ok) return { ...started, conversationId };
      if (!service.hasDraft(conversationId)) service.saveDraft({ conversationId, body });
      return { ...started, conversationId, message: `The brief is kept. ${started.message}` };
    },
  },
  // The lead said that a question is worth talking through.
  answerWorth: {
    async run(service, input, shell) {
      const found = service.worthOf(input.messageId);
      if (input.answer === "later") return service.answerWorth(found, "later"), { ok: true };
      if (input.answer === "build") {
        const said = shell.runs.say({ conversationId: found.conversation.id, body: "Just build it, the way you think is best.", from: "this card" });
        if (said.ok) service.answerWorth(found, "build");
        return said;
      }
      if (input.answer !== "brainstorm") throw new InputError("Take it to Brainstorm, not now, or just build it.");
      const conversationId = service.brainstormChat(found.conversation.project_id);
      const sent = await shell.host.submit({ conversationId, body: found.words, attach: [], from: found.conversation.title });
      if (!sent.ok) return sent;
      service.answerWorth(found, "brainstorm");
      service.openConversation({ id: conversationId });
      return { ...sent, conversationId };
    },
  },
  // What was decided in the brainstorm goes to the lead of the team that
  // works, in the person's name, on their press; or is kept for later.
  tellTeam: {
    run(service, input, shell) {
      const { run, rows } = service.toTell(input.conversationId);
      if (!run || rows.length === 0) return { ok: false, code: "nothing", message: "There is nothing to tell the team now." };
      if (input.later === true) return service.talks.later(rows), { ok: true };
      const said = shell.runs.say({ conversationId: run.conversation_id, body: service.tellWords(rows), from: "Brainstorm" });
      if (said.ok) service.talks.told(rows, run.id);
      return said;
    },
  },

  // The person writes to the lead while its team works (D353): the lead reads
  // it at once. While it writes its last report, the message waits for that
  // and is the next goal.
  tellLead: {
    run: (service, input, shell) => {
      const skills = input.skills ?? null;
      const said = shell.runs.say({ conversationId: input.conversationId, body: input.body, skills });
      if (said.ok || said.code !== "not_working") return said;
      return { ...service.queue.add({ conversationId: input.conversationId, body: input.body, to: null, skills }), waits: true };
    },
  },
  // ---- the lead's runs (H4) ------------------------------------------------------------
  // Of a run the page gives its id, and of an ask its id and a yes or a no.
  // What an ask is for is held in the main process, as it was shown.
  pauseRun: { run: (service, input, shell) => shell.runs.pause({ runId: input.runId }) },
  resumeRun: { run: (service, input, shell) => shell.runs.resume({ runId: input.runId }) },
  stopRun: { run: (service, input, shell) => shell.runs.stop({ runId: input.runId }) },
  goOnRun: { run: (service, input, shell) => shell.runs.goOn({ runId: input.runId }) },
  answerAsk: { run: (service, input, shell) => shell.runs.answerAsk({ askId: input.askId, allow: input.allow }) },
  // Long runs (H7, D279, D280): the person's choice of lead on the card, an
  // AI made the lead again, and ending a run that stopped when the app closed.
  answerLeadAsk: { run: (service, input, shell) => shell.runs.answerLead({ askId: input.askId, choice: input.choice }) },
  // The judges (D310): the person's answer on their card after the last
  // round, and who judges one run, changed on its plan card.
  answerJudgesAsk: { run: (service, input, shell) => shell.runs.answerJudges({ askId: input.askId, choice: input.choice }) },
  changeRunJudges: { run: (service, input, shell) => shell.runs.changeRunJudges({ runId: input.runId, change: input.change }) },
  setRunLead: { run: (service, input, shell) => shell.runs.setLead({ runId: input.runId, seatId: input.seatId }) },
  endClosedRun: { run: (service, input, shell) => shell.runs.endClosed({ runId: input.runId }) },
  // What the AIs of a chat may use (D265): a website tab turned on or off for
  // one chat, Stop on the line above it, and the answer to a question of a
  // chat's AI, a real press on its card.
  setChatSite: { run: (service, input) => service.setChatSite({ conversationId: input.conversationId, serviceId: input.serviceId, on: input.on }) },
  stopSiteUse: { quiet: true, run: (service, input, shell) => (isId(input.serviceId, "svc") ? shell.chatTools.stopSite({ serviceId: input.serviceId }) : { ok: false, code: "no_site", message: "That is not a website tab." }) },
  answerChatAsk: { run: (service, input, shell) => shell.chatAsks.answer({ askId: input.askId, allow: input.allow }) },
  setLead: { run: (service, input) => service.setLead({ conversationId: input.conversationId, participantId: input.participantId }) },
  changeLeadPolicy: { run: (service, input) => service.changeLeadPolicy({ change: input.change }) },
  openRunFolder: {
    quiet: true,
    run: (service, input, shell) => {
      const folder = service.runFolder({ runId: input.runId });
      if (!folder || !existsSync(folder)) return { ok: false, code: "no_folder", message: "This run has no folder: no step used files." };
      shell.reveal(folder);
      return { ok: true };
    },
  },
  // ---- real projects (H5) -----------------------------------------------------------
  // A project's folder is chosen in the system's folder dialog; the page never
  // names a path, a commit or a command line to run, only a project or a run.
  linkFolder: {
    async run(service, input, shell) {
      const copies = service.copies();
      if (!copies) throw new InputError("Projects cannot have a folder in this build.");
      const path = await shell.pickFolder({ title: "Choose the project's folder (a git repository)" });
      if (!path) return { cancelled: true };
      return copies.link({ projectId: input.projectId, path });
    },
  },
  setFolderLines: { run: (service, input) => service.copies().setLines({ projectId: input.projectId, ready: input.ready, readyDir: input.readyDir, check: input.check, checkDir: input.checkDir }) },
  // How the AIs work in a project (H7): the person's choices, one change at a time.
  setProjectRules: { run: (service, input) => service.copies().setRules({ projectId: input.projectId, freedom: input.freedom, internet: input.internet, bring: input.bring, protected: input.protected, app: input.app }) },
  unlinkFolder: { run: (service, input) => service.copies().unlink({ projectId: input.projectId }) },
  describeFolder: { quiet: true, run: (service, input) => service.copies()?.describe({ projectId: input.projectId }) ?? { linked: false } },
  copyDiff: { quiet: true, run: (service, input) => service.copies().diff({ runId: input.runId, path: typeof input.path === "string" ? input.path : null }) },
  // Bring in and Undo are the person's own presses: one commit on their branch, or its revert.
  bringIn: { run: (service, input) => service.copies().bringIn({ runId: input.runId, message: input.message }) },
  undoBringIn: { run: (service, input) => service.copies().undo({ runId: input.runId }) },
  // A push is the person's own press (D313): Look holds what would be sent,
  // in the main process; Push sends exactly that, by the token Look gave.
  pushLook: { quiet: true, run: (service, input) => service.copies().pushLook({ projectId: input.projectId }) },
  pushGo: { run: (service, input) => service.copies().pushGo({ token: input.token }) },
  updateCopy: { run: (service, input) => service.copies().update({ runId: input.runId }) },
  removeCopy: { run: (service, input) => service.copies().remove({ runId: input.runId }) },
  seeOutput: { quiet: true, run: (service, input) => service.copies().checkOutput({ checkId: input.checkId }) },
  // Conclavier upgrading itself (H7, D301). Of an upgrade the page gives a run
  // or an upgrade's id, and the commit's message; what is tried, brought in,
  // watched and reverted is the main process's and its starter's.
  tryUpgrade: { run: (service, input, shell) => shell.upgrade.tryIt({ runId: input.runId }) },
  approveUpgrade: { run: (service, input, shell) => shell.upgrade.approve({ runId: input.runId, message: typeof input.message === "string" ? input.message : "" }) },
  restartUpgrade: { run: (service, input, shell) => shell.upgrade.restart() },
  throwUpgrade: { run: (service, input, shell) => shell.upgrade.throwAway({ runId: input.runId }) },
  undoUpgrade: { run: (service, input, shell) => shell.upgrade.undo({ upgradeId: input.upgradeId }) },
  seenUpgrade: { run: (service, input, shell) => shell.upgrade.seen({ upgradeId: input.upgradeId }) },
  // Updates from GitHub's main (H8, D333): the page names nothing of them.
  updatesPage: { quiet: true, run: (service, input, shell) => shell.updates.page() },
  lookForUpdate: { quiet: true, run: (service, input, shell) => shell.updates.look() },
  // An installed copy's note on going back, shown in its folder.
  revealUpdateNote: {
    quiet: true,
    run: (service, input, shell) => {
      if (!shell.updates.kept) return { ok: false, message: "There is none." };
      shell.reveal(shell.updates.kept());
      return { ok: true };
    },
  },
  updateConclavier: { run: (service, input, shell) => shell.updates.update() },
  upgradesPage: { quiet: true, run: (service, input, shell) => shell.upgrade.page() },
  closeTrial: { run: (service, input, shell) => (shell.upgrade.trial ? shell.upgrade.restart({ fromTrial: true }) : { ok: false, code: "not_trial", message: "This is your own Conclavier." }) },
  // A brief for the lead (H7, D289, D290). Of a draft the page gives its
  // message and, where the person changed it, their text; of a kept brief its
  // id. Which file, which folder and which commit are the main process's.
  makeBrief: {
    run: (service, input, shell) => {
      const asked = service.briefAsk({ conversationId: input.conversationId, kind: input.kind });
      return shell.host.submit({ conversationId: input.conversationId, body: asked.body, brief: asked.brief, to: asked.to, attach: [] });
    },
  },
  keepBrief: {
    async run(service, input) {
      const copies = service.copies();
      if (!copies) throw new InputError("Projects cannot have a folder in this build.");
      // On the Brief page a brief that is kept is changed by its id (D358).
      if (input.briefId) return copies.rewriteBrief({ briefId: input.briefId, text: input.text, was: typeof input.was === "string" ? input.was : null });
      const kept = await copies.keepBrief({ messageId: input.messageId, text: typeof input.text === "string" ? input.text : null });
      if (!kept.ok || input.startLead !== true) return kept;
      return { ...kept, ...service.leadChatForBrief({ briefId: kept.briefId }) };
    },
  },
  leadFromBrief: { run: (service, input) => service.leadChatForBrief({ briefId: input.briefId }) },
  undoBrief: { run: (service, input) => service.copies().undoBrief({ briefId: input.briefId }) },
  revealBrief: {
    quiet: true,
    run(service, input, shell) {
      const kept = service.copies()?.briefOf(input.projectId);
      const path = kept ? join(kept.folder, ...kept.path.split("/")) : null;
      if (!path || !existsSync(path)) return { ok: false, code: "missing", message: "The brief is no longer in the project\u{2019}s folder." };
      shell.reveal(path);
      return { ok: true };
    },
  },
  // About Conclavier (H8): what it is, its licence, and where the person's data is.
  aboutPage: { quiet: true, run: (service, input, shell) => shell.about.info() },
  aboutLicence: {
    quiet: true,
    run(service, input, shell) {
      const text = shell.about.licence();
      return text === null ? { ok: false, code: "missing", message: "The licence file is not with this copy of Conclavier." } : { text };
    },
  },
  aboutNotices: {
    quiet: true,
    run(service, input, shell) {
      const text = shell.about.notices();
      return text === null ? { ok: false, code: "missing", message: "The list of open-source licences is not with this copy of Conclavier." } : { text };
    },
  },
  // The studio's or the maker's own site, in the person's browser: the page
  // names which, never an address.
  openAboutSite: {
    quiet: true,
    async run(service, input, shell) {
      const site = shell.about.site(input.which);
      if (!site) return { ok: false, code: "no_site", message: "That site is not named in this copy of Conclavier." };
      await shell.openSite(site.address);
      return { ok: true };
    },
  },
  // The install page of the program an AI needs, at its maker's, in the
  // person's browser: the page names the AI, never an address.
  openInstallPage: {
    quiet: true,
    async run(service, input, shell) {
      const known = Object.hasOwn(AI_PROGRAMS, String(input.adapterId)) ? AI_PROGRAMS[input.adapterId] : null;
      if (!known) return { ok: false, code: "no_site", message: "No install page is known for that AI." };
      await shell.openSite(known.page);
      return { ok: true };
    },
  },
  revealData: {
    quiet: true,
    run(service, input, shell) {
      if (!existsSync(shell.about.workspaceFile)) return { ok: false, code: "missing", message: "The workspace file is not where it was." };
      shell.reveal(shell.about.workspaceFile);
      return { ok: true };
    },
  },
  revealProjectFolder: {
    quiet: true,
    run(service, input, shell) {
      const folder = service.copies()?.folderOf(input.projectId);
      if (!folder || !existsSync(folder.path)) return { ok: false, code: "missing", message: "The folder is no longer where it was." };
      shell.reveal(folder.path);
      return { ok: true };
    },
  },
  // The last request of a conversation, made again because the person asked.
  sendAgain: { run: async (service, input, shell) => (await shell.host.ready({ requestId: input.requestId })) ?? shell.host.again({ requestId: input.requestId }) },
  // The last request, which ended at its AI's limit, made again of another AI
  // of the person's: one press, once.
  askStandIn: {
    run: async (service, input, shell) => {
      const previous = service.requests.byId(input.requestId);
      if (!previous) throw new InputError("That request does not exist.");
      const [target] = service.requests.targetsOf(previous.conversation_id, shell.host.limits, null, { standIn: true });
      if (!target) return { ok: false, code: "no_stand_in", message: "No other AI of yours can answer now. Nothing was sent." };
      return (await shell.host.readyTarget(target)) ?? shell.host.again({ requestId: input.requestId, standIn: true });
    },
  },
  // What is left of an AI's plan, asked of it now: the person opened its card.
  readLimits: { run: (service, input, shell) => shell.host.readLimits({ connectionId: input.connectionId }) },
  // A direct chat waits for its AI at its limit, or lets another answer.
  setChatWait: { run: (service, input) => service.setChatWait({ conversationId: input.conversationId, wait: input.wait }) },

  // ---- the person's skills (H6) ----------------------------------------------------------
  // Skills are brought in from where they already live by the keys the scan
  // gave; each is read again in the main process, and the originals are only
  // read. The page never names a path. A suggestion of the lead becomes a
  // skill only on the person's Keep.
  skillsPage: { quiet: true, run: (service) => service.skills.page() },
  skillDetail: { quiet: true, run: (service, input) => service.skills.detail({ id: input.id }) },
  scanSkills: { quiet: true, run: (service) => ({ places: service.skills.scan() }) },
  skillSource: { quiet: true, run: (service, input) => service.skills.sourceText({ id: input.id }) },
  importSkills: { run: (service, input) => service.skills.bringIn({ keys: input.keys }) },
  createSkill: { run: (service, input) => service.skills.create({ name: input.name, description: input.description, body: input.body }) },
  saveSkill: { run: (service, input) => service.skills.save({ id: input.id, description: input.description, body: input.body }) },
  setSkillOn: { run: (service, input) => service.skills.setOn({ id: input.id, on: input.on }) },
  setSkillProjects: { run: (service, input) => service.skills.setProjects({ id: input.id, projectIds: input.projectIds ?? null }) },
  restoreSkill: { run: (service, input) => service.skills.restore({ id: input.id, version: input.version }) },
  updateSkillFromSource: { run: (service, input) => service.skills.updateFromSource({ id: input.id }) },
  removeSkill: { run: (service, input) => service.skills.remove({ id: input.id }) },
  keepSuggestion: { run: (service, input) => service.skills.keep({ id: input.id }) },
  dismissSuggestion: { run: (service, input) => service.skills.dismiss({ id: input.id }) },
  // A suggestion the lead kept by itself, or the person kept, undone while
  // the skill is as it left it (D326).
  undoSuggestion: { run: (service, input) => service.skills.undoKept({ id: input.id }) },

  // ---- Your tools (D326) ----------------------------------------------------------------
  // Of a suggestion the page gives its id; of a run's program its run and
  // name. Which folder, which commit and how the program starts are the main
  // process's. Add it is the person's press; nothing else adds a program.
  makeTool: { run: (service, input) => service.makeTool({ suggestionId: input.id }) },
  startToolChat: { run: (service) => service.startToolChat() },
  dismissToolSuggestion: { run: (service, input) => service.dismissToolSuggestion({ suggestionId: input.id }) },
  toolCard: {
    quiet: true,
    run: async (service, input) => {
      const tools = service.yourTools();
      return tools ? ((await tools.card({ runId: input.runId })) ?? { state: "none", programs: [] }) : { state: "none", programs: [] };
    },
  },
  toolCode: {
    quiet: true,
    run: (service, input) => {
      const tools = service.yourTools();
      if (!tools) throw new InputError("Your tools cannot be made in this build.");
      return { ok: true, ...tools.code({ runId: input.runId ?? null, programId: input.programId ?? null, name: input.name }) };
    },
  },
  addTool: {
    run: async (service, input, shell) => {
      if (shell.upgrade?.trial) return { ok: false, code: "trial", message: "A try of an upgrade adds no program." };
      const tools = service.yourTools();
      if (!tools || !shell?.programHost) throw new InputError("Programs are not in this window.");
      return tools.add({ runId: input.runId, name: input.name }, shell.programHost);
    },
  },

  // ---- the lead running the app (H6, D229 to D235) ------------------------------------
  // The page names a change by its id and says yes or no; what the change is,
  // and what undoing it takes, is the main process's record. A kind's pin is
  // the person's, in Settings; a critical kind cannot be pinned.
  answerChange: { run: (service, input) => service.manage.answer({ changeId: input.changeId, yes: input.yes }) },
  undoChange: { run: (service, input) => service.manage.undo({ changeId: input.changeId }) },
  undoChanges: { run: (service, input) => service.manage.undoAll({ messageId: input.messageId }) },
  setLeadTrust: { run: (service, input) => service.manage.setPin({ kind: input.kind, pin: input.pin }) },

  // ---- services (H6) ------------------------------------------------------------------
  // The page names a service by its id. A key comes from this computer by
  // the one name its description gives, read in the main process on this
  // press, or is pasted once and never sent back. A description comes from
  // Conclavier's list or a file the person chooses. A website's view is shown
  // where the page says, and only the main process knows its address.
  servicesPage: {
    quiet: true,
    run: (service) => ({ ...needServices(service).page(), programs: (service.programs?.()?.page() ?? []).map((program) => ({ ...program, made: service.yourTools?.()?.madeOf(program.id) ?? null })) }),
  },
  addServiceFromList: { run: (service, input) => needServices(service).addFromList({ listId: input.listId }) },
  addServiceFile: {
    async run(service, input, shell) {
      const [path] = await shell.pickFiles({ title: "Choose a description file", single: true });
      if (!path) return { ok: false, code: "cancelled", message: "No file was chosen." };
      const info = await stat(path).catch(() => null);
      if (!info?.isFile() || info.size > 20_000) return { ok: false, code: "unreadable", message: "That is not a description file (JSON, up to 20 KB)." };
      let description;
      try {
        description = JSON.parse(await readFile(path, "utf8"));
      } catch {
        return { ok: false, code: "unreadable", message: "That file is not JSON." };
      }
      return needServices(service).addDescribed({ description });
    },
  },
  addWebsite: { run: (service, input) => needServices(service).addWebsite({ name: input.name || null, address: input.address, projectId: input.projectId ?? null }) },
  setServiceTab: { run: (service, input) => needServices(service).setTab({ serviceId: input.serviceId, projectId: input.projectId, on: input.on === true }) },
  removeService: {
    run(service, input, shell) {
      shell.sites?.forget(input.id);
      return needServices(service).remove({ id: input.id });
    },
  },
  useComputerKey: { run: (service, input) => needServices(service).useComputerKey({ id: input.id }) },
  pasteServiceKey: { run: (service, input) => needServices(service).pasteKey({ id: input.id, key: input.key }) },
  removeServiceKey: { run: (service, input) => needServices(service).removeKey({ id: input.id }) },
  checkService: { run: (service, input) => needServices(service).check({ id: input.id }) },
  // Programs that offer tools (D266). Looking at one starts it once, reads its
  // tools and ends it; the card shows them, and only the person's Add it keeps
  // it. A folder is chosen in the system's dialog: the page names no path.
  previewProgram: {
    quiet: true,
    async run(service, input, shell) {
      const book = needPrograms(service, shell);
      let folder = null;
      if (input.chooseFolder === true) {
        const path = await shell.pickFolder({ title: "Choose the folder the program runs in" });
        if (!path) return { ok: false, code: "cancelled", message: "No folder was chosen." };
        folder = { cwd: path };
      }
      const looked = await book.preview({ name: input.name, line: input.line ?? "", url: input.url ?? "", folder, keyVar: input.keyVar ?? "", keyHeader: input.keyHeader ?? "" }, shell.programHost);
      if (!looked.ok) return looked;
      return { ok: true, card: book.cardOf(looked), token: shell.hold({ program: looked }) };
    },
  },
  addProgram: {
    run(service, input, shell) {
      const book = needPrograms(service, shell);
      const held = shell.take(input.token);
      if (!held?.program) return { ok: false, code: "expired", message: "That look at the program is too old: look at it again." };
      return book.add(held.program);
    },
  },
  // The person's own setup of each AI (D305): what each brings, and their
  // yes or no to each plugin and server, on their press.
  ownSetupPage: {
    quiet: true,
    run(service) {
      const book = service.ownSetup();
      book.refresh();
      const page = book.page();
      // A server that is also a program of Services is shown as one (D305).
      let names = new Set();
      try {
        names = new Set((service.programs?.()?.page() ?? []).map((program) => String(program.name).toLowerCase()));
      } catch {}
      return { ...page, items: page.items.map((item) => (item.kind === "server" ? { ...item, inServices: names.has(item.name.toLowerCase()) } : item)), programs: Boolean(service.programs?.()) };
    },
  },
  decideOwnSetup: { run: (service, input) => service.ownSetup().decide({ id: input.id, state: input.state }) },
  // A server of the person's own setup, for ChatGPT and Gemini (D305): it
  // reaches them as a program of Services, so it is looked at as one, with
  // every tool shown, and kept only on the person's Add it (addProgram).
  previewOwnServer: {
    quiet: true,
    async run(service, input, shell) {
      const book = needPrograms(service, shell);
      const row = service.ownSetup().rowById(input.id);
      if (!row || row.kind !== "server") throw new InputError("That server is not on record.");
      if (row.state !== "on") throw new InputError("Say yes to the server first.");
      const given = shell.ownServerGiven?.(row.name) ?? null;
      if (!given) return { ok: false, code: "not_here", message: `${row.label} is not a program on this computer that Conclavier can start for ChatGPT and Gemini: it may belong to your other app, or be at an address. You can add it yourself in Services.` };
      const looked = await book.preview(given, shell.programHost);
      if (!looked.ok) return looked;
      return { ok: true, card: book.cardOf(looked), token: shell.hold({ program: looked }) };
    },
  },
  // Memories brought in from the person's other apps (D305): what there is,
  // their Bring in or Update, and their decision where two disagree.
  ownMemories: { quiet: true, run: (service) => service.memoryImports().state() },
  bringInMemories: { run: (service) => service.memoryImports().bringIn() },
  // The exports the person downloaded: chosen in the system's dialog, read on that press.
  updateOwnSetup: { run: (service) => service.updateOwnSetup() },
  codexChats: { quiet: true, run: (service) => service.exportImport().codexPreview() },
  bringInCodexChats: { run: (service) => service.bringInCodexChats() },
  exportState: { quiet: true, run: (service) => service.exportImport().state() },
  bringInExport: {
    run: async (service, input, shell) => {
      const paths = await shell.pickFiles({ title: "Choose the files of your export (ZIP or JSON)", single: false });
      return service.exportImport().bringIn(paths);
    },
  },
  decideMemory: { run: (service, input) => service.memoryImports().decide({ id: input.id, choice: input.choice, text: typeof input.text === "string" ? input.text : null }) },
  setProgramTool: { run: (service, input, shell) => needPrograms(service, shell).setRule({ programId: input.id, tool: input.tool, rule: input.rule }) },
  checkProgram: { run: (service, input, shell) => needPrograms(service, shell).check({ id: input.id }, shell.programHost) },
  removeProgram: { run: (service, input, shell) => needPrograms(service, shell).remove({ id: input.id }) },
  useProgramKey: { run: (service, input, shell) => needPrograms(service, shell).useKey({ id: input.id }) },
  // A copy of a made or downloaded file, where the person chooses.
  saveMadeFile: {
    quiet: true,
    async run(service, input, shell) {
      const asset = isId(input.assetId, "ast") ? service.records.byId("assets", input.assetId) : null;
      if (!asset || !service.ownsMadeFile(asset)) return { ok: false, code: "no_file", message: "There is no such file." };
      const to = await shell.pickSave({ title: "Save a copy", name: asset.display_name });
      if (!to) return { ok: false, code: "cancelled", message: "Not saved." };
      await copyFile(asset.path, to);
      return { ok: true };
    },
  },
  showSite: { quiet: true, run: (service, input, shell) => (shell.sites ? shell.sites.show({ serviceId: input.serviceId, projectId: input.projectId ?? null, bounds: input.bounds }) : { ok: false, code: "no_sites", message: "Websites are not in this window." }) },
  hideSite: { quiet: true, run: (service, input, shell) => shell.sites?.hide() ?? { ok: true } },
  // A run's running app in the chat's App tab (D285): shown, hidden, stopped by the person, its window brought up.
  showApp: { quiet: true, run: (service, input, shell) => (shell.appRunner && isId(input.runId, "run") ? shell.appRunner.show(input.runId, input.bounds) : { ok: false }) },
  hideApp: { quiet: true, run: (service, input, shell) => shell.appRunner?.hide() ?? { ok: true } },
  stopApp: { run: (service, input, shell) => (isId(input.runId, "run") ? shell.runs.stopApp({ runId: input.runId }) : { ok: false, code: "no_run", message: "That is not a run." }) },
  showAppWindow: { quiet: true, run: (service, input, shell) => (shell.appRunner && isId(input.runId, "run") ? shell.appRunner.front(input.runId) : { ok: false }) },
  siteGo: { quiet: true, run: (service, input, shell) => shell.sites?.go({ serviceId: input.serviceId, to: input.to }) ?? { ok: false } },
  openSiteOutside: {
    quiet: true,
    async run(service, input, shell) {
      const row = needServices(service).website(input.serviceId);
      if (!row) return { ok: false, code: "no_site", message: "That website is no longer in Services." };
      await shell.openSite(row.address);
      return { ok: true };
    },
  },

  // ---- several accounts of one AI (H6, D209 to D215) ----------------------------------
  // The page gives a name; the folder is the app's to work out, and the
  // person signs in there in a terminal. Checking asks Claude Code how that
  // folder is signed in, as for any connection.
  addAccount: { run: (service, input) => service.addAccount({ adapterId: input.adapterId, name: input.name }) },
  renameAccount: { run: (service, input) => service.renameAccount({ connectionId: input.connectionId, name: input.name }) },
  removeAccount: { run: (service, input) => service.removeAccount({ connectionId: input.connectionId }) },
  setProjectAccount: { run: (service, input) => service.setProjectAccount({ projectId: input.projectId, adapterId: input.adapterId, connectionId: input.connectionId, standIns: input.standIns }) },

  // ---- your Claude Code chats (H6, D216 to D223) ---------------------------------------
  // Bringing them in is the person's press; the folders are the app's to find.
  // Claude Code's folder is only read.
  claudeCodePreview: { quiet: true, run: (service) => service.claudeCodePreview() },
  importClaudeCode: { run: (service) => service.importClaudeCode() },
  claudeCodeNotNow: { run: (service) => service.claudeCodeNotNow() },
  importedPart: { quiet: true, run: (service, input) => service.importedPart({ id: input.id }) },
  importedHelper: { quiet: true, run: (service, input) => service.importedHelper({ id: input.id }) },
  revealImported: {
    quiet: true,
    run(service, input, shell) {
      const path = service.importedOriginal({ conversationId: input.conversationId });
      if (!existsSync(path)) return { ok: false, code: "missing", message: "The file is no longer where it was." };
      shell.reveal(path);
      return { ok: true };
    },
  },

  // ---- what a project remembers (H3) ---------------------------------------------------
  addNote: { run: (service, input) => service.addNote({ conversationId: input.conversationId, kind: input.kind, body: input.body, everyProject: input.everyProject }) },
  changeNote: { run: (service, input) => service.changeNote({ id: input.id, body: input.body }) },
  pinNote: { run: (service, input) => service.pinNote({ id: input.id, pinned: input.pinned }) },
  forgetNote: { run: (service, input) => service.forgetNote({ id: input.id, undo: input.undo === true }) },
  restoreNote: { run: (service, input) => service.restoreNote({ id: input.id }) },
  markNotesSeen: { run: (service, input) => service.markNotesSeen({ conversationId: input.conversationId }) },
  searchMemory: { quiet: true, run: (service, input) => service.searchMemory({ conversationId: input.conversationId, search: input.search }) },
  // Answers when the request has ended, which a stop brings about in bounded time.
  stopRequest: { run: (service, input, shell) => shell.host.cancel({ requestId: input.requestId }) },
  // Stops every request of a conversation: a group chat's round.
  stopAll: { run: (service, input, shell) => shell.host.cancelAll({ conversationId: input.conversationId }) },
  // What a request was given: the drawer "What it was given".
  givenTo: { quiet: true, run: (service, input) => service.givenTo({ requestId: input.requestId }) },
  // What is known of a request now, for a page that missed an event.
  requestState: { quiet: true, run: (service, input, shell) => shell.host.state({ requestId: input.requestId }) },
  // Asks the adapter of this build that serves a connection to check it.
  checkConnection: { run: (service, input, shell) => shell.host.checkConnection({ id: input.id }) },
  // First-run help (H8): every AI of this build checked, one after another,
  // as Accounts & services checks one. A check never signs in.
  checkAllAIs: {
    run: async (service, input, shell) => {
      const checked = [];
      for (const ai of service.view().ready ?? []) {
        const { id } = service.connectionFor({ adapterId: ai.adapterId });
        const result = await shell.host.checkConnection({ id });
        checked.push({ adapterId: ai.adapterId, ok: result.ok === true });
      }
      return { checked };
    },
  },
  // How an AI is paid for (H8, D345): the person's plan, or an API key of
  // theirs. The page names the AI and nothing else; a pasted key goes one
  // way, into the vault. Each change is followed by the AI's own check.
  payWith: { run: (service, input, shell) => paid(service, shell, service.payWith({ adapterId: input.adapterId, by: input.by })) },
  useAiKey: { run: (service, input, shell) => paid(service, shell, service.useAiKey({ adapterId: input.adapterId })) },
  pasteAiKey: { run: (service, input, shell) => paid(service, shell, service.useAiKey({ adapterId: input.adapterId, key: String(input.key ?? "") })) },
  forgetAiKey: {
    async run(service, input, shell) {
      const done = service.forgetAiKey({ adapterId: input.adapterId });
      if (done.changed && done.onKey) await shell.host.checkConnection({ id: done.connectionId });
      return { ok: true, changed: done.changed };
    },
  },
  setAiCaps: {
    run(service, input, shell) {
      const done = service.setAiCaps({ adapterId: input.adapterId, day: input.day, month: input.month });
      shell.runs?.limitsChanged(done.connectionId);
      return { ok: true, caps: done.caps };
    },
  },
  // Sets a direct chat up to talk with an AI of this build, named by its
  // adapter's id: its connection is found or described, checked by the
  // adapter, and put behind the chat's assistant. A check that fails is
  // said, and the chat is left as it was.
  chatWith: {
    run: async (service, input, shell) => {
      const { id } = service.connectionFor({ adapterId: input.adapterId, conversationId: input.conversationId });
      const checked = await shell.host.checkConnection({ id });
      if (!checked.ok) return checked;
      return service.chatWith({ conversationId: input.conversationId, connectionId: id });
    },
  },

  // Seats an AI of this build in a group chat, named by its adapter's id:
  // its connection is found or described and checked first. A check that
  // fails is said, and the chat is left as it was.
  joinTeam: {
    run: async (service, input, shell) => {
      const { id } = service.connectionFor({ adapterId: input.adapterId, conversationId: input.conversationId });
      const checked = await shell.host.checkConnection({ id });
      if (!checked.ok) return checked;
      return service.joinTeam({ conversationId: input.conversationId, connectionId: id });
    },
  },
  leaveTeam: { run: (service, input) => service.leaveTeam({ conversationId: input.conversationId, participantId: input.participantId }) },

  // ---- coding sessions (Codex) ----------------------------------------------------------
  // Each is refused when this build runs no Codex, which is always for the app itself.
  startCodingSession: { run: (service, input, shell) => coding(shell).startSession({ connectionId: input.connectionId }) },
  resumeCodingSession: { run: (service, input, shell) => coding(shell).resumeSession({ sessionId: input.sessionId }) },
  closeCodingSession: { run: (service, input, shell) => coding(shell).closeSession({ sessionId: input.sessionId }) },
  sendCodingTurn: { run: (service, input, shell) => coding(shell).sendTurn({ sessionId: input.sessionId, text: input.text }) },
  interruptCodingTurn: { run: (service, input, shell) => coding(shell).interrupt({ sessionId: input.sessionId }) },
  // The person's yes or no to one question, named by its id. Nothing else of it comes from the page.
  answerCodingQuestion: { run: (service, input, shell) => coding(shell).decide({ approvalId: input.approvalId, decision: input.decision }) },
  codingState: { quiet: true, run: (service, input, shell) => coding(shell).state({ sessionId: input.sessionId ?? null }) },

  // ---- signing in --------------------------------------------------------------------
  // Opens the system browser at the sign-in page of the connection's own
  // adapter, and answers when the sign-in is over, however it ended. The
  // person signs in and consents there, not here: nothing the page sends can
  // stand in for that.
  signIn: { run: (service, input) => service.auth.begin({ id: input.id }) },
  // Stops waiting for a sign-in that has not come back yet.
  cancelSignIn: { run: (service, input) => service.auth.cancel({ id: input.id }) },
  // Clears the connection's credentials from this app, and asks the provider to end the session.
  signOut: { run: (service, input) => service.auth.signOut({ id: input.id }) },

  setSetting: { run: (service, input) => service.setSetting({ key: input.key, value: input.value }) },
  taskContext: { quiet: true, run: (service, input) => service.taskContext({ taskId: input.taskId }) },
  loadSample: { run: (service) => service.loadSample() },
  removeSample: { run: (service) => service.removeSample() },
};

export const ACTION_NAMES = Object.keys(ACTIONS);

// The coding-session host, or a refusal: this build may run no Codex.
function coding(shell) {
  if (!shell?.coding) throw new InputError("This version of the app runs no coding session.");
  return shell.coding;
}

// Choices that wait for a second yes. Each is named by a random word that the
// page is given, is good once, and lapses after five minutes.
export function createHolds(now = () => Date.now()) {
  const held = new Map();
  return {
    hold(value) {
      for (const [token, entry] of held) if (now() - entry.at > HELD_FOR_MS) held.delete(token);
      const token = randomBytes(12).toString("base64url");
      held.set(token, { value, at: now() });
      return token;
    },
    take(token) {
      const entry = typeof token === "string" ? held.get(token) : undefined;
      if (!entry) return null;
      held.delete(token);
      return now() - entry.at > HELD_FOR_MS ? null : entry.value;
    },
  };
}

// The ids of the files a picture of the workspace shows.
export function shownAssetIds(view) {
  const current = view.current;
  if (!current) return [];
  const ids = new Set(current.library.map((asset) => asset.id));
  for (const message of current.messages) for (const asset of message.assets) ids.add(asset.id);
  for (const asset of current.draft.assets) ids.add(asset.id);
  return [...ids];
}

// What an action returns to the page. `service` results that say ok: false
// are refusals with a reason; anything thrown that is not about the input is
// a failure, and because every action is one transaction, nothing was changed.
export async function perform(name, service, args, shell) {
  const action = Object.hasOwn(ACTIONS, name) ? ACTIONS[name] : null;
  if (!action) return { ok: false, code: "unknown_action", message: "That is not something this window can do." };
  const input = args !== null && typeof args === "object" && !Array.isArray(args) ? args : {};
  const picture = () => (action.quiet ? {} : { view: service.view() });
  try {
    const result = (await action.run(service, input, shell)) ?? {};
    if (action.look) await service.checkAssets({ ids: shownAssetIds(service.view()) });
    if (result.ok === false) return { ok: false, code: String(result.code ?? "refused"), message: String(result.message ?? "That was refused."), result, ...picture() };
    return { ok: true, result, ...picture() };
  } catch (error) {
    if (error instanceof InputError) return { ok: false, code: "invalid_input", message: error.message, ...picture() };
    console.error(`[conclavier] ${name} failed: ${error?.stack ?? error}`);
    return { ok: false, code: "failed", message: `That could not be done, and nothing was changed. (${String(error?.message ?? error).slice(0, 200)})` };
  }
}
