import { WorkspaceId, type WorkspaceState } from '@loadout/core/ipc'
import { describe, expect, it } from 'vitest'
import { statesOf, turnEnded } from './hitmarker.js'

const a = WorkspaceId.make('a')
const b = WorkspaceId.make('b')
const list = (...states: ReadonlyArray<readonly [WorkspaceId, WorkspaceState]>) => states.map(([id, state]) => ({ id, state }))

describe('turnEnded', () => {
  it('fires when a running workspace turns idle, selected or not', () => {
    expect(turnEnded(statesOf(list([a, 'idle'], [b, 'running'])), list([a, 'idle'], [b, 'idle']))).toBe(true)
  })

  it('stays quiet on the first list, so launching the app is silent', () => {
    expect(turnEnded(statesOf([]), list([a, 'idle']))).toBe(false)
  })

  it('stays quiet when a deploy finishes creating, or a run stops or waits on a permission', () => {
    expect(turnEnded(statesOf(list([a, 'creating'])), list([a, 'idle']))).toBe(false)
    expect(turnEnded(statesOf(list([a, 'running'])), list([a, 'stopped']))).toBe(false)
    expect(turnEnded(statesOf(list([a, 'running'])), list([a, 'needs-you']))).toBe(false)
  })

  it('stays quiet while a workspace stays idle', () => {
    expect(turnEnded(statesOf(list([a, 'idle'])), list([a, 'idle']))).toBe(false)
  })
})
