/** WebVTT thumbnail sprite parser: cues like `00:00:10.000 --> 00:00:20.000` + `sprite.jpg#xywh=160,0,160,90`. */

export interface ThumbCue {
  start: number
  end: number
  url: string
  x: number
  y: number
  w: number
  h: number
}

function parseTs(s: string): number {
  const parts = s.trim().split(':')
  let sec = 0
  for (const p of parts) sec = sec * 60 + parseFloat(p.replace(',', '.'))
  return sec
}

export function parseThumbVtt(text: string, baseUrl: string): ThumbCue[] {
  const cues: ThumbCue[] = []
  const lines = text.replace(/\r/g, '').split('\n')
  for (let i = 0; i < lines.length; i++) {
    const m = lines[i].match(/^\s*([\d:.,]+)\s*-->\s*([\d:.,]+)/)
    if (!m) continue
    const payload = (lines[i + 1] ?? '').trim()
    const h = payload.match(/^(.*)#xywh=(\d+),(\d+),(\d+),(\d+)/)
    if (!h) continue
    let url = h[1]
    try { url = new URL(h[1], baseUrl).toString() } catch { /* keep relative */ }
    cues.push({ start: parseTs(m[1]), end: parseTs(m[2]), url, x: +h[2], y: +h[3], w: +h[4], h: +h[5] })
  }
  return cues
}

export function cueAt(cues: ThumbCue[], t: number): ThumbCue | null {
  if (!cues.length) return null
  let lo = 0, hi = cues.length - 1
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1
    if (cues[mid].start <= t) lo = mid; else hi = mid - 1
  }
  return cues[lo]
}
