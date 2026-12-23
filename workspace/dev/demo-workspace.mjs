// What the demonstration puts in a workspace before its window opens: one
// connection that the simulated adapter serves, checked by that adapter, and
// one direct chat whose assistant sits on it. Used by the demonstration and
// by the check that drives it in the real window; never by the app itself.

// Shorter than the app's own limits, so that each can be seen happening.
export const DEMO_LIMITS = Object.freeze({ acknowledgeMs: 8_000, idleMs: 15_000, totalMs: 120_000, stopConfirmMs: 4_000, requestsPerDay: 30 });

export const DEMO_TITLE = "Conclavier \u{2014} simulated adapter demonstration (not an AI)";

// Only in a workspace that has no such connection yet, so that opening the
// same folder again adds nothing.
export async function prepareDemonstration(service, host) {
  if (service.view().connections.some((connection) => connection.provider === "Simulated")) return null;
  const connectionId = service.saveConnection({
    label: "Simulated adapter",
    provider: "Simulated",
    route: "local_runtime",
    notes: "For demonstration. A program on this computer that makes its answers up. It is not an AI and reaches no provider.",
  }).id;
  const checked = await host.checkConnection({ id: connectionId });
  if (!checked.ok) throw new Error(`the simulated adapter could not be checked: ${checked.message}`);
  const projectId = service.createProject({ name: "Simulated adapter demonstration" }).id;
  const conversationId = service.createConversation({ projectId, title: "Streaming and stopping", mode: "direct" }).id;
  const seat = service.view().current.rosters.direct[0];
  service.saveRoster({ conversationId, mode: "direct", participants: [{ id: seat.id, role: "assistant", roleLabel: "Assistant", duty: "Makes up replies", connectionId, provider: "", model: "simulated-reply", effort: null }] });
  service.renameConversation({ id: conversationId, title: "Streaming and stopping", topic: "A simulated adapter. Not an AI." });
  return { connectionId, projectId, conversationId };
}
