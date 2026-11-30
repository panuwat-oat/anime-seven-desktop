import { useCallback, useEffect, useMemo, useState } from 'react'
import { Cloud, List, Play, Scissors, Search, Trash2 } from 'lucide-react'
import type { SeriesCard, SeriesDetail } from '../shared-types'
import { useAppData } from '../hooks/appData'
import { useNav } from '../hooks/nav'
import { buildEntries, cardSubtitle, epOf, isCatalogSlug, isFairySlug, isHdSlug, langText, posterFor, ytSlug, type Entry } from '../lib/entries'
import { errorText, fmtTime, skipFor } from '../lib/format'
import { epName, progressOf, resumeTarget } from '../lib/resume'
import { fetchSeries, peekSeries, useWarmSeries } from '../lib/seriesCache'
import { ErrorBox, PosterImg, SectionHeader, Spinner } from '../components/Common'
import { Menu, type MenuItem } from '../components/Menu'
import { SkipDialog } from '../components/SkipDialog'

export function HomeScreen({ flash }: { flash: (msg: string) => void }) {
  const { history, historyReady } = useAppData()
  const nav = useNav()
  const [yt, setYt] = useState<SeriesCard[] | null>(null)
  const [ytErr, setYtErr] = useState<unknown>(null)
  const [hd, setHd] = useState<SeriesCard[] | null>(null)
  const [hdErr, setHdErr] = useState<unknown>(null)
  const [fa, setFa] = useState<SeriesCard[] | null>(null)
  const [faErr, setFaErr] = useState<unknown>(null)
  const [web, setWeb] = useState<{ cards?: SeriesCard[]; error?: unknown } | null>(null)
  const [menu, setMenu] = useState<{ x: number; y: number; entry: Entry } | null>(null)
  const [skipFor_, setSkipFor] = useState<Entry | null>(null)

  const loadYt = useCallback(() => {
    setYtErr(null)
    window.a7.ytCatalog().then(setYt).catch((e) => {
      setYt([])
      setYtErr(e)
    })
  }, [])
  useEffect(loadYt, [loadYt])

  const loadHd = useCallback(() => {
    setHdErr(null)
    window.a7.hdCatalog().then(setHd).catch((e) => {
      setHd([])
      setHdErr(e)
    })
  }, [])
  useEffect(loadHd, [loadHd])

  const loadFa = useCallback(() => {
    setFaErr(null)
    window.a7.fairyCatalog().then(setFa).catch((e) => {
      setFa([])
      setFaErr(e)
    })
  }, [])
  useEffect(loadFa, [loadFa])

  const catalog = useMemo(() => [...(yt ?? []), ...(fa ?? []), ...(hd ?? [])], [yt, fa, hd])
  const entries = useMemo(() => buildEntries(history, catalog), [history, catalog])
  // catalog cards show the season count, which only the live show page knows
  useWarmSeries([...entries.slice(0, 12).map((e) => e.seriesId), ...(hd ?? []).map((c) => c.id)].filter((n): n is number => n !== null))

  const empty = historyReady && entries.length === 0
  const loadWeb = useCallback(() => {
    setWeb(null)
    window.a7.home().then((cards) => setWeb({ cards })).catch((error) => setWeb({ error }))
  }, [])
  useEffect(() => {
    if (empty) loadWeb()
  }, [empty, loadWeb])

  const play = useCallback(async (e: Entry) => {
    if (e.seriesId === null) return
    try {
      const d = peekSeries(e.seriesId) ?? (await fetchSeries(e.seriesId))
      const t = resumeTarget(e.record, d)
      const ep = epOf(d, t.ep)
      nav.onPlay({ seriesId: d.id, slug: d.slug || e.slug, ep: t.ep, playId: ep?.playId ?? 0, startPos: t.startPos })
    } catch (err) {
      flash(errorText(err))
    }
  }, [nav, flash])

  const openSeries = (e: Entry) => {
    if (e.seriesId !== null) nav.push({ kind: 'series', id: e.seriesId })
  }

  const hero = entries[0]
  const heroSource = !hero ? undefined : isHdSlug(hero.slug) ? '4hd.me' : isFairySlug(hero.slug) ? 'FairyAnime' : isCatalogSlug(hero.slug) ? 'YouTube' : undefined
  const watching = entries.filter((e, i) => i > 0 && !isCatalogSlug(e.slug))

  const openMenu = (ev: React.MouseEvent, entry: Entry) => {
    ev.preventDefault()
    setMenu({ x: ev.clientX, y: ev.clientY, entry })
  }
  const menuItems = (entry: Entry): MenuItem[] => [
    { label: 'ลบจากประวัติ', icon: <Trash2 size={16} />, danger: true, onSelect: () => void window.a7.history.remove(entry.slug) },
    { label: 'ตั้งเวลาข้าม', icon: <Scissors size={16} />, onSelect: () => setSkipFor(entry) }
  ]

  return (
    <div className="home">
      {!historyReady ? (
        <div className="center-pad"><Spinner /></div>
      ) : empty ? (
        <div className="empty">
          <div className="empty-ic"><Play size={30} /></div>
          <h2>ยังไม่มีเรื่องที่ดูอยู่</h2>
          <p>ค้นหาเรื่องที่อยากดู หรือเชื่อมซิงก์เพื่อดึงประวัติจากมือถือ / เครื่องอื่น</p>
          <div className="empty-acts">
            <button className="btn" onClick={nav.focusSearch}><Search size={16} />ค้นหาเรื่อง</button>
            <button className="btn ghost" onClick={() => nav.goRoot({ kind: 'settings' })}><Cloud size={16} />เชื่อมซิงก์ประวัติ</button>
          </div>
        </div>
      ) : (
        <>
          {hero && <Hero entry={hero} yt={catalog} source={heroSource} onPlay={() => void play(hero)} onOpen={() => openSeries(hero)} onMenu={(ev) => openMenu(ev, hero)} />}
          {watching.length > 0 && (
            <>
              <SectionHeader title="กำลังดู" trailing={`ทั้งหมด ${watching.length}`} />
              <div className="cards" role="list">
                {watching.map((e) => (
                  <WatchCard key={e.slug} entry={e} yt={catalog} onPlay={() => void play(e)} onOpen={() => openSeries(e)} onMenu={(ev) => openMenu(ev, e)} />
                ))}
              </div>
            </>
          )}
        </>
      )}

      {empty && (
        <>
          <SectionHeader title="อัปเดตล่าสุดในเว็บ" />
          {web === null ? (
            <div className="center-pad small"><Spinner /></div>
          ) : web.error ? (
            <div className="pad-x"><ErrorBox message={errorText(web.error)} onRetry={loadWeb} /></div>
          ) : (
            <div className="cards">
              {web.cards!.slice(0, 8).map((c) => <WebCard key={c.id} card={c} onOpen={() => nav.push({ kind: 'series', id: c.id })} />)}
            </div>
          )}
        </>
      )}

      {(yt === null || yt.length > 0 || ytErr !== null) && (
        <>
          <SectionHeader title="พากย์ไทยจาก YouTube" trailing="Ani-One Thailand" />
          {yt === null ? (
            <div className="center-pad small"><Spinner /></div>
          ) : ytErr !== null ? (
            <div className="pad-x"><ErrorBox message={errorText(ytErr)} onRetry={loadYt} /></div>
          ) : (
            <div className="cards">
              {yt.map((c) => {
                const entry = entries.find((e) => e.slug === ytSlug(c))
                return (
                  <YtCard
                    key={c.id}
                    card={c}
                    entry={entry}
                    onOpen={() => nav.push({ kind: 'series', id: c.id })}
                    onPlay={() => entry && void play(entry)}
                    onMenu={entry ? (ev) => openMenu(ev, entry) : undefined}
                  />
                )
              })}
            </div>
          )}
        </>
      )}

      {(fa === null || fa.length > 0 || faErr !== null) && (
        <>
          <SectionHeader title="พากย์ไทยจาก FairyAnime" trailing="fairyanime.net" />
          {fa === null ? (
            <div className="center-pad small"><Spinner /></div>
          ) : faErr !== null ? (
            <div className="pad-x"><ErrorBox message={errorText(faErr)} onRetry={loadFa} /></div>
          ) : (
            <div className="cards">
              {fa.map((c) => {
                const entry = entries.find((e) => e.slug === ytSlug(c))
                return (
                  <YtCard
                    key={c.id}
                    card={c}
                    entry={entry}
                    onOpen={() => nav.push({ kind: 'series', id: c.id })}
                    onPlay={() => entry && void play(entry)}
                    onMenu={entry ? (ev) => openMenu(ev, entry) : undefined}
                  />
                )
              })}
            </div>
          )}
        </>
      )}

      {(hd === null || hd.length > 0 || hdErr !== null) && (
        <>
          <SectionHeader title="ซีรีส์ฝรั่ง พากย์ไทย" trailing="4hd.me" />
          {hd === null ? (
            <div className="center-pad small"><Spinner /></div>
          ) : hdErr !== null ? (
            <div className="pad-x"><ErrorBox message={errorText(hdErr)} onRetry={loadHd} /></div>
          ) : (
            <div className="cards">
              {hd.map((c) => {
                const entry = entries.find((e) => e.slug === ytSlug(c))
                return (
                  <HdCard
                    key={c.id}
                    card={c}
                    entry={entry}
                    onOpen={() => nav.push({ kind: 'series', id: c.id })}
                    onPlay={() => entry && void play(entry)}
                    onMenu={entry ? (ev) => openMenu(ev, entry) : undefined}
                  />
                )
              })}
            </div>
          )}
        </>
      )}

      {menu && <Menu x={menu.x} y={menu.y} items={menuItems(menu.entry)} onClose={() => setMenu(null)} />}
      {skipFor_ && (
        <SkipDialog
          slug={skipFor_.slug}
          durationSec={Number(skipFor_.record.dur ?? 0)}
          initial={skipFor(skipFor_.slug, skipFor_.record, skipFor_.seriesId !== null ? peekSeries(skipFor_.seriesId) : null)}
          onClose={() => setSkipFor(null)}
        />
      )}
    </div>
  )
}

