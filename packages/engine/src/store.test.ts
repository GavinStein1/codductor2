import { builtins } from '@loadout/core/builtins'
import { RowId, WorkspaceId } from '@loadout/core/ipc'
import { BranchName, Build, Loadout, RepoPath } from '@loadout/core/schema'
import { Effect, Layer, Schema } from 'effect'
import { spawn } from 'node:child_process'
import { readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { DatabaseSync } from 'node:sqlite'
import { tempRoot } from './fixtures/repo.js'
import { BuildFileInvalid, ClassFileInvalid, ReadOnlyClass, Store, type Checkpoint, type NewWorkspace } from './store.js'
import { SnapshotId } from './worktrees.js'

const run = <A, E>(effect: Effect.Effect<A, E, Store>, layer: Layer.Layer<Store> = Store.layerTest) =>
  Effect.runPromise(Effect.provide(effect, layer))

const id = WorkspaceId.make('w1')
const workspace: NewWorkspace = {
  id,
  repo: RepoPath.make('/repo'),
  branch: BranchName.make('loadout/w1'),
  worktree: '/root/worktrees/repo/loadout/w1',
  loadout: builtins[0]!,
  sessionId: '00000000-0000-4000-8000-000000000001',
  state: { _tag: 'creating' },
  createdAt: 1,
}
const userClass = Schema.decodeUnknownSync(Loadout)({ ...builtins[0], id: 'my-hunt', name: 'My hunt', source: 'user' })

describe('Store', () => {
  it('a second insert with the same id changes nothing', async () => {
    const rows = await run(
      Effect.gen(function* () {
        const store = yield* Store
        yield* store.insertWorkspace(workspace)
        yield* store.setState(id, { _tag: 'idle' })
        yield* store.insertWorkspace({ ...workspace, sessionId: 'another', state: { _tag: 'creating' } })
        return yield* store.workspaces()
      }),
    )
    expect(rows).toEqual([{ ...workspace, state: { _tag: 'idle' }, resumeAt: null, costUsd: null, turns: null, unpricedStops: 0 }])
  })

  it('keeps the stop reason with the stopped state, and adds up the spend and turns of every result', async () => {
    const row = await run(
      Effect.gen(function* () {
        const store = yield* Store
        yield* store.insertWorkspace(workspace)
        yield* store.recordResult(id, { spentUsd: 0.01, turns: 2, unpriced: false })
        yield* store.recordResult(id, { spentUsd: 0.03, turns: 1, unpriced: false })
        yield* store.setState(id, { _tag: 'stopped', reason: 'max-turns' })
        return yield* store.workspace(id)
      }),
    )
    expect(row).toMatchObject({ state: { _tag: 'stopped', reason: 'max-turns' }, costUsd: 0.04, turns: 3 })
  })

  it("keeps each workspace's chat rows in arrival order, and an updated row keeps its place", async () => {
    const other = WorkspaceId.make('w2')
    const text = (rowId: string, t: string, done: boolean) => ({ _tag: 'assistant-text' as const, id: RowId.make(rowId), text: t, done })
    const [mine, theirs] = await run(
      Effect.gen(function* () {
        const store = yield* Store
        yield* store.insertWorkspace(workspace)
        yield* store.insertWorkspace({ ...workspace, id: other })
        yield* store.saveRow(id, { _tag: 'user', id: RowId.make('u1'), text: 'Fix it.', checkpoint: false })
        yield* store.saveRow(id, text('a1', '', false))
        yield* store.saveRow(other, { _tag: 'user', id: RowId.make('u1'), text: 'Elsewhere.', checkpoint: false })
        yield* store.saveRow(id, { _tag: 'stopped', id: RowId.make('s1'), reason: 'interrupted' })
        yield* store.saveRow(id, text('a1', 'Done.', true))
        return [yield* store.chatRows(id), yield* store.chatRows(other)] as const
      }),
    )
    expect(mine).toEqual([
      { _tag: 'user', id: 'u1', text: 'Fix it.', checkpoint: false },
      text('a1', 'Done.', true),
      { _tag: 'stopped', id: 's1', reason: 'interrupted' },
    ])
    expect(theirs).toEqual([{ _tag: 'user', id: 'u1', text: 'Elsewhere.', checkpoint: false }])
  })

  it('opening an existing database file again keeps its rows', async () => {
    const layer = Store.layer(tempRoot())
    await run(Effect.flatMap(Store, (s) => s.insertWorkspace(workspace)), layer)
    expect(await run(Effect.flatMap(Store, (s) => s.workspace(id)), layer)).toMatchObject({ id })
  })

  it('waits for another process that holds the database, instead of failing as locked', async () => {
    const root = tempRoot()
    const file = join(root, 'loadout.db')
    // Another process creates the file and holds its write lock for 300 ms, as a second CLI process would.
    const holder = spawn(
      process.execPath,
      ['-e', `const { DatabaseSync } = require('node:sqlite'); const db = new DatabaseSync(${JSON.stringify(file)}); db.exec('BEGIN EXCLUSIVE'); console.log('locked'); setTimeout(() => db.exec('COMMIT'), 300)`],
      { stdio: ['ignore', 'pipe', 'inherit'] },
    )
    await new Promise((resolve) => holder.stdout.once('data', resolve))
    await run(Effect.flatMap(Store, (s) => s.insertWorkspace(workspace)), Store.layer(root))
    expect(await run(Effect.flatMap(Store, (s) => s.workspace(id)), Store.layer(root))).toMatchObject({ id })
  })

  it('lists built-in classes, then saved user classes, written by temp file and rename', async () => {
    const root = tempRoot()
    const layer = Store.layer(root)
    await run(Effect.flatMap(Store, (s) => s.saveClass(userClass)), layer)
    expect(readdirSync(join(root, 'classes'))).toEqual(['my-hunt.json'])
    expect(JSON.parse(readFileSync(join(root, 'classes', 'my-hunt.json'), 'utf8'))).toEqual(userClass)
    const classes = await run(Effect.flatMap(Store, (s) => s.classes()), layer)
    expect(classes.map((c) => c.id)).toEqual([...builtins.map((c) => c.id), 'my-hunt'])
  })

  it('built-in classes are read-only', async () => {
    const error = await run(Effect.flip(Effect.flatMap(Store, (s) => s.saveClass(builtins[0]!))))
    expect(error).toBeInstanceOf(ReadOnlyClass)
    expect(await run(Effect.flip(Effect.flatMap(Store, (s) => s.deleteClass(builtins[0]!.id))))).toBeInstanceOf(ReadOnlyClass)
  })

  it('deletes a user class file, and a second delete changes nothing', async () => {
    const root = tempRoot()
    const layer = Store.layer(root)
    await run(Effect.flatMap(Store, (s) => s.saveClass(userClass)), layer)
    await run(Effect.flatMap(Store, (s) => s.deleteClass(userClass.id)), layer)
    await run(Effect.flatMap(Store, (s) => s.deleteClass(userClass.id)), layer)
    expect(readdirSync(join(root, 'classes'))).toEqual([])
    const classes = await run(Effect.flatMap(Store, (s) => s.classes()), layer)
    expect(classes.map((c) => c.id)).toEqual(builtins.map((c) => c.id))
  })

  it('a class file that does not parse is an error naming the file', async () => {
    const root = tempRoot()
    const layer = Store.layer(root)
    await run(Effect.flatMap(Store, (s) => s.classes()), layer)
    writeFileSync(join(root, 'classes', 'broken.json'), '{"id": "broken"}')
    const error = await run(Effect.flip(Effect.flatMap(Store, (s) => s.classes())), layer)
    expect(error).toBeInstanceOf(ClassFileInvalid)
    expect(error.file).toBe(join(root, 'classes', 'broken.json'))
  })
})

describe('Store checkpoints', () => {
  const user = (n: number) => ({ _tag: 'user' as const, id: RowId.make(`user:p${n}`), text: `message ${n}`, checkpoint: true })
  const reply = (n: number) => ({ _tag: 'assistant-text' as const, id: RowId.make(`a${n}`), text: `reply ${n}`, done: true })
  const checkpoint = (n: number): Checkpoint => ({ rowId: RowId.make(`user:p${n}`), promptUuid: `p${n}`, snapshot: SnapshotId.make(`sha${n}`) })
  const chat = [user(1), reply(1), user(2), reply(2)]

  it('a rewind replaces the chat and sets the resume point, state, and undo at once; a rewind with no undo clears it', async () => {
    const [rolled, undone] = await run(
      Effect.gen(function* () {
        const store = yield* Store
        yield* store.insertWorkspace({ ...workspace, state: { _tag: 'idle' } })
        for (const row of chat) yield* store.saveRow(id, row)
        yield* store.saveCheckpoint(id, checkpoint(2))
        const undo = { snapshot: SnapshotId.make('pre'), resumeAt: null, rows: chat }
        yield* store.rewind(id, { rows: chat.slice(0, 2), resumeAt: 'a1-uuid', state: { _tag: 'idle' }, undo })
        const rolled = [yield* store.chatRows(id), yield* store.workspace(id), yield* store.undo(id), yield* store.checkpoint(id, RowId.make('user:p2'))] as const
        yield* store.rewind(id, { rows: chat, resumeAt: null, state: { _tag: 'idle' }, undo: null })
        const undone = [yield* store.chatRows(id), yield* store.workspace(id), yield* store.undo(id), yield* store.discardUndo(id)] as const
        return [rolled, undone] as const
      }),
    )
    expect(rolled[0]).toEqual(chat.slice(0, 2))
    expect(rolled[1]?.resumeAt).toBe('a1-uuid')
    expect(rolled[2]).toEqual({ snapshot: 'pre', resumeAt: null, rows: chat })
    // The dropped row keeps its checkpoint, so undo can bring both back.
    expect(rolled[3]).toEqual(checkpoint(2))
    expect(undone).toEqual([chat, expect.objectContaining({ resumeAt: null }), undefined, false])
  })

  it('discardUndo forgets the undoable rollback and says it had one', async () => {
    const answers = await run(
      Effect.gen(function* () {
        const store = yield* Store
        yield* store.insertWorkspace(workspace)
        yield* store.rewind(id, { rows: [], resumeAt: null, state: { _tag: 'idle' }, undo: { snapshot: SnapshotId.make('pre'), resumeAt: null, rows: chat } })
        return [yield* store.discardUndo(id), yield* store.discardUndo(id), yield* store.undo(id)]
      }),
    )
    expect(answers).toEqual([true, false, undefined])
  })

  it('a workspace inserted with a chat and checkpoints starts with them, and a second insert adds nothing', async () => {
    const [rows, checkpoints] = await run(
      Effect.gen(function* () {
        const store = yield* Store
        const start = { rows: chat, checkpoints: [checkpoint(1), checkpoint(2)] }
        yield* store.insertWorkspace(workspace, start)
        yield* store.insertWorkspace(workspace, start)
        return [yield* store.chatRows(id), yield* store.checkpoints(id)] as const
      }),
    )
    expect(rows).toEqual(chat)
    expect(checkpoints).toEqual([checkpoint(1), checkpoint(2)])
  })

  it('a database made before checkpoints opens with its workspaces and chat, and no resume point', async () => {
    const root = tempRoot()
    const old = new DatabaseSync(join(root, 'loadout.db'))
    old.exec(`
      CREATE TABLE workspaces (id TEXT PRIMARY KEY, repo TEXT NOT NULL, branch TEXT NOT NULL, worktree TEXT NOT NULL,
        loadout_json TEXT NOT NULL, session_id TEXT NOT NULL, state TEXT NOT NULL, created_at INTEGER NOT NULL);
      CREATE TABLE deploys (id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL, class_id TEXT NOT NULL, cost_usd REAL, turns INTEGER,
        stop_reason TEXT, pr_url TEXT, merged INTEGER, ended_at INTEGER, unpriced_stops INTEGER NOT NULL DEFAULT 0);
      CREATE TABLE chat_rows (workspace_id TEXT NOT NULL, seq INTEGER NOT NULL, row_id TEXT NOT NULL, row_json TEXT NOT NULL,
        PRIMARY KEY (workspace_id, seq)) WITHOUT ROWID;
      PRAGMA user_version = 3;
    `)
    old.prepare(`INSERT INTO workspaces VALUES (?, ?, ?, ?, ?, ?, 'idle', 1)`).run(id, workspace.repo, workspace.branch, workspace.worktree, JSON.stringify(workspace.loadout), workspace.sessionId)
    old.prepare(`INSERT INTO deploys (id, workspace_id, class_id) VALUES (?, ?, ?)`).run(id, id, workspace.loadout.id)
    old.prepare(`INSERT INTO chat_rows VALUES (?, 0, 'u1', ?)`).run(id, JSON.stringify({ _tag: 'user', id: 'u1', text: 'Fix it.' }))
    old.close()
    const [row, rows] = await run(Effect.flatMap(Store, (s) => Effect.all([s.workspace(id), s.chatRows(id)])), Store.layer(root))
    expect(row).toMatchObject({ id, state: { _tag: 'idle' }, resumeAt: null })
    // A message stored before checkpoints reads as one with none.
    expect(rows).toEqual([{ _tag: 'user', id: 'u1', text: 'Fix it.', checkpoint: false }])
  })
})

describe('Store builds', () => {
  const build = (id: string, name: string) => Schema.decodeUnknownSync(Build)({ id, name, attachments: ['code-review', 'simplify'] })
  const reviewer = build('build-1', 'Reviewer')

  it('starts with none, and lists saved builds by id, each written as a file by temp file and rename', async () => {
    const root = tempRoot()
    const layer = Store.layer(root)
    expect(await run(Effect.flatMap(Store, (s) => s.builds()), layer)).toEqual([])
    await run(Effect.flatMap(Store, (s) => Effect.andThen(s.saveBuild(build('build-2', 'Night shift')), s.saveBuild(reviewer))), layer)
    expect(readdirSync(join(root, 'builds'))).toEqual(['build-1.json', 'build-2.json'])
    expect(JSON.parse(readFileSync(join(root, 'builds', 'build-1.json'), 'utf8'))).toEqual(reviewer)
    expect(await run(Effect.flatMap(Store, (s) => s.builds()), layer)).toEqual([reviewer, build('build-2', 'Night shift')])
    expect(readdirSync(join(root, 'classes'))).toEqual([])
  })

  it('a save under the same id replaces the build, and a second delete changes nothing', async () => {
    const root = tempRoot()
    const layer = Store.layer(root)
    await run(Effect.flatMap(Store, (s) => s.saveBuild(reviewer)), layer)
    await run(Effect.flatMap(Store, (s) => s.saveBuild({ ...reviewer, name: 'Late shift' })), layer)
    expect(await run(Effect.flatMap(Store, (s) => s.builds()), layer)).toEqual([{ ...reviewer, name: 'Late shift' }])
    await run(Effect.flatMap(Store, (s) => Effect.andThen(s.deleteBuild(reviewer.id), s.deleteBuild(reviewer.id))), layer)
    expect(readdirSync(join(root, 'builds'))).toEqual([])
  })

  it('a build file that does not parse is an error naming the file', async () => {
    const root = tempRoot()
    const layer = Store.layer(root)
    await run(Effect.flatMap(Store, (s) => s.builds()), layer)
    writeFileSync(join(root, 'builds', 'broken.json'), '{"id": "broken"}')
    const error = await run(Effect.flip(Effect.flatMap(Store, (s) => s.builds())), layer)
    expect(error).toBeInstanceOf(BuildFileInvalid)
    expect(error.file).toBe(join(root, 'builds', 'broken.json'))
  })
})
