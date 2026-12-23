import { Schema } from 'effect'
import { Loadout, userCopy, type Catalog, type ModelAlias } from './schema.js'

const none = { secondary1: null, secondary2: null, melee: null, tactical: null, lethal: null }
const noAmmo = { dollars: null, turns: null, minutes: null }
const operator = { pack: 'poteto-mode', permissions: 'default' }

/** The classes PLAN.md ships. Read-only: duplicate one to edit it. */
export const builtins: ReadonlyArray<Loadout> = [
  {
    ...none,
    id: 'bug-hunt',
    name: 'Bug hunt',
    primary: { model: 'opus', effort: 'high', attachments: ['code-review', 'security-review', 'simplify', 'run'] },
    secondary1: { model: 'haiku', effort: 'low', count: 4 },
    secondary2: { model: 'fable', effort: 'medium', count: 1 },
  },
  {
    ...none,
    id: 'feature',
    name: 'Feature',
    primary: { model: 'opus', effort: 'high', attachments: ['code-review', 'simplify', 'run', 'artifact-design'] },
    secondary1: { model: 'sonnet', effort: 'medium', count: 2 },
  },
  {
    ...none,
    id: 'arena',
    name: 'Arena',
    primary: { model: 'fable', effort: 'medium', attachments: ['code-review'] },
    secondary1: { model: 'opus', effort: 'medium', count: 2 },
  },
  {
    ...none,
    id: 'swarm-lead',
    name: 'Swarm lead',
    primary: { model: 'opus', effort: 'medium', attachments: ['simplify'] },
    secondary1: { model: 'haiku', effort: 'low', count: 8 },
  },
  {
    ...none,
    id: 'scribe',
    name: 'Scribe',
    primary: { model: 'sonnet', effort: 'medium', attachments: ['docx', 'pdf', 'anthropic-skills:deep-research'] },
  },
].map((c) => Schema.decodeUnknownSync(Loadout)({ ...c, source: 'builtin', operator, ammo: noAmmo }))

/**
 * A built-in as this account can run it. Accounts list models differently, so a model the catalog lacks becomes the
 * catalog's first model of the same family, as `fable` becomes `claude-fable-5-2[1m]`, and stays when none is. A mount
 * the catalog does not offer is dropped. A user's class is returned as it is: what it names is the user's choice.
 */
export function fitBuiltin(loadout: Loadout, catalog: Catalog): Loadout {
  if (loadout.source !== 'builtin') return loadout
  const aliases = catalog.models.map((m) => m.alias)
  const model = (alias: ModelAlias): ModelAlias =>
    aliases.includes(alias) ? alias : (aliases.find((a) => a.toLowerCase().includes(alias.toLowerCase())) ?? alias)
  const mountable = new Set(catalog.skills.filter((s) => s.mountable).map((s) => s.name))
  return {
    ...loadout,
    primary: { ...loadout.primary, model: model(loadout.primary.model), attachments: loadout.primary.attachments.filter((s) => mountable.has(s)) },
    secondary1: loadout.secondary1 === null ? null : { ...loadout.secondary1, model: model(loadout.secondary1.model) },
    secondary2: loadout.secondary2 === null ? null : { ...loadout.secondary2, model: model(loadout.secondary2.model) },
    melee: loadout.melee === null ? null : model(loadout.melee),
  }
}

/** What a class made from nothing starts as: Feature's primary weapon with nothing mounted, and every other slot empty. */
const starter = Schema.decodeUnknownSync(Loadout)({
  ...none,
  id: 'custom',
  name: 'Custom',
  source: 'user',
  operator,
  primary: { model: 'opus', effort: 'high', attachments: [] },
  ammo: noAmmo,
})

/** A new class the user owns, `custom-1` named `Custom 1`, then the next free number. Nothing is written. */
export const newLoadout = (takenIds: ReadonlyArray<string>, takenNames: ReadonlyArray<string>): Loadout =>
  userCopy(starter, 'custom', 'Custom', 1, takenIds, takenNames)
