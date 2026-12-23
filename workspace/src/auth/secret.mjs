// A value that must not be read by accident: a token, a code, a verifier.
//
// It is held in a private field, so nothing that walks an object finds it:
// not JSON, not a log line, not the copy Electron makes of what an action
// returns to the page. Each of those sees the word "[secret]" or nothing.
// The value is read in one way only, by calling reveal(), which is done
// where it is handed to the provider it belongs to and nowhere else.

import { inspect } from "node:util";

const SHOWN = "[secret]";

export class Secret {
  #value;

  constructor(value) {
    if (typeof value !== "string" || value === "") throw new Error("A secret is a text that is not empty.");
    this.#value = value;
    Object.freeze(this);
  }

  reveal() {
    return this.#value;
  }

  toString() {
    return SHOWN;
  }

  toJSON() {
    return SHOWN;
  }

  [inspect.custom]() {
    return SHOWN;
  }

  get [Symbol.toStringTag]() {
    return "Secret";
  }
}

export const secret = (value) => (value instanceof Secret ? value : new Secret(value));
export const isSecret = (value) => value instanceof Secret;
