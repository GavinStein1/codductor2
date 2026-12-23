import { Effect, Schema } from 'effect'
import { BranchName, Build, BuildId, Catalog, Loadout, LoadoutId, RepoPath, SkillName } from './schema.js'

export const WorkspaceId = Schema.NonEmptyString.pipe(Schema.brand('WorkspaceId'))
export type WorkspaceId = typeof WorkspaceId.Type
export const RowId = Schema.NonEmptyString.pipe(Schema.brand('RowId'))
export type RowId = typeof RowId.Type
export const PermissionRequestId = Schema.NonEmptyString.pipe(Schema.brand('PermissionRequestId'))
export type PermissionRequestId = typeof PermissionRequestId.Type

export const WorkspaceState = Schema.Literals(['creating', 'idle', 'running', 'needs-you', 'stopped', 'archived'])
export type WorkspaceState = typeof WorkspaceState.Type
export const StopReason = Schema.Literals(['success', 'max-turns', 'max-budget', 'time', 'interrupted', 'error'])
export type StopReason = typeof StopReason.Type

/** Lines added and removed in a worktree: the totals of its changed files. */
export const DiffStat = Schema.Struct({ added: Schema.Number, removed: Schema.Number })
export type DiffStat = typeof DiffStat.Type

/** One file's lines added and removed since the worktree's checked-out branch was created. */
export const FileChange = Schema.Struct({ path: Schema.String, added: Schema.Number, removed: Schema.Number })
export type FileChange = typeof FileChange.Type

export const totals = (files: ReadonlyArray<FileChange>): DiffStat => ({
  added: files.reduce((n, f) => n + f.added, 0),
  removed: files.reduce((n, f) => n + f.removed, 0),
})

/** Renderer to main, through the preload's `invoke(command)`. */
export const Command = Schema.TaggedUnion({
  'catalog.get': {},
  'classes.list': {},
  'classes.save': { loadout: Loadout },
  'classes.duplicate': { id: LoadoutId },
  'classes.create': {},
  'classes.delete': { id: LoadoutId },
  /**
   * Equipping a build needs no command of its own: the screen copies its attachments into the class's primary weapon
   * and saves the class through `classes.save`, whose parse judges them.
   */
  'builds.list': {},
  'builds.create': { attachments: Schema.Array(SkillName) },
  'builds.save': { build: Build },
  'builds.delete': { id: BuildId },
  'workspaces.list': {},
  /** The renderer picks the id, so it can subscribe before the first event. Main branches from the repo's current branch. */
  'workspaces.deploy': { workspaceId: WorkspaceId, loadout: Loadout, repo: RepoPath, briefing: Schema.String },
  /**
   * Removes the worktree and keeps the branch, and kills the workspace's terminal shell. A worktree with uncommitted
   * changes fails `DirtyWorktree` unless `confirmDirty`, and its shell keeps running.
   */
  'workspaces.archive': { workspaceId: WorkspaceId, confirmDirty: Schema.Boolean },
  'workspaces.changes': { workspaceId: WorkspaceId },
  /**
   * Starts a new workspace from the checkpoint of the message in `rowId`, on its own branch and worktree, with the chat
   * from before that message. The renderer picks the new id, as for a deploy. The source workspace is untouched.
   */
  'workspaces.fork': { workspaceId: WorkspaceId, rowId: RowId, newWorkspaceId: WorkspaceId },
  'session.send': { workspaceId: WorkspaceId, text: Schema.String },
  'session.interrupt': { workspaceId: WorkspaceId },
  'session.answerPermission': { workspaceId: WorkspaceId, requestId: PermissionRequestId, allow: Schema.Boolean },
  /** Puts the files back to the message's checkpoint and drops the message and every row after it. Refused while a turn runs. */
  'session.rollback': { workspaceId: WorkspaceId, rowId: RowId },
  /** Undoes the last rollback, until the next send or rollback. */
  'session.undoRollback': { workspaceId: WorkspaceId },
  'record.forClass': { id: LoadoutId },
  'record.forSkill': { skill: SkillName },
})
export type Command = typeof Command.Type

export type CommandTag = Command['_tag']

/**
 * A workspace as the sidebar shows it. `branch` is the one checked out in the worktree, or the one Loadout created when
 * the worktree is gone or on a detached HEAD. `diff` is null when the worktree is gone.
 */
