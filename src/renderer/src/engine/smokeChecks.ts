/**
 * Smoke checks of the audio engine, run inside the built app by `pnpm smoke`.
 * They prove, on numbers rather than by ear, that the worker and the worklet
 * load from the production files and that a planned transition comes out of
 * the engine the way README 9 demands.
 */
import { SessionPlanner } from '@core/session'
import { playabilityOf } from '@core/structure'
import { primeDropMasterBeat, recordBeatOf } from '@core/timeline'
import { fadeGain } from '@core/transition'
import { bestLag, compareSnr, countDiscontinuities, countMismatches } from '@dsp/audioCompare'
import { cloneDeckSource, deckSourceBuffers, stretchedDeckSource, type DeckSource } from '@dsp/deckSource'
import { isolateBand } from '@dsp/filters'
import { slidingLoudness } from '@dsp/loudness'
import { detectTransients } from '@dsp/stretch'
import { seededRandom } from '@dsp/util'
import { analysisKeyFor } from '@shared/grid'
import { BANDS, DEFAULT_SETTINGS } from '@shared/types'
import type { Play, Playlist, RecordAnalysis, SelectorRecord, Transition } from '@shared/types'
import { getAnalysisCached, loadWaveform, useAnalysis } from '../audio/analysisService'
import { DEMO_ARTIST, createDemoRecords, type DemoProgress, type DemoSpec } from '../audio/demo'
import { loadRecordAudio, loadRecordWindow } from '../audio/decode'
import { getDspClient } from '../audio/dspClient'
import type { SynthResult } from '../audio/dspProtocol'
import { registerSmokeCheck, smokeAssert, smokeWaitFor, watchCheckMemory } from '../smoke'
import { MB, type MemoryWatchSummary } from '../diagnostics/memoryWatch'
import { statusOf, useLibrary } from '../state/library'
import { clockFallbackOf } from './clock'
import { loadDeckWorklet } from './deckChannel'
import { DECK_PROCESSOR_NAME, type DeckCommand, type DeckReport } from './deckProtocol'
import { GainAutomation, moveAutomationPoints } from './automation'
import { ECHO_BEATS, buildDeckGraph, filterFrequencies } from './graph'
import { AudioMemoryLedger, auditionBytesFor, budgetFor, megabytesText } from './memoryBudget'
import { MixEngine, type MixEngineEvent } from './MixEngine'
import { renderMixOffline, type OfflineRenderResult } from './offline'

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
    const source = stretchedDeckSource([click, right])
    send({ type: 'load', source, sampleRate, beatFrames: 24000 }, deckSourceBuffers(source))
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
    const timeOf = (beat: number): number => beat * 0.25
    const worst: Record<string, number> = {}
    // The straight line, and the curve the mids and highs really fade by.
    for (const law of ['linear', 'equal-power'] as const) {
      const context = new OfflineAudioContext(1, sampleRate * 2, sampleRate)
      const source = context.createConstantSource()
      const gain = context.createGain()
      source.connect(gain).connect(context.destination)
      source.start()
      const automation = new GainAutomation(gain.gain, 1, law)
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
      // What each plan asks for at a time: a fade-out is the law run backwards.
      const original = (seconds: number): number => fadeGain(law, 1 - (seconds - 0.25) / 1.5)
      const edited = (seconds: number): number => fadeGain(law, 1 - (seconds - 0.25) / 1.0)
      smokeAssert(Math.abs(at(0.1) - 1) < 1e-4, `${law}: the gain is ${at(0.1)} before the fade`)
      smokeAssert(Math.abs(at(0.5) - original(0.5)) < 2e-3, `${law}: the gain is ${at(0.5)} part-way through the original fade, expected ${original(0.5)}`)
      const held = original(editAt)
      smokeAssert(Math.abs(at(editAt) - held) < 2e-3, `${law}: the gain is ${at(editAt)} at the edit, expected ${held}`)
      // From the edit on: the new curve, plus what the gain was off by at the edit, melting away linearly by the new end.
      const midway = (editAt + 1.25) / 2
      const expected = edited(midway) + (held - edited(editAt)) / 2
      smokeAssert(Math.abs(at(midway) - expected) < 3e-3, `${law}: the gain is ${at(midway)} half-way to the new end, expected ${expected}`)
      smokeAssert(Math.abs(at(1.25)) < 1e-3 && at(1.9) === 0, `${law}: the gain does not reach zero at the edited end`)
      let worstStep = 0
      for (let i = 1; i < out.length; i++) worstStep = Math.max(worstStep, Math.abs(out[i] - out[i - 1]))
      // The steepest planned slope is about 1.6 per second: 3e-5 per sample.
      smokeAssert(worstStep < 2e-4, `${law}: the gain jumps by ${worstStep} somewhere`)
      worst[law] = worstStep
    }
    note('automation-edit', { worstStep: worst })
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
    smokeAssert(rmsOf(lowA, startFrame, swapFrame - Math.round(beatFrames / 4)) > floor * 10, 'the outgoing lows are missing before the swap')
    smokeAssert(rmsOf(lowB, swapFrame + Math.round(beatFrames / 4), dropFrame) > floor * 10, 'the incoming lows are missing after the swap')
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
    // (e) The level holds through the transition. Loudness is K-weighted (BS.1770) in windows of exactly one beat, so
    // the kick pattern itself does not show as ripple, and in the standard 400 ms "momentary" windows. The surrounding
    // level is that of the two Prime Drops either side; a linear, long low swap used to dip about 7 dB for a second here.
    const beatSec = 60 / targetBpm
    const hopSec = beatSec / 4
    const medianOf = (values: number[]): number => {
      const sorted = [...values].sort((x, y) => x - y)
      return sorted[Math.floor(sorted.length / 2)]
    }
    const levelCheck = (label: string, windowSec: number): { before: number; after: number; lowest: number; highest: number } => {
      const loudness = slidingLoudness(mix.master, sampleRate, windowSec, hopSec)
      // Window i covers [from + i/4 beat, + windowSec): pick the ones that lie wholly inside a span of master beats.
      const inside = (fromBeat: number, toBeat: number): number[] =>
        loudness.filter((_, i) => from + i / 4 >= fromBeat && from + i / 4 + windowSec / beatSec <= toBeat)
      // The first bar of the render is left out: the measuring filters are still settling there.
      const before = medianOf(inside(from + 4, transition.startMasterBeat))
      const after = medianOf(inside(transition.endMasterBeat, to))
      const through = inside(transition.startMasterBeat, transition.endMasterBeat)
      smokeAssert(through.length > 8 && Number.isFinite(before) && Number.isFinite(after), `${label}: not enough audio to measure the level through the transition`)
      const lowest = Math.min(...through)
      const highest = Math.max(...through)
      smokeAssert(lowest >= Math.min(before, after) - 3, `${label} loudness dips to ${lowest.toFixed(1)} LUFS in the transition; the Prime Drops around it are at ${before.toFixed(1)} and ${after.toFixed(1)} LUFS`)
      smokeAssert(highest <= Math.max(before, after) + 3, `${label} loudness rises to ${highest.toFixed(1)} LUFS in the transition; the Prime Drops around it are at ${before.toFixed(1)} and ${after.toFixed(1)} LUFS`)
      return { before, after, lowest, highest }
    }
    const beatLevel = levelCheck('per-beat', beatSec)
    const momentaryLevel = levelCheck('momentary', 0.4)

    // (f) No kick goes missing at the hand-over: what is heard of the bass (both decks' low bands together) has
    // an onset on every beat of the transition, and no beat carries much less bass than its neighbours.
    const lowSum = new Float32Array(lowA.length)
    for (let i = 0; i < lowSum.length; i++) lowSum[i] = lowA[i] + lowB[i]
    const worstBassOnsetMs = toMs(kicksOnGrid('bass through the transition', lowSum, transition.startMasterBeat + 1, transition.endMasterBeat - 1))
    const bassPerBeat: number[] = []
    for (let beat = transition.startMasterBeat; beat < transition.endMasterBeat; beat++) bassPerBeat.push(rmsOf(lowSum, frameOf(beat), frameOf(beat + 1)))
    const bassMedian = medianOf(bassPerBeat)
    const weakestBassDb = 20 * Math.log10(Math.min(...bassPerBeat) / bassMedian)
    smokeAssert(weakestBassDb > -3, `a beat of the transition has ${weakestBassDb.toFixed(1)} dB less bass than the others: a kick is missing or cut short`)
    // The incoming bass is fully open on the downbeat it takes over on, and the outgoing kick before it was whole.
    const downbeatFrame = frameOf(transition.moves.low.inEnd)
    smokeAssert(rmsOf(lowB, downbeatFrame, downbeatFrame + Math.round(beatFrames / 4)) > bassMedian * 0.5, 'the incoming record does not carry the kick on the downbeat of the low swap')
    smokeAssert(rmsOf(lowA, downbeatFrame - Math.round(beatFrames), downbeatFrame - Math.round(beatFrames * 0.75)) > bassMedian * 0.5, 'the last outgoing kick before the low swap is not at full level')

    // (g) No clicks: a click is a step in the waveform, and a step is energy far above where a low band has any.
    // The hand-over (half a beat around the swap) must carry no more of it than the same half beat one bar earlier.
    const clickEnergy = (signal: Float32Array, centreBeat: number): number => {
      const centre = frameOf(centreBeat)
      const half = Math.round(beatFrames / 4)
      const segment = signal.subarray(Math.max(0, centre - half), Math.min(signal.length, centre + half))
      return rmsOf(isolateBand(segment, sampleRate, 250, 1000, 'high'))
    }
    const clickAtSwap = clickEnergy(lowSum, transition.lowSwapMasterBeat)
    const clickElsewhere = clickEnergy(lowSum, transition.lowSwapMasterBeat - 4)
    smokeAssert(clickAtSwap <= Math.max(clickElsewhere * 2, reference * 1e-3), `the low hand-over clicks: ${db(clickAtSwap / reference)} above 1 kHz in the low band, ${db(clickElsewhere / reference)} a bar earlier`)
    // And on the master the largest sample-to-sample step around the swap is no larger than the kicks make anyway.
    const stepIn = (fromBeat: number, toBeat: number): number => {
      let worst = 0
      for (let i = Math.max(1, frameOf(fromBeat)); i < Math.min(mix.master[0].length, frameOf(toBeat)); i++) worst = Math.max(worst, Math.abs(mix.master[0][i] - mix.master[0][i - 1]))
      return worst
    }
    const stepAtSwap = stepIn(transition.lowSwapMasterBeat - 0.5, transition.lowSwapMasterBeat + 0.05)
    const stepElsewhere = stepIn(transition.startMasterBeat, transition.lowSwapMasterBeat - 1)
    smokeAssert(stepAtSwap <= stepElsewhere * 1.25, `the master steps by ${stepAtSwap.toFixed(4)} per sample at the low swap; elsewhere in the transition the largest step is ${stepElsewhere.toFixed(4)}`)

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
      lufsPerBeatWindow: { before: beatLevel.before, after: beatLevel.after, lowestInTransition: beatLevel.lowest, highestInTransition: beatLevel.highest },
      lufsMomentary: { before: momentaryLevel.before, after: momentaryLevel.after, lowestInTransition: momentaryLevel.lowest, highestInTransition: momentaryLevel.highest },
      worstBassOnsetMs,
      weakestBassBeatDb: weakestBassDb,
      clickDb: { atSwap: db(clickAtSwap / reference), aBarEarlier: db(clickElsewhere / reference) },
      masterStep: { atSwap: stepAtSwap, elsewhere: stepElsewhere },
      msMakingRecords: Math.round(madeAt - startedAt),
      msRendering: Math.round(renderedAt - madeAt),
    })
  },
  60000,
)

