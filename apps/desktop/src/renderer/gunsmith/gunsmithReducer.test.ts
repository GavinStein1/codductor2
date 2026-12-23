import { builtins } from '@loadout/core/builtins'
import { BuildId, Catalog, duplicateLoadout, LoadoutId, MAX_ATTACHMENTS, parseLoadout, skillCategory, type Effort, type Loadout } from '@loadout/core/schema'
import { Result, Schema } from 'effect'
import { beforeEach, describe, expect, it } from 'vitest'
import {
  buildRequest,
  hintsFor,
  tabs,
  init,
  keymap,
  keyOf,
  listCount,
  nextMount,
  shown,
  skillList,
  update,
  type Edit,
  type Key,
  type Model,
} from './gunsmithReducer.js'
import { perform } from './screenHarness.js'

const all: ReadonlyArray<Effort> = ['low', 'medium', 'high', 'xhigh', 'max']
const extra = ['dataviz', 'pdf', 'docx', 'xlsx', 'pptx', 'claude-api', 'skill-creator', 'artifact-design']
const catalog = Schema.decodeUnknownSync(Catalog)({
  models: [
    { alias: 'opus', efforts: all },
    { alias: 'haiku', efforts: all },
    { alias: 'fable', efforts: all },
    { alias: 'claude-opus-4-6', efforts: ['low', 'medium', 'high', 'max'] },
    { alias: 'claude-haiku-4-5', efforts: [] },
  ],
  skills: [
    ...['code-review', 'security-review', 'simplify', 'run', ...extra].map((name) => ({
      name,
      operator: null,
      mountable: true,
      slash: true,
      category: skillCategory(name),
      description: `${name} does a thing`,
    })),
    { name: 'pstack:tdd', operator: 'poteto-mode', mountable: false, slash: true, category: 'other' },
  ],
  mcpServers: [],
})

const bugHunt = builtins.find((c) => c.id === 'bug-hunt')!
const copy = duplicateLoadout(bugHunt, builtins.map((c) => c.id), builtins.map((c) => c.name))
/** A class the user saved earlier. */
const mine: Loadout = { ...bugHunt, id: LoadoutId.make('my-hunt'), name: 'My hunt', source: 'user' }
const open = (loadout: Loadout) => update(init(loadout), { _tag: 'catalog-loaded', catalog })
const mount = (skill: string): Edit => ({ _tag: 'mounted', skill: skill as never })
const attachments = (m: Model) => shown(m).primary.attachments

/** Each class sent to `classes.save`, in the order main receives them. `edit` and `press` add to it. */
let sends: Array<Loadout> = []
beforeEach(() => {
  sends = []
})

/** An edit as the screen makes it, through its controller: sent to `classes.save` when the rules pass, else refused with the reason. Main has not answered. */
function edit(model: Model, e: Edit): Model {
  const r = perform(model, { _tag: 'edit', edit: e })
  for (const effect of r.effects) if (effect._tag === 'classes.save') sends.push(effect.loadout)
  return r.model
}
const edits = (model: Model, es: ReadonlyArray<Edit>) => es.reduce(edit, model)
/** Main writes the class last sent. */
const answer = (model: Model) => update(model, { _tag: 'saved', loadout: sends.at(-1)! })
/** Edits main has written, one by one: each sent, then answered. */
const saveAll = (model: Model, es: ReadonlyArray<Edit>) => es.reduce((m, e) => answer(edit(m, e)), model)

/** One keystroke, run through the screen's controller. Main answers nothing, so a test sends the answer as a message. */
function press(model: Model, key: Key): Model {
  const action = keymap(model, key)
  if (action === null) return model
  const r = perform(model, action)
  for (const effect of r.effects) if (effect._tag === 'classes.save') sends.push(effect.loadout)
  return r.model
}
const readOnly = 'Bug hunt is built in and read-only. Press O on the loadouts screen to duplicate it.'
const pressAll = (model: Model, keys: ReadonlyArray<Key>) => keys.reduce(press, model)

describe('a built-in class', () => {
  it('refuses every edit with a reason that points at the class menu, sends nothing, and the class does not change', () => {
    const m = open(bugHunt)
    for (const e of [mount('dataviz'), { _tag: 'unmounted', mount: 0 }] as ReadonlyArray<Edit>) {
      const after = edit(m, e)
      expect(shown(after)).toBe(bugHunt)
      expect(after.notice).toEqual({ tone: 'refused', text: readOnly })
    }
    expect(sends).toEqual([])
  })
})

