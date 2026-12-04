import type { EngineSnapshot, LoadOptions, PlayerEngine } from './engine'

/* Minimal typing of the YouTube IFrame API (only what we call). */
interface YTPlayer {
  loadVideoById(o: { videoId: string; startSeconds: number }): void
  playVideo(): void
  pauseVideo(): void
  stopVideo(): void
  seekTo(s: number, allowSeekAhead: boolean): void
  setPlaybackRate(r: number): void
  getPlaybackRate?(): number
  setVolume(v: number): void
  mute(): void
  unMute(): void
  getCurrentTime(): number
  getDuration(): number
  getVideoLoadedFraction(): number
  getPlayerState(): number
  getVideoData(): { video_id?: string } | undefined
  destroy(): void
}
interface YTNamespace {
  Player: new (el: HTMLElement, opts: unknown) => YTPlayer
}
declare global {
  interface Window {
    YT?: YTNamespace
    onYouTubeIframeAPIReady?: () => void
  }
}

let apiPromise: Promise<YTNamespace> | null = null
function loadApi(): Promise<YTNamespace> {
  if (window.YT?.Player) return Promise.resolve(window.YT)
  if (apiPromise) return apiPromise
  apiPromise = new Promise((resolve, reject) => {
    const prev = window.onYouTubeIframeAPIReady
    window.onYouTubeIframeAPIReady = () => {
      prev?.()
      resolve(window.YT as YTNamespace)
    }
    const s = document.createElement('script')
    s.src = 'https://www.youtube.com/iframe_api'
    s.onerror = () => {
      apiPromise = null
      reject(new Error('โหลดตัวเล่น YouTube ไม่ได้ (ไม่มีเน็ต?)'))
    }
    document.head.appendChild(s)
  })
  return apiPromise
}

/** YouTube IFrame wrapper. Port of assets/yt_player.html + player/YouTubePlayer.kt. */
export class YouTubeEngine implements PlayerEngine {
  readonly kind = 'youtube' as const
  onError: ((msg: string) => void) | null = null

  private P: YTPlayer | null = null
  private ready = false
  private queued: Array<() => void> = []
  private host: HTMLElement
  private timer: number | undefined
  private destroyed = false

  /** What was asked for; re-issued when YouTube silently drops it (seen in WebViews). */
  private want: { id: string; start: number; at: number; pauseOnStart: boolean } | null = null
  private prepared = false
  private playWhenReady = false
  private ytState = -1
  private pos = 0
  private dur = 0
  private loadedFrac = 0
  private ended = false
  // ad heuristic: YouTube says "playing" but the content clock does not move
  private lastT = -1
  private stillSince = 0
  private ad = false
  private rate = 1
  private volume = 1
  private muted = false

  constructor(container: HTMLElement) {
    this.host = document.createElement('div')
    this.host.className = 'a7-yt'
    const inner = document.createElement('div')
    this.host.appendChild(inner)
    container.appendChild(this.host)
    loadApi().then(
      (YT) => {
        if (this.destroyed) return
        this.P = new YT.Player(inner, {
          width: '100%',
          height: '100%',
          playerVars: { controls: 0, disablekb: 1, fs: 0, iv_load_policy: 3, playsinline: 1, rel: 0, origin: location.origin },
          events: {
            onReady: () => {
              this.ready = true
              const q = this.queued
              this.queued = []
              q.forEach((f) => f())
            },
            onStateChange: (e: { data: number }) => this.onState(e.data),
            onError: (e: { data: number }) => {
              this.onError?.(describeYtError(e.data))
            }
          }
        })
      },
      (err: Error) => this.onError?.(err.message)
    )
    this.timer = window.setInterval(() => this.poll(), 250)
  }

  /** Keep every call made before the API is ready, in order (load, rate, play...). */
  private whenReady(f: () => void): void {
    if (this.ready) f()
    else this.queued.push(f)
  }

  private onState(s: number): void {
    this.ytState = s
    // cued but we want playback (autoplay request lost or ignored) -> start it
    if (s === 5 && this.playWhenReady && this.prepared) this.whenReady(() => this.P?.playVideo())
    if (s === 0) this.ended = true
    if (s === 1) this.ended = false
  }

