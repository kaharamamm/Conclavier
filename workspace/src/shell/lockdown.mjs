// How a Conclavier window is shut in.
//
// The same rules as the Phase 2 control window (window/src/app.mjs), written
// here as parts that can be put together, so that the workspace and, later,
// the bridge's decision cards live behind one set of walls:
//
//   - The page is sandboxed, context-isolated and has no Node.
//   - It is served from a private app:// address, from a list of named files.
//     Nothing else is ever fetched: no network, no file:// address.
//   - A content security policy allows the page's own script and style, and
//     pictures and sound from its own address, and nothing else.
//   - Permissions, navigation, new windows and embedded pages are refused.
//   - The page reaches the main process only through named actions, and each
//     is checked to have come from the window's own page.
//
// The control window keeps its own reviewed copy of these rules until its
// cards are moved into the workspace. That move is a later, separately
// approved step; nothing here changes the control window.

import { createReadStream } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import { Readable } from "node:stream";
import { protocol } from "electron";
import { microphoneOnly } from "./permissions.mjs";

export const APP_SCHEME = "app";

// Must run before Electron is ready.
export function registerAppScheme() {
  protocol.registerSchemesAsPrivileged([{ scheme: APP_SCHEME, privileges: { standard: true, secure: true, stream: true } }]);
}

// The page's policy. Its own script and style; pictures and media from its
// own address only; no connection of any kind.
export const PAGE_POLICY = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self'",
  "img-src 'self'",
  "media-src 'self'",
  "connect-src 'none'",
  "object-src 'none'",
  "frame-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
].join("; ");

// The policy sent with a file from the library. Whatever the file contains,
// it is shown as a picture or played as media and can run nothing.
const FILE_POLICY = "default-src 'none'; style-src 'unsafe-inline'; sandbox";

const notFound = () => new Response("Not found", { status: 404, headers: { "content-type": "text/plain; charset=utf-8" } });

// Sends a file's bytes, whole or the part that was asked for. Sound and video
// are asked for in parts.
async function sendFile(request, { path, mime }) {
  let info;
  try {
    info = await stat(path);
  } catch {
    return notFound();
  }
  if (!info.isFile()) return notFound();
  const headers = { "content-type": mime, "accept-ranges": "bytes", "cache-control": "no-store", "x-content-type-options": "nosniff", "content-security-policy": FILE_POLICY };
  const range = /^bytes=(\d*)-(\d*)$/.exec(request.headers.get("range") ?? "");
  if (!range) {
    return new Response(Readable.toWeb(createReadStream(path)), { status: 200, headers: { ...headers, "content-length": String(info.size) } });
  }
  let start;
  let end;
  if (range[1] === "" && range[2] !== "") {
    // The last so many bytes.
    start = Math.max(0, info.size - Number(range[2]));
    end = info.size - 1;
  } else {
    start = Number(range[1]);
    end = range[2] === "" ? info.size - 1 : Math.min(Number(range[2]), info.size - 1);
  }
  if (!(start >= 0 && start <= end && start < info.size)) {
    return new Response(null, { status: 416, headers: { ...headers, "content-range": `bytes */${info.size}` } });
  }
  return new Response(Readable.toWeb(createReadStream(path, { start, end })), {
    status: 206,
    headers: { ...headers, "content-range": `bytes ${start}-${end}/${info.size}`, "content-length": String(end - start + 1) },
  });
}

// Serves one window's address.
//
//   host        the name after app://
//   directory   where the page's files are
//   files       name -> content type; nothing that is not listed is served
//   fileFor     given the id in app://host/asset/<id>, what to send: a path
//               and a type, or null. It decides; this function only sends.
//
// Call this before the first window of any kind is created. Learned by
// testing with Electron 45.2.0: once any window exists, even one in another
// session, a handler registered afterwards is not used, and the page fails to
// load with ERR_FAILED.
export function servePages({ host, directory, files, fileFor = () => null }) {
  protocol.handle(APP_SCHEME, async (request) => {
    let url;
    try {
      url = new URL(request.url);
    } catch {
      return notFound();
    }
    if (url.host !== host || request.method !== "GET") return notFound();
    const name = decodeURIComponent(url.pathname).replace(/^\/+/, "");
    const asset = /^asset\/([A-Za-z0-9_-]{1,40})$/.exec(name);
    if (asset) {
      const found = fileFor(asset[1]);
      return found ? sendFile(request, found) : notFound();
    }
    if (!Object.hasOwn(files, name)) return notFound();
    return new Response(await readFile(`${directory}/${name}`), {
      headers: { "content-type": files[name], "content-security-policy": PAGE_POLICY, "x-content-type-options": "nosniff", "cache-control": "no-store" },
    });
  });
  return `${APP_SCHEME}://${host}/`;
}

// The page asks for one thing, the microphone, and nothing else; and nothing
// but its own address is fetched (H6, speaking a prompt). The microphone is
// allowed only to the app's own page in its top frame, for sound alone: a
// camera, a screen or anything else is refused.

export function lockSession(session, { origin, devTools = false }) {
  const allowed = microphoneOnly(origin);
  session.setPermissionRequestHandler((contents, permission, callback, details) => callback(allowed.request(contents, permission, details)));
  session.setPermissionCheckHandler((contents, permission, requestingOrigin, details) => allowed.check(contents, permission, requestingOrigin, details));
  session.webRequest.onBeforeRequest((details, callback) => {
    callback({ cancel: !details.url.startsWith(origin) && !(devTools && details.url.startsWith("devtools://")) });
  });
}

export function lockedPreferences({ preload, devTools = false }) {
  return {
    preload,
    contextIsolation: true,
    sandbox: true,
    nodeIntegration: false,
    webSecurity: true,
    webviewTag: false,
    spellcheck: false,
    devTools,
  };
}

// The window shows one page and goes nowhere else.
export function confine(win) {
  win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  win.webContents.on("will-navigate", (event) => event.preventDefault());
  win.webContents.on("will-attach-webview", (event) => event.preventDefault());
}

// Whether a request came from the window's own page, in its own top frame.
export function fromOwnPage(win, event, origin) {
  const frame = event.senderFrame;
  return Boolean(frame) && !win.isDestroyed() && frame === win.webContents.mainFrame && String(frame.url).startsWith(origin);
}
