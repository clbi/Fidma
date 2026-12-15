import { describe, expect, it } from 'vitest'
import { formatRulerValue, niceStep, rulerTicks } from './rulers'

describe('rulers', () => {
  it('picks nice steps', () => {
    expect(niceStep(80)).toBe(100)
    expect(niceStep(13)).toBe(20)
    expect(niceStep(0.3)).toBe(0.5)
    expect(niceStep(1000)).toBe(1000)
  })

  it('spaces major ticks at least 80 px apart at any zoom', () => {
    for (const zoom of [0.02, 0.37, 1, 3, 64, 256]) {
      const majors = rulerTicks(-123, 1000, zoom).filter((t) => t.major)
      expect(majors.length).toBeGreaterThan(1)
      for (let i = 1; i < majors.length; i++) {
        expect(majors[i].screen - majors[i - 1].screen).toBeGreaterThanOrEqual(80 - 1e-9)
      }
    }
  })

  it('places ticks at their world position', () => {
    const ticks = rulerTicks(50, 400, 2)
    const zero = ticks.find((t) => t.value === 100)!
    expect(zero.screen).toBe(100)
    expect(zero.major).toBe(true)
    expect(ticks.every((t) => !Object.is(t.value, -0))).toBe(true)
  })

  it('formats labels', () => {
    expect(formatRulerValue(100)).toBe('100')
    expect(formatRulerValue(0.25)).toBe('0.25')
  })
})
