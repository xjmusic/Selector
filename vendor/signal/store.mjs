import { existsSync, mkdirSync, readFileSync, renameSync, rmdirSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * What the client keeps on the computer, and when it may (README §7.1).
 *
 * Two values:
 *
 *   state   the person's answer, the ledger, and the small counters the
 *           client paces itself by, as JSON
 *   spool   summaries waiting to be sent: length-prefixed, at most 32 of
 *           them and 8 KB, the oldest dropped first
 *
 * Storing on a device is what consent law is about, whatever is stored, so
 * the client writes nothing until the person has answered. The one thing
 * written on a "no" is the no itself, so the question is never asked again.
 *
 * A store is any object with these six methods, all of them synchronous: a
 * summary is a few dozen bytes, and a session's end must be on the disk
 * before the app is gone. The Java client's `SignalStore`.
 *
 *   open()                 read what was kept, once; throws when there is no storage to be had
 *   loadState()            the stored state, or an empty object
 *   saveState(state)
 *   loadSpool()            the summaries waiting, oldest first, as Uint8Arrays
 *   saveSpool(payloads)    write them, within the caps; returns what was kept
 *   erase()                take everything the client ever wrote off the computer
 */

export const MAX_PAYLOADS = 32;
export const MAX_BYTES = 8192;

/** What the caps keep of a list: the newest that fit. */
export function capped(payloads) {
  const kept = [...payloads];
  const size = () => kept.reduce((sum, payload) => sum + payload.length + 2, 0);
  while (kept.length > MAX_PAYLOADS || size() > MAX_BYTES) kept.shift();
  return kept;
}

/** A spool as one length-prefixed blob, as the Godot addon and the Java client write their file. */
export function pack(payloads) {
  const out = [];
  for (const payload of payloads) {
    out.push(payload.length & 0xff, (payload.length >> 8) & 0xff);
    for (const byte of payload) out.push(byte);
  }
  return Uint8Array.from(out);
}

export function unpack(blob) {
  const out = [];
  let at = 0;
  while (at + 2 <= blob.length) {
    const size = blob[at] | (blob[at + 1] << 8);
    if (size <= 0 || at + 2 + size > blob.length) break;
    out.push(Uint8Array.from(blob.subarray(at + 2, at + 2 + size)));
    at += 2 + size;
  }
  return out;
}

const plain = (value) => (value !== null && typeof value === 'object' && !Array.isArray(value) ? value : {});

/**
 * The store as two files in a folder of the app's own: `state.json` and
 * `spool.bin`. The folder is made at the first write, never before: a person
 * who never answers finds nothing on their disk.
 */
export class FolderStore {
  /** @param {string} folder a folder the app names, such as `<userData>/signal` */
  constructor(folder) {
    this.folder = String(folder);
  }

  get statePath() {
    return join(this.folder, 'state.json');
  }

  get spoolPath() {
    return join(this.folder, 'spool.bin');
  }

  open() {
    // Nothing to open: reads are of what is there, and writes make the folder.
  }

  loadState() {
    try {
      if (!isFile(this.statePath)) return {};
      return plain(JSON.parse(readFileSync(this.statePath, 'utf8')));
    } catch {
      return {};
    }
  }

  saveState(state) {
    this.#write(this.statePath, JSON.stringify(state));
  }

  loadSpool() {
    try {
      if (!isFile(this.spoolPath)) return [];
      return unpack(new Uint8Array(readFileSync(this.spoolPath)));
    } catch {
      return [];
    }
  }

  saveSpool(payloads) {
    const kept = capped(payloads);
    this.#write(this.spoolPath, pack(kept));
    return kept;
  }

  erase() {
    for (const file of [this.statePath, this.spoolPath, `${this.statePath}.partial`, `${this.spoolPath}.partial`]) {
      try {
        unlinkSync(file);
      } catch {
        // It was not there.
      }
    }
    try {
      rmdirSync(this.folder);
    } catch {
      // A folder with something else in it stays; the client's own files are gone.
    }
  }

  /** Written beside, then moved into place: a crash mid-write never leaves half a file. */
  #write(file, data) {
    try {
      mkdirSync(this.folder, { recursive: true });
      const partial = `${file}.partial`;
      writeFileSync(partial, data);
      renameSync(partial, file);
    } catch {
      // Failure is silent: the app is never slowed or stopped by it.
    }
  }
}

function isFile(path) {
  return existsSync(path) && statSync(path).isFile();
}

/** A store that lasts as long as the process: for tests. */
export class MemoryStore {
  #state = null;
  #spool = [];
  /** How many times anything was written: before an answer, it must stay 0. */
  writes = 0;

  open() {
  }

  loadState() {
    return this.#state === null ? {} : JSON.parse(this.#state);
  }

  saveState(state) {
    this.writes += 1;
    this.#state = JSON.stringify(state);
  }

  loadSpool() {
    return this.#spool.map((payload) => Uint8Array.from(payload));
  }

  saveSpool(payloads) {
    this.writes += 1;
    this.#spool = capped(payloads).map((payload) => Uint8Array.from(payload));
    return this.loadSpool();
  }

  erase() {
    this.#state = null;
    this.#spool = [];
  }

  /** Whether nothing at all is kept. */
  isEmpty() {
    return this.#state === null && this.#spool.length === 0;
  }
}
