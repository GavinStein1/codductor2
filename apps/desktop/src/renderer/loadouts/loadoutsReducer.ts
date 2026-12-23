import type { BuildItem, ClassItem } from '@loadout/core/ipc'
import { operators, type Build, type BuildId, type Catalog, type Loadout, type LoadoutId, type SkillName } from '@loadout/core/schema'
import type { Notice, Prompt } from '../menu/menu.js'
import { answered, noSaves, sameClass, sent, shownOver, type SaveMsg, type Saves } from '../saves.js'
import {
  ammoLimits,
  buildRows,
  commitEditor,
  effortName,
  moveCursor,
  openEditor,
  pickerView,
  stepIn,
  stepTune,
  type AmmoEditor,
  type AmmoLimit,
  type Editor,
  inBuilds,
  type Picker,
  type PickerFocus,
  type PickerView,
} from './slotEditors.js'

export const tiles = ['primary', 'secondary1', 'secondary2', 'melee', 'operator', 'tactical', 'lethal', 'ammo'] as const
export type Tile = (typeof tiles)[number]
export const tileGroups: ReadonlyArray<ReadonlyArray<Tile>> = [
  ['primary', 'secondary1', 'secondary2', 'melee'],
  ['operator', 'tactical', 'lethal'],
  ['ammo'],
]

export type Focus = { readonly region: 'classes' | 'slots'; readonly picked: number; readonly tile: Tile }

export type Model = {
  readonly classes: ReadonlyArray<ClassItem> | null
  readonly loadError: string | null
  readonly focus: Focus
  readonly notice: Notice | null
  /** Null until main answers `catalog.get`. The pickers offer its models, effort levels, and MCP servers. */
  readonly catalog: Catalog | null
  readonly saving: Saves
  readonly editor: Editor | null
  readonly menu: Menu | null
  /** Null until main answers `builds.list`. The lead model picker's builds column lists them. */
  readonly builds: ReadonlyArray<BuildItem> | null
}

export type Menu = { readonly _tag: 'list'; readonly cursor: number } | { readonly _tag: 'renaming'; readonly text: string } | { readonly _tag: 'deleting' }

export const menuOptions = ['duplicate', 'rename', 'delete'] as const
export type MenuOption = (typeof menuOptions)[number]
export type MenuItem = { readonly option: MenuOption; readonly label: string; readonly note: string | null }

export type Msg =
  | { readonly _tag: 'loaded'; readonly classes: ReadonlyArray<ClassItem>; readonly select?: string; readonly notice?: Notice }
  | { readonly _tag: 'load-failed'; readonly message: string }
  | { readonly _tag: 'focused'; readonly focus: Focus }
  | { readonly _tag: 'failed'; readonly message: string }
  | { readonly _tag: 'catalog-loaded'; readonly catalog: Catalog }
  | { readonly _tag: 'catalog-failed'; readonly message: string }
  | { readonly _tag: 'editor-opened' }
  | { readonly _tag: 'editor-changed'; readonly editor: Editor }
  | { readonly _tag: 'limit-typed'; readonly limit: AmmoLimit; readonly text: string }
  | { readonly _tag: 'editor-cancelled' }
  /** A save moves the screen through `sent`, then `saved` or `save-refused`. */
  | SaveMsg
  | { readonly _tag: 'menu-opened' }
  | { readonly _tag: 'menu-changed'; readonly menu: Menu | null }
  | { readonly _tag: 'menu-typed'; readonly text: string }
  /**
   * Main listed the builds. `select` is a build the lead picker's builds column points at once they load, such as the
   * one just made or renamed.
   */
  | { readonly _tag: 'builds-loaded'; readonly builds: ReadonlyArray<BuildItem>; readonly select?: BuildId; readonly notice?: Notice }

export const init: Model = {
  classes: null,
  loadError: null,
  focus: { region: 'classes', picked: 0, tile: 'primary' },
  notice: null,
  catalog: null,
  saving: noSaves,
  editor: null,
  menu: null,
  builds: null,
}

const clamp = (index: number, count: number) => Math.max(0, Math.min(index, count - 1))

function loadedFocus(focus: Focus, classes: ReadonlyArray<ClassItem>, select: string | undefined): Focus {
  const found = classes.findIndex((c) => c.loadout.id === select)
  return { ...focus, picked: found >= 0 ? found : clamp(focus.picked, classes.length + 1) }
}

