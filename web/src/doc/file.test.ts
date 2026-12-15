import { describe, expect, test } from 'vitest'
import * as Y from 'yjs'
import { FileDoc, FileVersionError, type FileChange } from './file.ts'
import { DOC_KEYS, SCHEMA_VERSION, solid, WHITE } from './schema.ts'

/** Two FileDocs that exchange every update, like two clients in a room. */
function connectedPair(): [FileDoc, FileDoc] {
  const a = FileDoc.create()
  const b = FileDoc.fromUpdate(a.encode())
  a.ydoc.on('update', (u: Uint8Array, origin: unknown) => {
    if (origin !== 'peer') Y.applyUpdate(b.ydoc, u, 'peer')
  })
  b.ydoc.on('update', (u: Uint8Array, origin: unknown) => {
    if (origin !== 'peer') Y.applyUpdate(a.ydoc, u, 'peer')
  })
  return [a, b]
}

function record(file: FileDoc): FileChange[] {
  const changes: FileChange[] = []
  file.onChange((c) => changes.push(c))
  return changes
}

function names(file: FileDoc, parentId: string): string[] {
  return file.children(parentId).map((n) => n.name)
}

describe('create and load', () => {
  test('a new file has a schema version and one page', () => {
    const file = FileDoc.create()
    expect(file.schemaVersion).toBe(SCHEMA_VERSION)
    const pages = file.pages()
    expect(pages).toHaveLength(1)
    expect(pages[0].name).toBe('Page 1')
  })

  test('round trips through an encoded update', () => {
    const file = FileDoc.create()
    const page = file.pages()[0]
    const frame = file.addNode('frame', { parentId: page.id }, { name: 'Home', width: 390 })
    file.addNode('rectangle', { parentId: frame.id }, { name: 'Card' })

    const loaded = FileDoc.fromUpdate(file.encode())
    expect(loaded.pages().map((p) => p.id)).toEqual([page.id])
    expect(loaded.nodeOfType(frame.id, 'frame')?.width).toBe(390)
    expect(names(loaded, frame.id)).toEqual(['Card'])
  })

  test('refuses a file from a newer schema', () => {
    const ydoc = new Y.Doc()
    ydoc.getMap(DOC_KEYS.meta).set('schemaVersion', SCHEMA_VERSION + 1)
    expect(() => new FileDoc(ydoc)).toThrow(FileVersionError)
  })

  test('reads missing fields as defaults', () => {
    const file = FileDoc.create()
    const page = file.pages()[0]
    const map = new Y.Map<unknown>()
    map.set('id', 'r1')
    map.set('type', 'rectangle')
    map.set('parentId', page.id)
    map.set('index', 'a0')
    file.ydoc.getMap<Y.Map<unknown>>(DOC_KEYS.nodes).set('r1', map)
    const node = file.nodeOfType('r1', 'rectangle')
    expect(node?.visible).toBe(true)
    expect(node?.cornerRadius).toBe(0)
  })
})

