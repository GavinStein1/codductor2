import type { SDKMessage } from '@anthropic-ai/claude-agent-sdk'
import { builtins } from '@loadout/core/builtins'
import { WorkspaceId } from '@loadout/core/ipc'
import { BranchName, RepoPath, type LoadoutId } from '@loadout/core/schema'
import { Effect, Layer } from 'effect'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { describe, expect, it } from 'vitest'
import { tempRepo, tempRoot } from './fixtures/repo.js'
import { awaitsResponse, classRecord, CombatRecord, ghPullRequest, observe, resultSpend, skillRecord, type ProcessSoFar, type PullRequest } from './record.js'
import { Store, type NewWorkspace } from './store.js'

const recorded: SDKMessage[] = readFileSync(new URL('./fixtures/subagent-turn.jsonl', import.meta.url), 'utf8')
  .trim()
  .split('\n')
  .map((line) => JSON.parse(line))

/** Two processes of one Haiku session: A took two turns and exited cleanly, then B resumed it for two more. */
const resumed: { process: 'A' | 'B'; message: Extract<SDKMessage, { type: 'result' }> }[] = readFileSync(
  new URL('./fixtures/resume-results.jsonl', import.meta.url),
  'utf8',
)
  .trim()
  .split('\n')
  .map((line) => JSON.parse(line))

/** Five Haiku turns stopped by interrupt(), captured by sdk-probe.mjs, with text deltas left out. */
const interruptedTurns: { case: string; message: SDKMessage }[] = readFileSync(new URL('./fixtures/interrupted-turns.jsonl', import.meta.url), 'utf8')
  .trim()
  .split('\n')
  .map((line) => JSON.parse(line))
const turnOf = (name: string) => interruptedTurns.filter((t) => t.case === name).map((t) => t.message)

const fresh: ProcessSoFar = { totalUsd: 0, awaitingResponse: false, stopRequested: false }

const toolCall = (name: string, input: unknown) =>
  ({
    type: 'assistant',
    uuid: 'u1',
    session_id: 's',
    parent_tool_use_id: null,
    message: { content: [{ type: 'tool_use', id: 't1', name, input }] },
  }) as unknown as SDKMessage

describe('observe', () => {
  it('a Skill tool call fires that skill, from the tool', () => {
    expect(observe(toolCall('Skill', { skill: 'code-review' }), fresh).fires).toEqual([{ skill: 'code-review', source: 'tool' }])
  })

  it('reading a SKILL.md fires the skill its folder names, from a file read', () => {
    const read = toolCall('Read', { file_path: '/Users/x/.claude/plugins/cache/pstack/0.15.49/skills/unslop/SKILL.md' })
    expect(observe(read, fresh).fires).toEqual([{ skill: 'unslop', source: 'file-read' }])
  })

  it('reading any other file fires nothing', () => {
    expect(observe(toolCall('Read', { file_path: '/repo/skills/notes.md' }), fresh).fires).toEqual([])
  })

  it('a recorded turn yields its spend and turns from the result, and no fires', () => {
    const observations = recorded.map((m) => observe(m, fresh))
    expect(observations.flatMap((o) => o.fires)).toEqual([])
    expect(observations.flatMap((o) => (o.result === null ? [] : [o.result]))).toEqual([{ spentUsd: 0.015561054999999999, turns: 3, unpriced: false }])
  })
})

