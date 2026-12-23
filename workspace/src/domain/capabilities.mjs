// What a connection can really do, and how the app finds out.
//
// The rule: the app knows a capability only from an adapter that has done the
// thing. A name typed into a field is a wish, and is shown as one.
//
//   Provider, account, connection, model, role and running agent are six
//   different things. A connection is one configured way to reach a provider.
//   It climbs five steps, each reported by its adapter and by nothing else:
//
//     configured     somebody described it here
//     discovered     the adapter found the program or service
//     authenticated  the adapter holds a working sign-in
//     reachable      a request got an answer
//     verified       a complete real request finished
//
// This version ships no adapter. So every connection stays at "configured",
// no model is verified, and nothing can be sent. What runs an adapter is the
// request host (src/requests/host.mjs), built in O2-A; the tests and the
// demonstration give it adapters of their own, which are never part of the
// app that is started with `npm start`.

/**
 * What an adapter must offer. No adapter for a provider implements this yet.
 *
 * The host calls these four and nothing else, and trusts none of them: what
 * `check` and `listModels` return is read field by field, what `send` yields
 * is read by readAdapterEvent (domain/requests.mjs), and every wait is bounded.
 *
 * @typedef {object} ProviderAdapter
 * @property {string} id                 a stable name, kept in connections.adapter
 * @property {string} [label]            what the person is shown
 * @property {string[]} providers        the providers it serves, as a connection names them, in lower case
 * @property {string[]} routes           the access routes it serves: subscription, api_key, local_runtime, bridge
 * @property {boolean} [simulated]       true for an adapter that makes its answers up and reaches nothing
 * @property {string} [kind]             what it runs: "conversation" (the default) or "coding_session". See ADAPTER_KINDS
 * @property {object} [auth]             how it signs in at its provider, for one that must. Read by
 *           readContract (auth/oauth.mjs) and run by the auth manager (auth/manager.mjs), on a person's
 *           action only. With it come the adapter's own calls to the provider: exchange, refresh, jwks, revoke
 * @property {(connection: object, context?: { credentials: () => object | null }) => Promise<object>} check
 *           find and reach. Returns what it did: { discovered, authenticated, reachable, error? }.
 *           The host writes the time. It never signs in: an adapter with `auth` is checked only
 *           while it is signed in, and what it says of being signed in is not what is recorded
 * @property {(connection: object, context?: { credentials: () => object | null }) => Promise<object[]>} listModels
 *           the account's own catalog: { model, efforts?: string[] | null }
 * @property {(request: object, context: { signal: AbortSignal, credentials?: () => object | null }) => AsyncIterable<object>} send
 *           one request; yields acknowledged, content, usage, completed or failed
 * @property {(requestId: string) => Promise<unknown>} cancel
 *           asks the provider to stop; resolves when it has
 */

// The adapters this build contains.
export const ADAPTERS = Object.freeze([]);

// What an adapter runs. The two are different things and are never shown or
// used as one another, even where one account stands behind both:
//
//   conversation     one request, one reply: text in, text out, as it arrives.
//                    This is what the request host runs (requests/host.mjs).
//   coding_session   an agent that works in a folder over many turns: it reads
//                    and writes files, runs commands, asks for permission and
//                    is interrupted. It has a session, a place on disk and
//                    decisions of its own, and none of those is a request.
//                    Nothing in this version runs one: the request host does
//                    not take it, and a message is never given to it.
export const ADAPTER_KINDS = ["conversation", "coding_session"];
export const adapterKind = (adapter) => (adapter?.kind === undefined ? "conversation" : adapter.kind);

// Whether an adapter is one that can reach this connection: the provider the
// person named, and the route they intend.
export function adapterServes(adapter, connection) {
  const provider = String(connection.provider ?? "").trim().toLowerCase();
  return Array.isArray(adapter.providers) && adapter.providers.includes(provider) && Array.isArray(adapter.routes) && adapter.routes.includes(connection.route);
}

export const adapterIds = () => ADAPTERS.map((adapter) => adapter.id);

export const ROUTES = ["subscription", "api_key", "local_runtime", "bridge", "unspecified"];

export const ROUTE_LABEL = {
  subscription: "Subscription sign-in",
  api_key: "API key (billed separately)",
  local_runtime: "Local runtime on this computer",
  bridge: "The existing ChatGPT-to-Claude bridge",
  unspecified: "Not decided",
};

