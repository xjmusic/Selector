import { useEffect, useRef, type RefObject } from 'react'
import { beatToSec, secToBeat } from '@core/grid'
import type { BeatGrid, MarkerId, Meter, Preparation, Section } from '@shared/types'
import type { AuditionAudio } from './audition'
import { primaryButtonHeld } from './auditionGate'
import { drawDetail, drawOverview, readPalette, type MarkerDraw, type Palette } from './draw'
import { MIN_STRETCH_BEATS, shiftGrid, snapToBeat, stretchGridTo } from './gridMath'
import { hitFlag, zoneOf, type FlagBox } from './hitTest'
import { moveMarker, setGrid } from './prepEdit'
import { currentPrep, editPrep, selectMarker, usePrepare } from './session'
import { secOfX, type View } from './view'
import type { BandPyramid } from './waveformLod'
import type { Workbench } from './workbench'

/** Everything the canvases draw that React owns. Kept in a ref so painting never waits for a render. */
export interface SceneData {
  durationSec: number
  pyramid: BandPyramid | null
  raw: AuditionAudio | null
  grid: BeatGrid | undefined
  meter: Meter
  beatCount: number
  sections: readonly Section[]
  markers: readonly MarkerDraw[]
  selectedMarkerId: MarkerId | null
  snapToBar: boolean
}

interface CanvasSize {
  width: number
  height: number
  dpr: number
}

/**
 * Keeps a canvas's backing store matched to its CSS box and the screen's
 * pixel ratio (which changes when the window moves to another monitor).
 */
function useCanvasSize(canvasRef: RefObject<HTMLCanvasElement | null>, onResize: (size: CanvasSize) => void): RefObject<CanvasSize> {
  const size = useRef<CanvasSize>({ width: 0, height: 0, dpr: 1 })
  const callback = useRef(onResize)
  callback.current = onResize
  useEffect(() => {
    const canvas = canvasRef.current
    const parent = canvas?.parentElement
    if (!canvas || !parent) return
    let query: MediaQueryList | null = null
    const measure = (): void => {
      const dpr = window.devicePixelRatio || 1
      const width = Math.max(1, Math.floor(parent.clientWidth))
      const height = Math.max(1, Math.floor(parent.clientHeight))
      canvas.width = Math.round(width * dpr)
      canvas.height = Math.round(height * dpr)
      canvas.style.width = `${width}px`
      canvas.style.height = `${height}px`
      size.current = { width, height, dpr }
      callback.current(size.current)
    }
    const watchDpr = (): void => {
      query?.removeEventListener('change', onDprChange)
      query = window.matchMedia(`(resolution: ${window.devicePixelRatio || 1}dppx)`)
      query.addEventListener('change', onDprChange)
    }
    const onDprChange = (): void => {
      measure()
      watchDpr()
    }
    const observer = new ResizeObserver(measure)
    observer.observe(parent)
    measure()
    watchDpr()
    return () => {
      observer.disconnect()
      query?.removeEventListener('change', onDprChange)
    }
  }, [canvasRef])
  return size
}

let palette: Palette | null = null
const getPalette = (): Palette => (palette ??= readPalette())

type Drag =
  | { kind: 'pan'; pointerId: number; startX: number; startView: View; moved: boolean }
  | { kind: 'marker'; pointerId: number; startX: number; markerId: MarkerId; startPrep: Preparation; key: string; moved: boolean }
  | { kind: 'shift'; pointerId: number; startX: number; startPrep: Preparation; startGrid: BeatGrid; key: string; moved: boolean }
  | { kind: 'stretch'; pointerId: number; startX: number; startPrep: Preparation; startGrid: BeatGrid; beat: number; key: string; moved: boolean }

const DRAG_THRESHOLD_PX = 3
let dragCounter = 0

interface DetailProps {
  bench: Workbench
  scene: RefObject<SceneData>
  /** A flag was double-clicked: on a Drop, that is "this is the one". */
  onFlagDoubleClick?: (markerId: MarkerId) => void
}

/**
 * The zoomable view. Pointer: click seeks, drag scrolls; a label's flag drags
 * the label (double-click a Drop's flag to make it the Prime Drop); the ruler drags the grid (phase), and Alt-drag pulls a far beat
 * to stretch the tempo. Wheel zooms around the pointer, Shift-wheel scrolls.
 */
