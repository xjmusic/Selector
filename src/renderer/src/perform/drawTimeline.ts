/**
 * Painting of the Perform timeline (README 10). One call draws one frame from
 * the plan (`TimelineScene`, replaced when the session changes) and from what
 * is true this instant (`TimelineLive`, read from the engine per frame).
 * Only what is inside the view is touched, so a frame costs the same at bar 4
 * and at bar 4000.
 */
import { isBarStart } from '@core/grid'
import { masterBeatOf, playEndMasterBeat, playStartMasterBeat, recordBeatOf } from '@core/timeline'
import { BANDS } from '@shared/types'
import type { Band, BeatGrid, MarkerId, Meter, Play, PlayId, Section, SectionRole, Transition, TransitionId, WaveformData } from '@shared/types'
import type { DeckEffect } from '../engine/deckCore'
import type { HoldView, LockInfo } from '../session/store'
import { HANDLE_LABEL, HANDLE_RADIUS, HOVER_RING_RADIUS, editedBands, handlePoint, levelY, rampPoints, type Handle } from './handles'
import { gainBreakpoints, plannedGain, soloSpan, type PlayTransitions } from './mixModel'
import { flagText, sectionLabel } from './recordFacts'
import {
  formatBarBeat,
  formatElapsed,
  layoutTimeline,
  playheadX,
  pxPerBeat,
  rulerLod,
  visibleBeatRange,
  xOfBeat,
  type LaneIndex,
  type TimelineLayout,
  type TimelineView,
} from './timelineMath'
import { bucketRange, columnMapping, peakOf } from './waveCols'

export interface Palette {
  surface0: string
  surface1: string
  surface2: string
  surface3: string
  surface4: string
  border: string
  borderStrong: string
  text1: string
  text2: string
  text3: string
  accent: string
  warn: string
  danger: string
  band: Record<Band, string>
  drop: string
  break: string
  prime: string
  playhead: string
  fontMono: string
  fontUi: string
}

/** Colours come from the design tokens, never from literals, so the canvas follows the stylesheet. */
export function readPalette(): Palette {
  const style = getComputedStyle(document.documentElement)
  const token = (name: string): string => style.getPropertyValue(name).trim()
  return {
    surface0: token('--surface-0'),
    surface1: token('--surface-1'),
    surface2: token('--surface-2'),
    surface3: token('--surface-3'),
    surface4: token('--surface-4'),
    border: token('--border'),
    borderStrong: token('--border-strong'),
    text1: token('--text-1'),
    text2: token('--text-2'),
    text3: token('--text-3'),
    accent: token('--accent'),
    warn: token('--warn'),
    danger: token('--danger'),
    band: { low: token('--band-low'), mid: token('--band-mid'), high: token('--band-high') },
    drop: token('--marker-drop'),
    break: token('--marker-break'),
    prime: token('--marker-prime'),
    playhead: token('--playhead'),
    fontMono: token('--font-mono'),
    fontUi: token('--font-ui'),
  }
}

export type PlayRole = 'past' | 'outgoing' | 'current' | 'upcoming'

export interface PlayScene {
  play: Play
  lane: LaneIndex
  title: string
  role: PlayRole
  grid: BeatGrid | null
  meter: Meter
  sections: readonly Section[]
  /** The human's marker labels by marker id, written on the flags as on the Prepare canvas. */
  labels: ReadonlyMap<MarkerId, string>
  waveform: WaveformData | null
  links: PlayTransitions
  /** Shown instead of the role while the deck is not ready ("preparing 40%", "failed"). */
  deckNote?: string
}

export interface TimelineScene {
  plays: PlayScene[]
  transitions: Transition[]
  holds: Record<TransitionId, HoldView>
  targetBpm: number
  /** Bar length of the master ruler. */
  beatsPerBar: number
  running: boolean
}

export interface TimelineLive {
  lock: LockInfo | null
  handles: readonly Handle[]
  /** What the human's knobs have each band of a deck at, 0..1. */
  userGains: ReadonlyMap<PlayId, Record<Band, number>>
  /** Decks whose read head is away from where the clock says, while an effect is held. */
  effects: ReadonlyMap<PlayId, { effect: DeckEffect; masterBeat: number }>
  hoverId: string | null
  dragId: string | null
}

const BAND_LABEL: Record<Band, string> = { low: 'LOW', mid: 'MID', high: 'HIGH' }
const AUTO_ORDER: readonly Band[] = ['high', 'mid', 'low']
const GUTTER_W = 40
/** Under the LOW lane and in its colour, "MATCH" reads as the low match; the pointer gets the long version. */
const LOW_MATCH_LABEL = 'MATCH'
/** What the strip under the transition shows, for the pointer that hovers its label. */
export const LOW_MATCH_TITLE =
  'Low match: how alike the two records’ bass patterns are, bar by bar (1.00 = the same kick and bass rhythm). The lows are swapped where it is highest.'
