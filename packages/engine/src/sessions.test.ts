import type { Options, SDKMessage, SDKUserMessage } from '@anthropic-ai/claude-agent-sdk'
import { builtins } from '@loadout/core/builtins'
import { RowId, WorkspaceId, type ChatRow, type WorkspaceEvent } from '@loadout/core/ipc'
import { BranchName, Deployment, Loadout, NotInCatalog, type SessionCatalogSource } from '@loadout/core/schema'
import { Deferred, Effect, Fiber, Layer, type Scope } from 'effect'
import { randomUUID } from 'node:crypto'
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { Catalog } from './catalog.js'
import { git, tempRepo, tempRoot, worktreeList } from './fixtures/repo.js'
import { IllegalTransition } from './machine.js'
import { CombatRecord } from './record.js'
import { operatorOnly } from '@loadout/core/compile'
import { DeployUnfinished, messageEvents, NoCheckpoint, NothingToUndo, Sessions, turnEvent, type Rows, type Sdk, type SdkSession } from './sessions.js'
import { Store } from './store.js'
import { DirtyWorktree, Worktrees } from './worktrees.js'

const recorded: SDKMessage[] = readFileSync(new URL('./fixtures/subagent-turn.jsonl', import.meta.url), 'utf8')
  .trim()
  .split('\n')
  .map((line) => JSON.parse(line))

/** Feeds messages through `messageEvents`, keeping rows the way the shell does. */
function replay(messages: ReadonlyArray<SDKMessage>) {
  const rows = new Map<RowId, ChatRow>()
  const events: WorkspaceEvent[] = []
  for (const m of messages) {
    for (const e of messageEvents(rows as Rows, m)) {
      if (e._tag === 'row-appended' || e._tag === 'row-updated') rows.set(e.row.id, e.row)
      events.push(e)
    }
  }
  return { rows: [...rows.values()], events }
}

const msg = (m: object) => m as SDKMessage

/** A Haiku session whose background subagent finished after the lead's turn ended, so the lead woke for a second turn. */
const backgroundTurn: SDKMessage[] = readFileSync(new URL('./fixtures/background-turn.jsonl', import.meta.url), 'utf8')
  .trim()
  .split('\n')
  .map((line) => JSON.parse(line))

describe('messageEvents, on a recorded turn with a subagent', () => {
  const { rows, events } = replay(recorded)

  it('shows each tool, the subagent, and the lead text as rows, in order', () => {
    const label = (r: ChatRow) => (r._tag === 'tool' ? r.name : r._tag === 'secondary' ? r.description : r._tag === 'assistant-text' ? r.text.slice(0, 24) : '')
    expect(rows.map((r) => [r._tag, label(r)])).toEqual([
      ['tool', 'Agent'],
      ['secondary', 'Reply with hello'],
      ['tool', 'Read'],
      ['assistant-text', 'The agent is still runni'],
    ])
  })

  it("leaves the subagent's own reply, which carries a parent tool id, to its secondary row", () => {
    const subagentReply = recorded.find((m) => m.type === 'assistant' && m.parent_tool_use_id !== null)
    expect(subagentReply).toBeDefined()
    expect(messageEvents(new Map(), subagentReply!)).toEqual([])
  })

  it('marks each tool done by its result, and the subagent done by its notification', () => {
    expect(rows.filter((r) => r._tag === 'tool' || r._tag === 'secondary').map((r) => 'done' in r && r.done)).toEqual([true, true, true])
    expect(events.filter((e) => e._tag === 'row-updated').map((e) => e.row._tag)).toEqual(['tool', 'tool', 'secondary', 'secondary'])
  })

  it('maps init, result, rate limit, thinking, and the lead task_summary to no rows', () => {
    const silent = recorded.filter((m) => messageEvents(new Map(), m).length === 0).map((m) => `${m.type}:${'subtype' in m ? m.subtype : ''}`)
    expect(silent).toEqual(
      expect.arrayContaining(['system:init', 'result:success', 'rate_limit_event:', 'system:task_summary', 'system:thinking_tokens']),
    )
  })
})

describe('messageEvents, hand-built kinds', () => {
  const started = msg({ type: 'system', subtype: 'task_started', task_id: 't1', description: 'Review the diff' })

  it('task_progress updates the subagent row with its summary', () => {
    const { rows } = replay([started, msg({ type: 'system', subtype: 'task_progress', task_id: 't1', description: 'x', summary: 'Reading a.ts' })])
    expect(rows).toEqual([{ _tag: 'secondary', id: 'task:t1', taskId: 't1', description: 'Reading a.ts', done: false }])
  })

  it('a task_summary that names a task updates its row', () => {
    const { rows } = replay([started, msg({ type: 'system', subtype: 'task_summary', task_id: 't1', detail: 'Writing tests' })])
    expect(rows).toEqual([{ _tag: 'secondary', id: 'task:t1', taskId: 't1', description: 'Writing tests', done: false }])
  })

  it('a task_notification for a task never seen still shows a finished row', () => {
    const { events } = replay([msg({ type: 'system', subtype: 'task_notification', task_id: 't9', status: 'failed', summary: 'x' })])
    expect(events).toEqual([{ _tag: 'row-appended', row: { _tag: 'secondary', id: 'task:t9', taskId: 't9', description: '', done: true } }])
  })

  it('a task_updated to killed finishes the row', () => {
    const { rows } = replay([started, msg({ type: 'system', subtype: 'task_updated', task_id: 't1', patch: { status: 'killed' } })])
    expect(rows[0]).toMatchObject({ done: true })
  })

  it('subagent assistant messages and user text show nothing', () => {
    expect(replay([msg({ type: 'assistant', uuid: 'u', parent_tool_use_id: 'x', message: { content: [{ type: 'text', text: 'hi' }] } })]).events).toEqual([])
    expect(replay([msg({ type: 'user', parent_tool_use_id: null, message: { role: 'user', content: 'hi' } })]).events).toEqual([])
  })
})

describe('messageEvents, streamed text', () => {
  it('a streamed block appends one row, grows it by each delta, and finishes it with the whole block', () => {
    const { rows, events } = replay(backgroundTurn)
    const text = rows.filter((r) => r._tag === 'assistant-text')
    expect(text).toEqual([
      expect.objectContaining({ text: 'waiting', done: true }),
      expect.objectContaining({ text: 'The background agent finished and replied "hello."', done: true }),
    ])
    const grows = events.flatMap((e) => (e._tag === 'row-updated' && e.row.id === text[1]!.id && e.row._tag === 'assistant-text' ? [e.row.text] : []))
    expect(grows).toEqual([
      'The background agent finished and',
      'The background agent finished and replied "',
      'The background agent finished and replied "hello."',
      'The background agent finished and replied "hello."',
    ])
  })

  const start = (uuid: string) => msg({ type: 'stream_event', uuid, parent_tool_use_id: null, event: { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } } })
  const delta = (text: string) => msg({ type: 'stream_event', uuid: 'd', parent_tool_use_id: null, event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } } })

  it('a turn cut off mid-block finishes the open row with the text it had', () => {
    const { rows } = replay([start('s1'), delta('Half a'), result('error_during_execution')])
    expect(rows).toEqual([{ _tag: 'assistant-text', id: 'stream:s1', text: 'Half a', done: true }])
  })

  it("a subagent's stream shows nothing", () => {
    expect(replay([msg({ ...start('s1'), parent_tool_use_id: 'toolu_x' })]).events).toEqual([])
  })
})

