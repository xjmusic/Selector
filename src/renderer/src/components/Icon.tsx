import type { ReactElement } from 'react'

/** Stroke icons on a 20×20 grid; drawn inline because the dependency set has no icon library. */
const PATHS = {
  library: (
    <>
      <path d="M3 4v12M7 4v12" />
      <path d="M11 5l4.5-1.2 2 11.4-4.5 1.2z" />
    </>
  ),
  connections: (
    <>
      <path d="M8.5 11.5a3.5 3.5 0 0 0 5 0l3-3a3.5 3.5 0 0 0-5-5l-1 1" />
      <path d="M11.5 8.5a3.5 3.5 0 0 0-5 0l-3 3a3.5 3.5 0 0 0 5 5l1-1" />
    </>
  ),
  prepare: (
    <>
      <path d="M2 10h2l1.5-5 2.5 10 2.5-12 2.5 12 1.5-5h3.5" />
    </>
  ),
  perform: (
    <>
      <circle cx="10" cy="10" r="7.5" />
      <circle cx="10" cy="10" r="2" />
      <path d="M10 2.5a7.5 7.5 0 0 1 7.5 7.5" opacity="0.5" />
    </>
  ),
  settings: (
    <>
      <path d="M3 6h9M16 6h1M3 14h1M8 14h9" />
      <circle cx="14" cy="6" r="2" />
      <circle cx="6" cy="14" r="2" />
    </>
  ),
  plus: <path d="M10 4v12M4 10h12" />,
  more: (
    <>
      <circle cx="4.5" cy="10" r="1" />
      <circle cx="10" cy="10" r="1" />
      <circle cx="15.5" cy="10" r="1" />
    </>
  ),
  close: <path d="M5 5l10 10M15 5L5 15" />,
  sync: (
    <>
      <path d="M16.5 8A6.8 6.8 0 0 0 4.2 6.5L3 8" />
      <path d="M3 4v4h4" />
      <path d="M3.5 12a6.8 6.8 0 0 0 12.3 1.5L17 12" />
      <path d="M17 16v-4h-4" />
    </>
  ),
  search: (
    <>
      <circle cx="9" cy="9" r="5.5" />
      <path d="M13.2 13.2L17 17" />
    </>
  ),
  import: (
    <>
      <path d="M10 3v9M6.5 8.5L10 12l3.5-3.5" />
      <path d="M3.5 13v3.5h13V13" />
    </>
  ),
  folder: <path d="M2.5 5.5h5l1.5 2h8.5v8.5h-15z" />,
  copy: (
    <>
      <rect x="7" y="7" width="9.5" height="9.5" rx="1.5" />
      <path d="M13 7V4.5H3.5V14H7" />
    </>
  ),
  external: (
    <>
      <path d="M11 4h5v5M16 4l-7 7" />
      <path d="M14 11.5V16H4V6h4.5" />
    </>
  ),
  sortAsc: <path d="M10 15V5M6 9l4-4 4 4" />,
  sortDesc: <path d="M10 5v10M6 11l4 4 4-4" />,
} satisfies Record<string, ReactElement>

export type IconName = keyof typeof PATHS

export function Icon({ name, size = 16 }: { name: IconName; size?: number }) {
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
