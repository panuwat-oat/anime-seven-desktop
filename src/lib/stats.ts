/**
 * "สถิติของฉัน": pure functions over the raw event log (docs/stats/SPEC.md §5, §6). The Android app implements the
 * same algorithm; fixture-events.jsonl + expected-stats.json (src/lib/fixtures) hold both sides to the same numbers.
 */

export type StatsRange = '7d' | '30d' | 'all'

/** One log line. Unknown fields / types are kept as they are. */
export interface StatEvent {
  id: string
  t: number
  dev?: string
  type: string
  [k: string]: unknown
}

export interface Bar {
  label: string
  sec: number
  /** Only present when sec > 0. */
  bySeries?: Record<string, number>
}

export interface TimeOfDay {
  morning: number
  afternoon: number
  evening: number
  night: number
}

export interface TopSeries {
  slug: string
  title: string
  sec: number
  eps: number
}

export interface Stats {
  /** Local day (YYYY-MM-DD) the range starts at. */
  rangeStartDay: string
  totalSec: number
  /** Same length period just before; null for 'all'. */
  prevTotalSec: number | null
  activeDays: number
  daysInRange: number
  avgPerDaySec: number
  episodes: number
  finishedEps: number
  series: number
  newSeries: number
  bars: Bar[]
  timeOfDay: TimeOfDay
  /** Every genre, most watched first (the screen shows the top 5, the CSV has all). */
  genres: { genre: string; sec: number }[]
  unknownGenreSeries: string[]
  topSeries: TopSeries[]
  skipOp: { skipped: number; of: number }
  speed: { rate: number; sharePct: number; otherRate: number | null } | null
  abandoned: { slug: string; title: string; sec: number }[]
  searches: { total: number; top: { q: string; count: number }[] }
  /** `t` of the first event of the whole log (null = empty). */
  firstEventT: number | null
  eventCount: number
}

export const DAY_MS = 86_400_000
const MIN_MS = 60_000

// ---------------------------------------------------------------- genres

/** The 14 labels of the manual picker, in this order. */
export const THAI_GENRES = [
  'แอ็กชัน', 'ผจญภัย', 'ตลก', 'ดราม่า', 'แฟนตาซี', 'สยองขวัญ', 'ลึกลับ',
  'โรแมนติก', 'ไซไฟ', 'ชีวิตประจำวัน', 'กีฬา', 'เหนือธรรมชาติ', 'ระทึกขวัญ', 'จิตวิทยา'
] as const

export const ANILIST_TO_THAI: Record<string, string> = {
  Action: 'แอ็กชัน',
  Adventure: 'ผจญภัย',
  Comedy: 'ตลก',
  Drama: 'ดราม่า',
  Fantasy: 'แฟนตาซี',
  Horror: 'สยองขวัญ',
  Mystery: 'ลึกลับ',
  Romance: 'โรแมนติก',
  'Sci-Fi': 'ไซไฟ',
  'Slice of Life': 'ชีวิตประจำวัน',
  Sports: 'กีฬา',
  Supernatural: 'เหนือธรรมชาติ',
  Thriller: 'ระทึกขวัญ',
  Psychological: 'จิตวิทยา'
}

/** AniList genres -> Thai labels; everything outside the 14 is dropped. */
export function mapAniGenres(list: readonly string[]): string[] {
  const out: string[] = []
  for (const g of list) {
    const th = ANILIST_TO_THAI[g]
    if (th && !out.includes(th)) out.push(th)
  }
  return out
}

/**
 * Search text for AniList: no Thai letters, no text in () or [], no "ตอนที่ …". Empty = unknown (do not call AniList).
 */
export function cleanTitleForAniList(title: string): string {
  return title
    .replace(/ตอนที่\s*[\w\-–~.]*/g, ' ')
    .replace(/\[[^\]]*\]|\([^)]*\)|（[^）]*）|【[^】]*】/g, ' ')
    .replace(/[฀-๿]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
}

// ---------------------------------------------------------------- formatting

