// Turns the operator's lifted render into the image the app ships. The render has a painted background, which
// finish-art.mjs's flood fill cannot clear, so macOS Vision lifts the subject first:
//
//   swift scripts/lift-subject.swift art-raw/operator-poteto.png art-raw/operator-poteto-lifted.png
//   node scripts/finish-operator.mjs art-raw/operator-poteto-lifted.png poteto
//
// Writes src/renderer/art/operator-<name>.webp, and art-raw/operator-<name>-sheet.png with it on the tile's dark ground.
import sharp from 'sharp'

const [src, name] = process.argv.slice(2)
if (src === undefined || name === undefined) throw new Error('pass the lifted render and the operator file name, such as art-raw/operator-poteto-lifted.png poteto')
const dst = new URL(`../src/renderer/art/operator-${name}.webp`, import.meta.url).pathname
const sheet = new URL(`../art-raw/operator-${name}-sheet.png`, import.meta.url).pathname

const { data, info } = await sharp(src).ensureAlpha().raw().toBuffer({ resolveWithObject: true })
// Vision's soft edge keeps a haze of the old background round the hair, so alpha under 60 clears and the rest stretches.
for (let i = 3; i < data.length; i += 4) data[i] = Math.max(0, Math.min(255, Math.round(((data[i] - 60) * 255) / 175)))
const cut = await sharp(data, { raw: info }).trim({ threshold: 1 }).png().toBuffer()
// 480 wide is twice the hero's 240 px.
const out = await sharp(cut).resize({ width: 480 }).webp({ quality: 85, alphaQuality: 90 }).toFile(dst)
await sharp({ create: { width: out.width, height: out.height, channels: 4, background: '#14171a' } })
  .composite([{ input: dst }])
  .png()
  .toFile(sheet)
console.log(`${dst}: ${out.width} by ${out.height}, ${(out.size / 1024).toFixed(0)} KB`)
