// The person's skills on screen (H6): the Skills page, bringing skills in,
// one skill, a skill on a plan step, a skill with a message, and the lead's
// suggestion with Keep and Not now.
//
// The page names a skill, a suggestion or a key the scan gave, never a path.
// Everything shown is what the main process said. A suggestion is kept only
// on a real press of the pointer on a card that has been on screen a second.

import { $, askHead, h, icon, keepingFocus, replace } from "./dom.js";
import { confirm } from "./dialogs.js";
import { seenEnough } from "./seen.js";

const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const real = (event) => event.isTrusted && event.detail >= 1;
const SOURCE = { claude_code: "From Claude Code", anthropic: "Anthropic", project: "From the project", yours: "Yours", suggested: "Made by the lead" };
const SOURCE_WORDS = { claude_code: "Claude Code", anthropic: "Anthropic\u{2019}s skills", project: "the project" };
const MADE_BY = { brought_in: "Brought in", person: "You changed it", suggestion: "A suggestion you kept", source_update: "Updated from where it came from", restored: "Went back" };
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const day = (iso) => (iso ? `${new Date(iso).getDate()} ${MONTHS[new Date(iso).getMonth()]}` : "");
const usedWords = (skill) => (skill.uses > 0 ? `used ${plural(skill.uses, "time")}` : "not used yet");

const skillsOf = (app) => app.state.view?.skills ?? [];
const skillState = (app) => (app.state.skills ??= { page: null, detail: null, search: "", editing: false });

// ---- a skill on a plan step, in a chat, in the right column ----------------------------------
export function skillTags(skills) {
  return (skills ?? []).map((skill) => h("span", { class: "tool skill", title: `Your skill ${skill.name}, version ${skill.version}` }, icon("skill", ""), skill.name));
}

export function skillChip(name, onRemove = null) {
  return h("span", { class: "skill-chip" }, icon("skill", ""), name, onRemove && h("button", { type: "button", class: "x", "aria-label": `Do not use ${name}`, text: "\u{d7}", onclick: onRemove }));
}

// The box in the right column: which skills this run gave to which steps.
export function skillsRow(run) {
  const by = new Map();
  for (const step of run.steps ?? []) for (const skill of step.skills ?? []) by.set(skill.name, [...(by.get(skill.name) ?? []), step.n]);
  if (by.size === 0) return null;
  return h("div", { class: "page-row" }, h("span", {}, h("b", { text: "Skills in this run" }), [...by].map(([name, steps]) => h("small", { text: `${name}, step${steps.length === 1 ? "" : "s"} ${steps.join(", ")}` }))));
}

// ---- the lead's suggestion -------------------------------------------------------------------
const cards = new Map();

function suggestionDiff(suggestion) {
  if (suggestion.kind === "new") {
    const lines = String(suggestion.text ?? "").split("\n");
    return h("div", { class: "diff-code" }, h("div", { class: "hunk", text: `A new skill. ${suggestion.description ?? ""}` }), lines.map((line, index) => h("div", { class: "l add" }, h("i", { text: String(index + 1) }), h("b", { class: "sign", text: "+ " }), line)));
  }
  const before = String(suggestion.currentText ?? "").split("\n");
  const tail = before.slice(-2);
  const start = before.length - tail.length;
  const added = String(suggestion.add ?? "").split("\n");
  return h(
    "div",
    { class: "diff-code" },
    h("div", { class: "hunk", text: "At the end" }),
    tail.map((line, index) => h("div", { class: "l" }, h("i", { text: String(start + index + 1) }), h("b", { class: "sign", text: "  " }), line)),
    h("div", { class: "l add" }, h("i", { text: String(before.length + 1) }), h("b", { class: "sign", text: "+ " }), ""),
    added.map((line, index) => h("div", { class: "l add" }, h("i", { text: String(before.length + 2 + index) }), h("b", { class: "sign", text: "+ " }), line)),
  );
}

