// Several files of the person's folder put to other content at once: all of
// them, or none (H8, D349). It is the one way a file that is there is replaced
// or taken out, for what an AI's copy puts in, for undo and for a version the
// person picks.
//
//   - Each move says what is there (`from`) and what is to be there (`to`), by
//     SHA-256, or null for no file. New content is written beside its place
//     first and read again, so that what is put in is what was meant.
//   - What is there is renamed, never written over, and read under its new
//     name: a file somebody saved a moment before is seen, and comes back.
//   - A new file is put only where none is.
//   - What was done to the records is written in the same transaction that
//     says the files are done. A swap the app was closed on is therefore gone
//     through to its end at the next start, or taken back whole.
//   - Nothing is thrown away before that, and then only what this app has a
//     copy of. The rest goes to Windows' Recycle Bin, and what cannot go there
//     stays in the folder.

import { copyFile, link, lstat, mkdir, rename, rm, utimes } from "node:fs/promises";
import { randomBytes } from "node:crypto";
import { basename, dirname } from "node:path";
import { newId } from "../store/ids.mjs";
import { parse } from "../store/records.mjs";
import { onDisk, plainParents, shaOf, takeOut } from "./store.mjs";

const STAGING = 0;
const MOVING = 1;
const DONE = 2;
const RETURNING = 3;
// How long the Recycle Bin may take for one file.
const BIN_MS = 20_000;

const infoOf = (path) => lstat(path, { bigint: true }).catch((error) => {
  if (error?.code === "ENOENT" || error?.code === "ENOTDIR") return null;
  throw error;
});

// Puts a finished file in a place where none is: never over one that came
// there in the meantime. False where one did.
export async function placeNew(part, path) {
  try {
    await link(part, path);
  } catch (error) {
    if (error?.code === "EEXIST") return false;
    // A disk without links (exFAT, a stick): looked at, and renamed.
    if ((await infoOf(path)) !== null) return false;
    await rename(part, path);
    return true;
  }
  await rm(part, { force: true });
  return true;
}

// Content put at a path of the folder that is free, whole or not at all.
export async function putFile(root, rel, from) {
  if (!(await plainParents(root, rel))) throw new Error(`${rel} leads outside its folder.`);
  const path = onDisk(root, rel);
  await mkdir(dirname(path), { recursive: true });
  const part = onDisk(root, partName(rel));
  try {
    await copyFile(from, part);
    const now = new Date();
    await utimes(part, now, now).catch(() => {});
    if (!(await placeNew(part, path))) throw Object.assign(new Error(`${rel} is there already.`), { code: "EEXIST" });
  } catch (error) {
    await rm(part, { force: true }).catch(() => {});
    throw error;
  }
}
// Left out of every list, and beside its place: the same disk, one rename away.
const partName = (rel) => [...rel.split("/").slice(0, -1), `.conclavier-${randomBytes(6).toString("hex")}.part`].join("/");

