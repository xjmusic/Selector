/**
 * Smoke checks of the audio engine, run inside the built app by `pnpm smoke`.
 * They prove, on numbers rather than by ear, that the worker and the worklet
 * load from the production files and that a planned transition comes out of
 * the engine the way README 9 demands.
 */
import { SessionPlanner } from '@core/session'
import { playabilityOf } from '@core/structure'
import { primeDropMasterBeat } from '@core/timeline'
import { isolateBand } from '@dsp/filters'
import { detectTransients } from '@dsp/stretch'
import { seededRandom } from '@dsp/util'
import { analysisKeyFor } from '@shared/grid'
import { BANDS, DEFAULT_SETTINGS } from '@shared/types'
import type { Play, Playlist, RecordAnalysis, SelectorRecord } from '@shared/types'
import { getAnalysisCached, loadWaveform, useAnalysis } from '../audio/analysisService'
import { DEMO_ARTIST, createDemoRecords, type DemoProgress, type DemoSpec } from '../audio/demo'
import { getDspClient } from '../audio/dspClient'
import type { SynthResult } from '../audio/dspProtocol'
import { registerSmokeCheck, smokeAssert } from '../smoke'
import { statusOf, useLibrary } from '../state/library'
import { loadDeckWorklet } from './deckChannel'
import { DECK_PROCESSOR_NAME, type DeckCommand, type DeckReport } from './deckProtocol'
import { GainAutomation, moveAutomationPoints } from './automation'
import { ECHO_BEATS, buildDeckGraph, filterFrequencies } from './graph'
import { MixEngine, type MixEngineEvent } from './MixEngine'
import { renderMixOffline } from './offline'

const rmsOf = (signal: Float32Array, from = 0, to = signal.length): number => {
  const a = Math.max(0, from)
  const b = Math.min(signal.length, to)
  if (b <= a) return 0
  let sum = 0
  for (let i = a; i < b; i++) sum += signal[i] * signal[i]
  return Math.sqrt(sum / (b - a))
}

const peakOf = (signal: Float32Array): number => {
  let top = 0
  for (let i = 0; i < signal.length; i++) {
    const v = Math.abs(signal[i])
    if (v > top) top = v
  }
  return top
}

const allFinite = (signal: Float32Array): boolean => {
  for (let i = 0; i < signal.length; i++) if (!Number.isFinite(signal[i])) return false
  return true
}

declare global {
  interface Window {
    /** Measurements taken by the engine smoke checks, for anyone who wants the numbers behind a pass. */
    __selectorEngineSmoke?: Record<string, unknown>
  }
}

function note(check: string, values: Record<string, unknown>): void {
  window.__selectorEngineSmoke = { ...window.__selectorEngineSmoke, [check]: values }
  // Also on the console, which the smoke runner echoes: the numbers behind a pass are worth a line in the log.
  console.info(`[engine-smoke] ${check} ${JSON.stringify(values)}`)
}

const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

const db = (linear: number): string => (linear > 0 ? `${(20 * Math.log10(linear)).toFixed(1)} dB` : '-inf dB')

registerSmokeCheck(
  'dsp-worker',
  async () => {
    const dsp = getDspClient()
    const track = await dsp.synth({ bpm: 122, bars: 8, keyTonic: 9, mode: 'minor', seed: 11 })
    smokeAssert(track.channels.length === 2 && track.channels[0].length > 0, 'the worker synthesized no audio')
    const length = track.channels[0].length
    const ratio = 122 / 126
    let lastProgress = 0
    const stretched = await dsp.stretch({ channels: track.channels, sampleRate: track.sampleRate, ratio }, { onProgress: (f) => (lastProgress = f) })
    smokeAssert(stretched.length === 2, `the stretch returned ${stretched.length} channels`)
    smokeAssert(stretched[0].length === Math.round(length * ratio), `stretched length ${stretched[0].length}, expected exactly ${Math.round(length * ratio)}`)
    smokeAssert(allFinite(stretched[0]) && rmsOf(stretched[0]) > 0.01, 'the stretched clip is silent or not finite')
    smokeAssert(lastProgress > 0, 'the worker reported no progress')
    // The input went to the worker as a transferable: proof that audio is moved, not copied.
    smokeAssert(track.channels[0].length === 0, 'the stretch input was copied instead of transferred')
    note('dsp-worker', { inputFrames: length, outputFrames: stretched[0].length, ratio })
  },
  30000,
)

