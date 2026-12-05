import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { PlayerController, type PlayerProps } from './controller'
import type { EngineSnapshot, LoadOptions, PlayerEngine } from './engine'
import type { A7Api, History, VideoInfo } from '../shared-types'
import { sourceLine } from './WatchInfo'

const SHOW = 'https://www.123-hdr.com/visionquest'
const NOT_FOUND = 'หาลิงก์ตัวเล่นจาก 123-HD ไม่เจอ (เว็บอาจเปลี่ยน)'

class HlsLike implements PlayerEngine {
  kind = 'hls' as const
  onError: ((m: string) => void) | null = null
  snap: EngineSnapshot = { pos: 0, dur: 0, buffered: 0, playing: false, buffering: false, ready: false, ended: false, adShowing: false }
  loads: LoadOptions[] = []
  load(o: LoadOptions) {
    this.loads.push(o)
    this.snap = { ...this.snap, pos: o.startSec, dur: 2700, ready: true, playing: true, ended: false }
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

function makeA7(resolve?: (url: string) => Promise<VideoInfo>) {
  const calls = { videoHdr: [] as string[], video4hd: [] as string[], video: [] as number[], progress: [] as Record<string, unknown>[] }
  const hist: History = {}
  const a7 = {
    video: vi.fn(async (id: number) => { calls.video.push(id); return { src: `a7v://m/${id}` } }),
    video4hd: vi.fn(async (url: string) => { calls.video4hd.push(url); return { src: 'http://a7v.localhost/x/master.m3u8' } }),
    videoHdr: vi.fn(async (url: string) => {
      calls.videoHdr.push(url)
      if (resolve) return resolve(url)
      return { src: 'http://a7v.localhost/main.24playerhd.com/newplaylist/abc/abc.m3u8', audio: 'พากย์ไทย' }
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
  seriesId: 4000000,
  slug: 'hdr-visionquest',
  title: 'VISIONQUEST (2026) วิกฤตวิชั่น',
  episodes: [1, 2, 3].map((ep) => ({ ep, playId: 0, url: ep === 1 ? SHOW : `${SHOW}-ep-${ep}`, season: 0, label: `ตอน ${ep}`, compilation: false })),
  ep: 1,
  startPos: 0,
  skip: { introEnd: 0, outroSkip: 0 },
  hdr: true,
  seriesUrl: SHOW,
  subtitle: '123-HD',
  onExit: () => undefined,
  ...over
})

describe('PlayerController — 123-HD source', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    ;(globalThis as unknown as { window: unknown }).window = globalThis
  })
  afterEach(() => vi.useRealTimers())

  it('resolves by episode URL, never prefetches, records the series page as seriesUrl, names the audio in the subtitle', async () => {
    const { a7, calls } = makeA7()
    const eng = new HlsLike()
    const c = new PlayerController(a7, eng, props())
    void c.start()
    await vi.advanceTimersByTimeAsync(400)
    const s = c.getSnapshot()
    expect(s.phase).toBe('ready')
    expect(calls.videoHdr).toEqual([SHOW])
    expect(calls.video).toEqual([])
    expect(calls.video4hd).toEqual([])
    expect(eng.loads[0].src).toContain('24playerhd.com')
    expect(s.seriesTitle).toBe('VISIONQUEST (2026) วิกฤตวิชั่น')
    expect(s.subtitle).toBe('ตอน 1 · 123-HD · พากย์ไทย')
    expect(calls.progress[0]).toMatchObject({ seriesUrl: SHOW, ep: 1, url: SHOW, nextUrl: `${SHOW}-ep-2` })
    expect(s.introEnd).toBe(0)
    expect(s.outroSkip).toBe(0)
    await vi.advanceTimersByTimeAsync(3000)
    expect(calls.videoHdr).toHaveLength(1)
    c.destroy()
  })

  it('the sub server is named too, and the next episode resolves its own page', async () => {
    const { a7, calls } = makeA7(async (url) => ({ src: 'http://a7v.localhost/x/m.m3u8', audio: url === SHOW ? 'ซับไทย' : 'พากย์ไทย' }))
    const eng = new HlsLike()
    const c = new PlayerController(a7, eng, props())
    void c.start()
    await vi.advanceTimersByTimeAsync(400)
    expect(c.getSnapshot().subtitle).toBe('ตอน 1 · 123-HD · ซับไทย')
    c.switchTo(2)
    await vi.advanceTimersByTimeAsync(600)
    expect(calls.videoHdr).toEqual([SHOW, `${SHOW}-ep-2`])
    expect(c.getSnapshot().subtitle).toBe('ตอน 2 · 123-HD · พากย์ไทย')
    c.destroy()
  })

  it('shows the not-found text when resolving fails', async () => {
    const { a7 } = makeA7(async () => { throw { kind: 'NotFound', message: NOT_FOUND } })
    const c = new PlayerController(a7, new HlsLike(), props())
    void c.start()
    await vi.advanceTimersByTimeAsync(400)
    const s = c.getSnapshot()
    expect(s.phase).toBe('error')
    expect(s.errorText).toContain(NOT_FOUND)
    c.destroy()
  })
})

describe('sourceLine — 123-HD', () => {
  const ui = { qualityLevels: [{ height: 360, bitrate: 5e5 }, { height: 1080, bitrate: 3e6 }], qualityCur: 1 }
  it('names the source and the audio of the live subtitle', () => {
    expect(sourceLine({ hdr: true, subtitle: '123-HD' }, { ...ui, subtitle: 'ตอน 2 · 123-HD · พากย์ไทย' })).toBe('123-HD · พากย์ไทย · 1080p')
    expect(sourceLine({ hdr: true, subtitle: '123-HD' }, { ...ui, subtitle: 'ตอน 2 · 123-HD' })).toBe('123-HD · 1080p')
    // other sources are untouched
    expect(sourceLine({ fourHd: true, subtitle: 'พากย์ไทย (4hd.me)' }, ui)).toBe('4hd.me · พากย์ไทย · 1080p')
  })
})
