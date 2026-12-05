import { describe, expect, it } from 'vitest'
import { buildEntries, posterFor, ytThumb } from './entries'
import type { SeriesCard, SeriesDetail } from '../shared-types'

const card = { id: 1000000, url: 'yt://dr-stone', title: 'Dr. STONE', fullTitle: '', posterUrl: 'https://i.ytimg.com/vi/F0mucq3YryM/hqdefault.jpg', dub: true, sub: false, episodeRangeText: '', youtube: true, slug: 'yt-dr-stone' } as SeriesCard

describe('yt posters', () => {
  it('yt-* hero uses the catalog poster even when the record points at another series', () => {
    const [e] = buildEntries({ 'yt-dr-stone': { title: 'Dr. STONE', ep: 244, seriesUrl: 'https://www.anime-seven.com/3113/', updated: 1 } }, [card])
    expect(e.seriesId).toBe(1000000)
    expect(posterFor(e, undefined, [card])).toBe(card.posterUrl)
    const wrong = { posterUrl: 'https://x/swallowed.jpg', youtube: false, episodes: [] } as unknown as SeriesDetail
    expect(posterFor(e, wrong, [card])).toBe(card.posterUrl)
  })
  it('falls back to a thumbnail of the recorded video, and web series keep their own poster', () => {
    const [e] = buildEntries({ 'yt-dr-stone': { ep: 1, seriesUrl: 'https://www.youtube.com/watch?v=F0mucq3YryM', updated: 1 } }, [])
    expect(posterFor(e, undefined, [])).toBeUndefined()
    const d = { youtube: true, posterUrl: '', episodes: [{ url: 'https://www.youtube.com/watch?v=nmvfym9sisM' }] } as unknown as SeriesDetail
    expect(posterFor(e, d, [])).toBe('https://i.ytimg.com/vi/nmvfym9sisM/hqdefault.jpg')
    expect(ytThumb('https://youtu.be/F0mucq3YryM')).toContain('F0mucq3YryM')
    const [w] = buildEntries({ 'swallowed-star': { seriesUrl: 'https://www.anime-seven.com/3113/', poster: 'p.jpg', updated: 1 } }, [])
    expect(posterFor(w, undefined, [])).toBe('p.jpg')
  })
})

describe('4hd history entries', () => {
  const hd = { id: 2000000, url: 'https://4hd.me/tvshows/the-mentalist/', title: 'The Mentalist', fullTitle: '', posterUrl: 'https://4hd.me/p.jpg', dub: true, sub: false, episodeRangeText: '', slug: '4hd-the-mentalist' } as SeriesCard
  it('maps a 4hd-* slug to its catalog id whatever seriesUrl says, and uses the catalog poster', () => {
    const h = { '4hd-the-mentalist': { title: 'The Mentalist', ep: 3, seriesUrl: hd.url, updated: 2 }, 'yt-dr-stone': { ep: 1, updated: 1 } }
    const entries = buildEntries(h, [card, hd])
    expect(entries.map((e) => [e.slug, e.seriesId])).toEqual([['4hd-the-mentalist', 2000000], ['yt-dr-stone', 1000000]])
    expect(posterFor(entries[0], undefined, [card, hd])).toBe('https://4hd.me/p.jpg')
    // not in the catalog (yet): no series id, no poster guess from another series
    const [lone] = buildEntries({ '4hd-x': { seriesUrl: 'https://www.anime-seven.com/3113/', updated: 1 } }, [card, hd])
    expect(lone.seriesId).toBeNull()
  })
})

describe('123-HD history entries', () => {
  const hr = { id: 4000000, url: 'https://www.123-hdr.com/visionquest', title: 'VISIONQUEST', fullTitle: '', posterUrl: 'https://www.123-hdr.com/p.jpg', dub: true, sub: false, episodeRangeText: '', slug: 'hdr-visionquest' } as SeriesCard
  it('maps a hdr-* slug to its catalog id whatever seriesUrl says, and uses the catalog poster', () => {
    const h = { 'hdr-visionquest': { title: 'VISIONQUEST', ep: 2, seriesUrl: hr.url, updated: 2 }, 'yt-dr-stone': { ep: 1, updated: 1 } }
    const entries = buildEntries(h, [card, hr])
    expect(entries.map((e) => [e.slug, e.seriesId])).toEqual([['hdr-visionquest', 4000000], ['yt-dr-stone', 1000000]])
    expect(posterFor(entries[0], undefined, [card, hr])).toBe('https://www.123-hdr.com/p.jpg')
    const [lone] = buildEntries({ 'hdr-x': { seriesUrl: 'https://www.anime-seven.com/3113/', updated: 1 } }, [card, hr])
    expect(lone.seriesId).toBeNull()
  })
})
