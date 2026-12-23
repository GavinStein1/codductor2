// Rollback, undo, and fork in the real app, over a state root that packages/engine/scripts/checkpoint-live.mjs left.
//
//   node packages/engine/scripts/checkpoint-live.mjs --out <dir>       (prints the scratch repo; its root is beside it)
//   node build.mjs && node scripts/checkpoints-ui.mjs --root <dir>/checkpoints-<time>/root [--out <screenshots dir>]
//
// Launches the app's own main on that root, so every command runs through the real engine and git, and no message is
// sent, so it costs nothing. Opens workspace live1, whose last message has a checkpoint and whose briefing has none.
// Passes when hovering that message shows FORK and ROLLBACK and the briefing shows neither; ROLLBACK drops the message
// and its reply, shows "Rolled back · UNDO", and puts the message in the composer; UNDO brings the rows back and empties
// the composer again; and FORK opens a new workspace holding the rows before the message, with the message in its
// composer, which the sidebar lists. Screenshots of each step land in --out. Exits 1 on any failed check.
import { mkdirSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parseArgs } from 'node:util'
import { _electron as electron } from 'playwright-core'
import { menus } from './menus.mjs'

const { values: args } = parseArgs({ options: { root: { type: 'string' }, out: { type: 'string' } } })
if (args.root === undefined) throw new Error('--root is required')
const dir = mkdtempSync(join(tmpdir(), 'loadout-checkpoints-ui-'))
const out = args.out ?? dir
mkdirSync(out, { recursive: true })

const app = await electron.launch({ args: [new URL('..', import.meta.url).pathname, `--root=${args.root}`, `--user-data-dir=${join(dir, 'user-data')}`] })
const page = await app.firstWindow()
const failures = []
const check = (ok, what) => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`)
  if (!ok) failures.push(what)
}
const { leaveMainMenu } = menus(page)
const userRows = () => page.locator('.chat .row-user')
const rowCount = () => page.locator('.messages [data-row]').count()
const composer = () => page.locator('.composer-input').inputValue()

try {
  await leaveMainMenu()
  await page.locator('.workspace[data-workspace="live1"]').click()
  await page.locator('.chat-title', { hasText: 'live1' }).waitFor({ timeout: 10_000 })
  const message = userRows().last()
  await message.waitFor({ timeout: 10_000 })
  const text = await message.locator('.prose').textContent()
  const before = await rowCount()

  await userRows().first().hover()
  check((await userRows().first().locator('.row-action').count()) === 0, 'the briefing offers no rollback or fork')
  await message.hover()
  const actions = message.locator('.row-actions')
  check((await actions.evaluate((e) => getComputedStyle(e).opacity)) === '1', 'hovering the message shows its actions')
  check((await actions.locator('.row-action').allTextContents()).join(' ') === 'FORK ROLLBACK', 'they are FORK and ROLLBACK')
  check(await actions.getByText('ROLLBACK').isEnabled(), 'ROLLBACK is enabled while the workspace is idle')
  await page.screenshot({ path: join(out, '1-hover-actions.png') })

  await actions.getByText('ROLLBACK').click()
  const notice = page.locator('.notice.undo')
  await notice.waitFor({ timeout: 10_000 })
  check((await notice.textContent()).replace(/\s+/g, ' ').trim() === 'Rolled back ·UNDO', 'the notice reads Rolled back · UNDO')
  check((await rowCount()) === before - 2, `rollback drops the message and its reply (${before} rows -> ${await rowCount()})`)
  check((await composer()) === text, 'the message is back in the composer')
  await page.screenshot({ path: join(out, '2-undo-notice.png') })

  await notice.getByText('UNDO').click()
  await notice.waitFor({ state: 'detached', timeout: 10_000 })
  check((await rowCount()) === before, 'undo brings the rows back')
  check((await composer()) === '', 'undo puts back the empty draft the composer held before')
  await page.screenshot({ path: join(out, '3-undone.png') })

  await message.hover()
  await message.locator('.row-actions').getByText('FORK').click()
  await page.waitForFunction(() => !document.querySelector('.chat-title')?.textContent.startsWith('live'), null, { timeout: 15_000 })
  const forked = await page.locator('.chat-title').textContent()
  await page.locator('.messages [data-row]').first().waitFor({ timeout: 10_000 })
  check((await rowCount()) === before - 2, `the fork ${forked} holds the rows before the message`)
  check((await composer()) === text, "the message is in the fork's composer")
  await page.locator(`.workspace[data-workspace="${forked}"]`).waitFor({ timeout: 5_000 })
  check(true, 'the sidebar lists the fork')
  await page.screenshot({ path: join(out, '4-fork.png') })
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
