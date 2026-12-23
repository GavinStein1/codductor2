// Archives workspaces from the sidebar of the real app, over real git worktrees big enough that git takes seconds.
//
//   node build.mjs && node scripts/archive-ui.mjs [--files <n>] [--workspaces <n>] [--out <dir>]
//
// Makes a scratch repo of --files files (47,000 by default, the size of a repo where archive was reported dead), a
// scratch state root, and --workspaces idle workspaces on it, each with its own worktree. It opens no session. The
// first workspace is open, as the main menu's Escape leaves it.
//
// Then it clicks ARCHIVE on a row that is not open, clicks the same spot again --again-after ms later as someone does
// who saw nothing happen, clicks ARCHIVE on the open top row, and samples the sidebar every 50 ms. Passes when each
// click shows on its row within 300 ms, the second click neither asks nor fails anything, each row leaves the sidebar
// within 10 s and stays gone, the open workspace's row is gone by the time another workspace opens in its place, and
// both worktrees are gone from git and from disk. Screenshots of each step land in --out. Exits 1 on any failed check.
//
// The row leaves when main's `git status` of the worktree answers, which took 0.1 to 1.5 s in most runs and 6 s in one
// of ten. Deleting the files in place took git 24 s at best, so 10 s tells the two apart.
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { parseArgs } from 'node:util'
import { _electron as electron } from 'playwright-core'
import { menus } from './menus.mjs'

const { values: args } = parseArgs({
  options: {
    out: { type: 'string' },
    files: { type: 'string', default: '47000' },
    workspaces: { type: 'string', default: '6' },
    'again-after': { type: 'string', default: '150' },
  },
})
const here = new URL('..', import.meta.url).pathname
const dir = realpathSync(mkdtempSync(join(tmpdir(), 'loadout-archive-ui-')))
const out = args.out ?? dir
mkdirSync(out, { recursive: true })

const git = (cwd, ...a) => execFileSync('git', a, { cwd, stdio: ['ignore', 'pipe', 'pipe'] }).toString()

const repo = join(dir, 'owner', 'repo')
mkdirSync(repo, { recursive: true })
const fileCount = Number(args.files)
for (let d = 0; d * 200 < fileCount; d++) {
  mkdirSync(join(repo, `d${d}`))
  for (let f = d * 200; f < Math.min(fileCount, (d + 1) * 200); f++) writeFileSync(join(repo, `d${d}`, `f${f}.txt`), `${f}\n`)
}
git(repo, 'init', '-q', '-b', 'main')
git(repo, 'add', '-A')
git(repo, '-c', 'user.name=archive-ui', '-c', 'user.email=archive-ui@example.invalid', 'commit', '-q', '-m', 'files')

const root = join(dir, 'root')
const loadout = {
  id: 'match',
  name: 'Match',
  source: 'user',
  operator: { pack: 'poteto-mode', permissions: 'default' },
  primary: { model: 'opus', effort: 'high', attachments: [] },
  secondary1: null,
  secondary2: null,
  melee: null,
  tactical: null,
  lethal: null,
  ammo: { dollars: null, turns: null, minutes: null },
}
const ids = Array.from({ length: Number(args.workspaces) }, (_, i) => `archive-me-${i + 1}-${(0xa000 + i).toString(16)}`)
const worktreeOf = (id) => join(root, 'worktrees', 'repo', 'loadout', id)
for (const id of ids) git(repo, '-c', 'checkout.workers=4', 'worktree', 'add', '-q', '-b', `loadout/${id}`, worktreeOf(id), 'main')
console.log(`${ids.length} worktrees of ${fileCount} files under ${dir}`)

