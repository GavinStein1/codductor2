import type { SDKMessage, SDKResultMessage } from '@anthropic-ai/claude-agent-sdk'
import type { ClassRecord, Rate, SkillRecord, WorkspaceId } from '@loadout/core/ipc'
import type { LoadoutId } from '@loadout/core/schema'
import { Context, Effect, Layer, Result, Schema } from 'effect'
import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { Store, type ClassCounts, type SkillCounts, type SkillFire, type UnsettledDeploy } from './store.js'

export type Observation = {
  readonly fires: ReadonlyArray<SkillFire>
  /**
   * From a result message: the dollars spent since the process's last result, and the round trips of the turn it ends.
   * `unpriced` is a stop that cut a request before its response started, which the SDK prices at nothing.
   */
  readonly result: { readonly spentUsd: number; readonly turns: number; readonly unpriced: boolean } | null
}

/** What a process has seen that the meaning of its next result depends on. Sessions keeps one per process. */
export type ProcessSoFar = {
  /** The SDK's running total at the process's last result. */
  readonly totalUsd: number
  /** A request to the model is out and its response has not started: the turn began, or a tool result went back. */
  readonly awaitingResponse: boolean
  /** The app asked the turn to stop, by Stop or the time limit. */
  readonly stopRequested: boolean
}

/**
 * Whether a request to the model is out with no response started, after `message`. Pure. A response starts with the
 * main thread's `message_start`. A request goes out when a tool result goes back. The app's own send also starts one.
 */
export function awaitsResponse(awaiting: boolean, message: SDKMessage): boolean {
  if (message.type === 'stream_event' && message.parent_tool_use_id === null && message.event.type === 'message_start') return false
  if (message.type === 'user' && message.parent_tool_use_id === null && typeof message.message.content !== 'string')
    return message.message.content.some((block) => block.type === 'tool_result') || awaiting
  return awaiting
}

/**
 * A stop that cut a request before its response started. The SDK prices a cut response from what had streamed, but a
 * request with no response gets no usage at all: its result reports nothing since the last result and no API time
 * (`scripts/sdk-probe.mjs --scenario interrupt-early`). A stop during a tool ends `aborted_tools`, with no request out.
 */
const unpricedStop = (result: SDKResultMessage, soFar: ProcessSoFar) =>
  soFar.stopRequested && soFar.awaitingResponse && result.subtype === 'error_during_execution' && result.terminal_reason === 'aborted_streaming'

/**
 * Seen on every result from SDK 0.3.332 (success, the two limits, interrupted, resumed) but not in its types: the
 * per-model usage since the process's previous result. On a resumed process's first result it excludes the total the
 * transcript carried over (`scripts/sdk-probe.mjs --scenario resume-cost`).
 */
const SinceLastResult = Schema.Struct({
  model_usage_since_last_result: Schema.Record(Schema.String, Schema.Struct({ costUSD: Schema.Number })),
})

/**
 * What one result adds to the workspace's spend. Pure.
 *
 * `total_cost_usd` alone cannot say. It is the process's running total, and a resumed process starts it from the total
 * its transcript saved, which a process that exited cleanly saved and a killed one did not. So the spend comes from
 * the usage since the last result. Without that field it is the rise in the running total since `previousTotalUsd`,
 * the process's previous result, which counts a carried-over total once more on a resumed process's first result.
 */
export function resultSpend(result: SDKResultMessage, previousTotalUsd: number): number {
  const since = Schema.decodeUnknownResult(SinceLastResult)(result)
  if (Result.isFailure(since)) return Math.max(0, result.total_cost_usd - previousTotalUsd)
  return Object.values(since.success.model_usage_since_last_result).reduce((sum, usage) => sum + usage.costUSD, 0)
}

const SkillInput = Schema.Struct({ skill: Schema.String })
const ReadInput = Schema.Struct({ file_path: Schema.String })
const skillFile = /\/skills\/([^/]+)\/SKILL\.md$/

/** What one SDK message adds to the combat record, given what its process has seen before it. Pure. */
export function observe(message: SDKMessage, soFar: ProcessSoFar): Observation {
  if (message.type === 'result')
    return { fires: [], result: { spentUsd: resultSpend(message, soFar.totalUsd), turns: message.num_turns, unpriced: unpricedStop(message, soFar) } }
  if (message.type !== 'assistant') return { fires: [], result: null }
  const fires: SkillFire[] = []
  for (const block of message.message.content) {
    if (block.type !== 'tool_use') continue
    if (block.name === 'Skill') {
      const input = Schema.decodeUnknownResult(SkillInput)(block.input)
      if (Result.isSuccess(input)) fires.push({ skill: input.success.skill, source: 'tool' })
    } else if (block.name === 'Read') {
      // A heuristic: Poteto mode loads a pstack skill by reading its SKILL.md.
      const input = Schema.decodeUnknownResult(ReadInput)(block.input)
      const name = Result.isSuccess(input) ? skillFile.exec(input.success.file_path)?.[1] : undefined
      if (name !== undefined) fires.push({ skill: name, source: 'file-read' })
    }
  }
  return { fires, result: null }
}

