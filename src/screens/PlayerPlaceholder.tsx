import { ArrowLeft, Play } from 'lucide-react'
import type { PlayRequest } from '../hooks/nav'
import { fmtTime } from '../lib/format'

/** Dev-only stand-in: the real player is built elsewhere and receives the same PlayRequest. */
export function PlayerPlaceholder({ req, onBack }: { req: PlayRequest; onBack: () => void }) {
  return (
    <div className="player-ph">
      <button className="btn sec" onClick={onBack}><ArrowLeft size={16} />กลับ</button>
      <div className="ph-card">
        <Play size={40} />
        <h2>Player</h2>
        <p>ตัวเล่นยังไม่ได้ต่อ (placeholder) — รับค่าจากหน้าจอดังนี้</p>
        <pre>{JSON.stringify({ ...req, startPosText: fmtTime(req.startPos) }, null, 2)}</pre>
      </div>
    </div>
  )
}
