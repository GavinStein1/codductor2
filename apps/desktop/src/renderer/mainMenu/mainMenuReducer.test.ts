import { builtins } from '@loadout/core/builtins'
import type { ClassItem } from '@loadout/core/ipc'
import { LoadoutId } from '@loadout/core/schema'
import { describe, expect, it } from 'vitest'
import { deployClasses, historyCap, init, keymap, parseHistory, update, withRepos, type Action, type Key, type Model, type Msg } from './mainMenuReducer.js'

const ok = (id: string): ClassItem => ({ loadout: builtins.find((c) => c.id === id)!, problem: null })
const mine = (id: string, name: string): ClassItem => ({ loadout: { ...ok('feature').loadout, id: LoadoutId.make(id), name, source: 'user' }, problem: null })
const classes: ReadonlyArray<ClassItem> = [
  ok('bug-hunt'),
  { ...ok('feature'), problem: 'Skill docx is not in the catalog' },
  mine('night-shift', 'Night shift'),
  mine('haiku-ok', 'Haiku ok'),
]

function press(model: Model, key: Key, canClose = true): { model: Model; action: Action | null } {
  const action = keymap(model, key, canClose)
  const to = (msg: Msg) => ({ model: update(model, msg), action })
  switch (action?._tag) {
    case 'go':
      return to({ _tag: 'went', screen: action.screen })
    case 'pick':
      return to({ _tag: 'repo-picked', repo: action.repo })
    case 'refuse':
      return to({ _tag: 'refused', text: action.text })
    default:
      return { model, action }
  }
}
const keys = (model: Model, steps: ReadonlyArray<Key | Msg>) => steps.reduce((m, s) => (typeof s === 'string' ? press(m, s).model : update(m, s)), model)

const history = ['/repos/app', '/repos/site']
const fresh = update(init(history, 'a1b2'), { _tag: 'loaded', classes })
const briefed = update(fresh, { _tag: 'briefing-typed', text: '  Reply with the single word ok.  ' })
const onDeploy = (m: Model): Model => update(m, { _tag: 'went', screen: { _tag: 'top', cursor: 'deploy' } })

describe('the top screen', () => {
  it('opens on BRIEFING with the last repo as the game mode, or on GAME MODE with no history', () => {
    expect(fresh).toMatchObject({ repo: '/repos/app', screen: { _tag: 'top', cursor: 'briefing' } })
    expect(init([], 'a1b2')).toMatchObject({ repo: '', screen: { _tag: 'top', cursor: 'mode' } })
  })

  it('Up and Down walk GAME MODE, BRIEFING, CREATE A CLASS, and DEPLOY, held at either end', () => {
    const top = update(fresh, { _tag: 'went', screen: { _tag: 'top', cursor: 'mode' } })
    const cursors = [top, ...[1, 2, 3, 4].map((n) => keys(top, Array(n).fill('ArrowDown')))].map((m) => m.screen)
    expect(cursors.map((s) => (s._tag === 'top' ? s.cursor : s._tag))).toEqual(['mode', 'briefing', 'classes', 'deploy', 'deploy'])
    expect(press(top, 'ArrowUp').model.screen).toEqual({ _tag: 'top', cursor: 'mode' })
  })

  it('Return on CREATE A CLASS opens it', () => {
    expect(press(keys(fresh, ['ArrowDown']), 'Enter').action).toEqual({ _tag: 'classes' })
  })

  it('Escape goes back to the last workspace only when there is one', () => {
    expect(press(fresh, 'Escape').action).toEqual({ _tag: 'close' })
    expect(press(fresh, 'Escape', false).action).toBeNull()
  })
})

