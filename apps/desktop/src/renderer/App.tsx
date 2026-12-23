import { type PermissionRequestId, type RowId, type WorkspaceId, type WorkspaceItem } from '@loadout/core/ipc'
import type { Loadout } from '@loadout/core/schema'
import { useCallback, useEffect, useLayoutEffect, useReducer, useRef, useState } from 'react'
import { describeError, invoke, subscribe } from './bridge.js'
import { Chat } from './Chat.js'
import { initial, update } from './chatReducer.js'
import type { Seed } from './Composer.js'
import { Gunsmith } from './gunsmith/Gunsmith.js'
import { playHitmarker, statesOf, turnEnded, type States } from './hitmarker.js'
import { Loadouts } from './loadouts/Loadouts.js'
import { loadHistory, loadRemoved, MainMenu, MenuTarget, newSuffix } from './mainMenu/MainMenu.js'
import { init as menuInit, update as menuUpdate, workspaceIdFor, type DeployRequest } from './mainMenu/mainMenuReducer.js'
import { Backdrop } from './menu/MenuScreen.js'
import { PreMatch } from './PreMatch.js'
import { repoName, Sidebar, type ArchiveOutcome } from './Sidebar.js'

type Route =
  | { readonly _tag: 'menu' }
  | { readonly _tag: 'classes'; readonly select?: string }
  | { readonly _tag: 'gunsmith'; readonly start: Loadout }
  | { readonly _tag: 'workspace'; readonly id: WorkspaceId; readonly briefing?: string }

