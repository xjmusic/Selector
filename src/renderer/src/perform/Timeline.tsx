import { useEffect, useMemo, useRef } from 'react'
import { isUsableGrid } from '@core/grid'
import { isUsableMeter } from '@core/structure'
import { masterBeatOf } from '@core/timeline'
import type { Band, Meter, PlayId } from '@shared/types'
import { useAnalysis } from '../audio/analysisService'
import type { DeckEffect } from '../engine/deckCore'
import { deckLive, getPlayContext, sessionActions, sessionClock, sessionLock, sessionNow, useSession } from '../session/store'
import { useLibrary } from '../state/library'
import { toast } from '../state/toasts'
import { LOW_MATCH_TITLE, drawTimeline, overLowMatchLabel, readPalette, type Palette, type PlayRole, type PlayScene, type TimelineLive, type TimelineScene } from './drawTimeline'
import { onFrame } from './frame'
import { registerVirtualAnchors } from '../onboarding/anchorRegistry'
import type { VirtualAnchorId } from '../onboarding/model'
import { COARSE_HIT_RADIUS, HIT_RADIUS, dragPatch, editedBands, handlePoint, handlesOf, hitTestHandle, type Handle } from './handles'

/** A touch screen or pen is the main pointer: fade handles are grabbed from further away. */
const coarsePointer = (): boolean => typeof window.matchMedia === 'function' && window.matchMedia('(pointer: coarse)').matches
import { transitionsOf, userBandGains } from './mixModel'
import { markerLabels } from './recordFacts'
import { assignLanes, layoutTimeline, pxPerBeat, xOfBeat, zoomByWheel, zoomStep, type LaneIndex, type TimelineLayout, type TimelineView } from './timelineMath'
import { usePerformUi } from './uiStore'

const FALLBACK_METER: Meter = { beatsPerBar: 4, beatUnit: 4, downbeatOffset: 0 }

/** Lanes outlive the component: a record must be on the same deck lane when the human comes back to the screen. */
let laneMemory = new Map<PlayId, LaneIndex>()

export interface TimelineProbe {
  /** Paints one frame now, without waiting for an animation frame (a hidden window gets none). */
  paint(): void
  view(): TimelineView
  layout(): TimelineLayout
  /** Every handle with its position in client coordinates. */
  handles(): (Handle & { clientX: number; clientY: number })[]
  /** Share of sampled canvas pixels that differ from the background. */
  inkRatio(): number
}

declare global {
  interface Window {
    /** Test access to the live Perform screen, used by the 'perform' smoke check. */
    __selectorPerform?: {
      timeline?: TimelineProbe
      /** Re-measures the surface now: a window that is not being rendered delivers no resize observations. */
      layout?: { measure(): void }
    }
  }
}

