import { describe, expect, it } from 'vitest'
import { takeSearchSlot } from './events'
import { WatchTracker, type WatchChunk } from './watchTracker'

describe('search dedupe', () => {
  it('skips the same normalised query inside 60 s', () => {
    const seen = new Map<string, number>()
    expect(takeSearchSlot('Frieren ', 1000, seen)).toBe(true)
    expect(takeSearchSlot('frieren', 30_000, seen)).toBe(false)
    expect(takeSearchSlot('frieren', 61_000, seen)).toBe(true)
    expect(takeSearchSlot('dr stone', 61_500, seen)).toBe(true)
    expect(takeSearchSlot('   ', 62_000, seen)).toBe(false)
  })
})

describe('WatchTracker', () => {
  const run = (steps: Array<[number, boolean, number?, number?]>, every = 60) => {
    const out: WatchChunk[] = []
    const w = new WatchTracker((c) => out.push(c), every)
    for (const [t, counting, ep = 1, rate = 1] of steps) w.tick(t, counting, ep, rate)
    return { out, w }
  }
  const secs = (from: number, to: number, counting: boolean, ep = 1, rate = 1): Array<[number, boolean, number, number]> => {
    const a: Array<[number, boolean, number, number]> = []
    for (let t = from; t <= to; t += 250) a.push([t, counting, ep, rate])
    return a
  }

  it('emits a chunk every 60 s of playing time', () => {
    const { out } = run(secs(0, 125_000, true))
    expect(out.map((c) => c.sec)).toEqual([60, 60])
  })
  it('does not count paused, buffering or ad time', () => {
    const { out, w } = run([...secs(0, 10_000, true), ...secs(10_250, 50_000, false), ...secs(50_250, 55_000, true)])
    expect(out).toEqual([])
    w.flush()
    expect(out).toHaveLength(1)
    expect(out[0].sec).toBe(15)
  })
  it('flush emits the remainder (>= 1 s) once and resets', () => {
    const { out, w } = run(secs(0, 4_000, true))
    w.flush()
    w.flush()
    expect(out).toEqual([{ ep: 1, sec: 4, rate: 1 }])
    const s = run(secs(0, 500, true))
    s.w.flush()
    expect(s.out).toEqual([])
  })
  it('a rate or episode change flushes the old span first', () => {
    const { out } = run([...secs(0, 5_000, true, 1, 1.5), ...secs(5_250, 8_000, true, 1, 1)])
    expect(out).toEqual([{ ep: 1, sec: 5, rate: 1.5 }])
    const e = run([...secs(0, 5_000, true, 1), ...secs(5_250, 8_000, true, 2)])
    expect(e.out).toEqual([{ ep: 1, sec: 5, rate: 1 }])
  })
  it('ignores a long gap between ticks (sleep / throttled timer)', () => {
    const { out, w } = run([[0, true], [250, true], [600_000, true], [600_250, true]])
    w.flush()
    expect(out).toEqual([])
  })
})
