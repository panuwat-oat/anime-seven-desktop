import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import {
  ArrowLeft, Gauge, Hd, Languages, List, Maximize, Maximize2, Minimize, Pause, PictureInPicture2, Pin, PinOff, Play, RotateCcw,
  RotateCw, Scissors, SkipForward, Undo2, Volume1, Volume2, VolumeX, X
} from 'lucide-react'
import { PlayerController, INITIAL_UI, type PlayerProps } from './controller'
import { HlsEngine } from './hlsEngine'
import { YouTubeEngine } from './youtubeEngine'
import { EpisodeColumn, ErrorView, LoadingView, NextCard, ShortcutsDialog, Timeline } from './parts'
import { WatchInfo } from './WatchInfo'
import { episodeColumnVisible, watchLayout, COMPACT_W } from './layout'
import { hasQualityChoice, qualityButtonLabel, qualityOptions } from './quality'
import { PLAYBACK_RATES, formatRate, formatTime } from './format'

export type { PlayerProps, PlayerEpisode, SkipTimes } from './controller'

const IDLE_MS = 3000

export function Player(props: PlayerProps) {
  const a7 = window.a7
  if (!a7) throw new Error('window.a7 is not available')
  const mediaRef = useRef<HTMLDivElement>(null)
  const rootRef = useRef<HTMLDivElement>(null)
  const [ctl, setCtl] = useState<PlayerController | null>(null)
  const ui = useSyncExternalStore(
    ctl ? ctl.subscribe : noopSubscribe,
    ctl ? ctl.getSnapshot : () => INITIAL_UI
  )
  const propsRef = useRef(props)
  propsRef.current = props

  // window-level UI state
  const [active, setActive] = useState(true)
  const [miniState, setMiniState] = useState(!!props.mini)
  const [pinned, setPinned] = useState(true)
  const [fs, setFs] = useState(false)
  const [shortcuts, setShortcuts] = useState(false)
  const [rateMenu, setRateMenu] = useState(false)
  const [audioMenu, setAudioMenu] = useState(false)
  const [qualityMenu, setQualityMenu] = useState(false)
  const [dragging, setDragging] = useState(false)
  const [fsHint, setFsHint] = useState(false)
  const [width, setWidth] = useState(1280)
  const idleTimer = useRef<number | undefined>(undefined)
  const clickTimer = useRef<number | undefined>(undefined)

  // ---- engine + controller lifecycle (one per mount; episode switches happen inside)
  useEffect(() => {
    const host = mediaRef.current
    if (!host || !window.a7) return
    const engine = propsRef.current.youtube ? new YouTubeEngine(host) : new HlsEngine(host)
    const c = new PlayerController(window.a7, engine, propsRef.current)
    setCtl(c)
    void c.start()
    const onUnload = () => c.saveProgress()
    window.addEventListener('beforeunload', onUnload)
    return () => {
      window.removeEventListener('beforeunload', onUnload)
      c.destroy()
      setCtl(null)
    }
  }, [])

  useEffect(() => {
    ctl?.setProps(props)
  })

  useEffect(() => props.mini == null ? undefined : setMiniState(props.mini), [props.mini])

  useEffect(() => {
    const el = rootRef.current
    if (!el) return
    const ro = new ResizeObserver(() => setWidth(el.clientWidth))
    ro.observe(el)
    setWidth(el.clientWidth)
    return () => ro.disconnect()
  }, [])

  const compact = miniState || width < COMPACT_W
  const showPanel = episodeColumnVisible({ panelOpen: ui.panelOpen, compact, width, episodes: props.episodes.length })
  const layout = watchLayout({ hasChrome: !!props.appBar, compact, fs, theater: ui.theater })
  const pageMode = layout !== 'classic'

  // ---- controls auto-hide (3 s without mouse movement)
  const poke = useCallback(() => {
    setActive(true)
    window.clearTimeout(idleTimer.current)
    idleTimer.current = window.setTimeout(() => setActive(false), IDLE_MS)
  }, [])
  useEffect(() => {
    poke()
    return () => window.clearTimeout(idleTimer.current)
  }, [poke])

  const exit = useCallback(() => {
    ctl?.saveProgress()
    propsRef.current.onExit()
  }, [ctl])

  const toggleFs = useCallback(
    async (on?: boolean) => {
      const next = on ?? !fs
      try {
        const res = await a7.win.fullscreen(next)
        setFs(typeof res === 'boolean' ? res : next)
        if (next) {
          setFsHint(true)
          window.setTimeout(() => setFsHint(false), 3000)
        }
      } catch {
        /* window refused */
      }
    },
    [a7, fs]
  )

  const toggleMini = useCallback(
    (on?: boolean) => {
      const next = on ?? !miniState
      setMiniState(next)
      void a7.win.mini(next)
      if (next) {
        setPinned(true)
        void a7.win.pin(true)
      } else {
        void a7.win.pin(false)
      }
    },
    [a7, miniState]
  )

  const togglePin = () => {
    const next = !pinned
    setPinned(next)
    void a7.win.pin(next)
  }

  const setRate = (r: number) => ctl?.setRate(r)

  // ---- keyboard
  useEffect(() => {
    if (!ctl) return
    const onKey = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey) return
      const t = e.target as HTMLElement | null
      if (t?.closest?.('[role="dialog"]')) return // a dialog (skip times) owns the keyboard
      const tag = t?.tagName
      const isRange = tag === 'INPUT' && (t as HTMLInputElement).type === 'range'
      if ((tag === 'INPUT' && !isRange) || tag === 'TEXTAREA' || tag === 'SELECT' || t?.isContentEditable) return
      if (isRange && e.key.startsWith('Arrow')) return
      const s = ctl.getSnapshot()
      const k = e.key
      let handled = true
      switch (k) {
        case ' ':
          ctl.togglePlay()
          break
        case 'ArrowLeft':
          ctl.seekBy(-10)
          ctl.flash('−10 วิ')
          break
        case 'ArrowRight':
          ctl.seekBy(10)
          ctl.flash('+10 วิ')
          break
        case 'ArrowUp': {
          ctl.setVolume(Math.round((s.volume + 0.1) * 10) / 10)
          ctl.flash(`เสียง ${Math.round(ctl.getSnapshot().volume * 100)}%`)
          break
        }
        case 'ArrowDown': {
          ctl.setVolume(Math.round((s.volume - 0.1) * 10) / 10)
          ctl.flash(`เสียง ${Math.round(ctl.getSnapshot().volume * 100)}%`)
          break
        }
        case 's': case 'S':
          ctl.seekBy(85)
          ctl.flash('+85 วิ')
          break
        case 'Enter':
          if (!ctl.triggerPillAction()) handled = false
          break
        case 'n': case 'N': ctl.next(); break
        case 'p': case 'P': ctl.prev(); break
        case 'b': case 'B':
          ctl.seekTo(0)
          ctl.flash('กลับต้นตอน')
          break
        case 'f': case 'F': void toggleFs(); break
        case 'm': case 'M':
          ctl.toggleMute()
          ctl.flash(ctl.getSnapshot().muted ? 'ปิดเสียง' : 'เปิดเสียง')
          break
        case '[': case ']': {
          ctl.setRate(s.rate + (k === ']' ? 0.25 : -0.25))
          ctl.flash(formatRate(ctl.getSnapshot().rate))
          break
        }
        case 'o': case 'O': ctl.markOpEnd(); break
        case 'e': case 'E': ctl.markEdStart(); break
        case 'i': case 'I': toggleMini(); break
        case 'l': case 'L': ctl.setPanelOpen(!s.panelOpen); break
        case 't': case 'T':
          if (!pageMode) {
            handled = false
            break
          }
          ctl.setTheater(!s.theater)
          ctl.flash(s.theater ? 'โหมดปกติ' : 'โหมดโรงหนัง')
          break
        case '?': setShortcuts((v) => !v); break
        case 'Escape':
          if (s.upNext) ctl.cancelUpNext()
          else if (shortcuts) setShortcuts(false)
          else if (rateMenu) setRateMenu(false)
          else if (audioMenu) setAudioMenu(false)
          else if (qualityMenu) setQualityMenu(false)
          else if (fs) void toggleFs(false)
          else handled = false
          break
        default:
          handled = false
      }
      if (handled) {
        e.preventDefault()
        poke()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [ctl, fs, shortcuts, rateMenu, audioMenu, qualityMenu, pageMode, toggleFs, toggleMini, poke])

  // ---- global media keys (work while the app is in the background)
  useEffect(() => {
    if (!ctl) return
    return a7.onMediaKey((k) => {
      if (k === 'playpause') ctl.togglePlay()
      else if (k === 'next') ctl.next()
      else if (k === 'prev') ctl.prev()
    })
  }, [a7, ctl])

  // close the speed menu on outside click
  useEffect(() => {
    if (!rateMenu && !audioMenu && !qualityMenu) return
    const close = (e: MouseEvent) => {
      const inside = (e.target as HTMLElement).closest<HTMLElement>('.rate-wrap')?.dataset.menu
      if (inside !== 'rate') setRateMenu(false)
      if (inside !== 'audio') setAudioMenu(false)
      if (inside !== 'quality') setQualityMenu(false)
    }
    window.addEventListener('mousedown', close)
    return () => window.removeEventListener('mousedown', close)
  }, [rateMenu, audioMenu, qualityMenu])

  // single click = play/pause, double click = fullscreen (single click delayed so a double does not toggle twice)
  const onSurfaceClick = () => {
    if (!ctl || ui.phase !== 'ready') return
    window.clearTimeout(clickTimer.current)
    clickTimer.current = window.setTimeout(() => ctl.togglePlay(), 220)
  }
  const onSurfaceDouble = () => {
    window.clearTimeout(clickTimer.current)
    void toggleFs()
  }

  // after a pointer click on a button drop focus so Space keeps meaning play/pause (keyboard focus stays visible)
  const onClickCapture = (e: React.MouseEvent) => {
    const b = (e.target as HTMLElement).closest('button')
    if (b && e.detail > 0) window.setTimeout(() => b.blur(), 0)
  }

  const hideControls = !active && ui.playing && !rateMenu && !audioMenu && !qualityMenu && !dragging && !shortcuts && !ui.upNext
  const ready = ui.phase === 'ready'
  const ad = ui.adShowing
  const title = ui.seriesTitle || props.title
  const epName = ui.epLabel || `ตอนที่ ${ui.ep}`
  const VolIcon = ui.muted || ui.volume === 0 ? VolumeX : ui.volume < 0.5 ? Volume1 : Volume2

  const timeline = (thin: boolean) => (
    <Timeline
      pos={ui.pos}
      dur={ui.dur}
      buffered={ui.buffered}
      introStart={ui.introStart}
      introEnd={ui.introEnd}
      outroSkip={ui.outroSkip}
      previewAt={ui.hasPreview && ctl ? (t) => ctl.previewAt(t) : undefined}
      onSeek={(s) => ctl?.seekTo(s)}
      onDragChange={setDragging}
      thin={thin}
      label="ตำแหน่งวิดีโอ"
    />
  )

  return (
    <div
      ref={rootRef}
      className={'a7p' + (compact ? ' compact' : '') + (fs ? ' fs' : '') + (pageMode ? ' page' : '') + (layout === 'theater' ? ' theater' : '') + (showPanel ? '' : ' nopanel')}
      onClickCapture={onClickCapture}
    >
      {pageMode && props.appBar}
      <div className="player">
        <div className="wmain">
        <div className="vidbox">
        <div
          className={'vid' + (hideControls ? ' idle' : '') + (ad ? ' ad' : '')}
          onMouseMove={poke}
          onMouseDown={poke}
        >
          <div className="media" ref={mediaRef} />
          {ui.phase === 'loading' && ui.poster && <div className="poster" style={{ backgroundImage: `url("${ui.poster}")` }} />}

          {/* click surface (play/pause, double-click fullscreen); let clicks through YouTube's own ads */}
          {ready && <div className="surface" onClick={onSurfaceClick} onDoubleClick={onSurfaceDouble} />}

          {ui.phase === 'loading' && <LoadingView ui={ui} youtube={!!props.youtube} onBack={exit} />}
          {ui.phase === 'error' && <ErrorView ui={ui} onRetry={() => ctl?.retry()} onBack={exit} />}

          {ready && ad && (
            <div className="adbar">
              <button className="ib" onClick={exit} aria-label="กลับ"><ArrowLeft size={20} /></button>
              <span>โฆษณาของ YouTube</span>
            </div>
          )}

          {ready && !ad && !compact && (
            <>
              <div className="grad-t" />
              <div className="grad-b" />
              <div className="layer">
                <div className="ptop">
                  <button className="ib" onClick={exit} aria-label="กลับ"><ArrowLeft size={20} /></button>
                  <div className="t">
                    <b>{title} · {epName}</b>
                    {ui.subtitle && <span>{ui.subtitle}</span>}
                  </div>
                </div>
                <div className="pbar">
                  {timeline(false)}
                  <div className="ctl">
                    <button className="ib" onClick={() => ctl?.togglePlay()} aria-label={ui.playing ? 'หยุด' : 'เล่น'}>
                      {ui.playing ? <Pause size={24} fill="currentColor" /> : <Play size={24} fill="currentColor" />}
                    </button>
                    <button className="ib" onClick={() => ctl?.seekBy(-10)} aria-label="ย้อน 10 วิ"><RotateCcw size={20} /></button>
                    <button className="ib" onClick={() => ctl?.seekBy(10)} aria-label="ข้าม 10 วิ"><RotateCw size={20} /></button>
                    <button className="ib" onClick={() => ctl?.next()} disabled={ui.nextEp == null} aria-label="ตอนถัดไป">
                      <SkipForward size={20} fill="currentColor" />
                    </button>
                    <div
                      className="vol"
                      ref={(el) => {
                        // mouse wheel over the volume control: up = louder, down = quieter (5% per notch).
                        // native listener because React's onWheel is passive and cannot preventDefault.
                        if (!el || !ctl) return
                        const onWheel = (e: WheelEvent) => {
                          e.preventDefault()
                          if (e.deltaY === 0) return
                          const s = ctl.getSnapshot()
                          const cur = s.muted ? 0 : s.volume
                          ctl.setVolume(Math.round((cur + (e.deltaY < 0 ? 0.05 : -0.05)) * 100) / 100)
                          ctl.flash(`เสียง ${Math.round(ctl.getSnapshot().volume * 100)}%`)
                        }
                        el.addEventListener('wheel', onWheel, { passive: false })
                        return () => el.removeEventListener('wheel', onWheel)
                      }}
                    >
                      <button className="ib" onClick={() => ctl?.toggleMute()} aria-label={ui.muted ? 'เปิดเสียง' : 'ปิดเสียง'}>
                        <VolIcon size={20} />
                      </button>
                      <input
                        type="range"
                        className="vslider"
                        min={0}
                        max={1}
                        step={0.02}
                        value={ui.muted ? 0 : ui.volume}
                        aria-label="ระดับเสียง"
                        style={{ ['--v' as string]: `${(ui.muted ? 0 : ui.volume) * 100}%` }}
                        onChange={(e) => ctl?.setVolume(+e.target.value)}
                      />
                    </div>
                    <span className="tm">{formatTime(ui.pos)} / {formatTime(ui.dur)}</span>
                    <span className="sp" />
                    <button className="chip" onClick={() => ctl?.seekBy(85)}>+85 วิ</button>
                    <button className="chip op" onClick={() => ctl?.markOpEnd()} title="ตั้งจุด OP จบ (O)" aria-label="ตั้งจุด OP จบ">
                      <Scissors size={14} /><span className="lbl">OP จบ</span>
                    </button>
                    <button className="chip ed" onClick={() => ctl?.markEdStart()} title="ตั้งจุด ED เริ่ม (E)" aria-label="ตั้งจุด ED เริ่ม">
                      <Scissors size={14} /><span className="lbl">ED เริ่ม</span>
                    </button>
                    {hasQualityChoice(ui.qualityLevels) && (
                      <div className="rate-wrap" data-menu="quality">
                        <button
                          className="chip"
                          aria-haspopup="menu"
                          aria-expanded={qualityMenu}
                          aria-label="ความชัดวิดีโอ"
                          title="ความชัดวิดีโอ"
                          onClick={() => {
                            setRateMenu(false)
                            setAudioMenu(false)
                            setQualityMenu((v) => !v)
                          }}
                        >
                          <Hd size={14} />{qualityButtonLabel(ui.qualityLevels, ui.qualitySel, ui.qualityCur)}
                        </button>
                        {qualityMenu && (
                          <div className="menu qmenu" role="menu" aria-label="ความชัดวิดีโอ">
                            {qualityOptions(ui.qualityLevels, ui.qualitySel, ui.qualityCur).map((o) => (
                              <button
                                key={o.index}
                                role="menuitemradio"
                                aria-checked={o.selected}
                                className={o.selected ? 'on' : ''}
                                onClick={() => {
                                  ctl?.setQuality(o.index)
                                  setQualityMenu(false)
                                }}
                              >
                                <span>{o.label}</span>
                                {o.note && <small>{o.note}</small>}
                              </button>
                            ))}
                          </div>
                        )}
                      </div>
                    )}
                    {ui.audioTracks.length > 1 && (
                      <div className="rate-wrap" data-menu="audio">
                        <button
                          className="chip"
                          aria-haspopup="menu"
                          aria-expanded={audioMenu}
                          aria-label="ภาษาเสียง"
                          title="ภาษาเสียง"
                          onClick={() => {
                            setRateMenu(false)
                            setQualityMenu(false)
                            setAudioMenu((v) => !v)
                          }}
                        >
                          <Languages size={14} />{ui.audioTracks.find((t) => t.id === ui.audioTrack)?.name ?? 'เสียง'}
                        </button>
                        {audioMenu && (
                          <div className="menu" role="menu" aria-label="ภาษาเสียง">
                            {ui.audioTracks.map((t) => (
                              <button
                                key={t.id}
                                role="menuitemradio"
                                aria-checked={t.id === ui.audioTrack}
                                className={t.id === ui.audioTrack ? 'on' : ''}
                                onClick={() => {
                                  ctl?.setAudioTrack(t.id)
                                  setAudioMenu(false)
                                }}
                              >
                                {t.name}
                              </button>
                            ))}
                          </div>
                        )}
                      </div>
                    )}
                    <div className="rate-wrap" data-menu="rate">
                      <button
                        className="chip"
                        aria-haspopup="menu"
                        aria-expanded={rateMenu}
                        onClick={() => {
                          setAudioMenu(false)
                          setQualityMenu(false)
                          setRateMenu((v) => !v)
                        }}
                      >
                        <Gauge size={14} />{formatRate(ui.rate)}
                      </button>
                      {rateMenu && (
                        <div className="menu" role="menu" aria-label="ความเร็ว">
                          {PLAYBACK_RATES.map((r) => (
                            <button
                              key={r}
                              role="menuitemradio"
                              aria-checked={r === ui.rate}
                              className={r === ui.rate ? 'on' : ''}
                              onClick={() => {
                                setRate(r)
                                setRateMenu(false)
                              }}
                            >
                              {formatRate(r)}
                            </button>
                          ))}
                        </div>
                      )}
                    </div>
                    <button
                      className={'ib' + (ui.panelOpen ? ' on' : '')}
                      onClick={() => ctl?.setPanelOpen(!ui.panelOpen)}
                      aria-pressed={ui.panelOpen}
                      aria-label="รายการตอน"
                      title="รายการตอน (L)"
                    >
                      <List size={20} />
                    </button>
                    <button className="ib" onClick={() => toggleMini(true)} aria-label="หน้าต่างเล็ก" title="หน้าต่างเล็ก (I)">
                      <PictureInPicture2 size={20} />
                    </button>
                    <button className="ib" onClick={() => void toggleFs()} aria-label={fs ? 'ออกจากเต็มจอ' : 'เต็มจอ'} title="เต็มจอ (F)">
                      {fs ? <Minimize size={20} /> : <Maximize size={20} />}
                    </button>
                  </div>
                </div>
              </div>
            </>
          )}

          {/* compact / mini layout (mockup screen 5) */}
          {ready && !ad && compact && (
            <>
              <div className="ov" />
              <div className="layer mini-layer">
                <div className="top">
                  <b>{title} · {epName}</b>
                  <button
                    className={'ib sm' + (pinned ? ' on' : '')}
                    onClick={togglePin}
                    aria-pressed={pinned}
                    aria-label={pinned ? 'เลิกลอยบนสุด' : 'ลอยบนสุด'}
                  >
                    {pinned ? <Pin size={16} /> : <PinOff size={16} />}
                  </button>
                  <button className="ib sm" onClick={() => toggleMini(false)} aria-label="ขยายกลับ"><Maximize2 size={16} /></button>
                  <button className="ib sm" onClick={exit} aria-label="ปิด"><X size={16} /></button>
                </div>
                <div className="mid">
                  <button className="ib" onClick={() => ctl?.seekBy(-10)} aria-label="ย้อน 10 วิ"><Undo2 size={20} /></button>
                  <button className="pp" onClick={() => ctl?.togglePlay()} aria-label={ui.playing ? 'หยุด' : 'เล่น'}>
                    {ui.playing ? <Pause size={26} fill="currentColor" /> : <Play size={26} fill="currentColor" />}
                  </button>
                  <button className="ib" onClick={() => ctl?.next()} disabled={ui.nextEp == null} aria-label="ตอนถัดไป">
                    <SkipForward size={20} fill="currentColor" />
                  </button>
                </div>
                <div className="bot">
                  <div className="r"><span>{formatTime(ui.pos)}</span><span>{formatTime(ui.dur)}</span></div>
                  {timeline(true)}
                </div>
              </div>
            </>
          )}

          {ready && ui.pill && (
            <div className="ptoast" role="status">
              <Scissors size={16} style={{ color: 'var(--op)' }} />
              <span>{ui.pill.text}</span>
              {ui.pill.action && (
                <button className="btn sec" onClick={() => ctl?.onPillAction(ui.pill!)}>
                  {ui.pill.action.label}
                </button>
              )}
            </div>
          )}
          {ready && ui.bufferHint && !ad && <div className="ptoast qhint" role="status">{ui.bufferHint}</div>}
          {ready && ui.osd && <div className="osd" key={ui.osd.id}>{ui.osd.text}</div>}
          {ready && fsHint && (
            <div className="hint">กด <span className="kbd">Esc</span> เพื่อออกจากเต็มจอ</div>
          )}
          {ready && ctl && <NextCard ui={ui} episodes={props.episodes} ctl={ctl} />}
          {ready && ui.buffering && !ui.playing && !ad && <div className="spinner" aria-label="กำลังโหลด" />}
        </div>
        </div>
        {pageMode && ctl && (
          <WatchInfo
            ui={ui}
            props={props}
            episode={props.episodes.find((e) => e.ep === ui.ep)}
            seriesPoster={props.seriesPoster}
            flash={(t) => ctl.flash(t)}
            onOpenSeries={props.onOpenSeries}
          />
        )}
        </div>

        {showPanel && ctl && (
          <EpisodeColumn
            ui={ui}
            episodes={props.episodes}
            slug={props.slug}
            seriesPoster={props.seriesPoster}
            onPick={(ep) => ctl.switchTo(ep)}
            onClose={() => ctl.setPanelOpen(false)}
            onAutoNext={(on) => ctl.setAutoNext(on)}
          />
        )}
      </div>
      {shortcuts && <ShortcutsDialog onClose={() => setShortcuts(false)} />}
    </div>
  )
}

const noopSubscribe = () => () => undefined
