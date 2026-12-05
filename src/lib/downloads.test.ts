import { describe, expect, it } from 'vitest'
import type { DlState, DlStatus } from '../shared-types'
import {
  EST_BYTES_PER_EP, EST_BYTES_PER_EP_4HD, GB, MB, activeList, addRange, canDownload, ctxActions, disabled, dlKey, driveOf,
  fits, formatBytes, formatGb, heldBySeries, heldLine, manualBytes, markOf, nextEpisodes, page, parseDlKey, perEpEstimate,
  prune, rangeBetween, runningPercent, selectable, toggle, toggleAll, totalOf, unwatched, type DlMap
} from './downloads'

const st = (state: DlState, manual = false, over: Partial<DlStatus> = {}): DlStatus => ({
  state, bytes: 0, percent: 0, manual, updatedMs: 0, playId: 0, url: '', seriesId: 1, seriesTitle: 'T', poster: '', error: '',
  manifestUrl: '', speed: 0, ...over
})

describe('badge mapping', () => {
  it('maps every state', () => {
    expect(markOf(undefined)).toBe('none')
    expect(markOf(st('done', false))).toBe('autoDone')
    expect(markOf(st('done', true))).toBe('manualDone')
    expect(markOf(st('downloading', true))).toBe('downloading')
    expect(markOf(st('queued'))).toBe('queued')
    expect(markOf(st('paused', true))).toBe('paused')
    expect(markOf(st('failed', true))).toBe('failed')
  })
  it('only untouched or failed cells are selectable', () => {
    expect(selectable(undefined)).toBe(true)
    expect(selectable(st('failed'))).toBe(true)
    for (const s of ['done', 'queued', 'downloading', 'paused'] as const) {
      expect(selectable(st(s))).toBe(false)
      expect(disabled(st(s))).toBe(true)
    }
    expect(disabled(undefined)).toBe(false)
  })
})

describe('selection', () => {
  const all = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]
  const map: Record<number, DlStatus> = { 4: st('done'), 6: st('queued', true), 7: st('failed', true) }
  const status = (e: number) => map[e]

  it('next 5 episodes after the current one skip the disabled ones', () => {
    expect(nextEpisodes(all, 3, 5, status)).toEqual([5, 7, 8, 9, 10])
    expect(nextEpisodes(all, 9, 5, status)).toEqual([10])
    expect(nextEpisodes([3, 1, 2], 0, 2, () => undefined)).toEqual([1, 2])
  })
  it('unwatched = every selectable episode not watched', () => {
    expect(unwatched(all, new Set([1, 2, 3]), status)).toEqual([5, 7, 8, 9, 10])
  })
  it('page = every selectable episode of the tab', () => {
    expect(page([1, 2, 3, 4, 5], status)).toEqual([1, 2, 3, 5])
  })
  it('toggle / toggleAll / prune', () => {
    expect([...toggle(new Set([1]), 2)].sort()).toEqual([1, 2])
    expect([...toggle(new Set([1, 2]), 2)]).toEqual([1])
    expect([...toggleAll(new Set([1]), [1, 2, 3])].sort()).toEqual([1, 2, 3])
    expect([...toggleAll(new Set([1, 2, 3, 9]), [1, 2, 3])]).toEqual([9])
    expect([...toggleAll(new Set([1]), [])]).toEqual([1])
    // an episode that started downloading drops out of the ticks
    expect([...prune(new Set([1, 4, 7]), status)].sort()).toEqual([1, 7])
  })
  it('Shift+click ticks the range between the anchor and the target, in screen order, skipping disabled cells', () => {
    expect(rangeBetween(all, 2, 8, status)).toEqual([2, 3, 5, 7, 8])
    expect(rangeBetween(all, 8, 2, status)).toEqual([2, 3, 5, 7, 8])
    expect(rangeBetween(all, null, 5, status)).toEqual([5])
    expect(rangeBetween(all, null, 4, status)).toEqual([])
    expect(rangeBetween(all, 99, 3, status)).toEqual([3])
    expect(rangeBetween(all, 1, 99, status)).toEqual([])
    expect([...addRange(new Set([1]), [2, 3])].sort()).toEqual([1, 2, 3])
    // a reversed tab order works the same
    expect(rangeBetween([10, 9, 8, 7], 10, 8, () => undefined)).toEqual([10, 9, 8])
  })
})