export function suggestCard(app, suggestion) {
  if (!suggestion) return null;
  let card = cards.get(suggestion.id);
  if (!card) {
    card = h(
      "div",
      { class: "ask-card suggest-card", dataset: { suggestion: suggestion.id } },
      askHead(`${suggestion.by} suggests`),
      h("div", { class: "why" }),
      suggestionDiff(suggestion),
      h(
        "div",
        { class: "foot ask-acts" },
        h("button", { type: "button", class: "primary", disabled: true, onclick: (event) => decide(app, suggestion.id, true, event) }, suggestion.kind === "new" ? "Keep the skill" : "Keep the change"),
        h("button", { type: "button", class: "quiet-btn", disabled: true, onclick: (event) => decide(app, suggestion.id, false, event) }, "Not now"),
        h("small", { class: "note" }),
      ),
    );
    cards.set(suggestion.id, card);
  }
  fillSuggestion(card, suggestion);
  return card;
}

function fillSuggestion(card, suggestion) {
  const title = $(".ask-title", card);
  title.textContent = `${suggestion.kind === "new" ? "Keep a new skill" : "Change the skill"}, \u{201c}${suggestion.name}\u{201d}${suggestion.state === "waiting" ? "?" : ""}`;
  $(".why", card).textContent = suggestion.why;
  const waiting = suggestion.state === "waiting";
  card.classList.toggle("decided", !waiting);
  const note = $(".note", card);
  const buttons = card.querySelectorAll(".foot button");
  for (const button of buttons) button.hidden = !waiting;
  if (!waiting) {
    note.textContent = suggestion.state === "kept" ? "You kept it. Going back is in Skills." : suggestion.state === "undone" ? "You kept it, then undid it." : suggestion.state === "dismissed" ? "Not now. It is not suggested again." : "No longer waiting.";
    return;
  }
  note.textContent = suggestion.kind === "new" ? "It becomes a skill of yours. You can switch it off." : "It becomes a new version. You can go back.";
  const ready = seenEnough(suggestion.id, $(".foot", card), () => fillSuggestion(card, suggestion));
  for (const button of buttons) button.disabled = !ready || card.dataset.busy === "1";
}

async function decide(app, id, keep, event) {
  // A real press of the pointer, and nothing else.
  if (!real(event)) return;
  const card = event.currentTarget.closest(".suggest-card");
  card.dataset.busy = "1";
  for (const button of card.querySelectorAll("button")) button.disabled = true;
  const reply = await app.act(keep ? "keepSuggestion" : "dismissSuggestion", { id });
  card.dataset.busy = "0";
  // Refused, it still waits: its buttons can be pressed again (D362).
  if (!reply.ok) for (const button of card.querySelectorAll("button")) button.disabled = false;
  if (reply.ok) app.toast(keep ? "Kept. Every AI uses it from the next message or run." : "Left for now. It is in Skills, and not suggested again.");
  if (skillState(app).page) await loadPage(app);
}

// ---- the composer: a skill with one message ----------------------------------------------------
const chosen = (app) => {
  const id = app.state.view.current?.conversation?.id ?? null;
  const state = (app.state.chosenSkills ??= { conversationId: null, ids: [] });
  if (state.conversationId !== id) Object.assign(state, { conversationId: id, ids: [] });
  return state;
};
export const chosenSkillIds = (app) => chosen(app).ids.filter((id) => skillsOf(app).some((skill) => skill.id === id && skill.on));
export const clearChosenSkills = (app) => {
  chosen(app).ids = [];
};

function choose(app, skill) {
  const state = chosen(app);
  if (!state.ids.includes(skill.id)) {
    if (state.ids.length >= 2) {
      app.toast("A message can have at most two skills.", true);
      return;
    }
    state.ids.push(skill.id);
  }
  renderSkillChips(app);
}

// Skills that can go with a message here: on, and for this chat's project.
function usable(app) {
  const projectId = app.state.view.current?.project?.id ?? null;
  return skillsOf(app).filter((skill) => skill.on && (skill.projects === null || (projectId !== null && skill.projects.includes(projectId))));
}

export function canUseSkills(app) {
  const current = app.state.view.current;
  return Boolean(current?.conversation && !current.sample && current.send?.available !== false && usable(app).length > 0);
}

export function renderSkillChips(app) {
  const row = $("#skillChips");
  const ids = chosenSkillIds(app);
  const names = ids.map((id) => skillsOf(app).find((skill) => skill.id === id)?.name).filter(Boolean);
  row.hidden = names.length === 0;
  replace(
    row,
    names.map((name, index) =>
      skillChip(name, () => {
        chosen(app).ids = ids.filter((_, at) => at !== index);
        renderSkillChips(app);
      }),
    ),
    names.length > 0 && h("span", { class: "muted", text: "goes with this message only" }),
  );
}

