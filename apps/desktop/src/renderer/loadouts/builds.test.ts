import { builtins } from '@loadout/core/builtins'
import type { BuildItem, ClassItem } from '@loadout/core/ipc'
import { BuildId, Catalog, LoadoutId, ModelAlias, SkillName, type Build, type Loadout } from '@loadout/core/schema'
import { Schema } from 'effect'
import { describe, expect, it } from 'vitest'
import {
  buildsNote,
  init,
  keymap,
  pickerHints,
  shownLoadout,
  update,
  type Key,
  type Model,
  type Msg,
} from './loadoutsReducer.js'
import { ok, perform, type Effect } from './screenHarness.js'
import { pickerView, type Picker } from './slotEditors.js'

const catalog = Schema.decodeUnknownSync(Catalog)({
  models: [
    { alias: 'opus', efforts: ['low', 'medium', 'high', 'xhigh', 'max'] },
    { alias: 'sonnet', efforts: ['low', 'medium', 'high'] },
    { alias: 'haiku', efforts: ['low'] },
  ],
  skills: [],
  mcpServers: [],
})

const skills = (...names: ReadonlyArray<string>) => names.map((n) => SkillName.make(n))
const build = (id: string, name: string, attachments: ReadonlyArray<string>): Build => ({ id: BuildId.make(id), name, attachments: skills(...attachments) })
const reviewPass = build('build-1', 'Review pass', ['code-review', 'security-review', 'simplify'])
const writeUps = build('build-2', 'Write-ups', ['docx', 'pdf'])
/** Main lists builds by id, each with the rule it breaks against the catalog, or null. */
const saved: ReadonlyArray<BuildItem> = [
  { build: reviewPass, problem: null },
  { build: writeUps, problem: 'Skill pdf is not mountable' },
]

/** Feature's primary, Opus high with four mounts, saved as the user's Custom 1. */
const custom: Loadout = { ...builtins.find((c) => c.id === 'feature')!, id: LoadoutId.make('custom-1'), name: 'Custom 1', source: 'user' }
const bare: Loadout = { ...custom, primary: { ...custom.primary, attachments: [] } }

/** The loadouts screen with the catalog and `builds` loaded, `loadout` picked, and its lead model picker open. */
function lead(builds: ReadonlyArray<BuildItem> = saved, loadout: Loadout = custom): Model {
  const classes: ReadonlyArray<ClassItem> = [...builtins.map((l) => ({ loadout: l, problem: null })), { loadout, problem: null }]
  const loaded = [
    { _tag: 'loaded', classes } as Msg,
    { _tag: 'catalog-loaded', catalog } as Msg,
    { _tag: 'builds-loaded', builds } as Msg,
  ].reduce(update, init)
  const m = { ...loaded, focus: { ...loaded.focus, region: 'slots' as const, tile: 'primary' as const } }
  return update(m, { _tag: 'editor-opened' })
}

/** One key, run through the screen's controller. Main's answers are messages a test sends. */
function press(model: Model, key: Key): { model: Model; effects: ReadonlyArray<Effect> } {
  const action = keymap(model, key)
  return action === null ? { model, effects: [] } : perform(model, action)
}
const keys = (model: Model, ks: ReadonlyArray<Key | Msg>) => ks.reduce((m, k) => (typeof k === 'string' ? press(m, k).model : update(m, k)), model)
/** The keys, then the effects of the last one. */
const sends = (model: Model, ks: ReadonlyArray<Key>) => press(keys(model, ks.slice(0, -1)), ks.at(-1)!)
const picker = (m: Model) => m.editor as Picker
const view = (m: Model) => pickerView(picker(m), catalog, shownLoadout(m)!, m.builds ?? [])
const sides = (m: Model) => pickerHints(picker(m), view(m)).map((side) => side.map(([key, label]) => `${key} ${label}`))
/** Each builds row as its build's name and problem, + NEW BUILD as `new`. */
const rows = (m: Model) => view(m).builds.map((r) => (r._tag === 'new' ? 'new' : [r.item.build.name, r.item.problem]))
const typed = (m: Model, text: string): Msg => ({ _tag: 'editor-changed', editor: { ...picker(m), focus: { ...picker(m).focus, text } as Picker['focus'] } })

