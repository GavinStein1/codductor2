// Times the combat record's two queries with 1,000 deploys. PR7's gate: fail above 50 ms.
//
//   pnpm -r build && node packages/engine/scripts/perf-record.mjs --root <scratch state root> [--runs 7] [--deploys 1000]
//
// Runs against the built engine (dist), the same Store and Record main uses, on a database file under --root.
//
// The seed, written through the Store, is the worst case for both queries: every deploy is one class that mounts ten
// skills, the most a class can mount, so `forClass` aggregates all of them and `forSkill` on a mounted skill probes
// skill_fires once per deploy. Each mounted skill fires through the Skill tool in 40% of deploys, one to three times,
// and each deploy also reads eight pstack SKILL.md files. The seed is deterministic.
//
// No gh call is timed: every seeded deploy has a cached merge state (70% merged, the rest closed), so `forClass` finds
// no unsettled deploy. The Record is built with a pull request finder that counts its calls, and the run fails unless
// the count is 0.
//
// Each run, alternating, times one `forClass` and one `forSkill` from before Effect.runPromise to its result, with the
// layer already built, as main's runtime is. It also times the bare SQL statement, prepare and get, to split SQLite's
// share from the engine's. Every result is checked against counts kept while seeding.
import { builtins } from '@loadout/core/builtins'
import { CombatRecord } from '@loadout/engine/record'
import { recordSql, Store } from '@loadout/engine/store'
import { Effect, Layer, ManagedRuntime } from 'effect'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { parseArgs } from 'node:util'

const { values: args } = parseArgs({
  options: { root: { type: 'string' }, runs: { type: 'string', default: '7' }, deploys: { type: 'string', default: '1000' } },
})
if (args.root === undefined) throw new Error('--root is required')
mkdirSync(args.root, { recursive: true })
const runs = Number(args.runs)
const deployCount = Number(args.deploys)

// A small deterministic generator, so every seed is the same.
let state = 7
const random = () => ((state = (state * 1103515245 + 12345) % 2 ** 31) / 2 ** 31)

const mounts = ['code-review', 'security-review', 'simplify', 'run', 'dataviz', 'pdf', 'docx', 'xlsx', 'pptx', 'skill-creator']
const pstack = ['unslop', 'technical-writing', 'architect', 'swarm', 'arena', 'interrogate', 'no-comments', 'principle-prove-it-works']
const loadout = { ...builtins[0], id: 'perf-class', name: 'Perf class', source: 'user', primary: { ...builtins[0].primary, attachments: mounts } }

let gh = 0
const findPullRequest = () => Effect.sync(() => (gh++, undefined))
const runtime = ManagedRuntime.make(CombatRecord.layerWith(findPullRequest).pipe(Layer.provideMerge(Store.layer(args.root))))

const expected = { deploys: deployCount, merged: 0, cost: 0, fired: 0 }
const rows = { mounts: 0, tool: 0, fileRead: 0 }
await runtime.runPromise(
  Effect.gen(function* () {
    const store = yield* Store
    if ((yield* store.workspaces()).length > 0) throw new Error(`${args.root} already holds deploys. Give a fresh --root.`)
    for (let i = 0; i < deployCount; i++) {
      const id = `perf-${String(i).padStart(4, '0')}`
      yield* store.insertWorkspace({
        id,
        repo: '/repo',
        branch: `loadout/${id}`,
        worktree: `/wt/${id}`,
        loadout,
        sessionId: id,
        state: { _tag: 'stopped', reason: 'success' },
        createdAt: i,
      })
      rows.mounts += mounts.length
      const fires = []
      for (const skill of mounts) {
        if (random() >= 0.4) continue
        if (skill === 'dataviz') expected.fired++
        for (let n = 1 + Math.floor(random() * 3); n > 0; n--) fires.push({ skill, source: 'tool' })
      }
      for (const skill of pstack) fires.push({ skill, source: 'file-read' })
      rows.tool += fires.filter((f) => f.source === 'tool').length
      rows.fileRead += pstack.length
      yield* store.addFires(id, fires)
      const cost = Math.round(random() * 400) / 100
      expected.cost += cost
      yield* store.recordResult(id, { spentUsd: cost, turns: 1 + Math.floor(random() * 30), unpriced: false })
      const merged = random() < 0.7
      if (merged) expected.merged++
      yield* store.settle(id, { url: `https://github.com/o/r/pull/${i + 1}`, merged })
    }
  }),
)
console.log(
  `seeded ${deployCount} deploys of one class: ${rows.mounts} deploy_mounts rows, ${rows.tool + rows.fileRead} skill_fires rows (${rows.tool} Skill tool, ${rows.fileRead} file reads)`,
)

// Plans, and the bare statements, on a second connection to the same file.
const db = new DatabaseSync(join(args.root, 'loadout.db'), { readOnly: true })
for (const [name, sql] of Object.entries(recordSql)) {
  const plan = db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(name === 'classCounts' ? 'perf-class' : 'dataviz')
  console.log(`plan ${name}:\n${plan.map((p) => `  ${p.detail}`).join('\n')}`)
}
const bare = (sql, param) => {
  const t = performance.now()
  db.prepare(sql).get(param)
  return performance.now() - t
}

const time = async (effect) => {
  const t = performance.now()
  const value = await runtime.runPromise(effect)
  return { ms: performance.now() - t, value }
}
const forClass = Effect.flatMap(CombatRecord, (r) => r.forClass('perf-class'))
const forSkill = Effect.flatMap(CombatRecord, (r) => r.forSkill('dataviz'))
const results = { forClass: [], forSkill: [], sqlClass: [], sqlSkill: [] }
const errors = []
for (let i = 0; i < runs; i++) {
  const c = await time(forClass)
  const s = await time(forSkill)
  results.forClass.push(c.ms)
  results.forSkill.push(s.ms)
  results.sqlClass.push(bare(recordSql.classCounts, 'perf-class'))
  results.sqlSkill.push(bare(recordSql.skillCounts, 'dataviz'))
  if (c.value.deploys !== expected.deploys || c.value.merged !== expected.merged || Math.abs(c.value.averageCostUsd * deployCount - expected.cost) > 1e-6)
    errors.push(`run ${i + 1} forClass ${JSON.stringify(c.value)}`)
  if (s.value.mounted !== deployCount || s.value.fired !== expected.fired) errors.push(`run ${i + 1} forSkill ${JSON.stringify(s.value)}`)
  if (i === 0) console.log('forClass:', JSON.stringify(c.value), '\nforSkill:', JSON.stringify(s.value))
}
db.close()
await runtime.dispose()

const median = (xs) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)]
const fmt = (xs) => `median ${median(xs).toFixed(2)} ms, range ${Math.min(...xs).toFixed(2)} to ${Math.max(...xs).toFixed(2)} ms, runs ${xs.map((x) => x.toFixed(2)).join(' ')}`
for (const [name, xs] of Object.entries(results)) console.log(`${name.padEnd(8)} ${fmt(xs)}`)
console.log(`gh calls ${gh}, wrong results ${errors.length}`)
for (const e of errors) console.log('  ', e)
const pass = gh === 0 && errors.length === 0 && Math.max(...results.forClass, ...results.forSkill) <= 50
console.log(pass ? 'PASS: every run of both queries at or under 50 ms' : 'FAIL')
process.exit(pass ? 0 : 1)
