/**
 * Canvas drawing for the Prepare workbench: the zoomable detail view and the
 * whole-record overview. Everything here draws only what is inside the view,
 * so the cost of a frame depends on the canvas width, not on the record length.
 */
import { barNumberOf, beatToSec, isBarStart, nextBarStart, secToBeat } from '@core/grid'
import { formatBars } from '@core/format'
import type { Band, BeatGrid, MarkerId, Meter, Section, SectionRole } from '@shared/types'
import type { AuditionAudio } from './audition'
import { formatBarBeat, formatTime } from './gridMath'
import { FLAG_H, FLAG_PAD_X, RULER_H, WAVE_TOP, layoutFlags, type FlagBox } from './hitTest'
import { gridLod, visibleBeats, xOfSec, type View } from './view'
import { RAW_MAX_SAMPLES_PER_PX, sampleEnvelope, sampleMinMaxInt16, type BandPyramid } from './waveformLod'

export interface Palette {
  surface0: string
  surface1: string
  surface2: string
  surface3: string
  border: string
  borderStrong: string
  text1: string
  text2: string
  text3: string
  accent: string
  band: Record<Band, string>
  drop: string
  break: string
  prime: string
  playhead: string
  fontMono: string
  fontUi: string
}

/** Colours come from the design tokens, never from literals, so the canvases follow the stylesheet. */
export function readPalette(): Palette {
  const style = getComputedStyle(document.documentElement)
  const token = (name: string): string => style.getPropertyValue(name).trim()
  return {
    surface0: token('--surface-0'),
    surface1: token('--surface-1'),
    surface2: token('--surface-2'),
    surface3: token('--surface-3'),
    border: token('--border'),
    borderStrong: token('--border-strong'),
    text1: token('--text-1'),
    text2: token('--text-2'),
    text3: token('--text-3'),
    accent: token('--accent'),
    band: { low: token('--band-low'), mid: token('--band-mid'), high: token('--band-high') },
    drop: token('--marker-drop'),
    break: token('--marker-break'),
    prime: token('--marker-prime'),
    playhead: token('--playhead'),
    fontMono: token('--font-mono'),
    fontUi: token('--font-ui'),
  }
}

export const ROLE_LABEL: Record<SectionRole, string> = {
  intro: 'Intro',
  drop: 'Drop',
  break: 'Break',
  'preprime-break': 'Preprime Break',
  'prime-drop': 'Prime Drop',
  'postprime-break': 'Postprime Break',
}

/** Beats are numbered in the ruler once they are at least this far apart. */
const BEAT_LABEL_PX = 56

const FLAG_TEXT: Record<SectionRole, string> = {
  intro: '',
  drop: 'DROP',
  break: 'BREAK',
  'preprime-break': 'PREPRIME',
  'prime-drop': 'PRIME DROP',
  'postprime-break': 'POSTPRIME',
}

export function roleColor(palette: Palette, role: SectionRole): string {
  switch (role) {
    case 'prime-drop':
      return palette.prime
    case 'drop':
      return palette.drop
    case 'intro':
      return palette.text3
    default:
      return palette.break
  }
}

/** A label as the canvases need it: where it is and what it turned out to be (README 8d roles are derived). */
export interface MarkerDraw {
  id: MarkerId
  beat: number
  role: SectionRole
  label?: string
  /** Placed by the app and not yet handled by the human: drawn hollow and dashed, with a question mark. */
  suggested?: boolean
}

const BAND_ORDER: readonly Band[] = ['low', 'mid', 'high']
/** Scratch buffers, one value per DEVICE pixel column; reused across frames so drawing allocates nothing. */
let bandColumns: Float32Array[] = [new Float32Array(0), new Float32Array(0), new Float32Array(0)]
let rawMin = new Float32Array(0)
let rawMax = new Float32Array(0)

function scratch(columns: number): void {
  if (rawMin.length >= columns) return
  bandColumns = [new Float32Array(columns), new Float32Array(columns), new Float32Array(columns)]
  rawMin = new Float32Array(columns)
  rawMax = new Float32Array(columns)
}

/**
 * Draws the three bands between CSS pixels [left, right) as mirrored columns,
 * one per device pixel. In every column the tallest band is painted first and
 * the shortest last, so no band ever hides another: a record whose highs are
 * louder than its bass still shows its bass.
 */
