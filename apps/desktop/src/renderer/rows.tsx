import type { ChatRow, PermissionRequestId } from '@loadout/core/ipc'
import { memo, useEffect, useRef, useState, type ComponentProps, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import ReactMarkdown, { type Components, type ExtraProps } from 'react-markdown'
import rehypeHighlight from 'rehype-highlight'
import remarkGfm from 'remark-gfm'
import { withoutOperator, type Entry } from './chatReducer.js'

type Row<T extends ChatRow['_tag']> = Extract<ChatRow, { _tag: T }>
type Hast = NonNullable<ExtraProps['node']>

const remarkPlugins = [remarkGfm]
const rehypePlugins = [rehypeHighlight]

const text = (node: Hast['children'][number]): string =>
  node.type === 'text' ? node.value : 'children' in node ? node.children.map(text).join('') : ''

/** How much of a cell is running text. Code does not count: it never wraps in a table, so it sets its own width. */
const running = (node: Hast['children'][number]): number =>
  node.type === 'text' ? node.value.length : node.type === 'element' && node.tagName !== 'code' ? node.children.reduce((n, c) => n + running(c), 0) : 0

/** The source of a ```mermaid fence, or null for any other `<pre>`. */
function mermaidSource(pre: Hast | undefined): string | null {
  const code = pre?.children[0]
  if (code?.type !== 'element' || code.tagName !== 'code') return null
  const classes = code.properties.className
  return Array.isArray(classes) && classes.includes('language-mermaid') ? text(code) : null
}

/**
 * A picture with a button at its top right that shows it as large as the window allows. A click anywhere or Escape
 * closes it. A diagram is a block, and an image sits inline in its paragraph. A table offers the button only while it
 * is too wide for the chat, and shows a copy of itself that the window's width lays out.
 */
function Enlargeable({ block = false, offered = true, enlarged, children }: { block?: boolean; offered?: boolean; enlarged?: ReactNode; children: ReactNode }) {
  const [open, setOpen] = useState(false)
  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      e.stopPropagation()
      setOpen(false)
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [open])
  const Frame = block ? 'div' : 'span'
  return (
    <Frame className="enlargeable">
      {children}
      {offered && (
        <button type="button" className="enlarge" aria-label="Enlarge" title="Enlarge" onClick={() => setOpen(true)}>
          <svg viewBox="0 0 16 16" aria-hidden="true">
            <path d="M9.5 2.5h4v4M6.5 13.5h-4v-4M13.5 2.5 9 7M2.5 13.5 7 9" />
          </svg>
        </button>
      )}
      {open &&
        createPortal(
          <div className="lightbox" role="dialog" aria-modal="true" aria-label="Enlarged" onClick={() => setOpen(false)}>
            {enlarged ?? children}
          </div>,
          document.body,
        )}
    </Frame>
  )
}

/** Draws the diagram once mermaid has loaded and the source parses. Until then it shows the source. */
function Diagram({ source, fallback }: { source: string; fallback: ReactNode }) {
  const [svg, setSvg] = useState<string | null>(null)
  useEffect(() => {
    let live = true
    import('./mermaid.js')
      .then((m) => m.render(source))
      .then(
        (drawn) => live && setSvg(drawn),
        () => live && setSvg(null),
      )
    return () => {
      live = false
    }
  }, [source])
  return svg === null ? (
    fallback
  ) : (
    <Enlargeable block>
      <div className="diagram" dangerouslySetInnerHTML={{ __html: svg }} />
    </Enlargeable>
  )
}

/** A table in the panel that scrolls it sideways. One too wide for the panel can be enlarged, as a diagram can. */
function Table({ node, ...props }: ComponentProps<'table'> & ExtraProps) {
  const scroller = useRef<HTMLDivElement>(null)
  const [wide, setWide] = useState(false)
  useEffect(() => {
    const el = scroller.current
    if (el === null) return
    const measure = () => setWide(el.scrollWidth > el.clientWidth)
    // The panel changes with the window, and the table with each row a streaming reply adds.
    const observer = new ResizeObserver(measure)
    observer.observe(el)
    if (el.firstElementChild !== null) observer.observe(el.firstElementChild)
    measure()
    return () => observer.disconnect()
  }, [])
  const table = <table {...props} />
  return (
    <Enlargeable block offered={wide} enlarged={<div className="prose table-scroll">{table}</div>}>
      <div className="table-scroll" ref={scroller}>
        {table}
      </div>
    </Enlargeable>
  )
}

const components: Components = {
  table: Table,
  td({ node, ...props }) {
    return <td {...props} data-long={node !== undefined && running(node) > 48 ? '' : undefined} />
  },
  pre({ node, ...props }) {
    const source = mermaidSource(node)
    const pre = <pre {...props} />
    return source === null ? pre : <Diagram source={source} fallback={pre} />
  },
  img({ node, ...props }) {
    return (
      <Enlargeable>
        <img {...props} />
      </Enlargeable>
    )
  },
}