/**
 * Two things only the real engine can show, with or without an audio output:
 *
 * - one record on two decks at once (a one-record playlist is mixed into
 *   itself): both plays are prepared from a single stretch, and each deck must
 *   still get audio of its own;
 * - a deck that comes on while its transition is withheld starts with its
 *   bands shut, and opens only along the transition it is then given.
 */
async function sharedAndWithheldDeckChecks(args: {
  engine: MixEngine
  events: MixEngineEvent[]
  template: Play
  transition: Transition
  recordOf(play: Play): SelectorRecord
  analysisOf(play: Play): RecordAnalysis
  withAudio: boolean
}): Promise<void> {
  const { engine, events, template, transition, recordOf, analysisOf, withAudio } = args
  const errorsBefore = events.filter((event) => event.type === 'error').length
  // Each deck is put a couple of beats into its Prime Drop, where the record certainly has sound.
  const playingNow = (id: string, beatsIn: number): Play => ({
    ...template,
    id,
    anchorMasterBeat: Math.floor(engine.nowMasterBeat()) - template.prime.mixInBeats - beatsIn,
  })

  const twinA = playingNow('twin-a', 2)
  const twinB = playingNow('twin-b', 6)
  // Asked for together, as the session controller does for the current and the upcoming play: one stretch, two decks.
  await Promise.all([engine.prepareDeck(twinA, recordOf(twinA), analysisOf(twinA)), engine.prepareDeck(twinB, recordOf(twinB), analysisOf(twinB))])
  await engine.scheduleDeck(twinA)
  await engine.scheduleDeck(twinB)
  for (const twin of [twinA, twinB]) {
    smokeAssert(engine.getDeckState(twin.id)?.status === 'scheduled', `deck ${twin.id} of a record on two decks is ${engine.getDeckState(twin.id)?.status}`)
  }
  smokeAssert(events.filter((event) => event.type === 'error').length === errorsBefore, 'putting one record on two decks raised an engine error')
  if (withAudio) {
    await wait(250)
    for (const twin of [twinA, twinB]) {
      const state = engine.getDeckState(twin.id, { meters: true })
      smokeAssert(state?.audible, `deck ${twin.id} of a record on two decks is not playing`)
      smokeAssert(state.meters.low + state.meters.mid + state.meters.high > 0.001, `deck ${twin.id} of a record on two decks has no audio`)
    }
  }
  // A third play of it, after both are on: the audio is stretched afresh (or taken from what was kept), never from a spent buffer.
  const twinC = playingNow('twin-c', 4)
  await engine.prepareDeck(twinC, recordOf(twinC), analysisOf(twinC))
  await engine.scheduleDeck(twinC)
  smokeAssert(engine.getDeckState(twinC.id)?.status === 'scheduled', 'a third play of the same record did not get on a deck')
  for (const twin of [twinA, twinB, twinC]) engine.releaseDeck(twin.id)

  // The transition into this play is withheld; the deck comes on late, with nothing bringing it in yet.
  const held = playingNow('held-play', 2)
  engine.holdDeckSilent(held.id)
  await engine.prepareDeck(held, recordOf(held), analysisOf(held))
  await engine.scheduleDeck(held)
  const shut = engine.getDeckState(held.id)
  smokeAssert(shut?.status === 'scheduled', 'the withheld deck did not get on')
  smokeAssert(BANDS.every((band) => shut.autoGain[band] === 0), `a deck whose transition is withheld came on with its bands open (${JSON.stringify(shut.autoGain)})`)
  await wait(120)
  const still = engine.getDeckState(held.id, { meters: true })
  smokeAssert(still && BANDS.every((band) => still.autoGain[band] === 0), 'the withheld deck did not stay shut until its transition')
  if (withAudio) smokeAssert(still.meters.low + still.meters.mid + still.meters.high < 1e-3, 'the withheld deck is heard before its transition')
  // The re-timed transition arrives: the bands open along it, from zero.
  const from = engine.nowMasterBeat() + 0.5
  const move = { outStart: from, outEnd: from + 0.5, inStart: from, inEnd: from + 0.5 }
  engine.applyTransition({ ...transition, id: 'held-transition', fromPlayId: 'nobody', toPlayId: held.id, startMasterBeat: from, endMasterBeat: from + 0.5, moves: { low: { ...move }, mid: { ...move }, high: { ...move } } })
  const justAfter = engine.getDeckState(held.id)
  smokeAssert(justAfter && BANDS.every((band) => justAfter.autoGain[band] === 0), 'the withheld deck jumped open when its transition was applied')
  await smokeWaitFor('the withheld deck to open along its transition', () => BANDS.every((band) => engine.getDeckState(held.id)?.autoGain[band] === 1), 3000)
  // A deck nobody asked to hold back still starts at full level when nothing brings it in (the first record of a session).
  const free = playingNow('free-play', 2)
  await engine.prepareDeck(free, recordOf(free), analysisOf(free))
  await engine.scheduleDeck(free)
  const open = engine.getDeckState(free.id)
  smokeAssert(open && BANDS.every((band) => open.autoGain[band] === 1), 'a deck without a transition did not start at full level')
  engine.releaseDeck(held.id)
  engine.releaseDeck(free.id)
}

