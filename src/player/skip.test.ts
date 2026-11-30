import { describe, expect, it } from 'vitest'
import { SkipController } from './skip'

const DUR = 1260 // 21:00
const NONE = { kind: 'None' }

describe('SkipController', () => {
  it('ignores ticks while the duration is unknown', () => {
    const c = new SkipController(0, 140, 180, 0)
    expect(c.onTick(1, 0, true)).toEqual(NONE)
    expect(c.onTick(1, NaN, true)).toEqual(NONE)
    expect(c.onTick(1, Infinity, true)).toEqual(NONE)
  })

  it('resumes to the saved position once, with reason Resume', () => {
    const c = new SkipController(0, 140, 180, 600)
    expect(c.onTick(0.5, DUR, true)).toEqual({ kind: 'SeekTo', sec: 600, reason: 'Resume' })
    // after resuming the intro is considered handled
    expect(c.onTick(600, DUR, true)).toEqual(NONE)
  })

  it('does not resume when near the start, inside the OP, or near the end', () => {
    expect(new SkipController(0, 140, 180, 100).onTick(0, DUR, true).kind).not.toBe('Resume')
    // resume <= introEnd: falls through to intro skip instead
    const c = new SkipController(0, 140, 180, 100)
    expect(c.onTick(0, DUR, true)).toEqual({ kind: 'OfferSkipIntro', toSec: 140 })
    // resume within 30 s of the end is ignored
    const d = new SkipController(0, 140, 180, DUR - 10)
    expect(d.onTick(0, DUR, true)).toEqual({ kind: 'OfferSkipIntro', toSec: 140 })
    // already at the resume position (<5 s away)
    const e = new SkipController(0, 140, 180, 600)
    expect(e.onTick(598, DUR, true)).toEqual(NONE)
  })

  it('offers the intro skip once (no seek)', () => {
    const c = new SkipController(0, 140, 180, 0)
    expect(c.onTick(3, DUR, true)).toEqual({ kind: 'OfferSkipIntro', toSec: 140 })
    expect(c.onTick(4, DUR, true)).toEqual(NONE) // offered once only
    expect(c.onTick(5, DUR, true)).toEqual(NONE)
  })

  it('does not skip when introEnd is 0, past the intro, or the clip is short', () => {
    expect(new SkipController(0, 0, 0, 0).onTick(2, DUR, true)).toEqual(NONE)
    const past = new SkipController(0, 140, 180, 0)
    expect(past.onTick(200, DUR, true)).toEqual(NONE)
    expect(past.onTick(5, DUR, true)).toEqual(NONE) // marked skipped by being past the OP
    expect(new SkipController(0, 140, 180, 0).onTick(3, 190, true)).toEqual(NONE) // dur <= introEnd + 60
  })

  it('offers next episode (OfferNext) when playback crosses duration - outroSkip', () => {
    const c = new SkipController(0, 140, 180, 0)
    c.onTick(3, DUR, true) // intro skip
    c.onTick(1000, DUR, true)
    c.onTick(1079, DUR, true)
    expect(c.onTick(1080.4, DUR, true)).toEqual({ kind: 'OfferNext' }) // thr = 1080
  })

  it('does not fire on a seek into the ED zone, when paused, or for short clips', () => {
    const jump = new SkipController(0, 140, 180, 0)
    jump.onTick(200, DUR, true)
    expect(jump.onTick(1150, DUR, true)).toEqual(NONE) // jump > 3 s
    const paused = new SkipController(0, 140, 180, 0)
    paused.onTick(1078, DUR, false)
    expect(paused.onTick(1081, DUR, false)).toEqual(NONE)
    const off = new SkipController(0, 140, 0, 0) // outroSkip 0 = wait for the real end
    off.onTick(1000, DUR, true)
    expect(off.onTick(1259, DUR, true)).toEqual(NONE)
    const short = new SkipController(0, 140, 180, 0) // dur <= outro + intro + 300
    short.onTick(100, 600, true)
    expect(short.onTick(421, 600, true)).toEqual(NONE)
  })

  it('OfferNext fires only once; onEnded after it still gives NextEpisode (once)', () => {
    const c = new SkipController(0, 140, 180, 0)
    c.onTick(200, DUR, true)
    c.onTick(1079, DUR, true)
    expect(c.onTick(1081, DUR, true)).toEqual({ kind: 'OfferNext' })
    expect(c.onTick(1082, DUR, true)).toEqual(NONE)
    expect(c.onEnded()).toEqual({ kind: 'NextEpisode' })
    expect(c.onEnded()).toEqual(NONE)
  })

  it('ended -> NextEpisode once', () => {
    const c = new SkipController(0, 140, 0, 0)
    expect(c.onEnded()).toEqual({ kind: 'NextEpisode' })
    expect(c.onEnded()).toEqual(NONE)
  })

  it('late OP start: plays the cold open, jumps only when the OP is reached', () => {
    const c = new SkipController(95, 184, 85, 0)
    expect(c.onTick(1, DUR, true)).toEqual(NONE)
    expect(c.onTick(94.5, DUR, true)).toEqual(NONE)
    expect(c.onTick(95.2, DUR, true)).toEqual({ kind: 'OfferSkipIntro', toSec: 184 })
    expect(c.onTick(100, DUR, true)).toEqual(NONE)
  })

  it('reset re-arms everything for the next episode', () => {
    const c = new SkipController(0, 140, 180, 0)
    c.onTick(3, DUR, true)
    c.onEnded()
    c.reset(0, 100, 60, 0)
    expect(c.onTick(2, DUR, true)).toEqual({ kind: 'OfferSkipIntro', toSec: 100 })
    expect(c.onEnded()).toEqual({ kind: 'NextEpisode' })
  })
})
