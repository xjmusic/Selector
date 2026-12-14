import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { onFrame } from '../perform/frame'
import { virtualAnchorRect } from './anchorRegistry'
import type { Coach, VirtualAnchorId } from './model'
import { placeCallout, type Box, type Obstacle, type Placement } from './placement'
import { collapseCallout, useOnboarding } from './store'

/** Tutorial targets larger than this (px²) are panels rather than controls, and are not kept clear of. */
const KEEP_CLEAR_MAX_AREA = 160 * 60
/**
 * Everything a human may click or drag: a tip should not sit on any of it when there is room elsewhere (it lets
 * clicks through anyway, but a control under a tip is hard to see). Canvases are the waveforms and the timeline,
 * where markers, flags and fade handles are clicked.
 */
const CONTROLS = 'button, input, select, textarea, a[href], [role="slider"], [role="button"], [role="tab"], canvas, [data-tutorial]'
/** Larger than this share of the window, an element is a surface (the whole timeline), not a control to avoid. */
const CONTROL_MAX_SHARE = 0.35
/** A canvas is mostly surface (waveform, timeline body): covering it costs this much of covering a button. */
const CANVAS_WEIGHT = 0.15
/** Text a step relies on (`data-keep-clear`): as costly to cover as a control. */
const KEEP_CLEAR = '[data-keep-clear]'

/** The controls on screen, except the anchor itself and the tutorial's own layer and bar. */
function controlBoxes(anchor: Box): Obstacle[] {
  const limit = window.innerWidth * window.innerHeight * CONTROL_MAX_SHARE
  const boxes: Obstacle[] = []
  for (const element of document.querySelectorAll<HTMLElement>(`${CONTROLS}, ${KEEP_CLEAR}`)) {
    if (element.closest('#tutorial-layer, [data-testid="guide-bar"]')) continue
    const rect = element.getBoundingClientRect()
    if (rect.width <= 0 || rect.height <= 0 || rect.bottom < 0 || rect.right < 0 || rect.top > window.innerHeight || rect.left > window.innerWidth) continue
    const area = rect.width * rect.height
    if (element.hasAttribute('data-tutorial') && !element.matches('button, input, select, canvas') && area > KEEP_CLEAR_MAX_AREA) continue
    if (area > limit) continue
    // The anchor and what is inside it are what the ring points at; the placement keeps clear of those already.
    if (rect.left >= anchor.x - 1 && rect.top >= anchor.y - 1 && rect.right <= anchor.x + anchor.w + 1 && rect.bottom <= anchor.y + anchor.h + 1) continue
    boxes.push({ x: rect.left, y: rect.top, w: rect.width, h: rect.height, ...(element instanceof HTMLCanvasElement ? { weight: CANVAS_WEIGHT } : {}) })
  }
  return boxes
}

/** The ring sits this far outside its target, so the target's own outline stays visible. */
const RING_GAP = 4
/** DOM anchors are re-measured at least this often: a target can move without anything the observers see (a sibling's text growing). */
const REMEASURE_MS = 750

/**
 * Whether a DOM target can be pointed at: it has a size, its middle is in the
 * window, and nothing else is on top of it there (clipped, scrolled away or
 * covered targets fail this, e.g. the lock chip under another panel).
 */
function visibleBox(element: Element): Box | null {
  const rect = element.getBoundingClientRect()
  if (rect.width <= 0 || rect.height <= 0) return null
  const cx = rect.left + rect.width / 2
  const cy = rect.top + rect.height / 2
  if (cx < 0 || cy < 0 || cx > window.innerWidth || cy > window.innerHeight) return null
  const hit = document.elementFromPoint(cx, cy)
  if (!hit || (hit !== element && !element.contains(hit))) return null
  return { x: rect.left, y: rect.top, w: rect.width, h: rect.height }
}

/** The union of every visible element matching `selector` (the three kill buttons of a deck, say), or null. */
function measureSelector(selector: string, edge: Coach['edge']): Box | null {
  let union: Box | null = null
  for (const element of document.querySelectorAll(selector)) {
    const box = visibleBox(element)
    if (!box) continue
    if (!union) union = box
    else {
      const x = Math.min(union.x, box.x)
      const y = Math.min(union.y, box.y)
      union = { x, y, w: Math.max(union.x + union.w, box.x + box.w) - x, h: Math.max(union.y + union.h, box.y + box.h) - y }
    }
  }
  if (union && edge === 'top') return { ...union, h: 4 }
  return union
}

