import type { A7Error, HistRecord, SeriesDetail } from '../shared-types'

/** m:ss (or h:mm:ss), ASCII digits. */
export function fmtTime(sec: number): string {
  const s = Math.max(0, Math.floor(sec))
  const h = Math.floor(s / 3600)
  const m = Math.floor((s % 3600) / 60)
  const ss = s % 60
  const p = (n: number) => String(n).padStart(2, '0')
  return h > 0 ? `${h}:${p(m)}:${p(ss)}` : `${m}:${p(ss)}`
}

/** "Swallowed Star มหาศึกล้างพิภพ" -> ["Swallowed Star", "มหาศึกล้างพิภพ"]. */
export function splitTitle(title: string): [string, string] {
  const i = title.search(/[\u0E00-\u0E7F]/)
  return i > 0 ? [title.slice(0, i).trim(), title.slice(i).trim()] : [title.trim(), '']
}

const seriesIdRe = /anime-seven\.com\/(\d+)/
/** `https://www.anime-seven.com/3113/` -> 3113 */
export function seriesIdOf(seriesUrl: string | undefined | null): number | null {
  if (!seriesUrl) return null
  const m = seriesIdRe.exec(seriesUrl)
  return m ? Number(m[1]) : null
}

export function errorText(e: unknown): string {
  const k = (e as Partial<A7Error> | null)?.kind
  switch (k) {
    case 'Blocked': return 'เว็บกันการโหลดอยู่ ลองใหม่อีกครั้ง'
    case 'Network': return 'ต่อเว็บไม่ได้ ตรวจเน็ตแล้วลองใหม่'
    case 'NotFound': return 'ไม่เจอหน้านี้'
    case 'Parse': return 'อ่านข้อมูลจากเว็บไม่ได้'
    default: return 'โหลดไม่สำเร็จ ลองใหม่อีกครั้ง'
  }
}

export function errorKind(e: unknown): string | undefined {
  return (e as Partial<A7Error> | null)?.kind
}

export function hhmm(ms: number): string {
  const d = new Date(ms)
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
}

export function agoText(ms: number, now: number): string {
  const min = Math.floor((now - ms) / 60000)
  if (min < 1) return 'เมื่อครู่'
  if (min < 60) return `${min} นาทีก่อน`
  const h = Math.floor(min / 60)
  if (h < 24) return `${h} ชั่วโมงก่อน`
  return `${Math.floor(h / 24)} วันก่อน`
}

/** Built-in per-series skip defaults (introEnd, outroSkip), same as the userscript / Android app. */
export const SERIES_SKIP: Record<string, [number, number]> = { 'swallowed-star': [140, 180] }

export interface Skip { introEnd: number; outroSkip: number }

export function skipFor(slug: string, rec: HistRecord | undefined, detail?: SeriesDetail | null): Skip {
  const s = rec?.skip
  if (s && (s.introEnd !== undefined || s.outroSkip !== undefined)) {
    return { introEnd: Number(s.introEnd ?? 0), outroSkip: Number(s.outroSkip ?? 0) }
  }
  const d = detail?.defaultSkip ?? SERIES_SKIP[slug]
  return d ? { introEnd: d[0], outroSkip: d[1] } : { introEnd: 0, outroSkip: 0 }
}

export function isLive(r: HistRecord | undefined): r is HistRecord {
  return !!r && !r.deleted
}

export function liveCount(h: Record<string, HistRecord>): number {
  return Object.values(h).filter((r) => !r.deleted).length
}

export const nbsp = '\u00A0'
