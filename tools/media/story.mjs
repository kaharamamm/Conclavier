// The second set of pictures for the public README: one made-up game from an
// idea to a team at work, in the real app with stand-in AIs that answer from
// the script below. Off the screens; nothing reaches a provider. From workspace/:
//
//   npx electron ../tools/media/story.mjs --data=<new folder> --pictures=<folder>
//   python ../tools/media/media.py <pictures.mjs folder> <this folder> <version>
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { app } from "electron";

const W = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "workspace");
const load = (path) => import(pathToFileURL(join(W, path)).href);
const { giveUpAfter, showOffScreen, sleep, throwawayData, until } = await load("test/smoke/harness.mjs");
const { registerAppScheme } = await load("src/shell/lockdown.mjs");
const { startWorkspace } = await load("src/shell/window.mjs");

const arg = (name) => process.argv.find((entry) => entry.startsWith(`--${name}=`))?.slice(name.length + 3) ?? null;
const DATA = arg("data");
const PICTURES = arg("pictures");
giveUpAfter(200);
app.commandLine.appendSwitch("disable-features", "CalculateNativeWinOcclusion");
app.commandLine.appendSwitch("force-device-scale-factor", "1.25");
registerAppScheme();
throwawayData("readme-story", DATA);
mkdirSync(join(PICTURES, "frames"), { recursive: true });

const stand = { agree: ["No timer. The best number of moves is shown as a goal, never a limit.", "Mirrors alone will not carry 60 levels."], open: [{ about: "How big the first version is", sides: [{ name: "ChatGPT", holds: "30 levels with three kinds of piece. Fewer feels like a demo." }, { name: "Claude", holds: "20 levels, all made by hand. Add more once people have played." }] }], decide: [{ question: "The timer", options: [{ text: "Take it out", by: ["ChatGPT", "Claude"] }, { text: "Keep it", by: [] }] }, { question: "The first version", options: [{ text: "30 levels, three pieces", by: ["ChatGPT"] }, { text: "20 levels, made by hand", by: ["Claude"] }] }], size: { who: "team", lead: "Claude", why: "The levels, the code and the pictures can be made at the same time, and the levels need testing by an AI that did not make them.", parts: [{ name: "Claude", does: "leads, and does the board and the menu" }, { name: "ChatGPT", does: "the light, the pieces and the levels" }, { name: "Gemini", does: "the pictures and the sounds" }] } };
const BRIEF = "# Brief\n\n## Goal\n\nA mirror puzzle game for phones: 20 hand-made levels that feel clever, not rushed.\n\n## Decided\n\n- Phones first, played with one hand\n- The player never moves, only the light does\n- No timer. The best number of moves is shown as a goal, never a limit\n- 20 levels, made by hand\n- Three pieces: mirror, splitter, coloured door\n\n## Do not\n\n- No ads and no accounts in the first version\n\n## Open\n\n- The name\n\n## Done when\n\n- All 20 levels can be finished, and the tests pass";
const SCRIPT = {
  ChatGPT: [
    "**I would take the timer out.** The fun is looking at the board and seeing the path. A timer punishes looking, so people will guess instead of think.\n\nIf you want pressure, limit the moves. It is just as tense, and nobody has to rush.",
    "You are right about the levels, and I missed it. But the answer is new pieces, not only fewer levels: a splitter and a coloured door would carry 30.",
    "Nothing new.",
    BRIEF.replace('- Phones first, played with one hand\n', '- Phones first\n'),
    BRIEF,
    'The light, mirrors and splitters are written, with 31 tests.',
    "Level 1 has one mirror and one way through. Level 2 adds a second mirror that is only there to mislead. Level 3 is the first one where the light has to cross itself.\n\nEach level is played from start to finish by a test before I write the next one. Level 4 brings in the splitter, on a small board, so nobody has to learn two things at once.",
  ],
  Claude: [
    "**The timer is the smaller problem. 60 levels with only mirrors is the big one.** Mirrors are used up by about level 15; after that each level is the same idea on a bigger board.",
    "Splitters, yes. A move limit has the same fault as the timer: you see the answer, you are one move short, and you start again.",
    stand,
    '- "Played with one hand" is missing: the person decided it.',
    { goal: "The first version from the brief", done_when: "All 20 levels can be finished and the tests pass", steps: [{ to: "ChatGPT", task: "Light, mirrors and splitters, with tests", tools: ["files"] }, { to: "Gemini", task: "Pictures for the pieces", tools: ["files"] }] },
    { accept: [1, 2], add: [{ to: "ChatGPT", task: "Levels 1 to 10", tools: ["files"] }, { to: "Gemini", task: "The menu's pictures", tools: ["files"] }], here: { built: ["Light, mirrors and splitters, with 31 tests", "Pictures for two pieces"], differs: ["Boards are 7 tiles wide, not 8: eight did not fit a small phone in one hand"], left: ["Levels 1 to 20", "Menu, sound and saving"] }, done: false },
    "Done. No level had used the door yet, so nothing is lost.\n\nMaking and sharing levels could be the best part of the game, or half a year of work. Nothing in this version blocks it, so the team goes on as planned.\n\n```json\n" + JSON.stringify({ brief: [{ was: "- Three pieces: mirror, splitter, coloured door", now: "- Two pieces: mirror and splitter" }], brainstorm: "It changes the menu, saving and what the game is about, and there are several good ways to do it." }) + "\n```",
    "I would go one step smaller: a level turned into a short code people can paste to a friend. You get sharing without a server.",
  ],
  Gemini: ["Drew the mirror and the splitter.", "Drew the menu."],
};