registerSmokeCheck(
  'worklet',
  async () => {
    const sampleRate = 48000
    const context = new OfflineAudioContext(2, sampleRate / 2, sampleRate)
    await loadDeckWorklet(context)
    const node = new AudioWorkletNode(context, DECK_PROCESSOR_NAME, { numberOfInputs: 0, numberOfOutputs: 1, outputChannelCount: [2] })
    node.connect(context.destination)
    const click = new Float32Array(2000)
    click[700] = 0.8
    const loaded = new Promise<void>((resolve) => {
      node.port.onmessage = (event: MessageEvent<DeckReport>) => {
        if (event.data.type === 'synced') resolve()
      }
    })
    const send = (command: DeckCommand, transfer: Transferable[] = []): void => node.port.postMessage(command, transfer)
    const right = click.slice()
    send({ type: 'load', channels: [click, right], sampleRate, beatFrames: 24000 }, [click.buffer, right.buffer])
    // Deliberately not on a render-quantum boundary.
    const at = 12345
    send({ type: 'start', contextFrame: at, bufferFrame: 700 })
    send({ type: 'sync', id: 1 })
    await loaded
    const rendered = await context.startRendering()
    for (let c = 0; c < 2; c++) {
      const out = rendered.getChannelData(c)
      smokeAssert(Math.abs(out[at] - 0.8) < 1e-6, `channel ${c}: the click is ${out[at]} on frame ${at}, expected 0.8`)
      let stray = 0
      for (let i = 0; i < out.length; i++) if (i !== at && Math.abs(out[i]) > stray) stray = Math.abs(out[i])
      smokeAssert(stray < 1e-6, `channel ${c}: found ${stray} away from the scheduled frame`)
    }
  },
  20000,
)

/** The isolator built from BiquadFilterNodes must be the one the analysis measured with (src/dsp/filters.ts). */
registerSmokeCheck(
  'isolator',
  async () => {
    const sampleRate = 48000
    const frames = sampleRate
    const crossover = { lowMidHz: 180, midHighHz: 3200 }
    const context = new OfflineAudioContext(4, frames, sampleRate)
    const random = seededRandom(5)
    const noise = new Float32Array(frames)
    for (let i = 0; i < frames; i++) noise[i] = random() * 2 - 1
    const buffer = context.createBuffer(1, frames, sampleRate)
    buffer.copyToChannel(noise, 0)
    const source = context.createBufferSource()
    source.buffer = buffer
    const graph = buildDeckGraph(context, { crossover, trimDb: 0, beatSec: 0.5 })
    source.connect(graph.input)
    const merger = context.createChannelMerger(4)
    graph.user.low.connect(merger, 0, 0)
    graph.user.mid.connect(merger, 0, 1)
    graph.user.high.connect(merger, 0, 2)
    graph.output.connect(merger, 0, 3)
    context.destination.channelInterpretation = 'discrete'
    merger.connect(context.destination)
    source.start()
    const rendered = await context.startRendering()
    const sum = new Float32Array(frames)
    BANDS.forEach((band, index) => {
      const heard = rendered.getChannelData(index)
      const expected = isolateBand(noise, sampleRate, crossover.lowMidHz, crossover.midHighHz, band)
      let worst = 0
      for (let i = 0; i < frames; i++) {
        worst = Math.max(worst, Math.abs(heard[i] - expected[i]))
        sum[i] += heard[i]
      }
      smokeAssert(worst < 2e-3, `the ${band} band differs from the dsp reference by ${worst}`)
    })
    // With every knob at rest the deck output is exactly the sum of its bands: filter FX and echo are true bypasses.
    const output = rendered.getChannelData(3)
    let worst = 0
    for (let i = 0; i < frames; i++) worst = Math.max(worst, Math.abs(output[i] - sum[i]))
    smokeAssert(worst < 1e-5, `the deck output differs from the sum of its bands by ${worst}`)
    // And that sum is an all-pass of the input: same energy.
    const ratio = rmsOf(output) / rmsOf(noise)
    smokeAssert(Math.abs(ratio - 1) < 0.01, `the bands do not sum flat (energy ratio ${ratio.toFixed(4)})`)
    note('isolator', { sumVersusOutput: worst, energyRatio: ratio })
  },
  20000,
)

