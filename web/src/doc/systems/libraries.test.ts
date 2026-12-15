import { describe, expect, test } from 'vitest'
import { FileDoc } from '../file.ts'
import { solid, type InstanceNode, type RectangleNode } from '../schema.ts'
import { createComponent, createInstance } from './components.ts'
import { installSystems } from './index.ts'
import {
  disableLibrary,
  enableLibrary,
  hasPublishableContent,
  libraryComponents,
  libraryContent,
  librariesWithUpdates,
  toSnapshot,
  usesOf,
  type LibraryInfo,
} from './libraries.ts'
import { applyStyle, createStyleFrom } from './styles.ts'
import { combineAsVariants } from './variants.ts'

const RED = { r: 1, g: 0, b: 0, a: 1 }
const BLUE = { r: 0, g: 0, b: 1, a: 1 }
const LIB = '00000000-0000-4000-8000-000000000001'

function info(version: number): LibraryInfo {
  return { fileId: LIB, name: 'Kit', version, publishedAt: '2026-12-15T00:00:00Z', publishedByName: 'ed', components: 0, styles: 0, variables: 0 }
}

/** A library file: a button component with a nested icon instance, and a fill style. */
function library() {
  const file = FileDoc.create()
  installSystems(file)
  const page = file.pages()[0].id
  const dot = file.addNode('ellipse', { parentId: page }, { id: 'dot', width: 4, height: 4 })
  const icon = createComponent(file, [dot.id])!
  const bg = file.addNode('rectangle', { parentId: page }, { id: 'bg', x: 100, width: 80, height: 30, fills: [solid(RED)] })
  const style = createStyleFrom(file, bg.id, 'fillStyleId', 'Brand/Red')!
  applyStyle(file, [bg.id], 'fillStyleId', style.id)
  const button = createComponent(file, [bg.id])!
  createInstance(file, icon, button, { x: 2, y: 2 })
  file.addNode('rectangle', { parentId: page }, { id: 'loose' })
  return { file, icon, button, style }
}

function subscriber() {
  const file = FileDoc.create()
  installSystems(file)
  return { file, page: file.pages()[0].id }
}

describe('libraries', () => {
  test('content holds components with their subtrees and the styles, not other nodes', () => {
    const lib = library()
    const content = libraryContent(lib.file, LIB)
    const ids = content.nodes.map((n) => n.id)
    expect(ids).toContain(lib.button)
    expect(ids).toContain(lib.icon)
    expect(ids).toContain('bg')
    expect(ids).not.toContain('loose')
    expect(content.styles.map((s) => s.id)).toEqual([lib.style.id])
    const nested = content.nodes.find((n) => n.type === 'instance') as InstanceNode
    expect(nested.componentFileId).toBe(LIB)
    expect(hasPublishableContent(content)).toBe(true)
    expect(hasPublishableContent(libraryContent(subscriber().file, LIB))).toBe(false)
  })

  test('an enabled library places instances that show its components, styles and nested instances', () => {
    const lib = library()
    const { file, page } = subscriber()
    enableLibrary(file, toSnapshot(info(1), libraryContent(lib.file, LIB)))
    const listed = libraryComponents(file.record('libraries', LIB)!)
    expect(listed.map((c) => c.id).sort()).toEqual([lib.button, lib.icon].sort())
    const inst = createInstance(file, lib.button, page, { x: 0, y: 0 }, LIB)!
    const kids = file.children(inst.id)
    const bg = kids.find((n) => n.type === 'rectangle') as RectangleNode
    expect(bg.fills).toEqual([solid(RED)])
    const icon = kids.find((n) => n.type === 'instance') as InstanceNode
    expect(file.children(icon.id)).toHaveLength(1)
    expect(usesOf(file, LIB)).toBe(1)
  })

  test('an update replaces the snapshot and instances follow; disabling keeps the instance', () => {
    const lib = library()
    const { file, page } = subscriber()
    enableLibrary(file, toSnapshot(info(1), libraryContent(lib.file, LIB)))
    const inst = createInstance(file, lib.button, page, { x: 0, y: 0 }, LIB)!
    expect(librariesWithUpdates(file, [info(1)])).toEqual([])
    expect(librariesWithUpdates(file, [info(2)]).map((l) => l.version)).toEqual([2])

    lib.file.putRecord('styles', { ...lib.style, type: 'fill', paints: [solid(BLUE)] })
    enableLibrary(file, toSnapshot(info(2), libraryContent(lib.file, LIB)))
    const bg = file.children(inst.id).find((n) => n.type === 'rectangle') as RectangleNode
    expect(bg.fills).toEqual([solid(BLUE)])
    expect(file.record('libraries', LIB)!.version).toBe(2)

    disableLibrary(file, LIB)
    expect(file.node(inst.id)).not.toBeNull()
    expect(file.children(inst.id)).toEqual([])
  })

  test('component sets list once with their first variant', () => {
    const lib = library()
    const a = lib.file.addNode('rectangle', { parentId: lib.file.pages()[0].id }, { id: 'va' })
    const b = lib.file.addNode('rectangle', { parentId: lib.file.pages()[0].id }, { id: 'vb', x: 50 })
    const ca = createComponent(lib.file, [a.id])!
    const cb = createComponent(lib.file, [b.id])!
    lib.file.update(ca, { name: 'State=On' } as never)
    lib.file.update(cb, { name: 'State=Off' } as never)
    const set = combineAsVariants(lib.file, [ca, cb])!
    lib.file.update(set, { name: 'Toggle' } as never)
    const listed = libraryComponents(toSnapshot(info(1), libraryContent(lib.file, LIB)))
    const toggle = listed.filter((c) => c.name === 'Toggle')
    expect(toggle).toHaveLength(1)
    expect([ca, cb]).toContain(toggle[0].id)
    expect(listed.some((c) => c.name.startsWith('State='))).toBe(false)
  })
})
