/**
 * "Add demo records": fills a local playlist with synthesized records that
 * are fully prepared (grid, meter, labels, Prime Drop, analysis), so a new
 * user can press Perform before owning a single real record.
 *
 * The synth knows its own tempo, structure and key exactly, so the
 * preparation written here is what a careful human would have set.
 */
import { analyzeStructure } from '@core/structure'
import { analysisKeyFor } from '@shared/grid'
import type { SynthOptions, SynthSection } from '@dsp/synth'
import { DEMO_ARTIST, type Marker, type Playlist, type PlaylistId, type Preparation, type SelectorRecord } from '@shared/types'
import { useLibrary } from '../state/library'
import { analyzeRecordNow, pauseBackgroundAnalysis } from './analysisService'
import { getDspClient } from './dspClient'
import type { SynthResult } from './dspProtocol'

export const DEMO_PLAYLIST_NAME = 'Demo Crate'
export { DEMO_ARTIST }

export interface DemoSpec {
  title: string
  bpm: number
  /** Pitch class of the tonic, 0 = C. */
  keyTonic: number
  mode: 'major' | 'minor'
  seed: number
  structure: SynthSection[]
}

/** Eight bars in, sixteen of Prime Drop, twenty out: room for a full transition on either side. */
const LONG_OUT: SynthSection[] = [
  { kind: 'intro', bars: 4 },
  { kind: 'break', bars: 8 },
  { kind: 'drop', bars: 8 },
  { kind: 'break', bars: 8 },
  { kind: 'drop', bars: 16, prime: true },
  { kind: 'break', bars: 8 },
  { kind: 'drop', bars: 8 },
  { kind: 'outro', bars: 4 },
]
/** A longer runway in (sixteen bars), a shorter first drop. */
const LONG_IN: SynthSection[] = [
  { kind: 'intro', bars: 8 },
  { kind: 'break', bars: 4 },
  { kind: 'drop', bars: 4 },
  { kind: 'break', bars: 16 },
  { kind: 'drop', bars: 16, prime: true },
  { kind: 'break', bars: 4 },
  { kind: 'drop', bars: 8 },
  { kind: 'outro', bars: 8 },
]

/**
 * Tempos spread around the default 126 BPM. Keys: the first four are
 * neighbours on the Camelot wheel (8A, 9A, 8B, 7A) and mix harmonically; the
 * last two (11A, 5B) clash with them, so the selector has something to avoid.
 */
export const DEMO_SPECS: readonly DemoSpec[] = [
  { title: 'Night Drive', bpm: 124, keyTonic: 9, mode: 'minor', seed: 101, structure: LONG_OUT },
  { title: 'Glass Garden', bpm: 126, keyTonic: 4, mode: 'minor', seed: 202, structure: LONG_IN },
  { title: 'Low Tide', bpm: 122, keyTonic: 0, mode: 'major', seed: 303, structure: LONG_OUT },
  { title: 'Ferric', bpm: 128, keyTonic: 2, mode: 'minor', seed: 404, structure: LONG_IN },
  { title: 'Halogen', bpm: 130, keyTonic: 6, mode: 'minor', seed: 505, structure: LONG_OUT },
  { title: 'Paper Moons', bpm: 125, keyTonic: 3, mode: 'major', seed: 606, structure: LONG_IN },
]

export type DemoStage = 'synthesizing' | 'importing' | 'analysing' | 'done'

export interface DemoProgress {
  /** 0-based index of the record being worked on. */
  index: number
  total: number
  title: string
  stage: DemoStage
  /** 0..1 over the whole job. */
  fraction: number
}

export const demoSynthOptions = (spec: DemoSpec): SynthOptions => ({
  bpm: spec.bpm,
  bars: 0,
  keyTonic: spec.keyTonic,
  mode: spec.mode,
  seed: spec.seed,
  structure: spec.structure,
  // A little silence before beat 0, as on a real file: the grid's first beat is not the first sample.
  firstBeatSec: 0.08,
})

/** The complete, confirmed preparation of a synthesized track (README 8a–8d), from what the synth knows about itself. */
export function demoPreparation(track: Pick<SynthResult, 'grid' | 'markers' | 'primeDropBeat'>): Preparation {
  const markers: Marker[] = track.markers.map((marker, index) => ({ id: `demo-${index + 1}`, beat: marker.beat, kind: marker.kind }))
  const prime = markers.find((marker) => marker.kind === 'drop' && marker.beat === track.primeDropBeat)
  if (!prime) throw new Error('The demo track has no Prime Drop.')
  return {
    grid: { bpm: track.grid.bpm, firstBeatSec: track.grid.firstBeatSec },
    meter: { beatsPerBar: 4, beatUnit: 4, downbeatOffset: 0 },
    markers,
    primeDropMarkerId: prime.id,
    confirmed: true,
    notes: 'Synthesized demo record.',
  }
}

