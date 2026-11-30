import { useCallback, useEffect, useState } from 'react'
import type { SeriesDetail } from '../shared-types'

const cache = new Map<number, SeriesDetail>()
const inflight = new Map<number, Promise<SeriesDetail>>()
const listeners = new Set<() => void>()

export function peekSeries(id: number): SeriesDetail | undefined {
  return cache.get(id)
}

export function fetchSeries(id: number): Promise<SeriesDetail> {
  const hit = inflight.get(id)
  if (hit) return hit
  const p = window.a7
    .series(id)
    .then((d) => {
      cache.set(id, d)
      listeners.forEach((l) => l())
      return d
    })
    .finally(() => inflight.delete(id))
  inflight.set(id, p)
  return p
}

/** Re-render when any cached series changes. */
export function useSeriesCacheVersion(): number {
  const [v, setV] = useState(0)
  useEffect(() => {
    const l = () => setV((n) => n + 1)
    listeners.add(l)
    return () => {
      listeners.delete(l)
    }
  }, [])
  return v
}

/** Warm the cache for a list of series ids (errors are swallowed; poster stays a dark surface). */
export function useWarmSeries(ids: number[]) {
  const key = ids.join(',')
  useSeriesCacheVersion()
  useEffect(() => {
    for (const id of ids) {
      if (!cache.has(id)) fetchSeries(id).catch(() => undefined)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key])
}

export type SeriesUi =
  | { kind: 'loading' }
  | { kind: 'error'; error: unknown }
  | { kind: 'ready'; detail: SeriesDetail }

/** Cached detail shown at once (if any) and refreshed from the web. */
export function useSeries(id: number): { ui: SeriesUi; reload: () => void } {
  const [ui, setUi] = useState<SeriesUi>(() => {
    const d = cache.get(id)
    return d ? { kind: 'ready', detail: d } : { kind: 'loading' }
  })
  const [tick, setTick] = useState(0)
  useEffect(() => {
    let live = true
    const had = cache.get(id)
    if (!had) setUi({ kind: 'loading' })
    else setUi({ kind: 'ready', detail: had })
    window.a7
      .series(id)
      .then((d) => {
        cache.set(id, d)
        listeners.forEach((l) => l())
        if (live) setUi({ kind: 'ready', detail: d })
      })
      .catch((error) => {
        if (live && !cache.get(id)) setUi({ kind: 'error', error })
      })
    return () => {
      live = false
    }
  }, [id, tick])
  const reload = useCallback(() => setTick((n) => n + 1), [])
  return { ui, reload }
}
