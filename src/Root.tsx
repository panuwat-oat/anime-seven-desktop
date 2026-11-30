import { useCallback, useEffect, useRef, useState } from 'react'
import App from './App'
import { PlayerView } from './PlayerView'
import { AppDataProvider } from './hooks/appData'
import type { PlayRequest } from './hooks/nav'
import { openWatchTransition } from './lib/motion'

/**
 * App shell: the screens stay mounted (hidden) while the full-window player is open, so Back returns to the
 * exact screen the episode was started from.
 */
export function Root() {
  const [play, setPlayReq] = useState<PlayRequest | null>(null)
  const [playKey, setPlayKey] = useState(0)
  const seq = useRef(0)
  // every new request remounts the player (a fresh engine + controller), never a half-updated one
  const setPlay = useCallback((r: PlayRequest | null) => {
    const apply = () => {
      seq.current += 1
      setPlayKey(seq.current)
      setPlayReq(r)
    }
    if (r) openWatchTransition(apply)
    else apply()
  }, [])
  const [mini, setMini] = useState(false)

  useEffect(() => window.a7.onMini(setMini), [])

  // minimize-to-mini only makes sense while playing; otherwise restore at once
  useEffect(() => {
    if (mini && !play) void window.a7.win.mini(false)
  }, [mini, play])

  const exit = useCallback(() => {
    setPlay(null)
    void window.a7.win.fullscreen(false)
    void window.a7.win.mini(false)
  }, [setPlay])

  // mouse "back" button and Alt+Left leave the player (and must not also pop the hidden screens)
  useEffect(() => {
    if (!play) return
    const onMouse = (e: MouseEvent) => {
      if (e.button === 3) {
        e.preventDefault()
        e.stopImmediatePropagation()
        exit()
      }
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.altKey && e.key === 'ArrowLeft') {
        e.preventDefault()
        e.stopImmediatePropagation()
        exit()
      }
    }
    window.addEventListener('mouseup', onMouse, true)
    window.addEventListener('keydown', onKey, true)
    return () => {
      window.removeEventListener('mouseup', onMouse, true)
      window.removeEventListener('keydown', onKey, true)
    }
  }, [play, exit])

  return (
    <AppDataProvider>
      <div className="shell-host" style={{ display: play ? 'none' : 'contents' }}>
        <App onPlay={setPlay} />
      </div>
      {play && <PlayerView key={playKey} req={play} mini={mini} onExit={exit} />}
    </AppDataProvider>
  )
}