/** The selected class as the screen shows it: as last sent to main while it is saving, else the saved class. */
export const shownLoadout = (model: Model): Loadout | undefined => {
  const saved = selectedClass(model)?.loadout
  return saved === undefined ? undefined : shownOver(model.saving, saved)
}

const refused = (model: Model, text: string): Model => ({ ...model, notice: { tone: 'refused', text } })

function opened(model: Model): Editor | string {
  const shown = shownLoadout(model)
  if (shown === undefined) return 'Pick a class first.'
  if (model.catalog === null) return model.loadError ?? 'The catalog is still loading.'
  return openEditor(shown, model.focus.tile, model.catalog)
}

export function update(model: Model, msg: Msg): Model {
  switch (msg._tag) {
    case 'loaded': {
      const classes = msg.classes.filter((c) => c.loadout.source !== 'builtin')
      return { ...model, classes, loadError: null, focus: loadedFocus(model.focus, classes, msg.select), notice: msg.notice ?? model.notice }
    }
    case 'load-failed':
      return { ...model, loadError: msg.message }
    case 'focused':
      // The notice answers the last command, so the next move clears it.
      return { ...model, focus: msg.focus, notice: null }
    case 'failed':
      return refused(model, msg.message)
    case 'catalog-loaded':
      return { ...model, catalog: msg.catalog }
    case 'catalog-failed':
      return { ...model, loadError: model.loadError ?? `The catalog could not be read: ${msg.message}` }
    case 'editor-opened': {
      const editor = opened(model)
      return typeof editor === 'string' ? refused(model, editor) : { ...model, editor, notice: null }
    }
    case 'editor-changed':
      return { ...model, editor: msg.editor, notice: null }
    case 'limit-typed':
      return model.editor?.slot === 'ammo' ? { ...model, editor: { ...model.editor, row: msg.limit, text: { ...model.editor.text, [msg.limit]: msg.text } } } : model
    case 'editor-cancelled':
      return { ...model, editor: null }
    case 'sent':
      return { ...model, saving: sent(model.saving, msg.loadout), editor: null, menu: null, notice: null }
    case 'saved': {
      const { id } = msg.loadout
      const classes = model.classes?.map((c) => (c.loadout.id === id ? { loadout: msg.loadout, problem: null } : c)) ?? null
      return { ...model, classes, saving: answered(model.saving, msg.loadout), notice: { tone: 'done', text: `Saved ${msg.loadout.name}.` } }
    }
    case 'save-refused':
      return refused({ ...model, saving: answered(model.saving, msg.loadout) }, msg.message)
    case 'menu-opened':
      if (selectedClass(model) === undefined) return refused(model, 'Pick a class first.')
      return { ...model, menu: { _tag: 'list', cursor: 0 }, notice: null }
    case 'menu-changed':
      return { ...model, menu: msg.menu }
    case 'menu-typed':
      return model.menu?._tag === 'renaming' ? { ...model, menu: { ...model.menu, text: msg.text } } : model
    case 'builds-loaded':
      return { ...model, builds: msg.builds, editor: buildsLoadedEditor(model.editor, msg.builds, msg.select), notice: msg.notice ?? model.notice }
  }
}

/**
 * The editor once the builds load. A builds column with the keys points at the `select`ed build, or stays at its row
 * held in range, so a delete lands on the build that took its place. Either way a rename or armed delete is over.
 */
function buildsLoadedEditor(editor: Editor | null, builds: ReadonlyArray<BuildItem>, select: BuildId | undefined): Editor | null {
  if (editor === null || editor.slot === 'ammo' || !inBuilds(editor.focus)) return editor
  const found = builds.findIndex((b) => b.build.id === select)
  const row = found >= 0 ? found + 1 : clamp(editor.focus.row, builds.length + 1)
  return { ...editor, focus: { _tag: 'builds', row } }
}

const two = (n: number) => String(n).padStart(2, '0')

export function menuItems(model: Model): ReadonlyArray<MenuItem> {
  return [
    { option: 'duplicate', label: 'DUPLICATE', note: `→ CUSTOM ${two((model.classes?.length ?? 0) + 1)}` },
    { option: 'rename', label: 'RENAME', note: null },
    { option: 'delete', label: 'DELETE', note: null },
  ]
}

export function menuNote(model: Model): Notice | null {
  const shown = shownLoadout(model)
  if (model.menu?._tag !== 'deleting' || shown === undefined) return null
  return { tone: 'refused', text: `↵ again deletes ${shown.name.toUpperCase()}. It cannot be undone. Esc keeps it.` }
}