let picker = null;
function closePicker() {
  picker?.node.remove();
  picker = null;
}

// `from` is what the box held around the caret when "+" opened the list: what
// is typed there since then is what finds a skill (D362).
function openPicker(app, query, { fromSlash = false, from = null } = {}) {
  const words = query.toLowerCase();
  const found = usable(app)
    .filter((skill) => !words || skill.name.includes(words) || (skill.description ?? "").toLowerCase().includes(words))
    .slice(0, 6);
  if (!picker) {
    picker = { node: h("div", { class: "picker", role: "listbox", "aria-label": "Your skills" }), at: 0, found: [], fromSlash };
    $(".composer-wrap").append(picker.node);
  }
  Object.assign(picker, { found, fromSlash, query, from });
  picker.at = Math.min(picker.at, Math.max(0, found.length - 1));
  replace(
    picker.node,
    h("div", { class: "ph", text: found.length > 0 ? "Type to find a skill" : "No skill of yours matches" }),
    found.map((skill, index) =>
      h(
        "button",
        { type: "button", class: `pi${index === picker.at ? " on" : ""}`, role: "option", "aria-selected": String(index === picker.at), onpointerdown: (event) => event.preventDefault(), onclick: () => pick(app, skill) },
        h("b", { text: skill.name }),
        h("span", { text: skill.description ?? "" }),
      ),
    ),
  );
}

// What was typed since "+" opened the list, or null when the box has gone on
// as a message of its own.
function typedSince({ before, after }) {
  const text = $("#messageInput").value;
  if (!text.startsWith(before) || !text.endsWith(after) || text.length < before.length + after.length) return null;
  const typed = text.slice(before.length, text.length - after.length);
  return /^\s|\n/.test(typed) ? null : typed;
}

function pick(app, skill) {
  const input = $("#messageInput");
  const from = picker?.from;
  if (from && typedSince(from)) {
    // What was typed to find it was not part of the message.
    closePicker();
    input.value = from.before + from.after;
    input.setSelectionRange(from.before.length, from.before.length);
    input.dispatchEvent(new Event("input"));
  } else if (picker?.fromSlash) {
    // The "/name" typed is taken out of the message; the skill goes as a chip.
    input.value = input.value.replace(/^\/\S*\s?/, "");
    input.dispatchEvent(new Event("input"));
  }
  closePicker();
  choose(app, skill);
  input.focus();
}

export function initComposerSkills(app) {
  const input = $("#messageInput");
  const slash = () => /^\/(\S*)$/.exec(input.value.split("\n")[0] ?? "");
  input.addEventListener("input", () => {
    const match = slash();
    if (match && canUseSkills(app)) openPicker(app, match[1], { fromSlash: true });
    else if (picker?.from) {
      const typed = typedSince(picker.from);
      if (typed !== null) openPicker(app, typed, { from: picker.from });
      if (typed === null || (/\s/.test(typed) && picker.found.length === 0)) closePicker();
    } else if (picker) closePicker();
  });
  input.addEventListener("blur", () => setTimeout(() => picker && !picker.node.contains(document.activeElement) && closePicker(), 120));
  // Before the box's own keys: while the picker is open, its keys are the picker's.
  $("#composer").addEventListener(
    "keydown",
    (event) => {
      if (!picker || event.target !== input) return;
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        picker.at = (picker.at + (event.key === "ArrowDown" ? 1 : picker.found.length - 1)) % Math.max(1, picker.found.length);
        openPicker(app, picker.query, picker);
      } else if ((event.key === "Enter" || event.key === "Tab") && picker.found[picker.at]) {
        pick(app, picker.found[picker.at]);
      } else if (event.key === "Escape") {
        closePicker();
      } else return;
      event.preventDefault();
      event.stopImmediatePropagation();
    },
    true,
  );
  document.addEventListener("pointerdown", (event) => {
    if (picker && !picker.node.contains(event.target) && event.target !== input) closePicker();
  });
}

