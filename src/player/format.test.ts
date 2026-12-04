import { describe, expect, it } from 'vitest'
import { rateMatches, stepRate, formatRate, formatRemaining, formatTime, neighbourEp, seekSegments, splitTitle } from './format'
import { cueAt, parseThumbVtt } from './vtt'

describe('format', () => {
  it('formatTime', () => {
    expect(formatTime(0)).toBe('0:00')
    expect(formatTime(140)).toBe('2:20')
    expect(formatTime(65 * 60)).toBe('65:00')
    expect(formatTime(-3)).toBe('0:00')
    expect(formatTime(NaN)).toBe('0:00')
    expect(formatRemaining(10, 70)).toBe('\u22121:00')
    expect(formatRemaining(100, 70)).toBe('\u22120:00')
  })
  it('formatRate', () => {
    expect(formatRate(1)).toBe('1×')
    expect(formatRate(1.5)).toBe('1.5×')
    expect(formatRate(1.25)).toBe('1.25×')
  })
  it('seekSegments', () => {
    expect(seekSegments(0, 20, 60)).toEqual({ op: null, ed: null })
    const s = seekSegments(100, 20, 25)
    expect(s.op).toEqual({ start: 0, end: 0.2 })
    expect(s.ed).toEqual({ start: 0.75, end: 1 })
    expect(seekSegments(100, 0, 0)).toEqual({ op: null, ed: null })
    // per-episode OP window after a cold open
    expect(seekSegments(200, 100, 20, 50).op).toEqual({ start: 0.25, end: 0.5 })
  })
  it('neighbourEp / splitTitle', () => {
    expect(neighbourEp([1, 2, 4], 2, true)).toBe(4)
    expect(neighbourEp([1, 2, 4], 2, false)).toBe(1)
    expect(neighbourEp([1, 2], 2, true)).toBeNull()
    expect(splitTitle('Swallowed Star มหาศึกล้างพิภพ')).toEqual(['Swallowed Star', 'มหาศึกล้างพิภพ'])
    expect(splitTitle('Dr. STONE')).toEqual(['Dr. STONE', ''])
  })
})

describe('vtt', () => {
  const vtt = `WEBVTT

00:00:00.000 --> 00:00:10.000
sprite.jpg#xywh=0,0,160,90

00:00:10.000 --> 00:00:20.000
sprite.jpg#xywh=160,0,160,90

00:01:00.500 --> 00:01:10.000
/abs/s2.jpg#xywh=0,90,160,90
`
  it('parses cues and resolves urls', () => {
    const c = parseThumbVtt(vtt, 'a7v://host/p/preview.vtt')
    expect(c).toHaveLength(3)
    expect(c[1]).toMatchObject({ start: 10, end: 20, x: 160, y: 0, w: 160, h: 90, url: 'a7v://host/p/sprite.jpg' })
    expect(c[2].start).toBeCloseTo(60.5)
    expect(c[2].url).toBe('a7v://host/abs/s2.jpg')
  })
  it('cueAt', () => {
    const c = parseThumbVtt(vtt, 'a7v://h/x.vtt')
    expect(cueAt(c, 0)?.x).toBe(0)
    expect(cueAt(c, 15)?.x).toBe(160)
    expect(cueAt(c, 9999)?.y).toBe(90)
    expect(cueAt([], 3)).toBeNull()
  })
})

describe('stepRate', () => {
  it('steps through the list', () => {
    expect(stepRate(1.25, -1)).toBe(1)
    expect(stepRate(1.25, 1)).toBe(1.5)
  })
  it('clamps at the ends', () => {
    expect(stepRate(0.75, -1)).toBe(0.75)
    expect(stepRate(2, 1)).toBe(2)
  })
  it('uses the nearest listed rate for odd values', () => {
    expect(stepRate(1.1, 1)).toBe(1.25)
    expect(stepRate(1.1, -1)).toBe(0.75)
  })
})

describe('rateMatches', () => {
  it('ignores float noise only', () => {
    expect(rateMatches(1.5, 1.5)).toBe(true)
    expect(rateMatches(1.4999, 1.5)).toBe(true)
    expect(rateMatches(1, 1.5)).toBe(false)
    expect(rateMatches(1.25, 1.5)).toBe(false)
  })
})
