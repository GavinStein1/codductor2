import { builtins } from '@loadout/core/builtins'
import type { ClassItem } from '@loadout/core/ipc'
import { LoadoutId, type Loadout } from '@loadout/core/schema'
import { describe, expect, it } from 'vitest'
import {
  hintsFor,
  init,
  keymap,
  menuItems,
  menuNote,
  selectedClass,
  shownLoadout,
  update,
  type Action,
  type Focus,
  type Key,
  type Model,
  type Msg,
} from './loadoutsReducer.js'
import { perform, type Effect } from './screenHarness.js'

const builtIn = (id: string): ClassItem => ({ loadout: builtins.find((c) => c.id === id)!, problem: null })
const mine = (id: string, name: string): Loadout => ({ ...builtIn('feature').loadout, id: LoadoutId.make(id), name, source: 'user' })
const nightShift = mine('night-shift', 'Night shift')
const custom1 = mine('custom-1', 'Custom 1')
/** Main lists built-ins first, then the user's classes. */
const classes: ReadonlyArray<ClassItem> = [builtIn('bug-hunt'), builtIn('feature'), { loadout: nightShift, problem: null }, { loadout: custom1, problem: null }]

function on(index: number, region: Focus['region'] = 'classes', list = classes): Model {
  const m = update(init, { _tag: 'loaded', classes: list })
  return { ...m, focus: { ...m.focus, region, picked: index } }
}

/** One key, run through the screen's controller. Main's answer is a message the test sends. */
function press(model: Model, key: Key): { model: Model; effects: ReadonlyArray<Effect>; action: Action | null } {
  const action = keymap(model, key)
  return { ...(action === null ? { model, effects: [] } : perform(model, action)), action }
}
const keys = (model: Model, ks: ReadonlyArray<Key | Msg>) => ks.reduce((m, k) => (typeof k === 'string' ? press(m, k).model : update(m, k)), model)
const rows = (m: Model) => menuItems(m).map((i) => [i.label, i.note])
const footer = (m: Model) => hintsFor(m).map(([key, label]) => `${key} ${label}`)
const typed = (text: string): Msg => ({ _tag: 'menu-typed', text })

describe('the popup’s rows', () => {
  it('duplicates, naming where the copy lands, renames, and deletes, with no note', () => {
    const m = keys(on(0), ['o'])
    expect(rows(m)).toEqual([
      ['DUPLICATE', '→ CUSTOM 03'],
      ['RENAME', null],
      ['DELETE', null],
    ])
    expect(menuNote(m)).toBeNull()
  })

  it('the cursor opens on the first row and holds at either end', () => {
    const open = keys(on(0), ['o'])
    expect(open.menu).toEqual({ _tag: 'list', cursor: 0 })
    expect(keys(open, ['ArrowUp']).menu).toEqual({ _tag: 'list', cursor: 0 })
    expect(keys(open, ['ArrowDown']).menu).toEqual({ _tag: 'list', cursor: 1 })
    expect(keys(open, ['ArrowDown', 'ArrowDown', 'ArrowDown']).menu).toEqual({ _tag: 'list', cursor: 2 })
    expect(keys(open, ['ArrowDown', 'ArrowDown', 'ArrowUp']).menu).toEqual({ _tag: 'list', cursor: 1 })
  })
})

describe('opening and closing', () => {
  it('O opens it from the classes and the slots', () => {
    for (const region of ['classes', 'slots'] as const) expect(keys(on(1, region), ['o']).menu).toEqual({ _tag: 'list', cursor: 0 })
  })

  it('Escape closes it and leaves the focus where it was', () => {
    for (const region of ['classes', 'slots'] as const) {
      const before = on(1, region)
      const closed = keys(before, ['o', 'ArrowDown', 'Escape'])
      expect(closed.menu).toBeNull()
      expect(closed.focus).toEqual(before.focus)
    }
  })

  it('takes every key it reads while open: nothing behind it moves or leaves', () => {
    const open = keys(on(0), ['o'])
    for (const key of ['ArrowLeft', 'ArrowRight', 'Tab', 'Shift+Tab', 'r', 'd', 'c', 't', 'o'] as const) {
      const after = press(open, key)
      expect(after.action).toEqual({ _tag: 'menu', menu: open.menu })
      expect(after.model.focus).toEqual(open.focus)
    }
  })

  it('+ CREATE A CLASS has no class to open it on', () => {
    expect(keys(on(2), ['o'])).toMatchObject({ menu: null, notice: { tone: 'refused', text: 'Pick a class first.' } })
    expect(keys(on(0, 'classes', classes.slice(0, 2)), ['o'])).toMatchObject({ menu: null, notice: { tone: 'refused', text: 'Pick a class first.' } })
  })
})

describe('duplicate', () => {
  it('Return on DUPLICATE copies the class through the duplicate path, closes the popup, and the copy lands picked', () => {
    const sent = press(keys(on(1), ['o']), 'Enter')
    expect(sent.effects).toEqual([{ _tag: 'classes.duplicate', id: 'custom-1' }])
    expect(sent.model.menu).toBeNull()
    const copy = mine('custom-2', 'Custom 2')
    const landed = update(sent.model, { _tag: 'loaded', classes: [...classes, { loadout: copy, problem: null }], select: 'custom-2', notice: { tone: 'done', text: 'Duplicated Custom 1 as Custom 2.' } })
    expect(selectedClass(landed)?.loadout.id).toBe('custom-2')
  })
})

