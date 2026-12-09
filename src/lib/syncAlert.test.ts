import { describe, expect, it } from 'vitest'
import { HEALTHY, NO_NETWORK, nextHealth, syncCauseOf } from './syncAlert'

describe('sync alert', () => {
  it('says whether a new token is needed', () => {
    expect(syncCauseOf('GitHub 401: Bad credentials').reconnect).toBe(true)
    expect(syncCauseOf('GitHub 404: Not Found').reconnect).toBe(true)
    expect(syncCauseOf('GitHub 403: rate limit').reconnect).toBe(false)
    expect(syncCauseOf('GitHub raw 502').short).toBe('GitHub ไม่ตอบ (502)')
    expect(syncCauseOf(NO_NETWORK).reconnect).toBe(false)
    expect(syncCauseOf('เน็ตต่อ GitHub ไม่ได้')).toMatchObject({ short: 'เน็ตต่อ GitHub ไม่ได้', reconnect: false })
  })

  it('knows the Firebase causes', () => {
    expect(NO_NETWORK).toBe('เน็ตต่อ Firebase ไม่ได้')
    expect(syncCauseOf('ต้องล็อกอินใหม่')).toEqual({ short: 'ต้องล็อกอินใหม่', hint: 'ล็อกอินในตั้งค่า', reconnect: true })
    expect(syncCauseOf('Firebase 503: unavailable')).toEqual({ short: 'Firebase ไม่ตอบ (503)', hint: 'จะลองใหม่เอง', reconnect: false })
  })

  it('keeps the problem while retrying; only a real sync counts as recovered', () => {
    const bad = nextHealth(HEALTHY, { kind: 'Error', message: NO_NETWORK }, 1000)
    expect(bad.bad).toBeTruthy()
    expect(nextHealth(bad, { kind: 'Syncing' }, 2000)).toBe(bad)
    expect(nextHealth(bad, { kind: 'Error', message: 'GitHub 500' }, 3000)).toMatchObject({ since: 1000 })
    expect(nextHealth(bad, { kind: 'Idle', lastSyncMs: 4000 }, 4000)).toEqual({ bad: null, recovered: true })
    expect(nextHealth(bad, { kind: 'Idle', lastSyncMs: 500 }, 4000)).toEqual({ bad: null, recovered: false })
    expect(nextHealth(bad, { kind: 'Off' }, 4000)).toEqual(HEALTHY)
  })
})