  private poll(): void {
    const P = this.P
    if (!this.ready || !P || !P.getCurrentTime || !this.prepared) return
    const w = this.want
    if (w) {
      const vd = P.getVideoData?.()
      if ((!vd || vd.video_id !== w.id) && Date.now() - w.at > 2500) {
        w.at = Date.now()
        P.loadVideoById({ videoId: w.id, startSeconds: w.start })
      } else if (w.pauseOnStart && P.getPlayerState() === 1) {
        w.pauseOnStart = false
        P.pauseVideo()
      }
    }
    const t = P.getCurrentTime() || 0
    const d = P.getDuration() || 0
    const s = P.getPlayerState()
    this.ytState = s
    // YouTube drops the rate back to 1x on loadVideoById (and ignores a rate set before the clip loads): re-apply ours
    if ((s === 1 || s === 2) && P.getPlaybackRate && P.getPlaybackRate() !== this.rate) P.setPlaybackRate(this.rate)
    if (d > 0) this.dur = d
    this.loadedFrac = d > 0 ? P.getVideoLoadedFraction() || 0 : 0
    const now = performance.now()
    const moved = this.lastT < 0 || Math.abs(t - this.lastT) > 0.05
    if (moved) this.stillSince = now
    this.lastT = t
    this.pos = t
    this.ad = s === 1 && now - this.stillSince > 1500
  }

  load(o: LoadOptions): void {
    this.prepared = true
    this.ended = false
    this.ytState = -1
    this.lastT = -1
    this.ad = false
    this.pos = o.startSec
    this.dur = 0
    this.loadedFrac = 0
    this.playWhenReady = o.autoplay
    this.rate = o.rate
    const want = { id: o.src, start: o.startSec, at: Date.now(), pauseOnStart: !o.autoplay }
    this.want = want
    this.whenReady(() => {
      // always load-and-play: cue + play() is ignored by the embed in WebViews
      this.P?.loadVideoById({ videoId: want.id, startSeconds: want.start })
      this.P?.setPlaybackRate(this.rate)
      this.P?.setVolume(Math.round(this.volume * 100))
      if (this.muted) this.P?.mute()
    })
  }

  play(): void {
    this.playWhenReady = true
    if (this.want) this.want.pauseOnStart = false
    if (this.ended) {
      this.ended = false
      this.whenReady(() => this.P?.seekTo(0, true))
    }
    this.whenReady(() => this.P?.playVideo())
  }
  pause(): void {
    this.playWhenReady = false
    if (this.want) this.want.pauseOnStart = true
    this.whenReady(() => this.P?.pauseVideo())
  }
  seek(sec: number): void {
    this.pos = Math.max(0, sec)
    this.ended = false
    this.lastT = -1
    this.whenReady(() => this.P?.seekTo(this.pos, true))
  }
  setRate(r: number): void {
    this.rate = r
    this.whenReady(() => this.P?.setPlaybackRate(r))
  }
  setVolume(v: number): void {
    this.volume = v
    this.whenReady(() => this.P?.setVolume(Math.round(v * 100)))
  }
  setMuted(m: boolean): void {
    this.muted = m
    this.whenReady(() => (m ? this.P?.mute() : this.P?.unMute()))
  }

  snapshot(): EngineSnapshot {
    const s = this.ytState
    const ready = this.prepared && (s === 1 || s === 2 || s === 5) && this.dur > 0
    return {
      pos: this.pos,
      dur: this.dur,
      buffered: this.loadedFrac * this.dur,
      playing: s === 1 && !this.ad,
      buffering: this.prepared && !ready && !this.ended,
      ready: ready && !this.ad,
      ended: this.ended,
      adShowing: this.ad,
      rate: this.P?.getPlaybackRate?.() ?? 0
    }
  }

  stop(): void {
    this.prepared = false
    this.want = null
    this.ended = false
    this.ad = false
    this.ytState = -1
    this.whenReady(() => this.P?.stopVideo())
  }

  destroy(): void {
    this.destroyed = true
    window.clearInterval(this.timer)
    try {
      this.P?.destroy()
    } catch {
      /* ignore */
    }
    this.host.remove()
  }
}

/** YouTube IFrame API error codes -> Thai. */
export function describeYtError(code: number): string {
  switch (code) {
    case 2: return 'YouTube: รหัสคลิปไม่ถูกต้อง'
    case 5: return 'YouTube: เล่นคลิปนี้ในแอปไม่ได้ (HTML5)'
    case 100: return 'YouTube: คลิปถูกลบหรือตั้งเป็นส่วนตัว'
    case 101:
    case 150: return 'YouTube: เจ้าของคลิปไม่อนุญาตให้เล่นนอก YouTube'
    case 152:
    case 153: return 'YouTube: ตัวเล่นตั้งค่าไม่ถูก (Referer) — แจ้งผู้พัฒนา'
    default: return `YouTube เล่นไม่ได้ (รหัส ${code})`
  }
}

export function videoIdOf(url: string): string | null {
  return url.match(/[?&]v=([A-Za-z0-9_-]{11})/)?.[1] ?? null
}
