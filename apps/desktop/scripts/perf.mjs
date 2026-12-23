// Frame time in the renderer while a long reply streams. PR3's gate: no frame over 32 ms.
//
// Live, against the real app and a real session (costs one reply):
//   node scripts/perf.mjs live --root <root with an idle workspace> --out <dir> [--exe <packaged binary>]
// Replay, the same renderer fed the recorded stream at its recorded pace (costs nothing):
//   node scripts/perf.mjs replay --out <dir from a live run>
//
// Frames are requestAnimationFrame timestamps in the renderer, taken from the first streamed text to the last.
// Long animation frame entries name what the slow frames were made of. Each run writes <out>/frames-<n>.json.
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { parseArgs } from 'node:util'
import { _electron as electron } from 'playwright-core'
import { menus } from './menus.mjs'

const { values: args, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    root: { type: 'string' },
    out: { type: 'string' },
    exe: { type: 'string' },
    run: { type: 'string', default: '1' },
    // Traces and profiles the renderer. Tracing slows it, so a profiled run's frame numbers are not the result.
    profile: { type: 'boolean', default: false },
    prompt: {
      type: 'string',
      default:
        'Answer in this chat with no tools and no subagents. Write a 2,300-word plain explanation of how timezones break daily streaks in apps like this one, with headings, bullet lists, and three short JavaScript code blocks.',
    },
  },
})
const mode = positionals[0]
const here = new URL('..', import.meta.url).pathname

const app =
  mode === 'replay'
    ? await electron.launch({ args: [join(here, 'scripts/replay-main.mjs'), `--events=${join(args.out, 'events.jsonl')}`, `--item=${join(args.out, 'item.json')}`] })
    : await electron.launch(args.exe === undefined ? { args: [here, `--root=${args.root}`] } : { executablePath: args.exe, args: [`--root=${args.root}`] })
const page = await app.firstWindow()
await app.evaluate(({ BrowserWindow }) => {
  const window = BrowserWindow.getAllWindows()[0]
  window.show()
  window.focus()
  const send = window.webContents.send.bind(window.webContents)
  globalThis.__events = []
  window.webContents.send = (channel, ...rest) => {
    if (channel === 'event') globalThis.__events.push({ t: Date.now(), event: rest[1] })
    return send(channel, ...rest)
  }
})

// Frame clock and long-frame attribution, in the renderer.
await page.evaluate(() => {
  const w = window
  w.__frames = []
  w.__loaf = []
  const tick = (t) => {
    w.__frames.push(t)
    requestAnimationFrame(tick)
  }
  requestAnimationFrame(tick)
  new PerformanceObserver((list) => {
    for (const e of list.getEntries())
      w.__loaf.push({
        start: e.startTime,
        duration: e.duration,
        renderStart: e.renderStart,
        styleAndLayoutStart: e.styleAndLayoutStart,
        scripts: e.scripts.map((s) => ({ invoker: s.invoker, duration: s.duration, fn: s.sourceFunctionName, forcedStyleAndLayout: s.forcedStyleAndLayoutDuration })),
      })
  }).observe({ type: 'long-animation-frame', buffered: true })
})

// The stream window: text rows that grow. The renderer stamps nothing, so watch the DOM for the text's growth.
await page.evaluate(() => {
  const w = window
  w.__textChanges = []
  new MutationObserver(() => w.__textChanges.push(performance.now())).observe(document.body, { subtree: true, childList: true, characterData: true })
})

const workspace = page.locator('[data-workspace]').first()
await menus(page).leaveMainMenu()
await workspace.waitFor({ timeout: 30_000 })
const id = await workspace.getAttribute('data-workspace')
const state = () => page.locator(`[data-workspace="${id}"]`).getAttribute('data-state')
const cdp = args.profile ? await page.context().newCDPSession(page) : null
if (cdp !== null) {
  await cdp.send('Tracing.start', {
    transferMode: 'ReturnAsStream',
    traceConfig: { includedCategories: ['devtools.timeline', 'disabled-by-default-devtools.timeline', 'v8', 'blink', 'blink.user_timing'] },
  })
  await cdp.send('Profiler.enable')
  await cdp.send('Profiler.setSamplingInterval', { interval: 200 })
  await cdp.send('Profiler.start')
}
const clickAt = await page.evaluate(() => performance.now())
// A user-timing mark ties the renderer's clock to the trace's.
const clock = cdp === null ? null : await page.evaluate(() => performance.mark('loadout-clock').startTime)
await workspace.click()

