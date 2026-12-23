// Several accounts of one AI (H6, D209 to D215): the person's work Claude
// beside their own. Settings shows each account; adding one names it, shows
// the command the person runs to sign in to it in Claude Code, and checks
// it; a project's menu chooses which account the project uses.
//
// The page gives names and ids. The account's folder is the main process's
// to work out; the page shows it and never sends one.

import { h, icon, lineOf, replace } from "./dom.js";
import { confirm } from "./dialogs.js";

const CLAUDE = "claude-code";
const accountsOf = (app, adapterId = CLAUDE) => (app.state.view.accounts ?? []).find((one) => one.adapterId === adapterId)?.accounts ?? [];
const latest = (app, connectionId) => (app.state.view.accounts ?? []).flatMap((one) => one.accounts).find((account) => account.connectionId === connectionId) ?? null;

function sheet(title, note, ...body) {
  const dialog = h(
    "dialog",
    { class: "accounts-dialog", "aria-label": title },
    h("div", { class: "dialog-head" }, h("h2", { text: title }), h("button", { type: "button", class: "icon-btn close", "aria-label": "Close", onclick: () => dialog.close() }, icon("x"))),
    note && h("p", { class: "dialog-note tight", text: note }),
    ...body,
  );
  dialog.addEventListener("close", () => dialog.remove());
  document.body.append(dialog);
  dialog.showModal();
  return dialog;
}

const stateWords = (account) => [account.onKey ? "on your API key" : account.plan ? `${account.plan} plan` : null, account.ready ? (account.onKey ? "ready" : "signed in") : account.state.toLowerCase(), account.checkedAt ? `checked ${clock(account.checkedAt)}` : null].filter(Boolean).join(", ");
const clock = (iso) => {
  const at = new Date(iso);
  return `${String(at.getHours()).padStart(2, "0")}:${String(at.getMinutes()).padStart(2, "0")}`;
};
const usedWords = (account) => {
  const where = account.usual ? "Claude Code\u{2019}s usual folder" : null;
  const projects = account.projects.length;
  const by = account.usual ? `used by chats outside a project${projects ? ` and by ${projects === 1 ? `\u{201c}${account.projects[0]}\u{201d}` : `${projects} projects`}` : ""}` : projects ? `used by ${account.projects.map((name) => `\u{201c}${name}\u{201d}`).join(", ")}` : "no project uses it yet";
  return [where, by];
};

// ---- Settings, Your AIs, Claude -------------------------------------------------------------
export function openAccounts(app, adapterId = CLAUDE) {
  const { node, draw } = accountList(app, adapterId);
  const dialog = sheet("Claude", ACCOUNTS_NOTE, node, h("div", { class: "dialog-actions" }, h("button", { type: "button", class: "primary", onclick: () => dialog.close() }, "Done")));
  draw();
}

export const ACCOUNTS_NOTE = "Each account is signed in to Claude Code on its own. A project uses one of them; the app never switches between them by itself.";

// The accounts, one row for each: in the dialog above, and in Settings, Accounts.
export function accountList(app, adapterId = CLAUDE) {
  const list = h("div", { class: "acct-list" });
  const error = h("p", { class: "dialog-error", role: "alert" });
  const draw = () => {
    const accounts = accountsOf(app, adapterId);
    replace(
      list,
      accounts.map((account) => {
        const [where, by] = usedWords(account);
        const said = [stateWords(account), where ?? (account.folder ? `folder ${account.folder}` : null), by].filter(Boolean).join(", ");
        const row = lineOf(
          account.name,
          said[0].toUpperCase() + said.slice(1),
          h("span", { class: `tag${account.ready ? "" : " bad"}`, text: account.ready ? "Ready" : "Not ready" }),
          h("button", { type: "button", class: "quiet-btn", onclick: () => check(account) }, "Check"),
          h("button", { type: "button", class: "icon-btn more-btn", "aria-label": `More for ${account.name}`, "aria-haspopup": "menu", onclick: (event) => app.menu(event.currentTarget, [{ label: "Rename\u{2026}", icon: "i-edit", run: () => rename(account) }, ...(account.usual ? [] : ["-", { label: "Remove\u{2026}", icon: "x", run: () => remove(account) }])]) }, "\u{22ef}"),
        );
        row.classList.add("acct-row");
        row.dataset.connection = account.connectionId;
        return row;
      }),
      h("div", { class: "thing-foot" }, h("button", { type: "button", class: "edge-btn", onclick: () => openAddAccount(app, adapterId, draw) }, icon("plus"), "Add another\u{2026}")),
    );
  };
  const check = async (account) => {
    error.textContent = "";
    const reply = await app.act("checkConnection", { id: account.connectionId }, { silent: true });
    if (!reply.ok) error.textContent = reply.message;
    draw();
  };
  const rename = (account) => {
    const field = h("input", { value: account.name, maxLength: 30, "aria-label": "Name" });
    const wrong = h("p", { class: "dialog-error", role: "alert" });
    const save = h("button", { type: "button", class: "primary" }, "Save");
    const inner = sheet("Rename this account", "How it shows in the app.", h("label", { class: "field" }, field), wrong, h("div", { class: "dialog-actions" }, h("button", { type: "button", class: "quiet-btn", onclick: () => inner.close() }, "Cancel"), save));
    save.addEventListener("click", async () => {
      const reply = await app.act("renameAccount", { connectionId: account.connectionId, name: field.value }, { silent: true });
      if (!reply.ok) {
        wrong.textContent = reply.message;
        return;
      }
      inner.close();
      draw();
    });
    field.focus();
  };
  const remove = async (account) => {
    error.textContent = "";
    if (!(await confirm({ title: `Remove \u{201c}${account.name}\u{201d}?`, note: "It is taken out of Conclavier. Claude Code\u{2019}s folder for it and its sign-in stay as they are, yours to sign out of.", yes: "Remove account" }))) return;
    const reply = await app.act("removeAccount", { connectionId: account.connectionId }, { silent: true });
    if (!reply.ok) error.textContent = reply.message;
    draw();
  };
  return { node: h("div", {}, list, error), draw };
}

