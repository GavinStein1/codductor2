import type { WorkspaceId, WorkspaceItem } from '@loadout/core/ipc'
import { useState } from 'react'
import { FocusBar } from './menu/MenuList.js'

export type ArchiveOutcome = { readonly _tag: 'archived' } | { readonly _tag: 'dirty' } | { readonly _tag: 'failed'; readonly message: string }

type Props = {
  readonly workspaces: ReadonlyArray<WorkspaceItem>
  readonly selected: WorkspaceId | null
  readonly onSelect: (id: WorkspaceId) => void
  readonly onNew: () => void
  /** `discardChanges` removes a worktree that has uncommitted changes. Without it, such a worktree answers `dirty`. */
  readonly onArchive: (id: WorkspaceId, discardChanges: boolean) => Promise<ArchiveOutcome>
}

/** `owner/name` from the repo's path, the way the sidebar groups workspaces. */
export const repoName = (repo: string) => repo.split('/').filter(Boolean).slice(-2).join('/')

/** Where a row's archive stands: on its way, or not gone through, which leaves a line under the row. */
type ArchiveStep = { readonly _tag: 'archiving' } | Exclude<ArchiveOutcome, { _tag: 'archived' }>

/** The workspace's name, with the deploy's short suffix dimmed so the words lead. */
function WorkspaceName({ id }: { readonly id: WorkspaceId }) {
  const suffix = /-[0-9a-f]{4}$/i.exec(id)
  return (
    <div className="workspace-name">
      {suffix === null ? (
        id
      ) : (
        <>
          {id.slice(0, suffix.index)}
          <span className="workspace-suffix">{suffix[0]}</span>
        </>
      )}
    </div>
  )
}

export function Sidebar({ workspaces, selected, onSelect, onNew, onArchive }: Props) {
  const [steps, setSteps] = useState<ReadonlyMap<WorkspaceId, ArchiveStep>>(new Map())
  const live = workspaces.filter((w) => w.state !== 'archived')
  const repos = [...new Set(live.map((w) => w.repo))]

  const setStep = (id: WorkspaceId, step: ArchiveStep | null) =>
    setSteps((steps) => {
      const next = new Map(steps)
      if (step === null) next.delete(id)
      else next.set(id, step)
      return next
    })
  const archive = async (id: WorkspaceId, discardChanges: boolean) => {
    setStep(id, { _tag: 'archiving' })
    const outcome = await onArchive(id, discardChanges)
    setStep(id, outcome._tag === 'archived' ? null : outcome)
  }

  return (
    <nav className="sidebar">
      <div className="sidebar-head">
        <h1 className="wordmark">LOADOUT</h1>
        <button className="deploy" onClick={onNew} title="Deploy (⌘N)" aria-label="Deploy">
          +
        </button>
      </div>
      {repos.flatMap((repo) => {
        const items = live.filter((w) => w.repo === repo)
        return [
          <div className="repo label" key={`repo:${repo}`}>
            <span>{repoName(repo)}</span>
            <span className="repo-count">{items.length}</span>
          </div>,
          ...items.map((w) => {
            const step = steps.get(w.id)
            return (
              <div className="workspace-item" key={w.id}>
                <button
                  className={w.id === selected ? 'workspace active' : 'workspace'}
                  data-workspace={w.id}
                  data-state={w.state}
                  title={`${w.id} · ${w.loadout.name} · ${w.state.replace('-', ' ')}`}
                  onClick={() => onSelect(w.id)}
                >
                  {w.id === selected && <FocusBar />}
                  <div className={`dot ${w.state}`} />
                  <WorkspaceName id={w.id} />
                  {w.diff !== null && w.diff.added + w.diff.removed > 0 && (
                    <div className="diff">
                      <span className="added">+{w.diff.added}</span> <span className="removed">−{w.diff.removed}</span>
                    </div>
                  )}
                </button>
                {w.state !== 'creating' && (
                  <button
                    className="archive"
                    data-archive={w.id}
                    title="Archive: removes the worktree and keeps the branch"
                    disabled={step?._tag === 'archiving'}
                    onClick={() => void archive(w.id, false)}
                  >
                    {step?._tag === 'archiving' ? 'ARCHIVING' : 'ARCHIVE'}
                  </button>
                )}
                {step?._tag === 'dirty' && (
                  <div className="archive-confirm">
                    <div className="label">Uncommitted changes will be lost</div>
                    <button className="ask-button" onClick={() => setStep(w.id, null)}>
                      KEEP
                    </button>
                    <button className="ask-button discard" onClick={() => void archive(w.id, true)}>
                      ARCHIVE ANYWAY
                    </button>
                  </div>
                )}
                {step?._tag === 'failed' && (
                  <div className="archive-confirm">
                    <div className="label failed">Archive failed · {step.message}</div>
                    <button className="ask-button" onClick={() => setStep(w.id, null)}>
                      OK
                    </button>
                  </div>
                )}
              </div>
            )
          }),
        ]
      })}
    </nav>
  )
}
