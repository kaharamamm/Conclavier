// The person's services on screen (H6): the Services page, adding a service,
// and a website of Services as a tab of a project.
//
// The page names a service by its id, never an address or a path. A key is
// pasted once into a field that is cleared at once, and never shown again;
// "Use the key on this computer" names nothing: the main process knows which
// name to read. A website runs in a view the main process owns: the page
// only says where on screen it goes.

import { plain } from "./logic.js";
import { $, askHead, h, icon, keepingFocus, putWords, replace, segOf, switchOf } from "./dom.js";
import { confirm, showText } from "./dialogs.js";
import { chatAskCard } from "./chatasks.js";

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const day = (iso) => (iso ? `${new Date(iso).getDate()} ${MONTHS[new Date(iso).getMonth()]}` : "");
const clockOf = (iso) => (iso ? new Date(iso).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) : "");
const num = (n) => Number(n).toLocaleString("en-US");
const KIND_ICON = { audio: "sound", image: "image", video: "film", "3d model": "cube", file: "file" };

const serviceState = (app) => (app.state.services ??= { page: null, open: null, adding: false });

// ---- the Services page -------------------------------------------------------------------------
export const servicesOpen = (app) => app.state.page === "services";

export async function openServices(app) {
  app.state.page = "services";
  await loadPage(app);
}

// A key being pasted is only ever in its own field, which is the same one
// through every redraw. It is emptied when the person goes elsewhere (D362).
function dropKeyField(state) {
  if (!state.keyField) return;
  state.keyField.input.value = "";
  state.keyField = null;
}

export function leaveServices(app) {
  if (app.state.page !== "services") return;
  dropKeyField(serviceState(app));
  app.state.page = null;
}

async function loadPage(app) {
  const reply = await app.act("servicesPage", {}, { silent: true });
  if (reply.ok) serviceState(app).page = reply.result;
  const state = serviceState(app);
  const all = [...(state.page?.apis ?? []), ...(state.page?.websites ?? []), ...(state.page?.programs ?? [])];
  if (!all.some((one) => one.id === state.open)) state.open = all[0]?.id ?? null;
  app.render();
}

export function renderServicesMode(app) {
  const state = serviceState(app);
  if (!servicesOpen(app)) return dropKeyField(state);
  $("#headline").textContent = "Services";
  const page = state.page ?? { apis: [], websites: [], programs: [], list: [] };
  const open = [...page.apis, ...page.websites, ...(page.programs ?? [])].find((one) => one.id === state.open) ?? null;
  if (state.keyField?.id !== open?.id || open?.key?.kept) dropKeyField(state);
  app.headActs(h("button", { type: "button", class: "edge-btn", onclick: () => openAdd(app) }, icon("plus"), "Add a service"));
  replace($("#servicesPanel"), listView(app, page));
  keepingFocus(() => replace($("#serviceSide"), open ? detailView(app, open, page) : emptySide(app)));
}

const makesWords = (one) => one.makes.map((made) => made.words.replace(/^(a|an) /, "")).join(", ");
const upper = (text) => text.replace(/^./, (c) => c.toUpperCase());

function svcRow(app, one, mark, words, end) {
  const state = serviceState(app);
  return h(
    "button",
    { type: "button", class: `pick-row svc-row${state.open === one.id ? " on" : ""}`, onclick: () => ((state.open = one.id), app.render()) },
    icon(mark),
    h("span", {}, h("b", { text: one.name }), h("small", { text: words })),
    end,
  );
}
const needs = (text, kind = "wait") => h("span", { class: `tag ${kind}`, text });

function listView(app, page) {
  const group = (title, list, none) => h("div", { class: "pick-group" }, h("h3", { text: title }), list.length ? list : h("p", { class: "none", text: none }));
  return [
    group(
      "Can make things",
      page.apis.map((one) => svcRow(app, one, KIND_ICON[one.makes[0]?.kind] ?? "plug", upper(makesWords(one)), !one.key?.kept ? needs("Needs its key", "bad") : one.checkOk === false ? needs("Did not answer", "bad") : one.credits ? h("em", { text: `${num(one.credits.left)} left` }) : null)),
      "None yet. ElevenLabs is on Conclavier\u{2019}s list, for sounds, voices and music.",
    ),
    group("Websites", page.websites.map((one) => svcRow(app, one, "globe", one.tabs.length ? `Tab of ${one.tabs.map((tab) => tab.name).join(", ")}` : "Not a tab of any project yet", null)), "None yet. A website opens as a tab of the projects you choose."),
    group("Programs with tools", (page.programs ?? []).map((one) => programRow(app, one)), "None yet. A program such as Blender gives the AIs its tools, each by your rule."),
  ];
}

