// What each AI's plan said is left of its limits (H3, D179, D181): the
// windows an adapter may report, read strictly, and the words shown for them.
//
// A window is what a provider calls one of its limits: the next five hours,
// this week. Only what a real adapter reported is kept. A window nobody
// reported is not shown as full: it is not shown, and the AI reads as "not
// reported yet".

const LABELS = {
  five_hour: "Next 5 hours",
  "5h": "Next 5 hours",
  seven_day: "This week",
  week: "This week",
  weekly: "This week",
  seven_day_opus: "This week, Opus",
  seven_day_sonnet: "This week, Sonnet",
  // What the person lets an AI spend on their API key (D345).
  spend_day: "Your cap for today",
  spend_month: "Your cap for this month",
};
export const windowLabel = (id, given = null) => LABELS[id] ?? (typeof given === "string" && given.trim() !== "" ? given.trim().slice(0, 40) : id);

// One window, as an adapter reports it: an id, how much is left (0 to 1, or
// null when it did not say) and when it resets (milliseconds, or null).
export function readWindows(raw) {
  const list = Array.isArray(raw) ? raw.slice(0, 8) : [];
  const out = [];
  for (const entry of list) {
    if (entry === null || typeof entry !== "object") continue;
    const id = typeof entry.id === "string" ? entry.id.trim().toLowerCase().replace(/[^a-z0-9_]/g, "_").slice(0, 40) : "";
    if (id === "" || out.some((window) => window.id === id)) continue;
    const left = typeof entry.left === "number" && Number.isFinite(entry.left) ? Math.max(0, Math.min(1, entry.left)) : null;
    const resetsAt = typeof entry.resetsAt === "number" && Number.isFinite(entry.resetsAt) && entry.resetsAt > 0 ? entry.resetsAt : null;
    out.push({ id, label: windowLabel(id, entry.label), left, resetsAt });
  }
  return out;
}

// The window that matters most now: the one with least left.
export function tightest(windows) {
  const known = windows.filter((window) => window.left !== null);
  if (known.length === 0) return null;
  return known.reduce((a, b) => (b.left < a.left ? b : a));
}

// The one model a window is of, or null for a window of the whole plan. A
// provider names it at the end of the window's id ("seven_day_opus").
const FAMILIES = ["opus", "sonnet", "haiku", "fable"];
const familyOfWindow = (id) => FAMILIES.find((family) => id.endsWith(`_${family}`)) ?? null;
const familyOfModel = (model) => FAMILIES.find((family) => String(model ?? "").toLowerCase().includes(family)) ?? null;

// The windows that count for the model that would answer: one of another
// model's own does not (D362); a model of no known family is held to all.
export function windowsFor(windows, model = null) {
  const mine = familyOfModel(model);
  return mine === null ? windows : windows.filter((window) => familyOfWindow(window.id) === null || familyOfWindow(window.id) === mine);
}

// When an AI that has used up a window is back: the latest reset among the
// windows that are used up and have not reset yet. Null when it is not out.
export function backAt(windows, now, model = null) {
  const out = windowsFor(windows, model).filter((window) => window.left !== null && window.left <= 0 && window.resetsAt !== null && window.resetsAt > now);
  if (out.length === 0) return null;
  return Math.max(...out.map((window) => window.resetsAt));
}

// The refusal codes that mean a plan's limit, or the person's own cap on
// spending, is reached.
export const LIMIT_CODES = ["plan_limit", "limit", "paid_usage", "quota", "rate_limit", "quota_exhausted", "spend_cap"];
export const isLimitCode = (code) => LIMIT_CODES.includes(String(code ?? ""));
