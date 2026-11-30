import type { View } from '../hooks/nav'

/**
 * The watch page lives outside the app shell (which stays mounted but hidden while a video plays). Its app bar asks the
 * shell to show a screen through this window event: leave the player first, then dispatch.
 */
export const NAV_EVENT = 'a7:nav'

export interface NavRequest {
  view: View
  /** Search text to run (view.kind === 'search'). */
  query?: string
}

export function requestNav(r: NavRequest): void {
  window.dispatchEvent(new CustomEvent<NavRequest>(NAV_EVENT, { detail: r }))
}
