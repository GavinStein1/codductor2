import { useLayoutEffect, useRef, type ReactNode, type Ref } from 'react'
import type { MenuRow } from './menu.js'

type Props = {
  readonly rows: ReadonlyArray<MenuRow>
  readonly focused: string | null
  readonly onChoose: (id: string) => void
  readonly fields?: Readonly<Record<string, ReactNode>>
  readonly listRef?: Ref<HTMLDivElement>
}

export function FocusBar() {
  return (
    <span className="mw2-bar" aria-hidden="true">
      <svg className="mw2-bar-block" viewBox="0 0 136 38" preserveAspectRatio="none">
        <rect x="0" y="0" width="136" height="38" />
      </svg>
      <span className="mw2-bar-long" />
      <svg className="mw2-bar-stripe" viewBox="670 0 28 38">
        <polygon points="684,0 698,0 684,38 670,38" />
      </svg>
    </span>
  )
}

export function MenuList({ rows, focused, onChoose, fields = {}, listRef }: Props) {
  const bar = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    bar.current?.scrollIntoView({ block: 'nearest' })
  }, [focused])
  return (
    <div ref={listRef} className="mw2-list" role="listbox" tabIndex={-1}>
      {rows.map((r) =>
        r._tag === 'separator' ? (
          <div key={r.id} className="mw2-rule" role="separator" />
        ) : (
          <div
            key={r.id}
            role="option"
            aria-selected={r.id === focused}
            className={['mw2-row', r.id === focused && 'focused', r.broken === true && 'broken'].filter(Boolean).join(' ')}
            data-row={r.id}
            ref={r.id === focused ? bar : undefined}
            onClick={() => onChoose(r.id)}
          >
            {r.id === focused && <FocusBar />}
            {fields[r.id] ?? <span className="mw2-row-label">{r.label}</span>}
          </div>
        ),
      )}
    </div>
  )
}
