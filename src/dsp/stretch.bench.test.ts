/**
 * Benchmark of the stretcher split (#16, step 6a): what a plan weighs, what reading through it costs, and — on the
 * reference crate, when it is there — that the split is bit-exact on decoded records and how close Int16 comes.
 *
 *   pnpm bench:stretch                                   synthetic 10-minute records only
 *   SELECTOR_STRETCH_CRATE=<dir> pnpm bench:stretch      plus the crate written by `node scripts/gen-fixture.mjs <dir> --long`
 *
 * Skipped by `pnpm test` (it runs only in vitest's `bench` mode, which the script sets); it prints a Markdown report.
 * Timings are Node on whatever machine runs it: a guide to the worklet's cost, not a measurement of it (the worklet
 * runs a different JIT tier under a real-time thread). Results are recorded in benchmarks/stretch/README.md.
 */
import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { int16PcmBytes, int16Sources, quantizeToInt16 } from './pcm16'
import { planStretch, stretchedSample, synthesizeStretch, type StretchPlan, type StretchSource } from './stretch'
import { synthesizeDemoTrack } from './synth'
import { timeStretchReference } from './testing/stretchReference'

const QUANTUM = 128
const MB = (bytes: number): string => (bytes / 1e6).toFixed(1)

function render(plan: StretchPlan, source: StretchSource): Float32Array {
  const out = new Float32Array(plan.outLength)
  synthesizeStretch(plan, source, 0, plan.outLength, out)
  return out
}

function mismatches(a: Float32Array, b: Float32Array): number {
  if (a.length !== b.length) return Math.max(a.length, b.length)
  const x = new Uint32Array(a.buffer, a.byteOffset, a.length)
  const y = new Uint32Array(b.buffer, b.byteOffset, b.length)
  let count = 0
  for (let i = 0; i < x.length; i++) if (x[i] !== y[i]) count++
  return count
}

/** Overall SNR and the worst 1 s with music in it, of `test` against `reference`, over all channels. */
function snr(reference: Float32Array[], test: Float32Array[], sampleRate: number): { overall: number; worstSecond: number } {
  let signal = 0
  let error = 0
  let worstSecond = Infinity
  reference.forEach((ref, c) => {
    for (let from = 0; from < ref.length; from += sampleRate) {
      let s = 0
      let e = 0
      for (let j = from; j < Math.min(ref.length, from + sampleRate); j++) {
        s += ref[j] * ref[j]
        e += (test[c][j] - ref[j]) ** 2
      }
      signal += s
      error += e
      if (s / sampleRate > 1e-4) worstSecond = Math.min(worstSecond, e > 0 ? 10 * Math.log10(s / e) : Infinity)
    }
  })
  return { overall: error > 0 ? 10 * Math.log10(signal / error) : Infinity, worstSecond }
}

/** The old way: one Float32 scale for the whole record, for comparison with the per-block scales pcm16.ts uses. */
function globalInt16(channels: Float32Array[]): Float32Array[] {
  let peak = 0
  for (const ch of channels) for (let i = 0; i < ch.length; i++) peak = Math.max(peak, Math.abs(ch[i]))
  const scale = peak / 32767
  return channels.map((ch) => ch.map((v) => Math.round(v / scale) * scale))
}

/** ns per output frame (one channel) rendering the whole plan in 128-frame quanta, best of `runs`. */
function timeQuanta(plan: StretchPlan, source: StretchSource, runs: number): number {
  const block = new Float32Array(QUANTUM)
  let best = Infinity
  let sink = 0
  for (let r = 0; r < runs; r++) {
    const t0 = performance.now()
    for (let start = 0; start < plan.outLength; start += QUANTUM) {
      synthesizeStretch(plan, source, start, QUANTUM, block)
      sink += block[0]
    }
    best = Math.min(best, performance.now() - t0)
  }
  expect(Number.isFinite(sink)).toBe(true)
  return (best * 1e6) / plan.outLength
}

/** ns per output frame (one channel) reading 4 single taps per frame, as a cubic interpolator would. */
function timeTaps(plan: StretchPlan, source: StretchSource, frames: number, runs: number): number {
  let sink = 0
  let best = Infinity
  for (let r = 0; r < runs; r++) {
    const t0 = performance.now()
    for (let j = 0; j < frames; j++) {
      sink += stretchedSample(plan, source, j - 1) + stretchedSample(plan, source, j) + stretchedSample(plan, source, j + 1) + stretchedSample(plan, source, j + 2)
    }
    best = Math.min(best, performance.now() - t0)
  }
  expect(Number.isFinite(sink)).toBe(true)
  return (best * 1e6) / frames
}

