// Which addresses an AI's research browser may open (D268): public pages on
// the internet over HTTPS, never this computer, the home network or a name
// that only means something here. Checked on the address the AI gives, and
// again, by sites.mjs, on every request the page makes and on where its name
// really leads.

const LOCAL_NAMES = /(^|\.)(localhost|local|lan|home|internal|intranet|corp|home\.arpa|test|invalid|example|onion)$/i;

// The address an AI asked for, or why it may not be opened.
export function publicHttps(given) {
  let url;
  try {
    url = new URL(String(given ?? "").trim());
  } catch {
    return { ok: false, why: "That is not a web address." };
  }
  if (url.protocol !== "https:") return { ok: false, why: "Only https addresses are opened." };
  if (url.username || url.password) return { ok: false, why: "An address with a name or password in it is not opened." };
  if (url.port !== "" && url.port !== "443") return { ok: false, why: "Only the usual https port is opened." };
  const host = url.hostname.toLowerCase().replace(/\.$/, "");
  const named = publicName(host);
  if (!named.ok) return named;
  return { ok: true, url: url.href, host };
}

// Whether a host name is a public one: not an address written as numbers,
// not one word alone, not a name kept for this computer or a home network.
export function publicName(host) {
  const name = String(host ?? "").toLowerCase().replace(/^\[|\]$/g, "").replace(/\.$/, "");
  if (name === "" || name.length > 253) return { ok: false, why: "That address has no name." };
  if (/^[0-9.]+$/.test(name) || name.includes(":")) return { ok: false, why: "An address written as numbers is not opened: only public names." };
  if (!name.includes(".")) return { ok: false, why: "A name of one word only means something on this computer or network: it is not opened." };
  if (LOCAL_NAMES.test(name)) return { ok: false, why: "That name is kept for this computer or a home network: it is not opened." };
  if (!/^[a-z0-9.-]+$/.test(name) || name.split(".").some((part) => part === "" || part.length > 63 || part.startsWith("-") || part.endsWith("-"))) return { ok: false, why: "That is not a name on the public internet." };
  return { ok: true };
}

// The eight numbers of an IPv6 address, however it is written; null for what is none.
function groupsOf(ip) {
  const tail = /^(.*:)(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(ip);
  const text = tail ? `${tail[1]}${((Number(tail[2]) << 8) | Number(tail[3])).toString(16)}:${((Number(tail[4]) << 8) | Number(tail[5])).toString(16)}` : ip;
  const halves = text.split("::");
  if (halves.length > 2) return null;
  const [head, end] = halves.map((half) => (half === "" ? [] : half.split(":")));
  const gap = end ? 8 - head.length - end.length : 0;
  if (gap < 0) return null;
  const all = [...head, ...Array(gap).fill("0"), ...(end ?? [])];
  return all.length === 8 && all.every((one) => /^[0-9a-f]{1,4}$/.test(one)) ? all.map((one) => Number.parseInt(one, 16)) : null;
}

// Whether an IP address is one of this computer, a private network, a link
// of its own or otherwise not on the public internet.
export function privateAddress(address) {
  const ip = String(address ?? "").toLowerCase().replace(/^\[|\]$/g, "").replace(/%.*$/, "");
  const v4 = /^(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(ip);
  if (v4) {
    const [a, b] = [Number(v4[1]), Number(v4[2])];
    return a === 0 || a === 10 || a === 127 || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 192 && b === 0) || (a === 198 && (b === 18 || b === 19)) || a >= 224;
  }
  const groups = groupsOf(ip);
  if (!groups) return true;
  const inner = (high, low) => privateAddress(`${high >> 8}.${high & 255}.${low >> 8}.${low & 255}`);
  // An IPv4 address inside it is the one that is reached (D362).
  if (groups.slice(0, 5).every((one) => one === 0) && groups[5] === 0xffff) return inner(groups[6], groups[7]);
  if (groups[0] === 0x2002) return inner(groups[1], groups[2]);
  // Only 2000::/3 is given out as public, and of it not 2001::/23, which holds
  // tunnels, nor the two ranges kept for examples.
  if (groups[0] < 0x2000 || groups[0] > 0x3fff) return true;
  return (groups[0] === 0x2001 && (groups[1] < 0x200 || groups[1] === 0xdb8)) || (groups[0] === 0x3fff && groups[1] < 0x1000);
}

// The address of a page as an AI is told it (D270): whole for a research
// browser, which is signed in to nothing; for a tab with the person's
// sign-ins, the values of parts named like a secret are left out, and so is
// everything after "#", where some sites put a sign-in.
const SECRET_PART = /token|secret|key|code|session|sess|auth|sig|signature|password|passwd|pass|ticket|otp|nonce|state|cred/i;
export function shownAddress(given, { signedIn = false } = {}) {
  let url;
  try {
    url = new URL(String(given ?? ""));
  } catch {
    return "";
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return "";
  url.username = "";
  url.password = "";
  if (signedIn) {
    url.hash = "";
    for (const name of [...new Set(url.searchParams.keys())]) if (SECRET_PART.test(name)) url.searchParams.set(name, "\u{2026}");
  }
  const href = url.href;
  return href.length > 2000 ? `${href.slice(0, 1999)}\u{2026}` : href;
}