/** True when (x, y) is over the label of the low-match strip. */
export function overLowMatchLabel(layout: TimelineLayout, x: number, y: number): boolean {
  return x < GUTTER_W && y >= layout.similarity.y && y < layout.similarity.y + layout.similarity.h
}
/** Average advance of a flag character (700 9.5px UI font), for fitting a label to its section. */
const FLAG_CHAR_W = 6

const FLAG_TEXT: Record<SectionRole, string> = {
  intro: '',
  drop: 'DROP',
  break: 'BREAK',
  'preprime-break': 'PREPRIME BREAK',
  'prime-drop': '★ PRIME DROP · SOLO',
  'postprime-break': 'POSTPRIME BREAK',
}

const ROLE_TEXT: Record<PlayRole, string> = { past: 'PLAYED', outgoing: 'OUT', current: 'NOW', upcoming: 'NEXT' }

function roleColor(palette: Palette, role: SectionRole): string {
  if (role === 'prime-drop' || role === 'preprime-break' || role === 'postprime-break') return palette.prime
  if (role === 'drop') return palette.drop
  if (role === 'intro') return palette.text3
  return palette.break
}

function sectionTint(role: SectionRole): number {
  if (role === 'prime-drop') return 0.17
  if (role === 'drop') return 0.1
  if (role === 'intro') return 0
  return 0.06
}

type Ctx = CanvasRenderingContext2D

function fillRectA(ctx: Ctx, color: string, alpha: number, x: number, y: number, w: number, h: number): void {
  if (w <= 0 || h <= 0 || alpha <= 0) return
  ctx.globalAlpha = alpha
  ctx.fillStyle = color
  ctx.fillRect(x, y, w, h)
  ctx.globalAlpha = 1
}

function vLine(ctx: Ctx, color: string, alpha: number, x: number, y0: number, y1: number, width = 1, dash?: number[]): void {
  ctx.globalAlpha = alpha
  ctx.strokeStyle = color
  ctx.lineWidth = width
  if (dash) ctx.setLineDash(dash)
  ctx.beginPath()
  const px = width % 2 === 1 ? Math.round(x) + 0.5 : Math.round(x)
  ctx.moveTo(px, y0)
  ctx.lineTo(px, y1)
  ctx.stroke()
  if (dash) ctx.setLineDash([])
  ctx.globalAlpha = 1
}

/** A small filled label; returns its right edge so callers can avoid overlaps. */
function tag(ctx: Ctx, palette: Palette, text: string, x: number, y: number, h: number, bg: string, fg: string, bgAlpha = 1): number {
  ctx.font = `700 9.5px ${palette.fontUi}`
  const w = Math.ceil(ctx.measureText(text).width) + 8
  fillRectA(ctx, bg, bgAlpha, x, y, w, h)
  ctx.fillStyle = fg
  ctx.textBaseline = 'middle'
  ctx.textAlign = 'left'
  ctx.fillText(text, x + 4, y + h / 2 + 0.5)
  return x + w
}

// --- ruler -------------------------------------------------------------------------

function drawRuler(ctx: Ctx, palette: Palette, scene: TimelineScene, view: TimelineView, layout: TimelineLayout, height: number): void {
  const { from, to } = visibleBeatRange(view)
  const bpb = scene.beatsPerBar
  const ppb = pxPerBeat(view)
  const lod = rulerLod(ppb, bpb)
  fillRectA(ctx, palette.surface1, 1, 0, 0, view.width, layout.ruler.h)
  fillRectA(ctx, palette.border, 1, 0, layout.ruler.h - 1, view.width, 1)

  const firstBar = Math.max(0, Math.floor(from / bpb))
  const lastBar = Math.ceil(to / bpb)
  ctx.textBaseline = 'middle'
  ctx.textAlign = 'left'
  for (let bar = firstBar; bar <= lastBar; bar++) {
    if (bar % lod.tickEveryBars !== 0) continue
    const beat = bar * bpb
    const x = xOfBeat(view, beat)
    const labelled = bar % lod.labelEveryBars === 0
    const phrase = bar % 4 === 0
    if (labelled) {
      vLine(ctx, palette.text3, 0.9, x, 0, layout.ruler.h - 1)
      // Phrase lines run through the whole timeline: they are what the eye lines records up against.
      vLine(ctx, palette.text1, phrase ? 0.07 : 0.035, x, layout.ruler.h, height)
      ctx.font = `600 11px ${palette.fontMono}`
      ctx.fillStyle = palette.text1
      ctx.fillText(String(bar + 1), x + 4, 9)
      ctx.font = `10px ${palette.fontMono}`
      ctx.fillStyle = palette.text3
      ctx.fillText(formatElapsed(beat, scene.targetBpm), x + 4, 21)
    } else {
      vLine(ctx, palette.text3, 0.6, x, layout.ruler.h - (phrase ? 9 : 5), layout.ruler.h - 1)
    }
  }
  if (lod.showBeats) {
    const first = Math.max(0, Math.ceil(from))
    for (let beat = first; beat <= to; beat++) {
      if (beat % bpb === 0) continue
      vLine(ctx, palette.text3, 0.45, xOfBeat(view, beat), layout.ruler.h - 3, layout.ruler.h - 1)
    }
  }
  // Before master beat 0 nothing exists: the session has not started there.
  const zero = xOfBeat(view, 0)
  if (zero > 0) fillRectA(ctx, palette.surface0, 0.6, 0, layout.ruler.h, zero, height - layout.ruler.h)
}

