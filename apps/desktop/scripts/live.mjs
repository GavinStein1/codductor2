// Drives the real app through a deploy made with the keyboard alone, and checks a PR's live bar.
//
//   node scripts/live.mjs --check loadouts --repo <scratch git repo> --root <scratch state root> --out <dir> [--exe <packaged binary>]
//   node scripts/live.mjs --check streak   --repo <scratch git repo> --root <scratch state root> --out <dir> [--exe <packaged binary>]
//   node scripts/live.mjs --check gunsmith --repo <scratch git repo> --root <scratch state root> --out <dir> [--exe <packaged binary>]
//   node scripts/live.mjs --check record   --repo <scratch git repo> --root <scratch state root> --out <dir> [--exe <packaged binary>]
//   node scripts/live.mjs --check killed   --repo <scratch git repo> --root <scratch state root> --out <dir> [--exe <packaged binary>]
//   node scripts/live.mjs --check continue --repo <scratch git repo> --root <scratch state root> --out <dir> [--exe <packaged binary>]
//   node scripts/live.mjs --check manage   --repo <scratch git repo> --root <scratch state root> --out <dir> [--exe <packaged binary>]
//   node scripts/live.mjs --check custom   --repo <scratch git repo> --root <scratch state root> --out <dir> [--exe <packaged binary>] [--no-deploy]
//   node scripts/live.mjs --check melee    --repo <scratch git repo> --root <scratch state root> --out <dir> [--exe <packaged binary>]
//   node scripts/live.mjs --check groups   --repo <scratch git repo> --root <scratch state root> --out <dir> [--exe <packaged binary>]
//   node scripts/live.mjs --check builds   --repo <scratch git repo> --root <scratch state root> --out <dir> [--exe <packaged binary>]
//   node scripts/live.mjs --check slash    --repo <scratch git repo> --root <scratch state root> --out <dir> [--exe <packaged binary>]
//   node scripts/live.mjs --check art      --repo <scratch git repo> --root <scratch state root> --out <dir> [--exe <packaged binary>]
//   node scripts/live.mjs --check quit     --repo <scratch git repo> --root <scratch state root> --out <dir> [--exe <packaged binary>]
//
// Without --exe it runs this folder's build with the dev Electron. Either way the app runs on its own user data, so the
// repo history it writes stays out of yours. A check that deploys does it from the main menu with key presses only:
// Command N, GAME MODE's NEW DIRECTORY typed with the repo, BRIEFING typed, then Command Return opens DEPLOY's class
// picker, where the arrows find the class and Return deploys it.
//
// loadouts (PR4): first finds a class that fails to parse in DEPLOY's class picker, listed first as a custom class, and
// confirms Command Return on it deploys nothing and the notice names the rule. Then deploys Feature from the same
// picker with a one-line briefing. Passes when the chat opens with the briefing as its first row, main's own row
// replaces it, and the session's init message reports the Feature class's model. Then Command N opens the main menu
// from the chat and Escape returns.
//
// streak (PR3): deploys Bug hunt with the streak briefing, holds the first permission prompt for 10 s to show the
// session makes no progress, allows every prompt, waits for the turn to end, and compares the sidebar's diff with
// `git diff --shortstat` in the worktree.
//
// gunsmith (PR5): writes Bug sweep, a user class with Bug hunt's four mounts. In Create a Class, O on it opens the class
// options, Return duplicates it as Bug sweep 2, and R opens the copy in the gunsmith at mount 05, where it mounts
// dataviz, which the class file holds at once, with no Command S. Checks main refuses to write a class that breaks a
// parse rule. Escape returns to Create a Class with the copy selected, where the lead model picker switches the lead to
// Haiku, and it deploys. Passes when the session's own skill listing (getContextUsage, asked of the deployed Claude Code
// process) holds exactly the five mounted skills, and the class file on disk parses and matches what the screen showed.
//
// record (PR7): writes a user class on Haiku that mounts dataviz, and confirms Create a Class shows no deploys yet in
// its combat record. Deploys it twice: the first briefing tells Claude to fire dataviz with the Skill tool, the second
// only to reply. Passes when Create a Class reads 2 deploys for the class, the gunsmith reads dataviz's fire rate as
// 50%, and the store holds Skill tool fires of dataviz in the first deploy only. Prompts are allowed as they come.
//
// continue (PR8): writes a user class on Haiku with a $0.0001 limit, which stops every process after its first round
// trip, and deploys it with a briefing that carries a codeword. Once it stops, the composer must take a send and say a
// send continues with a fresh allowance. Sends a question that only the first turn can answer. Passes when the reply
// names the codeword, the first turn's rows are still on screen above the second, the ammo bar starts again from zero
// in the new process, and the store's cost is the sum of what each process spent.
//
// killed (PR9): deploys a Haiku class four times and stops each turn a different way: Stop while the reply streams,
// Stop while a permission request waits, a 0.15 minute time limit, and Stop as soon as the turn starts, before Claude
// answers. It keeps every SDK message the Claude Code process wrote after the stop. Passes when each deploy's stored
// cost is above zero and the panel's cost meter shows it. A stop that cut a request before its response started
// passes instead when the store counts it as unpriced and the panel's total reads as a lower bound.
//
// manage (class options popup): keys only, on a root with no class files. C in Create a Class makes Custom 1, and O on
// it opens the popup: DUPLICATE, naming the place the copy lands, RENAME, and DELETE, all three enabled, and the cursor
// reaches each. Return on DUPLICATE lands Custom 2 picked in the list. Rename through the popup: Custom 1 and empty
// are refused by main with its parse rule, the row falls back and the file is untouched; Escape in the field goes back
// to the list; Night shift then saves under the same id. Delete arms on Return, Escape keeps the class, and Return
// twice deletes it. Passes when the class files on disk match each step and the list is back to Custom 1 alone.
// Nothing is deployed.
//
// groups (the two class lists): keys only, on a root with no class files, but for one click. DEPLOY with no game mode
// and no briefing refuses, naming both. Create a Class opens on + CREATE A CLASS alone, saying how to make one, and
// Return there creates Custom 1, saved through main. D on it lands Custom 2, and a click on + CREATE A CLASS makes
// Custom 3. Passes when Create a Class lists exactly the class files on disk and no built-in, and DEPLOY, once a game
// mode and a briefing are written, lists those first and then exactly the built-ins. Nothing is deployed, so it spends
// nothing.
//
// custom (slot pickers): keys only, on a root with no class files, but for one click. C in Create a Class makes Custom
// 1, and Return opens its slots. Return on PRIMARY WEAPON opens the lead model picker, which offers no account default:
// Haiku, tuned to low, and R equips it and opens the gunsmith, which reads the new lead with no model or effort of its
// own; the file holds it before the gunsmith opens. There each mount and unmount saves, and the class file is read
// after each key, with no Command S: Return mounts the list's first skill, which stays in the list reading ✓ MOUNT 01;
// Down and Return mount the next; Return on the first is refused and writes nothing, and Backspace unmounts it from
// the list. Two quick mounts both reach the file. A click on a filled mount and Backspace on the rail unmount, and
// Escape right after the last one shows the class with no mounts in Create a Class's summary. Then each slot's picker,
// from the class's slots: secondary 1 Haiku low x2 (Haiku noted as the lead model), melee Sonnet (previewed in the
// compare strip, and no account default offered), tactical an MCP server from the catalog (codegraph when listed),
// operator accept edits, and ammo's editor, in the summary's panel, $0.5 and 3 turns. Each Return writes the class
// file. Lethal's picker is opened, moved, and left with Escape, and the file stays as it was. Passes when the file on
// disk holds exactly those values, and the deployed session's init message and launch options carry the class's
// model, permission mode, fallback, limits, role lines, and MCP servers. --no-deploy stops after the file check and
// spends nothing.
//
// melee (the fallback rule): keys only. C in Create a Class makes Custom 1 on Opus, and Return opens its slots; the
// melee picker notes Opus as the lead model, and equipping it is refused by main with the parse rule, nothing is
// written, and the summary's melee slot falls back to the saved class; melee Sonnet then saves. Nothing is deployed.
//
// builds (builds screens): keys only, on a root with no class or build files. C in Create a Class makes Custom 1 and R
// opens it in the gunsmith, where B on the empty rail is refused. Two mounts, each written to the class file as its key
// is pressed, then B writes builds/build-1.json with them. Backspace twice on the rail unmounts both from the class
// file, and the build keeps them. In the lead model picker, opened from the class's slots, Right enters the builds
// column on Build 1 and Left goes back. Sonnet, then Right and Return on Build 1, writes the class with Sonnet and the
// build's mounts. N renames it: an empty name is refused by main and the field stays, then Review pass saves to the
// file. Backspace arms the delete, Escape keeps it, and Backspace twice deletes the file. Nothing is deployed, so it
// spends nothing.
//
// slash (category tabs and slash commands): keys only. R on Slash haiku in Create a Class opens the gunsmith on ALL,
// with the count of mountable skills, a category tag on each free row, and no user-only skill such as show-me. E shows
// QUALITY with only quality skills, and Q goes back. Slash haiku may not ask permission, and the main menu's MISSION
// BRIEFING offers show-me for `/show`, Tab completes it, and deploying Slash haiku runs it. Passes when the operator
// loads first in a message the chat hides, the briefing leads its own message so the transcript holds show-me's
// expansion, and the chat shows that briefing as the first user row, and one hitmarker plays, after the briefing's turn
// and not the operator's. Costs two Haiku turns.
//
// art (PR25, rendered pictures): writes four user classes whose melee is set and whose tactical and lethal servers
// show all eight equipment items between them, and one class with nine mounts. Opens each class in Create a Class,
// whose summary draws its melee, tactical and lethal at once, and opens the nine-mount class in the gunsmith, where the
// list's first free skill previews the tenth part. Passes when all eight items and the knife show, every rendered <img>
// has a naturalWidth, every SVG <image> decodes, and the gunsmith's rail has an icon on each of nine mounts and a
// dimmed one on the previewed slot. The servers need not be installed: a class naming an unknown one still draws its
// slots. It also writes one ten-mount class per gun family and opens each in the summary, in the lead model picker, and
// in the gunsmith. It passes when each summary draws its gun's name and nothing on the gun but its render, with ten
// attachment pips lit, the picker draws the gun and five stats, the gunsmith's rail shows ten distinct part pictures,
// and a model naming no family draws fable's gun greyed.
// Nothing is deployed, so it spends nothing.
//
// quit: deploys Killed haiku on an essay and, while it writes, closes the window and then quits the app. main's
// showMessageBox is replaced so it answers as told and records each ask. Passes when each asks once, naming the class
// and branch, and Keep running leaves the app open and the turn running. Then Quit anyway exits the app and its Claude
// Code process. Relaunched on the same root with nothing running, closing the window exits with no ask. Costs part of
// one Haiku turn.
//
// It writes every event main sent to the renderer, with its time, to <out>/events.jsonl, and a screenshot to <out>/app.png.
import { execFileSync } from 'node:child_process'
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parseArgs } from 'node:util'
import { _electron as electron } from 'playwright-core'

const { values: args } = parseArgs({
  options: {
    check: { type: 'string', default: 'streak' },
    repo: { type: 'string' },
    root: { type: 'string' },
    out: { type: 'string' },
    exe: { type: 'string' },
    briefing: { type: 'string' },
    'turn-timeout': { type: 'string', default: '420' },
    'no-deploy': { type: 'boolean', default: false },
  },
})
for (const key of ['repo', 'root', 'out']) if (args[key] === undefined) throw new Error(`--${key} is required`)
if (!['loadouts', 'streak', 'gunsmith', 'record', 'continue', 'killed', 'manage', 'groups', 'custom', 'melee', 'builds', 'slash', 'art', 'quit'].includes(args.check))
  throw new Error('--check is loadouts, streak, gunsmith, record, continue, killed, manage, groups, custom, melee, builds, slash, art, or quit')
mkdirSync(args.out, { recursive: true })
const briefing =
  args.briefing ??
  (args.check === 'streak' ? 'Streak resets to zero when a child finishes a lesson after midnight UTC.' : 'Reply with the single word ok.')

const t0 = Date.now()
const log = (...parts) => console.log(`${((Date.now() - t0) / 1000).toFixed(1).padStart(6)} s `, ...parts)
const failures = []
const check = (ok, what) => {
  log(ok ? 'PASS' : 'FAIL', what)
  if (!ok) failures.push(what)
}

// A class that breaks a parse rule, so the screen has one to refuse.
if (args.check === 'loadouts') {
  mkdirSync(join(args.root, 'classes'), { recursive: true })
  const broken = {
    id: 'broken',
    name: 'Broken',
    source: 'user',
    operator: { pack: 'poteto-mode', permissions: 'default' },
    primary: { model: 'haiku', effort: 'low', attachments: ['no-such-skill'] },
    secondary1: null,
    secondary2: null,
    melee: null,
    tactical: null,
    lethal: null,
    ammo: { dollars: null, turns: null, minutes: null },
  }
  writeFileSync(join(args.root, 'classes', 'broken.json'), JSON.stringify(broken, null, 2))
}

// A user class on Haiku with one mount, for the record check.
const recordClass = {
  id: 'record-haiku',
  name: 'Record haiku',
  source: 'user',
  operator: { pack: 'poteto-mode', permissions: 'default' },
  primary: { model: 'haiku', effort: 'low', attachments: ['dataviz'] },
  secondary1: null,
  secondary2: null,
  melee: null,
  tactical: null,
  lethal: null,
  ammo: { dollars: 0.5, turns: 8, minutes: 5 },
}
if (args.check === 'record') {
  mkdirSync(join(args.root, 'classes'), { recursive: true })
  writeFileSync(join(args.root, 'classes', `${recordClass.id}.json`), JSON.stringify(recordClass, null, 2))
}

