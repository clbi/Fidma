/**
 * Commands on components and instances (S-01): create a component, insert
 * an instance, detach, reset overrides, and find the main component.
 * They write through FileDoc, so each one is one undo step.
 */
import type { FileDoc } from '../file.ts'
import {
  INSTANCE_PATH_SEPARATOR as SEP,
  canHaveChildren,
  compareSiblings,
  createNode,
  isDerivedId,
  newNodeId,
  type ComponentNode,
  type FidmaNode,
  type InstanceNode,
  type InstanceOverrides,
  type NodeId,
  type SceneNode,
} from '../schema.ts'
import { splitDerivedId, withoutOverrides } from './instances.ts'

/** Axis aligned box of a node in its parent's coordinates (rotation included). */
export function boxInParent(node: SceneNode): { minX: number; minY: number; maxX: number; maxY: number } {
  const rad = (node.rotation * Math.PI) / 180
  const cos = Math.cos(rad)
  const sin = Math.sin(rad)
  const corners = [
    [0, 0],
    [node.width, 0],
    [node.width, node.height],
    [0, node.height],
  ].map(([x, y]) => [node.x + x * cos - y * sin, node.y + x * sin + y * cos])
  const xs = corners.map((c) => c[0])
  const ys = corners.map((c) => c[1])
  return { minX: Math.min(...xs), minY: Math.min(...ys), maxX: Math.max(...xs), maxY: Math.max(...ys) }
}

/** Stored scene nodes among `ids`, without pages and derived nodes. */
function storedScene(file: FileDoc, ids: readonly NodeId[]): SceneNode[] {
  return ids
    .filter((id) => !isDerivedId(id))
    .map((id) => file.storedNode(id))
    .filter((n): n is SceneNode => !!n && n.type !== 'page')
}

/** Fields of a node other than its identity, for making a node of another type from it. */
function bodyOf(node: FidmaNode): Record<string, unknown> {
  const { id, type, parentId, index, ...rest } = node as unknown as Record<string, unknown>
  void id
  void type
  void parentId
  void index
  return rest
}

/**
 * Makes a component from the selection. One frame becomes a component in
 * its place, keeping its children. Other selections are wrapped in a new
 * component that fits them. Returns the component id, or null when nothing
 * could be made (pages, nodes inside instances, components already).
 */
export function createComponent(file: FileDoc, ids: readonly NodeId[]): NodeId | null {
  const nodes = storedScene(file, ids)
  // Main components do not nest.
  if (nodes.length === 0 || nodes.some((n) => inComponent(file, n.id))) return null
  const parentId = file.parentOf(nodes[0].id)
  if (parentId === null) return null
  const siblings = nodes.filter((n) => file.parentOf(n.id) === parentId).sort(compareSiblings)
  if (siblings.length === 0) return null
  const parentKids = file.children(parentId).map((n) => n.id)

  return file.transact(() => {
    if (siblings.length === 1 && siblings[0].type === 'frame') {
      const frame = siblings[0]
      const position = parentKids.indexOf(frame.id)
      const component = file.addNode('component', { parentId, position }, { ...(bodyOf(frame) as Partial<ComponentNode>) })
      for (const child of file.children(frame.id)) file.move(child.id, { parentId: component.id })
      file.remove(frame.id)
      return component.id
    }
    const boxes = siblings.map(boxInParent)
    const minX = Math.min(...boxes.map((b) => b.minX))
    const minY = Math.min(...boxes.map((b) => b.minY))
    const maxX = Math.max(...boxes.map((b) => b.maxX))
    const maxY = Math.max(...boxes.map((b) => b.maxY))
    const position = Math.max(...siblings.map((n) => parentKids.indexOf(n.id))) + 1
    const component = file.addNode(
      'component',
      { parentId, position },
      {
        name: siblings.length === 1 ? siblings[0].name || 'Component' : 'Component',
        x: minX,
        y: minY,
        width: Math.max(1, maxX - minX),
        height: Math.max(1, maxY - minY),
        fills: [],
        clipsContent: false,
      },
    )
    for (const node of siblings) {
      file.move(node.id, { parentId: component.id })
      file.update<'rectangle'>(node.id, { x: node.x - minX, y: node.y - minY })
    }
    return component.id
  })
}

/** Whether a stored node is a component or component set, or lies inside one. */
function inComponent(file: FileDoc, id: NodeId): boolean {
  for (let cur: NodeId | null = id; cur !== null; cur = file.parentOf(cur)) {
    const type = file.storedNode(cur)?.type
    if (type === 'component' || type === 'component-set') return true
  }
  return false
}

/** Inserts an instance of a component under `parentId`, with its top left at `at`. */
export function createInstance(
  file: FileDoc,
  componentId: NodeId,
  parentId: NodeId,
  at: { x: number; y: number },
  componentFileId: string | null = null,
): InstanceNode | null {
  const main = componentFileId === null ? file.storedNode(componentId) : file.record('libraries', componentFileId)?.nodes.find((n) => n.id === componentId)
  if (main?.type !== 'component') return null
  if (!file.node(parentId) || !canHaveChildren(file.node(parentId)!.type)) return null
  if (componentFileId === null && file.isAncestor(componentId, parentId)) return null
  return file.addNode('instance', { parentId }, {
    name: main.name,
    componentId,
    componentFileId,
    x: Math.round(at.x),
    y: Math.round(at.y),
    width: main.width,
    height: main.height,
    rotation: 0,
    layoutSizingHorizontal: main.layoutSizingHorizontal,
    layoutSizingVertical: main.layoutSizingVertical,
  })
}