/** Minutes first (rounded), then "N น." under an hour, else "H ชม. M น." (no " 0 น."). */
export function hm(sec: number): string {
  const m = Math.round(Math.max(0, sec) / 60)
  if (m < 60) return `${m} น.`
  const h = Math.floor(m / 60)
  const r = m % 60
  return r ? `${h} ชม. ${r} น.` : `${h} ชม.`
}

/** Bar labels: "2ช. 40น." */
export function hmCompact(sec: number): string {
  return hm(sec).replace(' ชม.', 'ช.').replace(' น.', 'น.')
}

const TH_MONTHS = ['ม.ค.', 'ก.พ.', 'มี.ค.', 'เม.ย.', 'พ.ค.', 'มิ.ย.', 'ก.ค.', 'ส.ค.', 'ก.ย.', 'ต.ค.', 'พ.ย.', 'ธ.ค.']
const TH_WEEKDAYS = ['อา', 'จ', 'อ', 'พ', 'พฤ', 'ศ', 'ส']

/** Days since 1970-01-01 -> [year, month 1-12, day]. */
export function civil(days: number): [number, number, number] {
  const z = days + 719468
  const era = Math.floor(z / 146097)
  const doe = z - era * 146097
  const yoe = Math.floor((doe - Math.floor(doe / 1460) + Math.floor(doe / 36524) - Math.floor(doe / 146096)) / 365)
  const doy = doe - (365 * yoe + Math.floor(yoe / 4) - Math.floor(yoe / 100))
  const mp = Math.floor((5 * doy + 2) / 153)
  const d = doy - Math.floor((153 * mp + 2) / 5) + 1
  const m = mp < 10 ? mp + 3 : mp - 9
  return [yoe + era * 400 + (m <= 2 ? 1 : 0), m, d]
}

const pad2 = (n: number) => String(n).padStart(2, '0')
export const dayString = (day: number): string => {
  const [y, m, d] = civil(day)
  return `${y}-${pad2(m)}-${pad2(d)}`
}
const shortDate = (day: number): string => {
  const [, m, d] = civil(day)
  return `${d} ${TH_MONTHS[m - 1]}`
}
/** Local day number of an instant. */
export const dayOf = (t: number, tzOffsetMin: number): number => Math.floor((t + tzOffsetMin * MIN_MS) / DAY_MS)
const hourOf = (t: number, tzOffsetMin: number): number => {
  const ms = (((t + tzOffsetMin * MIN_MS) % DAY_MS) + DAY_MS) % DAY_MS
  return Math.floor(ms / 3_600_000)
}
/** "29 พ.ย." style for a UI header; also used for the "since" line. */
export const thaiDate = (t: number, tzOffsetMin: number): string => shortDate(dayOf(t, tzOffsetMin))
export const thaiDateYear = (t: number, tzOffsetMin: number): string => {
  const [y, m, d] = civil(dayOf(t, tzOffsetMin))
  return `${d} ${TH_MONTHS[m - 1]} ${y + 543}`
}

// ---------------------------------------------------------------- helpers over the log

const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0)
const str = (v: unknown): string => (typeof v === 'string' ? v : '')
const cmpEv = (a: StatEvent, b: StatEvent) => a.t - b.t || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)

/** Drop everything older than the latest `clear`. */
export function afterClear(events: readonly StatEvent[]): StatEvent[] {
  let clearT = 0
  for (const e of events) if (e.type === 'clear' && e.t > clearT) clearT = e.t
  return clearT > 0 ? events.filter((e) => e.t >= clearT) : [...events]
}

/** Latest `genre_set` per slug (by t, then id). */
export function manualGenres(events: readonly StatEvent[]): Map<string, string[]> {
  const latest = new Map<string, StatEvent>()
  for (const e of events) {
    if (e.type !== 'genre_set') continue
    const slug = str(e.slug)
    if (!slug) continue
    const cur = latest.get(slug)
    if (!cur || cmpEv(cur, e) < 0) latest.set(slug, e)
  }
  const out = new Map<string, string[]>()
  for (const [slug, e] of latest) out.set(slug, Array.isArray(e.genres) ? e.genres.filter((g): g is string => typeof g === 'string') : [])
  return out
}

