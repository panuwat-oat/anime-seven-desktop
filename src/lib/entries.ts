import type { Episode, History, HistRecord, SeriesCard, SeriesDetail } from '../shared-types'
import { seriesIdOf } from './format'
import { epName, resumeTarget } from './resume'

export interface Entry {
  slug: string
  record: HistRecord
  seriesId: number | null
}

/** slug of a YouTube catalog card: url `yt://dr-stone` -> `yt-dr-stone`. */
export function ytSlug(c: SeriesCard): string {
  return c.slug || 'yt-' + c.url.replace(/^yt:\/\//, '')
}

export function buildEntries(h: History, yt: SeriesCard[]): Entry[] {
  return Object.entries(h)
    .filter(([, r]) => !r.deleted)
    .sort((a, b) => Number(b[1].updated ?? 0) - Number(a[1].updated ?? 0))
    .map(([slug, record]) => ({
      slug,
      record,
      // a yt-* record always belongs to its catalog series, whatever seriesUrl says
      seriesId: isYtSlug(slug) ? yt.find((c) => ytSlug(c) === slug)?.id ?? null : seriesIdOf(record.seriesUrl)
    }))
}

export function isYtSlug(slug: string): boolean {
  return slug.startsWith('yt-')
}

/** i.ytimg.com thumbnail of a YouTube watch / youtu.be / embed URL (or a bare 11-char id). */
export function ytThumb(url: string | undefined | null): string | undefined {
  if (!url) return undefined
  const m = /(?:[?&]v=|youtu\.be\/|\/embed\/)([\w-]{11})/.exec(url) ?? /^([\w-]{11})$/.exec(url)
  return m ? `https://i.ytimg.com/vi/${m[1]}/hqdefault.jpg` : undefined
}

/**
 * Poster of a history entry. yt-* series use the YouTube catalog poster (never another series' detail),
 * falling back to a thumbnail of the recorded video; web series use the series page poster, then the record's.
 */
export function posterFor(e: Entry, d: SeriesDetail | undefined | null, yt: SeriesCard[]): string | undefined {
  if (isYtSlug(e.slug)) {
    const card = yt.find((c) => ytSlug(c) === e.slug)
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
  const lang = d && !d.youtube && d.sub && !d.dub ? ' · ซับไทย' : ''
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
