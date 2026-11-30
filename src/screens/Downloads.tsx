import { useEffect, useState } from 'react'
import { ArrowDownToLine, EllipsisVertical, FolderOpen, Gauge, Pause, Play, RotateCw, Trash2, Tv, X } from 'lucide-react'
import type { DlMoveProgress, DlSettings } from '../shared-types'
import { useNav, type FlashFn } from '../hooks/nav'
import { useDl, useDlUsage } from '../hooks/downloads'
import {
  GB, activeList, driveOf, formatBytes, formatGb, formatSpeed, heldBySeries, heldLine, parseDlKey, perEpEstimate, totalOf, type SeriesHeld
} from '../lib/downloads'
import { errorText } from '../lib/format'
import { getEpThumb } from '../lib/thumbs'
import { Dialog } from '../components/Dialog'
import { Menu } from '../components/Menu'
import { Pic } from '../components/Common'

const CAPS = [25, 50, 100]

/** "ที่โหลดไว้": storage, running downloads, what is kept per series, and the download settings. */
export function DownloadsScreen({ flash }: { flash: FlashFn }) {
  const nav = useNav()
  const dl = useDl()
  const usage = useDlUsage()
  const [cfg, setCfg] = useState<DlSettings | null>(null)
  const [confirm, setConfirm] = useState<SeriesHeld | null>(null)
  const [moveTo, setMoveTo] = useState<string | null>(null)
  const [moving, setMoving] = useState<DlMoveProgress | null>(null)
  const [more, setMore] = useState<{ x: number; y: number; s: SeriesHeld } | null>(null)

  useEffect(() => {
    let live = true
    window.a7.dl.settings().then((s) => live && setCfg(s)).catch(() => undefined)
    const off = window.a7.dl.onMove((p) => {
      if (!live) return
      setMoving(p.finished ? null : p)
      if (p.finished) void window.a7.dl.settings().then((s) => live && setCfg(s))
    })
    return () => {
      live = false
      off()
    }
  }, [])

  const active = activeList(dl)
  const held = heldBySeries(dl)
  const cap = usage?.cap ?? (cfg ? cfg.capGb * GB : 0)
  const pct = (n: number) => (cap > 0 ? Math.min(100, (n / cap) * 100) : 0)
  const drive = driveOf(cfg?.dir ?? '')
  /** Picture of a downloaded series: the saved poster of its newest finished episode that has one. */
  const heldThumb = (slug: string): string | undefined => {
    const eps = Object.keys(dl).map((k) => parseDlKey(k)).filter((x): x is { slug: string; ep: number } => !!x && x.slug === slug && dl[`${slug}#${x.ep}`]?.state === 'done')
    for (const e of eps.sort((a, b) => b.ep - a.ep)) {
      const t = getEpThumb(slug, e.ep)
      if (t) return t
    }
    return undefined
  }

  const setCfgPart = (p: Partial<Pick<DlSettings, 'autoPrefetch' | 'capGb'>>) => {
    setCfg((c) => (c ? { ...c, ...p } : c))
    window.a7.dl.setSettings(p).then(setCfg).catch(() => undefined)
  }

  const changeDir = async () => {
    try {
      const picked = await window.a7.dl.pickDir()
      if (picked && picked !== cfg?.dir) setMoveTo(picked)
    } catch (e) {
      flash(errorText(e), { title: 'เลือกโฟลเดอร์ไม่ได้' })
    }
  }

  const runMove = async (to: string) => {
    setMoveTo(null)
    setMoving({ done: 0, total: 0, finished: false })
    try {
      await window.a7.dl.moveDir(to)
      flash('ไฟล์ที่โหลดไว้ย้ายไปโฟลเดอร์ใหม่แล้ว', { title: 'ย้ายเสร็จแล้ว', tone: 'info' })
    } catch (e) {
      flash((e as { message?: string })?.message ?? errorText(e), { title: 'ย้ายไฟล์ไม่สำเร็จ' })
    } finally {
      setMoving(null)
      void window.a7.dl.settings().then(setCfg).catch(() => undefined)
    }
  }

  return (
    <div className="dl7">
      <h1>ที่โหลดไว้</h1>

      <div className="stor">
        <div className="top">
          <b>{formatGb(usage?.total ?? 0)}</b>
          <span>
            จากเพดาน {cfg?.capGb ?? Math.round(cap / GB)} GB
            {usage && ` · ว่างในไดรฟ์ ${drive ? `${drive} ` : ''}${Math.floor(usage.freeDisk / GB)} GB`}
          </span>
          <button className="btn sm ghost" onClick={() => void window.a7.dl.openFolder().catch((e) => flash(errorText(e), { title: 'เปิดโฟลเดอร์ไม่ได้' }))}>
            <FolderOpen size={16} />เปิดโฟลเดอร์
          </button>
        </div>
        <div className="bar" role="img" aria-label={`ใช้ไป ${formatGb(usage?.total ?? 0)} จากเพดาน ${cfg?.capGb ?? 0} GB`}>
          <i style={{ width: `${pct(usage?.manual ?? 0)}%`, background: 'var(--ok)' }} />
          <i style={{ width: `${pct(usage?.auto ?? 0)}%`, background: 'var(--text-3)' }} />
        </div>
        <div className="leg7">
          <span><i style={{ background: 'var(--ok)' }} />เลือกเอง {formatGb(usage?.manual ?? 0)}</span>
          <span><i style={{ background: 'var(--text-3)' }} />โหลดอัตโนมัติ {formatGb(usage?.auto ?? 0)}</span>
        </div>
      </div>

      {active.length > 0 && (
        <div className="grp">
          <h4>กำลังโหลด · {active.length}</h4>
          <div className="box">
            {active.map(({ key, st }) => {
              const p = parseDlKey(key)
              const title = `${st.seriesTitle || p?.slug || key} · ตอน ${p?.ep ?? ''}`
              const total = totalOf(st, perEpEstimate(p?.slug ?? '', dl))
              const sub =
                st.state === 'downloading'
                  ? `${formatBytes(st.bytes)} / ${formatBytes(total)} · ${Math.round(st.percent)}%${st.speed > 0 ? ` · ${formatSpeed(st.speed)}` : ''}`
                  : st.state === 'queued'
                    ? 'รอคิว'
                    : st.state === 'paused'
                      ? `หยุดชั่วคราว · ${Math.round(st.percent)}%`
                      : st.error || 'โหลดไม่สำเร็จ'
              return (
                <div className="row7" key={key}>
                  <span className="th"><Pic src={p ? getEpThumb(p.slug, p.ep) : undefined} fallback={st.poster || undefined} /></span>
                  <div className="tx">
                    <b>{title}</b>
                    <span className={st.state === 'failed' ? 'bad' : undefined}>{sub}</span>
                    {(st.state === 'downloading' || st.state === 'paused') && (
                      <div className="pb"><i style={{ width: `${Math.max(2, Math.min(100, st.percent))}%` }} /></div>
                    )}
                  </div>
                  {(st.state === 'downloading' || st.state === 'queued') && (
                    <button className="ib" aria-label="หยุดชั่วคราว" title="หยุดชั่วคราว" onClick={() => void window.a7.dl.pause(key)}>
                      <Pause size={16} fill="currentColor" strokeWidth={0} />
                    </button>
                  )}
                  {st.state === 'paused' && (
                    <button className="ib" aria-label="โหลดต่อ" title="โหลดต่อ" onClick={() => void window.a7.dl.resume(key)}>
                      <Play size={16} fill="currentColor" strokeWidth={0} />
                    </button>
                  )}
                  {st.state === 'failed' && (
                    <button className="ib" aria-label="ลองใหม่" title="ลองใหม่" onClick={() => void window.a7.dl.retry(key)}>
                      <RotateCw size={16} />
                    </button>
                  )}
                  <button className="ib" aria-label="ยกเลิกการโหลด" title="ยกเลิกการโหลด" onClick={() => void window.a7.dl.cancel(key)}>
                    <X size={16} />
                  </button>
                </div>
              )
            })}
          </div>
        </div>
      )}

      <div className="grp">
        <h4>เก็บไว้</h4>
        <div className="box">
          {held.length === 0 ? (
            <div className="it"><div className="tx"><span>ยังไม่มีตอนที่โหลดไว้ · เปิดหน้าเรื่องแล้วกด "เลือกตอนโหลด" หรือคลิกขวาที่ตอน</span></div></div>
          ) : (
            held.map((s) => (
              <div className="row7" key={s.slug}>
                <button
                  className="row7-main"
                  disabled={!s.seriesId}
                  onClick={() => s.seriesId && nav.push({ kind: 'series', id: s.seriesId })}
                  aria-label={`${s.title || s.slug} · ${heldLine(s)}`}
                >
                  <span className="th">
                    <Pic src={heldThumb(s.slug)} fallback={s.poster || undefined} />
                    <span className="dur">{s.count} ตอน</span>
                  </span>
                  <div className="tx">
                    <b>{s.title || s.slug}</b>
                    <span>{heldLine(s)}</span>
                  </div>
                </button>
                <button
                  className="ib"
                  aria-haspopup="menu"
                  aria-label={`เมนูของ ${s.title || s.slug}`}
                  title="เมนู"
                  onClick={(ev) => {
                    const r = ev.currentTarget.getBoundingClientRect()
                    setMore({ x: r.right, y: r.bottom + 4, s })
                  }}
                >
                  <EllipsisVertical size={18} />
                </button>
              </div>
            ))
          )}
        </div>
      </div>

      <div className="grp">
        <h4>ตั้งค่า</h4>
        <div className="box">
          <div className="it">
            <div className="ic"><ArrowDownToLine size={20} /></div>
            <div className="tx"><b id="dl-auto">โหลดล่วงหน้าอัตโนมัติ</b><span>ตอนถัดไป 3 ตอนของเรื่องที่ดูช่วงนี้</span></div>
            <button
              role="switch"
              aria-checked={cfg?.autoPrefetch ?? true}
              aria-labelledby="dl-auto"
              className={`sw${cfg?.autoPrefetch ?? true ? ' on' : ''}`}
              onClick={() => setCfgPart({ autoPrefetch: !(cfg?.autoPrefetch ?? true) })}
            />
          </div>
          <div className="it">
            <div className="ic"><FolderOpen size={20} /></div>
            <div className="tx">
              <b>ที่เก็บไฟล์</b>
              <span className="path">
                {moving ? `กำลังย้ายไฟล์… ${moving.total > 0 ? `${moving.done} / ${moving.total}` : ''}` : cfg?.dir ?? ''}
              </span>
              {moving && moving.total > 0 && <div className="pb"><i style={{ width: `${(moving.done / moving.total) * 100}%` }} /></div>}
            </div>
            <button className="btn sm sec" disabled={!!moving} onClick={() => void changeDir()}>เปลี่ยน…</button>
          </div>
          <div className="it">
            <div className="ic"><Gauge size={20} /></div>
            <div className="tx"><b id="dl-cap">เพดานพื้นที่</b><span>เต็มแล้วลบตอนที่โหลดอัตโนมัติก่อน</span></div>
            <div className="seg" role="radiogroup" aria-labelledby="dl-cap">
              {CAPS.map((c) => (
                <button key={c} role="radio" aria-checked={cfg?.capGb === c} className={cfg?.capGb === c ? 'on' : ''} onClick={() => setCfgPart({ capGb: c })}>
                  {c}{c === CAPS[CAPS.length - 1] ? ' GB' : ''}
                </button>
              ))}
            </div>
          </div>
        </div>
      </div>

      {more && (
        <Menu
          x={more.x}
          y={more.y}
          align="right"
          onClose={() => setMore(null)}
          items={[
            ...(more.s.seriesId ? [{ label: 'ไปหน้าเรื่อง', icon: <Tv size={16} />, onSelect: () => nav.push({ kind: 'series', id: more.s.seriesId! }) }] : []),
            { label: 'ลบทุกตอนของเรื่องนี้', icon: <Trash2 size={16} />, danger: true, sep: !!more.s.seriesId, onSelect: () => setConfirm(more.s) }
          ]}
        />
      )}

      {confirm && (
        <Dialog title="ลบที่โหลดไว้ทั้งเรื่อง?" onClose={() => setConfirm(null)} width={460} labelledBy="dl-del-title">
          <p className="sub-h lh">
            {confirm.title || confirm.slug} · {confirm.count} ตอน · {formatBytes(confirm.bytes)} จะถูกลบออกจากเครื่อง
            (ประวัติการดูยังอยู่ ตอนที่กำลังโหลดอยู่ไม่ถูกลบ)
          </p>
          <div className="dlg-acts">
            <button className="btn ghost" onClick={() => setConfirm(null)} data-autofocus>ยกเลิก</button>
            <button
              className="btn danger-fill"
              onClick={() => {
                const slug = confirm.slug
                setConfirm(null)
                void window.a7.dl.removeSeries(slug)
              }}
            >
              ลบทั้งหมด
            </button>
          </div>
        </Dialog>
      )}

      {moveTo && (
        <Dialog title="ย้ายที่เก็บไฟล์?" onClose={() => setMoveTo(null)} width={500} labelledBy="dl-move-title">
          <p className="sub-h lh">
            ไฟล์ที่โหลดไว้ทั้งหมดจะถูกย้ายไป <b className="path">{moveTo}</b> ระหว่างย้ายการโหลดจะหยุดชั่วคราว
          </p>
          <div className="dlg-acts">
            <button className="btn ghost" onClick={() => setMoveTo(null)} data-autofocus>ยกเลิก</button>
            <button className="btn" onClick={() => void runMove(moveTo)}>ย้ายไฟล์</button>
          </div>
        </Dialog>
      )}
    </div>
  )
}
