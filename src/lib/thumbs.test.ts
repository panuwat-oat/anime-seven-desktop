import { describe, expect, it } from 'vitest'
import { THUMB_CAP, getEpThumb, isThumbUrl, parseThumbs, putThumb, saveEpThumb, thumbKey, type ThumbEntries } from './thumbs'

describe('thumbKey', () => {
  it('is <slug>#<ep>', () => {
    expect(thumbKey('swallowed-star', 245)).toBe('swallowed-star#245')
  })
})

describe('putThumb', () => {
  it('appends and replaces an older value as the newest entry', () => {
    let e: ThumbEntries = []
    e = putThumb(e, 'a#1', 'http://x/1')
    e = putThumb(e, 'b#1', 'http://x/2')
    e = putThumb(e, 'a#1', 'http://x/3')
    expect(e).toEqual([['b#1', 'http://x/2'], ['a#1', 'http://x/3']])
  })

  it('keeps only the newest cap entries', () => {
    let e: ThumbEntries = []
    for (let i = 0; i < THUMB_CAP + 20; i++) e = putThumb(e, `s#${i}`, `http://x/${i}`)
    expect(e).toHaveLength(THUMB_CAP)
    expect(e[0][0]).toBe('s#20')
    expect(e[e.length - 1][0]).toBe(`s#${THUMB_CAP + 19}`)
  })

  it('does not mutate its input', () => {
    const e: ThumbEntries = [['a#1', 'http://x/1']]
    putThumb(e, 'b#1', 'http://x/2', 1)
    expect(e).toEqual([['a#1', 'http://x/1']])
  })
})

describe('parseThumbs', () => {
  it('reads valid pairs and drops junk', () => {
    expect(parseThumbs('[["a#1","http://x"],["bad"],[1,2],"x"]')).toEqual([['a#1', 'http://x']])
  })
  it('survives null, empty and broken JSON', () => {
    expect(parseThumbs(null)).toEqual([])
    expect(parseThumbs('')).toEqual([])
    expect(parseThumbs('{oops')).toEqual([])
    expect(parseThumbs('{"a":1}')).toEqual([])
  })
})

describe('isThumbUrl', () => {
  it('accepts http(s) only', () => {
    expect(isThumbUrl('http://a7v.localhost/cat.animenani.com/o/x/p')).toBe(true)
    expect(isThumbUrl('a7v://localhost/cat.animenani.com/o/x/p')).toBe(true) // macOS
    expect(isThumbUrl('https://i.ytimg.com/vi/x/mqdefault.jpg')).toBe(true)
    expect(isThumbUrl('')).toBe(false)
    expect(isThumbUrl(undefined)).toBe(false)
    expect(isThumbUrl('data:image/png;base64,xx')).toBe(false)
  })
})

describe('saveEpThumb / getEpThumb (no localStorage in node: in-memory only)', () => {
  it('round-trips and ignores non-URLs', () => {
    saveEpThumb('t-series', 3, 'http://a7v.localhost/p3')
    saveEpThumb('t-series', 4, undefined)
    saveEpThumb('t-series', 5, 'nope')
    expect(getEpThumb('t-series', 3)).toBe('http://a7v.localhost/p3')
    expect(getEpThumb('t-series', 4)).toBeUndefined()
    expect(getEpThumb('t-series', 5)).toBeUndefined()
  })
})