/** Filter knob and echo, measured on the real nodes. */
registerSmokeCheck(
  'deck-fx',
  async () => {
    const sampleRate = 48000
    const beatSec = 0.5
    const render = async (setup: (graph: ReturnType<typeof buildDeckGraph>) => void): Promise<Float32Array> => {
      const context = new OfflineAudioContext(1, sampleRate * 2, sampleRate)
      const random = seededRandom(8)
      const buffer = context.createBuffer(1, sampleRate / 10, sampleRate)
      const burst = buffer.getChannelData(0)
      for (let i = 0; i < burst.length; i++) burst[i] = (random() * 2 - 1) * 0.5
      const source = context.createBufferSource()
      source.buffer = buffer
      const graph = buildDeckGraph(context, { trimDb: 0, beatSec })
      setup(graph)
      source.connect(graph.input)
      graph.output.connect(context.destination)
      source.start()
      return (await context.startRendering()).getChannelData(0)
    }
    const burstEnd = sampleRate / 10
    const dry = await render(() => undefined)
    smokeAssert(rmsOf(dry, burstEnd + 2400) < 1e-4, 'the deck rings on after the sound stops with the echo closed')

    const highOf = (signal: Float32Array): number => rmsOf(isolateBand(signal.subarray(0, burstEnd), sampleRate, 200, 4000, 'high'))
    const lowOf = (signal: Float32Array): number => rmsOf(isolateBand(signal.subarray(0, burstEnd), sampleRate, 200, 4000, 'low'))
    const swept = (value: number) =>
      render((graph) => {
        const { lowpassHz, highpassHz } = filterFrequencies(value, sampleRate)
        graph.filterLowpass.frequency.value = lowpassHz
        graph.filterHighpass.frequency.value = highpassHz
      })
    const lowpassed = await swept(-1)
    smokeAssert(highOf(lowpassed) < highOf(dry) * 0.01, 'the filter knob fully left does not remove the highs')
    smokeAssert(lowOf(lowpassed) > lowOf(dry) * 0.2, 'the filter knob fully left removes the lows too')
    const highpassed = await swept(1)
    smokeAssert(lowOf(highpassed) < lowOf(dry) * 0.01, 'the filter knob fully right does not remove the lows')
    smokeAssert(highOf(highpassed) > highOf(dry) * 0.2, 'the filter knob fully right removes the highs too')

    const echoed = await render((graph) => {
      graph.echoReturn.gain.value = 1
    })
    const delay = Math.round(ECHO_BEATS * beatSec * sampleRate)
    const first = rmsOf(echoed, delay, delay + burstEnd)
    const second = rmsOf(echoed, 2 * delay, 2 * delay + burstEnd)
    const between = rmsOf(echoed, burstEnd + 2400, delay - 2400)
    smokeAssert(first > 0.01, 'no repeat a dotted eighth after the sound')
    smokeAssert(second > 0.002 && second < first, 'the second repeat is missing or not quieter than the first')
    smokeAssert(between < first * 0.05, 'the echo is not in time: there is sound between the repeats')
    note('deck-fx', { firstRepeatDb: db(first / rmsOf(dry, 0, burstEnd)), secondRepeatDb: db(second / rmsOf(dry, 0, burstEnd)) })
  },
  20000,
)

/**
 * A human edit lands while a fade is running: the gain must carry on from
 * where it is, with no step, and arrive where the new plan says.
 */
registerSmokeCheck(
  'automation-edit',
  async () => {
    const sampleRate = 48000
    const context = new OfflineAudioContext(1, sampleRate * 2, sampleRate)
    const source = context.createConstantSource()
    const gain = context.createGain()
    source.connect(gain).connect(context.destination)
    source.start()
    const timeOf = (beat: number): number => beat * 0.25
    const automation = new GainAutomation(gain.gain, 1)
    // Outgoing fade from beat 1 (0.25 s) to beat 7 (1.75 s).
    automation.apply(moveAutomationPoints({ outStart: 1, outEnd: 7, inStart: 1, inEnd: 7 }, 'out'), timeOf, 0)
    let editAt = 0.75
    void context.suspend(editAt).then(() => {
      // A suspend lands on the next render-quantum boundary; like the live engine, never schedule behind what is already rendered.
      editAt = context.currentTime
      // The end of the fade is dragged from beat 7 to beat 5 (1.25 s) while it is one third done.
      automation.apply(moveAutomationPoints({ outStart: 1, outEnd: 5, inStart: 1, inEnd: 5 }, 'out'), timeOf, editAt)
      void context.resume()
    })
    const out = (await context.startRendering()).getChannelData(0)
    const at = (seconds: number): number => out[Math.round(seconds * sampleRate)]
    smokeAssert(Math.abs(at(0.1) - 1) < 1e-4, `the gain is ${at(0.1)} before the fade`)
    smokeAssert(Math.abs(at(0.5) - (1 - 0.25 / 1.5)) < 2e-3, `the gain is ${at(0.5)} part-way through the original fade`)
    const held = 1 - (editAt - 0.25) / 1.5
    smokeAssert(Math.abs(at(editAt) - held) < 2e-3, `the gain is ${at(editAt)} at the edit, expected ${held}`)
    const midway = (editAt + 1.25) / 2
    smokeAssert(Math.abs(at(midway) - held / 2) < 2e-3, `the gain is ${at(midway)} half-way to the new end, expected ${held / 2}`)
    smokeAssert(Math.abs(at(1.25)) < 1e-3 && at(1.9) === 0, 'the gain does not reach zero at the edited end')
    let worstStep = 0
    for (let i = 1; i < out.length; i++) worstStep = Math.max(worstStep, Math.abs(out[i] - out[i - 1]))
    // The steepest planned slope is 0.67 over 0.5 s: about 3e-5 per sample.
    smokeAssert(worstStep < 2e-4, `the gain jumps by ${worstStep} somewhere`)
    note('automation-edit', { worstStep, atEdit: at(editAt) })
  },
  20000,
)

interface DemoRecord {
  record: SelectorRecord
  analysis: RecordAnalysis
  track: SynthResult
}

