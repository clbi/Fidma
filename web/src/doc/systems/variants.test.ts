import { describe, expect, test } from 'vitest'
import { FileDoc } from '../file.ts'
import type { ComponentSetNode, InstanceNode, TextNode } from '../schema.ts'
import { installSystems } from './index.ts'
import {
  addVariant,
  bindProperty,
  combineAsVariants,
  defineProperty,
  parseVariantName,
  removeProperty,
  renameProperty,
  setInstanceProperty,
  setInstanceVariant,
  setVariantValue,
  swapComponent,
  variantName,
} from './variants.ts'

function upd(file: FileDoc, id: string, patch: Record<string, unknown>): void {
  file.update(id, patch as never)
}

function setup() {
  const file = FileDoc.create()
  installSystems(file)
  const page = file.pages()[0].id
  const small = file.addNode('component', { parentId: page }, { id: 'small', name: 'Size=Small, Style=Primary', x: 0, width: 80, height: 30 })
  file.addNode('text', { parentId: small.id }, { id: 'sl', name: 'Label', characters: 'Small' })
  const large = file.addNode('component', { parentId: page }, { id: 'large', name: 'Size=Large, Style=Primary', x: 100, width: 120, height: 40 })
  file.addNode('text', { parentId: large.id }, { id: 'll', name: 'Label', characters: 'Large' })
  const setId = combineAsVariants(file, [small.id, large.id])!
  return { file, page, setId }
}

describe('variant names', () => {
  test('parse and format', () => {
    expect(parseVariantName('Size=Large, State=Hover')).toEqual({ Size: 'Large', State: 'Hover' })
    expect(parseVariantName('Button')).toBeNull()
    expect(variantName({ State: 'Hover', Size: 'Large' }, ['Size', 'State'])).toBe('Size=Large, State=Hover')
  })
})

describe('component sets', () => {
  test('combining reads variant values and lays the variants out', () => {
    const { file, setId } = setup()
    const set = file.node(setId) as ComponentSetNode
    expect(set.componentPropertyDefinitions).toEqual({
      Size: { type: 'variant', defaultValue: 'Small', variantOptions: ['Small', 'Large'] },
      Style: { type: 'variant', defaultValue: 'Primary', variantOptions: ['Primary'] },
    })
    expect(file.children(setId).map((n) => n.id)).toEqual(['small', 'large'])
    expect(file.node('large')).toMatchObject({ x: 120, y: 20 })
    expect(set).toMatchObject({ width: 260, height: 80 })
  })

  test('components with plain names get Property 1', () => {
    const file = FileDoc.create()
    installSystems(file)
    const page = file.pages()[0].id
    const a = file.addNode('component', { parentId: page }, { name: 'On' })
    const b = file.addNode('component', { parentId: page }, { name: 'Off', x: 200 })
    const setId = combineAsVariants(file, [a.id, b.id])!
    expect(file.node(a.id)).toMatchObject({ name: 'Property 1=On', variantProperties: { 'Property 1': 'On' } })
    expect((file.node(setId) as ComponentSetNode).componentPropertyDefinitions['Property 1'].variantOptions).toEqual(['On', 'Off'])
  })

  test('add a variant and change values', () => {
    const { file, setId } = setup()
    const id = addVariant(file, 'large')!
    expect(file.node(id)).toMatchObject({ type: 'component', variantProperties: { Size: 'Large', Style: 'Variant2' } })
    expect(file.children(id).map((n) => n.name)).toEqual(['Label'])
    setVariantValue(file, id, 'Style', 'Secondary')
    expect(file.node(id)?.name).toBe('Size=Large, Style=Secondary')
    expect((file.node(setId) as ComponentSetNode).componentPropertyDefinitions.Style.variantOptions).toEqual(['Primary', 'Secondary'])
  })
})