describe('turnEvent', () => {
  const interrupted = JSON.parse(readFileSync(new URL('./fixtures/interrupted-result.json', import.meta.url), 'utf8'))

  it('maps each result subtype to its stop reason', () => {
    expect(turnEvent({ _tag: 'result', subtype: 'success' }, null)).toEqual({ _tag: 'turn-finished' })
    expect(turnEvent({ _tag: 'result', subtype: 'error_max_turns' }, null)).toEqual({ _tag: 'stopped', reason: 'max-turns' })
    expect(turnEvent({ _tag: 'result', subtype: 'error_max_budget_usd' }, null)).toEqual({ _tag: 'stopped', reason: 'max-budget' })
    expect(turnEvent({ _tag: 'result', subtype: 'error_during_execution' }, null)).toEqual({ _tag: 'stopped', reason: 'error' })
  })

  it('maps the errors the iterator throws on the two limits (spike runs E1, E2)', () => {
    const thrown = (message: string) => turnEvent({ _tag: 'thrown', message }, null)
    expect(thrown('Error: Claude Code returned an error result: Reached maximum number of turns (2)')).toEqual({ _tag: 'stopped', reason: 'max-turns' })
    expect(thrown('Error: Claude Code returned an error result: Reached maximum budget ($0.0005)')).toEqual({ _tag: 'stopped', reason: 'max-budget' })
    expect(thrown('Error: spawn ENOENT')).toEqual({ _tag: 'stopped', reason: 'error' })
    expect(turnEvent({ _tag: 'ended' }, null)).toEqual({ _tag: 'stopped', reason: 'error' })
  })

  it('a stop the app asked for keeps its reason, whatever the SDK reports after the interrupt', () => {
    expect(interrupted.subtype).toBe('error_during_execution')
    expect(turnEvent({ _tag: 'result', subtype: interrupted.subtype }, 'time')).toEqual({ _tag: 'stopped', reason: 'time' })
    expect(turnEvent({ _tag: 'result', subtype: interrupted.subtype }, 'interrupted')).toEqual({ _tag: 'stopped', reason: 'interrupted' })
    expect(turnEvent({ _tag: 'thrown', message: 'aborted' }, 'interrupted')).toEqual({ _tag: 'stopped', reason: 'interrupted' })
  })
})

// The shell, over a scripted SDK.

const result = (subtype: string, cost = 0.01, turns = 1) =>
  msg({ type: 'result', subtype, total_cost_usd: cost, num_turns: turns, session_id: 's', uuid: 'r' })
/** A result as SDK 0.3.332 writes it: the process's running total, and the usage since its last result. */
const spentResult = (subtype: string, { total, spent, turns }: { total: number; spent: number; turns: number }) =>
  msg({
    type: 'result',
    subtype,
    total_cost_usd: total,
    num_turns: turns,
    model_usage_since_last_result: { 'claude-haiku-5-5': { costUSD: spent } },
    session_id: 's',
    uuid: 'r',
  })
const say = (text: string) =>
  msg({ type: 'assistant', uuid: `a-${text}`, session_id: 's', parent_tool_use_id: null, message: { content: [{ type: 'text', text }] } })

type Turn = { text: string; options: Options; interrupted: Promise<void> }
type Script = (turn: Turn) => AsyncGenerator<SDKMessage>

/** A transcript entry: a prompt with its text, or the reply that follows it. */
type Entry = { readonly uuid: string; readonly text: string | null }

/**
 * A fake SDK: each message sent runs `script`. A session's transcript holds each message, under the uuid it was sent
 * with, and an entry for its reply, once it arrived. A process opened with `resumeSessionAt` drops the entries after it
 * when its first message arrives, as Claude Code branches there. `runningCostUsd` answers the mid-turn read of the SDK's
 * running total.
 */
function scriptedSdk(script: Script, runningCostUsd: () => number = () => 0) {
  const opened: Options[] = []
  const transcripts = new Map<string, Entry[]>()
  const prompts = (sessionId: string) => (transcripts.get(sessionId) ?? []).flatMap((e) => (e.text === null ? [] : [e.text]))
  const sdk: Sdk = {
    prompts: async (sessionId) => prompts(sessionId),
    before: async (sessionId, _cwd, promptUuid) => {
      const entries = transcripts.get(sessionId) ?? []
      const i = entries.findIndex((e) => e.uuid === promptUuid)
      return i > 0 ? entries[i - 1]!.uuid : null
    },
    fork: async (sessionId, _cwd, upTo) => {
      const entries = transcripts.get(sessionId) ?? []
      const kept = upTo === null ? entries : entries.slice(0, entries.findIndex((e) => e.uuid === upTo) + 1)
      const copy = kept.map((e) => ({ ...e, uuid: randomUUID() }))
      const forked = randomUUID()
      transcripts.set(forked, copy)
      return { sessionId: forked, uuids: new Map(kept.map((e, i) => [e.uuid, copy[i]!.uuid])) }
    },
    query: ({ prompt, options }): SdkSession => {
      opened.push(options)
      let interrupt!: () => void
      const interrupted = new Promise<void>((resolve) => (interrupt = resolve))
      async function* run() {
        let first = true
        for await (const m of prompt as AsyncIterable<SDKUserMessage>) {
          const sessionId = (options.sessionId ?? options.resume)!
          let entries = transcripts.get(sessionId) ?? []
          if (first && options.resumeSessionAt !== undefined) entries = entries.slice(0, entries.findIndex((e) => e.uuid === options.resumeSessionAt) + 1)
          first = false
          const text = m.message.content as string
          transcripts.set(sessionId, [...entries, { uuid: m.uuid ?? randomUUID(), text }, { uuid: randomUUID(), text: null }])
          yield* script({ text, options, interrupted })
        }
      }
      const it = run()
      return {
        [Symbol.asyncIterator]: () => it,
        interrupt: async () => interrupt(),
        close: () => void it.return(undefined),
        runningCostUsd: async () => runningCostUsd(),
      }
    },
  }
  return { sdk, opened, transcripts, prompts }
}

const source: SessionCatalogSource = {
  models: [{ value: 'haiku' }, { value: 'opus' }, { value: 'fable' }, { value: 'sonnet' }],
  commands: [],
  skillListing: ['code-review', 'security-review', 'simplify', 'run'].map((name) => ({ name })),
  mcpServers: [],
}

function engine(root: string, sdk: Sdk, tickMs?: number) {
  const store = Store.layer(root)
  const services = Layer.mergeAll(CombatRecord.layer, Worktrees.layer(root), Catalog.layerTest(root, source)).pipe(Layer.provideMerge(store))
  return Sessions.layerTest(root, sdk, tickMs).pipe(Layer.provideMerge(services))
}

const run = <A, E>(root: string, sdk: Sdk, effect: Effect.Effect<A, E, Sessions | Store | Worktrees | Scope.Scope>, tickMs?: number) =>
  Effect.runPromise(Effect.scoped(Effect.provide(effect, engine(root, sdk, tickMs))))

const bugHunt = builtins.find((c) => c.id === 'bug-hunt')!
const withAmmo = (ammo: Partial<Loadout['ammo']>) =>
  Deployment.fields.loadout.make({ ...bugHunt, id: 'test', source: 'user', ammo: { ...bugHunt.ammo, ...ammo } } as Loadout)

function deployment(repo: string, loadout: Loadout = bugHunt) {
  return Deployment.make({ loadout, repo, baseBranch: BranchName.make('main'), branch: BranchName.make('loadout/w1'), briefing: 'Fix it.' } as Deployment)
}

