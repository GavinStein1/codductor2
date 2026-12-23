import type { WorkspaceItem } from '@loadout/core/ipc'
import { FitAddon } from '@xterm/addon-fit'
import { Terminal as XTerm } from '@xterm/xterm'
import '@xterm/xterm/css/xterm.css'
import { useEffect, useRef } from 'react'
import { openTerminal, type TerminalView } from '../bridge.js'

const dim = (text: string) => `\r\n\x1b[2m${text}\x1b[0m\r\n`
const red = (text: string) => `\r\n\x1b[31m${text}\x1b[0m\r\n`

/** The open workspace's shell, which main keeps running while the view comes and goes. */
export function Terminal({ workspace }: { workspace: WorkspaceItem }) {
  const host = useRef<HTMLDivElement>(null)
  const creating = workspace.state === 'creating'
  const workspaceId = workspace.id

  useEffect(() => {
    const element = host.current
    if (creating || element === null) return
    const css = getComputedStyle(document.documentElement)
    const token = (name: string) => css.getPropertyValue(name).trim()
    const term = new XTerm({
      fontFamily: token('--mono'),
      fontSize: 12.5,
      lineHeight: 1.2,
      cursorBlink: true,
      allowTransparency: true,
      theme: {
        background: '#00000000',
        foreground: token('--mw2-ink-2'),
        cursor: token('--mw2-ink'),
        selectionBackground: '#ffffff40',
        red: token('--mw2-removed'),
        green: token('--mw2-merged'),
        yellow: token('--mw2-refused'),
      },
    })
    const fit = new FitAddon()
    term.loadAddon(fit)
    term.open(element)
    fit.fit()

    /** The view on the running shell, or null once it exited or failed, when Enter attaches a new one. */
    let view: TerminalView | null = null
    const attach = () => {
      const opened = openTerminal(workspaceId, { cols: term.cols, rows: term.rows }, (event) => {
        if (event._tag === 'data') return term.write(event.chunk)
        opened.close()
        if (view === opened) view = null
        term.write(event._tag === 'exited' ? dim(`Shell exited with code ${event.exitCode} · Enter starts a new one`) : red(`Terminal failed · ${event.message}`))
      })
      view = opened
    }
    term.onData((data) => {
      if (view !== null) view.send({ _tag: 'write', data })
      else if (data === '\r') attach()
    })
    term.onResize(({ cols, rows }) => view?.send({ _tag: 'resize', cols, rows }))
    const resizes = new ResizeObserver(() => fit.fit())
    resizes.observe(element)
    attach()
    term.focus()
    return () => {
      resizes.disconnect()
      view?.close()
      term.dispose()
    }
  }, [workspaceId, creating])

  if (creating)
    return (
      <div className="notice">
        <div className="label">Deploying · creating the worktree</div>
      </div>
    )
  return (
    <div
      className="terminal-view"
      data-workspace={workspaceId}
      // Command keys still reach the app, so Command N opens the menu from here too.
      onKeyDown={(e) => {
        if (!e.metaKey) e.stopPropagation()
      }}
    >
      {/* The fit addon sizes the rows to this element's box, so the frame's padding and edge sit outside it. */}
      <div className="terminal-host" ref={host} />
    </div>
  )
}
