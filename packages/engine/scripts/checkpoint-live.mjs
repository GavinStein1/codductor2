// Checks checkpoints live, on Haiku, through the same Sessions layer main uses: rollback, its undo, and fork.
//
//   npx -y pnpm@12.23.0 -r build && node packages/engine/scripts/checkpoint-live.mjs --out <scratch dir>
//
// Runs against the built engine (dist), in a fresh scratch git repo and state root under --out. A Matt Pocock class on
// Haiku, low effort, accepting edits, so the opening message is the briefing alone and no permission is asked.
//
//   1. Deploy with a briefing that sets a code word, then send "create hello.txt containing hi".
//   2. Roll that message back: hello.txt is gone and the chat ends before the message.
//   3. Undo: hello.txt and the chat are back.
//   4. Fork from the message: the new worktree has no hello.txt, the source keeps it, and the fork's model knows the code
//      word but not the file.
//   5. Roll the source back again and send: the model does not know about hello.txt, and the transcript has no trace of it.
//
// Prints each fact as PASS or FAIL, the replies it judged, and the dollars both workspaces spent. Exits 1 on a FAIL.
import { getSessionMessages } from '@anthropic-ai/claude-agent-sdk'
import { WorkspaceId } from '@loadout/core/ipc'
import { Loadout } from '@loadout/core/schema'
import { Catalog } from '@loadout/engine/catalog'
import { CombatRecord } from '@loadout/engine/record'
import { Sessions } from '@loadout/engine/sessions'
import { Store } from '@loadout/engine/store'
import { Worktrees } from '@loadout/engine/worktrees'
import { Effect, Layer, ManagedRuntime, Schema } from 'effect'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { parseArgs } from 'node:util'

const { values: args } = parseArgs({ options: { out: { type: 'string' } } })
if (args.out === undefined) throw new Error('--out is required')
const out = join(args.out, `checkpoints-${Date.now()}`)
const repo = join(out, 'repo')
const root = join(out, 'root')
mkdirSync(repo, { recursive: true })
const git = (...a) => execFileSync('git', a, { cwd: repo, encoding: 'utf8' })
git('init', '-q', '-b', 'main')
writeFileSync(join(repo, 'README.md'), 'scratch\n')
git('add', '.')
git('-c', 'user.name=probe', '-c', 'user.email=probe@example.invalid', 'commit', '-qm', 'init')

const runtime = ManagedRuntime.make(
  Sessions.layer(root).pipe(
    Layer.provideMerge(Layer.mergeAll(CombatRecord.layer, Worktrees.layer(root), Catalog.layer(root))),
    Layer.provideMerge(Store.layer(root)),
  ),
)
const run = (effect) => runtime.runPromise(effect)
const sessions = (f) => run(Effect.flatMap(Sessions, f))
const store = (f) => run(Effect.flatMap(Store, f))

const loadout = Schema.decodeUnknownSync(Loadout)({
  id: 'live-haiku',
  name: 'Live haiku',
  source: 'user',
  operator: { pack: 'matt-pocock', permissions: 'acceptEdits' },
  primary: { model: 'haiku', effort: 'low', attachments: [] },
  secondary1: null,
  secondary2: null,
  melee: null,
  tactical: null,
  lethal: null,
  ammo: { dollars: 0.5, turns: 8, minutes: 5 },
})

const t0 = Date.now()
const say = (...parts) => console.log(`${((Date.now() - t0) / 1000).toFixed(1).padStart(6)} s `, ...parts)
let failed = 0
const fact = (name, ok, detail = '') => {
  if (!ok) failed++
  say(`${ok ? 'PASS' : 'FAIL'} ${name}${detail === '' ? '' : ` (${detail})`}`)
}

const source = WorkspaceId.make('live1')
const forkId = WorkspaceId.make('live2')
const rows = (id) => store((s) => s.chatRows(id))
const workspace = (id) => store((s) => s.workspace(id))
const label = (r) => (r._tag === 'user' ? `you: ${r.text}` : r._tag === 'assistant-text' ? `claude: ${r.text.slice(0, 40)}` : r._tag)
const lastReply = async (id) => (await rows(id)).filter((r) => r._tag === 'assistant-text').at(-1)?.text ?? ''
/** The user's own messages in the transcript's current branch. */
const transcriptPrompts = async (w) =>
  (await getSessionMessages(w.sessionId, { dir: w.worktree }))
    .filter((m) => m.type === 'user' && m.parent_tool_use_id === null && typeof m.message.content === 'string')
    .map((m) => m.message.content)
const memoryOnly = 'Answer from your memory of this conversation only. Do not use any tools.'

