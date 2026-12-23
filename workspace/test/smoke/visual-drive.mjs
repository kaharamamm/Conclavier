// Runs the visual check once, in a folder of its own.
//
//     npm run visual
//
// Ends with the check's own exit code: 0 only when nothing was found. What the
// run printed is kept beside its pictures and its report, in output.txt.

import { newRunFolder, runVisual } from "./visual-run.mjs";

// npm run visual -- --fault=<name> puts a controlled fault into the run (see FAULTS in visual.mjs).
const fault = process.argv.find((entry) => entry.startsWith("--fault="))?.slice("--fault=".length) ?? null;
const out = newRunFolder(fault ? `fault-${fault}` : "");
const code = await runVisual({ out, fault });
console.log(`\nexit code ${code}: ${code === 0 ? "nothing was found" : code === 1 ? "SOMETHING WAS FOUND, see above" : code === 2 ? "THE CHECK RAN OUT OF TIME" : "THE CHECK DID NOT RUN"}`);
process.exit(code);
