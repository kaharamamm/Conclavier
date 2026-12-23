// The speech models the mic can use (H6, speaking a prompt). Each is a fixed
// set of files at a pinned revision on huggingface.co, with the size and the
// SHA-256 of every file. Nothing else is ever downloaded for the mic, and a
// file is used only when it has exactly these.
//
// Sizes and fingerprints were read from the Hugging Face API (the LFS oid is
// the file's SHA-256) and checked against the same files downloaded on
// 13 December 2026; tokens files were hashed after download.

export const MODEL_HOST = "huggingface.co";

const hf = (repo, revision) => (name) => `https://${MODEL_HOST}/${repo}/resolve/${revision}/${name}`;

const parakeet = hf("csukuangfj/sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8", "ed5d745623472f97cfc2e6c2916ee248798fc5a8");
const whisper = hf("csukuangfj/sherpa-onnx-whisper-base", "bb53ee204431c90d314c1cc08d28d23e5b7927cc");
const moonshine = hf("csukuangfj2/sherpa-onnx-moonshine-base-en-quantized-2026-02-27", "8f4d6c58c03d40bcea40043bb7120a878f2bbef6");

export const MODELS = Object.freeze([
  {
    id: "parakeet",
    label: "Parakeet",
    by: "NVIDIA",
    license: "CC BY 4.0",
    recommended: true,
    about: "Very accurate, with capitals and punctuation. English and 24 European languages.",
    languages: false,
    files: [
      { name: "encoder.int8.onnx", url: parakeet("encoder.int8.onnx"), bytes: 652282294, sha256: "1afbe69c1ffdabee94755f42e4daf1d93549131a3da11356bda84fcef0f2c479" },
      { name: "decoder.int8.onnx", url: parakeet("decoder.int8.onnx"), bytes: 11845274, sha256: "0222a86147299d4dee90edf95b6d13827edb42ad8b7c9cf0b2582f030937c0b5" },
      { name: "joiner.int8.onnx", url: parakeet("joiner.int8.onnx"), bytes: 6355277, sha256: "cbd02f3696e9944970111fb439d9c3fd365a80374565f13f2b9c7007d253fc98" },
      { name: "tokens.txt", url: parakeet("tokens.txt"), bytes: 93939, sha256: "d58544679ea4bc6ac563d1f545eb7d474bd6cfa467f0a6e2c1dc1c7d37e3c35d" },
    ],
    config: (path) => ({ transducer: { encoder: path("encoder.int8.onnx"), decoder: path("decoder.int8.onnx"), joiner: path("joiner.int8.onnx") }, modelType: "nemo_transducer", tokens: path("tokens.txt") }),
  },
  {
    id: "whisper",
    label: "Whisper",
    by: "OpenAI",
    license: "Apache-2.0",
    recommended: false,
    about: "Around 100 languages, Turkish included.",
    languages: true,
    files: [
      { name: "base-encoder.int8.onnx", url: whisper("base-encoder.int8.onnx"), bytes: 29120534, sha256: "0b8fb1304b6109976038efff5ace81720e00386f3ff6b54ee8c75291ca0a1e11" },
      { name: "base-decoder.int8.onnx", url: whisper("base-decoder.int8.onnx"), bytes: 130672026, sha256: "9759d217388a01b3a4c7c15533201067b48ae819c4daafc8624e64b9409dc02d" },
      { name: "base-tokens.txt", url: whisper("base-tokens.txt"), bytes: 816730, sha256: "b34b360dbb493e781e479794586d661700670d65564001f23024971d1f2fa126" },
    ],
    config: (path, language) => ({ whisper: { encoder: path("base-encoder.int8.onnx"), decoder: path("base-decoder.int8.onnx"), language: language ?? "", task: "transcribe" }, tokens: path("base-tokens.txt") }),
  },
  {
    id: "moonshine",
    label: "Moonshine",
    by: "Moonshine AI",
    license: "MIT",
    recommended: false,
    about: "English only, smallest and fastest; fewer capitals. For a slow computer.",
    languages: false,
    files: [
      { name: "encoder_model.ort", url: moonshine("encoder_model.ort"), bytes: 31326816, sha256: "7c66495948d0d08ec1af454cd4b5514862ae6511e94712a60e6d83eaec8dc8cf" },
      { name: "decoder_model_merged.ort", url: moonshine("decoder_model_merged.ort"), bytes: 109424400, sha256: "d9d7b333af34bc552580576ddcf248a1c6c839e0d3b43b09afb9376ed009899d" },
      { name: "tokens.txt", url: moonshine("tokens.txt"), bytes: 549350, sha256: "2870d843e14c1e187bf1913a521562a63b53933814bd7f2145120468f494a049" },
    ],
    config: (path) => ({ moonshine: { encoder: path("encoder_model.ort"), mergedDecoder: path("decoder_model_merged.ort") }, tokens: path("tokens.txt") }),
  },
]);

// The languages Whisper is offered in, by its own codes. "Automatic" lets it find the language.
export const LANGUAGES = Object.freeze([
  ["auto", "Automatic"], ["en", "English"], ["tr", "Turkish"], ["de", "German"], ["fr", "French"], ["es", "Spanish"], ["it", "Italian"], ["nl", "Dutch"], ["pt", "Portuguese"], ["pl", "Polish"], ["ru", "Russian"], ["uk", "Ukrainian"], ["ar", "Arabic"], ["zh", "Chinese"], ["ja", "Japanese"], ["ko", "Korean"],
]);

export const modelOf = (id) => MODELS.find((model) => model.id === id) ?? null;
export const bytesOf = (model) => model.files.reduce((sum, file) => sum + file.bytes, 0);

// Where a download may be sent on its way: Hugging Face itself and its file
// hosts. Anything else ends the download.
export function allowedModelHost(url) {
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  if (parsed.protocol !== "https:" || parsed.username || parsed.password || (parsed.port && parsed.port !== "443")) return false;
  const host = parsed.hostname.toLowerCase();
  return host === MODEL_HOST || host.endsWith(".huggingface.co") || host.endsWith(".hf.co");
}
