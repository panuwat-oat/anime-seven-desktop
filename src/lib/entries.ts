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
  return 'yt-' + c.url.replace(/^yt:\/\//, '')
}

export function buildEntries(h: History, yt: SeriesCard[]): Entry[] {
  return Object.entries(h)
    .filter(([, r]) => !r.deleted)
    .sort((a, b) => Number(b[1].updated ?? 0) - Number(a[1].updated ?? 0))
    .map(([slug, record]) => ({
      slug,
      record,
      seriesId: seriesIdOf(record.seriesUrl) ?? yt.find((c) => ytSlug(c) === slug)?.id ?? null
    }))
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
