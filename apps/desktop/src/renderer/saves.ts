import type { Loadout } from '@loadout/core/schema'
import { describeError, type Invoke } from './bridge.js'

/**
 * Classes sent to `classes.save` that main has not answered, by class id. The screen shows each over the class it last
 * had from main.
 */
export type Saves = Readonly<Record<string, Loadout>>

export const noSaves: Saves = {}

/** The three messages a save moves its screen through. Each screen's reducer takes them as they are. */
export type SaveMsg =
  /** `loadout` went to `classes.save`. */
  | { readonly _tag: 'sent'; readonly loadout: Loadout }
  /** Main wrote `loadout`, as it was sent. */
  | { readonly _tag: 'saved'; readonly loadout: Loadout }
  /** Main refused to write `loadout`, for `message`. */
  | { readonly _tag: 'save-refused'; readonly loadout: Loadout; readonly message: string }

export const sameClass = (a: Loadout, b: Loadout) => JSON.stringify(a) === JSON.stringify(b)

export const sent = (saves: Saves, loadout: Loadout): Saves => ({ ...saves, [loadout.id]: loadout })

/** `saves` once main has answered the send of `loadout`: its entry dropped, unless a later send is still on its way. */
export function answered(saves: Saves, loadout: Loadout): Saves {
  const { [loadout.id]: pending, ...others } = saves
  return pending !== undefined && sameClass(pending, loadout) ? others : saves
}

/** The class as the screen shows it: as last sent while main has not answered, else as `saved`. */
export const shownOver = (saves: Saves, saved: Loadout): Loadout => saves[saved.id] ?? saved

/**
 * Sends `loadout` to main, which parses it before the store writes it. The screen shows it at once, and falls back to
 * the saved class with main's reason if main refuses. `then` runs once main has written it.
 */
export function saveClass(invokeCommand: Invoke, dispatch: (msg: SaveMsg) => void, loadout: Loadout, then?: (loadout: Loadout) => void): void {
  dispatch({ _tag: 'sent', loadout })
  void invokeCommand({ _tag: 'classes.save', loadout }).then((outcome) => {
    dispatch(outcome.ok ? { _tag: 'saved', loadout } : { _tag: 'save-refused', loadout, message: describeError(outcome.error) })
    if (outcome.ok) then?.(loadout)
  })
}