// A user class on Haiku whose dollar limit stops each process after its first round trip, for the continue check.
const continueClass = { ...recordClass, id: 'continue-haiku', name: 'Continue haiku', primary: { model: 'haiku', effort: 'low', attachments: [] }, ammo: { dollars: 0.0001, turns: null, minutes: null } }
// Two Haiku classes for the killed check: one with no limit, stopped from the composer, and one with a 9 s time limit.
const killedClasses = [
  { ...continueClass, id: 'killed-haiku', name: 'Killed haiku', ammo: { dollars: null, turns: null, minutes: null } },
  { ...continueClass, id: 'timed-haiku', name: 'Timed haiku', ammo: { dollars: null, turns: null, minutes: 0.15 } },
]
if (args.check === 'killed' || args.check === 'quit') {
  mkdirSync(join(args.root, 'classes'), { recursive: true })
  for (const c of killedClasses) writeFileSync(join(args.root, 'classes', `${c.id}.json`), JSON.stringify(c, null, 2))
}
if (args.check === 'continue') {
  mkdirSync(join(args.root, 'classes'), { recursive: true })
  writeFileSync(join(args.root, 'classes', `${continueClass.id}.json`), JSON.stringify(continueClass, null, 2))
}
// dontAsk refuses any tool not allowed up front, so show-me answers in prose and no prompt holds the turn.
const slashClass = { ...continueClass, id: 'slash-haiku', name: 'Slash haiku', operator: { pack: 'poteto-mode', permissions: 'dontAsk' }, ammo: { dollars: 0.3, turns: 4, minutes: 3 } }
if (args.check === 'slash') {
  mkdirSync(join(args.root, 'classes'), { recursive: true })
  writeFileSync(join(args.root, 'classes', `${slashClass.id}.json`), JSON.stringify(slashClass, null, 2))
}
const sweepClass = {
  ...recordClass,
  id: 'bug-sweep',
  name: 'Bug sweep',
  primary: { model: 'opus', effort: 'high', attachments: ['code-review', 'security-review', 'simplify', 'run'] },
  secondary1: { model: 'haiku', effort: 'low', count: 4 },
  secondary2: { model: 'fable', effort: 'medium', count: 1 },
  ammo: { dollars: null, turns: null, minutes: null },
}
if (args.check === 'gunsmith') {
  mkdirSync(join(args.root, 'classes'), { recursive: true })
  writeFileSync(join(args.root, 'classes', `${sweepClass.id}.json`), JSON.stringify(sweepClass, null, 2))
}

// For the art check: equipmentFor puts codegraph, paper, github, and supabase on a different item in each slot, so these
// four pairs show all eight. The last class has nine mounts, which assignParts gives nine of the ten parts.
const artClasses = [
  ['codegraph', 'github'],
  ['paper', 'supabase'],
  ['github', 'codegraph'],
  ['supabase', 'paper'],
].map(([tactical, lethal], i) => ({ ...recordClass, id: `art-${i + 1}`, name: `Art ${i + 1}`, primary: { model: 'haiku', effort: 'low', attachments: [] }, melee: 'sonnet', tactical, lethal }))
const artGunsmith = {
  ...recordClass,
  id: 'art-gunsmith',
  name: 'Art gunsmith',
  primary: { model: 'opus', effort: 'low', attachments: Array.from({ length: 9 }, (_, i) => `art-check-${i + 1}`) },
}
// From PR26: one class per gun family with ten mounts, which assignParts gives the ten parts in partKinds order, so
// mount 01 is the optic and mount 05 the magazine. And a class whose model names no family, which draws fable's gun
// unmarked.
const artFamilies = [
  ['opus', 'AK-47'],
  ['sonnet', 'UMP45'],
  ['haiku', 'SPAS-12'],
  ['fable', 'Intervention'],
].map(([model, gun]) => ({
  gun,
  loadout: { ...recordClass, id: `art-${model}`, name: `Art ${model}`, primary: { model, effort: 'low', attachments: Array.from({ length: 10 }, (_, i) => `art-part-${i + 1}`) } },
}))
const artUnmarked = { ...recordClass, id: 'art-unmarked', name: 'Art unmarked', primary: { model: 'best', effort: 'low', attachments: ['art-part-1', 'art-part-2'] } }
if (args.check === 'art') {
  mkdirSync(join(args.root, 'classes'), { recursive: true })
  for (const c of [...artClasses, artGunsmith, ...artFamilies.map((f) => f.loadout), artUnmarked]) writeFileSync(join(args.root, 'classes', `${c.id}.json`), JSON.stringify(c, null, 2))
}

const userData = `--user-data-dir=${mkdtempSync(join(tmpdir(), 'loadout-live-'))}`
const app = await electron.launch(
  args.exe === undefined
    ? { args: [new URL('..', import.meta.url).pathname, `--root=${args.root}`, userData] }
    : { executablePath: args.exe, args: [`--root=${args.root}`, userData] },
)
const page = await app.firstWindow()
page.on('pageerror', (e) => log('pageerror', e.message))

// Record what main sends the renderer, and each Claude Code process's init message, in main, without touching the
// app's code. The init message is read from the child's stdout beside the SDK's own reader.
await app.evaluate(({ BrowserWindow }) => {
  const contents = BrowserWindow.getAllWindows()[0].webContents
  const send = contents.send.bind(contents)
  globalThis.__events = []
  contents.send = (channel, ...rest) => {
    if (channel === 'event') globalThis.__events.push({ t: Date.now(), event: rest[1] })
    return send(channel, ...rest)
  }
  globalThis.__inits = []
  globalThis.__results = []
  globalThis.__messages = []
  globalThis.__children = []
  globalThis.__controls = {}
  const cp = process.getBuiltinModule('node:child_process')
  const spawn = cp.spawn
  cp.spawn = function (...a) {
    const child = spawn.apply(this, a)
    const record = { child, cwd: a[2]?.cwd ?? null, args: Array.isArray(a[1]) ? a[1] : [], initialize: null }
    globalThis.__children.push(record)
    // The SDK sends the system prompt in its initialize request on stdin, not as a flag.
    const write = child.stdin?.write?.bind(child.stdin)
    if (write)
      child.stdin.write = (chunk, ...rest) => {
        if (record.initialize === null && String(chunk).includes('"initialize"')) record.initialize = String(chunk)
        return write(chunk, ...rest)
      }
    let buffer = ''
    child.stdout?.on('data', (chunk) => {
      buffer += chunk
      for (let i = buffer.indexOf('\n'); i >= 0; i = buffer.indexOf('\n')) {
        const line = buffer.slice(0, i)
        buffer = buffer.slice(i + 1)
        if (line.includes('"control_response"') && line.includes('"live-')) {
          try {
            const r = JSON.parse(line).response
            if (r.request_id?.startsWith('live-')) globalThis.__controls[r.request_id] = r
          } catch {}
          continue
        }
        try {
          const m = JSON.parse(line)
          if (m.type !== 'stream_event')
            globalThis.__messages.push({ t: Date.now(), cwd: a[2]?.cwd ?? null, type: m.type, subtype: m.subtype ?? null, total: m.total_cost_usd ?? null, since: m.model_usage_since_last_result ?? null, terminal: m.terminal_reason ?? null })
        } catch {}
        if (line.startsWith('{"type":"result"') || line.includes('"type":"result"')) {
          try {
            const m = JSON.parse(line)
            if (m.type === 'result')
              globalThis.__results.push({ t: Date.now(), cwd: a[2]?.cwd ?? null, subtype: m.subtype, total: m.total_cost_usd, since: m.model_usage_since_last_result, turns: m.num_turns })
          } catch {}
          continue
        }
        if (!line.includes('"init"')) continue
        try {
          const m = JSON.parse(line)
          if (m.type === 'system' && m.subtype === 'init') globalThis.__inits.push({ t: Date.now(), cwd: m.cwd, model: m.model, skills: m.skills, permissionMode: m.permissionMode, mcpServers: m.mcp_servers })
        } catch {}
      }
    })
    return child
  }
  process.getBuiltinModule('node:module').syncBuiltinESMExports()
})
const events = () => app.evaluate(() => globalThis.__events)

// Record each sound the renderer plays, and whether the page let it play.
await page.evaluate(() => {
  window.__plays = []
  const play = HTMLMediaElement.prototype.play
  HTMLMediaElement.prototype.play = function () {
    const entry = { t: Date.now(), src: this.currentSrc || this.src, outcome: 'pending' }
    window.__plays.push(entry)
    const started = play.call(this)
    started.then(() => (entry.outcome = 'played'), (e) => (entry.outcome = `refused: ${e.name}`))
    return started
  }
})
const plays = () => page.evaluate(() => window.__plays)
const press = (key) => page.keyboard.press(key)

const builtinIds = ['bug-hunt', 'feature', 'arena', 'swarm-lead', 'scribe']
const screen = () => page.evaluate(() => document.querySelector('.mw2')?.dataset.screen ?? null)
const focused = () => page.evaluate(() => document.querySelector('.mw2-row.focused')?.dataset.row ?? null)
const rows = () => page.locator('.mw2-row').evaluateAll((els) => els.map((e) => e.dataset.row))
const notice = () => page.evaluate(() => document.querySelector('[data-notice]')?.textContent ?? '')
async function noticeIn(read, expected) {
  let shown = ''
  for (let i = 0; i < 50 && (shown = await read()) !== expected; i++) await page.waitForTimeout(100)
  return shown
}
const noticeBecomes = (expected) => noticeIn(notice, expected)
async function focusRow(row) {
  await page.locator(`.mw2-row[data-row="${row}"]`).waitFor({ timeout: 60_000 })
  const all = await rows()
  const target = all.indexOf(row)
  for (let i = 0; i < 30 && (await focused()) !== row; i++) await press(all.indexOf(await focused()) < target ? 'ArrowDown' : 'ArrowUp')
}

async function mainMenu() {
  await press('Meta+n')
  await page.locator('.mw2[data-screen="menu-top"]').waitFor({ timeout: 60_000 })
}
async function chooseRepo() {
  if ((await page.evaluate(() => document.querySelector('[data-field="mode"] .mw2-mission-path')?.textContent ?? '')) === args.repo) return
  await focusRow('mode')
  await press('Enter')
  await focusRow('new-dir')
  await press('Meta+a')
  await page.keyboard.type(args.repo)
  await press('Enter')
  await page.locator('.mw2[data-screen="menu-top"]').waitFor({ timeout: 5_000 })
}
async function writeBriefing(text) {
  await focusRow('briefing')
  await press('Enter')
  await page.locator('textarea[name="briefing"]').waitFor({ timeout: 5_000 })
  await press('Meta+a')
  await page.keyboard.type(text)
  await press('Escape')
}
async function pickClass(classId) {
  for (let i = 0; i < 120 && (await screen()) !== 'menu-deploy'; i++) {
    await press('Meta+Enter')
    if ((await screen()) !== 'menu-deploy') await page.waitForTimeout(500)
  }
  await focusRow(`class-${classId}`)
}
const nextWorkspace = async () => (await page.locator('[data-target] .mw2-branch').textContent()).toLowerCase().slice('loadout/'.length)
async function readyDeploy(classId, text) {
  await mainMenu()
  await chooseRepo()
  await writeBriefing(text)
  await pickClass(classId)
}
async function deploy(classId, text) {
  await readyDeploy(classId, text)
  const id = await nextWorkspace()
  await press('Enter')
  return id
}
async function openClasses(classId = null) {
  await mainMenu()
  await focusRow('classes')
  await press('Enter')
  await page.locator('.mw2[data-screen="classes"] :is(.mw2-summary, [data-empty])').first().waitFor({ timeout: 10_000 })
  await focusRow(classId === null ? 'create' : `class-${classId}`)
}
async function openSlot(tile) {
  if ((await screen()) !== 'classes-slots') await press('Enter')
  await page.locator('.mw2[data-screen="classes-slots"]').waitFor({ timeout: 5_000 })
  await focusRow(tile)
}
async function openPicker(tile) {
  await openSlot(tile)
  const opened = page.locator(tile === 'ammo' ? '.mw2-panel [data-editor="ammo"]' : `.lo-picker[data-picker="${tile}"]`)
  for (let i = 0; i < 40 && (await opened.count()) === 0; i++) {
    if ((await screen()) === 'classes-slots') await press('Enter')
    await page.waitForTimeout(250)
  }
  await opened.waitFor({ timeout: 5_000 })
}
const slotText = (tile) => page.locator(`.mw2-summary [data-slot="${tile}"]`).first().innerText()

const picked = () => page.locator('.lo-picker .gs-skill.selected').getAttribute('data-option')
/** Every option the open picker offers, in order. */
const offered = () => page.locator('.lo-picker .gs-skill').evaluateAll((els) => els.map((el) => el.dataset.option))
/** In an open picker: Down, then Up, until the focused option is `value` (a model, server, or mode, or none). */
async function pickOption(value) {
  await page.locator('.lo-picker').waitFor({ timeout: 5_000 })
  for (let i = 0; i < 20 && (await picked()) !== value; i++) await press('ArrowDown')
  for (let i = 0; i < 20 && (await picked()) !== value; i++) await press('ArrowUp')
  return picked()
}
const tuneValue = (row) => page.locator(`.lo-tune [data-row="${row}"] .lo-edit-value`).textContent()
/** In an open picker's tune rows, on `row`: Right, then Left, until it reads `value`. */
async function tuneTo(row, value) {
  for (let i = 0; i < 12 && (await tuneValue(row)) !== value; i++) await press('ArrowRight')
  for (let i = 0; i < 12 && (await tuneValue(row)) !== value; i++) await press('ArrowLeft')
  return tuneValue(row)
}
/** The gunsmith's read-only lead: model and effort. */
const lead = () => page.locator('.gs-lead').textContent()

await page.locator('.mw2[data-screen="menu-top"]').waitFor({ timeout: 30_000 })

/** Asks the Claude Code process running in `cwd` for its context usage, over the SDK's own control protocol. */
async function contextUsage(cwd) {
  const requestId = `live-${Date.now()}`
  const sent = await app.evaluate(({}, { cwd, requestId }) => {
    const live = globalThis.__children.filter((c) => c.cwd === cwd && c.child.exitCode === null)
    if (live.length !== 1) return live.length
    const request = { type: 'control_request', request_id: requestId, request: { subtype: 'get_context_usage', detail: 'summary' } }
    live[0].child.stdin.write(JSON.stringify(request) + '\n')
    return 1
  }, { cwd, requestId })
  if (sent !== 1) throw new Error(`expected one live Claude Code process in ${cwd}, found ${sent}`)
  for (let i = 0; i < 100; i++) {
    const r = await app.evaluate(({}, id) => globalThis.__controls[id], requestId)
    if (r !== undefined) return r
    await page.waitForTimeout(200)
  }
  throw new Error('no answer to get_context_usage')
}