export function App() {
  const [route, setRoute] = useState<Route>({ _tag: 'menu' })
  const selected = route._tag === 'workspace' ? route.id : null
  const [menu, dispatchMenu] = useReducer(menuUpdate, undefined, () => menuInit(loadHistory(), newSuffix(), loadRemoved()))
  const last = useRef<WorkspaceId | null>(null)
  useEffect(() => {
    if (selected !== null) last.current = selected
  }, [selected])
  const [workspaces, setWorkspaces] = useState<ReadonlyArray<WorkspaceItem>>([])
  const [chat, dispatch] = useReducer(update, initial)
  /** The deploy whose pre-match countdown is showing. Leaving its chat ends the countdown. */
  const [prematch, setPrematch] = useState<DeployRequest | null>(null)
  /** What the composer takes next: a rolled-back or forked message's text, or the draft it held before, on undo. */
  const [seed, setSeed] = useState<Seed | null>(null)
  const plant = (text: string | null) => setSeed((was) => ({ n: (was?.n ?? 0) + 1, text }))

  const seen = useRef<States>(new Map())
  /**
   * A list that main read before an archive can answer after it. Each list is numbered when it starts, and an answer
   * no newer than the one applied is dropped.
   */
  const lists = useRef({ started: 0, applied: 0 })

  /** Plays a hitmarker when any workspace's turn ends, whether or not its chat is open. */
  const refresh = useCallback(async () => {
    const n = ++lists.current.started
    const list = await invoke({ _tag: 'workspaces.list' })
    if (!list.ok || n <= lists.current.applied) return
    lists.current.applied = n
    if (turnEnded(seen.current, list.value)) playHitmarker()
    seen.current = statesOf(list.value)
    setWorkspaces(list.value)
    dispatchMenu({ _tag: 'repos-seen', repos: list.value.map((w) => w.repo) })
  }, [])

  // The list carries each worktree's diff, which changes as Claude edits, so it is read again a second and a half after
  // the last read answers. Main runs git in every worktree for it, and reads that overlap slow each other down.
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined
    let stopped = false
    const poll = () =>
      void refresh().finally(() => {
        if (!stopped) timer = setTimeout(poll, 1500)
      })
    poll()
    return () => {
      stopped = true
      clearTimeout(timer)
    }
  }, [refresh])

  // Before paint, so a newly shown chat never draws the last workspace's rows.
  useLayoutEffect(() => {
    if (route._tag !== 'workspace') return
    const selected = route.id
    dispatch({ _tag: 'opened', workspaceId: selected, ...(route.briefing !== undefined && { briefing: route.briefing }) })
    return subscribe(selected, (event) => {
      dispatch({ _tag: 'event', workspaceId: selected, event, at: performance.now() })
      if (event._tag === 'state-changed') void refresh()
    })
  }, [route, refresh])

  const openMenu = () => {
    setPrematch(null)
    setRoute({ _tag: 'menu' })
  }
  const openWorkspace = (id: WorkspaceId) => {
    setPrematch(null)
    setRoute({ _tag: 'workspace', id })
  }

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey && e.key === 'n') {
        e.preventDefault()
        openMenu()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  /** Runs a command for the open workspace and shows its failure in the chat. */
  const command = (workspaceId: WorkspaceId, run: Promise<{ ok: true } | { ok: false; error: Parameters<typeof describeError>[0] }>) =>
    void run.then((outcome) => {
      if (!outcome.ok) dispatch({ _tag: 'failed', workspaceId, message: describeError(outcome.error) })
    })

  /** Shows the new workspace's chat with the briefing at once. Creating the worktree and the session follows in main. */
  const deploy = (request: DeployRequest) => {
    setRoute({ _tag: 'workspace', id: request.workspaceId, briefing: request.briefing })
    setPrematch(request)
    command(request.workspaceId, invoke({ _tag: 'workspaces.deploy', ...request }))
    void refresh()
  }

  /** Rolls the chat and files back to before the message, and puts its text in the composer to edit and send again. */
  const rollback = (workspaceId: WorkspaceId, row: { id: RowId; text: string }) =>
    void invoke({ _tag: 'session.rollback', workspaceId, rowId: row.id }).then((outcome) =>
      outcome.ok ? plant(row.text) : dispatch({ _tag: 'failed', workspaceId, message: describeError(outcome.error) }),
    )

  const undoRollback = (workspaceId: WorkspaceId) =>
    void invoke({ _tag: 'session.undoRollback', workspaceId }).then((outcome) =>
      outcome.ok ? plant(null) : dispatch({ _tag: 'failed', workspaceId, message: describeError(outcome.error) }),
    )

  /** Starts a workspace from the message's checkpoint and opens it with the message's text in its composer. */
  const fork = (workspaceId: WorkspaceId, row: { id: RowId; text: string }) => {
    const newWorkspaceId = workspaceIdFor(row.text, newSuffix())
    void invoke({ _tag: 'workspaces.fork', workspaceId, rowId: row.id, newWorkspaceId }).then((outcome) => {
      if (!outcome.ok) return dispatch({ _tag: 'failed', workspaceId, message: describeError(outcome.error) })
      openWorkspace(newWorkspaceId)
      plant(row.text)
      void refresh()
    })
  }

  const archive = async (id: WorkspaceId, discardChanges: boolean): Promise<ArchiveOutcome> => {
    const outcome = await invoke({ _tag: 'workspaces.archive', workspaceId: id, confirmDirty: discardChanges })
    if (!outcome.ok) {
      const dirty = outcome.error._tag === 'failed' && outcome.error.error === 'DirtyWorktree'
      return dirty ? { _tag: 'dirty' } : { _tag: 'failed', message: describeError(outcome.error) }
    }
    lists.current.applied = lists.current.started
    setWorkspaces((list) => list.filter((w) => w.id !== id))
    if (id === selected) {
      const next = workspaces.find((w) => w.state !== 'archived' && w.id !== id)
      setRoute(next === undefined ? { _tag: 'menu' } : { _tag: 'workspace', id: next.id })
    }
    await refresh()
    return { _tag: 'archived' }
  }

  if (route._tag === 'gunsmith') return <Gunsmith start={route.start} onClose={(select) => setRoute({ _tag: 'classes', select })} />

  if (route._tag === 'classes')
    return (
      <Loadouts
        select={route.select ?? null}
        target={<MenuTarget model={menu} />}
        onClose={() => setRoute({ _tag: 'menu' })}
        onGunsmith={(start) => setRoute({ _tag: 'gunsmith', start })}
      />
    )

  if (route._tag === 'menu') {
    const live = workspaces.filter((w) => w.state !== 'archived')
    const back = live.find((w) => w.id === last.current)?.id ?? live[0]?.id ?? null
    return (
      <MainMenu
        model={menu}
        dispatch={dispatchMenu}
        onClose={back === null ? null : () => openWorkspace(back)}
        onClasses={() => setRoute({ _tag: 'classes' })}
        onDeploy={deploy}
      />
    )
  }

  return (
    <Backdrop screen="workspace" className="app">
      <Sidebar workspaces={workspaces} selected={selected} onSelect={openWorkspace} onNew={openMenu} onArchive={archive} />
      {selected === null ? null : (
        <Chat
          model={chat}
          workspace={workspaces.find((w) => w.id === selected)}
          onSend={(text) => command(selected, invoke({ _tag: 'session.send', workspaceId: selected, text }))}
          onInterrupt={() => command(selected, invoke({ _tag: 'session.interrupt', workspaceId: selected }))}
          onAnswer={(requestId: PermissionRequestId, allow: boolean) =>
            command(selected, invoke({ _tag: 'session.answerPermission', workspaceId: selected, requestId, allow }))
          }
          onRollback={(row) => rollback(selected, row)}
          onFork={(row) => fork(selected, row)}
          onUndo={() => undoRollback(selected)}
          seed={seed}
        />
      )}
      {prematch !== null && prematch.workspaceId === selected && (
        <PreMatch
          key={prematch.workspaceId}
          mode={prematch.loadout.name}
          objective={prematch.briefing}
          map={repoName(prematch.repo)}
          seconds={5}
          onDone={() => setPrematch(null)}
        />
      )}
    </Backdrop>
  )
}
