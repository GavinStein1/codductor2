import { afterEach, describe, expect, it, vi } from 'vitest'
import { describeError, invoke } from './bridge.js'

afterEach(() => {
  vi.unstubAllGlobals()
})

/** What the screens show for an error main sends over IPC. */
async function shown(error: unknown) {
  vi.stubGlobal('window', { loadout: { invoke: async () => ({ ok: false, error }), subscribe: () => () => {} } })
  const outcome = await invoke({ _tag: 'catalog.get' })
  return outcome.ok ? null : describeError(outcome.error)
}

describe('describeError', () => {
  it('shows a refusal as main worded it, with no tag in front', async () => {
    expect(await shown({ _tag: 'refused', message: 'A build needs a name' })).toBe('A build needs a name')
  })

  it('puts the tag in front of a failure, whose message can be only its fields', async () => {
    expect(await shown({ _tag: 'failed', error: 'ClassNotFound', message: '{"id":"gone"}' })).toBe('ClassNotFound {"id":"gone"}')
  })
})
