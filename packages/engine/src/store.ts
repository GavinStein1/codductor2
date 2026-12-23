import { builtins } from '@loadout/core/builtins'
import { ChatRow, RowId, StopReason, WorkspaceId, WorkspaceState } from '@loadout/core/ipc'
import { BranchName, Build, BuildId, Loadout, LoadoutId, RepoPath } from '@loadout/core/schema'
import { Context, Effect, Layer, Schema } from 'effect'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import type { SessionState } from './machine.js'
import { SnapshotId } from './worktrees.js'

export type Workspace = {
  readonly id: WorkspaceId
  readonly repo: RepoPath
  readonly branch: BranchName
  readonly worktree: string
  readonly loadout: Loadout
  /** Chosen at deploy, before any process runs, so a crash never loses it. */
  readonly sessionId: string
  readonly state: SessionState
  readonly createdAt: number
  /**
   * The transcript entry the next process resumes at, set by a rollback and cleared once a process has added to the
   * transcript after it. Null resumes the transcript where it ends.
   */
  readonly resumeAt: string | null
}

/** A new workspace has no resume point. */
export type NewWorkspace = Omit<Workspace, 'resumeAt'>

/** The worktree as it was before a user message, saved when it was sent. `promptUuid` is that message's uuid in the transcript. */
export type Checkpoint = { readonly rowId: RowId; readonly promptUuid: string; readonly snapshot: SnapshotId }

/** What undoing a workspace's last rollback puts back: the worktree, the resume point, and the chat as they were before it. */
export type Undo = { readonly snapshot: SnapshotId; readonly resumeAt: string | null; readonly rows: ReadonlyArray<ChatRow> }

/** Everything a rollback or its undo writes. `undo` is the rollback that can be undone next, or null for none. */
export type Rewind = {
  readonly rows: ReadonlyArray<ChatRow>
  readonly resumeAt: string | null
  readonly state: SessionState
  readonly undo: Undo | null
}

/** A workspace with its deploy's totals over every process it ran. In PR2 a workspace has exactly one deploy, with the same id. */
export type WorkspaceSummary = Workspace & {
  readonly costUsd: number | null
  readonly turns: number | null
  /** Stops that cut a request the SDK never priced. While above zero, `costUsd` is a lower bound. */
  readonly unpricedStops: number
}

export type SkillFire = { readonly skill: string; readonly source: 'tool' | 'file-read' }

/** A deploy whose pull request has not been seen merged or closed. `prUrl` is null until one is found. */
export type UnsettledDeploy = {
  readonly id: WorkspaceId
  readonly repo: RepoPath
  readonly branch: BranchName
  readonly worktree: string
  readonly prUrl: string | null
}

/** What the store aggregates for one class. The Record turns it into rates. */
export type ClassCounts = {
  readonly deploys: number
  readonly merged: number
  /** Deploys whose pull request is known to have merged or closed. */
  readonly settled: number
  readonly averageCostUsd: number | null
}

/** What the store aggregates for one skill: deploys that mounted it, and of those, deploys with at least one Skill tool fire. */
export type SkillCounts = { readonly mounted: number; readonly fired: number }

export class ClassFileInvalid extends Schema.TaggedError<ClassFileInvalid>()('ClassFileInvalid', {
  file: Schema.String,
  message: Schema.String,
}) {}
export class BuildFileInvalid extends Schema.TaggedError<BuildFileInvalid>()('BuildFileInvalid', {
  file: Schema.String,
  message: Schema.String,
}) {}
export class ReadOnlyClass extends Schema.TaggedError<ReadOnlyClass>()('ReadOnlyClass', { id: LoadoutId }) {}

