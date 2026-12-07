import Hls from 'hls.js'
import type { AudioTrackInfo, EngineSnapshot, LoadOptions, PlayerEngine, QualityInfo } from './engine'
import { QUALITY_AUTO } from './quality'

/** Index of the sharpest level (tallest, then highest bitrate); -1 when there are none. */
export function topLevel(levels: ReadonlyArray<{ height?: number; bitrate?: number }>): number {
  let best = -1
  levels.forEach((l, i) => {
    const b = best < 0 ? null : levels[best]
    if (!b || (l.height ?? 0) > (b.height ?? 0) || ((l.height ?? 0) === (b.height ?? 0) && (l.bitrate ?? 0) > (b.bitrate ?? 0))) best = i
  })
  return best
}

export class HlsEngine implements PlayerEngine {
  readonly kind = 'hls' as const
  onError: ((msg: string) => void) | null = null
  readonly video: HTMLVideoElement
  private hls: Hls | null = null
  private waiting = false
  private errored = false
  private wantPlay = false
  private loadedData = false
  private retries = 0
  /** Level the user picked for this episode (QUALITY_AUTO = ABR); reset to the sharpest on every load. */
  private selectedLevel = QUALITY_AUTO
  private currentLevel = -1

  constructor(container: HTMLElement) {
    const v = document.createElement('video')
    v.className = 'a7-video'
    v.playsInline = true
    v.preload = 'auto'
    v.addEventListener('waiting', () => (this.waiting = true))
    v.addEventListener('playing', () => (this.waiting = false))
    v.addEventListener('canplay', () => (this.waiting = false))
    v.addEventListener('seeked', () => (this.waiting = false))
    v.addEventListener('loadeddata', () => (this.loadedData = true))
    v.addEventListener('error', () => {
      if (!this.hls) this.fail(describeMediaError(v.error))
    })
    container.appendChild(v)
    this.video = v
  }

  private fail(msg: string): void {
    if (this.errored) return
    this.errored = true
    this.onError?.(msg)
  }

  load(o: LoadOptions): void {
    this.teardown()
    this.errored = false
    this.loadedData = false
    this.waiting = true
    this.retries = 0
    this.selectedLevel = QUALITY_AUTO
    this.currentLevel = -1
    this.wantPlay = o.autoplay
    const v = this.video
    if (o.poster) v.poster = o.poster
    else v.removeAttribute('poster')
    v.playbackRate = o.rate
    v.defaultPlaybackRate = o.rate

    if (Hls.isSupported()) {
      const hls = new Hls({ startPosition: o.startSec > 0 ? o.startSec : -1, maxBufferLength: 60, enableWorker: true })
      this.hls = hls
      hls.on(Hls.Events.ERROR, (_e, data) => {
        if (!data.fatal) return
        if (data.type === Hls.ErrorTypes.NETWORK_ERROR && this.retries < 2) {
          this.retries++
          // startLoad() does nothing until a manifest is parsed: the player would wait forever
          if (hls.levels.length) hls.startLoad()
          else hls.loadSource(o.src)
          return
        }
        if (data.type === Hls.ErrorTypes.MEDIA_ERROR && this.retries < 2) {
          this.retries++
          hls.recoverMediaError()
          return
        }
        const code = (data.response as { code?: number } | undefined)?.code
        if (code === 403 || code === 404 || code === 410) {
          this.fail(`ลิงก์วิดีโอหมดอายุหรือโดนบล็อก (HTTP ${code})`)
        } else if (code) {
          this.fail(`เซิร์ฟเวอร์วิดีโอตอบ HTTP ${code}`)
        } else if (data.type === Hls.ErrorTypes.NETWORK_ERROR) {
          this.fail('ไม่มีเน็ต')
        } else {
          this.fail(`เล่นไม่ได้ (${data.details})`)
        }
      })
      hls.on(Hls.Events.MANIFEST_PARSED, (_e, data) => {
        // always the sharpest rendition (4hd has 360p + 1080p): rather wait for buffering than drop to 360p
        const top = topLevel(data.levels)
        if (top >= 0) {
          this.selectedLevel = top
          hls.startLevel = top
          hls.currentLevel = top
        }
        if (this.wantPlay) void this.tryPlay()
      })
      hls.on(Hls.Events.LEVEL_SWITCHED, (_e, data) => {
        this.currentLevel = data.level
      })
      hls.loadSource(o.src)
      hls.attachMedia(v)
    } else if (v.canPlayType('application/vnd.apple.mpegurl')) {
      v.src = o.src
      const start = o.startSec
      v.addEventListener(
        'loadedmetadata',
        () => {
          if (start > 0) v.currentTime = start
          if (this.wantPlay) void this.tryPlay()
        },
        { once: true }
      )
    } else {
      this.fail('เล่นไม่ได้ (ไม่รองรับ HLS)')
    }
  }