// --- deck lanes -----------------------------------------------------------------------

let pathScratch: { xs: Float32Array; amps: Record<Band, Float32Array> } = {
  xs: new Float32Array(0),
  amps: { low: new Float32Array(0), mid: new Float32Array(0), high: new Float32Array(0) },
}

function scratchFor(count: number): typeof pathScratch {
  if (pathScratch.xs.length < count) {
    const size = Math.ceil(count * 1.5)
    pathScratch = { xs: new Float32Array(size), amps: { low: new Float32Array(size), mid: new Float32Array(size), high: new Float32Array(size) } }
  }
  return pathScratch
}

/** Sorted, de-duplicated boundaries at which the display alpha of a band may change. */
function alphaBoundaries(links: PlayTransitions, band: Band, from: number, to: number, now: number, stepBeats: number): number[] {
  const points = gainBreakpoints(links, band).filter((b) => b > from && b < to)
  const edges = [from, ...points, to]
  if (now > from && now < to) edges.push(now)
  edges.sort((a, b) => a - b)
  const out: number[] = []
  for (let i = 0; i < edges.length - 1; i++) {
    const a = edges[i]
    const b = edges[i + 1]
    if (b - a < 1e-9) continue
    out.push(a)
    // A ramp is drawn as steps fine enough to read as a gradient.
    if (Math.abs(plannedGain(links, band, a + 1e-6) - plannedGain(links, band, b - 1e-6)) > 0.02) {
      const steps = Math.min(48, Math.ceil((b - a) / stepBeats))
      for (let s = 1; s < steps; s++) out.push(a + ((b - a) * s) / steps)
    }
  }
  out.push(to)
  return out
}

function drawWaveform(ctx: Ctx, palette: Palette, scene: PlayScene, lane: { y: number; h: number }, view: TimelineView, live: TimelineLive, from: number, to: number): void {
  const { waveform, grid, play } = scene
  if (!waveform || !grid || to <= from) return
  const ppb = pxPerBeat(view)
  const mapping = columnMapping(play, grid, waveform.pointsPerSecond)
  const range = bucketRange(mapping, from, to, ppb, waveform.low.length)
  const count = range.end - range.first
  if (count <= 0) return
  const scratch = scratchFor(count)
  for (let j = 0; j < count; j++) {
    const col = (range.first + j) * range.bucket
    scratch.xs[j] = xOfBeat(view, mapping.beatOfCol(col + range.bucket / 2))
    for (const band of BANDS) scratch.amps[band][j] = Math.pow(peakOf(waveform[band], col, col + range.bucket) / 255, 0.8)
  }
  const mid = lane.y + lane.h / 2
  const half = lane.h / 2 - 3
  const user = live.userGains.get(play.id)
  const xFrom = xOfBeat(view, from)
  const xTo = xOfBeat(view, to)
  const stepBeats = Math.max(0.25, 8 / ppb)

  for (const band of BANDS) {
    const amps = scratch.amps[band]
    const path = new Path2D()
    path.moveTo(Math.max(xFrom, scratch.xs[0]), mid)
    for (let j = 0; j < count; j++) path.lineTo(scratch.xs[j], mid - amps[j] * half)
    path.lineTo(Math.min(xTo, scratch.xs[count - 1]), mid)
    for (let j = count - 1; j >= 0; j--) path.lineTo(scratch.xs[j], mid + amps[j] * half)
    path.closePath()

    // The layer is as bright as the band is loud: planned automation everywhere, the human's knobs from the playhead on.
    const edges = alphaBoundaries(scene.links, band, from, to, view.nowBeat, stepBeats)
    ctx.fillStyle = palette.band[band]
    let runStart = edges[0]
    let runAlpha = -1
    const flush = (end: number): void => {
      if (runAlpha < 0 || end <= runStart) return
      const xa = xOfBeat(view, runStart)
      const xb = xOfBeat(view, end)
      ctx.save()
      ctx.beginPath()
      ctx.rect(xa, lane.y, xb - xa, lane.h)
      ctx.clip()
      ctx.globalAlpha = runAlpha
      ctx.fill(path)
      ctx.restore()
    }
    for (let i = 0; i < edges.length - 1; i++) {
      const a = edges[i]
      const b = edges[i + 1]
      const centre = (a + b) / 2
      const gain = plannedGain(scene.links, band, centre) * (user && centre >= view.nowBeat ? user[band] : 1)
      const alpha = Math.round((0.1 + 0.8 * gain) * 50) / 50
      if (alpha !== runAlpha) {
        flush(a)
        runStart = a
        runAlpha = alpha
      }
    }
    flush(edges[edges.length - 1])
  }
  ctx.globalAlpha = 1
}