const emptySide = (app) => h("div", { class: "nothing" }, h("b", { text: "No services yet" }), h("p", { text: "Something that makes sounds or models, a website you use, or a program with tools." }), h("button", { type: "button", class: "edge-btn", onclick: () => openAdd(app) }, "Add a service"));

// One service, open on the right: what it is, line by line.
const fact = (rows) => (label, value, small = null, extra = null) => rows.push(h("dt", { text: label }), h("dd", {}, value, small && h("small", { text: small }), extra));

// ---- a program that offers tools (D266) ------------------------------------------------------
const RULE_WORDS = { does: "Does it", asks: "Asks", off: "Off" };
const toLook = (one) => one.tools.filter((tool) => tool.state !== "ok").length;

function programRow(app, one) {
  const asks = one.tools.filter((tool) => tool.rule === "asks").length;
  const looking = toLook(one);
  const tools = `${one.tools.length} tool${one.tools.length === 1 ? "" : "s"}`;
  const end = looking ? needs(`${looking} to look at`) : one.checkOk === false ? needs("Did not answer", "bad") : one.key && !one.key.kept ? needs("Needs its key", "bad") : null;
  return svcRow(app, one, "cube", one.made ? `Made in Conclavier, ${tools}` : `${tools}${asks ? `, ${asks} ask${asks === 1 ? "s" : ""} you` : ""}`, end);
}

async function openMadeCode(app, one) {
  const reply = await app.act("toolCode", { programId: one.id, name: one.name }, { silent: true });
  const result = reply.result ?? {};
  if (!reply.ok || result.ok === false) return app.toast(result.message ?? reply.message, true);
  showText({ title: `tools/${result.name}/server.mjs`, text: result.text, facts: [["Lines", String(result.lines)], ["Version", String(one.made.version)]] });
}

function programDetail(app, one) {
  const rows = [];
  const row = fact(rows);
  // A program the lead made in Your tools (D326): where its code is.
  if (one.made) row("Made", `In Conclavier, by a Team Lead run in Your tools, version ${one.made.version}`, null, h("button", { type: "button", class: "link", onclick: () => openMadeCode(app, one) }, "Open its code"));
  if (one.transport === "stdio") row("Runs", one.runs, `Only while an AI uses it${one.cwdOwn ? "" : one.made ? ", in Your tools" : ", in the folder you chose"}. The app does not fence what it reaches on this PC.`);
  else row("Address", one.host, "Reached over HTTPS, only while an AI uses it");
  row("Key", !one.key ? "Needs none" : one.key.kept ? `${one.key.name} from this PC` : `Needs ${one.key.name}`, one.key?.kept ? `Kept encrypted by Windows, given to ${one.name} alone` : null);
  if (one.checkedAt || one.checkOk === false) row("Last check", [one.checkedAt && `${day(one.checkedAt)} ${clockOf(one.checkedAt)}`, one.checkOk === false ? (one.checkMessage ?? "Did not answer") : "Fine"].filter(Boolean).join(", "));
  const looking = toLook(one);
  const checkNow = h("button", { type: "button", class: "edge-btn", onclick: (event) => press(app, event, "checkProgram", { id: one.id }, "Checked.") }, "Check now");
  return h(
    "div",
    { class: "one-thing" },
    h("div", { class: "thing-head" }, h("h2", { text: one.name }), checkNow),
    h("dl", { class: "facts" }, rows),
    one.key && !one.key.kept && h("p", {}, h("button", { type: "button", class: "primary", onclick: (event) => press(app, event, "useProgramKey", { id: one.id }, `${one.name} keeps its key.`) }, `Use ${one.key.name} from this PC`)),
    h("div", { class: "part-head" }, h("h2", { text: `Tools, ${one.tools.length}` }), looking > 0 && h("small", { class: "muted", text: `${looking} ${looking === 1 ? "is" : "are"} new or changed, and off until you choose` })),
    h("div", { class: "tool-rows" }, h("div", { class: "tool-row head" }, h("span", { text: "Tool" }), h("span", { text: "What it does" }), h("span", { text: "Your rule" })), one.tools.map((tool) => toolRow(app, one, tool))),
    h("div", { class: "thing-foot" }, h("button", { type: "button", class: "quiet-btn", onclick: removing(app, { title: `Remove ${one.name} from Services?`, note: "The AIs no longer have its tools. The program itself stays on your PC.", yes: "Remove it" }, "removeProgram", { id: one.id }, `${one.name} was removed.`) }, "Remove the program\u{2026}")),
  );
}

