import { useEffect, useMemo, useRef, useState } from 'react'
import { getCurrentWindow } from '@tauri-apps/api/window'
import { Player } from './player/Player'
import type { PlayerEpisode } from './player/Player'
import type { History, SeriesDetail } from './shared-types'
import type { PlayRequest } from './hooks/nav'
import { fetchSeries, peekSeries } from './lib/seriesCache'
import { skipFor, errorText } from './lib/format'
import { useAppData } from './hooks/appData'
import { useOnline } from './hooks/downloads'
import { requestNav } from './lib/navBus'
import { requestConnect } from './lib/syncAlert'
import { AppBar, OfflineBanner, SearchBox, SyncStatus } from './components/AppBar'

const APP_TITLE = 'Anime Seven'

function setWindowTitle(t: string) {
  document.title = t
  void getCurrentWindow().setTitle(t).catch(() => undefined)
}

/** Full-window player for a PlayRequest coming from the screens. */
export function PlayerView({ req, mini, onExit }: { req: PlayRequest; mini: boolean; onExit: () => void }) {
  const [detail, setDetail] = useState<SeriesDetail | undefined>(() => peekSeries(req.seriesId))
  const [error, setError] = useState<string | null>(null)
  const [history, setHistory] = useState<History>({})
  const [ep, setEp] = useState(req.ep)
  const { sync } = useAppData()
  const online = useOnline()
  const [query, setQuery] = useState('')
  const inputRef = useRef<HTMLInputElement>(null)

  // Ctrl+K and "/" focus the search of this page's app bar (the hidden shell must not react to them)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null
      const typing = !!t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable || !!t.closest?.('[role="dialog"]'))
      const ctrlK = (e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k'
      const slash = e.key === '/' && !e.ctrlKey && !e.metaKey && !e.altKey && !typing
      if (!ctrlK && !slash) return
      e.preventDefault()
      e.stopImmediatePropagation()
      inputRef.current?.focus()
      inputRef.current?.select()
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [])

  const leaveTo = (r: Parameters<typeof requestNav>[0]) => {
    onExit()
    requestNav(r)
  }

  useEffect(() => {
    let live = true
    fetchSeries(req.seriesId)
      .then((d) => live && setDetail(d))
      .catch((e) => live && !detail && setError(errorText(e)))
    return () => {
      live = false
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [req.seriesId])

  useEffect(() => {
    let live = true
    void window.a7.history.get().then((h) => live && setHistory(h))
    const un = window.a7.onHistory((h) => setHistory(h))
    return () => {
      live = false
      un()
    }
  }, [])

  const skip = useMemo(() => skipFor(req.slug, history[req.slug], detail), [req.slug, history, detail])

  useEffect(() => {
    if (!detail) return
    const e = detail.episodes.find((x) => x.ep === ep)
    setWindowTitle(`${detail.title} · ${e?.label || `ตอนที่ ${ep}`}`)
  }, [detail, ep])
  useEffect(() => () => setWindowTitle(APP_TITLE), [])

  if (!detail) {
    return (
      <div className="player-ph">
        <button className="btn sec" onClick={onExit}>กลับ</button>
        <div className="ph-card">
          <p>{error ?? 'กำลังโหลด…'}</p>
        </div>
      </div>
    )
  }

  return (
    <div style={{ position: 'fixed', inset: 0 }}>
      <Player
        seriesId={detail.id}
        slug={req.slug}
        title={detail.title}
        subtitle={detail.youtube ? 'พากย์ไทย (YouTube)' : detail.fairy ? 'พากย์ไทย (FairyAnime)' : detail.fourhd ? 'พากย์ไทย (4hd.me)' : detail.hdr ? '123-HD' : detail.dub ? 'พากย์ไทย' : detail.sub ? 'ซับไทย' : undefined}
        episodes={detail.episodes as PlayerEpisode[]}
        ep={ep}
        startPos={req.startPos}
        skip={skip}
        youtube={detail.youtube}
        fourHd={detail.fourhd}
        fairy={detail.fairy}
        hdr={detail.hdr}
        seriesUrl={detail.sourceUrl}
        seriesPoster={detail.posterUrl || undefined}
        onOpenSeries={() => leaveTo({ view: { kind: 'series', id: detail.id } })}
        onConnectSync={() => {
          leaveTo({ view: { kind: 'settings' } })
          requestConnect()
        }}
        appBar={
          <AppBar
            onBack={onExit}
            onHome={() => leaveTo({ view: { kind: 'home' } })}
            status={<SyncStatus sync={sync} online={online} onClick={() => leaveTo({ view: { kind: 'settings' } })} />}
          >
            {!online ? (
              <OfflineBanner />
            ) : (
              <SearchBox
                value={query}
                inputRef={inputRef}
                onChange={setQuery}
                onSubmit={() => query.trim() && leaveTo({ view: { kind: 'search' }, query })}
                onClear={() => {
                  setQuery('')
                  inputRef.current?.focus()
                }}
                onEscape={() => inputRef.current?.blur()}
              />
            )}
          </AppBar>
        }
        mini={mini}
        onExit={onExit}
        onEpisodeChange={setEp}
      />
    </div>
  )
}
