// Asks the pinned Agent SDK, live on Haiku, how cost and limits behave when one session spans several processes.
//
//   node packages/engine/scripts/sdk-probe.mjs --scenario <name> --out <dir>
//
// Each scenario runs in a fresh scratch git repo under <out>, with no user or project settings, and writes every SDK
// message it saw, with its time, to <out>/<scenario>.jsonl. The facts it prints are what the engine relies on.
//
//   resume-cost   Two turns in process A, closed cleanly. Process B resumes and asks for a word from A's first turn.
//                 Prints each result's total_cost_usd and num_turns, so a reader sees whether B's total carries A's.
//   turn-limit    maxTurns 2. Two turns that each take two round trips in one process, then a third in a resumed one.
//                 Prints each result's subtype: whether the limit counts per turn, per process, or per session.
//   budget        A dollar limit about one round trip wide. Process C runs echo calls until the limit stops it. Process D
//                 resumes with the same limit and the same task. Prints the round trips each got before stopping.
//   kill          Process G streams a long reply and is killed with SIGKILL mid-stream. Process H resumes and answers
//                 one question. Prints whether H's first total carries G's spend.
//   interrupt     interrupt() mid-text on a process's first turn (I1) and on its second (I2), mid-tool (I3), and
//                 interrupt() followed at once by close() (I4). Prints what arrives after each interrupt, and whether a
//                 result carries the stopped turn's spend.
//   interrupt-ask interrupt() while a permission request waits (I5), as Loadout's needs-you state does.
import { query } from '@anthropic-ai/claude-agent-sdk'
import { execFileSync, spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { parseArgs } from 'node:util'

const { values: args } = parseArgs({ options: { scenario: { type: 'string' }, out: { type: 'string' } } })
if (args.scenario === undefined || args.out === undefined) throw new Error('--scenario and --out are required')
const cwd = join(args.out, `${args.scenario}-repo-${Date.now()}`)
mkdirSync(cwd, { recursive: true })
execFileSync('git', ['init', '-q'], { cwd })
writeFileSync(join(cwd, 'README.md'), 'scratch\n')
execFileSync('git', ['-c', 'user.name=probe', '-c', 'user.email=probe@example.invalid', 'commit', '-qam', 'init', '--allow-empty'], { cwd })
const log = join(args.out, `${args.scenario}.jsonl`)
writeFileSync(log, '')
const t0 = Date.now()
const say = (...parts) => console.log(`${((Date.now() - t0) / 1000).toFixed(1).padStart(6)} s `, ...parts)

/** One Claude Code process on Haiku. `push` sends a message; `result()` waits for the next result. */
function open(name, options) {
  const queue = []
  let wake = null
  let closed = false
  async function* prompt() {
    while (true) {
      while (queue.length > 0) yield { type: 'user', message: { role: 'user', content: queue.shift() }, parent_tool_use_id: null }
      if (closed) return
      await new Promise((r) => (wake = r))
    }
  }
  let child = null
  const session = query({
    prompt: prompt(),
    options: {
      model: 'haiku',
      effort: 'low',
      cwd,
      settingSources: [],
      systemPrompt: { type: 'preset', preset: 'claude_code' },
      canUseTool: async (_tool, input) => ({ behavior: 'allow', updatedInput: input }),
      includePartialMessages: true,
      spawnClaudeCodeProcess: ({ command, args, cwd, env, signal }) => (child = spawn(command, args, { cwd, env, signal, stdio: ['pipe', 'pipe', 'ignore'] })),
      ...options,
    },
  })
  const results = []
  const waiters = []
  const seen = []
  let ended = null
  const done = (async () => {
    try {
      for await (const m of session) {
        const t = Date.now() - t0
        appendFileSync(log, JSON.stringify({ process: name, t, message: m }) + '\n')
        seen.push({ t, m })
        if (m.type === 'result') {
          results.push(m)
          waiters.shift()?.(m)
        }
      }
      ended = { _tag: 'ended' }
    } catch (e) {
      ended = { _tag: 'thrown', message: String(e) }
      appendFileSync(log, JSON.stringify({ process: name, t: Date.now() - t0, thrown: String(e) }) + '\n')
    }
    for (const w of waiters.splice(0)) w(null)
  })()
  return {
    session,
    seen,
    child: () => child,
    push: (text) => (queue.push(text), wake?.()),
    result: () => new Promise((r) => (ended !== null ? r(null) : waiters.push(r))),
    close: async () => ((closed = true), wake?.(), await done, ended),
    done,
    get ended() {
      return ended
    },
  }
}

const brief = (r) =>
  r === null
    ? 'no result'
    : JSON.stringify({
        subtype: r.subtype,
        total_cost_usd: r.total_cost_usd,
        num_turns: r.num_turns,
        result_index: r.result_index,
        terminal_reason: r.terminal_reason,
        modelUsageCost: Object.values(r.modelUsage ?? {}).reduce((s, u) => s + u.costUSD, 0),
        since_last: r.model_usage_since_last_result,
      })

async function turn(p, text) {
  const waiting = p.result()
  p.push(text)
  const r = await waiting
  say(`  result: ${brief(r)}`)
  return r
}

const facts = {}

if (args.scenario === 'resume-cost') {
  const sessionId = randomUUID()
  say('process A, new session')
  const a = open('A', { sessionId })
  const a1 = await turn(a, 'Remember the codeword PELICAN. Reply with just: ok')
  const a2 = await turn(a, 'Reply with just: ok')
  say('A closed:', JSON.stringify(await a.close()))
  say('process B, resume')
  const b = open('B', { resume: sessionId })
  const b1 = await turn(b, 'What was the codeword? Reply with the one word.')
  const b2 = await turn(b, 'Reply with just: ok')
  say('B closed:', JSON.stringify(await b.close()))
  const answer = b.seen.filter(({ m }) => m.type === 'assistant').flatMap(({ m }) => m.message.content.filter((c) => c.type === 'text').map((c) => c.text)).join(' ')
  facts.answer = answer
  facts.totals = { a1: a1?.total_cost_usd, a2: a2?.total_cost_usd, b1: b1?.total_cost_usd, b2: b2?.total_cost_usd }
  facts.numTurns = { a1: a1?.num_turns, a2: a2?.num_turns, b1: b1?.num_turns, b2: b2?.num_turns }
  facts.bCarriesA = b1 !== null && a2 !== null && b1.total_cost_usd > a2.total_cost_usd
}

if (args.scenario === 'turn-limit') {
  const sessionId = randomUUID()
  const task = (word) => `Run the shell command \`echo ${word}\` with the Bash tool, then reply with just: done`
  const a = open('A', { sessionId, maxTurns: 2 })
  const a1 = await turn(a, task('one'))
  const a2 = a.ended === null ? await turn(a, task('two')) : null
  say('A closed:', JSON.stringify(await a.close()))
  const b = open('B', { resume: sessionId, maxTurns: 2 })
  const b1 = await turn(b, task('three'))
  say('B closed:', JSON.stringify(await b.close()))
  facts.subtypes = { a1: a1?.subtype, a2: a2?.subtype, b1: b1?.subtype }
  facts.numTurns = { a1: a1?.num_turns, a2: a2?.num_turns, b1: b1?.num_turns }
}

if (args.scenario === 'budget') {
  const sessionId = randomUUID()
  const limit = 0.004
  const task = 'Run these shell commands with the Bash tool, one call per message, never two in one message: `echo 1`, `echo 2`, `echo 3`, `echo 4`, `echo 5`, `echo 6`, `echo 7`, `echo 8`. Then reply with just: done'
  const toolCalls = (p) => p.seen.filter(({ m }) => m.type === 'assistant' && m.parent_tool_use_id === null && m.message.content.some((c) => c.type === 'tool_use')).length
  const c = open('C', { sessionId, maxBudgetUsd: limit })
  const c1 = await turn(c, task)
  say('C closed:', JSON.stringify(await c.close()))
  const d = open('D', { resume: sessionId, maxBudgetUsd: limit })
  const d1 = await turn(d, `Again: ${task}`)
  say('D closed:', JSON.stringify(await d.close()))
  facts.limit = limit
  facts.C = { subtype: c1?.subtype, total: c1?.total_cost_usd, toolCalls: toolCalls(c), num_turns: c1?.num_turns }
  facts.D = { subtype: d1?.subtype, total: d1?.total_cost_usd, toolCalls: toolCalls(d), num_turns: d1?.num_turns }
}

if (args.scenario === 'kill') {
  const sessionId = randomUUID()
  const g = open('G', { sessionId })
  const g1 = await turn(g, 'Remember the codeword HERON. Reply with just: ok')
  let deltas = 0
  const streaming = new Promise((resolve) => {
    const timer = setInterval(() => {
      deltas = g.seen.filter(({ m }) => m.type === 'stream_event' && m.event.type === 'content_block_delta').length
      if (deltas >= 20) clearInterval(timer), resolve()
    }, 20)
  })
  g.push('Write a 600 word essay about rivers.')
  await streaming
  say(`killing G's child after ${deltas} deltas`)
  g.child().kill('SIGKILL')
  say('G ended:', JSON.stringify(await g.close()))
  const h = open('H', { resume: sessionId })
  const h1 = await turn(h, 'What was the codeword? Reply with the one word.')
  say('H closed:', JSON.stringify(await h.close()))
  facts.totals = { g1: g1?.total_cost_usd, h1: h1?.total_cost_usd }
  facts.gResultsAfterKill = g.seen.filter(({ m }) => m.type === 'result').length - 1
}

if (args.scenario === 'interrupt') {
  /** Starts `text` as the process's turn, calls interrupt() once `ready` holds, and returns what followed. */
  async function interrupted(p, text, ready, label) {
    const before = p.seen.length
    const waiting = p.result()
    p.push(text)
    await new Promise((resolve) => {
      const timer = setInterval(() => ready(p.seen.slice(before)) && (clearInterval(timer), resolve()), 20)
    })
    const at = Date.now() - t0
    say(`${label}: interrupt()`)
    const answer = await p.session.interrupt().then((r) => ({ ok: JSON.stringify(r) }), (e) => ({ rejected: String(e) }))
    say(`${label}: interrupt() settled ${JSON.stringify(answer)} after ${Date.now() - t0 - at} ms`)
    const r = await waiting
    say(`${label}: result after interrupt ${Date.now() - t0 - at} ms: ${brief(r)}`)
    const after = p.seen.slice(before).filter(({ t }) => t >= at).map(({ t, m }) => `${t - at}ms ${m.type}${m.subtype ? `:${m.subtype}` : ''}${m.type === 'stream_event' ? `:${m.event.type}` : ''}`)
    return { result: r, after, answer }
  }
  const deltas = (n) => (seen) => seen.filter(({ m }) => m.type === 'stream_event' && m.event.type === 'content_block_delta').length >= n
  const toolRunning = (seen) => seen.some(({ m }) => m.type === 'assistant' && m.message.content.some((c) => c.type === 'tool_use'))
  const essay = 'Write a 600 word essay about rivers.'
  const sleepy = 'Run the shell command `sleep 20 && echo woke` with the Bash tool, then reply with just: done'

  // I1: the first turn of a process, mid-text.
  const s1 = randomUUID()
  const p1 = open('I1', { sessionId: s1 })
  const i1 = await interrupted(p1, essay, deltas(20), 'I1 first turn, mid-text')
  const i1b = p1.ended === null ? await turn(p1, 'Reply with just: ok') : null
  say('I1 closed:', JSON.stringify(await p1.close()))
  const r1 = open('I1-resume', { resume: s1 })
  const i1r = await turn(r1, 'Reply with just: ok')
  await r1.close()

  // I2: a second turn, mid-text.
  const s2 = randomUUID()
  const p2 = open('I2', { sessionId: s2 })
  const i2a = await turn(p2, 'Reply with just: ok')
  const i2 = await interrupted(p2, essay, deltas(20), 'I2 second turn, mid-text')
  say('I2 closed:', JSON.stringify(await p2.close()))

  // I3: a turn waiting on a running tool.
  const s3 = randomUUID()
  const p3 = open('I3', { sessionId: s3 })
  const i3 = await interrupted(p3, sleepy, toolRunning, 'I3 mid-tool')
  say('I3 closed:', JSON.stringify(await p3.close()))

  // I4: interrupt, then close at once without waiting for the result, as a caller that gives up would.
  const s4 = randomUUID()
  const p4 = open('I4', { sessionId: s4 })
  const w4 = p4.result()
  p4.push(essay)
  await new Promise((resolve) => {
    const timer = setInterval(() => deltas(20)(p4.seen) && (clearInterval(timer), resolve()), 20)
  })
  void p4.session.interrupt().catch(() => {})
  p4.session.close()
  const i4 = await Promise.race([w4, new Promise((r) => setTimeout(() => r('timeout'), 10_000))])
  say('I4 interrupt+close:', i4 === 'timeout' ? 'no result in 10 s' : brief(i4), JSON.stringify(p4.ended))
  const r4 = open('I4-resume', { resume: s4 })
  const i4r = await turn(r4, 'Reply with just: ok')
  await r4.close()

  const pick = (x) => ({ answer: x.answer, result: x.result && { subtype: x.result.subtype, total: x.result.total_cost_usd, since_last: x.result.model_usage_since_last_result, terminal_reason: x.result.terminal_reason, num_turns: x.result.num_turns }, after: x.after })
  facts.I1 = { ...pick(i1), nextTurnTotal: i1b?.total_cost_usd, resumedTotal: i1r?.total_cost_usd, resumedSinceLast: i1r?.model_usage_since_last_result }
  facts.I2 = { firstTurnTotal: i2a?.total_cost_usd, ...pick(i2) }
  facts.I3 = pick(i3)
  facts.I4 = { result: i4 === 'timeout' ? null : i4?.total_cost_usd ?? null, ended: p4.ended, resumedTotal: i4r?.total_cost_usd, resumedSinceLast: i4r?.model_usage_since_last_result }
}

if (args.scenario === 'interrupt-agent') {
  // I6: interrupt() while a subagent works, as Poteto mode's swarms do. Prints whether the result arrives and whether
  // its spend covers the subagent's calls.
  const s6 = randomUUID()
  const p6 = open('I6', { sessionId: s6 })
  const w6 = p6.result()
  p6.push('Use the Agent tool once, in the foreground, never in the background: ask a general-purpose subagent to write a 400 word poem about rivers and return it. Wait for it, then reply with just: done')
  // A foreground subagent: interrupt two seconds after it starts, while the lead waits on it.
  while (p6.ended === null && !p6.seen.some(({ m }) => m.type === 'system' && m.subtype === 'task_started')) await new Promise((r) => setTimeout(r, 20))
  await new Promise((r) => setTimeout(r, 2000))
  const subagentText = p6.seen.filter(({ m }) => m.type === 'assistant' && m.parent_tool_use_id !== null).length
  const at = Date.now() - t0
  say(`I6: interrupt() after ${subagentText} subagent messages`)
  const answer = await p6.session.interrupt().then((r) => ({ ok: JSON.stringify(r) }), (e) => ({ rejected: String(e) }))
  const r6 = await Promise.race([w6, new Promise((r) => setTimeout(() => r('timeout'), 15_000))])
  say('I6 result:', r6 === 'timeout' ? 'none in 15 s' : brief(r6))
  say('I6 closed:', JSON.stringify(await p6.close()))
  facts.I6 = {
    answer,
    result: r6 === 'timeout' || r6 === null ? null : { subtype: r6.subtype, total: r6.total_cost_usd, terminal_reason: r6.terminal_reason, modelUsage: r6.modelUsage, since: r6.model_usage_since_last_result },
    after: p6.seen.filter(({ t }) => t >= at).filter(({ m }) => m.type !== 'stream_event').map(({ t, m }) => `${t - at}ms ${m.type}${m.subtype ? `:${m.subtype}` : ''}`),
  }
}

if (args.scenario === 'interrupt-early') {
  // I7: interrupt() before the turn's first API response arrives: 150 ms after the turn's init, and 700 ms after, about
  // two thirds of the 0.9 to 1.5 s Haiku took to start responding in the other probes. Prints whether the result carries
  // any spend for the cut request.
  const s7 = randomUUID()
  const p7 = open('I7', { sessionId: s7 })
  const early = async (label, text, delayMs) => {
    const before = p7.seen.length
    const waiting = p7.result()
    p7.push(text)
    while (p7.ended === null && !p7.seen.slice(before).some(({ m }) => m.type === 'system' && m.subtype === 'init')) await new Promise((r) => setTimeout(r, 5))
    await new Promise((r) => setTimeout(r, delayMs))
    const started = p7.seen.slice(before).some(({ m }) => m.type === 'stream_event' && m.event.type === 'message_start')
    const at = Date.now() - t0
    await p7.session.interrupt().catch(() => {})
    const r = await waiting
    say(`${label}: response started before interrupt: ${started}; ${brief(r)}`)
    return { started, total: r?.total_cost_usd, since: r?.model_usage_since_last_result, usage: r?.usage, durationApiMs: r?.duration_api_ms, after: p7.seen.slice(before).filter(({ t }) => t >= at).map(({ t, m }) => `${t - at}ms ${m.type}${m.subtype ? `:${m.subtype}` : ''}${m.type === 'stream_event' ? `:${m.event.type}` : ''}`) }
  }
  facts.I7at150ms = await early('I7 150 ms after init', 'Write a 600 word essay about rivers.', 150)
  facts.I7at700ms = await early('I7 700 ms after init', 'Write a 600 word essay about mountains.', 700)
  say('I7 closed:', JSON.stringify(await p7.close()))
}

if (args.scenario === 'interrupt-ask') {
  // I5: interrupt() while a permission request waits, as Loadout's needs-you state does. The request resolves to deny
  // when its signal aborts, as Loadout's bridge does.
  let asked = null
  const s5 = randomUUID()
  const p5 = open('I5', {
    sessionId: s5,
    canUseTool: (_tool, _input, { signal }) =>
      new Promise((resolve) => {
        asked = Date.now() - t0
        signal.addEventListener('abort', () => resolve({ behavior: 'deny', message: 'Denied.' }))
      }),
  })
  const w5 = p5.result()
  p5.push('Run the shell command `echo hi > out.txt` with the Bash tool, then reply with just: done')
  while (asked === null && p5.ended === null) await new Promise((r) => setTimeout(r, 20))
  await new Promise((r) => setTimeout(r, 500))
  const at = Date.now() - t0
  say('I5: interrupt() while asking')
  const answer = await p5.session.interrupt().then((r) => ({ ok: JSON.stringify(r) }), (e) => ({ rejected: String(e) }))
  const r5 = await Promise.race([w5, new Promise((r) => setTimeout(() => r('timeout'), 15_000))])
  say('I5 result:', r5 === 'timeout' ? 'none in 15 s' : brief(r5))
  say('I5 closed:', JSON.stringify(await p5.close()))
  facts.I5 = {
    answer,
    result: r5 === 'timeout' || r5 === null ? null : { subtype: r5.subtype, total: r5.total_cost_usd, terminal_reason: r5.terminal_reason },
    after: p5.seen.filter(({ t }) => t >= at).map(({ t, m }) => `${t - at}ms ${m.type}${m.subtype ? `:${m.subtype}` : ''}`),
  }
}

if (args.scenario === 'live-usage') {
  const sessionId = randomUUID()
  const task = 'Run these shell commands with the Bash tool, one call per message, never two in one message: `echo 1`, `echo 2`, `echo 3`, `echo 4`. Then reply with just: done'
  const usage = async (p) => {
    const at = Date.now()
    const u = await p.session.usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET({ skipBehaviors: true })
    return { t: at - t0, ms: Date.now() - at, total: u.session?.total_cost_usd }
  }
  const polled = async (p, text) => {
    const samples = []
    let running = true
    const poll = (async () => {
      while (running) {
        samples.push(await usage(p).catch((e) => ({ error: String(e) })))
        await new Promise((r) => setTimeout(r, 400))
      }
    })()
    const r = await turn(p, text)
    running = false
    await poll
    const results = p.seen.filter(({ m }) => m.type === 'result').map(({ t, m }) => ({ t, total: m.total_cost_usd }))
    return { result: r?.total_cost_usd, num_turns: r?.num_turns, samples, results }
  }
  const a = open('A', { sessionId })
  facts.A = { before: await usage(a), turn: await polled(a, task) }
  say('A closed:', JSON.stringify(await a.close()))
  const b = open('B', { resume: sessionId })
  facts.B = { before: await usage(b), turn: await polled(b, `Again: ${task}`) }
  say('B closed:', JSON.stringify(await b.close()))
}

writeFileSync(join(args.out, `${args.scenario}.facts.json`), JSON.stringify(facts, null, 2))
say('facts:', JSON.stringify(facts, null, 2))