export function DetailCanvas({ bench, scene, onFlagDoubleClick }: DetailProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const boxes = useRef<FlagBox[]>([])
  const hover = useRef<{ x: number | null; markerId: MarkerId | null; note: string | null }>({ x: null, markerId: null, note: null })
  const drag = useRef<Drag | null>(null)
  const size = useCanvasSize(canvasRef, ({ width }) => {
    bench.setDetailWidth(width)
    bench.invalidate()
  })

  useEffect(() => {
    return bench.onPaint(() => {
      const canvas = canvasRef.current
      const ctx = canvas?.getContext('2d')
      const data = scene.current
      if (!canvas || !ctx || !data || size.current.width <= 1) return
      const { width, height, dpr } = size.current
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
      boxes.current = drawDetail(
        ctx,
        {
          width,
          height,
          dpr,
          view: bench.view,
          durationSec: data.durationSec,
          pyramid: data.pyramid,
          raw: data.raw,
          grid: data.grid,
          meter: data.meter,
          beatCount: data.beatCount,
          sections: data.sections,
          markers: data.markers,
          selectedMarkerId: data.selectedMarkerId,
          hoverMarkerId: hover.current.markerId,
          playheadSec: bench.audition.audiblePosition(),
          hoverX: hover.current.x,
          dragNote: hover.current.note,
        },
        getPalette(),
      )
    })
  }, [bench, scene, size])

  // React attaches wheel listeners passively; zooming must be able to stop the page from scrolling.
  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    const onWheel = (event: WheelEvent): void => {
      event.preventDefault()
      const unit = event.deltaMode === WheelEvent.DOM_DELTA_LINE ? 16 : event.deltaMode === WheelEvent.DOM_DELTA_PAGE ? 400 : 1
      const dx = event.deltaX * unit
      const dy = event.deltaY * unit
      if (event.shiftKey || Math.abs(dx) > Math.abs(dy)) {
        bench.pan(Math.abs(dx) > Math.abs(dy) ? dx : dy)
      } else {
        const x = event.clientX - canvas.getBoundingClientRect().left
        bench.zoom(Math.exp(-dy * 0.0022), x)
      }
    }
    canvas.addEventListener('wheel', onWheel, { passive: false })
    return () => canvas.removeEventListener('wheel', onWheel)
  }, [bench])

  const localX = (event: React.PointerEvent): number => event.clientX - event.currentTarget.getBoundingClientRect().left
  const localY = (event: React.PointerEvent): number => event.clientY - event.currentTarget.getBoundingClientRect().top

  /**
   * Ends the gesture without acting on it. Every way a drag can lose its pointer without a pointerup
   * comes here (capture taken away, the window losing focus, a move that reports no button held):
   * a drag left armed would go on moving the grid or a label under a free mouse, autosave that, and
   * withdraw the record's confirmation.
   */
  const cancelDrag = (): void => {
    const active = drag.current
    drag.current = null
    bench.dragging = false
    hover.current.note = null
    const canvas = canvasRef.current
    if (active && canvas?.hasPointerCapture(active.pointerId)) canvas.releasePointerCapture(active.pointerId)
    bench.invalidate()
  }
  const cancelRef = useRef(cancelDrag)
  cancelRef.current = cancelDrag
  useEffect(() => {
    // A button released while another window has the focus never reports its pointerup here.
    const onBlur = (): void => cancelRef.current()
    window.addEventListener('blur', onBlur)
    return () => window.removeEventListener('blur', onBlur)
  }, [])

  const onPointerDown = (event: React.PointerEvent<HTMLCanvasElement>): void => {
    if (event.button !== 0) return
    const data = scene.current
    if (!data) return
    const x = localX(event)
    const y = localY(event)
    const pointerId = event.pointerId
    try {
      event.currentTarget.setPointerCapture(pointerId)
    } catch {
      // Without capture the drag ends when a move arrives with the button up (see onPointerMove).
    }
    const key = `drag:${++dragCounter}`
    const flag = hitFlag(boxes.current, x, y)
    const zone = zoneOf(y)
    const prep = currentPrep()
    if (flag) {
      selectMarker(flag.id)
      drag.current = { kind: 'marker', pointerId, startX: x, markerId: flag.id, startPrep: prep, key, moved: false }
    } else if (data.grid && event.altKey) {
      const beat = Math.round(secToBeat(data.grid, secOfX(bench.view, x)))
      drag.current = { kind: 'stretch', pointerId, startX: x, startPrep: prep, startGrid: data.grid, beat, key, moved: false }
    } else if (data.grid && (zone === 'ruler' || event.ctrlKey || event.metaKey)) {
      drag.current = { kind: 'shift', pointerId, startX: x, startPrep: prep, startGrid: data.grid, key, moved: false }
    } else {
      drag.current = { kind: 'pan', pointerId, startX: x, startView: bench.view, moved: false }
    }
  }

  const onPointerMove = (event: React.PointerEvent<HTMLCanvasElement>): void => {
    const data = scene.current
    if (!data) return
    const x = localX(event)
    const y = localY(event)
    // The pointerup was lost: what follows is plain mouse movement, not the drag.
    if (drag.current && !primaryButtonHeld(event.buttons)) cancelDrag()
    const active = drag.current
    hover.current.x = x
    if (!active) {
      const flag = hitFlag(boxes.current, x, y)
      hover.current.markerId = flag?.id ?? null
      hover.current.note = null
      event.currentTarget.style.cursor = flag ? 'grab' : zoneOf(y) === 'ruler' || event.altKey ? 'ew-resize' : 'crosshair'
      bench.invalidate()
      return
    }
    if (!active.moved && Math.abs(x - active.startX) < DRAG_THRESHOLD_PX) return
    active.moved = true
    bench.dragging = true
    const dx = x - active.startX
    switch (active.kind) {
      case 'pan':
        bench.setView({ startSec: active.startView.startSec - dx * active.startView.secPerPx, secPerPx: active.startView.secPerPx })
        hover.current.x = null
        event.currentTarget.style.cursor = 'grabbing'
        break
      case 'marker': {
        if (!data.grid) break
        // Shift flips the snap for this one drag: bar lines when beats are on, and the other way round.
        const toBar = usePrepare.getState().snapToBar !== event.shiftKey
        const beat = snapToBeat(data.grid, data.meter, secOfX(bench.view, x), { toBar, beatCount: data.beatCount })
        editPrep(() => moveMarker(active.startPrep, active.markerId, beat), { key: active.key })
        hover.current.note = `beat ${beat}`
        event.currentTarget.style.cursor = 'grabbing'
        break
      }
      case 'shift': {
        const grid = shiftGrid(active.startGrid, dx * bench.view.secPerPx)
        editPrep(() => setGrid(active.startPrep, grid), { key: active.key })
        hover.current.note = `first beat ${(grid.firstBeatSec * 1000).toFixed(1)} ms`
        break
      }
      case 'stretch': {
        if (Math.abs(active.beat) < MIN_STRETCH_BEATS) {
          hover.current.note = `grab a beat at least ${MIN_STRETCH_BEATS} beats after the first one`
          break
        }
        const grid = stretchGridTo(active.startGrid, active.beat, secOfX(bench.view, x))
        if (grid) {
          editPrep(() => setGrid(active.startPrep, grid), { key: active.key })
          hover.current.note = `${grid.bpm.toFixed(2)} BPM`
        }
        break
      }
    }
    bench.invalidate()
  }

  const endDrag = (event: React.PointerEvent<HTMLCanvasElement>, cancelled: boolean): void => {
    const active = drag.current
    drag.current = null
    bench.dragging = false
    hover.current.note = null
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId)
    const data = scene.current
    if (active && !active.moved && !cancelled && data) {
      // A click, not a drag: move the playhead (to the label, when a flag was clicked).
      const marker = active.kind === 'marker' ? data.markers.find((m) => m.id === active.markerId) : undefined
      if (marker && data.grid) bench.seek(beatToSec(data.grid, marker.beat))
      else bench.audition.seek(secOfX(bench.view, localX(event)))
    }
    bench.invalidate()
  }

  return (
    <canvas
      ref={canvasRef}
      className="prep-canvas"
      data-testid="prepare-detail-canvas"
      aria-label="Waveform with beat grid and labels"
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={(event) => endDrag(event, false)}
      onPointerCancel={(event) => endDrag(event, true)}
      onDoubleClick={(event) => {
        const rect = event.currentTarget.getBoundingClientRect()
        const flag = hitFlag(boxes.current, event.clientX - rect.left, event.clientY - rect.top)
        if (flag) onFlagDoubleClick?.(flag.id)
      }}
      // Also fires after an ordinary pointerup (endDrag releases the capture); nothing is armed by then.
      onLostPointerCapture={cancelDrag}
      onPointerLeave={() => {
        if (drag.current) return
        hover.current = { x: null, markerId: null, note: null }
        bench.invalidate()
      }}
    />
  )
}

