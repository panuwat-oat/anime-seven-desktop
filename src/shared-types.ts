/** Types shared by main, preload and renderer. Mirrors data/Models.kt + sync/History.kt of the Android app. */

export interface SeriesCard {
  id: number
  url: string
  /** Cleaned title: without " ตอนที่ …" / "พากย์ไทย" / "ซับไทย" / status suffix. */
  title: string
  fullTitle: string
  posterUrl: string
  dub: boolean
  sub: boolean
  /** e.g. "ตอนที่ 1-24", empty if the page did not carry one. */
  episodeRangeText: string
  /** true for entries from the YouTube catalog. */
  youtube?: boolean
  /** History slug of a catalog entry (`yt-<key>` / `4hd-<key>` / `fa-<key>`). */
  slug?: string
}

export interface Episode {
  ep: number
  /** anime-seven play id; 0 for YouTube episodes. */
  playId: number
  url: string
  /** YouTube series only: season index (1-based), 0 = anime-seven. */
  season: number
  /** e.g. "ภาค 1 ตอน 3"; empty = show "ตอนที่ <ep>". */
  label: string
  /** One long clip for a whole season: no OP/ED skipping. */
  compilation: boolean
  /** YouTube catalog only: per-episode OP window [opStart, opEnd) in seconds; absent = use the series value. */
  opStart?: number
  opEnd?: number
  /** YouTube catalog only: ED starts this many seconds before the end (0 = post-credits, wait for the end); absent = series value. */
  edBeforeEnd?: number
}

export interface Season {
  name: string
  compilation: boolean
}

export interface SeriesDetail {
  id: number
  title: string
  fullTitle: string
  posterUrl: string
  description: string
  /** Key used by the userscript history, e.g. "swallowed-star". */
  slug: string
  episodes: Episode[]
  dub: boolean
  sub: boolean
  finished: boolean
  seasons: Season[]
  youtube: boolean
  channel: string
  /** 4hd.me series (Western TV, Thai dub): episode `url` is the 4hd.me page, resolved by `video4hd`; playId = 0. */
  fourhd?: boolean
  /** FairyAnime series (Thai dub, ids 3_000_000+): episode `url` is the fairyanime.net watch page, resolved by `videoFairy`; playId = 0. */
  fairy?: boolean
  /** 4hd only: the show page URL (history seriesUrl). */
  sourceUrl?: string
  /** Default (introEnd, outroSkip) for catalog series (YouTube / 4hd). */
  defaultSkip?: [number, number]
}

export interface VideoSource {
  manifestUrl: string
  posterUrl: string | null
  previewVttUrl: string | null
  status: string | null
}

/** What `window.a7.video(playId)` returns: all URLs are a7v:// (served by the video protocol). */
export interface VideoInfo {
  src: string
  poster?: string
  previewVtt?: string
}

export type ErrorKind = 'NotFound' | 'Blocked' | 'Network' | 'Parse'

export interface A7Error {
  kind: ErrorKind
  message: string
}

/** A history record: raw JSON so unknown fields survive. */
export interface HistRecord {
  deleted?: boolean
  updated?: number
  title?: string
  seriesUrl?: string
  ep?: number
  url?: string
  pos?: number
  dur?: number
  done?: boolean
  nextUrl?: string | null
  watched?: number[]
  skip?: { introEnd?: number; outroSkip?: number; t?: number; [k: string]: unknown }
  [k: string]: unknown
}
export type History = Record<string, HistRecord>

/** Patch accepted by history.progress (fields of a live record). */
export interface ProgressPatch {
  pos?: number
  dur?: number
  ep?: number
  url?: string
  title?: string
  seriesUrl?: string
  poster?: string
  done?: boolean
  nextUrl?: string | null
}

export type SyncState =
  | { kind: 'Off' }
  | { kind: 'Idle'; lastSyncMs: number }
  | { kind: 'Syncing' }
  | { kind: 'Error'; message: string }

export type UpdateState =
  | { kind: 'Idle' }
  | { kind: 'Checking' }
  | { kind: 'UpToDate' }
  | { kind: 'Available'; version: string }
  | { kind: 'Downloading'; pct: number }
  | { kind: 'Ready'; version: string }
  | { kind: 'Failed'; message: string }

export interface Settings {
  autoNext: boolean
  rate: number
  miniOnMinimize: boolean
  panelOpen: boolean
  volume: number
  muted: boolean
}

export const DEFAULT_SETTINGS: Settings = {
  autoNext: true,
  rate: 1,
  miniOnMinimize: false,
  panelOpen: true,
  volume: 1,
  muted: false
}

export type MediaKey = 'playpause' | 'next' | 'prev'

export interface ConnectResult {
  found: boolean
  seriesCount: number
}

export interface A7Api {
  home(): Promise<SeriesCard[]>
  series(id: number): Promise<SeriesDetail>
  search(q: string): Promise<SeriesCard[]>
  ytCatalog(): Promise<SeriesCard[]>
  /** 4hd.me catalog cards (ids 2_000_000+, slug `4hd-<key>`, url = show page). */
  hdCatalog(): Promise<SeriesCard[]>
  video(playId: number): Promise<VideoInfo>
  /** 4hd episode by its 4hd.me page URL; the link is resolved fresh each call (token bound to the UA, ~3 h). */
  video4hd(url: string): Promise<VideoInfo>
  /** FairyAnime catalog cards (ids 3_000_000+, slug `fa-<key>`, url = first watch page). */
  fairyCatalog(): Promise<SeriesCard[]>
  /** FairyAnime episode by its watch-page URL; resolved fresh each call. Fails with "ไฟล์วิดีโอตอนนี้หายจากต้นทางแล้ว" when the file is gone. */
  videoFairy(url: string): Promise<VideoInfo>
  /** YouTube episode: videoId -> embed page URL to load in a <webview>/iframe. */
  ytEmbed(videoId: string, start?: number): Promise<string>
  history: {
    get(): Promise<History>
    progress(slug: string, patch: ProgressPatch): Promise<void>
    markWatched(slug: string, ep: number): Promise<void>
    setSkip(slug: string, introEnd: number | null, outroSkip: number | null): Promise<void>
    remove(slug: string): Promise<void>
  }
  onHistory(cb: (h: History) => void): () => void
  sync: {
    connect(token: string): Promise<ConnectResult>
    disconnect(): Promise<void>
    pull(): Promise<void>
    state(): Promise<SyncState>
  }
  onSync(cb: (s: SyncState) => void): () => void
  settings: {
    get(): Promise<Settings>
    set(partial: Partial<Settings>): Promise<Settings>
  }
  update: {
    check(): Promise<void>
    install(): Promise<void>
    state(): Promise<UpdateState>
  }
  onUpdate(cb: (s: UpdateState) => void): () => void
  win: {
    /** Both return the NEW state. */
    mini(on: boolean): Promise<boolean>
    pin(on: boolean): Promise<boolean>
    fullscreen(on?: boolean): Promise<boolean>
  }
  onMediaKey(cb: (k: MediaKey) => void): () => void
  appVersion(): string
}
