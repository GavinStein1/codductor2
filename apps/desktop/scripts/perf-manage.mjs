// Key to paint for the class options popup's rename save and delete confirm, against Create a Class's gate: fail above
// 100 ms.
//
//   node scripts/perf-manage.mjs --root <scratch state root> --out <dir> [--runs 7] [--skills 100] [--exe <packaged binary>]
//
// Like perf-gunsmith.mjs, it writes a cached catalog with `--skills` mountable skills and one user class, perf-base, so
// no session is opened and nothing is spent. Each run, by keys only, in Create a Class with perf-base focused: O and
// Return duplicate it as perf-base-2, which lands picked. O, Down, Return opens the rename
// field, a new name is typed, and Return saves it. O, Down, Down, Return arms the delete, and Return confirms it. The
// copy is gone at the end of each run and the pick falls back to perf-base, so every run starts from the same disk.
//
// The clock, all in the renderer's performance.now():
//   start   the Return keydown's timeStamp, read by a capture listener on window that runs before the app's, while the
//           menu is renaming or deleting.
//   commit  a MutationObserver sees the result in the DOM. Rename: the list's row reads the new name, before main
//           answers (`tab`), and the notice reads "Saved <name>.", after main parsed and wrote the class (`saved`).
//           Delete: the list shows without perf-base-2, after main deleted the file and answered `classes.list`, which parses every
//           class against the catalog.
//   shown   the second requestAnimationFrame callback after commit: that frame has been painted. The gate reads start
//           to shown, for the rename on main's answer.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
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
    skills: { type: 'string', default: '100' },
  },
})
for (const key of ['root', 'out']) if (args[key] === undefined) throw new Error(`--${key} is required`)
const count = Number(args.skills)
mkdirSync(join(args.root, 'classes'), { recursive: true })
mkdirSync(args.out, { recursive: true })

