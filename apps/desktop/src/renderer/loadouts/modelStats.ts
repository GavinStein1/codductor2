import type { ModelAlias } from '@loadout/core/schema'
import { gunFamilies, type GunFamily } from '../art/kit.js'

export const benchmarks = ['SWE-BENCH PRO', 'TERMINAL-BENCH', 'LAST EXAM'] as const
export type Benchmark = (typeof benchmarks)[number]

/** What a model costs, how much it reads, and how it scores, for the model pickers. */
export type ModelStats = {
  /** Dollars per million tokens. */
  readonly price: { readonly input: number; readonly output: number }
  /** Tokens. */
  readonly context: number
  /** Percent scored, or null when Anthropic published no score on this version of the benchmark. */
  readonly scores: Readonly<Record<Benchmark, number | null>>
}

const model = (input: number, output: number, context: number, swePro: number | null, terminal: number | null, lastExam: number | null): ModelStats => ({
  price: { input, output },
  context,
  scores: { 'SWE-BENCH PRO': swePro, 'TERMINAL-BENCH': terminal, 'LAST EXAM': lastExam },
})

/**
 * Prices and context are Anthropic's API rates. Scores are from Anthropic's launch tables and system cards as press
 * coverage quoted them on 2026-12-02: SWE-bench Pro, Terminal-Bench 4.0, and Humanity's Last Exam with tools. Models
 * before the 5.5 generation were scored on Terminal-Bench 2.x, which is not comparable, so theirs is null.
 */
const stats = {
  'claude-fable-5-2': model(8, 40, 1_000_000, 93.0, 67.6, 74.2),
  'claude-fable-5-1': model(10, 50, 1_000_000, 81.2, 55.8, 65.6),
  'claude-fable-5': model(10, 50, 1_000_000, 80.3, null, 64.5),
  'claude-opus-5-5': model(4, 20, 1_000_000, 89.9, 66.4, 67.7),
  'claude-opus-5': model(5, 25, 1_000_000, 79.2, null, 64.7),
  'claude-opus-4-8': model(5, 25, 1_000_000, 69.2, null, 57.9),
  'claude-opus-4-7': model(5, 25, 1_000_000, 64.3, null, 54.7),
  'claude-opus-4-6': model(5, 25, 1_000_000, null, null, 53.1),
  'claude-sonnet-5-5': model(2, 10, 1_000_000, 81.3, 70.6, 64.5),
  'claude-sonnet-5': model(2, 10, 1_000_000, 63.2, null, 57.4),
  'claude-sonnet-4-6': model(3, 15, 1_000_000, 58.1, null, 46.8),
  'claude-haiku-5-5': model(0.1, 0.5, 1_000_000, 64.8, 39.2, 57.4),
  'claude-haiku-4-5': model(1, 5, 200_000, null, null, null),
} as const satisfies Record<string, ModelStats>
type ModelId = keyof typeof stats

/** The model each bare alias stands for: its family's newest. */
const latest: Readonly<Record<GunFamily, ModelId>> = {
  fable: 'claude-fable-5-2',
  opus: 'claude-opus-5-5',
  sonnet: 'claude-sonnet-5-5',
  haiku: 'claude-haiku-5-5',
}

const isFamily = (id: string): id is GunFamily => (gunFamilies as ReadonlyArray<string>).includes(id)
const isModelId = (id: string): id is ModelId => Object.hasOwn(stats, id)

/**
 * The stats of the model an alias names, or null for a model not in the table. A context suffix such as `[1m]` and a
 * snapshot date such as `-20251001` name the same model.
 */
export function statsFor(alias: ModelAlias): ModelStats | null {
  const id = alias.toLowerCase().replace(/\[.*\]$/, '').replace(/-\d{8}$/, '')
  if (isFamily(id)) return stats[latest[id]]
  return isModelId(id) ? stats[id] : null
}

const best: Readonly<Record<Benchmark, number>> = Object.fromEntries(
  benchmarks.map((b) => [b, Math.max(...Object.values(stats).flatMap((s): number[] => (s.scores[b] === null ? [] : [s.scores[b]])))]),
) as Record<Benchmark, number>

/** A score as a fraction of the best model's on that benchmark, so the leader's bar is full. */
export const barOf = (benchmark: Benchmark, score: number) => score / best[benchmark]
