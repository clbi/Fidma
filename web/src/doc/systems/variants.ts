/**
 * Variants and component properties (S-02).
 *
 * A component set holds components that are variants of one thing. Each
 * variant has a value for every variant property (Size=Large, State=Hover);
 * an instance picks a variant by those values. Components (or the set, for
 * all its variants) also have boolean, text and instance-swap properties:
 * layers inside refer to them (componentPropertyReferences) for their
 * visibility, text or nested component, and instances set their values
 * (componentProperties). Swapping the component of an instance keeps the
 * overrides of layers that have the same name path in the new component.
 */
import type { FileDoc } from '../file.ts'
import {
  INSTANCE_PATH_SEPARATOR as SEP,
  indexBetween,
  isDerivedId,
  newNodeId,
  type ComponentNode,
  type ComponentPropertyDefinition,
  type ComponentPropertyDefinitions,
  type ComponentPropertyReferences,
  type ComponentPropertyType,
  type ComponentSetNode,
  type FidmaNode,
  type InstanceOverrides,
  type NodeId,
  type SceneNode,
} from '../schema.ts'
import { boxInParent } from './components.ts'
import { splitDerivedId } from './instances.ts'

/** Reads "Size=Large, State=Hover"; null when the name is not in that form. */
export function parseVariantName(name: string): Record<string, string> | null {
  const out: Record<string, string> = {}
  const parts = name.split(',').map((p) => p.trim()).filter(Boolean)
  if (parts.length === 0) return null
  for (const part of parts) {
    const eq = part.indexOf('=')
    if (eq <= 0) return null
    const key = part.slice(0, eq).trim()
    const value = part.slice(eq + 1).trim()
    if (!key) return null
    out[key] = value
  }
  return out
}

/** The name of a variant from its values, in the order of the set's properties. */
export function variantName(values: Record<string, string>, order: readonly string[]): string {
  const keys = [...order.filter((k) => k in values), ...Object.keys(values).filter((k) => !order.includes(k))]
  return keys.map((k) => `${k}=${values[k]}`).join(', ')
}

/** The variant properties of a set, in order. */
export function variantProperties(set: ComponentSetNode): string[] {
  return Object.entries(set.componentPropertyDefinitions)
    .filter(([, d]) => d.type === 'variant')
    .map(([name]) => name)
}

/** The components of a set (its variants), in sibling order. */
export function variantsOf(file: FileDoc, setId: NodeId): ComponentNode[] {
  return file.children(setId).filter((n): n is ComponentNode => n.type === 'component')
}

/** The set a component is a variant of, or null. */
export function setOf(file: FileDoc, componentId: NodeId): ComponentSetNode | null {
  const parent = file.parentOf(componentId)
  const node = parent ? file.node(parent) : null
  return node?.type === 'component-set' ? node : null
}

/**
 * Writes the set's variant definitions from its variants' values: the
 * options of each property, in the order they first appear.
 */
export function syncVariantDefinitions(file: FileDoc, setId: NodeId): void {
  const set = file.node(setId)
  if (set?.type !== 'component-set') return
  const variants = variantsOf(file, setId)
  const defs: ComponentPropertyDefinitions = {}
  const order = variantProperties(set)
  for (const v of variants) for (const key of Object.keys(v.variantProperties ?? {})) if (!order.includes(key)) order.push(key)
  for (const key of order) {
    const options: string[] = []
    for (const v of variants) {
      const value = v.variantProperties?.[key]
      if (value !== undefined && !options.includes(value)) options.push(value)
    }
    if (options.length === 0) continue
    const old = set.componentPropertyDefinitions[key]
    const defaultValue = old && typeof old.defaultValue === 'string' && options.includes(old.defaultValue) ? old.defaultValue : options[0]
    defs[key] = { type: 'variant', defaultValue, variantOptions: options }
  }
  for (const [name, def] of Object.entries(set.componentPropertyDefinitions)) if (def.type !== 'variant') defs[name] = def
  file.update<'component-set'>(setId, { componentPropertyDefinitions: defs })
}

const SET_PADDING = 20
const SET_GAP = 20

/**
 * Combines components into a component set (Combine as variants). Names in
 * the "Prop=Value" form become variant values; otherwise each component's
 * name becomes the value of "Property 1". Returns the set id.
 */
