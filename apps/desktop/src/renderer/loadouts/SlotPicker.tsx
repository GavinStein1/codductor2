import type { BuildItem } from '@loadout/core/ipc'
import { MAX_ATTACHMENTS, type Catalog, type Loadout } from '@loadout/core/schema'
import { useLayoutEffect, useRef, type ReactNode } from 'react'
import '../gunsmith/gunsmith.css'
import { FocusBar } from '../menu/MenuList.js'
import type { Notice } from '../menu/menu.js'
import { Prompts } from '../menu/MenuScreen.js'
import type { Hints } from './loadoutsReducer.js'
import { barOf, benchmarks, type ModelStats } from './modelStats.js'
import { effortName, inBuilds, pickerView, registry, stepTune, type Picker, type PickerView, type TuneRow } from './slotEditors.js'

type Props = {
  readonly picker: Picker
  readonly catalog: Catalog
  /** The class as shown, which the picker previews the focused option on. */
  readonly loadout: Loadout
  /** Null until main lists them. Only the lead model picker shows them. */
  readonly builds: ReadonlyArray<BuildItem> | null
  /** The focused option's picture, as the class would show it. */
  readonly art: ReactNode
  readonly hints: Hints
  /** The builds column's foot: an armed delete, or the last command's notice. */
  readonly note: Notice | null
  readonly onChange: (picker: Picker) => void
  /** Equips the focused option, with the focused build when the builds column has one. */
  readonly onEquip: () => void
  /** Saves the class's mounts as a new build. */
  readonly onNewBuild: () => void
}

const skillName = (skill: string) => skill.replace(/-/g, ' ').toUpperCase()
const permissionName = (mode: string) => mode.replace(/([a-z])([A-Z])/g, '$1 $2').toUpperCase()

/** One tune row: its label, ‹ and › to step it, and the value. A click on the row focuses it. */
function StepRow(props: { label: string; value: string; focused: boolean; row: string; onFocus: () => void; onStep: (by: 1 | -1) => void }) {
  const step = (by: 1 | -1) => (e: { stopPropagation: () => void }) => {
    e.stopPropagation()
    props.onStep(by)
  }
  return (
    <div className={props.focused ? 'lo-edit-row focused' : 'lo-edit-row'} data-row={props.row} onClick={props.onFocus}>
      <span className="lo-edit-label">{props.label}</span>
      <button className="lo-step" tabIndex={-1} aria-label={`Previous ${props.label}`} onClick={step(-1)}>
        ‹
      </button>
      <span className="lo-edit-value">{props.value}</span>
      <button className="lo-step" tabIndex={-1} aria-label={`Next ${props.label}`} onClick={step(1)}>
        ›
      </button>
    </div>
  )
}

const dollars = (n: number) => `$${n < 1 ? n.toFixed(2) : n}`
const tokens = (n: number) => (n >= 1_000_000 ? `${n / 1_000_000}M` : `${n / 1000}K`)

/** A model's cost and context as text, then each benchmark as a bar against the best model's score, or a gap's note. */
function Stats({ stats }: { stats: ModelStats }) {
  return (
    <div className="lo-mstats">
      <div className="lo-mstat" data-stat="cost">
        <span className="lo-mstat-label">COST</span>
        <span className="lo-mstat-value">
          {dollars(stats.price.input)} IN · {dollars(stats.price.output)} OUT / MTOK
        </span>
      </div>
      <div className="lo-mstat" data-stat="context">
        <span className="lo-mstat-label">CONTEXT</span>
        <span className="lo-mstat-value">{tokens(stats.context)} TOKENS</span>
      </div>
      {benchmarks.map((b) => {
        const score = stats.scores[b]
        return (
          <div key={b} className="lo-mstat" data-stat={b}>
            <span className="lo-mstat-label">{b}</span>
            {score === null ? (
              <span className="lo-mstat-none">NOT PUBLISHED</span>
            ) : (
              <div className="lo-mstat-bar">
                <div style={{ width: `${barOf(b, score) * 100}%` }} />
              </div>
            )}
          </div>
        )
      })}
    </div>
  )
}

/**
 * The lead model picker's builds, under the models in the column: + NEW BUILD, then each build with its mount count.
 * A build that breaks a rule is dimmed, and the focused build's mounts and rule show at the column's foot. A click
 * focuses a row, and a click on the focused row does what Return does.
 */
