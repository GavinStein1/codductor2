import type { ModelAlias, OperatorPack } from '@loadout/core/schema'
import type { EquipmentId, GunFamily, PartKind, Weapon as WeaponKit } from './kit.js'
import pocock from './operator-pocock.webp'
import poteto from './operator-poteto.webp'
import c4 from './renders/c4.webp'
import claymore from './renders/claymore.webp'
import drone from './renders/drone.webp'
import flash from './renders/flash.webp'
import frag from './renders/frag.webp'
import gunFable from './renders/gun-fable.webp'
import gunHaiku from './renders/gun-haiku.webp'
import gunOpus from './renders/gun-opus.webp'
import gunSonnet from './renders/gun-sonnet.webp'
import iconAkimbo from './renders/icon-akimbo.webp'
import iconAmmo from './renders/icon-ammo.webp'
import iconFmj from './renders/icon-fmj.webp'
import iconGrip from './renders/icon-grip.webp'
import iconMagazine from './renders/icon-magazine.webp'
import iconMuzzle from './renders/icon-muzzle.webp'
import iconOptic from './renders/icon-optic.webp'
import iconRapidFire from './renders/icon-rapid-fire.webp'
import iconSensor from './renders/icon-sensor.webp'
import iconUnderbarrel from './renders/icon-underbarrel.webp'
import knife from './renders/knife.webp'
import sensor from './renders/sensor.webp'
import imageSizes from './renders/sizes.json'
import smoke from './renders/smoke.webp'
import stim from './renders/stim.webp'
import './art.css'

/** Each operator drawn holding the Opus gun, in one style. */
const portraits: Readonly<Record<OperatorPack, { readonly src: string; readonly alt: string }>> = {
  'poteto-mode': { src: poteto, alt: 'The Poteto mode operator holding a rifle, after the pstack guide' },
  'matt-pocock': { src: pocock, alt: 'Matt Pocock as an operator holding a rifle' },
}

export function OperatorPortrait({ pack }: { readonly pack: OperatorPack }) {
  return <img className="art-portrait" src={portraits[pack].src} alt={portraits[pack].alt} draggable={false} />
}

/** A shipped image's width and height, from renders/sizes.json, which scripts/finish-art.mjs writes. */
function sizeOf(name: keyof typeof imageSizes): readonly [width: number, height: number] {
  const [width, height] = imageSizes[name]
  if (width === undefined || height === undefined) throw new Error(`renders/sizes.json has no size for ${name}`)
  return [width, height]
}

const guns: Readonly<Record<GunFamily, { readonly name: string; readonly render: string }>> = {
  opus: { name: 'AK-47', render: gunOpus },
  sonnet: { name: 'UMP45', render: gunSonnet },
  haiku: { name: 'SPAS-12', render: gunHaiku },
  fable: { name: 'Intervention', render: gunFable },
}

export const partName: Readonly<Record<PartKind, string>> = {
  optic: 'OPTIC',
  muzzle: 'MUZZLE',
  underbarrel: 'UNDERBARREL',
  sensor: 'SENSOR',
  magazine: 'MAGAZINE',
  fmj: 'FMJ',
  'rapid-fire': 'RAPID FIRE',
  grip: 'FOREGRIP',
  ammo: 'AMMO',
  akimbo: 'AKIMBO',
}

/**
 * A gun's bare render. Its parts show as pictures in the rail's slots, not on the gun, so any render drops in without
 * placing anything on it. A model with no known family draws fable's gun, greyed.
 */
export function Weapon({ weapon, size }: { readonly weapon: WeaponKit; readonly size: 'hero' | 'tile' | 'thumb' }) {
  const family = weapon.family ?? 'fable'
  const gun = guns[family]
  const [w, h] = sizeOf(`gun-${family}`)
  return (
    <svg
      className={`art art-weapon art-${size}${weapon.family === null ? ' art-unmarked' : ''}`}
      viewBox={`0 0 ${w} ${h}`}
      role="img"
      aria-label={`${weapon.family === null ? 'Unmarked rifle' : gun.name}, ${weapon.parts.length} attachments`}
    >
      <image className="art-gun" href={gun.render} width={w} height={h} />
    </svg>
  )
}

/** Sized by scripts/finish-art.mjs. */
const equipment: Readonly<Record<EquipmentId, string>> = { frag, c4, claymore, drone, flash, smoke, stim, sensor }

const equipmentName: Readonly<Record<EquipmentId, string>> = {
  frag: 'Frag grenade',
  c4: 'C4',
  claymore: 'Claymore',
  drone: 'Drone',
  flash: 'Flashbang',
  smoke: 'Smoke grenade',
  stim: 'Stim',
  sensor: 'Heartbeat sensor',
}

export function Equipment({ id }: { readonly id: EquipmentId }) {
  return <img className="art art-equipment" src={equipment[id]} alt={equipmentName[id]} data-equipment={id} draggable={false} />
}

const partIcons: Readonly<Record<PartKind, string>> = {
  optic: iconOptic,
  muzzle: iconMuzzle,
  underbarrel: iconUnderbarrel,
  sensor: iconSensor,
  magazine: iconMagazine,
  fmj: iconFmj,
  'rapid-fire': iconRapidFire,
  grip: iconGrip,
  ammo: iconAmmo,
  akimbo: iconAkimbo,
}

/** A part's picture for a gunsmith rail slot. The slot names the part beside it, so the picture is decorative. */
export function PartIcon({ kind }: { readonly kind: PartKind }) {
  return <img className="art-part-icon" src={partIcons[kind]} alt="" data-kind={kind} draggable={false} />
}

/**
 * The melee slot: a knife with the fallback model's name on the blade. The viewBox stays 500 wide, so the engraving's
 * 15-unit font is as big on screen as it was on the line-art knife. (272, 44) is on the flat of the rendered blade.
 */
export function Knife({ model }: { readonly model: ModelAlias }) {
  return (
    <svg className="art art-knife" viewBox="0 0 500 107" role="img" aria-label={`Knife, ${model}`}>
      <image href={knife} width={500} height={107} />
      <text className="art-engraving" x={272} y={44}>
        {model.toUpperCase()}
      </text>
    </svg>
  )
}
