import { describe, expect, test } from 'vitest'
import {
  DEFAULT_TRANSITION,
  DOC_KEYS,
  NODE_DEFAULTS,
  NODE_TYPES,
  SCHEMA_VERSION,
  buildTree,
  canHaveChildren,
  compareSiblings,
  createNode,
  indexAt,
  indexBetween,
  indexesAt,
  isDerivedId,
  isNodeType,
  newNodeId,
  normalizeNode,
  type Reaction,
  type TreeEntry,
} from './schema.ts'

describe('schema version', () => {
  test('is a positive integer', () => {
    expect(Number.isInteger(SCHEMA_VERSION)).toBe(true)
    expect(SCHEMA_VERSION).toBeGreaterThan(0)
  })
})

describe('node types', () => {
  test('every type has defaults', () => {
    for (const type of NODE_TYPES) expect(NODE_DEFAULTS[type]).toBeDefined()
  })

  test('isNodeType', () => {
    expect(isNodeType('frame')).toBe(true)
    expect(isNodeType('artboard')).toBe(false)
    expect(isNodeType(3)).toBe(false)
  })

  test('containers', () => {
    expect(canHaveChildren('frame')).toBe(true)
    expect(canHaveChildren('page')).toBe(true)
    expect(canHaveChildren('rectangle')).toBe(false)
    expect(canHaveChildren('instance')).toBe(false)
  })
})

describe('createNode', () => {
  test('fills in defaults and keeps overrides', () => {
    const rect = createNode('rectangle', { id: 'r', parentId: 'p', index: 'a0', width: 40 })
    expect(rect.width).toBe(40)
    expect(rect.height).toBe(100)
    expect(rect.name).toBe('Rectangle')
    expect(rect.fills).toHaveLength(1)
    expect(rect.cornerRadius).toBe(0)
  })

  test('does not share default objects between nodes', () => {
    const a = createNode('rectangle', { id: 'a', parentId: 'p', index: 'a0' })
    const b = createNode('rectangle', { id: 'b', parentId: 'p', index: 'a1' })
    expect(a.fills).not.toBe(b.fills)
    a.fills.push({ type: 'solid', color: { r: 1, g: 0, b: 0, a: 1 }, opacity: 1, visible: true })
    expect(b.fills).toHaveLength(1)
    expect(NODE_DEFAULTS.rectangle.fills).toHaveLength(1)
  })

  test('only pages have no parent', () => {
    expect(() => createNode('page', { id: 'p', parentId: null, index: 'a0' })).not.toThrow()
    // @ts-expect-error pages must have parentId null
    expect(() => createNode('page', { id: 'p', parentId: 'x', index: 'a0' })).toThrow()
    expect(() => createNode('frame', { id: 'f', parentId: null, index: 'a0' })).toThrow()
  })
})

describe('normalizeNode', () => {
  test('completes a partial record', () => {
    const node = normalizeNode({ id: 'e', type: 'ellipse', parentId: 'p', index: 'a0', x: 5 })
    expect(node).not.toBeNull()
    expect(node!.type).toBe('ellipse')
    if (node!.type === 'ellipse') {
      expect(node!.x).toBe(5)
      expect(node!.arcEnd).toBeCloseTo(2 * Math.PI)
    }
  })

  test('rejects records without id or with an unknown type', () => {
    expect(normalizeNode({ type: 'frame' })).toBeNull()
    expect(normalizeNode({ id: 'x', type: 'blob' })).toBeNull()
  })
})

describe('newNodeId', () => {
  test('is 16 URL-safe characters and unique', () => {
    const ids = new Set(Array.from({ length: 1000 }, newNodeId))
    expect(ids.size).toBe(1000)
    for (const id of ids) expect(id).toMatch(/^[0-9a-zA-Z]{16}$/)
  })
})