describe('writing', () => {
  test('addNode places children in order and at a position', () => {
    const file = FileDoc.create()
    const page = file.pages()[0].id
    file.addNode('rectangle', { parentId: page }, { name: 'a' })
    file.addNode('rectangle', { parentId: page }, { name: 'c' })
    file.addNode('rectangle', { parentId: page, position: 1 }, { name: 'b' })
    file.addNode('rectangle', { parentId: page, position: 0 }, { name: 'first' })
    expect(names(file, page)).toEqual(['first', 'a', 'b', 'c'])
  })

  test('addNode rejects a parent that cannot have children', () => {
    const file = FileDoc.create()
    const page = file.pages()[0].id
    const rect = file.addNode('rectangle', { parentId: page })
    expect(() => file.addNode('ellipse', { parentId: rect.id })).toThrow(/cannot have children/)
    expect(() => file.addNode('ellipse', { parentId: 'missing' })).toThrow(/no parent/)
  })

  test('update writes fields and copies compound values', () => {
    const file = FileDoc.create()
    const page = file.pages()[0].id
    const rect = file.addNode('rectangle', { parentId: page })
    const fills = [solid(WHITE)]
    file.update<'rectangle'>(rect.id, { x: 10, fills })
    fills[0].opacity = 0.1
    const read = file.nodeOfType(rect.id, 'rectangle')!
    expect(read.x).toBe(10)
    expect(read.fills).toEqual([solid(WHITE)])
  })

  test('update refuses identity fields', () => {
    const file = FileDoc.create()
    const rect = file.addNode('rectangle', { parentId: file.pages()[0].id })
    expect(() => file.update(rect.id, { parentId: 'x' } as never)).toThrow(/use move/)
  })

  test('update of an equal value makes no change', () => {
    const file = FileDoc.create()
    const rect = file.addNode('rectangle', { parentId: file.pages()[0].id }, { x: 5 })
    const changes = record(file)
    file.update<'rectangle'>(rect.id, { x: 5, fills: rect.fills })
    expect(changes).toHaveLength(0)
  })

  test('move reorders and reparents', () => {
    const file = FileDoc.create()
    const page = file.pages()[0].id
    const frame = file.addNode('frame', { parentId: page }, { name: 'frame' })
    const a = file.addNode('rectangle', { parentId: page }, { name: 'a' })
    file.addNode('rectangle', { parentId: page }, { name: 'b' })

    file.move(a.id, { parentId: page })
    expect(names(file, page)).toEqual(['frame', 'b', 'a'])
    file.move(a.id, { parentId: page, position: 0 })
    expect(names(file, page)).toEqual(['a', 'frame', 'b'])
    file.move(a.id, { parentId: frame.id })
    expect(names(file, page)).toEqual(['frame', 'b'])
    expect(names(file, frame.id)).toEqual(['a'])
    expect(file.parentOf(a.id)).toBe(frame.id)
  })

  test('move refuses to put a node inside itself', () => {
    const file = FileDoc.create()
    const outer = file.addNode('frame', { parentId: file.pages()[0].id })
    const inner = file.addNode('frame', { parentId: outer.id })
    expect(() => file.move(outer.id, { parentId: inner.id })).toThrow(/into itself/)
    expect(() => file.move(outer.id, { parentId: outer.id })).toThrow(/into itself/)
  })

  test('remove deletes the subtree', () => {
    const file = FileDoc.create()
    const page = file.pages()[0].id
    const frame = file.addNode('frame', { parentId: page })
    const child = file.addNode('rectangle', { parentId: frame.id })
    file.remove(frame.id)
    expect(file.has(frame.id)).toBe(false)
    expect(file.has(child.id)).toBe(false)
    expect(file.children(page)).toEqual([])
  })

  test('pages are added, moved and removed, but never the last one', () => {
    const file = FileDoc.create()
    const first = file.pages()[0]
    const second = file.addPage({ name: 'Page 2' })
    const zero = file.addPage({ name: 'Page 0', position: 0 })
    expect(file.pages().map((p) => p.name)).toEqual(['Page 0', 'Page 1', 'Page 2'])
    file.movePage(zero.id, 5)
    expect(file.pages().map((p) => p.name)).toEqual(['Page 1', 'Page 2', 'Page 0'])

    file.addNode('rectangle', { parentId: second.id })
    file.remove(second.id)
    file.remove(zero.id)
    expect(file.pages().map((p) => p.id)).toEqual([first.id])
    expect([...file.nodes()].map((n) => n.id)).toEqual([first.id])
    expect(() => file.remove(first.id)).toThrow(/last page/)
  })
})

