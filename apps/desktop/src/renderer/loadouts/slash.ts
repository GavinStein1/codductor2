import { reachable, type Catalog, type OperatorPack } from '@loadout/core/schema'

export type SlashSkill = { readonly name: string; readonly description?: string }

/** The briefing's command being typed: `/` and the start of a name, with nothing after it yet. */
const typing = /^\/(\S*)$/

/**
 * The skills a briefing typed as `/frag` can open with, at most `limit`: names whose own part, after any plugin prefix,
 * starts with the fragment, then names that contain it elsewhere. Empty once the briefing has moved past the command.
 * `pack` keeps the skills that operator's class reaches. Null, before a class is chosen, keeps every operator's.
 */
export function slashMatches(catalog: Catalog | null, pack: OperatorPack | null, briefing: string, limit = 6): ReadonlyArray<SlashSkill> {
  const fragment = typing.exec(briefing)?.[1]?.toLowerCase()
  if (fragment === undefined || catalog === null) return []
  const own = (name: string) => name.slice(name.lastIndexOf(':') + 1)
  const skills = (pack === null ? catalog.skills : reachable(catalog.skills, pack)).filter((s) => s.slash)
  const leading = skills.filter((s) => own(s.name).startsWith(fragment) || s.name.startsWith(fragment))
  const inside = skills.filter((s) => !leading.includes(s) && s.name.includes(fragment))
  return [...leading, ...inside].slice(0, limit)
}

/** The briefing once a match is picked: the command and a space, ready for its arguments. */
export const completed = (skill: SlashSkill) => `/${skill.name} `
