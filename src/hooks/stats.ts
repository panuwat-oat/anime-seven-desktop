import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { EventsInfo, GenreCacheEntry, History } from '../shared-types'
import { cleanTitleForAniList, latestTitles, mapAniGenres, watchedSlugs, type GenresOf, type StatEvent } from '../lib/stats'

export interface StatsData {
  /** null until the first read. */
  events: StatEvent[] | null
  info: EventsInfo | null
  /** AniList lookups are running. */
  fetching: boolean
  genresOf: GenresOf
  reload: () => Promise<void>
}

/** Reads the event log (pulling the other devices' events once on open) and looks genres up on AniList for what was watched. */
export function useStatsData(history: History): StatsData {
  const [events, setEvents] = useState<StatEvent[] | null>(null)
  const [info, setInfo] = useState<EventsInfo | null>(null)
  const [cache, setCache] = useState<Record<string, GenreCacheEntry>>({})
  const [fetching, setFetching] = useState(false)
  const asked = useRef(new Set<string>())
  const historyRef = useRef(history)
  historyRef.current = history
  // not tied to one effect run: a re-run (StrictMode, events reloaded after sync) must not drop a lookup in flight
  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])

  const reload = useCallback(async () => {
    const ev = window.a7.events
    if (!ev) {
      setEvents([])
      return
    }
    try {
      const [all, i] = await Promise.all([ev.all(), ev.info()])
      setEvents(all as StatEvent[])
      setInfo(i)
    } catch {
      setEvents((cur) => cur ?? [])
    }
  }, [])

  useEffect(() => {
    let live = true
    void (async () => {
      await reload()
      window.a7.genres?.cache().then((c) => live && setCache(c)).catch(() => undefined)
      // other devices' events (and ours going out); the page shows what is local right away
      try {
        await window.a7.events?.sync()
        if (live) await reload()
      } catch {
        /* offline / sync off: local data only */
      }
    })()
    return () => {
      live = false
    }
  }, [reload])

  useEffect(() => {
    if (!events || !window.a7.genres) return
    const titles = latestTitles(events)
    const items: { slug: string; q: string }[] = []
    for (const slug of watchedSlugs(events)) {
      if (asked.current.has(slug)) continue
      asked.current.add(slug)
      const q = cleanTitleForAniList(titles.get(slug) ?? historyRef.current[slug]?.title ?? '')
      if (q) items.push({ slug, q })
    }
    if (!items.length) return
    setFetching(true)
    window.a7.genres
      .fetch(items)
      .then((r) => mounted.current && setCache((c) => ({ ...c, ...r })))
      .catch(() => items.forEach((it) => asked.current.delete(it.slug))) // retry on the next load
      .finally(() => mounted.current && setFetching(false))
  }, [events])

  // a title AniList does not know (cached miss) is "unknown", not "no genres"
  const genresOf = useMemo<GenresOf>(
    () => (slug) => {
      const e = cache[slug]
      return e && e.genres.length > 0 ? mapAniGenres(e.genres) : null
    },
    [cache]
  )
  return { events, info, fetching, genresOf, reload }
}
