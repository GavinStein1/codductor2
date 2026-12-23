import { RepoPath } from '@loadout/core/schema'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

export const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })

/** A fresh repo with one commit on `main`. */
export function tempRepo(): RepoPath {
  const repo = realpathSync(mkdtempSync(join(tmpdir(), 'loadout-repo-')))
  git(repo, 'init', '-q', '-b', 'main')
  writeFileSync(join(repo, 'README.md'), '# test\n')
  git(repo, 'add', '.')
  git(repo, '-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm', 'init')
  return RepoPath.make(repo)
}

/** The worktree paths git lists for the repo, main checkout first. */
export const worktreeList = (repo: string) =>
  git(repo, 'worktree', 'list', '--porcelain')
    .split('\n')
    .filter((l) => l.startsWith('worktree '))
    .map((l) => l.slice('worktree '.length))

export const tempRoot = () => realpathSync(mkdtempSync(join(tmpdir(), 'loadout-root-')))
