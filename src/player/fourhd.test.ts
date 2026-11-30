import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { PlayerController, type PlayerProps } from './controller'
import type { AudioTrackInfo, EngineSnapshot, LoadOptions, PlayerEngine } from './engine'
import type { A7Api, History } from '../shared-types'

const SHOW = 'https://4hd.me/tvshows/the-mentalist/'

class HlsLike implements PlayerEngine {
  kind = 'hls' as const
  onError: ((m: string) => void) | null = null
  snap: EngineSnapshot = { pos: 0, dur: 0, buffered: 0, playing: false, buffering: false, ready: false, ended: false, adShowing: false }
  loads: LoadOptions[] = []
  tracks: AudioTrackInfo[] = []
  current = -1
  picked: number[] = []
  load(o: LoadOptions) {
    this.loads.push(o)
    this.snap = { ...this.snap, pos: o.startSec, dur: 2700, ready: true, playing: true, ended: false }
    // the manifest of a 4hd stream carries a Thai (default) and an English rendition
    this.tracks = [{ id: 0, name: 'ภาษาไทย', lang: 'th' }, { id: 1, name: 'English', lang: 'en' }]
    this.current = 0
  }
  play() {}
  pause() {}
  seek() {}
  setRate() {}
  setVolume() {}
  setMuted() {}
  snapshot() { return { ...this.snap } }
  audioTracks() { return { tracks: this.tracks, current: this.current } }
  setAudioTrack(id: number) { this.picked.push(id); this.current = id }
  stop() { this.snap = { ...this.snap, ready: false, playing: false, ended: false }; this.tracks = []; this.current = -1 }
  destroy() {}
}

function makeA7() {
  const calls = { video4hd: [] as string[], video: [] as number[], progress: [] as Record<string, unknown>[] }
  const hist: History = {}
  const a7 = {
    video: vi.fn(async (id: number) => { calls.video.push(id); return { src: `a7v://m/${id}` } }),
    video4hd: vi.fn(async (url: string) => { calls.video4hd.push(url); return { src: `http://a7v.localhost/cstr3.plasmacdn.com/${encodeURIComponent(url)}/master.m3u8` } }),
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
  seriesId: 2000000,
  slug: '4hd-the-mentalist',
  title: 'The Mentalist เดอะ เมนทัลลิสต์',
  episodes: [1, 2, 3].map((ep) => ({ ep, playId: 0, url: `https://4hd.me/episodes/m-${ep}/`, season: 1, label: `ซีซั่น 1 ตอน ${ep}`, compilation: false })),
  ep: 1,
  startPos: 0,
  skip: { introEnd: 0, outroSkip: 0 },
  fourHd: true,
  seriesUrl: SHOW,
  onExit: () => undefined,
  ...over
})

describe('PlayerController — 4hd source', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    ;(globalThis as unknown as { window: unknown }).window = globalThis
  })
  afterEach(() => vi.useRealTimers())

  it('resolves by episode URL, never prefetches, records the show page as seriesUrl, shows full title + label', async () => {
    const { a7, calls } = makeA7()
    const eng = new HlsLike()
    const c = new PlayerController(a7, eng, props())
    void c.start()
    await vi.advanceTimersByTimeAsync(400)
    const s = c.getSnapshot()
    expect(s.phase).toBe('ready')
    expect(calls.video4hd).toEqual(['https://4hd.me/episodes/m-1/'])
    expect(calls.video).toEqual([])
    expect(eng.loads[0].src).toContain('plasmacdn.com')
    expect(s.seriesTitle).toBe('The Mentalist เดอะ เมนทัลลิสต์')
    expect(s.subtitle).toBe('ซีซั่น 1 ตอน 1')
    expect(calls.progress[0]).toMatchObject({ seriesUrl: SHOW, ep: 1, url: 'https://4hd.me/episodes/m-1/', nextUrl: 'https://4hd.me/episodes/m-2/' })
    expect(s.introEnd).toBe(0)
    expect(s.outroSkip).toBe(0)
    // no prefetch of ep 2 even after being ready for a while
    await vi.advanceTimersByTimeAsync(3000)
    expect(calls.video4hd).toHaveLength(1)
    c.destroy()
  })

  it('exposes the audio renditions (Thai default) and keeps the chosen language on the next episode', async () => {
    const { a7 } = makeA7()
    const eng = new HlsLike()
    const c = new PlayerController(a7, eng, props())
    void c.start()
    await vi.advanceTimersByTimeAsync(400)
    expect(c.getSnapshot().audioTracks.map((t) => t.name)).toEqual(['ภาษาไทย', 'English'])
    expect(c.getSnapshot().audioTrack).toBe(0)
    c.setAudioTrack(1)
    expect(eng.picked).toEqual([1])
    expect(c.getSnapshot().audioTrack).toBe(1)
    // next episode loads a fresh stream (default = Thai) -> the controller flips it back to English
    c.switchTo(2)
    await vi.advanceTimersByTimeAsync(600)
    expect(eng.loads).toHaveLength(2)
    expect(eng.picked).toEqual([1, 1])
    expect(c.getSnapshot().audioTrack).toBe(1)
    c.destroy()
  })

  it('engines without audio tracks (YouTube) leave the picker list empty', async () => {
    const { a7 } = makeA7()
    const eng = new HlsLike()
    ;(eng as unknown as { audioTracks: undefined }).audioTracks = undefined
    const c = new PlayerController(a7, eng, props())
    void c.start()
    await vi.advanceTimersByTimeAsync(400)
    expect(c.getSnapshot().audioTracks).toEqual([])
    c.destroy()
  })
})
