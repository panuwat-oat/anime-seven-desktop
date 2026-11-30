/** Pure port of player/SkipController.kt (intro skip / resume / ED -> next episode). */

export type SeekReason = 'Resume'

export type SkipAction =
  | { kind: 'None' }
  | { kind: 'SeekTo'; sec: number; reason: SeekReason }
  | { kind: 'OfferSkipIntro'; toSec: number }
  /** ED threshold reached: ask the user (no auto switch). */
  | { kind: 'OfferNext' }
  /** Real end of the episode: automatic next-episode countdown. */
  | { kind: 'NextEpisode' }

const NONE: SkipAction = { kind: 'None' }
const OFFER_NEXT: SkipAction = { kind: 'OfferNext' }
const NEXT: SkipAction = { kind: 'NextEpisode' }

export class SkipController {
  private resumed = false
  private skipped = false
  private offerFired = false
  private endedFired = false
  private lastPos = 0

  constructor(
    private introStartSec: number,
    private introEndSec: number,
    private outroSkipSec: number,
    private resumePosSec: number
  ) {}

  reset(introStartSec: number, introEndSec: number, outroSkipSec: number, resumePosSec: number): void {
    this.introStartSec = introStartSec
    this.introEndSec = introEndSec
    this.outroSkipSec = outroSkipSec
    this.resumePosSec = resumePosSec
    this.resumed = false
    this.skipped = false
    this.offerFired = false
    this.endedFired = false
    this.lastPos = 0
  }

  onTick(posSec: number, durSec: number, playing: boolean): SkipAction {
    if (!(durSec > 0) || !Number.isFinite(durSec)) return NONE

    if (!this.resumed) {
      this.resumed = true
      if (this.resumePosSec > this.introEndSec && this.resumePosSec < durSec - 30 && posSec < this.resumePosSec - 5) {
        this.skipped = true
        this.lastPos = this.resumePosSec
        return { kind: 'SeekTo', sec: this.resumePosSec, reason: 'Resume' }
      }
    }

    let result: SkipAction = NONE
    if (
      !this.skipped && this.introEndSec > 0 && posSec >= this.introStartSec &&
      posSec < this.introEndSec - 1 && durSec > this.introEndSec + 60
    ) {
      this.skipped = true
      this.lastPos = posSec
      return { kind: 'OfferSkipIntro', toSec: this.introEndSec }
    } else if (!this.skipped && posSec > this.introEndSec) {
      this.skipped = true
    }

    const thr = durSec - this.outroSkipSec
    if (
      !this.offerFired && this.outroSkipSec > 0 && durSec > this.outroSkipSec + this.introEndSec + 300 &&
      this.lastPos < thr && posSec >= thr && posSec - this.lastPos < 3 && playing
    ) {
      this.offerFired = true
      result = OFFER_NEXT
    }
    this.lastPos = posSec
    return result
  }

  onEnded(): SkipAction {
    if (this.endedFired) return NONE
    this.endedFired = true
    return NEXT
  }
}
