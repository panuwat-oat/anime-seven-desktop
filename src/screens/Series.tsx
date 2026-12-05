import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ArrowDownToLine, Bookmark, Check, FolderOpen, Gauge, Pause, Play, RotateCw, Scissors, SkipForward, Trash2, X } from 'lucide-react'
import type { DlItem, DlStatus, Episode, SeriesDetail } from '../shared-types'
import { useAppData } from '../hooks/appData'
import { useNav, type FlashFn } from '../hooks/nav'
import { deleteLater, undoDelete, useDl, useDlUsage, useOnline, usePendingDeletes } from '../hooks/downloads'
import {
  UNDO_MS, addRange, canDownload, ctxActions, dlKey, disabled, driveOf, fits, formatBytes, formatGb, GB, isDone, manualBytes, markLabel,
  markOf, nextEpisodes, page as pageEps, perEpEstimate, prune, rangeBetween, seriesDoneCount, toggle, toggleAll, unwatched as unwatchedEps,
  type CtxAction
} from '../lib/downloads'
import { errorText, fmtTime, skipFor } from '../lib/format'
import { epName, progressOf, resumeTarget } from '../lib/resume'
import { useSeries } from '../lib/seriesCache'
import { acknowledgeSeries } from '../lib/newEpisodeCheck'
import { ytThumb } from '../lib/entries'
import { seriesMeta } from '../lib/rows'
import { getEpThumb } from '../lib/thumbs'
import { ErrorBox, Pic } from '../components/Common'
import { DlBadge } from '../components/DlBadge'
import { Menu, type MenuItem } from '../components/Menu'
import { SkipDialog } from '../components/SkipDialog'
import { emitEvent } from '../lib/events'

interface Tab { label: string; eps: Episode[] }

function tabsOf(d: SeriesDetail): Tab[] {
  if ((d.youtube || d.fourhd) && d.seasons.length > 0) {
    return d.seasons
      .map((s, i) => ({ label: s.name, eps: d.episodes.filter((e) => e.season === i + 1) }))
      .filter((t) => t.eps.length > 0)
  }
  const eps = d.episodes
  if (eps.length <= 50) return [{ label: 'ทั้งหมด', eps }]
  const out: Tab[] = []
  for (let i = 0; i < eps.length; i += 50) {
    const chunk = eps.slice(i, i + 50)
    out.push({ label: `${chunk[0].ep}–${chunk[chunk.length - 1].ep}`, eps: chunk })
  }
  return out
}

export function SeriesScreen({ id, flash }: { id: number; flash: FlashFn }) {
  const { ui, reload } = useSeries(id)
  if (ui.kind === 'loading') return <SeriesSkeleton />
  if (ui.kind === 'error') {
    return (
      <div className="pad-x pad-t">
        <ErrorBox title="เปิดหน้าเรื่องไม่ได้" message={errorText(ui.error)} onRetry={reload} />
      </div>
    )
  }
  return <SeriesBody detail={ui.detail} flash={flash} />
}

function SeriesSkeleton() {
  return (
    <div className="series" aria-busy="true" aria-label="กำลังโหลด">
      <div className="left"><div className="info"><div className="po sk" /><div className="sk-line" style={{ height: 24, width: '80%' }} /><div className="sk-line" style={{ height: 40, borderRadius: 20 }} /></div></div>
      <div className="right">
        <div className="sk-line" style={{ width: '60%', height: 34 }} />
        <div className="sk-line" style={{ width: '40%', height: 30 }} />
        <div className="sk-line" style={{ width: '80%', height: 60 }} />
        <div className="eps">{Array.from({ length: 20 }, (_, i) => <div key={i} className="ep sk" />)}</div>
      </div>
    </div>
  )
}

