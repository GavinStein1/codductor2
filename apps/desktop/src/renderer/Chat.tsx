import type { PermissionRequestId, WorkspaceItem } from '@loadout/core/ipc'
import { useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import type { Model } from './chatReducer.js'
import { Composer, type Seed } from './Composer.js'
import { AssistantRow, PermissionRow, SecondaryRow, StoppedRow, ToolRow, UserRow, type Rewinds } from './rows.js'
import { Equipped } from './workspace/Equipped.js'
import { Terminal } from './workspace/Terminal.js'

type Props = {
  readonly model: Model
  readonly workspace: WorkspaceItem | undefined
  readonly onSend: (text: string) => void
  readonly onInterrupt: () => void
  readonly onAnswer: (requestId: PermissionRequestId, allow: boolean) => void
  readonly onRollback: Rewinds['onRollback']
  readonly onFork: Rewinds['onFork']
  readonly onUndo: () => void
  /** Text for the composer to take, from a rollback, a fork, or an undo. */
  readonly seed: Seed | null
}

/** Rows in arrival order. Consecutive tool calls share one block, and the first text of each reply names the model. */
function Messages({ model, label, onAnswer, rewinds }: { model: Model; label: string; onAnswer: Props['onAnswer']; rewinds: Rewinds }) {
  const out: ReactNode[] = []
  let tools: ReactNode[] = []
  let replied = false
  let users = 0
  const flush = () => {
    if (tools.length === 0) return
    out.push(
      <div className="tools" key={`tools:${out.length}`}>
        {tools}
      </div>,
    )
    tools = []
  }
  for (const entry of model.entries) {
    const row = entry.row
    if (row._tag === 'tool') {
      tools.push(<ToolRow key={row.id} entry={entry} row={row} />)
      continue
    }
    flush()
    switch (row._tag) {
      case 'user':
        out.push(<UserRow key={row.id} row={row} briefing={users++ === 0} rewinds={rewinds} />)
        replied = false
        break
      case 'assistant-text':
        out.push(<AssistantRow key={row.id} row={row} label={replied ? null : label} />)
        replied = true
        break
      case 'secondary':
        out.push(<SecondaryRow key={row.id} row={row} />)
        break
      case 'permission':
        out.push(<PermissionRow key={row.id} row={row} onAnswer={onAnswer} />)
        break
      case 'stopped':
        out.push(<StoppedRow key={row.id} row={row} />)
        break
    }
  }
  flush()
  return <>{out}</>
}

const panelTabs = ['equipped', 'terminal'] as const
type PanelTab = (typeof panelTabs)[number]

/** The right-hand panel. The tab stays as it was when another workspace opens. */
function Panel({ workspace, model }: { workspace: WorkspaceItem; model: Model }) {
  const [tab, setTab] = useState<PanelTab>('equipped')
  return (
    <aside className="panel" data-tab={tab}>
      <div className="panel-tabs" role="tablist">
        {panelTabs.map((t) => (
          <div key={t} role="tab" aria-selected={t === tab} className={t === tab ? 'panel-tab active' : 'panel-tab'} data-tab={t} onClick={() => setTab(t)}>
            {t.toUpperCase()}
          </div>
        ))}
      </div>
      {tab === 'equipped' ? <Equipped workspace={workspace} model={model} /> : <Terminal workspace={workspace} />}
    </aside>
  )
}

export function Chat({ model, workspace, onSend, onInterrupt, onAnswer, onRollback, onFork, onUndo, seed }: Props) {
  const scroller = useRef<HTMLDivElement>(null)
  const rewinds: Rewinds = { busy: model.state === 'running' || model.state === 'needs-you', onRollback, onFork }
  const pinned = useRef(true)

  // Follow the newest row while the reader is at the bottom.
  useLayoutEffect(() => {
    const el = scroller.current
    if (el !== null && pinned.current) el.scrollTop = el.scrollHeight
  }, [model.entries])

  const label = workspace?.loadout.primary.model.toUpperCase() ?? 'CLAUDE'
  return (
    <>
      <main className="chat">
        <header className="chat-header">
          {workspace !== undefined && <div className="chat-branch">{workspace.branch}</div>}
          <h1 className="chat-title">{model.workspaceId}</h1>
        </header>
        <div
          className="messages"
          ref={scroller}
          onScroll={(e) => {
            const el = e.currentTarget
            pinned.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40
          }}
        >
          {model.entries.length === 0 && model.error === null && (model.state === null || model.state === 'creating') && (
            <div className="notice">
              <div className="label">Deploying · creating the worktree</div>
            </div>
          )}
          <Messages model={model} label={label} onAnswer={onAnswer} rewinds={rewinds} />
          {model.undoable && (
            <div className="notice undo">
              <div className="label">Rolled back ·</div>
              <button type="button" className="row-action" onClick={onUndo}>
                UNDO
              </button>
            </div>
          )}
          {model.error !== null && (
            <div className="notice error">
              <div className="label">Failed · {model.error}</div>
            </div>
          )}
        </div>
        <Composer
          state={model.state}
          stopReason={model.stopReason}
          loadout={workspace?.loadout}
          seed={seed}
          onSend={onSend}
          onInterrupt={onInterrupt}
        />
      </main>
      {workspace !== undefined && <Panel workspace={workspace} model={model} />}
    </>
  )
}