try {
  say(`scratch repo ${repo}`)
  await sessions((s) =>
    s.deploy({
      id: source,
      deployment: { loadout, repo, baseBranch: 'main', branch: `loadout/${source}`, briefing: 'Remember the code word PELICAN. Reply only OK.' },
    }),
  )
  const hello = 'Create the file hello.txt containing exactly: hi. Reply only DONE.'
  const helloState = await sessions((s) => s.send(source, hello))
  const w = await workspace(source)
  const helloFile = join(w.worktree, 'hello.txt')
  const full = await rows(source)
  const helloRow = full.find((r) => r._tag === 'user' && r.text === hello)
  fact('the message made hello.txt', helloState._tag === 'idle' && existsSync(helloFile), `state ${helloState._tag}`)
  fact('the message has a checkpoint', helloRow?.checkpoint === true)
  const promptUuid = helloRow.id.slice('user:'.length)
  const chain = await getSessionMessages(w.sessionId, { dir: w.worktree, includeSystemMessages: true })
  fact("the transcript keeps the row's uuid as the prompt's", chain.some((m) => m.uuid === promptUuid))

  await sessions((s) => s.rollback(source, helloRow.id))
  const rolled = await rows(source)
  const at = full.indexOf(helloRow)
  fact('rollback removed hello.txt', !existsSync(helloFile))
  fact('rollback dropped the message and every row after it', JSON.stringify(rolled) === JSON.stringify(full.slice(0, at)), `${full.length} rows -> ${rolled.length}`)
  fact('rollback set a resume point', (await workspace(source)).resumeAt !== null)

  await sessions((s) => s.undoRollback(source))
  fact('undo brought hello.txt back', existsSync(helloFile) && readFileSync(helloFile, 'utf8').trim() === 'hi')
  fact('undo brought the chat back', JSON.stringify(await rows(source)) === JSON.stringify(full))
  fact('undo cleared the resume point', (await workspace(source)).resumeAt === null)

  await sessions((s) => s.fork(source, helloRow.id, forkId))
  const f = await workspace(forkId)
  fact('fork made a workspace on its own branch and worktree', f !== undefined && f.branch === `loadout/${forkId}` && f.worktree !== w.worktree, f?.worktree)
  fact('the fork has no hello.txt', !existsSync(join(f.worktree, 'hello.txt')))
  fact('the source keeps hello.txt', existsSync(helloFile))
  fact('the fork has the chat before the message', JSON.stringify(await rows(forkId)) === JSON.stringify(full.slice(0, at)))
  fact('the fork has its own session', f.sessionId !== w.sessionId)
  await sessions((s) => s.send(forkId, `${memoryOnly} What code word did I ask you to remember, and did you create any file in this conversation? Reply as: WORD YES or WORD NO.`))
  const forkReply = await lastReply(forkId)
  say(`fork reply: ${JSON.stringify(forkReply)}`)
  fact("the fork's model knows the code word", /PELICAN/i.test(forkReply))
  fact("the fork's model did not create a file", /\bNO\b/.test(forkReply) && !/\bYES\b/.test(forkReply))
  fact("the fork's transcript has no hello message", !(await transcriptPrompts(await workspace(forkId))).includes(hello))

  await sessions((s) => s.rollback(source, helloRow.id))
  await sessions((s) => s.send(source, `${memoryOnly} Did you create or write any file earlier in this conversation? Reply with exactly YES or NO.`))
  const reply = await lastReply(source)
  say(`source reply after rollback: ${JSON.stringify(reply)}`)
  fact('after rollback, the model does not know about hello.txt', /\bNO\b/.test(reply) && !/\bYES\b/.test(reply))
  const prompts = await transcriptPrompts(await workspace(source))
  fact("the source transcript's branch has no hello message", !prompts.includes(hello), `${prompts.length} prompts`)
  fact('the resume point cleared after that send', (await workspace(source)).resumeAt === null)
  fact('hello.txt is still gone', !existsSync(helloFile))
  say('source chat:')
  for (const r of await rows(source)) say(`  ${label(r)}`)
} finally {
  const spent = await store((s) => s.workspaces())
  const total = spent.reduce((sum, w) => sum + (w.costUsd ?? 0), 0)
  say(`spend: ${spent.map((w) => `${w.id} $${(w.costUsd ?? 0).toFixed(4)}`).join(', ')}, total $${total.toFixed(4)}`)
  await runtime.dispose()
}
say(failed === 0 ? 'every fact passed' : `${failed} facts failed`)
process.exit(failed === 0 ? 0 : 1)
