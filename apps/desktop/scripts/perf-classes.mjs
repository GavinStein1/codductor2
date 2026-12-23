// Key to paint for moving between classes in Create a Class. Held to the screen's gate: fail above 100 ms.
//
//   node scripts/perf-classes.mjs --root <scratch state root> --out <dir> [--runs 7] [--classes 12]
//
// It writes a cached catalog and `--classes` user classes, so no session is opened and nothing is spent. Each run, by
// keys only, in Create a Class's list: Down to the next class, then Up back. Each move swaps the class summary, its
// art, and the class's combat record.
//
// The clock, all in the renderer's performance.now():
//   start   the keydown's timeStamp, read by a capture listener on window that runs before the app's.
//   commit  a MutationObserver sees the focus bar on the class and its summary on the right.
//   shown   the second requestAnimationFrame callback after commit: that frame has been painted. The gate reads start to shown.
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { parseArgs } from 'node:util'
import { _electron as electron } from 'playwright-core'
import { menus } from './menus.mjs'

const { values: args } = parseArgs({
  options: {
    root: { type: 'string' },
    out: { type: 'string' },
    exe: { type: 'string' },
    runs: { type: 'string', default: '7' },
    classes: { type: 'string', default: '12' },
  },
})
for (const key of ['root', 'out']) if (args[key] === undefined) throw new Error(`--${key} is required`)
mkdirSync(join(args.root, 'classes'), { recursive: true })
mkdirSync(args.out, { recursive: true })

const efforts = ['low', 'medium', 'high', 'xhigh', 'max']
const skills = ['code-review', 'security-review', 'simplify', 'run', 'artifact-design', 'docx', 'pdf', 'anthropic-skills:deep-research']
writeFileSync(
  join(args.root, 'catalog.json'),
  JSON.stringify({
    models: ['opus', 'fable', 'sonnet', 'haiku'].map((value) => ({ value, supportedEffortLevels: efforts })),
    commands: skills.map((name) => ({ name, description: `Does the ${name} job.` })),
    skillListing: skills.map((name) => ({ name })),
    mcpServers: [],
  }),
)
const ids = Array.from({ length: Number(args.classes) }, (_, i) => `perf-${String(i + 1).padStart(2, '0')}`)
for (const id of ids)
  writeFileSync(
    join(args.root, 'classes', `${id}.json`),
    JSON.stringify({
      id,
      name: `Perf ${id.slice(5)}`,
      source: 'user',
      operator: { pack: 'poteto-mode', permissions: 'default' },
      primary: { model: 'haiku', effort: 'low', attachments: skills.slice(0, 4) },
      secondary1: { model: 'sonnet', effort: 'medium', count: 2 },
      secondary2: null,
      melee: 'opus',
      tactical: null,
      lethal: null,
      ammo: { dollars: 1, turns: 20, minutes: 10 },
    }),
  )

const app = await electron.launch(
  args.exe === undefined
    ? { args: [new URL('..', import.meta.url).pathname, `--root=${args.root}`, `--user-data-dir=${join(args.out, 'user-data')}`] }
    : { executablePath: args.exe, args: [`--root=${args.root}`, `--user-data-dir=${join(args.out, 'user-data')}`] },
)
const page = await app.firstWindow()
page.on('pageerror', (e) => console.log('pageerror', e.message))
await app.evaluate(({ BrowserWindow }) => {
  const window = BrowserWindow.getAllWindows()[0]
  window.show()
  window.focus()
})

await page.evaluate(() => {
  const w = window
  w.__switch = null
  addEventListener(
    'keydown',
    (e) => {
      if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && document.querySelector('.mw2[data-screen="classes"]') !== null)
        w.__switch = { start: e.timeStamp, expect: w.__expect }
    },
    { capture: true },
  )
  new MutationObserver(() => {
    const s = w.__switch
    if (s === null || s.commit !== undefined) return
    if (document.querySelector(`.mw2-row.focused[data-row="class-${s.expect}"]`) === null) return
    if (document.querySelector(`.mw2-summary[data-class="${s.expect}"]`) === null) return
    s.commit = performance.now()
    requestAnimationFrame(() => requestAnimationFrame(() => (s.shown = performance.now())))
  }).observe(document.body, { childList: true, subtree: true, characterData: true, attributes: true })
})

const { press, waitFor, openClasses } = menus(page)
await waitFor('menu-top')
await openClasses(ids[3])
await page.locator('.mw2-panel .lo-record').waitFor({ timeout: 10_000 })

async function measure(key, expect) {
  await page.waitForTimeout(300)
  await page.evaluate((expect) => {
    window.__switch = null
    window.__expect = expect
  }, expect)
  await press(key)
  await page.waitForFunction(() => window.__switch?.shown !== undefined, null, { timeout: 5_000 })
  const s = await page.evaluate(() => window.__switch)
  return { shownMs: +(s.shown - s.start).toFixed(1), commitMs: +(s.commit - s.start).toFixed(1) }
}

const runs = []
for (let run = 1; run <= Number(args.runs); run++) {
  const down = await measure('ArrowDown', ids[4])
  if (run === 1) await page.screenshot({ path: join(args.out, 'classes-down.png') })
  const up = await measure('ArrowUp', ids[3])
  const result = { run, down, up }
  runs.push(result)
  console.log(JSON.stringify(result))
}
await app.close()

const stats = (xs) => {
  const s = [...xs].sort((a, b) => a - b)
  return { median: s[Math.floor(s.length / 2)], min: s[0], max: s.at(-1), over100: s.filter((x) => x > 100).length }
}
const summary = {
  runs: runs.length,
  classes: ids.length,
  down: stats(runs.map((r) => r.down.shownMs)),
  up: stats(runs.map((r) => r.up.shownMs)),
  commit: stats(runs.flatMap((r) => [r.down.commitMs, r.up.commitMs])),
}
console.log(JSON.stringify(summary, null, 2))
writeFileSync(join(args.out, 'perf-classes.json'), JSON.stringify({ runs, summary }, null, 2))
process.exit(summary.down.over100 === 0 && summary.up.over100 === 0 ? 0 : 1)
