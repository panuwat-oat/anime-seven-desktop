import { useState } from 'react'
import { CircleAlert, CircleCheck, ClipboardPaste, Eye, EyeOff } from 'lucide-react'
import { Dialog } from './Dialog'
import { hhmm } from '../lib/format'

interface Result { found: boolean; seriesCount: number; at: number }

/** Port of Android ConnectSheet: token field -> find / create the gist -> result. */
export function ConnectDialog({ onClose }: { onClose: () => void }) {
  const [token, setToken] = useState('')
  const [show, setShow] = useState(false)
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState<Result | null>(null)
  const [error, setError] = useState<string | null>(null)

  const connect = async () => {
    const t = token.trim()
    if (!t || busy) return
    setBusy(true)
    setError(null)
    try {
      const r = await window.a7.sync.connect(t)
      setResult({ ...r, at: Date.now() })
      setToken('')
    } catch (e) {
      setError((e as { message?: string })?.message || 'เชื่อมต่อไม่สำเร็จ')
    } finally {
      setBusy(false)
    }
  }

  const paste = async () => {
    try {
      setToken((await navigator.clipboard.readText()).trim())
    } catch {
      /* clipboard blocked: user pastes with Ctrl+V */
    }
  }

  return (
    <Dialog title="เชื่อมซิงก์ประวัติ" onClose={onClose} width={560} labelledBy="connect-title">
      <p className="sub-h lh">
        ใช้ GitHub token (classic) ที่มีสิทธิ์ <b className="mono">gist</b> อย่างเดียว · ใช้ token เดียวกับมือถือได้ แอปจะหา gist เดิมเอง ·{' '}
        <a href="https://github.com/settings/tokens" target="_blank" rel="noreferrer">สร้าง token ที่ github.com/settings/tokens</a>
      </p>

      {result ? (
        <>
          <div className="result ok">
            <CircleCheck size={22} />
            <div>
              <b>{result.found ? 'เจอ gist "anime-seven-helper history"' : 'สร้าง gist ใหม่ให้แล้ว'}</b>
              <span>{result.seriesCount} เรื่อง · อัปเดตล่าสุด {hhmm(result.at)}</span>
            </div>
          </div>
          <div className="dlg-acts">
            <button className="btn" onClick={onClose} data-autofocus>เสร็จสิ้น</button>
          </div>
        </>
      ) : (
        <form
          onSubmit={(e) => {
            e.preventDefault()
            void connect()
          }}
        >
          <label className="field" htmlFor="token-input">Token</label>
          <div className="tokenrow">
            <input
              id="token-input"
              name="token"
              data-autofocus
              type={show ? 'text' : 'password'}
              autoComplete="current-password"
              spellCheck={false}
              placeholder="วาง token ที่นี่"
              value={token}
              onChange={(e) => setToken(e.target.value)}
              disabled={busy}
            />
            <button type="button" className="ib sm" aria-label={show ? 'ซ่อน token' : 'แสดง token'} onClick={() => setShow((s) => !s)}>
              {show ? <EyeOff size={18} /> : <Eye size={18} />}
            </button>
            <button type="button" className="btn sm sec" onClick={paste}><ClipboardPaste size={16} />วาง</button>
          </div>
          <p className="muted small">เก็บในเครื่องนี้เท่านั้น (เข้ารหัสด้วย Windows) · password manager กรอกช่องนี้ได้</p>
          {error && (
            <div className="result bad" role="alert">
              <CircleAlert size={22} />
              <div><b>เชื่อมต่อไม่สำเร็จ</b><span>{error}</span></div>
            </div>
          )}
          <div className="dlg-acts">
            <button type="button" className="btn ghost" onClick={onClose}>ยกเลิก</button>
            <button type="submit" className="btn" style={{ flex: 1.4 }} disabled={!token.trim() || busy}>
              {busy ? 'กำลังเชื่อมต่อ…' : 'เชื่อมต่อ'}
            </button>
          </div>
        </form>
      )}
    </Dialog>
  )
}