// ---- adding one -----------------------------------------------------------------------------
function openAddAccount(app, adapterId, redraw) {
  let added = null;
  let checked = false;
  const name = h("input", { value: "Work", maxLength: 30, "aria-label": "The account's name" });
  const error = h("p", { class: "dialog-error", role: "alert" });
  const next = h("button", { type: "button", class: "quiet-btn" }, "Continue");
  const command = h("span", { class: "cmd-text" });
  const copy = h("button", { type: "button", class: "quiet-btn" }, "Copy");
  const checkButton = h("button", { type: "button", class: "quiet-btn", disabled: true }, "Check");
  const found = h("div", { class: "found", hidden: true });
  const done = h("button", { type: "button", class: "primary", disabled: true }, "Add account");
  const cancel = h("button", { type: "button", class: "quiet-btn" }, "Cancel");
  const stepName = h("div", { class: "acct-step done" }, h("span", { class: "n", text: "1" }), h("div", {}, h("b", { text: "Name it" }), h("p", { text: "How it shows in the app." }), h("div", { class: "acct-name-row" }, name, next)));
  const stepSign = h("div", { class: "acct-step" }, h("span", { class: "n", text: "2" }), h("div", {}, h("b", { text: "Sign in to it in Claude Code" }), h("p", { text: "Open a terminal, run this, and sign in with that account in your browser. Claude Code keeps it in its own folder, apart from yours." }), h("div", { class: "cmd-box" }, command, copy)));
  const stepCheck = h("div", { class: "acct-step" }, h("span", { class: "n", text: "3" }), h("div", {}, h("b", { text: "Check it" }), h("p", { text: "The app asks Claude Code whether this folder is signed in, and on which plan." }), h("div", { class: "acct-check-row" }, checkButton), found));
  command.textContent = "Name it first.";
  copy.disabled = true;
  const dialog = sheet(
    "Add another Claude account",
    "For an account that is yours to use, such as your work account. The app never signs in for you.",
    h("div", { class: "acct-steps" }, stepName, stepSign, stepCheck),
    h("p", { class: "sheet-note", text: "Your work account\u{2019}s plan and its organisation\u{2019}s rules apply to what you send it. Remove takes it out of the app; Claude Code\u{2019}s folder and sign-in stay as they are, yours to sign out of." }),
    error,
    h("div", { class: "dialog-actions" }, cancel, done),
  );
  next.addEventListener("click", async () => {
    error.textContent = "";
    if (added) {
      const reply = await app.act("renameAccount", { connectionId: added.id, name: name.value }, { silent: true });
      if (!reply.ok) error.textContent = reply.message;
      return;
    }
    const reply = await app.act("addAccount", { adapterId, name: name.value }, { silent: true });
    if (!reply.ok) {
      error.textContent = reply.message;
      return;
    }
    added = reply.result;
    command.textContent = added.command;
    copy.disabled = false;
    checkButton.disabled = false;
    name.disabled = true;
    next.hidden = true;
    stepSign.classList.add("done");
    redraw?.();
  });
  copy.addEventListener("click", async () => {
    if (!added) return;
    try {
      await navigator.clipboard.writeText(added.command);
      app.toast("Copied. Paste it in a terminal.");
    } catch {
      app.toast("Select the line and copy it.", true);
    }
  });
  checkButton.addEventListener("click", async () => {
    if (!added) return;
    error.textContent = "";
    checkButton.disabled = true;
    checkButton.textContent = "Checking\u{2026}";
    const reply = await app.act("checkConnection", { id: added.id }, { silent: true });
    checkButton.disabled = false;
    checkButton.textContent = "Check again";
    const account = latest(app, added.id);
    found.hidden = false;
    if (reply.ok) {
      checked = true;
      found.className = "found";
      replace(found, h("span", { class: "tick", "aria-hidden": "true", text: "\u{2713}" }), h("span", {}, h("b", { text: `Signed in${account?.plan ? ` on a ${account.plan} plan` : ""}.` }), " Its limits show after its first answer."));
      stepCheck.classList.add("done");
      done.disabled = false;
    } else {
      found.className = "found not";
      replace(found, h("span", { text: reply.message }));
    }
    redraw?.();
  });
  cancel.addEventListener("click", () => dialog.close());
  // An account added here and never signed in is taken out again, however
  // the dialog is left: Cancel, the cross or Escape (D362).
  dialog.addEventListener("close", async () => {
    if (added && !checked) await app.act("removeAccount", { connectionId: added.id }, { silent: true });
    redraw?.();
  });
  done.addEventListener("click", () => {
    app.toast(`\u{201c}${latest(app, added.id)?.name ?? "The account"}\u{201d} is ready. Choose it for a project in the project\u{2019}s menu.`);
    redraw?.();
    dialog.close();
  });
  name.focus();
  name.select();
}

