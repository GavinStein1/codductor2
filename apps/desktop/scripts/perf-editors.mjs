// Key to paint for opening a slot picker in Create a Class, moving its cursor, and equipping, and for the lead
// model picker's builds column. Held to the screen's gate: fail above 100 ms.
//
//   node scripts/perf-editors.mjs --root <scratch state root> --out <dir> [--runs 7]
//
// It writes a cached catalog and one user class, so no session is opened and nothing is spent. Each run, by keys only,
// for secondary 1 (a picker with tune rows) and melee (one without): Return on the slot opens the picker, Down or Up
// moves the cursor between none and the first model, and Return equips it, saving the class through main. Each equip
// flips the value, so every run changes the summary and the class file, which is read back after each one. Then on the
// primary, with 20 saved builds: Return opens the lead model picker, Right moves into the builds column, Down (and Up)
// moves to the build to equip, and Return equips it with the model. The two builds hold 3 and 5 mounts, and each run
// equips the other one, so the summary's mount count and the class file change every run.
//
// The clock, all in the renderer's performance.now():
//   start   the keydown's timeStamp, read by a capture listener on window that runs before the app's.
//   commit  a MutationObserver sees the result: open, the slot's picker in the body; move, the cursor on the option;
//           into or move in the builds column, the build focused; equip, the picker gone and the summary's slot (for
//           a build, its mount count) showing the new value, before main answers.
//   shown   the second requestAnimationFrame callback after commit: that frame has been painted. The gate reads start to shown.
//   saved   for an equip, the same two frames after the notice reads main's answer, Saved Perf edit. Held to the same gate.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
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
  },
})
for (const key of ['root', 'out']) if (args[key] === undefined) throw new Error(`--${key} is required`)
mkdirSync(join(args.root, 'classes'), { recursive: true })
mkdirSync(args.out, { recursive: true })

