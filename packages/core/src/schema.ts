import { Result, Schema } from 'effect'

export const LoadoutId = Schema.NonEmptyString.pipe(Schema.brand('LoadoutId'))
export type LoadoutId = typeof LoadoutId.Type
export const BuildId = Schema.NonEmptyString.pipe(Schema.brand('BuildId'))
export type BuildId = typeof BuildId.Type
export const SkillName = Schema.NonEmptyString.pipe(Schema.brand('SkillName'))
export type SkillName = typeof SkillName.Type
export const McpServerName = Schema.NonEmptyString.pipe(Schema.brand('McpServerName'))
export type McpServerName = typeof McpServerName.Type
export const ModelAlias = Schema.NonEmptyString.pipe(Schema.brand('ModelAlias'))
export type ModelAlias = typeof ModelAlias.Type
export const RepoPath = Schema.NonEmptyString.pipe(Schema.brand('RepoPath'))
export type RepoPath = typeof RepoPath.Type
export const BranchName = Schema.NonEmptyString.pipe(Schema.brand('BranchName'))
export type BranchName = typeof BranchName.Type

export const Effort = Schema.Literals(['low', 'medium', 'high', 'xhigh', 'max'])
export type Effort = typeof Effort.Type
export const PermissionMode = Schema.Literals(['default', 'acceptEdits', 'bypassPermissions', 'plan', 'dontAsk', 'auto'])
export type PermissionMode = typeof PermissionMode.Type
export const OperatorPack = Schema.Literals(['poteto-mode', 'matt-pocock'])
export type OperatorPack = typeof OperatorPack.Type

/**
 * What each operator brings: the one plugin whose skills it owns, under its marketplace, and the slash command that
 * loads it, when it has one. A session runs with every other operator's plugin turned off, so no class reaches two operators' skills.
 */
export const operators: { readonly [P in OperatorPack]: { readonly name: string; readonly plugin: string; readonly marketplace: string; readonly command: string | null } } = {
  'poteto-mode': { name: 'Poteto mode', plugin: 'pstack', marketplace: 'cursor-plugins', command: '/pstack:poteto-mode' },
  'matt-pocock': { name: 'Matt Pocock', plugin: 'mattpocock-skills', marketplace: 'claude-plugins-official', command: null },
}

/** The operator whose plugin owns the skill or command `name`, or null for one no operator owns. */
export const ownerOf = (name: string): OperatorPack | null => OperatorPack.literals.find((p) => name.startsWith(`${operators[p].plugin}:`)) ?? null

const PositiveInt = Schema.Int.pipe(Schema.check(Schema.isGreaterThanOrEqualTo(1)))
const PositiveNumber = Schema.Finite.pipe(Schema.check(Schema.isGreaterThan(0)))

export const Secondary = Schema.Struct({ model: ModelAlias, effort: Effort, count: PositiveInt })
export type Secondary = typeof Secondary.Type

export const Loadout = Schema.Struct({
  id: LoadoutId,
  /** Any string decodes, so an empty name reaches `parseLoadout` and is refused there with a reason a screen can show. */
  name: Schema.String,
  source: Schema.Literals(['builtin', 'user']),
  operator: Schema.Struct({ pack: OperatorPack, permissions: PermissionMode }),
  primary: Schema.Struct({ model: ModelAlias, effort: Effort, attachments: Schema.Array(SkillName) }),
  secondary1: Schema.NullOr(Secondary),
  secondary2: Schema.NullOr(Secondary),
  melee: Schema.NullOr(ModelAlias),
  tactical: Schema.NullOr(McpServerName),
  lethal: Schema.NullOr(McpServerName),
  ammo: Schema.Struct({
    dollars: Schema.NullOr(PositiveNumber),
    turns: Schema.NullOr(PositiveInt),
    minutes: Schema.NullOr(PositiveNumber),
  }),
})
export type Loadout = typeof Loadout.Type

/**
 * A named set of skill mounts the user saved, to put on any class's primary weapon. It names no model, because a skill
 * does not depend on the model that runs it. Equipping one copies its attachments into the class, which keeps no link to it.
 */
export const Build = Schema.Struct({
  id: BuildId,
  /** Any string decodes, so an empty name reaches `parseBuild` and is refused there with a reason a screen can show. */
  name: Schema.String,
  attachments: Schema.Array(SkillName),
})
export type Build = typeof Build.Type

export const Deployment = Schema.Struct({
  loadout: Loadout,
  repo: RepoPath,
  baseBranch: BranchName,
  branch: BranchName,
  briefing: Schema.String,
})
export type Deployment = typeof Deployment.Type

