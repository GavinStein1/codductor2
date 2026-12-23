import type { StopReason, WorkspaceState } from '@loadout/core/ipc'
import type { Catalog, Loadout, PermissionMode } from '@loadout/core/schema'
import { useEffect, useRef, useState } from 'react'
import { invoke } from './bridge.js'
import { composerHint } from './chatReducer.js'
import { useSlashMenu } from './SlashMenu.js'

const permissionLabel: Record<PermissionMode, string> = {
  default: 'Ask first',
  acceptEdits: 'Accept edits',
  bypassPermissions: 'Bypass permissions',
  plan: 'Plan',
  dontAsk: "Don't ask",
  auto: 'Auto',
}

/**
 * Text for the composer to take in place of its draft, a rolled-back or forked message's. Null text puts back the draft
 * it held before the last seed, as an undo does. `n` tells one seed from the next with the same text.
 */
export type Seed = { readonly n: number; readonly text: string | null }

type Props = {
  readonly state: WorkspaceState | null
  readonly seed: Seed | null
  readonly stopReason: StopReason | null
  readonly loadout: Loadout | undefined
  readonly onSend: (text: string) => void
  readonly onInterrupt: () => void
}

/**
 * Sends while idle or stopped: the session takes one turn at a time, and a send continues a stopped workspace. Typing
 * `/` offers the skills the session can run, as the briefing does.
 */
export function Composer({ state, stopReason, loadout, seed, onSend, onInterrupt }: Props) {
  const [draft, setDraft] = useState('')
  const input = useRef<HTMLTextAreaElement>(null)
  const beforeSeed = useRef('')
  useEffect(() => {
    if (seed === null) return
    if (seed.text === null) return setDraft(beforeSeed.current)
    beforeSeed.current = draft
    setDraft(seed.text)
    input.current?.focus()
    // Only a new seed replaces the draft. The draft it replaces is read as it stands then.
  }, [seed])
  const [catalog, setCatalog] = useState<Catalog | null>(null)
  useEffect(() => {
    void invoke({ _tag: 'catalog.get' }).then((outcome) => outcome.ok && setCatalog(outcome.value))
  }, [])
  const slash = useSlashMenu(catalog, loadout?.operator.pack ?? null, draft, setDraft)
  const ready = state === 'idle' || state === 'stopped'
  const busy = state === 'running' || state === 'needs-you'
  const send = () => {
    if (!ready || draft.trim() === '') return
    onSend(draft.trim())
    setDraft('')
  }
  return (
    <div className="composer">
      <div className="composer-box">
        {ready && slash.menu}
        <textarea
          ref={input}
          className="composer-input"
          rows={1}
          value={draft}
          disabled={!ready}
          placeholder={composerHint(state, stopReason)}
          onChange={(e) => {
            setDraft(e.target.value)
            slash.onTyped()
          }}
          onKeyDown={(e) => {
            if (slash.onKeyDown(e)) return
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault()
              send()
            }
          }}
        />
        <button className="composer-key" onClick={send} disabled={!ready} aria-label="Send">
          ↵
        </button>
      </div>
      {loadout !== undefined && (
        <div className="composer-foot">
          <div className="label on">
            {loadout.primary.model} · {loadout.primary.effort}
          </div>
          <div className="label">{permissionLabel[loadout.operator.permissions]}</div>
          <div className="label">Poteto mode · {loadout.primary.attachments.length} mounts</div>
          {busy && (
            <button className="label stop" onClick={onInterrupt}>
              Stop
            </button>
          )}
        </div>
      )}
    </div>
  )
}
