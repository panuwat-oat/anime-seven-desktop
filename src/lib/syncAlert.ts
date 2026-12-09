import type { SyncState } from '../shared-types'

/** Why sync does not work, in the user's words. `reconnect` = trying again cannot help, a new token / sign-in can. */
export interface SyncCause {
  short: string
  hint: string
  reconnect: boolean
}

export const NO_NETWORK = 'เน็ตต่อ Firebase ไม่ได้'
const NO_NETWORK_GITHUB = 'เน็ตต่อ GitHub ไม่ได้'

export function syncCauseOf(message: string): SyncCause {
  const code = /^GitHub (?:raw )?([0-9]{3})/.exec(message)?.[1]
  if (code === '401' || message === 'No GitHub token') return { short: 'token หมดอายุหรือใช้ไม่ได้', hint: 'ใส่ใหม่ในตั้งค่า', reconnect: true }
  if (code === '404') return { short: 'ไม่เจอที่เก็บประวัติบน GitHub', hint: 'เชื่อมใหม่ในตั้งค่า', reconnect: true }
  if (code) return { short: `GitHub ไม่ตอบ (${code})`, hint: 'จะลองใหม่เอง', reconnect: false }
  if (message === 'ต้องล็อกอินใหม่') return { short: message, hint: 'ล็อกอินในตั้งค่า', reconnect: true }
  const fbCode = /^Firebase ([0-9]{3})/.exec(message)?.[1]
  if (fbCode) return { short: `Firebase ไม่ตอบ (${fbCode})`, hint: 'จะลองใหม่เอง', reconnect: false }
  if (message === NO_NETWORK || message === NO_NETWORK_GITHUB) return { short: message, hint: 'ประวัติยังอยู่ในเครื่อง', reconnect: false }
  return { short: 'ซิงก์ผิดพลาด', hint: 'จะลองใหม่เอง', reconnect: false }
}

/** `recovered` = a sync went through after a problem. */
export type SyncHealth = { bad: null; recovered: boolean } | { bad: SyncCause; since: number }

export const HEALTHY: SyncHealth = { bad: null, recovered: false }

/** The problem stays while a retry runs (Syncing) and ends with a sync that really happened after it began. */
export function nextHealth(prev: SyncHealth, s: SyncState, now: number): SyncHealth {
  if (s.kind === 'Syncing') return prev
  if (s.kind === 'Error') return { bad: syncCauseOf(s.message), since: prev.bad ? prev.since : now }
  return { bad: null, recovered: s.kind === 'Idle' && !!prev.bad && s.lastSyncMs >= prev.since }
}

/** After the alert was closed: say so again when sync still does not work this much later. */
export const REMIND_MS = 5 * 60_000

// "ตั้งค่า" on the alert: the settings screen opens its connect dialog (at once, or when it is shown next)
const CONNECT_EVENT = 'a7:connect-sync'
let wanted = false

export function requestConnect(): void {
  wanted = true
  window.dispatchEvent(new Event(CONNECT_EVENT))
}

export function onConnectRequest(open: () => void): () => void {
  const take = () => {
    if (!wanted) return
    wanted = false
    open()
  }
  take()
  window.addEventListener(CONNECT_EVENT, take)
  return () => window.removeEventListener(CONNECT_EVENT, take)
}