/** Latest title seen in the log (play / open_series) per slug. */
export function latestTitles(events: readonly StatEvent[]): Map<string, string> {
  const best = new Map<string, StatEvent>()
  for (const e of events) {
    if ((e.type !== 'play' && e.type !== 'open_series') || !str(e.slug) || !str(e.title)) continue
    const cur = best.get(str(e.slug))
    if (!cur || cmpEv(cur, e) < 0) best.set(str(e.slug), e)
  }
  const out = new Map<string, string>()
  for (const [s, e] of best) out.set(s, str(e.title))
  return out
}

export type GenresOf = (slug: string) => string[] | null
export type TitleOf = (slug: string) => string | undefined

const epKey = (slug: string, ep: number) => `${slug}#${ep}`

// ---------------------------------------------------------------- computeStats

export function computeStats(
  rawEvents: readonly StatEvent[],
  range: StatsRange,
  nowMs: number,
  tzOffsetMin: number,
  genresOf: GenresOf,
  /** History title of a slug (fallback after the titles seen in the log). */
  titleOf?: TitleOf
): Stats {
  const events = afterClear(rawEvents)
  const dayAt = (t: number) => dayOf(t, tzOffsetMin)
  const today = dayAt(nowMs)
  let firstT: number | null = null
  for (const e of events) if (firstT === null || e.t < firstT) firstT = e.t
  const firstDay = firstT === null ? today : Math.min(dayAt(firstT), today)
  const startDay = range === '7d' ? today - 6 : range === '30d' ? today - 29 : firstDay
  const daysInRange = today - startDay + 1
  const inRange = (t: number) => {
    const d = dayAt(t)
    return d >= startDay && d <= today
  }

  const titles = latestTitles(events)
  const titleFor = (slug: string) => titles.get(slug) ?? titleOf?.(slug) ?? slug
  const manual = manualGenres(events)

  const watches = events.filter((e) => e.type === 'watch' && num(e.sec) > 0)
  const rangeWatch = watches.filter((e) => inRange(e.t))

  // tiles
  let totalSec = 0
  const days = new Set<number>()
  const epsSet = new Set<string>()
  const seriesSec = new Map<string, number>()
  const seriesEps = new Map<string, Set<number>>()
  for (const e of rangeWatch) {
    const sec = num(e.sec)
    const slug = str(e.slug)
    totalSec += sec
    days.add(dayAt(e.t))
    epsSet.add(epKey(slug, num(e.ep)))
    seriesSec.set(slug, (seriesSec.get(slug) ?? 0) + sec)
    if (!seriesEps.has(slug)) seriesEps.set(slug, new Set())
    seriesEps.get(slug)!.add(num(e.ep))
  }
  let prevTotalSec: number | null = null
  if (range !== 'all') {
    const n = range === '7d' ? 7 : 30
    prevTotalSec = 0
    for (const e of watches) {
      const d = dayAt(e.t)
      if (d >= startDay - n && d < startDay) prevTotalSec += num(e.sec)
    }
  }
  const finished = new Set<string>()
  for (const e of events) if (e.type === 'ep_end' && inRange(e.t)) finished.add(epKey(str(e.slug), num(e.ep)))

  const firstSeen = new Map<string, number>()
  for (const e of events) {
    const slug = str(e.slug)
    if (!slug) continue
    const cur = firstSeen.get(slug)
    if (cur === undefined || e.t < cur) firstSeen.set(slug, e.t)
  }
  let newSeries = 0
  for (const slug of seriesSec.keys()) {
    const t = firstSeen.get(slug)
    if (t !== undefined && inRange(t)) newSeries++
  }

  // bars
  const bars = buildBars(range, rangeWatch, today, startDay, dayAt)

  // time of day
  const timeOfDay: TimeOfDay = { morning: 0, afternoon: 0, evening: 0, night: 0 }
  for (const e of rangeWatch) {
    const h = hourOf(e.t, tzOffsetMin)
    const k = h >= 6 && h < 12 ? 'morning' : h >= 12 && h < 18 ? 'afternoon' : h >= 18 && h < 22 ? 'evening' : 'night'
    timeOfDay[k] += num(e.sec)
  }

  // genres
  const genreSec = new Map<string, number>()
  const unknown: string[] = []
  for (const [slug, sec] of seriesSec) {
    const g = manual.get(slug) ?? genresOf(slug)
    if (g === null || g === undefined) {
      unknown.push(slug)
      continue
    }
    for (const x of new Set(g)) genreSec.set(x, (genreSec.get(x) ?? 0) + sec)
  }
  const genres = [...genreSec].map(([genre, sec]) => ({ genre, sec })).sort((a, b) => b.sec - a.sec || (a.genre < b.genre ? -1 : a.genre > b.genre ? 1 : 0))
  unknown.sort((a, b) => (seriesSec.get(b) ?? 0) - (seriesSec.get(a) ?? 0) || (a < b ? -1 : a > b ? 1 : 0))

  // top series
  const topSeries: TopSeries[] = [...seriesSec]
    .sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
    .slice(0, 5)
    .map(([slug, sec]) => ({ slug, title: titleFor(slug), sec, eps: seriesEps.get(slug)?.size ?? 0 }))

  // behaviour
  const skipped = new Set<string>()
  for (const e of events) if (e.type === 'skip_op') skipped.add(epKey(str(e.slug), num(e.ep)))
  let skippedEps = 0
  for (const k of epsSet) if (skipped.has(k)) skippedEps++

  const rateSec = new Map<number, number>()
  for (const e of rangeWatch) {
    const r = num(e.rate) || 1
    rateSec.set(r, (rateSec.get(r) ?? 0) + num(e.sec))
  }
  const rates = [...rateSec].sort((a, b) => b[1] - a[1] || a[0] - b[0])
  const speed = rates.length ? { rate: rates[0][0], sharePct: Math.round((rates[0][1] / totalSec) * 100), otherRate: rates[1]?.[0] ?? null } : null

  const abandoned = findAbandoned(events, watches, nowMs, startDay, today, dayAt, titleFor)

  // searches
  const qCount = new Map<string, { count: number; last: number }>()
  let searchTotal = 0
  for (const e of events) {
    if (e.type !== 'search' || !inRange(e.t)) continue
    const q = str(e.q).trim().toLowerCase()
    if (!q) continue
    searchTotal++
    const cur = qCount.get(q) ?? { count: 0, last: 0 }
    cur.count++
    cur.last = Math.max(cur.last, e.t)
    qCount.set(q, cur)
  }
  const topQ = [...qCount].sort((a, b) => b[1].count - a[1].count || b[1].last - a[1].last).slice(0, 5).map(([q, v]) => ({ q, count: v.count }))

  return {
    rangeStartDay: dayString(startDay),
    totalSec,
    prevTotalSec,
    activeDays: days.size,
    daysInRange,
    avgPerDaySec: Math.round(totalSec / daysInRange),
    episodes: epsSet.size,
    finishedEps: finished.size,
    series: seriesSec.size,
    newSeries,
    bars,
    timeOfDay,
    genres,
    unknownGenreSeries: unknown,
    topSeries,
    skipOp: { skipped: skippedEps, of: epsSet.size },
    speed,
    abandoned,
    searches: { total: searchTotal, top: topQ },
    firstEventT: firstT,
    eventCount: events.length
  }
}