// "+" in the composer: a file, or a skill.
export function composerAddItems(app) {
  return [
    { label: "Attach a local file\u{2026}", run: () => app.addFiles("draft") },
    canUseSkills(app) && {
      label: "Use a skill\u{2026}",
      run: () => {
        const input = $("#messageInput");
        input.focus();
        const at = input.selectionStart ?? input.value.length;
        openPicker(app, "", { from: { before: input.value.slice(0, at), after: input.value.slice(input.selectionEnd ?? at) } });
      },
    },
  ].filter(Boolean);
}

// ---- the Skills page ---------------------------------------------------------------------------
export const skillsOpen = (app) => app.state.page === "skills";

// One skill, opened from a line in a chat (D326).
export async function openSkill(app, id) {
  app.state.page = "skills";
  Object.assign(skillState(app), { detail: { id }, waiting: false });
  skillState(app).editing = false;
  await loadPage(app);
}

export async function openSkills(app) {
  app.state.page = "skills";
  skillState(app).detail = null;
  skillState(app).waiting = (app.state.view.skillsWaiting ?? 0) > 0;
  skillState(app).editing = false;
  await loadPage(app);
}

async function loadPage(app) {
  const reply = await app.act("skillsPage", {}, { silent: true });
  if (reply.ok) skillState(app).page = reply.result;
  // With nothing chosen, the first one is open.
  const first = skillState(app).waiting ? null : skillState(app).page?.skills[0];
  const open = skillState(app).detail ?? (first ? { id: first.id } : null);
  if (open) {
    const detail = await app.act("skillDetail", { id: open.id }, { silent: true });
    skillState(app).detail = detail.ok ? detail.result : null;
  }
  app.render();
}

async function openDetail(app, id) {
  const reply = await app.act("skillDetail", { id });
  if (!reply.ok) return;
  Object.assign(skillState(app), { detail: reply.result, editing: false, waiting: false });
  app.render();
  $("#skillSide").scrollTop = 0;
}

// Drawn after everything else when the Skills page is open.
export function renderSkillsMode(app) {
  if (!skillsOpen(app)) return;
  const detail = skillState(app).detail;
  $("#headline").textContent = "Skills";
  app.headActs(h("button", { type: "button", class: "edge-btn", onclick: () => openBringIn(app) }, "Bring in skills\u{2026}"), h("button", { type: "button", class: "edge-btn", onclick: () => openNewSkill(app) }, icon("plus"), "New skill"));
  const waiting = skillState(app).page?.waiting ?? [];
  if (waiting.length === 0) skillState(app).waiting = false;
  keepingFocus(() => replace($("#skillsPanel"), listView(app)));
  keepingFocus(() => replace($("#skillSide"), skillState(app).waiting ? h("div", { class: "suggestions" }, waiting.map((suggestion) => suggestCard(app, suggestion))) : detail?.body !== undefined ? detailView(app, detail) : emptySkills(app)));
}

const emptySkills = (app) =>
  (skillState(app).page?.skills ?? skillsOf(app)).length > 0
    ? null
    : h("div", { class: "nothing" }, h("b", { text: "No skills yet" }), h("p", { text: "Bring in the ones you taught Claude Code, or write one. Every AI can use them. A skill says how to work; it never gives an AI a tool." }), h("button", { type: "button", class: "edge-btn", onclick: () => openBringIn(app) }, "Bring in skills\u{2026}"));