interface NoAudioLiveArgs {
  engine: MixEngine
  events: MixEngineEvent[]
  first: Play
  second: Play
  transition: Transition
  targetBpm: number
  recordOf(play: Play): SelectorRecord
  analysisOf(play: Play): RecordAnalysis
  advanced: number
}

/**
 * 'engine-live' on the simulated clock (no audio output, or SELECTOR_SMOKE_NO_AUDIO=1):
 * everything the engine derives from the master clock is checked as strictly as
 * with a device. What only rendered audio can show (meters, and the worklet's
 * loop roll, brake, scratch and pitch dip) is not looked at here, and the note
 * says so; 'engine-mix' and the deck core's unit tests cover that code offline.
 */
async function liveChecksWithoutAudio({ engine, events, first, second, transition, targetBpm, recordOf, analysisOf, advanced }: NoAudioLiveArgs): Promise<void> {
  const playing = engine.getDeckState(first.id, { meters: true })
  smokeAssert(playing?.status === 'scheduled' && playing.audible, `the first deck is ${playing?.status}, audible: ${playing?.audible}`)
  const expectedBeat = first.startRecordBeat + engine.nowMasterBeat()
  smokeAssert(Math.abs(playing.nominalRecordBeat - expectedBeat) < 0.05, `the deck is at record beat ${playing.nominalRecordBeat}, the clock says ${expectedBeat}`)
  smokeAssert(playing.positionRecordBeat === playing.nominalRecordBeat, 'the untouched record is not on its nominal position')
  smokeAssert(playing.autoGain.low === 1 && playing.autoGain.high === 1, 'the first record does not start at full level')
  smokeAssert(engine.getMasterLevel() < 1e-4, 'the master shows a level although nothing is rendered')
  smokeAssert(Math.abs(engine.audibleMasterBeat() - engine.nowMasterBeat()) < 0.05, 'the playhead is not on the simulated clock')
  // The clock keeps running at the session tempo, not in fits and starts.
  const beatAt = engine.nowMasterBeat()
  const wallAt = performance.now()
  await wait(300)
  const drift = engine.nowMasterBeat() - beatAt - ((performance.now() - wallAt) / 1000) * (targetBpm / 60)
  smokeAssert(Math.abs(drift) < 0.02, `the simulated clock drifted ${drift.toFixed(4)} beats from the wall clock in 0.3 s`)

  // The knobs are the engine's own state and stick with or without audio, and every change is announced.
  engine.loopRoll(first.id, 0.25)
  engine.loopRoll(first.id, null)
  engine.brake(first.id, true, 0.1)
  engine.brake(first.id, false)
  engine.scratchStart(first.id)
  engine.scratchMove(first.id, -0.25)
  engine.scratchEnd(first.id)
  engine.pitchDip(first.id, 0.9)
  smokeAssert(engine.getDeckState(first.id)?.user.pitch === 0.9, 'the pitch dip was not noted on the deck')
  engine.pitchDip(first.id, null)
  engine.setEq(first.id, 'mid', 1.3)
  engine.setKill(first.id, 'low', true)
  engine.setFilter(first.id, -0.5)
  engine.setEcho(first.id, 0.4)
  engine.setFader(first.id, 0.8)
  const knobs = engine.getDeckState(first.id)?.user
  smokeAssert(knobs && knobs.eq.mid === 1.3 && knobs.kill.low && knobs.filter === -0.5 && knobs.echo === 0.4 && knobs.fader === 0.8 && knobs.pitch === null, 'the knob values did not stick')
  const controls: string[] = events.filter((event) => event.type === 'control').map((event) => (event.type === 'control' ? event.control : ''))
  for (const control of ['loopRoll', 'brake', 'scratch', 'pitch', 'eq', 'kill', 'filter', 'echo', 'fader']) {
    smokeAssert(controls.includes(control), `no event was emitted for ${control}`)
  }

  // The upcoming deck goes on while the first one plays, long before its transition, and follows the plan.
  await engine.scheduleDeck(second)
  const upcoming = engine.getDeckState(second.id)
  smokeAssert(upcoming?.status === 'scheduled' && !upcoming.audible, 'the upcoming deck should be scheduled and still silent')
  smokeAssert(upcoming.autoGain.low === 0 && upcoming.autoGain.high === 0, 'the upcoming deck is not held at zero ahead of its transition')
  smokeAssert(events.some((event) => event.type === 'deck-scheduled' && event.playId === second.id && !event.late), 'no deck-scheduled event for the upcoming deck')
  smokeAssert(transition.startMasterBeat > engine.nowMasterBeat(), 'the transition has already started; the check has run too slowly to look ahead of it')

  // A deck whose start is already behind the playhead joins at once, in phase.
  engine.releaseDeck(second.id)
  const late: Play = { ...second, id: 'late-play', anchorMasterBeat: -4 }
  await engine.prepareDeck(late, recordOf(late), analysisOf(late))
  await engine.scheduleDeck(late)
  const joined = engine.getDeckState(late.id)
  smokeAssert(events.some((event) => event.type === 'deck-scheduled' && event.playId === late.id && event.late), 'the late deck was not reported as late')
  smokeAssert(joined?.audible, 'the late deck is not playing by the clock')
  smokeAssert(Math.abs(joined.nominalRecordBeat - (late.startRecordBeat + engine.nowMasterBeat() + 4)) < 0.05, 'the late deck is not in phase with the clock')

  // A deck that has run to its end is reported as ended, although no worklet is there to say so.
  const ending: Play = { ...first, endRecordBeat: recordBeatOf(first, engine.nowMasterBeat() + 0.5) }
  engine.setPlayEnd(ending)
  await smokeWaitFor('the deck-ended event of the simulated deck', () => events.some((event) => event.type === 'deck-ended' && event.playId === first.id), 3000)
  smokeAssert(!engine.getDeckState(first.id)?.audible, 'the ended deck still counts as sounding')

  await sharedAndWithheldDeckChecks({ engine, events, template: second, transition, recordOf, analysisOf, withAudio: false })

  note('engine-live', {
    clock: engine.clockMode,
    notChecked: 'meters and worklet effects (loop roll, brake, scratch, pitch dip): nothing is rendered without an audio output',
    sampleRate: engine.sampleRate,
    beatsInHalfSecond: advanced,
    events: events.length,
  })
  engine.stop()
  smokeAssert(events.some((event) => event.type === 'stopped'), 'no stopped event')
  smokeAssert(engine.getDeckIds().length === 0, 'decks survived stop()')
  smokeAssert(engine.clockMode === 'audio', 'the engine is still on the simulated clock after stop()')
}