function toolRow(app, one, tool) {
  const set = (rule) => async (event) => {
    if (!event.isTrusted || (rule === tool.rule && tool.state === "ok")) return;
    const reply = await app.act("setProgramTool", { id: one.id, tool: tool.name, rule }, { silent: true });
    if (!reply.ok) app.toast(reply.message);
    await loadPage(app);
  };
  return h(
    "span",
    { class: "tool-row" },
    h("span", { class: "tool-name" }, h("b", { text: tool.name }), tool.state !== "ok" && needs(tool.state === "new" ? "New" : "Changed")),
    h("span", { class: "tool-says", text: [tool.words, ...tool.also].join(", ") }),
    h("span", { class: "seg", role: "group", "aria-label": `Rule for ${tool.name}` }, ["does", "asks", "off"].map((rule) => h("button", { type: "button", class: tool.rule === rule && tool.state === "ok" ? "on" : "", "aria-pressed": String(tool.rule === rule && tool.state === "ok"), onclick: set(rule) }, RULE_WORDS[rule]))),
  );
}

function detailView(app, one, page) {
  if (one.kind === "program") return programDetail(app, one);
  const rows = [];
  const row = fact(rows);
  const acts = [];
  let credits = null;
  const head = one.kind === "website" ? "Website" : !one.key.kept ? "Needs its key" : one.checkOk === false ? "Did not answer" : "Ready";
  if (one.kind === "api") {
    row("Sends to", `${one.host}, and its key nowhere else`);
    row("Key", one.key.kept ? `${one.key.source === "computer" ? "From this PC" : "Pasted by you"}, kept encrypted by Windows` : "None yet");
    row("Makes", upper(makesWords(one)), [one.voices ? `${one.voices} voices on your account` : null, one.makes.some((made) => made.cost === null) ? "Where a cost is not known, the card says so" : null].filter(Boolean).join(". ") || null);
    if (one.made) row("Made", `${one.made} file${one.made === 1 ? "" : "s"}`);
    if (!one.fromList) row("Added", `From a description, ${day(one.addedAt)}`);
    if (one.checkOk === false && one.checkMessage) row("Last check", one.checkMessage);
    if (one.credits) {
      const bar = h("i");
      if (one.credits.limit) bar.style.width = `${Math.max(0, Math.min(100, Math.round((one.credits.left / one.credits.limit) * 100)))}%`;
      credits = h(
        "div",
        { class: "credits" },
        h("span", {}, h("b", { text: `${num(one.credits.left)}${one.credits.limit ? ` of ${num(one.credits.limit)}` : ""} credits left` }), h("small", { text: [one.credits.plan && `${upper(one.credits.plan)} plan`, one.credits.resets && `renews ${day(one.credits.resets)}`, one.creditsAt && `checked ${clockOf(one.creditsAt)}`].filter(Boolean).join(", ") })),
        one.credits.limit ? h("span", { class: "meter" }, bar) : null,
      );
    } else if (one.key.kept) row("Credits", "Not read yet");
    if (one.key.kept) {
      acts.push(h("button", { type: "button", class: "edge-btn", onclick: (event) => press(app, event, "checkService", { id: one.id }, "Checked.") }, "Check now"));
      acts.push(h("button", { type: "button", class: "quiet-btn", onclick: removing(app, { title: `Remove ${one.name}\u{2019}s key?`, note: "It is forgotten on this PC. The AIs cannot make anything with it until you add a key again.", yes: "Remove the key" }, "removeServiceKey", { id: one.id }, "The key was removed.") }, "Remove the key\u{2026}"));
    }
  } else {
    const projects = (app.state.view?.projects ?? []).filter((project) => !project.sample);
    const tabbed = new Set(one.tabs.map((tab) => tab.id));
    row("Address", one.address);
    row(
      "Tab of",
      one.tabs.length
        ? h("span", { class: "chips" }, one.tabs.map((tab) => h("span", { class: "chip" }, tab.name, h("button", { type: "button", "aria-label": `Not in ${tab.name}`, onclick: (event) => press(app, event, "setServiceTab", { serviceId: one.id, projectId: tab.id, on: false }, `No longer a tab of ${tab.name}.`) }, icon("x")))))
        : "No project yet",
    );
    row("Sign-in", "Yours, stays in this tab", "Conclavier keeps no password of it");
    if (projects.some((project) => !tabbed.has(project.id))) {
      // The project chosen and not added yet stays chosen through a redraw (D362).
      const state = serviceState(app);
      const chosen = state.tabChoice?.serviceId === one.id ? state.tabChoice.projectId : null;
      const select = h("select", { "aria-label": "Project", onchange: () => (state.tabChoice = { serviceId: one.id, projectId: select.value }) }, projects.filter((project) => !tabbed.has(project.id)).map((project) => h("option", { value: project.id, selected: project.id === chosen, text: project.name })));
      acts.push(h("span", { class: "tab-add" }, select, h("button", { type: "button", class: "edge-btn", onclick: (event) => press(app, event, "setServiceTab", { serviceId: one.id, projectId: select.value, on: true }, "Added as a tab.") }, "Add as a tab")));
    }
    acts.push(h("button", { type: "button", class: "quiet-btn", onclick: () => app.act("openSiteOutside", { serviceId: one.id }, { silent: true }) }, "Open in your browser"));
  }
  acts.push(h("button", { type: "button", class: "quiet-btn", onclick: removing(app, { title: `Remove ${one.name} from Services?`, note: one.kind === "api" ? "Its key is forgotten on this PC. What it made stays in Files." : "Its tabs go away. What you downloaded stays in Files.", yes: "Remove it" }, "removeService", { id: one.id }, `${one.name} was removed.`) }, "Remove\u{2026}"));
  return h("div", { class: "one-thing" }, h("div", { class: "thing-head" }, h("h2", { text: one.name }), h("small", { text: head })), h("dl", { class: "facts" }, rows), credits, one.kind === "api" && !one.key.kept && keyBox(app, one, page), h("div", { class: "thing-foot" }, acts));
}