export function chooseItem(model: Model, index: number): Action | null {
  const item = menuItems(model)[index]
  const shown = shownLoadout(model)
  if (item === undefined || shown === undefined) return null
  switch (item.option) {
    case 'duplicate':
      return { _tag: 'duplicate' }
    case 'rename':
      return { _tag: 'menu', menu: { _tag: 'renaming', text: shown.name } }
    case 'delete':
      return { _tag: 'menu', menu: { _tag: 'deleting' } }
  }
}

/**
 * What Return in the rename field sends to `classes.save`: the class as shown with the typed name, trimmed. Null when
 * the name is unchanged. Main refuses an empty name and one another class holds.
 */
export function renameRequest(model: Model): Loadout | null {
  const shown = shownLoadout(model)
  if (model.menu?._tag !== 'renaming' || shown === undefined) return null
  const name = model.menu.text.trim()
  return name === shown.name ? null : { ...shown, name }
}

export function commitRequest(model: Model): { readonly ok: true; readonly loadout: Loadout } | { readonly ok: false; readonly reason: string } | null {
  const shown = shownLoadout(model)
  if (model.editor === null || shown === undefined || model.catalog === null) return null
  const committed = commitEditor(shown, model.editor, model.catalog, model.builds ?? [])
  return committed.ok && sameClass(committed.loadout, shown) ? null : committed
}

// The lead picker's builds column.

/**
 * What Return on + NEW BUILD sends to `builds.create`: the class's mounts as shown, or why there is nothing to save.
 * Null with no class. Main names the build.
 */
export function newBuildRequest(model: Model): { readonly ok: true; readonly attachments: ReadonlyArray<SkillName> } | { readonly ok: false; readonly reason: string } | null {
  const shown = shownLoadout(model)
  if (shown === undefined) return null
  const { attachments } = shown.primary
  return attachments.length === 0 ? { ok: false, reason: `${shown.name} has no mounts to save. Mount skills in the gunsmith first.` } : { ok: true, attachments }
}

/** The line at the builds column's foot: what the second ⌫ of an armed delete does, else the last command's notice. */
export function buildsNote(model: Model): Notice | null {
  const editor = model.editor
  if (editor?.slot === 'primary' && editor.focus._tag === 'deleting') {
    const row = buildRows(editor.slot, model.builds ?? [])[editor.focus.row]
    if (row?._tag === 'build') return { tone: 'refused', text: `⌫ again deletes ${row.item.build.name.toUpperCase()}. Esc keeps it.` }
  }
  return model.notice
}

// Keys.

export const keys = ['Tab', 'Shift+Tab', 'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Enter', 'Escape', 'Backspace', 'r', 'd', 'c', 't', 'o', 'n'] as const
export type Key = (typeof keys)[number]

/** The keys this screen reads, from a keydown. Anything else stays with the browser, so typing works. */
export function keyOf(e: { readonly key: string; readonly shiftKey: boolean; readonly metaKey: boolean; readonly ctrlKey: boolean; readonly altKey: boolean }): Key | null {
  if (e.altKey) return null
  if (e.metaKey || e.ctrlKey) return null
  if (e.key === 'Tab') return e.shiftKey ? 'Shift+Tab' : 'Tab'
  if (e.shiftKey) return null
  return (keys as ReadonlyArray<string>).includes(e.key) ? (e.key as Key) : null
}

export type Action =
  | { readonly _tag: 'focus'; readonly focus: Focus }
  | { readonly _tag: 'close' }
  /** Open the selected class in the gunsmith. */
  | { readonly _tag: 'gunsmith' }
  | { readonly _tag: 'duplicate' }
  | { readonly _tag: 'create' }
  | { readonly _tag: 'edit' }
  | { readonly _tag: 'editor'; readonly editor: Editor }
  /** Save the class with the picked or typed value, and close the picker or editor. */
  | { readonly _tag: 'commit' }
  /** On the lead model picker: save the class with the focused model, then open it in the gunsmith. */
  | { readonly _tag: 'commit-gunsmith' }
  | { readonly _tag: 'cancel' }
  | { readonly _tag: 'options' }
  | { readonly _tag: 'menu'; readonly menu: Menu | null }
  | { readonly _tag: 'rename' }
  /** The confirming Return of a delete. `id` is the selected class. */
  | { readonly _tag: 'delete'; readonly id: LoadoutId }
  /** Return on + NEW BUILD: save the class's mounts as a new build, and point the builds column at it. */
  | { readonly _tag: 'new-build' }
  /** Return in a build's name field: save `build`, the build under the typed name. */
  | { readonly _tag: 'rename-build'; readonly build: Build }
  /** The second ⌫ of an armed delete. */
  | { readonly _tag: 'delete-build'; readonly id: BuildId }

