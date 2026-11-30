import './a7' // installs window.a7
import React from 'react'
import { createRoot } from 'react-dom/client'
import { Smoke } from './smoke/Smoke'

// Temporary dev shell: the real screens/player from a7-ui-screens / a7-ui-player replace this.
createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <Smoke />
  </React.StrictMode>
)