if (args.check === 'groups') {
  const classesDir = join(args.root, 'classes')
  const onDisk = () => (existsSync(classesDir) ? readdirSync(classesDir).filter((f) => f.endsWith('.json')).map((f) => `class-${f.slice(0, -5)}`).sort() : [])
  const about = () => page.locator('.mw2-about-text').textContent().catch(() => '')

  await focusRow('deploy')
  await press('Enter')
  const refused = await noticeBecomes('Deploy needs a game mode and a briefing.')
  check(refused === 'Deploy needs a game mode and a briefing.' && (await screen()) === 'menu-top', `DEPLOY with no game mode and no briefing refuses: "${refused}"`)

  await openClasses()
  const howTo = await about()
  check(JSON.stringify(await rows()) === '["create"]' && howTo === 'No custom classes yet. Return makes one from nothing.', `Create a Class opens on + CREATE A CLASS alone: "${howTo}"`)
  await page.screenshot({ path: join(args.out, 'groups-empty.png') })

  await press('Enter')
  const created = await noticeBecomes('Created Custom 1.')
  await page.locator('.mw2-row.focused[data-row="class-custom-1"]').waitFor({ timeout: 10_000 })
  const file = JSON.parse(readFileSync(join(classesDir, 'custom-1.json'), 'utf8'))
  check(created === 'Created Custom 1.', `Return on + CREATE A CLASS creates Custom 1 and picks it: "${created}"`)
  check(
    file.source === 'user' && file.name === 'Custom 1' && file.primary.model === 'opus' && file.primary.attachments.length === 0 && file.secondary1 === null,
    `its file holds the starter class: ${JSON.stringify({ name: file.name, primary: file.primary, secondary1: file.secondary1 })}`,
  )

  await press('d')
  const duplicated = await noticeBecomes('Duplicated Custom 1 as Custom 2.')
  await page.locator('.mw2-row.focused[data-row="class-custom-2"]').waitFor({ timeout: 10_000 })
  check(duplicated === 'Duplicated Custom 1 as Custom 2.', `D on Custom 1 lands Custom 2 picked: "${duplicated}"`)

  await page.locator('.mw2-row[data-row="create"]').click()
  await noticeBecomes('Created Custom 3.')
  await page.locator('.mw2-row.focused[data-row="class-custom-3"]').waitFor({ timeout: 10_000 })
  const classRows = (await rows()).filter((r) => r !== 'create')
  const files = onDisk()
  await page.screenshot({ path: join(args.out, 'groups-custom.png') })
  check(
    JSON.stringify(classRows) === JSON.stringify(files) && !classRows.some((r) => builtinIds.includes(r.slice('class-'.length))),
    `a click on + CREATE A CLASS makes Custom 3, and Create a Class lists exactly the files on disk and no built-in: ${classRows.join(', ')}`,
  )

  await readyDeploy(builtinIds[0], briefing)
  const picker = await rows()
  await page.screenshot({ path: join(args.out, 'groups-deploy.png') })
  check(
    JSON.stringify(picker) === JSON.stringify([...files, ...builtinIds.map((id) => `class-${id}`)]),
    `DEPLOY lists the user's classes, then exactly the built-ins: ${picker.join(', ')}`,
  )

  writeFileSync(join(args.out, 'summary.json'), JSON.stringify({ files, classRows, picker, failures }, null, 2))
  await app.close()
  log(failures.length === 0 ? 'ALL PASS' : `${failures.length} FAILED`)
  log('cost $0 (no deploy)')
  process.exit(failures.length === 0 ? 0 : 1)
}

if (args.check === 'art') {
  /** Every rendered <img> on screen has pixels, and every SVG <image> decodes, which has no naturalWidth to read. */
  const pictures = () =>
    page.evaluate(async () => {
      const imgs = [...document.querySelectorAll('img.art-equipment, img.art-part-icon')].map((img) => ({ src: img.currentSrc, ok: img.complete && img.naturalWidth > 0 }))
      const images = await Promise.all(
        [...document.querySelectorAll('svg.art image')].map(async (el) => {
          const href = el.getAttribute('href')
          const probe = new Image()
          probe.src = href
          return { src: href, ok: await probe.decode().then(() => probe.naturalWidth > 0, () => false) }
        }),
      )
      return [...imgs, ...images]
    })
  const broken = []
  const seen = new Set()
  let knives = 0
  const shot = (name) => page.screenshot({ path: join(args.out, `${name}.png`) })
  async function openClass(id) {
    await focusRow(`class-${id}`)
    await page.locator(`.mw2[data-screen="classes"] .mw2-summary[data-class="${id}"]`).waitFor({ timeout: 5_000 })
    await page.waitForTimeout(150)
  }
  await openClasses(artClasses[0].id)
  for (const c of artClasses) {
    await openClass(c.id)
    for (const id of await page.locator('.mw2-summary img.art-equipment').evaluateAll((els) => els.map((el) => el.dataset.equipment))) seen.add(id)
    knives += await page.locator('.mw2-summary [data-slot="melee"] svg.art-knife image').count()
    broken.push(...(await pictures()).filter((p) => !p.ok))
    await shot(c.id)
  }
  const items = ['frag', 'c4', 'claymore', 'drone', 'flash', 'smoke', 'stim', 'sensor']
  check(items.every((id) => seen.has(id)), `the summaries drew all eight equipment items: ${[...seen].sort().join(', ')}`)
  check(knives === artClasses.length, `each class's melee slot drew the rendered knife: ${knives} of ${artClasses.length}`)

  const svgState = (selector) =>
    page.locator(selector).evaluateAll((els) =>
      els.map((el) => {
        const style = getComputedStyle(el)
        return { kind: el.dataset.kind, filter: style.filter, opacity: style.opacity }
      }),
    )
  const iconKinds = (selector) => page.locator(selector).evaluateAll((els) => els.map((el) => el.dataset.kind))
  const gunShot = (selector, name) => page.locator(selector).screenshot({ path: join(args.out, `${name}.png`) })
  const summaryGun = '.mw2-summary [data-slot="primary"] svg.art-weapon'
  for (const { gun, loadout } of artFamilies) {
    const { id } = loadout
    await openClass(id)
    await page.waitForTimeout(350)
    const label = await page.locator(summaryGun).getAttribute('aria-label')
    const gunImages = await page.locator(`${summaryGun} image`).count()
    check(label === `${gun}, 10 attachments` && gunImages === 1, `${id}: the summary draws the bare ${gun}: "${label}", ${gunImages} images`)
    const pips = await page.locator('.mw2-summary .mw2-pip.on').count()
    check(pips === 10, `${id}: the summary lights ten attachment pips: ${pips}`)
    broken.push(...(await pictures()).filter((p) => !p.ok))
    await shot(`${id}-summary`)
    await gunShot('.mw2-summary [data-slot="primary"]', `${id}-primary`)
    await gunShot('.mw2-primary-gun', `${id}-primary-gun`)

    // The catalog may name a family only by a full id, such as claude-fable-5-2[1m], so `walkTo` matches a substring.
    await openPicker('primary')
    const focusedOption = () => page.locator('.lo-picker .gs-skill.selected').getAttribute('data-option')
    const walkTo = async (name) => {
      for (let i = 0; i < 20 && !(await focusedOption())?.includes(name); i++) await press('ArrowDown')
      await page.waitForTimeout(300)
    }
    // Each stat as shown: a value's text, a bar's width, or an unpublished score's note.
    const pickerStats = () =>
      page
        .locator('.lo-picker .lo-mstat')
        .evaluateAll((els) =>
          Object.fromEntries(els.map((el) => [el.dataset.stat, el.querySelector('.lo-mstat-value, .lo-mstat-none')?.textContent ?? el.querySelector('.lo-mstat-bar > div')?.style.width])),
        )
    await walkTo(loadout.primary.model)
    const pickedGun = await page.locator('.lo-picker .gs-gun svg.art-weapon').getAttribute('aria-label')
    const stats = await pickerStats()
    check(pickedGun === `${gun}, 10 attachments` && Object.values(stats).length === 5 && Object.values(stats).every(Boolean), `${id}: the lead model picker draws the ${gun} and five stats: "${pickedGun}", ${JSON.stringify(stats)}`)
    broken.push(...(await pictures()).filter((p) => !p.ok))
    await shot(`${id}-picker`)
    // An older model has its own stats: Opus 4.8's price, and no Terminal-Bench 4.0 score.
    if (loadout.primary.model === 'opus') {
      if ((await page.locator('.lo-picker .gs-skill[data-option="claude-opus-4-8"]').count()) === 0) log('skipped Opus 4.8 stats: this catalog does not offer claude-opus-4-8')
      else {
        await walkTo('claude-opus-4-8')
        const older = await pickerStats()
        check(older.cost === '$5 IN · $25 OUT / MTOK' && older['TERMINAL-BENCH'] === 'NOT PUBLISHED', `Opus 4.8 shows its own price and no Terminal-Bench 4.0 score: ${JSON.stringify(older)}`)
        await shot(`${id}-picker-opus-4-8`)
      }
    }
    await press('Escape')
    await page.locator('.mw2[data-screen="classes-slots"]').waitFor({ timeout: 5_000 })

    await press('r')
    await page.locator(`.gunsmith[data-class="${id}"] .gs-skill`).first().waitFor({ timeout: 60_000 })
    await page.waitForTimeout(500)
    broken.push(...(await pictures()).filter((p) => !p.ok))
    const railIcons = await iconKinds('.gs-slots .slot.filled img.art-part-icon')
    const railGunImages = await page.locator('.gs-gun svg image').count()
    check(new Set(railIcons).size === 10 && railGunImages === 1, `${id}: the gunsmith draws the bare gun and ten part pictures in its rail: ${railGunImages} images, ${railIcons.join(', ')}`)
    await shot(`${id}-gunsmith`)
    await press('Escape')
    await page.locator(`.mw2[data-screen="classes"] .mw2-row.focused[data-row="class-${id}"]`).waitFor({ timeout: 10_000 })
  }

  // A model naming no family draws fable's gun, greyed and dimmed.
  await openClass(artUnmarked.id)
  await page.waitForTimeout(300)
  const unmarked = await page.locator(summaryGun).getAttribute('aria-label')
  const unmarkedGun = await svgState(`${summaryGun} image.art-gun`)
  check(unmarked === 'Unmarked rifle, 2 attachments' && unmarkedGun[0]?.filter === 'grayscale(1)' && unmarkedGun[0]?.opacity === '0.5', `a model naming no family draws fable's gun greyed: "${unmarked}", ${JSON.stringify(unmarkedGun)}`)
  await gunShot('.mw2-summary [data-slot="primary"]', 'art-unmarked-primary')
  await gunShot('.mw2-primary-gun', 'art-unmarked-primary-gun')

  // The nine-mount class in the gunsmith: the list opens on a free skill, which previews the tenth part.
  await openClass(artGunsmith.id)
  await press('r')
  await page.locator(`.gunsmith[data-class="${artGunsmith.id}"] .gs-skill`).first().waitFor({ timeout: 60_000 })
  await page.waitForTimeout(300)
  const filledIcons = await page.locator('.gs-slots .slot.filled img.art-part-icon').evaluateAll((els) => els.map((el) => el.dataset.kind))
  const previewIcons = await page.locator('.gs-slots .slot.preview img.art-part-icon').evaluateAll((els) => els.map((el) => [el.dataset.kind, getComputedStyle(el).opacity]))
  broken.push(...(await pictures()).filter((p) => !p.ok))
  await shot('gunsmith')
  await page.locator('.gs-rail').screenshot({ path: join(args.out, 'gunsmith-rail.png') })
  check(new Set(filledIcons).size === 9, `each of the nine mounts shows its own part's icon: ${filledIcons.join(', ')}`)
  check(previewIcons.length === 1 && !filledIcons.includes(previewIcons[0][0]) && previewIcons[0][1] === '0.6', `the previewed slot shows the tenth part's icon, dimmed: ${JSON.stringify(previewIcons)}`)
  check(broken.length === 0, `every rendered picture loaded${broken.length === 0 ? '' : `; broken: ${broken.map((p) => p.src).join(', ')}`}`)
  await app.close()
  log(failures.length === 0 ? 'ALL PASS' : `${failures.length} FAILED`)
  log('cost $0 (no deploy)')
  process.exit(failures.length === 0 ? 0 : 1)
}

if (args.check === 'melee') {
  const file = join(args.root, 'classes', 'custom-1.json')
  async function noticeStartsWith(prefix) {
    let shown = ''
    for (let i = 0; i < 50 && !(shown = await notice()).startsWith(prefix); i++) await page.waitForTimeout(100)
    return shown
  }
  async function meleeTo(value) {
    await openPicker('melee')
    await pickOption(value)
    const note = await page.locator('.lo-picker .gs-skill.selected .gs-skill-side').textContent()
    await press('Enter')
    return note
  }

  // Custom 1 starts on Opus. Melee set to Opus too: main refuses it with the rule, and the file keeps no fallback.
  await openClasses()
  await press('c')
  await page.locator('.mw2-row.focused[data-row="class-custom-1"]').waitFor({ timeout: 10_000 })
  const warned = await meleeTo('opus')
  check(warned === 'LEAD MODEL', `the melee picker notes Opus as the lead model: "${warned}"`)
  const refused = await noticeStartsWith('The melee fallback')
  await page.screenshot({ path: join(args.out, 'melee-refused.png') })
  check(
    refused === "The melee fallback opus is the primary weapon's model. Pick another, or none" && JSON.parse(readFileSync(file, 'utf8')).melee === null,
    `main refuses melee equal to the primary with its reason ("${refused}"), and writes nothing`,
  )
  const slot = await slotText('melee')
  check(slot.includes('NONE') && (await screen()) === 'classes-slots', `the picker returns to the slots, and the summary's melee falls back to the saved class: ${JSON.stringify(slot)}`)
  await meleeTo('sonnet')
  const saved = await noticeStartsWith('Saved')
  check(saved === 'Saved Custom 1.' && JSON.parse(readFileSync(file, 'utf8')).melee === 'sonnet', `another model saves: "${saved}"`)
  await app.close()
  log(failures.length === 0 ? 'ALL PASS' : `${failures.length} FAILED`)
  log('cost $0 (no deploy)')
  process.exit(failures.length === 0 ? 0 : 1)
}

