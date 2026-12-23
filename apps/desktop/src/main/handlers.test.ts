import { builtins } from '@loadout/core/builtins'
import { RowId, WorkspaceId, type BuildItem, type Command, type Envelope } from '@loadout/core/ipc'
import { BranchName, type Build, Loadout, RepoPath, type SessionCatalogSource, SkillName } from '@loadout/core/schema'
import { Catalog } from '@loadout/engine/catalog'
import { CombatRecord } from '@loadout/engine/record'
import { Sessions, type Sdk } from '@loadout/engine/sessions'
import { Store } from '@loadout/engine/store'
import { git, tempRepo, worktreeList } from '@loadout/engine/fixtures/repo'
import { Worktrees } from '@loadout/engine/worktrees'
import { Effect, Layer, ManagedRuntime, Schema } from 'effect'
import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { dispatch, type Services } from './handlers.js'
import { type Shell, Terminals } from './terminals.js'

const source: SessionCatalogSource = {
  models: [{ value: 'opus' }, { value: 'haiku' }, { value: 'fable' }, { value: 'sonnet' }],
  /** Listed, so in the catalog, but not in the model's skill listing, so not mountable. */
  commands: [{ name: 'docs' }],
  skillListing: ['code-review', 'security-review', 'simplify', 'run', 'artifact-design', 'dataviz'].map((name) => ({ name })),
  mcpServers: [{ name: 'codegraph' }, { name: 'paper' }],
}

/** These commands never open a session. */
const noSessions: Sdk = {
  prompts: async () => [],
  before: async () => null,
  fork: async () => {
    throw new Error('no session in these tests')
  },
  query: () => {
    throw new Error('no session in these tests')
  },
}

const runtimes: Array<ManagedRuntime.ManagedRuntime<Services, unknown>> = []
afterEach(async () => {
  await Promise.all(runtimes.splice(0).map((r) => r.dispose()))
})

/** Main as the app builds it, over a temporary root, a fixed catalog, pull requests that are never found, and shells that only record whether they were killed. */
function main() {
  const root = mkdtempSync(join(tmpdir(), 'loadout-main-'))
  const shells: Array<{ cwd: string; killed: boolean }> = []
  const spawn = (cwd: string): Shell => {
    const shell = { cwd, killed: false }
    shells.push(shell)
    return { write: () => {}, resize: () => {}, kill: () => void (shell.killed = true), onData: () => {}, onExit: () => {} }
  }
  const services = Layer.mergeAll(
    CombatRecord.layerWith(() => Effect.succeed(undefined)),
    Worktrees.layer(root),
    Catalog.layerTest(root, source),
    Terminals.layer(spawn),
  )
  const runtime = ManagedRuntime.make(Sessions.layerTest(root, noSessions).pipe(Layer.provideMerge(services), Layer.provideMerge(Store.layer(root))))
  runtimes.push(runtime)
  /** As IPC delivers it: a plain object, decoded by `dispatch`. */
  const invoke = (command: Command): Promise<Envelope> => runtime.runPromise(dispatch(structuredClone(command)))
  const run = <A>(effect: Effect.Effect<A, unknown, Services>) => runtime.runPromise(effect)
  const files = () => readdirSync(join(root, 'classes'))
  const file = (id: string) => JSON.parse(readFileSync(join(root, 'classes', `${id}.json`), 'utf8')) as Loadout
  const buildFiles = () => readdirSync(join(root, 'builds'))
  const buildFile = (id: string) => JSON.parse(readFileSync(join(root, 'builds', `${id}.json`), 'utf8')) as Build
  return { invoke, run, files, file, buildFiles, buildFile, shells }
}

const failed = (envelope: Envelope) => (envelope.ok ? null : envelope.error)
const feature = builtins.find((c) => c.id === 'feature')!
const bugHunt = builtins.find((c) => c.id === 'bug-hunt')!
const mine = Schema.decodeUnknownSync(Loadout)({ ...bugHunt, id: 'my-hunt', name: 'My hunt', source: 'user' })

/** A deploy of `loadout` on record, as a deploy writes it. */
const deployed = (loadout: Loadout, id: string) =>
  Effect.flatMap(Store, (s) =>
    s.insertWorkspace({
      id: WorkspaceId.make(id),
      repo: RepoPath.make('/repo'),
      branch: BranchName.make(`loadout/${id}`),
      worktree: `/worktrees/${id}`,
      loadout,
      sessionId: '00000000-0000-4000-8000-000000000001',
      state: { _tag: 'idle' },
      createdAt: 1,
    }),
  )

