/**
 * Shared state of the offline downloads: the index pushed by the backend (`dl` event), the browser's online flag and
 * the "delete with undo" window. Module-level (not a context) so the player, which is mounted outside the app shell,
 * reads the very same values.
 */
import { useEffect, useState, useSyncExternalStore } from 'react'
import type { DlMap } from '../lib/downloads'
import { UNDO_MS } from '../lib/downloads'
import type { DlUsage } from '../shared-types'

type Sub = () => void

function store<T>(initial: T) {
  let value = initial
  const subs = new Set<Sub>()
  return {
    get: () => value,
    set: (v: T) => {
      value = v
      subs.forEach((s) => s())
    },
    subscribe: (s: Sub) => {
      subs.add(s)
      return () => subs.delete(s)
    }
  }
}

const dlStore = store<DlMap>({})
const onlineStore = store<boolean>(typeof navigator === 'undefined' ? true : navigator.onLine !== false)
let started = false

/** Idempotent: loads the index once and keeps it live. Safe to call before `window.a7.dl` exists (tests / smoke). */
export function startDownloads(): void {
  if (started || typeof window === 'undefined') return
  started = true
  window.addEventListener('online', () => onlineStore.set(true))
  window.addEventListener('offline', () => onlineStore.set(false))
  const dl = window.a7?.dl
  if (!dl) return
  dl.list().then((m) => dlStore.set(m)).catch(() => undefined)
  dl.onChange((m) => dlStore.set(m))
}

export function useDl(): DlMap {
  startDownloads()
  return useSyncExternalStore(dlStore.subscribe, dlStore.get)
}

/** `navigator.onLine` (Chromium: false when no network interface is connected). */
export function useOnline(): boolean {
  startDownloads()
  return useSyncExternalStore(onlineStore.subscribe, onlineStore.get)
}

/** Non-hook read for non-React code. */
export function currentDl(): DlMap {
  return dlStore.get()
}

// ------------------------------------------------------------------ delete with undo

const timers = new Map<string, number>()
const pendingStore = store<ReadonlySet<string>>(new Set())

function setPending(next: Set<string>) {
  pendingStore.set(next)
}

/** Keys whose delete is waiting out the undo window: the UI shows them as already gone. */
export function usePendingDeletes(): ReadonlySet<string> {
  return useSyncExternalStore(pendingStore.subscribe, pendingStore.get)
}

/** Hides the episode now and deletes its files for real after 5 s, unless [undoDelete] is called. */
export function deleteLater(key: string): void {
  const old = timers.get(key)
  if (old !== undefined) window.clearTimeout(old)
  setPending(new Set([...pendingStore.get(), key]))
  timers.set(
    key,
    window.setTimeout(() => {
      timers.delete(key)
      void window.a7.dl.remove(key).catch(() => undefined).finally(() => {
        const n = new Set(pendingStore.get())
        n.delete(key)
        setPending(n)
      })
    }, UNDO_MS)
  )
}

export function undoDelete(key: string): void {
  const t = timers.get(key)
  if (t !== undefined) window.clearTimeout(t)
  timers.delete(key)
  const n = new Set(pendingStore.get())
  n.delete(key)
  setPending(n)
}

// ------------------------------------------------------------------ usage

/** Storage numbers, re-read whenever the index changes (and once on mount). */
export function useDlUsage(active = true): DlUsage | null {
  const dl = useDl()
  const [u, setU] = useState<DlUsage | null>(null)
  useEffect(() => {
    if (!active || !window.a7?.dl) return
    let live = true
    window.a7.dl.usage().then((x) => live && setU(x)).catch(() => undefined)
    return () => {
      live = false
    }
  }, [dl, active])
  return u
}