/** The gunsmith's tabs, in order. `other` holds every skill the category table does not name. */
export const skillCategories = ['quality', 'research', 'design', 'files', 'build', 'meta', 'other'] as const
export const SkillCategory = Schema.Literals(skillCategories)
export type SkillCategory = typeof SkillCategory.Type

export const Catalog = Schema.Struct({
  models: Schema.Array(Schema.Struct({ alias: ModelAlias, efforts: Schema.Array(Effort) })),
  /**
   * `operator`: the operator that owns it, which only a class with that operator reaches. `mountable`: the model can fire
   * it and no operator owns it, so a class may mount it. `slash`: the user can run it by typing `/name`, as a briefing
   * can open with. `description` is what the skill says it does, when the session gave one.
   */
  skills: Schema.Array(
    Schema.Struct({
      name: SkillName,
      operator: Schema.NullOr(OperatorPack),
      mountable: Schema.Boolean,
      slash: Schema.Boolean,
      category: SkillCategory,
      description: Schema.optionalKey(Schema.String),
    }),
  ),
  mcpServers: Schema.Array(McpServerName),
})
export type Catalog = typeof Catalog.Type

/** What a Claude Code session reports before any message is sent. Extra fields are ignored. */
export const SessionCatalogSource = Schema.Struct({
  models: Schema.Array(Schema.Struct({ value: Schema.String, supportedEffortLevels: Schema.optionalKey(Schema.Array(Effort)) })),
  /** `builtin` marks Claude Code's own commands, such as `/clear`. The rest come from a user, project, or plugin. */
  commands: Schema.Array(Schema.Struct({ name: Schema.String, description: Schema.optionalKey(Schema.String), builtin: Schema.optionalKey(Schema.Boolean) })),
  skillListing: Schema.Array(Schema.Struct({ name: Schema.String })),
  mcpServers: Schema.Array(Schema.Struct({ name: Schema.String })),
})
export type SessionCatalogSource = typeof SessionCatalogSource.Type

export const MAX_ATTACHMENTS = 10

/** Each known skill's tab, by its name without a plugin prefix. A skill not named here is `other`. */
const categoryOf: Readonly<Record<string, SkillCategory>> = {
  'code-review': 'quality',
  'security-review': 'quality',
  simplify: 'quality',
  'pr-review-loop': 'quality',
  'deep-research': 'research',
  'built-in-browser': 'research',
  'chrome-browser': 'research',
  'computer-use': 'research',
  morning: 'research',
  dataviz: 'design',
  'artifact-design': 'design',
  'artifact-diagramming': 'design',
  'artifact-capabilities': 'design',
  pdf: 'files',
  docx: 'files',
  xlsx: 'files',
  pptx: 'files',
  docs: 'files',
  'google-workspace': 'files',
  run: 'build',
  init: 'build',
  loop: 'build',
  schedule: 'build',
  'claude-api': 'build',
  'workflow-authoring': 'build',
  'plugin-authoring': 'build',
  'skill-creator': 'meta',
  'update-config': 'meta',
  'keybindings-help': 'meta',
  'fewer-permission-prompts': 'meta',
  'claude-approvals': 'meta',
  'import-memory': 'meta',
  'setup-writing-style': 'meta',
}

export const skillCategory = (name: string): SkillCategory => categoryOf[name.slice(name.lastIndexOf(':') + 1)] ?? 'other'

/**
 * A skill is mountable when the model's skill listing includes it and no operator owns it. A user-only skill, one whose
 * SKILL.md sets `disable-model-invocation`, is never in that listing: it is a slash command, not a mount. Every other
 * command name is still listed, so a class naming it fails as not mountable, not as unknown. The session it is read
 * from loads every operator's plugin, so one catalog serves every class, and each screen keeps the class's operator's skills.
 */
export function catalogFromSession(source: SessionCatalogSource): Catalog {
  const listed = new Set(source.skillListing.map((s) => s.name))
  const slash = new Set([...source.commands.filter((c) => c.builtin !== true).map((c) => c.name), ...source.skillListing.map((s) => s.name)])
  const names = new Set([...source.commands.map((c) => c.name), ...source.skillListing.map((s) => s.name)])
  const descriptions = new Map(source.commands.flatMap((c) => (c.description ? [[c.name, c.description] as const] : [])))
  return Schema.decodeUnknownSync(Catalog)({
    /** `default` stands for the account's default model, which a class cannot pin. */
    models: source.models.filter((m) => m.value !== 'default').map((m) => ({ alias: m.value, efforts: m.supportedEffortLevels ?? [] })),
    skills: [...names].map((name) => {
      const description = descriptions.get(name)
      const operator = ownerOf(name)
      return {
        name,
        operator,
        mountable: listed.has(name) && operator === null,
        slash: slash.has(name),
        category: skillCategory(name),
        ...(description !== undefined && { description }),
      }
    }),
    mcpServers: source.mcpServers.map((s) => s.name),
  })
}

