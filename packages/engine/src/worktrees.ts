import type { FileChange } from '@loadout/core/ipc'
import { BranchName, type RepoPath } from '@loadout/core/schema'
import { Context, Effect, Layer, Schema } from 'effect'
import { execFile } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join, resolve } from 'node:path'
import { promisify } from 'node:util'

export class GitError extends Schema.TaggedError<GitError>()('GitError', { args: Schema.String, message: Schema.String }) {}
export class DirtyWorktree extends Schema.TaggedError<DirtyWorktree>()('DirtyWorktree', {
  worktree: Schema.String,
  changes: Schema.Number,
}) {}

/**
 * A commit that holds a worktree's whole state: its tree is every file, untracked ones included and ignored ones not,
 * its first parent is HEAD, and its second parent is a commit of the index.
 */
export const SnapshotId = Schema.NonEmptyString.pipe(Schema.brand('SnapshotId'))
export type SnapshotId = typeof SnapshotId.Type

/** What the worktree holds now. `branch` is null on a detached HEAD. */
export type WorktreeChanges = { readonly branch: BranchName | null; readonly files: ReadonlyArray<FileChange> }

/** `baseBranch` is where a new branch starts: a branch, or any revision git can resolve. */
export type WorktreeSpec = { readonly repo: RepoPath; readonly baseBranch: BranchName; readonly branch: BranchName }

export class Worktrees extends Context.Service<
  Worktrees,
  {
    /** Where the worktree for this repo and branch lives. Pure, so a caller can store it before creating anything. */
    readonly pathFor: (repo: RepoPath, branch: BranchName) => string
    /** Creates the worktree, or does nothing when git already lists it. Returns its path. */
    readonly create: (spec: WorktreeSpec) => Effect.Effect<string, GitError>
    readonly exists: (repo: RepoPath, worktree: string) => Effect.Effect<boolean, GitError>
    /** The branch checked out in a repo or worktree. Fails on a detached HEAD. */
    readonly currentBranch: (checkout: string) => Effect.Effect<BranchName, GitError>
    /**
     * The worktree's checked-out branch, and each file changed since that branch was created, committed or not,
     * untracked files included. The branch is read from the worktree because the session may have switched it. The
     * base is the commit that branch's reflog starts at, or HEAD on a detached HEAD or when the reflog is gone.
     */
    readonly changes: (worktree: string) => Effect.Effect<WorktreeChanges, GitError>
    /**
     * Saves the worktree's files, index, and HEAD as one commit and points `ref` at it, so gc keeps it. Fails on an
     * index with unmerged entries, or before the first commit.
     */
    readonly snapshot: (worktree: string, ref: string) => Effect.Effect<SnapshotId, GitError>
    /**
     * Puts the worktree back as `snapshot` saved it: the checked-out branch at its HEAD, its index, and its files.
     * Untracked files made since are deleted and ignored ones are left alone. Running it twice changes nothing more.
     */
    readonly restore: (worktree: string, snapshot: SnapshotId) => Effect.Effect<void, GitError>
    /**
     * Refuses a worktree with uncommitted changes unless `confirmDirty`. Removing a missing worktree does nothing.
     * Git takes tens of seconds to delete a large worktree, so this moves the folder into the root's trash, drops git's
     * record, and deletes the folder after returning. The branch stays.
     */
    readonly remove: (
      repo: RepoPath,
      worktree: string,
      options: { readonly confirmDirty: boolean },
    ) => Effect.Effect<void, GitError | DirtyWorktree>
  }
>()('loadout/Worktrees') {
  /**
   * Worktrees live under `<root>/worktrees/<repo>/<branch>`, and removed ones under `<root>/trash` until deleted.
   * Tests use real git under a temporary root.
   */
  static layer = (root: string) => Layer.sync(Worktrees, () => make(root))
}

const execFileAsync = promisify(execFile)