describe('mounting saves', () => {
  it('Return sends the class with the mount to classes.save, through the parse, and shows it before main answers', () => {
    // My hunt mounts four; Down four times is dataviz, the first free row.
    const m = pressAll(open(mine), ['ArrowDown', 'ArrowDown', 'ArrowDown', 'ArrowDown', 'Enter'])
    expect(sends).toEqual([{ ...mine, primary: { ...mine.primary, attachments: ['code-review', 'security-review', 'simplify', 'run', 'dataviz'] } }])
    expect(Result.isSuccess(parseLoadout(sends[0]!, catalog))).toBe(true)
    expect(attachments(m)).toEqual(['code-review', 'security-review', 'simplify', 'run', 'dataviz'])
    expect(skillList(m)[4]).toMatchObject({ name: 'dataviz', mount: 4 })
    // Main writes it: the class is saved, and nothing is on its way.
    const saved = answer(m)
    expect(saved.saved).toEqual(sends[0])
    expect(shown(saved)).toBe(saved.saved)
    expect(attachments(saved)).toEqual(attachments(m))
    expect(saved.notice).toEqual({ tone: 'done', text: 'Saved My hunt.' })
  })

  it('Backspace on a mounted row, and on the rail, sends the class without that mount', () => {
    // From the list: Down to security-review, on mount 02.
    const fromList = pressAll(open(mine), ['ArrowDown', 'Backspace'])
    expect(sends.map((l) => l.primary.attachments)).toEqual([['code-review', 'simplify', 'run']])
    expect(attachments(fromList)).toEqual(['code-review', 'simplify', 'run'])
    // From the rail: Right lands on mount 05, the next free one, and Left twice is mount 03, simplify.
    sends = []
    const fromRail = pressAll(open(mine), ['ArrowRight', 'ArrowLeft', 'ArrowLeft', 'Delete'])
    expect(fromRail.focus).toMatchObject({ region: 'rail', mount: 2 })
    expect(sends.map((l) => l.primary.attachments)).toEqual([['code-review', 'security-review', 'run']])
    expect(attachments(fromRail)).toEqual(['code-review', 'security-review', 'run'])
  })

  it('a save main refuses puts the saved class back, with main’s reason', () => {
    const m = pressAll(open(mine), ['ArrowDown', 'ArrowDown', 'ArrowDown', 'ArrowDown', 'Enter'])
    const refused = update(m, { _tag: 'save-refused', loadout: sends[0]!, message: 'The class could not be saved: disk full' })
    expect(shown(refused)).toBe(mine)
    expect(skillList(refused)[4]).toMatchObject({ name: 'dataviz', mount: null })
    expect(refused.notice).toEqual({ tone: 'refused', text: 'The class could not be saved: disk full' })
  })

  it('two quick mounts send two saves, each on the class as shown, and the second stays shown when the first is answered', () => {
    const m = pressAll(open(mine), ['ArrowDown', 'ArrowDown', 'ArrowDown', 'ArrowDown', 'Enter', 'ArrowDown', 'Enter'])
    const [first, second] = sends
    expect(sends.map((l) => l.primary.attachments)).toEqual([
      ['code-review', 'security-review', 'simplify', 'run', 'dataviz'],
      ['code-review', 'security-review', 'simplify', 'run', 'dataviz', 'pdf'],
    ])
    // Main writes the first: it is saved, and the second, still on its way, stays shown.
    const one = update(m, { _tag: 'saved', loadout: first! })
    expect(one.saved).toEqual(first)
    expect(attachments(one)).toEqual(second!.primary.attachments)
    // Main refusing the first leaves the second shown too.
    expect(attachments(update(m, { _tag: 'save-refused', loadout: first!, message: 'no' }))).toEqual(second!.primary.attachments)
    // Then the second is written, and nothing is on its way.
    const both = update(one, { _tag: 'saved', loadout: second! })
    expect(shown(both)).toBe(both.saved)
    expect(attachments(both)).toEqual(second!.primary.attachments)
  })
})

/** The list as `name mount`, the mount 1-based, or `name -` when free. */
const rows = (m: Model) => skillList(m).map((row) => `${row.name} ${row.mount === null ? '-' : row.mount + 1}`)

