import type { SessionCatalogSource } from '@loadout/core/schema'
import { Effect } from 'effect'
import { describe, expect, it } from 'vitest'
import { Catalog } from './catalog.js'
import { tempRoot } from './fixtures/repo.js'

const source: SessionCatalogSource = {
  models: [{ value: 'haiku', supportedEffortLevels: ['low'] }],
  commands: [{ name: 'pstack:tdd' }],
  skillListing: [{ name: 'simplify' }, { name: 'pstack:unslop' }],
  mcpServers: [{ name: 'paper' }],
}

const expected = {
  models: [{ alias: 'haiku', efforts: ['low'] }],
  skills: [
    { name: 'pstack:tdd', operator: 'poteto-mode', mountable: false, slash: true, category: 'other' },
    { name: 'simplify', operator: null, mountable: true, slash: true, category: 'quality' },
    { name: 'pstack:unslop', operator: 'poteto-mode', mountable: false, slash: true, category: 'other' },
  ],
  mcpServers: ['paper'],
}

describe('Catalog', () => {
  it('has no cached catalog before the first refresh, and keeps the refreshed one on disk', async () => {
    const root = tempRoot()
    const run = <A, E>(effect: Effect.Effect<A, E, Catalog>) => Effect.runPromise(Effect.provide(effect, Catalog.layerTest(root, source)))
    expect(await run(Effect.flatMap(Catalog, (c) => c.cached()))).toBeUndefined()
    expect(await run(Effect.flatMap(Catalog, (c) => c.refresh('/repo')))).toEqual(expected)
    // A new layer over the same root stands in for a later process.
    expect(await run(Effect.flatMap(Catalog, (c) => c.cached()))).toEqual(expected)
  })
})
