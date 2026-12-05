import { describe, expect, it } from 'vitest'
import type { HistRecord } from '../shared-types'
import { acknowledge, applyLatest, clearsFinished, maxSeen, newCount, orderEntries, toastDue, toastText, type NewEpItem } from './newEpisodes'

const rec = (o: Partial<HistRecord> = {}): HistRecord => ({ ep: 10, watched: [8, 9, 10], updated: 1, ...o })

describe('maxSeen', () => {
  it('is the max of watched and ep', () => {
    expect(maxSeen(rec({ ep: 12, watched: [1, 2] }))).toBe(12)
    expect(maxSeen(rec({ ep: 3, watched: [9] }))).toBe(9)
    expect(maxSeen(null)).toBe(0)
  })
})

describe('newCount', () => {
  it('no baseline yet: first fetch sets baseline = latest, no badge', () => {
    const st = applyLatest(undefined, 10)
    expect(st).toEqual({ latest: 10, baseline: 10 })
    expect(newCount(rec(), st)).toBe(0)
    expect(newCount(rec(), undefined)).toBe(0)
  })
  it('behind the latest but nothing new since the baseline: no badge', () => {
    expect(newCount(rec({ ep: 5, watched: [5] }), { baseline: 10, latest: 10 })).toBe(0)
  })
  it('3 new episodes', () => {
    expect(newCount(rec(), { baseline: 10, latest: 13 })).toBe(3)
    expect(applyLatest({ baseline: 10, latest: 10 }, 13)).toEqual({ baseline: 10, latest: 13 })
  })
  it('partially watched: watching a new episode shrinks the count', () => {
    expect(newCount(rec({ ep: 11, watched: [11] }), { baseline: 10, latest: 13 })).toBe(2)
    expect(newCount(rec({ ep: 13, watched: [13] }), { baseline: 10, latest: 13 })).toBe(0)
  })
  it('finished series never get a badge', () => {
    expect(newCount(rec({ finished: true }), { baseline: 10, latest: 13 })).toBe(0)
  })
  it('opening the series page acknowledges', () => {
    expect(newCount(rec(), acknowledge({ baseline: 10, latest: 13 }, 13))).toBe(0)
  })
})

describe('clearsFinished', () => {
  it('only a finished record starting past everything seen', () => {
    expect(clearsFinished(rec({ finished: true }), 11)).toBe(true)
    expect(clearsFinished(rec({ finished: true }), 10)).toBe(false)
    expect(clearsFinished(rec(), 11)).toBe(false)
    expect(clearsFinished(null, 11)).toBe(false)
  })
})

describe('orderEntries', () => {
  it('new first, finished last, relative order kept', () => {
    const items = [
      { s: 'a', n: false, f: false },
      { s: 'b', n: false, f: true },
      { s: 'c', n: true, f: false },
      { s: 'd', n: false, f: false },
      { s: 'e', n: true, f: false },
      { s: 'f', n: false, f: true }
    ]
    expect(orderEntries(items, (i) => i.n, (i) => i.f).map((i) => i.s)).toEqual(['c', 'e', 'a', 'd', 'b', 'f'])
  })
})

describe('toast', () => {
  const item = (slug: string, o: Partial<NewEpItem> = {}): NewEpItem => ({ slug, title: slug, from: 230, to: 232, source: 'anime-seven', latest: 232, ...o })
  it('is announced once per latest', () => {
    expect(toastDue([item('a')], {}).length).toBe(1)
    expect(toastDue([item('a')], { a: { toasted: 232 } })).toEqual([])
    expect(toastDue([item('a', { latest: 233 })], { a: { toasted: 232 } }).length).toBe(1)
  })
  it('text for one and for many', () => {
    expect(toastText([item('Swallowed Star')])).toEqual({ title: 'ตอนใหม่มาแล้ว: Swallowed Star', body: 'ตอน 230–232 · anime-seven' })
    expect(toastText([item('A', { from: 5, to: 5 })])?.body).toBe('ตอน 5 · anime-seven')
    expect(toastText([item('A'), item('B')])).toEqual({ title: 'ตอนใหม่ 2 เรื่อง', body: 'A, B' })
    expect(toastText([])).toBeNull()
  })
})
