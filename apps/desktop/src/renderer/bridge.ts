import {
  CommandError,
  Envelope,
  Replies,
  TerminalEvent,
  WorkspaceEvent,
  type Command,
  type CommandTag,
  type Reply,
  type TerminalInput,
  type TerminalSize,
  type WorkspaceId,
} from '@loadout/core/ipc'
import { Result, Schema } from 'effect'

/** What the preload exposes. Everything that comes back is decoded here before the screens see it. */
type Preload = {
  invoke(command: unknown): Promise<unknown>
  subscribe(workspaceId: string, onEvent: (event: unknown) => void): () => void
  openTerminal(workspaceId: string, size: unknown, onEvent: (event: unknown) => void): { send(input: unknown): void; close(): void }
}

declare global {
  interface Window {
    readonly loadout: Preload
  }
}

export type Outcome<A> = { readonly ok: true; readonly value: A } | { readonly ok: false; readonly error: CommandError }

const decodeEnvelope = Schema.decodeUnknownSync(Envelope)
const decodeEvent = Schema.decodeUnknownResult(WorkspaceEvent)
const decodeTerminalEvent = Schema.decodeUnknownResult(TerminalEvent)

export async function invoke<C extends Command>(command: C): Promise<Outcome<Reply<C['_tag']>>> {
  const envelope = decodeEnvelope(await window.loadout.invoke(command))
  if (!envelope.ok) return envelope
  const reply = Replies[command._tag as CommandTag] as Schema.Codec<Reply<C['_tag']>, unknown>
  return { ok: true, value: Schema.decodeUnknownSync(reply)(envelope.value) }
}

/** `invoke`, as a screen's controller takes it, so a test can pass a fake. */
export type Invoke = typeof invoke

/** Calls `onEvent` with each decoded event of the workspace. Returns the function that stops it. */
export function subscribe(workspaceId: WorkspaceId, onEvent: (event: WorkspaceEvent) => void): () => void {
  return window.loadout.subscribe(workspaceId, (raw) => {
    const event = decodeEvent(raw)
    if (Result.isSuccess(event)) onEvent(event.success)
    else console.error('loadout: dropped an event that did not decode', event.failure.message)
  })
}

/** One view of the workspace's shell. `close` detaches the view. It never ends the shell. */
export type TerminalView = { send(input: TerminalInput): void; close(): void }

/** Attaches a view to the workspace's shell, which main starts if none is running, and calls `onEvent` with each decoded event. */
export function openTerminal(workspaceId: WorkspaceId, size: TerminalSize, onEvent: (event: TerminalEvent) => void): TerminalView {
  return window.loadout.openTerminal(workspaceId, size, (raw) => {
    const event = decodeTerminalEvent(raw)
    if (Result.isSuccess(event)) onEvent(event.success)
    else console.error('loadout: dropped a terminal event that did not decode', event.failure.message)
  })
}

export const describeError = (error: CommandError) =>
  error._tag === 'failed' ? `${error.error} ${error.message}` : error.message
