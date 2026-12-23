import { Result, Schema } from 'effect'
import { describe, expect, it } from 'vitest'
import { builtins } from './builtins.js'
import {
  BuildId,
  Catalog,
  catalogFromSession,
  skillCategory,
  checkNameFree,
  describeLoadoutError,
  duplicateLoadout,
  LoadoutId,
  newBuild,
  parseBuild,
  operatorSkills,
  parseLoadout,
  reachable,
  SkillName,
} from './schema.js'

const catalog = Schema.decodeUnknownSync(Catalog)({
  models: [
    { alias: 'opus', efforts: ['low', 'medium', 'high'] },
    { alias: 'haiku', efforts: ['low'] },
    { alias: 'fable', efforts: ['medium'] },
  ],
  skills: [
    { name: 'code-review', operator: null, mountable: true, slash: true, category: 'quality' },
    { name: 'security-review', operator: null, mountable: true, slash: true, category: 'quality' },
    { name: 'simplify', operator: null, mountable: true, slash: true, category: 'quality' },
    { name: 'run', operator: null, mountable: true, slash: true, category: 'build' },
    { name: 'dataviz', operator: null, mountable: true, slash: true, category: 'design' },
    { name: 'pstack:setup-pstack', operator: 'poteto-mode', mountable: false, slash: true, category: 'meta' },
  ],
  mcpServers: ['paper', 'codegraph'],
})

const bugHunt = builtins.find((c) => c.id === 'bug-hunt')!

function failureTag(input: unknown) {
  const result = parseLoadout(input, catalog)
  return Result.isFailure(result) ? result.failure : null
}

describe('parseLoadout', () => {
  it('accepts a class that only uses what the catalog lists', () => {
    const input = { ...bugHunt, tactical: 'paper', lethal: 'codegraph', melee: 'haiku' }
    const result = parseLoadout(input, catalog)
    expect(Result.isSuccess(result) && result.success.tactical).toBe('paper')
  })

  it('rejects more than 10 attachments', () => {
    const attachments = Array.from({ length: 11 }, () => 'code-review')
    expect(failureTag({ ...bugHunt, primary: { ...bugHunt.primary, attachments } })).toMatchObject({
      _tag: 'TooManyAttachments',
      count: 11,
    })
  })

  it('accepts exactly 10 attachments', () => {
    const attachments = Array.from({ length: 10 }, () => 'code-review')
    expect(failureTag({ ...bugHunt, primary: { ...bugHunt.primary, attachments } })).toBeNull()
  })

  it('rejects an attachment the catalog marks not mountable', () => {
    const attachments = ['code-review', 'pstack:setup-pstack']
    expect(failureTag({ ...bugHunt, primary: { ...bugHunt.primary, attachments } })).toMatchObject({
      _tag: 'NotMountable',
      skill: 'pstack:setup-pstack',
    })
  })

  it('rejects a skill the catalog does not list', () => {
    const attachments = ['no-such-skill']
    expect(failureTag({ ...bugHunt, primary: { ...bugHunt.primary, attachments } })).toMatchObject({
      _tag: 'NotInCatalog',
      kind: 'skill',
      name: 'no-such-skill',
    })
  })

  it('rejects a model the catalog does not list, in any slot', () => {
    expect(failureTag({ ...bugHunt, primary: { ...bugHunt.primary, model: 'gpt' } })).toMatchObject({
      _tag: 'NotInCatalog',
      kind: 'model',
      name: 'gpt',
    })
    expect(failureTag({ ...bugHunt, secondary2: { model: 'sonnet', effort: 'low', count: 1 } })).toMatchObject({
      _tag: 'NotInCatalog',
      kind: 'model',
      name: 'sonnet',
    })
    expect(failureTag({ ...bugHunt, melee: 'sonnet' })).toMatchObject({ _tag: 'NotInCatalog', kind: 'model' })
  })

  it('rejects a melee fallback that is the primary weapon\'s model, which Claude Code refuses at launch', () => {
    expect(failureTag({ ...bugHunt, melee: 'opus' })).toMatchObject({ _tag: 'MeleeIsPrimary', model: 'opus' })
    expect(failureTag({ ...bugHunt, melee: 'haiku' })).toBeNull()
    expect(failureTag({ ...bugHunt, primary: { ...bugHunt.primary, model: 'haiku', effort: 'low' }, melee: 'opus' })).toBeNull()
  })

  it('rejects an MCP server the catalog does not list', () => {
    expect(failureTag({ ...bugHunt, lethal: 'supabase' })).toMatchObject({
      _tag: 'NotInCatalog',
      kind: 'mcpServer',
      name: 'supabase',
    })
  })

  it('rejects input of the wrong shape', () => {
    expect(failureTag({ ...bugHunt, secondary1: { model: 'haiku', effort: 'low', count: 0 } })).toMatchObject({
      _tag: 'InvalidLoadout',
    })
    expect(failureTag('bug-hunt')).toMatchObject({ _tag: 'InvalidLoadout' })
  })
})

