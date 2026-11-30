import { useEffect, useState } from 'react'
import { CloudOff, Download, Info, TriangleAlert, X } from 'lucide-react'
import type { SyncState, UpdateState } from '../shared-types'
import type { FlashOpts } from '../hooks/nav'

/** The toast currently shown by `flash` (id changes with every new one so timers restart). */
export interface FlashState extends FlashOpts {
  id: number
  msg: string
}

export function Toasts({ update, sync, onRetrySync, flash, onDismissFlash }: {
  update: UpdateState
  sync: SyncState
  onRetrySync: () => void
  flash: FlashState | null
  onDismissFlash: () => void
}) {
  const [dismissedUpdate, setDismissedUpdate] = useState<string | null>(null)
  const [dismissedSyncErr, setDismissedSyncErr] = useState<string | null>(null)

  const updKey = update.kind === 'Ready' || update.kind === 'Available' ? `${update.kind}:${update.version}` : 'dl'
  const showUpdate = (update.kind === 'Available' || update.kind === 'Ready' || update.kind === 'Downloading') &&
    dismissedUpdate !== updKey
  const syncErrKey = sync.kind === 'Error' ? sync.message : null
  const showSyncErr = sync.kind === 'Error' && dismissedSyncErr !== syncErrKey

  // a new sync error after recovery should show again
  useEffect(() => {
    if (sync.kind !== 'Error') setDismissedSyncErr(null)
  }, [sync.kind])

  return (
    <div className="toasts" aria-live="polite">
      {flash && (
        <div className="toast" role="status" key={flash.id}>
          <div className={`ic${flash.tone === 'info' ? '' : ' err'}`}>{flash.tone === 'info' ? <Info size={20} /> : <TriangleAlert size={20} />}</div>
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
      )}
      {showSyncErr && (
        <div className="toast" role="status">
          <div className="ic err"><CloudOff size={20} /></div>
          <div className="tb-body">
            <h4>ซิงก์ไม่สำเร็จ</h4>
            <p>ดึงประวัติไม่ได้ — ใช้ข้อมูลในเครื่องไปก่อน</p>
            <div className="a">
              <button className="btn sm sec" onClick={onRetrySync}>ลองใหม่</button>
            </div>
          </div>
          <button className="ib sm" aria-label="ปิด" onClick={() => setDismissedSyncErr(syncErrKey)}><X size={16} /></button>
        </div>
      )}
      {showUpdate && (
        <div className="toast" role="status">
          <div className="ic"><Download size={20} /></div>
          <div className="tb-body">
            {update.kind === 'Ready' ? (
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
      )}
    </div>
  )
}
