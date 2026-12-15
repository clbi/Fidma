import { describe, expect, test } from 'vitest'
import {
  copyNodes,
  cutNodes,
  decodeClipboardHtml,
  encodeClipboardHtml,
  pasteInPlace,
  pasteNodes,
  readFromDataTransfer,
  writeToDataTransfer,
} from './clipboard.ts'
import { FileDoc } from './file.ts'

function fixture() {
  const file = FileDoc.create()
  const page = file.pages()[0].id
  const frame = file.addNode('frame', { parentId: page }, { name: 'Card', x: 100, y: 50 })
  const title = file.addNode('text', { parentId: frame.id }, { name: 'Title', characters: 'Hej' })
  const box = file.addNode('rectangle', { parentId: frame.id }, { name: 'Box' })
  const loose = file.addNode('ellipse', { parentId: page }, { name: 'Dot', x: 5, y: 6 })
  return { file, page, frame, title, box, loose }
}

/** A DataTransfer stand-in: jsdom has none. */
class FakeTransfer {
  data = new Map<string, string>()
  setData(type: string, value: string) {
    this.data.set(type, value)
  }
  getData(type: string) {
    return this.data.get(type) ?? ''
  }
}

describe('copy', () => {
  test('copies subtrees once, roots in tree order', () => {
    const { file, frame, title, loose } = fixture()
    const data = copyNodes(file, [loose.id, title.id, frame.id])
    expect(data.roots).toEqual([frame.id, loose.id])
    expect(data.nodes.map((n) => n.name)).toEqual(['Card', 'Title', 'Box', 'Dot'])
    expect(data.sourceParentId).toBe(file.pages()[0].id)
  })

  test('the source parent is unknown when roots come from different parents', () => {
    const { file, title, loose } = fixture()
    expect(copyNodes(file, [title.id, loose.id]).sourceParentId).toBeNull()
  })
})

describe('paste', () => {
  test('pastes copies with new ids and keeps the structure', () => {
    const { file, page, frame } = fixture()
    const data = copyNodes(file, [frame.id])
    const [copy] = pasteNodes(file, data, { parentId: page, offset: { x: 10, y: 10 } })
    expect(copy).not.toBe(frame.id)
    const pasted = file.nodeOfType(copy, 'frame')!
    expect(pasted.name).toBe('Card')
    expect([pasted.x, pasted.y]).toEqual([110, 60])
    expect(file.children(copy).map((n) => n.name)).toEqual(['Title', 'Box'])
    expect(file.children(page).map((n) => n.name)).toEqual(['Card', 'Dot', 'Card'])
    // The original is untouched.
    expect(file.children(frame.id)).toHaveLength(2)
  })

  test('pastes at a position, in one undoable transaction', () => {
    const { file, page, loose } = fixture()
    let transactions = 0
    file.onChange(() => transactions++)
    const data = copyNodes(file, [loose.id])
    pasteNodes(file, data, { parentId: page, position: 0 })
    expect(file.children(page).map((n) => n.name)).toEqual(['Dot', 'Card', 'Dot'])
    expect(transactions).toBe(1)
  })

  test('pastes several roots in order into a container', () => {
    const { file, frame, title, box } = fixture()
    const data = copyNodes(file, [box.id, title.id])
    const ids = pasteNodes(file, data, { parentId: frame.id })
    expect(ids.map((id) => file.node(id)!.name)).toEqual(['Title', 'Box'])
    expect(file.children(frame.id).map((n) => n.name)).toEqual(['Title', 'Box', 'Title', 'Box'])
  })

  test('refuses a target that cannot hold children', () => {
    const { file, box, loose } = fixture()
    expect(() => pasteNodes(file, copyNodes(file, [loose.id]), { parentId: box.id })).toThrow(/cannot paste/)
  })

  test('cut removes the nodes, paste brings them back elsewhere', () => {
    const { file, page, frame, loose } = fixture()
    const data = cutNodes(file, [loose.id])
    expect(file.has(loose.id)).toBe(false)
    pasteNodes(file, data, { parentId: frame.id })
    expect(file.children(frame.id).map((n) => n.name)).toEqual(['Title', 'Box', 'Dot'])
    expect(file.children(page).map((n) => n.name)).toEqual(['Card'])
  })

  test('paste in place goes back under the source parent at the same position', () => {
    const { file, frame, box } = fixture()
    const page2 = file.addPage({ name: 'Two' })
    const data = copyNodes(file, [box.id], 'file-1')
    const [copy] = pasteInPlace(file, data, page2.id, 'file-1')
    expect(file.parentOf(copy)).toBe(frame.id)
    // From another file it lands on the fallback parent.
    const other = FileDoc.create()
    const [elsewhere] = pasteInPlace(other, data, other.pages()[0].id, 'file-2')
    expect(other.parentOf(elsewhere)).toBe(other.pages()[0].id)
    expect(other.node(elsewhere)?.name).toBe('Box')
  })

  test('an instance pasted with its component points to the new component', () => {
    const file = FileDoc.create()
    const page = file.pages()[0].id
    const component = file.addNode('component', { parentId: page }, { name: 'Button' })
    const instance = file.addNode('instance', { parentId: page }, { componentId: component.id, componentFileId: null })
    const outside = file.addNode('instance', { parentId: page }, { componentId: component.id, componentFileId: null })
    const [newComponent, newInstance] = pasteNodes(file, copyNodes(file, [component.id, instance.id]), { parentId: page })
    expect(file.nodeOfType(newInstance, 'instance')?.componentId).toBe(newComponent)
    const [alone] = pasteNodes(file, copyNodes(file, [outside.id]), { parentId: page })
    expect(file.nodeOfType(alone, 'instance')?.componentId).toBe(component.id)
  })
})

