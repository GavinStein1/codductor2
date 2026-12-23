import { builtins } from '@loadout/core/builtins'
import type { ClassItem } from '@loadout/core/ipc'
import { Catalog, LoadoutId, McpServerName, ModelAlias, type Loadout } from '@loadout/core/schema'
import { Schema } from 'effect'
import { describe, expect, it } from 'vitest'
import {
  hintsFor,
  init,
  keymap,
  pickerHints,
  shownLoadout,
  tileView,
  update,
  type Key,
  type Model,
  type Msg,
  type Tile,
} from './loadoutsReducer.js'
import { ok, perform, type Effect } from './screenHarness.js'
import { pickerView, registry, type Picker } from './slotEditors.js'

const catalog = Schema.decodeUnknownSync(Catalog)({
  models: [
    { alias: 'opus', efforts: ['low', 'medium', 'high', 'xhigh', 'max'] },
    { alias: 'sonnet', efforts: ['low', 'medium', 'high'] },
    { alias: 'haiku', efforts: ['low'] },
    // No effort levels: a fallback can name it, the primary and a secondary cannot.
    { alias: 'claude-haiku-4-5', efforts: [] },
  ],
  skills: [],
  mcpServers: ['codegraph', 'paper'],
})

/** Feature's primary, Opus high with four mounts, and every other slot empty. */
const custom: Loadout = { ...builtins.find((c) => c.id === 'feature')!, id: LoadoutId.make('custom-1'), name: 'Custom 1', source: 'user', secondary1: null }
/** A class holding a model or server in every slot, so each list has notes to show. */
const kit: Loadout = {
  ...custom,
  secondary1: { model: ModelAlias.make('sonnet'), effort: 'medium', count: 2 },
  secondary2: { model: ModelAlias.make('haiku'), effort: 'low', count: 1 },
  melee: ModelAlias.make('claude-haiku-4-5'),
  tactical: McpServerName.make('codegraph'),
}

function on(tile: Tile, loadout: Loadout = custom): Model {
  const classes: ReadonlyArray<ClassItem> = [...builtins.map((l) => ({ loadout: l, problem: null })), { loadout, problem: null }]
  const m = [{ _tag: 'loaded', classes } as Msg, { _tag: 'catalog-loaded', catalog } as Msg].reduce(update, init)
  return { ...m, focus: { ...m.focus, region: 'slots', tile } }
}

/** One key, run through the screen's controller. A save is sent and left unanswered: a test answers it with `saved` or `save-refused`. */
function press(model: Model, key: Key): { model: Model; effects: ReadonlyArray<Effect> } {
  const action = keymap(model, key)
  return action === null ? { model, effects: [] } : perform(model, action)
}
const keys = (model: Model, ks: ReadonlyArray<Key | Msg>) => ks.reduce((m, k) => (typeof k === 'string' ? press(m, k).model : update(m, k)), model)
/** The keys, then the effects of the last one. */
const sends = (model: Model, ks: ReadonlyArray<Key>) => press(keys(model, ks.slice(0, -1)), ks.at(-1)!)
const shown = (m: Model) => shownLoadout(m)!
const savedClass = (m: Model) => m.classes?.find((c) => c.loadout.id === 'custom-1')?.loadout
const picker = (m: Model) => m.editor as Picker
const view = (m: Model) => pickerView(picker(m), catalog, shown(m), m.builds ?? [])
/** Each option of the open picker as its label and note. */
const listed = (m: Model) => view(m).options.map((o) => [o.label, o.note])
const sides = (m: Model) => pickerHints(picker(m), view(m)).map((side) => side.map(([key, label]) => `${key} ${label}`))

const pickerTiles = ['primary', 'operator', 'secondary1', 'secondary2', 'melee', 'tactical', 'lethal'] as const

