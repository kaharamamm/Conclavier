// The dialogs: naming things, the team, connections, one file, and the
// questions that want a yes before something is done.
//
// A dialog never changes anything by being opened or closed. What it changes,
// it changes through a named action when its button is pressed, and if the
// action is refused the dialog stays open and says why.

import { $, $$, h, icon, replace } from "./dom.js";
import { CUSTOM_EFFORT, EFFORT_MAX, checkEffort, clock, effortChoices, plain, whenLabel } from "./logic.js";

const show = (dialog) => {
  if (!dialog.open) dialog.showModal();
};

export function initDialogs() {
  for (const button of $$("dialog .close")) button.addEventListener("click", () => button.closest("dialog").close("cancel"));
  // Closing a file's view ends whatever was playing in it.
  $("#fileDialog").addEventListener("close", () => $("#fileView").replaceChildren());
}

// ---- a yes or a no ------------------------------------------------------------------
export function confirm({ title, note, yes }) {
  const dialog = $("#confirmDialog");
  $("#confirmTitle").textContent = title;
  $("#confirmNote").textContent = note;
  $("#confirmYes").textContent = yes;
  return new Promise((done) => {
    const accept = () => dialog.close("yes");
    $("#confirmYes").addEventListener("click", accept, { once: true });
    dialog.addEventListener(
      "close",
      () => {
        $("#confirmYes").removeEventListener("click", accept);
        done(dialog.returnValue === "yes");
      },
      { once: true },
    );
    dialog.returnValue = "";
    show(dialog);
    $("#confirmNo").focus();
  });
}

// ---- a name -------------------------------------------------------------------------
// `submit` is given what was typed and returns the action's reply. The dialog
// closes only when the action was accepted.
export function askName({ title, note = "", label, value = "", max = 160, ok = "Save", topic = null, projects = null, extra = null, submit }) {
  const dialog = $("#nameDialog");
  $("#nameTitle").textContent = title;
  $("#nameNote").textContent = note;
  $("#nameNote").hidden = note === "";
  $("#nameLabel").textContent = label ?? "";
  const input = $("#nameInput");
  input.closest("label").hidden = label === null;
  input.value = value;
  input.maxLength = max;
  $("#topicField").hidden = topic === null;
  $("#topicInput").value = topic ?? "";
  $("#moveField").hidden = projects === null;
  if (projects !== null) replace($("#moveSelect"), projects.map((project) => h("option", { value: project.value, selected: project.selected === true, text: project.label })));
  $("#nameOk").textContent = ok;
  $("#nameError").textContent = "";
  // Something more to choose, only while this dialog is open.
  if (extra) $("#nameError").before(extra.node);
  const typed = () => extra?.named?.(input.value);
  input.addEventListener("input", typed);

  return new Promise((done) => {
    const form = $("#nameForm");
    let busy = false;
    const onSubmit = async (event) => {
      event.preventDefault();
      if (busy) return;
      busy = true;
      const reply = await submit({ name: input.value, topic: $("#topicInput").value, project: $("#moveSelect").value });
      busy = false;
      if (reply?.ok === false) {
        $("#nameError").textContent = reply.message;
        return;
      }
      dialog.close("ok");
    };
    form.addEventListener("submit", onSubmit);
    dialog.addEventListener(
      "close",
      () => {
        form.removeEventListener("submit", onSubmit);
        input.removeEventListener("input", typed);
        extra?.node.remove();
        done(dialog.returnValue === "ok");
      },
      { once: true },
    );
    dialog.returnValue = "";
    show(dialog);
    if (label !== null) {
      input.focus();
      input.select();
    } else $("#moveSelect").focus();
  });
}

// ---- the team -----------------------------------------------------------------------
let team = null;

const TONE = { openai: "chatgpt", anthropic: "claude", google: "gemini" };
const seatFrom = (seat) => ({ id: seat.id, role: seat.role, roleLabel: seat.roleLabel, duty: seat.duty, connectionId: seat.connectionId, provider: seat.provider, model: seat.model, effort: seat.effort ?? "", note: `${seat.modelNote} ${seat.effortNote}`, open: false });

