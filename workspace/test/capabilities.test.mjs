// What the app may say about a connection, a model and an effort setting.
//
// This build has no adapter, so in the app itself every answer is "not
// connected" and "not checked". To show that the rules behind those answers
// are the right ones, these tests hand the same functions made-up adapter
// reports. None of it reaches a provider.

import assert from "node:assert/strict";
import test from "node:test";
import { ADAPTERS, EFFORT_PREFERENCES, adapterIds, connectionStatus, describeAssignment, modelChoices } from "../src/domain/capabilities.mjs";
import { MODES, SEATS, checkRoster, composerTarget } from "../src/domain/modes.mjs";
import { SEED_PRESETS } from "../src/domain/presets.mjs";

const at = "2026-11-13T10:00:00.000Z";
const connection = (fields = {}) => ({ id: "con_1", label: "An account", provider: "A provider", adapter: null, discovered_at: null, authenticated_at: null, reachable_at: null, verified_at: null, last_error: null, removed_at: null, ...fields });
const KNOWN = ["made-up"];

test("this build contains no adapter", () => {
  assert.deepEqual([...ADAPTERS], []);
  assert.deepEqual(adapterIds(), []);
  assert.equal(Object.isFrozen(ADAPTERS), true);
});

test("a connection is live only when an adapter of this build has finished a real request on it", () => {
  // Described and nothing more.
  assert.deepEqual(pick(connectionStatus(connection())), ["configured", false, "Not connected"]);
  // Every field filled in, and no adapter in the build that could have filled them.
  const claimed = connection({ adapter: "made-up", discovered_at: at, authenticated_at: at, reachable_at: at, verified_at: at });
  assert.deepEqual(pick(connectionStatus(claimed)), ["configured", false, "Not connected"], "in this build");
  assert.deepEqual(pick(connectionStatus(claimed, ["another"])), ["configured", false, "Not connected"], "an adapter the build does not have");

  // With the adapter present, each step counts only on top of the one before.
  assert.deepEqual(pick(connectionStatus(connection({ adapter: "made-up" }), KNOWN)), ["configured", false, "Not connected"]);
  assert.deepEqual(pick(connectionStatus(connection({ adapter: "made-up", discovered_at: at }), KNOWN)), ["discovered", false, "Found"]);
  assert.deepEqual(pick(connectionStatus(connection({ adapter: "made-up", discovered_at: at, authenticated_at: at }), KNOWN)), ["authenticated", false, "Signed in"]);
  assert.deepEqual(pick(connectionStatus(connection({ adapter: "made-up", discovered_at: at, authenticated_at: at, reachable_at: at }), KNOWN)), ["reachable", false, "Reachable"]);
  assert.deepEqual(pick(connectionStatus(claimed, KNOWN)), ["verified", true, "Verified"]);
  // A later step without the earlier ones proves nothing.
  assert.deepEqual(pick(connectionStatus(connection({ adapter: "made-up", verified_at: at }), KNOWN)), ["configured", false, "Not connected"]);
  // An error ends it, whatever was reached before.
  const failed = connectionStatus({ ...claimed, last_error: "The sign-in has expired." }, KNOWN);
  assert.deepEqual([failed.live, failed.label, failed.reason], [false, "Error", "The sign-in has expired."]);
});
const pick = (status) => [status.level, status.live, status.label];

const models = [
  { id: "mdl_1", connection_id: "con_1", model: "listed-model", source: "adapter_catalog", efforts_json: '["low","medium"]', verified_at: at, removed_at: null },
  { id: "mdl_2", connection_id: "con_1", model: "listed-no-effort", source: "adapter_catalog", efforts_json: null, verified_at: at, removed_at: null },
  { id: "mdl_3", connection_id: "con_1", model: "typed-model", source: "person_entered", efforts_json: '["max"]', verified_at: null, removed_at: null },
  { id: "mdl_4", connection_id: "con_1", model: "gone-model", source: "adapter_catalog", efforts_json: null, verified_at: at, removed_at: at },
  { id: "mdl_5", connection_id: "con_2", model: "someone-elses", source: "adapter_catalog", efforts_json: null, verified_at: at, removed_at: null },
];
const reached = connection({ adapter: "made-up", discovered_at: at, authenticated_at: at, reachable_at: at, verified_at: at });

