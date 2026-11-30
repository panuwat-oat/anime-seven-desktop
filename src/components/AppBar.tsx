import type { ReactNode, RefObject } from 'react'
import { ArrowLeft, Cloud, CloudOff, Play, RefreshCw, Search, WifiOff, X } from 'lucide-react'
import type { SyncState } from '../shared-types'
import { hhmm } from '../lib/format'

/** Full-width top bar of the app: brand on the left, search in the middle, sync / offline status on the right. */
export function AppBar({ onBack, onHome, status, children }: {
  /** Back arrow before the brand (a series page, search results, the watch page). */
  onBack?: () => void
  onHome: () => void
  /** Right side: `<SyncStatus/>`. */
  status: ReactNode
  /** Middle: `<SearchBox/>` or the offline banner. */
  children: ReactNode
}) {
  return (
    <header className="appbar">
      <div className="ab-l">
        {onBack && (
          <button className="ib" aria-label="กลับ" title="กลับ (Alt + ←)" onClick={onBack}>
            <ArrowLeft size={20} />
          </button>
        )}
        <button className="brand" onClick={onHome} aria-label="Anime Seven หน้าแรก">
          <i><Play size={11} fill="currentColor" strokeWidth={0} /></i>
          Anime Seven
        </button>
      </div>
      <div className="ab-c">{children}</div>
      <div className="ab-r">{status}</div>
    </header>
  )
}

export function SearchBox({ value, onChange, onSubmit, onClear, onEscape, inputRef }: {
  value: string
  onChange: (v: string) => void
  onSubmit: () => void
  onClear: () => void
  onEscape: () => void
  inputRef: RefObject<HTMLInputElement | null>
}) {
  return (
    <form
      className="searchbox"
      role="search"
      onSubmit={(e) => {
        e.preventDefault()
        onSubmit()
      }}
    >
      <input
        ref={inputRef}
        type="text"
        value={value}
        placeholder="ค้นหาเรื่อง"
        aria-label="ค้นหาเรื่อง"
        spellCheck={false}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            if (value) onClear()
            else onEscape()
          }
        }}
      />
      {value ? (
        <button type="button" className="clr" aria-label="ล้างคำค้น" onClick={onClear}>
          <X size={16} />
        </button>
      ) : (
        <span className="k" aria-hidden="true">/</span>
      )}
      <button type="submit" className="go" aria-label="ค้นหา"><Search size={18} /></button>
    </form>
  )
}

export function OfflineBanner() {
  return (
    <div className="offl" role="status">
      <WifiOff size={16} /><b>ไม่มีเน็ต</b>· เล่นได้เฉพาะตอนที่โหลดไว้
    </div>
  )
}

/** Sync / offline state; a click goes to the settings screen (where the sync token lives). */
export function SyncStatus({ sync, online, onClick }: { sync: SyncState; online: boolean; onClick: () => void }) {
  let icon: ReactNode
  let text: string
  let tone = ''
  if (!online) {
    icon = <WifiOff size={16} />
    text = 'ออฟไลน์'
  } else if (sync.kind === 'Syncing') {
    icon = <RefreshCw size={16} className="spin" />
    text = 'กำลังซิงก์…'
  } else if (sync.kind === 'Idle') {
    icon = <Cloud size={16} />
    text = sync.lastSyncMs > 0 ? `ซิงก์แล้ว ${hhmm(sync.lastSyncMs)}` : 'ซิงก์แล้ว'
    tone = 'ok'
  } else if (sync.kind === 'Error') {
    icon = <CloudOff size={16} />
    text = 'ซิงก์ไม่สำเร็จ'
    tone = 'bad'
  } else {
    icon = <CloudOff size={16} />
    text = 'ยังไม่ซิงก์'
  }
  return (
    <button className={`syncst${tone ? ` ${tone}` : ''}`} onClick={onClick} aria-label={`${text} · ไปที่ตั้งค่า`} title="ตั้งค่าการซิงก์">
      {icon}
      <span>{text}</span>
    </button>
  )
}