export class Store extends Context.Service<
  Store,
  {
    readonly workspace: (id: WorkspaceId) => Effect.Effect<WorkspaceSummary | undefined>
    readonly workspaces: () => Effect.Effect<ReadonlyArray<WorkspaceSummary>>
    /**
     * Inserts the workspace and its deploy row, with the chat and checkpoints it starts with, a fork's say. A second
     * insert with the same id changes nothing.
     */
    readonly insertWorkspace: (
      workspace: NewWorkspace,
      start?: { readonly rows: ReadonlyArray<ChatRow>; readonly checkpoints: ReadonlyArray<Checkpoint> },
    ) => Effect.Effect<void>
    readonly setState: (id: WorkspaceId, state: SessionState) => Effect.Effect<void>
    /** Appends the row to the workspace's chat, or replaces the row with its id where it stands. */
    readonly saveRow: (id: WorkspaceId, row: ChatRow) => Effect.Effect<void>
    /** The workspace's chat as last shown, in arrival order, over every process and every run of the app. */
    readonly chatRows: (id: WorkspaceId) => Effect.Effect<ReadonlyArray<ChatRow>>
    /** Saves the checkpoint for a user row, replacing any it had. */
    readonly saveCheckpoint: (id: WorkspaceId, checkpoint: Checkpoint) => Effect.Effect<void>
    readonly checkpoint: (id: WorkspaceId, rowId: RowId) => Effect.Effect<Checkpoint | undefined>
    readonly checkpoints: (id: WorkspaceId) => Effect.Effect<ReadonlyArray<Checkpoint>>
    /** The workspace's undoable rollback, if it has one. */
    readonly undo: (id: WorkspaceId) => Effect.Effect<Undo | undefined>
    /** Forgets the workspace's undoable rollback. Answers whether there was one. */
    readonly discardUndo: (id: WorkspaceId) => Effect.Effect<boolean>
    /** Replaces the workspace's chat and sets its resume point, state, and undoable rollback, all in one transaction. */
    readonly rewind: (id: WorkspaceId, rewind: Rewind) => Effect.Effect<void>
    readonly clearResumeAt: (id: WorkspaceId) => Effect.Effect<void>
    /** Adds one result's spend and round trips to the deploy's totals, which span every process the workspace ran. */
    readonly recordResult: (deployId: WorkspaceId, result: { spentUsd: number; turns: number; unpriced: boolean }) => Effect.Effect<void>
    readonly addFires: (deployId: WorkspaceId, fires: ReadonlyArray<SkillFire>) => Effect.Effect<void>
    /** The class's deploys whose merge state is not yet known. */
    readonly unsettled: (classId: LoadoutId) => Effect.Effect<ReadonlyArray<UnsettledDeploy>>
    /** Stores the deploy's pull request. `merged` is true or false once it merged or closed, and stays null while it is open. */
    readonly settle: (deployId: WorkspaceId, pr: { readonly url: string; readonly merged: boolean | null }) => Effect.Effect<void>
    readonly classCounts: (classId: LoadoutId) => Effect.Effect<ClassCounts>
    /** Every class id with a deploy on record, a deleted class's included. A new class must not take one, or it would inherit that record. */
    readonly recordedClassIds: () => Effect.Effect<ReadonlyArray<string>>
    readonly skillCounts: (skill: string) => Effect.Effect<SkillCounts>
    /** Built-in classes, then the user's class files. */
    readonly classes: () => Effect.Effect<ReadonlyArray<Loadout>, ClassFileInvalid>
    readonly saveClass: (loadout: Loadout) => Effect.Effect<void, ReadOnlyClass>
    /** Removes a user class's file. Deleting one that is already gone changes nothing. */
    readonly deleteClass: (id: LoadoutId) => Effect.Effect<void, ReadOnlyClass>
    /** The user's build files, by id. There are no built-in builds. */
    readonly builds: () => Effect.Effect<ReadonlyArray<Build>, BuildFileInvalid>
    readonly saveBuild: (build: Build) => Effect.Effect<void>
    /** Removes a build's file. Deleting one that is already gone changes nothing. */
    readonly deleteBuild: (id: BuildId) => Effect.Effect<void>
  }
>()('loadout/Store') {
  static layer = (root: string) => Layer.effect(Store, open(join(root, 'loadout.db'), root))
  /** An in-memory database and fresh classes and builds folders. */
  static layerTest = Layer.effect(
    Store,
    Effect.suspend(() => open(':memory:', mkdtempSync(join(tmpdir(), 'loadout-store-')))),
  )
}

const schema = `
  CREATE TABLE IF NOT EXISTS workspaces (
    id TEXT PRIMARY KEY, repo TEXT NOT NULL, branch TEXT NOT NULL, worktree TEXT NOT NULL,
    loadout_json TEXT NOT NULL, session_id TEXT NOT NULL, state TEXT NOT NULL, created_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS deploys (
    id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL REFERENCES workspaces(id), class_id TEXT NOT NULL,
    cost_usd REAL, turns INTEGER, stop_reason TEXT, pr_url TEXT, merged INTEGER, ended_at INTEGER
  );
  CREATE TABLE IF NOT EXISTS skill_fires (
    deploy_id TEXT NOT NULL REFERENCES deploys(id), skill TEXT NOT NULL, source TEXT NOT NULL, tokens INTEGER
  );
`

