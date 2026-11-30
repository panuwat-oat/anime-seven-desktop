import { useState } from 'react'
import { Info, Minus, Plus, Scissors } from 'lucide-react'
import { Dialog } from './Dialog'
import { fmtTime, type Skip } from '../lib/format'

const STEP = 5
const MAX_SKIP = 900
const DEFAULT_DURATION = 1440

/** Port of Android SkipSheet: OP/ED skip times for one series, saved to history (synced). */
export function SkipDialog({ slug, durationSec, initial, onClose }: {
  slug: string
  durationSec: number
  initial: Skip
  onClose: () => void
}) {
  const dur = durationSec > 60 ? durationSec : DEFAULT_DURATION
  const [intro, setIntro] = useState(Math.round(initial.introEnd))
  const [outro, setOutro] = useState(Math.round(initial.outroSkip))

  const introFrac = Math.min(1, Math.max(0, intro / dur))
  const outroFrac = Math.min(1 - introFrac, Math.max(0, outro / dur))

  const save = (i: number, o: number) => {
    void window.a7.history.setSkip(slug, i, o)
    onClose()
  }

  return (
    <Dialog title="เวลาข้าม OP / ED" onClose={onClose} width={560} labelledBy="skip-title">
      <p className="sub-h">ใช้กับทุกตอนของเรื่องนี้ · ซิงก์ไปทุกเครื่อง</p>

      <div className="tline" aria-hidden="true">
        <div className="bar">
          {introFrac > 0 && <i className="op" style={{ width: `${introFrac * 100}%` }} />}
          {outroFrac > 0 && <i className="ed" style={{ width: `${outroFrac * 100}%` }} />}
        </div>
        <span className="lb" style={{ left: 0 }}>0:00</span>
        {intro > 0 && <span className="lb" style={{ left: `clamp(40px, calc(${introFrac * 100}% - 14px), calc(100% - 110px))` }}>{fmtTime(intro)}</span>}
        {outro > 0 && <span className="lb" style={{ left: `clamp(40px, calc(${(1 - outroFrac) * 100}% - 14px), calc(100% - 90px))` }}>{fmtTime(dur - outro)}</span>}
        <span className="lb" style={{ right: 0 }}>{fmtTime(dur)}</span>
      </div>

      <Stepper
        tint="var(--op)"
        title="ข้าม OP ไปที่"
        subtitle="เริ่มเล่นแล้วกระโดดไปเวลานี้เลย"
        value={intro}
        onChange={setIntro}
        autoFocus
      />
      <Stepper
        tint="var(--ed-text)"
        title="ไปตอนถัดไปเมื่อเหลือ"
        subtitle="ข้าม ED + ตัวอย่างตอนหน้า"
        value={outro}
        onChange={setOutro}
      />

      <div className="hintbox">
        <Info size={20} />
        <span>
          ตั้งง่ายกว่า: ตอนดูอยู่ กดคีย์ <b className="op-t">O</b> (OP จบ) / <b className="ed-t">E</b> (ED เริ่ม) ในตัวเล่นตรงจังหวะนั้นพอดี
        </span>
      </div>

      <div className="dlg-acts">
        <button className="btn ghost" onClick={() => save(0, 0)}>ไม่ข้ามเลย</button>
        <button className="btn" style={{ flex: 1.4 }} onClick={() => save(intro, outro)}>บันทึก</button>
      </div>
    </Dialog>
  )
}

function Stepper({ tint, title, subtitle, value, onChange, autoFocus }: {
  tint: string
  title: string
  subtitle: string
  value: number
  onChange: (n: number) => void
  autoFocus?: boolean
}) {
  return (
    <div className="stepper">
      <Scissors size={20} style={{ color: tint }} />
      <div className="tx">
        <b>{title}</b>
        <span>{subtitle}</span>
      </div>
      <div className="pm" role="group" aria-label={title}>
        <button aria-label="ลด 5 วินาที" onClick={() => onChange(Math.max(0, value - STEP))} data-autofocus={autoFocus ? '' : undefined}>
          <Minus size={18} />
        </button>
        <output aria-live="polite">{fmtTime(value)}</output>
        <button aria-label="เพิ่ม 5 วินาที" onClick={() => onChange(Math.min(MAX_SKIP, value + STEP))}>
          <Plus size={18} />
        </button>
      </div>
    </div>
  )
}
