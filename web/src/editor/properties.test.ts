import { describe, expect, test } from 'vitest'
import { Scene } from '../canvas'
import { createNode, type FidmaNode } from '../doc/schema.ts'
import {
  alignNodes,
  changeEffectType,
  colorToHex,
  common,
  distributeNodes,
  field,
  MIXED,
  newEffect,
  parseHex,
  setPlacement,
} from './properties.ts'

function scene(...nodes: FidmaNode[]): Scene {
  return Scene.fromNodes([createNode('page', { id: 'p', parentId: null, index: 'a0' }), ...nodes], ['p'])
}
const rect = (id: string, fields: Record<string, unknown>, parentId = 'p') =>
  createNode('rectangle', { id, parentId, index: `a${id}`, ...fields })

describe('common values', () => {
  test('shared, mixed and missing', () => {
    const a = rect('1', { opacity: 0.5 })
    const b = rect('2', { opacity: 0.5 })
    const c = rect('3', { opacity: 1 })
    expect(common([a, b], field('opacity'))).toBe(0.5)
    expect(common([a, c], field('opacity'))).toBe(MIXED)
    expect(common([a], field('characters'))).toBeUndefined()
  })

  test('compares objects by value', () => {
    const a = rect('1', {})
    const b = rect('2', {})
    expect(common([a, b], field('fills'))).toEqual(a.fills)
  })
})

describe('colours', () => {
  test('hex round trip', () => {
    expect(parseHex('#ff8000')).toEqual({ r: 1, g: 128 / 255, b: 0, a: 1 })
    expect(parseHex('f80', 0.5)).toEqual({ r: 1, g: 136 / 255, b: 0, a: 0.5 })
    expect(parseHex('00000080')?.a).toBeCloseTo(128 / 255)
    expect(parseHex('zzz')).toBeNull()
    expect(parseHex('12345')).toBeNull()
    expect(colorToHex({ r: 1, g: 0.5, b: 0, a: 1 })).toBe('FF8000')
  })
})

describe('effects', () => {
  test('changing type keeps shared fields', () => {
    const shadow = { ...newEffect('drop-shadow'), radius: 9, offset: { x: 3, y: 3 } }
    const inner = changeEffectType(shadow, 'inner-shadow')
    expect(inner).toMatchObject({ type: 'inner-shadow', radius: 9, offset: { x: 3, y: 3 } })
    const blur = changeEffectType(shadow, 'layer-blur')
    expect(blur).toEqual({ type: 'layer-blur', radius: 9, visible: true })
  })
})

describe('placement', () => {
  test('sets x on every node', () => {
    const s = scene(rect('1', { x: 0 }), rect('2', { x: 50 }))
    const p = setPlacement(s, ['1', '2'], 'x', 10)
    expect(p.get('1')).toEqual({ x: 10 })
    expect(p.get('2')).toEqual({ x: 10 })
  })

  test('width keeps the ratio when asked', () => {
    const s = scene(rect('1', { width: 100, height: 50 }))
    expect(setPlacement(s, ['1'], 'width', 200, { keepRatio: true }).get('1')).toEqual({ width: 200, height: 100 })
    expect(setPlacement(s, ['1'], 'height', -5).get('1')).toEqual({ height: 0 })
  })

  test('rotation turns around the center', () => {
    const s = scene(rect('1', { x: 0, y: 0, width: 100, height: 100 }))
    const p = setPlacement(s, ['1'], 'rotation', 90).get('1')!
    expect(p.rotation).toBe(90)
    // Turning 90° clockwise around (50,50) puts the top left at (100,0).
    expect(p.x).toBeCloseTo(100)
    expect(p.y).toBeCloseTo(0)
  })
})

describe('align', () => {
  const s = scene(rect('1', { x: 0, y: 0, width: 10, height: 10 }), rect('2', { x: 40, y: 30, width: 20, height: 20 }))

  test('left and bottom align to the combined bounds', () => {
    expect(alignNodes(s, ['1', '2'], 'left').get('2')).toEqual({ x: 0, y: 30 })
    expect(alignNodes(s, ['1', '2'], 'left').has('1')).toBe(false)
    expect(alignNodes(s, ['1', '2'], 'bottom').get('1')).toEqual({ x: 0, y: 40 })
  })

  test('center and middle', () => {
    const c = alignNodes(s, ['1', '2'], 'center')
    expect(c.get('1')).toEqual({ x: 25, y: 0 })
    expect(c.get('2')).toEqual({ x: 20, y: 30 })
  })

  test('one node aligns to its parent frame, not the page', () => {
    const f = createNode('frame', { id: 'f', parentId: 'p', index: 'a1', x: 100, y: 100, width: 200, height: 100 })
    const s2 = scene(f, rect('c', { x: 10, y: 10, width: 20, height: 20 }, 'f'), rect('top', { x: 5, y: 5 }))
    expect(alignNodes(s2, ['c'], 'right').get('c')).toEqual({ x: 180, y: 10 })
    expect(alignNodes(s2, ['top'], 'right').size).toBe(0)
  })
})

describe('distribute', () => {
  test('equal gaps between neighbours', () => {
    const s = scene(
      rect('1', { x: 0, y: 0, width: 10, height: 10 }),
      rect('2', { x: 15, y: 0, width: 20, height: 10 }),
      rect('3', { x: 90, y: 0, width: 10, height: 10 }),
    )
    const p = distributeNodes(s, ['3', '1', '2'], 'horizontal')
    // Span 100, sizes 40, so gaps of 30: the middle one starts at 40.
    expect(p.get('2')).toEqual({ x: 40, y: 0 })
    expect(p.has('1')).toBe(false)
    expect(p.has('3')).toBe(false)
  })

  test('needs three nodes', () => {
    const s = scene(rect('1', {}), rect('2', { x: 50 }))
    expect(distributeNodes(s, ['1', '2'], 'vertical').size).toBe(0)
  })
})
