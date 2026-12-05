import { useState } from 'react'
import { Check } from 'lucide-react'
import { THAI_GENRES } from '../lib/stats'
import { Dialog } from './Dialog'

/** "เลือกแนวเอง": multi-select of the 14 genres for a series AniList does not know. Esc / click outside cancels. */
export function GenreDialog({ title, initial, onCancel, onSave }: {
  title: string
  initial: string[]
  onCancel: () => void
  onSave: (genres: string[]) => void
}) {
  const [sel, setSel] = useState<string[]>(initial)
  const toggle = (g: string) => setSel((s) => (s.includes(g) ? s.filter((x) => x !== g) : [...s, g]))
  return (
    <Dialog title={`เลือกแนว · ${title}`} onClose={onCancel} width={560} labelledBy="genre-title">
      <div className="sub-h">ไม่เจอเรื่องนี้ใน AniList · เลือกได้หลายแนว</div>
      <div className="stt-gchips" role="group" aria-label="แนว">
        {THAI_GENRES.map((g) => {
          const on = sel.includes(g)
          return (
            <button key={g} role="checkbox" aria-checked={on} onClick={() => toggle(g)}>
              {on && <Check size={14} aria-hidden="true" />}
              {g}
            </button>
          )
        })}
      </div>
      <div className="dlg-acts">
        <button className="btn ghost" onClick={onCancel}>ยกเลิก</button>
        <button className="btn" onClick={() => onSave(THAI_GENRES.filter((g) => sel.includes(g)))}>บันทึก</button>
      </div>
    </Dialog>
  )
}
