// The main menu, Create a Class, and a deploy, in the real app, driven by keys.
//
//   node build.mjs && node scripts/menus-ui.mjs --out <dir> [--deploy] [--size 1440x900]
//
// Makes a scratch state root holding two custom classes and a scratch git repo for the game mode, and runs the app on
// its own user data, so the repo history it writes stays out of yours. Walks the main menu: GAME MODE with the history
// and NEW DIRECTORY, BRIEFING, then DEPLOY refused without a briefing and opened with one, custom classes listed before
// the defaults. Then Create a Class: only custom classes, their slots, the class options popup, and a slot picker.
// With --deploy it deploys the Haiku class for real, which spends a cent or so, and checks the pre-match countdown.
// Screenshots of each step land in --out. Exits 1 on any failed check.
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parseArgs } from 'node:util'
import { _electron as electron } from 'playwright-core'
import { menus } from './menus.mjs'

const { values: args } = parseArgs({
  options: { out: { type: 'string' }, deploy: { type: 'boolean', default: false }, size: { type: 'string', default: '1440x900' } },
})
const [width, height] = args.size.split('x').map(Number)
const here = new URL('..', import.meta.url).pathname
const dir = mkdtempSync(join(tmpdir(), 'loadout-menus-ui-'))
const out = args.out ?? join(dir, 'shots')
mkdirSync(out, { recursive: true })

const root = join(dir, 'root')
mkdirSync(join(root, 'classes'), { recursive: true })
const none = { secondary1: null, secondary2: null, melee: null, tactical: null, lethal: null }
const classes = [
  {
    ...none,
    id: 'menus-haiku',
    name: 'Haiku ok',
    source: 'user',
    operator: { pack: 'poteto-mode', permissions: 'default' },
    primary: { model: 'haiku', effort: 'low', attachments: [] },
    ammo: { dollars: 1, turns: 3, minutes: 5 },
  },
  {
    ...none,
    id: 'menus-opus',
    name: 'Bug sweep',
    source: 'user',
    operator: { pack: 'poteto-mode', permissions: 'default' },
    primary: { model: 'opus', effort: 'high', attachments: ['code-review', 'simplify', 'run'] },
    secondary1: { model: 'sonnet', effort: 'medium', count: 2 },
    secondary2: { model: 'haiku', effort: 'low', count: 1 },
    melee: 'sonnet',
    ammo: { dollars: 12, turns: 80, minutes: 45 },
  },
]
for (const c of classes) writeFileSync(join(root, 'classes', `${c.id}.json`), JSON.stringify(c))

const repo = join(dir, 'game-mode')
mkdirSync(repo)
const git = (...argv) => execFileSync('git', argv, { cwd: repo })
git('init', '-q', '-b', 'main')
writeFileSync(join(repo, 'README.md'), '# Game mode\n')
git('add', '.')
git('-c', 'user.name=Loadout', '-c', 'user.email=loadout@example.invalid', 'commit', '-q', '-m', 'Start')