/** The skills a class with `pack` reaches: those no operator owns, and its operator's own. */
export const reachable = <S extends { readonly operator: OperatorPack | null }>(skills: ReadonlyArray<S>, pack: OperatorPack): ReadonlyArray<S> =>
  skills.filter((s) => s.operator === null || s.operator === pack)

/**
 * The operator's skills a session with it lets the model fire. An operator with a command brings its skills through it,
 * as Poteto mode reads pstack's by path, so the model fires none directly. A user-only skill in the list stays user-only.
 */
export const operatorSkills = (catalog: Catalog, pack: OperatorPack): ReadonlyArray<SkillName> =>
  operators[pack].command === null ? catalog.skills.filter((s) => s.operator === pack).map((s) => s.name) : []

/** Names are shown in capitals, so two names that differ only in case or surrounding spaces read as one. */
const nameKey = (name: string) => name.trim().toLowerCase()

/**
 * A copy of `loadout` the user owns, under the first free id and the first free name: `bug-hunt` becomes `bug-hunt-2`,
 * then `bug-hunt-3`, and its name `Bug hunt 2`, then `Bug hunt 3`. Nothing is written. The copy is a draft until it is saved.
 */
export function duplicateLoadout(loadout: Loadout, takenIds: ReadonlyArray<string>, takenNames: ReadonlyArray<string>): Loadout {
  return userCopy(loadout, loadout.id.replace(/-\d+$/, ''), loadout.name.trim().replace(/ \d+$/, ''), 2, takenIds, takenNames)
}

/** `<base>-<n>` and `<baseName> <n>`, each with the first free `n` from `from` up. */
function firstFree(base: string, baseName: string, from: number, takenIds: ReadonlyArray<string>, takenNames: ReadonlyArray<string>) {
  const next = (taken: ReadonlySet<string>, at: (n: number) => string) => {
    let n = from
    while (taken.has(at(n))) n++
    return n
  }
  const id = `${base}-${next(new Set(takenIds), (n) => `${base}-${n}`)}`
  const name = `${baseName} ${next(new Set(takenNames.map(nameKey)), (n) => nameKey(`${baseName} ${n}`))}`
  return { id, name }
}

/** `loadout` as the user's, under `<base>-<n>` and `<baseName> <n>`, each with the first free `n` from `from` up. */
export function userCopy(
  loadout: Loadout,
  base: string,
  baseName: string,
  from: number,
  takenIds: ReadonlyArray<string>,
  takenNames: ReadonlyArray<string>,
): Loadout {
  const { id, name } = firstFree(base, baseName, from, takenIds, takenNames)
  return { ...loadout, id: LoadoutId.make(id), name, source: 'user' }
}

/** A build of `attachments`, `build-1` named `Build 1`, then the next free number. Nothing is written. */
export function newBuild(attachments: ReadonlyArray<SkillName>, takenIds: ReadonlyArray<string>, takenNames: ReadonlyArray<string>): Build {
  const { id, name } = firstFree('build', 'Build', 1, takenIds, takenNames)
  return { id: BuildId.make(id), name, attachments }
}

export class InvalidLoadout extends Schema.TaggedError<InvalidLoadout>()('InvalidLoadout', { message: Schema.String }) {}
export class TooManyAttachments extends Schema.TaggedError<TooManyAttachments>()('TooManyAttachments', {
  count: Schema.Number,
  max: Schema.Number,
}) {}
export class NotMountable extends Schema.TaggedError<NotMountable>()('NotMountable', { skill: SkillName }) {}
export class EmptyName extends Schema.TaggedError<EmptyName>()('EmptyName', {}) {}
export class NameTaken extends Schema.TaggedError<NameTaken>()('NameTaken', { name: Schema.String }) {}
export class NotInCatalog extends Schema.TaggedError<NotInCatalog>()('NotInCatalog', {
  kind: Schema.Literals(['skill', 'model', 'mcpServer']),
  name: Schema.String,
}) {}
/** Claude Code refuses a fallback model that is the main model, so the class would fail at deploy. */
export class MeleeIsPrimary extends Schema.TaggedError<MeleeIsPrimary>()('MeleeIsPrimary', { model: Schema.String }) {}
export type LoadoutError = InvalidLoadout | EmptyName | NameTaken | TooManyAttachments | NotMountable | NotInCatalog | MeleeIsPrimary
/** A build breaks the class rules for a name and mounts. `InvalidLoadout` is a build of the wrong shape. */
export type BuildError = Exclude<LoadoutError, MeleeIsPrimary>

