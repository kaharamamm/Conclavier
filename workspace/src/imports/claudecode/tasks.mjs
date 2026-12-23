// Claude Code's task list, as it stood after each change (H6, D226). Claude
// keeps it with its plan tool (`mcp__ccd_turn__update_plan`, in the desktop
// app) or with `TodoWrite`; this follows each change and gives the list as a
// checklist: each item's words and whether it is done, being done now, or next.

const PLAN = "mcp__ccd_turn__update_plan";
const TODO = "TodoWrite";
const MAX_ITEMS = 40;

export const isTaskTool = (name) => name === PLAN || name === TODO;

const STATE = { completed: "done", in_progress: "now", pending: "next" };
const words = (value) => String(value ?? "").replace(/\s+/g, " ").trim().slice(0, 200);

// The list after one use of the tool, or null when the use changes nothing it can follow.
export function nextTasks(items, name, input = {}) {
  const list = (items ?? []).map((item) => ({ ...item }));
  if (name === TODO) {
    if (!Array.isArray(input.todos)) return null;
    return input.todos.slice(0, MAX_ITEMS).map((todo) => ({ text: words(todo?.content), state: STATE[todo?.status] ?? "next" })).filter((item) => item.text);
  }
  if (name !== PLAN) return null;
  if (Array.isArray(input.items)) {
    return input.items.slice(0, MAX_ITEMS).map((item) => ({ text: words(item?.content), state: STATE[item?.status] ?? "next" })).filter((item) => item.text);
  }
  if (list.length === 0) return null;
  let changed = false;
  if (input.advance === true) {
    const now = list.findIndex((item) => item.state === "now");
    if (now >= 0) list[now].state = "done";
    const next = list.findIndex((item, index) => index > now && item.state === "next");
    if (next >= 0) list[next].state = "now";
    changed = true;
  }
  if (Array.isArray(input.done)) {
    for (const n of input.done) if (Number.isInteger(n) && list[n - 1]) list[n - 1].state = "done";
    changed = true;
  }
  if (Number.isInteger(input.start) && list[input.start - 1]) {
    for (const item of list) if (item.state === "now") item.state = "next";
    list[input.start - 1].state = "now";
    changed = true;
  }
  return changed ? list : null;
}