function useScene(): TimelineScene {
  const session = useSession((s) => s.session)
  const holds = useSession((s) => s.holds)
  const decks = useSession((s) => s.decks)
  const status = useSession((s) => s.status)
  const currentPlayId = useSession((s) => s.currentPlayId)
  const upcomingPlayId = useSession((s) => s.upcomingPlayId)
  const outgoingPlayId = useSession((s) => s.outgoingPlayId)
  const records = useLibrary((s) => s.library.records)
  const revision = useAnalysis((s) => s.revision)

  return useMemo(() => {
    laneMemory = assignLanes(
      session.plays.map((p) => p.id),
      laneMemory,
    )
    let beatsPerBar = 4
    const plays: PlayScene[] = session.plays.map((play) => {
      const context = getPlayContext(play.id)
      const prep = context?.record?.prep
      const meter = prep && isUsableMeter(prep.meter) ? prep.meter : FALLBACK_METER
      const role: PlayRole = play.id === currentPlayId ? 'current' : play.id === upcomingPlayId ? 'upcoming' : play.id === outgoingPlayId ? 'outgoing' : 'past'
      if (role === 'current') beatsPerBar = meter.beatsPerBar
      const deck = decks[play.id]
      const deckNote = deck?.status === 'preparing' ? `PREPARING ${Math.round(deck.progress * 100)}%` : deck?.status === 'failed' ? 'DECK FAILED' : undefined
      return {
        play,
        lane: laneMemory.get(play.id) ?? 0,
        title: context?.record ? `${context.record.title}${context.record.artists.length > 0 ? ` — ${context.record.artists.join(', ')}` : ''}` : 'Record removed from the library',
        role,
        grid: prep && isUsableGrid(prep.grid) ? prep.grid : null,
        meter,
        sections: context?.structure?.sections ?? [],
        labels: markerLabels(prep?.markers),
        waveform: context?.waveform ?? null,
        links: transitionsOf(play.id, session.transitions),
        deckNote,
      }
    })
    return { plays, transitions: session.transitions, holds, targetBpm: session.targetBpm, beatsPerBar, running: status === 'playing' }
    // `records` and `revision` are what getPlayContext reads behind the store's back.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session, holds, decks, status, currentPlayId, upcomingPlayId, outgoingPlayId, records, revision])
}

interface Pointer {
  hoverId: string | null
  drag: { id: string; downX: number; startBeat: number; refused: boolean } | null
}

export function Timeline() {
  const scene = useScene()
  const sceneRef = useRef(scene)
  sceneRef.current = scene
  const beatsVisible = usePerformUi((s) => s.beatsVisible)
  const setBeatsVisible = usePerformUi((s) => s.setBeatsVisible)
  const zoomRef = useRef(beatsVisible)
  zoomRef.current = beatsVisible

  const wrapRef = useRef<HTMLDivElement>(null)
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const size = useRef({ width: 1, height: 1, dpr: 1 })
  /**
   * Where the canvas is on the page, taken when its box is measured. The tutorial's ring follows things drawn on the
   * canvas every frame; reading the position afresh each frame would force a layout in the middle of the meters' updates.
   */
  const clientOrigin = useRef({ left: 0, top: 0, at: 0 })
  /** False until the canvas has been given the size of its box. */
  const measured = useRef(false)
  /** The size effect's measurement, for the anchors to call when the box changed without an observer callback. */
  const measureRef = useRef<(() => void) | null>(null)
  const palette = useRef<Palette | null>(null)
  const pointer = useRef<Pointer>({ hoverId: null, drag: null })
  const lastLive = useRef<{ view: TimelineView; handles: Handle[] }>({ view: { width: 1, beatsVisible, nowBeat: 0 }, handles: [] })
  const paintRef = useRef<() => void>(() => undefined)

  paintRef.current = (): void => {
    const canvas = canvasRef.current
    const ctx = canvas?.getContext('2d')
    if (!canvas || !ctx) return
    const { width, height, dpr } = size.current
    const current = sceneRef.current
    const view: TimelineView = { width, beatsVisible: zoomRef.current, nowBeat: current.running ? sessionNow() : (lastLive.current.view.nowBeat ?? 0) }
    const clockBeat = current.running ? sessionClock() : view.nowBeat
    const handles: Handle[] = []
    for (const transition of current.transitions) {
      // Handles of transitions long gone would only cost hit-tests.
      if (transition.endMasterBeat < view.nowBeat - view.beatsVisible) continue
      handles.push(...handlesOf(transition, { clockBeat, held: current.holds[transition.id]?.phase === 'waiting', stopped: !current.running }))
    }
    const userGains = new Map<PlayId, Record<Band, number>>()
    const effects = new Map<PlayId, { effect: DeckEffect; masterBeat: number }>()
    for (const { play } of current.plays) {
      const deck = current.running ? deckLive(play.id) : undefined
      if (!deck) continue
      userGains.set(play.id, userBandGains(deck.user))
      if (deck.effect !== 'none' && deck.status === 'scheduled') effects.set(play.id, { effect: deck.effect, masterBeat: masterBeatOf(play, deck.positionRecordBeat) })
    }
    const live: TimelineLive = {
      lock: current.running ? sessionLock() : null,
      handles,
      userGains,
      effects,
      hoverId: pointer.current.hoverId,
      dragId: pointer.current.drag?.id ?? null,
    }
    lastLive.current = { view, handles }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    drawTimeline(ctx, height, (palette.current ??= readPalette()), current, view, live)
  }

  // Size: the backing store follows the CSS box and the screen's pixel ratio.
  useEffect(() => {
    const wrap = wrapRef.current
    const canvas = canvasRef.current
    if (!wrap || !canvas) return
    const measure = (): void => {
      const dpr = window.devicePixelRatio || 1
      const width = Math.max(1, Math.floor(wrap.clientWidth))
      const height = Math.max(1, Math.floor(wrap.clientHeight))
      const box = canvas.getBoundingClientRect()
      clientOrigin.current = { left: box.left, top: box.top, at: performance.now() }
      const previous = size.current
      // Setting a canvas's size reallocates and clears it, so only when something changed.
      if (measured.current && previous.width === width && previous.height === height && previous.dpr === dpr) return
      canvas.width = Math.round(width * dpr)
      canvas.height = Math.round(height * dpr)
      canvas.style.width = `${width}px`
      canvas.style.height = `${height}px`
      size.current = { width, height, dpr }
      measured.current = true
      paintRef.current()
    }
    // The observer reports the box once as soon as it starts observing, after the browser's own layout and before
    // the first paint. Measuring here as well would force that layout early, inside the mount, and size and paint
    // the canvas twice: that was most of the hitch when the live surface appears.
    measureRef.current = measure
    const observer = new ResizeObserver(measure)
    observer.observe(wrap)
    // A window that is not being rendered (hidden, minimised) gets no observer callbacks; it still needs its size.
    const unrendered = setTimeout(measure, 80)
    // Moving the window to a screen with another pixel ratio changes no box, so it needs its own trigger.
    let query = window.matchMedia(`(resolution: ${window.devicePixelRatio || 1}dppx)`)
    const onDpr = (): void => {
      query.removeEventListener('change', onDpr)
      query = window.matchMedia(`(resolution: ${window.devicePixelRatio || 1}dppx)`)
      query.addEventListener('change', onDpr)
      measure()
    }
    query.addEventListener('change', onDpr)
    return () => {
      measureRef.current = null
      clearTimeout(unrendered)
      observer.disconnect()
      query.removeEventListener('change', onDpr)
    }
  }, [])

  useEffect(() => onFrame(() => measured.current && paintRef.current()), [])
  // A change of plan or zoom is painted at once, also when no animation frame is coming (hidden window).
  // Not before the canvas has its size, though: that first picture is painted by the measurement.
  useEffect(() => {
    if (measured.current) paintRef.current()
  }, [scene, beatsVisible])

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    // React registers wheel listeners as passive; zooming must be able to stop the page from scrolling.
    const onWheel = (event: WheelEvent): void => {
      event.preventDefault()
      setBeatsVisible(zoomByWheel(zoomRef.current, event.deltaY))
    }
    canvas.addEventListener('wheel', onWheel, { passive: false })
    const probe: TimelineProbe = {
      paint: () => paintRef.current(),
      view: () => lastLive.current.view,
      layout: () => layoutTimeline(size.current.height),
      handles: () => {
        const rect = canvas.getBoundingClientRect()
        const layout = layoutTimeline(size.current.height)
        return lastLive.current.handles.map((handle) => {
          const point = handlePoint(handle, lastLive.current.view, layout)
          return { ...handle, clientX: rect.left + point.x, clientY: rect.top + point.y }
        })
      },
      inkRatio: () => {
        const ctx = canvas.getContext('2d')
        if (!ctx || canvas.width < 2 || canvas.height < 2) return 0
        const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data
        let ink = 0
        let total = 0
        for (let i = 0; i < data.length; i += 4 * 37) {
          total++
          // Anything clearly brighter than the near-black surfaces counts as drawn.
          if (data[i] + data[i + 1] + data[i + 2] > 140) ink++
        }
        return total > 0 ? ink / total : 0
      },
    }
    window.__selectorPerform = { ...window.__selectorPerform, timeline: probe }
    // The tutorial points at things drawn here; their rectangles come from the view and layout of the last paint.
    const unregisterAnchors = registerVirtualAnchors((id: VirtualAnchorId) => {
      if (!measured.current) return null
      // Something above the canvas (the guide bar coming or going) can move it without resizing it: twice a
      // second the position is read again, which is no cost; every frame would be.
      if (performance.now() - clientOrigin.current.at > 500) {
        // A window that is not being rendered (hidden) gets no observer callbacks, so a box that changed size
        // meanwhile would leave the anchors on the old width: measured again here (the hidden smoke window on a
        // Windows CI runner put the JOIN anchor past the canvas's right edge that way, issue #16 step 9).
        const wrap = wrapRef.current
        if (wrap && (Math.floor(wrap.clientWidth) !== size.current.width || Math.floor(wrap.clientHeight) !== size.current.height)) measureRef.current?.()
        const box = canvas.getBoundingClientRect()
        clientOrigin.current = { left: box.left, top: box.top, at: performance.now() }
      }
      // After the block above: a measurement there repaints, which gives a new view and size.
      const { view } = lastLive.current
      const { width, height } = size.current
      const origin = clientOrigin.current
      const layout = layoutTimeline(height)
      const now = view.nowBeat
      const column = (beat: number, y: number, h: number): { x: number; y: number; w: number; h: number } | null => {
        const x = xOfBeat(view, beat)
        if (!Number.isFinite(x) || x < 0 || x > width) return null
        return { x: origin.left + x - 3, y: origin.top + y, w: 6, h }
      }
      const transitions = sceneRef.current.transitions
      switch (id) {
        case 'perform-join': {
          const next = transitions.find((t) => t.startMasterBeat >= now) ?? transitions.find((t) => t.endMasterBeat > now)
          return next ? column(next.startMasterBeat, 0, height) : null
        }
        case 'perform-low-swap': {
          const next = transitions.find((t) => t.endMasterBeat > now)
          return next ? column(next.lowSwapMasterBeat, layout.auto.low.y, layout.auto.low.h) : null
        }
        case 'perform-lock-tag': {
          const lock = sessionLock()
          return lock && !lock.locked ? column(lock.lockMasterBeat, layout.ruler.y, layout.ruler.h) : null
        }
        case 'perform-fade-handle': {
          const handle = lastLive.current.handles.find((h) => !h.disabled)
          if (!handle) return null
          const point = handlePoint(handle, view, layout)
          return { x: origin.left + point.x - 8, y: origin.top + point.y - 8, w: 16, h: 16 }
        }
      }
    })
    return () => {
      unregisterAnchors()
      canvas.removeEventListener('wheel', onWheel)
      if (window.__selectorPerform?.timeline === probe) window.__selectorPerform = { ...window.__selectorPerform, timeline: undefined }
    }
  }, [setBeatsVisible])

  const localPoint = (event: React.PointerEvent<HTMLCanvasElement>): { x: number; y: number } => {
    const rect = event.currentTarget.getBoundingClientRect()
    return { x: event.clientX - rect.left, y: event.clientY - rect.top }
  }

  const hit = (x: number, y: number): Handle | null =>
    hitTestHandle(lastLive.current.handles, lastLive.current.view, layoutTimeline(size.current.height), x, y, coarsePointer() ? COARSE_HIT_RADIUS : HIT_RADIUS)

  const applyDrag = (x: number, fine: boolean): void => {
    const drag = pointer.current.drag
    if (!drag) return
    const handle = lastLive.current.handles.find((h) => h.id === drag.id)
    const transition = handle && sceneRef.current.transitions.find((t) => t.id === handle.transitionId)
    if (!handle || !transition) return
    // Relative to where the corner was grabbed, in pixels: holding the pointer still holds the corner on its beat while the timeline scrolls on.
    const target = drag.startBeat + (x - drag.downX) / pxPerBeat(lastLive.current.view)
    const patch = dragPatch(transition, handle, target, { fine, clockBeat: sessionClock() })
    if (!patch) return
    const result = sessionActions.editMove(transition.id, handle.band, patch)
    if (!result.ok && !drag.refused) {
      drag.refused = true
      toast.error(result.reason)
    }
  }

  const endDrag = (event: React.PointerEvent<HTMLCanvasElement>): void => {
    if (!pointer.current.drag) return
    pointer.current.drag = null
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId)
    // A drag released outside the canvas gets no leave event afterwards, so the highlight is settled here.
    const { x, y } = localPoint(event)
    pointer.current.hoverId = hit(x, y)?.id ?? null
    paintRef.current()
  }

  const onPointerDown = (event: React.PointerEvent<HTMLCanvasElement>): void => {
    if (event.button !== 0) return
    paintRef.current()
    const { x, y } = localPoint(event)
    const handle = hit(x, y)
    if (!handle) return
    event.preventDefault()
    if (handle.disabled) {
      toast.info(handle.reason ?? 'This point cannot be moved.')
      return
    }
    pointer.current.drag = { id: handle.id, downX: x, startBeat: handle.beat, refused: false }
    pointer.current.hoverId = handle.id
    try {
      event.currentTarget.setPointerCapture(event.pointerId)
    } catch {
      // Capture is a convenience (the drag survives leaving the canvas); a pointer that cannot be captured still drags inside it.
    }
    paintRef.current()
  }

  const onPointerMove = (event: React.PointerEvent<HTMLCanvasElement>): void => {
    const { x, y } = localPoint(event)
    if (pointer.current.drag) {
      applyDrag(x, event.shiftKey)
      return
    }
    const handle = hit(x, y)
    const id = handle?.id ?? null
    event.currentTarget.style.cursor = handle ? (handle.disabled ? 'not-allowed' : 'ew-resize') : 'default'
    // A canvas has one title; it explains the low-match strip while the pointer is on its label.
    const title = overLowMatchLabel(layoutTimeline(size.current.height), x, y) ? LOW_MATCH_TITLE : ''
    if (event.currentTarget.title !== title) event.currentTarget.title = title
    if (id !== pointer.current.hoverId) {
      pointer.current.hoverId = id
      paintRef.current()
    }
  }

  const onPointerLeave = (): void => {
    if (pointer.current.drag || pointer.current.hoverId === null) return
    pointer.current.hoverId = null
    paintRef.current()
  }

  return (
    <section className="pf-timeline" aria-label="Timeline">
      <TimelineToolbar />
      <div className="pf-timeline-canvas" ref={wrapRef}>
        <canvas
          ref={canvasRef}
          data-testid="perform-timeline"
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={endDrag}
          onPointerCancel={endDrag}
          onLostPointerCapture={endDrag}
          onPointerLeave={onPointerLeave}
        />
      </div>
    </section>
  )
}

