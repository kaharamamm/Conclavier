// Speaking a prompt (H6): the mic beside Send. A press (or Ctrl+Shift+Space)
// starts listening and another stops it. The sound is cut where the person
// pauses and each piece goes to the app, which turns it into words on this
// computer; the words are put in the box at the cursor. Nothing is ever sent
// by itself: the person reads the words and sends them, as with typing.

import { $, $$, h, replace } from "./dom.js";
import { chatShown } from "./frame.js";
import { createSegmenter, insertSpoken, listenClock, megabytes, RATE, toInt16 } from "./speech.js";

const LONGEST_MS = 5 * 60_000;
const BARS = 14;

let app = null;
let session = null; // what is listening now
let pending = 0; // pieces sent to the app and not answered yet
let generation = 0; // a cancelled listening's late words are dropped
let chosenInDialog = null;
let watchingDownload = null;

const settings = () => app.state.view.settings;
const conversationId = () => app.state.view.current?.conversation?.id ?? null;
const quietAct = (name, input = {}) => app.act(name, input, { silent: true });

// ---- notices -----------------------------------------------------------------------------
function notice(title, words, { open = false } = {}) {
  $("#voiceNoticeTitle").textContent = title;
  $("#voiceNoticeWords").textContent = words;
  $("#voiceNoticeOpen").hidden = !open;
  $("#voiceNotice").hidden = false;
}
const hideNotice = () => {
  $("#voiceNotice").hidden = true;
};

function blockedNotice(platform) {
  if (platform === "win32") notice("Windows does not let apps use the microphone", "Open Settings \u{203a} Privacy & security \u{203a} Microphone, and turn on \u{201c}Let desktop apps access your microphone\u{201d}.", { open: true });
  else if (platform === "darwin") notice("The Mac asked, and the answer was no", "Open System Settings \u{203a} Privacy & Security \u{203a} Microphone, and turn on Conclavier.", { open: true });
  else notice("The microphone could not be used", "Check that the system's sound settings let apps record, and that no other app holds the microphone.");
}

// ---- the status line in the box --------------------------------------------------------------
function showListening() {
  const bars = Array.from({ length: BARS }, () => h("i"));
  replace(
    $("#voiceStatus"),
    h("span", { class: "voice-dot", "aria-hidden": "true" }),
    h("span", { text: "Listening" }),
    h("span", { class: "voice-level", "aria-hidden": "true" }, bars),
    h("b", { class: "voice-time", text: "0:00" }),
    h("button", { type: "button", class: "text-btn", id: "voiceCancelListen", text: "Cancel", onclick: () => stop({ cancel: true }) }),
  );
  $("#voiceStatus").hidden = false;
  $("#composer").classList.add("listening");
  $("#micBtn").classList.add("on");
  $("#micBtn").setAttribute("aria-label", "Stop listening (Ctrl+Shift+Space)");
  $("#micBtn").title = "Stop listening (Ctrl+Shift+Space)";
  return bars;
}

function showFinishing() {
  replace($("#voiceStatus"), h("span", { class: "voice-ring", "aria-hidden": "true" }), h("span", { text: "Writing the last words\u{2026}" }));
  $("#voiceStatus").hidden = false;
}

function showIdle() {
  $("#voiceStatus").hidden = true;
  replace($("#voiceStatus"));
  $("#composer").classList.remove("listening");
  $("#micBtn").classList.remove("on");
  $("#micBtn").setAttribute("aria-label", "Speak your message (Ctrl+Shift+Space)");
  $("#micBtn").title = "Speak your message (Ctrl+Shift+Space)";
}

function settle() {
  if (session) return;
  if (pending > 0) showFinishing();
  else showIdle();
}