describe('mounting', () => {
  it('lists every mountable skill in catalog order, the mounted ones with their mount, and mounts onto the next free mount', () => {
    const m = open(copy)
    expect(rows(m)).toEqual(['code-review 1', 'security-review 2', 'simplify 3', 'run 4', ...extra.map((name) => `${name} -`)])
    expect(nextMount(m)).toBe(4)
    const after = edit(m, mount('pdf'))
    expect(attachments(after).at(4)).toBe('pdf')
    expect(rows(after)).toContain('pdf 5')
    expect(skillList(after)).toHaveLength(skillList(m).length)
    expect(nextMount(after)).toBe(5)
  })

  it('unmounting frees the mount and the later mounts close up', () => {
    const m = edit(open(copy), { _tag: 'unmounted', mount: 1 })
    expect(attachments(m)).toEqual(['code-review', 'simplify', 'run'])
    expect(rows(m).slice(0, 4)).toEqual(['code-review 1', 'security-review -', 'simplify 2', 'run 3'])
    expect(edit(m, { _tag: 'unmounted', mount: 3 }).notice).toEqual({ tone: 'refused', text: 'Mount 04 is empty.' })
    expect(sends).toHaveLength(1)
  })

  it('refuses an eleventh mount with the reason, and keeps the ten', () => {
    const full = saveAll(open(copy), extra.slice(0, 6).map(mount))
    expect(attachments(full)).toHaveLength(MAX_ATTACHMENTS)
    expect(nextMount(full)).toBeNull()
    const refused = edit(full, mount('skill-creator'))
    expect(shown(refused)).toBe(shown(full))
    expect(sends).toHaveLength(6)
    expect(refused.notice).toEqual({ tone: 'refused', text: 'All 10 mounts are full. Unmount one first.' })
  })

  it('refuses a skill the catalog does not mark mountable, and one already mounted', () => {
    const m = open(copy)
    expect(edit(m, mount('pstack:tdd')).notice?.text).toBe('PSTACK:TDD is not mountable.')
    expect(edit(m, mount('simplify')).notice?.text).toBe('SIMPLIFY is already on mount 03. ⌫ unmounts it.')
    expect(sends).toEqual([])
  })
})

describe('the list keeps mounted skills', () => {
  // Rows: code-review, security-review, simplify, and run mounted, then dataviz (row 4) and the rest free.
  it('Return mounts a free row, and the focus stays on that skill, now marked with its mount', () => {
    const m = pressAll(open(copy), ['ArrowDown', 'ArrowDown', 'ArrowDown', 'ArrowDown', 'Enter'])
    expect(attachments(m).at(4)).toBe('dataviz')
    expect(m.focus.skill).toBe(4)
    expect(skillList(m)[m.focus.skill]).toMatchObject({ name: 'dataviz', mount: 4 })
    expect(m.notice).toBeNull()
  })

  it('Return on a mounted row changes nothing and says which mount it is on and that Backspace unmounts it', () => {
    const m = pressAll(open(copy), ['ArrowDown', 'ArrowDown', 'Enter'])
    expect(shown(m)).toBe(copy)
    expect(sends).toEqual([])
    expect(m.notice).toEqual({ tone: 'refused', text: 'SIMPLIFY is already on mount 03. ⌫ unmounts it.' })
  })

  it('Backspace or Delete on a mounted row unmounts it, the focus stays on the skill, and it is free again', () => {
    for (const key of ['Backspace', 'Delete'] as const) {
      const m = pressAll(open(copy), ['ArrowDown', key])
      expect(attachments(m)).toEqual(['code-review', 'simplify', 'run'])
      expect(m.focus).toMatchObject({ region: 'skills', skill: 1 })
      expect(skillList(m)[1]).toMatchObject({ name: 'security-review', mount: null })
      // Return mounts it again, on the next free mount.
      expect(attachments(press(m, 'Enter'))).toEqual(['code-review', 'simplify', 'run', 'security-review'])
    }
  })

  it('Backspace on a free row does nothing', () => {
    const m = pressAll(open(copy), Array.from({ length: 4 }, () => 'ArrowDown' as const))
    expect(keymap(m, 'Backspace')).toBeNull()
    expect(keymap(m, 'Delete')).toBeNull()
  })

  it('a built-in refuses Return and Backspace on the list with the read-only reason', () => {
    for (const keys of [['ArrowDown', 'ArrowDown', 'ArrowDown', 'ArrowDown', 'Enter'], ['Backspace']] as ReadonlyArray<ReadonlyArray<Key>>) {
      const m = pressAll(open(bugHunt), keys)
      expect(shown(m)).toBe(bugHunt)
      expect(m.notice).toEqual({ tone: 'refused', text: readOnly })
    }
    expect(sends).toEqual([])
  })
})

