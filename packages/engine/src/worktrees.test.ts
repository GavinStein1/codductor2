import { BranchName } from '@loadout/core/schema'
import { Effect } from 'effect'
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { git, tempRepo, tempRoot, worktreeList } from './fixtures/repo.js'
import { DirtyWorktree, GitError, parseNumstat, Worktrees } from './worktrees.js'

const run = <A, E>(effect: Effect.Effect<A, E, Worktrees>, root = tempRoot()) =>
  Effect.runPromise(Effect.provide(effect, Worktrees.layer(root)))

const main = BranchName.make('main')
const branch = BranchName.make('loadout/one')

describe('Worktrees', () => {
  it('creates a worktree on a new branch from the base branch, under the root', async () => {
    const repo = tempRepo()
    const root = tempRoot()
    const path = await run(Effect.flatMap(Worktrees, (w) => w.create({ repo, baseBranch: main, branch })), root)
    expect(path.startsWith(join(root, 'worktrees'))).toBe(true)
    expect(worktreeList(repo)).toEqual([repo, path])
    expect(git(path, 'branch', '--show-current').trim()).toBe('loadout/one')
  })

  it('a second create with the same branch is a no-op', async () => {
    const repo = tempRepo()
    const root = tempRoot()
    const create = Effect.flatMap(Worktrees, (w) => w.create({ repo, baseBranch: main, branch }))
    const first = await run(create, root)
    writeFileSync(join(first, 'work.txt'), 'in progress\n')
    const second = await run(create, root)
    expect(second).toBe(first)
    expect(worktreeList(repo)).toEqual([repo, first])
    expect(existsSync(join(first, 'work.txt'))).toBe(true)
  })

  it('converges after the worktree folder was deleted behind git, reusing the branch', async () => {
    const repo = tempRepo()
    const root = tempRoot()
    const create = Effect.flatMap(Worktrees, (w) => w.create({ repo, baseBranch: main, branch }))
    const path = await run(create, root)
    rmSync(path, { recursive: true, force: true })
    expect(await run(create, root)).toBe(path)
    expect(worktreeList(repo)).toEqual([repo, path])
  })

  it('remove refuses a dirty worktree unless the caller confirms', async () => {
    const repo = tempRepo()
    const root = tempRoot()
    const path = await run(Effect.flatMap(Worktrees, (w) => w.create({ repo, baseBranch: main, branch })), root)
    writeFileSync(join(path, 'README.md'), 'changed\n')

    const refused = await run(Effect.flip(Effect.flatMap(Worktrees, (w) => w.remove(repo, path, { confirmDirty: false }))), root)
    expect(refused).toBeInstanceOf(DirtyWorktree)
    expect(worktreeList(repo)).toEqual([repo, path])

    await run(Effect.flatMap(Worktrees, (w) => w.remove(repo, path, { confirmDirty: true })), root)
    expect(worktreeList(repo)).toEqual([repo])
    // The branch stays, so the work is not lost.
    expect(git(repo, 'branch', '--list', 'loadout/one').trim()).not.toBe('')
  })

  it('remove takes the folder away, drops git\'s record, keeps the branch, and empties the trash', async () => {
    const repo = tempRepo()
    const root = tempRoot()
    const path = await run(Effect.flatMap(Worktrees, (w) => w.create({ repo, baseBranch: main, branch })), root)
    await run(Effect.flatMap(Worktrees, (w) => w.remove(repo, path, { confirmDirty: false })), root)
    expect(existsSync(path)).toBe(false)
    expect(worktreeList(repo)).toEqual([repo])
    expect(git(repo, 'branch', '--list', 'loadout/one').trim()).not.toBe('')
    await vi.waitFor(() => expect(readdirSync(join(root, 'trash'))).toEqual([]))
  })

  it('removes a worktree git lists whose folder is already gone', async () => {
    const repo = tempRepo()
    const root = tempRoot()
    const path = await run(Effect.flatMap(Worktrees, (w) => w.create({ repo, baseBranch: main, branch })), root)
    rmSync(path, { recursive: true, force: true })
    await run(Effect.flatMap(Worktrees, (w) => w.remove(repo, path, { confirmDirty: false })), root)
    expect(worktreeList(repo)).toEqual([repo])
  })

  it('finishes deleting what an earlier process left in the trash', async () => {
    const root = tempRoot()
    mkdirSync(join(root, 'trash', 'left', 'nested'), { recursive: true })
    writeFileSync(join(root, 'trash', 'left', 'nested', 'file.txt'), 'x\n')
    await run(Effect.flatMap(Worktrees, () => Effect.void), root)
    await vi.waitFor(() => expect(readdirSync(join(root, 'trash'))).toEqual([]))
  })

  it('removing a worktree that is already gone is a no-op', async () => {
    const repo = tempRepo()
    const root = tempRoot()
    const remove = Effect.flatMap(Worktrees, (w) => w.remove(repo, w.pathFor(repo, branch), { confirmDirty: false }))
    await run(remove, root)
    expect(worktreeList(repo)).toEqual([repo])
  })

  it('changes counts each file since the branch was created, committed, uncommitted, and new', async () => {
    const repo = tempRepo()
    const root = tempRoot()
    const path = await run(Effect.flatMap(Worktrees, (w) => w.create({ repo, baseBranch: main, branch })), root)
    writeFileSync(join(path, 'streak.ts'), 'a\nb\nc\n')
    git(path, 'add', '.')
    git(path, '-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm', 'streak')
    writeFileSync(join(path, 'README.md'), 'one\ntwo\n')
    writeFileSync(join(path, 'notes.md'), 'x\ny')
    // The base moving on after the branch was created changes nothing here.
    writeFileSync(join(repo, 'later.txt'), 'later\n')
    git(repo, 'add', '.')
    git(repo, '-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm', 'later')

    const { files } = await run(Effect.flatMap(Worktrees, (w) => w.changes(path)), root)
    expect(files).toEqual([
      { path: 'README.md', added: 2, removed: 1 },
      { path: 'streak.ts', added: 3, removed: 0 },
      { path: 'notes.md', added: 2, removed: 0 },
    ])
  })

  it('changes follows the branch checked out in the worktree, not the one it was created on', async () => {
    const repo = tempRepo()
    const root = tempRoot()
    const path = await run(Effect.flatMap(Worktrees, (w) => w.create({ repo, baseBranch: main, branch })), root)
    writeFileSync(join(repo, 'later.txt'), 'later\n')
    git(repo, 'add', '.')
    git(repo, '-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm', 'later')
    git(path, 'checkout', '-qb', 'feature/voice', 'main')
    writeFileSync(join(path, 'voice.ts'), 'a\n')
    git(path, 'add', '.')
    git(path, '-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm', 'voice')

    const changes = Effect.flatMap(Worktrees, (w) => w.changes(path))
    expect(await run(changes, root)).toEqual({ branch: 'feature/voice', files: [{ path: 'voice.ts', added: 1, removed: 0 }] })
    git(path, 'checkout', '-q', '--detach')
    expect(await run(changes, root)).toEqual({ branch: null, files: [] })
  })

  it('parseNumstat reads text and binary lines', () => {
    expect(parseNumstat('')).toEqual([])
    expect(parseNumstat('14\t11\tsrc/update-streak.ts\n3\t0\tlib/local-date.ts\n-\t-\tlogo.png\n')).toEqual([
      { path: 'src/update-streak.ts', added: 14, removed: 11 },
      { path: 'lib/local-date.ts', added: 3, removed: 0 },
      { path: 'logo.png', added: 0, removed: 0 },
    ])
  })

  it('currentBranch names the checked-out branch', async () => {
    expect(await run(Effect.flatMap(Worktrees, (w) => w.currentBranch(tempRepo())))).toBe('main')
  })

  describe('snapshot and restore', () => {
    const commit = (cwd: string, message: string) => git(cwd, '-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm', message)
    /** What a user sees of the worktree: HEAD, git's status, and each file's contents. */
    const look = (path: string) => {
      const files = Object.fromEntries(
        ['README.md', 'staged.txt', 'new.txt', 'gone.txt', 'extra.txt', 'ignored.log'].map((f) => [
          f,
          existsSync(join(path, f)) ? readFileSync(join(path, f), 'utf8') : null,
        ]),
      )
      return { head: git(path, 'rev-parse', 'HEAD').trim(), status: git(path, 'status', '--porcelain', '--ignored'), files }
    }

    it('round-trips modified, staged, untracked, and deleted files, and a commit made after, leaving ignored files alone', async () => {
      const repo = tempRepo()
      const root = tempRoot()
      const path = await run(Effect.flatMap(Worktrees, (w) => w.create({ repo, baseBranch: main, branch })), root)
      writeFileSync(join(path, '.gitignore'), '*.log\n')
      writeFileSync(join(path, 'gone.txt'), 'tracked\n')
      git(path, 'add', '.')
      commit(path, 'base')
      // The state at the checkpoint: one file modified, one staged, one untracked, one deleted.
      writeFileSync(join(path, 'README.md'), 'changed\n')
      writeFileSync(join(path, 'staged.txt'), 'staged\n')
      git(path, 'add', 'staged.txt')
      writeFileSync(join(path, 'new.txt'), 'untracked\n')
      rmSync(join(path, 'gone.txt'))
      const before = look(path)
      expect(before.status).toBe(' M README.md\n D gone.txt\nA  staged.txt\n?? new.txt\n')

      const snapshot = await run(Effect.flatMap(Worktrees, (w) => w.snapshot(path, 'refs/loadout/checkpoints/w1/p1')), root)
      // The real index is untouched, and the ref keeps the snapshot.
      expect(look(path)).toEqual(before)
      expect(git(repo, 'rev-parse', 'refs/loadout/checkpoints/w1/p1').trim()).toBe(snapshot)

      // After the checkpoint: everything committed, then more changes, and an ignored file.
      writeFileSync(join(path, 'README.md'), 'later\n')
      git(path, 'add', '-A')
      commit(path, 'after the checkpoint')
      writeFileSync(join(path, 'extra.txt'), 'made later\n')
      writeFileSync(join(path, 'gone.txt'), 'back\n')
      rmSync(join(path, 'new.txt'))
      writeFileSync(join(path, 'ignored.log'), 'build output\n')
      const after = look(path)

      const undo = await run(Effect.flatMap(Worktrees, (w) => w.snapshot(path, 'refs/loadout/undo/w1')), root)
      const restore = (s: typeof snapshot) => run(Effect.flatMap(Worktrees, (w) => w.restore(path, s)), root)
      await restore(snapshot)
      const restored = look(path)
      expect(restored).toEqual({
        ...before,
        status: `${before.status}!! ignored.log\n`,
        files: { ...before.files, 'ignored.log': 'build output\n' },
      })
      expect(git(path, 'branch', '--show-current').trim()).toBe('loadout/one')
      await restore(snapshot)
      expect(look(path)).toEqual(restored)

      // The second snapshot brings back the commit and everything after it.
      await restore(undo)
      expect(look(path)).toEqual(after)
    })

    it('snapshot fails on an index with unmerged entries', async () => {
      const repo = tempRepo()
      git(repo, 'checkout', '-qb', 'other')
      writeFileSync(join(repo, 'README.md'), 'other\n')
      git(repo, 'add', '.')
      commit(repo, 'other')
      git(repo, 'checkout', '-q', 'main')
      writeFileSync(join(repo, 'README.md'), 'main\n')
      git(repo, 'add', '.')
      commit(repo, 'main')
      expect(() => git(repo, 'merge', '-q', 'other')).toThrow()
      const error = await run(Effect.flip(Effect.flatMap(Worktrees, (w) => w.snapshot(repo, 'refs/loadout/checkpoints/x/y'))))
      expect(error).toBeInstanceOf(GitError)
    })
  })
})
