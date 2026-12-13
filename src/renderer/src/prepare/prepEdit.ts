/**
 * Reducers for everything the human edits while preparing a record (README
 * 8a–8d). Each takes a Preparation and returns a new one — or the very same
 * object when nothing changed, which is how the undo history knows to skip it.
 *
 * Any change to the grid, the meter or the labels withdraws the human's
 * sign-off (`confirmed`): the record must be confirmed again before it plays.
 * Validation is not done here; that is core's `analyzeStructure`.
 */
import { MAX_BPM, MIN_BPM, beatDurationSec, beatToSec } from '@core/grid'
import type { BeatGrid, Marker, MarkerId, MarkerKind, Meter, Preparation } from '@shared/types'
import { roundSec, sameGrid } from './gridMath'

export const DEFAULT_METER: Meter = { beatsPerBar: 4, beatUnit: 4, downbeatOffset: 0 }

const mod = (a: number, n: number): number => ((a % n) + n) % n

let idCounter = 0
/** Ids only need to be unique within one record; time + counter keeps them so across sessions. */
export function newMarkerId(): MarkerId {
  idCounter = (idCounter + 1) % 1296
  return `m-${Date.now().toString(36)}-${idCounter.toString(36)}`
}

function structural(prep: Preparation, patch: Partial<Preparation>): Preparation {
  const next: Preparation = { ...prep, ...patch, confirmed: false }
  // "Accepted without being heard" describes a sign-off; with the sign-off gone there is nothing left for it to say.
  delete next.quick
  return next
}

const byBeat = (a: Marker, b: Marker): number => a.beat - b.beat

/**
 * The label as the human's own: a suggestion stops being one the moment the human moves it, changes its kind,
 * names it or designates it (README 8c: the human expert labels; what they have handled is theirs).
 */
export function touched(marker: Marker): Marker {
  if (!marker.suggested) return marker
  const next: Marker = { id: marker.id, beat: marker.beat, kind: marker.kind }
  if (marker.label) next.label = marker.label
  return next
}

function withoutPrime(prep: Preparation): Preparation {
  const next = { ...prep }
  delete next.primeDropMarkerId
  return next
}

export function findMarker(prep: Preparation, id: MarkerId | undefined): Marker | undefined {
  return id === undefined ? undefined : prep.markers.find((m) => m.id === id)
}

export function markerAtBeat(prep: Preparation, beat: number): Marker | undefined {
  return prep.markers.find((m) => m.beat === beat)
}

/**
 * Labels `beat` as a Drop or a Break. A beat carries one label (README 8c), so
 * labelling a beat that already has the other kind changes that label instead
 * of stacking a second one. Returns the id of the label now on the beat.
 */
export function addMarker(prep: Preparation, beat: number, kind: MarkerKind, id: MarkerId = newMarkerId()): { prep: Preparation; markerId: MarkerId | undefined } {
  if (!Number.isInteger(beat) || beat < 0) return { prep, markerId: undefined }
  const existing = markerAtBeat(prep, beat)
  if (existing) {
    // Pressing D or B on a suggestion of that kind is the human agreeing with it.
    if (existing.kind === kind) return { prep: existing.suggested ? acceptMarker(prep, existing.id) : prep, markerId: existing.id }
    return { prep: setMarkerKind(prep, existing.id, kind), markerId: existing.id }
  }
  const markers = [...prep.markers, { id, beat, kind }].sort(byBeat)
  return { prep: structural(prep, { markers }), markerId: id }
}

/** Moves a label to another beat; refused (unchanged) when that beat already has one. */
export function moveMarker(prep: Preparation, id: MarkerId, beat: number): Preparation {
  const marker = findMarker(prep, id)
  if (!marker || !Number.isInteger(beat) || beat < 0 || marker.beat === beat) return prep
  if (prep.markers.some((m) => m.id !== id && m.beat === beat)) return prep
  const markers = prep.markers.map((m) => (m.id === id ? { ...touched(m), beat } : m)).sort(byBeat)
  return structural(prep, { markers })
}