/** The main component an instance (stored or nested) shows, and the file it is in. */
export function mainOf(file: FileDoc, id: NodeId): { id: NodeId; fileId: string | null } | null {
  const node = file.node(id)
  if (node?.type !== 'instance' || !node.componentId) return null
  return { id: node.componentId, fileId: node.componentFileId }
}

/**
 * The stored node a derived node comes from in the main component of its
 * instance, for "go to main component" on a layer inside an instance.
 */
export function sourceOf(id: NodeId): NodeId {
  if (!isDerivedId(id)) return id
  const parts = id.split(SEP)
  return parts[parts.length - 1]
}

/**
 * Clears overrides: of the whole instance when `id` is a stored instance, or
 * of one derived node and the nodes under it.
 */
export function resetOverrides(file: FileDoc, id: NodeId): void {
  const { instanceId, path } = splitDerivedId(id)
  const stored = file.storedNode(instanceId)
  if (stored?.type !== 'instance') return
  file.transact(() => {
    file.updateStored(instanceId, {
      overrides: withoutOverrides(stored.overrides, path),
      ...(path === '' ? { componentProperties: {} } : {}),
    })
  })
}

/** Whether an instance (or a node inside one) has overrides to reset. */
export function hasOverrides(file: FileDoc, id: NodeId): boolean {
  const { instanceId, path } = splitDerivedId(id)
  const stored = file.storedNode(instanceId)
  if (stored?.type !== 'instance') return false
  if (path === '') return Object.keys(stored.overrides).length > 0 || Object.keys(stored.componentProperties).length > 0
  return Object.keys(withoutOverrides(stored.overrides, path)).length !== Object.keys(stored.overrides).length
}

/** Fields only instances have; a detached copy drops them. */
const INSTANCE_FIELDS = ['componentId', 'componentFileId', 'overrides', 'componentProperties'] as const

/**
 * Detaches a stored instance: it becomes a frame holding copies of what it
 * showed. Nested instances stay instances, with the overrides they showed.
 * Returns the new frame's id.
 */
export function detachInstance(file: FileDoc, id: NodeId): NodeId | null {
  if (isDerivedId(id)) return null
  const root = file.node(id)
  const stored = file.storedNode(id)
  if (root?.type !== 'instance' || stored?.type !== 'instance') return null
  const parentId = file.parentOf(id)
  if (parentId === null) return null

  const newIds = new Map<NodeId, NodeId>()
  const frameId = newNodeId()
  newIds.set(id, frameId)
  const out: SceneNode[] = []
  const frameBody = bodyOf(root)
  for (const key of INSTANCE_FIELDS) delete frameBody[key]
  out.push(createNode('frame', { ...(frameBody as object), id: frameId, parentId, index: stored.index }) as SceneNode)

  const copy = (shownId: NodeId) => {
    for (const child of file.children(shownId) as SceneNode[]) {
      const nid = newNodeId()
      newIds.set(child.id, nid)
      const body = { ...child, id: nid, parentId: newIds.get(shownId)!, componentPropertyReferences: null } as SceneNode
      if (child.type === 'instance') {
        // Keep it an instance; carry what the outer instance overrode inside it.
        ;(body as InstanceNode).overrides = overridesShownBy(file, child)
        out.push(body)
        continue
      }
      out.push(body)
      copy(child.id)
    }
  }
  copy(id)

  file.transact(() => {
    file.remove(id)
    file.insertNodes(out)
  })
  return frameId
}

/**
 * The overrides a nested instance shows, relative to itself: its own (from
 * the main it sits in) and those of the outer instance under its path.
 */
function overridesShownBy(file: FileDoc, nested: InstanceNode): InstanceOverrides {
  const out: InstanceOverrides = { ...nested.overrides }
  const { instanceId, path } = splitDerivedId(nested.id)
  const outer = file.storedNode(instanceId)
  if (outer?.type !== 'instance' || path === '') return out
  for (const [key, fields] of Object.entries(outer.overrides)) {
    const rest = key === path ? '' : key.startsWith(`${path}${SEP}`) ? key.slice(path.length + 1) : null
    if (rest !== null) out[rest] = { ...(out[rest] ?? {}), ...fields }
  }
  return out
}

/** Components of the file, for the assets panel: stored components outside instances, by name. */
export function listComponents(file: FileDoc): ComponentNode[] {
  const out: ComponentNode[] = []
  for (const id of file.storedIds()) {
    const node = file.storedNode(id)
    if (node?.type === 'component') out.push(node)
  }
  return out.sort((a, b) => a.name.localeCompare(b.name) || (a.id < b.id ? -1 : 1))
}