describe('the builds column', () => {
  it('lists + NEW BUILD, then every saved build, a broken one with the rule it breaks', () => {
    expect(rows(lead())).toEqual(['new', ['Review pass', null], ['Write-ups', 'Skill pdf is not mountable']])
    expect(rows(lead([]))).toEqual(['new'])
  })

  it('is only on the lead model picker', () => {
    const secondary = update({ ...lead(), editor: null, focus: { ...lead().focus, tile: 'secondary1' } }, { _tag: 'editor-opened' })
    expect(view(secondary).builds).toEqual([])
    expect(keymap(secondary, 'ArrowRight')).toBeNull()
  })

  it('reads the builds again each time: a build main lists later shows at once', () => {
    const later = update(lead([]), { _tag: 'builds-loaded', builds: saved })
    expect(rows(later)).toEqual(['new', ['Review pass', null], ['Write-ups', 'Skill pdf is not mountable']])
  })
})

describe('moving between the columns', () => {
  it('Right enters the builds column on its first build, Up and Down move within it, held at the ends, and Left goes back', () => {
    const m = keys(lead(), ['ArrowDown', 'ArrowRight'])
    expect(picker(m)).toMatchObject({ cursor: 1, focus: { _tag: 'builds', row: 1 } })
    expect(picker(keys(m, ['ArrowUp', 'ArrowUp'])).focus).toEqual({ _tag: 'builds', row: 0 })
    expect(picker(keys(m, ['ArrowDown', 'ArrowDown', 'ArrowDown'])).focus).toEqual({ _tag: 'builds', row: 2 })
    const back = keys(m, ['ArrowLeft'])
    expect(picker(back)).toMatchObject({ cursor: 1, focus: { _tag: 'list' } })
    // Up and Down move the model list again, not the builds.
    expect(picker(keys(back, ['ArrowDown'])).cursor).toBe(2)
  })

  it('with no builds, Right lands on + NEW BUILD', () => {
    expect(picker(keys(lead([]), ['ArrowRight'])).focus).toEqual({ _tag: 'builds', row: 0 })
  })

  it('Escape from the builds column leaves the picker with nothing sent', () => {
    const left = sends(lead(), ['ArrowRight', 'Escape'])
    expect(left.effects).toEqual([])
    expect(left.model.editor).toBeNull()
  })
})

describe('equipping a build', () => {
  it('Return on a build sends one classes.save with the focused model, its tuned effort, and the build’s mounts', () => {
    // Sonnet, tuned down to medium, then T back to the list and Right into the builds column.
    const equipped = sends(lead(), ['ArrowDown', 't', 'ArrowLeft', 't', 'ArrowRight', 'Enter'])
    expect(equipped.effects).toEqual([
      { _tag: 'classes.save', loadout: { ...custom, primary: { model: ModelAlias.make('sonnet'), effort: 'medium', attachments: reviewPass.attachments } } },
    ])
    expect(equipped.model.editor).toBeNull()
  })

  it('a broken build still sends, and main judges it', () => {
    const sent = sends(lead(), ['ArrowRight', 'ArrowDown', 'Enter'])
    expect(sent.effects).toEqual([{ _tag: 'classes.save', loadout: { ...custom, primary: { ...custom.primary, attachments: writeUps.attachments } } }])
    const refused = update(sent.model, { _tag: 'save-refused', loadout: (sent.effects[0] as { loadout: Loadout }).loadout, message: 'Skill pdf is not mountable' })
    expect(refused.notice).toEqual({ tone: 'refused', text: 'Skill pdf is not mountable' })
  })

  /** R, answered by a main that writes the class: the save, then the gunsmith opened on what was saved. */
  const opensGunsmithOn = async (keysTo: ReadonlyArray<Key>, saved: Loadout) => {
    const m = keys(lead(), keysTo)
    const r = perform(m, keymap(m, 'r')!, () => ok())
    expect(r.effects).toEqual([{ _tag: 'classes.save', loadout: saved }])
    expect((await r.settled()).effects).toEqual([{ _tag: 'classes.save', loadout: saved }, { _tag: 'left', by: 'gunsmith', loadout: saved }])
  }

  it('R from the builds column equips the model and the build, then opens the gunsmith', () =>
    opensGunsmithOn(['ArrowDown', 'ArrowRight'], { ...custom, primary: { model: ModelAlias.make('sonnet'), effort: 'high', attachments: reviewPass.attachments } }))

  it('R on + NEW BUILD equips the model with the class’s own mounts, then opens the gunsmith', () =>
    opensGunsmithOn(['ArrowDown', 'ArrowRight', 'ArrowUp'], { ...custom, primary: { ...custom.primary, model: ModelAlias.make('sonnet') } }))

  it('the compare strip names the focused build, and its mounts row reads the count it goes from and to', () => {
    const mounts = (m: Model) => view(m).compare.find((r) => r.field === 'MOUNTS')
    expect(mounts(lead())).toEqual({ field: 'MOUNTS', was: '4 · NO BUILD CHOSEN', now: null, struck: false })
    expect(mounts(keys(lead(), ['ArrowRight']))).toEqual({ field: 'MOUNTS', was: '4 → 3', now: 'REVIEW PASS', struck: false })
    expect(mounts(keys(lead(), ['ArrowRight', 'ArrowUp']))).toEqual({ field: 'MOUNTS', was: '4 · NO BUILD CHOSEN', now: null, struck: false })
  })
})