export function deleteMarker(prep: Preparation, id: MarkerId): Preparation {
  if (!findMarker(prep, id)) return prep
  const next = structural(prep, { markers: prep.markers.filter((m) => m.id !== id) })
  return prep.primeDropMarkerId === id ? withoutPrime(next) : next
}

export function setMarkerKind(prep: Preparation, id: MarkerId, kind: MarkerKind): Preparation {
  const marker = findMarker(prep, id)
  if (!marker || marker.kind === kind) return prep
  const next = structural(prep, { markers: prep.markers.map((m) => (m.id === id ? { ...touched(m), kind } : m)) })
  // Only a Drop can be the Prime Drop (README 8d).
  return prep.primeDropMarkerId === id && kind !== 'drop' ? withoutPrime(next) : next
}

export function toggleMarkerKind(prep: Preparation, id: MarkerId): Preparation {
  const marker = findMarker(prep, id)
  return marker ? setMarkerKind(prep, id, marker.kind === 'drop' ? 'break' : 'drop') : prep
}

/** Takes a suggestion as it stands. Nothing about the structure changes, so the sign-off is not touched. */
export function acceptMarker(prep: Preparation, id: MarkerId): Preparation {
  const marker = findMarker(prep, id)
  if (!marker?.suggested) return prep
  return { ...prep, markers: prep.markers.map((m) => (m.id === id ? touched(m) : m)) }
}

/** A label's text says nothing about the structure, so it does not withdraw the sign-off. */
export function setMarkerLabel(prep: Preparation, id: MarkerId, label: string): Preparation {
  const marker = findMarker(prep, id)
  const text = label.trim().slice(0, 200)
  if (!marker || (marker.label ?? '') === text) return prep
  const markers = prep.markers.map((m) => {
    if (m.id !== id) return m
    const next: Marker = { id: m.id, beat: m.beat, kind: m.kind }
    if (text) next.label = text
    return next
  })
  return { ...prep, markers }
}

/** Designates the Prime Drop (README 8d). Only a Drop qualifies; anything else leaves the preparation unchanged. */
export function setPrimeDrop(prep: Preparation, id: MarkerId): Preparation {
  const marker = findMarker(prep, id)
  if (!marker || marker.kind !== 'drop' || prep.primeDropMarkerId === id) return prep
  // Designating a suggested Drop is the human accepting it: it is theirs from here on.
  return structural(prep, { primeDropMarkerId: id, markers: marker.suggested ? prep.markers.map((m) => (m.id === id ? touched(m) : m)) : prep.markers })
}

/**
 * Sets the grid. Labels keep their beat numbers, i.e. they move with the grid:
 * that is what nudging and stretching are for. If the grid slides so far left
 * that most of beat 0 falls before the start of the file, beats are renumbered
 * so beat 0 is the first one that is really in the audio.
 */
export function setGrid(prep: Preparation, grid: BeatGrid): Preparation {
  const next: BeatGrid = { bpm: grid.bpm, firstBeatSec: roundSec(grid.firstBeatSec) }
  if (sameGrid(prep.grid, next)) return prep
  return renumberFromFirstAudibleBeat(structural(prep, { grid: next }))
}

function renumberFromFirstAudibleBeat(prep: Preparation): Preparation {
  const grid = prep.grid
  if (!grid || !(grid.bpm > 0)) return prep
  const beat = beatDurationSec(grid)
  if (grid.firstBeatSec >= -beat / 2) return prep
  let dropped = Math.ceil((-beat / 2 - grid.firstBeatSec) / beat)
  // Never push a label below beat 0; a grid that stays slightly early is the lesser evil.
  const firstLabel = prep.markers.reduce((min, m) => Math.min(min, m.beat), Number.MAX_SAFE_INTEGER)
  dropped = Math.min(dropped, firstLabel)
  if (dropped <= 0) return prep
  return renumberBeats({ ...prep, grid: { bpm: grid.bpm, firstBeatSec: roundSec(beatToSec(grid, dropped)) } }, -dropped)
}

