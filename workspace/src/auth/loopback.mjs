// The callback of a sign-in: a listener on this computer, for this computer.
//
// A provider sends the person's browser back to an address on 127.0.0.1 when
// the sign-in is done. Something has to be there to receive it. This is that
// thing, and it is the only place in the app that opens a port.
//
//   - It listens on 127.0.0.1 and on no other interface, so nothing outside
//     this computer can reach it.
//   - It answers one path, to GET only. Anything else gets "not found".
//   - It does not decide what an answer means. It hands the address that was
//     asked for to `judge`, which says whether it is the answer that is being
//     waited for. If it is, the listener is done and closes. If it is not,
//     the caller is told so in the browser and the listener goes on waiting.
//   - It makes no request of its own to anywhere. It only answers.
//   - What it sends back to the browser is one of three fixed pages. Nothing
//     that arrived is repeated in them.
//   - It gives up after a bounded number of wrong answers, and closes when it
//     is told to.
//
// It carries no token: what arrives here is a one-time code, which is useless
// without the verifier that never leaves the main process.

import { createServer } from "node:http";

export const LOOPBACK_HOST = "127.0.0.1";
const MAX_WRONG = 20;

const page = (title, text) =>
  `<!doctype html><meta charset="utf-8"><title>${title}</title><body style="font:16px system-ui,sans-serif;margin:3em auto;max-width:32em;line-height:1.5"><h1 style="font-size:1.3em">${title}</h1><p>${text}</p></body>`;
const PAGES = {
  done: [200, page("You can close this tab", "The sign-in was handed back to Conclavier. Go back to the app to see how it ended.")],
  wrong: [400, page("Not the sign-in Conclavier is waiting for", "Nothing was done with it. Start the sign-in again from the app.")],
  missing: [404, page("Nothing here", "This address only receives the end of a sign-in.")],
};

// Starts listening. `port` is tried first; if it is taken, the system picks
// one. Resolves to { redirectUri, done, close }:
//
//   done    resolves to { url } when `judge` took an answer, or to
//           { gaveUp: true } after too many that were not it
//   close   stops listening, at once
export function listenForCallback({ port = 0, path, judge }) {
  return new Promise((resolve, reject) => {
    let finish;
    const done = new Promise((settle) => {
      finish = settle;
    });
    let wrong = 0;
    let closed = false;
    const server = createServer((request, response) => {
      const send = ([status, body]) => {
        response.writeHead(status, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "referrer-policy": "no-referrer", "x-content-type-options": "nosniff", "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'", connection: "close" });
        response.end(body);
      };
      let asked;
      try {
        asked = new URL(request.url ?? "", `http://${LOOPBACK_HOST}`);
      } catch {
        return send(PAGES.missing);
      }
      // Asked for by its own address and by no other name: a page elsewhere
      // that points a name of its own at 127.0.0.1 is not answered.
      const self = `${LOOPBACK_HOST}:${server.address()?.port}`;
      if (closed || request.method !== "GET" || asked.pathname !== path || request.headers.host !== self) return send(PAGES.missing);
      let taken = false;
      try {
        taken = judge(`${asked.pathname}${asked.search}`) === true;
      } catch {
        taken = false;
      }
      if (taken) {
        send(PAGES.done);
        close();
        return finish({ url: `${asked.pathname}${asked.search}` });
      }
      wrong += 1;
      send(PAGES.wrong);
      if (wrong >= MAX_WRONG) {
        close();
        finish({ gaveUp: true });
      }
      return undefined;
    });
    function close() {
      if (closed) return;
      closed = true;
      server.close();
      server.closeAllConnections?.();
    }
    // A request that never finishes arriving does not hold the listener.
    server.headersTimeout = 5_000;
    server.requestTimeout = 5_000;
    server.keepAliveTimeout = 1;
    server.maxHeadersCount = 50;
    // Waiting for a person to sign in is no reason for the program to stay open.
    server.unref();

    const listening = () => resolve({ redirectUri: `http://${LOOPBACK_HOST}:${server.address().port}${path}`, done, close });
    server.once("error", (error) => {
      // The port that was asked for is in use: any free one will do.
      if (error.code === "EADDRINUSE" && port !== 0) {
        server.once("error", reject);
        server.listen({ host: LOOPBACK_HOST, port: 0, exclusive: true }, listening);
      } else reject(error);
    });
    server.listen({ host: LOOPBACK_HOST, port, exclusive: true }, listening);
  });
}
