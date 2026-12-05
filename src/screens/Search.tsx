import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { SearchX, ShieldAlert } from 'lucide-react'
import type { SeriesCard } from '../shared-types'
import { useAppData } from '../hooks/appData'
import { useNav } from '../hooks/nav'
import { buildEntries, type Entry } from '../lib/entries'
import { errorKind, errorText } from '../lib/format'
import { searchRow, stepRow } from '../lib/rows'
import { peekSeries } from '../lib/seriesCache'
import { ErrorBox, Pic, SectionHeader } from '../components/Common'
import { emitSearch } from '../lib/events'

type Filter = 'all' | 'dub' | 'sub' | 'finished'
const FILTERS: { id: Filter; label: string }[] = [
  { id: 'all', label: 'ทั้งหมด' },
  { id: 'dub', label: 'พากย์ไทย' },
  { id: 'sub', label: 'ซับไทย' },
  { id: 'finished', label: 'จบแล้ว' }
]
const accepts = (f: Filter, c: SeriesCard) =>
  f === 'all' ? true : f === 'dub' ? c.dub : f === 'sub' ? c.sub : c.fullTitle.includes('จบแล้ว')

type State =
  | { kind: 'idle' }
  | { kind: 'loading'; since: number }
  | { kind: 'done'; cards: SeriesCard[] }
  | { kind: 'failed'; message: string; blocked: boolean }

export function SearchScreen() {
  const nav = useNav()
  const q = nav.query.trim()
  const [state, setState] = useState<State>({ kind: 'idle' })
  const [filter, setFilter] = useState<Filter>('all')
  const [idle, setIdle] = useState<{ cards?: SeriesCard[]; error?: unknown } | null>(null)
  const [slow, setSlow] = useState(false)
  const seq = useRef(0)

  /** `explicit` = Enter on the search box: that one goes into the stats log (typing alone does not). */
  const run = useCallback((query: string, explicit = false) => {
    const my = ++seq.current
    if (!query) {
      setState({ kind: 'idle' })
      return
    }
    setState({ kind: 'loading', since: Date.now() })
    window.a7
      .search(query)
      .then((cards) => {
        if (my !== seq.current) return
        setState({ kind: 'done', cards })
        if (explicit) emitSearch(query, cards.length)
      })
      .catch((e) => {
        if (my !== seq.current) return
        const blocked = errorKind(e) === 'Blocked'
        setState({ kind: 'failed', blocked, message: blocked ? 'เว็บกันการค้นหาอยู่ ลองใหม่อีกครั้ง' : errorText(e) })
      })
  }, [])

  // debounce typing
  useEffect(() => {
    if (!q) {
      run('')
      return
    }
    const t = setTimeout(() => run(q), 400)
    return () => clearTimeout(t)
  }, [q, run])

  // Enter = run now
  const lastTick = useRef(nav.submitTick)
  useEffect(() => {
    if (nav.submitTick !== lastTick.current) {
      lastTick.current = nav.submitTick
      run(q, true)
    }
  }, [nav.submitTick, q, run])

  // "Cloudflare" hint after 2 s of waiting
  useEffect(() => {
    setSlow(false)
    if (state.kind !== 'loading') return
    const t = setTimeout(() => setSlow(true), 2000)
    return () => clearTimeout(t)
  }, [state])

  const loadIdle = useCallback(() => {
    setIdle(null)
    window.a7.home().then((cards) => setIdle({ cards })).catch((error) => setIdle({ error }))
  }, [])
  useEffect(loadIdle, [loadIdle])

  const open = (c: SeriesCard) => {
    // opening a result also counts as a search (skipped when the same query was just logged)
    if (q) emitSearch(q, state.kind === 'done' ? state.cards.length : 0)
    nav.push({ kind: 'series', id: c.id })
  }
  const { history } = useAppData()
  const bySeries = useMemo(() => {
    const m = new Map<number, Entry>()
    for (const e of buildEntries(history, [])) if (e.seriesId !== null && !m.has(e.seriesId)) m.set(e.seriesId, e)
    return m
  }, [history])
  const rootRef = useRef<HTMLDivElement>(null)

  // ↓ from the search box enters the list, ↑ / ↓ move between rows, ↑ above the first row returns to the box (Enter opens)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.key !== 'ArrowDown' && e.key !== 'ArrowUp') || e.ctrlKey || e.altKey || e.metaKey || e.shiftKey) return
      const rows = Array.from(rootRef.current?.querySelectorAll<HTMLElement>('.dres') ?? [])
      if (rows.length === 0) return
      const t = e.target as HTMLElement
      const inBox = !!t.closest?.('form[role="search"]')
      const cur = rows.indexOf(document.activeElement as HTMLElement)
      if (!inBox && cur < 0) return
      if (inBox && e.key === 'ArrowUp') return
      e.preventDefault()
      const n = stepRow(cur, e.key, rows.length)
      if (n < 0) document.querySelector<HTMLInputElement>('form[role="search"] input')?.focus()
      else rows[n].focus()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  return (
    <div className="search" ref={rootRef}>
      {state.kind === 'idle' ? (
        <>
          <div className="pad-x pad-t">
            <p className="hint-idle">ค้นหาเรื่องที่อยากดู</p>
          </div>
          <SectionHeader title="อัปเดตล่าสุดในเว็บ" />
          {idle === null ? (
            <SkeletonGrid />
          ) : idle.error ? (
            <div className="pad-x"><ErrorBox message={errorText(idle.error)} onRetry={loadIdle} /></div>
          ) : (
            <Rows cards={idle.cards!} onOpen={open} bySeries={bySeries} />
          )}
        </>
      ) : (
        <>
          <div className="filters pad-x" role="group" aria-label="กรองผลค้นหา">
            {FILTERS.map((f) => (
              <button key={f.id} className={`chip btn-chip${filter === f.id ? ' acc' : ''}`} aria-pressed={filter === f.id} onClick={() => setFilter(f.id)}>
                {f.label}
              </button>
            ))}
          </div>

          {state.kind === 'loading' && (
            <>
              {slow && (
                <div className="pad-x">
                  <div className="cfhint" role="status"><ShieldAlert size={18} />ติด Cloudflare — กำลังลองผ่านหน้าต่างซ่อน</div>
                </div>
              )}
              <SkeletonGrid />
            </>
          )}

          {state.kind === 'failed' && (
            <div className="pad-x pad-t">
              <ErrorBox
                title={state.blocked ? 'ค้นหาไม่ได้ เว็บกันอยู่' : 'ค้นหาไม่สำเร็จ'}
                message={state.message}
                onRetry={() => run(q)}
              />
            </div>
          )}

          {state.kind === 'done' && (() => {
            const shown = state.cards.filter((c) => accepts(filter, c))
            return shown.length === 0 ? (
              <div className="nores">
                <SearchX size={34} />
                <b>ไม่เจอเรื่องนี้ ลองคำอื่น</b>
                {filter !== 'all' && <button className="btn sm sec" onClick={() => setFilter('all')}>ดูผลทั้งหมด</button>}
              </div>
            ) : (
              <>
                <p className="rcount" role="status">เจอ {shown.length} เรื่อง</p>
                <Rows cards={shown} onOpen={open} bySeries={bySeries} />
              </>
            )
          })()}
        </>
      )}
    </div>
  )
}

