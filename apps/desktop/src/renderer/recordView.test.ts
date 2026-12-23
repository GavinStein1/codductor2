import { describe, expect, it } from 'vitest'
import { classView, skillView } from './recordView.js'

describe('record views', () => {
  it('a class with no deploys reads as none yet, not zeros', () => {
    expect(classView({ deploys: 0, merged: 0, mergedRate: 'no-data', averageCostUsd: null })).toEqual({ _tag: 'no-deploys' })
  })

  it('a class whose merges are all unknown shows a dash for merged, not 0', () => {
    expect(classView({ deploys: 2, merged: 0, mergedRate: 'no-data', averageCostUsd: 0.0412 })).toEqual({
      _tag: 'figures',
      figures: { deploys: '2', merged: '—', averageCost: '$0.04' },
    })
  })

  it('a known merge count shows as the count', () => {
    expect(classView({ deploys: 23, merged: 19, mergedRate: 0.9, averageCostUsd: 3.4 })).toMatchObject({ figures: { merged: '19', averageCost: '$3.40' } })
  })

  it('an average cost under half a cent reads as under a cent, not $0.00', () => {
    expect(classView({ deploys: 2, merged: 0, mergedRate: 'no-data', averageCostUsd: 0.003 })).toMatchObject({ figures: { averageCost: '<$0.01' } })
  })

  it('a skill no deploy mounted reads as none yet, and one fired in one of two reads 50%', () => {
    expect(skillView({ mounted: 0, fired: 0, fireRate: 'no-data' })).toEqual({ _tag: 'no-deploys' })
    expect(skillView({ mounted: 2, fired: 1, fireRate: 0.5 })).toEqual({ _tag: 'figures', figures: { fireRate: '50%', bar: 0.5 } })
  })
})
