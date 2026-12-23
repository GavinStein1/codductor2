import type { Loadout } from '@loadout/core/schema'
import type { ReactNode } from 'react'
import { Equipment, Knife, OperatorPortrait, Weapon } from '../art/Art.js'
import { kitOf } from '../art/kit.js'
import { ClassRecordBlock } from '../CombatRecord.js'
import { tileView, type Tile } from '../loadouts/loadoutsReducer.js'

const skillName = (skill: string) => skill.replace(/-/g, ' ').toUpperCase()

export function slotArt(loadout: Loadout, tile: Tile, size: 'hero' | 'tile'): ReactNode | null {
  const kit = kitOf(loadout)
  switch (tile) {
    case 'primary':
      return <Weapon weapon={kit.primary} size={size} />
    case 'secondary1':
    case 'secondary2': {
      const weapon = kit[tile]
      return weapon === null ? null : <Weapon weapon={weapon} size={size} />
    }
    case 'melee':
      return kit.melee === null ? null : <Knife model={kit.melee} />
    case 'tactical':
    case 'lethal': {
      const id = kit[tile]
      return id === null ? null : <Equipment id={id} />
    }
    case 'operator':
      return <OperatorPortrait pack={kit.operator} />
    case 'ammo':
      return null
  }
}

function valueOf(loadout: Loadout, tile: Tile): string {
  const view = tileView(loadout, tile)
  if (view.values.length === 0) return 'NONE'
  return [view.values.join(' · '), view.effort].filter((v) => v !== null).join(' ')
}

function labelOf(loadout: Loadout, tile: Tile): string {
  const view = tileView(loadout, tile)
  return view.count === null ? view.label : `${view.label} · ×${view.count}`
}

const at = (tile: Tile, focused: Tile | null) => (tile === focused ? 'focused' : '')

function Sidearm({ loadout, tile, focused }: { loadout: Loadout; tile: Tile; focused: Tile | null }) {
  return (
    <div className={`mw2-sidearm ${at(tile, focused)}`} data-slot={tile}>
      <div className="mw2-sidearm-art">{slotArt(loadout, tile, 'tile')}</div>
      <div className="mw2-small-label">{labelOf(loadout, tile)}</div>
      <div className="mw2-sidearm-value">{valueOf(loadout, tile)}</div>
    </div>
  )
}

function Framed({ loadout, tile, focused }: { loadout: Loadout; tile: Tile; focused: Tile | null }) {
  const art = slotArt(loadout, tile, 'tile')
  return (
    <div className={`mw2-framed ${at(tile, focused)}`} data-slot={tile}>
      <div className={`mw2-frame mw2-frame-${tile}`}>{art}</div>
      <div className="mw2-framed-text">
        <div className="mw2-small-label">{labelOf(loadout, tile)}</div>
        <div className="mw2-framed-value">{valueOf(loadout, tile)}</div>
      </div>
    </div>
  )
}

type Props = {
  readonly loadout: Loadout
  readonly focused: Tile | null
  readonly ammoEditor?: ReactNode
}

export function ClassSummary({ loadout, focused, ammoEditor }: Props) {
  const primary = tileView(loadout, 'primary')
  const ammoView = tileView(loadout, 'ammo')
  const { attachments } = loadout.primary
  return (
    <div className="mw2-summary" data-class={loadout.id}>
      <div className={`mw2-primary ${at('primary', focused)}`} data-slot="primary">
        <div className="mw2-primary-head">
          <div>
            <div className="mw2-label">{primary.label}</div>
            <div className="mw2-primary-name">{primary.values.join(' · ')}</div>
          </div>
          <div className="mw2-effort">
            <div className="mw2-label">EFFORT</div>
            <div className="mw2-effort-value">{primary.effort}</div>
          </div>
        </div>
        <div className="mw2-primary-gun">{slotArt(loadout, 'primary', 'hero')}</div>
        <div className="mw2-attachments">
          <div className="mw2-attachments-head">
            <span className="mw2-label">ATTACHMENTS</span>
            <span className="mw2-mounted">{primary.detail}</span>
          </div>
          <div className="mw2-pips">
            {Array.from({ length: 10 }, (_, i) => (
              <div key={i} className={i < attachments.length ? 'mw2-pip on' : 'mw2-pip'} />
            ))}
          </div>
          <div className="mw2-skills">{attachments.length === 0 ? 'NO SKILLS MOUNTED' : attachments.map(skillName).join(' · ')}</div>
        </div>
      </div>
      <div className="mw2-fade-rule" />
      <div className="mw2-three">
        <Sidearm loadout={loadout} tile="secondary1" focused={focused} />
        <Sidearm loadout={loadout} tile="secondary2" focused={focused} />
        <Sidearm loadout={loadout} tile="melee" focused={focused} />
      </div>
      <div className="mw2-three mw2-three-framed">
        <Framed loadout={loadout} tile="operator" focused={focused} />
        <Framed loadout={loadout} tile="tactical" focused={focused} />
        <Framed loadout={loadout} tile="lethal" focused={focused} />
      </div>
      <div className="mw2-fill" />
      <div className={`mw2-panel ${at('ammo', focused)}`}>
        <div className="mw2-ammo" data-slot="ammo">
          <div className="mw2-panel-label">{ammoView.label}</div>
          {ammoEditor ?? (
            <div className="mw2-panel-values">
              {ammoView.values.length === 0 ? <span className="mw2-none">NO LIMITS</span> : ammoView.values.map((v) => <span key={v}>{v}</span>)}
            </div>
          )}
        </div>
        <div className="mw2-panel-split" />
        <ClassRecordBlock id={loadout.id} />
      </div>
    </div>
  )
}
