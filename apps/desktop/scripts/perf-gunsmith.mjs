// Time to open the gunsmith's skill list with 100 skills, and to mount and unmount a skill from the list, each of which
// saves the class. PR5's gate: fail above 100 ms.
//
//   node scripts/perf-gunsmith.mjs --root <scratch state root> --out <dir> [--runs 7] [--skills 100] [--exe <packaged binary>]
//
// The real catalog has about 33 mountable skills. The script writes the state root's cached catalog, the file main
// reads for `catalog.get` and `classes.list`, with `--skills` mountable skills: one session's real models, and skills
// named perf-skill-001 and up, each with a one-sentence description. It also writes a user class with no mounts, so
// the list shows every skill. No session is opened and nothing is spent.
//
// Each run, in Create a Class with that class focused, presses R. On the open list it presses Return, which
// mounts the first row, then Backspace, which unmounts it from the list, then Escape. Each mount and unmount sends the
// class to `classes.save`, and the class file is read back after each one. The clock, all in the renderer's
// performance.now():
//   start   the keydown's timeStamp, read by a capture listener on window that runs before the app's.
//   shell   (open only) a MutationObserver sees `.gunsmith` in the DOM: React committed the screen, before the catalog arrives.
//   commit  the observer sees the result in the DOM. Open: all `--skills` rows of the list, after the catalog came back
//           over IPC. Mount: the focused row reads `✓ MOUNT 01`. Unmount: it reads `↵ MOUNT 01` again.
//   frame   the first requestAnimationFrame callback after commit: the frame that paints it begins.
//   shown   the second requestAnimationFrame callback: that frame has been painted. The gate reads start to shown.
//   saved   (mount and unmount) the same two frames after the notice reads main's answer, Saved Perf empty. The key
//           clears the notice, so this is the answer to this key. Held to the same gate.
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
writeFileSync(
  join(args.root, 'classes', 'perf-empty.json'),
  JSON.stringify({
    id: 'perf-empty',
    name: 'Perf empty',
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

await page.evaluate((count) => {
  const w = window
  w.__span = null
  const side = () => document.querySelector('.gs-skill.selected .gs-skill-side')?.textContent
  /** When each key's result is in the DOM. */
  const done = {
    r: () => document.querySelectorAll('.gs-skill').length >= count,
    Enter: () => side() === '✓ MOUNT 01',
    Backspace: () => side() === '↵ MOUNT 01',
  }
  w.__arm = (key) => (w.__span = { key })
  addEventListener('keydown', (e) => (w.__span?.key === e.key && w.__span.start === undefined ? (w.__span.start = e.timeStamp) : null), { capture: true })
  const answered = () => document.querySelector('.gs-notice.done')?.textContent === 'Saved Perf empty.'
  new MutationObserver(() => {
    const d = w.__span
    if (d?.start === undefined) return
    if (d.shell === undefined && document.querySelector('.gunsmith') !== null) d.shell = performance.now()
    if (d.commit === undefined && done[d.key]()) {
      d.commit = performance.now()
      d.rows = document.querySelectorAll('.gs-skill').length
      d.tally = document.querySelector('.gs-tally')?.textContent
      d.pos = document.querySelector('.gs-pos')?.textContent
      // performance.now(), not the callback's argument, which is the frame's scheduled start and can precede the commit.
      requestAnimationFrame(() => {
        d.frame = performance.now()
        requestAnimationFrame(() => (d.shown = performance.now()))
      })
    }
    // Main's answer to a mount or unmount, painted.
    if (d.commit !== undefined && d.key !== 'r' && d.answered === undefined && answered()) {
      d.answered = performance.now()
      requestAnimationFrame(() => requestAnimationFrame(() => (d.saved = performance.now())))
    }
  }).observe(document.body, { childList: true, subtree: true, characterData: true })
}, count)

const { press, waitFor, openClasses, focusRow } = menus(page)
const ms = (x) => +x.toFixed(1)
/** Presses `key` on a settled renderer and returns its span. */
async function span(key) {
  // Let the screen settle, so the key lands on an idle renderer as a person's would.
  await page.waitForTimeout(300)
  await page.evaluate((key) => window.__arm(key), key)
  await press(key)
  await page.waitForFunction((key) => window.__span?.shown !== undefined && (key === 'r' || window.__span?.saved !== undefined), key, { timeout: 5_000 })
  const d = await page.evaluate(() => window.__span)
  return {
    shownMs: ms(d.shown - d.start),
    commitMs: ms(d.commit - d.start),
    frameMs: ms(d.frame - d.start),
    ...(key === 'r' && { shellMs: ms(d.shell - d.start) }),
    ...(key !== 'r' && { savedMs: ms(d.saved - d.start), mounts: onDisk() }),
    rows: d.rows,
    tally: d.tally,
    pos: d.pos,
  }
}
/** The class file's mounts, read back from disk. */
const onDisk = () => JSON.stringify(JSON.parse(readFileSync(join(args.root, 'classes', 'perf-empty.json'), 'utf8')).primary.attachments)
/** What each span must show when it is done: every row, the line under the list, and for a save the class file's mounts. */
const expected = {
  open: { rows: count, tally: `0 MOUNTED · ${count} FREE`, pos: `01 / ${count}` },
  mount: { rows: count, tally: `1 MOUNTED · ${count - 1} FREE`, pos: `01 / ${count}`, mounts: JSON.stringify([names[0]]) },
  unmount: { rows: count, tally: `0 MOUNTED · ${count} FREE`, pos: `01 / ${count}`, mounts: '[]' },
}
const runs = []
await waitFor('menu-top')
await openClasses()
for (let run = 1; run <= Number(args.runs); run++) {
  await waitFor('classes', 10_000)
  await focusRow('class-perf-empty')
  if ((await page.locator('.mw2-row.focused.broken').count()) > 0) throw new Error(`perf-empty does not parse: ${await page.locator('.mw2-about-text').textContent()}`)
  const result = { run, open: await span('r'), mount: await span('Enter'), unmount: await span('Backspace') }
  runs.push(result)
  console.log(JSON.stringify(result))
  await press('Escape')
}
await app.close()

const median = (xs) => xs[Math.floor(xs.length / 2)]
const sorted = (name, field) => runs.map((r) => r[name][field]).sort((a, b) => a - b)
const range = (xs) => ({ median: median(xs), min: xs[0], max: xs.at(-1) })
function stats(name) {
  const shown = sorted(name, 'shownMs')
  const saved = name === 'open' ? [] : sorted(name, 'savedMs')
  return {
    shownMs: range(shown),
    ...(name !== 'open' && { savedMs: range(saved) }),
    commitMs: range(sorted(name, 'commitMs')),
    over100: [...shown, ...saved].filter((x) => x > 100).length,
    errors: runs.filter((r) => Object.entries(expected[name]).some(([k, v]) => r[name][k] !== v)).map((r) => r.run),
  }
}
const spans = Object.keys(expected)
const summary = { runs: runs.length, skills: count, ...Object.fromEntries(spans.map((name) => [name, stats(name)])) }
console.log(JSON.stringify(summary, null, 2))
writeFileSync(join(args.out, 'perf-gunsmith.json'), JSON.stringify({ runs, summary }, null, 2))
process.exit(spans.every((name) => summary[name].over100 === 0 && summary[name].errors.length === 0) ? 0 : 1)
