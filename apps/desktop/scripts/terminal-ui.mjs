// The workspace panel's TERMINAL tab, in the real app over a real worktree, with no Claude session.
//
//   node build.mjs && node scripts/terminal-ui.mjs [--out <dir>] [--exe <packaged binary>]
//
// Makes a git repo and a worktree under /tmp, starts the app on a fresh --root, and once main has opened its store,
// writes one idle workspace over that worktree into it, as a deploy would but with no session, so it spends nothing.
// Escape leaves the main menu for the workspace. Passes when TERMINAL widens the panel and opens a shell whose `pwd`
// prints the worktree, EQUIPPED and back shows the same output, `exit` prints the exited line and Enter starts a new
// shell with another pid, and archiving the workspace ends that shell's process. The page logs no CSP violation.
// Without --exe it runs this folder's build (dist/main/main.js) with the dev Electron. Screenshots of each step land
// in --out. Exits 1 on any failed check, and after two minutes in all.
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { parseArgs } from 'node:util'
import { _electron as electron } from 'playwright-core'
import { menus } from './menus.mjs'

const { values: args } = parseArgs({ options: { out: { type: 'string' }, exe: { type: 'string' } } })
const here = new URL('..', import.meta.url).pathname
// Under /tmp, so the worktree's path fits on one row of a 60-column terminal.
const dir = realpathSync(mkdtempSync('/tmp/loadout-terminal-ui-'))
const out = args.out ?? mkdtempSync(join(tmpdir(), 'loadout-terminal-ui-shots-'))
mkdirSync(out, { recursive: true })