describe('GAME MODE', () => {
  const mode = press(update(fresh, { _tag: 'went', screen: { _tag: 'top', cursor: 'mode' } }), 'Enter').model

  it('opens on the current repo, and lists the history then NEW DIRECTORY', () => {
    expect(mode.screen).toEqual({ _tag: 'mode', cursor: 0 })
    expect(keys(mode, ['ArrowDown', 'ArrowDown', 'ArrowDown']).screen).toEqual({ _tag: 'mode', cursor: 2 })
  })

  it('Return on a repo makes it the game mode and goes back to the top on GAME MODE', () => {
    const picked = keys(mode, ['ArrowDown', 'Enter'])
    expect(picked).toMatchObject({ repo: '/repos/site', screen: { _tag: 'top', cursor: 'mode' } })
  })

  it('Return on NEW DIRECTORY takes the typed path, trimmed, and refuses an empty one', () => {
    const onNew = keys(mode, ['ArrowDown', 'ArrowDown'])
    expect(press(onNew, 'Enter').model.notice).toEqual({ tone: 'refused', text: 'Type a directory first.' })
    expect(keys(onNew, [{ _tag: 'new-dir-typed', text: ' /work/new ' }, 'Enter'])).toMatchObject({ repo: '/work/new', screen: { _tag: 'top', cursor: 'mode' } })
  })

  it('with no history the list is only NEW DIRECTORY', () => {
    const empty = press(update(init([], 'a1b2'), { _tag: 'loaded', classes }), 'Enter').model
    expect(empty.screen).toEqual({ _tag: 'mode', cursor: 0 })
    expect(press(empty, 'ArrowDown').model.screen).toEqual({ _tag: 'mode', cursor: 0 })
  })

  it('Escape goes back to the top on GAME MODE with the repo unchanged', () => {
    expect(keys(mode, ['ArrowDown', 'Escape'])).toMatchObject({ repo: '/repos/app', screen: { _tag: 'top', cursor: 'mode' } })
  })

  const remove = (m: Model) => {
    const action = keymap(m, 'Backspace', true)
    return action?._tag === 'remove' ? update(m, { _tag: 'repo-removed', repo: action.repo }) : m
  }

  it('Backspace on a recent repo removes it from the list, and the cursor stays on the row that took its place', () => {
    const removed = remove(keys(mode, ['ArrowDown']))
    expect(removed).toMatchObject({ history: ['/repos/app'], removed: ['/repos/site'], repo: '/repos/app', screen: { _tag: 'mode', cursor: 1 } })
  })

  it('removing the current game mode leaves none chosen', () => {
    expect(remove(mode)).toMatchObject({ history: ['/repos/site'], repo: '', screen: { _tag: 'mode', cursor: 0 } })
  })

  it('Backspace on NEW DIRECTORY stays with the field', () => {
    expect(keymap(keys(mode, ['ArrowDown', 'ArrowDown']), 'Backspace', true)).toBeNull()
  })

  it('a removed repo stays removed when a workspace in it is seen, and comes back on a deploy into it', () => {
    const removed = remove(keys(mode, ['ArrowDown']))
    expect(update(removed, { _tag: 'repos-seen', repos: ['/repos/site'] }).history).toEqual(['/repos/app'])
    const redeployed = keys(removed, [{ _tag: 'repo-picked', repo: '/repos/site' }, { _tag: 'briefing-typed', text: 'Go.' }, { _tag: 'deployed', suffix: 'c3d4' }])
    expect(redeployed).toMatchObject({ history: ['/repos/site', '/repos/app'], removed: [] })
  })
})

describe('BRIEFING', () => {
  const writing = press(fresh, 'Enter').model

  it('Return puts the caret in the briefing, which keeps the arrows and Return', () => {
    expect(writing.screen).toEqual({ _tag: 'briefing' })
    for (const key of ['ArrowUp', 'ArrowDown', 'Enter'] as const) expect(keymap(writing, key, true)).toBeNull()
  })

  it('Escape goes back to the list on BRIEFING and keeps the text', () => {
    const back = keys(writing, [{ _tag: 'briefing-typed', text: 'Fix the streak.' }, 'Escape'])
    expect(back).toMatchObject({ briefing: 'Fix the streak.', screen: { _tag: 'top', cursor: 'briefing' } })
  })
})

