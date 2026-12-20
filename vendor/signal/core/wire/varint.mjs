import { malformed } from './format.mjs';

/**
 * Unsigned LEB128, at most five bytes: every number on the wire is a
 * non-negative integer below 2^32. Seven bits a byte, low bits first, the top
 * bit set on every byte but the last.
 */

export const MAX_VARINT = 0xffffffff;

/** Append `value` to `out` (an array of bytes). */
export function writeVarint(out, value) {
  if (!Number.isInteger(value) || value < 0 || value > MAX_VARINT) {
    throw new RangeError(`not a varint: ${value}`);
  }
  let rest = value;
  while (rest >= 0x80) {
    out.push((rest % 0x80) | 0x80);
    rest = Math.floor(rest / 0x80);
  }
  out.push(rest);
}

/** How many bytes `value` takes. */
export function varintSize(value) {
  let size = 1;
  let rest = value;
  while (rest >= 0x80) {
    size += 1;
    rest = Math.floor(rest / 0x80);
  }
  return size;
}

/**
 * Read one varint at `pos`. Returns `[value, nextPos]`; throws a 400
 * `WireError` when the bytes end mid-number or the number passes 2^32.
 */
export function readVarint(bytes, pos) {
  let value = 0;
  let scale = 1;
  for (let i = 0; i < 5; i += 1) {
    if (pos + i >= bytes.length) throw malformed('TRUNCATED', 'the payload ends inside a number');
    const byte = bytes[pos + i];
    value += (byte & 0x7f) * scale;
    if ((byte & 0x80) === 0) {
      if (value > MAX_VARINT) throw malformed('VARINT_RANGE', 'a number passes 2^32');
      return [value, pos + i + 1];
    }
    scale *= 0x80;
  }
  throw malformed('VARINT_LENGTH', 'a number runs past five bytes');
}
