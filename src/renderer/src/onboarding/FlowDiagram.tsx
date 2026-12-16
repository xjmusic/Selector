import { useEffect, useRef, useState, type ReactElement } from 'react'
import { getWindowShown, subscribeWindowShown } from '../state/windowShown'

/**
 * The welcome's picture of XJ Selector's kind of DJing: three records on three
 * lanes, each Preprime Break → Prime Drop → Postprime Break, each record's
 * Postprime Break overlapping the next one's Preprime Break, every Prime Drop
 * alone in its column. A playhead sweeps across and lights each part as it
 * passes, so it reads without reading. Drawn in the Perform timeline's own
 * colours and tags, so the live screen looks familiar later.
 *
 * Under reduced motion nothing moves: the playhead stands in the first overlap.
 *
 * The motion is SMIL, which the app's own "render nothing while the window cannot be seen" (state/windowShown.ts) does
 * not reach: an SVG animation keeps asking for a frame of its own every vsync behind `content-visibility: hidden`.
 * So the picture's clock is paused while the window is hidden or minimised (issue #16 step 10f: the welcome left open
 * in a hidden window rendered 30 frames a second for as long as it stayed open).
 */

const W = 720
const H = 196
const LANE_H = 44
const LANES = [18, 72, 126]
const CYCLE_S = 9

type Part = { kind: 'break' | 'prime'; x: number; w: number; caption: string }
/** One record = break 120, prime 160, break 120; records overlap on their breaks. */
const RECORDS: Part[][] = [
  [
    { kind: 'break', x: 0, w: 100, caption: 'PREPRIME BREAK' },
    { kind: 'prime', x: 100, w: 160, caption: '★ PRIME DROP · SOLO' },
    { kind: 'break', x: 260, w: 120, caption: 'POSTPRIME BREAK' },
  ],
  [
    { kind: 'break', x: 260, w: 120, caption: 'PREPRIME BREAK' },
    { kind: 'prime', x: 380, w: 160, caption: '★ PRIME DROP · SOLO' },
    { kind: 'break', x: 540, w: 120, caption: 'POSTPRIME BREAK' },
  ],
  [
    { kind: 'break', x: 540, w: 120, caption: 'PREPRIME BREAK' },
    { kind: 'prime', x: 660, w: 60, caption: '★ PRIME' },
  ],
]
const JOINS = [260, 540]
const PRIMES = RECORDS.map((parts, lane) => ({ lane, part: parts.find((p) => p.kind === 'prime') as Part }))
const STATIC_PLAYHEAD_X = 320

/** A fixed pseudo-random waveform, the same on every render. */
function bars(x: number, w: number, y: number, kind: Part['kind'], lane: number): ReactElement[] {
  const out: ReactElement[] = []
  const colours = ['var(--band-low)', 'var(--band-mid)', 'var(--band-high)']
  let seed = Math.round(x * 7 + lane * 131 + 17)
  for (let bx = x + 3; bx < x + w - 3; bx += 5) {
    seed = (seed * 9301 + 49297) % 233280
    const r = seed / 233280
    const h = kind === 'prime' ? LANE_H * (0.45 + 0.45 * r) : LANE_H * (0.15 + 0.15 * r)
    const fill = kind === 'prime' ? colours[Math.floor(bx / 5) % 3] : 'var(--band-high)'
    out.push(<rect key={bx} x={bx} y={y + (LANE_H - h) / 2} width={3} height={h} rx={1} fill={fill} opacity={kind === 'prime' ? 0.75 : 0.5} />)
  }
  return out
}

function usePrefersReducedMotion(): boolean {
  const query = '(prefers-reduced-motion: reduce)'
  const [reduced, setReduced] = useState(() => typeof window !== 'undefined' && window.matchMedia(query).matches)
  useEffect(() => {
    const media = window.matchMedia(query)
    const onChange = (): void => setReduced(media.matches)
    media.addEventListener('change', onChange)
    return () => media.removeEventListener('change', onChange)
  }, [])
  return reduced
}

/** Lights a part while the sweeping playhead is over it (SMIL, so each part has its own moment in one shared cycle). */
function Lit({ x, w }: { x: number; w: number }) {
  const a = Math.max(0, x / W)
  const b = Math.min(1, (x + w) / W)
  return <animate attributeName="opacity" dur={`${CYCLE_S}s`} repeatCount="indefinite" calcMode="discrete" keyTimes={`0;${a.toFixed(4)};${b.toFixed(4)}`} values="0.5;1;0.5" />
}

/** Pauses the SMIL clock of `svg` while the window cannot be seen, and lets it run again when it can. */
export function pauseWhileUnseen(svg: Pick<SVGSVGElement, 'pauseAnimations' | 'unpauseAnimations' | 'animationsPaused'>, shown: () => boolean, subscribe: (listener: () => void) => () => void): () => void {
  const follow = (): void => {
    const paused = svg.animationsPaused()
    if (shown() && paused) svg.unpauseAnimations()
    else if (!shown() && !paused) svg.pauseAnimations()
  }
  follow()
  return subscribe(follow)
}

