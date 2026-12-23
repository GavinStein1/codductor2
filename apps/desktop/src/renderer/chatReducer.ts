import { operatorOnly } from '@loadout/core/compile'
import { OperatorPack, operators } from '@loadout/core/schema'
import { RowId, type ChatRow, type StopReason, type WorkspaceEvent, type WorkspaceId, type WorkspaceState } from '@loadout/core/ipc'
import type { Ammo } from './workspace/equippedModel.js'

/** A row with the times the renderer saw it start and finish, for tool durations. */
export type Entry = { readonly row: ChatRow; readonly at: number; readonly doneAt: number | null }

/** One workspace's chat. Rows keep arrival order, and `index` finds a row's place for an in-place update. */
export type Model = {
  readonly workspaceId: WorkspaceId | null
  readonly state: WorkspaceState | null
  /** Why the workspace stopped, while it is stopped. */
  readonly stopReason: StopReason | null
  readonly entries: ReadonlyArray<Entry>
  readonly index: ReadonlyMap<RowId, number>
  readonly error: string | null
  /** The latest ammo: the current allowance's use and the workspace's totals. The equipped panel reads them. */
  readonly ammo: Ammo | null
  /** Whether the last rollback can be undone. */
  readonly undoable: boolean
}

export type Msg =
  /**
   * The chat now shows this workspace, or none. Its events replay from the start. A deploy passes its briefing, which
   * shows as the first row until main's own first row takes its place.
   */
  | { readonly _tag: 'opened'; readonly workspaceId: WorkspaceId | null; readonly briefing?: string }
  | { readonly _tag: 'event'; readonly workspaceId: WorkspaceId; readonly event: WorkspaceEvent; readonly at: number }
  /** A command for this workspace failed. */
  | { readonly _tag: 'failed'; readonly workspaceId: WorkspaceId; readonly message: string }

export const initial: Model = {
  workspaceId: null,
  state: null,
  stopReason: null,
  entries: [],
  index: new Map(),
  error: null,
  ammo: null,
  undoable: false,
}

const finished = (row: ChatRow) => (row._tag === 'tool' || row._tag === 'secondary' || row._tag === 'assistant-text' ? row.done : true)

/** The deploy's briefing, shown before main sends the row that carries it. */
export const sentBriefing = RowId.make('briefing:sent')

const commands = OperatorPack.literals.flatMap((p) => operators[p].command ?? [])
const operatorOnlyTexts = new Set(OperatorPack.literals.flatMap((p) => operatorOnly(p) ?? []))
const hidden = (row: ChatRow) => row._tag === 'user' && operatorOnlyTexts.has(row.text)

/** The briefing as typed, from the first message that carries it after an operator's command. */
export function withoutOperator(text: string) {
  const command = commands.find((c) => text.startsWith(`${c} `))
  return command === undefined ? text : text.slice(command.length + 1)
}

/**
 * Appends a new row, or replaces a known one where it stands. Main's first user row replaces the briefing the deploy
 * showed. The message that only loads the operator, sent before a briefing that opens with a slash command, is not shown.
 */
function put(model: Model, row: ChatRow, at: number): Model {
  if (hidden(row)) return model
  const i = model.index.get(row.id)
  if (i === undefined) {
    const entry = { row, at, doneAt: finished(row) ? at : null }
    const shown = row._tag === 'user' ? model.index.get(sentBriefing) : undefined
    if (shown !== undefined) {
      const entries = model.entries.slice()
      entries[shown] = entry
      const index = new Map(model.index).set(row.id, shown)
      index.delete(sentBriefing)
      return { ...model, entries, index }
    }
    return { ...model, entries: [...model.entries, entry], index: new Map(model.index).set(row.id, model.entries.length) }
  }
  const was = model.entries[i]!
  const entries = model.entries.slice()
  entries[i] = { row, at: was.at, doneAt: was.doneAt ?? (finished(row) ? at : null) }
  return { ...model, entries }
}

/** Shows exactly `rows`. A row shown before keeps the times it was seen, so a tool keeps its duration. */
function reset(model: Model, rows: ReadonlyArray<ChatRow>, at: number): Model {
  const known = new Map(model.entries.map((e) => [e.row.id, e]))
  const entries = rows.filter((row) => !hidden(row)).map((row): Entry => {
    const was = known.get(row.id)
    const doneAt = finished(row) ? at : null
    return was === undefined ? { row, at, doneAt } : { row, at: was.at, doneAt: was.doneAt ?? doneAt }
  })
  return { ...model, entries, index: new Map(entries.map((e, i) => [e.row.id, i])) }
}

export function update(model: Model, msg: Msg): Model {
  switch (msg._tag) {
    case 'opened': {
      const opened = { ...initial, workspaceId: msg.workspaceId }
      return msg.briefing === undefined ? opened : put(opened, { _tag: 'user', id: sentBriefing, text: msg.briefing, checkpoint: false }, 0)
    }
    case 'failed':
      return msg.workspaceId === model.workspaceId ? { ...model, error: msg.message } : model
    case 'event': {
      if (msg.workspaceId !== model.workspaceId) return model
      const event = msg.event
      switch (event._tag) {
        case 'state-changed':
          return { ...model, state: event.state, stopReason: event.state === 'stopped' ? model.stopReason : null, error: null }
        case 'row-appended':
        case 'row-updated':
          return put(model, event.row, msg.at)
        case 'stopped':
          return { ...model, state: 'stopped', stopReason: event.reason }
        case 'ammo-updated':
          return { ...model, ammo: event }
        case 'chat-reset':
          return reset(model, event.rows, msg.at)
        case 'undo-changed':
          return { ...model, undoable: event.undoable }
        // The permission row carries the request.
        case 'permission-asked':
          return model
      }
    }
  }
}

const limitName: Partial<Record<StopReason, string>> = { 'max-budget': 'dollar', 'max-turns': 'turn', time: 'time' }

/** What the composer says before anything is typed. A stopped workspace takes a send, which continues it in a new process. */
export function composerHint(state: WorkspaceState | null, stopReason: StopReason | null): string {
  switch (state) {
    case null:
    case 'creating':
      return 'Deploying…'
    case 'idle':
      return 'Reply, or type / for commands'
    case 'running':
      return 'Claude is working…'
    case 'needs-you':
      return 'Answer the request above to continue'
    case 'stopped': {
      const limit = stopReason === null ? undefined : limitName[stopReason]
      return limit === undefined ? 'Stopped. Send to continue' : `Stopped at the ${limit} limit. Send to continue with a fresh allowance`
    }
    case 'archived':
      return 'This workspace is archived'
  }
}