const LEFT = { Claude: [0.81, 0.64], ChatGPT: [0.72, 0.88], Gemini: [0.93, 0.7] };
const AIS = [
  ["claude-code", "Claude", "Anthropic", "claude-opus-5-6"],
  ["codex-chat", "ChatGPT", "OpenAI", "gpt-6.3-astra"],
  ["antigravity", "Gemini", "Google", "gemini-4-neon"],
];
// How long each answer takes, in seconds. Gemini's second is still at work in the last picture.
const TAKES = 2.6;
const standIn = ([id, label, provider, model]) => {
  let n = 0;
  const ended = new Set();
  return {
    id, label, kind: "conversation", providers: [provider.toLowerCase()], routes: ["subscription"], describes: { label, provider, route: "subscription" },
    async check() { return { discovered: true, authenticated: true, reachable: true }; },
    async listModels() { return [{ model, efforts: ["low", "medium", "high"] }]; },
    async *send(request) {
      yield { type: "acknowledged", providerRef: "stand-in" };
      const next = SCRIPT[label][n] ?? "Nothing new.";
      n += 1;
      const text = typeof next === "string" ? next : "```json\n" + JSON.stringify(next) + "\n```";
      const words = text.match(/\S+\s*/g);
      const slow = (label === "Gemini" && n > 1) || (label === "ChatGPT" && n > 6);
      for (const word of words) {
        if (ended.has(request.requestId)) return;
        await sleep(((slow ? 60 : TAKES) * 1000) / words.length);
        yield { type: "content", text: word };
      }
      yield { type: "completed" };
    },
    async cancel(requestId) { ended.add(requestId); },
  };
};