/** A synthesized record with kicks on every beat of its mix-in and mix-out runways, prepared and analysed in memory. */
async function makeRecord(id: string, bpm: number, keyTonic: number, mode: 'major' | 'minor', seed: number): Promise<DemoRecord> {
  const dsp = getDspClient()
  const track = await dsp.synth({
    bpm,
    bars: 0,
    keyTonic,
    mode,
    seed,
    firstBeatSec: 0.05,
    // The kick-led intro stands in for the Preprime Break and the outro is the Postprime Break,
    // so both runways carry a kick on every beat and beat alignment can be measured.
    structure: [
      { kind: 'intro', bars: 4 },
      { kind: 'drop', bars: 8, prime: true },
      { kind: 'outro', bars: 6 },
    ],
  })
  const { analysis } = await dsp.analyze({ recordId: id, channels: track.channels, sampleRate: track.sampleRate, grid: track.grid })
  const now = new Date().toISOString()
  const record: SelectorRecord = {
    id,
    title: `Smoke ${id}`,
    artists: ['Selector'],
    sources: [{ provider: 'local', trackId: id, playlistIds: ['smoke-playlist'] }],
    audio: {
      fileName: `${id}.wav`,
      format: 'wav',
      sizeBytes: track.channels[0].length * 4,
      importedAt: now,
      origin: 'manual',
      durationSec: track.channels[0].length / track.sampleRate,
      sampleRate: track.sampleRate,
      channels: 2,
    },
    prep: {
      grid: track.grid,
      meter: { beatsPerBar: 4, beatUnit: 4, downbeatOffset: 0 },
      markers: [
        { id: 'pre', beat: 0, kind: 'break' },
        { id: 'prime', beat: track.primeDropBeat, kind: 'drop' },
        { id: 'post', beat: track.sections[2].startBeat, kind: 'break' },
      ],
      primeDropMarkerId: 'prime',
      confirmed: true,
    },
    analysisKey: analysisKeyFor(track.grid),
    createdAt: now,
    updatedAt: now,
  }
  return { record, analysis, track }
}

let demoRecords: Promise<DemoRecord[]> | null = null
/** The two records the mix checks share: different tempos (both away from the target) and clashing keys. */
function smokeRecords(): Promise<DemoRecord[]> {
  if (!demoRecords) {
    demoRecords = (async () => [await makeRecord('smoke-a', 122, 9, 'minor', 21), await makeRecord('smoke-b', 129, 2, 'major', 34)])()
    demoRecords.catch(() => {
      demoRecords = null
    })
  }
  return demoRecords
}

/**
 * README 9, end to end: two records at different tempos and keys are planned
 * by core's SessionPlanner, rendered offline through the real engine, and the
 * transition between them is measured.
 */