function BuildsColumn(props: { picker: Picker; view: PickerView; loading: boolean; onChange: (picker: Picker) => void; onEquip: () => void; onNewBuild: () => void }) {
  const { picker, view } = props
  const focus = picker.focus
  const at = inBuilds(focus) ? focus.row : -1
  const field = useRef<HTMLInputElement>(null)
  const renaming = focus._tag === 'renaming'
  useLayoutEffect(() => {
    field.current?.focus({ preventScroll: true })
    field.current?.select()
  }, [renaming])
  const click = (row: number, chosen: () => void) => () => (row === at && focus._tag === 'builds' ? chosen() : props.onChange({ ...picker, focus: { _tag: 'builds', row } }))
  return (
    <div className={`lo-builds${at >= 0 ? ' focused' : ''}`} data-focus={focus._tag}>
      <div className="lo-builds-head">
        <span>BUILDS · ANY MODEL</span>
        <span className="lo-builds-saved">{props.loading ? 'LOADING' : `${view.builds.length - 1} SAVED`}</span>
      </div>
      {view.builds.map((row, i) => {
        if (row._tag === 'new')
          return (
            <div key="new" className={i === at ? 'mw2-row lo-build-new selected focused' : 'mw2-row lo-build-new'} data-build="new" onClick={click(i, props.onNewBuild)}>
              {i === at && <FocusBar />}
              <span className="mw2-row-label">+ NEW BUILD</span>
            </div>
          )
        const { build, problem } = row.item
        const cls = ['mw2-row', 'lo-build', i === at && 'selected focused', problem !== null && 'dimmed', i === at && focus._tag === 'deleting' && 'armed']
        return (
          <div key={build.id} className={cls.filter(Boolean).join(' ')} data-build={build.id} onClick={click(i, props.onEquip)}>
            {i === at && <FocusBar />}
            <span className="gs-skill-side lo-build-count">
              {build.attachments.length} OF {MAX_ATTACHMENTS}
            </span>
            {renaming && i === at ? (
              <input
                ref={field}
                className="lo-build-field"
                aria-label="Build name"
                value={focus.text}
                spellCheck={false}
                onChange={(e) => props.onChange({ ...picker, focus: { ...focus, text: e.target.value } })}
              />
            ) : (
              <span className="mw2-row-label lo-build-name">{build.name.toUpperCase()}</span>
            )}
          </div>
        )
      })}
    </div>
  )
}

/** The column's foot: the last command's notice, else the focused build's mounts and rule, else what a build is. */
function BuildsFoot({ view, picker, mounts, note }: { view: PickerView; picker: Picker; mounts: number; note: Notice | null }) {
  if (note !== null)
    return (
      <div className={`mw2-notice lo-builds-notice ${note.tone}`} role="status">
        {note.text}
      </div>
    )
  const row = inBuilds(picker.focus) ? view.builds[picker.focus.row] : undefined
  if (row?._tag === 'build') {
    const { build, problem } = row.item
    return (
      <>
        <div className="mw2-about-label">{build.name.toUpperCase()}</div>
        <div className="mw2-about-text lo-build-skills">{build.attachments.length === 0 ? 'No mounts.' : build.attachments.map(skillName).join(' · ')}</div>
        {problem !== null && <div className="mw2-notice refused lo-build-note">{problem}</div>}
      </>
    )
  }
  return (
    <>
      <div className="mw2-about-label">BUILDS</div>
      <div className="mw2-about-text lo-builds-about">
        A build is a saved set of mounts that works on any model. Equip one with the model, or keep this class’s {mounts} mounts.
      </div>
    </>
  )
}

/**
 * A slot's list, in the loadouts screen's body, as artboard 9 draws it: every option that fits the slot with the
 * equipped one marked, the focused option previewed against the class, and the model's tune rows beside it.
 */