/**
 * Migrations by `user_version`, each run once and in order. PR2's databases are at version 0.
 *
 * 1. The skills each deploy's class mounted, so a fire rate has its denominator. The class file can change after a deploy,
 *    so the mounts are copied from the deploy's own snapshot of its class, `workspaces.loadout_json`. The indexes serve
 *    `classCounts` and `skillCounts`.
 * 2. A count of the deploy's stops that cut a request before its response started, which the SDK prices at nothing.
 * 3. Each workspace's chat rows, so its chat survives a restart. `seq` keeps arrival order, and an update to a row keeps its place.
 * 4. Checkpoints (PR32): the snapshot taken before each user message, the one rollback per workspace that can be undone,
 *    and the transcript entry the next process resumes at after a rollback.
 */
const migrations = [
  `
  CREATE TABLE IF NOT EXISTS deploy_mounts (
    skill TEXT NOT NULL, deploy_id TEXT NOT NULL REFERENCES deploys(id), PRIMARY KEY (skill, deploy_id)
  ) WITHOUT ROWID;
  INSERT OR IGNORE INTO deploy_mounts (skill, deploy_id)
    SELECT m.value, w.id FROM workspaces w, json_each(w.loadout_json, '$.primary.attachments') m;
  CREATE INDEX IF NOT EXISTS deploys_by_class ON deploys (class_id, merged, cost_usd);
  CREATE INDEX IF NOT EXISTS skill_fires_by_deploy ON skill_fires (deploy_id, skill, source);
  `,
  `ALTER TABLE deploys ADD COLUMN unpriced_stops INTEGER NOT NULL DEFAULT 0;`,
  `
  CREATE TABLE IF NOT EXISTS chat_rows (
    workspace_id TEXT NOT NULL REFERENCES workspaces(id), seq INTEGER NOT NULL, row_id TEXT NOT NULL, row_json TEXT NOT NULL,
    PRIMARY KEY (workspace_id, seq)
  ) WITHOUT ROWID;
  CREATE UNIQUE INDEX IF NOT EXISTS chat_rows_by_id ON chat_rows (workspace_id, row_id);
  `,
  `
  ALTER TABLE workspaces ADD COLUMN resume_at TEXT;
  CREATE TABLE IF NOT EXISTS checkpoints (
    workspace_id TEXT NOT NULL REFERENCES workspaces(id), row_id TEXT NOT NULL, prompt_uuid TEXT NOT NULL, snapshot TEXT NOT NULL,
    PRIMARY KEY (workspace_id, row_id)
  ) WITHOUT ROWID;
  CREATE TABLE IF NOT EXISTS undos (
    workspace_id TEXT PRIMARY KEY REFERENCES workspaces(id), snapshot TEXT NOT NULL, resume_at TEXT, rows_json TEXT NOT NULL
  );
  `,
]

/** The two record queries, served by migration 1's indexes. Exported so the perf driver can ask SQLite for their plans. */
export const recordSql = {
  classCounts: `SELECT count(*) AS deploys, coalesce(sum(merged), 0) AS merged, count(merged) AS settled, avg(cost_usd) AS averageCostUsd
    FROM deploys WHERE class_id = ?`,
  /** A deploy counts once however often it fired the skill, and only a Skill tool fire counts. */
  skillCounts: `SELECT count(*) AS mounted, coalesce(sum(EXISTS (
      SELECT 1 FROM skill_fires f WHERE f.deploy_id = m.deploy_id AND f.skill = m.skill AND f.source = 'tool'
    )), 0) AS fired
    FROM deploy_mounts m WHERE m.skill = ?`,
}

function migrate(db: DatabaseSync) {
  const { user_version } = db.prepare('PRAGMA user_version').get() as { user_version: number }
  for (const [i, sql] of migrations.entries()) {
    if (i < user_version) continue
    db.exec('BEGIN IMMEDIATE')
    try {
      db.exec(sql)
      db.exec(`PRAGMA user_version = ${i + 1}`)
      db.exec('COMMIT')
    } catch (e) {
      db.exec('ROLLBACK')
      throw e
    }
  }
}

