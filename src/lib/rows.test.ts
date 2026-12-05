import { describe, expect, it } from 'vitest'
import { searchRow, seriesMeta, stepRow, totalFromRange } from './rows'
import type { SeriesCard, SeriesDetail } from '../shared-types'

const card = (o: Partial<SeriesCard> = {}): SeriesCard => ({ id: 1, url: '', title: 'T', fullTitle: 'T', posterUrl: '', dub: false, sub: true, episodeRangeText: 'ตอนที่ 1-250', ...o })
const entry = (ep: number) => ({ slug: 's', seriesId: 1, record: { ep, pos: 10, dur: 100 } })

describe('totalFromRange', () => {
  it('takes the last number', () => {
    expect(totalFromRange('ตอนที่ 1-26')).toBe(26)
    expect(totalFromRange('ตอนที่ 8')).toBe(8)
    expect(totalFromRange('')).toBeNull()
    expect(totalFromRange('ตอนล่าสุด')).toBeNull()
  })
})

describe('searchRow', () => {
  it('result without history: badge, language and range', () => {
    expect(searchRow(card(), undefined)).toEqual({ badge: '250 ตอน', progress: 0, meta: 'anime-seven · ซับไทย · ตอนที่ 1-250' })
  })
  it('finished series without history says จบแล้ว', () => {
    expect(searchRow(card({ fullTitle: 'T จบแล้ว', dub: true, sub: false }), undefined).meta).toBe('anime-seven · พากย์ไทย · จบแล้ว')
  })
  it('series with history: red line and "ดูถึงตอน N"', () => {
    const r = searchRow(card(), entry(245))
    expect(r.meta).toBe('anime-seven · ซับไทย · ดูถึงตอน 245')
    expect(r.progress).toBeCloseTo(245 / 250)
  })
  it('without a total the line follows the episode progress', () => {
    expect(searchRow(card({ episodeRangeText: '' }), entry(3)).progress).toBeCloseTo(0.1)
  })
})

describe('seriesMeta', () => {
  const d = (o: Partial<SeriesDetail>) => ({ slug: 'swallowed-star', episodes: Array.from({ length: 250 }, (_, i) => ({ ep: i + 1 })), dub: false, sub: true, finished: false, seasons: [], youtube: false, channel: '', ...o }) as unknown as SeriesDetail
  it('anime-seven', () => {
    expect(seriesMeta(d({}), 244)).toBe('anime-seven · ซับไทย · ยังไม่จบ · 250 ตอน · ดูแล้ว 244')
  })
  it('YouTube catalog', () => {
    expect(seriesMeta(d({ slug: 'yt-dr-stone', youtube: true, channel: 'Ani-One', seasons: [{}, {}] as never }), 0)).toBe('YouTube · Ani-One · พากย์ไทย · 2 ภาค · 250 ตอน')
  })
  it('4hd', () => {
    expect(seriesMeta(d({ slug: '4hd-x', fourhd: true, seasons: [{}] as never, episodes: [] }), 0)).toBe('4hd.me · พากย์ไทย · 1 ซีซั่น')
  })
  it('123-HD', () => {
    expect(seriesMeta(d({ slug: 'hdr-x', hdr: true, seasons: [], episodes: Array.from({ length: 8 }, (_, i) => ({ ep: i + 1 })) as never }), 2)).toBe('123-HD · พากย์ไทย · 8 ตอน · ดูแล้ว 2')
  })
})

describe('stepRow', () => {
  it('moves down and clamps at the last row', () => {
    expect(stepRow(-1, 'ArrowDown', 3)).toBe(0)
    expect(stepRow(1, 'ArrowDown', 3)).toBe(2)
    expect(stepRow(2, 'ArrowDown', 3)).toBe(2)
  })
  it('moves up and leaves the list above the first row', () => {
    expect(stepRow(2, 'ArrowUp', 3)).toBe(1)
    expect(stepRow(0, 'ArrowUp', 3)).toBe(-1)
    expect(stepRow(0, 'ArrowDown', 0)).toBe(-1)
  })
})