function bar(label: string, sec: number, by: Map<string, number>): Bar {
  return sec > 0 ? { label, sec, bySeries: Object.fromEntries(by) } : { label, sec }
}

function buildBars(range: StatsRange, rangeWatch: StatEvent[], today: number, startDay: number, dayAt: (t: number) => number): Bar[] {
  /** Sum the watch events whose day falls in [from, to]. */
  const sumDays = (from: number, to: number) => {
    let sec = 0
    const by = new Map<string, number>()
    for (const e of rangeWatch) {
      const d = dayAt(e.t)
      if (d < from || d > to) continue
      const s = num(e.sec)
      sec += s
      by.set(str(e.slug), (by.get(str(e.slug)) ?? 0) + s)
    }
    return { sec, by }
  }
  if (range === '7d') {
    return Array.from({ length: 7 }, (_, i) => {
      const day = startDay + i
      const { sec, by } = sumDays(day, day)
      return bar(i === 6 ? 'วันนี้' : TH_WEEKDAYS[(((day + 4) % 7) + 7) % 7], sec, by)
    })
  }
  if (range === '30d') {
    // bar i (0 = newest) covers [today-7i-6, today-7i]; the oldest one is cut at the range start
    return Array.from({ length: 5 }, (_, k) => {
      const i = 4 - k
      const from = Math.max(startDay, today - 7 * i - 6)
      const { sec, by } = sumDays(from, today - 7 * i)
      return bar(shortDate(from), sec, by)
    })
  }
  const monthIndex = (day: number) => {
    const [y, m] = civil(day)
    return y * 12 + (m - 1)
  }
  const last = monthIndex(today)
  const first = Math.max(monthIndex(startDay), last - 11)
  const acc = new Map<number, { sec: number; by: Map<string, number> }>()
  for (const e of rangeWatch) {
    const mi = monthIndex(dayAt(e.t))
    if (mi < first || mi > last) continue
    const a = acc.get(mi) ?? { sec: 0, by: new Map() }
    const s = num(e.sec)
    a.sec += s
    a.by.set(str(e.slug), (a.by.get(str(e.slug)) ?? 0) + s)
    acc.set(mi, a)
  }
  const out: Bar[] = []
  for (let mi = first; mi <= last; mi++) {
    const a = acc.get(mi)
    out.push(bar(TH_MONTHS[mi % 12], a?.sec ?? 0, a?.by ?? new Map()))
  }
  return out
}

