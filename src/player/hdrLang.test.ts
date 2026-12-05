import { beforeEach, describe, expect, it } from 'vitest'
import { HDR_LANG_CAP, SUB_NOTE, getHdrPref, hasHdrLangChoice, hdrLangOptions, parseHdrPrefs, putHdrPref, setHdrPref } from './hdrLang'

describe('hdrLang prefs', () => {
  it('parses defensively', () => {
    expect(parseHdrPrefs(null)).toEqual({})
    expect(parseHdrPrefs('nope')).toEqual({})
    expect(parseHdrPrefs('[1]')).toEqual({})
    expect(parseHdrPrefs('{"a":"ซับไทย","b":3,"c":""}')).toEqual({ a: 'ซับไทย' })
  })
  it('puts the newest last and caps', () => {
    let p = putHdrPref({}, 'a', 'x')
    p = putHdrPref(p, 'b', 'y')
    p = putHdrPref(p, 'a', 'z')
    expect(Object.entries(p)).toEqual([['b', 'y'], ['a', 'z']])
    expect(Object.keys(putHdrPref({ a: '1', b: '2', c: '3' }, 'd', '4', 3))).toEqual(['b', 'c', 'd'])
    expect(HDR_LANG_CAP).toBeGreaterThan(10)
  })
  it('stores per series in localStorage', () => {
    const mem = new Map<string, string>()
    ;(globalThis as unknown as { localStorage: unknown }).localStorage = {
      getItem: (k: string) => mem.get(k) ?? null,
      setItem: (k: string, v: string) => void mem.set(k, v)
    }
    expect(getHdrPref('hdr-a')).toBeUndefined()
    setHdrPref('hdr-a', 'ซับไทย')
    setHdrPref('hdr-b', 'พากย์ไทย')
    expect(getHdrPref('hdr-a')).toBe('ซับไทย')
    expect(getHdrPref('hdr-b')).toBe('พากย์ไทย')
  })
})

describe('hdrLang chip / menu', () => {
  beforeEach(() => undefined)
  it('chip needs 123-HD and 2+ servers', () => {
    expect(hasHdrLangChoice(true, ['พากย์ไทย', 'ซับไทย'])).toBe(true)
    expect(hasHdrLangChoice(true, ['พากย์ไทย'])).toBe(false)
    expect(hasHdrLangChoice(true, [])).toBe(false)
    expect(hasHdrLangChoice(false, ['พากย์ไทย', 'ซับไทย'])).toBe(false)
    expect(hasHdrLangChoice(undefined, ['พากย์ไทย', 'ซับไทย'])).toBe(false)
  })
  it('rows: selected one marked, only the sub row has the note', () => {
    expect(hdrLangOptions(['พากย์ไทย', 'ซับไทย'], 'ซับไทย')).toEqual([
      { label: 'พากย์ไทย', note: '', selected: false },
      { label: 'ซับไทย', note: SUB_NOTE, selected: true }
    ])
  })
})
