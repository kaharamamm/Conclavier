// The pictures and the GIF of the public README: the real app in Electron, its
// window off the screens, the tests' scripted stand-ins as the AIs, sample
// projects and sample answers written here. Nothing reaches a provider, and
// nothing of a person's is in them. From workspace/, for every release whose
// screens changed:
//
//   npx electron ../tools/media/pictures.mjs --data=<new folder> --pictures=<folder>
//   python ../tools/media/media.py <this folder> <story.mjs folder> <version>
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { app } from "electron";

const W = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "workspace");
const load = (path) => import(pathToFileURL(join(W, path)).href);
const { giveUpAfter, sleep, throwawayData, until, showOffScreen } = await load("test/smoke/harness.mjs");
const { registerAppScheme } = await load("src/shell/lockdown.mjs");
const { startWorkspace } = await load("src/shell/window.mjs");
const { createCopies } = await load("src/projects/copies.mjs");
const { createGit } = await load("src/projects/git.mjs");
const { openDatabase } = await load("src/store/db.mjs");
const { createWorkspaceService } = await load("src/service.mjs");
const { scriptedAdapter, ticks } = await load("test/support/scripted-adapter.mjs");

const arg = (name) => process.argv.find((entry) => entry.startsWith(`--${name}=`))?.slice(name.length + 3) ?? null;
const DATA = arg("data");
const PICTURES = arg("pictures");
giveUpAfter(110);
app.commandLine.appendSwitch("disable-features", "CalculateNativeWinOcclusion");
app.commandLine.appendSwitch("force-device-scale-factor", "1.125");
registerAppScheme();
throwawayData("readme-pictures", DATA);
mkdirSync(join(PICTURES, "frames"), { recursive: true });

const EFF = ["low", "medium", "high"];
const AIS = [
  { id: "claude-code", label: "Claude", provider: "Anthropic", plan: "Claude Max", models: [{ model: "claude-opus-5-6", efforts: EFF }, { model: "claude-sonnet-5-6", efforts: EFF }] },
  { id: "codex-chat", label: "ChatGPT", provider: "OpenAI", plan: "ChatGPT Plus", models: [{ model: "gpt-6.3-astra", efforts: EFF }, { model: "gpt-6.1-terra", efforts: EFF }] },
  { id: "antigravity", label: "Gemini", provider: "Google", plan: "Google AI Pro", models: [{ model: "gemini-4-neon", efforts: EFF }] },
];
const LEFT = { Claude: [0.81, 0.64], ChatGPT: [0.72, 0.88], Gemini: [0.93, 0.7] };
const J = (value) => "```json\n" + JSON.stringify(value) + "\n```";

