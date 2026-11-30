import { useCallback, useEffect, useRef, useState } from 'react'
import { SearchX, ShieldAlert } from 'lucide-react'
import type { SeriesCard } from '../shared-types'
import { useNav } from '../hooks/nav'
import { errorKind, errorText } from '../lib/format'
import { ErrorBox, PosterImg, SectionHeader } from '../components/Common'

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

  const run = useCallback((query: string) => {
    const my = ++seq.current
    if (!query) {
      setState({ kind: 'idle' })
      return
    }
    setState({ kind: 'loading', since: Date.now() })
    window.a7
      .search(query)
      .then((cards) => my === seq.current && setState({ kind: 'done', cards }))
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
      run(q)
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

  const open = (c: SeriesCard) => nav.push({ kind: 'series', id: c.id })

  return (
    <div className="search">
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
            <Grid cards={idle.cards!} onOpen={open} />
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
              <Grid cards={shown} onOpen={open} />
            )
          })()}
        </>
      )}
    </div>
  )
}

function Grid({ cards, onOpen }: { cards: SeriesCard[]; onOpen: (c: SeriesCard) => void }) {
  return (
    <div className="rgrid" role="list">
      {cards.map((c) => (
        <div key={c.id} className="card" role="listitem">
          <button className="po" onClick={() => onOpen(c)} aria-label={`เปิด ${c.title}`}>
            <PosterImg src={c.posterUrl} alt="" />
            <span className="badges">
              {c.dub && <span className="badge dub">พากย์</span>}
              {c.sub && <span className="badge sub">ซับ</span>}
            </span>
          </button>
          <button className="n" onClick={() => onOpen(c)} title={c.fullTitle}>{c.title}</button>
          <div className="s">{c.episodeRangeText}</div>
        </div>
      ))}
    </div>
  )
}

function SkeletonGrid() {
  return (
    <div className="rgrid" aria-busy="true" aria-label="กำลังโหลด">
      {Array.from({ length: 10 }, (_, i) => (
        <div key={i} className="card">
          <div className="po sk" />
          <div className="sk-line" style={{ width: '85%', height: 14 }} />
          <div className="sk-line" style={{ width: '45%', height: 12 }} />
        </div>
      ))}
    </div>
  )
}
