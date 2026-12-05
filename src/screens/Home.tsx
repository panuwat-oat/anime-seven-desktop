import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from 'react'
import { ArrowDownToLine, CheckCheck, CircleCheck, Cloud, EllipsisVertical, Play, Scissors, Search, Sparkles, Trash2, Tv } from 'lucide-react'
import type { SeriesCard, SeriesDetail } from '../shared-types'
import type { DlMap } from '../lib/downloads'
import { useAppData } from '../hooks/appData'
import { useNav, type FlashFn } from '../hooks/nav'
import { useDl, usePendingDeletes } from '../hooks/downloads'
import { canDownload } from '../lib/downloads'
import { buildEntries, epOf, type Entry } from '../lib/entries'
import { HOME_FILTERS, buildFeed, cardView, type CardView, type FeedItem, type HomeFilter } from '../lib/feed'
import { errorText, skipFor } from '../lib/format'
import { isFinished, newCount, orderEntries, type NewEpStore } from '../lib/newEpisodes'
import { useNewEp } from '../lib/newEpisodeCheck'
import { resumeTarget } from '../lib/resume'
import { fetchSeries, peekSeries, useWarmSeries } from '../lib/seriesCache'
import { subscribeThumbs, thumbsVersion } from '../lib/thumbs'
import { ErrorBox, Pic } from '../components/Common'
import { staggerIndex, setTransitionSource } from '../lib/motion'
import { Menu, type MenuItem } from '../components/Menu'
import { SkipDialog } from '../components/SkipDialog'
import { emitEvent } from '../lib/events'

/** The chip survives going to a series page and back (this screen is re-created every time). */
let lastFilter: HomeFilter = 'continue'

const HOME_FILTER_EVENT = 'a7:home-filter'
/** Switch the chip from outside (new-episode toast "ดูเลย" with several series). */
export function requestHomeFilter(f: HomeFilter): void {
  lastFilter = f
  window.dispatchEvent(new CustomEvent<HomeFilter>(HOME_FILTER_EVENT, { detail: f }))
}

/** "อัปเดตล่าสุดในเว็บ" is fetched once per few minutes, not on every visit to the home screen. */
const WEB_TTL_MS = 5 * 60 * 1000
let webCache: { at: number; cards: SeriesCard[] } | null = null

