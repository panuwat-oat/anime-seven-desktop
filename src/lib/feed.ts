/**
 * Home feed (YouTube-style grid of 16:9 video cards): which series each filter chip shows and how a card reads.
 * Same mapping as the phone (docs/youtube-ui/PLAN.md T1). Pure: no React, no window.
 */
import type { DlMap } from './downloads'
import { dlKey, markOf, parseDlKey } from './downloads'
import { epOf, isCatalogSlug, isFairySlug, isHdSlug, isHdrSlug, isYtSlug, posterFor, ytSlug, ytThumb, type Entry } from './entries'
import { fmtTime } from './format'
import { epName, progressOf, resumeTarget } from './resume'
import { getEpThumb } from './thumbs'
import type { SeriesCard, SeriesDetail } from '../shared-types'

export type HomeFilter = 'all' | 'continue' | 'dub' | 'series' | 'downloaded'

export const HOME_FILTERS: { id: HomeFilter; label: string }[] = [
  { id: 'continue', label: 'ดูต่อ' },
  { id: 'all', label: 'ทั้งหมด' },
  { id: 'dub', label: 'พากย์ไทย' },
  { id: 'series', label: 'ซีรีส์ฝรั่ง' },
  { id: 'downloaded', label: 'โหลดไว้' }
]

export interface FeedItem {
  key: string
  /** History slug ('' for a web card that has no history). */
  slug: string
  seriesId: number | null
  /** Series title as far as known without the series detail. */
  title: string
  poster?: string
  /** Set when the series has history: the card resumes playback. */
  entry?: Entry
  card?: SeriesCard
  /** Card from "อัปเดตล่าสุดในเว็บ". */
  web?: boolean
  /** Episodes of this series on disk (only filled for the "โหลดไว้" filter). */
  held?: number
}

export interface FeedInput {
  /** History, newest first (`buildEntries`). */
  entries: Entry[]
  yt: SeriesCard[]
  fa: SeriesCard[]
  hd: SeriesCard[]
  web: SeriesCard[]
  dl: DlMap
  /** Download keys waiting out their undo window: count as already gone. */
  hidden?: ReadonlySet<string>
}

/** Slug -> number of finished downloads (episodes whose delete is pending do not count). */
export function downloadedCounts(dl: DlMap, hidden?: ReadonlySet<string>): Map<string, number> {
  const out = new Map<string, number>()
  for (const [key, st] of Object.entries(dl)) {
    if (st.state !== 'done' || hidden?.has(key)) continue
    const p = parseDlKey(key)
    if (p) out.set(p.slug, (out.get(p.slug) ?? 0) + 1)
  }
  return out
}

function entryItem(e: Entry, catalog: SeriesCard[]): FeedItem {
  const card = isCatalogSlug(e.slug) ? catalog.find((c) => ytSlug(c) === e.slug) : undefined
  return {
    key: e.slug,
    slug: e.slug,
    seriesId: e.seriesId,
    title: card?.title ?? String(e.record.title ?? ''),
    poster: card?.posterUrl || undefined,
    entry: e,
    card
  }
}

function cardItem(c: SeriesCard, byEntry: Map<string, Entry>): FeedItem {
  const slug = ytSlug(c)
  return { key: slug, slug, seriesId: c.id, title: c.title, poster: c.posterUrl || undefined, entry: byEntry.get(slug), card: c }
}

export function buildFeed(filter: HomeFilter, inp: FeedInput): FeedItem[] {
  const byEntry = new Map(inp.entries.map((e) => [e.slug, e]))
  const catalog = [...inp.yt, ...inp.fa, ...inp.hd]
  switch (filter) {
    case 'continue':
      return inp.entries.map((e) => entryItem(e, catalog))
    case 'dub':
      return [...inp.yt, ...inp.fa].map((c) => cardItem(c, byEntry))
    case 'series':
      return inp.hd.map((c) => cardItem(c, byEntry))
    case 'downloaded': {
      const held = downloadedCounts(inp.dl, inp.hidden)
      const out: FeedItem[] = []
      const seen = new Set<string>()
      const push = (it: FeedItem) => {
        if (seen.has(it.slug) || !held.has(it.slug)) return
        seen.add(it.slug)
        out.push({ ...it, held: held.get(it.slug) })
      }
      inp.entries.forEach((e) => push(entryItem(e, catalog)))
      catalog.forEach((c) => push(cardItem(c, byEntry)))
      // downloaded series that are neither in the history nor in a catalog (anime-seven series opened from search)
      for (const slug of held.keys()) {
        if (seen.has(slug)) continue
        const st = Object.entries(inp.dl).find(([k, s]) => s.state === 'done' && parseDlKey(k)?.slug === slug)?.[1]
        if (!st) continue
        seen.add(slug)
        out.push({ key: slug, slug, seriesId: st.seriesId || null, title: st.seriesTitle || slug, poster: st.poster || undefined, held: held.get(slug) })
      }
      return out
    }
    default: {
      const watching = inp.entries.map((e) => entryItem(e, catalog))
      const known = new Set(inp.entries.map((e) => e.seriesId).filter((n): n is number => n !== null))
      const fresh: FeedItem[] = inp.web
        .filter((c) => !known.has(c.id))
        .map((c) => ({ key: `web-${c.id}`, slug: '', seriesId: c.id, title: c.title, poster: c.posterUrl || undefined, card: c, web: true }))
      return [...watching, ...fresh]
    }
  }
}

