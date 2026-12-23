// Settings, Your setup (H7, bringing in your own setup, D305): what each AI
// brings from its own app, and the person's yes or no to each plugin and
// server, and the memories of their other apps brought in. Built from
// design/h7-own-setup, screens A, B, D, E, G and I.

import { $, askHead, h, lineOf, replace, tableOf } from "./dom.js";
import { programCard } from "./services.js";

const real = (event) => event.isTrusted && event.detail >= 1;
const AI_NAMES = { claude: "Claude", codex: "ChatGPT", gemini: "Gemini" };
const PROGRAM = { claude: "Claude Code", codex: "Codex", gemini: "Antigravity" };
const RULES_FILE = { claude: ["CLAUDE.md", "your home folder"], codex: ["AGENTS.md", ".codex"], gemini: ["GEMINI.md", ".gemini"] };
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const CARD_VISIBLE_MS = 1_000;
// What each AI brings from its own app, one column each.
function foundTable(page, items) {
  const AIS = ["claude", "codex", "gemini"];
  const of = (ai, kind) => {
    const mine = items.filter((item) => item.kind === kind && item.ais.includes(ai));
    if (mine.length === 0) return "None";
    const on = mine.filter((item) => item.state === "on").length;
    const waits = mine.filter((item) => item.state === "waiting").length;
    const said = [on && `${on} on`, waits && `${waits} wait${waits === 1 ? "s" : ""}`, mine.length - on - waits > 0 && `${mine.length - on - waits} off`].filter(Boolean).join(", ");
    return h("span", { title: mine.map((item) => item.label).join(", "), text: said });
  };
  const has = (ai, words) => (page.found?.[ai]?.found === false ? "" : words(page.found?.[ai]));
  return tableOf("setup", ["", ...AIS.map((ai) => [h("i", { class: `sq ai-${AI_NAMES[ai].toLowerCase()}`, "aria-hidden": "true" }), AI_NAMES[ai]])], [
    ["Program", ...AIS.map((ai) => (page.found?.[ai]?.found === false ? h("span", { class: "tag bad", text: "Not found" }) : PROGRAM[ai]))],
    ["Your rules", ...AIS.map((ai) => has(ai, (one) => (one?.rules ? h("span", { title: `In ${RULES_FILE[ai][1]}`, text: `${RULES_FILE[ai][0]}, ${plural(one.rules, "line")}` }) : "None found")))],
    ["Skills", ...AIS.map((ai) => has(ai, (one) => (one?.skills ? `${one.skills}, on` : "None")))],
    ["Plugins", ...AIS.map((ai) => has(ai, () => of(ai, "plugin")))],
    ["MCP servers", ...AIS.map((ai) => has(ai, () => of(ai, "server")))],
  ]);
}

// A server with the person's yes that ChatGPT or Gemini has in its own app
// reaches them as a program of Services: looked at with every tool shown,
// and added only on their Add it.
function forTheOthers(app, item, page) {
  const others = item.ais.filter((ai) => ai === "codex" || ai === "gemini");
  if (item.kind !== "server" || item.state !== "on" || others.length === 0 || !page.programs) return null;
  const who = others.map((ai) => AI_NAMES[ai]).join(" and ");
  if (item.inServices) return h("p", { class: "muted small", text: `${who} use it as your program in Services, by the rule of each tool there.` });
  const card = h("div", {});
  const error = h("p", { class: "tool-grid-error", role: "alert" });
  const look = h("button", { type: "button", class: "edge-btn" }, "Show its tools");
  look.onclick = async (event) => {
    if (!real(event)) return;
    error.textContent = "";
    look.disabled = true;
    look.textContent = "Looking\u{2026}";
    const reply = await app.act("previewOwnServer", { id: item.id }, { silent: true });
    look.disabled = false;
    look.textContent = "Show its tools";
    if (!reply.ok) {
      error.textContent = reply.message ?? "";
      return;
    }
    replace(card, programCard(app, reply.result, async (done) => {
      if (!done.ok) {
        error.textContent = done.message ?? "";
        return;
      }
      await renderOwnSetup(app);
    }, () => replace(card)));
  };
  return h("div", { class: "own-others" }, h("p", { class: "muted small", text: `For ${who}, Conclavier runs it as one of your programs, as your own app starts it. Look at its tools, then add it.` }), h("div", { class: "thing-foot" }, look), card, error);
}