/** First `play` in range and >= 7 days old, < 5 min watched ever, never played again on a later day. */
function findAbandoned(
  events: StatEvent[], watches: StatEvent[], nowMs: number, startDay: number, today: number,
  dayAt: (t: number) => number, titleFor: (slug: string) => string
): Stats['abandoned'] {
  const firstPlay = new Map<string, number>()
  const lastPlayDay = new Map<string, number>()
  for (const e of events) {
    if (e.type !== 'play') continue
    const slug = str(e.slug)
    if (!slug) continue
    const cur = firstPlay.get(slug)
    if (cur === undefined || e.t < cur) firstPlay.set(slug, e.t)
    lastPlayDay.set(slug, Math.max(lastPlayDay.get(slug) ?? -Infinity, dayAt(e.t)))
  }
  const allSec = new Map<string, number>()
  for (const e of watches) allSec.set(str(e.slug), (allSec.get(str(e.slug)) ?? 0) + num(e.sec))
  const out: Stats['abandoned'] = []
  for (const [slug, t] of firstPlay) {
    const d = dayAt(t)
    if (d < startDay || d > today) continue
    if (nowMs - t < 7 * DAY_MS) continue
    const sec = allSec.get(slug) ?? 0
    if (sec >= 300) continue
    if ((lastPlayDay.get(slug) ?? d) > d) continue
    out.push({ slug, title: titleFor(slug), sec })
  }
  return out.sort((a, b) => b.sec - a.sec || (a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0))
}

// ---------------------------------------------------------------- export

