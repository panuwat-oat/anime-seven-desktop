import { useEffect, useRef, useState, type ReactNode } from 'react'
import { CheckCheck, CloudOff, Download, Info, Sparkles, TriangleAlert, X } from 'lucide-react'
import type { SyncState, UpdateState } from '../shared-types'
import type { FlashOpts } from '../hooks/nav'
import { REMIND_MS, type SyncHealth } from '../lib/syncAlert'
import { updateToastMode } from '../lib/updateToast'
import type { NewEpToast } from '../lib/newEpisodeCheck'

/** The toast currently shown by `flash` (id changes with every new one so timers restart). */
export interface FlashState extends FlashOpts {
  id: number
  msg: string
}

/** Keeps the last children mounted for 150 ms after `show` turns false so the exit animation can play. */
function Presence({ show, children }: { show: boolean; children: ReactNode }) {
  const [mounted, setMounted] = useState(show)
  const last = useRef<ReactNode>(children)
  if (show) last.current = children
  useEffect(() => {
    if (show) {
      setMounted(true)
      return
    }
    const t = window.setTimeout(() => setMounted(false), 160)
    return () => window.clearTimeout(t)
  }, [show])
  if (!show && !mounted) return null
  return <div className={'tw' + (show ? '' : ' leaving')}>{show ? children : last.current}</div>
}

