import { useEffect, useRef, useState, useSyncExternalStore, type CSSProperties, type PointerEvent as RPointerEvent } from 'react'
import { Check, CircleCheck, Keyboard, LoaderCircle, RefreshCw, TriangleAlert, X, ArrowLeft } from 'lucide-react'
import { formatTime, seekSegments } from './format'
import { UP_NEXT_MS, type PlayerController, type PlayerEpisode, type UiState } from './controller'
import type { ThumbCue } from './vtt'
import { DlBadge } from '../components/DlBadge'
import { useDl } from '../hooks/downloads'
import { dlKey, markOf } from '../lib/downloads'
import { isYtSlug, ytThumb } from '../lib/entries'
import { getEpThumb, subscribeThumbs, thumbsVersion } from '../lib/thumbs'
import { Pic } from '../components/Common'

const clamp01 = (v: number) => Math.min(1, Math.max(0, v))

// ------------------------------------------------------------------ timeline

export interface TimelineProps {
  pos: number
  dur: number
  buffered: number
  introStart?: number
  introEnd: number
  outroSkip: number
  previewAt?: (t: number) => ThumbCue | null
  onSeek: (sec: number) => void
  onDragChange?: (dragging: boolean) => void
  /** Thin variant (mini window): no hover preview, shorter hit area. */
  thin?: boolean
  label: string
}

export function Timeline(p: TimelineProps) {
  const ref = useRef<HTMLDivElement>(null)
  const [hover, setHover] = useState<number | null>(null)
  const [drag, setDrag] = useState<number | null>(null)
  const [width, setWidth] = useState(0)

  const fracOf = (e: { clientX: number }) => {
    const r = ref.current!.getBoundingClientRect()
    setWidth(r.width)
    return clamp01((e.clientX - r.left) / r.width)
  }

  const down = (e: RPointerEvent) => {
    if (!(p.dur > 0)) return
    e.currentTarget.setPointerCapture(e.pointerId)
    const f = fracOf(e)
    setDrag(f)
    setHover(f)
    p.onDragChange?.(true)
  }
  const move = (e: RPointerEvent) => {
    const f = fracOf(e)
    setHover(f)
    if (drag != null) setDrag(f)
  }
  const up = (e: RPointerEvent) => {
    if (drag == null) return
    const f = fracOf(e)
    setDrag(null)
    p.onDragChange?.(false)
    p.onSeek(f * p.dur)
  }

  const shown = drag ?? (p.dur > 0 ? clamp01(p.pos / p.dur) : 0)
  const seg = seekSegments(p.dur, p.introEnd, p.outroSkip, p.introStart ?? 0)
  const hoverT = hover != null ? hover * p.dur : 0
  const cue = hover != null && !p.thin && p.previewAt ? p.previewAt(hoverT) : null
  const tipLeft = hover != null ? Math.min(Math.max(hover * width, 88), Math.max(88, width - 88)) : 0

  return (
    <div
      ref={ref}
      className={'tl' + (p.thin ? ' thin' : '') + (drag != null ? ' dragging' : '')}
      role="slider"
      tabIndex={0}
      aria-label={p.label}
      aria-valuemin={0}
      aria-valuemax={Math.floor(p.dur)}
      aria-valuenow={Math.floor(drag != null ? drag * p.dur : p.pos)}
      aria-valuetext={`${formatTime(p.pos)} จาก ${formatTime(p.dur)}`}
      onPointerDown={down}
      onPointerMove={move}
      onPointerUp={up}
      onPointerCancel={() => {
        setDrag(null)
        p.onDragChange?.(false)
      }}
      onPointerLeave={() => setHover(null)}
    >
      <div className="track" />
      <div className="buf" style={{ width: `${p.dur > 0 ? clamp01(p.buffered / p.dur) * 100 : 0}%` }} />
      <div className="done" style={{ width: `${shown * 100}%` }} />
      {seg.op && <div className="seg op" style={{ left: 0, width: `${seg.op.end * 100}%` }} />}
      {seg.ed && <div className="seg ed" style={{ left: `${seg.ed.start * 100}%`, width: `${(seg.ed.end - seg.ed.start) * 100}%` }} />}
      <div className="knob" style={{ left: `${shown * 100}%` }} />
      {hover != null && p.dur > 0 && !p.thin && (
        <div className="tip" style={{ left: tipLeft }}>
          {cue && <Thumb cue={cue} />}
          <span>{formatTime(drag != null ? drag * p.dur : hoverT)}</span>
        </div>
      )}
    </div>
  )
}

