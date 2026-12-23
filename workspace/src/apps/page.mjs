// A running app's page, read and used over its debugging channel (H7, seeing
// the running app, D285): the web app in its tab, and an Electron app's
// window over its own debugging port. The same reading as a website tab
// (shell/sites.mjs), with what a tester does besides: type test data into
// any field, change the size, open a path, and read the errors.
//
// `send(method, params)` is the channel; `onEvent(handler)` gives its events
// as (method, params). No script of Conclavier is put into the page: what is
// read is the page's accessibility tree, and what is done is input events.

const ELEMENT_ROLES = new Set(["link", "button", "searchbox", "textbox", "combobox", "checkbox", "radio", "tab", "menuitem", "option", "switch", "slider", "spinbutton", "listbox"]);
const FIELD_ROLES = new Set(["searchbox", "textbox", "combobox", "spinbutton"]);
const TEXT_CHARS = 20_000;
const ELEMENTS = 200;
const ERRORS_KEPT = 30;
export const TYPE_MOST = 2_000;
export const SIZE_LIMITS = Object.freeze({ min: 240, max: 3_840 });

const settle = (ms) =>
  new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    timer.unref?.();
  });

// Every call to the app has a time limit (19 December 2026): a picture asked
// of a view that drew nothing never answered, and the step waited for it with
// no end. The AI is told the app did not answer, and can go on.
export const CALL_MS = 30_000;
export function withLimit(call, ms = CALL_MS) {
  return (method, params) =>
    new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`The app did not answer in ${Math.round(ms / 1000)} seconds.`)), ms);
      timer.unref?.();
      Promise.resolve()
        .then(() => call(method, params))
        .then(
          (value) => {
            clearTimeout(timer);
            resolve(value);
          },
          (error) => {
            clearTimeout(timer);
            reject(error);
          },
        );
    });
}

