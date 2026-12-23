import { builtins } from '@loadout/core/builtins'
import { McpServerName, ModelAlias, SkillName, type Loadout } from '@loadout/core/schema'
import { describe, expect, it } from 'vitest'
import { assignParts, equipmentFor, equipmentSets, gunFamily, kitOf, partKinds } from './kit.js'

const skills = (...names: string[]) => names.map((n) => SkillName.make(n))
const kinds = (...names: string[]) => Object.fromEntries(assignParts(skills(...names)).map((p) => [p.skill, p.kind]))
const bugHunt = builtins.find((c) => c.id === 'bug-hunt')!

describe('assignParts', () => {
  it('gives each known skill its own part', () => {
    expect(kinds('code-review', 'security-review', 'simplify', 'run')).toEqual({
      'code-review': 'optic',
      'security-review': 'sensor',
      simplify: 'muzzle',
      run: 'underbarrel',
    })
  })

  it('reads a skill by its name without the plugin prefix', () => {
    expect(kinds('anthropic-skills:deep-research')).toEqual({ 'anthropic-skills:deep-research': 'optic' })
  })

  it('gives every one of ten mounts a different part, whatever the skills', () => {
    const ten = skills('pdf', 'docx', 'xlsx', 'pptx', 'docs', 'mine-1', 'mine-2', 'code-review', 'deep-research', 'morning')
    const parts = assignParts(ten)
    expect(parts.map((p) => p.skill)).toEqual(ten)
    expect(new Set(parts.map((p) => p.kind)).size).toBe(partKinds.length)
  })

  it('keeps a part for the skill that names it, even when a skill mounted earlier would fall back to it', () => {
    // morning names no part and its category tries the laser first. security-review names the laser.
    expect(kinds('morning', 'security-review')['security-review']).toBe('sensor')
  })

  it('sends the second skill that names a taken part to its category, then to the first free part', () => {
    expect(kinds('pdf', 'docx')).toEqual({ pdf: 'magazine', docx: 'ammo' })
    expect(kinds('code-review', 'deep-research')).toEqual({ 'code-review': 'optic', 'deep-research': 'sensor' })
    expect(kinds('my-own-skill')).toEqual({ 'my-own-skill': 'optic' })
  })

  it('moves no other part when one skill is unmounted, if each holds its own', () => {
    const before = kinds('code-review', 'security-review', 'simplify', 'run')
    const after = kinds('code-review', 'simplify', 'run')
    expect(after).toEqual({ 'code-review': before['code-review'], simplify: before.simplify, run: before.run })
  })
})

describe('gunFamily', () => {
  it('names the family an alias carries, in any case', () => {
    expect(gunFamily(ModelAlias.make('opus'))).toBe('opus')
    expect(gunFamily(ModelAlias.make('claude-opus-5-5'))).toBe('opus')
    expect(gunFamily(ModelAlias.make('claude-haiku-5-5'))).toBe('haiku')
    expect(gunFamily(ModelAlias.make('Sonnet'))).toBe('sonnet')
    expect(gunFamily(ModelAlias.make('fable[1m]'))).toBe('fable')
  })

  it('is null for an alias that names no family', () => {
    expect(gunFamily(ModelAlias.make('gpt-x'))).toBeNull()
  })
})

describe('equipmentFor', () => {
  const servers = ['github', 'supabase', 'vercel', 'paper', 'gmail', 'drive', 'codegraph', 'granola', 'linear', 'postgres'].map((s) => McpServerName.make(s))

  it('shows a server as the same item in every version, so a changed hash fails here', () => {
    expect(equipmentFor(McpServerName.make('github'), 'lethal')).toBe('claymore')
    expect(equipmentFor(McpServerName.make('codegraph'), 'tactical')).toBe('flash')
    expect(equipmentFor(McpServerName.make('supabase'), 'tactical')).toBe('sensor')
  })

  it("picks from the slot's own items, so the two slots never share one", () => {
    for (const server of servers) {
      expect(equipmentSets.tactical).toContain(equipmentFor(server, 'tactical'))
      expect(equipmentSets.lethal).toContain(equipmentFor(server, 'lethal'))
    }
  })

  it('spreads servers across the items', () => {
    expect(new Set(servers.map((s) => equipmentFor(s, 'tactical'))).size).toBeGreaterThan(2)
  })
})

describe('kitOf', () => {
  it("draws Bug hunt's guns, with parts on the primary only", () => {
    const kit = kitOf(bugHunt)
    expect(kit.primary).toEqual({ family: 'opus', parts: assignParts(bugHunt.primary.attachments) })
    expect(kit.secondary1).toEqual({ family: 'haiku', parts: [] })
    expect(kit.secondary2).toEqual({ family: 'fable', parts: [] })
    expect(kit).toMatchObject({ operator: 'poteto-mode', melee: null, tactical: null, lethal: null })
  })

  it("shows the class's MCP servers as equipment", () => {
    const loadout: Loadout = { ...bugHunt, tactical: McpServerName.make('codegraph'), lethal: McpServerName.make('github') }
    const kit = kitOf(loadout)
    expect(kit.tactical).toBe(equipmentFor(McpServerName.make('codegraph'), 'tactical'))
    expect(kit.lethal).toBe(equipmentFor(McpServerName.make('github'), 'lethal'))
  })
})
