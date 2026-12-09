import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from 'react'
import { HEALTHY, nextHealth, type SyncHealth } from '../lib/syncAlert'
import { DEFAULT_SETTINGS, type FbInfo, type History, type Settings, type SyncState, type UpdateState } from '../shared-types'

interface AppData {
  history: History
  historyReady: boolean
  sync: SyncState
  /** Is sync working? Keeps the problem while a retry runs. */
  syncHealth: SyncHealth
  /** Google sign-in state (null until the first answer). */
  fb: FbInfo | null
  update: UpdateState
  settings: Settings
  setSettings: (p: Partial<Settings>) => void
}

const Ctx = createContext<AppData | null>(null)

export function AppDataProvider({ children }: { children: ReactNode }) {
  const [history, setHistory] = useState<History>({})
  const [historyReady, setHistoryReady] = useState(false)
  const [sync, setSync] = useState<SyncState>({ kind: 'Off' })
  const [syncHealth, setSyncHealth] = useState<SyncHealth>(HEALTHY)
  useEffect(() => setSyncHealth((h) => nextHealth(h, sync, Date.now())), [sync])
  const [fb, setFb] = useState<FbInfo | null>(null)
  const [update, setUpdate] = useState<UpdateState>({ kind: 'Idle' })
  const [settings, setSettingsState] = useState<Settings>(DEFAULT_SETTINGS)

  useEffect(() => {
    const a7 = window.a7
    let live = true
    a7.history.get().then((h) => {
      if (!live) return
      setHistory(h)
      setHistoryReady(true)
    }).catch(() => live && setHistoryReady(true))
    a7.sync.state().then((s) => live && setSync(s)).catch(() => undefined)
    a7.fb.info().then((i) => live && setFb(i)).catch(() => undefined)
    a7.update.state().then((s) => live && setUpdate(s)).catch(() => undefined)
    a7.settings.get().then((s) => live && setSettingsState(s)).catch(() => undefined)
    const offs = [a7.onHistory(setHistory), a7.onSync(setSync), a7.onFb(setFb), a7.onUpdate(setUpdate)]
    // Check GitHub Releases on its own: 5 s after start, then every 6 h. The toast shows the result.
    const checkUpdate = () => void a7.update.check().catch(() => undefined)
    const firstCheck = window.setTimeout(checkUpdate, 5000)
    const everyCheck = window.setInterval(checkUpdate, 6 * 60 * 60 * 1000)
    return () => {
      live = false
      offs.forEach((f) => f())
      window.clearTimeout(firstCheck)
      window.clearInterval(everyCheck)
    }
  }, [])

  const value = useMemo<AppData>(
    () => ({
      history,
      historyReady,
      sync,
      syncHealth,
      fb,
      update,
      settings,
      setSettings: (p) => {
        setSettingsState((s) => ({ ...s, ...p }))
        window.a7.settings.set(p).then(setSettingsState).catch(() => undefined)
      }
    }),
    [history, historyReady, sync, syncHealth, fb, update, settings]
  )
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>
}

export function useAppData(): AppData {
  const v = useContext(Ctx)
  if (!v) throw new Error('AppDataProvider missing')
  return v
}
