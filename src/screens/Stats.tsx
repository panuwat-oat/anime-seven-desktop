import { useMemo, useState } from 'react'
import { ChartColumn, CheckCheck, Clock, FileDown, Gauge, Info, List, RotateCcw, Scissors, Search, Sparkles, Tags, TrendingDown, TrendingUp, Tv, ChevronDown, SlidersHorizontal } from 'lucide-react'
import { useAppData } from '../hooks/appData'
import { useNav, type FlashFn } from '../hooks/nav'
import { useStatsData } from '../hooks/stats'
import { buildEntries, posterFor } from '../lib/entries'
import { errorText } from '../lib/format'
import { peekSeries } from '../lib/seriesCache'
import { getEpThumb } from '../lib/thumbs'
import {
  claudePrompt, computeStats, csvFileName, buildCsv, hm, hmCompact, latestTitles, manualGenres, rawFileName, rawJson, thaiDateYear,
  type Stats, type StatsRange
} from '../lib/stats'
import { Menu } from '../components/Menu'
import { Pic } from '../components/Common'
import { GenreDialog } from '../components/GenreDialog'

const RANGES: { id: StatsRange; label: string }[] = [
  { id: '7d', label: '7 วัน' },
  { id: '30d', label: '30 วัน' },
  { id: 'all', label: 'ทั้งหมด' }
]
const TOD = [
  { k: 'morning', n: 'เช้า', r: '6–12', c: '#3A3A42' },
  { k: 'afternoon', n: 'บ่าย', r: '12–18', c: '#5B6170' },
  { k: 'evening', n: 'เย็น', r: '18–22', c: '#9F1239' },
  { k: 'night', n: 'ดึก', r: '22–6', c: '#E11D48' }
] as const
const GRAIN: Record<StatsRange, { title: string; prev: string }> = {
  '7d': { title: 'เวลาดูรายวัน', prev: 'สัปดาห์ก่อน' },
  '30d': { title: 'เวลาดูรายสัปดาห์', prev: 'ช่วง 30 วันก่อน' },
  all: { title: 'เวลาดูรายเดือน', prev: '' }
}
const tz = () => -new Date().getTimezoneOffset()

