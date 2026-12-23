import type { Catalog, OperatorPack } from '@loadout/core/schema'
import { useState, type KeyboardEvent, type ReactNode } from 'react'
import { completed, slashMatches } from './loadouts/slash.js'

/**
 * The skills a prompt typed as `/frag` can run, as Claude Code's prompt offers them: ↑ ↓ pick one, and Tab or Return
 * completes it. The menu follows the text, so it closes once the command has a space after it. Its parent must be
 * positioned: the menu opens upward from it.
 *
 * `onKeyDown` answers whether the key worked the menu, so the prompt's own Return does nothing more. `onTyped` starts
 * the pick again at the top as the text changes. `pack` is the class's operator, or null before a class is chosen.
 */
export function useSlashMenu(catalog: Catalog | null, pack: OperatorPack | null, text: string, onType: (text: string) => void) {
  const matches = slashMatches(catalog, pack, text)
  const [picked, setPicked] = useState(0)
  const at = Math.min(picked, Math.max(0, matches.length - 1))
  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (matches.length === 0 || e.altKey || e.metaKey || e.ctrlKey || e.shiftKey) return false
    const move = e.key === 'ArrowDown' ? 1 : e.key === 'ArrowUp' ? -1 : 0
    const pick = e.key === 'Tab' || e.key === 'Enter'
    if (move === 0 && !pick) return false
    // The screen's own keys would move the focus, add a line, or send. Here they work the menu.
    e.preventDefault()
    e.stopPropagation()
    if (move !== 0) setPicked((at + move + matches.length) % matches.length)
    else {
      onType(completed(matches[at]!))
      setPicked(0)
    }
    return true
  }
  const menu: ReactNode =
    matches.length === 0 ? null : (
      <div className="slash" role="listbox">
        {matches.map((skill, i) => (
          <div
            key={skill.name}
            role="option"
            aria-selected={i === at}
            className={i === at ? 'slash-row picked' : 'slash-row'}
            onMouseDown={(e) => {
              e.preventDefault()
              onType(completed(skill))
            }}
          >
            <span className="slash-name">/{skill.name}</span>
            {skill.description !== undefined && <span className="slash-desc">{skill.description}</span>}
          </div>
        ))}
      </div>
    )
  return { menu, onKeyDown, onTyped: () => setPicked(0) }
}
