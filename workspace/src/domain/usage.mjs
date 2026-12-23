// Usage: five different things that are never turned into one number.
//
//   tokens          what a request or a thread used
//   context         how full a model's context is
//   quota           a subscription's allowance and when it resets
//   credits         money or credits a provider billed
//   local_resource  what a local runtime cost this computer
//
// Every reading says who is speaking (origin), how sure they are (certainty),
// what it covers (scope), in which unit, and when it was measured. A reading
// nobody could supply is kept as "unavailable" with no value; it is never
// filled in.
//
// Who is speaking matters most. Only "provider_reported" is a provider's own
// account of itself. Sample data, a figure this app measured, and history
// brought in from elsewhere are each shown as what they are, and are never
// added to a provider's figures or to each other.

export const USAGE_KINDS = ["tokens", "context", "quota", "credits", "local_resource"];
export const USAGE_ORIGINS = ["provider_reported", "app_measured", "fixture", "import"];
export const USAGE_CERTAINTY = ["reported", "estimated", "unavailable"];
export const USAGE_SCOPES = ["request", "conversation", "run", "project", "connection"];

const UNITS = {
  tokens: (unit) => unit === "tokens",
  context: (unit) => unit === "percent" || unit === "tokens",
  quota: (unit) => unit === "percent" || unit === "requests" || unit === "messages",
  credits: (unit) => unit === "credits" || /^[A-Z]{3}$/.test(unit),
  local_resource: (unit) => ["cpu_ms", "gpu_ms", "ram_bytes", "energy_wh"].includes(unit),
};

export const ORIGIN_LABEL = {
  provider_reported: "Reported by the provider",
  app_measured: "Measured by this app",
  fixture: "Sample data",
  import: "From imported history",
};

export function checkObservation(observation) {
  const fail = (message) => ({ ok: false, message });
  if (!USAGE_KINDS.includes(observation.kind)) return fail("Unknown kind of usage.");
  if (!USAGE_ORIGINS.includes(observation.origin)) return fail("Unknown origin.");
  if (!USAGE_CERTAINTY.includes(observation.certainty)) return fail("Unknown certainty.");
  if (!USAGE_SCOPES.includes(observation.scope)) return fail("Unknown scope.");
  if (typeof observation.unit !== "string" || !UNITS[observation.kind](observation.unit)) return fail(`"${observation.unit}" is not a unit of ${observation.kind}.`);
  const hasValue = observation.value !== null && observation.value !== undefined;
  if (observation.certainty === "unavailable" && hasValue) return fail("A reading that is unavailable has no value.");
  if (observation.certainty !== "unavailable" && !(typeof observation.value === "number" && Number.isFinite(observation.value) && observation.value >= 0)) {
    return fail("A reading needs a number that is not negative.");
  }
  if (typeof observation.sourceLabel !== "string" || observation.sourceLabel.trim() === "") return fail("A reading names its source.");
  if (Number.isNaN(Date.parse(observation.observedAt))) return fail("A reading says when it was measured.");
  return { ok: true };
}

const trim = (number) => String(Number(number.toFixed(1)));

export function formatUsage(value, unit) {
  if (value === null || value === undefined) return "\u{2014}";
  if (unit === "percent") return `${trim(value)}%`;
  if (unit === "tokens" || unit === "requests" || unit === "messages" || unit === "credits") {
    const suffix = unit === "tokens" ? "" : ` ${unit}`;
    if (value >= 1_000_000) return `${trim(value / 1_000_000)}M${suffix}`;
    if (value >= 1_000) return `${trim(value / 1_000)}k${suffix}`;
    return `${trim(value)}${suffix}`;
  }
  if (unit === "cpu_ms" || unit === "gpu_ms") return value >= 1_000 ? `${trim(value / 1_000)} s` : `${trim(value)} ms`;
  if (unit === "ram_bytes") return value >= 1_073_741_824 ? `${trim(value / 1_073_741_824)} GB` : `${trim(value / 1_048_576)} MB`;
  if (unit === "energy_wh") return `${trim(value)} Wh`;
  return `${trim(value)} ${unit}`;
}

const newest = (rows) => rows.reduce((best, row) => (best === null || Date.parse(row.observed_at) > Date.parse(best.observed_at) ? row : best), null);

function reading(row) {
  return {
    kind: row.kind,
    origin: row.origin,
    originLabel: ORIGIN_LABEL[row.origin],
    certainty: row.certainty,
    scope: row.scope,
    unit: row.unit,
    value: row.value,
    display: formatUsage(row.value, row.unit),
    sourceLabel: row.source_label,
    observedAt: row.observed_at,
    sample: row.origin === "fixture",
    providerAccounting: row.origin === "provider_reported",
  };
}

// What to show for one conversation. For each kind there is one list per
// origin, newest reading first within what that origin said. Nothing is added
// across kinds or across origins. `providerAccounting` holds only what a
// provider itself reported.
export function summarizeUsage(rows) {
  const byKind = {};
  for (const kind of USAGE_KINDS) {
    const readings = [];
    for (const origin of USAGE_ORIGINS) {
      const said = rows.filter((row) => row.kind === kind && row.origin === origin);
      if (said.length === 0) continue;
      // What covers the widest ground wins; within it, the newest.
      const pick = newest(said.filter((row) => row.scope !== "request")) ?? newest(said);
      readings.push(reading(pick));
    }
    byKind[kind] = readings;
  }
  const providerAccounting = Object.values(byKind).flat().filter((entry) => entry.providerAccounting);
  return { byKind, providerAccounting, hasSample: rows.some((row) => row.origin === "fixture") };
}

// The one reading of a kind to put in the small overview, with the words that
// go beside it. A provider's report comes first; otherwise the sample, marked
// as one; otherwise "unavailable" and the reason.
export function overviewEntry(summary, kind, { connected = false } = {}) {
  const readings = summary.byKind[kind] ?? [];
  const pick = readings.find((entry) => entry.origin === "provider_reported") ?? readings.find((entry) => entry.origin === "app_measured") ?? readings.find((entry) => entry.origin === "fixture") ?? readings.find((entry) => entry.origin === "import") ?? null;
  if (pick && pick.certainty !== "unavailable") {
    return { ...pick, available: true, reason: null };
  }
  return {
    kind,
    available: false,
    sample: pick?.sample ?? false,
    display: "\u{2014}",
    origin: pick?.origin ?? null,
    originLabel: pick ? pick.originLabel : null,
    sourceLabel: pick?.sourceLabel ?? null,
    observedAt: pick?.observedAt ?? null,
    reason: connected ? "Not reported" : "Not connected",
  };
}
