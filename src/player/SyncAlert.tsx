import { useEffect, useRef, useState } from 'react'
import { Cloud, CloudOff } from 'lucide-react'
import { useAppData } from '../hooks/appData'

/** Sync problem over the video: text for 8 s, then a red cloud until sync works again, then "ซิงก์ได้แล้ว" for 3 s. */
export function SyncAlert({ compact, onConnect }: { compact: boolean; onConnect?: () => void }) {
  const { sync, syncHealth } = useAppData()
  const [mode, setMode] = useState<'hidden' | 'full' | 'dot' | 'back'>('hidden')
  const bad = syncHealth.bad
  const isBad = !!bad
  const recovered = !syncHealth.bad && syncHealth.recovered
  const wasRecovered = useRef(false)
  wasRecovered.current = recovered

  useEffect(() => {
    setMode((m) => (isBad ? 'full' : m !== 'hidden' && wasRecovered.current ? 'back' : 'hidden'))
  }, [isBad])
  useEffect(() => {
    if (mode !== 'full' && mode !== 'back') return
    const t = window.setTimeout(() => setMode(mode === 'full' ? 'dot' : 'hidden'), mode === 'full' ? 8000 : 3000)
    return () => window.clearTimeout(t)
  }, [mode])

  if (mode === 'back') {
    return compact ? (
      <div className="syncdot ok" role="status" aria-label="ซิงก์ได้แล้ว"><Cloud size={18} /></div>
    ) : (
      <div className="ptoast syncpill ok" role="status"><Cloud size={16} /><b>ซิงก์ได้แล้ว</b></div>
    )
  }
  if (mode === 'hidden' || !bad) return null
  if (mode === 'dot' || compact) {
    const label = `ซิงก์ไม่ได้ · ${bad.short}`
    return (
      <button className="syncdot" title={label} aria-label={label} onClick={() => setMode('full')}>
        <CloudOff size={18} />
      </button>
    )
  }
  return (
    <div className="ptoast syncpill" role="alert">
      <CloudOff size={16} />
      <span><b>ซิงก์ไม่ได้</b> · {bad.short}</span>
      {bad.reconnect ? (
        <button className="btn sec" onClick={onConnect}>ตั้งค่า</button>
      ) : (
        <button className="btn sec" disabled={sync.kind === 'Syncing'} onClick={() => void window.a7.sync.pull().catch(() => undefined)}>
          {sync.kind === 'Syncing' ? 'กำลังลอง…' : 'ลองใหม่'}
        </button>
      )}
    </div>
  )
}