function useDetail(e: Entry | undefined): SeriesDetail | undefined {
  // useWarmSeries re-renders the screen when the cache fills, so a plain peek is enough
  return e && e.seriesId !== null ? peekSeries(e.seriesId) : undefined
}

function Hero({ entry, yt, source, onPlay, onOpen, onMenu }: {
  entry: Entry
  /** every catalog card (YouTube + FairyAnime + 4hd) */
  yt: SeriesCard[]
  /** set for catalog series: where the video comes from */
  source?: string
  onPlay: () => void
  onOpen: () => void
  onMenu: (e: React.MouseEvent) => void
}) {
  const d = useDetail(entry)
  const r = entry.record
  const t = resumeTarget(r, d)
  const ep = Number(r.ep ?? 1)
  const e = epOf(d, ep)
  const poster = posterFor(entry, d, yt)
  const title = r.title ?? d?.title ?? entry.slug
  const lang = langText(d)
  const epLabel = e?.label ? e.label : `ตอนที่ ${ep}`
  const isYt = !!source
  const sub = isYt
    ? `${epLabel} · พากย์ไทย · ${source}`
    : `${epLabel}${lang ? ` · ${lang}` : ''}`
  const dur = Number(r.dur ?? 0)
  const target = epOf(d, t.ep)
  const targetName = target?.label ? target.label : `ตอน ${t.ep}`
  const btn = isYt
    ? `${r.done ? 'ดู' : 'ดูต่อ'} ${targetName}`
    : t.next ? `ดูตอน ${t.ep}` : `ดูต่อ ตอน ${t.ep}`

  return (
    <section className="hero" aria-label="ดูล่าสุด" onContextMenu={onMenu}>
      {poster && <div className="bd" style={{ backgroundImage: `url(${poster})` }} />}
      <div className="po"><PosterImg src={poster} alt={title} /></div>
      <div className="c">
        <div className="kicker">ดูล่าสุด</div>
        <h2 className="ttl">{title}</h2>
        <div className="sub">{sub}</div>
        <div className="meta">
          {r.done ? (
            <span>ดูจบแล้ว</span>
          ) : (
            <>
              <span>{fmtTime(Number(r.pos ?? 0))}</span>
              <div className="prog"><i style={{ width: `${progressOf(r) * 100}%` }} /></div>
              {dur > 0 && <span>{fmtTime(dur)}</span>}
            </>
          )}
        </div>
        <div className="acts">
          <button className="btn" onClick={onPlay}><Play size={16} fill="currentColor" strokeWidth={0} />{btn}</button>
          <button className="btn sec" onClick={onOpen}><List size={16} />รายการตอน</button>
        </div>
      </div>
    </section>
  )
}

