// Conclavier upgrading itself (H7, D300, D301), on screen: the card that ends
// a run in Conclavier's own project (in place of Bring in), the Try dialog,
// what the top of the window says (a try, a version ready, one that went
// back), and Settings, Your Conclavier. Built from design/h7-self-upgrade.
//
// The page names a run or an upgrade, never a path or a commit to bring in.
// Try it, Approve, Restart and Undo are presses of the pointer; Try it now
// and Approve count only after they have been on screen for a second.

import { $, askHead, h, icon, lineOf, putWords, replace } from "./dom.js";
import { VISIBLE_MS, waitButton } from "./seen.js";

let made = 0;
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const sum = (files, key) => files.reduce((total, file) => total + (file[key] ?? 0), 0);
const counts = (file) => [file.added ? h("span", { class: "plus", text: `+${file.added}` }) : null, file.removed ? h("span", { class: "minus", text: ` \u{2212}${file.removed}` }) : null];
const totals = (files) => [plural(files.length, "file"), ", ", h("span", { class: "plus", text: `+${sum(files, "added")}` }), " ", h("span", { class: "minus", text: `\u{2212}${sum(files, "removed")}` })];
const real = (event) => event.isTrusted && event.detail >= 1;
const clock = (iso) => (iso ? new Date(iso).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) : "");
const day = (iso) => (iso ? new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short" }) : "");

// What each safety file keeps, in the person's words.
const SAFETY = [
  ["workspace/src/codex/process.mjs", "is the only file that starts programs"],
  ["workspace/src/shell/window.mjs", "is the only file that opens your browser"],
  ["workspace/src/shell/permissions.mjs", "says what the window may use"],
  ["workspace/src/services/client.mjs", "is the only file that reaches a service with your key"],
  ["workspace/src/voice/voice.mjs", "is the only file that downloads speech models"],
  ["workspace/src/auth/", "signs in to a provider"],
  ["workspace/src/relay/relay.mjs", "gives ChatGPT and Gemini the app's tools"],
  ["workspace/src/apps/port.mjs", "is the only file that reaches a running app"],
  ["workspace/src/projects/rules.mjs", "keeps how the AIs work in a project"],
  ["workspace/src/manage/kinds.mjs", "says what asks you before the lead changes the app"],
  ["workspace/src/chat/asks.mjs", "asks you in a chat"],
  ["workspace/src/runs/policy.mjs", "keeps what the lead and its team may do"],
  ["workspace/start.mjs", "takes back an upgrade that does not start"],
  ["CLAUDE.md", "tells Claude Code how to work in this folder"],
  ["AGENTS.md", "tells the AIs how to work in this folder"],
];
const safetyWords = (path) => SAFETY.find(([start]) => (start.endsWith("/") ? path.startsWith(start) : path === start))?.[1] ?? "is on the protected list";
const nameOf = (path) => path.split("/").at(-1);

// ---- the card at the end of a run in Conclavier's own project ----------------------------
export function upgradeNodes(app, run, { openDiff }) {
  const copy = run.copy;
  const up = copy.upgrade;
  const files = copy.files ?? [];
  const check = run.checks.at(-1) ?? null;
  const safety = up.safety ?? [];
  if (copy.state === "brought" && ["approved", "running"].includes(up.state)) {
    return [
      h(
        "div",
        { class: "brought-line" },
        h("span", { class: "mark" }, icon("check", "")),
        h("span", {}, h("b", { text: up.state === "running" ? "Upgrade approved, running now" : "Upgrade approved" }), ". One commit, ", h("code", { text: copy.brought }), ", on ", h("code", { text: copy.branch ?? "" }), up.state === "running" ? ". Not pushed." : ". Not pushed. It runs from the next restart."),
        h("button", { type: "button", class: "link", onclick: () => openDiff(app, run) }, "See changes"),
      ),
    ];
  }
  if (copy.state !== "ready" && copy.state !== "undone") return null;
  if (files.length === 0) return null;
  if (up.tried) {
    return [
      h(
        "div",
        { class: "ask-card upgrade-card", dataset: { run: run.id } },
        askHead("You tried it", "Keep this upgrade?", clock(up.triedAt)),
        h("p", { text: `${plural(files.length, "file")}${safety.length ? `, ${plural(safety.length, "safety file")}` : ""}` }),
        h(
          "div",
          { class: "ask-acts" },
          waitButton(`approve:${run.id}:${(made += 1)}`, "Approve", true, (event) => approve(app, run, event.currentTarget)),
          h("button", { type: "button", class: "quiet-btn", onclick: (event) => real(event) && openTry(app, run) }, "Try it again"),
          h("button", { type: "button", class: "quiet-btn", onclick: () => askLead(app, "Change the upgrade in the copy: ") }, "Ask the lead to change it"),
          h("button", { type: "button", class: "quiet-btn", onclick: (event) => real(event) && throwAway(app, run) }, "Throw it away"),
        ),
        h("p", { class: "upgrade-error", role: "alert", hidden: true }),
      ),
    ];
  }
  return [
    h(
      "div",
      { class: "ask-card upgrade-card", dataset: { run: run.id } },
      askHead("An upgrade to try", up.state === "went_back" ? "The upgrade waits in its copy" : "The upgrade is ready to try", check ? (check.state === "passed" ? "Tests and types passed" : check.state === "failed" ? "Tests or types failed" : "Not checked") : ""),
      h("p", {}, totals(files)),
      h("div", { class: "changes-files" }, files.slice(0, 12).map((file) => h("button", { type: "button", class: "file-row", onclick: () => openDiff(app, run, file.path) }, h("span", { class: "path" }, file.path, safety.includes(file.path) && h("span", { class: "safety", text: "Safety file" })), h("span", { class: "n" }, counts(file)))), files.length > 12 && h("div", { class: "file-row muted" }, h("span", { text: `and ${files.length - 12} more` }))),
      safety.length > 0 && h("div", { class: "safety-note" }, h("b", { text: `${plural(safety.length, "safety file")} changed:` }), " ", safety.slice(0, 3).map((path, at) => [at > 0 && "; ", h("code", { text: nameOf(path) }), ` ${safetyWords(path)}`]), safety.length > 3 && `; and ${safety.length - 3} more`, `. Read ${safety.length === 1 ? "its change" : "their changes"} before you approve; ${safety.length === 1 ? "it is" : "they are"} shown whole under See the changes.`),
      up.tryFailed && h("div", { class: "safety-note" }, h("b", { text: "The last try did not open:" }), ` ${up.tryFailed}`),
      up.packages && h("div", { class: "safety-note" }, up.packages),
      h(
        "div",
        { class: "ask-acts" },
        h("button", { type: "button", class: "primary", disabled: check?.state !== "passed" || Boolean(up.noStarter) || Boolean(up.packages) || up.trial, onclick: (event) => real(event) && openTry(app, run) }, up.tries > 0 ? "Try it again" : "Try it"),
        h("button", { type: "button", class: "quiet-btn", onclick: () => openDiff(app, run) }, "See the changes"),
        h("button", { type: "button", class: "quiet-btn", onclick: (event) => real(event) && throwAway(app, run) }, "Throw it away"),
        h("small", { text: up.noStarter ? "Start Conclavier with npm start to try it" : check?.state === "passed" ? "Nothing in your Conclavier changed" : "Ask the lead to make the check pass first" }),
      ),
      h("p", { class: "upgrade-error", role: "alert", hidden: true }),
    ),
  ];
}

function said(app, run, reply) {
  const box = document.querySelector(`.upgrade-card[data-run="${run.id}"] .upgrade-error`);
  if (box) {
    box.textContent = reply.message ?? "";
    box.hidden = !reply.message;
  } else app.toast(reply.message, true);
}

async function approve(app, run, button) {
  button.disabled = true;
  const reply = await app.act("approveUpgrade", { runId: run.id, message: run.copy.message || run.copy.proposed || "" }, { silent: true });
  button.disabled = false;
  if (reply.ok) app.toast("Approved: one commit in Conclavier\u{2019}s folder. Nothing was pushed. It runs from the next restart.");
  else said(app, run, reply);
  app.render();
}

async function throwAway(app, run) {
  const reply = await app.act("throwUpgrade", { runId: run.id }, { silent: true });
  if (!reply.ok) said(app, run, reply);
  app.render();
}

// Written in the box for the person, who sends it.
function askLead(app, words) {
  putWords(words);
}

// ---- C: Try the upgrade -----------------------------------------------------------------
function openTry(app, run) {
  const dialog = $("#tryDialog");
  const yes = $("#tryYes");
  $("#tryError").textContent = "";
  yes.disabled = true;
  dialog.dataset.run = run.id;
  dialog.showModal();
  setTimeout(() => {
    if (dialog.open && dialog.dataset.run === run.id) yes.disabled = false;
  }, VISIBLE_MS);
}

async function tryNow(app, event) {
  if (!real(event)) return;
  const dialog = $("#tryDialog");
  const yes = $("#tryYes");
  yes.disabled = true;
  const reply = await app.act("tryUpgrade", { runId: dialog.dataset.run }, { silent: true });
  if (!reply.ok) {
    $("#tryError").textContent = reply.message ?? "It could not be tried.";
    yes.disabled = false;
    return;
  }
  $("#tryError").textContent = "Closing your Conclavier\u{2026}";
}

// ---- the top of the window: a try, a version ready, one that went back --------------------
export function renderUpgradeBar(app) {
  const bar = $("#upgradeBar");
  const up = app.state.view.upgrade ?? null;
  if (!up || (!up.trial && !up.bar)) {
    bar.hidden = true;
    bar.replaceChildren();
    delete bar.dataset.key;
    return;
  }
  const key = JSON.stringify(up);
  if (bar.dataset.key === key) return;
  bar.dataset.key = key;
  bar.hidden = false;
  if (up.trial) {
    replace(bar, h("div", { class: "strip yours" }, icon("copy"), h("span", {}, h("b", { text: "Trying the upgrade" }), " This is a copy of your data. Nothing here reaches your Conclavier."), h("button", { type: "button", class: "edge-btn", onclick: (event) => real(event) && app.act("closeTrial", {}, { silent: true }) }, "Close and go back")));
    return;
  }
  const one = up.bar;
  if (one.kind === "ready" || one.kind === "undone") {
    const held = one.waitsFor !== null;
    const words = held
      ? [one.kind === "ready" ? `A new version is ready, after the run in ${one.waitsFor} ends` : `The upgrade is undone in your folder. Restart after the run in ${one.waitsFor} ends`]
      : [h("b", { text: one.kind === "ready" ? "A new version of Conclavier is ready" : "The upgrade is undone in your folder" }), " ", one.kind === "ready" ? one.title : "Restart to go back to the version before."];
    replace(bar, h("div", { class: `strip${held || one.kind !== "ready" ? "" : " yours"}` }, held ? icon("clock") : one.kind === "ready" ? h("i", { class: "dot", "aria-hidden": "true" }) : icon("undo"), h("span", {}, words), h("button", { type: "button", class: "edge-btn", disabled: held || !one.canRestart, title: one.canRestart ? "" : "Start Conclavier with npm start to restart into it", onclick: (event) => real(event) && restart(app, event.currentTarget) }, one.kind === "ready" ? "Restart into it" : "Restart")));
    return;
  }
  // G: the new version did not start.
  const undone = one.kind === "went_back";
  replace(
    bar,
    h(
      "div",
      { class: "ask-card went-back" },
askHead("Look here", undone ? "The new version did not start, so Conclavier went back" : "The new version did not start, and could not be undone", clock(one.at)),
      h(
        "div",
        { class: "facts" },
        h("span", { text: "What happened" }),
        h("span", { text: one.why || "It did not open within a minute." }),
        undone && [h("span", { text: "Your workspace" }), h("span", { text: "As it was just before the restart" }), h("span", { text: "The upgrade" }), h("span", {}, "Undone in your folder by a revert", one.revert ? [" ", h("code", { text: one.revert })] : null, "; it waits in its copy")],
        !undone && [h("span", { text: "Your folder" }), h("span", { text: "Its last commit was no longer the upgrade, so nothing was undone there. Open Settings, Your Conclavier." })],
      ),
      h(
        "div",
        { class: "ask-acts" },
        h("button", { type: "button", class: "quiet-btn", onclick: (event) => real(event) && giveToLead(app, one) }, "Give it to the lead to fix"),
        h("button", { type: "button", class: "quiet-btn", onclick: (event) => real(event) && seen(app, one, true) }, "See what happened"),
        h("small", { text: "A fixed one comes back to the card in its chat" }),
      ),
    ),
  );
}

async function restart(app, button) {
  button.disabled = true;
  const reply = await app.act("restartUpgrade", {}, { silent: true });
  if (!reply.ok) {
    button.disabled = false;
    app.toast(reply.message, true);
  }
}

async function seen(app, one, open) {
  const reply = await app.act("seenUpgrade", { upgradeId: one.id }, { silent: true });
  if (reply.ok && open && reply.result?.conversationId) await app.act("openConversation", { id: reply.result.conversationId }, { silent: true });
  app.render();
  return reply;
}

async function giveToLead(app, one) {
  const reply = await seen(app, one, true);
  if (reply.ok) askLead(app, `The upgrade did not start, so Conclavier went back. What happened: ${one.why || "it did not open within a minute"}. Find out why in the copy, fix it, and make sure the check passes.`);
}

// ---- H: Settings, Your Conclavier ------------------------------------------------------------
const STATE_WORDS = { tried: "Tried, not approved", approved: "Approved, runs from the next restart", running: "running now", went_back: "did not start, went back", not_undone: "did not start", thrown: "thrown away", undone: "undone", trying: "being tried" };

// ---- updates from GitHub's main (H8, D333, design/h8-updates) ------------------------------
let changesOpen = false;
const LAST = {
  opened: () => "The last update opened fine.",
  went_back: (last) => `The update of ${day(last.at)}, to ${last.to}, was not kept, so Conclavier went back to ${last.from ?? "the version before"}: ${last.why ?? "it did not open"}`,
  not_installed: (last) => `The update of ${day(last.at)}, to ${last.to}, was not put in: ${last.why ?? "its setup did not finish"}`,
  not_undone: (last) => `The update of ${day(last.at)}, to ${last.to}, did not open, and going back did not work: ${last.why ?? ""}`,
};
async function renderUpdates(app, said = null) {
  const box = $("#updateList");
  if (!box) return;
  const reply = await app.act("updatesPage", {}, { silent: true });
  if (!reply.ok) return replace(box);
  const page = reply.result;
  const button = (text, act, more = {}) => h("button", { type: "button", class: "quiet-btn", ...more, onclick: act }, text);
  const newer = page.count > 0;
  const looked = page.lookedAt ? `, looked ${clock(page.lookedAt)}` : "";
  const state = page.looking ? "Looking\u{2026}" : page.failed ? page.failed : newer ? (page.next ? `Version ${page.next.version}, ${day(page.next.at)}, ${Math.round(page.next.bytes / 1048576)} MB${looked}` : `${plural(page.count, "change")} since yours${looked}`) : page.count === 0 ? `You have the newest version${looked}` : "Not looked yet";
  const yours = [page.installed ? page.version : null, page.commit, page.at && day(page.at), page.branch && `from ${page.branch}`].filter(Boolean).join(", ");
  const what = page.next ? (page.notes.length > 0 ? page.notes : ["Its release says nothing about it."]) : [...page.changes.map((one) => `${day(one.at)}: ${one.subject}`), page.count > page.changes.length && `and ${page.count - page.changes.length} more`].filter(Boolean);
  replace(
    box,
    page.takes
      ? [
          lineOf(
            newer ? "A new version is ready" : "New versions",
            h("span", { id: "updateState", text: state }),
            newer && button(changesOpen ? "Hide what changed" : "What changed", () => ((changesOpen = !changesOpen), renderUpdates(app)), { id: "updateChanges" }),
            newer && button("Update", (event) => real(event) && updateNow(app, event.currentTarget), { id: "updateNow", class: "primary", disabled: page.updating || page.looking }),
            !newer && button("Look again", (event) => lookAgain(app, event.currentTarget), { id: "updateLook", disabled: page.looking || page.updating }),
          ),
          newer && changesOpen && h("ul", { class: "update-changes" }, what.map((text) => h("li", { text }))),
          h("p", { class: "tool-grid-error", id: "updateError", role: "alert", text: said ?? "" }),
        ]
      : lineOf("New versions", page.why),
    lineOf("Yours", `${yours}${page.last ? `. ${LAST[page.last.kind](page.last)}` : ""}`, page.takes && newer && button("Look again", (event) => lookAgain(app, event.currentTarget), { id: "updateLook", disabled: page.looking || page.updating })),
    page.goBack && lineOf("Going back", "Your workspace from before the update is kept", button("Show how", () => app.act("revealUpdateNote", {}, { silent: true }), { id: "updateBack" })),
  );
}

async function lookAgain(app, button) {
  button.disabled = true;
  // What Update would bring in is being looked for anew.
  if ($("#updateNow")) $("#updateNow").disabled = true;
  $("#updateState").textContent = "Looking\u{2026}";
  await app.act("lookForUpdate", {}, { silent: true });
  await renderUpdates(app);
}

async function updateNow(app, button) {
  button.disabled = true;
  $("#updateLook").disabled = true;
  $("#updateError").textContent = "";
  // Where the packages changed, they are fetched first: that takes a while.
  $("#updateState").textContent = "Getting the update ready. Conclavier closes and opens again by itself.";
  // An installed copy fetches its setup: how far it is, once a second.
  const far = setInterval(async () => {
    const { result } = await app.act("updatesPage", {}, { silent: true });
    if (result?.fetched && $("#updateState")) $("#updateState").textContent = `Getting the update: ${Math.round(result.fetched.got / 1048576)} of ${Math.round(result.fetched.total / 1048576)} MB. Conclavier closes and opens again by itself.`;
  }, 1000);
  const reply = await app.act("updateConclavier", {}, { silent: true }).finally(() => clearInterval(far));
  if (reply.ok) $("#updateState").textContent = "Closing your Conclavier\u{2026}";
  else await renderUpdates(app, reply.message ?? "It could not be updated.");
}

// The start screen's one quiet line while a newer version waits.
export function updateLine(app) {
  const update = app.state.view.update ?? null;
  if (!update) return null;
  return h(
    "div",
    { class: "ready-card folded update-line" },
    h("div", { class: "ready-foot" }, h("span", { text: update.failedBefore ? "A new version of Conclavier did not open here, so Conclavier went back to the one before." : `A new version of Conclavier is ready: ${update.version ?? plural(update.count, "change")}.` }), h("button", { type: "button", class: "quiet-btn", id: "seeUpdate", onclick: () => openConclavier(app) }, "See it")),
  );
}
function openConclavier(app) {
  app.openSettings("hermesona");
}

// About Conclavier (H8): the version, who makes it, its licence and the
// third-party parts in it, all read by the main process from the app's files.
async function renderAbout(app) {
  const box = $("#aboutList");
  if (!box) return;
  const reply = await app.act("aboutPage", {}, { silent: true });
  if (!reply.ok) return replace(box);
  const about = reply.result;
  const link = (text, run) => h("button", { type: "button", class: "quiet-btn", onclick: run }, text);
  const logo = $("#brandMark")?.cloneNode(true) ?? null;
  logo?.removeAttribute("id");
  const credit = (parts) => parts.map(([name, licence]) => h("span", { class: "row-line", text: licence ? `${name}. ${licence}` : name }));
  replace(
    box,
    h("h3", { class: "own-head", text: "About" }),
    lineOf(
      h("b", { class: "about-name" }, logo, `${about.name} ${about.version}${about.published ? "" : ", not published"}`),
      about.maker && `Made by ${about.maker}. \u{a9} ${[about.year, about.sites.map((site) => site.name).join(", ") || about.maker].filter(Boolean).join(" ")}`,
      about.maker && h("img", { class: "about-logo", src: "mcvc-games.svg", alt: "MCVC Games" }),
      about.sites.map((site) => link(site.host, () => openSite(app, site.id))),
    ),
    about.licence && lineOf("Licence", `${about.licence}. Free to use, also for paid work. The code may be read. No changing, copying or selling it without permission.`, about.hasLicence && link("Read the licence", () => showText(app, about.licence, "aboutLicence"))),
    lineOf("Open-source parts", credit(about.inside.map((part) => [`${part.name}, ${part.what}`, part.licence])), about.hasNotices && link("Read their licences", () => showText(app, "Open-source licences", "aboutNotices"))),
    about.downloaded.length > 0 && lineOf("Speech models, downloaded when you ask", credit(about.downloaded.map((model) => [`${model.name}, by ${model.by}`, model.licence]))),
    lineOf("Not part of it", `${about.yours.join(", ")}: installed and signed in by you, under their own terms`),
    about.contact && lineOf("Contact", `${about.contact.address}${about.contact.for ? `, for ${about.contact.for}` : ""}`),
    lineOf("Your data", "On this PC only, in your Conclavier folder", h("button", { type: "button", class: "edge-btn", onclick: () => app.act("revealData", {}, { silent: true }).then((done) => done.ok || app.toast(done.message ?? "It could not be shown.", true)) }, "Show it")),
  );
}

async function openSite(app, which) {
  const reply = await app.act("openAboutSite", { which }, { silent: true });
  if (!reply.ok) app.toast(reply.message ?? "It could not be opened.", true);
}

async function showText(app, name, action) {
  const reply = await app.act(action, {}, { silent: true });
  $("#outputTitle").textContent = name;
  $("#outputNote").textContent = "";
  $("#outputText").textContent = reply.ok ? reply.result.text : reply.message;
  $("#outputDialog").showModal();
}

async function renderVersions(app) {
  renderUpdates(app);
  renderAbout(app);
  const list = $("#versionsList");
  const reply = await app.act("upgradesPage", {}, { silent: true });
  const page = reply.result ?? {};
  if (!reply.ok || !page.linked) {
    replace(list, lineOf("Upgrades you make", "Link Conclavier\u{2019}s own folder to a project to upgrade it. The team works in a copy, you try it on a copy of your data, and it comes in only when you approve."));
    return;
  }
  const rows = page.versions.map((version, at) =>
    lineOf(
      version.subject,
      [version.upgrade ? `Upgrade, ${STATE_WORDS[version.upgrade.state] ?? version.upgrade.state}` : at === 0 ? "The version you run" : null, day(version.at), version.commit, at === 0 && page.branch ? `on ${page.branch}` : null].filter(Boolean).join(", "),
      version.upgrade?.canUndo && h("button", { type: "button", class: "link", onclick: (event) => real(event) && undo(app, version.upgrade.id, event.currentTarget) }, "Undo"),
    ),
  );
  const others = (page.others ?? []).map((row) => lineOf(row.title, `Upgrade, ${STATE_WORDS[row.state] ?? row.state} ${day(row.at)}`));
  const made = page.versions.filter((version) => version.upgrade).length + others.length;
  replace(
    list,
    lineOf("Upgrades you made", made > 0 ? `${made}. Undo adds a commit that takes one back.` : "None yet", h("button", { type: "button", class: "quiet-btn", onclick: () => ((seeVersions = !seeVersions), renderVersions(app)) }, seeVersions ? "Hide" : made > 0 ? "See them" : "See its versions")),
    seeVersions && h("div", { class: "versions" }, rows, others),
    h("p", { class: "tool-grid-error", id: "versionsError", role: "alert" }),
  );
}
let seeVersions = false;

async function undo(app, upgradeId, button) {
  button.disabled = true;
  const reply = await app.act("undoUpgrade", { upgradeId }, { silent: true });
  if (!reply.ok) {
    button.disabled = false;
    const box = $("#versionsError");
    if (box) box.textContent = reply.message ?? "";
    return;
  }
  app.toast("Undone with a new commit. The version before runs from the next restart.");
  await renderVersions(app);
  app.render();
}

export function initUpgrade(app) {
  $("#tryYes").addEventListener("click", (event) => tryNow(app, event));
  $("#tryNo").addEventListener("click", () => $("#tryDialog").close());
  for (const tab of document.querySelectorAll('#settingsPage [role=tab][data-section="hermesona"]')) tab.addEventListener("click", () => renderVersions(app));
}
