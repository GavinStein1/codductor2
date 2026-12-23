import {
  forkSession,
  getSessionMessages,
  query,
  type CanUseTool,
  type Options,
  type SDKMessage,
  type SDKResultMessage,
  type SDKUserMessage,
} from '@anthropic-ai/claude-agent-sdk'
import { fitBuiltin } from '@loadout/core/builtins'
import { compile, operatorOnly, operatorOnlyNote } from '@loadout/core/compile'
import {
  ChatRow,
  PermissionRequestId,
  RowId,
  type StopReason,
  type WorkspaceEvent,
  type WorkspaceId,
} from '@loadout/core/ipc'
import { BranchName, operatorSkills, parseLoadout, type Deployment, type LoadoutError } from '@loadout/core/schema'
import { Context, Deferred, Effect, Fiber, Layer, Result, Schema, Scope, Semaphore, Stream } from 'effect'
import { spawn } from 'node:child_process'
import { randomUUID, type UUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { Catalog, type CatalogUnavailable, type ClaudeBinary } from './catalog.js'
import { IllegalTransition, transition, type SessionEvent, type SessionState } from './machine.js'

/** The machine's verdict as an Effect, for the shell. */
const step = (state: SessionState, event: SessionEvent) => Effect.fromResult(transition(state, event))
import { awaitsResponse, CombatRecord, observe } from './record.js'
import { Store, writeAtomic, type Checkpoint, type Rewind, type Workspace, type WorkspaceSummary } from './store.js'
import { Worktrees, type DirtyWorktree, type GitError } from './worktrees.js'

// SDK messages to chat events. Pure.

export type Rows = ReadonlyMap<RowId, ChatRow>

const appended = (row: ChatRow): WorkspaceEvent => ({ _tag: 'row-appended', row })
const updated = (row: ChatRow): WorkspaceEvent => ({ _tag: 'row-updated', row })
const taskRowId = (taskId: string) => RowId.make(`task:${taskId}`)

/** Appends the task's row, or updates it when it is already shown. */
function secondary(rows: Rows, taskId: string, change: { description?: string; done?: boolean }): WorkspaceEvent {
  const known = rows.get(taskRowId(taskId))
  const base = known?._tag === 'secondary' ? known : { _tag: 'secondary' as const, id: taskRowId(taskId), taskId, description: '', done: false }
  const row = { ...base, ...change }
  return known === undefined ? appended(row) : updated(row)
}

/**
 * Seen at runtime (spike runs E1 and F, and the PR2 capture) but not in the SDK's types. It carries no task id
 * and reports what the lead is doing ("Reading calc.py"), so only a summary that names a task becomes a row.
 */
const TaskSummary = Schema.Struct({
  subtype: Schema.Literal('task_summary'),
  task_id: Schema.optionalKey(Schema.String),
  detail: Schema.NullOr(Schema.String),
})

type TextRow = Extract<ChatRow, { _tag: 'assistant-text' }>

/** Text rows still streaming, oldest first. Claude streams one block at a time, so there is at most one in practice. */
const openText = (rows: Rows): TextRow[] => [...rows.values()].filter((r): r is TextRow => r._tag === 'assistant-text' && !r.done)

/**
 * The chat events one SDK message causes. `rows` are the rows shown so far, so a later message can update one.
 *
 * A text block streams as `stream_event`s: its start appends an empty row and each delta grows it. The whole
 * block then arrives as an `assistant` message, before the block's stop event, and finishes the oldest open row.
 */
export function messageEvents(rows: Rows, message: SDKMessage): ReadonlyArray<WorkspaceEvent> {
  switch (message.type) {
    case 'stream_event': {
      if (message.parent_tool_use_id !== null) return []
      const event = message.event
      if (event.type === 'content_block_start' && event.content_block.type === 'text')
        return [appended({ _tag: 'assistant-text', id: RowId.make(`stream:${message.uuid}`), text: '', done: false })]
      if (event.type === 'content_block_delta' && event.delta.type === 'text_delta') {
        const row = openText(rows).at(-1)
        return row === undefined ? [] : [updated({ ...row, text: row.text + event.delta.text })]
      }
      return []
    }
    case 'assistant': {
      // A subagent's own messages carry its parent tool id. The chat shows the subagent as its task row instead.
      if (message.parent_tool_use_id !== null) return []
      const streaming = openText(rows)
      return message.message.content.flatMap((block, i): WorkspaceEvent[] => {
        if (block.type === 'text') {
          const row = streaming.shift()
          if (row !== undefined) return [updated({ ...row, text: block.text, done: true })]
          return block.text.trim() === '' ? [] : [appended({ _tag: 'assistant-text', id: RowId.make(`${message.uuid}:${i}`), text: block.text, done: true })]
        }
        if (block.type === 'tool_use')
          return [appended({ _tag: 'tool', id: RowId.make(block.id), name: block.name, input: block.input, done: false })]
        return []
      })
    }
    case 'user': {
      if (message.parent_tool_use_id !== null || typeof message.message.content === 'string') return []
      return message.message.content.flatMap((block): WorkspaceEvent[] => {
        if (block.type !== 'tool_result') return []
        const row = rows.get(RowId.make(block.tool_use_id))
        return row?._tag === 'tool' ? [updated({ ...row, done: true })] : []
      })
    }
    case 'system':
      switch (message.subtype) {
        case 'task_started':
          return [secondary(rows, message.task_id, { description: message.description, done: false })]
        case 'task_progress':
          return [secondary(rows, message.task_id, { description: message.summary ?? message.description })]
        case 'task_updated': {
          const { status, description } = message.patch
          const done = status === 'completed' || status === 'failed' || status === 'killed'
          return [secondary(rows, message.task_id, { ...(description === undefined ? {} : { description }), ...(done ? { done } : {}) })]
        }
        case 'task_notification':
          return [secondary(rows, message.task_id, { done: true })]
        default: {
          const summary = Schema.decodeUnknownResult(TaskSummary)(message)
          if (Result.isFailure(summary) || summary.success.task_id === undefined || summary.success.detail === null) return []
          return [secondary(rows, summary.success.task_id, { description: summary.success.detail })]
        }
      }
    case 'result':
      // A turn cut off mid-block never sends the whole block.
      return openText(rows).map((row) => updated({ ...row, done: true }))
    default:
      return []
  }
}

// How a turn ended, as a machine event. Pure.

/** A stop the app asked for. It names the reason, whatever the SDK reports after the interrupt. */
export type RequestedStop = 'time' | 'interrupted' | null

export type TurnOutcome =
  | { readonly _tag: 'result'; readonly subtype: SDKResultMessage['subtype'] }
  /** The SDK iterator threw. It does so after `error_max_turns` and `error_max_budget_usd`, so the text is evidence too. */
  | { readonly _tag: 'thrown'; readonly message: string }
  /** The process ended with no result. */
  | { readonly _tag: 'ended' }

const stopped = (reason: StopReason): SessionEvent => ({ _tag: 'stopped', reason })

export function turnEvent(outcome: TurnOutcome, requested: RequestedStop): SessionEvent {
  if (requested !== null) return stopped(requested)
  switch (outcome._tag) {
    case 'result':
      if (outcome.subtype === 'success') return { _tag: 'turn-finished' }
      if (outcome.subtype === 'error_max_turns') return stopped('max-turns')
      if (outcome.subtype === 'error_max_budget_usd') return stopped('max-budget')
      return stopped('error')
    case 'thrown':
      if (/maximum number of turns/i.test(outcome.message)) return stopped('max-turns')
      if (/maximum budget/i.test(outcome.message)) return stopped('max-budget')
      return stopped('error')
    case 'ended':
      return stopped('error')
  }
}

// The effectful shell.

export class WorkspaceNotFound extends Schema.TaggedError<WorkspaceNotFound>()('WorkspaceNotFound', { id: Schema.String }) {}
/** The deploy that made this workspace never delivered its briefing. Run deploy again with the same id. */
export class DeployUnfinished extends Schema.TaggedError<DeployUnfinished>()('DeployUnfinished', { id: Schema.String }) {}
/** Another process owns this workspace's session. */
export class OwnedElsewhere extends Schema.TaggedError<OwnedElsewhere>()('OwnedElsewhere', { id: Schema.String }) {}
/** The row is not a message in the workspace's chat with a checkpoint saved for it. */
export class NoCheckpoint extends Schema.TaggedError<NoCheckpoint>()('NoCheckpoint', { id: Schema.String, rowId: Schema.String }) {}
/** The workspace has no rollback to undo: none happened, it was undone, or a send since discarded it. */
export class NothingToUndo extends Schema.TaggedError<NothingToUndo>()('NothingToUndo', { id: Schema.String }) {}

export type DeployInput = { readonly id: WorkspaceId; readonly deployment: Deployment }
export type DeployError = LoadoutError | CatalogUnavailable | GitError | IllegalTransition | OwnedElsewhere
export type SendError = WorkspaceNotFound | DeployUnfinished | IllegalTransition | OwnedElsewhere

/** What the shell needs from the SDK. `query()` satisfies it, and so does a scripted fake. */
export type SdkSession = AsyncIterable<SDKMessage> & {
  interrupt(): Promise<unknown>
  close(): void
  /**
   * The SDK's running total, read mid-turn: the same figure the next result's `total_cost_usd` reports, rising after each
   * response. A resumed process starts it from the total its transcript carried in (`scripts/sdk-probe.mjs --scenario live-usage`).
   */
  runningCostUsd(): Promise<number>
}
export type Sdk = {
  readonly query: (params: { prompt: AsyncIterable<SDKUserMessage>; options: Options }) => SdkSession
  /**
   * The user's own messages in the session's transcript, in order, as Claude Code stored them: the evidence of which
   * messages landed. Empty when there is no transcript.
   */
  readonly prompts: (sessionId: string, cwd: string) => Promise<ReadonlyArray<string>>
  /** The uuid of the transcript entry just before the prompt with this uuid, or null when the prompt is not in it. */
  readonly before: (sessionId: string, cwd: string, promptUuid: string) => Promise<string | null>
  /**
   * Copies the transcript up to and including `upTo`, or all of it when null, into a new session. `uuids` maps each
   * copied entry's uuid to its uuid in the copy, and is empty when the two cannot be matched up.
   */
  readonly fork: (sessionId: string, cwd: string, upTo: string | null) => Promise<{ sessionId: string; uuids: ReadonlyMap<string, string> }>
}

/** A user message's text, or null for one that carries a tool result rather than something the user sent. */
function promptText(content: unknown): string | null {
  if (typeof content === 'string') return content
  if (!Array.isArray(content) || content.some((b) => b?.type !== 'text')) return null
  return content.map((b: { text: string }) => b.text).join('')
}

/** Every entry of the transcript's current branch, system ones included. */
const chain = async (sessionId: string, cwd: string) => (await getSessionMessages(sessionId, { dir: cwd, includeSystemMessages: true })).map((m) => m.uuid)

const liveSdk: Sdk = {
  query: (params) => {
    const session = query(params)
    return Object.assign(session, {
      runningCostUsd: () =>
        session.usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET({ skipBehaviors: true }).then((u) => u.session.total_cost_usd),
    })
  },
  prompts: async (sessionId, cwd) =>
    (await getSessionMessages(sessionId, { dir: cwd })).flatMap((m) => {
      const text = m.type === 'user' && m.parent_tool_use_id === null ? promptText((m.message as { content?: unknown }).content) : null
      return text === null ? [] : [text]
    }),
  before: async (sessionId, cwd, promptUuid) => {
    const uuids = await chain(sessionId, cwd)
    const i = uuids.indexOf(promptUuid)
    return i > 0 ? uuids[i - 1]! : null
  },
  // forkSession remaps every uuid and keeps the order, so the copy's chain lines up with the source's up to `upTo`.
  fork: async (sessionId, cwd, upTo) => {
    const source = await chain(sessionId, cwd)
    const kept = upTo === null ? source : source.slice(0, source.indexOf(upTo) + 1)
    const forked = await forkSession(sessionId, { dir: cwd, ...(upTo !== null && { upToMessageId: upTo }) })
    const copy = await chain(forked.sessionId, cwd)
    return { sessionId: forked.sessionId, uuids: new Map(copy.length === kept.length ? kept.map((uuid, i) => [uuid, copy[i]!]) : []) }
  },
}

/** Whether the briefing landed: a message other than the one that only loads the operator. */
const briefed = (prompts: ReadonlyArray<string>) => prompts.some((p) => !p.includes(operatorOnlyNote))

export class Sessions extends Context.Service<
  Sessions,
  {
    /** Creates the workspace and runs the briefing's turn. A deploy whose id exists and whose session started does nothing. */
    readonly deploy: (input: DeployInput) => Effect.Effect<SessionState, DeployError>
    /** Runs one turn and returns the state it ends in. A stopped workspace continues in a new process with the class's limits afresh. */
    readonly send: (id: WorkspaceId, text: string) => Effect.Effect<SessionState, SendError>
    readonly interrupt: (id: WorkspaceId) => Effect.Effect<void, WorkspaceNotFound | IllegalTransition | OwnedElsewhere>
    readonly answerPermission: (
      id: WorkspaceId,
      requestId: PermissionRequestId,
      allow: boolean,
    ) => Effect.Effect<void, WorkspaceNotFound | IllegalTransition | OwnedElsewhere>
    /** Removes the worktree, keeping its branch. Refuses a dirty worktree unless `confirmDirty`. */
    readonly archive: (
      id: WorkspaceId,
      options: { readonly confirmDirty: boolean },
    ) => Effect.Effect<void, WorkspaceNotFound | GitError | DirtyWorktree>
    readonly list: () => Effect.Effect<ReadonlyArray<WorkspaceSummary>>
    /** The workspaces whose turn runs in this app's process, so quitting would stop it. */
    readonly running: () => Effect.Effect<ReadonlyArray<Workspace>>
    /**
     * Puts the worktree back as it was just before the message in `rowId` was sent, and drops that message and every
     * row after it from the chat and, at the next send, from the transcript. Refused while a turn runs. The rollback can
     * be undone until the next send or the next rollback.
     */
    readonly rollback: (
      id: WorkspaceId,
      rowId: RowId,
    ) => Effect.Effect<void, WorkspaceNotFound | NoCheckpoint | IllegalTransition | OwnedElsewhere | GitError>
    /** Puts the worktree, the chat, and the transcript back as they were before the last rollback. */
    readonly undoRollback: (id: WorkspaceId) => Effect.Effect<void, WorkspaceNotFound | NothingToUndo | IllegalTransition | OwnedElsewhere | GitError>
    /**
     * Starts workspace `newId` on a new branch and worktree from the checkpoint of the message in `rowId`, with the chat
     * and transcript from before that message. The source is untouched. Does nothing when `newId` exists.
     */
    readonly fork: (
      id: WorkspaceId,
      rowId: RowId,
      newId: WorkspaceId,
    ) => Effect.Effect<void, WorkspaceNotFound | NoCheckpoint | IllegalTransition | GitError>
    /**
     * Calls `onEvent` with the workspace's state, its stop reason when stopped, the rows this app has shown so far over
     * every process the workspace ran, the latest ammo, and whether a rollback can be undone, then with each event of
     * the workspace until the scope closes. A subscriber that arrives late, or comes back, sees the whole chat.
     */
    readonly subscribe: (id: WorkspaceId, onEvent: (event: WorkspaceEvent) => void) => Effect.Effect<void, never, Scope.Scope>
  }
>()('loadout/Sessions') {
  /** Process files live under `<root>/run`. */
  static layer = (root: string, binary: ClaudeBinary = {}) => Layer.effect(Sessions, make(join(root, 'run'), liveSdk, binary))
  /** The real shell over a scripted SDK. */
  static layerTest = (root: string, sdk: Sdk, tickMs?: number) => Layer.effect(Sessions, make(join(root, 'run'), sdk, {}, tickMs))
}

/** A prompt stream for one process. It stays open between turns, so follow-ups reach the same process. */
function inputStream() {
  const queue: Array<{ text: string; uuid: UUID }> = []
  let wake: (() => void) | null = null
  let closed = false
  async function* messages(): AsyncGenerator<SDKUserMessage> {
    while (true) {
      while (queue.length > 0) {
        const { text, uuid } = queue.shift()!
        // Claude Code keeps the uuid as the prompt's own in the transcript, so a rollback can find it there.
        yield { type: 'user', message: { role: 'user', content: text }, parent_tool_use_id: null, uuid }
      }
      if (closed) return
      await new Promise<void>((resolve) => (wake = resolve))
      wake = null
    }
  }
  return {
    messages: messages(),
    push: (text: string, uuid: UUID) => (queue.push({ text, uuid }), wake?.()),
    close: () => ((closed = true), wake?.()),
  }
}

type Ammo = Extract<WorkspaceEvent, { _tag: 'ammo-updated' }>

/**
 * What this app has shown of a workspace, kept across its processes, so a workspace that stops and continues keeps
 * its chat, and a new subscriber gets it all. The rows are also stored, so the chat survives a restart; the ammo is not,
 * since a restart's next process starts a whole allowance.
 */
type Shown = { readonly rows: Map<RowId, ChatRow>; ammo: Ammo | null }

/**
 * One workspace's open process. Only `apply` changes `state`. The allowance fields count from the process's start,
 * because each process gets the class's limits afresh.
 */
type Live = {
  readonly workspace: Workspace
  readonly session: SdkSession
  readonly input: ReturnType<typeof inputStream>
  /** The workspace's rows, shared with `Shown`. */
  readonly rows: Map<RowId, ChatRow>
  readonly permissions: Map<PermissionRequestId, Deferred.Deferred<boolean>>
  readonly timeLimitMs: number | null
  state: SessionState
  requested: RequestedStop
  turn: Deferred.Deferred<SessionState> | null
  timer: Fiber.Fiber<void> | null
  /** Shows the ammo each tick while busy, so the meters move during a turn. */
  ticker: Fiber.Fiber<void> | null
  elapsedMs: number
  runningSince: number | null
  /**
   * The SDK's running total that `spentUsd` already counts: the process's last result's, or before any, the total a
   * resumed session carried in. Null while a resumed process has not said what it carried in.
   */
  totalUsd: number | null
  /** A request to the model is out with no response started, so a stop now cuts a request the SDK never prices. */
  awaitingResponse: boolean
  /** What this process has spent, against the dollar limit. */
  spentUsd: number
  /** Round trips in the latest turn, against the turn limit. Counted as responses start, then set by the turn's result. */
  turns: number
  /** The rollback point this process resumed at, until its first result shows the transcript has moved past it. */
  resumedAt: string | null
  /** What the turn in flight has added since the process's last result. The next result settles it into the store. */
  unsettledUsd: number
  unsettledTurns: number
}

const busy = (s: SessionState) => s._tag === 'running' || s._tag === 'needs-you'

/** The pids that own a workspace's session: this process and the Claude Code child it spawned. */
type Owner = { readonly owner: number; readonly child: number | null }
const OwnerFile = Schema.fromJsonString(Schema.Struct({ owner: Schema.Number, child: Schema.NullOr(Schema.Number) }))

function alive(pid: number) {
  try {
    process.kill(pid, 0)
    return true
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'EPERM'
  }
}

const make = (runDir: string, sdk: Sdk, binary: ClaudeBinary = {}, tickMs = 1000) =>
  Effect.gen(function* () {
    const store = yield* Store
    const worktrees = yield* Worktrees
    const catalog = yield* Catalog
    const record = yield* CombatRecord
    mkdirSync(runDir, { recursive: true })

    const lives = new Map<WorkspaceId, Live>()
    const shown = new Map<WorkspaceId, Shown>()
    /** The workspace's shown rows, read from the store the first time this run of the app needs them. */
    const shownFor = (id: WorkspaceId) =>
      Effect.gen(function* () {
        const known = shown.get(id)
        if (known !== undefined) return known
        const rows = yield* store.chatRows(id)
        const made: Shown = { rows: new Map(rows.map((row) => [row.id, row])), ammo: null }
        shown.set(id, made)
        return made
      })
    const listeners = new Map<WorkspaceId, Set<(event: WorkspaceEvent) => void>>()
    const emit = (id: WorkspaceId, event: WorkspaceEvent) => listeners.get(id)?.forEach((f) => f(event))

    const ownerFile = (id: WorkspaceId) => join(runDir, `${id}.json`)
    const writeOwner = (id: WorkspaceId, owner: Owner) => writeAtomic(ownerFile(id), JSON.stringify(owner))
    /** Whether another live process owns the session. A file whose pids are all dead is stale. */
    const ownedElsewhere = (id: WorkspaceId) => {
      if (lives.has(id) || !existsSync(ownerFile(id))) return false
      const owner = Schema.decodeUnknownSync(OwnerFile)(readFileSync(ownerFile(id), 'utf8'))
      return (owner.owner !== process.pid && alive(owner.owner)) || (owner.child !== null && alive(owner.child))
    }

    const elapsed = (live: Live) => live.elapsedMs + (live.runningSince === null ? 0 : Date.now() - live.runningSince)

    /** Ends the process. The SDK reports the turn's end afterwards, and `requested` names its reason. */
    const requestStop = (live: Live, reason: Exclude<RequestedStop, null>) =>
      Effect.sync(() => {
        if (live.requested !== null) return
        live.requested = reason
        live.session.interrupt().catch(() => live.session.close())
      })

    const drop = (live: Live) =>
      Effect.sync(() => {
        lives.delete(live.workspace.id)
        live.input.close()
        live.session.close()
        rmSync(ownerFile(live.workspace.id), { force: true })
      })

    /** The one place a live workspace changes state. Every side effect of a state change follows from here. */
    const apply = (live: Live, event: SessionEvent): Effect.Effect<SessionState, IllegalTransition> =>
      Effect.gen(function* () {
        const next = yield* step(live.state, event)
        const was = live.state
        live.state = next
        const id = live.workspace.id
        yield* store.setState(id, next)
        emit(id, { _tag: 'state-changed', state: next._tag })

        if (!busy(was) && busy(next)) {
          live.runningSince = Date.now()
          live.turns = 0
          live.ticker = Effect.runFork(Effect.forever(Effect.andThen(Effect.sleep(tickMs), tick(live))))
          if (live.timeLimitMs !== null) {
            const left = Math.max(0, live.timeLimitMs - live.elapsedMs)
            live.timer = Effect.runFork(Effect.andThen(Effect.sleep(left), requestStop(live, 'time')))
          }
        }
        if (busy(was) && !busy(next)) {
          live.elapsedMs = elapsed(live)
          live.runningSince = null
          if (live.timer !== null) yield* Fiber.interrupt(live.timer)
          if (live.ticker !== null) yield* Fiber.interrupt(live.ticker)
          live.timer = null
          live.ticker = null
        }
        if (next._tag === 'stopped') {
          yield* showRows(live, [appended({ _tag: 'stopped', id: RowId.make(`stopped:${randomUUID()}`), reason: next.reason })])
          emit(id, { _tag: 'stopped', reason: next.reason })
        }
        if (next._tag === 'stopped' || next._tag === 'archived') {
          for (const answer of live.permissions.values()) Deferred.doneUnsafe(answer, Effect.succeed(false))
          yield* drop(live)
        }
        if (!busy(next) && live.turn !== null) {
          // Cleared first: the waiter can resume inside doneUnsafe and start the next turn, which sets its own.
          const done = live.turn
          live.turn = null
          Deferred.doneUnsafe(done, Effect.succeed(next))
        }
        return next
      })

    /** Keeps and stores each row before emitting it, so a subscriber that arrives next, in this run or the next, sees it. */
    const showRows = (live: Live, events: ReadonlyArray<WorkspaceEvent>) =>
      Effect.forEach(
        events,
        (event) =>
          Effect.gen(function* () {
            if (event._tag === 'row-appended' || event._tag === 'row-updated') {
              live.rows.set(event.row.id, event.row)
              yield* store.saveRow(live.workspace.id, event.row)
            }
            emit(live.workspace.id, event)
          }),
        { discard: true },
      )

    /** Emits the allowance this process has used with the workspace's totals from the store, and keeps it for replay. */
    const showAmmo = (live: Live) =>
      Effect.gen(function* () {
        const id = live.workspace.id
        const totals = yield* store.workspace(id)
        const ammo: Ammo = {
          _tag: 'ammo-updated',
          costUsd: live.spentUsd + live.unsettledUsd,
          turns: live.turns,
          elapsedMs: elapsed(live),
          totalCostUsd: (totals?.costUsd ?? 0) + live.unsettledUsd,
          totalTurns: (totals?.turns ?? 0) + live.unsettledTurns,
          unpricedStops: totals?.unpricedStops ?? 0,
        }
        const known = yield* shownFor(id)
        known.ammo = ammo
        emit(id, ammo)
      })

    /** Reads what the turn in flight has spent so far, when the process's baseline is known, then shows the ammo. */
    const tick = (live: Live) =>
      Effect.gen(function* () {
        if (live.totalUsd !== null) {
          const total = yield* Effect.promise(() => live.session.runningCostUsd().catch(() => null))
          if (total !== null && live.totalUsd !== null) live.unsettledUsd = Math.max(0, total - live.totalUsd)
        }
        yield* showAmmo(live)
      })

    const onMessage = (live: Live, message: SDKMessage) =>
      Effect.gen(function* () {
        // Init opens every turn. One that arrives while idle is a turn the session started itself, as it does when
        // a background subagent finishes after the lead's turn ended (recorded in fixtures/background-turn.jsonl).
        if (live.state._tag === 'idle' && message.type === 'system' && message.subtype === 'init') yield* apply(live, { _tag: 'woke' })
        yield* showRows(live, messageEvents(live.rows, message))
        if (message.type === 'stream_event' && message.parent_tool_use_id === null && message.event.type === 'message_start') {
          live.turns += 1
          live.unsettledTurns += 1
        }
        const observation = observe(message, { totalUsd: live.totalUsd ?? 0, awaitingResponse: live.awaitingResponse, stopRequested: live.requested !== null })
        live.awaitingResponse = awaitsResponse(live.awaitingResponse, message)
        yield* record.keep(live.workspace.id, observation)
        if (message.type !== 'result' || observation.result === null) return
        live.totalUsd = message.total_cost_usd
        live.spentUsd += observation.result.spentUsd
        live.turns = observation.result.turns
        if (live.resumedAt !== null) {
          live.resumedAt = null
          yield* store.clearResumeAt(live.workspace.id)
        }
        live.unsettledUsd = 0
        live.unsettledTurns = 0
        yield* showAmmo(live)
        if (busy(live.state)) yield* apply(live, turnEvent({ _tag: 'result', subtype: message.subtype }, live.requested))
      })

    /** After the stream ends: a turn still in flight ended without a result the machine accepted. */
    const onEnd = (live: Live, outcome: TurnOutcome) =>
      Effect.gen(function* () {
        if (busy(live.state)) yield* apply(live, turnEvent(outcome, live.requested))
        if (lives.get(live.workspace.id) === live) yield* drop(live)
      }).pipe(Effect.ignore)

    const permissionBridge =
      (live: () => Live): CanUseTool =>
      async (toolName, input, { toolUseID, signal }) => {
        const l = live()
        const requestId = PermissionRequestId.make(toolUseID)
        const answer = Deferred.makeUnsafe<boolean>()
        l.permissions.set(requestId, answer)
        signal.addEventListener('abort', () => Deferred.doneUnsafe(answer, Effect.succeed(false)))
        const asked = await Effect.runPromise(Effect.result(apply(l, { _tag: 'permission-asked', requestId })))
        if (Result.isSuccess(asked)) {
          emit(l.workspace.id, { _tag: 'permission-asked', requestId, toolName, input })
          Effect.runSync(
            showRows(l, [appended({ _tag: 'permission', id: RowId.make(`permission:${toolUseID}`), requestId, toolName, input, answer: null })]),
          )
        } else Deferred.doneUnsafe(answer, Effect.succeed(false))
        const allow = await Effect.runPromise(Deferred.await(answer))
        l.permissions.delete(requestId)
        return allow ? { behavior: 'allow', updatedInput: input } : { behavior: 'deny', message: 'Denied in Loadout.' }
      }

    /** Opens a process for the workspace: resumes its session when the transcript exists, or starts it with its preset id. */
    const open = (workspace: Workspace, state: SessionState) =>
      Effect.gen(function* () {
        const resume = (yield* landed(workspace)).length > 0
        // Session options depend only on the loadout and the catalog, so the branch and briefing here are placeholders. Deploy
        // refreshed the catalog before any process opens, so the cache holds the operator's skills.
        const known = yield* catalog.cached()
        const compiled = compile(
          { loadout: workspace.loadout, repo: workspace.repo, baseBranch: workspace.branch, branch: workspace.branch, briefing: '' },
          known === undefined ? [] : operatorSkills(known, workspace.loadout.operator.pack),
        )
        const input = inputStream()
        writeOwner(workspace.id, { owner: process.pid, child: null })
        let live!: Live
        const session = sdk.query({
          prompt: input.messages,
          options: {
            ...compiled.options,
            ...binary,
            cwd: workspace.worktree,
            ...(resume ? { resume: workspace.sessionId } : { sessionId: workspace.sessionId }),
            // After a rollback the next prompt chains onto the entry before the rolled-back message, and the transcript's
            // later entries drop off its branch. Several turns go at once, so this does not name one to `resumeDropsTurn`.
            ...(resume && workspace.resumeAt !== null && { resumeSessionAt: workspace.resumeAt }),
            canUseTool: permissionBridge(() => live),
            // Spawned here so the child's pid is on disk. After a crash, a child still finishing a tool owns the session.
            spawnClaudeCodeProcess: ({ command, args, cwd, env, signal }) => {
              const child = spawn(command, args, { cwd, env, signal, stdio: ['pipe', 'pipe', 'ignore'] })
              if (child.pid !== undefined) writeOwner(workspace.id, { owner: process.pid, child: child.pid })
              return child
            },
            mcpServersDelivery: 'initialize',
            includePartialMessages: true,
          },
        })
        live = {
          workspace,
          session,
          input,
          rows: (yield* shownFor(workspace.id)).rows,
          permissions: new Map(),
          timeLimitMs: compiled.timeLimitMs,
          state,
          requested: null,
          turn: null,
          timer: null,
          ticker: null,
          elapsedMs: 0,
          runningSince: null,
          totalUsd: resume ? null : 0,
          awaitingResponse: false,
          spentUsd: 0,
          turns: 0,
          resumedAt: resume ? workspace.resumeAt : null,
          unsettledUsd: 0,
          unsettledTurns: 0,
        }
        lives.set(workspace.id, live)
        if (resume)
          session.runningCostUsd().then(
            (carried) => live.totalUsd === null && (live.totalUsd = carried),
            () => {},
          )
        // A new process is a fresh allowance. The meters start again from zero.
        yield* showAmmo(live)
        yield* Stream.fromAsyncIterable(session, (e) => e).pipe(
          Stream.runForEach((m) => onMessage(live, m)),
          Effect.matchEffect({
            onFailure: (e) => onEnd(live, { _tag: 'thrown', message: String(e) }),
            onSuccess: () => onEnd(live, { _tag: 'ended' }),
          }),
          Effect.forkDetach,
        )
        return live
      })

    const find = (id: WorkspaceId) =>
      Effect.flatMap(store.workspace(id), (w) => (w === undefined ? Effect.fail(new WorkspaceNotFound({ id })) : Effect.succeed(w)))

    const landed = (w: Workspace) => Effect.promise(() => sdk.prompts(w.sessionId, w.worktree))
    /**
     * Idle or stopped with no briefing in the transcript: the briefing never landed, so only deploy can send it. That
     * covers a process lost after the operator-only message and before the briefing that follows it.
     */
    const briefingLost = (w: Workspace) =>
      !lives.has(w.id) && (w.state._tag === 'idle' || w.state._tag === 'stopped') ? Effect.map(landed(w), (p) => !briefed(p)) : Effect.succeed(false)

    /** Saves the worktree as it is before the message, or answers false when git cannot, as with an unmerged index. */
    const saveCheckpoint = (w: Workspace, rowId: RowId, promptUuid: UUID) =>
      worktrees.snapshot(w.worktree, `refs/loadout/checkpoints/${w.id}/${promptUuid}`).pipe(
        Effect.flatMap((snapshot) => store.saveCheckpoint(w.id, { rowId, promptUuid, snapshot })),
        Effect.as(true),
        Effect.orElseSucceed(() => false),
      )

    const locks = new Map<WorkspaceId, Semaphore.Semaphore>()
    /**
     * Runs `effect` alone among the workspace's sends, rollbacks, and undos. A rollback rewrites the chat, the worktree,
     * and the resume point over several git steps, and a send must see all of that or none of it.
     */
    const exclusive = <A, E>(id: WorkspaceId, effect: Effect.Effect<A, E>) => {
      const lock = locks.get(id) ?? Semaphore.makeUnsafe(1)
      locks.set(id, lock)
      return lock.withPermits(1)(effect)
    }

    /**
     * Runs one turn on the workspace's live process, opening one if needed. With `checkpoint`, the worktree is saved
     * before the prompt goes out, so the message can be rolled back or forked from. A send discards the rollback that
     * could be undone.
     */
    const turn = (workspaceId: WorkspaceId, text: string, checkpoint: boolean) =>
      Effect.gen(function* () {
        const done = yield* exclusive(
          workspaceId,
          Effect.gen(function* () {
            // Read inside the lock: a rollback that just finished moved the resume point the process opens at.
            const w = yield* find(workspaceId).pipe(Effect.orDie)
            if (ownedElsewhere(w.id)) return yield* new OwnedElsewhere({ id: w.id })
            const current = lives.get(w.id)?.state ?? w.state
            // Ask the machine before opening a process, so an illegal send costs nothing.
            yield* step(current, { _tag: 'sent' })
            const live = lives.get(w.id) ?? (yield* open(w, current))
            const promptUuid = randomUUID()
            const row: ChatRow = { _tag: 'user', id: RowId.make(`user:${promptUuid}`), text, checkpoint: false }
            // The message shows at once, and offers rollback and fork once its checkpoint is saved. The checkpoint is
            // taken before the turn starts, so its git work does not count against the class's time limit.
            yield* showRows(live, [appended(row)])
            if (checkpoint && (yield* saveCheckpoint(w, row.id, promptUuid))) yield* showRows(live, [updated({ ...row, checkpoint: true })])
            if (yield* store.discardUndo(w.id)) emit(w.id, { _tag: 'undo-changed', undoable: false })
            const done = yield* Deferred.make<SessionState>()
            live.turn = done
            yield* apply(live, { _tag: 'sent' })
            live.awaitingResponse = true
            live.input.push(text, promptUuid)
            return done
          }),
        )
        return yield* Deferred.await(done)
      })

    /** The message's place in the chat and its checkpoint. */
    const checkpointed = (id: WorkspaceId, rowId: RowId) =>
      Effect.gen(function* () {
        const rows = [...(yield* shownFor(id)).rows.values()]
        const at = rows.findIndex((r) => r.id === rowId)
        const checkpoint = yield* store.checkpoint(id, rowId)
        if (at < 0 || checkpoint === undefined) return yield* new NoCheckpoint({ id, rowId })
        return { rows, at, checkpoint }
      })

    /** The state a rollback or undo leaves the workspace in, if the machine allows one now. Closes its idle process. */
    const rewinding = (w: WorkspaceSummary) =>
      Effect.gen(function* () {
        if (ownedElsewhere(w.id)) return yield* new OwnedElsewhere({ id: w.id })
        const live = lives.get(w.id)
        const next = yield* step(live?.state ?? w.state, { _tag: 'rewound' })
        if (live !== undefined) yield* drop(live)
        return next
      })

    /** Stores what a rollback or undo leaves, then shows it to every subscriber. */
    const rewrite = (id: WorkspaceId, rewind: Rewind) =>
      Effect.gen(function* () {
        yield* store.rewind(id, rewind)
        const known = yield* shownFor(id)
        known.rows.clear()
        for (const row of rewind.rows) known.rows.set(row.id, row)
        emit(id, { _tag: 'state-changed', state: rewind.state._tag })
        emit(id, { _tag: 'chat-reset', rows: rewind.rows })
        emit(id, { _tag: 'undo-changed', undoable: rewind.undo !== null })
      })

    /** The workspace's process in this one. With none, the workspace is not busy here, so the machine rejects `event`. */
    const liveFor = (id: WorkspaceId, event: SessionEvent) =>
      Effect.gen(function* () {
        const live = lives.get(id)
        if (live !== undefined) return live
        const w = yield* find(id)
        if (ownedElsewhere(id)) return yield* new OwnedElsewhere({ id })
        return yield* Effect.fail(new IllegalTransition({ from: w.state._tag, event: event._tag }))
      })

    // Startup: a workspace the store calls busy with no live owner is reconciled from what exists.
    for (const w of yield* store.workspaces()) {
      if (!busy(w.state) || ownedElsewhere(w.id)) continue
      const resumable = yield* worktrees.exists(w.repo, w.worktree).pipe(Effect.orElseSucceed(() => false))
      const next = transition(w.state, { _tag: 'process-lost', resumable })
      if (Result.isSuccess(next)) yield* store.setState(w.id, next.success)
      rmSync(ownerFile(w.id), { force: true })
    }

    yield* Effect.addFinalizer(() => Effect.forEach([...lives.values()], drop, { discard: true }))

    return Sessions.of({
      deploy: ({ id, deployment }) =>
        Effect.gen(function* () {
          const existing = yield* store.workspace(id)
          if (existing !== undefined) {
            const unfinished = existing.state._tag === 'creating' || (yield* briefingLost(existing))
            if (!unfinished) return existing.state
          }
          const { loadout, repo, baseBranch, branch } = deployment
          const known = yield* catalog.refresh(repo)
          const parsed = parseLoadout(fitBuiltin(loadout, known), known)
          if (Result.isFailure(parsed)) return yield* Effect.fail(parsed.failure)
          if (existing === undefined)
            yield* store.insertWorkspace({
              id,
              repo,
              branch,
              worktree: worktrees.pathFor(repo, branch),
              loadout: parsed.success,
              sessionId: randomUUID(),
              state: { _tag: 'creating' },
              createdAt: Date.now(),
            })
          yield* worktrees.create({ repo, baseBranch, branch })
          let w = yield* find(id).pipe(Effect.orDie)
          if (w.state._tag === 'creating') {
            const created = yield* step(w.state, { _tag: 'created' })
            yield* store.setState(id, created)
            w = { ...w, state: created }
          }
          // Each opening message is its own turn. A turn that does not end idle, stopped at a limit say, ends the deploy there.
          // A deploy run again after the operator-only message landed sends only what follows it.
          const operatorLanded = (yield* landed(w)).some((p) => p.includes(operatorOnlyNote))
          const [first, ...rest] = compile({ ...deployment, loadout: w.loadout }, operatorSkills(known, w.loadout.operator.pack)).opening.filter(
            (text) => !(operatorLanded && text === operatorOnly(w.loadout.operator.pack)),
          )
          let state = yield* turn(id, first!, false)
          for (const text of rest) {
            if (state._tag !== 'idle') break
            state = yield* turn(id, text, false)
          }
          return state
        }),
      send: (id, text) =>
        Effect.gen(function* () {
          const w = yield* find(id)
          if (yield* briefingLost(w)) return yield* new DeployUnfinished({ id })
          return yield* turn(id, text, true)
        }),
      interrupt: (id) =>
        Effect.gen(function* () {
          const live = yield* liveFor(id, stopped('interrupted'))
          yield* step(live.state, stopped('interrupted'))
          yield* requestStop(live, 'interrupted')
        }),
      answerPermission: (id, requestId, allow) =>
        Effect.gen(function* () {
          const answered: SessionEvent = { _tag: 'permission-answered', requestId }
          const live = yield* liveFor(id, answered)
          yield* apply(live, answered)
          const row = live.rows.get(RowId.make(`permission:${requestId}`))
          if (row?._tag === 'permission') yield* showRows(live, [updated({ ...row, answer: allow ? 'allow' : 'deny' })])
          const answer = live.permissions.get(requestId)
          if (answer !== undefined) Deferred.doneUnsafe(answer, Effect.succeed(allow))
        }),
      archive: (id, { confirmDirty }) =>
        Effect.gen(function* () {
          const w = yield* find(id)
          yield* worktrees.remove(w.repo, w.worktree, { confirmDirty })
          const live = lives.get(id)
          if (live !== undefined) yield* apply(live, { _tag: 'archived' }).pipe(Effect.orDie)
          else yield* store.setState(id, { _tag: 'archived' })
          shown.delete(id)
        }),
      list: () => store.workspaces(),
      running: () => Effect.sync(() => [...lives.values()].filter((live) => busy(live.state)).map((live) => live.workspace)),
      rollback: (id, rowId) =>
        exclusive(id, Effect.gen(function* () {
          const w = yield* find(id)
          const { rows, at, checkpoint } = yield* checkpointed(id, rowId)
          const state = yield* rewinding(w)
          const before = yield* worktrees.snapshot(w.worktree, `refs/loadout/undo/${id}`)
          // A message the transcript never got, from a process lost as it was sent, leaves the resume point as it was.
          const resumeAt = (yield* Effect.promise(() => sdk.before(w.sessionId, w.worktree, checkpoint.promptUuid))) ?? w.resumeAt
          yield* worktrees.restore(w.worktree, checkpoint.snapshot)
          yield* rewrite(id, { rows: rows.slice(0, at), resumeAt, state, undo: { snapshot: before, resumeAt: w.resumeAt, rows } })
        })),
      undoRollback: (id) =>
        exclusive(id, Effect.gen(function* () {
          const w = yield* find(id)
          const undo = yield* store.undo(id)
          if (undo === undefined) return yield* new NothingToUndo({ id })
          const state = yield* rewinding(w)
          yield* worktrees.restore(w.worktree, undo.snapshot)
          yield* rewrite(id, { rows: undo.rows, resumeAt: undo.resumeAt, state, undo: null })
        })),
      fork: (id, rowId, newId) =>
        Effect.gen(function* () {
          if ((yield* store.workspace(newId)) !== undefined) return
          const w = yield* find(id)
          if (w.state._tag === 'archived') return yield* new IllegalTransition({ from: 'archived', event: 'forked' })
          const { rows, at, checkpoint } = yield* checkpointed(id, rowId)
          const branch = BranchName.make(`loadout/${newId}`)
          // The branch starts at the checkpoint's HEAD, and the restore brings back the files and index on top of it.
          const worktree = yield* worktrees.create({ repo: w.repo, baseBranch: BranchName.make(`${checkpoint.snapshot}^1`), branch })
          yield* worktrees.restore(worktree, checkpoint.snapshot)
          const upTo = yield* Effect.promise(() => sdk.before(w.sessionId, w.worktree, checkpoint.promptUuid))
          const forked = yield* Effect.promise(() => sdk.fork(w.sessionId, w.worktree, upTo))
          // The copy's messages keep their checkpoints under the uuids the forked transcript gave their prompts.
          const saved = new Map((yield* store.checkpoints(id)).map((c) => [c.rowId, c]))
          const checkpoints: Checkpoint[] = []
          const kept = rows.slice(0, at).map((row): ChatRow => {
            if (row._tag !== 'user' || !row.checkpoint) return row
            const c = saved.get(row.id)
            const promptUuid = c === undefined ? undefined : forked.uuids.get(c.promptUuid)
            if (c === undefined || promptUuid === undefined) return { ...row, checkpoint: false }
            checkpoints.push({ ...c, promptUuid })
            return row
          })
          yield* store.insertWorkspace(
            { id: newId, repo: w.repo, branch, worktree, loadout: w.loadout, sessionId: forked.sessionId, state: { _tag: 'idle' }, createdAt: Date.now() },
            { rows: kept, checkpoints },
          )
        }),
      subscribe: (id, onEvent) =>
        Effect.acquireRelease(
          Effect.gen(function* () {
            const stored = yield* store.workspace(id)
            const state = lives.get(id)?.state ?? stored?.state
            if (state !== undefined) onEvent({ _tag: 'state-changed', state: state._tag })
            if (state?._tag === 'stopped') onEvent({ _tag: 'stopped', reason: state.reason })
            const known = yield* shownFor(id)
            for (const row of known.rows.values()) onEvent(appended(row))
            // With nothing shown in this run of the app, the totals come from the store and the next process's allowance is whole.
            const ammo =
              known.ammo ??
              (stored?.costUsd == null
                ? null
                : { _tag: 'ammo-updated' as const, costUsd: 0, turns: 0, elapsedMs: 0, totalCostUsd: stored.costUsd, totalTurns: stored.turns ?? 0, unpricedStops: stored.unpricedStops })
            if (ammo !== null) onEvent(ammo)
            if ((yield* store.undo(id)) !== undefined) onEvent({ _tag: 'undo-changed', undoable: true })
            const set = listeners.get(id) ?? new Set()
            set.add(onEvent)
            listeners.set(id, set)
          }),
          () => Effect.sync(() => listeners.get(id)?.delete(onEvent)),
        ),
    })
  })