/** "สถิติของฉัน": everything computed from the raw event log (lib/stats.ts), merged from phone and PC through the events gist. */
export function StatsScreen({ flash }: { flash: FlashFn }) {
  const nav = useNav()
  const { history } = useAppData()
  const { events, info, fetching, genresOf, reload } = useStatsData(history)
  const [range, setRange] = useState<StatsRange>('7d')
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null)
  const [genreFor, setGenreFor] = useState<string | null>(null)
  const histTitle = (slug: string) => history[slug]?.title

  const now = useMemo(() => Date.now(), [events, range])
  const stats = useMemo(
    () => (events ? computeStats(events, range, now, tz(), genresOf, histTitle) : null),
    [events, range, now, genresOf, history]
  )
  const titles = useMemo(() => (events ? latestTitles(events) : new Map<string, string>()), [events])
  const titleOf = (slug: string) => titles.get(slug) ?? histTitle(slug) ?? slug
  const entries = useMemo(() => new Map(buildEntries(history, []).map((e) => [e.slug, e])), [history])

  if (!events || !stats) return <div className="stt-page" aria-busy="true"><div className="stt-head"><h1>สถิติของฉัน</h1></div></div>

  const hasWatch = events.some((e) => e.type === 'watch')
  const collectOff = info ? !info.collect : false
  const setCollect = async (on: boolean) => {
    await window.a7.events?.append({ type: 'config', collect: on }).catch(() => undefined)
    await reload()
  }

  const chips = (
    <div className="filters" role="group" aria-label="ช่วงเวลา">
      {RANGES.map((r) => (
        <button key={r.id} className={`chip btn-chip${range === r.id ? ' acc' : ''}`} aria-pressed={range === r.id} onClick={() => setRange(r.id)}>
          {r.label}
        </button>
      ))}
    </div>
  )

  if (!hasWatch) {
    return (
      <div className="stt-page">
        <div className="stt-head"><h1>สถิติของฉัน</h1>{chips}</div>
        <div className="stt-empty">
          <span className="ring"><ChartColumn size={40} aria-hidden="true" /></span>
          {collectOff ? (
            <>
              <b>ปิดการเก็บสถิติอยู่</b>
              <p>เปิดแล้วดูไปสักตอน กลับมาดูสถิติได้เลย</p>
              <button className="btn sm" onClick={() => void setCollect(true)}>เปิดการเก็บ</button>
            </>
          ) : (
            <>
              <b>ยังไม่มีสถิติ</b>
              <p>เริ่มเก็บตั้งแต่เวอร์ชันนี้ ดูไปสักตอนแล้วกลับมาดูได้เลย</p>
            </>
          )}
        </div>
      </div>
    )
  }

  const exportMenuItems = () => [
    { label: 'สรุปเป็น CSV', icon: <FileDown size={16} />, hint: 'Sheets / Excel', onSelect: () => void save(csvFileName(range, now, tz()), buildCsv(events, range, now, tz(), genresOf, histTitle)) },
    { label: 'ข้อมูลดิบทั้งหมด (JSON)', icon: <List size={16} />, hint: 'ทุก event', onSelect: () => void save(rawFileName(now, tz()), rawJson(events)) },
    { label: 'คัดลอกคำสั่งให้ Claude สรุป', icon: <Sparkles size={16} />, sep: true, onSelect: () => void copyPrompt() }
  ]
  const save = async (name: string, content: string) => {
    try {
      const path = await window.a7.exportSave?.(name, content)
      if (path) flash(path, { title: 'บันทึกไฟล์แล้ว', tone: 'ok' })
    } catch (e) {
      flash(errorText(e), { title: 'บันทึกไฟล์ไม่ได้' })
    }
  }
  const copyPrompt = async () => {
    try {
      await navigator.clipboard.writeText(claudePrompt(info))
      flash('วางใน Claude ได้เลย', { title: 'คัดลอกแล้ว', tone: 'ok', ms: 4000 })
    } catch (e) {
      flash(errorText(e), { title: 'คัดลอกไม่ได้' })
    }
  }

  const since = info?.since != null ? thaiDateYear(info.since, tz()) : null
  const unknownFirst = stats.unknownGenreSeries[0]
  const maxSeries = stats.topSeries[0]?.sec ?? 1
  const genreTop = stats.genres.slice(0, 5)
  const maxGenre = genreTop[0]?.sec ?? 1
  const eps = stats.episodes
  const behOpPct = stats.skipOp.of > 0 ? Math.round((stats.skipOp.skipped / stats.skipOp.of) * 100) : null

  return (
    <div className="stt-page">
      <div className="stt-head">
        <h1>สถิติของฉัน</h1>
        {chips}
        <button className="btn sm sec" aria-haspopup="menu" onClick={(e) => { const r = e.currentTarget.getBoundingClientRect(); setMenu({ x: r.right, y: r.bottom + 6 }) }}>
          <FileDown size={16} />ส่งออก<ChevronDown size={14} />
        </button>
      </div>

      {collectOff && (
        <div className="stt-warn" role="status">
          <Info size={16} />
          <span className="grow">ปิดการเก็บสถิติอยู่ · ตอนที่ดูตอนนี้จะไม่ถูกนับ</span>
          <button onClick={() => void setCollect(true)}>เปิดการเก็บ</button>
        </div>
      )}

      <Tiles s={stats} range={range} />

      <div className="stt-grid">
        <section className="stt-card" aria-label={GRAIN[range].title}>
          <h4><ChartColumn size={16} />{GRAIN[range].title}<small>{rangeLabel(stats, range, now)}</small></h4>
          <Bars s={stats} grain={GRAIN[range].title} titleOf={titleOf} />
          <TimeOfDay s={stats} />
        </section>

        <section className="stt-card" aria-label="แนวที่ดูเยอะ">
          <h4><Tags size={16} />แนวที่ดูเยอะ<small>{fetching ? 'กำลังหาแนวจาก AniList…' : 'นับเวลาดู · แนวจาก AniList'}</small></h4>
          {genreTop.length === 0 ? (
            <div className="stt-note">{fetching ? 'รอสักครู่' : 'ยังรู้แนวของเรื่องที่ดูไม่ได้'}</div>
          ) : (
            <div className="stt-hb" role="list" aria-label="เวลาดูแต่ละแนว">
              {genreTop.map((g, i) => (
                <div key={g.genre} role="listitem" style={{ display: 'contents' }}>
                  <span className="n">{g.genre}</span>
                  <span className="tr"><i className={i === 0 ? 'top' : ''} style={{ width: `${Math.max(2, (g.sec / maxGenre) * 100)}%` }} /></span>
                  <span className="val">{hm(g.sec)}</span>
                </div>
              ))}
            </div>
          )}
          {genreTop.length > 0 && <div className="stt-note" style={{ marginTop: 8 }}>เรื่องเดียวมีหลายแนว เวลาเลยนับซ้ำได้</div>}
          {stats.unknownGenreSeries.length > 0 && !fetching && (
            <div className="stt-warn">
              <Info size={16} />
              <span className="grow">ไม่รู้แนว {stats.unknownGenreSeries.length} เรื่อง ({unknownTitles(stats.unknownGenreSeries, titleOf)})</span>
              <button onClick={() => setGenreFor(unknownFirst)}>เลือกแนวเอง</button>
            </div>
          )}
        </section>

        <section className="stt-card" aria-label="เรื่องที่ดูเยอะ">
          <h4><Tv size={16} />เรื่องที่ดูเยอะ</h4>
          {stats.topSeries.map((t) => {
            const entry = entries.get(t.slug)
            const d = entry?.seriesId != null ? peekSeries(entry.seriesId) : undefined
            const pic = (entry && posterFor(entry, d, [])) || getEpThumb(t.slug, Number(entry?.record.ep ?? 0))
            const id = entry?.seriesId ?? null
            const inner = (
              <>
                <span className="thm">{pic && <Pic src={pic} />}</span>
                <span className="tx">
                  <b>{t.title}</b>
                  <small>{t.eps} ตอน{srcLabel(t.slug)}</small>
                  <span className="tr" aria-hidden="true"><i style={{ width: `${Math.max(2, (t.sec / maxSeries) * 100)}%` }} /></span>
                </span>
                <span className="val">{hm(t.sec)}</span>
              </>
            )
            return id !== null ? (
              <button key={t.slug} className="stt-ser" aria-label={`เปิดหน้าเรื่อง ${t.title} · ดู ${hm(t.sec)}`} onClick={() => nav.push({ kind: 'series', id })}>{inner}</button>
            ) : (
              <div key={t.slug} className="stt-ser">{inner}</div>
            )
          })}
        </section>

        <section className="stt-card" aria-label="พฤติกรรม">
          <h4><SlidersHorizontal size={16} />พฤติกรรม</h4>
          <div className="stt-beh">
            <Scissors size={20} />
            <div className="tx"><b>ข้าม OP</b><small>{stats.skipOp.skipped} จาก {stats.skipOp.of} ตอน</small></div>
            <span className="val">{behOpPct === null ? '–' : `${behOpPct}%`}</span>
          </div>
          <div className="stt-beh">
            <Gauge size={20} />
            <div className="tx">
              <b>ความเร็วที่ใช้บ่อย</b>
              <small>{stats.speed ? `${stats.speed.sharePct}% ของเวลาดู${stats.speed.otherRate !== null ? ` · ที่เหลือ ${stats.speed.otherRate}×` : ''}` : 'ยังไม่มีข้อมูล'}</small>
            </div>
            <span className="val">{stats.speed ? `${stats.speed.rate}×` : '–'}</span>
          </div>
          <div className="stt-beh">
            <CheckCheck size={20} />
            <div className="tx"><b>ดูจบตอน (เกิน 90%)</b><small>อีก {Math.max(0, eps - stats.finishedEps)} ตอนดูค้างไว้</small></div>
            <span className="val">{stats.finishedEps} / {eps}</span>
          </div>
          <div className="stt-beh">
            <RotateCcw size={20} />
            <div className="tx">
              <b>เปิดแล้วเลิกดู</b>
              <small>
                ดูไม่ถึง 5 นาทีแล้วไม่กลับมา
                {stats.abandoned.length > 0 && ` · ${stats.abandoned.slice(0, 3).map((a) => `${a.title} (${Math.max(1, Math.round(a.sec / 60))} นาที)`).join(', ')}`}
              </small>
            </div>
            <span className="val">{stats.abandoned.length} เรื่อง</span>
          </div>
        </section>

        <section className="stt-card wide" aria-label="คำที่ค้นหา">
          <h4><Search size={16} />คำที่ค้นหา<small>{stats.searches.total} ครั้ง</small></h4>
          {stats.searches.top.length === 0 ? (
            <div className="stt-note">ยังไม่ได้ค้นหาอะไรในช่วงนี้</div>
          ) : (
            <div className="stt-q" role="list">
              {stats.searches.top.map((q) => (
                <span key={q.q} role="listitem">{q.q}{q.count > 1 && <em>×{q.count}</em>}</span>
              ))}
            </div>
          )}
        </section>
      </div>

      <div className="stt-note" style={{ marginTop: 14 }}>
        ข้อมูลจากมือถือและคอม{since ? ` · เก็บตั้งแต่ ${since}` : ''} · {info?.count ?? events.length} รายการ · {info?.firebase ? 'ซิงก์ผ่านบัญชี Google' : 'ซิงก์ผ่าน gist แยกจากประวัติ'} · ปิดการเก็บ / ลบสถิติ ได้ที่ตั้งค่า
      </div>

      {menu && (
        <Menu
          x={menu.x}
          y={menu.y}
          align="right"
          header={{ title: 'ส่งออกสถิติ', sub: `มือถือ + คอม · ${(info?.count ?? events.length).toLocaleString('en-US')} รายการ` }}
          items={exportMenuItems()}
          onClose={() => setMenu(null)}
        />
      )}
      {genreFor && (
        <GenreDialog
          title={titleOf(genreFor)}
          initial={manualGenres(events).get(genreFor) ?? []}
          onCancel={() => setGenreFor(null)}
          onSave={(genres) => {
            const slug = genreFor
            setGenreFor(null)
            void window.a7.events?.append({ type: 'genre_set', slug, genres }).catch(() => undefined).then(() => reload())
          }}
        />
      )}
    </div>
  )
}

