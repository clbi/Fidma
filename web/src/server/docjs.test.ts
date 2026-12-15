import { describe, expect, test } from 'vitest'
import * as Y from 'yjs'
import { FileDoc } from '../doc/file.ts'
import { cachedSeq, forget, handle, run, type Op } from './docjs.ts'

function seeded(): { file: FileDoc; log: Uint8Array[] } {
  const file = FileDoc.create()
  return { file, log: [file.encode()] }
}

describe('docjs', () => {
  test('reads pages and a tree', () => {
    const { file, log } = seeded()
    const page = file.pages()[0]
    const frame = file.addNode('frame', { parentId: page.id }, { name: 'Card', width: 200, height: 100 })
    file.addNode('text', { parentId: frame.id }, { name: 'Title', characters: 'Hello' })
    log[0] = file.encode()
    expect(handle(log, { read: { kind: 'pages' } }).result).toEqual([{ id: page.id, name: 'Page 1', children: 1 }])
    const tree = handle(log, { read: { kind: 'tree' } }).result as { nodes: { children: { name: string; children: { characters: string }[] }[] }[] }
    expect(tree.nodes[0].children[0].name).toBe('Card')
    expect(tree.nodes[0].children[0].children[0].characters).toBe('Hello')
    const shallow = handle(log, { read: { kind: 'tree', depth: 1 } }).result as { nodes: { children: { childCount: number }[] }[] }
    expect(shallow.nodes[0].children[0].childCount).toBe(1)
    expect(handle(log, { read: { kind: 'search', query: 'hel' } }).result).toHaveLength(1)
  })

  test('edits make one update that other copies can apply', () => {
    const { file, log } = seeded()
    const page = file.pages()[0]
    const out = handle(log, {
      ops: [
        { op: 'create', type: 'frame', parentId: page.id, fields: { name: 'Box', width: 50, height: 40 }, ref: 'box' },
        { op: 'create', type: 'rectangle', parentId: '$box', fields: { name: 'Inner' }, ref: 'r' },
        { op: 'update', id: '$r', fields: { x: 5 } },
      ],
      read: { kind: 'tree' },
    })
    expect(out.update.length).toBeGreaterThan(2)
    file.applyUpdate(out.update)
    const box = file.node(out.created.box)!
    expect(box.name).toBe('Box')
    const inner = file.node(out.created.r)!
    expect(inner.parentId).toBe(box.id)
    expect('x' in inner && inner.x).toBe(5)

    const del = handle([file.encode()], { ops: [{ op: 'delete', id: box.id }] })
    file.applyUpdate(del.update)
    expect(file.node(box.id)).toBeNull()
    expect(file.node(inner.id)).toBeNull()
  })

  test('completes partial paints and text styles', () => {
    const { file, log } = seeded()
    const page = file.pages()[0]
    const red = { type: 'solid', color: { r: 1, g: 0, b: 0 } }
    const out = handle(log, {
      ops: [
        { op: 'create', type: 'rectangle', parentId: page.id, fields: { fills: [red], strokes: [red] }, ref: 'r' },
        { op: 'create', type: 'text', parentId: page.id, fields: { characters: 'Hi', style: { fontSize: 24, lineHeight: 30 } }, ref: 't' },
      ],
    })
    file.applyUpdate(out.update)
    const rect = file.node(out.created.r) as unknown as { fills: unknown[]; strokes: unknown[] }
    const solid = { type: 'solid', color: { r: 1, g: 0, b: 0, a: 1 }, opacity: 1, visible: true }
    expect(rect.fills).toEqual([solid])
    expect(rect.strokes).toEqual([solid])
    const text = file.node(out.created.t) as unknown as { style: Record<string, unknown> }
    expect(text.style).toMatchObject({ fontFamily: 'Inter', fontSize: 24, italic: false, lineHeight: { unit: 'px', value: 30 }, textCase: 'original' })

    // An update merges over the node's current style.
    const upd = handle([file.encode()], { ops: [{ op: 'update', id: out.created.t, fields: { style: { fontWeight: 700 } } }] })
    file.applyUpdate(upd.update)
    expect((file.node(out.created.t) as unknown as { style: Record<string, unknown> }).style).toMatchObject({ fontSize: 24, fontWeight: 700 })

    expect(() => handle(log, { ops: [{ op: 'create', type: 'rectangle', parentId: page.id, fields: { fills: [{ type: 'solid' }] } }] })).toThrow(/color/)
    expect(() => handle(log, { ops: [{ op: 'create', type: 'rectangle', parentId: page.id, fields: { fills: [{ type: 'paint' }] } }] })).toThrow(/type must be/)
  })

  test('refuses unknown fields, wrong types and missing nodes', () => {
    const { file, log } = seeded()
    const page = file.pages()[0]
    expect(() => handle(log, { ops: [{ op: 'create', type: 'rectangle', parentId: page.id, fields: { colour: 1 } }] })).toThrow(/no field colour/)
    expect(() => handle(log, { ops: [{ op: 'create', type: 'rectangle', parentId: page.id, fields: { width: 'wide' } }] })).toThrow(/must be number/)
    expect(() => handle(log, { ops: [{ op: 'update', id: 'nope', fields: {} }] })).toThrow(/no node nope/)
    expect(() => handle(log, { ops: [{ op: 'create', type: 'page', parentId: page.id }] })).toThrow(/cannot create/)
  })

  test('an empty file gets its first page', () => {
    const page = (op: Op) => {
      const out = handle([], { ops: [op, { op: 'createPage', name: 'Next' }], read: { kind: 'pages' } })
      const doc = new Y.Doc()
      Y.applyUpdate(doc, out.update)
      expect(new FileDoc(doc).pages()).toHaveLength(2)
      return out
    }
    // Creating a page first makes that page the first one.
    const named = page({ op: 'createPage', name: 'Flow', ref: 'p' })
    const pages = named.result as { id: string; name: string }[]
    expect(pages.map((p) => p.name)).toEqual(['Flow', 'Next'])
    expect(named.created.p).toBe(pages[0].id)
    expect((page({ op: 'createPage' }).result as { name: string }[]).map((p) => p.name)).toEqual(['Page 1', 'Next'])
  })

  test('no change, no update', () => {
    const { file, log } = seeded()
    const out = handle(log, { ops: [{ op: 'update', id: file.pages()[0].id, fields: { name: 'Page 1' } }] })
    expect(out.update.length).toBe(0)
  })

  test('run caches files and applies only new updates', () => {
    const { file, log } = seeded()
    const ab = (u: Uint8Array) => u.buffer.slice(u.byteOffset, u.byteOffset + u.byteLength) as ArrayBuffer
    const out = run('f', true, 1, [ab(log[0])], JSON.stringify({ read: { kind: 'pages' } }))
    expect(JSON.parse(out.result).result).toHaveLength(1)
    expect(out.update.byteLength).toBe(0)
    expect(cachedSeq('f')).toBe(1)

    const edit = run('f', false, 1, [], JSON.stringify({ ops: [{ op: 'createPage', name: 'B' }] }))
    expect(edit.update.byteLength).toBeGreaterThan(2)
    // Someone else adds a page; the cache gets only that update (and its own again).
    file.applyUpdate(new Uint8Array(edit.update))
    const before = file.encode()
    file.addPage({ name: 'C' })
    const theirs = Y.encodeStateAsUpdate(file.ydoc, Y.encodeStateVectorFromUpdate(before))
    const read = run('f', false, 3, [edit.update, ab(theirs)], JSON.stringify({ read: { kind: 'pages' } }))
    expect(JSON.parse(read.result).result.map((p: { name: string }) => p.name)).toEqual(['Page 1', 'B', 'C'])
    expect(cachedSeq('f')).toBe(3)

    // A failed edit drops the cache; a failed read keeps it.
    expect(() => run('f', false, 3, [], JSON.stringify({ read: { kind: 'nodes', ids: [] }, ops: [{ op: 'delete', id: 'x' }] }))).toThrow()
    expect(cachedSeq('f')).toBe(-1)
    run('f', true, 3, [ab(file.encode())], '{}')
    expect(() => run('f', false, 3, [], JSON.stringify({ read: { kind: 'tree', rootId: 'x' } }))).toThrow()
    expect(cachedSeq('f')).toBe(3)
    forget('f')
    expect(cachedSeq('f')).toBe(-1)
  })
})

describe('locate', () => {
  test('sums positions up to the page', () => {
    const { file } = seeded()
    const page = file.pages()[0]
    const frame = file.addNode('frame', { parentId: page.id }, { x: 100, y: 50 })
    const rect = file.addNode('rectangle', { parentId: frame.id }, { x: 10, y: 5 })
    expect(handle([file.encode()], { read: { kind: 'locate', ids: [rect.id] } }).result).toEqual([
      { id: rect.id, pageId: page.id, x: 110, y: 55 },
    ])
  })
})