const git = (cwd, ...a) => execFileSync('git', a, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
const repo = join(dir, 'repo')
mkdirSync(repo)
git(repo, 'init', '-q', '-b', 'main')
writeFileSync(join(repo, 'README.md'), '# terminal\n')
git(repo, 'add', '.')
git(repo, '-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm', 'init')
const id = 'terminal-ui'
const branch = `loadout/${id}`
const worktree = join(dir, 'wt')
git(repo, 'worktree', 'add', '-q', '-b', branch, worktree)

const root = join(dir, 'root')
const loadout = {
  id: 'night-shift',
  name: 'Night shift',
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

const app = await electron.launch(
  args.exe === undefined
    ? { args: [here, `--root=${root}`, `--user-data-dir=${join(dir, 'user-data')}`] }
    : { executablePath: args.exe, args: [`--root=${root}`, `--user-data-dir=${join(dir, 'user-data')}`] },
)
const deadline = setTimeout(() => {
  console.log('FAIL the run took over two minutes')
  void app.close().finally(() => process.exit(1))
}, 120_000)
const page = await app.firstWindow()
const failures = []
const check = (ok, what) => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`)
  if (!ok) failures.push(what)
}
const consoleErrors = []
page.on('console', (m) => m.type() === 'error' && consoleErrors.push(m.text()))
page.on('pageerror', (e) => consoleErrors.push(e.message))
const { waitFor, leaveMainMenu } = menus(page)

/** The terminal's rows as drawn, each trimmed. */
const rows = () => page.evaluate(() => [...document.querySelectorAll('.terminal-view .xterm-rows > div')].map((r) => r.textContent.trim()))
async function waitForRow(match, what, timeout = 20_000) {
  const until = Date.now() + timeout
  while (Date.now() < until) {
    const found = (await rows()).find(match)
    if (found !== undefined) return found
    await page.waitForTimeout(100)
  }
  throw new Error(`no row ${what} in:\n${(await rows()).filter((r) => r !== '').join('\n')}`)
}
const alive = (pid) => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}
async function gone(pid, timeout = 5_000) {
  const until = Date.now() + timeout
  while (alive(pid) && Date.now() < until) await new Promise((r) => setTimeout(r, 100))
  return !alive(pid)
}
const type = async (text) => {
  await page.keyboard.type(text)
  await page.keyboard.press('Enter')
}
/** Asks the shell for its pid, and answers it once it shows a row the echo's own row cannot match. */
async function shellPid() {
  const before = new Set((await rows()).filter((r) => /^pid=\d+$/.test(r)))
  await type('echo pid=$$')
  return Number((await waitForRow((r) => /^pid=\d+$/.test(r) && !before.has(r), 'with a new pid')).slice('pid='.length))
}
const panelWidth = () => page.evaluate(() => document.querySelector('.panel').getBoundingClientRect().width)
const tab = (name) => page.locator(`.panel-tab[data-tab="${name}"]`)

try {
  await waitFor('menu-top')
  // Main opens its store, and so creates its tables, as the menu reads the workspace list.
  const db = new DatabaseSync(join(root, 'loadout.db'), { timeout: 5000 })
  db.prepare('INSERT INTO workspaces (id, repo, branch, worktree, loadout_json, session_id, state, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run(id, repo, branch, worktree, JSON.stringify(loadout), crypto.randomUUID(), 'idle', Date.now())
  db.prepare('INSERT INTO deploys (id, workspace_id, class_id) VALUES (?, ?, ?)').run(id, id, loadout.id)
  db.close()
  await leaveMainMenu()
  await page.locator(`.workspace.active[data-workspace="${id}"]`).waitFor({ timeout: 10_000 })
  check((await page.locator('.panel-tab.active').getAttribute('data-tab')) === 'equipped', 'the panel opens on EQUIPPED')
  const narrow = await panelWidth()
  check(narrow === 336, `the EQUIPPED panel is 336 px wide (${narrow})`)

  await tab('terminal').click()
  await page.locator('.terminal-view .xterm').waitFor({ timeout: 5_000 })
  const wide = await panelWidth()
  const expected = Math.min(560, (await page.evaluate(() => window.innerWidth)) * 0.42)
  check(Math.abs(wide - expected) < 1, `TERMINAL widens the panel to ${wide} px (min(560px, 42vw) is ${expected})`)
  await page.locator('.terminal-view').click()
  const first = await shellPid()
  check(alive(first), `TERMINAL opens a shell, pid ${first}`)
  const spill = await page.evaluate(() => {
    const frame = document.querySelector('.terminal-view').getBoundingClientRect()
    const screen = document.querySelector('.terminal-view .xterm-screen').getBoundingClientRect()
    return Math.max(screen.bottom - (frame.bottom - 1), screen.right - (frame.right - 1))
  })
  check(spill <= 0, `the rows stay inside the frame's edge (${spill.toFixed(1)} px past it)`)
  await type('pwd')
  await waitForRow((r) => r === worktree, `reading ${worktree}`)
  check(true, `pwd prints the worktree, ${worktree}`)
  check((await page.locator('.chat .composer').count()) === 1, 'the chat stays beside it')
  await page.screenshot({ path: join(out, '1-terminal-pwd.png') })

  await tab('equipped').click()
  await page.locator('.panel .equipped').waitFor({ timeout: 5_000 })
  check((await page.locator('.terminal-view').count()) === 0 && (await panelWidth()) === 336, 'EQUIPPED shows the class again at 336 px')
  await page.screenshot({ path: join(out, '2-equipped.png') })
  await tab('terminal').click()
  await waitForRow((r) => r === worktree, `reading ${worktree} after coming back`, 5_000)
  check(alive(first), 'back on TERMINAL, the same shell shows its earlier output')
  await page.screenshot({ path: join(out, '3-terminal-again.png') })

  await page.locator('.terminal-view').click()
  await type('exit')
  await waitForRow((r) => r.startsWith('Shell exited with code 0') && r.includes('Enter starts a new one'), 'saying the shell exited')
  check(await gone(first), `exit prints the exited line and shell ${first} is gone`)
  await page.screenshot({ path: join(out, '4-exited.png') })
  await page.keyboard.press('Enter')
  const second = await shellPid()
  check(second !== first && alive(second), `Enter starts a new shell, pid ${second}`)
  await page.screenshot({ path: join(out, '5-new-shell.png') })

  const row = page.locator('.workspace-item').filter({ has: page.locator(`[data-workspace="${id}"]`) })
  await row.hover()
  await row.locator('.archive').click()
  await waitFor('menu-top', 10_000)
  check(await gone(second), `archiving the workspace ends its shell, pid ${second}`)
  check(!existsSync(worktree), 'and removes its worktree')
  await page.screenshot({ path: join(out, '6-archived.png') })

  const csp = consoleErrors.filter((e) => e.includes('Content Security Policy'))
  check(csp.length === 0, `no CSP violation${csp.length === 0 ? '' : `: ${csp.join(' | ')}`}`)
} catch (error) {
  failures.push(String(error))
  console.log(`FAIL ${error}`)
  await page.screenshot({ path: join(out, 'error.png') }).catch(() => {})
} finally {
  clearTimeout(deadline)
  await app.close()
}
if (consoleErrors.length > 0) console.log(`page errors:\n  ${consoleErrors.join('\n  ')}`)
console.log(`screenshots in ${out}`)
if (failures.length > 0) process.exit(1)
console.log('PASS')