export function combineAsVariants(file: FileDoc, ids: readonly NodeId[]): NodeId | null {
  const comps = ids
    .filter((id) => !isDerivedId(id))
    .map((id) => file.node(id))
    .filter((n): n is ComponentNode => n?.type === 'component')
  if (comps.length === 0) return null
  const parentId = file.parentOf(comps[0].id)
  if (parentId === null || file.node(parentId)?.type === 'component-set') return null
  const siblings = comps.filter((c) => file.parentOf(c.id) === parentId)
  const boxes = siblings.map(boxInParent)
  const minX = Math.min(...boxes.map((b) => b.minX))
  const minY = Math.min(...boxes.map((b) => b.minY))
  const kids = file.children(parentId).map((n) => n.id)
  const position = Math.max(...siblings.map((c) => kids.indexOf(c.id))) + 1
  const parsed = siblings.map((c) => parseVariantName(c.name))
  const allParsed = parsed.every((p) => p !== null)
  const name = allParsed ? siblings[0].name.split(',')[0].split('=')[0] : siblings[0].name
  return file.transact(() => {
    const set = file.addNode('component-set', { parentId, position }, {
      name: allParsed ? 'Component set' : name,
      x: minX - SET_PADDING,
      y: minY - SET_PADDING,
      width: 1,
      height: 1,
      fills: [],
      strokes: [{ type: 'solid', color: { r: 0.59, g: 0.28, b: 1, a: 1 }, opacity: 1, visible: true }],
      strokeDashes: [6, 4],
      cornerRadius: 6,
      layoutMode: 'horizontal',
      layoutWrap: false,
      itemSpacing: SET_GAP,
      paddingTop: SET_PADDING,
      paddingRight: SET_PADDING,
      paddingBottom: SET_PADDING,
      paddingLeft: SET_PADDING,
      layoutSizingHorizontal: 'hug',
      layoutSizingVertical: 'hug',
      clipsContent: false,
    })
    const ordered = [...siblings].sort((a, b) => a.x - b.x || a.y - b.y)
    ordered.forEach((c) => {
      const values = allParsed ? parsed[siblings.indexOf(c)]! : { 'Property 1': c.name }
      file.move(c.id, { parentId: set.id })
      file.update<'component'>(c.id, { variantProperties: values, name: variantName(values, Object.keys(values)) })
    })
    // Properties of single components move up to the set, shared by every variant.
    const shared: ComponentPropertyDefinitions = {}
    for (const c of siblings) Object.assign(shared, c.componentPropertyDefinitions)
    for (const c of siblings) file.update<'component'>(c.id, { componentPropertyDefinitions: {} })
    file.update<'component-set'>(set.id, { componentPropertyDefinitions: shared })
    syncVariantDefinitions(file, set.id)
    return set.id
  })
}

/** Copies a stored subtree with new ids under `parentId`. Returns the new root id. */
function duplicateSubtree(file: FileDoc, rootId: NodeId, parentId: NodeId): NodeId {
  const nodes: SceneNode[] = []
  const ids = new Map<NodeId, NodeId>()
  const walk = (id: NodeId, newParent: NodeId) => {
    const node = file.storedNode(id) as SceneNode
    const nid = newNodeId()
    ids.set(id, nid)
    nodes.push({ ...node, id: nid, parentId: newParent } as SceneNode)
    if (node.type === 'instance') return
    for (const child of file.children(id)) if (!isDerivedId(child.id)) walk(child.id, nid)
  }
  walk(rootId, parentId)
  const last = file.children(parentId).at(-1)
  nodes[0] = { ...nodes[0], index: indexBetween(last?.index ?? null, null) }
  file.insertNodes(nodes)
  return nodes[0].id
}

/**
 * Adds a variant: a copy of `componentId` in its set, with the value of the
 * last variant property changed to a new one. Returns the new component id.
 */
export function addVariant(file: FileDoc, componentId: NodeId): NodeId | null {
  const set = setOf(file, componentId)
  const source = file.node(componentId)
  if (!set || source?.type !== 'component') return null
  return file.transact(() => {
    const count = variantsOf(file, set.id).length
    const id = duplicateSubtree(file, componentId, set.id)
    const props = variantProperties(set)
    const key = props.at(-1) ?? 'Property 1'
    const taken = new Set(variantsOf(file, set.id).map((v) => v.variantProperties?.[key]))
    let n = count
    let value = `Variant${n}`
    while (taken.has(value)) value = `Variant${++n}`
    const values = { ...(source.variantProperties ?? {}), [key]: value }
    file.update<'component'>(id, { variantProperties: values, name: variantName(values, props) })
    syncVariantDefinitions(file, set.id)
    return id
  })
}