function listView(app) {
  const state = skillState(app);
  const page = state.page ?? { skills: skillsOf(app).map((skill) => ({ ...skill, sourceState: null })), waiting: [] };
  const words = state.search.trim().toLowerCase();
  const match = (skill) => !words || skill.name.includes(words) || (skill.description ?? "").toLowerCase().includes(words);
  const shown = page.skills.filter(match);
  // The same box through every redraw, so that typing in it goes on (D362).
  const search = (state.searchBox ??= h("input", { type: "search", placeholder: "Search", "aria-label": "Search skills", value: state.search, oninput: (event) => {
    state.search = event.target.value;
    app.render();
  } }));
  const first = page.waiting[0];
  return [
    h("label", { class: "find-field" }, icon("search"), search),
    first &&
      h(
        "button",
        { type: "button", class: `waits-line${state.waiting ? " on" : ""}`, onclick: () => (Object.assign(state, { waiting: true, detail: null, editing: false }), app.render()) },
        h("span", {}, h("b", { text: `${plural(page.waiting.length, "suggestion")} ${page.waiting.length === 1 ? "waits" : "wait"} for you` }), h("small", { text: `${first.by}: ${first.kind === "new" ? "a new skill" : "a change to"}${first.kind === "new" ? "," : ""} \u{201c}${first.name}\u{201d}` })),
        icon("i-right"),
      ),
    page.skills.length > 0 && shown.length === 0 && h("p", { class: "empty-note", text: "No skill matches." }),
    h(
      "div",
      { class: "pick-list" },
      shown.map((skill) =>
        h(
          "button",
          { type: "button", class: `pick-row skill-row${skill.on ? "" : " off"}${state.detail?.id === skill.id ? " on" : ""}`, onclick: () => openDetail(app, skill.id) },
          icon("skill"),
          h(
            "span",
            {},
            h("b", { text: skill.name }),
            h("small", { class: "one", text: skill.description }),
            h("small", { class: skill.sourceState === "changed" ? "warn-words" : "", text: `${SOURCE[skill.source]}, ${!skill.on ? "off" : skill.sourceState === "changed" ? "changed there" : usedWords(skill)}` }),
          ),
        ),
      ),
    ),
  ];
}

export function toggle(on, label, onChange) {
  return h("button", { type: "button", class: `toggle${on ? "" : " off"}`, role: "switch", "aria-checked": String(on), "aria-label": label, onclick: onChange });
}

function detailView(app, detail) {
  const state = skillState(app);
  // The two boxes of an open editor, the same ones through every redraw, so
  // that what is typed in them stays (D362).
  const editing = state.editing || null;
  const edit = () => {
    state.editing = { when: h("textarea", { class: "when-edit", rows: 3, maxlength: 1000, value: detail.description }), text: h("textarea", { class: "text-edit", maxlength: 60000, value: detail.body }) };
    app.render();
  };
  const save = async () => {
    const reply = await app.act("saveSkill", { id: detail.id, description: editing.when.value, body: editing.text.value });
    if (!reply.ok) return;
    state.editing = false;
    if (reply.result.changed) app.toast(`Saved as version ${detail.version + 1}.`);
    await loadPage(app);
  };
  const flip = () => app.act("setSkillOn", { id: detail.id, on: !detail.on }).then(() => loadPage(app));
  const line = (title, small, ...ends) => h("div", { class: "line" }, h("div", {}, h("b", { text: title }), h("small", {}, small)), ends.length > 0 && h("div", { class: "ends" }, ends));
  const uses = detail.usedIn.map((use) => `\u{201c}${use.goal || "A run"}\u{201d}, step ${use.step}, by ${use.who}`);
  const back = (version) => app.act("restoreSkill", { id: detail.id, version: version.version }).then((reply) => (reply.ok && app.toast(`Back to version ${version.version}, kept as a new version.`), loadPage(app)));
  return h(
    "div",
    { class: "one-thing" },
    h(
      "div",
      { class: "thing-head" },
      h("h2", { text: detail.name }),
      !detail.on && h("small", { text: "Off, so the lead is not offered it" }),
      editing ? h("small", { text: `Becomes version ${detail.version + 1}` }) : h("button", { type: "button", class: "edge-btn", onclick: edit }, icon("i-edit"), "Change"),
      toggle(detail.on, detail.on ? "Switch this skill off" : "Switch this skill on", flip),
    ),
    detail.sourceState === "changed" && h("div", { class: "line said" }, h("div", {}, h("b", { text: `It changed in ${SOURCE_WORDS[detail.source] ?? "its source"}` }), h("small", { text: "Since you brought it in" })), h("div", { class: "ends" }, h("button", { type: "button", class: "edge-btn", onclick: () => openSource(app, detail) }, "See and update"))),
    detail.sourceState === "gone" && h("p", { class: "note", text: "The original is no longer there. Your copy stays." }),
    h("h3", { text: "When to use it" }),
    editing ? editing.when : h("p", { class: "said-when", text: detail.description || "It does not say when to use it, so the lead may not pick it." }),
    h("h3", { text: "What the AI gets" }),
    editing ? editing.text : h("pre", { class: "said-text", text: detail.body }),
    editing && h("div", { class: "edit-acts" }, h("button", { type: "button", class: "primary", onclick: save }, "Save as a new version"), h("button", { type: "button", class: "edge-btn", onclick: () => ((state.editing = false), app.render()) }, "Cancel")),
    line("Where it applies", detail.projects ? detail.projectNames.join(", ") : "Every project", h("button", { type: "button", class: "edge-btn", onclick: () => openScope(app, detail) }, "Change\u{2026}")),
    line("Files with it", detail.files.length === 0 ? "None" : detail.files.map((file) => h("span", { class: "row-line", text: `${file.path}, ${Number(file.chars).toLocaleString("en-US")} characters` }))),
    line("Used lately", uses.length === 0 ? (detail.uses > 0 ? `${plural(detail.uses, "time")}, in messages` : "Not yet") : uses.map((text) => h("span", { class: "row-line", text }))),
    h("h3", { text: "Versions" }),
    h(
      "div",
      { class: "versions-list" },
      [...detail.versions].sort((a, b) => b.version - a.version).map((version) =>
        h(
          "div",
          { class: "line" },
          h("div", {}, h("b", { text: `Version ${version.version}` }), h("small", { text: `${version.madeBy === "brought_in" ? `Brought in${SOURCE_WORDS[detail.source] ? ` from ${SOURCE_WORDS[detail.source]}` : ""}` : (version.version === 1 && version.madeBy === "person" ? "You wrote it" : (MADE_BY[version.madeBy] ?? version.madeBy))}, ${day(version.at)}` })),
          h("div", { class: "ends" }, version.version === detail.version ? h("small", { text: "now" }) : h("button", { type: "button", class: "link", onclick: () => back(version) }, "Go back to this")),
        ),
      ),
    ),
    h("button", { type: "button", class: "edge-btn", onclick: () => removeSkill(app, detail) }, "Remove\u{2026}"),
  );
}

