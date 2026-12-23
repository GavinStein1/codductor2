import type { BuildItem } from '@loadout/core/ipc'
import { Effort, OperatorPack, operators, PermissionMode, type Build, type Catalog, type Loadout, type ModelAlias } from '@loadout/core/schema'
import { statsFor, type ModelStats } from './modelStats.js'

/**
 * Every slot of a class but ammo is picked from a list, as a shooter's create-a-class does: the slot's options, the
 * equipped one marked, the focused one previewed, and Return equips it. The options are read from the catalog and the
 * class each time, never stored. Ammo is three typed limits.
 */
export const pickerSlots = ['primary', 'operator', 'secondary1', 'secondary2', 'melee', 'tactical', 'lethal'] as const
export type PickerSlot = (typeof pickerSlots)[number]

export const tuneRows = ['effort', 'count', 'permissions'] as const
export type TuneRow = (typeof tuneRows)[number]

/** What a slot tunes on what it holds: a model's effort level, a secondary's count at once, an operator's permissions. */
export type Tune = { readonly effort: Effort; readonly count: number; readonly permissions: PermissionMode }

/**
 * Where a picker's keys go: the option list, or one of its tune rows. The lead model picker adds the builds column, whose
 * `row` indexes `buildRows`: `builds` points at a row, `renaming` holds a build's name as typed, and `deleting` waits
 * for the second ⌫. One value, so the keys can never be in two places at once.
 */
export type PickerFocus =
  | { readonly _tag: 'list' }
  | { readonly _tag: 'tune'; readonly row: TuneRow }
  | { readonly _tag: 'builds'; readonly row: number }
  | { readonly _tag: 'renaming'; readonly row: number; readonly text: string }
  | { readonly _tag: 'deleting'; readonly row: number }
export type BuildsFocus = Extract<PickerFocus, { readonly _tag: 'builds' | 'renaming' | 'deleting' }>

export const inBuilds = (focus: PickerFocus): focus is BuildsFocus => focus._tag === 'builds' || focus._tag === 'renaming' || focus._tag === 'deleting'

export type Picker = {
  readonly slot: PickerSlot
  /** The focused option, as an index into the slot's options. It stays put while the builds column has the keys. */
  readonly cursor: number
  readonly focus: PickerFocus
  /** The tune as set. Each model shows it held to its own effort levels. A slot with no tune rows never reads it. */
  readonly tune: Tune
}

export const ammoLimits = ['dollars', 'turns', 'minutes'] as const
export type AmmoLimit = (typeof ammoLimits)[number]

/** Each limit as typed: empty is no limit. Main checks the number when the class is saved. */
export type AmmoEditor = { readonly slot: 'ammo'; readonly row: AmmoLimit; readonly text: Readonly<Record<AmmoLimit, string>> }

export type Editor = Picker | AmmoEditor
export type EditableSlot = Editor['slot']

export const effortName: Record<Effort, string> = { low: 'LOW', medium: 'MED', high: 'HIGH', xhigh: 'XHIGH', max: 'MAX' }

/** The effort to keep when the model changes: the current one if the model supports it, else the nearest below, else its lowest. */
export function resolveEffort(current: Effort, supported: ReadonlyArray<Effort>): Effort {
  if (supported.includes(current)) return current
  const order = Effort.literals
  const below = supported.filter((e) => order.indexOf(e) < order.indexOf(current))
  return below.at(-1) ?? supported[0]!
}

/** The item `by` steps from `current` in `items`, held at either end. An item not in the list steps from before the first. */
export function stepIn<A>(items: ReadonlyArray<A>, current: A, by: 1 | -1): A {
  const i = items.indexOf(current)
  return items[i < 0 ? 0 : Math.max(0, Math.min(items.length - 1, i + by))]!
}

// The registry: one entry per slot says what it offers and how it reads and writes the class.

export type Option = {
  /** The model, server, or operator, or null for none. */
  readonly value: string | null
  readonly label: string
  readonly equipped: boolean
  /** That it is equipped, else where else the class holds it, else null. */
  readonly note: string | null
  /** The model's effort levels when the slot tunes this option, else null. */
  readonly efforts: ReadonlyArray<Effort> | null
  /** The class with this option in the slot, at `tune`. */
  readonly equip: (loadout: Loadout, tune: Tune) => Loadout
  /** A model's family stats, else null. */
  readonly stats: ModelStats | null
}

