import { describe, expect, it } from 'vitest'
import { applyToPoint, boundsOfBox, IDENTITY, invert, localMatrix, multiply, rotation, translation, unionRects } from './math'

const close = (a: { x: number; y: number }, b: { x: number; y: number }) => {
  expect(a.x).toBeCloseTo(b.x, 9)
  expect(a.y).toBeCloseTo(b.y, 9)
}

const place = { x: 0, y: 0, width: 100, height: 50, rotation: 0, flipX: false, flipY: false }

describe('matrices', () => {
  it('multiplies so the right matrix applies first', () => {
    const m = multiply(translation(10, 0), rotation(90))
    close(applyToPoint(m, { x: 1, y: 0 }), { x: 10, y: 1 })
  })

  it('rotates clockwise on screen', () => {
    close(applyToPoint(rotation(90), { x: 1, y: 0 }), { x: 0, y: 1 })
  })

  it('inverts', () => {
    const m = multiply(translation(5, -3), multiply(rotation(33), [2, 0, 0, 3, 0, 0]))
    const inv = invert(m)!
    close(applyToPoint(inv, applyToPoint(m, { x: 7, y: 11 })), { x: 7, y: 11 })
    expect(multiply(m, inv).map((v) => Math.round(v * 1e9) / 1e9 + 0)).toEqual([...IDENTITY])
    expect(invert([0, 0, 0, 0, 1, 1])).toBeNull()
  })
})

describe('localMatrix', () => {
  it('translates and rotates around the top left', () => {
    const m = localMatrix({ ...place, x: 10, y: 20, rotation: 90 })
    close(applyToPoint(m, { x: 0, y: 0 }), { x: 10, y: 20 })
    close(applyToPoint(m, { x: 100, y: 0 }), { x: 10, y: 120 })
  })

  it('flips inside its own box', () => {
    const m = localMatrix({ ...place, flipX: true })
    close(applyToPoint(m, { x: 0, y: 0 }), { x: 100, y: 0 })
    close(applyToPoint(m, { x: 100, y: 50 }), { x: 0, y: 50 })
    const b = boundsOfBox(m, 100, 50)
    expect(b).toEqual({ minX: 0, minY: 0, maxX: 100, maxY: 50 })
  })

  it('bounds a rotated box', () => {
    const b = boundsOfBox(localMatrix({ ...place, width: 10, height: 10, rotation: 45 }), 10, 10)
    expect(b.minX).toBeCloseTo(-Math.SQRT2 * 5)
    expect(b.maxX).toBeCloseTo(Math.SQRT2 * 5)
    expect(b.minY).toBeCloseTo(0)
    expect(b.maxY).toBeCloseTo(Math.SQRT2 * 10)
  })
})

describe('rects', () => {
  it('unions', () => {
    expect(unionRects([])).toBeNull()
    expect(
      unionRects([
        { minX: 0, minY: 0, maxX: 1, maxY: 1 },
        { minX: -1, minY: 2, maxX: 0, maxY: 3 },
      ]),
    ).toEqual({ minX: -1, minY: 0, maxX: 1, maxY: 3 })
  })
})
