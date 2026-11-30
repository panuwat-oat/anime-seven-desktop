/** Pure label / menu logic for the video-quality picker (no hls.js, no DOM). */

export interface QualityLevel {
  height: number
  bitrate: number
}

/** Selection value meaning "automatic (ABR)". */
export const QUALITY_AUTO = -1
/** Buffering this long (ms) with a fixed, non-lowest quality triggers the hint. */
export const BUFFER_HINT_MS = 4000

export interface QualityOption {
  /** hls level index to apply; QUALITY_AUTO for the Auto row. */
  index: number
  label: string
  note: string
  selected: boolean
}

/** One representative level per distinct height (highest bitrate wins), tallest first. Levels without a height are ignored. */
export function distinctLevels(levels: ReadonlyArray<QualityLevel>): { index: number; height: number }[] {
  const byHeight = new Map<number, number>()
  levels.forEach((l, i) => {
    if (!(l.height > 0)) return
    const prev = byHeight.get(l.height)
    if (prev === undefined || l.bitrate > levels[prev].bitrate) byHeight.set(l.height, i)
  })
  return [...byHeight.entries()].map(([height, index]) => ({ index, height })).sort((a, b) => b.height - a.height)
}

/** The picker is only worth showing when the stream offers at least two different heights. */
export function hasQualityChoice(levels: ReadonlyArray<QualityLevel>): boolean {
  return distinctLevels(levels).length > 1
}

function heightOf(levels: ReadonlyArray<QualityLevel>, index: number): number {
  return index >= 0 && index < levels.length ? levels[index].height : 0
}

/** Button text: "1080p" for a fixed pick, "อัตโนมัติ · 360p" in Auto (just "อัตโนมัติ" until a level is active). */
export function qualityButtonLabel(levels: ReadonlyArray<QualityLevel>, selected: number, current: number): string {
  if (selected === QUALITY_AUTO) {
    const h = heightOf(levels, current)
    return h > 0 ? `อัตโนมัติ · ${h}p` : 'อัตโนมัติ'
  }
  const h = heightOf(levels, selected)
  return h > 0 ? `${h}p` : 'อัตโนมัติ'
}

/** Menu rows, highest quality first, Auto last. */
export function qualityOptions(levels: ReadonlyArray<QualityLevel>, selected: number, current: number): QualityOption[] {
  const ds = distinctLevels(levels)
  const selH = heightOf(levels, selected)
  const rows: QualityOption[] = ds.map((d, i) => {
    const top = i === 0
    const lowest = i === ds.length - 1
    return {
      index: d.index,
      label: top ? `ชัดสุด · ${d.height}p` : `${d.height}p`,
      note: top ? 'ค่าเริ่มต้น' : lowest ? 'ประหยัดเน็ต' : '',
      selected: selected !== QUALITY_AUTO && selH === d.height
    }
  })
  const curH = heightOf(levels, current)
  rows.push({
    index: QUALITY_AUTO,
    label: 'อัตโนมัติ',
    note: selected === QUALITY_AUTO && curH > 0 ? `ตอนนี้ ${curH}p` : 'ตามความเร็วเน็ต',
    selected: selected === QUALITY_AUTO
  })
  return rows
}

/** Hint is only for a fixed quality that is not already the lowest one, shown once per episode. */
export function shouldShowBufferHint(o: {
  levels: ReadonlyArray<QualityLevel>
  selected: number
  bufferingMs: number
  alreadyShown: boolean
}): boolean {
  if (o.alreadyShown || o.selected === QUALITY_AUTO || o.bufferingMs <= BUFFER_HINT_MS) return false
  const ds = distinctLevels(o.levels)
  if (ds.length < 2) return false
  const selH = heightOf(o.levels, o.selected)
  return selH > 0 && selH > ds[ds.length - 1].height
}

export function bufferHintText(levels: ReadonlyArray<QualityLevel>, selected: number): string {
  const ds = distinctLevels(levels)
  const low = ds.length ? ds[ds.length - 1].height : 0
  return `กำลังโหลด ${heightOf(levels, selected)}p… เน็ตช้าเลือก ${low}p ได้ที่ปุ่มบนขวา`
}
