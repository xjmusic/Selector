import type { ReactElement } from 'react'

/** Transport and editing glyphs the shell's icon set does not have; same 20×20 stroke style. */
const PATHS = {
  play: <path d="M6 4l10 6-10 6z" fill="currentColor" />,
  pause: <path d="M6 4v12M14 4v12" strokeWidth="3" />,
  undo: (
    <>
      <path d="M7 4L3.5 7.5 7 11" />
      <path d="M3.5 7.5H12a4.5 4.5 0 0 1 0 9H8" />
    </>
  ),
  redo: (
    <>
      <path d="M13 4l3.5 3.5L13 11" />
      <path d="M16.5 7.5H8a4.5 4.5 0 0 0 0 9h4" />
    </>
  ),
  trash: (
    <>
      <path d="M4 6h12M8 6V4h4v2M6 6l.7 10h6.6L14 6" />
    </>
  ),
  star: <path d="M10 2.8l2.2 4.6 5 .7-3.6 3.5.9 5-4.5-2.4-4.5 2.4.9-5L2.8 8.1l5-.7z" />,
  starFilled: <path d="M10 2.8l2.2 4.6 5 .7-3.6 3.5.9 5-4.5-2.4-4.5 2.4.9-5L2.8 8.1l5-.7z" fill="currentColor" />,
  metronome: (
    <>
      <path d="M7.5 3h5l3 14h-11z" />
      <path d="M10 13l5-8" />
    </>
  ),
  zoomIn: (
    <>
      <circle cx="9" cy="9" r="5.5" />
      <path d="M13.2 13.2L17 17M9 6.5v5M6.5 9h5" />
    </>
  ),
  zoomOut: (
    <>
      <circle cx="9" cy="9" r="5.5" />
      <path d="M13.2 13.2L17 17M6.5 9h5" />
    </>
  ),
  fit: <path d="M3 7V4h3M17 7V4h-3M3 13v3h3M17 13v3h-3M6.5 10h7" />,
  check: <path d="M4 10.5l4 4 8-9" />,
  alert: (
    <>
      <path d="M10 3l7.5 13h-15z" />
      <path d="M10 8v4M10 14.2v.3" />
    </>
  ),
  next: <path d="M4 10h11M11 5.5l4.5 4.5-4.5 4.5" />,
  toEnd: <path d="M4 5l7 5-7 5zM15 4.5v11" />,
} satisfies Record<string, ReactElement>

export type GlyphName = keyof typeof PATHS

export function Glyph({ name, size = 16 }: { name: GlyphName; size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 20 20"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      {PATHS[name]}
    </svg>
  )
}
