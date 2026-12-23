// Return in the composer to the first row, for a send that continues a stopped workspace against one on an idle
// workspace whose process is still open. PR8's measurement. It has no gate: the continue opens a process, and this
// says what that costs.
//
//   node scripts/perf-continue.mjs --repo <scratch git repo> --root <scratch state root> --out <dir> [--runs 7] [--exe <packaged binary>]
//
// Two Haiku user classes with no mounts. `perf-stops` has a $0.0001 limit, which stops each process after its first
// round trip, so its workspace is stopped before every send. `perf-stays` has no limit, so its workspace stays idle
// with its process open. Each is deployed once. The runs then alternate a send on each, waiting for the turn to end.
//
// The clock, all in the renderer's performance.now():
//   start      the Return keydown's timeStamp in the composer, read by a capture listener on window.
//   row        a MutationObserver sees main's user row for the send in the DOM. React has committed it.
//   shown      the second requestAnimationFrame callback after `row`: that frame has been painted.
//   reply      the first assistant row of the turn is in the DOM: the session has started answering.
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { parseArgs } from 'node:util'
import { _electron as electron } from 'playwright-core'

const { values: args } = parseArgs({
  options: {
    repo: { type: 'string' },
    root: { type: 'string' },
    out: { type: 'string' },
    exe: { type: 'string' },
    runs: { type: 'string', default: '7' },
  },
})
for (const key of ['repo', 'root', 'out']) if (args[key] === undefined) throw new Error(`--${key} is required`)
mkdirSync(join(args.root, 'classes'), { recursive: true })
mkdirSync(args.out, { recursive: true })
const haiku = (id, dollars) => ({
  id,
  name: id,
  source: 'user',
  operator: { pack: 'poteto-mode', permissions: 'default' },
  primary: { model: 'haiku', effort: 'low', attachments: [] },
  secondary1: null,
  secondary2: null,
  melee: null,
  tactical: null,
  lethal: null,
  ammo: { dollars, turns: null, minutes: null },
})
for (const c of [haiku('perf-stops', 0.0001), haiku('perf-stays', null)]) writeFileSync(join(args.root, 'classes', `${c.id}.json`), JSON.stringify(c, null, 2))

const app = await electron.launch(
  args.exe === undefined
    ? { args: [new URL('..', import.meta.url).pathname, `--root=${args.root}`, `--user-data-dir=${join(args.out, 'user-data')}`] }
    : { executablePath: args.exe, args: [`--root=${args.root}`, `--user-data-dir=${join(args.out, 'user-data')}`] },
)
const page = await app.firstWindow()
await app.evaluate(({ BrowserWindow }) => {
  const contents = BrowserWindow.getAllWindows()[0].webContents
  const send = contents.send.bind(contents)
  globalThis.__events = []
  contents.send = (channel, ...rest) => {
    if (channel === 'event') globalThis.__events.push({ t: Date.now(), event: rest[1] })
    return send(channel, ...rest)
  }
})
await page.evaluate(() => {
  const w = window
  w.__send = null
  addEventListener(
    'keydown',
    (e) => (e.key === 'Enter' && !e.shiftKey && e.target.classList?.contains('composer-input') ? (w.__send = { start: e.timeStamp, text: e.target.value.trim(), ...w.__before }) : null),
    { capture: true },
  )
  new MutationObserver(() => {
    const d = w.__send
    if (d === null) return
    if (d.row === undefined) {
      const row = [...document.querySelectorAll('.chat .row-user')].find((el) => el.textContent.includes(d.text) && !d.seen.includes(el.dataset.row))
      if (row !== undefined) {
        d.row = performance.now()
        requestAnimationFrame(() => requestAnimationFrame(() => (d.shown = performance.now())))
      }
    }
    if (d.reply === undefined && d.row !== undefined) {
      const replies = [...document.querySelectorAll('.chat .row-assistant')].map((el) => el.dataset.row)
      if (replies.some((r) => !d.replies.includes(r))) d.reply = performance.now()
    }
  }).observe(document.body, { childList: true, subtree: true, characterData: true })
})

