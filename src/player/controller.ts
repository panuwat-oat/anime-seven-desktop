/**
 * Playback brain: port of player/ui/PlayerViewModel.kt. Framework-free (React reads it through subscribe/getSnapshot).
 * Drives a PlayerEngine (hls.js or YouTube) + SkipController, saves progress, prefetches the next episode.
 */
import type { ReactNode } from 'react'
import { SkipController } from './skip'
import type { AudioTrackInfo, EngineSnapshot, PlayerEngine } from './engine'
import { getHdrPref, setHdrPref } from './hdrLang'
import { QUALITY_AUTO, bufferHintText, shouldShowBufferHint, type QualityLevel } from './quality'
import { neighbourEp, splitTitle, formatTime, formatRate, rateMatches } from './format'
import { cueAt, parseThumbVtt, type ThumbCue } from './vtt'
import { videoIdOf } from './youtubeEngine'
import { saveEpThumb } from '../lib/thumbs'
import { clearsFinished } from '../lib/newEpisodes'
import { WatchTracker } from '../lib/watchTracker'
import type { A7Api, A7Error, Episode, HistRecord, ProgressPatch, VideoInfo } from '../shared-types'

export type PlayerEpisode = Episode & {
  /** Optional thumbnail (episode list + next-episode card). */
  thumb?: string
}

export interface SkipTimes {
  introEnd: number
  outroSkip: number
}

/** Same text the backend raises when resolving a FairyAnime episode fails. */
export const FAIRY_GONE = 'ไฟล์วิดีโอตอนนี้หายจากต้นทางแล้ว'

export interface PlayerProps {
  seriesId: number
  slug: string
  /** Full series title ("Swallowed Star มหาศึกล้างพิภพ"). */
  title: string
  episodes: PlayerEpisode[]
  ep: number
  /** Resume position (s) for the first episode. */
  startPos: number
  skip: SkipTimes
  youtube?: boolean
  /** 4hd.me series: episodes are resolved by page URL (`a7.video4hd`), hls engine, no prefetch. */
  fourHd?: boolean
  /** FairyAnime series: episodes are resolved by watch-page URL (`a7.videoFairy`), hls engine, no prefetch. */
  fairy?: boolean
  /** 123-hdr.com series / movie: episodes are resolved by page URL (`a7.videoHdr`), hls engine, no prefetch; the server label (พากย์ไทย / ซับไทย) is appended to the subtitle. */
  hdr?: boolean
  /** History `seriesUrl` for catalog series that are not on anime-seven (the 4hd.me / 123-hdr.com show page). */
  seriesUrl?: string
  /** Force the compact mini layout (also used automatically for small containers). */
  mini?: boolean
  /** Subtitle under the title, e.g. "พากย์ไทย". */
  subtitle?: string
  /** Watch-page chrome: the app bar shown above the video (omitted = the video always fills the window). */
  appBar?: ReactNode
  /** Series poster: avatar of the series row and fallback of the episode pictures. */
  seriesPoster?: string
  /** The sync alert's "ตั้งค่า" (token expired). */
  onConnectSync?: () => void
  /** "หน้าเรื่อง" button of the watch page. */
  onOpenSeries?: () => void
  onExit: () => void
  onEpisodeChange?: (ep: number) => void
}

export type Phase = 'loading' | 'ready' | 'error'

export interface PillAction {
  /** skipIntro = jump past the OP; keepIntro = cancel the OP countdown and keep watching. */
  kind: 'skipIntro' | 'keepIntro'
  label: string
  toSec: number
}

export interface Pill {
  id: number
  text: string
  action?: PillAction
}

export interface UiState {
  phase: Phase
  /** 0 = opening page, 1 = finding the video link, 2 = starting playback. */
  loadStep: number
  startLabel: string
  errorText: string
  ep: number
  epLabel: string
  seriesTitle: string
  subtitle: string
  prevEp: number | null
  nextEp: number | null
  playing: boolean
  buffering: boolean
  pos: number
  dur: number
  buffered: number
  adShowing: boolean
  /** Audio renditions of the stream (only filled by the hls engine; the picker shows when there are 2+). */
  audioTracks: AudioTrackInfo[]
  audioTrack: number
  /** Renditions of the stream (hls only; the quality picker shows with 2+ distinct heights) + chosen / playing level. */
  qualityLevels: QualityLevel[]
  qualitySel: number
  qualityCur: number
  /** 123-HD only: labels of the servers of this episode (dub first; the dub/sub chip shows with 2+) + the one playing. */
  hdrAudios: string[]
  hdrAudio: string
  /** "Loading 1080p… pick 360p" notice while buffering on a fixed quality. */
  bufferHint: string | null
  rate: number
  volume: number
  muted: boolean
  autoNext: boolean
  panelOpen: boolean
  /** Watch page theater mode (video full width, list underneath). */
  theater: boolean
  /** OP window start (non-zero only for per-episode catalog times, e.g. after a cold open). */
  introStart: number
  introEnd: number
  outroSkip: number
  pill: Pill | null
  osd: { id: number; text: string } | null
  /** manual = ED reached with auto-next off (user must confirm); otherwise a countdown (ED or real end). */
  upNext: { ep: number; progress: number; manual: boolean } | null
  poster: string | null
  hasPreview: boolean
  watched: number[]
  curRec: HistRecord | null
  prefetchedEp: number | null
}