function WatchCard({ entry, yt, onPlay, onOpen, onMenu }: {
  entry: Entry
  yt: SeriesCard[]
  onPlay: () => void
  onOpen: () => void
  onMenu: (e: React.MouseEvent) => void
}) {
  const d = useDetail(entry)
  const r = entry.record
  const title = r.title ?? d?.title ?? entry.slug
  const isNew = !!r.done && resumeTarget(r, d).next
  const sub = cardSubtitle(entry, d)
  const poster = posterFor(entry, d, yt)
  return (
    <div className="card" role="listitem" onContextMenu={onMenu}>
      <button className="po" onClick={onPlay} aria-label={`เล่น ${title}`}>
        <PosterImg src={poster} alt="" />
        {isNew && <span className="badge">ตอนใหม่</span>}
        <span className="pl"><b><Play size={20} fill="currentColor" strokeWidth={0} /></b></span>
        <span className="prog"><i style={{ width: `${progressOf(r) * 100}%` }} /></span>
      </button>
      <button className="n" onClick={onOpen} title={title}>{title}</button>
      <div className="s">{sub}</div>
    </div>
  )
}

function YtCard({ card, entry, onOpen, onPlay, onMenu }: {
  card: SeriesCard
  entry?: Entry
  onOpen: () => void
  onPlay: () => void
  onMenu?: (e: React.MouseEvent) => void
}) {
  const d = useDetail(entry)
  const r = entry?.record
  const ep = Number(r?.ep ?? 0)
  const label = epName(epOf(d, ep), ep)
  let sub = card.episodeRangeText
  if (r) {
    const left = Math.ceil(Math.max(0, Number(r.dur ?? 0) - Number(r.pos ?? 0)) / 60)
    sub = r.done ? `ดูจบ${label}` : Number(r.dur ?? 0) > 0 ? `${label} · เหลือ ${left} นาที` : label
  }
  const total = card.episodeRangeText.match(/-(\d+)/)?.[1]
  return (
    <div className="card yt" onContextMenu={onMenu}>
      <button className="po" onClick={r ? onPlay : onOpen} aria-label={`${r ? 'เล่น' : 'เปิด'} ${card.title}`}>
        <PosterImg src={card.posterUrl} alt="" />
        {total && <span className="badge">{total} ตอน</span>}
        <span className="pl"><b><Play size={20} fill="currentColor" strokeWidth={0} /></b></span>
        {r && <span className="prog"><i style={{ width: `${progressOf(r) * 100}%` }} /></span>}
      </button>
      <button className="n" onClick={onOpen} title={card.title}>{card.title}</button>
      <div className="s">{sub}</div>
    </div>
  )
}