/** Re-renders only when its text changes, so a streaming row does not redraw the rows above it. */
const Markdown = memo(function Markdown({ text }: { text: string }) {
  return (
    <div className="prose">
      <ReactMarkdown remarkPlugins={remarkPlugins} rehypePlugins={rehypePlugins} components={components}>
        {text}
      </ReactMarkdown>
    </div>
  )
})

/** What a message with a checkpoint offers on hover. Rollback waits for the turn to end. */
export type Rewinds = {
  readonly busy: boolean
  readonly onRollback: (row: Row<'user'>) => void
  readonly onFork: (row: Row<'user'>) => void
}

/**
 * The first message opens with the operator's slash command. The chat shows the mission briefing under it. A later
 * message with a checkpoint shows FORK and ROLLBACK on hover.
 */
export const UserRow = memo(function UserRow({ row, briefing, rewinds }: { row: Row<'user'>; briefing: boolean; rewinds: Rewinds }) {
  const text = briefing ? withoutOperator(row.text) : row.text
  return (
    <div className="row-user" data-row={row.id}>
      <div className="label">{briefing ? 'You · Mission Briefing' : 'You'}</div>
      <div className="prose">{text}</div>
      {!briefing && row.checkpoint && (
        <div className="row-actions">
          <button type="button" className="row-action" onClick={() => rewinds.onFork(row)}>
            FORK
          </button>
          <button
            type="button"
            className="row-action"
            disabled={rewinds.busy}
            title={rewinds.busy ? 'Wait for the turn to end' : 'Put the files back as they were before this message'}
            onClick={() => rewinds.onRollback(row)}
          >
            ROLLBACK
          </button>
        </div>
      )}
    </div>
  )
})

export const AssistantRow = memo(function AssistantRow({ row, label }: { row: Row<'assistant-text'>; label: string | null }) {
  return (
    <div className="row-assistant" data-row={row.id}>
      {label !== null && <div className="label">{label}</div>}
      <Markdown text={row.text} />
    </div>
  )
})

const field = (input: unknown, key: string) =>
  typeof input === 'object' && input !== null && key in input && typeof (input as Record<string, unknown>)[key] === 'string'
    ? ((input as Record<string, unknown>)[key] as string)
    : undefined

const tail = (path: string) => path.split('/').slice(-3).join('/')

/** The one line that says what a tool call does. */
export function toolDetail(input: unknown): string {
  const path = field(input, 'file_path') ?? field(input, 'path') ?? field(input, 'notebook_path')
  if (path !== undefined) return tail(path)
  for (const key of ['command', 'pattern', 'url', 'query', 'skill', 'description', 'prompt']) {
    const value = field(input, key)
    if (value !== undefined) return value
  }
  return JSON.stringify(input) ?? ''
}

export function toolLabel(name: string, input: unknown): string {
  if (name.startsWith('mcp__')) return `MCP · ${name.split('__')[1] ?? ''}`
  if (name === 'Skill') return `Skill · ${field(input, 'skill') ?? ''}`
  return name
}

const seconds = (entry: Entry) => (entry.doneAt === null ? null : `${((entry.doneAt - entry.at) / 1000).toFixed(1)}s`)

export const ToolRow = memo(function ToolRow({ entry, row }: { entry: Entry; row: Row<'tool'> }) {
  const took = seconds(entry)
  return (
    <div className={row.name === 'Skill' ? 'tool skill' : 'tool'} data-row={row.id}>
      <div className="tool-name">{toolLabel(row.name, row.input)}</div>
      <div className="tool-detail">{toolDetail(row.input)}</div>
      <div className={row.done ? 'tool-meta' : 'tool-meta live'}>{row.done ? took : '…'}</div>
    </div>
  )
})

export const SecondaryRow = memo(function SecondaryRow({ row }: { row: Row<'secondary'> }) {
  return (
    <div className="squad" data-row={row.id}>
      <div className="label">Secondary</div>
      <div className="squad-text">{row.description || 'Subagent'}</div>
      <div className={row.done ? 'squad-state' : 'squad-state live'}>{row.done ? 'DONE' : 'RUNNING'}</div>
    </div>
  )
})

export const PermissionRow = memo(function PermissionRow({
  row,
  onAnswer,
}: {
  row: Row<'permission'>
  onAnswer: (requestId: PermissionRequestId, allow: boolean) => void
}) {
  return (
    <div className="ask" data-row={row.id}>
      <div className="label">Needs you · {row.toolName}</div>
      <div className="ask-detail">{toolDetail(row.input)}</div>
      {row.answer === null ? (
        <>
          <button className="ask-button" onClick={() => onAnswer(row.requestId, false)}>
            DENY
          </button>
          <button className="ask-button allow" onClick={() => onAnswer(row.requestId, true)}>
            ALLOW
          </button>
        </>
      ) : (
        <div className="label">{row.answer === 'allow' ? 'Allowed' : 'Denied'}</div>
      )}
    </div>
  )
})

export const StoppedRow = memo(function StoppedRow({ row }: { row: Row<'stopped'> }) {
  return (
    <div className="stop-row" data-row={row.id}>
      <div className="label">Stopped · {row.reason}</div>
    </div>
  )
})
