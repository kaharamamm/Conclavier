// Builds screens.html: every screen of the app in the look "A and D together"
// (D370, chosen D371), in the order a person meets them. One file that opens
// anywhere. Run: node design/h8-screens/build.mjs
import { readFileSync, writeFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { symbols } from "../h8-redesign/ad.mjs";
import { start, chats, brainstorm, team } from "./chats.mjs";
import { places, tools, settings, more, small } from "./pages.mjs";

const here = dirname(fileURLToPath(import.meta.url));
export const GROUPS = [
  ["start", "Opening the app", start], ["chats", "Chats", chats], ["brainstorm", "Brainstorm", brainstorm], ["team", "Team lead", team],
  ["places", "Projects, files, memory and activity", places], ["tools", "Skills, services and website tabs", tools],
  ["settings", "Settings", settings], ["more", "Setting up, notices and updates", more], ["small", "Small windows", small],
];
const css = ["../h8-redesign/redesign.css", "../h8-redesign/ad.css", "screens.css"].map((f) => readFileSync(join(here, f), "utf8")).join("\n");
const shot = ([id, name, note, html]) => `<div class="shot-one" id="${id}"><h3>${name}</h3>${note ? `<p>${note}</p>` : ""}${html}</div>`;
const count = GROUPS.reduce((n, [, , list]) => n + list.length, 0);
const ids = GROUPS.flatMap(([g, , list]) => [`g-${g}`, ...list.map(([id]) => id)]);
if (new Set(ids).size !== ids.length) throw new Error(`An id is used twice: ${ids.filter((x, k) => ids.indexOf(x) !== k)}`);
writeFileSync(join(here, "screens.html"), `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>Conclavier, every screen</title><style>${css}</style></head>
<body data-look="dark">${symbols}<div class="page"><header><div><h1>Conclavier, every screen</h1><p>${count} drawings of the new look, in the order you meet them. They are drawings, not the app: nothing here is built yet. Names, numbers and answers are made up.</p></div></header>
<nav class="jump">${GROUPS.map(([g, name]) => `<a href="#g-${g}">${name.split(",")[0]}</a>`).join("")}<div class="look" role="group" aria-label="Look of the screens"><button data-to="dark" aria-pressed="true">Dark</button><button data-to="light" aria-pressed="false">Light</button></div></nav>
<ul class="toc">${GROUPS.map(([g, name, list]) => `<li><b>${name}</b>${list.map(([id, words]) => `<a href="#${id}">${words}</a>`).join("")}</li>`).join("")}</ul>
${GROUPS.map(([g, name, list]) => `<section class="dir" id="g-${g}"><h2>${name}</h2>${list.map(shot).join("")}</section>`).join("")}</div>
<script>for (const b of document.querySelectorAll(".look button")) b.addEventListener("click", () => { document.body.dataset.look = b.dataset.to; for (const o of document.querySelectorAll(".look button")) o.setAttribute("aria-pressed", String(o === b)); });</script></body></html>
`);
console.log(`built ${count} screens`);
