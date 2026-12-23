// What the lead makes, on screen (H7, D326, design/h7-lead-makes): a skill
// it kept by itself with Undo, its suggestion of a program of tools with
// Make it, and the end of a run in Your tools with the program, its tools,
// its check and its whole code, and Add it.
//
// The page names a suggestion, a run and a program's name, never a path or a
// command. A press that keeps, makes or adds is a real press of the pointer
// on a control that has been on screen a second.

import { $, askHead, h, icon, putWords } from "./dom.js";
import { confirm, showText } from "./dialogs.js";
import { openSkill, suggestCard } from "./skills.js";
import { waitButton } from "./seen.js";

const real = (event) => event.isTrusted && event.detail >= 1;
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const firstLine = (text, max = 60) => {
  const one = String(text ?? "").split("\n").map((line) => line.trim()).find(Boolean) ?? "";
  return one.length > max ? `${one.slice(0, max - 1)}\u{2026}` : one;
};

const cards = new Map();

// ---- skills ------------------------------------------------------------------------------------
// Kept by the lead by itself, said once, with See it and Undo (design C).
function keptLine(app, one) {
  const key = `kept:${one.id}:${one.state}:${one.undoable}`;
  if (cards.has(key)) return cards.get(key);
  const what = one.kind === "new" ? ["Kept a new skill, ", h("b", { text: one.name }), `: \u{201c}${firstLine(one.description || one.text)}\u{201d}`] : ["Kept a change to ", h("b", { text: one.name }), `: \u{201c}${firstLine(one.add)}\u{201d}`];
  const undone = one.state === "undone";
  const line = h(
    "div",
    { class: "saved-line", dataset: { suggestion: one.id } },
    icon("skill"),
    h("span", {}, ...(undone ? ["Undone: ", ...what.slice(1)] : [`${one.by} `, ...what.map((part, index) => (index === 0 ? part.charAt(0).toLowerCase() + part.slice(1) : part))])),
    !undone && one.skillId && h("button", { type: "button", class: "link", onclick: () => openSkill(app, one.skillId) }, "See it"),
    !undone &&
      one.undoable &&
      h(
        "button",
        {
          type: "button",
          class: "link",
          onclick: async (event) => {
            if (!real(event)) return;
            // Taken now: once something is waited for, the event no longer names it.
            const button = event.currentTarget;
            button.disabled = true;
            const reply = await app.act("undoSuggestion", { id: one.id }, { silent: true });
            const result = reply.result ?? {};
            if (!reply.ok || result.ok === false) {
              button.disabled = false;
              app.toast(result.message ?? reply.message, true);
            } else app.toast("Undone. The lead asks before it keeps a skill again.");
          },
        },
        "Undo",
      ),
  );
  cards.set(key, line);
  return line;
}

// ---- a program of tools the lead suggests (design E) -------------------------------------------
function toolSuggestionCard(app, one) {
  const key = `tsg:${one.id}:${one.state}`;
  if (cards.has(key)) return cards.get(key);
  const waiting = one.state === "waiting";
  const decide = async (make, event) => {
    const card = event.currentTarget.closest(".suggest-card");
    for (const button of card.querySelectorAll("button")) {
      button.dataset.busy = "1";
      button.disabled = true;
    }
    const reply = await app.act(make ? "makeTool" : "dismissToolSuggestion", { id: one.id }, { silent: true });
    const result = reply.result ?? {};
    if (!reply.ok || result.ok === false) {
      app.toast(result.message ?? reply.message, true);
      for (const button of card.querySelectorAll("button")) {
        button.dataset.busy = "0";
        button.disabled = false;
      }
      return;
    }
    if (make) {
      await app.showTab("conversation");
      $("#messageInput")?.focus();
    } else app.toast("Left for now. It is not suggested again.");
  };
  const card = h(
    "div",
    { class: `ask-card suggest-card${waiting ? "" : " decided"}`, dataset: { toolSuggestion: one.id } },
    askHead(waiting ? `${one.by} suggests` : "A tool", waiting ? `Make a tool, \u{201c}${one.name}\u{201d}?` : one.name),
    h("div", { class: "why", text: `${one.does} ${one.why}` }),
    h(
      "div",
      { class: "ask-acts" },
      waiting && waitButton(`tsg:${one.id}:make`, "Make it", false, (event) => decide(true, event)),
      waiting && waitButton(`tsg:${one.id}:no`, "Not now", false, (event) => decide(false, event)),
      h("small", { class: "note", text: waiting ? "A team writes it in Your tools. You add it after." : one.state === "made" ? "Made into a Team Lead chat in Your tools, waiting for your Send." : "Not now. It is not suggested again." }),
    ),
  );
  cards.set(key, card);
  return card;
}

