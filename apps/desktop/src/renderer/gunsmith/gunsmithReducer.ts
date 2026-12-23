import { answered, noSaves, sent, shownOver, type SaveMsg, type Saves } from '../saves.js'
import { MAX_ATTACHMENTS, skillCategories, type Build, type Catalog, type Loadout, type SkillCategory, type SkillName } from '@loadout/core/schema'

/**
 * The screen's regions, in Tab order. The lead model and its effort are picked on the loadouts screen, and the class
 * is duplicated, renamed, and deleted from its options menu there, so the gunsmith is only about mounts.
 */
export const regions = ['skills', 'rail'] as const
export type Region = (typeof regions)[number]

/** A tab over the skill list: every skill, or one category's. */
export type Tab = 'all' | SkillCategory

/** Where the keyboard is: a region, the list's tab, the row it points at in that tab's list, and the mount it points at on the rail. */
export type Focus = { readonly region: Region; readonly tab: Tab; readonly skill: number; readonly mount: number }

export type Notice = { readonly tone: 'refused' | 'done'; readonly text: string }

/** Why a built-in takes no edit, and where to copy it. */
export const readOnly = (loadout: Loadout) => `${loadout.name} is built in and read-only. Press O on the loadouts screen to duplicate it.`

/**
 * Mounting is saving, as in Call of Duty's create-a-class: each mount or unmount goes to `classes.save` at once, and
 * there is no draft.
 */
export type Model = {
  /** Null until main answers `catalog.get`. */
  readonly catalog: Catalog | null
  readonly loadError: string | null
  /** The class as main last confirmed it: listed, or written. */
  readonly saved: Loadout
  /** The class as last sent to `classes.save`, shown over `saved` until main answers. Empty when no save is on its way. */
  readonly saving: Saves
  readonly focus: Focus
  /** Why the last change was refused, or what the last save did. */
  readonly notice: Notice | null
}

/** The class the screen shows: as last sent while main has not answered, else as saved. */
export const shown = (model: Model): Loadout => shownOver(model.saving, model.saved)

/** A change to the class. Each one is checked against the rules in `refusal`, then sent to `classes.save`. */
export type Edit =
  | { readonly _tag: 'mounted'; readonly skill: SkillName }
  | { readonly _tag: 'unmounted'; readonly mount: number }

export type Msg =
  | { readonly _tag: 'catalog-loaded'; readonly catalog: Catalog }
  | { readonly _tag: 'catalog-failed'; readonly message: string }
  | { readonly _tag: 'focused'; readonly focus: Focus }
  /** A mount or unmount moves the screen through `sent`, then `saved` or `save-refused`. */
  | SaveMsg
  /** Main saved the shown class's mounts as `build`. */
  | { readonly _tag: 'build-saved'; readonly build: Build }
  | { readonly _tag: 'failed'; readonly message: string }

/** The screen on `loadout`, a class main listed. */
export const init = (loadout: Loadout): Model => ({
  catalog: null,
  loadError: null,
  saved: loadout,
  saving: noSaves,
  focus: { region: 'skills', tab: 'all', skill: 0, mount: Math.min(loadout.primary.attachments.length, MAX_ATTACHMENTS - 1) },
  notice: null,
})

// What the screen offers, from the catalog.

/** A list row: a skill the catalog marks mountable, and the mount it is on, 0-based, or null when it is free. */
export type SkillRow = Catalog['skills'][number] & { readonly mount: number | null }

const mountable = (model: Model) => model.catalog?.skills.filter((s) => s.mountable) ?? []

/** The tabs over the list: ALL, then each category that has a mountable skill, in `skillCategories` order. */
export const tabs = (model: Model): ReadonlyArray<Tab> => {
  const present = new Set(mountable(model).map((s) => s.category))
  return ['all', ...skillCategories.filter((c) => present.has(c))]
}

/** The skills the catalog marks mountable under the focused tab, in catalog order, the class's mounted ones included. */
export const skillList = (model: Model): ReadonlyArray<SkillRow> => {
  const attachments = shown(model).primary.attachments
  const { tab } = model.focus
  return mountable(model)
    .filter((s) => tab === 'all' || s.category === tab)
    .map((s) => {
      const at = attachments.indexOf(s.name)
      return { ...s, mount: at >= 0 ? at : null }
    })
}

/** What the line under the list counts: mounted and free rows, and the focused row's position, 1-based, of the total. */
export const listCount = (model: Model) => {
  const list = skillList(model)
  const mounted = list.filter((row) => row.mount !== null).length
  return { mounted, free: list.length - mounted, position: model.focus.skill + 1, total: list.length }
}