const sameBox = (a: Box | null, b: Box | null): boolean =>
  a === b || (a !== null && b !== null && Math.round(a.x) === Math.round(b.x) && Math.round(a.y) === Math.round(b.y) && Math.round(a.w) === Math.round(b.w) && Math.round(a.h) === Math.round(b.h))

/**
 * Where a DOM target is, kept up to date without a polling loop per frame:
 * DOM changes, resizes and scrolls schedule one measurement in the next
 * animation frame; React state changes only when the box really moved.
 */
function useDomAnchor(selector: string | null, edge: Coach['edge']): Box | null {
  const [box, setBox] = useState<Box | null>(null)
  useEffect(() => {
    if (!selector) {
      setBox(null)
      return
    }
    let frame = 0
    let fallback: ReturnType<typeof setTimeout> | null = null
    let current: Box | null = null
    const measure = (): void => {
      if (frame !== 0) cancelAnimationFrame(frame)
      if (fallback !== null) clearTimeout(fallback)
      frame = 0
      fallback = null
      const next = measureSelector(selector, edge)
      if (!sameBox(current, next)) {
        current = next
        setBox(next)
      }
      // The target itself may only appear later; its own size changes are watched once it is there.
      resize.disconnect()
      resize.observe(document.documentElement)
      for (const element of document.querySelectorAll(selector)) resize.observe(element)
    }
    const schedule = (): void => {
      if (frame !== 0 || fallback !== null) return
      frame = requestAnimationFrame(measure)
      // A window that is not being rendered (hidden, minimised) gets no animation frames.
      fallback = setTimeout(measure, 120)
    }
    const resize = new ResizeObserver(schedule)
    const mutations = new MutationObserver(schedule)
    const root = document.querySelector('.app') ?? document.body
    mutations.observe(root, { childList: true, subtree: true, attributes: true, attributeFilter: ['data-tutorial', 'data-record-id', 'disabled', 'class'] })
    window.addEventListener('scroll', schedule, { capture: true, passive: true })
    window.addEventListener('resize', schedule)
    const timer = setInterval(schedule, REMEASURE_MS)
    schedule()
    return () => {
      if (frame !== 0) cancelAnimationFrame(frame)
      if (fallback !== null) clearTimeout(fallback)
      resize.disconnect()
      mutations.disconnect()
      window.removeEventListener('scroll', schedule, { capture: true })
      window.removeEventListener('resize', schedule)
      clearInterval(timer)
    }
  }, [selector, edge])
  return box
}

function ringStyle(box: Box): React.CSSProperties {
  // Kept inside the window: a target that runs off the edge (a chip clipped by a narrow panel) still gets a closed
  // ring around the part that shows, rather than one whose edge is cut off by the window.
  const left = Math.max(1, box.x - RING_GAP)
  const top = Math.max(1, box.y - RING_GAP)
  const right = Math.min(window.innerWidth - 1, box.x + box.w + RING_GAP)
  const bottom = Math.min(window.innerHeight - 1, box.y + box.h + RING_GAP)
  return { left, top, width: Math.max(0, right - left), height: Math.max(0, bottom - top) }
}

/**
 * The ring around a thing drawn on the Perform timeline. It moves every frame
 * with the timeline, so it is positioned by writing `transform` directly from
 * the shared animation-frame loop: no React render per frame, and the
 * rectangle comes from the timeline's own last paint (anchorRegistry.ts).
 */
function VirtualRing({ id }: { id: VirtualAnchorId }) {
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const ring = ref.current
    if (!ring) return
    let shown = false
    let last = ''
    return onFrame(() => {
      const rect = virtualAnchorRect(id)
      if (!rect) {
        if (shown) ring.style.visibility = 'hidden'
        shown = false
        return
      }
      const w = Math.round(rect.w + RING_GAP * 2)
      const h = Math.round(rect.h + RING_GAP * 2)
      const transform = `translate(${Math.round(rect.x - RING_GAP)}px, ${Math.round(rect.y - RING_GAP)}px)`
      const size = `${w}x${h}`
      if (transform !== ring.style.transform) ring.style.transform = transform
      // Only a zoom or a resize changes the size; the width/height writes are skipped otherwise.
      if (size !== last) {
        last = size
        ring.style.width = `${w}px`
        ring.style.height = `${h}px`
      }
      if (!shown) ring.style.visibility = 'visible'
      shown = true
    })
  }, [id])
  return <div ref={ref} className="coach-ring coach-ring-virtual" style={{ visibility: 'hidden' }} data-testid="coach-ring" data-anchor={id} />
}