function drawPlay(ctx: Ctx, palette: Palette, scene: PlayScene, layout: TimelineLayout, view: TimelineView, live: TimelineLive): void {
  const lane = layout.lanes[scene.lane]
  const { play } = scene
  const start = playStartMasterBeat(play)
  const end = playEndMasterBeat(play)
  const visible = visibleBeatRange(view)
  if (end < visible.from || start > visible.to) return
  const from = Math.max(start, visible.from - 1)
  const to = Math.min(end, visible.to + 1)
  const x0 = xOfBeat(view, from)
  const x1 = xOfBeat(view, to)
  const ppb = pxPerBeat(view)

  ctx.save()
  ctx.beginPath()
  ctx.rect(x0, lane.y, x1 - x0, lane.h)
  ctx.clip()
  fillRectA(ctx, palette.surface2, 1, x0, lane.y, x1 - x0, lane.h)

  // Sections, tinted by role; the Prime Drop is the brightest thing on the lane.
  for (const section of scene.sections) {
    const a = Math.max(from, masterBeatOf(play, section.startBeat))
    const b = Math.min(to, masterBeatOf(play, section.endBeat))
    if (b <= a) continue
    const xa = xOfBeat(view, a)
    const xb = xOfBeat(view, b)
    fillRectA(ctx, roleColor(palette, section.role), sectionTint(section.role), xa, lane.y, xb - xa, lane.h)
    if (section.role === 'prime-drop') {
      fillRectA(ctx, palette.prime, 0.9, xa, lane.y, xb - xa, 2)
      fillRectA(ctx, palette.prime, 0.9, xa, lane.y + lane.h - 2, xb - xa, 2)
    }
  }

  // The record's own beat grid: where it lines up with the ruler, the stretch is right.
  const bpb = scene.meter.beatsPerBar
  if (ppb * bpb >= 7) {
    const firstBeat = Math.ceil(recordBeatOf(play, from))
    const lastBeat = Math.floor(recordBeatOf(play, to))
    for (let beat = firstBeat; beat <= lastBeat; beat++) {
      const bar = isBarStart(scene.meter, beat)
      if (!bar && ppb < 7) continue
      const x = xOfBeat(view, masterBeatOf(play, beat))
      if (bar) vLine(ctx, palette.text1, 0.13, x, lane.y, lane.y + lane.h)
      else vLine(ctx, palette.text1, 0.3, x, lane.y + lane.h - 4, lane.y + lane.h)
    }
  }

  drawWaveform(ctx, palette, scene, lane, view, live, from, to)

  // Every labelled beat, as a line and a flag.
  let flagRight = -Infinity
  for (const section of scene.sections) {
    if (section.role === 'intro') continue
    const beat = masterBeatOf(play, section.startBeat)
    if (beat < from - 0.001 || beat >= to) continue
    const x = xOfBeat(view, beat)
    const color = roleColor(palette, section.role)
    const prime = section.role === 'prime-drop'
    vLine(ctx, color, prime ? 1 : 0.85, x, lane.y, lane.y + lane.h, prime ? 2 : 1)
    if (x + 2 >= flagRight && lane.h >= 36) {
      const sectionEndX = xOfBeat(view, Math.min(to, masterBeatOf(play, section.endBeat)))
      const roleText = sectionEndX - x > 120 || prime ? FLAG_TEXT[section.role] : FLAG_TEXT[section.role].split(' ')[0]
      // The label gets what is left of the section's width, so it never runs into the next flag.
      const text = flagText(roleText, sectionLabel(section, scene.labels), (sectionEndX - x - 12) / FLAG_CHAR_W)
      flagRight = tag(ctx, palette, text, x + 1, lane.y + (prime ? 2 : 0), 13, color, palette.surface0, prime ? 1 : 0.92) + 3
    }
  }
  ctx.restore()

  // Frame and title. The title sticks to the left edge of the view while its record is on screen.
  const current = scene.role === 'current'
  ctx.globalAlpha = current ? 0.9 : 0.6
  ctx.strokeStyle = current ? palette.accent : palette.borderStrong
  ctx.lineWidth = 1
  ctx.strokeRect(Math.round(x0) + 0.5, lane.y + 0.5, Math.round(x1 - x0) - 1, lane.h - 1)
  ctx.globalAlpha = 1

  const titleX = Math.max(x0, GUTTER_W) + 5
  const available = x1 - titleX - 6
  if (available > 60 && lane.h >= 40) {
    const chip = scene.deckNote ?? ROLE_TEXT[scene.role]
    ctx.save()
    ctx.beginPath()
    ctx.rect(titleX - 1, lane.y, available + 2, lane.h)
    ctx.clip()
    const y = lane.y + lane.h - 17
    const chipColor = scene.deckNote ? palette.warn : current ? palette.accent : scene.role === 'upcoming' ? palette.text1 : palette.text3
    const right = tag(ctx, palette, chip, titleX, y, 14, chipColor, palette.surface0)
    ctx.font = `600 11px ${palette.fontUi}`
    const w = ctx.measureText(scene.title).width
    fillRectA(ctx, palette.surface0, 0.78, right, y, w + 10, 14)
    ctx.fillStyle = palette.text1
    ctx.textBaseline = 'middle'
    ctx.textAlign = 'left'
    ctx.fillText(scene.title, right + 5, y + 7.5)
    ctx.restore()
  }
  if (!scene.waveform && x1 - x0 > 140) {
    ctx.font = `11px ${palette.fontUi}`
    ctx.fillStyle = palette.text3
    ctx.textBaseline = 'middle'
    ctx.textAlign = 'left'
    ctx.fillText('waveform loading…', Math.max(x0, GUTTER_W) + 8, lane.y + lane.h / 2)
  }
}