/** The mount the next skill goes on, 0-based, or null when every mount is full. */
export const nextMount = (model: Model): number | null => {
  const n = shown(model).primary.attachments.length
  return n < MAX_ATTACHMENTS ? n : null
}

const two = (n: number) => String(n).padStart(2, '0')
const upper = (s: string) => s.toUpperCase()

// The rules. One place says why a change is refused.

function refusal(model: Model, edit: Edit): string | null {
  const loadout = shown(model)
  if (loadout.source === 'builtin') return readOnly(loadout)
  if (model.catalog === null) return 'The catalog is still loading.'
  const attachments = loadout.primary.attachments
  switch (edit._tag) {
    case 'mounted': {
      const at = attachments.indexOf(edit.skill)
      if (at >= 0) return `${upper(edit.skill)} is already on mount ${two(at + 1)}. ⌫ unmounts it.`
      if (!model.catalog.skills.some((s) => s.name === edit.skill && s.mountable)) return `${upper(edit.skill)} is not mountable.`
      if (attachments.length >= MAX_ATTACHMENTS) return `All ${MAX_ATTACHMENTS} mounts are full. Unmount one first.`
      return null
    }
    case 'unmounted':
      return edit.mount < attachments.length ? null : `Mount ${two(edit.mount + 1)} is empty.`
  }
}

function apply(loadout: Loadout, edit: Edit): Loadout {
  const primary = loadout.primary
  switch (edit._tag) {
    case 'mounted':
      return { ...loadout, primary: { ...primary, attachments: [...primary.attachments, edit.skill] } }
    case 'unmounted':
      return { ...loadout, primary: { ...primary, attachments: primary.attachments.filter((_, i) => i !== edit.mount) } }
  }
}

/**
 * What an edit sends to `classes.save`: the shown class with the edit made, so a key pressed while a save is on its
 * way builds on it. Or why the edit is refused. Main parses the class again before it writes.
 */
export function editRequest(model: Model, edit: Edit): { readonly ok: true; readonly loadout: Loadout } | { readonly ok: false; readonly reason: string } {
  const reason = refusal(model, edit)
  return reason === null ? { ok: true, loadout: apply(shown(model), edit) } : { ok: false, reason }
}

export function update(model: Model, msg: Msg): Model {
  switch (msg._tag) {
    case 'sent':
      return { ...model, saving: sent(model.saving, msg.loadout), notice: null }
    case 'saved':
      return { ...model, saved: msg.loadout, saving: answered(model.saving, msg.loadout), notice: { tone: 'done', text: `Saved ${msg.loadout.name}.` } }
    case 'save-refused':
      return { ...model, saving: answered(model.saving, msg.loadout), notice: { tone: 'refused', text: msg.message } }
    case 'catalog-loaded':
      return { ...model, catalog: msg.catalog, loadError: null }
    case 'catalog-failed':
      return { ...model, loadError: msg.message }
    case 'focused':
      return { ...model, focus: msg.focus }
    case 'build-saved':
      return { ...model, notice: { tone: 'done', text: `Saved as ${msg.build.name}.` } }
    case 'failed':
      return { ...model, notice: { tone: 'refused', text: msg.message } }
  }
}

/**
 * The mounts B sends to `builds.create`: the shown class's, a mount still on its way to main included, or why there
 * are none. A built-in may save its mounts as a build, because a build is not the class. Main names the build.
 */
export function buildRequest(model: Model): { readonly ok: true; readonly attachments: ReadonlyArray<SkillName> } | { readonly ok: false; readonly reason: string } {
  const { attachments } = shown(model).primary
  return attachments.length === 0 ? { ok: false, reason: 'The rail is empty. Mount a skill to save a build.' } : { ok: true, attachments }
}

// Keys.

/** The footer's key hints, left and right, for what the keys do right now. */
export type Hints = readonly [ReadonlyArray<readonly [string, string]>, ReadonlyArray<readonly [string, string]>]
export function hintsFor(model: Model): Hints {
  return [
    [['Q E', 'CATEGORY'], ['⇥', 'NEXT'], ['B', 'SAVE AS BUILD']],
    [...here(model), ['ESC', 'BACK']],
  ]
}

