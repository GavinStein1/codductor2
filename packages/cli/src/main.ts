#!/usr/bin/env node
import { query, type Options, type Query, type SDKUserMessage } from '@anthropic-ai/claude-agent-sdk'
import { builtins, fitBuiltin } from '@loadout/core/builtins'
import { compile } from '@loadout/core/compile'
import { WorkspaceId, type WorkspaceEvent } from '@loadout/core/ipc'
import { Deployment, LoadoutId, operatorSkills, parseLoadout } from '@loadout/core/schema'
import { Catalog } from '@loadout/engine/catalog'
import type { SessionState } from '@loadout/engine/machine'
import { CombatRecord } from '@loadout/engine/record'
import { Sessions } from '@loadout/engine/sessions'
import { Store } from '@loadout/engine/store'
import { Worktrees } from '@loadout/engine/worktrees'
import { Cause, Effect, Exit, Layer, Result, Schema, type Scope } from 'effect'
import { execFileSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline/promises'
import { parseArgs } from 'node:util'

const usage = `usage:
  loadout run <class> "<briefing>" [--deny-spawns]
  loadout deploy <class> "<briefing>" [--id <id>] [--branch <branch>]
  loadout send <id> "<text>"
  loadout list
  loadout archive <id> [--force]
options:
  --root <dir>   where Loadout keeps its state. Default $LOADOUT_ROOT, then ~/.loadout`

const Args = Schema.Union([
  Schema.Struct({ positionals: Schema.Tuple([Schema.Literal('run'), LoadoutId, Schema.NonEmptyString]) }),
  Schema.Struct({ positionals: Schema.Tuple([Schema.Literal('deploy'), LoadoutId, Schema.NonEmptyString]) }),
  Schema.Struct({ positionals: Schema.Tuple([Schema.Literal('send'), WorkspaceId, Schema.NonEmptyString]) }),
  Schema.Struct({ positionals: Schema.Tuple([Schema.Literal('list')]) }),
  Schema.Struct({ positionals: Schema.Tuple([Schema.Literal('archive'), WorkspaceId]) }),
])

const AgentInput = Schema.Struct({
  subagent_type: Schema.optionalKey(Schema.String),
  model: Schema.optionalKey(Schema.String),
  effort: Schema.optionalKey(Schema.String),
})

const denySpawns: NonNullable<Options['hooks']> = {
  PreToolUse: [
    {
      matcher: 'Agent',
      hooks: [
        async () => ({
          hookSpecificOutput: {
            hookEventName: 'PreToolUse',
            permissionDecision: 'deny',
            permissionDecisionReason: 'loadout --deny-spawns: spawn recorded, not run.',
          },
        }),
      ],
    },
  ],
}

const log = (label: string, text: string) => console.log(`${String(Math.round(performance.now())).padStart(6)} ms  ${label.padEnd(8)} ${text}`)

function fail(message: string): never {
  console.error(`loadout: ${message}`)
  process.exit(2)
}

const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()

/** A prompt stream that yields nothing until `send` is called, and stays open until `end`. */
function holdOpen() {
  let send!: (text: string) => void
  let end!: () => void
  const first = new Promise<string>((resolve) => (send = resolve))
  const ended = new Promise<void>((resolve) => (end = resolve))
  async function* prompt(): AsyncGenerator<SDKUserMessage> {
    yield { type: 'user', message: { role: 'user', content: await first }, parent_tool_use_id: null }
    await ended
  }
  return { prompt: prompt(), send, end }
}

async function printSkillListing(q: Query) {
  const context = await q.getContextUsage({ detail: 'summary' })
  const names = context.skills?.skillFrontmatter.map((s) => s.name) ?? []
  log('skills', `${names.length} listed: ${names.join(', ')}`)
}

async function run(root: string, classId: LoadoutId, briefing: string, deny: boolean): Promise<number> {
  const loadout = builtins.find((c) => c.id === classId)
  if (loadout === undefined) fail(`no class "${classId}". Built-in classes: ${builtins.map((c) => c.id).join(', ')}`)

  const cwd = process.cwd()
  let branch: string
  try {
    branch = git(cwd, 'branch', '--show-current')
  } catch {
    fail('run inside a git repository')
  }
  // The class session starts beside the catalog read, so its models and operator's skills come from the cached catalog.
  const cached = await Effect.runPromise(Effect.provide(Effect.flatMap(Catalog, (c) => c.cached()), Catalog.layer(root)))
  const fitted = cached === undefined ? loadout : fitBuiltin(loadout, cached)
  const deployment = Schema.decodeUnknownSync(Deployment)({ loadout: fitted, repo: cwd, baseBranch: branch, branch, briefing })
  const compiled = compile(deployment, cached === undefined ? [] : operatorSkills(cached, loadout.operator.pack))
  const options: Options = {
    ...compiled.options,
    cwd,
    includePartialMessages: true,
    ...(deny ? { hooks: denySpawns } : {}),
  }

  // The catalog session and the class session start together. The class session gets no message until the class parses.
  const input = holdOpen()
  const session = query({ prompt: input.prompt, options })
  const readCatalog = Effect.flatMap(Catalog, (c) => c.refresh(cwd))
  const catalog = await Effect.runPromise(Effect.provide(readCatalog, Catalog.layer(root))).catch((e: unknown) => {
    session.close()
    throw e
  })
  log('catalog', `${catalog.models.length} models, ${catalog.skills.filter((s) => s.mountable).length} mountable skills, ${catalog.mcpServers.length} MCP servers`)

  const parsed = parseLoadout(fitted, catalog)
  if (Result.isFailure(parsed)) {
    session.close()
    const { _tag, ...detail } = parsed.failure
    fail(`class ${classId} does not parse against this catalog: ${_tag} ${JSON.stringify(detail)}`)
  }
  // Each opening message is its own turn: the next goes when a turn ends in success.
  const queue = [...compiled.opening]
  const sendNext = () => {
    const text = queue.shift()
    if (text === undefined) return false
    log('send', text)
    input.send(text)
    return true
  }
  sendNext()

  let firstToken = false
  let exitCode = 1
  for await (const m of session) {
    if (m.type === 'system' && m.subtype === 'init') {
      log('init', `model=${m.model} permissionMode=${m.permissionMode} mcp=[${m.mcp_servers.map((s) => s.name).join(', ')}]`)
      printSkillListing(session).catch((e: unknown) => log('skills', `unreadable: ${String(e)}`))
    } else if (m.type === 'stream_event' && !firstToken && m.parent_tool_use_id === null && m.event.type === 'content_block_delta') {
      firstToken = true
      log('token', 'first token')
    } else if (m.type === 'assistant') {
      for (const block of m.message.content) {
        if (block.type !== 'tool_use') continue
        const who = m.parent_tool_use_id === null ? '' : 'subagent '
        if (block.name === 'Agent') {
          const agent = Schema.decodeUnknownResult(AgentInput)(block.input)
          const a = Result.isSuccess(agent) ? agent.success : {}
          log('tool', `${who}Agent subagent_type=${a.subagent_type ?? '-'} model=${a.model ?? '-'} effort=${a.effort ?? '-'}`)
        } else {
          log('tool', `${who}${block.name} ${JSON.stringify(block.input).slice(0, 120)}`)
        }
      }
    } else if (m.type === 'result') {
      log('result', `subtype=${m.subtype} turns=${m.num_turns} cost=$${m.total_cost_usd.toFixed(4)}`)
      if (m.subtype === 'success') {
        if (m.ttft_ms !== undefined) log('result', `api time to first token ${m.ttft_ms} ms`)
        console.log(m.result)
        exitCode = 0
        if (sendNext()) {
          exitCode = 1
          continue
        }
      }
      input.end()
    }
  }
  return exitCode
}

// The commands over the engine. Each runs at most one turn and exits. The next command resumes by session id.

const engine = (root: string) =>
  Sessions.layer(root).pipe(
    Layer.provideMerge(Layer.mergeAll(CombatRecord.layer, Worktrees.layer(root), Catalog.layer(root))),
    Layer.provideMerge(Store.layer(root)),
  )

const describeState = (s: SessionState) => (s._tag === 'stopped' ? `stopped (${s.reason})` : s._tag)

function printEvent(event: WorkspaceEvent) {
  switch (event._tag) {
    case 'state-changed':
      return log('state', event.state)
    case 'stopped':
      return log('stopped', event.reason)
    case 'ammo-updated':
      return log(
        'ammo',
        `this process $${event.costUsd.toFixed(4)} · last turn ${event.turns} turns · ${(event.elapsedMs / 1000).toFixed(1)} s · total ${event.unpricedStops > 0 ? '≥ ' : ''}$${event.totalCostUsd.toFixed(4)} · ${event.totalTurns} turns`,
      )
    case 'permission-asked':
      return log('asks', `${event.toolName} ${JSON.stringify(event.input).slice(0, 120)}`)
    case 'row-appended': {
      const row = event.row
      if (row._tag === 'user') return log('you', row.text)
      if (row._tag === 'assistant-text') return row.done ? log('claude', row.text) : undefined
      if (row._tag === 'tool') return log('tool', `${row.name} ${JSON.stringify(row.input).slice(0, 120)}`)
      if (row._tag === 'secondary') return log('agent', row.description)
      return
    }
    case 'row-updated':
      if (event.row._tag === 'assistant-text' && event.row.done) return log('claude', event.row.text)
      if (event.row._tag === 'secondary' && event.row.done) return log('agent', `done: ${event.row.description}`)
      if (event.row._tag === 'permission') return log('answer', event.row.answer ?? '')
      return
  }
}

/** Prints the workspace's events while `turn` runs. A permission ask is answered from the terminal, or denied without one. */
const watch = <E>(id: WorkspaceId, turn: Effect.Effect<SessionState, E, Sessions>) =>
  Effect.gen(function* () {
    const sessions = yield* Sessions
    const tty = process.stdin.isTTY
    yield* sessions.subscribe(id, (event) => {
      printEvent(event)
      if (event._tag !== 'permission-asked') return
      const answer = tty
        ? createInterface({ input: process.stdin, output: process.stdout })
            .question(`allow ${event.toolName}? [y/N] `)
            .then((a) => /^y/i.test(a))
        : Promise.resolve(false)
      void answer.then((allow) => Effect.runFork(sessions.answerPermission(id, event.requestId, allow)))
    })
    // Ctrl-C interrupts the turn. A second one exits.
    let interrupted = false
    const onSigint = () => (interrupted ? process.exit(130) : ((interrupted = true), Effect.runFork(sessions.interrupt(id))))
    process.on('SIGINT', onSigint)
    const state = yield* Effect.ensuring(turn, Effect.sync(() => process.off('SIGINT', onSigint)))
    log('result', `workspace ${id} is ${describeState(state)}`)
    return state._tag === 'idle' ? 0 : 1
  })

function repoOf(cwd: string) {
  try {
    return { repo: git(cwd, 'rev-parse', '--show-toplevel'), baseBranch: git(cwd, 'branch', '--show-current') }
  } catch {
    fail('run inside a git repository')
  }
}

const deploy = (classId: LoadoutId, briefing: string, idArg: string | undefined, branchArg: string | undefined) =>
  Effect.gen(function* () {
    const id = WorkspaceId.make(idArg ?? randomBytes(4).toString('hex'))
    const classes = yield* Effect.flatMap(Store, (s) => s.classes())
    const loadout = classes.find((c) => c.id === classId)
    if (loadout === undefined) return fail(`no class "${classId}". Classes: ${classes.map((c) => c.id).join(', ')}`)
    const { repo, baseBranch } = repoOf(process.cwd())
    if (baseBranch === '') return fail('check out a branch first. The workspace branches from it.')
    const deployment = Schema.decodeUnknownSync(Deployment)({ loadout, repo, baseBranch, branch: branchArg ?? `loadout/${id}`, briefing })
    log('deploy', `workspace ${id}, class ${classId}, branch ${deployment.branch} from ${baseBranch}`)
    return yield* watch(id, Effect.flatMap(Sessions, (s) => s.deploy({ id, deployment })))
  })

const send = (id: WorkspaceId, text: string) => watch(id, Effect.flatMap(Sessions, (s) => s.send(id, text)))

const list = Effect.gen(function* () {
  const workspaces = yield* Effect.flatMap(Sessions, (s) => s.list())
  const worktrees = yield* Worktrees
  for (const w of workspaces) {
    // The session may have switched the worktree's branch. A gone or detached worktree shows the branch Loadout created.
    const branch = yield* worktrees.currentBranch(w.worktree).pipe(Effect.orElseSucceed(() => w.branch))
    console.log(
      [w.id, describeState(w.state), w.loadout.id, `${w.unpricedStops > 0 ? '≥ ' : ''}$${(w.costUsd ?? 0).toFixed(4)}`, `${w.turns ?? 0} turns`, branch, w.worktree, w.sessionId].join('\t'),
    )
  }
  return 0
})

const archive = (id: WorkspaceId, force: boolean) =>
  Effect.flatMap(Sessions, (s) => s.archive(id, { confirmDirty: force })).pipe(
    Effect.catchTag('DirtyWorktree', (e) =>
      Effect.sync(() => fail(`${e.worktree} has ${e.changes} uncommitted changes. Rerun with --force to remove it anyway.`)),
    ),
    Effect.as(0),
  )

function parse() {
  try {
    return parseArgs({
      allowPositionals: true,
      options: {
        'deny-spawns': { type: 'boolean', default: false },
        root: { type: 'string' },
        id: { type: 'string' },
        branch: { type: 'string' },
        force: { type: 'boolean', default: false },
      },
    })
  } catch {
    // An unknown flag, `--help` included.
    return fail(usage)
  }
}
const { values, positionals } = parse()
const args = Schema.decodeUnknownResult(Args)({ positionals })
if (Result.isFailure(args)) fail(usage)
const root = values.root ?? process.env['LOADOUT_ROOT'] ?? join(homedir(), '.loadout')
const p = args.success.positionals

if (p[0] === 'run') process.exit(await run(root, p[1], p[2], values['deny-spawns']))

const program: Effect.Effect<number, unknown, Sessions | Store | Worktrees | Scope.Scope> =
  p[0] === 'deploy'
    ? deploy(p[1], p[2], values.id, values.branch)
    : p[0] === 'send'
      ? send(p[1], p[2])
      : p[0] === 'list'
        ? list
        : archive(p[1], values.force)

const exit = await Effect.runPromiseExit(Effect.scoped(Effect.provide(program, engine(root))))
if (Exit.isFailure(exit)) {
  const error = Cause.squash(exit.cause)
  const { _tag, ...detail } = (typeof error === 'object' && error !== null ? error : { _tag: String(error) }) as { _tag?: string }
  fail(`${_tag ?? 'error'} ${JSON.stringify(detail)}`)
}
process.exit(exit.value)