const kindName = { skill: 'Skill', model: 'Model', mcpServer: 'MCP server' } as const

/** The parse rule a class, or a build, broke, in one line a screen can show. */
export function describeLoadoutError(error: LoadoutError, of: 'class' | 'build' = 'class'): string {
  switch (error._tag) {
    case 'InvalidLoadout':
      return `The ${of} file is malformed: ${error.message}`
    case 'EmptyName':
      return `A ${of} needs a name`
    case 'NameTaken':
      return `Another ${of} is already named ${error.name}`
    case 'TooManyAttachments':
      return `${error.count} skills mounted, the limit is ${error.max}`
    case 'NotMountable':
      return `Skill ${error.skill} is not mountable`
    case 'NotInCatalog':
      return `${kindName[error.kind]} ${error.name} is not in the catalog`
    case 'MeleeIsPrimary':
      return `The melee fallback ${error.model} is the primary weapon's model. Pick another, or none`
  }
}

/** The rule the mounts break: more than `MAX_ATTACHMENTS`, or a skill the catalog does not list or will not mount. */
function checkMounts(attachments: ReadonlyArray<SkillName>, catalog: Catalog): TooManyAttachments | NotInCatalog | NotMountable | undefined {
  if (attachments.length > MAX_ATTACHMENTS) return new TooManyAttachments({ count: attachments.length, max: MAX_ATTACHMENTS })
  const skills = new Map(catalog.skills.map((s) => [s.name, s.mountable]))
  for (const skill of attachments) {
    const mountable = skills.get(skill)
    if (mountable === undefined) return new NotInCatalog({ kind: 'skill', name: skill })
    if (!mountable) return new NotMountable({ skill })
  }
  return undefined
}

/** The one way unknown input becomes a Loadout: shape first, then the catalog rules. */
export function parseLoadout(input: unknown, catalog: Catalog): Result.Result<Loadout, LoadoutError> {
  const decoded = Schema.decodeUnknownResult(Loadout)(input)
  if (Result.isFailure(decoded)) return Result.fail(new InvalidLoadout({ message: decoded.failure.message }))
  const loadout = decoded.success
  if (loadout.name.trim() === '') return Result.fail(new EmptyName())

  const mounts = checkMounts(loadout.primary.attachments, catalog)
  if (mounts !== undefined) return Result.fail(mounts)

  const models = new Set<string>(catalog.models.map((m) => m.alias))
  const usedModels = [loadout.primary.model, loadout.secondary1?.model, loadout.secondary2?.model, loadout.melee]
  for (const model of usedModels) {
    if (model != null && !models.has(model)) return Result.fail(new NotInCatalog({ kind: 'model', name: model }))
  }

  if (loadout.melee === loadout.primary.model) return Result.fail(new MeleeIsPrimary({ model: loadout.melee }))

  const servers = new Set<string>(catalog.mcpServers)
  for (const server of [loadout.tactical, loadout.lethal]) {
    if (server != null && !servers.has(server)) return Result.fail(new NotInCatalog({ kind: 'mcpServer', name: server }))
  }

  return Result.succeed(loadout)
}

/** The one way unknown input becomes a Build: shape first, then the name and mount rules a class's primary weapon has. */
export function parseBuild(input: unknown, catalog: Catalog): Result.Result<Build, BuildError> {
  const decoded = Schema.decodeUnknownResult(Build)(input)
  if (Result.isFailure(decoded)) return Result.fail(new InvalidLoadout({ message: decoded.failure.message }))
  const build = decoded.success
  if (build.name.trim() === '') return Result.fail(new EmptyName())
  const mounts = checkMounts(build.attachments, catalog)
  return mounts === undefined ? Result.succeed(build) : Result.fail(mounts)
}

/**
 * Refuses a name another class already uses, ignoring case and surrounding spaces. `all` is every class, the one
 * being saved included: it is matched by id, so saving a class under its own name passes. Checked when a class is saved,
 * and the same way for a build against every build.
 */
export function checkNameFree<A extends { readonly id: string; readonly name: string }>(item: A, all: ReadonlyArray<A>): Result.Result<A, NameTaken> {
  const clash = all.find((c) => c.id !== item.id && nameKey(c.name) === nameKey(item.name))
  return clash === undefined ? Result.succeed(item) : Result.fail(new NameTaken({ name: clash.name }))
}