/** README 9e made visible: while one record's Prime Drop plays, the other deck's lane is marked as kept empty. */
function drawSoloGuard(ctx: Ctx, palette: Palette, scene: PlayScene, layout: TimelineLayout, view: TimelineView): void {
  const span = soloSpan(scene.play)
  const other = layout.lanes[scene.lane === 0 ? 1 : 0]
  const x0 = Math.max(-20, xOfBeat(view, span.from))
  const x1 = Math.min(view.width + 20, xOfBeat(view, Math.min(span.to, playEndMasterBeat(scene.play))))
  if (x1 - x0 < 4) return
  ctx.save()
  ctx.beginPath()
  ctx.rect(x0, other.y, x1 - x0, other.h)
  ctx.clip()
  ctx.globalAlpha = 0.16
  ctx.strokeStyle = palette.prime
  ctx.lineWidth = 1
  ctx.beginPath()
  // Hatching anchored to the timeline, so it travels with the music instead of crawling.
  const spacing = 9
  const offset = ((xOfBeat(view, 0) % spacing) + spacing) % spacing
  for (let x = x0 - other.h - spacing + offset - (x0 % spacing); x < x1 + spacing; x += spacing) {
    ctx.moveTo(x, other.y + other.h)
    ctx.lineTo(x + other.h, other.y)
  }
  ctx.stroke()
  ctx.globalAlpha = 1
  if (x1 - x0 > 150) {
    ctx.font = `600 10px ${palette.fontUi}`
    ctx.fillStyle = palette.prime
    ctx.globalAlpha = 0.75
    ctx.textBaseline = 'middle'
    ctx.textAlign = 'left'
    ctx.fillText(`SOLO ${scene.lane === 0 ? '▲' : '▼'} nothing mixed over the Prime Drop`, Math.max(x0, GUTTER_W) + 8, other.y + other.h / 2)
    ctx.globalAlpha = 1
  }
  ctx.restore()
}

// --- transitions -------------------------------------------------------------------

function drawRamp(ctx: Ctx, color: string, lane: { y: number; h: number }, view: TimelineView, points: { beat: number; gain: number }[], fillAlpha: number, lineAlpha: number, dashed: boolean): void {
  const base = levelY(lane, 0)
  ctx.beginPath()
  ctx.moveTo(xOfBeat(view, points[0].beat), base)
  for (const p of points) ctx.lineTo(xOfBeat(view, p.beat), levelY(lane, p.gain))
  ctx.lineTo(xOfBeat(view, points[points.length - 1].beat), base)
  ctx.closePath()
  ctx.globalAlpha = fillAlpha
  ctx.fillStyle = color
  ctx.fill()
  ctx.beginPath()
  points.forEach((p, i) => {
    const x = xOfBeat(view, p.beat)
    const y = levelY(lane, p.gain)
    if (i === 0) ctx.moveTo(x, y)
    else ctx.lineTo(x, y)
  })
  ctx.globalAlpha = lineAlpha
  ctx.strokeStyle = color
  ctx.lineWidth = 1.75
  ctx.lineJoin = 'round'
  if (dashed) ctx.setLineDash([5, 3])
  ctx.stroke()
  ctx.setLineDash([])
  ctx.globalAlpha = 1
}

