import { useEffect, useLayoutEffect, useRef, type Dispatch } from 'react'
import { describeError, invoke } from '../bridge.js'
import { ClassSummary } from '../menu/ClassSummary.js'
import { row, separator, type MenuRow } from '../menu/menu.js'
import { MenuList } from '../menu/MenuList.js'
import { MenuScreen, Target } from '../menu/MenuScreen.js'
import { repoName } from '../Sidebar.js'
import { Briefing } from './Briefing.js'
import {
  choose,
  customCount,
  deployClasses,
  keymap,
  keyOf,
  deployedInto,
  parseHistory,
  parseRemoved,
  promptsFor,
  withoutRepo,
  workspaceId,
  type Action,
  type DeployRequest,
  type Model,
  type Msg,
  type Repos,
  type Screen,
  type TopItem,
} from './mainMenuReducer.js'

const historyKey = 'loadout.repos'
const removedKey = 'loadout.repos.removed'
const legacyKey = 'loadout.repo'

const stored = (key: string) => {
  try {
    return localStorage.getItem(key)
  } catch {
    return null
  }
}

export const loadHistory = () => parseHistory(stored(historyKey), stored(legacyKey))

export const loadRemoved = () => parseRemoved(stored(removedKey))

const saveRepos = ({ history, removed }: Repos) => {
  try {
    localStorage.setItem(historyKey, JSON.stringify(history))
    localStorage.setItem(removedKey, JSON.stringify(removed))
  } catch {}
}

export const newSuffix = () => Array.from(crypto.getRandomValues(new Uint8Array(2)), (b) => b.toString(16).padStart(2, '0')).join('')

export function MenuTarget({ model }: { readonly model: Model }) {
  return <Target repo={repoName(model.repo)} branch={`loadout/${workspaceId(model)}`} />
}

const topRows: ReadonlyArray<MenuRow> = [
  row('mode', 'GAME MODE'),
  row('briefing', 'BRIEFING'),
  separator('after-briefing'),
  row('classes', 'CREATE A CLASS'),
  separator('after-classes'),
  row('deploy', 'DEPLOY'),
]

const topAbout: { readonly [T in TopItem]: { readonly label: string; readonly text: string } } = {
  mode: { label: 'GAME MODE', text: 'The repo or folder the class deploys into. Main checks it is a git repo when you deploy.' },
  briefing: { label: 'BRIEFING', text: 'What Claude should do once the match starts. Type / for skills.' },
  classes: { label: 'CREATE A CLASS', text: 'Build and change your custom classes: models, skills, servers, and limits.' },
  deploy: { label: 'DEPLOY', text: 'Choose a class and start the match on a fresh branch of the game mode.' },
}

const newDirId = 'new-dir'
const repoId = (i: number) => `repo-${i}`
const classId = (id: string) => `class-${id}`

function listOf(model: Model): { readonly rows: ReadonlyArray<MenuRow>; readonly focused: string } {
  const { screen } = model
  switch (screen._tag) {
    case 'top':
      return { rows: topRows, focused: screen.cursor }
    case 'briefing':
      return { rows: topRows, focused: 'briefing' }
    case 'mode':
      return {
        rows: [...model.history.map((repo, i) => row(repoId(i), repoName(repo))), ...(model.history.length > 0 ? [separator('after-history')] : []), row(newDirId, 'NEW DIRECTORY')],
        focused: screen.cursor < model.history.length ? repoId(screen.cursor) : newDirId,
      }
    case 'deploy': {
      const classes = deployClasses(model)
      const mine = customCount(model)
      const rows = classes.map((c) => row(classId(c.loadout.id), c.loadout.name, c.problem !== null))
      return {
        rows: mine === 0 || mine === classes.length ? rows : [...rows.slice(0, mine), separator('after-custom'), ...rows.slice(mine)],
        focused: classId(classes[screen.cursor]?.loadout.id ?? ''),
      }
    }
  }
}

