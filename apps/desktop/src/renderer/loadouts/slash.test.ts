import { ownerOf, SkillName, type Catalog } from '@loadout/core/schema'
import { describe, expect, it } from 'vitest'
import { completed, slashMatches } from './slash.js'

const skill = (name: string, slash: boolean) => ({ name: SkillName.make(name), operator: ownerOf(name), mountable: false, slash, category: 'other' as const })
const catalog: Catalog = {
  models: [],
  mcpServers: [],
  skills: [skill('show-me', true), skill('anthropic-skills:deep-research', true), skill('pstack:swarm', true), skill('clear', false), skill('code-review', true)],
}

describe('slash commands in the briefing', () => {
  it('offers the user and plugin skills a typed fragment names, and never a built-in command', () => {
    expect(slashMatches(catalog, null, '/').map((s) => s.name)).toEqual(['show-me', 'anthropic-skills:deep-research', 'pstack:swarm', 'code-review'])
    expect(slashMatches(catalog, null, '/cl')).toEqual([])
  })

  it('ranks a name that starts with the fragment, after any plugin prefix, above one that only contains it', () => {
    expect(slashMatches(catalog, null, '/de').map((s) => s.name)).toEqual(['anthropic-skills:deep-research', 'code-review'])
  })

  it('offers a class only its own operator\'s commands, and every operator\'s before a class is chosen', () => {
    const both: Catalog = { ...catalog, skills: [...catalog.skills, skill('mattpocock-skills:grill-with-docs', true)] }
    const names = (pack: 'poteto-mode' | 'matt-pocock' | null, typed: string) => slashMatches(both, pack, typed).map((s) => s.name)
    expect([names('poteto-mode', '/grill'), names('poteto-mode', '/swarm')]).toEqual([[], ['pstack:swarm']])
    expect([names('matt-pocock', '/grill'), names('matt-pocock', '/swarm')]).toEqual([['mattpocock-skills:grill-with-docs'], []])
    expect([names(null, '/grill'), names(null, '/swarm')]).toEqual([['mattpocock-skills:grill-with-docs'], ['pstack:swarm']])
  })

  it('stops offering once the briefing has gone past the command', () => {
    expect(slashMatches(catalog, null, '/show-me the auth flow')).toEqual([])
    expect(slashMatches(catalog, null, 'fix /show')).toEqual([])
    expect(slashMatches(null, null, '/')).toEqual([])
  })

  it('completes to the command and a space', () => {
    expect(completed({ name: 'show-me' })).toBe('/show-me ')
  })
})
