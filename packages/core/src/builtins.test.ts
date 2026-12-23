import { Result, Schema } from 'effect'
import { describe, expect, it } from 'vitest'
import { builtins, fitBuiltin } from './builtins.js'
import { Catalog, duplicateLoadout, parseLoadout } from './schema.js'

/** The catalog an account gives when it lists Fable only by its full id, and has no `artifact-design`. */
const catalog = Schema.decodeUnknownSync(Catalog)({
  models: [
    { alias: 'opus', efforts: ['low', 'medium', 'high'] },
    { alias: 'claude-fable-5-2[1m]', efforts: ['medium'] },
    { alias: 'sonnet', efforts: ['medium'] },
    { alias: 'haiku', efforts: ['low'] },
  ],
  skills: ['code-review', 'security-review', 'simplify', 'run', 'docx', 'pdf', 'anthropic-skills:deep-research'].map((name) => ({
    name,
    operator: null,
    mountable: true,
    slash: true,
    category: 'other',
  })),
  mcpServers: [],
})

const builtin = (id: string) => builtins.find((c) => c.id === id)!

describe('fitBuiltin', () => {
  it('lets every built-in parse against a catalog that names models in full and lacks a mount', () => {
    for (const c of builtins) expect(Result.isSuccess(parseLoadout(fitBuiltin(c, catalog), catalog)), c.id).toBe(true)
  })

  it('takes the catalog model of the same family for a model it lacks', () => {
    const fitted = fitBuiltin(builtin('arena'), catalog)
    expect(fitted.primary.model).toBe('claude-fable-5-2[1m]')
    expect(fitted.secondary1?.model).toBe('opus')
    expect(fitBuiltin(builtin('bug-hunt'), catalog).secondary2?.model).toBe('claude-fable-5-2[1m]')
  })

  it('drops a mount the catalog does not offer and keeps the rest in order', () => {
    expect(fitBuiltin(builtin('feature'), catalog).primary.attachments).toEqual(['code-review', 'simplify', 'run'])
  })

  it('changes nothing the catalog already has', () => {
    expect(fitBuiltin(builtin('scribe'), catalog)).toEqual(builtin('scribe'))
  })

  it("leaves a user's class as it is", () => {
    const copy = duplicateLoadout(builtin('arena'), [], [])
    expect(fitBuiltin(copy, catalog)).toBe(copy)
  })
})
