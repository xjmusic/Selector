import { DEFAULT_MAX_VALUE, DEVICE_CLASSES, OUTCOMES, PLATFORMS } from './format.mjs';

/**
 * A catalog's wire section, indexed for the codec.
 *
 * The wire section (src/contracts/compile.mjs writes it; its SHA-256 prefix is
 * the digest) is everything a payload's bytes are read against:
 *
 *   { v, stream, channels[], languages[], traits[], nodes[],
 *     metrics: [{ id, name, type, labels?, bits?, scale?, max? }] }
 *
 * `languages[0]` is always "other". A histogram with `labels` is one histogram
 * per label. An index is built once per catalog object and kept.
 */

const indexes = new WeakMap();

export function indexOf(wire) {
  let index = indexes.get(wire);
  if (!index) {
    const metrics = new Map();
    for (const metric of wire.metrics) metrics.set(metric.id, metric);
    index = {
      metrics,
      channels: wire.channels.length,
      platforms: PLATFORMS.length,
      devices: DEVICE_CLASSES.length,
      languages: wire.languages.length,
      traitMask: 2 ** wire.traits.length - 1,
      nodes: wire.nodes.length,
    };
    indexes.set(wire, index);
  }
  return index;
}

/** How many labels a metric has: its declared ones, or the outcome classes. */
export function labelCount(metric) {
  if (metric.type === 'outcome') return OUTCOMES.length;
  return metric.labels ? metric.labels.length : 0;
}

/** The largest value one payload may carry in one cell of a metric. */
export function maxValue(metric) {
  return metric.max ?? DEFAULT_MAX_VALUE;
}

/** Every milestone bit a metric declares, as a mask. */
export function bitMask(metric) {
  return 2 ** metric.bits.length - 1;
}