// ---- the end of a run in Your tools (designs F and G) ------------------------------------------
const toolCards = new Map();
function toolCardHolder(app, run) {
  const key = `${run.id}:${run.copy?.state ?? ""}:${run.copy?.latest ?? ""}:${run.checks.length}`;
  let held = toolCards.get(run.id);
  if (held && held.key === key) return held.node;
  const node = held?.node ?? h("div", { class: "tool-cards", dataset: { run: run.id } });
  held = { key, node };
  toolCards.set(run.id, held);
  if (!node.firstChild) node.replaceChildren(h("p", { class: "muted-line", text: "Reading the program in the sandbox\u{2026}" }));
  app
    .act("toolCard", { runId: run.id }, { silent: true })
    .then((reply) => {
      if (toolCards.get(run.id) !== held) return;
      const result = reply.result ?? {};
      if (!reply.ok) return node.replaceChildren(h("p", { class: "muted-line", text: reply.message }));
      node.replaceChildren(...(result.programs ?? []).map((program) => programCard(app, run, result, program)));
      if ((result.programs ?? []).length === 0 && result.state === "ready") node.replaceChildren(h("p", { class: "muted-line", text: "This run made no program in tools/<name>/server.mjs." }));
    })
    .catch(() => {});
  return node;
}

const judgedOf = (run) => (run.judges?.lines ?? []).some((line) => line.kind === "judged" && line.approved);

