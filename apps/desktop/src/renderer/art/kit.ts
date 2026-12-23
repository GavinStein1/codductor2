import { skillCategory, type Loadout, type McpServerName, type ModelAlias, type OperatorPack, type SkillCategory, type SkillName } from '@loadout/core/schema'

/** The ten places a part goes on a gun, in the order a skill takes a free one when none of its own is free. */
export const partKinds = ['optic', 'muzzle', 'underbarrel', 'sensor', 'magazine', 'fmj', 'rapid-fire', 'grip', 'ammo', 'akimbo'] as const
export type PartKind = (typeof partKinds)[number]

export const gunFamilies = ['opus', 'sonnet', 'haiku', 'fable'] as const
export type GunFamily = (typeof gunFamilies)[number]

export type EquipmentSlot = 'tactical' | 'lethal'
/** Each slot has its own four items, so a class's two servers never show the same one. */
export const equipmentSets = {
  tactical: ['flash', 'smoke', 'stim', 'sensor'],
  lethal: ['frag', 'c4', 'claymore', 'drone'],
} as const satisfies Record<EquipmentSlot, ReadonlyArray<string>>
export type EquipmentId = (typeof equipmentSets)[EquipmentSlot][number]

export type Part = { readonly skill: SkillName; readonly kind: PartKind }
/** `family` is null for a model that names no known family, which draws the unmarked rifle. */
export type Weapon = { readonly family: GunFamily | null; readonly parts: ReadonlyArray<Part> }

/** What a class looks like. Screens draw this and choose no pictures of their own. */
export type Kit = {
  readonly operator: OperatorPack
  readonly primary: Weapon
  readonly secondary1: Weapon | null
  readonly secondary2: Weapon | null
  readonly melee: ModelAlias | null
  readonly tactical: EquipmentId | null
  readonly lethal: EquipmentId | null
}

/** The part each known skill takes when it is free, by the skill's name without a plugin prefix. */
const signature: Readonly<Record<string, PartKind>> = {
  'code-review': 'optic',
  'security-review': 'sensor',
  simplify: 'muzzle',
  'pr-review-loop': 'rapid-fire',
  'deep-research': 'optic',
  'built-in-browser': 'sensor',
  'chrome-browser': 'sensor',
  'computer-use': 'underbarrel',
  dataviz: 'akimbo',
  'artifact-design': 'grip',
  'artifact-diagramming': 'grip',
  pdf: 'magazine',
  docx: 'magazine',
  xlsx: 'magazine',
  pptx: 'magazine',
  docs: 'magazine',
  run: 'underbarrel',
  loop: 'ammo',
  schedule: 'ammo',
  'claude-api': 'rapid-fire',
  'skill-creator': 'fmj',
  'update-config': 'fmj',
}

/** Where a skill looks next when its own part is taken or it has none. Then it takes the first free part of all. */
const categoryParts: Readonly<Record<SkillCategory, ReadonlyArray<PartKind>>> = {
  quality: ['optic', 'sensor', 'muzzle', 'rapid-fire'],
  research: ['sensor', 'optic', 'underbarrel'],
  design: ['akimbo', 'grip', 'fmj'],
  files: ['magazine', 'ammo', 'fmj'],
  build: ['underbarrel', 'rapid-fire', 'muzzle', 'fmj'],
  meta: ['akimbo', 'grip', 'ammo'],
  other: [],
}

/**
 * One distinct part for each mount, in mount order. First every skill whose own part is free claims it, so a skill
 * falling back never takes a part a later skill names as its own. Then the rest take their category's first free part,
 * then the first free part of all. There are as many parts as mounts allowed, so every mount gets one.
 */
export function assignParts(attachments: ReadonlyArray<SkillName>): ReadonlyArray<Part> {
  const taken = new Set<PartKind>()
  const own = attachments.map((skill) => {
    const kind = signature[skill.slice(skill.lastIndexOf(':') + 1)]
    if (kind === undefined || taken.has(kind)) return null
    taken.add(kind)
    return kind
  })
  return attachments.flatMap((skill, i) => {
    const kind = own[i] ?? categoryParts[skillCategory(skill)].find((k) => !taken.has(k)) ?? partKinds.find((k) => !taken.has(k))
    if (kind === undefined) return []
    taken.add(kind)
    return [{ skill, kind }]
  })
}

/** The family a model alias names, such as `opus` for `claude-opus-5-5`, or null when it names none. */
export const gunFamily = (alias: ModelAlias): GunFamily | null => gunFamilies.find((family) => alias.toLowerCase().includes(family)) ?? null

/** 32-bit FNV-1a, so a server's item stays the same across screens and launches. */
function fnv1a(text: string): number {
  let hash = 0x811c9dc5
  for (let i = 0; i < text.length; i++) hash = Math.imul(hash ^ text.charCodeAt(i), 0x01000193)
  return hash >>> 0
}

/** The item a server shows in a slot: one of the slot's four, picked by its name. */
export function equipmentFor(server: McpServerName, slot: EquipmentSlot): EquipmentId {
  const set = equipmentSets[slot]
  return set[fnv1a(server) % set.length]!
}

const weapon = (model: ModelAlias, attachments: ReadonlyArray<SkillName> = []): Weapon => ({ family: gunFamily(model), parts: assignParts(attachments) })

export function kitOf(loadout: Loadout): Kit {
  return {
    operator: loadout.operator.pack,
    primary: weapon(loadout.primary.model, loadout.primary.attachments),
    secondary1: loadout.secondary1 === null ? null : weapon(loadout.secondary1.model),
    secondary2: loadout.secondary2 === null ? null : weapon(loadout.secondary2.model),
    melee: loadout.melee,
    tactical: loadout.tactical === null ? null : equipmentFor(loadout.tactical, 'tactical'),
    lethal: loadout.lethal === null ? null : equipmentFor(loadout.lethal, 'lethal'),
  }
}
