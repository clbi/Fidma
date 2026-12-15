import { describe, expect, it } from 'vitest'
import { createNode, DEFAULT_TEXT_STYLE, solid, type TextNode } from '../doc/schema'
import { Canvas2DRenderer } from './canvas2d'
import { IDENTITY } from './math'
import { Scene } from './scene'
import { recordingCanvas } from './testing'
import { applyTextCase, caretAt, cssFont, indexAtPoint, layoutText, selectionRects, styleRanges, type TextMeasurer } from './text'

/** Every character is half the font size wide; ascent 0.8, descent 0.2 of the size. */
const mono: TextMeasurer = {
  width: (text, font) => [...text].length * size(font) * 0.5,
  metrics: (font) => ({ ascent: size(font) * 0.8, descent: size(font) * 0.2 }),
}
function size(font: string) {
  return Number(/(\d+(?:\.\d+)?)px/.exec(font)![1])
}

function text(characters: string, init: Partial<TextNode> = {}): TextNode {
  return createNode('text', { id: 't', parentId: 'p', index: 'a0', characters, ...init }) as TextNode
}

describe('layoutText', () => {
  it('grows in width on one line per paragraph', () => {
    const layout = layoutText(text('Hello world\nHi'), mono)
    expect(layout.lines.map((l) => l.pieces.map((p) => p.text).join(''))).toEqual(['Hello world', 'Hi'])
    expect(layout.width).toBe(88) // 11 chars × 8
    // Auto line height: max(ascent + descent, 1.2 × size) = 19.2.
    expect(layout.lines[1].y).toBeCloseTo(19.2)
    expect(layout.height).toBe(Math.ceil(38.4))
  })

  it('wraps words in a fixed width and keeps trailing spaces out of the width', () => {
    const layout = layoutText(text('aaa bbb ccc', { autoResize: 'height', width: 50 }), mono)
    expect(layout.lines.map((l) => l.pieces.map((p) => p.text).join(''))).toEqual(['aaa ', 'bbb ', 'ccc'])
    expect(layout.lines[0].width).toBe(24)
    expect(layout.width).toBe(50)
  })

  it('breaks a word longer than the line', () => {
    const layout = layoutText(text('abcdefghij', { autoResize: 'height', width: 32 }), mono)
    expect(layout.lines.map((l) => l.pieces[0].text)).toEqual(['abcd', 'efgh', 'ij'])
    expect(layout.lines[1].start).toBe(4)
  })

  it('aligns lines', () => {
    const base = { autoResize: 'none' as const, width: 100, height: 100 }
    expect(layoutText(text('ab', { ...base, textAlign: 'right' }), mono).lines[0].x).toBe(84)
    expect(layoutText(text('ab', { ...base, textAlign: 'center' }), mono).lines[0].x).toBe(42)
    const mid = layoutText(text('ab', { ...base, textVerticalAlign: 'bottom' }), mono)
    expect(mid.lines[0].y + mid.lines[0].height).toBeCloseTo(100)
  })

  it('justifies all lines but the last of a paragraph', () => {
    const layout = layoutText(text('aa bb cc dd', { autoResize: 'height', width: 64, textAlign: 'justify' }), mono)
    const [first, last] = layout.lines
    expect(first.pieces.at(-2)!.x + first.pieces.at(-2)!.width).toBeCloseTo(64)
    expect(last.pieces.at(-1)!.x + last.pieces.at(-1)!.width).toBeLessThan(64)
  })

  it('applies rich text runs, letter spacing and line height', () => {
    const t = text('ab cd', {
      runs: [{ start: 3, end: 5, style: { fontSize: 32, fontWeight: 700 } }],
      style: { ...DEFAULT_TEXT_STYLE, letterSpacing: { unit: 'px', value: 2 }, lineHeight: { unit: 'percent', value: 150 } },
    })
    const layout = layoutText(t, mono)
    const pieces = layout.lines[0].pieces
    expect(pieces.map((p) => p.style.fontSize)).toEqual([16, 16, 32])
    expect(pieces[0].width).toBe(2 * 8 + 2 * 2)
    expect(pieces[2].style.font).toContain('700 32px')
    // Percent line height uses each run's size: 150% of 32.
    expect(layout.lines[0].height).toBe(48)
  })

  it('numbers and indents list paragraphs', () => {
    const t = text('one\ntwo\nthree', {
      paragraphs: [
        { start: 0, end: 3, listType: 'number', indent: 0 },
        { start: 4, end: 7, listType: 'number', indent: 0 },
        { start: 8, end: 13, listType: 'bullet', indent: 1 },
      ],
    })
    const layout = layoutText(t, mono)
    expect(layout.lines.map((l) => l.marker?.text)).toEqual(['1.', '2.', '•'])
    expect(layout.lines[2].x).toBe(48)
  })

  it('applies text case', () => {
    expect(applyTextCase('hello world', 'title', true)).toBe('Hello World')
    expect(applyTextCase('Hello', 'upper', true)).toBe('HELLO')
  })

  it('splits style ranges and merges equal neighbours', () => {
    const ranges = styleRanges({ characters: 'abcdef', style: DEFAULT_TEXT_STYLE, runs: [{ start: 2, end: 4, style: { italic: true } }, { start: 4, end: 6, style: { italic: true } }] })
    expect(ranges.map((r) => [r.start, r.end, r.style.italic])).toEqual([
      [0, 2, false],
      [2, 6, true],
    ])
  })

  it('quotes font families with spaces', () => {
    expect(cssFont({ fontFamily: 'Open Sans', fontWeight: 400, italic: true, fontSize: 12 })).toBe('italic 400 12px "Open Sans", sans-serif')
  })
})

