import type { LoadoutId } from '@loadout/core/schema'
import { describeError, type Invoke } from '../bridge.js'
import { saveClass } from '../saves.js'
import { buildRequest, editRequest, type Action, type Model, type Msg } from './gunsmithReducer.js'

/** What the screen hands its controller: the reducer's `dispatch`, the bridge, and the way back to the loadouts screen. */
export type Screen = {
  readonly dispatch: (msg: Msg) => void
  readonly invoke: Invoke
  readonly onClose: (select: LoadoutId) => void
}

/**
 * Runs the gunsmith's actions. `perform` reads an action from a key against `m`, the model it was read from, and talks
 * to main through `invoke`. `load` reads the catalog once, when the screen opens.
 */
export function controller({ dispatch, invoke, onClose }: Screen) {
  const load = () =>
    void invoke({ _tag: 'catalog.get' }).then((outcome) =>
      dispatch(outcome.ok ? { _tag: 'catalog-loaded', catalog: outcome.value } : { _tag: 'catalog-failed', message: describeError(outcome.error) }),
    )

  const perform = (m: Model, action: Action): void => {
    switch (action._tag) {
      case 'focus':
        return dispatch({ _tag: 'focused', focus: action.focus })
      case 'edit': {
        const request = editRequest(m, action.edit)
        if (!request.ok) return dispatch({ _tag: 'failed', message: request.reason })
        return saveClass(invoke, dispatch, request.loadout)
      }
      case 'close':
        return onClose(m.saved.id)
      case 'save-build': {
        const request = buildRequest(m)
        if (!request.ok) return dispatch({ _tag: 'failed', message: request.reason })
        void invoke({ _tag: 'builds.create', attachments: request.attachments }).then((outcome) =>
          dispatch(outcome.ok ? { _tag: 'build-saved', build: outcome.value } : { _tag: 'failed', message: describeError(outcome.error) }),
        )
      }
    }
  }

  return { load, perform }
}