const id = WorkspaceId.make('w1')
const deploy = (repo: string, loadout?: Loadout) => Effect.flatMap(Sessions, (s) => s.deploy({ id, deployment: deployment(repo, loadout) }))
const stored = Effect.flatMap(Store, (s) => s.workspace(id))

/** Five Haiku turns stopped by interrupt(), captured by sdk-probe.mjs, with text deltas left out. */
const interruptedTurns: { case: string; message: SDKMessage }[] = readFileSync(new URL('./fixtures/interrupted-turns.jsonl', import.meta.url), 'utf8')
  .trim()
  .split('\n')
  .map((line) => JSON.parse(line))

describe('Sessions', () => {
  it('deploy creates the worktree, sends the briefing, and lands idle', async () => {
    const repo = tempRepo()
    const root = tempRoot()
    const sent: string[] = []
    const { sdk, opened } = scriptedSdk(async function* ({ text }) {
      sent.push(text)
      yield say('done')
      yield result('success', 0.02, 2)
    })
    const [state, row] = await run(root, sdk, Effect.all([deploy(repo), stored]))
    expect(state).toEqual({ _tag: 'idle' })
    expect(sent).toEqual(['/pstack:poteto-mode Fix it.'])
    expect(row).toMatchObject({ state: { _tag: 'idle' }, costUsd: 0.02, turns: 2 })
    expect(worktreeList(repo)).toEqual([repo, row!.worktree])
    expect(opened[0]).toMatchObject({ cwd: row!.worktree, sessionId: row!.sessionId, model: 'opus' })
  })

  it('a second deploy with the same id is a no-op', async () => {
    const repo = tempRepo()
    const root = tempRoot()
    const { sdk, opened } = scriptedSdk(async function* () {
      yield result('success')
    })
    await run(root, sdk, deploy(repo))
    const again = await run(root, sdk, Effect.all([deploy(repo), stored]))
    expect(again[0]).toEqual({ _tag: 'idle' })
    expect(opened).toHaveLength(1)
    expect(worktreeList(repo)).toEqual([repo, again[1]!.worktree])
  })

  it('a deploy that crashed before its briefing landed finishes when run again', async () => {
    const repo = tempRepo()
    const root = tempRoot()
    const { sdk, opened } = scriptedSdk(async function* () {
      yield result('success')
    })
    // A crash after the row was written and before the worktree existed.
    const branch = BranchName.make('loadout/w1')
    const worktree = await run(root, sdk, Effect.map(Worktrees, (w) => w.pathFor(repo, branch)))
    const sessionId = '00000000-0000-4000-8000-0000000000aa'
    const row = { id, repo, branch, worktree, loadout: bugHunt, sessionId, state: { _tag: 'creating' }, createdAt: 1 } as const
    await run(root, sdk, Effect.flatMap(Store, (s) => s.insertWorkspace(row)))
    const [state, after] = await run(root, sdk, Effect.all([deploy(repo), stored]))
    expect(state).toEqual({ _tag: 'idle' })
    expect(after?.state).toEqual({ _tag: 'idle' })
    expect(worktreeList(repo)).toEqual([repo, worktree])
    expect(opened.map((o) => [o.sessionId, o.cwd])).toEqual([[sessionId, worktree]])
  })

  it('a class that does not parse against the catalog creates nothing', async () => {
    const repo = tempRepo()
    const root = tempRoot()
    const { sdk, opened } = scriptedSdk(async function* () {})
    const bad = { ...bugHunt, primary: { ...bugHunt.primary, model: 'gpt' } } as unknown as Loadout
    const error = await run(root, sdk, Effect.flip(deploy(repo, bad)))
    expect(error).toBeInstanceOf(NotInCatalog)
    expect(await run(root, sdk, stored)).toBeUndefined()
    expect(worktreeList(repo)).toEqual([repo])
    expect(opened).toEqual([])
  })

  it('send after a restart resumes the session by its id', async () => {
    const repo = tempRepo()
    const root = tempRoot()
    const replies: string[] = []
    const { sdk, opened } = scriptedSdk(async function* ({ text }) {
      replies.push(text)
      yield result('success')
    })
    await run(root, sdk, deploy(repo))
    const state = await run(root, sdk, Effect.flatMap(Sessions, (s) => s.send(id, 'And the tests.')))
    expect(state).toEqual({ _tag: 'idle' })
    expect(replies).toEqual(['/pstack:poteto-mode Fix it.', 'And the tests.'])
    expect(opened[1]).toMatchObject({ resume: opened[0]!.sessionId })
    expect(opened[1]!.sessionId).toBeUndefined()
  })

  it('a workspace keeps working after the class it was deployed from is deleted, since it runs its own copy', async () => {
    const repo = tempRepo()
    const root = tempRoot()
    const replies: string[] = []
    const { sdk, opened } = scriptedSdk(async function* ({ text }) {
      replies.push(text)
      yield result('success')
    })
    const mine = Deployment.fields.loadout.make({ ...bugHunt, id: 'my-hunt', name: 'My hunt', source: 'user', primary: { ...bugHunt.primary, model: 'haiku' } } as Loadout)
    await run(root, sdk, Effect.flatMap(Store, (s) => s.saveClass(mine)))
    await run(root, sdk, deploy(repo, mine))
    await run(root, sdk, Effect.flatMap(Store, (s) => s.deleteClass(mine.id)))
    expect((await run(root, sdk, Effect.flatMap(Store, (s) => s.classes()))).map((c) => c.id)).not.toContain('my-hunt')

    const state = await run(root, sdk, Effect.flatMap(Sessions, (s) => s.send(id, 'And the tests.')))
    expect(state).toEqual({ _tag: 'idle' })
    expect(replies).toEqual(['/pstack:poteto-mode Fix it.', 'And the tests.'])
    expect(opened.map((o) => o.model)).toEqual(['haiku', 'haiku'])
    expect((await run(root, sdk, stored))?.loadout).toEqual(mine)
  })

  it('max turns stops the run with max-turns, in the result and in the store', async () => {
    const repo = tempRepo()
    const root = tempRoot()
    const { sdk } = scriptedSdk(async function* () {
      yield result('error_max_turns', 0.05, 3)
    })
    const events: WorkspaceEvent[] = []
    const [state, row] = await run(
      root,
      sdk,
      Effect.flatMap(Sessions, (s) => s.subscribe(id, (e) => events.push(e))).pipe(Effect.andThen(Effect.all([deploy(repo), stored]))),
    )
    expect(state).toEqual({ _tag: 'stopped', reason: 'max-turns' })
    expect(row?.state).toEqual({ _tag: 'stopped', reason: 'max-turns' })
    expect(events.filter((e) => e._tag === 'stopped')).toEqual([{ _tag: 'stopped', reason: 'max-turns' }])
    expect(events.find((e) => e._tag === 'row-appended' && e.row._tag === 'stopped')).toMatchObject({ row: { reason: 'max-turns' } })
  })

  it('max turns stops the run even when the iterator throws with no result first', async () => {
    const repo = tempRepo()
    const root = tempRoot()
    const { sdk } = scriptedSdk(async function* () {
      throw new Error('Claude Code returned an error result: Reached maximum number of turns (3)')
    })
    expect(await run(root, sdk, deploy(repo))).toEqual({ _tag: 'stopped', reason: 'max-turns' })
  })

  it('the time limit interrupts the run and stops it with time', async () => {
    const repo = tempRepo()
    const root = tempRoot()
    const { sdk } = scriptedSdk(async function* ({ interrupted }) {
      await interrupted
      yield result('error_during_execution')
    })
    // 0.002 minutes is 120 ms.
    const state = await run(root, sdk, deploy(repo, withAmmo({ minutes: 0.002 })))
    expect(state).toEqual({ _tag: 'stopped', reason: 'time' })
    expect((await run(root, sdk, stored))?.state).toEqual({ _tag: 'stopped', reason: 'time' })
  })

  it('a caller interrupt stops the run with interrupted', async () => {
    const repo = tempRepo()
    const root = tempRoot()
    const { sdk } = scriptedSdk(async function* ({ interrupted }) {
      yield say('working')
      await interrupted
      yield result('error_during_execution')
    })
    const state = await run(
      root,
      sdk,
      Effect.gen(function* () {
        const sessions = yield* Sessions
        const working = yield* Deferred.make<void>()
        yield* sessions.subscribe(id, (e) => e._tag === 'row-appended' && e.row._tag === 'assistant-text' && Deferred.doneUnsafe(working, Effect.void))
        const fiber = yield* Effect.forkChild(deploy(repo))
        yield* Deferred.await(working)
        yield* sessions.interrupt(id)
        return yield* Fiber.join(fiber)
      }),
    )
    expect(state).toEqual({ _tag: 'stopped', reason: 'interrupted' })
  })

  it('running lists a workspace while its turn runs, and not once it stops', async () => {
    const repo = tempRepo()
    const root = tempRoot()
    const { sdk } = scriptedSdk(async function* ({ interrupted }) {
      yield say('working')
      await interrupted
      yield result('error_during_execution')
    })
    const { during, after } = await run(
      root,
      sdk,
      Effect.gen(function* () {
        const sessions = yield* Sessions
        const working = yield* Deferred.make<void>()
        yield* sessions.subscribe(id, (e) => e._tag === 'row-appended' && e.row._tag === 'assistant-text' && Deferred.doneUnsafe(working, Effect.void))
        const fiber = yield* Effect.forkChild(deploy(repo))
        yield* Deferred.await(working)
        const during = yield* sessions.running()
        yield* sessions.interrupt(id)
        yield* Fiber.join(fiber)
        return { during, after: yield* sessions.running() }
      }),
    )
    expect(during.map((w) => w.id)).toEqual([id])
    expect(after).toEqual([])
  })

  it('a captured interrupted turn records the cost its result carries, and a stop before any response is labelled unpriced', async () => {
    for (const name of ['mid-reply', 'before-response']) {
      const repo = tempRepo()
      const root = tempRoot()
      const turn = interruptedTurns.filter((t) => t.case === name).map((t) => t.message)
      // Up to the last response start, or the init when none started, then the rest once the app interrupts.
      const cut = Math.max(turn.findLastIndex((m) => m.type === 'stream_event'), turn.findIndex((m) => m.type === 'system')) + 1
      const { sdk } = scriptedSdk(async function* ({ interrupted }) {
        yield* turn.slice(0, cut)
        await interrupted
        yield* turn.slice(cut)
      })
      const ammo: WorkspaceEvent[] = []
      const [state, row] = await run(
        root,
        sdk,
        Effect.gen(function* () {
          const sessions = yield* Sessions
          yield* sessions.subscribe(id, (e) => {
            if (e._tag === 'ammo-updated') ammo.push(e)
            if (e._tag === 'state-changed' && e.state === 'running') Effect.runFork(sessions.interrupt(id))
          })
          return yield* Effect.all([deploy(repo), stored])
        }),
      )
      const result = turn.at(-1) as Extract<SDKMessage, { type: 'result' }>
      expect([name, state]).toEqual([name, { _tag: 'stopped', reason: 'interrupted' }])
      expect(row?.costUsd).toBeCloseTo(result.total_cost_usd, 12)
      expect(row?.unpricedStops).toBe(name === 'before-response' ? 1 : 0)
      expect(ammo.at(-1)).toMatchObject({ costUsd: result.total_cost_usd, unpricedStops: name === 'before-response' ? 1 : 0 })
    }
  })

  it('a permission request waits in needs-you until answered', async () => {
    const repo = tempRepo()
    const root = tempRoot()
    const decisions: string[] = []
    const { sdk } = scriptedSdk(async function* ({ options }) {
      const decision = await options.canUseTool!('Bash', { command: 'ls' }, { signal: new AbortController().signal, toolUseID: 'tool-1', requestId: 'req-1' })
      decisions.push(decision?.behavior ?? 'none')
      yield result('success')
    })
    const states: string[] = []
    const state = await run(
      root,
      sdk,
      Effect.gen(function* () {
        const sessions = yield* Sessions
        yield* sessions.subscribe(id, (e) => {
          if (e._tag === 'state-changed') states.push(e.state)
          if (e._tag === 'permission-asked') Effect.runFork(sessions.answerPermission(id, e.requestId, true))
        })
        return yield* deploy(repo)
      }),
    )
    expect(state).toEqual({ _tag: 'idle' })
    expect(decisions).toEqual(['allow'])
    expect(states).toEqual(['running', 'needs-you', 'running', 'idle'])
  })

  it('a turn the session starts itself, after a background subagent finishes, shows running until its result', async () => {
    const repo = tempRepo()
    const root = tempRoot()
    const { sdk } = scriptedSdk(async function* () {
      yield* backgroundTurn
    })
    const states: string[] = []
    const texts: string[] = []
    const [deployed, after] = await run(
      root,
      sdk,
      Effect.gen(function* () {
        const sessions = yield* Sessions
        const woke = yield* Deferred.make<void>()
        yield* sessions.subscribe(id, (e) => {
          if (e._tag === 'state-changed') states.push(e.state)
          if (e._tag === 'state-changed' && states.length === 4) Deferred.doneUnsafe(woke, Effect.void)
          if ((e._tag === 'row-appended' || e._tag === 'row-updated') && e.row._tag === 'assistant-text' && e.row.done) texts.push(e.row.text)
        })
        const deployed = yield* deploy(repo)
        yield* Deferred.await(woke)
        return [deployed, yield* stored] as const
      }),
    )
    expect(backgroundTurn.filter((m) => m.type === 'result')).toHaveLength(2)
    expect(deployed).toEqual({ _tag: 'idle' })
    expect(states).toEqual(['running', 'idle', 'running', 'idle'])
    expect(after?.state).toEqual({ _tag: 'idle' })
    expect(texts).toEqual(['waiting', 'The background agent finished and replied "hello."'])
  })

  it('a subscriber that arrives after the turn sees the state, every row so far, and the latest totals', async () => {
    const repo = tempRepo()
    const root = tempRoot()
    const { sdk } = scriptedSdk(async function* () {
      yield say('done')
      yield result('success')
    })
    const events: WorkspaceEvent[] = []
    await run(
      root,
      sdk,
      Effect.gen(function* () {
        const sessions = yield* Sessions
        yield* deploy(repo)
        yield* sessions.subscribe(id, (e) => events.push(e))
      }),
    )
    expect(events.map((e) => (e._tag === 'row-appended' ? `${e._tag}:${e.row._tag}` : e._tag))).toEqual([
      'state-changed',
      'row-appended:user',
      'row-appended:assistant-text',
      'ammo-updated',
    ])
    expect(events[0]).toEqual({ _tag: 'state-changed', state: 'idle' })
    expect(events.at(-1)).toMatchObject({ _tag: 'ammo-updated', turns: 1 })
  })

  it('on startup, a workspace left running by a dead process is reconciled from what exists', async () => {
    const repo = tempRepo()
    const root = tempRoot()
    const { sdk } = scriptedSdk(async function* () {
      yield result('success')
    })
    await run(root, sdk, deploy(repo))
    // A crash mid-turn leaves the row running and a process file whose pids are dead.
    await run(root, sdk, Effect.flatMap(Store, (s) => s.setState(id, { _tag: 'running' })))
    writeFileSync(join(root, 'run', 'w1.json'), JSON.stringify({ owner: 999999, child: 999998 }))
    expect((await run(root, sdk, stored))?.state).toEqual({ _tag: 'idle' })
    expect(await run(root, sdk, Effect.flatMap(Sessions, (s) => s.send(id, 'Go on.')))).toEqual({ _tag: 'idle' })
  })

  it('on startup, a running workspace whose worktree is gone stops with error', async () => {
    const repo = tempRepo()
    const root = tempRoot()
    const { sdk } = scriptedSdk(async function* () {
      yield result('success')
    })
    const row = await run(root, sdk, Effect.andThen(deploy(repo), stored))
    await run(root, sdk, Effect.flatMap(Store, (s) => s.setState(id, { _tag: 'running' })))
    rmSync(row!.worktree, { recursive: true, force: true })
    git(repo, 'worktree', 'prune')
    expect((await run(root, sdk, stored))?.state).toEqual({ _tag: 'stopped', reason: 'error' })
  })

  it('a workspace whose owner is still alive is left alone', async () => {
    const repo = tempRepo()
    const root = tempRoot()
    const { sdk } = scriptedSdk(async function* () {
      yield result('success')
    })
    await run(root, sdk, deploy(repo))
    await run(root, sdk, Effect.flatMap(Store, (s) => s.setState(id, { _tag: 'running' })))
    // This test runner is alive, standing in for a child that is still finishing a tool.
    writeFileSync(join(root, 'run', 'w1.json'), JSON.stringify({ owner: 999999, child: process.pid }))
    expect((await run(root, sdk, stored))?.state).toEqual({ _tag: 'running' })
  })

  // Six deploys and sends, each send saving a checkpoint through git, so it outlasts the default five seconds.
  it('send continues a workspace stopped for any reason, resuming its session in a new process with the class limits', { timeout: 20_000 }, async () => {
    for (const reason of ['success', 'max-turns', 'max-budget', 'time', 'interrupted', 'error'] as const) {
      const repo = tempRepo()
      const root = tempRoot()
      const sent: string[] = []
      const { sdk, opened } = scriptedSdk(async function* ({ text }) {
        sent.push(text)
        yield result('success')
      })
      const limited = withAmmo({ dollars: 0.5, turns: 8, minutes: 5 })
      await run(root, sdk, deploy(repo, limited))
      await run(root, sdk, Effect.flatMap(Store, (s) => s.setState(id, { _tag: 'stopped', reason })))
      const [state, row] = await run(root, sdk, Effect.all([Effect.flatMap(Sessions, (s) => s.send(id, 'Go on.')), stored]))
      expect([reason, state]).toEqual([reason, { _tag: 'idle' }])
      expect(row?.state).toEqual({ _tag: 'idle' })
      expect(sent).toEqual(['/pstack:poteto-mode Fix it.', 'Go on.'])
      expect(opened[1]).toMatchObject({ resume: opened[0]!.sessionId, maxBudgetUsd: 0.5, maxTurns: 8 })
    }
  })

  it('a workspace stopped by a limit continues in the same app, keeping its chat and adding up its cost', async () => {
    const repo = tempRepo()
    const root = tempRoot()
    // The SDK's running total, which the resumed process carries over from the first, as the live SDK does.
    let total = 0
    const { sdk, opened } = scriptedSdk(async function* ({ text, options }) {
      const spent = text.startsWith('/pstack') ? 0.6 : 0.2
      total = (options.resume === undefined ? 0 : total) + spent
      yield say(`reply to ${text}`)
      yield spentResult(text.startsWith('/pstack') ? 'error_max_budget_usd' : 'success', { total, spent, turns: 2 })
    })
    const events: WorkspaceEvent[] = []
    const [first, second, row, replayed] = await run(
      root,
      sdk,
      Effect.gen(function* () {
        const sessions = yield* Sessions
        yield* sessions.subscribe(id, (e) => events.push(e))
        const first = yield* deploy(repo, withAmmo({ dollars: 0.5 }))
        const second = yield* sessions.send(id, 'Go on.')
        const replayed: WorkspaceEvent[] = []
        yield* sessions.subscribe(id, (e) => replayed.push(e))
        return [first, second, yield* stored, replayed] as const
      }),
    )
    expect(first).toEqual({ _tag: 'stopped', reason: 'max-budget' })
    expect(second).toEqual({ _tag: 'idle' })
    expect(opened).toHaveLength(2)
    // The store holds the lifetime: 0.6 then 0.2, though the second process reported a running total of 0.8.
    expect(row).toMatchObject({ costUsd: 0.8, turns: 4 })
    const ammo = events.flatMap((e) => (e._tag === 'ammo-updated' ? [[e.costUsd, e.turns, e.totalCostUsd, e.totalTurns]] : []))
    // Each process opens with an empty allowance, which then counts that process's spend against the limit.
    expect(ammo).toEqual([
      [0, 0, 0, 0],
      [0.6, 2, 0.6, 2],
      [0, 0, 0.6, 2],
      [0.2, 2, 0.8, 4],
    ])
    // A subscriber that arrives after the continue sees both turns' rows, the stop between them, and the latest ammo.
    const rows = replayed.flatMap((e) => (e._tag === 'row-appended' ? [e.row._tag === 'user' ? `user:${e.row.text}` : e.row._tag] : []))
    expect(rows).toEqual(['user:/pstack:poteto-mode Fix it.', 'assistant-text', 'stopped', 'user:Go on.', 'assistant-text'])
    expect(replayed.at(-1)).toMatchObject({ _tag: 'ammo-updated', costUsd: 0.2, totalCostUsd: 0.8 })
  })

  it('the meters count a turn while it runs, and its result settles them', async () => {
    const repo = tempRepo()
    const root = tempRoot()
    const start = (uuid: string) =>
      msg({ type: 'stream_event', uuid, session_id: 's', parent_tool_use_id: null, event: { type: 'message_start', message: {} } })
    const pause = () => new Promise((r) => setTimeout(r, 60))
    let total = 0
    const { sdk } = scriptedSdk(
      async function* () {
        yield start('m1')
        total = 0.03
        await pause()
        yield start('m2')
        total = 0.05
        await pause()
        yield spentResult('success', { total: 0.05, spent: 0.05, turns: 2 })
      },
      () => total,
    )
    const events: WorkspaceEvent[] = []
    await run(
      root,
      sdk,
      Effect.flatMap(Sessions, (s) => s.subscribe(id, (e) => events.push(e))).pipe(Effect.andThen(deploy(repo))),
      10,
    )
    const ammo = events.flatMap((e) => (e._tag === 'ammo-updated' ? [e] : []))
    const seen = ammo.map((e) => [e.costUsd, e.turns, e.totalCostUsd, e.totalTurns])
    expect(seen).toContainEqual([0.03, 1, 0.03, 1])
    expect(seen).toContainEqual([0.05, 2, 0.05, 2])
    expect(seen.at(-1)).toEqual([0.05, 2, 0.05, 2])
    expect(ammo.at(-2)!.elapsedMs).toBeGreaterThan(0)
  })

  it('a resumed process counts its live spend from the total its session carried in', async () => {
    const repo = tempRepo()
    const root = tempRoot()
    let total = 0
    const { sdk } = scriptedSdk(
      async function* ({ options }) {
        if (options.resume === undefined) {
          total = 0.6
          yield spentResult('error_max_budget_usd', { total, spent: 0.6, turns: 2 })
          return
        }
        await new Promise((r) => setTimeout(r, 40))
        total = 0.7
        await new Promise((r) => setTimeout(r, 60))
        yield spentResult('success', { total, spent: 0.1, turns: 1 })
      },
      () => total,
    )
    const events: WorkspaceEvent[] = []
    await run(
      root,
      sdk,
      Effect.gen(function* () {
        const sessions = yield* Sessions
        yield* sessions.subscribe(id, (e) => events.push(e))
        yield* deploy(repo, withAmmo({ dollars: 0.5 }))
        yield* sessions.send(id, 'Go on.')
      }),
      10,
    )
    const cents = (n: number) => Math.round(n * 100)
    const ammo = events.flatMap((e) => (e._tag === 'ammo-updated' ? [[cents(e.costUsd), cents(e.totalCostUsd)]] : []))
    // Before the result, the second process shows what it spent on top of the 60 cents it carried in, never the 70 total.
    expect(ammo.slice(0, -1)).toContainEqual([10, 70])
    expect(ammo.every(([cost]) => cost! <= 60)).toBe(true)
    expect(ammo.at(-1)).toEqual([10, 70])
  })

  it('a continued workspace gets the time limit afresh', async () => {
    const repo = tempRepo()
    const root = tempRoot()
    const { sdk } = scriptedSdk(async function* ({ text, interrupted }) {
      if (text.startsWith('/pstack')) {
        await interrupted
        yield result('error_during_execution')
        return
      }
      // Under the 180 ms limit alone, over it once added to the first process's time.
      await new Promise((r) => setTimeout(r, 120))
      yield result('success')
    })
    const limited = withAmmo({ minutes: 0.003 })
    expect(await run(root, sdk, deploy(repo, limited))).toEqual({ _tag: 'stopped', reason: 'time' })
    expect(await run(root, sdk, Effect.flatMap(Sessions, (s) => s.send(id, 'Go on.')))).toEqual({ _tag: 'idle' })
  })

  it('a subscriber to a stopped workspace after a restart gets its stop reason, its chat, and stored totals with a whole allowance', async () => {
    const repo = tempRepo()
    const root = tempRoot()
    const { sdk } = scriptedSdk(async function* () {
      yield spentResult('error_max_turns', { total: 0.3, spent: 0.3, turns: 9 })
    })
    await run(root, sdk, deploy(repo))
    const events: WorkspaceEvent[] = []
    await run(root, sdk, Effect.flatMap(Sessions, (s) => s.subscribe(id, (e) => events.push(e))))
    expect(events).toEqual([
      { _tag: 'state-changed', state: 'stopped' },
      { _tag: 'stopped', reason: 'max-turns' },
      { _tag: 'row-appended', row: { _tag: 'user', id: expect.any(String), text: '/pstack:poteto-mode Fix it.', checkpoint: false } },
      { _tag: 'row-appended', row: { _tag: 'stopped', id: expect.any(String), reason: 'max-turns' } },
      { _tag: 'ammo-updated', costUsd: 0, turns: 0, elapsedMs: 0, totalCostUsd: 0.3, totalTurns: 9, unpricedStops: 0 },
    ])
  })

  it('the chat survives a restart, with streamed text as it finished, and a send after it adds to the end', async () => {
    const repo = tempRepo()
    const root = tempRoot()
    const stream = (uuid: string, event: object) => msg({ type: 'stream_event', uuid, session_id: 's', parent_tool_use_id: null, event })
    const { sdk } = scriptedSdk(async function* ({ text }) {
      yield stream(`s1-${text}`, { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } })
      yield stream(`s2-${text}`, { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'reply to ' } })
      yield stream(`s3-${text}`, { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } })
      yield say(`reply to ${text}`)
      yield result('success')
    })
    await run(root, sdk, deploy(repo))
    const events: WorkspaceEvent[] = []
    await run(
      root,
      sdk,
      Effect.gen(function* () {
        const sessions = yield* Sessions
        yield* sessions.send(id, 'Go on.')
        yield* sessions.subscribe(id, (e) => events.push(e))
      }),
    )
    const rows = events.flatMap((e) => (e._tag === 'row-appended' ? [e.row] : []))
    expect(rows.map((r) => (r._tag === 'user' || r._tag === 'assistant-text' ? `${r._tag}:${r.text}` : r._tag))).toEqual([
      'user:/pstack:poteto-mode Fix it.',
      'assistant-text:reply to /pstack:poteto-mode Fix it.',
      'user:Go on.',
      'assistant-text:reply to Go on.',
    ])
    expect(rows.every((r) => r._tag !== 'assistant-text' || r.done)).toBe(true)
  })

  it('send on a stopped workspace whose briefing never landed points back at deploy', async () => {
    const repo = tempRepo()
    const root = tempRoot()
    const { sdk, transcripts, opened } = scriptedSdk(async function* () {
      yield result('error_during_execution')
    })
    const row = await run(root, sdk, Effect.andThen(deploy(repo), stored))
    expect(row?.state).toEqual({ _tag: 'stopped', reason: 'error' })
    transcripts.delete(row!.sessionId)
    const error = await run(root, sdk, Effect.flip(Effect.flatMap(Sessions, (s) => s.send(id, 'more'))))
    expect(error).toBeInstanceOf(DeployUnfinished)
    expect(opened).toHaveLength(1)
  })

  it('send before the briefing landed points back at deploy', async () => {
    const repo = tempRepo()
    const root = tempRoot()
    const { sdk, transcripts } = scriptedSdk(async function* () {
      yield result('success')
    })
    const row = await run(root, sdk, Effect.andThen(deploy(repo), stored))
    transcripts.delete(row!.sessionId)
    const error = await run(root, sdk, Effect.flip(Effect.flatMap(Sessions, (s) => s.send(id, 'more'))))
    expect(error).toBeInstanceOf(DeployUnfinished)
  })

  it('a briefing that opens with a slash command lands after the operator-only message, in its own turn', async () => {
    const repo = tempRepo()
    const root = tempRoot()
    const { sdk, prompts } = scriptedSdk(async function* () {
      yield result('success')
    })
    const briefing = '/show-me the auth flow'
    const row = await run(root, sdk, Effect.andThen(Effect.flatMap(Sessions, (s) => s.deploy({ id, deployment: { ...deployment(repo), briefing } })), stored))
    expect(row?.state).toEqual({ _tag: 'idle' })
    expect(prompts(row!.sessionId)).toEqual([operatorOnly('poteto-mode'), briefing])
  })

  it('a process lost after the operator-only message points send back at deploy, which sends only the briefing', async () => {
    const repo = tempRepo()
    const root = tempRoot()
    let turns = 0
    const { sdk, prompts } = scriptedSdk(async function* () {
      // The first process dies in its first turn, after the operator-only message landed.
      yield result(turns++ === 0 ? 'error_during_execution' : 'success')
    })
    const briefing = '/show-me the auth flow'
    const deploySlash = Effect.flatMap(Sessions, (s) => s.deploy({ id, deployment: { ...deployment(repo), briefing } }))
    const lost = await run(root, sdk, Effect.andThen(deploySlash, stored))
    expect(lost?.state).toEqual({ _tag: 'stopped', reason: 'error' })
    expect(prompts(lost!.sessionId)).toEqual([operatorOnly('poteto-mode')])
    const error = await run(root, sdk, Effect.flip(Effect.flatMap(Sessions, (s) => s.send(id, 'more'))))
    expect(error).toBeInstanceOf(DeployUnfinished)
    const resumed = await run(root, sdk, Effect.andThen(deploySlash, stored))
    expect(resumed?.state).toEqual({ _tag: 'idle' })
    expect(prompts(lost!.sessionId)).toEqual([operatorOnly('poteto-mode'), briefing])
  })

  it('archive refuses a dirty worktree unless confirmed, then archives', async () => {
    const repo = tempRepo()
    const root = tempRoot()
    const { sdk } = scriptedSdk(async function* () {
      yield result('success')
    })
    const row = await run(root, sdk, Effect.andThen(deploy(repo), stored))
    writeFileSync(join(row!.worktree, 'README.md'), 'edited\n')
    const archive = (confirmDirty: boolean) => Effect.flatMap(Sessions, (s) => s.archive(id, { confirmDirty }))
    expect(await run(root, sdk, Effect.flip(archive(false)))).toBeInstanceOf(DirtyWorktree)
    expect((await run(root, sdk, stored))?.state).toEqual({ _tag: 'idle' })
    await run(root, sdk, archive(true))
    expect((await run(root, sdk, stored))?.state).toEqual({ _tag: 'archived' })
    expect(worktreeList(repo)).toEqual([repo])
    await run(root, sdk, archive(false))
  })
})