function drawBands(
  ctx: CanvasRenderingContext2D,
  pyramid: BandPyramid,
  palette: Palette,
  dpr: number,
  startSec: number,
  secPerPx: number,
  left: number,
  right: number,
  mid: number,
  half: number,
): void {
  const x0 = Math.round(left * dpr)
  const columns = Math.round(right * dpr) - x0
  if (columns <= 0) return
  scratch(columns)
  BAND_ORDER.forEach((band, b) => sampleEnvelope(pyramid, band, startSec + (x0 / dpr) * secPerPx, secPerPx / dpr, bandColumns[b].subarray(0, columns)))
  const [low, midBand, high] = bandColumns
  // paths[rank][band]: rank 0 is the tallest band of its column.
  const paths = [0, 1, 2].map(() => [new Path2D(), new Path2D(), new Path2D()])
  const midD = mid * dpr
  const halfD = half * dpr
  for (let x = 0; x < columns; x++) {
    const l = low[x]
    const m = midBand[x]
    const h = high[x]
    const rankLow = (m > l ? 1 : 0) + (h > l ? 1 : 0)
    const rankMid = (l >= m ? 1 : 0) + (h > m ? 1 : 0)
    const rankHigh = (l >= h ? 1 : 0) + (m >= h ? 1 : 0)
    if (l > 0) paths[rankLow][0].rect(x0 + x, midD - l * halfD, 1, Math.max(1, 2 * l * halfD))
    if (m > 0) paths[rankMid][1].rect(x0 + x, midD - m * halfD, 1, Math.max(1, 2 * m * halfD))
    if (h > 0) paths[rankHigh][2].rect(x0 + x, midD - h * halfD, 1, Math.max(1, 2 * h * halfD))
  }
  ctx.save()
  ctx.setTransform(1, 0, 0, 1, 0, 0)
  for (const rank of paths) {
    BAND_ORDER.forEach((band, b) => {
      ctx.fillStyle = palette.band[band]
      ctx.fill(rank[b])
    })
  }
  ctx.restore()
}

let hatch: { key: string; pattern: CanvasPattern | null } | null = null

/** Diagonal Prime-coloured stripes: marks the two breaks that take their role from the Prime Drop. */
function primeHatch(ctx: CanvasRenderingContext2D, palette: Palette, dpr: number): CanvasPattern | null {
  const key = `${palette.prime}|${dpr}`
  if (hatch?.key === key) return hatch.pattern
  const size = Math.round(10 * dpr)
  const tile = document.createElement('canvas')
  tile.width = size
  tile.height = size
  const t = tile.getContext('2d')
  let pattern: CanvasPattern | null = null
  if (t) {
    t.strokeStyle = palette.prime
    t.globalAlpha = 0.16
    t.lineWidth = Math.max(1, dpr)
    t.beginPath()
    for (const offset of [-size, 0, size]) {
      t.moveTo(offset, size)
      t.lineTo(offset + size, 0)
    }
    t.stroke()
    pattern = ctx.createPattern(tile, 'repeat')
    // The tile is in device pixels; the context is scaled by dpr, so undo that for the pattern.
    pattern?.setTransform(new DOMMatrix().scale(1 / dpr))
  }
  hatch = { key, pattern }
  return pattern
}

function fillSection(ctx: CanvasRenderingContext2D, palette: Palette, dpr: number, role: SectionRole, x: number, y: number, w: number, h: number): void {
  if (role === 'intro' || w <= 0) return
  ctx.globalAlpha = role === 'prime-drop' ? 0.16 : role === 'drop' ? 0.1 : 0.12
  ctx.fillStyle = roleColor(palette, role)
  ctx.fillRect(x, y, w, h)
  ctx.globalAlpha = 1
  if (role === 'preprime-break' || role === 'postprime-break') {
    const pattern = primeHatch(ctx, palette, dpr)
    if (pattern) {
      ctx.fillStyle = pattern
      ctx.fillRect(x, y, w, h)
    }
  }
}

