import { useState, type ReactNode } from 'react'
import { TriangleAlert, RefreshCw } from 'lucide-react'

export function Spinner() {
  return <span className="spinner" role="status" aria-label="กำลังโหลด" />
}

export function ErrorBox({ message, onRetry, title = 'โหลดไม่สำเร็จ' }: { message: string; onRetry?: () => void; title?: string }) {
  return (
    <div className="errbox" role="alert">
      <TriangleAlert size={28} />
      <b>{title}</b>
      <span>{message}</span>
      {onRetry && (
        <button className="btn sm sec" onClick={onRetry}><RefreshCw size={16} />ลองใหม่</button>
      )}
    </div>
  )
}

export function SectionHeader({ title, trailing }: { title: string; trailing?: ReactNode }) {
  return (
    <div className="sec-h">
      <h3>{title}</h3>
      {trailing && <span className="tr">{trailing}</span>}
    </div>
  )
}

export function PosterImg({ src, alt }: { src?: string; alt: string }) {
  if (!src) return null
  return <img src={src} alt={alt} loading="lazy" draggable={false} />
}

/** 16:9 picture: `src` when known, `fallback` (series poster, cropped) when not or when `src` fails to load. */
export function Pic({ src, fallback, className }: { src?: string; fallback?: string; className?: string }) {
  const [failed, setFailed] = useState<string | null>(null)
  const [loaded, setLoaded] = useState<string | null>(null)
  const shown = src && failed !== src ? src : fallback
  if (!shown) return null
  return (
    <img
      className={'pic' + (loaded === shown ? ' ld' : '') + (className ? ' ' + className : '')}
      ref={(el) => {
        // already decoded (cache hit) before React saw the load event
        if (el && el.complete && el.naturalWidth > 0 && loaded !== shown) setLoaded(shown)
      }}
      onLoad={() => setLoaded(shown)}
      src={shown}
      alt=""
      loading="lazy"
      draggable={false}
      onError={() => {
        if (src && shown === src) setFailed(src)
      }}
    />
  )
}
