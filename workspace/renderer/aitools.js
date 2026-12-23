// Settings, What the AIs may use (H6, the approved design page
// `design/h6-ai-tools/`, screen A): one row per AI, one switch per tool, and
// under each switch the fence that holds whatever is on. Every switch is a
// change the main process checks (changeLeadPolicy); a tool an AI cannot
// have is shown with why, and cannot be turned on.

import { $, h, lineOf, replace, switchOf, tableOf } from "./dom.js";

// Under each switch: where the fence is, for that AI.
const FENCE = {
  "claude-code": {
    work: "Reads and searches the web, and works with files",
    commands: "Run by Conclavier in the sandbox",
    pictures: "None of its own. It can ask a service.",
  },
  "codex-chat": {
    work: "Its files go with its commands",
    commands: "Run in its own sandbox",
    pictures: "On your ChatGPT plan",
  },
  antigravity: {
    work: "Its web search cannot be turned off",
    commands: "Run by Conclavier in the sandbox",
    pictures: "Off stops an answer that starts one",
  },
};

// "Web and files" is one switch: for ChatGPT its files go with its commands,
// and Gemini's web search cannot be turned off, so there it is its files.
function workOf(id, tools) {
  if (id === "codex-chat") return { on: tools.web, change: [["web", !tools.web]] };
  if (id === "antigravity") return { on: tools.files, change: [["files", !tools.files]] };
  const on = tools.web && tools.files;
  return { on, change: [["web", !on], ["files", !on]] };
}

const cell = (on, what, words, onChange) => h("span", { class: "cell" }, switchOf(on, what, onChange), h("small", { text: words }));

export function renderToolGrid(app) {
  const view = app.state.view;
  const policy = view.settings.leadPolicy;
  const chats = (view.app.chats ?? []).filter((chat) => chat.tools && FENCE[chat.id]);
  const change = async (pairs) => {
    for (const [tool, on] of pairs) {
      const reply = await app.act("changeLeadPolicy", { change: { tool: { adapter: pairs.adapter, tool, on } } }, { silent: true });
      if (!reply.ok) {
        $("#toolGridError").textContent = reply.message;
        break;
      }
      $("#toolGridError").textContent = "";
    }
    renderToolGrid(app);
  };
  const rows = chats.map((chat) => {
    const tools = policy.tools[chat.id] ?? {};
    const onKey = (view.pay ?? []).find((one) => one.adapterId === chat.id)?.by === "key";
    const fence = { ...FENCE[chat.id], ...(onKey && chat.id !== "claude-code" ? { pictures: "None on an API key: a picture\u{2019}s cost is not reported" } : {}) };
    const work = workOf(chat.id, tools);
    const pairs = (list) => Object.assign(list, { adapter: chat.id });
    return [
      h("span", { class: "who" }, h("i", { class: `sq ai-${chat.label.toLowerCase()}`, "aria-hidden": "true" }), h("b", { text: chat.label })),
      cell(work.on, `${chat.label}: web and files`, fence.work, () => change(pairs(work.change))),
      chat.tools.commands ? cell(tools.commands === true, `${chat.label}: commands`, fence.commands, () => change(pairs([["commands", !tools.commands]]))) : h("small", { text: fence.commands }),
      chat.tools.pictures ? cell(tools.pictures === true, `${chat.label}: pictures`, fence.pictures, () => change(pairs([["pictures", !tools.pictures]]))) : h("small", { text: fence.pictures }),
    ];
  });
  replace(
    $("#toolGrid"),
    chats.length > 0 && tableOf("may-use", ["", "Web and files", "Commands", "Pictures"], rows),
    h("h3", { class: "own-head", text: "Where they stop" }),
    lineOf("Web", "Public pages, signed in to nothing. Website tabs only where you turned them on."),
    lineOf("Files", "The project\u{2019}s folder or the chat\u{2019}s own. In a project with a repository, a run works in a copy. In a run, anything else asks you; in a chat, it is refused."),
    lineOf("Commands", "In that folder, with no internet, ten minutes at most. A project can allow the internet for a run."),
    lineOf("Pictures", "Kept in the chat\u{2019}s files"),
    lineOf("Always", "They never see your sign-ins or keys, and never pay. Anything that costs credits asks you."),
  );
  $("#toolGridNone").hidden = chats.length > 0;
}

export function initToolGrid(app) {
  for (const tab of document.querySelectorAll('#settingsPage [role=tab][data-section="tools"]')) tab.addEventListener("click", () => renderToolGrid(app));
}