/** Card of the 4hd.me row: "<N> ซีซั่น · พากย์ไทย" until the series has history, then the resume line. */
function HdCard({ card, entry, onOpen, onPlay, onMenu }: {
  card: SeriesCard
  entry?: Entry
  onOpen: () => void
  onPlay: () => void
  onMenu?: (e: React.MouseEvent) => void
}) {
  const d = peekSeries(card.id)
  const r = entry?.record
  const ep = Number(r?.ep ?? 0)
  const label = epName(epOf(d, ep), ep)
  let sub = d ? `${d.seasons.length} ซีซั่น · พากย์ไทย` : 'พากย์ไทย'
  if (r) {
    const left = Math.ceil(Math.max(0, Number(r.dur ?? 0) - Number(r.pos ?? 0)) / 60)
    sub = r.done ? `ดูจบ${label}` : Number(r.dur ?? 0) > 0 ? `${label} · เหลือ ${left} นาที` : label
  }
  return (
    <div className="card" onContextMenu={onMenu}>
      <button className="po" onClick={r ? onPlay : onOpen} aria-label={`${r ? 'เล่น' : 'เปิด'} ${card.title}`}>
        <PosterImg src={card.posterUrl} alt="" />
        {d && <span className="badge">{d.episodes.length} ตอน</span>}
        <span className="pl"><b><Play size={20} fill="currentColor" strokeWidth={0} /></b></span>
        {r && <span className="prog"><i style={{ width: `${progressOf(r) * 100}%` }} /></span>}
      </button>
      <button className="n" onClick={onOpen} title={card.title}>{card.title}</button>
      <div className="s">{sub}</div>
    </div>
  )
}

function WebCard({ card, onOpen }: { card: SeriesCard; onOpen: () => void }) {
  return (
    <div className="card">
      <button className="po" onClick={onOpen} aria-label={`เปิด ${card.title}`}>
        <PosterImg src={card.posterUrl} alt="" />
        {(card.dub || card.sub) && <span className="badge">{card.dub ? 'พากย์ไทย' : 'ซับไทย'}</span>}
      </button>
      <button className="n" onClick={onOpen} title={card.title}>{card.title}</button>
      <div className="s">{card.episodeRangeText}</div>
    </div>
  )
}

