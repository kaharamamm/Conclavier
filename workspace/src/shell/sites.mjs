// The websites of Services, each in a view of its own in the window (H6).
//
// What holds:
//
//   - A site runs in a view the main process owns, over the page, in its own
//     session ("persist:svc-<id>"): its own cookies and sign-in, kept between
//     starts, nothing of the workspace's page or session reachable from it.
//   - No preload and no script of Conclavier goes into it; it asks for no
//     permission that is granted; it opens no new window; it goes only to
//     HTTPS addresses.
//   - What it downloads is kept in this app's own folder and filed in the
//     project's Files & media; nothing else leaves it.
//   - The page says only which site to show and where: never an address.
//   - An AI uses a site only where the person turned it on for a chat
//     (D265), and only through `drive` below: the main process reads the
//     page and presses through the view's own debugging channel, so no
//     script of Conclavier goes into the page even then. While an AI uses it,
//     a file chooser is never opened, and a download is cancelled unless it
//     follows a press the person allowed on a card.
//   - (D268) An AI's research browser is a view of its own for one answer,
//     never shown: an in-memory session signed in to nothing, thrown away
//     with what it kept when the answer ends. It opens only public HTTPS
//     pages (addresses.mjs): every request it makes is checked by name and
//     by where the name really leads, so it never reaches this computer or
//     the home network. It downloads nothing, asks for no permission and
//     opens no window. It is used through the same reading and pressing as a
//     tab, at most RESEARCH_MOST at once.

import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { session as sessions, WebContentsView } from "electron";
import { newId } from "../store/ids.mjs";
import { privateAddress, publicHttps, publicName, shownAddress } from "./addresses.mjs";

export const RESEARCH_MOST = 6;

