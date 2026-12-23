import type { Loadout } from '@loadout/core/schema'
import { useEffect, useLayoutEffect, useReducer, useRef, type ReactNode } from 'react'
import { invoke } from '../bridge.js'
import { ClassSummary, slotArt } from '../menu/ClassSummary.js'
import { row, separator, type MenuRow } from '../menu/menu.js'
import { MenuList } from '../menu/MenuList.js'
import { Backdrop, MenuScreen } from '../menu/MenuScreen.js'
import { AmmoEditor } from './AmmoEditor.js'
import { controller } from './loadoutsController.js'
import { SlotPicker } from './SlotPicker.js'
import { commitEditor, pickerView } from './slotEditors.js'
import {
  buildsNote,
  chooseItem,
  hintsFor,
  init,
  keymap,
  keyOf,
  menuItems,
  menuNote,
  pickerHints,
  selectedClass,
  shownLoadout,
  tileGroups,
  tiles,
  update,
  type Action,
  type Focus,
  type Menu,
  type Model,
  type Msg,
  type Tile,
} from './loadoutsReducer.js'
import './loadouts.css'

type Props = {
  readonly onClose: () => void
  readonly onGunsmith: (loadout: Loadout) => void
  /** The id of the class to select once the list loads, such as the one the gunsmith saved. */
  readonly select: string | null
  readonly target: ReactNode
}

const two = (n: number) => String(n).padStart(2, '0')

const slotWord: { readonly [T in Tile]: string } = {
  primary: 'PRIMARY WEAPON',
  secondary1: 'SECONDARY WEAPON 1',
  secondary2: 'SECONDARY WEAPON 2',
  melee: 'MELEE',
  operator: 'OPERATOR',
  tactical: 'TACTICAL',
  lethal: 'LETHAL',
  ammo: 'AMMO',
}

const slotAbout: { readonly [T in Tile]: string } = {
  primary: 'The lead model. It runs the session and carries the skills the gunsmith mounts.',
  secondary1: 'A subagent model, and how many of it may run at once.',
  secondary2: 'A second subagent model, and how many of it may run at once.',
  melee: 'The fallback model, for when the lead model is not available.',
  operator: 'The skill pack and the permission mode the session runs under.',
  tactical: 'An MCP server the session can call.',
  lethal: 'A second MCP server the session can call.',
  ammo: 'Hard limits. The run stops at the first one it reaches.',
}

const createId = 'create'
const classId = (id: string) => `class-${id}`

const slotRows: ReadonlyArray<MenuRow> = tileGroups.flatMap((group, i) => [...(i === 0 ? [] : [separator(`after-${tileGroups[i - 1]!.at(-1)}`)]), ...group.map((t) => row(t, slotWord[t]))])

function listOf(model: Model): { readonly rows: ReadonlyArray<MenuRow>; readonly focused: string } {
  if (model.focus.region === 'slots') return { rows: slotRows, focused: model.focus.tile }
  const classes = model.classes ?? []
  const rows = classes.map((c) => row(classId(c.loadout.id), (model.saving[c.loadout.id] ?? c.loadout).name, c.problem !== null))
  const picked = classes[model.focus.picked]
  return {
    rows: [...rows, ...(rows.length > 0 ? [separator('before-create')] : []), row(createId, '+ CREATE A CLASS')],
    focused: picked === undefined ? createId : classId(picked.loadout.id),
  }
}

function aboutOf(model: Model): { readonly label: string; readonly text: string } | null {
  if (model.classes === null) return { label: 'CREATE A CLASS', text: model.loadError ?? 'Loading your classes.' }
  if (model.focus.region === 'slots') return { label: slotWord[model.focus.tile], text: slotAbout[model.focus.tile] }
  const picked = selectedClass(model)
  if (picked === undefined) {
    const text = model.classes.length === 0 ? 'No custom classes yet. Return makes one from nothing.' : 'Return makes a new class from nothing, ready to edit.'
    return { label: 'CREATE A CLASS', text }
  }
  return { label: `CUSTOM ${two(model.focus.picked + 1)}`, text: picked.problem ?? 'Return opens its slots. O renames, duplicates, or deletes it.' }
}

function ClassMenu({ model, menu, dispatch, perform }: { model: Model; menu: Menu; dispatch: (msg: Msg) => void; perform: (action: Action) => void }) {
  const field = useRef<HTMLInputElement>(null)
  useLayoutEffect(() => {
    field.current?.focus({ preventScroll: true })
    field.current?.select()
  }, [menu._tag])
  const note = menuNote(model)
  const at: Record<Menu['_tag'], number> = { list: menu._tag === 'list' ? menu.cursor : -1, renaming: 1, deleting: 2 }
  return (
    <>
      <div className="mw2-scrim" onClick={() => dispatch({ _tag: 'menu-changed', menu: null })} />
      <div className="mw2-popup lo-menu" role="menu" data-menu={menu._tag}>
        <div className="mw2-popup-title">{shownLoadout(model)?.name.toUpperCase()}</div>
        {menuItems(model).map((item, i) => {
          const cls = ['lo-menu-item', i === at[menu._tag] && 'selected', menu._tag === 'deleting' && item.option === 'delete' && 'armed']
          return (
            <div
              key={item.option}
              role="menuitem"
              className={cls.filter(Boolean).join(' ')}
              data-option={item.option}
              onClick={() => {
                const action = menu._tag === 'list' ? chooseItem(model, i) : null
                if (action !== null) perform(action)
              }}
            >
              {menu._tag === 'renaming' && item.option === 'rename' ? (
                <input
                  ref={field}
                  className="lo-menu-field"
                  aria-label="Class name"
                  value={menu.text}
                  spellCheck={false}
                  onChange={(e) => dispatch({ _tag: 'menu-typed', text: e.target.value })}
                />
              ) : (
                <>
                  {item.note !== null && <span className="lo-menu-note">{item.note}</span>}
                  <span className="lo-menu-label">{item.label}</span>
                </>
              )}
            </div>
          )
        })}
        {note !== null && <div className={`lo-menu-foot ${note.tone}`}>{note.text}</div>}
      </div>
    </>
  )
}

