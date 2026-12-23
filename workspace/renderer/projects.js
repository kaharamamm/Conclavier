// Real projects on screen (H5): a project's folder and its two lines, the
// copy a run works in, what each step changed, the project's check, the
// changes card with Bring in, the changes viewer, Undo, and the box in the
// right column.
//
// The page names a project or a run, never a path, a commit or a command:
// the folder is chosen in the system's dialog, and everything shown is what
// the main process said.

import { $, askHead, h, icon, putWords, replace } from "./dom.js";

import { upgradeNodes } from "./upgrade.js";
import { openPush } from "./push.js";
import { VISIBLE_MS, waitButton } from "./seen.js";

const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const sum = (files, key) => files.reduce((total, file) => total + (file[key] ?? 0), 0);
const counts = (file) => [file.added ? h("span", { class: "plus", text: `+${file.added}` }) : null, file.removed ? h("span", { class: "minus", text: ` \u{2212}${file.removed}` }) : null, file.added === null ? h("span", { class: "muted", text: "binary" }) : null];
const totalWords = (files) => `${plural(files.length, "file")}, +${sum(files, "added")} \u{2212}${sum(files, "removed")}`;
const totals = (files) => [plural(files.length, "file"), ", ", h("span", { class: "plus", text: `+${sum(files, "added")}` }), " ", h("span", { class: "minus", text: `\u{2212}${sum(files, "removed")}` })];
const real = (event) => event.isTrusted && event.detail >= 1;

export const projectOfView = (app) => {
  const id = app.state.view.current?.project?.id ?? null;
  return id ? (app.state.view.projects.find((project) => project.id === id) ?? null) : null;
};

// "Push…" (D313): opens the sheet that shows what would be sent, for the
// project now shown. Only its Push button sends.
const pushButton = (app) => {
  const project = projectOfView(app);
  return project ? h("button", { type: "button", class: "quiet-btn", onclick: () => openPush(app, project.id) }, "Push\u{2026}") : null;
};

// ---- a run's copy, in the chat -------------------------------------------------------------
export const writes = (step) => step.tools.includes("files") || step.tools.includes("commands");

export function copyLine(app, run) {
  const copy = run.copy;
  if (!copy) return null;
  const name = projectOfView(app)?.name ?? "the project";
  const untouched = projectOfView(app)?.folder?.rules?.bring === "lead" ? "Your folder isn\u{2019}t touched while it works." : "Your folder isn\u{2019}t touched.";
  if (copy.state === "making") return h("div", { class: "copy-line" }, icon("copy", ""), `Making a copy of ${name}\u{2026}`);
  if (copy.state === "failed") return h("div", { class: "copy-line fail" }, icon("copy", ""), `The copy of ${name} could not be made: ${copy.failure ?? "no reason was given"}`);
  if (copy.continued) return h("div", { class: "copy-line" }, icon("copy", ""), `Goes on in the same copy as before, with its changes. ${untouched}`);
  return h("div", { class: "copy-line" }, icon("copy", ""), "Works in a copy of ", h("b", { text: name }), " from ", h("code", { text: copy.branch ?? "" }), " at ", h("code", { text: copy.base ?? "" }), `. ${untouched}`);
}

export function filesLine(files) {
  if (!files || files.length === 0) return null;
  return h("div", { class: "files-line" }, icon("file", ""), `Changed ${plural(files.length, "file")}:`, files.slice(0, 8).map((file) => h("span", { class: "f" }, file.path, " ", counts(file))), files.length > 8 && h("span", { text: `and ${files.length - 8} more` }));
}

export function checkLine(app, check) {
  const word = check.state === "passed" ? "Check passed" : check.state === "failed" ? "Check failed" : check.state === "running" ? "Checking\u{2026}" : "Check not run";
  const kind = check.state === "passed" ? "pass" : check.state === "failed" ? "fail" : "";
  return h(
    "div",
    { class: `check-line ${kind}`, role: "note" },
    h("span", { class: "mark" }, icon(check.state === "passed" ? "check" : check.state === "failed" ? "x" : "term", "")),
    h("span", {}, h("b", { text: word }), ", ", h("code", { text: check.command }), check.state === "running" ? " in the copy\u{2019}s sandbox" : check.summary ? `, ${check.summary}` : ""),
    check.state !== "running" && h("button", { type: "button", class: "link", onclick: () => showOutput(app, check) }, "See the output"),
  );
}

