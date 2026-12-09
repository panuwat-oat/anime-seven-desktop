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
  /** History slug of a catalog entry (`yt-<key>` / `4hd-<key>` / `hdr-<key>` / `fa-<key>`). */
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
  /** 123-hdr.com series / movie (Thai dub or sub, ids 4_000_000+): episode `url` is the 123-hdr.com page, resolved by `videoHdr`; playId = 0. */
  hdr?: boolean
  /** 4hd / 123-HD only: the show page URL (history seriesUrl). */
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
  /** 123-HD only: label of the server in use (`พากย์ไทย` / `ซับไทย`). */
  audio?: string
  /** 123-HD only: labels of every server of the episode (dub first); the dub/sub chip shows with 2+. */
  audios?: string[]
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
  /** Whole series marked as finished (synced; cleared when an episode past everything seen starts). */
  finished?: boolean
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
  finished?: boolean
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
  /** Watch page theater mode (`T`): video full width, episode list underneath. */
  theater: boolean
}

export const DEFAULT_SETTINGS: Settings = {
  autoNext: true,
  rate: 1,
  miniOnMinimize: false,
  panelOpen: true,
  volume: 1,
  muted: false,
  theater: false
}

export type MediaKey = 'playpause' | 'next' | 'prev'

/** Offline download state of one episode (index key `"<slug>#<ep>"`). */
export type DlState = 'queued' | 'downloading' | 'paused' | 'done' | 'failed'

export interface DlStatus {
  state: DlState
  /** Bytes written so far (real size once done). */
  bytes: number
  /** 0..100 */
  percent: number
  /** true = chosen by hand (kept until deleted), false = automatic prefetch. */
  manual: boolean
  updatedMs: number
  playId: number
  url: string
  seriesId: number
  seriesTitle: string
  poster: string
  /** Thai, user-facing reason when failed. */
  error: string
  /** Upstream master / manifest URL used for the download. */
  manifestUrl: string
  /** bytes / second while downloading, else 0. */
  speed: number
}

export interface DlItem {
  slug: string
  ep: number
  playId: number
  url: string
  seriesId: number
  seriesTitle: string
  poster: string
}

export interface DlEnqueueResult {
  queued: number
  /** The batch does not fit the cap / free disk ("พื้นที่ไม่พอ"): nothing was queued. */
  refused: boolean
}

export interface DlUsage {
  total: number
  manual: number
  auto: number
  freeDisk: number
  cap: number
}

export interface DlSettings {
  autoPrefetch: boolean
  capGb: number
  /** Effective downloads directory. */
  dir: string
}

export interface DlMoveProgress {
  done: number
  total: number
  finished: boolean
  error?: string
}

export interface ConnectResult {
  found: boolean
  seriesCount: number
}

/** One line of the stats log (docs/stats/SPEC.md). Unknown fields are kept. */
export interface A7Event {
  id: string
  t: number
  dev?: string
  type: string
  [k: string]: unknown
}

export interface EventsInfo {
  dev: string
  /** The "เก็บสถิติการดู" switch. */
  collect: boolean
  count: number
  /** `t` of the first event (null = empty). */
  since: number | null
  dirty: boolean
  /** Events gist id; null = events sync off / not created yet (always null while signed in with Google). */
  gistId: string | null
  syncOn: boolean
  /** Signed in with Google: the events travel through Firebase. */
  firebase: boolean
  /** Firebase uid, for the `firebase database:get /users/<uid>/events` command; null when not signed in. */
  uid: string | null
}

/** What the settings row and the connect dialog show; also the payload of the `fb` event. */
export interface FbInfo {
  signedIn: boolean
  /** Signed in once but the refresh token is dead: only a new sign-in helps. */
  needsRelogin: boolean
  email: string | null
  /** The old GitHub token is still stored (migration not finished or never ran). */
  hasGistToken: boolean
  /** false = this build cannot do the code sign-in. */
  hasTvSecret: boolean
  migrating: boolean
  /** Debug build on the Firebase emulator: `fb.loginTest` works. */
  emulator: boolean
}

export interface FbLoginStart {
  /** The code to type at google.com/device. */
  userCode: string
  verificationUrl: string
  /** SVG markup of the QR code for `verificationUrl?user_code=…`. */
  qrSvg: string
  expiresAtMs: number
}

export type MigrateResult = { kind: 'Done'; series: number; events: number } | { kind: 'Partial'; reason: string }

export interface GenreCacheEntry {
  /** AniList genre names; empty = AniList does not know the title. */
  genres: string[]
  id: number | null
  t: number
}