// The efforts that are suggested before any connection says what it supports.
// They are suggestions and no more: a person may also ask for an effort in
// their own words, such as "extra-high", and it is kept as what they asked
// for. Neither a suggestion nor a word of the person's own is a claim that a
// provider takes it. describeAssignment() below decides that, for both alike,
// from the connected model's own catalog.
export const EFFORT_PREFERENCES = ["low", "medium", "high"];

const STEPS = [
  ["discovered_at", "discovered", "Found"],
  ["authenticated_at", "authenticated", "Signed in"],
  ["reachable_at", "reachable", "Reachable"],
  ["verified_at", "verified", "Verified"],
];

// Where a connection stands.
//
//   live    true only for a connection whose adapter exists in this build
//           and has finished a real request. A simulated adapter is never
//           live: it reaches nothing, however many requests it has answered.
//   ready   a request can be handed to it: its adapter reached it, or has
//           finished a request on it before, and its last check did not fail.
//           The first request is what makes a connection verified, so ready
//           cannot wait for verified.
//
// `simulatedAdapters` names the adapters of this build that make their
// answers up. Whether an adapter is one of them is said by the build, never
// by a record: a connection row cannot make a simulated adapter look real,
// and cannot make a real one look simulated.
//
// `authOf` says where the sign-in of a connection stands at this moment, for
// a connection whose adapter signs in, and null for any other (auth/manager.mjs,
// stateFor). For such a connection the record alone is never enough: it is
// ready only while it is signed in, allowed to use, and in date or renewable.
// Signed in, allowed to use and verified are three steps, and each is named.
export function connectionStatus(connection, knownAdapters = adapterIds(), simulatedAdapters = [], authOf = null) {
  const auth = typeof authOf === "function" ? authOf(connection) : null;
  if (auth?.required) {
    const held = signInStatus(auth);
    if (held) return held;
  }
  const hasAdapter = Boolean(connection.adapter) && knownAdapters.includes(connection.adapter);
  if (!hasAdapter) {
    return {
      level: "configured",
      live: false,
      ready: false,
      simulated: false,
      label: "Not connected",
      reason: "This version of the app has no adapter that can reach it. Nothing is sent and nothing is signed in.",
    };
  }
  const simulated = simulatedAdapters.includes(connection.adapter);
  let level = "configured";
  let label = "Not connected";
  for (const [column, name, text] of STEPS) {
    if (!connection[column]) break;
    level = name;
    label = text;
  }
  if (connection.last_error) {
    return { level, live: false, ready: false, simulated, label: "Error", reason: String(connection.last_error) };
  }
  if (simulated) {
    // Nothing is signed in to, so that step is not one of its steps: it is
    // found, and it is ready, and it is never verified.
    const reached = Boolean(connection.discovered_at) && Boolean(connection.reachable_at);
    return {
      level: reached ? "reachable" : connection.discovered_at ? "discovered" : "configured",
      live: false,
      ready: reached,
      simulated: true,
      label: reached ? "Simulated" : auth?.required ? "Simulated \u{b7} sign-in simulated \u{b7} not checked" : "Simulated \u{b7} not checked",
      reason: "A simulated adapter, for demonstration. It is a program on this computer that makes its answers up. It is not an AI, it reaches no provider, and nothing is signed in.",
    };
  }
  const live = level === "verified";
  const reached = level === "reachable" || live;
  // Signed in and allowed to use, and not yet checked: said as what it is.
  const signedInOnly = auth?.required === true && level === "authenticated";
  return {
    level,
    live,
    ready: reached,
    simulated: false,
    label: signedInOnly ? "Signed in \u{b7} use allowed \u{b7} not checked" : label,
    reason: live
      ? "A complete request finished on this connection."
      : signedInOnly
        ? "The account is signed in and use of its plan from this app is allowed. No request has been made: check the connection to see what it reaches."
        : "The adapter has not yet finished a complete request on this connection.",
  };
}