describe('instances of variants', () => {
  test('picking a variant swaps the component and keeps overrides by layer name', () => {
    const { file, page } = setup()
    const inst = file.addNode('instance', { parentId: page }, { id: 'i', componentId: 'small' })
    upd(file, 'i;sl', { characters: 'Buy' })
    setInstanceVariant(file, 'i', 'Size', 'Large')
    const stored = file.storedNode(inst.id) as InstanceNode
    expect(stored.componentId).toBe('large')
    expect(stored.overrides).toEqual({ ll: { characters: 'Buy' } })
    expect((file.node('i;ll') as TextNode).characters).toBe('Buy')
  })

  test('an instance at its main size takes the new variant size', () => {
    const { file, page } = setup()
    file.addNode('instance', { parentId: page }, { id: 'i', componentId: 'small', width: 80, height: 30 })
    setInstanceVariant(file, 'i', 'Size', 'Large')
    expect(file.node('i')).toMatchObject({ width: 120, height: 40 })
    upd(file, 'i', { width: 300 })
    setInstanceVariant(file, 'i', 'Size', 'Small')
    expect(file.node('i')).toMatchObject({ width: 300 })
  })

  test('boolean and text properties drive layers, overrides still win', () => {
    const { file, page, setId } = setup()
    defineProperty(file, setId, 'Label', { type: 'text', defaultValue: 'Go' })
    defineProperty(file, setId, 'Show label', { type: 'boolean', defaultValue: true })
    bindProperty(file, 'sl', 'characters', 'Label')
    bindProperty(file, 'sl', 'visible', 'Show label')
    file.addNode('instance', { parentId: page }, { id: 'i', componentId: 'small' })
    expect(file.node('i;sl')).toMatchObject({ characters: 'Go', visible: true })
    setInstanceProperty(file, 'i', 'Label', 'Buy now')
    setInstanceProperty(file, 'i', 'Show label', false)
    expect(file.node('i;sl')).toMatchObject({ characters: 'Buy now', visible: false })
    upd(file, 'i;sl', { characters: 'Mine' })
    expect((file.node('i;sl') as TextNode).characters).toBe('Mine')
  })

  test('rename and remove properties keep references and instances in step', () => {
    const { file, page, setId } = setup()
    defineProperty(file, setId, 'Label', { type: 'text', defaultValue: 'Go' })
    bindProperty(file, 'sl', 'characters', 'Label')
    file.addNode('instance', { parentId: page }, { id: 'i', componentId: 'small', componentProperties: { Label: 'Hi' } })
    renameProperty(file, setId, 'Label', 'Title')
    expect((file.node('sl') as TextNode).componentPropertyReferences).toEqual({ characters: 'Title' })
    expect((file.storedNode('i') as InstanceNode).componentProperties).toEqual({ Title: 'Hi' })
    expect((file.node('i;sl') as TextNode).characters).toBe('Hi')
    renameProperty(file, setId, 'Size', 'Scale')
    expect(file.node('small')?.name).toBe('Scale=Small, Style=Primary')
    removeProperty(file, setId, 'Title')
    expect((file.node('sl') as TextNode).componentPropertyReferences).toBeNull()
  })

  test('instance swap property and swapping a nested instance', () => {
    const { file, page, setId } = setup()
    const icon1 = file.addNode('component', { parentId: page }, { id: 'icon1', name: 'Star' })
    file.addNode('component', { parentId: page }, { id: 'icon2', name: 'Heart' })
    file.addNode('instance', { parentId: 'small' }, { id: 'ico', componentId: icon1.id })
    defineProperty(file, setId, 'Icon', { type: 'instance-swap', defaultValue: 'icon1' })
    bindProperty(file, 'ico', 'mainComponent', 'Icon')
    file.addNode('instance', { parentId: page }, { id: 'i', componentId: 'small' })
    expect((file.node('i;ico') as InstanceNode).componentId).toBe('icon1')
    setInstanceProperty(file, 'i', 'Icon', 'icon2')
    expect((file.node('i;ico') as InstanceNode).componentId).toBe('icon2')
    swapComponent(file, 'i;ico', 'icon1')
    expect((file.storedNode('i') as InstanceNode).overrides).toEqual({ ico: { componentId: 'icon1' } })
    expect((file.node('i;ico') as InstanceNode).componentId).toBe('icon1')
  })
})
