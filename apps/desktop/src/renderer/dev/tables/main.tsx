// The chat's markdown table against the worst replies a session can send. Dev only: the build's one input is the
// renderer's own index.html, so nothing here ships.
//
//   pnpm exec vite --config vite.config.ts --port 5199      then open http://localhost:5199/dev/tables/
//
// The page is the workspace screen with the real chat, fed one reply through the chat reducer as main's events feed
// it. The toggle at the bottom picks the reply, and `?data=worst` holds the choice. `streaming` sends the worst case
// as a session streams it. `&at=400` stops that stream after 400 characters, `&from=400` starts it there, and
// `&stream=thousand` streams that reply instead.
import '@fontsource/barlow/400.css'
import '@fontsource/barlow/500.css'
import '@fontsource/barlow-condensed/400.css'
import '@fontsource/barlow-condensed/600.css'
import '../../theme.css'
import './toggle.css'
import { WorkspaceEvent, WorkspaceItem } from '@loadout/core/ipc'
import { Schema } from 'effect'
import { useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { flushSync } from 'react-dom'
import { Chat } from '../../Chat.js'
import { initial, update, type Model } from '../../chatReducer.js'
import { Backdrop } from '../../menu/MenuScreen.js'
import { Sidebar } from '../../Sidebar.js'
import { demo, empty, one, thousand, worst } from './fixtures.js'

const states = [
  { id: 'demo', label: 'Demo data', reply: demo },
  { id: 'worst', label: 'Worst case', reply: worst },
  { id: 'empty', label: 'Empty', reply: empty },
  { id: 'one', label: 'One', reply: one },
  { id: 'thousand', label: '1,000 rows', reply: thousand },
  { id: 'streaming', label: 'Streaming', reply: { demo, worst, empty, one, thousand }[new URLSearchParams(location.search).get('stream') ?? ''] ?? worst },
] as const
type StateId = (typeof states)[number]['id']

// The bridge a browser tab lacks: no changed files, and an empty catalog for the composer's slash menu.
Object.defineProperty(window, 'loadout', {
  value: {
    invoke: async (command: { _tag: string }) => ({
      ok: true,
      value: command._tag === 'workspaces.changes' ? [] : command._tag === 'catalog.get' ? { models: [], skills: [], mcpServers: [] } : null,
    }),
    subscribe: () => () => {},
  },
})

const workspace = Schema.decodeUnknownSync(WorkspaceItem)({
  id: 'repo-tables-loadout-tables',
  repo: '/tmp/repo',
  branch: 'loadout/tables',
  loadout: {
    id: 'tables',
    name: 'tables',
    source: 'user',
    operator: { pack: 'poteto-mode', permissions: 'default' },
    primary: { model: 'opus', effort: 'high', attachments: [] },
    secondary1: null,
    secondary2: null,
    melee: null,
    tactical: null,
    lethal: null,
    ammo: { dollars: null, turns: null, minutes: null },
  },
  state: 'idle',
  diff: { added: 0, removed: 0 },
})

const decode = Schema.decodeUnknownSync(WorkspaceEvent)
const send = (model: Model, event: unknown, at: number) => update(model, { _tag: 'event', workspaceId: workspace.id, event: decode(event), at })

/** The chat after the briefing and `text` of the reply. `done` is false while the reply still streams. */
function chat(text: string, done: boolean): Model {
  const events = [
    { _tag: 'state-changed', state: 'running' },
    { _tag: 'row-appended', row: { _tag: 'user', id: 'u1', text: 'show me the results in a table' } },
    { _tag: 'row-appended', row: { _tag: 'assistant-text', id: 'a1', text, done } },
    ...(done ? [{ _tag: 'state-changed', state: 'idle' }] : []),
  ]
  return events.reduce(send, update(initial, { _tag: 'opened', workspaceId: workspace.id }))
}

const params = new URLSearchParams(location.search)
const requested = states.find((s) => s.id === params.get('data'))?.id ?? 'demo'
const stopAt = params.get('at') === null ? null : Number(params.get('at'))
const startAt = Number(params.get('from') ?? 0)
// About 80 tokens a second, sent as main sends them: a few characters at a time.
const CHUNK = 16
const TICK = 50

const nothing = () => {}

function Page() {
  const [id, setId] = useState<StateId>(requested)
  const state = states.find((s) => s.id === id)!
  const [streamed, setStreamed] = useState(0)
  const streaming = id === 'streaming'
  const end = stopAt === null ? state.reply.length : Math.min(stopAt, state.reply.length)

  useEffect(() => {
    if (!streaming) return
    setStreamed(stopAt === null ? startAt : end)
    if (stopAt !== null) return
    const timer = setInterval(() => setStreamed((n) => (n >= end ? n : n + CHUNK)), TICK)
    return () => clearInterval(timer)
  }, [streaming, end])

  const pick = (next: StateId) => {
    const started = performance.now()
    flushSync(() => setId(next))
    // Read layout so the time covers it, as a frame would.
    void document.body.offsetHeight
    Object.assign(window, { __renderMs: performance.now() - started })
    const url = new URL(location.href)
    url.searchParams.set('data', next)
    history.replaceState(null, '', url)
  }

  const model = streaming ? chat(state.reply.slice(0, streamed), streamed >= state.reply.length) : chat(state.reply, true)
  return (
    <>
      <Backdrop screen="workspace" className="app">
        <Sidebar workspaces={[workspace]} selected={workspace.id} onSelect={nothing} onNew={nothing} onArchive={async () => ({ _tag: 'archived' })} />
        <Chat
          key={id}
          model={model}
          workspace={workspace}
          onSend={nothing}
          onInterrupt={nothing}
          onAnswer={nothing}
          onRollback={nothing}
          onFork={nothing}
          onUndo={nothing}
          seed={null}
        />
      </Backdrop>
      <div className="data-toggle" role="group" aria-label="Data">
        {states.map((s) => (
          <button key={s.id} type="button" aria-pressed={s.id === id} onClick={() => pick(s.id)}>
            {s.label}
          </button>
        ))}
      </div>
    </>
  )
}

createRoot(document.getElementById('root')!).render(<Page />)