describe('keyboard only', () => {
  const k = (key: string, mods: Partial<{ shiftKey: boolean; metaKey: boolean; ctrlKey: boolean; altKey: boolean }> = {}) =>
    keyOf({ key, shiftKey: false, metaKey: false, ctrlKey: false, altKey: false, ...mods })

  it('reads the screen\'s keys and nothing else: duplicate, rename, and delete live in the loadouts screen\'s class menu, and a mount saves itself', () => {
    expect(k('Backspace')).toBe('Backspace')
    for (const other of [
      k('s', { metaKey: true }),
      k('s', { ctrlKey: true }),
      k('d'),
      k('n'),
      k('Backspace', { metaKey: true }),
      k('a'),
      k('D', { shiftKey: true }),
      k('n', { metaKey: true }),
      k('ArrowUp', { altKey: true }),
    ])
      expect(other).toBeNull()
  })

  it('Tab walks the list and the rail and wraps: the lead model and effort are picked on the loadouts screen, not here', () => {
    const regions = []
    let m = open(copy)
    for (let i = 0; i < 3; i++) {
      regions.push(m.focus.region)
      m = press(m, 'Tab')
    }
    expect(regions).toEqual(['skills', 'rail', 'skills'])
    // Up from the rail goes nowhere, and no key changes the lead.
    const rail = press(open(copy), 'ArrowRight')
    expect(keymap(rail, 'ArrowUp')).toBeNull()
    const pressed = pressAll(rail, ['ArrowUp', 'ArrowLeft', 'ArrowRight', 'Tab', 'ArrowLeft', 'ArrowRight', 'Tab', 'ArrowRight'])
    expect(shown(pressed).primary).toMatchObject({ model: copy.primary.model, effort: copy.primary.effort })
  })

  it('picks a skill with the arrows and Return, and unmounts on the rail', () => {
    // Down six times, past the four mounted rows to DOCX, Return mounts it on mount 05.
    let m = pressAll(open(copy), [...Array.from({ length: 6 }, () => 'ArrowDown' as const), 'Enter'])
    expect(attachments(m).at(4)).toBe('docx')
    // To the rail, left to mount 02, Backspace unmounts security-review.
    m = pressAll(m, ['ArrowRight', 'ArrowLeft', 'ArrowLeft', 'ArrowLeft', 'Backspace'])
    expect(m.focus).toMatchObject({ region: 'rail', mount: 1 })
    expect(attachments(m)).toEqual(['code-review', 'simplify', 'run', 'docx'])
  })

  it('Escape closes at once, with a save on its way, and Return past the list end does nothing', () => {
    expect(keymap(open(bugHunt), 'Escape')).toEqual({ _tag: 'close' })
    const saving = pressAll(open(mine), ['ArrowDown', 'ArrowDown', 'ArrowDown', 'ArrowDown', 'Enter'])
    expect(shown(saving)).not.toBe(saving.saved)
    expect(keymap(saving, 'Escape')).toEqual({ _tag: 'close' })
    const bottom = pressAll(open(copy), Array.from({ length: 20 }, () => 'ArrowDown' as const))
    expect(bottom.focus.skill).toBe(skillList(bottom).length - 1)
    expect(skillList(bottom)).toHaveLength(4 + extra.length)
  })
})

describe('under the list', () => {
  it('counts mounted and free mountable skills, and the focused row\'s position', () => {
    const m = open(copy)
    expect(listCount(m)).toEqual({ mounted: 4, free: 8, position: 1, total: 12 })
    const after = pressAll(m, ['ArrowDown', 'ArrowDown', 'ArrowDown', 'ArrowDown', 'Enter'])
    expect(listCount(after)).toEqual({ mounted: 5, free: 7, position: 5, total: 12 })
    expect(listCount(press(after, 'Backspace'))).toEqual({ mounted: 4, free: 8, position: 5, total: 12 })
  })
})

describe('the footer', () => {
  const right = (m: Model) => hintsFor(m)[1].map(([key, label]) => `${key} ${label}`)
  it('names only the key that acts where the focus is: a free row mounts on the next mount, a mounted row and the rail unmount', () => {
    // My hunt mounts four, so its first row is mounted and its fifth, dataviz, is free.
    const mounted = open(mine)
    expect(right(mounted)).toEqual(['⌫ UNMOUNT', 'ESC BACK'])
    const free = pressAll(mounted, ['ArrowDown', 'ArrowDown', 'ArrowDown', 'ArrowDown'])
    expect(right(free)).toEqual(['↵ MOUNT IN 05', 'ESC BACK'])
    const rail = press(mounted, 'ArrowRight')
    expect(rail.focus.region).toBe('rail')
    expect(right(rail)).toEqual(['⌫ UNMOUNT', 'ESC BACK'])
    for (const m of [mounted, free, rail]) for (const gone of ['MODEL', 'EFFORT', 'DUPLICATE', 'RENAME', 'DELETE']) expect(hintsFor(m).flat().map(([, label]) => label)).not.toContain(gone)
  })

  it('on a free row with every mount full, names no key and says the mounts are full', () => {
    const full = saveAll(open(copy), extra.slice(0, 6).map(mount))
    const free = pressAll(full, Array.from({ length: 20 }, () => 'ArrowDown' as const))
    expect(skillList(free)[free.focus.skill]?.mount).toBeNull()
    expect(hintsFor(free)[1]).toEqual([['', 'ALL 10 MOUNTED'], ['ESC', 'BACK']])
    expect(press(free, 'Enter').notice).toEqual({ tone: 'refused', text: 'All 10 mounts are full. Unmount one first.' })
  })
})

