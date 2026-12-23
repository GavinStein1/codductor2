import { fitBuiltin, newLoadout } from '@loadout/core/builtins'
import { Command, type CommandError, type CommandTag, type Envelope, type Reply, totals } from '@loadout/core/ipc'
import {
  BranchName,
  type Build,
  checkNameFree,
  describeLoadoutError,
  duplicateLoadout,
  LoadoutId,
  newBuild,
  parseBuild,
  parseLoadout,
} from '@loadout/core/schema'
import { Catalog } from '@loadout/engine/catalog'
import { CombatRecord } from '@loadout/engine/record'
import { Sessions } from '@loadout/engine/sessions'
import { Store } from '@loadout/engine/store'
import { Worktrees } from '@loadout/engine/worktrees'
import { Cause, Effect, Exit, Result, Schema } from 'effect'
import { homedir } from 'node:os'
import { Terminals } from './terminals.js'

export type Services = Sessions | Store | Worktrees | Catalog | CombatRecord | Terminals

/** A class that breaks a parse rule against the catalog. `message` is the rule, as the screens show it. */
export class ClassRejected extends Schema.TaggedError<ClassRejected>()('ClassRejected', { message: Schema.String }) {}
export class ClassNotFound extends Schema.TaggedError<ClassNotFound>()('ClassNotFound', { id: LoadoutId }) {}
/** A build that breaks a parse rule against the catalog, or takes another build's name. `message` is the rule. */
export class BuildRejected extends Schema.TaggedError<BuildRejected>()('BuildRejected', { message: Schema.String }) {}

type Handler<K extends CommandTag> = (command: Extract<Command, { readonly _tag: K }>) => Effect.Effect<Reply<K>, unknown, Services>

/** One handler per command. A command missing here fails typecheck. */
export type Handlers = { readonly [K in CommandTag]: Handler<K> }

/**
 * The catalog classes are parsed against before a deploy: the one the last deploy cached, or on a fresh machine one
 * read from a session in the home folder. Deploy reads it again in the repo, so a class that passes here can still fail there.
 */
const catalogForParse = Effect.flatMap(Catalog, (c) =>
  Effect.flatMap(c.cached(), (cached) => (cached !== undefined ? Effect.succeed(cached) : c.refresh(homedir()))),
)

/** Writes the build if it parses against the catalog and no other build has its name, and answers the build written. */
const saveBuild = (build: Build) =>
  Effect.gen(function* () {
    const store = yield* Store
    const builds = yield* store.builds()
    const parsed = Result.flatMap(parseBuild(build, yield* catalogForParse), (b) => checkNameFree(b, builds))
    if (Result.isFailure(parsed)) return yield* new BuildRejected({ message: describeLoadoutError(parsed.failure, 'build') })
    yield* store.saveBuild(parsed.success)
    return parsed.success
  })

