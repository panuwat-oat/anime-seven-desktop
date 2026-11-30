import { describe, expect, it } from 'vitest'
import { COMPACT_W, PANEL_MIN_W, episodeColumnVisible, watchLayout } from './layout'

const base = { hasChrome: true, compact: false, fs: false, theater: false }

describe('watchLayout', () => {
  it('is the watch page by default and theater when asked', () => {
    expect(watchLayout(base)).toBe('page')
    expect(watchLayout({ ...base, theater: true })).toBe('theater')
  })
  it('fullscreen, mini/compact and no app bar keep the video-fills-window layout', () => {
    expect(watchLayout({ ...base, fs: true })).toBe('classic')
    expect(watchLayout({ ...base, fs: true, theater: true })).toBe('classic')
    expect(watchLayout({ ...base, compact: true })).toBe('classic')
    expect(watchLayout({ ...base, hasChrome: false })).toBe('classic')
  })
})

describe('episodeColumnVisible', () => {
  const o = { panelOpen: true, compact: false, width: 1200, episodes: 245 }
  it('shows when open, wide enough and there are episodes', () => {
    expect(episodeColumnVisible(o)).toBe(true)
    expect(episodeColumnVisible({ ...o, width: PANEL_MIN_W })).toBe(true)
  })
  it('hides when closed, narrow, compact or empty', () => {
    expect(episodeColumnVisible({ ...o, panelOpen: false })).toBe(false)
    expect(episodeColumnVisible({ ...o, width: PANEL_MIN_W - 1 })).toBe(false)
    expect(episodeColumnVisible({ ...o, compact: true })).toBe(false)
    expect(episodeColumnVisible({ ...o, episodes: 0 })).toBe(false)
    expect(COMPACT_W).toBeLessThan(PANEL_MIN_W)
  })
})