function seatBlock(app, seat, index) {
  const { view } = app.state;
  const mode = view.modes.find((entry) => entry.value === team.mode);
  const connection = view.connections.find((entry) => entry.id === seat.connectionId) ?? null;
  const listed = connection?.models.find((entry) => entry.model === seat.model && entry.verified)?.efforts ?? null;
  const listId = `models-${index}`;
  const set = (key) => (event) => {
    seat[key] = event.target.value;
    if (key === "roleLabel" || key === "role" || key === "connectionId") renderSeats(app);
  };

  const main = h(
    "div",
    { class: "seat-main" },
    h("label", { for: `seat-model-${index}` }, h("i", { class: `sq ai-${TONE[String(connection?.provider ?? seat.provider).toLowerCase()] ?? "none"}`, "aria-hidden": "true" }), h("b", { text: seat.roleLabel || mode.roles.find((role) => role.value === seat.role)?.label })),
    h("input", { type: "text", class: "seat-duty", value: seat.duty, maxlength: "100", autocomplete: "off", placeholder: "Not said", "aria-label": `What ${seat.roleLabel} does`, oninput: set("duty") }),
    h("input", { type: "text", id: `seat-model-${index}`, value: seat.model, maxlength: "80", autocomplete: "off", list: listId, placeholder: "Model name", "aria-label": `Model for ${seat.roleLabel}`, oninput: set("model") }),
    h(
      "select",
      {
        "aria-label": `Effort for ${seat.roleLabel}`,
        onchange: async (event) => {
          if (event.target.value !== CUSTOM_EFFORT) {
            seat.effort = event.target.value;
            return;
          }
          // An effort in the person's own words. It is kept as what was asked
          // for; nothing here says that any provider takes it.
          await askName({
            title: "An effort in your own words",
            note: "For example \u{201c}extra-high\u{201d}. It is kept as what you ask for. It is applied only where a connected model\u{2019}s own catalog lists it, and nothing here says that any provider supports it.",
            label: "Effort",
            value: seat.effort && !(listed ?? view.efforts).includes(seat.effort) ? seat.effort : "",
            max: EFFORT_MAX,
            ok: "Ask for this effort",
            submit: ({ name }) => {
              const checked = checkEffort(name);
              if (checked.ok) seat.effort = checked.value;
              return checked;
            },
          });
          // Shows the word that was typed, or, if the question was put away, the list as it was.
          renderSeats(app);
        },
      },
      effortChoices(listed, view.efforts, seat.effort).map((choice) => h("option", { value: choice.value, selected: choice.value === seat.effort, text: choice.value === "" ? "Its own" : choice.label })),
    ),
    h("button", {
      class: "icon-btn",
      type: "button",
      "aria-expanded": String(seat.open),
      "aria-label": `${seat.open ? "Fewer" : "More"} settings for ${seat.roleLabel}`,
      text: "\u{22ef}",
      onclick: () => {
        seat.open = !seat.open;
        renderSeats(app);
      },
    }),
    h("datalist", { id: listId }, (connection?.models ?? []).map((entry) => h("option", { value: entry.model }))),
  );
  if (!seat.open) return h("div", { class: "seat", dataset: { seat: String(index) } }, main);

  const move = (by) => () => {
    const to = index + by;
    if (to < 0 || to >= team.seats.length) return;
    [team.seats[index], team.seats[to]] = [team.seats[to], team.seats[index]];
    renderSeats(app);
  };
  const more = h(
    "div",
    { class: "seat-more" },
    h("label", { for: `seat-name-${index}`, text: "Name" }),
    h("input", { type: "text", id: `seat-name-${index}`, value: seat.roleLabel, maxlength: "60", autocomplete: "off", onchange: set("roleLabel") }),
    mode.roles.length > 1 && [
      h("label", { for: `seat-role-${index}`, text: "Kind of seat" }),
      h("select", { id: `seat-role-${index}`, onchange: set("role") }, mode.roles.map((role) => h("option", { value: role.value, selected: role.value === seat.role, text: role.label }))),
    ],
    h("label", { for: `seat-connection-${index}`, text: "Connection" }),
    h(
      "select",
      { id: `seat-connection-${index}`, onchange: set("connectionId") },
      h("option", { value: "", selected: !seat.connectionId, text: "None" }),
      view.connections.map((entry) => h("option", { value: entry.id, selected: entry.id === seat.connectionId, text: `${entry.label}, ${plain(entry.status.label).toLowerCase()}` })),
    ),
    h("p", { class: "seat-note", text: `${seat.note} Effort is applied only where a connected model supports it.` }),
    h(
      "div",
      { class: "seat-buttons" },
      h("button", { class: "quiet-btn", type: "button", disabled: index === 0, onclick: move(-1) }, "Move up"),
      h("button", { class: "quiet-btn", type: "button", disabled: index === team.seats.length - 1, onclick: move(1) }, "Move down"),
      h("button", {
        class: "quiet-btn",
        type: "button",
        onclick: () => {
          team.seats.splice(index, 1);
          renderSeats(app);
        },
      }, "Remove from the team"),
    ),
  );
  return h("div", { class: "seat", dataset: { seat: String(index) } }, main, more);
}

