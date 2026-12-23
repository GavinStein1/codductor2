// Renders the class art through Vercel AI Gateway, billed to the team that owns the key. IMPLEMENTATION.md's "Rendered
// art" holds the subjects, which the user chose, and why the prompts read as they do.
//
//   node scripts/render-art.mjs --set kit --out art-raw [--only <name>[,<name>...]]
//
// Reads AI_GATEWAY_API_KEY from the environment or from .env.local, which git ignores. Prints the team's credit balance
// before and after, so the spend is measured, not estimated. Then scripts/finish-art.mjs cuts and sizes the raw renders.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { parseArgs } from 'node:util'

const { values: args } = parseArgs({ options: { set: { type: 'string' }, out: { type: 'string' }, only: { type: 'string' } } })
if (args.set !== 'kit') throw new Error('pass --set kit')
if (args.out === undefined) throw new Error('pass --out <dir>')

const here = new URL('..', import.meta.url).pathname
const envFile = join(here, '.env.local')
const fromFile = existsSync(envFile) ? /^AI_GATEWAY_API_KEY=(.+)$/m.exec(readFileSync(envFile, 'utf8'))?.[1]?.trim() : undefined
const key = process.env.AI_GATEWAY_API_KEY ?? fromFile
if (!key) throw new Error('set AI_GATEWAY_API_KEY or put it in .env.local')

const gateway = 'https://ai-gateway.vercel.sh/v1'
const headers = { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' }

// One sentence of lighting and materials for every image, so separately rendered guns and parts match. The backdrop is
// light grey because a dark object stands out from it, which finish-art.mjs needs to cut it cleanly. A cool rim light
// came back as blue edges, and without "no ground line" the optic sat on a thin horizon line.
const look =
  'The whole object in frame, filling about two thirds of the width of the frame, with empty margins on every side, nothing cropped. Key light from the front left, neutral white rim light along the top edge. Matte black polymer and dark gunmetal with worn edges. No logos, no text, no markings. Floating in empty space on a flat solid light grey background #d9d9d9, no floor, no ground line, no cast shadow. Photoreal studio product render, crisp detail, video game armory menu style.'
const side = 'Strict orthographic side view, front pointing right.'
const object = (subject, view = side) => `Studio product render of a single ${subject}. ${view} ${look}`
// An add-on is placed on a side-on gun, so it must be side-on too, and its prompt says which way its mount faces. A plain
// "side view" came back as a front view of the optic and a three-quarter view of the suppressor.
const addOn = (subject, mount) =>
  object(`${subject}, ${mount}`, 'Seen exactly side-on from the left, flat like a technical drawing, its front pointing right, no perspective.')
// A gun is rendered bare: its add-ons are separate renders placed on it.
const gun = (subject) =>
  `Studio product render of a ${subject}. The bare weapon only: no scope or optic, no muzzle device, no foregrip, no laser, no sling, no bipod, nothing on the rails. Strict orthographic side view, muzzle pointing right. ${look}`

const wide = '1536x768'
const square = '1024x1024'
const model = 'recraft/recraft-v4.1'
const jobs = [
  // Lethal and tactical equipment.
  { name: 'frag', size: square, prompt: object('smooth round fragmentation grenade with a spoon and pull ring, its body a plain smooth sphere with no segments') },
  { name: 'c4', size: square, prompt: object('block of plastic explosive beside a handheld remote trigger with an antenna') },
  { name: 'claymore', size: square, prompt: object('curved directional anti-personnel mine standing on folding legs') },
  { name: 'drone', size: square, prompt: object('small quadcopter drone', 'Seen from above at a three-quarter angle, so all four rotors show.') },
  { name: 'flash', size: square, prompt: object('cylindrical stun grenade with rows of vent holes along its body, a spoon and a pull ring') },
  { name: 'smoke', size: square, prompt: object('cylindrical smoke grenade canister with a muted coloured band marking it as smoke') },
  { name: 'stim', size: square, prompt: object('auto-injector pen with a cap') },
  { name: 'sensor', size: square, prompt: object('handheld motion sensor with a small radar screen') },
  // Melee. The model's name is engraved on the blade in the app, so the blade face is plain.
  { name: 'knife', size: wide, prompt: object('clip-point combat knife with a plain flat blade face with room for engraving, handle at the left', 'Strict orthographic side view, blade pointing right.') },
  // Parts. The first six are add-ons placed on the gun and their rail icons; the last four are rail icons only.
  { name: 'optic', size: square, prompt: addOn('compact red dot sight, its lens facing right so the lens shows edge-on as a tinted rim', 'its rail clamp at the bottom') },
  { name: 'muzzle', size: square, prompt: addOn('rifle suppressor, a long cylinder with machined vents', 'lying horizontal, its threaded mount end at the left, neither end facing the viewer') },
  { name: 'underbarrel', size: square, prompt: addOn('vertical foregrip', 'its rail clamp at the top') },
  { name: 'sensor', size: square, prompt: addOn('compact tactical laser module with an emitter lens at the front', 'its rail clamp at the top') },
  { name: 'ammo', size: square, prompt: object('group of three rifle cartridges lying side by side, brass cases with dark tips') },
  { name: 'akimbo', size: square, prompt: object('small metal weapon charm hanging from a short chain', 'Front view, chain at the top.') },
  { name: 'magazine', size: square, prompt: object('extended curved rifle magazine') },
  { name: 'fmj', size: square, prompt: object('adjustable rifle buttstock on a buffer tube', 'Strict orthographic side view, buffer tube pointing right.') },
  { name: 'rapid-fire', size: square, prompt: object('bare rifle barrel with a gas block') },
  { name: 'grip', size: square, prompt: object('ergonomic rear pistol grip with finger grooves and a palm swell') },
  // Guns, one per model family, based on the real firearm the user chose.
  { name: 'fable', size: wide, prompt: gun('CheyTac M200 Intervention bolt-action sniper rifle, with its retractable stock, carry handle over the receiver, and long fluted barrel') },
  { name: 'sonnet', size: wide, prompt: gun('AK-47 assault rifle, with its wooden stock and handguard, curved magazine, and gas tube over the barrel') },
  { name: 'haiku', size: wide, prompt: gun('Heckler & Koch UMP45 submachine gun, with its boxy polymer body, straight magazine, folding stock, and top rail') },
  { name: 'opus', size: wide, prompt: gun('ACR-pattern modular assault rifle, with its squared upper receiver, full-length top rail, and adjustable stock') },
].map((job) => ({ model, ...job }))
const only = args.only?.split(',')
const unknown = only?.filter((name) => !jobs.some((job) => job.name === name)) ?? []
if (unknown.length > 0) throw new Error(`no job named ${unknown.join(', ')}`)
const chosen = jobs.filter((job) => only === undefined || only.includes(job.name))

async function balance() {
  const response = await fetch(`${gateway}/credits`, { headers })
  if (!response.ok) throw new Error(`credits: ${response.status} ${await response.text()}`)
  return Number((await response.json()).balance)
}

const generate = (job) =>
  fetch(`${gateway}/images/generations`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ model: job.model, prompt: job.prompt, size: job.size, n: 1, response_format: 'b64_json' }),
  })