export function csvCell(v: string): string {
  return /[",\r\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v
}

/** One row per (local date, series) with watch time in range; UTF-8 BOM so Excel shows Thai. */
export function buildCsv(
  rawEvents: readonly StatEvent[], range: StatsRange, nowMs: number, tzOffsetMin: number, genresOf: GenresOf, titleOf?: TitleOf
): string {
  const events = afterClear(rawEvents)
  const today = dayOf(nowMs, tzOffsetMin)
  let firstT: number | null = null
  for (const e of events) if (firstT === null || e.t < firstT) firstT = e.t
  const startDay = range === '7d' ? today - 6 : range === '30d' ? today - 29 : firstT === null ? today : Math.min(dayOf(firstT, tzOffsetMin), today)
  const titles = latestTitles(events)
  const manual = manualGenres(events)
  type Row = { day: number; slug: string; sec: number; eps: Set<number>; fin: Set<number> }
  const rows = new Map<string, Row>()
  const row = (day: number, slug: string): Row => {
    const k = `${day}|${slug}`
    let r = rows.get(k)
    if (!r) rows.set(k, (r = { day, slug, sec: 0, eps: new Set(), fin: new Set() }))
    return r
  }
  for (const e of events) {
    const day = dayOf(e.t, tzOffsetMin)
    if (day < startDay || day > today) continue
    if (e.type === 'watch' && num(e.sec) > 0) {
      const r = row(day, str(e.slug))
      r.sec += num(e.sec)
      r.eps.add(num(e.ep))
    }
  }
  for (const e of events) {
    if (e.type !== 'ep_end') continue
    const r = rows.get(`${dayOf(e.t, tzOffsetMin)}|${str(e.slug)}`)
    if (r) r.fin.add(num(e.ep))
  }
  const lines = ['date,slug,title,genres,watch_min,episodes,finished_eps']
  const sorted = [...rows.values()].sort((a, b) => a.day - b.day || b.sec - a.sec || (a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0))
  for (const r of sorted) {
    const g = manual.get(r.slug) ?? genresOf(r.slug) ?? []
    lines.push(
      [dayString(r.day), csvCell(r.slug), csvCell(titles.get(r.slug) ?? titleOf?.(r.slug) ?? r.slug), csvCell(g.join('|')), (r.sec / 60).toFixed(1), String(r.eps.size), String(r.fin.size)].join(',')
    )
  }
  return '﻿' + lines.join('\r\n') + '\r\n'
}

export const csvFileName = (range: StatsRange, nowMs: number, tz: number) => `anime-seven-stats-${range}-${dayString(dayOf(nowMs, tz)).replace(/-/g, '')}.csv`
export const rawFileName = (nowMs: number, tz: number) => `anime-seven-events-${dayString(dayOf(nowMs, tz)).replace(/-/g, '')}.json`

/** All events after the latest clear, sorted by t, as a JSON array. */
export function rawJson(events: readonly StatEvent[]): string {
  return JSON.stringify([...afterClear(events)].sort(cmpEv), null, 1)
}

/** Text copied for Claude. Signed in with Firebase: read the log with the firebase CLI; gist id: gh; neither: the user attaches the exported JSON. */
export function claudePrompt(info: { firebase?: boolean; uid?: string | null; gistId?: string | null } | null): string {
  const first = info?.firebase && info.uid
    ? `สรุปรสนิยมการดูอนิเมะของฉันจาก log ดิบใน Firebase (อ่านด้วย \`firebase database:get /users/${info.uid}/events --project anime-seven-sync\`; แต่ละ event มี type, t, slug, sec ฯลฯ)`
    : info?.gistId
      ? `สรุปรสนิยมการดูอนิเมะของฉันจาก log ดิบใน GitHub gist ${info.gistId} (ไฟล์ anime-seven-events-*.jsonl, อ่านด้วย \`gh api gists/${info.gistId}\`; รูปแบบอยู่ใน anime-seven-events-README.md)`
      : 'สรุปรสนิยมการดูอนิเมะของฉันจากไฟล์ JSON ที่แนบ (ส่งออก "ข้อมูลดิบทั้งหมด" จากแอป Anime Seven)'
  return `${first}\nอยากรู้: แนวที่ชอบจริง (ดูนาน/ดูจบ ไม่ใช่แค่เปิด), เรื่องที่ติดงอมแงม, ช่วงเวลาที่ดู, พฤติกรรม (ข้าม OP, ความเร็ว, ดูจบไหม, เปิดแล้วเลิก), คำที่ค้นบ่อย และแนะนำเรื่องที่น่าจะชอบต่อ`
}

/** Slugs with watch time (used to know which titles AniList must be asked about). */
export function watchedSlugs(rawEvents: readonly StatEvent[]): string[] {
  const s = new Set<string>()
  for (const e of afterClear(rawEvents)) if (e.type === 'watch' && num(e.sec) > 0 && str(e.slug)) s.add(str(e.slug))
  return [...s]
}
