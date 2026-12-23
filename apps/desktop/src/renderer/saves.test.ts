import { builtins } from '@loadout/core/builtins'
import { LoadoutId, type Loadout } from '@loadout/core/schema'
import { describe, expect, it } from 'vitest'
import type { Invoke } from './bridge.js'
import { answered, noSaves, saveClass, sent, shownOver, type SaveMsg } from './saves.js'

const saved: Loadout = { ...builtins[0]!, id: LoadoutId.make('custom-1'), name: 'One', source: 'user' }
const renamed = (name: string): Loadout => ({ ...saved, name })

describe('saves in flight', () => {
  it('show the class as last sent until main answers it', () => {
    const pending = sent(noSaves, renamed('Two'))
    expect(shownOver(pending, saved).name).toBe('Two')
    expect(shownOver(answered(pending, renamed('Two')), saved)).toBe(saved)
  })
  it('keep a later send when main answers an earlier one', () => {
    const pending = sent(sent(noSaves, renamed('Two')), renamed('Three'))
    expect(shownOver(answered(pending, renamed('Two')), saved).name).toBe('Three')
  })
})

describe('saveClass', () => {
  const run = (reply: Awaited<ReturnType<Invoke>>) => {
    const msgs: SaveMsg[] = []
    const then: Loadout[] = []
    const invoke = (async () => reply) as unknown as Invoke
    saveClass(invoke, (m) => msgs.push(m), renamed('Two'), (l) => then.push(l))
    return { msgs, then, settled: () => new Promise((r) => setTimeout(r, 0)) }
  }
  it('sends, then reports saved and runs `then` once main writes it', async () => {
    const r = run({ ok: true, value: undefined } as never)
    expect(r.msgs.map((m) => m._tag)).toEqual(['sent'])
    await r.settled()
    expect(r.msgs.map((m) => m._tag)).toEqual(['sent', 'saved'])
    expect(r.then).toEqual([renamed('Two')])
  })
  it('reports main’s refusal and does not run `then`', async () => {
    const r = run({ ok: false, error: { _tag: 'refused', message: 'No.' } } as never)
    await r.settled()
    expect(r.msgs).toEqual([{ _tag: 'sent', loadout: renamed('Two') }, { _tag: 'save-refused', loadout: renamed('Two'), message: 'No.' }])
    expect(r.then).toEqual([])
  })
})
