// The rosters a new workspace starts with.
//
// These are the owner's preferred starting points, written into the presets
// table once, when a workspace is created. From then on they are rows like
// any other: they can be edited, replaced or removed, and nothing in the app
// reads this file again. No model here is required by any mode, and the order
// is not a ranking.
//
// The model names are labels. A workspace has not checked them against any
// account, and shows them as not checked.

export const SEED_PRESETS = [
  {
    key: "orchestra",
    name: "Lead, orchestrator and workers",
    mode: "orchestra",
    participants: [
      { role: "lead", roleLabel: "Team Lead", duty: "Conversation & review", provider: "OpenAI", model: "GPT", effort: null },
      { role: "orchestrator", roleLabel: "Orchestrator", duty: "Delegation & coordination", provider: "Anthropic", model: "Opus 5.5", effort: "medium" },
      { role: "worker", roleLabel: "Worker", duty: "Implementation", provider: "Anthropic", model: "Fable 5.2", effort: null },
      { role: "worker", roleLabel: "Research", duty: "Reading and search", provider: "Anthropic", model: "Sonnet", effort: null },
      { role: "specialist", roleLabel: "Media tool", duty: "Images, audio and video", provider: "Local runtime", model: "Local runtime", effort: null },
    ],
  },
  {
    key: "group",
    name: "Group discussion",
    mode: "group",
    participants: [
      { role: "member", roleLabel: "Member", duty: "", provider: "OpenAI", model: "GPT", effort: null },
      { role: "member", roleLabel: "Member", duty: "", provider: "Anthropic", model: "Opus 5.5", effort: null },
      { role: "member", roleLabel: "Member", duty: "", provider: "Anthropic", model: "Sonnet", effort: null },
    ],
  },
  {
    key: "direct",
    name: "Direct chat",
    mode: "direct",
    participants: [{ role: "assistant", roleLabel: "Assistant", duty: "", provider: "OpenAI", model: "GPT", effort: null }],
  },
];

// The connections a new workspace lists. They describe nothing but a name:
// no account, no sign-in, no key. Each reads "Not connected" until an adapter
// exists and has reached it.
export const SEED_CONNECTIONS = [
  { label: "OpenAI", provider: "OpenAI", route: "unspecified" },
  { label: "Anthropic", provider: "Anthropic", route: "unspecified" },
  { label: "Local runtime", provider: "Local runtime", route: "local_runtime" },
];