describe('opening a picker', () => {
  it('Return on any tile but ammo opens that slot’s list, the cursor on the option the class holds and the list focused', () => {
    expect(keys(on('melee'), ['Enter']).editor).toMatchObject({ slot: 'melee', cursor: 0, focus: { _tag: 'list' } })
    expect(keys(on('secondary2', kit), ['Enter']).editor).toMatchObject({ slot: 'secondary2', cursor: 3, focus: { _tag: 'list' } })
    expect(keys(on('operator'), ['Enter']).editor).toMatchObject({ slot: 'operator', cursor: 0 })
  })

  it('Return on the primary opens the lead model picker, not the gunsmith, and R on the grid still opens the gunsmith', () => {
    expect(keymap(on('primary'), 'Enter')).toEqual({ _tag: 'edit' })
    expect(keys(on('primary'), ['Enter']).editor).toMatchObject({ slot: 'primary', cursor: 0, focus: { _tag: 'list' }, tune: { effort: 'high' } })
    expect(press(on('primary'), 'r').effects).toEqual([{ _tag: 'left', by: 'gunsmith', loadout: custom }])
  })


  it('waits for the catalog, whose models and servers the pickers offer', () => {
    const m = { ...on('melee'), catalog: null }
    expect(press(m, 'Enter').model).toMatchObject({ editor: null, notice: { tone: 'refused', text: 'The catalog is still loading.' } })
  })

  it('names the slot and what it holds in the header', () => {
    expect(pickerTiles.map((s) => [registry[s].title, registry[s].subtitle])).toEqual([
      ['PRIMARY WEAPON', 'LEAD MODEL'],
      ['OPERATOR', 'SKILL PACK'],
      ['SECONDARY WEAPON 1', 'WORKER MODEL'],
      ['SECONDARY WEAPON 2', 'REVIEWER MODEL'],
      ['MELEE', 'FALLBACK MODEL'],
      ['TACTICAL', 'MCP SERVER'],
      ['LETHAL', 'MCP SERVER'],
    ])
  })
})

describe('each slot’s options', () => {
  const open = (tile: Tile) => keys(on(tile, kit), ['Enter'])

  it('primary: the models with effort levels, each noted where else the class holds it', () => {
    expect(listed(open('primary'))).toEqual([
      ['OPUS', '✓ EQUIPPED'],
      ['SONNET', 'IN SECONDARY 1'],
      ['HAIKU', 'IN SECONDARY 2'],
    ])
  })

  it('secondaries: none, then the models with effort levels', () => {
    expect(listed(open('secondary1'))).toEqual([
      ['NONE', 'EMPTY'],
      ['OPUS', 'LEAD MODEL'],
      ['SONNET', '✓ EQUIPPED'],
      ['HAIKU', 'IN SECONDARY 2'],
    ])
    expect(listed(open('secondary2'))).toEqual([
      ['NONE', 'EMPTY'],
      ['OPUS', 'LEAD MODEL'],
      ['SONNET', 'IN SECONDARY 1'],
      ['HAIKU', '✓ EQUIPPED'],
    ])
  })

  it('melee: none, then every model, one with no effort levels included, the lead model noted before main refuses it', () => {
    expect(listed(open('melee'))).toEqual([
      ['NONE', 'EMPTY'],
      ['OPUS', 'LEAD MODEL'],
      ['SONNET', 'IN SECONDARY 1'],
      ['HAIKU', 'IN SECONDARY 2'],
      ['CLAUDE-HAIKU-4-5', '✓ EQUIPPED'],
    ])
  })

  it('tactical and lethal: none, then the catalog’s servers, each noted when the other holds it', () => {
    expect(listed(open('tactical'))).toEqual([
      ['NONE', 'EMPTY'],
      ['CODEGRAPH', '✓ EQUIPPED'],
      ['PAPER', null],
    ])
    expect(listed(open('lethal'))).toEqual([
      ['NONE', '✓ EQUIPPED'],
      ['CODEGRAPH', 'IN TACTICAL'],
      ['PAPER', null],
    ])
  })

  it('operator: the operators, each noted with the plugin it brings', () => {
    expect(listed(open('operator'))).toEqual([
      ['POTETO MODE', '✓ EQUIPPED'],
      ['MATT POCOCK', 'ALL OF MATTPOCOCK-SKILLS'],
    ])
  })
})

