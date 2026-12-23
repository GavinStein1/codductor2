import type { ClassRecord, Rate, SkillRecord } from '@loadout/core/ipc'

/** What a record block shows: nothing yet, or its figures as text. A record with no deploys reads as none yet, never as zeros. */
export type RecordView<Figures> = { readonly _tag: 'no-deploys' } | { readonly _tag: 'figures'; readonly figures: Figures }

/** A rate as a whole percent, or a dash when there is no data. */
export const percent = (rate: Rate) => (rate === 'no-data' ? '—' : `${Math.round(rate * 100)}%`)

export function classView(record: ClassRecord): RecordView<{ deploys: string; merged: string; averageCost: string }> {
  if (record.deploys === 0) return { _tag: 'no-deploys' }
  return {
    _tag: 'figures',
    figures: {
      deploys: String(record.deploys),
      // A count of zero would claim none merged when none is known.
      merged: record.mergedRate === 'no-data' ? '—' : String(record.merged),
      averageCost: record.averageCostUsd === null ? '—' : record.averageCostUsd < 0.005 ? '<$0.01' : `$${record.averageCostUsd.toFixed(2)}`,
    },
  }
}

/** The bar's width is the rate itself, so it is a fraction from 0 to 1. */
export function skillView(record: SkillRecord): RecordView<{ fireRate: string; bar: number }> {
  if (record.fireRate === 'no-data') return { _tag: 'no-deploys' }
  return { _tag: 'figures', figures: { fireRate: percent(record.fireRate), bar: record.fireRate } }
}