/** `navigator.onLine === false` (undefined where there is no navigator, e.g. unit tests). */
export function isOffline(): boolean {
  return typeof navigator !== 'undefined' && navigator.onLine === false
}

export const UP_NEXT_MS = 10000
/** OP reached: seconds counted down before the player skips it by itself. */
export const INTRO_COUNTDOWN_S = 5
const SAVE_EVERY_MS = 5000
const TICK_MS = 250
/** How often the speed watchdog compares the engine's real rate with the chosen one. */
const RATE_CHECK_MS = 10_000

export const INITIAL_UI: UiState = {
  phase: 'loading', loadStep: 0, startLabel: '', errorText: '', ep: 0, epLabel: '', seriesTitle: '', subtitle: '',
  prevEp: null, nextEp: null, playing: false, buffering: false, pos: 0, dur: 0, buffered: 0, adShowing: false,
  audioTracks: [], audioTrack: -1, qualityLevels: [], qualitySel: QUALITY_AUTO, qualityCur: -1, hdrAudios: [], hdrAudio: '', bufferHint: null, rate: 1, volume: 1, muted: false, autoNext: true, panelOpen: true, theater: false, introStart: 0, introEnd: 0, outroSkip: 0, pill: null,
  osd: null, upNext: null, poster: null, hasPreview: false, watched: [], curRec: null, prefetchedEp: null
}

export class PlayerController {
  private state: UiState = INITIAL_UI
  private listeners = new Set<() => void>()
  private skip = new SkipController(0, 0, 0, 0)
  private tickTimer: number | undefined
  private lastRateCheckAt = 0
  private rateMisses = 0
  private upNextTimer: number | undefined
  private pillTimer: number | undefined
  private introTimer: number | undefined
  private osdTimer: number | undefined
  private seq = 0
  private loadToken = 0
  private lastSaveAt = 0
  /** ep:pos:dur of the last save; a paused player must not re-save it over newer progress pulled from another device. */
  private lastSaved = ''
  private endedHandled = false
  /** ep_end is logged once per play. */
  private epEndLogged = false
  /** Stats log: wall-clock seconds actually playing. */
  private tracker: WatchTracker
  private onHidden = (): void => {
    if (typeof document === 'undefined' || document.visibilityState === 'hidden') this.tracker.flush()
  }
  private firstLoad = true
  /** One-shot: start the next load here (dub/sub switch keeps the spot, even past 90 %). */
  private resumeOverride: number | null = null
  private destroyed = false
  /** Language the user picked in the audio menu; re-applied to the next episode's stream. */
  private audioLang: string | null = null
  /** Buffering-hint bookkeeping (per episode). */
  private bufferingSince: number | null = null
  private bufferHintShown = false
  private prefetch: { ep: number; p: Promise<VideoInfo | null> } | null = null
  private cues: ThumbCue[] = []
  private unsubHistory: (() => void) | null = null
  private props: PlayerProps
  /** A controller belongs to ONE series for its whole life; nothing may be written under another slug. */
  private readonly slug: string
  private eps: PlayerEpisode[] = []
  /** Per-series skip times (a compilation episode overrides them only while it plays). */
  private baseSkip: SkipTimes = { introEnd: 0, outroSkip: 0 }

  constructor(private a7: A7Api, private engine: PlayerEngine, props: PlayerProps) {
    this.props = props
    this.slug = props.slug
    this.tracker = new WatchTracker((c) => this.log('watch', { ep: c.ep, sec: c.sec, rate: c.rate }))
    this.engine.onError = (msg) => {
      this.saveProgress()
      // FairyAnime files die at the source (playlist or segment 404): one clear message instead of the HTTP details
      this.fail(this.props.fairy ? FAIRY_GONE : msg)
    }
  }

  /** Stats log (fire and forget; a test double without `events` just skips it). */
  private log(type: string, fields: Record<string, unknown> = {}): void {
    try {
      void this.a7.events?.append({ type, slug: this.slug, ...fields })?.catch(() => undefined)
    } catch {
      /* never break playback */
    }
  }

  /** Log an event about the episode on screen. */
  private logEp(type: string, fields: Record<string, unknown> = {}): void {
    this.log(type, { ep: this.state.ep, ...fields })
  }

  // ------------------------------------------------------------ store

  subscribe = (cb: () => void): (() => void) => {
    this.listeners.add(cb)
    return () => this.listeners.delete(cb)
  }
  getSnapshot = (): UiState => this.state

  private set(patch: Partial<UiState>): void {
    this.state = { ...this.state, ...patch }
    this.listeners.forEach((l) => l())
  }

