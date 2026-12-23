import { type TerminalEvent, TerminalInput, WorkspaceId } from '@loadout/core/ipc'
import { Catalog } from '@loadout/engine/catalog'
import { CombatRecord } from '@loadout/engine/record'
import { Sessions } from '@loadout/engine/sessions'
import { Store, type Workspace } from '@loadout/engine/store'
import { Worktrees } from '@loadout/engine/worktrees'
import { Effect, Fiber, Layer, ManagedRuntime, Result, Schema } from 'effect'
import { app, BrowserWindow, dialog, ipcMain, type WebContents } from 'electron'
import { homedir } from 'node:os'
import { createRequire } from 'node:module'
import { join, sep } from 'node:path'
import type * as NodePty from 'node-pty'
import { dispatch } from './handlers.js'
import { openTerminal, type Spawn, Terminals, type Viewer } from './terminals.js'

/**
 * The SDK resolves Claude Code's binary inside app.asar when packaged, and spawn cannot enter an archive (ENOTDIR).
 * electron-builder unpacks the binary beside the archive, so point the SDK there.
 */
const binary = app.isPackaged
  ? {
      pathToClaudeCodeExecutable: createRequire(import.meta.url)
        .resolve(`@anthropic-ai/claude-agent-sdk-${process.platform}-${process.arch}/claude`)
        .replace(`app.asar${sep}`, `app.asar.unpacked${sep}`),
    }
  : {}

/** Where Loadout keeps its state: `--root=<dir>`, then $LOADOUT_ROOT, then ~/.loadout. */
const root =
  process.argv.find((a) => a.startsWith('--root='))?.slice('--root='.length) ?? process.env['LOADOUT_ROOT'] ?? join(homedir(), '.loadout')

/** The user's login shell. node-pty loads on the first spawn, so a native module that fails to load fails the terminal, not the app. */
const spawnShell: Spawn = (cwd, { cols, rows }) => {
  const pty = createRequire(import.meta.url)('node-pty') as typeof NodePty
  const env = { ...process.env, TERM: 'xterm-256color' }
  const shell = pty.spawn(process.env['SHELL'] ?? '/bin/zsh', ['-l'], { name: 'xterm-256color', cols, rows, cwd, env })
  return {
    write: (data) => shell.write(data),
    resize: (c, r) => shell.resize(c, r),
    kill: () => shell.kill(),
    onData: (f) => void shell.onData(f),
    onExit: (f) => void shell.onExit((e) => f(e.exitCode)),
  }
}

// One runtime for the life of the process, so a follow-up message reaches the same Claude Code process.
// Only a restart resumes a session by its id.
const runtime = ManagedRuntime.make(
  Sessions.layer(root, binary).pipe(
    Layer.provideMerge(Layer.mergeAll(CombatRecord.layer, Worktrees.layer(root), Catalog.layer(root, binary), Terminals.layer(spawnShell))),
    Layer.provideMerge(Store.layer(root)),
  ),
)

ipcMain.handle('invoke', (_event, command: unknown) => runtime.runPromise(dispatch(command)))

// Screens read the cached catalog so they open at once. Read it again on each launch, so a skill installed since the
// last deploy shows up without one. It sends no message, so it costs nothing, and a failure keeps the cache as it was.
runtime.runFork(Effect.ignore(Effect.flatMap(Catalog, (c) => c.refresh(homedir()))))

/**
 * Open event streams, by the id the preload gave each one. Each holds its listener for the window closing, which ends
 * it then, so an unsubscribe can take that listener off again.
 */
const subscriptions = new Map<string, { readonly fiber: Fiber.Fiber<unknown, unknown>; readonly sender: WebContents; readonly onDestroyed: () => void }>()

const unsubscribe = (subscriptionId: string) => {
  const subscription = subscriptions.get(subscriptionId)
  if (subscription === undefined) return
  subscriptions.delete(subscriptionId)
  subscription.sender.off('destroyed', subscription.onDestroyed)
  Effect.runFork(Fiber.interrupt(subscription.fiber))
}

ipcMain.on('subscribe', (event, subscriptionId: string, workspaceId: unknown) => {
  const id = Schema.decodeUnknownSync(WorkspaceId)(workspaceId)
  const sender = event.sender
  const stream = Effect.flatMap(Sessions, (s) =>
    s.subscribe(id, (e) => {
      if (!sender.isDestroyed()) sender.send('event', subscriptionId, e)
    }),
  )
  const onDestroyed = () => unsubscribe(subscriptionId)
  subscriptions.set(subscriptionId, { fiber: runtime.runFork(Effect.scoped(Effect.andThen(stream, Effect.never))), sender, onDestroyed })
  sender.once('destroyed', onDestroyed)
})
ipcMain.on('unsubscribe', (_event, subscriptionId: string) => unsubscribe(subscriptionId))