test("a model is verified only when the connection's own catalog lists it", () => {
  assert.deepEqual(modelChoices(reached, models, KNOWN), [
    { model: "listed-model", verified: true, efforts: ["low", "medium"] },
    { model: "listed-no-effort", verified: true, efforts: null },
    { model: "typed-model", verified: false, efforts: null },
  ]);
  // The same rows with no adapter in the build: nothing is verified, and a
  // typed row's efforts are never believed.
  assert.deepEqual(modelChoices(reached, models).map((choice) => [choice.verified, choice.efforts]), [[false, null], [false, null], [false, null]]);
});

const seat = (fields = {}) => ({ id: "par_1", connection_id: "con_1", model: "listed-model", model_source: "adapter_catalog", effort: null, ...fields });

test("an effort is applied only where the model's own catalog lists it", () => {
  const describe = (fields, known = KNOWN) => describeAssignment(seat(fields), [reached], models, known);

  assert.deepEqual(effort(describe({ effort: null })), ["not_set", null]);
  assert.deepEqual(effort(describe({ effort: "medium" })), ["supported", "medium"]);
  assert.deepEqual(effort(describe({ effort: "high" })), ["unsupported", null], "asked for, not offered by this model, so not applied");
  assert.deepEqual(effort(describe({ model: "listed-no-effort", effort: "medium" })), ["unverified", null], "the catalog says nothing about effort for this model");
  assert.deepEqual(effort(describe({ model: "typed-model", model_source: "person_entered", effort: "max" })), ["unverified", null], "a typed row's claim is not believed");
  assert.deepEqual(effort(describe({ effort: "medium" }, [])), ["unverified", null], "in this build, with no adapter");

  assert.equal(describe({}).canRun, true);
  assert.equal(describe({}, []).canRun, false);
  assert.match(describe({}, []).why, /no adapter/);
  assert.equal(describe({ model: "typed-model", model_source: "person_entered" }).canRun, false);
  assert.match(describe({ model: "typed-model", model_source: "person_entered" }).why, /not in the connection's own catalog/);
  assert.match(describe({ model: "typed-model", model_source: "person_entered" }).model.note, /somebody typed/);
  assert.match(describe({ model: "x", model_source: "preset" }).model.note, /from a preset\. Not checked/);
  assert.equal(describe({ connection_id: null }).why, "No connection chosen.");
  assert.equal(describe({ connection_id: null }).connection, null);
  assert.equal(describeAssignment(seat(), [{ ...reached, removed_at: at }], models, KNOWN).connection, null, "a removed connection is no connection");
});
const effort = (described) => [described.effort.state, described.effort.applied];

// From the independent review of 1b1da72: a person may ask for an effort in
// their own words. It is held to the same rule as a suggested one.
test("an effort in the person's own words, such as extra-high, is applied only where the model's own catalog lists it", () => {
  const catalog = [...models, { id: "mdl_6", connection_id: "con_1", model: "lists-extra-high", source: "adapter_catalog", efforts_json: '["low","extra-high"]', verified_at: at, removed_at: null }];
  const describe = (fields, known = KNOWN) => describeAssignment(seat(fields), [reached], catalog, known);

  // In this build there is no adapter: it is what was asked for, and no more.
  assert.deepEqual(effort(describe({ model: "lists-extra-high", effort: "extra-high" }, [])), ["unverified", null]);
  assert.match(describe({ model: "lists-extra-high", effort: "extra-high" }, []).effort.note, /Asked for\. Whether the model takes an effort setting is not known\./);
  assert.equal(describe({ model: "lists-extra-high", effort: "extra-high" }, []).canRun, false);

  // With a made-up adapter and catalog, the account's own list decides.
  assert.deepEqual(effort(describe({ model: "lists-extra-high", effort: "extra-high" })), ["supported", "extra-high"]);
  assert.deepEqual(effort(describe({ model: "listed-model", effort: "extra-high" })), ["unsupported", null], "this model's catalog lists low and medium only");
  assert.match(describe({ model: "listed-model", effort: "extra-high" }).effort.note, /does not list this effort\. It will not be applied\./);
  assert.deepEqual(effort(describe({ model: "lists-extra-high", effort: "xhigh" })), ["unsupported", null], "another word for it is another word: nothing is guessed");
  assert.deepEqual(effort(describe({ model: "listed-no-effort", effort: "extra-high" })), ["unverified", null], "a catalog that says nothing about effort proves nothing");
  assert.deepEqual(effort(describe({ model: "typed-model", model_source: "person_entered", effort: "extra-high" })), ["unverified", null]);

  // The suggestions stay three, and are not a list of what any provider takes.
  assert.deepEqual(EFFORT_PREFERENCES, ["low", "medium", "high"]);
});

test("the modes say which seats exist, and name no model", () => {
  assert.deepEqual(MODES, ["direct", "group", "orchestra"]);
  assert.deepEqual(Object.keys(SEATS.direct), ["assistant"]);
  assert.equal(SEATS.orchestra.orchestrator.min, 0, "an orchestra does not need an orchestrator");
  assert.equal(JSON.stringify(SEATS).match(/gpt|opus|fable|sonnet|claude|gemini/i), null);

  assert.equal(checkRoster("direct", [{ role: "assistant" }]).ok, true);
  assert.equal(checkRoster("direct", [{ role: "lead" }]).ok, false);
  assert.equal(checkRoster("group", []).ok, false);
  assert.equal(checkRoster("orchestra", [{ role: "lead" }]).ok, true);
  assert.equal(checkRoster("orchestra", [{ role: "lead" }, { role: "lead" }]).ok, false);
  assert.equal(checkRoster("orchestra", [{ role: "orchestrator" }, { role: "worker" }]).ok, false, "work needs somebody to bring it back to the person");
  assert.equal(checkRoster("swarm", []).ok, false);

  assert.deepEqual(composerTarget("direct", [{ role: "assistant", model: "Any model" }]), { pill: "Any model \u{b7} Direct", placeholder: "Message Any model\u{2026}" });
  assert.deepEqual(composerTarget("direct", [{ role: "assistant", model: "opus", aiName: "Claude" }]).placeholder, "Message Claude\u{2026}");
  assert.deepEqual(composerTarget("direct", [{ role: "assistant", model: "" }]), { pill: "No model chosen \u{b7} Direct", placeholder: "Write a message\u{2026}" });
  assert.deepEqual(composerTarget("group", []), { pill: "Group chat \u{b7} asked at the same time", placeholder: "Message the group\u{2026}" });
  assert.deepEqual(composerTarget("orchestra", [{ role: "lead", roleLabel: "Coordinator", model: "Any model" }]), { pill: "Any model \u{b7} Coordinator", placeholder: "Message your Coordinator\u{2026}" });
});

test("the presets that come with the app are rosters their modes can hold, one for each mode", () => {
  assert.deepEqual(SEED_PRESETS.map((preset) => preset.mode).sort(), ["direct", "group", "orchestra"]);
  for (const preset of SEED_PRESETS) assert.equal(checkRoster(preset.mode, preset.participants).ok, true, preset.name);
  const orchestra = SEED_PRESETS.find((preset) => preset.mode === "orchestra").participants;
  assert.deepEqual(orchestra.map((entry) => [entry.role, entry.model, entry.effort]), [
    ["lead", "GPT", null],
    ["orchestrator", "Opus 5.5", "medium"],
    ["worker", "Fable 5.2", null],
    ["worker", "Sonnet", null],
    ["specialist", "Local runtime", null],
  ]);
});
