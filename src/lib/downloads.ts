/**
 * Pure helpers of the offline-download UI (docs/offline-download.md): badge mapping, episode selection,
 * size budget and formatting. Port of DownloadSelection.kt / DownloadBudget.kt of the Android app; no React here.
 */
import type { DlStatus } from '../shared-types'

export const MB = 1024 * 1024
export const GB = 1024 * MB
/** ~1080p, 20 min. */
export const EST_BYTES_PER_EP = 350 * MB
/** 4hd / 123-HD episodes are ~45 min series episodes. */
export const EST_BYTES_PER_EP_4HD = 800 * MB

export const UNDO_MS = 5000

export type DlMap = Record<string, DlStatus>

export function dlKey(slug: string, ep: number): string {
  return `${slug}#${ep}`
}

export function parseDlKey(key: string): { slug: string; ep: number } | null {
  const i = key.lastIndexOf('#')
  if (i <= 0) return null
  const ep = Number(key.slice(i + 1))
  return Number.isInteger(ep) ? { slug: key.slice(0, i), ep } : null
}

/** YouTube series cannot be downloaded: no chip, no download items in the context menu. */
export function canDownload(slug: string): boolean {
  return !slug.startsWith('yt-')
}

// ------------------------------------------------------------------ badges

/** Badge shown in the top-left corner of an episode cell. */
export type CellMark = 'none' | 'autoDone' | 'manualDone' | 'downloading' | 'queued' | 'paused' | 'failed'

export function markOf(st: DlStatus | undefined): CellMark {
  if (!st) return 'none'
  switch (st.state) {
    case 'done': return st.manual ? 'manualDone' : 'autoDone'
    case 'downloading': return 'downloading'
    case 'queued': return 'queued'
    case 'paused': return 'paused'
    default: return 'failed'
  }
}

/** Spoken suffix for the cell's aria-label. */
export function markLabel(m: CellMark): string {
  switch (m) {
    case 'autoDone': return ' · โหลดอัตโนมัติแล้ว'
    case 'manualDone': return ' · เก็บไว้แล้ว'
    case 'downloading': return ' · กำลังโหลด'
    case 'queued': return ' · รอคิวโหลด'
    case 'paused': return ' · หยุดโหลดชั่วคราว'
    case 'failed': return ' · โหลดไม่สำเร็จ'
    default: return ''
  }
}

export function isDone(st: DlStatus | undefined): boolean {
  return st?.state === 'done'
}

// ------------------------------------------------------------------ selection

export type StatusOf = (ep: number) => DlStatus | undefined

/** Only episodes with no status, or a failed one (= retry), can be ticked. */
export function selectable(st: DlStatus | undefined): boolean {
  return !st || st.state === 'failed'
}

/** Done / queued / downloading / paused cells are greyed out and ignore clicks in select mode. */
export function disabled(st: DlStatus | undefined): boolean {
  return !selectable(st)
}

const asc = (a: number[]) => [...a].sort((x, y) => x - y)

/** "5 ตอนถัดไป": the first `n` selectable episodes after `current`. */
export function nextEpisodes(all: number[], current: number, n: number, status: StatusOf): number[] {
  return asc(all).filter((e) => e > current && selectable(status(e))).slice(0, n)
}

/** "ที่ยังไม่ดูทั้งหมด": every selectable episode that is not in `watched`. */
export function unwatched(all: number[], watched: ReadonlySet<number>, status: StatusOf): number[] {
  return asc(all).filter((e) => !watched.has(e) && selectable(status(e)))
}

/** "ทั้งหน้า" / Ctrl+A: every selectable episode of the current tab. */
export function page(tab: number[], status: StatusOf): number[] {
  return tab.filter((e) => selectable(status(e)))
}

/** Tick all of `candidates`, or untick them when they are all ticked already. */
export function toggleAll(selected: ReadonlySet<number>, candidates: number[]): Set<number> {
  const out = new Set(selected)
  if (candidates.length > 0 && candidates.every((c) => selected.has(c))) candidates.forEach((c) => out.delete(c))
  else candidates.forEach((c) => out.add(c))
  return out
}

export function toggle(selected: ReadonlySet<number>, ep: number): Set<number> {
  const out = new Set(selected)
  if (out.has(ep)) out.delete(ep)
  else out.add(ep)
  return out
}

/** Ticks that are still valid after statuses changed (an episode that started downloading drops out). */
export function prune(selected: ReadonlySet<number>, status: StatusOf): Set<number> {
  return new Set([...selected].filter((e) => selectable(status(e))))
}

/**
 * Shift+click: every selectable episode between `anchor` and `target` (both included) in the order shown on
 * screen. Without an anchor it is just the target (when selectable).
 */
export function rangeBetween(order: number[], anchor: number | null, target: number, status: StatusOf): number[] {
  const t = order.indexOf(target)
  if (t < 0) return []
  const a = anchor === null ? -1 : order.indexOf(anchor)
  const [lo, hi] = a < 0 ? [t, t] : [Math.min(a, t), Math.max(a, t)]
  return order.slice(lo, hi + 1).filter((e) => selectable(status(e)))
}

/** Shift+click result: the range is ticked on top of what is ticked already. */
export function addRange(selected: ReadonlySet<number>, range: number[]): Set<number> {
  const out = new Set(selected)
  range.forEach((e) => out.add(e))
  return out
}

// ------------------------------------------------------------------ context menu

export type CtxAction =
  | 'play' | 'now' | 'select' | 'keep' | 'makeAuto' | 'openDownloads'
  | 'pause' | 'resume' | 'cancel' | 'retry' | 'delete'

