import { useEffect, useState } from 'react'
import { Cloud, CloudOff, House, Play, RefreshCw, Search, SlidersHorizontal } from 'lucide-react'
import type { SyncState, UpdateState } from '../shared-types'
import { agoText } from '../lib/format'
import type { View } from '../hooks/nav'

export function Sidebar({ view, sync, update, seriesCount, onGo, onSearch }: {
  view: View
  sync: SyncState
  update: UpdateState
  seriesCount: number
  onGo: (v: View) => void
  onSearch: () => void
}) {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 30000)
    return () => clearInterval(t)
  }, [])

  const settingsDot = update.kind === 'Ready' || update.kind === 'Available' || sync.kind === 'Error'
  const homeActive = view.kind === 'home' || view.kind === 'series'

  return (
    <nav className="side" aria-label="เมนูหลัก">
      <div className="brand">
        <i><Play size={16} fill="currentColor" strokeWidth={0} /></i>
        Anime Seven
      </div>
      <button className={`nav-a${homeActive ? ' act' : ''}`} aria-current={homeActive ? 'page' : undefined} onClick={() => onGo({ kind: 'home' })}>
        <House size={20} />ดูต่อ
      </button>
      <button className={`nav-a${view.kind === 'search' ? ' act' : ''}`} aria-current={view.kind === 'search' ? 'page' : undefined} onClick={onSearch}>
        <Search size={20} />ค้นหา<span className="k">Ctrl K</span>
      </button>
      <button className={`nav-a${view.kind === 'settings' ? ' act' : ''}`} aria-current={view.kind === 'settings' ? 'page' : undefined} onClick={() => onGo({ kind: 'settings' })}>
        <SlidersHorizontal size={20} />ตั้งค่า
        {settingsDot && <span className="dot" aria-label={sync.kind === 'Error' ? 'ซิงก์ไม่สำเร็จ' : 'มีเวอร์ชันใหม่'} />}
      </button>
      <button className="foot" onClick={() => onGo({ kind: 'settings' })} aria-label="สถานะซิงก์ ไปที่ตั้งค่า">
        {sync.kind === 'Off' && (
          <>
            <div className="r"><CloudOff size={16} /><b className="off">ยังไม่ซิงก์</b></div>
            <div className="r muted">เชื่อมได้ในตั้งค่า</div>
          </>
        )}
        {sync.kind === 'Syncing' && (
          <>
            <div className="r"><RefreshCw size={16} className="spin" /><b className="busy">กำลังซิงก์…</b></div>
            <div className="r muted">{seriesCount} เรื่อง</div>
          </>
        )}
        {sync.kind === 'Idle' && (
          <>
            <div className="r"><Cloud size={16} style={{ color: 'var(--ok)' }} /><b>ซิงก์แล้ว</b></div>
            <div className="r muted">{sync.lastSyncMs > 0 ? `${agoText(sync.lastSyncMs, now)} · ` : ''}{seriesCount} เรื่อง</div>
          </>
        )}
        {sync.kind === 'Error' && (
          <>
            <div className="r"><CloudOff size={16} style={{ color: 'var(--err)' }} /><b className="bad">ซิงก์ไม่สำเร็จ</b></div>
            <div className="r muted">ใช้ข้อมูลในเครื่อง</div>
          </>
        )}
      </button>
    </nav>
  )
}
