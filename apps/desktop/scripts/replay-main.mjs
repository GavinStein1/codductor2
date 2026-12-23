// An Electron main that serves the app's own preload and renderer a recorded event stream at its recorded pace,
// so the renderer's frame time can be measured again without a session.
//
//   electron scripts/replay-main.mjs --events=<events.jsonl> --item=<workspace item json> [--catalog=<catalog json>] [--classes=<class items json>]
//
// events.jsonl lines are `{ "t": <ms>, "event": <WorkspaceEvent> }`, as scripts/live.mjs and scripts/perf.mjs write
// them. The workspace in the item starts the sidebar's list. Each subscription replays the stream from its start. The
// catalog, when given, is what `catalog.get` answers, and the classes what `classes.list` answers.
//
// A deploy adds its workspace to the list, idle, and opens no session. An archive marks the workspace archived, except
// that a workspace with a diff fails it as DirtyWorktree, as main does, until the command confirms.
import { app, BrowserWindow, ipcMain } from 'electron'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const arg = (name) => process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3)
const recorded = readFileSync(arg('events'), 'utf8').trim().split('\n').map((l) => JSON.parse(l))
const item = JSON.parse(readFileSync(arg('item'), 'utf8'))
const catalog = arg('catalog') === undefined ? null : JSON.parse(readFileSync(arg('catalog'), 'utf8'))
const dist = join(import.meta.dirname, '../dist')

const classes = arg('classes') === undefined ? [] : JSON.parse(readFileSync(arg('classes'), 'utf8'))
const items = [item]

const replies = {
  'workspaces.list': () => items,
  'classes.list': () => classes,
  'workspaces.changes': () => [],
  'catalog.get': () => catalog,
  'workspaces.deploy': ({ workspaceId, loadout, repo }) => {
    items.push({ ...item, id: workspaceId, repo, branch: `loadout/${workspaceId}`, loadout, state: 'idle', diff: { added: 0, removed: 0 } })
    return 'idle'
  },
  'workspaces.archive': ({ workspaceId, confirmDirty }) => {
    const w = items.find((i) => i.id === workspaceId)
    if (w.diff !== null && w.diff.added + w.diff.removed > 0 && !confirmDirty) throw { _tag: 'failed', error: 'DirtyWorktree', message: '{}' }
    w.state = 'archived'
    return null
  },
}
ipcMain.handle('invoke', (_e, command) => {
  try {
    return { ok: true, value: replies[command._tag]?.(command) ?? null }
  } catch (error) {
    return { ok: false, error }
  }
})
ipcMain.on('subscribe', (e, subscriptionId) => {
  const start = recorded[0].t
  for (const { t, event } of recorded) setTimeout(() => e.sender.isDestroyed() || e.sender.send('event', subscriptionId, event), t - start)
  setTimeout(() => (globalThis.__replayDone = true), recorded.at(-1).t - start + 50)
})
ipcMain.on('unsubscribe', () => {})

app.whenReady().then(() => {
  const window = new BrowserWindow({
    width: 1440,
    height: 900,
    backgroundColor: '#0D0E0C',
    webPreferences: { preload: join(dist, 'preload/preload.cjs'), contextIsolation: true, nodeIntegration: false, sandbox: true },
  })
  void window.loadFile(join(dist, 'renderer/index.html'))
})
app.on('window-all-closed', () => app.quit())
