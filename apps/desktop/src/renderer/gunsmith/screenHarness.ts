import type { Command } from '@loadout/core/ipc'
import type { Invoke } from '../bridge.js'
import { controller } from './gunsmithController.js'
import { update, type Action, type Model } from './gunsmithReducer.js'

/** What reached main, or the screen the action left for. */
export type Effect = Command | { readonly _tag: 'left'; readonly select: string }

/** One action run through the gunsmith's real controller against a fake main that never answers. A test sends the answer as a message. */
export function perform(model: Model, action: Action): { model: Model; effects: ReadonlyArray<Effect> } {
  let current = model
  const effects: Effect[] = []
  controller({
    dispatch: (msg) => {
      current = update(current, msg)
    },
    invoke: ((command: Command) => (effects.push(command), new Promise(() => {}))) as Invoke,
    onClose: (select) => effects.push({ _tag: 'left', select }),
  }).perform(model, action)
  return { model: current, effects }
}