export function createSites({ win, book, dir, onKept = () => {}, log = () => {} }) {
  const views = new Map();
  let shown = null;
  const downloads = join(dir, "downloads");

  function viewOf(row) {
    const had = views.get(row.id);
    if (had && !had.view.webContents.isDestroyed()) return had;
    const partition = `persist:svc-${row.id}`;
    const ses = sessions.fromPartition(partition);
    ses.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
    ses.setPermissionCheckHandler(() => false);
    ses.webRequest.onBeforeRequest((details, callback) => callback({ cancel: !/^(https|wss|data|blob):/i.test(details.url) }));
    const view = new WebContentsView({ webPreferences: { partition, contextIsolation: true, sandbox: true, nodeIntegration: false, webSecurity: true, webviewTag: false, spellcheck: false, devTools: false } });
    view.webContents.setWindowOpenHandler(({ url }) => {
      // A link that wants a new window opens in the same view, on HTTPS only.
      if (/^https:\/\//i.test(url)) view.webContents.loadURL(url).catch(() => null);
      return { action: "deny" };
    });
    view.webContents.on("will-navigate", (event, url) => {
      if (!/^https:\/\//i.test(url)) event.preventDefault();
    });
    view.webContents.on("will-attach-webview", (event) => event.preventDefault());
    ses.on("will-download", (_event, item) => {
      const using = views.get(row.id);
      if (using?.ai && !(using.allowDownloadUntil > Date.now())) {
        item.cancel();
        log(`a download in ${row.name} was cancelled: an AI was using the tab and the person had not allowed it`);
        return;
      }
      const project = views.get(row.id)?.projectId ?? null;
      const name = item.getFilename();
      const extension = (/\.([A-Za-z0-9]{1,8})$/.exec(name)?.[1] ?? "bin").toLowerCase();
      mkdirSync(downloads, { recursive: true });
      const path = join(downloads, `${newId("dl")}.${extension}`);
      item.setSavePath(path);
      item.once("done", (_done, state) => {
        if (state !== "completed") return;
        try {
          const kept = book.keepDownload({ serviceId: row.id, projectId: project, path, name });
          onKept(kept);
        } catch (error) {
          log(`a download of ${row.name} could not be kept: ${error?.message ?? error}`);
        }
      });
    });
    view.webContents.loadURL(row.address).catch((error) => log(`${row.name} did not open: ${error?.message ?? error}`));
    const entry = { view, projectId: null, ai: null, allowDownloadUntil: 0, dbg: null, map: new Map() };
    views.set(row.id, entry);
    return entry;
  }

  function show({ serviceId, projectId, bounds }) {
    const row = book.website(serviceId);
    if (!row) return { ok: false, code: "no_site", message: "That website is no longer in Services." };
    const box = {
      x: Math.max(0, Math.round(Number(bounds?.x) || 0)),
      y: Math.max(0, Math.round(Number(bounds?.y) || 0)),
      width: Math.max(0, Math.round(Number(bounds?.width) || 0)),
      height: Math.max(0, Math.round(Number(bounds?.height) || 0)),
    };
    const entry = viewOf(row);
    entry.projectId = projectId ?? null;
    if (shown && shown !== serviceId) hide();
    if (!win.contentView.children.includes(entry.view)) win.contentView.addChildView(entry.view);
    entry.view.setBounds(box);
    entry.view.setVisible(box.width > 0 && box.height > 0);
    shown = serviceId;
    return { ok: true, url: hostOf(entry.view.webContents.getURL()) };
  }

  function hide() {
    if (!shown) return { ok: true };
    const entry = views.get(shown);
    shown = null;
    if (entry && !entry.view.webContents.isDestroyed()) {
      entry.view.setVisible(false);
      win.contentView.removeChildView(entry.view);
    }
    return { ok: true };
  }

  // Back, forward and reload, from the bar above it.
  function go({ serviceId, to }) {
    const entry = views.get(serviceId);
    if (!entry || entry.view.webContents.isDestroyed()) return { ok: false };
    const history = entry.view.webContents.navigationHistory;
    if (to === "back" && history.canGoBack()) history.goBack();
    else if (to === "forward" && history.canGoForward()) history.goForward();
    else if (to === "reload") entry.view.webContents.reload();
    else if (to === "home") entry.view.webContents.loadURL(book.website(serviceId)?.address ?? "about:blank").catch(() => null);
    return { ok: true };
  }

  // A site removed from Services: its view goes; its session's sign-in stays
  // on disk until the person signs out there (design, section 5).
  function forget(serviceId) {
    if (shown === serviceId) hide();
    const entry = views.get(serviceId);
    views.delete(serviceId);
    if (entry && !entry.view.webContents.isDestroyed()) entry.view.webContents.close();
  }

  // ---- an AI using a site (D265) ---------------------------------------------------------
  const ELEMENT_ROLES = new Set(["link", "button", "searchbox", "textbox", "combobox", "checkbox", "radio", "tab", "menuitem", "option", "switch"]);
  const TEXT_CHARS = 20_000;
  const ELEMENTS = 200;
  const waitLoaded = (contents, ms = 15_000) =>
    contents.isLoading()
      ? new Promise((resolve) => {
          const timer = setTimeout(resolve, ms);
          contents.once("did-stop-loading", () => {
            clearTimeout(timer);
            resolve();
          });
        })
      : Promise.resolve();
  const settle = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  async function channel(entry) {
    const contents = entry.view.webContents;
    if (entry.dbg && contents.debugger.isAttached()) return entry.dbg;
    contents.debugger.attach("1.3");
    const send = (method, params = {}) => contents.debugger.sendCommand(method, params);
    if (!entry.listening) {
      entry.listening = true;
      contents.debugger.on("detach", () => {
        entry.dbg = null;
      });
      // A file chooser the page opens is never shown while the app holds the
      // channel: uploading is not something an AI does in this version.
      contents.debugger.on("message", (_event, method) => {
        if (method === "Page.fileChooserOpened") log("a website asked to choose a file while an AI used it; nothing was chosen");
      });
    }
    await send("Page.enable");
    await send("Page.setInterceptFileChooserDialog", { enabled: true });
    await send("Accessibility.enable");
    // A research browser is never shown: it is given a screen of its own
    // size and keeps its focus, so a press and a search land (D268).
    if (entry.research) {
      await send("Emulation.setDeviceMetricsOverride", { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
      await send("Emulation.setFocusEmulationEnabled", { enabled: true });
    }
    entry.dbg = send;
    return send;
  }

  async function signInPage(send) {
    const doc = await send("DOM.getDocument", { depth: 0 });
    const found = await send("DOM.querySelectorAll", { nodeId: doc.root.nodeId, selector: 'input[type=password], input[autocomplete^="cc-"], input[autocomplete="one-time-code"]' });
    return found.nodeIds.length > 0;
  }

  // The page now open in a site's tab, as an AI reads it: its address, its
  // title, its text, and its elements, numbered for a press.
  async function read(serviceId) {
    const row = book.website(serviceId);
    if (!row) return { ok: false, message: "That website is no longer in Services." };
    return readEntry(viewOf(row));
  }

  async function readEntry(entry) {
    const contents = entry.view.webContents;
    await waitLoaded(contents);
    const send = await channel(entry);
    const { nodes } = await send("Accessibility.getFullAXTree");
    const lines = [];
    let chars = 0;
    const elements = [];
    entry.map = new Map();
    for (const node of nodes) {
      if (node.ignored) continue;
      const role = node.role?.value ?? "";
      const name = String(node.name?.value ?? "").replace(/\s+/g, " ").trim();
      if (name === "") continue;
      if ((role === "StaticText" || role === "heading") && chars < TEXT_CHARS) {
        const line = role === "heading" ? `# ${name}` : name;
        lines.push(line);
        chars += line.length + 1;
      }
      if (ELEMENT_ROLES.has(role) && node.backendDOMNodeId && elements.length < ELEMENTS) {
        const n = elements.length + 1;
        const search = role === "searchbox" || ((role === "textbox" || role === "combobox") && /search|find|query/i.test(name));
        elements.push({ n, role, name: name.slice(0, 120), search });
        entry.map.set(n, { backendNodeId: node.backendDOMNodeId, role, name: name.slice(0, 120), search });
      }
    }
    return { ok: true, host: hostOf(contents.getURL()), address: shownAddress(contents.getURL(), { signedIn: !entry.research }), title: contents.getTitle().slice(0, 200), signIn: await signInPage(send), text: lines.join("\n").slice(0, TEXT_CHARS), elements };
  }

  // One numbered element of the last read, as it was read, or null.
  const elementOf = (serviceId, n) => views.get(serviceId)?.map.get(n) ?? null;
  const press = (serviceId, n, options) => pressEntry(views.get(serviceId), n, options);
  const search = (serviceId, n, words) => searchEntry(views.get(serviceId), n, words);

  async function at(entry, element) {
    const send = await channel(entry);
    await send("DOM.scrollIntoViewIfNeeded", { backendNodeId: element.backendNodeId });
    const box = (await send("DOM.getBoxModel", { backendNodeId: element.backendNodeId })).model.content;
    return { send, x: (box[0] + box[2] + box[4] + box[6]) / 4, y: (box[1] + box[3] + box[5] + box[7]) / 4 };
  }

  async function pressEntry(entry, n, { allowed = false } = {}) {
    const element = entry?.map.get(n) ?? null;
    if (!entry || !element) return { ok: false, message: "There is no such element on the page you last read. Read the page again." };
    const contents = entry.view.webContents;
    if (await signInPage(await channel(entry))) return { ok: false, signIn: true, message: "This is a sign-in or payment page: the person signs in and pays here themselves." };
    if (allowed) entry.allowDownloadUntil = Date.now() + 30_000;
    try {
      const { send, x, y } = await at(entry, element);
      for (const type of ["mousePressed", "mouseReleased"]) await send("Input.dispatchMouseEvent", { type, x, y, button: "left", clickCount: 1 });
    } catch {
      return { ok: false, message: "That element is no longer on the page. Read the page again." };
    }
    await settle(800);
    await waitLoaded(contents, 10_000);
    return { ok: true, host: hostOf(contents.getURL()), address: shownAddress(contents.getURL(), { signedIn: !entry.research }), title: contents.getTitle().slice(0, 200) };
  }

  async function searchEntry(entry, n, words) {
    const element = entry?.map.get(n) ?? null;
    if (!entry || !element) return { ok: false, message: "There is no such element on the page you last read. Read the page again." };
    if (!element.search) return { ok: false, refused: true, message: "That is not a search box. Only search boxes are typed into." };
    const contents = entry.view.webContents;
    const send = await channel(entry);
    if (await signInPage(send)) return { ok: false, signIn: true, message: "This is a sign-in or payment page: nothing is typed here." };
    try {
      await send("DOM.scrollIntoViewIfNeeded", { backendNodeId: element.backendNodeId });
      await send("DOM.focus", { backendNodeId: element.backendNodeId });
      await send("Input.dispatchKeyEvent", { type: "keyDown", key: "a", code: "KeyA", windowsVirtualKeyCode: 65, modifiers: 2, commands: ["selectAll"] });
      await send("Input.dispatchKeyEvent", { type: "keyUp", key: "a", code: "KeyA", windowsVirtualKeyCode: 65, modifiers: 2 });
      await send("Input.insertText", { text: words });
      await send("Input.dispatchKeyEvent", { type: "keyDown", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, text: "\r" });
      await send("Input.dispatchKeyEvent", { type: "keyUp", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 });
    } catch {
      return { ok: false, message: "That search box is no longer on the page. Read the page again." };
    }
    await settle(800);
    await waitLoaded(contents, 10_000);
    return { ok: true, host: hostOf(contents.getURL()), address: shownAddress(contents.getURL(), { signedIn: !entry.research }), title: contents.getTitle().slice(0, 200) };
  }

  // Who is using a site's tab now, for the line above it; null when nobody.
  function using(serviceId, who = undefined) {
    const row = book.website(serviceId);
    if (!row) return null;
    const entry = who === undefined ? views.get(serviceId) : viewOf(row);
    if (!entry) return null;
    if (who !== undefined) entry.ai = who;
    return entry.ai;
  }

  const drive = { read, press, search, elementOf, using };

  // ---- an AI's research browser (D268) ---------------------------------------------------
  const research = new Map();
  const resolved = new Map();

  // Whether a request of a research browser may go: a public name over
  // HTTPS (or the page's own data), whose addresses are all public.
  async function mayGo(ses, url) {
    let parsed;
    try {
      parsed = new URL(url);
    } catch {
      return false;
    }
    if (parsed.protocol === "data:" || parsed.protocol === "blob:") return true;
    if (parsed.protocol !== "https:" && parsed.protocol !== "wss:") return false;
    if (parsed.username || parsed.password || !publicName(parsed.hostname).ok) return false;
    const host = parsed.hostname.toLowerCase();
    const known = resolved.get(host);
    if (known && known.until > Date.now()) return known.ok;
    let ok = false;
    try {
      const found = await ses.resolveHost(host);
      const addresses = (found?.endpoints ?? []).map((one) => one.address);
      ok = addresses.length > 0 && addresses.every((address) => !privateAddress(address));
    } catch {
      ok = false;
    }
    // A name may lead elsewhere a moment later, so its answer is kept only for
    // the requests of one page as it loads (D362).
    resolved.set(host, { ok, until: Date.now() + 3_000 });
    return ok;
  }

  function researchOf(key) {
    const had = research.get(key);
    if (had && !had.view.webContents.isDestroyed()) return had;
    if (research.size >= RESEARCH_MOST) return null;
    const partition = `research-${newId("rsb")}`;
    const ses = sessions.fromPartition(partition, { cache: false });
    ses.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
    ses.setPermissionCheckHandler(() => false);
    ses.webRequest.onBeforeRequest((details, callback) => {
      mayGo(ses, details.url).then(
        (ok) => {
          if (!ok) log(`a research browser was kept from ${hostOf(details.url) || "an address"}: it is not a public https page`);
          callback({ cancel: !ok });
        },
        () => callback({ cancel: true }),
      );
    });
    ses.on("will-download", (_event, item) => {
      item.cancel();
      log("a research browser tried to download a file; it was cancelled");
    });
    const view = new WebContentsView({ webPreferences: { partition, contextIsolation: true, sandbox: true, nodeIntegration: false, webSecurity: true, webviewTag: false, spellcheck: false, devTools: false, backgroundThrottling: false, offscreen: true } });
    view.setBounds({ x: 0, y: 0, width: 1280, height: 900 });
    view.webContents.setFrameRate(5);
    view.webContents.setAudioMuted(true);
    view.webContents.setWindowOpenHandler(({ url }) => {
      if (publicHttps(url).ok) view.webContents.loadURL(url).catch(() => null);
      return { action: "deny" };
    });
    view.webContents.on("will-navigate", (event, url) => {
      if (!publicHttps(url).ok) event.preventDefault();
    });
    view.webContents.on("will-attach-webview", (event) => event.preventDefault());
    const entry = { view, ses, map: new Map(), dbg: null, research: true };
    research.set(key, entry);
    return entry;
  }

  const researchDrive = {
    async open(key, given) {
      const address = publicHttps(given);
      if (!address.ok) return { ok: false, refused: true, message: address.why };
      const entry = researchOf(key);
      if (!entry) return { ok: false, message: "Too many research browsers are open now. Try again in a moment." };
      const contents = entry.view.webContents;
      // Opened only if the page itself loaded: one that was kept from an
      // address that is not public, or could not be reached, is not.
      let failed = null;
      const onFail = (_event, code, description, _url, mainFrame) => {
        if (mainFrame && code !== -3) failed = { code, description };
      };
      contents.on("did-fail-load", onFail);
      try {
        await contents.loadURL(address.url);
      } catch (error) {
        if (error?.code !== "ERR_ABORTED" && error?.errno !== -3) failed ??= { code: error?.errno ?? 0, description: String(error?.code ?? "") };
      }
      await waitLoaded(contents, 15_000);
      contents.off("did-fail-load", onFail);
      if (failed) return { ok: false, refused: failed.code === -20, message: failed.code === -20 ? "That page leads to this computer or a private network, so it was not opened." : `The page did not open (${failed.description || "it could not be reached"}).` };
      const at = contents.getURL();
      if (!at || at === "about:blank") return { ok: false, message: "The page did not open: it is not a public page, or it could not be reached." };
      return readEntry(entry);
    },
    read: (key) => (research.has(key) ? readEntry(research.get(key)) : Promise.resolve({ ok: false, message: "Nothing is open in your research browser. Open a page first." })),
    elementOf: (key, n) => research.get(key)?.map.get(n) ?? null,
    press: (key, n) => pressEntry(research.get(key), n, { allowed: false }),
    search: (key, n, words) => searchEntry(research.get(key), n, words),
    close(key) {
      const entry = research.get(key);
      research.delete(key);
      if (!entry) return;
      if (!entry.view.webContents.isDestroyed()) entry.view.webContents.close();
      entry.ses.clearStorageData().catch(() => null);
      entry.ses.clearCache().catch(() => null);
    },
    closeAll() {
      for (const key of [...research.keys()]) researchDrive.close(key);
    },
    openNow: () => research.size,
  };

  return { show, hide, go, forget, shownNow: () => shown, drive, research: researchDrive };
}

function hostOf(url) {
  try {
    return new URL(url).host;
  } catch {
    return "";
  }
}
