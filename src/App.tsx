import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ArrowLeft, Search, WifiOff, X } from 'lucide-react'
import { AppDataProvider, useAppData } from './hooks/appData'
import { NavCtx, type FlashOpts, type Nav, type PlayRequest, type View } from './hooks/nav'
import { useDl, useOnline } from './hooks/downloads'
import { runningPercent } from './lib/downloads'
import { liveCount } from './lib/format'
import { Sidebar } from './components/Sidebar'
import { Toasts, type FlashState } from './components/Toasts'
import { HomeScreen } from './screens/Home'
import { SeriesScreen } from './screens/Series'
import { SearchScreen } from './screens/Search'
import { SettingsScreen } from './screens/Settings'
import { DownloadsScreen } from './screens/Downloads'
import { PlayerPlaceholder } from './screens/PlayerPlaceholder'

export interface AppProps {
  /**
   * Called when an episode should be opened. If omitted the dev placeholder player is shown.
   * The real app replaces this with its own player view.
   */
  onPlay?: (r: PlayRequest) => void
}

export default function App(props: AppProps) {
  return (
    <AppDataProvider>
      <Shell {...props} />
    </AppDataProvider>
  )
}

function Shell({ onPlay: onPlayProp }: AppProps) {
  const { sync, update, history } = useAppData()
  const [stack, setStack] = useState<View[]>([{ kind: 'home' }])
  const [query, setQuery] = useState('')
  const [submitTick, setSubmitTick] = useState(0)
  const [player, setPlayer] = useState<PlayRequest | null>(null)
  const [flashMsg, setFlashMsg] = useState<FlashState | null>(null)
  const flashSeq = useRef(0)
  const dl = useDl()
  const online = useOnline()
  const inputRef = useRef<HTMLInputElement>(null)
  const mainRef = useRef<HTMLElement>(null)
  const view = stack[stack.length - 1]

  const flash = useCallback((msg: string, opts?: FlashOpts) => {
    flashSeq.current += 1
    setFlashMsg({ id: flashSeq.current, msg, ...opts })
  }, [])
  useEffect(() => {
    if (!flashMsg) return
    const t = setTimeout(() => setFlashMsg(null), flashMsg.ms ?? 5000)
    return () => clearTimeout(t)
  }, [flashMsg])

  const goRoot = useCallback((v: View) => setStack([v]), [])
  const push = useCallback((v: View) => setStack((s) => [...s, v]), [])
  const back = useCallback(() => {
    if (player) {
      setPlayer(null)
      return
    }
    setStack((s) => {
      if (s.length <= 1) return s
      if (s[s.length - 1].kind === 'search') setQuery('')
      return s.slice(0, -1)
    })
  }, [player])
  const focusSearch = useCallback(() => {
    setStack((s) => (s[s.length - 1].kind === 'search' ? s : [...s, { kind: 'search' }]))
    requestAnimationFrame(() => {
      inputRef.current?.focus()
      inputRef.current?.select()
    })
  }, [])
  const onPlay = useCallback((r: PlayRequest) => {
    if (onPlayProp) onPlayProp(r)
    else setPlayer(r)
  }, [onPlayProp])

  // global keys: Ctrl+K, Alt+Left, mouse back button
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        focusSearch()
      } else if (e.altKey && e.key === 'ArrowLeft') {
        e.preventDefault()
        back()
      }
    }
    const onMouse = (e: MouseEvent) => {
      if (e.button === 3) {
        e.preventDefault()
        back()
      }
    }
    window.addEventListener('keydown', onKey)
    window.addEventListener('mouseup', onMouse)
    return () => {
      window.removeEventListener('keydown', onKey)
      window.removeEventListener('mouseup', onMouse)
    }
  }, [back, focusSearch])

  // a new view starts at the top
  useEffect(() => {
    mainRef.current?.scrollTo({ top: 0 })
  }, [view])

  const nav = useMemo<Nav>(
    () => ({
      view, canBack: stack.length > 1 || !!player, goRoot, push, back, onPlay, query, setQuery, submitTick, focusSearch
    }),
    [view, stack.length, player, goRoot, push, back, onPlay, query, submitTick, focusSearch]
  )

  if (player) {
    return (
      <NavCtx.Provider value={nav}>
        <PlayerPlaceholder req={player} onBack={() => setPlayer(null)} />
      </NavCtx.Provider>
    )
  }

  const showTopbar = view.kind !== 'settings' && view.kind !== 'downloads'

  return (
    <NavCtx.Provider value={nav}>
      <div className="body">
        <Sidebar
          view={view}
          sync={sync}
          update={update}
          seriesCount={liveCount(history)}
          online={online}
          dlPercent={runningPercent(dl)}
          onGo={goRoot}
          onSearch={() => {
            goRoot({ kind: 'search' })
            requestAnimationFrame(() => inputRef.current?.focus())
          }}
        />
        <main className="main" ref={mainRef} id="main" tabIndex={-1}>
          {showTopbar && (
            <header className="topbar">
              {stack.length > 1 && (
                <button className="ib" aria-label="กลับ" title="กลับ (Alt + ←)" onClick={back}>
                  <ArrowLeft size={20} />
                </button>
              )}
              {!online ? (
                <div className="offl" role="status">
                  <WifiOff size={16} /><b>ไม่มีเน็ต</b>· เล่นได้เฉพาะตอนที่โหลดไว้
                </div>
              ) : (
              <form
                className="searchbox"
                role="search"
                onSubmit={(e) => {
                  e.preventDefault()
                  if (view.kind !== 'search') push({ kind: 'search' })
                  setSubmitTick((n) => n + 1)
                }}
              >
                <Search size={16} />
                <input
                  ref={inputRef}
                  type="text"
                  value={query}
                  placeholder="ค้นหาเรื่องจาก anime-seven"
                  aria-label="ค้นหาเรื่อง"
                  spellCheck={false}
                  onChange={(e) => {
                    setQuery(e.target.value)
                    if (view.kind !== 'search') push({ kind: 'search' })
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Escape') {
                      if (query) setQuery('')
                      else inputRef.current?.blur()
                    }
                  }}
                />
                {query ? (
                  <button type="button" className="clr" aria-label="ล้างคำค้น" onClick={() => { setQuery(''); inputRef.current?.focus() }}>
                    <X size={16} />
                  </button>
                ) : (
                  <span className="k" aria-hidden="true">Ctrl K</span>
                )}
              </form>
              )}
            </header>
          )}
          {view.kind === 'home' && <HomeScreen flash={flash} />}
          {view.kind === 'series' && <SeriesScreen key={view.id} id={view.id} flash={flash} />}
          {view.kind === 'search' && <SearchScreen />}
          {view.kind === 'settings' && <SettingsScreen />}
          {view.kind === 'downloads' && <DownloadsScreen flash={flash} />}
        </main>
      </div>
      <Toasts
        update={update}
        sync={sync}
        onRetrySync={() => void window.a7.sync.pull()}
        flash={flashMsg}
        onDismissFlash={() => setFlashMsg(null)}
      />
    </NavCtx.Provider>
  )
}