export function HomeScreen({ flash }: { flash: FlashFn }) {
  const { history, historyReady } = useAppData()
  const nav = useNav()
  const dl = useDl()
  const pending = usePendingDeletes()
  useSyncExternalStore(subscribeThumbs, thumbsVersion)

  const [filter, setFilterState] = useState<HomeFilter>(lastFilter)
  const [stagger, setStagger] = useState(false)
  const setFilter = (f: HomeFilter) => {
    if (f !== filter) setStagger(true)
    lastFilter = f
    setFilterState(f)
  }
  useEffect(() => {
    const on = (e: Event) => {
      setStagger(true)
      setFilterState((e as CustomEvent<HomeFilter>).detail)
    }
    window.addEventListener(HOME_FILTER_EVENT, on)
    return () => window.removeEventListener(HOME_FILTER_EVENT, on)
  }, [])
  const newEp = useNewEp()
  const [yt, setYt] = useState<SeriesCard[] | null>(null)
  const [ytErr, setYtErr] = useState<unknown>(null)
  const [hd, setHd] = useState<SeriesCard[] | null>(null)
  const [hdErr, setHdErr] = useState<unknown>(null)
  const [fa, setFa] = useState<SeriesCard[] | null>(null)
  const [faErr, setFaErr] = useState<unknown>(null)
  const [web, setWeb] = useState<{ cards?: SeriesCard[]; error?: unknown } | null>(
    webCache && Date.now() - webCache.at < WEB_TTL_MS ? { cards: webCache.cards } : null
  )
  const [menu, setMenu] = useState<{ x: number; y: number; item: FeedItem; entry: Entry; view: CardView } | null>(null)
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

  const loadWeb = useCallback(() => {
    setWeb(null)
    window.a7.home().then((cards) => {
      webCache = { at: Date.now(), cards }
      setWeb({ cards })
    }).catch((error) => setWeb({ error }))
  }, [])
  useEffect(() => {
    if (!web) loadWeb()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const catalog = useMemo(() => [...(yt ?? []), ...(fa ?? []), ...(hd ?? [])], [yt, fa, hd])
  const entries = useMemo(() => buildEntries(history, catalog), [history, catalog])
  const feed = useMemo(
    () => buildFeed(filter, { entries, yt: yt ?? [], fa: fa ?? [], hd: hd ?? [], web: web?.cards ?? [], dl, hidden: pending }),
    [filter, entries, yt, fa, hd, web, dl, pending]
  )
  // ดูต่อ / ทั้งหมด: series with new episodes first, finished series last in their own section
  const { items, finishedItems } = useMemo(() => {
    if (filter !== 'continue' && filter !== 'all') return { items: feed, finishedItems: [] as FeedItem[] }
    const isDone = (i: FeedItem) => !!i.entry && isFinished(i.entry.record)
    const ordered = orderEntries(feed, (i) => !!i.entry && newCount(i.entry.record, newEp[i.slug]) > 0, isDone)
    return { items: ordered.filter((i) => !isDone(i)), finishedItems: ordered.filter(isDone) }
  }, [feed, filter, newEp])
  // series details give the episode names / season counts on the cards
  useWarmSeries([...[...items.slice(0, 16), ...finishedItems.slice(0, 8)].map((i) => i.seriesId), ...(hd ?? []).map((c) => c.id)].filter((n): n is number => n !== null))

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

  const openSeries = (i: FeedItem) => {
    if (i.seriesId !== null) nav.push({ kind: 'series', id: i.seriesId })
  }

  const closeMenu = useCallback(() => setMenu(null), [])
  const openMenu = (ev: React.MouseEvent, item: FeedItem, entry: Entry) => {
    ev.preventDefault()
    const d = item.seriesId !== null ? peekSeries(item.seriesId) : undefined
    setMenu({ x: ev.clientX, y: ev.clientY, item, entry, view: cardView(item, d, dl, catalog, Date.now()) })
  }

  /** "โหลดตอนนี้เก็บไว้": the episode the card resumes, kept until deleted (same path as the series page). */
  const saveNow = async (entry: Entry) => {
    if (entry.seriesId === null) return
    try {
      const d = peekSeries(entry.seriesId) ?? (await fetchSeries(entry.seriesId))
      const ep = epOf(d, resumeTarget(entry.record, d).ep)
      if (!ep || !(d.fourhd || d.fairy || d.hdr || ep.playId > 0)) {
        flash('ตอนนี้ยังไม่มีลิงก์ให้โหลด')
        return
      }
      const r = await window.a7.dl.enqueue([{ slug: d.slug, ep: ep.ep, playId: ep.playId, url: ep.url, seriesId: d.id, seriesTitle: d.title, poster: d.posterUrl }])
      if (r.refused) {
        flash('พื้นที่ไม่พอ · ลบตอนที่โหลดไว้หรือเพิ่มเพดานในหน้า "ที่โหลดไว้"', {
          title: 'โหลดไม่ได้', action: { label: 'ไปหน้าที่โหลดไว้', run: () => nav.goRoot({ kind: 'downloads' }) }
        })
      } else {
        flash('ตอนนี้เข้าคิวโหลดแล้ว', { title: 'เริ่มโหลดแล้ว', tone: 'info', action: { label: 'ดูที่โหลดไว้', run: () => nav.goRoot({ kind: 'downloads' }) } })
      }
    } catch (err) {
      flash(errorText(err), { title: 'โหลดไม่ได้' })
    }
  }

  /** "ดูจบทั้งเรื่องแล้ว" / undo: synced through the history record. */
  const setFinished = (item: FeedItem, entry: Entry, view: CardView, finished: boolean) => {
    void window.a7.history.progress(entry.slug, { finished })
    emitEvent('finish_series', { slug: entry.slug, on: finished })
    if (!finished) return
    const name = item.title || view.title
    flash('ดูได้ในหัวข้อ "ดูจบแล้ว" ท้ายรายการ', {
      title: `ย้าย ${name} ไปดูจบแล้ว`,
      tone: 'ok',
      ms: 4000,
      action: {
        label: 'เลิกทำ',
        run: () => {
          void window.a7.history.progress(entry.slug, { finished: false })
          emitEvent('finish_series', { slug: entry.slug, on: false })
        }
      }
    })
  }

  const menuItems = (m: NonNullable<typeof menu>): MenuItem[] => {
    const { item, entry, view } = m
    const d = item.seriesId !== null ? peekSeries(item.seriesId) : undefined
    const canSave = item.seriesId !== null && canDownload(entry.slug) && !d?.youtube && !view.downloaded
    return [
      ...(item.seriesId !== null ? [{ label: 'ไปหน้าเรื่อง', icon: <Tv size={16} />, onSelect: () => openSeries(item) }] : []),
      ...(canSave ? [{ label: 'โหลดตอนนี้เก็บไว้', icon: <ArrowDownToLine size={16} />, onSelect: () => void saveNow(entry) }] : []),
      { label: 'ตั้งเวลาข้าม OP/ED', icon: <Scissors size={16} />, onSelect: () => setSkipFor(entry) },
      isFinished(entry.record)
        ? { label: 'ยกเลิก ดูจบทั้งเรื่อง', icon: <CheckCheck size={16} />, onSelect: () => setFinished(item, entry, view, false) }
        : { label: 'ดูจบทั้งเรื่องแล้ว', icon: <CheckCheck size={16} />, onSelect: () => setFinished(item, entry, view, true) },
      { label: 'ลบออกจากประวัติ', icon: <Trash2 size={16} />, danger: true, sep: true, onSelect: () => void window.a7.history.remove(entry.slug) }
    ]
  }

  const noHistory = historyReady && entries.length === 0
  const loadingList =
    (filter === 'all' || filter === 'continue' || filter === 'downloaded') ? !historyReady
    : filter === 'dub' ? yt === null || fa === null
    : hd === null
  const catalogErr = filter === 'dub' ? ytErr ?? faErr : filter === 'series' ? hdErr : null
  const retryCatalog = () => {
    if (filter === 'dub') {
      loadYt()
      loadFa()
    } else loadHd()
  }

  const shownEmpty = !loadingList && items.length + finishedItems.length === 0

  return (
    <div className="home">
      <div className="fchips" role="group" aria-label="กรองรายการ">
        {HOME_FILTERS.map((f) => (
          <button key={f.id} className={`fchip${filter === f.id ? ' on' : ''}`} aria-pressed={filter === f.id} onClick={() => setFilter(f.id)}>
            {f.label}
          </button>
        ))}
      </div>

      {loadingList ? (
        <SkeletonGrid />
      ) : (
        <>
          {noHistory && (filter === 'all' || filter === 'continue') && (
            <div className="empty">
              <div className="empty-ic"><Play size={30} /></div>
              <h2>ยังไม่มีเรื่องที่ดูอยู่</h2>
              <p>ค้นหาเรื่องที่อยากดู หรือเชื่อมซิงก์เพื่อดึงประวัติจากมือถือ / เครื่องอื่น</p>
              <div className="empty-acts">
                <button className="btn" onClick={nav.focusSearch}><Search size={16} />ค้นหาเรื่อง</button>
                <button className="btn ghost" onClick={() => nav.goRoot({ kind: 'settings' })}><Cloud size={16} />เชื่อมซิงก์ประวัติ</button>
              </div>
            </div>
          )}

          {shownEmpty && catalogErr !== null && catalogErr !== undefined && (
            <div className="pad-t"><ErrorBox message={errorText(catalogErr)} onRetry={retryCatalog} /></div>
          )}
          {shownEmpty && !catalogErr && filter !== 'continue' && !(filter === 'all' && noHistory) && <EmptyNote filter={filter} />}

          {items.length > 0 && (
            <div className={'vgrid' + (stagger ? ' stg' : '')} role="list" key={filter}>
              {items.map((i, n) => (
                <VideoCard
                  key={i.key}
                  slot={staggerIndex(n)}
                  item={i}
                  catalog={catalog}
                  dl={dl}
                  newEp={newEp}
                  onPlay={() => i.entry && void play(i.entry)}
                  onOpen={() => openSeries(i)}
                  onMenu={i.entry ? (ev) => openMenu(ev, i, i.entry!) : undefined}
                />
              ))}
            </div>
          )}

          {filter === 'all' && web === null && <SkeletonGrid count={4} />}
          {filter === 'all' && web?.error !== undefined && (
            <div className="pad-t"><ErrorBox message={errorText(web.error)} onRetry={loadWeb} /></div>
          )}

          {finishedItems.length > 0 && (
            <>
              <div className="sec-h"><h3>ดูจบแล้ว</h3></div>
              <div className="vgrid" role="list" aria-label="ดูจบแล้ว">
                {finishedItems.map((i, n) => (
                  <VideoCard
                    key={i.key}
                    slot={staggerIndex(n)}
                    item={i}
                    catalog={catalog}
                    dl={dl}
                    newEp={newEp}
                    onPlay={() => i.entry && void play(i.entry)}
                    onOpen={() => openSeries(i)}
                    onMenu={i.entry ? (ev) => openMenu(ev, i, i.entry!) : undefined}
                  />
                ))}
              </div>
            </>
          )}
        </>
      )}

      {menu && (
        <Menu
          x={menu.x}
          y={menu.y}
          items={menuItems(menu)}
          header={{ title: menu.view.title, sub: menu.view.durText ? `ดูค้างไว้ ${menu.view.durText}` : undefined }}
          onClose={closeMenu}
        />
      )}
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

function EmptyNote({ filter }: { filter: HomeFilter }) {
  const text =
    filter === 'downloaded' ? 'ยังไม่มีตอนที่โหลดไว้ · เลือกโหลดจากหน้าเรื่อง แล้วจะมาอยู่ที่นี่'
    : filter === 'series' ? 'ยังไม่มีซีรีส์ในรายการ'
    : 'ยังไม่มีรายการพากย์ไทย'
  return <p className="hint-idle fnote">{text}</p>
}

function SkeletonGrid({ count = 8 }: { count?: number }) {
  return (
    <div className="vgrid" aria-busy="true" aria-label="กำลังโหลด">
      {Array.from({ length: count }, (_, i) => (
        <div key={i} className="vc">
          <div className="th sk" />
          <div className="m">
            <div className="av sk" />
            <div className="t">
              <div className="sk-line" style={{ width: '90%', height: 14 }} />
              <div className="sk-line" style={{ width: '55%', height: 12, marginTop: 8 }} />
            </div>
          </div>
        </div>
      ))}
    </div>
  )
}

function VideoCard({ item, slot, catalog, dl, newEp, onPlay, onOpen, onMenu }: {
  item: FeedItem
  slot: number
  catalog: SeriesCard[]
  dl: DlMap
  newEp: NewEpStore
  onPlay: () => void
  onOpen: () => void
  onMenu?: (e: React.MouseEvent) => void
}) {
  const d: SeriesDetail | undefined = item.seriesId !== null ? peekSeries(item.seriesId) : undefined
  const finished = !!item.entry && isFinished(item.entry.record)
  const v = cardView(item, d, dl, catalog, Date.now(), { finished })
  const nNew = item.entry ? newCount(item.entry.record, newEp[item.slug]) : 0
  const latest = newEp[item.slug]?.latest ?? 0
  const badged = finished || nNew > 0
  const resumable = !!item.entry && item.seriesId !== null
  const series = item.title || d?.title || item.slug
  return (
    <div className={'vc' + (onMenu ? ' hasmenu' : '') + (finished ? ' dim' : '')} role="listitem" onContextMenu={onMenu} style={{ ['--i' as string]: slot }}>
      <button
        className={'th' + (badged ? ' hasb' : '')}
        onClick={(e) => {
          if (resumable) {
            setTransitionSource(e.currentTarget)
            onPlay()
          } else onOpen()
        }}
        aria-label={resumable ? `เล่นต่อ ${v.title}` : `เปิด ${v.title}`}
      >
        <Pic src={v.thumb} fallback={v.poster} />
        <span className="play-ic" aria-hidden="true"><span><Play size={20} fill="currentColor" /></span></span>
        {finished ? (
          <span className="fin" aria-label="ดูจบทั้งเรื่องแล้ว"><CheckCheck size={12} aria-hidden="true" />ดูจบทั้งเรื่อง</span>
        ) : nNew > 0 ? (
          <span className="nep" role="status" aria-label={`มีตอนใหม่ ${nNew} ตอน`}><Sparkles size={12} aria-hidden="true" />ตอนใหม่ {nNew}</span>
        ) : null}
        {v.downloaded && <span className="tag"><CircleCheck size={11} />โหลดไว้แล้ว</span>}
        {v.durText && <span className="dur">{v.durText}</span>}
        {v.progress > 0 && <span className="pr"><i style={{ width: `${v.progress * 100}%` }} /></span>}
      </button>
      <div className="m">
        <button className="av" onClick={onOpen} aria-label={`เปิดหน้าเรื่อง ${series}`} tabIndex={-1}>
          <Pic src={v.poster} />
        </button>
        <div className="t">
          <button className="vt" onClick={onOpen} title={v.title}>{v.title}</button>
          <span>{nNew > 0 && <><b className="st-new">ตอนใหม่ถึงตอน {latest}</b> · </>}{v.sub}</span>
        </div>
      </div>
      {onMenu && (
        <button className="k" onClick={onMenu} aria-label="เมนูเพิ่มเติม" aria-haspopup="menu">
          <EllipsisVertical size={18} />
        </button>
      )}
    </div>
  )
}