function renderSeats(app) {
  replace($("#seats"), team.seats.map((seat, index) => seatBlock(app, seat, index)));
}

function renderPresets(app) {
  const presets = app.state.view.presets.filter((preset) => preset.mode === team.mode);
  if (!presets.some((preset) => preset.id === team.preset)) team.preset = null;
  replace($("#presetSelect"), h("option", { value: "", selected: !team.preset, text: presets.length === 0 ? "No preset yet" : "Use a preset\u{2026}" }), presets.map((preset) => h("option", { value: preset.id, selected: preset.id === team.preset, text: preset.name })));
  $("#presetRemove").hidden = !team.preset;
  $("#presetSelect").disabled = presets.length === 0;
}

function loadTeam(app, preset = null) {
  const current = app.state.view.current;
  team = { conversationId: current.conversation.id, mode: current.conversation.mode, preset, seats: current.rosters[current.conversation.mode].map(seatFrom) };
  $("#teamError").textContent = "";
  // A direct chat holds exactly one assistant, so there is nobody to add.
  $("#seatAdd").hidden = team.mode === "direct";
  renderSeats(app);
  renderPresets(app);
}

const seatsToSave = () => team.seats.map((seat) => ({ id: seat.id ?? null, role: seat.role, roleLabel: seat.roleLabel, duty: seat.duty, connectionId: seat.connectionId || null, provider: seat.provider, model: seat.model, effort: seat.effort || null }));

async function saveTeam(app) {
  const reply = await app.act("saveRoster", { conversationId: team.conversationId, mode: team.mode, participants: seatsToSave() }, { silent: true });
  $("#teamError").textContent = reply.ok ? "" : reply.message;
  return reply.ok;
}

export function openTeam(app) {
  if (!app.state.view.current?.conversation) return;
  loadTeam(app);
  show($("#teamDialog"));
}

export function initTeam(app) {
  $("#teamForm").addEventListener("submit", async (event) => {
    event.preventDefault();
    if (await saveTeam(app)) {
      $("#teamDialog").close("ok");
      app.toast("Team saved.");
    }
  });
  $("#seatAdd").addEventListener("click", () => {
    const mode = app.state.view.modes.find((entry) => entry.value === team.mode);
    // The seat a mode can hold more than one of.
    const role = mode.roles.at(-1).value === "specialist" ? "worker" : mode.roles.at(-1).value;
    const label = mode.roles.find((entry) => entry.value === role).label;
    team.seats.push({ id: null, role, roleLabel: label, duty: "", connectionId: null, provider: "", model: "", effort: "", note: "A new seat. No model chosen.", open: true });
    renderSeats(app);
    $(`#seat-model-${team.seats.length - 1}`)?.focus();
  });
  // Choosing a preset uses it.
  $("#presetSelect").addEventListener("change", async () => {
    const presetId = $("#presetSelect").value;
    if (!presetId) return renderPresets(app);
    const reply = await app.act("applyPreset", { conversationId: team.conversationId, presetId }, { silent: true });
    $("#teamError").textContent = reply.ok ? "" : reply.message;
    if (reply.ok) loadTeam(app, presetId);
    else renderPresets(app);
  });
  $("#presetSave").addEventListener("click", async () => {
    // A preset is made from the team as it is saved, so save it first.
    if (!(await saveTeam(app))) return;
    await askName({
      title: "Save this team as a preset",
      note: "A starting point for other chats",
      label: "Preset name",
      max: 120,
      ok: "Save preset",
      submit: ({ name }) => app.act("savePreset", { conversationId: team.conversationId, mode: team.mode, name }, { silent: true }),
    });
    loadTeam(app);
  });
  $("#presetRemove").addEventListener("click", async () => {
    const presetId = $("#presetSelect").value;
    if (!presetId) return;
    const name = $("#presetSelect").selectedOptions[0].textContent;
    if (!(await confirm({ title: "Remove this preset?", note: `\u{201c}${name}\u{201d} will no longer be offered. Teams that were made from it are not changed.`, yes: "Remove preset" }))) return;
    await app.act("removePreset", { id: presetId }, { silent: true });
    renderPresets(app);
  });
}