const deploy = async (classId) => {
  const classes = await page.evaluate(() => window.loadout.invoke({ _tag: 'classes.list' }))
  const loadout = classes.value.find((c) => c.loadout.id === classId).loadout
  const workspaceId = `${classId}-${Date.now().toString(36)}`
  const r = await page.evaluate((c) => window.loadout.invoke({ _tag: 'workspaces.deploy', ...c }), { workspaceId, loadout, repo: args.repo, briefing: 'Reply with just: ok' })
  if (!r.ok) throw new Error(JSON.stringify(r.error))
  return { id: workspaceId, state: r.value }
}
const stateOf = (id) => page.locator(`[data-workspace="${id}"]`).getAttribute('data-state')

await page.locator('.mw2[data-screen="menu-top"]').waitFor({ timeout: 30_000 })
const stops = await deploy('perf-stops')
const stays = await deploy('perf-stays')
console.log('deployed', JSON.stringify([stops, stays]))
if (stops.state !== 'stopped' || stays.state !== 'idle') throw new Error('expected one stopped and one idle workspace')
await page.keyboard.press('Escape')

async function sendOn(id, kind, run) {
  await page.locator(`[data-workspace="${id}"]`).click()
  await page.locator('.chat .row-user').first().waitFor({ timeout: 10_000 })
  const input = page.locator('.composer-input')
  await input.click()
  const text = `Reply with just: ok ${run}`
  await page.keyboard.type(text)
  await page.waitForTimeout(300)
  // The rows on screen before the send, so the observer knows which ones are new.
  await page.evaluate(() => {
    window.__send = null
    window.__before = {
      seen: [...document.querySelectorAll('.chat .row-user')].map((el) => el.dataset.row),
      replies: [...document.querySelectorAll('.chat .row-assistant')].map((el) => el.dataset.row),
    }
  })
  await page.keyboard.press('Enter')
  await page.waitForFunction(() => window.__send?.shown !== undefined && window.__send?.reply !== undefined, null, { timeout: 60_000 })
  const d = await page.evaluate(() => window.__send)
  const want = kind === 'stopped' ? 'stopped' : 'idle'
  await page.waitForFunction(([wid, s]) => document.querySelector(`[data-workspace="${wid}"]`)?.dataset.state === s, [id, want], { timeout: 120_000 })
  await page.waitForTimeout(500)
  const result = { run, kind, rowMs: +(d.row - d.start).toFixed(1), shownMs: +(d.shown - d.start).toFixed(1), replyMs: +(d.reply - d.start).toFixed(0) }
  console.log(JSON.stringify(result))
  return result
}

const runs = []
for (let run = 1; run <= Number(args.runs); run++) {
  if ((await stateOf(stops.id)) !== 'stopped') throw new Error('the limited workspace is not stopped')
  runs.push(await sendOn(stops.id, 'stopped', run))
  runs.push(await sendOn(stays.id, 'idle', run))
}
const events = await app.evaluate(() => globalThis.__events)
await app.close()

const { DatabaseSync } = await import('node:sqlite')
const db = new DatabaseSync(join(args.root, 'loadout.db'), { readOnly: true })
const spendUsd = db.prepare('SELECT sum(cost_usd) AS s FROM deploys').get().s
db.close()
const stats = (kind, key) => {
  const xs = runs.filter((r) => r.kind === kind).map((r) => r[key]).sort((a, b) => a - b)
  return { median: xs[Math.floor(xs.length / 2)], min: xs[0], max: xs.at(-1), n: xs.length }
}
const summary = {
  runs: Number(args.runs),
  stopped: { shownMs: stats('stopped', 'shownMs'), replyMs: stats('stopped', 'replyMs') },
  idle: { shownMs: stats('idle', 'shownMs'), replyMs: stats('idle', 'replyMs') },
  spendUsd,
}
console.log(JSON.stringify(summary, null, 2))
writeFileSync(join(args.out, 'perf-continue.json'), JSON.stringify({ runs, summary }, null, 2))
writeFileSync(join(args.out, 'events.jsonl'), events.map((e) => JSON.stringify(e)).join('\n') + '\n')