// The key, the first time: from this computer, or pasted once.
function keyBox(app, one, page) {
  const field = (serviceState(app).keyField ??= {
    id: one.id,
    input: h("input", { type: "password", autocomplete: "off", spellcheck: "false", placeholder: "Kept encrypted by Windows", "aria-label": `${one.name}\u{2019}s key` }),
    note: h("p", { class: "key-note", role: "status" }),
  });
  const { input, note } = field;
  const paste = async (event) => {
    if (!event.isTrusted) return;
    const key = input.value;
    input.value = "";
    if (!key.trim()) return;
    const reply = await app.act("pasteServiceKey", { id: one.id, key }, { silent: true });
    if (reply.ok) {
      app.toast(`${one.name} keeps the key, encrypted by Windows.`);
      await check(app, one);
    } else note.textContent = reply.message;
  };
  const fromComputer = async (event) => {
    if (!event.isTrusted) return;
    const reply = await app.act("useComputerKey", { id: one.id }, { silent: true });
    if (reply.ok) {
      app.toast(`${one.name} keeps the key from this computer, encrypted by Windows.`);
      await check(app, one);
    } else note.textContent = reply.message;
  };
  return h(
    "div",
    { class: "keybox" },
    page.protectable === false && h("p", { class: "bad", text: "This PC cannot protect a key for your account, so none is kept." }),
    h("label", { class: "f", text: "Paste the key" }),
    input,
    h("div", { class: "thing-foot" }, h("button", { type: "button", class: "primary", disabled: page.protectable === false, onclick: paste }, "Keep it"), one.key.computerName && h("button", { type: "button", class: "edge-btn", disabled: page.protectable === false, onclick: fromComputer }, `Use ${one.key.computerName} from this PC`)),
    note,
  );
}

async function check(app, one) {
  const reply = await app.act("checkService", { id: one.id }, { silent: true });
  if (!reply.ok) app.toast(reply.message);
  await loadPage(app);
}

// The button is taken before the question is asked: once something has been
// waited for, the event no longer names it (D362).
const removing = (app, question, name, input, said) => async (event) => {
  const button = event.currentTarget;
  if (await confirm(question)) await press(app, event, name, input, said, button);
};

async function press(app, event, name, input, said, button = event.currentTarget) {
  if (!event.isTrusted) return;
  button.disabled = true;
  const reply = await app.act(name, input, { silent: true });
  button.disabled = false;
  if (reply.ok) app.toast(reply.result?.message ?? said);
  else app.toast(reply.message);
  await loadPage(app);
}

