import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vitest/config'

// Tests run against core's source, not its build output.
export default defineConfig({
  resolve: {
    alias: [{ find: /^@loadout\/core\/(.*)$/, replacement: fileURLToPath(new URL('../core/src/$1.ts', import.meta.url)) }],
  },
})