/** Adds `delta` to every beat number (labels and downbeat), for when beat 0 itself is redefined. */
function renumberBeats(prep: Preparation, delta: number): Preparation {
  const markers = prep.markers.map((m) => ({ ...m, beat: m.beat + delta }))
  const next: Preparation = { ...prep, markers }
  if (prep.meter) next.meter = { ...prep.meter, downbeatOffset: mod(prep.meter.downbeatOffset + delta, prep.meter.beatsPerBar) }
  return next
}

/**
 * Declares `sec` to be record beat 0. Labels stay on the beat nearest to where
 * they were (they are renumbered, not dragged along). Null when a label sits
 * before that point: beat numbers cannot be negative.
 */
export function setFirstBeatAt(prep: Preparation, sec: number): Preparation | null {
  const grid = prep.grid
  if (!grid) return null
  const first = roundSec(sec)
  const delta = Math.round(((grid.firstBeatSec - first) * grid.bpm) / 60)
  if (prep.markers.some((m) => m.beat + delta < 0)) return null
  const next: BeatGrid = { bpm: grid.bpm, firstBeatSec: first }
  if (sameGrid(grid, next)) return prep
  return renumberBeats(structural(prep, { grid: next }), delta)
}

/**
 * A tempo change bigger than this share is a correction (the detector read
 * 116 where the record is 174), and labels are moved to stay on their audio.
 * Smaller ones are fine-tuning a drifting grid, and labels keep their beat
 * numbers so they follow the grid onto the kick.
 */
export const RETIME_ABOVE = 0.01

/**
 * Sets the grid. For a correction of the tempo (see RETIME_ABOVE) every label
 * keeps its place in the audio: it moves to the beat now nearest to where it
 * was heard, a label that sat on a bar line to the nearest bar line, and the
 * downbeat with them. Otherwise it is `setGrid`. A Prime Drop that collides
 * with an earlier label is let go, as when halving the tempo.
 */
export function setTempo(prep: Preparation, grid: BeatGrid): Preparation {
  const old = prep.grid
  if (!old || !(old.bpm > 0) || !(grid.bpm > 0) || Math.abs(grid.bpm / old.bpm - 1) <= RETIME_ABOVE) return setGrid(prep, grid)
  const next: BeatGrid = { bpm: grid.bpm, firstBeatSec: roundSec(grid.firstBeatSec) }
  const meter = prep.meter ?? DEFAULT_METER
  const bar = meter.beatsPerBar
  const beatAt = (beat: number): number => ((old.firstBeatSec + (beat * 60) / old.bpm - next.firstBeatSec) * next.bpm) / 60
  const downbeat = beatAt(meter.downbeatOffset)
  const offset = mod(Math.round(downbeat), bar)
  const taken = new Set<number>()
  const markers: Marker[] = []
  let primeLost = false
  for (const marker of [...prep.markers].sort(byBeat)) {
    const exact = beatAt(marker.beat)
    const onBar = mod(marker.beat - meter.downbeatOffset, bar) === 0
    const beat = onBar ? Math.round((exact - offset) / bar) * bar + offset : Math.round(exact)
    if (beat < 0 || taken.has(beat)) {
      if (marker.id === prep.primeDropMarkerId) primeLost = true
      continue
    }
    taken.add(beat)
    markers.push({ ...marker, beat })
  }
  let result = structural(prep, { grid: next, markers })
  if (prep.meter || offset !== meter.downbeatOffset) result.meter = { ...meter, downbeatOffset: offset }
  if (primeLost) result = withoutPrime(result)
  return renumberFromFirstAudibleBeat(result)
}

/**
 * The first beat for a new phase found at `bpm`, moved by whole beats to the one nearest `current`, so that
 * a re-found phase nudges the grid onto the attacks instead of jumping it by a beat.
 */