describe('+ NEW BUILD', () => {
  it('Return sends builds.create with the class’s mounts, and the column points at the build main made', () => {
    const sent = sends(lead(), ['ArrowRight', 'ArrowUp', 'Enter'])
    expect(sent.effects).toEqual([{ _tag: 'builds.create', attachments: custom.primary.attachments }])
    const made = build('build-3', 'Build 3', custom.primary.attachments)
    const listed = update(sent.model, { _tag: 'builds-loaded', builds: [...saved, { build: made, problem: null }], select: made.id, notice: { tone: 'done', text: 'Saved as Build 3.' } })
    expect(picker(listed).focus).toEqual({ _tag: 'builds', row: 3 })
    expect(buildsNote(listed)).toEqual({ tone: 'done', text: 'Saved as Build 3.' })
  })

  it('a class with no mounts has nothing to save, says so, and sends nothing', () => {
    const sent = sends(lead(saved, bare), ['ArrowRight', 'ArrowUp', 'Enter'])
    expect(sent.effects).toEqual([])
    expect(buildsNote(sent.model)).toEqual({ tone: 'refused', text: 'Custom 1 has no mounts to save. Mount skills in the gunsmith first.' })
  })
})

describe('renaming a build', () => {
  const field = keys(lead(), ['ArrowRight', 'n'])

  it('N opens the name field on the focused build, prefilled, and the letters stay with the field', () => {
    expect(picker(field).focus).toEqual({ _tag: 'renaming', row: 1, text: 'Review pass' })
    for (const key of ['n', 'r', 't', 'Backspace', 'ArrowLeft', 'ArrowDown'] as const) expect(keymap(field, key)).toBeNull()
    expect(keymap(keys(lead(), ['ArrowRight', 'ArrowUp']), 'n')).toBeNull()
  })

  it('Return sends builds.save with the typed name, trimmed, and the field stays until main answers', () => {
    const typedName = keys(field, [typed(field, '  Triage  ')])
    const sent = press(typedName, 'Enter')
    expect(sent.effects).toEqual([{ _tag: 'builds.save', build: { ...reviewPass, name: 'Triage' } }])
    expect(picker(sent.model).focus._tag).toBe('renaming')
    const renamed = update(sent.model, { _tag: 'builds-loaded', builds: [{ build: { ...reviewPass, name: 'Triage' }, problem: null }, saved[1]!], select: reviewPass.id, notice: { tone: 'done', text: 'Renamed to Triage.' } })
    expect(picker(renamed).focus).toEqual({ _tag: 'builds', row: 1 })
    expect(rows(renamed)[1]).toEqual(['Triage', null])
  })

  it('main’s refusal shows as the notice, and the field keeps the name to fix', () => {
    const taken = keys(field, [typed(field, 'Write-ups')])
    expect(press(taken, 'Enter').effects).toEqual([{ _tag: 'builds.save', build: { ...reviewPass, name: 'Write-ups' } }])
    const refused = update(taken, { _tag: 'failed', message: 'Another build is already named Write-ups' })
    expect(buildsNote(refused)).toEqual({ tone: 'refused', text: 'Another build is already named Write-ups' })
    expect(picker(refused).focus).toEqual({ _tag: 'renaming', row: 1, text: 'Write-ups' })
  })

  it('Escape cancels with nothing sent, and Return on the unchanged name sends nothing', () => {
    const cancelled = sends(keys(field, [typed(field, 'Triage')]), ['Escape'])
    expect(cancelled.effects).toEqual([])
    expect(picker(cancelled.model).focus).toEqual({ _tag: 'builds', row: 1 })
    const unchanged = press(field, 'Enter')
    expect(unchanged.effects).toEqual([])
    expect(picker(unchanged.model).focus).toEqual({ _tag: 'builds', row: 1 })
  })
})