function drawTransition(ctx: Ctx, palette: Palette, transition: Transition, scene: TimelineScene, layout: TimelineLayout, view: TimelineView): void {
  const a = transition.startMasterBeat
  const b = Math.max(a, transition.endMasterBeat)
  const xa = xOfBeat(view, a)
  const xb = xOfBeat(view, b)
  if (xb < -40 || xa > view.width + 40) return
  const block = layout.autoBlock
  const hold = scene.holds[transition.id]
  const edited = new Set(editedBands(transition))

  for (const band of AUTO_ORDER) {
    const lane = layout.auto[band]
    const color = palette.band[band]
    fillRectA(ctx, palette.surface3, 1, xa, lane.y, xb - xa, lane.h)
    fillRectA(ctx, color, 0.05, xa, lane.y, xb - xa, lane.h)
    // Outgoing is dashed and falls; incoming is solid and rises. Where the two fills overlap, both records share the band.
    drawRamp(ctx, color, lane, view, rampPoints(transition, band, 'out'), 0.2, 0.85, true)
    drawRamp(ctx, color, lane, view, rampPoints(transition, band, 'in'), 0.26, 1, false)
    if (edited.has(band) && xb - xa > 70) {
      ctx.font = `700 9px ${palette.fontUi}`
      const w = ctx.measureText('EDITED').width
      ctx.fillStyle = color
      ctx.textBaseline = 'middle'
      ctx.textAlign = 'left'
      ctx.fillText('EDITED', xb - w - 6, lane.y + lane.h / 2)
    }
  }

  // Low-pattern similarity per bar: the evidence for where the swap sits (README 9i).
  const strip = layout.similarity
  const bpb = transition.beatsPerBar
  fillRectA(ctx, palette.surface1, 1, xa, strip.y, xb - xa, strip.h)
  ctx.font = `9.5px ${palette.fontMono}`
  ctx.textBaseline = 'middle'
  ctx.textAlign = 'center'
  transition.barSimilarity.forEach((value, index) => {
    const from = a + index * bpb
    const to = Math.min(b, from + bpb)
    if (to <= from) return
    const x0 = xOfBeat(view, from)
    const x1 = xOfBeat(view, to)
    fillRectA(ctx, palette.band.low, 0.08 + 0.72 * Math.min(1, Math.max(0, value)), x0 + 0.5, strip.y, x1 - x0 - 1, strip.h)
    if (x1 - x0 >= 26) {
      ctx.fillStyle = value > 0.55 ? palette.surface0 : palette.text2
      ctx.fillText(value.toFixed(2).replace(/^0/, ''), (x0 + x1) / 2, strip.y + strip.h / 2 + 0.5)
    }
  })

  // The low swap: one line through the three lanes down to the similarity that justifies it.
  const swapX = xOfBeat(view, transition.lowSwapMasterBeat)
  vLine(ctx, palette.band.low, 0.9, swapX, block.y, strip.y + strip.h, 1, [2, 2])
  ctx.fillStyle = palette.band.low
  ctx.beginPath()
  ctx.moveTo(swapX - 4, strip.y + strip.h)
  ctx.lineTo(swapX + 4, strip.y + strip.h)
  ctx.lineTo(swapX, strip.y + strip.h - 6)
  ctx.closePath()
  ctx.fill()
  // Kept right of the lane-name gutter: once the swap scrolls under it, "LOW SWAP" overprinted the "LOW" lane name.
  if (xb - xa > 120 && swapX < view.width) tag(ctx, palette, 'LOW SWAP', Math.max(swapX, GUTTER_W) + 3, layout.auto.low.y + layout.auto.low.h / 2 - 6, 12, palette.surface0, palette.band.low, 0.8)

  // README 9f: the incoming Preprime Break on the outgoing Postprime Break, drawn as one line joining both lanes.
  const top = layout.lanes[0].y
  const bottom = layout.lanes[1].y + layout.lanes[1].h
  vLine(ctx, palette.prime, 0.95, xa, top, bottom, 2)
  ctx.fillStyle = palette.prime
  for (const y of [layout.lanes[0].y + layout.lanes[0].h, layout.lanes[1].y]) {
    ctx.beginPath()
    ctx.arc(Math.round(xa), y, 3.5, 0, Math.PI * 2)
    ctx.fill()
  }
  tag(ctx, palette, hold?.phase === 'waiting' ? 'JOIN · HELD' : 'JOIN', xa + 2, layout.ruler.h - 13, 12, palette.prime, palette.surface0)
  // The hard end: from here the incoming record plays alone.
  vLine(ctx, palette.prime, 0.5, xb, block.y, block.y + block.h, 1, [3, 3])
  if (hold && xb - xa > 160) {
    const text = hold.phase === 'waiting' ? 'WAITING FOR THE DECK' : hold.phase === 'delayed' ? 'RE-TIMED: THE DECK CAME ON LATE' : 'SKIPPED'
    tag(ctx, palette, text, Math.max(xa, GUTTER_W) + 6, layout.auto.high.y + 3, 12, palette.warn, palette.surface0)
  }
}

function drawAutoBackdrop(ctx: Ctx, palette: Palette, layout: TimelineLayout, view: TimelineView): void {
  for (const band of AUTO_ORDER) {
    const lane = layout.auto[band]
    fillRectA(ctx, palette.surface1, 1, 0, lane.y, view.width, lane.h)
    // Full level and silence, as faint guides the ramps run between.
    fillRectA(ctx, palette.band[band], 0.12, 0, Math.round(levelY(lane, 1)), view.width, 1)
    fillRectA(ctx, palette.band[band], 0.12, 0, Math.round(levelY(lane, 0)), view.width, 1)
  }
  fillRectA(ctx, palette.surface1, 1, 0, layout.similarity.y, view.width, layout.similarity.h)
}

