import { PermissionRequestId } from '@loadout/core/ipc'
import { Result } from 'effect'
import { describe, expect, it } from 'vitest'
import { IllegalTransition, transition, type SessionEvent, type SessionState } from './machine.js'

const p1 = PermissionRequestId.make('p1')
const p2 = PermissionRequestId.make('p2')

const states: Record<string, SessionState> = {
  creating: { _tag: 'creating' },
  idle: { _tag: 'idle' },
  running: { _tag: 'running' },
  'needs-you(p1)': { _tag: 'needs-you', requests: [p1] },
  'needs-you(p1,p2)': { _tag: 'needs-you', requests: [p1, p2] },
  'stopped(time)': { _tag: 'stopped', reason: 'time' },
  archived: { _tag: 'archived' },
}

const events: Record<string, SessionEvent> = {
  created: { _tag: 'created' },
  sent: { _tag: 'sent' },
  woke: { _tag: 'woke' },
  'asked(p1)': { _tag: 'permission-asked', requestId: p1 },
  'asked(p2)': { _tag: 'permission-asked', requestId: p2 },
  'answered(p1)': { _tag: 'permission-answered', requestId: p1 },
  'turn-finished': { _tag: 'turn-finished' },
  'stopped(max-turns)': { _tag: 'stopped', reason: 'max-turns' },
  'lost(resumable)': { _tag: 'process-lost', resumable: true },
  'lost(gone)': { _tag: 'process-lost', resumable: false },
  rewound: { _tag: 'rewound' },
  archived: { _tag: 'archived' },
}

/** Every legal move, from the diagram in IMPLEMENTATION.md. Any pair not listed must be rejected. */
const legal: Record<string, Record<string, SessionState>> = {
  creating: { created: states.idle! },
  idle: { sent: states.running!, woke: states.running!, rewound: states.idle! },
  running: {
    'asked(p1)': states['needs-you(p1)']!,
    'asked(p2)': { _tag: 'needs-you', requests: [p2] },
    'turn-finished': states.idle!,
    'stopped(max-turns)': { _tag: 'stopped', reason: 'max-turns' },
    'lost(resumable)': states.idle!,
    'lost(gone)': { _tag: 'stopped', reason: 'error' },
  },
  'needs-you(p1)': {
    'asked(p2)': states['needs-you(p1,p2)']!,
    'answered(p1)': states.running!,
    'stopped(max-turns)': { _tag: 'stopped', reason: 'max-turns' },
    'lost(resumable)': states.idle!,
    'lost(gone)': { _tag: 'stopped', reason: 'error' },
  },
  'needs-you(p1,p2)': {
    'answered(p1)': { _tag: 'needs-you', requests: [p2] },
    'stopped(max-turns)': { _tag: 'stopped', reason: 'max-turns' },
    'lost(resumable)': states.idle!,
    'lost(gone)': { _tag: 'stopped', reason: 'error' },
  },
  'stopped(time)': { sent: states.running!, rewound: states.idle! },
  archived: {},
}

describe('transition', () => {
  for (const [stateName, state] of Object.entries(states)) {
    for (const [eventName, event] of Object.entries(events)) {
      const expected = eventName === 'archived' ? states.archived! : legal[stateName]![eventName]
      it(`${stateName} + ${eventName} -> ${expected === undefined ? 'rejected' : expected._tag}`, () => {
        const result = transition(state, event)
        if (expected === undefined) {
          expect(Result.isFailure(result) && result.failure).toBeInstanceOf(IllegalTransition)
        } else {
          expect(result).toEqual(Result.succeed(expected))
        }
      })
    }
  }

  it('a send continues a workspace stopped for any reason, and a stopped workspace never wakes', () => {
    for (const reason of ['success', 'max-turns', 'max-budget', 'time', 'interrupted', 'error'] as const) {
      const stopped: SessionState = { _tag: 'stopped', reason }
      expect(transition(stopped, { _tag: 'sent' })).toEqual(Result.succeed({ _tag: 'running' }))
      expect(Result.isFailure(transition(stopped, { _tag: 'woke' }))).toBe(true)
    }
  })

  it('stopped carries every stop reason it is given', () => {
    for (const reason of ['success', 'max-turns', 'max-budget', 'time', 'interrupted', 'error'] as const) {
      expect(transition(states.running!, { _tag: 'stopped', reason })).toEqual(Result.succeed({ _tag: 'stopped', reason }))
    }
  })
})
