// The verdict of the visual check (test/smoke/visual-verdict.mjs), run here
// with made-up measurements and no window.
//
// On 14 November 2026 the visual check printed "DIFFERS" and ended with exit
// code 0. These tests are the plain-Node half of making sure it cannot again:
// a measurement that is not as expected is a failure, and a failure is never
// exit code 0. The other half is npm run visual:selfcheck, which puts real
// faults into the real page.

import assert from "node:assert/strict";
import test from "node:test";
import { DELIBERATE, FULL_SIZE, LAYOUTS, exitCodeFor, judge } from "./smoke/visual-verdict.mjs";

const size = (width, height) => ({ width, height });
const taken = (window, asked, step) => ({ window, step, asked, content: [asked.width, asked.height], inner: [asked.width, asked.height], waitedMs: 250, settled: true });
const theme = () => ({
  colours: { workspace: "#191c20 #131619", drawing: "#191c20 #131619" },
  parts: [{ name: "list", delta: { x: 0, y: 0, w: 0, h: 0 } }, { name: "title", delta: { x: 0, w: 0 } }, ...Object.entries(DELIBERATE).map(([name, delta]) => ({ name, delta: { ...delta } }))],
});
const words = (more = {}) => ({ words: "Saved here", at: "small", size: 13, contrast: 6.1, large: false, ...more });

// A report with nothing to find in it.
function good() {
  return {
    sizes: [taken("workspace", size(1440, 900), "full size"), taken("drawing", size(1440, 900), "full size"), taken("workspace", size(720, 600), "layout")],
    themes: { dark: theme(), light: theme() },
    texts: ["dark", "light"].map((look) => ({ theme: look, place: "Home", looked: 40, pressable: 12, covered: [], texts: [words(), words({ large: true, size: 24, contrast: 3.2 })] })),
    layouts: LAYOUTS.map((meant) => ({ size: size(meant.width, meant.height), page: meant.page, list: meant.list, beside: meant.beside, sideways: false, cut: [] })),
    controls: [{ size: size(720, 600), page: false, controls: [{ name: "Send", reachable: true, why: null }] }],
    complaints: [],
    errors: [],
  };
}

const kinds = (report) => judge(report).map((failure) => failure.kind);
// One kind of failure, at least once, and a nonzero exit code.
function fails(change, kind) {
  const report = good();
  change(report);
  const failures = judge(report);
  assert.ok(failures.some((failure) => failure.kind === kind), `expected a failure of the kind "${kind}", got ${JSON.stringify(failures)}`);
  assert.equal(exitCodeFor(failures), 1);
  return failures;
}

test("a report with nothing to find is exit code 0, and only that is", () => {
  assert.deepEqual(judge(good()), []);
  assert.equal(exitCodeFor(judge(good())), 0);
  assert.equal(exitCodeFor([{ kind: "anything", where: "anywhere", message: "at all" }]), 1);
  assert.deepEqual({ ...FULL_SIZE }, size(1440, 900));
});

test("a size that shows something else than is recorded for it is a failure: what once printed DIFFERS and passed", () => {
  const failures = fails((report) => (report.layouts[2].list = "whole"), "layout");
  assert.match(failures[0].where, /1200 x 800/);
  assert.match(failures[0].message, /the list is whole, and it should be folded/);
  fails((report) => (report.layouts[6].beside = true), "layout");
  fails((report) => (report.layouts[0].beside = true), "layout");
  fails((report) => (report.layouts[1].beside = null), "layout");
  fails((report) => (report.layouts[5].sideways = true), "sideways");
  fails((report) => delete report.layouts[5].sideways, "sideways");
  assert.match(fails((report) => report.layouts[3].cut.push("the message box"), "cut-off")[0].message, /the message box ends outside the window/);
  fails((report) => (report.layouts[0].size = size(999, 999)), "layout");
});

