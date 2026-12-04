import type { QualityLevel } from './quality'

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
  /** Rate the engine is really playing at (0/absent = unknown); read by the controller's speed watchdog. */
  rate?: number
}

export interface LoadOptions {
  /** hls: a7v:// manifest URL. youtube: the video id. */
  src: string
  startSec: number
  autoplay: boolean
  rate: number
  poster?: string
}

export interface AudioTrackInfo {
  id: number
  name: string
  /** BCP-47-ish code from the playlist ("th", "en"); may be empty. */
  lang: string
}

export interface QualityInfo {
  levels: QualityLevel[]
  /** Chosen level index; QUALITY_AUTO (-1) = automatic. */
  selected: number
  /** Level index currently being played (-1 unknown). */
  current: number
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
  /** hls only: the audio renditions of the loaded stream and the active one (empty / -1 before the manifest). */
  audioTracks?(): { tracks: AudioTrackInfo[]; current: number }
  setAudioTrack?(id: number): void
  /** hls only: renditions of the loaded stream (picker shows when 2+ distinct heights). Resets to the highest on every load(). */
  qualityInfo?(): QualityInfo
  setQuality?(index: number): void
  /** Stop playback and release the current source (the engine stays usable). */
  stop(): void
  destroy(): void
  /** Error callback: human readable Thai message. */
  onError: ((msg: string) => void) | null
}