// ------------------------------------------------------------------ one card

export interface CardView {
  /** `<เรื่อง> <ชื่อตอน>` for history items, the series title otherwise. */
  title: string
  /** 16:9 picture of the episode when known (YouTube thumbnail or the saved poster). */
  thumb?: string
  /** Series poster: round avatar + fallback of the 16:9 picture. */
  poster?: string
  /** `12:05 / 20:45` badge on the picture. */
  durText?: string
  /** 0..1 red progress line. */
  progress: number
  /** `<แหล่ง> · <สถานะ>`. */
  sub: string
  /** Episode that the picture resumes; null = the card just opens the series. */
  ep: number | null
  /** That episode is on disk. */
  downloaded: boolean
}

export function sourceLabel(slug: string, d?: SeriesDetail | null): string {
  if (isYtSlug(slug)) return d?.channel ? `YouTube · ${d.channel}` : 'YouTube'
  if (isFairySlug(slug)) return 'FairyAnime'
  if (isHdSlug(slug)) return '4hd.me'
  if (isHdrSlug(slug)) return '123-HD'
  return 'anime-seven'
}

/** วันนี้ / เมื่อวาน / N วันก่อน by calendar day (empty when the time is unknown). */
export function dayText(ms: number | undefined, now: number): string {
  if (!(typeof ms === 'number' && ms > 0)) return ''
  const day = (t: number) => {
    const d = new Date(t)
    d.setHours(0, 0, 0, 0)
    return d.getTime()
  }
  const n = Math.round((day(now) - day(ms)) / 86400000)
  if (n <= 0) return 'วันนี้'
  if (n === 1) return 'เมื่อวาน'
  return `${n} วันก่อน`
}

/** `finished` = the whole series is marked as watched (status word replaces the episode status). */
export function cardView(item: FeedItem, d: SeriesDetail | null | undefined, dl: DlMap, catalog: SeriesCard[], now: number, opts: { finished?: boolean } = {}): CardView {
  const seriesTitle = item.title || d?.title || item.slug
  const e = item.entry
  if (!e) {
    const head = item.web ? 'anime-seven' : sourceLabel(item.slug, d)
    let tail: string
    if (item.held !== undefined) tail = `โหลดไว้ ${item.held} ตอน`
    else if (item.web) tail = item.card?.episodeRangeText || 'ใหม่ในเว็บ'
    else if (isHdSlug(item.slug)) tail = d ? `${d.seasons.length} ซีซั่น · พากย์ไทย` : 'พากย์ไทย'
    else if (isHdrSlug(item.slug)) tail = d ? `${d.episodes.length} ตอน · พากย์ไทย` : 'พากย์ไทย'
    else tail = item.card?.episodeRangeText || 'พากย์ไทย'
    return { title: seriesTitle, poster: item.poster ?? d?.posterUrl ?? undefined, progress: 0, sub: `${head} · ${tail}`, ep: null, downloaded: false }
  }

  const r = e.record
  const t = resumeTarget(r, d)
  const ep = t.ep
  const episode = epOf(d, ep)
  const label = epName(episode, ep)
  const dur = Number(r.dur ?? 0)
  const pos = Number(r.pos ?? 0)
  const mark = markOf(dl[dlKey(item.slug, ep)])

  let thumb: string | undefined
  if (isYtSlug(item.slug)) thumb = ytThumb(episode?.url ?? (t.next ? r.nextUrl : r.url) ?? undefined, 'mqdefault')
  else thumb = getEpThumb(item.slug, ep)

  let status: string
  let durText: string | undefined
  let progress = 0
  if (opts.finished) {
    status = 'ดูจบทั้งเรื่อง'
    progress = 1
  } else if (t.next) {
    status = 'ตอนถัดไปของคุณ'
  } else if (r.done) {
    status = 'ดูจบแล้ว'
    progress = 1
    if (dur > 0) durText = fmtTime(dur)
  } else if (dur > 0) {
    status = `เหลือ ${Math.ceil(Math.max(0, dur - pos) / 60)} นาที`
    durText = `${fmtTime(pos)} / ${fmtTime(dur)}`
    progress = progressOf(r)
  } else {
    status = pos > 0 ? 'ดูค้างไว้' : 'ยังไม่ดู'
  }

  return {
    title: `${seriesTitle} ${label}`,
    thumb,
    poster: posterFor(e, d, catalog) ?? item.poster,
    durText,
    progress,
    sub: [sourceLabel(item.slug, d), status, dayText(r.updated, now)].filter(Boolean).join(' · '),
    ep,
    downloaded: mark === 'autoDone' || mark === 'manualDone'
  }
}
