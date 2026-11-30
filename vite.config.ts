import { defineConfig } from 'vitest/config'
import react from '@vitejs/plugin-react'
import { readFileSync } from 'node:fs'

const conf = JSON.parse(readFileSync(new URL('./src-tauri/tauri.conf.json', import.meta.url), 'utf8')) as { version: string }

export default defineConfig({
  plugins: [react()],
  base: './',
  clearScreen: false,
  define: { __APP_VERSION__: JSON.stringify(conf.version) },
  server: { port: 1420, strictPort: true, host: '127.0.0.1' },
  test: { environment: 'node', include: ['src/**/*.test.ts'] },
  build: { target: 'es2022', chunkSizeWarningLimit: 1200 }
})