function screenAt(model: Model, id: string): Screen | null {
  const { screen } = model
  switch (screen._tag) {
    case 'top':
    case 'briefing':
      return { _tag: 'top', cursor: id as TopItem }
    case 'mode':
      return { _tag: 'mode', cursor: id === newDirId ? model.history.length : Number(id.slice('repo-'.length)) }
    case 'deploy':
      return { _tag: 'deploy', cursor: deployClasses(model).findIndex((c) => classId(c.loadout.id) === id) }
  }
}

function aboutOf(model: Model): { readonly label: string; readonly text: string } | null {
  const { screen } = model
  switch (screen._tag) {
    case 'top':
      return topAbout[screen.cursor]
    case 'briefing':
      return topAbout.briefing
    case 'mode': {
      const repo = model.history[screen.cursor]
      return repo === undefined
        ? { label: 'NEW DIRECTORY', text: 'Type the path of a git repo. Main checks it when you deploy.' }
        : { label: 'GAME MODE', text: `Deploy into ${repo}. Backspace removes it from this list and leaves the folder alone.` }
    }
    case 'deploy': {
      const chosen = deployClasses(model)[screen.cursor]
      if (chosen === undefined) return null
      const label = chosen.loadout.source === 'builtin' ? 'DEFAULT CLASS' : 'CUSTOM CLASS'
      return { label, text: chosen.problem ?? `Deploys ${chosen.loadout.name} into ${repoName(model.repo)} with your briefing.` }
    }
  }
}

const titles: { readonly [S in Screen['_tag']]: readonly [label: string, title: string] } = {
  top: ['LOADOUT', 'MAIN MENU'],
  mode: ['MAIN MENU', 'GAME MODE'],
  briefing: ['MAIN MENU', 'BRIEFING'],
  deploy: ['DEPLOY', 'CHOOSE CLASS'],
}

function Mission({ model, focused }: { model: Model; focused: TopItem | null }) {
  const name = repoName(model.repo)
  return (
    <div className="mw2-mission" data-mission>
      <div className={focused === 'mode' ? 'mw2-field-block focused' : 'mw2-field-block'} data-field="mode">
        <div className="mw2-label">GAME MODE</div>
        <div className={name === '' ? 'mw2-mission-name empty' : 'mw2-mission-name'}>{name === '' ? 'NONE CHOSEN' : name}</div>
        {model.repo !== '' && <div className="mw2-mission-path">{model.repo}</div>}
        <div className="mw2-mission-branch">→ LOADOUT/{workspaceId(model).toUpperCase()}</div>
      </div>
      <div className={focused === 'briefing' ? 'mw2-field-block focused' : 'mw2-field-block'} data-field="briefing">
        <div className="mw2-label">BRIEFING</div>
        <div className={model.briefing.trim() === '' ? 'mw2-mission-brief empty' : 'mw2-mission-brief'}>
          {model.briefing.trim() === '' ? 'No briefing yet. Choose BRIEFING and write what Claude should do.' : model.briefing}
        </div>
      </div>
    </div>
  )
}

function ModePreview({ model, cursor }: { model: Model; cursor: number }) {
  const repo = model.history[cursor] ?? model.newDir.trim()
  return (
    <div className="mw2-mission">
      <div className="mw2-field-block focused">
        <div className="mw2-label">{cursor < model.history.length ? 'RECENT' : 'NEW DIRECTORY'}</div>
        <div className={repo === '' ? 'mw2-mission-name empty' : 'mw2-mission-name'}>{repo === '' ? 'TYPE A PATH' : repoName(repo)}</div>
        {repo !== '' && <div className="mw2-mission-path">{repo}</div>}
      </div>
    </div>
  )
}

type Props = {
  readonly model: Model
  readonly dispatch: Dispatch<Msg>
  readonly onClose: (() => void) | null
  readonly onClasses: () => void
  readonly onDeploy: (request: DeployRequest) => void
}

