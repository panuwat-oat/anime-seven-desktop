import { describe, expect, it } from 'vitest'
import {
  QUALITY_AUTO, bufferHintText, distinctLevels, hasQualityChoice, qualityButtonLabel, qualityOptions, shouldShowBufferHint
} from './quality'

// 4hd.me: index 0 = 360p, index 1 = 1080p
const L = [{ height: 360, bitrate: 6e5 }, { height: 1080, bitrate: 5e6 }]

describe('hasQualityChoice / distinctLevels', () => {
  it('needs two distinct heights', () => {
    expect(hasQualityChoice(L)).toBe(true)
    expect(hasQualityChoice([{ height: 1080, bitrate: 1 }, { height: 1080, bitrate: 2 }])).toBe(false)
    expect(hasQualityChoice([{ height: 0, bitrate: 1 }, { height: 720, bitrate: 2 }])).toBe(false)
    expect(hasQualityChoice([])).toBe(false)
  })
  it('keeps the highest bitrate per height, tallest first', () => {
    expect(distinctLevels([{ height: 360, bitrate: 1 }, { height: 1080, bitrate: 5 }, { height: 1080, bitrate: 9 }]))
      .toEqual([{ index: 2, height: 1080 }, { index: 0, height: 360 }])
  })
})

describe('qualityButtonLabel', () => {
  it('shows the fixed height', () => {
    expect(qualityButtonLabel(L, 1, 1)).toBe('1080p')
    expect(qualityButtonLabel(L, 0, 0)).toBe('360p')
  })
  it('shows auto with the current height when known', () => {
    expect(qualityButtonLabel(L, QUALITY_AUTO, 0)).toBe('อัตโนมัติ · 360p')
    expect(qualityButtonLabel(L, QUALITY_AUTO, -1)).toBe('อัตโนมัติ')
  })
})

describe('qualityOptions', () => {
  it('lists highest first with notes and Auto last (default selection)', () => {
    expect(qualityOptions(L, 1, 1)).toEqual([
      { index: 1, label: 'ชัดสุด · 1080p', note: 'ค่าเริ่มต้น', selected: true },
      { index: 0, label: '360p', note: 'ประหยัดเน็ต', selected: false },
      { index: QUALITY_AUTO, label: 'อัตโนมัติ', note: 'ตามความเร็วเน็ต', selected: false }
    ])
  })
  it('marks Auto and shows the active height while in Auto', () => {
    const o = qualityOptions(L, QUALITY_AUTO, 0)
    expect(o.map((x) => x.selected)).toEqual([false, false, true])
    expect(o[2].note).toBe('ตอนนี้ 360p')
  })
  it('middle heights get no note', () => {
    const o = qualityOptions([{ height: 360, bitrate: 1 }, { height: 720, bitrate: 2 }, { height: 1080, bitrate: 3 }], 2, 2)
    expect(o.map((x) => [x.label, x.note])).toEqual([
      ['ชัดสุด · 1080p', 'ค่าเริ่มต้น'], ['720p', ''], ['360p', 'ประหยัดเน็ต'], ['อัตโนมัติ', 'ตามความเร็วเน็ต']
    ])
  })
})

describe('buffer hint', () => {
  const base = { levels: L, selected: 1, bufferingMs: 4500, alreadyShown: false }
  it('fires after 4 s on a fixed non-lowest quality, once', () => {
    expect(shouldShowBufferHint(base)).toBe(true)
    expect(shouldShowBufferHint({ ...base, bufferingMs: 4000 })).toBe(false)
    expect(shouldShowBufferHint({ ...base, alreadyShown: true })).toBe(false)
  })
  it('never in Auto or on the lowest level', () => {
    expect(shouldShowBufferHint({ ...base, selected: QUALITY_AUTO })).toBe(false)
    expect(shouldShowBufferHint({ ...base, selected: 0 })).toBe(false)
  })
  it('uses the real heights in the text', () => {
    expect(bufferHintText(L, 1)).toBe('กำลังโหลด 1080p… เน็ตช้าเลือก 360p ได้ที่ปุ่มบนขวา')
  })
})