export const WorkspaceItem = Schema.Struct({
  id: WorkspaceId,
  repo: RepoPath,
  branch: BranchName,
  loadout: Loadout,
  state: WorkspaceState,
  diff: Schema.NullOr(DiffStat),
})
export type WorkspaceItem = typeof WorkspaceItem.Type

/** A class as the loadouts screen shows it. `problem` names the parse rule it breaks against the catalog, or is null when it can deploy. */
export const ClassItem = Schema.Struct({ loadout: Loadout, problem: Schema.NullOr(Schema.String) })
export type ClassItem = typeof ClassItem.Type

/** A build as a screen shows it. `problem` names the parse rule it breaks against the catalog, or is null when it can be equipped. */
export const BuildItem = Schema.Struct({ build: Build, problem: Schema.NullOr(Schema.String) })
export type BuildItem = typeof BuildItem.Type

/** A share of deploys, or `'no-data'` when there were none to share. Never 0 percent and never NaN for an empty denominator. */
export const Rate = Schema.Union([Schema.Number, Schema.Literal('no-data')])
export type Rate = typeof Rate.Type

/** A class's combat record, over every deploy of it. */
export const ClassRecord = Schema.Struct({
  deploys: Schema.Number,
  /** Deploys whose pull request merged. */
  merged: Schema.Number,
  /** Merged, of the deploys whose pull request is known to have merged or closed. Open, missing, or unread ones are unknown. */
  mergedRate: Rate,
  /** Over the deploys that reported a cost. Null when none has. */
  averageCostUsd: Schema.NullOr(Schema.Number),
})
export type ClassRecord = typeof ClassRecord.Type

/** A skill's combat record as a mount, over every class. pstack skills counted by reading their SKILL.md are not mounts and not here. */
export const SkillRecord = Schema.Struct({
  /** Deploys whose class mounted the skill. */
  mounted: Schema.Number,
  /** Of those, the deploys where Claude fired it through the Skill tool at least once. */
  fired: Schema.Number,
  fireRate: Rate,
})
export type SkillRecord = typeof SkillRecord.Type

/** What each command answers with. A key missing here fails typecheck. */
export const Replies = {
  /** The cached catalog, or one read from a session when nothing is cached. */
  'catalog.get': Catalog,
  'classes.list': Schema.Array(ClassItem),
  /** Main parses the class against the catalog first, and a class that fails is not written. */
  'classes.save': Schema.Null,
  /** An unsaved copy under a free id, owned by the user. */
  'classes.duplicate': Loadout,
  /** A new class made from nothing, unsaved, under a free id, owned by the user. */
  'classes.create': Loadout,
  'classes.delete': Schema.Null,
  /** Every saved build, by id. A build whose file does not parse fails the list, as a class file does. */
  'builds.list': Schema.Array(BuildItem),
  /** A build of the given mounts, saved under the first free id and name (`build-1`, `Build 1`). Parsed as `builds.save` parses. */
  'builds.create': Build,
  /** Also renames: the id stays. Main parses the build against the catalog and refuses a name another build uses, and writes nothing if it fails. */
  'builds.save': Schema.Null,
  /** Deleting a build that is already gone changes nothing. Classes it was equipped on keep their mounts. */
  'builds.delete': Schema.Null,
  'workspaces.list': Schema.Array(WorkspaceItem),
  /** The state the briefing's turn ended in. */
  'workspaces.deploy': WorkspaceState,
  'workspaces.archive': Schema.Null,
  /** Empty for an archived or unknown workspace. */
  'workspaces.changes': Schema.Array(FileChange),
  /** A second fork with the same new id changes nothing. */
  'workspaces.fork': Schema.Null,
  /** The state the turn ended in. */
  'session.send': WorkspaceState,
  'session.interrupt': Schema.Null,
  'session.answerPermission': Schema.Null,
  'session.rollback': Schema.Null,
  'session.undoRollback': Schema.Null,
  /** Reads the merge state of the class's unsettled pull requests first. A read that fails leaves that deploy unknown. */
  'record.forClass': ClassRecord,
  'record.forSkill': SkillRecord,
} satisfies { readonly [K in CommandTag]: Schema.Top }
export type Reply<K extends CommandTag> = (typeof Replies)[K]['Type']

export const CommandError = Schema.TaggedUnion({
  /** The command did not decode. */
  invalid: { message: Schema.String },
  /** The user broke a rule. `message` is already worded for a screen. */
  refused: { message: Schema.String },
  /** The engine failed. `error` is its tag, which a message made of the error's fields needs to make sense. */
  failed: { error: Schema.String, message: Schema.String },
})
export type CommandError = typeof CommandError.Type