export function nearestPhase(found: number, current: number, bpm: number): number {
  const period = 60 / bpm
  const shift = mod(found - current + period / 2, period) - period / 2
  return current + shift
}

/**
 * Doubles or halves the tempo (the detector's classic mistake). The audio
 * under each label does not move, so beat numbers are scaled with the tempo;
 * when halving, a label on an odd beat lands on the nearest surviving beat.
 */
export function scaleTempo(prep: Preparation, factor: 2 | 0.5): Preparation {
  const grid = prep.grid
  if (!grid) return prep
  // Kept to four decimals rather than the field's two: halving 124.01 must double back to 124.01.
  const bpm = Math.round(grid.bpm * factor * 1e4) / 1e4
  if (bpm < MIN_BPM || bpm > MAX_BPM) return prep
  const taken = new Set<number>()
  const markers: Marker[] = []
  let primeLost = false
  for (const marker of prep.markers) {
    const beat = Math.round(marker.beat * factor)
    if (taken.has(beat)) {
      // Two labels one beat apart collapse onto one beat when halving; the earlier one wins.
      if (marker.id === prep.primeDropMarkerId) primeLost = true
      continue
    }
    taken.add(beat)
    markers.push({ ...marker, beat })
  }
  let next = structural(prep, { grid: { bpm, firstBeatSec: grid.firstBeatSec }, markers })
  if (prep.meter) {
    next.meter = { ...prep.meter, downbeatOffset: mod(Math.round(prep.meter.downbeatOffset * factor), prep.meter.beatsPerBar) }
  }
  if (primeLost) next = withoutPrime(next)
  return next
}

export function setMeter(prep: Preparation, patch: Partial<Meter>): Preparation {
  const current = prep.meter ?? DEFAULT_METER
  const beatsPerBar = Math.max(1, Math.min(64, Math.round(patch.beatsPerBar ?? current.beatsPerBar)))
  const beatUnit = Math.max(1, Math.min(64, Math.round(patch.beatUnit ?? current.beatUnit)))
  const downbeatOffset = mod(Math.round(patch.downbeatOffset ?? current.downbeatOffset), beatsPerBar)
  if (prep.meter && prep.meter.beatsPerBar === beatsPerBar && prep.meter.beatUnit === beatUnit && prep.meter.downbeatOffset === downbeatOffset) {
    return prep
  }
  return structural(prep, { meter: { beatsPerBar, beatUnit, downbeatOffset } })
}

/** Makes `beat` the first beat of a bar (README 8b). */
export function setDownbeatAt(prep: Preparation, beat: number): Preparation {
  const meter = prep.meter ?? DEFAULT_METER
  return setMeter(prep, { downbeatOffset: mod(Math.round(beat), meter.beatsPerBar) })
}

/** Field-by-field equality, for deciding whether there is anything to save. */
export function samePrep(a: Preparation, b: Preparation): boolean {
  if (a === b) return true
  if (a.confirmed !== b.confirmed || a.primeDropMarkerId !== b.primeDropMarkerId || (a.notes ?? '') !== (b.notes ?? '')) return false
  if (Boolean(a.confirmed && a.quick) !== Boolean(b.confirmed && b.quick)) return false
  if (!sameGrid(a.grid, b.grid)) return false
  if (!a.meter !== !b.meter) return false
  if (a.meter && b.meter && (a.meter.beatsPerBar !== b.meter.beatsPerBar || a.meter.beatUnit !== b.meter.beatUnit || a.meter.downbeatOffset !== b.meter.downbeatOffset)) {
    return false
  }
  if (a.markers.length !== b.markers.length) return false
  return a.markers.every((m, i) => {
    const other = b.markers[i]
    return m.id === other.id && m.beat === other.beat && m.kind === other.kind && (m.label ?? '') === (other.label ?? '') && !m.suggested === !other.suggested
  })
}