describe('observe, on turns the app stopped', () => {
  /** The turn's result as observe sees it after the app's send and a requested stop, folding the messages before it. */
  function resultOf(messages: ReadonlyArray<SDKMessage>, stopRequested = true) {
    let soFar: ProcessSoFar = { totalUsd: 0, awaitingResponse: true, stopRequested }
    for (const m of messages) {
      const observed = observe(m, soFar)
      if (observed.result !== null) return { observed: observed.result, message: m as Extract<SDKMessage, { type: 'result' }> }
      soFar = { ...soFar, awaitingResponse: awaitsResponse(soFar.awaitingResponse, m) }
    }
    throw new Error('no result')
  }

  it('a stop mid-reply, mid-tool, while asking, or while a subagent works is priced by the SDK, and the record keeps it', () => {
    for (const name of ['mid-reply', 'mid-tool', 'asking', 'subagent']) {
      const { observed, message } = resultOf(turnOf(name))
      expect([name, message.subtype]).toEqual([name, 'error_during_execution'])
      expect(observed.spentUsd).toBeGreaterThan(0)
      expect(observed.spentUsd).toBeCloseTo(message.total_cost_usd, 12)
      expect([name, observed.unpriced]).toEqual([name, false])
    }
  })

  it('a stop before the response started cuts a request the SDK prices at nothing, and the record says so', () => {
    const { observed, message } = resultOf(turnOf('before-response'))
    expect(message).toMatchObject({ total_cost_usd: 0, duration_api_ms: 0, terminal_reason: 'aborted_streaming', model_usage_since_last_result: {} })
    expect(observed).toEqual({ spentUsd: 0, turns: message.num_turns, unpriced: true })
  })

  it('the same result with no stop asked for is not one the app cut', () => {
    expect(resultOf(turnOf('before-response'), false).observed.unpriced).toBe(false)
  })

  it('a request is out from the send until its response starts, and again once a tool result goes back', () => {
    const messages = turnOf('mid-tool')
    const states = messages.reduce<boolean[]>((acc, m) => [...acc, awaitsResponse(acc.at(-1)!, m)], [true]).slice(1)
    const start = messages.findIndex((m) => m.type === 'stream_event')
    const toolResult = messages.findIndex((m) => m.type === 'user')
    expect(states.slice(0, start)).toEqual(Array(start).fill(true))
    expect(states[start]).toBe(false)
    expect(states[toolResult]).toBe(true)
  })
})

describe('resultSpend, on a session resumed in a second process', () => {
  const totals = resumed.map((r) => r.message.total_cost_usd)
  const spends = resumed.map((r, i) => resultSpend(r.message, i === 0 || r.process !== resumed[i - 1]!.process ? 0 : totals[i - 1]!))

  it("the resumed process's running total carries the first process's", () => {
    expect(resumed.map((r) => r.process)).toEqual(['A', 'A', 'B', 'B'])
    expect(totals[2]!).toBeGreaterThan(totals[1]!)
  })

  it('each result adds only its own spend, so the spends sum to the running total at the end', () => {
    expect(spends.every((s) => s > 0)).toBe(true)
    expect(spends.reduce((a, b) => a + b, 0)).toBeCloseTo(totals[3]!, 12)
    // B's first result is B's spend alone, not the total it carried over from A.
    expect(spends[2]!).toBeCloseTo(totals[2]! - totals[1]!, 12)
  })

  it('without the usage since the last result, it is the rise in the running total', () => {
    const { model_usage_since_last_result: _, ...bare } = resumed[1]!.message as typeof resumed[1]['message'] & { model_usage_since_last_result: unknown }
    expect(resultSpend(bare as typeof resumed[1]['message'], totals[0]!)).toBeCloseTo(totals[1]! - totals[0]!, 12)
  })
})

describe('CombatRecord', () => {
  it('fills the deploy row and skill fires in the store', async () => {
    const id = WorkspaceId.make('w1')
    const root = tempRoot()
    const row = await Effect.runPromise(
      Effect.gen(function* () {
        const store = yield* Store
        const record = yield* CombatRecord
        yield* store.insertWorkspace({
          id,
          repo: RepoPath.make('/repo'),
          branch: BranchName.make('b'),
          worktree: '/wt',
          loadout: builtins[0]!,
          sessionId: 's',
          state: { _tag: 'idle' },
          createdAt: 1,
        })
        yield* record.keep(id, observe(toolCall('Skill', { skill: 'simplify' }), fresh))
        for (const m of recorded) yield* record.keep(id, observe(m, fresh))
        return yield* store.workspace(id)
      }).pipe(Effect.provide(CombatRecord.layer.pipe(Layer.provideMerge(Store.layer(root))))),
    )
    expect(row).toMatchObject({ costUsd: 0.015561054999999999, turns: 3 })
    const db = new DatabaseSync(join(root, 'loadout.db'))
    expect(db.prepare('SELECT deploy_id, skill, source FROM skill_fires').all()).toEqual([
      { deploy_id: 'w1', skill: 'simplify', source: 'tool' },
    ])
    db.close()
  })
})