async function showOutput(app, check) {
  const reply = await app.act("seeOutput", { checkId: check.id }, { silent: true });
  $("#outputTitle").textContent = `${check.command}: ${check.state === "passed" ? "passed" : check.state === "failed" ? "failed" : "not run"}`;
  $("#outputNote").textContent = check.summary ?? "";
  $("#outputText").textContent = reply.ok ? reply.result.output || "It wrote nothing." : reply.message;
  $("#outputDialog").showModal();
}

// ---- the changes card, under the run's last message -----------------------------------------
const cant = new Map();
// The card is kept while it is shown and what it says is the same: a press
// lands on the control it began on, and a message being edited stays.
const shownCards = new Map();

export function changesNodes(app, run) {
  const key = JSON.stringify([run.open, run.copy, run.checks.at(-1)?.state ?? null, app.state.view.upgrade ?? null, cant.get(run.id) ?? null, app.state.keptCopies?.has(run.id) ?? false, projectOfView(app)?.name ?? null]);
  const kept = shownCards.get(run.id);
  // One that was gone from the screen (another chat, another place) is made
  // anew, so its second starts again.
  if (kept && kept.key === key && (kept.nodes.length === 0 || kept.nodes.some((node) => node.isConnected && node.checkVisibility()))) return kept.nodes;
  const nodes = buildChanges(app, run);
  shownCards.set(run.id, { key, nodes });
  return nodes;
}

function buildChanges(app, run) {
  const copy = run.copy;
  if (!copy || !copy.latest || run.open) return [];
  if (copy.state === "removed") return [h("div", { class: "brought-line" }, h("span", { text: "You removed this copy." }))];
  // What the copy changed is read when the run ends; until then, nothing is said of it.
  if (copy.state === "failed" || copy.state === "making" || copy.files === null) return [];
  const files = copy.files;
  const branch = copy.branch ?? "your branch";
  // Conclavier's own project (D301): its card is the upgrade's, in place of Bring in.
  if (copy.upgrade) {
    const nodes = upgradeNodes(app, run, { openDiff });
    if (nodes) return nodes;
  }
  // While the person tries an upgrade, nothing reaches their folders (D323):
  // no Bring in, Undo or Push is offered, only the changes to look at.
  if (app.state.view.upgrade?.trial && files.length > 0) return [h("div", { class: "brought-line" }, h("span", { class: "mark" }, icon("branch", "")), h("span", { text: "You are trying an upgrade, so nothing here reaches your folders. The changes stay in the copy." }), h("button", { type: "button", class: "link", onclick: () => openDiff(app, run) }, "See changes"))];
  if (copy.state === "brought" && copy.broughtBy === "lead") return [broughtByLead(app, run)];
  if (copy.state === "ready" && copy.waits?.code === "bringing") return [h("div", { class: "brought-line" }, h("span", { class: "mark" }, icon("branch", "")), h("span", { text: "The lead is bringing the work into your folder\u{2026}" }))];
  if (copy.state === "brought") {
    return [
      h(
        "div",
        { class: "done-card" },
        h("div", { class: "done-head" }, icon("check"), h("b", { text: "Brought into your project" }), h("small", {}, totals(files))),
        h("p", {}, "One commit, ", h("code", { text: copy.brought }), ", in your folder on ", h("code", { text: branch }), copy.pushed ? ". Pushed." : ". Not pushed."),
        h("div", { class: "acts" }, h("button", { type: "button", class: "edge-btn", onclick: () => openDiff(app, run) }, "See changes"), !copy.pushed && pushButton(app), h("button", { type: "button", class: "quiet-btn", onclick: (event) => real(event) && undo(app, run) }, "Undo")),
      ),
    ];
  }
  // Work a step could not save is in the copy's files only (D362).
  const unsaved =
    copy.state === "ready" && copy.failure && (copy.files.length === 0 || (cant.get(run.id) ?? copy.waits)?.code !== "unsaved")
      ? h(
          "div",
          { class: "ask-card", role: "alert" },
          askHead("Look first", "Some of the team\u{2019}s work is not saved in the copy"),
          h("p", { text: `${copy.failure} It is only in the copy: remove the copy, and it is lost.` }),
          h("div", { class: "ask-acts" }, h("button", { type: "button", class: "quiet-btn", onclick: () => app.act("openRunFolder", { runId: run.id }, { silent: true }) }, "Open the copy"), h("button", { type: "button", class: "quiet-btn", onclick: (event) => real(event) && app.act("removeCopy", { runId: run.id }) }, "Remove the copy and lose it")),
        )
      : null;
  if (files.length === 0 && unsaved) return [unsaved];
  if (files.length === 0) return [h("div", { class: "brought-line" }, h("span", { text: "The team changed no files in the copy." }), h("button", { type: "button", class: "link", onclick: () => app.act("removeCopy", { runId: run.id }) }, "Remove the copy"))];
  const lastCheck = run.checks.at(-1) ?? null;
  const folded = (app.state.keptCopies ??= new Set()).has(run.id);
  const nodes = unsaved ? [unsaved] : [];
  if (copy.state === "undone") nodes.push(h("div", { class: "brought-line" }, h("span", { class: "mark" }, icon("undo", "")), h("span", {}, "Taken back out with ", h("code", { text: copy.undone }), ". The changes are still in the copy.")));
  if (folded) {
    nodes.push(h("div", { class: "brought-line" }, h("span", {}, h("b", { text: "Kept in the copy" }), " ", totals(files)), h("button", { type: "button", class: "link", onclick: () => (app.state.keptCopies.delete(run.id), app.render()) }, "Show"), !unsaved && h("button", { type: "button", class: "link", onclick: () => app.act("removeCopy", { runId: run.id }) }, "Remove the copy")));
    return nodes;
  }
  const waiting = copy.state === "ready" && !cant.has(run.id) ? waitsCard(app, run) : null;
  if (waiting) return [...nodes, waiting];
  const message = messageField(run);
  nodes.push(
    h(
      "div",
      { class: "ask-card bring-card", dataset: { run: run.id } },
      askHead("Ready to bring in", totalWords(files), lastCheck ? (lastCheck.state === "passed" ? "Check passed" : lastCheck.state === "failed" ? "Check failed" : "Not checked") : ""),
      h("div", { class: "changes-files" }, files.slice(0, 12).map((file) => h("button", { type: "button", class: "file-row", onclick: () => openDiff(app, run, file.path) }, h("span", { class: "path", text: file.path }), h("span", { class: "n" }, counts(file)))), files.length > 12 && h("div", { class: "file-row muted" }, h("span", { text: `and ${files.length - 12} more` }))),
      h("div", { class: "changes-msg" }, h("span", { text: "What the commit will say" }), message),
      h(
        "div",
        { class: "ask-acts" },
        bringButton(run, `Bring into ${branch}`, true, (event) => bringIn(app, run, message.value, event.currentTarget)),
        h("button", { type: "button", class: "quiet-btn", onclick: () => openDiff(app, run) }, "See changes"),
        h("button", { type: "button", class: "quiet-btn", onclick: () => (app.state.keptCopies.add(run.id), app.render()) }, "Keep in the copy"),
      ),
      h("p", { class: "after", text: "One commit on this PC. Nothing is pushed." }),
    ),
  );
  // The same card when the lead was refused: why is the same.
  const refused = cant.get(run.id) ?? (copy.state === "ready" && copy.waits?.message ? copy.waits : null);
  if (refused) nodes.push(cantCard(app, run, refused));
  return nodes;
}

