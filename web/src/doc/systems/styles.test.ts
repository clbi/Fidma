import { describe, expect, test } from 'vitest'
import { FileDoc, type FileChange } from '../file.ts'
import { solid, type FrameNode, type RectangleNode, type TextNode } from '../schema.ts'
import { FileUndo } from '../undo.ts'
import { installSystems } from './index.ts'
import {
  addMode,
  applyStyle,
  bindVariable,
  createCollection,
  createStyleFrom,
  createVariable,
  deleteRecord,
  resolveVariable,
  setMode,
  setVariableValue,
} from './styles.ts'

const RED = { r: 1, g: 0, b: 0, a: 1 }
const BLUE = { r: 0, g: 0, b: 1, a: 1 }
const WHITE = { r: 1, g: 1, b: 1, a: 1 }

function upd(file: FileDoc, id: string, patch: Record<string, unknown>): void {
  file.update(id, patch as never)
}

function setup() {
  const file = FileDoc.create()
  installSystems(file)
  const page = file.pages()[0].id
  const frame = file.addNode('frame', { parentId: page }, { id: 'f' })
  const a = file.addNode('rectangle', { parentId: frame.id }, { id: 'a', fills: [solid(RED)] })
  const b = file.addNode('rectangle', { parentId: frame.id }, { id: 'b', fills: [solid(WHITE)] })
  return { file, page, frame, a, b }
}

describe('styles', () => {
  test('create from a node, apply to another, and a style edit shows on both', () => {
    const { file, a, b } = setup()
    const style = createStyleFrom(file, a.id, 'fillStyleId', 'Brand/Red')!
    applyStyle(file, [b.id], 'fillStyleId', style.id)
    expect((file.node(b.id) as RectangleNode).fills).toEqual([solid(RED)])
    const changes: FileChange[] = []
    file.onChange((c) => changes.push(c))
    file.putRecord('styles', { ...style, type: 'fill', paints: [solid(BLUE)] })
    expect((file.node(a.id) as RectangleNode).fills).toEqual([solid(BLUE)])
    expect((file.node(b.id) as RectangleNode).fills).toEqual([solid(BLUE)])
    expect([...changes[0].changed]).toEqual(expect.arrayContaining([a.id, b.id]))
  })

  test('editing the field detaches; detaching keeps what was shown', () => {
    const { file, a, b } = setup()
    const style = createStyleFrom(file, a.id, 'fillStyleId', 'Red')!
    upd(file, a.id, { fills: [solid(WHITE)] })
    expect(file.node(a.id)).toMatchObject({ fillStyleId: null, fills: [solid(WHITE)] })
    applyStyle(file, [b.id], 'fillStyleId', style.id)
    applyStyle(file, [b.id], 'fillStyleId', null)
    file.putRecord('styles', { ...style, type: 'fill', paints: [solid(BLUE)] })
    expect(file.node(b.id)).toMatchObject({ fillStyleId: null, fills: [solid(RED)] })
  })

  test('text and effect styles', () => {
    const { file, frame } = setup()
    const text = file.addNode('text', { parentId: frame.id }, { characters: 'Hi' })
    upd(file, text.id, { style: { ...(file.node(text.id) as TextNode).style, fontSize: 32 } })
    const ts = createStyleFrom(file, text.id, 'textStyleId', 'H1')!
    file.putRecord('styles', { ...ts, type: 'text', style: { ...(ts.type === 'text' ? ts.style : ({} as never)), fontSize: 40 } })
    expect((file.node(text.id) as TextNode).style.fontSize).toBe(40)
    const shadow = { type: 'drop-shadow' as const, color: RED, offset: { x: 0, y: 2 }, radius: 4, spread: 0, visible: true }
    upd(file, frame.id, { effects: [shadow] })
    const es = createStyleFrom(file, frame.id, 'effectStyleId', 'Shadow')!
    expect(es.type).toBe('effect')
    expect((file.node(frame.id) as FrameNode).effectStyleId).toBe(es.id)
  })

  test('deleting a style keeps the values on the nodes', () => {
    const { file, a } = setup()
    const style = createStyleFrom(file, a.id, 'fillStyleId', 'Red')!
    deleteRecord(file, 'styles', style.id)
    expect(file.node(a.id)).toMatchObject({ fillStyleId: null, fills: [solid(RED)] })
  })

  test('styles apply inside instances, and overrides detach there', () => {
    const { file, page, a } = setup()
    const style = createStyleFrom(file, a.id, 'fillStyleId', 'Red')!
    const main = file.addNode('component', { parentId: page }, { id: 'm' })
    file.addNode('rectangle', { parentId: main.id }, { id: 'r', fillStyleId: style.id })
    file.addNode('instance', { parentId: page }, { id: 'i', componentId: 'm' })
    expect((file.node('i;r') as RectangleNode).fills).toEqual([solid(RED)])
    upd(file, 'i;r', { fills: [solid(BLUE)] })
    expect((file.node('i;r') as RectangleNode).fills).toEqual([solid(BLUE)])
    file.putRecord('styles', { ...style, type: 'fill', paints: [solid(WHITE)] })
    expect((file.node('i;r') as RectangleNode).fills).toEqual([solid(BLUE)])
    expect((file.node('r') as RectangleNode).fills).toEqual([solid(WHITE)])
  })

  test('undo takes back a style edit', () => {
    const { file, a } = setup()
    const style = createStyleFrom(file, a.id, 'fillStyleId', 'Red')!
    const undo = new FileUndo(file)
    file.putRecord('styles', { ...style, type: 'fill', paints: [solid(BLUE)] })
    undo.undo()
    expect((file.node(a.id) as RectangleNode).fills).toEqual([solid(RED)])
  })
})

