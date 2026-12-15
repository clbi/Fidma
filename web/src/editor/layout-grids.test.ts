import { describe, expect, test } from 'vitest'
import { gridBands } from './layout-grids.ts'
import { newGrid } from './StylesPanel.tsx'

describe('gridBands', () => {
  test('stretch columns fill the frame between margins', () => {
    const g = { ...newGrid('columns'), count: 3, gutterSize: 10, offset: 20 }
    expect(gridBands(g, 260)).toEqual([
      [20, 66.66666666666667],
      [96.66666666666667, 66.66666666666667],
      [173.33333333333334, 66.66666666666667],
    ])
  })

  test('fixed columns align to start, end or center', () => {
    const g = { ...newGrid('columns'), count: 2, sectionSize: 50, gutterSize: 10, offset: 5 }
    expect(gridBands({ ...g, alignment: 'min' }, 200)).toEqual([[5, 50], [65, 50]])
    expect(gridBands({ ...g, alignment: 'max' }, 200)).toEqual([[85, 50], [145, 50]])
    expect(gridBands({ ...g, alignment: 'center' }, 200)).toEqual([[50, 50], [110, 50]])
  })
})