/** Runs git without blocking: the desktop app reads every worktree from its main process every second and a half. */
function git(cwd: string, args: ReadonlyArray<string>, env?: NodeJS.ProcessEnv): Effect.Effect<string, GitError> {
  return Effect.tryPromise({
    try: () => execFileAsync('git', args, { cwd, encoding: 'utf8', ...(env && { env: { ...process.env, ...env } }) }).then((r) => r.stdout),
    catch: (e) =>
      new GitError({ args: args.join(' '), message: String((e as { stderr?: unknown }).stderr ?? e).trim() }),
  })
}

/** The paths of every worktree git knows for the repo, main checkout included. */
const listed = (repo: string) =>
  git(repo, ['worktree', 'list', '--porcelain']).pipe(
    Effect.map((out) => out.split('\n').flatMap((line) => (line.startsWith('worktree ') ? [line.slice('worktree '.length)] : []))),
  )

/** Parses `git diff --numstat`. A binary file prints `-` for both counts, read here as 0. */
export function parseNumstat(out: string): FileChange[] {
  return out.split('\n').flatMap((line) => {
    const [added, removed, ...path] = line.split('\t')
    if (removed === undefined || path.length === 0) return []
    return [{ path: path.join('\t'), added: Number(added) || 0, removed: Number(removed) || 0 }]
  })
}

/** A new file's lines as git counts them, a last line with no newline included. Binary or unreadable is 0. */
function linesIn(file: string) {
  try {
    const bytes = readFileSync(file)
    if (bytes.includes(0)) return 0
    const text = bytes.toString('utf8')
    return text === '' ? 0 : text.split('\n').length - (text.endsWith('\n') ? 1 : 0)
  } catch {
    return 0
  }
}

/** commit-tree needs an identity, and must not stop to sign. */
const commitTree = (cwd: string, tree: string, parents: ReadonlyArray<string>, message: string) =>
  git(cwd, ['-c', 'user.name=Loadout', '-c', 'user.email=loadout@localhost', 'commit-tree', '--no-gpg-sign', tree, ...parents.flatMap((p) => ['-p', p]), '-m', message]).pipe(
    Effect.map((out) => out.trim()),
  )

/** The tree of every file in the worktree but ignored ones, written through a copy of the index so the real one is untouched. */
const treeOfFiles = (worktree: string, index: string) =>
  Effect.acquireUseRelease(
    Effect.sync(() => mkdtempSync(join(tmpdir(), 'loadout-index-'))),
    (dir) =>
      Effect.gen(function* () {
        const temp = join(dir, 'index')
        if (existsSync(index)) copyFileSync(index, temp)
        yield* git(worktree, ['add', '-A'], { GIT_INDEX_FILE: temp })
        return (yield* git(worktree, ['write-tree'], { GIT_INDEX_FILE: temp })).trim()
      }),
    (dir) => Effect.sync(() => rmSync(dir, { recursive: true, force: true })),
  )

