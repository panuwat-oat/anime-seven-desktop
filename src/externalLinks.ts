import { openUrl } from '@tauri-apps/plugin-opener'

/** External http(s) links (e.g. the GitHub token page) always open in the system browser, never inside the app. */
function isExternal(href: string): boolean {
  try {
    const u = new URL(href, location.href)
    return (u.protocol === 'https:' || u.protocol === 'http:') && u.origin !== location.origin
  } catch {
    return false
  }
}

document.addEventListener(
  'click',
  (e) => {
    if (e.defaultPrevented) return
    const a = (e.target as Element | null)?.closest?.('a[href]') as HTMLAnchorElement | null
    if (!a || !isExternal(a.href)) return
    e.preventDefault()
    void openUrl(a.href)
  },
  true
)

const nativeOpen = window.open.bind(window)
window.open = ((url?: string | URL, ...rest: unknown[]) => {
  const href = url ? String(url) : ''
  if (href && isExternal(href)) {
    void openUrl(href)
    return null
  }
  return (nativeOpen as (...a: unknown[]) => Window | null)(url, ...rest)
}) as typeof window.open
