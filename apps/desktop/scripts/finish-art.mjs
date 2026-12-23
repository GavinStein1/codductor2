// Turns the raw renders from render-art.mjs into the images the app ships, in src/renderer/art/renders/.
//
//   node scripts/finish-art.mjs art-raw [--only <name>[,<name>...]]
//
// For each render: sample the backdrop from the border, clear it by flood fill from the edge, clear backdrop the object
// encloses, soften and clean the cut edge, trim, then size it for where it is shown. Writes art-raw/sheet.png with
// every image on the loadouts tile's dark ground and the rail slot's light grey, to look at before committing, and
// renders/sizes.json with each shipped image's width and height, which Art.tsx reads for each gun's viewBox.
//
// Any picture works, not only Recraft's: name it for what it shows (opus, sonnet, haiku, fable, a part kind such as
// optic, an equipment id, or knife; icon-sensor for the sensor part, since sensor alone is the tactical item), on a plain backdrop, and the run cuts and sizes it. A gun is shown side on,
// muzzle to the right, so all four should share that angle.
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { parseArgs } from 'node:util'
import sharp from 'sharp'

const { values: args, positionals } = parseArgs({ options: { only: { type: 'string' } }, allowPositionals: true })
const raw = positionals[0]
if (raw === undefined || !existsSync(raw)) throw new Error('pass the folder render-art.mjs wrote, such as art-raw')
const renders = new URL('../src/renderer/art/renders/', import.meta.url).pathname
mkdirSync(renders, { recursive: true })

const equipment = ['frag', 'c4', 'claymore', 'drone', 'flash', 'smoke', 'stim', 'sensor']
const parts = ['optic', 'muzzle', 'underbarrel', 'sensor', 'magazine', 'fmj', 'rapid-fire', 'grip', 'ammo', 'akimbo']
const guns = ['opus', 'sonnet', 'haiku', 'fable']
const clear = { r: 0, g: 0, b: 0, alpha: 0 }

// Within `tolerance` of the backdrop a pixel is backdrop. An enclosed patch counts only if it is flat backdrop (within
// `holeTolerance`) and bigger than `holeArea`, so small highlights on the object stay. Edge pixels up to `soft` past the
// tolerance are part backdrop, so they get partial alpha and have the backdrop taken out of their colour.
const tolerance = 26
const holeTolerance = 10
const holeArea = 200
const soft = 70
const edge = 3

async function cut(file) {
  const { data, info } = await sharp(file).ensureAlpha().raw().toBuffer({ resolveWithObject: true })
  const { width: w, height: h } = info
  const n = w * h
  const border = []
  for (let x = 0; x < w; x++) border.push(x, (h - 1) * w + x)
  for (let y = 1; y < h - 1; y++) border.push(y * w, y * w + w - 1)
  // A picture already cut out has a clear border. Its clear pixels read as black, so cutting it again would eat a
  // dark gun's edges. Trim it and keep the rest as it is.
  if (border.filter((i) => data[i * 4 + 3] === 0).length > border.length / 2) {
    const trimmed = await sharp(data, { raw: { width: w, height: h, channels: 4 } }).trim({ background: clear }).png().toBuffer({ resolveWithObject: true })
    return { image: trimmed.data, width: trimmed.info.width, height: trimmed.info.height, backdrop: 'clear', holes: 0 }
  }
  const bg = [0, 1, 2].map((c) => border.map((i) => data[i * 4 + c]).sort((a, b) => a - b)[border.length >> 1])
  const dist = new Float32Array(n)
  for (let i = 0; i < n; i++)
    dist[i] = Math.max(Math.abs(data[i * 4] - bg[0]), Math.abs(data[i * 4 + 1] - bg[1]), Math.abs(data[i * 4 + 2] - bg[2]))
  const neighbours = (i) => {
    const x = i % w
    const out = []
    if (x > 0) out.push(i - 1)
    if (x < w - 1) out.push(i + 1)
    if (i >= w) out.push(i - w)
    if (i < n - w) out.push(i + w)
    return out
  }

  // Flood fill from the edge.
  const gone = new Uint8Array(n)
  const stack = border.filter((i) => dist[i] <= tolerance)
  for (const i of stack) gone[i] = 1
  while (stack.length > 0) {
    for (const j of neighbours(stack.pop())) {
      if (!gone[j] && dist[j] <= tolerance) {
        gone[j] = 1
        stack.push(j)
      }
    }
  }

  // Backdrop the object encloses, such as a pull ring's opening, which the fill from the edge cannot reach.
  const seen = new Uint8Array(n)
  let holes = 0
  for (let s = 0; s < n; s++) {
    if (gone[s] || seen[s] || dist[s] > holeTolerance) continue
    const region = [s]
    seen[s] = 1
    for (let k = 0; k < region.length; k++) {
      for (const j of neighbours(region[k])) {
        if (!gone[j] && !seen[j] && dist[j] <= holeTolerance) {
          seen[j] = 1
          region.push(j)
        }
      }
    }
    if (region.length > holeArea) {
      for (const i of region) gone[i] = 1
      holes++
    }
  }

  // Soft edge: kept pixels within `edge` px of a cleared one are a blend of object and backdrop, which would show as a
  // light fringe on a dark tile. Give each alpha by how far it is from the backdrop and take the backdrop out of its
  // colour. One pixel was too few: a lit lower edge blends over about three.
  const ring = new Uint8Array(n)
  let front = []
  for (let i = 0; i < n; i++) if (!gone[i] && neighbours(i).some((j) => gone[j])) front.push(i)
  for (const i of front) ring[i] = 1
  for (let depth = 2; depth <= edge && front.length > 0; depth++) {
    const next = []
    for (const i of front) {
      for (const j of neighbours(i)) {
        if (!gone[j] && !ring[j]) {
          ring[j] = depth
          next.push(j)
        }
      }
    }
    front = next
  }
  let minX = w
  let minY = h
  let maxX = -1
  let maxY = -1
  for (let i = 0; i < n; i++) {
    if (gone[i]) {
      data[i * 4 + 3] = 0
      continue
    }
    if (ring[i]) {
      const a = Math.min(1, Math.max(0.05, (dist[i] - tolerance) / soft))
      for (let c = 0; c < 3; c++) data[i * 4 + c] = Math.round(Math.min(255, Math.max(0, (data[i * 4 + c] - bg[c] * (1 - a)) / a)))
      data[i * 4 + 3] = Math.round(a * 255)
    }
    const x = i % w
    const y = (i / w) | 0
    if (x < minX) minX = x
    if (x > maxX) maxX = x
    if (y < minY) minY = y
    if (y > maxY) maxY = y
  }
  if (maxX < 0) throw new Error(`${file}: the cut cleared everything`)
  const trimmed = await sharp(data, { raw: { width: w, height: h, channels: 4 } })
    .extract({ left: minX, top: minY, width: maxX - minX + 1, height: maxY - minY + 1 })
    .png()
    .toBuffer()
  const hex = '#' + bg.map((v) => v.toString(16).padStart(2, '0')).join('')
  return { image: trimmed, width: maxX - minX + 1, height: maxY - minY + 1, backdrop: hex, holes }
}

