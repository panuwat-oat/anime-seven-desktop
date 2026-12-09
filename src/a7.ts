/**
 * `window.a7` shim: the whole frontend contract (docs/PLAN.md) over Tauri `invoke` + `listen`.
 * Importing this module installs `window.a7`. Rust errors `{kind, message}` are rethrown as Error with `.kind`.
 */
import { invoke } from '@tauri-apps/api/core'
import { listen, type UnlistenFn } from '@tauri-apps/api/event'
import { relaunch } from '@tauri-apps/plugin-process'
import type {
  A7Api,
  A7Event,
  A7Error,
  ConnectResult,
  DlEnqueueResult,
  DlMoveProgress,
  DlSettings,
  DlStatus,
  DlUsage,
  EventsInfo,
  FbInfo,
  FbLoginStart,
  GenreCacheEntry,
  History,
  MediaKey,
  MigrateResult,
  ProgressPatch,
  SeriesCard,
  SeriesDetail,
  Settings,
  SyncState,
  UpdateState,
  VideoInfo
} from './shared-types'

declare const __APP_VERSION__: string

export class A7Exception extends Error implements A7Error {
  kind: A7Error['kind']
  constructor(e: A7Error) {
    super(e.message)
    this.name = 'A7Exception'
    this.kind = e.kind
  }
}

async function call<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  try {
    return await invoke<T>(cmd, args)
  } catch (e) {
    if (e && typeof e === 'object' && 'kind' in e && 'message' in e) throw new A7Exception(e as A7Error)
    throw e instanceof Error ? e : new Error(String(e))
  }
}

/** Synchronous unsubscribe over the async `listen`. */
function on<T>(event: string, cb: (payload: T) => void): () => void {
  let un: UnlistenFn | null = null
  let dead = false
  void listen<T>(event, (e) => cb(e.payload)).then((u) => {
    if (dead) u()
    else un = u
  })
  return () => {
    dead = true
    un?.()
  }
}

export interface A7Extra {
  /** Fired when the backend enters/leaves mini mode by itself (minimize with miniOnMinimize). */
  onMini(cb: (on: boolean) => void): () => void
}

