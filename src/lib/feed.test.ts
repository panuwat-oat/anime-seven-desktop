import { describe, expect, it } from 'vitest'
import { HOME_FILTERS, buildFeed, cardView, dayText, downloadedCounts, type FeedInput } from './feed'
import { buildEntries } from './entries'
import { saveEpThumb } from './thumbs'
import type { DlStatus, History, SeriesCard, SeriesDetail } from '../shared-types'

const card = (o: Partial<SeriesCard>): SeriesCard => ({ id: 1, url: '', title: 'T', fullTitle: 'T', posterUrl: 'http://p/1.jpg', dub: false, sub: false, episodeRangeText: '', ...o })
const YT = card({ id: 1000000, url: 'yt://dr-stone', title: 'Dr. STONE', slug: 'yt-dr-stone', youtube: true, episodeRangeText: 'ตอนที่ 1-96' })
const FA = card({ id: 3000001, url: 'https://fairyanime.net/watch/1.html', title: 'Tokyo Revengers', slug: 'fa-tokyo-revengers' })
const HD = card({ id: 2000001, url: 'https://4hd.me/the-mentalist/', title: 'The Mentalist', slug: '4hd-the-mentalist' })
const HR = card({ id: 4000000, url: 'https://www.123-hdr.com/visionquest', title: 'VISIONQUEST', slug: 'hdr-visionquest' })
const WEB1 = card({ id: 3113, title: 'Swallowed Star', episodeRangeText: 'ตอนที่ 245' })
const WEB2 = card({ id: 777, title: 'SANDA', episodeRangeText: 'ตอนที่ 8' })

const done = (over: Partial<DlStatus> = {}): DlStatus => ({
  state: 'done', bytes: 1, percent: 100, manual: true, updatedMs: 1, playId: 1, url: '', seriesId: 3113, seriesTitle: 'Swallowed Star', poster: 'http://p/ss.jpg', error: '', manifestUrl: '', speed: 0, ...over
})

const history: History = {
  'swallowed-star': { updated: 3000, title: 'Swallowed Star', seriesUrl: 'https://www.anime-seven.com/3113/', ep: 245, pos: 725, dur: 1245, url: 'u245' },
  'yt-dr-stone': { updated: 2000, title: 'Dr. STONE', ep: 27, pos: 100, dur: 1400, url: 'https://www.youtube.com/watch?v=nmvfym9sisM' },
  gone: { updated: 9999, deleted: true }
}

const input = (over: Partial<FeedInput> = {}): FeedInput => ({
  entries: buildEntries(history, [YT, FA, HD]), yt: [YT], fa: [FA], hd: [HD], web: [WEB1, WEB2], dl: {}, ...over
})

describe('HOME_FILTERS', () => {
  it('has the five chips in order', () => {
    expect(HOME_FILTERS.map((f) => f.label)).toEqual(['ดูต่อ', 'ทั้งหมด', 'พากย์ไทย', 'ซีรีส์ฝรั่ง', 'โหลดไว้'])
  })
})

describe('buildFeed', () => {
  it('all = history (newest first) then web updates not already in history', () => {
    const f = buildFeed('all', input())
    expect(f.map((i) => i.key)).toEqual(['swallowed-star', 'yt-dr-stone', 'web-777'])
    expect(f[2].web).toBe(true)
    expect(f[0].entry).toBeDefined()
  })

  it('continue = history only (tombstones are skipped)', () => {
    expect(buildFeed('continue', input()).map((i) => i.key)).toEqual(['swallowed-star', 'yt-dr-stone'])
  })

  it('dub = YouTube + FairyAnime catalog, linked to history when present', () => {
    const f = buildFeed('dub', input())
    expect(f.map((i) => i.key)).toEqual(['yt-dr-stone', 'fa-tokyo-revengers'])
    expect(f[0].entry?.record.ep).toBe(27)
    expect(f[1].entry).toBeUndefined()
  })

  it('series = the 4hd catalog', () => {
    expect(buildFeed('series', input()).map((i) => i.key)).toEqual(['4hd-the-mentalist'])
  })

  it('downloaded = series with at least one finished episode; pending deletes and unfinished ones do not count', () => {
    const dl = {
      'swallowed-star#244': done(),
      'swallowed-star#245': done(),
      'fa-tokyo-revengers#1': done({ seriesId: 3000001, seriesTitle: 'Tokyo Revengers' }),
      '4hd-the-mentalist#1': done({ state: 'downloading', percent: 40 }),
      'sanda#8': done({ seriesId: 777, seriesTitle: 'SANDA', poster: 'http://p/sanda.jpg' }),
      'yt-dr-stone#1': done()
    }
    const f = buildFeed('downloaded', input({ dl, hidden: new Set(['yt-dr-stone#1']) }))
    expect(f.map((i) => i.key)).toEqual(['swallowed-star', 'fa-tokyo-revengers', 'sanda'])
    expect(f.map((i) => i.held)).toEqual([2, 1, 1])
    expect(f[2].title).toBe('SANDA')
    expect(f[2].seriesId).toBe(777)
  })

  it('downloaded with nothing on disk is empty', () => {
    expect(buildFeed('downloaded', input())).toEqual([])
  })
})

