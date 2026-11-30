import type { CSSProperties, ReactNode } from 'react'
import type { CellMark } from '../lib/downloads'

/** Mockup glyphs (24px grid, 2px stroke) for the corner badges of an episode cell. */
function Glyph({ children, fill }: { children: ReactNode; fill?: boolean }) {
  return (
    <svg
      viewBox="0 0 24 24"
      width={13}
      height={13}
      fill={fill ? 'currentColor' : 'none'}
      stroke={fill ? 'none' : 'currentColor'}
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {children}
    </svg>
  )
}

/**
 * Top-left badge of an episode: automatic done = grey download-check, manual done = green bookmark,
 * downloading = ring with the percent, queued = clock, paused = pause, failed = red "!" disc.
 */
export function DlBadge({ mark, percent }: { mark: CellMark; percent?: number }) {
  switch (mark) {
    case 'none':
      return null
    case 'downloading':
      return <span className="dl-ring" style={{ '--p': Math.round(percent ?? 0) } as CSSProperties} aria-hidden="true" />
    case 'autoDone':
      return <span className="dl-bd" style={{ color: 'var(--text-3)' }}><Glyph><path d="M5 20h14M8 11l3 3 6-7" /></Glyph></span>
    case 'manualDone':
      return <span className="dl-bd" style={{ color: 'var(--ok)' }}><Glyph fill><path d="M6 3h12v18l-6-4-6 4z" /></Glyph></span>
    case 'queued':
      return <span className="dl-bd" style={{ color: 'var(--text-3)' }}><Glyph><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3 2" /></Glyph></span>
    case 'paused':
      return <span className="dl-bd" style={{ color: 'var(--text-3)' }}><Glyph fill><rect x="6" y="4" width="4" height="16" rx="1" /><rect x="14" y="4" width="4" height="16" rx="1" /></Glyph></span>
    case 'failed':
      return (
        <span className="dl-bd" style={{ color: 'var(--err)' }}>
          <svg viewBox="0 0 24 24" width={13} height={13} aria-hidden="true">
            <circle cx="12" cy="12" r="10" fill="currentColor" />
            <path d="M12 7v6M12 17h0" stroke="#000" strokeWidth={2.6} strokeLinecap="round" fill="none" />
          </svg>
        </span>
      )
  }
}
