import { Schema } from 'effect'
import { describe, expect, it } from 'vitest'
import { builtins } from './builtins.js'
import { compile, opening, operatorOnly } from './compile.js'
import { Deployment, SkillName } from './schema.js'

function deploy(loadout: unknown, operatorSkills: ReadonlyArray<SkillName> = [], briefing = 'Fix the flaky test.') {
  return compile(Schema.decodeUnknownSync(Deployment)({ loadout, repo: '/repo', baseBranch: 'main', branch: 'lo/1', briefing }), operatorSkills)
}

const byId = (id: string) => builtins.find((c) => c.id === id)!

const header = [
  '# Loadout class settings for this workspace',
  'These pstack role lines replace the same roles in pstack-models.md for this session.',
]

const shared = {
  permissionMode: 'default',
  settingSources: ['user', 'project'],
  settings: { allowedMcpServers: [], enabledPlugins: { 'mattpocock-skills@claude-plugins-official': false } },
}

describe('compile, built-in classes', () => {
  it('ships exactly the five PLAN.md classes, read-only builtins on Poteto mode', () => {
    expect(builtins.map((c) => [c.id, c.source, c.operator.pack])).toEqual([
      ['bug-hunt', 'builtin', 'poteto-mode'],
      ['feature', 'builtin', 'poteto-mode'],
      ['arena', 'builtin', 'poteto-mode'],
      ['swarm-lead', 'builtin', 'poteto-mode'],
      ['scribe', 'builtin', 'poteto-mode'],
    ])
  })

  it('Bug hunt', () => {
    expect(deploy(byId('bug-hunt'))).toEqual({
      options: {
        ...shared,
        model: 'opus',
        effort: 'high',
        skills: ['code-review', 'security-review', 'simplify', 'run'],
        systemPrompt: {
          type: 'preset',
          preset: 'claude_code',
          append: [
            ...header,
            'swarm workers: haiku low',
            'arena runners: haiku low',
            'interrogate reviewers: fable medium',
            'arena cross-judge pool: fable medium',
            'Run at most 4 swarm workers or arena runners at once.',
            'Run at most 1 interrogate reviewers or arena cross-judge pool at once.',
          ].join('\n'),
        },
      },
      opening: ['/pstack:poteto-mode Fix the flaky test.'],
      timeLimitMs: null,
    })
  })

  it('Feature', () => {
    expect(deploy(byId('feature'))).toEqual({
      options: {
        ...shared,
        model: 'opus',
        effort: 'high',
        skills: ['code-review', 'simplify', 'run', 'artifact-design'],
        systemPrompt: {
          type: 'preset',
          preset: 'claude_code',
          append: [
            ...header,
            'swarm workers: sonnet medium',
            'arena runners: sonnet medium',
            'Run at most 2 swarm workers or arena runners at once.',
          ].join('\n'),
        },
      },
      opening: ['/pstack:poteto-mode Fix the flaky test.'],
      timeLimitMs: null,
    })
  })

  it('Arena', () => {
    expect(deploy(byId('arena'))).toEqual({
      options: {
        ...shared,
        model: 'fable',
        effort: 'medium',
        skills: ['code-review'],
        systemPrompt: {
          type: 'preset',
          preset: 'claude_code',
          append: [
            ...header,
            'swarm workers: opus medium',
            'arena runners: opus medium',
            'Run at most 2 swarm workers or arena runners at once.',
          ].join('\n'),
        },
      },
      opening: ['/pstack:poteto-mode Fix the flaky test.'],
      timeLimitMs: null,
    })
  })

  it('Swarm lead', () => {
    expect(deploy(byId('swarm-lead'))).toEqual({
      options: {
        ...shared,
        model: 'opus',
        effort: 'medium',
        skills: ['simplify'],
        systemPrompt: {
          type: 'preset',
          preset: 'claude_code',
          append: [
            ...header,
            'swarm workers: haiku low',
            'arena runners: haiku low',
            'Run at most 8 swarm workers or arena runners at once.',
          ].join('\n'),
        },
      },
      opening: ['/pstack:poteto-mode Fix the flaky test.'],
      timeLimitMs: null,
    })
  })

  it('Scribe, with no secondaries, appends nothing', () => {
    expect(deploy(byId('scribe'))).toEqual({
      options: {
        ...shared,
        model: 'sonnet',
        effort: 'medium',
        skills: ['docx', 'pdf', 'anthropic-skills:deep-research'],
        systemPrompt: { type: 'preset', preset: 'claude_code' },
      },
      opening: ['/pstack:poteto-mode Fix the flaky test.'],
      timeLimitMs: null,
    })
  })
})

describe('compile, slots the built-ins leave empty', () => {
  it('maps melee, tactical, lethal, ammo, and permissions', () => {
    const loadout = {
      ...byId('scribe'),
      operator: { pack: 'poteto-mode', permissions: 'acceptEdits' },
      melee: 'haiku',
      tactical: 'paper',
      lethal: 'supabase',
      ammo: { dollars: 2.5, turns: 30, minutes: 1.5 },
    }
    expect(deploy(loadout)).toMatchObject({
      options: {
        permissionMode: 'acceptEdits',
        fallbackModel: 'haiku',
        maxBudgetUsd: 2.5,
        maxTurns: 30,
        settings: { allowedMcpServers: [{ serverName: 'paper' }, { serverName: 'supabase' }], enabledPlugins: { 'mattpocock-skills@claude-plugins-official': false } },
      },
      timeLimitMs: 90_000,
    })
  })
})

describe('compile, the operator', () => {
  const pocock = { ...byId('feature'), operator: { pack: 'matt-pocock', permissions: 'default' } }
  const skills = ['mattpocock-skills:tdd', 'mattpocock-skills:grill-with-docs'].map((s) => SkillName.make(s))

  it('turns off every other operator\'s plugin, so a session reaches only its own operator\'s skills', () => {
    expect(deploy(byId('feature')).options.settings.enabledPlugins).toEqual({ 'mattpocock-skills@claude-plugins-official': false })
    expect(deploy(pocock, skills).options.settings.enabledPlugins).toEqual({ 'pstack@cursor-plugins': false })
  })

  it('lets the model fire its operator\'s skills beside the mounts', () => {
    expect(deploy(pocock, skills).options.skills).toEqual(['code-review', 'simplify', 'run', 'artifact-design', ...skills])
  })

  it('sends the briefing alone for an operator with no command, a slash command included', () => {
    expect(deploy(pocock, skills).opening).toEqual(['Fix the flaky test.'])
    expect(opening('matt-pocock', ' /mattpocock-skills:grill-with-docs the plan ')).toEqual(['/mattpocock-skills:grill-with-docs the plan'])
    expect(operatorOnly('matt-pocock')).toBeNull()
  })
})

describe('compile, a briefing that opens with a slash command', () => {
  it('loads the operator alone first, so the briefing leads its own message and Claude Code expands its command', () => {
    expect(opening('poteto-mode', '  /show-me the auth flow ')).toEqual([operatorOnly('poteto-mode'), '/show-me the auth flow'])
    expect(operatorOnly('poteto-mode')).toMatch(/^\/pstack:poteto-mode /)
  })

  it('keeps a briefing that only mentions a command in one message', () => {
    expect(opening('poteto-mode', 'Run /show-me on the auth flow')).toEqual(['/pstack:poteto-mode Run /show-me on the auth flow'])
  })
})
