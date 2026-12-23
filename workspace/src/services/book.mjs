// The person's services (H6, Services): websites shown in a project's tab,
// and APIs added from a checked description. No Electron here: the shell
// gives `envKey`, `protect` and `fetch`, and the tests give their own.
//
// What holds:
//
//   - A key is read from this computer's environment only on the person's
//     press, by the one name the description gives, or pasted by the person;
//     it goes straight into the vault and is never returned, logged, shown to
//     the page or an AI, or written into a record.
//   - A make is sent only after the person's yes on a card that showed its
//     cost (or said that the cost is not known), and it is refused before
//     anything is sent when the estimate is more than the credits left.
//   - Nothing is sent again by itself. A make whose end is not known says so,
//     and is kept as not known.
//   - What a service made is kept in this app's own folder and filed in the
//     chat's Files & media, marked as made by that service.

import { mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { InputError, line } from "../domain/validate.mjs";
import { detectMedia } from "../domain/media.mjs";
import { isId, newId } from "../store/ids.mjs";
import { Secret } from "../auth/secret.mjs";
import { LIST, checkDescription, checkValues, estimateOf, goodHost, unitsOf } from "./describe.mjs";
import { createServiceClient } from "./client.mjs";
import { createKeyVault } from "./vault.mjs";

const short = (text, max = 80) => {
  const one = String(text ?? "").replace(/\s+/g, " ").trim();
  return one.length > max ? `${one.slice(0, max - 1)}\u{2026}` : one;
};
const q = (text) => `\u{201c}${short(text, 60)}\u{201d}`;
const parse = (json, fallback) => {
  try {
    return json ? JSON.parse(json) : fallback;
  } catch {
    return fallback;
  }
};
const EXTENSIONS = {
  "audio/mpeg": "mp3",
  "audio/mp3": "mp3",
  "audio/wav": "wav",
  "audio/x-wav": "wav",
  "audio/ogg": "ogg",
  "audio/flac": "flac",
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/webp": "webp",
  "video/mp4": "mp4",
  "model/gltf-binary": "glb",
  "model/gltf+json": "gltf",
};
const DEFAULT_EXTENSION = { audio: "mp3", image: "png", video: "mp4", "3d model": "glb", file: "bin" };
const FREE_TIERS = new Set(["free"]);

export function createServiceBook({ db, records, dir, envKey = () => undefined, protect = null, fetch = globalThis.fetch, sleep, trial = false, log = () => {} }) {
  const vault = createKeyVault({ dir: join(dir, "keys"), protect });
  const client = createServiceClient({ fetch, ...(sleep ? { sleep } : {}) });
  const filesDir = join(dir, "files");
  const ready = () => db.version >= 13;

  const rowOf = (id) => (isId(id, "svc") ? (db.get("SELECT * FROM services WHERE id = ? AND removed_at IS NULL", id) ?? null) : null);
  const need = (id) => {
    const row = rowOf(id);
    if (!row) throw new InputError("There is no such service.");
    return row;
  };
  const descriptionOf = (row) => parse(row.description_json, null);
  const statusOf = (row) => parse(row.status_json, {}) ?? {};
  const all = (kind = null) => (ready() ? db.all(`SELECT * FROM services WHERE removed_at IS NULL${kind ? " AND kind = ?" : ""} ORDER BY created_at, rowid`, ...(kind ? [kind] : [])) : []);

  // ---- adding and removing -------------------------------------------------------------------
  function addFromList({ listId }) {
    const entry = Object.hasOwn(LIST, listId) ? LIST[listId] : null;
    if (!entry) throw new InputError("That service is not on Conclavier's list.");
    if (all("api").some((row) => row.list_id === listId)) throw new InputError(`${entry.name} is in Services already.`);
    const checked = checkDescription(entry, { fromList: true });
    if (!checked.ok) throw new Error(`Conclavier's own description of ${entry.name} does not hold: ${checked.why}`);
    return insertApi({ description: checked.description, listId, docs: null });
  }

  // A description someone wrote: the person on the Add sheet, or the lead from
  // a service's documentation, which the person said yes to on a card.
  function addDescribed({ description, docs = null }) {
    const checked = checkDescription(description);
    if (!checked.ok) throw new InputError(checked.why);
    if (Object.values(LIST).some((entry) => entry.host === checked.description.host)) throw new InputError(`${checked.description.host} is on Conclavier's own list: add it from there.`);
    if (all("api").some((row) => row.host === checked.description.host)) throw new InputError(`A service on ${checked.description.host} is in Services already.`);
    const page = docs === null ? null : websiteAddress(docs, "The documentation's address");
    return insertApi({ description: checked.description, listId: null, docs: page?.address ?? null });
  }

  function insertApi({ description, listId, docs }) {
    const id = newId("svc");
    const at = records.iso();
    records.tx(() => {
      records.insert("services", { id, kind: "api", name: description.name, address: null, host: description.host, list_id: listId, description_json: JSON.stringify(description), docs, key_source: null, status_json: null, rates_json: null, created_at: at, updated_at: at, removed_at: null });
      records.event({ type: "service.added", subjectId: id, summary: `${description.name} was added to Services${listId ? " from Conclavier's list" : ", from a description that was checked"}. It sends only to ${description.host}, and only when you say yes to a make.`, data: { host: description.host, list: listId } });
    });
    return { id };
  }

  function websiteAddress(value, field = "The address") {
    const text = line(value, { field, max: 500 });
    let url;
    try {
      url = new URL(/^https?:\/\//i.test(text) ? text : `https://${text}`);
    } catch {
      throw new InputError(`${field} is not a web address.`);
    }
    if (url.protocol !== "https:" || url.username || url.password || url.port || !goodHost(url.hostname)) throw new InputError(`${field} must be a public HTTPS address, such as https://studio.example.com.`);
    url.hash = "";
    return { address: url.toString(), host: url.hostname };
  }

  // A website's own name from its host: studio.tripo3d.ai is Tripo3d, not
  // Studio; www.bbc.co.uk is Bbc.
  function siteName(host) {
    const labels = host.split(".");
    let at = labels.length >= 2 ? labels.length - 2 : 0;
    if (at > 0 && labels[at].length <= 3 && labels.length >= 3) at -= 1;
    return labels[at].replace(/^./, (one) => one.toUpperCase());
  }

  function addWebsite({ name = null, address, projectId = null }) {
    const page = websiteAddress(address);
    const label = name ? line(name, { field: "The name", max: 60 }) : siteName(page.host);
    const project = projectId === null ? null : records.byId("projects", projectId);
    if (projectId !== null && (!project || project.origin !== "local" || project.archived_at)) throw new InputError("There is no such project.");
    const existing = all("website").find((row) => row.host === page.host);
    // Adding what is there already changes nothing, and says so.
    if (existing && !project) throw new InputError(`${existing.name} (${page.host}) is in Services already.`);
    if (existing && db.get("SELECT 1 AS x FROM service_tabs WHERE service_id = ? AND project_id = ?", existing.id, project.id)) throw new InputError(`${existing.name} is a tab of ${project.name} already.`);
    const id = existing?.id ?? newId("svc");
    const at = records.iso();
    records.tx(() => {
      if (!existing) {
        records.insert("services", { id, kind: "website", name: label, address: page.address, host: page.host, list_id: null, description_json: null, docs: null, key_source: null, status_json: null, rates_json: null, created_at: at, updated_at: at, removed_at: null });
        records.event({ type: "service.added", subjectId: id, summary: `The website ${label} (${page.host}) was added to Services. You sign in to it in its own tab; the app keeps no password of it.`, data: { host: page.host } });
      }
      if (project && !db.get("SELECT 1 AS x FROM service_tabs WHERE service_id = ? AND project_id = ?", id, project.id)) {
        records.insert("service_tabs", { service_id: id, project_id: project.id, created_at: at });
        records.event({ type: "service.tab_added", projectId: project.id, subjectId: id, summary: `${existing?.name ?? label} is a tab of ${project.name} now.` });
      }
    });
    return { id, existed: Boolean(existing) };
  }

  function setTab({ serviceId, projectId, on }) {
    const row = need(serviceId);
    if (row.kind !== "website") throw new InputError("Only a website is a tab.");
    const project = records.byId("projects", projectId);
    if (!project || project.origin !== "local") throw new InputError("There is no such project.");
    const has = Boolean(db.get("SELECT 1 AS x FROM service_tabs WHERE service_id = ? AND project_id = ?", row.id, project.id));
    if (has === on) return { changed: false };
    records.tx(() => {
      if (on) records.insert("service_tabs", { service_id: row.id, project_id: project.id, created_at: records.iso() });
      else db.run("DELETE FROM service_tabs WHERE service_id = ? AND project_id = ?", row.id, project.id);
      records.event({ type: on ? "service.tab_added" : "service.tab_removed", projectId: project.id, subjectId: row.id, summary: on ? `${row.name} is a tab of ${project.name} now.` : `${row.name} is no longer a tab of ${project.name}.` });
    });
    return { changed: true };
  }

  // Removed from Services, with its key: what it made stays in Files & media.
  function remove({ id }) {
    const row = need(id);
    vault.remove(row.id);
    records.tx(() => {
      records.update("services", row.id, { removed_at: records.iso(), key_source: null, updated_at: records.iso() });
      db.run("DELETE FROM service_tabs WHERE service_id = ?", row.id);
      records.event({ type: "service.removed", subjectId: row.id, summary: `${row.name} was removed from Services${row.kind === "api" ? ", and its key forgotten on this computer" : ""}. What it made stays in Files & media.` });
    });
    return { ok: true };
  }

  // ---- the key ------------------------------------------------------------------------------
  function useComputerKey({ id }) {
    const row = need(id);
    const name = descriptionOf(row)?.keyVar;
    if (!name) throw new InputError(`${row.name}'s description names no key on this computer: paste it instead.`);
    const value = envKey(name);
    if (typeof value !== "string" || value.trim() === "") return { ok: false, code: "no_key", message: `There is no ${name} on this computer for your account.` };
    return keep(row, new Secret(value.trim()), "computer", `the key ${name} already on this computer`);
  }

  function pasteKey({ id, key }) {
    const row = need(id);
    if (row.kind !== "api") throw new InputError("Only an API has a key.");
    if (typeof key !== "string" || key.trim() === "" || key.length > 2000 || /\s/.test(key.trim())) throw new InputError("Paste the key alone.");
    return keep(row, new Secret(key.trim()), "pasted", "a key you pasted");
  }

  function keep(row, secret, source, words) {
    const kept = vault.keep(row.id, secret);
    if (!kept.ok) return { ok: false, code: "no_protection", message: kept.message };
    records.tx(() => {
      records.update("services", row.id, { key_source: source, updated_at: records.iso() });
      records.event({ type: "service.key_kept", subjectId: row.id, summary: `${row.name} keeps ${words}, encrypted by Windows for your account, sent only to ${row.host}.` });
    });
    return { ok: true };
  }

  function removeKey({ id }) {
    const row = need(id);
    vault.remove(row.id);
    records.tx(() => {
      records.update("services", row.id, { key_source: null, updated_at: records.iso() });
      records.event({ type: "service.key_removed", subjectId: row.id, summary: `${row.name}'s key was forgotten on this computer.` });
    });
    return { ok: true };
  }

  const keyOf = (row) => (row.key_source ? vault.read(row.id) : null);

  // ---- checking -------------------------------------------------------------------------------
  // On the person's press, or before a make: credits, plan and the helper's lists.
  async function check({ id }) {
    const row = need(id);
    if (row.kind !== "api") throw new InputError("A website is checked by opening it.");
    const key = keyOf(row);
    if (!key) return { ok: false, code: "no_key", message: `${row.name} has no key yet.` };
    const description = descriptionOf(row);
    const credits = await client.credits(description, key);
    const choices = await client.choices(description, key);
    const before = statusOf(row);
    const status = {
      checkedAt: records.iso(),
      ok: (credits.ok || credits.unknown === true) && choices.ok,
      message: !choices.ok ? choices.message : credits.ok || credits.unknown ? null : credits.message,
      credits: credits.ok ? { left: credits.left, limit: credits.limit ?? null, plan: credits.plan ?? null, resets: credits.resets ?? null, extend: credits.extend ?? null } : credits.unknown ? null : (before.credits ?? null),
      creditsAt: credits.ok ? records.iso() : (before.creditsAt ?? null),
      choices: choices.ok ? choices.choices : (before.choices ?? {}),
    };
    records.tx(() => {
      records.update("services", row.id, { status_json: JSON.stringify(status), updated_at: records.iso() });
      records.event({ type: "service.checked", subjectId: row.id, summary: status.ok ? `${row.name} answered${credits.ok ? `: ${credits.left.toLocaleString("en-US")} credits left${credits.plan ? `, plan ${credits.plan}` : ""}` : ""}.` : `${row.name} was checked: ${status.message}`, data: { ok: status.ok } });
    });
    return { ok: status.ok, message: status.message };
  }

  // ---- making ---------------------------------------------------------------------------------
  // What a make would be, checked: for the card, and again before sending.
  function prepare({ serviceId, makeId, values }) {
    const row = rowOf(serviceId);
    if (!row || row.kind !== "api") return { ok: false, why: "There is no such service in Services." };
    const description = descriptionOf(row);
    const made = description.makes.find((one) => one.id === makeId);
    if (!made) return { ok: false, why: `${row.name} makes no ${String(makeId).slice(0, 40)}: it makes ${description.makes.map((one) => one.id).join(", ")}.` };
    const status = statusOf(row);
    const checked = checkValues(made, values, status.choices ?? {});
    if (!checked.ok) return { ok: false, why: checked.why };
    const learned = parse(row.rates_json, {})?.[made.id];
    const estimate = estimateOf(made, checked.values, Number.isFinite(learned) ? learned : null);
    const left = status.credits?.left ?? null;
    const plan = status.credits?.plan ?? null;
    return { ok: true, row, description, made, values: checked.values, estimate, left, plan, free: plan !== null && FREE_TIERS.has(String(plan).toLowerCase()), keyed: Boolean(row.key_source) };
  }

  // The card's words for a make: what it is, and what it costs.
  function cardOf(prepared) {
    const { row, made, values, estimate, left } = prepared;
    const fields = Object.entries(made.fields).filter(([name]) => values[name] !== undefined).map(([name, field]) => {
      const value = values[name];
      const choice = field.from ? (statusOf(row).choices?.[field.from] ?? []).find((one) => one.id === value)?.name : null;
      return { name: field.words ?? name.replace(/_/g, " "), value: choice ?? (typeof value === "boolean" ? (value ? "yes" : "no") : String(value)), long: field.type === "text" };
    });
    return { service: row.name, serviceId: row.id, make: made.id, words: made.words, kind: made.kind, fields, estimate, left, keyed: Boolean(row.key_source), free: prepared.free };
  }

  // One make, after the person's yes. Gives { ok, known, message, assets, took }.
  async function make({ serviceId, makeId, values, conversationId, by, stopped = () => false, onState = () => {} }) {
    // A try of an upgrade (D301) sends nothing to a service.
    if (trial) return { ok: false, known: true, sent: false, message: "Nothing is made while you try an upgrade, so nothing can cost money.", assets: [] };
    const prepared = prepare({ serviceId, makeId, values });
    if (!prepared.ok) return { ok: false, known: true, sent: false, message: prepared.why, assets: [] };
    const { row, description, made } = prepared;
    const key = keyOf(row);
    if (!key) return { ok: false, known: true, sent: false, message: `${row.name} has no key yet: add it in Services.`, assets: [] };
    // Credits before, where the service tells them; the estimate against them.
    let before = null;
    if (description.credits) {
      const credits = await client.credits(description, key);
      if (credits.ok) before = credits.left;
    }
    if (prepared.estimate !== null && before !== null && prepared.estimate > before) {
      return { ok: false, known: true, sent: false, message: `It would take about ${prepared.estimate.toLocaleString("en-US")} credits and ${row.name} has ${before.toLocaleString("en-US")} left, so nothing was sent.`, assets: [] };
    }
    const conversation = records.byId("conversations", conversationId);
    const jobs = [];
    // On record as soon as it has started: what the app loses after that can
    // still be found at the service (D362).
    const onJob = (job) => {
      jobs.push(short(job, 200));
      records.tx(() => records.event({ type: "service.job_started", projectId: conversation?.project_id ?? null, conversationId: conversation?.id ?? null, subjectId: row.id, summary: `${row.name} started making ${made.words} for ${by}, as its job ${short(job, 80)}.`, data: { make: made.id, job: short(job, 200) } }));
    };
    const result = await client.make(description, made, prepared.values, key, { stopped, onState, onJob });
    const assets = result.files.map((file, index) => keepFile({ row, made, values: prepared.values, file, take: index + 1, takes: result.files.length, conversation }));
    // What it really took, where the service tells it: kept to estimate the next one.
    let took = null;
    if (description.credits && before !== null) {
      const credits = await client.credits(description, key);
      if (credits.ok) {
        took = Math.max(0, before - credits.left);
        const units = unitsOf(made, prepared.values);
        const status = { ...statusOf(row), credits: { ...(statusOf(row).credits ?? {}), left: credits.left, limit: credits.limit ?? statusOf(row).credits?.limit ?? null, plan: credits.plan ?? statusOf(row).credits?.plan ?? null, resets: credits.resets ?? statusOf(row).credits?.resets ?? null }, creditsAt: records.iso() };
        const rates = parse(row.rates_json, {}) ?? {};
        if (result.ok && units > 0 && took > 0) rates[made.id] = Math.round((took / units) * 1000) / 1000;
        records.tx(() => records.update("services", row.id, { status_json: JSON.stringify(status), rates_json: JSON.stringify(rates), updated_at: records.iso() }));
      }
    }
    records.tx(() =>
      records.event({
        type: result.ok ? "service.made" : "service.make_ended",
        projectId: conversation?.project_id ?? null,
        conversationId: conversation?.id ?? null,
        subjectId: row.id,
        summary: result.ok
          ? `${row.name} made ${made.words}${assets.length > 1 ? ` (${assets.length} takes)` : ""} for ${by}${took !== null ? `; it took ${took.toLocaleString("en-US")} credits` : ""}.`
          : `${row.name}: ${result.message}${assets.length ? ` ${assets.length} take(s) were made before that and kept.` : ""}`,
        data: { make: made.id, takes: assets.length, took, known: result.known !== false, ...(jobs.length > 0 ? { jobs } : {}), ...(result.made ? { fileNotFetched: true } : {}) },
      }),
    );
    return { ok: result.ok, known: result.known !== false, sent: true, ...(result.made ? { made: true } : {}), message: result.ok ? null : result.message, assets, took };
  }

  function keepFile({ row, made, values, file, take, takes, conversation }) {
    const type = String(file.type ?? "").split(";")[0].trim().toLowerCase();
    const extension = EXTENSIONS[type] ?? DEFAULT_EXTENSION[made.kind] ?? "bin";
    const id = newId("ast");
    mkdirSync(filesDir, { recursive: true });
    const path = join(filesDir, `${id}.${extension}`);
    writeFileSync(path, file.bytes);
    const about = Object.entries(made.fields).find(([name, field]) => field.type === "text" && typeof values[name] === "string");
    const title = short(about ? values[about[0]] : made.words, 48).replace(/[\\/:*?"<>|]/g, "");
    const name = `${title}${takes > 1 ? ` (take ${take})` : ""}.${extension}`;
    const media = detectMedia(name, file.bytes.subarray(0, 64));
    const at = records.iso();
    records.tx(() => {
      records.insert("assets", {
        id,
        project_id: conversation?.project_id ?? null,
        conversation_id: conversation?.id ?? null,
        kind: "artifact",
        display_name: name,
        description: `Made by ${row.name}: ${made.words}.`,
        storage: "managed",
        path,
        media_kind: media.mediaKind,
        mime: media.mime,
        size_bytes: file.bytes.length,
        sha256: createHash("sha256").update(file.bytes).digest("hex"),
        file_mtime_ms: Date.now(),
        status: "available",
        status_checked_at: at,
        source_model: `${row.name} \u{b7} ${made.id}`,
        origin: "provider",
        created_at: at,
        updated_at: at,
      });
    });
    return id;
  }

  // A file downloaded in a website's tab, kept in this app's folder (sites.mjs).
  const downloadsDir = join(dir, "downloads");
  function keepDownload({ serviceId, projectId, path, name }) {
    const row = need(serviceId);
    if (!String(path).startsWith(downloadsDir)) throw new Error("Not a download of a website.");
    const project = projectId ? records.byId("projects", projectId) : null;
    if (!project) throw new InputError("A download is kept in the project whose tab it came from.");
    const size = statSync(path).size;
    const head = readFileSync(path).subarray(0, 64);
    const bytes = readFileSync(path);
    const shown = short(String(name ?? "download").replace(/[\\/:*?"<>|]/g, ""), 120) || "download";
    const media = detectMedia(shown, head);
    const id = newId("ast");
    const at = records.iso();
    records.tx(() => {
      records.insert("assets", { id, project_id: project.id, conversation_id: null, kind: "artifact", display_name: shown, description: `Downloaded in the ${row.name} tab.`, storage: "managed", path, media_kind: media.mediaKind, mime: media.mime, size_bytes: size, sha256: createHash("sha256").update(bytes).digest("hex"), file_mtime_ms: Date.now(), status: "available", status_checked_at: at, source_model: `${row.name} \u{b7} website`, origin: "provider", created_at: at, updated_at: at });
      records.event({ type: "service.downloaded", projectId: project.id, subjectId: id, summary: `Downloaded ${q(shown)} in the ${row.name} tab: kept in ${project.name}, Files & media.`, data: { size } });
    });
    return { id, name: shown, size, project: project.name };
  }

  // ---- for the shell and the page -------------------------------------------------------------
  // A file a service made, or a website's tab downloaded, kept in this app's own folder.
  const ownsFile = (asset) => asset?.storage === "managed" && asset.origin === "provider" && typeof asset.path === "string" && (asset.path.startsWith(filesDir) || asset.path.startsWith(downloadsDir));

  function viewOf(row) {
    const status = statusOf(row);
    const description = descriptionOf(row);
    const tabs = db.all("SELECT p.id, p.name FROM service_tabs t JOIN projects p ON p.id = t.project_id WHERE t.service_id = ? ORDER BY p.position, p.created_at", row.id);
    const made = db.get("SELECT COUNT(*) AS n FROM assets WHERE origin = 'provider' AND source_model LIKE ?", `${row.name} \u{b7} %`)?.n ?? 0;
    return {
      id: row.id,
      kind: row.kind,
      name: row.name,
      host: row.host,
      address: row.address,
      fromList: row.list_id !== null,
      docs: row.docs,
      key: row.kind === "api" ? { kept: Boolean(row.key_source) && vault.has(row.id), source: row.key_source, computerName: description?.keyVar ?? null, protectable: vault.usable() } : null,
      checkedAt: status.checkedAt ?? null,
      checkOk: status.ok ?? null,
      checkMessage: status.message ?? null,
      credits: status.credits ?? null,
      creditsAt: status.creditsAt ?? null,
      makes: description ? description.makes.map((one) => ({ id: one.id, words: one.words, kind: one.kind, cost: one.cost === undefined || one.cost === null ? null : typeof one.cost === "number" ? `${one.cost} credits` : one.cost.per ? `about ${parse(row.rates_json, {})?.[one.id] ?? one.cost.rate} per ${one.cost.per === "text" ? "character" : one.cost.per === "seconds" ? "second" : one.cost.per}` : `about ${one.cost.rate}` })) : [],
      voices: status.choices?.voices?.length ?? null,
      tabs,
      made,
      addedAt: row.created_at,
    };
  }

  function page() {
    if (!ready()) return { apis: [], websites: [], list: [] };
    const rows = all();
    const listed = new Set(rows.map((row) => row.list_id).filter(Boolean));
    return {
      apis: rows.filter((row) => row.kind === "api").map(viewOf),
      websites: rows.filter((row) => row.kind === "website").map(viewOf),
      list: Object.entries(LIST).map(([id, entry]) => ({ id, name: entry.name, host: entry.host, makes: entry.makes.map((one) => one.words), added: listed.has(id), computerKey: entry.keyVar })),
      protectable: vault.usable(),
    };
  }

  // A project's website tabs.
  const tabsOf = (projectId) => (ready() && projectId ? db.all("SELECT s.id, s.name, s.host, s.address FROM service_tabs t JOIN services s ON s.id = t.service_id WHERE t.project_id = ? AND s.removed_at IS NULL ORDER BY t.created_at", projectId) : []);
  const website = (id) => {
    const row = rowOf(id);
    return row && row.kind === "website" ? row : null;
  };

  // What an AI is told: the APIs with a key, what each makes and its fields.
  function forAi() {
    return all("api")
      .filter((row) => row.key_source)
      .map((row) => {
        const description = descriptionOf(row);
        const status = statusOf(row);
        return {
          id: row.id,
          name: row.name,
          credits: status.credits?.left ?? null,
          makes: description.makes.map((made) => ({
            id: made.id,
            words: made.words,
            fields: Object.entries(made.fields).map(([name, field]) => {
              const choices = field.from ? (status.choices?.[field.from] ?? []).slice(0, 30).map((one) => `${one.id} (${one.name})`) : field.of;
              const range = field.type === "number" ? ` ${field.min} to ${field.max}` : field.type === "text" ? ` up to ${field.max} characters` : "";
              return `${name}: ${field.type}${range}${choices ? `, one of ${choices.join(", ") || "(press Check in Services first)"}` : ""}${field.optional ? ", optional" : ""}`;
            }),
          })),
        };
      });
  }

  return { keepDownload, page, viewOf, addFromList, addDescribed, addWebsite, setTab, remove, useComputerKey, pasteKey, removeKey, check, prepare, cardOf, make, ownsFile, tabsOf, website, forAi, rowOf, filesDir };
}
