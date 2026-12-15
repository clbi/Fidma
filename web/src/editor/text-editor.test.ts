import { afterEach, beforeEach, describe, expect, test } from 'vitest'
import { layoutText, SpatialIndex, type TextMeasurer } from '../canvas'
import { FileDoc } from '../doc/file.ts'
import type { NodeId, TextNode } from '../doc/schema.ts'
import { bindScene } from './scene-binding.ts'
import { Selection } from './selection.ts'
import { TextEditor, wordAt } from './text-editor.ts'
import { TextTool } from './tools/text.ts'
import type { ToolContext, ToolPointer } from './tools/types.ts'

const mono: TextMeasurer = {
  width: (text, font) => [...text].length * size(font) * 0.5,
  metrics: (font) => ({ ascent: size(font) * 0.8, descent: size(font) * 0.2 }),
}
function size(font: string) {
  return Number(/(\d+(?:\.\d+)?)px/.exec(font)![1])
}

let file: FileDoc
let page: NodeId
let editor: TextEditor
let ctx: ToolContext
let host: HTMLElement

function at(x: number, y: number): ToolPointer {
  return { world: { x, y }, screen: { x, y }, shift: false, alt: false, mod: false, clicks: 1 }
}

function type(value: string) {
  const ta = host.querySelector('textarea')!
  ta.value = value
  ta.setSelectionRange(value.length, value.length)
  ta.dispatchEvent(new Event('input'))
}

const text = (id: NodeId) => file.node(id) as TextNode

beforeEach(() => {
  file = FileDoc.create()
  page = file.pages()[0].id
  const { scene } = bindScene(file)
  host = document.createElement('div')
  document.body.append(host)
  ctx = {
    file,
    scene,
    index: new SpatialIndex(scene),
    selection: new Selection(),
    pageId: () => page,
    zoom: () => 1,
    invalidate: () => {},
    setTool: () => {},
    editText: (id, p) => editor.start(id, p),
  }
  editor = new TextEditor({ ...ctx, host, layout: (n) => layoutText(n, mono), measurer: mono })
})

afterEach(() => {
  editor.dispose()
  host.remove()
})

describe('text tool and editor', () => {
  test('a click makes a text that grows with what is typed', () => {
    const tool = new TextTool(ctx)
    tool.down(at(300, 300))
    tool.up()
    const id = editor.editing!
    expect(text(id).autoResize).toBe('width')
    type('Hello')
    // 5 characters × 8 px at the default 16 px size.
    expect(text(id)).toMatchObject({ characters: 'Hello', width: 40 })
  })

  test('a dragged box wraps and grows in height', () => {
    const tool = new TextTool(ctx)
    tool.down(at(0, 0))
    tool.move(at(48, 10))
    tool.up()
    const id = editor.editing!
    expect(text(id)).toMatchObject({ autoResize: 'height', width: 48 })
    type('aaaa bbbb cccc')
    expect(text(id).height).toBeGreaterThan(30)
  })

  test('stopping an empty text removes it', () => {
    const tool = new TextTool(ctx)
    tool.down(at(0, 0))
    tool.up()
    const id = editor.editing!
    editor.stop()
    expect(file.has(id)).toBe(false)
  })

  test('styles apply to the selected range while editing', () => {
    const node = file.addNode('text', { parentId: page }, { characters: 'hello world', width: 88, height: 20 })
    editor.start(node.id, 'all')
    const ta = host.querySelector('textarea')!
    ta.setSelectionRange(6, 11)
    editor.applyStyle(node.id, { fontWeight: 700 })
    expect(text(node.id).runs).toEqual([{ start: 6, end: 11, style: { fontWeight: 700 } }])
    editor.setListType(node.id, 'bullet')
    expect(text(node.id).paragraphs[0]).toMatchObject({ listType: 'bullet' })
  })

  test('a pointer outside the edited text stops editing', () => {
    const node = file.addNode('text', { parentId: page }, { characters: 'hi', width: 16, height: 20 })
    editor.start(node.id, 'all')
    expect(editor.pointerDown({ x: 8, y: 8 }, false, 1)).toBe(true)
    expect(editor.range).toEqual({ start: 1, end: 1 })
    expect(editor.pointerDown({ x: 500, y: 500 }, false, 1)).toBe(false)
    expect(editor.editing).toBeNull()
  })

  test('wordAt', () => {
    expect(wordAt('hello world', 7)).toEqual([6, 11])
    expect(wordAt('hello world', 5)).toEqual([0, 5])
  })
})