// ---- adding a service ----------------------------------------------------------------------------
export function openAdd(app) {
  const dialog = $("#serviceDialog");
  const state = { kind: "api" };
  const page = serviceState(app).page ?? { list: [] };
  const error = h("p", { class: "error", role: "alert" });
  const body = h("div", { class: "add-body" });
  const done = async (reply, said) => {
    if (!reply.ok) {
      error.textContent = reply.message;
      return;
    }
    dialog.close("ok");
    app.toast(typeof said === "function" ? said(reply.result) : said);
    if (reply.result?.id) serviceState(app).open = reply.result.id;
    if (servicesOpen(app)) await loadPage(app);
    else await openServices(app);
  };
  const draw = () => {
    error.textContent = "";
    const projects = (app.state.view?.projects ?? []).filter((project) => !project.sample);
    const here = app.state.view?.current?.project?.id ?? null;
    if (state.kind === "website") {
      const name = h("input", { type: "text", maxlength: "60", placeholder: "Tripo", "aria-label": "Name" });
      const address = h("input", { type: "url", maxlength: "500", placeholder: "https://studio.tripo3d.ai", "aria-label": "Address" });
      const project = h("select", { "aria-label": "Tab of" }, h("option", { value: "", text: "No project yet" }), projects.map((one) => h("option", { value: one.id, selected: one.id === here, text: one.name })));
      replace(
        body,
        h("label", { class: "field" }, h("span", { text: "Name" }), name),
        h("label", { class: "field" }, h("span", { text: "Address" }), address),
        h("label", { class: "field" }, h("span", { text: "Tab of" }), project),
        h("p", { class: "muted small", text: "You sign in there yourself. The AIs use it only in a chat where you turn it on. What you download is kept in the project\u{2019}s files." }),
        h("div", { class: "dialog-actions" }, h("button", { type: "button", class: "primary", onclick: async () => done(await app.act("addWebsite", { name: name.value, address: address.value, projectId: project.value || null }, { silent: true }), (result) => (result?.existed ? "It was in Services already: added as a tab." : "The website was added.")) }, "Add the website")),
      );
      return;
    }
    if (state.kind === "program") {
      programForm(app, body, error, dialog, done);
      return;
    }
    const docs = h("input", { type: "url", maxlength: "500", placeholder: "https://docs.example.com", "aria-label": "Docs address" });
    replace(
      body,
      page.list.length > 0 && [
        h("h3", { class: "own-head", text: "On Conclavier\u{2019}s list" }),
        h("div", { class: "pick-chips" }, page.list.map((one) => h("button", { type: "button", class: "chip", disabled: one.added, title: one.added ? "Added already" : `Sends only to ${one.host}`, onclick: async () => done(await app.act("addServiceFromList", { listId: one.id }, { silent: true }), `${one.name} was added. Give it its key next.`) }, !one.added && icon("plus"), one.added ? `${one.name}, added` : one.name))),
      ],
      h("h3", { class: "own-head", text: "Any other" }),
      h("label", { class: "field" }, h("span", { text: "Address of its API documentation" }), docs, h("small", { text: "The lead reads it and describes the service. You see that before anything is kept." })),
      h(
        "div",
        { class: "dialog-actions" },
        h("button", { type: "button", class: "quiet-btn bare spacer", onclick: async () => done(await app.act("addServiceFile", {}, { silent: true }), "The service was added. Give it its key next.") }, "Use a description file\u{2026}"),
        h("button", { type: "button", class: "quiet-btn", onclick: () => askLead(app, docs.value, dialog, error) }, "Ask the lead to describe it"),
      ),
    );
  };
  const pick = (kind) => {
    state.kind = kind;
    for (const button of $$(".kinds button", dialog)) {
      button.classList.toggle("on", button.dataset.value === kind);
      button.setAttribute("aria-checked", String(button.dataset.value === kind));
    }
    draw();
  };
  replace(
    $("#serviceDialogBody"),
    segOf("What kind of service", [["website", "A website"], ["api", "Something that makes"], ["program", "A program"]], state.kind, pick, { class: "seg kinds" }),
    body,
    error,
  );
  draw();
  hideSite(app);
  dialog.showModal();
}

const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];