const efforts = ['low', 'medium', 'high', 'xhigh', 'max']
const skills = ['code-review', 'security-review', 'simplify', 'run', 'dataviz', 'pdf', 'docx', 'xlsx', 'pptx', 'claude-api']
writeFileSync(
  join(args.root, 'catalog.json'),
  JSON.stringify({
    models: ['opus', 'sonnet', 'haiku'].map((value) => ({ value, supportedEffortLevels: efforts })),
    commands: [],
    skillListing: skills.map((name) => ({ name })),
    mcpServers: [],
  }),
)
// Two builds to switch between, and 18 more so the column holds a realistic list.
mkdirSync(join(args.root, 'builds'), { recursive: true })
const builds = [
  { id: 'perf-a', name: 'Perf a', attachments: skills.slice(0, 3) },
  { id: 'perf-b', name: 'Perf b', attachments: skills.slice(0, 5) },
  ...Array.from({ length: 18 }, (_, i) => ({ id: `perf-z${String(i).padStart(2, '0')}`, name: `Spare ${i + 1}`, attachments: skills.slice(0, 1 + (i % 10)) })),
]
for (const b of builds) writeFileSync(join(args.root, 'builds', `${b.id}.json`), JSON.stringify(b))
const id = 'perf-edit'
writeFileSync(
  join(args.root, 'classes', `${id}.json`),
  JSON.stringify({
    id,
    name: 'Perf edit',
    source: 'user',
    operator: { pack: 'poteto-mode', permissions: 'default' },
    primary: { model: 'haiku', effort: 'low', attachments: [] },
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

await page.evaluate(() => {
  const w = window
  w.__span = null
  w.__expect = null
  addEventListener(
    'keydown',
    (e) => {
      if (w.__expect !== null && e.key === w.__expect.key && !e.metaKey) w.__span = { start: e.timeStamp, expect: w.__expect }
    },
    { capture: true },
  )
  new MutationObserver(() => {
    const s = w.__span
    if (s === null) return
    if (s.commit !== undefined) {
      if (s.expect.kind !== 'commit' || s.answered !== undefined || document.querySelector('[data-notice="done"]')?.textContent !== 'Saved Perf edit.') return
      s.answered = performance.now()
      requestAnimationFrame(() => requestAnimationFrame(() => (s.saved = performance.now())))
      return
    }
    const { kind, slot, option, text } = s.expect
    const picker = document.querySelector(`.lo-picker[data-picker="${slot}"]`)
    const done =
      kind === 'open'
        ? picker !== null
        : kind === 'move'
          ? picker?.querySelector(`.gs-skill.selected[data-option="${option}"]`) != null
          : kind === 'build'
            ? picker?.querySelector(`.lo-builds.focused .lo-build.selected[data-build="${option}"]`) != null
            : picker === null && document.querySelector(s.expect.where ?? `.mw2-summary [data-slot="${slot}"]`)?.textContent?.includes(text)
    if (!done) return
    s.commit = performance.now()
    requestAnimationFrame(() => requestAnimationFrame(() => (s.shown = performance.now())))
  }).observe(document.body, { childList: true, subtree: true, characterData: true })
})

const { press, waitFor, openClasses } = menus(page)
await waitFor('menu-top')
await openClasses(id)
await page.locator('.mw2-panel .lo-record').waitFor({ timeout: 10_000 })
await press('Enter')
await press('ArrowDown')

async function span(expect) {
  await page.waitForTimeout(300)
  await page.evaluate((expect) => {
    window.__span = null
    window.__expect = expect
  }, expect)
  await press(expect.key)
  await page.waitForFunction((kind) => window.__span?.shown !== undefined && (kind !== 'commit' || window.__span?.saved !== undefined), expect.kind, { timeout: 5_000 })
  const s = await page.evaluate(() => window.__span)
  const ms = (t) => +(t - s.start).toFixed(1)
  return { shownMs: ms(s.shown), commitMs: ms(s.commit), ...(s.saved !== undefined && { savedMs: ms(s.saved) }) }
}
const onDisk = () => JSON.parse(readFileSync(join(args.root, 'classes', `${id}.json`), 'utf8'))
const written = { secondary1: (c, v) => (c.secondary1?.model ?? 'none').toUpperCase() === v, melee: (c, v) => (c.melee ?? 'none').toUpperCase() === v }

const runs = []
for (let run = 1; run <= Number(args.runs); run++) {
  const result = { run }
  for (const slot of ['secondary1', 'melee']) {
    if (slot === 'melee') for (let i = 0; i < 2; i++) await press('ArrowDown')
    const open = await span({ kind: 'open', slot, key: 'Enter' })
    // None to the first model, or back to none: the tile changes on every equip.
    const from = await page.locator('.lo-picker .gs-skill.selected').getAttribute('data-option')
    const option = from === 'none' ? 'opus' : 'none'
    const move = await span({ kind: 'move', slot, option, key: from === 'none' ? 'ArrowDown' : 'ArrowUp' })
    const next = option.toUpperCase()
    if (run === 1) await page.screenshot({ path: join(args.out, `picker-${slot}.png`) })
    const commit = await span({ kind: 'commit', slot, text: next, key: 'Enter' })
    result[slot] = { open, move, commit, value: next, written: written[slot](onDisk(), next) }
  }
  for (let i = 0; i < 3; i++) await press('ArrowUp')
  const target = onDisk().primary.attachments.length === 3 ? builds[1] : builds[0]
  const open = await span({ kind: 'open', slot: 'primary', key: 'Enter' })
  const into = await span({ kind: 'build', slot: 'primary', option: 'perf-a', key: 'ArrowRight' })
  // Down to perf-b; for perf-a, Down then a timed Up back.
  if (target.id === 'perf-a') await press('ArrowDown')
  const move = await span({ kind: 'build', slot: 'primary', option: target.id, key: target.id === 'perf-a' ? 'ArrowUp' : 'ArrowDown' })
  if (run === 1) await page.screenshot({ path: join(args.out, 'picker-builds.png') })
  const mounts = target.attachments.length
  const commit = await span({ kind: 'commit', slot: 'primary', where: '.mw2-mounted', text: `${mounts} OF 10 MOUNTED`, key: 'Enter' })
  const equipped = JSON.stringify(onDisk().primary.attachments) === JSON.stringify(target.attachments)
  result.builds = { open, into, move, commit, value: target.id, written: equipped }
  await press('ArrowDown')
  runs.push(result)
  console.log(JSON.stringify(result))
}
await app.close()

const stats = (xs) => {
  const s = [...xs].sort((a, b) => a - b)
  return { median: s[Math.floor(s.length / 2)], min: s[0], max: s.at(-1), over100: s.filter((x) => x > 100).length }
}
const summary = Object.fromEntries(
  ['secondary1', 'melee'].flatMap((slot) => [
    [`${slot} open`, stats(runs.map((r) => r[slot].open.shownMs))],
    [`${slot} move`, stats(runs.map((r) => r[slot].move.shownMs))],
    [`${slot} equip`, stats(runs.map((r) => r[slot].commit.shownMs))],
    [`${slot} saved`, stats(runs.map((r) => r[slot].commit.savedMs))],
  ]),
)
summary['lead picker open, 20 builds'] = stats(runs.map((r) => r.builds.open.shownMs))
summary['into the builds column'] = stats(runs.map((r) => r.builds.into.shownMs))
summary['builds column move'] = stats(runs.map((r) => r.builds.move.shownMs))
summary['equip a build'] = stats(runs.map((r) => r.builds.commit.shownMs))
summary['equip a build saved'] = stats(runs.map((r) => r.builds.commit.savedMs))
summary.reactCommit = stats(
  runs.flatMap((r) => [...['secondary1', 'melee', 'builds'].flatMap((slot) => [r[slot].open.commitMs, r[slot].move.commitMs, r[slot].commit.commitMs]), r.builds.into.commitMs]),
)
console.log(JSON.stringify({ runs: runs.length, ...summary }, null, 2))
writeFileSync(join(args.out, 'perf-editors.json'), JSON.stringify({ runs, summary }, null, 2))
const allWritten = runs.every((r) => r.secondary1.written && r.melee.written && r.builds.written)
console.log('every equip written to the class file:', allWritten)
process.exit(allWritten && Object.values(summary).every((s) => s.over100 === 0) ? 0 : 1)