describe('rates from fixture rows', () => {
  it('a class with no deploys has no merged rate and no average cost, not zeros', () => {
    expect(classRecord({ deploys: 0, merged: 0, settled: 0, averageCostUsd: null })).toEqual({
      deploys: 0,
      merged: 0,
      mergedRate: 'no-data',
      averageCostUsd: null,
    })
  })

  it('a deploy with an unknown merge state counts as a deploy but not toward the merged rate', () => {
    // Three deploys: one merged, one closed, one unknown.
    expect(classRecord({ deploys: 3, merged: 1, settled: 2, averageCostUsd: 0.4 })).toEqual({
      deploys: 3,
      merged: 1,
      mergedRate: 0.5,
      averageCostUsd: 0.4,
    })
  })

  it('every deploy unknown leaves the merged rate as no data', () => {
    expect(classRecord({ deploys: 2, merged: 0, settled: 0, averageCostUsd: 1 }).mergedRate).toBe('no-data')
  })

  it('a skill no deploy mounted has no fire rate, not 0 percent', () => {
    expect(skillRecord({ mounted: 0, fired: 0 })).toEqual({ mounted: 0, fired: 0, fireRate: 'no-data' })
  })

  it('a skill fired in one of two mounting deploys fires at 50 percent', () => {
    expect(skillRecord({ mounted: 2, fired: 1 }).fireRate).toBe(0.5)
  })
})

const deployOf = (id: string, classId: string, attachments: string[]): NewWorkspace => ({
  id: WorkspaceId.make(id),
  repo: RepoPath.make('/repo'),
  branch: BranchName.make(`loadout/${id}`),
  worktree: `/wt/${id}`,
  loadout: { ...builtins[0]!, id: classId as never, primary: { ...builtins[0]!.primary, attachments: attachments as never } },
  sessionId: id,
  state: { _tag: 'idle' },
  createdAt: 1,
})