describe('classes.save and classes.delete in main', () => {
  it('refuse a built-in class, renamed or deleted, whatever source the renderer claims for it', async () => {
    const { invoke, files } = main()
    for (const loadout of [{ ...feature, name: 'Renamed' }, { ...feature, name: 'Renamed', source: 'user' as const }]) {
      expect(failed(await invoke({ _tag: 'classes.save', loadout }))).toMatchObject({ _tag: 'failed', error: 'ReadOnlyClass' })
    }
    expect(failed(await invoke({ _tag: 'classes.delete', id: feature.id }))).toMatchObject({ _tag: 'failed', error: 'ReadOnlyClass' })
    expect(files()).toEqual([])
    const list = await invoke({ _tag: 'classes.list' })
    expect(list.ok && (list.value as ReadonlyArray<{ loadout: Loadout }>).find((c) => c.loadout.id === 'feature')?.loadout.name).toBe('Feature')
  })

  it('refuse an empty name and a name another class uses, with the parse rule as the reason, and write nothing', async () => {
    const { invoke, file } = main()
    expect((await invoke({ _tag: 'classes.save', loadout: mine })).ok).toBe(true)
    expect((await invoke({ _tag: 'classes.save', loadout: { ...mine, id: 'night', name: 'Night shift' } as Loadout })).ok).toBe(true)
    const rename = (name: string) => invoke({ _tag: 'classes.save', loadout: { ...mine, name } })
    expect(failed(await rename(''))).toEqual({ _tag: 'refused', message: 'A class needs a name' })
    expect(failed(await rename('   '))).toEqual({ _tag: 'refused', message: 'A class needs a name' })
    expect(failed(await rename('feature'))).toEqual({ _tag: 'refused', message: 'Another class is already named Feature' })
    expect(failed(await rename('NIGHT SHIFT'))).toEqual({ _tag: 'refused', message: 'Another class is already named Night shift' })
    expect(file('my-hunt').name).toBe('My hunt')
  })

  it('rename keeps the id and the file, so the class keeps its deploys in the record', async () => {
    const { invoke, run, files, file } = main()
    await invoke({ _tag: 'classes.save', loadout: mine })
    await run(deployed(mine, 'w1'))
    expect(await invoke({ _tag: 'record.forClass', id: mine.id })).toMatchObject({ ok: true, value: { deploys: 1 } })

    expect((await invoke({ _tag: 'classes.save', loadout: { ...mine, name: 'Night shift' } })).ok).toBe(true)
    expect(files()).toEqual(['my-hunt.json'])
    expect(file('my-hunt')).toEqual({ ...mine, name: 'Night shift' })
    const list = await invoke({ _tag: 'classes.list' })
    const listed = list.ok ? (list.value as ReadonlyArray<{ loadout: Loadout }>).map((c) => [c.loadout.id, c.loadout.name]) : []
    expect(listed).toContainEqual(['my-hunt', 'Night shift'])
    expect(listed.map(([, name]) => name)).not.toContain('My hunt')
    expect(await invoke({ _tag: 'record.forClass', id: mine.id })).toMatchObject({ ok: true, value: { deploys: 1 } })
  })

  it('create makes a class from nothing that saves through the parse and lists as the user’s, under the next free id and name', async () => {
    const { invoke, run, file } = main()
    const first = await invoke({ _tag: 'classes.create' })
    expect(first).toMatchObject({ ok: true, value: { id: 'custom-1', name: 'Custom 1', source: 'user' } })
    const made = (first as { value: Loadout }).value
    expect(made).toMatchObject({ primary: { model: 'opus', effort: 'high', attachments: [] }, secondary1: null, secondary2: null, melee: null })
    expect((await invoke({ _tag: 'classes.save', loadout: made })).ok).toBe(true)
    expect(file('custom-1')).toEqual(made)
    const list = await invoke({ _tag: 'classes.list' })
    const listed = list.ok ? (list.value as ReadonlyArray<{ loadout: Loadout; problem: string | null }>).find((c) => c.loadout.id === 'custom-1') : undefined
    expect(listed).toEqual({ loadout: made, problem: null })

    // A deleted class's id stays taken, so a new class never opens showing its deploys.
    await run(deployed(made, 'w1'))
    await invoke({ _tag: 'classes.delete', id: made.id })
    expect(await invoke({ _tag: 'classes.create' })).toMatchObject({ ok: true, value: { id: 'custom-2', name: 'Custom 1' } })
  })

  it('delete removes the file and keeps its deploys on record, and a later copy never takes its id', async () => {
    const { invoke, run, files } = main()
    const copy = await invoke({ _tag: 'classes.duplicate', id: bugHunt.id })
    expect(copy).toMatchObject({ ok: true, value: { id: 'bug-hunt-2', name: 'Bug hunt 2' } })
    const first = (copy as { value: Loadout }).value
    await invoke({ _tag: 'classes.save', loadout: first })
    await run(deployed(first, 'w1'))

    expect((await invoke({ _tag: 'classes.delete', id: first.id })).ok).toBe(true)
    expect(files()).toEqual([])
    const list = await invoke({ _tag: 'classes.list' })
    expect(list.ok && (list.value as ReadonlyArray<{ loadout: Loadout }>).map((c) => c.loadout.id)).not.toContain('bug-hunt-2')
    expect(await invoke({ _tag: 'record.forClass', id: first.id })).toMatchObject({ ok: true, value: { deploys: 1 } })

    // The name is free again. The id is not, or the new copy would open showing the deleted class's deploy.
    const next = await invoke({ _tag: 'classes.duplicate', id: bugHunt.id })
    expect(next).toMatchObject({ ok: true, value: { id: 'bug-hunt-3', name: 'Bug hunt 2' } })
    expect(await invoke({ _tag: 'record.forClass', id: (next as { value: Loadout }).value.id })).toMatchObject({ ok: true, value: { deploys: 0 } })
  })
})

