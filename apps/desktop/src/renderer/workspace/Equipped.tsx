import { type FileChange, totals, type WorkspaceId, type WorkspaceItem } from '@loadout/core/ipc'
import type { Secondary } from '@loadout/core/schema'
import { useEffect, useMemo, useState } from 'react'
import { Weapon } from '../art/Art.js'
import { kitOf } from '../art/kit.js'
import { invoke } from '../bridge.js'
import type { Model } from '../chatReducer.js'
import { meters, rail, totalLabel, unpricedNote } from './equippedModel.js'

/** The worktree's changed files, read again every second and a half like the sidebar's list. */
function useChanges(workspaceId: WorkspaceId) {
  const [files, setFiles] = useState<ReadonlyArray<FileChange>>([])
  useEffect(() => {
    let open = true
    setFiles([])
    const read = () =>
      invoke({ _tag: 'workspaces.changes', workspaceId }).then(
        (r) => open && r.ok && setFiles(r.value),
        () => {},
      )
    void read()
    const timer = setInterval(read, 1500)
    return () => {
      open = false
      clearInterval(timer)
    }
  }, [workspaceId])
  return files
}

function Counts({ added, removed }: { added: number; removed: number }) {
  return (
    <div className="counts">
      {(added > 0 || removed === 0) && <span className="added">+{added}</span>}
      {added > 0 && removed > 0 && ' '}
      {removed > 0 && <span className="removed">−{removed}</span>}
    </div>
  )
}

function SecondarySlot({ slot, secondary }: { slot: string; secondary: Secondary | null }) {
  return (
    <div className="eq-secondary">
      <div className="eq-slot">{slot}</div>
      <div className="eq-secondary-model">{secondary === null ? '—' : `${secondary.model} × ${secondary.count}`}</div>
    </div>
  )
}

/** The right-hand panel's EQUIPPED tab: the class's rail with fired mounts, its secondaries, ammo used, and the worktree's changes. */
export function Equipped({ workspace, model }: { workspace: WorkspaceItem; model: Model }) {
  const { loadout } = workspace
  const mounts = useMemo(() => rail(loadout.primary.attachments, model.entries), [loadout, model.entries])
  const files = useChanges(workspace.id)
  const { added, removed } = totals(files)
  return (
    <div className="equipped">
      <section className="eq-group">
        <div className="eq-head">
          <div className="label">Equipped</div>
          <div className="label eq-class">{loadout.name}</div>
        </div>
        <div className="eq-primary">
          <div className="eq-primary-head">
            <div className="eq-model">{loadout.primary.model}</div>
            <div className="eq-effort">Effort {loadout.primary.effort}</div>
          </div>
          <div className="eq-gun">
            <Weapon weapon={kitOf(loadout).primary} size="thumb" />
          </div>
          <div className="eq-rail">
            {mounts.mounts.map((m) => (
              <div key={m.skill} className={m.fired ? 'eq-mount fired' : 'eq-mount'} title={m.skill} data-mount={m.skill} data-fired={m.fired} />
            ))}
            {Array.from({ length: mounts.empty }, (_, i) => (
              <div key={i} className="eq-mount empty" />
            ))}
          </div>
          <div className="eq-fired">
            {mounts.fired} of {mounts.mounts.length} mounts fired
          </div>
        </div>
        <div className="eq-secondaries">
          <SecondarySlot slot="Secondary weapon 1" secondary={loadout.secondary1} />
          <SecondarySlot slot="Secondary weapon 2" secondary={loadout.secondary2} />
        </div>
      </section>
      <section className="eq-group eq-ammo">
        <div className="eq-head">
          <div className="label">Ammo</div>
          <div
            className="label eq-total"
            data-total={model.ammo?.totalCostUsd ?? 0}
            data-unpriced={model.ammo?.unpricedStops ?? 0}
            title={unpricedNote(model.ammo) ?? undefined}
          >
            {totalLabel(model.ammo)}
          </div>
        </div>
        {meters(loadout.ammo, model.ammo).map((m) => (
          <div key={m.name} className="eq-meter" data-meter={m.name} data-percent={m.percent ?? ''}>
            <div className="eq-meter-name">{m.name}</div>
            <div className="eq-track">{m.percent !== null && <div className="eq-fill" style={{ width: `${m.percent}%` }} />}</div>
            <div className="eq-meter-value">{m.label}</div>
          </div>
        ))}
      </section>
      <section className="eq-changes">
        <div className="eq-head">
          <div className="label">
            Changes · {files.length} {files.length === 1 ? 'file' : 'files'}
          </div>
          <Counts added={added} removed={removed} />
        </div>
        {files.map((f) => (
          <div key={f.path} className="eq-file" data-file={f.path}>
            <div className="eq-path">{f.path}</div>
            <Counts added={f.added} removed={f.removed} />
          </div>
        ))}
      </section>
    </div>
  )
}