const efforts = ['low', 'medium', 'high', 'xhigh', 'max']
const names = Array.from({ length: count }, (_, i) => `perf-skill-${String(i + 1).padStart(3, '0')}`)
writeFileSync(
  join(args.root, 'catalog.json'),
  JSON.stringify({
    models: ['opus', 'fable', 'sonnet', 'haiku'].map((value) => ({ value, supportedEffortLevels: efforts })),
    commands: names.map((name) => ({ name, description: `Does the ${name} job when the task fits, and nothing else.` })),
    skillListing: names.map((name) => ({ name })),
    mcpServers: [],
  }),
)
const base = 'perf-base'
const copy = 'perf-base-2'
writeFileSync(
  join(args.root, 'classes', `${base}.json`),
  JSON.stringify({
    id: base,
    name: 'Perf base',
    source: 'user',
    operator: { pack: 'poteto-mode', permissions: 'default' },
    primary: { model: 'haiku', effort: 'low', attachments: names.slice(0, 4) },
    secondary1: null,
    secondary2: null,
    melee: null,
    tactical: null,
    lethal: null,
    ammo: { dollars: null, turns: null, minutes: null },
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

await page.evaluate((copy) => {
  const w = window
  w.__tab = null
  w.__save = null
  w.__delete = null
  w.__expect = ''
  addEventListener(
    'keydown',
    (e) => {
      if (e.key !== 'Enter') return
      const state = document.querySelector('.lo-menu')?.dataset.menu
      if (state === 'renaming') {
        w.__tab = { start: e.timeStamp }
        w.__save = { start: e.timeStamp }
      }
      if (state === 'deleting') w.__delete = { start: e.timeStamp }
    },
    { capture: true },
  )
  const painted = (d) => {
    d.commit = performance.now()
    requestAnimationFrame(() => requestAnimationFrame(() => (d.shown = performance.now())))
  }
  new MutationObserver(() => {
    const t = w.__tab
    if (t !== null && t.commit === undefined && document.querySelector(`.mw2-row[data-row="class-${copy}"] .mw2-row-label`)?.textContent === w.__expect) painted(t)
    const s = w.__save
    if (s !== null && s.commit === undefined && document.querySelector('[data-notice]')?.textContent === `Saved ${w.__expect}.`) painted(s)
    const d = w.__delete
    if (d !== null && d.commit === undefined && document.querySelector('.mw2-row.focused') !== null && document.querySelector(`.mw2-row[data-row="class-${copy}"]`) === null) painted(d)
  }).observe(document.body, { childList: true, subtree: true, characterData: true })
}, copy)

const { press, waitFor, openClasses, focusRow } = menus(page)
const settle = () => page.waitForTimeout(300)
const runs = []
await waitFor('menu-top')
await openClasses()
for (let run = 1; run <= Number(args.runs); run++) {
  await focusRow(`class-${base}`)
  await press('o')
  await press('Enter')
  await page.locator(`.mw2-row.focused[data-row="class-${copy}"]`).waitFor({ timeout: 10_000 })
  // Rename the copy.
  const name = `Run ${run}`
  await page.evaluate((name) => (window.__expect = name), name)
  await press('o')
  await press('ArrowDown')
  await press('Enter')
  await page.keyboard.type(name)
  if (run === 1) await page.screenshot({ path: join(args.out, 'popup-renaming.png') })
  // Let the screen settle, so each key lands on an idle renderer as a person's would.
  await settle()
  await page.evaluate(() => ((window.__tab = null), (window.__save = null)))
  await press('Enter')
  await page.waitForFunction(() => window.__save?.shown !== undefined && window.__tab?.shown !== undefined, null, { timeout: 5_000 })
  const renamed = JSON.parse(readFileSync(join(args.root, 'classes', `${copy}.json`), 'utf8')).name === name
  // Arm the delete, then confirm it.
  await press('o')
  await press('ArrowDown')
  await press('ArrowDown')
  await press('Enter')
  if (run === 1) await page.screenshot({ path: join(args.out, 'popup-armed.png') })
  await settle()
  await page.evaluate(() => (window.__delete = null))
  await press('Enter')
  await page.waitForFunction(() => window.__delete?.shown !== undefined, null, { timeout: 5_000 })
  const t = await page.evaluate(() => ({ tab: window.__tab, save: window.__save, del: window.__delete }))
  const ms = (x) => +x.toFixed(1)
  const result = {
    run,
    tabShownMs: ms(t.tab.shown - t.tab.start),
    saveShownMs: ms(t.save.shown - t.save.start),
    saveCommitMs: ms(t.save.commit - t.save.start),
    deleteShownMs: ms(t.del.shown - t.del.start),
    deleteCommitMs: ms(t.del.commit - t.del.start),
    renamed,
    deleted: !existsSync(join(args.root, 'classes', `${copy}.json`)),
  }
  runs.push(result)
  console.log(JSON.stringify(result))
}
await app.close()

const stats = (xs) => {
  const s = [...xs].sort((a, b) => a - b)
  return { median: s[Math.floor(s.length / 2)], min: s[0], max: s.at(-1), over100: s.filter((x) => x > 100).length }
}
const errors = runs.filter((r) => !r.renamed || !r.deleted).map((r) => r.run)
const summary = {
  runs: runs.length,
  skills: count,
  renameTab: stats(runs.map((r) => r.tabShownMs)),
  renameSaved: stats(runs.map((r) => r.saveShownMs)),
  renameCommit: stats(runs.map((r) => r.saveCommitMs)),
  delete: stats(runs.map((r) => r.deleteShownMs)),
  deleteCommit: stats(runs.map((r) => r.deleteCommitMs)),
  errors,
}
console.log(JSON.stringify(summary, null, 2))
writeFileSync(join(args.out, 'perf-manage.json'), JSON.stringify({ runs, summary }, null, 2))
process.exit(summary.renameSaved.over100 === 0 && summary.delete.over100 === 0 && errors.length === 0 ? 0 : 1)
