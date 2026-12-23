import '@fontsource/barlow/400-italic.css'
import '@fontsource/barlow-condensed/500.css'
import type { ReactNode } from 'react'
import type { Notice, Prompt } from './menu.js'
import './menu.css'

export function Backdrop({ children, className = '', screen, classId }: { readonly children: ReactNode; readonly className?: string; readonly screen: string; readonly classId?: string }) {
  return (
    <div className={`mw2 ${className}`} data-screen={screen} data-class={classId}>
      <div className="mw2-smoke" aria-hidden="true">
        <div className="mw2-blob mw2-blob-1" />
        <div className="mw2-blob mw2-blob-2" />
        <div className="mw2-blob mw2-blob-3" />
        <div className="mw2-blob mw2-blob-4" />
      </div>
      {children}
    </div>
  )
}

type Props = {
  readonly screen: string
  readonly label: string
  readonly title: string
  readonly list: ReactNode
  readonly description: { readonly label: string; readonly text: string } | null
  readonly notice: Notice | null
  readonly prompts: ReadonlyArray<Prompt>
  readonly target: ReactNode
  readonly children: ReactNode
  readonly overlay?: ReactNode
}

export function MenuScreen({ screen, label, title, list, description, notice, prompts, target, children, overlay }: Props) {
  return (
    <Backdrop screen={screen} className={overlay === undefined ? '' : 'popup-open'}>
      <div className="mw2-column">
        <div className="mw2-heading">
          <div className="mw2-label">{label}</div>
          <h1 className="mw2-title">{title}</h1>
        </div>
        {list}
        <div className="mw2-about">
          {notice !== null ? (
            <div className={`mw2-notice ${notice.tone}`} role="status" data-notice={notice.tone}>
              {notice.text}
            </div>
          ) : (
            description !== null && (
              <>
                <div className="mw2-about-label">{description.label}</div>
                <div className="mw2-about-text">{description.text}</div>
              </>
            )
          )}
        </div>
      </div>
      <div className="mw2-side">{children}</div>
      <div className="mw2-prompts">
        {prompts.map(([key, text]) => (
          <span key={key + text}>
            <b>{key}</b> {text}
          </span>
        ))}
      </div>
      <div className="mw2-target">{target}</div>
      {overlay}
    </Backdrop>
  )
}

export function Target({ repo, branch }: { readonly repo: string; readonly branch: string }) {
  return (
    <span data-target>
      {repo === '' ? 'NO GAME MODE' : repo.toUpperCase()} → <b className="mw2-branch">{branch.toUpperCase()}</b>
    </span>
  )
}

/** The key prompts along the bottom left, one group per side of a screen's hints, in the order the screen gives them. */
export function Prompts({ hints, className = '' }: { readonly hints: ReadonlyArray<ReadonlyArray<Prompt>>; readonly className?: string }) {
  return (
    <footer className={`mw2-prompts ${className}`}>
      {hints.map((side, i) => (
        <span key={i}>
          {side.map(([key, label]) => (
            <span key={key + label}>
              {key !== '' && <b>{key} </b>}
              {label}
            </span>
          ))}
        </span>
      ))}
    </footer>
  )
}
