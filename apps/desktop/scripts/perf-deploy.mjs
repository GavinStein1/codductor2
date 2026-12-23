// Command Return to chat view. PR4's gate: fail above 300 ms, not counting worktree creation.
//
//   node scripts/perf-deploy.mjs --repo <scratch git repo> --root <scratch state root> --out <dir> [--runs 7] [--exe <packaged binary>]
//
// Each run deploys a real session with key presses only: Command N opens the main menu, GAME MODE takes the repo,
// BRIEFING a one-line briefing, Command Return opens DEPLOY's class picker, and Command Return on a cheap user class
// (Haiku, no mounts) deploys it. It waits for the turn to end before the next run, so no session works during a
// measurement.
//
// The clock, all in the renderer's performance.now():
//   start   the deploying Command Return keydown's timeStamp, read by a capture listener on window that runs before the app's.
//   commit  a MutationObserver sees the chat's first row in the DOM. React has committed the chat view.
//   frame   the first requestAnimationFrame callback after commit: the frame that paints the chat begins.
//   shown   the second requestAnimationFrame callback: that frame has been painted. The gate reads start to shown.
// Worktree creation happens in main after the chat is shown. The script times `git worktree add` in main and checks,
// per run, that it began after `shown`, so the span cannot contain it.
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { parseArgs } from 'node:util'
import { _electron as electron } from 'playwright-core'
import { menus } from './menus.mjs'

const { values: args } = parseArgs({
  options: {
    repo: { type: 'string' },
    root: { type: 'string' },
    out: { type: 'string' },
    exe: { type: 'string' },
    runs: { type: 'string', default: '7' },
    briefing: { type: 'string', default: 'Reply with the single word ok.' },
  },
})
for (const key of ['repo', 'root', 'out']) if (args[key] === undefined) throw new Error(`--${key} is required`)
mkdirSync(join(args.root, 'classes'), { recursive: true })
mkdirSync(args.out, { recursive: true })
writeFileSync(
  join(args.root, 'classes', 'perf-haiku.json'),
  JSON.stringify({
    id: 'perf-haiku',
    name: 'Perf haiku',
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

// In main: every event sent to the renderer, and each `git worktree add`, with wall-clock times.
await app.evaluate(({ BrowserWindow }) => {
  const window = BrowserWindow.getAllWindows()[0]
  window.show()
  window.focus()
  const contents = window.webContents
  const send = contents.send.bind(contents)
  globalThis.__events = []
  contents.send = (channel, ...rest) => {
    if (channel === 'event') globalThis.__events.push({ t: Date.now(), event: rest[1] })
    return send(channel, ...rest)
  }
  globalThis.__git = []
  const cp = process.getBuiltinModule('node:child_process')
  const execFileSync = cp.execFileSync
  cp.execFileSync = function (file, argv, ...rest) {
    const start = Date.now()
    try {
      return execFileSync.call(this, file, argv, ...rest)
    } finally {
      if (file === 'git' && argv?.includes('worktree') && argv.includes('add')) globalThis.__git.push({ start, end: Date.now(), argv })
    }
  }
  process.getBuiltinModule('node:module').syncBuiltinESMExports()
})

// In the renderer: the clock described above.
await page.evaluate(() => {
  const w = window
  w.__deploy = null
  addEventListener('keydown', (e) => (e.metaKey && e.key === 'Enter' ? (w.__deploy = { start: e.timeStamp }) : null), { capture: true })
  new MutationObserver(() => {
    const d = w.__deploy
    const row = document.querySelector('.chat [data-row]')
    if (d === null || d.commit !== undefined || row === null) return
    d.commit = performance.now()
    d.row = { id: row.dataset.row, text: row.querySelector('.prose')?.textContent }
    // performance.now(), not the callback's argument, which is the frame's scheduled start and can precede the commit.
    requestAnimationFrame(() => {
      d.frame = performance.now()
      requestAnimationFrame(() => (d.shown = performance.now()))
    })
  }).observe(document.body, { childList: true, subtree: true })
})

const { press, chooseRepo, writeBriefing, pickClass, nextWorkspace, waitFor } = menus(page)
const runs = []
await waitFor('menu-top')
for (let run = 1; run <= Number(args.runs); run++) {
  await press('Meta+n')
  await waitFor('menu-top')
  await chooseRepo(args.repo)
  await writeBriefing(args.briefing)
  const id = await nextWorkspace()
  await pickClass('perf-haiku')
  // Let the typing's frames settle, so the key lands on an idle renderer as a person's would.
  await page.waitForTimeout(300)
  await page.evaluate(() => (window.__deploy = null))
  await press('Meta+Enter')
  await page.waitForFunction(() => window.__deploy?.shown !== undefined, null, { timeout: 5_000 })
  const d = await page.evaluate(() => ({ ...window.__deploy, origin: performance.timeOrigin }))

  // The session runs to the end of its turn before the next measurement.
  const workspace = page.locator(`[data-workspace="${id}"]`)
  await workspace.waitFor({ timeout: 60_000 })
  await page.waitForFunction((wid) => ['idle', 'stopped'].includes(document.querySelector(`[data-workspace="${wid}"]`)?.dataset.state), id, { timeout: 180_000 })
  const { events, git } = await app.evaluate(() => ({ events: globalThis.__events, git: globalThis.__git }))
  const wall = (t) => d.origin + t
  const add = git.find((g) => g.argv.some((a) => String(a).endsWith(`/loadout/${id}`)))
  const mainRow = events.find((e) => e.t >= wall(d.start) && e.event._tag === 'row-appended' && e.event.row._tag === 'user')
  const cost = events.filter((e) => e.t >= wall(d.start) && e.event._tag === 'ammo-updated').at(-1)?.event.costUsd ?? null
  const result = {
    run,
    id,
    shownMs: +(d.shown - d.start).toFixed(1),
    commitMs: +(d.commit - d.start).toFixed(1),
    frameMs: +(d.frame - d.start).toFixed(1),
    row: d.row,
    worktreeAddMs: add === undefined ? null : add.end - add.start,
    worktreeAddStartedAfterShownMs: add === undefined ? null : +(add.start - wall(d.shown)).toFixed(0),
    mainUserRowMs: mainRow === undefined ? null : +(mainRow.t - wall(d.start)).toFixed(0),
    cost,
  }
  runs.push(result)
  console.log(JSON.stringify(result))
}
await app.close()

const shown = runs.map((r) => r.shownMs).sort((a, b) => a - b)
const median = shown[Math.floor(shown.length / 2)]
const errors = runs.filter((r) => r.row.text !== args.briefing || r.worktreeAddStartedAfterShownMs === null || r.worktreeAddStartedAfterShownMs < 0)
const summary = {
  runs: runs.length,
  shownMs: { median, min: shown[0], max: shown.at(-1) },
  over300: shown.filter((x) => x > 300).length,
  errors: errors.map((r) => r.run),
  spendUsd: +runs.reduce((s, r) => s + (r.cost ?? 0), 0).toFixed(4),
}
console.log(JSON.stringify(summary, null, 2))
writeFileSync(join(args.out, 'perf-deploy.json'), JSON.stringify({ runs, summary }, null, 2))
process.exit(summary.over300 === 0 && errors.length === 0 ? 0 : 1)