describe('context menu rows by state', () => {
  it('follow the mockup caption', () => {
    expect(ctxActions(undefined, true)).toEqual(['play', 'now', 'select'])
    expect(ctxActions(st('done', false), true)).toEqual(['play', 'keep', 'openDownloads', 'delete'])
    expect(ctxActions(st('done', true), true)).toEqual(['play', 'makeAuto', 'openDownloads', 'delete'])
    expect(ctxActions(st('downloading'), true)).toEqual(['play', 'pause', 'cancel', 'openDownloads'])
    expect(ctxActions(st('queued', true), true)).toEqual(['play', 'pause', 'cancel', 'openDownloads'])
    expect(ctxActions(st('paused', true), true)).toEqual(['play', 'resume', 'cancel', 'openDownloads'])
    expect(ctxActions(st('failed', true), true)).toEqual(['play', 'retry', 'cancel'])
    expect(ctxActions(undefined, false)).toEqual(['play'])
  })
  it('YouTube cannot be downloaded', () => {
    expect(canDownload('yt-dr-stone')).toBe(false)
    expect(canDownload('4hd-the-mentalist')).toBe(true)
    expect(canDownload('hdr-visionquest')).toBe(true)
    expect(canDownload('swallowed-star')).toBe(true)
  })
})

describe('budget', () => {
  it('estimate: average of the series done ones, else 800 MB for 4hd, else 350 MB', () => {
    const m: DlMap = {
      'a#1': st('done', true, { bytes: 100 * MB }),
      'a#2': st('done', false, { bytes: 300 * MB }),
      'a#3': st('queued'),
      'b#1': st('done', true, { bytes: 999 * MB })
    }
    expect(perEpEstimate('a', m)).toBe(200 * MB)
    expect(perEpEstimate('c', m)).toBe(EST_BYTES_PER_EP)
    expect(perEpEstimate('4hd-x', m)).toBe(EST_BYTES_PER_EP_4HD)
    expect(perEpEstimate('hdr-x', m)).toBe(EST_BYTES_PER_EP_4HD)
  })
  it('manual bytes: done real, unfinished at the estimate, failed nothing, automatic ignored', () => {
    const m: DlMap = {
      'a#1': st('done', true, { bytes: 500 * MB }),
      'a#2': st('queued', true),
      'a#3': st('failed', true, { bytes: 50 * MB }),
      'a#4': st('done', false, { bytes: 700 * MB })
    }
    expect(manualBytes(m)).toBe(500 * MB + 600 * MB)
  })
  it('fits: cap and free disk', () => {
    expect(fits(GB, 2 * GB, 4 * GB, 10 * GB)).toBe(true)
    expect(fits(3 * GB, 2 * GB, 4 * GB, 10 * GB)).toBe(false)
    expect(fits(0, 2 * GB, 50 * GB, GB)).toBe(false)
    expect(fits(0, 0, 0, 0)).toBe(true)
  })
  it('formats sizes like the Android app', () => {
    expect(formatBytes(352 * MB)).toBe('352 MB')
    expect(formatBytes(1.4 * GB)).toBe('1.4 GB')
    expect(formatGb(5.5 * GB)).toBe('5.5 GB')
    expect(totalOf(st('downloading', true, { bytes: 225 * MB, percent: 64 }), 350 * MB)).toBe(Math.round((225 * MB * 100) / 64))
    expect(totalOf(st('queued'), 350 * MB)).toBe(350 * MB)
  })
})

describe('summaries', () => {
  const m: DlMap = {
    'swallowed-star#239': st('done', false, { bytes: GB, seriesId: 3113, seriesTitle: 'Swallowed Star' }),
    'swallowed-star#244': st('done', true, { bytes: 0.8 * GB, seriesId: 3113, seriesTitle: 'Swallowed Star' }),
    'swallowed-star#242': st('downloading', true, { percent: 64 }),
    'jjk#1': st('done', true, { bytes: 0.5 * GB, seriesId: 5, seriesTitle: 'JJK' }),
    'jjk#2': st('done', true, { bytes: 0.5 * GB, seriesId: 5, seriesTitle: 'JJK' })
  }
  it('groups finished downloads by series with the "เลือกเอง" wording', () => {
    const g = heldBySeries(m)
    expect(g.map((s) => s.slug)).toEqual(['swallowed-star', 'jjk'])
    expect(heldLine(g[0])).toBe('2 ตอน · 1.8 GB · เลือกเอง 1')
    expect(heldLine(g[1])).toBe('2 ตอน · 1.0 GB · เลือกเองทั้งหมด')
    expect(heldLine({ ...g[0], manualCount: 0 })).toBe('2 ตอน · 1.8 GB')
  })
  it('active list and running percent', () => {
    expect(activeList(m).map((a) => a.key)).toEqual(['swallowed-star#242'])
    expect(runningPercent(m)).toBe(64)
    expect(runningPercent({ 'a#1': st('done') })).toBeNull()
  })
  it('keys and drive letters', () => {
    expect(parseDlKey(dlKey('a#b', 7))).toEqual({ slug: 'a#b', ep: 7 })
    expect(parseDlKey('nope')).toBeNull()
    expect(driveOf('c:\\Users\\x\\downloads')).toBe('C:')
    expect(driveOf('/home/x')).toBe('')
  })
})