const changed = (editor: Editor): Action => ({ _tag: 'editor', editor })

/** The ammo editor's keys: Up and Down (and Tab) pick a limit, Return saves, Escape cancels. The rest stay with the caret. */
function ammoKey(editor: AmmoEditor, key: Key): Action | null {
  switch (key) {
    case 'ArrowUp':
    case 'Shift+Tab':
      return changed({ ...editor, row: stepIn(ammoLimits, editor.row, -1) })
    case 'ArrowDown':
    case 'Tab':
      return changed({ ...editor, row: stepIn(ammoLimits, editor.row, 1) })
    case 'Enter':
      return { _tag: 'commit' }
    case 'Escape':
      return { _tag: 'cancel' }
    default:
      return null
  }
}

/**
 * A picker's keys, by where its focus is. In the list, Up and Down move the cursor, T enters the tune rows, and on the
 * lead model picker Right enters the builds column. In the tune rows, Up and Down pick a row, Left and Right step it,
 * and T or Escape go back to the list. In the builds column, Up and Down move, Left goes back to the list, N renames
 * the focused build, and ⌫ arms its delete. From the list, the tune rows, or the builds column, Return equips and
 * returns to the tile, and on the lead model picker R equips and opens the gunsmith. Escape from the list or the builds
 * column leaves with nothing changed.
 */
function pickerKey(picker: Picker, view: PickerView, key: Key): Action | null {
  const focus = picker.focus
  const to = (next: PickerFocus) => changed({ ...picker, focus: next })
  const by = key === 'ArrowUp' || key === 'ArrowLeft' ? -1 : 1
  if (focus._tag === 'renaming') {
    const row = view.builds[focus.row]
    if (key === 'Enter') {
      const name = focus.text.trim()
      if (row?._tag !== 'build' || name === row.item.build.name) return to({ _tag: 'builds', row: focus.row })
      return { _tag: 'rename-build', build: { ...row.item.build, name } }
    }
    if (key === 'Escape') return to({ _tag: 'builds', row: focus.row })
    // Letters, arrows, and Backspace stay with the field's caret.
    return key === 'Tab' || key === 'Shift+Tab' ? changed(picker) : null
  }
  if (focus._tag === 'deleting') {
    const row = view.builds[focus.row]
    // Any key but the second ⌫ keeps the build.
    return key === 'Backspace' && row?._tag === 'build' ? { _tag: 'delete-build', id: row.item.build.id } : to({ _tag: 'builds', row: focus.row })
  }
  if (key === 'r') return picker.slot === 'primary' ? { _tag: 'commit-gunsmith' } : null
  switch (focus._tag) {
    case 'list':
      switch (key) {
        case 'Enter':
          return { _tag: 'commit' }
        case 'Escape':
          return { _tag: 'cancel' }
        case 'ArrowUp':
        case 'ArrowDown':
          return changed(moveCursor(picker, by, view))
        case 'ArrowRight':
          // The column opens on its first build, or on + NEW BUILD when there is none.
          return view.builds.length === 0 ? null : to({ _tag: 'builds', row: Math.min(1, view.builds.length - 1) })
        case 't':
          return view.rows.length === 0 ? null : to({ _tag: 'tune', row: view.rows[0]! })
        default:
          return null
      }
    case 'tune':
      switch (key) {
        case 'Enter':
          return { _tag: 'commit' }
        case 'ArrowUp':
        case 'ArrowDown':
          return to({ _tag: 'tune', row: stepIn(view.rows, focus.row, by) })
        case 'ArrowLeft':
        case 'ArrowRight':
          return changed(stepTune(picker, focus.row, by, view))
        case 't':
        case 'Escape':
          return to({ _tag: 'list' })
        default:
          return null
      }
    case 'builds': {
      const row = view.builds[focus.row]
      const build = row?._tag === 'build' ? row.item.build : null
      switch (key) {
        case 'Enter':
          return build === null ? { _tag: 'new-build' } : { _tag: 'commit' }
        case 'Escape':
          return { _tag: 'cancel' }
        case 'ArrowUp':
        case 'ArrowDown':
          return to({ _tag: 'builds', row: clamp(focus.row + by, view.builds.length) })
        case 'ArrowLeft':
          return to({ _tag: 'list' })
        case 'n':
          return build === null ? null : to({ _tag: 'renaming', row: focus.row, text: build.name })
        case 'Backspace':
          return build === null ? null : to({ _tag: 'deleting', row: focus.row })
        default:
          return null
      }
    }
  }
}

