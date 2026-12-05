import { ChartColumn, Download, House, SlidersHorizontal } from 'lucide-react'
import type { SyncState, UpdateState } from '../shared-types'
import type { View } from '../hooks/nav'

/** Narrow icon rail: home, downloads (with the running percent), stats, settings (with the "something new" dot). */
export function Sidebar({ view, sync, update, dlPercent, onGo }: {
  view: View
  sync: SyncState
  update: UpdateState
  /** Percent of the download that is running (null = none). */
  dlPercent: number | null
  onGo: (v: View) => void
}) {
  const settingsDot = update.kind === 'Ready' || update.kind === 'Available' || sync.kind === 'Error'
  const homeActive = view.kind === 'home' || view.kind === 'series'

  return (
    <nav className="side" aria-label="เมนูหลัก">
      <button className={`nav-a${homeActive ? ' act' : ''}`} aria-current={homeActive ? 'page' : undefined} onClick={() => onGo({ kind: 'home' })}>
        <House size={22} />
        <span>หน้าแรก</span>
      </button>
      <button className={`nav-a${view.kind === 'downloads' ? ' act' : ''}`} aria-current={view.kind === 'downloads' ? 'page' : undefined} onClick={() => onGo({ kind: 'downloads' })}>
        <Download size={22} />
        <span>ที่โหลดไว้</span>
        {dlPercent !== null && <span className="pct" aria-label={`กำลังโหลด ${dlPercent} เปอร์เซ็นต์`}>{dlPercent}%</span>}
      </button>
      <button className={`nav-a${view.kind === 'stats' ? ' act' : ''}`} aria-current={view.kind === 'stats' ? 'page' : undefined} onClick={() => onGo({ kind: 'stats' })}>
        <ChartColumn size={22} />
        <span>สถิติ</span>
      </button>
      <button className={`nav-a${view.kind === 'settings' ? ' act' : ''}`} aria-current={view.kind === 'settings' ? 'page' : undefined} onClick={() => onGo({ kind: 'settings' })}>
        <SlidersHorizontal size={22} />
        <span>ตั้งค่า</span>
        {settingsDot && <span className="dot" aria-label={sync.kind === 'Error' ? 'ซิงก์ไม่สำเร็จ' : 'มีเวอร์ชันใหม่'} />}
      </button>
    </nav>
  )
}