  private async tryPlay(): Promise<void> {
    try {
      await this.video.play()
    } catch {
      // autoplay refused or interrupted by a new load: stay paused, user can press play
    }
  }

  private teardown(): void {
    if (this.hls) {
      this.hls.destroy()
      this.hls = null
    }
    this.video.removeAttribute('src')
    this.video.load()
  }

  audioTracks(): { tracks: AudioTrackInfo[]; current: number } {
    const h = this.hls
    if (!h) return { tracks: [], current: -1 }
    return { tracks: h.audioTracks.map((t) => ({ id: t.id, name: t.name, lang: t.lang ?? '' })), current: h.audioTrack }
  }
  setAudioTrack(id: number): void {
    if (this.hls) this.hls.audioTrack = id
  }

  qualityInfo(): QualityInfo {
    const h = this.hls
    if (!h) return { levels: [], selected: QUALITY_AUTO, current: -1 }
    return {
      levels: h.levels.map((l) => ({ height: l.height ?? 0, bitrate: l.bitrate ?? 0 })),
      selected: this.selectedLevel,
      current: this.currentLevel >= 0 ? this.currentLevel : h.currentLevel
    }
  }
  setQuality(index: number): void {
    const h = this.hls
    if (!h) return
    this.selectedLevel = index
    if (index === QUALITY_AUTO) {
      h.currentLevel = -1
    } else if (index >= 0 && index < h.levels.length) {
      // currentLevel switches now (flushes the buffer); loadLevel/nextLevel keep ABR from drifting away from the pick
      h.nextLevel = index
      h.loadLevel = index
      h.currentLevel = index
    }
  }

  play(): void {
    this.wantPlay = true
    if (this.video.ended) this.video.currentTime = 0
    void this.tryPlay()
  }
  pause(): void {
    this.wantPlay = false
    this.video.pause()
  }
  seek(sec: number): void {
    this.video.currentTime = Math.max(0, sec)
  }
  setRate(r: number): void {
    this.video.playbackRate = r
    this.video.defaultPlaybackRate = r
  }
  setVolume(v: number): void {
    this.video.volume = Math.min(1, Math.max(0, v))
  }
  setMuted(m: boolean): void {
    this.video.muted = m
  }

  snapshot(): EngineSnapshot {
    const v = this.video
    const dur = Number.isFinite(v.duration) ? v.duration : 0
    let buffered = 0
    for (let i = 0; i < v.buffered.length; i++) {
      if (v.buffered.start(i) <= v.currentTime + 0.5 && v.buffered.end(i) >= buffered) buffered = v.buffered.end(i)
    }
    return {
      pos: v.currentTime || 0,
      dur,
      buffered,
      playing: !v.paused && !v.ended && v.readyState >= 3,
      buffering: this.waiting && !v.paused,
      ready: this.loadedData && v.readyState >= 2,
      ended: v.ended,
      adShowing: false,
      rate: v.playbackRate
    }
  }

  stop(): void {
    this.wantPlay = false
    this.video.pause()
    this.teardown()
    this.loadedData = false
  }

  destroy(): void {
    this.stop()
    this.video.remove()
  }
}

function describeMediaError(e: MediaError | null): string {
  if (!e) return 'เล่นไม่ได้'
  return `เล่นไม่ได้ (MEDIA_ERR ${e.code})`
}