// The lead brought it in (H7, design/h7-parity, card C).
function broughtByLead(app, run) {
  const copy = run.copy;
  const check = run.checks.at(-1) ?? null;
  return h(
    "div",
    { class: "done-card", dataset: { run: run.id } },
    h("div", { class: "done-head" }, icon("check"), h("b", { text: "The lead brought the work into your folder" }), h("small", { text: "Check passed" })),
    h(
      "div",
      { class: "facts" },
      h("span", { text: "Commit" }),
      h("span", {}, h("b", {}, h("code", { text: copy.brought })), " on ", h("code", { text: copy.branch }), copy.pushed ? ", under your git name, pushed" : ", under your git name, not pushed"),
      h("span", { text: "Files" }),
      h("span", {}, totals(copy.files)),
      check && [h("span", { text: "Check" }), h("span", {}, h("code", { text: check.command }), check.summary ? `, ${check.summary}` : "")],
      h("span", { text: "Says" }),
      h("span", { text: `\u{201c}${copy.message}\u{201d}` }),
    ),
    h("div", { class: "acts" }, h("button", { type: "button", class: "quiet-btn", onclick: () => openDiff(app, run) }, "See changes"), h("button", { type: "button", class: "quiet-btn", onclick: (event) => real(event) && undo(app, run) }, "Undo"), !copy.pushed && pushButton(app), h("small", { text: "Undo adds a commit that takes it back" })),
  );
}

