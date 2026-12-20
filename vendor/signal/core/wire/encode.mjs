import { indexOf } from './catalog-index.mjs';
import { DIGEST_BYTES, FLAG, FLAG_MASK, MAGIC, MAX_INSTALL_AGE, NONCE_BYTES, fromHex } from './format.mjs';
import { writeVarint } from './varint.mjs';

/**
 * A summary as bytes.
 *
 * A summary is what one payload says, with the names taken out:
 *
 *   { flags, digest, nonce, day, age, channel, platform, device, lang, traits,
 *     records: [{ id, … }] }
 *
 * and a record's body is its metric's type:
 *
 *   counter           { id, value }
 *   labeled_counter   { id, entries: [[label, value], …] }
 *   histogram         { id, entries: [[bucket, count], …] }
 *                     with labels: [[label, bucket, count], …]
 *   milestone         { id, bits }            newly reached bits, as a number
 *   path              { id, entries: [[from, to, count], …] }
 *   exit_node         { id, node }
 *   return_node       { id, node }
 *   outcome           { id, entries: [[class, count], …] }
 *
 * The encoding is canonical: records ascend by metric id, entries ascend by
 * their keys, and nothing that is zero is written. Two implementations given
 * the same summary write the same bytes, which is what the golden fixtures
 * check. The decoder (decode.mjs) refuses anything that is not canonical.
 *
 * This is the reference encoder. It trusts its caller to have aggregated
 * within the catalog's bounds; the decoder is the one that checks.
 */
export function encodeSummary(wire, summary) {
  const { metrics } = indexOf(wire);
  const out = [MAGIC, summary.flags & FLAG_MASK & ~FLAG.DEFLATE];
  pushHex(out, summary.digest, DIGEST_BYTES, 'digest');
  pushHex(out, summary.nonce, NONCE_BYTES, 'nonce');
  writeVarint(out, summary.day);
  writeVarint(out, Math.min(summary.age, MAX_INSTALL_AGE));
  out.push(summary.channel & 0xff, summary.platform & 0xff, summary.device & 0xff, summary.lang & 0xff, summary.traits & 0xff);

  const records = [...summary.records].sort((a, b) => a.id - b.id);
  for (const record of records) {
    const metric = metrics.get(record.id);
    if (!metric) throw new RangeError(`metric ${record.id} is not in the catalog`);
    const body = [];
    if (!encodeBody(body, metric, record)) continue;
    writeVarint(out, record.id);
    out.push(...body);
  }
  return Uint8Array.from(out);
}

function pushHex(out, hex, bytes, what) {
  const raw = fromHex(hex);
  if (raw.length !== bytes) throw new RangeError(`the ${what} is ${bytes} bytes`);
  out.push(...raw);
}

/** Write one record's body. False when there is nothing to say, so the record is left out. */
function encodeBody(out, metric, record) {
  switch (metric.type) {
    case 'counter':
      if (!(record.value > 0)) return false;
      writeVarint(out, record.value);
      return true;
    case 'milestone':
      if (!(record.bits > 0)) return false;
      writeVarint(out, record.bits);
      return true;
    case 'exit_node':
    case 'return_node':
      writeVarint(out, record.node);
      return true;
    case 'labeled_counter':
    case 'outcome':
      return encodeEntries(out, record.entries, 2);
    case 'histogram':
      return encodeEntries(out, record.entries, metric.labels ? 3 : 2);
    case 'path':
      return encodeEntries(out, record.entries, 3);
    default:
      throw new RangeError(`metric ${metric.id} has no wire type: ${metric.type}`);
  }
}

/** Entries are tuples whose last number is a count: sorted by the keys before it, zeros dropped. */
function encodeEntries(out, entries, width) {
  const kept = (entries ?? []).filter((entry) => entry[width - 1] > 0).sort(compareTuples);
  if (kept.length === 0) return false;
  writeVarint(out, kept.length);
  for (const entry of kept) {
    for (let i = 0; i < width; i += 1) writeVarint(out, entry[i]);
  }
  return true;
}

export function compareTuples(a, b) {
  for (let i = 0; i < a.length - 1; i += 1) {
    if (a[i] !== b[i]) return a[i] - b[i];
  }
  return 0;
}
