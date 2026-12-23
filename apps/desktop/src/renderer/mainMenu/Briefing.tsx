import type { Catalog } from '@loadout/core/schema'
import type { RefObject } from 'react'
import { useSlashMenu } from '../SlashMenu.js'

export function Briefing(props: {
  readonly textareaRef: RefObject<HTMLTextAreaElement | null>
  readonly text: string
  readonly catalog: Catalog | null
  readonly onType: (text: string) => void
}) {
  // The class is chosen after the briefing, so every operator's commands are offered. Deploy refuses a mismatch.
  const slash = useSlashMenu(props.catalog, null, props.text, props.onType)
  return (
    <label className="mw2-briefing" data-briefing>
      <span className="mw2-label">MISSION BRIEFING</span>
      {slash.menu}
      <textarea
        ref={props.textareaRef}
        name="briefing"
        value={props.text}
        placeholder="What should Claude do? Type / for skills"
        onChange={(e) => {
          props.onType(e.target.value)
          slash.onTyped()
        }}
        onKeyDown={slash.onKeyDown}
      />
    </label>
  )
}
