// Usage: that the five kinds stay apart, that every reading says who is
// speaking, and that nothing kept on this computer can pass for a provider's
// own accounting.

import assert from "node:assert/strict";
import test from "node:test";
import { checkObservation, formatUsage, overviewEntry, summarizeUsage } from "../src/domain/usage.mjs";
import { withWorkspace } from "./support/helpers.mjs";

const at = "2026-11-13T10:00:00.000Z";
const reading = (fields) => ({ kind: "tokens", origin: "app_measured", certainty: "reported", scope: "conversation", unit: "tokens", value: 100, sourceLabel: "test", observedAt: at, ...fields });

test("a reading has a kind, a unit of that kind, a source, a time, and a value only when one is known", () => {
  assert.equal(checkObservation(reading({})).ok, true);
  assert.equal(checkObservation(reading({ kind: "context", unit: "percent", value: 18 })).ok, true);
  assert.equal(checkObservation(reading({ kind: "quota", unit: "percent", value: 40 })).ok, true);
  assert.equal(checkObservation(reading({ kind: "credits", unit: "USD", value: 1.25 })).ok, true);
  assert.equal(checkObservation(reading({ kind: "local_resource", unit: "gpu_ms", value: 5_000 })).ok, true);
  assert.equal(checkObservation(reading({ certainty: "unavailable", value: null })).ok, true);

  // No unit crosses from one kind to another, and there is no kind for "everything".
  assert.match(checkObservation(reading({ kind: "quota", unit: "tokens" })).message, /"tokens" is not a unit of quota/);
  assert.match(checkObservation(reading({ kind: "tokens", unit: "USD" })).message, /not a unit of tokens/);
  assert.match(checkObservation(reading({ kind: "credits", unit: "tokens" })).message, /not a unit of credits/);
  assert.match(checkObservation(reading({ kind: "local_resource", unit: "percent" })).message, /not a unit of local_resource/);
  assert.equal(checkObservation(reading({ kind: "wallet" })).ok, false);
  assert.equal(checkObservation(reading({ kind: "remaining_tokens" })).ok, false);

  assert.match(checkObservation(reading({ certainty: "unavailable", value: 0 })).message, /unavailable has no value/);
  assert.equal(checkObservation(reading({ value: null })).ok, false);
  assert.equal(checkObservation(reading({ value: -1 })).ok, false);
  assert.equal(checkObservation(reading({ value: Number.NaN })).ok, false);
  assert.equal(checkObservation(reading({ sourceLabel: " " })).ok, false);
  assert.equal(checkObservation(reading({ observedAt: "some time ago" })).ok, false);
  assert.equal(checkObservation(reading({ origin: "guessed" })).ok, false);
});

test("figures are written in their own unit", () => {
  assert.equal(formatUsage(12_400, "tokens"), "12.4k");
  assert.equal(formatUsage(950, "tokens"), "950");
  assert.equal(formatUsage(2_500_000, "tokens"), "2.5M");
  assert.equal(formatUsage(18, "percent"), "18%");
  assert.equal(formatUsage(40, "requests"), "40 requests");
  assert.equal(formatUsage(1.5, "USD"), "1.5 USD");
  assert.equal(formatUsage(5_000, "gpu_ms"), "5 s");
  assert.equal(formatUsage(null, "tokens"), "\u{2014}");
});

const row = (fields) => ({ kind: "tokens", origin: "fixture", certainty: "reported", scope: "conversation", unit: "tokens", value: 0, source_label: "x", observed_at: at, ...fields });

test("readings from different speakers are listed apart and never added together", () => {
  const rows = [
    row({ origin: "fixture", value: 12_400, source_label: "Sample data" }),
    row({ origin: "import", value: 90_000, source_label: "An old export" }),
    row({ origin: "app_measured", value: 300, source_label: "This app" }),
    row({ origin: "provider_reported", scope: "request", value: 40, source_label: "A provider", observed_at: "2026-11-13T10:00:01.000Z" }),
    row({ origin: "provider_reported", scope: "request", value: 60, source_label: "A provider", observed_at: "2026-11-13T10:00:02.000Z" }),
    row({ kind: "context", unit: "percent", origin: "fixture", value: 18 }),
    row({ kind: "quota", unit: "percent", origin: "provider_reported", certainty: "unavailable", value: null }),
  ];
  const summary = summarizeUsage(rows);
  const tokens = summary.byKind.tokens;
  assert.deepEqual(tokens.map((entry) => [entry.origin, entry.value]), [["provider_reported", 60], ["app_measured", 300], ["fixture", 12_400], ["import", 90_000]]);
  const every = [12_400, 90_000, 300, 40, 60, 18];
  const sums = new Set();
  for (let mask = 3; mask < 1 << every.length; mask += 1) {
    if ((mask & (mask - 1)) === 0) continue;
    sums.add(every.reduce((total, value, index) => (mask & (1 << index) ? total + value : total), 0));
  }
  for (const entry of Object.values(summary.byKind).flat()) assert.equal(sums.has(entry.value), false, `${entry.value} is not a sum of readings`);

  // A provider's accounting is what a provider said, and only that.
  assert.deepEqual(summary.providerAccounting.map((entry) => [entry.kind, entry.origin, entry.certainty]), [["tokens", "provider_reported", "reported"], ["quota", "provider_reported", "unavailable"]]);
  assert.ok(summary.byKind.tokens.filter((entry) => entry.origin !== "provider_reported").every((entry) => entry.providerAccounting === false));
  assert.equal(summary.hasSample, true);
  assert.deepEqual(summary.byKind.credits, []);
  assert.deepEqual(summary.byKind.local_resource, []);

  // An unknown quota stays unknown; it is not worked out from tokens.
  const quota = overviewEntry(summary, "quota", { connected: true });
  assert.deepEqual([quota.available, quota.display, quota.reason], [false, "\u{2014}", "Not reported"]);
  assert.deepEqual([overviewEntry(summary, "credits").available, overviewEntry(summary, "credits").reason], [false, "Not connected"]);
});

