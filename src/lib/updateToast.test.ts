import { describe, expect, it } from 'vitest'
import { updateToastMode } from './updateToast'

describe('updateToastMode', () => {
  it('no failed update: only shows while an update is on its way', () => {
    expect(updateToastMode({ kind: 'Idle' }, null)).toBe('hidden')
    expect(updateToastMode({ kind: 'UpToDate' }, null)).toBe('hidden')
    expect(updateToastMode({ kind: 'Downloading', pct: 10 }, null)).toBe('normal')
    expect(updateToastMode({ kind: 'Ready', version: '1.0.25' }, null)).toBe('normal')
  })
  it('failed update: says so until the retry is ready', () => {
    expect(updateToastMode({ kind: 'Idle' }, '1.0.25')).toBe('retry')
    expect(updateToastMode({ kind: 'Checking' }, '1.0.25')).toBe('retry')
    expect(updateToastMode({ kind: 'Downloading', pct: 40 }, '1.0.25')).toBe('retry')
    expect(updateToastMode({ kind: 'Ready', version: '1.0.25' }, '1.0.25')).toBe('retry')
  })
  it('failed update superseded or gone: back to normal / hidden', () => {
    expect(updateToastMode({ kind: 'Ready', version: '1.0.26' }, '1.0.25')).toBe('normal')
    expect(updateToastMode({ kind: 'UpToDate' }, '1.0.25')).toBe('hidden')
    expect(updateToastMode({ kind: 'Failed', message: 'x' }, '1.0.25')).toBe('hidden')
  })
})
