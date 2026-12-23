import { WorkspaceId, type ClassItem } from '@loadout/core/ipc'
import { operators, ownerOf, RepoPath, type Catalog, type Loadout } from '@loadout/core/schema'
import type { Notice } from '../menu/menu.js'

export const topItems = ['mode', 'briefing', 'classes', 'deploy'] as const
export type TopItem = (typeof topItems)[number]

export type Screen =
  | { readonly _tag: 'top'; readonly cursor: TopItem }
  | { readonly _tag: 'mode'; readonly cursor: number }
  | { readonly _tag: 'briefing' }
  | { readonly _tag: 'deploy'; readonly cursor: number }

export type Model = {
  readonly screen: Screen
  readonly repo: string
  readonly history: ReadonlyArray<string>
  /** Repos removed from the history, which a workspace still open in one does not bring back. */
  readonly removed: ReadonlyArray<string>
  readonly newDir: string
  readonly briefing: string
  readonly suffix: string
  readonly classes: ReadonlyArray<ClassItem> | null
  readonly loadError: string | null
  readonly catalog: Catalog | null
  readonly notice: Notice | null
}

export const historyCap = 8
const removedCap = 64

const capped = (repos: ReadonlyArray<string>) => [...new Set(repos)].slice(0, historyCap)

function parseRepos(stored: string | null): ReadonlyArray<string> | null {
  if (stored === null) return null
  let raw: unknown
  try {
    raw = JSON.parse(stored)
  } catch {
    return null
  }
  if (!Array.isArray(raw)) return null
  return [...new Set(raw.filter((r): r is string => typeof r === 'string').map((r) => r.trim()).filter((r) => r !== ''))]
}

export function parseHistory(stored: string | null, legacy: string | null): ReadonlyArray<string> {
  const seed = legacy === null || legacy.trim() === '' ? [] : [legacy.trim()]
  const repos = parseRepos(stored)
  return repos === null ? seed : capped(repos)
}

export const parseRemoved = (stored: string | null): ReadonlyArray<string> => parseRepos(stored) ?? []

export const withRepos = (history: ReadonlyArray<string>, repos: ReadonlyArray<string>, removed: ReadonlyArray<string> = []) =>
  capped([...history, ...repos.filter((r) => !removed.includes(r))])

export const rememberRepo = (history: ReadonlyArray<string>, repo: string) => capped([repo, ...history])

export type Repos = { readonly history: ReadonlyArray<string>; readonly removed: ReadonlyArray<string> }

/** The history and removed list after a deploy into `repo`, which puts it back at the top if it was removed. */
export const deployedInto = (model: Model, repo: string): Repos => ({
  history: rememberRepo(model.history, repo),
  removed: model.removed.filter((r) => r !== repo),
})

/** The history and removed list without `repo`. */
export const withoutRepo = (model: Model, repo: string): Repos => ({
  history: model.history.filter((r) => r !== repo),
  removed: [repo, ...model.removed.filter((r) => r !== repo)].slice(0, removedCap),
})

export const init = (history: ReadonlyArray<string>, suffix: string, removed: ReadonlyArray<string> = []): Model => {
  const repo = history[0] ?? ''
  return {
    screen: { _tag: 'top', cursor: repo === '' ? 'mode' : 'briefing' },
    repo,
    history,
    removed,
    newDir: '',
    briefing: '',
    suffix,
    classes: null,
    loadError: null,
    catalog: null,
    notice: null,
  }
}

export type Msg =
  | { readonly _tag: 'loaded'; readonly classes: ReadonlyArray<ClassItem> }
  | { readonly _tag: 'load-failed'; readonly message: string }
  | { readonly _tag: 'catalog-loaded'; readonly catalog: Catalog }
  | { readonly _tag: 'went'; readonly screen: Screen }
  | { readonly _tag: 'refused'; readonly text: string }
  | { readonly _tag: 'repo-picked'; readonly repo: string }
  | { readonly _tag: 'repo-removed'; readonly repo: string }
  | { readonly _tag: 'new-dir-typed'; readonly text: string }
  | { readonly _tag: 'briefing-typed'; readonly text: string }
  | { readonly _tag: 'repos-seen'; readonly repos: ReadonlyArray<string> }
  | { readonly _tag: 'deployed'; readonly suffix: string }