export interface DetailScene {
  width: number
  height: number
  dpr: number
  view: View
  durationSec: number
  pyramid: BandPyramid | null
  raw: AuditionAudio | null
  grid: BeatGrid | undefined
  meter: Meter
  beatCount: number
  sections: readonly Section[]
  markers: readonly MarkerDraw[]
  selectedMarkerId: MarkerId | null
  hoverMarkerId: MarkerId | null
  playheadSec: number
  /** Pointer x while hovering the canvas, else null. */
  hoverX: number | null
  /** Shown beside the pointer during a grid or label drag. */
  dragNote: string | null
}

/** Draws the detail view and returns the flag boxes it drew, for hit-testing. */
export function drawDetail(ctx: CanvasRenderingContext2D, scene: DetailScene, palette: Palette): FlagBox[] {
  const { width: w, height: h, view, grid, meter, dpr } = scene
  const waveH = h - WAVE_TOP
  const mid = WAVE_TOP + waveH / 2
  const half = Math.max(4, waveH / 2 - 8)

  ctx.fillStyle = palette.surface0
  ctx.fillRect(0, 0, w, h)

  // The record's own extent is a shade lighter than the void on either side of it.
  const audioLeft = Math.max(0, Math.floor(xOfSec(view, 0)))
  const audioRight = Math.min(w, Math.ceil(xOfSec(view, scene.durationSec)))
  if (audioRight > audioLeft) {
    ctx.fillStyle = palette.surface1
    ctx.fillRect(audioLeft, WAVE_TOP, audioRight - audioLeft, waveH)
  }

  if (grid) {
    for (const section of scene.sections) {
      const xa = Math.max(0, xOfSec(view, beatToSec(grid, section.startBeat)))
      const xb = Math.min(w, xOfSec(view, beatToSec(grid, section.endBeat)))
      if (xb <= 0 || xa >= w || xb <= xa) continue
      fillSection(ctx, palette, dpr, section.role, xa, WAVE_TOP, xb - xa, waveH)
    }
  }

  // --- waveform ------------------------------------------------------------
  const samplesPerPx = scene.raw ? view.secPerPx * scene.raw.sampleRate : Infinity
  const showRaw = scene.raw !== null && samplesPerPx <= RAW_MAX_SAMPLES_PER_PX
  if (scene.pyramid && audioRight > audioLeft) {
    // Behind the raw samples the bands are only a hint of colour.
    ctx.globalAlpha = showRaw ? 0.3 : 0.95
    drawBands(ctx, scene.pyramid, palette, dpr, view.startSec, view.secPerPx, audioLeft, audioRight, mid, half)
    ctx.globalAlpha = 1
  }
  let rawZoom = 1
  if (showRaw && scene.raw && audioRight > audioLeft) {
    const x0 = Math.round(audioLeft * dpr)
    const columns = Math.round(audioRight * dpr) - x0
    scratch(columns)
    const min = rawMin.subarray(0, columns)
    const max = rawMax.subarray(0, columns)
    sampleMinMaxInt16(scene.raw.mono, scene.raw.scales, scene.raw.sampleRate, view.startSec + (x0 / dpr) * view.secPerPx, view.secPerPx / dpr, min, max)
    let loudest = 0
    for (let x = 0; x < columns; x++) loudest = Math.max(loudest, max[x], -min[x])
    // A quiet passage is magnified so its transients can be seen, in steps of two so the scale does not
    // breathe while scrolling. The factor is shown, since heights no longer compare with the rest of the record.
    const peak = Math.max(1e-4, scene.raw.peak)
    if (loudest > 0) rawZoom = Math.min(16, Math.max(1, 2 ** Math.floor(Math.log2((peak * 0.95) / loudest))))
    const gain = ((half * dpr) / peak) * rawZoom
    const midD = mid * dpr
    const outline = new Path2D()
    for (let x = 0; x < columns; x++) {
      const top = midD - max[x] * gain
      const bottom = midD - min[x] * gain
      // At least a pixel tall, so silence still draws a centre line.
      outline.rect(x0 + x, Math.min(top, bottom - 1), 1, Math.max(1, bottom - top))
    }
    ctx.save()
    ctx.setTransform(1, 0, 0, 1, 0, 0)
    ctx.fillStyle = palette.text1
    ctx.globalAlpha = 0.9
    ctx.fill(outline)
    ctx.restore()
  }

  // --- ruler ---------------------------------------------------------------
  ctx.fillStyle = palette.surface2
  ctx.fillRect(0, 0, w, RULER_H)
  ctx.fillStyle = palette.border
  ctx.fillRect(0, RULER_H - 1, w, 1)
  ctx.fillRect(0, WAVE_TOP - 1, w, 1)

  // --- beat grid over the audio (README 8a) ----------------------------------
  ctx.font = `10px ${palette.fontMono}`
  ctx.textBaseline = 'middle'
  if (grid && grid.bpm > 0) {
    const pxPerBeat = 60 / grid.bpm / view.secPerPx
    const lod = gridLod(pxPerBeat, meter.beatsPerBar)
    const { first, last } = visibleBeats(view, w, grid, scene.beatCount)
    ctx.fillStyle = palette.text1
    if (lod.beats) {
      ctx.globalAlpha = 0.16
      for (let beat = first; beat <= last; beat++) {
        if (isBarStart(meter, beat)) continue
        ctx.fillRect(Math.round(xOfSec(view, beatToSec(grid, beat))), WAVE_TOP, 1, waveH)
      }
    }
    const barStep = lod.barEvery * meter.beatsPerBar
    let beat = nextBarStart(meter, first)
    // Keep the thinned-out bar lines on bars 1, 1 + N, 1 + 2N… whatever the scroll position.
    while (lod.barEvery > 1 && (((barNumberOf(meter, beat) - 1) % lod.barEvery) + lod.barEvery) % lod.barEvery !== 0) beat += meter.beatsPerBar
    for (; beat <= last; beat += barStep) {
      const bar = barNumberOf(meter, beat)
      const x = Math.round(xOfSec(view, beatToSec(grid, beat)))
      const labelled = (bar - 1) % lod.labelEvery === 0
      const phrase = (bar - 1) % 4 === 0
      ctx.globalAlpha = phrase ? 0.5 : 0.32
      ctx.fillRect(x, WAVE_TOP, 1, waveH)
      ctx.globalAlpha = labelled ? 0.8 : 0.4
      ctx.fillRect(x, labelled ? 3 : RULER_H - 7, 1, labelled ? RULER_H - 4 : 6)
      if (labelled) {
        ctx.globalAlpha = 1
        ctx.fillStyle = palette.text2
        ctx.fillText(String(bar), x + 4, RULER_H / 2)
        ctx.fillStyle = palette.text1
      }
    }
    ctx.globalAlpha = 1
    if (pxPerBeat >= BEAT_LABEL_PX) {
      // Zoomed in far enough that single beats need names: "26.3" is bar 26, beat 3.
      ctx.fillStyle = palette.text3
      for (let b = first; b <= last; b++) {
        if (isBarStart(meter, b)) continue
        const x = Math.round(xOfSec(view, beatToSec(grid, b)))
        ctx.fillRect(x, RULER_H - 6, 1, 5)
        ctx.fillText(formatBarBeat(meter, b), x + 4, RULER_H / 2)
      }
      // With less than a beat on screen there may be no line at all; say where the left edge is.
      const leftBeat = Math.floor(secToBeat(grid, view.startSec))
      if (leftBeat >= 0 && xOfSec(view, beatToSec(grid, leftBeat + 1)) > 76 && (scene.beatCount === 0 || leftBeat < scene.beatCount)) {
        ctx.fillText(`${formatBarBeat(meter, leftBeat)} ›`, 6, RULER_H / 2)
      }
    }
  } else {
    ctx.fillStyle = palette.text3
    ctx.fillText('No beat grid yet — set the tempo and the first beat', 8, RULER_H / 2)
  }

  if (rawZoom > 1) {
    ctx.fillStyle = palette.text3
    const note = `waveform ×${rawZoom}`
    ctx.fillText(note, w - ctx.measureText(note).width - 8, h - 9)
  }

  // --- section names ---------------------------------------------------------
  if (grid) {
    ctx.font = `600 10px ${palette.fontUi}`
    for (const section of scene.sections) {
      if (section.role === 'intro') continue
      const xa = xOfSec(view, beatToSec(grid, section.startBeat))
      const xb = xOfSec(view, beatToSec(grid, section.endBeat))
      if (xb <= 0 || xa >= w) continue
      ctx.fillStyle = roleColor(palette, section.role)
      ctx.fillRect(Math.max(0, xa), WAVE_TOP, Math.min(w, xb) - Math.max(0, xa), 2)
      const text = `${ROLE_LABEL[section.role].toUpperCase()} · ${formatBars(section.bars)}`
      // The name sticks to the left edge while its section is scrolled partly out of view.
      const textX = Math.max(xa, 0) + 6
      if (xb - textX > ctx.measureText(text).width + 8) {
        ctx.globalAlpha = 0.9
        ctx.fillText(text, textX, h - 9)
        ctx.globalAlpha = 1
      }
    }
  }

  // --- labels ------------------------------------------------------------------
  let boxes: FlagBox[] = []
  if (grid) {
    ctx.font = `600 10px ${palette.fontUi}`
    const texts = new Map<MarkerId, string>()
    const inputs = scene.markers
      .map((marker) => {
        const name = marker.suggested ? `${FLAG_TEXT[marker.role]}?` : FLAG_TEXT[marker.role]
        const text = marker.label ? `${name} · ${marker.label}` : name
        texts.set(marker.id, text)
        return { id: marker.id, x: Math.round(xOfSec(view, beatToSec(grid, marker.beat))), textWidth: Math.min(180, ctx.measureText(text).width) }
      })
      .filter((flag) => flag.x > -220 && flag.x < w + 4)
    boxes = layoutFlags(inputs)
    const byId = new Map(scene.markers.map((marker) => [marker.id, marker]))
    for (const box of boxes) {
      const marker = byId.get(box.id)
      const role = marker?.role ?? 'drop'
      const suggested = marker?.suggested === true
      const color = roleColor(palette, role)
      const active = box.id === scene.selectedMarkerId
      const hovered = box.id === scene.hoverMarkerId
      ctx.fillStyle = color
      ctx.globalAlpha = active || hovered ? 1 : 0.85
      if (suggested) {
        // A suggestion is not the human's label yet: a broken line and a hollow flag, in the same colour.
        const lineW = active ? 2 : 1
        for (let y = RULER_H; y < h; y += 7) ctx.fillRect(box.x, y, lineW, 4)
      } else {
        ctx.fillRect(box.x, RULER_H, active ? 2 : 1, h - RULER_H)
      }
      ctx.globalAlpha = 1
      ctx.beginPath()
      ctx.roundRect(box.left + (suggested ? 0.5 : 0), box.top + (suggested ? 0.5 : 0), box.right - box.left - (suggested ? 1 : 0), FLAG_H - (suggested ? 1 : 0), [0, 3, 3, 0])
      if (suggested) {
        ctx.fillStyle = palette.surface1
        ctx.fill()
        ctx.strokeStyle = color
        ctx.lineWidth = 1
        ctx.setLineDash([3, 2])
        ctx.stroke()
        ctx.setLineDash([])
      } else {
        ctx.fill()
      }
      if (role === 'preprime-break' || role === 'postprime-break') {
        // These two breaks belong to the Prime Drop: a Prime-coloured edge says so.
        ctx.fillStyle = palette.prime
        ctx.fillRect(box.left, box.top, 3, FLAG_H)
      }
      if (active) {
        ctx.strokeStyle = palette.text1
        ctx.lineWidth = 1.5
        ctx.stroke()
      }
      ctx.fillStyle = suggested ? color : palette.surface0
      ctx.save()
      ctx.beginPath()
      ctx.rect(box.left, box.top, box.right - box.left - 2, FLAG_H)
      ctx.clip()
      ctx.fillText(texts.get(box.id) ?? '', box.left + FLAG_PAD_X, box.top + FLAG_H / 2 + 0.5)
      ctx.restore()
    }
  }

  // --- pointer hairline --------------------------------------------------------
  if (scene.hoverX !== null) {
    ctx.fillStyle = palette.text1
    ctx.globalAlpha = 0.28
    ctx.fillRect(Math.round(scene.hoverX), RULER_H, 1, h - RULER_H)
    ctx.globalAlpha = 1
    const sec = view.startSec + scene.hoverX * view.secPerPx
    const note = scene.dragNote ?? (grid ? `${formatBarBeat(meter, Math.floor(secToBeat(grid, sec) + 1e-6))}  ${formatTime(sec)}` : formatTime(sec))
    ctx.font = `10px ${palette.fontMono}`
    const noteW = ctx.measureText(note).width + 10
    const noteX = scene.hoverX + 8 + noteW > w ? scene.hoverX - 8 - noteW : scene.hoverX + 8
    const noteY = WAVE_TOP + 8
    ctx.fillStyle = scene.dragNote ? palette.accent : palette.surface3
    ctx.globalAlpha = 0.95
    ctx.beginPath()
    ctx.roundRect(noteX, noteY, noteW, 16, 3)
    ctx.fill()
    ctx.globalAlpha = 1
    ctx.fillStyle = scene.dragNote ? palette.surface0 : palette.text1
    ctx.fillText(note, noteX + 5, noteY + 8.5)
  }

  // --- playhead ----------------------------------------------------------------
  const px = xOfSec(view, scene.playheadSec)
  if (px >= -6 && px <= w + 6) {
    const x = Math.round(px)
    ctx.fillStyle = palette.playhead
    ctx.fillRect(x, 0, 1, h)
    ctx.beginPath()
    ctx.moveTo(x - 5, 0)
    ctx.lineTo(x + 6, 0)
    ctx.lineTo(x + 0.5, 7)
    ctx.closePath()
    ctx.fill()
  }
  return boxes
}