export const a7: A7Api & A7Extra = {
  home: () => call<SeriesCard[]>('home'),
  series: (id) => call<SeriesDetail>('series', { id }),
  search: (q) => call<SeriesCard[]>('search', { q }),
  ytCatalog: () => call<SeriesCard[]>('yt_catalog'),
  hdCatalog: () => call<SeriesCard[]>('hd_catalog'),
  video: (playId) => call<VideoInfo>('video', { playId }),
  video4hd: (url) => call<VideoInfo>('video_4hd', { url }),
  videoHdr: (url, preferred) => call<VideoInfo>('video_hdr', { url, preferred: preferred ?? null }),
  fairyCatalog: () => call<SeriesCard[]>('fairy_catalog'),
  videoFairy: (url) => call<VideoInfo>('video_fairy', { url }),
  /** YouTube episode: the IFrame API runs in the page itself (origin http://tauri.localhost); this is the plain embed URL. */
  ytEmbed: async (videoId, start = 0) =>
    `https://www.youtube.com/embed/${videoId}?enablejsapi=1&playsinline=1&rel=0&start=${Math.floor(start)}&origin=${encodeURIComponent(location.origin)}`,
  history: {
    get: () => call<History>('history_get'),
    progress: (slug, patch: ProgressPatch) => call<void>('history_progress', { slug, patch }),
    markWatched: (slug, ep) => call<void>('history_mark_watched', { slug, ep }),
    setSkip: (slug, introEnd, outroSkip) => call<void>('history_set_skip', { slug, introEnd, outroSkip }),
    remove: (slug) => call<void>('history_remove', { slug })
  },
  onHistory: (cb) => on<History>('history', cb),
  sync: {
    connect: (token) => call<ConnectResult>('sync_connect', { token }),
    disconnect: () => call<void>('sync_disconnect'),
    pull: () => call<void>('sync_pull'),
    state: () => call<SyncState>('sync_state')
  },
  onSync: (cb) => on<SyncState>('sync', cb),
  fb: {
    info: () => call<FbInfo>('fb_info'),
    loginStart: () => call<FbLoginStart>('fb_login_start'),
    loginWait: () => call<{ email: string | null }>('fb_login_wait'),
    loginCancel: () => call<void>('fb_login_cancel'),
    loginTest: () => call<{ email: string | null }>('fb_login_test'),
    migrate: () => call<MigrateResult>('fb_migrate'),
    signOut: () => call<void>('fb_sign_out')
  },
  onFb: (cb) => on<FbInfo>('fb', cb),
  settings: {
    get: () => call<Settings>('settings_get'),
    set: (partial) => call<Settings>('settings_set', { partial })
  },
  update: {
    check: () => call<void>('update_check'),
    async install() {
      await call<void>('update_install')
      const s = await call<UpdateState>('update_state')
      if (s.kind === 'Ready') {
        try {
          await relaunch()
        } catch {
          /* the NSIS installer normally ends the process itself */
        }
      }
    },
    state: () => call<UpdateState>('update_state'),
    failed: () => call<string | null>('update_failed')
  },
  onUpdate: (cb) => on<UpdateState>('update', cb),
  win: {
    mini: (on_) => call<boolean>('win_mini', { on: on_ }),
    pin: (on_) => call<boolean>('win_pin', { on: on_ }),
    fullscreen: (on_) => call<boolean>('win_fullscreen', { on: on_ ?? null })
  },
  onMediaKey: (cb) => on<MediaKey>('mediakey', cb),
  onMini: (cb) => on<boolean>('mini', cb),
  appVersion: () => __APP_VERSION__,
  events: {
    append: (ev) => call<void>('events_append', { ev }),
    all: () => call<A7Event[]>('events_all'),
    info: () => call<EventsInfo>('events_info'),
    clear: () => call<void>('events_clear'),
    sync: () => call<void>('events_sync')
  },
  genres: {
    cache: () => call<Record<string, GenreCacheEntry>>('genres_cache'),
    fetch: (items) => call<Record<string, GenreCacheEntry>>('genres_fetch', { items })
  },
  exportSave: (name, content) => call<string | null>('export_save', { name, content }),
  dl: {
    list: () => call<Record<string, DlStatus>>('dl_list'),
    enqueue: (items) => call<DlEnqueueResult>('dl_enqueue', { items }),
    pause: (key) => call<void>('dl_pause', { key }),
    resume: (key) => call<void>('dl_resume', { key }),
    cancel: (key) => call<void>('dl_cancel', { key }),
    remove: (key) => call<boolean>('dl_remove', { key }),
    removeSeries: (slug) => call<number>('dl_remove_series', { slug }),
    makeAuto: (key) => call<void>('dl_make_auto', { key }),
    keep: (key) => call<void>('dl_keep', { key }),
    retry: (key) => call<void>('dl_retry', { key }),
    usage: () => call<DlUsage>('dl_usage'),
    settings: () => call<DlSettings>('dl_settings'),
    setSettings: (partial) => call<DlSettings>('dl_set_settings', { partial }),
    moveDir: (newDir) => call<void>('dl_move_dir', { newDir }),
    openFolder: () => call<void>('dl_open_folder'),
    pickDir: () => call<string | null>('dl_pick_dir'),
    offlineSrc: (key) => call<string | null>('dl_offline_src', { key }),
    onChange: (cb) => on<Record<string, DlStatus>>('dl', cb),
    onMove: (cb) => on<DlMoveProgress>('dlmove', cb)
  }
}

declare global {
  interface Window {
    a7: A7Api & A7Extra
  }
}
window.a7 = a7
