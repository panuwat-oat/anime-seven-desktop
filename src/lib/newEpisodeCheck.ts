/**
 * New-episode check: runs when the app opens and when the window regains focus (no background service),
 * at most once every 10 minutes. Per-device state in localStorage (never synced).
 */
import { useEffect, useRef, useSyncExternalStore } from 'react'
import type { History, SeriesCard } from '../shared-types'
import { buildEntries } from './entries'
import { sourceLabel } from './feed'
import { fetchSeries } from './seriesCache'
import { splitTitle } from '../player/format'
import {
  acknowledge, applyLatest, firstNew, isFinished, newCount, toastDue, toastText,
  type NewEpItem, type NewEpState, type NewEpStore
} from './newEpisodes'

const KEY = 'a7.newep'
const THROTTLE_MS = 10 * 60 * 1000
const MAX_SERIES = 24
const PARALLEL = 3
const TOAST_MS = 8000

function load(): NewEpStore {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? '{}')
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as NewEpStore) : {}
  } catch {
    return {}
  }
}

let store: NewEpStore = load()
const subs = new Set<() => void>()
const emit = () => subs.forEach((f) => f())
const subscribe = (cb: () => void) => {
  subs.add(cb)
  return () => {
    subs.delete(cb)
  }
}

function put(slug: string, st: NewEpState): void {
  store = { ...store, [slug]: st }
  try {
    localStorage.setItem(KEY, JSON.stringify(store))
  } catch {
    /* storage unavailable: in-memory state still works for this run */
  }
  emit()
}

/** Opening a series page: everything up to its newest episode is acknowledged. */
export function acknowledgeSeries(slug: string, latest: number): void {
  if (!slug || !(latest > 0)) return
  const cur = store[slug]
  if (cur && cur.baseline === latest && cur.latest === latest) return
  put(slug, acknowledge(cur, latest))
}

export function useNewEp(): NewEpStore {
  return useSyncExternalStore(subscribe, () => store)
}

// ---------------------------------------------------------------- toast

export interface NewEpToast {
  id: number
  title: string
  body: string
  /** Series to open: exactly one = "ดูเลย" plays it, several = "ดูเลย" shows the ดูต่อ list. */
  targets: { slug: string; seriesId: number }[]
}

let toast: NewEpToast | null = null
let toastSeq = 0
let toastTimer = 0
const toastSubs = new Set<() => void>()

function setToast(t: NewEpToast | null): void {
  toast = t
  window.clearTimeout(toastTimer)
  if (t) toastTimer = window.setTimeout(() => dismissNewEpToast(t.id), TOAST_MS)
  toastSubs.forEach((f) => f())
}

export function dismissNewEpToast(id?: number): void {
  if (toast && (id === undefined || toast.id === id)) setToast(null)
}

export function useNewEpToast(): NewEpToast | null {
  return useSyncExternalStore((cb) => {
    toastSubs.add(cb)
    return () => {
      toastSubs.delete(cb)
    }
  }, () => toast)
}

async function notify(title: string, body: string): Promise<void> {
  try {
    const n = await import('@tauri-apps/plugin-notification')
    let ok = await n.isPermissionGranted()
    if (!ok) ok = (await n.requestPermission()) === 'granted'
    if (ok) n.sendNotification({ title, body })
  } catch {
    /* no notification support: the in-app toast is enough */
  }
}

// ---------------------------------------------------------------- check

let lastCheckAt = 0
let running = false

async function loadCatalog(): Promise<SeriesCard[]> {
  const a = window.a7
  const parts = await Promise.all([a.ytCatalog(), a.fairyCatalog(), a.hdCatalog()].map((p) => p.catch(() => [] as SeriesCard[])))
  return parts.flat()
}

export async function checkNewEpisodes(getHistory: () => History): Promise<void> {
  const now = Date.now()
  if (running || (lastCheckAt > 0 && now - lastCheckAt < THROTTLE_MS)) return
  running = true
  lastCheckAt = now
  try {
    const catalog = await loadCatalog()
    const entries = buildEntries(getHistory(), catalog)
      .filter((e) => !isFinished(e.record) && e.seriesId !== null)
      .slice(0, MAX_SERIES)
    const found: NewEpItem[] = []
    const targets = new Map<string, number>()
    let next = 0
    const worker = async () => {
      while (next < entries.length) {
        const e = entries[next++]
        try {
          const d = await fetchSeries(e.seriesId as number)
          const latest = d.episodes.reduce((m, x) => Math.max(m, x.ep), 0)
          if (latest <= 0) continue
          put(e.slug, applyLatest(store[e.slug], latest))
          if (newCount(e.record, store[e.slug]) > 0) {
            const t = splitTitle(String(e.record.title ?? d.title ?? ''))[0] || d.title || e.slug
            found.push({ slug: e.slug, title: t, from: firstNew(e.record, store[e.slug]), to: latest, source: sourceLabel(e.slug, d), latest })
            targets.set(e.slug, e.seriesId as number)
          }
        } catch {
          /* one series failing never stops the others */
        }
      }
    }
    await Promise.all(Array.from({ length: Math.min(PARALLEL, entries.length) }, worker))

    // keep the history order (found[] is in completion order)
    const order = new Map(entries.map((e, i) => [e.slug, i]))
    const due = toastDue(found, store).sort((a, b) => (order.get(a.slug) ?? 0) - (order.get(b.slug) ?? 0))
    const text = toastText(due)
    if (!text) return
    for (const i of due) put(i.slug, { ...store[i.slug], toasted: i.latest })
    toastSeq += 1
    setToast({ id: toastSeq, ...text, targets: due.map((i) => ({ slug: i.slug, seriesId: targets.get(i.slug) as number })) })
    if (!document.hasFocus()) void notify(text.title, text.body)
  } finally {
    running = false
  }
}

/** Mount once (App shell): checks when history first loads and whenever the window regains focus. */
export function useNewEpisodeChecker(history: History, ready: boolean): void {
  const ref = useRef(history)
  ref.current = history
  useEffect(() => {
    if (!ready) return
    const run = () => void checkNewEpisodes(() => ref.current)
    run()
    window.addEventListener('focus', run)
    return () => window.removeEventListener('focus', run)
  }, [ready])
}
