// Shows that the visual check tells success from failure.
//
//     npm run visual:selfcheck
//
// It runs the real check once as it is, which must end with exit code 0, and
// then once for each controlled fault, which must end with exit code 1 and
// name the kind of fault that was put in. A fault is put into the real page,
// or into what the check is told of it (see FAULTS in visual.mjs): the same
// program, the same windows and the same verdict as npm run visual.
//
// This exists because the check once printed "DIFFERS" and ended with exit
// code 0 (D92). If any run here ends otherwise than it must, this ends with
// exit code 1.
//
// Each run writes into a folder of its own, under one folder for this
// self-check in runtime/o1/visual-runs/ (gitignored). Local evidence only.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { newRunFolder, runVisual } from "./visual-run.mjs";

// [the fault, the kind of failure the report must hold]
const FAULTS = [
  ["layout", "layout"],
  ["stale-size", "page-size"],
  ["moved-part", "part-moved"],
  ["cut-off", "cut-off"],
  ["hidden-control", "control"],
  ["small-text", "small-text"],
  ["contrast", "contrast"],
  ["covered", "covered"],
  ["page-error", "page-error"],
];

const root = newRunFolder("selfcheck");
const lines = [];
let wrong = 0;
const say = (ok, text) => {
  if (!ok) wrong += 1;
  const line = `  ${ok ? "PASS" : "FAIL"}  ${text}`;
  lines.push(line);
  console.log(line);
};
const reportOf = (out) => {
  try {
    return JSON.parse(readFileSync(join(out, "report.json"), "utf8"));
  } catch {
    return null;
  }
};

console.log(`The visual check, as it is and with each controlled fault. Folder: ${root}\n`);

// One run of the check, and what is to be said of it.
async function asItIs() {
  const out = join(root, "as-it-is");
  const code = await runVisual({ out, quiet: true });
  const report = reportOf(out);
  return () => {
    say(code === 0 && report?.passed === true && report.failures.length === 0, `as it is, the check passes: exit code ${code}, ${report ? `${report.failures.length} finding(s)` : "no report"}`);
    if (code !== 0) for (const failure of report?.failures ?? []) console.log(`        [${failure.kind}] ${failure.where}: ${failure.message}`);
  };
}

async function withFault(fault, kind) {
  const out = join(root, `fault-${fault}`);
  const code = await runVisual({ out, fault, quiet: true });
  const report = reportOf(out);
  return () => {
    const named = (report?.failures ?? []).filter((failure) => failure.kind === kind);
    const others = [...new Set((report?.failures ?? []).filter((failure) => failure.kind !== kind).map((failure) => failure.kind))];
    say(
      code === 1 && report?.passed === false && named.length > 0,
      `with the fault "${fault}", the check fails and says why: exit code ${code}, ${named.length} finding(s) of the kind "${kind}"${others.length > 0 ? `, and also: ${others.join(", ")}` : ""}${named[0] ? `  (${named[0].where}: ${named[0].message.slice(0, 140)})` : ""}`,
    );
    // A failed run keeps a picture of the moment: say whether it did.
    const pictures = (report?.evidence ?? []).flatMap((entry) => entry.pictures).filter((name) => name.endsWith(".png"));
    if (fault !== "page-error") say(pictures.length > 0, `and it kept a picture of what it found  (${pictures[0] ?? "none"})`);
  };
}

// Three at a time: each is a program of its own with a folder of its own.
const runs = [asItIs, ...FAULTS.map(([fault, kind]) => () => withFault(fault, kind))];
const told = new Array(runs.length);
let next = 0;
await Promise.all([0, 1, 2].map(async () => {
  for (let at = next++; at < runs.length; at = next++) told[at] = await runs[at]();
}));
for (const tell of told) tell();

console.log(`\n${wrong === 0 ? "VISUAL SELF-CHECK PASSED: the check ends with 0 only when nothing is found" : `VISUAL SELF-CHECK FAILED: ${wrong} of its own checks`}  local only`);
console.log(`Every run's output, report and pictures: ${root}`);
process.exit(wrong === 0 ? 0 : 1);
