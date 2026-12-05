/** Emit helpers for the stats log (docs/stats/SPEC.md §1). Everything is fire-and-forget: logging never blocks or breaks the UI. */

export type EventFields = Record<string, unknown>

/** Send one event to the backend (it adds id / t / dev and drops it while collection is off). */
export function emitEvent(type: string, fields: EventFields = {}): void {
  try {
    const p = window.a7?.events?.append({ type, ...fields })
    void p?.catch(() => undefined)
  } catch {
    /* logging must never throw into the UI */
  }
}

export const normQ = (q: string): string => q.trim().toLowerCase()

const SEARCH_DEDUPE_MS = 60_000
const lastSearch = new Map<string, number>()

/** True when this (normalised) query was not logged in the last 60 s; records it when so. */
export function takeSearchSlot(q: string, now: number, seen: Map<string, number> = lastSearch): boolean {
  const k = normQ(q)
  if (!k) return false
  const prev = seen.get(k)
  if (prev !== undefined && now - prev < SEARCH_DEDUPE_MS) return false
  seen.set(k, now)
  // keep the map small
  if (seen.size > 50) for (const [key, t] of seen) if (now - t >= SEARCH_DEDUPE_MS) seen.delete(key)
  return true
}

/** "search": Enter on the search box, or opening a result. */
export function emitSearch(q: string, results: number): void {
  if (takeSearchSlot(q, Date.now())) emitEvent('search', { q: q.trim(), results })
}
