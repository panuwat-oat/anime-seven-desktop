import { useState } from 'react'
import { Download, Scissors } from 'lucide-react'
import type { PlayerEpisode, PlayerProps, UiState } from './controller'
import { useDl } from '../hooks/downloads'
import { canDownload, dlKey, isDone } from '../lib/downloads'
import { SkipDialog } from '../components/SkipDialog'
import { Pic } from '../components/Common'

/** `anime-seven · ซับไทย · 1080p` under the title of the watch page. */
export function sourceLine(p: Pick<PlayerProps, 'youtube' | 'fourHd' | 'fairy' | 'subtitle'>, ui: Pick<UiState, 'qualityLevels' | 'qualityCur'>): string {
  const src = p.youtube ? 'YouTube' : p.fourHd ? '4hd.me' : p.fairy ? 'FairyAnime' : 'anime-seven'
  const lang = /^(พากย์ไทย|ซับไทย)/.exec(p.subtitle ?? '')?.[1]
  const h = ui.qualityCur >= 0 ? ui.qualityLevels[ui.qualityCur]?.height : ui.qualityLevels.length === 1 ? ui.qualityLevels[0].height : 0
  return [src, lang, h ? `${h}p` : ''].filter(Boolean).join(' · ')
}

/** Title, source line and the series row (skip times, save offline, series page) under the video. */
export function WatchInfo({ ui, props, episode, seriesPoster, flash, onOpenSeries }: {
  ui: UiState
  props: PlayerProps
  episode: PlayerEpisode | undefined
  seriesPoster?: string
  flash: (t: string) => void
  onOpenSeries?: () => void
}) {
  const dl = useDl()
  const [skipOpen, setSkipOpen] = useState(false)
  const title = ui.seriesTitle || props.title
  const epName = ui.epLabel || `ตอนที่ ${ui.ep}`
  const key = dlKey(props.slug, ui.ep)
  const saved = isDone(dl[key])
  const canQueue = !!episode && (props.fourHd || props.fairy || episode.playId > 0)

  const save = async () => {
    if (!episode) return
    try {
      const r = await window.a7.dl.enqueue([
        { slug: props.slug, ep: episode.ep, playId: episode.playId, url: episode.url, seriesId: props.seriesId, seriesTitle: props.title, poster: seriesPoster ?? '' }
      ])
      flash(r.refused ? 'พื้นที่ไม่พอ · ลบตอนที่โหลดไว้ก่อน' : 'เพิ่มเข้าคิวโหลดแล้ว')
    } catch {
      flash('โหลดเก็บไม่ได้ ลองใหม่อีกครั้ง')
    }
  }

  return (
    <>
      <div className="wt">
        <b>{title} {epName}</b>
        <span>{sourceLine(props, ui)}</span>
      </div>
      <div className="ch">
        <div className="av"><Pic src={seriesPoster} /></div>
        <div className="n">
          {title}
          <span>{props.episodes.length} ตอน · ดูแล้ว {ui.watched.length}</span>
        </div>
        <button className="wchip" onClick={() => setSkipOpen(true)}><Scissors size={15} />ข้าม OP/ED</button>
        {canDownload(props.slug) && !props.youtube && (
          <button className="wchip" disabled={saved || !canQueue} onClick={() => void save()}>
            <Download size={15} />{saved ? 'โหลดไว้แล้ว' : 'โหลดเก็บ'}
          </button>
        )}
        {onOpenSeries && <button className="wopen" onClick={onOpenSeries}>หน้าเรื่อง</button>}
      </div>
      {skipOpen && (
        <SkipDialog
          slug={props.slug}
          durationSec={ui.dur}
          initial={{ introEnd: ui.introEnd, outroSkip: ui.outroSkip }}
          onClose={() => setSkipOpen(false)}
        />
      )}
    </>
  )
}
