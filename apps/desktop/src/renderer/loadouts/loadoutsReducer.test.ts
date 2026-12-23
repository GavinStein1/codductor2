import { builtins } from '@loadout/core/builtins'
import type { ClassItem } from '@loadout/core/ipc'
import { LoadoutId } from '@loadout/core/schema'
import { describe, expect, it } from 'vitest'
import { hintsFor, init, keymap, keyOf, selectedClass, tiles, tileView, update, type Action, type Focus, type Key, type Model, type Msg } from './loadoutsReducer.js'

const ok = (id: string): ClassItem => ({ loadout: builtins.find((c) => c.id === id)!, problem: null })
const mine = (id: string, name: string): ClassItem => ({ loadout: { ...ok('feature').loadout, id: LoadoutId.make(id), name, source: 'user' }, problem: null })
/** Main lists built-ins first, then the user's classes. */
const classes: ReadonlyArray<ClassItem> = [ok('bug-hunt'), ok('feature'), mine('night-shift', 'Night shift'), { ...mine('broken', 'Broken'), problem: 'Skill docx is not in the catalog' }, mine('custom-1', 'Custom 1')]
const loaded = update(init, { _tag: 'loaded', classes })

function press(model: Model, key: Key): { model: Model; action: Action | null } {
  const action = keymap(model, key)
  return { model: action?._tag === 'focus' ? update(model, { _tag: 'focused', focus: action.focus }) : model, action }
}
const pressAll = (model: Model, steps: ReadonlyArray<Key | Msg>) => steps.reduce((m, s) => (typeof s === 'string' ? press(m, s).model : update(m, s)), model)
const at = (focus: Partial<Focus>): Model => ({ ...loaded, focus: { ...loaded.focus, ...focus } })
const selectedId = (m: Model) => selectedClass(m)?.loadout.id
const listed = (m: Model) => m.classes?.map((c) => c.loadout.id)

describe('keyOf', () => {
  const k = (key: string, mods: Partial<{ shiftKey: boolean; metaKey: boolean; ctrlKey: boolean; altKey: boolean }> = {}) =>
    keyOf({ key, shiftKey: false, metaKey: false, ctrlKey: false, altKey: false, ...mods })
  it('reads the arrows, Return, Escape, and the command letters, and leaves typing and Command keys to the browser', () => {
    expect(k('ArrowDown')).toBe('ArrowDown')
    expect(k('Escape')).toBe('Escape')
    expect(k('r')).toBe('r')
    for (const typed of [k('a'), k('R', { shiftKey: true }), k(' '), k('Enter', { metaKey: true }), k('s', { metaKey: true }), k('ArrowLeft', { altKey: true })])
      expect(typed).toBeNull()
  })
})

describe('the classes', () => {
  it('lists only the custom classes, never a built-in', () => {
    expect(listed(loaded)).toEqual(['night-shift', 'broken', 'custom-1'])
  })

  it('opens on the first class, and Up and Down move through the classes to + CREATE A CLASS, held at either end', () => {
    expect(loaded.focus).toEqual({ region: 'classes', picked: 0, tile: 'primary' })
    expect(selectedId(press(loaded, 'ArrowUp').model)).toBe('night-shift')
    expect(selectedId(pressAll(loaded, ['ArrowDown', 'ArrowDown']))).toBe('custom-1')
    const onCreate = pressAll(loaded, ['ArrowDown', 'ArrowDown', 'ArrowDown', 'ArrowDown'])
    expect(onCreate.focus.picked).toBe(3)
    expect(selectedClass(onCreate)).toBeUndefined()
  })

  it('Return on a class opens its slots on the primary weapon, and Return on + CREATE A CLASS creates one', () => {
    expect(press(loaded, 'Enter').model.focus).toEqual({ region: 'slots', picked: 0, tile: 'primary' })
    expect(press(at({ picked: 3 }), 'Enter').action).toEqual({ _tag: 'create' })
  })

  it('with no custom classes the list is only + CREATE A CLASS, and Return creates one', () => {
    const none = update(init, { _tag: 'loaded', classes: classes.slice(0, 2) })
    expect(listed(none)).toEqual([])
    expect(selectedClass(none)).toBeUndefined()
    expect(press(none, 'Enter').action).toEqual({ _tag: 'create' })
    expect(press(none, 'ArrowDown').model.focus.picked).toBe(0)
  })

  it('Escape goes back to the main menu', () => {
    expect(press(loaded, 'Escape').action).toEqual({ _tag: 'close' })
  })

  it('a duplicate or a new class, once saved, is shown picked with what was done', () => {
    const m = update(loaded, { _tag: 'loaded', classes: [...classes, mine('feature-2', 'Feature 2')], select: 'feature-2', notice: { tone: 'done', text: 'Created Feature 2.' } })
    expect(selectedId(m)).toBe('feature-2')
    expect(m.notice).toEqual({ tone: 'done', text: 'Created Feature 2.' })
    expect(press(m, 'ArrowUp').model.notice).toBeNull()
  })

  it('keeps the pick in range when the list shrinks, landing on the create row at worst', () => {
    expect(update(at({ picked: 2 }), { _tag: 'loaded', classes: classes.slice(0, 4) }).focus.picked).toBe(2)
    expect(update(at({ picked: 3 }), { _tag: 'loaded', classes: classes.slice(0, 3) }).focus.picked).toBe(1)
  })
})