function decision(app, item, page = {}) {
  const where = item.ais.map((ai) => AI_NAMES[ai] ?? ai).join(" and ");
  const words = item.state === "on" ? `${where} may use it. Its tools that do more than read ask you each time.` : item.state === "off" ? "The AIs do not have it in Conclavier." : `From ${item.ais.map((ai) => PROGRAM[ai] ?? ai).join(" and ")}`;
  const press = (text, state) => h("button", { type: "button", class: "edge-btn", onclick: (event) => real(event) && decide(app, item.id, state, event.currentTarget) }, text);
  return h("div", { class: "own-item" }, lineOf(`${item.kind === "plugin" ? "Plugin" : "MCP server"} \u{201c}${item.label}\u{201d}${item.state === "waiting" ? "" : item.state === "on" ? ", on" : ", off"}`, words, item.state !== "on" && press("Use it", "on"), item.state !== "off" && press("Keep it off", "off")), forTheOthers(app, item, page));
}

// ---- memories from the other apps (screens D, E, G, I) ---------------------------------
const when = (iso) => {
  const date = iso ? new Date(iso) : null;
  return date && !Number.isNaN(date.getTime()) ? date.toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }) : "";
};
const month = (iso) => {
  const date = iso ? new Date(iso) : null;
  return date && !Number.isNaN(date.getTime()) ? date.toLocaleDateString("en-GB", { month: "long", year: "numeric" }) : "";
};
let memoryTimer = null;
let goingThrough = false;

function tally(counts, open, waiting) {
  const n = (value) => Number(value ?? 0).toLocaleString("en-US");
  return [`${n(counts.read)} read`, counts.checked && `${n(counts.checked)} of Conclavier\u{2019}s own checked`, `${n(counts.brought)} came in`, `${n(counts.same)} were the same`, waiting.notes && `${n(waiting.notes)} wait for ${plural(waiting.folders, "folder")} to be a project`].filter(Boolean).join(", ");
}

function conflictCard(app, conflict, index, total) {
  const side = (one) => h("div", { class: "side" }, h("small", { text: [one.label, month(one.at)].filter(Boolean).join(", ") }), h("span", { text: one.text }));
  const error = h("p", { class: "tool-grid-error", role: "alert" });
  const own = h("div", { class: "mem-own", hidden: true });
  // A card is answered only after it has been seen for a second: the second
  // click of a double click never decides the next card (review of D307).
  const shownAt = Date.now();
  const seen = () => Date.now() - shownAt >= CARD_VISIBLE_MS;
  const choose = async (choice, button, text = null) => {
    if (!seen()) return;
    button.disabled = true;
    error.textContent = "";
    const reply = await app.act("decideMemory", { id: conflict.id, choice, ...(text !== null ? { text } : {}) }, { silent: true });
    if (!reply.ok) {
      button.disabled = false;
      error.textContent = reply.message ?? "";
      return;
    }
    await renderMemories(app);
  };
  const button = (words, choice) => h("button", { type: "button", class: "pick-btn", disabled: true, onclick: (event) => real(event) && choose(choice, event.currentTarget) }, words);
  const write = h("button", { type: "button", class: "pick-btn", disabled: true }, "Write my own");
  write.onclick = (event) => {
    if (!real(event) || !seen()) return;
    const box = h("textarea", { rows: 3, maxlength: 600, "aria-label": "Your own note" });
    const keep = h("button", { type: "button", class: "primary" }, "Keep my words");
    keep.onclick = (press) => real(press) && choose("own", press.currentTarget, box.value);
    replace(own, box, h("div", { class: "ask-acts" }, keep));
    own.hidden = false;
    box.focus();
  };
  const card = h(
    "div",
    { class: "ask-card mem-conflict" },
    askHead("These two disagree", "Which one is right?", [`${index + 1} of ${total}`, conflict.project].filter(Boolean).join(", ")),
    h("div", { class: "sides" }, side(conflict.left), side(conflict.right)),
    h("div", { class: "ask-acts" }, button("Keep the left one", "left"), button("Keep the right one", "right"), button("Both, for different things", "both"), write),
    own,
    error,
  );
  setTimeout(() => {
    for (const each of card.querySelectorAll(".ask-acts button")) each.disabled = false;
  }, CARD_VISIBLE_MS + 20);
  return card;
}