// Adding a program: what it is, then the card with every tool (screen F).
function programForm(app, body, error, dialog, done) {
  const where = { at: "computer" };
  const name = h("input", { type: "text", maxlength: "40", placeholder: "Blender", "aria-label": "Name" });
  const line = h("input", { type: "text", maxlength: "1000", placeholder: "uvx blender-mcp", spellcheck: "false", "aria-label": "How it starts" });
  const url = h("input", { type: "url", maxlength: "500", placeholder: "https://mcp.example.com/mcp", "aria-label": "Address" });
  const keyVar = h("input", { type: "text", maxlength: "64", placeholder: "Name of the variable", spellcheck: "false", "aria-label": "Its key on this PC" });
  const chooseFolder = h("input", { type: "checkbox", "aria-label": "Choose the folder it runs in" });
  const fields = h("div", {});
  const card = h("div", {});
  const look = h("button", { type: "button", class: "primary" }, "Look at it");
  const drawFields = () => {
    // Made by the lead (D326): a Team Lead chat in Your tools, the goal yours to write.
    if (where.at === "lead") {
      look.hidden = true;
      return replace(
        fields,
        h("p", { class: "muted small", text: "It is written and tested in Your tools, a project of its own. You see every tool and the whole code, then add it or not." }),
        h(
          "button",
          {
            type: "button",
            class: "primary",
            onclick: async () => {
              const reply = await app.act("startToolChat", {}, { silent: true });
              const result = reply.result ?? {};
              if (!reply.ok || result.ok === false) return (error.textContent = result.message ?? reply.message);
              dialog.close();
              leaveServices(app);
              await app.showTab("conversation");
              document.querySelector("#messageInput")?.focus();
            },
          },
          "Start it with the lead",
        ),
      );
    }
    look.hidden = false;
    replace(
      fields,
      h("label", { class: "field" }, h("span", { text: "Name" }), name),
      where.at === "computer" ? h("label", { class: "field" }, h("span", { text: "How it starts" }), line) : h("label", { class: "field" }, h("span", { text: "Address" }), url),
      where.at === "computer" && h("label", { class: "check-row" }, chooseFolder, h("span", { text: "Run it in a folder I choose\u{2026}" })),
      h("label", { class: "field" }, h("span", { text: "Its key on this PC, if it needs one" }), keyVar),
      h("p", { class: "muted small", text: where.at === "computer" ? "As you would type it in a terminal, starting with uvx, npx, node, python or the program\u{2019}s path. Looking at it starts it once, reads its tools and ends it." : "Only https, at a public name. Looking at it reads its tools. A key goes only there." }),
    );
  };
  const tabs = h(
    "div",
    { class: "seg", role: "group", "aria-label": "Where the program is" },
    h("button", { type: "button", class: "on", onclick: (event) => pick(event, "computer") }, "On this PC"),
    h("button", { type: "button", onclick: (event) => pick(event, "address") }, "At an address"),
    h("button", { type: "button", onclick: (event) => pick(event, "lead") }, "Made by the lead"),
  );
  function pick(event, at) {
    where.at = at;
    for (const button of tabs.querySelectorAll("button")) button.classList.toggle("on", button === event.currentTarget);
    drawFields();
  }
  look.onclick = async (event) => {
    if (!event.isTrusted) return;
    error.textContent = "";
    look.disabled = true;
    look.textContent = "Looking\u{2026}";
    const reply = await app.act("previewProgram", { name: name.value, line: where.at === "computer" ? line.value : "", url: where.at === "address" ? url.value : "", keyVar: keyVar.value, chooseFolder: where.at === "computer" && chooseFolder.checked }, { silent: true });
    look.disabled = false;
    look.textContent = "Look at it";
    if (!reply.ok) {
      if (reply.code !== "cancelled") error.textContent = reply.message;
      return;
    }
    replace(card, programCard(app, reply.result, done, () => replace(card)));
  };
  drawFields();
  replace(body, tabs, fields, h("div", { class: "dialog-actions" }, look), card);
}

// Screen F: every tool and what it says it does, before any AI sees it.
export function programCard(app, looked, done, close) {
  const { card, token } = looked;
  const list = h("div", { class: "mcp-tools", hidden: true }, card.tools.map((tool) => h("span", { class: "mcp-tool" }, h("span", {}, h("b", { text: tool.name }), h("small", { text: [tool.words, ...tool.also].join(", ") })), h("small", { text: `Starts as ${RULE_WORDS[tool.rule]}` }))));
  const shown = h("button", { type: "button", class: "pick-btn", onclick: () => ((list.hidden = !list.hidden), (shown.textContent = list.hidden ? "Show every tool" : "Hide the tools")) }, "Show every tool");
  const add = h("button", { type: "button", class: "pick-btn", disabled: true, onclick: async (event) => event.isTrusted && event.detail >= 1 && done(await app.act("addProgram", { token }, { silent: true }), `${card.name} was added. Every AI has its tools in every chat, by your rules.`) }, "Add it");
  // Pressable after a second on screen, as every decision.
  setTimeout(() => (add.disabled = false), 1_000);
  return h(
    "div",
    { class: "ask-card make-card add-program" },
    askHead("A new program", `Add ${card.name}?`, "Always asks"),
    h(
      "dl",
      { class: "what" },
      h("dt", { text: card.transport === "stdio" ? "Runs" : "Address" }),
      h("dd", { text: card.runs }),
      card.about && [h("dt", { text: "Says it is" }), h("dd", { text: card.about })],
      h("dt", { text: "Network" }),
      h("dd", { text: card.transport === "stdio" ? "Its own. Conclavier does not fence a program you add." : "The address above" }),
      card.key && [h("dt", { text: "Key" }), h("dd", { text: card.key })],
      h("dt", { text: "Tools" }),
      h("dd", { text: `${card.count}: ${card.reads} only read and start as Does it, ${card.asks} change, run code or may cost and start as Asks` }),
    ),
    list,
    h("div", { class: "ask-acts" }, add, shown, h("button", { type: "button", class: "pick-btn", onclick: close }, "No")),
  );
}