if (args.check === 'builds') {
  const id = 'custom-1'
  const classFile = () => JSON.parse(readFileSync(join(args.root, 'classes', `${id}.json`), 'utf8'))
  const buildFile = (buildId) => join(args.root, 'builds', `${buildId}.json`)
  const readBuild = (buildId) => (existsSync(buildFile(buildId)) ? JSON.parse(readFileSync(buildFile(buildId), 'utf8')) : null)
  /** `read()` once `ok` holds for it, or after 5 s, whichever is first. */
  async function until(read, ok) {
    let value = await read()
    for (let i = 0; i < 50 && !ok(value); i++) {
      await page.waitForTimeout(100)
      value = await read()
    }
    return value
  }
  const text = (selector) => () => page.locator(selector).first().textContent().catch(() => '')
  const shots = {}
  const shot = async (name) => {
    shots[name] = join(args.out, `${name}.png`)
    await page.screenshot({ path: shots[name] })
  }

  await openClasses()
  await press('c')
  await until(notice, (t) => t === 'Created Custom 1.')
  await press('r')
  await page.locator(`.gunsmith[data-class="${id}"] .gs-skill`).first().waitFor({ timeout: 10_000 })

  // B on the empty rail is refused with the reason. Two mounts, then B saves them as Build 1.
  await press('b')
  const empty = await until(text('.gs-notice'), (t) => t !== '')
  check(empty === 'The rail is empty. Mount a skill to save a build.' && !existsSync(buildFile('build-1')), `B on an empty rail is refused: "${empty}"`)
  const hints = await page.locator('.gs-hints').textContent()
  check(hints.includes('B SAVE AS BUILD'), `the gunsmith's footer names B: "${hints}"`)
  // Each mount saves: the class file holds it once its key is pressed, with no Command S.
  const railSkills = () => page.locator('.gs-slots .slot.filled').evaluateAll((els) => els.map((el) => el.dataset.skill))
  const classMounts = (want) => until(() => classFile().primary.attachments, (a) => JSON.stringify(a) === JSON.stringify(want))
  await press('Enter')
  const one = await railSkills()
  const oneOnDisk = await classMounts(one)
  await press('ArrowDown')
  await press('Enter')
  const mounts = await railSkills()
  const twoOnDisk = await classMounts(mounts)
  check(
    one.length === 1 && JSON.stringify(oneOnDisk) === JSON.stringify(one) && mounts.length === 2 && JSON.stringify(twoOnDisk) === JSON.stringify(mounts),
    `each mount is written to the class file as its key is pressed: ${JSON.stringify(oneOnDisk)} then ${JSON.stringify(twoOnDisk)}`,
  )
  await press('b')
  const savedAs = await until(text('.gs-notice'), (t) => t === 'Saved as Build 1.')
  const build1 = await until(() => readBuild('build-1'), (b) => b !== null)
  await shot('gunsmith-build')
  check(
    savedAs === 'Saved as Build 1.' && JSON.stringify(build1) === JSON.stringify({ id: 'build-1', name: 'Build 1', attachments: mounts }),
    `B saves the two mounts as Build 1: the notice "${savedAs}", builds/build-1.json ${JSON.stringify(build1)}`,
  )

  // Backspace twice on the rail unmounts both from the class file, and the build keeps them: a build is not the class.
  await press('ArrowRight')
  await press('Backspace')
  const leftOnDisk = await classMounts(mounts.slice(1))
  await press('Backspace')
  const noneOnDisk = await classMounts([])
  check(
    JSON.stringify(leftOnDisk) === JSON.stringify(mounts.slice(1)) && noneOnDisk.length === 0 && JSON.stringify(readBuild('build-1').attachments) === JSON.stringify(mounts),
    `each Backspace on the rail is written to the class file, ${JSON.stringify(leftOnDisk)} then ${JSON.stringify(noneOnDisk)}, and Build 1 keeps ${JSON.stringify(readBuild('build-1').attachments)}`,
  )

  await press('Escape')
  await page.locator(`.mw2[data-screen="classes"] .mw2-row.focused[data-row="class-${id}"]`).waitFor({ timeout: 10_000 })
  await openPicker('primary')
  await page.locator('.lo-picker[data-picker="primary"] .lo-builds').waitFor({ timeout: 5_000 })
  const builds = () => page.locator('.lo-build').evaluateAll((els) => els.map((el) => el.dataset.build))
  const focusedBuild = () => page.locator('.lo-builds .selected').getAttribute('data-build').catch(() => null)
  const footer = () => page.locator('.gs-hints').innerText().then((t) => t.replace(/\s+/g, ' '))
  check(JSON.stringify(await builds()) === '["build-1"]', `the builds column lists Build 1: ${JSON.stringify(await builds())}`)
  const listFooter = await footer()
  await press('ArrowRight')
  const intoBuilds = await focusedBuild()
  const buildsFooter = await footer()
  check(intoBuilds === 'build-1' && listFooter.includes('→ BUILDS') && buildsFooter.includes('← MODELS') && buildsFooter.includes('N RENAME'), `Right moves into the builds column, on Build 1: "${listFooter}" then "${buildsFooter}"`)
  await press('ArrowLeft')
  check((await page.locator('.lo-builds.focused').count()) === 0, 'Left moves back to the models')

  // Another model, then Right and Return on Build 1: one save holds the model and the build's mounts.
  await pickOption('sonnet')
  await press('ArrowRight')
  const compare = (await page.locator('.lo-compare-row[data-field="MOUNTS"]').innerText()).replace(/\s+/g, ' ')
  await shot('picker-builds')
  check(compare === 'MOUNTS 0 → 2 BUILD 1', `the compare strip previews Build 1: "${compare}"`)
  await press('Enter')
  const equipped = await until(() => classFile().primary, (p) => p.model === 'sonnet')
  check(equipped.model === 'sonnet' && JSON.stringify(equipped.attachments) === JSON.stringify(mounts), `Return on Build 1 writes the model and its mounts to the class file: ${JSON.stringify(equipped)}`)

  // Rename Build 1 in place: an empty name is refused by main, then a good one saves.
  await press('Enter')
  await page.locator('.lo-builds').waitFor({ timeout: 5_000 })
  await press('ArrowRight')
  await press('n')
  await page.locator('.lo-build-field').waitFor({ timeout: 5_000 })
  await press('Backspace')
  await press('Enter')
  const refused = await until(text('.lo-builds-notice'), (t) => t !== '')
  check(refused === 'A build needs a name' && readBuild('build-1').name === 'Build 1' && (await page.locator('.lo-build-field').count()) === 1, `an empty name is refused, the field stays and the file keeps its name: "${refused}"`)
  await page.keyboard.type('Review pass')
  await press('Enter')
  const renamed = await until(() => readBuild('build-1'), (b) => b?.name === 'Review pass')
  const renamedNotice = await until(text('.lo-builds-notice'), (t) => t === 'Renamed to Review pass.')
  await shot('picker-renamed')
  check(renamed?.name === 'Review pass' && JSON.stringify(renamed.attachments) === JSON.stringify(mounts) && renamedNotice === 'Renamed to Review pass.', `Return renames it on disk: ${JSON.stringify(renamed)}`)

  // Delete: Backspace arms, Escape keeps it, and Backspace twice deletes the file.
  await press('Backspace')
  const armed = await text('.lo-builds-notice')()
  await press('Escape')
  check(armed === '⌫ again deletes REVIEW PASS. Esc keeps it.' && existsSync(buildFile('build-1')) && (await page.locator('.lo-picker').count()) === 1, `Backspace arms the delete ("${armed}"), and Escape keeps it`)
  await press('Backspace')
  await shot('picker-armed')
  await press('Backspace')
  const gone = await until(() => existsSync(buildFile('build-1')), (exists) => !exists)
  const deleted = await until(text('.lo-builds-notice'), (t) => t === 'Deleted Review pass.')
  await shot('picker-deleted')
  check(!gone && deleted === 'Deleted Review pass.' && (await builds()).length === 0 && (await focusedBuild()) === 'new', `the second Backspace deletes builds/build-1.json and the column lands on + NEW BUILD: "${deleted}"`)
  check(JSON.stringify(classFile().primary.attachments) === JSON.stringify(mounts), 'the class keeps the deleted build’s mounts')

  writeFileSync(join(args.out, 'summary.json'), JSON.stringify({ build1, equipped, renamed, shots, failures }, null, 2))
  await app.close()
  log(failures.length === 0 ? 'ALL PASS' : `${failures.length} FAILED`)
  log('cost $0 (no deploy)')
  process.exit(failures.length === 0 ? 0 : 1)
}