/** Sets one variant value of a component in a set, and renames it to match. */
export function setVariantValue(file: FileDoc, componentId: NodeId, property: string, value: string): void {
  const set = setOf(file, componentId)
  const comp = file.node(componentId)
  if (!set || comp?.type !== 'component') return
  file.transact(() => {
    const values = { ...(comp.variantProperties ?? {}), [property]: value }
    file.update<'component'>(componentId, { variantProperties: values, name: variantName(values, variantProperties(set)) })
    syncVariantDefinitions(file, set.id)
  })
}

/** The node that holds the property definitions for a component: its set, or itself. */
export function propertyOwner(file: FileDoc, componentId: NodeId): ComponentNode | ComponentSetNode | null {
  const node = file.node(componentId)
  if (node?.type === 'component-set') return node
  if (node?.type !== 'component') return null
  return setOf(file, componentId) ?? node
}

/** Every property of a component (or set), the set's included. */
export function propertiesOf(file: FileDoc, componentId: NodeId): ComponentPropertyDefinitions {
  const node = file.node(componentId)
  if (node?.type === 'component-set') return node.componentPropertyDefinitions
  if (node?.type !== 'component') return {}
  const set = setOf(file, componentId)
  return { ...(set?.componentPropertyDefinitions ?? {}), ...node.componentPropertyDefinitions }
}

/** Adds or replaces a boolean, text or instance-swap property. */
export function defineProperty(file: FileDoc, ownerId: NodeId, name: string, def: ComponentPropertyDefinition): void {
  const owner = file.node(ownerId)
  if (owner?.type !== 'component' && owner?.type !== 'component-set') return
  file.update<'component'>(ownerId, { componentPropertyDefinitions: { ...owner.componentPropertyDefinitions, [name]: def } })
}

/** A name for a new property that is not taken yet. */
export function newPropertyName(defs: ComponentPropertyDefinitions, type: ComponentPropertyType): string {
  const base = type === 'boolean' ? 'Show' : type === 'text' ? 'Text' : type === 'instance-swap' ? 'Icon' : 'Property'
  let n = 1
  while (`${base} ${n}` in defs) n++
  return `${base} ${n}`
}

/** Stored nodes under a component or set, the components themselves included. */
function inside(file: FileDoc, ownerId: NodeId): SceneNode[] {
  return file
    .subtree(ownerId)
    .filter((id) => !isDerivedId(id))
    .map((id) => file.node(id))
    .filter((n): n is SceneNode => !!n && n.type !== 'page')
}

/** Stored instances whose main component is the owner or one of its variants. */
function instancesOf(file: FileDoc, ownerId: NodeId): NodeId[] {
  const mains = new Set(inside(file, ownerId).filter((n) => n.type === 'component').map((n) => n.id))
  return file.storedIds().filter((id) => {
    const n = file.storedNode(id)
    return n?.type === 'instance' && n.componentFileId === null && mains.has(n.componentId)
  })
}

/**
 * Renames a property: its definition, the layers that refer to it, the
 * instances that set it, and for a variant property the variants' names.
 */
export function renameProperty(file: FileDoc, ownerId: NodeId, from: string, to: string): void {
  const owner = file.node(ownerId)
  if ((owner?.type !== 'component' && owner?.type !== 'component-set') || from === to || !to.trim()) return
  const defs = owner.componentPropertyDefinitions
  if (!(from in defs) || to in defs) return
  file.transact(() => {
    const next: ComponentPropertyDefinitions = {}
    for (const [k, v] of Object.entries(defs)) next[k === from ? to : k] = v
    file.update<'component'>(ownerId, { componentPropertyDefinitions: next })
    for (const node of inside(file, ownerId)) {
      const refs = node.componentPropertyReferences
      if (refs && Object.values(refs).includes(from)) {
        const updated: ComponentPropertyReferences = {}
        for (const [field, prop] of Object.entries(refs) as Array<[keyof ComponentPropertyReferences, string]>) updated[field] = prop === from ? to : prop
        file.update<'rectangle'>(node.id, { componentPropertyReferences: updated })
      }
      if (node.type === 'component' && node.variantProperties && from in node.variantProperties) {
        const values: Record<string, string> = {}
        for (const [k, v] of Object.entries(node.variantProperties)) values[k === from ? to : k] = v
        file.update<'component'>(node.id, { variantProperties: values, name: variantName(values, Object.keys(next)) })
      }
    }
    for (const id of instancesOf(file, ownerId)) {
      const inst = file.storedNode(id)
      if (inst?.type !== 'instance' || !(from in inst.componentProperties)) continue
      const values: Record<string, string | boolean> = {}
      for (const [k, v] of Object.entries(inst.componentProperties)) values[k === from ? to : k] = v
      file.updateStored(id, { componentProperties: values })
    }
  })
}