describe('describeLoadoutError', () => {
  it('names the rule and the item that broke it', () => {
    const describe = (input: unknown) => {
      const result = parseLoadout(input, catalog)
      return Result.isFailure(result) ? describeLoadoutError(result.failure) : null
    }
    const mount = (attachments: ReadonlyArray<string>) => ({ ...bugHunt, primary: { ...bugHunt.primary, attachments } })
    expect(describe(mount(Array.from({ length: 11 }, () => 'run')))).toBe('11 skills mounted, the limit is 10')
    expect(describe(mount(['pstack:setup-pstack']))).toBe('Skill pstack:setup-pstack is not mountable')
    expect(describe(mount(['no-such-skill']))).toBe('Skill no-such-skill is not in the catalog')
    expect(describe({ ...bugHunt, melee: 'sonnet' })).toBe('Model sonnet is not in the catalog')
    expect(describe({ ...bugHunt, lethal: 'supabase' })).toBe('MCP server supabase is not in the catalog')
    expect(describe('bug-hunt')).toMatch(/^The class file is malformed: /)
    expect(describe({ ...bugHunt, name: '' })).toBe('A class needs a name')
    expect(describe({ ...bugHunt, name: '   ' })).toBe('A class needs a name')
    expect(describe({ ...bugHunt, melee: 'opus' })).toBe("The melee fallback opus is the primary weapon's model. Pick another, or none")
  })
})

describe('checkNameFree', () => {
  const mine = { ...bugHunt, id: LoadoutId.make('bug-hunt-2'), name: 'Bug hunt 2', source: 'user' as const }
  const classes = [...builtins, mine]
  const named = (name: string) => checkNameFree({ ...mine, name }, classes)

  it('refuses a name another class uses, ignoring case and surrounding spaces, and names the class', () => {
    for (const name of ['Feature', 'feature', '  FEATURE ']) {
      const result = named(name)
      expect(Result.isFailure(result) && describeLoadoutError(result.failure)).toBe('Another class is already named Feature')
    }
  })

  it('passes a class keeping its own name, and a new name nobody uses', () => {
    expect(Result.isSuccess(named('Bug hunt 2'))).toBe(true)
    expect(Result.isSuccess(named('Night shift'))).toBe(true)
  })
})

describe('catalogFromSession', () => {
  const session = catalogFromSession(
    {
      models: [{ value: 'opus', supportedEffortLevels: ['high'] }, { value: 'claude-haiku-4-5' }],
      commands: [
        { name: 'code-review', description: 'Review the current diff', builtin: true },
        { name: 'pstack:poteto-mode' },
        { name: 'docs' },
        { name: 'show-me' },
        { name: 'clear', builtin: true },
        { name: 'mattpocock-skills:grill-with-docs' },
      ],
      skillListing: [{ name: 'code-review' }, { name: 'pstack:setup-pstack' }, { name: 'mattpocock-skills:tdd' }],
      mcpServers: [{ name: 'paper' }],
    },
  )

  it('mounts only listed skills no operator owns', () => {
    expect(Object.fromEntries(session.skills.map((s) => [s.name, s.mountable]))).toEqual({
      'code-review': true,
      'pstack:poteto-mode': false,
      docs: false,
      'show-me': false,
      clear: false,
      'mattpocock-skills:grill-with-docs': false,
      'pstack:setup-pstack': false,
      'mattpocock-skills:tdd': false,
    })
  })

  it('marks each operator\'s skills with that operator, and a class reaches only its own operator\'s', () => {
    expect(Object.fromEntries(session.skills.map((s) => [s.name, s.operator]))).toMatchObject({
      'code-review': null,
      'pstack:poteto-mode': 'poteto-mode',
      'pstack:setup-pstack': 'poteto-mode',
      'mattpocock-skills:grill-with-docs': 'matt-pocock',
      'mattpocock-skills:tdd': 'matt-pocock',
    })
    expect(reachable(session.skills, 'poteto-mode').map((s) => s.name)).not.toContain('mattpocock-skills:tdd')
    expect(reachable(session.skills, 'matt-pocock').map((s) => s.name)).not.toContain('pstack:poteto-mode')
    expect(operatorSkills(session, 'matt-pocock')).toEqual(['mattpocock-skills:grill-with-docs', 'mattpocock-skills:tdd'])
    expect(operatorSkills(session, 'poteto-mode')).toEqual([])
  })

  it('offers as slash commands every skill but Claude Code\'s own commands, the user-only ones included', () => {
    expect(session.skills.filter((s) => s.slash).map((s) => s.name)).toEqual([
      'code-review',
      'pstack:poteto-mode',
      'docs',
      'show-me',
      'mattpocock-skills:grill-with-docs',
      'pstack:setup-pstack',
      'mattpocock-skills:tdd',
    ])
  })

  it('files each skill under its category by its own name, a plugin prefix aside, and the rest under other', () => {
    expect(Object.fromEntries(session.skills.map((s) => [s.name, s.category]))).toMatchObject({ 'code-review': 'quality', docs: 'files', 'show-me': 'other' })
    expect(skillCategory('anthropic-skills:deep-research')).toBe('research')
  })

  it('carries a skill description when the session gave one', () => {
    expect(session.skills.find((s) => s.name === 'code-review')?.description).toBe('Review the current diff')
    expect(session.skills.find((s) => s.name === 'pstack:setup-pstack')).not.toHaveProperty('description')
  })

  it('keeps models with their effort levels and the MCP server names', () => {
    expect(session.models).toEqual([
      { alias: 'opus', efforts: ['high'] },
      { alias: 'claude-haiku-4-5', efforts: [] },
    ])
    expect(session.mcpServers).toEqual(['paper'])
  })

  it('does not offer the account default as a model, and keeps the others in order', () => {
    const catalog = catalogFromSession(
      {
        models: [
          { value: 'default', supportedEffortLevels: ['low', 'high'] },
          { value: 'fable', supportedEffortLevels: ['medium'] },
          { value: 'opus', supportedEffortLevels: ['high'] },
          { value: 'haiku' },
        ],
        commands: [],
        skillListing: [],
        mcpServers: [],
      },
    )
    expect(catalog.models.map((m) => m.alias)).toEqual(['fable', 'opus', 'haiku'])
  })
})

