// A run's web app, in a view of its own in the window (H7, seeing the running
// app, D285): what the AIs use and the person sees in the chat's App tab.
//
// What holds:
//
//   - Its own in-memory session ("app-<id>"), signed in to nothing, cleared
//     when the app stops; nothing of the workspace's page or session is
//     reachable from it. No preload, no script of Conclavier.
//   - It reaches its own address (the port the app printed, on this
//     computer) and public https pages only: never another program on this
//     computer or the home network. Every request is checked by name and by
//     where the name really leads (addresses.mjs), as a research browser's.
//   - It downloads nothing, is granted no permission, opens no window.
//   - The AIs use it over its debugging channel (apps/page.mjs); the person
//     uses it with the pointer and keys, like any page.

import { session as sessions, WebContentsView } from "electron";
import { newId } from "../store/ids.mjs";
import { privateAddress, publicName } from "./addresses.mjs";

const LOCAL_NAMES = new Set(["localhost", "127.0.0.1", "[::1]"]);

export function createAppViews({ windowOf, log = () => {} }) {
  const views = new Map();
  let shown = null;
  const resolved = new Map();

  // Whether a request of the app's view may go: its own address, the page's
  // own data, or a public https name whose addresses are all public.
  async function mayGo(ses, url, port) {
    let parsed;
    try {
      parsed = new URL(url);
    } catch {
      return false;
    }
    if (parsed.protocol === "data:" || parsed.protocol === "blob:" || url === "about:blank") return true;
    if (parsed.username || parsed.password) return false;
    const host = parsed.hostname.toLowerCase();
    if ((parsed.protocol === "http:" || parsed.protocol === "ws:") && LOCAL_NAMES.has(host) && Number(parsed.port) === port) return true;
    if (parsed.protocol !== "https:" && parsed.protocol !== "wss:") return false;
    if (!publicName(parsed.hostname).ok) return false;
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
    resolved.set(host, { ok, until: Date.now() + 60_000 });
    return ok;
  }

  async function open(runId, address, { port }) {
    close(runId);
    const partition = `app-${newId("apv")}`;
    const ses = sessions.fromPartition(partition, { cache: false });
    ses.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
    ses.setPermissionCheckHandler(() => false);
    ses.webRequest.onBeforeRequest((details, callback) => {
      mayGo(ses, details.url, port).then(
        (ok) => {
          if (!ok) log(`a run's app was kept from ${hostOf(details.url) || "an address"}: only its own address and public https pages`);
          callback({ cancel: !ok });
        },
        () => callback({ cancel: true }),
      );
    });
    ses.on("will-download", (_event, item) => {
      item.cancel();
      log("a run's app tried to download a file; it was cancelled");
    });
    const view = new WebContentsView({ webPreferences: { partition, contextIsolation: true, sandbox: true, nodeIntegration: false, webSecurity: true, webviewTag: false, spellcheck: false, devTools: false, backgroundThrottling: false } });
    const contents = view.webContents;
    contents.setAudioMuted(true);
    contents.setWindowOpenHandler(({ url }) => {
      mayGo(ses, url, port).then((ok) => ok && contents.loadURL(url).catch(() => null));
      return { action: "deny" };
    });
    contents.on("will-attach-webview", (event) => event.preventDefault());
    contents.debugger.attach("1.3");
    const handlers = [];
    contents.debugger.on("message", (_event, method, params) => {
      if (method === "Page.fileChooserOpened") log("a run's app asked to choose a file; nothing was chosen");
      for (const handler of handlers) handler(method, params);
    });
    const entry = { view, ses, port, size: null };
    views.set(runId, entry);
    // Kept in the window while the tab is closed: a view that is in no
    // window draws nothing, and a picture of it never comes (seen live,
    // 19 December 2026). See park(). Its size is set once the page has
    // loaded: asked before, the debugging channel never answers.
    park(entry, false);
    await contents.loadURL(address).catch((error) => log(`a run's app did not open: ${error?.message ?? error}`));
    if (shown !== runId) await lay(entry);
    // The size an AI gives the app is the one it keeps, in the tab or not.
    const send = (method, params = {}) => {
      if (method === "Emulation.setDeviceMetricsOverride") entry.size = params;
      else if (method === "Emulation.clearDeviceMetricsOverride") entry.size = null;
      return contents.debugger.sendCommand(method, params);
    };
    return { send, onEvent: (handler) => handlers.push(handler) };
  }

  // While the person has not opened the App tab, the view is in the window
  // but one pixel big, in its top left corner, and the page inside it is laid
  // out at a desktop's size (1280 by 800) or at the size an AI gave it: so the
  // AIs read, use and see the app at that size, and it draws, which a view in
  // no window or one hidden does not do every time. Nobody sees one pixel.
  const DESK = Object.freeze({ width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
  // The size the page is laid out at, never waited on for more than 5 seconds.
  function lay(entry) {
    const contents = entry.view.webContents;
    if (contents.isDestroyed()) return Promise.resolve();
    return Promise.race([contents.debugger.sendCommand("Emulation.setDeviceMetricsOverride", entry.size ?? DESK).catch(() => null), new Promise((resolve) => setTimeout(resolve, 5_000).unref?.())]);
  }
  function park(entry, laid = true) {
    const win = windowOf();
    const contents = entry.view.webContents;
    if (contents.isDestroyed()) return;
    if (win && !win.isDestroyed()) {
      if (win.contentView.children.includes(entry.view)) win.contentView.removeChildView(entry.view);
      win.contentView.addChildView(entry.view);
    }
    entry.view.setBounds({ x: 0, y: 0, width: 1, height: 1 });
    entry.view.setVisible(true);
    if (laid) lay(entry);
  }

  function show(runId, bounds) {
    const entry = views.get(runId);
    if (!entry || entry.view.webContents.isDestroyed()) return { ok: false };
    const box = {
      x: Math.max(0, Math.round(Number(bounds?.x) || 0)),
      y: Math.max(0, Math.round(Number(bounds?.y) || 0)),
      width: Math.max(0, Math.round(Number(bounds?.width) || 0)),
      height: Math.max(0, Math.round(Number(bounds?.height) || 0)),
    };
    if (shown && shown !== runId) hide();
    const win = windowOf();
    if (!win || win.isDestroyed()) return { ok: false };
    // Added again, it is the topmost view; in the tab the app fills the tab,
    // unless an AI gave it a size of its own.
    if (win.contentView.children.includes(entry.view)) win.contentView.removeChildView(entry.view);
    win.contentView.addChildView(entry.view);
    entry.view.setBounds(box);
    entry.view.setVisible(box.width > 0 && box.height > 0);
    if (!entry.size) entry.view.webContents.debugger.sendCommand("Emulation.clearDeviceMetricsOverride").catch(() => null);
    shown = runId;
    return { ok: true };
  }

  function hide() {
    if (!shown) return { ok: true };
    const entry = views.get(shown);
    shown = null;
    const win = windowOf();
    if (entry && !entry.view.webContents.isDestroyed()) park(entry);
    else if (entry && win && !win.isDestroyed() && win.contentView.children.includes(entry.view)) win.contentView.removeChildView(entry.view);
    return { ok: true };
  }

  async function close(runId) {
    const entry = views.get(runId);
    if (!entry) return;
    if (shown === runId) shown = null;
    views.delete(runId);
    const win = windowOf();
    if (win && !win.isDestroyed() && win.contentView.children.includes(entry.view)) win.contentView.removeChildView(entry.view);
    if (!entry.view.webContents.isDestroyed()) entry.view.webContents.close();
    entry.ses.clearStorageData().catch(() => null);
    entry.ses.clearCache().catch(() => null);
  }

  return { open, show, hide, close };
}

function hostOf(url) {
  try {
    return new URL(url).host;
  } catch {
    return "";
  }
}