/** Removes a property, and the references to it. */
export function removeProperty(file: FileDoc, ownerId: NodeId, name: string): void {
  const owner = file.node(ownerId)
  if (owner?.type !== 'component' && owner?.type !== 'component-set') return
  if (!(name in owner.componentPropertyDefinitions)) return
  file.transact(() => {
    const next = { ...owner.componentPropertyDefinitions }
    const wasVariant = next[name].type === 'variant'
    delete next[name]
    file.update<'component'>(ownerId, { componentPropertyDefinitions: next })
    for (const node of inside(file, ownerId)) {
      const refs = node.componentPropertyReferences
      if (refs && Object.values(refs).includes(name)) {
        const updated: ComponentPropertyReferences = {}
        for (const [field, prop] of Object.entries(refs) as Array<[keyof ComponentPropertyReferences, string]>) if (prop !== name) updated[field] = prop
        file.update<'rectangle'>(node.id, { componentPropertyReferences: Object.keys(updated).length > 0 ? updated : null })
      }
      if (wasVariant && node.type === 'component' && node.variantProperties && name in node.variantProperties) {
        const values = { ...node.variantProperties }
        delete values[name]
        file.update<'component'>(node.id, { variantProperties: values, name: variantName(values, Object.keys(next)) })
      }
    }
  })
}

/** Points a field of a layer inside a component at a property, or clears it (null). */
export function bindProperty(file: FileDoc, nodeId: NodeId, field: keyof ComponentPropertyReferences, property: string | null): void {
  const node = file.node(nodeId)
  if (!node || node.type === 'page' || isDerivedId(nodeId)) return
  const refs: ComponentPropertyReferences = { ...(node.componentPropertyReferences ?? {}) }
  if (property === null) delete refs[field]
  else refs[field] = property
  file.update<'rectangle'>(nodeId, { componentPropertyReferences: Object.keys(refs).length > 0 ? refs : null })
}

/** The component (inside the main) that a layer belongs to, for property binding. */
export function componentAround(file: FileDoc, nodeId: NodeId): ComponentNode | null {
  for (let cur = file.parentOf(nodeId); cur !== null; cur = file.parentOf(cur)) {
    const n = file.node(cur)
    if (n?.type === 'component') return n
    if (n?.type === 'instance') return null
  }
  return null
}

// ---------------------------------------------------------------------------
// Instances: pick a variant, set properties, swap
// ---------------------------------------------------------------------------

/** The variant of a set whose values match best: all of `want`, then most of `keep`. */
export function findVariant(file: FileDoc, setId: NodeId, want: Record<string, string>, keep: Record<string, string> = {}): ComponentNode | null {
  let best: ComponentNode | null = null
  let score = -1
  for (const v of variantsOf(file, setId)) {
    const values = v.variantProperties ?? {}
    if (!Object.entries(want).every(([k, val]) => values[k] === val)) continue
    const s = Object.entries(keep).filter(([k, val]) => values[k] === val).length
    if (s > score) [best, score] = [v, s]
  }
  return best
}

/** Name paths of the nodes under a component: "Label", "Row/Icon", with "#2" for repeated names. */
function namePaths(file: FileDoc, rootId: NodeId): Map<NodeId, string> {
  const out = new Map<NodeId, string>()
  const walk = (id: NodeId, prefix: string) => {
    const seen = new Map<string, number>()
    for (const child of file.children(id)) {
      if (isDerivedId(child.id)) continue
      const n = (seen.get(child.name) ?? 0) + 1
      seen.set(child.name, n)
      const path = `${prefix}${child.name}${n > 1 ? `#${n}` : ''}`
      out.set(child.id, path)
      if (child.type !== 'instance') walk(child.id, `${path}/`)
    }
  }
  walk(rootId, '')
  return out
}

/**
 * Overrides moved from one main component to another: each path is mapped
 * by the names of its layers; overrides of layers the new main lacks are
 * dropped. Paths inside nested instances keep their tail.
 */
