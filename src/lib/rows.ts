/** Row texts of the search results and the series info card (pure). */
import type { SeriesCard, SeriesDetail } from '../shared-types'
import type { Entry } from './entries'
import { sourceLabel } from './feed'
import { progressOf } from './resume'

/** Last number of "ตอนที่ 1-26" / "ตอนที่ 8" (= how many episodes), null when there is none. */
export function totalFromRange(text: string): number | null {
  const m = text.match(/(\d+)\D*$/)
  return m ? Number(m[1]) : null
}

export interface SearchRow {
  /** `250 ตอน` on the picture. */
  badge?: string
  /** 0..1 red line (only series with history). */
  progress: number
  /** `anime-seven · ซับไทย · ดูถึงตอน 245`. */
  meta: string
}

export function searchRow(card: SeriesCard, entry: Entry | undefined): SearchRow {
  const total = totalFromRange(card.episodeRangeText)
  const lang = card.dub ? 'พากย์ไทย' : card.sub ? 'ซับไทย' : ''
  const ep = Number(entry?.record.ep ?? 0)
  const last = entry ? `ดูถึงตอน ${ep}` : card.fullTitle.includes('จบแล้ว') ? 'จบแล้ว' : card.episodeRangeText
  let progress = 0
  if (entry) progress = total && total > 0 ? Math.min(1, ep / total) : progressOf(entry.record)
  return { badge: total ? `${total} ตอน` : undefined, progress, meta: ['anime-seven', lang, last].filter(Boolean).join(' · ') }
}

/** `anime-seven · ซับไทย · ยังไม่จบ · 250 ตอน · ดูแล้ว 244` under the title of the series info card. */
export function seriesMeta(d: SeriesDetail, watchedCount: number): string {
  const thai = d.youtube || d.fairy || d.fourhd || d.hdr
  const lang = thai || d.dub ? 'พากย์ไทย' : d.sub ? 'ซับไทย' : ''
  const parts = [sourceLabel(d.slug, d), lang]
  if (d.youtube) parts.push(`${d.seasons.length} ภาค`)
  else if (d.fourhd) parts.push(`${d.seasons.length} ซีซั่น`)
  else if (!d.fairy && !d.hdr) parts.push(d.finished ? 'จบแล้ว' : 'ยังไม่จบ')
  if (d.episodes.length > 0) parts.push(`${d.episodes.length} ตอน`)
  if (watchedCount > 0) parts.push(`ดูแล้ว ${watchedCount}`)
  return parts.filter(Boolean).join(' · ')
}

/** Next row for ↑ / ↓ in a list of `n` rows; -1 = leave the list upwards (back to the search box). */
export function stepRow(cur: number, key: 'ArrowUp' | 'ArrowDown', n: number): number {
  if (n <= 0) return -1
  if (key === 'ArrowDown') return Math.min(n - 1, cur + 1)
  return cur <= 0 ? -1 : cur - 1
}
