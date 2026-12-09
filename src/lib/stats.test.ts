import { describe, expect, it } from 'vitest'
import fixtureRaw from './fixtures/fixture-events.jsonl?raw'
import expectedRaw from './fixtures/expected-stats.json?raw'
import {
  afterClear, buildCsv, claudePrompt, cleanTitleForAniList, computeStats, csvCell, csvFileName, hm, hmCompact, mapAniGenres, rawFileName, rawJson,
  THAI_GENRES, type StatEvent
} from './stats'

const NOW = 1796446800000
const TZ = 420
const events: StatEvent[] = fixtureRaw.split('\n').filter((l) => l.trim()).map((l) => JSON.parse(l))
const expected = JSON.parse(expectedRaw) as Record<string, any>
const none = () => null

describe('computeStats parity fixture', () => {
  it('7d matches the expected numbers exactly', () => {
    const s = computeStats(events, '7d', NOW, TZ, none)
    const e = expected['7d']
    expect(s.rangeStartDay).toBe(e.rangeStartDay)
    for (const k of ['totalSec', 'prevTotalSec', 'activeDays', 'daysInRange', 'avgPerDaySec', 'episodes', 'finishedEps', 'series', 'newSeries'] as const) {
      expect(s[k], k).toBe(e[k])
    }
    expect(s.bars).toEqual(e.bars)
    expect(s.timeOfDay).toEqual(e.timeOfDay)
    expect(s.genres).toEqual(e.genres)
    expect(s.unknownGenreSeries).toEqual(e.unknownGenreSeries)
    expect(s.topSeries).toEqual(e.topSeries)
    expect(s.skipOp).toEqual(e.skipOp)
    expect(s.speed).toEqual(e.speed)
    expect(s.abandoned).toEqual(e.abandoned)
    expect(s.searches).toEqual(e.searches)
  })

  it('30d matches the expected numbers', () => {
    const s = computeStats(events, '30d', NOW, TZ, none)
    const e = expected['30d']
    expect(s.rangeStartDay).toBe(e.rangeStartDay)
    for (const k of ['totalSec', 'episodes', 'finishedEps', 'series', 'newSeries'] as const) expect(s[k], k).toBe(e[k])
    expect(s.bars).toHaveLength(e.barsCount)
    expect(s.abandoned).toEqual(e.abandoned)
    expect(s.bars[0].label).toBe('6 พ.ย.')
    expect(s.bars.reduce((a, b) => a + b.sec, 0)).toBe(1500)
  })

  it('all: monthly bars and no previous period', () => {
    const s = computeStats(events, 'all', NOW, TZ, none)
    expect(s.prevTotalSec).toBeNull()
    expect(s.totalSec).toBe(1500)
    expect(s.bars.map((b) => b.label)).toEqual(['พ.ย.', 'ธ.ค.'])
    expect(s.bars.map((b) => b.sec)).toEqual([180, 1320])
    expect(s.daysInRange).toBe(16)
  })

  it('AniList genres feed the genre list; the manual set wins', () => {
    const s = computeStats(events, '7d', NOW, TZ, (slug) => (slug === 'swallowed-star' ? ['แอ็กชัน'] : slug === 'frieren' ? ['ตลก'] : null))
    expect(s.genres).toEqual([{ genre: 'แอ็กชัน', sec: 1200 }, { genre: 'ผจญภัย', sec: 120 }, { genre: 'แฟนตาซี', sec: 120 }])
    expect(s.unknownGenreSeries).toEqual([])
  })

  it('an empty log does not divide by zero', () => {
    const s = computeStats([], '7d', NOW, TZ, none)
    expect(s.totalSec).toBe(0)
    expect(s.speed).toBeNull()
    expect(s.avgPerDaySec).toBe(0)
    const a = computeStats([], 'all', NOW, TZ, none)
    expect(a.daysInRange).toBe(1)
  })

  it('events before the latest clear are ignored', () => {
    const clear: StatEvent = { id: 'c', t: 1796400000000, type: 'clear' }
    expect(afterClear([...events, clear]).map((e) => e.id)).toEqual([...events.slice(9).map((e) => e.id), 'c'])
    const s = computeStats([...events, clear], '7d', NOW, TZ, none)
    expect(s.totalSec).toBe(120)
    expect(s.series).toBe(1)
  })
})

describe('formatting', () => {
  it('hm', () => {
    expect(hm(0)).toBe('0 น.')
    expect(hm(22 * 60)).toBe('22 น.')
    expect(hm(59 * 60)).toBe('59 น.')
    expect(hm(59.6 * 60)).toBe('1 ชม.')
    expect(hm(60 * 60)).toBe('1 ชม.')
    expect(hm(100 * 60)).toBe('1 ชม. 40 น.')
    expect(hmCompact(160 * 60)).toBe('2ช. 40น.')
    expect(hmCompact(45 * 60)).toBe('45น.')
  })
})

