// What an API service is, as Conclavier reads it (H6, Services): a description
// that says one host, how its key is sent, what it makes and how, and where
// its credits are read, if it has such a place. No Electron and no records
// here: the tests read it with plain Node.
//
// What holds:
//
//   - A description runs no code. It names one host; every request goes to
//     that host over HTTPS, with the key in the one header it names. A result
//     file may come from the address that host returned for it, fetched
//     without the key unless it is the same host.
//   - Only Conclavier's own list may name a helper built into the app (for
//     ElevenLabs: its voices, models, credits and plan).
//   - Every make is checked against its fields' types and limits before it is
//     shown to the person, and again before it is sent.

export const MOST_MAKES = 12;
export const MOST_FIELDS = 16;
export const MOST_TAKES = 4;
export const MOST_DESCRIPTION = 20_000;
export const JOB_MOST_SECONDS = 15 * 60;

const NAME = /^[a-z][a-z0-9_]{0,39}$/;
const HOST = /^(?=.{4,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
const HEADER = /^[A-Za-z][A-Za-z0-9-]{0,63}$/;
const FORBIDDEN_HEADERS = new Set(["host", "cookie", "content-length", "content-type", "connection", "transfer-encoding", "origin", "referer"]);
const PATH = /^\/[A-Za-z0-9._~\-/{}%=&?:,+]*$/;
const KINDS_OF_FILE = ["audio", "image", "video", "3d model", "file"];
const TYPES = ["text", "number", "one of", "yes or no"];

const bad = (why) => ({ ok: false, why });

// A host, as a description may name it: a public name, never an address on
// this computer or this network.
export function goodHost(host) {
  const value = String(host ?? "").toLowerCase();
  if (!HOST.test(value)) return false;
  if (/(^|\.)(localhost|local|internal|lan|home|test|invalid|example)$/.test(value)) return false;
  return true;
}

function checkPath(path) {
  return typeof path === "string" && PATH.test(path) && !path.startsWith("//") && !path.includes("..") && !path.includes("@") && !/^\/[a-z]+:/i.test(path);
}

// A template of a body or query: its strings may hold one field, as
// "${field}" or "${field*number}". Anything else is sent as written.
function checkTemplate(value, fields, depth = 0) {
  if (depth > 4) return false;
  if (value === null || ["number", "boolean"].includes(typeof value)) return true;
  if (typeof value === "string") {
    const one = /^\$\{([a-z][a-z0-9_]*)(\*[0-9.]+)?\}$/.exec(value);
    if (value.includes("${") && !one) return false;
    return !one || Object.hasOwn(fields, one[1]);
  }
  if (Array.isArray(value)) return value.length <= 20 && value.every((one) => checkTemplate(one, fields, depth + 1));
  if (typeof value === "object") return Object.keys(value).length <= 40 && Object.entries(value).every(([key, one]) => /^[A-Za-z0-9_.-]{1,60}$/.test(key) && checkTemplate(one, fields, depth + 1));
  return false;
}

const plainPath = (path) => typeof path === "string" && /^[A-Za-z0-9_]+(\.[A-Za-z0-9_]+){0,8}$/.test(path);

function checkField(name, field, fromList) {
  if (!NAME.test(name)) return `The field \u{201c}${String(name).slice(0, 40)}\u{201d} has a name the app does not take.`;
  if (!field || typeof field !== "object" || !TYPES.includes(field.type)) return `The field ${name} has no type the app knows (${TYPES.join(", ")}).`;
  if (field.type === "text" && !(Number.isInteger(field.max) && field.max >= 1 && field.max <= 10_000)) return `The text ${name} needs a most length, up to 10,000.`;
  if (field.type === "number" && !(Number.isFinite(field.min) && Number.isFinite(field.max) && field.min <= field.max)) return `The number ${name} needs a least and a most.`;
  if (field.type === "one of") {
    if (field.from) {
      if (!fromList || !["voices", "models"].includes(field.from)) return `The field ${name} names a list only Conclavier's own services may use.`;
    } else if (!(Array.isArray(field.of) && field.of.length >= 1 && field.of.length <= 40 && field.of.every((one) => typeof one === "string" && one.length <= 80))) return `The field ${name} needs its choices.`;
  }
  if (field.takes === true && !(field.type === "number" && field.min >= 1 && field.max <= MOST_TAKES)) return `Takes are a number from 1 to ${MOST_TAKES}.`;
  return null;
}

// A description, checked. `fromList` is true only for Conclavier's own list.
export function checkDescription(given, { fromList = false } = {}) {
  let text;
  try {
    text = JSON.stringify(given);
  } catch {
    return bad("It is not a description the app reads.");
  }
  if (!given || typeof given !== "object" || Array.isArray(given)) return bad("It is not a description the app reads.");
  if (text.length > MOST_DESCRIPTION) return bad("The description is too long.");
  const name = typeof given.name === "string" ? given.name.trim() : "";
  if (name === "" || name.length > 60) return bad("A service needs a name, up to 60 characters.");
  if (!goodHost(given.host)) return bad("The host must be a public name such as api.example.com, with nothing before or after it.");
  const key = given.key;
  if (!key || typeof key !== "object" || !HEADER.test(key.header ?? "") || FORBIDDEN_HEADERS.has(String(key.header).toLowerCase())) return bad("The key needs the one header it is sent in.");
  if (key.prefix !== undefined && !(typeof key.prefix === "string" && key.prefix.length <= 20 && /^[A-Za-z ]*$/.test(key.prefix))) return bad("The key's prefix may hold letters and spaces only.");
  if (given.helper !== undefined && !(fromList && given.helper === "elevenlabs")) return bad("Only Conclavier's own services may use a helper built into the app.");
  if (given.keyVar !== undefined && !(typeof given.keyVar === "string" && /^[A-Z][A-Z0-9_]{2,63}$/.test(given.keyVar) && /(KEY|TOKEN)$/.test(given.keyVar))) return bad("The name of a key on this computer ends in KEY or TOKEN.");
  if (!Array.isArray(given.makes) || given.makes.length === 0 || given.makes.length > MOST_MAKES) return bad(`A service makes 1 to ${MOST_MAKES} things.`);
  const ids = new Set();
  for (const made of given.makes) {
    if (!made || typeof made !== "object" || !NAME.test(made.id ?? "") || ids.has(made.id)) return bad("Each thing it makes needs an id of its own (small letters, digits and _).");
    ids.add(made.id);
    if (typeof made.words !== "string" || made.words.trim() === "" || made.words.length > 120) return bad(`Say in words what ${made.id} makes.`);
    if (!KINDS_OF_FILE.includes(made.kind)) return bad(`${made.id} needs the kind of file it makes (${KINDS_OF_FILE.join(", ")}).`);
    const fields = made.fields;
    if (!fields || typeof fields !== "object" || Object.keys(fields).length === 0 || Object.keys(fields).length > MOST_FIELDS) return bad(`${made.id} needs 1 to ${MOST_FIELDS} fields.`);
    if (Object.values(fields).filter((field) => field?.takes === true).length > 1) return bad(`${made.id} has more than one field of takes.`);
    for (const [fieldName, field] of Object.entries(fields)) {
      const why = checkField(fieldName, field, fromList);
      if (why) return bad(why);
    }
    const request = made.request;
    if (!request || !["GET", "POST"].includes(request.method) || !checkPath(request.path)) return bad(`${made.id} needs how it is asked for: GET or POST, and a path on the host.`);
    for (const piece of request.path.match(/\{([^}]*)\}/g) ?? []) if (!Object.hasOwn(fields, piece.slice(1, -1))) return bad(`${made.id}'s path names a field it does not have.`);
    if (request.query !== undefined && !(request.query && typeof request.query === "object" && !Array.isArray(request.query) && checkTemplate(request.query, fields))) return bad(`${made.id}'s query is not one the app reads.`);
    if (request.body !== undefined && !checkTemplate(request.body, fields)) return bad(`${made.id}'s body is not one the app reads.`);
    const result = made.result;
    if (!result || typeof result !== "object") return bad(`${made.id} needs how its result comes back.`);
    if (result.reply !== "file") {
      const job = result.job;
      if (!job || !plainPath(job.id) || !job.check || job.check.method !== "GET" || !checkPath(job.check.path) || !job.check.path.includes("{id}")) return bad(`${made.id} needs either "the reply is the file", or a job: where its id is, and the address to check with {id} in it.`);
      if (!plainPath(job.state) || !Array.isArray(job.done) || !Array.isArray(job.failed) || !plainPath(job.file)) return bad(`${made.id}'s job needs where its state is, the states that mean done and failed, and where its file's address is.`);
      if (!(Number.isFinite(job.every) && job.every >= 2 && job.every <= 60)) return bad(`${made.id}'s job is checked every 2 to 60 seconds.`);
      if (!(Number.isFinite(job.most) && job.most >= 10 && job.most <= JOB_MOST_SECONDS)) return bad(`${made.id}'s job waits at most ${JOB_MOST_SECONDS / 60} minutes.`);
    }
    const cost = made.cost;
    if (cost !== undefined && cost !== null && !(Number.isFinite(cost) && cost >= 0) && !(cost && typeof cost === "object" && Number.isFinite(cost.rate) && cost.rate >= 0 && (cost.per === undefined || Object.hasOwn(fields, cost.per)))) return bad(`${made.id}'s cost is a number of credits, or a rate per character or second of a field.`);
  }
  const credits = given.credits;
  if (credits !== undefined && credits !== null) {
    const helped = credits.helper === "elevenlabs" && given.helper === "elevenlabs";
    if (!helped && !(credits.method === "GET" && checkPath(credits.path) && plainPath(credits.left))) return bad("Credits are read with a GET on the host and where the number left is in its answer.");
  }
  return { ok: true, description: JSON.parse(text) };
}

// ---- Conclavier's own list ----------------------------------------------------------------------
// ElevenLabs, from its API reference read on 13 December 2026 (sound
// generation, text to speech, music, v2 voices, user subscription). The cost
// rates are the first guess, from the owner's own measures; after each make
// the app keeps what it really took.
export const LIST = Object.freeze({
  elevenlabs: Object.freeze({
    name: "ElevenLabs",
    host: "api.elevenlabs.io",
    key: { header: "xi-api-key" },
    keyVar: "ELEVENLABS_API_KEY",
    helper: "elevenlabs",
    credits: { helper: "elevenlabs" },
    makes: [
      {
        id: "sound_effect",
        words: "a sound effect",
        kind: "audio",
        fields: {
          text: { type: "text", max: 1000, words: "what it sounds like" },
          seconds: { type: "number", min: 0.5, max: 30, optional: true, words: "length in seconds" },
          takes: { type: "number", min: 1, max: MOST_TAKES, whole: true, optional: true, takes: true, words: "takes" },
          loop: { type: "yes or no", optional: true, words: "loops smoothly" },
        },
        request: { method: "POST", path: "/v1/sound-generation", query: { output_format: "mp3_44100_128" }, body: { text: "${text}", duration_seconds: "${seconds}", loop: "${loop}", model_id: "eleven_text_to_sound_v3" } },
        result: { reply: "file" },
        cost: { rate: 25 },
      },
      {
        id: "speech",
        words: "speech in one of your voices",
        kind: "audio",
        fields: {
          voice: { type: "one of", from: "voices", words: "voice" },
          text: { type: "text", max: 5000, words: "the words" },
          model: { type: "one of", from: "models", optional: true, words: "model" },
        },
        request: { method: "POST", path: "/v1/text-to-speech/{voice}", query: { output_format: "mp3_44100_128" }, body: { text: "${text}", model_id: "${model}" } },
        result: { reply: "file" },
        cost: { per: "text", rate: 1 },
      },
      {
        id: "music",
        words: "music",
        kind: "audio",
        fields: {
          prompt: { type: "text", max: 2000, words: "what it is like" },
          seconds: { type: "number", min: 3, max: 180, words: "length in seconds" },
          instrumental: { type: "yes or no", optional: true, words: "instrumental" },
        },
        request: { method: "POST", path: "/v1/music", query: { output_format: "mp3_44100_128" }, body: { prompt: "${prompt}", music_length_ms: "${seconds*1000}", force_instrumental: "${instrumental}", model_id: "music_v2_5" } },
        result: { reply: "file" },
        cost: { per: "seconds", rate: 15 },
      },
    ],
  }),
});

// ---- a make's values -----------------------------------------------------------------------------
// The values an AI wrote, checked against the fields. `choices` are the lists
// a helper gave (voices, models) at the service's last check.
export function checkValues(made, given, choices = {}) {
  const values = {};
  for (const [name, field] of Object.entries(made.fields)) {
    const value = given?.[name];
    const missing = value === undefined || value === null || value === "";
    if (missing) {
      if (field.optional) continue;
      return bad(`${name} is missing.`);
    }
    if (field.type === "text") {
      if (typeof value !== "string" || value.trim() === "") return bad(`${name} must be text.`);
      if (value.length > field.max) return bad(`${name} is longer than ${field.max} characters.`);
      values[name] = value.trim();
    } else if (field.type === "number") {
      const number = typeof value === "number" ? value : Number(value);
      if (!Number.isFinite(number) || number < field.min || number > field.max) return bad(`${name} must be a number from ${field.min} to ${field.max}.`);
      if ((field.whole || field.takes) && !Number.isInteger(number)) return bad(`${name} must be a whole number.`);
      values[name] = number;
    } else if (field.type === "yes or no") {
      if (typeof value !== "boolean") return bad(`${name} must be true or false.`);
      values[name] = value;
    } else if (field.type === "one of") {
      const list = field.from ? (choices[field.from] ?? []).map((one) => one.id) : field.of;
      if (field.from && list.length === 0) return bad(`The ${field.from} are not known yet: press Check on the service first.`);
      if (!list.includes(value)) return bad(`${name} must be one of the ${field.from ?? "choices"} listed.`);
      values[name] = value;
    }
  }
  for (const name of Object.keys(given ?? {})) if (!Object.hasOwn(made.fields, name)) return bad(`${made.id} has no field ${String(name).slice(0, 40)}.`);
  return { ok: true, values };
}

export const takesOf = (made, values) => {
  const field = Object.entries(made.fields).find(([, one]) => one.takes === true);
  return field && Number.isInteger(values[field[0]]) ? values[field[0]] : 1;
};

// The request a make sends, from its template.
export function requestOf(made, values) {
  const fill = (template) => {
    if (typeof template === "string") {
      const one = /^\$\{([a-z][a-z0-9_]*)(\*([0-9.]+))?\}$/.exec(template);
      if (!one) return template;
      const value = values[one[1]];
      if (value === undefined) return undefined;
      return one[3] ? Math.round(Number(value) * Number(one[3])) : value;
    }
    if (Array.isArray(template)) return template.map(fill).filter((one) => one !== undefined);
    if (template && typeof template === "object") return Object.fromEntries(Object.entries(template).map(([key, one]) => [key, fill(one)]).filter(([, one]) => one !== undefined));
    return template;
  };
  const path = made.request.path.replace(/\{([a-z0-9_]+)\}/g, (_, name) => encodeURIComponent(String(values[name] ?? "")));
  const query = made.request.query ? fill(made.request.query) : null;
  return { method: made.request.method, path, query, body: made.request.body === undefined ? undefined : fill(made.request.body) };
}

// About how many credits: the learned rate where there is one, the
// description's otherwise; null where neither says.
export function estimateOf(made, values, learned = null) {
  const cost = made.cost;
  if (cost === undefined || cost === null) return null;
  const takes = takesOf(made, values);
  const rate = Number.isFinite(learned) ? learned : typeof cost === "number" ? cost : cost.rate;
  const units = typeof cost === "object" && cost.per ? (typeof values[cost.per] === "string" ? values[cost.per].length : Number(values[cost.per] ?? 0)) : 1;
  return Math.max(0, Math.ceil(rate * units * takes));
}

// The units a cost was measured in, for learning the rate from what was taken.
export function unitsOf(made, values) {
  const cost = made.cost;
  const takes = takesOf(made, values);
  const units = cost && typeof cost === "object" && cost.per ? (typeof values[cost.per] === "string" ? values[cost.per].length : Number(values[cost.per] ?? 0)) : 1;
  return units * takes;
}

// A value at a plain path ("output.model_urls.glb") of an answer.
export function valueAt(object, path) {
  return String(path).split(".").reduce((at, key) => (at && typeof at === "object" ? at[key] : undefined), object);
}
