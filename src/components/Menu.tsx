import { Check } from 'lucide-react'
import { useEffect, useRef, type ReactNode } from 'react'

export interface MenuItem {
  label: string
  icon?: ReactNode
  danger?: boolean
  checked?: boolean
  /** Shortcut shown on the right ("Enter", "Del"). */
  hint?: string
  /** Thin divider above this row. */
  sep?: boolean
  onSelect: () => void
}

/** Popup menu at a fixed screen position (context menu / dropdown). */
export function Menu({ x, y, items, onClose, align = 'left', header }: {
  x: number
  y: number
  items: MenuItem[]
  onClose: () => void
  align?: 'left' | 'right'
  /** Title block above the rows (context menus: "ตอน 244" + its state). */
  header?: { title: string; sub?: string }
}) {
  const ref = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const el = ref.current
    if (!el) return
    el.querySelector<HTMLElement>('button')?.focus()
    // keep inside the window
    const r = el.getBoundingClientRect()
    const nx = Math.max(8, Math.min(r.left, window.innerWidth - r.width - 8))
    const ny = Math.max(8, Math.min(r.top, window.innerHeight - r.height - 8))
    el.style.left = `${nx}px`
    el.style.top = `${ny}px`
    el.style.transform = 'none'
    const down = (e: MouseEvent) => {
      if (!el.contains(e.target as Node)) onClose()
    }
    const blur = () => onClose()
    window.addEventListener('mousedown', down, true)
    window.addEventListener('blur', blur)
    window.addEventListener('wheel', blur, { passive: true })
    return () => {
      window.removeEventListener('mousedown', down, true)
      window.removeEventListener('blur', blur)
      window.removeEventListener('wheel', blur)
    }
  }, [onClose])

  const onKeyDown = (e: React.KeyboardEvent) => {
    const btns = Array.from(ref.current?.querySelectorAll<HTMLButtonElement>('button') ?? [])
    const i = btns.indexOf(document.activeElement as HTMLButtonElement)
    if (e.key === 'Escape') {
      e.preventDefault()
      e.stopPropagation()
      onClose()
    } else if (e.key === 'ArrowDown') {
      e.preventDefault()
      btns[(i + 1) % btns.length]?.focus()
    } else if (e.key === 'ArrowUp') {
      e.preventDefault()
      btns[(i - 1 + btns.length) % btns.length]?.focus()
    } else if (e.key === 'Tab') {
      e.preventDefault()
      onClose()
    }
  }

  return (
    <div
      ref={ref}
      className="menu"
      role="menu"
      style={{ left: x, top: y, transform: align === 'right' ? 'translateX(-100%)' : undefined }}
      onKeyDown={onKeyDown}
      onContextMenu={(e) => e.preventDefault()}
    >
      {header && (
        <div className="menu-h">
          <b>{header.title}</b>
          {header.sub}
        </div>
      )}
      {items.map((it) => (
        <div key={it.label} role="none" style={{ display: 'contents' }}>
          {it.sep && <hr className="menu-sep" />}
          <button
            role="menuitem"
            className={`mi${it.danger ? ' danger' : ''}`}
            onClick={() => {
              onClose()
              it.onSelect()
            }}
          >
            <span className="mi-ic">{it.icon}</span>
            <span className="mi-t">{it.label}</span>
            {it.hint && <span className="mi-k">{it.hint}</span>}
            {it.checked && <Check size={16} className="mi-ck" aria-hidden="true" />}
          </button>
        </div>
      ))}
    </div>
  )
}
