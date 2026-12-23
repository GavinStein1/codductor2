import { RowId, WorkspaceId, type ChatRow, type WorkspaceEvent } from '@loadout/core/ipc'
import { SkillName } from '@loadout/core/schema'
import { describe, expect, it } from 'vitest'
import { initial, update, type Msg } from '../chatReducer.js'
import { meters, money, rail, totalLabel, unpricedNote, type Ammo } from './equippedModel.js'

const ammo = (costUsd: number, turns: number, elapsedMs: number, totalCostUsd = costUsd, totalTurns = turns, unpricedStops = 0): Ammo => ({
  _tag: 'ammo-updated',
  costUsd,
  turns,
  elapsedMs,
  totalCostUsd,
  totalTurns,
  unpricedStops,
})
const limits = { dollars: 12, turns: 80, minutes: 45 }

describe('meters', () => {
  it('reads zero of each limit before the first result', () => {
    expect(meters(limits, null)).toEqual([
      { name: 'cost', label: '$0.00 / $12', percent: 0 },
      { name: 'turns', label: '0 / 80', percent: 0 },
      { name: 'time', label: '0 / 45 MIN', percent: 0 },
    ])
  })

  it('under the limit', () => {
    expect(meters(limits, ammo(2.1, 21, 9 * 60_000))).toEqual([
      { name: 'cost', label: '$2.10 / $12', percent: 17.5 },
      { name: 'turns', label: '21 / 80', percent: 26.25 },
      { name: 'time', label: '9 / 45 MIN', percent: 20 },
    ])
  })

  it('at the limit', () => {
    expect(meters({ dollars: 0.5, turns: 3, minutes: 1 }, ammo(0.5, 3, 60_000)).map((m) => [m.label, m.percent])).toEqual([
      ['$0.50 / $0.50', 100],
      ['3 / 3', 100],
      ['1 / 1 MIN', 100],
    ])
  })

  it('over the limit clamps the bar at 100 and keeps the real amount in the label', () => {
    expect(meters({ dollars: 0.5, turns: 3, minutes: 1 }, ammo(0.5731, 4, 63_000)).map((m) => [m.label, m.percent])).toEqual([
      ['$0.57 / $0.50', 100],
      ['4 / 3', 100],
      ['1.1 / 1 MIN', 100],
    ])
  })

  it('a continued workspace measures its fresh allowance, while the total keeps the earlier spend', () => {
    const continued = ammo(0.12, 2, 30_000, 0.62, 9)
    expect(meters({ dollars: 0.5, turns: 3, minutes: 1 }, continued).map((m) => [m.label, m.percent])).toEqual([
      ['$0.12 / $0.50', 24],
      ['2 / 3', (2 / 3) * 100],
      ['0.5 / 1 MIN', 50],
    ])
    expect(totalLabel(continued)).toBe('Total $0.62 · 9 turns')
    expect(totalLabel(null)).toBe('Total $0.00 · 0 turns')
  })

  it('a stopped Haiku turn under a cent reads as its spend, not $0.00', () => {
    // The spend of the live check's Stop mid-reply.
    expect(meters({ dollars: null, turns: null, minutes: null }, ammo(0.00226493, 2, 3207))[0]).toEqual({ name: 'cost', label: '$0.0023', percent: null })
    expect(meters({ dollars: 0.0001, turns: null, minutes: null }, ammo(0.00213153, 1, 0))[0]!.label).toBe('$0.0021 / $0.0001')
    expect([0, 0.004, 0.0123, 1.5].map(money)).toEqual(['$0.00', '$0.004', '$0.01', '$1.50'])
  })

  it('a stop that cut an unpriced request marks the total as a lower bound and says why', () => {
    expect(totalLabel(ammo(0, 2, 0, 0.0021, 4, 1))).toBe('Total ≥ $0.0021 · 4 turns')
    expect(unpricedNote(ammo(0, 2, 0, 0.0021, 4, 1))).toBe('A stop cut a request before Claude answered. The SDK reports no cost for such a request.')
    expect(unpricedNote(ammo(0, 2, 0, 0.0021, 4, 2))).toMatch(/^2 stops cut/)
    expect(unpricedNote(ammo(0.1, 2, 0))).toBeNull()
  })

  it('no limit shows the amount used with nothing to fill against', () => {
    expect(meters({ dollars: null, turns: null, minutes: null }, ammo(0.31, 7, 90_000))).toEqual([
      { name: 'cost', label: '$0.31', percent: null },
      { name: 'turns', label: '7', percent: null },
      { name: 'time', label: '1.5 MIN', percent: null },
    ])
  })
})

describe('rail', () => {
  const mounts = ['code-review', 'security-review', 'simplify', 'run'].map((s) => SkillName.make(s))
  const tool = (id: string, name: string, input: unknown): { row: ChatRow } => ({ row: { _tag: 'tool', id: RowId.make(id), name, input, done: true } })

  it('nothing fired before the first skill call, with empty slots to ten', () => {
    expect(rail(mounts, [])).toEqual({ mounts: mounts.map((skill) => ({ skill, fired: false })), empty: 6, fired: 0 })
  })

  it('fires a mount when the stream shows a Skill call naming it, once however often it is called', () => {
    const r = rail(mounts, [
      tool('t1', 'Read', { file_path: 'streak.ts' }),
      tool('t2', 'Skill', { skill: 'simplify' }),
      tool('t3', 'Skill', { skill: 'pstack:poteto-mode' }),
      tool('t4', 'Bash', { skill: 'run', command: 'ls' }),
      tool('t5', 'Skill', { skill: 'simplify' }),
      tool('t6', 'Skill', { skill: 'code-review' }),
    ])
    expect(r.mounts.filter((m) => m.fired).map((m) => m.skill)).toEqual(['code-review', 'simplify'])
    expect(r.fired).toBe(2)
  })
})

describe('chat update keeps the panel ammo', () => {
  const w1 = WorkspaceId.make('w1')
  const event = (e: WorkspaceEvent, workspaceId = w1): Msg => ({ _tag: 'event', workspaceId, event: e, at: 0 })

  it('holds the latest totals, and a newly opened workspace starts with none', () => {
    const opened = update(initial, { _tag: 'opened', workspaceId: w1 })
    const m = [event(ammo(0.2, 1, 1000)), event(ammo(0.52, 2, 4000))].reduce(update, opened)
    expect(m.ammo).toEqual(ammo(0.52, 2, 4000))
    expect(update(m, { _tag: 'opened', workspaceId: WorkspaceId.make('w2') }).ammo).toBeNull()
  })
})
