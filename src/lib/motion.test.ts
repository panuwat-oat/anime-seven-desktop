import { describe, expect, it } from 'vitest'
import { canViewTransition, staggerIndex } from './motion'

describe('motion', () => {
  it('caps the stagger slot', () => {
    expect(staggerIndex(0)).toBe(0)
    expect(staggerIndex(3)).toBe(3)
    expect(staggerIndex(30)).toBe(8)
    expect(staggerIndex(-2)).toBe(0)
  })
  it('view transitions need the API and no reduced motion', () => {
    expect(canViewTransition(true, false)).toBe(true)
    expect(canViewTransition(true, true)).toBe(false)
    expect(canViewTransition(false, false)).toBe(false)
  })
})
