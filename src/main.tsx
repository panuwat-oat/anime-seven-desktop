import '@fontsource/inter/400.css'
import '@fontsource/inter/500.css'
import '@fontsource/inter/600.css'
import '@fontsource/inter/700.css'
import '@fontsource/noto-sans-thai/400.css'
import '@fontsource/noto-sans-thai/500.css'
import '@fontsource/noto-sans-thai/600.css'
import '@fontsource/noto-sans-thai/700.css'
import './styles/tokens.css'
import './styles/app.css'
import './styles/player.css'
import './a7' // installs window.a7
import './externalLinks'
import { StrictMode, lazy, Suspense } from 'react'
import { createRoot } from 'react-dom/client'
import { Root } from './Root'

// Dev-only smoke screen: `?smoke` under `tauri dev`; never part of a production bundle.
const Smoke = import.meta.env.DEV
  ? lazy(() => import('./smoke/Smoke').then((m) => ({ default: m.Smoke })))
  : null
const wantSmoke = import.meta.env.DEV && new URLSearchParams(location.search).has('smoke')

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    {wantSmoke && Smoke ? (
      <Suspense fallback={null}>
        <Smoke />
      </Suspense>
    ) : (
      <Root />
    )}
  </StrictMode>
)
