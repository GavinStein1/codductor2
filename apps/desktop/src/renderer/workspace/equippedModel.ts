import type { ChatRow, WorkspaceEvent } from '@loadout/core/ipc'
import { MAX_ATTACHMENTS, type Loadout, type SkillName } from '@loadout/core/schema'

/** The current allowance's use and the workspace's totals, as the latest `ammo-updated` event carries them. */
export type Ammo = Extract<WorkspaceEvent, { _tag: 'ammo-updated' }>

/** One ammo bar. `percent` is null when the class sets no limit, so the bar has nothing to fill against. */
export type Meter = { readonly name: 'cost' | 'turns' | 'time'; readonly label: string; readonly percent: number | null }

const percent = (used: number, limit: number | null) => (limit === null ? null : Math.min(100, (used / limit) * 100))
const outOf = (used: string, limit: string | null, unit = '') => `${limit === null ? used : `${used} / ${limit}`}${unit}`
/** Dollars to the cent, or to two significant figures under a cent, so a stopped Haiku turn's spend never reads $0.00. */
export const money = (n: number) => `$${n === 0 || n >= 0.01 ? n.toFixed(2) : Number(n.toPrecision(2))}`
const limitDollars = (n: number) => (Number.isInteger(n) ? `$${n}` : money(n))
const minutes = (n: number) => (Number.isInteger(n) || n >= 10 ? String(Math.floor(n)) : n.toFixed(1))

/**
 * The bars measure the current allowance against the class's limits. A stopped workspace that continues opens a new
 * process with a fresh allowance, so they start again from zero.
 */
export function meters(limits: Loadout['ammo'], ammo: Ammo | null): ReadonlyArray<Meter> {
  const cost = ammo?.costUsd ?? 0
  const turns = ammo?.turns ?? 0
  const mins = (ammo?.elapsedMs ?? 0) / 60_000
  return [
    { name: 'cost', label: outOf(money(cost), limits.dollars === null ? null : limitDollars(limits.dollars)), percent: percent(cost, limits.dollars) },
    { name: 'turns', label: outOf(String(turns), limits.turns === null ? null : String(limits.turns)), percent: percent(turns, limits.turns) },
    { name: 'time', label: outOf(minutes(mins), limits.minutes === null ? null : minutes(limits.minutes), ' MIN'), percent: percent(mins, limits.minutes) },
  ]
}

/** The workspace's spend and round trips over every process it ran. An unpriced stop makes the spend a lower bound. */
export const totalLabel = (ammo: Ammo | null) =>
  `Total ${(ammo?.unpricedStops ?? 0) > 0 ? '≥ ' : ''}${money(ammo?.totalCostUsd ?? 0)} · ${ammo?.totalTurns ?? 0} turns`

/** Why the total is a lower bound, or null when it is not. */
export function unpricedNote(ammo: Ammo | null): string | null {
  const n = ammo?.unpricedStops ?? 0
  if (n === 0) return null
  return `${n === 1 ? 'A stop' : `${n} stops`} cut a request before Claude answered. The SDK reports no cost for such a request.`
}

export type Mount = { readonly skill: SkillName; readonly fired: boolean }
/** The primary's mounts in class order, then the empty slots up to the rail's length. */
export type Rail = { readonly mounts: ReadonlyArray<Mount>; readonly empty: number; readonly fired: number }

/** A mount is fired once the chat shows a `Skill` tool call naming it. */
export function rail(attachments: ReadonlyArray<SkillName>, entries: ReadonlyArray<{ readonly row: ChatRow }>): Rail {
  const called = new Set<unknown>()
  for (const { row } of entries)
    if (row._tag === 'tool' && row.name === 'Skill' && typeof row.input === 'object' && row.input !== null) called.add((row.input as { skill?: unknown }).skill)
  const mounts = attachments.map((skill) => ({ skill, fired: called.has(skill) }))
  return { mounts, empty: MAX_ATTACHMENTS - mounts.length, fired: mounts.filter((m) => m.fired).length }
}
