// Pictures of the drawn screens, and what does not fit in them. From workspace/:
//   npx electron ../design/h8-screens/shots.mjs <folder> <dark|light|both> [id,id,…]
import { app, BrowserWindow } from "electron";
import { mkdirSync, writeFileSync } from "node:fs";
import { resolve, join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
const args = process.argv.slice(process.argv.findIndex((a) => a.endsWith("shots.mjs")) + 1);
const [folder, looks, only = ""] = args;
const out = resolve(folder);
app.disableHardwareAcceleration();
app.whenReady().then(async () => {
  mkdirSync(out, { recursive: true });
  const win = new BrowserWindow({ show: false, width: 1520, height: 1900, enableLargerThanScreen: true, webPreferences: { offscreen: true } });
  await win.loadFile(join(dirname(fileURLToPath(import.meta.url)), "screens.html"));
  const js = (code) => win.webContents.executeJavaScript(code);
  await js(`document.querySelector(".jump").style.position = "static"; 1`);
  const want = only.split(",").filter(Boolean);
  const ids = (await js(`[...document.querySelectorAll(".shot-one")].map((e) => e.id)`)).filter((id) => !want.length || want.includes(id));
  for (const look of looks === "both" ? ["dark", "light"] : [looks]) {
    await js(`document.querySelector('.look [data-to="${look}"]').click(); document.fonts.ready.then(() => 1)`);
    for (const id of ids) {
      const r = await js(`(() => { const e = document.getElementById(${JSON.stringify(id)}).querySelector(".app"); e.scrollIntoView({ block: "start" }); const b = e.getBoundingClientRect(); return { x: Math.round(b.x), y: Math.round(b.y), width: Math.round(b.width), height: Math.round(b.height) }; })()`);
      await new Promise((done) => setTimeout(done, 170));
      writeFileSync(join(out, `${look}-${id}.png`), (await win.webContents.capturePage(r)).toPNG());
    }
  }
  // Cut off below or beside: anything whose own box ends outside the frame or
  // outside the part of the screen that hides what is too much.
  const bad = await js(`[...document.querySelectorAll(".shot-one")].flatMap((s) => { const a = s.querySelector(".app"); const found = []; for (const e of a.querySelectorAll("*")) { if (e.closest("svg") && e.tagName !== "svg") continue; const st = getComputedStyle(e); const clip = st.overflowY === "hidden" || st.overflowX === "hidden"; if (clip && st.textOverflow !== "ellipsis" && (e.scrollHeight > e.clientHeight + 1 || e.scrollWidth > e.clientWidth + 1)) found.push(s.id + ": ." + e.className + " " + e.scrollWidth + "x" + e.scrollHeight + " in " + e.clientWidth + "x" + e.clientHeight); if (st.textOverflow === "ellipsis" && e.scrollWidth > e.clientWidth + 1) found.push(s.id + ": cut words: " + e.textContent.slice(0, 50)); } const f = a.getBoundingClientRect(); const over = [...a.querySelectorAll("*")].filter((e) => !e.closest("svg") || e.tagName === "svg").filter((e) => { const b = e.getBoundingClientRect(); return b.width && (b.bottom > f.bottom + 1 || b.right > f.right + 1); }); if (over.length) found.push(s.id + ": past the frame: " + over.length + ", lowest " + Math.round(Math.max(...over.map((e) => e.getBoundingClientRect().bottom)) - f.bottom) + ", widest " + Math.round(Math.max(...over.map((e) => e.getBoundingClientRect().right)) - f.right) + " ." + over[0].className); return found; })`);
  console.log(bad.join("\n") || "everything fits");
  app.exit(0);
}).catch((error) => { console.error(error); app.exit(1); });
