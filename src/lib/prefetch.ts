import { useEffect, useState } from 'react'

/**
 * Episodes whose video link is already resolved ("prefetched" state in the episode grid, green tick).
 * Not part of window.a7: the player integration calls markPrefetched(playId) after video(playId) resolves.
 */
const set = new Set<number>()
const listeners = new Set<() => void>()

export function markPrefetched(playId: number) {
  if (set.has(playId)) return
  set.add(playId)
  listeners.forEach((l) => l())
}

export function usePrefetched(): ReadonlySet<number> {
  const [, setV] = useState(0)
  useEffect(() => {
    const l = () => setV((n) => n + 1)
    listeners.add(l)
    return () => {
      listeners.delete(l)
    }
  }, [])
  return set
}
