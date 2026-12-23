// The operator picker in the real app, driven by keys, and the catalog main serves for it.
//
//   node build.mjs && node scripts/operator-ui.mjs --out <dir>
//
// Makes a scratch state root holding one Poteto mode class, and runs the app on its own user data. Opens the class's
// OPERATOR slot: both operators listed with Poteto mode equipped, the focused operator's portrait previewed. Moves to
// Matt Pocock, tunes its permissions, and equips it, then reads the class file main wrote. Then asks main for the
// catalog and checks that no operator's skill is mountable, and that each operator's skills carry that operator.
// Screenshots of each step land in --out. Exits 1 on any failed check.
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parseArgs } from 'node:util'
import { _electron as electron } from 'playwright-core'
import { menus } from './menus.mjs'

const { values: args } = parseArgs({ options: { out: { type: 'string' } } })
const here = new URL('..', import.meta.url).pathname
const dir = mkdtempSync(join(tmpdir(), 'loadout-operator-ui-'))
const out = args.out ?? join(dir, 'shots')
mkdirSync(out, { recursive: true })

const root = join(dir, 'root')
mkdirSync(join(root, 'classes'), { recursive: true })
const classFile = join(root, 'classes', 'op-sweep.json')
writeFileSync(
  classFile,
  JSON.stringify({
    id: 'op-sweep',
    name: 'Sweep',
    source: 'user',
    operator: { pack: 'poteto-mode', permissions: 'default' },
    primary: { model: 'opus', effort: 'high', attachments: ['simplify'] },
    secondary1: null,
    secondary2: null,
    melee: null,
    tactical: null,
    lethal: null,
    ammo: { dollars: null, turns: null, minutes: null },
  }),
)

const app = await electron.launch({ args: [here, `--root=${root}`, `--user-data-dir=${join(dir, 'user-data')}`] })
const page = await app.firstWindow()
page.on('pageerror', (e) => console.log('pageerror', e.message))
await page.setViewportSize({ width: 1440, height: 900 })
const failures = []
const check = (ok, what) => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`)
  if (!ok) failures.push(what)
}
const { press, rows, focusRow, waitFor, openClasses } = menus(page)
const shot = (name) => page.screenshot({ path: join(out, `${name}.png`) })
const options = () => page.evaluate(() => [...document.querySelectorAll('.lo-picker [data-option]')].map((e) => e.dataset.option))
const portrait = () => page.locator('.lo-picker .gs-gun img').getAttribute('alt')

try {
  await waitFor('menu-top')
  await openClasses('op-sweep')
  await press('Enter')
  await waitFor('classes-slots')
  check((await rows()).includes('operator'), 'the class lists its OPERATOR slot')
  await shot('1-slots-poteto')
  await focusRow('operator')
  await press('Enter')
  await page.locator('.lo-picker[data-picker="operator"]').waitFor({ timeout: 5_000 })
  check((await options()).join(',') === 'poteto-mode,matt-pocock', `the picker lists both operators: ${(await options()).join(', ')}`)
  check((await page.locator('.lo-picker .lo-pick-equipped').getAttribute('data-option')) === 'poteto-mode', 'Poteto mode is marked equipped')
  check((await portrait())?.includes('Poteto') === true, `the preview shows Poteto: ${await portrait()}`)
  await shot('2-picker-poteto')

  await press('ArrowDown')
  check((await portrait())?.includes('Matt Pocock') === true, `the preview follows the cursor to Matt Pocock: ${await portrait()}`)
  await press('t')
  await press('ArrowRight')
  const tuned = await page.locator('.lo-tune [data-row="permissions"] .lo-edit-value').textContent()
  check(tuned === 'ACCEPT EDITS', `T then Right tunes the permissions: ${tuned}`)
  await shot('3-picker-pocock-tuned')

  await press('Enter')
  await waitFor('classes-slots', 10_000)
  await page.waitForFunction(() => document.body.textContent.includes('MATT POCOCK'), null, { timeout: 10_000 })
  const saved = JSON.parse(readFileSync(classFile, 'utf8'))
  check(saved.operator.pack === 'matt-pocock' && saved.operator.permissions === 'acceptEdits', `main wrote the class: ${JSON.stringify(saved.operator)}`)
  await shot('4-slots-pocock')

  const outcome = await page.evaluate(() => window.loadout.invoke({ _tag: 'catalog.get' }))
  const skills = outcome.ok ? outcome.value.skills : []
  const owned = skills.filter((s) => s.operator !== null)
  check(owned.length > 0 && owned.every((s) => !s.mountable), `no operator's skill is mountable: ${owned.length} owned, ${owned.filter((s) => s.mountable).length} mountable`)
  check(
    skills.every((s) => (s.name.startsWith('pstack:') ? s.operator === 'poteto-mode' : s.name.startsWith('mattpocock-skills:') ? s.operator === 'matt-pocock' : s.operator === null)),
    'each plugin\'s skills carry its operator, and the rest none',
  )
} catch (e) {
  check(false, String(e))
  await shot('error').catch(() => {})
} finally {
  await app.close()
}
console.log(`screenshots in ${out}`)
process.exit(failures.length === 0 ? 0 : 1)