describe('every slot the loadouts screen edits, through classes.save', () => {
  /** A class made from nothing and saved, as C on the loadouts screen makes it. */
  async function made() {
    const m = main()
    const created = (await m.invoke({ _tag: 'classes.create' })) as { value: Loadout }
    expect((await m.invoke({ _tag: 'classes.save', loadout: created.value })).ok).toBe(true)
    return { ...m, base: created.value }
  }

  const edits: ReadonlyArray<readonly [string, (l: Loadout) => Loadout]> = [
    ['primary', (l) => ({ ...l, primary: { model: 'haiku' as never, effort: 'low', attachments: ['dataviz' as never] } })],
    ['secondary1', (l) => ({ ...l, secondary1: { model: 'haiku' as never, effort: 'low', count: 3 } })],
    ['secondary2', (l) => ({ ...l, secondary2: { model: 'fable' as never, effort: 'medium', count: 1 } })],
    ['melee', (l) => ({ ...l, melee: 'sonnet' as never })],
    ['tactical', (l) => ({ ...l, tactical: 'codegraph' as never })],
    ['lethal', (l) => ({ ...l, lethal: 'paper' as never })],
    ['ammo', (l) => ({ ...l, ammo: { dollars: 0.5, turns: 3, minutes: 2.5 } })],
    ['operator', (l) => ({ ...l, operator: { pack: 'poteto-mode', permissions: 'acceptEdits' } })],
  ]

  it('each edited field round-trips: written as sent, listed with no problem, and parsed back to the same class', async () => {
    const { invoke, file, base } = await made()
    let loadout = base
    for (const [slot, edit] of edits) {
      loadout = edit(loadout)
      expect([slot, (await invoke({ _tag: 'classes.save', loadout })).ok]).toEqual([slot, true])
      expect([slot, file(base.id)]).toEqual([slot, loadout])
      const list = await invoke({ _tag: 'classes.list' })
      const listed = list.ok ? (list.value as ReadonlyArray<{ loadout: Loadout; problem: string | null }>).find((c) => c.loadout.id === base.id) : undefined
      expect([slot, listed]).toEqual([slot, { loadout, problem: null }])
    }
    // And back to empty, each optional slot cleared.
    const cleared = { ...loadout, secondary1: null, secondary2: null, melee: null, tactical: null, lethal: null, ammo: { dollars: null, turns: null, minutes: null } }
    expect((await invoke({ _tag: 'classes.save', loadout: cleared })).ok).toBe(true)
    expect(file(base.id)).toEqual(cleared)
  })

  it('a value that breaks a rule is refused with the rule as the reason, and the file keeps the last good class', async () => {
    const { invoke, file, base } = await made()
    const refused = async (loadout: unknown) => failed(await invoke({ _tag: 'classes.save', loadout } as Command))
    expect(await refused({ ...base, melee: 'gpt' })).toEqual({ _tag: 'refused', message: 'Model gpt is not in the catalog' })
    expect(await refused({ ...base, secondary1: { model: 'nope', effort: 'low', count: 1 } })).toEqual({ _tag: 'refused', message: 'Model nope is not in the catalog' })
    expect(await refused({ ...base, melee: base.primary.model })).toEqual({
      _tag: 'refused',
      message: "The melee fallback opus is the primary weapon's model. Pick another, or none",
    })
    expect(await refused({ ...base, tactical: 'supabase' })).toEqual({ _tag: 'refused', message: 'MCP server supabase is not in the catalog' })
    // A limit of zero, a part turn, and a count of zero fail the class's shape, which the command decodes first.
    expect(await refused({ ...base, ammo: { ...base.ammo, dollars: 0 } })).toEqual({
      _tag: 'invalid',
      message: 'Expected a value greater than 0\n  at ["loadout"]["ammo"]["dollars"]',
    })
    expect(await refused({ ...base, ammo: { ...base.ammo, turns: 1.5 } })).toEqual({ _tag: 'invalid', message: 'Expected an integer\n  at ["loadout"]["ammo"]["turns"]' })
    expect(await refused({ ...base, secondary2: { model: 'haiku', effort: 'low', count: 0 } })).toEqual({
      _tag: 'invalid',
      message: 'Expected a value greater than or equal to 1\n  at ["loadout"]["secondary2"]["count"]',
    })
    expect(file(base.id)).toEqual(base)
  })
})

