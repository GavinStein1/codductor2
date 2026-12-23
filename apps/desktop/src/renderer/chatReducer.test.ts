import { PermissionRequestId, RowId, WorkspaceId, type ChatRow, type WorkspaceEvent } from '@loadout/core/ipc'
import { describe, expect, it } from 'vitest'
import { composerHint, initial, sentBriefing, update, type Model, type Msg } from './chatReducer.js'

const w1 = WorkspaceId.make('w1')
const w2 = WorkspaceId.make('w2')
const id = (s: string) => RowId.make(s)

const event = (e: WorkspaceEvent, at = 0, workspaceId = w1): Msg => ({ _tag: 'event', workspaceId, event: e, at })
const run = (msgs: ReadonlyArray<Msg>, from: Model = update(initial, { _tag: 'opened', workspaceId: w1 })) => msgs.reduce(update, from)
const rows = (m: Model) => m.entries.map((e) => e.row)

const user: ChatRow = { _tag: 'user', id: id('u1'), text: 'Fix the streak.', checkpoint: false }
const text = (t: string, done: boolean): ChatRow => ({ _tag: 'assistant-text', id: id('a1'), text: t, done })
const tool = (done: boolean): ChatRow => ({ _tag: 'tool', id: id('t1'), name: 'Edit', input: { file_path: 'streak.ts' }, done })
const requestId = PermissionRequestId.make('t1')
const ask: ChatRow = { _tag: 'permission', id: id('permission:t1'), requestId, toolName: 'Edit', input: { file_path: 'streak.ts' }, answer: null }

