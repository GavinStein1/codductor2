import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vitest/config'

// The renderer and its tests read core from source, like the engine's tests.
const core = fileURLToPath(new URL('../../packages/core/src/', import.meta.url))
const engine = fileURLToPath(new URL('../../packages/engine/src/', import.meta.url))

export default defineConfig({
  root: 'src/renderer',
  base: './',
  build: { outDir: '../../dist/renderer', emptyOutDir: true, chunkSizeWarningLimit: 4096 },
  resolve: { alias: [{ find: /^@loadout\/core\/(.*)$/, replacement: `${core}$1.ts` }] },
  // Main's tests run beside the renderer's, with the engine read from source too. The renderer never imports it.
  test: {
    dir: fileURLToPath(new URL('./src/', import.meta.url)),
    alias: [{ find: /^@loadout\/engine\/(.*)$/, replacement: `${engine}$1.ts` }],
  },
})