export function createPage({ send: given, onEvent = () => {}, clock = () => Date.now(), callMs = CALL_MS }) {
  const send = withLimit(given, callMs);
  let map = new Map();
  const errors = [];
  let ready = null;

  const keep = (text) => {
    const line = String(text ?? "").replace(/\s+/g, " ").trim().slice(0, 500);
    if (line === "") return;
    errors.push({ at: clock(), text: line });
    if (errors.length > ERRORS_KEPT) errors.shift();
  };
  onEvent((method, params) => {
    if (method === "Runtime.exceptionThrown") keep(params?.exceptionDetails?.exception?.description ?? params?.exceptionDetails?.text);
    else if (method === "Runtime.consoleAPICalled" && (params?.type === "error" || params?.type === "assert")) keep((params.args ?? []).map((arg) => arg.value ?? arg.description ?? "").join(" "));
    else if (method === "Log.entryAdded" && params?.entry?.level === "error") keep(`${params.entry.text}${params.entry.url ? ` (${params.entry.url})` : ""}`);
  });

  function prepare() {
    ready ??= (async () => {
      await send("Page.enable");
      await send("Runtime.enable");
      await send("Log.enable");
      await send("Accessibility.enable");
      // A file chooser the app opens is never shown while an AI uses it.
      await send("Page.setInterceptFileChooserDialog", { enabled: true }).catch(() => null);
    })().catch((error) => {
      ready = null;
      throw error;
    });
    return ready;
  }

  async function evaluate(expression) {
    const got = await send("Runtime.evaluate", { expression, returnByValue: true });
    return got?.result?.value;
  }

  async function loaded(ms = 10_000) {
    const until = clock() + ms;
    while (clock() < until) {
      try {
        if ((await evaluate("document.readyState")) === "complete") return;
      } catch {
        // A page between two documents answers nothing for a moment.
      }
      await settle(200);
    }
  }

  async function where() {
    const [url, title] = await Promise.all([evaluate("location.href").catch(() => ""), evaluate("document.title").catch(() => "")]);
    return { url: String(url ?? ""), title: String(title ?? "").slice(0, 200) };
  }

  // The page as an AI reads it: its address, title, text and numbered elements.
  async function read() {
    await prepare();
    await loaded();
    const { nodes } = await send("Accessibility.getFullAXTree");
    const lines = [];
    let chars = 0;
    const elements = [];
    map = new Map();
    for (const node of nodes ?? []) {
      if (node.ignored) continue;
      const role = node.role?.value ?? "";
      const name = String(node.name?.value ?? "").replace(/\s+/g, " ").trim();
      // A heading's own text is not said twice.
      if ((role === "StaticText" || role === "heading") && name !== "" && chars < TEXT_CHARS && !(role === "StaticText" && lines.at(-1) === `# ${name}`)) {
        const line = role === "heading" ? `# ${name}` : name;
        lines.push(line);
        chars += line.length + 1;
      }
      // A field with no name is still a field: it is named by its role.
      if (ELEMENT_ROLES.has(role) && node.backendDOMNodeId && elements.length < ELEMENTS && (name !== "" || FIELD_ROLES.has(role))) {
        const n = elements.length + 1;
        const value = FIELD_ROLES.has(role) ? String(node.value?.value ?? "").slice(0, 80) : "";
        const one = { n, role, name: (name || "(no label)").slice(0, 120), field: FIELD_ROLES.has(role), value };
        elements.push(one);
        map.set(n, { backendNodeId: node.backendDOMNodeId, ...one });
      }
    }
    const at = await where();
    return { ok: true, ...at, text: lines.join("\n").slice(0, TEXT_CHARS), elements, errors: errors.slice(-10).map((one) => one.text) };
  }

  const elementOf = (n) => map.get(n) ?? null;

  async function centre(element) {
    await send("DOM.scrollIntoViewIfNeeded", { backendNodeId: element.backendNodeId });
    const box = (await send("DOM.getBoxModel", { backendNodeId: element.backendNodeId })).model.content;
    return { x: (box[0] + box[2] + box[4] + box[6]) / 4, y: (box[1] + box[3] + box[5] + box[7]) / 4 };
  }

  async function press(n) {
    const element = elementOf(n);
    if (!element) return { ok: false, message: "There is no such element in what you last read. Read the app again." };
    try {
      const { x, y } = await centre(element);
      for (const type of ["mousePressed", "mouseReleased"]) await send("Input.dispatchMouseEvent", { type, x, y, button: "left", clickCount: 1 });
    } catch {
      return { ok: false, message: "That element is no longer there. Read the app again." };
    }
    await settle(600);
    await loaded(8_000);
    return { ok: true, name: element.name, ...(await where()) };
  }

  // Test data into a field: what was there is replaced; Enter only when asked.
  async function type(n, text, { enter = false } = {}) {
    const element = elementOf(n);
    if (!element) return { ok: false, message: "There is no such element in what you last read. Read the app again." };
    if (!element.field) return { ok: false, message: "That is not a field. Only fields are typed into; press buttons and links with app_press." };
    const words = String(text ?? "").slice(0, TYPE_MOST);
    try {
      await send("DOM.scrollIntoViewIfNeeded", { backendNodeId: element.backendNodeId });
      await send("DOM.focus", { backendNodeId: element.backendNodeId });
      await send("Input.dispatchKeyEvent", { type: "keyDown", key: "a", code: "KeyA", windowsVirtualKeyCode: 65, modifiers: 2, commands: ["selectAll"] });
      await send("Input.dispatchKeyEvent", { type: "keyUp", key: "a", code: "KeyA", windowsVirtualKeyCode: 65, modifiers: 2 });
      if (words === "") await send("Input.dispatchKeyEvent", { type: "keyDown", key: "Delete", code: "Delete", windowsVirtualKeyCode: 46 });
      else await send("Input.insertText", { text: words });
      if (enter) {
        await send("Input.dispatchKeyEvent", { type: "keyDown", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, text: "\r" });
        await send("Input.dispatchKeyEvent", { type: "keyUp", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 });
      }
    } catch {
      return { ok: false, message: "That field is no longer there. Read the app again." };
    }
    await settle(400);
    if (enter) await loaded(8_000);
    return { ok: true, name: element.name, ...(await where()) };
  }

  // A picture of the app as it is now: PNG bytes.
  async function look() {
    await prepare();
    const shot = await send("Page.captureScreenshot", { format: "png", captureBeyondViewport: false });
    if (!shot?.data) return { ok: false, message: "The app gave no picture." };
    return { ok: true, bytes: Buffer.from(shot.data, "base64") };
  }

  async function size(width, height) {
    const w = Math.round(Number(width));
    const hgt = Math.round(Number(height));
    if (!Number.isFinite(w) || !Number.isFinite(hgt) || w < SIZE_LIMITS.min || hgt < SIZE_LIMITS.min || w > SIZE_LIMITS.max || hgt > SIZE_LIMITS.max) return { ok: false, message: `A size is between ${SIZE_LIMITS.min} and ${SIZE_LIMITS.max} pixels each way.` };
    await prepare();
    await send("Emulation.setDeviceMetricsOverride", { width: w, height: hgt, deviceScaleFactor: 1, mobile: w < 700 });
    await settle(300);
    return { ok: true, width: w, height: hgt };
  }

  async function go(url) {
    await prepare();
    await send("Page.navigate", { url });
    await settle(300);
    await loaded();
    return { ok: true, ...(await where()) };
  }

  const front = () => send("Page.bringToFront").then(
    () => ({ ok: true }),
    () => ({ ok: false }),
  );
  const newestErrors = (most = 10) => errors.slice(-most).map((one) => one.text);

  return { prepare, read, elementOf, press, type, look, size, go, front, where, errors: newestErrors };
}