if (args.check === 'custom') {
  const classesDir = join(args.root, 'classes')
  const id = 'custom-1'
  const onDisk = () => JSON.parse(readFileSync(join(classesDir, `${id}.json`), 'utf8'))
  /** The class file, once `field` reads `value` on disk or 5 s have passed. Return is the only save. */
  async function fileHas(field, value) {
    for (let i = 0; i < 50 && JSON.stringify(onDisk()[field]) !== JSON.stringify(value); i++) await page.waitForTimeout(100)
    return onDisk()[field]
  }
  const shots = {}
  const shot = async (name) => {
    shots[name] = join(args.out, `${name}.png`)
    await page.screenshot({ path: shots[name] })
  }

  // The catalog the screen offers, as main reads it: an MCP server for tactical if the setup has one.
  const catalog = await page.evaluate(() => window.loadout.invoke({ _tag: 'catalog.get' }))
  const servers = catalog.ok ? catalog.value.mcpServers : []
  const server = servers.includes('codegraph') ? 'codegraph' : (servers[0] ?? null)
  log('catalog MCP servers:', servers.join(', ') || 'none', '| tactical:', server)

  await openClasses()
  await press('c')
  check((await noticeBecomes('Created Custom 1.')) === 'Created Custom 1.', 'C creates Custom 1 in Create a Class')

  await openPicker('primary')
  const leadTitle = await page.locator('.gs-head h1').textContent()
  const equipped = await page.locator('.lo-picker .gs-skill.lo-pick-equipped').getAttribute('data-option')
  check(leadTitle === 'PRIMARY WEAPON' && equipped === 'opus', `Return on the primary opens the lead model picker, Opus marked equipped: ${leadTitle}, ${equipped}`)
  const leadModels = await offered()
  check(!leadModels.includes('default'), `the lead model picker offers no account default: ${leadModels.join(', ')}`)
  await pickOption('haiku')
  await press('t')
  const leadEffort = await tuneTo('effort', 'LOW')
  await shot('picker-lead')
  await press('r')
  await page.locator(`.gunsmith[data-class="${id}"] .gs-skill`).first().waitFor({ timeout: 10_000 })
  const leadOnDisk = onDisk().primary
  check(
    leadEffort === 'LOW' && (await lead()) === 'HAIKU · EFFORT LOW' && leadOnDisk.model === 'haiku' && leadOnDisk.effort === 'low',
    `R equips Haiku low, written before the gunsmith opens on it: the gunsmith reads "${await lead()}", the file ${JSON.stringify(leadOnDisk)}`,
  )
  // The gunsmith is only about mounts: Tab walks the list and the rail.
  await press('Tab')
  await press('Tab')
  check((await page.locator('.gs-list.focused').count()) === 1 && (await page.locator('[data-region="model"], [data-region="effort"]').count()) === 0, 'the gunsmith has no model or effort region: Tab twice is back on the list')

  // The list keeps mounted skills, and each mount and unmount saves: after every key the class file is read back from
  // disk, and no key is Command S. Return mounts the first row, which stays in the list marked with its mount.
  const gsNotice = () => page.locator('.gs-notice').textContent().catch(() => '')
  const gsHints = () => page.locator('.gs-hints').textContent()
  const row = page.locator('.gs-skill.selected')
  const side = () => row.locator('.gs-skill-side').textContent().catch(() => '')
  const railSkills = () => page.locator('.gs-slots .slot.filled').evaluateAll((els) => els.map((el) => el.dataset.skill))
  const tally = () => page.locator('.gs-count').innerText()
  /** The class file's mounts, once they read `want` or 5 s have passed. */
  const mountsOnDisk = async (want) => (await fileHas('primary', { model: 'haiku', effort: 'low', attachments: want })).attachments
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b)
  const first = await row.getAttribute('data-skill')
  const freeHints = await gsHints()
  check(!freeHints.includes('⌘S') && !(await page.locator('.gs-crumbs').innerText()).includes('UNSAVED'), `the gunsmith names no Command S and no UNSAVED tag: "${freeHints}"`)
  await press('Enter')
  const firstTag = await side()
  const afterFirst = await mountsOnDisk([first])
  check(
    (await row.getAttribute('data-skill')) === first && firstTag === '✓ MOUNT 01' && freeHints.includes('↵ MOUNT IN 01') && (await gsHints()).includes('⌫ UNMOUNT'),
    `Return mounts ${first}: its row stays focused and reads "${firstTag}", the footer "${freeHints}" before and "${await gsHints()}" after`,
  )
  check(same(afterFirst, [first]) && (await noticeIn(gsNotice, 'Saved Custom 1.')) === 'Saved Custom 1.', `Return writes the mount to the class file: ${JSON.stringify(afterFirst)}`)
  const mountedTally = await tally()
  await shot('gunsmith-mounted')
  // Down and Return mounts the second row on mount 02.
  await press('ArrowDown')
  const second = await row.getAttribute('data-skill')
  await press('Enter')
  const afterSecond = await mountsOnDisk([first, second])
  check(same(afterSecond, [first, second]), `Down and Return write ${second} on mount 02: ${JSON.stringify(afterSecond)}`)
  // Up and Return on the first is refused and writes nothing.
  const beforeRefused = readFileSync(join(classesDir, `${id}.json`), 'utf8')
  await press('ArrowUp')
  await press('Enter')
  const refusedMounted = await gsNotice()
  await page.waitForTimeout(500)
  check(
    refusedMounted.startsWith(`${first.toUpperCase()} is already on mount 01.`) && readFileSync(join(classesDir, `${id}.json`), 'utf8') === beforeRefused,
    `Return on mounted ${first} is refused ("${refusedMounted}"), and the file is byte for byte as before`,
  )
  // Backspace unmounts it from the list, and the second closes up onto mount 01.
  await press('Backspace')
  const freedTag = await side()
  const afterUnmount = await railSkills()
  const unmountedOnDisk = await mountsOnDisk([second])
  check(
    (await row.getAttribute('data-skill')) === first &&
      freedTag === '↵ MOUNT 02' &&
      same(afterUnmount, [second]) &&
      (await page.locator(`.gs-skill[data-skill="${second}"] .gs-skill-side`).textContent()) === '✓ MOUNT 01',
    `Backspace unmounts ${first} from the list: its row reads "${freedTag}", the rail ${JSON.stringify(afterUnmount)}`,
  )
  check(same(unmountedOnDisk, [second]), `Backspace writes the unmount to the class file: ${JSON.stringify(unmountedOnDisk)}`)
  log('under the list:', JSON.stringify(mountedTally), 'then', JSON.stringify(await tally()))
  check(/^1 MOUNTED · \d+ FREE\s+01 \/ \d+$/.test(mountedTally), `the line under the list counts the mount and the position: "${mountedTally}"`)

  // Two quick mounts, with no wait between the keys: Return on the first again, then Down twice and Return. Each save
  // builds on the one before it, so the file ends with both.
  const third = await page.locator('.gs-skill').nth(2).getAttribute('data-skill')
  await press('Enter')
  await press('ArrowDown')
  await press('ArrowDown')
  await press('Enter')
  const quickRail = await railSkills()
  const quickOnDisk = await mountsOnDisk([second, first, third])
  check(same(quickRail, [second, first, third]) && same(quickOnDisk, [second, first, third]), `two quick mounts both reach the file: the rail ${JSON.stringify(quickRail)}, the file ${JSON.stringify(quickOnDisk)}`)

  // A click on filled mount 01 unmounts it, and the file follows.
  await page.locator('.gs-slots [data-mount="1"]').click()
  const afterClick = await railSkills()
  const railHints = await gsHints()
  const clickedOnDisk = await mountsOnDisk([first, third])
  check(same(afterClick, [first, third]) && railHints.includes('⌫ UNMOUNT') && !railHints.includes('MODEL'), `a click on filled mount 01 unmounts it (${JSON.stringify(afterClick)}), and the rail's footer reads "${railHints}"`)
  check(same(clickedOnDisk, [first, third]), `the click writes the unmount to the class file: ${JSON.stringify(clickedOnDisk)}`)
  await shot('gunsmith-rail')
  // Backspace on the rail, at mount 01, unmounts the rest one by one.
  await press('Backspace')
  const railOnDisk = await mountsOnDisk([third])
  check(same(railOnDisk, [third]), `Backspace on the rail writes the unmount to the class file: ${JSON.stringify(railOnDisk)}`)
  await press('Backspace')
  await press('Escape')
  await page.locator(`.mw2[data-screen="classes"] .mw2-row.focused[data-row="class-${id}"]`).waitFor({ timeout: 10_000 })
  const cleared = await mountsOnDisk([])
  await page.locator(`.mw2-summary[data-class="${id}"]`).waitFor({ timeout: 5_000 })
  const pipsOn = await page.locator('.mw2-summary .mw2-pip.on').count()
  const skills = await page.locator('.mw2-summary .mw2-skills').textContent()
  check(cleared.length === 0 && pipsOn === 0 && skills === 'NO SKILLS MOUNTED', `Escape goes back at once, and Create a Class shows Custom 1 as saved, with no mounts: the file ${JSON.stringify(cleared)}, the summary ${pipsOn} pips lit, "${skills}"`)

  // Secondary weapon 1: Haiku, the lead model now, tuned to low and two at once.
  await openPicker('secondary1')
  await pickOption('haiku')
  const haikuNote = await page.locator('.lo-picker .gs-skill.selected .gs-skill-side').textContent()
  check(haikuNote === 'LEAD MODEL', `the secondary picker notes Haiku as the lead model: "${haikuNote}"`)
  await press('t')
  await tuneTo('effort', 'LOW')
  await press('ArrowDown')
  await tuneTo('count', '× 2')
  await shot('picker-secondary')
  await press('Enter')
  check((await screen()) === 'classes-slots' && (await slotText('secondary1')).includes('HAIKU') && (await slotText('secondary1')).includes('×2'), `Return equips and returns to the slots: ${JSON.stringify(await slotText('secondary1'))}`)
  const secondary = await fileHas('secondary1', { model: 'haiku', effort: 'low', count: 2 })
  check(secondary?.model === 'haiku' && secondary.count === 2, `Return writes secondary 1 to the file: ${JSON.stringify(secondary)}`)

  // Melee: Sonnet as the fallback, previewed against the class before it is equipped.
  await openPicker('melee')
  const meleeModels = await offered()
  check(!meleeModels.includes('default'), `the melee picker offers no account default: ${meleeModels.join(', ')}`)
  await pickOption('sonnet')
  const compare = await page.locator('.lo-compare-row[data-field="FALLBACK"]').innerText()
  check(compare.replace(/\s+/g, ' ') === 'FALLBACK NONE SONNET', `the compare strip previews it: "${compare.replace(/\s+/g, ' ')}"`)
  await shot('picker-melee')
  await press('Enter')
  check((await fileHas('melee', 'sonnet')) === 'sonnet', 'Return writes melee Sonnet to the file')

  // Tactical: an MCP server from the catalog. Lethal's picker is opened, moved, and left with Escape.
  await openPicker('tactical')
  await pickOption(server ?? 'none')
  await shot('picker-tactical')
  await press('Enter')
  check((await fileHas('tactical', server)) === server, `Return writes tactical ${server} to the file`)
  const beforeLethal = readFileSync(join(classesDir, `${id}.json`), 'utf8')
  await openPicker('lethal')
  await press('ArrowDown')
  await shot('picker-lethal')
  await press('Escape')
  await page.waitForTimeout(1_000)
  check(
    (await screen()) === 'classes-slots' && (await slotText('lethal')).includes('NONE') && readFileSync(join(classesDir, `${id}.json`), 'utf8') === beforeLethal,
    'Escape leaves the lethal picker, the slot empty and the file as it was',
  )

  await openPicker('ammo')
  await page.keyboard.type('0.5')
  await press('ArrowDown')
  await page.keyboard.type('3')
  await shot('editor-ammo')
  await press('Enter')
  const ammo = await fileHas('ammo', { dollars: 0.5, turns: 3, minutes: null })
  check(ammo.dollars === 0.5 && ammo.turns === 3, `Return writes the limits to the file: ${JSON.stringify(ammo)}`)

  // Operator: accept edits.
  await openPicker('operator')
  await pickOption('acceptEdits')
  await shot('picker-operator')
  await press('Enter')

  // Each Return saved through main's parse: the file holds exactly the class built.
  await fileHas('operator', { pack: 'poteto-mode', permissions: 'acceptEdits' })
  const saved = await noticeBecomes('Saved Custom 1.')
  await shot('classes-saved')
  const expected = {
    id,
    name: 'Custom 1',
    source: 'user',
    operator: { pack: 'poteto-mode', permissions: 'acceptEdits' },
    primary: { model: 'haiku', effort: 'low', attachments: [] },
    secondary1: { model: 'haiku', effort: 'low', count: 2 },
    secondary2: null,
    melee: 'sonnet',
    tactical: server,
    lethal: null,
    ammo: { dollars: 0.5, turns: 3, minutes: null },
  }
  const file = onDisk()
  check(saved === 'Saved Custom 1.' && JSON.stringify(file) === JSON.stringify(expected), `the file holds exactly the class built: ${JSON.stringify(file)}`)
  if (args['no-deploy']) {
    writeFileSync(join(args.out, 'summary.json'), JSON.stringify({ onDisk: file, shots, failures }, null, 2))
    await app.close()
    log('cost $0 (no deploy)')
    log(failures.length === 0 ? 'ALL PASS' : `${failures.length} FAILED`)
    process.exit(failures.length === 0 ? 0 : 1)
  }

  // Deploy it once on Haiku, by keys.
  const workspaceId = await deploy(id, briefing)
  const workspace = page.locator(`[data-workspace="${workspaceId}"]`)
  await workspace.waitFor({ timeout: 60_000 })
  const deadline = Date.now() + Number(args['turn-timeout']) * 1000
  while (Date.now() < deadline && !['idle', 'stopped'].includes(await workspace.getAttribute('data-state'))) await page.waitForTimeout(500)
  log('deployed', workspaceId, 'turn ended:', await workspace.getAttribute('data-state'))

  // The session itself: its init message, and the options it was started with.
  const cwdEnd = `/loadout/${workspaceId}`
  const init = (await app.evaluate(() => globalThis.__inits)).find((i) => i.cwd.endsWith(cwdEnd))
  const spawned = (await app.evaluate(() => globalThis.__children.map((c) => ({ cwd: c.cwd, args: c.args, initialize: c.initialize })))).find((c) => c.cwd?.endsWith(cwdEnd))
  const argv = spawned?.args ?? []
  /** The SDK passes each option as one `--name=value` argument. */
  const flag = (name) => argv.find((x) => x.startsWith(`${name}=`))?.slice(name.length + 1)
  const mcp = (init?.mcpServers ?? []).map((s) => s.name).sort()
  log('init:', JSON.stringify({ model: init?.model, permissionMode: init?.permissionMode, mcpServers: init?.mcpServers }))
  log('options:', JSON.stringify({ model: flag('--model'), fallback: flag('--fallback-model'), maxTurns: flag('--max-turns'), maxBudgetUsd: flag('--max-budget-usd'), permissionMode: flag('--permission-mode') }))
  const append = spawned?.initialize ?? ''
  check(/haiku/.test(init?.model ?? ''), `the session runs the class's primary: ${init?.model}`)
  check(init?.permissionMode === 'acceptEdits' && flag('--permission-mode') === 'acceptEdits', `its permission mode is the class's: ${init?.permissionMode}`)
  check(flag('--fallback-model') === 'sonnet', `its fallback is the class's melee: ${flag('--fallback-model')}`)
  check(flag('--max-turns') === '3' && flag('--max-budget-usd') === '0.5', `its limits are the class's ammo: turns ${flag('--max-turns')}, dollars ${flag('--max-budget-usd')}`)
  check(append.includes('swarm workers: haiku low') && append.includes('Run at most 2 swarm workers or arena runners at once.'), 'its system prompt carries secondary 1 as pstack role lines')
  check(JSON.stringify(mcp) === JSON.stringify(server === null ? [] : [server]), `its MCP servers are the class's: ${JSON.stringify(mcp)}`)

  const { DatabaseSync } = await import('node:sqlite')
  const db = new DatabaseSync(join(args.root, 'loadout.db'), { readOnly: true })
  const rows = db.prepare('SELECT id, class_id, cost_usd, turns FROM deploys').all()
  db.close()
  const cost = rows.reduce((sum, r) => sum + (r.cost_usd ?? 0), 0)
  await page.screenshot({ path: join(args.out, 'app.png') })
  writeFileSync(join(args.out, 'summary.json'), JSON.stringify({ onDisk: file, init, argv, rows, cost, shots, failures }, null, 2))
  await app.close()
  log(`cost $${cost.toFixed(4)}`, JSON.stringify(rows))
  log(failures.length === 0 ? 'ALL PASS' : `${failures.length} FAILED`)
  process.exit(failures.length === 0 ? 0 : 1)
}

if (args.check === 'manage') {
  const id = 'custom-2'
  const classesDir = join(args.root, 'classes')
  const file = join(classesDir, `${id}.json`)
  const files = () => (existsSync(classesDir) ? readdirSync(classesDir).filter((f) => f.endsWith('.json')).sort() : [])
  const onDisk = () => readFileSync(file, 'utf8')
  /** The class files after a step, logged so the run reads as a record of the disk. */
  const disk = (step) => {
    const listed = files()
    log(`disk after ${step}:`, JSON.stringify(listed.map((f) => ({ file: f, name: JSON.parse(readFileSync(join(classesDir, f), 'utf8')).name }))))
    return listed
  }
  const menu = page.locator('.lo-menu')
  const items = () =>
    page.locator('.lo-menu-item').evaluateAll((els) =>
      els.map((el) => [el.dataset.option, el.querySelector('.lo-menu-label')?.textContent ?? null, el.querySelector('.lo-menu-note')?.textContent ?? null, el.getAttribute('aria-disabled') === 'true']),
    )
  const cursor = () => page.locator('.lo-menu-item.selected').getAttribute('data-option')
  const foot = () => page.evaluate(() => document.querySelector('.lo-menu-foot')?.textContent ?? null)
  const prompts = () => page.locator('.mw2-prompts').innerText().then((t) => t.replace(/\s+/g, ' ').trim())
  const rowName = () => page.locator(`.mw2-row[data-row="class-${id}"]`).innerText()
  /** O, Down to RENAME, Return: the field opens holding the name, selected. The name typed replaces it, and Return sends it. */
  async function rename(name) {
    await press('o')
    await press('ArrowDown')
    await press('Enter')
    const field = await page.evaluate(() => {
      const f = document.activeElement
      return f?.classList.contains('lo-menu-field') ? { value: f.value, selected: f.selectionStart === 0 && f.selectionEnd === f.value.length } : null
    })
    if (name === '') await press('Backspace')
    else await page.keyboard.type(name)
    await press('Enter')
    return field
  }

  await openClasses()
  check(files().length === 0, 'starts with no class files')
  await press('c')
  await noticeBecomes('Created Custom 1.')
  await page.locator('.mw2-row.focused[data-row="class-custom-1"]').waitFor({ timeout: 10_000 })

  await press('o')
  await menu.waitFor({ timeout: 5_000 })
  const options = await items()
  await press('ArrowDown')
  const second = await cursor()
  await press('ArrowDown')
  const third = await cursor()
  await press('ArrowUp')
  await press('ArrowUp')
  check(
    JSON.stringify(options) === JSON.stringify([['duplicate', 'DUPLICATE', '→ CUSTOM 02', false], ['rename', 'RENAME', null, false], ['delete', 'DELETE', null, false]]) && second === 'rename' && third === 'delete',
    `O offers duplicate, rename, and delete, all enabled: ${JSON.stringify(options)}, the cursor reaches ${second} and ${third}`,
  )
  check(
    (await foot()) === null && (await prompts()) === '↑ ↓ CHOOSE ↵ SELECT ESC CLOSE' && (await page.locator('.mw2.popup-open').count()) === 1,
    `the popup has no foot until a delete arms, the prompts read its keys ("${await prompts()}"), and the screen dims`,
  )
  await page.screenshot({ path: join(args.out, 'menu.png') })

  await press('Enter')
  const duplicated = await noticeBecomes('Duplicated Custom 1 as Custom 2.')
  await page.locator(`.mw2-row.focused[data-row="class-${id}"]`).waitFor({ timeout: 10_000 })
  const copy = JSON.parse(onDisk())
  check(duplicated === 'Duplicated Custom 1 as Custom 2.' && (await menu.count()) === 0, `Return duplicates and lands Custom 2 picked: "${duplicated}"`)
  check(JSON.stringify(disk('duplicate')) === JSON.stringify(['custom-1.json', `${id}.json`]) && copy.name === 'Custom 2' && copy.source === 'user', "its file sits beside Custom 1's, the user's, named Custom 2")

  const before = onDisk()
  const taken = await rename('Custom 1')
  const takenNotice = await noticeBecomes('Another class is already named Custom 1')
  check(taken?.value === 'Custom 2' && taken.selected, `O, Down, Return opens the field holding the name, selected: ${JSON.stringify(taken)}`)
  check(takenNotice === 'Another class is already named Custom 1' && (await rowName()) === 'CUSTOM 2', `main refuses a taken name ("${takenNotice}"), and the row falls back to "${await rowName()}"`)
  check(onDisk() === before && disk('taken name').length === 2, 'and writes nothing')
  await rename('')
  const emptyNotice = await noticeBecomes('A class needs a name')
  check(emptyNotice === 'A class needs a name' && (await rowName()) === 'CUSTOM 2', `main refuses an empty name: "${emptyNotice}"`)
  check(onDisk() === before && disk('empty name').length === 2, 'and writes nothing')

  await press('o')
  await press('ArrowDown')
  await press('Enter')
  await page.keyboard.type('Never saved')
  await press('Escape')
  const backTo = await cursor()
  await press('Escape')
  check(backTo === 'rename' && (await menu.count()) === 0 && onDisk() === before, `Escape in the field goes back to the list on ${backTo}, and Escape again closes it`)

  await rename('Night shift')
  const named = await noticeBecomes('Saved Night shift.')
  const renamed = JSON.parse(onDisk())
  check(named === 'Saved Night shift.' && (await rowName()) === 'NIGHT SHIFT', `Return saves the new name: "${named}", the row reads "${await rowName()}"`)
  check(
    renamed.id === id && renamed.name === 'Night shift' && JSON.stringify({ ...renamed, name: copy.name }) === JSON.stringify(copy) && disk('rename').length === 2,
    `the file holds the new name under the same id, nothing else changed: ${JSON.stringify({ id: renamed.id, name: renamed.name })}`,
  )
  await page.screenshot({ path: join(args.out, 'renamed.png') })

  // Delete: Return arms it, Escape keeps the class, then Return twice deletes it.
  await press('o')
  await press('ArrowDown')
  await press('ArrowDown')
  await press('Enter')
  const armed = await foot()
  check(armed === '↵ again deletes NIGHT SHIFT. It cannot be undone. Esc keeps it.' && (await prompts()) === '↵ DELETE FOR GOOD ESC KEEP', `Return on DELETE arms it: "${armed}", the prompts "${await prompts()}"`)
  await page.screenshot({ path: join(args.out, 'menu-armed.png') })
  await press('Escape')
  const kept = await cursor()
  check(kept === 'delete' && existsSync(file) && disk('keep').length === 2, `Escape keeps the class and goes back to the list on ${kept}`)
  await press('Enter')
  await press('Enter')
  const deleted = await noticeBecomes('Deleted Night shift.')
  await page.locator(`.mw2-row[data-row="class-${id}"]`).waitFor({ state: 'detached', timeout: 10_000 })
  const listed = await rows()
  check(deleted === 'Deleted Night shift.' && JSON.stringify(listed) === '["class-custom-1","create"]', `Return again deletes it: "${deleted}", and the list is back to Custom 1: ${listed.join(', ')}`)
  check(!existsSync(file) && JSON.stringify(disk('delete')) === '["custom-1.json"]', 'its file is gone, and Custom 1\'s stays')
  await page.screenshot({ path: join(args.out, 'after-delete.png') })

  writeFileSync(join(args.out, 'summary.json'), JSON.stringify({ options, copy, renamed, listed, failures }, null, 2))
  await app.close()
  log(failures.length === 0 ? 'ALL PASS' : `${failures.length} FAILED`)
  log('cost $0 (no deploy)')
  process.exit(failures.length === 0 ? 0 : 1)
}