registerSmokeCheck(
  'engine-mix',
  async () => {
    const targetBpm = 126
    const startedAt = performance.now()
    const made = await smokeRecords()
    const madeAt = performance.now()
    const records = made.map((m) => m.record)
    const byId = new Map(made.map((m) => [m.record.id, m]))
    const playlist: Playlist = { id: 'smoke-playlist', provider: 'local', name: 'Smoke', recordIds: records.map((r) => r.id), syncEnabled: false }
    for (const m of made) {
      const playability = playabilityOf(m.record, m.analysis)
      smokeAssert(playability.playable, `${m.record.id} is not playable: ${playability.playable ? '' : playability.reason}`)
    }

    const planner = new SessionPlanner({
      settings: { ...DEFAULT_SETTINGS, targetBpm },
      rng: seededRandom(3),
      getLibrary: () => ({ records, playlists: [playlist] }),
      getAnalysis: (recordId) => byId.get(recordId)?.analysis,
    })
    const started = planner.start(playlist.id)
    smokeAssert(started.ok, `the planner refused to start: ${started.ok ? '' : started.reason}`)
    const state = planner.getState()
    smokeAssert(state.plays.length === 2 && state.transitions.length === 1, `expected 2 plays and 1 transition, got ${state.plays.length} and ${state.transitions.length}`)
    const [outgoing, incoming] = state.plays as [Play, Play]
    const transition = state.transitions[0]
    const incomingDrop = primeDropMasterBeat(incoming)
    smokeAssert(transition.startMasterBeat === incoming.anchorMasterBeat, 'README 9f: the transition does not start on the incoming Preprime Break')
    smokeAssert(transition.endMasterBeat === incomingDrop, 'the transition does not end on the incoming Prime Drop')
    smokeAssert(transition.endMasterBeat - transition.startMasterBeat >= 8, 'the transition window is too short to test')

    // Both Prime Drops in full with the transition between them: about 38 seconds of mix.
    const from = primeDropMasterBeat(outgoing)
    const to = incomingDrop + incoming.prime.primeBeats
    smokeAssert(from >= primeDropMasterBeat(outgoing), 'the render would start before the outgoing Prime Drop')
    const mix = await renderMixOffline({
      plays: state.plays,
      transitions: state.transitions,
      records,
      analyses: (recordId) => byId.get(recordId)?.analysis,
      targetBpm,
      fromMasterBeat: from,
      toMasterBeat: to,
      stems: true,
      loadAudio: async (record) => {
        const track = (byId.get(record.id) as DemoRecord).track
        return { channels: track.channels, sampleRate: track.sampleRate }
      },
    })
    const renderedAt = performance.now()
    const stems = mix.stems
    smokeAssert(stems, 'no stems were rendered')
    const out = stems[outgoing.id]
    const inc = stems[incoming.id]
    smokeAssert(out && inc, 'a deck is missing from the stems')
    const { sampleRate, frameOf } = mix
    const beatFrames = (60 / targetBpm) * sampleRate
    const swapFrame = frameOf(transition.lowSwapMasterBeat)
    const startFrame = frameOf(transition.startMasterBeat)
    const dropFrame = frameOf(incomingDrop)

    // (d) sane, finite, unclipped master.
    for (const channel of mix.master) {
      smokeAssert(allFinite(channel), 'the master contains NaN or infinity')
      smokeAssert(peakOf(channel) <= 1, `the master clips (peak ${peakOf(channel)})`)
    }
    const masterRms = rmsOf(mix.master[0])
    smokeAssert(masterRms > 0.03 && masterRms < 0.6, `implausible master level: ${db(masterRms)}`)
    for (const deck of [out, inc]) {
      for (const signal of [deck.raw, deck.deck, deck.bands.low, deck.bands.mid, deck.bands.high]) smokeAssert(allFinite(signal), 'a stem contains NaN or infinity')
    }

    // (a) README 9a/9f: both records are beat-synchronous at the target tempo. Every master beat on which
    // a record has a kick must show an onset within 3 ms, measured on the record as stretched and scheduled.
    const tolerance = 0.003 * sampleRate
    const kicksOnGrid = (label: string, signal: Float32Array, firstBeat: number, lastBeat: number): number => {
      const onsets = detectTransients(signal, sampleRate, Math.round(beatFrames * 0.2))
      let worst = 0
      for (let beat = firstBeat; beat < lastBeat; beat++) {
        const expected = frameOf(beat)
        let nearest = Number.POSITIVE_INFINITY
        for (let i = 0; i < onsets.length; i++) nearest = Math.min(nearest, Math.abs(onsets[i] - expected))
        smokeAssert(nearest <= tolerance, `${label}: no onset within 3 ms of master beat ${beat} (nearest is ${((nearest / sampleRate) * 1000).toFixed(2)} ms away)`)
        worst = Math.max(worst, nearest)
      }
      return worst
    }
    const toMs = (frameCount: number): number => Math.round((frameCount / sampleRate) * 100000) / 100
    const worstOnsetMs = {
      outgoingRecord: toMs(kicksOnGrid('outgoing record', out.raw, from + 1, transition.endMasterBeat - 1)),
      incomingRecord: toMs(kicksOnGrid('incoming record', inc.raw, transition.startMasterBeat + 1, to - 1)),
      // And as heard, where each deck is at full level.
      outgoingDeck: toMs(kicksOnGrid('outgoing deck', out.deck, from + 1, transition.startMasterBeat - 1)),
      incomingDeck: toMs(kicksOnGrid('incoming deck', inc.deck, incomingDrop + 1, to - 1)),
    }

    // (b) README 9i: the low bands of the two decks are never heard together.
    const lowA = out.bands.low
    const lowB = inc.bands.low
    const window = Math.round(0.005 * sampleRate)
    let reference = 0
    const envelopes: [number, number][] = []
    for (let at = 0; at + window <= lowA.length; at += window) {
      const a = rmsOf(lowA, at, at + window)
      const b = rmsOf(lowB, at, at + window)
      envelopes.push([a, b])
      reference = Math.max(reference, a, b)
    }
    smokeAssert(reference > 0.01, 'the low bands are silent, so the test proves nothing')
    const floor = reference * 0.01
    let worstOverlap = 0
    envelopes.forEach(([a, b], index) => {
      worstOverlap = Math.max(worstOverlap, Math.min(a, b) / reference)
      smokeAssert(Math.min(a, b) < floor, `README 9i: both lows sound at ${((index * window) / sampleRate).toFixed(3)} s (${db(a / reference)} and ${db(b / reference)} rel.)`)
    })
    smokeAssert(rmsOf(lowA, startFrame, swapFrame - Math.round(2 * beatFrames)) > floor * 10, 'the outgoing lows are missing before the swap')
    smokeAssert(rmsOf(lowB, swapFrame + Math.round(2 * beatFrames), dropFrame) > floor * 10, 'the incoming lows are missing after the swap')
    smokeAssert(rmsOf(lowA, swapFrame) < floor, 'the outgoing lows are still there after the swap')
    smokeAssert(rmsOf(lowB, 0, swapFrame) < floor, 'the incoming lows are there before the swap')

    // (c) README 9e: each Prime Drop plays solo.
    const silence = 1e-4
    smokeAssert(rmsOf(inc.deck, 0, startFrame - 1) < silence, `the incoming deck sounds during the outgoing Prime Drop (${db(rmsOf(inc.deck, 0, startFrame - 1))})`)
    smokeAssert(rmsOf(out.deck, dropFrame) < silence, `the outgoing deck sounds during the incoming Prime Drop (${db(rmsOf(out.deck, dropFrame))})`)
    smokeAssert(rmsOf(out.deck, 0, startFrame) > 0.02, 'the outgoing Prime Drop is silent')
    smokeAssert(rmsOf(inc.deck, dropFrame) > 0.02, 'the incoming Prime Drop is silent')
    // Inside the transition both are heard.
    smokeAssert(rmsOf(out.deck, startFrame, dropFrame) > 0.005 && rmsOf(inc.deck, startFrame, dropFrame) > 0.005, 'one of the decks is missing from the transition')
    // Outside the overlap the master is the one deck playing (through the master gain and limiter), not something else.
    smokeAssert(Math.abs(rmsOf(mix.master[0], dropFrame) / (rmsOf(inc.deck, dropFrame) * 0.9) - 1) < 0.35, 'the master does not carry the incoming Prime Drop at the expected level')

    // Level sanity over the whole render, second by second: never silent, never pinned to the ceiling.
    const perSecondDb: number[] = []
    for (let at = 0; at + sampleRate <= mix.master[0].length; at += sampleRate) {
      const level = rmsOf(mix.master[0], at, at + sampleRate)
      perSecondDb.push(Math.round(200 * Math.log10(Math.max(level, 1e-9))) / 10)
      smokeAssert(level > 0.01 && level < 0.7, `the master level is implausible in second ${at / sampleRate} (${db(level)})`)
    }
    note('engine-mix', {
      order: [outgoing.recordId, incoming.recordId],
      transition: { start: transition.startMasterBeat, lowSwap: transition.lowSwapMasterBeat, end: transition.endMasterBeat, moves: transition.moves },
      renderedSeconds: mix.master[0].length / sampleRate,
      worstOnsetMs,
      worstLowOverlapDb: worstOverlap > 0 ? 20 * Math.log10(worstOverlap) : Number.NEGATIVE_INFINITY,
      incomingDuringOutgoingPrimeDb: db(rmsOf(inc.deck, 0, startFrame - 1)),
      outgoingDuringIncomingPrimeDb: db(rmsOf(out.deck, dropFrame)),
      masterPeak: Math.max(peakOf(mix.master[0]), peakOf(mix.master[1])),
      masterRmsDb: db(masterRms),
      perSecondDb,
      msMakingRecords: Math.round(madeAt - startedAt),
      msRendering: Math.round(renderedAt - madeAt),
    })
  },
  60000,
)