describe('caret and selection', () => {
  const layout = layoutText(text('aaa bbb\ncc', { autoResize: 'height', width: 40 }), mono)

  it('places the caret by index', () => {
    expect(caretAt(layout, 0, mono)).toMatchObject({ x: 0, y: 0 })
    expect(caretAt(layout, 2, mono).x).toBe(16)
    // Index 4 starts the wrapped second line.
    expect(caretAt(layout, 4, mono)).toMatchObject({ x: 0, y: layout.lines[1].y })
    expect(caretAt(layout, 10, mono)).toMatchObject({ x: 16, y: layout.lines[2].y })
  })

  it('finds the index at a point', () => {
    expect(indexAtPoint(layout, { x: 17, y: 2 }, mono)).toBe(2)
    expect(indexAtPoint(layout, { x: 100, y: layout.lines[1].y + 1 }, mono)).toBe(7)
    expect(indexAtPoint(layout, { x: 3, y: 999 }, mono)).toBe(8)
  })

  it('covers a selection with one rect per line', () => {
    const rects = selectionRects(layout, 1, 9, mono)
    expect(rects).toHaveLength(3)
    expect(rects[0].minX).toBe(8)
    expect(rects[2].maxX).toBe(8)
  })
})

describe('text rendering', () => {
  it('draws glyphs with the run font and fill, and decorations', () => {
    const canvas = recordingCanvas()
    const renderer = new Canvas2DRenderer(canvas, { measurer: mono })
    const node = text('Hi there', {
      fills: [solid({ r: 1, g: 0, b: 0, a: 1 })],
      style: { ...DEFAULT_TEXT_STYLE, textDecoration: 'underline' },
    })
    const scene = Scene.fromNodes([createNode('page', { id: 'p', parentId: null, index: 'a0' }), node], ['p'])
    renderer.render({ scene, pageId: 'p', view: IDENTITY, background: false })
    const texts = canvas.calls.filter((c) => c.op === 'fillText')
    expect(texts.map((c) => c.args[0])).toEqual(['Hi', 'there'])
    expect(texts[0].style!.fillStyle).toBe('rgba(255, 0, 0, 1)')
    expect(texts[0].style!.font).toContain('16px Inter')
    // One underline per piece, spaces included.
    expect(canvas.calls.filter((c) => c.op === 'fillRect')).toHaveLength(3)
    expect(renderer.textLayout(scene.get('t') as TextNode)).toBe(renderer.textLayout(scene.get('t') as TextNode))
  })
})
