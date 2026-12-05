import { createContext, useContext } from 'react'

export interface PlayRequest {
  seriesId: number
  slug: string
  ep: number
  playId: number
  startPos: number
}

export type View =
  | { kind: 'home' }
  | { kind: 'series'; id: number }
  | { kind: 'search' }
  | { kind: 'settings' }
  | { kind: 'downloads' }
  | { kind: 'stats' }

/** Options of a toast raised through `flash` (default: red "เล่นไม่ได้" for 5 s). */
export interface FlashOpts {
  title?: string
  tone?: 'err' | 'info' | 'ok'
  action?: { label: string; run: () => void }
  ms?: number
}
export type FlashFn = (msg: string, opts?: FlashOpts) => void

export interface Nav {
  view: View
  canBack: boolean
  /** Replace the whole stack (sidebar). */
  goRoot: (v: View) => void
  push: (v: View) => void
  back: () => void
  onPlay: (r: PlayRequest) => void
  query: string
  setQuery: (q: string) => void
  /** Run the current query right now (Enter). */
  submitTick: number
  focusSearch: () => void
}

export const NavCtx = createContext<Nav | null>(null)

export function useNav(): Nav {
  const v = useContext(NavCtx)
  if (!v) throw new Error('NavCtx missing')
  return v
}