// The free tier allows 5 requests a minute per model, so a rate-limited request waits and goes again.
async function render(job) {
  let response = await generate(job)
  for (let tries = 0; response.status === 429 && tries < 4; tries++) {
    console.log(`${job.name}: rate limited, retrying in 20s`)
    await new Promise((resolve) => setTimeout(resolve, 20_000))
    response = await generate(job)
  }
  if (!response.ok) throw new Error(`${job.name}: ${response.status} ${await response.text()}`)
  const image = (await response.json()).data?.[0]?.b64_json
  if (!image) throw new Error(`${job.name}: no image in the response`)
  const bytes = Buffer.from(image, 'base64')
  const ext = bytes[0] === 0x89 ? 'png' : bytes[0] === 0xff ? 'jpg' : 'webp'
  const file = join(args.out, `${job.name}.${ext}`)
  writeFileSync(file, bytes)
  return file
}

mkdirSync(args.out, { recursive: true })
const before = await balance()
console.log(`balance before $${before.toFixed(4)}`)
const failures = []
for (const job of chosen) {
  const start = await balance()
  try {
    const file = await render(job)
    console.log(`${job.name}: ${file}, cost $${(start - (await balance())).toFixed(4)}`)
  } catch (error) {
    failures.push(error.message)
    console.log(`FAIL ${error.message}`)
  }
}
const after = await balance()
console.log(`balance after $${after.toFixed(4)}, spent $${(before - after).toFixed(4)}`)
if (failures.length > 0) process.exit(1)