  setProps(p: PlayerProps): void {
    if (p.slug !== this.slug) return // a different series needs a fresh controller (Player remounts); never mix episode lists
    const prev = this.props
    this.props = p
    this.eps = [...p.episodes].sort((a, b) => a.ep - b.ep)
    if (!this.firstLoad && p.ep !== prev.ep && p.ep !== this.state.ep) this.switchTo(p.ep)
    if (p.skip.introEnd !== prev.skip.introEnd || p.skip.outroSkip !== prev.skip.outroSkip) {
      this.baseSkip = { ...p.skip }
      this.set({ introEnd: p.skip.introEnd, outroSkip: p.skip.outroSkip })
    }
  }

  // ------------------------------------------------------------ lifecycle

  async start(): Promise<void> {
    this.eps = [...this.props.episodes].sort((a, b) => a.ep - b.ep)
    try {
      const st = await this.a7.settings.get()
      this.set({ rate: st.rate, volume: st.volume, muted: st.muted, autoNext: st.autoNext, panelOpen: st.panelOpen, theater: !!st.theater })
    } catch {
      /* defaults */
    }
    if (this.destroyed) return
    this.engine.setVolume(this.state.volume)
    this.engine.setMuted(this.state.muted)
    this.engine.setRate(this.state.rate)
    this.baseSkip = { ...this.props.skip }
    this.set({ introEnd: this.props.skip.introEnd, outroSkip: this.props.skip.outroSkip })
    this.a7.history.get().then((h) => this.onHistory(h)).catch(() => undefined)
    this.unsubHistory = this.a7.onHistory((h) => this.onHistory(h))
    this.tickTimer = window.setInterval(() => this.tick(), TICK_MS)
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', this.onHidden)
      window.addEventListener('pagehide', this.onHidden)
    }
    void this.load(this.props.ep)
  }

  destroy(): void {
    if (this.destroyed) return
    this.saveProgress()
    this.tracker.flush()
    if (typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', this.onHidden)
      window.removeEventListener('pagehide', this.onHidden)
    }
    this.destroyed = true
    window.clearInterval(this.tickTimer)
    window.clearInterval(this.upNextTimer)
    window.clearInterval(this.introTimer)
    window.clearTimeout(this.pillTimer)
    window.clearTimeout(this.osdTimer)
    this.unsubHistory?.()
    this.engine.destroy()
    this.listeners.clear()
  }

  private onHistory(h: Record<string, HistRecord>): void {
    const r = h[this.props.slug]
    const live = r && !r.deleted ? r : null
    this.set({ watched: live?.watched ?? [], curRec: live })
  }

  // ------------------------------------------------------------ loading

  private async load(ep: number): Promise<void> {
    const token = ++this.loadToken
    const alive = () => !this.destroyed && token === this.loadToken
    this.cancelUpNext()
    this.cancelIntroCountdown()
    this.tracker.flush()
    this.tracker.gap()
    this.engine.stop()
    this.endedHandled = false
    this.epEndLogged = false
    this.lastSaved = ''
    this.cues = []
    this.set({
      phase: 'loading', loadStep: 0, ep, errorText: '', pill: null, pos: 0, dur: 0, buffered: 0, playing: false,
      buffering: false, startLabel: '', adShowing: false, poster: null, hasPreview: false, audioTracks: [], audioTrack: -1,
      qualityLevels: [], qualitySel: QUALITY_AUTO, qualityCur: -1, hdrAudios: [], hdrAudio: '', bufferHint: null
    })
    this.bufferingSince = null
    this.bufferHintShown = false
    try {
      const episode = this.eps.find((e) => e.ep === ep)
      if (!episode) throw { kind: 'NotFound', message: `ไม่พบตอนที่ ${ep}` } satisfies A7Error
      const nums = this.eps.map((e) => e.ep)
      const prevN = neighbourEp(nums, ep, false)
      const nextN = neighbourEp(nums, ep, true)

      let rec: HistRecord | undefined
      try {
        rec = (await this.a7.history.get())[this.props.slug]
      } catch {
        rec = undefined
      }
      if (!alive()) return
      const prev = rec && !rec.deleted ? rec : null
      const sameEp = !!prev && prev.ep === ep
      let resume = sameEp && !prev?.done ? prev?.pos ?? 0 : 0
      if (this.firstLoad) resume = this.props.startPos > 0 ? this.props.startPos : resume
      this.firstLoad = false
      if (this.resumeOverride != null) {
        resume = this.resumeOverride
        this.resumeOverride = null
      }

      // a compilation is one long clip: nothing to auto-skip
      const base: SkipTimes = episode.compilation ? { introEnd: 0, outroSkip: 0 } : { ...this.baseSkip }
      // per-episode times detected from the audio (YouTube catalog) beat the series-wide / user values
      const st: SkipTimes = {
        introEnd: episode.opEnd ?? base.introEnd,
        outroSkip: episode.edBeforeEnd ?? base.outroSkip
      }
      const introStart = episode.opEnd != null ? episode.opStart ?? 0 : 0
      const yt = !!this.props.youtube
      const hd = !!this.props.fourHd
      const fa = !!this.props.fairy
      const hr = !!this.props.hdr
      // catalog series (YouTube / 4hd / 123-HD) show the full title + the episode label instead of the EN/TH title split
      const labeled = yt || hd || fa || hr
      this.writeProgress(ep, {
        title: this.props.title,
        seriesUrl: hd || hr ? this.props.seriesUrl : yt || fa ? this.eps[0]?.url : `https://www.anime-seven.com/${this.props.seriesId}/`,
        pos: Math.floor(resume),
        dur: sameEp ? prev?.dur ?? 0 : 0,
        done: false,
        // starting an episode past everything seen: the series is not finished any more
        ...(clearsFinished(prev, ep) ? { finished: false } : {})
      })

      const [en, th] = splitTitle(this.props.title)
      const startSec = resume > st.introEnd ? resume : 0
      const startLabel = startSec > 0
        ? `เริ่มเล่นที่ ${formatTime(startSec)}`
        : st.introEnd > 0 && introStart > 0
          ? `เริ่มเล่น (ข้าม OP ${formatTime(introStart)}–${formatTime(st.introEnd)})`
          : st.introEnd > 0 ? `เริ่มเล่นที่ ${formatTime(st.introEnd)} (ข้าม OP)` : 'เริ่มเล่น'
      this.set({
        loadStep: 1, epLabel: episode.label, seriesTitle: labeled ? this.props.title : en,
        subtitle: [labeled ? episode.label : th, this.props.subtitle ?? ''].filter(Boolean).join(' · '),
        prevEp: prevN, nextEp: nextN, startLabel, introStart, introEnd: st.introEnd, outroSkip: st.outroSkip
      })

      let src: string
      let poster: string | undefined
      let info: VideoInfo | null = null
      if (yt) {
        const id = videoIdOf(episode.url)
        if (!id) throw { kind: 'Parse', message: 'ลิงก์ YouTube ไม่ถูกต้อง' } satisfies A7Error
        src = id
      } else if (isOffline()) {
        // no network: only a finished download can play, straight from disk
        const local = await this.offlineSrc(ep)
        if (!alive()) return
        if (!local) throw { kind: 'NotFound', message: `ตอน ${ep} ยังไม่ได้โหลด · ต้องต่อเน็ตก่อนถึงจะดูตอนนี้ได้` } satisfies A7Error
        src = local
      } else {
        try {
          if (fa) {
            // never prefetched or cached: resolved fresh each time
            info = await this.a7.videoFairy(episode.url)
          } else if (hd) {
            // never prefetched or cached: the link is bound to the User-Agent and expires
            info = await this.a7.video4hd(episode.url)
          } else if (hr) {
            // never prefetched or cached: resolved fresh; the series' remembered server first (default dub), the
            // one used is named in the subtitle. A server the episode lacks falls back silently (done in Rust).
            info = await this.a7.videoHdr(episode.url, getHdrPref(this.slug))
            if (info.audio && alive()) {
              this.set({
                subtitle: [labeled ? episode.label : th, this.props.subtitle ?? '', info.audio].filter(Boolean).join(' · '),
                hdrAudios: info.audios ?? [], hdrAudio: info.audio
              })
            }
          } else {
            info = (await this.takePrefetch(ep)) ?? (await this.a7.video(episode.playId))
          }
          if (!alive()) return
          src = info.src
          poster = info.poster
          // remembered on this machine only: the 16:9 picture of this episode for the home grid / episode list
          saveEpThumb(this.slug, ep, poster)
        } catch (e) {
          if (!alive()) return
          // resolving failed (site down / link gone) but the episode is on disk: play that
          const local = await this.offlineSrc(ep)
          if (!alive()) return
          if (!local) throw e
          info = null
          src = local
        }
      }
      this.set({ loadStep: 2, poster: poster ?? episode.thumb ?? null })
      this.skip.reset(introStart, st.introEnd, st.outroSkip, resume)
      this.lastSaveAt = performance.now()
      this.engine.load({ src, startSec, autoplay: true, rate: this.state.rate, poster })
      this.engine.setVolume(this.state.volume)
      this.engine.setMuted(this.state.muted)
      if (info?.previewVtt) void this.loadPreview(info.previewVtt, token)
    } catch (e) {
      if (!alive()) return
      this.fail(describeError(e))
    }
  }

  private async loadPreview(url: string, token: number): Promise<void> {
    try {
      const text = await (await fetch(url)).text()
      if (this.destroyed || token !== this.loadToken) return
      this.cues = parseThumbVtt(text, url)
      this.set({ hasPreview: this.cues.length > 0 })
    } catch {
      /* no preview thumbnails: the tooltip just shows the time */
    }
  }

  /** Thumbnail cue for a time (hover preview). */
  previewAt(t: number): ThumbCue | null {
    return cueAt(this.cues, t)
  }

  /**
   * Speed watchdog: the engine's real rate drifted from the chosen one (YouTube resets to 1x on its own)
   * -> re-apply; still wrong at the next check -> reload the episode at this spot. True = reloading.
   */
  private checkRate(snap: EngineSnapshot): boolean {
    const want = this.state.rate
    const actual = snap.rate ?? 0
    if (snap.adShowing || actual <= 0) return false
    if (rateMatches(actual, want)) {
      this.rateMisses = 0
      return false
    }
    this.rateMisses++
    console.warn(`[a7rate] rate ${actual} != ${want} (miss ${this.rateMisses})`)
    if (this.rateMisses >= 2) {
      this.rateMisses = 0
      this.saveProgress()
      void this.load(this.state.ep)
      return true
    }
    this.engine.setRate(want)
    this.showPill(`ความเร็วตกเป็น ${formatRate(actual)} → ตั้งกลับเป็น ${formatRate(want)}`, undefined, 3000)
    return false
  }

  private fail(text: string): void {
    this.set({ phase: 'error', errorText: text, playing: false, buffering: false, upNext: null })
  }

  retry(): void {
    void this.load(this.state.ep)
  }

  /** Resolve ep+1's video link in the background so switching is instant. */
  private prefetchNext(): void {
    if (this.props.youtube || this.props.fourHd || this.props.fairy || this.props.hdr || isOffline()) return
    const n = this.state.nextEp
    if (n == null || this.prefetch?.ep === n) return
    const episode = this.eps.find((e) => e.ep === n)
    if (!episode) return
    const p = this.a7.video(episode.playId).catch(() => null)
    this.prefetch = { ep: n, p }
    void p.then((v) => {
      if (v && !this.destroyed && this.prefetch?.ep === n) this.set({ prefetchedEp: n })
    })
  }

  /** a7v:// URL of a finished download of this episode, null when there is none (or downloads are unavailable). */
  private async offlineSrc(ep: number): Promise<string | null> {
    try {
      return (await this.a7.dl?.offlineSrc(`${this.slug}#${ep}`)) ?? null
    } catch {
      return null
    }
  }

  private async takePrefetch(ep: number): Promise<VideoInfo | null> {
    const pf = this.prefetch
    if (!pf || pf.ep !== ep) return null
    this.prefetch = null
    this.set({ prefetchedEp: null })
    return pf.p
  }

  // ------------------------------------------------------------ ticking

  private tick(): void {
    const snap = this.engine.snapshot()
    if (this.state.phase === 'loading') {
      if (this.state.loadStep === 2 && snap.ready) {
        this.engine.setRate(this.state.rate)
        this.set({ phase: 'ready' })
        this.logEp('play', { title: this.props.title, pos: Math.floor(snap.pos) })
        this.prefetchNext()
      } else {
        return
      }
    }
    if (this.state.phase !== 'ready') return
    this.set({
      pos: snap.pos, dur: snap.dur, buffered: snap.buffered, playing: snap.playing, buffering: snap.buffering,
      adShowing: snap.adShowing
    })
    this.tracker.tick(performance.now(), snap.playing && !snap.buffering && !snap.adShowing, this.state.ep, this.state.rate)
    this.syncAudio()
    this.syncQuality(snap.buffering)
    if (snap.ended) {
      if (!this.endedHandled) {
        this.endedHandled = true
        this.onEnded()
      }
      return
    }
    this.endedHandled = false

    const a = this.skip.onTick(snap.pos, snap.dur, snap.playing)
    if (a.kind === 'SeekTo') {
      this.engine.seek(a.sec)
      this.set({ pos: a.sec })
    } else if (a.kind === 'OfferSkipIntro') {
      this.offerSkipIntro(a.toSec, snap.pos)
    } else if (a.kind === 'OfferNext') {
      this.offerNext()
    } else if (a.kind === 'NextEpisode') {
      this.startCountdown()
    }
    const now = performance.now()
    if (snap.playing && now - this.lastRateCheckAt >= RATE_CHECK_MS) {
      this.lastRateCheckAt = now
      if (this.checkRate(snap)) return
    }
    if (now - this.lastSaveAt >= SAVE_EVERY_MS) {
      this.lastSaveAt = now
      this.saveProgress()
    }
  }

  /**
   * The only way progress reaches history. Every patch carries ep + url (+ nextUrl) of the SAME episode, taken from
   * this series' episode list, so a record can never end up with ep N and the page URL of N+1. Patches for another
   * slug or for an episode that is not in this series are dropped.
   */
  private writeProgress(ep: number, extra: Omit<ProgressPatch, 'ep' | 'url' | 'nextUrl'> = {}, slug: string = this.slug): void {
    if (slug !== this.slug) return
    const episode = this.eps.find((e) => e.ep === ep)
    if (!episode) return
    const nextN = neighbourEp(this.eps.map((e) => e.ep), ep, true)
    const nextUrl = this.eps.find((e) => e.ep === nextN)?.url ?? null
    void this.a7.history.progress(this.slug, { ...extra, ep, url: episode.url, nextUrl })
  }

  private writeWatched(ep: number): void {
    if (!this.eps.some((e) => e.ep === ep)) return
    void this.a7.history.markWatched(this.slug, ep)
  }

  /** Write pos/dur (and done+watched past 90%). No-op until playback has a real position. */
  saveProgress(): void {
    if (this.state.phase !== 'ready') return
    const s = this.engine.snapshot()
    if (s.pos <= 0 || s.dur <= 0) return
    const ep = this.state.ep
    const extra: ProgressPatch = { pos: Math.floor(s.pos), dur: Math.floor(s.dur) }
    const key = `${ep}:${extra.pos}:${extra.dur}`
    if (key === this.lastSaved) return
    this.lastSaved = key
    // the record moved to another device's episode: its "done" is not ours
    if (this.state.curRec && this.state.curRec.ep !== ep) extra.done = false
    if (s.pos / s.dur > 0.9) {
      extra.done = true
      this.writeWatched(ep)
      this.logEpEnd(Math.floor((s.pos / s.dur) * 100))
    }
    this.writeProgress(ep, extra)
  }

  /** ep_end: the episode crossed 90 % (same moment it counts as watched) or ended; once per play. */
  private logEpEnd(pct: number): void {
    if (this.epEndLogged) return
    this.epEndLogged = true
    this.logEp('ep_end', { pct: Math.min(100, pct) })
  }

  /** The ED was skipped (next episode started before the end): log it when playback really was in the ED. */
  private logEdSkip(auto: boolean): void {
    const s = this.engine.snapshot()
    const out = this.state.outroSkip
    if (s.dur > 0 && out > 0 && s.pos >= s.dur - out - 1 && s.pos < s.dur - 2) {
      this.logEp('skip_ed', { from: Math.floor(s.pos), to: Math.floor(s.dur), auto })
    }
  }

  private onEnded(): void {
    const ep = this.state.ep
    this.tracker.flush()
    this.logEpEnd(100)
    this.writeWatched(ep)
    this.writeProgress(ep, { done: true })
    if (this.skip.onEnded().kind === 'NextEpisode') this.startCountdown()
  }

  // ------------------------------------------------------------ next episode

  /** ED threshold: 10 s countdown to the next episode while the ED keeps playing (auto-next off: a card to confirm). */
  private offerNext(): void {
    const n = this.state.nextEp
    if (n == null || this.state.upNext) return
    if (this.state.autoNext) this.startCountdown()
    else this.set({ upNext: { ep: n, progress: 0, manual: true } })
  }

  /** ED threshold or real end of the episode: automatic countdown, then switch. Replaces a manual card. */
  private startCountdown(): void {
    const n = this.state.nextEp
    if (n == null) {
      this.showPill('ตอนล่าสุดแล้ว', undefined, 3000)
      return
    }
    if (!this.state.autoNext) return
    window.clearInterval(this.upNextTimer)
    const t0 = performance.now()
    const step = () => {
      const f = Math.min(1, (performance.now() - t0) / UP_NEXT_MS)
      this.set({ upNext: { ep: n, progress: f, manual: false } })
      if (f >= 1) {
        window.clearInterval(this.upNextTimer)
        this.upNextTimer = undefined
        this.logEdSkip(true)
        this.switchTo(n, true)
      }
    }
    step()
    this.upNextTimer = window.setInterval(step, 50)
  }

  /** "ดูต่อ" / "ดูเครดิต" / Esc: drop the card / countdown and keep playing. */
  cancelUpNext(): void {
    window.clearInterval(this.upNextTimer)
    this.upNextTimer = undefined
    if (this.state.upNext) this.set({ upNext: null })
  }

  /** "เล่นเลย" */
  playUpNextNow(): void {
    const n = this.state.upNext?.ep
    if (n != null) {
      this.logEdSkip(false)
      this.switchTo(n, true)
    }
  }

  switchTo(ep: number, auto = false): void {
    if (this.state.phase === 'ready') {
      if (auto) this.writeWatched(this.state.ep)
      this.saveProgress()
    }
    void this.load(ep)
    this.props.onEpisodeChange?.(ep)
  }

  next(): void {
    if (this.state.nextEp != null) this.switchTo(this.state.nextEp)
  }
  prev(): void {
    if (this.state.prevEp != null) this.switchTo(this.state.prevEp)
  }

  // ------------------------------------------------------------ controls

  togglePlay(): void {
    const s = this.engine.snapshot()
    if (s.playing || (s.buffering && !s.ended)) {
      this.engine.pause()
      this.set({ playing: false, buffering: false })
      this.saveProgress()
      this.tracker.flush()
      this.logEp('pause', { pos: Math.floor(s.pos) })
    } else {
      this.engine.play()
      this.set({ playing: true })
    }
  }

  /** `log` = false for jumps the player makes itself (OP skip is logged as skip_op). */
  seekTo(sec: number, log = true): void {
    const dur = this.state.dur
    const t = dur > 0 ? Math.min(dur, Math.max(0, sec)) : Math.max(0, sec)
    const from = this.engine.snapshot().pos
    if (log && Math.abs(t - from) > 5) this.logEp('seek', { from: Math.floor(from), to: Math.floor(t) })
    this.engine.seek(t)
    this.set({ pos: t })
  }

  seekBy(delta: number): void {
    this.seekTo(this.engine.snapshot().pos + delta)
  }

  setRate(r: number): void {
    const rate = Math.min(3, Math.max(0.25, Math.round(r * 100) / 100))
    if (rate !== this.state.rate) {
      this.tracker.flush()
      this.logEp('speed', { rate })
    }
    this.engine.setRate(rate)
    this.set({ rate })
    void this.a7.settings.set({ rate })
  }

  /** Mirror the engine's audio renditions into the UI state (only when something changed). */
  private syncAudio(): void {
    const a = this.engine.audioTracks?.()
    if (!a) return
    const cur = this.state.audioTracks
    const same = cur.length === a.tracks.length && cur.every((t, i) => t.id === a.tracks[i].id) && this.state.audioTrack === a.current
    if (same) return
    this.set({ audioTracks: a.tracks, audioTrack: a.current })
    // a language picked on an earlier episode: switch this stream to it as soon as its tracks are known
    if (this.audioLang && a.tracks.length > 1) {
      const want = a.tracks.find((t) => t.lang === this.audioLang)
      if (want && want.id !== a.current) this.engine.setAudioTrack?.(want.id)
    }
  }

  /** Mirror the engine's quality renditions into the UI state and drive the slow-network hint. */
  private syncQuality(buffering: boolean): void {
    const q = this.engine.qualityInfo?.()
    if (!q) return
    const cur = this.state.qualityLevels
    const same = cur.length === q.levels.length && cur.every((l, i) => l.height === q.levels[i].height && l.bitrate === q.levels[i].bitrate)
    if (!same || this.state.qualitySel !== q.selected || this.state.qualityCur !== q.current) {
      this.set({ qualityLevels: same ? cur : q.levels, qualitySel: q.selected, qualityCur: q.current })
    }
    const now = performance.now()
    if (!buffering) {
      this.bufferingSince = null
      if (this.state.bufferHint) this.set({ bufferHint: null })
      return
    }
    this.bufferingSince ??= now
    if (shouldShowBufferHint({ levels: q.levels, selected: q.selected, bufferingMs: now - this.bufferingSince, alreadyShown: this.bufferHintShown })) {
      this.bufferHintShown = true
      this.set({ bufferHint: bufferHintText(q.levels, q.selected) })
    }
  }

  setQuality(index: number): void {
    this.engine.setQuality?.(index)
    this.bufferingSince = null
    this.set({ qualitySel: index, bufferHint: null })
  }

  /** 123-HD: switch to another server (dub / sub): remember it for the series, reload the stream, same spot. */
  setHdrAudio(label: string): void {
    if (!this.props.hdr || label === this.state.hdrAudio || !this.state.hdrAudios.includes(label)) return
    const at = this.engine.snapshot().pos
    setHdrPref(this.slug, label)
    this.saveProgress()
    this.resumeOverride = at > 0 ? at : null
    void this.load(this.state.ep)
  }

  setAudioTrack(id: number): void {
    const t = this.state.audioTracks.find((x) => x.id === id)
    if (!t) return
    this.audioLang = t.lang || null
    this.engine.setAudioTrack?.(id)
    this.set({ audioTrack: id })
  }

  setVolume(v: number): void {
    const volume = Math.min(1, Math.max(0, v))
    this.engine.setVolume(volume)
    const muted = volume === 0
    this.engine.setMuted(muted)
    this.set({ volume, muted })
    void this.a7.settings.set({ volume, muted })
  }

  toggleMute(): void {
    const muted = !this.state.muted
    if (!muted && this.state.volume === 0) {
      this.setVolume(0.5)
      return
    }
    this.engine.setMuted(muted)
    this.set({ muted })
    void this.a7.settings.set({ muted })
  }

  setPanelOpen(open: boolean): void {
    this.set({ panelOpen: open })
    void this.a7.settings.set({ panelOpen: open })
  }

  setTheater(on: boolean): void {
    this.set({ theater: on })
    void this.a7.settings.set({ theater: on })
  }

  /** "เล่นต่ออัตโนมัติ" switch of the episode column (same setting as the one in the settings screen). */
  setAutoNext(on: boolean): void {
    this.set({ autoNext: on })
    void this.a7.settings.set({ autoNext: on })
    if (!on) this.cancelAutoCountdown()
  }

  /** Auto-next turned off while an automatic countdown runs: stop it (a manual card stays). */
  private cancelAutoCountdown(): void {
    if (this.state.upNext && !this.state.upNext.manual) this.cancelUpNext()
  }

  markOpEnd(): void {
    const pos = Math.floor(this.engine.snapshot().pos)
    if (pos <= 0) return
    void this.a7.history.setSkip(this.props.slug, pos, null)
    this.baseSkip = { ...this.baseSkip, introEnd: pos }
    this.set({ introStart: 0, introEnd: pos })
    this.showPill(`จำแล้ว: เรื่องนี้ข้าม OP ไป ${formatTime(pos)}`, undefined, 3000)
  }

  markEdStart(): void {
    const s = this.engine.snapshot()
    if (s.dur <= 0 || s.pos >= s.dur) return
    const outro = Math.floor(s.dur - s.pos)
    void this.a7.history.setSkip(this.props.slug, null, outro)
    this.baseSkip = { ...this.baseSkip, outroSkip: outro }
    this.set({ outroSkip: outro })
    this.showPill(`จำแล้ว: เรื่องนี้ข้าม ED ก่อนจบ ${formatTime(outro)}`, undefined, 3000)
  }

  onPillAction(p: Pill): void {
    const a = p.action
    if (!a) return
    if (a.kind === 'skipIntro') {
      this.skipIntroNow(a.toSec, false)
    } else if (a.kind === 'keepIntro') {
      // "ดู OP": stop the countdown, leave a skip button up until the OP ends
      this.cancelIntroCountdown()
      this.showIntroButton(a.toSec, this.state.pos)
    }
  }

  /** Keyboard shortcut: run the visible pill's action (if any). Returns whether something ran. */
  triggerPillAction(): boolean {
    const p = this.state.pill
    if (!p?.action) return false
    // Enter during the OP countdown = skip now (the button itself is "ดู OP")
    if (p.action.kind === 'keepIntro') this.skipIntroNow(p.action.toSec, false)
    else this.onPillAction(p)
    return true
  }

  /** Short on-screen feedback for keyboard actions. */
  flash(text: string): void {
    const id = ++this.seq
    this.set({ osd: { id, text } })
    window.clearTimeout(this.osdTimer)
    this.osdTimer = window.setTimeout(() => {
      if (this.state.osd?.id === id) this.set({ osd: null })
    }, 900)
  }

  /** OP reached: count down 5 s (the OP keeps playing), then skip it. "ดู OP" cancels. */
  private offerSkipIntro(toSec: number, pos: number): void {
    this.cancelIntroCountdown()
    if ((toSec - pos) / (this.state.rate > 0 ? this.state.rate : 1) <= INTRO_COUNTDOWN_S) {
      this.showIntroButton(toSec, pos) // OP ends before the countdown would
      return
    }
    let left = INTRO_COUNTDOWN_S
    const action: PillAction = { kind: 'keepIntro', label: 'ดู OP', toSec }
    this.showPill(`ข้าม OP ใน ${left} วิ`, action, (INTRO_COUNTDOWN_S + 1) * 1000)
    const id = this.seq
    this.introTimer = window.setInterval(() => {
      if (this.state.pill?.id !== id) {
        this.cancelIntroCountdown() // replaced by another message: leave the OP alone
        return
      }
      left -= 1
      if (left > 0) this.set({ pill: { id, text: `ข้าม OP ใน ${left} วิ`, action } })
      else this.skipIntroNow(toSec, true)
    }, 1000)
  }

  private cancelIntroCountdown(): void {
    window.clearInterval(this.introTimer)
    this.introTimer = undefined
  }

  /** Jump past the OP (countdown ran out / button / Enter). No jump if playback already left the OP. */
  private skipIntroNow(toSec: number, auto: boolean): void {
    this.cancelIntroCountdown()
    if (this.state.pos >= toSec - 1) {
      if (this.state.pill?.action) this.set({ pill: null })
      return
    }
    this.logEp('skip_op', { from: Math.floor(this.state.pos), to: Math.floor(toSec), auto })
    this.seekTo(toSec, false)
    this.showPill(`ข้าม OP → ${formatTime(toSec)}`, undefined, 2000)
  }

  /** A skip button until the OP ends (no auto seek). */
  private showIntroButton(toSec: number, pos: number): void {
    const rate = this.state.rate > 0 ? this.state.rate : 1
    const ms = Math.min(120000, Math.max(3000, ((toSec - pos) / rate) * 1000))
    this.showPill('กำลังเล่น OP', { kind: 'skipIntro', label: 'ข้าม OP', toSec }, ms)
  }

  private showPill(text: string, action: Pill['action'], ms: number): void {
    const id = ++this.seq
    this.set({ pill: { id, text, action } })
    window.clearTimeout(this.pillTimer)
    this.pillTimer = window.setTimeout(() => this.dismissPill(id), ms)
  }

  private dismissPill(id: number): void {
    if (this.state.pill?.id === id) this.set({ pill: null })
  }

  /** Test / debug hook. */
  get engineRef(): PlayerEngine {
    return this.engine
  }
}

/** Map an A7Error (or anything) to a user-facing Thai reason (same texts as the Android app). */
export function describeError(e: unknown): string {
  const kind = (e as A7Error | undefined)?.kind
  switch (kind) {
    case 'Network': return 'ไม่มีเน็ต หรือเว็บไม่ตอบ'
    case 'Blocked': return 'เว็บโดน Cloudflare บล็อก หรือลิงก์โดนปฏิเสธ'
    case 'NotFound': return (e as A7Error).message || 'หาลิงก์วิดีโอไม่เจอ (เว็บอาจเปลี่ยน หรือโดน Cloudflare บล็อก)'
    case 'Parse': return 'อ่านหน้าเว็บไม่ได้ (เว็บอาจเปลี่ยนโครงหน้า)'
    default: return (e as Error | undefined)?.message || 'เกิดข้อผิดพลาดที่ไม่คาดคิด'
  }
}