/** Two-record plan of the smoke records at 126 BPM, as 'engine-mix' and 'deck-source' render it. */
function smokePlan(made: DemoRecord[], targetBpm: number): { plays: readonly Play[]; transitions: readonly Transition[]; from: number; to: number } {
  const records = made.map((m) => m.record)
  const byId = new Map(made.map((m) => [m.record.id, m]))
  const playlist: Playlist = { id: 'smoke-playlist', provider: 'local', name: 'Smoke', recordIds: records.map((r) => r.id), syncEnabled: false }
  const planner = new SessionPlanner({
    settings: { ...DEFAULT_SETTINGS, targetBpm },
    rng: seededRandom(3),
    getLibrary: () => ({ records, playlists: [playlist] }),
    getAnalysis: (recordId) => byId.get(recordId)?.analysis,
  })
  const started = planner.start(playlist.id)
  smokeAssert(started.ok, `the planner refused to start: ${started.ok ? '' : started.reason}`)
  const state = planner.getState()
  const [outgoing, incoming] = state.plays as [Play, Play]
  return { plays: state.plays, transitions: state.transitions, from: primeDropMasterBeat(outgoing), to: primeDropMasterBeat(incoming) + incoming.prime.primeBeats }
}

/**
 * The objective gates of #16 step 6b, through the real worklet (nobody can listen to this change, so these stand in):
 *
 * 1. The offline mix of 'engine-mix' rendered three times: decks holding the whole stretched buffer (the old path,
 *    read through an identity plan), the Float32 source + plan, and the Int16 source + plan (what the app plays).
 *    Stretched vs Float32: exactly 0 differing samples. Int16 vs Float32: SNR >= 88 dB, the worst 1-second window
 *    reported, cross-correlation lag 0, no discontinuity the Float32 render does not have.
 * 2. One deck through every slip effect (pitch push to 2x and a dip, loop rolls changed while engaged, a brake, a
 *    scratch back and forth, the fade tail of every release), the commands landing on exact frames
 *    (OfflineAudioContext.suspend), the same three ways and the same gates.
 */