const webp = (image) => image.webp({ quality: 82, alphaQuality: 90, effort: 6 })
const contain = (buffer, width, height) => sharp(buffer).resize(width, height, { fit: 'contain', background: clear })

// A part icon is a square. A long part turns 45 degrees, long axis rising to the right, so it fills the square.
async function icon(cutResult) {
  const { image, width, height } = cutResult
  let buffer = image
  if (Math.max(width, height) / Math.min(width, height) > 1.5) {
    const turned = await sharp(image).rotate(width >= height ? -45 : 45, { background: clear }).png().toBuffer()
    buffer = await sharp(turned).trim({ background: clear }).png().toBuffer()
  }
  return contain(buffer, 96, 96)
}

const outputs = (name) => {
  // `sensor` is both a tactical item and a part, so a part's picture may also be named icon-<part>.
  if (name.startsWith('icon-') && parts.includes(name.slice(5))) return [[name, icon]]
  if (equipment.includes(name)) return [[name, (c) => contain(c.image, 400, 400)]]
  if (name === 'knife') return [['knife', (c) => sharp(c.image).resize({ width: 1040 })]]
  if (guns.includes(name)) return [[`gun-${name}`, (c) => sharp(c.image).resize({ width: 1600 })]]
  if (parts.includes(name)) return [[`icon-${name}`, icon]]
  return []
}

const only = args.only?.split(',')
const files = readdirSync(raw).filter((f) => /\.(webp|png|jpg)$/.test(f) && f !== 'sheet.png')
const done = []
const sizesFile = join(renders, 'sizes.json')
const sizes = existsSync(sizesFile) ? JSON.parse(readFileSync(sizesFile, 'utf8')) : {}
for (const file of files) {
  const name = file.replace(/\.\w+$/, '')
  if (only !== undefined && !only.includes(name)) continue
  const targets = outputs(name)
  if (targets.length === 0) continue
  const c = await cut(join(raw, file))
  for (const [out, size] of targets) {
    const info = await webp(await size(c)).toFile(join(renders, `${out}.webp`))
    done.push(out)
    sizes[out] = [info.width, info.height]
    console.log(`${out}.webp ${info.width}x${info.height} ${(info.size / 1024).toFixed(1)} KB, backdrop ${c.backdrop}, ${c.holes} enclosed cleared`)
  }
}

// Sorted, so a run with --only rewrites the file the same way.
const sorted = Object.entries(sizes).sort(([a], [b]) => a.localeCompare(b))
writeFileSync(sizesFile, `{\n${sorted.map(([name, [w, h]]) => `  "${name}": [${w}, ${h}]`).join(',\n')}\n}\n`)

// The contact sheet: every shipped image on the tile's dark ground and on the rail slot's light grey.
const shipped = readdirSync(renders).filter((f) => f.endsWith('.webp')).sort()
const cell = 220
const cols = 6
const rows = Math.ceil(shipped.length / cols)
const tiles = []
for (const [k, f] of shipped.entries()) {
  const x = (k % cols) * cell * 2
  const y = Math.floor(k / cols) * cell
  const thumb = await sharp(join(renders, f)).resize(cell - 20, cell - 20, { fit: 'contain', background: clear }).png().toBuffer()
  tiles.push({ input: { create: { width: cell, height: cell, channels: 4, background: '#1a1b18' } }, left: x, top: y })
  tiles.push({ input: { create: { width: cell, height: cell, channels: 4, background: '#b9b7ab' } }, left: x + cell, top: y })
  tiles.push({ input: thumb, left: x + 10, top: y + 10 }, { input: thumb, left: x + cell + 10, top: y + 10 })
}
await sharp({ create: { width: cols * cell * 2, height: rows * cell, channels: 4, background: '#0d0e0c' } })
  .composite(tiles)
  .png()
  .toFile(join(raw, 'sheet.png'))
console.log(`${done.length} written, sheet of ${shipped.length} at ${join(raw, 'sheet.png')}`)