if (args.check === 'record') {
  const classId = recordClass.id
  const skill = recordClass.primary.attachments[0]
  async function deployAllowing(text) {
    const id = await deploy(classId, text)
    const workspace = page.locator(`[data-workspace="${id}"]`)
    await workspace.waitFor({ timeout: 60_000 })
    const deadline = Date.now() + Number(args['turn-timeout']) * 1000
    while (Date.now() < deadline && !['idle', 'stopped'].includes(await workspace.getAttribute('data-state'))) {
      const allow = page.locator('.ask button.allow')
      if ((await allow.count()) > 0) {
        log('allowed:', await page.locator('.ask .label').first().textContent().catch(() => '?'))
        await allow.first().click()
      }
      await page.waitForTimeout(500)
    }
    log('deployed', id, 'turn ended:', await workspace.getAttribute('data-state'))
    return id
  }

  const record = page.locator(`.mw2-summary[data-class="${classId}"] .mw2-panel .lo-record`)
  await openClasses(classId)
  await page.locator(`.mw2-summary[data-class="${classId}"] .lo-record[data-record="no-deploys"]`).waitFor({ timeout: 10_000 })
  check((await record.textContent()).includes('NO DEPLOYS YET'), 'before any deploy, the class record reads NO DEPLOYS YET')
  await record.screenshot({ path: join(args.out, 'classes-record-empty.png') })

  const fired = await deployAllowing(`Use the Skill tool to invoke the ${skill} skill once. Then reply with the single word done and stop.`)
  const quiet = await deployAllowing('Reply with the single word ok.')

  await openClasses(classId)
  await page.locator(`.mw2-summary[data-class="${classId}"] .lo-record[data-record="figures"]`).waitFor({ timeout: 60_000 })
  const deploys = (await record.locator('[data-stat="deploys"] .lo-stat-value').textContent()).trim()
  log('class record:', (await record.innerText()).split('\n').join(' '))
  check(deploys === '2', `Create a Class shows ${deploys} deploys for the class`)
  await record.screenshot({ path: join(args.out, 'classes-record.png') })
  await page.screenshot({ path: join(args.out, 'classes.png') })

  // The gunsmith on the class's rail, at mount 01, reads the skill's fire rate.
  await press('r')
  await page.locator(`.gunsmith[data-class="${classId}"]`).waitFor({ timeout: 60_000 })
  await press('Tab')
  for (let i = 0; i < 12 && (await page.locator('.gs-name').textContent()) !== skill.toUpperCase(); i++) await press('ArrowLeft')
  await page.locator('.gs-record[data-record="figures"]').waitFor({ timeout: 10_000 })
  const rate = (await page.locator('.gs-record [data-stat="fire-rate"] .gs-record-value').textContent()).trim()
  check(rate === '50%', `the gunsmith shows ${skill}'s fire rate as ${rate}`)
  await page.locator('.gs-record').screenshot({ path: join(args.out, 'gunsmith-record.png') })
  await page.screenshot({ path: join(args.out, 'gunsmith.png') })

  // What the store holds behind the two numbers.
  const { DatabaseSync } = await import('node:sqlite')
  const db = new DatabaseSync(join(args.root, 'loadout.db'), { readOnly: true })
  const fires = db.prepare('SELECT deploy_id, skill, source, count(*) AS n FROM skill_fires GROUP BY 1, 2, 3 ORDER BY 1, 2, 3').all()
  const rows = db.prepare('SELECT id, cost_usd, turns, stop_reason, pr_url, merged FROM deploys ORDER BY ended_at').all()
  db.close()
  log('skill fires:', JSON.stringify(fires))
  log('deploys:', JSON.stringify(rows))
  const toolFires = fires.filter((f) => f.skill === skill && f.source === 'tool')
  check(toolFires.length === 1 && toolFires[0].deploy_id === fired, `only the first deploy (${fired}) fired ${skill} through the Skill tool`)
  const cost = rows.reduce((sum, r) => sum + (r.cost_usd ?? 0), 0)
  log(`cost $${cost.toFixed(4)} over ${rows.length} deploys`)
  writeFileSync(join(args.out, 'events.jsonl'), (await events()).map((e) => JSON.stringify(e)).join('\n') + '\n')
  writeFileSync(join(args.out, 'summary.json'), JSON.stringify({ fired, quiet, deploys, rate, fires, rows, cost, failures }, null, 2))
  await app.close()
  log(failures.length === 0 ? 'ALL PASS' : `${failures.length} FAILED`)
  process.exit(failures.length === 0 ? 0 : 1)
}

if (args.check === 'quit') {
  // A native dialog takes no clicks from here, so main's showMessageBox answers `__answer` and records each ask.
  const answering = (electronApp) =>
    electronApp.evaluate(({ dialog }) => {
      globalThis.__asks = []
      globalThis.__answer = 0
      dialog.showMessageBox = async (...a) => {
        const { message, detail, buttons } = a.at(-1)
        globalThis.__asks.push({ message, detail, buttons })
        return { response: globalThis.__answer, checkboxChecked: false }
      }
    })
  const asks = (electronApp) => electronApp.evaluate(() => globalThis.__asks)
  const exits = (electronApp) => {
    const exited = new Promise((resolve) => electronApp.process().once('exit', () => resolve(true)))
    return (ms) => Promise.race([exited, new Promise((resolve) => setTimeout(() => resolve(false), ms))])
  }
  const closeWindow = (electronApp) => electronApp.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].close())
  const quit = (electronApp) => electronApp.evaluate(({ app }) => app.quit())

  await answering(app)
  const exited = exits(app)
  const id = await deploy('killed-haiku', 'Do not use any tools. Write a 1500 word essay about rivers, directly in your reply.')
  const workspace = page.locator(`[data-workspace="${id}"]`)
  await workspace.waitFor({ timeout: 60_000 })
  const deadline = Date.now() + Number(args['turn-timeout']) * 1000
  const writing = () => page.locator('.row-assistant').last().textContent().then((t) => (t ?? '').length > 100, () => false)
  while (Date.now() < deadline && !((await workspace.getAttribute('data-state')) === 'running' && (await writing()))) await page.waitForTimeout(200)
  check((await workspace.getAttribute('data-state')) === 'running', `the workspace is running before the quit (${await workspace.getAttribute('data-state')})`)

  await closeWindow(app)
  await page.waitForTimeout(1000)
  let asked = await asks(app)
  log('close asked', JSON.stringify(asked))
  check(asked.length === 1 && asked[0].message === 'A workspace is still running', 'closing the window asks once')
  check(asked[0]?.detail.includes(`Killed haiku on loadout/${id}`), `the ask names the class and branch: "${asked[0]?.detail}"`)
  check(!(await exited(0)) && !page.isClosed() && (await workspace.getAttribute('data-state')) === 'running', 'Keep running leaves the window open and the turn running')

  await quit(app)
  await page.waitForTimeout(1000)
  asked = await asks(app)
  check(asked.length === 2 && !(await exited(0)) && (await workspace.getAttribute('data-state')) === 'running', 'quitting the app asks again, and Keep running keeps it')

  const children = await app.evaluate(() => globalThis.__children.map((c) => c.child.pid))
  await app.evaluate(() => (globalThis.__answer = 1))
  await quit(app)
  check(await exited(15_000), 'Quit anyway exits the app')
  const alive = (pid) => {
    try {
      process.kill(pid, 0)
      return true
    } catch {
      return false
    }
  }
  // A child may take a moment to exit after the app does.
  const quitAt = Date.now()
  while (Date.now() - quitAt < 5000 && children.some(alive)) await new Promise((resolve) => setTimeout(resolve, 100))
  check(children.length > 0 && !children.some(alive), `every process the app spawned (${children.join(', ')}) exited, ${Date.now() - quitAt} ms after the app`)

  const again = await electron.launch(
    args.exe === undefined
      ? { args: [new URL('..', import.meta.url).pathname, `--root=${args.root}`, userData] }
      : { executablePath: args.exe, args: [`--root=${args.root}`, userData] },
  )
  await again.firstWindow()
  // The ask would answer Keep running, so an exit shows nothing asked.
  await answering(again)
  const againExited = exits(again)
  await closeWindow(again)
  check(await againExited(15_000), 'relaunched with nothing running, closing the window exits without asking')
  log(failures.length === 0 ? 'ALL PASS' : `${failures.length} FAILED`)
  process.exit(failures.length === 0 ? 0 : 1)
}

if (args.check === 'killed') {
  const stateOf = (id) => page.locator(`[data-workspace="${id}"]`).getAttribute('data-state')
  const essay = 'Do not use any tools. Write a 1500 word essay about rivers, directly in your reply.'
  const write = 'Use the Write tool to create notes.md containing one line about rivers. Then reply with just: done'
  const cases = [
    { name: 'stop mid-reply', classId: 'killed-haiku', briefing: essay, ready: () => page.locator('.row-assistant').last().textContent().then((t) => (t ?? '').length > 200, () => false), stop: true },
    { name: 'stop while asking', classId: 'killed-haiku', briefing: write, ready: () => page.locator('.ask button.allow').count().then((n) => n > 0), stop: true },
    { name: 'time limit mid-reply', classId: 'timed-haiku', briefing: essay, ready: async () => false, stop: false },
    // Stop as soon as the turn's init arrives, before Claude starts to answer: the request the stop cuts is unpriced.
    { name: 'stop before the reply', classId: 'killed-haiku', briefing: essay, ready: (id) => app.evaluate((_, id) => globalThis.__messages.some((m) => m.cwd?.endsWith(`/loadout/${id}`) && m.subtype === 'init'), id), stop: true, early: true },
  ]
  const outcomes = []
  for (const c of cases) {
    const id = await deploy(c.classId, c.briefing)
    await page.locator(`[data-workspace="${id}"]`).waitFor({ timeout: 60_000 })
    const deadline = Date.now() + Number(args['turn-timeout']) * 1000
    let stoppedAt = null
    while (Date.now() < deadline && !['idle', 'stopped'].includes(await stateOf(id))) {
      if (c.stop && stoppedAt === null && (await c.ready(id))) {
        stoppedAt = Date.now()
        await page.click('.composer-foot .stop')
        log(c.name, ': pressed Stop')
      }
      await page.waitForTimeout(100)
    }
    const state = await stateOf(id)
    await page.waitForTimeout(1500)
    const messages = (await app.evaluate(() => globalThis.__messages)).filter((m) => m.cwd?.endsWith(`/loadout/${id}`))
    const after = stoppedAt === null ? messages.filter((m) => m.type === 'result' || m.terminal !== null) : messages.filter((m) => m.t >= stoppedAt)
    const { DatabaseSync } = await import('node:sqlite')
    const db = new DatabaseSync(join(args.root, 'loadout.db'), { readOnly: true })
    const row = db.prepare('SELECT cost_usd, turns, stop_reason, unpriced_stops FROM deploys WHERE id = ?').get(id)
    db.close()
    const meter = (await page.locator('[data-meter="cost"] .eq-meter-value').textContent()).trim()
    const ammo = (await events()).filter((e) => e.event._tag === 'ammo-updated').map((e) => e.event).at(-1)
    const total = (await page.locator('.eq-total').textContent()).trim()
    log(c.name, ': state', state, '| store', JSON.stringify(row), '| meter', meter, '|', total, '| ammo', JSON.stringify(ammo))
    log(c.name, ': SDK messages after the stop', JSON.stringify(after.map((m) => ({ ms: m.t - (stoppedAt ?? m.t), type: m.type, subtype: m.subtype, total: m.total, terminal: m.terminal }))))
    check(state === 'stopped' && (row.stop_reason === (c.stop ? 'interrupted' : 'time')), `${c.name}: stopped with ${row.stop_reason}`)
    const priced = row.cost_usd > 0 && row.unpriced_stops === 0
    if (c.early && !priced) {
      // The SDK priced the cut request at nothing. The record must say so, not show a silent zero.
      check(row.unpriced_stops === 1 && total.startsWith('Total ≥'), `${c.name}: the store counts the unpriced stop (${row.unpriced_stops}) and the panel's total reads "${total}"`)
    } else {
      check(priced, `${c.name}: the deploy's stored cost is above zero ($${row.cost_usd}), with no unpriced stop`)
      check(ammo !== undefined && ammo.costUsd > 0 && meter.startsWith('$') && meter !== '$0.00', `${c.name}: the cost meter shows it (${meter}, $${ammo?.costUsd})`)
    }
    outcomes.push({ ...c, ready: undefined, id, state, row, meter, total, ammo, after })
  }
  writeFileSync(join(args.out, 'events.jsonl'), (await events()).map((e) => JSON.stringify(e)).join('\n') + '\n')
  writeFileSync(join(args.out, 'summary.json'), JSON.stringify({ outcomes, failures }, null, 2))
  await page.screenshot({ path: join(args.out, 'app.png') })
  await app.close()
  log(`cost $${outcomes.reduce((s, o) => s + (o.row.cost_usd ?? 0), 0).toFixed(4)}`)
  log(failures.length === 0 ? 'ALL PASS' : `${failures.length} FAILED`)
  process.exit(failures.length === 0 ? 0 : 1)
}

