import { useEffect, useRef, useState, type ReactNode } from 'react'
import {
  ChartColumn, ChevronRight, Clapperboard, Cloud, CloudOff, Gauge, Keyboard, LogOut, CloudAlert, PictureInPicture2, RefreshCw, SkipForward, Trash2, TriangleAlert, Check
} from 'lucide-react'
import { useAppData } from '../hooks/appData'
import { hhmm, liveCount } from '../lib/format'
import { onConnectRequest } from '../lib/syncAlert'
import { Menu } from '../components/Menu'
import { ConnectDialog } from '../components/ConnectDialog'
import { ShortcutsDialog } from '../components/ShortcutsDialog'
import { Dialog } from '../components/Dialog'

const RATES = [0.5, 0.75, 1, 1.25, 1.5, 1.75, 2]

export function SettingsScreen() {
  const { sync, fb, update, settings, setSettings, history } = useAppData()
  const [connect, setConnect] = useState<null | 'login' | 'migrate'>(null)
  const [keys, setKeys] = useState(false)
  const [confirmOff, setConfirmOff] = useState(false)
  const [confirmClear, setConfirmClear] = useState(false)
  const [collect, setCollect] = useState(true)
  const [rateMenu, setRateMenu] = useState<{ x: number; y: number } | null>(null)
  const rateBtn = useRef<HTMLButtonElement>(null)
  const count = liveCount(history)
  useEffect(() => onConnectRequest(() => setConnect('login')), [])
  const version = window.a7.appVersion()

  // stats log: the "เก็บสถิติการดู" switch is the latest `config` event (default on)
  useEffect(() => {
    let live = true
    window.a7.events?.info().then((i) => live && setCollect(i.collect)).catch(() => undefined)
    return () => {
      live = false
    }
  }, [])
  const changeCollect = (on: boolean) => {
    setCollect(on)
    void window.a7.events?.append({ type: 'config', collect: on }).catch(() => undefined)
  }

  return (
    <div className="set">
      <h1>ตั้งค่า</h1>

      <div className="grp">
        <h4>อัปเดตแอป</h4>
        <div className="box">
          <div className="verbox">
            <div className="vtx">
              <div className="big">{version}</div>
              <UpdateText />
            </div>
            <button
              className="btn sm ghost"
              onClick={() => void window.a7.update.check()}
              disabled={update.kind === 'Checking' || update.kind === 'Downloading'}
            >
              <RefreshCw size={16} className={update.kind === 'Checking' ? 'spin' : ''} />เช็คเวอร์ชันล่าสุด
            </button>
            {update.kind === 'Ready' && (
              <button className="btn sm" onClick={() => void window.a7.update.install()}>รีสตาร์ตแล้วอัปเดต</button>
            )}
          </div>
          {update.kind === 'Downloading' && (
            <div className="verprog"><div className="prog wide"><i style={{ width: `${Math.max(2, Math.min(100, update.pct))}%` }} /></div></div>
          )}
        </div>
      </div>

      <div className="grp">
        <h4>ซิงก์ประวัติข้ามเครื่อง</h4>
        <div className="box">
          {fb?.needsRelogin ? (
            <Item
              icon={<CloudOff size={20} style={{ color: 'var(--err)' }} />}
              title="ต้องล็อกอินใหม่"
              sub={`${fb.email ? `${fb.email} · ` : ''}สิทธิ์หมดอายุ · ประวัติยังอยู่ในเครื่อง`}
            >
              <button className="btn sm" onClick={() => setConnect('login')}>ล็อกอินใหม่</button>
            </Item>
          ) : fb?.signedIn && fb.hasGistToken && !fb.migrating ? (
            <Item
              icon={<CloudAlert size={20} style={{ color: '#F59E0B' }} />}
              title="ย้ายประวัติเก่ายังไม่ครบ"
              sub={`${fb.email ? `${fb.email} · ` : ''}ดึงประวัติจาก gist ไม่ได้ · ประวัติใหม่ซิงก์ผ่าน Google แล้ว`}
            >
              <button className="btn sm sec" onClick={() => setConnect('migrate')}>ลองอีกครั้ง</button>
            </Item>
          ) : fb?.signedIn ? (
            <>
              <Item
                icon={sync.kind === 'Error' ? <CloudOff size={20} style={{ color: 'var(--err)' }} /> : <Cloud size={20} />}
                title={sync.kind === 'Syncing' ? 'กำลังซิงก์…' : sync.kind === 'Error' ? 'ซิงก์ไม่สำเร็จ' : `เชื่อมแล้ว${fb.email ? ` · ${fb.email}` : ''}`}
                sub={
                  sync.kind === 'Error'
                    ? `${sync.message} · ใช้ข้อมูลในเครื่องไปก่อน`
                    : sync.kind === 'Idle' && sync.lastSyncMs > 0
                      ? `บัญชี Google · ซิงก์ล่าสุด ${hhmm(sync.lastSyncMs)} · ${count} เรื่อง`
                      : `บัญชี Google · ${count} เรื่อง`
                }
              >
                <button className="btn sm sec" disabled={sync.kind === 'Syncing'} onClick={() => void window.a7.sync.pull().catch(() => undefined)}>
                  {sync.kind === 'Error' ? 'ลองใหม่' : 'ซิงก์ตอนนี้'}
                </button>
              </Item>
              <Item icon={<LogOut size={20} />} title="ออกจากระบบ" sub="ประวัติในเครื่องนี้ยังอยู่ แต่จะไม่ซิงก์กับเครื่องอื่นจนกว่าจะล็อกอินใหม่">
                <button className="btn sm ghost danger" onClick={() => setConfirmOff(true)}>ออกจากระบบ</button>
              </Item>
            </>
          ) : sync.kind === 'Off' ? (
            <Item icon={<CloudOff size={20} />} title="ยังไม่เชื่อมซิงก์" sub="ล็อกอินด้วย Google เพื่อใช้ประวัติร่วมกับมือถือและทีวี">
              <button className="btn sm" onClick={() => setConnect('login')}>ล็อกอิน</button>
            </Item>
          ) : (
            // old GitHub gist link still working (not signed in with Google yet)
            <Item
              icon={sync.kind === 'Error' ? <CloudOff size={20} style={{ color: 'var(--err)' }} /> : <Cloud size={20} />}
              title={sync.kind === 'Syncing' ? 'กำลังซิงก์…' : sync.kind === 'Error' ? 'ซิงก์ไม่สำเร็จ' : 'GitHub Gist · เชื่อมแล้ว'}
              sub={sync.kind === 'Error' ? `${sync.message} · ใช้ข้อมูลในเครื่องไปก่อน` : `${count} เรื่อง · ล็อกอินด้วย Google เพื่อย้ายไปซิงก์แบบใหม่`}
            >
              <button className="btn sm" onClick={() => setConnect('login')}>ล็อกอิน</button>
            </Item>
          )}
        </div>
      </div>

      <div className="grp">
        <h4>การเล่น</h4>
        <div className="box">
          <Item icon={<SkipForward size={20} />} title="เล่นตอนถัดไปอัตโนมัติ" sub="นับถอยหลัง 10 วิ ตอนถึง ED" labelId="autonext">
            <Switch on={settings.autoNext} label="เล่นตอนถัดไปอัตโนมัติ" onChange={(v) => setSettings({ autoNext: v })} />
          </Item>
          <Item icon={<Clapperboard size={20} />} title="เปิดหน้าดูแบบโรงหนังเสมอ" sub="วิดีโอเต็มความกว้าง รายการตอนอยู่ใต้ · กด T ตอนดูเพื่อสลับ">
            <Switch on={settings.theater} label="เปิดหน้าดูแบบโรงหนังเสมอ" onChange={(v) => setSettings({ theater: v })} />
          </Item>
          <Item icon={<Gauge size={20} />} title="ความเร็วเริ่มต้น" sub="จำค่าที่ใช้ล่าสุดเอง">
            <button
              ref={rateBtn}
              className="val"
              aria-haspopup="menu"
              aria-label={`ความเร็วเริ่มต้น ${settings.rate} เท่า`}
              onClick={() => {
                const r = rateBtn.current!.getBoundingClientRect()
                setRateMenu({ x: r.right, y: r.bottom + 6 })
              }}
            >
              {settings.rate}×<ChevronRight size={16} />
            </button>
          </Item>
          <Item icon={<PictureInPicture2 size={20} />} title="ย่อหน้าต่างแล้วเปิดหน้าต่างเล็ก" sub="กดย่อตอนกำลังเล่น = ดูต่อในหน้าต่างเล็กมุมจอ">
            <Switch on={settings.miniOnMinimize} label="ย่อหน้าต่างแล้วเปิดหน้าต่างเล็ก" onChange={(v) => setSettings({ miniOnMinimize: v })} />
          </Item>
          <button className="it btn-it" onClick={() => setKeys(true)}>
            <div className="ic"><Keyboard size={20} /></div>
            <div className="tx"><b>คีย์ลัด</b><span>Space, ←/→, S, N, F, I … ดูทั้งหมด</span></div>
            <span className="val"><ChevronRight size={16} /></span>
          </button>
        </div>
      </div>

      <div className="grp">
        <h4>ข้อมูลของฉัน</h4>
        <div className="box">
          <Item icon={<ChartColumn size={20} />} title="เก็บสถิติการดู" sub={`เวลาดู แนว พฤติกรรม คำค้นหา · ${fb?.signedIn ? 'ซิงก์ผ่านบัญชี Google' : 'ซิงก์กับเครื่องอื่นผ่าน gist'} · เก็บแค่ในบัญชีของคุณ`}>
            <Switch on={collect} label="เก็บสถิติการดู" onChange={changeCollect} />
          </Item>
          <Item icon={<Trash2 size={20} />} title="ลบสถิติทั้งหมด" sub="ประวัติการดูยังอยู่ ลบแค่สถิติ (ทุกเครื่องที่ซิงก์)">
            <button className="btn sm ghost danger" onClick={() => setConfirmClear(true)}>ลบสถิติ</button>
          </Item>
        </div>
      </div>

      {connect && <ConnectDialog startAt={connect} onClose={() => setConnect(null)} />}
      {keys && <ShortcutsDialog onClose={() => setKeys(false)} />}
      {confirmOff && (
        <Dialog title="ออกจากระบบ?" onClose={() => setConfirmOff(false)} width={460} labelledBy="off-title">
          <p className="sub-h lh">ประวัติในเครื่องนี้ยังอยู่ แต่จะไม่ซิงก์กับมือถือและทีวีจนกว่าจะล็อกอินใหม่</p>
          <div className="dlg-acts">
            <button className="btn ghost" onClick={() => setConfirmOff(false)} data-autofocus>ยกเลิก</button>
            <button
              className="btn danger-fill"
              onClick={() => {
                setConfirmOff(false)
                void window.a7.fb.signOut().catch(() => undefined)
              }}
            >
              ออกจากระบบ
            </button>
          </div>
        </Dialog>
      )}
      {confirmClear && (
        <Dialog title="ลบสถิติทั้งหมด?" onClose={() => setConfirmClear(false)} width={460} labelledBy="clear-title">
          <p className="sub-h lh">ประวัติการดูยังอยู่ ลบแค่สถิติ ทุกเครื่องที่ซิงก์</p>
          <div className="dlg-acts">
            <button className="btn ghost" onClick={() => setConfirmClear(false)} data-autofocus>ยกเลิก</button>
            <button
              className="btn danger-fill"
              onClick={() => {
                setConfirmClear(false)
                void window.a7.events?.clear().catch(() => undefined)
              }}
            >
              ลบ
            </button>
          </div>
        </Dialog>
      )}
      {rateMenu && (
        <Menu
          x={rateMenu.x}
          y={rateMenu.y}
          align="right"
          onClose={() => setRateMenu(null)}
          items={RATES.map((r) => ({
            label: `${r}×`,
            checked: r === settings.rate,
            onSelect: () => setSettings({ rate: r })
          }))}
        />
      )}
    </div>
  )

  function UpdateText() {
    switch (update.kind) {
      case 'Checking':
        return <div className="muted vsub">กำลังเช็คเวอร์ชัน…</div>
      case 'UpToDate':
        return <div className="vsub ok-t"><Check size={14} /> เป็นเวอร์ชันล่าสุดแล้ว</div>
      case 'Available':
        return <div className="muted vsub">มีเวอร์ชัน {update.version} · กำลังเริ่มโหลด…</div>
      case 'Downloading':
        return <div className="muted vsub">กำลังโหลดเวอร์ชันใหม่ · {Math.round(update.pct)}%</div>
      case 'Ready':
        return <div className="muted vsub">ล่าสุดคือ {update.version} · โหลดเสร็จแล้ว รอรีสตาร์ต</div>
      case 'Failed':
        return <div className="vsub bad-t"><TriangleAlert size={14} /> เช็คเวอร์ชันไม่สำเร็จ · {update.message}</div>
      default:
        return <div className="muted vsub">เวอร์ชันที่ใช้อยู่ · แอปเช็คเองทุกครั้งที่เปิด</div>
    }
  }
}

function Item({ icon, title, sub, children, labelId }: {
  icon: ReactNode
  title: string
  sub: string
  children: ReactNode
  labelId?: string
}) {
  return (
    <div className="it">
      <div className="ic">{icon}</div>
      <div className="tx"><b id={labelId}>{title}</b><span>{sub}</span></div>
      {children}
    </div>
  )
}

function Switch({ on, onChange, label }: { on: boolean; onChange: (v: boolean) => void; label: string }) {
  return (
    <button role="switch" aria-checked={on} aria-label={label} className={`sw${on ? ' on' : ''}`} onClick={() => onChange(!on)} />
  )
}
