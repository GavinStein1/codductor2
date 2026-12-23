// Typing `/` in a running chat's composer, against a replayed chat with no session. Exits 1 when the composer offers no
// skills, or when picking one sends the message instead of completing the command.
//
//   node build.mjs && node scripts/slash-composer.mjs [--out <dir>]
//
// The replay serves one idle workspace whose chat has a briefing and a reply, and a catalog with three slash skills and
// one built-in command. Screenshots of the open menu and the completed command land in --out.
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parseArgs } from 'node:util'
import { _electron as electron } from 'playwright-core'
import { menus } from './menus.mjs'

const { values: args } = parseArgs({ options: { out: { type: 'string' } } })
const here = new URL('..', import.meta.url).pathname
const dir = mkdtempSync(join(tmpdir(), 'loadout-slash-'))
const out = args.out ?? dir
mkdirSync(out, { recursive: true })

const skill = (name, slash, description) => ({ name, operator: null, mountable: false, slash, category: 'other', description })
writeFileSync(
  join(dir, 'catalog.json'),
  JSON.stringify({
    models: [{ alias: 'opus', efforts: ['high'] }],
    mcpServers: [],
    skills: [
      skill('code-review', true, 'Review the current diff for correctness bugs'),
      skill('simplify', true, 'Review the changed code for reuse and simplification'),
      skill('pstack:swarm', true, 'Fan work out to parallel workers'),
      skill('clear', false, 'A built-in command'),
    ],
  }),
)
writeFileSync(
  join(dir, 'item.json'),
  JSON.stringify({
    id: 'repo-slash-loadout-fix-auth',
    repo: '/tmp/repo',
    branch: 'loadout/fix-auth',
    loadout: {
      id: 'slash',
      name: 'slash',
      source: 'user',
      operator: { pack: 'poteto-mode', permissions: 'default' },
      primary: { model: 'opus', effort: 'high', attachments: [] },
      secondary1: null,
      secondary2: null,
      melee: null,
      tactical: null,
      lethal: null,
      ammo: { dollars: null, turns: null, minutes: null },
    },
    state: 'idle',
    diff: { added: 0, removed: 0 },
  }),
)
const events = [
  { _tag: 'state-changed', state: 'running' },
  { _tag: 'row-appended', row: { _tag: 'user', id: 'u1', text: 'Fix the auth redirect' } },
  { _tag: 'row-appended', row: { _tag: 'assistant-text', id: 'a1', text: 'Fixed the redirect in `auth.ts`.', done: true } },
  { _tag: 'state-changed', state: 'idle' },
]
writeFileSync(join(dir, 'events.jsonl'), events.map((event, i) => JSON.stringify({ t: i * 10, event })).join('\n'))

const app = await electron.launch({
  args: [join(here, 'scripts/replay-main.mjs'), `--events=${join(dir, 'events.jsonl')}`, `--item=${join(dir, 'item.json')}`, `--catalog=${join(dir, 'catalog.json')}`, `--user-data-dir=${join(dir, 'user-data')}`],
})
const page = await app.firstWindow()
const failures = []
try {
  await menus(page).leaveMainMenu()
  await page.locator('[data-workspace]').first().click()
  const input = page.locator('.composer-input')
  await page.waitForFunction(() => document.querySelector('.composer-input')?.disabled === false, null, { timeout: 30_000 })

  await input.click()
  await page.keyboard.type('/')
  const options = page.locator('.composer [role="option"]')
  await options.first().waitFor({ timeout: 2_000 }).catch(() => {})
  const offered = await options.locator('.slash-name').allTextContents()
  await page.screenshot({ path: join(out, 'slash-open.png') })
  console.log(`typed "/": offered ${offered.length === 0 ? 'nothing' : offered.join(', ')}`)
  if (offered.length !== 3) failures.push(`expected the 3 slash skills after "/", saw ${offered.length}`)

  await page.keyboard.type('sim')
  const narrowed = await options.allTextContents()
  console.log(`typed "/sim": offered ${narrowed.length}`)
  if (narrowed.length !== 1) failures.push(`expected 1 skill after "/sim", saw ${narrowed.length}`)

  const rowsBefore = await page.locator('.chat .row-user').count()
  await page.keyboard.press('Enter')
  const value = await input.inputValue()
  const rowsAfter = await page.locator('.chat .row-user').count()
  await page.screenshot({ path: join(out, 'slash-picked.png') })
  console.log(`Return on the pick: composer holds ${JSON.stringify(value)}, user rows ${rowsBefore} -> ${rowsAfter}`)
  if (value !== '/simplify ') failures.push(`expected the composer to hold "/simplify ", saw ${JSON.stringify(value)}`)
} finally {
  await app.close()
}
console.log(`screenshots in ${out}`)
if (failures.length > 0) {
  for (const f of failures) console.log(`FAIL ${f}`)
  process.exit(1)
}
console.log('PASS')