const Row = Schema.Struct({
  id: WorkspaceId,
  repo: RepoPath,
  branch: BranchName,
  worktree: Schema.String,
  loadout_json: Schema.fromJsonString(Loadout),
  session_id: Schema.String,
  state: WorkspaceState,
  created_at: Schema.Number,
  cost_usd: Schema.NullOr(Schema.Number),
  turns: Schema.NullOr(Schema.Number),
  stop_reason: Schema.NullOr(StopReason),
  unpriced_stops: Schema.Number,
  resume_at: Schema.NullOr(Schema.String),
})
const decodeRow = Schema.decodeUnknownSync(Row)
const decodeChatRow = Schema.decodeUnknownSync(Schema.fromJsonString(ChatRow))
const decodeChatRows = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Array(ChatRow)))
const decodeCheckpoint = Schema.decodeUnknownSync(Schema.Struct({ rowId: RowId, promptUuid: Schema.String, snapshot: SnapshotId }))
const decodeClass = Schema.decodeUnknownSync(Schema.fromJsonString(Loadout))
const decodeBuild = Schema.decodeUnknownSync(Schema.fromJsonString(Build))
const decodeUnsettled = Schema.decodeUnknownSync(
  Schema.Struct({ id: WorkspaceId, repo: RepoPath, branch: BranchName, worktree: Schema.String, prUrl: Schema.NullOr(Schema.String) }),
)

/** Permission requests are not stored: a restarted process reconciles any busy workspace from evidence. */
function fromRow(row: unknown): WorkspaceSummary {
  const r = decodeRow(row)
  const state: SessionState =
    r.state === 'stopped'
      ? { _tag: 'stopped', reason: r.stop_reason ?? 'error' }
      : r.state === 'needs-you'
        ? { _tag: 'needs-you', requests: [] }
        : { _tag: r.state }
  return {
    id: r.id,
    repo: r.repo,
    branch: r.branch,
    worktree: r.worktree,
    loadout: r.loadout_json,
    sessionId: r.session_id,
    state,
    createdAt: r.created_at,
    resumeAt: r.resume_at,
    costUsd: r.cost_usd,
    turns: r.turns,
    unpricedStops: r.unpriced_stops,
  }
}

const select = `SELECT w.*, d.cost_usd, d.turns, d.stop_reason, d.unpriced_stops FROM workspaces w JOIN deploys d ON d.id = w.id`

/** Writes `contents` beside `path`, then renames it into place, so a reader never sees half a file. */
export function writeAtomic(path: string, contents: string) {
  const temp = `${path}.${process.pid}.tmp`
  writeFileSync(temp, contents)
  renameSync(temp, path)
}

/** Every `.json` file in `dir`, decoded, in file name order. A file that does not decode fails the read, naming it. */
function readFolder<A, E>(dir: string, decode: (json: string) => A, invalid: (file: string, message: string) => E) {
  return Effect.forEach(
    readdirSync(dir).filter((f) => f.endsWith('.json')).sort(),
    (f) => Effect.try({ try: () => decode(readFileSync(join(dir, f), 'utf8')), catch: (e) => invalid(join(dir, f), String(e)) }),
  )
}

/** Runs `body` in one write transaction. */
function inTransaction(db: DatabaseSync, body: () => void) {
  db.exec('BEGIN IMMEDIATE')
  try {
    body()
    db.exec('COMMIT')
  } catch (e) {
    db.exec('ROLLBACK')
    throw e
  }
}

