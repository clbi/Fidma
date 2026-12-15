import { describe, expect, test } from 'vitest'
import * as Y from 'yjs'
import { FileDoc, type FileChange } from '../file.ts'
import { solid, type InstanceNode, type SceneNode, type TextNode } from '../schema.ts'
import { addInstanceLayer } from './instances.ts'

/** Writes any fields, as panels do. */
function upd(file: FileDoc, id: string, patch: Record<string, unknown>): void {
  file.update(id, patch as never)
}

const RED = { r: 1, g: 0, b: 0, a: 1 }
const BLUE = { r: 0, g: 0, b: 1, a: 1 }

function setup() {
  const file = FileDoc.create()
  const { layer } = addInstanceLayer(file)
  const page = file.pages()[0].id
  const main = file.addNode('component', { parentId: page }, { id: 'main', name: 'Button', width: 100, height: 40 })
  const label = file.addNode('text', { parentId: main.id }, { id: 'label', characters: 'OK', x: 10, y: 10 })
  const bg = file.addNode('rectangle', { parentId: main.id, position: 0 }, { id: 'bg', fills: [solid(RED)] })
  const inst = file.addNode('instance', { parentId: page }, { id: 'inst', componentId: main.id, x: 300, width: 100, height: 40 })
  return { file, layer, page, main, label, bg, inst }
}

describe('instances', () => {
  test('show the main component content under derived ids', () => {
    const { file } = setup()
    expect(file.children('inst').map((n) => n.id)).toEqual(['inst;bg', 'inst;label'])
    const label = file.node('inst;label') as TextNode
    expect(label).toMatchObject({ type: 'text', characters: 'OK', parentId: 'inst' })
    expect(file.has('inst;label')).toBe(false)
    expect([...file.nodes()].map((n) => n.id)).toContain('inst;bg')
  })

  test('take inherited fields of the root from the main', () => {
    const { file, main } = setup()
    upd(file, main.id, { fills: [solid(BLUE)], cornerRadius: 8 })
    expect(file.node('inst')).toMatchObject({ fills: [solid(BLUE)], cornerRadius: 8, x: 300 })
  })

  test('edits of the main propagate, with one change event naming the derived nodes', () => {
    const { file, label } = setup()
    const changes: FileChange[] = []
    file.onChange((c) => changes.push(c))
    upd(file, label.id, { characters: 'Save' })
    expect((file.node('inst;label') as TextNode).characters).toBe('Save')
    expect(changes).toHaveLength(1)
    expect(changes[0].changed.has('inst;label')).toBe(true)
  })

  test('new and removed children of the main show up', () => {
    const { file, main, bg } = setup()
    const changes: FileChange[] = []
    file.onChange((c) => changes.push(c))
    file.addNode('ellipse', { parentId: main.id }, { id: 'dot' })
    expect(file.children('inst').map((n) => n.id)).toEqual(['inst;bg', 'inst;label', 'inst;dot'])
    file.remove(bg.id)
    expect(file.children('inst').map((n) => n.id)).toEqual(['inst;label', 'inst;dot'])
    expect(changes[1].removed.has('inst;bg')).toBe(true)
  })

  test('edits of derived nodes become overrides that survive main edits', () => {
    const { file, label } = setup()
    upd(file, 'inst;label', { characters: 'Cancel' })
    expect((file.storedNode('inst') as InstanceNode).overrides).toEqual({ label: { characters: 'Cancel' } })
    expect((file.node('inst;label') as TextNode).characters).toBe('Cancel')
    upd(file, label.id, { characters: 'Save', fills: [solid(BLUE)] })
    expect(file.node('inst;label')).toMatchObject({ characters: 'Cancel', fills: [solid(BLUE)] })
  })

  test('edits of inherited root fields are overrides; placement is the instance own', () => {
    const { file, main } = setup()
    upd(file, 'inst', { fills: [solid(BLUE)], x: 500 })
    const stored = file.storedNode('inst') as InstanceNode
    expect(stored.overrides).toEqual({ '': { fills: [solid(BLUE)] } })
    expect(stored.x).toBe(500)
    upd(file, main.id, { fills: [solid(RED)] })
    expect(file.node('inst')).toMatchObject({ fills: [solid(BLUE)] })
  })

  test('nested instances expand, with overrides from the outer instance', () => {
    const { file, page, main } = setup()
    const card = file.addNode('component', { parentId: page }, { id: 'card' })
    file.addNode('instance', { parentId: card.id }, { id: 'btn', componentId: main.id, overrides: { label: { characters: 'Buy' } } })
    file.addNode('instance', { parentId: page }, { id: 'c1', componentId: card.id })
    expect((file.node('c1;btn;label') as TextNode).characters).toBe('Buy')
    expect(file.node('c1;btn;label')?.parentId).toBe('c1;btn')
    upd(file, 'c1;btn;label', { characters: 'Sell' })
    expect((file.storedNode('c1') as InstanceNode).overrides).toEqual({ 'btn;label': { characters: 'Sell' } })
    expect((file.node('c1;btn;label') as TextNode).characters).toBe('Sell')
    // Edits of the innermost main still reach the outer instance.
    upd(file, 'bg', { opacity: 0.5 })
    expect(file.node('c1;btn;bg')).toMatchObject({ opacity: 0.5 })
  })

  test('an instance of a component that contains itself stops', () => {
    const { file, main } = setup()
    file.addNode('instance', { parentId: main.id }, { id: 'loop', componentId: main.id })
    const ids = [...file.nodes()].map((n) => n.id)
    expect(ids.filter((id) => id.startsWith('inst;'))).toEqual(['inst;bg', 'inst;label', 'inst;loop'])
  })

  test('a missing main shows the instance empty', () => {
    const { file, main } = setup()
    file.remove(main.id)
    expect(file.children('inst')).toEqual([])
    expect(file.node('inst')?.type).toBe('instance')
  })

  test('deleting a derived node or moving it is refused, deleting the instance removes its content', () => {
    const { file } = setup()
    expect(() => file.move('inst;bg', { parentId: file.pages()[0].id })).toThrow()
    file.remove('inst')
    expect(file.node('inst;bg')).toBeNull()
  })

  test('peers see the same content', () => {
    const { file } = setup()
    const other = FileDoc.fromUpdate(file.encode())
    addInstanceLayer(other)
    file.ydoc.on('update', (u: Uint8Array) => Y.applyUpdate(other.ydoc, u, 'peer'))
    upd(file, 'inst;label', { characters: 'Peer' })
    expect((other.node('inst;label') as TextNode).characters).toBe('Peer')
    const kids = other.children('inst') as SceneNode[]
    expect(kids.map((n) => n.id)).toEqual(['inst;bg', 'inst;label'])
  })
})

