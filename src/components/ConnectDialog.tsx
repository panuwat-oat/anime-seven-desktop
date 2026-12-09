import { useCallback, useEffect, useRef, useState } from 'react'
import { CircleAlert, CircleCheck, LoaderCircle } from 'lucide-react'
import { openUrl } from '@tauri-apps/plugin-opener'
import { Dialog } from './Dialog'
import type { FbInfo, FbLoginStart, MigrateResult } from '../shared-types'

type Stage =
  | { k: 'code'; code: FbLoginStart | null; error: string | null }
  | { k: 'migrating' }
  | { k: 'result'; email: string | null; r: MigrateResult }

const msg = (e: unknown, fallback: string) => (e as { message?: string })?.message || fallback
const mmss = (ms: number) => {
  const s = Math.max(0, Math.ceil(ms / 1000))
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
}

/** Port of Android ConnectSheet: code sign-in (google.com/device) -> move the old gist history -> result. */
export function ConnectDialog({ onClose, startAt = 'login' }: { onClose: () => void; startAt?: 'login' | 'migrate' }) {
  const [info, setInfo] = useState<FbInfo | null>(null)
  const [stage, setStage] = useState<Stage>(startAt === 'migrate' ? { k: 'migrating' } : { k: 'code', code: null, error: null })
  const [now, setNow] = useState(Date.now())
  const gen = useRef(0) // a newer start/close makes older callbacks stale
  const email = useRef<string | null>(null)

  const migrate = useCallback(async (g: number) => {
    setStage({ k: 'migrating' })
    try {
      const r = await window.a7.fb.migrate()
      if (g === gen.current) setStage({ k: 'result', email: email.current, r })
    } catch (e) {
      if (g === gen.current) setStage({ k: 'result', email: email.current, r: { kind: 'Partial', reason: msg(e, 'ย้ายไม่สำเร็จ') } })
    }
  }, [])

  const afterSignIn = useCallback(async (g: number, p: Promise<{ email: string | null }>) => {
    try {
      email.current = (await p).email
      if (g === gen.current) await migrate(g)
    } catch (e) {
      if (g === gen.current) setStage((s) => ({ k: 'code', code: s.k === 'code' ? s.code : null, error: msg(e, 'ล็อกอินไม่สำเร็จ') }))
    }
  }, [migrate])

  const start = useCallback(async () => {
    const g = ++gen.current
    setStage({ k: 'code', code: null, error: null })
    try {
      const code = await window.a7.fb.loginStart()
      if (g !== gen.current) return
      setStage({ k: 'code', code, error: null })
      void afterSignIn(g, window.a7.fb.loginWait())
    } catch (e) {
      if (g === gen.current) setStage({ k: 'code', code: null, error: msg(e, 'ขอรหัสไม่สำเร็จ') })
    }
  }, [afterSignIn])

  useEffect(() => {
    let live = true
    window.a7.fb.info().then((i) => {
      if (!live) return
      setInfo(i)
      email.current = i.email
      // signed in with the old gist data still there: only the migration is left
      if (startAt === 'migrate' || (i.signedIn && i.hasGistToken)) void migrate(++gen.current)
      else if (i.hasTvSecret) void start()
    }).catch(() => undefined)
    return () => {
      live = false
      gen.current++
      void window.a7.fb.loginCancel().catch(() => undefined)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const code = stage.k === 'code' ? stage.code : null
  useEffect(() => {
    if (!code) return
    const t = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(t)
  }, [code])

  const test = async () => {
    const g = ++gen.current
    setStage({ k: 'migrating' })
    void afterSignIn(g, window.a7.fb.loginTest())
  }
  const openDevice = () => {
    if (code) void openUrl(`${code.verificationUrl}?user_code=${encodeURIComponent(code.userCode)}`)
  }

  if (stage.k === 'result') {
    const { r } = stage
    return (
      <Dialog title="เชื่อมซิงก์ประวัติ" onClose={onClose} width={560} labelledBy="connect-title">
        {r.kind === 'Done' ? (
          <>
            <div className="result ok">
              <CircleCheck size={22} />
              <div>
                <b>เชื่อมแล้ว{stage.email ? ` · ${stage.email}` : ''}</b>
                <span>ย้ายประวัติ {r.series} เรื่อง · สถิติ {r.events} รายการ</span>
              </div>
            </div>
            <div className="dlg-acts">
              <button className="btn" onClick={onClose} data-autofocus>เสร็จสิ้น</button>
            </div>
          </>
        ) : (
          <>
            <div className="result bad" role="alert">
              <CircleAlert size={22} />
              <div><b>ย้ายประวัติเก่ายังไม่ครบ</b><span>{r.reason} · ประวัติใหม่ซิงก์ผ่าน Google แล้ว</span></div>
            </div>
            <div className="dlg-acts">
              <button className="btn ghost" onClick={onClose}>ปิด</button>
              <button className="btn" style={{ flex: 1.4 }} onClick={() => void migrate(++gen.current)} data-autofocus>ลองอีกครั้ง</button>
            </div>
          </>
        )}
      </Dialog>
    )
  }

  if (stage.k === 'migrating') {
    return (
      <Dialog title="เชื่อมซิงก์ประวัติ" onClose={onClose} width={560} labelledBy="connect-title">
        <div className="result ok" role="status">
          <LoaderCircle size={22} className="spin" />
          <div>
            <b>กำลังย้ายประวัติ…</b>
            <span>{email.current ? `เข้าสู่ระบบแล้วในชื่อ ${email.current} · ` : ''}ประวัติในเครื่องนี้ไม่ถูกลบ</span>
          </div>
        </div>
      </Dialog>
    )
  }

  const left = code ? code.expiresAtMs - now : 0
  const expired = !!code && left <= 0
  const total = 30 * 60_000 // device codes live ~30 min
  const noSecret = info != null && !info.hasTvSecret

  return (
    <Dialog title="ล็อกอินด้วย Google" onClose={onClose} width={620} labelledBy="connect-title">
      <p className="sub-h lh">
        เปิด <b>google.com/device</b> บนมือถือ กรอกรหัสนี้ เลือกบัญชี Google แล้วกด "อนุญาต" · ประวัติจะซิงก์กับมือถือและทีวีด้วยบัญชีเดียวกัน
      </p>
      {noSecret ? (
        <div className="result bad" role="alert">
          <CircleAlert size={22} />
          <div><b>ล็อกอินไม่ได้</b><span>เวอร์ชันนี้ไม่มีค่า TV client</span></div>
        </div>
      ) : (
        <div style={{ display: 'flex', gap: 22, alignItems: 'center' }}>
          <div style={{ flex: 1 }}>
            <div
              className="mono"
              style={{ borderRadius: 14, background: 'var(--s3, rgba(255,255,255,.06))', padding: '16px 0', textAlign: 'center', font: '700 30px/1.1 ui-monospace,Menlo,Consolas,monospace', letterSpacing: 4, opacity: expired ? 0.4 : 1 }}
              aria-live="polite"
            >
              {code ? code.userCode : '…'}
            </div>
            {code && (
              <>
                <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12.5, marginTop: 14 }} className="muted">
                  <span>{expired ? 'รหัสหมดอายุแล้ว' : 'รหัสหมดอายุใน'}</span>
                  <b style={{ fontVariantNumeric: 'tabular-nums' }}>{mmss(left)}</b>
                </div>
                <div className="prog" style={{ marginTop: 6 }}>
                  <i style={{ width: `${Math.max(0, Math.min(100, (left / total) * 100))}%` }} />
                </div>
              </>
            )}
            {stage.error ? (
              <div className="result bad" role="alert" style={{ marginTop: 14 }}>
                <CircleAlert size={22} />
                <div><b>ล็อกอินไม่สำเร็จ</b><span>{stage.error}</span></div>
              </div>
            ) : code && !expired ? (
              <div className="muted small" style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 14 }}>
                <LoaderCircle size={16} className="spin" />รอคุณยืนยันบนมือถือ…
              </div>
            ) : null}
          </div>
          {code && (
            <div style={{ textAlign: 'center' }}>
              {/* SVG made by our own backend (Rust qrcode), never user input */}
              <div className="qrbox" style={{ width: 150, height: 150, background: '#fff', padding: 8, borderRadius: 10, boxSizing: 'border-box', opacity: expired ? 0.3 : 1 }} dangerouslySetInnerHTML={{ __html: code.qrSvg }} />
              <div className="muted small" style={{ marginTop: 6 }}>สแกนด้วยกล้องมือถือ</div>
            </div>
          )}
        </div>
      )}
      <div className="dlg-acts">
        <button className="btn ghost" onClick={onClose} data-autofocus>ยกเลิก</button>
        {info?.emulator && <button className="btn sm sec" onClick={() => void test()}>ล็อกอินทดสอบ (emulator)</button>}
        {!noSecret && (expired || stage.error ? (
          <button className="btn" style={{ flex: 1.4 }} onClick={() => void start()}>ขอรหัสใหม่</button>
        ) : (
          <button className="btn" style={{ flex: 1.4 }} disabled={!code} onClick={openDevice}>เปิด google.com/device</button>
        ))}
      </div>
    </Dialog>
  )
}