/** What crosses IPC for one `invoke`. The value is decoded with the command's reply schema. */
export const Envelope = Schema.Union([
  Schema.Struct({ ok: Schema.Literal(true), value: Schema.Unknown }),
  Schema.Struct({ ok: Schema.Literal(false), error: CommandError }),
])
export type Envelope = typeof Envelope.Type

export const ChatRow = Schema.TaggedUnion({
  /**
   * `checkpoint` is true when the worktree was saved just before the message was sent, so it can be rolled back or
   * forked from. Rows stored before checkpoints existed decode as false.
   */
  user: { id: RowId, text: Schema.String, checkpoint: Schema.Boolean.pipe(Schema.withDecodingDefaultKey(Effect.succeed(false))) },
  /** Streams in: appended empty, grown by `row-updated`, and `done` once the full block arrived. */
  'assistant-text': { id: RowId, text: Schema.String, done: Schema.Boolean },
  tool: { id: RowId, name: Schema.String, input: Schema.Unknown, done: Schema.Boolean },
  secondary: { id: RowId, taskId: Schema.String, description: Schema.String, done: Schema.Boolean },
  permission: {
    id: RowId,
    requestId: PermissionRequestId,
    toolName: Schema.String,
    input: Schema.Unknown,
    answer: Schema.NullOr(Schema.Literals(['allow', 'deny'])),
  },
  stopped: { id: RowId, reason: StopReason },
})
export type ChatRow = typeof ChatRow.Type

/** Main to renderer, one stream per workspace through the preload's `subscribe(workspaceId, onEvent)`. */
export const WorkspaceEvent = Schema.TaggedUnion({
  'state-changed': { state: WorkspaceState },
  'row-appended': { row: ChatRow },
  'row-updated': { row: ChatRow },
  'permission-asked': { requestId: PermissionRequestId, toolName: Schema.String, input: Schema.Unknown },
  /**
   * The ammo the current allowance has used, and the workspace's totals. A stop ends the process, and the next one
   * gets the class's limits afresh, so the allowance starts again at zero while the totals keep counting.
   *
   * `costUsd` and `elapsedMs` are this process's spend and running time, which the dollar and time limits apply to.
   * `turns` is the round trips of the latest turn: the SDK's turn limit applies to each message on its own.
   * `unpricedStops` counts the stops that cut a request before its response started, which the SDK prices at nothing.
   * While it is above zero, the totals are a lower bound.
   */
  'ammo-updated': {
    costUsd: Schema.Number,
    turns: Schema.Number,
    elapsedMs: Schema.Number,
    totalCostUsd: Schema.Number,
    totalTurns: Schema.Number,
    unpricedStops: Schema.Number,
  },
  stopped: { reason: StopReason },
  /** Every row the chat shows now, replacing what it showed: a rollback or its undo rewrote the chat. */
  'chat-reset': { rows: Schema.Array(ChatRow) },
  /**
   * Whether the workspace has a rollback that can be undone. True after a rollback; false after its undo and after the
   * send that discards it.
   */
  'undo-changed': { undoable: Schema.Boolean },
})
export type WorkspaceEvent = typeof WorkspaceEvent.Type

const Cells = Schema.Int.pipe(Schema.check(Schema.isGreaterThanOrEqualTo(1)))

/** A terminal's size in character cells. */
export const TerminalSize = Schema.Struct({ cols: Cells, rows: Cells })
export type TerminalSize = typeof TerminalSize.Type

/**
 * Renderer to main, for one open terminal view, through the preload's `openTerminal(workspaceId, size, onEvent)`.
 * Main runs one shell per workspace in its worktree, so the renderer never names a path.
 */
export const TerminalInput = Schema.TaggedUnion({
  write: { data: Schema.String },
  resize: { cols: Cells, rows: Cells },
})
export type TerminalInput = typeof TerminalInput.Type

/** Main to renderer, for one open terminal view. A view that attaches to a running shell gets its output so far first. `failed` and `exited` end the view. */
export const TerminalEvent = Schema.TaggedUnion({
  data: { chunk: Schema.String },
  exited: { exitCode: Schema.Number },
  failed: { message: Schema.String },
})
export type TerminalEvent = typeof TerminalEvent.Type