if (args.check === 'continue') {
  const codeword = 'OSPREY'
  const stateOf = (id) => page.locator(`[data-workspace="${id}"]`).getAttribute('data-state')
  const id = await deploy(continueClass.id, `Remember the codeword ${codeword}. Reply with just: ok`)
  await page.locator(`[data-workspace="${id}"]`).waitFor({ timeout: 60_000 })
  const deadline = Date.now() + Number(args['turn-timeout']) * 1000
  while (Date.now() < deadline && (await stateOf(id)) !== 'stopped') await page.waitForTimeout(300)
  check((await stateOf(id)) === 'stopped', `the first process stopped (${await stateOf(id)})`)
  await page.locator('.stop-row').first().waitFor({ timeout: 10_000 })
  const firstRows = await page.locator('.chat [data-row]').evaluateAll((els) => els.map((el) => el.dataset.row))
  const input = page.locator('.composer-input')
  const hint = await input.getAttribute('placeholder')
  check(!(await input.isDisabled()), 'the composer takes a send on the stopped workspace')
  check(hint === 'Stopped at the dollar limit. Send to continue with a fresh allowance', `the composer says so: "${hint}"`)
  await page.screenshot({ path: join(args.out, 'stopped.png') })

  await input.click()
  await page.keyboard.type('What was the codeword in my first message? Reply with the one word only.')
  await press('Enter')
  const second = Date.now()
  // The new process may finish under its allowance and go idle, or spend it and stop again.
  const ended = async () => (await events()).some((e) => e.t > second && e.event._tag === 'state-changed' && ['idle', 'stopped'].includes(e.event.state))
  while (Date.now() < deadline && !(await ended())) await page.waitForTimeout(300)
  log('second turn ended:', await stateOf(id))
  const rows = await page.locator('.chat [data-row]').evaluateAll((els) => els.map((el) => el.dataset.row))
  check(JSON.stringify(rows.slice(0, firstRows.length)) === JSON.stringify(firstRows) && rows.length > firstRows.length, `the first turn's ${firstRows.length} rows stay on screen above the second's ${rows.length - firstRows.length}`)
  const reply = (await page.locator('.row-assistant').last().textContent().catch(() => '')) ?? ''
  log('reply:', JSON.stringify(reply))
  check(reply.toUpperCase().includes(codeword), `the continued session answers from the first turn: "${reply.trim()}"`)

  const recorded = await events()
  const ammo = recorded.filter((e) => e.event._tag === 'ammo-updated').map((e) => e.event)
  log('ammo events:', JSON.stringify(ammo.map((a) => [a.costUsd, a.totalCostUsd])))
  // A process opens with a zero allowance, so the events split into one run per process.
  const perProcess = []
  for (const a of ammo) {
    if (a.costUsd === 0 && a.turns === 0 && a.elapsedMs === 0) perProcess.push({ spent: 0, total: a.totalCostUsd })
    else Object.assign(perProcess.at(-1), { spent: a.costUsd, total: a.totalCostUsd })
  }
  log('per process:', JSON.stringify(perProcess))
  check(perProcess.length === 2 && perProcess.every((p) => p.spent > 0), `two processes, each spending from its own allowance: ${perProcess.map((p) => `$${p.spent.toFixed(5)}`).join(', ')}`)
  const meter = await page.locator('[data-meter="cost"] .eq-meter-value').textContent()
  const total = Number(await page.locator('.eq-total').getAttribute('data-total'))
  log('panel:', meter, '|', await page.locator('.eq-total').textContent())

  const { DatabaseSync } = await import('node:sqlite')
  const db = new DatabaseSync(join(args.root, 'loadout.db'), { readOnly: true })
  const row = db.prepare('SELECT cost_usd, turns, stop_reason FROM deploys WHERE id = ?').get(id)
  db.close()
  const sum = perProcess.reduce((s, p) => s + p.spent, 0)
  const results = (await app.evaluate(() => globalThis.__results)).filter((r) => r.cwd?.endsWith(`/loadout/${id}`))
  log('SDK results:', JSON.stringify(results.map((r) => ({ subtype: r.subtype, total: r.total, since: Object.values(r.since ?? {}).reduce((s, u) => s + u.costUSD, 0) }))))
  log('store:', JSON.stringify(row))
  check(Math.abs(row.cost_usd - sum) < 1e-9 && Math.abs(total - sum) < 1e-9, `the store's cost $${row.cost_usd} is the sum of both processes' spend $${sum}, and the panel's total shows it`)
  await page.screenshot({ path: join(args.out, 'app.png') })
  writeFileSync(join(args.out, 'events.jsonl'), recorded.map((e) => JSON.stringify(e)).join('\n') + '\n')
  writeFileSync(join(args.out, 'summary.json'), JSON.stringify({ id, firstRows, rows, reply, perProcess, row, results, meter, failures }, null, 2))
  await app.close()
  log(failures.length === 0 ? 'ALL PASS' : `${failures.length} FAILED`)
  log(`cost $${row.cost_usd.toFixed(4)}`)
  process.exit(failures.length === 0 ? 0 : 1)
}

if (args.check === 'gunsmith') {
  const notice = () => page.locator('.gs-notice').textContent().catch(() => '')
  const slots = () => page.locator('.gs-slots .slot.filled').evaluateAll((els) => els.map((el) => el.dataset.skill))
  const copyId = `${sweepClass.id}-2`
  const selectedIn = (id) => page.locator(`.mw2[data-screen="classes"] .mw2-row.focused[data-row="class-${id}"]`).waitFor({ timeout: 10_000 })

  await openClasses(sweepClass.id)
  await press('r')
  await page.locator(`.gunsmith[data-class="${sweepClass.id}"] .gs-skill`).first().waitFor({ timeout: 60_000 })
  check((await page.locator('.gs-mount').textContent()) === 'MOUNT 05' && (await slots()).length === 4, 'R opens Bug sweep in the gunsmith at mount 05, after its four mounts')
  const listed = await page.locator('.gs-skill').evaluateAll((els) => els.map((el) => el.dataset.skill))
  const simplifyTag = await page.locator('.gs-skill[data-skill="simplify"] .gs-skill-side').textContent()
  log(`list: ${await page.locator('.gs-count').innerText()}`)

  await press('Escape')
  await selectedIn(sweepClass.id)
  await press('o')
  await press('Enter')
  await selectedIn(copyId)
  await press('r')
  await page.locator(`.gunsmith[data-class="${copyId}"] .gs-skill`).first().waitFor({ timeout: 10_000 })
  check(true, 'O then Return duplicates Bug sweep as Bug sweep 2, and R opens the copy')

  const fifth = 'dataviz'
  check(listed.includes(fifth) && simplifyTag === '✓ MOUNT 03', `${fifth} is listed, and simplify, already mounted, reads "${simplifyTag}"`)
  for (let i = 0; i < 60 && (await page.locator('.gs-skill.selected').getAttribute('data-skill')) !== fifth; i++) await press('ArrowDown')
  await press('Enter')
  check((await page.locator('.gs-slots [data-mount="5"]').getAttribute('data-skill')) === fifth, 'Return mounts dataviz on mount 05')

  // Return wrote it, through main's parse, with no Command S.
  for (let i = 0; i < 50 && !(await notice()).startsWith('Saved'); i++) await page.waitForTimeout(100)
  check((await notice()) === 'Saved Bug sweep 2.', `Return saves: "${await notice()}"`)
  const file = join(args.root, 'classes', `${copyId}.json`)
  const shownMounts = await slots()
  const saved = JSON.parse(readFileSync(file, 'utf8'))
  log('class file:', JSON.stringify(saved.primary), saved.source)
  check(saved.source === 'user' && JSON.stringify(saved.primary.attachments) === JSON.stringify(shownMounts), `the class file matches the screen: ${JSON.stringify(shownMounts)}`)
  await page.screenshot({ path: join(args.out, 'gunsmith.png') })

  // A class that breaks a parse rule is refused by main and never written.
  const rejected = await page.evaluate(
    (c) => window.loadout.invoke({ _tag: 'classes.save', loadout: c }),
    { ...saved, id: 'never-written', name: 'Never written', primary: { ...saved.primary, attachments: ['no-such-skill'] } },
  )
  check(rejected.ok === false && rejected.error._tag === 'refused' && !existsSync(join(args.root, 'classes', 'never-written.json')), `main refuses an unparseable class: ${JSON.stringify(rejected.error)}`)

  await press('Escape')
  await selectedIn(copyId)
  check(true, 'Escape returns to Create a Class with Bug sweep 2 selected')
  // The lead to Haiku, so the deploy is cheap: the lead model picker, and R back into the gunsmith on it.
  await openPicker('primary')
  check((await pickOption('haiku')) === 'haiku', 'the lead model picker focuses Haiku')
  await press('r')
  await page.locator(`.gunsmith[data-class="${copyId}"]`).waitFor({ timeout: 10_000 })
  const leadShown = await lead()
  const relisted = JSON.parse(readFileSync(file, 'utf8')).primary
  check(leadShown.startsWith('HAIKU ·') && relisted.model === 'haiku' && JSON.stringify(relisted.attachments) === JSON.stringify(shownMounts), `R equips Haiku and the gunsmith reads "${leadShown}" with the mounts kept`)
  await press('Escape')
  await selectedIn(copyId)
  await readyDeploy(copyId, briefing)
}

if (args.check === 'loadouts') {
  await readyDeploy('broken', briefing)
  check((await rows())[0] === 'class-broken' && (await page.locator('.mw2-row.focused.broken').getAttribute('data-row')) === 'class-broken', 'the picker lists the broken class first, marked broken, and the arrows reach it')
  await press('Meta+Enter')
  const refusal = await noticeBecomes('Skill no-such-skill is not in the catalog')
  await page.waitForTimeout(1000)
  check(refusal === 'Skill no-such-skill is not in the catalog', `Command Return on it names the rule: "${refusal}"`)
  check((await screen()) === 'menu-deploy' && (await events()).length === 0, 'and deploys nothing')

  await focusRow('class-feature')
  check(
    (await page.locator('.mw2-summary').getAttribute('data-class')) === 'feature' && (await page.locator('.mw2-row.focused.broken').count()) === 0,
    'the arrows reach Feature, unbroken, and the summary shows it',
  )
  await page.screenshot({ path: join(args.out, 'deploy.png') })
} else if (args.check === 'streak') {
  await readyDeploy('bug-hunt', briefing)
}

const slashBriefing = '/show-me what a monad is, in two sentences'
if (args.check === 'slash') {
  const tabTexts = () => page.locator('.gs-tab').allTextContents()
  const active = () => page.locator('.gs-tab.active').textContent()
  const listed = () => page.locator('.gs-skill').evaluateAll((els) => els.map((el) => el.dataset.skill))
  await openClasses(slashClass.id)
  await press('r')
  await page.locator('.gunsmith .gs-skill').first().waitFor({ timeout: 60_000 })
  const all = await listed()
  const tabNames = await tabTexts()
  log('tabs:', tabNames.join(' | '), `· ${all.length} listed: ${all.join(', ')}`)
  check((await active()) === `ALL ${all.length}`, `the gunsmith opens on ALL with its count: "${await active()}"`)
  check(['QUALITY', 'DESIGN', 'FILES'].every((t) => tabNames.includes(t)), 'the tabs name the categories')
  check(!all.includes('show-me') && !all.some((n) => n.startsWith('pstack:')), 'no user-only or operator skill is listed')
  const pdfTag = await page.locator('.gs-skill[data-skill="pdf"] .gs-skill-tag').textContent().catch(() => null)
  check(pdfTag === 'FILES', `a free row carries its category: pdf reads "${pdfTag}"`)
  await press('e')
  const quality = await listed()
  check((await active()) === `QUALITY ${quality.length}` && quality.length > 0, `E shows QUALITY: ${quality.join(', ')}`)
  check(quality.every((n) => ['code-review', 'security-review', 'simplify', 'pr-review-loop'].includes(n)), 'and only quality skills')
  await page.screenshot({ path: join(args.out, 'gunsmith-tabs.png') })
  await press('q')
  check((await active()) === `ALL ${all.length}`, 'Q goes back to ALL')

  await press('Escape')
  await page.locator(`.mw2[data-screen="classes"] .mw2-row.focused[data-row="class-${slashClass.id}"]`).waitFor({ timeout: 10_000 })
  await mainMenu()
  await chooseRepo()
  await focusRow('briefing')
  await press('Enter')
  await page.locator('textarea[name="briefing"]').waitFor({ timeout: 5_000 })
  check((await page.locator('[data-briefing] .mw2-label').textContent()) === 'MISSION BRIEFING', 'the briefing reads MISSION BRIEFING')
  await page.keyboard.type('/show')
  const menu = await page.locator('.slash-name').allTextContents()
  log('slash menu for /show:', menu.join(' '))
  check(menu.includes('/show-me'), '/show offers show-me')
  const menuBackground = await page.locator('.slash').evaluate((el) => getComputedStyle(el).backgroundColor)
  check(menuBackground.startsWith('rgb('), `the menu is opaque over the screen: ${menuBackground}`)
  for (let i = 0; i < 6 && (await page.locator('.slash-row.picked .slash-name').textContent()) !== '/show-me'; i++) await press('ArrowDown')
  await press('Tab')
  const completedText = await page.locator('textarea[name=briefing]').inputValue()
  check(completedText === '/show-me ' && (await page.locator('.slash').count()) === 0, `Tab completes the command and closes the menu: "${completedText}"`)
  check((await page.evaluate(() => document.activeElement?.getAttribute('name'))) === 'briefing', 'and the caret stays in the briefing')
  await page.keyboard.type(slashBriefing.slice('/show-me '.length))
  await page.screenshot({ path: join(args.out, 'briefing.png') })
  await press('Escape')
  await pickClass(slashClass.id)
}