describe('the cursor', () => {
  it('Up and Down move it through the list and hold at either end, and the preview is the class with the focused option', () => {
    const m = keys(on('tactical'), ['Enter', 'ArrowUp'])
    expect(picker(m).cursor).toBe(0)
    const end = keys(m, ['ArrowDown', 'ArrowDown', 'ArrowDown', 'ArrowDown'])
    expect(picker(end).cursor).toBe(2)
    expect(view(end).preview.tactical).toBe('paper')
    // Left and Right do nothing in the list.
    expect(keymap(end, 'ArrowLeft')).toBeNull()
  })

  it('Escape in the list sends nothing and leaves the screen as it was before the picker opened', () => {
    const closed = sends(on('melee'), ['Enter', 'ArrowDown', 'ArrowDown', 'Escape'])
    expect(closed.effects).toEqual([])
    expect(closed.model).toEqual(on('melee'))
  })
})

describe('tune', () => {
  it('T enters the tune rows of a model, does nothing on none or a slot that tunes nothing, and T or Escape go back to the list', () => {
    const m = keys(on('secondary1'), ['Enter'])
    expect(keymap(m, 't')).toBeNull()
    const tuning = keys(m, ['ArrowDown', 't'])
    expect(picker(tuning)).toMatchObject({ cursor: 1, focus: { _tag: 'tune', row: 'effort' } })
    expect(picker(keys(tuning, ['t'])).focus).toEqual({ _tag: 'list' })
    expect(picker(keys(tuning, ['Escape'])).focus).toEqual({ _tag: 'list' })
    expect(keys(tuning, ['Escape']).editor).not.toBeNull()
    for (const tile of ['melee', 'tactical', 'lethal'] as const) expect(keymap(keys(on(tile), ['Enter', 'ArrowDown']), 't')).toBeNull()
  })

  it('an operator tunes its permissions, stepping through every mode and holding at either end', () => {
    const m = keys(on('operator'), ['Enter', 'ArrowDown', 't', 'ArrowRight', 'ArrowRight'])
    expect(picker(m).focus).toEqual({ _tag: 'tune', row: 'permissions' })
    expect(view(m).preview.operator).toEqual({ pack: 'matt-pocock', permissions: 'bypassPermissions' })
    expect(view(keys(m, ['ArrowLeft', 'ArrowLeft', 'ArrowLeft'])).tune.permissions).toBe('default')
  })

  it('a secondary tunes effort and count: the effort steps only through the focused model’s levels, and the count stays at one or more', () => {
    // Sonnet, then its effort up past its top level, high.
    let m = keys(on('secondary1'), ['Enter', 'ArrowDown', 'ArrowDown', 't', 'ArrowRight', 'ArrowRight', 'ArrowRight'])
    expect(view(m).tune).toMatchObject({ effort: 'high', count: 1 })
    m = keys(m, ['ArrowDown', 'ArrowDown', 'ArrowLeft', 'ArrowLeft', 'ArrowRight', 'ArrowRight'])
    expect(picker(m).focus).toEqual({ _tag: 'tune', row: 'count' })
    expect(view(m).tune).toMatchObject({ effort: 'high', count: 3 })
    expect(view(keys(m, ['ArrowLeft', 'ArrowLeft', 'ArrowLeft', 'ArrowLeft'])).tune.count).toBe(1)
    expect(picker(keys(m, ['ArrowUp', 'ArrowUp'])).focus).toEqual({ _tag: 'tune', row: 'effort' })
  })

  it('moving to another model keeps the tuned effort where the model has it, else the nearest level below', () => {
    const high = keys(on('secondary1'), ['Enter', 'ArrowDown', 'ArrowDown', 't', 'ArrowRight', 'ArrowRight', 't'])
    expect(view(keys(high, ['ArrowDown'])).tune.effort).toBe('low')
    expect(view(keys(high, ['ArrowDown', 'ArrowUp', 'ArrowUp'])).tune.effort).toBe('high')
  })

  it('the lead model tunes only its effort, held to the model’s levels', () => {
    const m = keys(on('primary'), ['Enter', 't', 'ArrowDown', 'ArrowRight', 'ArrowRight', 'ArrowRight'])
    expect(picker(m).focus).toEqual({ _tag: 'tune', row: 'effort' })
    expect(view(m).tune.effort).toBe('max')
    expect(view(m).rows).toEqual(['effort'])
  })
})

