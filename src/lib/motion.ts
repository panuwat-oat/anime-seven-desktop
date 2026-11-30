import { flushSync } from 'react-dom'

/** Stagger slot of the i-th card (capped so long grids do not wait for ever). */
export function staggerIndex(i: number, cap = 8): number {
  return Math.max(0, Math.min(cap, Math.floor(i)))
}

/** View Transitions are used only when the browser has them and the user did not ask for reduced motion. */
export function canViewTransition(hasApi: boolean, reducedMotion: boolean): boolean {
  return hasApi && !reducedMotion
}

export const VT_MEDIA = 'a7-media'

let source: HTMLElement | null = null
/** The card thumbnail that was just clicked: it becomes the "from" side of the next view transition. */
export function setTransitionSource(el: HTMLElement | null): void {
  source = el
}

type Doc = Document & { startViewTransition?: (cb: () => void | Promise<void>) => { finished: Promise<void> } }

/**
 * Run a synchronous React state update inside a view transition. `from` gets the shared name before the old snapshot is
 * taken, `to()` returns the element that gets it after the update (null = plain cross-fade). Falls back to a plain update.
 */
export function runViewTransition(update: () => void, opts: { from?: HTMLElement | null; to?: () => HTMLElement | null; duration?: number } = {}): void {
  const doc = document as Doc
  const reduced = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches
  const from = opts.from ?? null
  if (!canViewTransition(typeof doc.startViewTransition === 'function', reduced)) {
    update()
    return
  }
  const named: HTMLElement[] = []
  const name = (el: HTMLElement | null) => {
    if (!el) return
    el.style.viewTransitionName = VT_MEDIA
    named.push(el)
  }
  name(from)
  try {
    const t = doc.startViewTransition!(() => {
      flushSync(update)
      const to = opts.to?.() ?? null
      if (to !== from) name(to)
    })
    const clear = () => named.forEach((el) => (el.style.viewTransitionName = ''))
    void t.finished.then(clear, clear)
  } catch {
    named.forEach((el) => (el.style.viewTransitionName = ''))
    update()
  }
}

/** Open-the-watch-page transition: shared element = clicked card thumbnail -> player video box. */
export function openWatchTransition(update: () => void): void {
  const from = source
  source = null
  runViewTransition(update, { from, to: () => document.querySelector<HTMLElement>('.a7p .vidbox') })
}

/** Theater toggle: the video box grows/shrinks in place. */
export function theaterTransition(update: () => void): void {
  runViewTransition(update, { from: document.querySelector<HTMLElement>('.a7p .vidbox') })
}
