// Speaking a prompt (H6): the speech models on this computer and the words
// they hear. The sound comes from the page in short pieces, cut at the
// person's pauses; each piece is turned into words here, in this process, by
// a model on this computer, and the words go back to the page, which puts
// them in the message box. Nothing is sent anywhere, nothing of the sound is
// written to disk, and nothing is ever sent as a message by itself.
//
// This is the one file of the app that downloads speech models, and it
// downloads only the files of src/voice/catalog.mjs, from Hugging Face, on the
// person's press, checking every file's size and SHA-256 before it is kept.
// A model is kept in the app's own folder until the person removes it.

import { createHash } from "node:crypto";
import { createReadStream, createWriteStream, existsSync } from "node:fs";
import { mkdir, rename, rm, stat, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { availableParallelism } from "node:os";
import { join } from "node:path";
import { InputError } from "../domain/validate.mjs";
import { allowedModelHost, bytesOf, LANGUAGES, MODELS } from "./catalog.mjs";

export const SAMPLE_RATE = 16000;
// The longest piece of sound taken at once: the page cuts at pauses, and at
// this length where there is none.
export const MAX_PIECE_SAMPLES = SAMPLE_RATE * 30;
const MAX_REDIRECTS = 5;
const READY = "ready.json";

const loadSherpa = () => createRequire(import.meta.url)("sherpa-onnx-node");

// dir         where models are kept (the app's own folder).
// fetchImpl   what reaches Hugging Face; the tests give a stand-in.
// loadEngine  what loads the speech engine; the tests give a stand-in.
// models      the app's own list; the tests give small ones of their own.
export function createVoice({ dir, fetchImpl = fetch, loadEngine = loadSherpa, log = () => {}, models: catalog = MODELS }) {
  const modelOf = (id) => catalog.find((model) => model.id === id) ?? null;
  let download = null; // { id, got, total, file, controller }
  let lastDownload = null; // { id, ok, message }
  const recognizers = new Map(); // "model:language" -> Promise<recognizer>
  let line = Promise.resolve();

  const folderOf = (model) => join(dir, model.id);
  const needModel = (id) => {
    const model = typeof id === "string" ? modelOf(id) : null;
    if (!model) throw new InputError("That is not a speech model this app offers.");
    return model;
  };

  async function present(model) {
    const folder = folderOf(model);
    if (!existsSync(join(folder, READY))) return false;
    for (const file of model.files) {
      const found = await stat(join(folder, file.name)).catch(() => null);
      if (!found || found.size !== file.bytes) return false;
    }
    return true;
  }

  async function state() {
    const models = [];
    for (const model of catalog) {
      models.push({ id: model.id, label: model.label, by: model.by, license: model.license, recommended: model.recommended, about: model.about, languages: model.languages, bytes: bytesOf(model), present: await present(model) });
    }
    return {
      models,
      languages: LANGUAGES.map(([code, label]) => ({ code, label })),
      download: download ? { id: download.id, got: download.got, total: download.total } : null,
      lastDownload,
    };
  }

  // One request, following Hugging Face's redirects to its file hosts and no further.
  async function reach(url, signal) {
    let address = url;
    for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
      if (!allowedModelHost(address)) throw new Error(`the download was sent somewhere else (${new URL(address).hostname}), so it was stopped`);
      const response = await fetchImpl(address, { redirect: "manual", signal });
      if (response.status >= 300 && response.status < 400) {
        const next = response.headers.get("location");
        if (!next) throw new Error(`Hugging Face answered ${response.status} with nowhere to go`);
        address = new URL(next, address).href;
        continue;
      }
      if (!response.ok || !response.body) throw new Error(`Hugging Face answered ${response.status}`);
      return response;
    }
    throw new Error("too many redirects");
  }

  async function fetchFile(model, file, signal) {
    const folder = folderOf(model);
    const part = join(folder, `${file.name}.part`);
    const response = await reach(file.url, signal);
    const hash = createHash("sha256");
    let bytes = 0;
    const out = createWriteStream(part);
    const closed = new Promise((resolve, reject) => {
      out.on("close", resolve);
      out.on("error", reject);
    });
    try {
      for await (const chunk of response.body) {
        bytes += chunk.length;
        if (bytes > file.bytes) throw new Error(`${file.name} is larger than it should be`);
        hash.update(chunk);
        download.got += chunk.length;
        if (!out.write(chunk)) await new Promise((resolve) => out.once("drain", resolve));
      }
    } finally {
      out.end();
      await closed;
    }
    const sha256 = hash.digest("hex");
    if (bytes !== file.bytes || sha256 !== file.sha256) {
      await rm(part, { force: true });
      throw new Error(`${file.name} is not the file it should be (its size or fingerprint differs), so it was not kept`);
    }
    await rename(part, join(folder, file.name));
  }

  async function run(model, controller) {
    const folder = folderOf(model);
    try {
      await rm(join(folder, READY), { force: true });
      await mkdir(folder, { recursive: true });
      for (const file of model.files) {
        if (controller.signal.aborted) throw new Error("cancelled");
        const kept = await stat(join(folder, file.name)).catch(() => null);
        // A file already kept from an earlier, cut-off download is taken only when it is whole and the same.
        if (kept && kept.size === file.bytes && (await sameFile(join(folder, file.name), file.sha256))) {
          download.got += file.bytes;
          continue;
        }
        download.file = file.name;
        await fetchFile(model, file, controller.signal);
      }
      await writeFile(join(folder, READY), JSON.stringify({ model: model.id, files: model.files.map(({ name, sha256 }) => ({ name, sha256 })), at: new Date().toISOString() }));
      lastDownload = { id: model.id, ok: true, message: `${model.label} is ready.` };
    } catch (error) {
      const cancelled = controller.signal.aborted;
      lastDownload = { id: model.id, ok: false, cancelled, message: cancelled ? "The download was cancelled. Nothing is used until it is complete and checked." : `${model.label} could not be downloaded: ${String(error?.message ?? error).slice(0, 200)}. Nothing is used until it is complete and checked.` };
      if (!cancelled) log(`a speech model could not be downloaded: ${error?.message ?? error}`);
      for (const file of model.files) await rm(join(folder, `${file.name}.part`), { force: true });
    } finally {
      download = null;
    }
  }

  async function sameFile(path, sha256) {
    const hash = createHash("sha256");
    for await (const chunk of createReadStream(path)) hash.update(chunk);
    return hash.digest("hex") === sha256;
  }

  // Starts a download on the person's press; the page asks how far it is.
  async function startDownload(id) {
    const model = needModel(id);
    if (download) return { ok: false, code: "busy", message: `${modelOf(download.id).label} is downloading. Wait for it, or cancel it first.` };
    if (await present(model)) return { ok: true, already: true };
    const controller = new AbortController();
    download = { id: model.id, got: 0, total: bytesOf(model), file: null, controller };
    lastDownload = null;
    run(model, controller);
    return { ok: true, started: true };
  }

  function cancelDownload() {
    if (!download) return { ok: true, nothing: true };
    download.controller.abort();
    return { ok: true };
  }

  async function remove(id) {
    const model = needModel(id);
    if (download?.id === model.id) return { ok: false, code: "busy", message: "It is downloading. Cancel the download first." };
    for (const key of [...recognizers.keys()]) if (key.startsWith(`${model.id}:`)) recognizers.delete(key);
    await rm(folderOf(model), { recursive: true, force: true });
    return { ok: true };
  }

  function recognizerFor(model, language) {
    const lang = model.languages && typeof language === "string" && language !== "auto" && LANGUAGES.some(([code]) => code === language) ? language : null;
    const key = `${model.id}:${lang ?? ""}`;
    if (!recognizers.has(key)) {
      const path = (name) => join(folderOf(model), name);
      const engine = loadEngine();
      const made = engine.OfflineRecognizer.createAsync({
        featConfig: { sampleRate: SAMPLE_RATE, featureDim: 80 },
        modelConfig: { ...model.config(path, lang), numThreads: Math.max(1, Math.min(4, availableParallelism() - 1)), provider: "cpu", debug: 0 },
      });
      made.catch(() => recognizers.delete(key));
      recognizers.set(key, made);
    }
    return recognizers.get(key);
  }

  // Loads the model while the person starts talking, so the first words come quickly.
  async function warm({ model: id, language }) {
    const model = needModel(id);
    if (!(await present(model))) return { ok: false, code: "no_model", message: `${model.label} is not on this computer yet.` };
    await recognizerFor(model, language);
    return { ok: true };
  }

  // The words in one piece of sound: 16-bit samples at 16 kHz, one channel.
  async function transcribe({ model: id, language, samples }) {
    const model = needModel(id);
    const pcm = samples instanceof Int16Array ? samples : samples instanceof ArrayBuffer ? new Int16Array(samples) : ArrayBuffer.isView(samples) && samples.byteLength % 2 === 0 ? new Int16Array(samples.buffer.slice(samples.byteOffset, samples.byteOffset + samples.byteLength)) : null;
    if (!pcm) throw new InputError("That is not sound the mic can use.");
    if (pcm.length === 0) return { ok: true, text: "" };
    if (pcm.length > MAX_PIECE_SAMPLES) throw new InputError("That piece of sound is too long.");
    if (!(await present(model))) return { ok: false, code: "no_model", message: `${model.label} is not on this computer yet.` };
    const turn = line.then(async () => {
      const recognizer = await recognizerFor(model, language);
      const floats = new Float32Array(pcm.length);
      for (let i = 0; i < pcm.length; i += 1) floats[i] = pcm[i] / 32768;
      const stream = recognizer.createStream();
      // The engine is given the samples as a fresh array: Electron refuses buffers it does not own.
      stream.acceptWaveform({ samples: floats, sampleRate: SAMPLE_RATE });
      await recognizer.decodeAsync(stream);
      return String(recognizer.getResult(stream)?.text ?? "").trim();
    });
    line = turn.catch(() => {});
    return { ok: true, text: await turn };
  }

  return { state, startDownload, cancelDownload, remove, warm, transcribe };
}
