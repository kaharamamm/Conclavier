// What the visual check expects, and how what it measured is judged.
//
// No window, no Electron and no file in here: visual.mjs measures and hands
// the measurements over, and test/visual-verdict.test.mjs hands over made-up
// ones, so that plain Node can show that a mismatch is a failure.
//
// A failure is { kind, where, message }. The check passes only when there is
// none. The look it holds the page to is the one the owner approved on 22
// December 2026 (D372): the drawings in design/h8-screens/.

// How far a part may sit from where the drawing has it, in pixels.
export const TOLERANCE = 1;

// The size the screens are drawn at.
export const FULL_SIZE = Object.freeze({ width: 1440, height: 900 });

// The parts that sit elsewhere than in the drawing on purpose, and by how much
// (the app minus the drawing). Each is held to its own figure: a deliberate
// difference that changes is as much a finding as a new one.
export const DELIBERATE = Object.freeze({
  // Under the words of the chat, which leave room for a scrollbar (10 px).
  "message box": { x: -5, w: 0 },
  // The folded list has a button above it that opens it again; the drawing had forgotten it.
  "new chat, folded": { x: 0, y: 36, w: 0, h: 0 },
});

// The smallest letters anywhere, and how far words must stand out from what is
// behind them (WCAG 2.2, 1.4.3): 4.5 to 1, or 3 to 1 for large letters.
export const SMALLEST_TEXT = 12.5;
export const CONTRAST = Object.freeze({ usual: 4.5, large: 3 });

// What each size shows. The list is whole, folded to its icons, or behind a
// button; a page is beside the chat or over the whole of it.
export const LAYOUTS = Object.freeze([
  { width: 1440, height: 900, page: false, list: "whole", beside: null },
  { width: 1440, height: 900, page: true, list: "folded", beside: true },
  { width: 1200, height: 800, page: true, list: "folded", beside: true },
  { width: 1040, height: 760, page: true, list: "folded", beside: true },
  { width: 1040, height: 760, page: false, list: "folded", beside: null },
  { width: 720, height: 600, page: false, list: "hidden", beside: null },
  { width: 720, height: 600, page: true, list: "hidden", beside: false },
]);

const same = (a, b) => Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((value, index) => value === b[index]);
const near = (value, expected) => Math.abs(value - expected) <= TOLERANCE;
const failure = (kind, where, message) => ({ kind, where, message });
const by = (size) => `${size.width} x ${size.height}`;

// Whether a window, and the page in it, had the size that was asked for when
// it was measured. A comparison made at another size says nothing, so it is a
// failure of its own and never a pass.
export function judgeSize(entry) {
  const where = `${entry.window} at ${by(entry.asked)} (${entry.step})`;
  const asked = [entry.asked.width, entry.asked.height];
  const failures = [];
  if (!same(entry.content, asked)) failures.push(failure("window-size", where, `the window's content is ${(entry.content ?? ["?", "?"]).join(" x ")}, not the ${asked.join(" x ")} that was asked for`));
  if (!same(entry.inner, asked)) failures.push(failure("page-size", where, `the page believes it is ${(entry.inner ?? ["?", "?"]).join(" x ")}, not ${asked.join(" x ")}: it has not taken the window's size, so nothing measured in it counts`));
  if (failures.length === 0 && entry.settled !== true) failures.push(failure("unsettled", where, `the page had the size but its layout was still changing after ${entry.waitedMs} ms`));
  return failures;
}

// The parts of the window's frame, where the drawing has them.
export function judgeParts(theme, parts) {
  const failures = [];
  if ((parts ?? []).length === 0) return [failure("not-measured", theme, "no part was measured")];
  for (const part of parts) {
    const where = `${theme}: ${part.name}`;
    if (part.missing) {
      failures.push(failure("part-missing", where, `the part is missing ${part.missing}`));
      continue;
    }
    const expected = { ...Object.fromEntries(Object.keys(part.delta).map((key) => [key, 0])), ...DELIBERATE[part.name] };
    if (Object.keys(part.delta).every((key) => near(part.delta[key], expected[key] ?? 0))) continue;
    failures.push(failure("part-moved", where, `sits ${JSON.stringify(part.delta)} from the drawing, expected ${JSON.stringify(expected)} within ${TOLERANCE} px`));
  }
  return failures;
}

export function judgeColours(theme, colours) {
  return colours && colours.workspace === colours.drawing && colours.workspace !== "" ? [] : [failure("colours", theme, `the theme's colours are not the drawing's: "${colours?.workspace}" and "${colours?.drawing}"`)];
}