describe.skipIf(import.meta.env.MODE !== 'bench')('stretcher split benchmark', () => {
  it('measures plan size, plan time and synthesis cost on 10-minute records', () => {
    const lines: string[] = []
    lines.push('| record | ratio | hop | plan | Float32 stretched (today) | Int16 source + scales + plan | plan time | timeStretch time |')
    lines.push('|---|---|---|---|---|---|---|---|')
    const cost: string[] = []
    cost.push('| record | Float32 source, 128-frame quanta | Int16 source, 128-frame quanta | Float32, 4 single taps per frame | Int16, 4 single taps per frame | stereo Int16: quanta / 4 taps, % of one core in real time |')
    cost.push('|---|---|---|---|---|---|')
    for (const [sampleRate, bpm] of [
      [44100, 124],
      [48000, 128],
    ]) {
      const ratio = bpm / 126
      const channels = synthesizeDemoTrack({ bpm, bars: Math.round((10 * bpm) / 4), keyTonic: 3, mode: 'minor', seed: bpm, sampleRate }).channels
      const seconds = channels[0].length / sampleRate
      let t0 = performance.now()
      const plan = planStretch(channels, sampleRate, ratio)
      const planMs = performance.now() - t0
      t0 = performance.now()
      timeStretchReference(channels, sampleRate, ratio)
      const stretchMs = performance.now() - t0
      const quantized = int16Sources(quantizeToInt16(channels))
      const name = `${(seconds / 60).toFixed(1)} min, ${sampleRate / 1000} kHz stereo`
      lines.push(
        `| ${name} | ${ratio.toFixed(4)} | ${plan.hop} | ${(plan.positions.byteLength / 1e3).toFixed(1)} KB | ${MB(plan.outLength * 8)} MB | ` +
          `${MB(int16PcmBytes(plan.inLength, 2) + plan.positions.byteLength)} MB | ${(planMs / 1000).toFixed(2)} s | ${(stretchMs / 1000).toFixed(2)} s |`,
      )
      const floatNs = timeQuanta(plan, channels[0], 3)
      const int16Ns = timeQuanta(plan, quantized[0], 3)
      const tapFrames = Math.min(plan.outLength, 30 * sampleRate)
      const floatTapNs = timeTaps(plan, channels[0], tapFrames, 3)
      const tapNs = timeTaps(plan, quantized[0], tapFrames, 3)
      const share = (ns: number): string => `${((100 * 2 * ns * sampleRate) / 1e9).toFixed(3)}%`
      cost.push(
        `| ${name} | ${floatNs.toFixed(2)} ns | ${int16Ns.toFixed(2)} ns | ${floatTapNs.toFixed(1)} ns | ${tapNs.toFixed(1)} ns | ${share(int16Ns)} / ${share(tapNs)} |`,
      )
    }
    console.info(
      `## Plan and memory (one deck window: the whole record)\n\n${lines.join('\n')}\n\n` +
        `## Synthesis cost per output frame, one channel (Node ${process.version}, best of 3)\n\n${cost.join('\n')}\n`,
    )
  }, 600_000)

  const crate = process.env.SELECTOR_STRETCH_CRATE
  it.skipIf(!crate || !existsSync(join(crate ?? '', 'truth.json')))('checks the split and Int16 on the reference crate', () => {
    const truth = JSON.parse(readFileSync(join(crate!, 'truth.json'), 'utf8')) as { tracks: { file: string; bpm: number }[] }
    const sampleRate = 48000 // the app decodes at the context rate; 48 kHz is the usual device rate
    const lines: string[] = []
    lines.push('| record | ratio | mismatching samples (split vs pre-split) | Int16 per-block SNR (worst second) | Int16 one-scale SNR (worst second) |')
    lines.push('|---|---|---|---|---|')
    let total = 0
    let worst = Infinity
    for (const track of truth.tracks) {
      const decoded = spawnSync('ffmpeg', ['-v', 'error', '-i', join(crate!, 'DJ Music', track.file), '-f', 'f32le', '-ac', '2', '-ar', String(sampleRate), '-'], {
        maxBuffer: 1 << 30,
      })
      expect(decoded.status).toBe(0)
      const bytes = decoded.stdout as Buffer
      const interleaved = new Float32Array(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength))
      const frames = interleaved.length / 2
      const channels = [new Float32Array(frames), new Float32Array(frames)]
      for (let i = 0; i < frames; i++) {
        channels[0][i] = interleaved[2 * i]
        channels[1][i] = interleaved[2 * i + 1]
      }
      // Two session tempos so every record is stretched both ways (126 would leave the 126 BPM records verbatim).
      for (const target of [120, 132]) {
        const ratio = track.bpm / target
        const reference = timeStretchReference(channels, sampleRate, ratio)
        const plan = planStretch(channels, sampleRate, ratio)
        const split = channels.map((ch) => render(plan, ch))
        const bad = split.reduce((sum, ch, c) => sum + mismatches(ch, reference[c]), 0)
        total += bad
        const int16 = int16Sources(quantizeToInt16(channels)).map((source) => render(plan, source))
        const blockSnr = snr(reference, int16, sampleRate)
        const oneScale = snr(reference, globalInt16(channels).map((ch) => render(plan, ch)), sampleRate)
        worst = Math.min(worst, blockSnr.overall)
        lines.push(
          `| ${track.file.replace(/^.*\//, '')} | ${ratio.toFixed(4)} | ${bad} | ${blockSnr.overall.toFixed(1)} dB (${blockSnr.worstSecond.toFixed(1)}) | ` +
            `${oneScale.overall.toFixed(1)} dB (${oneScale.worstSecond.toFixed(1)}) |`,
        )
      }
    }
    console.info(`## Reference crate, decoded by ffmpeg at ${sampleRate / 1000} kHz\n\n${lines.join('\n')}\n`)
    expect(total).toBe(0)
    expect(worst).toBeGreaterThanOrEqual(88)
  }, 1_800_000)
})
