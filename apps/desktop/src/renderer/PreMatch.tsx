import { useEffect, useState, type CSSProperties } from 'react'
import { Backdrop } from './menu/MenuScreen.js'

type Props = {
  /** The class's name, where a match shows its game mode. */
  readonly mode: string
  /** The briefing, where a match shows the mode's objective. */
  readonly objective: string
  /** The repo as `owner/name`, where a match shows the map. */
  readonly map: string
  readonly seconds: number
  readonly onDone: () => void
}

/** How long the overlay takes to fade once the count reaches zero. Matches `.prematch.out` in theme.css. */
const fadeMs = 400

let audio: AudioContext | null = null

/** A short tone per second, and a longer, higher one at zero, the way a match counts down to its start. */
function beep(left: number) {
  try {
    audio ??= new AudioContext()
    const now = audio.currentTime
    const length = left === 0 ? 0.35 : 0.09
    const osc = audio.createOscillator()
    const gain = audio.createGain()
    osc.type = 'square'
    osc.frequency.value = left === 0 ? 1320 : 880
    gain.gain.setValueAtTime(0.06, now)
    gain.gain.exponentialRampToValueAtTime(0.0001, now + length)
    osc.connect(gain).connect(audio.destination)
    osc.start(now)
    osc.stop(now + length)
  } catch {}
}

/**
 * Covers the window while a new workspace's first turn starts underneath it, counting down from `seconds`. At zero it
 * fades and calls `onDone`.
 */
export function PreMatch({ mode, objective, map, seconds, onDone }: Props) {
  const [left, setLeft] = useState(seconds)
  useEffect(() => {
    beep(left)
    const timer = left === 0 ? setTimeout(onDone, fadeMs) : setTimeout(() => setLeft(left - 1), 1000)
    return () => clearTimeout(timer)
  }, [left])

  return (
    <div
      className={left === 0 ? 'prematch out' : 'prematch'}
      style={{ '--seconds': `${seconds}s` } as CSSProperties}
      role="timer"
      aria-live="assertive"
      aria-label={`Match begins in ${left}`}
    >
      <Backdrop screen="prematch">
        <div className="mw2-column prematch-column">
          <div className="mw2-heading">
            <div className="mw2-label">DEPLOY</div>
            <div className="prematch-mode">{mode}</div>
          </div>
          <div className="prematch-rule" />
          <div className="prematch-objective">{objective}</div>
        </div>
        <div className="prematch-clock">
          <div className="label prematch-label">Match begins in</div>
          <div className="prematch-count" key={left}>
            {left === 0 ? '' : left}
          </div>
          <div className="prematch-fuse" aria-hidden="true">
            <span className="prematch-block" />
            <span className="prematch-bar" />
          </div>
        </div>
        <div className="mw2-target prematch-map">{map}</div>
      </Backdrop>
    </div>
  )
}