function drawGutter(ctx: Ctx, palette: Palette, layout: TimelineLayout): void {
  ctx.textBaseline = 'middle'
  ctx.textAlign = 'left'
  for (const band of AUTO_ORDER) {
    const lane = layout.auto[band]
    fillRectA(ctx, palette.surface0, 0.82, 0, lane.y, GUTTER_W, lane.h)
    fillRectA(ctx, palette.band[band], 1, 0, lane.y, 3, lane.h)
    ctx.font = `700 10px ${palette.fontUi}`
    ctx.fillStyle = palette.band[band]
    ctx.fillText(BAND_LABEL[band], 8, lane.y + lane.h / 2 + 0.5)
  }
  const strip = layout.similarity
  fillRectA(ctx, palette.surface0, 0.82, 0, strip.y, GUTTER_W, strip.h)
  // "Low match": how alike the two records' bass patterns are, bar by bar. Shrunk to fit the gutter rather than cut.
  let size = 8.5
  ctx.font = `700 ${size}px ${palette.fontUi}`
  while (size > 6 && ctx.measureText(LOW_MATCH_LABEL).width > GUTTER_W - 4) {
    size -= 0.5
    ctx.font = `700 ${size}px ${palette.fontUi}`
  }
  ctx.fillStyle = palette.band.low
  ctx.fillText(LOW_MATCH_LABEL, 3, strip.y + strip.h / 2 + 0.5)
  ctx.font = `700 9px ${palette.fontUi}`
  ctx.fillStyle = palette.text3
  layout.lanes.forEach((lane, index) => {
    fillRectA(ctx, palette.surface0, 0.7, 0, lane.y, 15, 15)
    ctx.fillText(index === 0 ? 'A' : 'B', 4, lane.y + 8)
  })
}

function drawHandles(ctx: Ctx, palette: Palette, layout: TimelineLayout, view: TimelineView, live: TimelineLive): void {
  for (const handle of live.handles) {
    const { x, y } = handlePoint(handle, view, layout)
    if (x < -10 || x > view.width + 10) continue
    const color = palette.band[handle.band]
    const hot = handle.id === live.hoverId || handle.id === live.dragId
    const r = hot && !handle.disabled ? HANDLE_RADIUS + 1.5 : HANDLE_RADIUS
    ctx.globalAlpha = handle.disabled ? 0.35 : 1
    if (hot && !handle.disabled) {
      // A wide ring around the handle under the pointer: the target a press will grab, as big as the hit area.
      ctx.beginPath()
      ctx.arc(x, y, HOVER_RING_RADIUS, 0, Math.PI * 2)
      ctx.strokeStyle = color
      ctx.lineWidth = 1.5
      ctx.globalAlpha = 0.55
      ctx.stroke()
      ctx.globalAlpha = 1
    }
    ctx.beginPath()
    // Squares end or start an outgoing fade, circles an incoming one: they stay apart even where they share a beat.
    if (handle.key === 'outStart' || handle.key === 'outEnd') ctx.rect(x - r, y - r, r * 2, r * 2)
    else ctx.arc(x, y, r + 0.5, 0, Math.PI * 2)
    ctx.fillStyle = hot && !handle.disabled ? color : palette.surface0
    ctx.fill()
    ctx.strokeStyle = handle.disabled ? palette.text3 : color
    ctx.lineWidth = 1.75
    ctx.stroke()
    ctx.globalAlpha = 1
  }
}

function drawTooltip(ctx: Ctx, palette: Palette, scene: TimelineScene, layout: TimelineLayout, view: TimelineView, live: TimelineLive): void {
  const id = live.dragId ?? live.hoverId
  const handle = id ? live.handles.find((h) => h.id === id) : undefined
  if (!handle) return
  const { x, y } = handlePoint(handle, view, layout)
  const lines = [`${BAND_LABEL[handle.band]} · ${HANDLE_LABEL[handle.key]} · bar ${formatBarBeat(handle.beat, scene.beatsPerBar)}${Number.isInteger(handle.beat) ? '' : ` +${(handle.beat % 1).toFixed(3).slice(1)}`}`]
  lines.push(handle.disabled ? (handle.reason ?? 'Cannot be moved.') : live.dragId ? 'Shift: fine (⅛ beat)' : 'Drag to move · Shift: fine')
  ctx.font = `600 11px ${palette.fontUi}`
  const w = Math.max(...lines.map((line) => ctx.measureText(line).width)) + 14
  const h = lines.length * 15 + 8
  const bx = Math.min(view.width - w - 4, Math.max(4, x + 12))
  const by = y - h - 10 < layout.ruler.h ? y + 12 : y - h - 10
  fillRectA(ctx, palette.surface4, 0.97, bx, by, w, h)
  ctx.strokeStyle = palette.band[handle.band]
  ctx.lineWidth = 1
  ctx.strokeRect(bx + 0.5, by + 0.5, w - 1, h - 1)
  ctx.textBaseline = 'middle'
  ctx.textAlign = 'left'
  lines.forEach((line, i) => {
    ctx.fillStyle = i === 0 ? palette.text1 : palette.text2
    ctx.fillText(line, bx + 7, by + 12 + i * 15)
  })
}