// ---- connections --------------------------------------------------------------------
// ---- signing in to a connection ---------------------------------------------------------
// The page starts a sign-in, stops waiting for one, and signs out, each by a
// connection's id. The signing in itself happens in the person's own
// browser. What is shown here is what the main process says of it.
async function startSignIn(app, id) {
  // Answers when the sign-in is over, however it ended; until then the
  // picture is asked for again, so that the waiting is shown.
  const over = app.act("signIn", { id }, { silent: true });
  await app.act("view", {}, { silent: true });
  renderConnections(app);
  await over;
  renderConnections(app);
}

// What is known of who is signed in, and for how long, in one line.
function signInLine(signIn) {
  if (!signIn || (signIn.state !== "signed_in" && signIn.state !== "expired")) return null;
  const who = signIn.simulated ? "A simulated sign-in: no account" : signIn.account ? `Signed in as ${signIn.account}` : "Signed in";
  const until = signIn.state === "expired" ? (signIn.renewable ? "ran out, and is renewed when it is next used" : "ran out") : `in date until ${clock(signIn.expiresAt)}`;
  return `${who}, ${until}, ${signIn.kept ? "kept on this PC" : "not kept after the app closes"}`;
}

function signInButtons(app, connection) {
  const signIn = connection.signIn;
  if (!signIn) return [];
  const id = connection.id;
  const button = (name, label, run, disabled = false) => h("button", { class: "quiet-btn", type: "button", dataset: { [name]: id }, disabled, onclick: run }, label);
  const once = (run) => async (event) => {
    event.currentTarget.disabled = true;
    await run();
    renderConnections(app);
  };
  if (signIn.state === "waiting") {
    // Once the provider's answer is being checked there is nothing left to cancel.
    return [button("cancelSignIn", "Cancel sign-in", once(() => app.act("cancelSignIn", { id }, { silent: true })), signIn.checking)];
  }
  const held = signIn.state === "signed_in" || signIn.state === "expired";
  const usable = held && signIn.useAllowed === true && (signIn.state === "signed_in" || signIn.renewable);
  return [
    !usable && button("signIn", signIn.useAllowed === false && held ? "Ask to allow use" : signIn.label, once(() => startSignIn(app, id))),
    held && button("signOut", "Sign out", once(() => app.act("signOut", { id }))),
  ];
}