/** "29 พ.ย. – 5 ธ.ค." style range under the chart title. */
const TH_MONTHS = ['ม.ค.', 'ก.พ.', 'มี.ค.', 'เม.ย.', 'พ.ค.', 'มิ.ย.', 'ก.ค.', 'ส.ค.', 'ก.ย.', 'ต.ค.', 'พ.ย.', 'ธ.ค.']
/** "2026-12-05" -> "5 ธ.ค." (+ " 2569" with `year`). */
function dayLabel(iso: string, year = false): string {
  const [y, m, d] = iso.split('-').map(Number)
  return `${d} ${TH_MONTHS[m - 1]}${year ? ` ${y + 543}` : ''}`
}

function rangeLabel(s: Stats, range: StatsRange, now: number): string {
  const to = new Date(now)
  const today = `${to.getFullYear()}-${String(to.getMonth() + 1).padStart(2, '0')}-${String(to.getDate()).padStart(2, '0')}`
  return range === 'all' ? `ตั้งแต่ ${dayLabel(s.rangeStartDay, true)}` : `${dayLabel(s.rangeStartDay)} – ${dayLabel(today)}`
}

function srcLabel(slug: string): string {
  if (slug.startsWith('4hd-')) return ' · 4hd.me'
  if (slug.startsWith('hdr-')) return ' · 123-HD'
  if (slug.startsWith('fa-')) return ' · FairyAnime'
  if (slug.startsWith('yt-')) return ' · YouTube'
  return ''
}