// ---- words into the box ------------------------------------------------------------------------
function putWords(words, forConversation, forGeneration) {
  if (forGeneration !== generation || forConversation !== conversationId()) return;
  const input = $("#messageInput");
  if (input.disabled) return;
  const at = session?.caret ?? { start: input.selectionStart ?? input.value.length, end: input.selectionEnd ?? input.value.length };
  const put = insertSpoken(input.value, Math.min(at.start, input.value.length), Math.min(at.end, input.value.length), words);
  if (put.text === input.value) return;
  input.value = put.text;
  input.setSelectionRange(put.cursor, put.cursor);
  if (session) session.caret = { start: put.cursor, end: put.cursor };
  // The draft is kept as if typed.
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

async function hear(samples, forConversation, forGeneration) {
  pending += 1;
  try {
    const reply = await quietAct("voiceTranscribe", { samples: toInt16(samples) });
    if (reply.ok && reply.result?.ok !== false) putWords(reply.result?.text ?? "", forConversation, forGeneration);
    else if (forGeneration === generation) app.toast(reply.result?.message ?? reply.message ?? "What you said could not be turned into text.", true);
  } finally {
    pending -= 1;
    settle();
  }
}

// ---- listening ------------------------------------------------------------------------------------
// Getting ready takes a moment (the model, the microphone): a second press
// meanwhile starts nothing more (D362).
let starting = false;
async function start() {
  if (starting) return;
  starting = true;
  try {
    await listen();
  } finally {
    starting = false;
  }
}

// It listens only for a box the person can see, with its Stop beside it.
const boxShown = () => $("#messageInput").checkVisibility();

async function listen() {
  hideNotice();
  const input = $("#messageInput");
  if (!conversationId() || input.disabled || !boxShown()) return;
  const state = (await quietAct("voiceState")).result;
  if (!state) return;
  const chosen = state.models.find((model) => model.id === settings().voiceModel);
  if (!chosen?.present || state.download) {
    openVoiceDialog(state);
    return;
  }
  const access = (await quietAct("voiceAccess")).result;
  if (access?.access === "denied") {
    blockedNotice(access.platform);
    return;
  }
  let stream;
  try {
    const mic = settings().voiceMic;
    stream = await navigator.mediaDevices.getUserMedia({ audio: { ...(mic ? { deviceId: { exact: mic } } : {}), channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true }, video: false });
  } catch (error) {
    if (error?.name === "NotFoundError" || error?.name === "OverconstrainedError") notice("No microphone was found", "Plug one in, or choose another in Settings, Voice.");
    else blockedNotice(state.platform);
    return;
  }
  const context = new AudioContext({ sampleRate: RATE });
  try {
    await context.audioWorklet.addModule("voice-worklet.js");
  } catch {
    stream.getTracks().forEach((track) => track.stop());
    context.close();
    notice("The microphone could not be used", "The app could not start listening. Try again.");
    return;
  }
  const source = context.createMediaStreamSource(stream);
  const frames = new AudioWorkletNode(context, "hermesona-frames", { numberOfInputs: 1, numberOfOutputs: 1, channelCount: 1 });
  const silent = context.createGain();
  silent.gain.value = 0;
  source.connect(frames).connect(silent).connect(context.destination);

  const forConversation = conversationId();
  const forGeneration = ++generation;
  const segmenter = createSegmenter({ onPiece: (samples) => hear(samples, forConversation, forGeneration) });
  const bars = showListening();
  const began = Date.now();
  session = {
    stream,
    context,
    segmenter,
    caret: { start: input.selectionStart ?? input.value.length, end: input.selectionEnd ?? input.value.length },
    timer: setInterval(() => {
      const time = $("#voiceStatus .voice-time");
      if (time) time.textContent = listenClock(Date.now() - began);
      if (Date.now() - began >= LONGEST_MS) stop();
      if (conversationId() !== forConversation) stop({ cancel: true });
      // Out of sight, it does not go on listening; what was said is in the box.
      else if (!boxShown()) stop();
    }, 250),
  };
  const levels = new Array(BARS).fill(0);
  frames.port.onmessage = (event) => {
    if (!session || session.context !== context) return;
    const level = segmenter.push(event.data);
    levels.shift();
    levels.push(level);
    bars.forEach((bar, index) => {
      bar.style.height = `${3 + Math.round(levels[index] * 13)}px`;
    });
  };
  quietAct("voiceWarm");
  // Typing while listening moves where the next words go.
  input.focus();
}

function stop({ cancel = false } = {}) {
  const was = session;
  if (!was) return;
  session = null;
  clearInterval(was.timer);
  if (cancel) generation += 1;
  else was.segmenter.flush();
  was.stream.getTracks().forEach((track) => track.stop());
  was.context.close();
  settle();
}

export function toggleListening() {
  if (session) stop();
  else start();
}

// The caret the next words go to follows the person's own typing and clicks.
function followCaret() {
  if (!session) return;
  const input = $("#messageInput");
  session.caret = { start: input.selectionStart ?? input.value.length, end: input.selectionEnd ?? input.value.length };
}

// ---- the first press: choosing and downloading a model --------------------------------------------------
function renderModels(state) {
  const recommended = state.models.find((model) => model.recommended) ?? state.models[0];
  if (!state.models.some((model) => model.id === chosenInDialog)) chosenInDialog = settings().voiceModel ?? recommended.id;
  replace(
    $("#voiceModels"),
    state.models.map((model) =>
      h(
        "button",
        { type: "button", role: "radio", class: `voice-model${model.id === chosenInDialog ? " on" : ""}`, "aria-checked": String(model.id === chosenInDialog), dataset: { model: model.id }, onclick: () => {
          chosenInDialog = model.id;
          renderModels(state);
        } },
        h("span", { class: "voice-radio", "aria-hidden": "true" }),
        h("span", { class: "voice-model-words" }, h("b", { text: `${model.label}${model.recommended ? ", a good start" : ""}` }), h("small", { text: model.about })),
        h("span", { class: "voice-size" }, h("b", { text: model.present ? "On this PC" : megabytes(model.bytes) }), h("small", { text: `by ${model.by}` })),
      ),
    ),
  );
  const picked = state.models.find((model) => model.id === chosenInDialog);
  $("#voiceDownload").textContent = picked?.present ? "Use it" : "Download and start";
}

function renderDownload(state) {
  const getting = state.download;
  $("#voiceChoose").hidden = Boolean(getting);
  $("#voiceGetting").hidden = !getting;
  if (getting) {
    const model = state.models.find((one) => one.id === getting.id);
    $("#voiceTitle").textContent = `Getting ${model?.label ?? "the model"}`;
    $("#voiceGettingWords").textContent = `${megabytes(getting.got)} of ${megabytes(getting.total)}`;
    $("#voiceBar").value = getting.total ? getting.got / getting.total : 0;
  } else {
    $("#voiceTitle").textContent = "Speak your messages";
    renderModels(state);
    const last = state.lastDownload;
    $("#voiceError").hidden = !(last && !last.ok && !last.cancelled);
    $("#voiceError").textContent = last && !last.ok ? last.message : "";
  }
}

function watchDownload() {
  if (watchingDownload) return;
  watchingDownload = setInterval(async () => {
    const state = (await quietAct("voiceState")).result;
    if (!state) return;
    if ($("#voiceDialog").open) renderDownload(state);
    if (!state.download) {
      clearInterval(watchingDownload);
      watchingDownload = null;
      const last = state.lastDownload;
      if (last?.ok) {
        if ($("#voiceDialog").open) $("#voiceDialog").close();
        app.toast(`${state.models.find((model) => model.id === last.id)?.label ?? "The speech model"} is ready. Press the mic and talk.`);
        renderVoiceSettings(state);
      } else if (last && !last.cancelled && !$("#voiceDialog").open) app.toast(last.message, true);
    }
  }, 500);
}

export async function openVoiceDialog(given = null) {
  const state = given ?? (await quietAct("voiceState")).result;
  if (!state) return;
  chosenInDialog = null;
  renderDownload(state);
  if (state.download) watchDownload();
  if (!$("#voiceDialog").open) $("#voiceDialog").showModal();
}

async function download() {
  const model = chosenInDialog;
  const state = (await quietAct("voiceState")).result;
  if (state?.models.find((one) => one.id === model)?.present) {
    await app.act("setSetting", { key: "voiceModel", value: model });
    $("#voiceDialog").close();
    renderVoiceSettings(state);
    return;
  }
  const reply = await app.act("voiceDownload", { model });
  if (!reply.ok || reply.result?.ok === false) return;
  const after = (await quietAct("voiceState")).result;
  if (after) renderDownload(after);
  watchDownload();
}

// ---- Settings, Voice --------------------------------------------------------------------------------------
export async function renderVoiceSettings(given = null) {
  const state = given ?? (await quietAct("voiceState")).result;
  if (!state) return;
  const chosen = state.models.find((model) => model.id === settings().voiceModel && model.present);
  $("#voiceModelWords").textContent = chosen ? `${chosen.label}, ${megabytes(chosen.bytes)}, by ${chosen.by}, ${chosen.license}` : "None yet. The mic offers one the first time you press it.";
  $("#voiceModelChange").textContent = chosen ? "Change\u{2026}" : "Choose\u{2026}";
  $("#voiceLanguageRow").hidden = !chosen?.languages;
  replace($("#voiceLanguageSetting"), state.languages.map((one) => h("option", { value: one.code, text: one.label, selected: one.code === settings().voiceLanguage })));
  const devices = navigator.mediaDevices?.enumerateDevices ? (await navigator.mediaDevices.enumerateDevices().catch(() => [])).filter((device) => device.kind === "audioinput" && device.deviceId !== "default" && device.deviceId !== "communications") : [];
  const mic = settings().voiceMic;
  $("#voiceMicWords").textContent = mic ? "The one chosen here, whatever the system's own is." : "The system's own.";
  replace(
    $("#voiceMicSetting"),
    h("option", { value: "", text: "System default", selected: !mic }),
    devices.map((device, index) => h("option", { value: device.deviceId, text: device.label || `Microphone ${index + 1}`, selected: device.deviceId === mic })),
    mic && !devices.some((device) => device.deviceId === mic) ? h("option", { value: mic, text: "The one chosen before (not found now)", selected: true }) : null,
  );
  const kept = state.models.filter((model) => model.present);
  replace(
    $("#voiceKept"),
    kept.map((model) =>
      h(
        "div",
        { class: "setting-row" },
        h("span", {}, h("b", { text: `${model.label}, ${megabytes(model.bytes)}` }), h("small", { text: "Kept in Conclavier's own folder on this PC." })),
        h("button", { type: "button", class: "quiet-btn", text: "Remove", dataset: { removeModel: model.id }, onclick: async () => {
          const reply = await app.act("voiceRemove", { model: model.id });
          if (reply.ok && reply.result?.ok !== false) renderVoiceSettings();
        } }),
      ),
    ),
  );
}

export function initVoice(given) {
  app = given;
  $("#micBtn").addEventListener("click", () => toggleListening());
  $("#voiceDownload").addEventListener("click", () => download());
  $("#voiceCancel").addEventListener("click", async () => {
    await quietAct("voiceCancel");
  });
  $("#voiceNoticeClose").addEventListener("click", hideNotice);
  $("#voiceNoticeOpen").addEventListener("click", () => quietAct("voiceOpenSettings"));
  $("#voiceModelChange").addEventListener("click", () => {
    openVoiceDialog();
  });
  $("#voiceLanguageSetting").addEventListener("change", (event) => app.act("setSetting", { key: "voiceLanguage", value: event.target.value }));
  $("#voiceMicSetting").addEventListener("change", (event) => app.act("setSetting", { key: "voiceMic", value: event.target.value || null }));
  for (const tab of $$('#settingsPage [role=tab][data-section="voice"]')) tab.addEventListener("click", () => renderVoiceSettings());
  const input = $("#messageInput");
  for (const name of ["keyup", "mouseup", "select"]) input.addEventListener(name, followCaret);
  // Ctrl+Shift+Space starts and stops listening, wherever the box is.
  document.addEventListener("keydown", (event) => {
    if (!(event.ctrlKey || event.metaKey) || !event.shiftKey || event.altKey || event.code !== "Space") return;
    if (document.querySelector("dialog[open]")) return;
    event.preventDefault();
    // On Home it is the new chat's; a page over the chat gives way to it.
    if (session || boxShown()) return toggleListening();
    const home = $("#homeSpeak");
    if (home?.checkVisibility()) home.click();
    else if (chatShown(app)) Promise.resolve(app.showTab("conversation")).then(toggleListening);
  });
}