export const handlers: Handlers = {
  'catalog.get': () => catalogForParse,
  'classes.list': () =>
    Effect.gen(function* () {
      const classes = yield* Effect.flatMap(Store, (s) => s.classes())
      const catalog = yield* Effect.result(catalogForParse)
      return classes.map((loadout) => {
        if (Result.isFailure(catalog)) return { loadout, problem: `The catalog could not be read: ${catalog.failure.message}` }
        const fitted = fitBuiltin(loadout, catalog.success)
        const parsed = parseLoadout(fitted, catalog.success)
        return { loadout: fitted, problem: Result.isFailure(parsed) ? describeLoadoutError(parsed.failure) : null }
      })
    }),
  /** Also renames: the id stays and only the name changes, so deploys and the record still find the class. */
  'classes.save': ({ loadout }) =>
    Effect.gen(function* () {
      const store = yield* Store
      const classes = yield* store.classes()
      const parsed = Result.flatMap(parseLoadout(loadout, yield* catalogForParse), (l) => checkNameFree(l, classes))
      if (Result.isFailure(parsed)) return yield* new ClassRejected({ message: describeLoadoutError(parsed.failure) })
      yield* store.saveClass(parsed.success)
      return null
    }),
  'classes.duplicate': ({ id }) =>
    Effect.gen(function* () {
      const store = yield* Store
      const classes = yield* store.classes()
      const source = classes.find((c) => c.id === id)
      if (source === undefined) return yield* new ClassNotFound({ id })
      const recorded = yield* store.recordedClassIds()
      const catalog = yield* Effect.result(catalogForParse)
      const fitted = Result.isSuccess(catalog) ? fitBuiltin(source, catalog.success) : source
      return duplicateLoadout(fitted, [...classes.map((c) => c.id), ...recorded], classes.map((c) => c.name))
    }),
  'classes.create': () =>
    Effect.gen(function* () {
      const store = yield* Store
      const classes = yield* store.classes()
      const recorded = yield* store.recordedClassIds()
      return newLoadout([...classes.map((c) => c.id), ...recorded], classes.map((c) => c.name))
    }),
  /** A built-in is refused by the store. The class's deploys stay in the record, and its workspaces keep their own copy. */
  'classes.delete': ({ id }) => Effect.flatMap(Store, (s) => s.deleteClass(id)).pipe(Effect.as(null)),
  'builds.list': () =>
    Effect.gen(function* () {
      const builds = yield* Effect.flatMap(Store, (s) => s.builds())
      const catalog = yield* Effect.result(catalogForParse)
      return builds.map((build) => {
        if (Result.isFailure(catalog)) return { build, problem: `The catalog could not be read: ${catalog.failure.message}` }
        const parsed = parseBuild(build, catalog.success)
        return { build, problem: Result.isFailure(parsed) ? describeLoadoutError(parsed.failure, 'build') : null }
      })
    }),
  /**
   * A build's id is never recorded anywhere: a class keeps a copy of the mounts, not the build. So unlike a class's, a
   * deleted build's id is free again.
   */
  'builds.create': ({ attachments }) =>
    Effect.gen(function* () {
      const builds = yield* Effect.flatMap(Store, (s) => s.builds())
      return yield* saveBuild(newBuild(attachments, builds.map((b) => b.id), builds.map((b) => b.name)))
    }),
  'builds.save': ({ build }) => saveBuild(build).pipe(Effect.as(null)),
  'builds.delete': ({ id }) => Effect.flatMap(Store, (s) => s.deleteBuild(id)).pipe(Effect.as(null)),
  'workspaces.list': () =>
    Effect.gen(function* () {
      const worktrees = yield* Worktrees
      const workspaces = yield* Effect.flatMap(Sessions, (s) => s.list())
      return yield* Effect.forEach(workspaces, (w) =>
        (w.state._tag === 'archived' ? Effect.succeed(null) : worktrees.changes(w.worktree).pipe(Effect.orElseSucceed(() => null))).pipe(
          Effect.map((now) => ({
            id: w.id,
            repo: w.repo,
            branch: now?.branch ?? w.branch,
            loadout: w.loadout,
            state: w.state._tag,
            diff: now === null ? null : totals(now.files),
          })),
        ),
      )
    }),
  'workspaces.deploy': ({ workspaceId, loadout, repo, briefing }) =>
    Effect.gen(function* () {
      const baseBranch = yield* Effect.flatMap(Worktrees, (w) => w.currentBranch(repo))
      const deployment = { loadout, repo, baseBranch, branch: BranchName.make(`loadout/${workspaceId}`), briefing }
      const state = yield* Effect.flatMap(Sessions, (s) => s.deploy({ id: workspaceId, deployment }))
      return state._tag
    }),
  'workspaces.archive': ({ workspaceId, confirmDirty }) =>
    Effect.gen(function* () {
      yield* Effect.flatMap(Sessions, (s) => s.archive(workspaceId, { confirmDirty }))
      const terminals = yield* Terminals
      terminals.kill(workspaceId)
      return null
    }),
  'workspaces.changes': ({ workspaceId }) =>
    Effect.gen(function* () {
      const w = yield* Effect.flatMap(Store, (s) => s.workspace(workspaceId))
      if (w === undefined || w.state._tag === 'archived') return []
      return yield* Effect.flatMap(Worktrees, (t) => t.changes(w.worktree)).pipe(Effect.map((now) => now.files))
    }),
  'workspaces.fork': ({ workspaceId, rowId, newWorkspaceId }) =>
    Effect.flatMap(Sessions, (s) => s.fork(workspaceId, rowId, newWorkspaceId)).pipe(Effect.as(null)),
  'session.send': ({ workspaceId, text }) => Effect.flatMap(Sessions, (s) => s.send(workspaceId, text)).pipe(Effect.map((s) => s._tag)),
  'session.interrupt': ({ workspaceId }) => Effect.flatMap(Sessions, (s) => s.interrupt(workspaceId)).pipe(Effect.as(null)),
  'session.answerPermission': ({ workspaceId, requestId, allow }) =>
    Effect.flatMap(Sessions, (s) => s.answerPermission(workspaceId, requestId, allow)).pipe(Effect.as(null)),
  'session.rollback': ({ workspaceId, rowId }) => Effect.flatMap(Sessions, (s) => s.rollback(workspaceId, rowId)).pipe(Effect.as(null)),
  'session.undoRollback': ({ workspaceId }) => Effect.flatMap(Sessions, (s) => s.undoRollback(workspaceId)).pipe(Effect.as(null)),
  'record.forClass': ({ id }) => Effect.flatMap(CombatRecord, (r) => r.forClass(id)),
  'record.forSkill': ({ skill }) => Effect.flatMap(CombatRecord, (r) => r.forSkill(skill)),
}

/** The errors that mean the user broke a rule. Their message comes from `describeLoadoutError`, so it reads as is. */
const refusals: ReadonlySet<unknown> = new Set(['ClassRejected', 'BuildRejected'])

function toCommandError(cause: Cause.Cause<unknown>): CommandError {
  const error = Cause.squash(cause)
  const { _tag, ...detail } = (typeof error === 'object' && error !== null ? error : {}) as { _tag?: unknown }
  // A tagged error's message is not an own enumerable field, so it is read on its own.
  const message = error instanceof Error && error.message !== '' ? error.message : JSON.stringify(detail)
  if (refusals.has(_tag)) return { _tag: 'refused', message }
  return { _tag: 'failed', error: typeof _tag === 'string' ? _tag : 'defect', message }
}

/** Decodes the command before any service sees it, runs its one handler, and wraps the outcome for IPC. */
export const dispatch = (raw: unknown): Effect.Effect<Envelope, never, Services> =>
  Effect.gen(function* () {
    const decoded = Schema.decodeUnknownResult(Command)(raw)
    if (Result.isFailure(decoded)) return { ok: false, error: { _tag: 'invalid', message: decoded.failure.message } } as const
    const command = decoded.success
    // The table is keyed by tag, so this handler takes exactly this command.
    const handler = handlers[command._tag] as (command: Command) => Effect.Effect<unknown, unknown, Services>
    const exit = yield* Effect.exit(handler(command))
    return Exit.isSuccess(exit) ? ({ ok: true, value: exit.value } as const) : ({ ok: false, error: toCommandError(exit.cause) } as const)
  })

