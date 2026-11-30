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
