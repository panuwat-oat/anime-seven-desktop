import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useAppData } from './hooks/appData'
import { NAV_EVENT, type NavRequest } from './lib/navBus'
import { NavCtx, type FlashOpts, type Nav, type PlayRequest, type View } from './hooks/nav'
import { useDl, useOnline } from './hooks/downloads'
import { runningPercent } from './lib/downloads'
import { AppBar, OfflineBanner, SearchBox, SyncStatus } from './components/AppBar'
import { Sidebar } from './components/Sidebar'
import { Toasts, type FlashState } from './components/Toasts'
import { dismissNewEpToast, useNewEpisodeChecker, useNewEpToast, type NewEpToast } from './lib/newEpisodeCheck'
import { fetchSeries, peekSeries } from './lib/seriesCache'
import { epOf } from './lib/entries'
import { resumeTarget } from './lib/resume'
import { errorText } from './lib/format'
import { requestConnect } from './lib/syncAlert'
import { HomeScreen, requestHomeFilter } from './screens/Home'
import { SeriesScreen } from './screens/Series'
import { SearchScreen } from './screens/Search'
import { SettingsScreen } from './screens/Settings'
import { DownloadsScreen } from './screens/Downloads'
import { StatsScreen } from './screens/Stats'
import { PlayerPlaceholder } from './screens/PlayerPlaceholder'

export interface AppProps {
  /**
   * Called when an episode should be opened. If omitted the dev placeholder player is shown.
   * The real app replaces this with its own player view.
   */
  onPlay?: (r: PlayRequest) => void
}

/** Typing into a field (or inside a dialog / menu): single-key shortcuts such as `/` must leave it alone. */
function isTyping(t: EventTarget | null): boolean {
  const el = t as HTMLElement | null
  if (!el || !el.tagName) return false
  if (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable) return true
  return !!el.closest('[role="dialog"],[role="menu"]')
}

/** Needs an `AppDataProvider` above it (Root provides one shared with the watch page). */
export default function App(props: AppProps) {
  return <Shell {...props} />
}

function Shell({ onPlay: onPlayProp }: AppProps) {
  const { sync, syncHealth, update, history, historyReady } = useAppData()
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
  useNewEpisodeChecker(history, historyReady)
  const newEp = useNewEpToast()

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

  /** "ดูเลย" on the new-episode toast: one series = resume it like the card picture, several = the ดูต่อ list. */
  const goNewEp = useCallback(async (t: NewEpToast) => {
    dismissNewEpToast(t.id)
    if (t.targets.length !== 1) {
      goRoot({ kind: 'home' })
      requestHomeFilter('continue')
      return
    }
    const { slug, seriesId } = t.targets[0]
    const rec = history[slug]
    if (!rec) return
    try {
      const d = peekSeries(seriesId) ?? (await fetchSeries(seriesId))
      const r = resumeTarget(rec, d)
      onPlay({ seriesId: d.id, slug: d.slug || slug, ep: r.ep, playId: epOf(d, r.ep)?.playId ?? 0, startPos: r.startPos })
    } catch (err) {
      flash(errorText(err))
    }
  }, [goRoot, history, onPlay, flash])

  // global keys: Ctrl+K and / (search), Alt+Left, mouse back button
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        focusSearch()
      } else if (e.key === '/' && !e.ctrlKey && !e.metaKey && !e.altKey && !isTyping(e.target)) {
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

  // the watch page asks for a screen (series page, search, settings, home) after leaving the player
  useEffect(() => {
    const onNav = (e: Event) => {
      const r = (e as CustomEvent<NavRequest>).detail
      if (!r) return
      if (r.view.kind === 'series') {
        setStack((s) => [...s, r.view])
      } else if (r.view.kind === 'search') {
        setQuery(r.query ?? '')
        setStack((s) => (s[s.length - 1].kind === 'search' ? s : [...s, { kind: 'search' }]))
        setSubmitTick((n) => n + 1)
      } else {
        setStack([r.view])
      }
    }
    window.addEventListener(NAV_EVENT, onNav)
    return () => window.removeEventListener(NAV_EVENT, onNav)
  }, [])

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

  const searchGo = () => {
    if (view.kind !== 'search') push({ kind: 'search' })
    setSubmitTick((n) => n + 1)
  }

  return (
    <NavCtx.Provider value={nav}>
      <AppBar
        onBack={stack.length > 1 ? back : undefined}
        onHome={() => goRoot({ kind: 'home' })}
        status={<SyncStatus sync={sync} online={online} onClick={() => goRoot({ kind: 'settings' })} />}
      >
        {!online ? (
          <OfflineBanner />
        ) : (
          <SearchBox
            value={query}
            inputRef={inputRef}
            onChange={(v) => {
              setQuery(v)
              if (view.kind !== 'search') push({ kind: 'search' })
            }}
            onSubmit={searchGo}
            onClear={() => {
              setQuery('')
              inputRef.current?.focus()
            }}
            onEscape={() => inputRef.current?.blur()}
          />
        )}
      </AppBar>
      <div className="body">
        <Sidebar view={view} sync={sync} update={update} dlPercent={runningPercent(dl)} onGo={goRoot} />
        <main className="main" ref={mainRef} id="main" tabIndex={-1}>
          <div className="screen" key={view.kind === 'series' ? `series-${view.id}` : view.kind}>
            {view.kind === 'home' && <HomeScreen flash={flash} />}
            {view.kind === 'series' && <SeriesScreen id={view.id} flash={flash} />}
            {view.kind === 'search' && <SearchScreen />}
            {view.kind === 'settings' && <SettingsScreen />}
            {view.kind === 'downloads' && <DownloadsScreen flash={flash} />}
            {view.kind === 'stats' && <StatsScreen flash={flash} />}
          </div>
        </main>
      </div>
      <Toasts
        update={update}
        sync={sync}
        syncHealth={syncHealth}
        onRetrySync={() => void window.a7.sync.pull().catch(() => undefined)}
        onConnectSync={() => {
          goRoot({ kind: 'settings' })
          requestConnect()
        }}
        flash={flashMsg}
        onDismissFlash={() => setFlashMsg(null)}
        newEp={newEp}
        onNewEpGo={(t) => void goNewEp(t)}
        onNewEpClose={(t) => dismissNewEpToast(t.id)}
      />
    </NavCtx.Provider>
  )
}