async function renderMemories(app) {
  // Under Imports only Update is shown, and what comes first is a page of its own.
  const box = $("#ownMemories") ?? h("div");
  clearTimeout(memoryTimer);
  const reply = await app.act("ownMemories", {}, { silent: true });
  if (!reply.ok) {
    replace(box, h("p", { class: "tool-grid-error", role: "alert", text: reply.message ?? "Your memories could not be read." }));
    return;
  }
  const state = reply.result;
  const error = h("p", { class: "tool-grid-error", role: "alert" });
  const press = async (event) => {
    if (!real(event)) return;
    const button = event.currentTarget;
    button.disabled = true;
    // The first time only memories; afterwards Update also brings Claude Code's and Codex's new chats.
    const done = await app.act(state.last ? "updateOwnSetup" : "bringInMemories", {}, { silent: true });
    if (!done.ok) {
      button.disabled = false;
      error.textContent = done.message ?? "";
      return;
    }
    await renderMemories(app);
    await renderCodex(app);
  };
  const cc = state.sources.claudeCode;
  const rules = state.sources.rules.map((one) => one.name);
  const last = state.last;
  const open = state.conflicts.length;
  const found = [cc.notes ? `Claude Code, ${plural(cc.notes, "note")} in ${plural(cc.folders, "folder")}` : "No notes of Claude Code found", rules.length && `checked against ${rules.join(", ")}`].filter(Boolean).join(", ");
  const parts = [h("h3", { class: "own-head", text: "Memories from your other apps" })];
  if (state.busy) {
    parts.push(lineOf(last?.sorter ? `Sorting with ${last.sorter}` : "Reading your memories", "Notes that say the same are merged. Any that disagree wait for you."));
    memoryTimer = setTimeout(() => renderMemories(app), 2000);
  } else if (!last) {
    parts.push(lineOf("On this PC", `${found}. Reads only: nothing there changes.`, h("button", { type: "button", class: "edge-btn", onclick: press }, "Bring in")));
  } else if (last.state === "not_sorted") {
    parts.push(lineOf("Nothing came in", `${last.failure ?? "They were not sorted."} Your notes are as they were.`, h("button", { type: "button", class: "edge-btn", onclick: press }, "Try again")));
  } else {
    parts.push(lineOf("On this PC", `${tally(last.counts, open, state.waiting)}. Last brought in ${when(last.at)}.`));
  }
  if (!state.busy && last && open > 0) parts.push(goingThrough ? conflictCard(app, state.conflicts[0], 0, open) : lineOf(`They disagree in ${plural(open, "place")}`, "Each waits for you", h("button", { type: "button", class: "primary", onclick: (event) => { if (real(event)) { goingThrough = true; renderMemories(app); } } }, `Go through the ${open}`)));
  if (!open) goingThrough = false;
  replace(box, parts, error);
  // The same press under Imports, for all of them at once.
  replace($("#ownUpdate"), last && !state.busy && last.state !== "not_sorted" && [h("h3", { class: "own-head", text: "All of them" }), lineOf("Update from your other apps", `Last brought in ${when(last.at)}. New chats of Claude Code and Codex, and new memories. It never runs by itself.`, h("button", { type: "button", class: "edge-btn", onclick: press }, "Update"))]);
}

