import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { FAIRY_GONE, PlayerController, type PlayerProps } from './controller'
import type { EngineSnapshot, LoadOptions, PlayerEngine } from './engine'
import type { A7Api, History, SeriesCard } from '../shared-types'
import { buildEntries, isCatalogSlug, posterFor } from '../lib/entries'

class HlsLike implements PlayerEngine {
  kind = 'hls' as const
  onError: ((m: string) => void) | null = null
  snap: EngineSnapshot = { pos: 0, dur: 0, buffered: 0, playing: false, buffering: false, ready: false, ended: false, adShowing: false }
  loads: LoadOptions[] = []
  load(o: LoadOptions) {
    this.loads.push(o)
    this.snap = { ...this.snap, pos: o.startSec, dur: 1440, ready: true, playing: true, ended: false }
  }
  play() {}
  pause() {}
  seek() {}
  setRate() {}
  setVolume() {}
  setMuted() {}
  snapshot() { return { ...this.snap } }
  stop() { this.snap = { ...this.snap, ready: false, playing: false, ended: false } }
  destroy() {}
}

function makeA7(fail = false) {
  const calls = { videoFairy: [] as string[], video: [] as number[], progress: [] as Record<string, unknown>[] }
  const hist: History = {}
  const a7 = {
    video: vi.fn(async (id: number) => { calls.video.push(id); return { src: `a7v://m/${id}` } }),
    videoFairy: vi.fn(async (url: string) => {
      calls.videoFairy.push(url)
      if (fail) throw { kind: 'NotFound', message: FAIRY_GONE }
      return { src: 'http://a7v.localhost/anime.tonytonychopper.net/file2/JnvXvJf3/' }
    }),
    history: {
      get: async () => hist,
      progress: vi.fn(async (_s: string, p: Record<string, unknown>) => { calls.progress.push(p) }),
      markWatched: async () => undefined,
      setSkip: async () => undefined,
      remove: async () => undefined
    },
    onHistory: () => () => undefined,
    settings: { get: async () => ({ autoNext: true, rate: 1, miniOnMinimize: false, panelOpen: true, volume: 1, muted: false }), set: async (p: object) => p }
  } as unknown as A7Api
  return { a7, calls }
}

const props = (over: Partial<PlayerProps> = {}): PlayerProps => ({
  seriesId: 3000000,
  slug: 'fa-tank-chair-th',
  title: 'Tank Chair เข็นล่าฆ่าโหด',
  episodes: [1, 2, 3].map((ep) => ({ ep, playId: 0, url: `https://fairyanime.net/watch/w${ep}.html`, season: 0, label: `ตอนที่ ${ep}`, compilation: false })),
  ep: 1,
  startPos: 0,
  skip: { introEnd: 0, outroSkip: 0 },
  fairy: true,
  onExit: () => undefined,
  ...over
})

describe('PlayerController — FairyAnime source', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    ;(globalThis as unknown as { window: unknown }).window = globalThis
  })
  afterEach(() => vi.useRealTimers())

  it('resolves by watch URL through the hls engine, never prefetches, records the first episode as seriesUrl', async () => {
    const { a7, calls } = makeA7()
    const eng = new HlsLike()
    const c = new PlayerController(a7, eng, props())
    void c.start()
    await vi.advanceTimersByTimeAsync(400)
    expect(c.getSnapshot().phase).toBe('ready')
    expect(calls.videoFairy).toEqual(['https://fairyanime.net/watch/w1.html'])
    expect(eng.loads[0].src).toContain('tonytonychopper.net')
    expect(calls.progress[0]).toMatchObject({ seriesUrl: 'https://fairyanime.net/watch/w1.html', ep: 1 })
    await vi.advanceTimersByTimeAsync(3000)
    expect(calls.videoFairy).toHaveLength(1)
    expect(calls.video).toEqual([])
    c.destroy()
  })

  it('a failed resolve shows the "file gone" error state', async () => {
    const { a7 } = makeA7(true)
    const c = new PlayerController(a7, new HlsLike(), props())
    void c.start()
    await vi.advanceTimersByTimeAsync(400)
    expect(c.getSnapshot().phase).toBe('error')
    expect(c.getSnapshot().errorText).toBe('ไฟล์วิดีโอตอนนี้หายจากต้นทางแล้ว')
    c.destroy()
  })

  it('a dead segment (engine HTTP 404) is reported with the same message', async () => {
    const { a7 } = makeA7()
    const eng = new HlsLike()
    const c = new PlayerController(a7, eng, props())
    void c.start()
    await vi.advanceTimersByTimeAsync(400)
    eng.onError?.('ลิงก์วิดีโอหมดอายุหรือโดนบล็อก (HTTP 404)')
    expect(c.getSnapshot().phase).toBe('error')
    expect(c.getSnapshot().errorText).toBe('ไฟล์วิดีโอตอนนี้หายจากต้นทางแล้ว')
    c.destroy()
  })
})

describe('FairyAnime history entries', () => {
  const fa = { id: 3000000, url: 'https://fairyanime.net/watch/w1.html', title: 'Tank Chair', fullTitle: '', posterUrl: 'https://fairyanime.net/p.jpg', dub: true, sub: false, episodeRangeText: 'ตอนที่ 1-3', slug: 'fa-tank-chair-th' } as SeriesCard
  it('maps an fa-* slug to its catalog id and poster', () => {
    expect(isCatalogSlug('fa-tank-chair-th')).toBe(true)
    const entries = buildEntries({ 'fa-tank-chair-th': { ep: 2, seriesUrl: fa.url, updated: 1 } }, [fa])
    expect(entries[0].seriesId).toBe(3000000)
    expect(posterFor(entries[0], undefined, [fa])).toBe('https://fairyanime.net/p.jpg')
    const [lone] = buildEntries({ 'fa-x': { seriesUrl: 'https://www.anime-seven.com/3113/', updated: 1 } }, [fa])
    expect(lone.seriesId).toBeNull()
  })
})
