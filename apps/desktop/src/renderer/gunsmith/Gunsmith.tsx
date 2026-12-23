import { MAX_ATTACHMENTS, SkillName, type Loadout, type LoadoutId } from '@loadout/core/schema'
import { useEffect, useLayoutEffect, useReducer, useRef } from 'react'
import { PartIcon, partName, Weapon } from '../art/Art.js'
import { assignParts, kitOf } from '../art/kit.js'
import { invoke } from '../bridge.js'
import { SkillRecordBlock } from '../CombatRecord.js'
import { effortName } from '../loadouts/slotEditors.js'
import { FocusBar } from '../menu/MenuList.js'
import { Backdrop, Prompts } from '../menu/MenuScreen.js'
import {
  hintsFor,
  init,
  keymap,
  keyOf,
  listCount,
  nextMount,
  shown,
  skillList,
  tabs,
  update,
  type Model,
  type Region,
} from './gunsmithReducer.js'
import { controller } from './gunsmithController.js'
import './gunsmith.css'

type Props = {
  /** The class to open, as the loadouts screen listed it. */
  readonly start: Loadout
  /** Back to the loadouts screen, with this class selected. */
  readonly onClose: (select: LoadoutId) => void
}

const two = (n: number) => String(n).padStart(2, '0')
const skillName = (skill: string) => skill.replace(/-/g, ' ').toUpperCase()

/** The skill the detail column shows: the list row, or on the rail the mounted skill. */
function detailOf(model: Model): { readonly name: string; readonly description?: string; readonly mount: number | null } | null {
  const { focus, catalog } = model
  if (focus.region === 'rail') {
    const name = shown(model).primary.attachments[focus.mount]
    if (name === undefined) return null
    const description = catalog?.skills.find((s) => s.name === name)?.description
    return { name, mount: focus.mount, ...(description !== undefined && { description }) }
  }
  const row = skillList(model)[focus.skill]
  return row === undefined ? null : { name: row.name, mount: row.mount, ...(row.description !== undefined && { description: row.description }) }
}