// Why the lead left it for the person (cards D and F), or null where the
// reason is a refusal of git's, shown as a press of Bring in shows it.
function waitsCard(app, run) {
  const copy = run.copy;
  const waits = copy.waits;
  const titles = { protected: `It changes ${waits?.files?.length === 1 ? "a protected file" : "protected files"}`, check_failed: "The check fails", no_check: "This project has no check", not_checked: "Its last change was not checked", not_judged: "No judge\u{2019}s answer could be read" };
  if (!waits || !titles[waits.code]) return null;
  const check = run.checks.at(-1) ?? null;
  const failed = waits.code === "check_failed";
  const guarded = new Set(waits.files ?? []);
  const rest = copy.files.filter((file) => !guarded.has(file.path));
  const message = messageField(run);
  return h(
    "div",
    { class: "ask-card changes-waiting", dataset: { run: run.id } },
    askHead(failed ? "Not brought in" : "Waiting for you", titles[waits.code], failed ? waits.summary || "Check failed" : check?.state === "passed" ? "Check passed" : "Not checked"),
    h(
      "div",
      { class: "facts" },
      waits.code === "protected" && [h("span", { text: "Protected" }), h("span", {}, [...guarded].slice(0, 6).map((path, at) => [at > 0 && ", ", h("b", {}, h("code", { text: path }))]), guarded.size > 6 && ` and ${guarded.size - 6} more`)],
      rest.length > 0 && [h("span", { text: waits.code === "protected" ? "Also" : "Files" }), h("span", {}, totals(rest))],
      !failed && waits.code === "not_checked" && check && [h("span", { text: "Check" }), h("span", { text: check.summary ?? "" })],
      failed ? [h("span", { text: "Copy" }), h("span", { text: "Kept as it is, for the next goal or your look" })] : [h("span", { text: "Says" }), message],
    ),
    h(
      "div",
      { class: "ask-acts" },
      failed ? h("button", { type: "button", class: "quiet-btn", onclick: () => askToFix(app) }, "Ask the lead to fix it") : bringButton(run, "Bring it in", true, (event) => bringIn(app, run, message.value, event.currentTarget)),
      h("button", { type: "button", class: "quiet-btn", onclick: () => openDiff(app, run) }, "See changes"),
      !failed && h("button", { type: "button", class: "quiet-btn", onclick: () => (app.state.keptCopies.add(run.id), app.render()) }, "Keep in the copy"),
    ),
  );
}

// What the commit will say, one field for each run: what the person typed
// stays while the card is drawn anew, until the record says other words (D362).
const messageFields = new Map();
function messageField(run) {
  const said = run.copy.message || run.copy.proposed;
  const kept = messageFields.get(run.id);
  if (kept?.said === said) return kept.field;
  const field = h("input", { type: "text", class: "commit-msg", maxlength: "300", value: said, "aria-label": "What the commit will say" });
  messageFields.set(run.id, { said, field });
  return field;
}

// Written in the box for the person, who sends it.
function askToFix(app) {
  putWords("The project\u{2019}s check still fails in the copy. Find out why, fix it, and make sure the check passes.");
}

function cantCard(app, run, refused) {
  const branch = run.copy.branch ?? "your branch";
  const titles = {
    own_changes: "Your folder has changes of its own in the same file",
    conflict: `The same lines changed on ${branch} since the copy was made`,
    marked: "The copy still has both changes marked",
    other_branch: "Your folder is on another branch",
  };
  const acts =
    refused.code === "conflict"
      ? [h("button", { type: "button", class: "quiet-btn", onclick: () => updateCopy(app, run) }, "Ask the lead to update it")]
      : ["own_changes", "other_branch", "under_way", "held"].includes(refused.code)
        ? [bringButton(run, "Try again", false, (event) => bringIn(app, run, run.copy.message || run.copy.proposed || "Changes from the team", event.currentTarget))]
        : [];
  return h(
    "div",
    { class: "ask-card", role: "alert" },
    askHead("Not brought in", titles[refused.code] ?? "Your folder is as it was"),
    h("p", { text: refused.message }),
    h("div", { class: "ask-acts" }, acts, h("button", { type: "button", class: "quiet-btn", onclick: () => openDiff(app, run) }, "See changes"), h("button", { type: "button", class: "quiet-btn", onclick: () => app.act("openRunFolder", { runId: run.id }, { silent: true }) }, "Open the copy")),
  );
}

// A press that writes in the person's folder waits until its card has been in
// sight for a second (D375). Each card that is made counts its own second.
let made = 0;
const bringButton = (run, label, primary, onPress) => waitButton(`bring:${run.id}:${(made += 1)}`, label, primary, onPress);