function editorKey(model: Model, editor: Editor, key: Key): Action | null {
  if (editor.slot === 'ammo') return ammoKey(editor, key)
  const shown = shownLoadout(model)
  return model.catalog === null || shown === undefined ? null : pickerKey(editor, pickerView(editor, model.catalog, shown, model.builds ?? []), key)
}

function menuKey(model: Model, menu: Menu, key: Key): Action | null {
  const set = (next: Menu | null): Action => ({ _tag: 'menu', menu: next })
  const back = (option: MenuOption) => set({ _tag: 'list', cursor: menuOptions.indexOf(option) })
  const shown = shownLoadout(model)
  if (shown === undefined) return set(null)
  switch (menu._tag) {
    case 'list':
      if (key === 'ArrowUp' || key === 'ArrowDown') return set({ ...menu, cursor: clamp(menu.cursor + (key === 'ArrowUp' ? -1 : 1), menuOptions.length) })
      if (key === 'Enter') return chooseItem(model, menu.cursor) ?? set(menu)
      return set(key === 'Escape' ? null : menu)
    case 'renaming':
      if (key === 'Enter') return { _tag: 'rename' }
      if (key === 'Escape') return back('rename')
      // Letters and arrows stay with the field's caret.
      return key === 'Tab' || key === 'Shift+Tab' ? set(menu) : null
    case 'deleting':
      if (key === 'Enter') return { _tag: 'delete', id: shown.id }
      return key === 'Escape' ? back('delete') : set(menu)
  }
}

const menuHints: { readonly [T in Menu['_tag']]: ReadonlyArray<Prompt> } = {
  list: [['↑ ↓', 'CHOOSE'], ['↵', 'SELECT'], ['ESC', 'CLOSE']],
  renaming: [['↵', 'SAVE NAME'], ['ESC', 'BACK']],
  deleting: [['↵', 'DELETE FOR GOOD'], ['ESC', 'KEEP']],
}

export function hintsFor(model: Model): ReadonlyArray<Prompt> {
  if (model.menu !== null) return menuHints[model.menu._tag]
  if (model.editor?.slot === 'ammo') return [['↑ ↓', 'ROW'], ['0-9', 'TYPE · EMPTY IS NO LIMIT'], ['↵', 'DONE'], ['ESC', 'CANCEL']]
  const onClass = selectedClass(model) !== undefined
  const enter: Prompt = model.focus.region === 'slots' ? ['↵', 'CHANGE'] : onClass ? ['↵', 'EDIT'] : ['↵', 'CREATE']
  return [
    ['↑ ↓', 'CHOOSE'],
    enter,
    ...(onClass ? [['R', 'GUNSMITH'] as const, ['O', 'CLASS OPTIONS'] as const, ['D', 'DUPLICATE'] as const] : []),
    ['C', 'CREATE'],
    ['ESC', model.focus.region === 'slots' ? 'BACK' : 'MAIN MENU'],
  ]
}

/** The footer's key hints, left and right, for what a picker's keys do where its focus is. */
export type Hints = readonly [ReadonlyArray<readonly [string, string]>, ReadonlyArray<readonly [string, string]>]
export function pickerHints(picker: Picker, view: PickerView): Hints {
  const gunsmith = picker.slot === 'primary' ? [['R', 'EQUIP AND OPEN GUNSMITH'] as const] : []
  const leave = ['ESC', 'BACK, NO CHANGE'] as const
  const focus = picker.focus
  switch (focus._tag) {
    case 'list':
      return [
        [['↑↓', 'CHOOSE'], ...(view.builds.length > 0 ? [['→', 'BUILDS'] as const] : []), ...(view.rows.length > 0 ? [['T', 'TUNE'] as const] : [])],
        [['↵', 'EQUIP AND RETURN'], ...gunsmith, leave],
      ]
    case 'tune':
      return [
        [...(view.rows.length > 1 ? [['↑↓', 'ROW'] as const] : []), ['← →', 'CHANGE'], ['T', 'BACK TO LIST']],
        [['↵', 'EQUIP AND RETURN'], ...gunsmith, ['ESC', 'BACK TO LIST']],
      ]
    case 'builds': {
      const onBuild = view.build !== null
      // + NEW BUILD saves the class's mounts, so on a class with none it has nothing to save.
      const enter = onBuild ? [['↵', 'EQUIP WITH BUILD'] as const] : view.preview.primary.attachments.length > 0 ? [['↵', 'SAVE MOUNTS AS A BUILD'] as const] : []
      return [
        [...(view.builds.length > 1 ? [['↑↓', 'CHOOSE'] as const] : []), ['←', 'MODELS'], ...(onBuild ? [['N', 'RENAME'] as const, ['⌫', 'DELETE'] as const] : [])],
        [...enter, ...gunsmith, leave],
      ]
    }
    case 'renaming':
      return [[], [['↵', 'SAVE NAME'], ['ESC', 'CANCEL']]]
    case 'deleting':
      return [[], [['⌫', 'DELETE FOR GOOD'], ['ESC', 'KEEP']]]
  }
}

