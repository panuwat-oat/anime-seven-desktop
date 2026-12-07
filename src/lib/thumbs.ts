/**
 * Per-episode thumbnails (16:9 cards of the home grid and rows of the watch page's episode list).
 * Local to this machine only: never part of the synced history. The URL saved is the `poster` the app gets when it
 * resolves an episode's video source (already an `a7v://` URL, so the Referer-bound hosts load through the proxy).
 * Stored in localStorage, newest ~500 episodes kept.
 */

export const THUMB_CAP = 500
const LS_KEY = 'a7.epThumbs.v1'

/** `<slug>#<ep>`, the same key shape as the offline-download index. */
export function thumbKey(slug: string, ep: number): string {
  return `${slug}#${ep}`
}

/** Oldest first, newest last. */
export type ThumbEntries = Array<[string, string]>

/** Pure: put `url` under `key` as the newest entry (replacing an older one) and keep only the newest `cap`. */
export function putThumb(entries: ThumbEntries, key: string, url: string, cap = THUMB_CAP): ThumbEntries {
  const next = entries.filter(([k]) => k !== key)
  next.push([key, url])
  return next.length > cap ? next.slice(next.length - cap) : next
}

/** Pure: defensive parse of the stored JSON (anything unexpected -> empty). */
export function parseThumbs(raw: string | null | undefined): ThumbEntries {
  if (!raw) return []
  try {
    const v: unknown = JSON.parse(raw)
    if (!Array.isArray(v)) return []
    return v.filter((e): e is [string, string] => Array.isArray(e) && e.length === 2 && typeof e[0] === 'string' && typeof e[1] === 'string')
  } catch {
    return []
  }
}

/** Only real image URLs are worth keeping. */
export function isThumbUrl(url: unknown): url is string {
  return typeof url === 'string' && /^(https?|a7v):\/\//.test(url)
}

let entries: ThumbEntries | null = null
let version = 0
const listeners = new Set<() => void>()

function load(): ThumbEntries {
  if (entries) return entries
  let raw: string | null = null
  try {
    raw = typeof localStorage === 'undefined' ? null : localStorage.getItem(LS_KEY)
  } catch {
    raw = null
  }
  entries = parseThumbs(raw)
  return entries
}

export function getEpThumb(slug: string, ep: number): string | undefined {
  const key = thumbKey(slug, ep)
  const list = load()
  for (let i = list.length - 1; i >= 0; i--) if (list[i][0] === key) return list[i][1]
  return undefined
}

/** Remember the poster of an episode (no-op for non-URLs and for the value already stored). */
export function saveEpThumb(slug: string, ep: number, url: string | undefined | null): void {
  if (!isThumbUrl(url)) return
  if (getEpThumb(slug, ep) === url) return
  entries = putThumb(load(), thumbKey(slug, ep), url)
  version++
  try {
    if (typeof localStorage !== 'undefined') localStorage.setItem(LS_KEY, JSON.stringify(entries))
  } catch {
    /* storage full / unavailable: the in-memory copy still serves this session */
  }
  listeners.forEach((l) => l())
}

export function subscribeThumbs(cb: () => void): () => void {
  listeners.add(cb)
  return () => listeners.delete(cb)
}

export function thumbsVersion(): number {
  return version
}