export function update(model: Model, msg: Msg): Model {
  switch (msg._tag) {
    case 'loaded':
      return { ...model, classes: msg.classes, loadError: null }
    case 'load-failed':
      return { ...model, loadError: msg.message }
    case 'catalog-loaded':
      return { ...model, catalog: msg.catalog }
    case 'went':
      return { ...model, screen: msg.screen, notice: null }
    case 'refused':
      return { ...model, notice: { tone: 'refused', text: msg.text } }
    case 'repo-picked':
      return { ...model, repo: msg.repo, screen: { _tag: 'top', cursor: 'mode' }, notice: null }
    case 'repo-removed': {
      if (!model.history.includes(msg.repo)) return model
      const repos = withoutRepo(model, msg.repo)
      const cursor = model.screen._tag === 'mode' ? Math.min(model.screen.cursor, repos.history.length) : null
      return {
        ...model,
        ...repos,
        repo: model.repo === msg.repo ? '' : model.repo,
        screen: cursor === null ? model.screen : { _tag: 'mode', cursor },
        notice: null,
      }
    }
    case 'new-dir-typed':
      return { ...model, newDir: msg.text }
    case 'briefing-typed':
      return { ...model, briefing: msg.text }
    case 'repos-seen': {
      const history = withRepos(model.history, msg.repos, model.removed)
      return history.join('\n') === model.history.join('\n') ? model : { ...model, history }
    }
    case 'deployed':
      return {
        ...model,
        ...deployedInto(model, model.repo.trim()),
        briefing: '',
        suffix: msg.suffix,
        screen: { _tag: 'top', cursor: 'briefing' },
        notice: null,
      }
  }
}

const isCustom = (c: ClassItem) => c.loadout.source !== 'builtin'

export const deployClasses = (model: Model): ReadonlyArray<ClassItem> => {
  const all = model.classes ?? []
  return [...all.filter(isCustom), ...all.filter((c) => !isCustom(c))]
}

export const customCount = (model: Model) => (model.classes ?? []).filter(isCustom).length

/** A workspace id from the first words of `text` and a random suffix, as a deploy names its workspace and a fork its new one. */
export function workspaceIdFor(text: string, suffix: string): WorkspaceId {
  const words = text.toLowerCase().match(/[a-z0-9]+/g)?.slice(0, 4).join('-') ?? 'workspace'
  return WorkspaceId.make(`${words.slice(0, 32)}-${suffix}`)
}

export const workspaceId = (model: Model): WorkspaceId => workspaceIdFor(model.briefing, model.suffix)

export type DeployRequest = { readonly workspaceId: WorkspaceId; readonly loadout: Loadout; readonly repo: RepoPath; readonly briefing: string }

export const keys = ['ArrowUp', 'ArrowDown', 'Enter', 'Escape', 'Backspace', 'Mod+Enter'] as const
export type Key = (typeof keys)[number]

export function keyOf(e: { readonly key: string; readonly shiftKey: boolean; readonly metaKey: boolean; readonly ctrlKey: boolean; readonly altKey: boolean }): Key | null {
  if (e.altKey) return null
  if (e.metaKey || e.ctrlKey) return !e.shiftKey && e.key === 'Enter' ? 'Mod+Enter' : null
  if (e.shiftKey) return null
  return (keys as ReadonlyArray<string>).includes(e.key) ? (e.key as Key) : null
}

export type Action =
  | { readonly _tag: 'go'; readonly screen: Screen }
  | { readonly _tag: 'pick'; readonly repo: string }
  | { readonly _tag: 'remove'; readonly repo: string }
  | { readonly _tag: 'refuse'; readonly text: string }
  | { readonly _tag: 'classes' }
  | { readonly _tag: 'close' }
  | { readonly _tag: 'deploy'; readonly request: DeployRequest }

function modeCursor(model: Model): number {
  const at = model.history.indexOf(model.repo)
  return at >= 0 ? at : model.history.length
}

function openDeploy(model: Model): Action {
  const missing = [model.repo.trim() === '' && 'a game mode', model.briefing.trim() === '' && 'a briefing'].filter((m) => m !== false)
  if (missing.length > 0) return { _tag: 'refuse', text: `Deploy needs ${missing.join(' and ')}.` }
  if (model.classes === null) return { _tag: 'refuse', text: model.loadError ?? 'The classes are still loading.' }
  return { _tag: 'go', screen: { _tag: 'deploy', cursor: 0 } }
}

