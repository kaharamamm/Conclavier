// The sample workspace.
//
// It exists so that the app can be looked at before any provider is
// connected: a project, a conversation in each mode, one delegated piece of
// work with its handoffs, two files and two usage readings. It is the content
// of the owner-approved interface reference (design/orchestra-workspace/),
// turned into records.
//
// None of it happened. No model wrote these messages, nobody delegated this
// work, and the usage figures were typed in. Every record made from this file
// is stored with origin "fixture", is labelled as sample wherever it is
// shown, and can be taken out again in one step. A workspace holds it only if
// the person asks for it.

export const SAMPLE_SOURCE = "Sample data";

export const SAMPLE = {
  projects: [
    {
      key: "aihq",
      name: "Workspace app",
      conversations: [
        { key: "design", title: "Workspace design", topic: "One workspace. Your choice of team.", mode: "orchestra" },
        { key: "research", title: "Provider research", topic: "", mode: "direct" },
      ],
    },
    { key: "lore", name: "Lore-Forge", conversations: [] },
    { key: "spectra", name: "Stage lights", conversations: [] },
  ],
  // Conversations that belong to no project.
  loose: [
    { key: "smaller", title: "A smaller orchestra", topic: "", mode: "orchestra" },
    { key: "creative", title: "Creative experiments", topic: "", mode: "group" },
  ],
  // The conversation that is opened when the sample is added.
  open: "design",

  messages: {
    design: [
      {
        key: "ask",
        author: "person",
        body: "Let\u{2019}s build the workspace we discussed. Keep the team configurable, use the right model for each task, and let me see what everyone is doing.",
      },
      {
        key: "plan",
        author: "lead",
        body:
          "We\u{2019}ll keep your conversation at the centre. I\u{2019}ll turn the goal into a clear brief, review the team\u{2019}s results, and bring questions and decisions back to you.\n\n" +
          "The orchestrator can coordinate focused workers, while you can switch models or return to direct chat whenever you want.",
        labels: ["Editable roles", "Bounded context", "Human decisions"],
        assets: ["brief"],
      },
    ],
    research: [{ key: "question", author: "person", body: "Which providers can this workspace reach today, and what would each one cost me?" }],
  },

  // One delegated piece of work, as it would be recorded. Seats are named by
  // their place in the orchestra preset: lead, orchestrator, worker 0 and 1,
  // specialist 0.
  run: {
    conversation: "design",
    title: "The smallest useful workspace slice",
    tasks: [
      {
        key: "brief",
        message: "plan",
        from: "lead",
        to: "orchestrator",
        title: "Brief \u{2192} Orchestrator",
        brief: "Plan the smallest useful workspace slice. Delegate only relevant work and return a concise result with evidence.",
        context: {
          summary: "3 selected messages and one referenced brief. The full project history is not automatically broadcast.",
          goal: "Build the smallest useful workspace slice.",
          scope: "Local project/chat shell and editable roles.",
          acceptance: "No fake live connections, no provider calls.",
          references: ["workspace-brief.md"],
        },
      },
      { key: "build", parent: "brief", from: "orchestrator", to: "worker:0", title: "Implementation slice and validation", brief: "Build the bounded workspace slice and report validation." },
      { key: "read", parent: "brief", from: "orchestrator", to: "worker:1", title: "Interpret relevant files after exact search", brief: "Interpret the relevant files returned by exact search." },
      { key: "media", parent: "brief", from: "orchestrator", to: "specialist:0", title: "Optional compatible media experiment", brief: "Try one compatible media experiment, if a local runtime is available." },
    ],
    // The handoffs, in order. These become rows of the activity ledger.
    events: [
      { type: "task.prepared", task: "brief", from: "lead", to: null, detail: "Team Lead prepared a task brief." },
      { type: "task.dispatched", task: "brief", from: "lead", to: "orchestrator", detail: "Prepare a focused plan and delegate eligible work." },
      { type: "task.dispatched", task: "build", from: "orchestrator", to: "worker:0", detail: "Build the bounded workspace slice and report validation." },
      { type: "task.dispatched", task: "read", from: "orchestrator", to: "worker:1", detail: "Interpret the relevant files returned by exact search." },
      { type: "run.results_returned", task: "brief", from: "orchestrator", to: "lead", detail: "Review the results and return open decisions to you." },
    ],
  },

  // Files that come with the app, in workspace/fixtures/.
  assets: [
    {
      key: "direction",
      file: "workspace-direction.svg",
      name: "Workspace direction",
      kind: "artifact",
      description: "Sample illustration \u{b7} Not an AI-generated image",
      project: "aihq",
      conversation: null,
      sourceTask: null,
    },
    {
      key: "brief",
      file: "workspace-brief.md",
      name: "workspace-brief.md",
      kind: "artifact",
      description: "Sample artifact \u{b7} Project context",
      project: "aihq",
      conversation: "design",
      sourceTask: "brief",
    },
  ],

  // Typed in, not measured.
  usage: [
    { conversation: "design", kind: "tokens", scope: "conversation", unit: "tokens", value: 12_400 },
    { conversation: "design", kind: "context", scope: "conversation", unit: "percent", value: 18 },
  ],
};
