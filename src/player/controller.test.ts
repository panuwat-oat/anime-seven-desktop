import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { PlayerController, type PlayerProps } from './controller'
import type { EngineSnapshot, LoadOptions, PlayerEngine } from './engine'
import type { A7Api, History } from '../shared-types'

class FakeEngine implements PlayerEngine {
  kind = 'hls' as const
  onError: ((m: string) => void) | null = null
  snap: EngineSnapshot = { pos: 0, dur: 0, buffered: 0, playing: false, buffering: false, ready: false, ended: false, adShowing: false }
  loads: LoadOptions[] = []
  seeks: number[] = []
  load(o: LoadOptions) {
    this.loads.push(o)
    this.snap = { ...this.snap, pos: o.startSec, dur: 1260, ready: true, playing: true, ended: false }
  }
  play() { this.snap.playing = true }
  pause() { this.snap.playing = false }
  seek(s: number) { this.seeks.push(s); this.snap.pos = s }
  setRate() {}
  setVolume() {}
  setMuted() {}
  snapshot() { return { ...this.snap } }
  stop() { this.snap = { ...this.snap, ready: false, playing: false, ended: false } }
  destroy() {}
}

function makeA7() {
  const calls = { progress: [] as unknown[], progressFull: [] as { slug: string; patch: Record<string, unknown> }[], watched: [] as number[], video: [] as number[], skip: [] as unknown[] }
  const hist: History = {}
  const a7 = {
    video: vi.fn(async (id: number) => { calls.video.push(id); return { src: `a7v://m/${id}` } }),
    history: {
      get: async () => hist,
      progress: vi.fn(async (slug: string, p: unknown) => { calls.progress.push(p); calls.progressFull.push({ slug, patch: p as Record<string, unknown> }) }),
      markWatched: vi.fn(async (_s: string, ep: number) => { calls.watched.push(ep) }),
      setSkip: vi.fn(async (...a: unknown[]) => { calls.skip.push(a) }),
      remove: async () => undefined
    },
    onHistory: () => () => undefined,
    settings: { get: async () => ({ autoNext: true, rate: 1.5, miniOnMinimize: false, panelOpen: true, volume: 1, muted: false }), set: async (p: object) => p }
  } as unknown as A7Api
  return { a7, calls, hist }
}

const props = (over: Partial<PlayerProps> = {}): PlayerProps => ({
  seriesId: 1,
  slug: 's',
  title: 'Swallowed Star มหาศึกล้างพิภพ',
  episodes: [1, 2, 3].map((ep) => ({ ep, playId: 100 + ep, url: `u${ep}`, season: 0, label: '', compilation: false })),
  ep: 2,
  startPos: 0,
  skip: { introEnd: 140, outroSkip: 180 },
  onExit: () => undefined,
  ...over
})

async function flush() {
  for (let i = 0; i < 8; i++) await Promise.resolve()
}