type Entry = {
  readonly title: string
  readonly subtitle: string
  /** The tune rows of every option but none. */
  readonly rows: ReadonlyArray<TuneRow>
  readonly options: (catalog: Catalog, loadout: Loadout) => ReadonlyArray<Option>
  /** The tune the class holds in the slot. */
  readonly tune: (loadout: Loadout) => Tune
  /** Each field the slot holds, as the compare strip shows it. */
  readonly fields: (loadout: Loadout) => ReadonlyArray<readonly [string, string]>
}

const untuned: Tune = { effort: 'medium', count: 1, permissions: 'default' }
const upper = (s: string) => s.toUpperCase()
const words = (camel: string) => camel.replace(/([a-z])([A-Z])/g, '$1 $2').toUpperCase()

const option = (value: string | null, label: string, equipped: boolean, note: string | null, efforts: Option['efforts'], equip: Option['equip']): Option => ({
  value,
  label,
  equipped,
  note: equipped ? '✓ EQUIPPED' : note,
  efforts,
  equip,
  stats: null,
})
const modelOption = (alias: ModelAlias, equipped: boolean, note: string | null, efforts: Option['efforts'], equip: Option['equip']): Option => ({
  ...option(alias, upper(alias), equipped, note, efforts, equip),
  stats: statsFor(alias),
})
const none = (equipped: boolean, equip: Option['equip']) => option(null, 'NONE', equipped, 'EMPTY', null, equip)

/** Where else the class holds `model`, outside `slot`. */
function modelNote(loadout: Loadout, slot: PickerSlot, model: string): string | null {
  const held = [
    ['primary', loadout.primary.model, 'LEAD MODEL'],
    ['secondary1', loadout.secondary1?.model, 'IN SECONDARY 1'],
    ['secondary2', loadout.secondary2?.model, 'IN SECONDARY 2'],
    ['melee', loadout.melee, 'MELEE FALLBACK'],
  ] as const
  return held.find(([s, m]) => s !== slot && m === model)?.[2] ?? null
}

/** A class always sets the primary's and a secondary's effort, so a model with no effort levels is not offered for one. */
const tunedModels = (catalog: Catalog) => catalog.models.filter((m) => m.efforts.length > 0)

const secondary = (slot: 'secondary1' | 'secondary2', subtitle: string): Entry => ({
  title: slot === 'secondary1' ? 'SECONDARY WEAPON 1' : 'SECONDARY WEAPON 2',
  subtitle,
  rows: ['effort', 'count'],
  options: (catalog, loadout) => [
    none(loadout[slot] === null, (l) => ({ ...l, [slot]: null })),
    ...tunedModels(catalog).map((m) =>
      modelOption(m.alias, loadout[slot]?.model === m.alias, modelNote(loadout, slot, m.alias), m.efforts, (l, t) => ({
        ...l,
        [slot]: { model: m.alias, effort: resolveEffort(t.effort, m.efforts), count: t.count },
      })),
    ),
  ],
  tune: (loadout) => {
    const s = loadout[slot]
    return s === null ? untuned : { ...untuned, effort: s.effort, count: s.count }
  },
  fields: (loadout) => {
    const s = loadout[slot]
    return [
      ['MODEL', s === null ? 'NONE' : upper(s.model)],
      ['EFFORT', s === null ? '—' : effortName[s.effort]],
      ['COUNT', s === null ? '—' : `× ${s.count}`],
    ]
  },
})

const server = (slot: 'tactical' | 'lethal', other: 'tactical' | 'lethal'): Entry => ({
  title: upper(slot),
  subtitle: 'MCP SERVER',
  rows: [],
  options: (catalog, loadout) => [
    none(loadout[slot] === null, (l) => ({ ...l, [slot]: null })),
    ...catalog.mcpServers.map((s) =>
      option(s, upper(s), loadout[slot] === s, loadout[other] === s ? `IN ${upper(other)}` : null, null, (l) => ({ ...l, [slot]: s })),
    ),
  ],
  tune: () => untuned,
  fields: (loadout) => [['SERVER', upper(loadout[slot] ?? 'none')]],
})