export function remapOverrides(file: FileDoc, overrides: InstanceOverrides, fromMain: NodeId, toMain: NodeId): InstanceOverrides {
  if (fromMain === toMain) return overrides
  const fromPaths = namePaths(file, fromMain)
  const byName = new Map<string, NodeId>()
  for (const [id, path] of namePaths(file, toMain)) byName.set(path, id)
  const out: InstanceOverrides = {}
  for (const [key, fields] of Object.entries(overrides)) {
    if (key === '') {
      out[''] = fields
      continue
    }
    const parts = key.split(SEP)
    const mapped: string[] = []
    let ok = true
    for (let i = 0; i < parts.length; i++) {
      const name = fromPaths.get(parts[i])
      const id = name === undefined ? undefined : byName.get(name)
      if (id === undefined) {
        ok = false
        break
      }
      mapped.push(id)
      if (file.node(id)?.type === 'instance') {
        mapped.push(...parts.slice(i + 1))
        break
      }
    }
    if (ok) out[mapped.join(SEP)] = fields
  }
  return out
}

/**
 * Swaps the main component of an instance. A stored instance keeps the
 * overrides that still fit; a nested one gets an override of its component.
 */
export function swapComponent(file: FileDoc, instanceId: NodeId, componentId: NodeId): void {
  const inst = file.node(instanceId)
  const target = file.node(componentId)
  if (inst?.type !== 'instance' || target?.type !== 'component' || inst.componentId === componentId) return
  if (isDerivedId(instanceId)) {
    const { instanceId: outerId, path } = splitDerivedId(instanceId)
    const outer = file.storedNode(outerId)
    if (outer?.type !== 'instance') return
    // Overrides under the nested instance were made for its old main.
    const kept: InstanceOverrides = {}
    for (const [k, v] of Object.entries(outer.overrides)) if (!k.startsWith(`${path}${SEP}`)) kept[k] = v
    const inner: InstanceOverrides = {}
    for (const [k, v] of Object.entries(outer.overrides)) if (k.startsWith(`${path}${SEP}`)) inner[k.slice(path.length + 1)] = v
    const remapped = remapOverrides(file, inner, inst.componentId, componentId)
    for (const [k, v] of Object.entries(remapped)) kept[k === '' ? path : `${path}${SEP}${k}`] = v
    kept[path] = { ...(kept[path] ?? {}), componentId }
    file.updateStored(outerId, { overrides: kept })
    return
  }
  if (file.isAncestor(instanceId, componentId)) return
  const stored = file.storedNode(instanceId)
  if (stored?.type !== 'instance') return
  const old = file.node(stored.componentId)
  // An instance at its main's size takes the new main's size.
  const resize = old && old.type !== 'page' && old.width === stored.width && old.height === stored.height ? { width: target.width, height: target.height } : {}
  file.updateStored(instanceId, {
    componentId,
    componentFileId: null,
    overrides: remapOverrides(file, stored.overrides, stored.componentId, componentId),
    ...resize,
  })
}

/** Picks the variant with `property` set to `value`, keeping the other values where it can. */
export function setInstanceVariant(file: FileDoc, instanceId: NodeId, property: string, value: string): void {
  const inst = file.node(instanceId)
  if (inst?.type !== 'instance') return
  const set = setOf(file, inst.componentId)
  const current = file.node(inst.componentId)
  if (!set || current?.type !== 'component') return
  const variant = findVariant(file, set.id, { [property]: value }, current.variantProperties ?? {})
  if (variant) swapComponent(file, instanceId, variant.id)
}

/** Sets a boolean, text or instance-swap property value of an instance. */
export function setInstanceProperty(file: FileDoc, instanceId: NodeId, name: string, value: string | boolean): void {
  const inst = file.node(instanceId)
  if (inst?.type !== 'instance') return
  file.update<'instance'>(instanceId, { componentProperties: { ...inst.componentProperties, [name]: value } })
}

/** The variant property values of the component an instance shows, or null when it is not a variant. */
export function instanceVariant(file: FileDoc, inst: FidmaNode): { set: ComponentSetNode; values: Record<string, string> } | null {
  if (inst.type !== 'instance') return null
  const main = file.node(inst.componentId)
  if (main?.type !== 'component') return null
  const set = setOf(file, main.id)
  return set ? { set, values: main.variantProperties ?? {} } : null
}
