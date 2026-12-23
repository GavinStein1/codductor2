// A show-me style reply in a replayed chat with no session. Exits 1 when a mermaid block shows as source instead of a
// diagram, when a markdown image does not load, or when a table breaks its code across lines or cannot be enlarged.
//
//   node build.mjs && node scripts/chat-visuals.mjs [--out <dir>]
//
// The reply holds a mermaid sequence diagram, an image from an absolute path on disk, which is how an agent points at
// a screenshot it just took, and a table too wide for the chat. A screenshot of the chat lands in --out.
import { copyFileSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parseArgs } from 'node:util'
import { _electron as electron } from 'playwright-core'
import { menus } from './menus.mjs'

const { values: args } = parseArgs({ options: { out: { type: 'string' } } })
const here = new URL('..', import.meta.url).pathname
const dir = mkdtempSync(join(tmpdir(), 'loadout-visuals-'))
const out = args.out ?? dir
mkdirSync(out, { recursive: true })

const shot = join(dir, 'shot.webp')
copyFileSync(join(here, 'src/renderer/art/operator-poteto.webp'), shot)

const reply = [
  'The composer sends the expanded prompt.',
  '',
  '```mermaid',
  'sequenceDiagram',
  '    participant User',
  '    participant UI',
  '    participant Daemon',
  '    User->>UI: choose command',
  '    UI->>Daemon: send expanded prompt',
  '    Daemon-->>UI: stream result',
  '```',
  '',
  `![screenshot](${shot})`,
  '',
  '| File | Symbol | What it does | Notes |',
  '| --- | --- | --- | ---: |',
  '| `apps/desktop/src/renderer/rows.tsx` | `Markdown` | Renders an assistant row through react-markdown with the GFM plugin | `a_long_identifier_that_cannot_wrap_anywhere_in_its_cell` |',
  '| `packages/engine/src/store.ts` | `appendRow` | Persists a row | none |',
  '',
  'After the table.',
].join('\n')

writeFileSync(
  join(dir, 'item.json'),
  JSON.stringify({
    id: 'repo-visuals-loadout-show-me',
    repo: '/tmp/repo',
    branch: 'loadout/show-me',
    loadout: {
      id: 'visuals',
      name: 'visuals',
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
  { _tag: 'row-appended', row: { _tag: 'user', id: 'u1', text: '/show-me how the composer sends a command' } },
  { _tag: 'row-appended', row: { _tag: 'assistant-text', id: 'a1', text: reply, done: true } },
  { _tag: 'state-changed', state: 'idle' },
]
writeFileSync(join(dir, 'events.jsonl'), events.map((event, i) => JSON.stringify({ t: i * 10, event })).join('\n'))

const app = await electron.launch({
  args: [join(here, 'scripts/replay-main.mjs'), `--events=${join(dir, 'events.jsonl')}`, `--item=${join(dir, 'item.json')}`, `--user-data-dir=${join(dir, 'user-data')}`],
})
const page = await app.firstWindow()
const failures = []
try {
  await menus(page).leaveMainMenu()
  await page.locator('[data-workspace]').first().click()
  const row = page.locator('.chat .row-assistant[data-row="a1"]')
  await row.waitFor({ timeout: 10_000 })

  const diagram = row.locator('svg')
  await diagram.first().waitFor({ timeout: 5_000 }).catch(() => {})
  const drawn = await diagram.count()
  const source = await row.locator('code').filter({ hasText: 'sequenceDiagram' }).count()
  const labels = drawn === 0 ? '' : await diagram.first().textContent()
  console.log(`mermaid: ${drawn} svg, ${source} code block with the source, svg text ${JSON.stringify(labels?.slice(0, 60))}`)
  if (drawn === 0) failures.push('the mermaid block drew no svg')
  if (source > 0) failures.push('the mermaid source still shows as code')
  if (drawn > 0 && !labels?.includes('choose command')) failures.push('the diagram is missing its labels')

  for (const alt of ['screenshot']) {
    const img = row.locator(`img[alt="${alt}"]`)
    const found = await img.count()
    const width = found === 0 ? 0 : await img.evaluate((el) => (el.complete ? el.naturalWidth : 0))
    console.log(`image ${alt}: ${found === 0 ? 'no <img>' : `naturalWidth ${width}`}`)
    if (width === 0) failures.push(`the ${alt} image did not load`)
  }

  const table = await row.locator('table').evaluate((el) => {
    const panel = el.closest('.table-scroll')
    const after = panel?.parentElement?.nextElementSibling
    return {
      scrolls: panel !== null && panel.scrollWidth > panel.clientWidth,
      brokenCode: [...el.querySelectorAll('code')].filter((code) => code.getClientRects().length > 1).length,
      lastHeader: getComputedStyle(el.querySelector('th:last-child')).textAlign,
      gapBelow: after ? Math.round(after.getBoundingClientRect().top - panel.getBoundingClientRect().bottom) : 0,
    }
  })
  console.log(`table: ${JSON.stringify(table)}`)
  if (!table.scrolls) failures.push('the wide table does not scroll in a panel')
  if (table.brokenCode > 0) failures.push(`${table.brokenCode} code spans in the table break across lines`)
  if (table.lastHeader !== 'right') failures.push(`the right-aligned column's header is ${table.lastHeader}`)
  if (table.gapBelow <= 0) failures.push('the text after the table touches it')
  await page.screenshot({ path: join(out, 'chat-visuals.png') })
  await row.locator('.table-scroll + .enlarge').click({ timeout: 5_000 }).catch(() => failures.push('the wide table has no enlarge button'))
  const enlarged = await page.locator('.lightbox table').count()
  if (enlarged === 0) failures.push('the enlarge button did not open the table')
  await page.screenshot({ path: join(out, 'chat-visuals-table.png') })
  await page.keyboard.press('Escape')
} finally {
  await app.close()
}
console.log(`screenshot in ${out}`)
if (failures.length > 0) {
  for (const f of failures) console.log(`FAIL ${f}`)
  process.exit(1)
}
console.log('PASS')