export const registry: { readonly [S in PickerSlot]: Entry } = {
  primary: {
    title: 'PRIMARY WEAPON',
    subtitle: 'LEAD MODEL',
    rows: ['effort'],
    options: (catalog, loadout) =>
      tunedModels(catalog).map((m) =>
        modelOption(m.alias, loadout.primary.model === m.alias, modelNote(loadout, 'primary', m.alias), m.efforts, (l, t) => ({
          ...l,
          primary: { ...l.primary, model: m.alias, effort: resolveEffort(t.effort, m.efforts) },
        })),
      ),
    tune: (loadout) => ({ ...untuned, effort: loadout.primary.effort }),
    // The mounts row depends on the focused build, so `pickerView` adds it.
    fields: ({ primary }) => [
      ['MODEL', upper(primary.model)],
      ['EFFORT', effortName[primary.effort]],
    ],
  },
  operator: {
    title: 'OPERATOR',
    subtitle: 'SKILL PACK',
    rows: ['permissions'],
    options: (_, loadout) =>
      OperatorPack.literals.map((pack) =>
        option(pack, upper(operators[pack].name), loadout.operator.pack === pack, `ALL OF ${upper(operators[pack].plugin)}`, null, (l, t) => ({
          ...l,
          operator: { pack, permissions: t.permissions },
        })),
      ),
    tune: (loadout) => ({ ...untuned, permissions: loadout.operator.permissions }),
    fields: ({ operator }) => [
      ['PACK', upper(operators[operator.pack].name)],
      ['PERMISSIONS', words(operator.permissions)],
    ],
  },
  secondary1: secondary('secondary1', 'WORKER MODEL'),
  secondary2: secondary('secondary2', 'REVIEWER MODEL'),
  melee: {
    title: 'MELEE',
    subtitle: 'FALLBACK MODEL',
    rows: [],
    // Any model, one with no effort levels included: the fallback sets none.
    options: (catalog, loadout) => [
      none(loadout.melee === null, (l) => ({ ...l, melee: null })),
      ...catalog.models.map((m) =>
        modelOption(m.alias, loadout.melee === m.alias, modelNote(loadout, 'melee', m.alias), null, (l) => ({ ...l, melee: m.alias })),
      ),
    ],
    tune: () => untuned,
    fields: ({ melee }) => [['FALLBACK', upper(melee ?? 'none')]],
  },
  tactical: server('tactical', 'lethal'),
  lethal: server('lethal', 'tactical'),
}

// A picker: what it shows, and how its keys move it.

/** The picker on `slot`, its cursor on the option the class holds, and the class's tune. */
export function openPicker(slot: PickerSlot, catalog: Catalog, loadout: Loadout): Picker {
  const entry = registry[slot]
  return { slot, cursor: Math.max(0, entry.options(catalog, loadout).findIndex((o) => o.equipped)), focus: { _tag: 'list' }, tune: entry.tune(loadout) }
}

/** A row of the lead picker's builds column: + NEW BUILD first, then each saved build. */
export type BuildRow = { readonly _tag: 'new' } | { readonly _tag: 'build'; readonly item: BuildItem }

/** The builds column's rows, read from the saved builds each time. Only the lead model picker has the column. */
export const buildRows = (slot: PickerSlot, builds: ReadonlyArray<BuildItem>): ReadonlyArray<BuildRow> =>
  slot === 'primary' ? [{ _tag: 'new' }, ...builds.map((item) => ({ _tag: 'build' as const, item }))] : []

/** One row of the compare strip. `now` is null when the field is kept. `struck` draws `was` crossed out, as replaced. */
export type CompareRow = { readonly field: string; readonly was: string; readonly now: string | null; readonly struck: boolean }

export type PickerView = {
  readonly options: ReadonlyArray<Option>
  readonly focused: Option
  /** The focused option's tune rows, none for an option that tunes nothing. */
  readonly rows: ReadonlyArray<TuneRow>
  /** The tune held to the focused model's effort levels. */
  readonly tune: Tune
  /** The lead picker's builds column, empty on any other picker. */
  readonly builds: ReadonlyArray<BuildRow>
  /** The build the builds column points at, or null. */
  readonly build: Build | null
  /** The class with the focused option equipped, and the focused build's mounts: what Return saves. */
  readonly preview: Loadout
  /** Each field the slot holds, before and with the preview. */
  readonly compare: ReadonlyArray<CompareRow>
}

