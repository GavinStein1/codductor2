import { useLayoutEffect, useRef } from 'react'
import { ammoLimits, limitInput, type AmmoEditor as Editor, type AmmoLimit } from './slotEditors.js'

type Props = {
  readonly editor: Editor
  readonly onChange: (editor: Editor) => void
  readonly onType: (limit: AmmoLimit, text: string) => void
  readonly onCommit: () => void
  readonly onCancel: () => void
}

const limitLabel: Record<AmmoLimit, readonly [string, string]> = { dollars: ['DOLLARS', '$'], turns: ['TURNS', ''], minutes: ['MINUTES', ''] }

/** The ammo editor, in the hero: one typed field per limit. */
export function AmmoEditor({ editor, onChange, onType, onCommit, onCancel }: Props) {
  const inputs = useRef<Partial<Record<AmmoLimit, HTMLInputElement | null>>>({})
  // The model owns focus: the focused limit's field takes the caret.
  useLayoutEffect(() => {
    inputs.current[editor.row]?.focus({ preventScroll: true })
  }, [editor.row])

  return (
    <div className="lo-editor" data-editor="ammo">
      {ammoLimits.map((limit) => {
        const [label, prefix] = limitLabel[limit]
        return (
          <label key={limit} className={editor.row === limit ? 'lo-edit-row focused' : 'lo-edit-row'} data-row={limit}>
            <span className="lo-edit-label">{label}</span>
            {prefix !== '' && <span className="lo-edit-value">{prefix}</span>}
            <input
              ref={(el) => {
                inputs.current[limit] = el
              }}
              className="lo-edit-input"
              name={limit}
              inputMode="decimal"
              value={editor.text[limit]}
              placeholder="NO LIMIT"
              spellCheck={false}
              onChange={(e) => onType(limit, limitInput(e.target.value))}
              onFocus={() => editor.row !== limit && onChange({ ...editor, row: limit })}
            />
          </label>
        )
      })}
      <div className="lo-edit-foot">
        <button className="lo-edit-done" tabIndex={-1} onClick={onCommit}>
          ↵ DONE
        </button>
        <button className="lo-edit-cancel" tabIndex={-1} onClick={onCancel}>
          ESC CANCEL
        </button>
      </div>
    </div>
  )
}