/**
 * The live path: a real AudioContext, the façade the session controller
 * drives, and every effect engaged and released once. Played at zero master
 * gain, so the check is silent. What cannot be asserted from here is the
 * sound itself; that is what 'engine-mix' measures through the same code.
 */
registerSmokeCheck(
  'engine-live',
  async () => {
    const targetBpm = 126
    const made = await smokeRecords()
    const byId = new Map(made.map((m) => [m.record.id, m]))
    const records = made.map((m) => m.record)
    const playlist: Playlist = { id: 'smoke-playlist', provider: 'local', name: 'Smoke', recordIds: records.map((r) => r.id), syncEnabled: false }
    const planner = new SessionPlanner({
      settings: { ...DEFAULT_SETTINGS, targetBpm },
      rng: seededRandom(3),
      getLibrary: () => ({ records, playlists: [playlist] }),
      getAnalysis: (recordId) => byId.get(recordId)?.analysis,
    })
    smokeAssert(planner.start(playlist.id).ok, 'the planner refused to start')
    const [first, second] = planner.getState().plays as [Play, Play]
    const transition = planner.getState().transitions[0]

    const engine = new MixEngine({
      masterGain: 0,
      loadAudio: async (record) => {
        const track = (byId.get(record.id) as DemoRecord).track
        return { channels: track.channels, sampleRate: track.sampleRate, durationSec: track.channels[0].length / track.sampleRate }
      },
    })
    const events: MixEngineEvent[] = []
    engine.subscribe((event) => events.push(event))
    try {
      const analysisOf = (play: Play): RecordAnalysis => (byId.get(play.recordId) as DemoRecord).analysis
      const recordOf = (play: Play): SelectorRecord => (byId.get(play.recordId) as DemoRecord).record
      let progressed = 0
      await engine.prepareDeck(first, recordOf(first), analysisOf(first), { targetBpm, onProgress: (f) => (progressed = Math.max(progressed, f)) })
      smokeAssert(progressed === 1, `prepare progress ended at ${progressed}`)
      smokeAssert(engine.getDeckState(first.id)?.status === 'ready', 'the first deck is not ready after prepareDeck')

      await engine.start(targetBpm)
      smokeAssert(engine.nowMasterBeat() < 0, 'master beat 0 is not in the future right after start')
      await engine.scheduleDeck(first)
      engine.applyTransition(transition)
      void engine.prepareDeck(second, recordOf(second), analysisOf(second))

      // The clock must actually run: without an audio device the context cannot be tested any further.
      const clockStart = engine.nowMasterBeat()
      await wait(500)
      const advanced = engine.nowMasterBeat() - clockStart
      if (advanced === 0) {
        // No output device (a bare CI machine): the context never runs, so there is nothing live to observe.
        // The same engine code is still exercised numerically by 'engine-mix'.
        note('engine-live', { skipped: 'the AudioContext clock does not advance on this machine' })
        return
      }
      smokeAssert(advanced > 0.5 && advanced < 2.5, `the master clock advanced ${advanced.toFixed(2)} beats in 0.5 s at ${targetBpm} BPM`)

      const playing = engine.getDeckState(first.id, { meters: true })
      smokeAssert(playing?.status === 'scheduled' && playing.audible, `the first deck is ${playing?.status}, audible: ${playing?.audible}`)
      const expectedBeat = first.startRecordBeat + engine.nowMasterBeat()
      smokeAssert(Math.abs(playing.nominalRecordBeat - expectedBeat) < 0.05, `the deck is at record beat ${playing.nominalRecordBeat}, the clock says ${expectedBeat}`)
      smokeAssert(playing.autoGain.low === 1 && playing.autoGain.high === 1, 'the first record does not start at full level')
      smokeAssert(playing.meters.low + playing.meters.mid + playing.meters.high > 0.001, 'the deck meters show no signal')
      smokeAssert(engine.getMasterLevel() < 1e-4, 'the master is not silent at zero master gain')

      const stateAfter = async (ms: number) => {
        await wait(ms)
        const state = engine.getDeckState(first.id)
        smokeAssert(state, 'the deck disappeared')
        return state
      }
      engine.loopRoll(first.id, 0.25)
      smokeAssert((await stateAfter(160)).effect === 'loop', 'the loop roll did not engage')
      engine.loopRoll(first.id, null)
      smokeAssert((await stateAfter(120)).effect === 'none', 'the loop roll did not release')

      engine.brake(first.id, true, 0.1)
      const braked = await stateAfter(250)
      smokeAssert(braked.effect === 'brake' && braked.rate === 0, `the brake did not stop the record (effect ${braked.effect}, rate ${braked.rate})`)
      smokeAssert(braked.positionRecordBeat < braked.nominalRecordBeat - 0.1, 'the braked record did not fall behind the clock')
      engine.brake(first.id, false)
      smokeAssert((await stateAfter(120)).effect === 'none', 'the brake did not release')

      engine.scratchStart(first.id)
      for (let i = 0; i < 6; i++) {
        engine.scratchMove(first.id, -0.25)
        await wait(25)
      }
      const scratched = await stateAfter(60)
      smokeAssert(scratched.effect === 'scratch', 'the scratch did not engage')
      smokeAssert(scratched.positionRecordBeat < scratched.nominalRecordBeat - 1, `scratching backwards left the record at beat ${scratched.positionRecordBeat} with the clock at ${scratched.nominalRecordBeat}`)
      engine.scratchEnd(first.id)

      engine.pitchDip(first.id, 0.9)
      const dipped = await stateAfter(150)
      smokeAssert(dipped.effect === 'pitch' && Math.abs(dipped.rate - 0.9) < 0.02, `the pitch dip runs at rate ${dipped.rate}`)
      engine.pitchDip(first.id, null)
      const released = await stateAfter(120)
      smokeAssert(released.effect === 'none' && released.positionRecordBeat === released.nominalRecordBeat, 'the record did not slip back to the clock')

      engine.setEq(first.id, 'mid', 1.3)
      engine.setKill(first.id, 'low', true)
      engine.setFilter(first.id, -0.5)
      engine.setEcho(first.id, 0.4)
      engine.setFader(first.id, 0.8)
      const knobs = engine.getDeckState(first.id)?.user
      smokeAssert(knobs && knobs.eq.mid === 1.3 && knobs.kill.low && knobs.filter === -0.5 && knobs.echo === 0.4 && knobs.fader === 0.8, 'the knob values did not stick')
      await wait(150)
      smokeAssert((engine.getDeckState(first.id, { meters: true })?.meters.low ?? 1) < 1e-3, 'the low kill switch does not silence the low band')
      const controls: string[] = events.filter((event) => event.type === 'control').map((event) => (event.type === 'control' ? event.control : ''))
      for (const control of ['loopRoll', 'brake', 'scratch', 'pitch', 'eq', 'kill', 'filter', 'echo', 'fader']) {
        smokeAssert(controls.includes(control), `no event was emitted for ${control}`)
      }

      // The upcoming deck goes on while the first one plays, long before its transition.
      await engine.scheduleDeck(second)
      const upcoming = await (async () => {
        await wait(120)
        return engine.getDeckState(second.id)
      })()
      smokeAssert(upcoming?.status === 'scheduled' && !upcoming.audible, 'the upcoming deck should be scheduled and still silent')
      smokeAssert(upcoming.autoGain.low === 0 && upcoming.autoGain.high === 0, 'the upcoming deck is not held at zero ahead of its transition')
      smokeAssert(events.some((event) => event.type === 'deck-scheduled' && event.playId === second.id && !event.late), 'no deck-scheduled event for the upcoming deck')

      // A deck whose start is already behind the playhead joins at once, in phase.
      engine.releaseDeck(second.id)
      const late: Play = { ...second, id: 'late-play', anchorMasterBeat: -4 }
      await engine.prepareDeck(late, recordOf(late), analysisOf(late))
      await engine.scheduleDeck(late)
      const joined = await (async () => {
        await wait(150)
        return engine.getDeckState(late.id)
      })()
      smokeAssert(events.some((event) => event.type === 'deck-scheduled' && event.playId === late.id && event.late), 'the late deck was not reported as late')
      smokeAssert(joined?.audible, 'the late deck did not start playing')
      smokeAssert(Math.abs(joined.nominalRecordBeat - (late.startRecordBeat + engine.nowMasterBeat() + 4)) < 0.05, 'the late deck is not in phase with the clock')

      note('engine-live', { sampleRate: engine.sampleRate, beatsInHalfSecond: advanced, events: events.length })
      engine.stop()
      smokeAssert(events.some((event) => event.type === 'stopped'), 'no stopped event')
      smokeAssert(engine.getDeckIds().length === 0, 'decks survived stop()')
    } finally {
      await engine.dispose()
    }
  },
  45000,
)

