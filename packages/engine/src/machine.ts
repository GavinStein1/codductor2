import { PermissionRequestId, StopReason } from '@loadout/core/ipc'
import { Result, Schema } from 'effect'

/**
 * A workspace's lifecycle, from IMPLEMENTATION.md:
 *
 *   creating -> idle <-> running -> needs-you -> running
 *                          |-> stopped (success | max-turns | max-budget | time | interrupted | error)
 *   stopped -> running     (sent)
 *   idle | stopped -> idle (rewound: a rollback or its undo)
 *   any -> archived
 *
 * `idle -> running` happens two ways: the app sends a message, or the session wakes itself, as it does when a
 * background subagent finishes after the lead's turn ended.
 *
 * `stopped -> running` is a send that continues the workspace, whatever stopped it. A stop ends the process, so the
 * send opens a new one that resumes the session with the class's limits afresh. A stopped workspace has no process,
 * so it never wakes itself.
 *
 * `needs-you` holds the permission requests still waiting, so an answer to an unknown request is rejected here.
 */
export const SessionState = Schema.TaggedUnion({
  creating: {},
  idle: {},
  running: {},
  'needs-you': { requests: Schema.Array(PermissionRequestId) },
  stopped: { reason: StopReason },
  archived: {},
})
export type SessionState = typeof SessionState.Type

export type SessionEvent =
  | { readonly _tag: 'created' }
  | { readonly _tag: 'sent' }
  /** The session started a turn the app did not send. */
  | { readonly _tag: 'woke' }
  | { readonly _tag: 'permission-asked'; readonly requestId: PermissionRequestId }
  | { readonly _tag: 'permission-answered'; readonly requestId: PermissionRequestId }
  | { readonly _tag: 'turn-finished' }
  | { readonly _tag: 'stopped'; readonly reason: StopReason }
  /** The store says a turn was in flight but no process owns it. `resumable` is what exists on disk. */
  | { readonly _tag: 'process-lost'; readonly resumable: boolean }
  /** A rollback or its undo rewrote the chat and the worktree. The next send resumes from there. */
  | { readonly _tag: 'rewound' }
  | { readonly _tag: 'archived' }

export class IllegalTransition extends Schema.TaggedError<IllegalTransition>()('IllegalTransition', {
  from: Schema.String,
  event: Schema.String,
}) {}

const busy = (s: SessionState) => s._tag === 'running' || s._tag === 'needs-you'

/** The one place that decides which events each state accepts. */
export function transition(state: SessionState, event: SessionEvent): Result.Result<SessionState, IllegalTransition> {
  const next = step(state, event)
  return next === null ? Result.fail(new IllegalTransition({ from: state._tag, event: event._tag })) : Result.succeed(next)
}

function step(state: SessionState, event: SessionEvent): SessionState | null {
  switch (event._tag) {
    case 'archived':
      return { _tag: 'archived' }
    case 'created':
      return state._tag === 'creating' ? { _tag: 'idle' } : null
    case 'sent':
      return state._tag === 'idle' || state._tag === 'stopped' ? { _tag: 'running' } : null
    case 'woke':
      return state._tag === 'idle' ? { _tag: 'running' } : null
    case 'permission-asked':
      if (state._tag === 'running') return { _tag: 'needs-you', requests: [event.requestId] }
      if (state._tag === 'needs-you' && !state.requests.includes(event.requestId))
        return { _tag: 'needs-you', requests: [...state.requests, event.requestId] }
      return null
    case 'permission-answered': {
      if (state._tag !== 'needs-you' || !state.requests.includes(event.requestId)) return null
      const requests = state.requests.filter((r) => r !== event.requestId)
      return requests.length === 0 ? { _tag: 'running' } : { _tag: 'needs-you', requests }
    }
    case 'turn-finished':
      return state._tag === 'running' ? { _tag: 'idle' } : null
    case 'stopped':
      return busy(state) ? { _tag: 'stopped', reason: event.reason } : null
    case 'rewound':
      return state._tag === 'idle' || state._tag === 'stopped' ? { _tag: 'idle' } : null
    case 'process-lost':
      if (!busy(state)) return null
      return event.resumable ? { _tag: 'idle' } : { _tag: 'stopped', reason: 'error' }
  }
}