// ---- dialogs -----------------------------------------------------------------------------------
function sheet(title, note, ...body) {
  const dialog = h("dialog", { class: "wide skills-dialog", "aria-label": title }, h("div", { class: "dialog-head" }, h("h2", { text: title }), h("button", { type: "button", class: "icon-btn close", "aria-label": "Close", onclick: () => dialog.close() }, icon("x"))), note && h("p", { class: "dialog-note tight", text: note }), ...body);
  dialog.addEventListener("close", () => dialog.remove());
  document.body.append(dialog);
  dialog.showModal();
  return dialog;
}

async function openBringIn(app) {
  const reply = await app.act("scanSkills", {});
  if (!reply.ok) return;
  const places = reply.result.places;
  const ticked = new Set();
  const showAll = new Set();
  for (const place of places) for (const item of place.items) if (item.state === "new" && place.group !== "anthropic") ticked.add(item.key);
  const groups = h("div", { class: "bring-groups" });
  const go = h("button", { type: "button", class: "primary" });
  const error = h("p", { class: "dialog-error", role: "alert" });
  const itemNote = (item) => (item.state === "same" ? "Already here" : item.state === "changed" ? "Changed since you brought it in. Tick it to update." : item.problem ? item.problem : [item.files > 0 ? `${plural(item.files + 1, "file")}` : "1 file", item.skipped > 0 ? `, ${item.skipped} left out` : ""].join(""));
  const draw = () => {
    replace(
      groups,
      places.map((place) => {
        const count = place.items.filter((item) => ticked.has(item.key)).length;
        const all = showAll.has(place.group + (place.projectId ?? ""));
        const items = all ? place.items : place.items.slice(0, place.group === "anthropic" && count === 0 ? 0 : 6);
        return h(
          "div",
          { class: "bring-group" },
          h("div", { class: "gh", title: place.path }, h("b", { text: place.label }), h("small", { text: place.items.length === 0 ? "None found" : `${place.items.length} found${count === 0 ? "" : `, ${count} ticked`}` })),
          place.group === "anthropic" && place.items.length > 0 && count === 0 && !all && h("p", { class: "bring-note", text: "Claude Code has them already. Bring one in if you want the others to use it too." }),
          items.map((item) => {
            const can = item.state === "new" || item.state === "changed";
            const on = ticked.has(item.key);
            return h(
              "button",
              { type: "button", class: `bring-item${can ? "" : " off"}`, role: "checkbox", "aria-checked": String(on), disabled: !can, title: item.description, onclick: () => (on ? ticked.delete(item.key) : ticked.add(item.key), draw()) },
              h("span", { class: `box${on ? " on" : ""}` }),
              h("span", {}, h("b", { text: item.name }), h("small", { class: item.state === "refused" || item.state === "name_taken" || item.state === "changed" ? "warn" : "", text: itemNote(item) })),
            );
          }),
          items.length < place.items.length && h("button", { type: "button", class: "quiet-btn more", onclick: () => (showAll.add(place.group + (place.projectId ?? "")), draw()) }, `Show all ${place.items.length}`),
        );
      }),
    );
    const n = ticked.size;
    go.textContent = n === 0 ? "Bring in" : `Bring in ${plural(n, "skill")}`;
    go.disabled = n === 0;
  };
  draw();
  const dialog = sheet(
    "Bring in skills",
    "They are copied. The originals are only read.",
    groups,
    h("p", { class: "bring-note", text: "At most 256 KB of text for each. Pictures and large files stay out. So does a skill with a line that looks like a key." }),
    error,
    h("div", { class: "dialog-actions" }, h("button", { type: "button", class: "quiet-btn", onclick: () => dialog.close() }, "Cancel"), go),
  );
  go.onclick = async () => {
    go.disabled = true;
    const done = await app.act("importSkills", { keys: [...ticked] }, { silent: true });
    if (!done.ok) {
      error.textContent = done.message;
      go.disabled = false;
      return;
    }
    dialog.close();
    const said = [done.result.added.length && `${plural(done.result.added.length, "skill")} brought in`, done.result.updated.length && `${done.result.updated.length} updated`, done.result.left.length && `${done.result.left.length} left out: ${done.result.left.map((entry) => `${entry.name ?? "one"} (${entry.why})`).join("; ")}`].filter(Boolean);
    app.toast(said.length ? `${said.join(". ")}.` : "Nothing new to bring in.", done.result.left.length > 0);
    await loadPage(app);
  };
}