/** Sprite-sheet thumbnail scaled into a 160x90 box. */
function Thumb({ cue }: { cue: ThumbCue }) {
  const sx = 160 / cue.w
  const sy = 90 / cue.h
  const inner: CSSProperties = {
    width: cue.w,
    height: cue.h,
    backgroundImage: `url("${cue.url}")`,
    backgroundPosition: `-${cue.x}px -${cue.y}px`,
    backgroundRepeat: 'no-repeat',
    transform: `scale(${sx}, ${sy})`,
    transformOrigin: '0 0'
  }
  return (
    <i className="thumb">
      <b style={inner} />
    </i>
  )
}

// ------------------------------------------------------------------ episode panel

/** 16:9 picture of an episode row: the playing one uses the poster of the stream, YouTube its own thumbnail, others the saved poster. */
export function rowThumb(slug: string | undefined, e: PlayerEpisode, current: boolean, poster: string | null): string | undefined {
  if (slug && isYtSlug(slug)) return ytThumb(e.url, 'mqdefault')
  if (current && poster) return poster
  return e.thumb ?? (slug ? getEpThumb(slug, e.ep) : undefined)
}

export function EpisodeColumn({ ui, episodes, slug, seriesPoster, onPick, onClose, onAutoNext }: {
  ui: UiState
  episodes: PlayerEpisode[]
  slug?: string
  seriesPoster?: string
  onPick: (ep: number) => void
  onClose: () => void
  onAutoNext: (on: boolean) => void
}) {
  const dl = useDl()
  useSyncExternalStore(subscribeThumbs, thumbsVersion)
  const sorted = [...episodes].sort((a, b) => a.ep - b.ep)
  const listRef = useRef<HTMLDivElement>(null)
  const curRef = useRef<HTMLButtonElement>(null)
  // bring the playing episode into view inside the list only (scrollIntoView would also move the page in theater mode)
  useEffect(() => {
    const list = listRef.current
    const cur = curRef.current
    if (list && cur) list.scrollTop = Math.max(0, cur.offsetTop - (list.clientHeight - cur.offsetHeight) / 2)
  }, [ui.ep])

  return (
    <aside className="panel" aria-label="ตอนถัดไป">
      <div className="h">
        <b>ตอนถัดไป</b>
        <span className="hr">
          <button className="autonext" role="switch" aria-checked={ui.autoNext} onClick={() => onAutoNext(!ui.autoNext)} title="เล่นตอนถัดไปเองเมื่อจบ">
            <span>เล่นต่ออัตโนมัติ</span>
            <i className="tg" aria-hidden="true" />
          </button>
          <button className="ib sm" onClick={onClose} aria-label="ซ่อนรายการตอน" title="ซ่อนรายการตอน (L)">
            <X size={16} />
          </button>
        </span>
      </div>
      <div className="list" ref={listRef}>
        {sorted.map((e) => {
          const cur = e.ep === ui.ep
          const seen = ui.watched.includes(e.ep)
          const progress = cur && ui.dur > 0 ? ui.pos / ui.dur : seen ? 1 : 0
          const sub = cur
            ? 'กำลังเล่น'
            : seen ? 'ดูแล้ว'
            : ui.prefetchedEp === e.ep ? 'เตรียมลิงก์ไว้แล้ว'
            : e.ep === ui.curRec?.ep && (ui.curRec?.pos ?? 0) > 0 ? `ดูค้างที่ ${formatTime(ui.curRec?.pos ?? 0)}`
            : e.compilation ? 'คลิปรวม' : 'ยังไม่ดู'
          const st = slug ? dl[dlKey(slug, e.ep)] : undefined
          const mark = markOf(st)
          const saved = mark === 'autoDone' || mark === 'manualDone'
          return (
            <button
              key={e.ep}
              ref={cur ? curRef : undefined}
              className={'eprow' + (cur ? ' cur' : '') + (seen && !cur ? ' seen' : '')}
              aria-current={cur ? 'true' : undefined}
              onClick={() => (cur ? undefined : onPick(e.ep))}
            >
              <span className="th">
                <Pic src={rowThumb(slug, e, cur, ui.poster)} fallback={seriesPoster} />
                {mark !== 'none' && !saved && <DlBadge mark={mark} percent={st?.percent} />}
                {cur && ui.dur > 0 && <span className="dur">{formatTime(ui.dur)}</span>}
                {progress > 0 && <span className="prog"><i style={{ width: `${progress * 100}%` }} /></span>}
              </span>
              <span className="tx">
                <b>{e.label || `ตอน ${e.ep}`}</b>
                <span className={cur ? 'now' : ''}>{sub}</span>
                {saved && <span className="dlok"><CircleCheck size={12} />โหลดไว้แล้ว</span>}
              </span>
            </button>
          )
        })}
      </div>
    </aside>
  )
}

