import type { ModelAlias } from '@loadout/core/schema'
import { describe, expect, it } from 'vitest'
import { barOf, statsFor } from './modelStats.js'

const stats = (alias: string) => statsFor(alias as ModelAlias)

describe('statsFor', () => {
  it('reads a bare alias as its family newest model', () => {
    expect(stats('opus')).toBe(stats('claude-opus-5-5'))
    expect(stats('fable')?.price).toEqual({ input: 8, output: 40 })
  })

  it('gives an older model its own price and scores', () => {
    expect(stats('claude-opus-4-8')?.price).toEqual({ input: 5, output: 25 })
    expect(stats('claude-opus-4-8')?.scores['TERMINAL-BENCH']).toBeNull()
  })

  it('reads a context suffix and a snapshot date as the same model', () => {
    expect(stats('claude-fable-5-2[1m]')).toBe(stats('claude-fable-5-2'))
    expect(stats('claude-haiku-4-5-20251001')?.context).toBe(200_000)
  })

  it('has no stats for a model not in the table', () => {
    expect(stats('claude-opus-9')).toBeNull()
    expect(stats('default')).toBeNull()
  })
})

describe('barOf', () => {
  it('fills the leader’s bar and scales the rest by it', () => {
    expect(barOf('SWE-BENCH PRO', 93.0)).toBe(1)
    expect(barOf('SWE-BENCH PRO', 46.5)).toBe(0.5)
  })
})