function openNewSkill(app) {
  const name = h("input", { type: "text", maxlength: 64, autocomplete: "off", placeholder: "release-notes" });
  const when = h("textarea", { rows: 2, maxlength: 1000, placeholder: "Writing release notes for one of my apps" });
  const body = h("textarea", { rows: 10, maxlength: 60000, placeholder: "How to do it, step by step, as you would tell a new teammate." });
  const error = h("p", { class: "dialog-error", role: "alert" });
  const ok = h("button", { type: "button", class: "primary" }, "Save");
  const dialog = sheet(
    "New skill",
    "It says how to work. It never gives an AI a tool.",
    h("label", { class: "field" }, h("span", { text: "Name" }), name, h("small", { text: "Letters, digits and dashes." })),
    h("label", { class: "field" }, h("span", { text: "When to use it" }), when),
    h("label", { class: "field" }, h("span", { text: "What the AI gets" }), body),
    error,
    h("div", { class: "dialog-actions" }, h("button", { type: "button", class: "quiet-btn", onclick: () => dialog.close() }, "Cancel"), ok),
  );
  ok.onclick = async () => {
    const reply = await app.act("createSkill", { name: name.value, description: when.value, body: body.value }, { silent: true });
    if (!reply.ok) {
      error.textContent = reply.message;
      return;
    }
    dialog.close();
    await openDetail(app, reply.result.id);
  };
  name.focus();
}

// The original's text against the copy, line by line, before the update.
function lineDiff(mine, theirs) {
  const a = mine.split("\n");
  const b = theirs.split("\n");
  if (a.length * b.length > 400_000) return [...a.map((text) => ({ kind: "del", text })), ...b.map((text) => ({ kind: "add", text }))];
  const table = Array.from({ length: a.length + 1 }, () => new Uint16Array(b.length + 1));
  for (let i = a.length - 1; i >= 0; i -= 1) for (let j = b.length - 1; j >= 0; j -= 1) table[i][j] = a[i] === b[j] ? table[i + 1][j + 1] + 1 : Math.max(table[i + 1][j], table[i][j + 1]);
  const out = [];
  let i = 0;
  let j = 0;
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && a[i] === b[j]) out.push({ kind: "", text: a[i++], n: ++j });
    else if (j < b.length && (i >= a.length || table[i][j + 1] >= table[i + 1][j])) out.push({ kind: "add", text: b[j++], n: j });
    else out.push({ kind: "del", text: a[i++] });
  }
  return out;
}