function unknownTitles(slugs: string[], titleOf: (s: string) => string): string {
  const names = slugs.slice(0, 3).map(titleOf)
  return names.join(', ') + (slugs.length > 3 ? '…' : '')
}

function Tiles({ s, range }: { s: Stats; range: StatsRange }) {
  const delta = s.prevTotalSec === null ? null : s.totalSec - s.prevTotalSec
  const prev = GRAIN[range].prev
  return (
    <div className="stt-tiles">
      <div className="stt-tile">
        <small>เวลาดูทั้งหมด</small>
        <b>{hm(s.totalSec)}</b>
        {delta === null ? (
          <em className="mute">ตั้งแต่ {dayLabel(s.rangeStartDay, true)}</em>
        ) : delta === 0 ? (
          <em className="mute">เท่ากับ{prev}</em>
        ) : delta > 0 ? (
          <em><TrendingUp size={14} aria-hidden="true" />เพิ่มจาก{prev} {hm(delta)}</em>
        ) : (
          <em className="mute"><TrendingDown size={14} aria-hidden="true" />ลดลงจาก{prev} {hm(-delta)}</em>
        )}
      </div>
      <div className="stt-tile"><small>เฉลี่ยต่อวัน</small><b>{hm(s.avgPerDaySec)}</b><em className="mute">ดู {s.activeDays} จาก {s.daysInRange} วัน</em></div>
      <div className="stt-tile"><small>ตอนที่ดู</small><b>{s.episodes} ตอน</b><em className="mute">ดูจบตอน {s.finishedEps}</em></div>
      <div className="stt-tile"><small>เรื่องที่ดู</small><b>{s.series} เรื่อง</b><em className="mute">เริ่มเรื่องใหม่ {s.newSeries}</em></div>
    </div>
  )
}