function deployClass(model: Model, cursor: number): Action | null {
  const chosen = deployClasses(model)[cursor]
  if (chosen === undefined) return null
  if (chosen.problem !== null) return { _tag: 'refuse', text: chosen.problem }
  // The session turns every other operator's plugin off, so a briefing that opens with one's command would not run.
  const command = /^\/(\S+)/.exec(model.briefing.trim())?.[1]
  const owner = command === undefined ? null : ownerOf(command)
  if (owner !== null && owner !== chosen.loadout.operator.pack) {
    const name = operators[owner].name
    return { _tag: 'refuse', text: `The briefing opens with /${command}, a ${name} command. Deploy a ${name} class, or change the briefing.` }
  }
  const request = { workspaceId: workspaceId(model), loadout: chosen.loadout, repo: RepoPath.make(model.repo.trim()), briefing: model.briefing.trim() }
  return { _tag: 'deploy', request }
}

function chooseTop(model: Model, cursor: TopItem): Action {
  switch (cursor) {
    case 'mode':
      return { _tag: 'go', screen: { _tag: 'mode', cursor: modeCursor(model) } }
    case 'briefing':
      return { _tag: 'go', screen: { _tag: 'briefing' } }
    case 'classes':
      return { _tag: 'classes' }
    case 'deploy':
      return openDeploy(model)
  }
}

export function choose(model: Model): Action | null {
  const { screen } = model
  switch (screen._tag) {
    case 'top':
      return chooseTop(model, screen.cursor)
    case 'mode': {
      const repo = model.history[screen.cursor] ?? model.newDir.trim()
      return repo === '' ? { _tag: 'refuse', text: 'Type a directory first.' } : { _tag: 'pick', repo }
    }
    case 'briefing':
      return null
    case 'deploy':
      return deployClass(model, screen.cursor)
  }
}

const clamp = (index: number, count: number) => Math.max(0, Math.min(index, count - 1))

function moved(model: Model, by: 1 | -1): Screen {
  const { screen } = model
  switch (screen._tag) {
    case 'top':
      return { ...screen, cursor: topItems[clamp(topItems.indexOf(screen.cursor) + by, topItems.length)]! }
    case 'mode':
      return { ...screen, cursor: clamp(screen.cursor + by, model.history.length + 1) }
    case 'deploy':
      return { ...screen, cursor: clamp(screen.cursor + by, deployClasses(model).length) }
    case 'briefing':
      return screen
  }
}

const backTo: { readonly [S in Exclude<Screen['_tag'], 'top'>]: TopItem } = { mode: 'mode', briefing: 'briefing', deploy: 'deploy' }

export function keymap(model: Model, key: Key, canClose: boolean): Action | null {
  const { screen } = model
  if (key === 'Mod+Enter') return screen._tag === 'deploy' ? deployClass(model, screen.cursor) : openDeploy(model)
  if (key === 'Escape') {
    if (screen._tag === 'top') return canClose ? { _tag: 'close' } : null
    return { _tag: 'go', screen: { _tag: 'top', cursor: backTo[screen._tag] } }
  }
  if (screen._tag === 'briefing') return null
  if (key === 'Backspace') {
    // Off a recent repo, Backspace is the NEW DIRECTORY field's.
    const repo = screen._tag === 'mode' ? model.history[screen.cursor] : undefined
    return repo === undefined ? null : { _tag: 'remove', repo }
  }
  if (key === 'Enter') return choose(model)
  return { _tag: 'go', screen: moved(model, key === 'ArrowUp' ? -1 : 1) }
}

export function promptsFor(model: Model, canClose: boolean): ReadonlyArray<readonly [string, string]> {
  switch (model.screen._tag) {
    case 'top':
      return [['↑ ↓', 'CHOOSE'], ['↵', 'SELECT'], ...(canClose ? [['ESC', 'BACK'] as const] : []), ['⌘↵', 'DEPLOY']]
    case 'mode':
      return [['↑ ↓', 'CHOOSE'], ['↵', 'SELECT'], ...(model.screen.cursor < model.history.length ? [['⌫', 'REMOVE'] as const] : []), ['ESC', 'BACK']]
    case 'briefing':
      return [['/', 'SKILLS'], ['ESC', 'DONE'], ['⌘↵', 'DEPLOY']]
    case 'deploy':
      return [['↑ ↓', 'CHOOSE'], ['↵', 'DEPLOY'], ['ESC', 'BACK']]
  }
}
