// What the app's window may be allowed (H6, speaking a prompt): the
// microphone, to the app's own page in its top frame, for sound alone. A
// camera, a screen, a place, notifications or anything else is refused. Kept
// apart from lockdown.mjs so that plain tests can prove it.

export const microphoneOnly = (origin) => ({
  request: (contents, permission, details = {}) =>
    permission === "media" &&
    Array.isArray(details.mediaTypes) &&
    details.mediaTypes.length > 0 &&
    details.mediaTypes.every((type) => type === "audio") &&
    details.isMainFrame !== false &&
    String(details.requestingUrl ?? "").startsWith(origin) &&
    String(contents?.getURL?.() ?? "").startsWith(origin),
  check: (contents, permission, requestingOrigin, details = {}) =>
    permission === "media" && details.mediaType === "audio" && `${String(requestingOrigin ?? "").replace(/\/$/, "")}/` === origin && String(contents?.getURL?.() ?? "").startsWith(origin),
});