describe('downloadedCounts', () => {
  it('counts done episodes per slug', () => {
    const m = downloadedCounts({ 'a#1': done(), 'a#2': done(), 'b#1': done({ state: 'queued' }) })
    expect([...m]).toEqual([['a', 2]])
  })
})

describe('dayText', () => {
  const noon = (y: number, m: number, d: number) => new Date(y, m, d, 12, 0, 0).getTime()
  it('uses calendar days', () => {
    const now = noon(2026, 10, 30)
    expect(dayText(noon(2026, 10, 30) - 11 * 3600_000, now)).toBe('วันนี้')
    expect(dayText(noon(2026, 10, 29), now)).toBe('เมื่อวาน')
    expect(dayText(noon(2026, 10, 27), now)).toBe('3 วันก่อน')
    expect(dayText(undefined, now)).toBe('')
  })
})

describe('cardView', () => {
  const now = new Date(2026, 10, 30, 21, 0, 0).getTime()
  const detail = { id: 3113, title: 'Swallowed Star', slug: 'swallowed-star', posterUrl: 'http://p/ss.jpg', channel: '', seasons: [], episodes: [{ ep: 245, playId: 1, url: 'u245', season: 0, label: '', compilation: false }, { ep: 246, playId: 2, url: 'u246', season: 0, label: '', compilation: false }] } as unknown as SeriesDetail

  it('history item mid-episode: title, time badge, progress, resume episode', () => {
    const [it] = buildFeed('continue', input({ entries: buildEntries({ 'swallowed-star': { ...history['swallowed-star'], updated: now - 1000 } }, []) }))
    const v = cardView(it, detail, {}, [], now)
    expect(v.title).toBe('Swallowed Star ตอน 245')
    expect(v.durText).toBe('12:05 / 20:45')
    expect(v.progress).toBeCloseTo(725 / 1245)
    expect(v.ep).toBe(245)
    expect(v.sub).toBe('anime-seven · เหลือ 9 นาที · วันนี้')
    expect(v.downloaded).toBe(false)
  })

  it('finished episode with a next one points at the next episode', () => {
    const e = buildEntries({ 'swallowed-star': { ...history['swallowed-star'], done: true, updated: now } }, [])
    const v = cardView(buildFeed('continue', input({ entries: e }))[0], detail, {}, [], now)
    expect(v.ep).toBe(246)
    expect(v.title).toBe('Swallowed Star ตอน 246')
    expect(v.progress).toBe(0)
    expect(v.durText).toBeUndefined()
    expect(v.sub).toContain('ตอนถัดไปของคุณ')
  })

  it('marks an episode that is on disk', () => {
    const [it] = buildFeed('continue', input())
    expect(cardView(it, detail, { 'swallowed-star#245': done() }, [], now).downloaded).toBe(true)
    expect(cardView(it, detail, { 'swallowed-star#245': done({ state: 'queued' }) }, [], now).downloaded).toBe(false)
  })

  it('anime-seven picture = the saved poster of that episode, nothing before it was opened', () => {
    const [it] = buildFeed('continue', input())
    expect(cardView(it, detail, {}, [], now).thumb).toBeUndefined()
    saveEpThumb('swallowed-star', 245, 'http://a7v.localhost/cat.animenani.com/o/x/p')
    expect(cardView(it, detail, {}, [], now).thumb).toBe('http://a7v.localhost/cat.animenani.com/o/x/p')
  })

  it('YouTube picture = i.ytimg.com mqdefault of the episode video', () => {
    const f = buildFeed('dub', input())
    expect(cardView(f[0], undefined, {}, [YT], now).thumb).toBe('https://i.ytimg.com/vi/nmvfym9sisM/mqdefault.jpg')
  })

  it('items without history open the series: no resume episode, series poster only', () => {
    const f = buildFeed('series', input())
    const v = cardView(f[0], undefined, {}, [HD], now)
    expect(v.ep).toBeNull()
    expect(v.thumb).toBeUndefined()
    expect(v.poster).toBe('http://p/1.jpg')
    expect(v.sub).toBe('4hd.me · พากย์ไทย')
    // 123-HD shares the Western row; its label and episode count (no seasons)
    const hr = buildFeed('series', input({ hd: [HD, HR] }))
    expect(hr.map((i) => i.key)).toEqual(['4hd-the-mentalist', 'hdr-visionquest'])
    expect(cardView(hr[1], undefined, {}, [HD, HR], now).sub).toBe('123-HD · พากย์ไทย')
    expect(cardView(hr[1], { episodes: [{}, {}, {}], seasons: [] } as unknown as SeriesDetail, {}, [HD, HR], now).sub).toBe('123-HD · 3 ตอน · พากย์ไทย')
    const web = buildFeed('all', input()).find((i) => i.web)!
    expect(cardView(web, undefined, {}, [], now).sub).toBe('anime-seven · ตอนที่ 8')
  })
})
