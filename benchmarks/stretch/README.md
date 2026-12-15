# Stretcher benchmarks

`pnpm bench:stretch` (`src/dsp/stretch.bench.test.ts`). Issue #16, step 6a: the stretcher split into a plan
(`planStretch`) and an overlap-add (`synthesizeStretch`), so a deck can hold the source and the plan instead of the
stretched audio. "MB" is 10^6 bytes, "KB" 10^3.

Measured 2026-12-14 on Windows 11, i9-14900HX, Node 22.14.0. Node timings are a guide to the AudioWorklet's cost,
not a measurement of it: the worklet runs under a real-time thread in Chromium, and no listening was possible.

## What a plan weighs

One Int32 read position per 1,024-sample hop (the hop at 44.1 and 48 kHz), whatever the channel count.

| 10-minute record, stereo | ratio | plan | Float32 stretched (what a deck holds today) | Int16 source + scales + plan | plan time | whole `timeStretch` |
|---|---|---|---|---|---|---|
| 44.1 kHz | 0.9841 | 101.7 KB | 208.3 MB | 106.0 MB (106.4 MB with a scale per 256 frames, step 6b) | 0.51 s | 0.83 s |
| 48 kHz | 1.0159 | 114.3 KB | 234.1 MB | 115.4 MB (115.8 MB) | 0.59 s | 0.80 s |

The plan is about 0.1% of the audio. The Int16 source is about half of the Float32 stretched record: half for 16
bits, times 1/ratio for holding the unstretched source.

## What reading through it costs

Per output frame and channel, best of 3, rendering the whole 10 minutes:

| 10-minute record | Float32 source, 128-frame quanta | Int16 source, 128-frame quanta | Float32, 4 single taps | Int16, 4 single taps |
|---|---|---|---|---|
| 44.1 kHz | 4.6 ns | 4.4 ns | 85 ns | 131 ns |
| 48 kHz | 3.8 ns | 4.3 ns | 91 ns | 140 ns |

A stereo deck at 48 kHz rendered in 128-frame quanta is about 0.04% of one core; through `stretchedSample` at four
taps per frame (a cubic interpolator calling it per tap) about 1.3%. So a deck that needs fractional reads should
render a quantum (plus the interpolator's margin) with `synthesizeStretch` into a scratch buffer and interpolate
from that, not call `stretchedSample` per tap.

## Bit-exactness and Int16 on the reference crate

`SELECTOR_STRETCH_CRATE=<crate> pnpm bench:stretch`: the nine 10-minute records of `scripts/gen-fixture.mjs --long`,
decoded by ffmpeg at 48 kHz stereo, each stretched to 120 and to 132 BPM (126 would leave the 126 BPM records
verbatim). The reference is the pre-split stretcher kept verbatim in `src/dsp/testing/stretchReference.ts`.

| record | ratio | mismatching samples | Int16, a scale per 256 frames (worst second) | a scale per 1,024 frames (worst second) | one scale (worst second) |
|---|---|---|---|---|---|
| 01 MP3 320 | 1.0333 | 0 | 96.2 dB (89.5) | 94.6 dB (87.4) | 85.9 dB (71.3) |
| 01 MP3 320 | 0.9394 | 0 | 96.0 dB (88.8) | 94.4 dB (86.1) | 85.9 dB (70.6) |
| 02 MP3 V0 | 1.0417 | 0 | 95.9 dB (89.2) | 94.4 dB (86.2) | 85.3 dB (70.6) |
| 02 MP3 V0 | 0.9470 | 0 | 95.8 dB (88.4) | 94.2 dB (85.5) | 85.4 dB (70.4) |
| 03 M4A | 1.0500 | 0 | 95.9 dB (89.0) | 94.3 dB (86.7) | 85.5 dB (71.3) |
| 03 M4A | 0.9545 | 0 | 95.8 dB (88.8) | 94.2 dB (85.8) | 85.7 dB (70.7) |
| 04 FLAC 16 | 1.0583 | 0 | 95.7 dB (89.5) | 94.1 dB (86.7) | 85.2 dB (71.3) |
| 04 FLAC 16 | 0.9621 | 0 | 95.8 dB (89.5) | 94.1 dB (86.9) | 85.4 dB (70.8) |
| 05 FLAC 24 | 1.0667 | 0 | 95.9 dB (88.9) | 94.2 dB (86.3) | 85.7 dB (70.6) |
| 05 FLAC 24 | 0.9697 | 0 | 96.0 dB (89.1) | 94.3 dB (85.9) | 86.0 dB (70.5) |
| 06 Vorbis | 1.0333 | 0 | 95.8 dB (89.5) | 94.3 dB (86.7) | 85.9 dB (72.0) |
| 06 Vorbis | 0.9394 | 0 | 95.7 dB (89.0) | 94.2 dB (86.1) | 86.0 dB (71.6) |
| 07 Opus | 1.0500 | 0 | 96.0 dB (89.9) | 94.5 dB (87.0) | 85.9 dB (71.7) |
| 07 Opus | 0.9545 | 0 | 96.0 dB (89.7) | 94.4 dB (86.7) | 86.0 dB (71.1) |
| 08 WAV | 1.0583 | 0 | 95.7 dB (89.5) | 94.2 dB (86.3) | 85.5 dB (71.3) |
| 08 WAV | 0.9621 | 0 | 95.7 dB (89.2) | 94.1 dB (86.8) | 85.7 dB (71.1) |
| 09 AIFF | 1.0417 | 0 | 96.2 dB (89.8) | 94.5 dB (86.9) | 85.4 dB (71.0) |
| 09 AIFF | 0.9470 | 0 | 96.1 dB (88.8) | 94.4 dB (85.4) | 85.5 dB (70.3) |

- **Float32 source:** 0 mismatching samples in all 18 stretches (about a billion samples), compared as bit patterns.
- **Int16 source:** with a scale per 256 frames (what decks hold since #16 step 6b), 95.7–96.2 dB overall against
  the Float32 render and 88.4–89.9 dB in the worst second with music in it (mean power above −40 dBFS): both above
  the 88 dB gate of #16. With a scale per 1,024 frames (step 6a's choice, re-measured in the same run) the overall
  figure was 94.1–94.6 dB but the worst second 85.4–87.4 dB: a 1-second window of a quiet, peaky passage.
- **Why a scale per block:** with one scale for the whole record the rounding floor sits about 101 dB under the
  record's loudest peak everywhere, so the SNR is 101 dB less the crest factor: 85–86 dB on this crate, below the
  gate. A scale per block follows the envelope for 4 bytes per block: per 256 frames that is 0.4% of a stereo Int16
  copy (0.4 MB on a ten-minute record), and gains about 10 dB overall and 18 dB in the worst second over one scale.