// ------------------------------------------------------------------ next-episode countdown

export function NextCard({ ui, episodes, ctl, onAct }: { ui: UiState; episodes: PlayerEpisode[]; ctl: PlayerController; onAct?: () => void }) {
  const up = ui.upNext
  if (!up) return null
  const e = episodes.find((x) => x.ep === up.ep)
  const left = Math.max(1, Math.ceil((1 - up.progress) * (UP_NEXT_MS / 1000)))
  if (up.manual) {
    return (
      <div className="nextcard" role="alertdialog" aria-label="ตอนถัดไป">
        <div className="th" style={e?.thumb ? { backgroundImage: `url("${e.thumb}")` } : undefined} />
        <div className="tx">
          <small>ถึงช่วง ED แล้ว</small>
          <b>ตอนที่ {up.ep}</b>
          <span>ข้าม ED + ตัวอย่างตอนหน้า</span>
          <div className="a">
            <button className="btn sm ghost" onClick={() => ctl.cancelUpNext()}>ดูต่อ</button>
            <button className="btn sm" autoFocus onClick={() => { onAct?.(); ctl.playUpNextNow() }}>ตอนถัดไป</button>
          </div>
        </div>
      </div>
    )
  }
  return (
    <div className="nextcard" role="alertdialog" aria-label="ตอนถัดไป">
      <div className="th" style={e?.thumb ? { backgroundImage: `url("${e.thumb}")` } : undefined}>
        <div className="ring" aria-hidden="true">{left}</div>
      </div>
      <div className="tx">
        <small>ตอนถัดไปใน {left} วิ</small>
        <b>{e?.label || `ตอนที่ ${up.ep}`}</b>
        <span>ข้าม ED + ตัวอย่างตอนหน้า{ui.introEnd > 0 ? ` · เล่นที่ ${formatTime(ui.introEnd)}` : ''}</span>
        <div className="a">
          <button className="btn sm fillbtn soft" autoFocus onClick={() => { onAct?.(); ctl.playUpNextNow() }}>
            <i className="fill" style={{ ['--d' as string]: `${UP_NEXT_MS / 1000}s` }} />
            <span className="lbl2">เล่นเลย</span>
          </button>
          <button className="btn sm ghost" onClick={() => ctl.cancelUpNext()}>ดูเครดิต</button>
        </div>
      </div>
    </div>
  )
}

// ------------------------------------------------------------------ loading / error