export function MainMenu({ model, dispatch, onClose, onClasses, onDeploy }: Props) {
  useEffect(() => {
    void invoke({ _tag: 'classes.list' }).then((outcome) =>
      dispatch(outcome.ok ? { _tag: 'loaded', classes: outcome.value } : { _tag: 'load-failed', message: describeError(outcome.error) }),
    )
    void invoke({ _tag: 'catalog.get' }).then((outcome) => {
      if (outcome.ok) dispatch({ _tag: 'catalog-loaded', catalog: outcome.value })
    })
  }, [])

  const perform = (m: Model, action: Action): void => {
    switch (action._tag) {
      case 'go':
        return dispatch({ _tag: 'went', screen: action.screen })
      case 'pick':
        return dispatch({ _tag: 'repo-picked', repo: action.repo })
      case 'remove':
        saveRepos(withoutRepo(m, action.repo))
        return dispatch({ _tag: 'repo-removed', repo: action.repo })
      case 'refuse':
        return dispatch({ _tag: 'refused', text: action.text })
      case 'classes':
        return onClasses()
      case 'close':
        return onClose?.()
      case 'deploy':
        onDeploy(action.request)
        saveRepos(deployedInto(m, action.request.repo))
        return dispatch({ _tag: 'deployed', suffix: newSuffix() })
    }
  }

  const latest = useRef(model)
  latest.current = model
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const key = keyOf(e)
      if (key === null) return
      const m = latest.current
      const action = keymap(m, key, onClose !== null)
      if (action === null) return
      e.preventDefault()
      perform(m, action)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose, onClasses, onDeploy])

  const list = useRef<HTMLDivElement>(null)
  const field = useRef<HTMLInputElement>(null)
  const briefing = useRef<HTMLTextAreaElement>(null)
  const { screen } = model
  const onNewDir = screen._tag === 'mode' && screen.cursor === model.history.length
  useLayoutEffect(() => {
    const target = screen._tag === 'briefing' ? briefing : onNewDir ? field : list
    target.current?.focus({ preventScroll: true })
  }, [screen._tag, onNewDir])

  const { rows, focused } = listOf(model)
  const onChoose = (id: string) => {
    const at = screenAt(model, id)
    if (at === null) return
    const moved = { ...model, screen: at }
    dispatch({ _tag: 'went', screen: at })
    const action = choose(moved)
    if (action !== null) perform(moved, action)
  }
  const [label, title] = titles[screen._tag]
  const deploying = screen._tag === 'deploy' ? deployClasses(model)[screen.cursor] : undefined

  return (
    <MenuScreen
      screen={`menu-${screen._tag}`}
      label={label}
      title={title}
      list={
        <MenuList
          listRef={list}
          rows={rows}
          focused={focused}
          onChoose={onChoose}
          fields={{
            [newDirId]: (
              <input
                ref={field}
                className="mw2-field"
                name="new-dir"
                aria-label="New directory"
                value={model.newDir}
                placeholder="NEW DIRECTORY"
                spellCheck={false}
                onClick={(e) => {
                  e.stopPropagation()
                  if (!onNewDir) dispatch({ _tag: 'went', screen: { _tag: 'mode', cursor: model.history.length } })
                }}
                onChange={(e) => dispatch({ _tag: 'new-dir-typed', text: e.target.value })}
              />
            ),
          }}
        />
      }
      description={aboutOf(model)}
      notice={model.notice}
      prompts={promptsFor(model, onClose !== null)}
      target={<MenuTarget model={model} />}
    >
      {screen._tag === 'top' && <Mission model={model} focused={screen.cursor} />}
      {screen._tag === 'mode' && <ModePreview model={model} cursor={screen.cursor} />}
      {screen._tag === 'briefing' && (
        <Briefing
          textareaRef={briefing}
          text={model.briefing}
          catalog={model.catalog}
          onType={(text) => dispatch({ _tag: 'briefing-typed', text })}
        />
      )}
      {deploying !== undefined && <ClassSummary loadout={deploying.loadout} focused={null} />}
    </MenuScreen>
  )
}
