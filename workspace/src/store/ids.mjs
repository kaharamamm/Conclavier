// Ids for the workspace's records: a short prefix that says what the thing is,
// and twelve random characters. They are made on this computer and mean
// nothing outside it.

import { randomBytes } from "node:crypto";

export const newId = (prefix) => `${prefix}_${randomBytes(9).toString("base64url")}`;

const SHAPE = /^[a-z]{2,5}_[A-Za-z0-9_-]{12}$/;

export const isId = (value, prefix) => typeof value === "string" && SHAPE.test(value) && (prefix === undefined || value.startsWith(`${prefix}_`));