function renderConnections(app) {
  const { view } = app.state;
  replace(
    $("#connectionItems"),
    view.connections.map((connection) =>
      h(
        "div",
        { class: "connection-item", dataset: { connection: connection.id } },
        h(
          "div",
          {},
          h("b", { text: connection.label }),
          h("small", { text: `${connection.provider}, ${connection.routeLabel[0].toLowerCase()}${connection.routeLabel.slice(1)}` }),
          h("small", { text: connection.status.reason }),
          signInLine(connection.signIn) && h("small", { dataset: { signedIn: connection.id }, text: signInLine(connection.signIn) }),
        ),
        h("span", { class: "tag", text: plain(connection.status.label) }),
        h(
          "span",
          { class: "connection-buttons" },
          signInButtons(app, connection),
          // A connection that runs coding sessions, once it is ready, opens one.
          connection.kind === "coding_session" &&
            connection.status.ready &&
            h(
              "button",
              {
                class: "quiet-btn",
                type: "button",
                dataset: { coding: connection.id },
                onclick: () => {
                  $("#connectionsDialog").close();
                  app.openCoding({ connectionId: connection.id, sessionId: connection.codingSession });
                },
              },
              connection.codingSession ? "Open coding session" : "Start coding session",
            ),
          // Only where an adapter of this build can check it. The app itself has none.
          // A connection that signs in is checked once it is signed in and allowed to use, not before.
          connection.checkable &&
            (!connection.signIn || ((connection.signIn.state === "signed_in" || connection.signIn.state === "expired") && connection.signIn.useAllowed === true)) &&
            h(
              "button",
              {
                class: "quiet-btn",
                type: "button",
                dataset: { check: connection.id },
                onclick: async (event) => {
                  event.currentTarget.disabled = true;
                  await app.act("checkConnection", { id: connection.id });
                  renderConnections(app);
                },
              },
              "Check",
            ),
          h("button", { class: "quiet-btn", type: "button", onclick: () => editConnection(app, connection) }, "Edit"),
        ),
      ),
    ),
    view.connections.length === 0 && h("p", { class: "empty-note", text: "No connection is described. The workspace works without one: what you write is saved on this PC." }),
  );
}

const NO_ADAPTER = "A connection is a way to reach a provider. Here you describe the ones you intend to use. This version of Conclavier has no adapter for any of them, so nothing is signed in, nothing is sent, and each reads \u{201c}Not connected\u{201d}. No key or password is asked for or kept.";
const SIMULATED_ONLY = "A connection is a way to reach a provider. This build has no adapter for any provider. It carries a simulated adapter, for demonstration: a program on this PC that makes its answers up. It is not an AI, reaches no provider and signs in nowhere. No key or password is asked for or kept.";
const WITH_ADAPTERS = "Every way an AI is reached. One reads \u{201c}Verified\u{201d} only once a whole answer has come over it.";

export function openConnections(app) {
  const { adapters = 0, simulatedAdapters = 0 } = app.state.view.app;
  $("#connectionsIntro").textContent = adapters === 0 ? NO_ADAPTER : simulatedAdapters === adapters ? SIMULATED_ONLY : WITH_ADAPTERS;
  renderConnections(app);
  show($("#connectionsDialog"));
}

let editing = null;

function renderModels(app) {
  const connection = app.state.view.connections.find((entry) => entry.id === editing);
  $("#connectionModels").hidden = !connection;
  if (!connection) return;
  replace(
    $("#modelChips"),
    connection.models.map((model) =>
      h(
        "span",
        { class: "chip" },
        `${model.model}${model.verified ? "" : ", not checked"}`,
        h("button", {
          type: "button",
          "aria-label": `Remove ${model.model}`,
          onclick: async () => {
            await app.act("removeConnectionModel", { id: model.id }, { silent: true });
            renderModels(app);
          },
        }, icon("x")),
      ),
    ),
  );
}

function editConnection(app, connection) {
  editing = connection?.id ?? null;
  $("#connectionTitle").textContent = connection ? "Edit connection" : "Add a connection";
  $("#connectionLabel").value = connection?.label ?? "";
  $("#connectionProvider").value = connection?.provider ?? "";
  $("#connectionNotes").value = connection?.notes ?? "";
  replace($("#connectionRoute"), app.state.view.routes.map((route) => h("option", { value: route.value, selected: route.value === (connection?.route ?? "unspecified"), text: route.label })));
  $("#connectionRemove").hidden = !connection;
  $("#connectionError").textContent = "";
  $("#modelInput").value = "";
  renderModels(app);
  show($("#connectionDialog"));
  $("#connectionLabel").focus();
}