/**
 * The demo flow through the real bridge, on two short records: synthesized in
 * the worker, imported, prepared, analysed by the analysis service, and at
 * the end playable by the planner's own definition. Then once more, to see
 * that nothing is made twice.
 */
registerSmokeCheck(
  'demo-records',
  async () => {
    const api = window.selector.library
    await useLibrary.getState().init()
    const structure: DemoSpec['structure'] = [
      { kind: 'intro', bars: 2 },
      { kind: 'break', bars: 2 },
      { kind: 'drop', bars: 4, prime: true },
      { kind: 'break', bars: 2 },
      { kind: 'drop', bars: 2 },
      { kind: 'outro', bars: 2 },
    ]
    const specs: DemoSpec[] = [
      { title: 'Smoke Demo One', bpm: 124, keyTonic: 9, mode: 'minor', seed: 1, structure },
      { title: 'Smoke Demo Two', bpm: 128, keyTonic: 4, mode: 'minor', seed: 2, structure },
    ]
    const playlistName = `Smoke demo ${Date.now()}`
    const progress: DemoProgress[] = []
    let playlistId: string | undefined
    try {
      playlistId = await createDemoRecords({ specs, playlistName, onProgress: (p) => progress.push(p) })
      const playlist = useLibrary.getState().library.playlists.find((p) => p.id === playlistId)
      smokeAssert(playlist && playlist.name === playlistName, 'the demo playlist is missing')
      smokeAssert(playlist.recordIds.length === specs.length, `the demo playlist holds ${playlist.recordIds.length} records, expected ${specs.length}`)
      smokeAssert(progress.length > 0 && progress[progress.length - 1].fraction === 1, 'demo progress did not reach 1')
      for (const [index, id] of playlist.recordIds.entries()) {
        const record = useLibrary.getState().library.records.find((r) => r.id === id)
        smokeAssert(record, `demo record ${id} is not in the library`)
        smokeAssert(record.title === specs[index].title && record.artists.includes(DEMO_ARTIST), 'a demo record has the wrong title or artist')
        smokeAssert(statusOf(record) === 'prepared', `"${record.title}" is ${statusOf(record)}, expected prepared`)
        smokeAssert(record.prep.grid?.bpm === specs[index].bpm, `"${record.title}" has grid ${record.prep.grid?.bpm} BPM, expected ${specs[index].bpm}`)
        smokeAssert(typeof record.audio?.durationSec === 'number', 'the audio facts were not stored')
        // The planner reads analyses synchronously; the service must already hold them.
        const analysis = getAnalysisCached(id)
        smokeAssert(analysis, `the analysis of "${record.title}" is not in the cache`)
        const playability = playabilityOf(record, analysis)
        smokeAssert(playability.playable, `"${record.title}" is not playable: ${playability.playable ? '' : playability.reason}`)
        smokeAssert(analysis.key.tonic === specs[index].keyTonic && analysis.key.mode === specs[index].mode, `"${record.title}" was analysed as ${analysis.key.camelot}, not its true key`)
        smokeAssert(useAnalysis.getState().jobs[id]?.phase === 'done', 'the analysis job is not marked done')
        const waveform = await loadWaveform(id)
        smokeAssert(waveform && waveform.low.length > 0 && waveform.low.length === waveform.high.length, 'the waveform is missing')
      }

      const before = useLibrary.getState().library.records.length
      const startedAt = performance.now()
      const again = await createDemoRecords({ specs, playlistName })
      smokeAssert(again === playlistId, 'a second run made a second playlist')
      smokeAssert(useLibrary.getState().library.records.length === before, 'a second run made new records')
      note('demo-records', { records: specs.length, secondRunMs: Math.round(performance.now() - startedAt) })
    } finally {
      if (playlistId) {
        const playlist = (await api.get()).playlists.find((p) => p.id === playlistId)
        for (const id of playlist?.recordIds ?? []) await api.deleteRecord(id).catch(() => undefined)
        await api.deletePlaylist(playlistId).catch(() => undefined)
      }
    }
  },
  60000,
)