// A Team Lead chat with the request written in the message box: the person sends it.
async function askLead(app, address, dialog, error) {
  const docs = String(address ?? "").trim();
  if (!/^https:\/\/[^\s/]+\.[^\s]+/i.test(docs)) {
    error.textContent = "Give the https address of the service\u{2019}s API documentation.";
    return;
  }
  dialog.close("ok");
  leaveServices(app);
  const made = await app.act("createConversation", { projectId: app.ownProjectId() });
  if (!made.ok) return;
  const id = app.state.view?.current?.conversation?.id;
  if (id) await app.act("setMode", { id, mode: "orchestra" }, { silent: true });
  await app.showTab("conversation");
  putWords(`Add the API documented at ${docs} to my Services. Read at most 20 pages of its documentation, write its description, and tell me what you could not find.`);
  app.toast("The request is in the message box. Send it when it reads right.");
}

// ---- a website as a tab of a project ---------------------------------------------------------------
const siteNow = (app) => app.state.site ?? null;

// The website or the running app that was shown and is gone is put away,
// before the page is drawn.
export function settleSite(app) {
  const site = siteNow(app);
  const current = app.state.view?.current;
  const running = current?.runningApp ?? null;
  const tab = $("#tab-app");
  replace(tab, h("span", { class: `app-dot${running?.state === "up" ? " on" : ""}` }), "App");
  if (!site) return;
  // The running app is a page beside its chat: another page takes its place.
  const gone = site.app ? site.runId !== running?.runId || app.state.page : !(current?.sites ?? []).some((one) => one.id === site.id);
  if (gone) hideSite(app);
}

// The running app beside the chat (D285), or a website of the project over
// the whole window.
export function renderSite(app) {
  const running = app.state.view?.current?.runningApp ?? null;
  const on = Boolean(siteNow(app));
  if (on && siteNow(app).app) {
    replace($("#app"), appPanel(app, running));
    if (running?.kind === "web" && running.state === "up") placeSite(app);
    else app.act("hideApp", {}, { silent: true });
    return;
  }
  replace($("#app"));
  if (!on) replace($("#sitePanel"));
  else {
    const site = siteNow(app);
    const current = app.state.view?.current;
    const live = (current?.sites ?? []).find((one) => one.id === site.id) ?? null;
    const asks = (current?.asks ?? []).filter((ask) => ask.kind === "site_press" && ask.subject?.serviceId === site.id);
    const conversation = current?.conversation ?? null;
    $("#headline").textContent = site.name;
    // Turned on only here, by the person, for this chat (D265).
    const set = (on) => app.act("setChatSite", { conversationId: conversation.id, serviceId: site.id, on }, { silent: true }).then((reply) => reply.ok || app.toast(reply.message));
    app.headActs(
      conversation && live && h("span", { class: "site-allow" }, `The AIs may use it in \u{201c}${conversation.title}\u{201d}`, switchOf(live.aiOn, `The AIs may use it in ${conversation.title}`, (event) => event.isTrusted && set(!live.aiOn), { title: "A press that may spend, send, publish or delete asks you first" })),
      h("button", { type: "button", class: "edge-btn", onclick: () => app.act("openSiteOutside", { serviceId: site.id }, { silent: true }) }, "Open in your browser"),
    );
    const go = (to, label, name) => h("button", { type: "button", class: `icon-btn${to === "back" ? " turned" : ""}`, "aria-label": label, title: label, onclick: () => app.act("siteGo", { serviceId: site.id, to }, { silent: true }) }, icon(name));
    replace(
      $("#sitePanel"),
      h("div", { class: "site-bar" }, go("back", "Back", "i-right"), go("forward", "Forward", "i-right"), go("reload", "Reload", "restart"), h("span", { class: "addr", title: "Sign-ins here stay in this tab" }, site.host)),
      h("div", { class: "site-body", id: "siteBody" }),
      (live?.use || asks.length > 0) && h("div", { class: "site-foot" }, live?.use && usingNow(live.use, "this tab", () => app.act("stopSiteUse", { serviceId: site.id }, { silent: true })), asks.length > 0 && h("div", { class: "site-asks" }, asks.map((ask) => chatAskCard(app, ask)))),
    );
    placeSite(app);
  }
}

// Who is using a tab or the running app now, what they did last, and Stop.
function usingNow(use, what, stop, words = null) {
  const steps = (use.steps ?? []).slice(-4);
  return h(
    "div",
    { class: "using" },
    h(
      "div",
      { class: "using-line" },
      icon("clock"),
      h("i", { class: `sq ai-${String(use.who).toLowerCase()}`, "aria-hidden": "true" }),
      h("span", { text: words ?? (use.stopped ? `You stopped ${use.who} here` : `${use.who} is using ${what}${use.why ? `, for \u{201c}${use.why}\u{201d}` : ""}`) }),
      stop && !use.stopped && h("button", { type: "button", class: "edge-btn", onclick: (event) => event.isTrusted && stop() }, "Stop"),
    ),
    steps.length > 0 && h("ul", { class: "using-steps" }, steps.map((step) => h("li", { class: step.kind === "refused" ? "bad" : "", text: plain(step.label) }))),
  );
}