const app = await electron.launch({ args: [here, `--root=${root}`, `--user-data-dir=${join(dir, 'user-data')}`] })
const page = await app.firstWindow()
const failures = []
const check = (ok, what) => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`)
  if (!ok) failures.push(what)
}
const { waitFor, leaveMainMenu } = menus(page)

/**
 * Clicks the row's ARCHIVE and samples the sidebar until the row is gone: whether the row changed, what any row says
 * under it, and which workspace is open. `t` is milliseconds since the click. `againAfter` clicks the same spot once
 * more that many milliseconds in, if the row is still there.
 */
async function archive(id, againAfter = null) {
  const row = page.locator('.workspace-item').filter({ has: page.locator(`[data-workspace="${id}"]`) })
  await row.hover()
  const before = await row.evaluate((e) => e.outerHTML)
  const box = await row.locator('.archive').boundingBox()
  const spot = [box.x + box.width / 2, box.y + box.height / 2]
  await page.mouse.click(...spot)
  const clicked = Date.now()
  const samples = []
  let again = againAfter
  while (Date.now() - clicked < 60_000) {
    if (again !== null && Date.now() - clicked >= again) {
      again = null
      if ((await row.count()) === 1) await page.mouse.click(...spot)
    }
    const sample = await page.evaluate(
      ([id, before]) => {
        const button = document.querySelector(`[data-workspace="${id}"]`)
        const item = button?.closest('.workspace-item') ?? null
        return {
          present: item !== null,
          changed: item !== null && item.outerHTML !== before,
          note: document.querySelector('.sidebar .archive-confirm')?.textContent ?? null,
          open: document.querySelector('.workspace.active')?.dataset.workspace ?? null,
        }
      },
      [id, before],
    )
    samples.push({ t: Date.now() - clicked, ...sample })
    // A list that main read before the archive can still land. Watch three seconds more for the row to come back.
    const gone = samples.find((s) => !s.present)
    if (gone !== undefined && Date.now() - clicked - gone.t > 3_000) break
    await page.waitForTimeout(50)
  }
  return samples
}
const firstAt = (samples, when) => samples.find(when)?.t ?? null
const seconds = (ms) => (ms === null ? 'never' : `${(ms / 1000).toFixed(2)} s`)

try {
  await waitFor('menu-top')
  await page.evaluate(() => window.loadout.invoke({ _tag: 'workspaces.list' }))
  const db = new DatabaseSync(join(root, 'loadout.db'))
  ids.forEach((id, i) => {
    db.prepare('INSERT INTO workspaces (id, repo, branch, worktree, loadout_json, session_id, state, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run(id, repo, `loadout/${id}`, worktreeOf(id), JSON.stringify(loadout), `session-${id}`, 'idle', Date.now() + i)
    db.prepare('INSERT INTO deploys (id, workspace_id, class_id) VALUES (?, ?, ?)').run(id, id, loadout.id)
  })
  db.close()
  await leaveMainMenu()
  await page.locator(`.workspace.active[data-workspace="${ids[0]}"]`).waitFor({ timeout: 30_000 })
  await page.locator(`[data-workspace="${ids.at(-1)}"]`).waitFor({ timeout: 30_000 })
  await page.screenshot({ path: join(out, '1-sidebar.png') })

  const other = ids[2]
  const a = await archive(other, Number(args['again-after']))
  await page.screenshot({ path: join(out, '2-archived-other.png') })
  const aShown = firstAt(a, (s) => s.changed || !s.present)
  const aGone = firstAt(a, (s) => !s.present)
  console.log(`     ${other}: first change on the row ${seconds(aShown)}, row gone ${seconds(aGone)}`)
  check(aShown !== null && aShown <= 300, `a click on ARCHIVE shows on its row within 300 ms (${seconds(aShown)})`)
  check(aGone !== null && aGone <= 10_000, `the archived workspace leaves the sidebar within 10 s (${seconds(aGone)})`)
  check(!a.some((s) => s.present && s.t > (aGone ?? Infinity)), 'and does not come back')
  const note = a.find((s) => s.note !== null)
  check(note === undefined, note === undefined ? 'a second click asks nothing and fails nothing' : `a second click asks nothing and fails nothing (${seconds(note.t)}: ${note.note})`)
  check(!git(repo, 'worktree', 'list').includes(worktreeOf(other)) && !existsSync(worktreeOf(other)), 'its worktree is gone, from git and from disk')

  const top = ids[0]
  const b = await archive(top)
  await page.screenshot({ path: join(out, '3-archived-open.png') })
  const bShown = firstAt(b, (s) => s.changed || !s.present)
  const bMoved = firstAt(b, (s) => s.open !== top)
  const bGone = firstAt(b, (s) => !s.present)
  const stale = b.filter((s) => s.present && s.open !== top)
  console.log(`     ${top}: first change on the row ${seconds(bShown)}, another workspace opens ${seconds(bMoved)}, row gone ${seconds(bGone)}`)
  check(bShown !== null && bShown <= 300, `a click on the open workspace's ARCHIVE shows on its row within 300 ms (${seconds(bShown)})`)
  check(bGone !== null && bGone <= 10_000, `the open workspace leaves the sidebar within 10 s (${seconds(bGone)})`)
  check(!b.some((s) => s.present && s.t > (bGone ?? Infinity)), 'and does not come back')
  check(
    stale.length === 0,
    stale.length === 0
      ? 'its row is gone by the time another workspace opens'
      : `its row is gone by the time another workspace opens (it stayed ${seconds(stale.at(-1).t - stale[0].t + 50)} after ${stale[0].open} opened)`,
  )
  check(!git(repo, 'worktree', 'list').includes(worktreeOf(top)) && !existsSync(worktreeOf(top)), 'its worktree is gone, from git and from disk')
} catch (error) {
  failures.push(String(error))
  console.log(`FAIL ${error}`)
  await page.screenshot({ path: join(out, 'error.png') }).catch(() => {})
} finally {
  await app.close()
}
console.log(`screenshots in ${out}`)
if (failures.length > 0) process.exit(1)
console.log('PASS')