export function initConnections(app) {
  $("#connectionAdd").addEventListener("click", () => editConnection(app, null));
  $("#connectionForm").addEventListener("submit", async (event) => {
    event.preventDefault();
    const reply = await app.act(
      "saveConnection",
      { id: editing, label: $("#connectionLabel").value, provider: $("#connectionProvider").value, route: $("#connectionRoute").value, notes: $("#connectionNotes").value },
      { silent: true },
    );
    if (!reply.ok) {
      $("#connectionError").textContent = reply.message;
      return;
    }
    $("#connectionDialog").close("ok");
    renderConnections(app);
    app.toast("Saved. It is described, not connected.");
  });
  const addModel = async () => {
    const model = $("#modelInput").value;
    if (!editing || model.trim() === "") return;
    const reply = await app.act("addConnectionModel", { connectionId: editing, model }, { silent: true });
    $("#connectionError").textContent = reply.ok ? "" : reply.message;
    if (reply.ok) $("#modelInput").value = "";
    renderModels(app);
  };
  $("#modelAdd").addEventListener("click", addModel);
  $("#modelInput").addEventListener("keydown", (event) => {
    if (event.key !== "Enter") return;
    event.preventDefault();
    addModel();
  });
  $("#connectionRemove").addEventListener("click", async () => {
    if (!editing) return;
    if (!(await confirm({ title: "Remove this connection?", note: "Seats that use it keep their provider\u{2019}s name and lose the link. Nothing was ever signed in, so nothing is signed out.", yes: "Remove connection" }))) return;
    const reply = await app.act("removeConnection", { id: editing }, { silent: true });
    if (!reply.ok) {
      $("#connectionError").textContent = reply.message;
      return;
    }
    $("#connectionDialog").close("ok");
    renderConnections(app);
  });
}

// ---- what a worker was sent ---------------------------------------------------------
export async function openContext(app, taskId) {
  const reply = await app.api.taskContext({ taskId });
  if (!reply.ok) {
    app.toast(reply.message, true);
    return;
  }
  const context = reply.result;
  $("#contextNote").textContent = `${context.sample ? "Sample context package" : "Context package"}, from ${context.fromLabel} to ${context.toLabel}${context.summary ? `. ${context.summary}` : ""}`;
  replace(
    $("#contextBody"),
    h("b", { text: "The brief, as dispatched" }),
    h("br"),
    context.brief,
    context.lines.flatMap(([label, text]) => [h("br"), `${label}: ${text}`]),
    context.sample && [h("br"), h("br"), "This is sample data. Nothing was sent to any model."],
  );
  show($("#contextDialog"));
}

// ---- one file -----------------------------------------------------------------------
const assetNow = (app, id) => {
  const current = app.state.view.current;
  if (!current) return null;
  const all = [...current.library, ...current.draft.assets, ...app.loadedMessages().messages.flatMap((message) => message.assets)];
  return all.find((asset) => asset.id === id) ?? null;
};

async function fileBody(app, asset) {
  if (asset.preview === "image") return h("img", { src: asset.url, alt: asset.name });
  if (asset.preview === "audio") return h("audio", { src: asset.url, controls: true, preload: "metadata", "aria-label": asset.name });
  if (asset.preview === "video") return h("video", { src: asset.url, controls: true, preload: "metadata", "aria-label": asset.name });
  if (asset.preview === "text") {
    const reply = await app.api.fileText({ id: asset.id });
    if (!reply.ok) return h("p", { text: reply.message });
    const shown = reply.result;
    return [h("pre", { text: shown.text }), shown.truncated && h("p", { text: `The first ${Math.round(shown.shownBytes / 1024)} KB of ${Math.round(shown.totalBytes / 1024)} KB are shown. The file itself is whole.` })];
  }
  return h("p", { text: asset.statusLabel ?? (asset.mediaKind === "other" ? "This kind of file is kept in the library and is not shown inside the app." : "This kind of document is listed here and is not shown inside the app yet.") });
}

// A text shown whole, such as a program's code (D326).
export function showText({ title, text, facts = [] }) {
  $("#fileTitle").textContent = title;
  $("#fileError").textContent = "";
  replace($("#fileView"), h("pre", { text }));
  replace($("#fileFacts"), facts.flatMap(([label, value]) => [h("dt", { text: label }), h("dd", { text: value })]));
  replace($("#fileActions"));
  show($("#fileDialog"));
}