describe('fractional indexes', () => {
  test('indexBetween sorts between its bounds', () => {
    const first = indexBetween(null, null)
    const after = indexBetween(first, null)
    const before = indexBetween(null, first)
    const middle = indexBetween(first, after)
    expect([after, middle, before, first].sort()).toEqual([before, first, middle, after])
  })

  test('indexBetween rejects bounds in the wrong order', () => {
    expect(() => indexBetween('a1', 'a0')).toThrow()
    expect(() => indexBetween('a0', 'a0')).toThrow()
  })

  test('indexAt inserts at every position', () => {
    let list: string[] = []
    for (let i = 0; i < 50; i++) {
      const position = (i * 7) % (list.length + 1)
      const index = indexAt(list, position)
      list = [...list.slice(0, position), index, ...list.slice(position)]
      expect([...list].sort()).toEqual(list)
    }
    expect(new Set(list).size).toBe(list.length)
  })

  test('indexesAt returns ascending indexes', () => {
    const list = [indexBetween(null, null)]
    const keys = indexesAt(list, 1, 5)
    expect(keys).toHaveLength(5)
    expect([list[0], ...keys].sort()).toEqual([list[0], ...keys])
  })

  test('indexAt handles siblings that share an index', () => {
    // Two clients inserted at the same place: same index, different ids.
    const list = ['a0', 'a1', 'a1', 'a2']
    const index = indexAt(list, 2)
    expect(index > 'a1').toBe(true)
    expect(index < 'a2').toBe(true)
  })

  test('compareSiblings breaks ties by id', () => {
    const nodes = [
      { id: 'b', index: 'a1' },
      { id: 'c', index: 'a0' },
      { id: 'a', index: 'a1' },
    ]
    expect(nodes.sort(compareSiblings).map((n) => n.id)).toEqual(['c', 'a', 'b'])
  })
})

describe('buildTree', () => {
  const page = (id: string, index = 'a0'): TreeEntry => ({ id, type: 'page', parentId: null, index })
  const node = (id: string, parentId: string | null, index = 'a0', type: TreeEntry['type'] = 'frame'): TreeEntry => ({
    id,
    type,
    parentId,
    index,
  })

  test('orders pages and children', () => {
    const tree = buildTree(
      [page('p1'), page('p2'), node('f', 'p1', 'a1'), node('g', 'p1', 'a0'), node('r', 'f', 'a0', 'rectangle')],
      ['p2', 'p1'],
    )
    expect(tree.pages).toEqual(['p2', 'p1'])
    expect(tree.children.get('p1')).toEqual(['g', 'f'])
    expect(tree.children.get('f')).toEqual(['r'])
    expect(tree.children.get('p2')).toEqual([])
    expect(tree.parentOf.get('r')).toBe('f')
    expect(tree.repaired).toEqual([])
  })

  test('drops unknown and duplicate page ids and appends unlisted pages', () => {
    const tree = buildTree([page('p1'), page('p3'), page('p2')], ['p2', 'gone', 'p2'])
    expect(tree.pages).toEqual(['p2', 'p1', 'p3'])
  })

  test('puts orphans on the first page', () => {
    const tree = buildTree(
      [
        page('p1'),
        page('p2'),
        node('a', 'deleted'),
        node('b', 'b'),
        node('r', 'p1', 'a0', 'rectangle'),
        node('c', 'r', 'a1'),
        node('d', null),
      ],
      ['p2', 'p1'],
    )
    expect(tree.children.get('p2')).toEqual(['a', 'b', 'd', 'c'])
    expect(tree.repaired).toEqual(['a', 'b', 'c', 'd'])
  })

  test('breaks a cycle at its smallest id', () => {
    // Concurrently, one person moved x into y and another moved y into x.
    const tree = buildTree([page('p'), node('y', 'x'), node('x', 'y'), node('child', 'y', 'a1')], ['p'])
    expect(tree.parentOf.get('x')).toBe('p')
    expect(tree.parentOf.get('y')).toBe('x')
    expect(tree.children.get('y')).toEqual(['child'])
    expect(tree.repaired).toEqual(['x'])
  })

  test('breaks a longer cycle and keeps the tail that leads into it', () => {
    const tree = buildTree(
      [page('p'), node('tail', 'm'), node('m', 'k'), node('k', 'z'), node('z', 'm')],
      ['p'],
    )
    expect(tree.repaired).toEqual(['k'])
    expect(tree.parentOf.get('k')).toBe('p')
    expect(tree.parentOf.get('z')).toBe('m')
    expect(tree.parentOf.get('m')).toBe('k')
    expect(tree.parentOf.get('tail')).toBe('m')
  })

  test('gives the same tree whatever the input order', () => {
    const entries = [page('p'), node('a', 'b'), node('b', 'c'), node('c', 'a'), node('d', 'p'), node('e', 'gone')]
    const reference = buildTree(entries, ['p'])
    for (let i = 0; i < 10; i++) {
      const shuffled = [...entries].sort(() => Math.random() - 0.5)
      const tree = buildTree(shuffled, ['p'])
      expect([...tree.parentOf].sort()).toEqual([...reference.parentOf].sort())
      expect(tree.children.get('p')).toEqual(reference.children.get('p'))
      expect(tree.repaired).toEqual(reference.repaired)
    }
  })

  test('accepts derived nodes under an instance, and only those', () => {
    const tree = buildTree(
      [
        page('p'),
        node('i', 'p', 'a0', 'instance'),
        node('i;x', 'i', 'a0', 'rectangle'),
        node('stored', 'i', 'a1', 'rectangle'),
      ],
      ['p'],
    )
    expect(tree.children.get('i')).toEqual(['i;x'])
    expect(tree.repaired).toEqual(['stored'])
    expect(isDerivedId('i;x')).toBe(true)
    expect(isDerivedId('abc')).toBe(false)
  })

  test('with no pages, nothing is placed', () => {
    const tree = buildTree([node('a', 'x')], [])
    expect(tree.pages).toEqual([])
    expect(tree.parentOf.size).toBe(0)
  })
})

