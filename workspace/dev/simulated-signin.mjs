// A simulated adapter that has to be signed in, for the demonstration of
// O2-B and the check that drives it in the real window.
//
// It is the simulated adapter of O2-A (simulated-adapter.mjs), which makes
// its words up, with one thing added: it says that it signs in, at the
// simulated provider of simulated-oauth.mjs. So the whole of signing in can
// be seen working on this computer, from the press to the first made-up
// reply, without a provider, an account or a credential that means anything.
//
// It says `simulated`, so the app never records it as signed in, never shows
// it as live, and marks everything it does as simulated. It is never part of
// the app that `npm start` runs.

import { createSimulatedAdapter } from "./simulated-adapter.mjs";

export function createSimulatedSignInAdapter(provider, options = {}) {
  return {
    ...createSimulatedAdapter(options),
    id: "simulated-signin",
    label: "Simulated adapter with sign-in",
    providers: ["simulated sign-in"],
    routes: ["subscription"],
    simulated: true,
    auth: provider.contract(),
  };
}

// One connection the adapter serves, not signed in, and one direct chat whose
// assistant sits on it. Only in a workspace that has no such connection yet.
export function prepareSignInDemonstration(service, { projectId = null } = {}) {
  if (service.view().connections.some((connection) => connection.provider === "Simulated sign-in")) return null;
  const connectionId = service.saveConnection({
    label: "Simulated sign-in",
    provider: "Simulated sign-in",
    route: "subscription",
    notes: "For demonstration. Signing in here goes to a made-up page on this computer. No account and no provider are involved.",
  }).id;
  const conversationId = service.createConversation({ projectId, title: "Signing in (simulated)", mode: "direct" }).id;
  const seat = service.view().current.rosters.direct[0];
  service.saveRoster({ conversationId, mode: "direct", participants: [{ id: seat.id, role: "assistant", roleLabel: "Assistant", duty: "Makes up replies, once signed in", connectionId, provider: "", model: "simulated-reply", effort: null }] });
  service.renameConversation({ id: conversationId, title: "Signing in (simulated)", topic: "A simulated sign-in. No account, no provider, not an AI." });
  return { connectionId, conversationId };
}