describe('builds in main', () => {
  const mounts = ['code-review', 'simplify'].map((s) => SkillName.make(s))
  const create = (invoke: (c: Command) => Promise<Envelope>, attachments = mounts) => invoke({ _tag: 'builds.create', attachments })
  const listed = async (invoke: (c: Command) => Promise<Envelope>) => {
    const list = await invoke({ _tag: 'builds.list' })
    return list.ok ? (list.value as ReadonlyArray<BuildItem>) : null
  }

  it('create saves the mounts as Build 1, then Build 2, each listed with no problem and written as a file', async () => {
    const { invoke, buildFiles, buildFile } = main()
    expect(await listed(invoke)).toEqual([])
    const first = await create(invoke)
    expect(first).toEqual({ ok: true, value: { id: 'build-1', name: 'Build 1', attachments: mounts } })
    expect(await create(invoke, [])).toEqual({ ok: true, value: { id: 'build-2', name: 'Build 2', attachments: [] } })
    expect(buildFiles()).toEqual(['build-1.json', 'build-2.json'])
    expect(buildFile('build-1')).toEqual({ id: 'build-1', name: 'Build 1', attachments: mounts })
    expect(await listed(invoke)).toEqual([
      { build: { id: 'build-1', name: 'Build 1', attachments: mounts }, problem: null },
      { build: { id: 'build-2', name: 'Build 2', attachments: [] }, problem: null },
    ])
  })

  it('save renames under the same id, and changes the mounts', async () => {
    const { invoke, buildFiles, buildFile } = main()
    const made = ((await create(invoke)) as { value: Build }).value
    const renamed = { ...made, name: 'Reviewer', attachments: ['run'] } as unknown as Build
    expect(await invoke({ _tag: 'builds.save', build: renamed })).toEqual({ ok: true, value: null })
    expect(buildFiles()).toEqual(['build-1.json'])
    expect(buildFile('build-1')).toEqual(renamed)
    expect(await listed(invoke)).toEqual([{ build: renamed, problem: null }])
  })

  it('refuses an empty or taken name, too many skills, and a skill it cannot mount, with the rule as the reason, and writes nothing', async () => {
    const { invoke, buildFiles, buildFile } = main()
    const made = ((await create(invoke)) as { value: Build }).value
    await invoke({ _tag: 'builds.save', build: { ...made, id: 'night', name: 'Night shift' } as Build })
    const refused = async (build: object) => failed(await invoke({ _tag: 'builds.save', build: { ...made, ...build } } as Command))
    const rejected = (message: string) => ({ _tag: 'refused', message })
    expect(await refused({ name: '  ' })).toEqual(rejected('A build needs a name'))
    expect(await refused({ name: 'NIGHT SHIFT ' })).toEqual(rejected('Another build is already named Night shift'))
    expect(await refused({ attachments: Array.from({ length: 11 }, () => 'run') })).toEqual(rejected('11 skills mounted, the limit is 10'))
    expect(await refused({ attachments: ['docs'] })).toEqual(rejected('Skill docs is not mountable'))
    expect(await refused({ attachments: ['nope'] })).toEqual(rejected('Skill nope is not in the catalog'))
    // A new build is held to the same rules.
    expect(failed(await create(invoke, [SkillName.make('docs')]))).toEqual(rejected('Skill docs is not mountable'))
    expect(buildFiles()).toEqual(['build-1.json', 'night.json'])
    expect(buildFile('build-1')).toEqual(made)
  })

  it('delete removes the file, a second delete changes nothing, and the id is free again', async () => {
    const { invoke, buildFiles } = main()
    const made = ((await create(invoke)) as { value: Build }).value
    expect(await invoke({ _tag: 'builds.delete', id: made.id })).toEqual({ ok: true, value: null })
    expect(await invoke({ _tag: 'builds.delete', id: made.id })).toEqual({ ok: true, value: null })
    expect(buildFiles()).toEqual([])
    expect(await listed(invoke)).toEqual([])
    // No record holds a build's id, so a new build may take it.
    expect(await create(invoke)).toMatchObject({ ok: true, value: { id: 'build-1', name: 'Build 1' } })
  })

  it('equips on a class of any model through classes.save, which keeps the mounts after the build is deleted', async () => {
    const { invoke, file } = main()
    const made = ((await create(invoke)) as { value: Build }).value
    const custom = ((await invoke({ _tag: 'classes.create' })) as { value: Loadout }).value
    for (const model of ['opus', 'haiku']) {
      const loadout = { ...custom, primary: { model, effort: 'low', attachments: made.attachments } } as Loadout
      expect([model, (await invoke({ _tag: 'classes.save', loadout })).ok]).toEqual([model, true])
      expect(file(custom.id).primary).toEqual({ model, effort: 'low', attachments: mounts })
    }
    await invoke({ _tag: 'builds.delete', id: made.id })
    expect(file(custom.id).primary.attachments).toEqual(mounts)
  })
})