describe('saving the mounts as a build', () => {
  const k = (key: string, mods: Partial<{ shiftKey: boolean; metaKey: boolean }> = {}) => keyOf({ key, shiftKey: false, metaKey: false, ctrlKey: false, altKey: false, ...mods })

  it('B anywhere on the screen saves the shown class’s mounts, one still on its way to main included', () => {
    expect(k('b')).toBe('b')
    expect(k('B', { shiftKey: true })).toBeNull()
    expect(k('b', { metaKey: true })).toBeNull()
    const m = edits(open(mine), [mount('dataviz')])
    expect(shown(m)).not.toBe(m.saved)
    for (const at of [m, press(m, 'ArrowRight')]) expect(keymap(at, 'b')).toEqual({ _tag: 'save-build' })
    expect(buildRequest(m)).toEqual({ ok: true, attachments: ['code-review', 'security-review', 'simplify', 'run', 'dataviz'] })
  })

  it('names the build main saved in the notice, and leaves the class as it was', () => {
    const m = saveAll(open(mine), [mount('dataviz')])
    const saved = update(m, { _tag: 'build-saved', build: { id: BuildId.make('build-1'), name: 'Build 1', attachments: attachments(m) } })
    expect(saved.notice).toEqual({ tone: 'done', text: 'Saved as Build 1.' })
    expect(shown(saved)).toBe(shown(m))
    expect(sends).toHaveLength(1)
  })

  it('refuses an empty rail with the reason', () => {
    const empty = saveAll(open(mine), [0, 1, 2, 3].map(() => ({ _tag: 'unmounted', mount: 0 }) as Edit))
    expect(attachments(empty)).toEqual([])
    expect(buildRequest(empty)).toEqual({ ok: false, reason: 'The rail is empty. Mount a skill to save a build.' })
  })

  it('a built-in may save its mounts as a build, because a build is not the class', () => {
    expect(buildRequest(open(bugHunt))).toEqual({ ok: true, attachments: bugHunt.primary.attachments })
  })

  it('B is in the footer, and Command S is not: a mount saves itself', () => {
    expect(hintsFor(open(mine))[0]).toEqual([['Q E', 'CATEGORY'], ['⇥', 'NEXT'], ['B', 'SAVE AS BUILD']])
    for (const m of [open(mine), press(open(mine), 'ArrowRight'), open(bugHunt)]) expect(hintsFor(m).flat().map(([key]) => key)).not.toContain('⌘S')
  })
})

describe('category tabs', () => {
  it('shows ALL, then each category with a mountable skill, in the board\'s order', () => {
    expect(tabs(open(copy))).toEqual(['all', 'quality', 'design', 'files', 'build', 'meta'])
  })

  it('E and Q step through the tabs from their first row, wrapping, wherever the focus is', () => {
    const quality = press(open(copy), 'e')
    expect(quality.focus).toMatchObject({ region: 'skills', tab: 'quality', skill: 0 })
    expect(rows(quality)).toEqual(['code-review 1', 'security-review 2', 'simplify 3'])
    expect(listCount(quality)).toMatchObject({ mounted: 3, free: 0, total: 3 })
    const files = pressAll(quality, ['ArrowDown', 'e', 'e'])
    expect(files.focus).toMatchObject({ tab: 'files', skill: 0 })
    expect(rows(files)).toEqual(['pdf -', 'docx -', 'xlsx -', 'pptx -'])
    expect(press(open(copy), 'q').focus.tab).toBe('meta')
    expect(pressAll(open(copy), ['ArrowRight', 'e']).focus).toMatchObject({ region: 'skills', tab: 'quality' })
  })

  it('a mount from a tab lands on the next free mount, as from ALL', () => {
    const files = pressAll(open(copy), ['e', 'e', 'e', 'Enter'])
    expect(attachments(files).at(4)).toBe('pdf')
    expect(rows(files)[0]).toBe('pdf 5')
  })
})