async function bringIn(app, run, message, button) {
  if (button) button.disabled = true;
  const reply = await app.act("bringIn", { runId: run.id, message }, { silent: true });
  if (reply.ok) {
    cant.delete(run.id);
    app.toast(`Brought into ${run.copy.branch} as one commit. Nothing was pushed.`);
  } else if (["own_changes", "conflict", "marked", "other_branch", "unsaved", "saved_now", "under_way", "held", "half", "nested", "lfs", "too_long", "too_many"].includes(reply.code)) cant.set(run.id, { code: reply.code, message: reply.message });
  else app.toast(reply.message, true);
  if (button) button.disabled = false;
  app.render();
  return reply;
}

async function undo(app, run) {
  const reply = await app.act("undoBringIn", { runId: run.id }, { silent: true });
  app.toast(reply.ok ? "Taken back out, with a new commit. Nothing was rewritten." : reply.message, !reply.ok);
}

// What the lead is asked after the branch came into the copy: the files marked
// inside, and those that are there twice (D364, the owner's approved words).
export function updateWords(branch, conflicts, beside) {
  const twice = new Set(beside.flatMap((one) => [one.path, one.name]));
  const marked = conflicts.filter((path) => !twice.has(path));
  const count = marked.length + beside.length;
  return [
    `Your copy now has ${branch}\u{2019}s newest commits.`,
    ...(marked.length ? [`${marked.join(", ")} changed on both sides and ${marked.length === 1 ? "keeps" : "keep"} both, marked.`] : []),
    ...beside.map((one) => `${one.path} could not be marked inside: the branch\u{2019}s version is beside it as ${one.name}. Keep one under the first name and delete the other.`),
    `Resolve ${count === 1 ? "it" : "them"}, keeping what each side meant, and make sure the check passes.`,
  ].join(" ");
}

async function updateCopy(app, run) {
  const reply = await app.act("updateCopy", { runId: run.id }, { silent: true });
  if (!reply.ok) return app.toast(reply.message, true);
  cant.delete(run.id);
  const conflicts = reply.result.conflicts ?? [];
  if (conflicts.length === 0) {
    app.toast(reply.result.already ? `The copy already has ${run.copy.branch}\u{2019}s newest commit.` : `The copy now has ${run.copy.branch}\u{2019}s newest commits. You can bring it in.`);
    return;
  }
  // The person sends it: the goal is written for them, and goes only on their press.
  putWords(updateWords(run.copy.branch, conflicts, reply.result.beside ?? []));
  app.toast("Both changes are marked in the copy. Send the message below to have the lead resolve them.");
}

// ---- seeing the changes ------------------------------------------------------------------------
export async function openDiff(app, run, path = null) {
  const dialog = $("#diffDialog");
  dialog.dataset.run = run.id;
  const reply = await app.act("copyDiff", { runId: run.id, path }, { silent: true });
  if (!reply.ok) return app.toast(reply.message, true);
  const said = reply.result;
  const branch = run.copy.branch ?? "your branch";
  replace($("#diffSummary"), totals(said.files), `, from ${branch}${run.copy.base ? ` at ${run.copy.base}` : ""}`);
  const canBring = run.copy.state === "ready" || run.copy.state === "undone";
  const bring = $("#diffBring");
  bring.hidden = !canBring;
  bring.textContent = `Bring into ${branch}`;
  bring.onclick = async (event) => {
    if (!real(event)) return;
    const card = document.querySelector(`[data-run="${run.id}"] .commit-msg`);
    const reply2 = await bringIn(app, run, card?.value || run.copy.proposed || "Changes from the team", bring);
    if (reply2.ok || cant.has(run.id)) dialog.close();
  };
  replace($("#diffFiles"), said.files.map((file) => h("button", { type: "button", class: `file-row${file.path === said.path ? " on" : ""}`, onclick: () => openDiff(app, run, file.path) }, icon("file", ""), h("code", { text: file.path, title: file.path }), h("span", { class: "n" }, counts(file)))));
  replace(
    $("#diffCode"),
    said.binary ? h("p", { class: "muted", text: "This file is not text, so its lines are not shown." }) : null,
    (said.hunks ?? []).map((hunk) => [h("div", { class: "hunk", text: `${hunk.title ? `${hunk.title}, ` : ""}line ${hunk.at}` }), hunk.lines.map((line) => h("div", { class: `l ${line.kind}` }, h("i", { text: String(line.n) }), h("b", { class: "sign", text: line.kind === "add" ? "+ " : line.kind === "del" ? "\u{2212} " : "  " }), line.text))]),
  );
  if (dialog.open) return;
  bring.disabled = true;
  dialog.showModal();
  setTimeout(() => {
    if (dialog.open && dialog.dataset.run === run.id) bring.disabled = false;
  }, VISIBLE_MS);
}
