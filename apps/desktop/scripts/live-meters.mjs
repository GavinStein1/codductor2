// Drives the real app through one Haiku turn of several slow round trips and checks that the ammo meters move while it runs.
//
//   node build.mjs && node scripts/live-meters.mjs --out <dir>
//
// It makes a scratch repo and a state root under <out>, with a Haiku class and no limits, and deploys it through the main
// menu as a person does. It allows every permission prompt and reads the panel's cost, turns and time meters every
// 250 ms. Pass when, before the turn ends, the panel showed rising turns, a cost above zero and a moving time, and the
// meters at the end match the turn's result. Writes the events, the samples and a screenshot of the panel to <out>.
import { execFileSync } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { parseArgs } from 'node:util'
import { _electron as electron } from 'playwright-core'
import { menus } from './menus.mjs'

const { values: args } = parseArgs({ options: { out: { type: 'string' }, 'turn-timeout': { type: 'string', default: '300' } } })
if (args.out === undefined) throw new Error('--out is required')
const dir = join(args.out, `run-${Date.now()}`)
mkdirSync(dir, { recursive: true })

const t0 = Date.now()
const log = (...parts) => console.log(`${((Date.now() - t0) / 1000).toFixed(1).padStart(6)} s `, ...parts)
const failures = []
const check = (ok, what) => {
  log(ok ? 'PASS' : 'FAIL', what)
  if (!ok) failures.push(what)
}

const root = join(dir, 'root')
mkdirSync(join(root, 'classes'), { recursive: true })
const loadout = {
  id: 'live-meters',
  name: 'Live meters',
  source: 'user',
  operator: { pack: 'poteto-mode', permissions: 'default' },
  primary: { model: 'haiku', effort: 'low', attachments: [] },
  secondary1: null,
  secondary2: null,
  melee: null,
  tactical: null,
  lethal: null,
  ammo: { dollars: null, turns: null, minutes: null },
}
writeFileSync(join(root, 'classes', `${loadout.id}.json`), JSON.stringify(loadout))

const repo = join(dir, 'game-mode')
mkdirSync(repo)
const git = (...argv) => execFileSync('git', argv, { cwd: repo })
git('init', '-q', '-b', 'main')
writeFileSync(join(repo, 'README.md'), 'scratch\n')
git('add', '.')
git('-c', 'user.name=Loadout', '-c', 'user.email=loadout@example.invalid', 'commit', '-q', '-m', 'Start')

const app = await electron.launch({ args: [new URL('..', import.meta.url).pathname, `--root=${root}`, `--user-data-dir=${join(dir, 'user-data')}`] })
const page = await app.firstWindow()
page.on('pageerror', (e) => log('pageerror', e.message))
await app.evaluate(({ BrowserWindow }) => {
  const contents = BrowserWindow.getAllWindows()[0].webContents
  const send = contents.send.bind(contents)
  globalThis.__events = []
  contents.send = (channel, ...rest) => {
    if (channel === 'event') globalThis.__events.push({ t: Date.now(), event: rest[1] })
    return send(channel, ...rest)
  }
})

const briefing =
  'Skip any skill or workflow. Run these shell commands with the Bash tool, one call per message, never two in one message: ' +
  [1, 2, 3, 4, 5, 6].map((n) => `\`sleep 6; echo ${n}\``).join(', ') +
  '. Then reply with just: done'
const { waitFor, chooseRepo, writeBriefing, pickClass } = menus(page)
await waitFor('menu-top')
await chooseRepo(repo)
await writeBriefing(briefing)
await pickClass(loadout.id)
await page.locator(`.mw2-row[data-row="class-${loadout.id}"]`).click()
await page
  .locator('.equipped')
  .waitFor({ timeout: 60_000 })
  .catch(async (e) => {
    await page.screenshot({ path: join(dir, 'no-panel.png') })
    throw e
  })
const item = page.locator('.workspace.active')
await item.waitFor({ timeout: 60_000 })
const id = await item.getAttribute('data-workspace')
log('deployed and opened', id)

const value = (name) => page.locator(`[data-meter="${name}"] .eq-meter-value`).textContent()
const samples = []
const deadline = Date.now() + Number(args['turn-timeout']) * 1000
let sawRunning = false
while (Date.now() < deadline) {
  const pending = page.locator('.ask button.allow')
  if ((await pending.count()) > 0) await pending.first().click()
  const state = await item.getAttribute('data-state')
  if (state === 'running' || state === 'needs-you') {
    sawRunning = true
    samples.push({ t: Date.now() - t0, state, cost: await value('cost'), turns: await value('turns'), time: await value('time') })
  } else if (sawRunning) break
  await page.waitForTimeout(250)
}
const final = { state: await item.getAttribute('data-state'), cost: await value('cost'), turns: await value('turns'), time: await value('time') }
log(`run ended: ${JSON.stringify(final)}`)

const recorded = await app.evaluate(() => globalThis.__events)
const ammo = recorded.filter((e) => e.event._tag === 'ammo-updated').map((e) => ({ t: e.t - t0, ...e.event }))
const distinct = (key) => [...new Set(samples.map((s) => s[key]))]
const turnsWhileRunning = distinct('turns').map(Number)
check(
  turnsWhileRunning.length >= 3 && turnsWhileRunning.every((n, i) => i === 0 || n > turnsWhileRunning[i - 1]),
  `the turns meter rose during the turn: ${turnsWhileRunning.join(' → ')}`,
)
check(samples.some((s) => s.cost !== '$0.00'), `the cost meter showed spend before the turn ended: ${distinct('cost').join(' → ')}`)
check(distinct('time').length >= 2, `the time meter moved during the turn: ${distinct('time').join(' → ')}`)
const last = ammo.at(-1)
check(final.state === 'idle' && Number(final.turns) === last?.turns && last.turns >= 7, `the meters at the end show the result: ${final.turns} turns, ${final.cost}`)

writeFileSync(join(dir, 'events.jsonl'), recorded.map((e) => JSON.stringify(e)).join('\n') + '\n')
writeFileSync(join(dir, 'summary.json'), JSON.stringify({ id, samples, ammo, final, failures }, null, 2))
await page.locator('.equipped').screenshot({ path: join(dir, 'panel.png') })
await app.close()
log(failures.length === 0 ? `ALL PASS, written to ${dir}` : `${failures.length} FAILED, written to ${dir}`)
process.exit(failures.length === 0 ? 0 : 1)