/** Zoom, and the state of the transition that can be edited right now with its "reset to auto". */
function TimelineToolbar() {
  const beatsVisible = usePerformUi((s) => s.beatsVisible)
  const setBeatsVisible = usePerformUi((s) => s.setBeatsVisible)
  const beat = useSession((s) => s.beat)
  const transitions = useSession((s) => s.session.transitions)
  const plays = useSession((s) => s.session.plays)
  const holds = useSession((s) => s.holds)
  const records = useLibrary((s) => s.library.records)

  const transition = transitions.find((t) => t.endMasterBeat > beat)
  const incoming = transition ? plays.find((p) => p.id === transition.toPlayId) : undefined
  const title = incoming ? (records.find((r) => r.id === incoming.recordId)?.title ?? 'the next record') : null
  const edited = transition ? editedBands(transition) : []
  // Only while the deck is still awaited; once it has joined, the re-timed transition is editable like any other.
  const held = transition ? holds[transition.id]?.phase === 'waiting' : false
  const started = transition ? beat >= transition.startMasterBeat : false

  const reset = (): void => {
    if (!transition) return
    const result = sessionActions.resetMoves(transition.id)
    if (!result.ok) toast.error(result.reason)
  }

  return (
    <div className="pf-timeline-bar">
      <span className="pf-eyebrow">Timeline</span>
      <span className="pf-legend" aria-hidden="true">
        <i className="pf-legend-out" /> outgoing fade <i className="pf-legend-in" /> incoming fade
      </span>
      <span className="grow" />
      {transition && title ? (
        <span className="pf-transition-state truncate" data-testid="perform-transition-state">
          <span className="faint">{started ? 'Mixing into' : 'Next transition into'}</span> <strong>{title}</strong>
          <span className="faint num"> · {Math.round(((transition.endMasterBeat - transition.startMasterBeat) / transition.beatsPerBar) * 10) / 10} bars</span>
          {edited.length > 0 ? (
            <span className="pill pill-accent">
              {edited.length} band{edited.length === 1 ? '' : 's'} edited by hand
            </span>
          ) : (
            <span className="pill">automatic</span>
          )}
        </span>
      ) : (
        <span className="faint">No transition planned yet</span>
      )}
      <button
        type="button"
        className="btn btn-sm"
        onClick={reset}
        disabled={!transition || edited.length === 0 || held}
        title={held ? 'This transition is on hold for a late deck; it can be edited again once the record has joined.' : 'Discard the hand edits and restore the automatic choreography from the playhead on'}
        data-testid="perform-reset-moves"
      >
        Reset to auto
      </button>
      <span className="pf-zoom">
        <button type="button" className="btn btn-sm btn-icon" onClick={() => setBeatsVisible(zoomStep(beatsVisible, -1))} aria-label="Zoom out" title="Zoom out (−)">
          −
        </button>
        <span className="num pf-zoom-value" title="Beats visible; scroll over the timeline to zoom">
          {Math.round(beatsVisible)} beats
        </span>
        <button type="button" className="btn btn-sm btn-icon" onClick={() => setBeatsVisible(zoomStep(beatsVisible, 1))} aria-label="Zoom in" title="Zoom in (+)">
          +
        </button>
      </span>
    </div>
  )
}