describe('PlayerController', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    ;(globalThis as unknown as { window: unknown }).window = globalThis
  })
  afterEach(() => vi.useRealTimers())

  it('ED with auto-next off: a card to confirm, no countdown', async () => {
    const { a7 } = makeA7()
    ;(a7.settings as unknown as { get: () => Promise<object> }).get = async () => ({ autoNext: false, rate: 1, miniOnMinimize: false, panelOpen: true, volume: 1, muted: false })
    const eng = new FakeEngine()
    const c = new PlayerController(a7, eng, props({ skip: { introEnd: 0, outroSkip: 180 } }))
    void c.start()
    await vi.advanceTimersByTimeAsync(300)
    eng.snap.pos = 1079
    await vi.advanceTimersByTimeAsync(250)
    eng.snap.pos = 1081
    await vi.advanceTimersByTimeAsync(250)
    expect(c.getSnapshot().upNext?.manual).toBe(true)
    await vi.advanceTimersByTimeAsync(15000)
    await flush()
    expect(c.getSnapshot().ep).toBe(2)
    expect(c.getSnapshot().upNext?.manual).toBe(true)
    c.destroy()
  })

  it('theater and the auto-next switch are remembered through the machine settings', async () => {
    const { a7 } = makeA7()
    const set = vi.fn(async (p: object) => p)
    ;(a7.settings as unknown as { set: typeof set }).set = set
    ;(a7.settings as unknown as { get: () => Promise<object> }).get = async () => ({ autoNext: true, rate: 1, miniOnMinimize: false, panelOpen: true, volume: 1, muted: false, theater: true })
    const c = new PlayerController(a7, new FakeEngine(), props())
    expect(c.getSnapshot().theater).toBe(false)
    void c.start()
    await vi.advanceTimersByTimeAsync(300)
    expect(c.getSnapshot().theater).toBe(true)
    c.setTheater(false)
    c.setAutoNext(false)
    expect(c.getSnapshot().theater).toBe(false)
    expect(c.getSnapshot().autoNext).toBe(false)
    expect(set).toHaveBeenCalledWith({ theater: false })
    expect(set).toHaveBeenCalledWith({ autoNext: false })
    c.destroy()
  })

  it('loads, offers OP skip (click seeks), ED -> 10 s countdown -> next episode', async () => {
    const { a7, calls } = makeA7()
    const eng = new FakeEngine()
    const changed: number[] = []
    const c = new PlayerController(a7, eng, props({ onEpisodeChange: (e) => changed.push(e) }))
    void c.start()
    await vi.advanceTimersByTimeAsync(300)

    let s = c.getSnapshot()
    expect(s.phase).toBe('ready')
    expect(s.ep).toBe(2)
    expect(s.rate).toBe(1.5)
    expect(s.prevEp).toBe(1)
    expect(s.nextEp).toBe(3)
    expect(eng.loads[0].src).toBe('a7v://m/102')
    expect(calls.video).toContain(103) // prefetch of the next episode
    expect(calls.video.filter((x) => x === 103)).toHaveLength(1)

    // OP: 5 s countdown; "ดู OP" cancels it and leaves a skip button
    expect(eng.seeks).toEqual([])
    expect(s.pill?.text).toBe('ข้าม OP ใน 5 วิ')
    expect(s.pill?.action).toEqual({ kind: 'keepIntro', label: 'ดู OP', toSec: 140 })
    await vi.advanceTimersByTimeAsync(2000)
    expect(c.getSnapshot().pill?.text).toBe('ข้าม OP ใน 3 วิ')
    c.onPillAction(c.getSnapshot().pill!)
    await vi.advanceTimersByTimeAsync(6000)
    expect(eng.seeks).toEqual([])
    s = c.getSnapshot()
    expect(s.pill?.text).toBe('กำลังเล่น OP')
    expect(s.pill?.action).toEqual({ kind: 'skipIntro', label: 'ข้าม OP', toSec: 140 })
    c.onPillAction(s.pill!)
    expect(eng.seeks).toEqual([140])
    expect(c.getSnapshot().pill?.text).toBe('ข้าม OP → 2:20')
    expect(c.getSnapshot().pill?.action).toBeUndefined()

    // play into the ED zone (thr = 1260 - 180 = 1080)
    eng.snap.pos = 1079
    await vi.advanceTimersByTimeAsync(250)
    eng.snap.pos = 1080.5
    await vi.advanceTimersByTimeAsync(250)
    s = c.getSnapshot()
    expect(s.upNext?.ep).toBe(3)
    // ED: 10 s countdown while the ED keeps playing
    expect(s.upNext?.manual).toBe(false)
    await vi.advanceTimersByTimeAsync(9000)
    await flush()
    expect(c.getSnapshot().ep).toBe(2)
    await vi.advanceTimersByTimeAsync(1500)
    await flush()
    s = c.getSnapshot()
    expect(s.upNext).toBeNull()
    expect(s.ep).toBe(3)
    expect(changed).toEqual([3])
    expect(calls.watched).toContain(2) // auto switch marks the finished episode watched
    expect(eng.loads[1].src).toBe('a7v://m/103') // prefetched result used
    expect(calls.video.filter((x) => x === 103)).toHaveLength(1)
    expect(eng.loads[1].rate).toBe(1.5) // speed kept
    c.destroy()
  })

  it('Esc/"ดูเครดิต" cancels the ED countdown; the real end starts it again', async () => {
    const { a7 } = makeA7()
    const eng = new FakeEngine()
    const c = new PlayerController(a7, eng, props({ skip: { introEnd: 0, outroSkip: 180 } }))
    void c.start()
    await vi.advanceTimersByTimeAsync(300)
    eng.snap.pos = 1079
    await vi.advanceTimersByTimeAsync(250)
    eng.snap.pos = 1081
    await vi.advanceTimersByTimeAsync(250)
    expect(c.getSnapshot().upNext?.manual).toBe(false)
    c.cancelUpNext()
    expect(c.getSnapshot().upNext).toBeNull()
    await vi.advanceTimersByTimeAsync(15000)
    expect(c.getSnapshot().ep).toBe(2)
    eng.snap.ended = true
    eng.snap.pos = 1260
    await vi.advanceTimersByTimeAsync(500)
    expect(c.getSnapshot().upNext?.manual).toBe(false)
    await vi.advanceTimersByTimeAsync(10500)
    await flush()
    expect(c.getSnapshot().ep).toBe(3)
    c.destroy()
  })

  it('saves progress every 5 s, marks watched past 90%, and ended -> next', async () => {
    const { a7, calls } = makeA7()
    const eng = new FakeEngine()
    const c = new PlayerController(a7, eng, props({ skip: { introEnd: 0, outroSkip: 0 }, ep: 3 }))
    void c.start()
    await vi.advanceTimersByTimeAsync(300)
    const before = calls.progress.length
    eng.snap.pos = 300
    await vi.advanceTimersByTimeAsync(5200)
    expect(calls.progress.length).toBeGreaterThan(before)
    expect(calls.progress.at(-1)).toMatchObject({ pos: 300, dur: 1260, ep: 3 })
    eng.snap.pos = 1200 // 95%
    await vi.advanceTimersByTimeAsync(5200)
    expect(calls.watched).toContain(3)
    expect(calls.progress.at(-1)).toMatchObject({ done: true })
    // last episode: ended shows "ตอนล่าสุดแล้ว" instead of a countdown
    eng.snap.ended = true
    await vi.advanceTimersByTimeAsync(300)
    expect(c.getSnapshot().pill?.text).toBe('ตอนล่าสุดแล้ว')
    expect(c.getSnapshot().upNext).toBeNull()
    c.destroy()
  })

  it('a paused player saves once, then leaves the record alone (another device may have moved on)', async () => {
    const { a7, calls } = makeA7()
    const eng = new FakeEngine()
    const c = new PlayerController(a7, eng, props({ ep: 2 }))
    void c.start()
    await vi.advanceTimersByTimeAsync(300)
    eng.snap.pos = 400
    eng.snap.playing = false
    await vi.advanceTimersByTimeAsync(5200)
    expect(calls.progress.at(-1)).toMatchObject({ pos: 400, ep: 2 })
    const n = calls.progress.length
    await vi.advanceTimersByTimeAsync(30000)
    c.destroy()
    expect(calls.progress.length).toBe(n)
  })

  describe('per-episode OP/ED (YouTube catalog)', () => {
    const yt = (e: Partial<PlayerProps['episodes'][number]>, over: Partial<PlayerProps> = {}) =>
      props({
        episodes: [1, 2, 3].map((ep) => ({ ep, playId: 0, url: `u${ep}`, season: 1, label: '', compilation: false, ...(ep === 2 ? e : {}) })),
        ...over
      })

    it('late OP: plays the cold open, jumps at opStart to opEnd; timeline shows the real range', async () => {
      const { a7 } = makeA7()
      const eng = new FakeEngine()
      const c = new PlayerController(a7, eng, yt({ opStart: 100, opEnd: 190 }))
      void c.start()
      await vi.advanceTimersByTimeAsync(300)
      expect(eng.seeks).toEqual([]) // cold open plays
      expect(c.getSnapshot().introStart).toBe(100)
      expect(c.getSnapshot().introEnd).toBe(190)
      eng.snap.pos = 100.5
      await vi.advanceTimersByTimeAsync(250)
      expect(eng.seeks).toEqual([]) // counting down
      expect(c.getSnapshot().pill?.action).toEqual({ kind: 'keepIntro', label: 'ดู OP', toSec: 190 })
      expect(c.triggerPillAction()).toBe(true) // Enter key = skip now
      expect(eng.seeks).toEqual([190])
      await vi.advanceTimersByTimeAsync(6000)
      expect(eng.seeks).toEqual([190]) // countdown is gone
      c.destroy()
    })

    it('OP countdown runs out: skips by itself after 5 s', async () => {
      const { a7 } = makeA7()
      const eng = new FakeEngine()
      const c = new PlayerController(a7, eng, yt({ opStart: 100, opEnd: 190 }))
      void c.start()
      await vi.advanceTimersByTimeAsync(300)
      eng.snap.pos = 100.5
      await vi.advanceTimersByTimeAsync(250)
      expect(c.getSnapshot().pill?.text).toBe('ข้าม OP ใน 5 วิ')
      await vi.advanceTimersByTimeAsync(4000)
      expect(eng.seeks).toEqual([])
      expect(c.getSnapshot().pill?.text).toBe('ข้าม OP ใน 1 วิ')
      await vi.advanceTimersByTimeAsync(1000)
      expect(eng.seeks).toEqual([190])
      expect(c.getSnapshot().pill?.text).toBe('ข้าม OP → 3:10')
      c.destroy()
    })

    it('per-episode times beat the series/user value (props.skip)', async () => {
      const { a7 } = makeA7()
      const eng = new FakeEngine()
      const c = new PlayerController(a7, eng, yt({ opStart: 30, opEnd: 120, edBeforeEnd: 90 }, { skip: { introEnd: 140, outroSkip: 180 } }))
      void c.start()
      await vi.advanceTimersByTimeAsync(300)
      const s = c.getSnapshot()
      expect([s.introEnd, s.introStart]).toEqual([120, 30])
      expect(s.outroSkip).toBe(90)
      // ED threshold uses 1260 - 90 = 1170, not the series 1080
      eng.snap.pos = 1079
      await vi.advanceTimersByTimeAsync(250)
      eng.snap.pos = 1081
      await vi.advanceTimersByTimeAsync(250)
      expect(c.getSnapshot().upNext).toBeNull()
      eng.snap.pos = 1169
      await vi.advanceTimersByTimeAsync(250)
      eng.snap.pos = 1171
      await vi.advanceTimersByTimeAsync(250)
      expect(c.getSnapshot().upNext?.ep).toBe(3)
      expect(c.getSnapshot().upNext?.manual).toBe(false)
      c.destroy()
    })

    it('ed 0 (post-credits scene): no early next episode, waits for the end', async () => {
      const { a7 } = makeA7()
      const eng = new FakeEngine()
      const c = new PlayerController(a7, eng, yt({ opStart: 30, opEnd: 120, edBeforeEnd: 0 }))
      void c.start()
      await vi.advanceTimersByTimeAsync(300)
      for (const p of [1079, 1081, 1200, 1250]) {
        eng.snap.pos = p
        await vi.advanceTimersByTimeAsync(250)
      }
      expect(c.getSnapshot().upNext).toBeNull()
      eng.snap.ended = true
      await vi.advanceTimersByTimeAsync(300)
      expect(c.getSnapshot().upNext?.ep).toBe(3)
      expect(c.getSnapshot().upNext?.manual).toBe(false)
      c.destroy()
    })

    it('episode without per-episode times falls back to the series value', async () => {
      const { a7 } = makeA7()
      const eng = new FakeEngine()
      const c = new PlayerController(a7, eng, yt({}))
      void c.start()
      await vi.advanceTimersByTimeAsync(300)
      expect(eng.seeks).toEqual([])
      expect(c.getSnapshot().pill?.action?.toSec).toBe(140)
      expect(c.getSnapshot().introStart).toBe(0)
      c.destroy()
    })
  })

  it('resumes from startPos and marks OP / ED', async () => {
    const { a7, calls } = makeA7()
    const eng = new FakeEngine()
    const c = new PlayerController(a7, eng, props({ startPos: 600 }))
    void c.start()
    await vi.advanceTimersByTimeAsync(300)
    expect(eng.loads[0].startSec).toBe(600)
    eng.snap.pos = 700.9
    c.markOpEnd()
    expect(calls.skip.at(-1)).toEqual(['s', 700, null])
    expect(c.getSnapshot().introEnd).toBe(700)
    c.markEdStart()
    expect(calls.skip.at(-1)).toEqual(['s', null, 559])
    c.destroy()
  })

  it('reports an A7 error and retries', async () => {
    const { a7 } = makeA7()
    ;(a7.video as ReturnType<typeof vi.fn>).mockRejectedValueOnce({ kind: 'Blocked', message: 'x' })
    const eng = new FakeEngine()
    const c = new PlayerController(a7, eng, props())
    void c.start()
    await vi.advanceTimersByTimeAsync(300)
    expect(c.getSnapshot().phase).toBe('error')
    expect(c.getSnapshot().errorText).toContain('Cloudflare')
    c.retry()
    await vi.advanceTimersByTimeAsync(300)
    expect(c.getSnapshot().phase).toBe('ready')
    c.destroy()
  })
  describe('offline downloads', () => {
    const withDl = (a7: A7Api, done: Record<string, string>) => {
      ;(a7 as unknown as { dl: unknown }).dl = { offlineSrc: vi.fn(async (k: string) => done[k] ?? null) }
    }
    afterEach(() => vi.unstubAllGlobals())

    it('no network: a downloaded episode plays from disk without resolving, a missing one says it is not downloaded', async () => {
      const { a7, calls } = makeA7()
      withDl(a7, { 's#2': 'http://a7v.localhost/cat.animenani.com/o/q/a' })
      vi.stubGlobal('navigator', { onLine: false })
      const eng = new FakeEngine()
      const c = new PlayerController(a7, eng, props({ ep: 2 }))
      void c.start()
      await vi.advanceTimersByTimeAsync(300)
      expect(c.getSnapshot().phase).toBe('ready')
      expect(eng.loads[0].src).toBe('http://a7v.localhost/cat.animenani.com/o/q/a')
      expect(calls.video).toEqual([]) // never asked the site, never prefetched the next one
      c.next() // ep 3 is not downloaded
      await vi.advanceTimersByTimeAsync(300)
      expect(c.getSnapshot().phase).toBe('error')
      expect(c.getSnapshot().errorText).toContain('ยังไม่ได้โหลด')
      c.destroy()
    })

    it('online but resolving fails: falls back to the downloaded copy; without one the error stays', async () => {
      const { a7 } = makeA7()
      withDl(a7, { 's#2': 'http://a7v.localhost/x' })
      ;(a7.video as ReturnType<typeof vi.fn>).mockRejectedValueOnce({ kind: 'Network', message: 'down' })
      const eng = new FakeEngine()
      const c = new PlayerController(a7, eng, props({ ep: 2 }))
      void c.start()
      await vi.advanceTimersByTimeAsync(300)
      expect(c.getSnapshot().phase).toBe('ready')
      expect(eng.loads[0].src).toBe('http://a7v.localhost/x')
      c.destroy()

      const { a7: b } = makeA7()
      withDl(b, {})
      ;(b.video as ReturnType<typeof vi.fn>).mockRejectedValueOnce({ kind: 'Network', message: 'down' })
      const c2 = new PlayerController(b, new FakeEngine(), props({ ep: 2 }))
      void c2.start()
      await vi.advanceTimersByTimeAsync(300)
      expect(c2.getSnapshot().phase).toBe('error')
      c2.destroy()
    })
  })

  it('every progress patch keeps ep / url / nextUrl consistent across in-place episode switches', async () => {
    const { a7, calls } = makeA7()
    const eng = new FakeEngine()
    const c = new PlayerController(a7, eng, props({ skip: { introEnd: 0, outroSkip: 0 }, ep: 1 }))
    void c.start()
    await vi.advanceTimersByTimeAsync(300)
    eng.snap.pos = 100
    await vi.advanceTimersByTimeAsync(5200)
    c.next() // 1 -> 2, saves the old episode first
    await vi.advanceTimersByTimeAsync(300)
    eng.snap.pos = 200
    await vi.advanceTimersByTimeAsync(5200)
    c.next() // 2 -> 3
    await vi.advanceTimersByTimeAsync(300)
    eng.snap.pos = 1200 // >90%: done:true saves
    await vi.advanceTimersByTimeAsync(5200)
    eng.snap.ended = true
    await vi.advanceTimersByTimeAsync(500)
    c.destroy()
    expect(calls.progressFull.length).toBeGreaterThan(6)
    const urlOf = (ep: number) => `u${ep}`
    for (const { patch } of calls.progressFull) {
      const ep = patch.ep as number
      expect(typeof ep).toBe('number')
      expect(patch.url).toBe(urlOf(ep))
      expect(patch.nextUrl).toBe(ep < 3 ? urlOf(ep + 1) : null)
    }
    expect(new Set(calls.progressFull.map((x) => x.patch.ep))).toEqual(new Set([1, 2, 3]))
  })

  it('never writes history under another slug or for an episode of another series', async () => {
    const { a7, calls } = makeA7()
    const eng = new FakeEngine()
    const c = new PlayerController(a7, eng, props({ skip: { introEnd: 0, outroSkip: 0 }, ep: 2 }))
    void c.start()
    await vi.advanceTimersByTimeAsync(300)
    const n = calls.progressFull.length
    // a stray props update for a different series (e.g. an anime-seven episode list for a yt-* player) is ignored
    c.setProps(props({ slug: 'yt-dr-stone', ep: 244, episodes: [243, 244, 245].map((ep) => ({ ep, playId: 900 + ep, url: `https://www.anime-seven.com/play/9/x-${ep}.html`, season: 0, label: '', compilation: false })) }))
    eng.snap.pos = 300
    await vi.advanceTimersByTimeAsync(5200)
    expect(c.getSnapshot().ep).toBe(2)
    expect(calls.progressFull.length).toBeGreaterThan(n)
    for (const { slug, patch } of calls.progressFull) {
      expect(slug).toBe('s')
      expect([1, 2, 3]).toContain(patch.ep)
      expect(String(patch.url)).not.toContain('anime-seven.com')
    }
    expect((a7.history.markWatched as ReturnType<typeof vi.fn>).mock.calls.every((x) => x[0] === 's')).toBe(true)
    c.destroy()
  })
  describe('stats log', () => {
    const logged = (a7: A7Api) => {
      const evs: Array<Record<string, unknown>> = []
      ;(a7 as unknown as { events: unknown }).events = { append: vi.fn(async (e: Record<string, unknown>) => { evs.push(e) }) }
      return evs
    }

    it('play, 60 s watch chunk, pause, speed and ep_end', async () => {
      const { a7 } = makeA7()
      const evs = logged(a7)
      const eng = new FakeEngine()
      const c = new PlayerController(a7, eng, props({ skip: { introEnd: 0, outroSkip: 0 } }))
      void c.start()
      await vi.advanceTimersByTimeAsync(300)
      expect(evs.find((e) => e.type === 'play')).toEqual({ type: 'play', slug: 's', ep: 2, title: 'Swallowed Star มหาศึกล้างพิภพ', pos: 0 })
      await vi.advanceTimersByTimeAsync(61_000)
      const chunks = evs.filter((e) => e.type === 'watch')
      expect(chunks).toEqual([{ type: 'watch', slug: 's', ep: 2, sec: 60, rate: 1.5 }])
      c.togglePlay()
      expect(evs.filter((e) => e.type === 'pause')).toEqual([{ type: 'pause', slug: 's', ep: 2, pos: 0 }])
      // paused: nothing more is counted
      const n = evs.length
      await vi.advanceTimersByTimeAsync(20_000)
      expect(evs.length).toBe(n)
      c.setRate(2)
      expect(evs.filter((e) => e.type === 'speed')).toEqual([{ type: 'speed', slug: 's', ep: 2, rate: 2 }])
      c.setRate(2)
      expect(evs.filter((e) => e.type === 'speed')).toHaveLength(1)
      // crossing 90 %: ep_end once
      eng.snap.pos = 1200
      c.togglePlay()
      await vi.advanceTimersByTimeAsync(11_000)
      expect(evs.filter((e) => e.type === 'ep_end')).toEqual([{ type: 'ep_end', slug: 's', ep: 2, pct: 95 }])
      c.destroy()
    })

    it('an automatic OP skip is skip_op (auto) and not a seek', async () => {
      const { a7 } = makeA7()
      const evs = logged(a7)
      const eng = new FakeEngine()
      const c = new PlayerController(a7, eng, props())
      void c.start()
      await vi.advanceTimersByTimeAsync(300)
      await vi.advanceTimersByTimeAsync(6500)
      expect(eng.seeks).toEqual([140])
      expect(evs.filter((e) => e.type === 'skip_op')).toEqual([{ type: 'skip_op', slug: 's', ep: 2, from: 0, to: 140, auto: true }])
      expect(evs.some((e) => e.type === 'seek')).toBe(false)
      // a user scrub of more than 5 s is a seek
      eng.snap.pos = 150
      c.seekBy(30)
      c.seekBy(2)
      expect(evs.filter((e) => e.type === 'seek')).toEqual([{ type: 'seek', slug: 's', ep: 2, from: 150, to: 180 }])
      c.destroy()
    })

    it('the "ข้ามเลย" button is skip_op with auto = false', async () => {
      const { a7 } = makeA7()
      const evs = logged(a7)
      const c = new PlayerController(a7, new FakeEngine(), props())
      void c.start()
      await vi.advanceTimersByTimeAsync(300)
      c.triggerPillAction()
      expect(evs.filter((e) => e.type === 'skip_op')).toEqual([{ type: 'skip_op', slug: 's', ep: 2, from: 0, to: 140, auto: false }])
      c.destroy()
    })
  })
})
