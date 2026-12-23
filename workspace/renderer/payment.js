// How each AI is paid for (H8, D331, D345): the person's own plan, which every
// AI starts with, or an API key of theirs, billed by use, up to a cap.
//
// The page names the AI and nothing else. A key is pasted once into a field
// that is cleared at once and is never shown again; "Use the key on this
// computer" names nothing: the main process knows which name to read.

import { $, h, icon, keepingFocus, replace } from "./dom.js";
import { confirm } from "./dialogs.js";

// Said before the first sign-in: whose plan it is, and who decides what it allows.
export const PLAN_NOTE = "Conclavier starts the AI programs on your PC with your own account. Check that your plan allows this; the maker decides, and can change it.";

const money = (usd) => (usd > 0 && usd < 0.01 ? "under $0.01" : `$${usd.toFixed(2)}`);
const listOf = (app) => app.state.view.pay ?? [];
const connectionOf = (app, one) => (app.state.view.ais ?? []).find((ai) => ai.id === one.adapterId)?.connectionId ?? null;

export function openPayment(app, adapterId = null) {
  const cards = payCards(app, adapterId);
  const dialog = h(
    "dialog",
    { class: "accounts-dialog pay-dialog", "aria-label": "Plans and API keys" },
    h("div", { class: "dialog-head" }, h("h2", { text: "Plans and API keys" }), h("button", { type: "button", class: "icon-btn close", "aria-label": "Close", onclick: () => dialog.close() }, icon("x"))),
    h("p", { class: "dialog-note tight", text: PLAN_NOTE }),
    cards.node,
  );
  dialog.addEventListener("close", () => dialog.remove());
  document.body.append(dialog);
  cards.draw();
  dialog.showModal();
  if (adapterId) $(`.pay-card[data-adapter="${adapterId}"]`, dialog)?.scrollIntoView({ block: "nearest" });
}