// `db` holds what is under way (folder_swaps), `contents` what this app has a
// copy of, `trash` is the Recycle Bin, `unsettled` is told when one is left to mend, `nameBeside(folder, path, more, bin)`
// a free name beside a path for what is taken out.
export function createSwaps({ db, records, contents, trash = null, nameBeside, unsettled = () => {}, log = () => {} }) {
  const step = (row, state) => {
    db.run("UPDATE folder_swaps SET state = ? WHERE id = ?", state, row.id);
    row.state = state;
  };
  const toBin = (path) => {
    let timer;
    const late = new Promise((_, no) => {
      timer = setTimeout(() => no(new Error("the Recycle Bin did not answer")), BIN_MS);
    });
    return Promise.race([trash(path), late]).finally(() => clearTimeout(timer));
  };
  // Everything back as it was, in two passes: what was put in is taken out,
  // then what was there gets its name again. Told from the disk, so that it
  // can be done again: a prepared file that is gone was put in its place. Once
  // the first pass is through, it is never made again: what is at a path then
  // is somebody's. While a row is left, nothing else is changed in the place.
  async function takeBack(folder, row, moves) {
    let whole = true;
    const keep = (error, path) => {
      whole = false;
      log(`a file could not be put back at ${basename(path)}: ${error?.code ?? error?.message ?? error}`);
    };
    if (row.state === MOVING) {
      for (const move of [...moves].reverse()) {
        if (move.to === null) continue;
        try {
          const [part, there] = [await infoOf(onDisk(folder, move.part)), await infoOf(onDisk(folder, move.path))];
          if (there === null || (part !== null && part.ino !== there.ino)) continue;
          // Written by somebody since: it is theirs now, and stays.
          if ((await shaOf(onDisk(folder, move.path))) === move.to) await takeOut(folder, move.path);
        } catch (error) {
          keep(error, move.path);
        }
      }
      if (whole) step(row, RETURNING);
    }
    if (row.state !== STAGING) {
      for (const move of [...moves].reverse()) {
        if (move.at === null) continue;
        try {
          if ((await infoOf(onDisk(folder, move.at))) === null) continue;
          if ((await infoOf(onDisk(folder, move.path))) === null) {
            await mkdir(dirname(onDisk(folder, move.path)), { recursive: true });
            await rename(onDisk(folder, move.at), onDisk(folder, move.path));
          }
        } catch (error) {
          keep(error, move.path);
        }
      }
    }
    if (row.state !== MOVING) for (const move of moves) if (move.to !== null) await takeOut(folder, move.part).catch((error) => keep(error, move.part));
    if (whole) db.run("DELETE FROM folder_swaps WHERE id = ?", row.id);
    else unsettled();
    return whole;
  }

  // What was taken out, once everything is in place and on record.
  async function discard(folder, row, moves) {
    const put = new Set(moves.map((move) => move.to));
    for (const move of moves) {
      if (move.at === null) continue;
      try {
        const path = onDisk(folder, move.at);
        if ((await infoOf(path)) === null) continue;
        const known = put.has(move.from) || (await contents.has(move.from));
        // A program that had it open may have written in it after all.
        const same = (await shaOf(path)) === move.from;
        if (trash && (row.bin || !known || !same)) {
          await toBin(path);
          await takeOut(folder, move.at);
        } else if (known && same) await takeOut(folder, move.at);
      } catch (error) {
        log(`a file that was taken out stays beside as ${basename(move.at)}: ${error?.code ?? "unknown"}`);
      }
    }
    db.run("DELETE FROM folder_swaps WHERE id = ?", row.id);
  }

  // `commit` writes the records, in the transaction that says the files are
  // done. `bin`: what is taken out goes to the Recycle Bin even where this app
  // has a copy. Answers { ok }, or the path that stopped it: `held` by another
  // program, `changed` since the moves were worked out, or with a `source`
  // that is not what it was; or `unsettled` where not all of it could be
  // put back at once, which mendAll does.
  async function swap(placeId, folder, moves, commit, { bin = false } = {}) {
    if (moves.length === 0) {
      records.tx(commit);
      return { ok: true };
    }
    const names = moves.filter((move) => move.to !== null).map((move) => move.path);
    const list = moves.map(({ path, from, to }) => {
      const at = from === null ? null : nameBeside(folder, path, names, bin);
      if (at !== null) names.push(at);
      return { path, from, to, at, part: to === null ? null : partName(path) };
    });
    const row = { id: newId("fsw"), state: STAGING, bin: bin ? 1 : 0 };
    db.run("INSERT INTO folder_swaps (id, place_id, folder, moves_json, bin, state, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)", row.id, placeId, folder, JSON.stringify(list), row.bin, row.state, records.iso());
    let stopped = null;
    try {
      for (const [n, move] of list.entries()) {
        if (move.to === null) continue;
        if (!(await plainParents(folder, move.path))) throw new Error(`${move.path} leads outside its folder.`);
        const part = onDisk(folder, move.part);
        await mkdir(dirname(part), { recursive: true });
        await copyFile(moves[n].source ?? contents.placeOf(move.to), part);
        const now = new Date();
        await utimes(part, now, now).catch(() => {});
        if ((await shaOf(part)) !== move.to) {
          // What was to be put in is not what it was when it was looked at.
          stopped = { ok: false, code: "source", path: move.path };
          break;
        }
      }
      if (!stopped) step(row, MOVING);
      for (const move of stopped ? [] : list) {
        if (move.from === null) continue;
        if (!(await plainParents(folder, move.path))) throw new Error(`${move.path} leads outside its folder.`);
        try {
          await rename(onDisk(folder, move.path), onDisk(folder, move.at));
          if ((await shaOf(onDisk(folder, move.at))) !== move.from) stopped = { ok: false, code: "changed", path: move.path };
        } catch (error) {
          stopped = { ok: false, code: error?.code === "ENOENT" ? "changed" : "held", path: move.path };
        }
        if (stopped) break;
      }
      for (const move of stopped ? [] : list) {
        if (move.to === null) continue;
        if (!(await plainParents(folder, move.path))) throw new Error(`${move.path} leads outside its folder.`);
        await mkdir(dirname(onDisk(folder, move.path)), { recursive: true });
        if (await placeNew(onDisk(folder, move.part), onDisk(folder, move.path))) continue;
        stopped = { ok: false, code: "changed", path: move.path };
        break;
      }
      if (!stopped) {
        records.tx(() => {
          commit();
          db.run("UPDATE folder_swaps SET state = ? WHERE id = ?", DONE, row.id);
        });
        row.state = DONE;
      }
    } catch (error) {
      await takeBack(folder, row, list);
      throw error;
    }
    if (stopped) return (await takeBack(folder, row, list)) ? stopped : { ...stopped, code: "unsettled" };
    await discard(folder, row, list);
    return { ok: true };
  }

  // One the app was closed on, or that could not be taken back whole.
  async function mend(row, folder) {
    const moves = parse(row.moves_json, []);
    if (row.state === DONE) await discard(folder, row, moves);
    else await takeBack(folder, row, moves);
  }

  // The places with one that has not ended. Asked for again, one by one, where
  // the place is held: one that was only under way has ended by then.
  const placesLeft = () => db.all("SELECT DISTINCT place_id, folder FROM folder_swaps");
  async function mendAll(placeId, folder) {
    const paths = [];
    for (const row of db.all("SELECT * FROM folder_swaps WHERE place_id = ? ORDER BY created_at DESC, rowid DESC", placeId)) {
      for (const move of parse(row.moves_json, [])) paths.push(...[move.path, move.at].filter(Boolean).map((path) => ({ path })));
      await mend(row, folder);
    }
    return { whole: db.get("SELECT 1 AS n FROM folder_swaps WHERE place_id = ?", placeId) === undefined, paths };
  }

  return { swap, mendAll, placesLeft };
}
