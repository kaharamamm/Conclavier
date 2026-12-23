// The app tools of a step (H7, seeing the running app, D285): what the AIs
// do with a run's running app, the line each leaves under the step, and the
// pictures they take, kept with the run's chat, never in the copy.
//
// The wording of the tools and of the sentence a step is told was approved
// by the owner on design/h7-see-app (section 4); changing it is his to say.

export const APP_TOOL_NAMES = Object.freeze(["app_start", "app_look", "app_read", "app_press", "app_type", "app_size", "app_go", "unity_play", "unity_console", "unity_tests", "app_stop"]);
// Which tools each kind of app has.
export const TOOLS_OF_KIND = Object.freeze({
  web: ["app_start", "app_look", "app_read", "app_press", "app_type", "app_size", "app_go", "app_stop"],
  electron: ["app_start", "app_look", "app_read", "app_press", "app_type", "app_size", "app_stop"],
  unity: ["app_start", "app_look", "app_press", "unity_play", "unity_console", "unity_tests", "app_stop"],
});
const OUT_TO_AI = 30_000;

const clip = (text, most = OUT_TO_AI) => {
  const all = String(text ?? "");
  return all.length > most ? `${all.slice(0, most)}\u{2026}` : all;
};

// `keepPicture({ conversationId, bytes, who, name, description })` keeps a
// picture with the chat and gives its asset id, or null.
// `where.askUnity({ editor })` asks the person once per run; resolves { allow, why }.
export function createAppTools({ runner, keepPicture = () => null, log = () => {} }) {
  const unityYes = new Map();
  const pictures = new Map();
  // Runs whose app the person stopped: the AI is told at its next use.
  const personStopped = new Set();

  function pictureOf(runId, conversationId, bytes, who, label) {
    const n = (pictures.get(runId) ?? 0) + 1;
    pictures.set(runId, n);
    let id = null;
    try {
      id = keepPicture({ conversationId, bytes, who, name: `app_${n}.png`, description: `${label}, taken by ${who} in a run.` });
    } catch (error) {
      log(`a picture of a run's app could not be kept: ${error?.message ?? error}`);
    }
    if (id) runner.setPicture(runId, { id, at: Date.now() });
    return id;
  }

  // One use of an app tool by a step's AI. `where` is the run and its step:
  // { runId, conversationId, folder, projectFolder, app: { kind, start, unityAsk, editor }, who, why, say }.
  async function use(tool, input, where) {
    const { runId, conversationId, folder, projectFolder, app, who, why = "", say = () => {}, askUnity = null } = where;
    const allowed = TOOLS_OF_KIND[app?.kind] ?? [];
    if (!allowed.includes(tool)) return { ok: false, text: "That tool is not offered for this project's app." };
    runner.using(runId, who, why);
    if (personStopped.delete(runId)) {
      const done = await use(tool, input, where);
      return { ...done, text: `The person stopped the app while you used it. ${done.text}` };
    }
    // Under the step: "app" lines and "shot" pictures (refusals as refusals);
    // in the App tab, each with its own kind.
    const line = (kind, label, extra = {}) => {
      say({ kind: kind === "picture" ? "shot" : kind === "refused" ? "refused" : "app", label, ...extra });
      runner.noteSteps(runId, kind, label);
    };
    try {
      if (tool === "app_start") {
        if (app.kind === "unity" && !runner.appOfRun(runId)) {
          if (app.unityAsk && unityYes.get(runId) !== true) {
            if (!askUnity) {
              line("refused", "Not opened: your Unity, while there was no way to ask you");
              return { ok: false, text: "Opening the game in the person's Unity needs their yes, and they could not be asked here. Say so in your answer." };
            }
            line("asked", "Wants to open this run\u{2019}s copy in your Unity \u{b7} asked you");
            const said = await askUnity({ editor: app.editor ?? null });
            if (!said.allow) {
              line("refused", `Not opened in your Unity. ${said.why ?? ""}`.trim());
              return { ok: false, text: `${said.why ?? "The person said no."} The game was not opened. Do not try another way around it; check the game with its tests in your commands where you can, and say what you could not see.` };
            }
            unityYes.set(runId, true);
          }
        }
        const started = await runner.start({ runId, conversationId, kind: app.kind, folder, start: app.start, projectFolder, who, why });
        if (!started.ok) {
          line("app", `Could not start the app: ${clip(started.message, 200)}`);
          return { ok: false, text: `The app did not start: ${started.message}${started.output ? `\nWhat it printed:\n${started.output}` : ""}` };
        }
        const a = started.app;
        if (started.already) return { ok: true, text: `The app is already running${a.kind === "web" ? ` at ${a.address}` : ""}.` };
        if (a.kind === "web") return { ok: true, text: `The app is up at ${a.address}${a.title ? ` (\u{201c}${a.title}\u{201d})` : ""}. Look at it with app_look, read it with app_read.` };
        if (a.kind === "electron") return { ok: true, text: `The app's window is open${a.title ? ` (\u{201c}${a.title}\u{201d})` : ""}. Look at it with app_look, read it with app_read.` };
        return { ok: true, text: "The game is open in the person's Unity, on this run's copy. Enter Play mode with unity_play, look with app_look, read the console with unity_console." };
      }
      if (tool === "app_stop") {
        const stopped = await runner.stop(runId);
        if (stopped.was) line("stopped", stopped.unity ? "Closed Unity" : "Stopped the app");
        return { ok: true, text: stopped.was ? "The app was stopped." : "The app was not running." };
      }
      if (tool === "app_look") {
        const shot = await runner.look(runId);
        if (!shot.ok) return { ok: false, text: shot.message };
        const label = app.kind === "unity" ? "Took a picture of the Game view" : "Took a picture";
        const id = pictureOf(runId, conversationId, shot.bytes, who, label);
        line("picture", label, id ? { asset: id } : {});
        const errors = app.kind === "unity" ? [] : runner.errorsOf(runId);
        return { ok: true, text: `A picture of the app as it is now.${errors.length > 0 ? ` Its console has ${errors.length} error${errors.length === 1 ? "" : "s"}; read them with app_read.` : ""}`, image: { data: Buffer.from(shot.bytes).toString("base64"), mimeType: "image/png" } };
      }
      if (tool === "app_read") {
        const page = await runner.read(runId);
        if (!page.ok) return { ok: false, text: page.message };
        line("app", `Read the app${page.errors.length > 0 ? ` \u{b7} ${page.errors.length} error${page.errors.length === 1 ? "" : "s"} in its console` : ""}`);
        return {
          ok: true,
          text: clip(
            [
              `Page: ${page.title || "(no title)"} (${page.url})`,
              "",
              "Text:",
              page.text,
              "",
              "Controls (press with app_press, type into a field with app_type):",
              ...page.elements.map((one) => `[${one.n}] ${one.role}: ${one.name}${one.field && one.value ? ` = \u{201c}${one.value}\u{201d}` : ""}`),
              "",
              page.errors.length > 0 ? `Newest errors in its console:\n${page.errors.join("\n")}` : "No errors in its console.",
              page.output ? `\nWhat its start line printed last:\n${page.output}` : "",
            ].join("\n"),
          ),
        };
      }
      if (tool === "app_press") {
        const done = await runner.press(runId, { element: Number.isInteger(input.element) ? input.element : null, x: typeof input.x === "number" ? input.x : null, y: typeof input.y === "number" ? input.y : null, key: typeof input.key === "string" ? input.key : "" });
        if (!done.ok) {
          line("app", `Could not press: ${clip(done.message, 160)}`);
          return { ok: false, text: done.message };
        }
        line("press", app.kind === "unity" ? (input.key ? `Pressed ${String(input.key).slice(0, 40)} in the game` : `Pressed the game at ${Math.round(input.x)}, ${Math.round(input.y)}`) : `Pressed \u{201c}${done.name}\u{201d}`);
        return { ok: true, text: app.kind === "unity" ? "Pressed. Look with app_look to see what it did." : `Pressed. Now on \u{201c}${done.title}\u{201d} (${done.url}). Read or look at the app to see what it did.` };
      }
      if (tool === "app_type") {
        const done = await runner.type(runId, { element: Number.isInteger(input.element) ? input.element : null, text: typeof input.text === "string" ? input.text : "", enter: input.enter === true });
        if (!done.ok) {
          line("app", `Could not type: ${clip(done.message, 160)}`);
          return { ok: false, text: done.message };
        }
        line("type", `Filled \u{201c}${done.name}\u{201d} with test data`);
        return { ok: true, text: "Typed. Read or look at the app to see it." };
      }
      if (tool === "app_size") {
        const done = await runner.size(runId, { width: input.width, height: input.height });
        if (!done.ok) return { ok: false, text: done.message };
        line("app", `Set the app\u{2019}s size to ${done.width} \u{d7} ${done.height}`);
        return { ok: true, text: `The app is now ${done.width} \u{d7} ${done.height}.` };
      }
      if (tool === "app_go") {
        const done = await runner.go(runId, input.path);
        if (!done.ok) return { ok: false, text: done.message };
        line("app", `Opened ${String(input.path).slice(0, 120)}`);
        return { ok: true, text: `Now on \u{201c}${done.title}\u{201d} (${done.url}).` };
      }
      if (tool === "unity_play") {
        const on = input.on !== false;
        const done = await runner.play(runId, on);
        if (!done.ok) return { ok: false, text: done.message };
        line("app", on ? "Entered Play mode" : "Left Play mode");
        return { ok: true, text: on ? "The game is in Play mode." : "The game left Play mode." };
      }
      if (tool === "unity_console") {
        const done = await runner.console(runId);
        if (!done.ok) return { ok: false, text: done.message };
        const entries = Array.isArray(done.result?.entries) ? done.result.entries : [];
        const errors = entries.filter((one) => one?.level === "error").length;
        line("app", `Read Unity\u{2019}s console \u{b7} ${errors === 0 ? "no errors" : `${errors} error${errors === 1 ? "" : "s"}`}`);
        return { ok: true, text: clip(entries.length === 0 ? "No errors or warnings in Unity's console." : entries.map((one) => `${String(one.level).toUpperCase()}: ${one.message}${one.stackTrace ? `\n${String(one.stackTrace).slice(0, 600)}` : ""}`).join("\n")) };
      }
      if (tool === "unity_tests") {
        const mode = input.mode === "playmode" ? "playmode" : "editor";
        const done = await runner.tests(runId, mode);
        if (!done.ok) {
          line("app", `Ran the game\u{2019}s ${mode === "editor" ? "EditMode" : "PlayMode"} tests \u{b7} ${clip(done.message, 140)}`);
          return { ok: false, text: done.message };
        }
        const result = done.result ?? {};
        const passed = result.passed ?? result.passCount ?? null;
        const failed = result.failed ?? result.failCount ?? null;
        line("check", `${mode === "editor" ? "EditMode" : "PlayMode"} tests${passed !== null ? ` \u{b7} ${passed} passed` : ""}${failed ? `, ${failed} failed` : ""}`);
        return { ok: true, text: clip(JSON.stringify(result, null, 1)) };
      }
      return { ok: false, text: "That tool is not offered here." };
    } catch (error) {
      log(`an app tool could not be used: ${error?.message ?? error}`);
      return { ok: false, text: `The app could not do that: ${clip(String(error?.message ?? error), 300)}` };
    }
  }

  // The run ended: its app stops, and its yes for Unity goes with it.
  async function endRun(runId, why) {
    unityYes.delete(runId);
    pictures.delete(runId);
    personStopped.delete(runId);
    return runner.stop(runId, why);
  }

  // The person's Stop in the App tab.
  async function stopByPerson(runId) {
    const done = await runner.stop(runId, "You stopped the app");
    if (done.was && done.who) personStopped.add(runId);
    return done;
  }

  return { use, endRun, stopByPerson };
}
