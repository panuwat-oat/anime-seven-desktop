/** Where the pieces of the player go (pure: no DOM). */

/** Below this container width the compact (mini) layout is used. */
export const COMPACT_W = 560
/** Below this container width the episode column is hidden. */
export const PANEL_MIN_W = 780

/**
 * classic = the video fills the window (fullscreen, mini window, or no app bar given);
 * page = YouTube-style watch page (app bar, video left, episode column right);
 * theater = watch page with the video full width and the list underneath.
 */
export type WatchLayout = 'classic' | 'page' | 'theater'

export function watchLayout(o: { hasChrome: boolean; compact: boolean; fs: boolean; theater: boolean }): WatchLayout {
  if (!o.hasChrome || o.compact || o.fs) return 'classic'
  return o.theater ? 'theater' : 'page'
}

export function episodeColumnVisible(o: { panelOpen: boolean; compact: boolean; width: number; episodes: number }): boolean {
  return o.panelOpen && !o.compact && o.width >= PANEL_MIN_W && o.episodes > 0
}