describe('system clipboard', () => {
  test('round trips through HTML, also with non-ASCII text', () => {
    const { file, frame } = fixture()
    file.update<'text'>(file.children(frame.id)[0].id, { characters: 'Smörgåsbord 🎨' })
    const data = copyNodes(file, [frame.id])
    const decoded = decodeClipboardHtml(encodeClipboardHtml(data))
    expect(decoded).toEqual(data)
  })

  test('ignores HTML that is not ours, or from a newer schema', () => {
    expect(decodeClipboardHtml('<b>hello</b>')).toBeNull()
    expect(decodeClipboardHtml('<span data-fidma-clipboard="!!!"></span>')).toBeNull()
    const { file, loose } = fixture()
    const data = { ...copyNodes(file, [loose.id]), schemaVersion: 999 }
    expect(decodeClipboardHtml(encodeClipboardHtml(data))).toBeNull()
  })

  test('copy and paste events', () => {
    const { file, page, loose } = fixture()
    const dt = new FakeTransfer()
    writeToDataTransfer(dt as unknown as DataTransfer, copyNodes(file, [loose.id]))
    expect(dt.getData('text/plain')).toBe('Dot')
    const data = readFromDataTransfer(dt as unknown as DataTransfer)!
    pasteNodes(file, data, { parentId: page })
    expect(file.children(page).map((n) => n.name)).toEqual(['Card', 'Dot', 'Dot'])
  })

  test('SVG text pastes as vectors', () => {
    const dt = new FakeTransfer()
    dt.setData('text/plain', '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24"><rect width="10" height="10"/></svg>')
    const data = readFromDataTransfer(dt as unknown as DataTransfer)!
    const file = FileDoc.create()
    const [frame] = pasteNodes(file, data, { parentId: file.pages()[0].id })
    expect(file.children(frame).map((n) => n.type)).toEqual(['vector'])
  })

  test('plain text is not a paste of nodes', () => {
    const dt = new FakeTransfer()
    dt.setData('text/plain', 'just words')
    expect(readFromDataTransfer(dt as unknown as DataTransfer)).toBeNull()
  })
})