describe('the slots', () => {
  const slots = at({ region: 'slots' })

  it('list the slots in the game’s order, and Up and Down walk them, held at either end', () => {
    expect(tiles).toEqual(['primary', 'secondary1', 'secondary2', 'melee', 'operator', 'tactical', 'lethal', 'ammo'])
    const walked = [slots.focus.tile]
    let m = slots
    for (let i = 0; i < tiles.length; i++) walked.push((m = press(m, 'ArrowDown').model).focus.tile)
    expect(walked).toEqual([...tiles, 'ammo'])
    expect(press(slots, 'ArrowUp').model.focus.tile).toBe('primary')
  })

  it('Return opens the focused slot’s picker or the ammo editor', () => {
    for (const tile of tiles) expect(press(at({ region: 'slots', tile }), 'Enter').action).toEqual({ _tag: 'edit' })
  })

  it('Escape goes back to the classes on the same class, and Escape again goes to the main menu', () => {
    const back = press(at({ region: 'slots', picked: 2, tile: 'lethal' }), 'Escape').model
    expect(back.focus).toMatchObject({ region: 'classes', picked: 2 })
    expect(press(back, 'Escape').action).toEqual({ _tag: 'close' })
  })
})

describe('commands', () => {
  it('R opens the gunsmith, O the class options, D duplicates, and C creates, from the classes and the slots', () => {
    for (const region of ['classes', 'slots'] as const) {
      expect(press(at({ region }), 'r').action).toEqual({ _tag: 'gunsmith' })
      expect(press(at({ region }), 'o').action).toEqual({ _tag: 'options' })
      expect(press(at({ region }), 'd').action).toEqual({ _tag: 'duplicate' })
      expect(press(at({ region }), 'c').action).toEqual({ _tag: 'create' })
    }
  })

  it('the gunsmith returns to the class it saved, picked', () => {
    expect(selectedId(update(init, { _tag: 'loaded', classes, select: 'custom-1' }))).toBe('custom-1')
  })

  it('the footer offers the commands a class takes only on a class, and names where Escape goes', () => {
    const keysOf = (m: Model) => hintsFor(m).map(([key, label]) => `${key} ${label}`)
    expect(keysOf(loaded)).toEqual(['↑ ↓ CHOOSE', '↵ EDIT', 'R GUNSMITH', 'O CLASS OPTIONS', 'D DUPLICATE', 'C CREATE', 'ESC MAIN MENU'])
    expect(keysOf(at({ picked: 3 }))).toEqual(['↑ ↓ CHOOSE', '↵ CREATE', 'C CREATE', 'ESC MAIN MENU'])
    expect(keysOf(at({ region: 'slots' }))).toContain('↵ CHANGE')
    expect(keysOf(at({ region: 'slots' }))).toContain('ESC BACK')
  })
})

describe('tileView', () => {
  it('shows each slot of a class, and an empty slot as empty', () => {
    const feature = ok('feature').loadout
    expect(tileView(feature, 'primary')).toMatchObject({ label: 'PRIMARY WEAPON', values: ['OPUS'], effort: 'HIGH', detail: '4 OF 10 MOUNTED' })
    expect(tileView(feature, 'secondary1')).toMatchObject({ label: 'SECONDARY WEAPON 1', values: ['SONNET'], effort: 'MED', count: 2 })
    expect(tileView(feature, 'secondary2')).toMatchObject({ label: 'SECONDARY WEAPON 2', values: [], count: null })
    expect(tileView(feature, 'operator')).toMatchObject({ values: ['POTETO MODE'], detail: 'ALL OF PSTACK · DEFAULT' })
    expect(tileView({ ...feature, ammo: { dollars: 12, turns: 80, minutes: null } }, 'ammo').values).toEqual(['$12', '80 TURNS'])
  })
})
