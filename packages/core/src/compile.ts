import { Schema } from 'effect'
import { Effort, OperatorPack, operators, PermissionMode, type Deployment, type Secondary, type SkillName } from './schema.js'

/**
 * The subset of the Agent SDK's `Options` a class sets. Core does not import the SDK.
 * The CLI hands this to `query()`, so the SDK's own types check every field.
 */
export const SessionOptions = Schema.Struct({
  model: Schema.String,
  effort: Effort,
  skills: Schema.mutable(Schema.Array(Schema.String)),
  permissionMode: PermissionMode,
  fallbackModel: Schema.optionalKey(Schema.String),
  maxBudgetUsd: Schema.optionalKey(Schema.Number),
  maxTurns: Schema.optionalKey(Schema.Number),
  systemPrompt: Schema.Struct({
    type: Schema.Literal('preset'),
    preset: Schema.Literal('claude_code'),
    append: Schema.optionalKey(Schema.String),
  }),
  settingSources: Schema.mutable(Schema.Array(Schema.Literals(['user', 'project']))),
  settings: Schema.Struct({
    allowedMcpServers: Schema.mutable(Schema.Array(Schema.Struct({ serverName: Schema.String }))),
    enabledPlugins: Schema.Record(Schema.String, Schema.Boolean),
  }),
})
export type SessionOptions = typeof SessionOptions.Type

export const Compiled = Schema.Struct({
  options: SessionOptions,
  /** The messages a deploy sends, in order, each its own turn. */
  opening: Schema.Array(Schema.String),
  timeLimitMs: Schema.NullOr(Schema.Number),
})
export type Compiled = typeof Compiled.Type

/**
 * Claude Code expands only a slash command that leads a message. A briefing that opens with one, such as
 * `/show-me the auth flow`, goes as its own message after this one loads the operator. Null for an operator with no command.
 */
export const operatorOnly = (pack: OperatorPack): string | null => {
  const command = operators[pack].command
  return command === null ? null : `${command} ${operatorOnlyNote}`
}

/** What the operator-only message tells Claude. A transcript keeps a slash command's arguments verbatim, so it finds that message there. */
export const operatorOnlyNote = 'The task is my next message. Reply only: Ready.'

/**
 * The deploy's messages: the operator's command with the briefing, or the command alone and then a briefing that opens
 * with a slash command. An operator with no command sends the briefing alone.
 */
export const opening = (pack: OperatorPack, briefing: string): ReadonlyArray<string> => {
  const command = operators[pack].command
  if (command === null) return [briefing.trim()]
  return briefing.trimStart().startsWith('/') ? [`${command} ${operatorOnlyNote}`, briefing.trim()] : [`${command} ${briefing}`]
}

/** Every other operator's plugin, turned off for the session, so it reaches only its own operator's skills. */
const otherOperators = (pack: OperatorPack): Record<string, boolean> =>
  Object.fromEntries(OperatorPack.literals.filter((p) => p !== pack).map((p) => [`${operators[p].plugin}@${operators[p].marketplace}`, false]))

/** pstack reads a model per role from pstack-models.md. Each secondary slot overrides these roles. */
const secondaryRoles = {
  secondary1: ['swarm workers', 'arena runners'],
  secondary2: ['interrogate reviewers', 'arena cross-judge pool'],
} as const

function roleOverride(slots: { secondary1: Secondary | null; secondary2: Secondary | null }): string | null {
  const lines: string[] = []
  const limits: string[] = []
  for (const slot of ['secondary1', 'secondary2'] as const) {
    const secondary = slots[slot]
    if (secondary === null) continue
    const roles = secondaryRoles[slot]
    for (const role of roles) lines.push(`${role}: ${secondary.model} ${secondary.effort}`)
    limits.push(`Run at most ${secondary.count} ${roles.join(' or ')} at once.`)
  }
  if (lines.length === 0) return null
  return [
    '# Loadout class settings for this workspace',
    'These pstack role lines replace the same roles in pstack-models.md for this session.',
    ...lines,
    ...limits,
  ].join('\n')
}

/** `operatorSkills` are the class's operator's skills from the catalog, which the model may fire beside the mounts. */
export function compile(deployment: Deployment, operatorSkills: ReadonlyArray<SkillName>): Compiled {
  const { operator, primary, secondary1, secondary2, melee, tactical, lethal, ammo } = deployment.loadout
  const append = roleOverride({ secondary1, secondary2 })
  return {
    options: {
      model: primary.model,
      effort: primary.effort,
      skills: [...primary.attachments, ...operatorSkills],
      permissionMode: operator.permissions,
      ...(melee === null ? {} : { fallbackModel: melee }),
      ...(ammo.dollars === null ? {} : { maxBudgetUsd: ammo.dollars }),
      ...(ammo.turns === null ? {} : { maxTurns: ammo.turns }),
      systemPrompt: { type: 'preset', preset: 'claude_code', ...(append === null ? {} : { append }) },
      settingSources: ['user', 'project'],
      // An allowlist of zero servers loads none, so one setting covers every class.
      settings: {
        allowedMcpServers: [tactical, lethal].flatMap((name) => (name === null ? [] : [{ serverName: name }])),
        enabledPlugins: otherOperators(operator.pack),
      },
    },
    opening: opening(operator.pack, deployment.briefing),
    timeLimitMs: ammo.minutes === null ? null : ammo.minutes * 60_000,
  }
}