export function pickerView(picker: Picker, catalog: Catalog, loadout: Loadout, saved: ReadonlyArray<BuildItem>): PickerView {
  const entry = registry[picker.slot]
  const options = entry.options(catalog, loadout)
  const focused = options[picker.cursor]!
  const tune = focused.efforts === null ? picker.tune : { ...picker.tune, effort: resolveEffort(picker.tune.effort, focused.efforts) }
  const builds = buildRows(picker.slot, saved)
  const row = inBuilds(picker.focus) ? builds[picker.focus.row] : undefined
  const build = row?._tag === 'build' ? row.item.build : null
  const equipped = focused.equip(loadout, tune)
  const preview = build === null ? equipped : { ...equipped, primary: { ...equipped.primary, attachments: build.attachments } }
  const after = entry.fields(preview)
  const compare = entry.fields(loadout).map(([field, was], i): CompareRow => {
    const now = after[i]![1]
    return { field, was, now: now === was ? null : now, struck: now !== was }
  })
  const mounts = loadout.primary.attachments.length
  const mountsRow: CompareRow =
    build === null
      ? { field: 'MOUNTS', was: `${mounts} · NO BUILD CHOSEN`, now: null, struck: false }
      : { field: 'MOUNTS', was: `${mounts} → ${build.attachments.length}`, now: upper(build.name), struck: false }
  return {
    options,
    focused,
    rows: focused.value === null ? [] : entry.rows,
    tune,
    builds,
    build,
    preview,
    compare: picker.slot === 'primary' ? [...compare, mountsRow] : compare,
  }
}

/** The picker with the builds column back on its list, from renaming or an armed delete. Any other focus stays. */
export const buildsList = (picker: Picker): Picker => (inBuilds(picker.focus) ? { ...picker, focus: { _tag: 'builds', row: picker.focus.row } } : picker)

/** Up and Down in the list: the next option, held at either end. */
export const moveCursor = (picker: Picker, by: 1 | -1, view: PickerView): Picker => ({
  ...picker,
  cursor: Math.max(0, Math.min(view.options.length - 1, picker.cursor + by)),
})

/**
 * Left and Right on a tune row: the effort through the focused model's levels, the count, which stays at one or more,
 * or the permission mode through every mode.
 */
export function stepTune(picker: Picker, row: TuneRow, by: 1 | -1, view: PickerView): Picker {
  if (view.rows.length === 0) return picker
  const efforts = view.focused.efforts
  switch (row) {
    case 'effort':
      return efforts === null ? picker : { ...picker, tune: { ...view.tune, effort: stepIn(efforts, view.tune.effort, by) } }
    case 'count':
      return { ...picker, tune: { ...view.tune, count: Math.max(1, view.tune.count + by) } }
    case 'permissions':
      return { ...picker, tune: { ...view.tune, permissions: stepIn(PermissionMode.literals, view.tune.permissions, by) } }
  }
}

// Ammo.

const limitText = (n: number | null) => (n === null ? '' : String(n))

export function openEditor(loadout: Loadout, slot: EditableSlot, catalog: Catalog): Editor {
  if (slot !== 'ammo') return openPicker(slot, catalog, loadout)
  const { dollars, turns, minutes } = loadout.ammo
  return { slot, row: 'dollars', text: { dollars: limitText(dollars), turns: limitText(turns), minutes: limitText(minutes) } }
}

/** What a limit field keeps of the typed text: digits and a decimal point. */
export const limitInput = (text: string) => text.replace(/[^0-9.]/g, '')

/**
 * The class with the editor's value written into its slot, or why the value is not a value at all. Whether a value is
 * allowed, such as a limit above zero, a whole number of turns, or a fallback other than the lead, is main's rule,
 * checked when the class is saved.
 */
export function commitEditor(
  loadout: Loadout,
  editor: Editor,
  catalog: Catalog,
  builds: ReadonlyArray<BuildItem>,
): { readonly ok: true; readonly loadout: Loadout } | { readonly ok: false; readonly reason: string } {
  if (editor.slot !== 'ammo') return { ok: true, loadout: pickerView(editor, catalog, loadout, builds).preview }
  const ammo: Record<AmmoLimit, number | null> = { dollars: null, turns: null, minutes: null }
  for (const limit of ammoLimits) {
    const text = editor.text[limit].trim()
    if (text === '') continue
    const n = Number(text)
    if (!Number.isFinite(n)) return { ok: false, reason: `${limit.toUpperCase()} ${text} is not a number.` }
    ammo[limit] = n
  }
  return { ok: true, loadout: { ...loadout, ammo } }
}