describe('change events', () => {
  test('one event per transaction, mapped to node ids and fields', () => {
    const file = FileDoc.create()
    const page = file.pages()[0].id
    const a = file.addNode('rectangle', { parentId: page })
    const b = file.addNode('rectangle', { parentId: page })
    const changes = record(file)

    file.transact(() => {
      file.update<'rectangle'>(a.id, { x: 1, y: 2 })
      file.update<'rectangle'>(b.id, { opacity: 0.5 })
    })
    expect(changes).toHaveLength(1)
    const [change] = changes
    expect(change.local).toBe(true)
    expect(change.structure).toBe(false)
    expect([...change.changed].sort()).toEqual([a.id, b.id].sort())
    expect(change.fields.get(a.id)).toEqual(new Set(['x', 'y']))
    expect(change.fields.get(b.id)).toEqual(new Set(['opacity']))
  })

  test('add, move and remove are structure changes', () => {
    const file = FileDoc.create()
    const page = file.pages()[0].id
    const changes = record(file)
    const rect = file.addNode('rectangle', { parentId: page })
    file.addNode('rectangle', { parentId: page })
    file.move(rect.id, { parentId: page })
    file.remove(rect.id)

    expect(changes.map((c) => c.structure)).toEqual([true, true, true, true])
    expect(changes[0].fields.get(rect.id)).toEqual(new Set(['*']))
    expect(changes[2].fields.get(rect.id)).toEqual(new Set(['index']))
    expect([...changes[3].removed]).toEqual([rect.id])
    expect(changes[3].changed.has(rect.id)).toBe(false)
  })

  test('remote changes are not local, and reads see them', () => {
    const [a, b] = connectedPair()
    const page = a.pages()[0].id
    const changes = record(b)
    const rect = a.addNode('rectangle', { parentId: page }, { name: 'from a' })
    expect(changes).toHaveLength(1)
    expect(changes[0].local).toBe(false)
    expect(changes[0].origin).toBe('peer')
    expect(names(b, page)).toEqual(['from a'])

    a.update<'rectangle'>(rect.id, { name: 'renamed' })
    expect(b.node(rect.id)?.name).toBe('renamed')
  })

  test('unsubscribe stops events', () => {
    const file = FileDoc.create()
    const changes: FileChange[] = []
    const off = file.onChange((c) => changes.push(c))
    off()
    file.addPage()
    expect(changes).toHaveLength(0)
  })
})

describe('concurrent edits', () => {
  /** Applies edits on both sides while offline, then syncs. */
  function offlinePair() {
    const a = FileDoc.create()
    const b = FileDoc.fromUpdate(a.encode())
    const sync = () => {
      const fromA = Y.encodeStateAsUpdate(a.ydoc, Y.encodeStateVector(b.ydoc))
      const fromB = Y.encodeStateAsUpdate(b.ydoc, Y.encodeStateVector(a.ydoc))
      b.applyUpdate(fromA)
      a.applyUpdate(fromB)
    }
    return { a, b, sync }
  }

  test('concurrent inserts at the same place converge', () => {
    const { a, b, sync } = offlinePair()
    const page = a.pages()[0].id
    a.addNode('rectangle', { parentId: page }, { name: 'a' })
    b.addNode('rectangle', { parentId: page }, { name: 'b' })
    sync()
    expect(names(a, page)).toEqual(names(b, page))
    expect(names(a, page).sort()).toEqual(['a', 'b'])
  })

  test('crossed moves make a cycle that both repair the same way', () => {
    const { a, b, sync } = offlinePair()
    const page = a.pages()[0].id
    const x = a.addNode('frame', { parentId: page }, { id: 'xxxxxxxxxxxxxxxx' })
    const y = a.addNode('frame', { parentId: page }, { id: 'yyyyyyyyyyyyyyyy' })
    sync()
    a.move(x.id, { parentId: y.id })
    b.move(y.id, { parentId: x.id })
    sync()

    expect(a.tree()).toEqual(b.tree())
    expect(a.tree().repaired).toEqual([x.id])
    expect(a.children(page).map((n) => n.id)).toEqual([x.id])

    expect(a.repairTree()).toEqual([x.id])
    sync()
    expect(b.tree().repaired).toEqual([])
    expect(b.node(x.id)?.parentId).toBe(page)
    expect(a.repairTree()).toEqual([])
  })

  test('a node added under a parent that was deleted concurrently lands on the first page', () => {
    const { a, b, sync } = offlinePair()
    const page = a.pages()[0].id
    const frame = a.addNode('frame', { parentId: page })
    sync()
    a.remove(frame.id)
    const child = b.addNode('rectangle', { parentId: frame.id })
    sync()
    expect(a.parentOf(child.id)).toBe(page)
    expect(b.parentOf(child.id)).toBe(page)
  })

  test('last writer wins per field, never a merged compound value', () => {
    const { a, b, sync } = offlinePair()
    const page = a.pages()[0].id
    const rect = a.addNode('rectangle', { parentId: page })
    sync()
    a.update<'rectangle'>(rect.id, { fills: [solid(WHITE)], x: 1 })
    b.update<'rectangle'>(rect.id, { fills: [solid(WHITE, 0.5), solid(WHITE)], y: 2 })
    sync()
    const ra = a.nodeOfType(rect.id, 'rectangle')!
    const rb = b.nodeOfType(rect.id, 'rectangle')!
    expect(ra).toEqual(rb)
    expect([1, 2]).toContain(ra.fills.length)
    expect(ra.x).toBe(1)
    expect(ra.y).toBe(2)
  })
})