describe('Sessions checkpoints', () => {
  /** Claude, as far as these tests need: `write <file>` makes the file in the worktree, and every message gets a reply. */
  const editing = (hold?: Promise<void>) =>
    scriptedSdk(async function* ({ text, options }) {
      const file = /^write (\S+)/.exec(text)?.[1]
      if (file !== undefined) writeFileSync(join(options.cwd!, file), `${file}\n`)
      if (text === 'hold') await hold
      yield say(`reply to ${text}`)
      yield result('success')
    })
  const sessions = Sessions
  const send = (text: string, workspace = id) => Effect.flatMap(sessions, (s) => s.send(workspace, text))
  const rows = (workspace = id) => Effect.flatMap(Store, (s) => s.chatRows(workspace))
  const label = (r: ChatRow) => (r._tag === 'user' ? `you:${r.text}` : r._tag === 'assistant-text' ? r.text : r._tag)
  /** The id of the chat's user row with this text. */
  const rowOf = (text: string, workspace = id) =>
    Effect.map(rows(workspace), (all) => all.find((r) => r._tag === 'user' && r.text === text)!.id)
  const rollback = (text: string) => Effect.flatMap(rowOf(text), (rowId) => Effect.flatMap(sessions, (s) => s.rollback(id, rowId)))
  const undo = Effect.flatMap(sessions, (s) => s.undoRollback(id))
  const files = (worktree: string) => ['a.txt', 'b.txt', 'c.txt'].filter((f) => existsSync(join(worktree, f)))
  const briefing = 'you:/pstack:poteto-mode Fix it.'

  it('a send saves a checkpoint first and sends the prompt under the uuid its row is named for; the briefing has none', async () => {
    const repo = tempRepo()
    const root = tempRoot()
    const { sdk, transcripts } = editing()
    const [chat, row] = await run(root, sdk, Effect.gen(function* () {
      yield* deploy(repo)
      yield* send('write a.txt')
      return [yield* rows(), yield* stored] as const
    }))
    const [first, , sent] = chat
    expect(first).toMatchObject({ _tag: 'user', checkpoint: false })
    expect(sent).toMatchObject({ _tag: 'user', text: 'write a.txt', checkpoint: true })
    const uuid = sent!.id.slice('user:'.length)
    expect(transcripts.get(row!.sessionId)!.map((e) => e.uuid)).toContain(uuid)
    // The checkpoint holds the worktree before the message wrote a.txt.
    const snapshot = git(repo, 'rev-parse', `refs/loadout/checkpoints/w1/${uuid}`).trim()
    expect(git(repo, 'ls-tree', '--name-only', snapshot)).toBe('README.md\n')
  })

  it('a send still goes when git cannot save a checkpoint, as with an unmerged index, and its message has none', async () => {
    const repo = tempRepo()
    const root = tempRoot()
    const { sdk } = editing()
    const worktree = (await run(root, sdk, Effect.andThen(deploy(repo), stored)))!.worktree
    const commit = (m: string) => git(worktree, '-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qam', m)
    git(worktree, 'checkout', '-qb', 'side')
    writeFileSync(join(worktree, 'README.md'), 'side\n')
    commit('side')
    git(worktree, 'checkout', '-q', 'loadout/w1')
    writeFileSync(join(worktree, 'README.md'), 'mine\n')
    commit('mine')
    expect(() => git(worktree, 'merge', '-q', 'side')).toThrow()
    const [state, chat] = await run(root, sdk, Effect.all([send('Fix the conflict.'), rows()]))
    expect(state).toEqual({ _tag: 'idle' })
    expect(chat.at(-2)).toMatchObject({ _tag: 'user', text: 'Fix the conflict.', checkpoint: false })
  })

  it('rollback restores the files, drops the message and what followed, resumes the next process before it, and can be undone until a send', async () => {
    const repo = tempRepo()
    const root = tempRoot()
    const { sdk, opened, prompts } = editing()
    const events: WorkspaceEvent[] = []
    const out = await run(root, sdk, Effect.gen(function* () {
      yield* (yield* sessions).subscribe(id, (e) => events.push(e))
      yield* deploy(repo)
      yield* send('write a.txt')
      yield* send('write b.txt')
      const w = (yield* stored)!
      events.splice(0)
      yield* rollback('write b.txt')
      const rolled = { files: files(w.worktree), rows: (yield* rows()).map(label), resumeAt: (yield* stored)!.resumeAt, events: events.splice(0) }
      yield* send('what is in the worktree?')
      const after = { resumeAt: (yield* stored)!.resumeAt, events: events.filter((e) => e._tag === 'undo-changed'), undo: yield* Effect.flip(undo) }
      return { w, rolled, after }
    }))
    expect(out.rolled.files).toEqual(['a.txt'])
    expect(out.rolled.rows).toEqual([briefing, 'reply to /pstack:poteto-mode Fix it.', 'you:write a.txt', 'reply to write a.txt'])
    expect(out.rolled.events).toEqual([
      { _tag: 'state-changed', state: 'idle' },
      { _tag: 'chat-reset', rows: expect.any(Array) },
      { _tag: 'undo-changed', undoable: true },
    ])
    // The next process resumes at the reply before the rolled-back message, so the transcript forgets b.txt.
    expect(out.rolled.resumeAt).not.toBeNull()
    expect(opened.at(-1)).toMatchObject({ resume: out.w.sessionId, resumeSessionAt: out.rolled.resumeAt })
    expect(prompts(out.w.sessionId)).toEqual(['/pstack:poteto-mode Fix it.', 'write a.txt', 'what is in the worktree?'])
    expect(out.after.resumeAt).toBeNull()
    expect(out.after.events).toEqual([{ _tag: 'undo-changed', undoable: false }])
    expect(out.after.undo).toBeInstanceOf(NothingToUndo)
  })

  it('undo puts back the files, the chat, and the plain resume, and a subscriber sees the undo offered until then', async () => {
    const repo = tempRepo()
    const root = tempRoot()
    const { sdk, opened, prompts } = editing()
    const out = await run(root, sdk, Effect.gen(function* () {
      yield* deploy(repo)
      yield* send('write a.txt')
      const w = (yield* stored)!
      const before = yield* rows()
      yield* rollback('write a.txt')
      const offered: WorkspaceEvent[] = []
      yield* (yield* sessions).subscribe(id, (e) => offered.push(e))
      const rolledFiles = files(w.worktree)
      yield* undo
      const undone = { files: files(w.worktree), rows: yield* rows(), resumeAt: (yield* stored)!.resumeAt, offered }
      yield* send('and then?')
      return { w, before, rolledFiles, undone }
    }))
    expect(out.rolledFiles).toEqual([])
    expect(out.undone.files).toEqual(['a.txt'])
    expect(out.undone.rows).toEqual(out.before)
    expect(out.undone.resumeAt).toBeNull()
    expect(out.undone.offered.filter((e) => e._tag === 'undo-changed')).toEqual([
      { _tag: 'undo-changed', undoable: true },
      { _tag: 'undo-changed', undoable: false },
    ])
    expect(opened.at(-1)!.resumeSessionAt).toBeUndefined()
    expect(prompts(out.w.sessionId)).toEqual(['/pstack:poteto-mode Fix it.', 'write a.txt', 'and then?'])
  })

  it('a second rollback to an earlier message after a send goes back past both', async () => {
    const repo = tempRepo()
    const root = tempRoot()
    const { sdk, prompts } = editing()
    const out = await run(root, sdk, Effect.gen(function* () {
      yield* deploy(repo)
      yield* send('write a.txt')
      yield* send('write b.txt')
      yield* rollback('write b.txt')
      yield* send('write c.txt')
      yield* rollback('write a.txt')
      const w = (yield* stored)!
      const rolled = { files: files(w.worktree), rows: (yield* rows()).map(label) }
      yield* send('start over')
      return { w, rolled }
    }))
    expect(out.rolled).toEqual({ files: [], rows: [briefing, 'reply to /pstack:poteto-mode Fix it.'] })
    expect(prompts(out.w.sessionId)).toEqual(['/pstack:poteto-mode Fix it.', 'start over'])
  })

  it('a send made while a rollback is under way waits for it, and resumes before the rolled-back message', async () => {
    const repo = tempRepo()
    const root = tempRoot()
    const { sdk, opened, prompts } = editing()
    const out = await run(root, sdk, Effect.gen(function* () {
      yield* deploy(repo)
      yield* send('write a.txt')
      yield* send('write b.txt')
      const rolling = yield* Effect.forkChild(rollback('write b.txt'))
      yield* Effect.yieldNow
      yield* send('what now?')
      yield* Fiber.join(rolling)
      const w = (yield* stored)!
      return { w, files: files(w.worktree), rows: (yield* rows()).map(label) }
    }))
    expect(out.files).toEqual(['a.txt'])
    expect(out.rows).toEqual([briefing, 'reply to /pstack:poteto-mode Fix it.', 'you:write a.txt', 'reply to write a.txt', 'you:what now?', 'reply to what now?'])
    expect(opened.at(-1)!.resumeSessionAt).toEqual(expect.any(String))
    expect(prompts(out.w.sessionId)).toEqual(['/pstack:poteto-mode Fix it.', 'write a.txt', 'what now?'])
  })

  it('rollback is refused while a turn runs, and for a message with no checkpoint', async () => {
    const repo = tempRepo()
    const root = tempRoot()
    let release!: () => void
    const { sdk } = editing(new Promise<void>((resolve) => (release = resolve)))
    const [refused, briefed] = await run(root, sdk, Effect.gen(function* () {
      yield* deploy(repo)
      yield* send('write a.txt')
      const running = yield* Deferred.make<void>()
      yield* (yield* sessions).subscribe(id, (e) => e._tag === 'state-changed' && e.state === 'running' && Deferred.doneUnsafe(running, Effect.void))
      const fiber = yield* Effect.forkChild(send('hold'))
      yield* Deferred.await(running)
      const refused = yield* Effect.flip(rollback('write a.txt'))
      release()
      yield* Fiber.join(fiber)
      const briefed = yield* Effect.flip(rollback('/pstack:poteto-mode Fix it.'))
      return [refused, briefed] as const
    }))
    expect(refused).toBeInstanceOf(IllegalTransition)
    expect(refused).toMatchObject({ from: 'running', event: 'rewound' })
    expect(briefed).toBeInstanceOf(NoCheckpoint)
  })

  it("fork starts a new workspace from the checkpoint, with the chat and transcript before the message and the checkpoints under the fork's uuids", async () => {
    const repo = tempRepo()
    const root = tempRoot()
    const { sdk, opened, prompts } = editing()
    const w2 = WorkspaceId.make('w2')
    const out = await run(root, sdk, Effect.gen(function* () {
      const s = yield* sessions
      const store = yield* Store
      yield* deploy(repo)
      yield* send('write a.txt')
      yield* send('write b.txt')
      const source = (yield* stored)!
      const sourceRows = yield* rows()
      yield* s.fork(id, yield* rowOf('write b.txt'), w2)
      yield* s.fork(id, yield* rowOf('write b.txt'), w2)
      const fork = (yield* store.workspace(w2))!
      const forked = { rows: yield* rows(w2), checkpoints: yield* store.checkpoints(w2), files: files(fork.worktree) }
      const sourceAfter = { rows: yield* rows(), files: files(source.worktree) }
      yield* send('what did I ask for?', w2)
      const sent = opened.at(-1)!
      // The copied checkpoint works in the fork: rolling back its first message removes a.txt there.
      yield* s.rollback(w2, yield* rowOf('write a.txt', w2))
      return { source, sourceRows, fork, forked, sourceAfter, sent, filesAfterRollback: files(fork.worktree), forkResumeAt: (yield* store.workspace(w2))!.resumeAt }
    }))
    expect(out.fork).toMatchObject({ state: { _tag: 'idle' }, branch: 'loadout/w2', repo, resumeAt: null, loadout: out.source.loadout })
    expect(out.fork.sessionId).not.toBe(out.source.sessionId)
    expect(worktreeList(repo)).toEqual([repo, out.source.worktree, out.fork.worktree])
    expect(git(out.fork.worktree, 'branch', '--show-current').trim()).toBe('loadout/w2')
    expect(out.forked.files).toEqual(['a.txt'])
    expect(out.forked.rows).toEqual(out.sourceRows.slice(0, 4))
    // One checkpoint, the a.txt message's, under its prompt's uuid in the fork's transcript.
    const sourceUuid = out.sourceRows[2]!.id.slice('user:'.length)
    expect(out.forked.checkpoints).toHaveLength(1)
    expect(out.forked.checkpoints[0]!.rowId).toBe(out.sourceRows[2]!.id)
    expect(out.forked.checkpoints[0]!.promptUuid).not.toBe(sourceUuid)
    expect(out.sourceAfter).toEqual({ rows: out.sourceRows, files: ['a.txt', 'b.txt'] })
    expect(out.sent).toMatchObject({ resume: out.fork.sessionId, cwd: out.fork.worktree })
    expect(out.sent.resumeSessionAt).toBeUndefined()
    expect(prompts(out.fork.sessionId).slice(0, 3)).toEqual(['/pstack:poteto-mode Fix it.', 'write a.txt', 'what did I ask for?'])
    expect(prompts(out.source.sessionId)).toEqual(['/pstack:poteto-mode Fix it.', 'write a.txt', 'write b.txt'])
    expect(out.filesAfterRollback).toEqual([])
    expect(out.forkResumeAt).not.toBeNull()
  })
})

