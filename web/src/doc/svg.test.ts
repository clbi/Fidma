import { describe, expect, test } from 'vitest'
import { parseColor, parsePath, parseSvg, parseTransform } from './svg.ts'
import type { FrameNode, VectorNode } from './schema.ts'

function parse(svg: string) {
  const data = parseSvg(svg)
  if (!data) throw new Error('not parsed')
  const [frame, ...vectors] = data.nodes as [FrameNode, ...VectorNode[]]
  return { data, frame, vectors }
}

const NS = 'xmlns="http://www.w3.org/2000/svg"'

describe('parseSvg', () => {
  test('a frame the size of the SVG with a vector per shape', () => {
    const { data, frame, vectors } = parse(
      `<svg ${NS} width="100" height="50"><rect x="10" y="5" width="20" height="10" fill="#ff0000"/><circle cx="70" cy="25" r="10"/></svg>`,
    )
    expect(data.roots).toEqual([frame.id])
    expect([frame.type, frame.width, frame.height]).toEqual(['frame', 100, 50])
    expect(vectors.map((v) => v.parentId)).toEqual([frame.id, frame.id])
    const [rect, circle] = vectors
    expect([rect.x, rect.y, rect.width, rect.height]).toEqual([10, 5, 20, 10])
    expect(rect.fills).toEqual([{ type: 'solid', color: { r: 1, g: 0, b: 0, a: 1 }, opacity: 1, visible: true }])
    expect(rect.vectorNetwork.vertices).toHaveLength(4)
    expect(rect.vectorNetwork.segments).toHaveLength(4)
    expect(rect.vectorNetwork.regions[0].loops).toEqual([[0, 1, 2, 3]])
    expect(circle.x).toBeCloseTo(60)
    expect(circle.width).toBeCloseTo(20)
    expect(vectors[0].index < vectors[1].index).toBe(true)
  })

  test('the viewBox scales the content', () => {
    const { frame, vectors } = parse(`<svg ${NS} width="48" height="48" viewBox="0 0 24 24"><rect x="2" y="2" width="20" height="20"/></svg>`)
    expect(frame.width).toBe(48)
    expect([vectors[0].x, vectors[0].width]).toEqual([4, 40])
  })

  test('without width and height the viewBox gives the size', () => {
    const { frame } = parse(`<svg ${NS} viewBox="0 0 24 16"><path d="M0 0h1v1z"/></svg>`)
    expect([frame.width, frame.height]).toEqual([24, 16])
  })

  test('groups pass transforms and styles down', () => {
    const { vectors } = parse(
      `<svg ${NS} width="100" height="100"><g transform="translate(10 20)" fill="blue" opacity="0.5"><rect width="5" height="5" opacity="0.5"/></g></svg>`,
    )
    expect([vectors[0].x, vectors[0].y]).toEqual([10, 20])
    expect(vectors[0].fills[0]).toMatchObject({ color: { r: 0, g: 0, b: 1 } })
    expect(vectors[0].opacity).toBeCloseTo(0.25)
  })

  test('strokes, no fill, open paths and the style attribute', () => {
    const { vectors } = parse(
      `<svg ${NS} width="10" height="10"><polyline points="0,0 10,10 10,0" style="fill:none;stroke:#000;stroke-width:2"/></svg>`,
    )
    const [line] = vectors
    expect(line.fills).toEqual([])
    expect(line.strokes).toHaveLength(1)
    expect(line.strokeWeight).toBe(2)
    expect(line.vectorNetwork.regions).toEqual([])
    expect(line.vectorNetwork.segments).toHaveLength(2)
  })

  test('evenodd paths keep their rule; hidden and unsupported elements are skipped', () => {
    const { vectors } = parse(
      `<svg ${NS} width="10" height="10"><defs><rect width="1" height="1"/></defs><text>hi</text>` +
        `<rect width="1" height="1" display="none"/><path fill-rule="evenodd" d="M0 0H10V10H0Z M2 2H8V8H2Z"/></svg>`,
    )
    expect(vectors).toHaveLength(1)
    expect(vectors[0].vectorNetwork.regions[0].windingRule).toBe('evenodd')
    expect(vectors[0].vectorNetwork.regions[0].loops).toHaveLength(2)
  })

  test('rejects text that is not SVG', () => {
    expect(parseSvg('<html><body/></html>')).toBeNull()
    expect(parseSvg('<svg')).toBeNull()
  })
})

describe('parsePath', () => {
  test('absolute and relative lines, closing', () => {
    const [s] = parsePath('M10 10 l5 0 V20 h-5 z')
    expect(s.closed).toBe(true)
    expect(s.segments.map((seg) => seg[2])).toEqual([
      { x: 15, y: 10 },
      { x: 15, y: 20 },
      { x: 10, y: 20 },
    ])
  })

  test('implicit lineto after moveto and number packing', () => {
    const [s] = parsePath('M0,0 10,0-10.5.5')
    expect(s.segments.map((seg) => seg[2])).toEqual([
      { x: 10, y: 0 },
      { x: -10.5, y: 0.5 },
    ])
  })

  test('smooth cubic reflects the last control point', () => {
    const [s] = parsePath('M0 0 C0 10 10 10 10 0 S20 -10 20 0')
    expect(s.segments[1][0]).toEqual({ x: 10, y: -10 })
  })

  test('quadratics become cubics', () => {
    const [s] = parsePath('M0 0 Q5 10 10 0')
    const [c1, c2, end] = s.segments[0]
    expect(c1.x).toBeCloseTo(10 / 3)
    expect(c1.y).toBeCloseTo(20 / 3)
    expect(c2.x).toBeCloseTo(20 / 3)
    expect(end).toEqual({ x: 10, y: 0 })
  })

  test('a half circle arc ends at its end point and bulges the right way', () => {
    const [s] = parsePath('M0 0 A5 5 0 0 1 10 0')
    const end = s.segments.at(-1)![2]
    expect(end).toEqual({ x: 10, y: 0 })
    // Sweep flag 1 goes clockwise on screen: through y = -5.
    const mid = s.segments[0][2]
    expect(mid.y).toBeCloseTo(-5)
  })

  test('arc flags without separators', () => {
    const [s] = parsePath('M0 0a5 5 0 1010 0')
    expect(s.segments.at(-1)![2]).toEqual({ x: 10, y: 0 })
  })
})

describe('parseTransform and parseColor', () => {
  test('transform lists compose left to right', () => {
    const m = parseTransform('translate(10,0) scale(2)')
    expect(m).toEqual([2, 0, 0, 2, 10, 0])
    const r = parseTransform('rotate(90 5 5)')
    expect(r[4]).toBeCloseTo(10)
    expect(r[5]).toBeCloseTo(0)
  })

  test('colours', () => {
    expect(parseColor('#fff', null)).toEqual({ r: 1, g: 1, b: 1, a: 1 })
    expect(parseColor('rgb(255, 0, 0)', null)).toEqual({ r: 1, g: 0, b: 0, a: 1 })
    expect(parseColor('rgba(0,0,255,0.5)', null)).toEqual({ r: 0, g: 0, b: 1, a: 0.5 })
    expect(parseColor('none', { r: 0, g: 0, b: 0, a: 1 })).toBeNull()
    expect(parseColor('url(#grad)', { r: 0, g: 0, b: 0, a: 1 })).toEqual({ r: 0, g: 0, b: 0, a: 1 })
    expect(parseColor('navy', null)).toEqual({ r: 0, g: 0, b: 128 / 255, a: 1 })
  })
})