describe('Yjs layout', () => {
  test('a node survives a round trip through its node map', async () => {
    const Y = await import('yjs')
    const doc = new Y.Doc()
    const nodes = doc.getMap<InstanceType<typeof Y.Map>>(DOC_KEYS.nodes)
    const pages = doc.getArray<string>(DOC_KEYS.pages)
    const meta = doc.getMap(DOC_KEYS.meta)
    const pageNode = createNode('page', { id: 'p', parentId: null, index: indexBetween(null, null) })
    const text = createNode('text', { id: 't', parentId: 'p', index: indexBetween(null, null), characters: 'Hi' })
    doc.transact(() => {
      meta.set('schemaVersion', SCHEMA_VERSION)
      pages.push(['p'])
      for (const n of [pageNode, text]) nodes.set(n.id, new Y.Map(Object.entries(n)))
    })

    // A second client receives the update.
    const other = new Y.Doc()
    Y.applyUpdate(other, Y.encodeStateAsUpdate(doc))
    const otherNodes = other.getMap<InstanceType<typeof Y.Map>>(DOC_KEYS.nodes)
    const read = [...otherNodes.values()].map((m) => normalizeNode(m.toJSON())!)
    expect(read.find((n) => n.id === 't')).toEqual(text)
    expect(other.getMap(DOC_KEYS.meta).get('schemaVersion')).toBe(SCHEMA_VERSION)
    const tree = buildTree(read, other.getArray<string>(DOC_KEYS.pages).toArray())
    expect(tree.children.get('p')).toEqual(['t'])
  })
})

describe('prototyping fields', () => {
  test('scene nodes start without reactions and pages without flows', () => {
    const page = createNode('page', { id: 'p', parentId: null, index: 'a0' })
    expect(page).toMatchObject({ flows: [], prototypeDevice: 'none' })
    for (const type of NODE_TYPES) {
      if (type === 'page') continue
      expect(createNode(type, { id: type, parentId: 'p', index: 'a0' })).toHaveProperty('reactions', [])
    }
  })

  test('reactions keep their actions', () => {
    const reactions: Reaction[] = [
      { trigger: 'click', action: { type: 'navigate', destinationId: 'f2', transition: { ...DEFAULT_TRANSITION, type: 'push', direction: 'left' } } },
      { trigger: 'hover', action: { type: 'overlay', destinationId: 'menu', position: 'center', closeOnOutsideClick: true, background: true, transition: DEFAULT_TRANSITION } },
    ]
    const node = createNode('frame', { id: 'f', parentId: 'p', index: 'a0', reactions })
    expect(node.reactions).toEqual(reactions)
  })
})
