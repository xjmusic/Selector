import { HISTOGRAM_BUCKETS } from './format.mjs';

/**
 * The one histogram scheme (README §2.1): sixteen fixed log buckets, base √2.
 *
 *   bucket b holds   scale·√2^b  ≤  v  <  scale·√2^(b+1)
 *   bucket 0 also holds everything below it; bucket 15 everything above.
 *
 * `scale` is the metric's own, declared in its catalog and immutable: 1 for
 * frame rates and day gaps (60 fps is bucket 11), larger where sixteen
 * half-octaves from 1 would end too soon (a session's length, at 30, runs
 * from under 42 s to over 90 min).
 *
 * The bucket is found without a logarithm or a square root, so GDScript, Dart
 * (on the web too, where an int is a double) and JavaScript agree on every
 * boundary:  v ≥ scale·√2^b  ⟺  v² ≥ scale²·2^b.  Values are capped at a
 * million first, which keeps v² exact in 53 bits.
 */

export const BUCKET_VALUE_CAP = 1_000_000;
/** The largest scale a catalog may declare: scale²·2^15 stays exact in 53 bits. */
export const BUCKET_SCALE_CAP = 100_000;

export function bucketOf(value, scale = 1) {
  const v = Math.min(Math.max(Math.floor(value), 0), BUCKET_VALUE_CAP);
  const squared = v * v;
  let edge = scale * scale * 2;
  let bucket = 0;
  while (bucket < HISTOGRAM_BUCKETS - 1 && squared >= edge) {
    bucket += 1;
    edge *= 2;
  }
  return bucket;
}

/** The lower edge of a bucket, for a reader: bucket 0's is 0. */
export function bucketFloor(bucket, scale = 1) {
  return bucket <= 0 ? 0 : scale * Math.SQRT2 ** bucket;
}

/** A value that stands for a bucket when a median or a mean is read from a histogram: its geometric middle. */
export function bucketMiddle(bucket, scale = 1) {
  if (bucket <= 0) return scale * 0.75;
  return scale * Math.SQRT2 ** (bucket + 0.5);
}

/**
 * Install-age buckets, the grain FUNNEL and EXIT rows are kept at. The server
 * derives the bucket from the exact age the header carries.
 */
export const AGE_BUCKETS = Object.freeze([
  { key: 'd0', from: 0, to: 0 },
  { key: 'd1', from: 1, to: 1 },
  { key: 'd2_3', from: 2, to: 3 },
  { key: 'd4_7', from: 4, to: 7 },
  { key: 'd8_14', from: 8, to: 14 },
  { key: 'd15_30', from: 15, to: 30 },
  { key: 'd31', from: 31, to: Infinity },
]);

export function ageBucket(age) {
  for (let i = 0; i < AGE_BUCKETS.length; i += 1) {
    if (age <= AGE_BUCKETS[i].to) return i;
  }
  return AGE_BUCKETS.length - 1;
}
