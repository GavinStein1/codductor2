// Builds main and preload with esbuild and the renderer with Vite, into dist/.
import { build } from 'esbuild'
import { fileURLToPath } from 'node:url'
import { build as vite } from 'vite'

const src = (pkg) => fileURLToPath(new URL(`../../packages/${pkg}/src`, import.meta.url))

await build({
  entryPoints: ['src/main/main.ts'],
  outfile: 'dist/main/main.js',
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node24',
  sourcemap: true,
  alias: { '@loadout/core': src('core'), '@loadout/engine': src('engine') },
  // The SDK finds its Claude Code binary, and node-pty its native module and spawn helper, relative to their own files,
  // so they ship as packages, not in the bundle.
  external: ['electron', '@anthropic-ai/claude-agent-sdk', 'node-pty'],
})
// A sandboxed preload must be CommonJS.
await build({
  entryPoints: ['src/preload/preload.ts'],
  outfile: 'dist/preload/preload.cjs',
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node24',
  external: ['electron'],
})
await vite({ configFile: fileURLToPath(new URL('vite.config.ts', import.meta.url)), logLevel: 'warn' })
