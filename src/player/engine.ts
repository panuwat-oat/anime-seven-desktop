/** Common surface so the controller drives hls.js and YouTube identically (like Media3 Player on Android). */

export interface EngineSnapshot {
  pos: number
  dur: number
  buffered: number
  /** Actually advancing (or about to): playWhenReady && ready. */
  playing: boolean
  buffering: boolean
  /** Enough data to show a frame (Android STATE_READY). */
  ready: boolean
  ended: boolean
  /** YouTube only: its own ad seems to be running. */
  adShowing: boolean
}

export interface LoadOptions {
  /** hls: a7v:// manifest URL. youtube: the video id. */
  src: string
  startSec: number
  autoplay: boolean
  rate: number
  poster?: string
}

export interface PlayerEngine {
  readonly kind: 'hls' | 'youtube'
  load(o: LoadOptions): void
  play(): void
  pause(): void
  seek(sec: number): void
  setRate(r: number): void
  setVolume(v: number): void
  setMuted(m: boolean): void
  snapshot(): EngineSnapshot
  /** Stop playback and release the current source (the engine stays usable). */
  stop(): void
  destroy(): void
  /** Error callback: human readable Thai message. */
  onError: ((msg: string) => void) | null
}