const id = await nextWorkspace()
const deployedAt = Date.now()
await press('Meta+Enter')
const firstRow = page.locator('.chat [data-row]').first()
await firstRow.waitFor({ timeout: 5_000 })
const shown = { ms: Date.now() - deployedAt, id: await firstRow.getAttribute('data-row'), text: (await firstRow.locator('.prose').textContent()).trim() }
log('deployed', id, `chat shown after ${shown.ms} ms (driver clock) with row ${shown.id}`)
const workspace = page.locator(`[data-workspace="${id}"]`)
const state = () => workspace.getAttribute('data-state')

if (args.check === 'gunsmith') {
  const deadline = Date.now() + Number(args['turn-timeout']) * 1000
  await workspace.waitFor({ timeout: 60_000 })
  while (Date.now() < deadline && !['idle', 'stopped'].includes(await state())) await page.waitForTimeout(500)
  log('turn ended:', await state())
  const inits = (await app.evaluate(() => globalThis.__inits)).filter((i) => i.cwd.endsWith(`/loadout/${id}`))
  check(inits.length > 0 && inits.every((i) => /haiku/.test(i.model)), `the session runs the saved model: ${inits.map((i) => i.model).join(', ')}`)
  const cwd = inits[0]?.cwd
  const usage = await contextUsage(cwd)
  const listing = (usage.response?.skills?.skillFrontmatter ?? []).map((s) => s.name)
  const saved = JSON.parse(readFileSync(join(args.root, 'classes', `${sweepClass.id}-2.json`), 'utf8'))
  log(`session skill listing: ${listing.length} listed: ${listing.join(', ')}`)
  check(
    listing.length === 5 && JSON.stringify([...listing].sort()) === JSON.stringify([...saved.primary.attachments].sort()),
    `the session lists exactly the class file's five skills`,
  )
  const recorded = await events()
  const cost = recorded.filter((e) => e.event._tag === 'ammo-updated').at(-1)?.event.costUsd ?? 0
  log(`cost $${cost.toFixed(4)}`)
  writeFileSync(join(args.out, 'events.jsonl'), recorded.map((e) => JSON.stringify(e)).join('\n') + '\n')
  await page.screenshot({ path: join(args.out, 'app.png') })
  writeFileSync(join(args.out, 'summary.json'), JSON.stringify({ id, shown, inits, listing, saved, cost, failures }, null, 2))
} else if (args.check === 'loadouts') {
  check(shown.text === briefing, `the chat opened with the briefing as its first row: "${shown.text}"`)
  const deadline = Date.now() + Number(args['turn-timeout']) * 1000
  await workspace.waitFor({ timeout: 60_000 })
  while (Date.now() < deadline && !['idle', 'stopped'].includes(await state())) await page.waitForTimeout(500)
  log('turn ended:', await state())
  const recorded = await events()
  const users = recorded.filter((e) => e.event._tag === 'row-appended' && e.event.row._tag === 'user')
  const rowIds = await page.locator('.chat [data-row]').evaluateAll((els) => els.map((el) => el.dataset.row))
  check(users.length === 1 && users[0].event.row.text.endsWith(briefing), `main sent the briefing: "${users[0]?.event.row.text}"`)
  check(rowIds[0] === users[0]?.event.row.id && !rowIds.includes('briefing:sent'), `main's row took the first place (${rowIds.join(' ')})`)
  check((await firstRow.locator('.prose').textContent()).trim() === briefing, 'the first row still reads as the briefing')
  const inits = (await app.evaluate(() => globalThis.__inits)).filter((i) => i.cwd.endsWith(`/loadout/${id}`))
  log('init messages in the worktree:', JSON.stringify(inits.map((i) => ({ model: i.model, skills: i.skills?.length }))))
  check(inits.length > 0 && inits.every((i) => /opus/.test(i.model)), `the session's init reports Feature's model, opus: ${inits.map((i) => i.model).join(', ')}`)
  const reply = await page.locator('.row-assistant').last().textContent().catch(() => '')
  log('reply:', JSON.stringify(reply))

  await press('Meta+n')
  check(await page.locator('.mw2[data-screen="menu-top"]').waitFor({ timeout: 5_000 }).then(() => true, () => false), 'Command N opens the main menu from the chat')
  await press('Escape')
  await page.locator('.chat [data-row]').first().waitFor({ timeout: 5_000 })
  check((await page.locator('.chat-title').textContent()) === id, 'Escape returns to the workspace')
  const cost = recorded.filter((e) => e.event._tag === 'ammo-updated').at(-1)?.event.costUsd ?? 0
  log(`cost $${cost.toFixed(4)}`)
  writeFileSync(join(args.out, 'events.jsonl'), recorded.map((e) => JSON.stringify(e)).join('\n') + '\n')
  await page.screenshot({ path: join(args.out, 'app.png') })
  writeFileSync(join(args.out, 'summary.json'), JSON.stringify({ id, shown, inits, cost, failures }, null, 2))
} else if (args.check === 'slash') {
  await workspace.waitFor({ timeout: 60_000 })
  const deadline = Date.now() + Number(args['turn-timeout']) * 1000
  const results = async () => (await app.evaluate(() => globalThis.__results)).filter((r) => r.cwd?.endsWith(`/loadout/${id}`))
  while (Date.now() < deadline && ((await results()).length < 2 || !['idle', 'stopped'].includes(await state()))) await page.waitForTimeout(500)
  log('turns ended:', await state(), JSON.stringify((await results()).map((r) => r.subtype)))
  const recorded = await events()
  const users = recorded.filter((e) => e.event._tag === 'row-appended' && e.event.row._tag === 'user').map((e) => e.event.row.text)
  log('user messages main sent:', JSON.stringify(users))
  check(users.length === 2 && users[0].startsWith('/pstack:poteto-mode ') && users[1] === slashBriefing, 'the operator goes alone first, then the briefing as typed')
  const shownUsers = await page.locator('.row-user').evaluateAll((els) => els.map((el) => [el.querySelector('.label')?.textContent, el.querySelector('.prose')?.textContent]))
  check(shownUsers.length === 1 && shownUsers[0][0] === 'You · Mission Briefing' && shownUsers[0][1] === slashBriefing, `the chat hides the operator's message and shows the briefing: ${JSON.stringify(shownUsers)}`)
  const cwd = (await app.evaluate(() => globalThis.__inits)).find((i) => i.cwd.endsWith(`/loadout/${id}`))?.cwd
  const dir = join(process.env.HOME, '.claude', 'projects', cwd.replace(/[/.]/g, '-'))
  const transcript = readdirSync(dir).filter((f) => f.endsWith('.jsonl')).map((f) => readFileSync(join(dir, f), 'utf8')).join('\n')
  check(transcript.includes('<command-name>/show-me</command-name>') && transcript.includes('/skills/show-me'), 'Claude Code expanded show-me in the session')
  const reply = await page.locator('.row-assistant').last().textContent().catch(() => '')
  log('reply:', JSON.stringify(reply))
  // The list is read every 1.5 s, so a missed or late hitmarker would land within this wait.
  await page.waitForTimeout(3000)
  const sounds = await plays()
  const idleAt = recorded.filter((e) => e.event._tag === 'state-changed' && e.event.state === 'idle').map((e) => e.t)
  log('sounds played:', JSON.stringify(sounds), 'idle at:', JSON.stringify(idleAt.map((t) => t - deployedAt)))
  check(
    sounds.length === 1 && /hitmarker-[^/]+\.mp3$/.test(sounds[0].src) && sounds[0].outcome === 'played' && sounds[0].t >= idleAt.at(-1),
    'one hitmarker plays when the briefing\'s turn ends, and none for the operator-only turn before it',
  )
  const cost = recorded.filter((e) => e.event._tag === 'ammo-updated').at(-1)?.event.costUsd ?? 0
  log(`cost $${cost.toFixed(4)}`)
  writeFileSync(join(args.out, 'events.jsonl'), recorded.map((e) => JSON.stringify(e)).join('\n') + '\n')
  await page.screenshot({ path: join(args.out, 'app.png') })
  writeFileSync(join(args.out, 'summary.json'), JSON.stringify({ id, shown, users, shownUsers, cost, failures }, null, 2))
} else {
  // The first prompt: nothing moves until it is answered.
  const ask = page.locator('.ask:has(button.allow)').first()
  await ask.waitFor({ timeout: Number(args['turn-timeout']) * 1000 })
  const worktree = execFileSync('git', ['-C', args.repo, 'worktree', 'list', '--porcelain'], { encoding: 'utf8' })
    .split('\n')
    .filter((l) => l.startsWith('worktree ') && l.endsWith(`/loadout/${id}`))[0]
    .slice('worktree '.length)
  const shortstat = () => execFileSync('git', ['diff', '--shortstat'], { cwd: worktree, encoding: 'utf8' }).trim()
  const asked = { rows: await page.locator('[data-row]').count(), diff: shortstat(), events: (await events()).length }
  log('asked:', await ask.locator('.label').first().textContent(), '|', await ask.locator('.ask-detail').textContent())
  await page.waitForTimeout(10_000)
  const held = { rows: await page.locator('[data-row]').count(), diff: shortstat(), events: (await events()).length, state: await state() }
  check(held.state === 'needs-you', `sidebar shows needs-you while the prompt waits (${held.state})`)
  check(held.rows === asked.rows && held.diff === asked.diff && held.events === asked.events, `no rows, events, or edits for 10 s while waiting (${asked.events} -> ${held.events} events)`)

  // The sidebar's diff beside git's, while Claude's edits are still uncommitted.
  const sidebarDiff = async () => (await workspace.locator('.diff').textContent()).trim()
  const asSidebar = (stat) => `+${Number(/(\d+) insertion/.exec(stat)?.[1] ?? 0)} −${Number(/(\d+) deletion/.exec(stat)?.[1] ?? 0)}`
  const samples = []

  // Allow this prompt and any later ones until the turn ends.
  const deadline = Date.now() + Number(args['turn-timeout']) * 1000
  let answered = 0
  while (Date.now() < deadline) {
    const stat = shortstat()
    if (stat !== '') samples.push({ git: stat, sidebar: await sidebarDiff() })
    const pending = page.locator('.ask button.allow')
    if ((await pending.count()) > 0) {
      await pending.first().click()
      answered++
      log('allowed prompt', answered)
    }
    const s = await state()
    if (s === 'idle' || s === 'stopped') break
    await page.waitForTimeout(500)
  }
  if ((await state()) !== 'idle' && (await state()) !== 'stopped') {
    log('turn still running at the deadline. Stopping it.')
    await page.click('.composer-foot .stop')
    await page.waitForFunction((wid) => ['idle', 'stopped'].includes(document.querySelector(`[data-workspace="${wid}"]`)?.dataset.state), id, { timeout: 60_000 })
  }
  log('turn ended:', await state())

  // Rows on screen are in the order main appended them.
  const recorded = await events()
  const appended = recorded.filter((e) => e.event._tag === 'row-appended').map((e) => e.event.row.id)
  const rowIds = await page.locator('[data-row]').evaluateAll((els) => els.map((el) => el.dataset.row))
  check(JSON.stringify(rowIds) === JSON.stringify([...new Set(appended)]), `${rowIds.length} rows on screen in stream order`)
  const kinds = recorded.filter((e) => e.event._tag === 'row-appended').map((e) => e.event.row._tag)
  log('row kinds:', kinds.join(' '))
  check(kinds.includes('permission') && kinds.filter((k) => k === 'tool').length >= 2, 'the turn made several tool calls and asked permission')

  // The sidebar's diff is git's. The list is read every 1.5 s, so a sample taken just after an edit can lag one read.
  const matched = samples.filter((x) => x.sidebar === asSidebar(x.git))
  log(`while running: ${matched.length} of ${samples.length} samples with uncommitted edits matched git`)
  await page.waitForTimeout(2000)
  const after = { git: shortstat(), sidebar: await sidebarDiff() }
  check(after.sidebar === asSidebar(after.git), `after the turn, sidebar "${after.sidebar}" matches git diff --shortstat "${after.git}"`)
  // Poteto mode may commit its work, which leaves git diff empty. An uncommitted edit makes the comparison non-trivial.
  appendFileSync(join(worktree, 'README.md'), 'one\ntwo\nthree\n')
  await page.waitForTimeout(2500)
  const edited = { git: shortstat(), sidebar: await sidebarDiff() }
  check(edited.git !== '' && edited.sidebar === asSidebar(edited.git), `after an edit, sidebar "${edited.sidebar}" matches git diff --shortstat "${edited.git}"`)
  execFileSync('git', ['checkout', 'README.md'], { cwd: worktree })

  const cost = recorded.filter((e) => e.event._tag === 'ammo-updated').at(-1)?.event.costUsd ?? 0
  log(`cost $${cost.toFixed(4)}`)
  writeFileSync(join(args.out, 'events.jsonl'), recorded.map((e) => JSON.stringify(e)).join('\n') + '\n')
  await page.screenshot({ path: join(args.out, 'app.png') })
  writeFileSync(join(args.out, 'summary.json'), JSON.stringify({ id, worktree, samples, after, edited, cost, answered, failures }, null, 2))
}

await app.close()
log(failures.length === 0 ? 'ALL PASS' : `${failures.length} FAILED`)
process.exit(failures.length === 0 ? 0 : 1)