export function FlowDiagram() {
  const reduced = usePrefersReducedMotion()
  const ref = useRef<SVGSVGElement>(null)
  useEffect(() => {
    const svg = ref.current
    if (!svg || reduced) return
    return pauseWhileUnseen(svg, getWindowShown, subscribeWindowShown)
  }, [reduced])
  return (
    <svg
      ref={ref}
      className="flow-diagram"
      viewBox={`0 0 ${W} ${H}`}
      width="100%"
      role="img"
      aria-label="Three records overlapping: each record's Postprime Break lines up with the next record's Preprime Break, and each Prime Drop plays alone."
      data-testid="flow-diagram"
      data-motion={reduced ? 'reduced' : 'full'}
    >
      <defs>
        <pattern id="flow-hatch" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
          <rect width="2" height="6" fill="var(--surface-3)" opacity="0.5" />
        </pattern>
        <linearGradient id="flow-fade" x1="0" x2="1" y1="0" y2="0">
          <stop offset="0" stopColor="#fff" stopOpacity="0" />
          <stop offset="0.07" stopColor="#fff" stopOpacity="1" />
          <stop offset="0.93" stopColor="#fff" stopOpacity="1" />
          <stop offset="1" stopColor="#fff" stopOpacity="0" />
        </linearGradient>
        <mask id="flow-mask">
          <rect width={W} height={H} fill="url(#flow-fade)" />
        </mask>
      </defs>
      <rect width={W} height={H} rx={8} fill="var(--surface-0)" />
      <g mask="url(#flow-mask)">
        {/* Nothing is mixed over a Prime Drop: the other lanes are hatched in its column. */}
        {PRIMES.flatMap(({ lane, part }) =>
          LANES.filter((_, other) => other !== lane).map((y) => <rect key={`${lane}-${y}`} x={part.x} y={y} width={part.w} height={LANE_H} fill="url(#flow-hatch)" />),
        )}
        {RECORDS.map((parts, lane) =>
          parts.map((part) => {
            const y = LANES[lane]
            const prime = part.kind === 'prime'
            return (
              <g key={`${lane}-${part.x}`} opacity={reduced ? 1 : 0.5}>
                {!reduced && <Lit x={part.x} w={part.w} />}
                <rect
                  x={part.x + 0.5}
                  y={y + 0.5}
                  width={part.w - 1}
                  height={LANE_H - 1}
                  rx={4}
                  fill={prime ? 'var(--marker-prime-dim)' : 'var(--marker-break-dim)'}
                  stroke={prime ? 'var(--marker-prime)' : 'var(--marker-break)'}
                  strokeWidth={prime ? 2 : 1}
                />
                {bars(part.x, part.w, y, part.kind, lane)}
                {prime ? (
                  <g>
                    <rect x={part.x + 4} y={y + 4} width={Math.min(part.w - 8, 118)} height={13} rx={3} fill="var(--marker-prime)" />
                    <text x={part.x + 9} y={y + 13.5} className="flow-tag" fill="var(--surface-0)">
                      {part.caption}
                    </text>
                  </g>
                ) : (
                  <text x={part.x + 7} y={y + 13} className="flow-tag" fill="var(--marker-break)">
                    {part.caption}
                  </text>
                )}
              </g>
            )
          }),
        )}
        {JOINS.map((x, index) => (
          <g key={x}>
            <line x1={x} x2={x} y1={14} y2={LANES[2] + LANE_H} stroke="var(--marker-prime)" strokeWidth={1.5} strokeDasharray="4 3" />
            <rect x={x - 16} y={2} width={32} height={12} rx={3} fill="var(--marker-prime)" />
            <text x={x} y={11} textAnchor="middle" className="flow-tag" fill="var(--surface-0)">
              JOIN
            </text>
            {/* The basslines swap in one move, in the middle of the overlap. */}
            <line x1={x + 60} x2={x + 60} y1={LANES[index] + LANE_H + 1} y2={LANES[index + 1] - 1} stroke="var(--band-low)" strokeWidth={2} />
            <text x={x + 64} y={LANES[index] + LANE_H + 8} className="flow-small" fill="var(--band-low)">
              LOW SWAP
            </text>
          </g>
        ))}
        <line className="flow-playhead" x1={0} x2={0} y1={14} y2={LANES[2] + LANE_H + 4} stroke="var(--playhead)" strokeWidth={2} transform={reduced ? `translate(${STATIC_PLAYHEAD_X} 0)` : undefined}>
          {!reduced && <animateTransform attributeName="transform" type="translate" from="0 0" to={`${W} 0`} dur={`${CYCLE_S}s`} repeatCount="indefinite" />}
        </line>
      </g>
      {PRIMES.map(({ lane, part }) => (
        <text key={lane} x={part.x + part.w / 2} y={H - 8} textAnchor="middle" className="flow-caption" fill="var(--text-3)">
          {part.w < 100 ? '' : `record ${lane + 1}`}
        </text>
      ))}
    </svg>
  )
}
