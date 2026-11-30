import { invoke } from '@tauri-apps/api/core'
import Hls from 'hls.js'
import { useCallback, useEffect, useRef, useState } from 'react'
import type { SeriesCard, SeriesDetail } from '../shared-types'

/** Temporary dev screen: home cards -> series -> play with hls.js from a7.video(), plus a YouTube button.
 *  Every log line also goes to the backend (`debug_log` -> %TEMP%\a7-smoke.log). With A7_AUTOTEST=1 it runs itself. */

interface YTPlayer {
  loadVideoById(o: { videoId: string; startSeconds: number }): void
  getCurrentTime(): number
  getPlayerState(): number
  getDuration(): number
  destroy(): void
}
declare global {
  interface Window {
    YT?: { Player: new (el: HTMLElement, o: unknown) => YTPlayer }
    onYouTubeIframeAPIReady?: () => void
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

export function Smoke() {
  const [cards, setCards] = useState<SeriesCard[]>([])
  const [yt, setYt] = useState<SeriesCard[]>([])
  const [detail, setDetail] = useState<SeriesDetail | null>(null)
  const [lines, setLines] = useState<string[]>([])
  const videoRef = useRef<HTMLVideoElement>(null)
  const ytRef = useRef<HTMLDivElement>(null)
  const hlsRef = useRef<Hls | null>(null)
  const ytPlayer = useRef<YTPlayer | null>(null)

  const log = useCallback((s: string) => {
    const line = `${new Date().toISOString().slice(11, 19)} ${s}`
    setLines((l) => [...l.slice(-60), line])
    void invoke('debug_log', { msg: line }).catch(() => undefined)
  }, [])

  const openSeries = useCallback(
    async (id: number) => {
      try {
        const d = await window.a7.series(id)
        setDetail(d)
        log(`series ${id}: "${d.title}" ${d.episodes.length} eps slug=${d.slug}`)
        return d
      } catch (e) {
        log(`series ${id} FAILED ${String(e)}`)
      }
    },
    [log]
  )

  const playPlayId = useCallback(
    async (playId: number, label: string) => {
      const v = videoRef.current!
      hlsRef.current?.destroy()
      try {
        const info = await window.a7.video(playId)
        log(`video(${playId}) ${label} -> ${info.src}`)
        const hls = new Hls({ enableWorker: true })
        hlsRef.current = hls
        hls.on(Hls.Events.ERROR, (_e, d) => log(`hls error fatal=${d.fatal} ${d.type}/${d.details}`))
        hls.loadSource(info.src)
        hls.attachMedia(v)
        v.muted = true
        await v.play().catch((e) => log(`play() rejected: ${String(e)}`))
      } catch (e) {
        log(`video(${playId}) FAILED ${String(e)}`)
      }
    },
    [log]
  )

  const loadYtApi = useCallback(
    () =>
      new Promise<void>((resolve, reject) => {
        if (window.YT?.Player) return resolve()
        window.onYouTubeIframeAPIReady = () => resolve()
        const s = document.createElement('script')
        s.src = 'https://www.youtube.com/iframe_api'
        s.onerror = () => reject(new Error('iframe_api failed to load'))
        document.head.appendChild(s)
      }),
    []
  )

  const playYoutube = useCallback(
    async (videoId: string) => {
      try {
        await loadYtApi()
        ytPlayer.current?.destroy()
        const host = document.createElement('div')
        ytRef.current!.replaceChildren(host)
        log(`yt origin=${location.origin} loading ${videoId}`)
        ytPlayer.current = new window.YT!.Player(host, {
          width: '100%',
          height: '100%',
          playerVars: { controls: 1, playsinline: 1, rel: 0, origin: location.origin },
          events: {
            onReady: () => {
              log('yt onReady')
              ytPlayer.current!.loadVideoById({ videoId, startSeconds: 0 })
            },
            onStateChange: (e: { data: number }) => log(`yt state=${e.data}`),
            onError: (e: { data: number }) => log(`yt ERROR code=${e.data}`)
          }
        })
      } catch (e) {
        log(`yt FAILED ${String(e)}`)
      }
    },
    [loadYtApi, log]
  )

  useEffect(() => {
    // periodic video status line
    const t = setInterval(() => {
      const v = videoRef.current
      if (v && v.currentSrc) log(`video t=${v.currentTime.toFixed(2)} ready=${v.readyState} paused=${v.paused} ${v.videoWidth}x${v.videoHeight}`)
      const p = ytPlayer.current
      if (p?.getCurrentTime) log(`yt t=${p.getCurrentTime().toFixed(2)} state=${p.getPlayerState()} dur=${p.getDuration()}`)
    }, 3000)
    return () => clearInterval(t)
  }, [log])

  useEffect(() => {
    let off = () => {}
    ;(async () => {
      log(`a7 appVersion=${window.a7.appVersion()} origin=${location.origin} ua=${navigator.userAgent}`)
      window.a7.home().then(
        (c) => {
          setCards(c)
          log(`home: ${c.length} cards`)
        },
        (e) => log(`home FAILED ${String(e)}`)
      )
      window.a7.ytCatalog().then((c) => {
        setYt(c)
        log(`ytCatalog: ${c.length} series`)
      })
      off = window.a7.onHistory((h) => log(`history event: ${Object.keys(h).length} slugs`))
      const auto = await invoke<boolean>('debug_autotest').catch(() => false)
      if (!auto) return
      log('AUTOTEST start')
      const d = await openSeries(3113)
      const last = d?.episodes.at(-1)
      if (last) await playPlayId(last.playId, `ep ${last.ep}`)
      await sleep(14000)
      const v = videoRef.current!
      log(`AUTOTEST hls result: currentTime=${v.currentTime.toFixed(2)} readyState=${v.readyState} paused=${v.paused} size=${v.videoWidth}x${v.videoHeight}`)
      hlsRef.current?.destroy()
      v.pause()
      await playYoutube('F0mucq3YryM')
      await sleep(18000)
      const p = ytPlayer.current
      log(`AUTOTEST yt result: currentTime=${p?.getCurrentTime().toFixed(2)} state=${p?.getPlayerState()}`)
      // exercise a7 history + search from the page too
      await window.a7.history.progress('smoke-test', { ep: 1, pos: 12.5, dur: 100 })
      const h = await window.a7.history.get()
      log(`AUTOTEST history: smoke-test=${JSON.stringify(h['smoke-test'])}`)
      await window.a7.history.remove('smoke-test')
      await invoke('debug_exit')
    })()
    return () => off()
  }, [log, openSeries, playPlayId, playYoutube])

  return (
    <div style={{ font: '13px system-ui, "Noto Sans Thai", sans-serif', color: '#eee', background: '#0a0a0b', minHeight: '100vh', display: 'grid', gridTemplateColumns: '1fr 560px', gap: 16, padding: 16 }}>
      <div>
        <h3>Home ({cards.length})</h3>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', maxHeight: 280, overflow: 'auto' }}>
          {cards.map((c) => (
            <button key={c.id} onClick={() => openSeries(c.id)} style={{ width: 100, background: '#18181b', color: '#eee', border: 0, padding: 4, textAlign: 'left' }}>
              <img src={c.posterUrl} width={92} height={130} style={{ objectFit: 'cover' }} />
              <div style={{ fontSize: 11 }}>{c.title}</div>
            </button>
          ))}
        </div>
        <h3>YouTube ({yt.length})</h3>
        {yt.map((c) => (
          <button key={c.id} onClick={() => openSeries(c.id)}>
            {c.title}
          </button>
        ))}{' '}
        <button id="yt-btn" onClick={() => playYoutube('F0mucq3YryM')}>
          Play Dr. STONE ep 1 (YouTube)
        </button>
        {detail && (
          <>
            <h3>
              {detail.title} — {detail.episodes.length} episodes
            </h3>
            <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap', maxHeight: 160, overflow: 'auto' }}>
              {detail.episodes.map((e) => (
                <button
                  key={e.ep}
                  onClick={() => (detail.youtube ? playYoutube(new URL(e.url).searchParams.get('v')!) : playPlayId(e.playId, `ep ${e.ep}`))}
                >
                  {e.ep}
                </button>
              ))}
            </div>
          </>
        )}
        <pre style={{ background: '#111', padding: 8, height: 200, overflow: 'auto', fontSize: 11 }}>{lines.join('\n')}</pre>
      </div>
      <div>
        <video ref={videoRef} controls muted style={{ width: '100%', background: '#000', aspectRatio: '16/9' }} />
        <div ref={ytRef} style={{ width: '100%', aspectRatio: '16/9', background: '#000', marginTop: 8 }} />
      </div>
    </div>
  )
}