export function Loadouts({ onClose, onGunsmith, select, target }: Props) {
  const [model, dispatch] = useReducer(update, init)

  const { load, perform } = controller({ dispatch, invoke, onClose, onGunsmith })
  useEffect(() => load(select), [])

  const listRef = useRef<HTMLDivElement>(null)
  // The model owns focus. The DOM follows it.
  useLayoutEffect(() => {
    if (model.editor?.slot !== 'ammo' && model.menu?._tag !== 'renaming') listRef.current?.focus({ preventScroll: true })
  }, [model.focus.region, model.editor?.slot, model.menu?._tag])

  const latest = useRef(model)
  latest.current = model
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const key = keyOf(e)
      if (key === null) return
      const m = latest.current
      const action = keymap(m, key)
      if (action === null) return
      e.preventDefault()
      perform(m, action)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose, onGunsmith])

  const current = shownLoadout(model)

  if (model.editor !== null && model.editor.slot !== 'ammo' && model.catalog !== null && current !== undefined) {
    const picker = model.editor
    const view = pickerView(picker, model.catalog, current, model.builds ?? [])
    return (
      <Backdrop screen="picker">
        <SlotPicker
          picker={picker}
          catalog={model.catalog}
          loadout={current}
          builds={model.builds}
          art={slotArt(view.preview, picker.slot, 'hero')}
          hints={pickerHints(picker, view)}
          note={buildsNote(model)}
          onChange={(editor) => dispatch({ _tag: 'editor-changed', editor })}
          onEquip={() => perform(model, { _tag: 'commit' })}
          onNewBuild={() => perform(model, { _tag: 'new-build' })}
        />
      </Backdrop>
    )
  }

  const preview = model.editor?.slot !== 'ammo' || current === undefined || model.catalog === null ? null : commitEditor(current, model.editor, model.catalog, model.builds ?? [])
  const shownClass = preview?.ok ? preview.loadout : current
  const { rows, focused } = listOf(model)
  const slots = model.focus.region === 'slots'

  const onChoose = (id: string) => {
    if (model.editor !== null) return
    const classes = model.classes ?? []
    const focus: Focus = slots
      ? { ...model.focus, tile: tiles.find((t) => t === id) ?? model.focus.tile }
      : { ...model.focus, picked: id === createId ? classes.length : classes.findIndex((c) => classId(c.loadout.id) === id) }
    const moved = { ...model, focus }
    dispatch({ _tag: 'focused', focus })
    const action = keymap(moved, 'Enter')
    if (action !== null) perform(moved, action)
  }

  return (
    <MenuScreen
      screen={slots ? 'classes-slots' : 'classes'}
      label={slots ? `CREATE A CLASS · CUSTOM ${two(model.focus.picked + 1)}` : 'MAIN MENU'}
      title={slots && current !== undefined ? current.name : 'CREATE A CLASS'}
      list={<MenuList listRef={listRef} rows={rows} focused={focused} onChoose={onChoose} />}
      description={aboutOf(model)}
      notice={model.notice}
      prompts={hintsFor(model)}
      target={target}
      overlay={model.menu === null ? undefined : <ClassMenu model={model} menu={model.menu} dispatch={dispatch} perform={(action) => perform(model, action)} />}
    >
      {shownClass !== undefined ? (
        <ClassSummary
          loadout={shownClass}
          focused={slots ? model.focus.tile : null}
          ammoEditor={
            model.editor?.slot !== 'ammo' ? undefined : (
              <AmmoEditor
                editor={model.editor}
                onChange={(editor) => dispatch({ _tag: 'editor-changed', editor })}
                onType={(limit, text) => dispatch({ _tag: 'limit-typed', limit, text })}
                onCommit={() => perform(model, { _tag: 'commit' })}
                onCancel={() => dispatch({ _tag: 'editor-cancelled' })}
              />
            )
          }
        />
      ) : (
        model.classes !== null && (
          <div className="mw2-empty" data-empty>
            <div className="mw2-label">CUSTOM {two(model.classes.length + 1)}</div>
            <div className="mw2-empty-title">NEW CLASS</div>
            <div className="mw2-empty-text">A class from nothing: Opus as the lead model, no skills, no servers, and no limits. Return makes it, then open it to change every slot.</div>
          </div>
        )
      )}
    </MenuScreen>
  )
}