app.whenReady().then(main).catch((error) => { console.error("FAILED", error); app.exit(1); });
async function main() {
  const empty = join(DATA, "nothing");
  const folder = join(DATA, "projects", "mirror-puzzle");
  for (const path of [empty, folder]) mkdirSync(path, { recursive: true });
  const git = (...args) => execFileSync("git", args, { cwd: folder, windowsHide: true });
  git("init", "-q", "-b", "main"); git("config", "user.name", "Person"); git("config", "user.email", "person@example.invalid");
  writeFileSync(join(folder, "README.md"), "# Mirror puzzle game\n"); git("add", "."); git("commit", "-q", "-m", "first");
  const ws = await startWorkspace({
    dataDir: DATA, show: false, size: { width: 1280, height: 800 }, adapters: AIS.map(standIn), skillsHome: empty, accountsHome: empty,
    async prepare(service, host) {
      for (const [adapterId, label] of AIS) {
        const { id } = service.connectionFor({ adapterId });
        await host.checkConnection({ id });
        const now = Date.now();
        service.requests.recordLimits(id, { id: adapterId }, [
          { id: "five_hour", label: "5-hour limit", left: LEFT[label][0], resetsAt: now + 2.4 * 3_600_000 },
          { id: "seven_day", label: "Weekly limit", left: LEFT[label][1], resetsAt: now + 75 * 3_600_000 },
        ]);
      }
      for (const name of ["Trail map", "Website redesign", "Reading notes"]) service.createProject({ name });
      const projectId = service.createProject({ name: "Mirror puzzle game" }).id;
      await service.copies().link({ projectId, path: folder });
      service.setSetting({ key: "memoryCapture", value: false });
      service.changeLeadPolicy({ change: { judges: { on: false } } });
      service.createConversation({ projectId });
    },
  });
  const { win } = ws;
  showOffScreen(win);
  const page = (expression) => win.webContents.executeJavaScript(`(() => { try { return ${expression}; } catch (error) { return "ERR " + error.message; } })()`);
  const errors = [];
  win.webContents.on("console-message", (event) => { if (event.level === "error" || event.level === 3) errors.push(event.message); });
  await until(() => page("document.body.dataset.ready === 'true'"), 20_000);
  await sleep(800);
  await page(`[...document.querySelectorAll('dialog[open] button')].find((b) => /Not now/.test(b.textContent))?.click()`);

  const press = async (find) => {
    await until(() => page(`!!(${find})`), 10_000);
    await page(`(${find}).scrollIntoView({ block: "center" })`);
    await sleep(1100); // a card that asks counts a second in sight
    const spot = await page(`(() => { const r = (${find}).getBoundingClientRect(); return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) }; })()`);
    if (typeof spot === "string") throw new Error(`${find}: ${spot}`);
    for (const type of ["mouseMove", "mouseDown", "mouseUp"]) {
      win.webContents.sendInputEvent({ type, ...spot, ...(type === "mouseMove" ? {} : { button: "left", clickCount: 1 }) });
      await sleep(60);
    }
    await sleep(400);
  };
  const button = (text) => `[...document.querySelectorAll('button')].filter((b) => b.getClientRects().length).find((b) => b.textContent.trim() === ${JSON.stringify(text)})`;
  const shoot = async () => (win.webContents.invalidate(), await sleep(40), (await win.webContents.capturePage()).toPNG());
  const picture = async (name, { theme = "dark", at = null } = {}) => {
    if (theme === "light") await page("document.getElementById('theme').click()");
    if (at) await page(`document.querySelector(${JSON.stringify(at)})?.scrollIntoView({ block: "end" })`);
    await page("document.activeElement?.blur()");
    win.webContents.sendInputEvent({ type: "mouseMove", x: 700, y: 60 });
    await sleep(700);
    writeFileSync(join(PICTURES, `${name}.png`), await shoot());
    if (theme === "light") await page("document.getElementById('theme').click()");
    console.log("picture", name);
  };
  let n = 0;
  const frame = async (hold = 1) => {
    const png = await shoot();
    for (let i = 0; i < hold; i += 1) writeFileSync(join(PICTURES, "frames", `${String((n += 1)).padStart(3, "0")}.png`), png);
  };
  const write = async (text, each = 0) => {
    for (let at = each || text.length; ; at += each) {
      await page(`(() => { const b = document.querySelector('#messageInput'); b.value = ${JSON.stringify(text)}.slice(0, ${at}); b.dispatchEvent(new Event("input", { bubbles: true })); return true; })()`);
      if (each) await frame();
      if (at >= text.length) return;
    }
  };

  // The idea, the answers, and the AIs answering each other: the frames of the GIF.
  await frame(4);
  await write("I want a timer on every level, so there is some pressure. 60 levels, all with mirrors. What do you think?", 14);
  await frame(3);
  await page("document.querySelector('#send').click()");
  const stand = "!!document.querySelector('.stand')";
  const began = Date.now();
  let mid = false;
  while (!(await page(stand))) {
    if (Date.now() - began > 60_000) throw new Error("Where they stand did not come.");
    await frame();
    await sleep(260);
    if (!mid && Date.now() - began > 7000) { mid = true; await picture("brainstorm-talk"); }
  }
  await sleep(500);
  await page("document.querySelector('.stand').scrollIntoView({ block: 'start' })");
  await sleep(300);
  await frame(9);
  await picture("decide");
  await page("document.querySelector('#homeNav').click()");
  await sleep(700);
  await picture("home", { theme: "light" });
  await page("[...document.querySelectorAll('[data-conversation]')].find((row) => row.textContent.includes('Brainstorm')).click()");
  await sleep(900);
  await press(button("Take it out"));
  await frame(4);
  await press(button("20 levels, made by hand"));
  await page("document.querySelector('.stand').scrollIntoView({ block: 'start' })");
  await sleep(300);
  await frame(12);
  console.log("frames", n);
  await picture("decided", { at: ".size-card" });
  await press(button("Write the brief"));
  await until(() => page("!!document.querySelector('#startTeam')"), 40_000);
  await picture("brief", { theme: "light" });
  await press("document.querySelector('#startTeam')");
  await until(() => page("(document.querySelector('.side-here')?.innerText ?? document.querySelector('#messages')?.innerText ?? '').includes('Levels 1 to 10')"), 40_000);
  await sleep(36_000); // until ChatGPT's step has something to read
  await picture("team-at-work");
  await press(button("Plan"));
  await picture("team-plan");
  console.log("page errors:", JSON.stringify(errors.slice(0, 10)));
  console.log("DONE");
  app.exit(0);
}
