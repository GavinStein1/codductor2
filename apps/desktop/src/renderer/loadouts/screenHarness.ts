import type { Command } from '@loadout/core/ipc'
import type { Loadout } from '@loadout/core/schema'
import type { Invoke, Outcome } from '../bridge.js'
import { controller } from './loadoutsController.js'
import { update, type Action, type Model } from './loadoutsReducer.js'

/** What reached main, or the screen the action left for. */
export type Effect = Command | { readonly _tag: 'left'; readonly by: 'close' } | { readonly _tag: 'left'; readonly by: 'gunsmith'; readonly loadout: Loadout }

/** A reply for `command`, or undefined to leave main silent. */
export type Replies = (command: Command) => Outcome<unknown> | undefined

/**
 * One action run through the screen's real controller against a fake main. By default main never answers, so a test
 * sends the answer as a message. With `replies`, main answers, and `settled()` waits for the screen to take the answers.
 */
export function perform(model: Model, action: Action, replies: Replies = () => undefined) {
  let current = model
  const effects: Effect[] = []
  const invoke = ((command: Command) => {
    effects.push(command)
    const reply = replies(command)
    return reply === undefined ? new Promise(() => {}) : Promise.resolve(reply)
  }) as Invoke
  controller({
    dispatch: (msg) => {
      current = update(current, msg)
    },
    invoke,
    onClose: () => effects.push({ _tag: 'left', by: 'close' }),
    onGunsmith: (loadout) => effects.push({ _tag: 'left', by: 'gunsmith', loadout }),
  }).perform(model, action)
  const snapshot = () => ({ model: current, effects: [...effects] })
  return { ...snapshot(), settled: async () => (await new Promise((r) => setTimeout(r, 0)), snapshot()) }
}

export const ok = (value: unknown = undefined): Outcome<unknown> => ({ ok: true, value })
