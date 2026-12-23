import { type TerminalEvent, type TerminalInput, TerminalSize, WorkspaceId } from '@loadout/core/ipc'
import { Store } from '@loadout/engine/store'
import { Context, Effect, Layer, Result, Schema } from 'effect'
import { existsSync } from 'node:fs'

/** A running shell on a pseudo-terminal. */
export type Shell = {
  write(data: string): void
  resize(cols: number, rows: number): void
  kill(): void
  onData(f: (chunk: string) => void): void
  onExit(f: (exitCode: number) => void): void
}

/** Starts a shell in `cwd`. May throw. */
export type Spawn = (cwd: string, size: TerminalSize) => Shell

/** One open terminal view's handle on its workspace's shell. */
export type Viewer = { send(input: TerminalInput): void; detach(): void }

/** Output kept for a viewer that attaches later, in characters. Trimmed from the front, at a line break. */
export const backlogCap = 1_000_000

type Running = { readonly shell: Shell; backlog: string; readonly viewers: Set<(event: TerminalEvent) => void> }

const detached: Viewer = { send: () => {}, detach: () => {} }

export function makeTerminals(spawn: Spawn) {
  /** A workspace has a running shell or no entry. */
  const running = new Map<WorkspaceId, Running>()

  const start = (id: WorkspaceId, cwd: string, size: TerminalSize): Running => {
    const entry: Running = { shell: spawn(cwd, size), backlog: '', viewers: new Set() }
    entry.shell.onData((chunk) => {
      const backlog = entry.backlog + chunk
      if (backlog.length <= backlogCap) entry.backlog = backlog
      else {
        const cut = backlog.indexOf('\n', backlog.length - backlogCap)
        entry.backlog = cut === -1 ? backlog.slice(-backlogCap) : backlog.slice(cut + 1)
      }
      for (const viewer of entry.viewers) viewer({ _tag: 'data', chunk })
    })
    entry.shell.onExit((exitCode) => {
      if (running.get(id) === entry) running.delete(id)
      for (const viewer of entry.viewers) viewer({ _tag: 'exited', exitCode })
      entry.viewers.clear()
    })
    running.set(id, entry)
    return entry
  }

  const kill = (id: WorkspaceId) => {
    const entry = running.get(id)
    if (entry === undefined) return
    running.delete(id)
    entry.shell.kill()
  }

  return {
    /** Starts the workspace's shell if none is running, replays its backlog to this viewer, then streams. Returns the viewer's handle. */
    attach(id: WorkspaceId, cwd: string, size: TerminalSize, onEvent: (event: TerminalEvent) => void): Viewer {
      let entry = running.get(id)
      if (entry === undefined) {
        try {
          entry = start(id, cwd, size)
        } catch (error) {
          onEvent({ _tag: 'failed', message: error instanceof Error ? error.message : String(error) })
          return detached
        }
      } else {
        entry.shell.resize(size.cols, size.rows)
        if (entry.backlog !== '') onEvent({ _tag: 'data', chunk: entry.backlog })
      }
      const live = entry
      live.viewers.add(onEvent)
      return {
        send: (input) => {
          if (running.get(id) !== live) return
          if (input._tag === 'write') live.shell.write(input.data)
          else live.shell.resize(input.cols, input.rows)
        },
        detach: () => live.viewers.delete(onEvent),
      }
    },
    /** Kills the workspace's shell. Does nothing when there is none. */
    kill,
    killAll: () => {
      for (const id of [...running.keys()]) kill(id)
    },
  }
}

/** Every workspace's shell. Closing the layer kills them all. */
export class Terminals extends Context.Service<Terminals, ReturnType<typeof makeTerminals>>()('loadout/Terminals') {
  static layer = (spawn: Spawn) =>
    Layer.effect(
      Terminals,
      Effect.acquireRelease(
        Effect.sync(() => makeTerminals(spawn)),
        (terminals) => Effect.sync(() => terminals.killAll()),
      ),
    )
}

const decodeOpen = Schema.decodeUnknownResult(Schema.Struct({ workspaceId: WorkspaceId, size: TerminalSize }))

/**
 * Attaches a view, as the renderer asked for it, to the workspace's shell in its worktree. Anything that stops it
 * answers the view with `failed` and a handle that does nothing.
 */
export const openTerminal = (workspaceId: unknown, size: unknown, onEvent: (event: TerminalEvent) => void): Effect.Effect<Viewer, never, Store | Terminals> =>
  Effect.gen(function* () {
    const fail = (message: string) => {
      onEvent({ _tag: 'failed', message })
      return detached
    }
    const request = decodeOpen({ workspaceId, size })
    if (Result.isFailure(request)) return fail(request.failure.message)
    const id = request.success.workspaceId
    const workspace = yield* Effect.flatMap(Store, (s) => s.workspace(id))
    if (workspace === undefined) return fail(`No workspace ${id}`)
    if (workspace.state._tag === 'archived' || workspace.state._tag === 'creating') return fail(`Workspace ${id} is ${workspace.state._tag}`)
    if (!existsSync(workspace.worktree)) return fail(`The worktree ${workspace.worktree} is gone`)
    return (yield* Terminals).attach(id, workspace.worktree, request.success.size, onEvent)
  })