describe('duplicateLoadout', () => {
  it('copies a built-in class as the user\'s, under the first free id and a matching name', () => {
    const copy = duplicateLoadout(bugHunt, ['bug-hunt', 'feature', 'bug-hunt-2'], ['Bug hunt', 'Feature', 'Bug hunt 2'])
    expect(copy).toEqual({ ...bugHunt, id: 'bug-hunt-3', name: 'Bug hunt 3', source: 'user' })
  })

  it('numbers a copy of a copy from the original, not bug-hunt-2-2', () => {
    const second = duplicateLoadout(bugHunt, ['bug-hunt'], ['Bug hunt'])
    expect(duplicateLoadout(second, ['bug-hunt', 'bug-hunt-2'], ['Bug hunt', 'Bug hunt 2'])).toMatchObject({ id: 'bug-hunt-3', name: 'Bug hunt 3' })
  })

  it('picks the name apart from the id, so a class renamed to the next number does not collide', () => {
    // bug-hunt-2 was renamed Bug hunt 3. The next copy takes id bug-hunt-3 and the first free name, Bug hunt 2.
    const copy = duplicateLoadout(bugHunt, ['bug-hunt', 'bug-hunt-2'], ['Bug hunt', 'bug hunt 3'])
    expect(copy).toMatchObject({ id: 'bug-hunt-3', name: 'Bug hunt 2' })
  })
})

describe('parseBuild', () => {
  const build = { id: 'build-1', name: 'Reviewer', attachments: ['code-review', 'simplify'] }
  const describeBuild = (input: unknown) => {
    const result = parseBuild(input, catalog)
    return Result.isFailure(result) ? describeLoadoutError(result.failure, 'build') : null
  }

  it('accepts a named build of mountable skills, from none up to the limit', () => {
    expect(parseBuild(build, catalog)).toEqual(Result.succeed(build))
    expect(describeBuild({ ...build, attachments: [] })).toBeNull()
    expect(describeBuild({ ...build, attachments: Array.from({ length: 10 }, () => 'run') })).toBeNull()
  })

  it('refuses what a class refuses in its name and mounts, naming a build', () => {
    expect(describeBuild({ ...build, name: '  ' })).toBe('A build needs a name')
    expect(describeBuild({ ...build, attachments: Array.from({ length: 11 }, () => 'run') })).toBe('11 skills mounted, the limit is 10')
    expect(describeBuild({ ...build, attachments: ['pstack:setup-pstack'] })).toBe('Skill pstack:setup-pstack is not mountable')
    expect(describeBuild({ ...build, attachments: ['no-such-skill'] })).toBe('Skill no-such-skill is not in the catalog')
    expect(describeBuild({ name: 'No id', attachments: [] })).toMatch(/^The build file is malformed: /)
  })

  it('refuses a name another build uses, ignoring case and spaces, and passes a build keeping its own', () => {
    const builds = [build, { ...build, id: 'build-2', name: 'Night shift' }].map((b) => ({ ...b, id: BuildId.make(b.id), attachments: [] }))
    const named = (name: string) => checkNameFree({ ...builds[0]!, name }, builds)
    const refused = named(' NIGHT SHIFT ')
    expect(Result.isFailure(refused) && describeLoadoutError(refused.failure, 'build')).toBe('Another build is already named Night shift')
    expect(Result.isSuccess(named('Reviewer'))).toBe(true)
  })
})

describe('newBuild', () => {
  const mounts = [SkillName.make('code-review')]

  it('makes Build 1 of the given mounts, then the first free id and name apart', () => {
    expect(newBuild(mounts, [], [])).toEqual({ id: 'build-1', name: 'Build 1', attachments: mounts })
    // build-1 was renamed Build 2, so the next build takes id build-2 and the first free name, Build 1.
    expect(newBuild(mounts, ['build-1'], ['build 2'])).toMatchObject({ id: 'build-2', name: 'Build 1' })
  })
})
