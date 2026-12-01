import type { UpdateState } from '../shared-types'

/**
 * What the update toast shows. `failed` = version the previous restart-and-update tried to install
 * but the app did not change. 'retry' = say it failed and offer to try again (while re-checking/downloading too).
 */
export function updateToastMode(update: UpdateState, failed: string | null): 'hidden' | 'normal' | 'retry' {
  if (failed) {
    if (update.kind === 'Idle' || update.kind === 'Checking' || update.kind === 'Downloading') return 'retry'
    if ((update.kind === 'Available' || update.kind === 'Ready') && update.version === failed) return 'retry'
  }
  if (update.kind === 'Available' || update.kind === 'Ready' || update.kind === 'Downloading') return 'normal'
  return 'hidden'
}