// The cards, one for each AI: in the dialog above, and in Settings, Accounts.
export function payCards(app, adapterId = null) {
  const list = h("div", { class: "pay-list" });
  // An AI whose key is being given: the API key side is shown, nothing has changed yet.
  const giving = new Set(adapterId && listOf(app).some((one) => one.adapterId === adapterId && one.by === "plan") ? [adapterId] : []);
  const said = new Map();
  // The fields stay the same ones while the cards are drawn anew, so that a
  // press on one AI's card takes nothing away that is typed on another's (D366).
  const fields = new Map();
  const same = (name, make) => {
    if (!fields.has(name)) fields.set(name, make());
    return fields.get(name);
  };
  const draw = () => keepingFocus(() => replace(list, listOf(app).map((one) => card(one))));

  // One change at a time for an AI; what came of it is said on its card.
  async function act(one, name, input, words) {
    said.set(one.adapterId, { text: words.doing });
    draw();
    const reply = await app.act(name, { adapterId: one.adapterId, ...input }, { silent: true });
    const result = reply.result ?? {};
    const failed = !reply.ok || result.ok === false;
    said.set(one.adapterId, failed ? { text: result.message ?? reply.message, bad: true } : result.ready === false ? { text: result.message ?? `${one.ai} did not answer its check.`, bad: true } : { text: words.done });
    if (!failed && ["payWith", "useAiKey", "pasteAiKey"].includes(name)) giving.delete(one.adapterId);
    draw();
  }

  async function choose(one, by, event) {
    if (!event.isTrusted) return;
    if (by === "plan") {
      giving.delete(one.adapterId);
      said.delete(one.adapterId);
      fields.delete(`${one.adapterId} key`);
      if (one.by === "plan") return draw();
      return act(one, "payWith", { by: "plan" }, { doing: `Putting ${one.ai} back on your plan\u{2026}`, done: `${one.ai} is back on your plan. Its key stays kept until you forget it.` });
    }
    if (one.by === "key") return;
    if (!one.kept) {
      giving.add(one.adapterId);
      said.delete(one.adapterId);
      return draw();
    }
    if (!(await confirm({ title: `Put ${one.ai} on your API key?`, note: `${one.provider} bills you for each answer. Conclavier sends nothing more once ${money(one.caps.day)} is spent in a day or ${money(one.caps.month)} in a month.`, yes: "Use the API key" }))) return;
    return act(one, "payWith", { by: "key" }, { doing: `Putting ${one.ai} on your API key\u{2026}`, done: `${one.ai} runs on your API key now.` });
  }

  function card(one) {
    const key = one.by === "key" || giving.has(one.adapterId);
    const line = said.get(one.adapterId);
    return h(
      "div",
      { class: "pay-card", dataset: { adapter: one.adapterId } },
      h(
        "div",
        { class: "pay-head" },
        h("b", {}, h("i", { class: `sq ai-${one.ai.toLowerCase()}`, "aria-hidden": "true" }), one.ai),
        h("span", { class: `state${one.ready ? " ready" : ""}`, text: one.ready ? "Ready" : "Not ready" }),
        connectionOf(app, one) && h("button", { type: "button", class: "quiet-btn", onclick: () => act(one, "checkConnection", { id: connectionOf(app, one) }, { doing: `Checking ${one.ai}\u{2026}`, done: `${one.ai} was checked just now.` }) }, "Check"),
        h("span", { class: "seg", role: "group", "aria-label": `How ${one.ai} is paid for` }, [["plan", "Your plan"], ["key", "API key"]].map(([by, words]) => h("button", { type: "button", class: (by === "key") === key ? "on" : "", "aria-pressed": String((by === "key") === key), onclick: (event) => choose(one, by, event) }, words))),
      ),
      h("p", { class: "pay-words", text: key ? `Charged by use to your ${one.provider} account, not your plan. The key goes only to ${one.program} on this PC.` : one.by === "plan" && one.ready ? `${one.program}, signed in with your own subscription${one.plan ? ` (${one.plan})` : ""}.` : `Your own subscription, through ${one.program}.${one.why ? ` ${one.why}` : ""}` }),
      key && keyRow(one),
      key && capsRow(one),
      line && h("p", { class: `pay-said${line.bad ? " bad" : ""}`, role: "status", text: line.text }),
    );
  }

  function keyRow(one) {
    if (one.kept)
      return h("div", { class: "pay-row" }, h("span", { text: "Key" }), h("span", {}, `${one.source === "computer" ? `${one.computerName}, read from this PC` : "The one you pasted"}, kept encrypted by Windows`, " ", h("button", { type: "button", class: "link", onclick: async (event) => {
        if (!event.isTrusted || !(await confirm({ title: `Forget ${one.ai}\u{2019}s API key?`, note: `${one.ai} cannot answer until you put it on your plan or give it a key again. The key still works at ${one.provider} until you end it there.`, yes: "Forget it" }))) return;
        await act(one, "forgetAiKey", {}, { doing: "Forgetting it\u{2026}", done: "The key was forgotten on this PC." });
      } }, "Forget it")));
    const input = same(`${one.adapterId} key`, () => h("input", { type: "password", autocomplete: "off", spellcheck: "false", placeholder: "Paste the key", "aria-label": `${one.ai}\u{2019}s API key` }));
    const words = { doing: `Checking ${one.ai} with the key\u{2026}`, done: `${one.ai} runs on your API key now. Whether ${one.provider} accepts the key shows with its first answer.` };
    const off = one.protectable === false;
    return h(
      "div",
      { class: "pay-row" },
      h("span", { text: "Key" }),
      h(
        "div",
        { class: "pay-key" },
        off && h("small", { text: "This computer cannot protect a key for your account here, so no key can be kept." }),
        h("div", { class: "pay-field" }, input, h("button", { type: "button", class: "quiet-btn", disabled: off, onclick: (event) => {
          if (!event.isTrusted) return;
          const key = input.value;
          input.value = "";
          if (key.trim()) act(one, "pasteAiKey", { key }, words);
        } }, "Use this key")),
        one.computerName && h("button", { type: "button", class: "link", disabled: off, onclick: (event) => event.isTrusted && act(one, "useAiKey", {}, words) }, `Use ${one.computerName} from this PC`),
        h("small", { text: "Read once, kept encrypted by Windows, never shown again." }),
      ),
    );
  }

  function capsRow(one) {
    const field = (value, words) => h("input", { type: "number", min: "0", step: "1", value: String(value), "aria-label": `${one.ai}, the most ${words}, in dollars` });
    // New fields only where the caps themselves changed.
    const { day, month, save } = same(`${one.adapterId} caps ${one.caps.day} ${one.caps.month}`, () => {
      const day = field(one.caps.day, "for a day");
      const month = field(one.caps.month, "for a month");
      const save = h("button", { type: "button", class: "quiet-btn", hidden: true, onclick: (event) => event.isTrusted && act(one, "setAiCaps", { day: day.valueAsNumber, month: month.valueAsNumber }, { doing: "Setting the caps\u{2026}", done: "The caps are set." }) }, "Set");
      const changed = () => (save.hidden = day.valueAsNumber === one.caps.day && month.valueAsNumber === one.caps.month);
      day.addEventListener("input", changed);
      month.addEventListener("input", changed);
      return { day, month, save };
    });
    return [
      h("div", { class: "pay-row" }, h("span", { text: "Spend at most" }), h("div", { class: "pay-caps" }, "$", day, "a day, $", month, "a month", save)),
      h("div", { class: "pay-row" }, h("span", { text: "Spent" }), h("div", {}, one.spent.month > 0 ? `${one.about ? "About " : ""}${money(one.spent.day)} today, ${money(one.spent.month)} this month` : "Nothing yet", h("small", { text: `${one.about ? "Worked out from the tokens at the listed prices. " : ""}Nothing is sent once a cap is reached. Answers under way can go a little past it, so set a limit at ${one.provider} too.` }))),
    ];
  }

  return { node: list, draw };
}