function Rows({ cards, onOpen, bySeries }: { cards: SeriesCard[]; onOpen: (c: SeriesCard) => void; bySeries: Map<number, Entry> }) {
  return (
    <div className="rlist" role="list">
      {cards.map((c) => {
        const r = searchRow(c, bySeries.get(c.id))
        // the synopsis is only known for series whose page was opened before (no extra requests per search)
        const synopsis = peekSeries(c.id)?.description
        return (
          <button key={c.id} className="dres" role="listitem" onClick={() => onOpen(c)} aria-label={`เปิด ${c.title}`}>
            <span className="th">
              <Pic src={c.posterUrl} />
              {r.badge && <span className="dur">{r.badge}</span>}
              {r.progress > 0 && <span className="pr"><i style={{ width: `${r.progress * 100}%` }} /></span>}
            </span>
            <span className="t">
              <b>{c.title}</b>
              <span>{r.meta}</span>
              {synopsis && <p>{synopsis}</p>}
            </span>
          </button>
        )
      })}
    </div>
  )
}

function SkeletonGrid() {
  return (
    <div className="rlist" aria-busy="true" aria-label="กำลังโหลด">
      {Array.from({ length: 5 }, (_, i) => (
        <div key={i} className="dres">
          <div className="th sk" />
          <div className="t">
            <div className="sk-line" style={{ width: '60%', height: 17 }} />
            <div className="sk-line" style={{ width: '35%', height: 12, marginTop: 10 }} />
          </div>
        </div>
      ))}
    </div>
  )
}