describe('equip', () => {
  it('Return in the list sends the class with the focused option and returns to the tile', () => {
    const sent = sends(on('secondary1'), ['Enter', 'ArrowDown', 'Enter'])
    expect(sent.effects).toEqual([{ _tag: 'classes.save', loadout: { ...custom, secondary1: { model: 'opus', effort: 'medium', count: 1 } } }])
    expect(sent.model.editor).toBeNull()
    expect(sent.model.focus).toMatchObject({ region: 'slots', tile: 'secondary1' })
    expect(tileView(shown(sent.model), 'secondary1').values).toEqual(['OPUS'])
  })

  it('Return in the tune rows sends the class with the tune', () => {
    const sent = sends(on('secondary1'), ['Enter', 'ArrowDown', 'ArrowDown', 't', 'ArrowLeft', 'ArrowDown', 'ArrowRight', 'ArrowRight', 'Enter'])
    expect(sent.effects).toEqual([{ _tag: 'classes.save', loadout: { ...custom, secondary1: { model: 'sonnet', effort: 'low', count: 3 } } }])
    expect(sent.model.editor).toBeNull()
  })

  it('each slot writes its own field and nothing else', () => {
    const saved = (tile: Tile, ks: ReadonlyArray<Key>) => {
      const effects = sends(on(tile), ['Enter', ...ks, 'Enter']).effects
      return effects[0]?._tag === 'classes.save' ? effects[0].loadout : null
    }
    expect(saved('primary', ['ArrowDown'])).toEqual({ ...custom, primary: { ...custom.primary, model: 'sonnet', effort: 'high' } })
    expect(saved('primary', ['ArrowDown', 'ArrowDown'])).toEqual({ ...custom, primary: { ...custom.primary, model: 'haiku', effort: 'low' } })
    expect(saved('secondary2', ['ArrowDown', 'ArrowDown', 'ArrowDown'])).toEqual({ ...custom, secondary2: { model: 'haiku', effort: 'low', count: 1 } })
    expect(saved('melee', ['ArrowDown', 'ArrowDown', 'ArrowDown', 'ArrowDown'])).toEqual({ ...custom, melee: 'claude-haiku-4-5' })
    expect(saved('tactical', ['ArrowDown'])).toEqual({ ...custom, tactical: 'codegraph' })
    expect(saved('lethal', ['ArrowDown', 'ArrowDown'])).toEqual({ ...custom, lethal: 'paper' })
    expect(saved('operator', ['ArrowDown'])).toEqual({ ...custom, operator: { pack: 'matt-pocock', permissions: 'default' } })
    expect(saved('operator', ['t', 'ArrowRight'])).toEqual({ ...custom, operator: { pack: 'poteto-mode', permissions: 'acceptEdits' } })
    // None clears a slot.
    expect(sends(on('secondary1', kit), ['Enter', 'ArrowUp', 'ArrowUp', 'Enter']).effects).toEqual([{ _tag: 'classes.save', loadout: { ...kit, secondary1: null } }])
  })

  it('Return on the option the class holds, untuned, sends nothing and returns to the tile', () => {
    const m = sends(on('melee'), ['Enter', 'ArrowDown', 'ArrowUp', 'Enter'])
    expect(m.effects).toEqual([])
    expect(m.model.editor).toBeNull()
  })

  it('R on the lead model picker equips, then opens the gunsmith once main has written the class; on any other picker it does nothing', async () => {
    const picked = keys(on('primary'), ['Enter', 'ArrowDown', 't', 'ArrowLeft'])
    const sonnet = { ...custom, primary: { ...custom.primary, model: 'sonnet', effort: 'medium' } }
    const r = perform(picked, keymap(picked, 'r')!, () => ok())
    expect(r.effects).toEqual([{ _tag: 'classes.save', loadout: sonnet }])
    expect((await r.settled()).effects).toEqual([{ _tag: 'classes.save', loadout: sonnet }, { _tag: 'left', by: 'gunsmith', loadout: sonnet }])
    expect(sends(on('primary'), ['Enter', 'r']).effects).toEqual([{ _tag: 'left', by: 'gunsmith', loadout: custom }])
    for (const tile of ['secondary1', 'melee', 'tactical', 'operator'] as const) expect(keymap(keys(on(tile), ['Enter', 'ArrowDown']), 'r')).toBeNull()
  })
})