describe('deleting a build', () => {
  const armed = keys(lead(), ['ArrowRight', 'Backspace'])

  it('⌫ arms the delete and says what the second ⌫ does', () => {
    expect(picker(armed).focus).toEqual({ _tag: 'deleting', row: 1 })
    expect(buildsNote(armed)).toEqual({ tone: 'refused', text: '⌫ again deletes REVIEW PASS. Esc keeps it.' })
    expect(keymap(keys(lead(), ['ArrowRight', 'ArrowUp']), 'Backspace')).toBeNull()
  })

  it('a second ⌫ sends builds.delete and disarms, and the column lands on the build that took its place', () => {
    const sent = press(armed, 'Backspace')
    expect(sent.effects).toEqual([{ _tag: 'builds.delete', id: 'build-1' }])
    expect(picker(sent.model).focus).toEqual({ _tag: 'builds', row: 1 })
    const listed = update(sent.model, { _tag: 'builds-loaded', builds: [saved[1]!], notice: { tone: 'done', text: 'Deleted Review pass.' } })
    expect(rows(listed)).toEqual(['new', ['Write-ups', 'Skill pdf is not mountable']])
    expect(picker(listed).focus).toEqual({ _tag: 'builds', row: 1 })
    // Deleting the last build lands on + NEW BUILD.
    expect(picker(update(listed, { _tag: 'builds-loaded', builds: [] })).focus).toEqual({ _tag: 'builds', row: 0 })
  })

  it('any other key disarms with nothing sent, Escape included, and does nothing else', () => {
    for (const key of ['Escape', 'ArrowDown', 'Enter', 'n', 'r'] as const) {
      const after = press(armed, key)
      expect(after.effects).toEqual([])
      expect(picker(after.model)).toMatchObject({ cursor: 0, focus: { _tag: 'builds', row: 1 } })
      expect(buildsNote(after.model)).toBeNull()
    }
  })
})

describe('the lead picker’s footer', () => {
  it('reads only what works where the focus is', () => {
    expect(sides(lead())).toEqual([['↑↓ CHOOSE', '→ BUILDS', 'T TUNE'], ['↵ EQUIP AND RETURN', 'R EQUIP AND OPEN GUNSMITH', 'ESC BACK, NO CHANGE']])
    const onBuild = keys(lead(), ['ArrowRight'])
    expect(sides(onBuild)).toEqual([
      ['↑↓ CHOOSE', '← MODELS', 'N RENAME', '⌫ DELETE'],
      ['↵ EQUIP WITH BUILD', 'R EQUIP AND OPEN GUNSMITH', 'ESC BACK, NO CHANGE'],
    ])
    expect(sides(keys(onBuild, ['ArrowUp']))).toEqual([['↑↓ CHOOSE', '← MODELS'], ['↵ SAVE MOUNTS AS A BUILD', 'R EQUIP AND OPEN GUNSMITH', 'ESC BACK, NO CHANGE']])
    expect(sides(keys(onBuild, ['n']))).toEqual([[], ['↵ SAVE NAME', 'ESC CANCEL']])
    expect(sides(keys(onBuild, ['Backspace']))).toEqual([[], ['⌫ DELETE FOR GOOD', 'ESC KEEP']])
  })

  it('with only + NEW BUILD there is nothing to move to, and a class with no mounts has nothing to save', () => {
    expect(sides(keys(lead([]), ['ArrowRight']))[0]).toEqual(['← MODELS'])
    expect(sides(keys(lead([], bare), ['ArrowRight']))[1]).toEqual(['R EQUIP AND OPEN GUNSMITH', 'ESC BACK, NO CHANGE'])
  })
})
