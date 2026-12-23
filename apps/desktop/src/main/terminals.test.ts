import { builtins } from '@loadout/core/builtins'
import { type TerminalEvent, WorkspaceId } from '@loadout/core/ipc'
import { BranchName, RepoPath } from '@loadout/core/schema'
import type { SessionState } from '@loadout/engine/machine'
import { Store } from '@loadout/engine/store'
import { Effect, Layer, ManagedRuntime } from 'effect'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { backlogCap, makeTerminals, openTerminal, type Shell, type Spawn, Terminals } from './terminals.js'

/** A spawn that records each shell it starts, which the test drives by hand. */
function fakeSpawn() {
  const shells: Array<{
    cwd: string
    size: { cols: number; rows: number }
    writes: string[]
    resizes: Array<[number, number]>
    killed: boolean
    output(chunk: string): void
    exit(code: number): void
  }> = []
  const spawn: Spawn = (cwd, size) => {
    const data: Array<(chunk: string) => void> = []
    const exits: Array<(code: number) => void> = []
    const record = {
      cwd,
      size,
      writes: [] as string[],
      resizes: [] as Array<[number, number]>,
      killed: false,
      output: (chunk: string) => data.forEach((f) => f(chunk)),
      exit: (code: number) => exits.forEach((f) => f(code)),
    }
    shells.push(record)
    const shell: Shell = {
      write: (d) => record.writes.push(d),
      resize: (cols, rows) => record.resizes.push([cols, rows]),
      kill: () => {
        record.killed = true
        record.exit(129)
      },
      onData: (f) => data.push(f),
      onExit: (f) => exits.push(f),
    }
    return shell
  }
  return { spawn, shells }
}

/** A view's events, as the renderer would receive them. */
function viewer() {
  const events: TerminalEvent[] = []
  const screen = () => events.flatMap((e) => (e._tag === 'data' ? [e.chunk] : [])).join('')
  return { events, screen, onEvent: (e: TerminalEvent) => events.push(e) }
}

const w1 = WorkspaceId.make('w1')
const size = { cols: 80, rows: 24 }

describe('terminals', () => {
  it('the first attach starts a shell in the given folder and streams its output to the viewer', () => {
    const { spawn, shells } = fakeSpawn()
    const terminals = makeTerminals(spawn)
    const view = viewer()
    terminals.attach(w1, '/worktrees/w1', size, view.onEvent)
    expect(shells.map((s) => [s.cwd, s.size])).toEqual([['/worktrees/w1', size]])
    shells[0]!.output('% ')
    shells[0]!.output('pwd\r\n/worktrees/w1\r\n')
    expect(view.screen()).toBe('% pwd\r\n/worktrees/w1\r\n')
  })

  it('a second attach replays what the first viewer saw and starts no shell, and both see what follows', () => {
    const { spawn, shells } = fakeSpawn()
    const terminals = makeTerminals(spawn)
    const first = viewer()
    const handle = terminals.attach(w1, '/worktrees/w1', size, first.onEvent)
    shells[0]!.output('% ls\r\nREADME.md\r\n')
    handle.detach()
    shells[0]!.output('% ')

    const second = viewer()
    terminals.attach(w1, '/worktrees/w1', { cols: 60, rows: 30 }, second.onEvent)
    expect(shells).toHaveLength(1)
    expect(second.screen()).toBe('% ls\r\nREADME.md\r\n% ')
    expect(shells[0]!.resizes).toEqual([[60, 30]])

    const third = viewer()
    terminals.attach(w1, '/worktrees/w1', size, third.onEvent)
    shells[0]!.output('echo hi')
    expect(second.screen().endsWith('echo hi')).toBe(true)
    expect(third.screen().endsWith('echo hi')).toBe(true)
    expect(first.screen()).toBe('% ls\r\nREADME.md\r\n')
  })

  it('keys and resizes from a viewer reach the shell', () => {
    const { spawn, shells } = fakeSpawn()
    const terminals = makeTerminals(spawn)
    const handle = terminals.attach(w1, '/worktrees/w1', size, viewer().onEvent)
    handle.send({ _tag: 'write', data: 'pwd\r' })
    handle.send({ _tag: 'resize', cols: 100, rows: 40 })
    expect(shells[0]!.writes).toEqual(['pwd\r'])
    expect(shells[0]!.resizes).toEqual([[100, 40]])
  })

  it('an exit tells every viewer, and the next attach starts a fresh shell with no backlog', () => {
    const { spawn, shells } = fakeSpawn()
    const terminals = makeTerminals(spawn)
    const a = viewer()
    const b = viewer()
    const stale = terminals.attach(w1, '/worktrees/w1', size, a.onEvent)
    terminals.attach(w1, '/worktrees/w1', size, b.onEvent)
    shells[0]!.output('% exit\r\n')
    shells[0]!.exit(0)
    expect(a.events.at(-1)).toEqual({ _tag: 'exited', exitCode: 0 })
    expect(b.events.at(-1)).toEqual({ _tag: 'exited', exitCode: 0 })

    stale.send({ _tag: 'write', data: 'ignored\r' })
    expect(shells[0]!.writes).toEqual([])

    const c = viewer()
    terminals.attach(w1, '/worktrees/w1', size, c.onEvent)
    expect(shells).toHaveLength(2)
    expect(c.events).toEqual([])
  })

  it('kill ends the workspace’s shell and only that one, and does nothing for a workspace with none', () => {
    const { spawn, shells } = fakeSpawn()
    const terminals = makeTerminals(spawn)
    terminals.kill(WorkspaceId.make('nobody'))
    expect(shells).toEqual([])

    const view = viewer()
    terminals.attach(w1, '/worktrees/w1', size, view.onEvent)
    terminals.attach(WorkspaceId.make('w2'), '/worktrees/w2', size, viewer().onEvent)
    terminals.kill(w1)
    expect(shells.map((s) => s.killed)).toEqual([true, false])
    expect(view.events.at(-1)).toEqual({ _tag: 'exited', exitCode: 129 })
    terminals.kill(w1)

    terminals.attach(w1, '/worktrees/w1', size, viewer().onEvent)
    expect(shells).toHaveLength(3)
    terminals.killAll()
    expect(shells.map((s) => s.killed)).toEqual([true, true, true])
  })

  it('a spawn that throws answers the viewer with failed, and the next attach tries again', () => {
    let fail = true
    const { spawn, shells } = fakeSpawn()
    const terminals = makeTerminals((cwd, s) => {
      if (fail) throw new Error('posix_spawnp failed.')
      return spawn(cwd, s)
    })
    const view = viewer()
    terminals.attach(w1, '/worktrees/w1', size, view.onEvent).send({ _tag: 'write', data: 'x' })
    expect(view.events).toEqual([{ _tag: 'failed', message: 'posix_spawnp failed.' }])
    fail = false
    terminals.attach(w1, '/worktrees/w1', size, viewer().onEvent)
    expect(shells).toHaveLength(1)
  })

  it('keeps at most the cap of output for a later viewer, starting at a line', () => {
    const { spawn, shells } = fakeSpawn()
    const terminals = makeTerminals(spawn)
    terminals.attach(w1, '/worktrees/w1', size, viewer().onEvent)
    const line = (i: number) => `${String(i).padStart(7, '0')} ${'x'.repeat(90)}\r\n`
    for (let i = 0; i < 12_000; i++) shells[0]!.output(line(i))
    const late = viewer()
    terminals.attach(w1, '/worktrees/w1', size, late.onEvent)
    const replay = late.screen()
    expect(replay.length).toBeLessThanOrEqual(backlogCap)
    expect(replay.length).toBeGreaterThan(backlogCap - line(0).length)
    expect(replay.startsWith(line(12_000 - replay.length / line(0).length))).toBe(true)
    expect(replay.endsWith(line(11_999))).toBe(true)
  })
})