/**
 * Open terminal views, by the id the preload gave each one. Keys and output skip the Effect runtime. `viewer` is unset
 * until main has found the worktree, and a view closed before then is detached as soon as it attaches.
 */
const views = new Map<string, { viewer: Viewer | undefined; readonly sender: WebContents; readonly onDestroyed: () => void }>()

const closeView = (terminalId: string) => {
  const view = views.get(terminalId)
  if (view === undefined) return
  views.delete(terminalId)
  view.sender.off('destroyed', view.onDestroyed)
  view.viewer?.detach()
}

ipcMain.on('terminal-open', (event, terminalId: string, workspaceId: unknown, size: unknown) => {
  const sender = event.sender
  const onEvent = (e: TerminalEvent) => {
    if (!sender.isDestroyed()) sender.send('terminal', terminalId, e)
  }
  const view = { viewer: undefined as Viewer | undefined, sender, onDestroyed: () => closeView(terminalId) }
  views.set(terminalId, view)
  sender.once('destroyed', view.onDestroyed)
  runtime.runPromise(openTerminal(workspaceId, size, onEvent)).then(
    (viewer) => (views.get(terminalId) === view ? (view.viewer = viewer) : viewer.detach()),
    (error) => onEvent({ _tag: 'failed', message: String(error) }),
  )
})

const decodeTerminalInput = Schema.decodeUnknownResult(TerminalInput)

// A throw in main opens a dialog that blocks the process, and node-pty throws on a write or resize that races the shell's exit.
ipcMain.on('terminal-input', (_event, terminalId: string, input: unknown) => {
  const decoded = decodeTerminalInput(input)
  if (Result.isFailure(decoded)) return console.error('loadout: dropped terminal input that did not decode', decoded.failure.message)
  try {
    views.get(terminalId)?.viewer?.send(decoded.success)
  } catch (error) {
    console.error('loadout: terminal input failed', error)
  }
})
ipcMain.on('terminal-close', (_event, terminalId: string) => closeView(terminalId))

/** Asks whether to quit while `running` have a turn in flight. True quits. */
async function confirmQuit(running: ReadonlyArray<Workspace>) {
  const options = {
    type: 'warning' as const,
    buttons: ['Keep running', 'Quit anyway'],
    defaultId: 0,
    cancelId: 0,
    message: running.length === 1 ? 'A workspace is still running' : `${running.length} workspaces are still running`,
    detail: `Quitting stops ${running.map((w) => `${w.loadout.name} on ${w.branch}`).join(', ')} where it stands.`,
  }
  const window = BrowserWindow.getAllWindows()[0]
  const { response } = await (window === undefined ? dialog.showMessageBox(options) : dialog.showMessageBox(window, options))
  return response === 1
}

/**
 * Closing the window or quitting the app goes through here, and a quit with a turn in flight asks first. Once settled,
 * `quitting` lets the quit's own close and before-quit through. A failed read of what runs quits, so a quit is never stuck.
 */
let quitting = false
let asking = false
function guardQuit(event: Electron.Event) {
  if (quitting) return
  event.preventDefault()
  if (asking) return
  asking = true
  void runtime
    .runPromise(Effect.flatMap(Sessions, (s) => s.running()))
    .then((running) => running.length === 0 || confirmQuit(running), () => true)
    .then((quit) => {
      asking = false
      if (!quit) return
      quitting = true
      app.quit()
    })
}

function open() {
  const window = new BrowserWindow({
    width: 1440,
    height: 900,
    // Sizes are the page's, not the frame's. A shorter page runs the loadouts hero's combat record into the briefing strip.
    useContentSize: true,
    minHeight: 680,
    title: 'Loadout',
    backgroundColor: '#0D0E0C',
    webPreferences: {
      preload: join(import.meta.dirname, '../preload/preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  })
  window.on('close', guardQuit)
  void window.loadFile(join(import.meta.dirname, '../renderer/index.html'))
}

app.whenReady().then(open)
app.on('before-quit', guardQuit)
app.on('window-all-closed', () => app.quit())
// Closing the runtime closes every Claude Code process this app opened and kills every terminal shell. A second quit
// inside will-quit is ignored, so the app exits directly once the runtime is closed.
app.once('will-quit', (event) => {
  event.preventDefault()
  void runtime.dispose().finally(() => app.exit(0))
})
