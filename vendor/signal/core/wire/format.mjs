/**
 * Wire protocol v1: the constants every implementation shares (README §8).
 *
 *   0xA1 | flags | 8B catalog digest | 8B nonce
 *   varint local day (since 2026-01-01) | varint install age
 *   5B dims: channel, platform, device, lang, traits
 *   records: varint metric_id + type-specific body, in ascending metric id
 *
 * The catalog digest stands in for field names and type tags: a record's body
 * is read by looking its metric up in the catalog the digest names, so the
 * bytes carry nothing but numbers. The same constants are generated into the
 * Godot addon and the Dart package (src/contracts/gen-*.mjs), and the golden
 * fixtures (fixtures/) hold all three implementations to the same bytes.
 */

/** The first byte of every summary. */
export const MAGIC = 0xa1;

/** The wire format's own version, carried by the catalog (`wire.v`), never by the payload. */
export const WIRE_VERSION = 1;

/** Header flags, one bit each. */
export const FLAG = Object.freeze({
  /** The install's first payload for this local day: Σ is DAU. */
  FIRST_TODAY: 1 << 0,
  /** Its first for this ISO week: Σ is WAU. */
  FIRST_WEEK: 1 << 1,
  /** Its first for this calendar month: Σ is MAU. */
  FIRST_MONTH: 1 << 2,
  /** Its first ever: Σ is new players. */
  NEW_INSTALL: 1 << 3,
  /** Tier B: an A.P.E.S. token rides beside the payload. Reserved (P6). */
  IDENTIFIED: 1 << 4,
  /** The records section is raw-deflated (only ever above 512 bytes). */
  DEFLATE: 1 << 5,
  /** Tier B: a lifetime ledger sent once at link time. Reserved (P6). */
  BACKFILL: 1 << 6,
});

/** Every flag bit a v1 payload may set. */
export const FLAG_MASK = 0x7f;

/** Day 0 of the wire's calendar, as a UTC instant. A local day is whole days since it. */
export const EPOCH_MS = Date.UTC(2026, 0, 1);
export const DAY_MS = 86_400_000;

export const DIGEST_BYTES = 8;
export const NONCE_BYTES = 8;
/** Magic, flags, digest and nonce: what precedes the two varints. */
export const FIXED_HEADER_BYTES = 2 + DIGEST_BYTES + NONCE_BYTES;
export const DIM_BYTES = 5;

/** POST /v1/s refuses anything longer (413). */
export const MAX_PAYLOAD_BYTES = 1024;
/** What a deflated records section may inflate to. */
export const MAX_INFLATED_BYTES = 8192;
/** Below this a payload is never compressed: gzip's framing loses on ~60-byte bodies. */
export const DEFLATE_ABOVE_BYTES = 512;

/** Install age is capped on the device: day 400 and every day after it is 400. */
export const MAX_INSTALL_AGE = 400;
/** A value no counter may exceed in one payload unless its metric says otherwise. */
export const DEFAULT_MAX_VALUE = 100_000;
export const HISTOGRAM_BUCKETS = 16;

/** The platform byte. Append-only: a number is never reused. */
export const PLATFORMS = Object.freeze(['unknown', 'windows', 'macos', 'linux', 'android', 'ios', 'web']);

/** The device-class byte: four tiers, derived on the device from cores and memory, never from a model or GPU string. */
export const DEVICE_CLASSES = Object.freeze(['low', 'mid', 'high', 'ultra']);

/** The session classes of an `outcome` metric (README §3.2). */
export const OUTCOMES = Object.freeze(['bounced', 'explored', 'played', 'deep', 'stuck']);

/** Metric types, as catalogs name them. */
export const TYPES = Object.freeze([
  'counter', 'labeled_counter', 'histogram', 'milestone', 'path', 'exit_node', 'return_node', 'outcome',
]);

/**
 * Something wrong with a payload, as the ingest answers it (README §8.4):
 * 400 malformed, 413 too long, 422 unknown or out of range (the client drops it).
 */
export class WireError extends Error {
  /**
   * @param {number} status
   * @param {string} code a stable word for logs and tests: never the payload itself
   * @param {string} message
   */
  constructor(status, code, message) {
    super(message);
    this.name = 'WireError';
    this.status = status;
    this.code = code;
  }
}

export function malformed(code, message) {
  return new WireError(400, code, message);
}

export function outOfRange(code, message) {
  return new WireError(422, code, message);
}

const HEX = /^[0-9a-f]+$/;

/** Bytes as lower-case hex. */
export function toHex(bytes) {
  let out = '';
  for (const byte of bytes) out += byte.toString(16).padStart(2, '0');
  return out;
}

/** Lower-case hex as bytes; throws on anything else. */
export function fromHex(hex) {
  const text = String(hex).toLowerCase().replace(/\s+/g, '');
  if (text.length % 2 !== 0 || (text.length > 0 && !HEX.test(text))) throw new TypeError('not hex');
  const out = new Uint8Array(text.length / 2);
  for (let i = 0; i < out.length; i += 1) out[i] = parseInt(text.slice(i * 2, i * 2 + 2), 16);
  return out;
}

/** The wire's day number for a UTC calendar date `YYYY-MM-DD`. */
export function dayOfDate(date) {
  const ms = Date.parse(`${date}T00:00:00Z`);
  if (Number.isNaN(ms)) throw new TypeError(`not a date: ${date}`);
  return Math.round((ms - EPOCH_MS) / DAY_MS);
}

/** The calendar date `YYYY-MM-DD` of a wire day number. */
export function dateOfDay(day) {
  return new Date(EPOCH_MS + day * DAY_MS).toISOString().slice(0, 10);
}

/**
 * The ISO-8601 week a wire day falls in, as `2026-W47`. Weeks start on Monday,
 * and week 1 is the one with the year's first Thursday. The SDKs compute the
 * same key to decide `first_week`; the console groups WAU by it.
 */
export function isoWeekOfDay(day) {
  // 2026-01-01 is a Thursday: weekday 3 with Monday as 0.
  const weekday = (((day + 3) % 7) + 7) % 7;
  // The Thursday of this day's week decides the week's year.
  const thursday = new Date(EPOCH_MS + (day - weekday + 3) * DAY_MS);
  const year = thursday.getUTCFullYear();
  const jan1 = Math.round((Date.UTC(year, 0, 1) - EPOCH_MS) / DAY_MS);
  const week = Math.floor((day - weekday + 3 - jan1) / 7) + 1;
  return `${year}-W${String(week).padStart(2, '0')}`;
}

/** The calendar month a wire day falls in, as `2026-11`. */
export function monthOfDay(day) {
  return dateOfDay(day).slice(0, 7);
}
