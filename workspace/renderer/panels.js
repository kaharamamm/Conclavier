// Two of the pages: the activity ledger, and the library of files.

import { $, h, icon, replace } from "./dom.js";
import { filesShown, placeOf } from "./frame.js";
import { fileIcon, fileLine, whenLabel } from "./logic.js";
import { renderFolder } from "./folder.js";

// The newest first, by day; a long line opens on a press.
const dayOf = (iso) => {
  const words = whenLabel(iso);
  const time = /\d\d:\d\d$/.exec(words)?.[0] ?? "";
  return { day: words.slice(0, words.length - time.length).trim().replace(/,$/, "") || "Today", time };
};
// The lines of what was done: `events` with the oldest first, as they are kept.
export function eventRows(app, events) {
  const opened = (app.state.openEvents ??= new Set());
  let last = null;
  return [...events].reverse().map((event) => {
    const { day, time } = dayOf(event.at);
    const head = !event.sample && day !== last ? h("h3", { class: "day", text: day }) : null;
    last = day;
    const line = h(
      "button",
      {
        type: "button",
        class: `timeline-row${opened.has(event.id) ? " whole" : ""}`,
        dataset: { event: String(event.id), type: event.type },
        onclick: () => {
          const now = !opened.has(event.id);
          if (now) opened.add(event.id);
          else opened.delete(event.id);
          line.classList.toggle("whole", now);
        },
      },
      h("i", { class: event.ai ? `sq ai-${event.ai}` : `mark${event.person ? " you" : ""}`, "aria-hidden": "true" }),
      h("span", { class: "did" }, h("span", { text: event.summary }), (event.sample || event.simulated) && h("small", { text: event.sample ? "Sample event, no AI request" : "Simulated adapter, no AI request" })),
      h("time", { text: event.sample ? "" : time }),
    );
    return [head, line];
  });
}
export function renderActivity(app) {
  const { view } = app.state;
  const current = view.current;
  const panel = $("#activity");
  // A build that can talk with an AI in a chat may have called a provider: the ledger below says when.
  const none = (view.app?.chats ?? []).length > 0 ? "" : " No provider has been called.";
  if (!current) {
    replace(panel, h("p", { class: "empty-note", text: `Open a project or a chat to see what was done in it.${none}` }));
    return;
  }
  const { events, hasEarlier: more } = app.loadedEvents();
  const hasSample = events.some((event) => event.sample);
  replace(
    panel,
    h("p", { class: "page-lead", text: hasSample ? "Sample event timeline. No provider has been called." : `Recorded on this PC.${none}` }),
    h("div", { id: "timeline" }, eventRows(app, events), events.length === 0 && h("p", { class: "empty-note", text: "Nothing has been recorded here yet." })),
    more && h("button", { class: "earlier edge-btn", type: "button", onclick: () => app.loadEarlierEvents() }, "Show earlier"),
  );
}

function assetPreview(asset) {
  if (asset.statusLabel && !asset.preview) {
    return h("div", { class: "asset-preview" }, h("div", {}, icon("alert"), h("div", { class: "state", text: asset.statusLabel })));
  }
  if (asset.preview === "image") return h("div", { class: "asset-preview" }, h("img", { src: asset.url, alt: asset.name, loading: "lazy" }));
  if (asset.preview === "video") return h("div", { class: "asset-preview" }, h("video", { src: asset.url, muted: true, preload: "metadata", "aria-label": asset.name }));
  return h("div", { class: "asset-preview" }, icon(fileIcon(asset)));
}

const assetCard = (app, asset) =>
  h(
    "button",
    { class: `asset${asset.statusLabel ? " problem" : ""}`, type: "button", dataset: { asset: asset.id }, "aria-label": `Open ${asset.name}`, onclick: () => app.openFile(asset.id) },
    assetPreview(asset),
    h("div", { class: "asset-info" }, h("b", { text: asset.name }), h("small", { text: fileLine(asset) })),
  );

export function renderFiles(app) {
  const { view } = app.state;
  const current = view.current;
  // The same page, whole or beside the chat; drawn where it is shown.
  const whole = placeOf(app) === "files";
  const panel = $(whole ? "#filesPage" : "#files");
  replace($(whole ? "#files" : "#filesPage"));
  if (!filesShown(app)) return;
  // The files of the one folder (D349); below them, what is linked or
  // attached from elsewhere and the pictures of the chats, which open here.
  if (view.folder && !current?.sample) {
    const library = current?.library ?? [];
    if (!$("#folderFiles", panel)) replace(panel, h("div", { id: "folderFiles" }), h("div", { id: "folderMedia" }));
    replace(
      $("#folderMedia"),
      library.length > 0 && [
        h("div", { class: "part-head media-head" }, h("h2", { text: "Pictures and attached files" }), h("small", { class: "muted", text: "From the chats. An attached file stays where it is." })),
        h("div", { class: "asset-grid", id: "assetGrid" }, library.map((asset) => assetCard(app, asset))),
      ],
    );
    renderFolder(app);
    return;
  }
  if (!current) {
    replace(
      panel,
      h("div", { class: "lib-head" }, h("div", {}, h("h2", { text: "Project library" }), h("span", { class: "muted small", text: "Files, images, audio and video together." }))),
      h("p", { class: "empty-note", text: "Open a project or a conversation to see its files." }),
    );
    return;
  }
  replace(
    panel,
    h(
      "div",
      { class: "lib-head" },
      h("div", {}, h("h2", { text: current.project ? "Project library" : "Conversation files" }), h("span", { class: "muted small", text: "Files, images, audio and video together." })),
      h("button", { class: "quiet-btn", type: "button", id: "addFile", onclick: () => app.addFiles("library") }, "Add local file"),
    ),
    h(
      "div",
      { class: "asset-grid", id: "assetGrid" },
      current.library.map((asset) => assetCard(app, asset)),
    ),
    h("p", {
      class: "empty-note",
      text: "Add a local image, audio, video or text file to preview it here. A file stays where it is on this PC: the workspace keeps a link to it and says so when it goes missing or changes. Nothing is uploaded, and no generation adapter is connected.",
    }),
  );
}