export function openSite(app, site) {
  if (siteNow(app) && Boolean(siteNow(app).app) !== Boolean(site.app)) app.act(siteNow(app).app ? "hideApp" : "hideSite", {}, { silent: true });
  app.state.site = site.app ? { app: true, runId: site.runId } : { id: site.id, host: site.host, name: site.name };
  app.render();
}

// The App tab (D285, design/h7-see-app, screens A, D, F): the running app,
// live for a web app; for an Electron app or a Unity game, which show on
// the person's own screen, the newest picture an AI took, and a button that
// brings the window up.
const addressOf = (running) => (running?.kind === "web" && running.address ? running.address.replace(/^https?:\/\//, "").replace(/\/$/, "") : null);
function appPanel(app, running) {
  if (!running) return h("p", { class: "app-gone", text: "The app is not running." });
  const starting = running.state === "starting";
  const unity = running.kind === "unity";
  return [
    running.kind === "web" && !starting
      ? h("div", { class: "site-body", id: "siteBody" })
      : h(
          "div",
          { class: "app-still" },
          running.picture ? h("img", { src: running.picture.url, alt: "The newest picture of the app" }) : h("p", { class: "app-gone", text: starting ? (unity ? "Your Unity is opening the copy\u{2026}" : "Starting\u{2026}") : "No picture of it yet." }),
          running.picture && h("small", { text: unity ? "The Game view, as the AI last looked at it. Unity itself is on your screen." : "Its newest picture. The window opens on your screen when you ask." }),
        ),
    running.who && usingNow({ who: running.who, why: running.why, steps: running.steps }, unity ? "Unity" : "the app", null, starting ? `${running.who} is starting the app` : null),
  ];
}

// The App page's head and foot: where it runs, and what stops it or shows it.
export function appEnds(app) {
  const running = app.state.view?.current?.runningApp ?? null;
  if (!running || !siteNow(app)?.app) return [null, null];
  const where = addressOf(running) ?? (running.kind === "electron" ? "Its own Electron" : running.kind === "unity" ? "In your Unity" : "The app");
  const size = running.size ? `${running.size.width} \u{d7} ${running.size.height}` : null;
  return [
    h("span", { class: "app-where", title: `From the run\u{2019}s copy${running.start ? `: ${running.start}` : ""}`, text: [where, size].filter(Boolean).join(", ") }),
    h(
      "div",
      { class: "page-foot" },
      h("button", { type: "button", class: "edge-btn", onclick: (event) => event.isTrusted && app.act("stopApp", { runId: running.runId }) }, icon("i-stop"), "Stop the app"),
      running.kind !== "web" && running.state !== "starting" && h("button", { type: "button", class: "edge-btn", onclick: () => app.act("showAppWindow", { runId: running.runId }, { silent: true }) }, running.kind === "unity" ? "Show Unity" : "Show its window"),
    ),
  ];
}

let watching = null;
function placeSite(app) {
  const body = $("#siteBody");
  if (!body) return;
  const send = () => {
    const site = siteNow(app);
    if (!site || !body.isConnected) return;
    // A dialog over the page hides the site: a view of its own is always on top.
    if (document.querySelector("dialog[open], .shell.list-open, .ai-card, .menu")) {
      app.act(site.app ? "hideApp" : "hideSite", {}, { silent: true });
      return;
    }
    const box = body.getBoundingClientRect();
    const bounds = { x: box.left, y: box.top, width: box.width, height: box.height };
    if (site.app) app.act("showApp", { runId: site.runId, bounds }, { silent: true });
    else app.act("showSite", { serviceId: site.id, projectId: app.state.view?.current?.project?.id ?? null, bounds }, { silent: true });
  };
  watching?.disconnect();
  watching = new ResizeObserver(send);
  watching.observe(body);
  requestAnimationFrame(send);
}

// Something was laid over the site, or taken away from it (D362).
export const siteCovered = (app) => siteNow(app) && placeSite(app);

export function hideSite(app) {
  if (!app.state.site) return;
  const wasApp = Boolean(app.state.site.app);
  app.state.site = null;
  watching?.disconnect();
  watching = null;
  app.act(wasApp ? "hideApp" : "hideSite", {}, { silent: true });
}

// Dialogs hide the site while they are open, and show it again when they close.
export function initSites(app) {
  for (const dialog of document.querySelectorAll("dialog")) {
    dialog.addEventListener("close", () => siteNow(app) && placeSite(app));
    new MutationObserver(() => dialog.open && siteNow(app) && app.act(siteNow(app).app ? "hideApp" : "hideSite", {}, { silent: true })).observe(dialog, { attributes: true, attributeFilter: ["open"] });
  }
  window.addEventListener("resize", () => siteNow(app) && placeSite(app));
}
