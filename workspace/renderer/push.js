// A push of a linked project's branch, on the person's press (D313).
//
// "Push…" asks the main process what would be sent: the remote and its
// address (with no user name or password), the branch on both sides and the
// commits. The main process holds that under a token; the Push button sends
// the token and nothing else, after the sheet has been on screen for a
// second, on a real press of the pointer. The page never names a folder, a
// remote, a branch or a commit to send.

import { $, h, replace } from "./dom.js";

const VISIBLE_MS = 1_000;
const real = (event) => event.isTrusted && event.detail >= 1;
const plural = (count, word) => `${count} ${word}${count === 1 ? "" : "s"}`;

let shown = 0;

export async function openPush(app, projectId) {
  const dialog = $("#pushDialog");
  const turn = ++shown;
  $("#pushTitle").textContent = "Push your branch";
  $("#pushError").textContent = "";
  replace($("#pushBody"), h("p", { class: "dialog-note", text: "Looking at your branch and asking its remote what it has\u{2026}" }));
  replace($("#pushActs"), h("button", { type: "button", class: "quiet-btn", onclick: () => dialog.close() }, "Cancel"));
  if (!dialog.open) dialog.showModal();
  const reply = await app.act("pushLook", { projectId }, { silent: true });
  const look = reply.ok ? reply.result : reply;
  if (turn !== shown || !dialog.open) return;
  if (!look.ok) {
    replace($("#pushBody"), h("p", { class: "push-why", text: look.message }));
    replace($("#pushActs"), h("button", { type: "button", class: "primary", onclick: () => dialog.close() }, "Close"));
    return;
  }
  $("#pushTitle").textContent = `Push ${look.branch}`;
  if (look.upToDate) {
    replace($("#pushBody"), facts(look), h("p", { class: "dialog-note", text: `${look.remote} already has ${look.remoteBranch} as it is, at ${look.head}. Nothing to push.` }));
    replace($("#pushActs"), h("button", { type: "button", class: "primary", onclick: () => dialog.close() }, "Close"));
    return;
  }
  const count = look.commits.length;
  const go = h("button", { type: "button", class: "primary", disabled: true }, look.more ? `Push ${count}+ commits` : `Push ${plural(count, "commit")}`);
  setTimeout(() => {
    if (turn === shown && go.isConnected && !go.dataset.sent) go.disabled = false;
  }, VISIBLE_MS);
  go.addEventListener("click", async (event) => {
    if (!real(event) || go.disabled) return;
    go.dataset.sent = "1";
    go.disabled = true;
    go.textContent = "Pushing\u{2026}";
    $("#pushError").textContent = "";
    const sent = await app.act("pushGo", { token: look.token }, { silent: true });
    const done = sent.ok ? sent.result : sent;
    if (turn !== shown) return;
    replace($("#pushBody"), facts(look), h("p", { class: done.ok && done.confirmed ? "push-done" : "push-why", text: done.message }));
    replace($("#pushActs"), h("button", { type: "button", class: "primary", onclick: () => dialog.close() }, done.ok ? "Done" : "Close"));
  });
  replace(
    $("#pushBody"),
    facts(look),
    h(
      "div",
      { class: "push-commits" },
      h("div", { class: "push-commits-head", text: look.more ? `The ${count} newest of more than ${count} commits` : plural(count, "commit") }),
      ...look.commits.map((commit) => h("div", { class: "push-commit" }, h("code", { text: commit.sha }), h("span", { text: commit.subject }))),
    ),
    h("p", { class: "dialog-note", text: "Git sends exactly these, with your own sign-in: only a fast forward, never forced, no tags. Conclavier never sees your sign-in." }),
  );
  replace($("#pushActs"), h("button", { type: "button", class: "quiet-btn", onclick: () => dialog.close() }, "Cancel"), go);
}

// Where it goes.
function facts(look) {
  return h(
    "div",
    { class: "push-facts" },
    h("span", { text: "To" }),
    h("span", {}, h("b", { text: look.remote }), look.url ? h("small", { text: look.url }) : null),
    h("span", { text: "Branch" }),
    h("span", {}, h("code", { text: look.branch }), " \u{2192} ", h("code", { text: look.remoteBranch }), look.newBranch ? h("small", { text: ` new on ${look.remote}` }) : null),
    h("span", { text: "Up to" }),
    h("span", {}, h("code", { text: look.head }), look.there && !look.upToDate ? h("small", { text: ` from ${look.there}` }) : null),
  );
}
