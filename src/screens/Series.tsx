import { useMemo, useRef, useState } from 'react'
import { Check, CircleCheck, Gauge, Play, Scissors, SkipForward, Trash2 } from 'lucide-react'
import type { Episode, SeriesDetail } from '../shared-types'
import { useAppData } from '../hooks/appData'
import { useNav } from '../hooks/nav'
import { errorText, fmtTime, skipFor } from '../lib/format'
import { epName, progressOf, resumeTarget } from '../lib/resume'
import { useSeries } from '../lib/seriesCache'
import { ytThumb } from '../lib/entries'
import { usePrefetched } from '../lib/prefetch'
import { ErrorBox, PosterImg } from '../components/Common'
import { SkipDialog } from '../components/SkipDialog'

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

export function SeriesScreen({ id, flash }: { id: number; flash: (msg: string) => void }) {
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
      <div className="left"><div className="po sk" /><div className="sk-line" style={{ height: 44, borderRadius: 22 }} /></div>
      <div className="right">
        <div className="sk-line" style={{ width: '60%', height: 34 }} />
        <div className="sk-line" style={{ width: '40%', height: 30 }} />
        <div className="sk-line" style={{ width: '80%', height: 60 }} />
        <div className="eps">{Array.from({ length: 20 }, (_, i) => <div key={i} className="ep sk" />)}</div>
      </div>
    </div>
  )
}