function drawLock(ctx: Ctx, palette: Palette, scene: TimelineScene, layout: TimelineLayout, view: TimelineView, live: TimelineLive, height: number): void {
  const lock = live.lock
  if (!lock || !scene.running) return
  const x = xOfBeat(view, lock.lockMasterBeat)
  const startX = xOfBeat(view, lock.startMasterBeat)
  // From the lock line to the join the choice of record is frozen; the fades are not.
  fillRectA(ctx, palette.warn, 0.07, Math.max(0, x), layout.ruler.h, Math.min(view.width, startX) - Math.max(0, x), height - layout.ruler.h)
  if (x > view.width + 4) {
    // Off-screen to the right: say so at the edge, so the countdown is never out of sight.
    const text = `LOCK-IN in ${Math.ceil(lock.beatsUntilLock)} beats ▸`
    ctx.font = `700 9.5px ${palette.fontUi}`
    const w = ctx.measureText(text).width + 8
    tag(ctx, palette, text, view.width - w - 2, layout.ruler.h - 13, 12, palette.warn, palette.surface0)
    return
  }
  if (x < -4) return
  vLine(ctx, palette.warn, 1, x, layout.ruler.h - 14, height, 1.5, [6, 4])
  const text = lock.locked ? 'LOCKED IN' : `LOCK-IN · ${Math.ceil(lock.beatsUntilLock)} beats · ${Math.ceil(lock.secondsUntilLock)} s`
  ctx.font = `700 9.5px ${palette.fontUi}`
  const w = ctx.measureText(text).width + 8
  // Left of the line while there is room: the join's own tag sits to the right of its line.
  tag(ctx, palette, text, x - w - 2 > playheadX(view) + 4 || lock.locked ? x - w - 2 : x + 3, layout.ruler.h - 13, 12, palette.warn, palette.surface0)
}

function drawPlayhead(ctx: Ctx, palette: Palette, scene: TimelineScene, layout: TimelineLayout, view: TimelineView, live: TimelineLive, height: number): void {
  const x = playheadX(view)
  // The past is dimmed, not hidden: it is the record of what was heard.
  fillRectA(ctx, palette.surface0, 0.42, 0, layout.ruler.h, x, height - layout.ruler.h)
  for (const scenePlay of scene.plays) {
    const fx = live.effects.get(scenePlay.play.id)
    if (!fx) continue
    const lane = layout.lanes[scenePlay.lane]
    const ex = xOfBeat(view, fx.masterBeat)
    vLine(ctx, palette.accent, 1, ex, lane.y, lane.y + lane.h, 2)
    tag(ctx, palette, fx.effect.toUpperCase(), Math.max(ex, GUTTER_W) + 3, lane.y + lane.h / 2 - 7, 14, palette.accent, palette.surface0)
  }
  ctx.shadowColor = palette.playhead
  ctx.shadowBlur = 6
  vLine(ctx, palette.playhead, 1, x, 0, height, 2)
  ctx.shadowBlur = 0
  ctx.fillStyle = palette.playhead
  ctx.beginPath()
  ctx.moveTo(x - 6, 0)
  ctx.lineTo(x + 6, 0)
  ctx.lineTo(x, 8)
  ctx.closePath()
  ctx.fill()
}

/** Draws one frame. `ctx` must already be scaled so that one unit is one CSS pixel. */
export function drawTimeline(ctx: Ctx, height: number, palette: Palette, scene: TimelineScene, view: TimelineView, live: TimelineLive): TimelineLayout {
  const layout = layoutTimeline(height)
  ctx.globalAlpha = 1
  ctx.fillStyle = palette.surface0
  ctx.fillRect(0, 0, view.width, height)
  for (const lane of layout.lanes) fillRectA(ctx, palette.surface1, 0.55, 0, lane.y, view.width, lane.h)
  drawAutoBackdrop(ctx, palette, layout, view)
  drawRuler(ctx, palette, scene, view, layout, height)
  for (const play of scene.plays) drawSoloGuard(ctx, palette, play, layout, view)
  for (const play of scene.plays) drawPlay(ctx, palette, play, layout, view, live)
  for (const transition of scene.transitions) drawTransition(ctx, palette, transition, scene, layout, view)
  drawLock(ctx, palette, scene, layout, view, live, height)
  drawPlayhead(ctx, palette, scene, layout, view, live, height)
  drawGutter(ctx, palette, layout)
  drawHandles(ctx, palette, layout, view, live)
  drawTooltip(ctx, palette, scene, layout, view, live)
  return layout
}