describe('component commands', () => {
  test('a frame becomes a component in place, keeping its children', async () => {
    const { createComponent } = await import('./components.ts')
    const file = FileDoc.create()
    addInstanceLayer(file)
    const page = file.pages()[0].id
    const frame = file.addNode('frame', { parentId: page }, { name: 'Card', x: 5, width: 50 })
    const kid = file.addNode('rectangle', { parentId: frame.id })
    const id = createComponent(file, [frame.id])!
    expect(file.node(id)).toMatchObject({ type: 'component', name: 'Card', x: 5, width: 50 })
    expect(file.parentOf(kid.id)).toBe(id)
    expect(file.node(frame.id)).toBeNull()
    expect(createComponent(file, [id])).toBeNull()
    expect(createComponent(file, [kid.id])).toBeNull()
  })

  test('other selections are wrapped in a component that fits them', async () => {
    const { createComponent } = await import('./components.ts')
    const file = FileDoc.create()
    const page = file.pages()[0].id
    const a = file.addNode('rectangle', { parentId: page }, { x: 10, y: 20, width: 10, height: 10 })
    const b = file.addNode('ellipse', { parentId: page }, { x: 40, y: 0, width: 10, height: 10 })
    const id = createComponent(file, [a.id, b.id])!
    expect(file.node(id)).toMatchObject({ x: 10, y: 0, width: 40, height: 30 })
    expect(file.node(a.id)).toMatchObject({ x: 0, y: 20, parentId: id })
    expect(file.node(b.id)).toMatchObject({ x: 30, y: 0, parentId: id })
  })

  test('insert, detach and reset', async () => {
    const { createInstance, detachInstance, resetOverrides, hasOverrides } = await import('./components.ts')
    const { file, page, main } = setup()
    const inst = createInstance(file, main.id, page, { x: 7, y: 8 })!
    expect(file.node(inst.id)).toMatchObject({ x: 7, y: 8, width: 100, height: 40, name: 'Button' })
    expect(createInstance(file, main.id, main.id, { x: 0, y: 0 })).toBeNull()
    upd(file, `${inst.id};label`, { characters: 'Mine' })
    expect(hasOverrides(file, inst.id)).toBe(true)
    resetOverrides(file, `${inst.id};label`)
    expect((file.node(`${inst.id};label`) as TextNode).characters).toBe('OK')
    upd(file, `${inst.id};label`, { characters: 'Mine' })
    const frameId = detachInstance(file, inst.id)!
    expect(file.node(inst.id)).toBeNull()
    expect(file.node(frameId)).toMatchObject({ type: 'frame', x: 7 })
    const kids = file.children(frameId)
    expect(kids.map((k) => k.type)).toEqual(['rectangle', 'text'])
    expect((kids[1] as TextNode).characters).toBe('Mine')
    // The copy no longer follows the main.
    upd(file, 'label', { characters: 'Main' })
    expect((file.children(frameId)[1] as TextNode).characters).toBe('Mine')
  })

  test('detaching keeps nested instances with what they showed', async () => {
    const { detachInstance } = await import('./components.ts')
    const { file, page, main } = setup()
    const card = file.addNode('component', { parentId: page }, { id: 'card' })
    file.addNode('instance', { parentId: card.id }, { id: 'btn', componentId: main.id })
    file.addNode('instance', { parentId: page }, { id: 'c1', componentId: card.id, overrides: { 'btn;label': { characters: 'Go' } } })
    const frameId = detachInstance(file, 'c1')!
    const [nested] = file.children(frameId) as InstanceNode[]
    expect(nested.type).toBe('instance')
    expect(nested.overrides).toEqual({ label: { characters: 'Go' } })
    expect((file.node(`${nested.id};label`) as TextNode).characters).toBe('Go')
  })
})