export async function openFile(app, id) {
  const asset = assetNow(app, id);
  if (!asset) return;
  const dialog = $("#fileDialog");
  $("#fileTitle").textContent = asset.name;
  $("#fileError").textContent = "";
  replace($("#fileView"), h("p", { text: "Opening\u{2026}" }));
  const facts = [
    ["Kind", [`${asset.mediaKind[0].toUpperCase()}${asset.mediaKind.slice(1)}`, plain(asset.description).replace(/\.$/, ""), asset.sizeLabel].filter(Boolean).join(", ")],
    ["Where", asset.path ?? "Not on this PC"],
    asset.sourceModel && ["From", `${plain(asset.sourceModel)}${asset.sample ? " (sample)" : ""}`],
    ["Added", `${whenLabel(asset.addedAt)}${asset.sample ? ", sample data" : ""}`],
    ["State", `${asset.statusLabel ?? "As it was added"}${asset.checkedAt ? `, looked at ${whenLabel(asset.checkedAt).toLowerCase()}` : ""}`],
    asset.sha256 && ["Fingerprint", `SHA-256 ${asset.sha256.slice(0, 16)}\u{2026}`],
  ].filter(Boolean);
  replace($("#fileFacts"), facts.flatMap(([label, text]) => [h("dt", { text: label }), h("dd", { text })]));

  const refuse = (reply) => {
    $("#fileError").textContent = reply.ok === false && reply.result?.cancelled !== true ? reply.message : "";
    return reply.ok;
  };
  const again = async (reply) => {
    if (refuse(reply) || reply.result?.cancelled) return openFile(app, id);
    return undefined;
  };
  // A file whose content is not the one that was linked is taken only on a
  // yes, and the yes is to the content named in the question: its size and the
  // beginning of its fingerprint. If the file changes before the answer, the
  // main process refuses, and the question has to be asked again.
  const askThenLink = async (reply, { title, lead, yes }) => {
    if (reply.code !== "different_content") return again(reply);
    const what = `It is ${reply.result.sizeLabel}, with a fingerprint beginning ${reply.result.fingerprint}.`;
    const agreed = await confirm({ title, note: `${lead(reply)} ${what} Your yes is to exactly this content: if the file changes before you answer, nothing is linked and you are asked again. The ledger will record what was replaced.`, yes });
    if (!agreed) return undefined;
    return again(await app.act("confirmRelink", { token: reply.result.token }, { silent: true }));
  };
  const problem = asset.status === "missing" || asset.status === "changed" || asset.status === "unreadable";
  replace(
    $("#fileActions"),
    !asset.sample && h("button", {
      class: "quiet-btn bare spacer",
      type: "button",
      onclick: async () => {
        if (!(await confirm({ title: "Take this file out of the library?", note: "Only the workspace\u{2019}s record of it is removed. The file itself stays where it is.", yes: "Take it out" }))) return;
        const reply = await app.act("removeFile", { id }, { silent: true });
        if (refuse(reply)) dialog.close("ok");
      },
    }, "Take out of the library"),
    asset.status === "changed" &&
      h("button", {
        class: "quiet-btn",
        type: "button",
        id: "fileKeep",
        onclick: async () =>
          askThenLink(await app.act("acceptFileChange", { id }, { silent: true }), {
            title: "Keep the file as it is now?",
            lead: () => `\u{201c}${asset.name}\u{201d} no longer has the content that was linked.`,
            yes: "Keep this version",
          }),
      }, "Keep this version\u{2026}"),
    problem &&
      h("button", {
        class: "quiet-btn",
        type: "button",
        id: "fileRelink",
        onclick: async () =>
          askThenLink(await app.act("relinkFile", { id }, { silent: true }), {
            title: "That is a different file",
            lead: (reply) => `${reply.message} Link \u{201c}${asset.name}\u{201d} to it anyway?`,
            yes: "Link to this file",
          }),
      }, "Find it again\u{2026}"),
    asset.path && asset.status !== "missing" && h("button", { class: "quiet-btn", type: "button", onclick: async () => refuse(await app.api.revealFile({ id })) }, "Show in folder"),
    h("button", { class: "quiet-btn", type: "button", onclick: () => dialog.close("ok") }, "Close"),
  );
  show(dialog);
  replace($("#fileView"), await fileBody(app, asset));
}