function make(root: string) {
  mkdirSync(join(root, 'worktrees'), { recursive: true })
  // A process that quit mid-delete leaves folders in the trash, so finish deleting them.
  const trash = join(root, 'trash')
  mkdirSync(trash, { recursive: true })
  const discard = (path: string) => void rm(path, { recursive: true, force: true }).catch(() => {})
  for (const entry of readdirSync(trash)) discard(join(trash, entry))
  // git prints resolved paths (/private/tmp, not /tmp), so compare against the resolved root.
  const base = join(realpathSync(root), 'worktrees')
  // Two repos can share a folder name, so the repo's path picks the folder too.
  const repoDir = (repo: string) => `${basename(repo)}-${createHash('sha256').update(repo).digest('hex').slice(0, 8)}`
  const pathFor = (repo: RepoPath, branch: BranchName) => join(base, repoDir(repo), branch)

  const exists = (repo: RepoPath, worktree: string) => listed(repo).pipe(Effect.map((paths) => paths.includes(worktree)))

  return Worktrees.of({
    pathFor,
    exists,
    currentBranch: (checkout) =>
      git(checkout, ['branch', '--show-current']).pipe(
        Effect.flatMap((out) =>
          out.trim() === ''
            ? Effect.fail(new GitError({ args: 'branch --show-current', message: `${checkout} has no branch checked out` }))
            : Effect.succeed(BranchName.make(out.trim())),
        ),
      ),
    changes: (worktree) =>
      Effect.gen(function* () {
        // The store keeps no base branch, but the branch's oldest reflog entry is the commit it was created from.
        const branch = (yield* git(worktree, ['branch', '--show-current'])).trim()
        const reflog =
          branch === '' ? '' : yield* git(worktree, ['log', '-g', '--format=%H', `refs/heads/${branch}`]).pipe(Effect.orElseSucceed(() => ''))
        const base = reflog.trim().split('\n').at(-1) || 'HEAD'
        const tracked = parseNumstat(yield* git(worktree, ['diff', '--numstat', base]))
        const untracked = (yield* git(worktree, ['ls-files', '--others', '--exclude-standard', '-z'])).split('\0').filter((p) => p !== '')
        const files = [...tracked, ...untracked.map((path) => ({ path, added: linesIn(join(worktree, path)), removed: 0 }))]
        return { branch: branch === '' ? null : BranchName.make(branch), files }
      }),
    create: ({ repo, baseBranch, branch }) =>
      Effect.gen(function* () {
        const path = pathFor(repo, branch)
        if (yield* exists(repo, path)) return path
        // A crash can leave git's record of a deleted folder behind. Prune it so the add below can succeed.
        yield* git(repo, ['worktree', 'prune'])
        const branchExists = yield* git(repo, ['branch', '--list', branch]).pipe(Effect.map((out) => out.trim() !== ''))
        // Checkout is bound by file-creation syscalls. Four workers measured fastest on a 47,151-file repo:
        // 2.6 s against 4.8 s serial, and more workers contend and slow down again.
        const add = branchExists ? ['worktree', 'add', path, branch] : ['worktree', 'add', '-b', branch, path, baseBranch]
        yield* git(repo, ['-c', 'checkout.workers=4', ...add])
        return path
      }),
    snapshot: (worktree, ref) =>
      Effect.gen(function* () {
        const [head, indexFile] = (yield* git(worktree, ['rev-parse', 'HEAD', '--git-path', 'index'])).trim().split('\n') as [string, string]
        // git runs a process per step, so the index's commit and the files' tree are written side by side.
        const [index, files] = yield* Effect.all(
          [
            Effect.flatMap(git(worktree, ['write-tree']), (tree) => commitTree(worktree, tree.trim(), [], 'index')),
            treeOfFiles(worktree, resolve(worktree, indexFile)),
          ],
          { concurrency: 2 },
        )
        const snapshot = yield* commitTree(worktree, files, [head, index], 'checkpoint')
        yield* git(worktree, ['update-ref', ref, snapshot])
        return SnapshotId.make(snapshot)
      }),
    restore: (worktree, snapshot) =>
      Effect.gen(function* () {
        yield* git(worktree, ['reset', '-q', '--hard', `${snapshot}^1`])
        // The files, then the untracked ones made since, then the index, which leaves the snapshot's untracked files untracked.
        yield* git(worktree, ['read-tree', '--reset', '-u', `${snapshot}^{tree}`])
        yield* git(worktree, ['clean', '-fdq'])
        yield* git(worktree, ['read-tree', `${snapshot}^2^{tree}`])
      }),
    remove: (repo, worktree, { confirmDirty }) =>
      Effect.gen(function* () {
        if (!(yield* exists(repo, worktree))) return
        if (existsSync(worktree)) {
          const changes = (yield* git(worktree, ['status', '--porcelain'])).split('\n').filter((l) => l !== '').length
          if (changes > 0 && !confirmDirty) return yield* new DirtyWorktree({ worktree, changes })
          const trashed = join(trash, randomUUID())
          yield* Effect.sync(() => renameSync(worktree, trashed))
          discard(trashed)
        }
        yield* git(repo, ['worktree', 'remove', worktree])
      }),
  })
}
