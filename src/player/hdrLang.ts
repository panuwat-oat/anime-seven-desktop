/**
 * 123-HD dub / sub switch: per-series remembered choice (slug -> server label) + the pure chip / menu logic.
 * Kept on this machine only (localStorage), never part of the synced history.
 */

const LS_KEY = 'a7.hdrLang.v1'
/** Cap on remembered series (oldest dropped first). */
export const HDR_LANG_CAP = 200

/** Note under the sub row: the picture carries Thai subtitles over English audio. */
export const SUB_NOTE = 'เสียงอังกฤษ ซับฝังในภาพ'

export type HdrPrefs = Record<string, string>

/** Pure: defensive parse of the stored JSON (anything unexpected -> empty). */
export function parseHdrPrefs(raw: string | null | undefined): HdrPrefs {
  if (!raw) return {}
  try {
    const v: unknown = JSON.parse(raw)
    if (!v || typeof v !== 'object' || Array.isArray(v)) return {}
    const out: HdrPrefs = {}
    for (const [k, val] of Object.entries(v)) if (typeof val === 'string' && val) out[k] = val
    return out
  } catch {
    return {}
  }
}

/** Pure: remember `label` for `slug` as the newest entry and keep only the newest `cap`. */
export function putHdrPref(prefs: HdrPrefs, slug: string, label: string, cap = HDR_LANG_CAP): HdrPrefs {
  const { [slug]: _old, ...rest } = prefs
  const entries = [...Object.entries(rest), [slug, label] as [string, string]]
  return Object.fromEntries(entries.length > cap ? entries.slice(entries.length - cap) : entries)
}

function readAll(): HdrPrefs {
  try {
    return parseHdrPrefs(typeof localStorage === 'undefined' ? null : localStorage.getItem(LS_KEY))
  } catch {
    return {}
  }
}

/** The label picked for this series, or undefined (= default: dub). */
export function getHdrPref(slug: string): string | undefined {
  return readAll()[slug]
}

export function setHdrPref(slug: string, label: string): void {
  try {
    if (typeof localStorage !== 'undefined') localStorage.setItem(LS_KEY, JSON.stringify(putHdrPref(readAll(), slug, label)))
  } catch {
    /* storage full / blocked: the choice just is not remembered */
  }
}

/** The chip only shows for 123-HD with two or more servers. */
export function hasHdrLangChoice(hdr: boolean | undefined, audios: ReadonlyArray<string>): boolean {
  return !!hdr && audios.length >= 2
}

export interface HdrLangOption {
  label: string
  note: string
  selected: boolean
}

/** Menu rows in the order the episode offers them (dub first). */
export function hdrLangOptions(audios: ReadonlyArray<string>, current: string): HdrLangOption[] {
  return audios.map((label) => ({ label, note: label.includes('ซับ') ? SUB_NOTE : '', selected: label === current }))
}