/** `root` holds a `classes` and a `builds` folder, one JSON file per class or build, named by its id. */
function open(file: string, root: string) {
  const classesDir = join(root, 'classes')
  const buildsDir = join(root, 'builds')
  return Effect.acquireRelease(
    Effect.sync(() => {
      mkdirSync(classesDir, { recursive: true })
      mkdirSync(buildsDir, { recursive: true })
      // Two processes may open the file at once. The timeout must be set before the first statement that locks.
      const db = new DatabaseSync(file, { timeout: 5000 })
      db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;')
      db.exec(schema)
      migrate(db)
      return db
    }),
    (db) => Effect.sync(() => db.close()),
  ).pipe(
    Effect.map((db) => {
      const builtinIds = new Set<string>(builtins.map((c) => c.id))
      const setState = (id: WorkspaceId, state: SessionState) => {
        db.prepare(`UPDATE workspaces SET state = ? WHERE id = ?`).run(state._tag, id)
        if (state._tag === 'stopped')
          db.prepare(`UPDATE deploys SET stop_reason = ?, ended_at = ? WHERE id = ?`).run(state.reason, Date.now(), id)
      }
      const insertRows = (id: WorkspaceId, rows: ReadonlyArray<ChatRow>) => {
        const insert = db.prepare(`INSERT INTO chat_rows (workspace_id, seq, row_id, row_json) VALUES (?, ?, ?, ?)`)
        rows.forEach((row, seq) => insert.run(id, seq, row.id, JSON.stringify(row)))
      }
      const saveCheckpoint = (id: WorkspaceId, c: Checkpoint) =>
        db
          .prepare(`INSERT OR REPLACE INTO checkpoints (workspace_id, row_id, prompt_uuid, snapshot) VALUES (?, ?, ?, ?)`)
          .run(id, c.rowId, c.promptUuid, c.snapshot)
      const checkpointColumns = `row_id AS rowId, prompt_uuid AS promptUuid, snapshot`
      return Store.of({
        workspace: (id) =>
          Effect.sync(() => {
            const row = db.prepare(`${select} WHERE w.id = ?`).get(id)
            return row === undefined ? undefined : fromRow(row)
          }),
        workspaces: () => Effect.sync(() => db.prepare(`${select} ORDER BY w.created_at, w.id`).all().map(fromRow)),
        insertWorkspace: (w, start = { rows: [], checkpoints: [] }) =>
          Effect.sync(() =>
            inTransaction(db, () => {
              const inserted = db
                .prepare(
                  `INSERT OR IGNORE INTO workspaces (id, repo, branch, worktree, loadout_json, session_id, state, created_at)
                     VALUES (:id, :repo, :branch, :worktree, :loadout, :session, :state, :created)`,
                )
                .run({
                id: w.id,
                repo: w.repo,
                branch: w.branch,
                worktree: w.worktree,
                loadout: JSON.stringify(w.loadout),
                session: w.sessionId,
                state: w.state._tag,
                  created: w.createdAt,
                })
              if (inserted.changes === 0) return
              db.prepare(`INSERT OR IGNORE INTO deploys (id, workspace_id, class_id) VALUES (?, ?, ?)`).run(w.id, w.id, w.loadout.id)
              const mount = db.prepare(`INSERT OR IGNORE INTO deploy_mounts (skill, deploy_id) VALUES (?, ?)`)
              for (const skill of w.loadout.primary.attachments) mount.run(skill, w.id)
              insertRows(w.id, start.rows)
              for (const c of start.checkpoints) saveCheckpoint(w.id, c)
            }),
          ),
        setState: (id, state) => Effect.sync(() => setState(id, state)),
        saveRow: (id, row) =>
          Effect.sync(() => {
            db.prepare(
              `INSERT INTO chat_rows (workspace_id, seq, row_id, row_json)
                 VALUES (:id, (SELECT coalesce(max(seq), -1) + 1 FROM chat_rows WHERE workspace_id = :id), :rowId, :json)
               ON CONFLICT (workspace_id, row_id) DO UPDATE SET row_json = excluded.row_json`,
            ).run({ id, rowId: row.id, json: JSON.stringify(row) })
          }),
        chatRows: (id) =>
          Effect.sync(() =>
            (db.prepare(`SELECT row_json FROM chat_rows WHERE workspace_id = ? ORDER BY seq`).all(id) as Array<{ row_json: string }>).map((r) =>
              decodeChatRow(r.row_json),
            ),
          ),
        saveCheckpoint: (id, checkpoint) => Effect.sync(() => void saveCheckpoint(id, checkpoint)),
        checkpoint: (id, rowId) =>
          Effect.sync(() => {
            const row = db.prepare(`SELECT ${checkpointColumns} FROM checkpoints WHERE workspace_id = ? AND row_id = ?`).get(id, rowId)
            return row === undefined ? undefined : decodeCheckpoint(row)
          }),
        checkpoints: (id) =>
          Effect.sync(() => db.prepare(`SELECT ${checkpointColumns} FROM checkpoints WHERE workspace_id = ?`).all(id).map((row) => decodeCheckpoint(row))),
        undo: (id) =>
          Effect.sync(() => {
            const row = db.prepare(`SELECT snapshot, resume_at, rows_json FROM undos WHERE workspace_id = ?`).get(id) as
              | { snapshot: string; resume_at: string | null; rows_json: string }
              | undefined
            return row === undefined ? undefined : { snapshot: SnapshotId.make(row.snapshot), resumeAt: row.resume_at, rows: decodeChatRows(row.rows_json) }
          }),
        discardUndo: (id) => Effect.sync(() => db.prepare(`DELETE FROM undos WHERE workspace_id = ?`).run(id).changes > 0),
        rewind: (id, { rows, resumeAt, state, undo }) =>
          Effect.sync(() =>
            inTransaction(db, () => {
              db.prepare(`DELETE FROM chat_rows WHERE workspace_id = ?`).run(id)
              insertRows(id, rows)
              db.prepare(`UPDATE workspaces SET resume_at = ? WHERE id = ?`).run(resumeAt, id)
              setState(id, state)
              if (undo === null) db.prepare(`DELETE FROM undos WHERE workspace_id = ?`).run(id)
              else
                db.prepare(`INSERT OR REPLACE INTO undos (workspace_id, snapshot, resume_at, rows_json) VALUES (?, ?, ?, ?)`).run(
                  id,
                  undo.snapshot,
                  undo.resumeAt,
                  JSON.stringify(undo.rows),
                )
            }),
          ),
        clearResumeAt: (id) => Effect.sync(() => void db.prepare(`UPDATE workspaces SET resume_at = NULL WHERE id = ?`).run(id)),
        recordResult: (deployId, { spentUsd, turns, unpriced }) =>
          Effect.sync(() => {
            db.prepare(
              `UPDATE deploys SET cost_usd = coalesce(cost_usd, 0) + ?, turns = coalesce(turns, 0) + ?, unpriced_stops = unpriced_stops + ? WHERE id = ?`,
            ).run(spentUsd, turns, Number(unpriced), deployId)
          }),
        addFires: (deployId, fires) =>
          Effect.sync(() => {
            const insert = db.prepare(`INSERT INTO skill_fires (deploy_id, skill, source) VALUES (?, ?, ?)`)
            for (const f of fires) insert.run(deployId, f.skill, f.source)
          }),
        unsettled: (classId) =>
          Effect.sync(() =>
            db
              .prepare(
                `SELECT d.id, w.repo, w.branch, w.worktree, d.pr_url AS prUrl FROM deploys d JOIN workspaces w ON w.id = d.workspace_id
                 WHERE d.class_id = ? AND d.merged IS NULL`,
              )
              .all(classId)
              .map((row) => decodeUnsettled(row)),
          ),
        settle: (deployId, { url, merged }) =>
          Effect.sync(() => {
            db.prepare(`UPDATE deploys SET pr_url = ?, merged = ? WHERE id = ?`).run(url, merged === null ? null : Number(merged), deployId)
          }),
        classCounts: (classId) => Effect.sync(() => db.prepare(recordSql.classCounts).get(classId) as ClassCounts),
        skillCounts: (skill) => Effect.sync(() => db.prepare(recordSql.skillCounts).get(skill) as SkillCounts),
        recordedClassIds: () =>
          Effect.sync(() => (db.prepare('SELECT DISTINCT class_id FROM deploys').all() as Array<{ class_id: string }>).map((r) => r.class_id)),
        classes: () =>
          readFolder(classesDir, decodeClass, (file, message) => new ClassFileInvalid({ file, message })).pipe(
            Effect.map((user) => [...builtins, ...user]),
          ),
        saveClass: (loadout) =>
          builtinIds.has(loadout.id) || loadout.source === 'builtin'
            ? Effect.fail(new ReadOnlyClass({ id: loadout.id }))
            : Effect.sync(() => writeAtomic(join(classesDir, `${loadout.id}.json`), JSON.stringify(loadout, null, 2))),
        deleteClass: (id) =>
          builtinIds.has(id)
            ? Effect.fail(new ReadOnlyClass({ id }))
            : Effect.sync(() => rmSync(join(classesDir, `${id}.json`), { force: true })),
        builds: () => readFolder(buildsDir, decodeBuild, (file, message) => new BuildFileInvalid({ file, message })),
        saveBuild: (build) => Effect.sync(() => writeAtomic(join(buildsDir, `${build.id}.json`), JSON.stringify(build, null, 2))),
        deleteBuild: (id) => Effect.sync(() => rmSync(join(buildsDir, `${id}.json`), { force: true })),
      })
    }),
  )
}