// The renderer clock time the long prompt went out. A replay starts its stream at the click, so it shifts the
// recorded offset of the send by the click's time.
let sentAt
let sentWall
if (mode === 'replay') {
  sentAt = clickAt + JSON.parse(readFileSync(join(args.out, 'replay.json'), 'utf8')).sentOffsetMs
  await app.evaluate(async () => {
    while (!globalThis.__replayDone) await new Promise((r) => setTimeout(r, 100))
  })
} else {
  await page.waitForFunction((wid) => document.querySelector(`[data-workspace="${wid}"]`)?.dataset.state === 'idle', id, { timeout: 60_000 })
  await page.fill('.composer-input', args.prompt)
  sentAt = await page.evaluate(() => performance.now())
  sentWall = Date.now()
  await page.press('.composer-input', 'Enter')
  await page.waitForFunction((wid) => document.querySelector(`[data-workspace="${wid}"]`)?.dataset.state === 'running', id, { timeout: 30_000 })
  const deadline = Date.now() + 600_000
  while (Date.now() < deadline && (await state()) !== 'idle' && (await state()) !== 'stopped') await page.waitForTimeout(500)
}
await page.waitForTimeout(500)

/** The renderer's longest main-thread tasks and what they spent their time on, and the functions with the most self time. */
function attribute(trace, profile, clock, window) {
  const events = trace.traceEvents ?? trace
  const main = events.find((e) => e.name === 'thread_name' && e.args?.name === 'CrRendererMain')
  const mark = events.find((e) => e.name === 'loadout-clock').ts
  const [from, to] = [window.from, window.to].map((t) => mark + (t - clock) * 1000)
  const onMain = events.filter((e) => e.ph === 'X' && e.pid === main.pid && e.tid === main.tid && e.ts >= from && e.ts <= to)
  const tasks = onMain.filter((e) => e.name === 'RunTask').sort((a, b) => b.dur - a.dur).slice(0, 5)
  const buckets = { script: ['FunctionCall', 'EvaluateScript', 'RunMicrotasks', 'v8.callFunction'], style: ['UpdateLayoutTree'], layout: ['Layout'], paint: ['PrePaint', 'Paint', 'Layerize', 'Commit'], gc: ['MinorGC', 'MajorGC', 'V8.GC_SCAVENGER', 'V8.GC_MARK_COMPACTOR'] }
  const longest = tasks.map((t) => {
    const inside = onMain.filter((e) => e !== t && e.ts >= t.ts && e.ts + e.dur <= t.ts + t.dur)
    // Count each bucket's outermost events only, so nested ones do not double.
    const parts = Object.fromEntries(
      Object.entries(buckets).map(([bucket, names]) => {
        const hits = inside.filter((e) => names.includes(e.name))
        const outer = hits.filter((e) => !hits.some((o) => o !== e && o.ts <= e.ts && o.ts + o.dur >= e.ts + e.dur))
        return [bucket, +(outer.reduce((sum, e) => sum + e.dur, 0) / 1000).toFixed(1)]
      }),
    )
    return { ms: +(t.dur / 1000).toFixed(1), ...parts }
  })
  const self = new Map()
  const byId = new Map(profile.nodes.map((n) => [n.id, n]))
  let at = profile.startTime
  profile.samples.forEach((id, i) => {
    at += profile.timeDeltas[i] ?? 0
    if (at < from || at > to) return
    const n = byId.get(id)
    const name = `${n.callFrame.functionName || '(anonymous)'} ${n.callFrame.url.split('/').at(-1)}:${n.callFrame.lineNumber}`
    self.set(name, (self.get(name) ?? 0) + (profile.timeDeltas[i] ?? 0) / 1000)
  })
  const total = [...self.values()].reduce((a, b) => a + b, 0)
  const busy = [...self].filter(([k]) => !k.startsWith('(idle)') && !k.startsWith('(program)'))
  return {
    longestTasks: longest,
    profiledMs: +total.toFixed(0),
    topSelfTime: busy.sort((a, b) => b[1] - a[1]).slice(0, 12).map(([k, v]) => `${v.toFixed(0)} ms ${k}`),
  }
}