describe('the footer', () => {
  it('reads only what works where the picker’s focus is', () => {
    const list = keys(on('secondary1'), ['Enter'])
    expect(sides(list)).toEqual([['↑↓ CHOOSE'], ['↵ EQUIP AND RETURN', 'ESC BACK, NO CHANGE']])
    expect(sides(keys(list, ['ArrowDown']))[0]).toEqual(['↑↓ CHOOSE', 'T TUNE'])
    expect(sides(keys(list, ['ArrowDown', 't']))).toEqual([['↑↓ ROW', '← → CHANGE', 'T BACK TO LIST'], ['↵ EQUIP AND RETURN', 'ESC BACK TO LIST']])
    const lead = keys(on('primary'), ['Enter'])
    expect(sides(lead)).toEqual([['↑↓ CHOOSE', '→ BUILDS', 'T TUNE'], ['↵ EQUIP AND RETURN', 'R EQUIP AND OPEN GUNSMITH', 'ESC BACK, NO CHANGE']])
    expect(sides(keys(lead, ['t']))[0]).toEqual(['← → CHANGE', 'T BACK TO LIST'])
  })

  it('every slot reads Return as change, R as the gunsmith, and O as the class options', () => {
    for (const tile of [...pickerTiles, 'ammo'] as const)
      expect(hintsFor(on(tile)).slice(1, 4)).toEqual([['↵', 'CHANGE'], ['R', 'GUNSMITH'], ['O', 'CLASS OPTIONS']])
  })
})

describe('ammo', () => {
  it('each limit is typed, empty is no limit, Up and Down pick the field, and the arrows stay with the caret', () => {
    let m = keys(on('ammo'), ['Enter'])
    expect(m.editor).toEqual({ slot: 'ammo', row: 'dollars', text: { dollars: '', turns: '', minutes: '' } })
    expect(keymap(m, 'ArrowLeft')).toBeNull()
    expect(keymap(m, 'r')).toBeNull()
    expect(keymap(m, 't')).toBeNull()
    m = keys(m, [{ _tag: 'limit-typed', limit: 'dollars', text: '0.5' }, 'ArrowDown', { _tag: 'limit-typed', limit: 'turns', text: '3' }, 'Enter'])
    expect(shown(m).ammo).toEqual({ dollars: 0.5, turns: 3, minutes: null })
    expect(tileView(shown(m), 'ammo').values).toEqual(['$0.5', '3 TURNS'])
    // Not a number stays in the editor with the reason, and nothing is sent. Whether a number is allowed is main's rule.
    const bad = press(keys(m, ['Enter', { _tag: 'limit-typed', limit: 'minutes', text: '1.2.3' }]), 'Enter')
    expect(bad.effects).toEqual([])
    expect(bad.model.editor).not.toBeNull()
    expect(bad.model.notice).toEqual({ tone: 'refused', text: 'MINUTES 1.2.3 is not a number.' })
    const cleared = keys(m, ['Enter', { _tag: 'limit-typed', limit: 'dollars', text: '' }, 'Enter'])
    expect(shown(cleared).ammo.dollars).toBeNull()
  })
})