export function LoadingView({ ui, youtube, onBack }: { ui: UiState; youtube: boolean; onBack: () => void }) {
  const steps = [
    'เปิดหน้าตอน',
    youtube ? 'เตรียมตัวเล่น YouTube' : 'หาลิงก์วิดีโอ',
    ui.startLabel || 'เริ่มเล่น'
  ]
  return (
    <div className="state-view" role="status" aria-live="polite">
      <button className="ib back" onClick={onBack} aria-label="กลับ"><ArrowLeft size={20} /></button>
      <div className="state-card">
        <b className="state-title">กำลังเตรียมตอนที่ {ui.ep}</b>
        <ul className="steps">
          {steps.map((t, i) => {
            const done = i < ui.loadStep
            const cur = i === ui.loadStep
            return (
              <li key={i} className={done ? 'done' : cur ? 'cur' : ''}>
                <span className="mark">
                  {done ? <Check size={16} /> : cur ? <LoaderCircle size={16} className="spin" /> : <i />}
                </span>
                {t}
              </li>
            )
          })}
        </ul>
      </div>
    </div>
  )
}

export function ErrorView({ ui, onRetry, onBack }: { ui: UiState; onRetry: () => void; onBack: () => void }) {
  return (
    <div className="state-view" role="alert">
      <button className="ib back" onClick={onBack} aria-label="กลับ"><ArrowLeft size={20} /></button>
      <div className="state-card">
        <TriangleAlert size={32} className="err-i" />
        <b className="state-title">เล่นตอนนี้ไม่ได้</b>
        <p className="state-msg">{ui.errorText}</p>
        <div className="a">
          <button className="btn" onClick={onRetry} autoFocus><RefreshCw size={16} />ลองอีกครั้ง</button>
          <button className="btn ghost" onClick={onBack}>กลับ</button>
        </div>
      </div>
    </div>
  )
}

// ------------------------------------------------------------------ shortcuts dialog (mockup screen 6)

const KEYS: Array<[string, string[]]> = [
  ['เล่น / หยุด', ['Space']],
  ['ถอย / เดินหน้า 10 วิ', ['←', '→']],
  ['ช้าลง / เร็วขึ้น ทีละขั้น', ['S', 'D']],
  ['ข้าม OP (ตอนปุ่มขึ้น)', ['Enter']],
  ['เสียง เบา / ดัง', ['↓', '↑']],
  ['ตอนถัดไป', ['N']],
  ['ปิดเสียง', ['M']],
  ['ตอนก่อนหน้า', ['P']],
  ['ช้าลง / เร็วขึ้น 0.25×', ['[', ']']],
  ['เต็มจอ', ['F']],
  ['ตั้งจุด OP จบ / ED เริ่ม', ['O', 'E']],
  ['หน้าต่างเล็กลอยบนสุด', ['I']],
  ['เปิด/ปิดรายการตอน', ['L']],
  ['โหมดโรงหนัง', ['T']],
  ['กลับต้นตอน', ['B']],
  ['ค้นหาเรื่อง', ['Ctrl', 'K']]
]

export function ShortcutsDialog({ onClose }: { onClose: () => void }) {
  const closeRef = useRef<HTMLButtonElement>(null)
  useEffect(() => closeRef.current?.focus(), [])
  return (
    <div className="modal-bg" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal" role="dialog" aria-modal="true" aria-label="คีย์ลัด">
        <div className="h">
          <b><Keyboard size={18} style={{ verticalAlign: '-3px', marginRight: 8 }} />คีย์ลัด</b>
          <button ref={closeRef} className="ib" onClick={onClose} aria-label="ปิด"><X size={20} /></button>
        </div>
        <div className="keys">
          {KEYS.map(([label, keys]) => (
            <div key={label}>
              <span>{label}</span>
              <span>{keys.map((k) => <span key={k} className="kbd">{k}</span>)}</span>
            </div>
          ))}
        </div>
      </div>
    </div>
  )
}

