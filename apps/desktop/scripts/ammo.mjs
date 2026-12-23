// Drives the real app through one deploy of a class with a dollar limit and checks PR6's live bar.
//
//   node scripts/ammo.mjs --repo <scratch git repo on main> --root <state root> --class <user class id> --out <dir>
//
// The class file lives in <root>/classes. The new-workspace form deploys Bug hunt only, so this deploys the class
// with the same `workspaces.deploy` command the form sends, then opens the workspace from the sidebar. It allows every
// permission prompt and waits for the run to stop. Pass when the cost bar reaches the limit and the chat shows the
// stop reason. It also checks the panel's fired mounts against the stream's Skill calls, and its changed files against
// git, and writes the events, a screenshot of the app, and one of the panel to <out>.
import { execFileSync } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { parseArgs } from 'node:util'
import { _electron as electron } from 'playwright-core'

const { values: args } = parseArgs({
  options: {
    repo: { type: 'string' },
    root: { type: 'string' },
    class: { type: 'string' },
    out: { type: 'string' },
    briefing: {
      type: 'string',
      default:
        'Fire the code-review skill on packages/engine/src. Read every file in that folder in full first, then write REVIEW.md listing each finding with its file and line.',
    },
    'turn-timeout': { type: 'string', default: '900' },
  },
})
for (const key of ['repo', 'root', 'class', 'out']) if (args[key] === undefined) throw new Error(`--${key} is required`)
mkdirSync(args.out, { recursive: true })

const t0 = Date.now()
const log = (...parts) => console.log(`${((Date.now() - t0) / 1000).toFixed(1).padStart(6)} s `, ...parts)
const failures = []
const check = (ok, what) => {
  log(ok ? 'PASS' : 'FAIL', what)
  if (!ok) failures.push(what)
}

const app = await electron.launch({ args: [new URL('..', import.meta.url).pathname, `--root=${args.root}`] })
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
const events = () => app.evaluate(() => globalThis.__events)

const classes = await page.evaluate(() => window.loadout.invoke({ _tag: 'classes.list' }))
const loadout = classes.value.find((c) => c.id === args.class)
if (loadout === undefined) throw new Error(`no class ${args.class} in ${args.root}/classes`)
const limit = loadout.ammo.dollars
log(`class ${loadout.name}: ${loadout.primary.model}, $${limit} limit`)

const id = `${args.class}-${Date.now().toString(36)}`
// Not awaited: the reply comes when the briefing's turn ends.
await page.evaluate(
  ({ workspaceId, loadout, repo, briefing }) => void window.loadout.invoke({ _tag: 'workspaces.deploy', workspaceId, loadout, repo, briefing }),
  { workspaceId: id, loadout, repo: args.repo, briefing: args.briefing },
)
const item = page.locator(`[data-workspace="${id}"]`)
await item.click({ timeout: 60_000 })
const state = () => item.getAttribute('data-state')
await page.locator('.equipped').waitFor()
log('deployed and opened', id)

const meter = (name) => page.locator(`[data-meter="${name}"]`)
const deadline = Date.now() + Number(args['turn-timeout']) * 1000
let answered = 0
while (Date.now() < deadline) {
  const pending = page.locator('.ask button.allow')
  if ((await pending.count()) > 0) {
    await pending.first().click()
    answered++
  }
  const s = await state()
  if (s === 'idle' || s === 'stopped') break
  await page.waitForTimeout(500)
}
log(`run ended: ${await state()}, ${answered} prompts allowed`)
await page.waitForTimeout(2000)

const recorded = await events()
const ammo = recorded.filter((e) => e.event._tag === 'ammo-updated').map((e) => e.event)
const cost = ammo.at(-1)?.costUsd ?? 0
log(`ammo events: ${ammo.map((a) => `$${a.costUsd.toFixed(4)}`).join(', ')}`)

check((await state()) === 'stopped', `the run stopped (${await state()})`)
const stopRow = (await page.locator('.stop-row .label').allTextContents()).join(' | ')
check(/max-budget/i.test(stopRow), `the chat shows the stop reason: "${stopRow}"`)
const costPercent = Number(await meter('cost').getAttribute('data-percent'))
const costLabel = await meter('cost').locator('.eq-meter-value').textContent()
const fill = await meter('cost').locator('.eq-fill').evaluate((el) => el.getBoundingClientRect().width / el.parentElement.getBoundingClientRect().width)
check(cost >= limit && costPercent === 100 && fill > 0.999, `cost bar at the limit: ${costPercent}%, fill ${(fill * 100).toFixed(1)}%, "${costLabel}", spent $${cost.toFixed(4)}`)

// Fired mounts: the panel against the Skill calls in the stream.
const called = new Set(
  recorded.filter((e) => e.event._tag === 'row-appended' && e.event.row._tag === 'tool' && e.event.row.name === 'Skill').map((e) => e.event.row.input?.skill),
)
const expected = loadout.primary.attachments.filter((s) => called.has(s))
const shown = await page.locator('.eq-mount.fired').evaluateAll((els) => els.map((el) => el.dataset.mount))
const firedText = await page.locator('.eq-fired').textContent()
check(JSON.stringify(shown) === JSON.stringify(expected), `fired mounts ${JSON.stringify(shown)} match the stream's Skill calls ${JSON.stringify([...called])}: "${firedText}"`)

// Changed files: the panel against git, with the base found independently as the merge base with main.
const worktree = execFileSync('git', ['-C', args.repo, 'worktree', 'list', '--porcelain'], { encoding: 'utf8' })
  .split('\n')
  .find((l) => l.startsWith('worktree ') && l.endsWith(`/loadout/${id}`))
  .slice('worktree '.length)
const gitIn = (...a) => execFileSync('git', a, { cwd: worktree, encoding: 'utf8' })
const base = gitIn('merge-base', 'main', 'HEAD').trim()
const gitFiles = [...gitIn('diff', '--name-only', base).split('\n'), ...gitIn('ls-files', '--others', '--exclude-standard').split('\n')].filter(Boolean).sort()
const panelFiles = (await page.locator('[data-file]').evaluateAll((els) => els.map((el) => el.dataset.file))).sort()
check(JSON.stringify(panelFiles) === JSON.stringify(gitFiles), `changed files ${JSON.stringify(panelFiles)} match git since the base ${JSON.stringify(gitFiles)}`)
log('git diff --numstat since base:\n' + gitIn('diff', '--numstat', base))

writeFileSync(join(args.out, 'events.jsonl'), recorded.map((e) => JSON.stringify(e)).join('\n') + '\n')
await page.screenshot({ path: join(args.out, 'app.png') })
await page.locator('.equipped').screenshot({ path: join(args.out, 'panel.png') })
writeFileSync(join(args.out, 'summary.json'), JSON.stringify({ id, worktree, cost, ammo, stopRow, costPercent, costLabel, shown, called: [...called], panelFiles, gitFiles, answered, failures }, null, 2))
await app.close()
log(failures.length === 0 ? 'ALL PASS' : `${failures.length} FAILED`)
process.exit(failures.length === 0 ? 0 : 1)