export interface OverviewScene {
  width: number
  height: number
  dpr: number
  durationSec: number
  pyramid: BandPyramid | null
  grid: BeatGrid | undefined
  sections: readonly Section[]
  markers: readonly MarkerDraw[]
  /** The detail view's window, drawn as a frame. */
  view: View
  detailWidth: number
  playheadSec: number
}

export function drawOverview(ctx: CanvasRenderingContext2D, scene: OverviewScene, palette: Palette): void {
  const { width: w, height: h, durationSec, grid } = scene
  ctx.fillStyle = palette.surface1
  ctx.fillRect(0, 0, w, h)
  if (!(durationSec > 0)) return
  const xOf = (sec: number): number => (sec / durationSec) * w
  if (grid) {
    for (const section of scene.sections) {
      const xa = Math.max(0, xOf(beatToSec(grid, section.startBeat)))
      const xb = Math.min(w, xOf(beatToSec(grid, section.endBeat)))
      fillSection(ctx, palette, scene.dpr, section.role, xa, 0, xb - xa, h)
      if (section.role !== 'intro' && xb > xa) {
        ctx.fillStyle = roleColor(palette, section.role)
        ctx.fillRect(xa, h - 3, xb - xa, 3)
      }
    }
  }
  if (scene.pyramid) {
    const mid = (h - 3) / 2
    drawBands(ctx, scene.pyramid, palette, scene.dpr, 0, durationSec / w, 0, Math.floor(w), mid, Math.max(2, mid - 3))
  }
  if (grid) {
    for (const marker of scene.markers) {
      ctx.fillStyle = roleColor(palette, marker.role)
      const x = Math.round(xOf(beatToSec(grid, marker.beat)))
      if (marker.suggested) for (let y = 0; y < h; y += 6) ctx.fillRect(x, y, 1, 3)
      else ctx.fillRect(x, 0, marker.role === 'prime-drop' ? 2 : 1, h)
    }
  }
  const left = xOf(scene.view.startSec)
  const right = xOf(scene.view.startSec + scene.detailWidth * scene.view.secPerPx)
  const frameLeft = Math.max(0, left)
  const frameW = Math.max(3, Math.min(w, right) - frameLeft)
  // Everything outside the detail view's window is dimmed, so the window reads as a lens.
  ctx.fillStyle = palette.surface0
  ctx.globalAlpha = 0.55
  ctx.fillRect(0, 0, frameLeft, h)
  ctx.fillRect(frameLeft + frameW, 0, Math.max(0, w - frameLeft - frameW), h)
  ctx.globalAlpha = 1
  ctx.strokeStyle = palette.accent
  ctx.lineWidth = 1
  ctx.strokeRect(frameLeft + 0.5, 0.5, frameW - 1, h - 1)
  ctx.fillStyle = palette.playhead
  ctx.fillRect(Math.round(xOf(scene.playheadSec)), 0, 1, h)
}