describe('picking saves', () => {
  const melee = (value: 'opus' | 'sonnet'): Loadout => ({ ...custom, melee: ModelAlias.make(value) })

  it('a save shows the class at once, and main’s answer makes it the saved class', () => {
    const sent = sends(on('melee'), ['Enter', 'ArrowDown', 'ArrowDown', 'Enter'])
    expect(sent.effects).toEqual([{ _tag: 'classes.save', loadout: melee('sonnet') }])
    expect(tileView(shown(sent.model), 'melee').values).toEqual(['SONNET'])
    const saved = update(sent.model, { _tag: 'saved', loadout: melee('sonnet') })
    expect(savedClass(saved)).toEqual(melee('sonnet'))
    expect(saved.notice).toEqual({ tone: 'done', text: 'Saved Custom 1.' })
  })

  it('a save main refuses puts the saved class back on the tile and shows main’s reason', () => {
    const sent = keys(on('melee'), ['Enter', 'ArrowDown', 'Enter'])
    const refused = update(sent, { _tag: 'save-refused', loadout: melee('opus'), message: "The melee fallback opus is the primary weapon's model. Pick another, or none" })
    expect(shown(refused).melee).toBeNull()
    expect(refused.notice?.tone).toBe('refused')
  })

  it('a pick sent while another is on its way stays shown when main answers the first, and the picker opens on it', () => {
    const first = keys(on('melee'), ['Enter', 'ArrowDown', 'Enter'])
    const reopened = keys(first, ['Enter'])
    expect(picker(reopened).cursor).toBe(1)
    const second = press(keys(reopened, ['ArrowDown']), 'Enter')
    expect(second.effects).toEqual([{ _tag: 'classes.save', loadout: melee('sonnet') }])
    const saved = update(second.model, { _tag: 'saved', loadout: melee('opus') })
    expect([savedClass(saved)?.melee, shown(saved).melee]).toEqual(['opus', 'sonnet'])
    const refused = update(second.model, { _tag: 'save-refused', loadout: melee('opus'), message: "The melee fallback opus is the primary weapon's model. Pick another, or none" })
    expect(shown(refused).melee).toBe('sonnet')
  })

  it('Escape and R go at once, even with a save on its way', () => {
    const sending = keys(on('melee'), ['Enter', 'ArrowDown', 'ArrowDown', 'Enter'])
    expect(press(sending, 'Escape').model.focus).toMatchObject({ region: 'classes', picked: 0 })
    expect(press(sending, 'r').effects).toEqual([{ _tag: 'left', by: 'gunsmith', loadout: melee('sonnet') }])
  })

  it('R with a save on its way opens the gunsmith on the class as sent, so its next mount builds on it', () => {
    const sending = keys(on('primary'), ['Enter', 'ArrowDown', 'Enter'])
    const [opened] = press(sending, 'r').effects
    expect(opened).toMatchObject({ _tag: 'left', by: 'gunsmith', loadout: { primary: { model: 'sonnet' } } })
  })

  it('R on the lead picker with nothing changed, while an earlier save is on its way, opens the gunsmith on that save', () => {
    const sending = keys(on('primary'), ['Enter', 'ArrowDown', 'Enter'])
    const [opened] = press(keys(sending, ['Enter']), 'r').effects
    expect(opened).toMatchObject({ _tag: 'left', by: 'gunsmith', loadout: { primary: { model: 'sonnet' } } })
  })

  it('a class on its way to main stays shown on it after the list moves away and back', () => {
    const sending = keys(on('melee'), ['Enter', 'ArrowDown', 'ArrowDown', 'Enter'])
    const away = keys(sending, ['Escape', 'ArrowDown'])
    expect(shownLoadout(away)).toBeUndefined()
    const back = keys(away, ['ArrowUp', 'Enter'])
    expect([back.focus.region, shown(back).id, shown(back).melee]).toEqual(['slots', 'custom-1', 'sonnet'])
  })
})