registerSmokeCheck(
  'deck-source',
  async () => {
    const targetBpm = 126
    const made = await smokeRecords()
    const records = made.map((m) => m.record)
    const byId = new Map(made.map((m) => [m.record.id, m]))
    const plan = smokePlan(made, targetBpm)
    const renderAs = (deckSource: 'stretched' | 'float32' | 'int16'): Promise<OfflineRenderResult> =>
      renderMixOffline({
        plays: plan.plays,
        transitions: plan.transitions,
        records,
        analyses: (recordId) => byId.get(recordId)?.analysis,
        targetBpm,
        fromMasterBeat: plan.from,
        toMasterBeat: plan.to,
        deckSource,
        deckOutputs: true,
        loadAudio: async (record) => {
          const track = (byId.get(record.id) as DemoRecord).track
          return { channels: track.channels, sampleRate: track.sampleRate }
        },
      })
    const mixStretched = await renderAs('stretched')
    const mixFloat = await renderAs('float32')
    const mixInt16 = await renderAs('int16')
    // Every deck of the mix as its worklet played it: the null test is exact there.
    const deckGates: Record<string, unknown> = {}
    for (const play of plan.plays) {
      const outputs = [mixStretched, mixFloat, mixInt16].map((mix) => mix.deckOutputs?.[play.id])
      smokeAssert(outputs.every((output) => output), `deck ${play.id} is missing from the deck outputs`)
      const [a, b, c] = outputs as [Float32Array, Float32Array][]
      deckGates[play.recordId] = gatesOf(`the offline mix, deck of ${play.recordId}`, a, b, c, 48000)
    }
    // The master goes through Chromium's nodes, which are not bit-reproducible between renders: the same render
    // twice is the yardstick for "the same", and the Int16 gates apply to it as to the decks.
    const again = await renderAs('stretched')
    const noise = maxDifference(mixStretched.master, again.master)
    const floatVsStretched = maxDifference(mixStretched.master, mixFloat.master)
    smokeAssert(floatVsStretched <= Math.max(noise, 1e-6), `the offline mix: the Float32 source + plan master is ${floatVsStretched} from the old one; the same render twice is ${noise} apart`)
    const masterGates = gatesOf('the offline mix, master', null, mixFloat.master, mixInt16.master, 48000)
    const mixGates = { decks: deckGates, master: { ...masterGates, maxDiffFloatVsStretched: floatVsStretched, maxDiffSameRenderTwice: noise } }

    // One deck, every slip effect.
    const track = made[0].track
    const rate = 48000
    const ratio = track.grid.bpm / targetBpm
    const beatFrames = (60 / targetBpm) * track.sampleRate
    const dsp = getDspClient()
    const copy = (): Float32Array[] => track.channels.map((channel) => channel.slice())
    const sources: Record<'stretched' | 'float32' | 'int16', DeckSource> = {
      stretched: stretchedDeckSource(await dsp.stretch({ channels: copy(), sampleRate: track.sampleRate, ratio })),
      float32: await dsp.deckSource({ channels: copy(), sampleRate: track.sampleRate, ratio, format: 'float32' }),
      int16: await dsp.deckSource({ channels: copy(), sampleRate: track.sampleRate, ratio, format: 'int16' }),
    }
    const perform = (source: DeckSource): Promise<[Float32Array, Float32Array]> => performDeck(source, track.sampleRate, beatFrames, rate)
    const fxStretched = await perform(sources.stretched)
    const fxFloat = await perform(sources.float32)
    const fxInt16 = await perform(sources.int16)
    const fxGates = gatesOf('the deck through every effect', fxStretched, fxFloat, fxInt16, rate)
    note('deck-source', { mix: mixGates, effects: fxGates })
  },
  120000,
)

function maxDifference(a: readonly Float32Array[], b: readonly Float32Array[]): number {
  let worst = 0
  for (let c = 0; c < a.length; c++) for (let i = 0; i < a[c].length; i++) worst = Math.max(worst, Math.abs(a[c][i] - b[c][i]))
  return worst
}

/** Asserts the gates of 'deck-source' on one render three ways (no null test without `stretched`), and returns the figures. */
function gatesOf(label: string, stretched: Float32Array[] | null, float: Float32Array[], int16: Float32Array[], sampleRate: number): Record<string, number | string> {
  let energy = 0
  for (const v of float[0]) energy += v * v
  smokeAssert(energy / float[0].length > 1e-4, `${label}: the render is silent, so the gates would prove nothing`)
  const mismatches = stretched ? countMismatches(stretched, float) : Number.NaN
  if (stretched && mismatches !== 0) {
    let first = -1
    let worst = 0
    for (let c = 0; c < stretched.length; c++) {
      for (let i = 0; i < stretched[c].length; i++) {
        const d = Math.abs(stretched[c][i] - float[c][i])
        if (d > 0 && (first < 0 || i < first)) first = i
        worst = Math.max(worst, d)
      }
    }
    smokeAssert(false, `${label}: the Float32 source + plan differs from the whole stretched buffer in ${mismatches} samples (must be 0), from frame ${first} on, by up to ${worst}`)
  }
  const snr = compareSnr(float, int16, sampleRate)
  smokeAssert(snr.overall >= 88, `${label}: the Int16 source is ${snr.overall.toFixed(1)} dB from the Float32 one (gate 88 dB)`)
  const lag = bestLag(float[0], int16[0], 48, Math.round(0.5 * sampleRate), float[0].length - Math.round(0.5 * sampleRate))
  smokeAssert(lag === 0, `${label}: the Int16 render lines up ${lag} samples off the Float32 one`)
  const jumps = countDiscontinuities(float, int16)
  smokeAssert(jumps.count === 0, `${label}: ${jumps.count} discontinuities the Float32 render does not have (first at frame ${jumps.first})`)
  return {
    mismatches,
    snrDb: Math.round(snr.overall * 10) / 10,
    worstSecondDb: Math.round(snr.worstSecond * 10) / 10,
    worstSecondAt: `${snr.worstSecondAt.toFixed(0)} s`,
    lag,
    discontinuities: jumps.count,
  }
}