export function Gunsmith({ start, onClose }: Props) {
  const [model, dispatch] = useReducer(update, undefined, () => init(start))

  const { load, perform } = controller({ dispatch, invoke, onClose })
  useEffect(load, [])

  const latest = useRef(model)
  latest.current = model
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const key = keyOf(e)
      if (key === null) return
      const m = latest.current
      const action = keymap(m, key)
      if (action === null) return
      e.preventDefault()
      perform(m, action)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  const list = skillList(model)
  const listRef = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    listRef.current?.querySelector('.gs-skill.selected')?.scrollIntoView({ block: 'nearest' })
  }, [model.focus.skill, model.focus.tab])

  const { focus } = model
  const loadout = shown(model)
  const { attachments } = loadout.primary
  const next = nextMount(model)
  const detail = detailOf(model)
  const count = listCount(model)
  /** On a free row the rail previews the mount it would go on. A mounted row already has one. */
  const previewing = focus.region === 'skills' && list[focus.skill]?.mount === null
  const weapon = kitOf(loadout).primary
  const partOf = new Map<string, (typeof weapon.parts)[number]['kind']>(weapon.parts.map((p) => [p.skill, p.kind]))
  /** The part the selected free row would take if it were mounted next. */
  const previewPart = previewing && next !== null && detail !== null ? (assignParts([...attachments, SkillName.make(detail.name)]).at(-1)?.kind ?? null) : null
  const focusOn = (region: Region, patch: Partial<typeof focus> = {}) => () => dispatch({ _tag: 'focused', focus: { ...focus, region, ...patch } })
  const on = (region: Region) => (focus.region === region ? ' focused' : '')

  return (
    <Backdrop screen="gunsmith" className="gunsmith" classId={loadout.id}>
      <div className="mw2-column gs-column">
        <header className="mw2-heading gs-head">
          <div className="mw2-label gs-crumbs">
            CREATE A CLASS · {loadout.name.toUpperCase()} · {loadout.primary.model.toUpperCase()}
            {loadout.source === 'builtin' && <span className="gs-readonly"> · BUILT IN · READ-ONLY</span>}
          </div>
          <h1 className="mw2-title">SELECT ATTACHMENT</h1>
        </header>
        <div className="gs-tabs" role="tablist">
          {tabs(model).map((tab) => (
            <div
              key={tab}
              role="tab"
              aria-selected={tab === focus.tab}
              className={tab === focus.tab ? 'gs-tab active' : 'gs-tab'}
              data-tab={tab}
              onClick={focusOn('skills', { tab, skill: 0 })}
            >
              {tab.toUpperCase()}
              {tab === focus.tab && ` ${count.total}`}
            </div>
          ))}
        </div>
        <div ref={listRef} className={`mw2-list gs-list${on('skills')}`} role="listbox">
          {list.map((row, i) => {
            const selected = i === focus.skill
            const cls = ['mw2-row', 'gs-skill', row.mount !== null && 'mounted', selected && 'selected', selected && focus.region === 'skills' && 'focused']
            return (
              <div
                key={row.name}
                role="option"
                aria-selected={selected}
                className={cls.filter(Boolean).join(' ')}
                data-skill={row.name}
                data-mount={row.mount === null ? undefined : row.mount + 1}
                onClick={focusOn('skills', { skill: i })}
              >
                {selected && <FocusBar />}
                {row.mount !== null ? (
                  <span className="gs-skill-side">✓ MOUNT {two(row.mount + 1)}</span>
                ) : selected ? (
                  <span className="gs-skill-side">{next === null ? 'FULL' : `↵ MOUNT ${two(next + 1)}`}</span>
                ) : (
                  focus.tab === 'all' && <span className="gs-skill-side gs-skill-tag">{row.category.toUpperCase()}</span>
                )}
                <span className="mw2-row-label gs-skill-name">{skillName(row.name)}</span>
              </div>
            )
          })}
        </div>
        <div className="mw2-about gs-foot">
          {model.notice !== null && (
            <div className={`mw2-notice gs-notice ${model.notice.tone}`} role="status">
              {model.notice.text}
            </div>
          )}
          <div className="gs-count">
            {model.catalog === null ? (
              <span className="mw2-about-label">{model.loadError ?? 'LOADING SKILLS'}</span>
            ) : (
              <>
                <span className="mw2-about-label gs-tally">
                  {count.mounted} MOUNTED · {count.free} FREE
                </span>
                {count.total > 0 && (
                  <span className="gs-pos">
                    {two(count.position)} / {two(count.total)}
                  </span>
                )}
              </>
            )}
          </div>
        </div>
      </div>

      <div className="mw2-side gs-detail">
        <div className="mw2-primary-head">
          <div className="gs-name-block">
            <div className="mw2-label gs-chip">
              ◇ {detail?.mount == null ? '' : `MOUNT ${two(detail.mount + 1)} · `}CLAUDE FIRES IT WHEN THE TASK FITS
            </div>
            {detail === null ? (
              <div className="mw2-primary-name gs-name gs-empty">{focus.region === 'rail' ? `MOUNT ${two(focus.mount + 1)} EMPTY` : 'NO SKILL'}</div>
            ) : (
              <div className="mw2-primary-name gs-name">{skillName(detail.name)}</div>
            )}
          </div>
          <div className="mw2-effort">
            <div className="mw2-effort-value gs-mount">{next === null ? `ALL ${MAX_ATTACHMENTS} MOUNTED` : `MOUNT ${two(next + 1)}`}</div>
          </div>
        </div>
        {detail?.description !== undefined && <p className="gs-desc">{detail.description}</p>}
        <div className="gs-gun">
          <Weapon weapon={weapon} size="hero" />
        </div>
        <div className="gs-rail">
          <div className="mw2-attachments-head gs-rail-head">
            <span className="mw2-label gs-lead">
              {loadout.primary.model.toUpperCase()} · EFFORT {effortName[loadout.primary.effort]}
            </span>
            <span className="mw2-mounted">
              {attachments.length} OF {MAX_ATTACHMENTS} MOUNTED
            </span>
          </div>
          <div className={`gs-slots${on('rail')}`}>
            {Array.from({ length: MAX_ATTACHMENTS }, (_, i) => {
              const skill = attachments[i]
              const preview = previewing && i === next
              const cls = ['slot', skill !== undefined && 'filled', preview && 'preview', focus.region === 'rail' && i === focus.mount && 'selected']
              return (
                <div
                  key={i}
                  className={cls.filter(Boolean).join(' ')}
                  data-mount={i + 1}
                  data-skill={skill}
                  title={skill}
                  onClick={() => {
                    // A click on a filled mount unmounts it, as Backspace does there.
                    focusOn('rail', { mount: i })()
                    if (skill !== undefined) perform(latest.current, { _tag: 'edit', edit: { _tag: 'unmounted', mount: i } })
                  }}
                >
                  {two(i + 1)}
                  {skill !== undefined ? (
                    <>
                      <PartIcon kind={partOf.get(skill)!} />
                      <span className="gs-slot-part">{partName[partOf.get(skill)!]}</span>
                    </>
                  ) : (
                    preview &&
                    previewPart !== null && (
                      <>
                        <PartIcon kind={previewPart} />
                        <span className="gs-slot-part">{partName[previewPart]}</span>
                      </>
                    )
                  )}
                </div>
              )
            })}
          </div>
        </div>
        <div className="mw2-fill" />
        {detail !== null && (
          <div className="mw2-panel gs-panel">
            <SkillRecordBlock skill={SkillName.make(detail.name)} />
          </div>
        )}
      </div>

      <Prompts hints={hintsFor(model)} className="gs-hints" />
    </Backdrop>
  )
}
