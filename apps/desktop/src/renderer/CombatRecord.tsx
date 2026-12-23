import type { Reply } from '@loadout/core/ipc'
import type { LoadoutId, SkillName } from '@loadout/core/schema'
import { useEffect, useState } from 'react'
import { describeError, invoke, type Outcome } from './bridge.js'
import { classView, skillView } from './recordView.js'

type RecordCommand = { readonly _tag: 'record.forClass'; readonly id: LoadoutId } | { readonly _tag: 'record.forSkill'; readonly skill: SkillName }

/** Asks main for a record whenever the command changes. Null until main answers. An answer to an older command is dropped. */
function useRecord<C extends RecordCommand>(command: C): Outcome<Reply<C['_tag']>> | null {
  const [outcome, setOutcome] = useState<{ readonly key: string; readonly outcome: Outcome<Reply<C['_tag']>> } | null>(null)
  const key = JSON.stringify(command)
  useEffect(() => {
    let current = true
    void invoke(command).then((o) => current && setOutcome({ key, outcome: o }))
    return () => {
      current = false
    }
  }, [key])
  return outcome?.key === key ? outcome.outcome : null
}

/** Artboard 6: deploys, merged, and average cost for the selected class. */
export function ClassRecordBlock({ id }: { readonly id: LoadoutId }) {
  const outcome = useRecord({ _tag: 'record.forClass', id })
  const view = outcome?.ok === true ? classView(outcome.value) : null
  return (
    <div className="lo-record" data-record={outcome === null ? 'loading' : (view?._tag ?? 'failed')}>
      <div className="lo-record-label">COMBAT RECORD · THIS CLASS</div>
      {outcome !== null && !outcome.ok && <div className="lo-record-note">{describeError(outcome.error)}</div>}
      {view?._tag === 'no-deploys' && <div className="lo-record-note">NO DEPLOYS YET</div>}
      {view?._tag === 'figures' && (
        <>
          <div className="lo-stat" data-stat="deploys">
            <div className="lo-stat-value">{view.figures.deploys}</div>
            <div className="lo-stat-label">DEPLOYS</div>
          </div>
          <div className="lo-stat" data-stat="merged">
            {/* Green says merged, so an unknown dash stays plain. */}
            <div className={view.figures.merged === '—' ? 'lo-stat-value' : 'lo-stat-value merged'}>{view.figures.merged}</div>
            <div className="lo-stat-label">MERGED</div>
          </div>
          <div className="lo-stat" data-stat="cost">
            <div className="lo-stat-value">{view.figures.averageCost}</div>
            <div className="lo-stat-label">AVG COST</div>
          </div>
        </>
      )}
    </div>
  )
}

/** Artboard 7: the skill's fire rate as a mount, over every class. */
export function SkillRecordBlock({ skill }: { readonly skill: SkillName }) {
  const outcome = useRecord({ _tag: 'record.forSkill', skill })
  const view = outcome?.ok === true ? skillView(outcome.value) : null
  return (
    <div className="gs-record" data-record={outcome === null ? 'loading' : (view?._tag ?? 'failed')}>
      <div className="gs-record-label">COMBAT RECORD · ALL CLASSES</div>
      {outcome !== null && !outcome.ok && <div className="gs-record-note">{describeError(outcome.error)}</div>}
      {view?._tag === 'no-deploys' && <div className="gs-record-note">NO DEPLOYS YET</div>}
      {view?._tag === 'figures' && (
        <div className="gs-record-row" data-stat="fire-rate">
          <div className="gs-record-name">FIRE RATE</div>
          <div className="gs-record-bar">
            <div style={{ width: `${view.figures.bar * 100}%` }} />
          </div>
          <div className="gs-record-value">{view.figures.fireRate}</div>
        </div>
      )}
    </div>
  )
}