const recorded = await app.evaluate(() => globalThis.__events)
const result = await page.evaluate((after) => {
  const w = window
  const changes = w.__textChanges.filter((t) => after === undefined || t > after)
  // The reply streams from the first change after the send to the last.
  const from = changes[0]
  const to = changes.at(-1)
  const frames = w.__frames.filter((t) => t >= from && t <= to)
  const deltas = frames.slice(1).map((t, i) => t - frames[i])
  const loaf = w.__loaf.filter((e) => e.start + e.duration >= from && e.start <= to)
  const text = [...document.querySelectorAll('.row-assistant')].at(-1)?.textContent ?? ''
  return { from, to, frames: deltas.length, deltas, loaf, words: text.split(/\s+/).filter(Boolean).length }
}, sentAt)

if (cdp !== null) {
  const { profile } = await cdp.send('Profiler.stop')
  const done = new Promise((resolve) => cdp.once('Tracing.tracingComplete', resolve))
  await cdp.send('Tracing.end')
  const { stream } = await done
  let trace = ''
  for (let eof = false; !eof; ) {
    const chunk = await cdp.send('IO.read', { handle: stream })
    trace += chunk.base64Encoded ? Buffer.from(chunk.data, 'base64').toString() : chunk.data
    eof = chunk.eof
  }
  writeFileSync(join(args.out, `trace-${args.run}.json`), trace)
  console.log(JSON.stringify(attribute(JSON.parse(trace), profile, clock, result), null, 2))
}

const sorted = [...result.deltas].sort((a, b) => b - a)
const worst = sorted[0] ?? 0
const slow = result.loaf.sort((a, b) => b.duration - a.duration).slice(0, 5)
const makeup = (e) => {
  const script = e.scripts.reduce((s, x) => s + x.duration, 0)
  const style = e.renderStart > 0 ? e.start + e.duration - e.styleAndLayoutStart : 0
  return { duration: +e.duration.toFixed(1), script: +script.toFixed(1), styleAndLayout: +style.toFixed(1), invokers: e.scripts.map((s) => `${s.invoker} ${s.duration.toFixed(0)}ms`).join(', ') }
}
const textUpdates = recorded.filter((e) => e.event._tag === 'row-updated' && e.event.row._tag === 'assistant-text').length
const summary = {
  mode,
  run: Number(args.run),
  words: result.words,
  streamSeconds: +((result.to - result.from) / 1000).toFixed(1),
  textUpdates,
  frames: result.frames,
  worstFrameMs: +worst.toFixed(1),
  over32: result.deltas.filter((d) => d > 32).length,
  p99: +(sorted[Math.floor(sorted.length * 0.01)] ?? 0).toFixed(1),
  slowest: slow.map(makeup),
}
console.log(JSON.stringify(summary, null, 2))
writeFileSync(join(args.out, `frames-${mode}-${args.run}.json`), JSON.stringify({ ...summary, deltas: result.deltas }, null, 2))
if (mode === 'live') {
  writeFileSync(join(args.out, 'events.jsonl'), recorded.map((e) => JSON.stringify(e)).join('\n') + '\n')
  const list = await page.evaluate(() => window.loadout.invoke({ _tag: 'workspaces.list' }))
  writeFileSync(join(args.out, 'item.json'), JSON.stringify(list.value.find((w) => w.id === id)))
  writeFileSync(join(args.out, 'replay.json'), JSON.stringify({ sentOffsetMs: sentWall - recorded[0].t }))
  const cost = recorded.filter((e) => e.event._tag === 'ammo-updated').at(-1)?.event.costUsd
  console.log('session cost so far', cost)
}
await app.close()
process.exit(worst > 32 ? 1 : 0)
