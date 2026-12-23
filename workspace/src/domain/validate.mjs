// Checks on what the page sends, done in the main process before anything is
// stored. The page is not trusted to have done them.
//
// Nothing is cut to make it fit. A text that is too long is refused, with the
// limit named, so that a message is never stored shorter than it was written.

export const LIMITS = {
  name: 120,
  title: 160,
  topic: 200,
  body: 100_000,
  notes: 2_000,
  label: 60,
  model: 80,
  duty: 100,
  roster: 20,
};

export class InputError extends Error {
  constructor(message, field = null) {
    super(message);
    this.name = "InputError";
    this.code = "invalid_input";
    this.field = field;
  }
}

const CONTROL = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g;
// Characters that change the direction text is drawn in, or cannot be seen.
// A name that looks like one thing and is another helps nobody.
const HIDDEN = /[\u{200b}-\u{200f}\u{202a}-\u{202e}\u{2060}-\u{2069}\u{feff}]/gu;

// One line: a name, a title, a label.
export function line(value, { field, max, required = true }) {
  if (value === undefined || value === null) value = "";
  if (typeof value !== "string") throw new InputError(`${field} must be text.`, field);
  const cleaned = value.replace(CONTROL, " ").replace(HIDDEN, "").replace(/\s+/g, " ").trim();
  if (cleaned.length > max) throw new InputError(`${field} is ${cleaned.length} characters long; the limit is ${max}.`, field);
  if (required && cleaned === "") throw new InputError(`${field} cannot be empty.`, field);
  return cleaned;
}

// Several lines: a message, a note. Line breaks and tabs are kept as written.
export function block(value, { field, max, required = true }) {
  if (value === undefined || value === null) value = "";
  if (typeof value !== "string") throw new InputError(`${field} must be text.`, field);
  const cleaned = value.replace(/\r\n?/g, "\n").replace(CONTROL, "");
  if (cleaned.length > max) throw new InputError(`${field} is ${cleaned.length} characters long; the limit is ${max}. Nothing was saved.`, field);
  if (required && cleaned.trim() === "") throw new InputError(`${field} cannot be empty.`, field);
  return cleaned;
}

export function oneOf(value, allowed, field) {
  if (!allowed.includes(value)) throw new InputError(`${field} must be one of: ${allowed.join(", ")}.`, field);
  return value;
}

export function flag(value, field) {
  if (typeof value !== "boolean") throw new InputError(`${field} must be yes or no.`, field);
  return value;
}

export function list(value, { field, max }) {
  if (!Array.isArray(value)) throw new InputError(`${field} must be a list.`, field);
  if (value.length > max) throw new InputError(`${field} holds ${value.length}; the limit is ${max}.`, field);
  return value;
}