describe('records', () => {
  test('put, read, delete and change events', () => {
    const file = FileDoc.create()
    const changes = record(file)
    const style = { id: 's1', type: 'fill' as const, name: 'Brand/Red', description: '', index: 'a0', paints: [solid(WHITE)] }
    file.putRecord('styles', style)
    expect(file.record('styles', 's1')).toEqual(style)
    expect(file.records('styles')).toEqual([style])
    expect(changes.at(-1)!.records.get('styles')).toEqual(new Set(['s1']))
    file.putRecord('styles', style)
    expect(changes).toHaveLength(1)
    file.removeRecord('styles', 's1')
    expect(file.record('styles', 's1')).toBeNull()
    expect(changes).toHaveLength(2)
  })

  test('sync between peers', () => {
    const [a, b] = connectedPair()
    a.putRecord('variableCollections', { id: 'c', name: 'Theme', modes: [{ id: 'm', name: 'Light' }], defaultModeId: 'm', index: 'a0' })
    expect(b.record('variableCollections', 'c')?.name).toBe('Theme')
  })
})

describe('layers', () => {
  test('read, extra nodes, write and change', () => {
    const file = FileDoc.create()
    const page = file.pages()[0]
    const rect = file.addNode('rectangle', { parentId: page.id }, { name: 'R' })
    const seen: FileChange[] = []
    file.addLayer({
      read: (id, node) => (id === 'virtual' ? { ...rect, id: 'virtual', name: 'V' } : node && node.id === rect.id ? { ...node, name: `${node.name}!` } : undefined),
      extraNodes: () => [{ ...rect, id: 'virtual', name: 'V' }],
      write: (id, patch) => (id === 'virtual' ? null : { ...patch, opacity: 0.5 }),
      changed: (change) => seen.push(change),
    })
    expect(file.node(rect.id)?.name).toBe('R!')
    expect(file.storedNode(rect.id)?.name).toBe('R')
    expect(file.node('virtual')?.name).toBe('V')
    expect([...file.nodes()].map((n) => n.id)).toContain('virtual')
    file.update('virtual', { name: 'ignored' })
    file.update(rect.id, { name: 'S' })
    expect(file.storedNode(rect.id)).toMatchObject({ name: 'S', opacity: 0.5 })
    expect(seen).toHaveLength(1)
  })

  test('commit writes join the local transaction and see the touched fields', () => {
    const file = FileDoc.create()
    const page = file.pages()[0]
    const a = file.addNode('rectangle', { parentId: page.id })
    const b = file.addNode('rectangle', { parentId: page.id })
    const touched: string[][] = []
    file.addLayer({
      commit: (t) => {
        touched.push([...t.keys()])
        const fields = t.get(a.id)
        if (fields?.has('x')) file.update(b.id, { x: file.node(a.id)!.type === 'page' ? 0 : (file.node(a.id) as { x: number }).x })
      },
    })
    const changes = record(file)
    file.update(a.id, { x: 42 })
    expect(changes).toHaveLength(1)
    expect(file.node(b.id)).toMatchObject({ x: 42 })
    expect(touched).toEqual([[a.id], [b.id]])
    // Remote changes are not committed again.
    const other = FileDoc.fromUpdate(file.encode())
    other.addLayer({ commit: () => touched.push(['remote']) })
    other.applyUpdate(file.encode())
    expect(touched).toHaveLength(2)
  })
})