/** Rows of the right-click menu of an episode, by its download state. */
export function ctxActions(st: DlStatus | undefined, downloadable: boolean): CtxAction[] {
  if (!downloadable) return ['play']
  if (!st) return ['play', 'now', 'select']
  switch (st.state) {
    case 'done':
      return st.manual
        ? ['play', 'makeAuto', 'openDownloads', 'delete']
        : ['play', 'keep', 'openDownloads', 'delete']
    case 'queued':
    case 'downloading':
      return ['play', 'pause', 'cancel', 'openDownloads']
    case 'paused':
      return ['play', 'resume', 'cancel', 'openDownloads']
    default:
      return ['play', 'retry', 'cancel']
  }
}

// ------------------------------------------------------------------ budget

/** Average real size of the finished downloads of `slug`, else 800 MB for 4hd / 123-HD, else 350 MB. */
export function perEpEstimate(slug: string, all: DlMap): number {
  const done = Object.entries(all).filter(([k, v]) => v.state === 'done' && v.bytes > 0 && parseDlKey(k)?.slug === slug)
  if (done.length > 0) return Math.floor(done.reduce((s, [, v]) => s + v.bytes, 0) / done.length)
  return slug.startsWith('4hd-') || slug.startsWith('hdr-') ? EST_BYTES_PER_EP_4HD : EST_BYTES_PER_EP
}

/** Bytes manual downloads hold: finished by real size, unfinished at the estimate (or what is written), failed = 0. */
export function manualBytes(all: DlMap): number {
  let sum = 0
  for (const [k, v] of Object.entries(all)) {
    if (!v.manual) continue
    if (v.state === 'done') sum += v.bytes
    else if (v.state !== 'failed') sum += Math.max(perEpEstimate(parseDlKey(k)?.slug ?? '', all), v.bytes)
  }
  return sum
}

/** May `addBytes` more be queued: manual + new must stay within the cap and the new part must fit the free disk. */
export function fits(manual: number, addBytes: number, cap: number, freeDisk: number): boolean {
  return manual + addBytes <= cap && addBytes <= freeDisk
}

export function formatBytes(bytes: number): string {
  const gb = bytes / GB
  if (gb >= 1) return `${gb.toFixed(1)} GB`
  return `${Math.round(bytes / MB)} MB`
}

/** Always GB with one decimal ("5.5 GB"), for storage totals. */
export function formatGb(bytes: number): string {
  return `${(bytes / GB).toFixed(1)} GB`
}

export function formatSpeed(bps: number): string {
  return `${(bps / MB).toFixed(1)} MB/s`
}

/** Expected total size of a running download: from the progress so far, else the estimate. */
export function totalOf(st: DlStatus, est: number): number {
  return st.percent > 0 && st.bytes > 0 ? Math.max(st.bytes, Math.round((st.bytes * 100) / st.percent)) : est
}

// ------------------------------------------------------------------ summaries

export interface SeriesHeld {
  slug: string
  seriesId: number
  title: string
  poster: string
  count: number
  bytes: number
  manualCount: number
}

/** Finished downloads grouped by series, biggest first. */
export function heldBySeries(all: DlMap): SeriesHeld[] {
  const m = new Map<string, SeriesHeld>()
  for (const [k, v] of Object.entries(all)) {
    if (v.state !== 'done') continue
    const p = parseDlKey(k)
    if (!p) continue
    const cur = m.get(p.slug) ?? { slug: p.slug, seriesId: v.seriesId, title: v.seriesTitle, poster: v.poster, count: 0, bytes: 0, manualCount: 0 }
    cur.count += 1
    cur.bytes += v.bytes
    if (v.manual) cur.manualCount += 1
    if (!cur.title && v.seriesTitle) cur.title = v.seriesTitle
    if (!cur.poster && v.poster) cur.poster = v.poster
    if (!cur.seriesId && v.seriesId) cur.seriesId = v.seriesId
    m.set(p.slug, cur)
  }
  return [...m.values()].sort((a, b) => b.bytes - a.bytes)
}

/** "5 ตอน · 1.8 GB · เลือกเอง 1" / "… · เลือกเองทั้งหมด". */
export function heldLine(s: SeriesHeld): string {
  const base = `${s.count} ตอน · ${formatBytes(s.bytes)}`
  if (s.manualCount === 0) return base
  return s.manualCount === s.count ? `${base} · เลือกเองทั้งหมด` : `${base} · เลือกเอง ${s.manualCount}`
}

/** Unfinished downloads (downloading first, then queued / paused / failed oldest first). */
export function activeList(all: DlMap): { key: string; st: DlStatus }[] {
  const rank = (s: DlStatus) => (s.state === 'downloading' ? 0 : s.state === 'queued' ? 1 : s.state === 'paused' ? 2 : 3)
  return Object.entries(all)
    .filter(([, v]) => v.state !== 'done')
    .map(([key, st]) => ({ key, st }))
    .sort((a, b) => rank(a.st) - rank(b.st) || a.st.updatedMs - b.st.updatedMs)
}

/** Percent of the running download (for the sidebar), null when nothing is running. */
export function runningPercent(all: DlMap): number | null {
  const r = Object.values(all).find((v) => v.state === 'downloading')
  return r ? Math.max(0, Math.min(100, Math.round(r.percent))) : null
}

export function seriesDoneCount(all: DlMap, slug: string): { count: number; bytes: number } {
  let count = 0
  let bytes = 0
  for (const [k, v] of Object.entries(all)) {
    if (v.state === 'done' && parseDlKey(k)?.slug === slug) {
      count += 1
      bytes += v.bytes
    }
  }
  return { count, bytes }
}

/** "C:" of `C:\Users\…\downloads`, else the whole path's first segment. */
export function driveOf(dir: string): string {
  const m = /^([A-Za-z]:)/.exec(dir)
  return m ? m[1].toUpperCase() : ''
}