function Callout({ anchor, text, side, onCollapse }: { anchor: Box; text: string; side: NonNullable<Coach['callout']>['side']; onCollapse(): void }) {
  const ref = useRef<HTMLDivElement>(null)
  const [placement, setPlacement] = useState<Placement | null>(null)
  const [measuredFor, setMeasuredFor] = useState('')
  const signature = `${Math.round(anchor.x)},${Math.round(anchor.y)},${Math.round(anchor.w)},${Math.round(anchor.h)}|${text}|${side}`
  useLayoutEffect(() => {
    const element = ref.current
    if (!element) return
    const size = { w: element.offsetWidth, h: element.offsetHeight }
    // Hidden (a dialog is open): nothing to measure; tried again when the anchor next moves.
    if (size.w === 0 || size.h === 0) return
    // Every control in view (see CONTROLS): the tip goes where it covers the least of them.
    setPlacement(placeCallout(anchor, size, { w: window.innerWidth, h: window.innerHeight }, side, controlBoxes(anchor)))
    setMeasuredFor(signature)
    // `signature` covers anchor, text and side.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [signature])
  // First render: invisible, to be measured. No side fits: ring only, the bar has the words.
  const ready = placement !== null && measuredFor === signature
  return (
    <div
      ref={ref}
      className={`coach-callout${ready ? ` is-${placement.side}` : ''}`}
      style={ready ? { left: placement.x, top: placement.y, ['--arrow' as string]: `${placement.arrow}px` } : { left: 0, top: 0, visibility: 'hidden' }}
      role="note"
      data-testid="coach-callout"
      hidden={measuredFor === signature && placement === null}
    >
      <span className="coach-callout-text">{text}</span>
      <button type="button" className="coach-callout-close" aria-label="Collapse this tip" title="Collapse this tip" onClick={onCollapse}>
        ×
      </button>
    </div>
  )
}

function DomCoach({ coach, viewKey, collapsed }: { coach: Coach & { anchor: { kind: 'dom' } }; viewKey: string; collapsed: boolean }) {
  const box = useDomAnchor(coach.anchor.selector, coach.edge)
  if (!box) return null
  // An `edge: 'top'` mark on an element with a lane along its top (`data-tutorial-lane`, px): the ring is the top
  // edge only, and the callout keeps off the whole lane (the waveform's marker flags, which the step asks to click).
  const lane = coach.edge === 'top' ? Number(document.querySelector<HTMLElement>(coach.anchor.selector)?.dataset.tutorialLane ?? 0) || 0 : 0
  const calloutAnchor = lane > 0 ? { ...box, h: lane } : box
  return (
    <>
      <div className="coach-ring" style={ringStyle(box)} data-testid="coach-ring" data-anchor={coach.anchor.selector} />
      {coach.callout && !collapsed && <Callout key={viewKey} anchor={calloutAnchor} text={coach.callout.text} side={coach.callout.side} onCollapse={() => collapseCallout(viewKey)} />}
    </>
  )
}

/**
 * The one coach mark of the current tutorial step: a ring on the exact
 * control to use next and, room permitting, a small callout beside it that
 * never covers it. A fixed layer above the screens and below menus, dialogs
 * and toasts; it takes no clicks except on the callout itself.
 */
export function CoachLayer() {
  const view = useOnboarding((s) => s.view)
  const collapsed = useOnboarding((s) => (view ? s.collapsed[view.key] === true : false))
  const coach = view?.coach
  return (
    <div id="tutorial-layer" className="coach-layer" aria-live="off">
      {coach?.anchor.kind === 'virtual' && <VirtualRing key={coach.anchor.id} id={coach.anchor.id} />}
      {coach?.anchor.kind === 'dom' && view && <DomCoach coach={coach as Coach & { anchor: { kind: 'dom' } }} viewKey={view.key} collapsed={collapsed} />}
    </div>
  )
}
