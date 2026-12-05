/**
 * Wall-clock watch time for the stats log: seconds spent actually playing (not paused, not buffering, not during a
 * YouTube ad). Emits a chunk every 60 s of playback and the remainder (>= 1 s) when asked to `flush` (pause, episode
 * change, rate change, close, background). A rate or episode change inside the tracker flushes the span first.
 */
export interface WatchChunk {
  ep: number
  sec: number
  rate: number
}

/** A gap bigger than this between two ticks (timer throttled / machine asleep) is not playback time. */
export const MAX_TICK_GAP_S = 5
export const WATCH_CHUNK_S = 60

export class WatchTracker {
  private acc = 0
  private lastAt: number | null = null
  private ep = 0
  private rate = 1

  constructor(private out: (c: WatchChunk) => void, private every = WATCH_CHUNK_S) {}

  /** Call on every player tick. `counting` = playing && !buffering && !adShowing. */
  tick(nowMs: number, counting: boolean, ep: number, rate: number): void {
    if (ep !== this.ep || rate !== this.rate) {
      this.flush()
      this.ep = ep
      this.rate = rate
    }
    const dt = this.lastAt === null ? 0 : (nowMs - this.lastAt) / 1000
    this.lastAt = nowMs
    if (counting && dt > 0 && dt <= MAX_TICK_GAP_S) this.acc += dt
    if (this.acc >= this.every) {
      const sec = Math.round(this.acc)
      this.out({ ep: this.ep, sec, rate: this.rate })
      this.acc -= sec // keep the fraction
    }
  }

  /** Emit what is pending (when it is at least 1 s) and start over. */
  flush(): void {
    const sec = Math.round(this.acc)
    if (this.acc >= 1 && this.ep > 0) this.out({ ep: this.ep, sec, rate: this.rate })
    this.acc = 0
  }

  /** The next tick must not count the time since the previous one (episode loading, reload). */
  gap(): void {
    this.lastAt = null
  }

  get pendingSec(): number {
    return this.acc
  }
}