const app = await electron.launch({ args: [here, `--root=${root}`, `--user-data-dir=${join(dir, 'user-data')}`] })
const page = await app.firstWindow()
page.on('pageerror', (e) => console.log('pageerror', e.message))
await page.setViewportSize({ width, height })
const failures = []
const check = (ok, what) => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`)
  if (!ok) failures.push(what)
}
const { press, screen, rows, notice, focusRow, waitFor } = menus(page)
const shot = (name) => page.screenshot({ path: join(out, `${name}.png`) })

try {
  await waitFor('menu-top')
  await page.evaluate(() => localStorage.setItem('loadout.repos', JSON.stringify(['/repos/owner/site', '/repos/owner/api'])))
  await page.reload()
  await waitFor('menu-top')
  check((await rows()).join(',') === 'mode,briefing,classes,deploy', 'the main menu lists GAME MODE, BRIEFING, CREATE A CLASS, and DEPLOY')
  check((await page.locator('[data-field="mode"] .mw2-mission-name').textContent()) === 'owner/site', 'the last repo is the game mode')

  await focusRow('deploy')
  await press('Enter')
  check((await notice()) === 'Deploy needs a briefing.', `DEPLOY without a briefing refuses: ${await notice()}`)
  await focusRow('mode')
  await shot('1-main-menu-top')

  await press('Enter')
  check((await screen()) === 'menu-mode', 'Return on GAME MODE opens its list')
  check((await rows()).join(',') === 'repo-0,repo-1,new-dir', 'GAME MODE lists the history, then NEW DIRECTORY')
  await focusRow('new-dir')
  check(await page.locator('input[name="new-dir"]').evaluate((el) => el === document.activeElement), 'NEW DIRECTORY takes the caret')
  await page.keyboard.type(repo)
  await shot('2-game-mode')
  await press('Enter')
  check((await screen()) === 'menu-top' && (await page.locator('[data-field="mode"] .mw2-mission-path').textContent()) === repo, 'Return on NEW DIRECTORY makes it the game mode')

  await focusRow('briefing')
  await press('Enter')
  check((await screen()) === 'menu-briefing', 'Return on BRIEFING opens the briefing')
  await page.keyboard.type('Reply with the single word ok.')
  await shot('3-briefing')
  await press('Escape')
  check((await page.locator('[data-field="briefing"] .mw2-mission-brief').textContent()) === 'Reply with the single word ok.', 'Escape keeps the briefing')

  await focusRow('deploy')
  for (let i = 0; i < 120 && (await screen()) !== 'menu-deploy'; i++) {
    await press('Enter')
    if ((await screen()) !== 'menu-deploy') await page.waitForTimeout(500)
  }
  check((await screen()) === 'menu-deploy', 'DEPLOY with a game mode and a briefing opens the class picker')
  const picker = await rows()
  const defaults = picker.slice(2)
  check(picker[0] === 'class-menus-haiku' && picker[1] === 'class-menus-opus' && defaults.length > 0 && !defaults.some((r) => r.startsWith('class-menus-')), `the picker lists the custom classes first: ${picker.join(', ')}`)
  await focusRow('class-menus-opus')
  check((await page.locator('.mw2-summary').getAttribute('data-class')) === 'menus-opus', 'the summary shows the focused class')
  await shot('4-deploy-class-picker')
  await press('Escape')
  check((await screen()) === 'menu-top', 'Escape goes back to the main menu')

  await focusRow('classes')
  await press('Enter')
  await page.locator('.mw2[data-screen="classes"] .mw2-summary').waitFor({ timeout: 10_000 })
  check((await rows()).join(',') === 'class-menus-haiku,class-menus-opus,create', `Create a Class lists only the custom classes, then + CREATE A CLASS: ${(await rows()).join(', ')}`)
  check((await page.getByText('DEPLOY', { exact: true }).count()) === 0 && (await page.getByText('BRIEFING', { exact: true }).count()) === 0, 'Create a Class has no deploy and no briefing')
  await focusRow('class-menus-opus')
  await shot('5-create-a-class-classes')

  await press('Enter')
  check((await screen()) === 'classes-slots', 'Return on a class opens its slots')
  check(
    (await rows()).join(',') === 'primary,secondary1,secondary2,melee,operator,tactical,lethal,ammo',
    'the slots read PRIMARY WEAPON to AMMO in the game’s order',
  )
  await press('ArrowDown')
  await shot('6-create-a-class-slots')

  await press('o')
  await page.locator('.lo-menu[data-menu="list"]').waitFor({ timeout: 5_000 })
  check(true, 'O opens the class options popup')
  await shot('6b-class-options')
  await press('Escape')

  await press('Enter')
  await page.locator('.lo-picker').waitFor({ timeout: 5_000 })
  check((await screen()) === 'picker', 'Return on a slot opens its picker, on the menu backdrop')
  await shot('7-slot-picker')
  await press('Escape')
  await page.locator('.mw2[data-screen="classes-slots"]').waitFor({ timeout: 5_000 })

  await focusRow('ammo')
  await press('Enter')
  await page.locator('.mw2-panel [data-editor="ammo"]').waitFor({ timeout: 5_000 })
  check(true, 'Return on AMMO opens the ammo editor in the summary’s panel')
  await shot('7b-ammo-editor')
  await press('Escape')

  await press('Escape')
  check((await screen()) === 'classes', 'Escape goes back to the classes')
  await press('Escape')
  check((await screen()) === 'menu-top', 'Escape again goes to the main menu')
  check((await page.locator('[data-field="briefing"] .mw2-mission-brief').textContent()) === 'Reply with the single word ok.', 'the briefing survived the trip')

  if (args.deploy) {
    await press('Meta+Enter')
    await focusRow('class-menus-haiku')
    await press('Enter')
    await page.locator('.prematch').waitFor({ timeout: 5_000 })
    check((await page.locator('.prematch-mode').textContent()) === 'Haiku ok', 'the deploy shows the pre-match countdown for the class')
    check((await page.locator('.prematch-objective').textContent()) === 'Reply with the single word ok.', 'the countdown shows the briefing')
    await shot('8-prematch')
    await page.locator('.prematch').waitFor({ state: 'detached', timeout: 10_000 })
    const id = await page.locator('.workspace.active').getAttribute('data-workspace')
    await page.waitForFunction((wid) => ['idle', 'stopped'].includes(document.querySelector(`[data-workspace="${wid}"]`)?.dataset.state), id, { timeout: 180_000 })
    await shot('9-chat')
    check((await page.locator('.chat [data-row]').count()) > 1, 'the chat shows the briefing and the reply')
    await press('Meta+n')
    await waitFor('menu-top', 5_000)
    check((await page.locator('[data-field="briefing"] .mw2-mission-brief.empty').count()) === 1, 'the next main menu has a fresh briefing')
    const saved = await page.evaluate(() => JSON.parse(localStorage.getItem('loadout.repos')))
    check(saved[0] === repo, `the deploy put the game mode first in the history: ${saved.join(', ')}`)
    await press('Escape')
    await page.locator('.chat').waitFor({ timeout: 5_000 })
    check(true, 'Escape on the main menu returns to the workspace')
  }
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
