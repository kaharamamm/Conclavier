// Talking to an API service (H6, Services), in the main process only.
//
// What holds:
//
//   - Every request goes over HTTPS to the one host of the description, with
//     the key revealed only into the one header the description names. A
//     result file from another address is fetched without the key, and only
//     over HTTPS.
//   - A request that got an answer says so (`known`); one that got none (no
//     connection, a time-out, an answer cut short) is not known: whether it
//     was made or charged is not known, and the app says exactly that.
//   - Nothing is sent again by itself.
//
// `fetch` and `sleep` are given, so the tests stand in for the service.

import { goodHost, requestOf, takesOf, valueAt } from "./describe.mjs";

const MOST_FILE = 500 * 1024 * 1024;
const MOST_JSON = 2 * 1024 * 1024;
// How long to wait before a finished job's file is asked for again, in seconds.
const FILE_WAITS = [2, 5, 10];
const short = (text, max = 200) => {
  const one = String(text ?? "").replace(/\s+/g, " ").trim();
  return one.length > max ? `${one.slice(0, max - 1)}\u{2026}` : one;
};

export const systemSleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms).unref?.());

export function createServiceClient({ fetch = globalThis.fetch, sleep = systemSleep, timeoutMs = 120_000 } = {}) {
  // The one place that sends. Gives { answer, stop, timer } or { failed }.
  async function reach({ url, method, headers, body = undefined, follow = false, ms = timeoutMs }) {
    const stop = new AbortController();
    const timer = setTimeout(() => stop.abort(), ms);
    timer.unref?.();
    try {
      // The key never follows a redirect: only a file fetched without it may.
      const answer = await fetch(url, { method, headers, body, signal: stop.signal, redirect: follow ? "follow" : "error" });
      return { answer, stop, timer };
    } catch (error) {
      clearTimeout(timer);
      return { failed: stop.signal.aborted ? "It did not answer in time." : `It could not be reached (${short(error?.cause?.code ?? error?.message ?? error, 80)}).` };
    }
  }

  // One request; gives { ok, known, status, json?, bytes?, type?, message? }.
  async function send({ url, method = "GET", headers = {}, body = undefined, want = "json", follow = false }) {
    const reached = await reach({ url, method, headers, body, follow });
    if (reached.failed) return { ok: false, known: false, message: reached.failed };
    const { answer, stop, timer } = reached;
    try {
      const type = String(answer.headers.get("content-type") ?? "");
      const buffer = Buffer.from(await answer.arrayBuffer());
      clearTimeout(timer);
      if (!answer.ok) {
        let said = buffer.toString("utf8", 0, Math.min(buffer.length, 2000));
        try {
          const json = JSON.parse(said);
          said = json?.detail?.message ?? json?.detail?.[0]?.msg ?? json?.message ?? json?.error?.message ?? json?.detail ?? said;
        } catch {
          // Not JSON: its words as they came.
        }
        return { ok: false, known: true, status: answer.status, message: `It answered ${answer.status}: ${short(typeof said === "string" ? said : JSON.stringify(said), 240)}` };
      }
      if (want === "file") {
        if (buffer.length === 0) return { ok: false, known: true, status: answer.status, message: "It answered with an empty file." };
        if (buffer.length > MOST_FILE) return { ok: false, known: true, status: answer.status, final: true, message: "The file was larger than 500 MB, so it was not kept." };
        return { ok: true, known: true, status: answer.status, bytes: buffer, type };
      }
      if (buffer.length > MOST_JSON) return { ok: false, known: true, status: answer.status, message: "Its answer was too large to read." };
      try {
        return { ok: true, known: true, status: answer.status, json: JSON.parse(buffer.toString("utf8")) };
      } catch {
        return { ok: false, known: true, status: answer.status, message: "Its answer was not the JSON its description says." };
      }
    } catch (error) {
      clearTimeout(timer);
      return { ok: false, known: false, message: stop.signal.aborted ? "Its answer did not arrive in time." : `Its answer was cut short (${short(error?.message ?? error, 80)}).` };
    }
  }

  const urlOf = (host, path, query = null) => {
    const url = new URL(`https://${host}${path}`);
    if (url.host !== host) throw new Error("Not the service's host.");
    for (const [key, value] of Object.entries(query ?? {})) url.searchParams.set(key, String(value));
    return url.toString();
  };
  const keyHeaders = (description, key) => ({ [description.key.header]: `${description.key.prefix ?? ""}${key.reveal()}` });
  const call = (description, key, { method, path, query = null, body = undefined, want = "json" }) =>
    send({ url: urlOf(description.host, path, query), method, headers: { ...keyHeaders(description, key), ...(body !== undefined ? { "content-type": "application/json" } : {}), accept: want === "file" ? "*/*" : "application/json" }, body: body === undefined ? undefined : JSON.stringify(body), want });

  // A result file at an address the host gave: with the key only on its own host.
  function download(description, key, address) {
    let url;
    try {
      url = new URL(String(address));
    } catch {
      return { ok: false, known: true, final: true, message: "The service gave no address the app can fetch its file from." };
    }
    if (url.protocol !== "https:") return { ok: false, known: true, final: true, message: "The service's file was not on an HTTPS address, so it was not fetched." };
    const own = url.host === description.host;
    return send({ url: url.toString(), headers: own ? keyHeaders(description, key) : {}, want: "file", follow: !own });
  }

  // The file of a job that is done. It is made and paid for, so a fetch that
  // fails is tried again (D362): only the file is asked for, never the make.
  async function fetchMade(description, key, address, { stopped, onState }) {
    let file = await download(description, key, address);
    for (const wait of FILE_WAITS) {
      if (file.ok || file.final || stopped()) break;
      onState("made, fetching its file again");
      await sleep(wait * 1000);
      if (stopped()) break;
      file = await download(description, key, address);
    }
    return file;
  }

  // One make: every take, one after the other. Gives { ok, files } or
  // { ok: false, known, message, files } with the takes made before it broke.
  async function make(description, made, values, key, { stopped = () => false, onState = () => {}, onJob = () => {} } = {}) {
    const files = [];
    const takes = takesOf(made, values);
    for (let take = 1; take <= takes; take += 1) {
      if (stopped()) return { ok: false, known: true, message: "Stopped before the rest was asked for.", files };
      onState(takes > 1 ? `take ${take} of ${takes}` : "asked");
      const request = requestOf(made, values);
      if (made.result.reply === "file") {
        const answer = await call(description, key, { ...request, want: "file" });
        if (!answer.ok) return { ...answer, files };
        files.push({ bytes: answer.bytes, type: answer.type });
        continue;
      }
      // A job: start it, check it until it is done, then fetch its file.
      const job = made.result.job;
      const started = await call(description, key, request);
      if (!started.ok) return { ...started, files };
      const id = valueAt(started.json, job.id);
      if (typeof id !== "string" && typeof id !== "number") return { ok: false, known: true, message: "The service did not say which job it started.", files };
      onJob(String(id));
      const path = job.check.path.replace("{id}", encodeURIComponent(String(id)));
      let waited = 0;
      let state = null;
      let last = null;
      for (;;) {
        if (stopped()) return { ok: false, known: false, message: "Stopped while the service was still making it: whether it was made or charged is not known.", files };
        await sleep(job.every * 1000);
        waited += job.every;
        const checked = await call(description, key, { method: "GET", path });
        if (checked.ok) {
          last = checked.json;
          state = String(valueAt(last, job.state) ?? "");
          onState(`working (${state.toLowerCase() || "waiting"})`);
          if (job.done.includes(state)) break;
          if (job.failed.includes(state)) return { ok: false, known: true, message: `The service said the job ${state.toLowerCase()}.`, files };
        }
        if (waited >= job.most) return { ok: false, known: false, message: `It was not done in ${Math.round(job.most / 60)} minutes: whether it was made or charged is not known.`, files };
      }
      const file = await fetchMade(description, key, valueAt(last, job.file), { stopped, onState });
      if (!file.ok) return { ok: false, known: true, made: true, message: `The service made it (its job ${short(id, 80)}), but the file could not be fetched, so it may have been charged. ${file.message}`, files };
      files.push({ bytes: file.bytes, type: file.type });
    }
    return { ok: true, files };
  }

  // Credits left, where the service tells them: { ok, left, limit?, plan?, resets?, extend? }.
  async function credits(description, key) {
    if (!description.credits) return { ok: false, unknown: true };
    if (description.credits.helper === "elevenlabs") {
      const answer = await call(description, key, { method: "GET", path: "/v1/user/subscription" });
      if (!answer.ok) return answer;
      const sub = answer.json ?? {};
      const limit = Number(sub.character_limit);
      const used = Number(sub.character_count);
      if (!Number.isFinite(limit) || !Number.isFinite(used)) return { ok: false, known: true, message: "Its answer did not say the credits." };
      return { ok: true, left: Math.max(0, limit - used), limit, plan: typeof sub.tier === "string" ? sub.tier : null, resets: Number.isFinite(sub.next_character_count_reset_unix) ? new Date(sub.next_character_count_reset_unix * 1000).toISOString() : null, extend: sub.can_extend_character_limit === true };
    }
    const answer = await call(description, key, { method: "GET", path: description.credits.path });
    if (!answer.ok) return answer;
    const left = Number(valueAt(answer.json, description.credits.left));
    return Number.isFinite(left) ? { ok: true, left } : { ok: false, known: true, message: "Its answer did not say the credits where its description says." };
  }

  // The lists a helper gives: ElevenLabs' voices and speech models.
  async function choices(description, key) {
    if (description.helper !== "elevenlabs") return { ok: true, choices: {} };
    const voices = await call(description, key, { method: "GET", path: "/v2/voices", query: { page_size: 100 } });
    if (!voices.ok) return voices;
    const models = await call(description, key, { method: "GET", path: "/v1/models" });
    if (!models.ok) return models;
    const voiceList = (voices.json?.voices ?? []).filter((one) => typeof one?.voice_id === "string").slice(0, 100).map((one) => ({ id: one.voice_id, name: short(one.name ?? one.voice_id, 60) }));
    const modelList = (Array.isArray(models.json) ? models.json : []).filter((one) => typeof one?.model_id === "string" && one.can_do_text_to_speech === true).slice(0, 30).map((one) => ({ id: one.model_id, name: short(one.name ?? one.model_id, 60) }));
    return { ok: true, choices: { voices: voiceList, models: modelList } };
  }

  // A program at an https address (D266): one message of the Model Context
  // Protocol, over HTTP as its "streamable HTTP" transport says. Only to the
  // program's own public host, over HTTPS, never following a redirect; its
  // key, where it has one, only in the one header it named. Gives
  // { ok, known, status, messages, sessionId } where messages are what came
  // back, up to the answer to this message.
  async function mcpExchange({ url, message, sessionId = null, protocol = null, key = null, keyHeader = "Authorization", keyPrefix = "Bearer ", ms = timeoutMs }) {
    let address;
    try {
      address = new URL(String(url));
    } catch {
      return { ok: false, known: true, messages: [], message: "That is not an address." };
    }
    if (address.protocol !== "https:" || !goodHost(address.host) || address.username || address.password) return { ok: false, known: true, messages: [], message: "A program is reached only at an https address with a public name." };
    const headers = { "content-type": "application/json", accept: "application/json, text/event-stream" };
    if (sessionId) headers["mcp-session-id"] = sessionId;
    if (protocol) headers["mcp-protocol-version"] = protocol;
    if (key) headers[keyHeader] = `${keyPrefix}${key.reveal()}`;
    const reached = await reach({ url: address.toString(), method: "POST", headers, body: JSON.stringify(message), ms });
    if (reached.failed) return { ok: false, known: false, messages: [], message: reached.failed };
    const { answer, stop, timer } = reached;
    const session = answer.headers.get("mcp-session-id") ?? sessionId;
    const messages = [];
    try {
      if (answer.status === 202) return { ok: true, known: true, status: 202, messages, sessionId: session };
      if (!answer.ok) {
        const said = short(Buffer.from(await answer.arrayBuffer()).toString("utf8", 0, 2000), 240);
        return { ok: false, known: true, status: answer.status, messages, sessionId: session, message: `It answered ${answer.status}${said ? `: ${said}` : ""}` };
      }
      const type = String(answer.headers.get("content-type") ?? "");
      const wanted = message.id;
      if (type.includes("text/event-stream")) {
        // Events until the answer to this message has come.
        const reader = answer.body.getReader();
        const decoder = new TextDecoder();
        let buffer = "";
        let size = 0;
        let done = false;
        while (!done) {
          const { value, done: ended } = await reader.read();
          if (ended) break;
          size += value.length;
          if (size > MOST_JSON * 10) return { ok: false, known: true, status: answer.status, messages, sessionId: session, message: "Its answer was too large to read." };
          buffer += decoder.decode(value, { stream: true }).replace(/\r\n/g, "\n");
          let at;
          while ((at = buffer.indexOf("\n\n")) >= 0) {
            const event = buffer.slice(0, at);
            buffer = buffer.slice(at + 2);
            const data = event.split("\n").filter((line) => line.startsWith("data:")).map((line) => line.slice(5).replace(/^ /, "")).join("\n");
            if (data === "") continue;
            try {
              const one = JSON.parse(data);
              messages.push(one);
              if (one && one.id === wanted && (one.result !== undefined || one.error !== undefined)) done = true;
            } catch {
              // Not a message.
            }
          }
        }
        stop.abort();
        clearTimeout(timer);
        return { ok: true, known: true, status: answer.status, messages, sessionId: session };
      }
      const buffer = Buffer.from(await answer.arrayBuffer());
      clearTimeout(timer);
      if (buffer.length > MOST_JSON * 10) return { ok: false, known: true, status: answer.status, messages, sessionId: session, message: "Its answer was too large to read." };
      const parsed = JSON.parse(buffer.toString("utf8"));
      messages.push(...(Array.isArray(parsed) ? parsed : [parsed]));
      return { ok: true, known: true, status: answer.status, messages, sessionId: session };
    } catch (error) {
      clearTimeout(timer);
      return { ok: false, known: false, messages, sessionId: session, message: stop.signal.aborted ? "Its answer did not arrive in time." : `Its answer was cut short (${short(error?.message ?? error, 80)}).` };
    }
  }

  // The end of a session at an https program, said once; its answer does not matter.
  async function mcpEnd({ url, sessionId, key = null, keyHeader = "Authorization", keyPrefix = "Bearer " }) {
    if (!sessionId) return;
    try {
      const address = new URL(String(url));
      if (address.protocol !== "https:" || !goodHost(address.host)) return;
      const reached = await reach({ url: address.toString(), method: "DELETE", headers: { "mcp-session-id": sessionId, ...(key ? { [keyHeader]: `${keyPrefix}${key.reveal()}` } : {}) }, ms: 10_000 });
      if (reached.timer) clearTimeout(reached.timer);
    } catch {
      // Gone already.
    }
  }

  return { make, credits, choices, download, mcpExchange, mcpEnd };
}