function programCard(app, run, card, program) {
  const check = card.check;
  const pill = check ? `${check.state === "passed" ? "Test passed" : check.state === "failed" ? "Test failed" : "Not tested"}${check.current ? "" : ", not on the last change"}${judgedOf(run) ? ", judged" : ""}` : "Not tested";
  const added = card.state === "brought";
  const reads = program.tools.filter((tool) => tool.readOnly).length;
  const confirmBox = h("div", { class: "ask-card", hidden: true });
  const showCode = async () => {
    const reply = await app.act("toolCode", { runId: run.id, name: program.name }, { silent: true });
    const result = reply.result ?? {};
    if (!reply.ok || result.ok === false) return app.toast(result.message ?? reply.message, true);
    showText({ title: `tools/${program.name}/server.mjs`, text: result.text, facts: [["Lines", String(result.lines)], ["Written by", `the team of this run, from the app\u{2019}s skeleton`]] });
  };
  const add = async (event) => {
    const button = event.currentTarget;
    button.dataset.busy = "1";
    button.disabled = true;
    const reply = await app.act("addTool", { runId: run.id, name: program.name }, { silent: true });
    const result = reply.result ?? {};
    if (!reply.ok || result.ok === false) {
      app.toast(result.message ?? reply.message, true);
      button.dataset.busy = "0";
      button.disabled = false;
      return;
    }
    app.toast(`Added: ${program.name}, version ${result.version}. Every AI has its tools that are not off, from the next message.`);
    toolCards.delete(run.id);
    app.render();
  };
  const openConfirm = () => {
    confirmBox.replaceChildren(
      askHead("A new program", `Add ${program.name}?`, "Always asks"),
      h(
        "dl",
        { class: "what" },
        h("dt", { text: "Runs" }),
        h("dd", { text: `node tools/${program.name}/server.mjs, written by this run\u{2019}s team` }),
        h("dt", { text: "Tools" }),
        h("dd", { text: `${program.tools.length}${reads === program.tools.length && reads > 0 ? `, ${program.tools.length === 1 ? "it only reads" : "all only read"}: start as Does it` : reads > 0 ? `: ${reads} only read and start as Does it, the rest ask you` : ": each asks you"}` }),
        h("dt", { text: "Code" }),
        h("dd", { text: `${plural(program.lines, "line")}${check?.state === "passed" ? "; its test passed in the sandbox" : ""}` }),
      ),
      h(
        "div",
        { class: "ask-acts" },
        waitButton(`add:${run.id}:${program.name}:${Date.now()}`, "Add it", false, add),
        h("button", { type: "button", class: "quiet-btn", onclick: () => (confirmBox.hidden = true) }, "No"),
        h("small", { text: "Remove it any time in Services" }),
      ),
    );
    confirmBox.hidden = false;
  };
  const askChange = () => {
    putWords(`Change the program ${program.name}: `);
  };
  const throwAway = async () => {
    if (!(await confirm({ title: `Throw ${program.name} away?`, note: "The run\u{2019}s copy is removed. Nothing was added, and Your tools stays as it is.", yes: "Throw it away" }))) return;
    const reply = await app.act("removeCopy", { runId: run.id }, { silent: true });
    const result = reply.result ?? {};
    if (!reply.ok || result.ok === false) app.toast(result.message ?? reply.message, true);
    toolCards.delete(run.id);
  };
  return h(
    "div",
    { class: "program-card", dataset: { program: program.name } },
    h("div", { class: "done-head" }, icon("cube"), h("b", { text: program.update ? `${program.name}, version ${program.version}` : `A new program of tools, ${program.name}` }), h("small", { text: added ? `Added, version ${program.version}` : pill })),
    h(
      "div",
      { class: "facts" },
      h("span", { text: "Runs" }),
      h("span", { text: `node tools/${program.name}/server.mjs, on this PC, with your rights` }),
      h("span", { text: "Tools" }),
      h("span", { text: program.why ? `not read: ${program.why}` : added ? `${program.tools.length}, as it said when you added it` : `${program.tools.length}, as the program says in the sandbox` }),
    ),
    program.tools.length > 0 && h("div", { class: "tool-list" }, ...program.tools.map((tool) => h("div", { class: "mcp-tool" }, h("span", {}, h("b", { text: tool.name }), h("small", { text: `${tool.description}${tool.readOnly ? " Only reads." : ""}` })), h("small", { text: tool.readOnly ? "Does it" : "Asks" })))),
h("p", { class: "note", text: `${plural(program.lines, "line")} of code, from the app\u{2019}s skeleton` }),
    !added &&
      h(
        "div",
        { class: "acts" },
        h("button", { type: "button", class: "edge-btn", onclick: openConfirm }, "Add it\u{2026}"),
        h("button", { type: "button", class: "edge-btn", onclick: showCode }, "Show the whole code"),
        h("button", { type: "button", class: "quiet-btn", onclick: askChange }, "Ask the lead to change it"),
        h("button", { type: "button", class: "quiet-btn", onclick: throwAway }, "Throw it away"),
      ),
    added && h("div", { class: "acts" }, h("button", { type: "button", class: "edge-btn", onclick: showCode }, "Show the whole code"), h("small", { class: "note", text: program.update ? "A tool new or changed since you looked is off until you look at it in Services." : "It is in Services \u{203a} Programs." })),
    confirmBox,
  );
}

// Everything of what the lead makes that goes after a run.
export function makesNodes(app, run) {
  const nodes = [];
  for (const one of run.suggestions ?? []) {
    if (one.how === "itself") nodes.push(keptLine(app, one));
    else if (one.state === "waiting" || !run.open) nodes.push(suggestCard(app, one));
  }
  if (run.toolSuggestion && !run.open) nodes.push(toolSuggestionCard(app, run.toolSuggestion));
  if (run.inTools && !run.open && run.copy && ["ready", "brought"].includes(run.copy.state)) nodes.push(toolCardHolder(app, run));
  return nodes;
}