// One place in one theme: every piece of text on screen is large enough and
// stands out enough. Text that is switched off (a button that cannot be
// pressed now) is not held to it, as WCAG does not.
export function judgeText(entry) {
  const where = `${entry.theme}: ${entry.place}`;
  if (!(entry.looked > 0)) return [failure("not-measured", where, "no text was looked at")];
  const covered = (entry.covered ?? []).map((one) => failure("covered", where, `\u{201c}${one.name}\u{201d} lies under ${one.under}`));
  if (!(entry.pressable > 0)) covered.push(failure("not-measured", where, "no control was looked at"));
  return covered.concat((entry.texts ?? []).flatMap((text) => {
    const said = `\u{201c}${String(text.words).slice(0, 40)}\u{201d}${text.at ? ` (${text.at})` : ""}`;
    const need = text.large ? CONTRAST.large : CONTRAST.usual;
    return [
      text.size < SMALLEST_TEXT && failure("small-text", where, `${said} is ${text.size} px; nothing is smaller than ${SMALLEST_TEXT}`),
      text.contrast < need && failure("contrast", where, `${said} stands out ${text.contrast} to 1; it needs ${need}`),
    ].filter(Boolean);
  }));
}

// What a size shows, and that nothing has to be scrolled sideways.
export function judgeLayout(entry) {
  const where = `${by(entry.size)}${entry.page ? ", with a page open" : ""}`;
  const meant = LAYOUTS.find((one) => one.width === entry.size.width && one.height === entry.size.height && one.page === entry.page);
  if (!meant) return [failure("layout", where, "nothing is recorded for this size")];
  const failures = [];
  if (entry.list !== meant.list) failures.push(failure("layout", where, `the list is ${entry.list}, and it should be ${meant.list}`));
  if (entry.beside !== meant.beside) failures.push(failure("layout", where, meant.beside === null ? "a page is open, and none should be" : `the page is ${entry.beside === null ? "not there" : entry.beside ? "beside the chat" : "over the chat"}, and it should be ${meant.beside ? "beside it" : "over it"}`));
  if (entry.sideways !== false) failures.push(failure("sideways", where, "the page has to be scrolled sideways"));
  for (const cut of entry.cut ?? []) failures.push(failure("cut-off", where, `${cut} ends outside the window`));
  return failures;
}

// The controls a person needs at every size: there, inside the window (or
// brought inside by scrolling), and not lying under something else.
export function judgeControls(entry) {
  const where = `controls at ${by(entry.size)}${entry.page ? ", with a page open" : ""}`;
  if ((entry.controls ?? []).length === 0) return [failure("control", where, "no control was looked at")];
  return entry.controls.filter((control) => control.reachable !== true).map((control) => failure("control", where, `${control.name} cannot be used: ${control.why ?? "not reachable"}`));
}

// Anything the page complained about, or that ended the page.
export function judgeComplaints(complaints) {
  return (complaints ?? []).map((complaint) => failure("page-error", "the workspace's page", `${complaint.level}: ${complaint.message}`));
}

// Everything, from the finished report. This is the verdict; the functions
// above are also used on the way, so that a picture can be kept at the moment
// something is found.
export function judge(report) {
  const failures = [];
  for (const entry of report.sizes ?? []) failures.push(...judgeSize(entry));
  for (const theme of ["dark", "light"]) {
    const measured = report.themes?.[theme];
    if (!measured) {
      failures.push(failure("not-measured", theme, "the theme was not measured"));
      continue;
    }
    failures.push(...judgeColours(theme, measured.colours), ...judgeParts(theme, measured.parts));
    if (!(report.texts ?? []).some((entry) => entry.theme === theme)) failures.push(failure("not-measured", theme, "no text was looked at"));
  }
  for (const entry of report.texts ?? []) failures.push(...judgeText(entry));
  for (const meant of LAYOUTS) if (!(report.layouts ?? []).some((entry) => entry.size.width === meant.width && entry.size.height === meant.height && entry.page === meant.page)) failures.push(failure("not-measured", by(meant), `this size was not measured${meant.page ? " with a page open" : ""}`));
  for (const entry of report.layouts ?? []) failures.push(...judgeLayout(entry));
  if ((report.controls ?? []).length === 0) failures.push(failure("not-measured", "controls", "no control was looked at"));
  for (const entry of report.controls ?? []) failures.push(...judgeControls(entry));
  failures.push(...judgeComplaints(report.complaints));
  // Whatever went wrong on the way that is not a measurement: an exception, a time limit.
  for (const error of report.errors ?? []) failures.push(failure("error", error.where ?? "the check", error.message));
  return failures;
}

// The program's exit code: 0 only when nothing at all was found.
export const exitCodeFor = (failures) => (failures.length === 0 ? 0 : 1);
