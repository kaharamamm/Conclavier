// The three ways a conversation can be held, and who takes part in each.
//
//   direct     one assistant. No team lead, no orchestrator.
//   group      several members, addressed by hand.
//   orchestra  a lead, optionally an orchestrator, and workers.
//
// None of this names a model. Which model sits in which seat is the person's
// choice, kept with the conversation; the app's presets are only a starting
// point that can be edited or replaced (see presets.mjs).

export const MODES = ["direct", "group", "orchestra"];

// "orchestra" is shown as Team Lead since H4 (D193): the person gives a goal,
// and one AI of the chat leads the others to it.
export const MODE_LABEL = { direct: "Direct chat", group: "Group chat", orchestra: "Team Lead" };

// A group chat whose AIs answer each other (H8, D358): kept as a group, with
// a mark of its own, and offered beside the modes.
export const BRAINSTORM = "brainstorm";
export const BRAINSTORM_LABEL = "Brainstorm";
export const kindOfChat = (conversation) => (conversation.mode === "group" && conversation.brainstorm === 1 ? BRAINSTORM : conversation.mode);
export const kindLabel = (kind) => (kind === BRAINSTORM ? BRAINSTORM_LABEL : MODE_LABEL[kind]);

export const ROLE_LABEL = {
  assistant: "Assistant",
  member: "Member",
  lead: "Team Lead",
  orchestrator: "Orchestrator",
  worker: "Worker",
  specialist: "Specialist",
};

// How many of each role a mode's roster may hold. An orchestra works without
// an orchestrator: a simple request does not need two coordinators.
export const SEATS = {
  direct: { assistant: { min: 1, max: 1 } },
  group: { member: { min: 1, max: 12 } },
  orchestra: { lead: { min: 1, max: 1 }, orchestrator: { min: 0, max: 1 }, worker: { min: 0, max: 12 }, specialist: { min: 0, max: 6 } },
};

export const rolesOf = (mode) => Object.keys(SEATS[mode] ?? {});

// Whether a list of participants is a roster the mode can hold.
export function checkRoster(mode, participants) {
  const seats = SEATS[mode];
  if (!seats) return { ok: false, message: "That is not a mode." };
  const counts = {};
  for (const participant of participants) {
    if (!Object.hasOwn(seats, participant.role)) {
      return { ok: false, message: `${MODE_LABEL[mode]} has no ${ROLE_LABEL[participant.role] ?? "such"} role.` };
    }
    counts[participant.role] = (counts[participant.role] ?? 0) + 1;
  }
  for (const [role, { min, max }] of Object.entries(seats)) {
    const count = counts[role] ?? 0;
    if (count < min) return { ok: false, message: `${MODE_LABEL[mode]} needs ${min === 1 ? "one" : min} ${ROLE_LABEL[role]}.` };
    if (count > max) return { ok: false, message: `${MODE_LABEL[mode]} holds at most ${max === 1 ? "one" : max} ${ROLE_LABEL[role]}${max === 1 ? "" : "s"}.` };
  }
  return { ok: true };
}

const named = (participant) => (participant?.model ? participant.model : "No model chosen");

// Who a message typed in the composer is addressed to, in words.
export function composerTarget(mode, roster) {
  if (mode === "group") {
    return { pill: "Group chat \u{b7} asked at the same time", placeholder: "Message the group\u{2026}" };
  }
  if (mode === "orchestra") {
    const lead = roster.find((participant) => participant.role === "lead");
    return { pill: `${named(lead)} \u{b7} ${lead?.roleLabel ?? ROLE_LABEL.lead}`, placeholder: `Message your ${lead?.roleLabel ?? ROLE_LABEL.lead}\u{2026}` };
  }
  const assistant = roster.find((participant) => participant.role === "assistant");
  return { pill: `${named(assistant)} \u{b7} Direct`, placeholder: assistant?.aiName ? `Message ${assistant.aiName}\u{2026}` : assistant?.model ? `Message ${assistant.model}\u{2026}` : "Write a message\u{2026}" };
}
