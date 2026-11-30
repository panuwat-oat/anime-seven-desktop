import type { Episode, HistRecord, SeriesDetail } from '../shared-types'

export interface ResumeTarget {
  ep: number
  startPos: number
  /** true when the last episode was finished and we move on to the next one. */
  next: boolean
}

/** Port of the Android resumeTarget(): finished episode with a next one -> next ep from 0. */
export function resumeTarget(r: HistRecord, detail?: SeriesDetail | null): ResumeTarget {
  const ep = Number(r.ep ?? 1)
  if (r.done) {
    const hasNext = detail ? detail.episodes.some((e) => e.ep === ep + 1) : !!r.nextUrl
    if (hasNext) return { ep: ep + 1, startPos: 0, next: true }
    return { ep, startPos: 0, next: false }
  }
  return { ep, startPos: Number(r.pos ?? 0), next: false }
}

export function epName(e: Episode | undefined, ep: number): string {
  return e && e.label ? e.label : `ตอน ${ep}`
}

export function progressOf(r: HistRecord): number {
  if (r.done) return 1
  const dur = Number(r.dur ?? 0)
  return dur > 0 ? Math.min(1, Math.max(0, Number(r.pos ?? 0) / dur)) : 0
}