export function Toasts({ update, sync, syncHealth, onRetrySync, onConnectSync, flash, onDismissFlash, newEp, onNewEpGo, onNewEpClose }: {
  update: UpdateState
  sync: SyncState
  syncHealth: SyncHealth
  onRetrySync: () => void
  onConnectSync: () => void
  flash: FlashState | null
  onDismissFlash: () => void
  newEp: NewEpToast | null
  onNewEpGo: (t: NewEpToast) => void
  onNewEpClose: (t: NewEpToast) => void
}) {
  const [dismissedUpdate, setDismissedUpdate] = useState<string | null>(null)
  const [syncClosed, setSyncClosed] = useState(false)

  // The previous restart-and-update did not change the app (installer failed or was stopped).
  const [failed, setFailed] = useState<string | null>(null)
  useEffect(() => {
    window.a7.update.failed?.().then(setFailed).catch(() => undefined)
  }, [])

  const updKey = update.kind === 'Ready' || update.kind === 'Available' ? `${update.kind}:${update.version}` : 'dl'
  const mode = updateToastMode(update, failed)
  const retrying = mode === 'retry'
  const showUpdate = mode !== 'hidden' && dismissedUpdate !== updKey
  const syncBad = syncClosed ? null : syncHealth.bad
  const syncIsBad = !!syncHealth.bad

  // closed by the user: back after a recovery and a new problem, or when it still does not work 5 minutes later
  useEffect(() => {
    if (!syncIsBad) setSyncClosed(false)
    else if (syncClosed) {
      const t = window.setTimeout(() => setSyncClosed(false), REMIND_MS)
      return () => window.clearTimeout(t)
    }
  }, [syncIsBad, syncClosed])

  return (
    <div className="toasts" aria-live="polite">
      <Presence show={!!newEp}>{newEp && (
        <div className="ntoast" role="status" key={newEp.id}>
          <Sparkles size={20} className="nt-ic" aria-hidden="true" />
          <div className="grow">
            <b>{newEp.title}</b>
            <small>{newEp.body}</small>
          </div>
          <button className="btn sm" onClick={() => onNewEpGo(newEp)}>ดูเลย</button>
          <button className="ib" aria-label="ปิด" onClick={() => onNewEpClose(newEp)}><X size={16} /></button>
        </div>
      )}</Presence>
      <Presence show={!!flash}>{flash && (
        <div className="toast" role="status" key={flash.id}>
          <div className={`ic${flash.tone === 'info' ? '' : flash.tone === 'ok' ? ' ok' : ' err'}`}>{flash.tone === 'info' ? <Info size={20} /> : flash.tone === 'ok' ? <CheckCheck size={20} /> : <TriangleAlert size={20} />}</div>
          <div className="tb-body">
            <h4>{flash.title ?? 'เล่นไม่ได้'}</h4>
            <p>{flash.msg}</p>
            {flash.action && (
              <div className="a">
                <button className="btn sm sec" onClick={() => { flash.action?.run(); onDismissFlash() }}>{flash.action.label}</button>
              </div>
            )}
          </div>
          <button className="ib sm" aria-label="ปิด" onClick={onDismissFlash}><X size={16} /></button>
        </div>
      )}</Presence>
      <Presence show={!!syncBad}>{syncBad && (
        <div className="toast" role="alert">
          <div className="ic err"><CloudOff size={20} /></div>
          <div className="tb-body">
            <h4>ซิงก์ไม่ได้</h4>
            <p>{syncBad.short} · {syncBad.hint}</p>
            <div className="a">
              {syncBad.reconnect ? (
                <button className="btn sm sec" onClick={onConnectSync}>ตั้งค่า</button>
              ) : (
                <button className="btn sm sec" disabled={sync.kind === 'Syncing'} onClick={onRetrySync}>
                  {sync.kind === 'Syncing' ? 'กำลังลอง…' : 'ลองใหม่'}
                </button>
              )}
            </div>
          </div>
          <button className="ib sm" aria-label="ปิด" onClick={() => setSyncClosed(true)}><X size={16} /></button>
        </div>
      )}</Presence>
      <Presence show={showUpdate}>{showUpdate && (
        <div className="toast" role="status">
          <div className={`ic${retrying ? ' err' : ''}`}>{retrying ? <TriangleAlert size={20} /> : <Download size={20} />}</div>
          <div className="tb-body">
            {retrying && update.kind === 'Ready' ? (
              <>
                <h4>อัปเดตเป็น {failed} ไม่สำเร็จ</h4>
                <p>แอปยังเป็นเวอร์ชันเดิม · กดลองอีกครั้ง ระหว่างติดตั้งอย่าเพิ่งเปิดแอป</p>
                <div className="a">
                  <button className="btn sm" onClick={() => window.a7.update.install()}>ลองอัปเดตอีกครั้ง</button>
                  <button className="btn sm ghost" onClick={() => setDismissedUpdate(updKey)}>ไว้ทีหลัง</button>
                </div>
              </>
            ) : retrying ? (
              <>
                <h4>อัปเดตเป็น {failed} ไม่สำเร็จ</h4>
                <p>{update.kind === 'Downloading' ? `กำลังโหลดใหม่ ${Math.round(update.pct)}%` : 'กำลังเตรียมลองใหม่…'}</p>
              </>
            ) : update.kind === 'Ready' ? (
              <>
                <h4>มีเวอร์ชันใหม่ {update.version}</h4>
                <p>โหลดเสร็จแล้ว · กดรีสตาร์ตเพื่อติดตั้ง</p>
                <div className="a">
                  <button className="btn sm" onClick={() => window.a7.update.install()}>รีสตาร์ตแล้วอัปเดต</button>
                  <button className="btn sm ghost" onClick={() => setDismissedUpdate(updKey)}>ไว้ทีหลัง</button>
                </div>
              </>
            ) : update.kind === 'Downloading' ? (
              <>
                <h4>กำลังโหลดเวอร์ชันใหม่</h4>
                <p>{Math.round(update.pct)}% · โหลดเงียบๆ ใช้งานต่อได้เลย</p>
                <div className="prog wide"><i style={{ width: `${Math.max(2, Math.min(100, update.pct))}%` }} /></div>
              </>
            ) : (
              <>
                <h4>มีเวอร์ชันใหม่ {update.kind === 'Available' ? update.version : ''}</h4>
                <p>กำลังเริ่มโหลด…</p>
              </>
            )}
          </div>
          {update.kind !== 'Ready' && (
            <button className="ib sm" aria-label="ปิด" onClick={() => setDismissedUpdate(updKey)}><X size={16} /></button>
          )}
        </div>
      )}</Presence>
    </div>
  )
}