describe('variables', () => {
  test('modes: a frame picks a mode for everything inside it', () => {
    const { file, page, frame, a } = setup()
    const theme = createCollection(file, 'Theme')
    const dark = addMode(file, theme.id, 'Dark')!
    const bg = createVariable(file, theme.id, 'color', 'Background', WHITE)!
    setVariableValue(file, bg.id, dark, BLUE)
    bindVariable(file, [a.id], 'fills/0', bg.id)
    expect((file.node(a.id) as RectangleNode).fills[0]).toMatchObject({ color: WHITE })
    setMode(file, frame.id, theme.id, dark)
    expect((file.node(a.id) as RectangleNode).fills[0]).toMatchObject({ color: BLUE })
    // Moving it out of the frame shows the default mode again.
    file.move(a.id, { parentId: page })
    expect((file.node(a.id) as RectangleNode).fills[0]).toMatchObject({ color: WHITE })
  })

  test('numbers, strings, booleans and aliases', () => {
    const { file, frame, a } = setup()
    const c = createCollection(file, 'Tokens')
    const space = createVariable(file, c.id, 'number', 'space/md', 16)!
    const alias = createVariable(file, c.id, 'number', 'gap', { type: 'alias', id: space.id })!
    expect(resolveVariable(file, alias.id, {})).toBe(16)
    bindVariable(file, [frame.id], 'itemSpacing', alias.id)
    bindVariable(file, [a.id], 'width', space.id)
    expect(file.node(frame.id)).toMatchObject({ itemSpacing: 16 })
    expect(file.node(a.id)).toMatchObject({ width: 16 })
    const label = createVariable(file, c.id, 'string', 'label', 'Buy')!
    const shown = createVariable(file, c.id, 'boolean', 'shown', false)!
    const text = file.addNode('text', { parentId: frame.id }, { characters: 'x' })
    bindVariable(file, [text.id], 'characters', label.id)
    bindVariable(file, [text.id], 'visible', shown.id)
    expect(file.node(text.id)).toMatchObject({ characters: 'Buy', visible: false })
    // Writing a bound field unbinds it.
    upd(file, a.id, { width: 50 })
    expect(file.node(a.id)).toMatchObject({ width: 50, boundVariables: {} })
    // Unbinding keeps the value shown.
    bindVariable(file, [frame.id], 'itemSpacing', null)
    expect(file.node(frame.id)).toMatchObject({ itemSpacing: 16, boundVariables: {} })
  })

  test('bound sizes drive auto layout', () => {
    const { file, frame, a } = setup()
    upd(file, frame.id, { layoutMode: 'horizontal', layoutSizingHorizontal: 'hug' })
    const c = createCollection(file, 'Tokens')
    const w = createVariable(file, c.id, 'number', 'w', 40)!
    bindVariable(file, [a.id], 'width', w.id)
    const b = (file.node('b') as RectangleNode).width
    expect((file.node(frame.id) as FrameNode).width).toBe(40 + b)
    setVariableValue(file, w.id, c.defaultModeId, 140)
    expect((file.node(a.id) as RectangleNode).width).toBe(140)
    expect((file.node(frame.id) as FrameNode).width).toBe(140 + b)
  })
})