describe('openTerminal', () => {
  async function main(state: SessionState, worktree: string) {
    const { spawn, shells } = fakeSpawn()
    const runtime = ManagedRuntime.make(Layer.mergeAll(Store.layerTest, Terminals.layer(spawn)))
    await runtime.runPromise(
      Effect.flatMap(Store, (s) =>
        s.insertWorkspace({
          id: w1,
          repo: RepoPath.make('/repo'),
          branch: BranchName.make('loadout/w1'),
          worktree,
          loadout: builtins[0]!,
          sessionId: '00000000-0000-4000-8000-000000000001',
          state,
          createdAt: 1,
        }),
      ),
    )
    const open = (workspaceId: unknown, s: unknown = size) => {
      const view = viewer()
      return runtime.runPromise(openTerminal(workspaceId, s, view.onEvent)).then(() => view.events)
    }
    return { open, shells, dispose: () => runtime.dispose() }
  }

  it('starts the shell in the workspace’s worktree, which main looks up itself, and closing main kills it', async () => {
    const worktree = mkdtempSync(join(tmpdir(), 'loadout-terminal-'))
    const { open, shells, dispose } = await main({ _tag: 'idle' }, worktree)
    expect(await open('w1')).toEqual([])
    expect(shells.map((s) => s.cwd)).toEqual([worktree])
    await dispose()
    expect(shells[0]!.killed).toBe(true)
  })

  it('answers failed for an unknown, archived, or still creating workspace, a missing worktree, and a bad id or size, and starts nothing', async () => {
    const worktree = mkdtempSync(join(tmpdir(), 'loadout-terminal-'))
    const failure = async (events: Promise<TerminalEvent[]>) => (await events).map((e) => e._tag)
    for (const state of [{ _tag: 'archived' }, { _tag: 'creating' }] as const) {
      const { open, shells, dispose } = await main(state, worktree)
      expect(await failure(open('w1'))).toEqual(['failed'])
      expect(shells).toEqual([])
      await dispose()
    }
    const { open, shells, dispose } = await main({ _tag: 'idle' }, join(worktree, 'gone'))
    expect(await failure(open('w1'))).toEqual(['failed'])
    expect(await failure(open('nobody'))).toEqual(['failed'])
    expect(await failure(open(''))).toEqual(['failed'])
    expect(await failure(open('w1', { cols: 0, rows: 24 }))).toEqual(['failed'])
    expect(shells).toEqual([])
    await dispose()
  })
})