describe('chat update', () => {
  it('appends rows in arrival order', () => {
    const m = run([event({ _tag: 'row-appended', row: user }), event({ _tag: 'row-appended', row: tool(false) }), event({ _tag: 'row-appended', row: text('', false) })])
    expect(rows(m).map((r) => r.id)).toEqual(['u1', 't1', 'a1'])
  })

  it('row-updated replaces the row where it stands', () => {
    const m = run([
      event({ _tag: 'row-appended', row: text('', false) }),
      event({ _tag: 'row-appended', row: tool(false) }),
      event({ _tag: 'row-updated', row: text('The streak', false) }),
      event({ _tag: 'row-updated', row: text('The streak job compares UTC dates.', true) }),
    ])
    expect(rows(m)).toEqual([text('The streak job compares UTC dates.', true), tool(false)])
  })

  it('records when a tool finished, once', () => {
    const m = run([event({ _tag: 'row-appended', row: tool(false) }, 1000), event({ _tag: 'row-updated', row: tool(true) }, 2200), event({ _tag: 'row-updated', row: tool(true) }, 9000)])
    expect(m.entries[0]).toMatchObject({ at: 1000, doneAt: 2200 })
  })

  it('shows a permission ask, then its answer, and tracks needs-you until then', () => {
    const asked = run([
      event({ _tag: 'state-changed', state: 'running' }),
      event({ _tag: 'state-changed', state: 'needs-you' }),
      event({ _tag: 'permission-asked', requestId, toolName: 'Edit', input: { file_path: 'streak.ts' } }),
      event({ _tag: 'row-appended', row: ask }),
    ])
    expect(asked.state).toBe('needs-you')
    expect(rows(asked)).toEqual([ask])
    const answered = run([event({ _tag: 'row-updated', row: { ...ask, answer: 'allow' } }), event({ _tag: 'state-changed', state: 'running' })], asked)
    expect(answered.state).toBe('running')
    expect(rows(answered)).toEqual([{ ...ask, answer: 'allow' }])
  })

  it('stopped sets the state and its reason and shows the stop row', () => {
    const row: ChatRow = { _tag: 'stopped', id: id('stopped:1'), reason: 'max-turns' }
    const m = run([event({ _tag: 'state-changed', state: 'running' }), event({ _tag: 'row-appended', row }), event({ _tag: 'stopped', reason: 'max-turns' })])
    expect(m.state).toBe('stopped')
    expect(m.stopReason).toBe('max-turns')
    expect(rows(m)).toEqual([row])
  })

  it('a stopped workspace that continues keeps its rows and appends the new turn after the stop', () => {
    const stop: ChatRow = { _tag: 'stopped', id: id('stopped:1'), reason: 'max-budget' }
    const again: ChatRow = { _tag: 'user', id: id('u2'), text: 'Go on.', checkpoint: true }
    const stopped = run([
      event({ _tag: 'row-appended', row: user }),
      event({ _tag: 'state-changed', state: 'stopped' }),
      event({ _tag: 'row-appended', row: stop }),
      event({ _tag: 'stopped', reason: 'max-budget' }),
    ])
    const continued = run([event({ _tag: 'state-changed', state: 'running' }), event({ _tag: 'row-appended', row: again })], stopped)
    expect(continued.state).toBe('running')
    expect(continued.stopReason).toBeNull()
    expect(rows(continued)).toEqual([user, stop, again])
  })

  it('the composer hint says a send continues a stopped workspace, and with a fresh allowance after a limit', () => {
    expect(composerHint('stopped', 'max-budget')).toBe('Stopped at the dollar limit. Send to continue with a fresh allowance')
    expect(composerHint('stopped', 'max-turns')).toBe('Stopped at the turn limit. Send to continue with a fresh allowance')
    expect(composerHint('stopped', 'time')).toBe('Stopped at the time limit. Send to continue with a fresh allowance')
    for (const reason of ['interrupted', 'error', 'success'] as const) expect(composerHint('stopped', reason)).toBe('Stopped. Send to continue')
    expect(composerHint('stopped', null)).toBe('Stopped. Send to continue')
    expect(composerHint('idle', null)).toBe('Reply, or type / for commands')
  })

  it('ignores an event for another workspace', () => {
    const before = run([event({ _tag: 'row-appended', row: user })])
    const after = run([event({ _tag: 'row-appended', row: tool(false) }, 0, w2), event({ _tag: 'state-changed', state: 'running' }, 0, w2)], before)
    expect(after).toBe(before)
  })

  it('opening another workspace starts its chat empty, so its replay does not double rows', () => {
    const m = run([event({ _tag: 'row-appended', row: user }), { _tag: 'opened', workspaceId: w2 }, event({ _tag: 'row-appended', row: user }, 0, w2)])
    expect(m.workspaceId).toBe(w2)
    expect(rows(m)).toEqual([user])
  })

  it('a deploy shows its briefing first, and main\'s first user row takes its place', () => {
    const deployed = update(initial, { _tag: 'opened', workspaceId: w1, briefing: 'Fix the streak.' })
    expect(rows(deployed)).toEqual([{ _tag: 'user', id: sentBriefing, text: 'Fix the streak.', checkpoint: false }])
    const sent = { ...user, text: '/pstack:poteto-mode Fix the streak.' }
    const m = run([event({ _tag: 'state-changed', state: 'running' }), event({ _tag: 'row-appended', row: sent }), event({ _tag: 'row-appended', row: tool(false) })], deployed)
    expect(rows(m)).toEqual([sent, tool(false)])
    expect(run([event({ _tag: 'row-updated', row: tool(true) })], m).entries.map((e) => e.row.id)).toEqual(['u1', 't1'])
  })

  it('a failed command shows its error until the next state change', () => {
    const failed = run([{ _tag: 'failed', workspaceId: w1, message: 'IllegalTransition' }])
    expect(failed.error).toBe('IllegalTransition')
    expect(run([event({ _tag: 'state-changed', state: 'idle' })], failed).error).toBeNull()
  })

  it('chat-reset shows exactly its rows, in their order, and a kept tool keeps its duration', () => {
    const again: ChatRow = { _tag: 'user', id: id('u2'), text: 'Go on.', checkpoint: true }
    const before = run([
      event({ _tag: 'row-appended', row: user }, 0),
      event({ _tag: 'row-appended', row: tool(false) }, 1000),
      event({ _tag: 'row-updated', row: tool(true) }, 2200),
      event({ _tag: 'row-appended', row: again }, 3000),
      event({ _tag: 'row-appended', row: text('Done.', true) }, 3100),
    ])
    const rolled = run([event({ _tag: 'chat-reset', rows: [user, tool(true)] }, 9000)], before)
    expect(rows(rolled)).toEqual([user, tool(true)])
    expect(rolled.entries[1]).toMatchObject({ at: 1000, doneAt: 2200 })
    // Undo brings the dropped rows back, and a later update finds each in its place.
    const undone = run([event({ _tag: 'chat-reset', rows: rows(before) }, 9500), event({ _tag: 'row-updated', row: text('Done, and tested.', true) }, 9600)], rolled)
    expect(rows(undone)).toEqual([user, tool(true), again, text('Done, and tested.', true)])
  })

  it('undo-changed says whether the last rollback can be undone, and opening another workspace forgets it', () => {
    const offered = run([event({ _tag: 'undo-changed', undoable: true })])
    expect(offered.undoable).toBe(true)
    expect(run([event({ _tag: 'undo-changed', undoable: false })], offered).undoable).toBe(false)
    expect(run([{ _tag: 'opened', workspaceId: w2 }], offered).undoable).toBe(false)
  })
})