const library = (): ReturnType<typeof useLibrary.getState>['library'] => useLibrary.getState().library

function findDemoPlaylist(name: string): Playlist | undefined {
  return library().playlists.find((playlist) => playlist.provider === 'local' && playlist.name === name)
}

function findDemoRecord(playlist: Playlist, spec: DemoSpec): SelectorRecord | undefined {
  const { records } = library()
  return playlist.recordIds
    .map((id) => records.find((record) => record.id === id))
    .find((record): record is SelectorRecord => record !== undefined && record.title === spec.title && record.artists.includes(DEMO_ARTIST))
}

/** True when the record is ready to play exactly as the demo would leave it. */
function isComplete(record: SelectorRecord): boolean {
  const grid = record.prep.grid
  return Boolean(record.audio && record.prep.confirmed && grid && record.analysisKey === analysisKeyFor(grid) && analyzeStructure(record.prep, 0).valid)
}

/** The library store learns of changes through push events; wait until it has caught up with a call's result. */
async function untilInStore(what: string, probe: () => boolean, timeoutMs = 5000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (!probe()) {
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}.`)
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
}

export interface CreateDemoOptions {
  onProgress?: (progress: DemoProgress) => void
  /** Records to make; defaults to the six of DEMO_SPECS. */
  specs?: readonly DemoSpec[]
  /** Defaults to DEMO_PLAYLIST_NAME. */
  playlistName?: string
}

/**
 * Creates (or completes) the "Demo Crate" playlist with six synthesized,
 * fully prepared records. Idempotent: records that already exist are reused,
 * and only what is missing (audio, preparation, analysis) is redone. Resolves
 * to the playlist id.
 */
export async function createDemoRecords(options: CreateDemoOptions = {}): Promise<PlaylistId> {
  const specs = options.specs ?? DEMO_SPECS
  const playlistName = options.playlistName ?? DEMO_PLAYLIST_NAME
  const api = window.selector.library
  await useLibrary.getState().init()
  // This flow analyses its records itself, with the grid already known; the background queue must not get there first.
  const resume = pauseBackgroundAnalysis()
  try {
    let playlist = findDemoPlaylist(playlistName)
    if (!playlist) {
      const created = await api.createLocalPlaylist(playlistName)
      await untilInStore('the demo playlist to appear', () => library().playlists.some((p) => p.id === created.id))
      playlist = created
    }
    const playlistId = playlist.id
    const total = specs.length
    const report = (index: number, stage: DemoStage, within: number): void => {
      options.onProgress?.({ index, total, title: specs[Math.min(index, total - 1)].title, stage, fraction: Math.min(1, (index + within) / total) })
    }

    for (let index = 0; index < total; index++) {
      const spec = specs[index]
      const current = (): Playlist => library().playlists.find((p) => p.id === playlistId) ?? (playlist as Playlist)
      let record = findDemoRecord(current(), spec)
      if (record && isComplete(record)) {
        report(index, 'done', 1)
        continue
      }

      report(index, 'synthesizing', 0)
      // The synth is deterministic, so synthesizing again yields the very track an existing record was made from.
      const track = await getDspClient().synth(demoSynthOptions(spec), { wav: !record?.audio })
      const prep = demoPreparation(track)

      if (!record?.audio) {
        report(index, 'importing', 0.3)
        if (!track.wav) throw new Error(`The demo track "${spec.title}" could not be encoded.`)
        if (record) {
          // A demo record that lost its audio cannot be re-filled from memory through the bridge; replace it.
          await api.deleteRecord(record.id)
        }
        const imported = await api.importBuffer(playlistId, { fileName: `${spec.title}.wav`, data: track.wav, title: spec.title, artists: [DEMO_ARTIST] })
        await untilInStore(`"${spec.title}" to appear in the library`, () => library().records.some((r) => r.id === imported.id))
        record = imported
      }
      const recordId = record.id

      // Preparation first, so the analysis is computed against (and keyed to) the true grid.
      await api.savePrep(recordId, prep)
      await untilInStore(`the preparation of "${spec.title}" to be saved`, () => library().records.find((r) => r.id === recordId)?.prep.confirmed === true)

      report(index, 'analysing', 0.45)
      await analyzeRecordNow(recordId, { grid: prep.grid })
      await untilInStore(`the analysis of "${spec.title}" to be saved`, () => {
        const saved = library().records.find((r) => r.id === recordId)
        return saved !== undefined && isComplete(saved)
      })
      report(index, 'done', 1)
    }
    return playlistId
  } finally {
    resume()
  }
}