describe('rename', () => {
  const renaming = () => keys(on(0), ['o', 'ArrowDown', 'Enter'])

  it('Return on RENAME opens the field holding the name, where letters and arrows type', () => {
    expect(renaming().menu).toEqual({ _tag: 'renaming', text: 'Night shift' })
    for (const key of ['d', 'o', 'r', 'c', 't', 'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'] as const) expect(keymap(renaming(), key)).toBeNull()
    expect(keymap(renaming(), 'Tab')).toEqual({ _tag: 'menu', menu: { _tag: 'renaming', text: 'Night shift' } })
  })

  it('Return sends the class with the name trimmed, closes the popup, and the list shows it at once', () => {
    const sent = press(keys(renaming(), [typed('  Late shift  ')]), 'Enter')
    expect(sent.effects).toEqual([{ _tag: 'classes.save', loadout: { ...nightShift, name: 'Late shift' } }])
    expect(sent.model.menu).toBeNull()
    expect(shownLoadout(sent.model)?.name).toBe('Late shift')
    const saved = update(sent.model, { _tag: 'saved', loadout: { ...nightShift, name: 'Late shift' } })
    expect(saved.classes?.map((c) => c.loadout.name)).toEqual(['Late shift', 'Custom 1'])
    expect(saved.notice).toEqual({ tone: 'done', text: 'Saved Late shift.' })
  })

  it('a name main refuses shows its reason, and the list falls back to the saved name', () => {
    for (const [text, reason] of [
      ['Custom 1', 'Another class is already named Custom 1'],
      ['   ', 'A class needs a name'],
    ] as const) {
      const sent = press(keys(renaming(), [typed(text)]), 'Enter')
      expect(sent.effects).toEqual([{ _tag: 'classes.save', loadout: { ...nightShift, name: text.trim() } }])
      const refused = update(sent.model, { _tag: 'save-refused', loadout: { ...nightShift, name: text.trim() }, message: reason })
      expect(shownLoadout(refused)?.name).toBe('Night shift')
      expect(refused.notice).toEqual({ tone: 'refused', text: reason })
    }
  })

  it('Escape goes back to the list on RENAME and sends nothing; Return on the unchanged name closes the popup and sends nothing', () => {
    const back = press(keys(renaming(), [typed('Late shift')]), 'Escape')
    expect(back.effects).toEqual([])
    expect(back.model.menu).toEqual({ _tag: 'list', cursor: 1 })
    const same = press(keys(renaming(), [typed(' Night shift ')]), 'Enter')
    expect(same.effects).toEqual([])
    expect(same.model.menu).toBeNull()
  })
})

describe('delete', () => {
  const armed = () => keys(on(1), ['o', 'ArrowDown', 'ArrowDown', 'Enter'])

  it('Return on DELETE arms it and names the class; nothing is sent yet', () => {
    expect(armed().menu).toEqual({ _tag: 'deleting' })
    expect(menuNote(armed())).toEqual({ tone: 'refused', text: '↵ again deletes CUSTOM 1. It cannot be undone. Esc keeps it.' })
  })

  it('Return again sends classes.delete with the class’s id and closes the popup', () => {
    const sent = press(armed(), 'Enter')
    expect(sent.effects).toEqual([{ _tag: 'classes.delete', id: 'custom-1' }])
    expect(sent.model.menu).toBeNull()
  })

  it('Escape keeps the class and goes back to the list on DELETE; other keys do nothing', () => {
    const kept = press(armed(), 'Escape')
    expect(kept.effects).toEqual([])
    expect(kept.model.menu).toEqual({ _tag: 'list', cursor: 2 })
    expect(selectedClass(kept.model)?.loadout.id).toBe('custom-1')
    for (const key of ['ArrowUp', 'Tab', 'd'] as const) expect(press(armed(), key)).toMatchObject({ effects: [], model: { menu: { _tag: 'deleting' } } })
  })

  it('once main deletes it, the list picks the class at the same place, held in range', () => {
    const after = (index: number, gone: string) => {
      const m = press(keys(on(index), ['o', 'ArrowDown', 'ArrowDown', 'Enter']), 'Enter').model
      return selectedClass(update(m, { _tag: 'loaded', classes: classes.filter((c) => c.loadout.id !== gone) }))?.loadout.id
    }
    expect(after(0, 'night-shift')).toBe('custom-1')
    expect(after(1, 'custom-1')).toBeUndefined()
  })
})

describe('the footer', () => {
  it('reads the popup’s keys in each state', () => {
    const list = keys(on(0), ['o'])
    expect(footer(list)).toEqual(['↑ ↓ CHOOSE', '↵ SELECT', 'ESC CLOSE'])
    expect(footer(keys(list, ['ArrowDown', 'Enter']))).toEqual(['↵ SAVE NAME', 'ESC BACK'])
    expect(footer(keys(list, ['ArrowDown', 'ArrowDown', 'Enter']))).toEqual(['↵ DELETE FOR GOOD', 'ESC KEEP'])
  })
})
