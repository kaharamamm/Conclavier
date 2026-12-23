// Settings, Accounts (H8, D371, D372): how each AI is paid for, the person's
// Claude accounts, and connections described by hand, on one page.

import { $, h, icon, replace } from "./dom.js";
import { ACCOUNTS_NOTE, accountList } from "./accounts.js";
import { PLAN_NOTE, payCards } from "./payment.js";
import { openConnections } from "./dialogs.js";

let made = null;
export function renderAccounts(app, shown) {
  if (!shown) {
    // What was typed and not used is not kept once the page is left.
    if (made) for (const id of ["accPlans", "accClaude", "accConnections"]) replace($(`#${id}`));
    made = null;
    return;
  }
  const { view } = app.state;
  const claude = (view.accounts ?? []).find((one) => one.adapterId === "claude-code");
  if (!made) {
    made = { pay: payCards(app), claude: accountList(app) };
    replace($("#accPlans"), h("p", { class: "page-lead", text: PLAN_NOTE }), made.pay.node);
    replace($("#accClaude"), h("div", { class: "part-head" }, h("h2", { text: "Your Claude accounts" })), h("p", { class: "page-lead", text: ACCOUNTS_NOTE }), made.claude.node);
  }
  $("#accPlans").hidden = (view.pay ?? []).length === 0;
  $("#accClaude").hidden = !claude;
  made.pay.draw();
  made.claude.draw();
  const ready = view.connections.filter((one) => one.status.ready).length;
  const words = view.connections.length === 0 ? "None described." : `${view.connections.length} described, ${ready} ready.`;
  replace($("#accConnections"), h("div", { class: "part-head" }, h("h2", { text: "Connections" })), h("div", { class: "line" }, h("div", {}, h("b", { text: "Every way an AI is reached" }), h("small", { text: `${words} Add one by hand, choose its models, or open a coding session.` })), h("div", { class: "ends" }, h("button", { type: "button", class: "edge-btn", id: "openConnections", onclick: () => openConnections(app) }, "Open", icon("i-right", "icon chev")))));
}