/**
 * The whole record at a glance. A click is the needle drop: the playhead goes
 * there (and the detail view with it), as on every DJ deck. Dragging moves the
 * detail view only, so the record can be looked over without losing the place.
 */
export function OverviewCanvas({ bench, scene }: DetailProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const size = useCanvasSize(canvasRef, () => bench.invalidate())
  const press = useRef<{ startX: number; moved: boolean } | null>(null)
  // Same rule as the detail canvas: a drag whose pointerup was lost must not go on steering the view.
  const stop = (): void => {
    press.current = null
    bench.dragging = false
  }
  const stopRef = useRef(stop)
  stopRef.current = stop
  useEffect(() => {
    const onBlur = (): void => stopRef.current()
    window.addEventListener('blur', onBlur)
    return () => window.removeEventListener('blur', onBlur)
  }, [])

  useEffect(() => {
    return bench.onPaint(() => {
      const canvas = canvasRef.current
      const ctx = canvas?.getContext('2d')
      const data = scene.current
      if (!canvas || !ctx || !data || size.current.width <= 1) return
      const { width, height, dpr } = size.current
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
      drawOverview(
        ctx,
        {
          width,
          height,
          dpr,
          durationSec: data.durationSec,
          pyramid: data.pyramid,
          grid: data.grid,
          sections: data.sections,
          markers: data.markers,
          view: bench.view,
          detailWidth: bench.detailWidth,
          playheadSec: bench.audition.audiblePosition(),
        },
        getPalette(),
      )
    })
  }, [bench, scene, size])

  const secAt = (event: React.PointerEvent<HTMLCanvasElement>): number | null => {
    const data = scene.current
    if (!data || !(data.durationSec > 0)) return null
    const rect = event.currentTarget.getBoundingClientRect()
    return Math.min(data.durationSec, Math.max(0, ((event.clientX - rect.left) / rect.width) * data.durationSec))
  }

  return (
    <canvas
      ref={canvasRef}
      className="prep-canvas prep-canvas-overview"
      data-testid="prepare-overview-canvas"
      aria-label="Overview of the whole record: click to move the playhead, drag to look around"
      title="Click to move the playhead here. Drag to look around without moving it."
      onPointerDown={(event) => {
        if (event.button !== 0) return
        try {
          event.currentTarget.setPointerCapture(event.pointerId)
        } catch {
          // Without capture the drag ends when a move arrives with the button up.
        }
        press.current = { startX: event.clientX, moved: false }
      }}
      onPointerMove={(event) => {
        const active = press.current
        if (!active) return
        if (!primaryButtonHeld(event.buttons)) return void stop()
        if (!active.moved && Math.abs(event.clientX - active.startX) < DRAG_THRESHOLD_PX) return
        active.moved = true
        bench.dragging = true
        const sec = secAt(event)
        if (sec !== null) bench.center(sec)
      }}
      onPointerUp={(event) => {
        const active = press.current
        stop()
        if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId)
        if (!active || active.moved) return
        const sec = secAt(event)
        if (sec === null) return
        // The needle drop: the playhead moves, playing or not, and the detail view shows where it landed.
        bench.audition.seek(sec)
        bench.center(bench.audition.position())
      }}
      onPointerCancel={stop}
      onLostPointerCapture={stop}
    />
  )
}
