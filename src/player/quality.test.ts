import { describe, expect, it } from 'vitest'
import { topLevel } from './hlsEngine'

describe('topLevel', () => {
  it('picks the 1080p level regardless of order', () => {
    expect(topLevel([{ height: 1080, bitrate: 5e6 }, { height: 360, bitrate: 6e5 }])).toBe(0)
    expect(topLevel([{ height: 360, bitrate: 6e5 }, { height: 1080, bitrate: 5e6 }])).toBe(1)
  })
  it('breaks ties by bitrate and handles empty lists', () => {
    expect(topLevel([{ height: 1080, bitrate: 4e6 }, { height: 1080, bitrate: 6e6 }])).toBe(1)
    expect(topLevel([])).toBe(-1)
  })
})