describe('workspaces.archive in main', () => {
  it('refuses a worktree with uncommitted changes as DirtyWorktree, and removes it when told to discard them, killing its shell then', async () => {
    const { invoke, run, shells } = main()
    const repo = tempRepo()
    const worktree = `${repo}-wt`
    git(repo, 'worktree', 'add', '-q', '-b', 'loadout/dirty', worktree)
    writeFileSync(join(worktree, 'README.md'), 'edited\n')
    await run(
      Effect.flatMap(Store, (s) =>
        s.insertWorkspace({
          id: WorkspaceId.make('dirty'),
          repo,
          branch: BranchName.make('loadout/dirty'),
          worktree,
          loadout: feature,
          sessionId: '00000000-0000-4000-8000-000000000002',
          state: { _tag: 'idle' },
          createdAt: 1,
        }),
      ),
    )
    const archive = (confirmDirty: boolean) => invoke({ _tag: 'workspaces.archive', workspaceId: WorkspaceId.make('dirty'), confirmDirty })
    const state = async () => ((await invoke({ _tag: 'workspaces.list' })) as { value: Array<{ state: string }> }).value[0]?.state

    await run(Effect.flatMap(Terminals, (t) => Effect.sync(() => t.attach(WorkspaceId.make('dirty'), worktree, { cols: 80, rows: 24 }, () => {}))))
    expect(shells).toEqual([{ cwd: worktree, killed: false }])

    expect(failed(await archive(false))).toMatchObject({ _tag: 'failed', error: 'DirtyWorktree' })
    expect(await state()).toBe('idle')
    expect(shells).toEqual([{ cwd: worktree, killed: false }])
    expect(await archive(true)).toEqual({ ok: true, value: null })
    expect(await state()).toBe('archived')
    expect(shells).toEqual([{ cwd: worktree, killed: true }])
    expect(worktreeList(repo)).toEqual([repo])
    expect(git(repo, 'branch', '--list', 'loadout/dirty').trim()).toBe('loadout/dirty')
  })
})

describe('checkpoint commands in main', () => {
  it('fail as NoCheckpoint for a message with none and NothingToUndo with no rollback, so the chat can say which', async () => {
    const { invoke, run } = main()
    await run(deployed(bugHunt, 'w1'))
    const workspaceId = WorkspaceId.make('w1')
    const rowId = RowId.make('user:unknown')
    expect(failed(await invoke({ _tag: 'session.rollback', workspaceId, rowId }))).toMatchObject({ _tag: 'failed', error: 'NoCheckpoint' })
    expect(failed(await invoke({ _tag: 'session.undoRollback', workspaceId }))).toMatchObject({ _tag: 'failed', error: 'NothingToUndo' })
    const fork = { _tag: 'workspaces.fork', workspaceId, rowId, newWorkspaceId: WorkspaceId.make('w2') } as const
    expect(failed(await invoke(fork))).toMatchObject({ _tag: 'failed', error: 'NoCheckpoint' })
    expect(((await invoke({ _tag: 'workspaces.list' })) as { value: Array<{ id: string }> }).value.map((w) => w.id)).toEqual(['w1'])
  })
})