// ---- a project's account ----------------------------------------------------------------------
export function hasAccounts(app, adapterId = CLAUDE) {
  return accountsOf(app, adapterId).length > 1;
}

export function openProjectAccount(app, project, adapterId = CLAUDE) {
  const accounts = accountsOf(app, adapterId);
  const now = (project.accounts ?? []).find((one) => one.adapterId === adapterId) ?? null;
  let chosen = now?.connectionId ?? accounts.find((account) => account.usual)?.connectionId ?? null;
  let standIns = now?.standIns === true;
  const error = h("p", { class: "dialog-error", role: "alert" });
  const choices = h("div", { class: "choice-list", role: "radiogroup" });
  const standInBox = h("div", { class: "choice-list" });
  const drawChoices = () => {
    replace(
      choices,
      accounts.map((account) =>
        h(
          "button",
          { type: "button", class: `choice${account.connectionId === chosen ? " on" : ""}`, role: "radio", "aria-checked": String(account.connectionId === chosen), onclick: () => ((chosen = account.connectionId), drawChoices()) },
          h("i", { "aria-hidden": "true" }),
          h("span", {}, h("b", { text: account.name }), h("small", { text: [account.plan ? `${account.plan} plan` : null, account.ready ? null : "not ready"].filter(Boolean).join(", ") || "\u{a0}" })),
        ),
      ),
    );
    const usual = accounts.find((account) => account.connectionId === chosen)?.usual === true;
    const name = accounts.find((account) => account.connectionId === chosen)?.name ?? "it";
    replace(
      standInBox,
      !usual &&
        h(
          "button",
          { type: "button", class: `choice check${standIns ? " on" : ""}`, role: "checkbox", "aria-checked": String(standIns), onclick: () => ((standIns = !standIns), drawChoices()) },
          h("i", { "aria-hidden": "true" }),
          h("span", {}, h("b", { text: `Let ChatGPT or Gemini stand in when ${name} runs out` }), h("small", { text: "They are on your own plans. Off: the chat waits for this account." })),
        ),
    );
  };
  const save = h("button", { type: "button", class: "primary" }, "Save");
  const dialog = sheet(
    `Claude in ${project.name}`,
    "Every chat, run and step in this project uses this account.",
    choices,
    standInBox,
    h("p", { class: "sheet-note", text: "Changing it sends this project\u{2019}s chats, files and notes to the other account from the next message on. Nothing already sent is moved." }),
    error,
    h("div", { class: "dialog-actions" }, h("button", { type: "button", class: "quiet-btn", onclick: () => dialog.close() }, "Cancel"), save),
  );
  drawChoices();
  save.addEventListener("click", async () => {
    const usual = accounts.find((account) => account.connectionId === chosen)?.usual === true;
    const reply = await app.act("setProjectAccount", { projectId: project.id, adapterId, connectionId: chosen, standIns: usual ? false : standIns }, { silent: true });
    if (!reply.ok) {
      error.textContent = reply.message;
      return;
    }
    dialog.close();
  });
}

