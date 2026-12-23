import type { Build, BuildId, Loadout } from '@loadout/core/schema'
import { describeError, type Invoke, type Outcome } from '../bridge.js'
import { saveClass } from '../saves.js'
import { buildsList } from './slotEditors.js'
import { commitRequest, newBuildRequest, renameRequest, selectedClass, shownLoadout, type Action, type Model, type Msg } from './loadoutsReducer.js'

/** What the screen hands its controller: the reducer's `dispatch`, the bridge, and the app's two exits. */
export type Screen = {
  readonly dispatch: (msg: Msg) => void
  readonly invoke: Invoke
  readonly onClose: () => void
  readonly onGunsmith: (loadout: Loadout) => void
}

/**
 * Runs the loadouts screen's actions. `perform` reads an action from a key or a click against `m`, the model it was
 * read from, and talks to main through `invoke`. `load` reads the lists main holds, once, when the screen opens.
 */
export function controller({ dispatch, invoke, onClose, onGunsmith }: Screen) {
  const list = (select: string | null, notice?: string) =>
    invoke({ _tag: 'classes.list' }).then((outcome) =>
      dispatch(
        outcome.ok
          ? { _tag: 'loaded', classes: outcome.value, ...(select !== null && { select }), ...(notice !== undefined && { notice: { tone: 'done', text: notice } }) }
          : { _tag: 'load-failed', message: describeError(outcome.error) },
      ),
    )
  /** Lists the builds again after a build command. `select` is a build for the builds column to point at. */
  const listBuilds = (select?: BuildId, notice?: string) =>
    invoke({ _tag: 'builds.list' }).then((outcome) =>
      dispatch(
        outcome.ok
          ? { _tag: 'builds-loaded', builds: outcome.value, ...(select !== undefined && { select }), ...(notice !== undefined && { notice: { tone: 'done', text: notice } }) }
          : { _tag: 'failed', message: `The builds could not be read: ${describeError(outcome.error)}` },
      ),
    )

  const load = (select: string | null) => {
    void list(select)
    void listBuilds()
    void invoke({ _tag: 'catalog.get' }).then((outcome) =>
      dispatch(outcome.ok ? { _tag: 'catalog-loaded', catalog: outcome.value } : { _tag: 'catalog-failed', message: describeError(outcome.error) }),
    )
  }

  const add = (made: Promise<Outcome<Loadout>>, done: (loadout: Loadout) => string) =>
    void made.then(async (outcome) => {
      if (!outcome.ok) return dispatch({ _tag: 'failed', message: describeError(outcome.error) })
      const saved = await invoke({ _tag: 'classes.save', loadout: outcome.value })
      if (!saved.ok) return dispatch({ _tag: 'failed', message: describeError(saved.error) })
      await list(outcome.value.id, done(outcome.value))
    })
  const duplicate = (m: Model) => {
    const selected = selectedClass(m)
    if (selected !== undefined) add(invoke({ _tag: 'classes.duplicate', id: selected.loadout.id }), (l) => `Duplicated ${selected.loadout.name} as ${l.name}.`)
  }
  const create = () => add(invoke({ _tag: 'classes.create' }), (l) => `Created ${l.name}.`)
  /** Opens the class as shown, so a save still on its way is not lost to the gunsmith's next mount. */
  const gunsmith = (m: Model) => {
    const shown = shownLoadout(m)
    if (shown !== undefined) onGunsmith(shown)
  }
  const save = (loadout: Loadout, then?: (loadout: Loadout) => void) => saveClass(invoke, dispatch, loadout, then)
  /** Return in a picker or the ammo editor. `then` runs with the class once main has written it, or at once with the class as shown when there was nothing to send. */
  const commit = (m: Model, then?: (loadout: Loadout) => void) => {
    const request = commitRequest(m)
    if (request === null) {
      dispatch({ _tag: 'editor-cancelled' })
      const shown = shownLoadout(m)
      if (shown !== undefined) then?.(shown)
      return
    }
    if (!request.ok) return dispatch({ _tag: 'failed', message: request.reason })
    save(request.loadout, then)
  }
  const rename = (m: Model) => {
    const loadout = renameRequest(m)
    if (loadout === null) dispatch({ _tag: 'menu-changed', menu: null })
    else save(loadout)
  }
  const remove = (m: Model, id: Loadout['id']) => {
    const name = shownLoadout(m)?.name ?? id
    dispatch({ _tag: 'menu-changed', menu: null })
    dispatch({ _tag: 'focused', focus: { ...m.focus, region: 'classes' } })
    void invoke({ _tag: 'classes.delete', id }).then((outcome) =>
      outcome.ok ? list(null, `Deleted ${name}.`) : dispatch({ _tag: 'failed', message: describeError(outcome.error) }),
    )
  }

  /** Return on + NEW BUILD: main saves the class's mounts as a build under the first free name, and the column points at it. */
  const newBuild = (m: Model) => {
    const request = newBuildRequest(m)
    if (request === null) return
    if (!request.ok) return dispatch({ _tag: 'failed', message: request.reason })
    void invoke({ _tag: 'builds.create', attachments: request.attachments }).then((outcome) =>
      outcome.ok ? listBuilds(outcome.value.id, `Saved as ${outcome.value.name}.`) : dispatch({ _tag: 'failed', message: describeError(outcome.error) }),
    )
  }
  /** Return in a build's name field. The field stays open until main answers, so a refused name can be fixed. */
  const renameBuild = (build: Build) =>
    void invoke({ _tag: 'builds.save', build }).then((outcome) =>
      outcome.ok ? listBuilds(build.id, `Renamed to ${build.name}.`) : dispatch({ _tag: 'failed', message: describeError(outcome.error) }),
    )
  /** The second ⌫. The delete disarms at once, and the column stays at the row, landing on the build that took its place. */
  const deleteBuild = (m: Model, id: BuildId) => {
    const name = m.builds?.find((b) => b.build.id === id)?.build.name ?? id
    if (m.editor !== null && m.editor.slot !== 'ammo') dispatch({ _tag: 'editor-changed', editor: buildsList(m.editor) })
    void invoke({ _tag: 'builds.delete', id }).then((outcome) =>
      outcome.ok ? listBuilds(undefined, `Deleted ${name}.`) : dispatch({ _tag: 'failed', message: describeError(outcome.error) }),
    )
  }

  const perform = (m: Model, action: Action): void => {
    switch (action._tag) {
      case 'focus':
        return dispatch({ _tag: 'focused', focus: action.focus })
      case 'close':
        return onClose()
      case 'gunsmith':
        return gunsmith(m)
      case 'duplicate':
        dispatch({ _tag: 'menu-changed', menu: null })
        return duplicate(m)
      case 'create':
        return create()
      case 'edit':
        return dispatch({ _tag: 'editor-opened' })
      case 'editor':
        return dispatch({ _tag: 'editor-changed', editor: action.editor })
      case 'commit':
        return commit(m)
      case 'commit-gunsmith':
        // The gunsmith opens on the class main wrote, so it shows the new lead model.
        return commit(m, onGunsmith)
      case 'cancel':
        return dispatch({ _tag: 'editor-cancelled' })
      case 'options':
        return dispatch({ _tag: 'menu-opened' })
      case 'menu':
        return dispatch({ _tag: 'menu-changed', menu: action.menu })
      case 'rename':
        return rename(m)
      case 'delete':
        return remove(m, action.id)
      case 'new-build':
        return newBuild(m)
      case 'rename-build':
        return renameBuild(action.build)
      case 'delete-build':
        return deleteBuild(m, action.id)
    }
  }

  return { load, perform }
}