test("in the overview a sample figure is called an example, and a missing one is called missing", () => {
  const sample = summarizeUsage([row({ value: 12_400 })]);
  const entry = overviewEntry(sample, "tokens");
  assert.deepEqual([entry.available, entry.sample, entry.display, entry.originLabel], [true, true, "12.4k", "Sample data"]);

  const none = overviewEntry(summarizeUsage([]), "tokens");
  assert.deepEqual([none.available, none.sample, none.display, none.reason], [false, false, "\u{2014}", "Not connected"]);

  // With a provider's report beside it, the provider's is the one shown.
  const both = summarizeUsage([row({ value: 12_400 }), row({ origin: "provider_reported", value: 77 })]);
  assert.deepEqual([overviewEntry(both, "tokens").value, overviewEntry(both, "tokens").sample], [77, false]);
});

test("nothing in this version can record a provider's usage", () =>
  withWorkspace("usage-guard", (workspace) => {
    const { service, db } = workspace.open();
    const conversationId = service.createConversation({ projectId: null }).id;
    const provider = reading({ origin: "provider_reported", conversationId, sourceLabel: "OpenAI" });
    assert.throws(() => service.recordUsage(provider), /Only a provider's adapter can report a provider's usage, and this version has none/);
    assert.throws(() => service.recordUsage(provider, { adapter: "openai" }), /this version has none/);
    assert.throws(() => service.recordUsage(reading({ origin: "fixture", conversationId })), /only with the sample workspace/);
    assert.throws(() => service.recordUsage(reading({ kind: "wallet", conversationId })), /Unknown kind/);
    assert.equal(db.get("SELECT count(*) AS n FROM usage_observations").n, 0);

    // The page has no action that writes usage at all.
    assert.equal(Object.keys(service).filter((name) => /usage/i.test(name)).join(), "recordUsage");

    // Something this app measured is kept, and shown as this app's.
    service.recordUsage(reading({ kind: "local_resource", unit: "cpu_ms", value: 1_500, conversationId, sourceLabel: "This app" }));
    const usage = service.view().current.usage;
    assert.deepEqual(usage.providerAccounting, []);
    assert.deepEqual(usage.lines.find((entry) => entry.label === "Local resources"), { label: "Local resources", value: "1.5 s" });
    assert.deepEqual([usage.tokens.available, usage.tokens.caption], [false, "Tokens used \u{b7} not connected"]);
    assert.deepEqual(usage.lines.slice(0, 3), [
      { label: "Provider quota", value: "Not connected" },
      { label: "Reset window", value: "Unavailable" },
      { label: "API billing", value: "Not enabled" },
    ]);
  }));

test("only an adapter that the build contains can speak for a provider", () =>
  withWorkspace("usage-adapter", (workspace) => {
    // A made-up adapter, to show the rule that O2's real ones will be held to.
    const { service } = workspace.open({ adapters: [{ id: "made-up-adapter" }] });
    const conversationId = service.createConversation({ projectId: null }).id;
    const provider = reading({ origin: "provider_reported", conversationId, value: 321, sourceLabel: "A made-up provider" });
    assert.throws(() => service.recordUsage(provider), /Only a provider's adapter/);
    assert.throws(() => service.recordUsage(provider, { adapter: "another-adapter" }), /Only a provider's adapter/);
    service.recordUsage(provider, { adapter: "made-up-adapter" });
    const usage = service.view().current.usage;
    assert.deepEqual(usage.providerAccounting.map((entry) => [entry.kind, entry.value, entry.sourceLabel]), [["tokens", 321, "A made-up provider"]]);
    assert.equal(usage.tokens.caption, "Tokens used \u{b7} reported by the provider");
  }));