async function renderOwnSetup(app) {
  const list = $("#ownSetupList");
  const reply = await app.act("ownSetupPage", {}, { silent: true });
  const page = reply.result ?? {};
  if (!reply.ok) {
    replace(list, h("p", { class: "tool-grid-error", role: "alert", text: reply.message ?? "Your setup could not be read." }));
    return;
  }
  const items = page.items ?? [];
  const waiting = items.filter((item) => item.state === "waiting");
  const decided = items.filter((item) => item.state !== "waiting");
  replace(
    list,
    foundTable(page, items),
    waiting.length > 0 && [h("h3", { class: "own-head", text: `Waits for your yes, ${waiting.length}` }), waiting.map((item) => decision(app, item, page))],
    decided.length > 0 && [
      h("h3", { class: "own-head", text: "Decided" }),
      lineOf("Plugins and servers you decided on", `${decided.filter((item) => item.state === "on").length} on, ${decided.filter((item) => item.state === "off").length} off`, h("button", { type: "button", class: "quiet-btn", onclick: () => ((seeDecided = !seeDecided), renderOwnSetup(app)) }, seeDecided ? "Hide" : "Show")),
      seeDecided && decided.map((item) => decision(app, item, page)),
    ],
    h("p", { class: "tool-grid-error", id: "ownSetupError", role: "alert" }),
    h("div", { id: "ownMemories" }),
  );
  await renderMemories(app);
}
let seeDecided = false;

// The exports the person downloads (D307): one press opens the system's
// dialog; the files are read on that press, and what came in is told.
const EXPORT_ROWS = [
  ["claude_ai", "claude.ai", "In claude.ai: Settings, Privacy, Export data. Download every file its email lists."],
  ["chatgpt", "ChatGPT", "In ChatGPT: Settings, Data controls, Export data. The ZIP its email links to."],
  ["gemini", "Gemini", "In Google Takeout: \u{201c}My Activity\u{201d} with Gemini Apps, as JSON."],
];
let exportResult = null;
let codexTimer = null;
async function renderExports(app) {
  const box = $("#ownExports");
  if (!box) return;
  const reply = await app.act("exportState", {}, { silent: true });
  const state = reply.result ?? { chats: {}, busy: false };
  const error = h("p", { class: "tool-grid-error", role: "alert" });
  const choose = async (event) => {
    if (!real(event)) return;
    for (const button of box.querySelectorAll("button")) button.disabled = true;
    replace(error, "Reading your export\u{2026}");
    const done = await app.act("bringInExport", {}, { silent: true });
    if (!done.ok) {
      for (const button of box.querySelectorAll("button")) button.disabled = false;
      replace(error, done.message ?? "The export could not be read.");
      return;
    }
    if (!done.result?.canceled) exportResult = done.result;
    await renderExports(app);
    await renderMemories(app);
  };
  const many = (n, words) => `${Number(n ?? 0).toLocaleString("en-US")} ${words}`;
  const result = exportResult
    ? h("div", { class: "came-in" }, h("b", { text: "What came in" }), h("dl", { class: "facts" }, [["Chats", [many(exportResult.chats, "came in"), many(exportResult.grew, "grew"), many(exportResult.already, "were in already")].join(", ")], ["Notes to sort", many(exportResult.memories, "").trim()], exportResult.projectsMade + exportResult.projectsMatched > 0 && ["Projects", many(exportResult.projectsMade + exportResult.projectsMatched, "").trim()]].filter(Boolean).map(([name, words]) => [h("dt", { text: name }), h("dd", { text: words })])))
    : null;
  const notes = exportResult
    ? [
        exportResult.apps.length === 0 && exportResult.chats === 0 && exportResult.memories === 0 ? h("p", { class: "tool-grid-error", text: "Nothing in these files was a chat or a memory of claude.ai, ChatGPT or the Gemini app." }) : null,
        exportResult.unknown.length ? h("small", { class: "exp-note", text: `Not read, not a kind Conclavier knows: ${exportResult.unknown.join(", ")}` }) : null,
        exportResult.groupChats ? h("small", { class: "exp-note", text: `Not brought in: ${plural(exportResult.groupChats, "group chat")} of ChatGPT. Its export does not say who wrote which message.` }) : null,
        exportResult.leftOut ? h("small", { class: "exp-note", text: `Left out on purpose: ${plural(exportResult.leftOut, "file")} of account details, settings, sign-in history, time spent, or lists of files and links, which are not chats or memory.` }) : null,
        exportResult.problems.length ? h("small", { class: "exp-note", text: `Could not be read: ${exportResult.problems.join("; ")}` }) : null,
        exportResult.hidden ? h("small", { class: "exp-note", text: `${plural(exportResult.hidden, "line")} that looked like a password or key ${exportResult.hidden === 1 ? "was" : "were"} left out.` }) : null,
      ]
    : null;
  replace(
    box,
    h("h3", { class: "own-head", text: "Exports you download" }),
    EXPORT_ROWS.map(([key, name, how]) =>
      lineOf(
        name,
        [state.chats?.[key] ? `${plural(state.chats[key], "chat")} in` : "None yet", h("span", { class: "row-line how", hidden: !howOpen.has(key), text: how })],
        h("button", { type: "button", class: "quiet-btn", "aria-expanded": String(howOpen.has(key)), onclick: (event) => {
          const words = event.currentTarget.closest(".line").querySelector(".how");
          words.hidden = !words.hidden;
          event.currentTarget.setAttribute("aria-expanded", String(!words.hidden));
          if (words.hidden) howOpen.delete(key);
          else howOpen.add(key);
        } }, "How to export"),
        h("button", { type: "button", class: "edge-btn", onclick: choose, disabled: state.busy }, "Choose the files\u{2026}"),
      ),
    ),
    result,
    notes,
    error,
  );
}
const howOpen = new Set();

