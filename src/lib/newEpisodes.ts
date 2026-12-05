/**
 * New-episode badge + "ดูจบทั้งเรื่อง" ordering. Pure: no React, no window, no storage.
 * Mirrors the Android app (same rules): the check itself lives in `newEpisodeCheck.ts`.
 */
import type { HistRecord } from '../shared-types'

/** Per-device, per-slug state (never synced). */
export interface NewEpState {
  /** Latest episode the user has acknowledged (first run / opened the series page). */
  baseline?: number
  /** Latest episode seen by the last check. */
  latest?: number
  /** Latest episode already announced by a toast / notification. */
  toasted?: number
}
export type NewEpStore = Record<string, NewEpState>

/** Highest episode seen in a record: max of `watched` and `ep` (0 when nothing). */
export function maxSeen(r: HistRecord | null | undefined): number {
  if (!r) return 0
  const w = Array.isArray(r.watched) ? r.watched.filter((n) => typeof n === 'number' && Number.isFinite(n)) : []
  const ep = typeof r.ep === 'number' && Number.isFinite(r.ep) ? r.ep : 0
  return Math.max(0, ep, ...w)
}

export function isFinished(r: HistRecord | null | undefined): boolean {
  return r?.finished === true
}

/** Start-of-episode patch: starting an episode past everything seen clears "finished". */
export function clearsFinished(prev: HistRecord | null | undefined, ep: number): boolean {
  return isFinished(prev) && ep > maxSeen(prev)
}

/** Result of a successful fetch: first time = baseline is the latest (no badge on first run). */
export function applyLatest(st: NewEpState | undefined, latest: number): NewEpState {
  return { ...st, latest, baseline: st?.baseline ?? latest }
}

/** Opening the series page acknowledges everything up to `latest`. */
export function acknowledge(st: NewEpState | undefined, latest: number): NewEpState {
  return { ...st, latest, baseline: latest }
}

/** Episodes newer than both the acknowledged baseline and what the user has seen. Finished series never count. */
export function newCount(r: HistRecord | null | undefined, st: NewEpState | undefined): number {
  if (!r || isFinished(r) || !st || st.latest === undefined || st.baseline === undefined) return 0
  return Math.max(0, st.latest - Math.max(st.baseline, maxSeen(r)))
}

/** First episode that counts as new. */
export function firstNew(r: HistRecord | null | undefined, st: NewEpState): number {
  return Math.max(st.baseline ?? 0, maxSeen(r)) + 1
}

/**
 * Home order: series with new episodes first, normal ones next, finished ones last;
 * the relative order inside each group is kept.
 */
export function orderEntries<T>(items: T[], isNew: (t: T) => boolean, isDone: (t: T) => boolean): T[] {
  const fresh: T[] = []
  const rest: T[] = []
  const done: T[] = []
  for (const t of items) (isDone(t) ? done : isNew(t) ? fresh : rest).push(t)
  return [...fresh, ...rest, ...done]
}

export interface NewEpItem {
  slug: string
  /** Short series title. */
  title: string
  /** First and last new episode. */
  from: number
  to: number
  source: string
  latest: number
}

/** Items whose latest episode has not been announced yet. */
export function toastDue(items: NewEpItem[], store: NewEpStore): NewEpItem[] {
  return items.filter((i) => (store[i.slug]?.toasted ?? 0) < i.latest)
}

export interface NewEpToastText {
  title: string
  body: string
}

export function toastText(items: NewEpItem[]): NewEpToastText | null {
  if (items.length === 0) return null
  if (items.length === 1) {
    const i = items[0]
    const range = i.from >= i.to ? `ตอน ${i.to}` : `ตอน ${i.from}–${i.to}`
    return { title: `ตอนใหม่มาแล้ว: ${i.title}`, body: `${range} · ${i.source}` }
  }
  return { title: `ตอนใหม่ ${items.length} เรื่อง`, body: items.map((i) => i.title).join(', ') }
}