/**
 * Plays `source` on one deck worklet in an OfflineAudioContext with the slip effects engaged and released on exact
 * frames: rendering is suspended at each and resumed once the worklet has the commands (`sync`).
 */
async function performDeck(source: DeckSource, bufferRate: number, beatFrames: number, rate: number): Promise<[Float32Array, Float32Array]> {
  const seconds = 7
  const context = new OfflineAudioContext(2, seconds * rate, rate)
  await loadDeckWorklet(context)
  const node = new AudioWorkletNode(context, DECK_PROCESSOR_NAME, { numberOfInputs: 0, numberOfOutputs: 1, outputChannelCount: [2] })
  node.connect(context.destination)
  let syncId = 0
  const waiters = new Map<number, () => void>()
  node.port.onmessage = (event: MessageEvent<DeckReport>) => {
    if (event.data.type === 'synced') waiters.get(event.data.id)?.()
  }
  const send = async (commands: DeckCommand[], transfer: Transferable[] = []): Promise<void> => {
    commands.forEach((command, i) => node.port.postMessage(command, i === 0 ? transfer : []))
    const id = ++syncId
    await new Promise<void>((resolve) => {
      waiters.set(id, resolve)
      node.port.postMessage({ type: 'sync', id } satisfies DeckCommand)
    })
  }
  // A copy: the source is used for three renders.
  const own = cloneDeckSource(source)
  await send([{ type: 'load', source: own, sampleRate: bufferRate, beatFrames }, { type: 'start', contextFrame: 1003, bufferFrame: 4 * beatFrames + 0.375 }], deckSourceBuffers(own))
  const script: [number, DeckCommand[]][] = [
    [0.6, [{ type: 'pitch', rate: 2 }]],
    [1.1, [{ type: 'pitch', rate: null }]],
    [1.4, [{ type: 'pitch', rate: 0.5 }]],
    [1.7, [{ type: 'pitch', rate: null }]],
    [2.0, [{ type: 'loop', beats: 0.25 }]],
    [2.5, [{ type: 'loop', beats: 1 }]],
    [3.1, [{ type: 'loop', beats: 0.125 }]],
    [3.4, [{ type: 'loop', beats: null }]],
    [3.7, [{ type: 'brake', on: true, seconds: 0.4 }]],
    [4.3, [{ type: 'brake', on: false }]],
    [4.6, [{ type: 'scratchStart' }, { type: 'scratchMove', frames: -6000 }]],
    [4.8, [{ type: 'scratchMove', frames: 9000 }]],
    [5.0, [{ type: 'scratchMove', frames: -4000 }]],
    [5.2, [{ type: 'scratchEnd' }]],
    [5.5, [{ type: 'pitch', rate: 2 }, { type: 'loop', beats: 4 }]],
    [6.2, [{ type: 'loop', beats: null }, { type: 'pitch', rate: null }]],
    [6.5, [{ type: 'stop', contextFrame: Math.round(6.8 * rate) + 37 }]],
  ]
  for (const [sec, commands] of script) {
    const at = (Math.round((sec * rate) / 128) * 128) / rate
    void context.suspend(at).then(async () => {
      await send(commands)
      await context.resume()
    })
  }
  const rendered = await context.startRendering()
  node.port.postMessage({ type: 'dispose' } satisfies DeckCommand)
  return [rendered.getChannelData(0), rendered.getChannelData(1)]
}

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

    const fallback = clockFallbackOf(await window.selector.app.getInfo())
    const engine = new MixEngine({
      masterGain: 0,
      loadAudio: async (record) => {
        const track = (byId.get(record.id) as DemoRecord).track
        return { channels: track.channels, sampleRate: track.sampleRate, durationSec: track.channels[0].length / track.sampleRate }
      },
      // As the app's own engine has it in a smoke run: a machine without an output (or SELECTOR_SMOKE_NO_AUDIO=1) runs on the stand-in clock.
      clockFallback: () => fallback,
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

      // The clock must run: the context's own when there is an output, its stand-in when there is none.
      const simulated = engine.clockMode === 'simulated'
      smokeAssert(!(fallback === 'force' && !simulated), 'SELECTOR_SMOKE_NO_AUDIO=1 did not put the engine on the simulated clock')
      smokeAssert(!(fallback === 'none' && simulated), 'the engine runs on a simulated clock outside the smoke test')
      const clockStart = engine.nowMasterBeat()
      await wait(500)
      const advanced = engine.nowMasterBeat() - clockStart
      smokeAssert(advanced > 0.5 && advanced < 2.5, `the master clock (${engine.clockMode}) advanced ${advanced.toFixed(2)} beats in 0.5 s at ${targetBpm} BPM`)
      if (simulated) {
        await liveChecksWithoutAudio({ engine, events, first, second, transition, targetBpm, recordOf, analysisOf, advanced })
        return
      }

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

      await sharedAndWithheldDeckChecks({ engine, events, template: second, transition, recordOf, analysisOf, withAudio: true })

      note('engine-live', { clock: engine.clockMode, sampleRate: engine.sampleRate, beatsInHalfSecond: advanced, events: events.length })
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
 * Issue #16, step 2: the audio-memory ledger and its admission control, on the real engine and the real worklet
 * (or the stand-in clock with SELECTOR_SMOKE_NO_AUDIO=1). A ledger of its own on the low tier, its limit sized by
 * the budget's formula (two decks and one preparation) for these short records, so that:
 *
 * - a deck's preparation waits for the heavy-audio slot while something else (Prepare, here) holds it;
 * - a preparation that does not fit waits for the deck being handed back, and its wait is logged;
 * - a record no play waits for any more is not kept as a spare on the low tier, and that is logged;
 * - the ledger never goes over its limit (the engine's own smoke-only assertion), and is empty within 2 s of Stop in
 *   both audio modes (measured 25–250 ms on Windows, macOS and Linux, real and stand-in clock alike);
 * - the app window's renderer stays at or under #16's 700 MB target while this check's session plays, sampled every
 *   50 ms through `diagnostics.getMemory()` from the check's start to the ledger being empty after Stop. With
 *   SELECTOR_SMOKE_NO_AUDIO=1 the figure is reported, not gated (#16: the worklet runs on a stand-in clock there).
 *   This is the check's own peak, not the run's: the run-wide tripwire ('memory-run', SMOKE_RENDERER_PEAK_LIMIT_BYTES)
 *   covers the checks that decode or synthesise in the app window on purpose (memoryWatch.ts says which).
 */
export const MEMORY_BUDGET_RENDERER_PEAK_LIMIT_BYTES = 700 * MB
/** #16 C29: what the ledger may take to be empty after Stop (the decks' audio coming back from the worklet). */
export const MEMORY_BUDGET_EMPTY_AFTER_STOP_MS = 2000

registerSmokeCheck(
  'memory-budget',
  async () => {
    const memory = watchCheckMemory()
    let figures: MemoryWatchSummary | null = null
    const stopWatching = async (): Promise<MemoryWatchSummary> => (figures ??= await memory.stop())
    try {
      await memoryBudgetSession(stopWatching)
    } finally {
      await stopWatching()
    }
  },
  30000,
)

async function memoryBudgetSession(stopWatching: () => Promise<MemoryWatchSummary>): Promise<void> {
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
  const recordOf = (play: Play): SelectorRecord => (byId.get(play.recordId) as DemoRecord).record
  const analysisOf = (play: Play): RecordAnalysis => (byId.get(play.recordId) as DemoRecord).analysis

  const appInfo = await window.selector.app.getInfo()
  const fallback = clockFallbackOf(appInfo)
  const ledger = new AudioMemoryLedger(budgetFor(null, 'low'))
  const engine = new MixEngine({
    masterGain: 0,
    loadAudio: async (record) => {
      const track = (byId.get(record.id) as DemoRecord).track
      return { channels: track.channels, sampleRate: track.sampleRate, durationSec: track.channels[0].length / track.sampleRate }
    },
    clockFallback: () => fallback,
    memory: ledger,
    assertBudget: () => true,
    // These records start within seconds of each other; here the waits themselves are what is checked.
    urgentLeadBeats: Number.NEGATIVE_INFINITY,
  })
  const events: MixEngineEvent[] = []
  engine.subscribe((event) => events.push(event))
  const notices = (): string[] => events.flatMap((event) => (event.type === 'notice' ? [event.message] : []))
  try {
    await engine.prepareDeck(first, recordOf(first), analysisOf(first), { targetBpm })
    const deckBytes = ledger.usedBytes
    smokeAssert(deckBytes > 0 && ledger.snapshot().byKind.ready === deckBytes, `the prepared first deck is not in the ledger (${deckBytes} bytes)`)
    // The formula of the low tier, for these records: two decks, Prepare's audition of the longest record (what
    // audition.ts reserves for it) and the largest preparation, as the engine reserves it.
    const preparation = Math.max(...[first, second].map((play) => engine.estimatePreparation(recordOf(play), play, targetBpm).peakBytes))
    const auditionBytes = Math.max(...made.map((m) => auditionBytesFor(m.track.channels[0].length, Math.min(2, m.track.channels.length))))
    const limitBytes = 2 * Math.ceil(deckBytes * 1.1) + auditionBytes + preparation
    ledger.setBudget({ tier: 'low', limitBytes, systemMemoryBytes: null, forced: true })

    await engine.start(targetBpm)
    await engine.scheduleDeck(first)
    smokeAssert(ledger.snapshot().byKind.deck === deckBytes && ledger.snapshot().byKind.ready === 0, 'the deck on the worklet is not counted as a deck')

    // 1. Prepare holds the slot: the deck's preparation waits for it, then goes first and says so.
    const prepare = await ledger.admit({ entry: { id: 'smoke-audition', kind: 'audition', bytes: 0 }, priority: 'audition', platformDecode: false })
    const waiting = engine.prepareDeck(second, recordOf(second), analysisOf(second))
    await wait(300)
    smokeAssert(engine.getDeckState(second.id)?.status === 'preparing', `the deck did not wait for the slot (it is ${engine.getDeckState(second.id)?.status})`)
    smokeAssert(ledger.snapshot().waiting === 1, 'the deck is not queued for the slot')
    prepare.done()
    await waiting
    smokeAssert(notices().some((line) => line.includes('waited') && line.includes('another record to finish loading')), `the wait for the slot was not logged: ${notices().join(' | ')}`)

    // 2. Released before it went on a deck: on the low tier it is not kept for a reroll back, and that is logged.
    engine.releaseDeck(second.id)
    smokeAssert(engine.preparedBytes === 0, 'a spare was kept on the low tier')
    smokeAssert(notices().some((line) => line.startsWith('Not keeping') && line.includes('reroll back')), 'letting the spare go was not logged')
    smokeAssert(ledger.usedBytes === deckBytes, `the ledger holds ${ledger.usedBytes} bytes after the spare went, expected the one deck (${deckBytes})`)

    // 3. Two decks on the worklet: Prepare's audition loads at once although it may not go over while a set plays,
    //    and the next deck's preparation fits next to it (#16 step 6c; the low tier's old 2·D + P had no room).
    await engine.prepareDeck(second, recordOf(second), analysisOf(second))
    await engine.scheduleDeck(second)
    const twoDecks = ledger.usedBytes
    const auditionWaits: string[] = []
    const audition = await ledger.admit({
      entry: { id: 'smoke-audition-record', kind: 'audition', bytes: auditionBytes },
      priority: 'audition',
      platformDecode: false,
      mayExceed: () => false,
      onWait: (reason) => {
        if (reason) auditionWaits.push(reason)
      },
    })
    audition.done()
    smokeAssert(audition.reasons.length === 0 && auditionWaits.length === 0, `Prepare's audition waited during the set: ${audition.reasons.join(', ')}`)
    smokeAssert(!audition.overBudget, "Prepare's audition went over the budget during the set")
    const nextPreparation = await ledger.admit({ entry: { id: 'smoke-next-preparation', kind: 'preparing', bytes: preparation }, priority: 'deck', platformDecode: false, canFreeBytes: () => false })
    nextPreparation.done()
    smokeAssert(nextPreparation.reasons.length === 0 && !nextPreparation.overBudget, `the next preparation did not fit next to the audition (${nextPreparation.reasons.join(', ')}${nextPreparation.overBudget ? ', over the budget' : ''})`)
    smokeAssert(ledger.usedBytes <= ledger.limitBytes, `two decks, the audition and a preparation hold ${megabytesText(ledger.usedBytes)}, over ${megabytesText(ledger.limitBytes)}`)
    smokeAssert(ledger.peakBytes <= ledger.limitBytes, `the ledger peaked at ${megabytesText(ledger.peakBytes)} with the audition, over its limit of ${megabytesText(ledger.limitBytes)}`)
    const auditionPeak = ledger.peakBytes
    ledger.release('smoke-next-preparation')
    ledger.release('smoke-audition-record')

    // 4. A preparation that does not fit waits for the deck being handed back. The limit is narrowed so that the
    //    released deck's audio must come back first; nothing but that deck can free the room.
    ledger.setBudget({ tier: 'low', limitBytes: twoDecks + preparation - 1, systemMemoryBytes: null, forced: true })
    engine.releaseDeck(second.id)
    const waitsBefore = ledger.snapshot().stats.waits
    await engine.prepareDeck(second, recordOf(second), analysisOf(second))
    smokeAssert(ledger.snapshot().stats.waits === waitsBefore + 1, 'the preparation did not wait for the released deck')
    smokeAssert(notices().some((line) => line.includes('waited') && line.endsWith('for memory.')), `the wait for memory was not logged: ${notices().join(' | ')}`)
    smokeAssert(ledger.snapshot().stats.overBudget === 0, 'a preparation went over the budget although waiting could free the room')
    await engine.scheduleDeck(second)

    const peak = ledger.peakBytes
    smokeAssert(engine.budgetViolation === null, engine.budgetViolation ?? '')
    // Against the formula's limit: step 4 narrowed it below what step 3 held (its own over-budget count is checked there).
    smokeAssert(peak <= limitBytes, `the ledger peaked at ${megabytesText(peak)} over its limit of ${megabytesText(limitBytes)}`)

    // 5. Stop: the decks' audio comes back from the worklet and the ledger is empty again.
    const clock = engine.clockMode
    engine.stop()
    const stoppedAt = performance.now()
    await smokeWaitFor('the ledger to be empty after Stop', () => ledger.usedBytes === 0, MEMORY_BUDGET_EMPTY_AFTER_STOP_MS)
    const emptyAfterStopMs = Math.round(performance.now() - stoppedAt)

    // 6. The renderer during this session (see above).
    const figures = await stopWatching()
    const rendererPeak = figures.rendererPeakBytes
    const gated = !appInfo.smokeNoAudio
    smokeAssert(rendererPeak !== null, "the app window's renderer was not in the memory figures")
    if (gated) {
      smokeAssert(
        rendererPeak <= MEMORY_BUDGET_RENDERER_PEAK_LIMIT_BYTES,
        `the app window's renderer peaked at ${megabytesText(rendererPeak)} (${figures.metric}) during this session, over #16's ${megabytesText(MEMORY_BUDGET_RENDERER_PEAK_LIMIT_BYTES)}`,
      )
    }
    note('memory-budget', {
      clock,
      rendererPeakMB: Math.round(rendererPeak / MB),
      rendererMedianMB: figures.rendererMedianBytes === null ? null : Math.round(figures.rendererMedianBytes / MB),
      rendererMetric: figures.metric,
      rendererSamples: figures.samples,
      rendererGated: gated,
      limitMB: +(limitBytes / 1e6).toFixed(2),
      auditionMB: +(auditionBytes / 1e6).toFixed(2),
      withAuditionPeakMB: +(auditionPeak / 1e6).toFixed(2),
      peakMB: +(peak / 1e6).toFixed(2),
      emptyAfterStopMs,
      stats: ledger.snapshot().stats,
    })
  } finally {
    await engine.dispose()
  }
}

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

      // Issue #16, step 4: a deck's window of a WAV record, read by range through the media protocol by the deck
      // worker itself, is sample for sample that part of the whole decode. This is the only place the worker's own
      // fetch of selector-media:// (and the protocol's 206 answers to it) is exercised in the built app.
      {
        const id = playlist.recordIds[0]
        const record = useLibrary.getState().library.records.find((r) => r.id === id)
        smokeAssert(record?.audio?.format === 'wav', `the demo record is ${record?.audio?.format}, not the WAV the windowed decode needs`)
        const window = await loadRecordWindow(id, { fromSec: 1.25, toSec: 3.5 }, record.audio.importedAt)
        const whole = await loadRecordAudio(id, record.audio.importedAt, record.title)
        const start = Math.floor(1.25 * whole.sampleRate)
        const end = Math.ceil(3.5 * whole.sampleRate)
        smokeAssert(window.sampleRate === whole.sampleRate, `the window is at ${window.sampleRate} Hz, the whole record at ${whole.sampleRate} Hz`)
        smokeAssert(window.startFrame === start && window.channels[0].length === end - start, `the window holds frames ${window.startFrame}+${window.channels[0].length}, expected ${start}–${end}`)
        smokeAssert(window.totalFrames === whole.channels[0].length, `the window says the record has ${window.totalFrames} frames, the whole decode ${whole.channels[0].length}`)
        smokeAssert(window.channels.length === whole.channels.length, `the window has ${window.channels.length} channels, the record ${whole.channels.length}`)
        for (let c = 0; c < window.channels.length; c++) {
          const a = window.channels[c]
          const b = whole.channels[c]
          for (let i = 0; i < a.length; i++) {
            if (!Object.is(a[i], b[start + i])) smokeAssert(false, `the window differs from the whole decode at channel ${c}, frame ${start + i}: ${a[i]} vs ${b[start + i]}`)
          }
        }
        note('windowed-pcm', { frames: end - start, sampleRate: window.sampleRate })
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