test("a page that has not taken the window's size is a failure, whatever was measured in it", () => {
  const stale = good();
  // The window's content has the new size; the page still believes the old one.
  stale.sizes[2] = { ...stale.sizes[2], inner: [1440, 900], settled: false, waitedMs: 10_120 };
  assert.match(judge(stale)[0].message, /1440 x 900/);
  // Everything measured in it is as expected, and it is still a failure.
  assert.deepEqual(kinds(stale), ["page-size"]);

  const refused = good();
  refused.sizes[0] = { ...refused.sizes[0], content: [1420, 861], inner: [1420, 861] };
  assert.deepEqual(kinds(refused), ["window-size", "page-size"]);

  const moving = good();
  moving.sizes[1] = { ...moving.sizes[1], settled: false };
  assert.deepEqual(kinds(moving), ["unsettled"]);
});

test("a part more than one pixel from where the drawing has it is a failure; one pixel is not", () => {
  const one = good();
  one.themes.dark.parts[0].delta = { x: 1, y: -1, w: 1, h: 0 };
  assert.deepEqual(judge(one), []);
  assert.match(fails((report) => (report.themes.light.parts[1].delta = { x: 0, w: 2 }), "part-moved")[0].where, /light: title/);
  fails((report) => (report.themes.dark.parts[0] = { name: "list", missing: "in the app" }), "part-missing");
  fails((report) => (report.themes.dark.parts = []), "not-measured");
});

test("a deliberate difference is held to its own figure: gone or changed, it is a failure", () => {
  const box = (report) => report.themes.dark.parts.find((part) => part.name === "message box");
  assert.match(fails((report) => (box(report).delta = { x: 0, w: 0 }), "part-moved")[0].message, /expected \{"x":-5,"w":0\}/);
  fails((report) => (box(report).delta = { x: -9, w: 0 }), "part-moved");
  // And it is not a licence for any other part to sit there.
  fails((report) => (report.themes.dark.parts[0].delta = { x: -5, y: 0, w: 0, h: 0 }), "part-moved");
});

test("letters that are too small, or too close to what is behind them, are failures", () => {
  assert.match(fails((report) => report.texts[0].texts.push(words({ size: 12 })), "small-text")[0].message, /\u{201c}Saved here\u{201d} \(small\) is 12 px/u);
  assert.match(fails((report) => report.texts[1].texts.push(words({ contrast: 4.4 })), "contrast")[0].where, /light: Home/);
  fails((report) => report.texts[1].texts.push(words({ contrast: 2.9, large: true, size: 24 })), "contrast");
  fails((report) => (report.texts[0].looked = 0), "not-measured");
  fails((report) => report.texts.pop(), "not-measured");
});

test("a control with something lying over it is a failure, at any place", () => {
  const failures = fails((report) => report.texts[1].covered.push({ name: "Files", under: "div.picker" }), "covered");
  assert.match(failures[0].message, /\u{201c}Files\u{201d} lies under div\.picker/u);
  fails((report) => (report.texts[0].pressable = 0), "not-measured");
});

test("a control that cannot be used is a failure", () => {
  const failures = fails((report) => (report.controls[0].controls[0] = { name: "Send", reachable: false, why: "something else lies over it" }), "control");
  assert.match(failures[0].message, /Send cannot be used: something else lies over it/);
  assert.match(failures[0].where, /720 x 600/);
  fails((report) => (report.controls[0].controls = []), "control");
});

test("a complaint from the page, and colours that are not the drawing's, are failures", () => {
  assert.match(fails((report) => report.complaints.push({ level: "error", message: "Refused to apply inline style" }), "page-error")[0].message, /Refused to apply inline style/);
  fails((report) => (report.themes.light.colours.workspace = "#ffffff #131619"), "colours");
  fails((report) => (report.themes.dark.colours = { workspace: "", drawing: "" }), "colours");
});

test("what was not measured is not a pass: an empty report, a missing theme or size, an error on the way", () => {
  assert.equal(exitCodeFor(judge({})), 1);
  assert.deepEqual([...new Set(kinds({}))], ["not-measured"]);
  fails((report) => delete report.themes.light, "not-measured");
  fails((report) => report.layouts.pop(), "not-measured");
  fails((report) => (report.controls = []), "not-measured");
  fails((report) => report.errors.push({ where: "the check", message: "gave up after 100 seconds" }), "error");
});
