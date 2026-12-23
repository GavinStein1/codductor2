// Renders an operator's portrait through Vercel AI Gateway's image edits endpoint, billed to the team that owns the key.
// Each operator draws from its own references, and every operator holds the Opus gun's render, so the gun matches the
// class. IMPLEMENTATION.md's "Rendered art" says why Grok Imagine.
//
//   node scripts/render-operator.mjs poteto-mode <portrait> <out.png>
//   node scripts/render-operator.mjs matt-pocock <photo> <out.png>
//
// poteto-mode's <portrait> is a crop of pstack's docs/guide/images/router.jpg. matt-pocock's <photo> is a crop of the
// photo the user supplied. It is drawn in Poteto's shipped portrait's style and pose, so the two read as one cast.
// Reads AI_GATEWAY_API_KEY from the environment or from .env.local. Then lift and size it with lift-subject.swift and
// finish-operator.mjs.
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import sharp from 'sharp'

const [operator, reference, out] = process.argv.slice(2)
if (operator === undefined || reference === undefined || out === undefined) throw new Error('pass <operator> <reference> <out.png>')

const here = new URL('..', import.meta.url).pathname
const envFile = join(here, '.env.local')
const fromFile = existsSync(envFile) ? /^AI_GATEWAY_API_KEY=(.+)$/m.exec(readFileSync(envFile, 'utf8'))?.[1]?.trim() : undefined
const key = process.env.AI_GATEWAY_API_KEY ?? fromFile
if (!key) throw new Error('set AI_GATEWAY_API_KEY or put it in .env.local')
const gateway = 'https://ai-gateway.vercel.sh/v1'
const headers = { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' }
const art = join(here, 'src/renderer/art')
const dataUrl = (file, type) => `data:${type};base64,${readFileSync(file).toString('base64')}`
/** A shipped cut-out on the tile's dark ground, since the model reads transparency as white. */
const onGround = async (file) => `data:image/png;base64,${(await sharp(file).flatten({ background: '#14171a' }).png().toBuffer()).toString('base64')}`
const gun = dataUrl(join(art, 'renders/gun-opus.webp'), 'image/webp')

const rifle = `Draw the rifle faithfully from its reference: the modernised AK-47 with tan furniture, the waffle-pattern curved tan magazine, the railed handguard, the top rail mount and the tan adjustable stock.`
const background = `Background: a dim military armory with metal shelving, crates and gear, softly out of focus, warm low light with a cool rim light on the hair or head and shoulders. Moody, cinematic, high detail anime key art. No text, no watermark, no border.`

const operators = {
  'poteto-mode': async () => ({
    images: [dataUrl(reference, 'image/jpeg'), gun],
    prompt: `The first image is the character to draw. The second image is the rifle she holds.

Create a new anime illustration of the girl in the first image, in exactly her art style: the same face, long messy dark hair with bangs, thin round glasses, warm brown eyes and a soft, confident slight smile. She is a special forces operator in a video game character select screen.

Pose and framing: a single figure, tall portrait framing from the top of her head down to just below her knees, standing facing the camera with her body turned slightly, looking at the viewer. She holds the rifle from the second image at low ready, diagonally across her body, muzzle pointing down to the lower left, her right hand on the pistol grip and her left hand under the handguard. ${rifle}

Outfit: her loose black long-sleeved top, with a dark charcoal plate carrier vest over it, a chest rig with magazine pouches, black fingerless tactical gloves, dark cargo trousers and a belt with a holster. No patches, flags, logos or text.

${background}`,
  }),
  'matt-pocock': async () => ({
    images: [dataUrl(reference, 'image/jpeg'), await onGround(join(art, 'operator-poteto.webp')), gun],
    prompt: `The first image is the man to draw. The second image is another operator from the same game, for the art style, pose and framing to match. The third image is the rifle he holds.

Create a new anime illustration of the man in the first image, drawn in exactly the art style of the second image, so the two read as characters from the same game. Keep him clearly recognisable: his bald head, his light stubble beard, his round dark-rimmed glasses, his blue-grey eyes and his calm, wry slight smile. He is a special forces operator in a video game character select screen.

Pose and framing: match the second image. A single figure, tall portrait framing from the top of his head down to just below his knees, standing facing the camera with his body turned slightly, looking at the viewer. He holds the rifle from the third image at low ready, diagonally across his body, muzzle pointing down to the lower right, his right hand on the pistol grip and his left hand under the handguard. ${rifle}

Outfit: his dark navy button-up shirt with the sleeves down, with a dark charcoal plate carrier vest over it, a chest rig with magazine pouches, black fingerless tactical gloves, dark cargo trousers and a belt with a holster. No patches, flags, logos or text.

${background}`,
  }),
}
const make = operators[operator]
if (make === undefined) throw new Error(`no operator ${operator}. Operators: ${Object.keys(operators).join(', ')}`)
const { images, prompt } = await make()

const balance = async () => Number((await (await fetch(`${gateway}/credits`, { headers })).json()).balance)
const before = await balance()
const response = await fetch(`${gateway}/images/edits`, {
  method: 'POST',
  headers,
  body: JSON.stringify({
    model: 'spacexai/grok-imagine-image',
    prompt,
    images: images.map((image_url) => ({ image_url })),
    n: 1,
    response_format: 'b64_json',
    providerOptions: { xai: { aspectRatio: '3:4' } },
  }),
})
if (!response.ok) throw new Error(`${response.status} ${await response.text()}`)
const image = (await response.json()).data?.[0]?.b64_json
if (!image) throw new Error('no image in the response')
writeFileSync(out, Buffer.from(image, 'base64'))
console.log(`${out}, cost $${(before - (await balance())).toFixed(4)}`)