function SeriesBody({ detail: d, flash }: { detail: SeriesDetail; flash: FlashFn }) {
  const nav = useNav()
  const { history, settings } = useAppData()
  const dl = useDl()
  const online = useOnline()
  const pending = usePendingDeletes()
  const rec = history[d.slug] && !history[d.slug].deleted ? history[d.slug] : undefined
  const [skipOpen, setSkipOpen] = useState(false)
  const [tabPick, setTabPick] = useState<number | null>(null)
  const [focusEp, setFocusEp] = useState<number | null>(null)
  const gridRef = useRef<HTMLDivElement>(null)
  // stats log: the series page was opened
  useEffect(() => emitEvent('open_series', { slug: d.slug, title: d.title }), [d.slug, d.title])

  // offline downloads ------------------------------------------------------------
  const downloadable = canDownload(d.slug) && !d.youtube
  const [selMode, setSelMode] = useState(false)
  const [selected, setSelected] = useState<ReadonlySet<number>>(new Set())
  const [anchor, setAnchor] = useState<number | null>(null)
  const [ctx, setCtx] = useState<{ x: number; y: number; ep: Episode; num: number } | null>(null)
  const [offPick, setOffPick] = useState<boolean | null>(null)
  const [dir, setDir] = useState('')
  // stable: the menu re-arms its listeners (and focus) whenever this changes, and progress events re-render us twice a second
  const closeCtx = useCallback(() => setCtx(null), [])
  const usage = useDlUsage(selMode)
  /** Status of an episode; one waiting out its undo window already counts as gone. */
  const statusOf = (ep: number): DlStatus | undefined => {
    const k = dlKey(d.slug, ep)
    return pending.has(k) ? undefined : dl[k]
  }

  // opening the series page acknowledges its newest episode (clears the new-episode badge)
  const newestEp = d.episodes.reduce((m, e) => Math.max(m, e.ep), 0)
  useEffect(() => acknowledgeSeries(d.slug, newestEp), [d.slug, newestEp])

  const watched = useMemo(() => new Set(rec?.watched ?? []), [rec])
  const t = rec ? resumeTarget(rec, d) : null
  const resumeEp = t?.ep ?? d.episodes[0]?.ep ?? 1
  const curEp = rec && !rec.done ? Number(rec.ep) : t?.next ? t.ep : -1
  const lastEp = d.episodes.length ? d.episodes[d.episodes.length - 1].ep : 0
  const skip = skipFor(d.slug, rec, d)
  const tabs = useMemo(() => tabsOf(d), [d])
  const defaultTab = Math.max(0, tabs.findIndex((tb) => tb.eps.some((e) => e.ep === resumeEp)))
  const tabIdx = Math.min(tabPick ?? defaultTab, tabs.length - 1)
  const tab = tabs[tabIdx]
  const seasonOf = d.youtube ? d.seasons[(tab?.eps[0]?.season ?? 1) - 1] : undefined
  const resumeName = epName(d.episodes.find((e) => e.ep === resumeEp), resumeEp)

  const doneHere = seriesDoneCount(Object.fromEntries(Object.entries(dl).filter(([k]) => !pending.has(k))), d.slug)
  // no network: only what is on disk can play, so that is what the grid shows (toggleable)
  const offOnly = downloadable && !selMode && (offPick ?? !online)
  const shown = useMemo(
    () => (offOnly ? tab.eps.filter((e) => isDone(dl[dlKey(d.slug, e.ep)]) && !pending.has(dlKey(d.slug, e.ep))) : tab.eps),
    [offOnly, tab, dl, pending, d.slug]
  )
  /** Number printed on the cell: position in the season for YouTube / 4hd, else the episode number. */
  const numOf = (e: Episode): number => (d.youtube || d.fourhd ? tab.eps.findIndex((x) => x.ep === e.ep) + 1 : e.ep)

  const guardOffline = (e: Episode, num: number): boolean => {
    if (online || isDone(statusOf(e.ep))) return true
    flash('ต้องต่อเน็ตก่อนถึงจะดูตอนนี้ได้', { title: `ตอน ${num} ยังไม่ได้โหลด`, tone: 'info' })
    return false
  }

  const play = (e: Episode) => {
    if (!guardOffline(e, numOf(e))) return
    if (!d.youtube && !d.fourhd && !d.fairy && !d.hdr && !e.playId) {
      flash('ตอนนี้ยังไม่มีลิงก์ให้เล่น')
      return
    }
    const start = rec && !rec.done && Number(rec.ep) === e.ep ? Number(rec.pos ?? 0) : 0
    nav.onPlay({ seriesId: d.id, slug: d.slug, ep: e.ep, playId: e.playId, startPos: start })
  }

  const resume = () => {
    const e = d.episodes.find((x) => x.ep === resumeEp)
    if (!e) return
    if (!guardOffline(e, resumeEp)) return
    const start = t && !t.next ? t.startPos : 0
    nav.onPlay({ seriesId: d.id, slug: d.slug, ep: e.ep, playId: e.playId, startPos: start })
  }

  const rovingEp = focusEp !== null && shown.some((e) => e.ep === focusEp)
    ? focusEp
    : shown.find((e) => e.ep === resumeEp)?.ep ?? shown[0]?.ep

  const itemOf = (e: Episode): DlItem => ({
    slug: d.slug, ep: e.ep, playId: e.playId, url: e.url, seriesId: d.id, seriesTitle: d.title, poster: d.posterUrl
  })
  const canQueue = (e: Episode) => d.fourhd || d.fairy || !!d.hdr || e.playId > 0

  const enqueue = async (eps: Episode[]): Promise<boolean> => {
    const list = eps.filter(canQueue)
    if (list.length === 0) {
      flash('ตอนนี้ยังไม่มีลิงก์ให้โหลด')
      return false
    }
    try {
      const r = await window.a7.dl.enqueue(list.map(itemOf))
      if (r.refused) {
        flash('พื้นที่ไม่พอ · ลบตอนที่โหลดไว้หรือเพิ่มเพดานในหน้า "ที่โหลดไว้"', {
          title: 'โหลดไม่ได้', action: { label: 'ไปหน้าที่โหลดไว้', run: () => nav.push({ kind: 'downloads' }) }
        })
        return false
      }
      return true
    } catch (err) {
      flash(errorText(err), { title: 'โหลดไม่ได้' })
      return false
    }
  }

  // select mode ------------------------------------------------------------------
  const enterSelect = (first?: number) => {
    if (!downloadable) return
    setSelMode(true)
    setSelected(first !== undefined && !disabled(statusOf(first)) ? new Set([first]) : new Set())
    setAnchor(first ?? null)
    void window.a7.dl.settings().then((s) => setDir(s.dir)).catch(() => undefined)
  }
  const exitSelect = () => {
    setSelMode(false)
    setSelected(new Set())
    setAnchor(null)
  }
  // an episode that started downloading drops out of the ticks
  useEffect(() => {
    if (!selMode) return
    setSelected((cur) => {
      const next = prune(cur, statusOf)
      return next.size === cur.size ? cur : next
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dl, pending, selMode])
  // Esc leaves, Ctrl+A ticks the whole page
  useEffect(() => {
    if (!selMode) return
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') {
        ev.preventDefault()
        exitSelect()
      } else if ((ev.ctrlKey || ev.metaKey) && ev.key.toLowerCase() === 'a' && !(ev.target instanceof HTMLInputElement)) {
        ev.preventDefault()
        setSelected((cur) => toggleAll(cur, pageEps(tab.eps.map((e) => e.ep), statusOf)))
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selMode, tab, dl, pending])

  const allEps = d.episodes.map((e) => e.ep)
  const quick = {
    next: () => setSelected((cur) => new Set([...cur, ...nextEpisodes(allEps, rec ? Number(rec.ep) : 0, 5, statusOf)])),
    unwatched: () => setSelected((cur) => new Set([...cur, ...unwatchedEps(allEps, watched, statusOf)])),
    page: () => setSelected((cur) => toggleAll(cur, pageEps(tab.eps.map((e) => e.ep), statusOf))),
    clear: () => {
      setSelected(new Set())
      setAnchor(null)
    }
  }

  const onCellClick = (e: Episode, ev: React.MouseEvent) => {
    if (!selMode) {
      play(e)
      return
    }
    if (disabled(statusOf(e.ep))) return
    if (ev.shiftKey && anchor !== null) {
      setSelected((cur) => addRange(cur, rangeBetween(tab.eps.map((x) => x.ep), anchor, e.ep, statusOf)))
    } else {
      setSelected((cur) => toggle(cur, e.ep))
    }
    setAnchor(e.ep)
  }

  const startSelected = async () => {
    const eps = d.episodes.filter((e) => selected.has(e.ep))
    if (eps.length === 0) return
    if (await enqueue(eps)) {
      exitSelect()
      flash(`${eps.length} ตอนเข้าคิวโหลดแล้ว`, {
        title: 'เริ่มโหลดแล้ว', tone: 'info', action: { label: 'ดูที่โหลดไว้', run: () => nav.push({ kind: 'downloads' }) }
      })
    }
  }

  // delete with undo -------------------------------------------------------------
  const removeEp = (e: Episode, num: number) => {
    const key = dlKey(d.slug, e.ep)
    deleteLater(key)
    flash('ไฟล์จะถูกลบจริงใน 5 วินาที', {
      title: `ลบตอน ${num} แล้ว`, tone: 'info', ms: UNDO_MS, action: { label: 'เลิกทำ', run: () => undoDelete(key) }
    })
  }

  const runCtx = (a: CtxAction, e: Episode, num: number) => {
    const key = dlKey(d.slug, e.ep)
    const a7dl = window.a7.dl
    switch (a) {
      case 'play': return play(e)
      case 'now': return void enqueue([e])
      case 'select': return enterSelect(e.ep)
      case 'keep': return void a7dl.keep(key)
      case 'makeAuto': return void a7dl.makeAuto(key)
      case 'openDownloads': return nav.push({ kind: 'downloads' })
      case 'pause': return void a7dl.pause(key)
      case 'resume': return void a7dl.resume(key)
      case 'cancel': return void a7dl.cancel(key)
      case 'retry': return void a7dl.retry(key)
      case 'delete': return removeEp(e, num)
    }
  }

  const ctxItems = (e: Episode, num: number): MenuItem[] => {
    const st = statusOf(e.ep)
    const meta: Record<CtxAction, { label: string; icon: React.ReactNode; hint?: string; danger?: boolean }> = {
      play: { label: 'เล่นตอนนี้', icon: <Play size={16} fill="currentColor" strokeWidth={0} />, hint: 'Enter' },
      now: { label: 'โหลดตอนนี้', icon: <ArrowDownToLine size={16} /> },
      select: { label: 'เลือกหลายตอน…', icon: <Check size={16} /> },
      keep: { label: 'เก็บไว้', icon: <Bookmark size={16} /> },
      makeAuto: { label: 'ให้ลบเองหลังดูจบ', icon: <ArrowDownToLine size={16} /> },
      openDownloads: { label: 'ดูในหน้าที่โหลดไว้', icon: <FolderOpen size={16} /> },
      pause: { label: 'หยุดชั่วคราว', icon: <Pause size={16} /> },
      resume: { label: 'โหลดต่อ', icon: <Play size={16} /> },
      cancel: { label: 'ยกเลิกการโหลด', icon: <X size={16} /> },
      retry: { label: 'ลองใหม่', icon: <RotateCw size={16} /> },
      delete: { label: 'ลบไฟล์ตอนนี้', icon: <Trash2 size={16} />, hint: 'Del', danger: true }
    }
    return ctxActions(st, downloadable).map((a) => ({
      label: meta[a].label, icon: meta[a].icon, hint: meta[a].hint, danger: meta[a].danger, sep: a === 'delete',
      onSelect: () => runCtx(a, e, num)
    }))
  }

  const ctxHeader = (e: Episode, num: number) => {
    const st = statusOf(e.ep)
    let sub = ''
    if (st) {
      if (st.state === 'done') sub = `โหลดแล้ว · ${st.manual ? 'เลือกเอง' : 'โหลดอัตโนมัติ'} · ${formatBytes(st.bytes)}`
      else if (st.state === 'downloading') sub = `กำลังโหลด · ${Math.round(st.percent)}%`
      else if (st.state === 'queued') sub = 'รอคิวโหลด'
      else if (st.state === 'paused') sub = `หยุดชั่วคราว · ${Math.round(st.percent)}%`
      else sub = st.error || 'โหลดไม่สำเร็จ'
    }
    return { title: `ตอน ${num}`, sub }
  }

  const onGridKey = (ev: React.KeyboardEvent) => {
    const keys: Record<string, number> = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -10, ArrowDown: 10 }
    const target = ev.target as HTMLElement
    const idx = Number(target.dataset.i)
    if (Number.isNaN(idx)) return
    if (ev.key === 'Delete' && downloadable && shown[idx] && isDone(statusOf(shown[idx].ep))) {
      ev.preventDefault()
      removeEp(shown[idx], numOf(shown[idx]))
      return
    }
    let next = idx
    if (ev.key in keys) next = idx + keys[ev.key]
    else if (ev.key === 'Home') next = 0
    else if (ev.key === 'End') next = shown.length - 1
    else return
    ev.preventDefault()
    next = Math.max(0, Math.min(shown.length - 1, next))
    if (!shown[next]) return
    setFocusEp(shown[next].ep)
    gridRef.current?.querySelector<HTMLElement>(`[data-i="${next}"]`)?.focus()
  }

  const onTabKey = (ev: React.KeyboardEvent) => {
    if (ev.key !== 'ArrowLeft' && ev.key !== 'ArrowRight') return
    ev.preventDefault()
    const n = Math.max(0, Math.min(tabs.length - 1, tabIdx + (ev.key === 'ArrowRight' ? 1 : -1)))
    setTabPick(n)
    requestAnimationFrame(() => (ev.currentTarget as HTMLElement).querySelector<HTMLElement>(`[data-t="${n}"]`)?.focus())
  }

  const opLabel = skip.introEnd > 0 ? `ข้าม OP ถึง ${fmtTime(skip.introEnd)}` : 'ข้าม OP: ปิด'
  const edLabel = skip.outroSkip > 0 ? `ED: ไปต่อ ${fmtTime(skip.outroSkip)} ก่อนจบ` : 'ED: ปิด'

  // numbers of the floating bar
  const perEp = perEpEstimate(d.slug, dl)
  const est = selected.size * perEp
  const okBudget = !usage || fits(manualBytes(dl), est, usage.cap, usage.freeDisk)
  const drive = driveOf(dir)
  const rangeText = tab.eps.length > 0 ? `ตอน ${numOf(tab.eps[0])}–${numOf(tab.eps[tab.eps.length - 1])}` : ''

  const resumeUrl = d.episodes.find((x) => x.ep === resumeEp)?.url
  const heroThumb = d.youtube ? ytThumb(resumeUrl, 'mqdefault') : getEpThumb(d.slug, resumeEp)
  const [moreDesc, setMoreDesc] = useState(false)
  const tabsLabel = d.youtube ? 'ภาค' : d.fourhd ? 'ซีซั่น' : 'ช่วงตอน'

  return (
    <div className="series">
      <div className="left">
        <div className="info">
          <div className="hero16"><Pic src={heroThumb} fallback={d.posterUrl || (d.youtube ? ytThumb(d.episodes[0]?.url) : undefined)} /></div>
          <h1>{d.title}</h1>
          <div className="me">{seriesMeta(d, watched.size)}</div>
          {!selMode && (
            <div className="irow">
              <button className="btn white" onClick={resume} disabled={d.episodes.length === 0}>
                <Play size={16} fill="currentColor" strokeWidth={0} />
                {rec
                  ? `เล่นต่อ ${resumeName}${t && !t.next && t.startPos > 0 ? ` · ${fmtTime(t.startPos)}` : ''}`
                  : `เริ่มดู ${resumeName}`}
              </button>
              {downloadable && (
                <button className="btn sec sq" onClick={() => enterSelect()} aria-label="เลือกตอนโหลด" title="เลือกตอนโหลด">
                  <ArrowDownToLine size={18} />
                </button>
              )}
              <button className="btn sec sq" onClick={() => setSkipOpen(true)} aria-label={`${opLabel} · ${edLabel} · แก้เวลาข้าม`} title={`${opLabel} · ${edLabel}`}>
                <Scissors size={18} />
              </button>
            </div>
          )}
          {!selMode && (
            <div className="skipinfo">
              <button className="chip op btn-chip" onClick={() => setSkipOpen(true)} aria-label={`${opLabel} · แก้เวลาข้าม`}>
                <Scissors size={14} />{opLabel}
              </button>
              <button className="chip ed btn-chip" onClick={() => setSkipOpen(true)} aria-label={`${edLabel} · แก้เวลาข้าม`}>
                <SkipForward size={14} />{edLabel}
              </button>
              <span className="chip" title="ความเร็วเริ่มต้น"><Gauge size={14} />{settings.rate}×</span>
            </div>
          )}
          {!selMode && d.description && (
            <div>
              <p className={`desc${moreDesc ? ' open' : ''}`}>{d.description}</p>
              {d.description.length > 110 && (
                <button className="more" aria-expanded={moreDesc} onClick={() => setMoreDesc((v) => !v)}>{moreDesc ? 'ย่อ' : 'เพิ่มเติม'}</button>
              )}
            </div>
          )}
          {!selMode && rec && (
            <button className="btn ghost sm" onClick={() => void window.a7.history.remove(d.slug)}>
              <Trash2 size={16} />ลบจากประวัติ
            </button>
          )}
        </div>
      </div>

      <div className="right">
        <div className="chiprow">
          {tabs.length > 1 && (
            <div className="tabs" role="tablist" aria-label={tabsLabel} onKeyDown={onTabKey}>
              {tabs.map((tb, i) => (
                <button
                  key={tb.label}
                  role="tab"
                  data-t={i}
                  aria-selected={i === tabIdx}
                  tabIndex={i === tabIdx ? 0 : -1}
                  className={i === tabIdx ? 'on' : ''}
                  onClick={() => setTabPick(i)}
                >
                  {tb.label}
                </button>
              ))}
            </div>
          )}
          {selMode ? (
            <div className="row" role="toolbar" aria-label="เลือกตอนโหลด">
              <button className="chip on7 btn-chip" onClick={exitSelect} title="ออกจากโหมดเลือก (Esc)">
                <Check size={16} />กำลังเลือกตอน
              </button>
              <button className="chip btn-chip" onClick={quick.next}>5 ตอนถัดไป</button>
              <button className="chip btn-chip" onClick={quick.unwatched}>ที่ยังไม่ดูทั้งหมด</button>
              <button className="chip btn-chip" onClick={quick.page}>ทั้งหน้า <span className="kbd7">Ctrl A</span></button>
              <button className="chip btn-chip" onClick={quick.clear}>ล้าง</button>
            </div>
          ) : (
            <div className="row">
              {downloadable && (
                <button className="chip btn-chip" onClick={() => enterSelect()}>
                  <ArrowDownToLine size={16} />เลือกตอนโหลด
                </button>
              )}
              {downloadable && (doneHere.count > 0 || !online) && (
                <button className={`chip btn-chip${offOnly ? ' on7' : ''}`} aria-pressed={offOnly} onClick={() => setOffPick(!offOnly)}>
                  <ArrowDownToLine size={16} />เฉพาะที่โหลดไว้
                </button>
              )}
            </div>
          )}
        </div>

        {downloadable && (
          <div className="row sub-row">
            {selMode ? (
              <>
                <span className="muted">คลิก = ติ๊ก · Shift+คลิก = เลือกเป็นช่วง · Esc = ออก</span>
                <span className="muted">ช่องจางคือโหลดไว้แล้ว</span>
              </>
            ) : offOnly ? (
              <>
                <span className="muted">โชว์เฉพาะตอนที่เล่นได้</span>
                <span className="t2">{shown.length} ตอน</span>
              </>
            ) : (
              <>
                <span className="muted">{rangeText}</span>
                {doneHere.count > 0 && <span className="t2">โหลดไว้ {doneHere.count} ตอน · {formatBytes(doneHere.bytes)}</span>}
              </>
            )}
          </div>
        )}

        {seasonOf?.compilation && (
          <p className="note">ภาคนี้ {d.channel} ลงเป็นคลิปเดียวยาว — แอปจำนาทีที่ดูไว้ให้ แต่ไม่มีตารางตอน / ไม่ข้าม OP เอง</p>
        )}

        {offOnly && shown.length === 0 && (
          <p className="note">ยังไม่มีตอนที่โหลดไว้ในช่วงนี้ · กดปุ่ม "เฉพาะที่โหลดไว้" เพื่อดูทุกตอน</p>
        )}

        <div className="eps" ref={gridRef} role="group" aria-label="รายการตอน" onKeyDown={onGridKey}>
          {shown.map((e, i) => {
            const isCur = e.ep === curEp
            const seen = watched.has(e.ep) && !isCur
            const isNew = !d.youtube && !d.fourhd && !d.fairy && !d.hdr && e.ep === lastEp && !watched.has(e.ep) && !isCur
            const st = statusOf(e.ep)
            const mark = markOf(st)
            const num = numOf(e)
            const name = epName(e, e.ep)
            const isDis = selMode && disabled(st)
            const isSel = selMode && selected.has(e.ep)
            const cls = ['ep', seen && 'seen', isCur && 'cur', isNew && 'new', isSel && 'sel', isDis && 'dis'].filter(Boolean).join(' ')
            const state = isCur ? ' · กำลังดู' : seen ? ' · ดูแล้ว' : isNew ? ' · ตอนใหม่' : ''
            return (
              <button
                key={e.ep}
                className={cls}
                data-i={i}
                tabIndex={e.ep === rovingEp ? 0 : -1}
                title={name}
                aria-label={`${name}${state}${markLabel(mark)}${selMode && isSel ? ' · เลือกแล้ว' : ''}`}
                aria-disabled={isDis || undefined}
                aria-pressed={selMode ? isSel : undefined}
                onClick={(ev) => onCellClick(e, ev)}
                onContextMenu={(ev) => {
                  if (!downloadable || selMode) return
                  ev.preventDefault()
                  setFocusEp(e.ep)
                  setCtx({ x: ev.clientX, y: ev.clientY, ep: e, num })
                }}
                onFocus={() => setFocusEp(e.ep)}
              >
                {mark !== 'none' ? <DlBadge mark={mark} percent={st?.percent} /> : null}
                {selMode && !isDis && <span className="ck" aria-hidden="true" />}
                {num}
                {isCur && rec && !rec.done && Number(rec.dur ?? 0) > 0 && (
                  <span className="prog"><i style={{ width: `${progressOf(rec) * 100}%` }} /></span>
                )}
              </button>
            )
          })}
        </div>
        <p className="muted legend">
          ตอนที่ดูแล้วจาง + ขีดใต้ · ตอนปัจจุบันกรอบแดง · จุดแดง = ตอนใหม่ · ใช้ลูกศรเลื่อน แล้วกด Enter เพื่อเล่น
          {downloadable && ' · คลิกขวาที่ตอน = เมนูโหลด / ลบ'}
        </p>
      </div>

      {ctx && <Menu x={ctx.x} y={ctx.y} items={ctxItems(ctx.ep, ctx.num)} header={ctxHeader(ctx.ep, ctx.num)} onClose={closeCtx} />}

      {selMode && (
        <div className="selbar7" role="region" aria-label="โหลดตอนที่เลือก">
          <div>
            <div className="n">{selected.size > 0 ? `เลือกแล้ว ${selected.size} ตอน · ประมาณ ${formatBytes(est)}` : 'ยังไม่ได้เลือกตอน'}</div>
            <div className="m">
              {usage
                ? `ว่างในไดรฟ์ ${drive ? `${drive} ` : ''}${Math.floor(usage.freeDisk / GB)} GB · ใช้ไป ${formatGb(usage.total)} / ${Math.round(usage.cap / GB)} GB`
                : 'กำลังเช็คพื้นที่…'}
            </div>
          </div>
          <div className="bar" aria-hidden="true">
            {usage && usage.cap > 0 && (
              <>
                <i style={{ width: `${Math.min(100, (usage.manual / usage.cap) * 100)}%`, background: 'var(--ok)' }} />
                <i style={{ width: `${Math.min(100, (est / usage.cap) * 100)}%`, background: 'var(--accent)' }} />
                <i style={{ width: `${Math.min(100, (usage.auto / usage.cap) * 100)}%`, background: 'var(--text-3)' }} />
              </>
            )}
          </div>
          <div className="sp" />
          {!okBudget && (
            <button className="btn sm ghost" onClick={() => nav.push({ kind: 'downloads' })}>ไปหน้าที่โหลดไว้</button>
          )}
          <button className="btn sm ghost" onClick={exitSelect}>ยกเลิก <span className="kbd7">Esc</span></button>
          <button className="btn sm" disabled={selected.size === 0 || !okBudget} onClick={() => void startSelected()}>
            <ArrowDownToLine size={16} />{okBudget ? `โหลด ${selected.size} ตอน` : 'พื้นที่ไม่พอ'}
          </button>
        </div>
      )}

      {skipOpen && (
        <SkipDialog slug={d.slug} durationSec={Number(rec?.dur ?? 0)} initial={skip} onClose={() => setSkipOpen(false)} />
      )}
    </div>
  )
}
