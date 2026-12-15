import { describe, expect, test } from 'vitest'
import { DEFAULT_TEXT_STYLE } from '../doc/schema.ts'
import { applyStyle, diffText, listTypeAt, paragraphRanges, setListType, spliceText, styleAt } from './text-edit.ts'

const bold = { fontWeight: 700 }

describe('diffText', () => {
  test('finds the changed middle', () => {
    expect(diffText('hello world', 'hello brave world')).toEqual({ start: 6, end: 6, insert: 'brave ' })
    expect(diffText('aaa', 'aa')).toEqual({ start: 2, end: 3, insert: '' })
    expect(diffText('abc', 'axc')).toEqual({ start: 1, end: 2, insert: 'x' })
  })
})

describe('spliceText', () => {
  const content = { characters: 'hello world', runs: [{ start: 0, end: 5, style: bold }], paragraphs: [] }

  test('typing at the end of a run extends it', () => {
    expect(spliceText(content, 5, 5, '!').runs).toEqual([{ start: 0, end: 6, style: bold }])
  })

  test('text before a run shifts it', () => {
    const r = spliceText({ ...content, runs: [{ start: 6, end: 11, style: bold }] }, 0, 0, '>> ')
    expect(r.characters).toBe('>> hello world')
    expect(r.runs).toEqual([{ start: 9, end: 14, style: bold }])
  })

  test('deleting a run removes it', () => {
    expect(spliceText(content, 0, 6, '').runs).toEqual([])
  })

  test('a line break in a list item continues the list', () => {
    const list = { characters: 'one', runs: [], paragraphs: [{ start: 0, end: 3, listType: 'bullet' as const, indent: 0 }] }
    const r = spliceText(list, 3, 3, '\ntwo')
    expect(r.paragraphs).toEqual([
      { start: 0, end: 3, listType: 'bullet', indent: 0 },
      { start: 4, end: 7, listType: 'bullet', indent: 0 },
    ])
  })
})

describe('styles', () => {
  const node = { characters: 'hello world', style: DEFAULT_TEXT_STYLE, runs: [] }

  test('a range gets a run', () => {
    const r = applyStyle(node, 6, 11, bold)
    expect(r.runs).toEqual([{ start: 6, end: 11, style: bold }])
    expect(styleAt({ ...node, ...r }, 7).fontWeight).toBe(700)
    expect(styleAt({ ...node, ...r }, 2).fontWeight).toBe(400)
  })

  test('a range inside a run splits it', () => {
    const withRun = { ...node, runs: [{ start: 0, end: 11, style: { italic: true } }] }
    expect(applyStyle(withRun, 2, 4, bold).runs).toEqual([
      { start: 0, end: 2, style: { italic: true } },
      { start: 2, end: 4, style: { italic: true, fontWeight: 700 } },
      { start: 4, end: 11, style: { italic: true } },
    ])
  })

  test('no range sets the node style and clears the key from runs', () => {
    const withRun = { ...node, runs: [{ start: 0, end: 5, style: { fontSize: 30, italic: true } }] }
    const r = applyStyle(withRun, 3, 3, { fontSize: 20 })
    expect(r.style.fontSize).toBe(20)
    expect(r.runs).toEqual([{ start: 0, end: 5, style: { italic: true } }])
  })
})

describe('lists', () => {
  const node = { characters: 'a\nb\nc', paragraphs: [] }
  test('paragraph ranges', () => {
    expect(paragraphRanges('a\nb\n')).toEqual([
      { start: 0, end: 1 },
      { start: 2, end: 3 },
      { start: 4, end: 4 },
    ])
  })
  test('sets the list type of touched paragraphs', () => {
    const paragraphs = setListType(node, 2, 4, 'number')
    expect(paragraphs.map((p) => p.start)).toEqual([2, 4])
    expect(listTypeAt({ ...node, paragraphs }, 2, 4)).toBe('number')
    expect(listTypeAt({ ...node, paragraphs }, 0, 4)).toBe('none')
    expect(setListType({ ...node, paragraphs }, 0, 5, 'none')).toEqual([])
  })
})
