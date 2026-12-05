import type { Episode, History, HistRecord, SeriesCard, SeriesDetail } from '../shared-types'
import { seriesIdOf } from './format'
import { epName, resumeTarget } from './resume'

export interface Entry {
  slug: string
  record: HistRecord
  seriesId: number | null
}

/** slug of a catalog card: YouTube `yt-dr-stone` (url `yt://dr-stone`), 4hd `4hd-the-mentalist`, 123-HD `hdr-visionquest` (card.slug). */
export function ytSlug(c: SeriesCard): string {
  return c.slug || 'yt-' + c.url.replace(/^yt:\/\//, '')
}

/** `catalog` = every catalog card (YouTube + FairyAnime + 4hd + 123-HD): their `slug` ties a history record to its series id. */
export function buildEntries(h: History, catalog: SeriesCard[]): Entry[] {
  return Object.entries(h)
    .filter(([, r]) => !r.deleted)
    .sort((a, b) => Number(b[1].updated ?? 0) - Number(a[1].updated ?? 0))
    .map(([slug, record]) => ({
      slug,
      record,
      // a yt-* / 4hd-* record always belongs to its catalog series, whatever seriesUrl says
      seriesId: isCatalogSlug(slug) ? catalog.find((c) => ytSlug(c) === slug)?.id ?? null : seriesIdOf(record.seriesUrl)
    }))
}

export function isYtSlug(slug: string): boolean {
  return slug.startsWith('yt-')
}

export function isHdSlug(slug: string): boolean {
  return slug.startsWith('4hd-')
}

export function isHdrSlug(slug: string): boolean {
  return slug.startsWith('hdr-')
}

export function isFairySlug(slug: string): boolean {
  return slug.startsWith('fa-')
}

/** Series whose card lives in a catalog row of the home screen (YouTube, FairyAnime, 4hd or 123-HD). */
export function isCatalogSlug(slug: string): boolean {
  return isYtSlug(slug) || isHdSlug(slug) || isHdrSlug(slug) || isFairySlug(slug)
}

/** i.ytimg.com thumbnail of a YouTube watch / youtu.be / embed URL (or a bare 11-char id). */
export function ytThumb(url: string | undefined | null, quality: 'hqdefault' | 'mqdefault' = 'hqdefault'): string | undefined {
  if (!url) return undefined
  const m = /(?:[?&]v=|youtu\.be\/|\/embed\/)([\w-]{11})/.exec(url) ?? /^([\w-]{11})$/.exec(url)
  return m ? `https://i.ytimg.com/vi/${m[1]}/${quality}.jpg` : undefined
}

/**
 * Poster of a history entry. yt-* series use the YouTube catalog poster (never another series' detail),
 * falling back to a thumbnail of the recorded video; web series use the series page poster, then the record's.
 */
export function posterFor(e: Entry, d: SeriesDetail | undefined | null, catalog: SeriesCard[]): string | undefined {
  if (isFairySlug(e.slug)) {
    const card = catalog.find((c) => ytSlug(c) === e.slug)
    return card?.posterUrl || (d?.fairy ? d.posterUrl : '') || undefined
  }
  if (isHdSlug(e.slug)) {
    const card = catalog.find((c) => ytSlug(c) === e.slug)
    return card?.posterUrl || (d?.fourhd ? d.posterUrl : '') || undefined
  }
  if (isHdrSlug(e.slug)) {
    const card = catalog.find((c) => ytSlug(c) === e.slug)
    return card?.posterUrl || (d?.hdr ? d.posterUrl : '') || undefined
  }
  if (isYtSlug(e.slug)) {
    const card = catalog.find((c) => ytSlug(c) === e.slug)
    return card?.posterUrl || (d?.youtube ? d.posterUrl : '') || ytThumb(d?.episodes[0]?.url) || ytThumb(card?.url) || undefined
  }
  return d?.posterUrl || (e.record.poster as string | undefined) || undefined
}

export function langText(d: SeriesDetail | undefined | null): string {
  if (!d) return ''
  return d.dub ? 'พากย์ไทย' : d.sub ? 'ซับไทย' : ''
}

export function epOf(d: SeriesDetail | undefined | null, ep: number): Episode | undefined {
  return d?.episodes.find((e) => e.ep === ep)
}

/** Subtitle line of a "กำลังดู" card. */
export function cardSubtitle(e: Entry, d: SeriesDetail | undefined | null): string {
  const r = e.record
  const ep = Number(r.ep ?? 1)
  const label = epName(epOf(d, ep), ep)
  const hasNext = resumeTarget(r, d).next
  const lang = d && !d.youtube && !d.fourhd && !d.fairy && !d.hdr && d.sub && !d.dub ? ' · ซับไทย' : ''
  if (r.done) return hasNext ? `ดูจบ${label} → ${nextLabel(d, ep)}` : `ดูจบ${label}`
  const dur = Number(r.dur ?? 0)
  if (dur > 0) {
    const left = Math.ceil(Math.max(0, dur - Number(r.pos ?? 0)) / 60)
    return lang ? `${label}${lang}` : `${label} · เหลือ ${left} นาที`
  }
  return `${label}${lang}`
}

function nextLabel(d: SeriesDetail | undefined | null, ep: number): string {
  return epName(epOf(d, ep + 1), ep + 1)
}