describe('CombatRecord queries', () => {
  const run = <A>(effect: Effect.Effect<A, never, CombatRecord | Store>, prs: Record<string, PullRequest | undefined> = {}, asked: string[] = []) =>
    Effect.runPromise(
      effect.pipe(
        Effect.provide(
          CombatRecord.layerWith((d) => Effect.sync(() => (asked.push(d.id), prs[d.id]))).pipe(Layer.provideMerge(Store.layerTest)),
        ),
      ),
    )

  it('fire rate counts a deploy once however often the skill fired in it, and ignores file reads', async () => {
    const records = await run(
      Effect.gen(function* () {
        const store = yield* Store
        const record = yield* CombatRecord
        yield* store.insertWorkspace(deployOf('a', 'c', ['dataviz']))
        yield* store.insertWorkspace(deployOf('b', 'c', ['dataviz']))
        const fire = { skill: 'dataviz', source: 'tool' } as const
        yield* store.addFires(WorkspaceId.make('a'), [fire, fire, fire])
        // A file read of a mounted skill's SKILL.md, and of a pstack skill no class mounts.
        yield* store.addFires(WorkspaceId.make('b'), [
          { skill: 'dataviz', source: 'file-read' },
          { skill: 'unslop', source: 'file-read' },
        ])
        return { dataviz: yield* record.forSkill('dataviz'), unslop: yield* record.forSkill('unslop') }
      }),
    )
    expect(records.dataviz).toEqual({ mounted: 2, fired: 1, fireRate: 0.5 })
    expect(records.unslop).toEqual({ mounted: 0, fired: 0, fireRate: 'no-data' })
  })

  it('a skill fired by a deploy that did not mount it adds nothing to its fire rate', async () => {
    const dataviz = await run(
      Effect.gen(function* () {
        const store = yield* Store
        yield* store.insertWorkspace(deployOf('a', 'c', ['dataviz']))
        yield* store.insertWorkspace(deployOf('b', 'd', []))
        yield* store.addFires(WorkspaceId.make('b'), [{ skill: 'dataviz', source: 'tool' }])
        return yield* Effect.flatMap(CombatRecord, (r) => r.forSkill('dataviz'))
      }),
    )
    expect(dataviz).toEqual({ mounted: 1, fired: 0, fireRate: 0 })
  })

  it('a class record reads each unsettled pull request, keeps a merged or closed one, and asks again only for the rest', async () => {
    const asked: string[] = []
    const prs = {
      a: { url: 'https://github.com/o/r/pull/1', state: 'MERGED' },
      b: { url: 'https://github.com/o/r/pull/2', state: 'CLOSED' },
      c: { url: 'https://github.com/o/r/pull/3', state: 'OPEN' },
    } as const
    const [first, second, other] = await run(
      Effect.gen(function* () {
        const store = yield* Store
        const record = yield* CombatRecord
        for (const id of ['a', 'b', 'c', 'd']) yield* store.insertWorkspace(deployOf(id, 'k', []))
        yield* store.insertWorkspace(deployOf('e', 'other', []))
        yield* store.recordResult(WorkspaceId.make('a'), { spentUsd: 0.2, turns: 1, unpriced: false })
        yield* store.recordResult(WorkspaceId.make('b'), { spentUsd: 0.4, turns: 1, unpriced: false })
        const first = yield* record.forClass('k' as LoadoutId)
        const second = yield* record.forClass('k' as LoadoutId)
        return [first, second, yield* record.forClass('nothing' as LoadoutId)] as const
      }),
      prs,
      asked,
    )
    // d has no pull request: unknown. c is open: unknown until it settles.
    expect(first).toEqual({ deploys: 4, merged: 1, mergedRate: 0.5, averageCostUsd: 0.30000000000000004 })
    expect(second).toEqual(first)
    expect(asked.sort()).toEqual(['a', 'b', 'c', 'c', 'd', 'd'])
    expect(other).toEqual({ deploys: 0, merged: 0, mergedRate: 'no-data', averageCostUsd: null })
  })

  it('gh in a repo or worktree with no GitHub remote, or a repo that is gone, reads as unknown', async () => {
    const repo = tempRepo()
    const deploy = { id: WorkspaceId.make('a'), repo, branch: BranchName.make('main'), worktree: join(repo, 'gone'), prUrl: null }
    expect(await Effect.runPromise(ghPullRequest(deploy))).toBeUndefined()
    expect(await Effect.runPromise(ghPullRequest({ ...deploy, worktree: repo }))).toBeUndefined()
    expect(await Effect.runPromise(ghPullRequest({ ...deploy, repo: RepoPath.make('/no/such/repo') }))).toBeUndefined()
  })

  it('a database from PR2 opens, and its deploys count toward the skills their class mounted', async () => {
    const root = tempRoot()
    const old = new DatabaseSync(join(root, 'loadout.db'))
    old.exec(`
      CREATE TABLE workspaces (id TEXT PRIMARY KEY, repo TEXT NOT NULL, branch TEXT NOT NULL, worktree TEXT NOT NULL,
        loadout_json TEXT NOT NULL, session_id TEXT NOT NULL, state TEXT NOT NULL, created_at INTEGER NOT NULL);
      CREATE TABLE deploys (id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL REFERENCES workspaces(id), class_id TEXT NOT NULL,
        cost_usd REAL, turns INTEGER, stop_reason TEXT, pr_url TEXT, merged INTEGER, ended_at INTEGER);
      CREATE TABLE skill_fires (deploy_id TEXT NOT NULL REFERENCES deploys(id), skill TEXT NOT NULL, source TEXT NOT NULL, tokens INTEGER);
    `)
    const w = deployOf('old', 'bug-hunt', ['simplify', 'run'])
    old.prepare(`INSERT INTO workspaces VALUES (?, '/repo', 'b', '/wt', ?, 's', 'idle', 1)`).run(w.id, JSON.stringify(w.loadout))
    old.prepare(`INSERT INTO deploys (id, workspace_id, class_id) VALUES (?, ?, 'bug-hunt')`).run(w.id, w.id)
    old.prepare(`INSERT INTO skill_fires (deploy_id, skill, source) VALUES (?, 'simplify', 'tool')`).run(w.id)
    old.close()
    const layer = CombatRecord.layerWith(() => Effect.succeed(undefined)).pipe(Layer.provideMerge(Store.layer(root)))
    const read = Effect.flatMap(CombatRecord, (r) => Effect.all([r.forSkill('simplify'), r.forSkill('run')]))
    // Twice: the second open finds the migration done.
    for (let i = 0; i < 2; i++) {
      expect(await Effect.runPromise(Effect.scoped(Effect.provide(read, layer)))).toEqual([
        { mounted: 1, fired: 1, fireRate: 1 },
        { mounted: 1, fired: 0, fireRate: 0 },
      ])
    }
  })
})