// Where a connection that must be signed in stands, while that is what
// decides it. Null once it is signed in and allowed to use: from there on
// the record says how far its adapter took it.
function signInStatus(auth) {
  const made = auth.simulated ? "Simulated \u{b7} " : "";
  const unreal = auth.simulated ? " This sign-in is simulated: no account and no provider are involved." : "";
  const said = auth.outcome?.message ? ` ${auth.outcome.message}` : "";
  const not = (level, label, reason) => ({ level, live: false, ready: false, simulated: auth.simulated === true, label: `${made}${label}`, reason: `${reason}${unreal}` });
  if (auth.state === "waiting") {
    return not("configured", auth.checking ? "Checking the sign-in" : "Waiting for sign-in", auth.checking ? "The provider\u{2019}s answer has arrived and is being checked." : "Waiting for the sign-in to be finished in your browser. Nothing is signed in yet.");
  }
  if (auth.state === "signed_out") return not("configured", "Not signed in", `Nothing is signed in, and nothing is sent.${said}`);
  if (auth.planUsage !== "authorized") {
    return not("authenticated", "Signed in \u{b7} use not allowed", "The account is signed in, and use of its plan from this app was not allowed. Nothing can be sent on this connection.");
  }
  if (auth.state === "expired" && !auth.renewable) return not("configured", "Sign-in ran out", "The sign-in has run out and cannot be renewed. Sign in again.");
  return null;
}

const parseList = (json) => {
  try {
    const value = JSON.parse(json ?? "null");
    return Array.isArray(value) ? value.map(String) : null;
  } catch {
    return null;
  }
};

// The models that can be offered for a connection: what its adapter listed,
// which is checked, and what somebody typed, which is not.
// What a listed name stands for, as its own program said ("Opus 5.6" for "opus").
function spokenName(json) {
  try {
    const name = JSON.parse(json ?? "null")?.name;
    return typeof name === "string" && name !== "" ? name : null;
  } catch {
    return null;
  }
}
export function modelChoices(connection, models, knownAdapters = adapterIds(), simulatedAdapters = [], authOf = null) {
  const status = connectionStatus(connection, knownAdapters, simulatedAdapters, authOf);
  return models
    .filter((model) => model.connection_id === connection.id && !model.removed_at)
    .map((model) => {
      const fromCatalog = model.source === "adapter_catalog" && Boolean(model.verified_at) && status.level !== "configured";
      const name = fromCatalog ? spokenName(model.capabilities_json) : null;
      return { model: model.model, verified: fromCatalog, efforts: fromCatalog ? parseList(model.efforts_json) : null, ...(name ? { name } : {}) };
    });
}

// What can be said about one participant's seat: which connection, whether
// the model is known to exist there, and whether the effort asked for is one
// the model takes.
export function describeAssignment(participant, connections, models, knownAdapters = adapterIds(), simulatedAdapters = [], authOf = null) {
  const connection = connections.find((candidate) => candidate.id === participant.connection_id && !candidate.removed_at) ?? null;
  const status = connection ? connectionStatus(connection, knownAdapters, simulatedAdapters, authOf) : null;
  const choice = connection ? (modelChoices(connection, models, knownAdapters, simulatedAdapters, authOf).find((entry) => entry.model === participant.model) ?? null) : null;

  const model = {
    label: choice?.name ?? (participant.model || ""),
    verified: Boolean(choice?.verified),
    note: !participant.model
      ? "No model chosen."
      : choice?.verified
        ? status.simulated
          ? "Listed by the simulated adapter. It is a name for a made-up answer, not a model of any provider."
          : "Listed by the connection's own account."
        : participant.model_source === "preset"
          ? "A name from a preset. Not checked against any account."
          : "A name somebody typed. Not checked against any account.",
  };

  let effort;
  if (!participant.effort) {
    effort = { requested: null, state: "not_set", applied: null, note: "No effort asked for." };
  } else if (!choice?.verified || choice.efforts === null) {
    effort = { requested: participant.effort, state: "unverified", applied: null, note: "Asked for. Whether the model takes an effort setting is not known." };
  } else if (choice.efforts.includes(participant.effort)) {
    effort = { requested: participant.effort, state: "supported", applied: participant.effort, note: "The model's own catalog lists this effort." };
  } else {
    effort = { requested: participant.effort, state: "unsupported", applied: null, note: "The model's own catalog does not list this effort. It will not be applied." };
  }

  // A request can be handed over once the adapter has reached the connection
  // and the model is one its own catalog lists. It need not have finished a
  // request before: the first one is what makes the connection verified.
  const canRun = Boolean(status?.ready) && model.verified;
  const why = canRun
    ? "Ready."
    : !connection
      ? "No connection chosen."
      : !status.ready
        ? connection.last_error || !knownAdapters.includes(connection.adapter) || (typeof authOf === "function" && authOf(connection)?.required)
          ? status.reason
          : "The adapter has not reached this connection. Check the connection first."
        : "The model is not in the connection's own catalog. Choose another model for it.";
  return { connection: connection ? { id: connection.id, label: connection.label, status } : null, model, effort, canRun, why };
}