/** A share, or no data when there was nothing to share. Pure. */
export const rate = (hits: number, of: number): Rate => (of === 0 ? 'no-data' : hits / of)

/** Pure. A deploy whose merge state is unknown counts as a deploy, and not toward the merged rate. */
export const classRecord = (counts: ClassCounts): ClassRecord => ({
  deploys: counts.deploys,
  merged: counts.merged,
  mergedRate: rate(counts.merged, counts.settled),
  averageCostUsd: counts.averageCostUsd,
})

/** Pure. */
export const skillRecord = (counts: SkillCounts): SkillRecord => ({ ...counts, fireRate: rate(counts.fired, counts.mounted) })

/** A pull request as `gh pr view --json state,url` reports it. */
const PullRequest = Schema.fromJsonString(Schema.Struct({ url: Schema.String, state: Schema.Literals(['OPEN', 'MERGED', 'CLOSED']) }))
export type PullRequest = typeof PullRequest.Type

/** Finds a deploy's pull request. Undefined when there is none or it cannot be read. */
export type FindPullRequest = (deploy: UnsettledDeploy) => Effect.Effect<PullRequest | undefined>

/**
 * Asks gh: by the stored URL once one is known, else for the branch checked out in the worktree, since the session may
 * have switched it, else by the workspace's branch in its repo once the worktree is gone. A missing gh, a branch with no
 * pull request, a repo with no GitHub remote, or a call that takes over 10 s all read as undefined.
 */
export const ghPullRequest: FindPullRequest = (deploy) =>
  Effect.callback<string, unknown>((resume) => {
    const live = deploy.prUrl === null && existsSync(deploy.worktree)
    const child = execFile(
      'gh',
      ['pr', 'view', ...(deploy.prUrl !== null ? [deploy.prUrl] : live ? [] : [deploy.branch]), '--json', 'state,url'],
      { cwd: live ? deploy.worktree : deploy.repo, timeout: 10_000 },
      (error, stdout) => resume(error === null ? Effect.succeed(stdout) : Effect.fail(error)),
    )
    return Effect.sync(() => child.kill())
  }).pipe(
    Effect.flatMap((out) => Schema.decodeUnknownEffect(PullRequest)(out)),
    Effect.orElseSucceed(() => undefined),
  )

/** The Record service. Named for the combat record so it does not shadow TypeScript's `Record`. */
export class CombatRecord extends Context.Service<
  CombatRecord,
  {
    /** Keeps what one SDK message adds to the deploy's record. */
    readonly keep: (deployId: WorkspaceId, observation: Observation) => Effect.Effect<void>
    /** Reads the merge state of the class's unsettled pull requests, keeps what it learns, then aggregates. */
    readonly forClass: (id: LoadoutId) => Effect.Effect<ClassRecord>
    readonly forSkill: (skill: string) => Effect.Effect<SkillRecord>
  }
>()('loadout/Record') {
  /** Writes to the Store it is given, so tests give it a Store under a temporary root and their own pull requests. */
  static layerWith = (findPullRequest: FindPullRequest) =>
    Layer.effect(
      CombatRecord,
      Effect.map(Store, (store) =>
        CombatRecord.of({
          keep: (deployId, { fires, result }) =>
            Effect.andThen(
              fires.length === 0 ? Effect.void : store.addFires(deployId, fires),
              result === null ? Effect.void : store.recordResult(deployId, result),
            ),
          forClass: (id) =>
            store.unsettled(id).pipe(
              Effect.flatMap((deploys) =>
                Effect.forEach(
                  deploys,
                  (deploy) =>
                    Effect.flatMap(findPullRequest(deploy), (pr) =>
                      pr === undefined ? Effect.void : store.settle(deploy.id, { url: pr.url, merged: pr.state === 'OPEN' ? null : pr.state === 'MERGED' }),
                    ),
                  { concurrency: 8, discard: true },
                ),
              ),
              Effect.andThen(store.classCounts(id)),
              Effect.map(classRecord),
            ),
          forSkill: (skill) => Effect.map(store.skillCounts(skill), skillRecord),
        }),
      ),
    )
  static layer = CombatRecord.layerWith(ghPullRequest)
}