describe('DEPLOY', () => {
  it('refuses without a game mode or a briefing, naming what is missing, from Return and from Command Return', () => {
    const noRepo = update(init([], 'a1b2'), { _tag: 'loaded', classes })
    for (const key of ['Enter', 'Mod+Enter'] as const) {
      expect(press(onDeploy(noRepo), key).model.notice).toEqual({ tone: 'refused', text: 'Deploy needs a game mode and a briefing.' })
      expect(press(onDeploy(fresh), key).model.notice).toEqual({ tone: 'refused', text: 'Deploy needs a briefing.' })
      const repoOnly = update(onDeploy(noRepo), { _tag: 'briefing-typed', text: 'Go.' })
      expect(press(repoOnly, key).model.notice).toEqual({ tone: 'refused', text: 'Deploy needs a game mode.' })
    }
    expect(press(onDeploy(update(briefed, { _tag: 'briefing-typed', text: '   ' })), 'Enter').model.screen._tag).toBe('top')
  })

  it('opens the class picker on the custom classes first, then the defaults', () => {
    const picker = press(onDeploy(briefed), 'Enter').model
    expect(picker.screen).toEqual({ _tag: 'deploy', cursor: 0 })
    expect(deployClasses(picker).map((c) => c.loadout.id)).toEqual(['night-shift', 'haiku-ok', 'bug-hunt', 'feature'])
    expect(press(briefed, 'Mod+Enter').model.screen).toEqual({ _tag: 'deploy', cursor: 0 })
  })

  it('Return builds the deploy: the class, the repo, the briefing trimmed, and a workspace id from the briefing', () => {
    const picker = press(onDeploy(briefed), 'Enter').model
    expect(press(press(picker, 'ArrowDown').model, 'Enter').action).toEqual({
      _tag: 'deploy',
      request: { workspaceId: 'reply-with-the-single-a1b2', loadout: mine('haiku-ok', 'Haiku ok').loadout, repo: '/repos/app', briefing: 'Reply with the single word ok.' },
    })
    expect(press(picker, 'Mod+Enter').action).toMatchObject({ _tag: 'deploy', request: { loadout: { id: 'night-shift' } } })
  })

  it('a class that breaks a rule refuses with the rule', () => {
    const onBroken = keys(press(onDeploy(briefed), 'Enter').model, ['ArrowDown', 'ArrowDown', 'ArrowDown'])
    const pressed = press(onBroken, 'Enter')
    expect(pressed.action).toEqual({ _tag: 'refuse', text: 'Skill docx is not in the catalog' })
    expect(pressed.model.notice).toEqual({ tone: 'refused', text: 'Skill docx is not in the catalog' })
  })

  it('refuses a briefing that opens with another operator\'s command, and deploys it on that operator\'s class', () => {
    const grilled = update(briefed, { _tag: 'briefing-typed', text: '/mattpocock-skills:grill-with-docs the plan' })
    const picker = press(onDeploy(grilled), 'Enter').model
    expect(press(picker, 'Enter').action).toEqual({
      _tag: 'refuse',
      text: 'The briefing opens with /mattpocock-skills:grill-with-docs, a Matt Pocock command. Deploy a Matt Pocock class, or change the briefing.',
    })
    const pocock = { ...mine('pocock', 'Pocock'), loadout: { ...mine('pocock', 'Pocock').loadout, operator: { pack: 'matt-pocock', permissions: 'default' } } } as const
    const onPocock = press(onDeploy(update(grilled, { _tag: 'loaded', classes: [pocock] })), 'Enter').model
    expect(press(onPocock, 'Enter').action).toMatchObject({ _tag: 'deploy', request: { briefing: '/mattpocock-skills:grill-with-docs the plan' } })
  })

  it('waits for the classes to load', () => {
    const loading = update(init(history, 'a1b2'), { _tag: 'briefing-typed', text: 'Go.' })
    expect(press(onDeploy(loading), 'Enter').model.notice).toEqual({ tone: 'refused', text: 'The classes are still loading.' })
  })

  it('Escape goes back to the top on DEPLOY', () => {
    expect(keys(press(onDeploy(briefed), 'Enter').model, ['ArrowDown', 'Escape']).screen).toEqual({ _tag: 'top', cursor: 'deploy' })
  })

  it('once it goes out, the repo leads the history, the briefing clears, and the next suffix is used', () => {
    const picked = keys(briefed, [{ _tag: 'went', screen: { _tag: 'top', cursor: 'mode' } }, 'Enter', 'ArrowDown', 'Enter'])
    const done = update(picked, { _tag: 'deployed', suffix: 'c3d4' })
    expect(done).toMatchObject({ history: ['/repos/site', '/repos/app'], briefing: '', suffix: 'c3d4', screen: { _tag: 'top', cursor: 'briefing' } })
  })
})

describe('the repo history', () => {
  it('reads a JSON list of paths, most recent first, trimmed, each once, and capped', () => {
    const many = Array.from({ length: historyCap + 3 }, (_, i) => `/repos/r${i}`)
    expect(parseHistory(JSON.stringify([' /a ', '/b', '/a', '', 3, null, '/c']), null)).toEqual(['/a', '/b', '/c'])
    expect(parseHistory(JSON.stringify(many), null)).toEqual(many.slice(0, historyCap))
  })

  it('reads junk as no history, without throwing', () => {
    for (const junk of ['not json', '{"a":1}', '42', 'null', '"/repos/app"', '['])
      expect(parseHistory(junk, null)).toEqual([])
  })

  it('seeds from the old single repo key when there is no list yet, and only then', () => {
    expect(parseHistory(null, '/repos/old')).toEqual(['/repos/old'])
    expect(parseHistory(null, '  ')).toEqual([])
    expect(parseHistory(null, null)).toEqual([])
    expect(parseHistory(JSON.stringify(['/repos/new']), '/repos/old')).toEqual(['/repos/new'])
  })

  it('merges the repos of open workspaces after the history, each once, within the cap', () => {
    expect(withRepos(['/a', '/b'], ['/b', '/c', '/c'])).toEqual(['/a', '/b', '/c'])
    const full = Array.from({ length: historyCap }, (_, i) => `/r${i}`)
    expect(withRepos(full, ['/extra'])).toEqual(full)
    expect(update(fresh, { _tag: 'repos-seen', repos: ['/repos/site', '/repos/api'] }).history).toEqual(['/repos/app', '/repos/site', '/repos/api'])
  })

  it('a deploy moves its repo to the front without repeating it', () => {
    const typed = keys(fresh, [{ _tag: 'went', screen: { _tag: 'mode', cursor: 2 } }, { _tag: 'new-dir-typed', text: '/repos/api' }, 'Enter'])
    expect(update(typed, { _tag: 'deployed', suffix: 'c3d4' }).history).toEqual(['/repos/api', '/repos/app', '/repos/site'])
  })
})
