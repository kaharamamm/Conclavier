// H6, speaking a prompt: the speech models' list, downloading one on the
// person's press with every file checked, the words of a piece of sound, the
// cutting of sound at pauses, the words put in the box, the microphone as the
// only permission, and the voice settings. No real model is downloaded or
// loaded: Hugging Face and the speech engine are stand-ins here.

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { allowedModelHost, LANGUAGES, MODELS } from "../src/voice/catalog.mjs";
import { createVoice, MAX_PIECE_SAMPLES } from "../src/voice/voice.mjs";
import { microphoneOnly } from "../src/shell/permissions.mjs";
import { createSegmenter, insertSpoken, listenClock, megabytes, RATE, toInt16 } from "../renderer/speech.js";
import { withWorkspace } from "./support/helpers.mjs";

const sha = (bytes) => createHash("sha256").update(bytes).digest("hex");
const folder = (label) => mkdtempSync(join(tmpdir(), `hermesona-voice-${label}-`));
const until = async (check, ms = 3000) => {
  const end = Date.now() + ms;
  while (!(await check())) {
    if (Date.now() > end) throw new Error("never true");
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
};

// A small model of the test's own, served by a stand-in Hugging Face.
function standIn({ redirectTo = "https://cas-bridge.xethub.hf.co/file", corrupt = null, slow = false } = {}) {
  const contents = { "a.onnx": Buffer.from("encoder bytes of the stand-in"), "tokens.txt": Buffer.from("a 0\nb 1\n") };
  const model = {
    id: "tiny",
    label: "Tiny",
    by: "the test",
    license: "none",
    recommended: true,
    about: "A stand-in.",
    languages: false,
    files: Object.entries(contents).map(([name, bytes]) => ({ name, url: `https://huggingface.co/test/tiny/resolve/${"a".repeat(40)}/${name}`, bytes: bytes.length, sha256: sha(bytes) })),
    config: (path) => ({ tokens: path("tokens.txt") }),
  };
  const asked = [];
  const fetchImpl = async (url, { signal }) => {
    asked.push(url);
    if (url.startsWith("https://huggingface.co/")) return new Response(null, { status: 302, headers: { location: `${redirectTo}?name=${url.split("/").at(-1)}` } });
    const name = new URL(url).searchParams.get("name");
    let bytes = contents[name];
    if (corrupt === name) bytes = Buffer.from(bytes.toString().replace("e", "E"));
    if (slow) await new Promise((resolve, reject) => {
      if (signal?.aborted) return reject(Object.assign(new Error("aborted"), { name: "AbortError" }));
      const timer = setTimeout(resolve, 2000);
      signal?.addEventListener("abort", () => {
        clearTimeout(timer);
        reject(Object.assign(new Error("aborted"), { name: "AbortError" }));
      });
    });
    return new Response(bytes, { status: 200 });
  };
  return { model, fetchImpl, asked };
}

test("the speech models are fixed files at pinned revisions on Hugging Face, each with its size and fingerprint", () => {
  assert.deepEqual(MODELS.map((model) => model.id), ["parakeet", "whisper", "moonshine"]);
  assert.equal(MODELS.filter((model) => model.recommended).length, 1);
  for (const model of MODELS) {
    for (const file of model.files) {
      assert.match(file.url, /^https:\/\/huggingface\.co\/[\w.-]+\/[\w.-]+\/resolve\/[0-9a-f]{40}\/[\w.-]+$/);
      assert.ok(file.url.endsWith(`/${file.name}`));
      assert.match(file.sha256, /^[0-9a-f]{64}$/);
      assert.ok(Number.isInteger(file.bytes) && file.bytes > 0);
    }
  }
  assert.equal(MODELS.find((model) => model.id === "whisper").languages, true);
  assert.ok(LANGUAGES.some(([code]) => code === "tr"));
  assert.equal(allowedModelHost("https://huggingface.co/x"), true);
  assert.equal(allowedModelHost("https://cas-bridge.xethub.hf.co/x"), true);
  assert.equal(allowedModelHost("https://us.aws.cdn.hf.co/x"), true);
  for (const bad of ["http://huggingface.co/x", "https://huggingface.co.evil.example/x", "https://evilhf.co/x", "https://user:pw@huggingface.co/x", "https://huggingface.co:8443/x", "not a url"]) assert.equal(allowedModelHost(bad), false, bad);
});

test("a model is downloaded on the press, through Hugging Face's own file host, checked, and kept until removed", async () => {
  const dir = folder("download");
  try {
    const { model, fetchImpl, asked } = standIn();
    const voice = createVoice({ dir, fetchImpl, models: [model] });
    assert.equal((await voice.state()).models[0].present, false);
    assert.equal(asked.length, 0, "nothing is downloaded before the press");
    const started = await voice.startDownload("tiny");
    assert.equal(started.started, true);
    await until(async () => (await voice.state()).download === null);
    const state = await voice.state();
    assert.equal(state.lastDownload.ok, true);
    assert.equal(state.models[0].present, true);
    assert.deepEqual(readdirSync(join(dir, "tiny")).sort(), ["a.onnx", "ready.json", "tokens.txt"]);
    assert.ok(asked.some((url) => url.startsWith("https://cas-bridge.xethub.hf.co/")));
    assert.equal((await voice.startDownload("tiny")).already, true, "a model on this computer is not downloaded again");
    await assert.rejects(() => voice.startDownload("../tiny"), /not a speech model/);
    assert.equal((await voice.remove("tiny")).ok, true);
    assert.equal(existsSync(join(dir, "tiny")), false);
    assert.equal((await voice.state()).models[0].present, false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a file that is not the one listed, or a download sent elsewhere, is not kept and the model is not used", async () => {
  const dir = folder("bad");
  try {
    const corrupt = standIn({ corrupt: "a.onnx" });
    const voice = createVoice({ dir, fetchImpl: corrupt.fetchImpl, models: [corrupt.model] });
    await voice.startDownload("tiny");
    await until(async () => (await voice.state()).download === null);
    let state = await voice.state();
    assert.equal(state.lastDownload.ok, false);
    assert.match(state.lastDownload.message, /a\.onnx is not the file it should be/);
    assert.equal(state.models[0].present, false);
    assert.ok(!readdirSync(join(dir, "tiny")).some((name) => name.endsWith(".part") || name === "ready.json" || name === "a.onnx"));

    const elsewhere = standIn({ redirectTo: "https://files.example.com/file" });
    const second = createVoice({ dir: join(dir, "two"), fetchImpl: elsewhere.fetchImpl, models: [elsewhere.model] });
    await second.startDownload("tiny");
    await until(async () => (await second.state()).download === null);
    state = await second.state();
    assert.equal(state.lastDownload.ok, false);
    assert.match(state.lastDownload.message, /sent somewhere else \(files\.example\.com\)/);
    assert.ok(!elsewhere.asked.some((url) => url.includes("example.com")), "the other host is never asked");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a download can be cancelled, and only one runs at a time", async () => {
  const dir = folder("cancel");
  try {
    const { model, fetchImpl } = standIn({ slow: true });
    const other = { ...model, id: "other", label: "Other" };
    const voice = createVoice({ dir, fetchImpl, models: [model, other] });
    await voice.startDownload("tiny");
    assert.equal((await voice.state()).download.id, "tiny");
    const second = await voice.startDownload("other");
    assert.equal(second.ok, false);
    assert.equal(second.code, "busy");
    assert.equal((await voice.remove("tiny")).code, "busy");
    voice.cancelDownload();
    await until(async () => (await voice.state()).download === null);
    const state = await voice.state();
    assert.equal(state.lastDownload.cancelled, true);
    assert.equal(state.models[0].present, false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a piece of sound is turned into words by the model on this computer, one piece at a time", async () => {
  const dir = folder("words");
  try {
    const { model, fetchImpl } = standIn();
    const made = [];
    let busy = 0;
    let most = 0;
    const engine = {
      OfflineRecognizer: {
        createAsync: async (config) => {
          made.push(config);
          return {
            createStream: () => {
              const stream = { samples: null, acceptWaveform: ({ samples, sampleRate }) => Object.assign(stream, { samples, sampleRate }) };
              return stream;
            },
            decodeAsync: async () => {
              busy += 1;
              most = Math.max(most, busy);
              await new Promise((resolve) => setTimeout(resolve, 10));
              busy -= 1;
            },
            getResult: (stream) => ({ text: ` ${stream.samples.length} samples at ${stream.sampleRate}, first ${stream.samples[0].toFixed(2)} ` }),
          };
        },
      },
    };
    const voice = createVoice({ dir, fetchImpl, loadEngine: () => engine, models: [model] });
    const refused = await voice.transcribe({ model: "tiny", samples: new Int16Array(10) });
    assert.equal(refused.code, "no_model");
    assert.equal(made.length, 0);
    await voice.startDownload("tiny");
    await until(async () => (await voice.state()).download === null);
    const pcm = new Int16Array(1600).fill(16384);
    const [one, two] = await Promise.all([voice.transcribe({ model: "tiny", samples: pcm }), voice.transcribe({ model: "tiny", samples: new Uint8Array(pcm.buffer) })]);
    assert.equal(one.text, "1600 samples at 16000, first 0.50");
    assert.equal(two.text, one.text, "the sound arrives as bytes over the window's channel");
    assert.equal(most, 1, "one piece at a time");
    assert.equal(made.length, 1, "the model is loaded once");
    assert.equal(made[0].featConfig.sampleRate, 16000);
    assert.equal((await voice.transcribe({ model: "tiny", samples: new Int16Array(0) })).text, "");
    await assert.rejects(() => voice.transcribe({ model: "tiny", samples: new Int16Array(MAX_PIECE_SAMPLES + 1) }), /too long/);
    await assert.rejects(() => voice.transcribe({ model: "tiny", samples: "words" }), /not sound/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("Whisper is given the chosen language, and Automatic leaves it to find it", () => {
  const whisper = MODELS.find((model) => model.id === "whisper");
  const path = (name) => `/m/${name}`;
  assert.equal(whisper.config(path, "tr").whisper.language, "tr");
  assert.equal(whisper.config(path, null).whisper.language, "");
  assert.equal(MODELS.find((model) => model.id === "parakeet").config(path).modelType, "nemo_transducer");
});

const tone = (ms, level) => Float32Array.from({ length: Math.round((ms / 1000) * RATE) }, (_, i) => level * Math.sin(i / 3));
const feed = (segmenter, samples) => {
  for (let at = 0; at < samples.length; at += 1600) segmenter.push(samples.subarray(at, at + 1600));
};

test("the sound is cut where the person pauses; a short click writes nothing", () => {
  const pieces = [];
  const segmenter = createSegmenter({ onPiece: (samples) => pieces.push(samples.length) });
  feed(segmenter, tone(1000, 0.001)); // the room
  feed(segmenter, tone(1500, 0.3)); // a sentence
  assert.equal(pieces.length, 0, "nothing while the person talks");
  feed(segmenter, tone(800, 0.001)); // a pause
  assert.equal(pieces.length, 1);
  assert.ok(pieces[0] >= 1.5 * RATE, "the whole sentence, with a little from before");
  feed(segmenter, tone(100, 0.3)); // a click
  feed(segmenter, tone(800, 0.001));
  assert.equal(pieces.length, 1, "a click is dropped");
  feed(segmenter, tone(600, 0.3)); // words, then the person presses stop
  segmenter.flush();
  assert.equal(pieces.length, 2, "stopping hands over what was said");
  const long = [];
  const endless = createSegmenter({ onPiece: (samples) => long.push(samples.length), maxMs: 2000 });
  feed(endless, tone(5000, 0.3));
  assert.ok(long.length >= 2, "talk with no pause is cut at the longest piece");
});

test("spoken words go in at the cursor with the spaces they need, and the rest of the text stays", () => {
  assert.deepEqual(insertSpoken("", 0, 0, " Hello there. "), { text: "Hello there.", cursor: 12 });
  assert.deepEqual(insertSpoken("Fix the bug", 11, 11, "in the queue"), { text: "Fix the bug in the queue", cursor: 24 });
  assert.deepEqual(insertSpoken("Fix  now", 4, 4, "it"), { text: "Fix it now", cursor: 6 });
  assert.equal(insertSpoken("Fix the bug.", 7, 7, "queue").text, "Fix the queue bug.");
  assert.equal(insertSpoken("Say ", 4, 4, "hi").text, "Say hi");
  assert.equal(insertSpoken("ab", 1, 1, "").text, "ab");
  assert.equal(insertSpoken("replace THIS please", 8, 12, "that").text, "replace that please");
  assert.deepEqual([...toInt16(new Float32Array([0, 1, -1, 2]))], [0, 32767, -32768, 32767]);
  assert.equal(listenClock(67_900), "1:07");
  assert.equal(megabytes(670_576_784), "671 MB");
});

test("the window allows the microphone to its own page only, for sound only, and nothing else", () => {
  const origin = "app://workspace/";
  const page = { getURL: () => "app://workspace/index.html" };
  const other = { getURL: () => "https://example.com/" };
  const allowed = microphoneOnly(origin);
  const ask = (contents, permission, details) => allowed.request(contents, permission, { requestingUrl: "app://workspace/index.html", isMainFrame: true, ...details });
  assert.equal(ask(page, "media", { mediaTypes: ["audio"] }), true);
  assert.equal(ask(page, "media", { mediaTypes: ["audio", "video"] }), false);
  assert.equal(ask(page, "media", { mediaTypes: ["video"] }), false);
  assert.equal(ask(page, "media", { mediaTypes: [] }), false);
  assert.equal(ask(page, "media", {}), false);
  assert.equal(ask(page, "media", { mediaTypes: ["audio"], isMainFrame: false }), false);
  assert.equal(ask(page, "media", { mediaTypes: ["audio"], requestingUrl: "https://example.com/" }), false);
  assert.equal(ask(other, "media", { mediaTypes: ["audio"] }), false);
  for (const permission of ["geolocation", "notifications", "clipboard-read", "display-capture", "openExternal", "fullscreen"]) assert.equal(ask(page, permission, { mediaTypes: ["audio"] }), false, permission);
  assert.equal(allowed.check(page, "media", "app://workspace", { mediaType: "audio" }), true);
  assert.equal(allowed.check(page, "media", "app://workspace", { mediaType: "video" }), false);
  assert.equal(allowed.check(page, "media", "https://example.com", { mediaType: "audio" }), false);
  assert.equal(allowed.check(page, "clipboard-read", "app://workspace", {}), false);
});

test("the voice settings take only the app's own models, languages and a microphone's id", async () => {
  await withWorkspace("voice-settings", async (workspace) => {
    const { service } = workspace.open();
    assert.deepEqual(service.voiceSettings(), { voiceModel: null, voiceLanguage: "auto", voiceMic: null });
    service.setSetting({ key: "voiceModel", value: "whisper" });
    service.setSetting({ key: "voiceLanguage", value: "tr" });
    service.setSetting({ key: "voiceMic", value: "a1b2c3" });
    assert.deepEqual(service.voiceSettings(), { voiceModel: "whisper", voiceLanguage: "tr", voiceMic: "a1b2c3" });
    assert.equal(service.view().settings.voiceLanguage, "tr");
    assert.throws(() => service.setSetting({ key: "voiceModel", value: "turbo" }), /speech model/);
    assert.throws(() => service.setSetting({ key: "voiceLanguage", value: "xx" }), /language/);
    assert.throws(() => service.setSetting({ key: "voiceMic", value: "" }), /microphone/);
    service.setSetting({ key: "voiceModel", value: null });
    service.setSetting({ key: "voiceMic", value: null });
    assert.deepEqual(service.voiceSettings(), { voiceModel: null, voiceLanguage: "tr", voiceMic: null });
  });
});
