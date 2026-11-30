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
