import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { onFrame } from '../perform/frame'
import { virtualAnchorRect } from './anchorRegistry'
import type { Coach, VirtualAnchorId } from './model'
import { placeCallout, type Box, type Placement } from './placement'
import { collapseCallout, useOnboarding } from './store'

/** Targets larger than this (px²) are panels rather than controls, and are not kept clear of. */
const KEEP_CLEAR_MAX_AREA = 160 * 60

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
    // The other tutorial targets in view that are controls (a button, a toggle; not whole panels, which a tip
    // cannot avoid anyway): the tip should not sit on the control the next step points at.
    const keepClear = [...document.querySelectorAll<HTMLElement>('[data-tutorial]')]
      .map((target) => target.getBoundingClientRect())
      .filter((box) => box.width > 0 && box.height > 0 && box.width * box.height <= KEEP_CLEAR_MAX_AREA && !(Math.abs(box.x - anchor.x) < 1 && Math.abs(box.y - anchor.y) < 1))
      .map((box) => ({ x: box.x, y: box.y, w: box.width, h: box.height }))
    setPlacement(placeCallout(anchor, size, { w: window.innerWidth, h: window.innerHeight }, side, keepClear))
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
  return (
    <>
      <div className="coach-ring" style={ringStyle(box)} data-testid="coach-ring" data-anchor={coach.anchor.selector} />
      {coach.callout && !collapsed && <Callout key={viewKey} anchor={box} text={coach.callout.text} side={coach.callout.side} onCollapse={() => collapseCallout(viewKey)} />}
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
