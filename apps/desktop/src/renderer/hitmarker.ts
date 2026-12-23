import type { WorkspaceId, WorkspaceItem, WorkspaceState } from '@loadout/core/ipc'
// The clip is under Vite's inline limit, and the page's CSP blocks the data: URL it would become.
import clip from './sounds/hitmarker.mp3?no-inline'

type Seen = Pick<WorkspaceItem, 'id' | 'state'>

/** Each workspace's state as the last list showed it. */
export type States = ReadonlyMap<WorkspaceId, WorkspaceState>

export const statesOf = (list: ReadonlyArray<Seen>): States => new Map(list.map((w) => [w.id, w.state]))

/** Whether a workspace finished a turn between two lists: running in the last, idle in this one. */
export const turnEnded = (before: States, after: ReadonlyArray<Seen>) =>
  after.some((w) => w.state === 'idle' && before.get(w.id) === 'running')

export const playHitmarker = () => void new Audio(clip).play().catch(() => {})