export function SlotPicker({ picker, catalog, loadout, builds, art, hints, note, onChange, onEquip, onNewBuild }: Props) {
  const entry = registry[picker.slot]
  const view = pickerView(picker, catalog, loadout, builds ?? [])
  const { options, focused, rows, tune } = view
  const tuning = picker.focus._tag === 'tune' ? picker.focus.row : null

  const listRef = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    listRef.current?.querySelector('.gs-skill.selected')?.scrollIntoView({ block: 'nearest' })
  }, [picker.cursor])

  const tuneValue: Record<TuneRow, string> = { effort: effortName[tune.effort], count: `× ${tune.count}`, permissions: permissionName(tune.permissions) }

  return (
    <div className="lo-picker" data-picker={picker.slot}>
      <div className="mw2-column lo-pick-col">
        <header className="mw2-heading gs-head">
          <div className="mw2-label gs-crumbs">
            {loadout.name.toUpperCase()} · {entry.subtitle}
          </div>
          <h1 className="mw2-title">{entry.title}</h1>
        </header>
        <div ref={listRef} className={`mw2-list gs-list lo-pick-list${picker.focus._tag === 'list' ? ' focused' : ''}`} role="listbox">
          {options.map((o, i) => {
            const selected = i === picker.cursor
            const tunes = selected && rows.length > 0
            const cls = ['mw2-row', 'gs-skill', selected && 'selected', selected && picker.focus._tag === 'list' && 'focused', o.equipped && 'lo-pick-equipped', o.value === null && 'lo-pick-none']
            return (
              <div
                key={o.value ?? 'none'}
                role="option"
                aria-selected={selected}
                className={cls.filter(Boolean).join(' ')}
                data-option={o.value ?? 'none'}
                // A click moves the cursor. A click on the focused row equips it, as Return does.
                onClick={() => (selected && picker.focus._tag === 'list' ? onEquip() : onChange({ ...picker, cursor: i, focus: { _tag: 'list' } }))}
              >
                {selected && <FocusBar />}
                {tunes && <span className="lo-pick-tune">{rows.map((r) => tuneValue[r]).join(' · ')}</span>}
                <span className="gs-skill-side">{o.note ?? (tunes ? 'T TUNE' : '')}</span>
                <span className="mw2-row-label gs-skill-name">{o.label}</span>
              </div>
            )
          })}
        </div>
        {view.builds.length > 0 && (
          <>
            <div className="mw2-rule" role="separator" />
            <BuildsColumn picker={picker} view={view} loading={builds === null} onChange={onChange} onEquip={onEquip} onNewBuild={onNewBuild} />
          </>
        )}
        <div className="mw2-about">
          {view.builds.length > 0 ? (
            <BuildsFoot view={view} picker={picker} mounts={loadout.primary.attachments.length} note={note} />
          ) : (
            <>
              <div className="mw2-about-label lo-pick-count">
                {picker.cursor + 1} / {options.length}
              </div>
              {note !== null && (
                <div className={`mw2-notice ${note.tone}`} role="status">
                  {note.text}
                </div>
              )}
            </>
          )}
        </div>
      </div>

      <div className="mw2-side gs-detail">
        <div className="mw2-primary-head">
          <div className="gs-name-block">
            <div className="mw2-label gs-chip">
              › {entry.title} · PREVIEW{view.build !== null && ` · WITH ${view.build.name.toUpperCase()}`}
            </div>
            <div className="mw2-primary-name gs-name">{focused.label}</div>
          </div>
          {rows.includes('effort') && (
            <div className="mw2-effort">
              <div className="mw2-label">EFFORT</div>
              <div className="mw2-effort-value">{tuneValue.effort}</div>
            </div>
          )}
        </div>
        <div className="gs-gun">{art}</div>
        {focused.stats !== null && <Stats stats={focused.stats} />}
        <div className="mw2-fill" />
        <div className="mw2-panel lo-pick-panel">
          <div className="lo-compare">
            <div className="lo-compare-label">{entry.title} · IF YOU EQUIP THIS</div>
            {view.compare.map(({ field, was, now, struck }) => (
              <div key={field} className="lo-compare-row" data-field={field}>
                <span className="lo-compare-field">{field}</span>
                <span className={struck ? 'lo-compare-was changed' : 'lo-compare-was'}>{was}</span>
                <span className={now === null ? 'lo-compare-now kept' : 'lo-compare-now'}>{now ?? 'KEPT'}</span>
              </div>
            ))}
          </div>
          {rows.length > 0 && (
            <>
              <div className="mw2-panel-split" />
              <div className={`lo-tune${tuning === null ? '' : ' focused'}`}>
                <div className="lo-tune-head">
                  <span>TUNE · {focused.label}</span>
                  <span>{tuning === null ? 'T TO ENTER' : 'T BACK TO LIST'}</span>
                </div>
                {rows.map((r) => (
                  <StepRow
                    key={r}
                    row={r}
                    label={r.toUpperCase()}
                    value={tuneValue[r]}
                    focused={tuning === r}
                    onFocus={() => onChange({ ...picker, focus: { _tag: 'tune', row: r } })}
                    onStep={(by) => onChange({ ...stepTune(picker, r, by, view), focus: { _tag: 'tune', row: r } })}
                  />
                ))}
              </div>
            </>
          )}
        </div>
      </div>

      <Prompts hints={hints} className="gs-hints" />
    </div>
  )
}