export interface A7Api {
  home(): Promise<SeriesCard[]>
  series(id: number): Promise<SeriesDetail>
  search(q: string): Promise<SeriesCard[]>
  ytCatalog(): Promise<SeriesCard[]>
  /** The Western row: 4hd.me cards (ids 2_000_000+, slug `4hd-<key>`) then 123-HD cards (ids 4_000_000+, slug `hdr-<key>`); url = show page. */
  hdCatalog(): Promise<SeriesCard[]>
  video(playId: number): Promise<VideoInfo>
  /** 4hd episode by its 4hd.me page URL; the link is resolved fresh each call (token bound to the UA, ~3 h). */
  video4hd(url: string): Promise<VideoInfo>
  /** 123-HD episode by its 123-hdr.com page URL; resolved fresh each call. `audio` = the server label used. Fails with "หาลิงก์ตัวเล่นจาก 123-HD ไม่เจอ (เว็บอาจเปลี่ยน)". */
  videoHdr(url: string, preferred?: string): Promise<VideoInfo>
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
  /** Google sign-in (Firebase sync). */
  fb: {
    info(): Promise<FbInfo>
    /** Asks Google for a code; a code still being waited on is cancelled. Fails with "เวอร์ชันนี้ไม่มีค่า TV client" when the build has no secret. */
    loginStart(): Promise<FbLoginStart>
    /** Resolves when the code is approved and Firebase signed in (migration starts by itself); rejects "รหัสหมดอายุ" / "ยกเลิกแล้ว" / … */
    loginWait(): Promise<{ email: string | null }>
    loginCancel(): Promise<void>
    /** Debug + emulator only; rejects in release builds. */
    loginTest(): Promise<{ email: string | null }>
    /** Moves the old gist data to Firebase; safe to run again ("ลองอีกครั้ง"). */
    migrate(): Promise<MigrateResult>
    /** Local history stays; sync goes back to the gist when a GitHub token is still stored, else off. */
    signOut(): Promise<void>
  }
  onFb(cb: (i: FbInfo) => void): () => void
  settings: {
    get(): Promise<Settings>
    set(partial: Partial<Settings>): Promise<Settings>
  }
  update: {
    check(): Promise<void>
    install(): Promise<void>
    state(): Promise<UpdateState>
    /** Version the last restart-and-update tried to install but the app did not change (null = fine). */
    failed?(): Promise<string | null>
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
  /** Stats log (optional so test doubles can leave it out; every caller tolerates its absence). */
  events?: {
    /** `{type, ...fields}`; the backend adds id / t / dev and drops it while collection is off. */
    append(ev: { type: string; [k: string]: unknown }): Promise<void>
    all(): Promise<A7Event[]>
    info(): Promise<EventsInfo>
    /** "ลบสถิติทั้งหมด" */
    clear(): Promise<void>
    /** Pull + push the events gist now. */
    sync(): Promise<void>
  }
  /** AniList genre lookup (cached on this device). `q` = cleaned search title. */
  genres?: {
    cache(): Promise<Record<string, GenreCacheEntry>>
    fetch(items: { slug: string; q: string }[]): Promise<Record<string, GenreCacheEntry>>
  }
  /** Save dialog + write a text file; returns the path, null when cancelled. */
  exportSave?(name: string, content: string): Promise<string | null>
  /** Offline downloads (docs/offline-download.md). Keys are `"<slug>#<ep>"`. */
  dl: {
    list(): Promise<Record<string, DlStatus>>
    enqueue(items: DlItem[]): Promise<DlEnqueueResult>
    pause(key: string): Promise<void>
    resume(key: string): Promise<void>
    /** Stops and forgets an unfinished download (finished ones stay). */
    cancel(key: string): Promise<void>
    /** Deletes the files of an episode (any state). */
    remove(key: string): Promise<boolean>
    /** Deletes every finished episode of a series; returns how many. */
    removeSeries(slug: string): Promise<number>
    /** manual -> automatic ("ให้ลบเองหลังดูจบ"). */
    makeAuto(key: string): Promise<void>
    /** automatic -> manual ("เก็บไว้"). */
    keep(key: string): Promise<void>
    retry(key: string): Promise<void>
    usage(): Promise<DlUsage>
    settings(): Promise<DlSettings>
    /** autoPrefetch / capGb (25 | 50 | 100); the directory changes only through moveDir. */
    setSettings(partial: Partial<Pick<DlSettings, 'autoPrefetch' | 'capGb'>>): Promise<DlSettings>
    /** Moves every file to `newDir`; progress through onMove. */
    moveDir(newDir: string): Promise<void>
    openFolder(): Promise<void>
    /** Folder dialog; null when cancelled. */
    pickDir(): Promise<string | null>
    /** a7v:// URL of a finished download, null when the episode is not downloaded. */
    offlineSrc(key: string): Promise<string | null>
    /** Whole index (without file lists) on every state change; progress ~2/s. */
    onChange(cb: (all: Record<string, DlStatus>) => void): () => void
    onMove(cb: (p: DlMoveProgress) => void): () => void
  }
}