async function openSource(app, detail) {
  const reply = await app.act("skillSource", { id: detail.id });
  if (!reply.ok) return;
  const source = reply.result;
  const lines = lineDiff(source.mineBody, source.body);
  const changed = lines.some((line) => line.kind);
  const ok = h("button", { type: "button", class: "primary", disabled: Boolean(source.problem) }, `Update to it, version ${detail.version + 1}`);
  const dialog = sheet(
    `${detail.name} changed in ${SOURCE_WORDS[detail.source] ?? "its source"}`,
    source.problem ? `It can\u{2019}t come in: ${source.problem}` : "Green is new there, red is only in your copy. Your copy stays as an older version.",
    source.description !== source.mineDescription && h("p", { class: "dialog-note tight" }, h("b", { text: "When to use it, there: " }), source.description),
    h("div", { class: "diff-code source-diff" }, changed ? lines.map((line) => h("div", { class: `l ${line.kind}` }, h("i", { text: line.n ? String(line.n) : "" }), h("b", { class: "sign", text: line.kind === "add" ? "+ " : line.kind === "del" ? "\u{2212} " : "  " }), line.text)) : h("p", { class: "muted", text: "The text is the same; its files or description changed." })),
    h("div", { class: "dialog-actions" }, h("button", { type: "button", class: "quiet-btn", onclick: () => dialog.close() }, "Not now"), ok),
  );
  ok.onclick = async () => {
    const done = await app.act("updateSkillFromSource", { id: detail.id });
    dialog.close();
    if (done.ok) app.toast(done.result.changed ? `Updated: version ${detail.version + 1}.` : "Already the same.");
    await loadPage(app);
  };
}

function openScope(app, detail) {
  const projects = app.state.view.projects.filter((project) => !project.sample);
  const picked = new Set(detail.projects ?? []);
  let every = detail.projects === null;
  const list = h("div", { class: "scope-list" });
  const draw = () =>
    replace(
      list,
      h("label", { class: "check-row" }, h("input", { type: "radio", name: "scope", checked: every, onchange: () => ((every = true), draw()) }), "Every project"),
      h("label", { class: "check-row" }, h("input", { type: "radio", name: "scope", checked: !every, onchange: () => ((every = false), draw()) }), "Only these projects"),
      !every && h("div", { class: "scope-projects" }, projects.length === 0 ? h("p", { class: "muted", text: "You have no projects yet." }) : projects.map((project) => h("label", { class: "check-row" }, h("input", { type: "checkbox", checked: picked.has(project.id), onchange: (event) => (event.target.checked ? picked.add(project.id) : picked.delete(project.id)) }), project.name))),
    );
  draw();
  const error = h("p", { class: "dialog-error", role: "alert" });
  const ok = h("button", { type: "button", class: "primary" }, "Save");
  const dialog = sheet(`Where ${detail.name} applies`, "A chat outside any project counts as every project.", list, error, h("div", { class: "dialog-actions" }, h("button", { type: "button", class: "quiet-btn", onclick: () => dialog.close() }, "Cancel"), ok));
  ok.onclick = async () => {
    const reply = await app.act("setSkillProjects", { id: detail.id, projectIds: every ? null : [...picked] }, { silent: true });
    if (!reply.ok) {
      error.textContent = reply.message;
      return;
    }
    dialog.close();
    await loadPage(app);
  };
}

async function removeSkill(app, detail) {
  const yes = await confirm({ title: `Remove ${detail.name}?`, note: `The lead is no longer offered it, and its versions stay on record.${detail.source === "claude_code" ? " Your Claude Code skill is not touched." : ""}`, yes: "Remove" });
  if (!yes) return;
  const reply = await app.act("removeSkill", { id: detail.id });
  if (!reply.ok) return;
  skillState(app).detail = null;
  app.toast(`${detail.name} removed.`);
  await loadPage(app);
}