/** What Return or Backspace does where the focus is. On the list it depends on the row: a free row mounts, a mounted one unmounts. */
function here(model: Model): ReadonlyArray<readonly [string, string]> {
  if (model.focus.region === 'rail') return [['⌫', 'UNMOUNT']]
  const row = skillList(model)[model.focus.skill]
  if (row === undefined) return []
  if (row.mount !== null) return [['⌫', 'UNMOUNT']]
  const next = nextMount(model)
  return next === null ? [['', `ALL ${MAX_ATTACHMENTS} MOUNTED`]] : [['↵', `MOUNT IN ${two(next + 1)}`]]
}

export const keys = ['Tab', 'Shift+Tab', 'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Enter', 'Escape', 'Backspace', 'Delete', 'b', 'q', 'e'] as const
export type Key = (typeof keys)[number]

/** The keys this screen reads, from a keydown. */
export function keyOf(e: { readonly key: string; readonly shiftKey: boolean; readonly metaKey: boolean; readonly ctrlKey: boolean; readonly altKey: boolean }): Key | null {
  if (e.altKey || e.metaKey || e.ctrlKey) return null
  if (e.key === 'Tab') return e.shiftKey ? 'Shift+Tab' : 'Tab'
  if (e.shiftKey) return null
  return (keys as ReadonlyArray<string>).includes(e.key) ? (e.key as Key) : null
}

export type Action =
  | { readonly _tag: 'focus'; readonly focus: Focus }
  /** Send the shown class with the edit made to `classes.save`, or refuse it. */
  | { readonly _tag: 'edit'; readonly edit: Edit }
  /** Save the shown class's mounts as a new build. */
  | { readonly _tag: 'save-build' }
  | { readonly _tag: 'close' }

const focus = (f: Focus): Action => ({ _tag: 'focus', focus: f })
const edit = (e: Edit): Action => ({ _tag: 'edit', edit: e })

/** Backspace on a mounted row: the rail's unmount, of that row's mount. Nothing on a free row. */
const unmountRow = (m: Model, f: Focus): Action | null => {
  const mount = skillList(m)[f.skill]?.mount ?? null
  return mount === null ? null : edit({ _tag: 'unmounted', mount })
}

/** Each region's own keys. */
const byRegion: { readonly [R in Region]: Partial<Record<Key, (m: Model, f: Focus) => Action | null>> } = {
  skills: {
    ArrowUp: (_, f) => focus({ ...f, skill: Math.max(0, f.skill - 1) }),
    ArrowDown: (m, f) => focus({ ...f, skill: Math.max(0, Math.min(skillList(m).length - 1, f.skill + 1)) }),
    ArrowRight: (_, f) => focus({ ...f, region: 'rail' }),
    Enter: (m, f) => {
      const row = skillList(m)[f.skill]
      return row === undefined ? null : edit({ _tag: 'mounted', skill: row.name })
    },
    Backspace: (m, f) => unmountRow(m, f),
    Delete: (m, f) => unmountRow(m, f),
  },
  rail: {
    ArrowLeft: (_, f) => focus(f.mount === 0 ? { ...f, region: 'skills' } : { ...f, mount: f.mount - 1 }),
    ArrowRight: (_, f) => focus({ ...f, mount: Math.min(MAX_ATTACHMENTS - 1, f.mount + 1) }),
    Backspace: (_, f) => edit({ _tag: 'unmounted', mount: f.mount }),
    Delete: (_, f) => edit({ _tag: 'unmounted', mount: f.mount }),
  },
}

const cycle = <T>(list: ReadonlyArray<T>, at: T, by: 1 | -1) => list[(list.indexOf(at) + by + list.length) % list.length]!
const step = (region: Region, by: 1 | -1) => cycle(regions, region, by)

/** Q and E: the previous or next tab, from its first row, wherever the focus is. */
const switchTab = (m: Model, f: Focus, by: 1 | -1): Action => focus({ ...f, region: 'skills', tab: cycle(tabs(m), f.tab, by), skill: 0 })

/** What a key does where the focus is, or null when it does nothing here. */
export function keymap(model: Model, key: Key): Action | null {
  const f = model.focus
  if (key === 'Escape') return { _tag: 'close' }
  if (key === 'b') return { _tag: 'save-build' }
  if (key === 'q') return switchTab(model, f, -1)
  if (key === 'e') return switchTab(model, f, 1)
  if (key === 'Tab') return focus({ ...f, region: step(f.region, 1) })
  if (key === 'Shift+Tab') return focus({ ...f, region: step(f.region, -1) })
  return byRegion[f.region][key]?.(model, f) ?? null
}