app.whenReady().then(main);
async function main() {
  // A project with a folder of its own, for the Team Lead.
  const folder = join(DATA, "projects", "trail-map");
  const put = (path, text) => (mkdirSync(join(folder, path, ".."), { recursive: true }), writeFileSync(join(folder, path), text));
  put("README.md", "# Trail map\n");
  put("src/tiles.js", "export const tileUrl = (z, x, y) => `https://tiles.example/${z}/${x}/${y}.png`;\n");
  const { git } = createGit();
  for (const args of [["init", "--quiet", "-b", "main"], ["config", "user.name", "Person"], ["config", "user.email", "person@example.invalid"], ["add", "."], ["commit", "--quiet", "-m", "Trail map"]]) {
    const done = await git(args, { cwd: folder });
    if (done.code !== 0) throw new Error(`git ${args[0]}: ${done.err}`);
  }
  mkdirSync(join(DATA, "workspace"), { recursive: true });
  const before = openDatabase({ file: join(DATA, "workspace", "workspace.db") });
  const first = createWorkspaceService({ db: before, fixturesDir: join(W, "fixtures"), appInfo: { version: "check" } });
  first.bootstrap();
  const map = first.createProject({ name: "Trail map" }).id;
  const copies = createCopies({ db: before, records: first.records, git, root: join(DATA, "workspace", "copies"), forbidden: [] });
  const linked = await copies.link({ projectId: map, path: folder });
  if (!linked.ok) throw new Error(linked.message);
  copies.setLines({ projectId: map, ready: "", check: "" });
  const game = first.createProject({ name: "Mirror puzzle game" }).id;
  first.createProject({ name: "Website redesign" });
  first.createProject({ name: "Reading notes" });
  before.close?.();

  const one = Object.fromEntries(AIS.map((ai) => [ai.label, scriptedAdapter({ id: ai.id, label: ai.label, providers: [ai.provider.toLowerCase()], routes: ["subscription"], models: ai.models, describes: { label: ai.label, provider: ai.provider, route: "subscription" }, check: { discovered: true, authenticated: true, reachable: true, plan: ai.plan } })]));
  const empty = join(DATA, "nothing");
  mkdirSync(empty, { recursive: true });
  const ws = await startWorkspace({ dataDir: DATA, show: false, size: { width: 1440, height: 892 }, adapters: Object.values(one).map((entry) => entry.adapter), requestLimits: { flushMs: 0, checkpointMs: 0 }, skillsHome: empty, accountsHome: empty, usualAccountDirs: [] });
  const { win, service, host } = ws;
  showOffScreen(win);
  const page = async (expression) => win.webContents.executeJavaScript(`(() => { try { return ${expression}; } catch (error) { return "ERR " + error.message; } })()`);
  const errors = [];
  win.webContents.on("console-message", (event) => {
    if (event.level === "error" || event.level === 3) errors.push(event.message);
  });
  await until(() => page("document.body.dataset.ready === 'true'"));
  // Nobody writes the notes here: only what this script answers is asked.
  service.memory.setCapture(false);
  const conn = {};
  for (const ai of AIS) {
    conn[ai.label] = service.connectionFor({ adapterId: ai.id }).id;
    await host.checkConnection({ id: conn[ai.label] });
    const now = Date.now();
    service.requests.recordLimits(conn[ai.label], one[ai.label].adapter, [
      { id: "five_hour", label: "5-hour limit", left: LEFT[ai.label][0], resetsAt: now + 2.4 * 3_600_000 },
      { id: "seven_day", label: "Weekly limit", left: LEFT[ai.label][1], resetsAt: now + 75 * 3_600_000 },
    ]);
  }

  const answered = {};
  const call = async (name) => {
    answered[name] = (answered[name] ?? 0) + 1;
    if (!(await until(() => one[name].calls.sent.length >= answered[name], 12_000))) throw new Error(`${name} was not asked a ${answered[name]}th time.`);
    return one[name].calls.sent[answered[name] - 1];
  };
  const answer = async (name, text, before = null) => {
    const given = await call(name);
    if (before) await before(given);
    one[name].acknowledge();
    one[name].content(text);
    one[name].complete();
    await ticks(30);
  };
  const shoot = async () => {
    win.webContents.invalidate();
    await sleep(60);
    const { w, h } = await page("({ w: innerWidth, h: Math.round(document.querySelector('.shell').getBoundingClientRect().height) })");
    return (await win.webContents.capturePage({ x: 0, y: 0, width: w, height: h })).toPNG();
  };
  const picture = async (name) => {
    await page("document.activeElement?.blur()");
    await sleep(600);
    writeFileSync(join(PICTURES, `${name}.png`), await shoot());
    console.log("picture", name);
  };
  const open = async (projectId, id) => {
    await page(`document.querySelector('[data-project="${projectId}"]')?.click()`);
    await sleep(500);
    await until(() => page(`!!document.querySelector('[data-conversation="${id}"]')`));
    await page(`document.querySelector('[data-conversation="${id}"]').click()`);
    await sleep(600);
  };

  // A direct chat, with an answer that has code in it.
  const direct = service.createConversation({ projectId: game, title: "Light beam reflection", mode: "direct" }).id;
  service.chatWith({ conversationId: direct, connectionId: conn.Claude });
  let sent = await host.submit({ conversationId: direct, body: "How do I reflect a light beam off a mirror tile in my grid? Keep it short." });
  if (!sent.ok) throw new Error(sent.message);
  await answer("Claude", ["Treat each mirror as a fixed turn. The beam moves one tile at a time with a direction `(dx, dy)`; when it enters a mirror tile, swap the direction:", "", "```js", "function reflect([dx, dy], mirror) {", "  return mirror === \"/\" ? [-dy, -dx] : [dy, dx];", "}", "```", "", "- Step the beam until it leaves the grid or hits a wall.", "- Remember each `(x, y, dx, dy)` it passed, so a beam caught in a loop stops.", "- A target is lit when the beam passes through its tile."].join("\n"));

  // The group chat, asked in front of the camera: the frames of the GIF.
  const group = service.createConversation({ projectId: game, title: "Name ideas", mode: "group" }).id;
  for (const ai of AIS) service.joinTeam({ conversationId: group, connectionId: conn[ai.label] });
  win.webContents.reload();
  await sleep(400);
  await until(() => page("document.body.dataset.ready === 'true'"), 20_000);
  await sleep(500);
  if (await page(`!!document.querySelector('dialog[open]')`)) await page(`[...document.querySelectorAll('dialog[open] button')].find((b) => /Not now/.test(b.textContent))?.click()`);
  await open(game, group);
  let n = 0;
  const frame = async (hold = 1) => {
    const png = await shoot();
    for (let i = 0; i < hold; i += 1) writeFileSync(join(PICTURES, "frames", `${String((n += 1)).padStart(3, "0")}.png`), png);
  };
  await frame(4);
  const ask = "Three name ideas for a small puzzle game about light and mirrors, one line each.";
  const box = `document.querySelector('.composer textarea, textarea')`;
  for (let at = 6; at < ask.length + 6; at += 6) {
    await page(`(() => { const b = ${box}; b.value = ${JSON.stringify(ask.slice(0, at))}; b.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
    await frame();
  }
  await frame(3);
  await page(`${box}.form ? ${box}.form.requestSubmit() : document.querySelector('.send, #send')?.click()`);
  const words = {
    Claude: "1. **Lumen Path**: short, and says what you do.\n2. **Glint**: one word, easy to remember.\n3. **Angle of Light**: calmer, fits a slow puzzle game.",
    ChatGPT: "1. **Refract**: simple and on theme.\n2. **Beamline**: sounds like a level select.\n3. **Mirrorlight**: friendly, good for a small game.",
    Gemini: "1. **Prism Steps**: hints at puzzles in stages.\n2. **Bright Turn**: the core move in two words.\n3. **Halo Grid**: a soft name for a tile puzzle.",
  };
  for (const ai of AIS) await call(ai.label);
  await frame(3);
  for (const ai of AIS) one[ai.label].acknowledge();
  // Each at a pace of its own, as they come in life.
  const pace = { Claude: 11, ChatGPT: 15, Gemini: 9 };
  const told = { Claude: 0, ChatGPT: 0, Gemini: 0 };
  while (AIS.some((ai) => told[ai.label] < words[ai.label].length)) {
    for (const { label } of AIS) {
      if (told[label] >= words[label].length) continue;
      one[label].content(words[label].slice(told[label], told[label] + pace[label]));
      told[label] += pace[label];
      if (told[label] >= words[label].length) one[label].complete();
    }
    await ticks(6);
    await sleep(60);
    await frame();
  }
  await sleep(500);
  await frame(16);
  console.log("frames", n);
  await picture("team-chat-dark");
  await page("document.getElementById('theme').click()");
  await picture("team-chat-light");
  await page("document.getElementById('theme').click()");
  await open(game, direct);
  await picture("chat-dark");

  // The Team Lead: the plan, a step at work, the judges.
  const run = service.createConversation({ projectId: map, title: "Works without internet", mode: "orchestra" }).id;
  await open(map, run);
  sent = await ws.runs.submit({ conversationId: run, body: "Make the trail map work offline: tiles from the cache, and nothing blank with no internet." });
  if (!sent.ok) throw new Error(sent.message);
  await answer("Claude", J({ goal: "The trail map works with no internet", done_when: "With the network off, every zoom shows tiles", steps: [
    { to: "Gemini", task: "Find every place that loads a tile, and what it shows when the load fails", tools: ["files"], after: [] },
    { to: "ChatGPT", task: "Serve tiles from the cache, and fall back to the nearest zoom level", tools: ["files"], after: [1] },
    { to: "Gemini", task: "Read the change against the goal: name anything still blank offline", tools: ["files"], after: [2] },
  ] }));
  await answer("Gemini", "Tiles load in one place, `src/tiles.js`. When a load fails, the map shows nothing.");
  const working = await call("ChatGPT");
  one.ChatGPT.acknowledge();
  for (const label of ["Read src/tiles.js", "Edited src/tiles.js +6 \u{2212}1"]) working.work.used({ kind: label.startsWith("Read") ? "read" : "edit", label });
  await sleep(1200);
  await page(`document.querySelector('.plan-card')?.scrollIntoView({ block: 'start' })`);
  await picture("team-lead-dark");

  console.log("page errors:", JSON.stringify(errors.slice(0, 10)));
  console.log("DONE");
  await ws.close?.();
  app.exit(0);
}