function SeriesBody({ detail: d, flash }: { detail: SeriesDetail; flash: (msg: string) => void }) {
  const nav = useNav()
  const { history, settings } = useAppData()
  const prefetched = usePrefetched()
  const rec = history[d.slug] && !history[d.slug].deleted ? history[d.slug] : undefined
  const [skipOpen, setSkipOpen] = useState(false)
  const [tabPick, setTabPick] = useState<number | null>(null)
  const [focusEp, setFocusEp] = useState<number | null>(null)
  const gridRef = useRef<HTMLDivElement>(null)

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

  const play = (e: Episode) => {
    if (!d.youtube && !d.fourhd && !d.fairy && !e.playId) {
      flash('ตอนนี้ยังไม่มีลิงก์ให้เล่น')
      return
    }
    const start = rec && !rec.done && Number(rec.ep) === e.ep ? Number(rec.pos ?? 0) : 0
    nav.onPlay({ seriesId: d.id, slug: d.slug, ep: e.ep, playId: e.playId, startPos: start })
  }

  const resume = () => {
    const e = d.episodes.find((x) => x.ep === resumeEp)
    if (!e) return
    const start = t && !t.next ? t.startPos : 0
    nav.onPlay({ seriesId: d.id, slug: d.slug, ep: e.ep, playId: e.playId, startPos: start })
  }

  const rovingEp = focusEp !== null && tab.eps.some((e) => e.ep === focusEp)
    ? focusEp
    : tab.eps.find((e) => e.ep === resumeEp)?.ep ?? tab.eps[0]?.ep

  const onGridKey = (ev: React.KeyboardEvent) => {
    const keys: Record<string, number> = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -10, ArrowDown: 10 }
    const target = ev.target as HTMLElement
    const idx = Number(target.dataset.i)
    if (Number.isNaN(idx)) return
    let next = idx
    if (ev.key in keys) next = idx + keys[ev.key]
    else if (ev.key === 'Home') next = 0
    else if (ev.key === 'End') next = tab.eps.length - 1
    else return
    ev.preventDefault()
    next = Math.max(0, Math.min(tab.eps.length - 1, next))
    setFocusEp(tab.eps[next].ep)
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

  return (
    <div className="series">
      <div className="left">
        <div className="po"><PosterImg src={d.posterUrl || (d.youtube ? ytThumb(d.episodes[0]?.url) : undefined)} alt={d.title} /></div>
        <button className="btn" onClick={resume} disabled={d.episodes.length === 0}>
          <Play size={16} fill="currentColor" strokeWidth={0} />
          {rec
            ? `ดูต่อ ${resumeName}${t && !t.next && t.startPos > 0 ? ` · ${fmtTime(t.startPos)}` : ''}`
            : `เริ่มดู ${resumeName}`}
        </button>
        {rec && (
          <button className="btn ghost sm" onClick={() => void window.a7.history.remove(d.slug)}>
            <Trash2 size={16} />ลบจากประวัติ
          </button>
        )}
      </div>

      <div className="right">
        <h1>{d.title}</h1>
        <div className="row">
          {d.youtube ? (
            <>
              <span className="chip">พากย์ไทย</span>
              <span className="chip">{d.seasons.length} ภาค</span>
              <span className="chip">{d.channel}</span>
            </>
          ) : d.fairy ? (
            <>
              <span className="chip">พากย์ไทย</span>
              <span className="chip">จาก FairyAnime</span>
            </>
          ) : d.fourhd ? (
            <>
              <span className="chip">พากย์ไทย</span>
              <span className="chip">{d.seasons.length} ซีซั่น</span>
              <span className="chip">จาก 4hd.me</span>
            </>
          ) : (
            <>
              {(d.dub || d.sub) && <span className="chip">{d.dub ? 'พากย์ไทย' : 'ซับไทย'}</span>}
              <span className="chip">{d.finished ? 'จบแล้ว' : 'ยังไม่จบ'}</span>
            </>
          )}
          {d.episodes.length > 0 && <span className="chip">{d.episodes.length} ตอน</span>}
          {watched.size > 0 && <span className="chip ok"><Check size={16} />ดูแล้ว {watched.size} ตอน</span>}
        </div>
        {d.description && <p className="desc">{d.description}</p>}
        <div className="row">
          <button className="chip op btn-chip" onClick={() => setSkipOpen(true)} aria-label={`${opLabel} · แก้เวลาข้าม`}>
            <Scissors size={16} />{opLabel}
          </button>
          <button className="chip ed btn-chip" onClick={() => setSkipOpen(true)} aria-label={`${edLabel} · แก้เวลาข้าม`}>
            <SkipForward size={16} />{edLabel}
          </button>
          <span className="chip" title="ความเร็วเริ่มต้น"><Gauge size={16} />{settings.rate}×</span>
        </div>

        {tabs.length > 1 && (
          <div className="tabs" role="tablist" aria-label={d.youtube ? 'ภาค' : d.fourhd ? 'ซีซั่น' : 'ช่วงตอน'} onKeyDown={onTabKey}>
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

        {seasonOf?.compilation && (
          <p className="note">ภาคนี้ {d.channel} ลงเป็นคลิปเดียวยาว — แอปจำนาทีที่ดูไว้ให้ แต่ไม่มีตารางตอน / ไม่ข้าม OP เอง ใช้ปุ่ม +85 วิ แทน</p>
        )}

        <div className="eps" ref={gridRef} role="group" aria-label="รายการตอน" onKeyDown={onGridKey}>
          {tab.eps.map((e, i) => {
            const isCur = e.ep === curEp
            const seen = watched.has(e.ep) && !isCur
            const isNew = !d.youtube && !d.fourhd && !d.fairy && e.ep === lastEp && !watched.has(e.ep) && !isCur
            const dl = !!e.playId && prefetched.has(e.playId)
            const num = d.youtube || d.fourhd ? i + 1 : e.ep
            const name = epName(e, e.ep)
            const cls = ['ep', seen && 'seen', isCur && 'cur', isNew && 'new', dl && 'dl'].filter(Boolean).join(' ')
            const state = isCur ? ' · กำลังดู' : seen ? ' · ดูแล้ว' : isNew ? ' · ตอนใหม่' : dl ? ' · พร้อมเล่น' : ''
            return (
              <button
                key={e.ep}
                className={cls}
                data-i={i}
                tabIndex={e.ep === rovingEp ? 0 : -1}
                title={name}
                aria-label={`${name}${state}`}
                onClick={() => play(e)}
                onFocus={() => setFocusEp(e.ep)}
              >
                {dl && <span className="d"><CircleCheck size={14} /></span>}
                {num}
                {isCur && rec && !rec.done && Number(rec.dur ?? 0) > 0 && (
                  <span className="prog"><i style={{ width: `${progressOf(rec) * 100}%` }} /></span>
                )}
              </button>
            )
          })}
        </div>
        <p className="muted legend">
          ตอนที่ดูแล้วจาง + ขีดใต้ · ตอนปัจจุบันกรอบแดง · จุดแดง = ตอนใหม่ · ติ๊กเขียว = เตรียมลิงก์ไว้แล้ว เปิดได้ทันที · ใช้ลูกศรเลื่อน แล้วกด Enter เพื่อเล่น
        </p>
      </div>

      {skipOpen && (
        <SkipDialog slug={d.slug} durationSec={Number(rec?.dur ?? 0)} initial={skip} onClose={() => setSkipOpen(false)} />
      )}
    </div>
  )
}
