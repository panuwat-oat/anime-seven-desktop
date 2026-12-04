/** Port of player/ui/PlayerFormat.kt (pure helpers). */

/** "m:ss" (minutes are not wrapped into hours). Negative / NaN -> "0:00". */
export function formatTime(sec: number): string {
  const s = !Number.isFinite(sec) || sec < 0 ? 0 : Math.floor(sec)
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
}

/** "−m:ss" (U+2212) for the time left; never below 0. */
export function formatRemaining(pos: number, dur: number): string {
  return '\u2212' + formatTime(Math.max(0, dur - pos))
}

/** "1.5×", "1×", "1.25×". */
/** Engine rate equals the chosen one (float noise ignored). */
export function rateMatches(actual: number, want: number): boolean {
  return Math.abs(actual - want) < 0.01
}

export function formatRate(rate: number): string {
  const r = Math.round(rate * 100) / 100
  return `${Number.isInteger(r) ? r : String(r)}×`
}

export const PLAYBACK_RATES = [0.75, 1, 1.25, 1.5, 1.75, 2]

/** One step slower (-1) / faster (+1) through PLAYBACK_RATES from the nearest listed rate; clamps at the ends. */
export function stepRate(current: number, dir: -1 | 1): number {
  let idx = 0
  for (let i = 1; i < PLAYBACK_RATES.length; i++) {
    if (Math.abs(PLAYBACK_RATES[i] - current) < Math.abs(PLAYBACK_RATES[idx] - current)) idx = i
  }
  return PLAYBACK_RATES[Math.min(PLAYBACK_RATES.length - 1, Math.max(0, idx + dir))]
}

export interface Segment { start: number; end: number }
export interface SeekSegments { op: Segment | null; ed: Segment | null }

/** OP = introStart..introEnd, ED = dur-outroSkip..dur as fractions of dur; null when unknown / 0. */
export function seekSegments(dur: number, introEnd: number, outroSkip: number, introStart = 0): SeekSegments {
  if (!(dur > 0) || !Number.isFinite(dur)) return { op: null, ed: null }
  const clamp = (v: number) => Math.min(1, Math.max(0, v))
  return {
    op: introEnd > 0 ? { start: clamp(introStart / dur), end: clamp(introEnd / dur) } : null,
    ed: outroSkip > 0 ? { start: clamp((dur - outroSkip) / dur), end: 1 } : null
  }
}

export function fraction(pos: number, dur: number): number {
  return !(dur > 0) ? 0 : Math.min(1, Math.max(0, pos / dur))
}

/** Closest ep strictly below / above in a sorted list of episode numbers. */
export function neighbourEp(sorted: number[], ep: number, forward: boolean): number | null {
  if (forward) return sorted.find((e) => e > ep) ?? null
  for (let i = sorted.length - 1; i >= 0; i--) if (sorted[i] < ep) return sorted[i]
  return null
}

/** "Swallowed Star มหาศึกล้างพิภพ" -> ["Swallowed Star", "มหาศึกล้างพิภพ"]: split at the first Thai letter. */
export function splitTitle(title: string): [string, string] {
  const i = [...title].findIndex((c) => c >= '\u0E00' && c <= '\u0E7F')
  if (i <= 0) return [title.trim(), '']
  const chars = [...title]
  return [chars.slice(0, i).join('').trim(), chars.slice(i).join('').trim()]
}