// Codex Desktop's chats on this PC (D309).
async function renderCodex(app) {
  const row = $("#ownCodex");
  if (!row) return;
  clearTimeout(codexTimer);
  const codex = (await app.act("codexChats", {}, { silent: true })).result ?? null;
  if (!codex?.available) {
    replace(row);
    return;
  }
  if (codex.busy) codexTimer = setTimeout(() => renderCodex(app), 2000);
  const error = h("p", { class: "tool-grid-error", role: "alert" });
  const bring = async (event) => {
    if (!real(event)) return;
    const button = event.currentTarget;
    button.disabled = true;
    const done = await app.act("bringInCodexChats", {}, { silent: true });
    if (!done.ok) {
      button.disabled = false;
      replace(error, done.message ?? "Your Codex chats could not be read.");
      return;
    }
    await renderCodex(app);
  };
  const words = codex.busy
    ? "Bringing them in\u{2026} Codex keeps long chats, so this can take a few minutes."
    : codex.pressed
      ? `${plural(codex.inHere, "chat")} in Conclavier${codex.last ? `, ${codex.last.chats} new and ${codex.last.grew} grown last time` : ""}. Update brings new ones.`
      : `${plural(codex.chats, "chat")} you had in Codex Desktop. Only your words and Codex\u{2019}s answers come in; approval reviews and helper threads stay out.`;
  replace(row, lineOf("Codex", words, codex.pressed || codex.busy ? null : h("button", { type: "button", class: "edge-btn", onclick: bring }, "Bring them in")), error);
}

async function decide(app, id, state, button) {
  button.disabled = true;
  const reply = await app.act("decideOwnSetup", { id, state }, { silent: true });
  if (!reply.ok) {
    button.disabled = false;
    const box = $("#ownSetupError");
    if (box) box.textContent = reply.message ?? "";
    return;
  }
  await renderOwnSetup(app);
}

export function initOwnSetup(app) {
  for (const tab of document.querySelectorAll('#settingsPage [role=tab][data-section="ownsetup"]')) tab.addEventListener("click", () => renderOwnSetup(app));
  for (const tab of document.querySelectorAll('#settingsPage [role=tab][data-section="imports"]'))
    tab.addEventListener("click", async () => {
      await renderExports(app);
      await renderCodex(app);
      await renderMemories(app);
    });
}