function Bars({ s, grain, titleOf }: { s: Stats; grain: string; titleOf: (slug: string) => string }) {
  const max = Math.max(1, ...s.bars.map((b) => b.sec))
  const last = s.bars.length - 1
  return (
    <div className="stt-days" role="group" aria-label={`${grain}: ${s.bars.map((b) => `${b.label} ${b.sec ? hm(b.sec) : 'ไม่ได้ดู'}`).join(', ')}`}>
      {s.bars.map((b, i) => {
        const rows = Object.entries(b.bySeries ?? {}).sort((a, c) => c[1] - a[1])
        return (
          <div key={i} className={`stt-day${i === last ? ' today' : ''}${b.sec ? '' : ' zero'}`} tabIndex={0} aria-label={`${b.label} ${b.sec ? hm(b.sec) : 'ไม่ได้ดู'}`}>
            {rows.length > 0 && (
              <div className="stt-tip" role="tooltip">
                <b>{b.label} · {hm(b.sec)}</b>
                {rows.map(([slug, sec]) => <div key={slug}><span>{titleOf(slug)}</span><span>{hm(sec)}</span></div>)}
              </div>
            )}
            <span className="v">{b.sec ? hmCompact(b.sec) : '–'}</span>
            <i className="bar" style={{ height: `${Math.round((b.sec / max) * 100)}px` }} />
            <span className="d">{b.label}</span>
          </div>
        )
      })}
    </div>
  )
}

function TimeOfDay({ s }: { s: Stats }) {
  const total = TOD.reduce((a, t) => a + s.timeOfDay[t.k], 0)
  if (total <= 0) return null
  const pct = (sec: number) => Math.round((sec / total) * 100)
  return (
    <div>
      <h4 className="stt-sub"><Clock size={16} />ช่วงเวลาที่ดู</h4>
      <div className="stt-tod" role="img" aria-label={`ช่วงเวลาที่ดู: ${TOD.map((t) => `${t.n} ${pct(s.timeOfDay[t.k])}%`).join(', ')}`}>
        {TOD.map((t) => (
          <i key={t.k} style={{ flex: s.timeOfDay[t.k], background: t.c }}>{pct(s.timeOfDay[t.k]) >= 10 ? `${pct(s.timeOfDay[t.k])}%` : ''}</i>
        ))}
      </div>
      <div className="stt-todl">
        {TOD.map((t) => <span key={t.k}><b>{t.n}</b> {t.r} น. · {pct(s.timeOfDay[t.k])}%</span>)}
      </div>
    </div>
  )
}
