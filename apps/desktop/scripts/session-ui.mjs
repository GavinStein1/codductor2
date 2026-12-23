// A deploy, a picture enlarged, and two archives, in the app over scripts/replay-main.mjs with no session.
//
//   node build.mjs && node scripts/session-ui.mjs [--out <dir>]
//
// Deploys a class through the main menu: keys set the game mode and the briefing and open DEPLOY, and a click on the
// class deploys it. Passes when the pre-match countdown covers the window
// from 5 while the chat's rows are already drawn under it, counts down, and is gone 5 to 6.5 seconds after the deploy.
// Then each enlarge button, on the reply's image and on its diagram, opens a lightbox that Escape closes. Then the
// sidebar archives the dirty workspace only after ARCHIVE ANYWAY, and archives the open one, which gives way to the
// other live workspace. Screenshots of each step land in --out. Exits 1 on any failed check.
import { copyFileSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parseArgs } from 'node:util'
import { _electron as electron } from 'playwright-core'
import { menus } from './menus.mjs'

const { values: args } = parseArgs({ options: { out: { type: 'string' } } })
const here = new URL('..', import.meta.url).pathname
const dir = mkdtempSync(join(tmpdir(), 'loadout-session-ui-'))
const out = args.out ?? dir
mkdirSync(out, { recursive: true })

const shot = join(dir, 'shot.webp')
copyFileSync(join(here, 'src/renderer/art/operator-poteto.webp'), shot)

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
const existing = 'repo-match-existing'
writeFileSync(
  join(dir, 'item.json'),
  JSON.stringify({ id: existing, repo: '/tmp/owner/repo', branch: `loadout/${existing}`, loadout, state: 'idle', diff: { added: 3, removed: 1 } }),
)
writeFileSync(join(dir, 'classes.json'), JSON.stringify([{ loadout, problem: null }]))

const reply = ['Here is the flow.', '', '```mermaid', 'flowchart LR', '  A[Deploy] --> B[Countdown] --> C[Chat]', '```', '', `![screenshot](${shot})`].join('\n')
const events = [
  { _tag: 'state-changed', state: 'running' },
  { _tag: 'row-appended', row: { _tag: 'user', id: 'u1', text: 'Show the flow' } },
  { _tag: 'row-appended', row: { _tag: 'assistant-text', id: 'a1', text: reply, done: true } },
  { _tag: 'state-changed', state: 'idle' },
]
writeFileSync(join(dir, 'events.jsonl'), events.map((event, i) => JSON.stringify({ t: i * 10, event })).join('\n'))

const app = await electron.launch({
  args: [
    join(here, 'scripts/replay-main.mjs'),
    `--events=${join(dir, 'events.jsonl')}`,
    `--item=${join(dir, 'item.json')}`,
    `--classes=${join(dir, 'classes.json')}`,
    `--user-data-dir=${join(dir, 'user-data')}`,
  ],
})
const page = await app.firstWindow()
const failures = []
const check = (ok, what) => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`)
  if (!ok) failures.push(what)
}
const { press, waitFor, chooseRepo, writeBriefing, pickClass } = menus(page)

try {
  await waitFor('menu-top')
  await chooseRepo('/tmp/owner/repo')
  await writeBriefing('Ship the pre-match countdown')
  await pickClass('match')
  const deployedAt = Date.now()
  await page.locator('.mw2-row[data-row="class-match"]').click()

  const overlay = page.locator('.prematch')
  await overlay.waitFor({ timeout: 5_000 })
  check((await page.locator('.prematch-count').textContent()) === '5', 'the countdown starts at 5')
  check((await page.locator('.prematch-mode').textContent()) === 'Match', 'it names the class as the mode')
  check((await page.locator('.prematch-objective').textContent()) === 'Ship the pre-match countdown', 'it shows the briefing as the objective')
  await page.locator('.chat .row-assistant[data-row="a1"]').waitFor({ state: 'attached', timeout: 5_000 })
  check(true, 'the chat draws its rows under the countdown')
  await page.screenshot({ path: join(out, '1-prematch-5.png') })
  await page.waitForTimeout(2_200)
  const mid = await page.locator('.prematch-count').textContent()
  check(['3', '2'].includes(mid), `the count is down to ${mid} after 2.2 s`)
  await page.screenshot({ path: join(out, '2-prematch-mid.png') })
  await overlay.waitFor({ state: 'detached', timeout: 8_000 })
  const took = (Date.now() - deployedAt) / 1000
  check(took >= 5 && took <= 6.5, `the countdown is gone ${took.toFixed(2)} s after the deploy`)
  await page.screenshot({ path: join(out, '3-chat.png') })

  for (const [what, frame, inside] of [
    ['image', '.row-assistant span.enlargeable', 'img'],
    ['diagram', '.row-assistant div.enlargeable', '.diagram svg'],
  ]) {
    const holder = page.locator(frame).first()
    await holder.waitFor({ timeout: 5_000 })
    await holder.hover()
    await holder.locator('.enlarge').click()
    const box = await page.locator(`.lightbox ${inside}`).boundingBox()
    const width = await page.evaluate(() => window.innerWidth)
    check(box !== null && box.width > width * 0.6, `the ${what} lightbox fills the window (${Math.round(box?.width ?? 0)} px of ${width})`)
    await page.screenshot({ path: join(out, `4-lightbox-${what}.png`) })
    await press('Escape')
    check((await page.locator('.lightbox').count()) === 0, `Escape closes the ${what} lightbox`)
  }

  // The existing workspace has a diff, which the replay treats as uncommitted changes.
  const row = page.locator('.workspace-item').filter({ has: page.locator(`[data-workspace="${existing}"]`) })
  await row.hover()
  await row.locator('.archive').click()
  await row.locator('.archive-confirm').waitFor({ timeout: 5_000 })
  check((await row.locator('.archive-confirm .label').textContent()).includes('Uncommitted'), 'a dirty workspace asks before archiving')
  await page.screenshot({ path: join(out, '5-archive-confirm.png') })
  await row.getByText('ARCHIVE ANYWAY').click()
  await page.locator(`[data-workspace="${existing}"]`).waitFor({ state: 'detached', timeout: 5_000 })
  check(true, 'ARCHIVE ANYWAY archives it and the sidebar drops it')

  const open = page.locator('.workspace.active')
  const openId = await open.getAttribute('data-workspace')
  await open.hover()
  await page.locator(`.workspace-item:has([data-workspace="${openId}"]) .archive`).click()
  await waitFor('menu-top', 5_000)
  check(true, 'archiving the last open workspace opens the main menu')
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