const commands: Partial<Record<Key, Action>> = { r: { _tag: 'gunsmith' }, o: { _tag: 'options' }, d: { _tag: 'duplicate' }, c: { _tag: 'create' } }

function plainKey(model: Model, key: Key): Action | null {
  const focus = model.focus
  const to = (next: Partial<Focus>): Action => ({ _tag: 'focus', focus: { ...focus, ...next } })
  const by = key === 'ArrowUp' ? -1 : key === 'ArrowDown' ? 1 : 0
  if (focus.region === 'classes') {
    const count = (model.classes?.length ?? 0) + 1
    if (by !== 0) return to({ picked: clamp(focus.picked + by, count) })
    if (key === 'Enter') return selectedClass(model) === undefined ? { _tag: 'create' } : to({ region: 'slots' })
    if (key === 'Escape') return { _tag: 'close' }
  } else {
    if (by !== 0) return to({ tile: tiles[clamp(tiles.indexOf(focus.tile) + by, tiles.length)]! })
    if (key === 'Enter') return { _tag: 'edit' }
    if (key === 'Escape') return to({ region: 'classes' })
  }
  return commands[key] ?? null
}

export function keymap(model: Model, key: Key): Action | null {
  if (model.menu !== null) return menuKey(model, model.menu, key)
  return model.editor !== null ? editorKey(model, model.editor, key) : plainKey(model, key)
}

export const selectedClass = (model: Model): ClassItem | undefined => model.classes?.[model.focus.picked]

export type TileView = {
  readonly label: string
  /** What the slot holds, empty for an empty slot. Ammo has one value per limit. */
  readonly values: ReadonlyArray<string>
  readonly effort: string | null
  readonly count: number | null
  readonly detail: string | null
}

const words = (camel: string) => camel.replace(/([a-z])([A-Z])/g, '$1 $2').replace('-', ' ').toUpperCase()
const one = (value: string | null | undefined) => (value == null ? [] : [value.toUpperCase()])

export function tileView(loadout: Loadout, tile: Tile): TileView {
  const plain = { effort: null, count: null, detail: null }
  switch (tile) {
    case 'primary': {
      const p = loadout.primary
      return { label: 'PRIMARY WEAPON', values: one(p.model), effort: effortName[p.effort], count: null, detail: `${p.attachments.length} OF 10 MOUNTED` }
    }
    case 'operator':
      return {
        label: 'OPERATOR',
        values: [operators[loadout.operator.pack].name.toUpperCase()],
        effort: null,
        count: null,
        detail: `ALL OF ${operators[loadout.operator.pack].plugin.toUpperCase()} · ${words(loadout.operator.permissions)}`,
      }
    case 'secondary1':
    case 'secondary2': {
      const s = loadout[tile]
      const label = tile === 'secondary1' ? 'SECONDARY WEAPON 1' : 'SECONDARY WEAPON 2'
      return { label, values: one(s?.model), effort: s === null ? null : effortName[s.effort], count: s?.count ?? null, detail: null }
    }
    case 'melee':
      return { label: 'MELEE · FALLBACK', values: one(loadout.melee), ...plain }
    case 'tactical':
    case 'lethal':
      return { label: `${tile.toUpperCase()} · MCP`, values: one(loadout[tile]), ...plain }
    case 'ammo': {
      const { dollars, turns, minutes } = loadout.ammo
      const values = [dollars === null ? null : `$${dollars}`, turns === null ? null : `${turns} TURNS`, minutes === null ? null : `${minutes} MIN`]
      return { label: 'AMMO · HARD LIMITS', values: values.filter((v) => v !== null), ...plain }
    }
  }
}