describe('title cleaner for AniList', () => {
  it('removes Thai, brackets and the episode phrase', () => {
    expect(cleanTitleForAniList('Swallowed Star มหาศึกล้างพิภพ')).toBe('Swallowed Star')
    expect(cleanTitleForAniList('Frieren (พากย์ไทย) [4K] ตอนที่ 12')).toBe('Frieren')
    expect(cleanTitleForAniList('Dr. Stone')).toBe('Dr. Stone')
    expect(cleanTitleForAniList('  Perfect   World  ตอนที่ 3-4 ')).toBe('Perfect World')
  })
  it('Thai-only titles end up empty', () => {
    expect(cleanTitleForAniList('มหาศึกล้างพิภพ')).toBe('')
    expect(cleanTitleForAniList('(ซับไทย) ตอนที่ 5')).toBe('')
  })
})

describe('genre map', () => {
  it('maps AniList names, drops the rest, dedupes', () => {
    expect(mapAniGenres(['Action', 'Ecchi', 'Sci-Fi', 'Action', 'Slice of Life'])).toEqual(['แอ็กชัน', 'ไซไฟ', 'ชีวิตประจำวัน'])
    expect(THAI_GENRES).toHaveLength(14)
  })
})

describe('export', () => {
  it('csv has BOM, header, one row per day and series, and escapes', () => {
    const ev: StatEvent[] = [
      ...events,
      { id: 'x1', t: 1796432600000, type: 'play', slug: 'comma', ep: 1, title: 'Say "hi", world' },
      { id: 'x2', t: 1796432700000, type: 'watch', slug: 'comma', ep: 1, sec: 90, rate: 1 }
    ]
    const csv = buildCsv(ev, '7d', NOW, TZ, (s) => (s === 'frieren' ? ['ตลก'] : null))
    expect(csv.charCodeAt(0)).toBe(0xfeff)
    const lines = csv.slice(1).trimEnd().split('\r\n')
    expect(lines[0]).toBe('date,slug,title,genres,watch_min,episodes,finished_eps')
    expect(lines).toContain('2026-12-04,swallowed-star,Swallowed Star มหาศึกล้างพิภพ,,20.0,1,1')
    // frieren's manual genre_set wins over the lookup
    expect(lines).toContain('2026-12-05,frieren,Frieren คำอธิษฐานในวันที่จากลา,แฟนตาซี|ผจญภัย,2.0,1,0')
    expect(lines).toContain('2026-12-05,comma,"Say ""hi"", world",,1.5,1,0')
    expect(lines).toHaveLength(4)
  })
  it('csvCell quotes only when needed', () => {
    expect(csvCell('plain')).toBe('plain')
    expect(csvCell('a,b')).toBe('"a,b"')
    expect(csvCell('say "x"')).toBe('"say ""x"""')
    expect(csvCell('two\nlines')).toBe('"two\nlines"')
  })
  it('file names and raw json', () => {
    expect(csvFileName('7d', NOW, TZ)).toBe('anime-seven-stats-7d-20261205.csv')
    expect(rawFileName(NOW, TZ)).toBe('anime-seven-events-20261205.json')
    const arr = JSON.parse(rawJson([events[3], events[0]]))
    expect(arr.map((e: StatEvent) => e.id)).toEqual([events[0].id, events[3].id])
    expect(rawJson([{ id: 'a', t: 1, type: 'clear' }, { id: 'b', t: 0, type: 'play' }])).not.toContain('"b"')
  })
  it('claude prompt: gist form and attached-file form', () => {
    const p = claudePrompt({ gistId: 'abc123' })
    expect(p).toContain('gist abc123')
    expect(p).toContain('gh api gists/abc123')
    expect(p.split('\n')[1].startsWith('อยากรู้:')).toBe(true)
    expect(claudePrompt(null)).toContain('ไฟล์ JSON ที่แนบ')
    expect(claudePrompt(null)).not.toContain('gist')
    const f = claudePrompt({ firebase: true, uid: 'u1', gistId: null })
    expect(f).toContain('firebase database:get /users/u1/events --project anime-seven-sync')
    expect(f).not.toContain('gist')
    expect(f.split('\n')[1].startsWith('อยากรู้:')).toBe(true)
    expect(claudePrompt({ firebase: true, uid: null, gistId: null })).toContain('ไฟล์ JSON ที่แนบ')
  })
})
